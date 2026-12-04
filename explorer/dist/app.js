/* ORBIT · Explorer — phone PWA. Watches the explorer quietly and talks to Star Command. */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get: (k, d) => { try { return JSON.parse(localStorage.getItem('orbit-' + k)) ?? d; } catch { return d; } },
    set: (k, v) => localStorage.setItem('orbit-' + k, JSON.stringify(v)),
  };

  const TELEMETRY_EVERY_MS = 5000;
  const REACTION_EVERY_MS = 10 * 60000; // hidden test at most every 10 min, and on return to the app
  const G = 9.81;

  let cfg = null;
  let socket = null;
  const crossing = { active: false, offline: false }; // the Channel crossing mode (Getlink challenge), see below
  let tripId = null;
  let lastReactionAt = 0;
  let pendingReactionMs = null;
  let sentCount = 0;

  // ── Helpers ───────────────────────────────────────────────────
  // Pairing: this phone is Stéphane's once it has opened the app with ?key=<EXPLORER_TOKEN>.
  const urlKey = new URLSearchParams(location.search).get('key');
  if (urlKey) { localStorage.setItem('orbit-key', urlKey); history.replaceState(null, '', location.pathname); }
  let key = localStorage.getItem('orbit-key') || '';

  async function api(path, opts = {}, retried = false) {
    if (crossing.offline) throw new Error('Hors connexion : traversée sous la Manche');
    const res = await fetch('/api' + path, {
      method: opts.method || 'GET',
      headers: { 'content-type': 'application/json', ...(key ? { 'x-explorer-token': key } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    if (res.status === 401 && !retried) {
      await pairPhone(); // every call that hit 401 waits for the same pairing, then retries once
      return api(path, opts, true);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || `HTTP ${res.status}`); e.data = data; e.status = res.status; throw e; }
    return data;
  }

  let pairing = null;
  function pairPhone() {
    if (pairing) return pairing;
    pairing = new Promise((resolve) => {
      const screen = $('pair');
      screen.hidden = false;
      $('pair-input').focus();
      $('pair-form').onsubmit = async (e) => {
        e.preventDefault();
        const k = $('pair-input').value.trim();
        if (!k) return;
        // Check the key before keeping it.
        const r = await fetch('/api/trips', { headers: { 'x-explorer-token': k } }).catch(() => null);
        if (!r) { $('pair-error').textContent = 'Pas de réseau. Réessayez quand le téléphone est en ligne.'; return; }
        if (r.status === 401) { $('pair-error').textContent = 'Cette clé n’est pas la bonne. Vérifiez-la sur la base.'; return; }
        key = k;
        localStorage.setItem('orbit-key', key);
        screen.hidden = true;
        pairing = null;
        if (socket && !socket.connected) socket.connect();
        resolve();
      };
    });
    return pairing;
  }

  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
  }

  const vibrate = (p) => { try { navigator.vibrate?.(p); } catch { /* not supported */ } };

  // ── Voice: one language at a time, the best voice the phone has ───
  // French is the mission language; English is there while the team rehearses.
  const PHRASES = {
    ask:      { fr: 'Stéphane, ça va ?', en: 'Stéphane, are you OK?' },
    thanks:   { fr: 'Merci. Bonne route.', en: 'Thank you. Safe travels.' },
    sos:      { fr: 'Alerte envoyée. Le robot arrive.', en: 'S O S sent. The rover is coming.' },
    depart:   { fr: 'Départ enregistré. La base vous suit. Bonne route.', en: 'Departure logged. Base station is following you.' },
    coming:   { fr: "Le robot arrive. Restez à l'ombre.", en: 'The rover is on its way. Stay in the shade.' },
    onScene:  { fr: 'Le robot est là. Montez à bord.', en: 'The rover is here. Climb aboard.' },
    returning:{ fr: 'Retour au camp.', en: 'Driving back to camp.' },
    safe:     { fr: 'Vous êtes au camp. Reposez-vous.', en: 'You are back at camp. Rest now.' },
    snake:    { fr: 'Attention, serpent près du camp.', en: 'Careful. Snake near camp.' },
    shade:    { fr: "Faites une pause à l'ombre et buvez un demi-litre d'eau.", en: 'Take a break in the shade and drink half a litre of water.' },
    shadeSalt:{ fr: "Faites une pause à l'ombre. Ne buvez plus pour l'instant, prenez un sachet de sel.", en: 'Take a break in the shade. No more water for now. Take a salt sachet.' },
    shadeRest:{ fr: "Faites une pause à l'ombre et reposez-vous quelques minutes.", en: 'Take a break in the shade and rest a few minutes.' },
    hello:    { fr: 'ORBIT est avec vous.', en: 'ORBIT is with you.' },
    waterOver: {
      en: (p) => `You drank ${lit(p.lastHourMl)} litres in the last hour. That is faster than your body can use it. Slow down for a while, sip, and take some salt.`,
      fr: (p) => `Vous avez bu ${lit(p.lastHourMl, 'fr')} litres en une heure. C'est plus vite que votre corps ne peut l'utiliser. Ralentissez, buvez par petites gorgées et prenez du sel.` },
    waterDry: {
      en: (p) => `You are about ${lit(p.deficitMl)} litres short. Stop in the shade and drink half a litre now.`,
      fr: (p) => `Il vous manque environ ${lit(p.deficitMl, 'fr')} litres. Arrêtez-vous à l'ombre et buvez un demi-litre maintenant.` },
    waterLow: {
      en: (p) => p.deficitMl > 600 ? `You are ${lit(p.deficitMl)} litres behind. Drink half a litre.` : `Nothing to drink for ${dur(p.sinceDrinkMin)}. Have a few sips.`,
      fr: (p) => p.deficitMl > 600 ? `Vous avez ${lit(p.deficitMl, 'fr')} litres de retard. Buvez un demi-litre.` : `Rien bu depuis ${dur(p.sinceDrinkMin)}. Buvez quelques gorgées.` },
    foodLow: {
      en: (p) => `${p.km} kilometres today, and your last food was ${hrs(p.sinceMealMin)} hours ago. Time for a snack.`,
      fr: (p) => `${String(p.km).replace('.', ',')} kilomètres aujourd'hui, dernier repas il y a ${hrs(p.sinceMealMin)} heures. Prenez un en-cas.` },
    foodRepeat: {
      en: (p) => `${p.count} food entries in ten minutes. If some were extra taps, press Undo.`,
      fr: (p) => `${p.count} repas notés en dix minutes. Si certains sont des erreurs, appuyez sur Annuler.` },
    foodOver: {
      en: (p) => `${p.eatenKcal} calories logged today, well above your goal of ${p.goalKcal}. Check for extra taps.`,
      fr: (p) => `${p.eatenKcal} calories notées aujourd'hui, bien au-dessus de l'objectif de ${p.goalKcal}. Vérifiez les erreurs de saisie.` },
    foodEmpty: {
      en: (p) => `No food for ${hrs(p.sinceMealMin)} hours, and ${p.km} kilometres walked. Eat a full meal before you go on.`,
      fr: (p) => `Rien mangé depuis ${hrs(p.sinceMealMin)} heures, et ${String(p.km).replace('.', ',')} kilomètres parcourus. Mangez un vrai repas avant de repartir.` },
  };
  const UI = {
    askTitle: { fr: 'ça va ?', en: 'are you OK?' },
    askBtn:   { fr: 'Ça va', en: "I'm OK" },
    askHint:  { fr: 'Ou dites « ça va » à voix haute.', en: 'Or say "I\'m OK" out loud.' },
  };
  let lang = 'fr'; // the voice speaks French, like the screen (an old English choice saved on the phone is ignored)
  localStorage.removeItem('orbit-lang');
  const lit = (ml, l = 'en') => { const v = (ml / 1000).toFixed(1); return l === 'fr' ? v.replace('.', ',') : v; };
  const hrs = (min) => Math.max(1, Math.round(min / 60));
  const dur = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`);
  const t = (key, params = {}) => { const v = (PHRASES[key] || UI[key])?.[lang]; return typeof v === 'function' ? v(params) : v ?? key; };
  const phrase = (key, params) => ((PHRASES[key] ? t(key, params) : null));
  // The screen is always French; only the voice follows the FR/EN switch.
  const screenPhrase = (key, params) => { const v = PHRASES[key]?.fr; return typeof v === 'function' ? v(params) : v ?? null; };

  // Natural voices first; Apple's novelty voices (Zarvox, Bells…) never.
  const NOVELTY = /albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|fred|junior|ralph|kathy|grandma|grandpa|rocko|shelley|eddy|flo|reed|sandy/i;
  const GOOD = { fr: /amélie|amelie|audrey|thomas|marie|aurélie|denise|henri|google français/i, en: /samantha|ava|allison|evan|daniel|serena|karen|moira|tessa|google uk english|google us english|aria|jenny|guy/i };
  let voice = null;
  function pickVoice() {
    if (!('speechSynthesis' in window)) return;
    const all = speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith(lang) && !NOVELTY.test(v.name));
    const rank = (v) => (/premium|enhanced|natural|neural|siri/i.test(v.name) ? 40 : 0) + (GOOD[lang].test(v.name) ? 20 : 0)
      + (lang === 'fr' ? (/fr-fr/i.test(v.lang) ? 5 : 0) : (/en-(us|gb)/i.test(v.lang) ? 5 : 0)) + (v.localService ? 2 : 0);
    voice = all.sort((a, b) => rank(b) - rank(a))[0] || null;
    const vn = $('voice-name');
    if (vn) vn.textContent = voice ? `Voix : ${voice.name}. Pour une voix plus claire, téléchargez une voix « améliorée » ou « premium » dans les réglages d’accessibilité du téléphone.` : 'Aucune voix pour cette langue sur cet appareil.';
  }
  if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }

  function applyLang() {
    document.querySelectorAll('[data-t]').forEach((el) => { el.textContent = t(el.dataset.t); });
    document.querySelectorAll('[data-lang]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.lang === lang)));
    pickVoice();
  }
  document.querySelectorAll('[data-lang]').forEach((b) => b.onclick = () => { lang = b.dataset.lang; localStorage.setItem('orbit-lang', lang); applyLang(); say('hello'); });
  applyLang();

  function say(key, params) {
    if (!$('set-voice').checked || !('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(t(key, params));
    u.lang = lang === 'fr' ? 'fr-FR' : 'en-US';
    if (voice) u.voice = voice;
    u.rate = 0.92; u.pitch = 1; u.volume = 1;
    speechSynthesis.speak(u);
  }
  $('voice-test').onclick = () => say('ask');

  // ── Sensors: motion → movement, steps, gait regularity ────────
  const motion = { available: false, samples: [], steps: [], lastPeakAt: 0, smooth: G };

  function onMotion(e) {
    const a = e.accelerationIncludingGravity;
    if (!a || a.x == null) return;
    motion.available = true;
    const mag = Math.hypot(a.x, a.y, a.z);
    const now = performance.now();
    motion.samples.push({ t: now, v: Math.abs(mag - G) });
    // Simple step detector: low-pass, then a peak above threshold, at most one per 280 ms.
    motion.smooth = motion.smooth * 0.8 + mag * 0.2;
    if (motion.smooth > G + 1.2 && now - motion.lastPeakAt > 280) {
      motion.lastPeakAt = now;
      motion.steps.push(now);
    }
  }

  function readMotion() {
    const now = performance.now();
    motion.samples = motion.samples.filter((s) => now - s.t < 5000);
    motion.steps = motion.steps.filter((t) => now - t < 30000);
    if (!motion.available) return {};
    const intensity = motion.samples.length ? motion.samples.reduce((s, x) => s + x.v, 0) / motion.samples.length : 0;
    const out = { motion: +intensity.toFixed(2), cadence: motion.steps.length * 2 };
    // Gait irregularity = variation of the time between steps (coefficient of variation).
    const iv = motion.steps.slice(-11).map((t, i, arr) => (i ? t - arr[i - 1] : null)).filter(Boolean);
    if (iv.length >= 4) {
      const mean = iv.reduce((s, x) => s + x, 0) / iv.length;
      const sd = Math.sqrt(iv.reduce((s, x) => s + (x - mean) ** 2, 0) / iv.length);
      out.cadenceVar = +(sd / mean).toFixed(3);
    }
    return out;
  }

  async function enableMotion() {
    // iOS needs an explicit permission, granted from a tap.
    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
      try { if (await DeviceMotionEvent.requestPermission() !== 'granted') return false; } catch { return false; }
    }
    window.addEventListener('devicemotion', onMotion);
    return true;
  }

  // ── Position: real GPS, optionally moved onto the Namib camp for demos ──
  // The anchor (the real spot that counts as camp) is remembered between visits, so leaving and coming back
  // still brings him closer to camp. Opening the app far from it (another building, home vs office) starts a
  // new anchor there: wherever he opens the app in a new place, he is at camp.
  const NEW_PLACE_M = 3000;
  let realOrigin = store.get('origin', null), lastReal = null;
  let position = null;
  function setOrigin(o) { realOrigin = o; store.set('origin', o); }
  function realDist(a, b) {
    const k = Math.PI / 180, x = (b.lon - a.lon) * k * Math.cos((a.lat + b.lat) / 2 * k), y = (b.lat - a.lat) * k;
    return Math.hypot(x, y) * 6371000;
  }
  function onPosition(p) {
    const { latitude: lat, longitude: lon } = p.coords;
    const first = !lastReal;
    lastReal = { lat, lon };
    if ($('set-demo').checked && cfg) {
      if (!realOrigin) setOrigin({ lat, lon });
      else if (first && realDist(realOrigin, lastReal) > NEW_PLACE_M) { setOrigin({ lat, lon }); toast('Nouvel endroit : ce point compte maintenant comme camp de base.'); }
      // Demo: where you opened the app is the Namib camp; your real steps move you around it.
      position = { lat: cfg.camp.lat + (lat - realOrigin.lat), lon: cfg.camp.lon + (lon - realOrigin.lon) };
    } else {
      position = { lat, lon };
    }
    updateMeOnMap();
    renderCamp();
  }
  function enableGps() {
    if (!navigator.geolocation) return;
    navigator.geolocation.watchPosition(onPosition, () => {
      // No GPS permission: still show a demo position so the map works.
      if (cfg && !position) { position = { ...cfg.camp }; updateMeOnMap(); renderCamp(); }
    }, { enableHighAccuracy: true, maximumAge: 10000 });
  }

  let battery = null;
  async function enableBattery() {
    try {
      const b = await navigator.getBattery();
      const upd = () => { battery = b.level; $('v-battery').textContent = Math.round(b.level * 100) + '%'; };
      upd();
      b.addEventListener('levelchange', upd);
    } catch { $('v-battery').textContent = 'n.d.'; }
  }

  // ── Heart rate: any standard Bluetooth strap or watch (GATT Heart Rate service) ──
  // Web Bluetooth works in Chrome on Android, desktop Chrome and Edge. Not on iPhone.
  const heart = { bpm: null, at: 0, device: null };
  function parseHeartRate(view) {
    // Byte 0 = flags; bit 0 tells whether the value is 8 or 16 bits.
    return (view.getUint8(0) & 0x01) ? view.getUint16(1, true) : view.getUint8(1);
  }
  function setHeartUi(status, live = false) {
    $('hr-status').textContent = status;
    document.querySelector('.hr-card').classList.toggle('live', live);
  }
  async function connectHeart() {
    if (!navigator.bluetooth) {
      setHeartUi('Ce navigateur n’a pas accès au Bluetooth. Utilisez Chrome sur Android.');
      return;
    }
    try {
      const device = await navigator.bluetooth.requestDevice({ filters: [{ services: ['heart_rate'] }] });
      heart.device = device;
      setHeartUi(`Connexion à ${device.name || 'la ceinture'}…`);
      device.addEventListener('gattserverdisconnected', onHeartLost);
      await startHeart(device);
    } catch (err) {
      if (err.name !== 'NotFoundError') setHeartUi('Connexion impossible : ' + err.message); // NotFoundError = user cancelled
    }
  }
  async function startHeart(device) {
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService('heart_rate');
    const ch = await service.getCharacteristic('heart_rate_measurement');
    ch.addEventListener('characteristicvaluechanged', (e) => {
      const bpm = parseHeartRate(e.target.value);
      if (!bpm) return; // 0 = strap not in contact with skin
      heart.bpm = bpm;
      heart.at = Date.now(); heart.simulated = false; $('v-hr-u').textContent = 'bpm';
      $('v-hr').textContent = bpm;
    });
    await ch.startNotifications();
    setHeartUi(`${device.name || 'Ceinture'} connectée`, true);
    $('hr-btn').textContent = 'Déconnecter';
  }
  async function onHeartLost() {
    heart.bpm = null;
    $('v-hr').textContent = '--';
    setHeartUi('Ceinture perdue. Reconnexion…');
    // Straps drop out when they lose skin contact; try a few times before giving up.
    for (let i = 0; i < 3 && heart.device; i++) {
      await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
      try { await startHeart(heart.device); return; } catch { /* try again */ }
    }
    if (heart.device) { setHeartUi('Ceinture déconnectée'); $('hr-btn').textContent = 'Connecter la ceinture'; heart.device = null; }
  }
  $('hr-btn').onclick = () => {
    if (heart.device) {
      const d = heart.device;
      heart.device = null; // stops the auto-reconnect
      d.gatt.disconnect();
      heart.bpm = null;
      $('v-hr').textContent = '--';
      setHeartUi('Aucune ceinture connectée');
      $('hr-btn').textContent = 'Connecter la ceinture';
    } else {
      void connectHeart();
    }
  };
  if (!navigator.bluetooth) setHeartUi('Il faut Chrome sur Android (pas de Bluetooth dans ce navigateur).');

  // ── Telemetry loop ────────────────────────────────────────────
  function sendTelemetry() {
    const m = readMotion();
    const t = { ...m };
    if (position) Object.assign(t, position);
    if (battery != null) t.battery = battery;
    // Only a real Bluetooth strap reaches base and the score. The demo strap's pulse stays on this phone.
    if (heart.device && !heart.simulated && heart.bpm != null && Date.now() - heart.at < 15000) t.heartRate = heart.bpm;
    // The reaction result goes into the queue with this reading, so it can't be lost offline.
    if (pendingReactionMs != null) { t.reactionMs = pendingReactionMs; pendingReactionMs = null; }
    $('v-cadence').textContent = m.cadence ?? '--';
    $('v-gait').textContent = m.cadenceVar != null ? Math.round(m.cadenceVar * 100) + '%' : '--';
    // Even with no sensor (desktop, sensors refused) the phone says it is alive: silence must mean silence.
    t.ts = Date.now();
    enqueue(t);
    flushQueue();
  }

  // ── Outbox: SOS and water/food entries are kept on the phone until the server confirms ──
  // Each entry has its own id (the server stores it once, even if sent twice) and the time it happened.
  const OUTBOX_KEY = 'orbit-outbox';
  let outbox = (() => { try { return JSON.parse(localStorage.getItem(OUTBOX_KEY)) || []; } catch { return []; } })();
  const saveOutbox = () => { try { localStorage.setItem(OUTBOX_KEY, JSON.stringify(outbox)); } catch { /* full */ } };
  const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
  const outboxDone = {}; // kind → callback with the server's answer
  /** Queue and try now. Resolves true if the server confirmed it right away. */
  async function outboxSend(path, body, kind) {
    const item = { id: newId(), path, kind, body: { ...body, clientId: undefined, ts: Date.now() } };
    item.body.clientId = item.id;
    outbox.push(item);
    saveOutbox();
    await flushOutbox();
    return !outbox.some((x) => x.id === item.id);
  }
  let outboxBusy = false;
  async function flushOutbox() {
    if (outboxBusy || !outbox.length) return;
    outboxBusy = true;
    try {
      // SOS first, then in order.
      outbox.sort((a, b) => (b.kind === 'sos') - (a.kind === 'sos') || a.body.ts - b.body.ts);
      while (outbox.length) {
        const item = outbox[0];
        try {
          const r = await api(item.path, { method: 'POST', body: item.body });
          outbox.shift(); saveOutbox();
          outboxDone[item.kind]?.(r, item);
        } catch (err) {
          if (err.status && err.status >= 400 && err.status < 500 && err.status !== 401) { outbox.shift(); saveOutbox(); continue; } // rejected: don't retry forever
          break; // no network: try again later
        }
      }
    } finally { outboxBusy = false; renderOutbox(); }
  }
  function renderOutbox() {
    const sosWaiting = outbox.some((x) => x.kind === 'sos');
    $('sos-wait').hidden = !sosWaiting;
    if (!sosWaiting && sosPending.shown) { sosPending.shown = false; toast('SOS reçu. QrX16 arrive.'); }
  }
  function sosPending() {
    sosPending.shown = true;
    renderOutbox();
    const sms = $('sos-sms');
    if (cfg?.basePhone) {
      const where = position ? ` Position ${position.lat.toFixed(5)}, ${position.lon.toFixed(5)}.` : '';
      sms.href = `sms:${cfg.basePhone}?&body=${encodeURIComponent(`SOS ORBIT - Stéphane a besoin d'aide.${where}`)}`;
      sms.hidden = false;
    } else sms.hidden = true;
    vibrate([500, 200, 500]);
  }
  setInterval(flushOutbox, 10000);
  window.addEventListener('online', flushOutbox);

  // ── Offline queue: readings wait on the phone until the base station confirms them ──
  const QUEUE_KEY = 'orbit-queue', QUEUE_MAX = 1500;
  let queue = (() => { try { return JSON.parse(localStorage.getItem(QUEUE_KEY)) || []; } catch { return []; } })();
  const saveQueue = () => { try { localStorage.setItem(QUEUE_KEY, JSON.stringify(queue)); } catch { /* storage full */ } };
  function enqueue(t) {
    queue.push(t);
    // Hours offline: drop the oldest plain motion readings first; keep reaction tests and pulses.
    if (queue.length > QUEUE_MAX) {
      const i = queue.findIndex((x) => x.reactionMs == null && x.heartRate == null);
      queue.splice(i >= 0 ? i : 0, 1);
    }
    saveQueue();
    renderQueue();
  }
  function renderQueue() {
    const el = $('v-queued');
    if (el) el.textContent = String(queue.length);
    $('conn').title = queue.length > 1 ? `${queue.length} mesures en attente de réseau` : '';
  }
  let flushing = false;
  function flushQueue() {
    if (flushing || !socket?.connected || !queue.length) return;
    flushing = true;
    const batch = queue.slice(0, 100);
    socket.timeout(10000).emit('telemetry:batch', batch, (err, r) => {
      flushing = false;
      if (err || !r || r.error) return; // still offline: keep them
      queue = queue.slice(batch.length);
      saveQueue();
      sentCount += r.saved;
      $('v-sent').textContent = String(sentCount);
      renderQueue();
      if (queue.length) flushQueue();
    });
  }

  // ── Hidden reaction test ──────────────────────────────────────
  let reactionResolve = null;
  function reactionTest() {
    if (reactionResolve || !$('prompt').hidden) return Promise.resolve(null);
    return new Promise((resolve) => {
      reactionResolve = resolve;
      const screen = $('reaction'), target = $('reaction-target'), msg = $('reaction-msg');
      screen.hidden = false;
      target.hidden = true;
      msg.textContent = 'Touchez le soleil dès qu’il se lève';
      let shownAt = 0;
      const delay = 900 + Math.random() * 1800;
      const timer = setTimeout(() => {
        // Place the sun in the free space above or below the instructions, never on them.
        const SIZE = 104, PAD = 16, GAP = 24;
        const text = msg.parentElement.querySelector('.eyebrow').getBoundingClientRect();
        const textBottom = msg.getBoundingClientRect().bottom;
        const above = [PAD, text.top - GAP - SIZE];
        const below = [textBottom + GAP, window.innerHeight - PAD - SIZE];
        const zones = [above, below].filter(([a, b]) => b >= a);
        const [lo, hi] = zones.length ? zones[Math.floor(Math.random() * zones.length)] : [PAD, PAD];
        target.style.top = lo + Math.random() * (hi - lo) + 'px';
        target.style.left = PAD + Math.random() * Math.max(0, window.innerWidth - 2 * PAD - SIZE) + 'px';
        target.hidden = false;
        shownAt = performance.now();
      }, delay);

      const finish = (ms) => {
        clearTimeout(timer);
        screen.onpointerdown = null;
        target.onpointerdown = null;
        screen.hidden = true;
        reactionResolve = null;
        resolve(ms);
      };
      target.onpointerdown = (e) => {
        e.stopPropagation();
        const ms = Math.round(performance.now() - shownAt);
        // Over 5 s is a distraction, not a measure of lucidity: not recorded, he redoes it.
        if (ms > 5000) { toast(`${ms} ms : sans doute une distraction. Refaites le test.`); finish(null); return; }
        lastReactionAt = Date.now();
        pendingReactionMs = ms;
        $('v-reaction').textContent = ms;
        toast(`${ms} ms. Noté.`);
        finish(ms);
      };
      screen.onpointerdown = () => {
        if (!shownAt) { msg.textContent = 'Trop tôt. Attendez le soleil.'; vibrate(60); }
      };
    });
  }
  // ── In the pocket: the browser stops the app when the screen locks, so the phone tells base first.
  // Base then expects a longer silence (30 min at camp, 10 min on the trail) instead of opening an incident.
  // On the trail the screen is kept on (Wake Lock) so the walk keeps being watched.
  let onTrail = false, wake = null;
  async function keepAwake(on) {
    try {
      if (on && !wake && 'wakeLock' in navigator && document.visibilityState === 'visible') { wake = await navigator.wakeLock.request('screen'); wake.onrelease = () => { wake = null; }; }
      if (!on && wake) { await wake.release(); wake = null; }
    } catch { /* not supported, or refused by the browser */ }
  }
  document.addEventListener('visibilitychange', () => {
    const off = document.visibilityState === 'hidden';
    if (key) fetch('/api/explorer/screen', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json', 'x-explorer-token': key }, body: JSON.stringify({ off }) }).catch(() => {});
    if (!off) void keepAwake(onTrail);
  });
  // Run it when he comes back to the app (the "unlock"), if the last one is old.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !$('app').hidden && Date.now() - lastReactionAt > REACTION_EVERY_MS) {
      void reactionTest();
    }
  });

  // ── « Ça va ? » prompt with voice answer ──────────────────────
  let promptTimer = null, recognizer = null;
  let promptRepeat = null;
  function showPrompt(p) {
    if (reactionResolve) { $('reaction').hidden = true; reactionResolve(null); reactionResolve = null; }
    const el = $('prompt');
    el.hidden = false;
    vibrate([400, 200, 400, 200, 400]);
    say('ask');
    // timeoutS null = base station is just checking on him (no alarm clock running).
    const until = p.timeoutS == null ? null : Date.now() + p.timeoutS * 1000;
    clearInterval(promptTimer);
    const tick = () => {
      if (until === null) { $('prompt-timer').textContent = 'La base prend de vos nouvelles'; return; }
      const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      $('prompt-timer').textContent = left ? `La base sera alertée dans ${left} s` : 'La base a été alertée';
    };
    tick();
    promptTimer = setInterval(tick, 1000);
    setTimeout(listen, 1800); // after the voice finishes
    // Wind, a pocket: ask again aloud after 30 s if he has not answered.
    clearTimeout(promptRepeat);
    promptRepeat = setTimeout(() => { if (!$('prompt').hidden) { vibrate([400, 200, 400]); say('ask'); setTimeout(listen, 1800); } }, 30_000);
  }
  function hidePrompt() {
    $('prompt').hidden = true;
    clearInterval(promptTimer);
    try { recognizer?.abort(); } catch { /* ignore */ }
    recognizer = null;
  }
  function listen() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR || $('prompt').hidden) return;
    recognizer = new SR();
    recognizer.lang = lang === 'fr' ? 'fr-FR' : 'en-US';
    recognizer.interimResults = true;
    recognizer.continuous = true;
    recognizer.onresult = (e) => {
      const said = Array.from(e.results).map((r) => r[0].transcript).join(' ').toLowerCase();
      $('prompt-heard').textContent = `Entendu : « ${said} »`;
      if (/(ça|ca|sa) va|oui|je vais bien|\bok\b|okay|yes|fine|i'?m good|all good/.test(said)) answerOk('voice');
    };
    recognizer.onend = () => { if (!$('prompt').hidden && recognizer) setTimeout(listen, 300); };
    try { recognizer.start(); } catch { /* already started */ }
  }
  function answerOk(how) {
    hidePrompt();
    socket.emit('explorer:ok', () => {});
    say('thanks');
    toast(how === 'voice' ? 'Bien entendu. La base est prévenue.' : 'La base sait que ça va.');
  }
  $('prompt-ok').onclick = () => answerOk('tap');
  // With gloves, any tap on the question screen means « ça va »: no need to hit the button.
  $('prompt').addEventListener('click', (e) => { if (!$('prompt').hidden && !e.target.closest('#prompt-ok')) answerOk('tap'); });

  // ── SOS: hold 2 s ─────────────────────────────────────────────
  let sosTimer = null;
  const sos = $('sos-btn');
  sos.addEventListener('pointerdown', () => {
    sos.classList.add('holding');
    vibrate(80);
    sosTimer = setTimeout(async () => {
      sos.classList.remove('holding');
      vibrate([300, 100, 300, 100, 300]);
      say('sos');
      const sent = await outboxSend('/sos', position ? { lat: position.lat, lon: position.lon } : {}, 'sos');
      if (sent) toast('SOS envoyé. QrX16 arrive. La base est alertée.');
      else sosPending();
    }, 2000);
  });
  const cancelSos = () => { clearTimeout(sosTimer); sos.classList.remove('holding'); };
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => sos.addEventListener(ev, cancelSos));

  // ── Status bar ────────────────────────────────────────────────
  let lastLevel = 'ok', lastState = null;
  function renderState(s) {
    const dot = $('status-dot');
    dot.className = 'status-score lvl-' + s.level;
    $('score').textContent = s.score;
    if (s.fuel) renderFuel(s.fuel);
    if (s.supplies) renderSupStatus(s.supplies, s.fuel);
    const bar = $('score-bar');
    if (!bar.children.length) bar.innerHTML = '<i></i>'.repeat(20);
    bar.className = 'score-bar lvl-' + s.level;
    Array.from(bar.children).forEach((seg, i) => seg.classList.toggle('on', i < Math.round(s.score / 5)));
    const titles = { ok: 'Tout va bien', watch: 'Ralentissez', danger: 'Stop. Reposez-vous.' };
    lastState = s;
    const redBanner = !$('banner').hidden && $('banner').classList.contains('danger');
    $('status-title').textContent = !s.lastSeen ? 'Prêt' : s.held ? 'Reposez-vous' : (redBanner && s.level === 'ok') ? 'Attention' : titles[s.level];
    $('status-sub').textContent = (s.demoData ? '[démo] ' : '') + (s.held ? s.held : s.factors.length ? s.factors.map((f) => f.detail).join(' · ') : 'Tous les signaux sont normaux');
    $('factors').innerHTML = s.factors.length
      ? s.factors.map((f) => `<li><span>${esc(f.detail)}</span><b>−${f.penalty}</b></li>`).join('')
      : '<li class="muted">Rien. Tous les signaux sont normaux.</li>';
    renderWhy(s);
    if (s.level !== lastLevel && s.level === 'danger') vibrate([200, 100, 200]);
    lastLevel = s.level;
  }

  // ── Why the score is what it is, and what changed it ───────────
  const WHY = {
    immobile: 'Immobile', gait: 'Marche irrégulière', reaction: 'Réflexes plus lents que d’habitude',
    heat: 'Chaleur', pulse: 'Pouls', tasks: 'Routines du camp en retard', water: 'Eau', food: 'Nourriture',
    silence: 'Plus de signal de ce téléphone',
  };
  let prevFactors = null, prevScore = null;
  const whyLog = [];
  function renderWhy(s) {
    $('why-score').textContent = s.score;
    $('why-now').innerHTML = s.factors.length
      ? s.factors.map((f) => `<li><b class="mono">−${f.penalty}</b><span><strong>${esc(WHY[f.key] || f.key)}</strong> ${esc(f.detail)}</span></li>`).join('')
      : '<li class="muted">Rien ne le fait baisser. 100 veut dire que tous les signaux sont normaux.</li>';
    const now = Object.fromEntries(s.factors.map((f) => [f.key, f.penalty]));
    if (prevFactors && prevScore !== s.score) {
      // Only note real moves (≥ 3 points), not the minute-by-minute creep.
      const keys = new Set([...Object.keys(now), ...Object.keys(prevFactors)]);
      const moves = [];
      for (const k of keys) {
        const d = (prevFactors[k] || 0) - (now[k] || 0);
        if (Math.abs(d) >= 3) moves.push(`${d > 0 ? '+' : '−'}${Math.abs(d)} ${WHY[k] || k}${d > 0 ? ' (mieux)' : ''}`);
      }
      if (moves.length) {
        whyLog.unshift({ at: new Date(), from: prevScore, to: s.score, text: moves.join(', ') });
        whyLog.length = Math.min(whyLog.length, 5);
        $('why-log').innerHTML = whyLog.map((c) => `<li><span class="mono">${c.at.toTimeString().slice(0, 5)}</span> ${c.from} → <b>${c.to}</b>: ${esc(c.text)}</li>`).join('');
      }
    }
    prevFactors = now; prevScore = s.score;
  }

  // ── Where is camp? Distance, direction, and "I'm at camp" ─────
  const COMPASS = ['le nord', 'le nord-est', 'l’est', 'le sud-est', 'le sud', 'le sud-ouest', 'l’ouest', 'le nord-ouest'];
  function bearing(a, b) {
    const r = Math.PI / 180, y = Math.sin((b.lon - a.lon) * r) * Math.cos(b.lat * r);
    const x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lon - a.lon) * r);
    return (Math.atan2(y, x) / r + 360) % 360;
  }
  function renderCamp() {
    if (!cfg || !position) return;
    const d = metres(position, cfg.camp);
    const arrow = $('camp-arrow');
    if (d < 60) {
      $('camp-dist').textContent = 'Vous êtes au camp';
      $('camp-dir').textContent = $('set-demo').checked ? 'Démo : votre point de départ compte comme le camp du Namib' : 'À moins de 60 m du camp de base';
      arrow.style.transform = 'none'; arrow.classList.add('home');
      return;
    }
    const b = bearing(position, cfg.camp);
    arrow.classList.remove('home');
    arrow.style.transform = `rotate(${b}deg)`;
    $('camp-dist').textContent = fmtDist(d);
    $('camp-dir').textContent = `Direction ${COMPASS[Math.round(b / 45) % 8]} (flèche : le nord est en haut)`;
  }
  $('camp-here').onclick = async () => {
    if (!position) return toast('En attente du GPS.');
    if ($('set-demo').checked) {
      // Demo: the Namib camp is virtual, so re-anchor it on where you stand now.
      if (lastReal) setOrigin({ ...lastReal });
      position = { ...cfg.camp };
      updateMeOnMap(); renderCamp();
      return toast('Camp placé là où vous êtes (démo).');
    }
    try {
      const r = await api('/camp', { method: 'POST', body: { lat: position.lat, lon: position.lon } });
      if (r.pending) return toast('Demande envoyée à la base pour déplacer le camp ici. Il bougera une fois validé.');
      cfg.camp = r.camp; cfg.helipad = r.helipad;
      store.set('cfg', cfg);
      moveCampOnMap(); renderCamp();
      toast('Le camp de base est maintenant ici. Le rover et les robots s’y garent.');
    } catch (err) { toast(err.message); }
  };

  // Warnings that only make sense away from camp. The server may still hold an older position,
  // so the phone checks its own: no "turn back" while it says "you are at camp".
  const TRAIL_ONLY = new Set(['waterReturn', 'packDry', 'packNoFood']);
  const phoneAtCamp = () => !!(cfg && position && metres(position, cfg.camp) < 60);
  function showBanner(text, danger = false, ms = 12000) {
    const b = $('banner');
    b.textContent = text;
    b.className = 'banner' + (danger ? ' danger' : '');
    b.hidden = false;
    if (danger && $('status-title').textContent === 'Tout va bien') $('status-title').textContent = 'Attention';
    clearTimeout(showBanner.t);
    showBanner.t = setTimeout(() => { b.hidden = true; if (lastState) renderState(lastState); }, ms);
  }

  // ── Cockpit ───────────────────────────────────────────────────
  let map = null, meMarker = null, qrxMarker = null;
  const ICONS = {
    tent: '<path d="M2 20h20M12 4L3 20M12 4l9 16M12 13l-3 7M12 13l3 7"/>',
    heli: '<path d="M4 5h16M12 5v3"/><path d="M6 13c0-2.5 2.2-4.5 5-4.5s5 2 5 4.5-2.2 3.5-5 3.5-5-1-5-3.5z"/><path d="M16 12.5h5M21 10.5v4M8 19.5h8M10 17v2.5M14 17v2.5"/>',
    rover: '<path d="M4 9h16v6H4zM12 9V5.5M10 5.5h4"/><circle cx="7.5" cy="17.5" r="2"/><circle cx="16.5" cy="17.5" r="2"/>',
    me: '<circle cx="12" cy="12" r="3" fill="currentColor"/>',
  };
  const pin = (name, cls = '') => L.divIcon({ className: '', html: `<div class="pin ${cls}"><svg viewBox="0 0 24 24">${ICONS[name]}</svg></div>`, iconSize: [30, 30], iconAnchor: [15, 15] });

  // Scroll moves the page, not the map. Click the map to let the wheel zoom it,
  // until the pointer leaves the map again.
  function tameScrollZoom(m) {
    const el = m.getContainer();
    m.on('click', () => { m.scrollWheelZoom.enable(); el.classList.add('zoom-armed'); });
    el.addEventListener('mouseleave', () => { m.scrollWheelZoom.disable(); el.classList.remove('zoom-armed'); });
  }

  function initMap() {
    if (typeof L === 'undefined') { $('map').textContent = 'La carte a besoin de réseau'; return; }
    map = L.map('map', { zoomControl: false, attributionControl: true, scrollWheelZoom: false }).setView([cfg.camp.lat, cfg.camp.lon], 14);
    tameScrollZoom(map);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, crossOrigin: true, attribution: '&copy; contributeurs OpenStreetMap' }).addTo(map);
    campMarker = L.marker([cfg.camp.lat, cfg.camp.lon], { icon: pin('tent'), keyboard: false, title: 'Camp de base', alt: 'Camp de base' }).addTo(map);
    heliMarker = L.marker([cfg.helipad.lat, cfg.helipad.lon], { icon: pin('heli'), keyboard: false, title: 'Zone d’atterrissage', alt: 'Zone d’atterrissage' }).addTo(map);
  }
  let campMarker = null, heliMarker = null;
  function moveCampOnMap() {
    campMarker?.setLatLng([cfg.camp.lat, cfg.camp.lon]);
    heliMarker?.setLatLng([cfg.helipad.lat, cfg.helipad.lon]);
  }
  function updateMeOnMap() {
    if (!map || !position) return;
    const ll = [position.lat, position.lon];
    if (!meMarker) { meMarker = L.marker(ll, { icon: pin('me', 'me'), zIndexOffset: 1000, keyboard: false, title: 'Vous', alt: 'Vous' }).addTo(map); map.setView(ll, 14); }
    else meMarker.setLatLng(ll);
  }
  // ── Vehicles on their way: rover and helicopter, on the map and in the "coming" panel ──
  const vehicles = {}, vMarkers = {}, vLines = {};
  let delivery = null;
  const SPEED = { QrX16: 65, HELI: 330 }; // m/s in the simulation
  // Robots in action (robots.js): QrX16 on the dunes strip, CH2019 on its camp round.
  const bots = { guard: null, sighting: null, hornAt: 0 };
  const drawBots = OrbitRobots.mount($('robots-live'));
  function renderBots() {
    drawBots(
      OrbitRobots.roverStory({ rover: vehicles.QrX16, camp: cfg?.camp, me: position, delivery, phase: rescuePhase, hornAt: bots.hornAt }),
      OrbitRobots.guardStory({ guard: bots.guard, camp: cfg?.camp, sighting: bots.sighting }));
  }
  setInterval(renderBots, 5000);
  function updateRobot(r) {
    if (r.id === 'CH2019') { bots.guard = r; renderBots(); }
    if (r.id !== 'QrX16' && r.id !== 'HELI') return;
    vehicles[r.id] = r;
    if (map) {
      const ll = [r.lat, r.lon];
      if (!vMarkers[r.id]) vMarkers[r.id] = L.marker(ll, { icon: pin(r.id === 'HELI' ? 'heli' : 'rover', 'robot'), zIndexOffset: 900, keyboard: false, title: r.id === 'HELI' ? 'Hélicoptère' : r.id, alt: r.id === 'HELI' ? 'Hélicoptère' : r.id }).addTo(map);
      else vMarkers[r.id].setLatLng(ll);
      if (r.id === 'QrX16') qrxMarker = vMarkers[r.id];
      if (!vLines[r.id]) vLines[r.id] = L.polyline([], { color: '#a3231a', weight: 2.5, dashArray: '6 6' }).addTo(map);
      vLines[r.id].setLatLngs(r.status === 'en_route' && r.target_lat != null ? [ll, [r.target_lat, r.target_lon]] : []);
    }
    renderInbound();
    renderBots();
  }
  function renderInbound() {
    const rows = [];
    for (const r of Object.values(vehicles)) {
      if (r.status !== 'en_route' || r.target_lat == null) continue;
      const left = metres(r, { lat: r.target_lat, lon: r.target_lon });
      const sec = left / (SPEED[r.id] || 65);
      const eta = sec < 60 ? '< 1 min' : `~${Math.round(sec / 60)} min`;
      let k, title, what;
      if (r.id === 'HELI') { k = 'heli'; title = 'L’hélicoptère arrive'; what = 'En vol vers la zone d’atterrissage'; }
      else if (rescuePhase === 'returning') { k = 'rescue'; title = 'QrX16 · vous êtes à bord'; what = 'Il vous ramène au camp'; }
      else if (rescuePhase === 'dispatched') { k = 'rescue'; title = 'QrX16 vient vous chercher'; what = 'Restez où vous êtes, à l’ombre'; }
      else if (delivery?.leg === 'out') { k = 'supply'; title = 'QrX16 apporte des réserves'; what = 'Restez où vous êtes'; }
      else if (delivery?.leg === 'back') { k = 'back'; title = 'QrX16 rentre'; what = 'Réserves livrées, retour au camp'; }
      else { k = 'move'; title = 'QrX16 en mouvement'; what = 'Il traverse le secteur'; }
      rows.push(`<div class="inb" data-k="${k}"><svg viewBox="0 0 24 24">${ICONS[r.id === 'HELI' ? 'heli' : 'rover']}</svg>
        <div class="t"><strong>${title}</strong><span>${what} · encore ${fmtDist(left)}</span></div>
        <div class="eta"><b class="mono">${eta}</b><small>arrivée</small></div></div>`);
    }
    $('inbound').innerHTML = rows.join('');
    $('inbound').hidden = !rows.length;
  }

  async function loadWeather() {
    const w = await api('/weather');
    $('wx-temp').textContent = w.temperatureC.toFixed(0);
    $('wx-hi').textContent = w.heatIndexC.toFixed(0);
    $('wx-rh').textContent = w.humidity.toFixed(0);
    $('wx-wind').textContent = w.windKmh.toFixed(0);
  }
  async function loadVerdict() {
    if (!tripId) return;
    const v = await api(`/trips/${tripId}/verdict`);
    const el = $('verdict');
    el.className = 'verdict ' + v.verdict;
    $('verdict-word').textContent = { GO: 'GO', WAIT: 'ATTENDRE', 'NO-GO': 'NO-GO' }[v.verdict] || v.verdict;
    $('verdict-sub').textContent = { GO: 'Vous pouvez partir.', WAIT: 'Vous pouvez partir, mais mieux vaut attendre :', 'NO-GO': 'Ne partez pas encore. À régler d’abord :' }[v.verdict] || '';
    const checks = v.checks || [];
    const bad = checks.filter((c) => c.level !== 'ok').sort((x, y) => (x.level === 'nogo' ? 0 : 1) - (y.level === 'nogo' ? 0 : 1));
    const good = checks.filter((c) => c.level === 'ok');
    $('verdict-reasons').innerHTML = bad.map((c) => `<li data-l="${c.level}"><b>${esc(c.label)}</b> ${esc(c.detail)}</li>`).join('')
      + (good.length ? `<li class="v-pass" title="${esc(good.map((c) => c.label + ': ' + c.detail).join('\n'))}"><b>Validé</b> ${good.map((c) => esc(c.label)).join(' · ')}</li>` : '');
    $('verdict-pack').hidden = true || !bad.some((c) => ['pack', 'batteries', 'stock'].includes(c.key));
  }
  let verdictT = null;
  function verdictSoon() { if (verdictT) return; verdictT = setTimeout(() => { verdictT = null; loadVerdict().catch(() => {}); }, 2000); } // at most every 2 s
  $('verdict-pack').onclick = () => document.querySelector('[data-tab="pack"]').click();

  // ── Water & food ──────────────────────────────────────────────
  const litres = (ml) => (ml / 1000).toFixed(1).replace('.', ',');
  const agoMin = (m) => (m == null ? 'rien encore aujourd’hui' : m < 1 ? 'à l’instant' : m < 60 ? `il y a ${m} min` : `il y a ${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`);
  const TAGS = { ok: 'OK', low: 'Bas', dry: 'Manque', over: 'Trop', empty: 'Vide' };
  // Bar = what he logged against today's goal; tick = what his body has used so far.
  function bar(id, have, goal, used) {
    const max = Math.max(have, goal, used, 1);
    $(id + '-bar').style.width = (100 * have / max) + '%';
    $(id + '-mark').style.left = (100 * used / max) + '%';
  }
  function renderFuel(f) {
    const w = f.water, d = f.food;
    $('fw-drunk').textContent = litres(w.drunkMl);
    const goalL = Math.round(w.goalMl / 500) * 500; // an estimate: to the half-litre
    if (renderFuel.goal && goalL !== renderFuel.goal) renderFuel.goalWas = renderFuel.goal;
    renderFuel.goal = goalL;
    $('fw-goal').textContent = litres(goalL);
    bar('fw', w.drunkMl, w.goalMl, w.needMl);
    $('fw').dataset.s = w.status; $('fw-tag').textContent = TAGS[w.status];
    $('fw-note').textContent = `Le corps a utilisé environ ${litres(w.needMl)} L · dernière boisson ${agoMin(w.lastDrinkMin)} · par cette chaleur, buvez toutes les ${w.everyMin} min` + (w.lastHourMl ? ` · ${litres(w.lastHourMl)} L cette heure-ci` : '')
      + (renderFuel.goalWas ? ` · objectif passé de ${litres(renderFuel.goalWas)} à ${litres(goalL)} L : il suit la chaleur du jour et la marche` : '');
    $('ff-eaten').textContent = d.eatenKcal;
    $('ff-goal').textContent = Math.round(d.goalKcal / 100) * 100;
    bar('ff', d.eatenKcal, d.goalKcal, d.needKcal);
    $('ff').dataset.s = d.status; $('ff-tag').textContent = TAGS[d.status];
    $('ff-note').textContent = `Le corps a utilisé environ ${d.needKcal} kcal · dernier repas ${agoMin(d.lastMealMin)} · ${f.km.toFixed(1).replace('.', ',')} km marchés aujourd’hui${f.kmDemo ? ' [démo : simulateur de la base]' : ''}`;
    const a = f.advice.find((x) => x.severity === 'warning') || f.advice[0];
    $('fuel-advice').hidden = !a;
    if (a) { $('fuel-advice').textContent = screenPhrase(a.key, a.params) || a.text; $('fuel-advice').dataset.s = a.severity; }
  }
  document.querySelectorAll('[data-in]').forEach((b) => b.onclick = async () => {
    b.disabled = true;
    try {
      const what = b.dataset.in === 'water' ? `${b.dataset.amt >= 1000 ? litres(b.dataset.amt) + ' L' : b.dataset.amt + ' ml'} d’eau` : b.dataset.in === 'salts' ? 'un sachet de sels' : (b.dataset.amt >= 700 ? 'un repas' : 'un en-cas');
      const sent = await outboxSend('/intake', { kind: b.dataset.in, amount: +b.dataset.amt }, 'intake');
      toast(sent ? `Noté : ${what}.` : `Noté sur le téléphone : ${what}. La base le recevra dès qu’il y aura du réseau.`);
    } finally { b.disabled = false; }
  });
  outboxDone.intake = (r) => { if (r?.fuel) renderFuel(r.fuel); loadSupplies(); };
  $('fuel-undo').onclick = async () => {
    // Not sent yet? Just drop it from the phone.
    const i = outbox.map((x) => x.kind).lastIndexOf('intake');
    if (i >= 0) { outbox.splice(i, 1); saveOutbox(); return toast('Dernière saisie supprimée (elle n’avait pas encore été envoyée).'); }
    const r = await api('/intake/last', { method: 'DELETE' });
    renderFuel(r.fuel); loadSupplies();
    toast(r.removed ? 'Dernière saisie supprimée.' : 'Rien à annuler.');
  };
  $('test-btn').onclick = () => void reactionTest();

  // ── Supplies: pack, camp store, water sources ─────────────────
  const STEP = { L: 0.5, kcal: 250, 'h of burn': 0.5, '%': 10 };
  const fmtQty = (v, u) => (u === 'kcal' ? Math.round(v) : u === 'L' || u === 'h of burn' ? (+v).toFixed(1) : Math.round(v));
  let supRows = [], supRowHtml = null, powerV = null, packP = null;
  function renderSupStatus(st, fuel) {
    if (st.outlook) $('outlook').innerHTML = OrbitMission.outlookHtml(st.outlook);
    if (fuel) { const sta = Math.round(100 - 100 * (fuel.fatigue ?? 0)); $('ss-stamina').textContent = sta + '%'; $('ss-stamina').dataset.s = sta < 40 ? 'alarm' : sta < 65 ? 'warning' : ''; }
    $('ss-water').textContent = st.waterDays; $('ss-water').dataset.s = st.waterDays < 0.5 ? 'alarm' : st.waterDays < 2 ? 'warning' : '';
    $('ss-food').textContent = st.foodDays; $('ss-food').dataset.s = st.foodDays < 1 ? 'alarm' : st.foodDays < 3 ? 'warning' : '';
    $('ss-fire').textContent = st.canMakeFire ? 'Oui' : 'Non'; $('ss-fire').dataset.s = st.canMakeFire ? '' : 'alarm';
    const order = { alarm: 0, warning: 1, info: 2 };
    const sc = [...st.scenarios].sort((a, b) => order[a.severity] - order[b.severity]);
    $('sup-scen').innerHTML = sc.length
      ? sc.map((x) => `<li data-s="${x.severity}"><strong>${esc(x.title)}</strong><span>${esc(x.text)}</span><em>${esc(x.action)}</em></li>`).join('')
      : `<li><span>Les réserves suffisent pour l’instant.${st.nearestSource ? ` Point d’eau le plus proche : ${esc(st.nearestSource.name)}, ${st.nearestSource.km} km.` : ''}</span></li>`;
    $('sup-refill').disabled = !st.atCamp;
    $('sup-refill').textContent = st.atCamp ? 'Remplir le sac au camp' : 'Remplir le sac (seulement au camp)';
    const top = sc.find((x) => x.severity !== 'info');
    $('sup-top').hidden = !top;
    if (top) { $('sup-top').textContent = `${top.title}. ${top.action}`; $('sup-top').dataset.s = top.severity; }
  }
  $('sup-top').onclick = () => document.querySelector('[data-tab="pack"]').click();
  const SUP_ICON = {
    water_pack: '<path d="M9 3h6M10 3v3.5C7.5 7.5 7 9 7 11v8.5A1.5 1.5 0 0 0 8.5 21h7a1.5 1.5 0 0 0 1.5-1.5V11c0-2-.5-3.5-3-4.5V3"/><path d="M7 13h10"/>',
    water_camp: '<rect x="4" y="6" width="16" height="14" rx="2"/><path d="M8 6V4h8v2M4 11h16M12 14.5c-1 1.2-1.5 2-1.5 2.6a1.5 1.5 0 0 0 3 0c0-.6-.5-1.4-1.5-2.6z"/>',
    food_pack: '<rect x="6" y="5" width="12" height="16" rx="1.5"/><path d="M6 9h12M6 17h12M9 13h6"/>',
    food_camp: '<path d="M6 7l1.5-3h9L18 7M5 7h14l-1 13.5H6z"/><path d="M9 11h6M9 15h6"/>',
    gas_hours: '<path d="M9 3h6v3H9zM7.5 9a2 2 0 0 1 2-3h5a2 2 0 0 1 2 3v10.5A1.5 1.5 0 0 1 15 21H9a1.5 1.5 0 0 1-1.5-1.5z"/><path d="M12 11.5c-1.3 1.5-2 2.6-2 3.5a2 2 0 0 0 4 0c0-.9-.7-2-2-3.5z"/>',
    wood_dry: '<path d="M3 17l14-6M7 20l14-6"/><circle cx="4.5" cy="16.5" r="1.8"/><circle cx="8.5" cy="19.5" r="1.8"/><path d="M12 3c-1.5 2-2.2 3.3-2.2 4.4a2.2 2.2 0 0 0 4.4 0C14.2 6.3 13.5 5 12 3z"/>',
    fire_starters: '<path d="M8 21L16 9"/><path d="M17.5 3.5c-1.6 1.6-2.4 2.8-2.4 3.9a2.4 2.4 0 0 0 4.8 0c0-1.1-.8-2.3-2.4-3.9z"/>',
    purif_tabs: '<rect x="3.5" y="8.5" width="17" height="7" rx="3.5" transform="rotate(-35 12 12)"/><path d="M9.6 8.6l4.8 6.8"/>',
    salts: '<path d="M6 4h12v16H6z"/><path d="M6 8h12M9 4V2.5M15 4V2.5M10 13h4M12 11v4"/>',
    first_aid: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V4.5h6V7M12 10.5v6M9 13.5h6"/>',
  };
  const supSvg = (k) => `<svg class="dev-ic" viewBox="0 0 24 24" aria-hidden="true">${SUP_ICON[k] || SUP_ICON.food_pack}</svg>`;
  function renderSupplies(d) {
    supRows = d.items;
    const row = (it) => `<li class="${it.qty <= 0 ? 'zero' : ''}">${supSvg(it.key)}<span class="n">${esc(it.name)}</span>
      <button class="chip" data-sup="${it.key}" data-d="-1" aria-label="Moins : ${esc(it.name)}">−</button>
      <b class="q mono">${fmtQty(it.qty, it.unit)}<small>${esc(it.unit)}</small></b>
      <button class="chip" data-sup="${it.key}" data-d="1" aria-label="Plus : ${esc(it.name)}">+</button></li>`;
    supRowHtml = row;
    renderCats();
    $('sup-src').innerHTML = d.sources.map((w) => `<li><svg class="dev-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3s-6 7-6 11a6 6 0 0 0 12 0c0-4-6-11-6-11z"/>${w.status === 'dry' ? '<path d="M5 5l14 14"/>' : ''}</svg><span class="n">${esc(w.name)}<br><small class="fine">${w.treated ? 'Potable' : 'À traiter avant de boire'}${w.note ? ' · ' + esc(w.note) : ''}</small></span>
      <b class="q">${w.status === 'dry' ? 'À sec' : w.status === 'ok' ? 'Il y a de l’eau' : 'Non vérifié'}</b>
      <button class="chip" data-src="${w.id}" data-st="${w.status === 'dry' ? 'ok' : 'dry'}">${w.status === 'dry' ? 'Il y a de l’eau' : 'Marquer à sec'}</button></li>`).join('');
    if (d.status) renderSupStatus(d.status, null);
  }
  async function loadSupplies() { try { renderSupplies(await api('/supplies')); } catch { /* offline: keep what is shown */ } }
  $('tab-pack').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-sup],[data-src]');
    if (!b) return;
    b.disabled = true;
    try {
      if (b.dataset.sup) {
        const it = supRows.find((x) => x.key === b.dataset.sup);
        await api('/supplies/' + it.key, { method: 'PATCH', body: { delta: +b.dataset.d * (STEP[it.unit] ?? 1) } });
      } else {
        await api('/water-sources/' + b.dataset.src, { method: 'PATCH', body: { status: b.dataset.st } });
      }
      await loadSupplies();
    } catch (err) { toast(err.message); } finally { b.disabled = false; }
  });
  $('sup-refill').onclick = async () => {
    try { await api('/supplies/refill', { method: 'POST', body: {} }); toast('Sac rempli avec les réserves du camp.'); await loadSupplies(); }
    catch (err) { toast(err.message); }
  };

  // ── Power: one big bank charges every device ──────────────────
  // Line drawings of each device, and a battery glyph that fills up (bolt while charging).
  const DEV_ICON = {
    phone: '<rect x="7" y="2.5" width="10" height="19" rx="2"/><path d="M10.5 5h3M11 18.5h2"/>',
    radio: '<rect x="6" y="8" width="12" height="13.5" rx="1.5"/><path d="M8 8l-1-5.5M9 12h6M9 15h6M9 18h3"/>',
    satphone: '<rect x="7" y="9" width="10" height="12.5" rx="1.5"/><path d="M14 9V2.5M9.5 12.5h5v3h-5zM10 18.5h.01M12 18.5h.01M14 18.5h.01"/>',
    beacon: '<rect x="7.5" y="9" width="9" height="12.5" rx="1.5"/><path d="M12 9V6M9 3.5a4.5 4.5 0 0 1 6 0M10.5 5.2a2 2 0 0 1 3 0M10 15h4"/>',
    headlamp: '<path d="M3 12c0-4 4-6 9-6s9 2 9 6"/><rect x="9" y="9.5" width="6" height="5" rx="1"/><path d="M12 15v2M8 19l1.5-2M16 19l-1.5-2"/>',
    remote: '<rect x="8" y="3" width="8" height="18.5" rx="2"/><circle cx="12" cy="9" r="2"/><path d="M10.5 14h3M10.5 17h3"/>',
    strap: '<path d="M3 12h3l2-4 3 8 2-5 1.5 1H21"/><path d="M5 7.5C7 5 9.5 4 12 4s5 1 7 3.5M5 16.5C7 19 9.5 20 12 20s5-1 7-3.5"/>',
    bank: '<rect x="4" y="4" width="16" height="16" rx="2.5"/><path d="M13 7.5l-4 5h4l-2 4"/>',
  };
  const devSvg = (id) => `<svg class="dev-ic" viewBox="0 0 24 24" aria-hidden="true">${DEV_ICON[id] || DEV_ICON.phone}</svg>`;
  const battSvg = (lvl, charging) => {
    const w = Math.max(0, Math.min(1, lvl)) * 30;
    return `<svg class="batt-ic ${lvl < 0.2 ? 'low' : lvl < 0.5 ? 'mid' : 'high'}" viewBox="0 0 40 20" aria-hidden="true">
      <rect x="1" y="2" width="34" height="16" rx="3" class="shell"/><rect x="36" y="7" width="3" height="6" rx="1" class="nub"/>
      <rect x="3" y="4" width="${w.toFixed(1)}" height="12" rx="1.5" class="fill"/>
      ${charging ? '<path d="M20 3.5l-6.5 7.5h5l-2.5 5.5 7-8h-5z" class="bolt"/>' : ''}</svg>`;
  };
  function renderPower(v) { powerV = v; renderCats(); if (typeof radioFollowPower === 'function') { radioFollowPower(); lampFollowPower(); satFollowPower(); bcnFollowPower(); renderRemote(); strapFollowPower(); } }
  function bankHtml(b, speed) {
    const pct = Math.round(b.level * 1000) / 10;
    return `<div class="bank"><div class="bank-top"><span class="bank-ic">${devSvg('bank')}${battSvg(b.level, false)}</span><span>Batterie externe</span><b class="mono">${pct.toFixed(1)}%</b></div>
      <div class="bank-bar"><i style="width:${pct}%" data-s="${pct < 20 ? 'low' : pct < 50 ? 'mid' : 'high'}"></i></div>
      <p class="fine">${Math.round(b.wh)} Wh restants sur ${b.capacity_wh}${b.drawW > 0 ? ` · fournit ${b.drawW.toFixed(0)} W, −${b.pctPerMin.toFixed(2)} % par min` : ' · rien en charge'} · simulé ${speed}× plus vite</p></div>`;
  }
  let packTimer = null; // pack list shows the same battery levels; refresh it at most every 5 s while charging
  const refreshPackSoon = () => { if (!packTimer) packTimer = setTimeout(() => { packTimer = null; loadPack().catch(() => {}); }, 5000); };
  async function loadPower() { try { renderPower(await api('/power')); } catch { /* offline */ } }
  // ── VHF radio: news bulletin (spoken) or music (generated on the phone, works with no signal) ──
  const radio = { station: null, ctx: null, master: null, noise: null, timer: null, eqTimer: null, step: 0 };
  const STATIONS = { news: { freq: '88.4', name: 'Radio Namib · Infos' }, music: { freq: '102.7', name: 'Désert FM · Musique' } };
  function openRadio() { $('radio').hidden = false; renderRadioBatt(); }
  $('radio-close').onclick = () => { $('radio').hidden = true; };
  $('radio').addEventListener('click', (e) => { if (e.target === $('radio')) $('radio').hidden = true; });
  function renderRadioBatt() {
    const d = powerV?.devices.find((x) => x.id === 'radio');
    if (!d) return;
    $('radio-batt').textContent = `Batterie ${Math.round(d.level * 100)} %` + (d.in_use ? ` · encore ${d.emptyInMin} min d’écoute` : '');
  }
  function audio() {
    if (!radio.ctx) {
      radio.ctx = new (window.AudioContext || window.webkitAudioContext)();
      radio.master = radio.ctx.createGain(); radio.master.gain.value = 0.5; radio.master.connect(radio.ctx.destination);
      radio.analyser = radio.ctx.createAnalyser(); radio.analyser.fftSize = 64; radio.master.connect(radio.analyser);
    }
    radio.ctx.resume();
    return radio.ctx;
  }
  function startStatic(level) { // soft radio hiss under the news
    const ctx = audio(), len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * 0.5;
    const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 0.7;
    const g = ctx.createGain(); g.gain.value = level;
    src.connect(f).connect(g).connect(radio.master); src.start();
    radio.noise = src;
  }
  // Music: a slow pentatonic tune over a soft bass, scheduled note by note.
  const SCALE = [220, 246.9, 277.2, 329.6, 370, 440, 493.9, 554.4, 659.3];
  function note(freq, at, dur, type, vol) {
    const ctx = radio.ctx, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(vol, at + 0.03); g.gain.exponentialRampToValueAtTime(0.001, at + dur);
    o.connect(g).connect(radio.master); o.start(at); o.stop(at + dur + 0.05);
  }
  function musicLoop() {
    const ctx = audio(), beat = 0.42; let t = ctx.currentTime + 0.05, i = radio.step, last = 4;
    radio.timer = setInterval(() => {
      while (t < ctx.currentTime + 0.5) {
        if (i % 8 === 0) note(SCALE[[0, 3, 5, 2][(i / 8) % 4]] / 2, t, beat * 7, 'sine', 0.22);   // bass, every bar
        if (Math.random() < 0.8) { last = Math.max(0, Math.min(SCALE.length - 1, last + [-2, -1, 1, 2, 0][Math.floor(Math.random() * 5)])); note(SCALE[last], t, beat * 1.8, 'triangle', 0.16); }
        if (i % 2 === 1) note(2200, t, 0.04, 'square', 0.015); // shaker
        t += beat; i++;
      }
      radio.step = i;
    }, 120);
  }
  async function newsText() {
    const w = await api('/weather').catch(() => null);
    const sup = (await api('/supplies').catch(() => null))?.status;
    const d = w?.daily?.[1];
    const lines = [
      'Ici Radio Namib, les nouvelles du désert.',
      w ? `Météo : ${Math.round(w.temperatureC)} degrés, ressenti ${Math.round(w.heatIndexC)}, vent ${Math.round(w.windKmh)} kilomètres heure.` : 'Pas de bulletin météo cette heure-ci.',
      d ? `Demain : jusqu’à ${Math.round(d.maxTempC)} degrés, ${Math.round(d.minTempC)} la nuit${d.rainChance >= 30 ? `, ${d.rainChance} pour cent de risque de pluie, couvrez votre bois` : ', pas de pluie prévue'}.` : '',
      w && w.heatIndexC >= 38 ? 'Alerte chaleur : restez à l’ombre entre onze heures et seize heures, et buvez peu mais souvent.' : 'Bonnes conditions de marche tôt le matin.',
      sup ? `Votre camp : environ ${sup.waterDays} jours d’eau et ${sup.foodDays} jours de vivres.${sup.scenarios.find((x) => x.severity !== 'info') ? ' La base a une alerte réserves pour vous, voyez l’onglet Sac.' : ''}` : '',
      'De la musique après les infos, sur cent deux point sept.',
    ];
    return lines.filter(Boolean).join(' ');
  }
  async function newsLoop() {
    startStatic(0.035);
    const speakOnce = async () => {
      if (radio.station !== 'news') return;
      const u = new SpeechSynthesisUtterance(await newsText());
      u.lang = 'fr-FR'; u.rate = 0.98; if (voice && voice.lang.startsWith('fr')) u.voice = voice;
      u.onend = () => { radio.timer = setTimeout(speakOnce, 4000); };
      speechSynthesis.cancel(); speechSynthesis.speak(u);
    };
    speakOnce();
  }
  function eqLoop() {
    const bars = [...$('radio-eq').children], dots = [...$('radio-grille').children], data = new Uint8Array(32);
    radio.eqTimer = setInterval(() => {
      let vals;
      if (radio.station === 'music' && radio.analyser) { radio.analyser.getByteFrequencyData(data); vals = bars.map((_, i) => data[i + 1] / 255); }
      else vals = bars.map(() => (speechSynthesis.speaking ? 0.2 + Math.random() * 0.7 : 0.05 + Math.random() * 0.08));
      bars.forEach((b, i) => { b.style.height = (3 + vals[i] * 30) + 'px'; });
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      dots.forEach((c) => c.setAttribute('r', (4 + avg * 2.2).toFixed(2)));
    }, 110);
  }
  function stopSound() {
    clearInterval(radio.timer); clearTimeout(radio.timer); clearInterval(radio.eqTimer);
    try { radio.noise?.stop(); } catch { /* already stopped */ }
    radio.noise = null;
    speechSynthesis.cancel();
    [...$('radio-eq').children].forEach((b) => { b.style.height = '3px'; });
    if (radio.master) { radio.master.disconnect(); radio.master = null; radio.ctx.close(); radio.ctx = null; }
  }
  async function tune(station) {
    if (station && radio.station === station) return;
    stopSound();
    const was = radio.station;
    radio.station = station;
    $('radio').className = 'radio-sheet' + (station ? ' on ' + station : '');
    document.querySelectorAll('[data-station]').forEach((b) => b.classList.toggle('sel', b.dataset.station === station));
    $('radio-freq').textContent = station ? STATIONS[station].freq : '--.-';
    $('radio-now').textContent = station ? STATIONS[station].name : 'Éteinte';
    if (!station) { if (was) api('/power/radio/use', { method: 'POST', body: { on: false } }).then(renderPower).catch(() => {}); return; }
    if (!was) {
      radio.starting = true; // ignore power updates sent before the server knows it is on
      try { renderPower(await api('/power/radio/use', { method: 'POST', body: { on: true } })); radio.starting = false; }
      catch (err) { radio.starting = false; radio.station = null; $('radio').className = 'radio-sheet'; $('radio-now').textContent = err.message; $('radio-freq').textContent = '--.-'; return; }
    }
    audio();
    if (station === 'music') musicLoop(); else newsLoop();
    eqLoop();
  }
  document.querySelectorAll('[data-station]').forEach((b) => b.onclick = () => tune(b.dataset.station));
  $('radio-off').onclick = () => tune(null);
  // The battery ran out (or the radio was switched off elsewhere): the sound stops too.
  function radioFollowPower() {
    renderRadioBatt();
    const d = powerV?.devices.find((x) => x.id === 'radio');
    if (radio.station && !radio.starting && d && !d.in_use) { tune(null); $('radio-now').textContent = d.level <= 0 ? 'Batterie vide. Rechargez la radio.' : 'Éteinte'; }
  }

  // ── Headlamp: three modes, each draining the battery at its own rate; the screen can be the light ──
  const LAMP = { low: { w: 0.4, name: 'Faible · 60 lumens' }, high: { w: 2.5, name: 'Fort · 400 lumens' }, red: { w: 0.25, name: 'Rouge · garde la vision de nuit' } };
  const lamp = { mode: null, starting: false };
  function openLamp() { $('lamp').hidden = false; renderLampBatt(); }
  $('lamp-close').onclick = () => { $('lamp').hidden = true; };
  $('lamp').addEventListener('click', (e) => { if (e.target === $('lamp')) $('lamp').hidden = true; });
  function renderLampBatt() {
    const d = powerV?.devices.find((x) => x.id === 'headlamp');
    if (!d) return;
    $('lamp-batt').textContent = `Batterie ${Math.round(d.level * 100)} %` + (d.in_use ? ` · encore ${d.emptyInMin} min de lumière` : '');
  }
  function showTorch() {
    const on = lamp.mode && $('lamp-screen').checked;
    $('torch').hidden = !on;
    $('torch').className = 'torch ' + (lamp.mode || '');
  }
  async function setLamp(mode) {
    const was = lamp.mode;
    if (mode === was) return;
    lamp.mode = mode;
    $('lamp').className = 'radio-sheet lamp-sheet' + (mode ? ' ' + mode : '');
    document.querySelectorAll('[data-lmode]').forEach((b) => b.classList.toggle('sel', b.dataset.lmode === mode));
    $('lamp-now').textContent = mode ? LAMP[mode].name : 'Éteinte';
    showTorch();
    lamp.starting = true;
    try { renderPower(await api('/power/headlamp/use', { method: 'POST', body: mode ? { on: true, watts: LAMP[mode].w } : { on: false } })); }
    catch (err) { lamp.mode = null; $('lamp').className = 'radio-sheet lamp-sheet'; $('lamp-now').textContent = err.message; showTorch(); }
    finally { lamp.starting = false; }
  }
  document.querySelectorAll('[data-lmode]').forEach((b) => b.onclick = () => setLamp(b.dataset.lmode));
  $('lamp-off').onclick = () => setLamp(null);
  $('lamp-screen').onchange = showTorch;
  $('torch').onclick = () => { $('lamp-screen').checked = false; showTorch(); };
  function lampFollowPower() {
    renderLampBatt();
    const d = powerV?.devices.find((x) => x.id === 'headlamp');
    if (lamp.mode && !lamp.starting && d && !d.in_use) {
      lamp.mode = null; $('lamp').className = 'radio-sheet lamp-sheet'; showTorch();
      document.querySelectorAll('[data-lmode]').forEach((b) => b.classList.remove('sel'));
      $('lamp-now').textContent = d.level <= 0 ? 'Batterie vide. Rechargez la frontale.' : 'Éteinte';
    }
  }

  // ── Satellite phone: call Base Station, or exchange text messages ──
  const sat = { call: null, tick: null, searching: false };
  async function openSat() {
    $('sat').hidden = false; renderSatBatt();
    try { renderSatMsgs(await api('/sat/messages')); } catch { /* offline */ }
    $('sat-msgs').lastElementChild?.scrollIntoView({ block: 'end' });
  }
  $('sat-close').onclick = () => { $('sat').hidden = true; };
  $('sat').addEventListener('click', (e) => { if (e.target === $('sat')) $('sat').hidden = true; });
  const satTime = (ts) => new Date(ts).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const satLi = (m) => m.sender === 'system' ? `<li class="sys">${esc(m.text)} · ${satTime(m.ts)}</li>`
    : `<li class="${m.sender === 'explorer' ? 'me' : ''}">${esc(m.text)}<small>${m.sender === 'explorer' ? 'Vous' : 'La base'} · ${satTime(m.ts)}</small></li>`;
  function renderSatMsgs(list) { $('sat-msgs').innerHTML = list.length ? list.map(satLi).join('') : '<li class="sys">Pas encore de message.</li>'; }
  function addSatMsg(m) {
    if ($('sat-msgs').querySelector('.sys:only-child')) $('sat-msgs').innerHTML = '';
    $('sat-msgs').insertAdjacentHTML('beforeend', satLi(m));
    $('sat-msgs').lastElementChild.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }
  function renderSatBatt() {
    const d = powerV?.devices.find((x) => x.id === 'satphone');
    if (!d) return;
    $('sat-batt').textContent = `Batterie ${Math.round(d.level * 100)} %` + (d.in_use ? ` · encore ${d.emptyInMin} min d’appel` : '');
  }
  function bars(n) { [...$('sat-bars').children].forEach((r, i) => r.classList.toggle('on', i < n)); }
  async function sendSat(text) {
    try { addSatMsg(await api('/sat/message', { method: 'POST', body: { text } })); }
    catch (err) { toast(err.message); }
  }
  $('sat-form').onsubmit = (e) => { e.preventDefault(); const t = $('sat-text').value.trim(); if (!t) return; $('sat-text').value = ''; sendSat(t); };
  document.querySelectorAll('[data-satq]').forEach((b) => b.onclick = () => sendSat(b.dataset.satq));
  function endCallView(note) {
    clearInterval(sat.tick); sat.call = null; sat.searching = false;
    $('sat').classList.remove('calling'); $('sat-call').textContent = 'Appeler la base';
    $('sat-sig').textContent = note || 'Prêt'; $('sat-call-t').textContent = ''; bars(0);
  }
  $('sat-call').onclick = async () => {
    if (sat.call || sat.searching) { // hang up
      endCallView('Appel terminé');
      api('/sat/call', { method: 'POST', body: { on: false } }).then(() => loadPower()).catch(() => {});
      return;
    }
    // Looking for satellites takes a few seconds, like the real thing.
    sat.searching = true;
    $('sat').classList.add('calling'); $('sat-call').textContent = 'Annuler';
    for (let i = 1; i <= 4 && sat.searching; i++) { $('sat-sig').textContent = `Recherche des satellites · ${i}/4`; bars(i); await new Promise((r) => setTimeout(r, 700)); }
    if (!sat.searching) return;
    $('sat-sig').textContent = 'Appel de la base…';
    await new Promise((r) => setTimeout(r, 1200));
    if (!sat.searching) return;
    try { await api('/sat/call', { method: 'POST', body: { on: true } }); }
    catch (err) { endCallView(err.message); return; }
    sat.searching = false; sat.call = Date.now();
    $('sat-sig').textContent = 'En ligne · la base'; $('sat-call').textContent = 'Raccrocher';
    sat.tick = setInterval(() => {
      const s = Math.floor((Date.now() - sat.call) / 1000);
      $('sat-call-t').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
      bars(3 + (Math.random() < 0.7 ? 1 : 0)); // the signal flickers a little
    }, 1000);
    loadPower();
  };
  function satFollowPower() {
    renderSatBatt();
    const d = powerV?.devices.find((x) => x.id === 'satphone');
    if (sat.call && d && !d.in_use) { endCallView(d.level <= 0 ? 'Batterie vide. Appel coupé.' : 'Appel terminé'); if (d.level <= 0) api('/sat/call', { method: 'POST', body: { on: false } }).catch(() => {}); }
  }

  // ── GPS distress beacon: self-test, or open the cover and hold 3 s to call rescue ──
  const bcn = { since: null, tick: null, hold: null };
  async function openBeacon() {
    $('bcn').hidden = false;
    try { const st = await api('/beacon'); bcnView(st.active ? 'on' : 'ready', st.since); } catch { bcnView('ready'); }
  }
  $('bcn-close').onclick = () => { $('bcn').hidden = true; };
  function bcnView(mode, since) {
    $('bcn').className = 'radio-sheet bcn-sheet ' + mode;
    $('bcn-ready').hidden = mode !== 'ready'; $('bcn-arm').hidden = mode !== 'armed'; $('bcn-on').hidden = mode !== 'on';
    clearInterval(bcn.tick);
    if (mode === 'ready') { $('bcn-state').textContent = 'Prête · capot fermé'; $('bcn-win').textContent = 'PRÊTE'; }
    if (mode === 'armed') { $('bcn-state').textContent = 'Capot ouvert'; $('bcn-win').textContent = 'ARMÉE'; }
    if (mode === 'on') {
      bcn.since = since || Date.now();
      const upd = () => { const s = Math.floor((Date.now() - bcn.since) / 1000); $('bcn-state').textContent = `Détresse en cours d’émission · ${Math.floor(s / 60)} min ${s % 60} s`; };
      upd(); bcn.tick = setInterval(upd, 1000);
      $('bcn-win').textContent = '406 MHz';
      $('bcn-info').textContent = 'Les secours ont votre position. Restez où vous êtes, à l’ombre, la balise tournée vers le ciel.';
    } else $('bcn-info').textContent = 'Seulement si votre vie est en danger et que rien d’autre ne marche. Les secours viennent à votre position.';
    renderBcnBatt();
  }
  function renderBcnBatt() {
    const d = powerV?.devices.find((x) => x.id === 'beacon');
    if (d) $('bcn-batt').textContent = `Batterie ${Math.round(d.level * 100)} %` + (d.in_use ? ` · encore ${Math.floor(d.emptyInMin / 60)} h ${d.emptyInMin % 60} min d’émission` : '');
  }
  $('bcn-test').onclick = async () => {
    $('bcn-win').textContent = 'TEST…'; $('bcn-state').textContent = 'Autotest en cours…';
    try {
      const r = await api('/beacon/test', { method: 'POST', body: {} });
      await new Promise((ok) => setTimeout(ok, 1500));
      $('bcn-win').textContent = 'OK';
      $('bcn-state').textContent = `Autotest réussi · ${r.satellites} satellites`;
      $('bcn-info').textContent = r.position ? `Position GPS ${r.position.lat.toFixed(4)}, ${r.position.lon.toFixed(4)}. Batterie ${Math.round(r.level * 100)} %. Rien n’a été envoyé.` : 'Pas encore de position GPS ; sortez à ciel ouvert. Rien n’a été envoyé.';
    } catch (err) { $('bcn-win').textContent = 'ÉCHEC'; $('bcn-state').textContent = err.message; }
  };
  $('bcn-cover-btn').onclick = () => bcnView('armed');
  $('bcn-cancel').onclick = () => bcnView('ready');
  const holdEnd = () => { clearInterval(bcn.hold); bcn.hold = null; $('bcn-prog').style.width = '0'; };
  $('bcn-hold').addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const t0 = Date.now();
    vibrate(40);
    bcn.hold = setInterval(async () => {
      const k = Math.min(1, (Date.now() - t0) / 3000);
      $('bcn-prog').style.width = (k * 100) + '%';
      if (k < 1) return;
      holdEnd(); vibrate([300, 100, 300, 100, 300]);
      try { const st = await api('/beacon', { method: 'POST', body: { on: true } }); bcnView('on', st.since); }
      catch (err) { $('bcn-state').textContent = err.message; bcnView('ready'); toast(err.message); }
    }, 50);
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => $('bcn-hold').addEventListener(ev, () => { if (bcn.hold) holdEnd(); }));
  $('bcn-off').onclick = async () => {
    if (!confirm('Éteindre la balise ? Seulement si c’était une fausse alerte ou si vous êtes en sécurité.')) return;
    try { await api('/beacon', { method: 'POST', body: { on: false } }); bcnView('ready'); } catch (err) { toast(err.message); }
  };
  function bcnFollowPower() {
    renderBcnBatt();
    const d = powerV?.devices.find((x) => x.id === 'beacon');
    if (!$('bcn').hidden && d && !d.in_use && $('bcn').classList.contains('on')) bcnView('ready');
  }

  // ── QrX16 remote: call the rover, send it home, stop it, horn and lights ──
  let rmtSt = null;
  async function openRemote() { $('rmt').hidden = false; await loadRemote(); }
  $('rmt-close').onclick = () => { $('rmt').hidden = true; };
  async function loadRemote() {
    try { rmtSt = await api('/remote'); } catch { rmtSt = null; }
    renderRemote();
  }
  const ROVER_WORD = { idle: 'Garé', en_route: 'En route', arrived: 'Arrivé', patrol: 'En patrouille' };
  function renderRemote() {
    if ($('rmt').hidden) return;
    const st = rmtSt;
    const d = powerV?.devices.find((x) => x.id === 'remote');
    const level = d ? d.level : st?.level ?? 0;
    const link = st && st.inRange && level > 0;
    const driving = st?.rover?.status === 'en_route';
    $('rmt').className = 'radio-sheet rmt-sheet' + (link ? ' link' : '') + (link && driving ? ' busy' : '');
    if (level <= 0) { $('rmt-l1').textContent = 'PLUS DE BATTERIE'; $('rmt-l2').textContent = ''; $('rmt-state').textContent = 'Télécommande vide. Rechargez-la sur la batterie externe.'; }
    else if (!st) { $('rmt-l1').textContent = 'QrX16'; $('rmt-l2').textContent = 'PAS DE LIAISON'; $('rmt-state').textContent = 'Le serveur est injoignable.'; }
    else {
      const dist = st.distM == null ? '?' : fmtDist(st.distM);
      $('rmt-l1').textContent = st.inRange ? dist : 'PAS DE LIAISON';
      $('rmt-l2').textContent = `BAT ${Math.round((st.rover?.battery ?? 0) * 100)} % · ${(ROVER_WORD[st.rover?.status] || '').toUpperCase()}`;
      $('rmt-state').textContent = st.locked ? `Verrouillée : QrX16 est en mission (${st.locked === 'rescue' ? 'secours' : st.locked === 'delivery' ? 'livraison' : st.locked}).`
        : !st.inRange ? `Hors de portée : QrX16 est à ${dist} (la télécommande porte à 5 km).`
        : `QrX16 ${(ROVER_WORD[st.rover?.status] || 'prêt').toLowerCase()}, à ${dist} de vous.`;
    }
    const off = !link || !!st?.locked;
    document.querySelectorAll('[data-rmt]').forEach((b) => { b.disabled = off || (b.dataset.rmt === 'stop' && !driving); });
    $('rmt-batt').textContent = `Batterie de la télécommande ${Math.round(level * 100)} %`;
  }
  function hornSound() {
    try {
      const ac = new (window.AudioContext || window.webkitAudioContext)();
      [0, 0.35].forEach((t) => { const o = ac.createOscillator(), g = ac.createGain(); o.type = 'square'; o.frequency.value = 420; g.gain.value = 0.08; o.connect(g).connect(ac.destination); o.start(ac.currentTime + t); o.stop(ac.currentTime + t + 0.25); });
      setTimeout(() => ac.close(), 1200);
    } catch {}
  }
  document.querySelectorAll('[data-rmt]').forEach((b) => b.onclick = async () => {
    const cmd = b.dataset.rmt;
    vibrate(40);
    try {
      rmtSt = await api('/remote', { method: 'POST', body: { cmd } });
      if (cmd === 'horn') { hornSound(); $('rmt-info').textContent = 'Klaxon et phares sur QrX16. Regardez et écoutez.'; }
      if (cmd === 'come') $('rmt-info').textContent = 'QrX16 roule vers vous. Restez où vous êtes.';
      if (cmd === 'camp') $('rmt-info').textContent = 'QrX16 rentre au camp de base.';
      if (cmd === 'stop') $('rmt-info').textContent = 'QrX16 s’est arrêté sur place.';
    } catch (err) { toast(err.message); }
    renderRemote();
  });
  function rmtFollow() { if (!$('rmt').hidden) loadRemote(); }

  // ── Heart-rate strap: worn, it reads his pulse every second; the pulse goes to base with the telemetry ──
  // The demo strap is simulated from how he moves; a real Bluetooth strap (Chrome on Android) replaces it.
  const strap = { on: false, tick: null, hist: [], bpm: 72 };
  function openStrap() { $('hrs').hidden = false; renderStrap(); }
  $('hrs-close').onclick = () => { $('hrs').hidden = true; };
  function hrsZone(b) {
    if (b >= 165) return ['Trop haut : arrêtez-vous, asseyez-vous à l’ombre et buvez.', 'high'];
    if (b >= 140) return ['Gros effort. Ralentissez par cette chaleur.', 'high'];
    if (b >= 100) return ['Allure de marche', ''];
    if (b < 45) return ['Très bas. Si vous vous sentez faible, appelez la base.', 'high'];
    return ['Au repos', ''];
  }
  function strapBeat() {
    const real = heart.device && heart.bpm != null && Date.now() - heart.at < 15000;
    if (!real) {
      const m = readMotion();
      const moving = (m.cadence ?? 0) > 40 || (m.motion ?? 0) > 0.6;
      const target = (moving ? 112 : 72) + (missionCfg && OrbitMission.at(missionCfg)?.phase === 'day' ? 8 : 0);
      strap.bpm += (target - strap.bpm) * 0.15 + (Math.random() - 0.5) * 4;
      heart.bpm = Math.round(strap.bpm); heart.at = Date.now(); heart.simulated = true;
      $('v-hr').textContent = heart.bpm; $('v-hr-u').textContent = 'bpm, simulé';
    }
    strap.hist.push(heart.bpm); if (strap.hist.length > 60) strap.hist.shift();
    renderStrap();
  }
  function renderStrap() {
    const d = powerV?.devices.find((x) => x.id === 'strap');
    if (d) $('hrs-batt').textContent = `Batterie de la ceinture ${Math.round(d.level * 100)} %` + (d.in_use && d.emptyInMin != null ? ` · encore ${Math.floor(d.emptyInMin / 60)} h ${d.emptyInMin % 60} min` : '');
    if ($('hrs').hidden) return;
    const b = strap.on ? heart.bpm : null;
    const [zone, cls] = b ? hrsZone(b) : ['Non portée', ''];
    $('hrs').className = 'radio-sheet hrs-sheet' + (strap.on ? ' on' : '') + (cls ? ' ' + cls : '');
    if (b) $('hrs').style.setProperty('--beat', (60 / b).toFixed(2) + 's');
    $('hrs-bpm').textContent = b ?? '--';
    $('hrs-zone').textContent = zone;
    $('hrs-wear').textContent = strap.on ? 'L’enlever' : 'La mettre';
    const h = strap.hist, lo = Math.min(...h, 60) - 5, hi = Math.max(...h, 130) + 5;
    $('hrs-line').setAttribute('points', h.map((v, i) => `${(i / 59) * 300},${70 - ((v - lo) / (hi - lo)) * 70}`).join(' '));
  }
  async function strapOn(on) {
    try { await api('/power/strap/use', { method: 'POST', body: { on } }); } catch (err) { toast(err.message); return; }
    strap.on = on; store.set('strap', on);
    clearInterval(strap.tick);
    if (on) { strap.tick = setInterval(strapBeat, 1000); strapBeat(); setHeartUi('Ceinture portée', true); $('hrs-info').textContent = heart.device ? 'Lecture du pouls chaque seconde. La base le voit en direct.' : 'Pouls simulé : aucune ceinture Bluetooth appairée. Affiché ici seulement, ni envoyé à la base ni compté dans le score. Appairez une vraie ceinture ci-dessous.'; }
    else { if (!heart.device) { heart.bpm = null; $('v-hr').textContent = '--'; } setHeartUi('Aucune ceinture connectée'); strap.hist = []; $('hrs-info').textContent = 'Ceinture enlevée. La base ne voit plus votre pouls.'; }
    renderStrap();
  }
  $('hrs-wear').onclick = () => strapOn(!strap.on);
  $('hrs-bt').onclick = () => connectHeart();
  function strapFollowPower() {
    const d = powerV?.devices.find((x) => x.id === 'strap');
    if (strap.on && d && !d.in_use) { strapOn(false); toast(d.level <= 0 ? 'Ceinture cardio : batterie vide.' : 'Ceinture cardio éteinte.'); return; }
    if (!strap.on && d?.in_use && d.level > 0) { strap.on = true; clearInterval(strap.tick); strap.tick = setInterval(strapBeat, 1000); }
    renderStrap();
  }


  // ── Mission clock: Day N of 121 at the demo speed ──
  let missionCfg = null;
  async function loadMission() { try { missionCfg = await api('/mission'); renderMission(); } catch {} }
  const speedText = (sp) => `Temps accéléré ×${sp} : 1 jour de mission = ${Math.round(1440 / sp)} min réelles. Eau, nourriture, batteries et routines suivent ce rythme.`;
  // Routines run on the mission clock, like the header: say when in mission time, not in real time.
  function dueText(iso) {
    const m = OrbitMission.at(missionCfg, Date.parse(iso));
    if (!m) return new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    const today = OrbitMission.at(missionCfg);
    return (today && m.day === today.day ? '' : `jour ${m.day}, `) + m.clock;
  }
  function renderMission() {
    const m = OrbitMission.at(missionCfg);
    if (!m || !$('mission')) return;
    $('speed-banner').hidden = !(missionCfg.speed > 1);
    if (missionCfg.speed > 1) $('speed-banner').textContent = speedText(missionCfg.speed);
    $('mission').hidden = false;
    $('mission').className = 'mission ' + m.phase;
    if ($('fuel-h')) $('fuel-h').textContent = `Eau et nourriture, jour ${m.day} (depuis 06:00)${missionCfg.speed > 1 ? ` · temps de démo ×${missionCfg.speed}` : ''}${m.phase === 'night' ? ' · nuit, rappels en pause' : ''}`;
    document.querySelector('#mission .ms-sun-ic').style.display = m.phase === 'night' || m.phase === 'dusk' ? 'none' : '';
    document.querySelector('#mission .ms-moon-ic').style.display = m.phase === 'night' || m.phase === 'dusk' ? '' : 'none';
    $('ms-day').textContent = m.day;
    $('ms-clock').textContent = m.clock;
    $('ms-sub').textContent = m.over ? 'Mission terminée' : `${m.date} · encore ${m.daysLeft} jour${m.daysLeft === 1 ? '' : 's'}${missionCfg.speed > 1 ? ` · démo ×${missionCfg.speed}` : ''}`;
    $('ms-sun').textContent = m.sunNote;
    $('ms-bar').style.width = (m.day / m.of * 100).toFixed(1) + '%';
  }
  setInterval(renderMission, 1000);
  // ── Storm warning line on the cockpit ──
  let storm = null;
  function renderStorm() {
    const l = OrbitMission.stormLine(storm);
    $('storm').hidden = !l;
    if (!l) return;
    $('storm').className = 'storm' + (l.soon ? ' soon' : '');
    $('storm-t').textContent = l.title; $('storm-d').textContent = l.detail;
  }
  setInterval(renderStorm, 15000);

  // Which cable charges which device: the cable set is packed whenever a charged device is.
  const DEV_CABLE = { phone: 'USB-C', satphone: 'USB-C', remote: 'USB-C', radio: 'socle radio', headlamp: 'micro-USB', strap: 'pince de charge', beacon: 'station de la balise' };

  // ── Pack ──────────────────────────────────────────────────────
  async function loadPack() {
    const trips = await api('/trips');
    if (!trips.length) return;
    tripId = trips[0].id;
    renderPack(await api(`/trips/${tripId}/packlist`));
  }
  function renderPack(p) {
    if (!p || p.trip.id !== tripId) return;
    $('trip-name').textContent = p.trip.name;
    const done = p.gear.filter((g) => g.checked).length;
    $('pack-progress').textContent = `${done} / ${p.gear.length} dans le sac`;
    packP = p;
    renderCats();
    // One line instead of a list: the boxes and battery icons above already show which ones.
    const nPack = p.blockers.filter((b) => / not packed$/.test(b)).length, nCharge = p.blockers.filter((b) => /battery/.test(b)).length;
    const nOther = p.blockers.length - nPack - nCharge;
    const parts = [nPack && `${nPack} objet${nPack > 1 ? 's' : ''} à mettre dans le sac`, nCharge && `${nCharge} appareil${nCharge > 1 ? 's' : ''} à charger`, nOther && p.blockers.filter((b) => !/ not packed$|battery/.test(b)).join(' · ')].filter(Boolean);
    $('blockers').innerHTML = parts.length ? `<li>${esc(parts.join(' · '))}</li>` : '';
    const btn = $('depart-btn');
    onTrail = !!p.trip.departed_at; void keepAwake(onTrail);
    if (p.trip.departed_at) { btn.disabled = true; btn.innerHTML = '<svg class="ic"><use href="#i-boot"/></svg>En sortie'; }
    else { btn.disabled = !p.departureUnlocked; btn.innerHTML = p.departureUnlocked ? 'Quitter le camp' : `<svg class="ic"><use href="#i-lock"/></svg>Bloqué · ${p.blockers.length} à régler`; }
  }
  // ── One Pack tab, by category: each thing once, with its packed box, amount or battery ──
  const GEAR_ICON = {
    'ORBIT-SNAKEKIT': '<path d="M4 18c3 0 3-3 6-3s3 3 6 3 3-3 4-3"/><path d="M17 7.5c-1.5-2-4.5-2-5.5 0s1 3.5 3 3.5"/><circle cx="16" cy="6.5" r=".6"/><path d="M4 9h3M5.5 7.5v3"/>',
    'ORBIT-SUN': '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
    'ORBIT-CABLES': '<path d="M7 3v5M10 3v5M6 8h5v3a2.5 2.5 0 0 1-5 0zM8.5 13.5v3a4 4 0 0 0 8 0V7"/><rect x="14.5" y="3" width="4" height="4" rx="1"/>',
    'ORBIT-QRX16-TOOLS': '<path d="M14.5 4a4 4 0 0 0-4.8 5.3L3.5 15.5a1.8 1.8 0 0 0 2.5 2.5l6.2-6.2A4 4 0 0 0 17.5 7l-2.3 2.3-2-.5-.5-2z"/>',
    'ORBIT-BIVOUAC': '<path d="M2 20L12 4l10 16zM12 4v16M8.5 20l3.5-6 3.5 6"/>',
  };
  const DEV_GEAR = { radio: 'ORBIT-RADIO', satphone: 'ORBIT-SATPHONE', beacon: 'ORBIT-BEACON', headlamp: 'ORBIT-HEADLAMP', remote: 'ORBIT-QRX16-REMOTE', bank: 'ORBIT-POWERBANK' };
  const SUP_GEAR = { water_pack: 'ORBIT-WATER', food_pack: 'ORBIT-FOOD', salts: 'ORBIT-SALTS', first_aid: 'ORBIT-FIRSTAID' };
  const CATS = [
    { id: 'elec', title: 'Électronique', note: 'À charger sur la batterie externe', devices: true, gear: ['ORBIT-CABLES'] },
    { id: 'food', title: 'Eau et vivres', sup: ['water_pack', 'water_camp', 'food_pack', 'food_camp'] },
    { id: 'med', title: 'Santé', sup: ['first_aid', 'salts', 'purif_tabs'], gear: ['ORBIT-SNAKEKIT'] },
    { id: 'fire', title: 'Feu et cuisine', sup: ['gas_hours', 'fire_starters', 'wood_dry'] },
    { id: 'other', title: 'Autre matériel', gear: ['ORBIT-SUN', 'ORBIT-QRX16-TOOLS', 'ORBIT-BIVOUAC'] },
  ];
  const gearBy = (code) => packP?.gear.find((g) => g.qr_code === code);
  // The packed box: tap it (or scan the tag) once the item is in the bag.
  const packBox = (g) => !g ? '<span class="pk-none"></span>'
    : `<button class="pk ${g.checked ? 'on' : ''}" data-pack="${esc(g.qr_code)}" ${g.checked ? 'disabled' : ''} aria-label="${g.checked ? 'Dans le sac' : 'Marquer dans le sac'}: ${esc(g.name)}">${g.checked ? '<svg viewBox="0 0 24 24"><use href="#i-check"/></svg>' : ''}</button>`;
  const tag = (g) => g?.critical && !g.checked ? '<span class="crit">INDISPENSABLE</span>' : '';
  const todo = (g) => (g?.critical && !g.checked ? 'todo' : '');
  function renderCats() {
    if (!$('cats')) return;
    const used = new Set();
    const html = CATS.map((c) => {
      const rows = [];
      if (c.devices && powerV) {
        for (const d of [{ ...powerV.bank, id: 'bank', name: 'Batterie externe', bankRow: true }, ...powerV.devices]) {
          const g = gearBy(DEV_GEAR[d.id]); if (g) used.add(g.qr_code);
          if (d.bankRow) { rows.push(`<li class="row bankrow">${packBox(g)}<div class="grow">${bankHtml(powerV.bank, powerV.speed)}</div></li>`); continue; }
          const p = Math.round(d.level * 100);
          const low = g && packP && d.level < packP.minBattery;
          const st = d.in_use ? `Allumé · −${d.usePctPerMin.toFixed(1)} % par min · encore ${d.emptyInMin} min` : d.active ? `En charge · +${d.pctPerMin.toFixed(1)} % par min · plein dans ~${d.fullInMin} min`
            : d.level >= 1 ? 'Plein' : d.charging && powerV.bank.level <= 0 ? 'Batterie externe vide'
            : low ? `Il faut ${Math.round(packP.minBattery * 100)} % pour cette sortie` : 'Pas en charge';
          rows.push(`<li class="row ${d.active ? 'on' : ''} ${low ? 'warn' : ''} ${todo(g)}">${packBox(g)}${devSvg(d.id)}
            <div class="dv"><span class="n">${esc(d.name)}${tag(g)}</span><span class="st">${st}${DEV_CABLE[d.id] ? ` · câble : ${DEV_CABLE[d.id]}` : ''}</span>${d.id === 'radio' ? `<button class="listen" data-listen>${d.in_use ? 'En écoute · ouvrir' : 'Écouter'}</button>` : ''}${d.id === 'beacon' ? `<button class="listen" data-bcn>${d.in_use ? 'Émission · ouvrir' : 'Tester ou déclencher'}</button>` : ''}${d.id === 'satphone' ? `<button class="listen" data-sat>${d.in_use ? 'En appel · ouvrir' : 'Appeler ou écrire'}</button>` : ''}${d.id === 'strap' ? `<button class="listen" data-hrs>${d.in_use ? 'Portée · ouvrir' : 'La porter'}</button>` : ''}${d.id === 'remote' ? `<button class="listen" data-rmt-open>Piloter QrX16</button>` : ''}${d.id === 'headlamp' ? `<button class="listen" data-lamp>${d.in_use ? 'Allumée · ouvrir' : 'Allumer'}</button>` : ''}</div>
            <div class="bl">${battSvg(d.level, d.active)}<b class="mono">${p}%</b></div>
            <button class="chip" data-dev="${d.id}" data-on="${d.charging ? 0 : 1}" ${d.level >= 1 && !d.charging ? 'disabled' : ''}>${d.charging ? 'Arrêter' : 'Charger'}</button></li>`);
        }
      }
      for (const k of c.sup || []) {
        const it = supRows.find((x) => x.key === k); if (!it) continue;
        const g = gearBy(SUP_GEAR[k]); if (g) used.add(g.qr_code);
        rows.push(`<li class="row ${it.qty <= 0 ? 'zero' : ''} ${todo(g)}">${packBox(g)}${supSvg(k)}
          <div class="dv"><span class="n">${esc(it.name)}${tag(g)}</span>${g ? `<span class="st">À prendre : ${esc(g.qty)}</span>` : ''}</div>
          <div class="stp"><button class="chip" data-sup="${k}" data-d="-1" aria-label="Moins : ${esc(it.name)}">−</button>
          <b class="q mono">${fmtQty(it.qty, it.unit)}<small>${esc(it.unit)}</small></b>
          <button class="chip" data-sup="${k}" data-d="1" aria-label="Plus : ${esc(it.name)}">+</button></div></li>`);
      }
      for (const code of c.gear || []) {
        const g = gearBy(code); if (!g) continue; used.add(code);
        rows.push(`<li class="row ${todo(g)}">${packBox(g)}<svg class="dev-ic" viewBox="0 0 24 24" aria-hidden="true">${GEAR_ICON[code] || ''}</svg>
          <div class="dv"><span class="n">${esc(g.name)}${tag(g)}</span><span class="st">${esc(g.qty)}</span></div></li>`);
      }
      if (c.id === 'other') for (const g of packP?.gear || []) if (!used.has(g.qr_code)) rows.push(`<li class="row">${packBox(g)}<span class="dev-ic"></span><div class="dv"><span class="n">${esc(g.name)}${tag(g)}</span><span class="st">${esc(g.qty)}</span></div></li>`);
      if (!rows.length) return '';
      return `<section class="cat" id="cat-${c.id}"><h3 class="sub">${c.title}${c.note ? `<small>${c.note}</small>` : ''}</h3><ul class="cat-list">${rows.join('')}</ul></section>`;
    }).join('');
    $('cats').innerHTML = html;
  }
  $('cats').addEventListener('click', async (e) => {
    const dev = e.target.closest('[data-dev]'), pk = e.target.closest('[data-pack]');
    if (e.target.closest('[data-listen]')) { openRadio(); return; }
    if (e.target.closest('[data-lamp]')) { openLamp(); return; }
    if (e.target.closest('[data-sat]')) { openSat(); return; }
    if (e.target.closest('[data-bcn]')) { openBeacon(); return; }
    if (e.target.closest('[data-rmt-open]')) { openRemote(); return; }
    if (e.target.closest('[data-hrs]')) { openStrap(); return; }
    if (dev) {
      dev.disabled = true;
      try { renderPower(await api(`/power/${dev.dataset.dev}/charge`, { method: 'POST', body: { on: dev.dataset.on === '1' } })); }
      catch (err) { toast(err.message); dev.disabled = false; }
    } else if (pk) {
      pk.disabled = true;
      await checkCode(pk.dataset.pack);
    }
  });
  async function checkCode(code) {
    try {
      const r = await api('/packlist/scan', { method: 'POST', body: { tripId, code: code.trim().toUpperCase() } });
      vibrate(60);
      toast(`${r.item.name} : dans le sac.`);
      renderPack(r);
      void loadVerdict();
      return true;
    } catch (err) {
      toast(err.status === 404 ? `Code inconnu : ${code}` : err.message);
      return false;
    }
  }
  $('manual-form').onsubmit = async (e) => {
    e.preventDefault();
    const v = $('manual-code').value;
    if (v && await checkCode(v)) $('manual-code').value = '';
  };
  $('depart-btn').onclick = async () => {
    try {
      await api(`/trips/${tripId}/depart`, { method: 'POST' });
      say('depart');
      toast('Départ enregistré. La base vous suit.');
      await loadPack();
    } catch (err) { toast(err.data?.blockers?.[0] || err.message); }
  };

  // QR scanner (camera + jsQR)
  let scanStream = null, scanRaf = 0, lastCode = '', lastCodeAt = 0;
  const scanCanvas = document.createElement('canvas');
  async function startScan() {
    if (typeof jsQR === 'undefined') { toast('Scanner indisponible hors ligne : tapez le code ci-dessous'); return; }
    try {
      scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    } catch { toast('Caméra indisponible : tapez le code ci-dessous'); return; }
    $('scanner').hidden = false;
    const video = $('scan-video');
    video.srcObject = scanStream;
    await video.play();
    const ctx = scanCanvas.getContext('2d', { willReadFrequently: true });
    const loop = () => {
      if (!scanStream) return;
      if (video.readyState >= 2) {
        scanCanvas.width = video.videoWidth; scanCanvas.height = video.videoHeight;
        ctx.drawImage(video, 0, 0);
        const img = ctx.getImageData(0, 0, scanCanvas.width, scanCanvas.height);
        const qr = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
        if (qr?.data?.startsWith('ORBIT-') && (qr.data !== lastCode || Date.now() - lastCodeAt > 3000)) {
          lastCode = qr.data; lastCodeAt = Date.now();
          void checkCode(qr.data);
        }
      }
      scanRaf = requestAnimationFrame(loop);
    };
    loop();
  }
  function stopScan() {
    cancelAnimationFrame(scanRaf);
    scanStream?.getTracks().forEach((t) => t.stop());
    scanStream = null;
    $('scanner').hidden = true;
  }
  $('scan-btn').onclick = () => (scanStream ? stopScan() : startScan());
  $('scan-close').onclick = stopScan;

  // ── Tasks ─────────────────────────────────────────────────────
  async function loadTasks() {
    const tasks = await api('/tasks');
    $('task-list').innerHTML = tasks.map((t) => `
      <li class="${t.overdue ? 'overdue' : ''}">
        <span class="t">${esc(t.title)}<small>${t.overdue ? 'À faire maintenant' : 'Prochaine : ' + dueText(t.due_at)}</small></span>
        <button class="btn" data-done="${t.id}">${t.overdue ? 'Fait' : 'Noter'}</button>
      </li>`).join('');
  }
  $('task-list').addEventListener('click', async (e) => {
    const id = e.target.closest('[data-done]')?.dataset.done;
    if (!id) return;
    await api(`/tasks/${id}/done`, { method: 'POST' });
    vibrate(40);
    toast('Noté. La base le voit.');
    void loadTasks();
  });

  // ── Tabs & night mode ─────────────────────────────────────────
  document.querySelector('.tabbar').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    document.querySelectorAll('.tabbar button').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('.tab').forEach((t) => { t.hidden = t.id !== 'tab-' + b.dataset.tab; });
    if (b.dataset.tab === 'map') map?.invalidateSize();
    if (b.dataset.tab === 'pack') void loadVerdict();
    if (b.dataset.tab === 'tasks') void loadTasks();
    if (b.dataset.tab !== 'pack') stopScan();
  });
  const setNight = (on) => { document.body.classList.toggle('night', on); store.set('night', on); };
  $('night-btn').onclick = () => setNight(!document.body.classList.contains('night'));
  setNight(store.get('night', false));
  $('set-demo').checked = store.get('demo', true);
  $('set-demo').onchange = (e) => { store.set('demo', e.target.checked); setOrigin(null); };
  $('set-voice').checked = store.get('voice', true);
  $('set-voice').onchange = (e) => store.set('voice', e.target.checked);

  // ── Rescue screen: rover sent → rover here → driving back → safe at camp ──
  const rover = { lat: null, lon: null, status: null, target: null };
  let rescuePhase = 'normal';
  const metres = (a, b) => {
    const R = 6371000, toR = Math.PI / 180;
    const dLat = (b.lat - a.lat) * toR, dLon = (b.lon - a.lon) * toR;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  };
  const fmtDist = (m) => (m >= 1000 ? (m / 1000).toFixed(1) + ' km' : Math.round(m / 10) * 10 + ' m');
  const RESCUE_VIEW = {
    dispatched: {
      cls: 'coming', step: 'Secours · étape 1 sur 3', title: 'QrX16 arrive', label: 'de vous',
      steps: ['Restez où vous êtes, à l’ombre.', 'Buvez lentement, par petites gorgées.', 'Gardez le téléphone sur vous. La base vous voit.'],
      action: null, secondary: 'Ça va, annuler les secours',
    },
    on_scene: {
      cls: 'here', step: 'Secours · étape 2 sur 3', title: 'QrX16 est là', label: 'le rover est avec vous',
      steps: ['Montez dans le rover et asseyez-vous.', 'Laissez le sac lourd dans la soute.', 'Touchez le bouton une fois à bord.'],
      action: 'Ramène-moi au camp', secondary: null,
    },
    returning: {
      cls: 'returning', step: 'Secours · étape 3 sur 3', title: 'Retour au camp', label: 'jusqu’au camp',
      steps: ['Restez assis. QrX16 conduit tout seul.', 'Buvez, et prenez un sachet de réhydratation.', 'La base vous suit en direct.'],
      action: null, secondary: null,
    },
    safe: {
      cls: 'safe', step: 'Secours · terminé', title: 'En sécurité au camp', label: 'vous êtes rentré',
      steps: ['Allongez-vous à l’ombre au moins une heure.', 'Buvez 1 litre dans l’heure, avec des sels.', 'Pas de sortie aujourd’hui. La base fermera l’incident.'],
      action: 'OK', secondary: null,
    },
  };
  function renderRescue() {
    const view = RESCUE_VIEW[rescuePhase];
    const el = $('rescue');
    if (!view || (rescuePhase === 'safe' && renderRescue.dismissed)) { el.hidden = true; return; }
    if (rescuePhase !== 'safe') renderRescue.dismissed = false;
    el.hidden = false;
    el.className = 'screen-full rescue ' + view.cls;
    $('rescue-step').textContent = view.step;
    $('rescue-title').textContent = view.title;
    $('rescue-dist-label').textContent = view.label;
    $('rescue-steps').innerHTML = view.steps.map((t) => `<li>${esc(t)}</li>`).join('');
    $('rescue-action').hidden = !view.action;
    $('rescue-action').textContent = view.action || '';
    $('rescue-secondary').hidden = !view.secondary;
    $('rescue-secondary').textContent = view.secondary || '';
    let dist = '--';
    if (rover.lat != null) {
      if (rescuePhase === 'dispatched' && position) dist = fmtDist(metres(rover, position));
      if (rescuePhase === 'returning' && cfg) dist = fmtDist(metres(rover, cfg.camp));
      if (rescuePhase === 'on_scene') dist = '0 m';
      if (rescuePhase === 'safe') dist = '0 m';
    }
    $('rescue-dist').textContent = dist;
  }
  function setRescuePhase(phase) {
    if (phase === rescuePhase) return renderRescue();
    const was = rescuePhase;
    rescuePhase = phase;
    renderInbound();
    if (phase === 'on_scene') { vibrate([300, 100, 300]); say('onScene'); }
    if (phase === 'returning') say('returning');
    if (phase === 'safe') { vibrate(200); say('safe'); }
    if (phase === 'normal' && RESCUE_VIEW[was]) toast('Incident fermé par la base.');
    renderRescue();
  }
  $('rescue-action').onclick = async () => {
    if (rescuePhase === 'safe') { renderRescue.dismissed = true; renderRescue(); return; }
    $('rescue-action').disabled = true;
    try { await api('/rescue/board', { method: 'POST' }); }
    catch (err) { toast('Base injoignable : ' + err.message); }
    finally { $('rescue-action').disabled = false; }
  };
  $('rescue-secondary').onclick = () => answerOk('tap');

  // ── Live link to HQ ───────────────────────────────────────────
  function connect() {
    // auth as a function: every (re)connection sends the current key, so pairing later just works.
    socket = io({ auth: (cb) => cb({ role: 'explorer', token: key }) });
    socket.on('connect_error', (err) => { if (/key required/i.test(err.message) && !pairing) void pairPhone(); });
    socket.on('connect', () => { $('conn').className = 'conn on'; flushQueue(); flushOutbox(); });
    socket.on('disconnect', () => { $('conn').className = 'conn off'; });
    socket.on('state:update', (st) => { renderState(st); setRescuePhase(st.phase); });
    socket.on('rescue:update', (r) => { setRescuePhase(r.phase); verdictSoon(); });
    socket.on('explorer:nudge', (n) => { if (n.key === 'supply' && TRAIL_ONLY.has(n.scenario) && phoneAtCamp()) return; if (n.key === 'supply') { vibrate([200, 100, 200]); showBanner(n.message, n.severity === 'alarm'); say(n.title || n.message); loadSupplies(); return; } const k = n.key || 'shade'; vibrate([200, 100, 200]); showBanner(screenPhrase(k, n.params) || n.message, /Over|Dry|Empty/.test(k)); say(k, n.params); });
    socket.on('explorer:prompt', (p, ack) => { showPrompt(p); ack?.('shown'); });
    socket.on('supplies:update', () => { loadSupplies(); verdictSoon(); });
    socket.on('storm:update', (x) => { storm = x; renderStorm(); verdictSoon(); });
    socket.on('mission:update', (m) => { missionCfg = m; renderMission(); loadTasks().catch(() => {}); });
    socket.on('camp:update', (c) => { if (!cfg) return; cfg.camp = c.camp; cfg.helipad = c.helipad; store.set('cfg', cfg); moveCampOnMap(); renderCamp(); });
    socket.on('explorer:ok', hidePrompt);
    socket.on('dispatch', (d) => {
      if (d.unit === 'QrX16') { setRescuePhase('dispatched'); say('coming'); }
      else { showBanner('L’hélicoptère arrive à la zone d’atterrissage.', true, 30000); say('L’hélicoptère arrive à la zone d’atterrissage.'); }
    });
    socket.on('power:update', (v) => { renderPower(v); verdictSoon(); refreshPackSoon(); (v.full || []).forEach((n) => toast(`${n} : chargé à fond.`)); (v.empty || []).forEach((n) => toast(`${n} : batterie vide.`)); });
    socket.on('sat:message', (m) => {
      if (m.sender === 'hq') { vibrate([120, 80, 120]); showBanner(`La base : ${m.text}`, false, 15000); say(m.text); }
      if (!$('sat').hidden && m.sender !== 'explorer') addSatMsg(m);
    });
    socket.on('delivery:update', (d) => { delivery = d; verdictSoon(); renderInbound(); renderBots(); rmtFollow(); });
    socket.on('remote:update', (e) => { if (e.event === 'horn') { bots.hornAt = Date.now(); renderBots(); } rmtFollow(); if (e.event === 'arrived') { vibrate([200, 100, 200]); toast('QrX16 est là.'); } });
    socket.on('robot:position', (r) => { updateRobot(r); if (r.id === 'QrX16') { Object.assign(rover, r); rmtFollow(); if (RESCUE_VIEW[rescuePhase]) renderRescue(); } });
    socket.on('alert:raised', (a) => {
      if (a.kind === 'snake' || a.kind === 'scorpion') { bots.sighting = a; renderBots(); }
      if (a.kind === 'snake') { vibrate([100, 50, 100, 50, 100]); showBanner('CH2019 a repéré un serpent près du camp. Regardez où vous marchez.', true); say('snake'); }
    });
    socket.on('packlist:update', (p) => { renderPack(p); verdictSoon(); });
    socket.on('task:done', () => { if (!$('tab-tasks').hidden) void loadTasks(); });
  }

  // ── Start ─────────────────────────────────────────────────────
  $('start-btn').onclick = async () => {
    $('start-btn').disabled = true;
    // Speech must be unlocked from a tap on iOS.
    if ('speechSynthesis' in window) speechSynthesis.speak(new SpeechSynthesisUtterance(''));
    const hasMotion = await enableMotion();
    enableGps();
    void enableBattery();
    $('sensor-note').textContent = hasMotion
      ? 'Capteur de mouvement actif.'
      : 'Pas de capteur de mouvement ici (ordinateur ?). Utilisez un téléphone pour le suivi des mouvements.';
    $('start').hidden = true;
    $('app').hidden = false;
    map?.invalidateSize();
    setInterval(sendTelemetry, TELEMETRY_EVERY_MS);
    setTimeout(sendTelemetry, 1500);
    // First reaction test sets his personal baseline.
    setTimeout(() => void reactionTest(), 1200);
    say('hello');
  };


  // ── Traversée sous la Manche (défi Getlink-Eurotunnel) ───────────────────────────
  // A scripted 4-minute crossing: the link is cut for real (no API, no socket), the phone keeps
  // working from what it has, and the screen reacts to the crossing's events. Readings, water and
  // SOS wait on the phone and leave at the tunnel exit. The base is told beforehand, so the planned
  // silence does not set off the "silent phone" alarm.
  const CROSSING_S = 240;
  const EN = {
    'Vigilance': 'Alertness', 'Prêt': 'Ready', 'En attente de la première mesure': 'Waiting for the first reading',
    'Jour': 'Day', 'sur 121': 'of 121', 'Camp de base': 'Base camp', 'En attente du GPS': 'Waiting for GPS',
    'Je suis au camp': 'I am at camp', 'Test de réaction': 'Reaction test', 'Eau et nourriture du jour': 'Today’s water and food',
    'L objectif selon la chaleur': 'L goal for the heat', 'kcal objectif selon la marche': 'kcal goal for the walk',
    'Sels': 'Salts', 'En-cas': 'Snack', 'Repas': 'Meal', 'Annuler le dernier': 'Undo last',
    'NAMIB · SECTEUR 7': 'NAMIB · SECTOR 7', 'Vous': 'You', 'Zone hélicoptère': 'Helicopter zone',
    'Vos robots, en direct': 'Your robots, live', 'Air °C': 'Air °C', 'Ressenti °C': 'Feels like °C', 'Humidité %': 'Humidity %',
    'Vent km/h': 'Wind km/h', 'La sortie du jour': 'Today’s outing', 'Ouvrir la liste du sac': 'Open the pack list',
    'Réserves': 'Supplies', 'Endurance': 'Stamina', "Jours d'eau": 'Days of water', 'Jours de vivres': 'Days of food', 'Feu': 'Fire',
    'Le sac pour la sortie': 'The pack for the outing', 'Sortie': 'Outing', 'Scanner': 'Scan', 'Vérifier': 'Check',
    'Visez une étiquette ORBIT': 'Aim at an ORBIT label', 'Fermer la caméra': 'Close camera',
    'Remplir le sac au camp': 'Fill the pack at camp', "Points d'eau": 'Water points', 'Départ bloqué': 'Departure blocked',
    'Routines du camp': 'Camp routines', "Aujourd'hui au camp": 'Today at camp', 'Pourquoi mon score est à': 'Why my score is',
    'Rien ne le fait baisser.': 'Nothing is lowering it.', 'Changements récents': 'Recent changes',
    "Aucun changement pour l'instant.": 'No change yet.', 'Journal du corps': 'Body log', 'Mes signaux': 'My signals',
    'Aucune ceinture connectée': 'No strap connected', 'Connecter la ceinture': 'Connect the strap', 'Pas / min': 'Steps / min',
    'Irrégularité de la marche': 'Gait irregularity', 'Réaction ms': 'Reaction ms', 'Batterie du téléphone': 'Phone battery',
    'En attente hors ligne': 'Waiting offline', 'Mesures envoyées': 'Readings sent', 'Ce qui a fait baisser mon score': 'What lowered my score',
    'Rien. Tous les signaux sont normaux.': 'Nothing. All signals are normal.', 'Réglages': 'Settings',
    'Me placer près du camp du Namib (démo)': 'Place me near the Namib camp (demo)', 'Lire les alertes à voix haute': 'Read alerts aloud',
    'Tester la voix': 'Test the voice', 'Imprimer les étiquettes du matériel': 'Print gear labels', 'maintenir': 'hold',
    'Direct': 'Live', 'Carte': 'Map', 'Sac': 'Pack', 'Camp': 'Camp', 'Moi': 'Me',
    'Tout va bien': 'All good', 'Ralentissez': 'Slow down', 'Stop. Reposez-vous.': 'Stop. Rest.', 'Reposez-vous': 'Rest',
    'Tous les signaux sont normaux': 'All signals are normal', 'Vous êtes au camp': 'You are at camp', 'Attention': 'Caution',
    'Traversée sous la Manche': 'Crossing under the Channel', 'Événement suivant': 'Next event', 'Terminer la traversée': 'End the crossing',
    'Lancer la traversée sous la Manche': 'Start the Channel crossing', 'Hors connexion': 'Offline',
    'Quiz en famille (sans réseau)': 'Family quiz (no network)',
  };
  const originals = new Map(); // text node → French text
  function translateNode(n) {
    const raw = n.nodeValue, key = raw.trim();
    if (!key || !EN[key]) return;
    originals.set(n, raw);
    n.nodeValue = raw.replace(key, EN[key]);
  }
  function walkText(root, fn) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) if (!n.parentElement?.closest('#family, script, style')) fn(n);
  }
  const englishObserver = new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'characterData') translateNode(m.target);
      m.addedNodes.forEach((n) => (n.nodeType === 3 ? translateNode(n) : n.nodeType === 1 && walkText(n, translateNode)));
    }
  });
  function setEnglish(on) {
    if (on) {
      walkText(document.body, translateNode);
      englishObserver.observe(document.body, { subtree: true, childList: true, characterData: true });
      document.documentElement.lang = 'en';
    } else {
      englishObserver.disconnect();
      for (const [n, fr] of originals) if (n.isConnected && EN[fr.trim()] && n.nodeValue.trim() === EN[fr.trim()]) n.nodeValue = fr;
      originals.clear();
      document.documentElement.lang = 'fr';
    }
    lang = on ? 'en' : 'fr';
    pickVoice();
  }

  const shake = () => { if (!matchMedia('(prefers-reduced-motion: reduce)').matches) { document.body.classList.remove('shake'); void document.body.offsetWidth; document.body.classList.add('shake'); } vibrate([80, 60, 120, 60, 80]); };
  const EVENTS = [
    { at: 0, key: 'board', fr: 'Embarquement. La liaison est coupée : ORBIT continue avec ce qu’il a sur le téléphone.', en: 'Boarding. The link is cut: ORBIT keeps working from what is on the phone.',
      run: () => {} },
    { at: 20, key: 'waves', fr: 'Remous sous la Manche. Tenez bien le téléphone.', en: 'Rough water under the Channel. Hold the phone tight.', run: shake },
    { at: 40, key: 'tunnel', fr: 'Entrée dans le tunnel : mode sombre.', en: 'Into the tunnel: dark mode.', run: () => document.body.classList.add('tunnel') },
    { at: 80, key: 'uk', fr: 'Contrôle britannique : l’interface passe en anglais.', en: 'UK border check: the interface is now in English.', run: () => setEnglish(true) },
    { at: 110, key: 'family', fr: 'Pause en famille : un quiz bilingue, sans réseau.', en: 'Family break: a bilingual quiz, no network needed.', run: () => openFamily() },
    { at: 150, key: 'waves2', fr: 'Encore quelques remous.', en: 'A little more rough water.', run: shake },
    { at: 200, key: 'france', fr: 'Retour côté français : l’interface repasse en français.', en: 'Back on the French side: the interface is French again.', run: () => setEnglish(false) },
    { at: 225, key: 'exit', fr: 'Sortie du tunnel : retour à la lumière.', en: 'Out of the tunnel: back to daylight.', run: () => document.body.classList.remove('tunnel') },
  ];
  let crossTimer = null, crossStart = 0, crossNext = 0;
  function crossingShow(ev) {
    $('cross-event').textContent = lang === 'en' ? ev.en : ev.fr;
    $('cross-event').dataset.key = ev.key;
    say(lang === 'en' ? ev.en : ev.fr);
  }
  function crossingTick(force = false) {
    const t = (Date.now() - crossStart) / 1000;
    while (crossNext < EVENTS.length && (force || EVENTS[crossNext].at <= t)) {
      const ev = EVENTS[crossNext++];
      if (force) crossStart = Date.now() - ev.at * 1000; // "next event" jumps the clock forward too
      ev.run(); crossingShow(ev);
      if (force) break;
    }
    const left = Math.max(0, CROSSING_S - Math.round((Date.now() - crossStart) / 1000));
    $('cross-clock').textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
    $('cross-queue').textContent = lang === 'en'
      ? `${queue.length} readings and ${outbox.length} entries waiting on the phone`
      : `${queue.length} mesures et ${outbox.length} saisies en attente sur le téléphone`;
    if (left === 0) void endCrossing();
  }
  async function startCrossing() {
    if (crossing.active) return;
    if ($('app').hidden) return toast('Commencez la journée avant la traversée.');
    // Tell the base first, while there is still a link: 5 min of planned silence.
    try { await api('/explorer/blackout', { method: 'POST', body: { minutes: 5 } }); }
    catch (err) { return toast(err.status === 409 ? err.message : 'Pas de liaison avec la base : impossible d’annoncer la coupure. Traversée annulée.'); }
    crossing.active = crossing.offline = true;
    socket?.disconnect();
    $('conn').className = 'conn off';
    $('crossing').hidden = false;
    document.body.classList.add('crossing');
    crossStart = Date.now(); crossNext = 0;
    crossingTick();
    crossTimer = setInterval(crossingTick, 1000);
  }
  async function endCrossing() {
    if (!crossing.active) return;
    clearInterval(crossTimer);
    crossing.active = crossing.offline = false;
    setEnglish(false);
    document.body.classList.remove('tunnel', 'shake', 'crossing');
    $('family').hidden = true;
    $('crossing').hidden = true;
    const waiting = queue.length + outbox.length;
    socket?.connect();
    await flushOutbox();
    api('/explorer/blackout', { method: 'POST', body: { minutes: 0 } }).catch(() => {});
    toast(`Arrivée. Liaison rétablie : ${waiting} élément${waiting > 1 ? 's' : ''} envoyé${waiting > 1 ? 's' : ''} à la base.`);
    say('Arrivée. La liaison est rétablie.');
  }
  $('cross-start').onclick = () => void startCrossing();
  $('cross-next').onclick = () => crossingTick(true);
  $('cross-end').onclick = () => void endCrossing();

  // Family break: a bilingual quiz, both languages side by side, all on the phone.
  const QUIZ = [
    { fr: 'Combien de temps dure la traversée sous la Manche ?', en: 'How long does the crossing under the Channel take?', a: [['20 min', '20 min'], ['35 min', '35 min'], ['2 h', '2 h']], ok: 1 },
    { fr: 'Le tunnel sous la Manche a ouvert en…', en: 'The Channel Tunnel opened in…', a: [['1974', '1974'], ['1994', '1994'], ['2004', '2004']], ok: 1 },
    { fr: 'Dans le désert, quand faut-il marcher ?', en: 'In the desert, when should you walk?', a: [['À midi', 'At noon'], ['À l’aube et le soir', 'At dawn and in the evening'], ['Peu importe', 'Any time']], ok: 1 },
    { fr: 'Par 40 °C, combien d’eau faut-il environ par heure de marche ?', en: 'At 40 °C, how much water per hour of walking?', a: [['Un verre', 'One glass'], ['Environ 1 litre', 'About 1 litre'], ['5 litres', '5 litres']], ok: 1 },
    { fr: 'Le Namib est l’un des plus vieux déserts du monde. Où est-il ?', en: 'The Namib is one of the oldest deserts. Where is it?', a: [['Namibie', 'Namibia'], ['Mexique', 'Mexico'], ['Mongolie', 'Mongolia']], ok: 0 },
    { fr: 'Comment dit-on « eau » en anglais ?', en: 'What is « eau » in English?', a: [['Water', 'Water'], ['Wind', 'Wind'], ['Wave', 'Wave']], ok: 0 },
    { fr: 'Que fait le rover QrX16 si Stéphane ne répond plus ?', en: 'What does the QrX16 rover do if Stéphane stops answering?', a: [['Il dort', 'It sleeps'], ['Il part le chercher', 'It goes to find him'], ['Il chante', 'It sings']], ok: 1 },
    { fr: 'Comment dit-on « tunnel » en anglais ?', en: 'What is « tunnel » in English?', a: [['Tunnel', 'Tunnel'], ['Bridge', 'Bridge'], ['Boat', 'Boat']], ok: 0 },
  ];
  let quiz = { i: 0, score: 0 };
  function openFamily() { quiz = { i: 0, score: 0 }; $('family').hidden = false; renderQuiz(); }
  function renderQuiz() {
    const q = QUIZ[quiz.i], box = $('family-body');
    if (!q) {
      box.innerHTML = `<p class="fam-q">${quiz.score} / ${QUIZ.length}</p><p class="fam-en">${quiz.score >= 6 ? 'Bravo, équipage ! · Well done, crew!' : 'Bien joué, on recommence ? · Nice try, play again?'}</p>
        <div class="fam-a"><button type="button" class="btn" data-fam="again">Rejouer · Play again</button><button type="button" class="btn-line" data-fam="close">Fermer · Close</button></div>`;
      return;
    }
    box.innerHTML = `<p class="fine">Question ${quiz.i + 1} / ${QUIZ.length}</p><p class="fam-q">${esc(q.fr)}</p><p class="fam-en">${esc(q.en)}</p>
      <div class="fam-a">${q.a.map(([f, e], k) => `<button type="button" class="btn" data-fam="${k}">${esc(f)}${f !== e ? `<small>${esc(e)}</small>` : ''}</button>`).join('')}</div>`;
  }
  $('family').addEventListener('click', (e) => {
    const b = e.target.closest('[data-fam]');
    if (!b) return;
    const v = b.dataset.fam;
    if (v === 'close') { $('family').hidden = true; return; }
    if (v === 'again') { openFamily(); return; }
    if (b.closest('.fam-a').dataset.done) return;
    b.closest('.fam-a').dataset.done = '1';
    const q = QUIZ[quiz.i], right = Number(v) === q.ok;
    if (right) quiz.score++;
    b.classList.add(right ? 'fam-ok' : 'fam-no');
    if (!right) b.parentElement.children[q.ok].classList.add('fam-ok');
    setTimeout(() => { quiz.i++; renderQuiz(); }, 1100);
  });
  $('family-open').onclick = openFamily;
  if (new URLSearchParams(location.search).has('traversee')) toast('Traversée : ouvrez l’onglet Moi, puis « Lancer la traversée sous la Manche ».');

  async function boot() {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
    // Remember the last config so the app still opens with no signal.
    cfg = await api('/config').then((c) => { store.set('cfg', c); return c; }).catch(() => store.get('cfg', null));
    if (!cfg) throw new Error('pas encore de connexion. Ouvrez ORBIT une première fois avec du réseau.');
    initMap();
    connect(); // Socket.IO buffers readings and reconnects by itself when signal returns
    api('/robots').then((rs) => { const r = rs.find((x) => x.id === 'QrX16'); if (r) Object.assign(rover, r); rs.forEach(updateRobot); }).catch(() => {});
    api('/supplies/delivery').then((d) => { delivery = d; renderInbound(); }).catch(() => {});
    const results = await Promise.allSettled([loadPack(), loadWeather(), loadTasks(), loadSupplies(), loadPower(), loadMission(), api('/storm').then((x) => { storm = x; renderStorm(); })]);
    if (results.some((r) => r.status === 'rejected')) toast('Pas de réseau. ORBIT affiche ce qu’il a et se synchronisera au retour du signal.');
    await loadVerdict().catch(() => {});
    setInterval(() => { loadWeather().catch(() => {}); loadVerdict().catch(() => {}); }, 60000);
  }
  boot().catch((err) => toast('ORBIT injoignable : ' + err.message));
})();
