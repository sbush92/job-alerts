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

- `main.ts`: reads env, wires logger, DB and Redis, starts the workers, logs `worker ready`. `env.ts`: `parseEnv` (errors name variables, never print values). `runtime.ts`: `startWorkers` and `registerShutdown`. `registry.ts` and `processors.ts`: queue name to `{ schema, process(payload, deps) }`, empty until `watch-check`.
- `extract/`: `extract({ body, url, contentType })` in `index.ts`, pure and synchronous (spec: `docs/specs/posting-extraction.md`). Tries `schema-org.ts` (JSON-LD `JobPosting`), then `css-selectors.ts` with the host's rule from `rules.ts`; `normalise.ts` cleans titles, resolves URLs and keys postings. Returns `ok: false` (`unsupported-page`, `layout-changed`) instead of throwing. Add a site rule with the `add-extractor` skill.
- `notify/` (spec: `docs/specs/alert-email.md`): `renderAlertEmail` in `render-alert-email.ts` builds the subject, text and HTML (HTML-escaped, only http(s) links, unsubscribe and watched-page links in both bodies). `alertIdempotencyKey(watchId, postingKeys)` in `idempotency-key.ts` gives `alert/<watchId>/<sha256 of sorted keys>`. `createAlertEmailSender({ apiKey, from, fetch?, timeoutMs? })` in `send-alert-email.ts` returns `sendAlertEmail`, which POSTs to Resend with the idempotency key and `List-Unsubscribe` headers, times out after 10 s, never throws, and marks network errors, timeouts, 429 and 5xx as temporary (`permanent: false`). Env: `RESEND_API_KEY`, `ALERT_FROM_EMAIL`, `APP_URL`, `UNSUBSCRIBE_SECRET` (32+ chars) in `env.ts`.

Planned layout for the watch loop:

- `fetch/`: HTTP client (robots.txt, User-Agent, per-domain rate limit, ETag/Last-Modified), with Playwright fallback.
- `diff/`: compares postings with the stored set by stable posting key.
- `match/`: applies include/exclude keywords using the rules in `packages/shared`.
- `jobs/`: BullMQ processors. Keep these thin and call the modules above.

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
