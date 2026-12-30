//
//  routes.ts
//  DesignApp
//
//  Created by Ferdiansyah Annora on 22/04/26.
//

import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { authenticate } from '../auth/sessions.js'
import { createReply, listReplies } from './repository.js'

const path = '/posts/:id/questions/:number/replies'
const params = z.object({ id: z.uuid(), number: z.coerce.number().int().min(1).max(10) })
const query = z.strictObject({ cursor: z.uuid().optional() })
const draft = z.strictObject({
  requestId: z.uuid(),
  body: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .refine((body) => !body.includes('\0')),
})

export async function replyRoutes(app: FastifyInstance, pool: Pool) {
  app.addHook('onRequest', authenticate(pool))

  app.get(path, async (request) => {
    const { id, number } = params.parse(request.params)
    const { cursor } = query.parse(request.query)
    return listReplies(pool, id, number, cursor)
  })

  app.post(
    path,
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, response) => {
      const { id, number } = params.parse(request.params)
      const input = draft.parse(request.body)
      const { created, reply, total } = await createReply(pool, id, number, request.user, input)
      return response.code(created ? 201 : 200).send({ reply, total })
    },
  )
}
