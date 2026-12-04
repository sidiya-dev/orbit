import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Server } from 'socket.io';
import { z } from 'zod';
import { config, helipad, setCamp } from './config.js';
import { insertGear, q } from './db.js';
import type { Engine } from './engine.js';
import { generatePackList, minBatteryFor } from './packlist.js';
import { createPhone, findPhone, listPhones, revokePhone } from './phones.js';
import { SEED as SUPPLY_SEED, draw, loadSources, loadStock } from './supplies.js';
import { loadDevices, powerView } from './power.js';
import { missionNow, setMissionDay } from './mission.js';
import { BODY_SPEED, DEFAULT_SPEED, setBodySpeed } from './fuel.js';
import { getWeather, resetWeather } from './weather.js';

export const TelemetrySchema = z.object({
  lat: z.number().min(-90).max(90).optional(),
  lon: z.number().min(-180).max(180).optional(),
  motion: z.number().min(0).max(100).optional(),
  cadence: z.number().min(0).max(300).optional(),
  cadenceVar: z.number().min(0).max(5).optional(),
  reactionMs: z.number().min(50).max(10000).optional(),
  battery: z.number().min(0).max(1).optional(),
  heartRate: z.number().min(20).max(250).optional(),
  // When the reading was taken (ms). Set by the phone so readings queued offline keep their real time.
  ts: z.number().optional(),
});
export type Telemetry = z.infer<typeof TelemetrySchema>;

const Pos = z.object({ lat: z.number(), lon: z.number() });

function parse<T>(schema: z.ZodType<T>, data: unknown, reply: FastifyReply): T | null {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    void reply.code(400).send({ error: 'requête invalide', issues: r.error.issues });
    return null;
  }
  return r.data;
}

/** Who is calling: the base station, Stéphane's phone, or nobody we know. */
export function roleOf(headers: Record<string, unknown>): 'hq' | 'explorer' | null {
  if (config.hqToken && headers['x-hq-token'] === config.hqToken) return 'hq';
  if (findPhone(headers['x-explorer-token'])) return 'explorer';
  return null;
}
const PUBLIC = new Set(['/api/health', '/api/config', '/api/public/briefing', '/api/public/family-note']);

function requireHq(req: FastifyRequest, reply: FastifyReply) {
  if (config.hqToken && req.headers['x-hq-token'] !== config.hqToken) {
    void reply.code(401).send({ error: 'Clé de la base requise' });
    return false;
  }
  return true;
}

export async function saveTelemetry(t: Telemetry, io: Server, source: string | null = null) {
  const [row] = await q(
    `INSERT INTO telemetry (ts, lat, lon, motion, cadence, cadence_var, reaction_ms, battery, heart_rate, source)
     VALUES (to_timestamp($9 / 1000.0),$1,$2,$3,$4,$5,$6,$7,$8,$10) RETURNING *`,
    [t.lat ?? null, t.lon ?? null, t.motion ?? null, t.cadence ?? null, t.cadenceVar ?? null, t.reactionMs ?? null, t.battery ?? null, t.heartRate ?? null,
      // Trust the phone's clock only within the last 24 h and not in the future.
      t.ts && t.ts > Date.now() - 86_400_000 && t.ts <= Date.now() + 60_000 ? t.ts : Date.now(), source],
  );
  io.to('hq').emit('telemetry:update', row);
  return row;
}

async function lastPosition() {
  const [p] = await q<{ lat: number; lon: number }>('SELECT lat, lon FROM telemetry WHERE lat IS NOT NULL ORDER BY ts DESC LIMIT 1');
  return p ?? null;
}

async function tripStatus(tripId: number) {
  const [trip] = await q('SELECT * FROM trips WHERE id=$1', [tripId]);
  if (!trip) return null;
  // A charged item's battery is the live level from the power section, one number everywhere.
  const gear = await q(`SELECT g.*, COALESCE(d.level, g.battery) AS battery FROM gear g LEFT JOIN devices d ON d.id = g.device_id
                        WHERE g.trip_id = $1 ORDER BY g.critical DESC, g.id`, [tripId]);
  const minBattery = minBatteryFor(trip.days);
  const blockers: string[] = [];
  for (const g of gear) {
    if (g.critical && !g.checked) blockers.push(`${g.name} pas dans le sac`);
    // The power bank is the source itself: nothing can recharge it, so it never blocks departure.
    if (g.needs_charge && g.device_id !== 'bank' && g.battery !== null && g.battery < minBattery) {
      blockers.push(`${g.name} : batterie ${Math.round(g.battery * 100)} % (il faut ${Math.round(minBattery * 100)} %)`);
    }
  }
  return { trip, gear, minBattery, blockers, departureUnlocked: blockers.length === 0 };
}

export function registerRoutes(app: FastifyInstance, io: Server, engine: Engine) {
  // Every API call needs the base station code or the explorer's key (the simulator has its own).
  // With no tokens configured (local development) everything stays open.
  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0];
    if (!path.startsWith('/api/') || PUBLIC.has(path)) return;
    // The robot simulator has its own key, valid for the robot routes only.
    if (path.startsWith('/api/robots') && config.simToken && req.headers['x-sim-token'] === config.simToken) return;
    if (!config.hqToken) return; // local development: no keys configured
    if (!roleOf(req.headers)) return reply.code(401).send({ error: 'Clé d’accès requise' });
  });

  // Base station only: the explorer key, shown as a QR code to pair Stéphane's phone.
  // Paired phones: list, pair a new one (its key is shown once), revoke one.
  app.get('/api/hq/phones', async (req, reply) => {
    if (!requireHq(req, reply)) return;
    return listPhones();
  });
  app.post('/api/hq/phones', async (req, reply) => {
    if (!requireHq(req, reply)) return;
    const b = parse(z.object({ name: z.string().trim().min(1).max(60) }), req.body, reply);
    if (!b) return;
    return createPhone(b.name);
  });
  app.post('/api/hq/phones/:id/revoke', async (req, reply) => {
    if (!requireHq(req, reply)) return;
    const id = Number((req.params as { id: string }).id);
    const phone = await revokePhone(id);
    if (!phone) return reply.code(404).send({ error: 'Téléphone associé introuvable' });
    // Cut its live connection now, not at its next reconnect.
    for (const s of await io.in('explorer').fetchSockets()) if (s.data.phoneId === id) s.disconnect(true);
    return { revoked: phone };
  });

  // "I'm at camp": from the phone it is only a request; the base station approves it.
  // From the base station it applies at once. Robots park there, weather follows.
  const CampPos = z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) });
  app.post('/api/camp', async (req, reply) => {
    const b = parse(CampPos, req.body, reply);
    if (!b) return;
    if (config.hqToken && roleOf(req.headers) !== 'hq') {
      await q("INSERT INTO settings (key, value) VALUES ('camp_request', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(b)]);
      await engine.raiseAlert('warning', 'camp', `Stéphane demande à déplacer le camp de base à sa position (${b.lat.toFixed(5)}, ${b.lon.toFixed(5)}). Approuvez ou ignorez.`, b);
      return { pending: true };
    }
    return applyCamp(b);
  });
  app.post('/api/camp/approve', async (req, reply) => {
    if (!requireHq(req, reply)) return;
    const [row] = await q<{ value: { lat: number; lon: number } }>("DELETE FROM settings WHERE key = 'camp_request' RETURNING value");
    if (!row) return reply.code(404).send({ error: 'Aucun déplacement de camp en attente' });
    await q("UPDATE alerts SET status = 'acked', acked_at = now() WHERE kind = 'camp' AND status = 'open'");
    return applyCamp(row.value);
  });
  async function applyCamp(b: { lat: number; lon: number }) {
    setCamp(b.lat, b.lon);
    await q("INSERT INTO settings (key, value) VALUES ('camp', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(b)]);
    await q("UPDATE robots SET lat = $1, lon = $2, target_lat = NULL, target_lon = NULL, status = 'idle', updated_at = now() WHERE id = 'QrX16'", [b.lat, b.lon]);
    await q("UPDATE robots SET lat = $1, lon = $2, updated_at = now() WHERE id = 'CH2019'", [b.lat + 0.0008, b.lon + 0.0008]);
    resetWeather();
    io.emit('camp:update', { camp: config.camp, helipad });
    return { camp: config.camp, helipad };
  }

  app.get('/api/health', async () => ({ ok: true, time: new Date().toISOString() }));

  app.get('/api/config', async () => ({
    camp: config.camp,
    basePhone: config.basePhone || null,
    helipad,
    hqTokenRequired: Boolean(config.hqToken),
    promptTimeoutS: config.promptTimeoutS,
    dispatchTimeoutS: config.dispatchTimeoutS,
  }));

  // ── Explorer telemetry & vigilance ─────────────────────────────
  app.post('/api/telemetry', async (req, reply) => {
    const t = parse(TelemetrySchema, req.body, reply);
    if (!t) return;
    const ph = findPhone(req.headers['x-explorer-token']);
    if (ph) engine.lastDataAt.set(ph.id, Date.now());
    // Readings from the base station are its field simulator: marked as such, never mistaken for his phone.
    return saveTelemetry(t, io, ph ? `phone:${ph.id}` : roleOf(req.headers) === 'hq' ? 'hq-demo' : null);
  });

  app.get('/api/explorer/state', async () => engine.state ?? engine.evaluate());

  // Only Stéphane's phone answers "ça va ?" for real. The base station's simulator may play his answer,
  // but it has to say so, and the log shows it was the base, not him.
  app.post('/api/explorer/ok', async (req, reply) => {
    if (roleOf(req.headers) === 'explorer') return engine.ack('explorer');
    if ((req.body as { simulated?: boolean } | undefined)?.simulated !== true) return reply.code(403).send({ error: 'Seul le téléphone de l’explorateur peut répondre. Le simulateur doit envoyer {simulated: true}.' });
    // Once the rover is on its way, only Stéphane (or the base closing the incident on purpose) can stop the rescue.
    if (['dispatched', 'on_scene', 'returning'].includes(engine.phase)) return reply.code(409).send({ error: 'Secours en cours : une réponse simulée ne peut pas rappeler le rover. Fermez l’incident si Stéphane est en sécurité.' });
    await engine.raiseAlert('info', 'vigilance', 'Réponse jouée par le simulateur de la base, pas par Stéphane.', null);
    return engine.ack('base station (simulator)');
  });
  // The phone's screen is about to lock (the browser will pause the app) or is back on.
  app.post('/api/explorer/screen', async (req, reply) => {
    const b = parse(z.object({ off: z.boolean() }), req.body, reply);
    if (!b) return;
    const phone = findPhone(req.headers['x-explorer-token']);
    if (!phone) return reply.code(403).send({ error: 'Seul un téléphone associé signale son écran' });
    if (b.off) engine.screenOff.set(phone.id, Date.now()); else engine.screenOff.delete(phone.id);
    return { ok: true };
  });

  // ── Water & food log ─────────────────────────────────────────
  const Intake = z.object({
    kind: z.enum(['water', 'food', 'salts']),
    amount: z.number().positive().max(3000),
    clientId: z.string().max(64).optional(),
    ts: z.number().optional(), // when he logged it, if it was queued offline
  });
  app.post('/api/intake', async (req, reply) => {
    const b = parse(Intake, req.body, reply);
    if (!b) return;
    const ts = b.ts && b.ts > Date.now() - 86_400_000 && b.ts <= Date.now() + 60_000 ? b.ts : Date.now();
    const [row] = await q(
      `INSERT INTO intake (kind, amount, client_id, ts) VALUES ($1, $2, $3, to_timestamp($4 / 1000.0))
       ON CONFLICT (client_id) DO NOTHING RETURNING *`, [b.kind, b.amount, b.clientId ?? null, ts]);
    // Every drink or meal comes out of stock: the camp store when he is at camp, the pack otherwise.
    if (row) await draw(b.kind, b.kind === 'water' ? b.amount / 1000 : b.amount, engine.state?.supplies?.atCamp ?? false);
    if (row) io.emit('supplies:update', { intake: b.kind });
    const st = await engine.evaluate(); // advice reacts straight away (e.g. "stop, that's too much")
    return { entry: row, fuel: st.fuel };
  });
  app.delete('/api/intake/last', async () => {
    const [row] = await q<{ kind: 'water' | 'food' | 'salts'; amount: number }>("DELETE FROM intake WHERE id = (SELECT max(id) FROM intake WHERE ts > now() - interval '1 day') RETURNING *");
    if (row) { // put it back where he is
      const key = row.kind === 'salts' ? 'salts' : `${row.kind}_${engine.state?.supplies?.atCamp ? 'camp' : 'pack'}`;
      await q('UPDATE supplies SET qty = qty + $1, updated_at = now() WHERE key = $2', [row.kind === 'water' ? row.amount / 1000 : row.amount, key]);
      io.emit('supplies:update', { undo: row.kind });
    }
    const st = await engine.evaluate();
    return { removed: row ?? null, fuel: st.fuel };
  });
  app.get('/api/intake', async () => q("SELECT * FROM intake WHERE ts > now() - interval '1 day' ORDER BY ts DESC"));

  // ── Supplies & water sources ────────────────────────────────
  app.get('/api/supplies', async () => {
    const { rows } = await loadStock();
    return { items: rows, sources: await loadSources(), status: engine.state?.supplies ?? null };
  });
  const SupplySet = z.object({ qty: z.number().min(0).max(100000).optional(), delta: z.number().min(-100000).max(100000).optional() });
  app.patch('/api/supplies/:key', async (req, reply) => {
    const b = parse(SupplySet, req.body, reply);
    if (!b) return;
    const key = (req.params as { key: string }).key;
    const [row] = b.qty !== undefined
      ? await q('UPDATE supplies SET qty = $1, updated_at = now() WHERE key = $2 RETURNING *', [b.qty, key])
      : await q('UPDATE supplies SET qty = GREATEST(0, qty + $1), updated_at = now() WHERE key = $2 RETURNING *', [b.delta ?? 0, key]);
    if (!row) return reply.code(404).send({ error: 'Objet inconnu' });
    const st = await engine.evaluate();
    io.emit('supplies:update', { key, qty: (row as { qty: number }).qty, by: roleOf(req.headers) });
    return { item: row, status: st.supplies };
  });
  /** At camp: top the pack up from the camp store (water to `litres`, food to `kcal`). */
  const Refill = z.object({ litres: z.number().min(0).max(10).default(3), kcal: z.number().min(0).max(8000).default(2500) });
  app.post('/api/supplies/refill', async (req, reply) => {
    const b = parse(Refill, req.body ?? {}, reply);
    if (!b) return;
    if (engine.state && !engine.state.supplies.atCamp) return reply.code(409).send({ error: 'Le sac ne se remplit qu’au camp' });
    for (const [kind, target] of [['water', b.litres], ['food', b.kcal]] as const) {
      await q(`WITH p AS (SELECT qty FROM supplies WHERE key = $1), c AS (SELECT qty FROM supplies WHERE key = $2),
               m AS (SELECT LEAST(GREATEST(0, $3 - p.qty), c.qty) AS v FROM p, c)
               UPDATE supplies SET qty = qty + CASE WHEN key = $1 THEN (SELECT v FROM m) ELSE -(SELECT v FROM m) END, updated_at = now()
               WHERE key IN ($1, $2)`, [`${kind}_pack`, `${kind}_camp`, target]);
    }
    const st = await engine.evaluate();
    io.emit('supplies:update', { refill: true });
    return { status: st.supplies };
  });
  const Load = z.object({
    water: z.number().min(0).max(40).default(0), food: z.number().min(0).max(20000).default(0),
    gas_hours: z.number().min(0).max(10).default(0), wood_dry: z.number().min(0).max(10).default(0),
    fire_starters: z.number().min(0).max(100).default(0), purif_tabs: z.number().min(0).max(100).default(0),
    salts: z.number().min(0).max(50).default(0), first_aid: z.number().min(0).max(30).default(0),
  });
  app.post('/api/supplies/send', async (req, reply) => {
    if (!requireHq(req, reply)) return;
    const b = parse(Load, req.body ?? {}, reply);
    if (!b) return;
    const items = Object.fromEntries(Object.entries(b).filter(([, v]) => v > 0));
    if (!Object.keys(items).length) return reply.code(400).send({ error: 'Mettez d’abord quelque chose dans le rover' });
    const r = await engine.sendSupplies(items, await lastPosition());
    if (!r.ok) return reply.code(409).send({ error: r.error });
    return r;
  });
  app.get('/api/supplies/delivery', async () => engine.delivery());
  // ── Power: the bank and the devices it charges ──────────────
  app.get('/api/power', async () => powerView(await loadDevices()));
  app.post('/api/power/:id/charge', async (req, reply) => {
    const b = parse(z.object({ on: z.boolean() }), req.body, reply);
    if (!b) return;
    const id = (req.params as { id: string }).id;
    const [row] = await q("UPDATE devices SET charging = $1 WHERE id = $2 AND id <> 'bank' RETURNING id", [b.on, id]);
    if (!row) return reply.code(404).send({ error: 'Appareil inconnu' });
    const view = powerView(await loadDevices());
    io.emit('power:update', view);
    return view;
  });
  /** Turn a device on or off (radio playing, headlamp lit...): it drains its own battery while on. */
  app.post('/api/power/:id/use', async (req, reply) => {
    // `watts`: the mode in use (headlamp low / high / red draws different power).
    const b = parse(z.object({ on: z.boolean(), watts: z.number().min(0.05).max(10).optional() }), req.body, reply);
    if (!b) return;
    const id = (req.params as { id: string }).id;
    const [row] = await q<{ level: number }>("SELECT level FROM devices WHERE id = $1 AND id <> 'bank'", [id]);
    if (row && b.watts) await q('UPDATE devices SET use_w = $1 WHERE id = $2', [b.watts, id]);
    if (!row) return reply.code(404).send({ error: 'Appareil inconnu' });
    if (b.on && row.level <= 0) return reply.code(409).send({ error: 'Batterie vide. Rechargez-le d’abord.' });
    await q('UPDATE devices SET in_use = $1 WHERE id = $2', [b.on, id]);
    const view = powerView(await loadDevices());
    io.emit('power:update', view);
    return view;
  });
  // ── Satellite phone: text messages and calls ───────────────
  app.get('/api/sat/messages', async () => (await q('SELECT * FROM sat_messages ORDER BY id DESC LIMIT 50')).reverse());
  app.post('/api/sat/message', async (req, reply) => {
    const b = parse(z.object({ text: z.string().trim().min(1).max(300) }), req.body, reply);
    if (!b) return;
    const sender = roleOf(req.headers) === 'hq' ? 'hq' : 'explorer';
    if (sender === 'explorer') {
      // Each message costs the satellite phone 1 % of its battery.
      const [d] = await q<{ level: number }>("SELECT level FROM devices WHERE id = 'satphone'");
      if (!d || d.level <= 0) return reply.code(409).send({ error: 'Téléphone satellite vide. Rechargez-le d’abord.' });
      await q("UPDATE devices SET level = GREATEST(0, level - 0.01) WHERE id = 'satphone'");
      io.emit('power:update', powerView(await loadDevices()));
    }
    const [m] = await q('INSERT INTO sat_messages (sender, text) VALUES ($1, $2) RETURNING *', [sender, b.text]);
    io.emit('sat:message', m);
    return m;
  });
  /** Stéphane starts or ends a satellite call; the base station sees it live. */
  let call: { startedAt: number } | null = null;
  app.post('/api/sat/call', async (req, reply) => {
    const b = parse(z.object({ on: z.boolean() }), req.body, reply);
    if (!b) return;
    if (b.on) {
      const [d] = await q<{ level: number }>("SELECT level FROM devices WHERE id = 'satphone'");
      if (!d || d.level <= 0) return reply.code(409).send({ error: 'Téléphone satellite vide. Rechargez-le d’abord.' });
      await q("UPDATE devices SET in_use = true WHERE id = 'satphone'");
      call = { startedAt: Date.now() };
      await engine.raiseAlert('info', 'satcall', 'Appel satellite de Stéphane.', null);
    } else {
      await q("UPDATE devices SET in_use = false WHERE id = 'satphone'");
      if (call) {
        const s = Math.round((Date.now() - call.startedAt) / 1000);
        const [m] = await q('INSERT INTO sat_messages (sender, text) VALUES ($1, $2) RETURNING *', ['system', `Satellite call, ${Math.floor(s / 60)} min ${s % 60} s`]);
        io.emit('sat:message', m);
      }
      call = null;
    }
    io.emit('sat:call', call);
    io.emit('power:update', powerView(await loadDevices()));
    return { call };
  });
  app.get('/api/sat/call', async () => ({ call }));
  /** Base station corrects a level (e.g. after Stéphane reports it on the radio). */
  app.patch('/api/power/:id', async (req, reply) => {
    if (!requireHq(req, reply)) return;
    const b = parse(z.object({ level: z.number().min(0).max(1) }), req.body, reply);
    if (!b) return;
    await q('UPDATE devices SET level = $1 WHERE id = $2', [b.level, (req.params as { id: string }).id]);
    const view = powerView(await loadDevices());
    io.emit('power:update', view);
    return view;
  });
  const SourceSet = z.object({ status: z.enum(['ok', 'dry', 'unknown']) });
  app.patch('/api/water-sources/:id', async (req, reply) => {
    const b = parse(SourceSet, req.body, reply);
    if (!b) return;
    const [row] = await q('UPDATE water_sources SET status = $1, updated_at = now() WHERE id = $2 RETURNING *', [b.status, Number((req.params as { id: string }).id)]);
    if (!row) return reply.code(404).send({ error: 'Point d’eau inconnu' });
    const st = await engine.evaluate();
    io.emit('supplies:update', { source: row });
    return { source: row, status: st.supplies };
  });

  // SOS may arrive late (queued on a phone with no signal) and more than once (retries).
  const sosSeen = new Set<string>();
  app.post('/api/sos', async (req, reply) => {
    const b = parse(z.object({ clientId: z.string().max(64).optional(), ts: z.number().optional(),
      lat: z.number().min(-90).max(90).optional(), lon: z.number().min(-180).max(180).optional() }), req.body ?? {}, reply);
    if (!b) return;
    if (b.clientId) {
      if (sosSeen.has(b.clientId)) return { ok: true, duplicate: true };
      sosSeen.add(b.clientId);
    }
    const lateMin = b.ts ? Math.round((Date.now() - b.ts) / 60000) : 0;
    const pos = b.lat != null && b.lon != null ? { lat: b.lat, lon: b.lon } : await lastPosition();
    await engine.sos(pos, lateMin >= 1 ? lateMin : 0);
    return { ok: true };
  });

  // ── GPS distress beacon: works without the phone app; once on, it transmits until switched off ──
  let beaconSince: number | null = null;
  const beaconLevel = async () => (await q<{ level: number; in_use: boolean }>("SELECT level, in_use FROM devices WHERE id = 'beacon'"))[0];
  const beaconState = async () => { const d = await beaconLevel(); return { active: !!d?.in_use, since: d?.in_use ? beaconSince : null, level: d?.level ?? 0 }; };
  app.get('/api/beacon', async () => beaconState());
  app.post('/api/beacon/test', async (_req, reply) => {
    const d = await beaconLevel();
    if (!d || d.level <= 0) return reply.code(409).send({ error: 'Batterie de la balise vide.' });
    await q("UPDATE devices SET level = GREATEST(0, level - 0.005) WHERE id = 'beacon'");
    io.emit('power:update', powerView(await loadDevices()));
    // Self-test: battery, GPS fix and satellites in view. Nothing is sent to rescue.
    return { ok: true, satellites: 7 + Math.floor(Math.random() * 5), position: await lastPosition(), level: d.level - 0.005 };
  });
  app.post('/api/beacon', async (req, reply) => {
    const b = parse(z.object({ on: z.boolean() }), req.body, reply);
    if (!b) return;
    const d = await beaconLevel();
    if (b.on) {
      if (!d || d.level <= 0) return reply.code(409).send({ error: 'Batterie de la balise vide.' });
      if (!d.in_use) {
        await q("UPDATE devices SET in_use = true WHERE id = 'beacon'");
        beaconSince = Date.now();
        await engine.sos(await lastPosition(), 0, 'beacon');
      }
    } else if (d?.in_use) {
      await q("UPDATE devices SET in_use = false WHERE id = 'beacon'");
      const min = beaconSince ? Math.round((Date.now() - beaconSince) / 60000) : 0;
      await engine.raiseAlert('info', 'sos', `Balise de détresse éteinte par Stéphane après ${min} min.`, null);
      beaconSince = null;
    }
    const st = await beaconState();
    io.emit('beacon:update', st);
    io.emit('power:update', powerView(await loadDevices()));
    return st;
  });

  // ── QrX16 hand remote: radio link up to 5 km; each command costs the remote a little battery ──
  const REMOTE_RANGE_M = 5000;
  const metres = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
    const R = 6371000, k = Math.PI / 180;
    const h = Math.sin((b.lat - a.lat) * k / 2) ** 2 + Math.cos(a.lat * k) * Math.cos(b.lat * k) * Math.sin((b.lon - a.lon) * k / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  };
  const remoteState = async () => {
    const [r] = await q<{ lat: number; lon: number; status: string; battery: number }>("SELECT lat, lon, status, battery FROM robots WHERE id = 'QrX16'");
    const [d] = await q<{ level: number }>("SELECT level FROM devices WHERE id = 'remote'");
    const pos = await lastPosition();
    const distM = r && pos ? Math.round(metres(r, pos)) : null;
    return { rover: r ?? null, distM, inRange: distM != null && distM <= REMOTE_RANGE_M, rangeM: REMOTE_RANGE_M, level: d?.level ?? 0,
      locked: (await engine.delivery()) ? 'supply run' : (['dispatched', 'on_scene', 'returning', 'safe'].includes(engine.phase) ? 'rescue' : null) };
  };
  app.get('/api/remote', async () => remoteState());
  app.post('/api/remote', async (req, reply) => {
    const b = parse(z.object({ cmd: z.enum(['come', 'camp', 'stop', 'horn']) }), req.body, reply);
    if (!b) return;
    const st = await remoteState();
    if (st.level <= 0) return reply.code(409).send({ error: 'Télécommande vide. Rechargez-la sur la batterie externe.' });
    if (!st.inRange) return reply.code(409).send({ error: `Pas de liaison : QrX16 est ${st.distM == null ? 'hors de portée' : 'à ' + (st.distM / 1000).toFixed(1) + ' km'}. La télécommande porte à 5 km.` });
    const r = await engine.remote(b.cmd, await lastPosition());
    if (!r.ok) return reply.code(409).send({ error: r.error });
    await q("UPDATE devices SET level = GREATEST(0, level - 0.003) WHERE id = 'remote'");
    io.emit('power:update', powerView(await loadDevices()));
    return remoteState();
  });

  /** "Black box": the last N minutes before an incident. */
  app.get('/api/blackbox', async (req) => {
    const asked = Number((req.query as { minutes?: string }).minutes);
    const minutes = Number.isFinite(asked) ? Math.min(240, Math.max(1, Math.round(asked))) : 30;
    const since = 'now() - make_interval(mins => $1)';
    return {
      minutes,
      telemetry: await q(`SELECT * FROM telemetry WHERE ts > ${since} ORDER BY ts`, [minutes]),
      vigilance: await q(`SELECT * FROM vigilance_log WHERE ts > ${since} ORDER BY ts`, [minutes]),
      alerts: await q(`SELECT * FROM alerts WHERE ts > ${since} ORDER BY ts`, [minutes]),
    };
  });

  // ── Weather & trip verdict ─────────────────────────────────────
  app.get('/api/weather', async () => getWeather());

  app.get('/api/trips', async () => q('SELECT * FROM trips ORDER BY id DESC'));

  app.post('/api/trips', async (req, reply) => {
    const body = parse(z.object({
      name: z.string().min(1).max(80),
      days: z.number().int().min(1).max(14),
      withRobot: z.boolean(),
    }), req.body, reply);
    if (!body) return;
    const w = await getWeather();
    const maxTemp = Math.max(w.temperatureC, ...w.daily.slice(0, body.days).map((d) => d.maxTempC));
    const [trip] = await q('INSERT INTO trips (name, days, with_robot) VALUES ($1,$2,$3) RETURNING *',
      [body.name, body.days, body.withRobot]);
    await insertGear(trip.id, body.days, body.withRobot, maxTemp);
    return reply.code(201).send(await tripStatus(trip.id));
  });

  app.get('/api/trips/:id/packlist', async (req, reply) => {
    const s = await tripStatus(Number((req.params as { id: string }).id));
    return s ?? reply.code(404).send({ error: 'sortie introuvable' });
  });

  app.post('/api/packlist/scan', async (req, reply) => {
    const body = parse(z.object({ tripId: z.number().int(), code: z.string().max(64) }), req.body, reply);
    if (!body) return;
    const [item] = await q('UPDATE gear SET checked=true WHERE trip_id=$1 AND qr_code=$2 RETURNING *', [body.tripId, body.code]);
    if (!item) return reply.code(404).send({ error: 'QR code inconnu pour cette sortie' });
    const status = await tripStatus(body.tripId);
    io.emit('packlist:update', status);
    return { item, ...status };
  });

  /** Report a device's battery (e.g. after charging the radio). */
  app.post('/api/gear/:id/battery', async (req, reply) => {
    const body = parse(z.object({ battery: z.number().min(0).max(1) }), req.body, reply);
    if (!body) return;
    const [item] = await q<{ trip_id: number; device_id: string | null }>('UPDATE gear SET battery=$1 WHERE id=$2 AND needs_charge RETURNING *',
      [body.battery, Number((req.params as { id: string }).id)]);
    if (!item) return reply.code(404).send({ error: 'aucun objet rechargeable avec cet identifiant' });
    if (item.device_id) {
      await q('UPDATE devices SET level = $1 WHERE id = $2', [body.battery, item.device_id]);
      io.emit('power:update', powerView(await loadDevices()));
    }
    const status = await tripStatus(item.trip_id);
    io.emit('packlist:update', status);
    return status;
  });

  // GO / NO-GO: every condition for leaving on this trip, each with its own result, so he sees what passed too.
  app.get('/api/trips/:id/verdict', async (req, reply) => {
    const s = await tripStatus(Number((req.params as { id: string }).id));
    if (!s) return reply.code(404).send({ error: 'sortie introuvable' });
    const days = s.trip.days as number;
    const w = await getWeather();
    const v = engine.state ?? await engine.evaluate();
    const m = await missionNow();
    const { stock } = await loadStock();
    const [rover] = await q<{ status: string; battery: number; lat: number; lon: number }>("SELECT status, battery, lat, lon FROM robots WHERE id = 'QrX16'");
    const run = await engine.delivery();
    type Level = 'ok' | 'wait' | 'nogo';
    const checks: { key: string; label: string; level: Level; detail: string }[] = [];
    const add = (key: string, label: string, level: Level, detail: string) => checks.push({ key, label, level, detail });
    const n = (x: number) => String(+x.toFixed(1)).replace('.', ','); // for French text: 37,2 °C

    // 1. Safety: no rescue in progress.
    if (engine.phase !== 'normal' && engine.phase !== 'nudged') add('safety', 'Sécurité', 'nogo', engine.incident ? `incident ouvert (${engine.incident.cause}), la base doit d’abord le fermer` : `« ça va ? » en cours (${engine.phase})`);
    else add('safety', 'Sécurité', 'ok', 'aucun incident ouvert');

    // 2. Body: vigilance score.
    if (v.score < 50) add('body', 'Corps', 'nogo', `score de vigilance ${v.score} : reposez-vous d’abord`);
    else if (v.score < 70) add('body', 'Corps', 'wait', `score de vigilance ${v.score} : reposez-vous un peu avant de partir`);
    else add('body', 'Corps', 'ok', `score de vigilance ${v.score}`);

    // 3. Weather now and over the trip.
    const trip = w.daily.slice(0, days);
    const peak = Math.max(...trip.map((d) => d.maxTempC)), wind = Math.max(...trip.map((d) => d.maxWindKmh));
    const wx: [Level, string][] = [];
    if (w.heatIndexC >= 54) wx.push(['nogo', `chaleur extrême maintenant (${n(w.heatIndexC)} °C)`]); else if (w.heatIndexC >= 41) wx.push(['wait', `forte chaleur maintenant (${n(w.heatIndexC)} °C)`]);
    if (peak >= 47) wx.push(['nogo', `pic prévu ${n(peak)} °C`]); else if (peak >= 43) wx.push(['wait', `pic prévu ${n(peak)} °C`]);
    if (wind >= 60) wx.push(['nogo', `vent de tempête de sable ${n(wind)} km/h`]); else if (wind >= 40) wx.push(['wait', `vent fort ${n(wind)} km/h`]);
    const st = engine.storm;
    if (st && st.startsAt < Date.now() + days * 86_400_000) wx.push(['nogo', `${({ thunderstorm: 'orage', sandstorm: 'tempête de sable', 'heavy rain': 'fortes pluies' } as Record<string, string>)[st.kind] ?? st.kind} prévu à ${new Date(st.startsAt).toISOString().slice(11, 16)} UTC`]);
    const wxLevel: Level = wx.some(([l]) => l === 'nogo') ? 'nogo' : wx.length ? 'wait' : 'ok';
    add('weather', 'Météo', wxLevel, wx.length ? wx.map(([, t]) => t).join(', ') : `pic ${n(peak)} °C, vent jusqu’à ${n(wind)} km/h sur ${days} jours`);

    // 4. Daylight on the mission clock: leave at dawn, never into the night.
    if (m.phase === 'night' || m.phase === 'dusk') add('daylight', 'Lumière du jour', 'wait', `${m.clock} heure de mission : attendez le lever du soleil`);
    else if (m.hour >= 11 && m.hour < 16) add('daylight', 'Lumière du jour', 'wait', `${m.clock} : heures les plus chaudes, partez à l’aube ou en fin d’après-midi`);
    else add('daylight', 'Lumière du jour', 'ok', `${m.clock} heure de mission`);

    // 5. Mission calendar: the trip must end before the mission does.
    if (m.daysLeft < days) add('calendar', 'Jours de mission', 'nogo', `plus que ${m.daysLeft} jour${m.daysLeft === 1 ? '' : 's'} de mission, la sortie en dure ${days}`);
    else add('calendar', 'Jours de mission', 'ok', `jour ${m.day} sur ${m.of}, retour au jour ${m.day + days}`);

    // 6. Pack: every critical item ticked.
    const notPacked = s.blockers.filter((b) => / pas dans le sac$/.test(b)).map((b) => b.replace(/ pas dans le sac$/, ''));
    add('pack', 'Sac', notPacked.length ? 'nogo' : 'ok', notPacked.length ? `${notPacked.length} à mettre dans le sac : ${notPacked.join(', ')}` : 'tout l’indispensable est dans le sac');

    // 7. Batteries: charged enough for the trip.
    const low = s.blockers.filter((b) => /batterie/.test(b));
    add('batteries', 'Batteries', low.length ? 'nogo' : 'ok', low.length ? low.join(', ') : `toutes à ${Math.round(s.minBattery * 100)} % ou plus`);

    // 8. Stock: what is really in the tanks and stores, not just ticked on the list.
    // Water: the amount the pack list asks for, so the card and the list agree.
    const listed = (s.gear as { qr_code: string; qty: string }[]).find((g) => g.qr_code === 'ORBIT-WATER')?.qty;
    const needL = parseFloat(listed ?? generatePackList(days, s.trip.with_robot, peak).find((g) => g.qrCode === 'ORBIT-WATER')?.qty ?? '0');
    const needKcal = days * 2800, needSalts = days * 2;
    const haveL = stock.water_pack + stock.water_camp, haveKcal = stock.food_pack + stock.food_camp;
    const short = [
      haveL < needL && `eau ${n(haveL)} sur ${needL} L`,
      haveKcal < needKcal && `vivres ${Math.round(haveKcal)} sur ${needKcal} kcal`,
      stock.salts < needSalts && `sels ${stock.salts} sur ${needSalts}`,
    ].filter(Boolean) as string[];
    add('stock', 'Réserves', short.length ? 'nogo' : 'ok', short.length ? `pas assez en réserve : ${short.join(', ')}` : `eau ${n(haveL)} L, vivres ${Math.round(haveKcal).toLocaleString('fr-FR')} kcal en réserve`);

    // 9. QrX16, when the trip needs it: free, at camp and charged.
    if (s.trip.with_robot) {
      const need = Math.min(0.95, 0.3 + days * 0.15);
      const busy = run ? 'en livraison' : ['dispatched', 'on_scene', 'returning'].includes(engine.phase) ? 'en secours' : rover?.status === 'en_route' ? 'en route' : null;
      if (!rover) add('rover', 'QrX16', 'nogo', 'introuvable');
      else if (busy) add('rover', 'QrX16', 'wait', `${busy}, attendez son retour`);
      else if (rover.battery < need) add('rover', 'QrX16', 'nogo', `batterie ${Math.round(rover.battery * 100)} % (il faut ${Math.round(need * 100)} %), en charge au camp`);
      else add('rover', 'QrX16', 'ok', `prêt, batterie ${Math.round(rover.battery * 100)} %`);
    }

    const verdict = checks.some((c) => c.level === 'nogo') ? 'NO-GO' : checks.some((c) => c.level === 'wait') ? 'WAIT' : 'GO';
    const reasons = checks.filter((c) => c.level !== 'ok').map((c) => `${c.label}: ${c.detail}`);
    return { verdict, reasons, checks, blockers: s.blockers, weather: w, vigilance: v.score };
  });

  app.post('/api/trips/:id/depart', async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const s = await tripStatus(id);
    if (!s) return reply.code(404).send({ error: 'sortie introuvable' });
    if (!s.departureUnlocked) return reply.code(409).send({ error: 'départ bloqué', blockers: s.blockers });
    // Same rule as the card: no departure on a NO-GO.
    const v = (await app.inject({ method: 'GET', url: `/api/trips/${id}/verdict`, headers: Object.fromEntries(['x-hq-token', 'x-explorer-token'].filter((h) => req.headers[h]).map((h) => [h, String(req.headers[h])])) })).json();
    if (v.verdict === 'NO-GO') return reply.code(409).send({ error: 'NO-GO: ' + v.reasons.join(' · '), blockers: v.reasons });
    const [trip] = await q('UPDATE trips SET departed_at=now() WHERE id=$1 RETURNING *', [id]);
    io.emit('trip:departed', trip);
    return trip;
  });

  // ── Mission routines ──────────────────────────────────────────
  // ── Family notes from the Channel crossing page (public, write-only) ──
  // A short word written in the Shuttle, sent once the link is back. It lands in the satellite message
  // thread that Stéphane and the base already read, marked « La famille ». Limits keep it from being a spam pipe:
  // 140 characters, 5 notes per 10 min per address, 60 per hour in all, and a note id is accepted only once.
  const familyHits = new Map<string, number[]>();
  const familyAll: number[] = [];
  const familySeen = new Set<string>();
  app.post('/api/public/family-note', async (req, reply) => {
    const b = parse(z.object({
      id: z.string().trim().min(8).max(64),
      text: z.string().trim().min(1).max(140),
      writtenAt: z.number().int().optional(),
    }), req.body, reply);
    if (!b) return;
    if (familySeen.has(b.id)) return { ok: true, duplicate: true };
    const now = Date.now();
    const ip = String(req.headers['x-forwarded-for'] ?? req.ip).split(',')[0].trim();
    const mine = (familyHits.get(ip) ?? []).filter((t) => now - t < 10 * 60_000);
    while (familyAll.length && now - familyAll[0] > 3600_000) familyAll.shift();
    if (mine.length >= 5 || familyAll.length >= 60) return reply.code(429).send({ error: 'Trop de messages, réessayez plus tard.' });
    mine.push(now); familyHits.set(ip, mine); familyAll.push(now);
    familySeen.add(b.id); if (familySeen.size > 2000) familySeen.delete(familySeen.values().next().value as string);
    const [m] = await q('INSERT INTO sat_messages (sender, text) VALUES ($1, $2) RETURNING *', ['family', b.text]);
    io.emit('sat:message', m);
    return { ok: true };
  });

  // ── Public briefing (read-only, no personal data): Stéphane's departure situation for La Maison's « Le Départ » table ──
  app.get('/api/public/briefing', async (_req, reply) => {
    const [trip] = await q<{ id: number; name: string; days: number; with_robot: boolean }>('SELECT id, name, days, with_robot FROM trips WHERE departed_at IS NULL ORDER BY id DESC LIMIT 1');
    if (!trip) return reply.code(404).send({ error: 'aucune sortie en préparation' });
    const v = (await app.inject({ method: 'GET', url: `/api/trips/${trip.id}/verdict`, headers: config.hqToken ? { 'x-hq-token': config.hqToken } : {} })).json();
    const m = await missionNow();
    const s = await tripStatus(trip.id);
    const w = v.weather;
    const days = w.daily.slice(0, trip.days);
    reply.header('access-control-allow-origin', '*');
    reply.header('cache-control', 'no-store');
    return {
      trip: { name: trip.name, days: trip.days, withRobot: trip.with_robot },
      mission: { day: m.day, of: m.of, clock: m.clock, phase: m.phase },
      weather: { tempC: Math.round(w.temperatureC), feelsC: Math.round(w.heatIndexC), windKmh: Math.round(w.windKmh),
        peakC: Math.round(Math.max(...days.map((d: { maxTempC: number }) => d.maxTempC))), peakWindKmh: Math.round(Math.max(...days.map((d: { maxWindKmh: number }) => d.maxWindKmh))),
        storm: engine.storm ? { kind: engine.storm.kind, inMin: Math.round((engine.storm.startsAt - Date.now()) / 60000), gustKmh: engine.storm.gustKmh } : null },
      // Same count as the phone: every item on the list, and how many of them are indispensable.
      pack: s ? { total: s.gear.length, packed: s.gear.filter((g: { checked: boolean }) => g.checked).length, critical: s.gear.filter((g: { critical: boolean }) => g.critical).length,
        devices: s.gear.filter((g: { needs_charge: boolean; device_id: string }) => g.needs_charge && g.device_id !== 'bank').map((g: { name: string; battery: number }) => ({ name: g.name, level: Math.round((g.battery ?? 0) * 100) })),
        minBattery: Math.round(s.minBattery * 100) } : null,
      stock: await (async () => { const { stock } = await loadStock(); return { waterL: Math.round(stock.water_pack + stock.water_camp), foodKcal: Math.round(stock.food_pack + stock.food_camp), salts: stock.salts,
        needWaterL: parseFloat((s?.gear as { qr_code: string; qty: string }[] | undefined)?.find((g) => g.qr_code === 'ORBIT-WATER')?.qty ?? '0'), needFoodKcal: trip.days * 2800, needSalts: trip.days * 2 }; })(),
      rover: await (async () => { const [r] = await q<{ battery: number; status: string }>("SELECT battery, status FROM robots WHERE id = 'QrX16'"); const busy = (await engine.delivery()) ? 'supply' : ['dispatched', 'on_scene', 'returning'].includes(engine.phase) ? 'rescue' : r?.status === 'en_route' ? 'driving' : null;
        return r ? { battery: Math.round(r.battery * 100), status: r.status, busy } : null; })(),
      // Health stays private: no score, no body check, no incident here. Only the gear, weather and logistics.
      ...(() => {
        const checks = v.checks.filter((c: { key: string }) => c.key !== 'body' && c.key !== 'safety') as { level: string }[];
        return { checks, verdict: checks.some((c) => c.level === 'nogo') ? 'NO-GO' : checks.some((c) => c.level === 'wait') ? 'WAIT' : 'GO' };
      })(),
    };
  });

  // ── Storm: the next one in the forecast; HQ can simulate one for a demo ──
  app.get('/api/storm', async () => engine.storm);
  app.post('/api/storm/simulate', async (req, reply) => {
    if (!requireHq(req, reply)) return;
    const b = parse(z.object({ inMin: z.number().min(0).max(600).default(20), kind: z.enum(['thunderstorm', 'sandstorm', 'heavy rain']).default('sandstorm') }), req.body ?? {}, reply);
    if (!b) return;
    const kind = b.kind ?? 'sandstorm';
    const startsAt = Date.now() + (b.inMin ?? 20) * 60000;
    const st = { kind, startsAt, endsAt: startsAt + 30 * 60000, gustKmh: kind === 'heavy rain' ? 35 : 75, rainMm: kind === 'sandstorm' ? 0 : 18, simulated: true };
    await q("INSERT INTO settings (key, value) VALUES ('stormSim', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(st)]);
    await engine.evaluate();
    return engine.storm;
  });
  app.delete('/api/storm/simulate', async (req, reply) => {
    if (!requireHq(req, reply)) return;
    await q("DELETE FROM settings WHERE key = 'stormSim'");
    await engine.evaluate();
    return engine.storm;
  });

  // ── Mission clock: Day N of 121, mission time of day (sped up like everything else in the demo) ──
  app.get('/api/mission', async () => missionNow());
  // Sped-up time (demo) or real time. The mission keeps its day and hour; only the pace changes.
  app.post('/api/demo/speed', async (req, reply) => {
    if (!requireHq(req, reply)) return;
    const b = parse(z.object({ fast: z.boolean() }), req.body, reply);
    if (!b) return;
    setBodySpeed(b.fast ? DEFAULT_SPEED : 1);
    await q("INSERT INTO settings (key, value) VALUES ('speed', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ speed: BODY_SPEED })]);
    const m = await missionNow();
    io.emit('mission:update', m);
    await engine.evaluate();
    return m;
  });
  app.post('/api/mission/day', async (req, reply) => {
    if (!requireHq(req, reply)) return;
    const b = parse(z.object({ day: z.number().int().min(1).max(121) }), req.body, reply);
    if (!b) return;
    const m = await setMissionDay(b.day);
    io.emit('mission:update', m);
    return m;
  });

  // ── Demo reset (HQ): a clean start for a jury. Mission back to a given day at 06:00, nothing open, everything charged. ──
  app.post('/api/demo/reset', async (req, reply) => {
    if (!requireHq(req, reply)) return;
    const b = parse(z.object({ day: z.number().int().min(1).max(121).default(1) }), req.body ?? {}, reply);
    if (!b) return;
    await engine.resetForDemo();
    // The demo starts from nothing: no old readings, drinks, chat, alerts or reports left on screen.
    await q('TRUNCATE telemetry, intake, sat_messages, alerts, incidents, vigilance_log');
    await q("DELETE FROM settings WHERE key = 'stormSim'");
    await q("UPDATE devices SET level = CASE WHEN id = 'bank' THEN 0.9 ELSE 1 END, charging = false, in_use = false");
    await q('UPDATE tasks SET last_done_at = now()');
    for (const it of SUPPLY_SEED) await q('UPDATE supplies SET qty = $2, updated_at = now() WHERE key = $1', [it.key, it.qty]);
    await q("UPDATE robots SET lat = $1, lon = $2, target_lat = NULL, target_lon = NULL, status = 'idle', battery = 1, updated_at = now() WHERE id = 'QrX16'",
      [config.camp.lat, config.camp.lon]);
    const m = await setMissionDay(b.day ?? 1);
    await engine.evaluate();
    io.emit('mission:update', m);
    io.emit('alerts:refresh', {});
    io.emit('power:update', powerView(await loadDevices()));
    io.emit('supplies:update', { reset: true });
    io.emit('storm:update', null);
    io.emit('task:done', {});
    return { ok: true, mission: m };
  });

  // Routine intervals are in mission hours: at 72× a daily routine comes due every 20 real minutes.
  app.get('/api/tasks', async () => q(
    `SELECT *, (last_done_at IS NULL OR last_done_at + make_interval(secs => interval_hours * 3600 / $1) < now()) AS overdue,
            last_done_at + make_interval(secs => interval_hours * 3600 / $1) AS due_at
     FROM tasks ORDER BY id`, [BODY_SPEED],
  ));

  app.post('/api/tasks/:id/done', async (req, reply) => {
    const [task] = await q('UPDATE tasks SET last_done_at=now() WHERE id=$1 RETURNING *', [Number((req.params as { id: string }).id)]);
    if (!task) return reply.code(404).send({ error: 'tâche introuvable' });
    io.emit('task:done', task);
    return task;
  });

  // ── Alerts & HQ actions ───────────────────────────────────────
  app.get('/api/alerts', async (req) => {
    const status = (req.query as { status?: string }).status;
    return status
      ? q('SELECT * FROM alerts WHERE status=$1 ORDER BY ts DESC LIMIT 100', [status])
      : q('SELECT * FROM alerts ORDER BY ts DESC LIMIT 100');
  });

  app.post('/api/alerts/:id/ack', async (req, reply) => {
    if (!requireHq(req, reply)) return;
    const [a] = await q("UPDATE alerts SET status='acked', acked_at=now() WHERE id=$1 RETURNING *", [Number((req.params as { id: string }).id)]);
    if (!a) return reply.code(404).send({ error: 'alerte introuvable' });
    io.emit('alert:acked', a);
    return a;
  });

  // ── Rescue ────────────────────────────────────────────────────
  /** Explorer taps "Take me to camp", or HQ sends the rover back with him. */
  app.post('/api/rescue/board', async (req) => {
    const by = roleOf(req.headers) === 'hq' ? 'renvoyé par la base' : 'l’explorateur est monté à bord'; // from the key, not the URL
    return engine.board(by);
  });

  app.post('/api/rescue/close', async (req, reply) => {
    if (!requireHq(req, reply)) return;
    const b = (req.body ?? {}) as { outcome?: string };
    const report = await engine.closeIncident(typeof b.outcome === 'string' && b.outcome.trim() ? b.outcome.trim().slice(0, 200) : undefined);
    return report ?? reply.code(409).send({ error: 'aucun incident ouvert' });
  });

  app.get('/api/incidents', async () => q('SELECT * FROM incidents ORDER BY id DESC LIMIT 20'));

  app.post('/api/hq/ping', async (req, reply) => {
    if (!requireHq(req, reply)) return;
    const r = await engine.prompt('« ça va ? » de la base', true);
    return { ok: true, phase: engine.phase, ...r };
  });

  app.post('/api/hq/dispatch', async (req, reply) => {
    if (!requireHq(req, reply)) return;
    const body = parse(z.object({ unit: z.enum(['QrX16', 'helicopter']), target: Pos.optional() }), req.body, reply);
    if (!body) return;
    return engine.dispatch(body.unit, body.target ?? await lastPosition(), 'demandé par la base');
  });

  // ── Robots (positions written by the simulator) ───────────────
  app.get('/api/robots', async () => q('SELECT * FROM robots ORDER BY id'));

  const requireSim = (req: FastifyRequest, reply: FastifyReply) => {
    if (!config.simToken || req.headers['x-sim-token'] !== config.simToken) {
      void reply.code(401).send({ error: 'clé du simulateur requise' });
      return false;
    }
    return true;
  };

  const detectAt = new Map<string, number>();
  app.post('/api/robots/:id/state', async (req, reply) => {
    if (!requireSim(req, reply)) return;
    const body = parse(z.object({
      lat: z.number(), lon: z.number(),
      status: z.enum(['idle', 'patrol', 'en_route', 'arrived']),
      battery: z.number().min(0).max(1),
    }), req.body, reply);
    if (!body) return;
    const [robot] = await q(
      'UPDATE robots SET lat=$1, lon=$2, status=$3, battery=$4, updated_at=now() WHERE id=$5 RETURNING *',
      [body.lat, body.lon, body.status, body.battery, (req.params as { id: string }).id],
    );
    if (!robot) return reply.code(404).send({ error: 'robot introuvable' });
    io.emit('robot:position', robot);
    await engine.onRobot(robot);
    return robot;
  });

  app.post('/api/robots/:id/detection', async (req, reply) => {
    if (!requireSim(req, reply)) return;
    const body = parse(z.object({ kind: z.enum(['snake', 'scorpion', 'intruder']), lat: z.number(), lon: z.number() }), req.body, reply);
    if (!body) return;
    const id = (req.params as { id: string }).id;
    // One open sighting per animal: a new one replaces the old (acknowledged automatically), not stacked on top.
    await q("UPDATE alerts SET status = 'acked' WHERE kind = $1 AND status = 'open'", [body.kind]);
    io.emit('alerts:refresh');
    // One sighting per kind every 10 min: a snake circling the camp is one alert, not a stream of them.
    const lastAt = detectAt.get(body.kind) ?? 0;
    if (Date.now() - lastAt < 10 * 60_000) return { merged: true };
    detectAt.set(body.kind, Date.now());
    return engine.raiseAlert('warning', body.kind, `${id} a repéré ${({ snake: 'un serpent', scorpion: 'un scorpion' } as Record<string, string>)[body.kind] ?? body.kind} près du camp.`, body);
  });
}
