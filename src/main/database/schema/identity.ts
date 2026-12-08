import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

export const users = pgTable(
  'users',
  {
    id: uuid().primaryKey().defaultRandom(),
    username: varchar({ length: 64 }).notNull().unique(),
    fullName: varchar({ length: 200 }).notNull(),
    passwordHash: text().notNull(), // Argon2id
    role: varchar({ length: 16 }).notNull().default('staff'), // admin | staff
    isActive: boolean().notNull().default(true),
    securityVersion: integer().notNull().default(1),
    failedAttempts: integer().notNull().default(0),
    lockedUntil: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('users_role_chk', sql`${t.role} IN ('admin','staff')`)],
);

export const loginAttempts = pgTable(
  'login_attempts',
  {
    id: uuid().primaryKey().defaultRandom(),
    username: varchar({ length: 64 }).notNull(),
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    success: boolean().notNull(),
    reason: varchar({ length: 64 }),
    attemptedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('login_attempts_username_idx').on(t.username, t.attemptedAt)],
);
