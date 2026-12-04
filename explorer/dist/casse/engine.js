// Breakout over the live page: the bricks are DOM elements, measured every frame.
// Physics runs in viewport CSS pixels at a fixed 240 Hz step; the canvas only draws
// the ball, paddle, power-ups and effects on top of the site.

export const R = 7;
const STEP = 1 / 240;
const MAX_BALLS = 8;

const clamp = (v, min, max) => Math.max(min, Math.min(v, max));
const rand = (min, max) => min + Math.random() * (max - min);

export const powerups = {
  wide: { label: 'Raquette large', color: '#3fbf7f', weight: 24 },
  multi: { label: 'Multi-balle', color: '#4f8ff7', weight: 22 },
  fire: { label: 'Perce-tout', color: '#ff5a36', weight: 15 },
  slow: { label: 'Ralenti', color: '#9a7cf0', weight: 14 },
  shield: { label: 'Bouclier', color: '#1fb5d1', weight: 17 },
  life: { label: 'Vie +1', color: '#e8638a', weight: 6 },
};

// Game events set off by breaking certain parts of the base (not drops).
export const EVENTS = {
  storm: { label: 'Tempête : balle rapide', color: '#a3231a' },
  narrow: { label: 'Raquette réduite', color: '#a3231a' },
};

function pickPowerup() {
  const entries = Object.entries(powerups);
  let roll = Math.random() * entries.reduce((sum, [, p]) => sum + p.weight, 0);
  for (const [type, p] of entries) if ((roll -= p.weight) < 0) return type;
  return 'wide';
}

// Sweep the ball centre against a rectangle grown by the ball radius.
export function sweep(ball, rect, limit) {
  const axis = (pos, vel, min, max) => {
    if (!vel) return pos > min && pos < max ? [-Infinity, Infinity] : [Infinity, -Infinity];
    const a = (min - pos) / vel, b = (max - pos) / vel;
    return [Math.min(a, b), Math.max(a, b)];
  };
  const [enterX, exitX] = axis(ball.x, ball.vx, rect.x - R, rect.x + rect.w + R);
  const [enterY, exitY] = axis(ball.y, ball.vy, rect.y - R, rect.y + rect.h + R);
  const time = Math.max(enterX, enterY);
  if (time < -1e-8 || time > limit || time >= Math.min(exitX, exitY)) return null;
  return { time: Math.max(0, time), flipX: enterX >= enterY, flipY: enterY >= enterX };
}

export class Engine {
  constructor(canvas, hooks) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.hooks = hooks;
    this.keys = new Set();
    this.effects = true;
    this.aimGuide = true;
    this.mode = 'idle';
    this.balls = [];
    this.bricks = [];
    this.drops = [];
    this.particles = [];
    this.texts = [];
    this.timers = { wide: 0, fire: 0, slow: 0 };
    this.shield = false;
    this.paddleFlash = 0;
    this.time = 0;
    this.playTime = 0;
    this.hud = { score: 0, best: 0, lives: 3 };
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    this.resize();
    this.paddleX = this.W / 2;
    window.addEventListener('resize', () => this.resize());

    let previous;
    let acc = 0;
    const frame = (now) => {
      const dt = Math.min((now - (previous ?? now)) / 1000, 0.05);
      previous = now;
      acc += dt;
      this.hooks.measure?.();
      while (acc >= STEP) {
        this.tick();
        acc -= STEP;
      }
      this.hooks.frame?.(dt);
      this.draw();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  resize() {
    this.W = window.innerWidth;
    this.H = window.innerHeight;
    const ratio = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(this.W * ratio);
    this.canvas.height = Math.round(this.H * ratio);
    this.ratio = ratio;
    this.paddleY = this.H - 40;
    if (this.paddleX !== undefined) this.move(this.paddleX);
    for (const ball of this.balls) {
      ball.x = clamp(ball.x, R, this.W - R);
      ball.y = Math.min(ball.y, this.paddleY - R - 1);
    }
  }

  // Play area: the whole viewport.
  get bounds() {
    return { l: 0, t: 0, r: this.W, b: this.H };
  }

  // Bottom band kept free for the paddle (matches the CSS overlay height).
  get floorY() {
    return this.H - Math.max(230, this.H * 0.32);
  }

  load(bricks) {
    this.bricks = bricks;
    this.hits = 0;
    this.chain = 0;
    this.sinceDrop = 0;
    this.drops.length = 0;
    this.particles.length = 0;
    this.texts.length = 0;
    this.timers = { wide: 0, fire: 0, slow: 0, storm: 0, narrow: 0 };
    this.shield = false;
    this.playTime = 0;
    this.paddleX = (this.bounds.l + this.bounds.r) / 2;
    this.serve();
  }

  serve() {
    this.mode = 'ready';
    this.chain = 0;
    this.drops.length = 0;
    this.timers.fire = 0;
    this.timers.slow = 0;
    this.balls = [{ x: this.paddleX, y: this.paddleY - R - 1, vx: 0, vy: 0, trail: [] }];
    this.move(this.paddleX);
  }

  get paddleW() {
    const { l, r } = this.bounds;
    const base = clamp((r - l) * 0.1, 96, 160);
    return (this.timers.wide > 0 ? base * 1.6 : base) * (this.timers.narrow > 0 ? 0.65 : 1);
  }

  get speed() {
    const base = clamp(this.H * 0.56, 330, 540);
    return (base + Math.min(this.hits, 40) * 2.5) * (this.timers.slow > 0 ? 0.6 : 1) * (this.timers.storm > 0 ? 1.3 : 1);
  }

  move(x) {
    const { l, r } = this.bounds;
    this.paddleX = clamp(x, l + this.paddleW / 2, r - this.paddleW / 2);
    if (this.mode === 'ready' && this.balls[0]) {
      Object.assign(this.balls[0], { x: this.paddleX, y: this.paddleY - R - 1 });
    }
  }

  serveDirection() {
    const { l, r } = this.bounds;
    let angle = ((this.paddleX - l) / (r - l) - 0.5) * -1.1 + rand(-0.2, 0.2);
    if (Math.abs(angle) < 0.15) angle = (Math.random() < 0.5 ? -1 : 1) * rand(0.15, 0.3); // never straight up
    return { vx: Math.sin(angle), vy: -Math.cos(angle) };
  }

  launch() {
    if (this.mode !== 'ready') return false;
    const { vx, vy } = this.serveDirection();
    const ball = this.balls[0];
    ball.vx = vx * this.speed;
    ball.vy = vy * this.speed;
    this.mode = 'playing';
    this.hooks.paddle?.();
    return true;
  }

  burst(x, y, color, count, force = 260) {
    if (!this.effects || this.reducedMotion.matches) return;
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = rand(0.25, 1) * force;
      this.particles.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 80,
        life: rand(0.4, 0.9), max: 0.9, size: rand(2, 4.5), color });
    }
  }

  floatText(x, y, text, color, size = 13) {
    this.texts.push({ x, y, text, color, size, life: 1.1 });
  }

  tick() {
    this.time += STEP;
    for (const p of this.particles) {
      p.x += p.vx * STEP;
      p.y += p.vy * STEP;
      p.vy += 900 * STEP;
      p.life -= STEP;
    }
    this.particles = this.particles.filter((p) => p.life > 0);
    for (const t of this.texts) {
      t.y -= 36 * STEP;
      t.life -= STEP;
    }
    this.texts = this.texts.filter((t) => t.life > 0);
    this.paddleFlash = Math.max(0, this.paddleFlash - STEP * 4);

    if (this.mode !== 'playing' && this.mode !== 'ready') return;
    const direction = Number(this.keys.has('right')) - Number(this.keys.has('left'));
    if (direction) this.move(this.paddleX + direction * Math.max(820, this.W * 0.9) * STEP);
    if (this.mode !== 'playing') return;
    this.playTime += STEP;

    for (const key of Object.keys(this.timers)) {
      if (this.timers[key] > 0) {
        this.timers[key] = Math.max(0, this.timers[key] - STEP);
        if (this.timers[key] === 0 && (key === 'wide' || key === 'narrow')) this.move(this.paddleX);
      }
    }
    this.updateDrops();

    const speed = this.speed;
    for (const ball of this.balls) {
      const current = Math.hypot(ball.vx, ball.vy) || 1;
      ball.vx *= speed / current;
      ball.vy *= speed / current;
      if (Math.abs(ball.vy) < speed * 0.22) {
        ball.vy = Math.sign(ball.vy || -1) * speed * 0.22;
        ball.vx = Math.sign(ball.vx || 1) * Math.sqrt(speed ** 2 - ball.vy ** 2);
      }
      this.advance(ball, STEP);
      if (Math.round(this.time / STEP) % 3 === 0) {
        ball.trail.push({ x: ball.x, y: ball.y });
        if (ball.trail.length > 10) ball.trail.shift();
      }
      if (this.mode !== 'playing') return;
    }
    this.balls = this.balls.filter((ball) => !ball.dead);
    if (!this.balls.length) {
      this.mode = 'lost';
      this.hooks.lost();
    }
  }

  updateDrops() {
    this.drops = this.drops.filter((drop) => {
      drop.y += 190 * STEP;
      if (drop.y + 11 >= this.paddleY && drop.y - 11 <= this.paddleY + 12
        && Math.abs(drop.x - this.paddleX) <= this.paddleW / 2 + 30) {
        this.collect(drop.type);
        return false;
      }
      return drop.y < this.bounds.b + 20;
    });
  }

  collect(type) {
    const info = powerups[type];
    this.paddleFlash = 1;
    this.burst(this.paddleX, this.paddleY, info.color, 12, 180);
    this.floatText(this.paddleX, this.paddleY - 24, info.label, info.color, 14);
    if (type === 'wide') this.timers.wide = 12;
    if (type === 'fire') this.timers.fire = 7;
    if (type === 'slow') this.timers.slow = 8;
    if (type === 'shield') this.shield = true;
    if (type === 'multi') {
      const extra = [];
      for (const ball of this.balls) {
        for (const turn of [-0.4, 0.4]) {
          if (this.balls.length + extra.length >= MAX_BALLS) break;
          const cos = Math.cos(turn), sin = Math.sin(turn);
          extra.push({ x: ball.x, y: ball.y, vx: ball.vx * cos - ball.vy * sin,
            vy: ball.vx * sin + ball.vy * cos, trail: [] });
        }
      }
      this.balls.push(...extra);
    }
    this.move(this.paddleX);
    this.hooks.powerup?.(type);
  }

  advance(ball, remaining) {
    for (let collisions = 0; collisions < 8 && remaining > 1e-8; collisions++) {
      let hit = { time: remaining };
      const consider = (c) => { if (c && c.time >= -1e-8 && c.time <= hit.time) hit = c; };
      const { l, t, r, b } = this.bounds;
      if (ball.vx < 0) consider({ time: (l + R - ball.x) / ball.vx, flipX: true, wall: true });
      if (ball.vx > 0) consider({ time: (r - R - ball.x) / ball.vx, flipX: true, wall: true });
      if (ball.vy < 0) consider({ time: (t + R - ball.y) / ball.vy, flipY: true, wall: true });
      if (ball.vy > 0) {
        const time = (this.paddleY - R - ball.y) / ball.vy;
        const offset = ball.x + ball.vx * time - this.paddleX;
        if (Math.abs(offset) <= this.paddleW / 2 + R) consider({ time, paddle: true, offset });
        consider({ time: (b + R - ball.y) / ball.vy, miss: true });
      }
      for (const brick of this.bricks) {
        if (brick.hp <= 0 || !brick.w) continue;
        const contact = sweep(ball, brick, Math.min(remaining, hit.time));
        if (contact) consider({ ...contact, brick });
      }

      const elapsed = Math.max(0, hit.time);
      ball.x += ball.vx * elapsed;
      ball.y += ball.vy * elapsed;
      remaining -= elapsed;

      if (hit.miss) {
        if (this.shield) {
          this.shield = false;
          ball.vy = -Math.abs(ball.vy);
          ball.y = b - R - 1;
          this.burst(ball.x, b - 4, powerups.shield.color, 14, 260);
          this.hooks.shieldUsed?.();
          continue;
        }
        ball.dead = true;
        return;
      }
      if (hit.paddle) {
        const offset = clamp(hit.offset / (this.paddleW / 2), -1, 1);
        let angle = offset * 1.05;
        // A centre hit must not send the ball straight up and down forever.
        if (Math.abs(angle) < 0.15) angle = (angle < 0 || (angle === 0 && Math.random() < 0.5) ? -1 : 1) * rand(0.15, 0.25);
        ball.vx = Math.sin(angle) * this.speed;
        ball.vy = -Math.abs(Math.cos(angle) * this.speed);
        this.chain = 0;
        this.paddleFlash = 0.6;
        this.hooks.paddle?.();
        continue;
      }
      if (hit.brick) {
        if (this.timers.fire <= 0) {
          if (hit.flipX) ball.vx *= -1;
          if (hit.flipY) ball.vy *= -1;
        }
        this.strike(hit.brick, ball);
        if (this.mode !== 'playing') return;
      } else {
        if (hit.flipX) ball.vx *= -1;
        if (hit.flipY) ball.vy *= -1;
        if (hit.wall) this.hooks.wall?.();
      }
      ball.x = clamp(ball.x + Math.sign(ball.vx) * 0.001, l + R, r - R);
      ball.y = Math.max(t + R, ball.y + Math.sign(ball.vy) * 0.001);
    }
  }

  // A broken part of the base can set off a storm event for a few seconds.
  trigger(event, seconds) {
    if (!(event in this.timers)) return;
    this.timers[event] = seconds;
    if (event === 'narrow') this.move(this.paddleX);
    if (event === 'storm') for (const b of this.balls) {
      const k = this.speed / Math.max(1, Math.hypot(b.vx, b.vy));
      if (b.vx || b.vy) { b.vx *= k; b.vy *= k; }
    }
  }

  strike(brick, ball) {
    brick.hp -= this.timers.fire > 0 ? brick.hp : 1;
    this.hits++;
    if (brick.hp > 0) {
      this.burst(ball.x, ball.y, brick.color, 6, 160);
      this.hooks.hit?.(brick, ball);
      return;
    }
    this.chain++;
    this.destroyed(brick, ball);
  }

  // Called for a hit kill and also when the layout pushes an element off the page.
  destroyed(brick, ball = null) {
    brick.hp = 0;
    const cx = brick.x + brick.w / 2, cy = brick.y + brick.h / 2;
    const size = Math.sqrt(brick.w * brick.h);
    this.burst(cx, cy, brick.color, clamp(Math.round(size / 5), 8, 40), clamp(size * 3, 200, 520));
    const points = this.hooks.destroyed(brick, Math.max(1, this.chain), ball);
    if (points) {
      this.floatText(cx, cy - 6, `− ${brick.label}`, '#ff5a36', 13);
      this.floatText(cx, cy + 12, `+${points}` + (this.chain > 1 ? ` ×${Math.min(this.chain, 8)}` : ''), '#8d929c', 12);
    }
    this.sinceDrop++;
    if (ball && (Math.random() < 0.16 || this.sinceDrop >= 6)) {
      this.sinceDrop = 0;
      const { l, r } = this.bounds;
      this.drops.push({ type: pickPowerup(), x: clamp(cx, l + 40, r - 40), y: cy });
    }
  }

  // ───────────── Rendering ─────────────

  draw() {
    const ctx = this.ctx;
    ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    if (this.shield) {
      ctx.fillStyle = powerups.shield.color;
      ctx.globalAlpha = 0.6 + Math.sin(this.time * 5) * 0.2;
      const { l, r, b } = this.bounds;
      ctx.fillRect(l, b - 3, r - l, 3);
      ctx.globalAlpha = 1;
    }
    if (this.mode === 'ready' && this.aimGuide) this.drawAim(ctx);
    for (const drop of this.drops) this.drawDrop(ctx, drop);
    for (const p of this.particles) {
      ctx.globalAlpha = Math.min(1, p.life / p.max * 1.4);
      ctx.fillStyle = p.color;
      ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
    }
    ctx.globalAlpha = 1;
    if (this.mode !== 'idle' && this.mode !== 'won') {
      this.drawPaddle(ctx);
      for (const ball of this.balls) this.drawBall(ctx, ball);
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const t of this.texts) {
      ctx.globalAlpha = Math.min(1, t.life * 2);
      ctx.font = `600 ${t.size}px ${MONO}`;
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(14,15,18,0.85)';
      ctx.strokeText(t.text, t.x, t.y);
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, t.x, t.y);
    }
    ctx.globalAlpha = 1;
    if (this.mode !== 'idle' && this.mode !== 'won') this.drawHud(ctx);
  }

  drawAim(ctx) {
    const ball = this.balls[0];
    let { vx, vy } = this.serveDirection();
    let x = ball.x, y = ball.y;
    const points = [[x, y]];
    const { l, t, r } = this.bounds;
    for (let seg = 0; seg < 2; seg++) {
      let distance = (t + R - y) / vy;
      let flip = 'y';
      if (vx) {
        const wall = ((vx > 0 ? r - R : l + R) - x) / vx;
        if (wall < distance) { distance = wall; flip = 'x'; }
      }
      let blocked = false;
      for (const brick of this.bricks) {
        if (brick.hp <= 0 || !brick.w) continue;
        const contact = sweep({ x, y, vx, vy }, brick, distance);
        if (contact) { distance = contact.time; blocked = true; }
      }
      x += vx * distance;
      y += vy * distance;
      points.push([x, y]);
      if (blocked) break;
      if (flip === 'x') vx = -vx; else vy = -vy;
    }
    ctx.save();
    ctx.setLineDash([3, 7]);
    ctx.lineDashOffset = -this.time * 30;
    ctx.strokeStyle = '#ff5a36';
    ctx.globalAlpha = 0.8;
    ctx.lineWidth = 2;
    ctx.beginPath();
    points.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
    ctx.stroke();
    const [ex, ey] = points[points.length - 1];
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(ex, ey, 5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  drawDrop(ctx, drop) {
    const info = powerups[drop.type];
    ctx.save();
    ctx.font = `600 12px ${MONO}`;
    const w = Math.max(50, ctx.measureText(info.label).width + 20);
    ctx.fillStyle = info.color;
    ctx.strokeStyle = '#0e0f12';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(drop.x - w / 2, drop.y - 11, w, 22, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(info.label, drop.x, drop.y + 1);
    ctx.restore();
  }

  drawPaddle(ctx) {
    const w = this.paddleW, x = this.paddleX - w / 2, y = this.paddleY;
    ctx.save();
    ctx.fillStyle = this.timers.fire > 0 ? powerups.fire.color : this.timers.wide > 0 ? powerups.wide.color : '#ff5a36';
    ctx.strokeStyle = '#0e0f12';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x, y, w, 12, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = `rgba(255,255,255,${0.35 + this.paddleFlash * 0.5})`;
    ctx.fillRect(x + 8, y + 3, w - 16, 2);
    ctx.restore();
  }

  drawBall(ctx, ball) {
    const fire = this.timers.fire > 0;
    ctx.save();
    if (this.effects && ball.trail.length > 1) {
      ctx.strokeStyle = fire ? 'rgba(255,90,54,0.45)' : 'rgba(140,146,156,0.35)';
      ctx.lineWidth = R * 1.3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ball.trail.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.lineTo(ball.x, ball.y);
      ctx.stroke();
    }
    // White with a dark ring so it reads on the dark site and on the bare white page.
    ctx.fillStyle = fire ? powerups.fire.color : '#ffffff';
    ctx.strokeStyle = '#0e0f12';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, R, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  drawHud(ctx) {
    const hud = this.hud;
    ctx.save();
    ctx.textBaseline = 'middle';
    // Score, big and centred at the top: readable on a projector and on a phone.
    const top = `${hud.score.toLocaleString('fr-FR')} pts`;
    ctx.font = `700 22px ${MONO}`;
    const tw = ctx.measureText(top).width + 28;
    ctx.fillStyle = 'rgba(14,15,18,0.88)';
    const ty = this.W < 700 ? 64 : 8; // under the nav on phones, so the toggles stay visible
    ctx.beginPath(); ctx.roundRect(this.W / 2 - tw / 2, ty, tw, 32, 8); ctx.fill();
    ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.fillText(top, this.W / 2, ty + 17);
    ctx.font = `600 16px ${MONO}`;
    const parts = [`RECORD ${Math.max(hud.best, hud.score).toLocaleString('fr-FR')}`];
    if (this.chain > 1 && this.mode === 'playing') parts.push(`SÉRIE ×${Math.min(this.chain, 8)}`);
    for (const [key, max] of [['wide', 12], ['fire', 7], ['slow', 8]]) {
      if (this.timers[key] > 0) parts.push(`${(powerups[key] || EVENTS[key]).label} ${Math.ceil(this.timers[key])} s`);
    }
    if (this.shield) parts.push('Bouclier prêt');
    const text = parts.join(this.W < 520 ? ' · ' : '   ·   ');
    const y = this.H - 17;
    const w = ctx.measureText(text).width + 24;
    ctx.fillStyle = 'rgba(14,15,18,0.88)';
    ctx.beginPath();
    ctx.roundRect(10, y - 13, w, 26, 6);
    ctx.fill();
    ctx.fillStyle = '#ececef';
    ctx.textAlign = 'left';
    ctx.fillText(text, 22, y + 1);

    const lw = Math.max(3, hud.lives) * 13 + 14;
    ctx.fillStyle = 'rgba(14,15,18,0.88)';
    ctx.beginPath();
    ctx.roundRect(this.W - 10 - lw, y - 13, lw, 26, 6);
    ctx.fill();
    for (let i = 0; i < Math.max(3, hud.lives); i++) {
      ctx.fillStyle = i < hud.lives ? '#ff5a36' : '#353943';
      ctx.fillRect(this.W - 10 - lw + 9 + i * 13, y - 4, 8, 8);
    }
    ctx.restore();
  }
}

const MONO = 'ui-monospace, "SF Mono", "JetBrains Mono", "Cascadia Code", Menlo, monospace';
