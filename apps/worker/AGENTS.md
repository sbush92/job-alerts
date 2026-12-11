# apps/worker — AGENTS.md

A long-running Node process that consumes BullMQ jobs. For each watch check it runs: fetch → extract → diff → match → email. This is where the product's correctness lives.

Package: `@job-alerts/worker`. Root rules in `/AGENTS.md` still apply.

## Commands

```bash
pnpm --filter @job-alerts/worker dev        # run against local Redis/Postgres
pnpm --filter @job-alerts/worker test       # Vitest
pnpm exec vitest run --project worker extract      # extractor fixture tests only
```

## Map

- `main.ts`: reads env, wires logger, DB and Redis, starts the workers, logs `worker ready`. `env.ts`: `parseEnv` (errors name variables, never print values). `runtime.ts`: `startWorkers` and `registerShutdown`. `registry.ts` and `processors.ts`: queue name to `{ schema, process(payload, deps) }`, still empty (see below).
- `extract/`: `extract({ body, url, contentType })` in `index.ts`, pure and synchronous (spec: `docs/specs/posting-extraction.md`). Tries `schema-org.ts` (JSON-LD `JobPosting`), then `css-selectors.ts` with the host's rule from `rules.ts`; `normalise.ts` cleans titles, resolves URLs and keys postings. Returns `ok: false` (`unsupported-page`, `layout-changed`) instead of throwing. Add a site rule with the `add-extractor` skill.
- `jobs/` (spec: `docs/specs/watch-check.md`): BullMQ processors, kept thin, with every dependency injected. `watch-check.ts`: `processWatchCheck` fetches, extracts, baselines or diffs against stored keys, matches new postings and saves postings and unsent alerts in one `saveCheck`, then queues `send-alerts` after a successful check that leaves unsent alerts. `watch-health.ts`: pure `nextHealth` and `isSuspectEmpty`. `send-alerts.ts`: `processSendAlerts` emails a watch's unsent alerts in one message and sets `sentAt`. `enqueue-send-alerts.ts`: `createEnqueueSendAlerts(queue)`, one job per watch (BullMQ deduplication by watch id) with retries.
- `store/`: `types.ts` (`WatchCheckStore`, `AlertOutbox`), the Postgres implementations `watch-check-store.ts` and `alert-outbox.ts`, and `memory-store.ts`, an in-memory store with the same contract for job tests.
- `match/types.ts`: `MatchPosting`, the shape of `matchPosting` from `keyword-matching`. `notify/types.ts`: `DeliverAlerts`, the email sender `alert-email` implements.

**Not registered yet (watch-check Decision 5):** `watch-check` and `send-alerts` are not in `processors.ts` until real fetch, extract, match and email implementations are wired. Until then they run only in tests, with fakes.

Planned layout for the watch loop:

- `fetch/`: HTTP client (robots.txt, User-Agent, per-domain rate limit, ETag/Last-Modified), with Playwright fallback.
- `match/`: applies include/exclude keywords using the rules in `packages/shared`.
- `notify/`: Resend email rendering and sending.

## Watch-loop rules

- **First fetch of a watch = baseline.** Store the postings and send no alert.
- Each posting has a **stable key**. Alerts are deduplicated on (watch, posting key).
- Fetch failures update the watch's health status. They never throw past the job, and they never alert users about postings.
- An unchanged page (304, or identical content) exits early without re-extracting.

## Scraping and email safety

- Use plain HTTP first and Playwright only when HTTP can't get the postings. Cap concurrent browser sessions.
- Honour `robots.txt`, send a descriptive `User-Agent`, and enforce per-domain rate limits.
- Extraction order: hiring-platform JSON feed → schema.org `JobPosting` → CSS selectors → LLM (Later tier, don't build yet).
- Before adding a new site type or parser, check the site's terms.
- Every email includes a working one-click unsubscribe.

## Testing

- Extractor tests use saved pages in `test-fixtures/careers-pages/`, loaded with `loadFixture` from `@job-alerts/test-utils`, never live URLs. Format and workflow: `docs/testing.md`.
- To fix a parser, add or refresh a fixture first, write a failing test, then fix the parser.
- Tests that need real Postgres or Redis are named `*.int.test.ts` and run with `pnpm test:int`, not `pnpm test`.
- Watch-loop tests must cover baseline, no-change, new posting, keyword match, exclusion, duplicate and page failure.
- Mock Resend and the network. Use real Redis/Postgres only in integration tests.

## Done also means

- No new outbound request path bypasses the fetch layer's robots/rate-limit checks.
- The extractor change ships with a fixture and a test.
