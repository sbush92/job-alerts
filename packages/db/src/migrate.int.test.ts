import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { prepareTestDatabase } from './admin.ts';
import { runMigrations } from './migrate.ts';

const journalLength = (
  JSON.parse(
    readFileSync(join(import.meta.dirname, '../migrations/meta/_journal.json'), 'utf8'),
  ) as {
    entries: unknown[];
  }
).entries.length;

function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

async function query<T extends pg.QueryResultRow>(url: string, sql: string): Promise<T[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query<T>(sql)).rows;
  } finally {
    await client.end();
  }
}

describe('monorepo-bootstrap', () => {
  const testUrl = inject('databaseUrl');
  const scratchName = `scratch_${Math.random().toString(36).slice(2, 10)}`;
  const scratchUrl = withDatabase(testUrl, scratchName);
  const appliedCount = async (url: string) =>
    Number(
      (
        await query<{ n: string }>(
          url,
          'select count(*)::text as n from drizzle.__drizzle_migrations',
        )
      )[0]!.n,
    );

  beforeAll(async () => {
    await query(testUrl, `create database ${scratchName}`);
  });

  afterAll(async () => {
    await query(testUrl, `drop database if exists ${scratchName} with (force)`);
  });

  it('AC-2: applies every migration to an empty database, and a second run applies nothing', async () => {
    expect(journalLength).toBeGreaterThan(0);

    await runMigrations({ databaseUrl: scratchUrl });
    expect(await appliedCount(scratchUrl)).toBe(journalLength);

    await expect(runMigrations({ databaseUrl: scratchUrl })).resolves.not.toThrow();
    expect(await appliedCount(scratchUrl)).toBe(journalLength);
  });

  it('AC-2: the migrate CLI exits 0 twice with DATABASE_URL, and exits 1 naming it without', async () => {
    const repoRoot = join(import.meta.dirname, '../../..');
    const script = join(import.meta.dirname, 'bin/migrate.ts');
    const run = (env: Record<string, string>) =>
      spawnSync(process.execPath, [script], {
        cwd: repoRoot,
        env,
        encoding: 'utf8',
      });

    const first = run({ DATABASE_URL: scratchUrl });
    expect(first.status, first.stderr).toBe(0);
    const second = run({ DATABASE_URL: scratchUrl });
    expect(second.status, second.stderr).toBe(0);
    expect(await appliedCount(scratchUrl)).toBe(journalLength);

    const missing = run({});
    expect(missing.status).toBe(1);
    expect(missing.stderr + missing.stdout).toContain('DATABASE_URL');
  });

  it('AC-10: the integration run uses a separate, migrated database, not the dev database', async () => {
    const devName = inject('devDatabaseName');
    const [current] = await query<{ db: string }>(testUrl, 'select current_database() as db');

    expect(current!.db).not.toBe(devName);
    expect(new URL(testUrl).pathname.slice(1)).not.toBe(devName);
    expect(await appliedCount(testUrl)).toBe(journalLength);
  });

  it('AC-10: prepareTestDatabase with a local URL returns a migrated <db>_test database', async () => {
    // The scratch database stands in for the dev database, so the shared test database that
    // other files are using is never dropped.
    const derivedName = `${scratchName}_test`;
    try {
      const result = await prepareTestDatabase({ databaseUrl: scratchUrl });

      expect(result.devDatabaseName).toBe(scratchName);
      expect(new URL(result.testDatabaseUrl).pathname.slice(1)).toBe(derivedName);
      const [current] = await query<{ db: string }>(
        result.testDatabaseUrl,
        'select current_database() as db',
      );
      expect(current!.db).toBe(derivedName);
      expect(await appliedCount(result.testDatabaseUrl)).toBe(journalLength);
    } finally {
      await query(testUrl, `drop database if exists ${derivedName} with (force)`);
    }
  });
});
