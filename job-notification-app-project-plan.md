# Job Notification App: Project Plan

Dec 6, 2026 · @Someone

## Overview and goals

The app watches career pages that a user supplies, spots newly posted jobs that match the user's keywords, and emails an alert within minutes. It runs in the browser and works as a mobile-friendly PWA, so no native app is needed at launch.

- **Who it is for:** job seekers who track a handful of target employers and do not want to refresh careers pages daily.
- **Core promise:** a keyword-matched email soon after a job appears, with no duplicates and no missed postings.
- **Success criteria for MVP:** 20 real career pages watched for two weeks, at least 90% of new postings detected, under 1% duplicate alerts, and email arriving within 15 minutes of the next poll.
- **Learning goal:** the project doubles as a testbed for an AI-led workflow, so the plan includes the agentic harness (see AI-led development harness).

## Key features

The MVP is one loop done reliably: add a page, set keywords, get an email when a matching job appears. Everything else waits until that loop has run for two weeks without missed or duplicate alerts.

| Feature | Tier | Why it matters |
| --- | --- | --- |
| Email magic-link sign-in | MVP | No passwords to store or reset |
| Add a watch: page URL, include keywords, exclude keywords | MVP | The core input of the product |
| Fetch page, extract postings, store them | MVP | Needed to know what is new |
| Baseline on first fetch (no alert for jobs already listed) | MVP | Prevents a flood of alerts on day one |
| Diff against stored postings and match keywords | MVP | Produces only new, relevant jobs |
| Alert email with title, link and matched keyword | MVP | The product's output |
| Watch dashboard: last checked, last change, status | MVP | Lets users trust the system |
| Pause, delete and one-click unsubscribe | MVP | Required for email compliance |
| Auto-detect common hiring platforms (Greenhouse, Lever, Ashby, Workable) and read their JSON feeds | v1 | Cleaner and cheaper than scraping HTML |
| Read schema.org JobPosting markup when a page has it | v1 | Reliable structured data without custom parsers |
| Headless-browser rendering for JavaScript-built pages | v1 | Many career pages load jobs after page load |
| Daily digest option and per-watch check frequency | v1 | Reduces email noise |
| Location, remote and seniority filters | v1 | Better matching than keywords alone |
| Page-health alerts when a watch breaks | v1 | Pages change layout; silent failure kills trust |
| Installable PWA with web push | v1 | Mobile support without app stores |
| LLM-assisted extraction for unknown page layouts | Later | Handles long-tail pages without custom code |
| Resume-based match scoring | Later | Ranks alerts by fit |
| Slack, Discord or SMS channels | Later | More ways to be notified |
| Browser extension: watch this page | Later | Fastest way to add a watch |
| Billing and plan limits | Later | Only if the project becomes a product |

## Architecture

&#91;embedded content: system architecture · 8 components\]

The web app and API only manage watches and keywords. A scheduler queues one check per watch; the worker fetches the page, saves what it finds and sends mail only for jobs that are new and match. Keeping the worker separate means a slow or broken career page never slows the website.

### What happens on each check

&#91;embedded content: check flow · 3 decisions, 3 early exits\]

The first check of a new watch only records existing jobs as a baseline, so users are not flooded on day one. After that, each check can end early when nothing changed, flag a failing page, or save postings quietly when none match.

## Frontend options

Use **Next.js (React) with TypeScript** unless you want to trade ecosystem size for a smaller, simpler framework, in which case SvelteKit is the runner-up. The app is a dashboard behind a login, so server rendering matters little and ecosystem, type safety and AI-assistant accuracy matter most.

| Option | Strengths | Trade-offs | Fit |
| --- | --- | --- | --- |
| **Next.js (React 19)** | Largest ecosystem and hiring pool; most example code for AI assistants to draw on; server actions and route handlers in one repo | Heavier bundles; more concepts to learn (server vs client components) | Best default |
| SvelteKit 3 (Svelte 5) | Least code; smallest bundles (one SaaS rebuild measured 31 KB gzipped against 148 KB for React); gentle learning curve | Smaller ecosystem and fewer ready-made UI kits | Strong runner-up |
| Nuxt (Vue 3) | Most approachable conventions; good docs | Middle of the pack on ecosystem and bundle size | Good if you already know Vue |
| React + Vite single-page app | Simplest mental model; static hosting | You assemble routing, data fetching and auth yourself | Good if the API is a separate service |

**Supporting libraries:** Tailwind CSS and shadcn/ui for components, TanStack Query for server state, React Hook Form with Zod for forms, Serwist for the service worker that makes it an installable PWA, and Playwright for end-to-end tests.

React 19.3.1 shipped on October 14, 2026, and SvelteKit 3 on October 1, 2026 ([Tech Insider](https://tech-insider.org/react-vs-vue-vs-svelte-react-19-3-1-sveltekit-3-2026/)). Bundle sizes come from a single comparison ([SVAR](https://svar.dev/blog/react-vs-vue-vs-svelte-for-modern-web-apps/)); treat them as indicative.

## Backend options

Use **Fastify with TypeScript** for the API and a separate **worker process** for fetching and scraping, both in one repository. The API is the easy part; the worker that fetches pages, extracts jobs and survives broken sites is where the work is, and Playwright for JavaScript-rendered pages runs natively in Node.

| Option | Strengths | Trade-offs | Fit |
| --- | --- | --- | --- |
| **Fastify (Node, TypeScript)** | Lightweight, schema validation built in, one language with the frontend so types are shared | You choose structure yourself | Best default |
| NestJS | Opinionated structure with dependency injection; scales to larger teams | Heavier setup; more ceremony for a small app | Pick if the team grows past three or four developers |
| Hono | Very small and fast; runs on Node, Bun and edge runtimes | Edge runtimes cannot run a headless browser | Pick for a thin API with a separate worker |
| FastAPI (Python) | Strong typing and automatic API docs; best fit if you want Python scraping libraries or LLM tooling | Two languages across the stack; types not shared with the frontend | Pick if extraction becomes AI-heavy |
| Django | Admin panel, auth and ORM included | More than this app needs; slower to iterate | Pick if you want a built-in admin UI |

The NestJS, Fastify and Hono trade-offs follow [Encore's 2026 comparison](https://encore.dev/articles/nestjs-vs-fastify-vs-hono); the FastAPI and Django positioning follows [Netguru's framework guide](https://netguru.com/blog/backend-frameworks).

## Recommended stack

One TypeScript monorepo, three deployable pieces (web, API, worker), one Postgres database and one Redis instance.

| Layer | Choice | Reason |
| --- | --- | --- |
| Web | Next.js, Tailwind, shadcn/ui, Serwist (PWA) | See Frontend options |
| API | Fastify, Zod validation | Typed end to end |
| Database | PostgreSQL with Drizzle ORM | Relational fit; migrations as code |
| Job queue and scheduler | BullMQ on Redis, with repeatable jobs per watch | Retries, backoff, rate limits and schedules without building them |
| Page fetching | Plain HTTP first; Playwright only when a page needs JavaScript | Headless browsers are slow and costly, so use them last |
| Extraction order | 1. hiring-platform JSON feeds, 2. schema.org JobPosting markup, 3. CSS-selector rules, 4. LLM-assisted extraction | Cheapest and most reliable methods first |
| Email | Resend to start; Amazon SES if volume grows | Resend's free tier covers 3,000 emails a month and $20 a month buys 50,000 ([Dupple](https://dupple.com/learn/best-transactional-email-services)); SES is far cheaper at volume ([DevToolReviews](https://www.devtoolreviews.com/reviews/resend-vs-postmark-vs-amazon-ses-vs-sendgrid-2026)) |
| Auth | Better Auth or Auth.js with email magic links | No password storage |
| Hosting | Vercel for web; Railway or Fly.io for API, worker, Postgres and Redis | Long-running workers do not fit serverless functions |
| Observability | Pino logs, Sentry for errors, a per-watch health table | You need to know when a page stopped parsing |

A scraping etiquette layer belongs in the worker from day one: read and honour robots.txt, identify the bot in the User-Agent, rate-limit per domain, and cache with ETag and Last-Modified headers so unchanged pages cost almost nothing.

## Roadmap and milestones

&#91;embedded content: roadmap · 5 phases, 4 milestones\]

Each phase ends at a gate that must pass before the next begins. Dates assume one developer pairing with an AI agent from December 14, 2026; slide them if the start date moves.

| Phase | Scope | Exit gate |
| --- | --- | --- |
| Foundations and harness | Monorepo, AGENTS.md, CI, local Docker setup, database schema, ten saved career pages as test fixtures | An agent opens a pull request that passes CI with no human edits |
| MVP: the core loop | Magic-link sign-in, watch create and edit, fetcher, schema.org and selector extractors, diff, keyword matching, Resend email, dashboard | M1: first real alert from a live page. M2: five users watching twenty pages |
| v1: coverage and reliability | Hiring-platform feeds, Playwright fallback, health alerts, digest, location and remote filters, per-domain rate limits | M3: two clean weeks with at least 90% of new postings detected and under 1% duplicate alerts |
| Mobile and polish | PWA install, web push, onboarding, accessibility pass, performance budget, privacy policy and unsubscribe audit | M4: launch checklist complete |
| Later: AI extraction | LLM-assisted extraction for unknown layouts, browser extension, resume scoring | Chosen from beta usage, not planned in advance |

## AI-led development harness

Make the repository the agent's whole world: everything it needs to plan, build, test and verify lives in the repo and runs with one command. Each autonomy step below is earned by passing the tests of the step before it.

| Layer | Set up | Why |
| --- | --- | --- |
| Project memory | A short AGENTS.md at the root and one per package: commands, architecture map, conventions, definition of done | The agent starts every session with the same context |
| Specs first | One markdown spec per feature in docs/specs, with acceptance criteria that become tests | Agents work best from spec to tests to code |
| Fast feedback | One `pnpm check` command (typecheck, lint, unit tests) that runs in about a minute locally, in a pre-commit hook and in CI | The loop only works if checking is cheap |
| Test pyramid | Vitest unit tests; extractor tests against saved HTML fixtures; Playwright end-to-end tests | Fixtures let an agent fix a parser without touching live sites |
| Subagents | Planner, implementer, reviewer and test-writer defined in .claude/agents | The reviewer judges the diff without the author's reasoning, which catches more |
| Skills | Repeatable procedures in .claude/skills: add-extractor, add-migration, write-spec | Turns recurring work into one reliable step |
| Hooks | Format and typecheck after every edit; block edits to .env files; run tests before a session ends | Enforces rules the agent might forget |
| Connected tools (MCP) | GitHub for issues and pull requests, read-only Postgres on the dev database, Playwright for checking the UI, Sentry for errors | The agent verifies its own work instead of guessing |
| Pull-request loop | Agent opens a PR; CI runs check and end-to-end tests; a reviewer agent comments; a human merges | Keeps a person at the one irreversible step |
| Guardrails | Sandboxed environment, permission allowlist, no production credentials, an iteration cap per task, human review of every database migration | Limits the cost of a bad run |
| Learning loop | Weekly retro: which tasks needed human fixes, then update AGENTS.md, skills and tests | The harness improves as the project grows |

**Autonomy ladder**

1. **Pair (Foundations):** you approve each step while the harness is built.
2. **Plan, then build (MVP):** the agent writes a plan, you approve it, the agent implements with tests.
3. **Issue to pull request (v1):** the agent takes labelled issues and opens PRs; you review and merge.
4. **Scheduled agents (Polish):** nightly dependency updates, flaky-test triage, and self-healing extractors, where a failing watch triggers an agent to propose a new selector verified against a fresh page snapshot. You still approve the PR.

## Risks and open questions

The biggest risk is extraction: every career page is different, and layouts change without notice. The plan's answer is cheap structured sources first, health alerts when a page breaks, and fixtures so fixes are testable.

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Pages change layout and extraction silently fails | Missed jobs; users lose trust | Per-watch health status, failure alerts, saved fixtures, self-healing extractor PRs |
| Sites block or rate-limit the bot, or forbid scraping in their terms | Watches stop working; legal exposure | Honour robots.txt, rate-limit per domain, prefer official feeds, review terms before adding a site type |
| Duplicate or flood alerts | Users unsubscribe | Baseline on first fetch, stable dedupe key per posting, digest mode |
| Emails land in spam | Core promise fails | SPF, DKIM and DMARC on a dedicated sending domain; one-click unsubscribe; start with a low volume |
| Headless browsers are slow and costly | Hosting bill grows | Plain HTTP first, Playwright only on demand, cap concurrency |
| Agents produce plausible but wrong code | Hidden bugs | Spec-first tests, reviewer subagent, human merge approval |

**Open questions**

- [ ] Is this a personal tool, a portfolio project or a product? It decides whether billing and scale work are ever needed.
- [ ] How many watches and users should the first version handle? The plan assumes dozens, not thousands.
- [ ] Which language do you want to learn most: TypeScript across the stack, or Python for scraping and AI?
- [ ] Should alerts include jobs that match only some keywords, or require all of them?
- [ ] Is a target start date of December 14, 2026 realistic?

**Sources**

- [React vs Vue vs Svelte, November 2026 (Tech Insider)](https://tech-insider.org/react-vs-vue-vs-svelte-react-19-3-1-sveltekit-3-2026/)
- [React vs Vue vs Svelte for modern web apps (SVAR)](https://svar.dev/blog/react-vs-vue-vs-svelte-for-modern-web-apps/)
- [NestJS vs Fastify vs Hono (Encore)](https://encore.dev/articles/nestjs-vs-fastify-vs-hono)
- [Best backend frameworks in 2026 (Netguru)](https://netguru.com/blog/backend-frameworks)
- [Best transactional email services (Dupple, prices as of October 2026)](https://dupple.com/learn/best-transactional-email-services)
- [Resend vs Postmark vs Amazon SES vs SendGrid (DevToolReviews, November 2026)](https://www.devtoolreviews.com/reviews/resend-vs-postmark-vs-amazon-ses-vs-sendgrid-2026)
