// ORBIT robot simulator: moves QrX16 toward its target and makes CH2019 patrol the camp.
const API = process.env.API_URL ?? 'http://localhost:3000';
const TOKEN = process.env.SIM_TOKEN ?? '';
const SNAKE_CHANCE = Number(process.env.SNAKE_CHANCE ?? 0.002);
const TICK_MS = 2000;
const QRX16_STEP = 0.0012;   // degrees per tick (~130 m) — fast enough for a live demo
const HELI_STEP = 0.006;     // ~650 m per tick: about 2 minutes from the rescue base
const PATROL_RADIUS = 0.002; // ~200 m around camp

const headers = { 'content-type': 'application/json', 'x-sim-token': TOKEN };
let camp = null;
let angle = 0;

async function api(path, init) {
  const res = await fetch(API + path, { ...init, headers, signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`${init?.method ?? 'GET'} ${path} -> ${res.status}`);
  return res.json();
}

const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) });

async function tick() {
  camp = (await api('/api/config')).camp; // camp can move ("I'm at camp" on the phone)
  const robots = await api('/api/robots');

  for (const r of robots) {
    if (r.id === 'QrX16' || r.id === 'HELI') {
      // Parked at camp, QrX16 plugs into the camp's solar charger: full again in about 3 minutes.
      if (r.id === 'QrX16' && r.status !== 'en_route' && r.battery < 1 && Math.hypot(r.lat - camp.lat, r.lon - camp.lon) < 0.0015) {
        await post(`/api/robots/${r.id}/state`, { lat: r.lat, lon: r.lon, status: r.status === 'arrived' ? 'idle' : r.status, battery: Math.min(1, r.battery + 0.01) });
        continue;
      }
      if (r.status !== 'en_route' || r.target_lat == null) continue;
      const STEP = r.id === 'HELI' ? HELI_STEP : QRX16_STEP;
      const dLat = r.target_lat - r.lat;
      const dLon = r.target_lon - r.lon;
      const dist = Math.hypot(dLat, dLon);
      const arrived = dist <= STEP;
      const k = arrived ? 1 : STEP / dist;
      await post(`/api/robots/${r.id}/state`, {
        lat: r.lat + dLat * k,
        lon: r.lon + dLon * k,
        status: arrived ? 'arrived' : 'en_route',
        battery: r.id === 'HELI' ? r.battery : Math.max(0.05, r.battery - 0.002),
      });
    }

    if (r.id === 'CH2019') {
      angle = (angle + 0.25) % (2 * Math.PI);
      const lat = camp.lat + PATROL_RADIUS * Math.cos(angle);
      const lon = camp.lon + PATROL_RADIUS * Math.sin(angle);
      // Slow drain, recharges itself at 20 %
      const battery = r.battery < 0.2 ? 1 : r.battery - 0.0005;
      await post(`/api/robots/${r.id}/state`, { lat, lon, status: 'patrol', battery });
      if (Math.random() < SNAKE_CHANCE) {
        await post(`/api/robots/${r.id}/detection`, { kind: 'snake', lat, lon });
        console.log('snake detected near camp');
      }
    }
  }
}

console.log(`simulator running against ${API}`);
setInterval(() => tick().catch((e) => console.error('tick failed:', e.message)), TICK_MS);
