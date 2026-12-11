import { randomUUID } from 'node:crypto';
import { createDb, schema } from '@job-alerts/db';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { createWatchCheckStore } from './watch-check-store.ts';

// The real database store for watch-check (spec Decision 5 and 8).
// Runs in parallel with other files on the same database: no truncate, and a unique email.
// Each test runs in a transaction that is rolled back, so another file's truncate waits for it
// instead of removing its rows halfway through. The store gets that transaction, so its own
// saveCheck transaction runs as a savepoint inside it.
describe('watch-check', () => {
  const { db, close } = createDb(inject('databaseUrl'));
  afterAll(() => close());

  type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

  class Rollback extends Error {}
  const inTransaction = async (body: (tx: Tx) => Promise<void>) => {
    try {
      await db.transaction(async (tx) => {
        await body(tx);
        throw new Rollback();
      });
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    }
  };

  const t0 = new Date('2026-12-01T10:00:00.000Z');
  const t1 = new Date('2026-12-01T11:00:00.000Z');

  const addWatch = async (tx: Tx, values: Partial<typeof schema.watch.$inferInsert> = {}) => {
    const [owner] = await tx
      .insert(schema.user)
      .values({ email: `watch-check-store-${randomUUID()}@example.com` })
      .returning();
    const [row] = await tx
      .insert(schema.watch)
      .values({ userId: owner!.id, url: 'https://example.com/careers', ...values })
      .returning();
    return row!;
  };

  const posting = (n: number) => ({
    key: `https://example.com/jobs/${n}`,
    title: `Engineer ${n}`,
    url: `https://example.com/jobs/${n}`,
  });

  const postingsOf = (tx: Tx, watchId: string) =>
    tx.query.posting.findMany({
      where: (p, { eq }) => eq(p.watchId, watchId),
      orderBy: (p, { asc }) => [asc(p.key)],
    });
  const alertsOf = (tx: Tx, watchId: string) =>
    tx.query.alert.findMany({
      where: (a, { eq }) => eq(a.watchId, watchId),
      orderBy: (a, { asc }) => [asc(a.postingKey)],
    });
  const watchRow = async (tx: Tx, watchId: string) =>
    (await tx.query.watch.findFirst({ where: (w, { eq }) => eq(w.id, watchId) }))!;

  it('AC-24: when storing the alert rows fails, none of the new postings are stored and the next check sees them as new', () =>
    inTransaction(async (tx) => {
      const watch = await addWatch(tx, { baselinedAt: t0, lastPostingCount: 1 });
      const store = createWatchCheckStore(tx);
      await store.saveCheck({
        watchId: watch.id,
        now: t0,
        newPostings: [posting(1)],
        seenKeys: [],
        alerts: [],
        watch: {},
      });

      // Make every alert insert for this watch fail (the transaction rolls this back too).
      await tx.execute(`
        create function watch_check_store_fail_alert() returns trigger language plpgsql as $$
        begin raise exception 'alert insert failed'; end $$;
        create trigger watch_check_store_fail_alert before insert on alert
        for each row when (new.watch_id = '${watch.id}')
        execute function watch_check_store_fail_alert();
      `);

      await expect(
        store.saveCheck({
          watchId: watch.id,
          now: t1,
          newPostings: [posting(2), posting(3)],
          seenKeys: [posting(1).key],
          alerts: [
            { postingKey: posting(2).key, matchedKeywords: ['engineer'] },
            { postingKey: posting(3).key, matchedKeywords: ['engineer'] },
          ],
          watch: { lastCheckedAt: t1, lastSucceededAt: t1, lastChangedAt: t1, lastPostingCount: 3 },
        }),
      ).rejects.toThrow();

      expect((await postingsOf(tx, watch.id)).map((p) => p.key)).toEqual([posting(1).key]);
      expect(await alertsOf(tx, watch.id)).toEqual([]);
      const keys = [posting(1).key, posting(2).key, posting(3).key];
      expect(await store.findStoredKeys(watch.id, keys)).toEqual(new Set([posting(1).key]));

      const after = await watchRow(tx, watch.id);
      expect((await postingsOf(tx, watch.id))[0]!.lastSeenAt).toEqual(t0);
      expect(after.lastChangedAt).toBeNull();
      expect(after.lastCheckedAt).toBeNull();
      expect(after.lastPostingCount).toBe(1);
    }));

  it('watch-check store: loadWatch returns the watch with its keywords, validators and health', () =>
    inTransaction(async (tx) => {
      const watch = await addWatch(tx, {
        includeKeywords: ['engineer'],
        excludeKeywords: ['senior'],
        etag: '"abc"',
        lastModified: 'Tue, 01 Dec 2026 10:00:00 GMT',
        contentHash: 'hash-1',
        status: 'failing',
        baselinedAt: t0,
        lastCheckedAt: t1,
        lastSucceededAt: t0,
        lastChangedAt: t0,
        lastPostingCount: 4,
        consecutiveFailures: 3,
        lastError: 'HTTP 503',
      });
      const store = createWatchCheckStore(tx);

      expect(await store.loadWatch(watch.id)).toEqual({
        id: watch.id,
        userId: watch.userId,
        url: 'https://example.com/careers',
        includeKeywords: ['engineer'],
        excludeKeywords: ['senior'],
        pausedAt: null,
        validators: {
          etag: '"abc"',
          lastModified: 'Tue, 01 Dec 2026 10:00:00 GMT',
          contentHash: 'hash-1',
        },
        status: 'failing',
        baselinedAt: t0,
        lastCheckedAt: t1,
        lastSucceededAt: t0,
        lastChangedAt: t0,
        lastPostingCount: 4,
        consecutiveFailures: 3,
        lastError: 'HTTP 503',
      });
    }));

  it('watch-check store: loadWatch returns the pause time of a paused watch', () =>
    inTransaction(async (tx) => {
      const watch = await addWatch(tx, { pausedAt: t0 });
      expect(await createWatchCheckStore(tx).loadWatch(watch.id)).toMatchObject({ pausedAt: t0 });
    }));

  it('watch-check store: loadWatch returns null for a deleted or unknown watch', () =>
    inTransaction(async (tx) => {
      const store = createWatchCheckStore(tx);
      expect(await store.loadWatch(randomUUID())).toBeNull();
    }));

  it("watch-check store: findStoredKeys returns only the given keys stored for this watch, not another watch's", () =>
    inTransaction(async (tx) => {
      const watch = await addWatch(tx);
      const other = await addWatch(tx);
      const store = createWatchCheckStore(tx);
      const base = { now: t0, seenKeys: [], alerts: [], watch: {} };
      await store.saveCheck({ ...base, watchId: watch.id, newPostings: [posting(1), posting(2)] });
      await store.saveCheck({ ...base, watchId: other.id, newPostings: [posting(3)] });

      const keys = [posting(1).key, posting(3).key, posting(4).key];
      expect(await store.findStoredKeys(watch.id, keys)).toEqual(new Set([posting(1).key]));
      expect(await store.findStoredKeys(watch.id, [])).toEqual(new Set());
    }));

  it('watch-check store: saveCheck stores new postings, unsent alerts and the watch update together', () =>
    inTransaction(async (tx) => {
      const watch = await addWatch(tx);
      const store = createWatchCheckStore(tx);

      await store.saveCheck({
        watchId: watch.id,
        now: t0,
        newPostings: [posting(1), posting(2)],
        seenKeys: [],
        alerts: [{ postingKey: posting(1).key, matchedKeywords: ['engineer', 'remote'] }],
        watch: {
          baselinedAt: t0,
          lastCheckedAt: t0,
          lastSucceededAt: t0,
          lastChangedAt: t0,
          lastPostingCount: 2,
          validators: { etag: '"v1"', lastModified: null, contentHash: 'hash-1' },
        },
      });

      expect(await postingsOf(tx, watch.id)).toEqual([
        expect.objectContaining({ ...posting(1), firstSeenAt: t0, lastSeenAt: t0 }),
        expect.objectContaining({ ...posting(2), firstSeenAt: t0, lastSeenAt: t0 }),
      ]);
      expect(await alertsOf(tx, watch.id)).toEqual([
        expect.objectContaining({
          postingKey: posting(1).key,
          matchedKeywords: ['engineer', 'remote'],
          sentAt: null,
        }),
      ]);
      expect(await watchRow(tx, watch.id)).toMatchObject({
        baselinedAt: t0,
        lastCheckedAt: t0,
        lastSucceededAt: t0,
        lastChangedAt: t0,
        lastPostingCount: 2,
        etag: '"v1"',
        lastModified: null,
        contentHash: 'hash-1',
        status: 'ok',
        consecutiveFailures: 0,
      });
    }));

  it('watch-check store: saveCheck updates lastSeenAt only for the seen keys and keeps disappeared postings', () =>
    inTransaction(async (tx) => {
      const watch = await addWatch(tx);
      const store = createWatchCheckStore(tx);
      const base = { watchId: watch.id, alerts: [], watch: {} };
      await store.saveCheck({
        ...base,
        now: t0,
        newPostings: [posting(1), posting(2)],
        seenKeys: [],
      });

      await store.saveCheck({ ...base, now: t1, newPostings: [], seenKeys: [posting(1).key] });

      const rows = await postingsOf(tx, watch.id);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ key: posting(1).key, firstSeenAt: t0, lastSeenAt: t1 });
      expect(rows[1]).toMatchObject({ key: posting(2).key, firstSeenAt: t0, lastSeenAt: t0 });
    }));

  it('watch-check store: retrying the same saveCheck creates no duplicate postings or alerts and keeps a sent alert sent', () =>
    inTransaction(async (tx) => {
      const watch = await addWatch(tx, { baselinedAt: t0 });
      const store = createWatchCheckStore(tx);
      const input = {
        watchId: watch.id,
        now: t1,
        newPostings: [posting(1)],
        seenKeys: [],
        alerts: [{ postingKey: posting(1).key, matchedKeywords: ['engineer'] }],
        watch: { lastChangedAt: t1 },
      };
      await store.saveCheck(input);
      await tx.execute(
        `update alert set sent_at = '${t1.toISOString()}' where watch_id = '${watch.id}'`,
      );

      await expect(store.saveCheck(input)).resolves.toBeUndefined();

      expect(await postingsOf(tx, watch.id)).toHaveLength(1);
      expect(await alertsOf(tx, watch.id)).toEqual([
        expect.objectContaining({ postingKey: posting(1).key, sentAt: t1 }),
      ]);
    }));

  it('watch-check store: updateWatch changes only the given fields and can clear lastError', () =>
    inTransaction(async (tx) => {
      const watch = await addWatch(tx, {
        status: 'failing',
        baselinedAt: t0,
        lastSucceededAt: t0,
        lastChangedAt: t0,
        lastPostingCount: 5,
        consecutiveFailures: 3,
        lastError: 'timeout',
        etag: '"old"',
      });
      const store = createWatchCheckStore(tx);

      await store.updateWatch(watch.id, {
        status: 'ok',
        lastCheckedAt: t1,
        lastSucceededAt: t1,
        consecutiveFailures: 0,
        lastError: null,
        validators: { etag: '"new"', lastModified: null, contentHash: 'hash-2' },
      });

      expect(await watchRow(tx, watch.id)).toMatchObject({
        status: 'ok',
        baselinedAt: t0,
        lastCheckedAt: t1,
        lastSucceededAt: t1,
        lastChangedAt: t0,
        lastPostingCount: 5,
        consecutiveFailures: 0,
        lastError: null,
        etag: '"new"',
        lastModified: null,
        contentHash: 'hash-2',
      });
    }));

  it('watch-check store: updateWatch without validators keeps the stored ones', () =>
    inTransaction(async (tx) => {
      const watch = await addWatch(tx, { etag: '"old"', contentHash: 'hash-1' });
      const store = createWatchCheckStore(tx);

      await store.updateWatch(watch.id, {
        lastCheckedAt: t1,
        consecutiveFailures: 1,
        lastError: 'x',
      });

      expect(await watchRow(tx, watch.id)).toMatchObject({
        etag: '"old"',
        contentHash: 'hash-1',
        lastCheckedAt: t1,
        consecutiveFailures: 1,
        lastError: 'x',
      });
    }));

  it('watch-check store: updateWatch on an unknown watch does nothing and does not throw', () =>
    inTransaction(async (tx) => {
      await expect(
        createWatchCheckStore(tx).updateWatch(randomUUID(), { lastCheckedAt: t1 }),
      ).resolves.toBeUndefined();
    }));
});
