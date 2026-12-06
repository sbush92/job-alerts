import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { Db } from '@job-alerts/db';
import { Queue, QueueEvents } from 'bullmq';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { z } from 'zod';
import { redisConnectionOptions } from './redis.ts';
import { defineProcessor, type Deps } from './registry.ts';
import { registerShutdown, startWorkers } from './runtime.ts';

const redisUrl = new URL(inject('redisUrl'));
const connection = redisConnectionOptions(inject('redisUrl'));
const deps: Deps = {
  db: {} as Db,
  logger: { info() {}, error() {}, warn() {}, debug() {} },
  clock: () => new Date(),
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(check: () => Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await sleep(25);
  }
}

describe('monorepo-bootstrap', () => {
  const schema = z.strictObject({ n: z.number() });
  const cleanup: Array<() => Promise<unknown>> = [];

  afterAll(async () => {
    for (const fn of cleanup.reverse()) await fn();
  });

  async function setup(
    process: (payload: { n: number }) => Promise<void>,
    concurrency = 1,
    shutdownTimeoutMs?: number,
  ) {
    const name = `test-${randomUUID()}`;
    const queue = new Queue(name, { connection });
    const events = new QueueEvents(name, { connection });
    await events.waitUntilReady();
    const runtime = await startWorkers({
      connection,
      registry: { [name]: defineProcessor({ schema, process }) },
      deps,
      concurrency,
      ...(shutdownTimeoutMs === undefined ? {} : { shutdownTimeoutMs }),
    });
    cleanup.push(
      () => runtime.close(),
      async () => {
        await queue.obliterate({ force: true });
        await queue.close();
        await events.close();
      },
    );
    return { queue, events, runtime };
  }

  beforeAll(() => {
    expect(redisUrl.protocol).toBe('redis:');
  });

  it('AC-7: the processor receives the parsed payload and the job completes', async () => {
    const spy = vi.fn(async (_payload: { n: number }) => {});
    const { queue, events } = await setup(spy);

    const job = await queue.add('run', { n: 1 });
    await job.waitUntilFinished(events, 8000);

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![0]).toEqual({ n: 1 });
    expect(await job.isCompleted()).toBe(true);
  });

  it('AC-7: a payload that fails its schema fails the job without calling the processor', async () => {
    const spy = vi.fn(async (_payload: { n: number }) => {});
    const { queue, events } = await setup(spy);

    const job = await queue.add('run', { n: 'x' });
    await expect(job.waitUntilFinished(events, 8000)).rejects.toThrow();

    expect(await job.isFailed()).toBe(true);
    expect(spy).not.toHaveBeenCalled();
  });

  it('AC-8: SIGTERM lets the active job finish, starts no new job, and resolves within 10 s', async () => {
    let started = 0;
    const spy = vi.fn(async (_payload: { n: number }) => {
      started += 1;
      await sleep(1000);
    });
    const { queue, runtime } = await setup(spy, 1);

    const a = await queue.add('run', { n: 1 });
    await waitFor(async () => (await a.isActive()) && started === 1);
    const b = await queue.add('run', { n: 2 });

    const emitter = new EventEmitter();
    const exit = vi.fn();
    const shutdown = vi.fn(() => runtime.close());
    registerShutdown(emitter as never, shutdown, exit as never);

    const begin = Date.now();
    emitter.emit('SIGTERM');
    await waitFor(async () => exit.mock.calls.length > 0, 10_000);
    const elapsed = Date.now() - begin;

    expect(elapsed).toBeLessThan(10_000);
    expect(exit).toHaveBeenCalledWith(0);
    expect(await a.isCompleted()).toBe(true);
    expect(await b.isWaiting()).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('AC-8: close() resolves within the shutdown timeout even if the active job is still running', async () => {
    let started = 0;
    const spy = vi.fn(async (_payload: { n: number }) => {
      started += 1;
      await sleep(6000);
    });
    const { queue, runtime } = await setup(spy, 1, 1000);

    const a = await queue.add('run', { n: 1 });
    await waitFor(async () => (await a.isActive()) && started === 1);

    const begin = Date.now();
    await runtime.close();
    const elapsed = Date.now() - begin;

    expect(elapsed).toBeLessThan(2500);
  }, 20_000);
});
