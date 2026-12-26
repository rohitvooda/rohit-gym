import './styles/admin.css';

const state = {
  plans: [],
  members: [],
  trials: [],
  payments: [],
  stats: {},
  system: {},
  whatsappNumber: '',
  search: '',
  eventSource: null,
  pollTimer: null,
};

const loginView = document.getElementById('login-view');
const dashboardView = document.getElementById('dashboard-view');
const loginForm = document.getElementById('login-form');
const loginError = document.getElementById('login-error');
const sseIndicator = document.getElementById('sse-indicator');
const sseLabel = document.getElementById('sse-label');

function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatInr(n) {
  return Number(n || 0).toLocaleString('en-IN');
}

function planName(id) {
  return state.plans.find((p) => p.id === id)?.name || id || '—';
}

function badgeClass(status) {
  if (['active', 'paid', 'converted', 'completed'].includes(status)) return 'badge badge--ok';
  if (['trial', 'pending', 'new', 'contacted', 'paused'].includes(status)) return 'badge badge--warn';
  return 'badge badge--bad';
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function checkAuth() {
  try {
    const res = await api('/api/auth/status');
    if (res.authenticated) {
      showDashboard();
    } else {
      loginView.hidden = false;
      dashboardView.hidden = true;
    }
  } catch {
    loginView.hidden = false;
    dashboardView.hidden = true;
  }
}

async function showDashboard() {
  loginView.hidden = true;
  dashboardView.hidden = false;
  connectRealtime();
  await loadSnapshot();
}

function startPollingFallback() {
  if (state.pollTimer) return;
  sseIndicator.classList.add('is-live');
  sseLabel.textContent = 'Live (sync)';
  state.pollTimer = setInterval(() => {
    if (!document.hidden && !dashboardView.hidden) loadSnapshot();
  }, 4000);
}

function stopPollingFallback() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function connectRealtime() {
  if (state.eventSource) {
    state.eventSource.close();
  }
  const es = new EventSource('/api/events', { withCredentials: true });
  state.eventSource = es;

  es.addEventListener('connected', () => {
    stopPollingFallback();
    sseIndicator.classList.add('is-live');
    sseLabel.textContent = 'Live';
  });

  es.addEventListener('trial.created', () => loadSnapshot());
  es.addEventListener('payment.updated', () => loadSnapshot());
  es.addEventListener('snapshot.refresh', () => loadSnapshot());

  es.onerror = () => {
    // On serverless hosts (e.g. Vercel), fall back cleanly to 4s live polling
    startPollingFallback();
  };
}

async function loadSnapshot() {
  try {
    const data = await api('/api/admin/snapshot');
    Object.assign(state, {
      plans: data.plans || [],
      members: data.members || [],
      trials: data.trials || [],
      payments: data.payments || [],
      stats: data.stats || {},
      system: data.system || {},
      whatsappNumber: data.whatsappNumber || '',
    });
    renderAll();
  } catch (err) {
    if (String(err.message).includes('sign-in')) {
      loginView.hidden = false;
      dashboardView.hidden = true;
    }
  }
}

function renderAll() {
  // System strip
  document.getElementById('sys-db').textContent = state.system.databaseEphemeral
    ? 'SQLite /tmp (add cloud DB for permanent storage)'
    : `${state.system.databaseEngine || 'SQLite'} · ${state.system.databaseFile || ''}`;
  document.getElementById('sys-stripe').textContent = state.system.stripeConfigured
    ? `Connected (${state.system.stripeMode?.toUpperCase()})`
    : 'Local ledger (add STRIPE_SECRET_KEY in .env)';
  document.getElementById('sys-rt').textContent = `SSE · ${state.system.realtimeClients ?? 0} client(s)`;
  document.getElementById('sys-wa').textContent = state.whatsappNumber || '—';

  const stripeNote = document.getElementById('stripe-mode-note');
  if (stripeNote) {
    stripeNote.textContent = state.system.stripeConfigured
      ? `Live Stripe SDK connected (${state.system.stripeMode} mode). Links open hosted Stripe Checkout.`
      : 'Running in local test-ledger mode until STRIPE_SECRET_KEY is added in .env. Links still save to SQLite and open a test confirmation page.';
  }

  // KPIs
  document.getElementById('kpi-members').textContent = String(state.stats.totalMembers ?? 0);
  document.getElementById('kpi-active').textContent = String(state.stats.activeMembers ?? 0);
  document.getElementById('kpi-trials').textContent = String(state.stats.openTrials ?? 0);
  document.getElementById('kpi-revenue').textContent = formatInr(state.stats.paidRevenueInr ?? 0);

  // Dropdowns
  const planOptions = state.plans
    .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}${p.price_inr > 0 ? ` — ₹${formatInr(p.price_inr)}` : ''}</option>`)
    .join('');
  document.getElementById('member-program-select').innerHTML = planOptions;
  document.getElementById('stripe-plan-select').innerHTML = planOptions;

  const memberOptions =
    `<option value="">— Walk-in / custom —</option>` +
    state.members.map((m) => `<option value="${esc(m.id)}">${esc(m.name)} (${esc(m.phone)})</option>`).join('');
  document.getElementById('stripe-member-select').innerHTML = memberOptions;
  document.getElementById('manual-member-select').innerHTML = memberOptions;

  const waInput = document.getElementById('wa-setting-input');
  if (waInput && document.activeElement !== waInput) {
    waInput.value = state.whatsappNumber;
  }

  renderMembers();
  renderTrials();
  renderPayments();
  renderPlans();
}

function renderMembers() {
  const tbody = document.getElementById('members-tbody');
  const q = state.search.trim().toLowerCase();
  const rows = state.members.filter(
    (m) => !q || m.name.toLowerCase().includes(q) || m.phone.toLowerCase().includes(q)
  );
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">${q ? 'No matching members.' : 'No members yet. Add your first member on the left.'}</td></tr>`;
    return;
  }

  tbody.innerHTML = rows
    .map(
      (m) => `
      <tr>
        <td><strong>${esc(m.name)}</strong>${m.notes ? `<div style="color:#8A8F98;font-size:11px;">${esc(m.notes)}</div>` : ''}</td>
        <td><a href="https://wa.me/${esc(String(m.phone).replace(/\D/g, ''))}" target="_blank" rel="noopener">${esc(m.phone)}</a></td>
        <td>${esc(planName(m.program_id))}</td>
        <td><span class="${badgeClass(m.status)}">${esc(m.status)}</span></td>
        <td><span class="${badgeClass(m.payment_status)}">${esc(m.payment_status)}</span></td>
        <td class="actions-cell">
          <button type="button" class="adm-btn-sm" data-edit-member="${esc(m.id)}">Edit</button>
          <button type="button" class="adm-btn-sm adm-btn-sm--danger" data-del-member="${esc(m.id)}">Remove</button>
        </td>
      </tr>`
    )
    .join('');

  tbody.querySelectorAll('[data-edit-member]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = state.members.find((x) => x.id === btn.dataset.editMember);
      if (!m) return;
      const form = document.getElementById('member-form');
      form.elements.id.value = m.id;
      form.elements.name.value = m.name;
      form.elements.phone.value = m.phone;
      form.elements.email.value = m.email || '';
      form.elements.program_id.value = m.program_id || 'beginner-strength';
      form.elements.status.value = m.status;
      form.elements.payment_status.value = m.payment_status;
      form.elements.join_date.value = m.join_date || '';
      form.elements.notes.value = m.notes || '';
      document.getElementById('member-form-title').textContent = 'Edit member';
      document.getElementById('member-save-btn').textContent = 'Save changes';
      document.getElementById('member-cancel-btn').hidden = false;
    });
  });

  tbody.querySelectorAll('[data-del-member]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Remove this member from the database?')) return;
      await api(`/api/admin/members/${btn.dataset.delMember}`, { method: 'DELETE' });
      loadSnapshot();
    });
  });
}

function renderTrials() {
  const tbody = document.getElementById('trials-tbody');
  if (!state.trials.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">No trial requests yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = state.trials
    .map(
      (t) => `
      <tr>
        <td><strong>${esc(t.name)}</strong></td>
        <td><a href="https://wa.me/${esc(String(t.phone).replace(/\D/g, ''))}" target="_blank" rel="noopener">${esc(t.phone)}</a></td>
        <td>${esc(planName(t.program_id))}</td>
        <td>${esc(t.preferred_slot)}</td>
        <td><span class="${badgeClass(t.status)}">${esc(t.status)}</span></td>
        <td class="actions-cell">
          ${t.status !== 'converted' ? `<button type="button" class="adm-btn-sm" data-convert-trial="${esc(t.id)}">Add to members</button>` : ''}
          <button type="button" class="adm-btn-sm adm-btn-sm--danger" data-del-trial="${esc(t.id)}">Delete</button>
        </td>
      </tr>`
    )
    .join('');

  tbody.querySelectorAll('[data-convert-trial]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/admin/trials/${btn.dataset.convertTrial}`, {
        method: 'PATCH',
        body: JSON.stringify({ convertToMember: true }),
      });
      loadSnapshot();
    });
  });
  tbody.querySelectorAll('[data-del-trial]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/admin/trials/${btn.dataset.delTrial}`, { method: 'DELETE' });
      loadSnapshot();
    });
  });
}

function renderPayments() {
  const tbody = document.getElementById('payments-tbody');
  if (!state.payments.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-cell">No payments recorded yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = state.payments
    .map(
      (p) => `
      <tr>
        <td>${esc(String(p.created_at).slice(0, 10))}</td>
        <td><strong>${esc(p.member_name)}</strong></td>
        <td>${esc(p.plan_name || '—')}</td>
        <td>₹${formatInr(p.amount_inr)}</td>
        <td style="text-transform:uppercase;">${esc(p.method)}</td>
        <td><span class="${badgeClass(p.status)}">${esc(p.status)}</span></td>
        <td class="actions-cell">
          ${p.status === 'pending' ? `<button type="button" class="adm-btn-sm" data-mark-paid="${esc(p.id)}">Mark paid</button>` : ''}
        </td>
      </tr>`
    )
    .join('');

  tbody.querySelectorAll('[data-mark-paid]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/admin/payments/${btn.dataset.markPaid}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'paid' }),
      });
      loadSnapshot();
    });
  });
}

function renderPlans() {
  const container = document.getElementById('plans-list');
  container.innerHTML = state.plans
    .map(
      (p) => `
      <form class="plan-row" data-plan-id="${esc(p.id)}">
        <div>
          <div class="plan-meta-name">${esc(p.name)}</div>
          <div class="plan-meta-desc">${esc(p.description)}</div>
        </div>
        <label class="field">
          <span>Price (INR)</span>
          <input type="number" name="price_inr" min="0" step="1" value="${esc(p.price_inr)}" />
        </label>
        <label class="field">
          <span>Days</span>
          <input type="number" name="duration_days" min="1" step="1" value="${esc(p.duration_days)}" />
        </label>
        <button type="submit" class="adm-btn-ghost">Save</button>
      </form>`
    )
    .join('');

  container.querySelectorAll('.plan-row').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      await api(`/api/admin/plans/${form.dataset.planId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          price_inr: Number(fd.get('price_inr') || 0),
          duration_days: Number(fd.get('duration_days') || 30),
        }),
      });
      loadSnapshot();
    });
  });
}

// Tabs
document.querySelectorAll('.adm-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.adm-tab').forEach((t) => t.classList.remove('is-active'));
    document.querySelectorAll('.tab-panel').forEach((p) => (p.hidden = true));
    tab.classList.add('is-active');
    document.getElementById(`tab-${tab.dataset.tab}`).hidden = false;
  });
});

// Login / Logout
loginForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  loginError.textContent = '';
  try {
    await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ passcode: document.getElementById('passcode-input').value }),
    });
    showDashboard();
  } catch (err) {
    loginError.textContent = err.message;
  }
});

document.getElementById('logout-btn')?.addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' });
  state.eventSource?.close();
  stopPollingFallback();
  loginView.hidden = false;
  dashboardView.hidden = true;
});

// Member Add / Edit
const memberForm = document.getElementById('member-form');
const memberCancelBtn = document.getElementById('member-cancel-btn');
const memberFeedback = document.getElementById('member-feedback');

function resetMemberForm() {
  memberForm.reset();
  memberForm.elements.id.value = '';
  document.getElementById('member-form-title').textContent = 'Add member';
  document.getElementById('member-save-btn').textContent = 'Add member';
  memberCancelBtn.hidden = true;
}
memberCancelBtn?.addEventListener('click', resetMemberForm);

memberForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  memberFeedback.classList.remove('is-error');
  const fd = new FormData(memberForm);
  const id = String(fd.get('id') || '').trim();
  const payload = Object.fromEntries(fd.entries());
  try {
    if (id) {
      await api(`/api/admin/members/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
      memberFeedback.textContent = 'Member updated.';
    } else {
      await api('/api/admin/members', { method: 'POST', body: JSON.stringify(payload) });
      memberFeedback.textContent = 'Member added to database.';
    }
    resetMemberForm();
    loadSnapshot();
  } catch (err) {
    memberFeedback.classList.add('is-error');
    memberFeedback.textContent = err.message;
  }
});

document.getElementById('member-search')?.addEventListener('input', (e) => {
  state.search = e.target.value;
  renderMembers();
});

// Auto-fill Stripe amount when plan changes
document.getElementById('stripe-plan-select')?.addEventListener('change', (e) => {
  const plan = state.plans.find((p) => p.id === e.target.value);
  const input = document.querySelector('#stripe-link-form input[name="amount_inr"]');
  if (plan && plan.price_inr > 0 && input) input.value = String(plan.price_inr);
});

// Create Stripe Checkout Link
document.getElementById('stripe-link-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const out = document.getElementById('stripe-link-result');
  out.hidden = false;
  out.textContent = 'Creating checkout session...';
  const fd = new FormData(e.target);
  try {
    const res = await api('/api/payments/create-checkout-session', {
      method: 'POST',
      body: JSON.stringify({
        member_id: fd.get('member_id'),
        member_name: fd.get('member_name'),
        plan_id: fd.get('plan_id'),
        amount_inr: Number(fd.get('amount_inr') || 0),
      }),
    });
    out.innerHTML = `
      <div><strong>${res.mode === 'stripe' ? 'Stripe Checkout ready' : 'Local test checkout link created'}</strong></div>
      <a href="${esc(res.url)}" target="_blank" rel="noopener">${esc(res.url)}</a>
    `;
    loadSnapshot();
  } catch (err) {
    out.textContent = err.message;
  }
});

// Manual UPI / Cash payment
document.getElementById('manual-pay-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fb = document.getElementById('manual-pay-feedback');
  fb.classList.remove('is-error');
  const fd = new FormData(e.target);
  try {
    await api('/api/admin/payments/manual', {
      method: 'POST',
      body: JSON.stringify({
        member_id: fd.get('member_id'),
        member_name: fd.get('member_name'),
        amount_inr: Number(fd.get('amount_inr') || 0),
        method: fd.get('method'),
        notes: fd.get('notes'),
        status: 'paid',
      }),
    });
    fb.textContent = 'Payment logged as paid.';
    e.target.reset();
    loadSnapshot();
  } catch (err) {
    fb.classList.add('is-error');
    fb.textContent = err.message;
  }
});

// Settings
document.getElementById('settings-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fb = document.getElementById('settings-feedback');
  fb.classList.remove('is-error');
  try {
    await api('/api/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify({ whatsapp_number: document.getElementById('wa-setting-input').value }),
    });
    fb.textContent = 'WhatsApp number updated live on site.';
    loadSnapshot();
  } catch (err) {
    fb.classList.add('is-error');
    fb.textContent = err.message;
  }
});

checkAuth();
