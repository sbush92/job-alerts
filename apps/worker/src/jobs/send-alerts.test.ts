import { UnrecoverableError } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';
import type { DeliverAlerts, DeliverAlertsInput, DeliverAlertsResult } from '../notify/types.ts';
import type { Logger } from '../registry.ts';
import type { AlertOutbox, UnsentAlerts } from '../store/types.ts';
import { processSendAlerts } from './send-alerts.ts';

// The send-alerts job (docs/specs/watch-check.md, Decision 8): one email listing a watch's unsent
// alerts, then `sentAt`. The outbox and the email sender are fakes; the Postgres outbox has its
// own integration tests (store/alert-outbox.int.test.ts).

const WATCH_ID = '0194f3a2-7c1e-7b52-9d4a-3f6e8a1b2c3d';
const OTHER_WATCH_ID = '0194f3a2-7c1e-7b52-9d4a-3f6e8a1b2c3e';
const T0 = new Date('2026-12-01T10:00:00.000Z');
const T1 = new Date('2026-12-01T11:00:00.000Z');

interface FakeAlert {
  watchId: string;
  postingKey: string;
  title: string;
  url: string;
  matchedKeywords: string[];
  sentAt: Date | null;
}

interface FakeWatch {
  id: string;
  url: string;
  ownerEmail: string;
  pausedAt: Date | null;
}

/** An in-memory outbox with the same contract as the Postgres one. */
function fakeOutbox(watches: FakeWatch[], alerts: FakeAlert[]) {
  const unsent = (watchId: string) =>
    alerts.filter((a) => a.watchId === watchId && a.sentAt === null);
  const outbox: AlertOutbox = {
    async hasUnsentAlerts(watchId) {
      return unsent(watchId).length > 0;
    },
    async loadUnsentAlerts(watchId): Promise<UnsentAlerts | null> {
      const watch = watches.find((w) => w.id === watchId);
      if (!watch) return null;
      return {
        watch: { id: watch.id, url: watch.url, pausedAt: watch.pausedAt },
        to: watch.ownerEmail,
        alerts: unsent(watchId).map(({ postingKey, title, url, matchedKeywords }) => ({
          postingKey,
          title,
          url,
          matchedKeywords,
        })),
      };
    },
    async markAlertsSent(watchId, postingKeys, sentAt) {
      for (const a of alerts) {
        if (a.watchId === watchId && postingKeys.includes(a.postingKey) && a.sentAt === null) {
          a.sentAt = sentAt;
        }
      }
    },
  };
  return outbox;
}

const watch = (values: Partial<FakeWatch> = {}): FakeWatch => ({
  id: WATCH_ID,
  url: 'https://example.com/careers',
  ownerEmail: 'owner@example.com',
  pausedAt: null,
  ...values,
});

const alert = (n: number, values: Partial<FakeAlert> = {}): FakeAlert => ({
  watchId: WATCH_ID,
  postingKey: `https://example.com/jobs/${n}`,
  title: `Engineer ${n}`,
  url: `https://example.com/jobs/${n}`,
  matchedKeywords: ['engineer'],
  sentAt: null,
  ...values,
});

/** Records every email; answers with the queued results in order, then `{ ok: true }`. */
function fakeDeliver(...results: DeliverAlertsResult[]) {
  const sent: DeliverAlertsInput[] = [];
  const attempts: DeliverAlertsInput[] = [];
  const deliverAlerts: DeliverAlerts = async (input) => {
    attempts.push(input);
    const result = results.shift() ?? { ok: true };
    if (result.ok) sent.push(input);
    return result;
  };
  return { deliverAlerts, sent, attempts };
}

const silentLogger = (): Logger => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
});

function setup(watches: FakeWatch[], alerts: FakeAlert[], ...results: DeliverAlertsResult[]) {
  const deliver = fakeDeliver(...results);
  const logger = silentLogger();
  const deps = {
    outbox: fakeOutbox(watches, alerts),
    deliverAlerts: deliver.deliverAlerts,
    clock: () => T1,
    logger,
  };
  const run = () => processSendAlerts({ watchId: WATCH_ID }, deps);
  return { run, deliver, logger, alerts };
}

const TEMPORARY = { ok: false, permanent: false, message: 'Resend 503' } as const;
const PERMANENT = { ok: false, permanent: true, message: 'Resend 422: invalid recipient' } as const;

describe('watch-check', () => {
  it('AC-12: when the email send failed and the job retries, the email is sent and sentAt is set, 1 email delivered in total', async () => {
    const { run, deliver, alerts } = setup([watch()], [alert(1)], TEMPORARY);

    await expect(run()).rejects.toThrow();
    expect(alerts[0]!.sentAt).toBeNull();

    await expect(run()).resolves.toBeUndefined();
    expect(deliver.sent).toHaveLength(1);
    expect(alerts[0]!.sentAt).toEqual(T1);

    // A further retry finds nothing unsent and sends nothing.
    await run();
    expect(deliver.sent).toHaveLength(1);
  });

  it('AC-26: on a temporary email failure the job throws a retryable error and sentAt stays null', async () => {
    const { run, deliver, alerts } = setup([watch()], [alert(1), alert(2)], TEMPORARY);

    const error = await run().then(
      () => null,
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(UnrecoverableError);
    expect(deliver.attempts).toHaveLength(1);
    expect(alerts.map((a) => a.sentAt)).toEqual([null, null]);
  });

  it('AC-26: when the email sender itself throws, the job throws and sentAt stays null', async () => {
    const { alerts } = setup([watch()], [alert(1)]);
    const deps = {
      outbox: fakeOutbox([watch()], alerts),
      deliverAlerts: async () => {
        throw new Error('socket hang up');
      },
      clock: () => T1,
      logger: silentLogger(),
    };

    await expect(processSendAlerts({ watchId: WATCH_ID }, deps)).rejects.toThrow();
    expect(alerts[0]!.sentAt).toBeNull();
  });

  it('watch-check send-alerts: sends one email to the owner listing every unsent alert with its title, URL and matched keywords', async () => {
    const { run, deliver } = setup(
      [watch()],
      [
        alert(1, { matchedKeywords: ['engineer', 'remote'] }),
        alert(2, { title: 'Designer', matchedKeywords: ['design'] }),
      ],
    );

    await run();

    expect(deliver.sent).toEqual([
      {
        to: 'owner@example.com',
        watch: { id: WATCH_ID, url: 'https://example.com/careers' },
        postings: [
          {
            key: 'https://example.com/jobs/1',
            title: 'Engineer 1',
            url: 'https://example.com/jobs/1',
            matchedKeywords: ['engineer', 'remote'],
          },
          {
            key: 'https://example.com/jobs/2',
            title: 'Designer',
            url: 'https://example.com/jobs/2',
            matchedKeywords: ['design'],
          },
        ],
      },
    ]);
  });

  it("watch-check send-alerts: leaves out alerts already sent and other watches' alerts, and marks only the ones it sent", async () => {
    const { run, deliver, alerts } = setup(
      [watch(), watch({ id: OTHER_WATCH_ID })],
      [alert(1, { sentAt: T0 }), alert(2), alert(3, { watchId: OTHER_WATCH_ID })],
    );

    await run();

    expect(deliver.sent.map((e) => e.postings.map((p) => p.key))).toEqual([
      ['https://example.com/jobs/2'],
    ]);
    expect(alerts.map((a) => a.sentAt)).toEqual([T0, T1, null]);
  });

  it('watch-check send-alerts: with no unsent alerts, sends no email', async () => {
    const { run, deliver } = setup([watch()], [alert(1, { sentAt: T0 })]);

    await expect(run()).resolves.toBeUndefined();
    expect(deliver.attempts).toHaveLength(0);
  });

  it('watch-check send-alerts: on a permanent email failure, logs and throws UnrecoverableError, and sentAt stays null', async () => {
    const { run, deliver, alerts, logger } = setup([watch()], [alert(1)], PERMANENT);

    await expect(run()).rejects.toBeInstanceOf(UnrecoverableError);
    expect(deliver.attempts).toHaveLength(1);
    expect(alerts[0]!.sentAt).toBeNull();
    expect(logger.error).toHaveBeenCalled();
  });

  it('watch-check send-alerts: for a deleted watch, sends nothing and completes', async () => {
    const { run, deliver } = setup([], [alert(1)]);

    await expect(run()).resolves.toBeUndefined();
    expect(deliver.attempts).toHaveLength(0);
  });

  it('watch-check send-alerts: for a paused watch, sends nothing, leaves sentAt null and completes', async () => {
    const { run, deliver, alerts } = setup([watch({ pausedAt: T0 })], [alert(1)]);

    await expect(run()).resolves.toBeUndefined();
    expect(deliver.attempts).toHaveLength(0);
    expect(alerts[0]!.sentAt).toBeNull();
  });
});
