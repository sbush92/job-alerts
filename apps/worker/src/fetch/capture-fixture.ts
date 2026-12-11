import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FetchPage } from './types.ts';

/** The fixture strategies of docs/testing.md (checked by `checkFixture` in test-utils). */
export const FIXTURE_STRATEGIES = ['json-feed', 'schema-org', 'css-selectors'] as const;
export type FixtureStrategy = (typeof FIXTURE_STRATEGIES)[number];

const KEBAB_CASE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function isFixtureStrategy(value: string): value is FixtureStrategy {
  return (FIXTURE_STRATEGIES as readonly string[]).includes(value);
}

export interface CaptureFixtureOptions {
  url: string;
  /** Kebab-case fixture name, usually the site: `acme-greenhouse`. */
  name: string;
  strategy: FixtureStrategy;
  /** Folder that holds the fixtures, normally `test-fixtures/careers-pages`. */
  root: string;
  /** The worker's fetcher, so the capture obeys robots.txt, User-Agent and rate limit. */
  fetchPage: FetchPage;
  now: () => number;
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/**
 * Save one live page as a fixture in the format of docs/testing.md: `page.html`, `fixture.json`
 * and a stub `expected.json` (kept if it already exists, so a refresh keeps the human's work).
 * Throws, writing nothing, when the name is invalid or the page can't be fetched.
 */
export async function captureFixture(options: CaptureFixtureOptions): Promise<string> {
  const { url, name, strategy, root, fetchPage, now } = options;
  if (!KEBAB_CASE.test(name)) {
    throw new Error(`Fixture name "${name}" must be kebab-case, for example acme-greenhouse.`);
  }
  if (!isFixtureStrategy(strategy)) {
    throw new Error(`Strategy must be one of ${FIXTURE_STRATEGIES.join(', ')}.`);
  }

  const result = await fetchPage({
    url,
    validators: { etag: null, lastModified: null, contentHash: null },
  });
  if (result.kind === 'failed') {
    throw new Error(`Capture failed (${result.reason}): ${result.message}`);
  }
  if (result.kind === 'not-modified') {
    throw new Error(
      'Capture failed: the server answered not-modified to an unconditional request.',
    );
  }

  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'page.html'), result.body);
  writeFileSync(
    join(dir, 'fixture.json'),
    json({
      source: 'captured',
      url: result.url,
      capturedAt: new Date(now()).toISOString().slice(0, 10),
      // Fixtures store HTML as text/html; XHTML pages are saved the same way.
      contentType: 'text/html',
      strategy,
      notes:
        'Captured with pnpm fixture:capture. expected.json still needs filling in by reading the page.',
    }),
  );
  const expectedPath = join(dir, 'expected.json');
  if (!existsSync(expectedPath)) writeFileSync(expectedPath, json({ postings: [] }));
  return dir;
}
