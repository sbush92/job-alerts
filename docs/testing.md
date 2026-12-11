# Testing

How to test a change at the right level. Spec: [`test-pyramid`](specs/test-pyramid.md).

## Tiers

| Tier        | Files                           | Command         | Runs in                         | May use                                        |
| ----------- | ------------------------------- | --------------- | ------------------------------- | ---------------------------------------------- |
| Unit        | `*.test.ts` next to the code    | `pnpm test`     | `pnpm check`, pre-commit and CI | Mocks only. No network, DB, Redis or real time |
| Fixture     | `*.test.ts` that load a fixture | `pnpm test`     | `pnpm check`, pre-commit and CI | Files in `test-fixtures/`. No network          |
| Integration | `*.int.test.ts`                 | `pnpm test:int` | CI `integration` job            | Local Postgres and Redis (Docker)              |
| End-to-end  | `e2e/**/*.e2e.ts` (Playwright)  | `pnpm test:e2e` | CI `e2e` job                    | A local web app with a mocked or seeded API    |

Pick the lowest tier that can prove the acceptance criterion. Most criteria are unit or fixture tests. Use integration tests for behaviour that depends on real Postgres or Redis, such as unique constraints or BullMQ retries. Use end-to-end tests only for focused user flows: sign-in, add a watch, pause and delete.

Narrowest first:

```bash
pnpm exec vitest run packages/test-utils/src/fixtures.test.ts   # one file
pnpm exec vitest run --project worker                          # one package
pnpm test                                                      # unit + fixture tiers
pnpm test:int                                                  # needs docker compose up -d --wait (Postgres + Redis)
pnpm exec playwright install chromium                          # once per machine
pnpm test:e2e                                                  # Playwright
```

## Integration tests

1. `cp .env.example .env` (once), then `docker compose up -d --wait`.
2. `pnpm test:int`. A global setup (`vitest.int.setup.ts`) drops and recreates a separate database named `<dev database>_test`, runs the migrations on it, and hands its URL to tests with `inject('databaseUrl')` (also `inject('devDatabaseName')` and `inject('redisUrl')`). It never touches the dev database named in `.env`.
3. The container Postgres listens on host port 5433, so a Postgres installed locally on 5432 doesn't clash. Set `POSTGRES_PORT` (and the port in `DATABASE_URL`) to change it.

## No network in unit and fixture tests

The root `vitest.config.ts` loads a network guard (`packages/test-utils/src/network-guard.ts`) before every unit and fixture test. Any `fetch`, HTTP request or TCP connection to a host other than `localhost` or `127.0.0.1` throws `NetworkAccessBlockedError`. If you hit it, mock the call (for example `vi.stubGlobal('fetch', …)`) or load a fixture. Don't work around the guard. Integration tests run without it, so they can reach local Docker services.

Each package is its own Vitest project, found automatically under `apps/*` and `packages/*`. It inherits the root config. A file that needs a browser-like environment can opt in with a `// @vitest-environment jsdom` comment at the top.

## Career-page fixtures

Saved pages live in `test-fixtures/careers-pages/<slug>/`:

| File            | Contents                                                                                                    |
| --------------- | ----------------------------------------------------------------------------------------------------------- |
| `fixture.json`  | `source`, `url`, `capturedAt`, `contentType`, `strategy`, optional `notes`                                  |
| `page.html`     | The saved response body (`page.json` when `contentType` is JSON)                                            |
| `expected.json` | `{ "postings": [{ "title", "url" }] }`: what a correct extractor returns, in page order, with absolute URLs |

- `source`: `synthetic` (hand-written, `example.com` URLs) or `captured` (saved from a real page, real URL kept).
- `strategy`: the extraction strategy that should handle the page first: `json-feed`, `schema-org` or `css-selectors`.
- Slugs are kebab-case. Captured pages are named after the site, for example `acme-greenhouse`.

Load them in tests through `@job-alerts/test-utils`:

```ts
import { listFixtures, loadFixture } from '@job-alerts/test-utils';

const page = loadFixture('synthetic-css-job-list');
const result = extract({ body: page.body, url: page.meta.url, contentType: page.meta.contentType });
expect(result.ok && result.postings.map(({ title, url }) => ({ title, url }))).toEqual(
  page.expected,
);
```

`packages/test-utils/src/fixtures.test.ts` checks every fixture directory in `pnpm check`. A missing file, invalid metadata, a body that doesn't match `contentType`, or an expected posting without a title or an absolute URL fails the check and names the fixture.

### Adding a fixture

1. Create the directory with all three files. Don't hand-edit a captured `page.html` except to remove personal data, and say so in `notes`.
2. Write `expected.json` by reading the page, not by running the extractor. The fixture is only useful if it is independent of the code under test.
3. Run `pnpm exec vitest run packages/test-utils` to validate it.

Capturing a real page means a live request. Check the site's terms and `robots.txt` first. Capture with `pnpm fixture:capture <url> <name> <strategy>` (needs `BOT_INFO_URL`, see `.env.example`). It fetches through the worker's `fetchPage`, so it obeys the same robots.txt, User-Agent and rate-limit rules, and writes `page.html`, `fixture.json` and a stub `expected.json` with no postings (an existing `expected.json` is kept). Then write `expected.json` by reading the page.

### Fixing a parser

1. Add or refresh the fixture for the broken page. For a refresh, update `capturedAt` and `expected.json`.
2. Write a failing extractor test that loads it.
3. Fix the parser until the test passes, then run `pnpm check`. Every other fixture must still pass.

Never point a test at a live URL to debug a parser.
