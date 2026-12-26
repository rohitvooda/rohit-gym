import './styles/admin.css';

const state = {
  plans: [],
  members: [],
  trials: [],
  payments: [],
  transformations: [],
  activity: [],
  users: [],
  salaries: [],
  currentUser: null,
  stats: {},
  settings: {},
  system: {},
  whatsappNumber: '',
  search: '',
  trialFilter: 'all',
  eventSource: null,
  pollTimer: null,
  knownTrialIds: new Set(),
  firstLoadDone: false,
  trfBeforeData: '',
  trfAfterData: '',
};

const loginView = document.getElementById('login-view');
const dashboardView = document.getElementById('dashboard-view');
const loginForm = document.getElementById('login-form');
const loginError = document.getElementById('login-error');
const sseIndicator = document.getElementById('sse-indicator');
const sseLabel = document.getElementById('sse-label');
const liveToast = document.getElementById('live-toast');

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

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || '') + (parts[1]?.[0] || parts[0]?.[1] || '')).toUpperCase() || 'RG';
}

function planName(id) {
  return state.plans.find((p) => p.id === id)?.name || id || '—';
}

function badgeClass(status) {
  if (['active', 'paid', 'converted', 'completed'].includes(status)) return 'badge badge--ok';
  if (['trial', 'pending', 'new', 'contacted', 'paused'].includes(status)) return 'badge badge--warn';
  return 'badge badge--bad';
}

function formatTimeShort(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16);
  return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function buildGroupInviteWhatsApp(phone, name) {
  const digits = String(phone || '').replace(/\D/g, '');
  const groupUrl = state.settings.whatsappGroupUrl || '';
  const gymName = state.settings.gymName || 'Rohit Gym';
  const msg = groupUrl
    ? `Hi ${name || ''}, welcome to ${gymName}! Your membership is active. Join our official WhatsApp group here: ${groupUrl}`
    : `Hi ${name || ''}, welcome to ${gymName}! Your membership is confirmed.`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(msg)}`;
}

let toastTimer = null;
function showToast(text) {
  if (!liveToast) return;
  liveToast.textContent = text;
  liveToast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (liveToast.hidden = true), 5200);
}

function playAlertChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(620, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.14);
    g.gain.setValueAtTime(0.08, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
  } catch {
    // autoplay may block audio until user clicks once
  }
}

/**
 * Compresses any uploaded image client-side into a crisp JPEG data URL
 * so photos save fast to SQLite & work everywhere with zero external S3 keys.
 */
function compressImageFile(file, maxSize = 280, quality = 0.82, squareCrop = false) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file'));
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let sx = 0, sy = 0, sw = img.width, sh = img.height;
        let dw = img.width, dh = img.height;

        if (squareCrop) {
          const minSide = Math.min(img.width, img.height);
          sx = (img.width - minSide) / 2;
          sy = (img.height - minSide) / 2;
          sw = minSide;
          sh = minSide;
          dw = maxSize;
          dh = maxSize;
        } else {
          const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
          dw = Math.round(img.width * scale);
          dh = Math.round(img.height * scale);
        }

        canvas.width = dw;
        canvas.height = dh;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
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
    if (res.authenticated && res.user?.role === 'owner') showDashboard();
    else if (res.authenticated && res.user?.role === 'staff') {
      window.location.href = '/staff.html';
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
  }, 3500);
}

function stopPollingFallback() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function connectRealtime() {
  if (state.eventSource) state.eventSource.close();
  const es = new EventSource('/api/events', { withCredentials: true });
  state.eventSource = es;

  es.addEventListener('connected', () => {
    stopPollingFallback();
    sseIndicator.classList.add('is-live');
    sseLabel.textContent = 'Live';
  });

  es.addEventListener('trial.created', (evt) => {
    try {
      const msg = JSON.parse(evt.data);
      const t = msg.payload;
      showToast(`New free trial: ${t.name} (${t.phone})`);
      playAlertChime();
    } catch {}
    loadSnapshot();
  });

  es.addEventListener('payment.updated', (evt) => {
    try {
      const msg = JSON.parse(evt.data);
      showToast(`Payment received: ${msg.payload.memberName} (₹${formatInr(msg.payload.amount)})`);
      playAlertChime();
    } catch {}
    loadSnapshot();
  });

  es.addEventListener('snapshot.refresh', () => loadSnapshot());

  es.onerror = () => {
    startPollingFallback();
  };
}

async function loadSnapshot() {
  try {
    const data = await api('/api/admin/snapshot');
    const incomingTrials = data.trials || [];

    // Detect brand new trials even under polling fallback
    if (state.firstLoadDone) {
      for (const t of incomingTrials) {
        if (!state.knownTrialIds.has(t.id) && t.status === 'new') {
          showToast(`New free trial: ${t.name} (${t.phone})`);
          playAlertChime();
        }
      }
    }
    state.knownTrialIds = new Set(incomingTrials.map((t) => t.id));
    state.firstLoadDone = true;

    Object.assign(state, {
      plans: data.plans || [],
      members: data.members || [],
      trials: incomingTrials,
      payments: data.payments || [],
      transformations: data.transformations || [],
      activity: data.activity || [],
      users: data.users || [],
      salaries: data.salaries || [],
      currentUser: data.currentUser || null,
      stats: data.stats || {},
      settings: data.settings || {},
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
  document.getElementById('adm-brand-name').textContent = (state.settings.gymName || 'Rohit Gym').toUpperCase();

  // System strip
  const ephWarn = document.getElementById('ephemeral-warning');
  if (ephWarn) ephWarn.hidden = !state.system.databaseEphemeral;

  document.getElementById('sys-db').textContent = state.system.databaseEphemeral
    ? 'SQLite /tmp (ephemeral on Vercel)'
    : `${state.system.databaseEngine || 'SQLite'} · Connected`;
  document.getElementById('sys-stripe').textContent = state.system.stripeConfigured
    ? `Connected (${state.system.stripeMode?.toUpperCase()})`
    : 'Local ledger (add Stripe key)';
  document.getElementById('sys-sheets').textContent = state.settings.sheetsWebhookUrl
    ? state.settings.sheetsLastStatus || 'Configured'
    : 'CSV ready (add webhook for auto-sync)';
  document.getElementById('sys-group').textContent = state.settings.whatsappGroupUrl
    ? 'Invite link active'
    : 'Add group link in Settings';

  const stripeNote = document.getElementById('stripe-mode-note');
  if (stripeNote) {
    stripeNote.textContent = state.system.stripeConfigured
      ? `Live Stripe SDK connected (${state.system.stripeMode}). Paid members automatically unlock the WhatsApp group invite.`
      : 'Local test-ledger mode until STRIPE_SECRET_KEY is added in .env. Confirming a payment still tests real-time DB sync and WhatsApp group unlock.';
  }

  // KPIs
  document.getElementById('kpi-members').textContent = String(state.stats.totalMembers ?? 0);
  document.getElementById('kpi-active').textContent = String(state.stats.activeMembers ?? 0);
  document.getElementById('kpi-trials').textContent = String(state.stats.newTrials ?? 0);
  document.getElementById('kpi-revenue').textContent = formatInr(state.stats.paidRevenueInr ?? 0);

  // Trials badge
  const badge = document.getElementById('trials-badge');
  const newCount = Number(state.stats.newTrials || 0);
  if (badge) {
    badge.hidden = newCount <= 0;
    badge.textContent = String(newCount);
  }

  // Live Activity Feed
  const actEl = document.getElementById('activity-list');
  if (actEl) {
    if (!state.activity.length) {
      actEl.innerHTML = `<span class="adm-muted" style="margin:0;">No activity yet. Live trials, members, and payments appear here immediately.</span>`;
    } else {
      actEl.innerHTML = state.activity
        .slice(0, 4)
        .map((a) => `<span class="activity-pill"><strong>${esc(a.type)}</strong> ${esc(a.message)}</span>`)
        .join('');
    }
  }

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

  // Populate settings inputs only if user isn't actively typing inside them
  const bindVal = (id, val) => {
    const el = document.getElementById(id);
    if (el && document.activeElement !== el) el.value = val || '';
  };
  bindVal('set-gym-name', state.settings.gymName);
  bindVal('set-owner-name', state.settings.ownerName);
  bindVal('set-city', state.settings.city);
  bindVal('set-timings', state.settings.timings);
  bindVal('wa-setting-input', state.settings.whatsappNumber);
  bindVal('set-group-url', state.settings.whatsappGroupUrl);
  bindVal('set-upi-id', state.settings.upiId);
  bindVal('set-upi-name', state.settings.upiPayeeName);
  bindVal('set-sheets-url', state.settings.sheetsWebhookUrl);
  setAdminUpiQrPreview(state.settings.upiQrImage || '');

  renderMembers();
  renderTrials();
  renderPayments();
  renderTeamAndSalaries();
  renderTransformations();
  renderPlans();
}

function avatarHtml(member, cls = 'avatar') {
  if (member.photo_url) {
    return `<div class="${cls}"><img src="${esc(member.photo_url)}" alt="${esc(member.name)}" /></div>`;
  }
  return `<div class="${cls}">${esc(initials(member.name))}</div>`;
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
        <td>
          <div class="member-cell">
            ${avatarHtml(m)}
            <div>
              <strong>${esc(m.name)}</strong>
              ${m.notes ? `<div class="cell-sub">${esc(m.notes)}</div>` : ''}
              ${m.created_by_name ? `<div class="cell-sub">Added by ${esc(m.created_by_name)}</div>` : ''}
            </div>
          </div>
        </td>
        <td><a href="https://wa.me/${esc(String(m.phone).replace(/\D/g, ''))}" target="_blank" rel="noopener">${esc(m.phone)}</a></td>
        <td>${esc(planName(m.program_id))}</td>
        <td><span class="${badgeClass(m.status)}">${esc(m.status)}</span></td>
        <td><span class="${badgeClass(m.payment_status)}">${esc(m.payment_status)}</span></td>
        <td class="actions-cell">
          <button type="button" class="adm-btn-sm" data-view-member="${esc(m.id)}">Profile</button>
          <button type="button" class="adm-btn-sm" data-edit-member="${esc(m.id)}">Edit</button>
          <button type="button" class="adm-btn-sm adm-btn-sm--danger" data-del-member="${esc(m.id)}">Remove</button>
        </td>
      </tr>`
    )
    .join('');

  tbody.querySelectorAll('[data-view-member]').forEach((btn) => {
    btn.addEventListener('click', () => openMemberProfile(btn.dataset.viewMember));
  });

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
      setMemberPhotoPreview(m.photo_url || '', m.name);
      document.getElementById('member-form-title').textContent = 'Edit member';
      document.getElementById('member-save-btn').textContent = 'Save changes';
      document.getElementById('member-cancel-btn').hidden = false;
      window.scrollTo({ top: 0, behavior: 'smooth' });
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

function openMemberProfile(id) {
  const m = state.members.find((x) => x.id === id);
  if (!m) return;
  const drawer = document.getElementById('member-detail-drawer');
  const av = document.getElementById('md-avatar');
  av.innerHTML = m.photo_url ? `<img src="${esc(m.photo_url)}" alt="${esc(m.name)}" />` : esc(initials(m.name));
  document.getElementById('md-name').textContent = m.name;
  document.getElementById('md-phone').textContent = `${m.phone}${m.email ? ` · ${m.email}` : ''}`;
  document.getElementById('md-badges').innerHTML = `
    <span class="${badgeClass(m.status)}">${esc(m.status)}</span>
    <span class="${badgeClass(m.payment_status)}">${esc(m.payment_status)}</span>
  `;
  document.getElementById('md-info').innerHTML = `
    <div class="pay-kv"><span>Program</span><span>${esc(planName(m.program_id))}</span></div>
    <div class="pay-kv"><span>Join date</span><span>${esc(m.join_date || '—')}</span></div>
    <div class="pay-kv"><span>Group invite</span><span>${m.whatsapp_group_invited_at ? formatTimeShort(m.whatsapp_group_invited_at) : 'Not sent yet'}</span></div>
    <div class="pay-kv"><span>Notes</span><span>${esc(m.notes || '—')}</span></div>
  `;

  const inviteUrl = buildGroupInviteWhatsApp(m.phone, m.name);
  document.getElementById('md-actions').innerHTML = `
    <a class="btn-forge" href="${esc(inviteUrl)}" target="_blank" rel="noopener" id="md-wa-invite-btn">
      ${state.settings.whatsappGroupUrl ? 'Send WhatsApp Group Invite' : 'Message on WhatsApp'}
    </a>
  `;
  document.getElementById('md-wa-invite-btn')?.addEventListener('click', () => {
    api(`/api/admin/members/${m.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ mark_group_invited: true }),
    }).then(() => loadSnapshot());
  });

  const memberPays = state.payments.filter((p) => p.member_id === m.id);
  document.getElementById('md-payments').innerHTML = memberPays.length
    ? memberPays
        .map(
          (p) => `
        <div class="pay-kv">
          <span>${esc(String(p.created_at).slice(0, 10))} · ${esc(p.method.toUpperCase())}</span>
          <span>₹${formatInr(p.amount_inr)} <span class="${badgeClass(p.status)}">${esc(p.status)}</span></span>
        </div>`
        )
        .join('')
    : '<p class="adm-muted" style="margin:0;">No payments linked to this member yet.</p>';

  drawer.hidden = false;
}

document.querySelectorAll('[data-close-md]').forEach((el) => {
  el.addEventListener('click', () => {
    document.getElementById('member-detail-drawer').hidden = true;
  });
});

function renderTrials() {
  const tbody = document.getElementById('trials-tbody');
  const filtered = state.trials.filter((t) => state.trialFilter === 'all' || t.status === state.trialFilter);
  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-cell">No trial requests matching filter.</td></tr>`;
    return;
  }
  tbody.innerHTML = filtered
    .map(
      (t) => `
      <tr>
        <td style="white-space:nowrap;color:#8A8F98;font-size:12px;">${esc(formatTimeShort(t.created_at))}</td>
        <td><strong>${esc(t.name)}</strong></td>
        <td><a href="https://wa.me/${esc(String(t.phone).replace(/\D/g, ''))}?text=${encodeURIComponent(`Hi ${t.name}, this is ${state.settings.gymName || 'Rohit Gym'}. Confirming your free trial for ${t.preferred_slot}.`)}" target="_blank" rel="noopener">${esc(t.phone)}</a></td>
        <td>${esc(planName(t.program_id))}</td>
        <td>${esc(t.preferred_slot)}</td>
        <td>
          <select class="status-select" data-trial-status="${esc(t.id)}">
            ${['new', 'contacted', 'completed', 'converted']
              .map((s) => `<option value="${s}" ${t.status === s ? 'selected' : ''}>${s}</option>`)
              .join('')}
          </select>
        </td>
        <td class="actions-cell">
          ${t.status !== 'converted' ? `<button type="button" class="adm-btn-sm" data-convert-trial="${esc(t.id)}">Add member</button>` : ''}
          <button type="button" class="adm-btn-sm adm-btn-sm--danger" data-del-trial="${esc(t.id)}">Delete</button>
        </td>
      </tr>`
    )
    .join('');

  tbody.querySelectorAll('[data-trial-status]').forEach((sel) => {
    sel.addEventListener('change', async () => {
      await api(`/api/admin/trials/${sel.dataset.trialStatus}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: sel.value }),
      });
      loadSnapshot();
    });
  });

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
    .map((p) => {
      const mem = state.members.find((m) => m.id === p.member_id);
      const waLink = mem ? buildGroupInviteWhatsApp(mem.phone, mem.name) : '';
      return `
      <tr>
        <td>${esc(String(p.created_at).slice(0, 10))}</td>
        <td><strong>${esc(p.member_name)}</strong>${p.notes ? `<div class="cell-sub">${esc(p.notes)}</div>` : ''}</td>
        <td>${esc(p.plan_name || '—')}</td>
        <td>₹${formatInr(p.amount_inr)}</td>
        <td style="text-transform:uppercase;">${esc(p.method)}</td>
        <td><span class="${badgeClass(p.status)}">${esc(p.status)}</span></td>
        <td class="actions-cell">
          ${p.status === 'pending' ? `<button type="button" class="adm-btn-sm" data-mark-paid="${esc(p.id)}">Approve &amp; unlock group</button>` : ''}
          ${p.status === 'paid' && waLink ? `<a class="adm-btn-sm" href="${esc(waLink)}" target="_blank" rel="noopener">Invite</a>` : ''}
        </td>
      </tr>`;
    })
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

function renderTeamAndSalaries() {
  const countsEl = document.getElementById('team-counts');
  if (countsEl) {
    countsEl.textContent = `${state.stats.totalOwners || 0} owner(s) · ${state.stats.totalStaff || 0} active staff`;
  }

  const sel = document.getElementById('salary-user-select');
  if (sel) {
    const prev = sel.value;
    sel.innerHTML = state.users
      .map((u) => `<option value="${esc(u.id)}" data-sal="${esc(u.salary_inr)}">${esc(u.full_name)} (@${esc(u.username)} · ${esc(u.role)})</option>`)
      .join('');
    if (prev && state.users.some((u) => u.id === prev)) sel.value = prev;
  }

  const mInp = document.getElementById('salary-month-input');
  if (mInp && !mInp.value) mInp.value = new Date().toISOString().slice(0, 7);

  const uTbody = document.getElementById('users-tbody');
  if (uTbody) {
    uTbody.innerHTML = state.users.length
      ? state.users
          .map(
            (u) => `
          <tr>
            <td><strong>${esc(u.full_name)}</strong><div class="cell-sub">@${esc(u.username)}${u.phone ? ` · ${esc(u.phone)}` : ''}</div></td>
            <td><span class="badge ${u.role === 'owner' ? 'badge--warn' : 'badge--ok'}">${esc(u.role)}</span></td>
            <td>₹${formatInr(u.salary_inr)}</td>
            <td><span class="badge ${Number(u.active) ? 'badge--ok' : 'badge--bad'}">${Number(u.active) ? 'active' : 'disabled'}</span></td>
            <td class="actions-cell">
              <button type="button" class="adm-btn-sm" data-copy-login="${esc(u.username)}" data-copy-role="${esc(u.role)}">Copy link</button>
              <button type="button" class="adm-btn-sm" data-edit-sal="${esc(u.id)}" data-cur-sal="${esc(u.salary_inr)}">Salary</button>
              <button type="button" class="adm-btn-sm" data-reset-pwd="${esc(u.id)}">Reset pwd</button>
              <button type="button" class="adm-btn-sm" data-toggle-user="${esc(u.id)}" data-act="${Number(u.active) ? '0' : '1'}">${Number(u.active) ? 'Disable' : 'Enable'}</button>
              ${state.currentUser?.uid !== u.id ? `<button type="button" class="adm-btn-sm adm-btn-sm--danger" data-del-user="${esc(u.id)}">Remove</button>` : ''}
            </td>
          </tr>`
          )
          .join('')
      : '<tr><td colspan="5" class="empty-cell">No accounts yet.</td></tr>';

    uTbody.querySelectorAll('[data-copy-login]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const path = btn.dataset.copyRole === 'owner' ? '/admin.html' : '/staff.html';
        const txt = `Rohit Gym ${btn.dataset.copyRole === 'owner' ? 'Owner' : 'Staff'} Portal: ${window.location.origin}${path}\nLogin ID: ${btn.dataset.copyLogin}`;
        await navigator.clipboard?.writeText(txt).catch(() => {});
        showToast(`Copied ${path} & Login ID "${btn.dataset.copyLogin}"`);
      });
    });
    uTbody.querySelectorAll('[data-edit-sal]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const val = prompt('Set monthly salary (INR):', btn.dataset.curSal || '0');
        if (val === null) return;
        await api(`/api/admin/users/${btn.dataset.editSal}`, {
          method: 'PATCH',
          body: JSON.stringify({ salary_inr: Number(val) }),
        }).catch((err) => showToast(err.message));
        loadSnapshot();
      });
    });
    uTbody.querySelectorAll('[data-reset-pwd]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const np = prompt('Enter new password (min 6 characters):');
        if (!np) return;
        try {
          await api(`/api/admin/users/${btn.dataset.resetPwd}`, {
            method: 'PATCH',
            body: JSON.stringify({ password: np }),
          });
          showToast('Password updated.');
        } catch (err) {
          showToast(err.message);
        }
      });
    });
    uTbody.querySelectorAll('[data-toggle-user]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api(`/api/admin/users/${btn.dataset.toggleUser}`, {
            method: 'PATCH',
            body: JSON.stringify({ active: btn.dataset.act === '1' }),
          });
          loadSnapshot();
        } catch (err) {
          showToast(err.message);
        }
      });
    });
    uTbody.querySelectorAll('[data-del-user]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Remove this login account?')) return;
        try {
          await api(`/api/admin/users/${btn.dataset.delUser}`, { method: 'DELETE' });
          loadSnapshot();
        } catch (err) {
          showToast(err.message);
        }
      });
    });
  }

  const totalEl = document.getElementById('salary-month-total');
  if (totalEl) totalEl.textContent = `Paid this month: ₹${formatInr(state.stats.monthlySalaryPaidInr || 0)}`;

  const sTbody = document.getElementById('salaries-tbody');
  if (sTbody) {
    sTbody.innerHTML = state.salaries.length
      ? state.salaries
          .map(
            (s) => `
          <tr>
            <td>${esc(s.month)}</td>
            <td><strong>${esc(s.user_name)}</strong>${s.notes ? `<div class="cell-sub">${esc(s.notes)}</div>` : ''}</td>
            <td>₹${formatInr(s.amount_inr)}</td>
            <td style="text-transform:uppercase;">${esc(s.method)}</td>
            <td><span class="${badgeClass(s.status)}">${esc(s.status)}</span></td>
            <td class="actions-cell">
              ${s.status === 'pending' ? `<button type="button" class="adm-btn-sm" data-pay-sal="${esc(s.id)}">Mark paid</button>` : ''}
              <button type="button" class="adm-btn-sm adm-btn-sm--danger" data-del-sal="${esc(s.id)}">Delete</button>
            </td>
          </tr>`
          )
          .join('')
      : '<tr><td colspan="6" class="empty-cell">No salary payments recorded yet.</td></tr>';

    sTbody.querySelectorAll('[data-pay-sal]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api(`/api/admin/salaries/${btn.dataset.paySal}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'paid' }),
        });
        loadSnapshot();
      });
    });
    sTbody.querySelectorAll('[data-del-sal]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api(`/api/admin/salaries/${btn.dataset.delSal}`, { method: 'DELETE' });
        loadSnapshot();
      });
    });
  }
}

function renderTransformations() {
  const container = document.getElementById('admin-trf-list');
  if (!state.transformations.length) {
    container.innerHTML = `<div class="empty-cell">No transformations uploaded yet. Add real Before &amp; After photos on the left.</div>`;
    return;
  }
  container.innerHTML = state.transformations
    .map(
      (t) => `
      <div class="admin-trf-card">
        <div class="trf-photos">
          <figure class="trf-photo"><img src="${esc(t.before_photo)}" alt="Before" /><figcaption>Before</figcaption></figure>
          <figure class="trf-photo"><img src="${esc(t.after_photo)}" alt="After" /><figcaption>After</figcaption></figure>
        </div>
        <div style="padding:12px;">
          <strong>${esc(t.title)}</strong>
          <div class="cell-sub">${esc(t.member_label)} · ${esc(planName(t.program_id))} ${t.duration_text ? `· ${esc(t.duration_text)}` : ''}</div>
          <div class="btn-row" style="margin-top:10px;">
            <button type="button" class="adm-btn-sm" data-toggle-trf="${esc(t.id)}" data-pub="${t.published ? '0' : '1'}">${t.published ? 'Hide' : 'Publish'}</button>
            <button type="button" class="adm-btn-sm adm-btn-sm--danger" data-del-trf="${esc(t.id)}">Delete</button>
          </div>
        </div>
      </div>`
    )
    .join('');

  container.querySelectorAll('[data-toggle-trf]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/admin/transformations/${btn.dataset.toggleTrf}`, {
        method: 'PATCH',
        body: JSON.stringify({ published: btn.dataset.pub === '1' }),
      });
      loadSnapshot();
    });
  });

  container.querySelectorAll('[data-del-trf]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Delete this transformation?')) return;
      await api(`/api/admin/transformations/${btn.dataset.delTrf}`, { method: 'DELETE' });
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
      showToast('Plan price updated live.');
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
      body: JSON.stringify({
        username: document.getElementById('username-input')?.value || '',
        passcode: document.getElementById('passcode-input').value,
        portal: 'owner',
      }),
    });
    showDashboard();
  } catch (err) {
    loginError.textContent = err.message;
  }
});

// Create Owner / Staff Account
document.getElementById('user-create-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fb = document.getElementById('user-feedback');
  fb.classList.remove('is-error');
  const fd = new FormData(e.target);
  try {
    const u = await api('/api/admin/users', {
      method: 'POST',
      body: JSON.stringify({
        full_name: fd.get('full_name'),
        username: fd.get('username'),
        role: fd.get('role'),
        phone: fd.get('phone'),
        salary_inr: Number(fd.get('salary_inr') || 0),
        password: fd.get('password'),
      }),
    });
    fb.textContent = `Created ${u.role} login ID "${u.username}" — sign in at ${window.location.origin}${u.role === 'owner' ? '/admin.html' : '/staff.html'}`;
    showToast(`Login ID "${u.username}" ready on ${u.role === 'owner' ? '/admin.html' : '/staff.html'}`);
    e.target.reset();
    loadSnapshot();
  } catch (err) {
    fb.classList.add('is-error');
    fb.textContent = err.message;
  }
});

// Auto-fill salary amount when selecting team member
document.getElementById('salary-user-select')?.addEventListener('change', (e) => {
  const sal = Number(e.target.selectedOptions[0]?.dataset.sal || 0);
  const inp = document.getElementById('salary-amount-input');
  if (sal > 0 && inp) inp.value = String(sal);
});

// Record Salary Payout
document.getElementById('salary-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fb = document.getElementById('salary-feedback');
  fb.classList.remove('is-error');
  const fd = new FormData(e.target);
  try {
    await api('/api/admin/salaries', {
      method: 'POST',
      body: JSON.stringify({
        user_id: fd.get('user_id'),
        month: fd.get('month'),
        amount_inr: Number(fd.get('amount_inr') || 0),
        method: fd.get('method'),
        status: fd.get('status'),
        notes: fd.get('notes'),
      }),
    });
    fb.textContent = 'Salary recorded in payroll ledger.';
    showToast('Salary entry saved.');
    e.target.elements.notes.value = '';
    loadSnapshot();
  } catch (err) {
    fb.classList.add('is-error');
    fb.textContent = err.message;
  }
});

document.getElementById('logout-btn')?.addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' });
  state.eventSource?.close();
  stopPollingFallback();
  loginView.hidden = false;
  dashboardView.hidden = true;
});

// Member photo picker
const photoInput = document.getElementById('member-photo-file');
const photoHidden = document.getElementById('member-photo-data');
const photoPreview = document.getElementById('member-photo-preview');
const photoClear = document.getElementById('member-photo-clear');

function setMemberPhotoPreview(dataUrl, name = 'RG') {
  photoHidden.value = dataUrl || '';
  if (dataUrl) {
    photoPreview.innerHTML = `<img src="${esc(dataUrl)}" alt="Preview" />`;
    photoClear.hidden = false;
  } else {
    photoPreview.textContent = initials(name);
    photoClear.hidden = true;
  }
}

photoInput?.addEventListener('change', async () => {
  const file = photoInput.files?.[0];
  if (!file) return;
  try {
    const dataUrl = await compressImageFile(file, 260, 0.82, true);
    setMemberPhotoPreview(dataUrl);
  } catch {
    showToast('Could not read that image file.');
  }
});

photoClear?.addEventListener('click', () => {
  photoInput.value = '';
  setMemberPhotoPreview('');
});

// Member Add / Edit
const memberForm = document.getElementById('member-form');
const memberCancelBtn = document.getElementById('member-cancel-btn');
const memberFeedback = document.getElementById('member-feedback');

function resetMemberForm() {
  memberForm.reset();
  memberForm.elements.id.value = '';
  setMemberPhotoPreview('');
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

document.getElementById('trial-filter')?.addEventListener('change', (e) => {
  state.trialFilter = e.target.value;
  renderTrials();
});

// Transformations upload
document.getElementById('trf-before-file')?.addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  state.trfBeforeData = await compressImageFile(f, 720, 0.82, false);
  document.getElementById('trf-before-prev').src = state.trfBeforeData;
  document.getElementById('trf-upload-preview').hidden = false;
});

document.getElementById('trf-after-file')?.addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  state.trfAfterData = await compressImageFile(f, 720, 0.82, false);
  document.getElementById('trf-after-prev').src = state.trfAfterData;
  document.getElementById('trf-upload-preview').hidden = false;
});

document.getElementById('trf-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fb = document.getElementById('trf-feedback');
  fb.classList.remove('is-error');
  const fd = new FormData(e.target);
  try {
    await api('/api/admin/transformations', {
      method: 'POST',
      body: JSON.stringify({
        title: fd.get('title'),
        member_label: fd.get('member_label'),
        program_id: fd.get('program_id'),
        duration_text: fd.get('duration_text'),
        story: fd.get('story'),
        before_photo: state.trfBeforeData,
        after_photo: state.trfAfterData,
        published: true,
      }),
    });
    fb.textContent = 'Transformation published live!';
    e.target.reset();
    state.trfBeforeData = '';
    state.trfAfterData = '';
    document.getElementById('trf-upload-preview').hidden = true;
    loadSnapshot();
  } catch (err) {
    fb.classList.add('is-error');
    fb.textContent = err.message;
  }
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

// Manual UPI / Cash payment -> shows instant WhatsApp group invite button!
document.getElementById('manual-pay-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fb = document.getElementById('manual-pay-feedback');
  const box = document.getElementById('manual-group-result');
  fb.classList.remove('is-error');
  const fd = new FormData(e.target);
  try {
    const res = await api('/api/admin/payments/manual', {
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
    fb.textContent = 'Payment logged as paid & member activated.';
    const mem = state.members.find((m) => m.id === fd.get('member_id'));
    if (mem && res.whatsappGroupUrl) {
      box.hidden = false;
      box.innerHTML = `
        <strong>Payment confirmed — send group invite:</strong>
        <a href="${esc(buildGroupInviteWhatsApp(mem.phone, mem.name))}" target="_blank" rel="noopener">
          Send WhatsApp Group Invite to ${esc(mem.name)}
        </a>`;
    } else {
      box.hidden = true;
    }
    e.target.reset();
    loadSnapshot();
  } catch (err) {
    fb.classList.add('is-error');
    fb.textContent = err.message;
  }
});

// UPI QR image uploader in Settings
function setAdminUpiQrPreview(dataUrl) {
  const hidden = document.getElementById('set-upi-qr-data');
  const prev = document.getElementById('upi-qr-admin-prev');
  const clr = document.getElementById('set-upi-qr-clear');
  if (!hidden || !prev) return;
  hidden.value = dataUrl || '';
  if (dataUrl) {
    prev.innerHTML = `<img src="${esc(dataUrl)}" alt="UPI QR" />`;
    clr.hidden = false;
  } else {
    prev.textContent = 'QR';
    clr.hidden = true;
  }
}

document.getElementById('set-upi-qr-file')?.addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  const dataUrl = await compressImageFile(f, 520, 0.86, false);
  setAdminUpiQrPreview(dataUrl);
});

document.getElementById('set-upi-qr-clear')?.addEventListener('click', () => {
  document.getElementById('set-upi-qr-file').value = '';
  setAdminUpiQrPreview('');
});

// Save all owner settings
document.getElementById('settings-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fb = document.getElementById('settings-feedback');
  fb.classList.remove('is-error');
  try {
    await api('/api/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify({
        gym_name: document.getElementById('set-gym-name').value,
        owner_name: document.getElementById('set-owner-name').value,
        city: document.getElementById('set-city').value,
        timings: document.getElementById('set-timings').value,
        whatsapp_number: document.getElementById('wa-setting-input').value,
        whatsapp_group_url: document.getElementById('set-group-url').value,
        upi_id: document.getElementById('set-upi-id').value,
        upi_payee_name: document.getElementById('set-upi-name').value,
        upi_qr_image: document.getElementById('set-upi-qr-data').value,
        sheets_webhook_url: document.getElementById('set-sheets-url').value,
        new_passcode: document.getElementById('set-new-passcode').value,
      }),
    });
    document.getElementById('set-new-passcode').value = '';
    fb.textContent = 'All settings saved live.';
    showToast('Gym settings updated live.');
    loadSnapshot();
  } catch (err) {
    fb.classList.add('is-error');
    fb.textContent = err.message;
  }
});

// Live DB Ping & Google Sheets Test
document.getElementById('db-ping-btn')?.addEventListener('click', async () => {
  const el = document.getElementById('db-ping-result');
  el.classList.remove('is-error');
  try {
    const res = await api('/api/admin/db/ping');
    el.textContent = `DB healthy (${res.latencyMs} ms) — ${res.counts.members} members, ${res.counts.trials} trials, ${res.counts.payments} payments, ${res.counts.transformations} transformations.`;
  } catch (err) {
    el.classList.add('is-error');
    el.textContent = err.message;
  }
});

document.getElementById('sheets-test-btn')?.addEventListener('click', async () => {
  const el = document.getElementById('db-ping-result');
  el.classList.remove('is-error');
  el.textContent = 'Sending test row to Google Sheets...';
  try {
    const res = await api('/api/admin/sheets/test', { method: 'POST' });
    el.textContent = `Google Sheets connected: ${res.status}`;
    loadSnapshot();
  } catch (err) {
    el.classList.add('is-error');
    el.textContent = err.message;
  }
});

checkAuth();
