import './styles/main.css';
import Lenis from 'lenis';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { GYM_CONFIG, getWhatsAppUrl } from './config.js';
import { GymScene } from './three/scene.js';
import { GymAudio } from './three/audio.js';

gsap.registerPlugin(ScrollTrigger);

const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
document.body.classList.add('is-loading');

let activeWhatsAppNumber = GYM_CONFIG.WHATSAPP_NUMBER;
const audio = new GymAudio();

// Update all WhatsApp CTA links from the single config variable
function applyWhatsAppLinks() {
  const url = getWhatsAppUrl(GYM_CONFIG.WHATSAPP_MESSAGE, activeWhatsAppNumber);
  document.querySelectorAll('.js-whatsapp').forEach((el) => {
    el.setAttribute('href', url);
  });
}
applyWhatsAppLinks();

// Sync live gym settings edited in the Owner Console (WhatsApp, name, city, timings)
fetch('/api/public/config')
  .then((r) => (r.ok ? r.json() : null))
  .then((cfg) => {
    if (!cfg) return;
    if (cfg.whatsappNumber) {
      activeWhatsAppNumber = cfg.whatsappNumber;
      applyWhatsAppLinks();
    }
    if (cfg.gymName) {
      const wm = document.querySelector('.wordmark span:last-child');
      if (wm) wm.textContent = cfg.gymName.toUpperCase();
      const lb = document.querySelector('.loader-brand');
      if (lb) lb.textContent = cfg.gymName.toUpperCase();
      const fc = document.querySelector('.footer-copy');
      if (fc) fc.textContent = `${cfg.gymName}${cfg.city ? `, ${cfg.city}` : ''}.`;
    }
    if (cfg.timings) {
      const detailTexts = document.querySelectorAll('.detail-text');
      if (detailTexts[1]) detailTexts[1].textContent = cfg.timings;
    }
  })
  .catch(() => {
    // Static deploy fallback uses GYM_CONFIG cleanly
  });

// Loader UI (real percentage loads plates pair by pair, locks at 100%)
const loaderEl = document.getElementById('loader');
const loaderPctEl = document.getElementById('loader-pct');
const loaderStatusEl = document.getElementById('loader-status');
const loaderPlates = Array.from(document.querySelectorAll('.loader-plate'));

let displayedPct = 0;
function updateLoader(pct, label) {
  const target = Math.max(displayedPct, Math.min(100, Math.round(pct)));
  displayedPct = target;
  if (loaderPctEl) loaderPctEl.textContent = `${target}%`;
  if (loaderStatusEl && label) loaderStatusEl.textContent = label;

  // Slide pairs onto bar at 20%, 45%, 70%, 92%
  const thresholds = [20, 45, 70, 92];
  loaderPlates.forEach((plate) => {
    const idx = Number(plate.getAttribute('data-plate') || 0);
    if (target >= thresholds[idx]) {
      plate.classList.add('is-loaded');
    }
  });
}

function finishLoader() {
  updateLoader(100, 'Locked');
  loaderEl?.classList.add('is-locked');
  setTimeout(() => {
    loaderEl?.classList.add('is-done');
    document.body.classList.remove('is-loading');
    document.getElementById('aperture-top')?.classList.add('is-open');
    document.getElementById('aperture-bottom')?.classList.add('is-open');
    gymScene.playPlateIntro();
    playDoorIntro();
  }, prefersReducedMotion ? 100 : 380);
}

// Sound toggle (off by default)
const soundBtn = document.getElementById('sound-toggle');
const soundLabel = document.getElementById('sound-label');
soundBtn?.addEventListener('click', async () => {
  const on = await audio.toggle();
  soundBtn.setAttribute('aria-pressed', String(on));
  if (soundLabel) soundLabel.textContent = on ? 'Sound on' : 'Sound off';
});

// Mobile navigation dropdown toggle
const mobileMenuBtn = document.getElementById('mobile-menu-toggle');
const mobileNav = document.getElementById('mobile-nav');
mobileMenuBtn?.addEventListener('click', () => {
  const open = mobileNav.hidden;
  mobileNav.hidden = !open;
  mobileMenuBtn.setAttribute('aria-expanded', String(open));
  mobileMenuBtn.textContent = open ? 'Close' : 'Menu';
});
mobileNav?.querySelectorAll('a').forEach((link) => {
  link.addEventListener('click', () => {
    mobileNav.hidden = true;
    mobileMenuBtn?.setAttribute('aria-expanded', 'false');
    if (mobileMenuBtn) mobileMenuBtn.textContent = 'Menu';
  });
});

// Subtle kilo progress rail: 20 KG -> 180 KG (in 20kg steps/continuous feel, never percent)
const kiloValueEl = document.getElementById('kilo-value');
const kiloFillEl = document.getElementById('kilo-fill');
let lastClinkStep = 20;

function updateKiloRail(progress) {
  const clamped = Math.max(0, Math.min(1, progress));
  const kg = Math.round(GYM_CONFIG.KILO_START + clamped * (GYM_CONFIG.KILO_END - GYM_CONFIG.KILO_START));
  if (kiloValueEl) kiloValueEl.textContent = String(kg);
  if (kiloFillEl) {
    kiloFillEl.style.height = `${(clamped * 100).toFixed(2)}%`;
    kiloFillEl.classList.toggle('is-hot', clamped >= 0.6 && clamped <= 0.88);
  }
  const activeIdx =
    clamped < 0.12 ? 0 :
    clamped < 0.28 ? 1 :
    clamped < 0.72 ? 2 :
    clamped < 0.88 ? 3 : 4;
  document.querySelectorAll('.stop-tick').forEach((el, i) => {
    el.classList.toggle('is-active', i === activeIdx);
  });
  const step = Math.floor(kg / 40) * 40;
  if (step !== lastClinkStep && step >= 60 && step <= 180) {
    lastClinkStep = step;
    audio.playClink(0.18);
  }
}

// Smooth scroll (Lenis) synced cleanly to GSAP ScrollTrigger
let lenis = null;
if (!prefersReducedMotion) {
  lenis = new Lenis({
    duration: 1.15,
    easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
    smoothWheel: true,
    wheelMultiplier: 0.9,
    touchMultiplier: 1.4,
  });
  lenis.on('scroll', ScrollTrigger.update);
  gsap.ticker.add((time) => {
    lenis.raf(time * 1000);
  });
  gsap.ticker.lagSmoothing(0);
}

// Initialize Three.js Scene
const canvas = document.getElementById('scene-canvas');
const gymScene = new GymScene(canvas, {
  reducedMotion: prefersReducedMotion,
  onProgress: updateLoader,
});

// Wire scroll choreography across the whole page (continuous & 100% reversible)
function initScrollChoreography() {
  ScrollTrigger.create({
    trigger: '#experience',
    start: 'top top',
    end: 'bottom bottom',
    scrub: prefersReducedMotion ? false : 0.45,
    onUpdate: (self) => {
      gymScene.setScrollProgress(self.progress);
      updateKiloRail(self.progress);
    },
  });

  if (prefersReducedMotion) return;

  // Prepare line-by-line reveals (never reveal on stop 1 until loader finishes)
  document.querySelectorAll('.stop:not(.stop--door) .line-inner').forEach((el) => {
    gsap.set(el, { yPercent: 108, opacity: 0 });
  });
  document.querySelectorAll('.stop:not(.stop--door) .reveal-line').forEach((el) => {
    gsap.set(el, { y: 22, opacity: 0 });
  });

  // Stop tick smooth-scroll navigation
  document.querySelectorAll('.stop-tick').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = document.querySelector(btn.dataset.jump);
      if (!target) return;
      if (lenis) lenis.scrollTo(target, { duration: 1.35 });
      else target.scrollIntoView({ behavior: 'smooth' });
    });
  });

  // Subtle magnetic weight-pull hover on primary forge buttons (desktop only)
  if (!window.matchMedia('(pointer: coarse)').matches) {
    document.querySelectorAll('.btn-forge:not(.btn-forge--compact)').forEach((btn) => {
      btn.addEventListener('pointermove', (e) => {
        const r = btn.getBoundingClientRect();
        const dx = ((e.clientX - r.left) / r.width - 0.5) * 8;
        const dy = ((e.clientY - r.top) / r.height - 0.5) * 6;
        btn.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
      });
      btn.addEventListener('pointerleave', () => {
        btn.style.transform = '';
      });
    });
  }

  // Trigger reveals smoothly per section and reverse cleanly when scrolling back up
  document.querySelectorAll('.stop--steel, .rack-beat, .stop--fire, .stop--lift').forEach((block) => {
    const lines = block.querySelectorAll('.line-inner');
    const extras = block.querySelectorAll('.reveal-line');
    const tl = gsap.timeline({
      scrollTrigger: {
        trigger: block,
        start: 'top 68%',
        end: 'bottom 25%',
        toggleActions: 'play reverse play reverse',
      },
    });
    if (lines.length) {
      tl.to(lines, {
        yPercent: 0,
        opacity: 1,
        duration: 0.72,
        stagger: 0.085,
        ease: 'power3.out',
      });
    }
    if (extras.length) {
      tl.to(
        extras,
        {
          y: 0,
          opacity: 1,
          duration: 0.62,
          stagger: 0.08,
          ease: 'power2.out',
        },
        lines.length ? '-=0.38' : 0
      );
    }
  });
}

function playDoorIntro() {
  if (prefersReducedMotion) return;
  const heroLines = document.querySelectorAll('.stop--door .line-inner');
  const heroExtras = document.querySelectorAll('.stop--door .reveal-line');
  gsap.fromTo(
    heroLines,
    { yPercent: 108, opacity: 0 },
    { yPercent: 0, opacity: 1, duration: 0.85, stagger: 0.12, ease: 'power3.out' }
  );
  gsap.fromTo(
    heroExtras,
    { y: 20, opacity: 0 },
    { y: 0, opacity: 1, duration: 0.7, stagger: 0.09, ease: 'power2.out', delay: 0.28 }
  );
}

// Start loading 3D scene immediately
if (!prefersReducedMotion) {
  gsap.set('.stop--door .line-inner', { yPercent: 108, opacity: 0 });
  gsap.set('.stop--door .reveal-line', { y: 20, opacity: 0 });
}

gymScene
  .init()
  .then(() => {
    initScrollChoreography();
    finishLoader();
  })
  .catch((err) => {
    console.error('3D scene init error:', err);
    finishLoader();
  });

// Safety fallback so a slow HDRI never traps the visitor on the loader
setTimeout(() => {
  if (document.body.classList.contains('is-loading')) {
    initScrollChoreography();
    finishLoader();
  }
}, 9000);

// Optional Free-Trial Drawer (saves directly to SQLite + pushes live SSE to Owner Console, then opens WhatsApp)
const drawer = document.getElementById('trial-drawer');
const openDrawerBtn = document.getElementById('open-trial-drawer');
const trialForm = document.getElementById('trial-form');
const trialStatus = document.getElementById('trial-status');

function setDrawerOpen(open) {
  if (!drawer) return;
  drawer.hidden = !open;
  if (lenis) {
    if (open) lenis.stop();
    else lenis.start();
  }
  if (open) {
    drawer.querySelector('input[name="name"]')?.focus();
  }
}

openDrawerBtn?.addEventListener('click', () => setDrawerOpen(true));
drawer?.querySelectorAll('[data-close-drawer]').forEach((el) => {
  el.addEventListener('click', () => setDrawerOpen(false));
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && drawer && !drawer.hidden) setDrawerOpen(false);
});

trialForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(trialForm);
  const payload = {
    name: String(fd.get('name') || '').trim(),
    phone: String(fd.get('phone') || '').trim(),
    program_id: String(fd.get('program_id') || 'beginner-strength'),
    preferred_slot: String(fd.get('preferred_slot') || 'Morning (5 AM - 11 AM)'),
  };
  if (!payload.name || !payload.phone) {
    trialStatus.textContent = 'Enter your name and phone number.';
    return;
  }

  trialStatus.textContent = 'Saving your slot...';
  try {
    const res = await fetch('/api/trials', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error('Could not save right now.');
    trialStatus.textContent = 'Slot saved. Opening WhatsApp...';
    const msg = `Hi Rohit Gym, I'm ${payload.name} (${payload.phone}). I booked a free trial for ${payload.program_id} (${payload.preferred_slot}).`;
    window.open(getWhatsAppUrl(msg, activeWhatsAppNumber), '_blank', 'noopener,noreferrer');
    trialForm.reset();
    setTimeout(() => setDrawerOpen(false), 700);
  } catch {
    // Still let visitor reach WhatsApp directly even in pure static hosting
    trialStatus.textContent = 'Opening WhatsApp directly...';
    const msg = `Hi Rohit Gym, I'm ${payload.name} (${payload.phone}). I want to book a free trial (${payload.preferred_slot}).`;
    window.open(getWhatsAppUrl(msg, activeWhatsAppNumber), '_blank', 'noopener,noreferrer');
  }
});

// Expose lightweight debug handle for automated visual review & FPS measurement
window.__HARSHA_DEBUG__ = {
  jumpTo(progress) {
    gymScene.introProgress = 1;
    gymScene.introActive = false;
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    window.scrollTo({ top: progress * maxScroll, behavior: 'instant' });
    gymScene.jumpToProgress(progress);
    updateKiloRail(progress);
    document.querySelectorAll('.line-inner, .reveal-line').forEach((el) => {
      const rect = el.closest('.stop, .rack-beat')?.getBoundingClientRect();
      if (rect && rect.top < window.innerHeight * 0.92 && rect.bottom > 0) {
        gsap.set(el, { y: 0, yPercent: 0, opacity: 1 });
      }
    });
  },
  jumpToSelector(selector) {
    gymScene.introProgress = 1;
    gymScene.introActive = false;
    const el = document.querySelector(selector);
    if (!el) return 0;
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    const absTop = el.getBoundingClientRect().top + window.scrollY;
    const top = Math.min(maxScroll, Math.max(0, absTop));
    const p = top / maxScroll;
    window.scrollTo({ top, behavior: 'instant' });
    gymScene.jumpToProgress(p);
    updateKiloRail(p);
    el.querySelectorAll('.line-inner, .reveal-line').forEach((node) => {
      gsap.set(node, { y: 0, yPercent: 0, opacity: 1 });
    });
    return p;
  },
  getFps() {
    return gymScene.getAverageFps();
  },
  getSceneStats() {
    return {
      isMobile: gymScene.isMobile,
      calls: gymScene.renderer.info.render.calls,
      triangles: gymScene.renderer.info.render.triangles,
      geometries: gymScene.renderer.info.memory.geometries,
      textures: gymScene.renderer.info.memory.textures,
      fps: gymScene.getAverageFps(),
    };
  },
};
