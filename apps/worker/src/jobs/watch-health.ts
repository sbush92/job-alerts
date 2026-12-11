import type { WatchHealth } from '../store/types.ts';

// How one check changes a watch's health fields (docs/specs/watch-check.md, Decisions 2, 6, 7, 9).

/** Consecutive failed checks that set `status` to `failing` (Decision 2). */
export const FAILING_AFTER = 3;

export type CheckOutcome =
  /** The fetch failed, or extraction returned `ok: false` (Decision 9). */
  | { kind: 'failed'; message: string }
  /** HTTP 304 or identical content: a success that extracts nothing. */
  | { kind: 'not-modified' }
  /** Extraction succeeded with `postingCount` postings. */
  | { kind: 'extracted'; postingCount: number };

/** True when a baselined page that last had postings now extracts none (AC-16, AC-23). */
export function isSuspectEmpty(watch: WatchHealth, postingCount: number): boolean {
  return watch.baselinedAt !== null && postingCount === 0 && (watch.lastPostingCount ?? 0) >= 1;
}

/** The watch's health after a check at `now`. Pure. */
export function nextHealth(watch: WatchHealth, outcome: CheckOutcome, now: Date): WatchHealth {
  if (outcome.kind === 'failed') {
    const consecutiveFailures = watch.consecutiveFailures + 1;
    return {
      ...watch,
      status: consecutiveFailures >= FAILING_AFTER ? 'failing' : watch.status,
      lastCheckedAt: now,
      consecutiveFailures,
      lastError: outcome.message,
    };
  }

  const succeeded: WatchHealth = {
    ...watch,
    lastCheckedAt: now,
    lastSucceededAt: now,
    consecutiveFailures: 0,
    lastError: null,
  };

  // Not modified clears `failing` only: an `empty` page that hasn't changed is still empty.
  if (outcome.kind === 'not-modified') {
    return { ...succeeded, status: watch.status === 'failing' ? 'ok' : watch.status };
  }

  // A suspect empty page keeps the last good count, so a run of empty checks stays `empty`.
  if (isSuspectEmpty(watch, outcome.postingCount)) return { ...succeeded, status: 'empty' };

  return {
    ...succeeded,
    status: 'ok',
    baselinedAt: watch.baselinedAt ?? now,
    lastPostingCount: outcome.postingCount,
  };
}
