import { describe, expect, it } from 'vitest';
import { redisConnectionOptions } from './redis.ts';

// Helper tests for the worker's Redis connection. They support AC-7 but don't prove it,
// so they carry no AC prefix.
describe('redisConnectionOptions', () => {
  it('reads host, port, username, password and db index from the URL', () => {
    expect(redisConnectionOptions('redis://:pw@h:6380/2')).toMatchObject({
      host: 'h',
      port: 6380,
      password: 'pw',
      db: 2,
    });
    expect(redisConnectionOptions('redis://user:p%40ss@h:6380/2')).toMatchObject({
      username: 'user',
      password: 'p@ss',
    });
  });

  it('defaults the port to 6379 and omits credentials and db when absent', () => {
    const options = redisConnectionOptions('redis://localhost') as Record<string, unknown>;
    expect(options['host']).toBe('localhost');
    expect(options['port']).toBe(6379);
    expect(options['password']).toBeUndefined();
    expect(options['username']).toBeUndefined();
    expect(options['db']).toBeUndefined();
  });

  it('disables per-request retries, as BullMQ workers require', () => {
    expect(redisConnectionOptions('redis://localhost:6379')).toMatchObject({
      maxRetriesPerRequest: null,
    });
  });

  it.each(['redis://h/abc', 'redis://h/1x', 'redis://h/-1'])(
    'a non-numeric or negative db segment throws an error naming REDIS_URL, not db: NaN (%s)',
    (url) => {
      expect(() => redisConnectionOptions(url)).toThrow(/REDIS_URL.*db/i);
    },
  );
});
