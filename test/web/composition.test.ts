import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createService } from '../../src/domain/index.ts'
import { createApp } from '../../src/web/index.ts'
import { createMemoryStore } from '../domain/memory.ts'
import { origin, request, session } from './http.ts'

function compose(env: NodeJS.ProcessEnv) {
  const { store, metrics } = createMemoryStore()
  const service = createService({ store })
  const app = createApp({ service, oauth: store.oauth, origin, env })
  return { app, metrics }
}

test('la página pública permite volver al escenario sin abrir sesión ni autorizar acciones', async () => {
  const { app, metrics } = compose({})
  const page = await request(app, '/?scenario=agenda', { headers: { 'sec-fetch-site': 'cross-site' } })
  assert.equal(page.status, 200)
  assert.match(page.header('content-type')!, /^text\/html/)
  assert.equal(page.header('set-cookie'), undefined)
  assert.equal(metrics.historyReads, 0)
  assert.equal(metrics.writes, 0)
  for (const path of ['/src/server.ts', '/package.json', '/.env']) {
    assert.equal((await request(app, path)).status, 404)
  }
  const { headers } = await session(app)
  const thread = await request(app, '/api/cases/agenda', { headers })
  assert.equal(thread.json().case.scenario, 'agenda')
  assert.equal(metrics.historyReads, 1)
  assert.equal((await request(app, '/api/grants/permiso', { method: 'DELETE', headers })).status, 204)
  assert.equal((await request(app, '/mcp/example', { body: {} })).status, 404)
})

test('el ejemplo MCP se monta sin IA ni perfiles privados y no consume historial', async () => {
  const { app, metrics } = compose({ MCP_ENABLED: 'true' })
  const caps = await request(app, '/api/capabilities')
  assert.deepEqual(caps.json(), { ai: false, mcpExample: true, mcpLink: false })
  const response = await request(app, '/mcp/example', {
    headers: { accept: 'application/json, text/event-stream' },
    body: {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: {
        protocolVersion: '2025-03-26', capabilities: {},
        clientInfo: { name: 'prueba', version: '1' },
      },
    },
  })
  assert.equal(response.status, 200)
  assert.match(response.body, /"protocolVersion"/)
  assert.equal(response.header('set-cookie'), undefined)
  assert.equal(metrics.historyReads, 0)
  assert.equal(metrics.calls, 0)
})
