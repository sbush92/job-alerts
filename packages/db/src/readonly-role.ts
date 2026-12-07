import pg from 'pg';
import { assertLocalDatabaseUrl } from './admin.ts';

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

const quoteIdent = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const quoteLiteral = (value: string): string => `'${value.replaceAll("'", "''")}'`;

/**
 * Create or update a SELECT-only login role on the local dev database, for the Postgres
 * MCP server. Idempotent. Refuses non-local hosts before any connection is opened.
 * Roles are cluster-wide; grants are per database (the one in `databaseUrl`).
 */
export async function ensureReadonlyRole({
  databaseUrl,
  role = 'job_alerts_readonly',
  password = 'job_alerts_readonly',
}: {
  databaseUrl: string;
  role?: string;
  password?: string;
}): Promise<void> {
  assertLocalDatabaseUrl(databaseUrl);
  if (!IDENTIFIER.test(role)) throw new Error('Invalid role name.');

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    // One transaction, retried when another session (for example a test creating or
    // dropping a database) changes the same shared catalog rows at the same moment.
    for (let attempt = 1; ; attempt++) {
      try {
        await client.query('begin');
        await applyGrants(client, role, password);
        await client.query('commit');
        return;
      } catch (error) {
        // A failed rollback (broken connection) must not hide the original error.
        await client.query('rollback').catch(() => undefined);
        if (attempt >= 5 || !isConcurrentUpdate(error)) throw error;
        await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
      }
    }
  } finally {
    await client.end();
  }
}

async function applyGrants(client: pg.Client, role: string, password: string): Promise<void> {
  const r = quoteIdent(role);
  const exists = await client.query('select 1 from pg_roles where rolname = $1', [role]);
  const verb = exists.rows.length > 0 ? 'alter' : 'create';
  await client.query(`${verb} role ${r} with login password ${quoteLiteral(password)}`);
  await client.query(`alter role ${r} set default_transaction_read_only = on`);
  await client.query(`alter role ${r} set statement_timeout = '5s'`);

  const { rows } = await client.query('select current_database() as name');
  const db = quoteIdent((rows[0] as { name: string }).name);
  await client.query(`grant connect on database ${db} to ${r}`);
  await client.query(`grant usage on schema public to ${r}`);
  await client.query(`grant select on all tables in schema public to ${r}`);
  await client.query(`alter default privileges in schema public grant select on tables to ${r}`);
}

/** Postgres reports "tuple concurrently updated" (XX000) when two sessions race on a catalog row. */
function isConcurrentUpdate(error: unknown): boolean {
  return error instanceof Error && error.message.includes('tuple concurrently updated');
}
