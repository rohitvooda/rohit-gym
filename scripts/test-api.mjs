import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

const PORT = 3099;
const BASE = `http://127.0.0.1:${PORT}`;
const DB_PATH = path.resolve('.review', 'test-api.db');

async function waitUp() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return r.json();
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Server did not start');
}

async function run() {
  await fs.mkdir(path.dirname(DB_PATH), { recursive: true });
  await fs.rm(DB_PATH, { force: true }).catch(() => {});

  const srv = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, PORT: String(PORT), DATABASE_PATH: DB_PATH, OWNER_PASSCODE: 'testpass' },
    stdio: 'ignore',
  });

  try {
    const health = await waitUp();
    assert.equal(health.ok, true);
    assert.equal(health.database.connected, true);
    console.log('✓ Health OK:', JSON.stringify(health));

    // Unauthenticated admin access blocked
    const unauth = await fetch(`${BASE}/api/admin/snapshot`);
    assert.equal(unauth.status, 401);
    console.log('✓ Auth gate OK (401 without session)');

    // Owner login
    const loginRes = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'testpass' }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = await loginRes.json();
    const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
    console.log('✓ Owner login OK');

    // Trial intake (public)
    const trialRes = await fetch(`${BASE}/api/trials`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Arjun Test', phone: '919876500001', program_id: 'powerlifting' }),
    });
    assert.equal(trialRes.status, 201);
    const trial = await trialRes.json();
    console.log('✓ Public trial intake OK:', trial.id);

    // Add member (owner)
    const memRes = await fetch(`${BASE}/api/admin/members`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Kiran Test',
        phone: '919876500002',
        program_id: 'beginner-strength',
        status: 'trial',
        payment_status: 'pending',
      }),
    });
    assert.equal(memRes.status, 201);
    const member = await memRes.json();
    console.log('✓ Member created OK:', member.id);

    // Create Stripe/local checkout session
    const payRes = await fetch(`${BASE}/api/payments/create-checkout-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ member_id: member.id, plan_id: 'beginner-strength', amount_inr: 2500 }),
    });
    assert.equal(payRes.status, 201);
    const pay = await payRes.json();
    console.log('✓ Checkout session OK:', pay.mode, pay.paymentId);

    // Confirm local payment (since test env has no live STRIPE_SECRET_KEY)
    const confRes = await fetch(`${BASE}/api/payments/local-confirm/${pay.paymentId}`, { method: 'POST' });
    assert.equal(confRes.status, 200);

    // Verify member upgraded to active & paid automatically
    const snap = await (await fetch(`${BASE}/api/admin/snapshot`, { headers: authHeaders })).json();
    assert.equal(snap.stats.totalMembers, 1);
    assert.equal(snap.stats.activeMembers, 1);
    assert.equal(snap.stats.paidRevenueInr, 2500);
    assert.equal(snap.stats.openTrials, 1);
    console.log('✓ Snapshot after payment OK:', JSON.stringify(snap.stats));

    // Delete member
    const delRes = await fetch(`${BASE}/api/admin/members/${member.id}`, { method: 'DELETE', headers: authHeaders });
    assert.equal(delRes.status, 200);
    console.log('✓ Member delete OK');
  } finally {
    srv.kill();
    await new Promise((r) => setTimeout(r, 250));
    await fs.rm(DB_PATH, { force: true }).catch(() => {});
    await fs.rm(`${DB_PATH}-wal`, { force: true }).catch(() => {});
    await fs.rm(`${DB_PATH}-shm`, { force: true }).catch(() => {});
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
