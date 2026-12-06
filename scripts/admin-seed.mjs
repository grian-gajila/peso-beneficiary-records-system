import { hash } from '@node-rs/argon2';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const envPath = resolve(projectRoot, '.env');
if (existsSync(envPath)) process.loadEnvFile(envPath);

function askLine(question) {
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise((resolvePrompt, rejectPrompt) => {
    prompt.question(question, (answer) => {
      prompt.close();
      resolvePrompt(answer.trim());
    });
    prompt.on('error', rejectPrompt);
  });
}

function askSecret(question) {
  const input = process.stdin;
  if (!input.isTTY || typeof input.setRawMode !== 'function') {
    return Promise.reject(
      new Error(
        'Run this command in an interactive terminal to enter the password safely.',
      ),
    );
  }

  return new Promise((resolveSecret, rejectSecret) => {
    let value = '';
    const cleanup = () => {
      input.off('data', onData);
      input.setRawMode(false);
      input.pause();
      process.stdout.write('\n');
    };
    const onData = (chunk) => {
      for (const character of String(chunk)) {
        if (character === '\u0003') {
          cleanup();
          rejectSecret(new Error('Admin setup cancelled.'));
          return;
        }
        if (character === '\r' || character === '\n') {
          cleanup();
          resolveSecret(value);
          return;
        }
        if (character === '\u0008' || character === '\u007f') {
          value = [...value].slice(0, -1).join('');
          continue;
        }
        if (character >= ' ') value += character;
      }
    };

    process.stdout.write(question);
    input.setRawMode(true);
    input.resume();
    input.on('data', onData);
  });
}

async function main() {
  const connectionString = process.env.BMS_DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      `Set BMS_DATABASE_URL in ${envPath} or your environment first.`,
    );
  }

  const fullName = await askLine('Administrator full name: ');
  const username = await askLine('Administrator username: ');
  if (fullName.length < 2 || fullName.length > 200) {
    throw new Error('Full name must be between 2 and 200 characters.');
  }
  if (!/^[a-zA-Z0-9._-]{3,64}$/.test(username)) {
    throw new Error(
      'Username must be 3-64 characters using letters, numbers, periods, underscores, or hyphens.',
    );
  }

  const password = await askSecret('Password (minimum 8 characters): ');
  const confirmation = await askSecret('Confirm password: ');
  if (password.length < 8 || password.length > 256) {
    throw new Error('Password must be between 12 and 256 characters.');
  }
  if (password !== confirmation) {
    throw new Error('The passwords do not match.');
  }

  const passwordHash = await hash(password);
  const client = new Client({ connectionString });
  let connected = false;
  let transactionStarted = false;
  try {
    await client.connect();
    connected = true;
    await client.query('BEGIN');
    transactionStarted = true;
    await client.query('SELECT pg_advisory_xact_lock(1784621301)');
    const existing = await client.query('SELECT id FROM users LIMIT 1');
    if (existing.rowCount) {
      throw new Error(
        'A user account already exists. Sign in and manage accounts in the app.',
      );
    }

    await client.query(
      `INSERT INTO users (full_name, username, password_hash, role)
       VALUES ($1, $2, $3, 'admin')`,
      [fullName, username.toLowerCase(), passwordHash],
    );
    await client.query('COMMIT');
    transactionStarted = false;
    console.log(`Created initial administrator "${username.toLowerCase()}".`);
    console.log(
      'The password was stored as an Argon2 hash. You can now sign in.',
    );
  } catch (error) {
    if (connected && transactionStarted) await client.query('ROLLBACK');
    throw error;
  } finally {
    if (connected) await client.end();
  }
}

main().catch((error) => {
  console.error(
    `Admin setup failed: ${error instanceof Error ? error.message : 'Unexpected error.'}`,
  );
  process.exitCode = 1;
});
