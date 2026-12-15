import assert from 'node:assert/strict'
import test from 'node:test'
import type { Change, Decision, Proposal, Thread } from '../../src/contracts/index.ts'
import { createService } from '../../src/domain/index.ts'
import { createMemoryStore } from './memory.ts'

const enlarge: Proposal = { version: 1, change: { scenario: 'academia', capacity: 7 } }
const thursday: Decision = { version: 2, optionId: 'jueves', action: 'confirm' }

test('la web revisa la propuesta del panel, rechaza la antigua y registra una plaza incluso tras reiniciar', async () => {
  const { store, metrics } = createMemoryStore()
  const { web, mcp, access } = createService({ store })
  await web.createGuest('a')
  const first = await web.read('a', 'academia')
  assert.equal(first.case.version, 1)
  assert.deepEqual(first.case.options.map(o => [o.id, o.occupied, o.capacity]), [['viernes', 4, 6]])
  await assert.rejects(web.decide('a', 'academia', { ...thursday, version: 1 }), { code: 'OPTION_UNAVAILABLE' })
  await access.authorize('a', { id: 'g', clientId: 'panel', scenario: 'academia', scopes: ['case:read', 'case:propose'] })
  const second = await mcp.propose('g', enlarge)
  assert.equal(second.version, 2)
  assert.equal(second.source, 'mcp')
  assert.deepEqual(second.options.map(o => [o.id, o.occupied, o.capacity]), [['jueves', 6, 7], ['viernes', 4, 6]])
  assert.deepEqual(await web.read('a', 'academia'), { case: second, messages: [] })
  const stale: Decision = { version: 1, optionId: 'viernes', action: 'confirm' }
  await assert.rejects(web.decide('a', 'academia', stale), { code: 'VERSION_CONFLICT' })
  await assert.rejects(mcp.propose('g', enlarge), { code: 'VERSION_CONFLICT' })
  assert.deepEqual(await web.propose('a', 'academia', { ...enlarge, version: 2 }), { case: second, messages: [] })
  assert.equal(metrics.writes, 1)

  const confirmed = await web.decide('a', 'academia', thursday)
  const restarted = createService({ store })
  const repeats = await Promise.all([1, 2, 3].map(() => restarted.web.decide('a', 'academia', thursday)))
  for (const repeat of repeats) assert.deepEqual(repeat, confirmed)
  assert.deepEqual(confirmed.case.decision, thursday)
  assert.equal(confirmed.case.options[0].occupied, 7)
  assert.deepEqual(await restarted.mcp.read('g'), confirmed.case)
  await assert.rejects(web.decide('a', 'academia', { ...thursday, action: 'discard' }), { code: 'ALREADY_DECIDED' })
  await assert.rejects(web.decide('a', 'academia', { ...thursday, optionId: 'viernes' }), { code: 'ALREADY_DECIDED' })
  await assert.rejects(mcp.propose('g', { ...enlarge, version: 2 }), { code: 'ALREADY_DECIDED' })
  assert.equal(metrics.decisions, 1)
  assert.equal(metrics.writes, 2)
  assert.equal(metrics.calls, 0)
})

test('dos decisiones simultáneas incompatibles producen una decisión y un conflicto', async () => {
  const { store, metrics } = createMemoryStore()
  const { web } = createService({ store })
  await web.createGuest('a')
  await web.propose('a', 'academia', enlarge)
  const attempts = await Promise.allSettled([
    web.decide('a', 'academia', thursday),
    web.decide('a', 'academia', { ...thursday, optionId: 'viernes' }),
  ])
  assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1)
  assert.deepEqual(attempts.flatMap(r => r.status === 'rejected' ? [r.reason.code] : []), ['ALREADY_DECIDED'])
  assert.equal(metrics.decisions, 1)
  const final = await web.read('a', 'academia')
  assert.equal(final.case.options.reduce((total, o) => total + (o.occupied ?? 0), 0), 11)
})

test('descartar cierra la opción sin reservar y también es idempotente', async () => {
  const { store, metrics } = createMemoryStore()
  const { web } = createService({ store })
  await web.createGuest('b')
  const discard: Decision = { action: 'discard', optionId: 'viernes', version: 1 }
  const result = await web.decide('b', 'academia', discard)
  assert.deepEqual(result.case.decision, discard)
  assert.equal(result.case.options[0].occupied, 4)
  assert.deepEqual(await web.decide('b', 'academia', discard), result)
  await assert.rejects(web.propose('b', 'academia', enlarge), { code: 'ALREADY_DECIDED' })
  assert.equal(metrics.decisions, 1)
})

test('cambiar de día conserva el aforo y reducirlo retira la opción anterior', async () => {
  const { store } = createMemoryStore()
  const { web } = createService({ store })
  await web.createGuest('a')
  await web.propose('a', 'academia', enlarge)
  const friday = await web.propose('a', 'academia', { version: 2, change: { scenario: 'academia', day: 'viernes' } })
  assert.deepEqual(friday.case.options.map(option => option.id), ['viernes', 'jueves'])
  const reduced = await web.propose('a', 'academia', { version: 3, change: { scenario: 'academia', capacity: 6 } })
  assert.deepEqual(reduced.case.rules, { scenario: 'academia', day: 'viernes', capacity: 6 })
  assert.deepEqual(reduced.case.options.map(option => option.id), ['viernes'])
  await assert.rejects(web.decide('a', 'academia', thursday), { code: 'VERSION_CONFLICT' })
  await assert.rejects(web.decide('a', 'academia', { ...thursday, version: 4 }), { code: 'OPTION_UNAVAILABLE' })
})

test('la agenda acumula correcciones, restaura días y calcula un plan completo sin IA', async () => {
  const { store, metrics } = createMemoryStore()
  const { web } = createService({ store })
  await web.createGuest('a')
  const days = (thread: Thread) => thread.case.options[0].slots.map(slot => slot.day)
  assert.deepEqual(days(await web.read('a', 'agenda')), ['jueves', 'viernes', 'sábado'])
  const withoutSat = await web.propose('a', 'agenda', {
    version: 1, change: { scenario: 'agenda', excludeDays: ['sábado'] },
  })
  assert.deepEqual(days(withoutSat), ['jueves', 'viernes', 'domingo'])
  const sooner = await web.propose('a', 'agenda', { version: 2, change: { scenario: 'agenda', end: '18:00' } })
  assert.deepEqual(sooner.case.rules, {
    scenario: 'agenda', minutes: 45, count: 3, start: '09:00', end: '18:00', excludedDays: ['sábado'],
  })
  assert.deepEqual(sooner.case.options[0].slots, [
    { day: 'viernes', start: '17:00', end: '17:45' },
    { day: 'domingo', start: '09:00', end: '09:45' },
    { day: 'lunes', start: '15:00', end: '15:45' },
  ])
  assert.deepEqual(sooner.messages, [])
  const partial = await web.propose('a', 'agenda', {
    version: 3, change: { scenario: 'agenda', start: '17:30', minutes: 60, excludeDays: ['domingo'] },
  })
  assert.deepEqual(partial.case.options, [])
  const decision: Decision = { action: 'confirm', optionId: 'plan', version: 4 }
  await assert.rejects(web.decide('a', 'agenda', decision), { code: 'OPTION_UNAVAILABLE' })
  const available = await web.propose('a', 'agenda', {
    version: 4, change: { scenario: 'agenda', start: '10:15', includeDays: ['sábado'] },
  })
  assert.deepEqual(available.case.rules, {
    scenario: 'agenda', minutes: 60, count: 3, start: '10:15', end: '18:00', excludedDays: ['domingo'],
  })
  assert.deepEqual(available.case.options[0].slots[1], { day: 'sábado', start: '10:15', end: '11:15' })
  await assert.rejects(web.decide('a', 'agenda', { ...decision, version: 2 }), { code: 'VERSION_CONFLICT' })
  const final = await web.decide('a', 'agenda', { ...decision, version: 5 })
  assert.equal(final.case.decision?.optionId, 'plan')
  assert.equal(metrics.calls, 0)
})

test('un hueco puede terminar en el límite exacto y no se cambia la versión al repetir la misma regla', async () => {
  const { store, metrics } = createMemoryStore()
  const { web } = createService({ store })
  await web.createGuest('a')
  const change: Change = { scenario: 'agenda', count: 1, start: '18:30', end: '19:00', minutes: 30 }
  const result = await web.propose('a', 'agenda', { version: 1, change })
  assert.deepEqual(result.case.options, [{
    id: 'plan', label: '1 hueco de 30 minutos', slots: [{ day: 'jueves', start: '18:30', end: '19:00' }],
  }])
  assert.deepEqual(await web.propose('a', 'agenda', { version: 2, change }), result)
  assert.equal(metrics.writes, 1)
})

test('configurar un rol cambia su regla sin conceder poderes de registro', async () => {
  const { store } = createMemoryStore()
  const { web } = createService({
    store, policy: { recepcion: { maxText: 4 }, planificacion: { maxCount: 3 }, revision: { maxCapacity: 6 } },
  })
  await web.createGuest('a')
  const academy = await web.read('a', 'academia')
  assert.deepEqual(academy.case.roles.map(r => r.id), ['recepcion', 'planificacion', 'revision', 'registro'])
  assert.match(academy.case.roles[0].detail, /4 caracteres/)
  assert.match(academy.case.roles[2].detail, /hasta 6/)
  await assert.rejects(web.chat('a', 'agenda', { version: 1, text: 'largo', consent: true }), { code: 'INVALID_INPUT' })
  await assert.rejects(web.propose('a', 'academia', enlarge), { code: 'INVALID_INPUT' })
  await assert.rejects(web.propose('a', 'agenda', { version: 1, change: { scenario: 'agenda', count: 4 } }),
    { code: 'INVALID_INPUT' })
  await createService({ store }).web.propose('a', 'academia', enlarge)
  await assert.rejects(web.decide('a', 'academia', thursday), { code: 'OPTION_UNAVAILABLE' })
  assert.throws(() => createService({ store, policy: { planificacion: { maxCount: 100 } } }), { code: 'INVALID_INPUT' })
})

test('JSON inválido, campos de decisión encubiertos y cambios de escenario no mutan el hilo', async () => {
  const { store, metrics } = createMemoryStore()
  const { web } = createService({ store })
  await web.createGuest('a')
  const invalid: unknown[] = [
    null, {}, { scenario: 'agenda' }, { scenario: 'academia', day: 'jueves' }, { count: 1 },
    ...[
      { minutes: 50 }, { minutes: 0 }, { count: 2.5 }, { count: 6 }, { start: '20:00' }, { end: '24:00' },
      { start: '6:00' }, { end: '08:59' }, { end: null }, { excludeDays: ['sabado'] },
      { excludeDays: ['lunes', 'lunes'] }, { excludeDays: [] }, { excludeDays: ['martes'], includeDays: ['martes'] },
      { includeDays: 'miércoles' }, { count: 2, decision: thursday }, { count: 2, options: [] },
    ].map(fields => ({ scenario: 'agenda', ...fields })),
  ]
  for (const change of invalid) {
    await assert.rejects(web.propose('a', 'agenda', { version: 1, change: change as Change }), { code: 'INVALID_INPUT' })
  }
  for (const input of [null, {}, { ...enlarge, version: -1 }, { ...enlarge, decision: thursday },
    { version: 1, change: { scenario: 'academia', capacity: 8 } }]) {
    await assert.rejects(web.propose('a', 'academia', input as Proposal), { code: 'INVALID_INPUT' })
  }
  await assert.rejects(web.decide('a', 'agenda', { action: 'maybe' } as unknown as Decision), { code: 'INVALID_INPUT' })
  assert.equal(metrics.writes, 0)
})
