// ORBIT robots, seen in action: QrX16 driving across the dunes between camp and Stéphane,
// CH2019 circling the camp on its patrol. Shared by the phone app and Base Station.
// Everything drawn here follows live data: positions, status, cargo, rescue phase, sightings.
(function () {
  const R = 6371000, toR = Math.PI / 180;
  const metres = (a, b) => {
    const dLat = (b.lat - a.lat) * toR, dLon = (b.lon - a.lon) * toR;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  };
  const fmt = (m) => (m >= 1000 ? (m / 1000).toFixed(1) + ' km' : Math.round(m / 10) * 10 + ' m');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const ROVER_MPS = 65; // simulator speed

  /** What QrX16 is doing, from the live data. `me` = Stéphane's position, `phase` = rescue phase. */
  function roverStory({ rover, camp, me, delivery, phase, hornAt }) {
    if (!rover || rover.lat == null || !camp) return null;
    const moving = rover.status === 'en_route' && rover.target_lat != null;
    const target = moving ? { lat: rover.target_lat, lon: rover.target_lon } : null;
    const fromCamp = metres(camp, rover);
    const toTarget = target ? metres(rover, target) : 0;
    const homeward = !!target && metres(target, camp) < 300;
    // 0 = at camp, 1 = with Stéphane
    let progress = target ? (homeward ? toTarget / (toTarget + fromCamp || 1) : fromCamp / (fromCamp + toTarget || 1)) : (fromCamp < 150 ? 0 : 1);
    progress = Math.max(0, Math.min(1, progress));
    const eta = moving ? (toTarget / ROVER_MPS < 60 ? '< 1 min' : `~${Math.round(toTarget / ROVER_MPS / 60)} min`) : null;
    const cargo = delivery && delivery.leg === 'out';
    const aboard = phase === 'returning';
    const horn = hornAt && Date.now() - hornAt < 4000;
    let title, sub;
    if (phase === 'dispatched') { title = 'Secours : en route vers Stéphane'; sub = moving ? `encore ${fmt(toTarget)}` : 'Départ'; }
    else if (phase === 'on_scene') { title = 'Secours : avec Stéphane'; sub = 'Attend qu’il monte à bord'; }
    else if (aboard) { title = 'Secours : le ramène au camp'; sub = moving ? `${fmt(toTarget)} jusqu’au camp` : 'Arrivée'; }
    else if (cargo) { title = 'Apporte des réserves'; sub = moving ? `encore ${fmt(toTarget)}` : 'Déchargement'; }
    else if (delivery && delivery.leg === 'back') { title = 'Réserves livrées'; sub = moving ? `Retour · ${fmt(toTarget)}` : 'Stationnement'; }
    else if (moving) { title = homeward ? 'Rentre au camp' : 'Va vers Stéphane'; sub = `encore ${fmt(toTarget)}`; }
    else if (progress === 0) { title = 'Garé au camp'; sub = 'Prêt'; }
    else if (me && me.lat != null && metres(rover, me) < 150) { title = 'Garé près de Stéphane'; sub = `à ${fmt(fromCamp)} du camp`; }
    else { title = 'Garé dans le désert'; sub = `à ${fmt(fromCamp)} du camp`; }
    // One scale for both: how far each of them is from camp (the strip shows distance, not direction).
    const meDist = me && me.lat != null ? metres(camp, me) : null;
    const span = Math.max(300, fromCamp, meDist ?? 0, target ? metres(camp, target) : 0);
    const meAtCamp = meDist != null && meDist < 150;
    const roverWithMe = meDist != null && metres(rover, me) < 150 && !meAtCamp;
    if (meAtCamp && !moving && fromCamp < 150) sub = 'Prêt · Stéphane est au camp';
    return { progress: fromCamp < 150 ? 0 : fromCamp / span, meFrac: meDist == null ? 1 : meAtCamp ? 0 : meDist / span, meAtCamp, roverWithMe,
      meDist, moving, homeward, cargo, aboard, horn, title, sub, eta, battery: rover.battery,
      unloading: cargo && !moving && progress > 0.9, waiting: phase === 'on_scene' };
  }

  /** CH2019: where it is on its round, and whether it just spotted something. */
  function guardStory({ guard, camp, sighting }) {
    if (!guard || guard.lat == null || !camp) return null;
    const angle = Math.atan2(guard.lon - camp.lon, guard.lat - camp.lat); // 0 = north
    const fresh = sighting && Date.now() - Date.parse(sighting.ts) < 5 * 60_000;
    return { angle, battery: guard.battery, alert: fresh ? sighting.kind : null,
      title: fresh ? `${({ snake: 'Serpent', scorpion: 'Scorpion', hyena: 'Hyène', jackal: 'Chacal', leopard: 'Léopard', elephant: 'Éléphant' }[sighting.kind] || sighting.kind)} repéré` : 'Patrouille autour du camp',
      sub: fresh ? `il y a ${Math.max(1, Math.round((Date.now() - Date.parse(sighting.ts)) / 60000))} min · gardez vos distances` : 'Ronde de 200 m, jour et nuit' };
  }

  const ROVER_SVG = `
    <g class="rv-dust"><circle cx="-8" cy="20" r="4"/><circle cx="-16" cy="17" r="5"/><circle cx="-25" cy="19" r="3.5"/></g>
    <rect class="rv-body" x="0" y="2" width="44" height="14" rx="3"/>
    <rect class="rv-cab" x="26" y="-6" width="16" height="10" rx="2"/>
    <rect class="rv-win" x="30" y="-4" width="10" height="5" rx="1"/>
    <line class="rv-mast" x1="6" y1="2" x2="6" y2="-10"/><circle class="rv-beacon" cx="6" cy="-11" r="2"/>
    <g class="rv-crates"><rect x="3" y="-7" width="9" height="9"/><rect x="13" y="-5" width="9" height="7"/></g>
    <g class="rv-rider"><circle cx="18" cy="-10" r="3"/><rect x="15" y="-7" width="6" height="8" rx="2"/></g>
    <circle class="rv-light" cx="44" cy="8" r="2.4"/>
    <g class="rv-wheel" transform="translate(9 18)"><circle r="5"/><line x1="-5" x2="5"/><line y1="-5" y2="5"/></g>
    <g class="rv-wheel" transform="translate(22 18)"><circle r="5"/><line x1="-5" x2="5"/><line y1="-5" y2="5"/></g>
    <g class="rv-wheel" transform="translate(35 18)"><circle r="5"/><line x1="-5" x2="5"/><line y1="-5" y2="5"/></g>`;

  function mount(el) {
    el.classList.add('rbx');
    el.innerHTML = `
      <div class="rbx-rover">
        <div class="rbx-h"><b>QrX16</b><span class="rbx-t" data-rt></span><span class="rbx-eta mono" data-reta></span></div>
        <svg class="rbx-scene" viewBox="0 0 360 110" aria-hidden="true">
          <path class="dune d1" d="M0 70 C60 50 110 62 170 54 C230 46 290 60 360 50 L360 110 L0 110Z"/>
          <path class="dune d2" d="M0 86 C70 74 140 88 200 80 C260 72 310 84 360 78 L360 110 L0 110Z"/>
          <line class="track" x1="44" y1="92" x2="320" y2="92"/>
          <g transform="translate(14 64)"><path class="tent" d="M0 28 L16 2 L32 28Z"/><path class="tent-door" d="M12 28 L16 16 L20 28Z"/></g>
          <text class="lbl" x="30" y="106" text-anchor="middle">Camp</text>
          <g class="me" transform="translate(334 62)"><circle cx="0" cy="0" r="4"/><path d="M-6 -3 h12"/><rect x="-3.5" y="4" width="7" height="14" rx="2"/><line x1="-2" y1="18" x2="-3" y2="28"/><line x1="2" y1="18" x2="3" y2="28"/></g>
          <text class="lbl me-lbl" x="0" y="106" text-anchor="middle">Stéphane</text>
          <g data-rover class="rv" transform="translate(44 70)">${ROVER_SVG}</g>
        </svg>
        <div class="rbx-sub" data-rs></div>
      </div>
      <div class="rbx-guard">
        <div class="rbx-h"><b>CH2019</b><span class="rbx-t" data-gt></span></div>
        <svg class="rbx-radar" viewBox="-60 -60 120 120" aria-hidden="true">
          <circle class="ring" r="50"/><circle class="ring in" r="25"/>
          <g class="sweep"><path d="M0 0 L0 -50 A50 50 0 0 1 35 -35.4Z"/></g>
          <path class="tent" d="M-8 6 L0 -8 L8 6Z"/>
          <g data-guard class="gd"><circle class="gd-pulse" r="9"/><circle class="gd-body" r="5"/><circle class="gd-eye" r="1.8"/></g>
          <g data-snake class="snake" hidden><path d="M-7 3c2 0 2-3 4-3s2 3 4 3 2-5 4-5"/><circle cx="6" cy="-2" r="1.2"/></g>
        </svg>
        <div class="rbx-sub" data-gs></div>
      </div>`;
    const q = (s) => el.querySelector(s);
    let flip = 1;
    return function update(rv, gd) {
      q('.rbx-rover').hidden = !rv;
      if (rv) {
        // Stéphane: beside the tent at camp, otherwise placed by his distance from camp.
        const meX = rv.meAtCamp ? 112 : Math.max(130, 60 + rv.meFrac * 274);
        // CSS transforms (not attributes) so the moves glide between updates.
        q('.me').style.transform = `translate(${meX.toFixed(1)}px, 62px)`;
        const lbl = q('.me-lbl');
        lbl.style.transform = `translate(${meX.toFixed(1)}px, 0)`;
        lbl.setAttribute('text-anchor', meX > 290 ? 'end' : meX < 130 ? 'start' : 'middle');
        lbl.setAttribute('x', meX > 290 ? '8' : meX < 130 ? '-8' : '0');
        lbl.textContent = rv.meAtCamp ? 'Stéphane (au camp)' : rv.meDist != null ? `Stéphane · ${fmt(rv.meDist)}` : 'Stéphane';
        // Rover: parked by the tent, beside him when it reached him, otherwise by its distance from camp.
        const x = rv.progress === 0 ? 50 : rv.roverWithMe && !rv.moving ? meX - 54 : Math.min(290, 50 + rv.progress * 240);
        // Facing: toward Stéphane on the way out, toward camp on the way home.
        if (rv.moving) flip = rv.homeward ? -1 : 1;
        const g = q('[data-rover]');
        g.removeAttribute('transform');
        g.style.transform = `translate(${(x + (flip < 0 ? 44 : 0)).toFixed(1)}px, 70px) scale(${flip}, 1)`;
        g.classList.toggle('moving', rv.moving);
        g.classList.toggle('cargo', rv.cargo);
        g.classList.toggle('aboard', rv.aboard);
        g.classList.toggle('horn', !!rv.horn);
        g.classList.toggle('unload', !!rv.unloading);
        q('.me').style.display = rv.aboard ? 'none' : '';
        q('.me').classList.toggle('wave', !!rv.waiting);
        q('[data-rt]').textContent = rv.title;
        q('[data-reta]').textContent = rv.eta ? rv.eta : '';
        q('[data-rs]').textContent = `${rv.sub}${rv.sub ? ' · ' : ''}batterie ${Math.round(rv.battery * 100)} %`;
      }
      q('.rbx-guard').hidden = !gd;
      if (gd) {
        const gx = Math.sin(gd.angle) * 38, gy = -Math.cos(gd.angle) * 38;
        const g = q('[data-guard]');
        g.setAttribute('transform', `translate(${gx.toFixed(1)} ${gy.toFixed(1)})`);
        q('.rbx-guard').classList.toggle('alert', !!gd.alert);
        const sn = q('[data-snake]');
        sn.hidden = !gd.alert;
        if (gd.alert) sn.setAttribute('transform', `translate(${(gx * 1.18).toFixed(1)} ${(gy * 1.18 + 8).toFixed(1)})`);
        q('[data-gt]').textContent = gd.title;
        q('[data-gs]').textContent = `${gd.sub} · batterie ${Math.round(gd.battery * 100)} %`;
      }
    };
  }

  window.OrbitRobots = { mount, roverStory, guardStory, esc };

  // Mission clock, computed live from the server's start point (same maths as api/src/mission.ts).
  const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
  function missionAt(m, now = Date.now()) {
    if (!m) return null;
    const DAY = 86_400_000;
    const elapsed = Math.max(0, (now - m.realStart) * m.speed) + m.dayStartHour * 3_600_000;
    const idx = Math.floor(elapsed / DAY), hour = (elapsed % DAY) / 3_600_000;
    const day = Math.min(m.of, idx + 1);
    const phase = hour < m.sunrise - 0.5 || hour >= m.sunset + 0.5 ? 'night' : hour < m.sunrise + 0.5 ? 'dawn' : hour >= m.sunset - 0.5 ? 'dusk' : 'day';
    const d = new Date(Date.UTC(2019, 10, 15) + idx * DAY);
    const hm = (h) => `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`;
    const night = phase === 'night' || phase === 'dusk';
    const next = night ? (hour >= m.sunset ? 24 - hour + m.sunrise : m.sunrise - hour) : m.sunset - hour;
    return { day, of: m.of, daysLeft: Math.max(0, m.of - day), over: idx + 1 > m.of, clock: hm(hour), hour, phase,
      date: `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`, sunNote: `${night ? 'Lever du soleil' : 'Coucher du soleil'} dans ${Math.floor(next)} h ${String(Math.floor((next % 1) * 60)).padStart(2, '0')}` };
  }
  // Supplies against the next resupply drop: one line per consumable, red when it runs out first.
  function outlookHtml(o) {
    if (!o) return '';
    const head = o.nextDrop ? `Jusqu’au prochain ravitaillement : jour ${o.nextDrop}, dans ${o.daysToGo} jour${o.daysToGo === 1 ? '' : 's'}` : `Jusqu’à la fin de la mission : ${o.daysToGo} jours`;
    const n = (v) => (v >= 100 ? Math.round(v) : +(+v).toFixed(1));
    const rows = o.rows.map((r) => {
      const pct = Math.min(100, o.daysToGo ? (r.lastsDays / o.daysToGo) * 100 : 100);
      const st = r.short > 0 ? 'short' : r.lastsDays < o.daysToGo + 2 ? 'tight' : 'ok';
      const lasts = r.lastsDays >= 999 ? 'non utilisé' : `${n(r.lastsDays)} j`;
      return `<li class="ol-${st}"><span class="ol-n">${esc(r.name)}</span><span class="ol-bar"><i style="width:${pct.toFixed(0)}%"></i></span>
        <span class="ol-v mono">${lasts}</span><span class="ol-s">${r.short > 0 ? `manque ${n(r.short)} j` : st === 'tight' ? 'tout juste' : 'OK'}</span>
        <small class="ol-u">${n(r.have)} ${esc(r.unit)} · ${n(r.perDay)}/jour</small></li>`;
    }).join('');
    return `<div class="ol-h">${head}</div><ul class="ol">${rows}</ul>`;
  }
  function stormLine(st, now = Date.now()) {
    if (!st) return null;
    const m = Math.round((st.startsAt - now) / 60000);
    const what = { thunderstorm: 'Orage', sandstorm: 'Tempête de sable', 'heavy rain': 'Fortes pluies' }[st.kind] || 'Tempête';
    const when = m <= 0 ? 'maintenant' : m < 60 ? `dans ${m} min` : `dans ${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
    const parts = [st.gustKmh >= 40 && `rafales ${st.gustKmh} km/h`, st.rainMm >= 1 && `${st.rainMm} mm de pluie`].filter(Boolean).join(' · ');
    return { title: `${what} ${when}`, detail: parts + (st.simulated ? ' · simulé' : ''), soon: m <= 60 };
  }
  window.OrbitMission = { at: missionAt, outlookHtml, stormLine };
})();
