import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { authenticate } from '../auth/sessions.js'
import { ApiError } from '../errors.js'
import { createPost, getPost, listPosts } from './repository.js'
import { readPost } from './upload.js'

const params = z.object({ id: z.uuid() })
const feedQuery = z.strictObject({
  scope: z.enum(['all', 'mine', 'bookmarks']).default('all'),
  cursor: z.uuid().optional(),
})

export async function postRoutes(app: FastifyInstance, pool: Pool) {
  app.addHook('onRequest', authenticate(pool))

  app.get('/posts', async (request) => {
    const { scope, cursor } = feedQuery.parse(request.query)
    return listPosts(pool, request.user.id, scope, cursor)
  })

  app.post(
    '/posts',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const input = await readPost(request)
      const { created, post } = await createPost(pool, request.user.id, input)
      return reply.code(created ? 201 : 200).send(post)
    },
  )

  app.get('/posts/:id', async (request) => {
    const { id } = params.parse(request.params)
    return getPost(pool, request.user.id, id)
  })

  app.delete('/posts/:id', async (request, reply) => {
    const { id } = params.parse(request.params)
    const result = await pool.query('DELETE FROM posts WHERE id = $1 AND author_id = $2', [
      id,
      request.user.id,
    ])
    if (!result.rowCount) throw new ApiError(404, 'post_not_found', 'Post not found.')
    return reply.code(204).send()
  })

  app.get('/photos/:id', async (request, reply) => {
    const { id } = params.parse(request.params)
    const { rows } = await pool.query<{ jpeg: Buffer }>('SELECT jpeg FROM photos WHERE id = $1', [
      id,
    ])
    if (!rows[0]) throw new ApiError(404, 'photo_not_found', 'Photo not found.')
    return reply.type('image/jpeg').send(rows[0].jpeg)
  })

  app.put('/posts/:id/bookmark', async (request, reply) => {
    const { id } = params.parse(request.params)
    await getPost(pool, request.user.id, id)
    await pool.query(
      'INSERT INTO bookmarks (user_id, post_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [request.user.id, id],
    )
    return reply.code(204).send()
  })

  app.delete('/posts/:id/bookmark', async (request, reply) => {
    const { id } = params.parse(request.params)
    await pool.query('DELETE FROM bookmarks WHERE user_id = $1 AND post_id = $2', [
      request.user.id,
      id,
    ])
    return reply.code(204).send()
  })
}
