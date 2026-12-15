import express from 'express'
import type { Request, Response } from 'express'
import { z } from 'zod'
import { DomainError, MAX_TEXT } from '../contracts/index.ts'
import type { Web } from '../contracts/index.ts'
import { checkOrigin, openSession, sessionKey } from './session.ts'

export interface Capabilities {
  ai: boolean
  mcpExample: boolean
  mcpLink: boolean
}

const scenario = z.enum(['academia', 'agenda'])
const version = z.int().positive()
const empty = z.strictObject({})
const grantId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
const days = z.array(z.enum([
  'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo',
])).max(7)
const proposal = z.strictObject({
  version,
  change: z.discriminatedUnion('scenario', [
    z.strictObject({
      scenario: z.literal('academia'), day: z.enum(['jueves', 'viernes']).optional(),
      capacity: z.literal([6, 7]).optional(),
    }),
    z.strictObject({
      scenario: z.literal('agenda'), count: z.int().optional(), minutes: z.int().optional(),
      start: z.string().length(5).optional(), end: z.string().length(5).optional(),
      excludeDays: days.optional(), includeDays: days.optional(),
    }),
  ]),
})
const chat = z.strictObject({
  version, consent: z.literal(true),
  text: z.string().max(MAX_TEXT).refine(text => !!text.trim() && !text.includes('\0')),
})
const decision = z.strictObject({
  version, optionId: z.string().min(1).max(32), action: z.enum(['confirm', 'discard']),
})

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new DomainError('INVALID_INPUT')
  return result.data
}

// Una sola instancia. El límite general acota también el mapa de huellas por minuto.
function minuteLimits() {
  const counts = new Map<string, number>()
  let until = Date.now() + 60_000
  return (res: Response, key: string, limit: number): boolean => {
    const now = Date.now()
    if (now >= until) {
      counts.clear()
      until = now + 60_000
    }
    const count = counts.get(key) ?? 0
    if (count >= limit) {
      res.set('Retry-After', String(Math.ceil((until - now) / 1000)))
      res.status(429).json({ error: { code: 'RATE_LIMITED' } })
      return false
    }
    counts.set(key, count + 1)
    return true
  }
}

export function api(web: Web, origin: string, capabilities: Capabilities, checkCsrf: (req: Request) => void) {
  const router = express.Router({ caseSensitive: true, strict: true })
  const allow = minuteLimits()
  const json = express.json({ limit: 12 * 1024, inflate: false })
  router.use((req, res, next) => {
    if (!allow(res, 'api', 1200)) return
    if (req.originalUrl.includes('?')) throw new DomainError('INVALID_INPUT')
    if (req.method === 'POST') {
      if (!req.is('application/json')) throw new DomainError('INVALID_INPUT')
    } else if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0) !== 0) {
      throw new DomainError('INVALID_INPUT')
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      const site = req.get('Sec-Fetch-Site')
      if ((req.get('Origin') !== undefined && req.get('Origin') !== origin) ||
        (site !== undefined && site !== 'same-origin')) throw new DomainError('FORBIDDEN')
    }
    next()
  })

  router.get('/capabilities', (_req, res) => {
    const { ai, mcpExample, mcpLink } = capabilities
    res.json({ ai, mcpExample, mcpLink })
  })
  router.post('/session', (req, _res, next) => {
    checkOrigin(req, origin)
    next()
  }, json, async (req, res) => {
    parse(empty, req.body)
    await openSession(web, req, res, () => allow(res, 'new', 60))
  })

  router.use(['/cases', '/grants'], (req, res, next) => {
    const key = sessionKey(req)
    if (!allow(res, key, 90)) return
    if (req.method !== 'GET' && req.method !== 'HEAD') checkCsrf(req)
    res.locals.guest = key
    next()
  })
  router.get('/cases/:scenario', async (req, res) => {
    res.json(await web.read(res.locals.guest, parse(scenario, req.params.scenario)))
  })
  router.post('/cases/:scenario/chat', json, async (req, res) => {
    const key = res.locals.guest
    if (!allow(res, 'chat/' + key, 12)) return
    res.json(await web.chat(key, parse(scenario, req.params.scenario), parse(chat, req.body)))
  })
  router.post('/cases/:scenario/propose', json, async (req, res) => {
    const name = parse(scenario, req.params.scenario)
    const input = parse(proposal, req.body)
    if (input.change.scenario !== name || Object.keys(input.change).length < 2) {
      throw new DomainError('INVALID_INPUT')
    }
    res.json(await web.propose(res.locals.guest, name, input))
  })
  router.post('/cases/:scenario/decide', json, async (req, res) => {
    res.json(await web.decide(res.locals.guest, parse(scenario, req.params.scenario), parse(decision, req.body)))
  })
  router.get('/grants', async (_req, res) => {
    const grants = await web.listGrants(res.locals.guest)
    res.json({ grants: grants.map(({ id, clientId, scenario, scopes, expiresAt, revokedAt }) =>
      ({ id, clientId, scenario, scopes, expiresAt, revokedAt })) })
  })
  router.delete('/grants/:id', async (req, res) => {
    const id = parse(grantId, req.params.id)
    await web.revoke(res.locals.guest, id)
    res.status(204).end()
  })
  router.use((_req, _res, next) => next(new DomainError('NOT_FOUND')))
  return router
}
