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
- `fetch/`: `createPageFetcher({ botInfoUrl, now?, sleep?, lookup?, allowLocal? })` returns `fetchPage({ url, validators })` (spec `page-fetching`): plain HTTP with Node's `fetch`; URL guard (`url-guard.ts`: http(s) only, and before every request, robots.txt and redirect hops included, the host is resolved through DNS and refused if any address is loopback, private, link-local, IPv4-mapped or NAT64; the connection isn't pinned, so DNS rebinding remains a v1 gap); robots.txt (cached 24 h per origin), `JobAlertsBot` User-Agent with `BOT_INFO_URL`, a 10 s per-host gap, ETag/Last-Modified plus a body hash, one 20 s budget per `fetchPage` call (robots.txt, hops and body; gap waits don't count), 5 redirects, 5 MB, HTML only. Never throws; failures are `kind: 'failed'`. Share one fetcher per process: the robots cache and rate limit live in it. Every outbound page request goes through it. `capture-fixture.ts`: `captureFixture`, the logic of `pnpm fixture:capture`.
- `bin/capture-fixture.ts`: the `pnpm fixture:capture <url> <name> <strategy>` CLI (reads `BOT_INFO_URL` only). Only `src/bin/` and `main.ts` read `process.env`.

Planned layout for the watch loop:

- Playwright fallback for JavaScript-rendered pages: v1, not MVP.
- `diff/`: compares postings with the stored set by stable posting key.
- `match/`: applies include/exclude keywords using the rules in `packages/shared`.
- `notify/`: Resend email rendering and sending, plus alert dedupe.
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
