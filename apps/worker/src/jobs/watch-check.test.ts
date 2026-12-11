import { loadFixture } from '@job-alerts/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { extract, type ExtractResult, type Page } from '../extract/index.ts';
import type { FetchFailure, FetchPage, FetchResult, Validators } from '../fetch/types.ts';
import type { Keywords, MatchPosting } from '../match/types.ts';
import type { DeliverAlerts, DeliverAlertsInput } from '../notify/types.ts';
import type { Logger } from '../registry.ts';
import { createMemoryStore, type StoredAlert, type StoredPosting } from '../store/memory-store.ts';
import type { WatchForCheck } from '../store/types.ts';
import { processSendAlerts } from './send-alerts.ts';
import { processWatchCheck } from './watch-check.ts';

// The watch-check job (docs/specs/watch-check.md): baseline, not modified, failures, health,
// pause, new postings, matching, duplicates and the alert outbox. Fetch is a fake serving saved
// pages from test-fixtures/careers-pages, the store is the in-memory one, and extraction is the
// real extractor unless a test says otherwise. Emails are counted by running the send-alerts job
// for every job the fake queue holds, with a fake email sender.

const WATCH_ID = '0194f3a2-7c1e-7b52-9d4a-3f6e8a1b2c3d';
const OWNER_ID = '0194f3a2-7c1e-7b52-9d4a-3f6e8a1b0001';
const OWNER_EMAIL = 'owner@example.com';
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
  userId: OWNER_ID,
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

/** The JOBS page's postings, in page order. Their keys are their URLs. */
const [SENIOR, DESIGNER, DATA] = loadFixture(JOBS).expected as [
  { title: string; url: string },
  { title: string; url: string },
  { title: string; url: string },
];

/** JOBS postings stored at T0: all of them, or only those `keep` accepts. */
const storedJobs = (keep: (p: { title: string; url: string }) => boolean = () => true) =>
  loadFixture(JOBS)
    .expected.filter(keep)
    .map(({ title, url }): StoredPosting => ({
      watchId: WATCH_ID,
      key: url,
      title,
      url,
      firstSeenAt: T0,
      lastSeenAt: T0,
    }));

/** Every JOBS posting except `missing`, which the next check of the JOBS page finds as new. */
const storedJobsExcept = (...missing: { url: string }[]) =>
  storedJobs((p) => !missing.some((m) => m.url === p.url));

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

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasWord = (title: string, keyword: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(keyword)}(?![\\p{L}\\p{N}])`, 'iu').test(title);

/**
 * A stand-in for `matchPosting` (keyword-matching): whole words, any case. Matches when an include
 * keyword is in the title (or none are set) and no exclude keyword is.
 */
const fakeMatch: MatchPosting = ({ title }, { include, exclude }: Keywords) => {
  const matched = include.filter((k) => hasWord(title, k));
  const matches =
    (include.length === 0 || matched.length > 0) && !exclude.some((k) => hasWord(title, k));
  return { matches, matchedKeywords: matches ? matched : [] };
};

/** A send-alerts queue that, like BullMQ's deduplication by watch id, holds one job per watch. */
function fakeSendAlertsQueue() {
  const jobs: { watchId: string }[] = [];
  const enqueue = vi.fn(async (watchId: string) => {
    if (!jobs.some((j) => j.watchId === watchId)) jobs.push({ watchId });
  });
  return { jobs, enqueue, take: () => jobs.splice(0) };
}

/** Each run answers the fetch with the next queued result, at the given time. */
function setup(
  watch: WatchForCheck,
  results: FetchResult[],
  options: {
    postings?: StoredPosting[];
    alerts?: StoredAlert[];
    extract?: (page: Page) => ExtractResult;
  } = {},
) {
  const store = createMemoryStore({
    watches: [watch],
    postings: options.postings ?? [],
    alerts: options.alerts ?? [],
    users: [{ id: OWNER_ID, email: OWNER_EMAIL }],
  });
  const fetchPage = vi.fn<FetchPage>(async () => {
    const next = results.shift();
    if (!next) throw new Error('no fetch result queued');
    return next;
  });
  const extractSpy = vi.fn(options.extract ?? extract);
  const match = vi.fn<MatchPosting>(fakeMatch);
  const queue = fakeSendAlertsQueue();
  const emails: DeliverAlertsInput[] = [];
  const deliverAlerts = vi.fn<DeliverAlerts>(async (input) => {
    emails.push(structuredClone(input));
    return { ok: true };
  });
  let now = NOW;
  const logger = silentLogger();
  const deps = {
    store,
    outbox: store,
    fetchPage,
    extract: extractSpy,
    match,
    enqueueSendAlerts: queue.enqueue,
    clock: () => now,
    logger,
  };
  const run = (at: Date = NOW) => {
    now = at;
    return processWatchCheck({ watchId: WATCH_ID }, deps);
  };
  /** Runs send-alerts for every queued job, as the worker would. */
  const sendQueued = async () => {
    for (const job of queue.take()) {
      await processSendAlerts(job, { outbox: store, deliverAlerts, clock: () => now, logger });
    }
  };
  /** Delivered emails that list the posting with this key. */
  const emailsFor = (key: string) => emails.filter((e) => e.postings.some((p) => p.key === key));
  const state = () => store.snapshot();
  const watchState = () => state().watches.find((w) => w.id === WATCH_ID)!;
  return {
    run,
    state,
    watchState,
    fetchPage,
    extract: extractSpy,
    queue,
    sendQueued,
    emails,
    emailsFor,
  };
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

    it('AC-2: when the first check extracts 0 postings, baselinedAt is set and a posting that appears on the next check is new', async () => {
      const { run, state, watchState, sendQueued, emails } = setup(fresh(), [
        fetched(EMPTY),
        fetched(JOBS),
      ]);

      await run();
      expect(watchState().baselinedAt).toEqual(NOW);
      await sendQueued();
      expect(emails).toHaveLength(0);

      await run(LATER);
      await sendQueued();

      expect(state().postings).toHaveLength(3);
      expect(watchState().baselinedAt).toEqual(NOW);
      expect(watchState().lastChangedAt).toEqual(LATER);
      expect(emails).toHaveLength(1);
      expect(emails[0]!.postings.map((p) => p.key)).toEqual([SENIOR.url, DATA.url]);
    });

    it('AC-1: a baseline check queues no send-alerts job and sends 0 emails', async () => {
      const { run, queue, sendQueued, emails } = setup(fresh(), [fetched(JOBS)]);

      await run();
      await sendQueued();

      expect(queue.enqueue).not.toHaveBeenCalled();
      expect(emails).toHaveLength(0);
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

  describe('new postings', () => {
    it('AC-5: a new matching posting is stored and 1 email to the owner lists its title, URL and matched keyword, and lastChangedAt moves', async () => {
      const { run, state, watchState, sendQueued, emails } = setup(baselined(), [fetched(JOBS)], {
        postings: storedJobsExcept(SENIOR),
      });

      await run();
      await sendQueued();

      expect(state().postings.find((p) => p.key === SENIOR.url)).toMatchObject({
        title: SENIOR.title,
        url: SENIOR.url,
        firstSeenAt: NOW,
        lastSeenAt: NOW,
      });
      expect(emails).toHaveLength(1);
      expect(emails[0]).toMatchObject({
        to: OWNER_EMAIL,
        watch: { id: WATCH_ID },
        postings: [
          { key: SENIOR.url, title: SENIOR.title, url: SENIOR.url, matchedKeywords: ['engineer'] },
        ],
      });
      expect(watchState().lastChangedAt).toEqual(NOW);
      expect(state().alerts.every((a) => a.sentAt !== null)).toBe(true);
    });

    it('AC-6: a new posting that matches no include keyword is stored and 0 emails are sent', async () => {
      const { run, state, sendQueued, emails, queue } = setup(baselined(), [fetched(JOBS)], {
        postings: storedJobsExcept(DESIGNER),
      });

      await run();
      await sendQueued();

      expect(state().postings.map((p) => p.key)).toContain(DESIGNER.url);
      expect(state().alerts).toEqual([]);
      expect(emails).toHaveLength(0);
      expect(queue.enqueue).not.toHaveBeenCalled();
    });

    it('AC-6: a new posting with no match still moves lastChangedAt', async () => {
      const { run, watchState } = setup(baselined(), [fetched(JOBS)], {
        postings: storedJobsExcept(DESIGNER),
      });

      await run();

      expect(watchState().lastChangedAt).toEqual(NOW);
    });

    it('AC-7: a new posting that matches an include and an exclude keyword is stored and 0 emails are sent', async () => {
      const watch = baselined({ includeKeywords: ['engineer'], excludeKeywords: ['senior'] });
      const { run, state, sendQueued, emails } = setup(watch, [fetched(JOBS)], {
        postings: storedJobsExcept(SENIOR),
      });

      await run();
      await sendQueued();

      expect(state().postings.map((p) => p.key)).toContain(SENIOR.url);
      expect(state().alerts).toEqual([]);
      expect(emails).toHaveLength(0);
    });

    it('AC-8: several new matching postings in one check are listed in 1 email', async () => {
      const { run, state, sendQueued, emails } = setup(baselined(), [fetched(JOBS)], {
        postings: storedJobsExcept(SENIOR, DATA),
      });

      await run();
      await sendQueued();

      expect(state().postings).toHaveLength(3);
      expect(emails).toHaveLength(1);
      expect(emails[0]!.postings.map((p) => p.key).sort()).toEqual([SENIOR.url, DATA.url].sort());
    });

    it('watch-check alerts: only the matching new postings alert when new postings are mixed', async () => {
      const { run, state, sendQueued, emails } = setup(baselined(), [fetched(JOBS)], {
        postings: [],
      });

      await run();
      await sendQueued();

      expect(state().postings).toHaveLength(3);
      expect(
        state()
          .alerts.map((a) => a.postingKey)
          .sort(),
      ).toEqual([SENIOR.url, DATA.url].sort());
      expect(emails).toHaveLength(1);
      expect(emails[0]!.postings.map((p) => p.key)).not.toContain(DESIGNER.url);
    });
  });

  describe('duplicates', () => {
    it('AC-9: a stored posting found again creates no row, updates lastSeenAt and sends 0 emails', async () => {
      const { run, state, watchState, sendQueued, emails } = setup(baselined(), [fetched(JOBS)], {
        postings: storedJobs(),
      });

      await run();
      await sendQueued();

      expect(state().postings).toHaveLength(3);
      expect(state().postings.find((p) => p.key === SENIOR.url)).toMatchObject({
        firstSeenAt: T0,
        lastSeenAt: NOW,
      });
      expect(state().alerts).toEqual([]);
      expect(emails).toHaveLength(0);
      expect(watchState().lastChangedAt).toEqual(T0);
    });

    it('AC-10: a posting that disappeared and reappears with the same key sends 0 emails', async () => {
      // Keywords that match JOBS postings but none on the other page.
      const watch = baselined({ includeKeywords: ['backend', 'data'] });
      const { run, state, sendQueued, emails } = setup(
        watch,
        [fetched('synthetic-css-job-list'), fetched(JOBS)],
        { postings: storedJobs() },
      );

      await run();
      await sendQueued();
      await run(LATER);
      await sendQueued();

      expect(emails).toHaveLength(0);
      expect(state().alerts).toEqual([]);
      expect(state().postings.filter((p) => p.key === SENIOR.url)).toHaveLength(1);
    });

    it('AC-11: a retried check (twice before send-alerts runs, once after) sends 1 email for the posting', async () => {
      const { run, state, sendQueued, emailsFor } = setup(
        baselined(),
        [fetched(JOBS), fetched(JOBS), fetched(JOBS)],
        { postings: storedJobsExcept(SENIOR) },
      );

      await run();
      await run();
      await sendQueued();
      await run(LATER);
      await sendQueued();

      expect(emailsFor(SENIOR.url)).toHaveLength(1);
      expect(state().alerts.filter((a) => a.postingKey === SENIOR.url)).toHaveLength(1);
      expect(state().postings.filter((p) => p.key === SENIOR.url)).toHaveLength(1);
    });
  });

  describe('disappeared postings', () => {
    it('AC-18: a stored posting missing from a successful check is kept with its lastSeenAt unchanged', async () => {
      const gone: StoredPosting = {
        watchId: WATCH_ID,
        key: 'https://careers.example.com/jobs/99-closed-role',
        title: 'Closed Engineer Role',
        url: 'https://careers.example.com/jobs/99-closed-role',
        firstSeenAt: T0,
        lastSeenAt: T0,
      };
      const { run, state, sendQueued, emails } = setup(baselined(), [fetched(JOBS)], {
        postings: [...storedJobs(), gone],
      });

      await run();
      await sendQueued();

      expect(state().postings.find((p) => p.key === gone.key)).toEqual(gone);
      expect(emails).toHaveLength(0);
    });
  });

  describe('keyword changes', () => {
    it('AC-19: a stored posting that matches only the changed keywords sends 0 emails; one first seen after the change does', async () => {
      // Stored under ['engineer'], which Product Designer didn't match. Keywords are now changed.
      const watch = baselined({ includeKeywords: ['designer', 'data'] });
      const { run, sendQueued, emails, emailsFor } = setup(watch, [fetched(JOBS)], {
        postings: storedJobsExcept(DATA),
      });

      await run();
      await sendQueued();

      expect(emailsFor(DESIGNER.url)).toHaveLength(0);
      expect(emails).toHaveLength(1);
      expect(emails[0]!.postings).toEqual([
        { key: DATA.url, title: DATA.title, url: DATA.url, matchedKeywords: ['data'] },
      ]);
    });
  });

  describe('alert outbox', () => {
    /** An unsent alert for the stored Senior posting, left by a failed send. */
    const unsentSenior = (): StoredAlert => ({
      watchId: WATCH_ID,
      postingKey: SENIOR.url,
      matchedKeywords: ['engineer'],
      sentAt: null,
      createdAt: T0,
    });

    it('AC-25: a check that records alerts queues exactly 1 send-alerts job, even when it runs twice', async () => {
      const { run, queue } = setup(baselined(), [fetched(JOBS), fetched(JOBS)], {
        postings: storedJobsExcept(SENIOR, DATA),
      });

      await run();
      await run();

      expect(queue.jobs).toEqual([{ watchId: WATCH_ID }]);
    });

    it.each([
      ['a fetched page with no new postings', () => fetched(JOBS)],
      ['a not-modified page', () => notModified()],
      ['a suspect empty page', () => fetched(EMPTY)],
    ])(
      'AC-25: %s with older unsent alerts queues 1 send-alerts job, which sends them',
      async (_, result) => {
        const { run, queue, sendQueued, emailsFor } = setup(baselined(), [result()], {
          postings: storedJobs(),
          alerts: [unsentSenior()],
        });

        await run();

        expect(queue.jobs).toEqual([{ watchId: WATCH_ID }]);
        await sendQueued();
        expect(emailsFor(SENIOR.url)).toHaveLength(1);
      },
    );

    it('AC-25: a successful check that leaves no unsent alerts queues no send-alerts job', async () => {
      const sent = { ...unsentSenior(), sentAt: T0 };
      const { run, queue } = setup(baselined(), [fetched(JOBS)], {
        postings: storedJobs(),
        alerts: [sent],
      });

      await run();

      expect(queue.enqueue).not.toHaveBeenCalled();
    });

    it('watch-check alerts: a failed check queues no send-alerts job, even with unsent alerts', async () => {
      const { run, queue } = setup(baselined(), [failed(), fetched(LAYOUT_CHANGED)], {
        postings: storedJobs(),
        alerts: [unsentSenior()],
      });

      await run();
      await run(LATER);

      expect(queue.enqueue).not.toHaveBeenCalled();
    });

    it('watch-check alerts: a paused watch queues no send-alerts job', async () => {
      const { run, queue } = setup(baselined({ pausedAt: T0 }), [fetched(JOBS)], {
        postings: storedJobs(),
        alerts: [unsentSenior()],
      });

      await run();

      expect(queue.enqueue).not.toHaveBeenCalled();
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
        outbox: store,
        fetchPage,
        extract,
        match: vi.fn<MatchPosting>(),
        enqueueSendAlerts: vi.fn(async (_watchId: string) => {}),
        clock: () => NOW,
        logger: silentLogger(),
      };

      await expect(processWatchCheck({ watchId: WATCH_ID }, deps)).resolves.toBeUndefined();
      expect(fetchPage).not.toHaveBeenCalled();
    });
  });
});
