import pg from 'pg';
import { config } from './config.js';
import { generatePackList } from './packlist.js';

export const pool = new pg.Pool({ connectionString: config.databaseUrl });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function q<T = any>(text: string, params: unknown[] = []): Promise<T[]> {
  const res = await pool.query(text, params);
  return res.rows as T[];
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS telemetry (
  id SERIAL PRIMARY KEY,
  ts TIMESTAMPTZ NOT NULL DEFAULT now(),
  lat DOUBLE PRECISION,
  lon DOUBLE PRECISION,
  motion DOUBLE PRECISION,        -- movement intensity (m/s^2 above gravity)
  cadence DOUBLE PRECISION,       -- steps per minute
  cadence_var DOUBLE PRECISION,   -- gait irregularity, 0 = perfectly regular
  reaction_ms DOUBLE PRECISION,   -- hidden reaction test result
  battery DOUBLE PRECISION        -- phone battery 0..1
);
CREATE INDEX IF NOT EXISTS telemetry_ts ON telemetry (ts DESC);
ALTER TABLE telemetry ADD COLUMN IF NOT EXISTS heart_rate DOUBLE PRECISION;
ALTER TABLE telemetry ADD COLUMN IF NOT EXISTS source TEXT; -- 'phone:<id>' or 'hq-demo' (the base station's field simulator)
CREATE TABLE IF NOT EXISTS intake (
  id SERIAL PRIMARY KEY,
  ts TIMESTAMPTZ NOT NULL DEFAULT now(),
  kind TEXT NOT NULL,             -- water (ml) | food (kcal) | salts (sachets)
  amount DOUBLE PRECISION NOT NULL
);
CREATE INDEX IF NOT EXISTS intake_ts ON intake (ts DESC);
ALTER TABLE intake ADD COLUMN IF NOT EXISTS client_id TEXT UNIQUE; -- phone's id: a resent entry is stored once
CREATE TABLE IF NOT EXISTS phones (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,  -- sha256 of the phone's key; the key itself is never stored
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value JSONB NOT NULL);
-- What he carries and what is stored at camp.
CREATE TABLE IF NOT EXISTS supplies (
  key TEXT PRIMARY KEY, name TEXT NOT NULL, location TEXT NOT NULL, qty DOUBLE PRECISION NOT NULL,
  unit TEXT NOT NULL, sort INT NOT NULL DEFAULT 0, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Electric devices and the power bank that charges them (id 'bank').
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, capacity_wh DOUBLE PRECISION NOT NULL, level DOUBLE PRECISION NOT NULL,
  charge_w DOUBLE PRECISION NOT NULL, charging BOOLEAN NOT NULL DEFAULT false, sort INT NOT NULL DEFAULT 0
);
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS topic TEXT;  -- same topic = a newer alert replaces the open one
ALTER TABLE devices ADD COLUMN IF NOT EXISTS use_w DOUBLE PRECISION NOT NULL DEFAULT 0;  -- power drawn while in use
ALTER TABLE devices ADD COLUMN IF NOT EXISTS in_use BOOLEAN NOT NULL DEFAULT false;
-- Satellite phone text messages between Stéphane and the base station.
CREATE TABLE IF NOT EXISTS sat_messages (
  id SERIAL PRIMARY KEY, ts TIMESTAMPTZ NOT NULL DEFAULT now(), sender TEXT NOT NULL, text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS water_sources (
  id SERIAL PRIMARY KEY, name TEXT NOT NULL, lat DOUBLE PRECISION NOT NULL, lon DOUBLE PRECISION NOT NULL,
  treated BOOLEAN NOT NULL DEFAULT false, status TEXT NOT NULL DEFAULT 'unknown', note TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- One row: the escalation/rescue state, so a restart mid-rescue picks up where it left off.
CREATE TABLE IF NOT EXISTS engine_state (
  id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  data JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
); -- bpm, from a Bluetooth strap

CREATE TABLE IF NOT EXISTS vigilance_log (
  id SERIAL PRIMARY KEY,
  ts TIMESTAMPTZ NOT NULL DEFAULT now(),
  score DOUBLE PRECISION NOT NULL,
  level TEXT NOT NULL,
  phase TEXT NOT NULL,
  factors JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS vigilance_log_ts ON vigilance_log (ts DESC);

CREATE TABLE IF NOT EXISTS alerts (
  id SERIAL PRIMARY KEY,
  ts TIMESTAMPTZ NOT NULL DEFAULT now(),
  level TEXT NOT NULL,            -- info | warning | alarm
  kind TEXT NOT NULL,             -- vigilance | sos | snake | dispatch | weather
  message TEXT NOT NULL,
  lat DOUBLE PRECISION,
  lon DOUBLE PRECISION,
  status TEXT NOT NULL DEFAULT 'open',  -- open | acked
  acked_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS incidents (
  id SERIAL PRIMARY KEY,
  opened_at TIMESTAMPTZ NOT NULL,
  closed_at TIMESTAMPTZ NOT NULL,
  cause TEXT NOT NULL,
  outcome TEXT NOT NULL,
  timeline JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  interval_hours DOUBLE PRECISION NOT NULL,
  last_done_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS trips (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  days INT NOT NULL,
  with_robot BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  departed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS gear (
  id SERIAL PRIMARY KEY,
  trip_id INT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  qty TEXT NOT NULL,
  qr_code TEXT NOT NULL,
  critical BOOLEAN NOT NULL,
  needs_charge BOOLEAN NOT NULL,
  battery DOUBLE PRECISION,       -- 0..1 when needs_charge
  checked BOOLEAN NOT NULL DEFAULT false,
  UNIQUE (trip_id, qr_code)
);
ALTER TABLE gear ADD COLUMN IF NOT EXISTS device_id TEXT; -- pack item whose battery lives in devices

CREATE TABLE IF NOT EXISTS robots (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  lat DOUBLE PRECISION NOT NULL,
  lon DOUBLE PRECISION NOT NULL,
  status TEXT NOT NULL,           -- idle | patrol | en_route | arrived
  target_lat DOUBLE PRECISION,
  target_lon DOUBLE PRECISION,
  battery DOUBLE PRECISION NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
`;

export async function migrateAndSeed() {
  await pool.query(SCHEMA);

  const [{ count: taskCount }] = await q<{ count: string }>('SELECT count(*) FROM tasks');
  if (Number(taskCount) === 0) {
    const tasks: [string, string, number][] = [
      ['Bilan santé du matin (pouls, poids, hydratation)', 'health', 24],
      ['Nettoyer les panneaux solaires', 'energy', 24],
      ['Inspecter l’éolienne', 'energy', 72],
      ['Contrôle d’entretien de QrX16', 'robots', 48],
      ['Vérifier les réserves d’eau', 'water', 12],
      ['Point du soir avec la base', 'telecom', 24],
    ];
    for (const [title, category, h] of tasks) {
      await q('INSERT INTO tasks (title, category, interval_hours) VALUES ($1,$2,$3)', [title, category, h]);
    }
  }

  // Tasks created before the French interface: rename them in place.
  await q("UPDATE trips SET name = 'Raid de 4 jours avec QrX16' WHERE name = '4-day raid with QrX16'");
  await q('UPDATE tasks SET title = $2 WHERE title = $1', ['Morning health check (pulse, weight, hydration)', 'Bilan santé du matin (pouls, poids, hydratation)']);
  await q('UPDATE tasks SET title = $2 WHERE title = $1', ['Clean solar panels', 'Nettoyer les panneaux solaires']);
  await q('UPDATE tasks SET title = $2 WHERE title = $1', ['Inspect wind turbine', 'Inspecter l’éolienne']);
  await q('UPDATE tasks SET title = $2 WHERE title = $1', ['QrX16 maintenance check', 'Contrôle d’entretien de QrX16']);
  await q('UPDATE tasks SET title = $2 WHERE title = $1', ['Check water reserves', 'Vérifier les réserves d’eau']);
  await q('UPDATE tasks SET title = $2 WHERE title = $1', ['Evening check-in with HQ', 'Point du soir avec la base']);

  const [{ count: tripCount }] = await q<{ count: string }>('SELECT count(*) FROM trips');
  if (Number(tripCount) === 0) {
    const [trip] = await q<{ id: number }>(
      "INSERT INTO trips (name, days, with_robot) VALUES ('Raid de 4 jours avec QrX16', 4, true) RETURNING id",
    );
    await insertGear(trip.id, 4, true, 44);
    // Demo hook: the radio is almost empty, so departure starts blocked.
    await q("UPDATE gear SET battery = 0.12 WHERE trip_id = $1 AND qr_code = 'ORBIT-RADIO'", [trip.id]);
  }

  const { lat, lon } = config.camp;
  await q(
    `INSERT INTO robots (id, kind, lat, lon, status) VALUES
       ('QrX16', 'mule', $1, $2, 'idle'),
       ('CH2019', 'sentinel', $1 + 0.002, $2, 'patrol'),
       ('HELI', 'helicopter', $1 + 0.27, $2 - 0.18, 'idle')
     ON CONFLICT (id) DO NOTHING`,
    [lat, lon],
  );
}

export async function insertGear(tripId: number, days: number, withRobot: boolean, maxTempC: number) {
  for (const g of generatePackList(days, withRobot, maxTempC)) {
    await q(
      `INSERT INTO gear (trip_id, name, qty, qr_code, critical, needs_charge, battery)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [tripId, g.name, g.qty, g.qrCode, g.critical, g.needsCharge, g.needsCharge ? 0.9 : null],
    );
  }
}
