import { randomUUID } from 'node:crypto';
import { createDb, schema } from '@job-alerts/db';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { createAlertOutbox } from './alert-outbox.ts';

// The Postgres alert outbox that send-alerts reads and marks (spec Decision 8, AC-12, AC-26).
// Same isolation as watch-check-store.int.test.ts: no truncate, a unique email, and every test in
// a transaction that is rolled back.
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
    const email = `alert-outbox-${randomUUID()}@example.com`;
    const [owner] = await tx.insert(schema.user).values({ email }).returning();
    const [row] = await tx
      .insert(schema.watch)
      .values({ userId: owner!.id, url: 'https://example.com/careers', ...values })
      .returning();
    return { ...row!, email };
  };

  const posting = (n: number) => ({
    key: `https://example.com/jobs/${n}`,
    title: `Engineer ${n}`,
    url: `https://example.com/jobs/${n}`,
  });

  /** Stores posting n for the watch, and an alert for it unless `alert` is false. */
  const addPosting = async (
    tx: Tx,
    watchId: string,
    n: number,
    alert: { matchedKeywords?: string[]; sentAt?: Date | null } | false = {},
  ) => {
    await tx
      .insert(schema.posting)
      .values({ ...posting(n), watchId, firstSeenAt: t0, lastSeenAt: t0 });
    if (alert === false) return;
    await tx.insert(schema.alert).values({
      watchId,
      postingKey: posting(n).key,
      matchedKeywords: alert.matchedKeywords ?? ['engineer'],
      sentAt: alert.sentAt ?? null,
    });
  };

  const sentAtOf = async (tx: Tx, watchId: string) =>
    (
      await tx.query.alert.findMany({
        where: (a, { eq }) => eq(a.watchId, watchId),
        orderBy: (a, { asc }) => [asc(a.postingKey)],
      })
    ).map((a) => a.sentAt);

  it('AC-12: after a failed send the alerts are still unsent, and marking them sent once removes them from the outbox', () =>
    inTransaction(async (tx) => {
      const watch = await addWatch(tx);
      await addPosting(tx, watch.id, 1);
      const outbox = createAlertOutbox(tx);

      // First attempt failed: nothing was marked, so the retry sees the same alert.
      expect((await outbox.loadUnsentAlerts(watch.id))!.alerts).toHaveLength(1);

      await outbox.markAlertsSent(watch.id, [posting(1).key], t1);

      expect(await outbox.hasUnsentAlerts(watch.id)).toBe(false);
      expect((await outbox.loadUnsentAlerts(watch.id))!.alerts).toEqual([]);
      expect(await sentAtOf(tx, watch.id)).toEqual([t1]);
    }));

  it('watch-check outbox: hasUnsentAlerts is true only for a watch with an alert whose sentAt is null', () =>
    inTransaction(async (tx) => {
      const unsent = await addWatch(tx);
      const sent = await addWatch(tx);
      const none = await addWatch(tx);
      await addPosting(tx, unsent.id, 1);
      await addPosting(tx, sent.id, 1, { sentAt: t0 });
      await addPosting(tx, none.id, 1, false);
      const outbox = createAlertOutbox(tx);

      expect(await outbox.hasUnsentAlerts(unsent.id)).toBe(true);
      expect(await outbox.hasUnsentAlerts(sent.id)).toBe(false);
      expect(await outbox.hasUnsentAlerts(none.id)).toBe(false);
      expect(await outbox.hasUnsentAlerts(randomUUID())).toBe(false);
    }));

  it("watch-check outbox: loadUnsentAlerts returns the owner's email, the watch and each unsent alert with its posting's title and URL", () =>
    inTransaction(async (tx) => {
      const watch = await addWatch(tx);
      const other = await addWatch(tx);
      await addPosting(tx, watch.id, 1, { matchedKeywords: ['engineer', 'remote'] });
      await addPosting(tx, watch.id, 2, { sentAt: t0 });
      await addPosting(tx, watch.id, 3, false);
      await addPosting(tx, watch.id, 4);
      await addPosting(tx, other.id, 5);

      expect(await createAlertOutbox(tx).loadUnsentAlerts(watch.id)).toEqual({
        to: watch.email,
        watch: { id: watch.id, url: 'https://example.com/careers', pausedAt: null },
        alerts: [
          {
            postingKey: posting(1).key,
            title: posting(1).title,
            url: posting(1).url,
            matchedKeywords: ['engineer', 'remote'],
          },
          {
            postingKey: posting(4).key,
            title: posting(4).title,
            url: posting(4).url,
            matchedKeywords: ['engineer'],
          },
        ],
      });
    }));

  it('watch-check outbox: loadUnsentAlerts returns the pause time of a paused watch', () =>
    inTransaction(async (tx) => {
      const watch = await addWatch(tx, { pausedAt: t0 });
      await addPosting(tx, watch.id, 1);

      expect(await createAlertOutbox(tx).loadUnsentAlerts(watch.id)).toMatchObject({
        watch: { pausedAt: t0 },
      });
    }));

  it('watch-check outbox: loadUnsentAlerts returns null for a deleted or unknown watch', () =>
    inTransaction(async (tx) => {
      expect(await createAlertOutbox(tx).loadUnsentAlerts(randomUUID())).toBeNull();
    }));

  it("watch-check outbox: markAlertsSent sets sentAt only on the given unsent alerts of this watch, never overwriting an earlier sentAt or another watch's", () =>
    inTransaction(async (tx) => {
      const watch = await addWatch(tx);
      const other = await addWatch(tx);
      await addPosting(tx, watch.id, 1);
      await addPosting(tx, watch.id, 2, { sentAt: t0 });
      await addPosting(tx, watch.id, 3);
      await addPosting(tx, other.id, 1);
      const outbox = createAlertOutbox(tx);

      await outbox.markAlertsSent(watch.id, [posting(1).key, posting(2).key], t1);

      expect(await sentAtOf(tx, watch.id)).toEqual([t1, t0, null]);
      expect(await sentAtOf(tx, other.id)).toEqual([null]);
      await expect(outbox.markAlertsSent(watch.id, [], t1)).resolves.toBeUndefined();
    }));
});
