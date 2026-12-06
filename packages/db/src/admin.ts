import pg from 'pg';
import { runMigrations } from './migrate.ts';

const DATABASE_NAME = /^[a-z_][a-z0-9_]*$/;

/**
 * Drop and recreate a database, disconnecting any session still using it. For the
 * integration-test database only: it destroys data. `adminUrl` must point at a database
 * other than `name` (for example the dev database or `postgres`).
 */
export async function recreateDatabase({
  adminUrl,
  name,
}: {
  adminUrl: string;
  name: string;
}): Promise<void> {
  if (!DATABASE_NAME.test(name)) throw new Error('Invalid database name.');
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query(`drop database if exists ${name} with (force)`);
    await client.query(`create database ${name}`);
  } finally {
    await client.end();
  }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** Throw unless the URL points at this machine. The message names the host, never the password. */
export function assertLocalDatabaseUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('DATABASE_URL is not a valid URL.');
  }
  if (!LOCAL_HOSTS.has(parsed.hostname)) {
    throw new Error(`Refusing to use a non-local database host: ${parsed.hostname}`);
  }
  // pg lets ?host= and ?hostaddr= override the URL's host (e.g. a Cloud SQL socket),
  // so a localhost URL could still reach a remote server. Refuse any such override.
  for (const name of parsed.searchParams.keys()) {
    if (['host', 'hostaddr'].includes(name.toLowerCase())) {
      throw new Error(
        `Refusing a DATABASE_URL whose "${name}" query parameter overrides the host.`,
      );
    }
  }
}

/**
 * Create a fresh, migrated `<dev database>_test` database next to the dev database.
 * Refuses non-local hosts before any connection is opened.
 */
export async function prepareTestDatabase({
  databaseUrl,
}: {
  databaseUrl: string;
}): Promise<{ testDatabaseUrl: string; devDatabaseName: string }> {
  assertLocalDatabaseUrl(databaseUrl);
  const url = new URL(databaseUrl);
  const devDatabaseName = decodeURIComponent(url.pathname.slice(1));
  const testDatabaseName = `${devDatabaseName}_test`;
  await recreateDatabase({ adminUrl: databaseUrl, name: testDatabaseName });
  url.pathname = `/${testDatabaseName}`;
  const testDatabaseUrl = url.toString();
  await runMigrations({ databaseUrl: testDatabaseUrl });
  return { testDatabaseUrl, devDatabaseName };
}
