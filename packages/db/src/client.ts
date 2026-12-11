import type { NodePgQueryResultHKT } from 'drizzle-orm/node-postgres';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import pg from 'pg';
import * as schema from './schema.ts';

export type Db = ReturnType<typeof createDb>['db'];

/**
 * The client or a transaction opened on it. Code that takes a `DbExecutor` also runs inside a
 * caller's transaction, where its own `transaction()` becomes a savepoint.
 */
export type DbExecutor = PgDatabase<NodePgQueryResultHKT, typeof schema>;

/** Create a Drizzle client over a connection pool. Call `close()` on shutdown. */
export function createDb(databaseUrl: string) {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const db = drizzle(pool, { schema, casing: 'snake_case' });
  return { db, close: () => pool.end() };
}
