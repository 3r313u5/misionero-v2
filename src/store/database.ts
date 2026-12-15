// area: datos
import { readFile } from 'node:fs/promises'
import { Pool } from 'pg'
import type { PoolClient } from 'pg'

const VERSION = 1

export function createPool(url: string): Pool {
  // Sin URL explícita pg recurriría a la base y al usuario locales.
  try {
    const db = new URL(url)
    if (!['postgres:', 'postgresql:'].includes(db.protocol) || !db.hostname || !db.password ||
        !['misio_owner', 'misio_app'].includes(db.username) ||
        !['/misio', '/misio_test'].includes(db.pathname) || db.hash ||
        (db.search && db.search !== '?sslmode=verify-full')) throw new Error()

    const pool = new Pool({
      user: db.username,
      password: decodeURIComponent(db.password),
      host: db.hostname.replace(/^\[|\]$/g, ''),
      port: db.port ? Number(db.port) : undefined,
      database: db.pathname.slice(1),
      ssl: db.search ? { rejectUnauthorized: true } : false,
      application_name: 'misionero',
      max: db.username === 'misio_app' ? 8 : 2,
      connectionTimeoutMillis: 3_000,
      idleTimeoutMillis: 30_000,
      statement_timeout: 5_000,
      lock_timeout: 2_000,
      idle_in_transaction_session_timeout: 5_000,
      query_timeout: 7_000,
    })
    // pg retira el cliente inactivo roto. No imprimir el error, que puede contener datos.
    pool.on('error', () => {})
    return pool
  } catch {
    throw new Error('Configuración de PostgreSQL inválida')
  }
}

export async function transaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  let discard = false
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch {
      discard = true
    }
    throw error
  } finally {
    client.release(discard)
  }
}

const compatible = `current_setting('server_version_num')::integer / 10000 = 18
  AND current_database() IN ('misio', 'misio_test')
  AND rolname = current_user AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
  AND NOT rolreplication AND NOT rolbypassrls`

export async function migrate(pool: Pool): Promise<void> {
  await transaction(pool, async client => {
    const owner = await client.query(`SELECT 1 FROM pg_roles WHERE ${compatible}
      AND current_user = 'misio_owner'`)
    if (!owner.rowCount) throw new Error('Base o rol de migración incorrecto')
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('misio.schema', 0))")
    await client.query('CREATE TABLE IF NOT EXISTS misio.schema_version (version integer PRIMARY KEY)')
    const { rows } = await client.query<{ version: number }>(
      'SELECT version FROM misio.schema_version ORDER BY version DESC LIMIT 1')
    if (rows[0]?.version === VERSION) return
    if (rows.length) throw new Error('Versión de esquema incompatible')

    await client.query(await readFile(new URL('../../db/001.sql', import.meta.url), 'utf8'))
    await client.query('INSERT INTO misio.schema_version (version) VALUES ($1)', [VERSION])
  })
}

export async function ready(pool: Pool): Promise<void> {
  const { rowCount } = await pool.query(`SELECT 1 FROM pg_roles WHERE ${compatible}
    AND current_user = 'misio_app'
    AND NOT pg_has_role(current_user, 'misio_owner', 'MEMBER')
    AND NOT has_schema_privilege('misio', 'CREATE')
    AND (SELECT max(version) FROM misio.schema_version) = $1`, [VERSION])
  if (!rowCount) throw new Error('PostgreSQL no está preparado para la aplicación')
}

// Una sola petición al servidor. Cada borrado usa el índice de caducidad pertinente.
// La vigencia se comprueba en cada acceso, con independencia de este mantenimiento.
export async function purge(pool: Pool): Promise<void> {
  await pool.query(`
    DELETE FROM misio.guests WHERE expires_ms <= floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint;
    DELETE FROM misio.grants WHERE expires_ms <= floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint;
    DELETE FROM misio.oauth WHERE expires_ms <= floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint;
    DELETE FROM misio.ai_days WHERE utc_day < (statement_timestamp() AT TIME ZONE 'UTC')::date;
  `)
}

export function startPurge(pool: Pool, onError: () => void): () => Promise<void> {
  let pending: Promise<void> | undefined
  const timer = setInterval(() => {
    pending ??= purge(pool).catch(() => onError()).finally(() => { pending = undefined })
  }, 60_000)
  timer.unref()
  return async () => {
    clearInterval(timer)
    await pending
  }
}
