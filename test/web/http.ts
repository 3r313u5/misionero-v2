import { once } from 'node:events'
import { IncomingMessage, ServerResponse } from 'node:http'
import type { Socket } from 'node:net'
import { Duplex } from 'node:stream'
import type { Express } from 'express'

export const origin = 'https://misio.example'
interface Options {
  method?: string
  headers?: Record<string, string>
  body?: unknown
  raw?: string
}

// Petición HTTP en memoria. Ni Express ni el cliente abren un puerto.
export async function request(app: Express, url: string, options: Options = {}) {
  const chunks: Buffer[] = []
  const stream = new Duplex({
    read() {},
    write(chunk, _encoding, done) { chunks.push(Buffer.from(chunk)); done() },
  }) as Socket
  const req = new IncomingMessage(stream)
  const raw = options.raw ?? JSON.stringify(options.body)
  const headers: Record<string, string> = { host: new URL(origin).host }
  if (raw !== undefined) {
    headers['content-type'] = 'application/json'
    headers['content-length'] = String(Buffer.byteLength(raw))
  }
  Object.assign(headers, options.headers)
  req.httpVersion = '1.1'
  req.httpVersionMajor = 1
  req.httpVersionMinor = 1
  req.method = options.method ?? (raw === undefined ? 'GET' : 'POST')
  req.url = url
  req.rawHeaders = Object.entries(headers).flat()
  req.headers = headers
  if (raw !== undefined) req.push(Buffer.from(raw))
  req.complete = true
  req.push(null)
  const res = new ServerResponse(req)
  res.assignSocket(stream)
  const finished = once(res, 'finish', { signal: AbortSignal.timeout(3000) })
  app(req, res)
  await finished
  res.detachSocket(stream)
  stream.destroy()
  const wire = Buffer.concat(chunks).toString('utf8')
  const body = wire.slice(wire.indexOf('\r\n\r\n') + 4)
  return {
    status: res.statusCode,
    header: (name: string) => res.getHeader(name)?.toString(),
    body,
    json: () => JSON.parse(body),
  }
}

export async function session(app: Express, cookie?: string) {
  const headers: Record<string, string> = cookie ? { origin, cookie } : { origin }
  const res = await request(app, '/api/session', { headers, body: {} })
  const current = res.header('set-cookie')?.split(';')[0] ?? cookie
  if (res.status !== 200 || !current) throw new Error('No se pudo abrir la sesión de prueba')
  const { csrf, expiresAt } = res.json()
  return {
    cookie: current, csrf, expiresAt, res,
    headers: { origin, cookie: current, 'x-csrf-token': csrf as string },
  }
}
