---
name: add-extractor
description: Add or fix the extractor for a career-page layout, fixture first, then a failing test, then the code. Use when a new career page or hiring platform needs parsing, or an extractor returns wrong postings.
---

# add-extractor

Purpose: make one career-page layout extract correct postings, proved by a saved fixture and a test that fails before the fix.

## Read first

- `AGENTS.md` at the repo root.
- `apps/worker/AGENTS.md`: extraction order, scraping safety and testing rules.
- `docs/testing.md`: fixture format, "Adding a fixture" and "Fixing a parser".
- The approved `posting-extraction` spec, once it exists, for the `Posting` type and extractor interfaces.

## Checklist

1. Gate: check that the extraction code exists (the `extract` directory under apps/worker/src, with one module per strategy). If it does not, stop: `posting-extraction` must be implemented first.
2. Check the site's terms and `robots.txt` before saving any page. Check: neither forbids automated access to this page. If either does, stop.
3. Add or refresh the fixture before any code, in `test-fixtures/careers-pages/<slug>/` (kebab-case slug named after the site) with `fixture.json`, the page body and `expected.json`. For a refresh, update `capturedAt` and `expected.json`. Write `expected.json` by reading the page, never by running the extractor. Remove personal data only, and note it in `notes`. Check: `pnpm exec vitest run packages/test-utils` passes.
4. Write a failing test that loads the fixture with `loadFixture` from `@job-alerts/test-utils` and compares the extractor's output to `expected`. Name it after its spec criterion (`AC-n: ...`). Check: `pnpm exec vitest run --project worker extract` fails, for the right reason (wrong or missing postings, not a typo).
5. Pick the cheapest strategy that works, in the order from `apps/worker/AGENTS.md`: hiring-platform JSON feed, then schema.org `JobPosting`, then CSS selectors. Do not build the LLM strategy; it is a later tier. Set `strategy` in `fixture.json` to the one you chose.
6. Implement the extractor change in the matching strategy module. Do not add a request path: extraction reads a page body and never fetches. Check: the new test passes.
7. Check that every other fixture still passes: `pnpm exec vitest run --project worker extract`.
8. Run `pnpm check`. Check: exit code 0.

## Stop and report if

- The extraction code does not exist yet (step 1). Say so and name `posting-extraction`.
- The site's terms or `robots.txt` forbid it.
- The fix would need a live request in a test. Tests never use a live URL; no network, only fixtures.
- An existing fixture or its `expected.json` looks wrong. Report it; do not change it to make a test pass.
- The same failure survives three attempts.

## Report

Reply in this format:

```markdown
## add-extractor: <site or slug>

### Files changed

- <path>: <what changed>

### Commands run

- `<command>` → <result>

### Needs human review

- The fixture (source, capture date, terms and robots.txt check) and the strategy chosen. (or "None")

### Stopped / reason

- <stop reason> (or "None")
```
