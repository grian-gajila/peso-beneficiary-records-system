import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  access,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, safeStorage } from 'electron';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client, Pool } from 'pg';
import * as schema from './schema';

type DatabaseState =
  | {
      version: 1;
      phase: 'bootstrap';
      port: number;
      adminPassword: string;
      appPassword: string;
    }
  | {
      version: 1;
      phase: 'ready';
      port: number;
      appPassword: string;
    };

type ProcessResult = { code: number; output: string };

const dataDirectoryName = 'postgres-data';
const stateFileName = 'postgres-connection.enc';

function getRuntimeDirectory(): string {
  return join(process.resourcesPath, 'postgresql-runtime');
}

function getDataDirectory(): string {
  return join(app.getPath('userData'), dataDirectoryName);
}

function getStateFile(): string {
  return join(app.getPath('userData'), stateFileName);
}

function executable(name: string): string {
  return join(getRuntimeDirectory(), 'bin', `${name}.exe`);
}

async function runProcess(
  executablePath: string,
  args: string[],
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const processHandle = spawn(executablePath, args, {
      cwd: join(getRuntimeDirectory(), 'bin'),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    processHandle.stdout?.on('data', (chunk: Buffer) => {
      output = `${output}${chunk.toString()}`.slice(-16_000);
    });
    processHandle.stderr?.on('data', (chunk: Buffer) => {
      output = `${output}${chunk.toString()}`.slice(-16_000);
    });
    processHandle.once('error', reject);
    processHandle.once('exit', (code) => {
      processHandle.stdout?.destroy();
      processHandle.stderr?.destroy();
      resolve({ code: code ?? -1, output });
    });
  });
}

async function requireProcessSuccess(
  executablePath: string,
  args: string[],
  operation: string,
): Promise<string> {
  const result = await runProcess(executablePath, args);
  if (result.code !== 0) {
    throw new Error(
      `${operation} failed (exit ${result.code}). ${result.output.trim()}`,
    );
  }
  return result.output;
}

async function getAvailablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Could not reserve a local PostgreSQL port.');
  }
  const { port } = address;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      return false;
    }
    throw error;
  }
}

async function saveState(state: DatabaseState): Promise<void> {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error(
      'Windows secure storage is unavailable; local database credentials cannot be protected.',
    );
  }
  const encrypted = safeStorage
    .encryptString(JSON.stringify(state))
    .toString('base64');
  const statePath = getStateFile();
  const temporaryPath = `${statePath}.tmp`;
  await mkdir(app.getPath('userData'), { recursive: true });
  await writeFile(temporaryPath, encrypted, { encoding: 'utf8' });
  await rename(temporaryPath, statePath);
}

async function loadState(): Promise<DatabaseState | null> {
  const statePath = getStateFile();
  if (!(await fileExists(statePath))) return null;
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error(
      'Windows secure storage is unavailable; the local database cannot be opened.',
    );
  }
  const encrypted = await readFile(statePath, 'utf8');
  const parsed: unknown = JSON.parse(
    safeStorage.decryptString(Buffer.from(encrypted, 'base64')),
  );
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !('version' in parsed) ||
    parsed.version !== 1 ||
    !('port' in parsed) ||
    typeof parsed.port !== 'number' ||
    !('appPassword' in parsed) ||
    typeof parsed.appPassword !== 'string'
  ) {
    throw new Error(
      'Local PostgreSQL settings are invalid. Do not delete the database folder; contact support for recovery.',
    );
  }
  if (
    'phase' in parsed &&
    parsed.phase === 'bootstrap' &&
    'adminPassword' in parsed &&
    typeof parsed.adminPassword === 'string'
  ) {
    return parsed as DatabaseState;
  }
  if ('phase' in parsed && parsed.phase === 'ready') {
    return parsed as DatabaseState;
  }
  throw new Error(
    'Local PostgreSQL setup is incomplete. Do not delete the database folder; contact support for recovery.',
  );
}

async function initializeCluster(
  dataDirectory: string,
  state: Extract<DatabaseState, { phase: 'bootstrap' }>,
): Promise<void> {
  const versionFile = join(dataDirectory, 'PG_VERSION');
  if (await fileExists(versionFile)) return;

  await mkdir(dataDirectory, { recursive: true });
  const passwordFile = join(
    app.getPath('userData'),
    'postgres-init-password.tmp',
  );
  await writeFile(passwordFile, `${state.adminPassword}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  try {
    await requireProcessSuccess(
      executable('initdb'),
      [
        '--pgdata',
        dataDirectory,
        '--username',
        'postgres',
        '--auth-host',
        'scram-sha-256',
        '--auth-local',
        'trust',
        '--pwfile',
        passwordFile,
        '--encoding',
        'UTF8',
      ],
      'Initializing the local PostgreSQL database',
    );
  } catch (error) {
    if (!(await fileExists(versionFile))) {
      await rm(dataDirectory, { recursive: true, force: true });
    }
    throw error;
  } finally {
    await rm(passwordFile, { force: true });
  }

  const configPath = join(dataDirectory, 'postgresql.conf');
  const hostRules = [
    '# PESO local-only database: loopback connections only.',
    'host all all 127.0.0.1/32 scram-sha-256',
  ].join('\n');
  await writeFile(join(dataDirectory, 'pg_hba.conf'), `${hostRules}\n`, {
    encoding: 'utf8',
  });
  await writeFile(
    configPath,
    `\nlisten_addresses = '127.0.0.1'\nport = ${state.port}\npassword_encryption = 'scram-sha-256'\n`,
    { encoding: 'utf8', flag: 'a' },
  );
}

async function isServerRunning(dataDirectory: string): Promise<boolean> {
  const result = await runProcess(executable('pg_ctl'), [
    'status',
    '--pgdata',
    dataDirectory,
  ]);
  return result.code === 0;
}

async function writePort(dataDirectory: string, port: number): Promise<void> {
  const configPath = join(dataDirectory, 'postgresql.conf');
  const current = await readFile(configPath, 'utf8');
  const updated = current.replace(/^port\s*=\s*\d+\s*$/m, `port = ${port}`);
  if (updated === current) {
    await writeFile(configPath, `\nport = ${port}\n`, {
      encoding: 'utf8',
      flag: 'a',
    });
  } else {
    await writeFile(configPath, updated, 'utf8');
  }
}

async function startServer(
  dataDirectory: string,
  state: DatabaseState,
): Promise<number> {
  if (await isServerRunning(dataDirectory)) return state.port;

  let port = state.port;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await writePort(dataDirectory, port);
    const logPath = join(dataDirectory, 'postgresql.log');
    const result = await runProcess(executable('pg_ctl'), [
      'start',
      '--pgdata',
      dataDirectory,
      '--log',
      logPath,
      '--wait',
      '--timeout',
      '30',
    ]);
    if (result.code === 0) return port;
    if (
      !/address already in use|could not bind|port .* in use/i.test(
        result.output,
      )
    ) {
      throw new Error(
        `Starting local PostgreSQL failed (exit ${result.code}). ${result.output.trim()}`,
      );
    }
    port = await getAvailablePort();
    await saveState({ ...state, port });
  }
  throw new Error('Could not find an available port for local PostgreSQL.');
}

async function waitForConnection(config: {
  port: number;
  user: string;
  password: string;
  database: string;
}): Promise<Client> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const client = new Client({
      host: '127.0.0.1',
      port: config.port,
      user: config.user,
      password: config.password,
      database: config.database,
      connectionTimeoutMillis: 1_000,
    });
    try {
      await client.connect();
      return client;
    } catch (error) {
      lastError = error;
      await client.end().catch(() => undefined);
      await delay(500);
    }
  }
  throw new Error(
    `Local PostgreSQL did not become ready: ${lastError instanceof Error ? lastError.message : 'connection timed out'}`,
  );
}

async function provisionApplicationDatabase(
  state: Extract<DatabaseState, { phase: 'bootstrap' }>,
): Promise<void> {
  const client = await waitForConnection({
    port: state.port,
    user: 'postgres',
    password: state.adminPassword,
    database: 'postgres',
  });
  try {
    const role = await client.query(
      'SELECT 1 FROM pg_roles WHERE rolname = $1',
      ['peso_app'],
    );
    if (role.rowCount === 0) {
      const createRole = await client.query(
        "SELECT format('CREATE ROLE peso_app LOGIN PASSWORD %L', $1::text) AS command",
        [state.appPassword],
      );
      await client.query(createRole.rows[0].command);
    } else {
      const updatePassword = await client.query(
        "SELECT format('ALTER ROLE peso_app WITH LOGIN PASSWORD %L', $1::text) AS command",
        [state.appPassword],
      );
      await client.query(updatePassword.rows[0].command);
    }

    const database = await client.query(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      ['peso_records'],
    );
    if (database.rowCount === 0) {
      await client.query('CREATE DATABASE peso_records OWNER peso_app');
    }
  } finally {
    await client.end();
  }
}

function toConnectionString(state: DatabaseState): string {
  return `postgresql://peso_app:${encodeURIComponent(state.appPassword)}@127.0.0.1:${state.port}/peso_records`;
}

async function applyMigrations(connectionString: string): Promise<void> {
  const migrationFolder = join(process.resourcesPath, 'migrations');
  const pool = new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 10_000,
  });
  try {
    await migrate(drizzle(pool, { schema, casing: 'snake_case' }), {
      migrationsFolder: migrationFolder,
    });
  } finally {
    await pool.end();
  }
}

export async function startLocalPostgres(): Promise<string> {
  const dataDirectory = getDataDirectory();
  const runtimeDirectory = getRuntimeDirectory();
  for (const requiredFile of [
    executable('postgres'),
    executable('initdb'),
    executable('pg_ctl'),
  ]) {
    if (!(await fileExists(requiredFile))) {
      throw new Error(
        `Bundled PostgreSQL runtime is missing ${requiredFile}. Reinstall the application.`,
      );
    }
  }

  await mkdir(app.getPath('userData'), { recursive: true });
  let state = await loadState();
  if (!state) {
    if (await fileExists(join(dataDirectory, 'PG_VERSION'))) {
      throw new Error(
        'A local PostgreSQL database exists but its encrypted connection settings are missing. Do not delete it; contact support for recovery.',
      );
    }
    const initialState: DatabaseState = {
      version: 1,
      phase: 'bootstrap',
      port: await getAvailablePort(),
      adminPassword: randomBytes(32).toString('base64url'),
      appPassword: randomBytes(32).toString('base64url'),
    };
    await saveState(initialState);
    state = initialState;
  }

  if (state.phase === 'bootstrap') {
    await initializeCluster(dataDirectory, state);
  } else if (!(await fileExists(join(dataDirectory, 'PG_VERSION')))) {
    throw new Error(
      'The local PostgreSQL data directory is missing. Do not create a new database over it; contact support for recovery.',
    );
  }

  const port = await startServer(dataDirectory, state);
  if (port !== state.port) {
    state = { ...state, port };
    await saveState(state);
  }

  if (state.phase === 'bootstrap') {
    await provisionApplicationDatabase(state);
    state = {
      version: 1,
      phase: 'ready',
      port: state.port,
      appPassword: state.appPassword,
    };
    await saveState(state);
  }

  const connectionString = toConnectionString(state);
  await applyMigrations(connectionString);
  console.log(`Local PostgreSQL is running from ${runtimeDirectory}.`);
  return connectionString;
}

export async function stopLocalPostgres(): Promise<void> {
  const dataDirectory = getDataDirectory();
  if (!(await fileExists(join(dataDirectory, 'PG_VERSION')))) return;
  if (!(await isServerRunning(dataDirectory))) return;
  await requireProcessSuccess(
    executable('pg_ctl'),
    [
      'stop',
      '--pgdata',
      dataDirectory,
      '--mode',
      'fast',
      '--wait',
      '--timeout',
      '30',
    ],
    'Stopping local PostgreSQL',
  );
}
