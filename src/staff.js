import './styles/admin.css';

const state = {
  plans: [],
  members: [],
  trials: [],
  payments: [],
  mySalaries: [],
  me: null,
  settings: {},
  system: {},
  stats: {},
  search: '',
  token: sessionStorage.getItem('hg_staff_token') || '',
  eventSource: null,
  pollTimer: null,
  knownTrialIds: new Set(),
  firstLoadDone: false,
};

const loginView = document.getElementById('staff-login-view');
const dashView = document.getElementById('staff-dashboard');
const loginErr = document.getElementById('staff-login-error');
const liveToast = document.getElementById('live-toast');

function esc(s) {
  return String(s ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}
function inr(n) {
  return Number(n || 0).toLocaleString('en-IN');
}
function initials(name) {
  const p = String(name || '').trim().split(/\s+/).filter(Boolean);
  return ((p[0]?.[0] || '') + (p[1]?.[0] || p[0]?.[1] || '')).toUpperCase() || 'CL';
}
function planName(id) {
  return state.plans.find((p) => p.id === id)?.name || id || '—';
}
function badgeCls(st) {
  if (['active', 'paid', 'converted', 'completed'].includes(st)) return 'badge badge--ok';
  if (['trial', 'pending', 'new', 'contacted', 'paused'].includes(st)) return 'badge badge--warn';
  return 'badge badge--bad';
}
function showToast(msg) {
  liveToast.textContent = msg;
  liveToast.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => (liveToast.hidden = true), 4800);
}
function compressImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Read error'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image'));
      img.onload = () => {
        const min = Math.min(img.width, img.height);
        const sx = (img.width - min) / 2;
        const sy = (img.height - min) / 2;
        const c = document.createElement('canvas');
        c.width = 260;
        c.height = 260;
        c.getContext('2d').drawImage(img, sx, sy, min, min, 0, 0, 260, 260);
        resolve(c.toDataURL('image/jpeg', 0.82));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

async function api(url, opts = {}) {
  const authHeader = state.token ? { Authorization: `Bearer ${state.token}` } : {};
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...authHeader, ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function checkAuth() {
  try {
    const res = await api('/api/auth/status');
    if (res.authenticated) showDash();
    else {
      loginView.hidden = false;
      dashView.hidden = true;
    }
  } catch {
    loginView.hidden = false;
    dashView.hidden = true;
  }
}

async function showDash() {
  loginView.hidden = true;
  dashView.hidden = false;
  connectLive();
  await load();
}

function connectLive() {
  state.eventSource?.close();
  const ind = document.getElementById('stf-live');
  const lbl = document.getElementById('stf-live-label');
  const es = new EventSource('/api/events', { withCredentials: true });
  state.eventSource = es;
  es.addEventListener('connected', () => {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
    ind.classList.add('is-live');
    lbl.textContent = 'Live';
  });
  es.addEventListener('trial.created', (e) => {
    try {
      const t = JSON.parse(e.data).payload;
      showToast(`New trial: ${t.name} (${t.phone})`);
    } catch {}
    load();
  });
  es.addEventListener('snapshot.refresh', () => load());
  es.onerror = () => {
    ind.classList.add('is-live');
    lbl.textContent = 'Live (sync)';
    if (!state.pollTimer) {
      state.pollTimer = setInterval(() => {
        if (!document.hidden && !dashView.hidden) load();
      }, 3500);
    }
  };
}

async function load() {
  try {
    const data = await api('/api/staff/snapshot');
    const incoming = data.trials || [];
    if (state.firstLoadDone) {
      for (const t of incoming) {
        if (!state.knownTrialIds.has(t.id) && t.status === 'new') {
          showToast(`New trial: ${t.name} (${t.phone})`);
        }
      }
    }
    state.knownTrialIds = new Set(incoming.map((t) => t.id));
    state.firstLoadDone = true;
    Object.assign(state, data);
    render();
  } catch (err) {
    if (String(err.message).includes('Sign-in')) {
      loginView.hidden = false;
      dashView.hidden = true;
    }
  }
}

function render() {
  document.getElementById('stf-brand').textContent = (state.settings.gymName || 'Rohit Gym').toUpperCase();
  document.getElementById('stf-user-label').textContent = state.me
    ? `${state.me.full_name} (@${state.me.username} · ${state.me.role.toUpperCase()})`
    : 'STAFF PORTAL';
  document.getElementById('stf-eph-warn').hidden = !state.system.databaseEphemeral;

  document.getElementById('stf-kpi-members').textContent = String(state.stats.totalMembers || 0);
  document.getElementById('stf-kpi-active').textContent = String(state.stats.activeMembers || 0);
  document.getElementById('stf-kpi-trials').textContent = String(state.stats.newTrials || 0);
  document.getElementById('stf-kpi-salary').textContent = inr(state.me?.salary_inr || 0);

  const tb = document.getElementById('stf-trials-badge');
  tb.hidden = !(state.stats.newTrials > 0);
  tb.textContent = String(state.stats.newTrials || 0);

  document.getElementById('stf-program-sel').innerHTML = state.plans
    .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
    .join('');

  document.getElementById('stf-pay-member').innerHTML =
    `<option value="">— Walk-in —</option>` +
    state.members.map((m) => `<option value="${esc(m.id)}">${esc(m.name)} (${esc(m.phone)})</option>`).join('');

  // Members
  const q = state.search.toLowerCase();
  const mRows = state.members.filter((m) => !q || m.name.toLowerCase().includes(q) || m.phone.toLowerCase().includes(q));
  const mt = document.getElementById('stf-members-tbody');
  mt.innerHTML = mRows.length
    ? mRows
        .map((m) => {
          const groupUrl = state.settings.whatsappGroupUrl || '';
          const msg = groupUrl
            ? `Hi ${m.name}, welcome to ${state.settings.gymName || 'Rohit Gym'}! Join our WhatsApp group: ${groupUrl}`
            : `Hi ${m.name}, welcome to ${state.settings.gymName || 'Rohit Gym'}!`;
          const wa = `https://wa.me/${String(m.phone).replace(/\D/g, '')}?text=${encodeURIComponent(msg)}`;
          return `
        <tr>
          <td><div class="member-cell"><div class="avatar">${m.photo_url ? `<img src="${esc(m.photo_url)}" alt="${esc(m.name)}" />` : esc(initials(m.name))}</div><div><strong>${esc(m.name)}</strong>${m.notes ? `<div class="cell-sub">${esc(m.notes)}</div>` : ''}</div></div></td>
          <td>${esc(m.phone)}</td>
          <td>${esc(planName(m.program_id))}</td>
          <td><span class="${badgeCls(m.status)}">${esc(m.status)}</span></td>
          <td><span class="${badgeCls(m.payment_status)}">${esc(m.payment_status)}</span></td>
          <td class="actions-cell">
            <button type="button" class="adm-btn-sm" data-s-edit="${esc(m.id)}">Edit</button>
            <a class="adm-btn-sm" href="${esc(wa)}" target="_blank" rel="noopener">Invite</a>
          </td>
        </tr>`;
        })
        .join('')
    : '<tr><td colspan="6" class="empty-cell">No clients yet.</td></tr>';

  mt.querySelectorAll('[data-s-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = state.members.find((x) => x.id === btn.dataset.sEdit);
      if (!m) return;
      const f = document.getElementById('stf-member-form');
      f.elements.id.value = m.id;
      f.elements.name.value = m.name;
      f.elements.phone.value = m.phone;
      f.elements.program_id.value = m.program_id;
      f.elements.status.value = m.status;
      f.elements.payment_status.value = m.payment_status;
      f.elements.join_date.value = m.join_date || '';
      f.elements.notes.value = m.notes || '';
      setPhotoPrev(m.photo_url || '', m.name);
      document.getElementById('stf-form-title').textContent = 'Edit client';
      document.getElementById('stf-save-btn').textContent = 'Save changes';
      document.getElementById('stf-cancel-btn').hidden = false;
    });
  });

  // Trials
  const tt = document.getElementById('stf-trials-tbody');
  tt.innerHTML = state.trials.length
    ? state.trials
        .map(
          (t) => `
      <tr>
        <td style="font-size:12px;color:#8A8F98;white-space:nowrap;">${esc(new Date(t.created_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }))}</td>
        <td><strong>${esc(t.name)}</strong></td>
        <td><a href="https://wa.me/${esc(String(t.phone).replace(/\D/g, ''))}" target="_blank" rel="noopener">${esc(t.phone)}</a></td>
        <td>${esc(planName(t.program_id))}</td>
        <td>${esc(t.preferred_slot)}</td>
        <td><select class="status-select" data-st-sel="${esc(t.id)}">${['new', 'contacted', 'completed', 'converted'].map((s) => `<option value="${s}" ${t.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></td>
        <td>${t.status !== 'converted' ? `<button type="button" class="adm-btn-sm" data-st-conv="${esc(t.id)}">Add client</button>` : '—'}</td>
      </tr>`
        )
        .join('')
    : '<tr><td colspan="7" class="empty-cell">No trial requests yet.</td></tr>';

  tt.querySelectorAll('[data-st-sel]').forEach((s) => {
    s.addEventListener('change', async () => {
      await api(`/api/admin/trials/${s.dataset.stSel}`, { method: 'PATCH', body: JSON.stringify({ status: s.value }) });
      load();
    });
  });
  tt.querySelectorAll('[data-st-conv]').forEach((b) => {
    b.addEventListener('click', async () => {
      await api(`/api/admin/trials/${b.dataset.stConv}`, { method: 'PATCH', body: JSON.stringify({ convertToMember: true }) });
      showToast('Converted trial to client!');
      load();
    });
  });

  // Payments
  const pt = document.getElementById('stf-payments-tbody');
  pt.innerHTML = state.payments.length
    ? state.payments
        .map(
          (p) => `
      <tr>
        <td>${esc(String(p.created_at).slice(0, 10))}</td>
        <td><strong>${esc(p.member_name)}</strong>${p.notes ? `<div class="cell-sub">${esc(p.notes)}</div>` : ''}</td>
        <td>₹${inr(p.amount_inr)}</td>
        <td style="text-transform:uppercase;">${esc(p.method)}</td>
        <td><span class="${badgeCls(p.status)}">${esc(p.status)}</span></td>
        <td>${p.status === 'pending' ? `<button type="button" class="adm-btn-sm" data-sp-ok="${esc(p.id)}">Approve</button>` : '—'}</td>
      </tr>`
        )
        .join('')
    : '<tr><td colspan="6" class="empty-cell">No payments yet.</td></tr>';

  pt.querySelectorAll('[data-sp-ok]').forEach((b) => {
    b.addEventListener('click', async () => {
      await api(`/api/admin/payments/${b.dataset.spOk}`, { method: 'PATCH', body: JSON.stringify({ status: 'paid' }) });
      showToast('Payment approved & group unlocked!');
      load();
    });
  });

  // My Profile & Salary
  document.getElementById('stf-me-details').innerHTML = state.me
    ? `
      <div class="pay-kv"><span>Full name</span><span>${esc(state.me.full_name)}</span></div>
      <div class="pay-kv"><span>Login ID</span><span>@${esc(state.me.username)}</span></div>
      <div class="pay-kv"><span>Role</span><span style="text-transform:uppercase;">${esc(state.me.role)}</span></div>
      <div class="pay-kv"><span>Phone</span><span>${esc(state.me.phone || '—')}</span></div>
      <div class="pay-kv"><span>Monthly salary</span><span>₹${inr(state.me.salary_inr)}</span></div>
    `
    : '—';

  document.getElementById('stf-salaries-tbody').innerHTML = state.mySalaries.length
    ? state.mySalaries
        .map(
          (s) => `
      <tr>
        <td>${esc(s.month)}</td>
        <td>₹${inr(s.amount_inr)}</td>
        <td style="text-transform:uppercase;">${esc(s.method)}</td>
        <td><span class="${badgeCls(s.status)}">${esc(s.status)}</span></td>
        <td>${esc(s.notes || '—')}</td>
      </tr>`
        )
        .join('')
    : '<tr><td colspan="5" class="empty-cell">No salary payouts recorded yet.</td></tr>';
}

// Photo picker
function setPhotoPrev(url, name = 'CL') {
  document.getElementById('stf-photo-data').value = url || '';
  const prev = document.getElementById('stf-photo-prev');
  const clr = document.getElementById('stf-photo-clear');
  if (url) {
    prev.innerHTML = `<img src="${esc(url)}" alt="Preview" />`;
    clr.hidden = false;
  } else {
    prev.textContent = initials(name);
    clr.hidden = true;
  }
}
document.getElementById('stf-photo-file')?.addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  if (f) setPhotoPrev(await compressImage(f));
});
document.getElementById('stf-photo-clear')?.addEventListener('click', () => {
  document.getElementById('stf-photo-file').value = '';
  setPhotoPrev('');
});

// Tabs
document.querySelectorAll('[data-stab]').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('[data-stab]').forEach((t) => t.classList.remove('is-active'));
    document.querySelectorAll('.stab-panel').forEach((p) => (p.hidden = true));
    tab.classList.add('is-active');
    document.getElementById(`stab-${tab.dataset.stab}`).hidden = false;
  });
});

// Login / Logout
document.getElementById('staff-login-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  loginErr.textContent = '';
  try {
    const res = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        username: document.getElementById('staff-username').value,
        password: document.getElementById('staff-password').value,
        portal: 'staff',
      }),
    });
    if (res.token) {
      state.token = res.token;
      sessionStorage.setItem('hg_staff_token', res.token);
    }
    showDash();
  } catch (err) {
    loginErr.textContent = err.message;
  }
});

document.getElementById('staff-logout-btn')?.addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' });
  state.token = '';
  sessionStorage.removeItem('hg_staff_token');
  state.eventSource?.close();
  clearInterval(state.pollTimer);
  loginView.hidden = false;
  dashView.hidden = true;
});

// Add / edit client
const mf = document.getElementById('stf-member-form');
function resetMf() {
  mf.reset();
  mf.elements.id.value = '';
  setPhotoPrev('');
  document.getElementById('stf-form-title').textContent = 'Add client';
  document.getElementById('stf-save-btn').textContent = 'Add client';
  document.getElementById('stf-cancel-btn').hidden = true;
}
document.getElementById('stf-cancel-btn')?.addEventListener('click', resetMf);

mf?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fb = document.getElementById('stf-member-fb');
  fb.classList.remove('is-error');
  const fd = new FormData(mf);
  const id = String(fd.get('id') || '').trim();
  const body = JSON.stringify(Object.fromEntries(fd.entries()));
  try {
    if (id) await api(`/api/admin/members/${id}`, { method: 'PATCH', body });
    else await api('/api/admin/members', { method: 'POST', body });
    fb.textContent = id ? 'Client updated.' : 'Client added!';
    resetMf();
    load();
  } catch (err) {
    fb.classList.add('is-error');
    fb.textContent = err.message;
  }
});

document.getElementById('stf-search')?.addEventListener('input', (e) => {
  state.search = e.target.value;
  render();
});

// Record payment
document.getElementById('stf-pay-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fb = document.getElementById('stf-pay-fb');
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
    fb.textContent = 'Payment recorded & member activated.';
    e.target.reset();
    load();
  } catch (err) {
    fb.classList.add('is-error');
    fb.textContent = err.message;
  }
});

checkAuth();
