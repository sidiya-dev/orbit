import { Engine, powerups } from './engine.js';
import { Webpage } from './webpage.js';
import { Sfx } from './audio.js';

const $ = (id) => document.getElementById(id);
const site = $('site');
const overlay = $('overlay');
const toast = $('toast');
const BEST_KEY = 'orbit-casse.best';
const PREFS_KEY = 'orbit-casse.prefs';

const sfx = new Sfx();
const prefs = { sound: true, particles: true, ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') };
let best = Number(localStorage.getItem(BEST_KEY)) || 0;
let toastTimer;

const state = { score: 0, lives: 3, bestChain: 0, livesLost: 0, overlay: null, wave: 1 };
let wave1 = '';

const engine = new Engine($('board'), {
  measure: () => webpage.measure(),
  frame: (dt) => webpage.frame(dt),
  paddle: () => sfx.paddle(),
  wall: () => sfx.wall(),
  hit: (target, ball) => { sfx.hit(); webpage.crack(target, ball); },
  destroyed: onDestroyed,
  powerup: onPowerup,
  shieldUsed: () => sfx.shield(),
  lost: onBallLost,
});

const webpage = new Webpage(site, engine, {
  // The layout pushed an element off the page: it falls on its own.
  collapsed: (target) => engine.destroyed(target),
  disable(feature) {
    if (feature === 'sound') {
      sfx.crash();
      setTimeout(() => { sfx.enabled = false; }, 60);
      showToast('Erreur de script', 'AudioContext a disparu. La base est muette.');
    }
    if (feature === 'particles') {
      engine.effects = false;
      engine.particles.length = 0;
      showToast('Erreur de script', 'Interrupteur des effets détruit. Plus de particules.');
    }
  },
});

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const pageGone = () => Math.round(100 * webpage.progress()) + '%';
const formatTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// ───────────── Events ─────────────

function onDestroyed(target, chain, ball) {
  const hitByBall = Boolean(ball);
  const points = (hitByBall ? 100 * target.maxHp : 50) * Math.min(chain, 8);
  state.score += points;
  state.bestChain = Math.max(state.bestChain, chain);
  if (hitByBall) sfx.break(chain);
  webpage.fall(target, ball);
  // Some parts of the base fight back when they break.
  const ev = target.el.dataset.event;
  if (ev === 'storm') { engine.trigger('storm', 10); showToast('Alerte serpent cassée', 'La tempête se lève : balle plus rapide pendant 10 s.', true); }
  if (ev === 'narrow') { engine.trigger('narrow', 10); showToast('SOS cassé', 'Plus de secours : raquette réduite pendant 10 s.', true); }

  const fallen = webpage.collapseLayers();
  if (fallen.length) {
    const layer = fallen[fallen.length - 1];
    sfx.crash();
    showToast(`Couche ${layer.name} supprimée`, layer.rules.map((r) => `<code>${r}</code>`).join(' · '), true);
  }
  syncHud();
  if (webpage.broken === webpage.total && engine.mode === 'playing') victory();
  return points;
}

function onPowerup(type) {
  sfx.powerup();
  if (type === 'life') {
    if (state.lives >= 5) showToast('Vies au maximum', '5 vies, pas une de plus.');
    state.lives = Math.min(5, state.lives + 1);
  }
  syncHud();
}

function onBallLost() {
  sfx.lose();
  state.lives--;
  state.livesLost++;
  syncHud();
  if (state.lives <= 0) {
    gameOver();
    return;
  }
  setTimeout(() => {
    if (engine.mode !== 'lost') return;
    engine.serve();
    showToast(state.lives === 1 ? 'Dernière vie' : `${state.lives} vies restantes`, 'Espace ou clic pour servir');
  }, 600);
}

// ───────────── Flow ─────────────

// ───────────── Live data and the second wave ─────────────
// The bricks show ORBIT's live briefing when the server answers; the frozen copy stays offline.
const fr1 = (x) => String(Math.round(x * 10) / 10).replace('.', ',');
async function loadLive() {
  wave1 = webpage.snapshot;
  try {
    const ctl = new AbortController(); setTimeout(() => ctl.abort(), 2500);
    const b = await (await fetch('/api/public/briefing', { cache: 'no-store', signal: ctl.signal })).json();
    const tpl = document.createElement('template'); tpl.innerHTML = webpage.snapshot;
    const set = (id, v) => { const el = tpl.content.getElementById(id); if (el && v) el.textContent = v; };
    if (b.mission) set('f-mission', `Base ORBIT · Namib, secteur 7 · Jour ${b.mission.day} sur ${b.mission.of}`);
    if (b.stock && b.stock.waterL != null) set('f-water', `${fr1(b.stock.waterL)} L`);
    if (b.stock && b.stock.foodKcal != null) set('f-food', `${Math.round(b.stock.foodKcal).toLocaleString('fr-FR')} kcal`);
    if (b.weather && b.weather.feelsC != null) set('f-heat', `${Math.round(b.weather.feelsC)} °C`);
    webpage.snapshot = wave1 = tpl.innerHTML;
    if (engine.mode !== 'playing' && engine.mode !== 'won' && state.score === 0) { engine.load(webpage.reset()); syncHud(); }
  } catch { /* offline: keep the frozen base */ }
}
function wave2Html() {
  const tpl = document.createElement('template'); tpl.innerHTML = wave1;
  const c = tpl.content;
  const words = ['La', 'tempête', 'frappe.', 'Le', 'rover', 'rentre.', 'Tenez', 'bon.'];
  c.querySelectorAll('.headline [data-brick]').forEach((el, i) => { el.textContent = words[i] || ''; el.dataset.label = words[i] || ''; el.dataset.hp = i >= 6 ? '3' : '2'; });
  c.querySelector('.headline')?.setAttribute('aria-label', words.join(' '));
  c.querySelectorAll('.o-cards [data-brick]').forEach((el) => { el.dataset.hp = String(Number(el.dataset.hp || 1) + 1); });
  const eb = c.getElementById('f-mission'); if (eb) eb.textContent = 'Vague 2 · Tempête de sable sur le camp';
  const lede = c.querySelector('.lede'); if (lede) lede.textContent = 'Deuxième vague : chaque brique encaisse un coup de plus. Le vent pousse la balle.';
  return tpl.innerHTML;
}

function newGame() {
  state.wave = 1; if (wave1) webpage.snapshot = wave1;
  sfx.enabled = prefs.sound;
  engine.effects = prefs.particles;
  Object.assign(state, { score: 0, lives: 3, bestChain: 0, livesLost: 0 });
  $('finale').hidden = true;
  document.documentElement.classList.remove('bare');
  document.querySelector('.whiteout')?.remove();
  hideToast();
  engine.load(webpage.reset());
  applyPrefs();
  syncHud();
}

function start() {
  hideOverlay();
  if (engine.mode !== 'ready') newGame();
  engine.launch();
}

function gameOver() {
  engine.mode = 'over';
  saveBest();
  showOverlay({
    kicker: 'Plus de vies',
    title: `La base a tenu, ${pageGone()} cassée.`,
    text: 'Recommencez avec une base neuve.',
    stats: stats(),
    action: 'Rejouer',
    run: () => { newGame(); engine.launch(); },
  });
}

function victory() {
  if (state.wave === 1) {
    engine.mode = 'won';
    sfx.clear();
    showOverlay({
      kicker: 'Vague 1 terminée',
      title: 'La tempête arrive sur le camp.',
      text: 'Deuxième vague : les briques sont plus solides. Score et vies sont gardés.',
      stats: stats(),
      action: 'Vague 2',
      run: () => {
        state.wave = 2; webpage.snapshot = wave2Html();
        engine.load(webpage.reset()); applyPrefs(); syncHud(); engine.launch();
      },
    });
    return;
  }
  engine.mode = 'won';
  sfx.clear();
  setTimeout(() => sfx.crash(), 300);
  const isBest = saveBest();
  const grade = gradeRun();
  const rows = [
    ['Score', state.score.toLocaleString('fr-FR') + (isBest ? ' (record)' : '')],
    ['Note', grade],
    ['Temps', formatTime(engine.playTime)],
    ['Éléments cassés', webpage.total],
    ['Plus longue série', '×' + Math.min(state.bestChain, 8)],
    ['Vies perdues', state.livesLost],
  ];
  $('report').replaceChildren(...rows.map(([label, value]) => {
    const tr = document.createElement('tr');
    tr.innerHTML = '<th scope="row"></th><td></td>';
    tr.children[0].textContent = label;
    tr.children[1].textContent = value;
    return tr;
  }));
  hideToast();
  const show = () => {
    document.documentElement.classList.add('bare');
    $('finale').hidden = false;
    $('final-restart').focus({ preventScroll: true });
  };
  if (reducedMotion() || !engine.effects) {
    show();
    return;
  }
  webpage.collapseAll();
  const white = document.createElement('div');
  white.className = 'whiteout';
  document.body.append(white);
  setTimeout(show, 2200);
}

function gradeRun() {
  const points = (3 - Math.min(3, state.livesLost)) * 2 + Math.min(state.bestChain, 8) / 2
    - Math.max(0, engine.playTime - 150) / 45;
  return points >= 9 ? 'S' : points >= 7 ? 'A' : points >= 5 ? 'B' : points >= 3 ? 'C' : 'D';
}

function saveBest() {
  if (state.score <= best) return false;
  best = state.score;
  localStorage.setItem(BEST_KEY, String(best));
  syncHud();
  return true;
}

function stats() {
  return [
    ['Score', state.score.toLocaleString('fr-FR')],
    ['Base cassée', pageGone()],
    ['Plus longue série', '×' + Math.min(state.bestChain, 8)],
  ];
}

function togglePause() {
  if (engine.mode === 'playing') {
    engine.mode = 'paused';
    showOverlay({ kicker: 'Pause', title: 'Pause', text: `${pageGone()} de la base est cassée.`, action: 'Reprendre', run: togglePause });
  } else if (engine.mode === 'paused') {
    engine.mode = 'playing';
    hideOverlay();
  }
}

// ───────────── UI ─────────────

function syncHud() {
  engine.hud.score = state.score;
  engine.hud.best = best;
  engine.hud.lives = state.lives;
}

function showOverlay({ kicker, title, text, stats: rows = [], action, run }) {
  $('overlay-kicker').textContent = kicker;
  $('overlay-title').textContent = title;
  $('overlay-text').textContent = text;
  $('overlay-stats').replaceChildren(...rows.map(([label, value]) => {
    const div = document.createElement('div');
    div.innerHTML = '<dt></dt><dd></dd>';
    div.children[0].textContent = label;
    div.children[1].textContent = value;
    return div;
  }));
  $('overlay-action').textContent = action;
  state.overlay = run;
  overlay.hidden = false;
  $('overlay-action').focus({ preventScroll: true });
}

function hideOverlay() {
  overlay.hidden = true;
  state.overlay = null;
}

// Toast text comes only from this file (layer names and fixed strings), never from the page.
function showToast(title, html, long = false) {
  clearTimeout(toastTimer);
  toast.innerHTML = `<b></b><span>${html}</span>`;
  toast.firstChild.textContent = title;
  toast.hidden = false;
  toast.style.animation = 'none';
  void toast.offsetWidth;
  toast.style.animation = '';
  toastTimer = setTimeout(hideToast, long ? 2600 : 1800);
}

function hideToast() {
  toast.hidden = true;
}

function applyPrefs() {
  for (const [id, on] of [['sound-toggle', prefs.sound], ['particles-toggle', prefs.particles]]) {
    $(id)?.setAttribute('aria-pressed', String(on));
  }
}

// Space, the overlay button, a click anywhere, or the Start button.
function primary() {
  sfx.unlock();
  if (state.overlay) {
    const run = state.overlay;
    hideOverlay();
    run();
  } else if (engine.mode === 'ready' && engine.launch()) {
    hideToast();
  }
}

// ───────────── Input ─────────────

site.addEventListener('click', (event) => {
  event.preventDefault();
  const button = event.target.closest('button');
  sfx.unlock();
  if (button?.id === 'sound-toggle' && !button.classList.contains('falling')) {
    prefs.sound = !prefs.sound;
    sfx.enabled = prefs.sound;
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    applyPrefs();
    if (prefs.sound) sfx.paddle();
  } else if (button?.id === 'particles-toggle' && !button.classList.contains('falling')) {
    prefs.particles = !prefs.particles;
    engine.effects = prefs.particles;
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    applyPrefs();
  } else {
    primary();
  }
});
$('overlay-action').addEventListener('click', primary);
$('final-restart').addEventListener('click', () => { sfx.unlock(); newGame(); engine.launch(); });

const movement = { arrowleft: 'left', a: 'left', q: 'left', arrowright: 'right', d: 'right' };
window.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const key = event.key.toLowerCase();
  if (movement[key]) {
    event.preventDefault();
    engine.keys.add(movement[key]);
  } else if (key === ' ' || key === 'enter') {
    if (key === 'enter' && event.target.matches?.('button')) return;
    event.preventDefault();
    if (event.repeat) return;
    if (!$('finale').hidden) { sfx.unlock(); newGame(); engine.launch(); } else primary();
  } else if ((key === 'p' || key === 'escape') && !event.repeat) {
    event.preventDefault();
    togglePause();
  }
});
window.addEventListener('keyup', (event) => engine.keys.delete(movement[event.key.toLowerCase()]));

const autoPause = () => {
  engine.keys.clear();
  if (engine.mode === 'playing') togglePause();
};
window.addEventListener('blur', autoPause);
document.addEventListener('visibilitychange', () => { if (document.hidden) autoPause(); });

// Mouse moves the paddle anywhere on the page; touch drags it.
window.addEventListener('pointermove', (event) => {
  if (engine.mode === 'ready' || engine.mode === 'playing') engine.move(event.clientX);
});
window.addEventListener('pointerdown', (event) => {
  if (event.pointerType !== 'mouse' && (engine.mode === 'ready' || engine.mode === 'playing')) engine.move(event.clientX);
});
document.addEventListener('touchmove', (event) => event.preventDefault(), { passive: false });

// ───────────── Debug (?debug): exposes internals for testing ─────────────

if (new URLSearchParams(location.search).has('debug')) {
  window.__game = { engine, state, webpage, newGame, start, victory };
}

// ───────────── Boot ─────────────

newGame();
showOverlay({
  kicker: 'Nuit de l’Info 2026',
  title: 'La base ORBIT est le niveau.',
  text: 'Une tempête de sable frappe la base. Déplacez la raquette en bas et cassez l’écran de la base : mots, liens, cartes, score. Chaque pièce touchée tombe, et les styles s’effondrent au fur et à mesure. Les chiffres viennent du briefing public d’ORBIT ; rien n’est envoyé au terrain. Deux vagues.',
  stats: best ? [['Meilleur score', best.toLocaleString('fr-FR')]] : [],
  action: 'Casser la base',
  run: start,
});
void loadLive();
