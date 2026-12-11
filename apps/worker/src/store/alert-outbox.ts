import { and, asc, eq, inArray, isNull, schema, type DbExecutor } from '@job-alerts/db';
import type { AlertOutbox } from './types.ts';

const { alert, posting, user, watch } = schema;

/** The Postgres `AlertOutbox`. Takes the client or a transaction. */
export function createAlertOutbox(db: DbExecutor): AlertOutbox {
  const unsentOf = (watchId: string) => and(eq(alert.watchId, watchId), isNull(alert.sentAt));

  return {
    async hasUnsentAlerts(watchId) {
      const rows = await db.select({ id: alert.id }).from(alert).where(unsentOf(watchId)).limit(1);
      return rows.length > 0;
    },

    async loadUnsentAlerts(watchId) {
      const [owner] = await db
        .select({ id: watch.id, url: watch.url, pausedAt: watch.pausedAt, to: user.email })
        .from(watch)
        .innerJoin(user, eq(user.id, watch.userId))
        .where(eq(watch.id, watchId));
      if (!owner) return null;

      const alerts = await db
        .select({
          postingKey: alert.postingKey,
          title: posting.title,
          url: posting.url,
          matchedKeywords: alert.matchedKeywords,
        })
        .from(alert)
        .innerJoin(
          posting,
          and(eq(posting.watchId, alert.watchId), eq(posting.key, alert.postingKey)),
        )
        .where(unsentOf(watchId))
        .orderBy(asc(alert.createdAt), asc(alert.postingKey));

      const { to, ...rest } = owner;
      return { to, watch: rest, alerts };
    },

    async markAlertsSent(watchId, postingKeys, sentAt) {
      if (postingKeys.length === 0) return;
      await db
        .update(alert)
        .set({ sentAt })
        .where(and(unsentOf(watchId), inArray(alert.postingKey, [...postingKeys])));
    },
  };
}
