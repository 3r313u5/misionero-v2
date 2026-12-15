import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import express from 'express'
import { RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { discoverOAuthServerInfo, extractResourceMetadataUrl } from '@modelcontextprotocol/sdk/client/auth.js'
import { mountMcp, readMcpConfig } from '../../src/mcp/index.ts'
import { fixture, inProcess, origin, config } from './fixtures.ts'
import { protocol } from './protocol.ts'

const call = (name: string, args: object = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
})
const change = { version: 1, change: { scenario: 'academia', capacity: 7 } }
const output = (result: unknown) => CallToolResultSchema.parse(result).structuredContent

test('Descubrimiento protegido, origen HTTPS y separación de la ruta pública', async () => {
  const { deps, send, authorize } = protocol()
  const unmounted = express()
  mountMcp(unmounted, deps, readMcpConfig({}))
  assert.equal((await inProcess(unmounted)('/mcp/example', call('ver_ejemplo'))).status, 404)
  assert.throws(() => mountMcp(express(), { ...deps, origin: 'http://misionero.example' }, config))
  const response = await send('/mcp')
  assert.equal(response.status, 401)
  const challenge = response.headers.get('www-authenticate')!
  assert.ok(challenge.includes('resource_metadata="' + origin + '/.well-known/oauth-protected-resource/mcp"'))
  assert.ok(challenge.includes('scope="case:read"'))
  const info = await discoverOAuthServerInfo(origin + '/mcp', {
    resourceMetadataUrl: extractResourceMetadataUrl(response), fetchFn: send,
  })
  assert.equal(info.resourceMetadata?.resource, origin + '/mcp')
  assert.equal(info.authorizationServerUrl, info.authorizationServerMetadata?.issuer)
  assert.equal(info.authorizationServerMetadata?.token_endpoint, origin + '/token')
  assert.equal((await send('/mcp', call('ver_ejemplo'))).status, 401)
  const request = call('ver_caso')
  const auth = { ...request.headers, authorization: 'Bearer ' + await authorize(false) }
  const malformedHeader = { ...auth, authorization: auth.authorization + ' sobrante' }
  assert.equal((await send('/mcp', { ...request, headers: malformedHeader })).status, 401)
  for (const [path, headers] of [
    ['/mcp', { ...auth, origin: 'https://otro.example' }],
    ['/mcp', { ...auth, host: 'otro.example' }],
    ['/mcp/example', { ...request.headers, origin: 'null' }],
  ] as const) {
    assert.equal((await send(path, { ...request, headers })).status, 403)
  }
  assert.equal((await send('/mcp/example', { ...request, headers: auth })).status, 400)
  const denied = await send('/mcp', { ...call('proponer_cambio', change), headers: auth })
  assert.equal(denied.status, 403)
  assert.match(denied.headers.get('www-authenticate')!, /insufficient_scope.+case:propose/)
  const malformed = await send('/mcp', { ...request, headers: auth, body: '{sin-cerrar' })
  assert.equal(malformed.status, 400)
  assert.ok(!(await malformed.text()).includes('sin-cerrar'))
})

test('SDK Streamable HTTP sin sesión, ejemplo ficticio y recurso autónomo con CSP mínima', async t => {
  const { connect, grants, rows, deps } = protocol()
  deps.access.resolve = async () => { throw new Error('No debe consultar invitados') }
  const { client, transport } = await connect()
  t.after(() => client.close())
  assert.equal(transport.sessionId, undefined)
  const tools = (await client.listTools()).tools
  assert.deepEqual(tools.map(tool => tool.name), ['ver_ejemplo'])
  assert.equal(tools[0].annotations?.readOnlyHint, true)
  const resources = (await client.listResources()).resources
  assert.equal(resources.length, 1)
  const uri = resources[0].uri
  assert.equal(tools[0]._meta?.['ui/resourceUri'], uri)
  assert.equal(resources[0].mimeType, RESOURCE_MIME_TYPE)
  const [resource] = (await client.readResource({ uri })).contents
  assert.equal(resource.mimeType, RESOURCE_MIME_TYPE)
  assert.deepEqual(resource._meta?.ui, {
    prefersBorder: true,
    csp: { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] },
  })
  assert.ok('text' in resource)
  const html = resource.text
  assert.ok(!/<script[^>]+src=|<link\b|<iframe\b/i.test(html))
  assert.ok(html.includes("default-src 'none'") && html.includes('lang="es"'))
  for (const tag of ['script', 'style']) {
    const source = html.match(new RegExp('<' + tag + '[^>]*>([\\s\\S]*?)</' + tag + '>'))?.[1]
    assert.ok(source)
    const hash = createHash('sha256').update(source).digest('base64')
    assert.ok(html.includes("'sha256-" + hash + "'"))
  }
  const result = await client.callTool({ name: 'ver_ejemplo', arguments: { scenario: 'agenda' } })
  assert.equal(output(result)?.example, true)
  assert.equal(output(result)?.canPropose, false)
  assert.ok(JSON.stringify(result.content).includes('Ejemplo ficticio'))
  const privateCall = await client.callTool({ name: 'ver_caso', arguments: {} })
  assert.equal(privateCall.isError, true)
  assert.equal(grants.size + rows.size, 0)
})

test('El SDK opera sobre el dominio real. Web, asistente y ejemplo conservan sus límites', async t => {
  const { connect, authorize, web, grants, send } = protocol()
  const token = await authorize(true)
  const { client, transport } = await connect(token)
  t.after(() => client.close())
  assert.equal(transport.sessionId, undefined)
  const tools = await client.listTools()
  assert.deepEqual(tools.tools.map(tool => tool.name), ['ver_caso', 'proponer_cambio'])
  const [resource] = (await client.listResources()).resources
  assert.equal(resource.uri, 'ui://misionero/caso.html')
  const read = () => client.callTool({ name: 'ver_caso', arguments: {} })
  const result = await read()
  const grant = [...grants.values()][0]
  assert.equal(output(result)?.scenario, 'academia')
  assert.equal(output(result)?.canPropose, true)
  const data = JSON.stringify(result)
  assert.ok(data.includes(origin + '/?scenario=academia'))
  for (const secret of [grant.id, grant.guestId, token, 'messages', 'solo-web', 'agenda']) {
    assert.ok(!data.includes(secret))
  }
  for (const args of [{ scenario: 'agenda' }, { guestId: 'invitado-b' }, { grantId: 'otro' }]) {
    assert.equal((await client.callTool({ name: 'ver_caso', arguments: args })).isError, true)
  }
  const propose = (args: Record<string, unknown>) => client.callTool({ name: 'proponer_cambio', arguments: args })
  for (const invalid of [
    { ...change, action: 'confirm' }, { ...change, change: { scenario: 'agenda', count: 2 } },
    { ...change, change: { scenario: 'academia', capacity: 8 } }, { ...change, grantId: 'otro' },
  ]) assert.equal((await propose(invalid)).isError, true)
  assert.equal(output(await propose(change))?.version, 2)
  const stale = await propose(change)
  assert.equal(stale.isError, true)
  assert.ok(JSON.stringify(stale.content).includes('Actualiza'))
  assert.equal((await web.read('invitado-a', 'academia')).case.version, 2)
  assert.equal((await web.read('invitado-b', 'academia')).case.version, 1)
  const other = await connect()
  t.after(() => other.client.close())
  const example = await other.client.callTool({ name: 'ver_ejemplo', arguments: { scenario: 'academia' } })
  assert.equal(output(example)?.version, 1)
  await web.decide('invitado-a', 'academia', { action: 'confirm', version: 2, optionId: 'jueves' })
  const final = await read()
  assert.equal(output(final)?.canPropose, false)
  assert.ok(JSON.stringify(final.content).includes('Confirmado en la web'))
  assert.equal((await propose({ ...change, version: 2 })).isError, true)
  await web.revoke('invitado-b', grant.id)
  assert.equal(output(await read())?.version, 2)
  await web.revoke('invitado-a', grant.id)
  const request = call('ver_caso')
  const denied = await send('/mcp', { ...request, headers: { ...request.headers, authorization: 'Bearer ' + token } })
  assert.equal(denied.status, 401)
  assert.ok(!(await denied.text()).includes('Ejemplo'))
})

test('Lectura sin herramienta de escritura y correcciones de agenda acotadas al caso', async t => {
  const { authorize, connect } = protocol()
  const reader = await connect(await authorize(false, 'agenda'))
  const writer = await connect(await authorize(true, 'agenda'))
  t.after(() => Promise.all([reader.client.close(), writer.client.close()]).then(() => {}))
  assert.deepEqual((await reader.client.listTools()).tools.map(tool => tool.name), ['ver_caso'])
  const args = { version: 1, change: { scenario: 'agenda', excludeDays: ['sábado'], end: '19:00' } }
  const updated = await writer.client.callTool({ name: 'proponer_cambio', arguments: args })
  assert.equal(output(updated)?.version, 2)
  const read = await reader.client.callTool({ name: 'ver_caso', arguments: {} })
  assert.equal(output(read)?.canPropose, false)
  assert.ok(JSON.stringify(read.content).includes('sábado'))
})

test('Transporte Node con conexión HTTP local en CI Linux', {
  skip: process.env.CI !== 'true' || process.platform !== 'linux',
}, async t => {
  const { app, authorize } = protocol()
  const server = app.listen(0, '127.0.0.1')
  t.after(() => { server.close(); server.closeAllConnections() })
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const { request } = await import('node:http')
  const token = await authorize(true)
  const input = call('ver_caso')
  const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
    const outgoing = request({
      host: '127.0.0.1', port: address.port, path: '/mcp', method: input.method,
      headers: { ...input.headers, host: new URL(origin).host, authorization: 'Bearer ' + token },
    }, resolve)
    outgoing.on('error', reject)
    outgoing.end(input.body)
  })
  const chunks = []
  for await (const chunk of response) chunks.push(chunk)
  assert.equal(response.statusCode, 200)
  assert.equal(response.headers['mcp-session-id'], undefined)
  assert.equal(JSON.parse(Buffer.concat(chunks).toString()).result.structuredContent.scenario, 'academia')
})
