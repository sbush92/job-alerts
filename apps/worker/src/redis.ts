import type { ConnectionOptions } from 'bullmq';

/** BullMQ connection options from a `redis://` or `rediss://` URL. */
export function redisConnectionOptions(redisUrl: string): ConnectionOptions {
  const url = new URL(redisUrl);
  const dbSegment = url.pathname.slice(1);
  if (dbSegment !== '' && !/^\d+$/.test(dbSegment)) {
    throw new Error('REDIS_URL has an invalid db segment: expected a non-negative integer.');
  }
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    ...(dbSegment !== '' ? { db: Number(dbSegment) } : {}),
    ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
    // Required by BullMQ workers.
    maxRetriesPerRequest: null,
  };
}
