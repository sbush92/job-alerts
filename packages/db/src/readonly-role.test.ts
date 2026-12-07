import { describe, expect, it, vi } from 'vitest';

const pgMock = vi.hoisted(() => ({ clientCtor: vi.fn(), poolCtor: vi.fn() }));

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

const { ensureReadonlyRole } = await import('./readonly-role.ts');

describe('connected-tools', () => {
  it.each([
    ['postgres://u:s3cretpw@db.example.com/x', 'db.example.com'],
    ['postgres://u:s3cretpw@10.0.0.5:5432/x', '10.0.0.5'],
  ])('AC-7: refuses a non-local URL before connecting: %s', async (databaseUrl, host) => {
    pgMock.clientCtor.mockClear();
    pgMock.poolCtor.mockClear();

    const error = await ensureReadonlyRole({ databaseUrl }).then(
      () => undefined,
      (e: unknown) => e as Error,
    );

    expect(error).toBeInstanceOf(Error);
    expect(error!.message).toContain(`Refusing to use a non-local database host: ${host}`);
    expect(error!.message).not.toContain('s3cretpw');
    expect(pgMock.clientCtor).not.toHaveBeenCalled();
    expect(pgMock.poolCtor).not.toHaveBeenCalled();
  });
});
