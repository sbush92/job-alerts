import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

// Supporting tests for the watch-check schema (no acceptance criterion maps to the schema alone).
// Runs in parallel with other files on the same database: no truncate, and a unique email.
// Each test runs in a transaction that is rolled back, so another file's truncate waits for it
// instead of removing its rows halfway through.
describe('watch-check', () => {
  const client = new pg.Client({ connectionString: inject('databaseUrl') });

  beforeAll(() => client.connect());
  afterAll(() => client.end());

  const inTransaction = async (body: () => Promise<void>) => {
    await client.query('begin');
    try {
      await body();
    } finally {
      await client.query('rollback');
    }
  };

  const addWatch = async (): Promise<string> =>
    (
      await client.query<{ id: string }>(
        `with new_user as (insert into "user" (email) values ($1) returning id)
         insert into watch (user_id, url)
         select id, 'https://example.com/careers' from new_user
         returning id`,
        [`watch-check-schema-${randomUUID()}@example.com`],
      )
    ).rows[0]!.id;

  const addPosting = (watchId: string, key: string) =>
    client.query(
      `insert into posting (watch_id, key, title, url, first_seen_at, last_seen_at)
       values ($1, $2, 'Engineer', 'https://example.com/jobs/1', now(), now())`,
      [watchId, key],
    );

  const addAlert = (watchId: string, postingKey: string) =>
    client.query('insert into alert (watch_id, posting_key) values ($1, $2)', [
      watchId,
      postingKey,
    ]);

  it('watch-check schema: a new watch has status ok, 0 failures and null health fields', () =>
    inTransaction(async () => {
      const watchId = await addWatch();
      const { rows } = await client.query(
        `select status, consecutive_failures, baselined_at, last_checked_at, last_succeeded_at,
                last_changed_at, last_posting_count, last_error
         from watch where id = $1`,
        [watchId],
      );
      expect(rows).toEqual([
        {
          status: 'ok',
          consecutive_failures: 0,
          baselined_at: null,
          last_checked_at: null,
          last_succeeded_at: null,
          last_changed_at: null,
          last_posting_count: null,
          last_error: null,
        },
      ]);
    }));

  it('watch-check schema: a new alert is unsent with no matched keywords and a uuid v7 id', () =>
    inTransaction(async () => {
      const watchId = await addWatch();
      await addPosting(watchId, 'job-1');
      await addAlert(watchId, 'job-1');
      const { rows } = await client.query<{
        id: string;
        matched_keywords: string[];
        sent_at: Date | null;
        created_at: Date;
      }>('select id, matched_keywords, sent_at, created_at from alert where watch_id = $1', [
        watchId,
      ]);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.id[14]).toBe('7');
      expect(rows[0]!.matched_keywords).toEqual([]);
      expect(rows[0]!.sent_at).toBeNull();
      expect(rows[0]!.created_at).toBeInstanceOf(Date);
    }));

  it('watch-check schema: rejects a second posting with the same watch and key', () =>
    inTransaction(async () => {
      const watchId = await addWatch();
      await addPosting(watchId, 'job-1');
      await expect(addPosting(watchId, 'job-1')).rejects.toMatchObject({ code: '23505' });
    }));

  it('watch-check schema: the same posting key is allowed on two watches', () =>
    inTransaction(async () => {
      const first = await addWatch();
      const second = await addWatch();
      await addPosting(first, 'job-1');
      await expect(addPosting(second, 'job-1')).resolves.toMatchObject({ rowCount: 1 });
    }));

  it('watch-check schema: rejects a second alert for the same watch and posting key', () =>
    inTransaction(async () => {
      const watchId = await addWatch();
      await addPosting(watchId, 'job-1');
      await addAlert(watchId, 'job-1');
      await expect(addAlert(watchId, 'job-1')).rejects.toMatchObject({ code: '23505' });
    }));

  it('watch-check schema: rejects an alert for a posting key the watch has not stored', () =>
    inTransaction(async () => {
      const watchId = await addWatch();
      await expect(addAlert(watchId, 'missing')).rejects.toMatchObject({ code: '23503' });
    }));

  it('watch-check schema: rejects a watch status outside ok, failing and empty', () =>
    inTransaction(async () => {
      const watchId = await addWatch();
      await expect(
        client.query(`update watch set status = 'broken' where id = $1`, [watchId]),
      ).rejects.toMatchObject({ code: '23514' });
    }));

  it('watch-check schema: deleting a watch deletes its postings and alerts', () =>
    inTransaction(async () => {
      const watchId = await addWatch();
      await addPosting(watchId, 'job-1');
      await addPosting(watchId, 'job-2');
      await addAlert(watchId, 'job-1');

      await client.query('delete from watch where id = $1', [watchId]);

      const { rows } = await client.query<{ postings: number; alerts: number }>(
        `select (select count(*)::int from posting where watch_id = $1) as postings,
                (select count(*)::int from alert where watch_id = $1) as alerts`,
        [watchId],
      );
      expect(rows).toEqual([{ postings: 0, alerts: 0 }]);
    }));
});
