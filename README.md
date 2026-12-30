# Crevo Backend

API for the Crevo iOS app. Built with Node.js 22.13+, TypeScript, Fastify, and PostgreSQL 17.

## Local setup

Start PostgreSQL and run these commands from the `backend` directory on first setup.

```sh
createdb crevo_dev
createdb crevo_test
cp .env.example .env
npm ci
npm run migrate
```

Run `npm run dev` and check [localhost:3000/health](http://127.0.0.1:3000/health). Run `npm test` to test against `crevo_test`.

## Question replies

Run `npm run migrate` after pulling new migrations. Both endpoints require a bearer token.

- `GET /v1/posts/:id/questions/:number/replies` returns `replies`, `total` and `nextCursor`, newest first. Use `?cursor=...` for older replies.
- `POST /v1/posts/:id/questions/:number/replies` accepts `{"requestId":"<uuid>","body":"More contrast would help."}` and returns `reply` and `total`. Reuse the UUID when retrying the same reply.

Question numbers start at 1. The feed's `replyCounts` follows the order of `questions`. Published questions keep their original order.
