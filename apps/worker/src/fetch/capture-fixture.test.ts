import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkFixture } from '@job-alerts/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { captureFixture } from './capture-fixture.ts';
import { createPageFetcher } from './fetch-page.ts';

const PAGE =
  '<!doctype html><html><body><h1>Careers</h1><ul><li><a href="/jobs/1">Engineer</a></li></ul></body></html>';
const NOW = Date.parse('2026-12-10T15:30:00Z');

let server: http.Server;
let origin: string;
let root: string;

beforeEach(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/old-careers') {
      res.writeHead(301, { location: '/careers' }).end();
    } else if (req.url === '/careers') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE);
    } else {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  root = mkdtempSync(join(tmpdir(), 'capture-fixture-'));
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
});

/**
 * Fake clock, as in fetch-page.test.ts: a sleep with an AbortSignal is a deadline timer that stays
 * pending and rejects when aborted; a sleep without one is a per-host gap wait that moves the
 * clock forward and resolves at once.
 */
function localFetcher() {
  let current = NOW;
  return createPageFetcher({
    botInfoUrl: 'https://github.com/example/job-alerts#readme',
    now: () => current,
    sleep: (ms: number, signal?: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason as Error);
        if (!signal) {
          current += Math.max(0, ms);
          return resolve();
        }
        signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
      }),
    allowLocal: true,
  }).fetchPage;
}

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')) as unknown;

describe('page-fetching', () => {
  it('AC-25: captureFixture writes page.html, fixture.json and a stub expected.json that pass the fixture check', async () => {
    await captureFixture({
      url: `${origin}/old-careers`,
      name: 'acme-careers',
      strategy: 'css-selectors',
      root,
      fetchPage: localFetcher(),
      now: () => NOW,
    });

    const dir = join(root, 'acme-careers');
    expect(readFileSync(join(dir, 'page.html'), 'utf8')).toBe(PAGE);

    const meta = readJson(join(dir, 'fixture.json')) as Record<string, unknown>;
    expect(meta).toMatchObject({
      source: 'captured',
      url: `${origin}/careers`,
      capturedAt: '2026-12-10',
      contentType: 'text/html',
      strategy: 'css-selectors',
    });
    expect(meta.notes).toEqual(expect.stringContaining('expected.json'));

    expect(readJson(join(dir, 'expected.json'))).toEqual({ postings: [] });
    expect(checkFixture('acme-careers', root)).toEqual([]);
  });

  it('AC-25: a page that fails to fetch throws an error naming the reason and writes nothing', async () => {
    await expect(
      // Wrapped so a synchronous throw counts as a rejection too.
      Promise.resolve().then(() =>
        captureFixture({
          url: `${origin}/missing`,
          name: 'acme-missing',
          strategy: 'css-selectors',
          root,
          fetchPage: localFetcher(),
          now: () => NOW,
        }),
      ),
    ).rejects.toThrow(/http-4xx/);
    expect(existsSync(join(root, 'acme-missing', 'page.html'))).toBe(false);
  });

  it('AC-25: a name that is not kebab-case is rejected', async () => {
    await expect(
      // Wrapped so a synchronous throw counts as a rejection too.
      Promise.resolve().then(() =>
        captureFixture({
          url: `${origin}/careers`,
          name: 'Acme Careers',
          strategy: 'css-selectors',
          root,
          fetchPage: localFetcher(),
          now: () => NOW,
        }),
      ),
    ).rejects.toThrow();
    expect(existsSync(join(root, 'Acme Careers'))).toBe(false);
  });
});
