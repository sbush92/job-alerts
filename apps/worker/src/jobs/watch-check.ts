import type { WatchCheckPayload } from '@job-alerts/shared';
import type { ExtractResult, Page } from '../extract/index.ts';
import type { FetchPage, Validators } from '../fetch/types.ts';
import type { MatchPosting } from '../match/types.ts';
import type { Logger } from '../registry.ts';
import type { AlertOutbox, NewAlert, WatchCheckStore, WatchHealth } from '../store/types.ts';
import type { EnqueueSendAlerts } from './enqueue-send-alerts.ts';
import { isSuspectEmpty, nextHealth, type CheckOutcome } from './watch-health.ts';

export interface WatchCheckDeps {
  store: WatchCheckStore;
  outbox: AlertOutbox;
  fetchPage: FetchPage;
  extract: (page: Page) => ExtractResult;
  match: MatchPosting;
  /** Queues one send-alerts job per watch (`createEnqueueSendAlerts`). */
  enqueueSendAlerts: EnqueueSendAlerts;
  clock: () => Date;
  logger: Logger;
}

const NO_VALIDATORS: Validators = { etag: null, lastModified: null, contentHash: null };

/**
 * One check of one watch (docs/specs/watch-check.md): fetch, extract, then baseline, or store the
 * new postings with an unsent alert for each that matches the keywords. Failed fetches and
 * extractions update the watch's health and never throw. After every successful check, a watch
 * with unsent alerts gets a send-alerts job (Decision 8).
 */
export async function processWatchCheck(
  payload: WatchCheckPayload,
  deps: WatchCheckDeps,
): Promise<void> {
  const succeeded = await checkWatch(payload, deps);
  if (succeeded && (await deps.outbox.hasUnsentAlerts(payload.watchId))) {
    await deps.enqueueSendAlerts(payload.watchId);
  }
}

/** Runs the check. True if it succeeded (fetched, not modified or suspect empty). */
async function checkWatch(
  { watchId }: WatchCheckPayload,
  { store, fetchPage, extract, match, clock, logger }: WatchCheckDeps,
): Promise<boolean> {
  const watch = await store.loadWatch(watchId);
  if (!watch) {
    logger.info({ watchId }, 'watch-check: watch not found, nothing checked');
    return false;
  }
  if (watch.pausedAt) {
    logger.info({ watchId }, 'watch-check: watch paused, nothing checked');
    return false;
  }

  const now = clock();
  const health = (outcome: CheckOutcome): WatchHealth => nextHealth(watch, outcome, now);
  const fail = async (message: string) => {
    logger.warn({ watchId, error: message }, 'watch-check: check failed');
    await store.updateWatch(watchId, health({ kind: 'failed', message }));
    return false;
  };

  // Until a baseline exists, a 304 would leave nothing to baseline from.
  const validators = watch.baselinedAt ? watch.validators : NO_VALIDATORS;
  const fetched = await fetchPage({ url: watch.url, validators });

  if (fetched.kind === 'failed') return fail(fetched.message);
  if (fetched.kind === 'not-modified') {
    await store.updateWatch(watchId, {
      ...health({ kind: 'not-modified' }),
      validators: fetched.validators,
    });
    return true;
  }

  const extracted = extract({
    body: fetched.body,
    url: fetched.url,
    contentType: fetched.contentType,
  });
  // Validators are not saved, so the next check extracts the page again (Decision 9).
  if (!extracted.ok) return fail(extracted.message);

  const { postings } = extracted;
  const update = health({ kind: 'extracted', postingCount: postings.length });

  if (isSuspectEmpty(watch, postings.length)) {
    // Not saving validators: a fixed extractor re-reads the page even if it hasn't changed.
    logger.warn({ watchId }, 'watch-check: page that had postings extracted 0, marked empty');
    await store.updateWatch(watchId, update);
    return true;
  }

  if (!watch.baselinedAt) {
    await store.saveCheck({
      watchId,
      now,
      newPostings: postings,
      seenKeys: [],
      alerts: [],
      watch: { ...update, validators: fetched.validators },
    });
    return true;
  }

  // New = keys not stored for this watch. Only new postings can alert (AC-9, AC-10, AC-19).
  const keys = postings.map((p) => p.key);
  const stored = await store.findStoredKeys(watchId, keys);
  const newPostings = postings.filter((p) => !stored.has(p.key));
  const keywords = { include: watch.includeKeywords, exclude: watch.excludeKeywords };
  const alerts: NewAlert[] = [];
  for (const posting of newPostings) {
    const { matches, matchedKeywords } = match(posting, keywords);
    if (matches) alerts.push({ postingKey: posting.key, matchedKeywords });
  }

  await store.saveCheck({
    watchId,
    now,
    newPostings,
    seenKeys: keys,
    alerts,
    watch: {
      ...update,
      ...(newPostings.length > 0 ? { lastChangedAt: now } : {}),
      validators: fetched.validators,
    },
  });
  if (newPostings.length > 0) {
    logger.info(
      { watchId, newPostings: newPostings.length, alerts: alerts.length },
      'watch-check: new postings stored',
    );
  }
  return true;
}
