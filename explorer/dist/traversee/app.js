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
      kicker: 'ORBIT · Défi Getlink-Eurotunnel', title: 'Traversée sous la Manche', online: 'En ligne', offline: 'Hors connexion',
      crossing: 'Traversée en cours', next: 'Événement suivant', end: 'Terminer la traversée',
      intro: 'Stéphane prépare sa sortie dans le Namib. Ici, sa famille suit le briefing d’ORBIT depuis le Shuttle : pendant 35 minutes sous la Manche, la connexion coupe. La page garde la dernière copie, note tout sur le téléphone et se remet à jour à la sortie.',
      start: 'Lancer la traversée', startNote: 'Quatre minutes de démonstration. La liaison est réellement coupée : plus aucune requête ne part.',
      briefing: 'Le briefing de Stéphane', day: 'Jour de mission', heat: 'Pic de chaleur', water: 'Eau en réserve', pack: 'Sac',
      log: 'Carnet de bord', logNote: 'Un mot pour Stéphane, noté même sans réseau. Il reste sur ce téléphone.',
      notePh: 'Bonne route, Stéphane !', add: 'Noter', family: 'Pause en famille', familyNote: 'Un quiz bilingue, sans réseau, pour passer le temps sous la mer.',
      play: 'Jouer au quiz', back: 'Ouvrir ORBIT', fresh: (t, live) => (live ? `À jour · ${t}` : `Dernière copie · ${t}`), none: 'Pas encore de copie : ouvrez cette page une fois avec du réseau.',
      go: 'Feu vert', wait: 'Attendre', no: 'Ne pas partir', of: 'sur', packed: (p, t) => `${p} / ${t} prêts`,
      noteSaved: 'Noté sur le téléphone.', arrived: 'Arrivée. Liaison rétablie, briefing remis à jour.', startFirst: 'Déjà en traversée.',
    },
    en: {
      kicker: 'ORBIT · Getlink-Eurotunnel challenge', title: 'Crossing under the Channel', online: 'Online', offline: 'Offline',
      crossing: 'Crossing in progress', next: 'Next event', end: 'End the crossing',
      intro: 'Stéphane is getting ready for his outing in the Namib. Here, his family follows ORBIT’s briefing from the Shuttle: for 35 minutes under the Channel, the connection drops. The page keeps the last copy, notes everything on the phone and catches up at the exit.',
      start: 'Start the crossing', startNote: 'A four-minute demo. The link is really cut: no request goes out.',
      briefing: 'Stéphane’s briefing', day: 'Mission day', heat: 'Peak heat', water: 'Water in stock', pack: 'Pack',
      log: 'Logbook', logNote: 'A word for Stéphane, written even with no network. It stays on this phone.',
      notePh: 'Safe travels, Stéphane!', add: 'Save', family: 'Family break', familyNote: 'A bilingual quiz, no network needed, to pass the time under the sea.',
      play: 'Play the quiz', back: 'Open ORBIT', fresh: (t, live) => (live ? `Up to date · ${t}` : `Last copy · ${t}`), none: 'No copy yet: open this page once with a network.',
      go: 'Go', wait: 'Wait', no: 'Do not go', of: 'of', packed: (p, t) => `${p} / ${t} ready`,
      noteSaved: 'Saved on the phone.', arrived: 'Arrived. Link back, briefing updated.', startFirst: 'Already crossing.',
    },
  };
  const CHECK_EN = { 'Météo': 'Weather', 'Lumière du jour': 'Daylight', 'Jours de mission': 'Mission days', 'Sac': 'Pack', 'Batteries': 'Batteries', 'Réserves': 'Supplies', 'Rover': 'Rover', 'QrX16': 'QrX16' };
  let lang = 'fr';
  const t = (k, ...a) => { const v = T[lang][k]; return typeof v === 'function' ? v(...a) : v; };
  function applyLang() {
    document.documentElement.lang = lang;
    document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    document.querySelectorAll('[data-i18n-ph]').forEach((el) => { el.placeholder = t(el.dataset.i18nPh); });
    renderLink(); renderBriefing(); renderSteps();
  }

  // ── Voice and toast ───────────────────────────────────────────
  function say(text) {
    if (!('speechSynthesis' in window)) return;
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
  const crossing = { active: false, offline: false };
  const online = () => navigator.onLine && !crossing.offline;
  function renderLink() {
    const on = online();
    $('link').className = 'link ' + (on ? 'on' : 'off');
    $('link').textContent = t(on ? 'online' : 'offline');
  }
  window.addEventListener('online', () => { renderLink(); void refresh(); });
  window.addEventListener('offline', renderLink);

  // ── The briefing: ORBIT's public endpoint, last copy kept ─────
  let brief = store.get('brief', null);
  let briefAt = store.get('briefAt', 0);
  let live = false;
  async function refresh() {
    if (!online()) { live = false; renderBriefing(); return; }
    try {
      const r = await fetch('/api/public/briefing', { cache: 'no-store' });
      if (!r.ok) throw new Error(String(r.status));
      brief = await r.json(); briefAt = Date.now(); live = true;
      store.set('brief', brief); store.set('briefAt', briefAt);
    } catch { live = false; }
    renderBriefing();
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
      `<li class="c-${esc(c.level)}"><b>${esc(lang === 'en' ? CHECK_EN[c.label] || c.label : c.label)}</b><span>${esc(c.detail)}</span></li>`).join('');
  }

  // ── Logbook: kept on the phone ────────────────────────────────
  let notes = store.get('notes', []);
  function renderNotes() {
    $('notes').innerHTML = notes.slice(-6).reverse().map((n) =>
      `<li><span class="mono">${new Date(n.ts).toLocaleTimeString(lang === 'en' ? 'en-GB' : 'fr-FR', { hour: '2-digit', minute: '2-digit' })}</span> ${esc(n.text)}</li>`).join('');
  }
  $('note-form').onsubmit = (e) => {
    e.preventDefault();
    const text = $('note').value.trim();
    if (!text) return;
    notes.push({ text, ts: Date.now() }); store.set('notes', notes);
    $('note').value = ''; renderNotes(); toast(t('noteSaved'));
  };

  // ── The crossing ──────────────────────────────────────────────
  const CROSSING_S = 240;
  const shake = () => {
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) { document.body.classList.remove('shake'); void document.body.offsetWidth; document.body.classList.add('shake'); }
    try { navigator.vibrate?.([80, 60, 120, 60, 80]); } catch { /* none */ }
  };
  const EVENTS = [
    { at: 0, fr: 'Embarquement. La liaison est coupée : la page continue avec sa dernière copie.', en: 'Boarding. The link is cut: the page keeps going with its last copy.', short: ['Embarquement', 'Boarding'], run: () => {} },
    { at: 20, fr: 'Remous sous la Manche : l’écran tremble.', en: 'Rough water under the Channel: the screen shakes.', short: ['Remous', 'Rough water'], run: shake },
    { at: 40, fr: 'Entrée dans le tunnel : mode sombre.', en: 'Into the tunnel: dark mode.', short: ['Tunnel', 'Tunnel'], run: () => document.body.classList.add('tunnel') },
    { at: 80, fr: 'Contrôle britannique : la page passe en anglais.', en: 'UK border check: the page is now in English.', short: ['Contrôle britannique', 'UK border'], run: () => { lang = 'en'; applyLang(); } },
    { at: 110, fr: 'Pause en famille : un quiz bilingue, sans réseau.', en: 'Family break: a bilingual quiz, no network needed.', short: ['Pause en famille', 'Family break'], run: () => openQuiz() },
    { at: 200, fr: 'Retour côté français : la page repasse en français.', en: 'Back on the French side: the page is French again.', short: ['Retour en France', 'Back in France'], run: () => { lang = 'fr'; applyLang(); } },
    { at: 225, fr: 'Sortie du tunnel : retour à la lumière.', en: 'Out of the tunnel: back to daylight.', short: ['Sortie du tunnel', 'Tunnel exit'], run: () => document.body.classList.remove('tunnel') },
  ];
  let timer = null, startAt = 0, nextI = 0;
  function renderSteps() {
    $('steps').innerHTML = EVENTS.map((ev, i) => `<li class="${i < nextI ? 'done' : ''}${i === nextI - 1 ? ' now' : ''}">${esc(ev.short[lang === 'en' ? 1 : 0])}</li>`).join('');
  }
  function show(ev) { const m = lang === 'en' ? ev.en : ev.fr; $('event').textContent = m; say(m); renderSteps(); }
  function tick(force = false) {
    const el = (Date.now() - startAt) / 1000;
    if (force && nextI < EVENTS.length) { const ev = EVENTS[nextI++]; startAt = Date.now() - ev.at * 1000; ev.run(); show(ev); }
    while (!force && nextI < EVENTS.length && EVENTS[nextI].at <= el) { const ev = EVENTS[nextI++]; ev.run(); show(ev); }
    const left = Math.max(0, CROSSING_S - Math.round((Date.now() - startAt) / 1000));
    $('clock').textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
    if (left === 0 || (force && nextI >= EVENTS.length && el >= EVENTS[EVENTS.length - 1].at)) { if (left === 0) void endCrossing(); }
  }
  function startCrossing() {
    if (crossing.active) return toast(t('startFirst'));
    crossing.active = crossing.offline = true;
    renderLink(); renderBriefing();
    $('crossing').hidden = false; $('intro').hidden = true;
    startAt = Date.now(); nextI = 0;
    tick(); timer = setInterval(tick, 1000);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  async function endCrossing() {
    if (!crossing.active) return;
    clearInterval(timer);
    crossing.active = crossing.offline = false;
    lang = 'fr'; applyLang();
    document.body.classList.remove('tunnel', 'shake');
    $('quiz').hidden = true; $('crossing').hidden = true; $('intro').hidden = false;
    await refresh();
    toast(t('arrived')); say(t('arrived'));
  }
  $('start').onclick = startCrossing;
  $('next').onclick = () => tick(true);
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
  ];
  let quiz = { i: 0, score: 0 };
  function openQuiz() { quiz = { i: 0, score: 0 }; $('quiz').hidden = false; renderQuiz(); }
  function renderQuiz() {
    const q = QUIZ[quiz.i], box = $('quiz-body');
    if (!q) {
      box.innerHTML = `<p class="q-big">${quiz.score} / ${QUIZ.length}</p><p class="q-en">${quiz.score >= 6 ? 'Bravo, l’équipage ! · Well done, crew!' : 'Bien joué, on recommence ? · Nice try, play again?'}</p>
        <div class="q-a"><button type="button" class="btn" data-q="again">Rejouer · Play again</button></div>`;
      return;
    }
    box.innerHTML = `<p class="fine">Question ${quiz.i + 1} / ${QUIZ.length}</p><p class="q-big">${esc(q.fr)}</p><p class="q-en">${esc(q.en)}</p>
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
    const q = QUIZ[quiz.i], right = Number(v) === q.ok;
    if (right) quiz.score++;
    b.classList.add(right ? 'ok' : 'bad');
    if (!right) box.children[q.ok].classList.add('ok');
    setTimeout(() => { quiz.i++; renderQuiz(); }, 1100);
  });
  $('quiz-open').onclick = openQuiz;

  applyLang(); renderNotes(); void refresh();
  setInterval(() => { if (!crossing.active) void refresh(); }, 60000);
})();
