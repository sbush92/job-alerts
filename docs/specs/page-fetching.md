---
status: implemented # draft | approved | implemented | superseded
phase: MVP # Foundations | MVP | v1 | Mobile and polish | Later
packages: [worker, db]
---

# Page fetching

## Problem

A watch check can't spot new jobs until the worker downloads the career page, and it must do so politely: a bot that ignores robots.txt, hides who it is or hammers a site gets blocked, and a page that hasn't changed should cost almost nothing. See the plan's MVP row "Fetch page, extract postings, store them", the "Page fetching" row of the recommended stack, the paragraph on the scraping etiquette layer ("belongs in the worker from day one"), and the risk "Sites block or rate-limit the bot, or forbid scraping in their terms".

## Scope

**In:**

- A `fetchPage` function in `apps/worker/src/fetch/` that downloads one career page over plain HTTP and returns a typed result: _fetched_, _not modified_ or _failed_ with a reason.
- Conditional requests with `ETag` / `Last-Modified`, plus a content hash so a page that ignores those headers still reports _not modified_ when its body is identical.
- robots.txt: fetch, cache and honour it for our User-Agent.
- A descriptive `User-Agent` with a contact URL.
- A per-host minimum gap between requests (Decision 3).
- Limits: request timeout, redirect count, body size, and HTML-only content types.
- New `watch` columns that remember the validators between checks, in this spec's own migration.
- A script to capture a live page as a fixture in `test-fixtures/careers-pages/` (posting-extraction names this spec as its owner).

**Out (and where it goes instead):**

- Playwright fallback for JavaScript-rendered pages: v1 (plan: "v1: coverage and reliability").
- Hiring-platform JSON feeds (Greenhouse, Lever and similar): v1, with their own spec.
- Rate limits shared across several worker processes: v1 (Decision 3). MVP runs one worker process.
- What a failure does to the watch's health fields, and when to stop: `watch-check` (AC-13 to AC-15).
- Parsing the body into postings: `posting-extraction`.
- Scheduling and poll frequency: `watch-management`.
- Checking a site's terms before adding it: a manual step in the `add-extractor` skill, not code.

## Behaviour

```ts
fetchPage(input: {
  url: string;
  validators: { etag: string | null; lastModified: string | null; contentHash: string | null };
}): Promise<FetchResult>;

type FetchResult =
  | { kind: 'fetched'; body: string; url: string; contentType: string; validators: Validators }
  | { kind: 'not-modified'; validators: Validators }
  | { kind: 'failed'; reason: FetchFailure; message: string; retryAfterSeconds?: number };

type FetchFailure =
  | 'robots-disallowed'
  | 'timeout'
  | 'network'
  | 'http-4xx'
  | 'http-5xx'
  | 'too-many-redirects'
  | 'too-large'
  | 'unsupported-content-type'
  | 'invalid-url';
```

`fetchPage` never throws; every problem becomes `kind: 'failed'`. It uses Node's built-in `fetch`, so no HTTP client dependency is added.

Steps:

1. Reject a URL that isn't `http:` or `https:`, or whose host is a loopback, private, link-local or NAT64-mapped (`64:ff9b::/96`) address (`invalid-url`). A host name is resolved first, and **every** address it resolves to must pass (Decision 11). A failed lookup is `network`. Tests set an explicit allow-local option, so a local test server can be used, and inject the DNS lookup.
2. Load `/robots.txt` for the URL's origin (cached for 24 hours per origin). Any 4xx (such as 404, 410 or 403) means everything is allowed (Decision 10). A 5xx or network failure means everything is disallowed until the next attempt, following RFC 9309. If our User-Agent's group (or `*`) disallows the path, return `robots-disallowed` without requesting the page.
3. Wait until at least the per-host gap has passed since the last request to that host (Decision 3).
4. Send `GET` with `User-Agent`, `Accept: text/html,application/xhtml+xml`, and `If-None-Match` / `If-Modified-Since` from the stored validators.
5. Follow at most 5 redirects; each hop's URL passes step 1 and its own robots.txt check.
6. HTTP 304 → `not-modified` (validators unchanged). HTTP 429 or 503 with `Retry-After` → `failed` with `retryAfterSeconds`. Other 4xx/5xx → `http-4xx` / `http-5xx`.
7. Only `text/html` and `application/xhtml+xml` are accepted. Bodies over 5 MB are cut off and reported as `too-large`. The whole fetch, robots.txt requests and redirect hops included, must finish within **20 seconds**, not counting waits for the per-host gap (Decision 12). Past that it is `timeout`.
8. Decode the body as UTF-8 (or the charset in `Content-Type`), hash it with SHA-256, and compare with the stored `contentHash`. Same hash → `not-modified`. Otherwise return `fetched` with the final URL after redirects and the new `ETag`, `Last-Modified` and hash.

`watch-check` passes the watch's stored validators in and saves the returned ones. On `failed` it leaves them unchanged.

**User-Agent:** `JobAlertsBot/0.1 (+<PUBLIC_BOT_INFO_URL>)`. The worker env gains a required `BOT_INFO_URL` variable, so the bot can't run without a contact page.

**Data:** `watch` gains `etag text null`, `lastModified text null` and `contentHash text null`.

**Fixture capture:** `pnpm fixture:capture <url> <name> <strategy>` writes a fixture in the format of `docs/testing.md` to `test-fixtures/careers-pages/<name>/`: `page.html` (the body), `fixture.json` (`source: "captured"`, final `url`, `capturedAt` as a date, `contentType`, the given `strategy`, and a `notes` line saying `expected.json` still needs filling in) and a stub `expected.json` with no postings. The human then writes `expected.json` by reading the page. It uses `fetchPage`, so it obeys the same robots.txt, User-Agent and rate-limit rules. It's a dev command run by a human. Its logic lives in an exported `captureFixture` function, which the test calls with a temporary folder (Decision 8).

## Acceptance criteria

Test file: `apps/worker/src/fetch/fetch-page.test.ts`. Tests use a local `node:http` server on `127.0.0.1` and a fake clock; no test reaches the internet.

### Fetched

- **AC-1:** Given a page that returns 200 `text/html` with an `ETag` and `Last-Modified`, when fetched with empty validators, then the result is `fetched` with the body, the final URL, the content type, both headers and a 64-character hex `contentHash`.
- **AC-2:** Given a server that redirects twice and then returns 200, when fetched, then `url` is the last URL in the chain.
- **AC-3:** Given every request, then the server saw a `User-Agent` that starts with `JobAlertsBot/` and contains the configured `BOT_INFO_URL`.

### Not modified

- **AC-4:** Given stored `etag` and `lastModified`, when fetched, then the request carries `If-None-Match` and `If-Modified-Since` with those values, and a 304 response gives `not-modified`.
- **AC-5:** Given a server that ignores conditional headers and returns 200 with a body identical to the stored `contentHash`, when fetched, then the result is `not-modified`.
- **AC-6:** Given the same server returns 200 with one changed byte, when fetched, then the result is `fetched` with a different `contentHash`.

### robots.txt

- **AC-7:** Given robots.txt disallows the path for `JobAlertsBot`, when fetched, then the result is `failed` with `robots-disallowed` and the server received **0** requests for the page.
- **AC-8:** Given robots.txt disallows the path for `*` but has a `JobAlertsBot` group that allows it, when fetched, then the page is fetched (the most specific group wins).
- **AC-9:** Given robots.txt returns 404, when fetched, then the page is fetched.
- **AC-10:** Given robots.txt returns 500, when fetched, then the result is `robots-disallowed` and the page isn't requested.
- **AC-11:** Given two fetches of pages on one origin within 24 hours, then robots.txt was requested **once**. After 24 hours on the fake clock, it is requested again.
- **AC-12:** Given a redirect to another origin whose robots.txt disallows the target, when fetched, then the result is `robots-disallowed`.

### Rate limit

- **AC-13:** Given two fetches to the same host started together, then the second request reaches the server at least the per-host gap after the first (measured on the fake clock). Fetches to two different hosts don't wait for each other.

### Failures

- **AC-14:** Given a server that doesn't respond within 20 seconds, when fetched, then the result is `failed` with `timeout`.
- **AC-15:** Given a connection refused, when fetched, then the result is `failed` with `network`.
- **AC-16:** Given responses of 404 and 500, when fetched, then the results are `http-4xx` and `http-5xx`, each with the status code in `message`.
- **AC-17:** Given a 429 with `Retry-After: 120`, when fetched, then the result is `failed` with `retryAfterSeconds` 120.
- **AC-18:** Given a chain of 6 redirects, when fetched, then the result is `too-many-redirects`.
- **AC-19:** Given a body larger than 5 MB, when fetched, then the result is `too-large` and the worker stopped reading after 5 MB.
- **AC-20:** Given a 200 response with `Content-Type: application/pdf`, when fetched, then the result is `unsupported-content-type`.
- **AC-21:** Given a URL with the `file:` scheme, or a host of `localhost`, `10.0.0.1` or `169.254.169.254` without the allow-local test option, when fetched, then the result is `invalid-url` and no request is made.
- **AC-22:** Given any of the failures above, then `fetchPage` resolves and doesn't throw.

### Storage and wiring

- **AC-23:** Given the migration, when applied, then `watch` has nullable `etag`, `last_modified` and `content_hash` columns. (Integration test `packages/db/src/watch-validators.int.test.ts`.)
- **AC-24:** Given the worker env without `BOT_INFO_URL`, when parsed, then `parseEnv` throws an error naming `BOT_INFO_URL`. (Test file `apps/worker/src/env.test.ts`.)

### Review fixes (added 2026-12-10)

- **AC-26:** Given a host name that resolves to `127.0.0.1`, `10.0.0.1`, `169.254.169.254`, `::1` or `64:ff9b::a9fe:a9fe`, without the allow-local option, when fetched, then the result is `invalid-url` and no request is made.
- **AC-27:** Given a host name that resolves to one public and one private address, when fetched, then the result is `invalid-url`.
- **AC-28:** Given a page that redirects to a host name resolving to a private address, when fetched, then the result is `invalid-url` and the redirect target receives no request.
- **AC-29:** Given a host name whose DNS lookup fails, when fetched, then the result is `failed` with `network`.
- **AC-30:** Given robots.txt that answers after 12 seconds and a page that answers 12 seconds after that, when fetched, then the result is `timeout`, even though each request alone is under 20 seconds.
- **AC-31:** Given two fetches to one host started together, where each one's requests take 5 seconds, then the second fetch succeeds: its wait for the per-host gap doesn't count toward its 20 seconds.

### Fixture capture

- **AC-25:** Given a local server page, when `captureFixture` runs against it with a name and strategy and a temporary root folder, then `<root>/<name>/page.html` holds the body, `fixture.json` holds `source` `captured`, `url`, `capturedAt`, `contentType` and `strategy`, `expected.json` holds `{ "postings": [] }`, and the folder passes the fixture metadata check from `@job-alerts/test-utils`. (Test file `apps/worker/src/fetch/capture-fixture.test.ts`.) Amended 2026-12-10 (Decision 8).

## Decisions

Resolved with the product owner on 2026-12-10 (the drafted defaults were accepted).

1. **No new HTTP dependency.** Node's built-in `fetch` covers timeouts (`AbortSignal.timeout`), redirects (`redirect: 'manual'`) and streaming the body.
2. **A body-hash fallback for _not modified_.** Many career pages send no `ETag`; the hash keeps the "unchanged page costs almost nothing" promise for them.
3. **The MVP rate limit is in-process.** One worker process keeps a per-host "next allowed time" map, with a **10 second** minimum gap per host. A shared Redis limiter waits for v1, when there is more than one worker.
4. **robots.txt is parsed with `robots-parser`** (MIT, no dependencies), since RFC 9309 matching (wildcards, `$`, longest match) is easy to get wrong.
5. **`BOT_INFO_URL` points to the GitHub repo's README** until the dashboard has a `/bot` page.
6. **`Retry-After` doesn't reschedule the watch in MVP.** A 429 or 503 is a normal failure; `retryAfterSeconds` is returned so `watch-management` can use it later.
7. **`watch-check`'s tests change in the same PR.** This spec changes the input `watch-check` passes to fetch (validators in and out); per `watch-check` Decision 5, the PR that implements this spec updates those tests.

Resolved with the product owner on 2026-12-10, after planning surfaced them:

8. **Captures use the repo's fixture format.** The draft had the capture write `meta.json`, which the fixture check in `pnpm check` rejects. It writes `fixture.json` plus a stub `expected.json` instead, and the AC-25 test calls `captureFixture` with a temporary folder so it never writes into the real fixtures folder.
9. **robots.txt requests don't wait for the per-host gap** and don't count toward it, following the step order above.
10. **A robots.txt answer of any other 4xx (401, 403, 429) allows everything,** like 404 and 410, as RFC 9309 says. Only 5xx and network failures disallow.

Resolved with the product owner on 2026-12-10, after the implementation review:

11. **Host names are resolved and checked before every request,** including robots.txt and each redirect hop, so a public name pointing at a private address (`localtest.me`, `*.nip.io`, cloud metadata names) is refused. The connection isn't pinned to the checked address, so a DNS answer that changes between the check and the request (DNS rebinding) is still possible; pinning needs an HTTP client dependency and is left for v1.
12. **One 20 second budget per fetch.** It covers robots.txt, every redirect hop and the page body, so a chain of slow redirects can't hold a check for minutes. Waits for the per-host gap don't count, so a busy host doesn't turn into timeouts.

## Open questions

None. The draft's five questions were resolved on 2026-12-10 with their defaults (Decisions 3 to 7).

## Dependencies

- `watch-check` (approved): calls `fetchPage`, saves the returned validators and maps `failed` to its failure path (AC-13). Gains the validator columns from this spec's migration.
- `posting-extraction` (draft): consumes `body`, final `url` and `contentType` from a `fetched` result.
- `monorepo-bootstrap`: the worker runtime, env parsing and the `watch` table.
- `test-pyramid` / `docs/testing.md`: the network guard that allows only local hosts in tests.
