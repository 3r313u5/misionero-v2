import { execFileSync } from 'node:child_process'
import { expect, test } from '@playwright/test'
import type { Thread } from '../../src/contracts/index.ts'

test('la imagen expone el ejemplo MCP y protege el caso privado', async ({ request, baseURL }) => {
  for (const path of ['/healthz', '/readyz']) {
    expect((await request.get(path)).status()).toBe(200)
  }
  const capabilities = await request.get('/api/capabilities')
  expect(capabilities.status()).toBe(200)
  expect(await capabilities.json()).toEqual({ ai: false, mcpExample: true, mcpLink: false })

  const challenge = await request.get('/mcp')
  expect(challenge.status()).toBe(401)
  expect(challenge.headers()['www-authenticate']).toContain(
    'resource_metadata="' + baseURL + '/.well-known/oauth-protected-resource/mcp"',
  )
  const example = await request.post('/mcp/example', {
    headers: { Accept: 'application/json, text/event-stream' },
    data: {
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'ver_ejemplo', arguments: { scenario: 'academia' } },
    },
  })
  expect(example.status()).toBe(200)
  expect(await example.json()).toMatchObject({
    id: 1, result: { structuredContent: { example: true, scenario: 'academia' } },
  })
})

test('dos invitados, decisión sin IA y persistencia tras reiniciar la web', async ({
  request, baseURL, playwright,
}) => {
  test.setTimeout(90_000)
  const container = process.env.MISIO_WEB_CONTAINER
  if (process.env.GITHUB_ACTIONS !== 'true' || process.platform !== 'linux'
    || !container || !/^[0-9a-f]{64}$/.test(container) || !baseURL) {
    throw new Error('Falta el contenedor de web del runner Linux')
  }
  const origin = { Origin: baseURL }
  const path = '/api/cases/academia'
  const session = await request.post('/api/session', { headers: origin, data: {} })
  expect(session.status()).toBe(200)
  const { csrf } = await session.json()
  expect(typeof csrf === 'string' && csrf.length > 0).toBe(true)
  const cookie = (await request.storageState()).cookies.find(item => item.name === '__Host-misio')
  expect(cookie?.secure && cookie.httpOnly && cookie.sameSite === 'Lax' && cookie.path === '/').toBe(true)
  const headers = { ...origin, 'X-CSRF-Token': csrf }

  const chat = await request.post(path + '/chat', {
    headers, data: { version: 1, text: 'Prefiero el jueves', consent: true },
  })
  expect(chat.status()).toBe(503)
  expect(await chat.json()).toMatchObject({ error: { code: 'AI_UNAVAILABLE' } })

  const data = { version: 1, change: { scenario: 'academia', capacity: 7 } }
  const forbidden = await request.post(path + '/propose', { headers: origin, data })
  expect(forbidden.status()).toBe(403)
  const proposed = await request.post(path + '/propose', { headers, data })
  expect(proposed.status()).toBe(200)
  const thread: Thread = await proposed.json()
  expect(thread.case.version).toBe(2)
  expect(thread.case.options.some(option => option.id === 'jueves')).toBe(true)
  const decision = { version: 2, optionId: 'jueves', action: 'confirm' }
  const confirmed = await request.post(path + '/decide', { headers, data: decision })
  expect(confirmed.status()).toBe(200)
  expect((await confirmed.json()).case.decision).toEqual(decision)

  execFileSync('docker', ['restart', container], { timeout: 45_000 })
  await expect.poll(async () => (await request.get('/readyz')).status(), {
    timeout: 20_000,
  }).toBe(200)
  const persisted = await request.get(path)
  expect(persisted.status()).toBe(200)
  expect((await persisted.json()).case.decision).toEqual(decision)

  const other = await playwright.request.newContext({ baseURL, ignoreHTTPSErrors: true })
  try {
    expect((await other.post('/api/session', { headers: origin, data: {} })).status()).toBe(200)
    const separate = await other.get(path)
    expect(separate.status()).toBe(200)
    expect((await separate.json()).case).toMatchObject({ version: 1, decision: null })
  } finally {
    await other.dispose()
  }
})
