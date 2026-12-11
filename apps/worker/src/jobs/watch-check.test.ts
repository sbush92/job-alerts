import { loadFixture } from '@job-alerts/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { extract, type ExtractResult, type Page } from '../extract/index.ts';
import type { FetchFailure, FetchPage, FetchResult, Validators } from '../fetch/types.ts';
import type { MatchPosting } from '../match/types.ts';
import type { Logger } from '../registry.ts';
import { createMemoryStore, type StoredPosting } from '../store/memory-store.ts';
import type { WatchForCheck } from '../store/types.ts';
import { processWatchCheck } from './watch-check.ts';

// The watch-check job (docs/specs/watch-check.md), part 4: baseline, not modified, failures,
// health and pause. Fetch is a fake serving saved pages from test-fixtures/careers-pages, the
// store is the in-memory one, and extraction is the real extractor unless a test says otherwise.

const WATCH_ID = '0194f3a2-7c1e-7b52-9d4a-3f6e8a1b2c3d';
const T0 = new Date('2026-12-01T10:00:00.000Z');
const NOW = new Date('2026-12-02T10:00:00.000Z');
const LATER = new Date('2026-12-02T11:00:00.000Z');

const NO_VALIDATORS: Validators = { etag: null, lastModified: null, contentHash: null };
const OLD_VALIDATORS: Validators = { etag: '"v1"', lastModified: null, contentHash: 'sha256:old' };
const NEW_VALIDATORS: Validators = { etag: '"v2"', lastModified: null, contentHash: 'sha256:new' };

const JOBS = 'synthetic-schema-org-jobposting';
const EMPTY = 'synthetic-empty-careers';
const LAYOUT_CHANGED = 'synthetic-css-layout-changed';

/** A watch that has never had a successful check. */
const fresh = (values: Partial<WatchForCheck> = {}): WatchForCheck => ({
  id: WATCH_ID,
  userId: '0194f3a2-7c1e-7b52-9d4a-3f6e8a1b0001',
  url: loadFixture(JOBS).meta.url,
  includeKeywords: ['engineer'],
  excludeKeywords: [],
  pausedAt: null,
  validators: NO_VALIDATORS,
  status: 'ok',
  baselinedAt: null,
  lastCheckedAt: null,
  lastSucceededAt: null,
  lastChangedAt: null,
  lastPostingCount: null,
  consecutiveFailures: 0,
  lastError: null,
  ...values,
});

/** A watch baselined at T0 with the JOBS page's postings stored. */
const baselined = (values: Partial<WatchForCheck> = {}): WatchForCheck =>
  fresh({
    validators: OLD_VALIDATORS,
    baselinedAt: T0,
    lastCheckedAt: T0,
    lastSucceededAt: T0,
    lastChangedAt: T0,
    lastPostingCount: loadFixture(JOBS).expected.length,
    ...values,
  });

const storedJobs = (): StoredPosting[] =>
  loadFixture(JOBS).expected.map(({ title, url }) => ({
    watchId: WATCH_ID,
    key: url,
    title,
    url,
    firstSeenAt: T0,
    lastSeenAt: T0,
  }));

const fetched = (slug: string): FetchResult => {
  const page = loadFixture(slug);
  return {
    kind: 'fetched',
    body: page.body,
    url: page.meta.url,
    contentType: page.meta.contentType,
    validators: NEW_VALIDATORS,
  };
};
const notModified = (): FetchResult => ({ kind: 'not-modified', validators: NEW_VALIDATORS });
const failed = (
  reason: FetchFailure = 'network',
  message = 'connect ECONNREFUSED',
): FetchResult => ({ kind: 'failed', reason, message });

const silentLogger = (): Logger => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
});

/** Each run answers the fetch with the next queued result, at the given time. */
function setup(
  watch: WatchForCheck,
  results: FetchResult[],
  options: { postings?: StoredPosting[]; extract?: (page: Page) => ExtractResult } = {},
) {
  const store = createMemoryStore({ watches: [watch], postings: options.postings ?? [] });
  const fetchPage = vi.fn<FetchPage>(async () => {
    const next = results.shift();
    if (!next) throw new Error('no fetch result queued');
    return next;
  });
  const extractSpy = vi.fn(options.extract ?? extract);
  const match = vi.fn<MatchPosting>(() => ({ matches: false, matchedKeywords: [] }));
  let now = NOW;
  const deps = {
    store,
    fetchPage,
    extract: extractSpy,
    match,
    clock: () => now,
    logger: silentLogger(),
  };
  const run = (at: Date = NOW) => {
    now = at;
    return processWatchCheck({ watchId: WATCH_ID }, deps);
  };
  const state = () => store.snapshot();
  const watchState = () => state().watches.find((w) => w.id === WATCH_ID)!;
  return { run, state, watchState, fetchPage, extract: extractSpy };
}

describe('watch-check', () => {
  describe('baseline', () => {
    it('AC-1: the first successful check stores all N postings, sets baselinedAt and records 0 alerts', async () => {
      const page = loadFixture(JOBS);
      const { run, state, watchState } = setup(fresh(), [fetched(JOBS)]);

      await run();

      expect(state().postings).toHaveLength(page.expected.length);
      expect(state().postings.map(({ title, url }) => ({ title, url }))).toEqual(page.expected);
      for (const p of state().postings) {
        expect(p).toMatchObject({ watchId: WATCH_ID, firstSeenAt: NOW, lastSeenAt: NOW });
      }
      expect(watchState().baselinedAt).toEqual(NOW);
      expect(watchState().lastPostingCount).toBe(page.expected.length);
      expect(state().alerts).toEqual([]);
    });

    it('AC-3: when the first check fails, baselinedAt stays empty and the next successful check is the baseline', async () => {
      const page = loadFixture(JOBS);
      const { run, state, watchState } = setup(fresh(), [failed(), fetched(JOBS)]);

      await run();
      expect(watchState().baselinedAt).toBeNull();
      expect(state().postings).toEqual([]);

      await run(LATER);
      expect(watchState().baselinedAt).toEqual(LATER);
      expect(state().postings).toHaveLength(page.expected.length);
      expect(state().alerts).toEqual([]);
    });

    it('AC-23: when the first successful check extracts 0 postings, status is ok and lastPostingCount is 0', async () => {
      const { run, state, watchState } = setup(fresh(), [fetched(EMPTY)]);

      await run();

      expect(watchState()).toMatchObject({ status: 'ok', lastPostingCount: 0, baselinedAt: NOW });
      expect(state().postings).toEqual([]);
    });

    it('watch-check core: a watch with no baseline is fetched without validators', async () => {
      const { run, fetchPage } = setup(fresh({ validators: OLD_VALIDATORS }), [fetched(JOBS)]);

      await run();

      expect(fetchPage).toHaveBeenCalledWith({ url: fresh().url, validators: NO_VALIDATORS });
    });
  });

  describe('no change', () => {
    it('AC-4: when the fetch reports not modified, extraction does not run, no rows change, lastCheckedAt moves and lastChangedAt does not', async () => {
      const { run, state, watchState, fetchPage, extract } = setup(baselined(), [notModified()], {
        postings: storedJobs(),
      });
      const before = state();

      await run();

      expect(fetchPage).toHaveBeenCalledWith({ url: fresh().url, validators: OLD_VALIDATORS });
      expect(extract).not.toHaveBeenCalled();
      expect(state().postings).toEqual(before.postings);
      expect(state().alerts).toEqual([]);
      expect(watchState().lastCheckedAt).toEqual(NOW);
      expect(watchState().lastChangedAt).toEqual(T0);
      expect(watchState().validators).toEqual(NEW_VALIDATORS);
    });
  });

  describe('failures', () => {
    it.each<FetchFailure>(['network', 'timeout', 'http-4xx', 'http-5xx', 'robots-disallowed'])(
      'AC-13: a %s fetch failure changes no postings, records 0 alerts, adds 1 failure, records lastError and does not throw',
      async (reason) => {
        const message = `fetch failed: ${reason}`;
        const watch = baselined({ consecutiveFailures: 1, lastError: 'earlier' });
        const { run, state, watchState, extract } = setup(watch, [failed(reason, message)], {
          postings: storedJobs(),
        });
        const before = state();

        await expect(run()).resolves.toBeUndefined();

        expect(extract).not.toHaveBeenCalled();
        expect(state().postings).toEqual(before.postings);
        expect(state().alerts).toEqual([]);
        expect(watchState().consecutiveFailures).toBe(2);
        expect(watchState().lastError).toContain(message);
        expect(watchState().validators).toEqual(OLD_VALIDATORS);
      },
    );

    it('AC-14: the 3rd consecutive failed check sets status to failing, the 2nd does not', async () => {
      const { run, watchState } = setup(baselined(), [failed(), failed(), failed()]);

      await run();
      await run();
      expect(watchState()).toMatchObject({ status: 'ok', consecutiveFailures: 2 });

      await run();
      expect(watchState()).toMatchObject({ status: 'failing', consecutiveFailures: 3 });
    });

    it('AC-15: when a failing watch has a successful check, status is ok, failures are reset and lastError is cleared', async () => {
      const watch = baselined({ status: 'failing', consecutiveFailures: 4, lastError: 'timeout' });
      const { run, watchState } = setup(watch, [fetched(JOBS)], { postings: storedJobs() });

      await run();

      expect(watchState()).toMatchObject({ status: 'ok', consecutiveFailures: 0, lastError: null });
    });

    it('AC-16: when a page that had postings extracts 0, stored postings are kept, 0 alerts are recorded and status is empty', async () => {
      const { run, state, watchState } = setup(baselined(), [fetched(EMPTY)], {
        postings: storedJobs(),
      });
      const before = state();

      await run();

      expect(state().postings).toEqual(before.postings);
      expect(state().alerts).toEqual([]);
      expect(watchState().status).toBe('empty');
    });

    it('AC-27: a layout-changed extraction is a failed check: no postings change, lastError is its message, lastSucceededAt and validators are unchanged', async () => {
      const page = loadFixture(LAYOUT_CHANGED);
      const result = extract({
        body: page.body,
        url: page.meta.url,
        contentType: page.meta.contentType,
      });
      if (result.ok) throw new Error(`${LAYOUT_CHANGED} should not extract`);
      const { run, state, watchState } = setup(baselined(), [fetched(LAYOUT_CHANGED)], {
        postings: storedJobs(),
      });
      const before = state();

      await expect(run()).resolves.toBeUndefined();

      expect(state().postings).toEqual(before.postings);
      expect(state().alerts).toEqual([]);
      expect(watchState()).toMatchObject({
        consecutiveFailures: 1,
        lastError: result.message,
        lastSucceededAt: T0,
        lastCheckedAt: NOW,
        validators: OLD_VALIDATORS,
      });
    });

    it('AC-27: an unsupported page on a watch with no baseline stores nothing and leaves baselinedAt empty', async () => {
      const message = 'no schema.org JobPosting and no CSS rule for careers.example.com';
      const { run, state, watchState } = setup(fresh(), [fetched(JOBS)], {
        extract: () => ({ ok: false, reason: 'unsupported-page', message }),
      });

      await run();

      expect(state().postings).toEqual([]);
      expect(watchState()).toMatchObject({
        baselinedAt: null,
        consecutiveFailures: 1,
        lastError: message,
        lastSucceededAt: null,
        lastPostingCount: null,
      });
    });

    it('AC-27: 3 consecutive extraction failures set status to failing', async () => {
      const { run, watchState } = setup(baselined({ consecutiveFailures: 2 }), [
        fetched(LAYOUT_CHANGED),
      ]);

      await run();

      expect(watchState()).toMatchObject({ status: 'failing', consecutiveFailures: 3 });
    });
  });

  describe('health timestamps and counts', () => {
    it('AC-20: a failed check updates lastCheckedAt and leaves lastSucceededAt unchanged', async () => {
      const { run, watchState } = setup(baselined(), [failed()]);

      await run();

      expect(watchState()).toMatchObject({ lastCheckedAt: NOW, lastSucceededAt: T0 });
    });

    it.each([
      ['a successful check', fetched(JOBS)],
      ['a not-modified check', notModified()],
    ])('AC-20: %s updates lastCheckedAt and lastSucceededAt', async (_, result) => {
      const { run, watchState } = setup(baselined(), [result], { postings: storedJobs() });

      await run();

      expect(watchState()).toMatchObject({ lastCheckedAt: NOW, lastSucceededAt: NOW });
    });

    it('AC-21: an empty watch stays empty with its count while pages are empty, then becomes ok with the new count', async () => {
      const watch = baselined({ status: 'empty', lastPostingCount: 3 });
      const { run, watchState } = setup(watch, [fetched(EMPTY), fetched('synthetic-css-job-list')]);

      await run();
      expect(watchState()).toMatchObject({ status: 'empty', lastPostingCount: 3 });

      await run(LATER);
      expect(watchState()).toMatchObject({
        status: 'ok',
        lastPostingCount: loadFixture('synthetic-css-job-list').expected.length,
      });
    });

    it('AC-22: when a failing watch reports not modified, status is ok, failures are reset and lastError is cleared', async () => {
      const watch = baselined({ status: 'failing', consecutiveFailures: 3, lastError: 'timeout' });
      const { run, watchState } = setup(watch, [notModified()]);

      await run();

      expect(watchState()).toMatchObject({ status: 'ok', consecutiveFailures: 0, lastError: null });
    });

    it('watch-check core: not modified leaves an empty watch empty', async () => {
      const { run, watchState } = setup(baselined({ status: 'empty' }), [notModified()]);

      await run();

      expect(watchState().status).toBe('empty');
    });

    it('watch-check core: a baselined check updates lastSeenAt of stored postings found again and adds no rows', async () => {
      const { run, state, watchState } = setup(baselined(), [fetched(JOBS)], {
        postings: storedJobs(),
      });

      await run();

      expect(state().postings).toHaveLength(storedJobs().length);
      for (const p of state().postings)
        expect(p).toMatchObject({ firstSeenAt: T0, lastSeenAt: NOW });
      expect(state().alerts).toEqual([]);
      expect(watchState().validators).toEqual(NEW_VALIDATORS);
    });
  });

  describe('paused', () => {
    it('AC-17: a paused watch is not fetched and no watch, posting or alert data changes', async () => {
      const { run, state, fetchPage } = setup(baselined({ pausedAt: T0 }), [fetched(JOBS)], {
        postings: storedJobs(),
      });
      const before = state();

      await run();

      expect(fetchPage).not.toHaveBeenCalled();
      expect(state()).toEqual(before);
    });

    it('watch-check core: a deleted watch is not fetched and the job completes', async () => {
      const { fetchPage } = setup(baselined(), [fetched(JOBS)]);
      const store = createMemoryStore({ watches: [], postings: [] });
      const deps = {
        store,
        fetchPage,
        extract,
        match: vi.fn<MatchPosting>(),
        clock: () => NOW,
        logger: silentLogger(),
      };

      await expect(processWatchCheck({ watchId: WATCH_ID }, deps)).resolves.toBeUndefined();
      expect(fetchPage).not.toHaveBeenCalled();
    });
  });
});
