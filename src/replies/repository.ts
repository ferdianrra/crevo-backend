//
//  repository.ts
//  DesignApp
//
//  Created by Ferdiansyah Annora on 22/04/26.
//

import type { Pool, PoolClient } from 'pg'
import type { User } from '../auth/sessions.js'
import { transaction } from '../db/database.js'
import { ApiError } from '../errors.js'

interface Reply {
  id: string
  authorId: string
  authorName: string
  body: string
  createdAt: Date
}

const pageSize = 20

async function threadCount(db: Pool | PoolClient, postId: string, number: number) {
  const { rows } = await db.query<{ total: number }>(
    `SELECT (SELECT count(*)::int FROM replies WHERE post_id = p.id AND question_number = $2) AS total
     FROM posts p WHERE p.id = $1 AND p.questions[$2] IS NOT NULL`,
    [postId, number],
  )
  if (!rows[0]) throw new ApiError(404, 'question_not_found', 'Question not found.')
  return rows[0].total
}

export async function listReplies(pool: Pool, postId: string, number: number, cursor?: string) {
  const total = await threadCount(pool, postId, number)
  const { rows } = await pool.query<Reply>(
    `SELECT r.id, r.author_id AS "authorId", u.name AS "authorName", r.body, r.created_at AS "createdAt"
     FROM replies r JOIN users u ON u.id = r.author_id
     WHERE r.post_id = $1 AND r.question_number = $2
       AND ($3::uuid IS NULL OR (r.created_at, r.id) <
         (SELECT created_at, id FROM replies WHERE id = $3 AND post_id = $1 AND question_number = $2))
     ORDER BY r.created_at DESC, r.id DESC LIMIT $4`,
    [postId, number, cursor, pageSize + 1],
  )
  const replies = rows.slice(0, pageSize)
  return { replies, total, nextCursor: rows.length > pageSize ? replies.at(-1)!.id : null }
}

export async function createReply(
  pool: Pool,
  postId: string,
  number: number,
  author: User,
  input: { requestId: string; body: string },
) {
  return transaction(pool, async (client) => {
    // Only insert for a question that belongs to this post.
    const inserted = await client.query(
      `INSERT INTO replies (post_id, question_number, author_id, request_id, body)
       SELECT id, $2::int, $3, $4, $5 FROM posts WHERE id = $1 AND questions[$2] IS NOT NULL
       ON CONFLICT (author_id, request_id) DO NOTHING`,
      [postId, number, author.id, input.requestId, input.body],
    )
    const total = await threadCount(client, postId, number)
    const { rows } = await client.query<Pick<Reply, 'id' | 'body' | 'createdAt'>>(
      `SELECT id, body, created_at AS "createdAt" FROM replies
       WHERE author_id = $1 AND request_id = $2 AND post_id = $3 AND question_number = $4`,
      [author.id, input.requestId, postId, number],
    )
    const saved = rows[0]
    if (!saved || saved.body !== input.body) {
      throw new ApiError(409, 'conflict', 'This request was already used for another reply.')
    }
    const reply = { ...saved, authorId: author.id, authorName: author.name }
    return { created: inserted.rowCount === 1, reply, total }
  })
}
