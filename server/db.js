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
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  const now = new Date().toISOString();

  // Seed default programs without inventing prices (owner sets real INR fee in console)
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

  // Ensure default whatsapp setting
  const waExists = db.prepare('SELECT key FROM settings WHERE key = ?').get('whatsapp_number');
  if (!waExists) {
    db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
      'whatsapp_number',
      process.env.WHATSAPP_NUMBER || '917207819299',
      now
    );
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

export function getSnapshot(db) {
  const plans = db.prepare('SELECT * FROM plans ORDER BY sort_order ASC, name ASC').all();
  const members = db.prepare('SELECT * FROM members ORDER BY created_at DESC').all();
  const trials = db.prepare('SELECT * FROM trials ORDER BY created_at DESC').all();
  const payments = db.prepare('SELECT * FROM payments ORDER BY created_at DESC LIMIT 200').all();
  const whatsappNumber = getSetting(db, 'whatsapp_number', process.env.WHATSAPP_NUMBER || '917207819299');

  const stats = {
    totalMembers: members.length,
    activeMembers: members.filter((m) => m.status === 'active').length,
    trialMembers: members.filter((m) => m.status === 'trial').length,
    openTrials: trials.filter((t) => t.status === 'new' || t.status === 'contacted').length,
    paidRevenueInr: payments
      .filter((p) => p.status === 'paid')
      .reduce((acc, p) => acc + Number(p.amount_inr || 0), 0),
    pendingPayments: payments.filter((p) => p.status === 'pending').length,
  };

  return { plans, members, trials, payments, stats, whatsappNumber };
}
