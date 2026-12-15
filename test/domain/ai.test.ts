import assert from 'node:assert/strict'
import test from 'node:test'
import { DomainError, GUEST_TTL_MS, MAX_MESSAGES, MAX_TEXT } from '../../src/contracts/index.ts'
import type { Ai, AiInput, AiResult, ChatInput } from '../../src/contracts/index.ts'
import { createService } from '../../src/domain/index.ts'
import { createMemoryStore } from './memory.ts'

const budget = { global: 20, perGuest: 15 }
const input: ChatInput = { version: 1, text: '¿Qué horarios hay?', consent: true }
const question: AiResult = { reply: '¿Qué día prefieres?', change: null }
const correction: AiResult = {
  change: { scenario: 'agenda', excludeDays: ['sábado'] }, reply: 'He excluido el sábado.',
}

test('sin consentimiento, adaptador o presupuesto válido no se envía texto ni se simula el chat', async () => {
  const { store, metrics } = createMemoryStore()
  await createService({ store }).web.createGuest('a')
  let calls = 0
  const ai: Ai = { async interpret() { calls++; return question } }
  for (const settings of [{ budget }, { ai }, { ai, budget: { global: 0, perGuest: 1 } },
    { ai, budget: { global: 1, perGuest: 0 } }, { ai, budget: { global: Infinity, perGuest: 1 } }]) {
    const { web } = createService({ store, ...settings })
    await assert.rejects(web.chat('a', 'agenda', input), { code: 'AI_UNAVAILABLE' })
  }
  const { web } = createService({ store, ai, budget })
  for (const bad of [{ consent: false }, { consent: 1 }, { text: '' }, { text: ' '.repeat(3) },
    { text: 'a'.repeat(MAX_TEXT + 1) }, { grantId: 'otro' }]) {
    await assert.rejects(web.chat('a', 'agenda', { ...input, ...bad } as ChatInput), { code: 'INVALID_INPUT' })
  }
  await assert.rejects(web.chat('a', 'agenda', { ...input, version: 2 }), { code: 'VERSION_CONFLICT' })
  assert.deepEqual((await web.read('a', 'agenda')).messages, [])
  assert.equal(metrics.calls, 0)
  assert.equal(calls, 0)
})

test('el proveedor recibe el último texto y la vista calculada, el panel no recibe la conversación', async () => {
  const { store, metrics } = createMemoryStore()
  const received: AiInput[] = []
  const ai: Ai = {
    async interpret(value) {
      received.push(value)
      return received.length === 1 ? question : correction
    },
  }
  const { web, access, mcp } = createService({ store, ai, budget })
  await web.createGuest('invitado')
  const first = await web.chat('invitado', 'agenda', input)
  assert.equal(first.case.version, 1)
  assert.equal(first.messages.length, 2)
  const text = 'El sábado no puedo.'
  const second = await web.chat('invitado', 'agenda', { ...input, text })
  assert.deepEqual(received[1], { text, case: first.case })
  assert.equal(second.case.version, 2)
  assert.equal(second.case.source, 'ai')
  assert.deepEqual(second.messages.slice(2), [{ role: 'user', text }, { role: 'assistant', text: correction.reply }])
  assert.deepEqual((await web.read('invitado', 'academia')).messages, [])
  await access.authorize('invitado', { id: 'permiso', clientId: 'cliente', scenario: 'agenda', scopes: ['case:read'] })
  const reads = metrics.historyReads
  assert.deepEqual(await mcp.read('permiso'), second.case)
  assert.equal(metrics.historyReads, reads)
  assert.equal(metrics.calls, 2)
  assert.equal(metrics.decisions, 0)
})

test('límites por visitante y día UTC con rechazo atómico y sin bloquear decisiones', async () => {
  let time = Date.UTC(2026, 11, 15, 23, 59, 59)
  const now = () => time
  const { store, metrics } = createMemoryStore(now)
  const ai: Ai = { async interpret() { return question } }
  const { web } = createService({ store, now, ai, budget: { global: 2, perGuest: 1 } })
  for (const guest of ['a', 'b', 'c']) await web.createGuest(guest)
  await web.chat('a', 'agenda', input)
  await assert.rejects(web.chat('a', 'academia', input), { code: 'AI_QUOTA' })
  await web.chat('b', 'academia', input)
  await assert.rejects(web.chat('c', 'agenda', input), { code: 'AI_QUOTA' })
  assert.equal(metrics.calls, 2)
  const result = await web.decide('a', 'academia', { action: 'confirm', version: 1, optionId: 'viernes' })
  assert.equal(result.case.options[0].occupied, 5)
  assert.deepEqual(result.messages, [])
  time += 1000
  await assert.rejects(web.chat('a', 'agenda', input), { code: 'AI_QUOTA' })
  await web.chat('c', 'agenda', input)
  assert.equal(metrics.calls, 3)
})

test('una respuesta inválida o fallida consume presupuesto sin alterar el caso', async () => {
  const { store, metrics } = createMemoryStore()
  await createService({ store }).web.createGuest('a')
  const invalid: unknown[] = [
    { ...question, action: 'confirm' }, { ...question, decision: { action: 'confirm' } },
    { ...question, change: { scenario: 'academia', capacity: 7, optionId: 'jueves' } },
    { ...question, change: { scenario: 'agenda', minutes: 45 } }, { ...question, reply: '' }, null,
    new Error('detalle interno ficticio'), new DomainError('AI_QUOTA'),
  ]
  for (const result of invalid) {
    const ai: Ai = { async interpret() {
      if (result instanceof Error) throw result
      return result as AiResult
    } }
    const { web } = createService({ store, ai, budget })
    const code = result instanceof DomainError ? 'AI_QUOTA' : 'AI_UNAVAILABLE'
    await assert.rejects(web.chat('a', 'academia', input), { code, message: code })
  }
  assert.equal(metrics.calls, invalid.length)
  assert.equal(metrics.writes, 0)
  assert.equal(metrics.decisions, 0)
})

test('una respuesta en vuelo no sobreescribe una corrección, una decisión o una sesión caducada', async () => {
  for (const code of ['VERSION_CONFLICT', 'ALREADY_DECIDED', 'SESSION_EXPIRED']) {
    let time = Date.UTC(2026, 11, 15)
    const now = () => time
    const { store, metrics } = createMemoryStore(now)
    const pending = Promise.withResolvers<AiResult>()
    const started = Promise.withResolvers<void>()
    const ai: Ai = { interpret() { started.resolve(); return pending.promise } }
    const { web } = createService({ store, now, ai, budget })
    await web.createGuest('a')
    const response = web.chat('a', 'agenda', input)
    await started.promise
    if (code === 'VERSION_CONFLICT') {
      await web.propose('a', 'agenda', { version: 1, change: { scenario: 'agenda', count: 2 } })
    } else if (code === 'ALREADY_DECIDED') {
      await web.decide('a', 'agenda', { version: 1, optionId: 'plan', action: 'confirm' })
    } else {
      time += GUEST_TTL_MS
    }
    const writes = metrics.writes
    pending.resolve(correction)
    await assert.rejects(response, { code })
    assert.equal(metrics.writes, writes)
    assert.equal(metrics.calls, 1)
  }
})

test('el hilo conserva solo los últimos mensajes y en orden', async () => {
  const { store } = createMemoryStore()
  const ai: Ai = { async interpret() { return question } }
  const { web } = createService({ store, ai, budget })
  await web.createGuest('a')
  for (let i = 0; i <= MAX_MESSAGES / 2; i++) {
    await web.chat('a', 'agenda', { ...input, text: String(i) })
  }
  const result = await web.read('a', 'agenda')
  assert.equal(result.messages.length, 20)
  assert.equal(result.messages[0].text, '1')
  assert.equal(result.messages.at(-2)?.text, '10')
  assert.equal(result.messages.at(-1)?.text, question.reply)
})
