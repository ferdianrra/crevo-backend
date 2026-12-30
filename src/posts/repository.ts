import type { Pool, PoolClient } from 'pg'
import { transaction } from '../db/database.js'
import { ApiError } from '../errors.js'
import type { readPost } from './upload.js'

type NewPost = Awaited<ReturnType<typeof readPost>>
type Database = Pool | PoolClient

interface Post {
  id: string
  authorId: string
  authorName: string
  createdAt: Date
  caption: string
  tags: string[]
  questions: string[]
  replyCounts: number[]
  photoIds: string[]
  bookmarked: boolean
}

const selectPost = `
  SELECT p.id, p.author_id AS "authorId", u.name AS "authorName", p.created_at AS "createdAt",
         p.caption, p.tags, p.questions,
         ARRAY(SELECT (SELECT count(*)::int FROM replies r
                       WHERE r.post_id = p.id AND r.question_number = n)
               FROM generate_subscripts(p.questions, 1) AS n ORDER BY n) AS "replyCounts",
         ARRAY(SELECT id FROM photos WHERE post_id = p.id ORDER BY position) AS "photoIds",
         EXISTS(SELECT 1 FROM bookmarks WHERE user_id = $1 AND post_id = p.id) AS bookmarked
  FROM posts p JOIN users u ON u.id = p.author_id
`

export async function getPost(db: Database, userId: string, postId: string) {
  const { rows } = await db.query<Post>(selectPost + 'WHERE p.id = $2', [userId, postId])
  if (!rows[0]) throw new ApiError(404, 'post_not_found', 'Post not found.')
  return rows[0]
}

export async function listPosts(pool: Pool, userId: string, scope: string, cursor?: string) {
  const { rows } = await pool.query<Post>(
    selectPost +
      `
      WHERE ($2 = 'all' OR ($2 = 'mine' AND p.author_id = $1)
             OR ($2 = 'bookmarks' AND EXISTS (
               SELECT 1 FROM bookmarks WHERE user_id = $1 AND post_id = p.id
             )))
        AND ($3::uuid IS NULL OR (p.created_at, p.id) <
          (SELECT created_at, id FROM posts WHERE id = $3))
      ORDER BY p.created_at DESC, p.id DESC LIMIT 21`,
    [userId, scope, cursor],
  )
  const posts = rows.slice(0, 20)
  return { posts, nextCursor: rows.length > 20 ? posts.at(-1)!.id : null }
}

export async function createPost(pool: Pool, authorId: string, post: NewPost) {
  return transaction(pool, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO posts (author_id, request_id, caption, tags, questions)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (author_id, request_id) DO NOTHING RETURNING id`,
      [authorId, post.requestId, post.caption, post.tags, post.questions],
    )
    if (!rows[0]) {
      const existing = await client.query<{ id: string }>(
        'SELECT id FROM posts WHERE author_id = $1 AND request_id = $2',
        [authorId, post.requestId],
      )
      if (!existing.rows[0]) throw new ApiError(409, 'conflict', 'Please try again.')
      return { created: false, post: await getPost(client, authorId, existing.rows[0].id) }
    }
    const id = rows[0].id
    for (const [position, jpeg] of post.photos.entries()) {
      await client.query('INSERT INTO photos (post_id, position, jpeg) VALUES ($1, $2, $3)', [
        id,
        position,
        jpeg,
      ])
    }
    return { created: true, post: await getPost(client, authorId, id) }
  })
}
