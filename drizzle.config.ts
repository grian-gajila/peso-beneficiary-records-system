import { defineConfig } from 'drizzle-kit';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const envPath = resolve(process.cwd(), '.env');
if (existsSync(envPath)) process.loadEnvFile(envPath);

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/main/database/schema/index.ts',
  out: './src/main/database/migrations',
  casing: 'snake_case',
  dbCredentials: { url: process.env.BMS_DATABASE_URL ?? '' },
});
