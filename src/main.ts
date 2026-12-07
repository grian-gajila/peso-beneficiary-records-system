import { app, dialog } from 'electron';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { isPackagedApp } from './main/runtime';

function handleSquirrelEvent(): boolean {
  if (process.platform !== 'win32') return false;

  const event = process.argv[1];
  const target = basename(process.execPath);
  let args: string[] | undefined;

  if (event === '--squirrel-install' || event === '--squirrel-updated') {
    args = [`--createShortcut=${target}`];
  } else if (event === '--squirrel-uninstall') {
    args = [`--removeShortcut=${target}`];
  } else if (event === '--squirrel-obsolete') {
    app.quit();
    return true;
  }

  if (!args) return false;

  const updateExe = resolve(dirname(process.execPath), '..', 'Update.exe');
  spawn(updateExe, args, { detached: true }).on('close', () => app.quit());
  return true;
}

const started = handleSquirrelEvent();

console.info(
  `[app:startup] packaged=${isPackagedApp} squirrelEvent=${started}`,
);

if (started) {
  app.quit();
} else {
  if (!isPackagedApp) {
    const envPath = resolve(process.cwd(), '.env');
    if (existsSync(envPath)) process.loadEnvFile(envPath);
    void import('./main/index');
  } else {
    app.whenReady().then(async () => {
      console.info('[app:startup] Electron ready; starting local PostgreSQL.');
      let stopPostgres: (() => Promise<void>) | undefined;
      try {
        const localPostgres = await import('./main/database/local-postgres');
        stopPostgres = localPostgres.stopLocalPostgres;
        process.env.BMS_DATABASE_URL = await localPostgres.startLocalPostgres();
        console.info(
          '[app:startup] Local PostgreSQL and migrations are ready.',
        );
        await import('./main/index');
      } catch (error) {
        await stopPostgres?.().catch((stopError: unknown) => {
          console.error('[local-postgres:startup-cleanup]', stopError);
        });
        const message =
          error instanceof Error ? error.message : 'Unexpected startup error.';
        console.error('[local-postgres:startup]', error);
        dialog.showErrorBox(
          'PESO Beneficiary Records could not start',
          `${message}\n\nYour local database was not removed. Contact support if this problem continues.`,
        );
        app.quit();
      }
    });
  }
}
