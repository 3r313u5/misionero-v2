// area: datos
import type { Pool, PoolClient } from 'pg'
import { DomainError, GUEST_TTL_MS } from '../contracts/index.ts'
import type { Grant, Guest, Store } from '../contracts/index.ts'
import { transaction } from './database.ts'

const grantFields = `a.id, a.guest_id AS "guestId", a.client_id AS "clientId",
  a.scenario, a.scopes, a.expires_ms::float8 AS "expiresAt", a.revoked_ms::float8 AS "revokedAt"`

// Orden común a escrituras, lecturas privadas y desconexión. Los bloqueos de
// invitado y permiso son compartidos para no serializar dos hilos distintos.
export async function lockGuest(client: PoolClient, key: { guestId: string } | { grantId: string }): Promise<Guest> {
  const byGrant = 'grantId' in key
  const owner = byGrant ? '(SELECT guest_id FROM misio.grants WHERE id = $1)' : '$1'
  const { rows } = await client.query<Guest>(`SELECT id, expires_ms::float8 AS "expiresAt"
    FROM misio.guests WHERE id = ${owner} FOR SHARE`, [byGrant ? key.grantId : key.guestId])
  if (!rows.length) throw new DomainError(byGrant ? 'FORBIDDEN' : 'SESSION_EXPIRED')
  return rows[0]
}

export async function lockGrant(client: PoolClient, guestId: string, grantId: string): Promise<Grant> {
  const { rows } = await client.query<Grant>(`SELECT ${grantFields} FROM misio.grants a
    WHERE a.guest_id = $1 AND a.id = $2 FOR SHARE`, [guestId, grantId])
  if (!rows.length || rows[0].revokedAt !== null) throw new DomainError('FORBIDDEN')
  return rows[0]
}

// Una condición WHERE con el reloj antes de FOR UPDATE no cubre la espera.
export async function checkTime(client: PoolClient, guest: Guest, grant?: Grant | null): Promise<number> {
  const { rows } = await client.query<{ now: number }>('SELECT misio.clock_ms()::float8 AS now')
  const now = rows[0].now
  if (grant && (grant.expiresAt <= now || guest.expiresAt <= now)) throw new DomainError('FORBIDDEN')
  if (guest.expiresAt <= now) throw new DomainError('SESSION_EXPIRED')
  return now
}

type AccessStore = Pick<Store, 'createGuest' | 'getGuest' | 'addGrant' | 'getGrant' | 'listGrants' | 'revokeGrant'>

export function accessStore(pool: Pool): AccessStore {
  return {
    async createGuest({ id, expiresAt }) {
      const result = await pool.query(`
        WITH instant AS (SELECT misio.clock_ms() AS ms), created AS (
          INSERT INTO misio.guests (id, expires_ms)
          SELECT $1, least($2::bigint, ms + $3::bigint) FROM instant WHERE $2::bigint > ms
          ON CONFLICT DO NOTHING RETURNING id
        )
        INSERT INTO misio.cases (guest_id, scenario)
          SELECT id, scenario FROM created CROSS JOIN (VALUES ('academia'), ('agenda')) AS scenarios(scenario)
      `, [id, expiresAt, GUEST_TTL_MS])
      if (!result.rowCount) throw new DomainError('SESSION_EXPIRED')
    },

    async getGuest(id) {
      const { rows } = await pool.query<Guest>(`SELECT id, expires_ms::float8 AS "expiresAt"
        FROM misio.guests WHERE id = $1 AND expires_ms > misio.clock_ms()`, [id])
      return rows[0] ?? null
    },

    async addGrant(grant) {
      await transaction(pool, async client => {
        const guest = await lockGuest(client, { guestId: grant.guestId })
        const now = await checkTime(client, guest)
        if (grant.revokedAt !== null || grant.expiresAt <= now || grant.expiresAt > guest.expiresAt) {
          throw new DomainError('FORBIDDEN')
        }
        const { rowCount } = await client.query(`INSERT INTO misio.grants
          (id, guest_id, client_id, scenario, scopes, expires_ms)
          VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
          [grant.id, guest.id, grant.clientId, grant.scenario, grant.scopes, grant.expiresAt])
        if (!rowCount) throw new DomainError('FORBIDDEN')
        await checkTime(client, guest, grant)
      })
    },

    async getGrant(id) {
      const { rows } = await pool.query<Grant>(`SELECT ${grantFields} FROM misio.grants a
        JOIN misio.guests g ON g.id = a.guest_id
        WHERE a.id = $1 AND a.revoked_ms IS NULL AND a.expires_ms > misio.clock_ms()
          AND g.expires_ms > misio.clock_ms()`, [id])
      return rows[0] ?? null
    },

    async listGrants(guestId) {
      const { rows } = await pool.query<Grant>(`SELECT ${grantFields} FROM misio.guests g
        LEFT JOIN misio.grants a ON a.guest_id = g.id AND a.revoked_ms IS NULL
          AND a.expires_ms > misio.clock_ms()
        WHERE g.id = $1 AND g.expires_ms > misio.clock_ms() ORDER BY a.id`, [guestId])
      if (!rows.length) throw new DomainError('SESSION_EXPIRED')
      return rows[0].id === null ? [] : rows
    },

    async revokeGrant(guestId, grantId) {
      await transaction(pool, async client => {
        const guest = await lockGuest(client, { guestId })
        const result = await client.query(`UPDATE misio.grants SET revoked_ms = misio.clock_ms()
          WHERE guest_id = $1 AND id = $2 AND revoked_ms IS NULL`, [guest.id, grantId])
        if (result.rowCount) {
          await client.query('DELETE FROM misio.oauth WHERE guest_id = $1 AND grant_id = $2', [guest.id, grantId])
        }
        await checkTime(client, guest)
      })
    },
  }
}
