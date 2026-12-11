import { describe, expect, it } from 'vitest';
import { parseEnv } from './env.ts';

const VALID = {
  DATABASE_URL: 'postgres://user:pw@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  RESEND_API_KEY: 're_test_placeholder',
  ALERT_FROM_EMAIL: 'Job Alerts <alerts@example.com>',
  APP_URL: 'http://localhost:3000',
  UNSUBSCRIBE_SECRET: 'test-unsubscribe-secret-0123456789abcdef',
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
    expect(errorMessage({ ...VALID, DATABASE_URL: undefined })).toContain('DATABASE_URL');
  });

  it('AC-6: throws naming REDIS_URL when it is missing', () => {
    expect(errorMessage({ ...VALID, REDIS_URL: undefined })).toContain('REDIS_URL');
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
      ...VALID,
      DATABASE_URL: 'postgres://u:SECRETPW@SECRETDB:5432/db',
      REDIS_URL: 'garbage SECRETREDIS',
    });
    expect(message).toContain('REDIS_URL');
    for (const secret of ['SECRETPW', 'SECRETDB', 'SECRETREDIS']) {
      expect(message).not.toContain(secret);
    }
  });
});

const ALERT_VARS = ['RESEND_API_KEY', 'ALERT_FROM_EMAIL', 'APP_URL', 'UNSUBSCRIBE_SECRET'] as const;

describe('alert-email', () => {
  it('AC-16: returns the alert email variables when they are valid', () => {
    expect(parseEnv(VALID)).toMatchObject({
      RESEND_API_KEY: VALID.RESEND_API_KEY,
      ALERT_FROM_EMAIL: VALID.ALERT_FROM_EMAIL,
      APP_URL: VALID.APP_URL,
      UNSUBSCRIBE_SECRET: VALID.UNSUBSCRIBE_SECRET,
    });
  });

  it.each(ALERT_VARS)('AC-16: throws naming %s when it is missing', (name) => {
    expect(errorMessage({ ...VALID, [name]: undefined })).toContain(name);
  });

  it('AC-16: names every missing alert email variable in one error', () => {
    const message = errorMessage({
      DATABASE_URL: VALID.DATABASE_URL,
      REDIS_URL: VALID.REDIS_URL,
    });
    for (const name of ALERT_VARS) expect(message).toContain(name);
  });

  it('AC-16: throws naming UNSUBSCRIBE_SECRET when it is under 32 characters, without leaking it', () => {
    const short = 'SHORTSECRET-' + 'x'.repeat(19); // 31 characters
    expect(short).toHaveLength(31);
    const message = errorMessage({ ...VALID, UNSUBSCRIBE_SECRET: short });
    expect(message).toContain('UNSUBSCRIBE_SECRET');
    expect(message).not.toContain('SHORTSECRET');
  });

  it('AC-16: accepts an UNSUBSCRIBE_SECRET of exactly 32 characters', () => {
    const secret = 'y'.repeat(32);
    expect(parseEnv({ ...VALID, UNSUBSCRIBE_SECRET: secret }).UNSUBSCRIBE_SECRET).toBe(secret);
  });

  it.each(['ftp://app.example.org', 'not a url SECRETAPPURL', 'javascript:alert(1)'])(
    'AC-16: throws naming APP_URL when it is not http(s): %s',
    (value) => {
      const message = errorMessage({ ...VALID, APP_URL: value });
      expect(message).toContain('APP_URL');
      expect(message).not.toContain(value);
    },
  );

  it('AC-16: accepts an https APP_URL', () => {
    expect(parseEnv({ ...VALID, APP_URL: 'https://app.example.org' }).APP_URL).toBe(
      'https://app.example.org',
    );
  });

  it('AC-16: never includes RESEND_API_KEY or ALERT_FROM_EMAIL values in the error', () => {
    const message = errorMessage({
      ...VALID,
      RESEND_API_KEY: 're_SECRETRESENDKEY',
      ALERT_FROM_EMAIL: 'SECRETFROM <x@example.com>',
      UNSUBSCRIBE_SECRET: 'short',
    });
    expect(message).toContain('UNSUBSCRIBE_SECRET');
    expect(message).not.toContain('SECRETRESENDKEY');
    expect(message).not.toContain('SECRETFROM');
  });

  it('AC-16: throws naming RESEND_API_KEY and ALERT_FROM_EMAIL when they are empty', () => {
    const message = errorMessage({ ...VALID, RESEND_API_KEY: '', ALERT_FROM_EMAIL: '' });
    expect(message).toContain('RESEND_API_KEY');
    expect(message).toContain('ALERT_FROM_EMAIL');
  });
});
