---
status: implemented
phase: Foundations
packages: [all]
---

# Test pyramid

## Problem

Agents need to check their work at the right level without touching live sites or services. See the plan's AI-led development harness, "Test pyramid" row: Vitest unit tests, extractor tests against saved HTML fixtures, and Playwright end-to-end tests. Fixtures let an agent fix a parser without touching live sites. The Foundations gate also asks for "ten saved career pages as test fixtures".

## Scope

**In:**

- Four test tiers, each with a file convention, a command and a place where it runs (table below).
- A network guard that fails any unit or fixture test that tries to reach a non-local host.
- A career-page fixture format under `test-fixtures/careers-pages/`, a loader, and an integrity test that runs in `pnpm check`.
- Three hand-written (synthetic) seed fixtures, one for each MVP extraction strategy plus one edge case, so the format is exercised before any extractor exists.
- A dev-only package `@job-alerts/test-utils` that holds the loader and the network guard.
- Playwright installed and configured, with `pnpm test:e2e` and one offline harness smoke test. Chromium only.
- `docs/testing.md`: which tier to use, how to add a fixture, and how to fix a parser from a fixture. Root and worker `AGENTS.md` link to it.

**Out (and where it goes instead):**

- Ten real captured career pages: `posting-extraction`. Capturing them needs a chosen site list and a terms check for each site (worker `AGENTS.md`), and the expected postings are only worth writing once the extractor's output shape exists.
- A fixture capture script: `page-fetching`, so it reuses the fetch layer's robots.txt and User-Agent rules instead of adding a second outbound path.
- Running integration tests: `monorepo-bootstrap` adds Docker Compose (Postgres and Redis). This spec only reserves the convention and the command.
- Playwright in CI and real browser flows: the first web flow (`auth-magic-link`), as `fast-feedback` already says.
- Coverage thresholds: not in the MVP. `AC-n` traceability is the completeness measure.

## Behaviour

| Tier        | Files                           | Command         | Runs in                         | May use                                     |
| ----------- | ------------------------------- | --------------- | ------------------------------- | ------------------------------------------- |
| Unit        | `*.test.ts` next to the code    | `pnpm test`     | `pnpm check`, pre-commit and CI | Mocks only. No network, DB, Redis or clock. |
| Fixture     | `*.test.ts` that load a fixture | `pnpm test`     | `pnpm check`, pre-commit and CI | Files in `test-fixtures/`. No network.      |
| Integration | `*.int.test.ts`                 | `pnpm test:int` | Manually, for now               | Local Postgres and Redis (Docker)           |
| End-to-end  | `e2e/**/*.e2e.ts`, Playwright   | `pnpm test:e2e` | Manually, for now               | A local web app with a mocked or seeded API |

Fixture tests are unit tests that read a fixture, so they share the command and the guard. `pnpm test` excludes `*.int.test.ts`.

### Fixture format

```text
test-fixtures/careers-pages/<slug>/
  fixture.json     metadata (below)
  page.html        the saved response body (page.json for a JSON feed)
  expected.json    the postings a correct extractor returns, in page order
```

`fixture.json`:

```json
{
  "source": "synthetic",
  "url": "https://careers.example.com/jobs",
  "capturedAt": "2026-12-06",
  "contentType": "text/html",
  "strategy": "css-selectors",
  "notes": "Plain list of jobs in <ul class=\"jobs\">."
}
```

- `source` is `synthetic` (hand-written) or `captured` (saved from a real page).
- `strategy` is the extraction strategy the page should hit first: `json-feed`, `schema-org` or `css-selectors`.
- Synthetic fixtures use `example.com` URLs. Captured fixtures keep the real URL so the page can be re-captured.

`expected.json` is `{ "postings": [{ "title": "…", "url": "…" }] }`, with absolute URLs. `posting-extraction` may add fields (such as location) when it defines the `Posting` shape.

`loadFixture(slug)` returns the metadata, the body as a string and the expected postings. `listFixtures()` returns every slug. Both read only from `test-fixtures/careers-pages/`.

## Acceptance criteria

Test file: `packages/test-utils/src/*.test.ts` unless stated. AC-7 to AC-9 test the harness itself and are checked by the procedure below; record the results in the PR.

- **AC-1:** Given a unit test that calls `fetch` with a non-local URL, when `pnpm test` runs, then the call throws an error that names the host and says tests must use fixtures or mocks.
- **AC-2:** Given a unit test that opens a connection to `localhost` or `127.0.0.1`, when it runs, then the network guard allows it.
- **AC-3:** Given every directory in `test-fixtures/careers-pages/`, when the integrity test runs, then each has a valid `fixture.json`, a body file that matches its `contentType`, and an `expected.json` whose postings all have a non-empty title and an absolute `http(s)` URL. A directory that breaks any of these fails the test and is named in the failure.
- **AC-4:** Given a fixture slug, when `loadFixture(slug)` runs, then it returns the metadata, body and expected postings. Given an unknown slug, it throws an error listing the slugs that exist.
- **AC-5:** Given the seed fixtures, when the integrity test runs, then at least one fixture exists for each of `schema-org` and `css-selectors`, plus one with zero postings (for watch-check AC-2 and AC-16).
- **AC-6:** Given a file named `*.int.test.ts` in any workspace package, when `pnpm test` runs, then that file is not run.
- **AC-7:** Given a clean checkout after `pnpm install` and `pnpm exec playwright install chromium`, when `pnpm test:e2e` runs, then the offline harness smoke test passes in Chromium.
- **AC-8:** Given the new package and fixtures, when `pnpm check` runs, then it exits 0 and still finishes in under 60 seconds (`fast-feedback` AC-6).
- **AC-9:** Given `pnpm test:int` with no `*.int.test.ts` files, when it runs, then it exits 0 and reports no tests.

**Verification procedure:** for AC-7 to AC-9, run each command and record its output. For AC-1, AC-3 and AC-6, also add a throwaway failing case once (a live `fetch`, a broken fixture, a failing `*.int.test.ts`) to confirm the failure is reported, then delete it.

## Decisions

Resolved with the product owner on 2026-12-06.

1. **Real pages later.** Seed with 3 synthetic fixtures now. The ten real captured pages come with `posting-extraction`, from a site list the product owner chooses.
2. **Playwright now**, configured with one offline smoke test, outside `pnpm check` and CI until the first web flow.
3. **Integration tier reserved.** `*.int.test.ts` and `pnpm test:int` exist now. The first real integration test comes with Docker Compose in `monorepo-bootstrap`.
4. **`packages/test-utils`** holds the shared test helpers. It is dev-only, and the loader uses Node `fs`, so it can't live in `packages/shared`.

## Dependencies

- `fast-feedback`: `pnpm check` gains the fixture tests and the network guard. It must stay under 60 seconds.
- `posting-extraction`: adds the ten captured fixtures and the extractor tests that read them.
- `page-fetching`: adds the capture script on top of the fetch layer.
- `watch-check`: its tests load pages through `loadFixture`.
- `monorepo-bootstrap`: adds Docker Compose, which enables the integration tier.
