import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const isVercel = Boolean(process.env.VERCEL);
const defaultDbPath = isVercel
  ? path.join('/tmp', 'rohit-gym.db')
  : path.join(rootDir, 'data', 'harsha-gym.db');

function ensureColumn(db, table, column, definition) {
  try {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!cols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
    }
  } catch {
    // ignore if column already exists or table pending
  }
}

export function openDatabase(customPath) {
  const dbPath = customPath || process.env.DATABASE_PATH || defaultDbPath;
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);

  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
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
  `);

  // Safe migrations for existing databases
  ensureColumn(db, 'members', 'photo_url', "TEXT DEFAULT ''");
  ensureColumn(db, 'members', 'whatsapp_group_invited_at', "TEXT DEFAULT ''");
  ensureColumn(db, 'payments', 'whatsapp_group_invited_at', "TEXT DEFAULT ''");

  const now = new Date().toISOString();

  // Seed default programs
  const planCount = db.prepare('SELECT COUNT(*) as c FROM plans').get().c;
  if (planCount === 0) {
    const insertPlan = db.prepare(`
      INSERT INTO plans (id, name, description, duration_days, price_inr, active, sort_order, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?)
    `);
    insertPlan.run(
      'beginner-strength',
      'Beginner Strength',
      '8 weeks. Learn the squat, the press and the deadlift, safely.',
      56,
      1300,
      1,
      now
    );
    insertPlan.run(
      'powerlifting',
      'Powerlifting',
      'Three lifts. Get honestly strong at them.',
      30,
      1300,
      2,
      now
    );
    insertPlan.run(
      'fat-loss-weights',
      'Fat Loss with Weights',
      'Keep the muscle, lose the rest.',
      30,
      1800,
      3,
      now
    );
  }

  // Seed editable gym settings cleanly (never overwrites owner edits)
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

  const insertSetting = db.prepare(
    'INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)'
  );
  for (const [key, val] of Object.entries(defaults)) {
    insertSetting.run(key, String(val), now);
  }

  return { db, dbPath, isEphemeral: isVercel && !process.env.DATABASE_PATH };
}

export function makeId(prefix = 'id') {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export function getSetting(db, key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSetting(db, key, value) {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(key, String(value), now);
}

export function getPublicSettings(db) {
  return {
    gymName: getSetting(db, 'gym_name', 'Rohit Gym'),
    ownerName: getSetting(db, 'owner_name', 'Rohit Vooda'),
    city: getSetting(db, 'city', 'Visakhapatnam'),
    timings: getSetting(db, 'timings', '5 AM to 11 AM. 4 PM to 10 PM. Monday to Saturday.'),
    whatsappNumber: getSetting(db, 'whatsapp_number', process.env.WHATSAPP_NUMBER || '917207819299'),
    whatsappGroupConfigured: Boolean(getSetting(db, 'whatsapp_group_url', '').trim()),
    upiId: getSetting(db, 'upi_id', '').trim(),
    upiPayeeName: getSetting(db, 'upi_payee_name', 'Rohit Gym').trim(),
    upiQrImage: getSetting(db, 'upi_qr_image', '').trim(),
  };
}

export function getOwnerSettings(db) {
  return {
    ...getPublicSettings(db),
    whatsappGroupUrl: getSetting(db, 'whatsapp_group_url', ''),
    sheetsWebhookUrl: getSetting(db, 'sheets_webhook_url', ''),
    sheetsLastSyncAt: getSetting(db, 'sheets_last_sync_at', ''),
    sheetsLastStatus: getSetting(db, 'sheets_last_status', 'Not connected'),
    customPasscodeSet: Boolean(getSetting(db, 'owner_passcode_hash', '')),
  };
}

export function logActivity(db, type, message) {
  const id = makeId('act');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO activity_log (id, type, message, created_at) VALUES (?, ?, ?, ?)').run(
    id,
    String(type).slice(0, 40),
    String(message).slice(0, 300),
    now
  );
  // Keep latest 120 entries
  db.exec(`
    DELETE FROM activity_log WHERE id NOT IN (
      SELECT id FROM activity_log ORDER BY created_at DESC LIMIT 120
    );
  `);
  return { id, type, message, created_at: now };
}

/**
 * Sends a live event row to the owner's Google Apps Script Web App URL (if configured).
 * Never blocks or fails the user's request if Sheets is unreachable.
 */
export async function syncToGoogleSheets(db, sheet, row) {
  const webhookUrl = getSetting(db, 'sheets_webhook_url', '').trim();
  if (!webhookUrl) return { ok: false, skipped: true };

  const now = new Date().toISOString();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sheet,
        syncedAt: now,
        gymName: getSetting(db, 'gym_name', 'Rohit Gym'),
        row,
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      setSetting(db, 'sheets_last_sync_at', now);
      setSetting(db, 'sheets_last_status', `Synced (${sheet})`);
      return { ok: true };
    }
    setSetting(db, 'sheets_last_status', `HTTP ${res.status} (${sheet})`);
    return { ok: false, status: res.status };
  } catch (err) {
    setSetting(db, 'sheets_last_status', `Sync failed: ${err.message}`);
    return { ok: false, error: err.message };
  }
}

export function getSnapshot(db) {
  const plans = db.prepare('SELECT * FROM plans ORDER BY sort_order ASC, name ASC').all();
  const members = db.prepare('SELECT * FROM members ORDER BY created_at DESC').all();
  const trials = db.prepare('SELECT * FROM trials ORDER BY created_at DESC').all();
  const payments = db.prepare('SELECT * FROM payments ORDER BY created_at DESC LIMIT 250').all();
  const transformations = db
    .prepare('SELECT * FROM transformations ORDER BY sort_order ASC, created_at DESC')
    .all();
  const activity = db.prepare('SELECT * FROM activity_log ORDER BY created_at DESC LIMIT 40').all();
  const settings = getOwnerSettings(db);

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
  };

  return {
    plans,
    members,
    trials,
    payments,
    transformations,
    activity,
    stats,
    settings,
    whatsappNumber: settings.whatsappNumber,
  };
}
