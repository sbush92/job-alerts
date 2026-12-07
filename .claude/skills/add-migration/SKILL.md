---
name: add-migration
description: Change the database schema through a generated Drizzle migration and flag it for human review. Use when editing packages/db/src/schema.ts, adding or changing a table, column, index or constraint.
---

# add-migration

Purpose: make a schema change as one new generated migration that applies to an empty database, flagged for human review.

## Read first

- `AGENTS.md` at the repo root.
- `packages/db/AGENTS.md`: rules for schema, migrations and the test database.
- The approved spec that covers the change, and its data section.

## Checklist

1. Find the approved spec that covers this change. Check: its frontmatter says `status: approved` and it describes the table, column or constraint. If none does, stop (use the write-spec skill first).
2. Edit `packages/db/src/schema.ts`. Columns are snake_case through the casing config, so write camelCase keys. Use `timestamp` with time zone for times and `$onUpdate` for `updated_at`. Prefer additive changes. Check: `pnpm --filter @job-alerts/db typecheck` passes.
3. Run `pnpm db:generate`. Never hand-write the SQL and never use `drizzle-kit push`. Check: exactly one new `<NNNN>_<name>.sql` file and one new `packages/db/migrations/meta/<NNNN>_snapshot.json` appear in `packages/db/migrations`, and `packages/db/migrations/meta/_journal.json` gains exactly one entry appended at the end. Every existing `.sql` file and snapshot is unchanged, and no existing journal entry changed (`git diff packages/db/migrations` shows only the appended entry).
4. Read the generated SQL. Look for column or table drops, renames, type narrowing, `NOT NULL` without a default on a table that already has rows, and index builds that lock a big table. Check: each such statement is covered by an explicit plan in the spec. If one is not, stop.
5. If the migration is wrong, do not edit it by hand and do not edit any existing migration. Undo only what this run generated, all three parts together: delete the new `<NNNN>_<name>.sql`, delete its `packages/db/migrations/meta/<NNNN>_snapshot.json`, and remove its entry (the last one) from `packages/db/migrations/meta/_journal.json`. Removing only the `.sql` would leave the journal pointing at a missing file and make the next diff start from the wrong snapshot. Then fix the schema and run `pnpm db:generate` again. (`drizzle-kit drop` does the same but is interactive.) If it was already applied or committed, fix it with a new migration.
6. Run `pnpm test:int`. It needs local Postgres (`docker compose up -d --wait`) and migrates an empty `<db>_test` database. Check: it exits 0. Never point it at a shared or production database.
7. Run `pnpm db:generate` again. Check: it reports no changes and creates no new file.
8. If the spec's data section is out of date, update it to match the schema. Do not touch acceptance criteria.
9. Run `pnpm check`. Check: exit code 0.
10. Report the migration file for human review. A human adds the `migration-reviewed` label to the PR after reading the SQL; the `migration-review` check fails without it. Never add the label yourself (the `guard-merge` hook denies it). A later push that adds or changes a migration fails the check again until a human re-applies the label.

## Stop and report if

- No approved spec covers the change.
- The change is destructive (drop, rename, type narrowing) and the spec has no plan for it.
- The fix would need editing or deleting an applied migration. Do not do it. Propose a new migration instead.
- `pnpm test:int` cannot reach a local database, or `DATABASE_URL` is not local. Do not work around it.
- A second `pnpm db:generate` produces another file.

## Report

Reply in this format:

```markdown
## add-migration: <spec slug>

### Files changed

- <path>: <what changed>

### Commands run

- `<command>` → <result>

### Needs human review

- <migration file> (every migration needs human review), plus any destructive or locking step you saw.

### Stopped / reason

- <stop reason> (or "None")
```
