// « Saute, Shuttle ! » — a one-button family game for the crossing, fully offline.
// The Shuttle runs through the tunnel; tap (or Space) to jump over what lies on the track:
// suitcases, traffic cones, buckets of sand. Each one cleared is a metre closer to England.
// Speed rises slowly. Drawn on a canvas with ORBIT's colours; no images, no network.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const dlg = $('jump'), cv = $('jump-canvas'), ctx = cv.getContext('2d');
  const W = 640, H = 240, GROUND = 196, G = 2300, JUMP = -760;
  const BEST_KEY = 'orbit-traversee.jumpBest';
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const en = () => document.documentElement.lang === 'en';
  const L = (fr, e) => (en() ? e : fr);

  let state, raf = 0, last = 0, best = Number(localStorage.getItem(BEST_KEY)) || 0;

  function reset() {
    state = { mode: 'ready', t: 0, speed: 300, dist: 0, score: 0, y: GROUND, vy: 0, jumps: 0,
      obs: [], nextIn: 1.1, lights: 0, shake: 0 };
  }

  function fit() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = W * dpr; cv.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  const KINDS = [
    { k: 'case', w: 30, h: 26 },  // suitcase
    { k: 'cone', w: 20, h: 30 },  // traffic cone
    { k: 'pail', w: 24, h: 22 },  // bucket of sand (for the desert crew)
    { k: 'twin', w: 52, h: 24 },  // two suitcases: a longer jump
  ];

  function jump() {
    if (state.mode === 'ready') { state.mode = 'run'; last = performance.now(); }
    if (state.mode === 'over') { reset(); state.mode = 'run'; last = performance.now(); return; }
    if (state.y >= GROUND - 0.5) { state.vy = JUMP; state.jumps++; }
  }

  function step(dt) {
    const s = state;
    if (s.mode !== 'run') return;
    s.t += dt;
    s.speed = Math.min(720, 300 + s.t * 9);
    s.dist += s.speed * dt;
    s.lights = (s.lights + s.speed * dt) % 80;
    // Gravity; a held fall is a little faster, so jumps feel snappy.
    s.vy += G * dt; s.y = Math.min(GROUND, s.y + s.vy * dt);
    if (s.y >= GROUND) s.vy = 0;
    // Obstacles.
    s.nextIn -= dt;
    if (s.nextIn <= 0) {
      const kind = KINDS[Math.floor(Math.random() * (s.t > 12 ? 4 : 3))];
      s.obs.push({ ...kind, x: W + 20, passed: false });
      s.nextIn = Math.max(0.6, 1.5 - s.t * 0.02) + Math.random() * 0.8;
    }
    for (const o of s.obs) {
      o.x -= s.speed * dt;
      if (!o.passed && o.x + o.w < 70) { o.passed = true; s.score++; }
    }
    s.obs = s.obs.filter((o) => o.x > -80);
    // Collision: the train's body (forgiving by a few pixels).
    const tx = 70, tw = 74, ty = s.y - 30, th = 26;
    for (const o of s.obs) {
      if (o.x < tx + tw - 8 && o.x + o.w > tx + 8 && GROUND - o.h < ty + th - 2) {
        s.mode = 'over'; s.shake = 0.35;
        if (s.score > best) { best = s.score; localStorage.setItem(BEST_KEY, String(best)); }
        try { if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(120); } catch { /* none */ }
      }
    }
  }

  // ── Drawing ───────────────────────────────────────────────────
  const C = { wall: '#2a2622', wall2: '#352f29', rail: '#8c7b62', ink: '#221c15', paper: '#f6f0e2', signal: '#cf4f17', gold: '#f2b544', ok: '#8fbf5a' };
  function draw() {
    const s = state;
    ctx.save();
    if (s.shake > 0 && !reduced()) { ctx.translate((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 6); s.shake -= 1 / 60; }
    // Tunnel: arch, wall rings, lights passing.
    ctx.fillStyle = C.wall; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = C.wall2;
    for (let x = -s.lights; x < W; x += 80) ctx.fillRect(x, 20, 6, GROUND - 20);
    ctx.fillStyle = C.gold;
    for (let x = -s.lights + 40; x < W; x += 80) { ctx.globalAlpha = 0.9; ctx.fillRect(x, 26, 14, 4); ctx.globalAlpha = 0.12; ctx.beginPath(); ctx.ellipse(x + 7, 40, 30, 14, 0, 0, Math.PI * 2); ctx.fill(); }
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#1b1815'; ctx.beginPath(); ctx.ellipse(W / 2, 0, W * 0.75, 30, 0, 0, Math.PI); ctx.fill();
    // Track.
    ctx.fillStyle = '#3d362e'; ctx.fillRect(0, GROUND, W, H - GROUND);
    ctx.fillStyle = C.rail; ctx.fillRect(0, GROUND + 4, W, 3); ctx.fillRect(0, GROUND + 16, W, 3);
    ctx.fillStyle = '#5a5045';
    for (let x = -(s.dist % 28); x < W; x += 28) ctx.fillRect(x, GROUND + 8, 14, 6);
    // Obstacles.
    for (const o of s.obs) drawObstacle(o);
    // The Shuttle.
    drawTrain(70, s.y);
    ctx.restore();
    // HUD.
    ctx.fillStyle = C.paper; ctx.font = '700 15px "JetBrains Mono", monospace'; ctx.textAlign = 'left';
    ctx.fillText(`${L('Sauts réussis', 'Jumps cleared')} ${s.score}`, 14, 22);
    ctx.textAlign = 'right';
    ctx.fillText(`${L('Record', 'Best')} ${best}`, W - 14, 22);
    const km = Math.min(50, s.dist / 400);
    ctx.fillText(`${km.toFixed(1).replace('.', en() ? '.' : ',')} / 50 km`, W - 14, 42);
    if (s.mode !== 'run') {
      ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = C.paper; ctx.textAlign = 'center';
      ctx.font = '700 30px "Barlow Condensed", "Arial Narrow", sans-serif';
      if (s.mode === 'ready') {
        ctx.fillText(L('SAUTE, SHUTTLE !', 'JUMP, SHUTTLE!'), W / 2, 96);
        ctx.font = '500 17px Barlow, system-ui, sans-serif';
        ctx.fillText(L('Touchez l’écran ou appuyez sur Espace pour sauter les bagages.', 'Tap the screen or press Space to jump the luggage.'), W / 2, 128);
        ctx.fillText(L('Touchez pour démarrer', 'Tap to start'), W / 2, 156);
      } else {
        ctx.fillText(`${s.score} ${L(s.score > 1 ? 'sauts réussis' : 'saut réussi', s.score === 1 ? 'jump cleared' : 'jumps cleared')}`, W / 2, 96);
        ctx.font = '500 17px Barlow, system-ui, sans-serif';
        ctx.fillText(s.score >= best && s.score > 0 ? L('Nouveau record de la famille !', 'New family record!') : L('Une valise sur la voie. On rejoue ?', 'A suitcase on the track. Play again?'), W / 2, 128);
        ctx.fillText(L('Touchez pour rejouer', 'Tap to play again'), W / 2, 156);
      }
    }
  }
  function drawTrain(x, y) {
    const top = y - 30;
    ctx.fillStyle = C.signal; ctx.strokeStyle = C.ink; ctx.lineWidth = 2;
    roundRect(x, top, 74, 26, 7); ctx.fill(); ctx.stroke();
    ctx.fillStyle = C.paper;
    for (let i = 0; i < 4; i++) ctx.fillRect(x + 8 + i * 15, top + 6, 10, 7);
    ctx.fillStyle = C.ink; ctx.fillRect(x + 4, top + 18, 66, 3);
    ctx.fillStyle = C.gold; ctx.beginPath(); ctx.arc(x + 72, top + 15, 3, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 0.18; ctx.beginPath(); ctx.moveTo(x + 74, top + 15); ctx.lineTo(x + 170, top - 4); ctx.lineTo(x + 170, top + 34); ctx.fill(); ctx.globalAlpha = 1;
    ctx.fillStyle = C.ink;
    for (const wx of [x + 14, x + 60]) { ctx.beginPath(); ctx.arc(wx, y - 2, 5, 0, Math.PI * 2); ctx.fill(); }
  }
  function drawObstacle(o) {
    const x = o.x, y = GROUND;
    ctx.strokeStyle = C.ink; ctx.lineWidth = 2;
    if (o.k === 'case' || o.k === 'twin') {
      const n = o.k === 'twin' ? 2 : 1;
      for (let i = 0; i < n; i++) {
        const bx = x + i * 26;
        ctx.fillStyle = i ? '#4d6a27' : '#2f5d8a';
        roundRect(bx, y - o.h, 26, o.h, 4); ctx.fill(); ctx.stroke();
        ctx.strokeRect(bx + 9, y - o.h - 5, 8, 5);
        ctx.fillStyle = C.paper; ctx.fillRect(bx + 4, y - o.h + 8, 18, 3);
      }
    } else if (o.k === 'cone') {
      ctx.fillStyle = C.signal; ctx.beginPath(); ctx.moveTo(x + o.w / 2, y - o.h); ctx.lineTo(x + o.w, y); ctx.lineTo(x, y); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.fillStyle = C.paper; ctx.fillRect(x + 5, y - 15, o.w - 10, 4);
    } else {
      ctx.fillStyle = '#c9a44c'; ctx.beginPath(); ctx.moveTo(x, y - o.h); ctx.lineTo(x + o.w, y - o.h); ctx.lineTo(x + o.w - 4, y); ctx.lineTo(x + 4, y); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#e8d29a'; ctx.beginPath(); ctx.ellipse(x + o.w / 2, y - o.h, o.w / 2, 4, 0, 0, Math.PI * 2); ctx.fill();
    }
  }
  function roundRect(x, y, w, h, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }

  function loop(now) {
    const dt = Math.min(0.033, (now - last) / 1000 || 0);
    last = now;
    step(dt); draw();
    raf = requestAnimationFrame(loop);
  }

  function open() {
    dlg.hidden = false; fit(); reset(); draw();
    cancelAnimationFrame(raf); last = performance.now(); raf = requestAnimationFrame(loop);
    cv.focus({ preventScroll: true });
  }
  function close() { dlg.hidden = true; cancelAnimationFrame(raf); }

  cv.addEventListener('pointerdown', (e) => { e.preventDefault(); jump(); });
  window.addEventListener('keydown', (e) => {
    if (dlg.hidden) return;
    if (e.key === ' ' || e.key === 'ArrowUp' || e.key === 'Enter') { e.preventDefault(); jump(); }
    if (e.key === 'Escape') close();
  });
  dlg.querySelector('[data-jump="close"]').onclick = close;
  document.querySelectorAll('[data-jump="open"]').forEach((b) => { b.onclick = open; });
  window.orbitJump = { open, close };
})();
