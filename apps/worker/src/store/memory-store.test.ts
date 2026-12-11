import { describe, expect, it } from 'vitest';
import { createMemoryStore } from './memory-store.ts';
import type { SaveCheckInput, WatchForCheck } from './types.ts';

// The in-memory store keeps the Postgres store's contract (store/types.ts), so job tests that use
// it prove what the real store would do.

const WATCH_ID = '0194f3a2-7c1e-7b52-9d4a-3f6e8a1b2c3d';
const NOW = new Date('2026-12-02T10:00:00.000Z');

const watch: WatchForCheck = {
  id: WATCH_ID,
  userId: '0194f3a2-7c1e-7b52-9d4a-3f6e8a1b0001',
  url: 'https://example.com/careers',
  includeKeywords: [],
  excludeKeywords: [],
  pausedAt: null,
  validators: { etag: null, lastModified: null, contentHash: null },
  status: 'ok',
  baselinedAt: null,
  lastCheckedAt: null,
  lastSucceededAt: null,
  lastChangedAt: null,
  lastPostingCount: null,
  consecutiveFailures: 0,
  lastError: null,
};

const posting = (n: number) => ({
  key: `https://example.com/jobs/${n}`,
  title: `Job ${n}`,
  url: `https://example.com/jobs/${n}`,
});

const input = (values: Partial<SaveCheckInput>): SaveCheckInput => ({
  watchId: WATCH_ID,
  now: NOW,
  newPostings: [],
  seenKeys: [],
  alerts: [],
  watch: {},
  ...values,
});

describe('watch-check', () => {
  it('watch-check memory store: saveCheck stores nothing when one part fails', async () => {
    const store = createMemoryStore({ watches: [watch], postings: [] });

    await expect(
      store.saveCheck(
        input({
          newPostings: [posting(1)],
          alerts: [{ postingKey: 'https://example.com/jobs/unknown', matchedKeywords: ['x'] }],
          watch: { baselinedAt: NOW },
        }),
      ),
    ).rejects.toThrow();

    expect(store.snapshot().postings).toEqual([]);
    expect(store.snapshot().alerts).toEqual([]);
    expect(store.snapshot().watches[0]!.baselinedAt).toBeNull();
  });

  it('watch-check memory store: postings and alerts are unique per (watch, key)', async () => {
    const store = createMemoryStore({ watches: [watch], postings: [] });
    const save = input({
      newPostings: [posting(1), posting(1)],
      alerts: [{ postingKey: posting(1).key, matchedKeywords: ['job'] }],
    });

    await store.saveCheck(save);
    await store.saveCheck(save);

    expect(store.snapshot().postings).toHaveLength(1);
    expect(store.snapshot().alerts).toHaveLength(1);
    expect(await store.findStoredKeys(WATCH_ID, [posting(1).key, posting(2).key])).toEqual(
      new Set([posting(1).key]),
    );
    expect(await store.hasUnsentAlerts(WATCH_ID)).toBe(true);
  });

  it('watch-check memory store: snapshot is a copy', async () => {
    const store = createMemoryStore({ watches: [watch], postings: [] });

    store.snapshot().watches[0]!.status = 'failing';

    expect((await store.loadWatch(WATCH_ID))!.status).toBe('ok');
  });
});
