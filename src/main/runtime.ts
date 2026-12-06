import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';

export const isPackagedApp =
  app.isPackaged ||
  existsSync(
    join(process.resourcesPath, 'postgresql-runtime', 'bin', 'postgres.exe'),
  );
