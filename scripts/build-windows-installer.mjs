import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = process.cwd();
const draftBuild = process.argv.includes('--draft');
if (!draftBuild && !process.env.CSC_LINK && !process.env.WIN_CSC_LINK) {
  throw new Error(
    'A Windows signing certificate is required for release installers. Configure CSC_LINK or WIN_CSC_LINK; use npm run make:win:draft only for internal testing.',
  );
}
if (draftBuild) {
  console.warn(
    'Building an unsigned draft installer. Do not distribute this installer as a government release.',
  );
}
const buildIdentifier = `${Date.now()}-${process.pid}`;
process.env.PESO_BUILD_IDENTIFIER = buildIdentifier;

function run(command, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      stdio: 'inherit',
      windowsHide: true,
      shell: process.platform === 'win32',
    });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`${command} exited with code ${code ?? -1}.`));
    });
  });
}

const packageDirectory = resolve(
  root,
  'out',
  buildIdentifier,
  'peso-beneficiary-records-system-win32-x64',
);
const builderCli = resolve(root, 'node_modules/electron-builder/cli.js');
await access(builderCli);

await run('npm', ['run', 'package', '--', '--platform=win32', '--arch=x64']);
await run(process.execPath, [
  builderCli,
  '--prepackaged',
  packageDirectory,
  '--config',
  draftBuild
    ? 'installer/electron-builder.draft.yml'
    : 'installer/electron-builder.yml',
  '--win',
  'nsis',
  '--x64',
]);
