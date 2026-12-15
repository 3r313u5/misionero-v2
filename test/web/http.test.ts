import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { DomainError, GUEST_TTL_MS, MAX_MESSAGES, MAX_TEXT } from '../../src/contracts/index.ts'
import type { Ai, Thread, Web } from '../../src/contracts/index.ts'
import { createService } from '../../src/domain/index.ts'
import { createHttpApp } from '../../src/web/app.ts'
import { serverConfig } from '../../src/web/config.ts'
import { createMemoryStore } from '../domain/memory.ts'
import { origin, request, session } from './http.ts'

const thread: Thread = {
  case: {
    scenario: 'academia', version: 1, source: 'initial', decision: null, options: [], roles: [],
    rules: { scenario: 'academia', day: 'jueves', capacity: 6 },
  },
  messages: [{ role: 'user', text: '<b>jueves</b> & viernes' }],
}

function fixture(methods: Partial<Web> = {}, ready?: () => Promise<void>, ai?: Ai) {
  const guests = new Set<string>()
  const { store, metrics } = createMemoryStore()
  const service = createService({ store, ai, budget: { global: 100, perGuest: 12 } })
  const web: Web = {
    ...service.web,
    async createGuest(id) {
      guests.add(id)
      return service.web.createGuest(id)
    },
    ...methods,
  }
  const app = createHttpApp({
    web, origin, ready, capabilities: { ai: !!ai, mcpExample: false, mcpLink: false },
    mount(app, browser) {
      app.post('/consentimiento-de-prueba', async (req, res) => {
        browser.checkCsrf(req)
        await service.access.authorize(await browser.guestId(req), {
          id: 'permiso', clientId: 'cliente', scenario: 'academia', scopes: ['case:read', 'case:propose'],
        })
        res.status(204).end()
      })
    },
  })
  return { app, guests, service, metrics }
}

test('configuración estricta, límites con techo y coste desactivado por defecto', () => {
  const env = { PUBLIC_ORIGIN: origin, DATABASE_URL: 'postgresql://db.example/misio_test' }
  assert.equal(serverConfig(env).port, 3000)
  assert.deepEqual(serverConfig(env).budget, { global: 0, perGuest: 0 })
  assert.deepEqual(serverConfig({ ...env, AI_GLOBAL_LIMIT: '999', AI_PER_GUEST_LIMIT: '99' }).budget,
    { global: 100, perGuest: 12 })
  assert.deepEqual(serverConfig({ ...env, AI_GLOBAL_LIMIT: '-1', AI_PER_GUEST_LIMIT: '2.5' }).budget,
    { global: 0, perGuest: 0 })
  for (const invalid of ['http://misio.example', origin + '/', origin + '?otra', origin + '/ruta']) {
    assert.throws(() => serverConfig({ ...env, PUBLIC_ORIGIN: invalid }))
  }
  for (const port of ['0', '65536', '3000junk']) assert.throws(() => serverConfig({ ...env, PORT: port }))
  assert.throws(() => serverConfig({ PUBLIC_ORIGIN: origin }))
})

test('sesión aleatoria de 24 horas, huella privada y recuperación sin renovar', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const { app, guests } = fixture()
  const first = await session(app)
  const set = first.res.header('set-cookie')!
  assert.match(set, /^__Host-misio=[\w-]{43};/)
  for (const flag of ['Path=/', 'Max-Age=86400', 'Secure', 'HttpOnly', 'SameSite=Lax']) {
    assert.ok(set.split('; ').includes(flag))
  }
  assert.doesNotMatch(set, /domain=/i)
  const token = first.cookie.split('=')[1]
  const hash = createHash('sha256').update(token).digest('base64url')
  assert.ok(guests.has(hash))
  assert.equal(first.res.body.includes(hash) || first.res.body.includes(token), false)
  assert.deepEqual(Object.keys(first.res.json()).sort(), ['csrf', 'expiresAt'])
  t.mock.timers.tick(GUEST_TTL_MS - 1)
  const again = await session(app, first.cookie)
  assert.equal(again.res.header('set-cookie'), undefined)
  assert.equal(again.expiresAt, first.expiresAt)
  assert.equal(again.csrf, first.csrf)
  assert.equal(guests.size, 1)
  t.mock.timers.tick(1)
  const expired = await request(app, '/consentimiento-de-prueba', { method: 'POST', headers: first.headers })
  assert.equal(expired.status, 401)
  assert.equal(expired.json().error.code, 'SESSION_EXPIRED')
  const action = await request(app, '/api/cases/academia/decide', {
    headers: first.headers, body: { version: 1, action: 'confirm', optionId: 'viernes' },
  })
  assert.equal(action.status, 401)
  const fresh = await session(app, first.cookie)
  assert.notEqual(fresh.cookie, first.cookie)
  assert.notEqual(fresh.csrf, first.csrf)
})

test('ni Host reenviado, orígenes ajenos, parámetros de acceso ni cookies ambiguas crean sesión', async () => {
  const { app, guests } = fixture()
  for (const headers of [
    {}, { origin: 'null' }, { origin: 'https://otro.example' },
    { origin, 'sec-fetch-site': 'cross-site' },
    { origin, host: 'otro.example', 'x-forwarded-host': new URL(origin).host },
    { origin, cookie: '__Host-misio=uno; __Host-misio=dos' },
  ] as Record<string, string>[]) {
    const res = await request(app, '/api/session', { headers, body: {} })
    assert.equal(res.status, 403)
    assert.equal(res.header('set-cookie'), undefined)
  }
  for (const url of ['/api/session?guestId=otro', '/?grant=otro', '/?scenario=agenda&confirm=plan']) {
    const res = await request(app, url, url.startsWith('/api') ? { headers: { origin }, body: {} } : {})
    assert.equal(res.status, 400)
  }
  const forged = await request(app, '/api/session', { headers: { origin }, body: { guestId: 'otro' } })
  assert.equal(forged.status, 400)
  assert.equal(guests.size, 0)
})

test('CSRF ligado al navegador también en el enlace de consentimiento', async () => {
  const { app } = fixture()
  const a = await session(app)
  const b = await session(app)
  const path = '/consentimiento-de-prueba'
  assert.equal((await request(app, path, { method: 'POST', headers: a.headers })).status, 204)
  for (const headers of [
    { ...a.headers, cookie: b.cookie }, { ...a.headers, origin: 'https://otro.example' },
    { cookie: a.cookie, origin }, { ...a.headers, 'x-csrf-token': 'incompleto' },
  ]) {
    const res = await request(app, path, { method: 'POST', headers })
    assert.equal(res.status, 403)
  }
})

test('una lectura por hilo y visitante con respuesta JSON segura, sin caché ni acceso por URL', async () => {
  const reads: string[][] = []
  const { app, guests } = fixture({
    async read(id, name) {
      reads.push([id, name])
      return thread
    },
  })
  const a = await session(app)
  const b = await session(app)
  const [first, second] = [...guests.keys()]
  const res = await request(app, '/api/cases/academia', { headers: a.headers })
  assert.deepEqual(res.json(), thread)
  assert.doesNotMatch(res.body, /[<>&]/)
  assert.match(res.header('content-type')!, /^application\/json/)
  assert.equal(res.header('cache-control'), 'no-store')
  assert.equal(res.header('x-frame-options'), 'DENY')
  assert.equal(res.header('x-content-type-options'), 'nosniff')
  assert.equal(res.header('referrer-policy'), 'no-referrer')
  assert.equal(res.header('x-powered-by'), undefined)
  assert.equal(res.header('access-control-allow-origin'), undefined)
  assert.match(res.header('content-security-policy')!, /frame-ancestors 'none'/)
  assert.doesNotMatch(res.header('content-security-policy')!, /unsafe-/)
  await request(app, '/api/cases/agenda', { headers: { cookie: b.cookie } })
  assert.equal((await request(app, '/api/cases/agenda')).status, 401)
  assert.equal((await request(app, '/api/cases/otro', { headers: a.headers })).status, 400)
  assert.equal((await request(app, '/api/cases/academia?guestId=otro', { headers: a.headers })).status, 400)
  assert.equal((await request(app, '/api/cases/agenda', {
    headers: { ...a.headers, origin: 'https://otro.example' },
  })).status, 403)
  assert.deepEqual(reads, [[first, 'academia'], [second, 'agenda']])
})

test('propuesta, decisión y reintentos conservan titular, escenario, versión, opción y acción', async () => {
  const { app, metrics } = fixture()
  const { headers, cookie } = await session(app)
  const path = '/api/cases/academia/'
  const proposal = { version: 1, change: { scenario: 'academia', capacity: 7 } }
  const decision = { version: 2, optionId: 'jueves', action: 'confirm' }
  assert.equal((await request(app, path + 'propose', { headers, body: proposal })).status, 200)
  const stale = { ...decision, action: 'discard', version: 1 }
  const conflict = await request(app, path + 'decide', { headers, body: stale })
  assert.equal(conflict.status, 409)
  assert.deepEqual(conflict.json(), { error: { code: 'VERSION_CONFLICT' } })
  const replies = await Promise.all(Array.from({ length: 3 }, () =>
    request(app, path + 'decide', { headers, body: decision })))
  for (const reply of replies) {
    assert.equal(reply.status, 200)
    assert.deepEqual(reply.json().case.decision, decision)
    assert.equal(reply.json().case.options[0].occupied, 7)
  }
  const other = await request(app, path + 'decide', { headers, body: { ...decision, action: 'discard' } })
  assert.equal(other.json().error.code, 'ALREADY_DECIDED')
  for (const [route, body] of [
    ['propose', { version: 1, change: { scenario: 'agenda', count: 2 } }],
    ['propose', { ...proposal, guestId: 'otro' }],
    ['propose', { version: 1, change: { scenario: 'academia' } }],
    ['decide', { ...decision, optionId: '' }], ['decide', { ...decision, version: 0 }],
    ['decide', { ...decision, action: 'otra' }], ['decide', { ...decision, grantId: 'otro' }],
  ] as const) {
    assert.equal((await request(app, path + route, { headers, body })).status, 400)
  }
  assert.equal((await request(app, path + 'decide', { headers: { cookie, origin }, body: decision })).status, 403)
  assert.equal((await request(app, path + 'decide', { headers: { origin }, body: decision })).status, 401)
  assert.equal(metrics.decisions, 1)
  assert.equal(metrics.writes, 2)
})

test('chat con consentimiento explícito, límites de entrada y errores controlados sin respuestas falsas', async () => {
  const calls: unknown[] = []
  const { app, guests } = fixture({
    async chat(...args) {
      calls.push(args)
      throw new DomainError(calls.length === 1 ? 'AI_UNAVAILABLE' : 'AI_QUOTA')
    },
  })
  const { headers } = await session(app)
  const path = '/api/cases/agenda/chat'
  const input = { version: 1, text: 'Excluye el sábado', consent: true }
  for (const body of [
    { ...input, consent: false }, { ...input, consent: undefined }, { ...input, text: '   ' },
    { ...input, text: 'a'.repeat(MAX_TEXT + 1) }, { ...input, optionId: 'plan' },
  ]) {
    assert.equal((await request(app, path, { headers, body })).status, 400)
  }
  for (const options of [
    { raw: '{' }, { raw: ' '.repeat(13 * 1024) + '{}' },
    { body: input, headers: { ...headers, 'content-type': 'text/plain' } },
    { body: input, headers: { ...headers, 'content-encoding': 'gzip' } },
  ]) {
    const res = await request(app, path, { headers, ...options })
    assert.equal(res.status, 400)
    assert.deepEqual(res.json(), { error: { code: 'INVALID_INPUT' } })
  }
  for (const [status, code] of [[503, 'AI_UNAVAILABLE'], [429, 'AI_QUOTA']]) {
    const res = await request(app, path, { headers, body: input })
    assert.equal(res.status, status)
    assert.deepEqual(res.json(), { error: { code } })
  }
  assert.deepEqual(calls, Array(2).fill([[...guests.keys()][0], 'agenda', input]))
})

test('el caso elegido se comparte con el asistente y solo el titular puede desconectarlo', async () => {
  const { app, guests, service, metrics } = fixture()
  const { headers, cookie } = await session(app)
  const other = await session(app)
  const key = [...guests.keys()][0]
  await request(app, '/consentimiento-de-prueba', { method: 'POST', headers })
  const listing = await request(app, '/api/grants', { headers })
  assert.equal(listing.json().grants[0].id, 'permiso')
  assert.equal(listing.body.includes(key), false)
  const path = '/api/grants/permiso'
  assert.equal((await request(app, path, { method: 'DELETE', headers: { cookie, origin } })).status, 403)
  assert.equal((await request(app, path + '%2Fotro', { method: 'DELETE', headers })).status, 400)
  await request(app, path, { method: 'DELETE', headers: other.headers })
  const change = await service.mcp.propose('permiso', { version: 1, change: { scenario: 'academia', capacity: 7 } })
  assert.equal(metrics.historyReads, 0)
  assert.equal(metrics.calls, 0)
  const back = await session(app, cookie)
  const mine = await request(app, '/api/cases/academia', { headers: back.headers })
  assert.deepEqual(mine.json().case, change)
  assert.equal(metrics.historyReads, 1)
  const theirs = await request(app, '/api/cases/academia', { headers: other.headers })
  assert.equal(theirs.json().case.version, 1)
  const decision = { version: change.version, action: 'discard', optionId: 'jueves' }
  await request(app, '/api/cases/academia/decide', { headers, body: decision })
  assert.deepEqual((await service.mcp.read('permiso')).decision, decision)
  const res = await request(app, path, { method: 'DELETE', headers })
  assert.equal(res.status, 204)
  assert.equal(res.body, '')
  assert.equal((await request(app, path, { method: 'DELETE', headers })).status, 204)
  await assert.rejects(service.mcp.read('permiso'), { code: 'FORBIDDEN' })
  assert.deepEqual((await request(app, '/api/grants', { headers })).json(), { grants: [] })
})

test('sin modelo se mantienen las opciones y un hilo con IA conserva solo los últimos mensajes', async () => {
  const offline = fixture()
  const owner = await session(offline.app)
  const url = '/api/cases/agenda'
  const input = { version: 1, consent: true, text: 'Horario' }
  const unavailable = await request(offline.app, url + '/chat', { headers: owner.headers, body: input })
  assert.equal(unavailable.status, 503)
  assert.equal(unavailable.json().error.code, 'AI_UNAVAILABLE')
  assert.equal(offline.metrics.calls, 0)
  const initial = await request(offline.app, url, { headers: owner.headers })
  assert.equal(initial.json().case.options[0].id, 'plan')
  const { app, metrics } = fixture({}, undefined, {
    async interpret({ text }) { return { change: null, reply: text } },
  })
  const { headers } = await session(app)
  for (let i = 0; i <= MAX_MESSAGES / 2; i++) {
    const res = await request(app, url + '/chat', { headers, body: { ...input, text: 'Turno ' + i } })
    assert.equal(res.status, 200)
  }
  const history = (await request(app, url, { headers })).json().messages
  assert.equal(history.length, MAX_MESSAGES)
  assert.equal(history[0].text, 'Turno 1')
  assert.equal(history.at(-1).text, 'Turno 10')
  assert.deepEqual((await request(app, '/api/cases/academia', { headers })).json().messages, [])
  assert.equal(metrics.calls, 11)
})

test('una caída de la base no crea una sesión nueva ni expone detalles del fallo', async () => {
  const { app, guests } = fixture({ async getGuest() { throw new Error('Detalle interno') } })
  const { cookie } = await session(app)
  const res = await request(app, '/api/session', { headers: { cookie, origin }, body: {} })
  assert.equal(res.status, 500)
  assert.deepEqual(res.json(), { error: { code: 'INTERNAL_ERROR' } })
  assert.equal(res.header('set-cookie'), undefined)
  assert.equal(guests.size, 1)
  assert.equal((await request(app, '/desconocido')).status, 404)
  assert.equal((await request(app, '/api/desconocido')).status, 404)
})

test('sondas internas independientes, disponibilidad concurrente compartida y capacidades públicas', async () => {
  let probes = 0
  const { app, guests } = fixture({}, async () => {
    probes++
    if (probes === 1) throw new Error('Detalle privado')
  })
  const options = { headers: { host: 'interno' } }
  assert.equal((await request(app, '/healthz', options)).status, 200)
  const capabilities = await request(app, '/api/capabilities')
  assert.deepEqual(capabilities.json(), { ai: false, mcpExample: false, mcpLink: false })
  assert.equal(probes, 0)
  const results = await Promise.all([request(app, '/readyz', options), request(app, '/readyz', options)])
  assert.equal(probes, 1)
  for (const res of results) {
    assert.equal(res.status, 503)
    assert.deepEqual(res.json(), { ok: false })
  }
  assert.equal((await request(app, '/readyz', options)).status, 200)
  assert.equal(probes, 2)
  assert.equal(guests.size, 0)
})

test('límite de frecuencia de chat por invitado, sin confiar en IP reenviada', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const { app } = fixture({ async chat() { return thread } })
  const a = await session(app)
  const b = await session(app)
  const body = { version: 1, consent: true, text: 'Viernes' }
  const path = '/api/cases/academia/chat'
  for (let i = 0; i < 12; i++) {
    assert.equal((await request(app, path, { headers: a.headers, body })).status, 200)
  }
  const res = await request(app, path, { headers: { ...a.headers, 'x-forwarded-for': '192.0.2.1' }, body })
  assert.equal(res.status, 429)
  assert.equal(res.header('retry-after'), '60')
  assert.equal(res.json().error.code, 'RATE_LIMITED')
  assert.equal((await request(app, path, { headers: b.headers, body })).status, 200)
  t.mock.timers.tick(60_000)
  assert.equal((await request(app, path, { headers: a.headers, body })).status, 200)
})

test('el límite de altas evita nuevas escrituras sin cerrar una sesión vigente', async () => {
  const { app, guests } = fixture()
  const first = await session(app)
  for (let i = 1; i < 60; i++) await session(app)
  const limited = await request(app, '/api/session', { headers: { origin }, body: {} })
  assert.equal(limited.status, 429)
  assert.equal(limited.header('set-cookie'), undefined)
  assert.equal((await session(app, first.cookie)).csrf, first.csrf)
  assert.equal(guests.size, 60)
})
