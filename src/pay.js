import './styles/admin.css';

const params = new URLSearchParams(window.location.search);
const paymentId = params.get('payment_id');
const sessionId = params.get('session_id');
const statusCard = document.getElementById('pay-status-card');
const createCard = document.getElementById('pay-create-card');

function formatInr(n) {
  return Number(n || 0).toLocaleString('en-IN');
}

function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

async function init() {
  if (paymentId) {
    createCard.hidden = true;
    statusCard.hidden = false;
    await loadPaymentStatus();
    return;
  }

  try {
    const res = await fetch('/api/public/config');
    const cfg = await res.json();
    document.getElementById('pay-mode-banner').textContent = cfg.stripeConfigured
      ? 'Secure Stripe Checkout connected.'
      : 'Local test mode: add STRIPE_SECRET_KEY in .env to process real Stripe cards.';
    const sel = document.getElementById('self-plan-select');
    sel.innerHTML = (cfg.plans || [])
      .map((p) => `<option value="${esc(p.id)}" data-price="${esc(p.price_inr)}">${esc(p.name)}</option>`)
      .join('');
    const amt = document.querySelector('#self-pay-form input[name="amount_inr"]');
    const firstPrice = cfg.plans?.[0]?.price_inr;
    if (firstPrice > 0 && amt) amt.value = String(firstPrice);
    sel.addEventListener('change', () => {
      const opt = sel.selectedOptions[0];
      const p = Number(opt?.dataset.price || 0);
      if (p > 0 && amt) amt.value = String(p);
    });
  } catch {
    document.getElementById('pay-mode-banner').textContent = 'Start the backend server (npm start) to use checkout.';
  }
}

async function loadPaymentStatus() {
  const body = document.getElementById('pay-status-body');
  const heading = document.getElementById('pay-status-heading');
  const btn = document.getElementById('local-confirm-btn');
  const note = document.getElementById('pay-status-note');

  try {
    const qs = sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : '';
    const res = await fetch(`/api/payments/lookup/${encodeURIComponent(paymentId)}${qs}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Payment not found');
    const p = data.payment;

    heading.textContent = p.status === 'paid' ? 'Payment received' : 'Checkout pending';
    body.innerHTML = `
      <div class="pay-kv"><span>Reference</span><span>${esc(p.id)}</span></div>
      <div class="pay-kv"><span>Member</span><span>${esc(p.member_name)}</span></div>
      <div class="pay-kv"><span>Program</span><span>${esc(p.plan_name)}</span></div>
      <div class="pay-kv"><span>Amount</span><span>₹${formatInr(p.amount_inr)}</span></div>
      <div class="pay-kv"><span>Status</span><span style="text-transform:uppercase;">${esc(p.status)}</span></div>
    `;

    if (p.status === 'pending' && !data.stripeConfigured) {
      btn.hidden = false;
      note.textContent = 'No live STRIPE_SECRET_KEY configured. You can simulate confirmation below to verify the real-time Owner Console update.';
      btn.onclick = async () => {
        btn.disabled = true;
        await fetch(`/api/payments/local-confirm/${encodeURIComponent(paymentId)}`, { method: 'POST' });
        btn.hidden = true;
        await loadPaymentStatus();
      };
    } else if (p.status === 'paid') {
      btn.hidden = true;
      note.textContent = 'Confirmed in the Rohit Gym database.';
    }
  } catch (err) {
    heading.textContent = 'Lookup failed';
    body.textContent = err.message;
  }
}

document.getElementById('self-pay-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fb = document.getElementById('self-pay-feedback');
  fb.textContent = 'Starting checkout...';
  const fd = new FormData(e.target);
  try {
    const res = await fetch('/api/payments/create-checkout-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        member_name: fd.get('member_name'),
        plan_id: fd.get('plan_id'),
        amount_inr: Number(fd.get('amount_inr') || 0),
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
