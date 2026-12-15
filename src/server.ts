import { createServer } from 'node:http'
import { createAi } from './ai/index.ts'
import { createService } from './domain/index.ts'
import { createPool, createStore, purge, ready, startPurge } from './store/index.ts'
import { createApp } from './web/index.ts'
import { serverConfig } from './web/config.ts'

async function prepare(env: NodeJS.ProcessEnv) {
  const { database, origin, port, budget } = serverConfig(env)
  const pool = createPool(database)
  pool.on('error', () => console.error('Se perdió una conexión inactiva con la base'))
  try {
    // Las migraciones se ejecutan por separado con el rol de propietario.
    await ready(pool)
    await purge(pool)
    const store = createStore(pool)
    const ai = budget.global && budget.perGuest ? createAi(env) : undefined
    const service = createService({ store, ai, budget })
    const app = createApp({
      service, oauth: store.oauth, origin, env, aiEnabled: !!ai, ready: () => ready(pool),
    })
    const server = createServer({
      headersTimeout: 10_000, requestTimeout: 15_000, keepAliveTimeout: 5_000,
      connectionsCheckingInterval: 1000, maxHeaderSize: 16 * 1024,
    }, app)
    server.setTimeout(30_000)
    server.maxRequestsPerSocket = 100
    const stopPurge = startPurge(pool, () => console.error('No se pudo depurar la base'))
    async function close() {
      const deadline = setTimeout(() => server.closeAllConnections(), 25_000).unref()
      try {
        await new Promise<void>(resolve => server.close(() => resolve()))
        await stopPurge()
      } finally {
        clearTimeout(deadline)
        await pool.end()
      }
    }
    return { server, port, close }
  } catch (error) {
    await pool.end()
    throw error
  }
}

async function main() {
  const { server, port, close } = await prepare(process.env)
  let closing = false
  function shutdown() {
    if (closing) return
    closing = true
    void close().catch(() => {
      console.error('No se pudo cerrar el servicio correctamente')
      process.exitCode = 1
    })
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  server.on('error', () => {
    console.error('Error en el servidor HTTP')
    process.exitCode = 1
    shutdown()
  })
  try {
    server.listen(port, '0.0.0.0')
  } catch (error) {
    shutdown()
    throw error
  }
}

if (import.meta.main) {
  main().catch(() => {
    console.error('No se pudo iniciar el servicio')
    process.exitCode = 1
  })
}
