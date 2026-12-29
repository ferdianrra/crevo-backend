import { createHash, randomBytes } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { unauthorized } from '../errors.js'

export interface User {
  id: string
  name: string
  email: string
}

declare module 'fastify' {
  interface FastifyRequest {
    user: User
    tokenHash: Buffer
  }
}

export async function createSession(client: PoolClient, user: User) {
  const token = randomBytes(32).toString('base64url')
  const hash = createHash('sha256').update(token).digest()
  await client.query('DELETE FROM sessions WHERE expires_at <= now()')
  const result = await client.query<{ expires_at: Date }>(
    `INSERT INTO sessions (user_id, token_hash, expires_at)
     VALUES ($1, $2, now() + interval '30 days') RETURNING expires_at`,
    [user.id, hash],
  )
  console.dir(result, { depth: null })
console.log(result.rows)
console.log(result.rows[0])
  return { user, token, expiresAt: result.rows[0]!.expires_at }
}

export function authenticate(pool: Pool) {
  return async (request: FastifyRequest) => {
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization ?? '')
    if (!match) throw unauthorized()
    const hash = createHash('sha256').update(match[1]!).digest()
    const { rows } = await pool.query<User>(
      `SELECT u.id, u.email, u.name FROM users u
       JOIN sessions s ON s.user_id = u.id
       WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [hash],
    )
    if (!rows[0]) throw unauthorized()
    request.user = rows[0]
    request.tokenHash = hash
  }
}
