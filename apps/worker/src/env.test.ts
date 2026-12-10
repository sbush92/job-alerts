import { describe, expect, it } from 'vitest';
import { parseEnv } from './env.ts';

const VALID = {
  DATABASE_URL: 'postgres://user:pw@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  BOT_INFO_URL: 'https://github.com/example/job-alerts#readme',
};

function errorMessage(source: Record<string, string | undefined>): string {
  try {
    parseEnv(source);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('parseEnv did not throw');
}

describe('monorepo-bootstrap', () => {
  it('AC-6: returns typed env and defaults LOG_LEVEL to info', () => {
    expect(parseEnv(VALID)).toMatchObject({ ...VALID, LOG_LEVEL: 'info' });
  });

  it('AC-6: throws naming DATABASE_URL when it is missing', () => {
    expect(errorMessage({ REDIS_URL: VALID.REDIS_URL })).toContain('DATABASE_URL');
  });

  it('AC-6: throws naming REDIS_URL when it is missing', () => {
    expect(errorMessage({ DATABASE_URL: VALID.DATABASE_URL })).toContain('REDIS_URL');
  });

  it('AC-6: throws naming DATABASE_URL when it is invalid, without leaking the value', () => {
    const message = errorMessage({ ...VALID, DATABASE_URL: 'not a url SECRETVAL' });
    expect(message).toContain('DATABASE_URL');
    expect(message).not.toContain('SECRETVAL');
    expect(message).not.toContain('not a url');
  });

  it('AC-6: throws naming REDIS_URL when it is invalid, without leaking the value', () => {
    const message = errorMessage({
      ...VALID,
      REDIS_URL: 'http://user:SECRETPASS@SECRETHOST:1',
    });
    expect(message).toContain('REDIS_URL');
    expect(message).not.toContain('SECRETHOST');
    expect(message).not.toContain('SECRETPASS');
  });

  it('AC-6: does not leak a valid value while reporting the other variable', () => {
    const message = errorMessage({
      DATABASE_URL: 'postgres://u:SECRETPW@SECRETDB:5432/db',
      REDIS_URL: 'garbage SECRETREDIS',
    });
    expect(message).toContain('REDIS_URL');
    for (const secret of ['SECRETPW', 'SECRETDB', 'SECRETREDIS']) {
      expect(message).not.toContain(secret);
    }
  });
});

describe('page-fetching', () => {
  it('AC-24: throws naming BOT_INFO_URL when it is missing', () => {
    const { BOT_INFO_URL: _omitted, ...withoutBotInfoUrl } = VALID;
    expect(errorMessage(withoutBotInfoUrl)).toContain('BOT_INFO_URL');
  });

  it('AC-24: returns BOT_INFO_URL when it is set', () => {
    expect(parseEnv(VALID).BOT_INFO_URL).toBe(VALID.BOT_INFO_URL);
  });
});
