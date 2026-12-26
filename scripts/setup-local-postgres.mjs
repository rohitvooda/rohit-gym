import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { openStore } from '../server/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const envPath = path.join(rootDir, '.env');
const sqlitePath = path.join(rootDir, 'data', 'harsha-gym.db');

function ask(question, hidden = false) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    if (hidden) {
      const orig = rl._writeToOutput.bind(rl);
      rl._writeToOutput = (s) => {
        if (s.includes('\n') || s.includes('\r')) orig(s);
        else rl.output.write('*');
      };
    }
    rl.question(question, (ans) => {
      rl.close();
      if (hidden) console.log('');
      resolve(ans.trim());
    });
  });
}

function upsertEnvVar(content, key, value) {
  const line = `${key}=${value}`;
  const regex = new RegExp(`^${key}=.*$`, 'm');
  if (regex.test(content)) return content.replace(regex, line);
  return `${content.trimEnd()}\n${line}\n`;
}

async function migrateSqliteToPostgres(pgStore) {
  if (!fs.existsSync(sqlitePath)) {
    console.log('No local SQLite file to migrate — fresh PostgreSQL schema initialized.');
    return;
  }

  const { DatabaseSync } = await import('node:sqlite');
  const sq = new DatabaseSync(sqlitePath);

  const tables = ['settings', 'plans', 'users', 'members', 'trials', 'payments', 'transformations', 'salaries', 'activity_log'];
  for (const table of tables) {
    let rows = [];
    try {
      rows = sq.prepare(`SELECT * FROM ${table}`).all();
    } catch {
      continue;
    }
    if (!rows.length) continue;

    let copied = 0;
    for (const row of rows) {
      const cols = Object.keys(row);
      const placeholders = cols.map(() => '?').join(', ');
      const sql = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`;
      const res = await pgStore.run(sql, cols.map((c) => row[c]));
      copied += res.changes;
    }
    console.log(`  Migrated ${table}: ${copied} new row(s) (of ${rows.length} in SQLite)`);
  }
  sq.close();
}

async function main() {
  console.log('\n=== Rohit Gym — Local PostgreSQL Setup ===');
  console.log('Detected on this PC: PostgreSQL 18 (port 5432) and PostgreSQL 19 (port 5433).\n');

  const portInput = await ask('Port [5432 for PG 18, 5433 for PG 19] (default 5432): ');
  const port = Number(portInput || 5432);
  const user = (await ask('PostgreSQL username (default postgres): ')) || 'postgres';
  const password = await ask(`Password for ${user}@127.0.0.1:${port}: `, true);
  const dbName = 'rohit_gym';

  if (!password) {
    console.error('Cancelled: password cannot be empty.');
    process.exit(1);
  }

  // 1) Connect to default "postgres" DB and create "rohit_gym" if missing
  const adminClient = new Client({
    host: '127.0.0.1',
    port,
    user,
    password,
    database: 'postgres',
  });

  try {
    await adminClient.connect();
    const check = await adminClient.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (check.rowCount === 0) {
      await adminClient.query(`CREATE DATABASE ${dbName}`);
      console.log(`✓ Created database "${dbName}" on port ${port}`);
    } else {
      console.log(`✓ Database "${dbName}" already exists on port ${port}`);
    }
  } finally {
    await adminClient.end().catch(() => {});
  }

  // 2) Build DATABASE_URL and write into local .env (gitignored)
  const encPass = encodeURIComponent(password);
  const databaseUrl = `postgresql://${encodeURIComponent(user)}:${encPass}@127.0.0.1:${port}/${dbName}`;

  const envContent = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  fs.writeFileSync(envPath, upsertEnvVar(envContent, 'DATABASE_URL', databaseUrl), 'utf8');
  console.log('✓ Saved DATABASE_URL to local .env (gitignored)');

  // 3) Initialize all 9 tables + migrate existing SQLite data
  process.env.DATABASE_URL = databaseUrl;
  const pgStore = openStore();
  await pgStore.ready();
  console.log(`✓ Connected & initialized schema (${pgStore.engine})`);
  await migrateSqliteToPostgres(pgStore);

  console.log('\nDone! Restart your local server with: npm start');
  console.log('Verify at: http://localhost:3001/api/health\n');
  process.exit(0);
}

main().catch((err) => {
  console.error('\nSetup failed:', err.message);
  process.exit(1);
});
