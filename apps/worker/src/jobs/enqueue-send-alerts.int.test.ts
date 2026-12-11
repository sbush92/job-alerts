import { randomUUID } from 'node:crypto';
import type { SendAlertsPayload } from '@job-alerts/shared';
import { Queue, Worker } from 'bullmq';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { redisConnectionOptions } from '../redis.ts';
import { createEnqueueSendAlerts } from './enqueue-send-alerts.ts';

// Queuing send-alerts in real Redis (docs/specs/watch-check.md, Decision 8, AC-25): one job per
// watch however often a check asks, with retries for temporary email failures. Each test uses
// its own queue name, obliterated afterwards.

const redisUrl = new URL(inject('redisUrl'));
const connection = redisConnectionOptions(inject('redisUrl'));

const WATCH_A = '0194f3a2-7c1e-7b52-9d4a-3f6e8a1b2c3d';
const WATCH_B = '0194f3a2-7c1e-7b52-9d4a-3f6e8a1b2c3e';

describe('watch-check', () => {
  const cleanup: Array<() => Promise<unknown>> = [];

  afterAll(async () => {
    for (const fn of cleanup.reverse()) await fn();
  });

  beforeAll(() => {
    expect(redisUrl.protocol).toBe('redis:');
  });

  async function setup() {
    const name = `test-send-alerts-${randomUUID()}`;
    const queue = new Queue<SendAlertsPayload>(name, { connection });
    await queue.waitUntilReady();
    cleanup.push(async () => {
      await queue.obliterate({ force: true });
      await queue.close();
    });
    return { name, queue, enqueue: createEnqueueSendAlerts(queue) };
  }

  it('AC-25: enqueuing send-alerts twice for one watch leaves exactly 1 job for it', async () => {
    const { queue, enqueue } = await setup();

    await enqueue(WATCH_A);
    await enqueue(WATCH_A);

    const jobs = await queue.getJobs(['waiting', 'delayed', 'active']);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.data).toEqual({ watchId: WATCH_A });
  });

  it('AC-25: different watches get a job each', async () => {
    const { queue, enqueue } = await setup();

    await enqueue(WATCH_A);
    await enqueue(WATCH_B);
    await enqueue(WATCH_A);

    const jobs = await queue.getJobs(['waiting', 'delayed', 'active']);
    expect(jobs.map((j) => j.data.watchId).sort()).toEqual([WATCH_A, WATCH_B].sort());
  });

  it('watch-check enqueue: the job retries 5 times with exponential backoff from 30 s and is cleaned up', async () => {
    const { queue, enqueue } = await setup();

    await enqueue(WATCH_A);

    const [job] = await queue.getJobs(['waiting']);
    expect(job!.opts).toMatchObject({
      attempts: 5,
      backoff: { type: 'exponential', delay: 30_000 },
      removeOnComplete: true,
      removeOnFail: 1000,
      deduplication: { id: WATCH_A },
    });
    // No custom job id: a job id would block re-adding the watch until the finished job is removed.
    expect(job!.id).not.toBe(WATCH_A);
  });

  it('AC-25: once the watch’s job has finished, the next enqueue adds a new job', async () => {
    const { name, queue, enqueue } = await setup();

    await enqueue(WATCH_A);
    const worker = new Worker<SendAlertsPayload>(name, async () => {}, { connection });
    const completed = new Promise<void>((resolve) => worker.once('completed', () => resolve()));
    await completed;
    await worker.close();

    await enqueue(WATCH_A);

    const jobs = await queue.getJobs(['waiting', 'delayed', 'active']);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.data).toEqual({ watchId: WATCH_A });
  });
});
