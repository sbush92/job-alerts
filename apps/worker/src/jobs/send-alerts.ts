import type { SendAlertsPayload } from '@job-alerts/shared';
import { UnrecoverableError } from 'bullmq';
import type { DeliverAlerts } from '../notify/types.ts';
import type { Logger } from '../registry.ts';
import type { AlertOutbox } from '../store/types.ts';

export interface SendAlertsDeps {
  outbox: AlertOutbox;
  deliverAlerts: DeliverAlerts;
  clock: () => Date;
  logger: Logger;
}

/**
 * Emails one watch's unsent alerts in one message, then sets their `sentAt` (spec Decision 8).
 * A temporary send failure throws so BullMQ retries; a permanent one throws `UnrecoverableError`.
 * Either way `sentAt` stays null. A deleted or paused watch, or no unsent alerts, sends nothing.
 */
export async function processSendAlerts(
  { watchId }: SendAlertsPayload,
  { outbox, deliverAlerts, clock, logger }: SendAlertsDeps,
): Promise<void> {
  const unsent = await outbox.loadUnsentAlerts(watchId);
  if (!unsent) {
    logger.info({ watchId }, 'send-alerts: watch not found, nothing sent');
    return;
  }
  if (unsent.watch.pausedAt) {
    logger.info({ watchId }, 'send-alerts: watch paused, nothing sent');
    return;
  }
  if (unsent.alerts.length === 0) return;

  const result = await deliverAlerts({
    to: unsent.to,
    watch: { id: unsent.watch.id, url: unsent.watch.url },
    postings: unsent.alerts.map(({ postingKey, title, url, matchedKeywords }) => ({
      key: postingKey,
      title,
      url,
      matchedKeywords,
    })),
  });

  if (!result.ok) {
    if (result.permanent) {
      logger.error(
        { watchId, alerts: unsent.alerts.length, error: result.message },
        'send-alerts: permanent email failure, not retrying',
      );
      throw new UnrecoverableError(`send-alerts: ${result.message}`);
    }
    throw new Error(`send-alerts: temporary email failure: ${result.message}`);
  }

  await outbox.markAlertsSent(
    watchId,
    unsent.alerts.map((a) => a.postingKey),
    clock(),
  );
}
