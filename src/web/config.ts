export function publicHost(origin: string): string {
  const url = new URL(origin)
  if (url.protocol !== 'https:' || url.origin !== origin) {
    throw new Error('PUBLIC_ORIGIN debe ser un origen HTTPS canónico sin barra final')
  }
  return url.host
}

function limit(value: string | undefined, maximum: number): number {
  if (!value || !/^[1-9]\d*$/.test(value)) return 0
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? Math.min(parsed, maximum) : 0
}

export function serverConfig(env: NodeJS.ProcessEnv) {
  const origin = env.PUBLIC_ORIGIN
  const database = env.DATABASE_URL
  const port = env.PORT ?? '3000'
  if (!origin || !database?.trim()) throw new Error('Falta PUBLIC_ORIGIN o DATABASE_URL')
  publicHost(origin)
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) throw new Error('PORT no válido')
  return {
    origin, database, port: Number(port),
    budget: {
      global: limit(env.AI_GLOBAL_LIMIT, 100),
      perGuest: limit(env.AI_PER_GUEST_LIMIT, 12),
    },
  }
}
