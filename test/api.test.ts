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

function upload(headers: Record<string, string>, photos: Buffer[], requestId = randomUUID()) {
  const boundary = randomUUID()
  const body = [
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="metadata"\r\n\r\n`),
    Buffer.from(
      JSON.stringify({
        requestId,
        caption: 'Prototype',
        tags: ['UI', 'ui'],
        questions: ['How is it?'],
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
