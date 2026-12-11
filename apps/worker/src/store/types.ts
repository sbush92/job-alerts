import type { Posting } from '@job-alerts/shared';
import type { Validators } from '../fetch/types.ts';

// The storage the watch-check job needs (docs/specs/watch-check.md). Implemented over Postgres by
// `createWatchCheckStore` and in memory for job tests, so it names only what a check reads and
// writes, never a table or query.

/** `failing` after 3 consecutive failed checks, `empty` when a page that had postings shows 0. */
export type WatchStatus = 'ok' | 'failing' | 'empty';

/** The watch's health fields, written by every check that isn't stopped by a pause. */
export interface WatchHealth {
  status: WatchStatus;
  /** Set by the first successful extraction. Null means the next success is the baseline. */
  baselinedAt: Date | null;
  /** Every attempt. */
  lastCheckedAt: Date | null;
  /** Every successful fetch, including not modified. */
  lastSucceededAt: Date | null;
  /** When new postings were last found. */
  lastChangedAt: Date | null;
  /** Postings found by the last successful, non-suspect extraction. Null before the first one. */
  lastPostingCount: number | null;
  consecutiveFailures: number;
  lastError: string | null;
}

/** Everything a check needs to know about its watch. */
export interface WatchForCheck extends WatchHealth {
  id: string;
  /** The owner, who receives the alert email. */
  userId: string;
  url: string;
  includeKeywords: string[];
  excludeKeywords: string[];
  /** Non-null means paused: the check stops without changing anything. */
  pausedAt: Date | null;
  /** Conditional-request validators from the last successful fetch. */
  validators: Validators;
}

/** A partial watch update: fields left out keep their stored value; `null` clears a field. */
export type HealthUpdate = Partial<WatchHealth> & { validators?: Validators };

/** An unsent alert for a new posting that matched the watch's keywords. */
export interface NewAlert {
  postingKey: string;
  matchedKeywords: string[];
}

/** What one successful check writes. `saveCheck` stores all of it or none of it. */
export interface SaveCheckInput {
  watchId: string;
  /** The check time: `firstSeenAt` and `lastSeenAt` of new postings, `lastSeenAt` of seen ones. */
  now: Date;
  /** Postings whose key isn't stored for this watch. A key stored meanwhile is left as it is. */
  newPostings: Posting[];
  /** Keys of stored postings found on the page again. Stored postings not listed are untouched. */
  seenKeys: string[];
  /** Alerts for postings in `newPostings`. An alert already stored for the key is left as it is. */
  alerts: NewAlert[];
  watch: HealthUpdate;
}

export interface WatchCheckStore {
  /** The watch, or null if it doesn't exist (deleted). */
  loadWatch(watchId: string): Promise<WatchForCheck | null>;
  /** The subset of `keys` already stored as postings of this watch. */
  findStoredKeys(watchId: string, keys: readonly string[]): Promise<Set<string>>;
  /** Updates the watch only (a failed, not-modified or suspect-empty check). No-op if missing. */
  updateWatch(watchId: string, update: HealthUpdate): Promise<void>;
  /**
   * In one transaction: inserts new postings, updates `lastSeenAt` of seen ones, inserts alerts
   * and updates the watch. If any step fails, nothing is stored and the call rejects (AC-24).
   * Safe to repeat: duplicates of stored postings and alerts are skipped.
   */
  saveCheck(input: SaveCheckInput): Promise<void>;
}

/** An unsent alert with the posting it is for. */
export interface UnsentAlert {
  postingKey: string;
  title: string;
  url: string;
  matchedKeywords: string[];
}

/** What send-alerts needs for one watch: the owner's address, the watch and its unsent alerts. */
export interface UnsentAlerts {
  to: string;
  watch: { id: string; url: string; pausedAt: Date | null };
  alerts: UnsentAlert[];
}

/** The alert outbox: alert rows whose `sentAt` is null (spec Decision 8). */
export interface AlertOutbox {
  /** True if the watch has at least one unsent alert. */
  hasUnsentAlerts(watchId: string): Promise<boolean>;
  /** The watch's unsent alerts, or null if the watch doesn't exist (deleted). */
  loadUnsentAlerts(watchId: string): Promise<UnsentAlerts | null>;
  /** Sets `sentAt` on the given alerts of this watch that are still unsent. */
  markAlertsSent(watchId: string, postingKeys: readonly string[], sentAt: Date): Promise<void>;
}
