import type { WatchCheckPayload } from '@job-alerts/shared';
import type { ExtractResult, Page } from '../extract/index.ts';
import type { FetchPage, Validators } from '../fetch/types.ts';
import type { MatchPosting } from '../match/types.ts';
import type { Logger } from '../registry.ts';
import type { WatchCheckStore, WatchHealth } from '../store/types.ts';
import { isSuspectEmpty, nextHealth, type CheckOutcome } from './watch-health.ts';

export interface WatchCheckDeps {
  store: WatchCheckStore;
  fetchPage: FetchPage;
  extract: (page: Page) => ExtractResult;
  match: MatchPosting;
  clock: () => Date;
  logger: Logger;
}

const NO_VALIDATORS: Validators = { etag: null, lastModified: null, contentHash: null };

/**
 * One check of one watch (docs/specs/watch-check.md): fetch, extract, then baseline or record
 * the postings seen. Failed fetches and extractions update the watch's health and never throw.
 */
export async function processWatchCheck(
  { watchId }: WatchCheckPayload,
  { store, fetchPage, extract, clock, logger }: WatchCheckDeps,
): Promise<void> {
  const watch = await store.loadWatch(watchId);
  if (!watch) {
    logger.info({ watchId }, 'watch-check: watch not found, nothing checked');
    return;
  }
  if (watch.pausedAt) {
    logger.info({ watchId }, 'watch-check: watch paused, nothing checked');
    return;
  }

  const now = clock();
  const health = (outcome: CheckOutcome): WatchHealth => nextHealth(watch, outcome, now);
  const fail = async (message: string) => {
    logger.warn({ watchId, error: message }, 'watch-check: check failed');
    await store.updateWatch(watchId, health({ kind: 'failed', message }));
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
    return;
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
    return;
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
    return;
  }

  const stored = await store.findStoredKeys(
    watchId,
    postings.map((p) => p.key),
  );
  await store.saveCheck({
    watchId,
    now,
    newPostings: [],
    seenKeys: [...stored],
    alerts: [],
    watch: { ...update, validators: fetched.validators },
  });
}
