// area: operacion
import { createPool, migrate } from '../src/store/index.ts'

async function main(): Promise<void> {
  const pool = createPool(process.env.MIGRATION_DATABASE_URL ?? '')
  try {
    await migrate(pool)
  } finally {
    await pool.end()
  }
}

if (import.meta.main) {
  main().catch(() => {
    process.stderr.write('No se pudo migrar la base de MisioNero.\n')
    process.exitCode = 1
  })
}
