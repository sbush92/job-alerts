import { and, eq, inArray, schema, type DbExecutor } from '@job-alerts/db';
import type { HealthUpdate, WatchCheckStore, WatchForCheck } from './types.ts';

const { alert, posting, watch } = schema;

/**
 * The Postgres `WatchCheckStore`. Takes the client or a transaction; inside a caller's
 * transaction, `saveCheck` runs as a savepoint.
 */
export function createWatchCheckStore(db: DbExecutor): WatchCheckStore {
  const updateWatch = async (executor: DbExecutor, watchId: string, update: HealthUpdate) => {
    const { validators, ...health } = update;
    const values = Object.fromEntries(
      Object.entries({ ...health, ...validators }).filter(([, value]) => value !== undefined),
    ) as Partial<typeof watch.$inferInsert>;
    // Nothing to write (Drizzle rejects an empty set, and updatedAt shouldn't move).
    if (Object.keys(values).length === 0) return;
    await executor.update(watch).set(values).where(eq(watch.id, watchId));
  };

  return {
    async loadWatch(watchId) {
      const [row] = await db.select().from(watch).where(eq(watch.id, watchId));
      if (!row) return null;
      const loaded: WatchForCheck = {
        id: row.id,
        userId: row.userId,
        url: row.url,
        includeKeywords: row.includeKeywords,
        excludeKeywords: row.excludeKeywords,
        pausedAt: row.pausedAt,
        validators: {
          etag: row.etag,
          lastModified: row.lastModified,
          contentHash: row.contentHash,
        },
        status: row.status,
        baselinedAt: row.baselinedAt,
        lastCheckedAt: row.lastCheckedAt,
        lastSucceededAt: row.lastSucceededAt,
        lastChangedAt: row.lastChangedAt,
        lastPostingCount: row.lastPostingCount,
        consecutiveFailures: row.consecutiveFailures,
        lastError: row.lastError,
      };
      return loaded;
    },

    async findStoredKeys(watchId, keys) {
      if (keys.length === 0) return new Set();
      const rows = await db
        .select({ key: posting.key })
        .from(posting)
        .where(and(eq(posting.watchId, watchId), inArray(posting.key, [...keys])));
      return new Set(rows.map((row) => row.key));
    },

    updateWatch: (watchId, update) => updateWatch(db, watchId, update),

    async saveCheck({ watchId, now, newPostings, seenKeys, alerts, watch: update }) {
      await db.transaction(async (tx) => {
        if (newPostings.length > 0) {
          await tx
            .insert(posting)
            .values(newPostings.map((p) => ({ ...p, watchId, firstSeenAt: now, lastSeenAt: now })))
            .onConflictDoNothing({ target: [posting.watchId, posting.key] });
        }
        if (seenKeys.length > 0) {
          await tx
            .update(posting)
            .set({ lastSeenAt: now })
            .where(and(eq(posting.watchId, watchId), inArray(posting.key, seenKeys)));
        }
        if (alerts.length > 0) {
          await tx
            .insert(alert)
            .values(alerts.map((a) => ({ ...a, watchId })))
            .onConflictDoNothing({ target: [alert.watchId, alert.postingKey] });
        }
        await updateWatch(tx, watchId, update);
      });
    },
  };
}
