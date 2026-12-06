---
status: implemented
phase: Foundations
packages: [shared, db, worker]
---

# Monorepo bootstrap

## Problem

No application package exists yet, so no feature spec can be built. `watch-check` needs a shared package for its job payload, a database with migrations, and a worker process that runs BullMQ jobs. All of it has to run locally with one command and be testable offline. See the plan's Foundations phase: "Monorepo, AGENTS.md, CI, local Docker setup, database schema".

## Scope

**In:**

- `packages/shared`: Zod 4. Holds the `watch-check` job name and payload schema.
- `packages/db`: Drizzle schema, generated SQL migrations and a DB client factory. The first migration creates the `user` and `watch` tables (below).
- `apps/worker`: the worker runtime. It validates env, logs with Pino, connects to Redis, registers job processors from a map, and shuts down gracefully. It ships with no product processor; `watch-check` adds the first one.
- `docker-compose.yml`: Postgres 18 and Redis 8 for local development, with health checks.
- `.env.example` with local, non-secret defaults. Apps read env; packages never do.
- Commands: `pnpm db:generate`, `pnpm db:migrate`, `pnpm dev`, and a working `pnpm test:int` against Docker.
- An integration-test database: created and migrated at the start of each `pnpm test:int` run, separate from the dev database.
- ESLint rules that enforce the `AGENTS.md` dependency rules.

**Out (and where it goes instead):**

- `apps/api` and `apps/web` skeletons: `auth-magic-link`, their first real feature. A skeleton built with no feature tends to be wrong and gets rewritten.
- Repeatable jobs and scheduling (one check per watch): `watch-management`, which knows when watches are created, paused and deleted.
- `posting`, `alert` and watch health columns: `watch-check`, in its own migration.
- Auth tables (sessions, verification tokens): `auth-magic-link`, which extends `user`.
- Integration tests in CI: after the CI checkout problem is fixed (CI can't check out this SHA-256 repository yet).
- Sentry and deploy configuration: later phases.

## Behaviour

### Schema (first migration)

| Table   | Columns                                                                                                                                                                                                                                                                    |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `user`  | `id` uuid PK default `uuidv7()`, `email` text not null, unique on `lower(email)`, `created_at` timestamptz default `now()`                                                                                                                                                 |
| `watch` | `id` uuid PK default `uuidv7()`, `user_id` uuid FK → `user` ON DELETE CASCADE, `url` text not null, `include_keywords` text[] not null default `{}`, `exclude_keywords` text[] not null default `{}`, `paused_at` timestamptz null, `created_at`, `updated_at` timestamptz |

- Every timestamp is `timestamptz`, stored in UTC. `created_at` and `updated_at` are `not null default now()`; the app keeps `updated_at` current (Drizzle `$onUpdate`), not a trigger (Decision 5).
- `watch.user_id` has an index: Postgres doesn't index foreign keys, and both "list my watches" and the cascade delete scan it (Decision 6).
- `uuidv7()` is built into Postgres 18. IDs are time-ordered, which keeps indexes compact and is safe to show in URLs.
- Deleting a watch is a hard delete that cascades to its child rows. A job for a deleted watch finds no row and stops (watch-check AC-17).
- Keywords are text arrays on the watch: the MVP never queries by keyword. A keyword table can come later if needed.

### Migrations

- Edit `packages/db/src/schema.ts`, then run `pnpm db:generate`. It writes a new SQL file to `packages/db/migrations/` with `drizzle-kit generate` and needs no database. Commit the SQL. Never hand-edit a generated migration that may have been applied, and never use `drizzle-kit push`.
- `pnpm db:migrate` applies pending migrations to `DATABASE_URL`.
- Every migration is flagged for human review in the PR.

### Worker runtime

`apps/worker/src/main.ts`:

1. Parse env with a Zod schema (`DATABASE_URL`, `REDIS_URL`, `LOG_LEVEL`). If a variable is missing or invalid, exit 1 with a message that names the variable but never prints its value.
2. Create the Pino logger, the DB client and the Redis connection.
3. Start one BullMQ `Worker` per entry in the processor registry (`queue name → processor`). Each queue name and payload schema comes from `packages/shared`.
4. On `SIGTERM` or `SIGINT`: stop taking new jobs, wait for active jobs (up to 10 seconds), close Redis and Postgres, then exit 0.

Each processor receives its parsed payload and its dependencies (db, logger, clock). It never reads env or global state, so unit tests can call it directly.

### Dependency rules (ESLint)

- `apps/*` may not import another app.
- `packages/*` may not import `apps/*`.
- `packages/shared` may not import `node:*` modules, `process`, or other workspace packages.
- Only `apps/*`, and command-line entry points under `packages/*/src/bin/`, may read `process.env` (Decision 4).
- `packages/test-utils` and `packages/harness` may only be imported from test files.

## Acceptance criteria

Test files are named per criterion. Integration (`*.int.test.ts`) criteria run with `pnpm test:int` against `docker compose`.

- **AC-1:** Given a clean checkout with Docker running, when `docker compose up -d --wait` runs, then Postgres and Redis report healthy. _(procedure)_
- **AC-2:** Given an empty database, when `pnpm db:migrate` runs, then every migration applies, and a second run applies nothing and exits 0. _(`packages/db/src/migrate.int.test.ts`)_
- **AC-3:** Given the schema and the committed migrations, when `pnpm db:generate` runs, then it reports no changes (schema and migrations are in sync). _(procedure, recorded in the PR)_
- **AC-4:** Given the migrated database, when two users are inserted with emails differing only in case, then the second insert fails on the unique constraint. When a user is deleted, their watches are deleted too. An index on `watch.user_id` exists, and `created_at` and `updated_at` are not null. _(`packages/db/src/schema.int.test.ts`)_
- **AC-5:** Given the `watch-check` payload schema in `packages/shared`, when it parses `{ watchId: <uuid> }`, then it succeeds. A missing or non-UUID `watchId`, or an extra key, is rejected. _(`packages/shared/src/queue.test.ts`)_
- **AC-6:** Given a missing or invalid `DATABASE_URL` or `REDIS_URL`, when the worker's env parser runs, then it throws an error naming the variable, and the message contains no part of any value. _(`apps/worker/src/env.test.ts`)_
- **AC-7:** Given a worker started with a test processor registered on a test queue, when a job is added to that queue, then the processor receives the parsed payload and the job completes. A payload that fails its schema makes the job fail without calling the processor. _(`apps/worker/src/runtime.int.test.ts`)_
- **AC-8:** Given a worker processing a job that takes 1 second, when it receives `SIGTERM`, then the job completes, no new job starts, and shutdown resolves within 10 seconds. _(`apps/worker/src/runtime.int.test.ts`)_
- **AC-9:** Given a file in `apps/worker` that imports from `apps/api`, a file in `packages/shared` that imports `node:fs`, or a file in `packages/db` that reads `process.env`, when `pnpm lint` runs, then each is reported. _(`packages/harness/src/dependency-rules.test.ts`, using ESLint's Node API on in-memory sources)_
- **AC-10:** Given `pnpm test:int`, when it runs, then it uses a separate test database, created and migrated for the run, and never the dev database named in `.env`. If `DATABASE_URL` points to a host other than `localhost`, `127.0.0.1` or `::1`, or its query overrides the host (`?host=`, `?hostaddr=`), it refuses to run before connecting. _(`packages/db/src/migrate.int.test.ts`)_
- **AC-11:** Given the new packages, when `pnpm check` runs without Docker, then it exits 0 in under 60 seconds. No unit test needs Postgres or Redis. _(procedure)_
- **AC-12:** Given `docker compose` running and `.env` copied from `.env.example`, when `pnpm dev` runs, then the worker starts, logs that it is ready with its registered queues, and restarts when a source file changes. _(procedure)_

## Decisions

Resolved with the product owner on 2026-12-06.

1. **Postgres driver:** `pg` (node-postgres). It is Drizzle's most documented driver and works with every host the plan names.
2. **Postgres 18**, for built-in `uuidv7()`.
3. **`user` and `watch` tables are created here**, minimal, because `watch-check` needs an owner email, keywords and a paused flag to be testable, and the plan puts "database schema" in Foundations. `auth-magic-link` and `watch-management` extend them with additive migrations.

Resolved with the product owner on 2026-12-06, from the implementation plan:

4. **`pnpm db:migrate` lives in `packages/db/src/bin/migrate.ts`.** Command-line entry points under `packages/*/src/bin/` may read `process.env`; library code in packages still can't. Migrations stay next to the schema instead of depending on the worker.
5. **Timestamps are `not null default now()`**, and the app maintains `updated_at`. That is simpler to read and test than a trigger; raw SQL updates must set it themselves.
6. **Index `watch.user_id`** in the first migration. It costs one line now and saves a migration later.

## Dependencies

- `fast-feedback` and `test-pyramid`: unchanged commands; `pnpm test:int` gains real tests.
- `watch-check`: adds the first processor, the `posting` and `alert` tables, and the watch health columns.
- `auth-magic-link`: extends `user` and adds `apps/api` and `apps/web`.
- `watch-management`: adds scheduling and the watch CRUD API.
