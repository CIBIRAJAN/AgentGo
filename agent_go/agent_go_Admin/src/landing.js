/* ============================================================
   AgentGo — Landing page behaviour
   - Reads the APK download link + intro video from `app_content`
     (public-readable key/value table) via the Supabase REST API.
   - Adds the 3D parallax / tilt interactions and scroll reveals.
   ============================================================ */

const SUPABASE_URL = 'https://covwkeaxwcrpyfxverkz.supabase.co';
const SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImNvdndrZWF4d2NycHlmeHZlcmt6Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NTA2MzczMjEsImV4cCI6MjA2NjIxMzMyMX0.eiXaZfiw4Tf0c9NkwhdbWms2va57Ohx6OjRfObtH4u4';

// Keys read from the app_content table.
const APK_KEY = 'apk_download_link';
const VIDEO_KEY = 'intro_video_link';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const prefersReducedMotion = window.matchMedia(
  '(prefers-reduced-motion: reduce)'
).matches;

/* ---------- Download button wiring ---------- */

async function loadAppContent() {
  const downloadLinks = $$('[data-download-link]');
  const labels = $$('[data-download-label]');
  const notes = $$('[data-download-note]');

  // Show a loading state while we resolve the link.
  labels.forEach((l) => (l.textContent = 'Loading…'));
  downloadLinks.forEach((a) => a.classList.add('is-loading'));

  let content = {};
  try {
    const url =
      `${SUPABASE_URL}/rest/v1/app_content` +
      `?Key=in.(${APK_KEY},${VIDEO_KEY})&select=Key,value`;
    const res = await fetch(url, {
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      },
    });
    if (res.ok) {
      const rows = await res.json();
      content = Object.fromEntries(rows.map((r) => [r.Key, r.value]));
    }
  } catch (err) {
    console.error('Failed to load app content', err);
  }

  const apkUrl = (content[APK_KEY] || '').trim();
  const videoUrl = (content[VIDEO_KEY] || '').trim();

  downloadLinks.forEach((a) => a.classList.remove('is-loading'));

  if (apkUrl) {
    downloadLinks.forEach((a) => {
      a.setAttribute('href', apkUrl);
      a.setAttribute('download', '');
      a.classList.remove('is-disabled');
      a.removeAttribute('aria-disabled');
    });
    labels.forEach((l) => (l.textContent = 'Download App'));
    notes.forEach((n) => (n.textContent = 'Free for agents • Android APK'));
  } else {
    // Link not published yet — keep the button visible but inert.
    downloadLinks.forEach((a) => {
      a.setAttribute('href', '#download');
      a.removeAttribute('download');
      a.classList.add('is-disabled');
      a.setAttribute('aria-disabled', 'true');
    });
    labels.forEach((l) => (l.textContent = 'Coming soon'));
    notes.forEach((n) => (n.textContent = 'Android app releasing shortly'));
  }

  // Wire the "Watch demo" button if an intro video is configured.
  const demo = $('[data-demo-link]');
  if (demo && videoUrl) {
    demo.setAttribute('href', videoUrl);
    demo.setAttribute('target', '_blank');
    demo.setAttribute('rel', 'noopener');
    demo.hidden = false;
  }
}

/* ---------- 3D scene tilt (hero phone + download card) ---------- */

function initSceneTilt() {
  if (prefersReducedMotion) return;

  $$('[data-tilt-scene]').forEach((scene) => {
    const area = scene.closest('section') || scene;
    const max = 12; // degrees

    area.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      const r = area.getBoundingClientRect();
      const nx = (e.clientX - r.left) / r.width - 0.5;
      const ny = (e.clientY - r.top) / r.height - 0.5;
      scene.style.transform = `rotateY(${nx * max}deg) rotateX(${-ny * max}deg)`;
    });

    area.addEventListener('pointerleave', () => {
      scene.style.transform = '';
    });
  });
}

/* ---------- Per-card tilt + cursor glow ---------- */

function initCardTilt() {
  $$('[data-tilt-cards] > *').forEach((card) => {
    card.addEventListener('pointermove', (e) => {
      const r = card.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width;
      const py = (e.clientY - r.top) / r.height;
      // Cursor glow position for the ::before highlight.
      card.style.setProperty('--mx', `${px * 100}%`);
      card.style.setProperty('--my', `${py * 100}%`);
      if (prefersReducedMotion) return;
      card.style.transform = `rotateY(${(px - 0.5) * 10}deg) rotateX(${
        (0.5 - py) * 10
      }deg) translateY(-4px)`;
    });
    card.addEventListener('pointerleave', () => {
      card.style.transform = '';
    });
  });
}

/* ---------- Scroll reveal ---------- */

function initReveal() {
  const targets = [
    ...$$('.section-head'),
    ...$$('.feature'),
    ...$$('.step'),
    ...$$('.trust'),
    ...$$('.download-card'),
  ];
  targets.forEach((el) => el.classList.add('reveal'));

  if (prefersReducedMotion || !('IntersectionObserver' in window)) {
    targets.forEach((el) => el.classList.add('in'));
    return;
  }

  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('in');
          io.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.15 }
  );
  targets.forEach((el) => io.observe(el));
}

/* ---------- Misc ---------- */

function initNav() {
  const nav = $('.nav');
  const onScroll = () => nav.classList.toggle('scrolled', window.scrollY > 20);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });
}

function setYear() {
  const y = $('[data-year]');
  // No Date.now surprises here — the current year is fine on the client.
  if (y) y.textContent = new Date().getFullYear();
}

/* ---------- Boot ---------- */

loadAppContent();
initSceneTilt();
initCardTilt();
initReveal();
initNav();
setYear();
