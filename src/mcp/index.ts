import express from 'express'
import type { Express, ErrorRequestHandler, RequestHandler } from 'express'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js'
import { getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js'
import { readMcpConfig } from './clients.ts'
import { authRouter } from './auth-router.ts'
import { createMcpServer } from './tools.ts'
import type { McpDeps } from './deps.ts'

export { readMcpConfig }
export type { McpDeps }

export function mountMcp(app: Express, deps: McpDeps, config = readMcpConfig(process.env)): void {
  if (!config.mcpExample) return
  const origin = new URL(deps.origin)
  if (origin.protocol !== 'https:' || origin.origin !== deps.origin) {
    throw new Error('El origen de MCP debe ser HTTPS y canónico.')
  }
  const { router, provider, audience } = authRouter(deps, config)
  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(new URL(audience))
  const authenticate = requireBearerAuth({
    verifier: provider, requiredScopes: ['case:read'], expectedResource: new URL(audience), resourceMetadataUrl,
  })
  const bearer: RequestHandler = (req, res, next) => {
    // El middleware del SDK separa la cabecera por espacios. No aceptar campos sobrantes.
    const header = req.get('authorization')
    if (header !== undefined && (!/^Bearer [A-Za-z0-9_-]{43}$/i.test(header) ||
      (req.headersDistinct.authorization?.length ?? 0) > 1)) {
      res.set('WWW-Authenticate', `Bearer error="invalid_token", scope="case:read", resource_metadata="${resourceMetadataUrl}"`)
      return res.status(401).json({ error: 'invalid_token' })
    }
    return authenticate(req, res, next)
  }

  router.use('/mcp', (req, res, next) => {
    const source = req.get('origin')
    if (source !== undefined && source !== deps.origin) return res.status(403).end()
    if (Object.keys(req.query).length) return res.status(400).end()
    next()
  })
  const json = express.json({ limit: '32kb', inflate: false })
  const transport: RequestHandler = async (req, res) => {
    if (req.method !== 'POST') return res.status(405).set('Allow', 'POST').end()
    if (!req.is('application/json')) return res.status(415).end()
    if (!req.body || Array.isArray(req.body)) return res.status(400).end()
    let server
    if (req.path === '/mcp/example') {
      if (req.headers.authorization !== undefined) return res.status(400).end()
      server = createMcpServer(deps.mcp, deps.origin, { example: true })
    } else {
      const auth = req.auth
      const grantId = auth?.extra?.grantId
      const scenario = auth?.extra?.scenario
      if (!auth?.expiresAt || typeof grantId !== 'string' ||
        (scenario !== 'academia' && scenario !== 'agenda')) return res.status(401).end()
      const canPropose = auth.scopes.includes('case:propose')
      if (!canPropose && req.body.method === 'tools/call' && req.body.params?.name === 'proponer_cambio') {
        res.set('WWW-Authenticate', 'Bearer error="insufficient_scope", scope="case:read case:propose", ' +
          `resource_metadata="${resourceMetadataUrl}"`)
        return res.status(403).json({ error: 'insufficient_scope' })
      }
      server = createMcpServer(deps.mcp, deps.origin, {
        example: false, grantId, scenario, canPropose, expiresAt: auth.expiresAt * 1000,
      })
    }
    const http = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.once('close', () => { void server.close() })
    await server.connect(http)
    await http.handleRequest(req, res, req.body)
  }
  router.all('/mcp', json, bearer, transport)
  router.all('/mcp/example', json, transport)
  const safeError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (res.headersSent) return res.end()
    const status = [400, 413, 415].includes(error?.status) ? error.status : 500
    res.status(status).json({ error: status === 500 ? 'server_error' : 'invalid_request' })
  }
  router.use(safeError)

  // El proxy termina TLS y preserva Host. Nunca deducimos destinos a partir de cabeceras.
  app.use(['/mcp', '/oauth', '/authorize', '/revoke', '/token', '/.well-known/oauth-authorization-server',
    '/.well-known/oauth-protected-resource'], (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' })
    if (req.get('host') !== origin.host) return res.status(403).end()
    next()
  })
  app.use(router)
}
