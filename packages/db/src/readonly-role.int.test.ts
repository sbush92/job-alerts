import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runMigrations } from './migrate.ts';
import { ensureReadonlyRole } from './readonly-role.ts';

const ROLE = 'job_alerts_readonly';
const INSUFFICIENT_PRIVILEGE = '42501';
const READ_ONLY_TRANSACTION = '25006';
const INSERT = "insert into watch (user_id, url) values (gen_random_uuid(), 'https://example.com')";

const withDatabase = (base: string, database: string): string => {
  const url = new URL(base);
  url.pathname = `/${database}`;
  return url.toString();
};

const exec = async (url: string, sql: string): Promise<void> => {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
};

describe('connected-tools', () => {
  // Grants change catalog rows that other test files also write (for example TRUNCATE in
  // schema.int.test.ts), so this file works on its own migrated scratch database.
  const testUrl = inject('databaseUrl');
  const scratchName = `scratch_ro_${Math.random().toString(36).slice(2, 10)}`;
  const adminUrl = withDatabase(testUrl, scratchName);
  const roleUrl = (() => {
    const url = new URL(adminUrl);
    url.username = ROLE;
    url.password = ROLE;
    return url.toString();
  })();
  let ro: pg.Client | undefined;

  const codeOf = (sql: string) =>
    ro!.query(sql).then(
      () => undefined,
      (e: unknown) => (e as { code?: string }).code,
    );

  beforeAll(async () => {
    await exec(testUrl, `create database ${scratchName}`);
    await runMigrations({ databaseUrl: adminUrl });
    await ensureReadonlyRole({ databaseUrl: adminUrl });
    await ensureReadonlyRole({ databaseUrl: adminUrl });
    ro = new pg.Client({ connectionString: roleUrl });
    await ro.connect();
  });
  afterAll(async () => {
    await ro?.end();
    await exec(testUrl, `drop database if exists ${scratchName} with (force)`);
  });

  it('AC-6: pnpm db:readonly-role runs twice and exits 0 both times', () => {
    const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
    for (let run = 1; run <= 2; run++) {
      const res = spawnSync('pnpm', ['db:readonly-role'], {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 60_000,
        // eslint-disable-next-line no-restricted-properties -- the child inherits the parent env
        env: { ...process.env, DATABASE_URL: adminUrl },
      });
      expect(res.status, `run ${run}: ${res.stderr}`).toBe(0);
      expect(res.stdout).toContain('Read-only role ready');
    }
  });

  it('AC-6: runs twice without error and the role can SELECT from watch', async () => {
    await expect(ensureReadonlyRole({ databaseUrl: adminUrl })).resolves.toBeUndefined();
    const { rows } = await ro!.query('select count(*) from watch');
    expect(rows).toHaveLength(1);
  });

  it.each([
    ['INSERT', INSERT],
    ['UPDATE', "update watch set url = 'https://example.com/x'"],
    ['DELETE', 'delete from watch'],
    ['CREATE TABLE', 'create table zz_x (id int)'],
  ])('AC-6: the role gets a permission error on %s', async (_name, sql) => {
    // Read-only mode is checked before privileges, so it would hide a missing grant
    // check. Switch it off for this session and require the privilege error itself.
    await ro!.query('set default_transaction_read_only = off');
    try {
      expect(await codeOf(sql)).toBe(INSUFFICIENT_PRIVILEGE);
    } finally {
      await ro!.query('reset default_transaction_read_only');
    }
  });

  it('AC-6: read-only mode is on by default for the role', async () => {
    expect(await codeOf(INSERT)).toBe(READ_ONLY_TRANSACTION);
  });
});
