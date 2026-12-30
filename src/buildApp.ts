import Fastify from 'fastify'
import multipart from '@fastify/multipart'
import rateLimit from '@fastify/rate-limit'
import type { Pool } from 'pg'
import { ZodError } from 'zod'
import { authRoutes } from './auth/routes.js'
import { postRoutes } from './posts/routes.js'
import { replyRoutes } from './replies/routes.js'
import { ApiError } from './errors.js'

export async function buildApp(pool: Pool, logger = false) {
  const app = Fastify({ logger, bodyLimit: 32 * 1024, requestTimeout: 60_000 })
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' })
  await app.register(multipart, {
    limits: { files: 5, fields: 1, parts: 6, fileSize: 5 * 1024 * 1024, fieldSize: 32 * 1024 },
  })
  app.addHook('onSend', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store')
  })
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiError) {
      return reply.code(error.statusCode).send({ code: error.code, message: error.message })
    }
    if (error instanceof ZodError) {
      const field = error.issues[0]?.path[0] ?? 'request'
      return reply
        .code(400)
        .send({ code: 'validation', message: `Check the ${String(field)} field.` })
    }
    if (
      error instanceof Error &&
      'statusCode' in error &&
      typeof error.statusCode === 'number' &&
      error.statusCode >= 400 &&
      error.statusCode < 500
    ) {
      const message =
        error.statusCode === 429
          ? 'Too many requests. Try again later.'
          : error.statusCode === 413
            ? 'Upload up to 5 photos, each under 5 MB.'
            : 'Invalid request.'
      return reply.code(error.statusCode).send({ code: 'request_error', message })
    }
    request.log.error({ err: error }, 'Request failed')
    return reply.code(500).send({ code: 'internal_error', message: 'Please try again later.' })
  })
  app.get('/health', async () => {
    await pool.query('SELECT 1')
    return { status: 'ok' }
  })
  await app.register((router) => authRoutes(router, pool), { prefix: '/v1/auth' })
  await app.register((router) => postRoutes(router, pool), { prefix: '/v1' })
  await app.register((router) => replyRoutes(router, pool), { prefix: '/v1' })
  return app
}
