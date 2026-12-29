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
