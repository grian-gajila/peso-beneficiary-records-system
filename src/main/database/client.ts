import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';

const connectionString = process.env.BMS_DATABASE_URL?.trim();

export const pool = connectionString
  ? new Pool({
      connectionString,
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      allowExitOnIdle: false,
    })
  : null;

const database = pool ? drizzle(pool, { schema, casing: 'snake_case' }) : null;

export function getDatabase() {
  if (!database) {
    throw new Error('BMS_DATABASE_URL is not configured.');
  }
  return database;
}
