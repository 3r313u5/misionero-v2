// area: datos
import { createHash } from 'node:crypto'
import type { Pool } from 'pg'
import { DomainError, GUEST_TTL_MS } from '../contracts/index.ts'
import type { OAuthStore } from '../contracts/index.ts'
import { checkTime, lockGrant, lockGuest } from './access.ts'
import { transaction } from './database.ts'

function digest(key: string): Buffer {
  return createHash('sha256').update(key).digest()
}

function identifier(value: unknown, name: 'guestId' | 'grantId'): string | undefined {
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, name)) return
  const id = (value as Record<string, unknown>)[name]
  if (typeof id !== 'string' || !id) throw new DomainError('FORBIDDEN')
  return id
}

const valid = `o.expires_ms > misio.clock_ms()
  AND (o.guest_id IS NULL OR EXISTS (SELECT 1 FROM misio.guests g
    WHERE g.id = o.guest_id AND g.expires_ms > misio.clock_ms()))
  AND (o.grant_id IS NULL OR EXISTS (SELECT 1 FROM misio.grants a
    WHERE a.id = o.grant_id AND a.guest_id = o.guest_id AND a.revoked_ms IS NULL
      AND a.expires_ms > misio.clock_ms()))`

export function oauthStore(pool: Pool): OAuthStore {
  return {
    async put(key, value, expiresAt) {
      // El adaptador solo entrega huellas y metadatos. Antes del consentimiento
      // puede no existir permiso o incluso no haberse establecido la sesión.
      const guestId = identifier(value, 'guestId')
      const grantId = identifier(value, 'grantId')
      const body = JSON.stringify(value)
      if (body === undefined || !Number.isSafeInteger(expiresAt)) throw new DomainError('INVALID_INPUT')
      await transaction(pool, async client => {
        const guest = grantId ? await lockGuest(client, { grantId })
          : guestId ? await lockGuest(client, { guestId }) : null
        if (guestId && guestId !== guest?.id) throw new DomainError('FORBIDDEN')
        const grant = guest && grantId ? await lockGrant(client, guest.id, grantId) : null
        const until = Math.min(expiresAt, guest?.expiresAt ?? Infinity, grant?.expiresAt ?? Infinity)
        const { rowCount } = await client.query(`INSERT INTO misio.oauth
          (key_hash, guest_id, grant_id, body, expires_ms)
          VALUES ($1, $2, $3, $4::jsonb, least($5::bigint, misio.clock_ms() + $6::bigint))
          ON CONFLICT DO NOTHING`, [digest(key), guest?.id, grantId, body, until, GUEST_TTL_MS])
        if (!rowCount) throw new DomainError('FORBIDDEN')
        if (guest) await checkTime(client, guest, grant)
      })
    },

    async get(key) {
      const { rows } = await pool.query<{ body: unknown }>(`SELECT o.body FROM misio.oauth o
        WHERE o.key_hash = $1 AND ${valid}`, [digest(key)])
      return rows[0]?.body ?? null
    },

    async take(key) {
      // DELETE arbitra el consumo único incluso entre conexiones o tras un reinicio.
      const { rows } = await pool.query<{ body: unknown }>(`DELETE FROM misio.oauth o
        WHERE o.key_hash = $1 RETURNING CASE WHEN ${valid} THEN o.body END AS body`, [digest(key)])
      return rows[0]?.body ?? null
    },

    async delete(key) {
      await pool.query('DELETE FROM misio.oauth WHERE key_hash = $1', [digest(key)])
    },
  }
}
