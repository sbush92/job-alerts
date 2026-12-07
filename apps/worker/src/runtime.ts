import { UnrecoverableError, Worker } from 'bullmq';
import type { ConnectionOptions } from 'bullmq';
import type { Deps, Registry } from './registry.ts';

export const SHUTDOWN_TIMEOUT_MS = 10_000;

export interface Runtime {
  queues: string[];
  /** Stop taking jobs, wait for active ones (up to the timeout), then force-close. */
  close(): Promise<void>;
}

export async function startWorkers({
  connection,
  registry,
  deps,
  concurrency = 1,
  shutdownTimeoutMs = SHUTDOWN_TIMEOUT_MS,
}: {
  connection: ConnectionOptions;
  registry: Registry;
  deps: Deps;
  concurrency?: number;
  shutdownTimeoutMs?: number;
}): Promise<Runtime> {
  const workers = Object.entries(registry).map(([queue, entry]) => {
    const worker = new Worker(
      queue,
      async (job) => {
        const parsed = entry.schema.safeParse(job.data);
        if (!parsed.success) {
          // Retrying cannot fix a bad payload.
          throw new UnrecoverableError(`Invalid payload for queue ${queue}`);
        }
        await entry.process(parsed.data as never, deps);
      },
      { connection, concurrency },
    );
    worker.on('error', (error) => deps.logger.error({ err: error, queue }, 'worker error'));
    worker.on('failed', (job, error) =>
      deps.logger.error({ err: error, queue, jobId: job?.id }, 'job failed'),
    );
    return worker;
  });
  await Promise.all(workers.map((worker) => worker.waitUntilReady()));

  return {
    queues: Object.keys(registry),
    async close() {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), shutdownTimeoutMs);
      });
      const graceful = Promise.all(workers.map((worker) => worker.close())).then(() => 'done');
      const outcome = await Promise.race([graceful, timeout]);
      clearTimeout(timer);
      if (outcome === 'timeout') {
        deps.logger.warn({}, 'active jobs did not finish in time, forcing close');
        // worker.close(true) would return the pending graceful close, so release the Redis
        // connections directly. The stalled-job checker recovers the interrupted job later.
        await Promise.all(workers.map((worker) => worker.backend.disconnect()));
      }
    },
  };
}

interface SignalTarget {
  once(signal: 'SIGTERM' | 'SIGINT', listener: () => void): unknown;
}

/** Run `shutdown` once on SIGTERM or SIGINT, then call `exit(0)` (`exit(1)` if it fails). */
export function registerShutdown(
  target: SignalTarget,
  shutdown: () => Promise<void>,
  exit: (code: number) => void,
): void {
  let started = false;
  const handler = () => {
    if (started) return;
    started = true;
    shutdown().then(
      () => exit(0),
      () => exit(1),
    );
  };
  target.once('SIGTERM', handler);
  target.once('SIGINT', handler);
}
