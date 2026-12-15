import express from 'express'
import type { RequestHandler, Response } from 'express'
import { authorizationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/authorize.js'
import { tokenHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/token.js'
import { revocationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/revoke.js'
import { createOAuthMetadata, mcpAuthMetadataRouter } from '@modelcontextprotocol/sdk/server/auth/router.js'
import { OAuthError } from '@modelcontextprotocol/sdk/server/auth/errors.js'
import { z } from 'zod'
import { DomainError } from '../contracts/index.ts'
import type { McpConfig } from './clients.ts'
import { consentCss, consentScript } from './consent.ts'
import { minuteLimits } from './limits.ts'
import { consent, createProvider, digest, opaque, state } from './provider.ts'
import type { McpDeps } from './deps.ts'

const exchange = z.strictObject({
  grant_type: z.literal('authorization_code'), client_id: z.string(), code: opaque,
  code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
  redirect_uri: z.string(), resource: z.string(),
})
const revoke = z.strictObject({
  client_id: z.string(), token: z.string().max(512), token_type_hint: z.string().optional(),
})

function fail(res: Response, error = 'invalid_request') {
  res.status(400).json({ error })
}

function refuse(res: Response, error: unknown) {
  if (error instanceof DomainError) res.status(error.status).json({ error: 'access_denied' })
  else if (error instanceof OAuthError) fail(res, error.errorCode)
  else res.status(500).json({ error: 'server_error' })
}

export function authRouter(deps: McpDeps, config: McpConfig) {
  const { provider, bind, decide, issuer, audience } = createProvider(deps, config)
  const router = express.Router({ caseSensitive: true, strict: true })
  const { clientsStore, scopesSupported } = config
  const metadata = {
    ...createOAuthMetadata({ provider, issuerUrl: new URL(issuer), scopesSupported }),
    grant_types_supported: ['authorization_code'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    authorization_response_iss_parameter_supported: true,
  }
  router.use(mcpAuthMetadataRouter({
    oauthMetadata: metadata, resourceServerUrl: new URL(audience),
    scopesSupported, resourceName: 'MisioNero',
  }))

  // El SDK redirige los errores posteriores a la validación del cliente. Reconstruimos
  // solo ese retorno desde el registro para añadir RFC 9207 sin reflejar diagnósticos.
  const validateReturn: RequestHandler = (req, res, next) => {
    if (req.method !== 'GET' || req.path !== '/') return res.status(405).set('Allow', 'GET').end()
    const { client_id, redirect_uri, resource, state: value } = req.query
    const client = typeof client_id === 'string' && clientsStore.getClient(client_id)
    if (!client) return fail(res, 'invalid_client')
    const registered = client.redirect_uris[0]
    if (redirect_uri !== registered || (value !== undefined && !state.safeParse(value).success)) return fail(res)
    const reject = (error: string) => {
      const url = new URL(registered)
      url.searchParams.set('iss', issuer)
      url.searchParams.set('error', error)
      if (typeof value === 'string') url.searchParams.set('state', value)
      res.status(302).set('Location', url.href).end()
    }
    if (resource !== audience) return reject('invalid_target')
    res.redirect = (status: number | string, location?: string) => {
      const target = typeof status === 'string' ? status : location!
      reject(new URL(target).searchParams.get('error') ?? 'server_error')
    }
    next()
  }
  router.use('/authorize', validateReturn, authorizationHandler({ provider }))

  const form = express.urlencoded({ extended: false, limit: '8kb', parameterLimit: 12, inflate: false })
  const validateForm: RequestHandler = (req, res, next) => {
    if (req.method !== 'POST') return next()
    if (!req.is('application/x-www-form-urlencoded') || req.headers.authorization ||
      Object.keys(req.query).length) return fail(res)
    if (req.baseUrl === '/token') {
      if (req.body?.grant_type !== 'authorization_code') return fail(res, 'unsupported_grant_type')
      const data = exchange.safeParse(req.body)
      if (!data.success) return fail(res)
      if (data.data.resource !== audience) return fail(res, 'invalid_target')
      const client = clientsStore.getClient(data.data.client_id)
      if (!client || data.data.redirect_uri !== client.redirect_uris[0]) return fail(res, 'invalid_grant')
    } else if (!revoke.safeParse(req.body).success) return fail(res)
    next()
  }
  router.use('/token', form, validateForm, tokenHandler({ provider }))
  router.use('/revoke', form, validateForm, revocationHandler({ provider }))

  router.get('/oauth/consent.js', (_req, res) => res.type('js').send(consentScript))
  router.get('/oauth/consent.css', (_req, res) => res.type('css').send(consentCss))
  const allow = minuteLimits()
  const admit: RequestHandler = (req, res, next) => {
    try {
      // Sin perfiles no puede haber solicitudes que vincular ni motivo para leer la sesión.
      if (!config.mcpLink || !req.is('application/json') || req.get('origin') !== deps.origin) {
        throw new DomainError('FORBIDDEN')
      }
      deps.checkCsrf(req)
    } catch (error) {
      return refuse(res, error)
    }
    // La cabecera ya comprobada se deriva de la cookie e identifica la sesión sin leer la base.
    // Una cookie inventada también supera esa comprobación, por lo que hace falta un total.
    const key = digest('limit', req.get('x-csrf-token') ?? '')
    if (allow(res, ['consent', 300], ['consent/' + key, 30])) next()
  }
  const json = express.json({ limit: '8kb', inflate: false })
  router.post(['/oauth/bind', '/oauth/consent'], admit, json, async (req, res) => {
    try {
      if (req.path === '/oauth/bind') {
        const input = z.strictObject({ request: opaque }).safeParse(req.body)
        if (!input.success) return fail(res)
        res.json(await bind(input.data.request, await deps.guestId(req)))
      } else {
        const input = consent.safeParse(req.body)
        if (!input.success) return fail(res)
        res.json(await decide(input.data, await deps.guestId(req)))
      }
    } catch (error) {
      refuse(res, error)
    }
  })
  return { router, provider, audience, issuer }
}
