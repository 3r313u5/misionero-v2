import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js'
import {
  InvalidGrantError, InvalidRequestError, InvalidTargetError, InvalidTokenError,
  UnsupportedGrantTypeError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js'
import { z } from 'zod'
import { DomainError } from '../contracts/index.ts'
import type { Scope } from '../contracts/index.ts'
import { requestedScopes, scopes } from './clients.ts'
import type { McpConfig } from './clients.ts'
import { showConsent } from './consent.ts'
import type { McpDeps } from './deps.ts'

const nonce = () => randomBytes(32).toString('base64url')
export const digest = (purpose: string, value: string) =>
  createHash('sha256').update(purpose + ':' + value).digest('hex')
export const opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
export const state = z.string().regex(/^[\x20-\x7e]{1,1024}$/)
const pending = z.strictObject({
  clientId: z.string(), redirectUri: z.string(), audience: z.string(),
  scopes: z.array(z.enum(scopes)), stateHash: z.string(), challenge: opaque,
  expiresAt: z.number(),
})
const bound = pending.extend({ guestId: z.string() })
const credential = pending.omit({ stateHash: true, challenge: true }).extend({
  guestId: z.string(), grantId: z.string(), scenario: z.enum(['academia', 'agenda']),
})
const authorizationCode = credential.extend({ challenge: opaque })
type Credential = z.infer<typeof credential>
const decision = z.strictObject({ ticket: opaque, state: state.nullable() })
export const consent = z.discriminatedUnion('action', [
  decision.extend({ action: z.literal('deny') }),
  decision.extend({ action: z.literal('allow'), scenario: credential.shape.scenario, propose: z.boolean() }),
])

const forbidden = () => new DomainError('FORBIDDEN')
const invalidCode = () => new InvalidGrantError('Código no válido o caducado.')
const invalidToken = () => new InvalidTokenError('Acceso no válido o caducado.')

export function createProvider(deps: McpDeps, { clientsStore }: McpConfig) {
  const { access, oauth } = deps
  const audience = deps.origin + '/mcp'
  const issuer = new URL(deps.origin).href

  function matchesProfile(data: z.infer<typeof pending> | Credential) {
    const client = clientsStore.getClient(data.clientId)
    return data.expiresAt > Date.now() && data.audience === audience &&
      client?.redirect_uris[0] === data.redirectUri && data.scopes.includes('case:read') &&
      data.scopes.every(scope => client.scope?.split(' ').includes(scope))
  }

  async function resolve(data: Credential) {
    if (!matchesProfile(data)) throw forbidden()
    const grant = await access.resolve(data.grantId)
    if (grant.id !== data.grantId || grant.guestId !== data.guestId ||
      grant.clientId !== data.clientId || grant.scenario !== data.scenario ||
      grant.revokedAt !== null || grant.expiresAt <= Date.now() ||
      !data.scopes.every(scope => grant.scopes.includes(scope))) throw forbidden()
    return grant
  }

  async function bind(request: string, guestId: string) {
    const result = pending.safeParse(await oauth.take(digest('request', request)))
    if (!result.success || !matchesProfile(result.data)) throw forbidden()
    const ticket = nonce()
    // Store limita la vigencia también al vencimiento real del invitado.
    await oauth.put(digest('consent', ticket), { ...result.data, guestId }, result.data.expiresAt)
    return { ticket }
  }

  async function decide(input: z.infer<typeof consent>, guestId: string) {
    const result = bound.safeParse(await oauth.take(digest('consent', input.ticket)))
    if (!result.success || !matchesProfile(result.data) || result.data.guestId !== guestId ||
      result.data.stateHash !== digest('state', input.state ?? '')) throw forbidden()
    const data = result.data
    const redirect = new URL(data.redirectUri)
    redirect.searchParams.set('iss', issuer)
    if (input.state) redirect.searchParams.set('state', input.state)
    if (input.action === 'deny') {
      redirect.searchParams.set('error', 'access_denied')
    } else {
      if (input.propose && !data.scopes.includes('case:propose')) throw forbidden()
      const allowed: Scope[] = input.propose ? [...scopes] : ['case:read']
      const grantId = randomUUID()
      const grant = await access.authorize(guestId, {
        id: grantId, clientId: data.clientId, scenario: input.scenario, scopes: allowed,
      })
      const expiresAt = Math.min(grant.expiresAt, Date.now() + 60_000)
      const code = nonce()
      await oauth.put(digest('code', code), {
        guestId, grantId, scenario: input.scenario, clientId: data.clientId,
        scopes: allowed, audience, redirectUri: data.redirectUri, challenge: data.challenge, expiresAt,
      }, expiresAt)
      redirect.searchParams.set('code', code)
    }
    return { redirect: redirect.href }
  }

  const provider: OAuthServerProvider = {
    clientsStore,
    async authorize(client, params, res) {
      if (params.resource?.href !== audience) throw new InvalidTargetError('Recurso no admitido.')
      if (params.redirectUri !== client.redirect_uris[0] || !opaque.safeParse(params.codeChallenge).success ||
        (params.state !== undefined && !state.safeParse(params.state).success)) {
        throw new InvalidRequestError('Solicitud no válida.')
      }
      const allowed = requestedScopes(params.scopes, client.scope)
      const request = nonce()
      const expiresAt = Date.now() + 300_000
      await oauth.put(digest('request', request), {
        clientId: client.client_id, redirectUri: params.redirectUri, audience, scopes: allowed,
        challenge: params.codeChallenge, stateHash: digest('state', params.state ?? ''), expiresAt,
      }, expiresAt)
      showConsent(res, request, client.client_name!, new URL(params.redirectUri).host, allowed.includes('case:propose'))
    },

    async challengeForAuthorizationCode(client, code) {
      const result = authorizationCode.safeParse(await oauth.get(digest('code', code)))
      if (!result.success || result.data.clientId !== client.client_id ||
        !matchesProfile(result.data)) throw invalidCode()
      return result.data.challenge
    },

    // tokenHandler comprueba el verificador S256 antes de llamar a este método.
    // El consumo atómico evita dos canjes incluso si ambos superan esa comprobación.
    async exchangeAuthorizationCode(client, code, _verifier, redirectUri, resource) {
      if (resource?.href !== audience) throw new InvalidTargetError('Recurso no admitido.')
      const result = authorizationCode.safeParse(await oauth.take(digest('code', code)))
      if (!result.success || result.data.clientId !== client.client_id ||
        result.data.redirectUri !== redirectUri) throw invalidCode()
      const { challenge, ...data } = result.data
      const grant = await resolve(data).catch(() => { throw invalidCode() })
      const now = Date.now()
      const seconds = Math.min(1800, Math.floor((grant.expiresAt - now) / 1000))
      if (seconds < 1 || data.expiresAt <= now) throw invalidCode()
      const expiresAt = now + seconds * 1000
      const token = nonce()
      await oauth.put(digest('token', token), { ...data, expiresAt }, expiresAt)
      return { access_token: token, token_type: 'Bearer', expires_in: seconds, scope: data.scopes.join(' ') }
    },

    async exchangeRefreshToken() {
      throw new UnsupportedGrantTypeError('Vuelve a autorizar el caso.')
    },

    async verifyAccessToken(token) {
      if (!opaque.safeParse(token).success) throw invalidToken()
      const result = credential.safeParse(await oauth.get(digest('token', token)))
      if (!result.success) throw invalidToken()
      const data = result.data
      const grant = await resolve(data).catch(() => { throw invalidToken() })
      const expiresAt = Math.floor(Math.min(data.expiresAt, grant.expiresAt) / 1000)
      if (expiresAt <= Date.now() / 1000) throw invalidToken()
      return {
        token, clientId: data.clientId, scopes: data.scopes, expiresAt,
        resource: new URL(audience), extra: { grantId: grant.id, scenario: grant.scenario },
      }
    },

    async revokeToken(client, request) {
      const key = digest('token', request.token)
      const result = credential.safeParse(await oauth.get(key))
      if (result.success && result.data.clientId === client.client_id) await oauth.delete(key)
    },
  }
  return { provider, bind, decide, issuer, audience }
}
