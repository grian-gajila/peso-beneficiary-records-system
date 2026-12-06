import { cp, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const source = resolve(
  process.env.POSTGRESQL_RUNTIME_DIR ?? 'C:\\Program Files\\PostgreSQL\\19',
);
const target = resolve('.build/postgresql-runtime');
const requiredFiles = [
  'bin/postgres.exe',
  'bin/initdb.exe',
  'bin/pg_ctl.exe',
  'share/postgresql.conf.sample',
  'server_license.txt',
];

for (const relativePath of requiredFiles) {
  try {
    await stat(join(source, relativePath));
  } catch {
    throw new Error(
      `PostgreSQL runtime is incomplete at ${source}. Missing ${relativePath}. Set POSTGRESQL_RUNTIME_DIR to a PostgreSQL 19 installation.`,
    );
  }
}

await rm(target, { recursive: true, force: true });
await mkdir(join(target, 'bin'), { recursive: true });

const binSource = join(source, 'bin');
for (const entry of await readdir(binSource, { withFileTypes: true })) {
  if (
    entry.isFile() &&
    (entry.name.toLowerCase().endsWith('.dll') ||
      ['postgres.exe', 'initdb.exe', 'pg_ctl.exe'].includes(
        entry.name.toLowerCase(),
      ))
  ) {
    await cp(join(binSource, entry.name), join(target, 'bin', entry.name));
  }
}

await cp(join(source, 'lib'), join(target, 'lib'), { recursive: true });
await cp(join(source, 'share'), join(target, 'share'), { recursive: true });
await cp(
  join(source, 'server_license.txt'),
  join(target, 'server_license.txt'),
);

for (const optionalLicense of [
  'commandlinetools_3rd_party_licenses.txt',
  'StackBuilder_3rd_party_licenses.txt',
]) {
  try {
    await cp(join(source, optionalLicense), join(target, optionalLicense));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

console.log(`Prepared PostgreSQL runtime from ${source}`);
