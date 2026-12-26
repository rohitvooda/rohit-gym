import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { attachDatabasePool } from '@vercel/functions';
import { hashPasscode, getOwnerPasscode } from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const isVercel = Boolean(process.env.VERCEL);

function getPostgresUrl() {
  return (
    process.env.DATABASE_URL_POOLED ||
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    ''
  ).trim();
}

function toPgPlaceholders(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

const PG_SCHEMA = `
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS plans (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    duration_days INTEGER NOT NULL DEFAULT 30,
    price_inr INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS members (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    email TEXT DEFAULT '',
    program_id TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'trial',
    payment_status TEXT NOT NULL DEFAULT 'pending',
    join_date TEXT NOT NULL,
    expires_at TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    photo_url TEXT DEFAULT '',
    whatsapp_group_invited_at TEXT DEFAULT '',
    created_by_id TEXT DEFAULT '',
    created_by_name TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS trials (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    program_id TEXT DEFAULT '',
    preferred_slot TEXT DEFAULT 'Morning (5 AM - 11 AM)',
    status TEXT NOT NULL DEFAULT 'new',
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS payments (
    id TEXT PRIMARY KEY,
    member_id TEXT DEFAULT '',
    member_name TEXT NOT NULL,
    plan_id TEXT DEFAULT '',
    plan_name TEXT DEFAULT '',
    amount_inr INTEGER NOT NULL,
    currency TEXT NOT NULL DEFAULT 'inr',
    method TEXT NOT NULL DEFAULT 'stripe',
    status TEXT NOT NULL DEFAULT 'pending',
    stripe_session_id TEXT DEFAULT '',
    stripe_payment_intent TEXT DEFAULT '',
    whatsapp_group_invited_at TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS transformations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    member_label TEXT NOT NULL,
    program_id TEXT DEFAULT 'beginner-strength',
    duration_text TEXT DEFAULT '',
    story TEXT DEFAULT '',
    before_photo TEXT NOT NULL,
    after_photo TEXT NOT NULL,
    published INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS activity_log (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    full_name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'staff',
    phone TEXT DEFAULT '',
    password_hash TEXT NOT NULL,
    salary_inr INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_by TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS salaries (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    user_name TEXT NOT NULL,
    month TEXT NOT NULL,
    amount_inr INTEGER NOT NULL,
    method TEXT NOT NULL DEFAULT 'upi',
    status TEXT NOT NULL DEFAULT 'paid',
    notes TEXT DEFAULT '',
    paid_by TEXT DEFAULT '',
    paid_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`;

async function seedDefaults(raw) {
  const now = new Date().toISOString();

  // Seed default plans (only when empty)
  const planRow = await raw.get('SELECT COUNT(*) as c FROM plans');
  if (Number(planRow?.c || 0) === 0) {
    const insertPlan = `
      INSERT INTO plans (id, name, description, duration_days, price_inr, active, sort_order, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT (id) DO NOTHING
    `;
    await raw.run(insertPlan, ['beginner-strength', 'Beginner Strength', '8 weeks. Learn the squat, the press and the deadlift, safely.', 56, 1300, 1, now]);
    await raw.run(insertPlan, ['powerlifting', 'Powerlifting', 'Three lifts. Get honestly strong at them.', 30, 1300, 2, now]);
    await raw.run(insertPlan, ['fat-loss-weights', 'Fat Loss with Weights', 'Keep the muscle, lose the rest.', 30, 1800, 3, now]);
  }

  // Seed default gym settings (never overwrites owner edits)
  const defaults = {
    gym_name: 'Rohit Gym',
    owner_name: process.env.OWNER_NAME || 'Rohit Vooda',
    city: 'Visakhapatnam',
    timings: '5 AM to 11 AM. 4 PM to 10 PM. Monday to Saturday.',
    whatsapp_number: process.env.WHATSAPP_NUMBER || '917207819299',
    whatsapp_group_url: process.env.WHATSAPP_GROUP_URL || 'https://chat.whatsapp.com/GrVlZzbxg9f1aFuHSPNFRq',
    upi_id: process.env.UPI_ID || '',
    upi_payee_name: process.env.UPI_PAYEE_NAME || 'Rohit Gym',
    upi_qr_image: '',
    sheets_webhook_url: process.env.GOOGLE_SHEETS_WEBHOOK_URL || '',
    sheets_last_sync_at: '',
    sheets_last_status: 'Not connected',
  };

  for (const [key, val] of Object.entries(defaults)) {
    await raw.run(
      'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO NOTHING',
      [key, String(val), now]
    );
  }

  // Seed primary owner user account (only when users table is empty)
  const userRow = await raw.get('SELECT COUNT(*) as c FROM users');
  if (Number(userRow?.c || 0) === 0) {
    const hashRow = await raw.get('SELECT value FROM settings WHERE key = ?', ['owner_passcode_hash']);
    const existingHash = hashRow?.value || '';
    const pwdHash = existingHash || hashPasscode(getOwnerPasscode());
    const ownerRow = await raw.get('SELECT value FROM settings WHERE key = ?', ['owner_name']);
    const waRow = await raw.get('SELECT value FROM settings WHERE key = ?', ['whatsapp_number']);
    const ownerName = ownerRow?.value || process.env.OWNER_NAME || 'Rohit Vooda';
    const waNum = waRow?.value || process.env.WHATSAPP_NUMBER || '917207819299';
    await raw.run(
      `INSERT INTO users (id, username, full_name, role, phone, password_hash, salary_inr, active, created_by, created_at, updated_at)
       VALUES (?, ?, ?, 'owner', ?, ?, 0, 1, 'system', ?, ?)
       ON CONFLICT (username) DO NOTHING`,
      ['usr_primary_owner', 'rohit', ownerName, waNum, pwdHash, now, now]
    );
  }
}

function createPgStore(pgUrl) {
  const isLocal = pgUrl.includes('localhost') || pgUrl.includes('127.0.0.1');
  const pool = new Pool({
    connectionString: pgUrl,
    ssl: isLocal ? false : { rejectUnauthorized: false },
    max: 5,
    idleTimeoutMillis: 15000,
  });

  if (isVercel) {
    try {
      attachDatabasePool(pool);
    } catch {
      // safe no-op outside Fluid Compute
    }
  }

  let initPromise = null;

  const store = {
    engine: isLocal ? 'PostgreSQL (Local PC)' : 'PostgreSQL (Persistent Cloud)',
    dialect: 'postgres',
    dbPath: isLocal ? 'localhost-postgres' : 'cloud-postgres',
    isEphemeral: false,
    async all(sql, params = []) {
      await store.ready();
      const res = await pool.query(toPgPlaceholders(sql), params);
      return res.rows;
    },
    async get(sql, params = []) {
      await store.ready();
      const res = await pool.query(toPgPlaceholders(sql), params);
      return res.rows[0] || null;
    },
    async run(sql, params = []) {
      await store.ready();
      const res = await pool.query(toPgPlaceholders(sql), params);
      return { changes: res.rowCount ?? 0 };
    },
    async exec(sql) {
      await pool.query(sql);
    },
    ready() {
      if (!initPromise) {
        initPromise = (async () => {
          await pool.query(PG_SCHEMA);
          await pool.query(`ALTER TABLE members ADD COLUMN IF NOT EXISTS photo_url TEXT DEFAULT '';`);
          await pool.query(`ALTER TABLE members ADD COLUMN IF NOT EXISTS whatsapp_group_invited_at TEXT DEFAULT '';`);
          await pool.query(`ALTER TABLE members ADD COLUMN IF NOT EXISTS created_by_id TEXT DEFAULT '';`);
          await pool.query(`ALTER TABLE members ADD COLUMN IF NOT EXISTS created_by_name TEXT DEFAULT '';`);
          await pool.query(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS whatsapp_group_invited_at TEXT DEFAULT '';`);
          await seedDefaults({
            get: async (sql, params = []) => (await pool.query(toPgPlaceholders(sql), params)).rows[0] || null,
            run: async (sql, params = []) => ({ changes: (await pool.query(toPgPlaceholders(sql), params)).rowCount ?? 0 }),
          });
        })();
      }
      return initPromise;
    },
  };

  return store;
}

function ensureSqliteColumn(db, table, column, definition) {
  try {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!cols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
    }
  } catch {
    // ignore
  }
}

function createSqliteStore(customPath) {
  const defaultDbPath = isVercel
    ? path.join('/tmp', 'rohit-gym.db')
    : path.join(rootDir, 'data', 'harsha-gym.db');
  const dbPath = customPath || process.env.DATABASE_PATH || defaultDbPath;

  let db = null;
  let initPromise = null;

  const store = {
    engine: isVercel && !process.env.DATABASE_PATH ? 'SQLite (/tmp ephemeral)' : 'SQLite (node:sqlite)',
    dialect: 'sqlite',
    dbPath,
    isEphemeral: isVercel && !process.env.DATABASE_PATH,
    async all(sql, params = []) {
      await store.ready();
      return db.prepare(sql).all(...params);
    },
    async get(sql, params = []) {
      await store.ready();
      return db.prepare(sql).get(...params) || null;
    },
    async run(sql, params = []) {
      await store.ready();
      const res = db.prepare(sql).run(...params);
      return { changes: Number(res.changes ?? 0) };
    },
    async exec(sql) {
      await store.ready();
      db.exec(sql);
    },
    ready() {
      if (!initPromise) {
        initPromise = (async () => {
          const { DatabaseSync } = await import('node:sqlite');
          fs.mkdirSync(path.dirname(dbPath), { recursive: true });
          db = new DatabaseSync(dbPath);
          db.exec('PRAGMA journal_mode = WAL;');
          db.exec('PRAGMA synchronous = FULL;');
          db.exec('PRAGMA foreign_keys = ON;');
          db.exec(PG_SCHEMA);
          ensureSqliteColumn(db, 'members', 'photo_url', "TEXT DEFAULT ''");
          ensureSqliteColumn(db, 'members', 'whatsapp_group_invited_at', "TEXT DEFAULT ''");
          ensureSqliteColumn(db, 'members', 'created_by_id', "TEXT DEFAULT ''");
          ensureSqliteColumn(db, 'members', 'created_by_name', "TEXT DEFAULT ''");
          ensureSqliteColumn(db, 'payments', 'whatsapp_group_invited_at', "TEXT DEFAULT ''");
          await seedDefaults({
            get: async (sql, params = []) => db.prepare(sql).get(...params) || null,
            run: async (sql, params = []) => ({ changes: Number(db.prepare(sql).run(...params).changes ?? 0) }),
          });
        })();
      }
      return initPromise;
    },
  };

  return store;
}

export function openStore(customPath) {
  const pgUrl = getPostgresUrl();
  if (pgUrl && !customPath) {
    return createPgStore(pgUrl);
  }
  return createSqliteStore(customPath);
}

// Legacy sync-named helper kept for compatibility in one-liners
export { openStore as openDatabase };

export function makeId(prefix = 'id') {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export async function getSetting(store, key, fallback = '') {
  const row = await store.get('SELECT value FROM settings WHERE key = ?', [key]);
  return row ? row.value : fallback;
}

export async function setSetting(store, key, value) {
  const now = new Date().toISOString();
  await store.run(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [key, String(value), now]
  );
}

export async function getPublicSettings(store) {
  const [gymName, ownerName, city, timings, whatsappNumber, groupUrl, upiId, upiPayeeName, upiQrImage] =
    await Promise.all([
      getSetting(store, 'gym_name', 'Rohit Gym'),
      getSetting(store, 'owner_name', 'Rohit Vooda'),
      getSetting(store, 'city', 'Visakhapatnam'),
      getSetting(store, 'timings', '5 AM to 11 AM. 4 PM to 10 PM. Monday to Saturday.'),
      getSetting(store, 'whatsapp_number', process.env.WHATSAPP_NUMBER || '917207819299'),
      getSetting(store, 'whatsapp_group_url', ''),
      getSetting(store, 'upi_id', ''),
      getSetting(store, 'upi_payee_name', 'Rohit Gym'),
      getSetting(store, 'upi_qr_image', ''),
    ]);

  return {
    gymName,
    ownerName,
    city,
    timings,
    whatsappNumber,
    whatsappGroupConfigured: Boolean(groupUrl.trim()),
    upiId: upiId.trim(),
    upiPayeeName: upiPayeeName.trim(),
    upiQrImage: upiQrImage.trim(),
  };
}

export async function getOwnerSettings(store) {
  const pub = await getPublicSettings(store);
  const [whatsappGroupUrl, sheetsWebhookUrl, sheetsLastSyncAt, sheetsLastStatus, passcodeHash] =
    await Promise.all([
      getSetting(store, 'whatsapp_group_url', ''),
      getSetting(store, 'sheets_webhook_url', ''),
      getSetting(store, 'sheets_last_sync_at', ''),
      getSetting(store, 'sheets_last_status', 'Not connected'),
      getSetting(store, 'owner_passcode_hash', ''),
    ]);
  return {
    ...pub,
    whatsappGroupUrl,
    sheetsWebhookUrl,
    sheetsLastSyncAt,
    sheetsLastStatus,
    customPasscodeSet: Boolean(passcodeHash),
  };
}

export async function logActivity(store, type, message) {
  const id = makeId('act');
  const now = new Date().toISOString();
  await store.run('INSERT INTO activity_log (id, type, message, created_at) VALUES (?, ?, ?, ?)', [
    id,
    String(type).slice(0, 40),
    String(message).slice(0, 300),
    now,
  ]);
  await store.run(
    `DELETE FROM activity_log WHERE id NOT IN (SELECT id FROM activity_log ORDER BY created_at DESC LIMIT 120)`
  );
  return { id, type, message, created_at: now };
}

export async function syncToGoogleSheets(store, sheet, row) {
  const webhookUrl = (await getSetting(store, 'sheets_webhook_url', '')).trim();
  if (!webhookUrl) return { ok: false, skipped: true };

  const now = new Date().toISOString();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const gymName = await getSetting(store, 'gym_name', 'Rohit Gym');
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sheet, syncedAt: now, gymName, row }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      await setSetting(store, 'sheets_last_sync_at', now);
      await setSetting(store, 'sheets_last_status', `Synced (${sheet})`);
      return { ok: true };
    }
    await setSetting(store, 'sheets_last_status', `HTTP ${res.status} (${sheet})`);
    return { ok: false, status: res.status };
  } catch (err) {
    await setSetting(store, 'sheets_last_status', `Sync failed: ${err.message}`);
    return { ok: false, error: err.message };
  }
}

export async function getSnapshot(store) {
  const [plans, members, trials, payments, transformations, activity, users, salaries, settings] =
    await Promise.all([
      store.all('SELECT * FROM plans ORDER BY sort_order ASC, name ASC'),
      store.all('SELECT * FROM members ORDER BY created_at DESC'),
      store.all('SELECT * FROM trials ORDER BY created_at DESC'),
      store.all('SELECT * FROM payments ORDER BY created_at DESC LIMIT 250'),
      store.all('SELECT * FROM transformations ORDER BY sort_order ASC, created_at DESC'),
      store.all('SELECT * FROM activity_log ORDER BY created_at DESC LIMIT 40'),
      store.all('SELECT id, username, full_name, role, phone, salary_inr, active, created_by, created_at, updated_at FROM users ORDER BY role ASC, created_at ASC'),
      store.all('SELECT * FROM salaries ORDER BY created_at DESC LIMIT 200'),
      getOwnerSettings(store),
    ]);

  const currentMonth = new Date().toISOString().slice(0, 7);
  const monthlySalaryPaidInr = salaries
    .filter((s) => s.month === currentMonth && s.status === 'paid')
    .reduce((acc, s) => acc + Number(s.amount_inr || 0), 0);

  const stats = {
    totalMembers: members.length,
    activeMembers: members.filter((m) => m.status === 'active').length,
    trialMembers: members.filter((m) => m.status === 'trial').length,
    newTrials: trials.filter((t) => t.status === 'new').length,
    openTrials: trials.filter((t) => t.status === 'new' || t.status === 'contacted').length,
    paidRevenueInr: payments
      .filter((p) => p.status === 'paid')
      .reduce((acc, p) => acc + Number(p.amount_inr || 0), 0),
    pendingPayments: payments.filter((p) => p.status === 'pending').length,
    publishedTransformations: transformations.filter((t) => Number(t.published) === 1).length,
    totalStaff: users.filter((u) => u.role === 'staff' && Number(u.active) === 1).length,
    totalOwners: users.filter((u) => u.role === 'owner' && Number(u.active) === 1).length,
    monthlySalaryPaidInr,
  };

  return {
    plans,
    members,
    trials,
    payments,
    transformations,
    activity,
    users,
    salaries,
    stats,
    settings,
    whatsappNumber: settings.whatsappNumber,
  };
}

export async function getStaffSnapshot(store, userId) {
  const [plans, members, trials, payments, me, mySalaries, pub, groupUrl] = await Promise.all([
    store.all('SELECT id, name, description, duration_days, price_inr FROM plans WHERE active = 1 ORDER BY sort_order ASC'),
    store.all('SELECT * FROM members ORDER BY created_at DESC'),
    store.all('SELECT * FROM trials ORDER BY created_at DESC'),
    store.all('SELECT id, member_id, member_name, plan_name, amount_inr, method, status, notes, created_at FROM payments ORDER BY created_at DESC LIMIT 120'),
    store.get('SELECT id, username, full_name, role, phone, salary_inr, active, created_at FROM users WHERE id = ?', [userId]),
    store.all('SELECT id, month, amount_inr, method, status, notes, paid_at FROM salaries WHERE user_id = ? ORDER BY month DESC, created_at DESC', [userId]),
    getPublicSettings(store),
    getSetting(store, 'whatsapp_group_url', ''),
  ]);

  return {
    plans,
    members,
    trials,
    payments,
    me,
    mySalaries,
    settings: { ...pub, whatsappGroupUrl: groupUrl.trim() },
    stats: {
      totalMembers: members.length,
      activeMembers: members.filter((m) => m.status === 'active').length,
      newTrials: trials.filter((t) => t.status === 'new').length,
      pendingPayments: payments.filter((p) => p.status === 'pending').length,
    },
  };
}
