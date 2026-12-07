# Job Alerts

Job Alerts is a mobile-friendly job notification app that watches career pages, finds newly posted jobs that match user keywords, and sends deduplicated email alerts shortly after a new match is discovered.

The project also serves as a testbed for an AI-led development workflow: specifications, fixtures, automated checks, subagents, and pull-request review live in the repository.

## MVP goal

The MVP delivers one reliable loop:

1. A user signs in with an email magic link.
2. The user adds a career-page URL and include/exclude keywords.
3. The scheduler checks each watch periodically.
4. The worker extracts postings and compares them with previously stored postings.
5. The user receives an email for a new posting that matches their keywords.

The first check for a watch records existing postings as a baseline and does not send alerts for them.

### MVP success criteria

- Watch 20 real career pages for two weeks.
- Detect at least 90% of new postings.
- Keep duplicate alerts below 1%.
- Deliver matching alerts within 15 minutes of the next scheduled poll.

## Features

### MVP

- Email magic-link sign-in
- Create, edit, pause, and delete watches
- Career-page URL, include keywords, and exclude keywords
- Baseline existing postings on the first fetch
- Posting deduplication and keyword matching
- Alert emails containing the job title, link, and matched keyword
- Dashboard status including last checked and last change
- One-click email unsubscribe

### Planned for v1

- Auto-detect and read Greenhouse, Lever, Ashby, and Workable feeds
- Read schema.org `JobPosting` markup
- Use Playwright as a JavaScript-rendered-page fallback
- Daily digest and per-watch frequencies
- Location, remote, and seniority filters
- Page-health alerts when a watch fails
- Installable PWA support and web push

### Later

- LLM-assisted extraction for unknown page layouts
- Resume-based match scoring
- Slack, Discord, and SMS notifications
- Browser extension
- Billing and watch limits

## Architecture

The repository is planned as a TypeScript monorepo with three deployable pieces:

```text
Web (Next.js) --> API (Fastify) --> PostgreSQL
                         |
                         v
                    Redis / BullMQ
                         |
                         v
              Worker: fetch -> extract -> diff -> email
```

| Area          | Planned technology                                  | Responsibility                                  |
| ------------- | --------------------------------------------------- | ----------------------------------------------- |
| Web           | Next.js, React, TypeScript, Tailwind CSS, shadcn/ui | Dashboard, watch management, authentication UX  |
| API           | Fastify, Zod                                        | Typed watch and keyword APIs                    |
| Worker        | Separate Node.js/TypeScript process                 | Fetch, extract, deduplicate, match, and notify  |
| Database      | PostgreSQL, Drizzle ORM                             | Users, watches, postings, and watch health      |
| Queue         | BullMQ on Redis                                     | Scheduling, retries, backoff, and rate limiting |
| Email         | Resend                                              | Transactional alert emails                      |
| Observability | Pino, Sentry                                        | Logs and error monitoring                       |
| PWA           | Serwist                                             | Installation and service-worker support         |

The web application and API manage user-facing state. A scheduler queues one check per watch, while the worker performs slower fetching and extraction work independently so a broken or slow career page cannot block the website.

## Watch check flow

For every scheduled watch check:

1. Read the watch configuration and fetch strategy.
2. Fetch with plain HTTP when possible.
3. Extract postings in this order:
   - Hiring-platform JSON feeds
   - Schema.org `JobPosting` markup
   - CSS-selector rules
   - LLM-assisted extraction later
4. On the first successful fetch, save existing postings and stop without emailing.
5. On later fetches, diff extracted postings against saved postings.
6. Store unchanged and newly saved postings quietly.
7. Match new postings against include/exclude keywords.
8. Send one deduplicated email for each matching posting.

A broken, blocked, or unreliably changing page should update watch health rather than silently producing a false no-change result.

## Recommended stack

- **Frontend:** Next.js, React 19, TypeScript, Tailwind CSS, shadcn/ui, TanStack Query, React Hook Form, Zod, and Serwist
- **Backend:** Fastify, TypeScript, Zod
- **Data:** PostgreSQL and Drizzle ORM
- **Jobs:** BullMQ and Redis
- **Fetching:** Plain HTTP first, Playwright only for JavaScript-rendered pages
- **Email:** Resend
- **Testing:** Vitest and Playwright
- **Hosting:** Vercel for web; Railway or Fly.io for API, worker, PostgreSQL, and Redis

The plan deliberately favors a single TypeScript monorepo so web and worker code can share types and validation.

## Scraping etiquette

The worker must apply scraping safeguards from the start:

- Honour `robots.txt`.
- Identify the bot in a descriptive `User-Agent`.
- Rate-limit requests per domain.
- Cache responses with ETag and Last-Modified headers.
- Prefer official hiring-platform feeds where available.
- Use Playwright only when plain HTTP cannot obtain the postings.
- Cap concurrent browser sessions.
- Review a site's terms before adding a new site type or parser.

These controls reduce blocking risk, hosting cost, duplicate requests, and legal exposure.

## Project structure

The initial repository is documentation-only. The intended monorepo structure is:

```text
apps/
  web/                 # Next.js dashboard
  api/                 # Fastify API
  worker/              # Fetch, extraction, matching, and email worker
packages/
  shared/              # Shared types and validation
  db/                  # Drizzle schema and migrations
docs/
  specs/               # Feature specifications and acceptance criteria
test-fixtures/
  careers-pages/       # Saved HTML and JSON career-page fixtures
```

Package-specific agent instructions and commands may be added as the monorepo is created.

## Local development

Needs Node 26 and pnpm. The monorepo is bootstrapped with `packages/shared`, `packages/db` and the worker runtime; the API and web app come with later specs.

```bash
pnpm install
cp .env.example .env                # local, non-secret defaults
docker compose up -d --wait         # Postgres on host port 5433 (POSTGRES_PORT overrides), Redis on 6379
pnpm db:migrate                     # apply migrations to the local database
pnpm dev                            # worker in watch mode
pnpm check
pnpm test:int                       # integration tests, needs Docker
pnpm test:e2e
```

The container Postgres is on host port 5433 so it doesn't clash with a local Postgres on 5432.

Environment variables and service setup must be documented in package-specific readmes before application code is added.

Do not commit environment files or credentials.

## Quality gates

The harness uses fast feedback and the following test pyramid:

- Vitest unit and integration tests
- Saved HTML/JSON fixture tests for extractors
- Playwright end-to-end tests
- Repository-wide `pnpm check` for formatting, linting, and typechecking
- CI checks for pull requests

Extractor tests should use saved fixtures instead of live websites whenever possible. Core watch-loop tests must cover baseline creation, no-change fetches, new postings, keyword matches and exclusions, duplicates, and page failures.

## AI-led development workflow

The repository follows a specs-first workflow:

1. Write a feature spec in `docs/specs/` with measurable acceptance criteria.
2. Turn the acceptance criteria into focused tests.
3. Implement the smallest complete change.
4. Run local checks and relevant end-to-end tests.
5. Review the diff and open a pull request.
6. CI and reviewer agents verify the change.
7. A human approves and merges database changes and other high-impact work.

Planned agent roles include a planner, implementer, reviewer, and test writer. An agent should be able to plan, build, test, and verify within the repository with a single check command.

## Roadmap

| Phase                        | Scope                                                                             | Exit gate                                                           |
| ---------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Foundations and harness      | Monorepo, CI, local Docker setup, database schema, saved career-page fixtures     | An agent opens passing CI without human edits                       |
| MVP: core loop               | Magic-link sign-in, watch management, fetchers, extraction, diff, matching, email | First live alert, then five users watching twenty pages             |
| v1: coverage and reliability | Platform feeds, Playwright fallback, health alerts, digest, filters               | Two clean weeks with at least 90% detection and under 1% duplicates |
| Mobile and polish            | PWA, onboarding, accessibility, performance, privacy and unsubscribe audit        | Launch checklist complete                                           |
| Later                        | LLM extraction, browser extension, resume scoring                                 | Prioritize from beta usage                                          |

## Risks

- Career-page layouts change and extraction can fail silently.
- Sites may block bots or prohibit scraping.
- Duplicate alerts or alert floods can cause unsubscribes.
- Email delivery can be affected by sender authentication and spam filtering.
- Headless browsers are slow and expensive.
- Agent-generated code can be plausible but incorrect.

Mitigation includes saved fixtures, health checks, stable deduplication keys, the extraction priority above, plain HTTP before Playwright, rate limits, SPF/DKIM/DMARC, and human review.

## Open decisions

- Is this a personal tool, portfolio project, or product?
- How many watches and users should the MVP support?
- Should alerts require all keywords or allow partial keyword matches?
- Which language area is the highest learning priority?
- Is the target start date of December 14, 2026 realistic?

## Repository guidance

See [AGENTS.md](AGENTS.md) for repository conventions, architecture rules, workflow, safety boundaries, and validation expectations.

See [job-notification-app-project-plan.md](job-notification-app-project-plan.md) for the full product plan, source options, roadmap, risks, and milestones.
