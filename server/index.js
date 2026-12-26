import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import Stripe from 'stripe';
import { openDatabase, makeId, getSetting, setSetting, getSnapshot } from './db.js';
import { verifyPasscode, createSessionToken, requireOwner, getOwnerPasscode, parseCookieHeader, verifySessionToken } from './auth.js';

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
    const now = new Date().toISOString();
    const existing = db
      .prepare('SELECT * FROM payments WHERE stripe_session_id = ?')
      .get(session.id);

    if (existing) {
      db.prepare(`
        UPDATE payments SET status = 'paid', stripe_payment_intent = ?, updated_at = ?
        WHERE id = ?
      `).run(String(session.payment_intent || ''), now, existing.id);

      if (existing.member_id) {
        db.prepare(`
          UPDATE members SET payment_status = 'paid', status = 'active', updated_at = ?
          WHERE id = ?
        `).run(now, existing.member_id);
      }
      broadcast('payment.updated', { id: existing.id, status: 'paid' });
      broadcast('snapshot.refresh', {});
    }
  }

  res.json({ received: true });
});

app.use(express.json({ limit: '1mb' }));

// Health & public config (never exposes secrets)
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
  const whatsappNumber = getSetting(db, 'whatsapp_number', process.env.WHATSAPP_NUMBER || '917207819299');
  res.json({
    whatsappNumber,
    stripeConfigured,
    plans: db.prepare('SELECT id, name, description, duration_days, price_inr FROM plans WHERE active = 1 ORDER BY sort_order ASC').all(),
  });
});

// Public free-trial intake (saves inquiry directly to SQLite & pushes realtime SSE update)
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
  `).run(id, name.slice(0, 120), phone.slice(0, 32), program_id.slice(0, 64), preferred_slot.slice(0, 80), notes.slice(0, 400), now);

  const created = db.prepare('SELECT * FROM trials WHERE id = ?').get(id);
  broadcast('trial.created', created);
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
                name: `Rohit Gym — ${planName}`,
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

      broadcast('snapshot.refresh', { source: 'stripe-link' });
      return res.status(201).json({
        mode: 'stripe',
        paymentId,
        sessionId: session.id,
        url: session.url,
      });
    }

    // Local test-ledger fallback (explicitly labeled non-live!)
    const fakeSessionId = `local_test_${paymentId}`;
    db.prepare(`
      INSERT INTO payments (id, member_id, member_name, plan_id, plan_name, amount_inr, currency, method, status, stripe_session_id, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'stripe', 'pending', ?, 'Test mode: set STRIPE_SECRET_KEY in .env for live Stripe Checkout', ?, ?)
    `).run(paymentId, member?.id || '', memberName, plan?.id || '', planName, amountInr, currency, fakeSessionId, now, now);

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

// Public payment status lookup for /pay.html
app.get('/api/payments/lookup/:paymentId', async (req, res) => {
  const payment = db.prepare('SELECT id, member_name, plan_name, amount_inr, currency, method, status, stripe_session_id, notes, created_at FROM payments WHERE id = ?').get(req.params.paymentId);
  if (!payment) return res.status(404).json({ error: 'Payment record not found.' });

  // If Stripe is configured and a real session_id exists, reconcile live status
  if (stripe && req.query.session_id && payment.status === 'pending') {
    try {
      const session = await stripe.checkout.sessions.retrieve(String(req.query.session_id));
      if (session.payment_status === 'paid') {
        const now = new Date().toISOString();
        db.prepare(`UPDATE payments SET status = 'paid', stripe_payment_intent = ?, updated_at = ? WHERE id = ?`)
          .run(String(session.payment_intent || ''), now, payment.id);
        payment.status = 'paid';
        broadcast('snapshot.refresh', { source: 'stripe-reconcile' });
      }
    } catch {
      // keep existing state
    }
  }

  res.json({ payment, stripeConfigured });
});

// Simulate local-test confirmation ONLY when STRIPE_SECRET_KEY is not configured
app.post('/api/payments/local-confirm/:paymentId', (req, res) => {
  if (stripeConfigured) {
    return res.status(403).json({ error: 'Live Stripe mode active. Confirmation must come from Stripe webhook.' });
  }
  const payment = db.prepare('SELECT * FROM payments WHERE id = ?').get(req.params.paymentId);
  if (!payment) return res.status(404).json({ error: 'Payment record not found.' });
  const now = new Date().toISOString();
  db.prepare(`UPDATE payments SET status = 'paid', notes = 'Confirmed in local test mode (no real card charged)', updated_at = ? WHERE id = ?`)
    .run(now, payment.id);
  if (payment.member_id) {
    db.prepare(`UPDATE members SET payment_status = 'paid', status = 'active', updated_at = ? WHERE id = ?`)
      .run(now, payment.member_id);
  }
  broadcast('snapshot.refresh', { source: 'local-confirm' });
  res.json({ ok: true, payment: db.prepare('SELECT * FROM payments WHERE id = ?').get(payment.id) });
});

// ---------------- Owner Auth ----------------
app.post('/api/auth/login', (req, res) => {
  const { passcode } = req.body || {};
  if (!verifyPasscode(passcode)) {
    return res.status(401).json({ error: 'Wrong passcode.' });
  }
  const token = createSessionToken();
  const isSecure = isVercel || req.headers['x-forwarded-proto'] === 'https' || req.secure;
  res.setHeader(
    'Set-Cookie',
    `hg_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * 7}${isSecure ? '; Secure' : ''}`
  );
  res.json({ ok: true, token });
});

app.post('/api/auth/logout', (_req, res) => {
  res.setHeader('Set-Cookie', 'hg_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.json({ ok: true });
});

app.get('/api/auth/status', (req, res) => {
  const cookies = parseCookieHeader(req.headers.cookie || '');
  const authHeader = req.headers.authorization || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const ok = verifySessionToken(bearer || cookies.hg_session || '');
  res.json({ authenticated: ok });
});

// ---------------- Protected Realtime SSE Stream ----------------
app.get('/api/events', requireOwner, (req, res) => {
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

// ---------------- Protected Owner Snapshot ----------------
app.get('/api/admin/snapshot', requireOwner, (_req, res) => {
  const snapshot = getSnapshot(db);
  res.json({
    ...snapshot,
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
      passcodeCustom: Boolean(process.env.OWNER_PASSCODE),
    },
  });
});

// Members CRUD
app.post('/api/admin/members', requireOwner, (req, res) => {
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

  db.prepare(`
    INSERT INTO members (id, name, phone, email, program_id, status, payment_status, join_date, expires_at, notes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, name.slice(0, 120), phone.slice(0, 32), email.slice(0, 120), programId, status, paymentStatus, joinDate, expiresAt, notes.slice(0, 500), now, now);

  const member = db.prepare('SELECT * FROM members WHERE id = ?').get(id);
  broadcast('snapshot.refresh', { source: 'member-created', id });
  res.status(201).json(member);
});

app.patch('/api/admin/members/:id', requireOwner, (req, res) => {
  const existing = db.prepare('SELECT * FROM members WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Member not found.' });

  const now = new Date().toISOString();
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
  };

  db.prepare(`
    UPDATE members
    SET name = ?, phone = ?, email = ?, program_id = ?, status = ?, payment_status = ?, join_date = ?, expires_at = ?, notes = ?, updated_at = ?
    WHERE id = ?
  `).run(next.name, next.phone, next.email, next.program_id, next.status, next.payment_status, next.join_date, next.expires_at, next.notes, now, existing.id);

  const updated = db.prepare('SELECT * FROM members WHERE id = ?').get(existing.id);
  broadcast('snapshot.refresh', { source: 'member-updated', id: existing.id });
  res.json(updated);
});

app.delete('/api/admin/members/:id', requireOwner, (req, res) => {
  const result = db.prepare('DELETE FROM members WHERE id = ?').run(req.params.id);
  if (result.changes === 0) return res.status(404).json({ error: 'Member not found.' });
  broadcast('snapshot.refresh', { source: 'member-deleted', id: req.params.id });
  res.json({ ok: true });
});

// Trials management
app.patch('/api/admin/trials/:id', requireOwner, (req, res) => {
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
      INSERT INTO members (id, name, phone, email, program_id, status, payment_status, join_date, expires_at, notes, created_at, updated_at)
      VALUES (?, ?, ?, '', ?, 'trial', 'pending', ?, '', ?, ?, ?)
    `).run(memId, existing.name, existing.phone, existing.program_id || 'beginner-strength', now.slice(0, 10), `Converted from trial (${existing.preferred_slot})`, now, now);
    db.prepare("UPDATE trials SET status = 'converted' WHERE id = ?").run(existing.id);
  }

  broadcast('snapshot.refresh', { source: 'trial-updated', id: existing.id });
  res.json({ ok: true });
});

app.delete('/api/admin/trials/:id', requireOwner, (req, res) => {
  db.prepare('DELETE FROM trials WHERE id = ?').run(req.params.id);
  broadcast('snapshot.refresh', { source: 'trial-deleted', id: req.params.id });
  res.json({ ok: true });
});

// Manual Cash / UPI / Card payment record
app.post('/api/admin/payments/manual', requireOwner, (req, res) => {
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
  `).run(id, member?.id || '', memberName, plan?.id || '', plan?.name || String(req.body?.plan_name || 'Manual Entry'), amountInr, method, status, notes.slice(0, 300), now, now);

  if (member && status === 'paid') {
    db.prepare(`UPDATE members SET payment_status = 'paid', status = 'active', updated_at = ? WHERE id = ?`)
      .run(now, member.id);
  }

  broadcast('snapshot.refresh', { source: 'manual-payment', id });
  res.status(201).json(db.prepare('SELECT * FROM payments WHERE id = ?').get(id));
});

app.patch('/api/admin/payments/:id', requireOwner, (req, res) => {
  const existing = db.prepare('SELECT * FROM payments WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Payment not found.' });
  const status = ['paid', 'pending', 'failed', 'refunded'].includes(req.body?.status) ? req.body.status : existing.status;
  const now = new Date().toISOString();
  db.prepare('UPDATE payments SET status = ?, updated_at = ? WHERE id = ?').run(status, now, existing.id);
  if (existing.member_id && status === 'paid') {
    db.prepare(`UPDATE members SET payment_status = 'paid', status = 'active', updated_at = ? WHERE id = ?`).run(now, existing.member_id);
  }
  broadcast('snapshot.refresh', { source: 'payment-status', id: existing.id });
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
  db.prepare('UPDATE plans SET price_inr = ?, duration_days = ?, description = ?, updated_at = ? WHERE id = ?')
    .run(priceInr, durationDays, description, now, existing.id);
  broadcast('snapshot.refresh', { source: 'plan-updated', id: existing.id });
  res.json(db.prepare('SELECT * FROM plans WHERE id = ?').get(existing.id));
});

// Settings (WhatsApp phone number)
app.patch('/api/admin/settings', requireOwner, (req, res) => {
  if (req.body?.whatsapp_number !== undefined) {
    const cleaned = String(req.body.whatsapp_number).replace(/\D/g, '');
    if (cleaned.length < 8) {
      return res.status(400).json({ error: 'Enter a valid phone number with country code (e.g. 917207819299).' });
    }
    setSetting(db, 'whatsapp_number', cleaned);
  }
  broadcast('snapshot.refresh', { source: 'settings-updated' });
  res.json({ ok: true, whatsappNumber: getSetting(db, 'whatsapp_number') });
});

// Serve built static frontend from dist/ when running standalone Node server
if (!isVercel && fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('/admin', (_req, res) => res.sendFile(path.join(distDir, 'admin.html')));
  app.get('/pay', (_req, res) => res.sendFile(path.join(distDir, 'pay.html')));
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
    if (!process.env.OWNER_PASSCODE) {
      console.log(`  Owner PC : ${getOwnerPasscode()} (default local dev passcode; set OWNER_PASSCODE in .env to override)`);
    }
  });
}

export default app;
