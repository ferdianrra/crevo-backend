import { hash, verify, argon2id } from 'argon2'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { transaction } from '../db/database.js'
import { ApiError } from '../errors.js'
import { authenticate, createSession, type User } from './sessions.js'

const credentials = z.strictObject({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  password: z.string().min(1).max(128),
})
const registration = credentials.extend({
  name: z.string().trim().min(1).max(80),
  password: z.string().min(8).max(128).regex(/\S/),
})
const options = { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const
const rateLimit = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }

export async function authRoutes(app: FastifyInstance, pool: Pool) {
  const dummyHash = await hash('unused', options)

  app.post('/register', rateLimit, async (request, reply) => {
    const { name, email, password } = registration.parse(request.body)
    const passwordHash = await hash(password, options)
    const session = await transaction(pool, async (client) => {
      const { rows } = await client.query<User>(
        `INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3)
         ON CONFLICT (email) DO NOTHING RETURNING id, email, name`,
        [email, name, passwordHash],
      )
      if (!rows[0]) throw new ApiError(409, 'duplicate_email', 'This email is already registered.')
      return createSession(client, rows[0])
    })
    return reply.code(201).send(session)
  })

  app.post('/login', rateLimit, async (request) => {
    const { email, password } = credentials.parse(request.body)
    const { rows } = await pool.query<User & { password_hash: string }>(
      'SELECT id, email, name, password_hash FROM users WHERE email = $1',
      [email],
    )
    const account = rows[0]
    const valid = await verify(account?.password_hash ?? dummyHash, password)
    if (!account || !valid) {
      throw new ApiError(401, 'invalid_login', 'Check your email and password.')
    }
    const user = { id: account.id, email: account.email, name: account.name }
    return transaction(pool, (client) => createSession(client, user))
  })

  app.get('/me', { onRequest: authenticate(pool) }, async (request) => request.user)
  app.post('/logout', { onRequest: authenticate(pool) }, async (request, reply) => {
    await pool.query('DELETE FROM sessions WHERE token_hash = $1', [request.tokenHash])
    return reply.code(204).send()
  })
}
