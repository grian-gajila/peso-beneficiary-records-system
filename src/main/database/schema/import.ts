import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { users } from './identity';

export const importBatches = pgTable(
  'import_batches',
  {
    id: uuid().primaryKey().defaultRandom(),
    program: varchar({ length: 32 }).notNull(),
    batchNumber: varchar({ length: 32 }),
    sourceType: varchar({ length: 8 }).notNull(), // file | paste
    fileName: varchar({ length: 260 }),
    fileSha256: varchar({ length: 64 }),
    sheetName: varchar({ length: 200 }),
    mapping: jsonb(), // { sourceHeader: targetField }
    mode: varchar({ length: 8 }).notNull().default('all'), // all rows are imported
    status: varchar({ length: 16 }).notNull().default('staged'), // staged | committed | failed
    totals: jsonb(), // { total, imported, duplicates, invalid }
    importedBy: uuid().references(() => users.id),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    committedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index('import_batches_hash_idx').on(t.fileSha256)],
);

/** Rows that were NOT imported (invalid or duplicate), kept so the admin can review them. */
export const importRows = pgTable(
  'import_rows',
  {
    id: uuid().primaryKey().defaultRandom(),
    batchId: uuid()
      .notNull()
      .references(() => importBatches.id, { onDelete: 'cascade' }),
    sourceRowNumber: integer().notNull(), // original Excel row number
    classification: varchar({ length: 16 }).notNull(), // invalid | duplicate
    message: text(),
    raw: jsonb().notNull(),
  },
  (t) => [index('import_rows_batch_idx').on(t.batchId, t.sourceRowNumber)],
);
