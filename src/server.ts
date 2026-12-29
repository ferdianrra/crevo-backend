import { buildApp } from './buildApp.js'
import { createDatabase } from './db/database.js'

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required')
const pool = createDatabase(url)
const app = await buildApp(pool, true)
app.addHook('onClose', async () => pool.end())

try {
  if (process.env.VERCEL === '1') {
    await app.ready()
  } else {
    await pool.query('SELECT 1 FROM users LIMIT 1')
    await app.listen({
      host: process.env.HOST ?? '127.0.0.1',
      port: Number(process.env.PORT ?? 3000),
    })

    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.once(signal, () => void app.close())
    }
  }
} catch (error) {
  app.log.error(error)
  await app.close()
  process.exitCode = 1
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close())
}

export default app.server
