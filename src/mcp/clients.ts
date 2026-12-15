import { InvalidScopeError } from '@modelcontextprotocol/sdk/server/auth/errors.js'
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js'
import { z } from 'zod'
import type { Scope } from '../contracts/index.ts'

export const scopes: Scope[] = ['case:read', 'case:propose']

const profile = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,60}$/),
  name: z.string().regex(/^[\p{L}\p{N} ._-]{1,64}$/u),
  redirectUri: z.string().max(512).refine(value => {
    if (!URL.canParse(value)) return false
    const uri = new URL(value)
    return uri.protocol === 'https:' && uri.href === value &&
      !uri.username && !uri.password && !/[?#*]/.test(value) &&
      !['localhost', '127.0.0.1', '[::1]'].includes(uri.hostname)
  }),
  allowPropose: z.boolean().default(false),
})

export function requestedScopes(input: string[] = [], maximum = 'case:read'): Scope[] {
  if (!input.length) return ['case:read']
  if (!input.includes('case:read') || new Set(input).size !== input.length ||
    input.some(item => !maximum.split(' ').includes(item) || !scopes.some(scope => scope === item))) {
    throw new InvalidScopeError('Permisos no admitidos.')
  }
  return scopes.filter(scope => input.includes(scope))
}

// A cada identidad pública se le asigna de antemano un único retorno controlado.
export function readMcpConfig(env: NodeJS.ProcessEnv) {
  const clients = new Map<string, OAuthClientInformationFull>()
  const mcpExample = env.MCP_ENABLED === 'true'
  try {
    const raw = mcpExample && env.MCP_CLIENTS
    const profiles = z.array(profile).max(16).parse(raw ? JSON.parse(raw) : [])
    for (const entry of profiles) {
      if (clients.has(entry.id) || profiles.some(other =>
        other !== entry && other.redirectUri === entry.redirectUri)) throw new Error()
      const client: OAuthClientInformationFull = {
        client_id: entry.id, client_name: entry.name, redirect_uris: [entry.redirectUri],
        grant_types: ['authorization_code'], response_types: ['code'],
        token_endpoint_auth_method: 'none',
        scope: entry.allowPropose ? scopes.join(' ') : 'case:read',
      }
      clients.set(entry.id, client)
    }
  } catch {
    throw new Error('Configuración MCP_CLIENTS no válida.')
  }

  return {
    mcpExample,
    mcpLink: clients.size > 0,
    scopesSupported: [...clients.values()].some(client => client.scope?.includes('case:propose')) ?
      [...scopes] : ['case:read'],
    clientsStore: { getClient: (id: string) => clients.get(id) },
  }
}

export type McpConfig = ReturnType<typeof readMcpConfig>
