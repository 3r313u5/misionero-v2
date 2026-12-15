import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Request, Response } from 'express'
import { DomainError, GUEST_TTL_MS } from '../contracts/index.ts'
import type { Web } from '../contracts/index.ts'

const COOKIE = '__Host-misio'
const TOKEN = /^[A-Za-z0-9_-]{43}$/

function cookie(req: Request): string | undefined {
  const values = req.headers.cookie?.split(';')
    .map(part => part.trim())
    .filter(part => part.startsWith(COOKIE + '=')) ?? []
  if (values.length > 1) throw new DomainError('FORBIDDEN')
  const value = values[0]?.slice(COOKIE.length + 1)
  return value && TOKEN.test(value) ? value : undefined
}

function fingerprint(token: string): string {
  return createHash('sha256').update(token).digest('base64url')
}

function csrf(token: string): string {
  return createHmac('sha256', token).update('misio-web-csrf-v1').digest('base64url')
}

// Las operaciones de caso y permisos comprueban la vigencia en su propia transacción.
export function sessionKey(req: Request): string {
  const token = cookie(req)
  if (!token) throw new DomainError('SESSION_EXPIRED')
  return fingerprint(token)
}

export function checkOrigin(req: Request, origin: string): void {
  const site = req.get('Sec-Fetch-Site')
  if (req.get('Origin') !== origin || (site !== undefined && site !== 'same-origin')) {
    throw new DomainError('FORBIDDEN')
  }
}

export function browserAccess(web: Web, origin: string) {
  return {
    async guestId(req: Request): Promise<string> {
      return (await web.getGuest(sessionKey(req))).id
    },
    checkCsrf(req: Request): void {
      checkOrigin(req, origin)
      const token = cookie(req)
      if (!token) throw new DomainError('FORBIDDEN')
      const supplied = req.get('X-CSRF-Token')
      if (!supplied || !TOKEN.test(supplied) ||
        !timingSafeEqual(Buffer.from(supplied), Buffer.from(csrf(token)))) {
        throw new DomainError('FORBIDDEN')
      }
    },
  }
}

export async function openSession(web: Web, req: Request, res: Response, allowNew: () => boolean) {
  const current = cookie(req)
  if (current) {
    try {
      const guest = await web.getGuest(fingerprint(current))
      res.json({ expiresAt: guest.expiresAt, csrf: csrf(current) })
      return
    } catch (error) {
      if (!(error instanceof DomainError && error.code === 'SESSION_EXPIRED')) throw error
    }
  }
  if (!allowNew()) return
  const token = randomBytes(32).toString('base64url')
  const guest = await web.createGuest(fingerprint(token))
  res.cookie(COOKIE, token, {
    path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: GUEST_TTL_MS,
  })
  res.json({ expiresAt: guest.expiresAt, csrf: csrf(token) })
}
