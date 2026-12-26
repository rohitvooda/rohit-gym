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
    } catch {}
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
    console.log('✓ Health OK:', JSON.stringify(health));

    const unauth = await fetch(`${BASE}/api/admin/snapshot`);
    assert.equal(unauth.status, 401);
    console.log('✓ Auth gate OK (401)');

    const loginRes = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'testpass' }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = await loginRes.json();
    const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

    // Settings update incl. WhatsApp group link
    const setRes = await fetch(`${BASE}/api/admin/settings`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({
        whatsapp_group_url: 'https://chat.whatsapp.com/TestInviteCode123',
        city: 'Visakhapatnam',
      }),
    });
    assert.equal(setRes.status, 200);
    console.log('✓ Owner settings & WhatsApp group URL saved');

    // Public trial intake
    const trialRes = await fetch(`${BASE}/api/trials`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Arjun Test', phone: '919876500001', program_id: 'powerlifting' }),
    });
    assert.equal(trialRes.status, 201);
    console.log('✓ Live trial intake OK');

    // Add member WITH profile photo
    const memRes = await fetch(`${BASE}/api/admin/members`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Kiran Photo',
        phone: '919876500002',
        program_id: 'beginner-strength',
        status: 'trial',
        payment_status: 'pending',
        photo_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      }),
    });
    assert.equal(memRes.status, 201);
    const member = await memRes.json();
    assert.ok(member.photo_url.startsWith('data:image/'));
    console.log('✓ Member created with profile photo OK');

    // Transformation CRUD
    const trfRes = await fetch(`${BASE}/api/admin/transformations`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        title: '12 Week Strength Cut',
        member_label: 'Kiran K.',
        program_id: 'fat-loss-weights',
        duration_text: '12 weeks',
        before_photo: 'data:image/jpeg;base64,/9j/4AAQ',
        after_photo: 'data:image/jpeg;base64,/9j/4AAQ',
      }),
    });
    assert.equal(trfRes.status, 201);
    const pubTrf = await (await fetch(`${BASE}/api/public/transformations`)).json();
    assert.equal(pubTrf.transformations.length, 1);
    console.log('✓ Transformations publish & public API OK');

    // Checkout session -> group URL MUST stay hidden while pending
    const payRes = await fetch(`${BASE}/api/payments/create-checkout-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ member_id: member.id, plan_id: 'beginner-strength', amount_inr: 1300 }),
    });
    assert.equal(payRes.status, 201);
    const pay = await payRes.json();
    const pendingLookup = await (await fetch(`${BASE}/api/payments/lookup/${pay.paymentId}`)).json();
    assert.equal(pendingLookup.whatsappGroupUrl, '');

    // Confirm payment -> unlocks WhatsApp group invite!
    await fetch(`${BASE}/api/payments/local-confirm/${pay.paymentId}`, { method: 'POST' });
    const paidLookup = await (await fetch(`${BASE}/api/payments/lookup/${pay.paymentId}`)).json();
    assert.equal(paidLookup.whatsappGroupUrl, 'https://chat.whatsapp.com/TestInviteCode123');
    console.log('✓ Post-payment WhatsApp group invite unlock OK');

    // CSV sheet export & DB ping
    const csvRes = await fetch(`${BASE}/api/admin/export/members.csv`, { headers: authHeaders });
    assert.equal(csvRes.status, 200);
    assert.ok((await csvRes.text()).includes('Kiran Photo'));
    const ping = await (await fetch(`${BASE}/api/admin/db/ping`, { headers: authHeaders })).json();
    assert.equal(ping.ok, true);
    assert.equal(ping.counts.members, 1);
    console.log('✓ CSV sheet export & DB live ping OK:', JSON.stringify(ping.counts));

    // Delete member
    assert.equal((await fetch(`${BASE}/api/admin/members/${member.id}`, { method: 'DELETE', headers: authHeaders })).status, 200);
    console.log('✓ Member delete OK');

    // Public UPI UTR submission -> hidden while pending -> unlocked when owner approves!
    const upiRes = await fetch(`${BASE}/api/payments/submit-upi`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        member_name: 'Suresh UPI',
        phone: '919876599999',
        utr: '436199887766',
        plan_id: 'powerlifting',
        amount_inr: 1300,
      }),
    });
    assert.equal(upiRes.status, 201);
    const upi = await upiRes.json();
    const upiPending = await (await fetch(`${BASE}/api/payments/lookup/${upi.paymentId}`)).json();
    assert.equal(upiPending.whatsappGroupUrl, '');
    await fetch(`${BASE}/api/admin/payments/${upi.paymentId}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ status: 'paid' }),
    });
    const upiPaid = await (await fetch(`${BASE}/api/payments/lookup/${upi.paymentId}`)).json();
    assert.equal(upiPaid.whatsappGroupUrl, 'https://chat.whatsapp.com/TestInviteCode123');
    console.log('✓ UPI submission -> owner approval -> WhatsApp group unlock OK');

    // Multi-owner + Administration Staff RBAC & Salary payroll test
    const staffCreate = await fetch(`${BASE}/api/admin/users`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        full_name: 'Sai Desk',
        username: 'saidesk',
        role: 'staff',
        salary_inr: 15000,
        password: 'staffpassword1',
      }),
    });
    assert.equal(staffCreate.status, 201);
    const staffUser = await staffCreate.json();

    const salRes = await fetch(`${BASE}/api/admin/salaries`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        user_id: staffUser.id,
        month: '2026-12',
        amount_inr: 15000,
        method: 'upi',
        status: 'paid',
      }),
    });
    assert.equal(salRes.status, 201);

    // Sign in as staff (also verify forgiving "@SaiDesk" + space + phone login!)
    const staffLogin = await (await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: '@Sai Desk', password: 'staffpassword1', portal: 'staff' }),
    })).json();
    assert.ok(staffLogin.token, 'Normalized @Sai Desk login must succeed');
    const staffHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${staffLogin.token}` };

    // Staff CAN view own snapshot & own salary, CANNOT access owner snapshot or create users (403!)
    const staffSnap = await (await fetch(`${BASE}/api/staff/snapshot`, { headers: staffHeaders })).json();
    assert.equal(staffSnap.mySalaries.length, 1);
    assert.equal((await fetch(`${BASE}/api/admin/snapshot`, { headers: staffHeaders })).status, 403);
    assert.equal((await fetch(`${BASE}/api/admin/users`, { method: 'POST', headers: staffHeaders, body: '{}' })).status, 403);

    // Staff CAN add a client and it records created_by_name!
    const scRes = await fetch(`${BASE}/api/admin/members`, {
      method: 'POST',
      headers: staffHeaders,
      body: JSON.stringify({ name: 'Staff Added Client', phone: '919800001111', program_id: 'beginner-strength' }),
    });
    assert.equal(scRes.status, 201);
    const sc = await scRes.json();
    assert.equal(sc.created_by_name, 'Sai Desk');
    // Staff CANNOT delete member (403!)
    assert.equal((await fetch(`${BASE}/api/admin/members/${sc.id}`, { method: 'DELETE', headers: staffHeaders })).status, 403);
    console.log('✓ Multi-role RBAC (Owner vs Staff portal) & Salary payroll OK');

    // Create second owner account
    const coRes = await fetch(`${BASE}/api/admin/users`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        full_name: 'Co Owner',
        username: 'coowner',
        role: 'owner',
        password: 'coownerpassword1',
      }),
    });
    assert.equal(coRes.status, 201);
    const coLogin = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'coowner', password: 'coownerpassword1', portal: 'owner' }),
    });
    assert.equal(coLogin.status, 200);
    console.log('✓ Multi-owner login OK');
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
