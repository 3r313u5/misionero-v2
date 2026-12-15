import { fileURLToPath } from 'node:url'
import express from 'express'
import type { ErrorRequestHandler, Express } from 'express'
import { DomainError } from '../contracts/index.ts'
import type { Web } from '../contracts/index.ts'
import { api } from './api.ts'
import type { Capabilities } from './api.ts'
import { publicHost } from './config.ts'
import { browserAccess } from './session.ts'

const publicRoot = fileURLToPath(new URL('../../public/', import.meta.url))
const policy = [
  "default-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'",
  "script-src 'self'", "style-src 'self'", "img-src 'self'", "font-src 'self'", "connect-src 'self'",
].join('; ')

const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
  if (res.headersSent) {
    res.destroy()
    return
  }
  if (error instanceof DomainError) {
    res.status(error.status).json({ error: { code: error.code } })
    return
  }
  // Nunca reflejar cabeceras, cuerpo, errores del proveedor ni trazas de Express.
  if (error instanceof URIError || [400, 413, 415].includes(error?.status)) {
    res.status(400).json({ error: { code: 'INVALID_INPUT' } })
    return
  }
  res.status(500).json({ error: { code: 'INTERNAL_ERROR' } })
}

interface HttpOptions {
  web: Web
  origin: string
  capabilities: Capabilities
  ready?: () => Promise<void>
  mount: (app: Express, browser: ReturnType<typeof browserAccess>) => void
}

export function createHttpApp({ web, origin, capabilities, ready, mount }: HttpOptions): Express {
  const host = publicHost(origin)
  const app = express()
  app.disable('x-powered-by')
  app.disable('etag')
  app.enable('case sensitive routing')
  app.enable('strict routing')
  app.set('json escape', true)
  app.use((_req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'Content-Security-Policy': policy,
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
      'Strict-Transport-Security': 'max-age=31536000',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
    })
    next()
  })

  // Las sondas internas no usan credenciales ni revelan el estado del modelo.
  app.get('/healthz', (_req, res) => { res.json({ ok: true }) })
  let probe: Promise<void> | undefined
  app.get('/readyz', async (_req, res) => {
    try {
      if (ready) {
        probe ??= ready().finally(() => { probe = undefined })
        await probe
        res.json({ ok: true })
        return
      }
    } catch { /* La base no está preparada. */ }
    res.status(503).json({ ok: false })
  })
  app.use((req, _res, next) => {
    if (req.headers.host?.toLowerCase() !== host || (req.headersDistinct.host?.length ?? 0) > 1) {
      throw new DomainError('FORBIDDEN')
    }
    next()
  })
  const browser = browserAccess(web, origin)
  app.use('/api', api(web, origin, capabilities, browser.checkCsrf))
  mount(app, browser)

  app.get(['/', '/index.html'], (req, _res, next) => {
    if (req.originalUrl.includes('?') && !/^[^?]+\?scenario=(academia|agenda)$/.test(req.originalUrl)) {
      throw new DomainError('INVALID_INPUT')
    }
    next()
  })
  app.use(express.static(publicRoot, {
    cacheControl: false, etag: false, lastModified: false, redirect: false, dotfiles: 'ignore',
  }))
  app.use((_req, _res, next) => next(new DomainError('NOT_FOUND')))
  app.use(handleError)
  return app
}
