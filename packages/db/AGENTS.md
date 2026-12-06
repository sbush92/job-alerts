# packages/db — AGENTS.md

Drizzle schema, SQL migrations, and the typed Postgres client used by the API and worker.

Package: `@job-alerts/db`. Root rules in `/AGENTS.md` still apply.

## Commands

```bash
docker compose up -d                       # local Postgres
pnpm --filter @job-alerts/db generate      # create a migration from schema changes
pnpm --filter @job-alerts/db migrate       # apply migrations to the LOCAL database
pnpm --filter @job-alerts/db test
```

## Rules

- Every schema change gets a **new generated migration**. Commit the schema and the migration together.
- **Never edit or delete an existing migration.** Fix mistakes with a new migration.
- Migrations need **human review**. Flag every migration in your report and PR.
- Run migrations against the local or test database only. Never against shared or production databases.
- Prefer additive changes. Destructive changes (drops, type narrowing) need an explicit plan in the spec.
- Enforce posting uniqueness with a DB constraint on (watch, posting key), not only in app code.

## Done also means

- The migration applies cleanly to an empty database and to one at the previous migration.
