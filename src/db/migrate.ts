import { readdir, readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import type { Pool } from 'pg'
import { createDatabase, transaction } from './database.js'

export async function migrate(pool: Pool) {
  const directory = new URL('../../migrations/', import.meta.url)
  const files = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()

  await transaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(67266101)')
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)')
    for (const file of files) {
      const result = await client.query(
        'INSERT INTO schema_migrations (name) VALUES ($1) ON CONFLICT DO NOTHING',
        [file],
      )
      if (result.rowCount) {
        await client.query(await readFile(new URL(file, directory), 'utf8'))
      }
    }
  })
}

if (import.meta.url === pathToFileURL(process.argv[1]!).href) {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL is required')
  const pool = createDatabase(url)
  try {
    await migrate(pool)
    console.log('Database is up to date')
  } finally {
    await pool.end()
  }
}
