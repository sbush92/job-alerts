---
status: implemented
phase: MVP
packages: [worker, shared]
---

# Posting extraction

## Problem

A watch check can only spot new jobs if it turns a fetched career page into a list of postings, each with a key that stays the same from one check to the next. Without a stable key, the diff either misses new jobs or alerts twice. See the plan's MVP row "Fetch page, extract postings, store them", the MVP phase scope "schema.org and selector extractors", the "Extraction order" row of the recommended stack, and the risk "Pages change layout and extraction silently fails".

## Scope

**In:**

- A pure `extract(page)` function in `apps/worker/src/extract/` that takes a fetched page body and its URL and returns postings. It never makes a request.
- Two MVP strategies, tried in the plan's order: schema.org `JobPosting` JSON-LD, then CSS-selector rules.
- CSS-selector rules defined in code, one per site, matched by the page's host (Decision 1).
- Normalising each posting: a clean title, an absolute `http(s)` URL and a stable `key`.
- The `Posting` Zod schema and the posting-key function in `packages/shared`.
- Telling "no postings on the page" apart from "the page could not be read" (Decision 2).
- Fixture tests: every fixture in `test-fixtures/careers-pages/` whose strategy is an MVP strategy extracts exactly its `expected.json`.

**Out (and where it goes instead):**

- Fetching, robots.txt, User-Agent, rate limits, ETag, _not modified_: `page-fetching`.
- Playwright rendering for JavaScript-built pages: v1 (plan: "Headless-browser rendering").
- Hiring-platform JSON feeds (Greenhouse, Lever, Ashby, Workable) and the `json-feed` strategy: v1 (plan: "Auto-detect common hiring platforms"). JSON fixtures are skipped by this spec's tests.
- LLM-assisted extraction: Later tier.
- schema.org microdata and RDFa (only JSON-LD is read): not planned for MVP; revisit in v1 if a watched page needs it.
- User-entered selectors on a watch: not planned for MVP. Rules live in code and are added with the `add-extractor` skill.
- Location, remote and seniority fields: v1 (plan: "Location, remote and seniority filters").
- Storing postings, diffing, the baseline and watch health: `watch-check`.
- Keyword rules: `keyword-matching`.
- Capturing real pages as fixtures: `page-fetching` (capture script), then `add-extractor` per site.
- Health alert emails when extraction breaks: v1 (plan: "Page-health alerts").

## Behaviour

### Interface

```ts
// packages/shared/src/posting.ts
postingSchema = z.strictObject({ key: z.string().min(1), title: z.string().min(1), url: httpUrl });
postingKey(url: string): string; // pure, isomorphic

// apps/worker/src/extract/index.ts
extract(page: { body: string; url: string; contentType: string }): ExtractResult;

type ExtractResult =
  | { ok: true; strategy: 'schema-org' | 'css-selectors'; postings: Posting[] }
  | { ok: false; reason: 'unsupported-page' | 'layout-changed'; message: string };
```

`extract` is synchronous, pure and deterministic: the same input always gives the same output. It never throws for bad page content; it returns `ok: false` instead.

### Strategy order

1. **schema-org:** read every `<script type="application/ld+json">` block. Accept a top-level object, an array, or an `@graph` array. A node is a posting when its `@type` is `JobPosting` or an array containing `JobPosting`. Take `title` and `url`. A block that is not valid JSON is skipped and the other blocks are still read. If this yields at least 1 posting, use it and stop.
2. **css-selectors:** find the rule for the page's host (exact match on the URL's hostname). A rule names a `list` selector (the container), an `item` selector, and selectors for the title and the link inside each item. If the `list` selector matches nothing, return `layout-changed`. If it matches and contains no items, return `ok: true` with 0 postings (a genuinely empty careers page).
3. Otherwise return `unsupported-page`.

Postings are returned in page order. The two strategies are never merged.

### Normalising

- **Title:** HTML entities decoded, runs of whitespace (including line breaks) collapsed to one space, trimmed. Unicode is kept as is.
- **URL:** resolved against the page URL (or the page's `<base href>` when present). Only `http:` and `https:` are kept. An item with no link, an empty title, or a `javascript:`, `mailto:` or `tel:` link is dropped.
- **Key:** `postingKey(url)`. It lowercases the scheme and host, drops the fragment, the default port, `utm_*` query parameters and a trailing slash on the path, and sorts the remaining query parameters. The title is not part of the key, so a retitled posting is not new (Decision 3).
- **Duplicates on one page:** when two postings share a key, the first one is kept.

### Data

No database change. `watch-check` stores `key`, `title` and `url` as it already specifies.

## Acceptance criteria

Test file: `apps/worker/src/extract/extract.test.ts` unless stated. Pages come from `test-fixtures/careers-pages/` via `loadFixture`; the test-writer adds the synthetic fixtures named below. No network.

### Fixtures

- **AC-1:** Given every fixture whose `strategy` is `schema-org` or `css-selectors`, when `extract` runs on its body and URL, then the result is `ok: true`, its `strategy` equals the fixture's `strategy`, and its postings' `title` and `url` equal `expected.json` exactly, in order.
- **AC-2:** Given any fixture, when `extract` runs on it, then every returned posting passes `postingSchema`, and no two postings share a `key`.

### schema.org JSON-LD

- **AC-3:** Given `synthetic-schema-org-jobposting` (3 `JobPosting` blocks and 1 `Organization` block), when extracted, then exactly **3** postings are returned and their relative URLs are resolved against the page URL.
- **AC-4:** Given a page whose JSON-LD holds `JobPosting` nodes inside an `@graph` array, and a node whose `@type` is `["JobPosting"]`, when extracted, then every one of those nodes is returned as a posting. (New fixture `synthetic-schema-org-graph`.)
- **AC-5:** Given a page with 1 malformed JSON-LD block and 2 valid `JobPosting` blocks, when extracted, then `ok` is true and **2** postings are returned.
- **AC-6:** Given a page whose JSON-LD has 0 `JobPosting` nodes and whose host has a CSS rule, when extracted, then `strategy` is `css-selectors`.

### CSS selectors

- **AC-7:** Given `synthetic-css-job-list`, when extracted, then **4** postings are returned, and the nav, aside and footer links are not among them.
- **AC-8:** Given `synthetic-empty-careers` (the list container is present and empty), when extracted, then the result is `ok: true` with **0** postings.
- **AC-9:** Given a page whose host has a CSS rule but whose `list` selector matches nothing, when extracted, then the result is `ok: false` with reason `layout-changed`. (New fixture `synthetic-css-layout-changed`.)

### Failure paths

- **AC-10:** Given a page with no `JobPosting` JSON-LD and no CSS rule for its host, when extracted, then the result is `ok: false` with reason `unsupported-page`.
- **AC-11:** Given an empty body, a body that is not HTML, or HTML truncated mid-tag, when extracted, then `extract` does not throw and returns either `ok: true` or `ok: false`, never an exception.
- **AC-12:** Given the network guard is active, when `extract` runs on any fixture, then no request is made (the network guard records **0** attempts).

### Normalising

- **AC-13:** Given titles with HTML entities, repeated spaces and line breaks, when extracted, then each title is decoded, collapsed to single spaces and trimmed (for example `"  Frontend   Engineer\n"` becomes `"Frontend Engineer"` and `QA &amp; Release Lead` becomes `QA & Release Lead`).
- **AC-14:** Given items whose link is missing, empty, `javascript:`, `mailto:` or `tel:`, or whose title is empty after trimming, when extracted, then those items are dropped and the other postings are returned.
- **AC-15:** Given the same posting linked twice on one page, when extracted, then it is returned **once**, at the position of its first appearance.
- **AC-16:** Given the same fixture, when `extract` runs twice, then both results are deeply equal.

### Posting key

Test file: `packages/shared/src/posting.test.ts` (table-driven).

- **AC-17:** Given URLs that differ only by scheme or host case, fragment, default port, `utm_*` parameters, a trailing slash or query-parameter order, when `postingKey` runs on each, then they all give the **same** key.
- **AC-18:** Given URLs that differ by path, by a non-tracking query parameter value (for example `?id=1` and `?id=2`), or by path case, when `postingKey` runs on each, then they give **different** keys.
- **AC-19:** Given a posting whose title changes but whose URL does not, when its key is computed before and after, then the key is the same.

## Decisions

Resolved with the product owner on 2026-12-09.

1. **CSS-selector rules live in code:** a typed array in `apps/worker/src/extract/rules.ts`, one entry per site, matched by exact hostname, added through `add-extractor`. No per-watch selector column and no migration.
2. **`ok: false` is a failed check in `watch-check`,** like a fetch failure: `consecutiveFailures` + 1, `lastError` set to the `message`, no posting changes, 0 emails, `failing` after 3. Added to `watch-check` as AC-27.
3. **The key is the normalised URL.** A rule may list extra query parameters to drop, for a site that puts a session ID or a changing parameter in its job links.
4. **schema.org JSON-LD is MVP,** as the plan's MVP phase scope says.
5. **`cheerio` is added to `apps/worker`** as the HTML parser for both strategies.
6. **Postings with no URL are dropped** (AC-14).

## Dependencies

- `watch-check` (approved): consumes `Posting[]` and the stable `key`. Decision 2 adds an extraction-failure path to it (AC-27); per its Decision 5, that interface change updates its tests in the same PR.
- `page-fetching`: supplies `body`, final `url` (after redirects) and `contentType`. Only HTML bodies are extracted in MVP.
- `test-pyramid`: fixture format and `loadFixture`.
- `skills`: `add-extractor` is unblocked once this spec is implemented (its step 1 gate).
