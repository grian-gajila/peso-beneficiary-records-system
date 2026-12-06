import { app } from 'electron';
import started from 'electron-squirrel-startup';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

if (started) {
  app.quit();
} else {
  if (!app.isPackaged) {
    const envPath = resolve(process.cwd(), '.env');
    if (existsSync(envPath)) process.loadEnvFile(envPath);
  }
  void import('./main/index');
}
