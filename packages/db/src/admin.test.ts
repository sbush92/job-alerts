import { beforeEach, describe, expect, it, vi } from 'vitest';

const pgMock = vi.hoisted(() => ({
  clientCtor: vi.fn(),
  poolCtor: vi.fn(),
}));

vi.mock('pg', () => {
  class Client {
    constructor(...args: unknown[]) {
      pgMock.clientCtor(...args);
    }
    connect = vi.fn(async () => {});
    query = vi.fn(async () => ({ rows: [] }));
    end = vi.fn(async () => {});
  }
  class Pool {
    constructor(...args: unknown[]) {
      pgMock.poolCtor(...args);
    }
  }
  return { default: { Client, Pool }, Client, Pool };
});

const { assertLocalDatabaseUrl, prepareTestDatabase } = await import('./admin.ts');

describe('monorepo-bootstrap', () => {
  it.each([
    'postgres://u:p@localhost:5433/db',
    'postgres://u:p@127.0.0.1:5433/db',
    'postgres://u:p@[::1]:5433/db',
  ])('AC-10: accepts a local database URL: %s', (url) => {
    expect(() => assertLocalDatabaseUrl(url)).not.toThrow();
  });

  it.each([
    ['postgres://u:s3cretpw@staging.example.com/db', 'staging.example.com'],
    ['postgres://u:s3cretpw@10.0.0.5:5432/db', '10.0.0.5'],
  ])('AC-10: refuses a non-local URL, naming the host but not the password: %s', (url, host) => {
    let message = '';
    try {
      assertLocalDatabaseUrl(url);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(host);
    expect(message).not.toContain('s3cretpw');
  });

  // pg (pg-connection-string) lets ?host= and ?hostaddr= override the URL's host,
  // so a localhost URL can still connect to a remote server or socket.
  it.each([
    'postgres://u:s3cretpw@localhost:5433/app?host=db.prod.example.com',
    'postgres://u:s3cretpw@localhost/app?host=/cloudsql/proj:region:inst',
    'postgres://u:s3cretpw@127.0.0.1/app?hostaddr=10.0.0.5',
    'postgres://u:s3cretpw@localhost/app?sslmode=disable&HOST=db.prod.example.com',
  ])('AC-10: refuses a local URL whose query overrides the host: %s', (url) => {
    expect(() => assertLocalDatabaseUrl(url)).toThrow(/host/i);
    expect(() => assertLocalDatabaseUrl(url)).not.toThrow(/s3cretpw/);
  });

  describe('prepareTestDatabase', () => {
    beforeEach(() => {
      pgMock.clientCtor.mockClear();
      pgMock.poolCtor.mockClear();
    });

    it.each([
      ['postgres://u:s3cretpw@staging.example.com/app', 'staging.example.com'],
      ['postgres://u:s3cretpw@10.0.0.5:5432/app', '10.0.0.5'],
    ])(
      'AC-10: refuses a non-local host before creating any pg client, naming the host only: %s',
      async (databaseUrl, host) => {
        const error = await prepareTestDatabase({ databaseUrl }).then(
          () => undefined,
          (e: unknown) => e as Error,
        );

        expect(error).toBeInstanceOf(Error);
        // The guard's own refusal, not the network guard firing on a connection attempt.
        expect(error!.name).not.toBe('NetworkAccessBlockedError');
        expect(error!.message).not.toMatch(/network access blocked/i);
        expect(error!.message).toMatch(/non-local/i);
        expect(error!.message).toContain(host);
        expect(error!.message).not.toContain('s3cretpw');
        expect(pgMock.clientCtor).not.toHaveBeenCalled();
        expect(pgMock.poolCtor).not.toHaveBeenCalled();
      },
    );
  });
});
