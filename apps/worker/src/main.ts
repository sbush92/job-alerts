import { createDb } from '@job-alerts/db';
import { Redis } from 'ioredis';
import { pino } from 'pino';
import { parseEnv } from './env.ts';
import { registry } from './processors.ts';
import { redisConnectionOptions } from './redis.ts';
import { registerShutdown, startWorkers } from './runtime.ts';

let env;
try {
  env = parseEnv(process.env);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Invalid environment.');
  process.exit(1);
}

const logger = pino({ level: env.LOG_LEVEL });
const { db, close: closeDb } = createDb(env.DATABASE_URL);
const runtime = await startWorkers({
  connection: redisConnectionOptions(env.REDIS_URL),
  registry,
  deps: { db, logger, clock: () => new Date() },
});

// Keeps the process alive when the registry is empty (no workers hold a connection yet).
const keepAlive = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
keepAlive.on('error', (error) => logger.error({ err: error }, 'redis error'));

logger.info({ queues: runtime.queues }, 'worker ready');

registerShutdown(
  process,
  async () => {
    logger.info('shutting down');
    await runtime.close();
    keepAlive.disconnect();
    await closeDb();
  },
  (code) => process.exit(code),
);
