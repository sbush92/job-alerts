---
status: implemented
phase: Foundations
packages: [harness]
---

# Skills

## Problem

Some tasks recur all through the project: writing a spec, changing the database schema, and adding or fixing an extractor for a career page. Each has steps that are easy to skip, such as `status: draft`, human review of migrations, or a fixture before the parser fix. See the plan's AI-led development harness, "Skills" row: repeatable procedures in `.claude/skills`, namely `add-extractor`, `add-migration` and `write-spec`. They turn recurring work into one reliable step.

## Scope

**In:**

- Three Claude Code skills, each a `.claude/skills/<name>/SKILL.md` with a checklist procedure, its stop conditions and a fixed report format:
  - `write-spec`: a new feature spec from `_template.md`, ending as a `draft` for human review.
  - `add-migration`: a schema change through a generated Drizzle migration, flagged for human review.
  - `add-extractor`: a new or fixed career-page extractor, fixture first, then a failing test, then the code.
- Harness tests in `packages/harness` that check the skill definitions in `pnpm check`, including that every `pnpm` command a skill names exists.
- A line in `AGENTS.md` and in the `test-writer` and `implementer` subagents pointing to the skills.

**Out (and where it goes instead):**

- The extractor code and its interfaces: `posting-extraction`. Until that spec is implemented, `add-extractor` stops at its first step and says so.
- A fixture capture script: `page-fetching`.
- Hooks that enforce the skills' rules (for example, blocking edits to applied migrations): the "Hooks" step.
- More skills: added when a task has recurred at least twice. The learning-loop retro decides.

## Behaviour

| Skill           | Use when                                         | Procedure (short)                                                                                                                                                                                                                                                                       | Stops when                                                                                                                                                 |
| --------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `write-spec`    | A feature needs a spec, or the user asks for one | Read the plan row and the specs it depends on → copy `_template.md` → write scope In and Out with where each Out item goes → numbered Given/When/Then criteria with an observable value and a test file → open questions, each with a default → add an index row → `status: draft`      | A spec already exists for this feature (it edits that one instead), or the plan doesn't support the feature (it asks first)                                |
| `add-migration` | Any change to `packages/db/src/schema.ts`        | Check that an approved spec covers the change → edit the schema → `pnpm db:generate` → read the SQL for destructive or locking steps → `pnpm test:int` (migrates an empty database) → check that a second `pnpm db:generate` reports no changes → report the migration for human review | The change is destructive (dropping or renaming a column, or narrowing a type) and the spec has no plan for it, or an applied migration would need editing |
| `add-extractor` | A new career-page layout, or a broken extractor  | Check that the extraction code exists → check the site's terms and `robots.txt` → add or refresh the fixture → a failing `loadFixture` test → pick the cheapest strategy (JSON feed, then schema.org, then CSS selectors) → implement → every fixture still passes → `pnpm check`       | The extraction code doesn't exist yet, the site's terms or `robots.txt` forbid it, or the fix would need a live request in a test                          |

Each skill ends with a short report: files changed, commands run with results, anything that needs human review, and any stop reason.

## Acceptance criteria

Test file: `packages/harness/src/skills.test.ts` unless stated. AC-7 and AC-8 test skill behaviour, so they are checked by the procedure below; record the results in the PR.

- **AC-1:** Given `.claude/skills/`, when the harness test runs, then exactly `add-extractor`, `add-migration` and `write-spec` exist, each as `<name>/SKILL.md` with `name` (matching the directory) and `description` in flat frontmatter, and a non-empty body.
- **AC-2:** Given each skill's `description`, when the harness test runs, then it says when to use the skill (it contains "Use when" or "Use for") and is at most 1024 characters.
- **AC-3:** Given each skill body, when the harness test runs, then every `pnpm <script>` and `pnpm --filter @job-alerts/<pkg> <script>` it mentions exists in the root or package `package.json`, and every repo path it names in backticks exists, unless it contains a placeholder such as `<name>` or `<slug>`.
- **AC-4:** Given the `add-migration` body, when the harness test runs, then it requires `pnpm db:generate`, forbids `drizzle-kit push` and editing an existing migration, requires `pnpm test:int`, and requires flagging the migration for human review.
- **AC-5:** Given the `write-spec` body, when the harness test runs, then it requires `_template.md`, `status: draft`, numbered Given/When/Then criteria that are never renumbered, an index row in `docs/specs/README.md`, and a stop before any implementation.
- **AC-6:** Given the `add-extractor` body, when the harness test runs, then it requires checking the site's terms and `robots.txt`, a fixture before code, a failing test using `loadFixture`, the extraction order from `apps/worker/AGENTS.md`, and no live URLs in tests.
- **AC-7:** Given a throwaway branch, when `add-migration` is followed to add a nullable column to `watch`, then exactly one new generated migration appears, `pnpm test:int` passes, a second `pnpm db:generate` reports no changes, and the report flags the migration for human review.
- **AC-8:** Given the `posting-extraction` feature (no spec yet), when `write-spec` is followed, then `docs/specs/posting-extraction.md` exists with `status: draft`, every criterion is numbered and names a test file, every open question has a default, and the index row is added. The draft is kept for the product owner to review, not implemented.
- **AC-9:** Given the new skills and tests, when `pnpm check` runs, then it exits 0 in under 60 seconds.

**Verification procedure:** for AC-7, follow the skill on a throwaway branch in a separate worktree against the `<db>_test` setup, record the report, then delete the branch. For AC-8, follow the skill in a fresh session or subagent that sees only the skill and the repo. For AC-1 to AC-6, also break one skill once (a missing field, a made-up `pnpm` script) to confirm the failure is reported, then revert it.

## Decisions

Resolved with the product owner on 2026-12-06.

1. **`add-extractor` is written now with a gate.** Its first step stops if `apps/worker/src/extract/` doesn't exist. `posting-extraction` updates it with the real interfaces.
2. **Dry runs:** run AC-7 and AC-8 in this change. The `posting-extraction` draft stays `draft` for review.
3. **Subagents use the skills:** `test-writer` points to `add-extractor` for fixtures and extractor tests, `implementer` to `add-migration` for schema changes.
4. **Both the user and the model can trigger the skills** (no `disable-model-invocation`).

## Dependencies

- `subagents`: the harness package and the agent workflow the skills plug into.
- `test-pyramid`: fixture format and `loadFixture` (used by `add-extractor`).
- `monorepo-bootstrap`: `pnpm db:generate`, `pnpm test:int` and the `<db>_test` setup (used by `add-migration`).
- `posting-extraction`: will update `add-extractor` with the real extractor interfaces.
