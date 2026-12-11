# packages/db — AGENTS.md

Drizzle schema, SQL migrations, and the typed Postgres client used by the API and worker.

Package: `@job-alerts/db`. Root rules in `/AGENTS.md` still apply.

## Commands

```bash
docker compose up -d --wait                # local Postgres (host port 5433; POSTGRES_PORT overrides)
pnpm db:generate                           # create a migration from schema changes (no database needed)
pnpm db:migrate                            # apply migrations to DATABASE_URL (the LOCAL database)
pnpm db:readonly-role                      # create/update the SELECT-only role job_alerts_readonly on DATABASE_URL (local only)
pnpm --filter @job-alerts/db test
pnpm test:int                              # integration tests on a separate <dev database>_test database
```

## Map

- `src/schema.ts`: Drizzle tables (`user`, `watch` with health columns, `posting`, `alert` outbox), snake_case columns. `migrations/`: generated SQL.
- `src/client.ts`: `createDb(url)` returns `{ db, close }`. `DbExecutor` is the client or a transaction on it. `index.ts` re-exports the query operators `and`, `eq`, `inArray`, `sql`, so apps don't depend on `drizzle-orm` directly. `src/migrate.ts`: `runMigrations({ databaseUrl })`.
- `src/bin/migrate.ts`: the `pnpm db:migrate` CLI. Only `src/bin/` may read `process.env` in a package.
- `src/admin.ts`: `prepareTestDatabase` (refuses a non-local `DATABASE_URL` with `assertLocalDatabaseUrl`, then drops, recreates and migrates `<db>_test`) and `recreateDatabase`. Used by the integration-test global setup only; never call them against a shared or remote server.
- `src/readonly-role.ts`: `ensureReadonlyRole({ databaseUrl })` creates or updates the SELECT-only role for the Postgres MCP server (local URLs only, idempotent). CLI: `src/bin/readonly-role.ts`. Roles are cluster-wide, grants are per database; it is not a migration.
- Integration tests use `<dev database>_test`, recreated and migrated at the start of each `pnpm test:int` run. Read its URL with `inject('databaseUrl')`.

## Rules

- Never use `drizzle-kit push`. Always generate a migration.
- `updated_at` is kept current by Drizzle `$onUpdate`, not a trigger. Raw SQL updates must set it.
- Every schema change gets a **new generated migration**. Commit the schema and the migration together.
- **Never edit or delete an existing migration.** Fix mistakes with a new migration.
- Migrations need **human review**. Flag every migration in your report and PR.
- Run migrations against the local or test database only. Never against shared or production databases.
- Prefer additive changes. Destructive changes (drops, type narrowing) need an explicit plan in the spec.
- Enforce posting uniqueness with a DB constraint on (watch, posting key), not only in app code.

## Done also means

- The migration applies cleanly to an empty database and to one at the previous migration.
