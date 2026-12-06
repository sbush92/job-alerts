# AGENTS.md

## Project Purpose

Build a mobile-friendly job notification app that:

- Watches career pages supplied by users.
- Extracts job postings reliably.
- Matches new postings against include and exclude keywords.
- Sends deduplicated email alerts.
- Provides a dashboard for watch status and health.

Start with the MVP described in `job-notification-app-project-plan.md`. Do not expand scope into later features unless the user explicitly requests it or the roadmap milestones require it.

## Architecture

Use a one-repository TypeScript monorepo unless the repository structure or the project plan is explicitly changed.

- **Web:** Next.js, React, TypeScript, Tailwind CSS, and shadcn/ui.
- **API:** Fastify with Zod validation.
- **Worker:** A separate long-running Node.js process for fetching, extraction, diffing, keyword matching, and email sending.
- **Database:** PostgreSQL with Drizzle ORM.
- **Queue and scheduler:** BullMQ on Redis.
- **Email:** Resend.
- **Testing:** Vitest for unit and integration tests; Playwright for end-to-end tests.
- **Observability:** Pino logs and Sentry.

Keep web, API, and worker deployable independently. Slow or failing career-page fetches must not block the web application or API.

## Repository Rules

- Treat `job-notification-app-project-plan.md` as the product and technical source of truth.
- Write a markdown spec in `docs/specs/` with acceptance criteria before implementing a new feature.
- Keep changes small and focused.
- Prefer existing repository patterns. If a pattern does not exist, choose the simplest maintainable TypeScript implementation consistent with this document.
- Share types and validation across packages where practical.
- Add migrations for all database schema changes.
- Never commit `.env` files, credentials, tokens, or production secrets.
- Never alter or delete a migration that may already be applied. Create a new migration for schema corrections.

## Scraping and Email Safety

- Fetch pages with plain HTTP before Playwright.
- Read and honour `robots.txt`, identify the bot with a descriptive `User-Agent`, and enforce per-domain rate limits.
- Prefer hiring-platform JSON feeds, then schema.org `JobPosting` markup, CSS-selector extractors, and finally LLM-assisted extraction.
- Use ETags and `Last-Modified` headers where supported.
- Cache page content when possible and cap concurrent headless-browser work.
- Baseline on the first fetch for a watch: store existing postings without alerting.
- Use a stable key for each posting and deduplicate alerts.
- Include an unsubscribe mechanism in every email.
- Do not add or remove users, watches, database rows, credentials, or external resources unless the task requires it.

## Development Workflow

1. Read the relevant spec and project plan.
2. Identify the smallest behavior that satisfies the request.
3. Add or update focused tests before or alongside implementation.
4. Implement the change.
5. Run the narrowest relevant checks, then the repository-wide `pnpm check` command when available.
6. Review the diff for scope, security, migrations, and generated files.
7. Report validation results and any unresolved risks.

Do not claim success until validation is complete.

## Specs and Tests

- Store feature specifications in `docs/specs/<feature-name>.md`.
- Acceptance criteria must be measurable and should map to tests.
- Use Vitest for pure functions, API behavior, queue behavior, and data transformations.
- Save career-page HTML and JSON fixtures for extractor tests. Do not make unit or parser tests depend on live websites.
- Test the baseline, no-change, new-posting, keyword-match, duplicate, and page-failure paths for the core watch loop.
- Use Playwright for focused end-to-end flows, not for broad unit-level coverage.
- Test behavior, not implementation details.

## Validation

Use the repository's existing package scripts and tools. The intended one-command local check is:

```bash
pnpm check
```

The check should cover formatting, linting, typechecking, and unit tests. Run it in pre-commit and CI once the harness exists.

At the implementation stage, document the exact commands used for validation and include failures or limitations.

## Pull Requests

- PR summaries must explain the behavior changed and why.
- Include test evidence and migration details when relevant.
- Keep unrelated fixes out of the PR.
- Human review is required for every database migration.
- Do not merge or push unless the user explicitly asks.

## Agent Boundaries

- Never expose, print, or modify secret values.
- Never add production credentials or connect to production systems.
- Never run destructive Git operations such as `reset --hard` or `checkout --` unless the user explicitly approves.
- Never assume a live page or external service is available; use fixtures and mocks for tests.
- Ask for clarification when the product behavior is ambiguous and could reasonably change scope.
- Prefer existing tooling over adding dependencies.
