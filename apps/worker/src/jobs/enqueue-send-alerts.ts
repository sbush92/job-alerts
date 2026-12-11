import { SEND_ALERTS_QUEUE, type SendAlertsPayload } from '@job-alerts/shared';
import type { JobsOptions, Queue } from 'bullmq';

/** Queues a send-alerts job for the watch, unless one is already waiting, delayed or active. */
export type EnqueueSendAlerts = (watchId: string) => Promise<void>;

/**
 * Retries cover temporary email failures (docs/specs/watch-check.md, Decision 8): 5 attempts,
 * 30 s, 60 s, 120 s, 240 s apart. No custom job id: deduplication by watch id merges duplicates
 * while a job is pending and releases the watch once it finishes, so the next check can queue again.
 */
export const sendAlertsJobOptions = (watchId: string): JobsOptions => ({
  deduplication: { id: watchId },
  attempts: 5,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: true,
  removeOnFail: 1000,
});

/** One send-alerts job per watch on the given queue (AC-25). */
export function createEnqueueSendAlerts(queue: Queue<SendAlertsPayload>): EnqueueSendAlerts {
  return async (watchId) => {
    await queue.add(SEND_ALERTS_QUEUE, { watchId }, sendAlertsJobOptions(watchId));
  };
}
