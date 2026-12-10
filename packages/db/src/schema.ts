import { sql } from 'drizzle-orm';
import { index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

const id = () =>
  uuid()
    .primaryKey()
    .default(sql`uuidv7()`);
const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();

export const user = pgTable(
  'user',
  {
    id: id(),
    email: text().notNull(),
    createdAt: createdAt(),
  },
  (table) => [uniqueIndex('user_email_lower_unique').on(sql`lower(${table.email})`)],
);

export const watch = pgTable(
  'watch',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    url: text().notNull(),
    includeKeywords: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    excludeKeywords: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    pausedAt: timestamp({ withTimezone: true }),
    // Validators from the last successful fetch (page-fetching): sent as conditional headers,
    // and the body hash catches unchanged pages that ignore them.
    etag: text(),
    lastModified: text(),
    contentHash: text(),
    createdAt: createdAt(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [index('watch_user_id_idx').on(table.userId)],
);
