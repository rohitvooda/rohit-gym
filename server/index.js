import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import Stripe from 'stripe';
import {
  openDatabase,
  makeId,
  getSetting,
  setSetting,
  getPublicSettings,
  getSnapshot,
  getStaffSnapshot,
  logActivity,
  syncToGoogleSheets,
} from './db.js';
import {
  hashPasscode,
  verifyPasscode,
  createSessionToken,
  decodeSessionToken,
  extractToken,
  requireAuth,
  requireOwner,
  getOwnerPasscode,
} from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const PORT = Number(process.env.PORT || 3001);

const { db, dbPath, isEphemeral } = openDatabase();
const isVercel = Boolean(process.env.VERCEL);

const stripeSecret = (process.env.STRIPE_SECRET_KEY || '').trim();
const stripe = stripeSecret ? new Stripe(stripeSecret) : null;
const stripeConfigured = Boolean(stripe);

// Realtime Server-Sent Events hub
const sseClients = new Set();
function broadcast(event, payload = {}) {
  const data = JSON.stringify({ event, payload, at: new Date().toISOString() });
  for (const res of sseClients) {
    try {
      res.write(`event: ${event}\ndata: ${data}\n\n`);
    } catch {
      sseClients.delete(res);
    }
  }
}

function getAppUrl(req) {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, '');
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  return `${proto}://${req.get('host')}`;
}

function sanitizeImageData(val, maxLen = 900_000) {
  const s = String(val || '').trim();
  if (!s) return '';
  if (s.startsWith('data:image/') || s.startsWith('https://') || s.startsWith('http://')) {
    return s.length <= maxLen ? s : '';
  }
  return '';
}

function csvEscape(v) {
  const s = String(v ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replaceAll('"', '""')}"`;
  }
  return s;
}

function rowsToCsv(headers, rows) {
  const lines = [headers.map(csvEscape).join(',')];
  for (const r of rows) {
    lines.push(headers.map((h) => csvEscape(r[h])).join(','));
  }
  return '\uFEFF' + lines.join('\r\n');
}

function finalizePaidPayment(paymentId, stripeIntent = '', sourceNote = '') {
  const existing = db.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId);
  if (!existing) return null;

  const now = new Date().toISOString();
  const groupUrl = getSetting(db, 'whatsapp_group_url', '').trim();
  const invitedAt = groupUrl ? now : existing.whatsapp_group_invited_at || '';

  db.prepare(`
    UPDATE payments
    SET status = 'paid',
        stripe_payment_intent = COALESCE(NULLIF(?, ''), stripe_payment_intent),
        whatsapp_group_invited_at = COALESCE(NULLIF(?, ''), whatsapp_group_invited_at),
        notes = COALESCE(NULLIF(?, ''), notes),
        updated_at = ?
    WHERE id = ?
  `).run(stripeIntent, invitedAt, sourceNote, now, existing.id);

  if (existing.member_id) {
    db.prepare(`
      UPDATE members
      SET payment_status = 'paid',
          status = 'active',
          whatsapp_group_invited_at = COALESCE(NULLIF(?, ''), whatsapp_group_invited_at),
          updated_at = ?
      WHERE id = ?
    `).run(invitedAt, now, existing.member_id);
  }

  const updated = db.prepare('SELECT * FROM payments WHERE id = ?').get(existing.id);
  logActivity(
    db,
    'payment',
    `${updated.member_name} paid ₹${Number(updated.amount_inr).toLocaleString('en-IN')} (${updated.method.toUpperCase()})${groupUrl ? ' — group invite unlocked' : ''}`
  );
  broadcast('payment.updated', { id: updated.id, memberName: updated.member_name, amount: updated.amount_inr });
  broadcast('snapshot.refresh', { source: 'payment-paid', id: updated.id });
  void syncToGoogleSheets(db, 'Payments', updated);
  return updated;
}

const app = express();

// Stripe webhook MUST receive raw body before express.json()
app.post('/api/webhooks/stripe', express.raw({ type: 'application/json' }), (req, res) => {
  if (!stripe) {
    return res.status(400).json({ error: 'Stripe is not configured on this server.' });
  }
  const sig = req.headers['stripe-signature'];
  const webhookSecret = (process.env.STRIPE_WEBHOOK_SECRET || '').trim();

  let event;
  try {
    if (webhookSecret && sig) {
      event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);
    } else {
      event = JSON.parse(req.body.toString('utf8'));
    }
  } catch (err) {
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const existing = db
      .prepare('SELECT * FROM payments WHERE stripe_session_id = ?')
      .get(session.id);
    if (existing) {
      finalizePaidPayment(existing.id, String(session.payment_intent || ''), 'Paid via Stripe Checkout');
    }
  }

  res.json({ received: true });
});

// Generous JSON limit for compressed member profile photos & before/after images
app.use(express.json({ limit: '6mb' }));

// Prevent browsers/proxies from caching live API snapshots on refresh
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

// Health & public config (never exposes secrets or private WhatsApp group invite link)
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    database: {
      engine: 'sqlite',
      path: path.basename(dbPath),
      connected: true,
      ephemeral: isEphemeral,
    },
    stripe: {
      configured: stripeConfigured,
      mode: stripeConfigured
        ? stripeSecret.startsWith('sk_live_') ? 'live' : 'test'
        : 'local-ledger',
      currency: (process.env.STRIPE_CURRENCY || 'inr').toUpperCase(),
    },
    realtimeClients: sseClients.size,
  });
});

app.get('/api/public/config', (_req, res) => {
  const pub = getPublicSettings(db);
  const transformationsCount = db
    .prepare('SELECT COUNT(*) as c FROM transformations WHERE published = 1')
    .get().c;
  res.json({
    ...pub,
    stripeConfigured,
    transformationsCount,
    plans: db
      .prepare('SELECT id, name, description, duration_days, price_inr FROM plans WHERE active = 1 ORDER BY sort_order ASC')
      .all(),
  });
});

// Public Transformations gallery (only published real owner entries)
app.get('/api/public/transformations', (_req, res) => {
  const pub = getPublicSettings(db);
  const items = db
    .prepare('SELECT id, title, member_label, program_id, duration_text, story, before_photo, after_photo, created_at FROM transformations WHERE published = 1 ORDER BY sort_order ASC, created_at DESC')
    .all();
  res.json({ gym: pub, transformations: items });
});

// Public free-trial intake (saves directly to SQLite, logs activity, pushes SSE, syncs Google Sheets)
app.post('/api/trials', (req, res) => {
  const name = String(req.body?.name || '').trim();
  const phone = String(req.body?.phone || '').trim();
  const program_id = String(req.body?.program_id || 'beginner-strength').trim();
  const preferred_slot = String(req.body?.preferred_slot || 'Morning (5 AM - 11 AM)').trim();
  const notes = String(req.body?.notes || '').trim();

  if (!name || !phone) {
    return res.status(400).json({ error: 'Name and phone number are required.' });
  }

  const id = makeId('trl');
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO trials (id, name, phone, program_id, preferred_slot, status, notes, created_at)
    VALUES (?, ?, ?, ?, ?, 'new', ?, ?)
  `).run(
    id,
    name.slice(0, 120),
    phone.slice(0, 32),
    program_id.slice(0, 64),
    preferred_slot.slice(0, 80),
    notes.slice(0, 400),
    now
  );

  const created = db.prepare('SELECT * FROM trials WHERE id = ?').get(id);
  logActivity(db, 'trial', `New free trial: ${created.name} (${created.phone}) — ${created.preferred_slot}`);
  broadcast('trial.created', created);
  broadcast('snapshot.refresh', { source: 'trial-created', id });
  void syncToGoogleSheets(db, 'Trials', created);
  res.status(201).json(created);
});

// Public checkout session creation (for member self-pay links or admin)
app.post('/api/payments/create-checkout-session', async (req, res) => {
  try {
    const planId = String(req.body?.plan_id || '').trim();
    const memberId = String(req.body?.member_id || '').trim();
    const memberNameInput = String(req.body?.member_name || '').trim();
    const customAmountInr = Number(req.body?.amount_inr || 0);

    const plan = planId ? db.prepare('SELECT * FROM plans WHERE id = ?').get(planId) : null;
    const member = memberId ? db.prepare('SELECT * FROM members WHERE id = ?').get(memberId) : null;

    const amountInr = Math.round(customAmountInr > 0 ? customAmountInr : Number(plan?.price_inr || 0));
    const memberName = member?.name || memberNameInput || 'Walk-in Member';
    const planName = plan?.name || String(req.body?.plan_name || 'Gym Membership').trim();
    const gymName = getSetting(db, 'gym_name', 'Rohit Gym');

    if (amountInr <= 0) {
      return res.status(400).json({ error: 'Set a valid INR amount greater than 0 before creating a payment link.' });
    }

    const paymentId = makeId('pay');
    const now = new Date().toISOString();
    const currency = (process.env.STRIPE_CURRENCY || 'inr').toLowerCase();
    const origin = getAppUrl(req);

    if (stripe) {
      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        payment_method_types: ['card'],
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency,
              unit_amount: amountInr * 100,
              product_data: {
                name: `${gymName} — ${planName}`,
                description: memberName,
              },
            },
          },
        ],
        metadata: { paymentId, memberId: member?.id || '', planId: plan?.id || '' },
        success_url: `${origin}/pay.html?status=success&payment_id=${paymentId}&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}/pay.html?status=cancelled&payment_id=${paymentId}`,
      });

      db.prepare(`
        INSERT INTO payments (id, member_id, member_name, plan_id, plan_name, amount_inr, currency, method, status, stripe_session_id, notes, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'stripe', 'pending', ?, 'Stripe Checkout link generated', ?, ?)
      `).run(paymentId, member?.id || '', memberName, plan?.id || '', planName, amountInr, currency, session.id, now, now);

      logActivity(db, 'payment', `Stripe link created for ${memberName} (₹${amountInr.toLocaleString('en-IN')})`);
      broadcast('snapshot.refresh', { source: 'stripe-link' });
      return res.status(201).json({
        mode: 'stripe',
        paymentId,
        sessionId: session.id,
        url: session.url,
      });
    }

    const fakeSessionId = `local_test_${paymentId}`;
    db.prepare(`
      INSERT INTO payments (id, member_id, member_name, plan_id, plan_name, amount_inr, currency, method, status, stripe_session_id, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'stripe', 'pending', ?, 'Test mode: set STRIPE_SECRET_KEY in .env for live Stripe Checkout', ?, ?)
    `).run(paymentId, member?.id || '', memberName, plan?.id || '', planName, amountInr, currency, fakeSessionId, now, now);

    logActivity(db, 'payment', `Test checkout created for ${memberName} (₹${amountInr.toLocaleString('en-IN')})`);
    broadcast('snapshot.refresh', { source: 'local-checkout' });
    return res.status(201).json({
      mode: 'local-ledger',
      paymentId,
      sessionId: fakeSessionId,
      url: `${origin}/pay.html?mode=local&payment_id=${paymentId}`,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Could not create payment session.' });
  }
});

// Public UPI payment submission (member enters UTR/ref ID -> owner approves live -> unlocks WhatsApp group!)
app.post('/api/payments/submit-upi', (req, res) => {
  const memberName = String(req.body?.member_name || '').trim();
  const phone = String(req.body?.phone || '').trim();
  const utr = String(req.body?.utr || '').trim();
  const planId = String(req.body?.plan_id || 'beginner-strength').trim();
  const customAmount = Number(req.body?.amount_inr || 0);

  if (!memberName || !phone || !utr) {
    return res.status(400).json({ error: 'Name, WhatsApp phone, and UPI Transaction / UTR ID are required.' });
  }
  if (utr.length < 6) {
    return res.status(400).json({ error: 'Enter a valid UPI Transaction / UTR reference ID (at least 6 characters).' });
  }

  const plan = db.prepare('SELECT * FROM plans WHERE id = ?').get(planId);
  const amountInr = Math.round(customAmount > 0 ? customAmount : Number(plan?.price_inr || 0));
  if (amountInr <= 0) {
    return res.status(400).json({ error: 'Enter a valid INR amount.' });
  }

  // Match existing member by phone digits or auto-create a pending member record!
  const cleanPhone = phone.replace(/\D/g, '');
  let member = null;
  if (cleanPhone.length >= 8) {
    member = db
      .prepare('SELECT * FROM members')
      .all()
      .find((m) => String(m.phone).replace(/\D/g, '').endsWith(cleanPhone.slice(-10)));
  }

  const now = new Date().toISOString();
  if (!member) {
    const memId = makeId('mem');
    db.prepare(`
      INSERT INTO members (id, name, phone, email, program_id, status, payment_status, join_date, expires_at, notes, photo_url, created_at, updated_at)
      VALUES (?, ?, ?, '', ?, 'trial', 'pending', ?, '', ?, '', ?, ?)
    `).run(memId, memberName.slice(0, 120), phone.slice(0, 32), plan?.id || planId, now.slice(0, 10), `UPI payer (UTR: ${utr})`, now, now);
    member = db.prepare('SELECT * FROM members WHERE id = ?').get(memId);
  }

  const paymentId = makeId('pay');
  const noteText = `UTR: ${utr} · Phone: ${phone}`;
  db.prepare(`
    INSERT INTO payments (id, member_id, member_name, plan_id, plan_name, amount_inr, currency, method, status, stripe_session_id, notes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'inr', 'upi', 'pending', ?, ?, ?, ?)
  `).run(paymentId, member.id, memberName.slice(0, 120), plan?.id || '', plan?.name || 'Membership', amountInr, `upi_${utr.slice(0, 40)}`, noteText.slice(0, 300), now, now);

  logActivity(db, 'payment', `UPI submitted: ${memberName} ₹${amountInr.toLocaleString('en-IN')} (UTR ${utr})`);
  broadcast('payment.updated', { id: paymentId, memberName, amount: amountInr, method: 'upi', status: 'pending' });
  broadcast('snapshot.refresh', { source: 'upi-submitted', id: paymentId });
  void syncToGoogleSheets(db, 'Payments', { id: paymentId, member_name: memberName, phone, plan_name: plan?.name || '', amount_inr: amountInr, method: 'upi', status: 'pending', utr });

  res.status(201).json({
    ok: true,
    paymentId,
    url: `/pay.html?payment_id=${paymentId}`,
  });
});

// Public payment status lookup for /pay.html (unlocks private WhatsApp group invite ONLY when paid!)
app.get('/api/payments/lookup/:paymentId', async (req, res) => {
  let payment = db
    .prepare('SELECT id, member_id, member_name, plan_name, amount_inr, currency, method, status, stripe_session_id, whatsapp_group_invited_at, notes, created_at FROM payments WHERE id = ?')
    .get(req.params.paymentId);
  if (!payment) return res.status(404).json({ error: 'Payment record not found.' });

  if (stripe && req.query.session_id && payment.status === 'pending') {
    try {
      const session = await stripe.checkout.sessions.retrieve(String(req.query.session_id));
      if (session.payment_status === 'paid') {
        payment = finalizePaidPayment(payment.id, String(session.payment_intent || ''), 'Paid via Stripe Checkout');
      }
    } catch {
      // keep existing state
    }
  }

  const groupUrl = getSetting(db, 'whatsapp_group_url', '').trim();
  const gymName = getSetting(db, 'gym_name', 'Rohit Gym');
  const whatsappNumber = getSetting(db, 'whatsapp_number', '917207819299');

  res.json({
    payment,
    stripeConfigured,
    gymName,
    whatsappNumber,
    whatsappGroupUrl: payment.status === 'paid' && groupUrl ? groupUrl : '',
  });
});

// Local-test confirmation ONLY when STRIPE_SECRET_KEY is not configured
app.post('/api/payments/local-confirm/:paymentId', (req, res) => {
  if (stripeConfigured) {
    return res.status(403).json({ error: 'Live Stripe mode active. Confirmation must come from Stripe webhook.' });
  }
  const updated = finalizePaidPayment(
    req.params.paymentId,
    '',
    'Confirmed in local test mode (no real card charged)'
  );
  if (!updated) return res.status(404).json({ error: 'Payment record not found.' });
  const groupUrl = getSetting(db, 'whatsapp_group_url', '').trim();
  res.json({ ok: true, payment: updated, whatsappGroupUrl: groupUrl });
});

// ---------------- Multi-Role Auth (Owners & Administration Staff) ----------------
app.post('/api/auth/login', (req, res) => {
  const username = String(req.body?.username || '').trim().toLowerCase();
  const passcode = String(req.body?.passcode || req.body?.password || '');
  const portal = String(req.body?.portal || 'any').toLowerCase();

  let matchedUser = null;

  if (username) {
    const u = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    if (!u || !Number(u.active)) {
      return res.status(401).json({ error: 'Invalid login ID or account disabled.' });
    }
    if (!verifyPasscode(passcode, u.password_hash)) {
      return res.status(401).json({ error: 'Wrong password.' });
    }
    matchedUser = u;
  } else {
    // Passcode-only convenience login for primary owner
    const storedHash = getSetting(db, 'owner_passcode_hash', '');
    if (verifyPasscode(passcode, storedHash)) {
      matchedUser =
        db.prepare("SELECT * FROM users WHERE role = 'owner' AND active = 1 ORDER BY created_at ASC LIMIT 1").get() || {
          id: 'usr_primary_owner',
          username: 'rohit',
          full_name: getSetting(db, 'owner_name', 'Rohit Vooda'),
          role: 'owner',
        };
    } else {
      // Also allow matching any active owner account's password
      const owners = db.prepare("SELECT * FROM users WHERE role = 'owner' AND active = 1").all();
      matchedUser = owners.find((o) => verifyPasscode(passcode, o.password_hash)) || null;
    }
    if (!matchedUser) {
      return res.status(401).json({ error: 'Wrong passcode.' });
    }
  }

  if (portal === 'owner' && matchedUser.role !== 'owner') {
    return res.status(403).json({ error: 'This account is Administration Staff. Please sign in at the Staff Portal (/staff.html).' });
  }

  const token = createSessionToken(matchedUser);
  const isSecure = isVercel || req.headers['x-forwarded-proto'] === 'https' || req.secure;
  res.setHeader(
    'Set-Cookie',
    `hg_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * 7}${isSecure ? '; Secure' : ''}`
  );
  res.json({
    ok: true,
    token,
    user: {
      id: matchedUser.id,
      username: matchedUser.username,
      fullName: matchedUser.full_name,
      role: matchedUser.role,
    },
  });
});

app.post('/api/auth/logout', (_req, res) => {
  res.setHeader('Set-Cookie', 'hg_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.json({ ok: true });
});

app.get('/api/auth/status', (req, res) => {
  const session = decodeSessionToken(extractToken(req));
  if (!session) return res.json({ authenticated: false, user: null });
  res.json({
    authenticated: true,
    user: {
      id: session.uid,
      username: session.username,
      fullName: session.fullName,
      role: session.role,
    },
  });
});

// ---------------- Protected Realtime SSE Stream (Owners & Staff) ----------------
app.get('/api/events', requireAuth, (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
  sseClients.add(res);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
      sseClients.delete(res);
    }
  }, 20000);

  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  });
});

// ---------------- Protected Owner & Staff Snapshots ----------------
app.get('/api/staff/snapshot', requireAuth, (req, res) => {
  const snap = getStaffSnapshot(db, req.user.uid);
  res.json({
    ...snap,
    system: {
      databaseEphemeral: isEphemeral,
      databaseEngine: isEphemeral ? 'SQLite (/tmp ephemeral)' : 'SQLite (node:sqlite)',
    },
  });
});

app.get('/api/admin/snapshot', requireOwner, (req, res) => {
  const snapshot = getSnapshot(db);
  res.json({
    ...snapshot,
    currentUser: req.user,
    system: {
      databaseEngine: isEphemeral ? 'SQLite (/tmp ephemeral)' : 'SQLite (node:sqlite)',
      databaseFile: path.basename(dbPath),
      databaseEphemeral: isEphemeral,
      stripeConfigured,
      stripeMode: stripeConfigured
        ? stripeSecret.startsWith('sk_live_') ? 'live' : 'test'
        : 'local-ledger',
      currency: (process.env.STRIPE_CURRENCY || 'inr').toUpperCase(),
      realtimeClients: sseClients.size,
      passcodeCustom: Boolean(process.env.OWNER_PASSCODE || snapshot.settings.customPasscodeSet),
      checkedAt: new Date().toISOString(),
    },
  });
});

// ---------------- Multi-Owner & Staff Account Management (Owner Only) ----------------
app.post('/api/admin/users', requireOwner, (req, res) => {
  const username = String(req.body?.username || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
  const fullName = String(req.body?.full_name || '').trim();
  const role = req.body?.role === 'owner' ? 'owner' : 'staff';
  const phone = String(req.body?.phone || '').trim();
  const password = String(req.body?.password || '');
  const salaryInr = Math.max(0, Math.round(Number(req.body?.salary_inr || 0)));

  if (!username || username.length < 3) {
    return res.status(400).json({ error: 'Login ID must be at least 3 characters (letters, numbers, ., _, -).' });
  }
  if (!fullName) {
    return res.status(400).json({ error: 'Full name is required.' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  }
  const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (exists) {
    return res.status(409).json({ error: `Login ID "${username}" already exists.` });
  }

  const id = makeId('usr');
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO users (id, username, full_name, role, phone, password_hash, salary_inr, active, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
  `).run(id, username, fullName.slice(0, 100), role, phone.slice(0, 32), hashPasscode(password), salaryInr, req.user.fullName || req.user.username, now, now);

  logActivity(db, 'team', `Created ${role} login: ${fullName} (@${username})`);
  broadcast('snapshot.refresh', { source: 'user-created', id });
  const created = db.prepare('SELECT id, username, full_name, role, phone, salary_inr, active, created_by, created_at FROM users WHERE id = ?').get(id);
  res.status(201).json(created);
});

app.patch('/api/admin/users/:id', requireOwner, (req, res) => {
  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Account not found.' });

  const nextRole = req.body?.role === 'owner' ? 'owner' : req.body?.role === 'staff' ? 'staff' : existing.role;
  const nextActive = req.body?.active !== undefined ? (req.body.active ? 1 : 0) : existing.active;
  const fullName = req.body?.full_name !== undefined ? String(req.body.full_name).trim() : existing.full_name;
  const phone = req.body?.phone !== undefined ? String(req.body.phone).trim() : existing.phone;
  const salaryInr = req.body?.salary_inr !== undefined ? Math.max(0, Math.round(Number(req.body.salary_inr || 0))) : existing.salary_inr;

  let pwdHash = existing.password_hash;
  if (req.body?.password && String(req.body.password).trim()) {
    const np = String(req.body.password).trim();
    if (np.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    pwdHash = hashPasscode(np);
  }

  // Prevent locking out the last active owner
  if (existing.role === 'owner' && (nextRole !== 'owner' || nextActive === 0)) {
    const activeOwners = db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'owner' AND active = 1").get().c;
    if (activeOwners <= 1) {
      return res.status(400).json({ error: 'Cannot disable or demote the last active owner.' });
    }
  }

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE users SET full_name = ?, phone = ?, role = ?, salary_inr = ?, active = ?, password_hash = ?, updated_at = ?
    WHERE id = ?
  `).run(fullName, phone, nextRole, salaryInr, nextActive, pwdHash, now, existing.id);

  logActivity(db, 'team', `Updated account @${existing.username} (${nextRole})`);
  broadcast('snapshot.refresh', { source: 'user-updated', id: existing.id });
  res.json({ ok: true });
});

app.delete('/api/admin/users/:id', requireOwner, (req, res) => {
  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Account not found.' });
  if (existing.id === req.user.uid) {
    return res.status(400).json({ error: 'You cannot delete the account you are currently signed into.' });
  }
  if (existing.role === 'owner') {
    const activeOwners = db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'owner' AND active = 1").get().c;
    if (activeOwners <= 1) {
      return res.status(400).json({ error: 'Cannot delete the last active owner.' });
    }
  }
  db.prepare('DELETE FROM users WHERE id = ?').run(existing.id);
  logActivity(db, 'team', `Removed account @${existing.username}`);
  broadcast('snapshot.refresh', { source: 'user-deleted', id: existing.id });
  res.json({ ok: true });
});

// ---------------- Staff & Owner Salary Payroll (Owner Only) ----------------
app.post('/api/admin/salaries', requireOwner, (req, res) => {
  const userId = String(req.body?.user_id || '').trim();
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user) return res.status(404).json({ error: 'Select a valid team member.' });

  const month = String(req.body?.month || new Date().toISOString().slice(0, 7)).slice(0, 7);
  const amountInr = Math.round(Number(req.body?.amount_inr ?? user.salary_inr ?? 0));
  const method = ['upi', 'cash', 'bank'].includes(req.body?.method) ? req.body.method : 'upi';
  const status = ['paid', 'pending'].includes(req.body?.status) ? req.body.status : 'paid';
  const notes = String(req.body?.notes || '').trim();

  if (amountInr <= 0) {
    return res.status(400).json({ error: 'Enter a valid salary amount in INR.' });
  }

  const id = makeId('sal');
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO salaries (id, user_id, user_name, month, amount_inr, method, status, notes, paid_by, paid_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, user.id, user.full_name, month, amountInr, method, status, notes.slice(0, 300), req.user.fullName || req.user.username, now, now);

  const created = db.prepare('SELECT * FROM salaries WHERE id = ?').get(id);
  logActivity(db, 'salary', `Salary ${status}: ${user.full_name} ₹${amountInr.toLocaleString('en-IN')} (${month})`);
  broadcast('snapshot.refresh', { source: 'salary-created', id });
  void syncToGoogleSheets(db, 'Salaries', created);
  res.status(201).json(created);
});

app.patch('/api/admin/salaries/:id', requireOwner, (req, res) => {
  const existing = db.prepare('SELECT * FROM salaries WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Salary record not found.' });
  const status = ['paid', 'pending'].includes(req.body?.status) ? req.body.status : existing.status;
  db.prepare('UPDATE salaries SET status = ?, paid_at = ? WHERE id = ?').run(status, new Date().toISOString(), existing.id);
  broadcast('snapshot.refresh', { source: 'salary-updated', id: existing.id });
  res.json({ ok: true });
});

app.delete('/api/admin/salaries/:id', requireOwner, (req, res) => {
  db.prepare('DELETE FROM salaries WHERE id = ?').run(req.params.id);
  broadcast('snapshot.refresh', { source: 'salary-deleted', id: req.params.id });
  res.json({ ok: true });
});

// DB Live Ping & Stats
app.get('/api/admin/db/ping', requireOwner, (_req, res) => {
  const start = performance.now();
  const counts = {
    members: db.prepare('SELECT COUNT(*) as c FROM members').get().c,
    trials: db.prepare('SELECT COUNT(*) as c FROM trials').get().c,
    payments: db.prepare('SELECT COUNT(*) as c FROM payments').get().c,
    transformations: db.prepare('SELECT COUNT(*) as c FROM transformations').get().c,
    plans: db.prepare('SELECT COUNT(*) as c FROM plans').get().c,
  };
  const latencyMs = Number((performance.now() - start).toFixed(2));
  res.json({ ok: true, latencyMs, counts, path: path.basename(dbPath), ephemeral: isEphemeral, at: new Date().toISOString() });
});

// JSON Backup Download
app.get('/api/admin/backup', requireOwner, (_req, res) => {
  const snap = getSnapshot(db);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="rohit-gym-backup-${new Date().toISOString().slice(0, 10)}.json"`);
  res.send(JSON.stringify(snap, null, 2));
});

// CSV Sheet Exports (Google Sheets / Excel ready)
app.get('/api/admin/export/:kind.csv', requireOwner, (req, res) => {
  const kind = req.params.kind;
  const dateTag = new Date().toISOString().slice(0, 10);

  let csv = '';
  let filename = `rohit-gym-${kind}-${dateTag}.csv`;

  if (kind === 'members') {
    const rows = db.prepare('SELECT id, name, phone, email, program_id, status, payment_status, join_date, expires_at, whatsapp_group_invited_at, notes, created_at FROM members ORDER BY created_at DESC').all();
    csv = rowsToCsv(['id', 'name', 'phone', 'email', 'program_id', 'status', 'payment_status', 'join_date', 'expires_at', 'whatsapp_group_invited_at', 'notes', 'created_at'], rows);
  } else if (kind === 'trials') {
    const rows = db.prepare('SELECT id, name, phone, program_id, preferred_slot, status, notes, created_at FROM trials ORDER BY created_at DESC').all();
    csv = rowsToCsv(['id', 'name', 'phone', 'program_id', 'preferred_slot', 'status', 'notes', 'created_at'], rows);
  } else if (kind === 'payments') {
    const rows = db.prepare('SELECT id, member_id, member_name, plan_name, amount_inr, currency, method, status, stripe_session_id, whatsapp_group_invited_at, notes, created_at FROM payments ORDER BY created_at DESC').all();
    csv = rowsToCsv(['id', 'member_id', 'member_name', 'plan_name', 'amount_inr', 'currency', 'method', 'status', 'stripe_session_id', 'whatsapp_group_invited_at', 'notes', 'created_at'], rows);
  } else {
    return res.status(404).json({ error: 'Unknown export type.' });
  }

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(csv);
});

// Test Google Sheets Webhook
app.post('/api/admin/sheets/test', requireOwner, async (_req, res) => {
  const url = getSetting(db, 'sheets_webhook_url', '').trim();
  if (!url) {
    return res.status(400).json({ error: 'Paste your Google Apps Script Web App URL in Settings first.' });
  }
  const result = await syncToGoogleSheets(db, 'TestPing', {
    message: 'Rohit Gym live sheet connection verified',
    at: new Date().toISOString(),
  });
  broadcast('snapshot.refresh', { source: 'sheets-test' });
  if (!result.ok) {
    return res.status(502).json({ error: `Sheets webhook did not accept ping (${result.error || `HTTP ${result.status}`}).` });
  }
  res.json({ ok: true, status: getSetting(db, 'sheets_last_status') });
});

// Members CRUD (add/edit open to Owners & Administration Staff; delete is Owner-only!)
app.post('/api/admin/members', requireAuth, (req, res) => {
  const name = String(req.body?.name || '').trim();
  const phone = String(req.body?.phone || '').trim();
  if (!name || !phone) {
    return res.status(400).json({ error: 'Name and phone are required.' });
  }
  const id = makeId('mem');
  const now = new Date().toISOString();
  const programId = String(req.body?.program_id || 'beginner-strength').trim();
  const status = ['active', 'trial', 'paused', 'expired'].includes(req.body?.status) ? req.body.status : 'trial';
  const paymentStatus = ['paid', 'pending', 'due'].includes(req.body?.payment_status) ? req.body.payment_status : 'pending';
  const joinDate = String(req.body?.join_date || now.slice(0, 10));
  const expiresAt = String(req.body?.expires_at || '');
  const email = String(req.body?.email || '').trim();
  const notes = String(req.body?.notes || '').trim();
  const photoUrl = sanitizeImageData(req.body?.photo_url);

  db.prepare(`
    INSERT INTO members (id, name, phone, email, program_id, status, payment_status, join_date, expires_at, notes, photo_url, created_by_id, created_by_name, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    name.slice(0, 120),
    phone.slice(0, 32),
    email.slice(0, 120),
    programId,
    status,
    paymentStatus,
    joinDate,
    expiresAt,
    notes.slice(0, 500),
    photoUrl,
    req.user.uid || '',
    req.user.fullName || req.user.username || '',
    now,
    now
  );

  const member = db.prepare('SELECT * FROM members WHERE id = ?').get(id);
  logActivity(db, 'member', `${req.user.fullName || req.user.username} added ${member.name} (${member.status})`);
  broadcast('snapshot.refresh', { source: 'member-created', id });
  void syncToGoogleSheets(db, 'Members', { ...member, photo_url: member.photo_url ? '[photo stored]' : '' });
  res.status(201).json(member);
});

app.patch('/api/admin/members/:id', requireAuth, (req, res) => {
  const existing = db.prepare('SELECT * FROM members WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Member not found.' });

  const now = new Date().toISOString();
  const photoUrl =
    req.body?.photo_url !== undefined ? sanitizeImageData(req.body.photo_url) : existing.photo_url;

  const next = {
    name: req.body?.name !== undefined ? String(req.body.name).trim() : existing.name,
    phone: req.body?.phone !== undefined ? String(req.body.phone).trim() : existing.phone,
    email: req.body?.email !== undefined ? String(req.body.email).trim() : existing.email,
    program_id: req.body?.program_id !== undefined ? String(req.body.program_id).trim() : existing.program_id,
    status: ['active', 'trial', 'paused', 'expired'].includes(req.body?.status) ? req.body.status : existing.status,
    payment_status: ['paid', 'pending', 'due'].includes(req.body?.payment_status) ? req.body.payment_status : existing.payment_status,
    join_date: req.body?.join_date !== undefined ? String(req.body.join_date) : existing.join_date,
    expires_at: req.body?.expires_at !== undefined ? String(req.body.expires_at) : existing.expires_at,
    notes: req.body?.notes !== undefined ? String(req.body.notes) : existing.notes,
    whatsapp_group_invited_at:
      req.body?.mark_group_invited ? now : existing.whatsapp_group_invited_at || '',
  };

  db.prepare(`
    UPDATE members
    SET name = ?, phone = ?, email = ?, program_id = ?, status = ?, payment_status = ?, join_date = ?, expires_at = ?, notes = ?, photo_url = ?, whatsapp_group_invited_at = ?, updated_at = ?
    WHERE id = ?
  `).run(
    next.name,
    next.phone,
    next.email,
    next.program_id,
    next.status,
    next.payment_status,
    next.join_date,
    next.expires_at,
    next.notes,
    photoUrl,
    next.whatsapp_group_invited_at,
    now,
    existing.id
  );

  const updated = db.prepare('SELECT * FROM members WHERE id = ?').get(existing.id);
  logActivity(db, 'member', `Updated member: ${updated.name}`);
  broadcast('snapshot.refresh', { source: 'member-updated', id: existing.id });
  res.json(updated);
});

app.delete('/api/admin/members/:id', requireOwner, (req, res) => {
  const existing = db.prepare('SELECT name FROM members WHERE id = ?').get(req.params.id);
  const result = db.prepare('DELETE FROM members WHERE id = ?').run(req.params.id);
  if (result.changes === 0) return res.status(404).json({ error: 'Member not found.' });
  logActivity(db, 'member', `Removed member: ${existing?.name || req.params.id}`);
  broadcast('snapshot.refresh', { source: 'member-deleted', id: req.params.id });
  res.json({ ok: true });
});

// Trials management (Owners & Administration Staff)
app.patch('/api/admin/trials/:id', requireAuth, (req, res) => {
  const existing = db.prepare('SELECT * FROM trials WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Trial inquiry not found.' });

  const status = ['new', 'contacted', 'completed', 'converted'].includes(req.body?.status)
    ? req.body.status
    : existing.status;
  db.prepare('UPDATE trials SET status = ? WHERE id = ?').run(status, existing.id);

  if (req.body?.convertToMember) {
    const now = new Date().toISOString();
    const memId = makeId('mem');
    db.prepare(`
      INSERT INTO members (id, name, phone, email, program_id, status, payment_status, join_date, expires_at, notes, photo_url, created_at, updated_at)
      VALUES (?, ?, ?, '', ?, 'trial', 'pending', ?, '', ?, '', ?, ?)
    `).run(
      memId,
      existing.name,
      existing.phone,
      existing.program_id || 'beginner-strength',
      now.slice(0, 10),
      `Converted from trial (${existing.preferred_slot})`,
      now,
      now
    );
    db.prepare("UPDATE trials SET status = 'converted' WHERE id = ?").run(existing.id);
    logActivity(db, 'trial', `Converted trial to member: ${existing.name}`);
  } else {
    logActivity(db, 'trial', `Trial ${existing.name} marked ${status}`);
  }

  broadcast('snapshot.refresh', { source: 'trial-updated', id: existing.id });
  res.json({ ok: true });
});

app.delete('/api/admin/trials/:id', requireOwner, (req, res) => {
  db.prepare('DELETE FROM trials WHERE id = ?').run(req.params.id);
  broadcast('snapshot.refresh', { source: 'trial-deleted', id: req.params.id });
  res.json({ ok: true });
});

// Manual Cash / UPI / Card payment record (Owners & Administration Staff)
app.post('/api/admin/payments/manual', requireAuth, (req, res) => {
  const memberId = String(req.body?.member_id || '').trim();
  const member = memberId ? db.prepare('SELECT * FROM members WHERE id = ?').get(memberId) : null;
  const memberName = member?.name || String(req.body?.member_name || '').trim();
  const amountInr = Math.round(Number(req.body?.amount_inr || 0));
  const method = ['upi', 'cash', 'card', 'stripe'].includes(req.body?.method) ? req.body.method : 'upi';
  const status = ['paid', 'pending', 'failed', 'refunded'].includes(req.body?.status) ? req.body.status : 'paid';
  const planId = String(req.body?.plan_id || '').trim();
  const plan = planId ? db.prepare('SELECT * FROM plans WHERE id = ?').get(planId) : null;
  const notes = String(req.body?.notes || '').trim();

  if (!memberName || amountInr <= 0) {
    return res.status(400).json({ error: 'Member name and positive INR amount are required.' });
  }

  const id = makeId('pay');
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO payments (id, member_id, member_name, plan_id, plan_name, amount_inr, currency, method, status, notes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'inr', ?, ?, ?, ?, ?)
  `).run(
    id,
    member?.id || '',
    memberName,
    plan?.id || '',
    plan?.name || String(req.body?.plan_name || 'Manual Entry'),
    amountInr,
    method,
    status === 'paid' ? 'pending' : status,
    notes.slice(0, 300),
    now,
    now
  );

  const created =
    status === 'paid'
      ? finalizePaidPayment(id, '', notes)
      : db.prepare('SELECT * FROM payments WHERE id = ?').get(id);

  if (status !== 'paid') {
    broadcast('snapshot.refresh', { source: 'manual-payment', id });
  }
  const groupUrl = getSetting(db, 'whatsapp_group_url', '').trim();
  res.status(201).json({ ...created, whatsappGroupUrl: status === 'paid' ? groupUrl : '' });
});

app.patch('/api/admin/payments/:id', requireAuth, (req, res) => {
  const existing = db.prepare('SELECT * FROM payments WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Payment not found.' });
  const status = ['paid', 'pending', 'failed', 'refunded'].includes(req.body?.status)
    ? req.body.status
    : existing.status;

  if (status === 'paid') {
    const updated = finalizePaidPayment(existing.id, '', '');
    return res.json({ ok: true, payment: updated, whatsappGroupUrl: getSetting(db, 'whatsapp_group_url', '').trim() });
  }

  const now = new Date().toISOString();
  db.prepare('UPDATE payments SET status = ?, updated_at = ? WHERE id = ?').run(status, now, existing.id);
  broadcast('snapshot.refresh', { source: 'payment-status', id: existing.id });
  res.json({ ok: true });
});

// Transformations CRUD (Owner Console manages real before/after client results)
app.post('/api/admin/transformations', requireOwner, (req, res) => {
  const title = String(req.body?.title || '').trim();
  const memberLabel = String(req.body?.member_label || '').trim();
  const programId = String(req.body?.program_id || 'beginner-strength').trim();
  const durationText = String(req.body?.duration_text || '').trim();
  const story = String(req.body?.story || '').trim();
  const beforePhoto = sanitizeImageData(req.body?.before_photo, 1_800_000);
  const afterPhoto = sanitizeImageData(req.body?.after_photo, 1_800_000);
  const published = req.body?.published === false ? 0 : 1;

  if (!title || !memberLabel || !beforePhoto || !afterPhoto) {
    return res.status(400).json({ error: 'Title, client name, before photo, and after photo are required.' });
  }

  const id = makeId('trf');
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO transformations (id, title, member_label, program_id, duration_text, story, before_photo, after_photo, published, sort_order, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(id, title.slice(0, 120), memberLabel.slice(0, 80), programId, durationText.slice(0, 60), story.slice(0, 600), beforePhoto, afterPhoto, published, now);

  const item = db.prepare('SELECT * FROM transformations WHERE id = ?').get(id);
  logActivity(db, 'transformation', `Added transformation: ${item.title} (${item.member_label})`);
  broadcast('snapshot.refresh', { source: 'transformation-created', id });
  res.status(201).json(item);
});

app.patch('/api/admin/transformations/:id', requireOwner, (req, res) => {
  const existing = db.prepare('SELECT * FROM transformations WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Transformation not found.' });
  const published = req.body?.published !== undefined ? (req.body.published ? 1 : 0) : existing.published;
  const title = req.body?.title !== undefined ? String(req.body.title).trim() : existing.title;
  const story = req.body?.story !== undefined ? String(req.body.story).trim() : existing.story;
  db.prepare('UPDATE transformations SET title = ?, story = ?, published = ? WHERE id = ?').run(
    title,
    story,
    published,
    existing.id
  );
  broadcast('snapshot.refresh', { source: 'transformation-updated', id: existing.id });
  res.json({ ok: true });
});

app.delete('/api/admin/transformations/:id', requireOwner, (req, res) => {
  db.prepare('DELETE FROM transformations WHERE id = ?').run(req.params.id);
  broadcast('snapshot.refresh', { source: 'transformation-deleted', id: req.params.id });
  res.json({ ok: true });
});

// Plans pricing editor
app.patch('/api/admin/plans/:id', requireOwner, (req, res) => {
  const existing = db.prepare('SELECT * FROM plans WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Plan not found.' });
  const priceInr = Math.max(0, Math.round(Number(req.body?.price_inr ?? existing.price_inr)));
  const durationDays = Math.max(1, Math.round(Number(req.body?.duration_days ?? existing.duration_days)));
  const description = String(req.body?.description ?? existing.description).trim();
  const now = new Date().toISOString();
  db.prepare('UPDATE plans SET price_inr = ?, duration_days = ?, description = ?, updated_at = ? WHERE id = ?').run(
    priceInr,
    durationDays,
    description,
    now,
    existing.id
  );
  logActivity(db, 'settings', `Updated plan ${existing.name}: ₹${priceInr}`);
  broadcast('snapshot.refresh', { source: 'plan-updated', id: existing.id });
  res.json(db.prepare('SELECT * FROM plans WHERE id = ?').get(existing.id));
});

// Full live Owner Settings (gym name, owner, city, timings, WhatsApp number, WhatsApp group URL, Google Sheets webhook, passcode)
app.patch('/api/admin/settings', requireOwner, (req, res) => {
  const b = req.body || {};

  if (b.gym_name !== undefined) setSetting(db, 'gym_name', String(b.gym_name).trim().slice(0, 80) || 'Rohit Gym');
  if (b.owner_name !== undefined) setSetting(db, 'owner_name', String(b.owner_name).trim().slice(0, 80));
  if (b.city !== undefined) setSetting(db, 'city', String(b.city).trim().slice(0, 80));
  if (b.timings !== undefined) setSetting(db, 'timings', String(b.timings).trim().slice(0, 160));

  if (b.whatsapp_number !== undefined) {
    const cleaned = String(b.whatsapp_number).replace(/\D/g, '');
    if (cleaned.length < 8) {
      return res.status(400).json({ error: 'Enter a valid WhatsApp number with country code (e.g. 917207819299).' });
    }
    setSetting(db, 'whatsapp_number', cleaned);
  }

  if (b.whatsapp_group_url !== undefined) {
    const url = String(b.whatsapp_group_url).trim();
    if (url && !url.startsWith('https://chat.whatsapp.com/') && !url.startsWith('https://wa.me/')) {
      return res.status(400).json({ error: 'WhatsApp group link must start with https://chat.whatsapp.com/' });
    }
    setSetting(db, 'whatsapp_group_url', url);
  }

  if (b.sheets_webhook_url !== undefined) {
    const url = String(b.sheets_webhook_url).trim();
    if (url && !url.startsWith('https://')) {
      return res.status(400).json({ error: 'Google Sheets webhook URL must start with https://' });
    }
    setSetting(db, 'sheets_webhook_url', url);
    if (!url) setSetting(db, 'sheets_last_status', 'Not connected');
  }

  if (b.upi_id !== undefined) {
    setSetting(db, 'upi_id', String(b.upi_id).trim().slice(0, 120));
  }
  if (b.upi_payee_name !== undefined) {
    setSetting(db, 'upi_payee_name', String(b.upi_payee_name).trim().slice(0, 80) || 'Rohit Gym');
  }
  if (b.upi_qr_image !== undefined) {
    setSetting(db, 'upi_qr_image', sanitizeImageData(b.upi_qr_image, 1_200_000));
  }

  if (b.new_passcode !== undefined && String(b.new_passcode).trim()) {
    const np = String(b.new_passcode).trim();
    if (np.length < 6) {
      return res.status(400).json({ error: 'New owner passcode must be at least 6 characters.' });
    }
    setSetting(db, 'owner_passcode_hash', hashPasscode(np));
    logActivity(db, 'settings', 'Owner console passcode updated');
  } else {
    logActivity(db, 'settings', 'Owner settings saved');
  }

  broadcast('snapshot.refresh', { source: 'settings-updated' });
  res.json({ ok: true, whatsappNumber: getSetting(db, 'whatsapp_number') });
});

// Serve built static frontend from dist/ when running standalone Node server
if (!isVercel && fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('/admin', (_req, res) => res.sendFile(path.join(distDir, 'admin.html')));
  app.get('/staff', (_req, res) => res.sendFile(path.join(distDir, 'staff.html')));
  app.get('/pay', (_req, res) => res.sendFile(path.join(distDir, 'pay.html')));
  app.get('/transformations', (_req, res) => res.sendFile(path.join(distDir, 'transformations.html')));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    return res.sendFile(path.join(distDir, 'index.html'));
  });
} else if (!isVercel) {
  app.get('/', (_req, res) => {
    res.send('Rohit Gym API is running. Run "npm run build" to serve the built static site.');
  });
}

const isEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntry && !isVercel) {
  app.listen(PORT, () => {
    console.log(`Rohit Gym server listening at http://localhost:${PORT}`);
    console.log(`  Database : SQLite (${dbPath})`);
    console.log(`  Stripe   : ${stripeConfigured ? (stripeSecret.startsWith('sk_live_') ? 'LIVE' : 'TEST') : 'local-ledger mode (set STRIPE_SECRET_KEY in .env for live Checkout)'}`);
    if (!process.env.OWNER_PASSCODE && !getSetting(db, 'owner_passcode_hash', '')) {
      console.log(`  Owner PC : ${getOwnerPasscode()} (default local dev passcode; set OWNER_PASSCODE in .env to override)`);
    }
  });
}

export default app;
