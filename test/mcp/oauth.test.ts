import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readMcpConfig } from '../../src/mcp/clients.ts'
import { createProvider } from '../../src/mcp/provider.ts'
import { fixture, profiles, origin } from './fixtures.ts'

test('El conector se activa de forma explícita y solo acepta perfiles públicos cerrados', () => {
  assert.equal(readMcpConfig({}).mcpExample, false)
  assert.equal(readMcpConfig({ MCP_ENABLED: 'true' }).mcpLink, false)
  const parse = (input: unknown[]) => readMcpConfig({ MCP_ENABLED: 'true', MCP_CLIENTS: JSON.stringify(input) })
  const profile = { ...profiles[0], allowPropose: undefined }
  assert.equal(parse([profile]).clientsStore.getClient(profile.id)?.scope, 'case:read')
  for (const redirectUri of ['http://client.example/path', 'https://client.example/*',
    'https://client.example/path#x', 'https://client.example/path?next=x', 'https://a@client.example/path']) {
    assert.throws(() => parse([{ ...profile, redirectUri }]))
  }
  assert.throws(() => parse([{ ...profile, unknown: true }]))
  assert.throws(() => parse([profile, profile]))
  assert.throws(() => parse([{ ...profile, id: 'otro' }, profile]))
})

for (const client of profiles) {
  test('SDK y perfil predefinido de ' + client.name + ' con emisor idéntico en éxito, rechazo y error', async () => {
    const { send, post, start, provider, audience, issuer, grants, rows } = fixture()
    const metadata = await (await send('/.well-known/oauth-authorization-server')).json() as Record<string, unknown>
    const resource = await (await send('/.well-known/oauth-protected-resource/mcp')).json() as Record<string, unknown>
    assert.equal(metadata.issuer, issuer)
    assert.equal(metadata.authorization_response_iss_parameter_supported, true)
    assert.deepEqual(resource.authorization_servers, [issuer])
    assert.equal(resource.resource, audience)
    assert.deepEqual(metadata.code_challenge_methods_supported, ['S256'])
    assert.deepEqual(metadata.grant_types_supported, ['authorization_code'])
    assert.deepEqual(metadata.token_endpoint_auth_methods_supported, ['none'])
    assert.equal(metadata.registration_endpoint, undefined)
    assert.equal((await post('/register', {})).status, 404)
    const flow = await start(client)
    const { ticket, request } = await flow.prepare()
    const denied = await post('/oauth/consent', { ticket, action: 'deny', state: flow.state })
    const redirect = new URL((await denied.json() as { redirect: string }).redirect)
    assert.equal(redirect.searchParams.get('iss'), issuer)
    assert.equal(redirect.searchParams.get('error'), 'access_denied')
    assert.ok(redirect.searchParams.get('state') === flow.state)
    assert.equal(grants.size, 0)
    const invalid = new URL(flow.authorizationUrl)
    invalid.searchParams.set('scope', 'case:read case:confirm')
    const result = await send(invalid)
    assert.equal(result.status, 302)
    const target = new URL(result.headers.get('location')!)
    assert.equal(target.searchParams.get('iss'), issuer)
    assert.equal(target.searchParams.get('error'), 'invalid_scope')
    assert.ok(target.searchParams.get('state') === flow.state)
    const next = await start(client)
    const code = await next.allow(true, 'agenda')
    const tokens = await code.exchange()
    assert.equal(tokens.scope, 'case:read case:propose')
    assert.equal(tokens.refresh_token, undefined)
    assert.ok(tokens.expires_in && tokens.expires_in <= 1800)
    const auth = await provider.verifyAccessToken(tokens.access_token)
    assert.equal(auth.extra?.scenario, 'agenda')
    assert.equal(auth.clientId, client.id)
    assert.equal(auth.resource?.href, audience)
    const stored = JSON.stringify([...rows])
    for (const secret of [request, ticket, next.state, next.codeVerifier, code.authorizationCode, tokens.access_token]) {
      assert.ok(!stored.includes(secret))
    }
    const grant = grants.get(String(auth.extra?.grantId))!
    grant.revokedAt = Date.now()
    await assert.rejects(provider.verifyAccessToken(tokens.access_token))
  })
}

test('El retorno debe ser exacto, con cliente y audiencia conocidos y PKCE S256', async () => {
  const { start, send, grants, rows } = fixture()
  const { authorizationUrl } = await start()
  for (const [param, value] of [
    ['client_id', 'desconocido'], ['redirect_uri', profiles[0].redirectUri + '/'],
    ['redirect_uri', profiles[1].redirectUri], ['redirect_uri', 'https://otro.example/'],
  ]) {
    const url = new URL(authorizationUrl)
    url.searchParams.set(param, value)
    const response = await send(url)
    assert.equal(response.status, 400)
    assert.ok(!response.headers.has('location'))
  }
  for (const [param, value] of [
    ['resource', origin + '/otro'], ['resource', origin + '/mcp#x'], ['code_challenge_method', 'plain'],
    ['code_challenge', 'corto'], ['scope', 'case:propose'], ['scope', 'case:read case:read'],
  ]) {
    const url = new URL(authorizationUrl)
    url.searchParams.set(param, value)
    const response = await send(url)
    assert.equal(response.status, 302)
    const target = new URL(response.headers.get('location')!)
    assert.equal(target.origin + target.pathname, profiles[0].redirectUri)
    assert.ok(target.searchParams.has('error') && !target.searchParams.has('code'))
  }
  assert.equal(grants.size + rows.size, 0)
})

test('Un único consentimiento con CSRF de la web, sesión, estado y alcance vinculados', async () => {
  const { post, start, grants } = fixture()
  for (const reason of ['sesión', 'estado', 'ampliación', 'repetición']) {
    const flow = await start(profiles[0], 'case:read')
    const { request, ticket } = await flow.prepare()
    assert.equal((await post('/oauth/bind', { request })).status, 403)
    const choice = { action: 'allow', scenario: 'agenda', propose: false, state: flow.state, ticket }
    const submit = (body = {}, headers = {}) => post('/oauth/consent', { ...choice, ...body }, headers)
    assert.equal((await submit({}, { 'x-csrf-token': '' })).status, 403)
    assert.equal((await submit({}, { origin: 'https://otro.example' })).status, 403)
    assert.equal((await submit({ guestId: 'otro' })).status, 400)
    assert.equal((await submit({ scenario: ['agenda', 'academia'] })).status, 400)
    if (reason === 'sesión') assert.equal((await submit({}, { 'x-guest': 'invitado-b' })).status, 403)
    if (reason === 'estado') assert.equal((await submit({ state: 'otro' })).status, 403)
    if (reason === 'ampliación') assert.equal((await submit({ propose: true })).status, 403)
    if (reason === 'repetición') assert.equal((await submit()).status, 200)
    assert.equal((await submit()).status, 403)
  }
  assert.equal(grants.size, 1)
  assert.deepEqual([...grants.values()][0].scopes, ['case:read'])
})

test('El SDK rechaza otro cliente, audiencia, retorno o verificador y solo permite un canje simultáneo', async () => {
  const { start, provider } = fixture()
  const { exchange } = await (await start()).allow(false)
  const other = profiles[1]
  await assert.rejects(exchange({ clientInformation: { client_id: other.id }, redirectUri: other.redirectUri }))
  await assert.rejects(exchange({ resource: origin + '/mcp/' }))
  await assert.rejects(exchange({ redirectUri: profiles[0].redirectUri + '/otro' }))
  await assert.rejects(exchange({ codeVerifier: 'a'.repeat(43) }))
  await assert.rejects(exchange({ codeVerifier: 'corto' }))
  const results = await Promise.allSettled([exchange(), exchange(), exchange()])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  const winner = results.find(result => result.status === 'fulfilled')!
  assert.equal(winner.value.scope, 'case:read')
  const auth = await provider.verifyAccessToken(winner.value.access_token)
  assert.deepEqual(auth.scopes, ['case:read'])
})

test('Un perfil retirado, un cambio de audiencia o una reducción de alcance invalidan el acceso previo', async () => {
  const { deps, start, rows } = fixture()
  const flow = await start()
  const code = await flow.allow()
  const before = JSON.stringify([...rows])
  assert.ok(!before.includes(code.authorizationCode) && !before.includes(flow.codeVerifier))
  const { access_token } = await code.exchange()
  for (const [profilesNow, currentOrigin] of [
    [[], origin],
    [profiles, 'https://otro.example'],
    [[{ ...profiles[0], allowPropose: false }], origin],
    [[{ ...profiles[0], redirectUri: 'https://cliente.example/cambio' }], origin],
  ] as const) {
    const config = readMcpConfig({ MCP_ENABLED: 'true', MCP_CLIENTS: JSON.stringify(profilesNow) })
    const { provider } = createProvider({ ...deps, origin: currentOrigin }, config)
    await assert.rejects(provider.verifyAccessToken(access_token))
  }
})

test('Revocación de la credencial por su cliente y caducidad efectiva aun sin purga', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { start, send, provider, post, grants, rows } = fixture()
  const token = async () => (await (await (await start()).allow()).exchange()).access_token
  const access = await token()
  const revoke = (id: string) => send('/revoke', {
    method: 'POST', body: new URLSearchParams({ client_id: id, token: access }),
  })
  assert.equal((await revoke(profiles[1].id)).status, 200)
  await provider.verifyAccessToken(access)
  assert.equal((await revoke(profiles[0].id)).status, 200)
  await assert.rejects(provider.verifyAccessToken(access))
  const expiring = await token()
  const { exchange } = await (await start()).allow()
  const flow = await start()
  const { ticket } = await flow.prepare()
  t.mock.timers.tick(61_000)
  await assert.rejects(exchange())
  t.mock.timers.tick(240_000)
  const expired = await post('/oauth/consent', { ticket, state: flow.state, action: 'deny' })
  assert.equal(expired.status, 403)
  t.mock.timers.tick(1500_000)
  assert.ok(rows.size > 0)
  await assert.rejects(provider.verifyAccessToken(expiring))
  const guest = await token()
  const auth = await provider.verifyAccessToken(guest)
  const grant = grants.get(String(auth.extra?.grantId))!
  grant.guestId = 'invitado-b'
  await assert.rejects(provider.verifyAccessToken(guest))
  grant.guestId = 'invitado-a'
  grant.expiresAt = Date.now()
  await assert.rejects(provider.verifyAccessToken(guest))
})
