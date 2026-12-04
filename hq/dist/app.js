/* ORBIT · Star Command — live HQ dashboard (no build step). */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtTime = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const PHASES = ['normal', 'nudged', 'prompted', 'alarm', 'dispatched', 'on_scene', 'returning', 'safe'];

  let token = localStorage.getItem('orbit-hq-token') || '';
  let cfg = null;
  let state = null;
  let alerts = [];
  let missionCfg = null;
  let scoreHistory = []; // {t, score}
  let soundOn = false;

  // ── API helper ────────────────────────────────────────────────
  async function api(path, opts = {}) {
    const res = await fetch('/api' + path, {
      method: opts.method || 'GET',
      headers: { 'content-type': 'application/json', ...(token ? { 'x-hq-token': token } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    if (res.status === 401 && path !== '/telemetry') {
      const t = prompt('Base station access code:');
      if (t) { localStorage.setItem('orbit-hq-token', t.trim()); location.reload(); }
      throw new Error('Access code required');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  function toast(msg, bad = false) {
    const el = document.createElement('div');
    el.className = 'toast' + (bad ? ' bad' : '');
    el.textContent = msg;
    $('toast-zone').appendChild(el);
    setTimeout(() => el.remove(), 5000);
  }

  // ── Map ───────────────────────────────────────────────────────

  // Scroll moves the page, not the map. Click the map to let the wheel zoom it,
  // until the pointer leaves the map again.
  function tameScrollZoom(m) {
    const el = m.getContainer();
    m.on('click', () => { m.scrollWheelZoom.enable(); el.classList.add('zoom-armed'); });
    el.addEventListener('mouseleave', () => { m.scrollWheelZoom.disable(); el.classList.remove('zoom-armed'); });
  }

  const map = L.map('map', { zoomControl: true, attributionControl: true, scrollWheelZoom: false });
  tameScrollZoom(map);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18, crossOrigin: true, attribution: '&copy; OpenStreetMap contributors',
  }).addTo(map);

  const ICONS = {
    tent: '<path d="M2 20h20M12 4L3 20M12 4l9 16M12 13l-3 7M12 13l3 7"/>',
    heli: '<path d="M4 5h16M12 5v3"/><path d="M6 13c0-2.5 2.2-4.5 5-4.5s5 2 5 4.5-2.2 3.5-5 3.5-5-1-5-3.5z"/><path d="M16 12.5h5M21 10.5v4M8 19.5h8M10 17v2.5M14 17v2.5"/>',
    rover: '<path d="M4 9h16v6H4zM12 9V5.5M10 5.5h4"/><circle cx="7.5" cy="17.5" r="2"/><circle cx="16.5" cy="17.5" r="2"/>',
    sentinel: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/><circle cx="12" cy="12" r="7.5"/>',
    me: '<circle cx="12" cy="12" r="3" fill="currentColor"/>',
    snake: '<path d="M3 16c2.5 0 2.5-3.5 5-3.5s2.5 3.5 5 3.5 2.5-6 5-6"/><circle cx="19.5" cy="9" r="1.5"/>',
    warn: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.5"/>',
  };
  const icon = (name, cls = '') => L.divIcon({ className: '', html: `<div class="pin ${cls}"><svg viewBox="0 0 24 24">${ICONS[name]}</svg></div>`, iconSize: [30, 30], iconAnchor: [15, 15] });
  const markers = { explorer: null, robots: {}, alerts: {} };
  const trail = L.polyline([], { color: '#e0692c', weight: 2.5, opacity: .85, dashArray: '2 6', lineCap: 'round' }).addTo(map);
  const dispatchLine = L.polyline([], { color: '#e2a73c', weight: 2, dashArray: '8 6' }).addTo(map);
  const heliLine = L.polyline([], { color: '#e2493a', weight: 2, dashArray: '8 6' }).addTo(map);
  let dispatchTarget = null;

  function setExplorer(pos, level) {
    if (!pos) return;
    bots.me = pos;
    const ll = [pos.lat, pos.lon];
    const cls = 'me' + (level === 'danger' ? ' danger' : '');
    if (!markers.explorer) {
      markers.explorer = L.marker(ll, { icon: icon('me', cls), zIndexOffset: 1000 }).addTo(map).bindTooltip('Stéphane');
    } else {
      markers.explorer.setLatLng(ll).setIcon(icon('me', cls));
    }
    const pts = trail.getLatLngs();
    const last = pts[pts.length - 1];
    if (!last || last.lat !== pos.lat || last.lng !== pos.lon) trail.addLatLng(ll);
  }

  function setRobot(r) {
    const ll = [r.lat, r.lon];
    
    if (!markers.robots[r.id]) {
      markers.robots[r.id] = L.marker(ll, { icon: r.id === 'QrX16' ? icon('rover', 'robot') : r.id === 'HELI' ? icon('heli', 'robot') : icon('sentinel') }).addTo(map).bindTooltip(r.id === 'HELI' ? 'Rescue helicopter' : r.id);
    } else {
      markers.robots[r.id].setLatLng(ll);
    }
    if (r.id === 'HELI') {
      heliLine.setLatLngs(r.status === 'en_route' && r.target_lat != null ? [ll, [r.target_lat, r.target_lon]] : []);
    }
    if (r.id === 'QrX16') {
      if (r.status === 'en_route' && r.target_lat != null) {
        dispatchTarget = [r.target_lat, r.target_lon];
        dispatchLine.setLatLngs([ll, dispatchTarget]);
      } else {
        dispatchLine.setLatLngs([]);
      }
    }
  }

  // Map shows open alerts only, and one marker per animal kind (the latest sighting), so sightings don't pile up.
  function syncAlertMarkers() {
    const seen = new Set();
    const keep = new Set(alerts.filter((a) => {
      if (a.status !== 'open' || a.lat == null || a.kind === 'dispatch') return false;
      if (a.kind === 'snake' || a.kind === 'scorpion') { if (seen.has(a.kind)) return false; seen.add(a.kind); }
      return true;
    }).map((a) => { setAlertMarker(a); return String(a.id); }));
    for (const id of Object.keys(markers.alerts)) if (!keep.has(id)) { markers.alerts[id].remove(); delete markers.alerts[id]; }
  }
  function setAlertMarker(a) {
    if (a.lat == null || markers.alerts[a.id]) return;
    if (a.kind === 'dispatch') return;
    const name = a.kind === 'snake' || a.kind === 'scorpion' ? 'snake' : 'warn';
    markers.alerts[a.id] = L.marker([a.lat, a.lon], { icon: icon(name, 'alert') }).addTo(map)
      .bindTooltip(`${fmtTime(a.ts)} · ${a.message}`);
  }

  // ── Vigilance panel ───────────────────────────────────────────
  function renderState(s) {
    state = s;
    if (s.supplies) renderSupStatus(s.supplies);
    const card = document.querySelector('.vigilance');
    card.classList.remove('lvl-ok', 'lvl-watch', 'lvl-danger');
    card.classList.add('lvl-' + s.level);
    $('score').textContent = s.score;
    $('level').textContent = s.lastSeen ? { ok: 'Steady', watch: 'Watch closely', danger: 'Danger' }[s.level] : 'Mission not started';
    const segs = $('gauge-segs');
    if (!segs.children.length) segs.innerHTML = '<i></i>'.repeat(20);
    Array.from(segs.children).forEach((seg, i) => seg.classList.toggle('on', i < Math.round(s.score / 5)));

    const idx = PHASES.indexOf(s.phase);
    document.querySelectorAll('#ladder li').forEach((li, i) => {
      li.classList.toggle('current', i === idx);
      li.classList.toggle('done', i < idx);
    });

    $('factors').innerHTML = s.factors.length
      ? s.factors.map((f) => `<li><span>${esc(f.detail)}</span><b>−${f.penalty}</b></li>`).join('')
      : '<li class="muted">Nothing. All signals normal.</li>';

    $('last-seen').textContent = s.lastSeen ? ago(s.lastSeen) : 'never';
    if (s.fuel) renderFuel(s.fuel);
    $('battery').textContent = s.battery != null ? Math.round(s.battery * 100) + ' %' : '—';
    $('heart').textContent = s.heartRate != null ? Math.round(s.heartRate) + ' bpm' : 'no strap';
    $('position').textContent = s.position ? `${s.position.lat.toFixed(4)}, ${s.position.lon.toFixed(4)}` : '—';
    setExplorer(s.position, s.level);
    renderRescueBox();

    scoreHistory.push({ t: Date.parse(s.evaluatedAt), score: s.score });
    const cutoff = Date.now() - 30 * 60000;
    scoreHistory = scoreHistory.filter((p) => p.t >= cutoff);
    renderChart();
    renderAlarm();
  }

  function ago(iso) {
    const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
    if (s < 60) return `${s} s ago`;
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    return `${Math.floor(s / 3600)} h ago`;
  }

  // Countdown while the explorer has been asked « ça va ? »
  setInterval(() => {
    $('clock').textContent = new Date().toLocaleTimeString();
    const ms = window.OrbitMission?.at(missionCfg);
    if (ms) { $('mission').className = 'mission-pill mono ' + ms.phase; $('mission').innerHTML = `<b>Day ${ms.day}/${ms.of}</b> · ${ms.clock} · ${ms.phase === 'night' || ms.phase === 'dusk' ? 'night' : 'day'} · ${ms.date}`; }
    if (state?.lastSeen) $('last-seen').textContent = ago(state.lastSeen);
    const cd = $('countdown');
    if (state && cfg && state.promptedAt && (state.phase === 'prompted' || state.phase === 'alarm')) {
      const elapsed = (Date.now() - Date.parse(state.promptedAt)) / 1000;
      const nextAt = state.phase === 'prompted' ? cfg.promptTimeoutS : cfg.dispatchTimeoutS;
      const left = Math.max(0, Math.ceil(nextAt - elapsed));
      cd.hidden = false;
      cd.textContent = state.phase === 'prompted'
        ? `Waiting for his answer · alarm in ${left} s`
        : `No answer · QrX16 leaves in ${left} s`;
    } else {
      cd.hidden = true;
    }
  }, 1000);

  // ── Water & food (same model as his phone) ─────────────────
  const TAG = { ok: 'OK', low: 'Low', dry: 'Short', over: 'Too much', empty: 'Empty' };
  const minAgo = (m) => (m == null ? 'nothing logged today' : m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} ago`);
  function fuelBar(id, have, goal, used) {
    const max = Math.max(have, goal, used, 1);
    $(id + '-bar').style.width = (100 * have / max) + '%';
    $(id + '-mark').style.left = (100 * used / max) + '%';
  }
  let intakeKey = '';
  // ── Supplies ──────────────────────────────────────────────────
  function renderSupStatus(st) {
    if (st.outlook && window.OrbitMission) $('outlook').innerHTML = OrbitMission.outlookHtml(st.outlook);
    $('sup-sum').textContent = `${st.waterDays} d water · ${st.foodDays} d food · fire ${st.canMakeFire ? 'yes' : 'NO'}${st.distanceToCampKm != null ? ` · ${st.distanceToCampKm} km from camp` : ''}`;
    const order = { alarm: 0, warning: 1, info: 2 };
    $('sup-scen').innerHTML = [...st.scenarios].sort((a, b) => order[a.severity] - order[b.severity])
      .map((x) => `<li data-s="${x.severity}"><b>${esc(x.title)}</b>${esc(x.text)}<i>${esc(x.action)}</i></li>`).join('')
      || '<li>No supply problem.</li>';
  }
  async function loadSupplies() {
    const d = await api('/supplies');
    $('sup-rows').innerHTML = d.items.filter((it) => it.key !== 'power_bank').map((it) => `<tr class="${it.qty <= 0 ? 'zero' : ''}"><td>${esc(it.name)}</td><td>${it.location}</td>
      <td><input type="number" min="0" step="any" value="${+(+it.qty).toFixed(1)}" data-sup="${it.key}"> ${esc(it.unit)}</td></tr>`).join('');
    $('sup-src').innerHTML = d.sources.map((w) => `<li>${esc(w.name)} · ${w.status === 'dry' ? 'DRY' : w.status === 'ok' ? 'has water' : 'unchecked'} · ${w.treated ? 'safe' : 'needs treating'}</li>`).join('');
    if (d.status) renderSupStatus(d.status);
    bots.delivery = await api('/supplies/delivery');
    renderDelivery(bots.delivery);
  }
  const STD = { water: 20, food: 5000, gas_hours: 2, wood_dry: 2, fire_starters: 20, purif_tabs: 10, salts: 5, first_aid: 0 };
  $('send-std').onclick = () => { for (const [k, v] of Object.entries(STD)) $('send-form').elements[k].value = v; };
  function renderDelivery(d) {
    $('send-go').disabled = !!d;
    $('send-status').textContent = !d ? '' : d.leg === 'out'
      ? `QrX16 on its way with the supplies (sent ${new Date(d.sentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}).`
      : 'Delivered. QrX16 driving back to camp.';
  }
  $('send-form').onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries([...new FormData(e.target)].map(([k, v]) => [k, +v || 0]));
    try { const r = await api('/supplies/send', { method: 'POST', body }); renderDelivery(r.delivery); toast('QrX16 sent with supplies.'); e.target.reset(); }
    catch (err) { toast(err.message, true); }
  };
  $('sup-rows').addEventListener('change', async (e) => {
    const i = e.target.closest('[data-sup]');
    if (!i) return;
    try { await api('/supplies/' + i.dataset.sup, { method: 'PATCH', body: { qty: Math.max(0, +i.value) } }); } catch (err) { alert(err.message); }
  });

  function renderPower(v) {
    const b = v.bank;
    $('pw-bank').textContent = `bank ${(b.level * 100).toFixed(1)}% · ${Math.round(b.wh)} Wh` + (b.drawW > 0 ? ` · charging, ${b.drawW.toFixed(0)} W out` : '');
    const row = (name, lvl, chg) => `<li><span class="${chg ? 'chg' : ''}">${esc(name)}${chg ? ' (charging)' : ''}</span><span class="bar"><i class="${lvl < 0.2 ? 'low' : ''}" style="width:${lvl * 100}%"></i></span><b>${Math.round(lvl * 100)}%</b></li>`;
    $('pw-list').innerHTML = row('Power bank', b.level, false) + v.devices.map((d) => row(d.name, d.level, d.active)).join('');
  }
  async function loadPower() { renderPower(await api('/power')); }

  // ── Satellite phone ───────────────────────────────────────────
  const hqTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const satLi = (m) => m.sender === 'system' ? `<li class="sys">${esc(m.text)} · ${hqTime(m.ts)}</li>`
    : `<li class="${m.sender === 'hq' ? 'hq' : ''}">${esc(m.text)}<small>${m.sender === 'hq' ? 'Base Station' : 'Stéphane'} · ${hqTime(m.ts)}</small></li>`;
  function addSat(m) { $('sat-hq-msgs').insertAdjacentHTML('beforeend', satLi(m)); $('sat-hq-msgs').scrollTop = 1e6; }
  async function loadSat() {
    const list = await api('/sat/messages');
    $('sat-hq-msgs').innerHTML = list.map(satLi).join(''); $('sat-hq-msgs').scrollTop = 1e6;
    renderSatCall((await api('/sat/call')).call);
  }
  let satTick = null;
  function renderSatCall(c) {
    clearInterval(satTick);
    $('sat-hq-call').hidden = !c;
    $('sat-hq-state').textContent = c ? 'call in progress' : 'no call';
    if (c) satTick = setInterval(() => { const s = Math.floor((Date.now() - c.startedAt) / 1000); $('sat-hq-t').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; }, 1000);
  }
  $('sat-hq-form').onsubmit = async (e) => {
    e.preventDefault();
    const text = $('sat-hq-text').value.trim(); if (!text) return;
    try { await api('/sat/message', { method: 'POST', body: { text } }); $('sat-hq-text').value = ''; } catch (err) { toast(err.message, true); }
  };

  let bcnTick = null;
  function renderBeacon(st) {
    clearInterval(bcnTick);
    $('beacon').classList.toggle('on', !!st?.active);
    if (!st?.active) { $('beacon').textContent = 'off'; return; }
    const upd = () => { const m = Math.floor((Date.now() - st.since) / 60000); $('beacon').textContent = `TRANSMITTING · ${m} min`; };
    upd(); bcnTick = setInterval(upd, 15000);
  }

  function renderFuel(f) {
    const w = f.water, d = f.food;
    $('hw-have').textContent = (w.drunkMl / 1000).toFixed(1);
    $('hw-goal').textContent = (w.goalMl / 1000).toFixed(1);
    $('hw').dataset.s = w.status; $('hw-tag').textContent = TAG[w.status];
    fuelBar('hw', w.drunkMl, w.goalMl, w.needMl);
    $('hw-note').textContent = `Used ~${(w.needMl / 1000).toFixed(1)} L so far · last drink ${minAgo(w.lastDrinkMin)} · should sip every ${w.everyMin} min` + (w.lastHourMl ? ` · ${(w.lastHourMl / 1000).toFixed(1)} L in the last hour` : '');
    $('hf-have').textContent = d.eatenKcal;
    $('hf-goal').textContent = d.goalKcal;
    $('hf').dataset.s = d.status; $('hf-tag').textContent = TAG[d.status];
    fuelBar('hf', d.eatenKcal, d.goalKcal, d.needKcal);
    $('hf-note').textContent = `Used ~${d.needKcal} kcal so far · last food ${minAgo(d.lastMealMin)}`;
    $('fuel-km').textContent = `${f.km.toFixed(1)} km walked today`;
    $('fuel-fatigue').textContent = f.fatigue >= 0.3 ? ` · fatigue ${Math.round(f.fatigue * 100)} %` : '';
    const a = f.advice.find((x) => x.severity === 'warning') || f.advice[0];
    $('fuel-advice').hidden = !a;
    if (a) { $('fuel-advice').textContent = a.text; $('fuel-advice').dataset.s = a.severity; }
    // Refresh the entry list only when something new was logged.
    const key = `${w.drunkMl}|${d.eatenKcal}|${w.lastDrinkMin == null}|${d.lastMealMin == null}`;
    if (key !== intakeKey) { intakeKey = key; loadIntake(); }
  }
  async function loadIntake() {
    const rows = await api('/intake');
    const label = (r) => r.kind === 'water' ? (r.amount >= 1000 ? `${(r.amount / 1000).toFixed(1)} L water` : `${r.amount} ml water`)
      : r.kind === 'salts' ? 'salt sachet' : r.amount >= 700 ? `meal · ${r.amount} kcal` : `snack · ${r.amount} kcal`;
    $('intake-list').innerHTML = rows.slice(0, 8).map((r) => `<li class="k-${r.kind}"><span class="mono">${fmtTime(r.ts)}</span>${esc(label(r))}</li>`).join('')
      || '<li class="muted">He has not logged anything yet today.</li>';
  }

  // ── Rescue box: what's happening now, and the next action ─────
  const RESCUE_TEXT = {
    dispatched: ['Rover on its way', 'QrX16 is driving to his last position.'],
    on_scene: ['Rover is with him', 'Waiting for him to climb in. If he cannot, bring him back yourself.'],
    returning: ['Driving to camp', 'He is aboard QrX16. His dot follows the rover.'],
    safe: ['Safe at camp', 'He is back at base. Close the incident to write the report.'],
  };
  // Incident bar (top of the page): what is happening, which step, and one button to end it.
  const INC_STEPS = [['prompted', 'Check-in'], ['alarm', 'Alarm'], ['dispatched', 'Rover sent'], ['on_scene', 'With him'], ['returning', 'Driving back'], ['safe', 'Safe at camp']];
  function renderIncBar() {
    const inc = state?.incident;
    $('inc-bar').hidden = !inc;
    if (!inc) return;
    const ph = state.phase;
    $('inc-bar').classList.toggle('safe', ph === 'safe');
    $('inc-title').textContent = RESCUE_TEXT[ph]?.[0] || (ph === 'alarm' ? 'No answer from Stéphane' : ph === 'prompted' ? 'Waiting for his answer' : 'Incident open');
    $('inc-cause').textContent = `Cause: ${inc.cause}`;
    const idx = INC_STEPS.findIndex(([k]) => k === ph);
    $('inc-steps').innerHTML = INC_STEPS.map(([k, label], i) => `<span class="${i < idx ? 'done' : i === idx ? 'now' : ''}">${label}</span>`).join('');
    $('inc-close-sub').textContent = ph === 'safe' ? 'He is back at camp. Write the report.' : 'False alarm, or he is safe. The rover returns to camp.';
  }
  setInterval(() => {
    if (!state?.incident) return;
    const s = Math.floor((Date.now() - Date.parse(state.incident.openedAt)) / 1000);
    $('inc-time').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }, 1000);
  $('inc-close').onclick = (e) => {
    const safe = state?.phase === 'safe';
    if (!safe && !confirm('Close the incident now? Only if Stéphane is safe (false alarm, or he answered by radio). QrX16 will drive back to camp.')) return;
    command(e.currentTarget, () => api('/rescue/close', { method: 'POST', body: { outcome: safe ? 'explorer safe at base camp' : 'closed by base station: explorer safe (false alarm)' } }), 'Incident closed. Report saved.');
  };
  function renderRescueBox() {
    renderIncBar();
    const t = RESCUE_TEXT[state?.phase];
    const box = $('rescue-box');
    box.hidden = !t;
    if (!t) return;
    box.classList.toggle('safe', state.phase === 'safe');
    $('rescue-headline').textContent = t[0];
    let detail = t[1];
    const q = robots.QrX16;
    if (q && state.phase === 'dispatched' && state.position) detail += ` ${fmtDist(metres(q, state.position))} to go.`;
    if (q && state.phase === 'returning' && cfg) detail += ` ${fmtDist(metres(q, cfg.camp))} to camp.`;
    $('rescue-detail').textContent = detail;
    $('board-btn').hidden = state.phase !== 'on_scene';
    $('close-btn').hidden = state.phase !== 'safe';
  }
  const metres = (a, b) => {
    const R = 6371000, toR = Math.PI / 180, bl = b.lat, bo = b.lon ?? b.lng;
    const dLat = (bl - a.lat) * toR, dLon = (bo - a.lon) * toR;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(bl * toR) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  };
  const fmtDist = (m) => (m >= 1000 ? (m / 1000).toFixed(1) + ' km' : Math.round(m / 10) * 10 + ' m');
  setInterval(() => {
    if (!state?.incident) return;
    const s = Math.floor((Date.now() - Date.parse(state.incident.openedAt)) / 1000);
    $('incident-time').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }, 1000);
  $('board-btn').onclick = (e) => command(e.currentTarget, () => api('/rescue/board?by=hq', { method: 'POST' }), 'QrX16 is driving him back to camp.');
  $('close-btn').onclick = (e) => command(e.currentTarget, () => api('/rescue/close', { method: 'POST' }));

  // Incident reports
  const dur = (a, b) => { const s = Math.round((Date.parse(b) - Date.parse(a)) / 1000); return `${Math.floor(s / 60)} min ${s % 60} s`; };
  function renderIncidents(list) {
    $('incident-list').innerHTML = list.length ? list.map((i) => `
      <li><div class="ih"><span>#${i.id} · ${fmtTime(i.opened_at)}</span><span>${dur(i.opened_at, i.closed_at)}</span></div>
        <b>${esc(i.cause)}</b>${esc(i.outcome)}
        <ol>${i.timeline.map((t) => `<li><span class="mono">${fmtTime(t.ts)}</span> ${esc(t.message)}</li>`).join('')}</ol></li>`).join('')
      : '<li class="muted">No incidents yet.</li>';
  }
  async function loadIncidents() { renderIncidents(await api('/incidents')); }

  // ── Red alert ─────────────────────────────────────────────────
  function renderAlarm() {
    const openAlarms = alerts.filter((a) => a.status === 'open' && a.level === 'alarm');
    const rescueCalm = ['on_scene', 'returning', 'safe'].includes(state?.phase);
    const active = !rescueCalm && (openAlarms.length > 0 || state?.phase === 'alarm' || state?.phase === 'dispatched');
    document.body.classList.toggle('red-alert', active);
    $('alarm-banner').hidden = !active;
    if (active) {
      const latest = openAlarms[0];
      const sos = openAlarms.find((a) => a.kind === 'sos');
      $('alarm-title').textContent = sos ? 'SOS from explorer'
        : state?.phase === 'dispatched' ? 'Rescue in progress' : 'Explorer unresponsive';
      const shown = sos || latest;
      $('alarm-text').textContent = shown ? shown.message : `Vigilance score ${state?.score}`;
    }
    siren(active);
  }

  // Siren: two-tone, generated with Web Audio (no audio file needed).
  let audioCtx = null, osc = null, sirenTimer = null;
  function siren(on) {
    if (!soundOn || !on) {
      if (osc) { osc.stop(); osc = null; clearInterval(sirenTimer); }
      return;
    }
    if (osc) return;
    audioCtx ??= new AudioContext();
    osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    gain.gain.value = 0.06;
    osc.type = 'triangle';
    osc.connect(gain).connect(audioCtx.destination);
    osc.start();
    let hi = false;
    sirenTimer = setInterval(() => { if (osc) osc.frequency.value = (hi = !hi) ? 880 : 660; }, 450);
  }
  $('sound-btn').onclick = () => {
    soundOn = !soundOn;
    $('sound-btn').innerHTML = soundOn ? '<svg><use href="#i-sound"/></svg><span>Siren on</span>' : '<svg><use href="#i-mute"/></svg><span>Siren off</span>';
    if (soundOn) { audioCtx ??= new AudioContext(); void audioCtx.resume(); }
    renderAlarm();
  };

  // ── Chart ─────────────────────────────────────────────────────
  function renderChart() {
    const W = 600, H = 140, pad = 6;
    const now = Date.now(), from = now - 30 * 60000;
    const x = (t) => ((t - from) / (now - from)) * W;
    const y = (s) => pad + (1 - s / 100) * (H - 2 * pad);
    const pts = scoreHistory.map((p) => `${x(p.t).toFixed(1)},${y(p.score).toFixed(1)}`);
    const area = pts.length ? `M${x(scoreHistory[0].t)},${H} L${pts.join(' L')} L${x(scoreHistory[scoreHistory.length - 1].t)},${H} Z` : '';
    $('chart').innerHTML = `
      <defs><linearGradient id="chartFill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#e0692c" stop-opacity=".3"/><stop offset="1" stop-color="#e0692c" stop-opacity="0"/>
      </linearGradient></defs>
      <line class="grid-line t70" x1="0" x2="${W}" y1="${y(70)}" y2="${y(70)}"/>
      <line class="grid-line t50" x1="0" x2="${W}" y1="${y(50)}" y2="${y(50)}"/>
      ${area ? `<path class="area" d="${area}"/><polyline class="line" points="${pts.join(' ')}"/>` : ''}`;
  }

  // ── Alerts ────────────────────────────────────────────────────
  function renderAlerts(freshId) {
    const open = alerts.filter((a) => a.status === 'open').length;
    $('alert-count').textContent = open ? `${open} open` : '';
    $('alert-list').innerHTML = alerts.length ? alerts.slice(0, 50).map((a) => `
      <li class="${esc(a.level)} ${a.status === 'acked' ? 'acked' : ''} ${a.id === freshId ? 'fresh' : ''}">
        <div class="meta"><span>${esc(a.kind.toUpperCase())}</span><span>${fmtTime(a.ts)}</span></div>
        ${esc(a.message)}
        ${a.status === 'open' ? `<div>${a.kind === 'camp' ? '<button class="btn" data-camp-approve>Approve move</button> ' : ''}<button class="btn" data-ack="${a.id}">${a.kind === 'camp' ? 'Ignore' : 'Acknowledge'}</button></div>` : ''}
      </li>`).join('') : '<li class="muted">Quiet. No alerts.</li>';
    syncAlertMarkers();
    renderAlarm();
  }
  $('alert-list').addEventListener('click', async (e) => {
    if (e.target.closest('[data-camp-approve]')) {
      try { await api('/camp/approve', { method: 'POST' }); toast('Base camp moved to his position.'); alerts = await api('/alerts'); renderAlerts(); }
      catch (err) { toast(err.message, true); }
      return;
    }
    const id = e.target.closest('[data-ack]')?.dataset.ack;
    if (!id) return;
    try { await api(`/alerts/${id}/ack`, { method: 'POST' }); } catch (err) { toast(err.message, true); }
  });
  function upsertAlert(a, fresh) {
    const i = alerts.findIndex((x) => x.id === a.id);
    if (i >= 0) alerts[i] = a; else alerts.unshift(a);
    renderAlerts(fresh ? a.id : null);
  }

  // ── Robots, tasks, weather, trip ──────────────────────────────
  const robots = {};
  const SPEED = { QrX16: 65, HELI: 330 }; // m/s in the simulation
  const distM = (a, b) => { const R = 6371000, k = Math.PI / 180, x = (b.lon - a.lon) * k * Math.cos((a.lat + b.lat) * k / 2), y = (b.lat - a.lat) * k; return R * Math.hypot(x, y); };
  function eta(r) {
    if (r.status !== 'en_route' || r.target_lat == null) return '';
    const m = distM(r, { lat: r.target_lat, lon: r.target_lon }), s = m / (SPEED[r.id] || 65);
    return ` · ${(m / 1000).toFixed(1)} km · ${s < 60 ? '< 1 min' : '~' + Math.round(s / 60) + ' min'}`;
  }
  // Robots in action (/robots.js, shared with the phone)
  const bots = { me: null, delivery: null, sighting: null, hornAt: 0 };
  let drawBots = null;
  function renderBots() {
    if (!window.OrbitRobots) return;
    drawBots ??= OrbitRobots.mount($('robots-live'));
    if (!bots.sighting) bots.sighting = (typeof alerts !== 'undefined' ? alerts : []).find((a) => a.kind === 'snake' || a.kind === 'scorpion') || null;
    drawBots(
      OrbitRobots.roverStory({ rover: robots.QrX16, camp: cfg?.camp, me: bots.me, delivery: bots.delivery, phase: state?.phase, hornAt: bots.hornAt }),
      OrbitRobots.guardStory({ guard: robots.CH2019, camp: cfg?.camp, sighting: bots.sighting }));
  }
  setInterval(renderBots, 5000);
  function renderRobots() {
    renderBots();
    $('robot-list').innerHTML = Object.values(robots).map((r) => `
      <li><span><b>${esc(r.id === 'HELI' ? 'Helicopter' : r.id)}</b> <span class="muted">${esc(r.kind)}</span></span>
      <span class="mono"><span class="status-${esc(r.status)}">${esc(r.status.replace('_', ' '))}</span>${eta(r)}${r.id === 'HELI' ? '' : ' · ' + Math.round(r.battery * 100) + '%'}</span></li>`).join('');
  }
  async function loadTasks() {
    const tasks = await api('/tasks');
    $('task-list').innerHTML = tasks.map((t) => `
      <li><span>${esc(t.title)}</span><span class="state ${t.overdue ? 'overdue' : ''}">${t.overdue ? 'OVERDUE' : 'done ' + fmtTime(t.last_done_at)}</span></li>`).join('');
  }
  let storm = null;
  function renderStorm() {
    const l = window.OrbitMission?.stormLine(storm);
    $('storm').hidden = !l;
    if (!l) return;
    $('storm').className = 'storm' + (l.soon ? ' soon' : '');
    $('storm-t').textContent = l.title; $('storm-d').textContent = l.detail;
  }
  setInterval(renderStorm, 15000);
  $('storm-sim').onclick = async () => { try { storm = await api('/storm/simulate', { method: 'POST', body: { inMin: 20, kind: 'sandstorm' } }); renderStorm(); toast('Simulated sandstorm in 20 min.'); } catch (e) { toast(e.message); } };
  $('demo-reset').onclick = async () => {
    const day = Math.max(1, Math.min(121, Number($('ms-day-in').value) || 1));
    if (!confirm(`Reset for a demo?\n\nCloses any incident, clears alerts and storms, charges every device, refills stock, marks routines done, parks QrX16 at camp, and starts mission day ${day} at 06:00.`)) return;
    try { const r = await api('/demo/reset', { method: 'POST', body: { day } }); missionCfg = r.mission; storm = null; renderStorm(); toast(`Ready: day ${day}, 06:00, everything calm.`); } catch (e) { toast(e.message); }
  };
  $('storm-clear').onclick = async () => { try { storm = await api('/storm/simulate', { method: 'DELETE', body: {} }); renderStorm(); toast('Simulated storm cleared.'); } catch (e) { toast(e.message); } };
  $('ms-jump').onclick = async () => {
    const day = Number($('ms-day-in').value);
    if (!(day >= 1 && day <= 121)) { toast('Pick a day between 1 and 121.'); return; }
    try { missionCfg = await api('/mission/day', { method: 'POST', body: { day } }); toast(`Mission set to day ${day}, 06:00.`); } catch (e) { toast(e.message); }
  };
  async function loadWeather() {
    const w = await api('/weather');
    $('wx-temp').textContent = w.temperatureC.toFixed(0);
    $('wx-hi').textContent = w.heatIndexC.toFixed(0);
    $('wx-rh').textContent = w.humidity.toFixed(0);
    $('wx-wind').textContent = w.windKmh.toFixed(0);
    $('wx-source').textContent = w.source === 'open-meteo' ? 'live' : 'offline estimate';
    $('wx-days').innerHTML = w.daily.map((d) => `
      <div class="${d.maxTempC >= 43 ? 'hot' : ''}">${new Date(d.date).toLocaleDateString([], { weekday: 'short' })}<b>${d.maxTempC.toFixed(0)}°</b>${d.maxWindKmh.toFixed(0)} km/h</div>`).join('');
  }
  async function loadTrip() {
    const trips = await api('/trips');
    if (!trips.length) return;
    const t = trips[0];
    const p = await api(`/trips/${t.id}/packlist`);
    $('trip').textContent = t.departed_at
      ? `${t.name} · departed ${fmtTime(t.departed_at)}`
      : `${t.name} · ${p.departureUnlocked ? 'ready' : p.blockers.length + ' blocker(s)'}`;
  }

  // ── Commands ──────────────────────────────────────────────────
  async function command(btn, fn, okMsg) {
    btn.disabled = true;
    try { await fn(); if (okMsg) toast(okMsg); } catch (err) { toast(err.message, true); } finally { btn.disabled = false; }
  }
  $('ping-btn').onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const r = await api('/hq/ping', { method: 'POST' });
      if (!r.connected) toast('No explorer phone is connected. The question could not be delivered.', true);
      else if (!r.delivered) toast(`${r.connected} phone connected but none confirmed the question within 5 s. Its signal may be weak.`, true);
      else toast(`Shown on ${r.delivered} phone${r.delivered > 1 ? 's' : ''}: « Stéphane, ça va ? »` + (r.startedClock ? '' : ' (alarm timers unchanged)'));
    } catch (err) { toast(err.message, true); } finally { btn.disabled = false; }
  };
  $('qrx-btn').onclick = (e) => command(e.currentTarget, () => api('/hq/dispatch', { method: 'POST', body: { unit: 'QrX16' } }), 'QrX16 is on its way.');
  // ── Paired phones: one key per phone, shown once, revocable ──
  async function loadPhones() {
    const phones = await api('/hq/phones');
    $('phone-list').innerHTML = phones.length ? phones.map((p) => `
      <li class="${p.revoked_at ? 'revoked' : ''}"><span><b>${esc(p.name)}</b>
        <small>${p.revoked_at ? 'revoked ' + fmtTime(p.revoked_at) : p.last_seen_at ? 'last seen ' + ago(p.last_seen_at) : 'never connected'}</small></span>
        ${p.revoked_at ? '' : `<button class="ack" data-revoke="${p.id}">Revoke</button>`}</li>`).join('')
      : '<li class="muted">No phone paired yet.</li>';
    document.querySelectorAll('[data-revoke]').forEach((b) => b.onclick = async () => {
      if (!confirm('Revoke this phone? It will be disconnected and need a new pairing code.')) return;
      await api(`/hq/phones/${b.dataset.revoke}/revoke`, { method: 'POST' });
      toast('Phone revoked and disconnected.');
      loadPhones();
    });
  }
  $('pair-btn').onclick = async () => {
    $('pair-show').hidden = true;
    $('pair-name').value = '';
    try { await loadPhones(); $('pair-dlg').showModal(); } catch (err) { toast(err.message, true); }
  };
  $('pair-new').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const p = await api('/hq/phones', { method: 'POST', body: { name: $('pair-name').value } });
      const link = `${location.origin}/?key=${encodeURIComponent(p.token)}`;
      const qr = qrcode(0, 'M'); qr.addData(link); qr.make();
      $('pair-qr').src = qr.createDataURL(6, 2);
      $('pair-key').textContent = p.token;
      $('pair-link').textContent = link;
      $('pair-show').hidden = false;
      loadPhones();
    } catch (err) { toast(err.message, true); }
  };
  $('pair-copy').onclick = async () => {
    try { await navigator.clipboard.writeText($('pair-link').textContent); toast('Link copied. Send it to that phone only.'); }
    catch { getSelection().selectAllChildren($('pair-link')); toast('Select and copy the link above.'); }
  };
  $('pair-dlg').addEventListener('close', () => { $('pair-key').textContent = ''; $('pair-link').textContent = ''; $('pair-qr').removeAttribute('src'); });
  $('heli-btn').onclick = (e) => {
    if (!confirm('Call the rescue helicopter to the landing zone?')) return;
    command(e.currentTarget, () => api('/hq/dispatch', { method: 'POST', body: { unit: 'helicopter' } }), 'Helicopter requested.');
  };

  // ── Demo tools: pretend to be the explorer's phone ────────────
  let demoTimer = null, demoStep = 0;
  const demoStatus = (t) => { $('demo-status').textContent = t; };
  function demoPos() {
    // Walks slowly away from camp toward the south-west dunes.
    demoStep += 1;
    return { lat: cfg.camp.lat - 0.0006 * demoStep, lon: cfg.camp.lon - 0.0009 * demoStep };
  }
  const sendTelemetry = (t) => api('/telemetry', { method: 'POST', body: t });
  const demo = {
    walk() {
      clearInterval(demoTimer);
      const beat = () => sendTelemetry({
        ...demoPos(), motion: 1.4 + Math.random() * 0.4, cadence: 100 + Math.random() * 10,
        cadenceVar: 0.05 + Math.random() * 0.05, reactionMs: 300 + Math.random() * 60, battery: 0.82,
        heartRate: 98 + Math.round(Math.random() * 10),
      }).catch((e) => toast(e.message, true));
      void beat();
      demoTimer = setInterval(beat, 3000);
      demoStatus('Phone sending healthy telemetry every 3 s…');
    },
    collapse() {
      clearInterval(demoTimer);
      const beat = () => sendTelemetry({ ...demoPos(), motion: 0.05, cadence: 20, cadenceVar: 0.55, reactionMs: 900, battery: 0.8, heartRate: 138 + Math.round(Math.random() * 8) })
        .catch((e) => toast(e.message, true));
      void beat();
      demoTimer = setInterval(() => { demoStep -= 1; void beat(); }, 3000); // he stays where he fell
      demoStatus('Explorer collapsed: erratic gait, slow reactions, racing pulse at rest.');
    },
    stop() { clearInterval(demoTimer); demoStatus('Phone silent (no data sent).'); },
    async ok() { await api('/explorer/ok', { method: 'POST', body: { simulated: true } }); toast('Simulated answer « ça va » (logged as the base, not Stéphane).'); },
    async sos() { await api('/sos', { method: 'POST' }); },
  };
  document.querySelector('.demo-tools').addEventListener('click', (e) => {
    const k = e.target.closest('[data-demo]')?.dataset.demo;
    if (k) Promise.resolve(demo[k]()).catch((err) => toast(err.message, true));
  });

  // ── Easter egg: type "infinity" ───────────────────────────────
  let typed = '';
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea')) return;
    typed = (typed + e.key.toLowerCase()).slice(-8);
    if (typed === 'infinity') {
      const r = $('rocket');
      r.classList.remove('launch'); void r.offsetWidth; r.classList.add('launch');
    }
  });

  // ── Live connection ───────────────────────────────────────────
  function connect() {
    const socket = io({ auth: { role: 'hq', token } });
    const conn = $('conn');
    socket.on('connect', () => { conn.className = 'pill pill-on'; conn.textContent = 'Live'; });
    socket.on('disconnect', () => { conn.className = 'pill pill-off'; conn.textContent = 'Offline'; });
    socket.on('state:update', renderState);
    socket.on('storm:update', (x) => { storm = x; renderStorm(); });
    socket.on('mission:update', (m) => { missionCfg = m; loadTasks().catch(() => {}); });
    socket.on('delivery:update', (d) => { bots.delivery = d; renderDelivery(d); renderBots(); });
    socket.on('remote:update', (e) => { if (e.event === 'horn') { bots.hornAt = Date.now(); renderBots(); } });
    socket.on('sat:message', (m) => { addSat(m); if (m.sender === 'explorer') toast(`Stéphane: ${m.text}`); });
    socket.on('sat:call', renderSatCall);
    socket.on('beacon:update', renderBeacon);
    let tripTimer = null;
    socket.on('power:update', (v) => { renderPower(v); if (!tripTimer) tripTimer = setTimeout(() => { tripTimer = null; loadTrip(); }, 5000); });
    socket.on('supplies:update', () => void loadSupplies().catch(() => {}));
    socket.on('alert:raised', (a) => {
      upsertAlert(a, true);
      if (a.kind === 'snake' || a.kind === 'scorpion') { bots.sighting = a; renderBots(); }
      if (a.level !== 'info') toast(a.message, a.level === 'alarm');
    });
    socket.on('alert:acked', (a) => upsertAlert(a));
    socket.on('alerts:refresh', async () => { alerts = await api('/alerts'); renderAlerts(); });
    socket.on('explorer:ok', async () => {
      toast('Explorer answered. He is OK.');
      alerts = await api('/alerts');
      renderAlerts();
    });
    socket.on('hq:prompted', (p) => { if (p.reason !== 'HQ check-in') toast(`Asking explorer « ça va ? » (${p.reason}).`); });
    socket.on('camp:update', (c) => { if (cfg) { cfg.camp = c.camp; cfg.helipad = c.helipad; } toast('Base camp moved. Reload to recentre the map.'); });
    socket.on('robot:position', (r) => { robots[r.id] = r; setRobot(r); renderRobots(); renderRescueBox(); });
    socket.on('rescue:update', (r) => { if (state) { state.phase = r.phase; state.incident = r.incident ? { ...r.incident, openedAt: new Date(r.incident.openedAt).toISOString() } : null; renderState(state); } });
    socket.on('incident:closed', async (rep) => { toast(`Incident #${rep.id} closed: ${rep.outcome}.`); alerts = await api('/alerts'); renderAlerts(); loadIncidents(); });
    socket.on('telemetry:update', (t) => { if (t.lat != null) setExplorer({ lat: t.lat, lon: t.lon }, state?.level); });
    socket.on('dispatch', (d) => {
    });
    socket.on('task:done', () => loadTasks());
    socket.on('packlist:update', () => loadTrip());
    socket.on('trip:departed', () => { loadTrip(); toast('Explorer left camp on his trip.'); });
  }

  // ── Boot ──────────────────────────────────────────────────────
  async function boot() {
    cfg = await api('/config');
    map.setView([cfg.camp.lat, cfg.camp.lon], 14);
    L.marker([cfg.camp.lat, cfg.camp.lon], { icon: icon('tent') }).addTo(map).bindTooltip('Base camp');
    L.marker([cfg.helipad.lat, cfg.helipad.lon], { icon: icon('heli') }).addTo(map).bindTooltip('Landing zone');
    L.circle([cfg.camp.lat, cfg.camp.lon], { radius: 220, color: '#ebe2cd', weight: 1, fillOpacity: .03, dashArray: '3 6' }).addTo(map);

    const [s, al, rb, bb] = await Promise.all([
      api('/explorer/state'), api('/alerts'), api('/robots'), api('/blackbox?minutes=30'),
    ]);
    alerts = al;
    scoreHistory = bb.vigilance.map((v) => ({ t: Date.parse(v.ts), score: v.score }));
    bb.telemetry.filter((t) => t.lat != null).forEach((t) => trail.addLatLng([t.lat, t.lon]));
    rb.forEach((r) => { robots[r.id] = r; setRobot(r); });
    renderRobots();
    renderAlerts();
    renderState(s);
    await Promise.all([api('/mission').then((m) => { missionCfg = m; }), api('/storm').then((x) => { storm = x; renderStorm(); }), loadTasks(), loadWeather(), loadTrip(), loadIncidents(), loadSupplies(), loadPower(), loadSat(), api('/beacon').then(renderBeacon)]);
    setInterval(() => loadWeather().catch(() => {}), 10 * 60000);
    connect();
  }

  boot().catch((err) => toast('Could not reach the ORBIT API: ' + err.message, true));
})();
