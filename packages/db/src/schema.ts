import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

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
    // Health (watch-check): `failing` after 3 consecutive failed checks, `empty` when a check
    // finds 0 postings on a page that had some (a suspected broken extractor).
    status: text({ enum: ['ok', 'failing', 'empty'] })
      .notNull()
      .default('ok'),
    baselinedAt: timestamp({ withTimezone: true }),
    lastCheckedAt: timestamp({ withTimezone: true }),
    lastSucceededAt: timestamp({ withTimezone: true }),
    lastChangedAt: timestamp({ withTimezone: true }),
    lastPostingCount: integer(),
    consecutiveFailures: integer().notNull().default(0),
    lastError: text(),
    createdAt: createdAt(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index('watch_user_id_idx').on(table.userId),
    check('watch_status_check', sql`${table.status} in ('ok', 'failing', 'empty')`),
  ],
);

// Postings seen on a watch's page, deduplicated by their stable key.
export const posting = pgTable(
  'posting',
  {
    id: id(),
    watchId: uuid()
      .notNull()
      .references(() => watch.id, { onDelete: 'cascade' }),
    key: text().notNull(),
    title: text().notNull(),
    url: text().notNull(),
    firstSeenAt: timestamp({ withTimezone: true }).notNull(),
    lastSeenAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [unique('posting_watch_id_key_unique').on(table.watchId, table.key)],
);

// The alert outbox: one row per matching new posting, at most once; `sentAt` null means unsent.
export const alert = pgTable(
  'alert',
  {
    id: id(),
    watchId: uuid()
      .notNull()
      .references(() => watch.id, { onDelete: 'cascade' }),
    postingKey: text().notNull(),
    matchedKeywords: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    sentAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    unique('alert_watch_id_posting_key_unique').on(table.watchId, table.postingKey),
    foreignKey({
      name: 'alert_posting_fk',
      columns: [table.watchId, table.postingKey],
      foreignColumns: [posting.watchId, posting.key],
    }).onDelete('cascade'),
  ],
);
