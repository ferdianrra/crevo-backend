import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import sharp from 'sharp'
import { buildApp } from '../src/buildApp.js'
import { createDatabase } from '../src/db/database.js'
import { migrate } from '../src/db/migrate.js'

const url = process.env.TEST_DATABASE_URL
if (!url || !new URL(url).pathname.endsWith('_test')) {
  throw new Error('Set TEST_DATABASE_URL to a dedicated database ending in _test')
}
const pool = createDatabase(url)
const app = await buildApp(pool)
const password = 'example-password'
const emails: string[] = []

before(async () => {
  await migrate(pool)
  await app.ready()
})

after(async () => {
  await pool.query('DELETE FROM users WHERE email = ANY($1::text[])', [emails])
  await app.close()
  await pool.end()
})

async function register() {
  const email = `${randomUUID()}@example.com`
  emails.push(email)
  const response = await app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { name: 'Alex', email, password },
  })
  assert.equal(response.statusCode, 201)
  const { token, user } = response.json()
  assert.deepEqual(Object.keys(user).sort(), ['email', 'id', 'name'])
  return { email, user, headers: { authorization: `Bearer ${token}` } }
}

test('registration, login and logout are scoped to the current session', async () => {
  const account = await register()
  const duplicate = await app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { name: 'Alex', email: account.email.toUpperCase(), password },
  })
  assert.equal(duplicate.statusCode, 409)
  const login = (value: string) =>
    app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: account.email, password: value },
    })
  assert.equal((await login('wrong password')).statusCode, 401)
  const second = await login(password)
  assert.equal(second.statusCode, 200)
  const logout = await app.inject({
    method: 'POST',
    url: '/v1/auth/logout',
    headers: account.headers,
  })
  assert.equal(logout.statusCode, 204)
  const me = (headers: Record<string, string>) => app.inject({ url: '/v1/auth/me', headers })
  assert.equal((await me(account.headers)).statusCode, 401)
  assert.deepEqual(
    (await me({ authorization: `Bearer ${second.json().token}` })).json(),
    account.user,
  )
})

function upload(
  headers: Record<string, string>,
  photos: Buffer[],
  requestId = randomUUID(),
  questions = ['How is it?'],
) {
  const boundary = randomUUID()
  const body = [
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="metadata"\r\n\r\n`),
    Buffer.from(
      JSON.stringify({
        requestId,
        caption: 'Prototype',
        tags: ['UI', 'ui'],
        questions,
      }),
    ),
    Buffer.from('\r\n'),
  ]
  for (const photo of photos) {
    body.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="photos"; filename="photo.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`,
      ),
      photo,
      Buffer.from('\r\n'),
    )
  }
  body.push(Buffer.from(`--${boundary}--\r\n`))
  return app.inject({
    method: 'POST',
    url: '/v1/posts',
    headers: {
      ...headers,
      'content-type': `multipart/form-data; boundary=${boundary}`,
    },
    payload: Buffer.concat(body),
  })
}

test('posts are atomic, retryable and visible across accounts', async () => {
  const author = await register()
  const reader = await register()
  const image = await sharp({ create: { width: 10, height: 10, channels: 3, background: 'red' } })
    .jpeg()
    .toBuffer()
  assert.equal((await upload({}, [image])).statusCode, 401)
  assert.equal((await upload(author.headers, [image, Buffer.from('invalid')])).statusCode, 400)
  assert.equal((await upload(author.headers, [])).statusCode, 400)
  const requestId = randomUUID()
  const images = Array<Buffer>(5).fill(image)
  assert.equal((await upload(author.headers, [...images, image])).statusCode, 413)
  const created = await upload(author.headers, images, requestId)
  assert.equal(created.statusCode, 201, created.body)
  const post = created.json()
  assert.equal(post.authorId, author.user.id)
  assert.equal(post.photoIds.length, 5)
  assert.deepEqual(post.tags, ['UI'])
  assert.deepEqual(post.questions, ['How is it?'])
  const repeated = await upload(author.headers, images, requestId)
  assert.equal(repeated.statusCode, 200)
  assert.equal(repeated.json().id, post.id)
  const feed = (headers: Record<string, string>, scope: string) =>
    app.inject({ url: '/v1/posts?scope=' + scope, headers })
  assert.deepEqual((await feed(author.headers, 'mine')).json().posts, [post])
  assert.ok(
    (await feed(reader.headers, 'all'))
      .json()
      .posts.some((item: { id: string }) => item.id === post.id),
  )
  const photoUrl = '/v1/photos/' + post.photoIds[0]
  assert.equal((await app.inject({ url: photoUrl })).statusCode, 401)
  const photo = await app.inject({ url: photoUrl, headers: reader.headers })
  assert.equal(photo.headers['content-type'], 'image/jpeg')
  const url = '/v1/posts/' + post.id
  assert.equal(
    (await app.inject({ method: 'DELETE', url, headers: reader.headers })).statusCode,
    404,
  )
  const bookmark = { url: url + '/bookmark', headers: reader.headers }
  assert.equal((await app.inject({ method: 'PUT', ...bookmark })).statusCode, 204)
  assert.deepEqual((await feed(reader.headers, 'bookmarks')).json().posts, [
    { ...post, bookmarked: true },
  ])
  assert.equal((await app.inject({ method: 'DELETE', ...bookmark })).statusCode, 204)
  assert.equal(
    (await app.inject({ method: 'DELETE', url, headers: author.headers })).statusCode,
    204,
  )
  assert.equal((await app.inject({ url: photoUrl, headers: reader.headers })).statusCode, 404)
})

test('replies belong to one question on one post and survive a fresh read', async () => {
  const author = await register()
  const reader = await register()
  const image = await sharp({ create: { width: 10, height: 10, channels: 3, background: 'blue' } })
    .jpeg()
    .toBuffer()
  const publish = async () => {
    const response = await upload(author.headers, [image], randomUUID(), ['Color?', 'Type?'])
    assert.equal(response.statusCode, 201)
    assert.deepEqual(response.json().replyCounts, [0, 0])
    return '/v1/posts/' + response.json().id
  }
  const post = await publish()
  const other = await publish()
  const first = post + '/questions/1/replies'
  const second = post + '/questions/2/replies'
  const list = async (url: string) => app.inject({ url, headers: author.headers })
  const send = (url: string, body: string, requestId = randomUUID()) =>
    app.inject({ method: 'POST', url, headers: reader.headers, payload: { body, requestId } })

  assert.equal((await app.inject({ url: first })).statusCode, 401)
  assert.equal((await app.inject({ method: 'POST', url: first, payload: {} })).statusCode, 401)
  assert.equal((await send(first, '   ')).statusCode, 400)
  assert.equal((await send(first, 'a'.repeat(2001))).statusCode, 400)
  assert.equal((await send(post + '/questions/0/replies', 'Invalid')).statusCode, 400)
  assert.equal((await send(post + '/questions/3/replies', 'Invalid')).statusCode, 404)
  assert.equal((await list(post + '/questions/3/replies')).statusCode, 404)

  const key = randomUUID()
  const created = await send(second, '  Larger text  ', key)
  assert.equal(created.statusCode, 201, created.body)
  const { reply, total } = created.json()
  assert.equal(total, 1)
  assert.equal(reply.authorId, reader.user.id)
  assert.equal(reply.authorName, reader.user.name)
  assert.equal(reply.body, 'Larger text')
  assert.ok(!('email' in reply))
  const retry = await send(second, 'Larger text', key)
  assert.equal(retry.statusCode, 200)
  assert.deepEqual(retry.json(), created.json())
  assert.equal((await send(first, 'Larger text', key)).statusCode, 409)
  assert.equal((await send(second, 'Changed', key)).statusCode, 409)
  assert.deepEqual((await list(second)).json(), { replies: [reply], total: 1, nextCursor: null })
  assert.equal((await list(first)).json().total, 0)
  assert.equal((await list(other + '/questions/2/replies')).json().total, 0)
  assert.deepEqual((await list(post)).json().replyCounts, [0, 1])
  assert.equal((await send(first, 'Nice colors')).statusCode, 201)
  assert.deepEqual((await list(post)).json().replyCounts, [1, 1])

  await pool.query(
    `INSERT INTO replies (post_id, question_number, author_id, request_id, body)
     SELECT $1, 2, $2, gen_random_uuid(), 'Reply ' || n FROM generate_series(1, 20) n`,
    [post.split('/').at(-1), reader.user.id],
  )
  const page = (await list(second)).json()
  assert.equal(page.replies.length, 20)
  const more = (await list(second + '?cursor=' + page.nextCursor)).json()
  assert.equal(more.total, 21)
  assert.equal(more.nextCursor, null)
  assert.equal(more.replies.length, 1)
  assert.ok(!page.replies.some((item: { id: string }) => item.id === more.replies[0].id))
  assert.equal(
    (await app.inject({ method: 'DELETE', url: post, headers: author.headers })).statusCode,
    204,
  )
  assert.equal((await list(second)).statusCode, 404)
  assert.equal((await pool.query('SELECT id FROM replies WHERE id = $1', [reply.id])).rowCount, 0)
})
