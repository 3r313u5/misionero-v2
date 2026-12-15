// area: datos
import type { Pool } from 'pg'
import { DomainError } from '../contracts/index.ts'
import type { Guest, Store } from '../contracts/index.ts'
import { accessStore, checkTime, lockGuest } from './access.ts'
import { withCase } from './cases.ts'
import { transaction } from './database.ts'
import { oauthStore } from './oauth.ts'

export { createPool, migrate, purge, ready, startPurge } from './database.ts'

export function createStore(pool: Pool): Store {
  return {
    ...accessStore(pool),
    oauth: oauthStore(pool),
    withCase: (key, run) => withCase(pool, key, run),

    async reserveAi(guestId, { global, perGuest }) {
      if (![global, perGuest].every(n => Number.isSafeInteger(n) && n > 0)) throw new DomainError('AI_QUOTA')
      await transaction(pool, async client => {
        // El UPDATE arbitra la última unidad del invitado. Si el agregado diario
        // ya está lleno se revierte también este incremento, en la misma transacción.
        const { rows } = await client.query<Guest>(`UPDATE misio.guests SET ai_used = ai_used + 1
          WHERE id = $1 AND ai_used < $2 AND expires_ms > misio.clock_ms()
          RETURNING id, expires_ms::float8 AS "expiresAt"`, [guestId, perGuest])
        if (!rows.length) {
          await checkTime(client, await lockGuest(client, { guestId }))
          throw new DomainError('AI_QUOTA')
        }
        const { rowCount } = await client.query(`INSERT INTO misio.ai_days AS d (utc_day, used)
          VALUES ((clock_timestamp() AT TIME ZONE 'UTC')::date, 1)
          ON CONFLICT (utc_day) DO UPDATE SET used = d.used + 1 WHERE d.used < $1`, [global])
        await checkTime(client, rows[0])
        if (!rowCount) throw new DomainError('AI_QUOTA')
      })
    },
  }
}
