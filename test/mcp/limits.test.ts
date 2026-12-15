import assert from 'node:assert/strict'
import { createHash, createHmac, Hash, randomBytes } from 'node:crypto'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import express from 'express'
import type { Response as ExpressResponse } from 'express'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { createService } from '../../src/domain/index.ts'
import { mountMcp, readMcpConfig } from '../../src/mcp/index.ts'
import type { McpDeps } from '../../src/mcp/index.ts'
import { knownKeys, minuteLimits } from '../../src/mcp/limits.ts'
import { createApp } from '../../src/web/index.ts'
import { createMemoryStore } from '../domain/memory.ts'
import { origin as webOrigin, request, session } from '../web/http.ts'
import { config, fixture, inProcess, profiles } from './fixtures.ts'
import { protocol } from './protocol.ts'

const random = () => randomBytes(32).toString('base64url')
const bearer = (token: string) => ({ authorization: 'Bearer ' + token })
const call = (name: string, args: object = {}, headers: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
})
const example = (headers = {}) => call('ver_ejemplo', { scenario: 'academia' }, headers)

function clock(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  return (ms: number) => t.mock.timers.tick(ms)
}

// Suma de las llamadas a cualquier puerto que acabe en la base.
function accesses(t: TestContext, deps: McpDeps) {
  const spies = [
    t.mock.method(deps, 'guestId'),
    ...(['get', 'put', 'take', 'delete'] as const).map(name => t.mock.method(deps.oauth, name)),
    ...(['resolve', 'authorize'] as const).map(name => t.mock.method(deps.access, name)),
    ...(['read', 'propose'] as const).map(name => t.mock.method(deps.mcp, name)),
  ]
  return () => spies.reduce((total, spy) => total + spy.mock.callCount(), 0)
}

async function limited(response: Response, seconds: string) {
  assert.equal(response.status, 429)
  assert.equal(response.headers.get('retry-after'), seconds)
  assert.deepEqual(await response.json(), { error: 'too_many_requests' })
}

test('Sin perfiles la vía privada se corta en memoria aunque la credencial parezca correcta', async t => {
  const { deps } = fixture()
  const count = accesses(t, deps)
  const app = express()
  mountMcp(app, deps, readMcpConfig({ MCP_ENABLED: 'true', MCP_CLIENTS: '[]' }))
  const send = inProcess(app)
  const web = { origin: deps.origin, 'content-type': 'application/json', 'x-csrf-token': 'valido' }
  // Más intentos que cualquier total por minuto. La respuesta sigue siendo la misma.
  for (let i = 0; i < 310; i++) {
    const denied = await send('/mcp', call('ver_caso', {}, bearer(random())))
    assert.equal(denied.status, 401)
    assert.match(denied.headers.get('www-authenticate')!, /invalid_token.+resource_metadata="https:/)
    for (const path of ['/oauth/bind', '/oauth/consent']) {
      const refused = await send(path, { method: 'POST', headers: web, body: JSON.stringify({ request: random() }) })
      assert.equal(refused.status, 403)
      assert.deepEqual(await refused.json(), { error: 'access_denied' })
    }
  }
  const client_id = profiles[0].id
  const form = { client_id, token: random() }
  assert.equal((await send('/revoke', { method: 'POST', body: new URLSearchParams(form) })).status, 400)
  assert.equal((await send('/authorize?client_id=' + client_id)).status, 400)
  assert.equal(count(), 0)
  assert.equal((await send('/mcp/example', example())).status, 200)
  assert.equal(count(), 0)
})

test('Sin perfiles la web conserva el ejemplo y permite desconectar un permiso anterior', async t => {
  const { store } = createMemoryStore()
  const service = createService({ store })
  const app = createApp({ service, oauth: store.oauth, origin: webOrigin, env: { MCP_ENABLED: 'true' } })
  const { headers, cookie } = await session(app)
  const guestId = createHash('sha256').update(cookie.split('=')[1]).digest('base64url')
  await service.access.authorize(guestId, {
    id: 'permiso', clientId: profiles[0].id, scenario: 'academia', scopes: ['case:read'],
  })
  const reads = t.mock.method(store.oauth, 'get')
  const accept = 'application/json, text/event-stream'
  const body = JSON.parse(example().body)
  assert.equal((await request(app, '/mcp', { headers: { accept, ...bearer(random()) }, body })).status, 401)
  assert.equal(reads.mock.callCount(), 0)
  assert.equal((await request(app, '/mcp/example', { headers: { accept }, body })).status, 200)
  assert.equal((await request(app, '/api/grants', { headers })).json().grants.length, 1)
  assert.equal((await request(app, '/api/grants/permiso', { method: 'DELETE', headers })).status, 204)
  assert.deepEqual((await request(app, '/api/grants', { headers })).json(), { grants: [] })
})

test('El ejemplo tiene un total por minuto que no elude una IP reenviada ni afecta a los casos', async t => {
  const tick = clock(t)
  const { send, deps, authorize } = protocol()
  const token = await authorize(false)
  const views = t.mock.method(deps.mcp, 'example')
  const transports = t.mock.method(McpServer.prototype, 'connect')
  for (let i = 0; i < 300; i++) {
    const response = await send('/mcp/example', example({ 'x-forwarded-for': '198.51.100.' + i % 250 }))
    assert.equal(response.status, 200)
  }
  await limited(await send('/mcp/example', example({ 'x-forwarded-for': '203.0.113.9' })), '60')
  tick(45_000)
  // Un cuerpo ilegible daría 400 si se llegase a interpretar.
  await limited(await send('/mcp/example', { ...example(), body: '{sin-cerrar' }), '15')
  assert.equal(views.mock.callCount(), 300)
  assert.equal(transports.mock.callCount(), 300)
  assert.equal((await send('/mcp', call('ver_caso', {}, bearer(token)))).status, 200)
  assert.equal((await send('/.well-known/oauth-protected-resource/mcp')).status, 200)
  tick(14_999)
  await limited(await send('/mcp/example', example()), '1')
  tick(1)
  const response = await send('/mcp/example', example())
  assert.equal(response.status, 200)
  assert.equal((await response.json() as { result: { structuredContent: { example: boolean } } })
    .result.structuredContent.example, true)
})

test('Las credenciales inventadas agotan su total sin leer más la base ni expulsar a un caso vinculado', async t => {
  const tick = clock(t)
  const { send, deps, authorize } = protocol()
  const token = await authorize(true)
  const later = await authorize(false, 'agenda')
  const read = (value: string) => send('/mcp', call('ver_caso', {}, bearer(value)))
  assert.equal((await read(token)).status, 200)
  tick(60_000)
  const lookups = t.mock.method(deps.oauth, 'get')
  for (let i = 0; i < 300; i++) assert.equal((await read(random())).status, 401)
  assert.equal(lookups.mock.callCount(), 300)
  await limited(await read(random()), '60')
  await limited(await read(later), '60')
  assert.equal(lookups.mock.callCount(), 300)
  // El descubrimiento y la credencial ya comprobada siguen disponibles.
  const challenge = await send('/mcp')
  assert.equal(challenge.status, 401)
  assert.match(challenge.headers.get('www-authenticate')!, /resource_metadata=/)
  assert.equal((await send('/mcp', { headers: { authorization: 'Bearer corto' } })).status, 401)
  assert.equal(lookups.mock.callCount(), 300)
  assert.equal((await read(token)).status, 200)
  assert.equal(lookups.mock.callCount(), 301)
  tick(60_000)
  assert.equal((await read(later)).status, 200)
})

test('Un cliente en bucle con una credencial caducada o revocada solo se bloquea a sí mismo', async t => {
  const tick = clock(t)
  const { send, deps, authorize, web, grants } = protocol()
  const read = (value: string) => send('/mcp', call('ver_caso', {}, bearer(value)))
  const token = await authorize(false)
  const lookups = t.mock.method(deps.oauth, 'get')
  async function loop(value: string, attempts: number) {
    const before = lookups.mock.callCount()
    for (let i = 0; i < attempts; i++) assert.equal((await read(value)).status, 401)
    for (let i = 0; i < 3; i++) await limited(await read(value), '60')
    assert.equal(lookups.mock.callCount(), before + attempts)
  }
  await loop(random(), 10)
  assert.equal((await read(token)).status, 200)
  tick(60_000)
  const [grant] = grants.values()
  await web.revoke(grant.guestId, grant.id)
  // La primera respuesta tras revocar ya es 401 y retira la huella de las comprobadas.
  assert.equal((await read(token)).status, 401)
  await loop(token, 10)
  const other = await authorize(true)
  assert.equal((await read(other)).status, 200)
  tick(60_000)
  assert.equal((await read(token)).status, 401)
})

test('Cada caso vinculado tiene su cuota y todos comparten un total, sin leer la base al superarlo', async t => {
  const tick = clock(t)
  const { send, deps, authorize } = protocol()
  const read = (value: string) => send('/mcp', call('ver_caso', {}, bearer(value)))
  // GET se admite y se comprueba igual, pero termina en 405 sin crear un transporte.
  const probe = (value: string) => send('/mcp', { headers: bearer(value) })
  const tokens: string[] = []
  for (let i = 0; i < 6; i++) {
    tokens.push(await authorize(false))
    assert.equal((await read(tokens[i])).status, 200)
  }
  tick(60_000)
  const lookups = t.mock.method(deps.oauth, 'get')
  const last = tokens.pop()!
  for (const token of tokens) {
    for (let i = 0; i < 120; i++) assert.equal((await probe(token)).status, 405)
    if (token === tokens[0]) {
      await limited(await read(token), '60')
      assert.equal(lookups.mock.callCount(), 120)
    }
  }
  await limited(await read(last), '60')
  assert.equal(lookups.mock.callCount(), 600)
  assert.equal((await send('/mcp/example', example())).status, 200)
  tick(60_000)
  for (const token of [tokens[0], last]) assert.equal((await read(token)).status, 200)
})

test('El cuerpo de /mcp solo se interpreta después de acreditar el acceso', async () => {
  const { send, authorize } = protocol()
  const broken = (headers = {}) => ({ ...call('ver_caso', {}, headers), body: '{sin-cerrar' })
  assert.equal((await send('/mcp', broken())).status, 401)
  assert.equal((await send('/mcp', broken(bearer(random())))).status, 401)
  assert.equal((await send('/mcp', broken(bearer(await authorize(false))))).status, 400)
})

test('El consentimiento limitado no gasta la solicitud y se completa al pasar la ventana', async t => {
  const tick = clock(t)
  const { start, send, post, deps, grants } = fixture()
  const flow = await start()
  const pending = (await (await send(flow.authorizationUrl)).text()).match(/data-request="([\w-]+)"/)![1]
  const count = accesses(t, deps)
  // Ni un origen ajeno ni un cuerpo incorrecto llegan a la base.
  for (let i = 0; i < 40; i++) {
    assert.equal((await post('/oauth/bind', { request: pending }, { origin: 'https://otro.example' })).status, 403)
  }
  assert.equal((await post('/oauth/bind', { request: 'corta' })).status, 400)
  assert.equal(count(), 0)
  for (let i = 1; i < 30; i++) assert.equal((await post('/oauth/bind', { request: random() })).status, 403)
  const before = count()
  await limited(await post('/oauth/bind', { request: pending }), '60')
  const choice = { state: flow.state, action: 'allow', scenario: 'academia', propose: false }
  await limited(await post('/oauth/consent', { ...choice, ticket: random() }), '60')
  assert.equal(count(), before)
  tick(60_000)
  const bound = await post('/oauth/bind', { request: pending })
  assert.equal(bound.status, 200)
  const { ticket } = await bound.json() as { ticket: string }
  const allowed = await post('/oauth/consent', { ...choice, ticket })
  assert.equal(allowed.status, 200)
  assert.match((await allowed.json() as { redirect: string }).redirect, /[?&]code=/)
  assert.equal(grants.size, 1)
})

test('El consentimiento limita por sesión y en total, también con cookies inventadas', async t => {
  const tick = clock(t)
  const { store } = createMemoryStore()
  const env = { MCP_ENABLED: 'true', MCP_CLIENTS: JSON.stringify(profiles) }
  const app = createApp({ service: createService({ store }), oauth: store.oauth, origin: webOrigin, env })
  const first = await session(app)
  const second = await session(app)
  const guests = t.mock.method(store, 'getGuest')
  const bind = (headers: Record<string, string>) =>
    request(app, '/oauth/bind', { headers, body: { request: random() } })
  for (let i = 0; i < 30; i++) assert.equal((await bind(first.headers)).status, 403)
  const own = await bind({ ...first.headers, 'x-forwarded-for': '203.0.113.9' })
  assert.equal(own.status, 429)
  assert.equal(own.header('retry-after'), '60')
  assert.equal((await bind(second.headers)).status, 403)
  assert.equal(guests.mock.callCount(), 31)
  // Cualquiera puede derivar la cabecera CSRF de una cookie propia. El total acota esas lecturas.
  function forged() {
    const token = random()
    const csrf = createHmac('sha256', token).update('misio-web-csrf-v1').digest('base64url')
    return { origin: webOrigin, cookie: '__Host-misio=' + token, 'x-csrf-token': csrf }
  }
  for (let i = 31; i < 300; i++) assert.equal((await bind(forged())).status, 401)
  assert.equal(guests.mock.callCount(), 300)
  for (const headers of [forged(), second.headers]) assert.equal((await bind(headers)).status, 429)
  assert.equal(guests.mock.callCount(), 300)
  // La navegación y la API conservan su propio margen.
  assert.equal((await request(app, '/')).status, 200)
  assert.equal((await request(app, '/api/cases/academia', { headers: first.headers })).status, 200)
  tick(60_000)
  assert.equal((await bind(first.headers)).status, 403)
})

test('El panel se genera al montar y se reutiliza íntegro sin datos del visitante', async t => {
  const updates = t.mock.method(Hash.prototype, 'update')
  const heavy = () => updates.mock.calls.filter(item => String(item.arguments[0]).length > 100_000).length
  const { connect, authorize, deps, grants } = protocol()
  const mounted = heavy()
  assert.equal(mounted, 2)
  const tokens = [await authorize(true, 'academia'), await authorize(false, 'agenda')]
  const texts: string[] = []
  for (const token of [undefined, undefined, ...tokens]) {
    const { client } = await connect(token)
    const [{ uri }] = (await client.listResources()).resources
    const [content] = (await client.readResource({ uri })).contents
    assert.ok('text' in content)
    texts.push(content.text)
    await client.close()
  }
  assert.equal(heavy(), mounted)
  assert.ok(texts[0] === texts[1] && texts[2] === texts[3] && texts[0] !== texts[2])
  for (const html of [texts[0], texts[2]]) {
    const script = html.match(/<script type="module">([\s\S]*)<\/script>/)![1]
    assert.ok(html.includes("script-src 'sha256-" + createHash('sha256').update(script).digest('base64') + "'"))
    assert.ok(html.includes(JSON.stringify(deps.origin)))
    for (const grant of grants.values()) {
      for (const secret of [grant.id, grant.guestId, ...tokens]) assert.ok(!html.includes(secret))
    }
  }
  // Otro montaje sí vuelve a generar ambos paneles, de modo que el contador los detecta.
  mountMcp(express(), deps, config)
  assert.ok(heavy() > mounted)
})

test('Lo rechazado no descuenta del total ni ocupa memoria y las huellas conocidas tienen un máximo', t => {
  const tick = clock(t)
  const res = { set() {}, status() { return res }, json() {} } as unknown as ExpressResponse
  const allow = minuteLimits()
  const ask = (key: string) => allow(res, ['total', 3], ['propia/' + key, 1])
  assert.equal(ask('a'), true)
  for (let i = 0; i < 5; i++) assert.equal(ask('a'), false)
  assert.ok(ask('b') && ask('c'))
  const writes = t.mock.method(Map.prototype, 'set')
  for (let i = 0; i < 1000; i++) assert.equal(ask('nueva-' + i), false)
  assert.equal(writes.mock.callCount(), 0)
  writes.mock.restore()
  tick(60_000)
  assert.equal(ask('a'), true)

  const known = knownKeys(2)
  const until = Date.now() + 1000
  for (const key of ['a', 'b', 'b', 'c']) known.add(key, until)
  assert.deepEqual(['a', 'b', 'c'].map(known.has), [false, true, true])
  known.delete('b')
  assert.equal(known.has('b'), false)
  tick(1000)
  assert.equal(known.has('c'), false)
})
