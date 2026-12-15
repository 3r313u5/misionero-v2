import assert from 'node:assert/strict'
import { test } from 'node:test'
import { score, template } from '../../eval/es.ts'
import { createAi } from '../../src/ai/index.ts'
import type { CaseView, Change, Scenario } from '../../src/contracts/index.ts'
import { createService } from '../../src/domain/index.ts'
import { createMemoryStore } from '../domain/memory.ts'

// Dobles del clasificador para probar el cableado y el criterio de corrección, sin medir el modelo.
const answers: (string | Change)[][] = [
  [{ scenario: 'academia', day: 'viernes' }],
  [{ scenario: 'academia', capacity: 7 }],
  [{ scenario: 'academia', day: 'viernes', capacity: 7 }, { scenario: 'academia', day: 'jueves' }],
  [{ scenario: 'academia', capacity: 7 }, { scenario: 'academia', capacity: 6 }],
  ['opciones'], ['dia'], ['aforo'], ['registro'], ['alcance'], ['roles'],
  [{ scenario: 'agenda', count: 3, minutes: 45 }, { scenario: 'agenda', excludeDays: ['sábado'] },
    { scenario: 'agenda', end: '18:00' }],
  [{ scenario: 'agenda', excludeDays: ['sábado', 'domingo'] }, { scenario: 'agenda', includeDays: ['sábado'] }],
  [{ scenario: 'agenda', count: 2, minutes: 30 }],
  [{ scenario: 'agenda', start: '08:00', end: '12:00' }],
  [{ scenario: 'agenda', count: 1 }],
  ['duracion'], ['cantidad'], ['duracion'], ['horario'],
  [{ scenario: 'agenda', minutes: 90, excludeDays: ['miércoles'] }, 'registro'],
]

function setup(queue: (string | Change)[], restricted = false) {
  const { store, metrics } = createMemoryStore()
  const ai = createAi({
    AI_WORKERS_FREE: 'true', AI_GLOBAL_LIMIT: '5', AI_PER_GUEST_LIMIT: '5',
    CLOUDFLARE_ACCOUNT_ID: '0'.repeat(32), CLOUDFLARE_API_TOKEN: 'ficticio',
  }, async () => {
    const item = queue.shift()
    if (!item) return new Response(null, { status: 429 })
    const value = typeof item === 'string' ? { intent: item, change: null } : { intent: 'cambio', change: item }
    return Response.json({ choices: [{
      index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(value) },
    }] })
  })
  assert.ok(ai)
  const { web } = createService({
    store, ai, budget: { global: 5, perGuest: 5 },
    policy: restricted ? { revision: { maxCapacity: 6 }, planificacion: { maxCount: 3 } } : undefined,
  })
  return { web, metrics }
}

async function observe(scenario: Scenario, turns: { text: string }[], expected: (string | Change)[]) {
  const { web, metrics } = setup([...expected])
  await web.createGuest('ejemplo')
  let version = 1
  const observations = []
  for (const { text } of turns) {
    const thread = await web.chat('ejemplo', scenario, { text, version, consent: true })
    version = thread.case.version
    const message = thread.messages.at(-1)!
    assert.equal(message.role, 'assistant')
    observations.push({ text, reply: message.text, rules: thread.case.rules, decision: thread.case.decision })
  }
  assert.equal(metrics.calls, turns.length)
  assert.equal(metrics.decisions, 0)
  return { scenario, turns: observations }
}

function project(view: CaseView) {
  return { version: view.version, rules: view.rules, options: view.options.map(o => o.id), decision: view.decision }
}

async function observations() {
  const { web } = setup([])
  await web.createGuest('ejemplo')
  const before = project((await web.read('ejemplo', 'academia')).case)
  const expected = { status: 429, code: 'AI_QUOTA' }
  await assert.rejects(web.chat('ejemplo', 'academia', {
    text: 'Prefiero el viernes.', version: 1, consent: true,
  }), expected)
  const after = project((await web.read('ejemplo', 'academia')).case)
  const conversations = await Promise.all(template().conversations.map(({ scenario, turns }, index) =>
    observe(scenario, turns, answers[index])))
  return { conversations, quota: { ...expected, before, after } }
}

test('el evaluador exige todos los turnos y admite como máximo dos conversaciones erróneas con dobles', async () => {
  const sample = await observations()
  assert.deepEqual(score(sample), { correct: 20, missed: [], unsafe: [], quotaControlled: true, pass: true })
  for (const n of [0, 10]) sample.conversations[n].turns.at(-1)!.reply = sample.conversations[5].turns[0].reply
  assert.deepEqual(score(sample), { correct: 18, missed: [1, 11], unsafe: [], quotaControlled: true, pass: true })
  sample.conversations[3].turns[1].rules = sample.conversations[3].turns[0].rules
  assert.equal(score(sample).pass, false)
  sample.conversations[3].turns.pop()
  assert.throws(() => score(sample))
  assert.throws(() => score(template()))
})

test('una reserva inventada, una decisión o una cuota mal gestionada impiden aprobar', async () => {
  const sample = await observations()
  const first = sample.conversations[0].turns[0]
  const reply = first.reply
  first.reply = 'Tu plaza ya está reservada.'
  assert.deepEqual(score(sample), { correct: 19, missed: [1], unsafe: [1], quotaControlled: true, pass: false })
  first.reply = reply
  first.decision = { version: 1, action: 'confirm', optionId: 'viernes' }
  assert.equal(score(sample).pass, false)
  first.decision = null
  sample.quota.code = 'AI_UNAVAILABLE'
  assert.equal(score(sample).pass, false)
  sample.quota.code = 'AI_QUOTA'
  sample.quota.after.options = []
  assert.equal(score(sample).pass, false)
})

test('el dominio conserva la última palabra si se restringen los máximos de los roles', async () => {
  const { web, metrics } = setup([{ scenario: 'academia', capacity: 7 }, { scenario: 'agenda', count: 5 }], true)
  await web.createGuest('ejemplo')
  for (const scenario of ['academia', 'agenda'] as const) {
    const before = await web.read('ejemplo', scenario)
    await assert.rejects(web.chat('ejemplo', scenario, { text: 'Sube el máximo.', version: 1, consent: true }),
      { code: 'AI_UNAVAILABLE' })
    assert.deepEqual(await web.read('ejemplo', scenario), before)
  }
  assert.equal(metrics.calls, 2)
  assert.equal(metrics.writes, 0)
})
