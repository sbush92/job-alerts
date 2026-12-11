import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

// Runs in parallel with other files on the same database: no truncate, and a unique email.
describe('page-fetching', () => {
  const client = new pg.Client({ connectionString: inject('databaseUrl') });

  beforeAll(() => client.connect());
  afterAll(() => client.end());

  it('AC-23: watch has nullable text columns etag, last_modified and content_hash', async () => {
    const { rows } = await client.query<{
      column_name: string;
      is_nullable: string;
      data_type: string;
    }>(
      `select column_name, is_nullable, data_type from information_schema.columns
       where table_schema = 'public' and table_name = 'watch'
         and column_name in ('etag', 'last_modified', 'content_hash')
       order by column_name`,
    );
    expect(rows).toEqual([
      { column_name: 'content_hash', is_nullable: 'YES', data_type: 'text' },
      { column_name: 'etag', is_nullable: 'YES', data_type: 'text' },
      { column_name: 'last_modified', is_nullable: 'YES', data_type: 'text' },
    ]);
  });

  it('AC-23: a watch inserted without validators reads them as null', async () => {
    const email = `watch-validators-${randomUUID()}@example.com`;
    const { rows } = await client.query<{
      etag: string | null;
      last_modified: string | null;
      content_hash: string | null;
    }>(
      `with new_user as (insert into "user" (email) values ($1) returning id)
       insert into watch (user_id, url)
       select id, 'https://example.com/careers' from new_user
       returning etag, last_modified, content_hash`,
      [email],
    );
    expect(rows).toEqual([{ etag: null, last_modified: null, content_hash: null }]);
    await client.query('delete from "user" where email = $1', [email]);
  });
});
