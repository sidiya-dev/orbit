import cors from '@fastify/cors';
import Fastify from 'fastify';
import { Server } from 'socket.io';
import { config, setCamp } from './config.js';
import { migrateAndSeed, pool, q } from './db.js';
import { findPhone, initPhones } from './phones.js';
import { seedSupplies } from './supplies.js';
import { seedPower, startPower } from './power.js';
import { loadBodySpeed } from './fuel.js';
import { Engine } from './engine.js';
import { registerRoutes, saveTelemetry, TelemetrySchema } from './routes.js';

// Without an access code the base station (rover, helicopter, demo reset) would be open to anyone.
if (!config.hqToken && process.env.ORBIT_OPEN !== '1') {
  console.error('HQ_TOKEN is not set. Set it in .env, or ORBIT_OPEN=1 for a throwaway local run with no keys.');
  process.exit(1);
}

const app = Fastify({ logger: { level: 'info' } });
await app.register(cors, { origin: true });

// Accept action POSTs with no body ("I'm OK", depart, ping) even if a client sets a JSON content type.
app.removeContentTypeParser('application/json');
app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
  if (!body) return done(null, {});
  try {
    done(null, JSON.parse(body as string));
  } catch {
    done(Object.assign(new Error('invalid JSON body'), { statusCode: 400 }), undefined);
  }
});

await migrateAndSeed();
await initPhones();
{ // Base camp set from the phone ("I'm at camp") overrides CAMP_LAT/CAMP_LON.
  const [row] = await q<{ value: { lat: number; lon: number } }>("SELECT value FROM settings WHERE key = 'camp'");
  if (row) setCamp(row.value.lat, row.value.lon);
}
await seedSupplies(config.camp);
await loadBodySpeed();
await seedPower();

const io = new Server(app.server, { cors: { origin: true } });
const engine = new Engine(io);
startPower(io);

/**
 * Sockets join a room by role:
 *   explorer → sends telemetry, receives nudges / "ça va ?" prompts
 *   hq       → receives everything (needs HQ_TOKEN if one is set)
 */
// Check keys during the handshake: a refused client gets connect_error and keeps retrying,
// so a phone paired a minute later connects by itself (a server-side disconnect never retries).
io.use((socket, next) => {
  const { role, token } = socket.handshake.auth as { role?: string; token?: string };
  if (role === 'hq') {
    if (config.hqToken && token !== config.hqToken) return next(new Error('Clé de la base requise'));
  } else {
    // Only Stéphane's paired phone (or the base station) may act as the explorer.
    const phone = findPhone(token);
    const ok = !config.hqToken || phone; // only a paired phone may act as the explorer
    if (!ok) return next(new Error('Clé de l’explorateur requise'));
    socket.data.phoneId = phone?.id ?? null;
  }
  next();
});

io.on('connection', (socket) => {
  const { role } = socket.handshake.auth as { role?: string };
  void socket.join(role === 'hq' ? 'hq' : 'explorer');
  if (engine.state) socket.emit('state:update', engine.state);
  // The base station watches; only the explorer's phone sends readings or says « ça va ».
  if (role === 'hq') return;

  socket.on('telemetry', async (data: unknown, cb?: (r: unknown) => void) => {
    const t = TelemetrySchema.safeParse(data);
    if (!t.success) return cb?.({ error: 'invalid telemetry' });
    cb?.(await saveTelemetry(t.data, io, socket.data.phoneId != null ? `phone:${socket.data.phoneId}` : null));
  });

  // Readings the phone queued while it had no network, sent in one go when it's back.
  socket.on('telemetry:batch', async (data: unknown, cb?: (r: unknown) => void) => {
    if (!Array.isArray(data) || data.length > 200) return cb?.({ error: 'invalid batch' });
    let saved = 0;
    for (const item of data) {
      const t = TelemetrySchema.safeParse(item);
      if (t.success) { await saveTelemetry(t.data, io, socket.data.phoneId != null ? `phone:${socket.data.phoneId}` : null); saved++; }
    }
    cb?.({ saved });
  });

  socket.on('explorer:ok', async (cb?: (r: unknown) => void) => {
    cb?.(await engine.ack('explorer (socket)'));
  });
});

registerRoutes(app, io, engine);
await app.listen({ host: '0.0.0.0', port: config.port });
await engine.start();

const shutdown = async () => {
  engine.stop();
  io.close();
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
