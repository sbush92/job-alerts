# AGENTS.md

Job-alerts: users add career-page URLs with include/exclude keywords; a worker polls the pages, extracts postings, and emails deduplicated alerts for new matching jobs. A dashboard shows watch status and health.

- Product and technical source of truth: `job-notification-app-project-plan.md`.
- Build the **MVP tier only** unless the user or a roadmap gate says otherwise.
- Each package has its own `AGENTS.md`. Read it before you edit that package.

## Status

Bootstrapping: the monorepo is not set up yet, so the commands below are the **target contract**. The bootstrap PR must make each one real. Until a command exists, say so in your report. Don't treat it as passing.

## Commands

```bash
pnpm install                          # install workspace
docker compose up -d                  # local Postgres + Redis
pnpm dev                              # web + api + worker in watch mode
pnpm check                            # format, lint, typecheck, unit tests (must pass before done)
pnpm test                             # Vitest, all packages
pnpm test:e2e                         # Playwright, focused flows only
pnpm --filter @job-alerts/<pkg> <script>   # run one package's script
```

Run the narrowest check first (one package, one test file), then `pnpm check`.

## Architecture map

```text
apps/web        Next.js dashboard (UI only; talks to api over HTTP)
apps/api        Fastify + Zod: auth, watches, keywords, dashboard reads
apps/worker     BullMQ consumer: fetch → extract → diff → match → email
packages/shared Zod schemas, types, queue job payloads, keyword matching rules
packages/db     Drizzle schema, migrations, DB client
docs/specs      One spec per feature, with acceptance criteria
test-fixtures/careers-pages   Saved HTML/JSON pages for extractor tests
```

Dependency rules:

- Apps may import from `packages/*`. Apps never import from each other.
- `web` never touches the database or Redis directly.
- Only `worker` makes outbound requests to career pages or sends email.
- Web, API and worker deploy independently. A slow or failing career page must never block web or API.

Stack: Next.js, Tailwind, shadcn/ui · Fastify, Zod · PostgreSQL, Drizzle · BullMQ on Redis · Resend · Vitest, Playwright · Pino, Sentry.

## Conventions

- **Specs first:** follow `docs/specs/README.md`. Start a spec from `_template.md`, and implement only specs with `status: approved`. Name each test after its criterion (`it('AC-3: …')`).
- **Keep changes small and focused.** Leave unrelated fixes out.
- **Follow existing patterns.** Where none exists, choose the simplest maintainable TypeScript.
- **Validate inputs** with Zod schemas from `packages/shared`. Don't duplicate them per app.
- **Schema changes go through new migrations** in `packages/db`. Never edit or delete a migration that may have been applied.
- **Tests run offline:** use fixtures and mocks, never live sites or services.
- **Prefer existing tooling** over adding dependencies.

## Definition of done

A change is done when every applicable item holds:

1. An approved spec exists in `docs/specs/`, every acceptance criterion has a passing `AC-n:` test, and the spec's status is updated.
2. `pnpm check` passes. Report the exact commands you ran and their results.
3. Schema changes have a new migration, flagged for human review.
4. Watch-loop changes test the baseline, no-change, new-posting, keyword match/exclude, duplicate and page-failure paths.
5. The diff contains no secrets, `.env` files, generated noise or unrelated edits.
6. The report states any unresolved risks or skipped checks.

Don't claim success before validation is complete.

## Boundaries

- Never read, print or modify secret values. Never commit `.env` files or credentials.
- Never connect to production systems or add production credentials.
- Don't add or remove users, watches, DB rows or external resources unless the task requires it.
- No destructive Git (`reset --hard`, `checkout --`, force push) without explicit approval.
- Don't push, merge or open PRs unless asked. Every migration needs human review.
- Ask before acting when product behaviour is ambiguous in a way that changes scope.

## Pull requests

Explain what behaviour changed and why. Include test evidence and any migration details.
