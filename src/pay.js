import './styles/admin.css';
import QRCode from 'qrcode';
import { getWhatsAppUrl } from './config.js';

const params = new URLSearchParams(window.location.search);
const paymentId = params.get('payment_id');
const sessionId = params.get('session_id');
const statusCard = document.getElementById('pay-status-card');
const createCard = document.getElementById('pay-create-card');

let publicCfg = {};
let statusPollTimer = null;
let autoRedirectDone = false;

function formatInr(n) {
  return Number(n || 0).toLocaleString('en-IN');
}

function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function getSelectedPlanAndAmount() {
  const sel = document.getElementById('shared-plan-select');
  const amt = document.getElementById('shared-amount-input');
  return {
    planId: sel?.value || 'beginner-strength',
    amountInr: Number(amt?.value || 0),
  };
}

async function updateUpiQr() {
  const canvas = document.getElementById('upi-qr-canvas');
  const img = document.getElementById('upi-qr-img');
  const upiText = document.getElementById('upi-id-text');
  const copyBtn = document.getElementById('copy-upi-btn');
  const appBtn = document.getElementById('open-upi-app-btn');
  const hint = document.getElementById('upi-setup-hint');

  const { amountInr } = getSelectedPlanAndAmount();
  const upiId = (publicCfg.upiId || '').trim();
  const payee = (publicCfg.upiPayeeName || publicCfg.gymName || 'Rohit Gym').trim();
  const qrImage = (publicCfg.upiQrImage || '').trim();

  if (qrImage) {
    canvas.hidden = true;
    img.hidden = false;
    img.src = qrImage;
    hint.hidden = true;
  } else if (upiId) {
    img.hidden = true;
    canvas.hidden = false;
    hint.hidden = true;
    const upiUri = `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(payee)}&am=${Math.max(1, Math.round(amountInr || 0))}&cu=INR&tn=${encodeURIComponent(`${payee} Membership`)}`;
    try {
      await QRCode.toCanvas(canvas, upiUri, {
        width: 210,
        margin: 2,
        color: { dark: '#0B0B0C', light: '#F2F0EB' },
      });
    } catch {
      canvas.hidden = true;
    }
    appBtn.hidden = false;
    appBtn.href = upiUri;
  } else {
    canvas.hidden = true;
    img.hidden = true;
    appBtn.hidden = true;
    copyBtn.hidden = true;
    upiText.textContent = 'Set UPI ID in Owner Settings';
    hint.hidden = false;
    return;
  }

  if (upiId) {
    upiText.textContent = upiId;
    copyBtn.hidden = false;
    copyBtn.onclick = async () => {
      await navigator.clipboard?.writeText(upiId).catch(() => {});
      copyBtn.textContent = 'Copied';
      setTimeout(() => (copyBtn.textContent = 'Copy'), 1600);
    };
    const upiUri = `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(payee)}&am=${Math.max(1, Math.round(amountInr || 0))}&cu=INR&tn=${encodeURIComponent(`${payee} Membership`)}`;
    appBtn.hidden = false;
    appBtn.href = upiUri;
  } else {
    upiText.textContent = 'Scan QR above';
    copyBtn.hidden = true;
    appBtn.hidden = true;
  }
}

// Tabs: UPI vs Card (Stripe)
document.querySelectorAll('[data-pay-tab]').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('[data-pay-tab]').forEach((t) => t.classList.remove('is-active'));
    tab.classList.add('is-active');
    const isUpi = tab.dataset.payTab === 'upi';
    document.getElementById('panel-upi').hidden = !isUpi;
    document.getElementById('panel-stripe').hidden = isUpi;
  });
});

async function init() {
  if (paymentId) {
    createCard.hidden = true;
    statusCard.hidden = false;
    await loadPaymentStatus();
    return;
  }

  try {
    const res = await fetch('/api/public/config');
    publicCfg = await res.json();
    if (publicCfg.gymName) {
      document.getElementById('pay-gym-name').textContent = publicCfg.gymName.toUpperCase();
      document.title = `Payments — ${publicCfg.gymName}`;
    }
    document.getElementById('pay-mode-banner').textContent = publicCfg.stripeConfigured
      ? 'Secure Stripe Checkout connected.'
      : 'Local test mode: add STRIPE_SECRET_KEY in .env to process real Stripe cards.';

    const sel = document.getElementById('shared-plan-select');
    const amt = document.getElementById('shared-amount-input');
    sel.innerHTML = (publicCfg.plans || [])
      .map((p) => `<option value="${esc(p.id)}" data-price="${esc(p.price_inr)}">${esc(p.name)}${p.price_inr > 0 ? ` — ₹${formatInr(p.price_inr)}` : ''}</option>`)
      .join('');
    const firstPrice = publicCfg.plans?.[0]?.price_inr;
    if (firstPrice > 0 && amt) amt.value = String(firstPrice);

    sel.addEventListener('change', () => {
      const opt = sel.selectedOptions[0];
      const p = Number(opt?.dataset.price || 0);
      if (p > 0 && amt) amt.value = String(p);
      updateUpiQr();
    });
    amt.addEventListener('input', () => updateUpiQr());

    await updateUpiQr();
  } catch {
    document.getElementById('pay-mode-banner').textContent = 'Start the backend server (npm start) to use checkout.';
  }
}

async function loadPaymentStatus() {
  const body = document.getElementById('pay-status-body');
  const heading = document.getElementById('pay-status-heading');
  const btn = document.getElementById('local-confirm-btn');
  const note = document.getElementById('pay-status-note');
  const waBox = document.getElementById('wa-group-unlock');
  const waBtn = document.getElementById('wa-group-join-btn');
  const countdownEl = document.getElementById('wa-countdown-text');

  try {
    const qs = sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : '';
    const res = await fetch(`/api/payments/lookup/${encodeURIComponent(paymentId)}${qs}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Payment not found');
    const p = data.payment;

    if (data.gymName) {
      document.getElementById('pay-gym-name').textContent = data.gymName.toUpperCase();
    }

    heading.textContent = p.status === 'paid' ? 'Payment verified' : p.method === 'upi' ? 'Verifying UPI payment...' : 'Checkout pending';
    body.innerHTML = `
      <div class="pay-kv"><span>Reference</span><span>${esc(p.id)}</span></div>
      <div class="pay-kv"><span>Member</span><span>${esc(p.member_name)}</span></div>
      <div class="pay-kv"><span>Program</span><span>${esc(p.plan_name)}</span></div>
      <div class="pay-kv"><span>Amount</span><span>₹${formatInr(p.amount_inr)}</span></div>
      <div class="pay-kv"><span>Method</span><span style="text-transform:uppercase;">${esc(p.method)}</span></div>
      ${p.notes ? `<div class="pay-kv"><span>Details</span><span>${esc(p.notes)}</span></div>` : ''}
      <div class="pay-kv"><span>Status</span><span style="text-transform:uppercase;">${esc(p.status)}</span></div>
    `;

    if (p.status === 'paid') {
      if (statusPollTimer) {
        clearInterval(statusPollTimer);
        statusPollTimer = null;
      }
      btn.hidden = true;
      waBox.hidden = false;

      const targetUrl = data.whatsappGroupUrl || getWhatsAppUrl(
        `Hi ${data.gymName || 'Rohit Gym'}, I completed my payment (${p.id}) for ${p.plan_name}. Please add me to the gym WhatsApp group!`,
        data.whatsappNumber
      );
      waBtn.href = targetUrl;
      waBtn.textContent = data.whatsappGroupUrl
        ? `Join ${data.gymName || 'Rohit Gym'} WhatsApp Group`
        : 'Request WhatsApp Group Invite';
      note.textContent = `Confirmed in the ${data.gymName || 'Rohit Gym'} database.`;

      // Auto-redirect seamlessly to the WhatsApp group invite once verified (3s countdown)
      if (data.whatsappGroupUrl && !autoRedirectDone) {
        autoRedirectDone = true;
        let secs = 3;
        countdownEl.textContent = `Payment verified! Opening the WhatsApp group invite in ${secs}s... (or tap below now)`;
        const tick = setInterval(() => {
          secs -= 1;
          if (secs <= 0) {
            clearInterval(tick);
            countdownEl.textContent = 'Opening WhatsApp group... If it did not open, tap the button below.';
            window.location.href = targetUrl;
          } else {
            countdownEl.textContent = `Payment verified! Opening the WhatsApp group invite in ${secs}s... (or tap below now)`;
          }
        }, 1000);
      }
    } else if (p.method === 'upi') {
      waBox.hidden = true;
      btn.hidden = true;
      note.textContent = 'Your UTR has been sent live to the Owner Console. Keep this page open — the instant Rohit approves it, you will be sent straight into the WhatsApp group automatically.';
      if (!statusPollTimer) {
        statusPollTimer = setInterval(() => loadPaymentStatus(), 3000);
      }
    } else if (!data.stripeConfigured) {
      waBox.hidden = true;
      btn.hidden = false;
      note.textContent = 'No live STRIPE_SECRET_KEY configured. Click below to simulate payment confirmation and auto-open the WhatsApp group invite.';
      btn.onclick = async () => {
        btn.disabled = true;
        await fetch(`/api/payments/local-confirm/${encodeURIComponent(paymentId)}`, { method: 'POST' });
        btn.hidden = true;
        await loadPaymentStatus();
      };
    }
  } catch (err) {
    heading.textContent = 'Lookup failed';
    body.textContent = err.message;
  }
}

// Submit UPI UTR payment
document.getElementById('upi-submit-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fb = document.getElementById('upi-feedback');
  fb.classList.remove('is-error');
  fb.textContent = 'Submitting your UPI payment...';
  const fd = new FormData(e.target);
  const { planId, amountInr } = getSelectedPlanAndAmount();
  try {
    const res = await fetch('/api/payments/submit-upi', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        member_name: fd.get('member_name'),
        phone: fd.get('phone'),
        utr: fd.get('utr'),
        plan_id: planId,
        amount_inr: amountInr,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not submit UPI payment.');
    window.location.href = data.url;
  } catch (err) {
    fb.classList.add('is-error');
    fb.textContent = err.message;
  }
});

// Submit Stripe Card Checkout
document.getElementById('self-pay-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fb = document.getElementById('self-pay-feedback');
  fb.classList.remove('is-error');
  fb.textContent = 'Starting checkout...';
  const fd = new FormData(e.target);
  const { planId, amountInr } = getSelectedPlanAndAmount();
  try {
    const res = await fetch('/api/payments/create-checkout-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        member_name: fd.get('member_name'),
        plan_id: planId,
        amount_inr: amountInr,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Checkout error');
    window.location.href = data.url;
  } catch (err) {
    fb.classList.add('is-error');
    fb.textContent = err.message;
  }
});

init();
