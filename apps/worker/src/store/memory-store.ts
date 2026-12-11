import type {
  AlertOutbox,
  HealthUpdate,
  SaveCheckInput,
  WatchCheckStore,
  WatchForCheck,
} from './types.ts';

// An in-memory WatchCheckStore and AlertOutbox with the Postgres contract: postings and alerts are
// unique per (watch, key), an alert needs its posting, and saveCheck is all or nothing. For job
// tests and local runs without a database; `snapshot()` shows everything stored.

export interface StoredPosting {
  watchId: string;
  key: string;
  title: string;
  url: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
}

export interface StoredAlert {
  watchId: string;
  postingKey: string;
  matchedKeywords: string[];
  sentAt: Date | null;
  createdAt: Date;
}

export interface MemoryState {
  watches: WatchForCheck[];
  postings: StoredPosting[];
  alerts: StoredAlert[];
  /** Watch owners' addresses, for the outbox. */
  users: { id: string; email: string }[];
}

export type MemoryStore = WatchCheckStore & AlertOutbox & { snapshot(): MemoryState };

export function createMemoryStore(initial: Partial<MemoryState> = {}): MemoryStore {
  let state: MemoryState = structuredClone({
    watches: initial.watches ?? [],
    postings: initial.postings ?? [],
    alerts: initial.alerts ?? [],
    users: initial.users ?? [],
  });

  const findWatch = (s: MemoryState, id: string) => s.watches.find((w) => w.id === id);
  const findPosting = (s: MemoryState, watchId: string, key: string) =>
    s.postings.find((p) => p.watchId === watchId && p.key === key);
  const unsent = (watchId: string) =>
    state.alerts.filter((a) => a.watchId === watchId && a.sentAt === null);

  const applyUpdate = (watch: WatchForCheck, { validators, ...health }: HealthUpdate) => {
    for (const [field, value] of Object.entries(health)) {
      if (value !== undefined) Object.assign(watch, { [field]: value });
    }
    if (validators) watch.validators = { ...validators };
  };

  return {
    snapshot: () => structuredClone(state),

    async loadWatch(watchId) {
      const watch = findWatch(state, watchId);
      return watch ? structuredClone(watch) : null;
    },

    async findStoredKeys(watchId, keys) {
      return new Set(keys.filter((key) => findPosting(state, watchId, key)));
    },

    async updateWatch(watchId, update) {
      const watch = findWatch(state, watchId);
      if (watch) applyUpdate(watch, update);
    },

    async saveCheck({ watchId, now, newPostings, seenKeys, alerts, watch }: SaveCheckInput) {
      // Work on a copy and swap it in only if every step succeeds (one transaction).
      const next = structuredClone(state);
      const target = findWatch(next, watchId);
      if (!target) throw new Error(`saveCheck: watch ${watchId} not found`);

      for (const p of newPostings) {
        if (findPosting(next, watchId, p.key)) continue;
        next.postings.push({ ...p, watchId, firstSeenAt: now, lastSeenAt: now });
      }
      for (const key of seenKeys) {
        const stored = findPosting(next, watchId, key);
        if (stored) stored.lastSeenAt = now;
      }
      for (const a of alerts) {
        if (!findPosting(next, watchId, a.postingKey)) {
          throw new Error(`saveCheck: alert for unknown posting ${a.postingKey}`);
        }
        if (next.alerts.some((s) => s.watchId === watchId && s.postingKey === a.postingKey)) {
          continue;
        }
        next.alerts.push({ ...a, watchId, sentAt: null, createdAt: now });
      }
      applyUpdate(target, watch);
      state = next;
    },

    async hasUnsentAlerts(watchId) {
      return unsent(watchId).length > 0;
    },

    async loadUnsentAlerts(watchId) {
      const watch = findWatch(state, watchId);
      const owner = watch && state.users.find((u) => u.id === watch.userId);
      if (!watch || !owner) return null;
      const alerts = unsent(watchId)
        .sort(
          (a, b) =>
            a.createdAt.getTime() - b.createdAt.getTime() ||
            a.postingKey.localeCompare(b.postingKey),
        )
        .map(({ postingKey, matchedKeywords }) => {
          const { title, url } = findPosting(state, watchId, postingKey)!;
          return { postingKey, title, url, matchedKeywords: [...matchedKeywords] };
        });
      return {
        to: owner.email,
        watch: { id: watch.id, url: watch.url, pausedAt: watch.pausedAt },
        alerts,
      };
    },

    async markAlertsSent(watchId, postingKeys, sentAt) {
      for (const a of unsent(watchId)) {
        if (postingKeys.includes(a.postingKey)) a.sentAt = sentAt;
      }
    },
  };
}
