import type { Response } from 'express'

type Quota = readonly [key: string, limit: number]

// Una sola instancia, sin depender de IP ni de cabeceras de reenvío. Cada petición admitida
// descuenta de un total fijo y, si procede, de la cuota de su huella. Lo rechazado no consume
// ni crea entradas, de modo que los totales por minuto acotan también el tamaño del mapa.
export function minuteLimits() {
  const counts = new Map<string, number>()
  let until = 0
  return (res: Response, total: Quota, own?: Quota): boolean => {
    const now = Date.now()
    if (now >= until) {
      counts.clear()
      until = now + 60_000
    }
    const quotas = own ? [total, own] : [total]
    if (quotas.some(([key, limit]) => (counts.get(key) ?? 0) >= limit)) {
      res.set('Retry-After', String(Math.ceil((until - now) / 1000)))
      res.status(429).json({ error: 'too_many_requests' })
      return false
    }
    for (const [key] of quotas) counts.set(key, (counts.get(key) ?? 0) + 1)
    return true
  }
}

// Huellas de credenciales que el almacén ya dio por buenas. Solo sirven para elegir la cuota.
// No conceden acceso ni evitan comprobar la vigencia y la revocación en cada petición.
export function knownKeys(maximum = 512) {
  const expiries = new Map<string, number>()
  return {
    has: (key: string) => (expiries.get(key) ?? 0) > Date.now(),
    add(key: string, expiresAt: number) {
      if (!expiries.has(key) && expiries.size >= maximum) expiries.delete(expiries.keys().next().value!)
      expiries.set(key, expiresAt)
    },
    delete(key: string) { expiries.delete(key) },
  }
}
