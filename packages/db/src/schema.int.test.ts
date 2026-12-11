import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

describe('monorepo-bootstrap', () => {
  const client = new pg.Client({ connectionString: inject('databaseUrl') });

  beforeAll(() => client.connect());
  afterAll(() => client.end());
  beforeEach(async () => {
    await client.query('truncate "user" cascade');
  });

  const addUser = async (email: string): Promise<string> =>
    (
      await client.query<{ id: string }>('insert into "user" (email) values ($1) returning id', [
        email,
      ])
    ).rows[0]!.id;
  const addWatch = (userId: string, url: string) =>
    client.query<{ id: string }>('insert into watch (user_id, url) values ($1, $2) returning id', [
      userId,
      url,
    ]);

  it('AC-4: rejects a second user whose email differs only in case', async () => {
    await addUser('Ann@Example.com');
    await expect(addUser('ann@example.com')).rejects.toMatchObject({ code: '23505' });
  });

  it('AC-4: deleting a user deletes their watches', async () => {
    const ann = await addUser('ann@example.com');
    const bob = await addUser('bob@example.com');
    await addWatch(ann, 'https://example.com/a');
    await addWatch(ann, 'https://example.com/b');
    await addWatch(bob, 'https://example.com/c');

    await client.query('delete from "user" where id = $1', [ann]);

    const { rows } = await client.query<{ user_id: string }>('select user_id from watch');
    expect(rows).toEqual([{ user_id: bob }]);
  });

  it('AC-4: ids are uuid v7 and keyword arrays default to empty', async () => {
    const userId = await addUser('ann@example.com');
    const watchId = (await addWatch(userId, 'https://example.com/a')).rows[0]!.id;

    expect(userId[14]).toBe('7');
    expect(watchId[14]).toBe('7');
    const { rows } = await client.query<{
      include_keywords: string[];
      exclude_keywords: string[];
      paused_at: Date | null;
    }>('select include_keywords, exclude_keywords, paused_at from watch where id = $1', [watchId]);
    expect(rows[0]).toEqual({ include_keywords: [], exclude_keywords: [], paused_at: null });
  });

  it('AC-4: an index on watch.user_id exists', async () => {
    const { rows } = await client.query<{ indexdef: string }>(
      "select indexdef from pg_indexes where schemaname = 'public' and tablename = 'watch'",
    );
    expect(rows.some((r) => /\(user_id\)/.test(r.indexdef))).toBe(true);
  });

  it('AC-4: created_at and updated_at are not null timestamptz', async () => {
    const { rows } = await client.query<{
      table_name: string;
      column_name: string;
      is_nullable: string;
      data_type: string;
    }>(
      `select table_name, column_name, is_nullable, data_type from information_schema.columns
       where table_schema = 'public' and column_name in ('created_at', 'updated_at')`,
    );
    const key = (r: { table_name: string; column_name: string }) =>
      `${r.table_name}.${r.column_name}`;
    expect(rows.map(key).sort()).toEqual([
      'alert.created_at',
      'user.created_at',
      'watch.created_at',
      'watch.updated_at',
    ]);
    for (const row of rows) {
      expect(row.is_nullable, key(row)).toBe('NO');
      expect(row.data_type, key(row)).toBe('timestamp with time zone');
    }
  });
});
