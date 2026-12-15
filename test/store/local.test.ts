import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Pool } from 'pg'
import { DomainError, MAX_MESSAGES } from '../../src/contracts/index.ts'
import type { CaseState, Grant, Snapshot } from '../../src/contracts/index.ts'
import { prepare } from '../../src/store/cases.ts'
import { createPool, createStore, startPurge } from '../../src/store/index.ts'
import { transaction } from '../../src/store/database.ts'

const initial: CaseState = {
  source: 'initial', version: 1, rules: { scenario: 'academia', capacity: 6, day: 'jueves' }, decision: null,
}
const snapshot: Snapshot = {
  guest: { id: 'visitante', expiresAt: 100 }, now: 1, scenario: 'academia',
  grant: null, state: initial, messages: [],
}
const grant: Grant = {
  id: 'permiso', guestId: snapshot.guest.id, clientId: 'panel', scenario: 'academia',
  scopes: ['case:read'], revokedAt: null, expiresAt: 100,
}

test('la configuración exige una base explícita y no muestra la URL en errores', async () => {
  for (const url of ['', 'postgresql://ajeno:ejemplo@host/misio', 'postgres://misio_app:ejemplo@host/otra',
    'postgres://misio_app:ejemplo@host/misio?options=otra', 'postgres://misio_app:ejemplo@/misio']) {
    assert.throws(() => createPool(url), { message: 'Configuración de PostgreSQL inválida' })
  }
  const pool = createPool('postgresql://misio_app:ejemplo@db.invalid/misio_test')
  assert.equal(pool.options.max, 8)
  assert.ok(pool.options.lock_timeout && pool.options.statement_timeout &&
    pool.options.lock_timeout < pool.options.statement_timeout)
  createStore(pool)
  const stop = startPurge(pool, () => assert.fail())
  await stop()
  assert.equal(pool.totalCount, 0)
  await pool.end()
})

test('la instantánea no permite cambiar de hilo ni saltarse una revisión', () => {
  assert.throws(() => prepare(snapshot, () => ({ result: 0, state: { ...initial, version: 3 } })),
    new DomainError('VERSION_CONFLICT'))
  assert.throws(() => prepare(snapshot, current => {
    current.state!.rules = {
      scenario: 'agenda', count: 1, minutes: 45, start: '09:00', end: '10:00', excludedDays: [],
    }
    return { result: 0, state: current.state! }
  }), new DomainError('FORBIDDEN'))
  assert.equal(snapshot.state?.rules.scenario, 'academia')
  const append = Array.from({ length: 30 }, (_, i) => ({ role: 'user' as const, text: String(i) }))
  assert.deepEqual(prepare(snapshot, () => ({ result: 1, append })).messages, append.slice(-MAX_MESSAGES))
})

test('el panel no puede añadir mensajes, confirmar ni proponer con permiso de lectura', () => {
  const change = { ...initial, version: 2 }
  assert.throws(() => prepare({ ...snapshot, grant }, () => ({ result: 0, state: change })),
    new DomainError('FORBIDDEN'))
  assert.throws(() => prepare({ ...snapshot, grant }, () => ({
    result: 0, append: [{ role: 'user', text: 'ejemplo' }],
  })), new DomainError('FORBIDDEN'))
  assert.throws(() => prepare({ ...snapshot, grant: { ...grant, scopes: ['case:read', 'case:propose'] } }, () => ({
    result: 0, state: { ...initial, decision: { version: 1, optionId: 'viernes', action: 'confirm' } },
  })), new DomainError('FORBIDDEN'))
})

test('una decisión terminal es inmutable y la repetición idéntica no genera escritura', () => {
  const decision = { version: 1, optionId: 'viernes', action: 'confirm' } as const
  const terminal = { ...snapshot, state: { ...initial, decision } }
  assert.deepEqual(prepare(terminal, current => ({ result: 1, state: current.state! })), { result: 1 })
  assert.throws(() => prepare(terminal, current => {
    current.state!.decision!.action = 'discard'
    return { result: 1, state: current.state! }
  }), new DomainError('ALREADY_DECIDED'))
  assert.equal(terminal.state.decision.action, 'confirm')
})

test('un fallo de confirmación no entrega el resultado y se descarta la conexión si falla la reversión', async () => {
  for (const breakRollback of [false, true]) {
    const commands: string[] = []
    const client = {
      async query(sql: string) {
        commands.push(sql)
        if (sql === 'COMMIT' || (sql === 'ROLLBACK' && breakRollback)) throw new Error(sql)
      },
      release(discard: boolean) { commands.push(discard ? 'descartar' : 'liberar') },
    }
    const pool = { connect: async () => client } as unknown as Pool
    await assert.rejects(transaction(pool, async () => 1), { message: 'COMMIT' })
    assert.deepEqual(commands, [
      'BEGIN ISOLATION LEVEL READ COMMITTED', 'COMMIT', 'ROLLBACK', breakRollback ? 'descartar' : 'liberar',
    ])
  }
})

test('la purga no se solapa, omite los detalles del fallo y el cierre espera al trabajo pendiente', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const pending = Promise.withResolvers<void>()
  let calls = 0
  const pool = { query() { calls++; return pending.promise } } as unknown as Pool
  const onError = t.mock.fn()
  const stop = startPurge(pool, onError)
  t.mock.timers.tick(180_000)
  assert.equal(calls, 1)
  const stopped = stop()
  pending.reject(new Error('Detalle de prueba'))
  await stopped
  assert.equal(onError.mock.callCount(), 1)
  assert.deepEqual(onError.mock.calls[0].arguments, [])
  t.mock.timers.tick(60_000)
  assert.equal(calls, 1)
})
