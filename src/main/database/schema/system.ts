import { index, integer, jsonb, pgTable, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core'
import { users } from './identity'

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().references(() => users.id),
    action: varchar({ length: 64 }).notNull(), // login, logout, import.commit, search, ...
    entityType: varchar({ length: 64 }),
    entityId: uuid(),
    result: varchar({ length: 16 }).notNull(),
    details: jsonb(), // redact sensitive values BEFORE writing
    occurredAt: timestamp({ withTimezone: true }).notNull().defaultNow()
  },
  (t) => [
    index('audit_logs_time_idx').on(t.occurredAt),
    index('audit_logs_entity_idx').on(t.entityType, t.entityId)
  ]
)

export const systemSettings = pgTable('system_settings', {
  key: varchar({ length: 100 }).primaryKey(),
  value: jsonb().notNull(), // e.g. session_timeout_minutes, office header for printing
  updatedBy: uuid().references(() => users.id),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow()
})

export const backupLogs = pgTable('backup_logs', {
  id: uuid().primaryKey().defaultRandom(),
  kind: varchar({ length: 16 }).notNull(), // manual | scheduled | safety
  filePath: text().notNull(),
  sha256: varchar({ length: 64 }),
  sizeBytes: integer(),
  result: varchar({ length: 16 }).notNull(),
  error: text(),
  createdBy: uuid().references(() => users.id),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow()
})