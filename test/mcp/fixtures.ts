import assert from 'node:assert/strict'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { randomBytes } from 'node:crypto'
import express from 'express'
import type { Express } from 'express'
import { startAuthorization, exchangeAuthorization } from '@modelcontextprotocol/sdk/client/auth.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { DomainError } from '../../src/contracts/index.ts'
import type { CaseState, Grant, OAuthStore, Scenario, Store } from '../../src/contracts/index.ts'
import { createService } from '../../src/domain/index.ts'
import { authRouter } from '../../src/mcp/auth-router.ts'
import { readMcpConfig } from '../../src/mcp/clients.ts'
import type { McpDeps } from '../../src/mcp/deps.ts'

export const origin = 'https://misionero.example'
export const profiles = [
  { id: 'misionero-claude', name: 'Claude', redirectUri: 'https://claude.ai/api/mcp/auth_callback', allowPropose: true },
  { id: 'misionero-chatgpt', name: 'ChatGPT', redirectUri: 'https://chatgpt.com/connector_platform_oauth_redirect', allowPropose: true },
]
export const config = readMcpConfig({ MCP_ENABLED: 'true', MCP_CLIENTS: JSON.stringify(profiles) })

// Se ejercitan los handlers HTTP en memoria. El socket no se conecta ni escucha.
export function inProcess(app: Express): FetchLike {
  return async (url, init) => {
    const target = new URL(url, origin)
    assert.equal(target.origin, origin)
    const request = new Request(target, init)
    const body = await request.text()
    const socket = new Socket()
    Object.defineProperty(socket, 'remoteAddress', { value: '192.0.2.1' })
    const incoming = new IncomingMessage(socket)
    incoming.method = request.method
    incoming.url = target.pathname + target.search
    incoming.headers = { host: target.host, ...Object.fromEntries(request.headers) }
    if (body) {
      incoming.headers['content-length'] = String(Buffer.byteLength(body))
      incoming.push(Buffer.from(body))
    }
    incoming.rawHeaders = Object.entries(incoming.headers).flatMap(([key, value]) => [key, String(value)])
    incoming.push(null)
    incoming.complete = true
    const outgoing = new ServerResponse(incoming)
    return new Promise<Response>((resolve, reject) => {
      const chunks: Buffer[] = []
      Object.assign(outgoing, {
        write(data: Uint8Array | string) { chunks.push(Buffer.from(data)); return true },
        end(data?: Uint8Array | string) {
          if (data) chunks.push(Buffer.from(data))
          const headers = new Headers()
          for (const [name, value] of Object.entries(outgoing.getHeaders())) headers.set(name, String(value))
          const bytes = chunks.length ? new Uint8Array(Buffer.concat(chunks)) : null
          resolve(new Response(bytes, { status: outgoing.statusCode, headers }))
          outgoing.emit('close')
          return outgoing
        },
      })
      app(incoming as express.Request, outgoing as express.Response, (error?: unknown) => {
        if (error) reject(error)
        else resolve(new Response(null, { status: 404 }))
      })
    })
  }
}

export function fixture() {
  const grants = new Map<string, Grant>()
  const rows = new Map<string, { value: unknown, expiresAt: number }>()
  const oauth: OAuthStore = {
    async put(key, value, expiresAt) {
      assert.match(key, /^[a-f0-9]{64}$/)
      assert.ok(!rows.has(key))
      rows.set(key, { value: structuredClone(value), expiresAt })
    },
    async get(key) {
      const row = rows.get(key)
      return row && row.expiresAt > Date.now() ? structuredClone(row.value) : null
    },
    async take(key) {
      const result = oauth.get(key)
      rows.delete(key)
      return result
    },
    async delete(key) { rows.delete(key) },
  }
  const states = new Map<string, CaseState>()
  const expiresAt = Date.now() + 3600_000
  const store: Store = {
    oauth,
    async createGuest() { throw new Error('No se crean invitados desde MCP') },
    async getGuest(id) { return { id, expiresAt } },
    async reserveAi() { throw new Error('MCP no puede usar la IA web') },
    async addGrant(grant) { grants.set(grant.id, grant) },
    async getGrant(id) { return grants.get(id) ?? null },
    async listGrants(id) { return [...grants.values()].filter(grant => grant.guestId === id) },
    async revokeGrant(guest, id) {
      const grant = grants.get(id)
      if (grant?.guestId === guest) grant.revokedAt = Date.now()
    },
    async withCase(key, run) {
      const grant = 'grantId' in key ? grants.get(key.grantId) : null
      if (grant === undefined) throw new DomainError('FORBIDDEN')
      const { guestId, scenario } = 'guestId' in key ? key : grant!
      const id = guestId + '/' + scenario
      const mutation = run({
        now: Date.now(), guest: { id: guestId, expiresAt }, scenario, grant,
        state: states.get(id) ?? null, messages: grant ? [] : [{ role: 'user', text: 'solo-web' }],
      })
      if (mutation.state) states.set(id, mutation.state)
      return mutation.result
    },
  }
  const { access, mcp, web } = createService({ store })
  const deps: McpDeps = {
    origin, access, mcp, oauth,
    async guestId(req) { return req.get('x-guest') ?? 'invitado-a' },
    checkCsrf(req) {
      if (req.get('origin') !== origin || req.get('x-csrf-token') !== 'valido') throw new DomainError('FORBIDDEN')
    },
  }
  const { router, provider, audience, issuer } = authRouter(deps, config)
  const app = express()
  app.use(router)
  const send = inProcess(app)

  async function post(path: string, value: unknown, extra: Record<string, string> = {}) {
    return send(path, {
      method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-csrf-token': 'valido', ...extra },
      body: JSON.stringify(value),
    })
  }
  async function start(client = profiles[0], scope = 'case:read case:propose') {
    const state = randomBytes(16).toString('hex')
    const clientInformation = { client_id: client.id }
    const { authorizationUrl, codeVerifier } = await startAuthorization(origin, {
      clientInformation, redirectUrl: client.redirectUri, resource: audience, scope, state,
    })
    async function prepare() {
      const page = await send(authorizationUrl)
      assert.equal(page.status, 200)
      const request = (await page.text()).match(/data-request="([\w-]+)"/)?.[1]
      assert.ok(request)
      const bound = await post('/oauth/bind', { request })
      assert.equal(bound.status, 200)
      const { ticket } = await bound.json() as { ticket: string }
      return { request, ticket }
    }
    async function allow(propose = true, scenario: Scenario = 'academia') {
      const { ticket } = await prepare()
      const response = await post('/oauth/consent', { ticket, action: 'allow', scenario, propose, state })
      assert.equal(response.status, 200)
      const redirect = new URL((await response.json() as { redirect: string }).redirect)
      assert.equal(redirect.origin + redirect.pathname, client.redirectUri)
      assert.ok(redirect.searchParams.get('state') === state)
      assert.equal(redirect.searchParams.get('iss'), issuer)
      const authorizationCode = redirect.searchParams.get('code')
      assert.ok(authorizationCode)
      const options = {
        clientInformation, authorizationCode, codeVerifier,
        redirectUri: client.redirectUri, resource: audience, fetchFn: send,
      }
      const exchange = (changes: Partial<typeof options> = {}) =>
        exchangeAuthorization(origin, { ...options, ...changes })
      return { exchange, authorizationCode, ticket }
    }
    return { authorizationUrl, prepare, allow, state, codeVerifier }
  }
  return { deps, send, post, start, rows, grants, provider, audience, issuer, web }
}
