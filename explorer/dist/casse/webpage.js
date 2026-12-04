// The live site as a level: finds the bricks, measures them each frame, cracks them on
// hits, throws them off the screen when they break, and drops stylesheet layers as the
// page loses more of itself.
import { tearSurface } from './damage.js';

// Stylesheet layers that give up as the page is destroyed (progress = share of bricks gone).
const LAYERS = [
  { at: 0.15, cls: 'd-effects', name: 'Effets', rules: ['box-shadow', 'linear-gradient()', 'transition'] },
  { at: 0.30, cls: 'd-paint', name: 'Peinture', rules: ['--bg', '--text', '--accent', 'filter'] },
  { at: 0.45, cls: 'd-type', name: 'Typographie', rules: ['font-family', 'font-weight', 'letter-spacing'] },
  { at: 0.60, cls: 'd-shape', name: 'Formes', rules: ['border', 'border-radius', 'appearance'] },
  { at: 0.75, cls: 'd-layout', name: 'Mise en page', rules: ['display: flex', 'display: grid', 'padding', 'margin'] },
];
const GRAVITY = 2400;

export class Webpage {
  constructor(site, engine, hooks) {
    this.site = site;
    this.engine = engine;
    this.hooks = hooks;
    this.snapshot = site.innerHTML;
    this.fallers = [];
    this.targets = [];
  }

  reset() {
    this.site.innerHTML = this.snapshot;
    for (const name of [...this.site.classList]) if (name.startsWith('d-')) this.site.classList.remove(name);
    this.fallers = [];
    this.layersDown = 0;
    const floor = this.engine.floorY;
    // Only elements that are actually on screen and above the paddle zone count as bricks.
    this.targets = [...this.site.querySelectorAll('[data-brick]')].map((el) => {
      const r = el.getBoundingClientRect();
      // Anything the paddle zone covers cannot be hit: it is dimmed, so it never looks unbreakable.
      if (!r.width || !r.height || r.bottom > floor || r.right < 0 || r.left > innerWidth) { el.classList.add('inert'); return null; }
      el.classList.remove('inert');
      const hp = Number(el.dataset.hp) || 1;
      return { el, label: el.dataset.label || el.tagName.toLowerCase(), hp, maxHp: hp,
        x: r.left, y: r.top, w: r.width, h: r.height, color: colorOf(el) };
    }).filter(Boolean);
    this.total = this.targets.length;
    return this.targets;
  }

  get broken() {
    return this.targets.filter((t) => t.hp <= 0).length;
  }

  progress() {
    return this.total ? this.broken / this.total : 0;
  }

  // Called once per animation frame: keep brick rectangles in sync with the live layout.
  // Anything the layout pushes off the page (or hides) falls away on its own.
  measure() {
    const floor = this.engine.floorY;
    for (const t of this.targets) {
      if (t.hp <= 0) continue;
      const r = t.el.getBoundingClientRect();
      Object.assign(t, { x: r.left, y: r.top, w: r.width, h: r.height });
      const lost = !r.width || !r.height || r.top > floor || r.right < 0 || r.left > innerWidth;
      if (lost && this.engine.mode === 'playing') this.hooks.collapsed(t);
    }
  }

  crack(target, ball) {
    const x = (ball.x - target.x) / target.w;
    const y = (ball.y - target.y) / target.h;
    tearSurface(target.el, x, y, 1 - target.hp / target.maxHp, this.animate());
    if (this.animate()) {
      target.el.animate([{ translate: '4px 1px' }, { translate: '-3px -1px' }, { translate: '2px 0' }, { translate: '0 0' }],
        { duration: 160 });
    }
  }

  // Detach a broken element from the page and let it fall off the screen.
  fall(target, ball) {
    const el = target.el;
    if (ball) tearSurface(el, (ball.x - target.x) / target.w, (ball.y - target.y) / target.h, 1, false);
    if (el.id === 'sound-toggle') this.hooks.disable?.('sound');
    if (el.id === 'particles-toggle') this.hooks.disable?.('particles');
    if (!this.animate()) {
      el.classList.add('gone');
      return;
    }
    el.classList.add('falling');
    const push = ball ? Math.sign(ball.vx || 1) * 60 : 0;
    this.fallers.push({
      el,
      x: 0,
      y: 0,
      vx: push + (Math.random() - 0.5) * 260,
      vy: -(150 + Math.random() * 220),
      rot: 0,
      vr: (Math.random() - 0.5) * (target.w > 300 ? 2 : 9),
      top: target.y,
    });
  }

  frame(dt) {
    if (!this.fallers.length) return;
    const H = innerHeight;
    this.fallers = this.fallers.filter((f) => {
      f.vy += GRAVITY * dt;
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      f.rot += f.vr * dt;
      f.el.style.transform = `translate(${f.x}px, ${f.y}px) rotate(${f.rot}rad)`;
      if (f.top + f.y > H + 60) {
        f.el.classList.add('gone');
        return false;
      }
      return true;
    });
  }

  // Drop any stylesheet layers the current damage has earned. Returns the ones that fell.
  collapseLayers() {
    const progress = this.progress();
    const fallen = [];
    while (this.layersDown < LAYERS.length && progress >= LAYERS[this.layersDown].at) {
      const layer = LAYERS[this.layersDown++];
      this.site.classList.add(layer.cls);
      fallen.push(layer);
    }
    if (fallen.length && this.animate()) {
      this.site.animate([{ translate: '0 0' }, { translate: '-8px 4px' }, { translate: '7px -3px' },
        { translate: '-4px 2px' }, { translate: '0 0' }], { duration: 320 });
    }
    return fallen;
  }

  // Final collapse: everything that is left comes down at once.
  collapseAll() {
    for (const section of this.site.children) {
      const r = section.getBoundingClientRect();
      if (!r.height) continue;
      section.classList.add('falling');
      this.fallers.push({ el: section, x: 0, y: 0, vx: (Math.random() - 0.5) * 200,
        vy: -(100 + Math.random() * 200), rot: 0, vr: (Math.random() - 0.5) * 1.2, top: r.top });
    }
  }

  animate() {
    return this.engine.effects && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
}

// Particle color for an element: its fill if it has one, else its text color.
function colorOf(el) {
  const style = getComputedStyle(el);
  const bg = style.backgroundColor;
  if (bg && !/rgba\(.*,\s*0\)|transparent/.test(bg)) {
    const [r, g, b] = bg.match(/\d+/g).map(Number);
    if (r + g + b > 120) return bg;
  }
  return style.color;
}
