import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { Pool, PoolClient } from 'pg'
import { DomainError, GUEST_TTL_MS, MAX_MESSAGES } from '../../src/contracts/index.ts'
import type { Decision, ErrorCode, Grant, Store } from '../../src/contracts/index.ts'
import { createService } from '../../src/domain/index.ts'
import { createPool, createStore, migrate, purge, ready } from '../../src/store/index.ts'

const configured = process.env.TEST_DATABASE_URL || process.env.TEST_MIGRATION_DATABASE_URL
const skip = process.platform !== 'linux' || (!configured && !process.env.CI)

function testUrl(value: string | undefined, role: string): string {
  if (!value || !URL.canParse(value)) throw new Error('Falta la URL de prueba')
  const url = new URL(value)
  if (url.pathname !== '/misio_test' || url.username !== role) throw new Error('Se requiere misio_test y su rol de prueba')
  return value
}

const id = () => randomBytes(32).toString('base64url')
const digest = (key: string) => createHash('sha256').update(key).digest()
const request = () => ({
  id: id(), clientId: 'panel-ficticio', scenario: 'academia' as const,
  scopes: ['case:read', 'case:propose'] as Grant['scopes'],
})

async function denied(promise: Promise<unknown>, code: ErrorCode) {
  await assert.rejects(promise, (e: unknown) => e instanceof DomainError && e.code === code)
}

function accepted(results: PromiseSettledResult<unknown>[], expected: number, error: ErrorCode) {
  assert.equal(results.filter(r => r.status === 'fulfilled').length, expected)
  for (const result of results) {
    if (result.status === 'rejected') assert.ok(result.reason instanceof DomainError && result.reason.code === error)
  }
}

// La operación debe estar esperando en PostgreSQL antes de confirmar la revocación
// o el vencimiento. Solo el test observa pg_locks, con un límite inferior al lock_timeout.
async function blockedAccess(owner: Pool, change: (c: PoolClient) => Promise<unknown>,
  access: () => Promise<unknown>, code: ErrorCode) {
  const blocker = await owner.connect()
  try {
    await blocker.query('BEGIN')
    await change(blocker)
    const result = access().then(() => null, (error: unknown) => error)
    let waiting = false
    for (let attempt = 0; attempt < 100 && !waiting; attempt++) {
      const locks = await blocker.query(`SELECT 1 FROM pg_locks
        WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid)) LIMIT 1`)
      waiting = !!locks.rowCount
      if (!waiting) await delay(5)
    }
    await blocker.query('COMMIT')
    const error = await result
    assert.ok(waiting, 'La petición no esperó el bloqueo de la prueba')
    assert.ok(error instanceof DomainError && error.code === code)
  } catch (error) {
    await blocker.query('ROLLBACK')
    throw error
  } finally {
    blocker.release()
  }
}

test('PostgreSQL 18 exclusivo con el dominio real', { skip }, async t => {
  const appUrl = testUrl(process.env.TEST_DATABASE_URL, 'misio_app')
  const ownerUrl = testUrl(process.env.TEST_MIGRATION_DATABASE_URL, 'misio_owner')
  if (new URL(appUrl).host !== new URL(ownerUrl).host) throw new Error('Las bases de prueba no coinciden')
  const owner = createPool(ownerUrl)
  let pool = createPool(appUrl)
  let isolated = false
  t.after(async () => {
    try {
      // Base efímera comprobada vacía y reservada a esta suite. Quedan el esquema
      // y los roles para poder arrancar después la imagen de CI sobre la misma base.
      if (isolated) await owner.query('DELETE FROM misio.guests; DELETE FROM misio.oauth; DELETE FROM misio.ai_days')
    } finally {
      await Promise.all([owner.end(), pool.end()])
    }
  })

  await Promise.all([migrate(owner), migrate(owner)])
  await ready(pool)
  await assert.rejects(migrate(pool))
  await assert.rejects(ready(owner))
  await assert.rejects(pool.query('UPDATE misio.guests SET expires_ms = 0 WHERE false'), { code: '42501' })
  await assert.rejects(pool.query('CREATE TABLE misio.sobrante (id int)'), { code: '42501' })
  const empty = await owner.query(`SELECT 1 FROM misio.guests UNION ALL SELECT 1 FROM misio.oauth
    UNION ALL SELECT 1 FROM misio.ai_days LIMIT 1`)
  assert.equal(empty.rowCount, 0, 'Se requiere una base efímera vacía')
  isolated = true

  let store: Store = createStore(pool)
  let service = createService({ store })
  const a = id()
  const b = id()
  const [first, second] = await Promise.all([service.web.createGuest(a), service.web.createGuest(b)])
  const grant = await service.access.authorize(a, request())
  const key = { guestId: a, scenario: 'academia' as const }

  await t.test('el alta limita la sesión a 24 horas y un alta repetida no puede renovarla', async () => {
    const guest = { id: id(), expiresAt: Date.now() + 2 * GUEST_TTL_MS }
    await store.createGuest(guest)
    const before = await store.getGuest(guest.id)
    assert.ok(before && before.expiresAt < guest.expiresAt)
    const lifetime = await owner.query('SELECT (expires_ms - created_ms)::integer AS ms FROM misio.guests WHERE id = $1',
      [guest.id])
    assert.ok(lifetime.rows[0].ms <= GUEST_TTL_MS)
    await denied(store.createGuest(guest), 'SESSION_EXPIRED')
    assert.deepEqual(await store.getGuest(guest.id), before)
  })

  await t.test('sesiones aisladas, veinte mensajes por hilo y ninguna transcripción en MCP', async () => {
    const before = await service.web.getGuest(a)
    const history = Array.from({ length: 28 }, (_, i) => ({ role: 'user' as const, text: `Turno ${i}` }))
    await store.withCase(key, () => ({ result: undefined, append: history.slice(0, 18) }))
    await store.withCase(key, () => ({ result: undefined, append: history.slice(18) }))
    assert.deepEqual((await service.web.read(a, 'academia')).messages, history.slice(-MAX_MESSAGES))
    assert.deepEqual((await service.web.read(a, 'agenda')).messages, [])
    assert.deepEqual((await service.web.read(b, 'academia')).messages, [])
    assert.deepEqual(await service.web.getGuest(a), before)
    const snap = await store.withCase({ grantId: grant.id }, snapshot => ({ result: snapshot }))
    assert.deepEqual(snap.messages, [])
    assert.equal(snap.guest.id, a)
    assert.equal(snap.scenario, grant.scenario)
    assert.deepEqual(snap.grant, grant)
    assert.ok(!('messages' in await service.mcp.read(grant.id)))
    assert.deepEqual(await service.web.listGrants(b), [])
    await service.web.revoke(b, grant.id)
    assert.deepEqual(await service.access.resolve(grant.id), grant)
    await denied(store.addGrant({ ...grant, guestId: b, expiresAt: Math.min(grant.expiresAt, second.expiresAt) }),
      'FORBIDDEN')
    assert.deepEqual(await store.getGrant(grant.id), grant)
    const stored = await owner.query(`SELECT jsonb_array_length(messages) AS count FROM misio.cases
      WHERE guest_id = $1 AND scenario = 'academia'`, [a])
    assert.equal(stored.rows[0].count, MAX_MESSAGES)
  })

  await t.test('dos primeras escrituras simultáneas y rechazo de la versión obsoleta', async () => {
    const proposal = { version: 1, change: { scenario: 'academia' as const, capacity: 7 as const } }
    const writes = await Promise.allSettled([
      service.mcp.propose(grant.id, proposal),
      service.web.propose(a, 'academia', proposal),
    ])
    accepted(writes, 1, 'VERSION_CONFLICT')
    assert.equal((await service.mcp.read(grant.id)).version, 2)
    assert.equal((await service.web.read(b, 'academia')).case.version, 1)
    await denied(service.web.decide(a, 'academia', { version: 1, optionId: 'viernes', action: 'confirm' }),
      'VERSION_CONFLICT')
    await denied(service.mcp.propose(grant.id, proposal), 'VERSION_CONFLICT')
    assert.equal((await service.web.read(a, 'academia')).case.decision, null)
  })

  await t.test('doble confirmación, reinicio, tres reintentos y una sola plaza ocupada', async () => {
    const decision: Decision = { version: 2, optionId: 'jueves', action: 'confirm' }
    const decide = () => service.web.decide(a, 'academia', decision)
    const [left, right] = await Promise.all([decide(), decide()])
    assert.deepEqual(left, right)
    assert.deepEqual(left.case.decision, decision)
    assert.equal(left.case.options.find(o => o.id === 'jueves')?.occupied, 7)
    const stamp = async () => (await owner.query(`SELECT xmin::text AS revision FROM misio.cases
      WHERE guest_id = $1 AND scenario = 'academia' AND state->'decision' IS NOT NULL`, [a])).rows[0].revision
    const saved = await stamp()

    await pool.end()
    await migrate(owner)
    pool = createPool(appUrl)
    await ready(pool)
    store = createStore(pool)
    service = createService({ store })
    for (const retry of await Promise.all([decide(), decide(), decide()])) assert.deepEqual(retry, left)
    await denied(service.web.decide(a, 'academia', { ...decision, action: 'discard' }), 'ALREADY_DECIDED')
    await denied(service.web.decide(a, 'academia', { ...decision, optionId: 'viernes' }), 'ALREADY_DECIDED')
    assert.deepEqual(await service.mcp.read(grant.id), left.case)
    assert.equal(await stamp(), saved)
    assert.equal((await owner.query('SELECT 1 FROM misio.ai_days')).rowCount, 0)
  })

  await t.test('confirmar y descartar en paralelo dejan una sola decisión terminal', async () => {
    const decision: Decision = { version: 1, optionId: 'plan', action: 'confirm' }
    const writes = await Promise.allSettled([
      service.web.decide(b, 'agenda', decision),
      service.web.decide(b, 'agenda', { ...decision, action: 'discard' }),
    ])
    accepted(writes, 1, 'ALREADY_DECIDED')
    const winner = writes.find(result => result.status === 'fulfilled')
    assert.deepEqual((await service.web.read(b, 'agenda')).case.decision, winner?.value.case.decision)
    assert.equal((await service.web.read(a, 'agenda')).case.decision, null)
  })

  await t.test('OAuth con clave digerida, caducidad máxima, consumo único y desconexión', async () => {
    const code = id()
    const token = id()
    const record = { grantId: grant.id, guestId: a, purpose: 'ejemplo' }
    const later = first.expiresAt + GUEST_TTL_MS
    await store.oauth.put(code, record, later)
    await denied(store.oauth.put(code, { ...record, purpose: 'otro' }, later), 'FORBIDDEN')
    assert.deepEqual(await store.oauth.get(code), record)
    const saved = await owner.query('SELECT expires_ms::float8 AS expiry FROM misio.oauth WHERE key_hash = $1',
      [digest(code)])
    assert.equal(saved.rows[0].expiry, grant.expiresAt)
    const uses = await Promise.all([store.oauth.take(code), store.oauth.take(code), store.oauth.take(code)])
    assert.deepEqual(uses.filter(Boolean), [record])
    assert.equal(await store.oauth.get(code), null)
    await denied(store.oauth.put(id(), { ...record, guestId: b }, later), 'FORBIDDEN')

    await store.oauth.put(token, record, later)
    await service.web.revoke(a, grant.id)
    await service.web.revoke(a, grant.id)
    assert.equal((await owner.query('SELECT 1 FROM misio.oauth WHERE key_hash = $1', [digest(token)])).rowCount, 0)
    assert.equal(await store.getGrant(grant.id), null)
    await denied(service.access.resolve(grant.id), 'FORBIDDEN')
    await denied(service.mcp.read(grant.id), 'FORBIDDEN')
    assert.equal(await store.oauth.take(token), null)
    await denied(store.oauth.put(id(), record, later), 'FORBIDDEN')
    await denied(store.addGrant(grant), 'FORBIDDEN')
    assert.deepEqual(await service.web.listGrants(a), [])

    const transient = id()
    await store.oauth.put(transient, { purpose: 'solicitud' }, Date.now() + 300_000)
    assert.deepEqual(await store.oauth.get(transient), { purpose: 'solicitud' })
    await store.oauth.delete(transient)
    assert.equal(await store.oauth.take(transient), null)
  })

  await t.test('un permiso caducado pierde sus documentos sin afectar a la sesión', async () => {
    const short = await service.access.authorize(b, request())
    const token = id()
    await store.oauth.put(token, { guestId: b, grantId: short.id }, short.expiresAt)
    await owner.query('UPDATE misio.grants SET expires_ms = misio.clock_ms() WHERE id = $1', [short.id])
    await denied(service.mcp.read(short.id), 'FORBIDDEN')
    assert.equal(await store.oauth.get(token), null)
    assert.equal(await store.getGrant(short.id), null)
    await purge(pool)
    const rows = await owner.query(`SELECT 1 FROM misio.grants WHERE id = $1
      UNION ALL SELECT 1 FROM misio.oauth WHERE grant_id = $1`, [short.id])
    assert.equal(rows.rowCount, 0)
    assert.equal((await service.web.getGuest(b)).id, b)
  })

  await t.test('una revocación por delante de la propuesta impide ejecutar el callback en espera', async () => {
    const access = await service.access.authorize(b, request())
    let ran = false
    await blockedAccess(owner, c => c.query('UPDATE misio.grants SET revoked_ms = misio.clock_ms() WHERE id = $1',
      [access.id]), () => store.withCase({ grantId: access.id }, () => {
      ran = true
      return { result: 1 }
    }), 'FORBIDDEN')
    assert.equal(ran, false)
    assert.equal((await service.web.read(b, 'academia')).case.version, 1)
  })

  await t.test('cuotas atómicas por invitado y día UTC, sin consumo parcial ni reembolso por fallo del modelo', async () => {
    const limit = { perGuest: 2, global: 8 }
    const reservations = await Promise.allSettled(Array.from({ length: 6 }, () => store.reserveAi(a, limit)))
    accepted(reservations, 2, 'AI_QUOTA')
    const used = async () => (await owner.query(`SELECT used::integer FROM misio.ai_days
      WHERE utc_day = (clock_timestamp() AT TIME ZONE 'UTC')::date`)).rows[0].used
    assert.equal(await used(), 2)
    const failing = createService({ store, budget: limit, ai: {
      async interpret() { throw new Error('Fallo ficticio') },
    } })
    await denied(failing.web.chat(b, 'academia', { version: 1, consent: true, text: 'Viernes' }), 'AI_UNAVAILABLE')
    assert.equal(await used(), 3)
    const global = { perGuest: 10, global: 4 }
    accepted(await Promise.allSettled([a, b, a, b].map(g => store.reserveAi(g, global))), 1, 'AI_QUOTA')
    assert.equal(await used(), 4)
    const counts = await owner.query('SELECT sum(ai_used)::integer AS total FROM misio.guests')
    assert.equal(counts.rows[0].total, 4)
    await denied(store.reserveAi(a, { perGuest: 0, global: 100 }), 'AI_QUOTA')
    assert.equal(await used(), 4)
  })

  await t.test('caducidad dura durante un bloqueo y purga en cascada, incluida la cuota del invitado', async () => {
    const current = await service.access.authorize(a, request())
    const beforeConsent = id()
    const linked = id()
    const leftover = id()
    const expired = id()
    const far = first.expiresAt + GUEST_TTL_MS
    await store.oauth.put(beforeConsent, { guestId: a }, far)
    await store.oauth.put(linked, { guestId: a, grantId: current.id }, far)
    await store.oauth.put(leftover, { purpose: 'sobrante' }, 1)
    await store.oauth.put(expired, { purpose: 'caducado' }, 1)
    assert.equal(await store.oauth.get(leftover), null)
    assert.equal(await store.oauth.take(expired), null)
    const ttl = await owner.query(`SELECT expires_ms::float8 AS expiry FROM misio.oauth WHERE key_hash = $1`,
      [digest(beforeConsent)])
    assert.equal(ttl.rows[0].expiry, current.expiresAt)
    await owner.query(`INSERT INTO misio.ai_days VALUES ((clock_timestamp() AT TIME ZONE 'UTC')::date - 1, 1)`)

    await blockedAccess(owner, c => c.query('UPDATE misio.guests SET expires_ms = misio.clock_ms() WHERE id = $1', [a]),
      () => service.web.read(a, 'academia'), 'SESSION_EXPIRED')
    assert.equal(await store.getGuest(a), null)
    await denied(service.web.listGrants(a), 'SESSION_EXPIRED')
    await denied(service.web.revoke(a, current.id), 'SESSION_EXPIRED')
    await denied(store.reserveAi(a, { perGuest: 10, global: 10 }), 'SESSION_EXPIRED')
    await denied(service.mcp.read(current.id), 'FORBIDDEN')
    assert.equal(await store.getGrant(current.id), null)
    assert.equal(await store.oauth.get(beforeConsent), null)
    assert.equal(await store.oauth.get(linked), null)
    await purge(pool)
    await purge(pool)
    const removed = await owner.query(`
      SELECT 1 FROM misio.guests WHERE id = $1
      UNION ALL SELECT 1 FROM misio.cases WHERE guest_id = $1
      UNION ALL SELECT 1 FROM misio.grants WHERE guest_id = $1
      UNION ALL SELECT 1 FROM misio.oauth WHERE guest_id = $1 OR key_hash = $2
      UNION ALL SELECT 1 FROM misio.ai_days WHERE utc_day < (clock_timestamp() AT TIME ZONE 'UTC')::date
    `, [a, digest(leftover)])
    assert.equal(removed.rowCount, 0)
    assert.equal((await service.web.getGuest(b)).id, b)
    assert.ok((await service.web.read(b, 'agenda')).case.decision)
    // El contador agregado no se libera si el visitante cambia de sesión.
    await denied(store.reserveAi(b, { perGuest: 10, global: 4 }), 'AI_QUOTA')
  })
})
