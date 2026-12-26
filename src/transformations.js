import './styles/admin.css';
import { getWhatsAppUrl } from './config.js';

function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const PROGRAM_LABELS = {
  'beginner-strength': 'Beginner Strength',
  powerlifting: 'Powerlifting',
  'fat-loss-weights': 'Fat Loss with Weights',
};

async function init() {
  const grid = document.getElementById('trf-grid');
  try {
    const res = await fetch('/api/public/transformations');
    if (!res.ok) throw new Error('Could not load transformations');
    const data = await res.json();
    const gym = data.gym || {};
    const items = data.transformations || [];

    if (gym.gymName) {
      document.title = `Transformations — ${gym.gymName}`;
      document.getElementById('trf-gym-name').textContent = gym.gymName.toUpperCase();
      document.getElementById('trf-footer-copy').textContent = `${gym.gymName}${gym.city ? `, ${gym.city}` : ''}.`;
    }
    const waUrl = getWhatsAppUrl(
      `Hi ${gym.gymName || 'Rohit Gym'}, I saw the transformations page and want to book a free trial.`,
      gym.whatsappNumber
    );
    document.getElementById('trf-cta-top').setAttribute('href', waUrl);

    if (!items.length) {
      grid.innerHTML = `
        <div class="trf-empty">
          <div class="trf-empty-title">No transformations published yet.</div>
          <p class="adm-muted">Real client results only — no stock photos. Upload your first Before &amp; After story inside the Owner Console under <strong>Transformations</strong>.</p>
          <div class="btn-row" style="justify-content:center;margin-top:16px;">
            <a class="btn-forge" href="${esc(waUrl)}" target="_blank" rel="noopener noreferrer">Book a free trial</a>
            <a class="adm-btn-ghost" href="/admin.html">Open Owner Console</a>
          </div>
        </div>
      `;
      return;
    }

    grid.innerHTML = items
      .map(
        (t) => `
        <article class="trf-card">
          <div class="trf-photos">
            <figure class="trf-photo">
              <img src="${esc(t.before_photo)}" alt="Before — ${esc(t.member_label)}" loading="lazy" />
              <figcaption>Before</figcaption>
            </figure>
            <figure class="trf-photo trf-photo--after">
              <img src="${esc(t.after_photo)}" alt="After — ${esc(t.member_label)}" loading="lazy" />
              <figcaption>After</figcaption>
            </figure>
          </div>
          <div class="trf-body">
            <div class="trf-meta">
              <span>${esc(PROGRAM_LABELS[t.program_id] || t.program_id)}</span>
              ${t.duration_text ? `<span>${esc(t.duration_text)}</span>` : ''}
            </div>
            <h2 class="trf-card-title">${esc(t.title)}</h2>
            <div class="trf-client">${esc(t.member_label)}</div>
            ${t.story ? `<p class="trf-story">${esc(t.story)}</p>` : ''}
          </div>
        </article>
      `
      )
      .join('');
  } catch {
    grid.innerHTML = `
      <div class="trf-empty">
        <div class="trf-empty-title">Transformations unavailable right now.</div>
        <p class="adm-muted">Start the backend server to load published member transformations.</p>
      </div>
    `;
  }
}

init();
