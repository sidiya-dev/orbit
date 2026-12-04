// ORBIT · Traversée sous la Manche (défi Getlink-Eurotunnel).
// A page of its own, next to ORBIT: it reads ORBIT's public briefing (no key, nothing written),
// keeps the last copy on the phone, and stays usable with no network. A scripted crossing cuts
// the link for real and makes the page react to the crossing's events.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get: (k, d) => { try { return JSON.parse(localStorage.getItem('orbit-traversee.' + k)) ?? d; } catch { return d; } },
    set: (k, v) => { try { localStorage.setItem('orbit-traversee.' + k, JSON.stringify(v)); } catch { /* full */ } },
  };

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js', { scope: './' }).catch(() => {});

  // ── Two languages ─────────────────────────────────────────────
  const T = {
    fr: {
      kicker: 'ORBIT · Défi Getlink-Eurotunnel', title: 'Traversée sous la Manche', online: 'En ligne', offline: 'Hors connexion', weak: 'Signal faible',
      tries: (n, ok) => `Signal faible : ${n} essai${n > 1 ? 's' : ''}, ${ok} réussi${ok > 1 ? 's' : ''}. La dernière copie reste affichée.`, cut: 'Liaison coupée : aucune requête ne part. La page vit sur sa dernière copie.',
      crossing: 'Traversée en cours', next: 'Événement suivant', arrive: 'Arrivée', voice: 'Voix', quizReady: 'Le quiz est prêt : jouer', end: 'Terminer la traversée',
      intro: 'Stéphane prépare sa sortie dans le Namib. Ici, sa famille suit le briefing d’ORBIT depuis le Shuttle : pendant 35 minutes sous la Manche, la connexion coupe. La page garde la dernière copie, note tout sur le téléphone et se remet à jour à la sortie.',
      start: 'Lancer la traversée', startNote: 'Quatre minutes de démonstration : signal faible à l’embarquement, liaison réellement coupée dans le tunnel, puis retour progressif.',
      briefing: 'Le briefing de Stéphane', day: 'Jour de mission', heat: 'Pic de chaleur', water: 'Eau en réserve', pack: 'Sac',
      log: 'Carnet de bord', logNote: 'Un mot pour Stéphane, noté même sans réseau. Il attend sur ce téléphone et part vers la base dès que la liaison revient : Stéphane le lit dans ses messages satellite.', pending: 'en attente du réseau', sent: 'envoyé à Stéphane', notesSent: (n) => (n > 1 ? `${n} mots envoyés à Stéphane.` : 'Mot envoyé à Stéphane.'),
      notePh: 'Bonne route, Stéphane !', add: 'Noter', family: 'Pause en famille', familyNote: 'Un quiz bilingue et un jeu de saut, sans réseau, pour passer le temps sous la mer.',
      play: 'Jouer au quiz', jump: 'Saute, Shuttle !', back: 'Retour à ORBIT', fresh: (t, live) => (live ? `À jour · ${t}` : `Dernière copie · ${t}`), none: 'Pas encore de copie : ouvrez cette page une fois avec du réseau.',
      go: 'Feu vert', wait: 'Attendre', no: 'Ne pas partir', of: 'sur', packed: (p, t) => `${p} / ${t} prêts`,
      noteSaved: 'Noté. Il part dès que la liaison revient.', arrived: 'Arrivée. Liaison rétablie, briefing remis à jour.', startFirst: 'Déjà en traversée.',
    },
    en: {
      kicker: 'ORBIT · Getlink-Eurotunnel challenge', title: 'Crossing under the Channel', online: 'Online', offline: 'Offline', weak: 'Weak signal',
      tries: (n, ok) => `Weak signal: ${n} attempt${n > 1 ? 's' : ''}, ${ok} got through. The last copy stays on screen.`, cut: 'Link cut: no request goes out. The page runs on its last copy.',
      crossing: 'Crossing in progress', next: 'Next event', arrive: 'Arrival', voice: 'Voice', quizReady: 'The quiz is ready: play', end: 'End the crossing',
      intro: 'Stéphane is getting ready for his outing in the Namib. Here, his family follows ORBIT’s briefing from the Shuttle: for 35 minutes under the Channel, the connection drops. The page keeps the last copy, notes everything on the phone and catches up at the exit.',
      start: 'Start the crossing', startNote: 'A four-minute demo: weak signal at boarding, link really cut in the tunnel, then a gradual return.',
      briefing: 'Stéphane’s briefing', day: 'Mission day', heat: 'Peak heat', water: 'Water in stock', pack: 'Pack',
      log: 'Logbook', logNote: 'A word for Stéphane, written even with no network. It waits on this phone and goes to the base as soon as the link is back: Stéphane reads it in his satellite messages.', pending: 'waiting for the network', sent: 'sent to Stéphane', notesSent: (n) => (n > 1 ? `${n} notes sent to Stéphane.` : 'Note sent to Stéphane.'),
      notePh: 'Safe travels, Stéphane!', add: 'Save', family: 'Family break', familyNote: 'A bilingual quiz and a jumping game, no network needed, to pass the time under the sea.',
      play: 'Play the quiz', jump: 'Jump, Shuttle!', back: 'Back to ORBIT', fresh: (t, live) => (live ? `Up to date · ${t}` : `Last copy · ${t}`), none: 'No copy yet: open this page once with a network.',
      go: 'Go', wait: 'Wait', no: 'Do not go', of: 'of', packed: (p, t) => `${p} / ${t} ready`,
      noteSaved: 'Saved. It goes out as soon as the link is back.', arrived: 'Arrived. Link back, briefing updated.', startFirst: 'Already crossing.',
    },
  };
  // ORBIT's check details are French sentences. The page knows each one it can receive and
  // gives the English version at the UK border; numbers switch to English style (37.2, 40,400).
  const DETAIL_EN = [
    [/^pic (\S+) °C, vent jusqu’à (\S+) km\/h sur (\d+) jours?$/, 'peak $1 °C, wind up to $2 km/h over $3 days'],
    [/chaleur extrême maintenant/g, 'extreme heat now'], [/forte chaleur maintenant/g, 'strong heat now'],
    [/pic prévu/g, 'forecast peak'], [/vent de tempête de sable/g, 'sandstorm wind'], [/vent fort/g, 'strong wind'],
    [/orage prévu à/g, 'thunderstorm expected at'], [/tempête de sable prévu à/g, 'sandstorm expected at'], [/fortes pluies prévu à/g, 'heavy rain expected at'],
    [/^(\d\d:\d\d) heure de mission : attendez le lever du soleil$/, '$1 mission time: wait for sunrise'],
    [/^(\d\d:\d\d) : heures les plus chaudes, partez à l’aube ou en fin d’après-midi$/, '$1: the hottest hours, leave at dawn or late afternoon'],
    [/^(\d\d:\d\d) heure de mission$/, '$1 mission time'],
    [/^jour (\d+) sur (\d+), retour au jour (\d+)$/, 'day $1 of $2, back on day $3'],
    [/^plus que (\d+) jours? de mission, la sortie en dure (\d+)$/, 'only $1 mission days left, the outing takes $2'],
    [/^tout l’indispensable est dans le sac$/, 'everything essential is packed'],
    [/^(\d+) à mettre dans le sac : /, '$1 still to pack: '],
    [/^toutes à (\d+) % ou plus$/, 'all at $1 % or more'],
    [/^eau (\S+) L, vivres (.+) kcal en réserve$/, 'water $1 L, food $2 kcal in stock'],
    [/^pas assez en réserve : /, 'not enough in stock: '], [/eau (\S+) sur (\S+) L/g, 'water $1 of $2 L'],
    [/vivres (\S+) sur (\S+) kcal/g, 'food $1 of $2 kcal'], [/sels (\S+) sur (\S+)/g, 'salts $1 of $2'],
    [/^prêt, batterie (\d+) %$/, 'ready, battery $1 %'], [/^en livraison, attendez son retour$/, 'out on a delivery, wait for its return'],
    [/^en secours, attendez son retour$/, 'on a rescue, wait for its return'], [/^en route, attendez son retour$/, 'on the move, wait for its return'],
    [/^batterie (\d+) % \(il faut (\d+) %\), en charge au camp$/, 'battery $1 % (needs $2 %), charging at camp'], [/^introuvable$/, 'not found'],
  ];
  function detailText(fr) {
    if (lang !== 'en') return fr;
    let out = String(fr);
    for (const [re, en] of DETAIL_EN) out = out.replace(re, en);
    return out.replace(/(\d),(\d)/g, '$1.$2').replace(/(\d)[\u202f\u00a0 ](\d{3})/g, '$1,$2');
  }
  const CHECK_EN = { 'Météo': 'Weather', 'Lumière du jour': 'Daylight', 'Jours de mission': 'Mission days', 'Sac': 'Pack', 'Batteries': 'Batteries', 'Réserves': 'Supplies', 'Rover': 'Rover', 'QrX16': 'QrX16' };
  let lang = 'fr';
  const t = (k, ...a) => { const v = T[lang][k]; return typeof v === 'function' ? v(...a) : v; };
  function applyLang() {
    document.documentElement.lang = lang;
    document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    document.querySelectorAll('[data-i18n-ph]').forEach((el) => { el.placeholder = t(el.dataset.i18nPh); });
    renderLink(); renderBriefing(); renderSteps(); if (typeof renderNotes === 'function') renderNotes();
  }

  // ── Voice and toast ───────────────────────────────────────────
  let voiceOn = store.get('voice', false);
  function renderVoice() { const b = $('voice'); if (b) { b.setAttribute('aria-pressed', String(voiceOn)); b.textContent = `${t('voice')} : ${voiceOn ? 'oui' : 'non'}`.replace('oui', lang === 'en' ? 'on' : 'oui').replace('non', lang === 'en' ? 'off' : 'non'); } }
  function say(text) {
    if (!voiceOn || !('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang === 'en' ? 'en-GB' : 'fr-FR';
    const v = speechSynthesis.getVoices().find((x) => x.lang.toLowerCase().startsWith(lang));
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  }
  let toastT;
  function toast(msg) { const el = $('toast'); el.textContent = msg; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, 4000); }

  // ── The link ──────────────────────────────────────────────────
  // The link during the crossing: good → weak (slow, many requests lost) → cut in the tunnel → weak → good.
  const crossing = { active: false, link: 'good', tries: 0, ok: 0 };
  const online = () => navigator.onLine && crossing.link !== 'cut';
  function renderLink() {
    const state = !navigator.onLine || crossing.link === 'cut' ? 'off' : crossing.link === 'weak' ? 'weak' : 'on';
    $('link').className = 'link ' + state;
    $('link').textContent = t(state === 'off' ? 'offline' : state === 'weak' ? 'weak' : 'online');
    const d = $('link-detail');
    if (d) d.textContent = !crossing.active ? '' : crossing.link === 'cut' ? t('cut') : crossing.link === 'weak' ? t('tries', crossing.tries, crossing.ok) : '';
  }
  function setLink(state) { crossing.link = state; crossing.tries = 0; crossing.ok = 0; renderLink(); renderBriefing(); if (state === 'weak') void refresh(); }
  // A weak signal, as in the Shuttle near the portals: each request waits 1.5–3 s and most are lost.
  async function weakFetch(url) {
    crossing.tries++; renderLink();
    await new Promise((r) => setTimeout(r, 1500 + Math.random() * 1500));
    if (crossing.link !== 'weak' || Math.random() < 0.65) throw new Error('lost');
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 4000);
    try { const r = await fetch(url, { cache: 'no-store', signal: ctl.signal }); crossing.ok++; renderLink(); return r; } finally { clearTimeout(to); }
  }
  setInterval(() => { if (crossing.active && crossing.link === 'weak') void refresh(); }, 6000);
  window.addEventListener('online', () => { renderLink(); void refresh(); });
  window.addEventListener('offline', renderLink);

  // ── The briefing: ORBIT's public endpoint, last copy kept ─────
  let brief = store.get('brief', null);
  let briefAt = store.get('briefAt', 0);
  let live = false;
  async function refresh() {
    if (!online()) { live = false; renderBriefing(); return; }
    try {
      const r = crossing.link === 'weak' ? await weakFetch('/api/public/briefing') : await fetch('/api/public/briefing', { cache: 'no-store' });
      if (!r.ok) throw new Error(String(r.status));
      brief = await r.json(); briefAt = Date.now(); live = true;
      store.set('brief', brief); store.set('briefAt', briefAt);
    } catch { live = false; }
    renderBriefing();
    if (live) void sendNotes();
  }
  const nf = (n, d = 0) => Number(n).toLocaleString(lang === 'en' ? 'en-GB' : 'fr-FR', { maximumFractionDigits: d });
  function renderBriefing() {
    if (!brief) { $('verdict').textContent = t('none'); $('fresh').textContent = ''; return; }
    const hm = new Date(briefAt).toLocaleTimeString(lang === 'en' ? 'en-GB' : 'fr-FR', { hour: '2-digit', minute: '2-digit' });
    $('fresh').textContent = t('fresh', hm, live && online());
    // ORBIT's own verdict (GO / WAIT / NO_GO), the same one the phone shows.
    const v = String(brief.verdict || '').toUpperCase();
    const word = v === 'GO' ? 'go' : v === 'WAIT' ? 'wait' : 'no';
    $('verdict').className = 'verdict v-' + word;
    $('verdict').textContent = t(word);
    $('f-day').textContent = brief.mission ? `${brief.mission.day} ${t('of')} ${brief.mission.of}` : '--';
    $('f-heat').textContent = brief.weather ? `${nf(brief.weather.peakC)} °C` : '--';
    $('f-water').textContent = brief.stock ? `${nf(brief.stock.waterL)} L` : '--';
    $('f-pack').textContent = brief.pack ? t('packed', brief.pack.packed, brief.pack.total) : '--';
    $('checks').innerHTML = (brief.checks || []).map((c) =>
      `<li class="c-${esc(c.level)}"><b>${esc(lang === 'en' ? CHECK_EN[c.label] || c.label : c.label)}</b><span>${esc(detailText(c.detail))}</span></li>`).join('');
  }

  // ── Logbook: written offline, sent to Stéphane when the link is back ──
  // Each note waits on the phone with its own id; once ORBIT accepts it, it is marked sent and never sent twice.
  const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
  let notes = store.get('notes', []).map((n) => ({ id: n.id || newId(), sent: !!n.sent, ...n }));
  let sending = false;
  async function sendNotes() {
    if (sending || !online() || crossing.link === 'weak') return;
    const waiting = notes.filter((n) => !n.sent);
    if (!waiting.length) return;
    sending = true; let done = 0;
    for (const n of waiting) {
      try {
        const r = await fetch('/api/public/family-note', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: n.id, text: n.text, writtenAt: n.ts }) });
        if (!r.ok) break; // rate limited or server down: try again on the next refresh
        n.sent = true; done++;
      } catch { break; }
    }
    sending = false;
    store.set('notes', notes); renderNotes();
    if (done) toast(t('notesSent', done));
  }
  function renderNotes() {
    $('notes').innerHTML = notes.slice(-6).reverse().map((n) =>
      `<li><span class="mono">${new Date(n.ts).toLocaleTimeString(lang === 'en' ? 'en-GB' : 'fr-FR', { hour: '2-digit', minute: '2-digit' })}</span> ${esc(n.text)} <small class="note-state ${n.sent ? 'sent' : 'pending'}">${t(n.sent ? 'sent' : 'pending')}</small></li>`).join('');
  }
  $('note-form').onsubmit = (e) => {
    e.preventDefault();
    const text = $('note').value.trim();
    if (!text) return;
    notes.push({ id: newId(), text, ts: Date.now(), sent: false }); store.set('notes', notes);
    $('note').value = ''; renderNotes(); toast(t('noteSaved')); void sendNotes();
  };

  // ── The crossing ──────────────────────────────────────────────
  const CROSSING_S = 240;
  const shake = () => {
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) { document.body.classList.remove('shake'); void document.body.offsetWidth; document.body.classList.add('shake'); }
    if (navigator.userActivation?.hasBeenActive) try { navigator.vibrate?.([80, 60, 120, 60, 80]); } catch { /* none */ }
  };
  const EVENTS = [
    { at: 0, fr: 'Embarquement : le signal faiblit. La page réessaie toute seule et garde sa dernière copie.', en: 'Boarding: the signal is getting weak. The page retries by itself and keeps its last copy.', key: 'board', short: ['Embarquement', 'Boarding'], run: () => setLink('weak') },
    { at: 20, fr: 'Remous sous la Manche : l’écran tremble.', en: 'Rough water under the Channel: the screen shakes.', key: 'waves', short: ['Remous', 'Rough water'], run: shake },
    { at: 40, fr: 'Entrée dans le tunnel : mode sombre.', en: 'Into the tunnel: dark mode.', key: 'tunnel', short: ['Tunnel', 'Tunnel'], run: () => { document.body.classList.add('tunnel'); setLink('cut'); } },
    { at: 80, fr: 'Contrôle britannique : la page passe en anglais.', en: 'UK border check: the page is now in English.', key: 'uk', short: ['Contrôle britannique', 'UK border'], run: () => { lang = 'en'; applyLang(); } },
    { at: 110, fr: 'Pause en famille : un quiz bilingue, sans réseau.', en: 'Family break: a bilingual quiz, no network needed.', key: 'family', short: ['Pause en famille', 'Family break'], run: () => { $('quiz-ready').hidden = false; } },
    { at: 200, fr: 'Retour côté français : la page repasse en français.', en: 'Back on the French side: the page is French again.', key: 'fr', short: ['Retour en France', 'Back in France'], run: () => { lang = 'fr'; applyLang(); $('quiz').hidden = true; $('quiz-ready').hidden = true; } },
    { at: 225, fr: 'Sortie du tunnel : retour à la lumière, le signal revient doucement.', en: 'Out of the tunnel: back to daylight, the signal is slowly coming back.', key: 'exit', short: ['Sortie du tunnel', 'Tunnel exit'], run: () => { document.body.classList.remove('tunnel'); setLink('weak'); } },
  ];
  let timer = null, startAt = 0, nextI = 0;
  function renderSteps() {
    if ($('marks')) drawMarks();
    const last = nextI >= EVENTS.length; $('next').textContent = t(last ? 'arrive' : 'next'); $('next').dataset.arrive = last ? '1' : '';
    renderVoice();
    $('steps').innerHTML = EVENTS.map((ev, i) => `<li class="${i < nextI ? 'done' : ''}${i === nextI - 1 ? ' now' : ''}">${esc(ev.short[lang === 'en' ? 1 : 0])}</li>`).join('');
  }
  function show(ev) {
    const m = lang === 'en' ? ev.en : ev.fr;
    $('event').textContent = m;
    $('event-icon').innerHTML = ICONS[ev.key] || '';
    const card = $('event').parentElement; card.classList.remove('pop'); void card.offsetWidth; card.classList.add('pop');
    say(m); renderSteps();
  }

  // ── The scene: the Shuttle runs Coquelles → Folkestone and back, under the sea ──
  // Route position over the crossing (seconds → 0 at Coquelles, 1 at Folkestone). The tunnel is 0.1 → 0.9.
  const ROUTE = [[0, 0], [20, 0], [40, 0.1], [80, 1], [110, 1], [225, 0.1], [240, 0]];
  const routeAt = (sec) => {
    for (let i = 1; i < ROUTE.length; i++) {
      const [t1, p1] = ROUTE[i], [t0, p0] = ROUTE[i - 1];
      if (sec <= t1) return p0 + (p1 - p0) * ((sec - t0) / (t1 - t0 || 1));
    }
    return 0;
  };
  const tube = $('tube'), tubeLen = tube.getTotalLength();
  const at = (p) => tube.getPointAtLength(Math.max(0, Math.min(1, p)) * tubeLen);
  function drawMarks() {
    $('marks').innerHTML = EVENTS.map((ev, i) => {
      const pt = at(routeAt(ev.at));
      const off = i % 2 ? 12 : -12; // stagger so stops at the same place stay readable
      return `<g class="mark${i < nextI ? ' passed' : ''}"><circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="3.5"/><text x="${pt.x.toFixed(1)}" y="${(pt.y + off + 3).toFixed(1)}" text-anchor="middle">${i + 1}</text></g>`;
    }).join('');
  }
  let lastDir = 1;
  function drawTrain() {
    const sec = crossing.active ? (Date.now() - startAt) / 1000 : 0;
    const p = routeAt(sec), a = at(p), b = at(p + 0.004);
    const dir = routeAt(sec + 0.5) < p ? -1 : routeAt(sec + 0.5) > p ? 1 : lastDir;
    lastDir = dir;
    const ang = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
    $('train').setAttribute('transform', `translate(${a.x.toFixed(1)} ${a.y.toFixed(1)}) rotate(${ang.toFixed(1)}) scale(${dir} 1)`);
    const under = p > 0.12 && p < 0.88;
    $('journey').classList.toggle('under', under);
    $('depth').textContent = under ? (lang === 'en' ? 'about 75 m under the sea' : 'environ 75 m sous la mer') : '';
    if (crossing.active) requestAnimationFrame(drawTrain);
  }
  const ICONS = {
    board: '<svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="11" rx="3"/><path d="M4 11h16M8 16l-2 4M16 16l2 4"/><circle cx="8.5" cy="13.5" r="1"/><circle cx="15.5" cy="13.5" r="1"/></svg>',
    waves: '<svg viewBox="0 0 24 24"><path d="M2 9c2-2 4-2 6 0s4 2 6 0 4-2 6 0M2 14c2-2 4-2 6 0s4 2 6 0 4-2 6 0M2 19c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/></svg>',
    tunnel: '<svg viewBox="0 0 24 24"><path d="M3 21V12a9 9 0 0 1 18 0v9"/><path d="M7 21v-8a5 5 0 0 1 10 0v8"/><path d="M12 17v4"/></svg>',
    uk: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="1"/><path d="M3 5l18 14M21 5L3 19M12 5v14M3 12h18"/></svg>',
    family: '<svg viewBox="0 0 24 24"><circle cx="8" cy="7" r="2.5"/><circle cx="16" cy="7" r="2.5"/><circle cx="12" cy="13" r="2"/><path d="M4 21v-4a4 4 0 0 1 8 0M12 21v-4a4 4 0 0 1 8 0"/></svg>',
    fr: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="1"/><path d="M9 5v14M15 5v14"/></svg>',
    exit: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2"/></svg>',
  };
  function tick(force = false) {
    const el = (Date.now() - startAt) / 1000;
    if (force && nextI < EVENTS.length) { const ev = EVENTS[nextI++]; startAt = Date.now() - ev.at * 1000; ev.run(); show(ev); }
    while (!force && nextI < EVENTS.length && EVENTS[nextI].at <= el) { const ev = EVENTS[nextI++]; ev.run(); show(ev); }
    const left = Math.max(0, CROSSING_S - Math.round((Date.now() - startAt) / 1000));
    $('clock').textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
    if (left === 0) void endCrossing();
  }
  function startCrossing() {
    if (crossing.active) return toast(t('startFirst'));
    crossing.active = true;
    renderLink(); renderBriefing();
    $('crossing').hidden = false; $('intro').hidden = true;
    startAt = Date.now(); nextI = 0;
    tick(); timer = setInterval(tick, 1000);
    requestAnimationFrame(drawTrain);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  async function endCrossing() {
    if (!crossing.active) return;
    clearInterval(timer);
    crossing.active = false; crossing.link = 'good';
    lang = 'fr'; applyLang();
    document.body.classList.remove('tunnel', 'shake');
    $('quiz').hidden = true; $('quiz-ready').hidden = true; $('crossing').hidden = true; $('intro').hidden = false;
    await refresh();
    toast(t('arrived')); say(t('arrived'));
  }
  $('start').onclick = startCrossing;
  $('next').onclick = () => ($('next').dataset.arrive ? void endCrossing() : tick(true));
  $('voice').onclick = () => { voiceOn = !voiceOn; store.set('voice', voiceOn); if (!voiceOn && 'speechSynthesis' in window) speechSynthesis.cancel(); renderVoice(); };
  $('quiz-ready').onclick = () => { $('quiz-ready').hidden = true; openQuiz(); };
  $('end').onclick = () => void endCrossing();

  // ── Family quiz: both languages side by side ──────────────────
  const QUIZ = [
    { fr: 'Combien de temps dure la traversée sous la Manche ?', en: 'How long does the crossing under the Channel take?', a: [['20 min', '20 min'], ['35 min', '35 min'], ['2 h', '2 h']], ok: 1 },
    { fr: 'Le tunnel sous la Manche a ouvert en…', en: 'The Channel Tunnel opened in…', a: [['1974', '1974'], ['1994', '1994'], ['2004', '2004']], ok: 1 },
    { fr: 'Dans le désert, quand vaut-il mieux marcher ?', en: 'In the desert, when is it best to walk?', a: [['À midi', 'At noon'], ['À l’aube et le soir', 'At dawn and in the evening'], ['Peu importe', 'Any time']], ok: 1 },
    { fr: 'Par 40 °C, combien d’eau faut-il environ par heure de marche ?', en: 'At 40 °C, about how much water per hour of walking?', a: [['Un verre', 'One glass'], ['Environ 1 litre', 'About 1 litre'], ['5 litres', '5 litres']], ok: 1 },
    { fr: 'Le Namib est l’un des plus vieux déserts du monde. Où est-il ?', en: 'The Namib is one of the oldest deserts. Where is it?', a: [['Namibie', 'Namibia'], ['Mexique', 'Mexico'], ['Mongolie', 'Mongolia']], ok: 0 },
    { fr: 'Comment dit-on « eau » en anglais ?', en: 'What is « eau » in English?', a: [['Water', 'Water'], ['Wind', 'Wind'], ['Wave', 'Wave']], ok: 0 },
    { fr: 'Que fait le rover QrX16 si Stéphane ne répond plus ?', en: 'What does the QrX16 rover do if Stéphane stops answering?', a: [['Il dort', 'It sleeps'], ['Il part le chercher', 'It goes to find him'], ['Il chante', 'It sings']], ok: 1 },
    { fr: 'Comment dit-on « tunnel » en anglais ?', en: 'What is « tunnel » in English?', a: [['Tunnel', 'Tunnel'], ['Bridge', 'Bridge'], ['Boat', 'Boat']], ok: 0 },
    { fr: 'Quelle est la longueur du tunnel sous la Manche ?', en: 'How long is the Channel Tunnel?', a: [['Environ 15 km', 'About 15 km'], ['Environ 50 km', 'About 50 km'], ['Environ 150 km', 'About 150 km']], ok: 1 },
    { fr: 'À quelle profondeur sous la mer passe le tunnel, au plus bas ?', en: 'How deep under the sea does the tunnel go, at its lowest?', a: [['7 m', '7 m'], ['75 m', '75 m'], ['750 m', '750 m']], ok: 1 },
    { fr: 'Que transporte le Shuttle ?', en: 'What does the Shuttle carry?', a: [['Des avions', 'Planes'], ['Des voitures et des cars', 'Cars and coaches'], ['Des bateaux', 'Boats']], ok: 1 },
    { fr: 'Comment dit-on « sable » en anglais ?', en: 'What is « sable » in English?', a: [['Snow', 'Snow'], ['Salt', 'Salt'], ['Sand', 'Sand']], ok: 2 },
    { fr: 'Comment dit-on « bonne nuit » en anglais ?', en: 'What is « bonne nuit » in English?', a: [['Good morning', 'Good morning'], ['Good night', 'Good night'], ['Good luck', 'Good luck']], ok: 1 },
    { fr: 'Combien de jours dure la mission de Stéphane dans le Namib ?', en: 'How many days does Stéphane’s mission in the Namib last?', a: [['21', '21'], ['121', '121'], ['365', '365']], ok: 1 },
    { fr: 'Que fait le robot CH2019 ?', en: 'What does the CH2019 robot do?', a: [['Il garde le camp', 'It guards the camp'], ['Il fait la cuisine', 'It cooks'], ['Il pilote l’hélicoptère', 'It flies the helicopter']], ok: 0 },
    { fr: 'Quel animal vit dans le désert du Namib ?', en: 'Which animal lives in the Namib desert?', a: [['L’oryx', 'The oryx'], ['Le manchot', 'The penguin'], ['L’ours polaire', 'The polar bear']], ok: 0 },
  ];
  const PER_GAME = 8;
  // Each game draws 8 of the questions, in a new order, so a family can play again on the next crossing.
  const draw = () => { const a = QUIZ.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a.slice(0, PER_GAME); };
  let quiz = { i: 0, score: 0, qs: [] };
  function openQuiz() { quiz = { i: 0, score: 0, qs: draw() }; $('quiz').hidden = false; renderQuiz(); }
  function renderQuiz() {
    const q = quiz.qs[quiz.i], box = $('quiz-body');
    if (!q) {
      box.innerHTML = `<p class="q-big">${quiz.score} / ${quiz.qs.length}</p><p class="q-en">${quiz.score >= 6 ? 'Bravo, l’équipage ! · Well done, crew!' : 'Bien joué, on recommence ? · Nice try, play again?'}</p>
        <div class="q-a"><button type="button" class="btn" data-q="again">Rejouer · Play again</button></div>`;
      return;
    }
    box.innerHTML = `<p class="fine">Question ${quiz.i + 1} / ${quiz.qs.length}</p><p class="q-big">${esc(q.fr)}</p><p class="q-en">${esc(q.en)}</p>
      <div class="q-a">${q.a.map(([f, e], k) => `<button type="button" class="btn ans" data-q="${k}">${esc(f)}${f !== e ? `<small>${esc(e)}</small>` : ''}</button>`).join('')}</div>`;
  }
  $('quiz').addEventListener('click', (e) => {
    const b = e.target.closest('[data-q]');
    if (!b) return;
    const v = b.dataset.q;
    if (v === 'close') { $('quiz').hidden = true; return; }
    if (v === 'again') { openQuiz(); return; }
    const box = b.closest('.q-a');
    if (box.dataset.done) return;
    box.dataset.done = '1';
    const q = quiz.qs[quiz.i], right = Number(v) === q.ok;
    if (right) quiz.score++;
    b.classList.add(right ? 'ok' : 'bad');
    if (!right) box.children[q.ok].classList.add('ok');
    setTimeout(() => { quiz.i++; renderQuiz(); }, 1100);
  });
  $('quiz-open').onclick = openQuiz;

  applyLang(); renderNotes(); void refresh();
  setInterval(() => { if (!crossing.active) void refresh(); }, 60000);
})();
