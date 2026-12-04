import type { Server } from 'socket.io';
import { q } from './db.js';
import { CABLES } from './packlist.js';

/**
 * Power: one big power bank is Stéphane's only source of electricity.
 * Devices on charge fill up at their charging power; the bank pays for it, with conversion loss.
 * Simulated, sped up (POWER_SPEED) so a demo shows the levels moving.
 */
export interface Device { id: string; name: string; capacity_wh: number; level: number; charge_w: number; charging: boolean; sort: number; use_w: number; in_use: boolean }

// Same demo speed as the body and the mission clock (72 = one mission day in 20 real minutes, a jury review).
export const SPEED = Number(process.env.BODY_SPEED ?? process.env.POWER_SPEED ?? 72);
const EFFICIENCY = 0.85;

// The charged items from the pack list, plus his phone and heart-rate strap. `gear` links pack items here.
const SEED: (Omit<Device, 'sort' | 'use_w' | 'in_use'> & { use_w?: number })[] = [
  { id: 'bank', name: 'Batterie externe', capacity_wh: 1000, level: 0.8, charge_w: 0, charging: false },
  { id: 'phone', name: 'Téléphone (ORBIT)', capacity_wh: 15, level: 0.45, charge_w: 18, charging: false },
  { id: 'radio', name: 'Radio VHF', capacity_wh: 10, level: 0.2, charge_w: 8, charging: false, use_w: 1.5 },
  { id: 'satphone', name: 'Téléphone satellite', capacity_wh: 20, level: 0.9, charge_w: 15, charging: false, use_w: 4 },
  { id: 'beacon', name: 'Balise de détresse GPS', capacity_wh: 6, level: 0.9, charge_w: 5, charging: false, use_w: 0.3 },
  { id: 'headlamp', name: 'Lampe frontale', capacity_wh: 5, level: 0.6, charge_w: 5, charging: false, use_w: 1 },
  { id: 'remote', name: 'Télécommande QrX16', capacity_wh: 4, level: 0.9, charge_w: 5, charging: false },
  { id: 'strap', name: 'Ceinture cardio', capacity_wh: 1, level: 0.7, charge_w: 2, charging: false, use_w: 0.05 },
];
export const GEAR_DEVICE: Record<string, string> = {
  'ORBIT-RADIO': 'radio', 'ORBIT-SATPHONE': 'satphone', 'ORBIT-BEACON': 'beacon',
  'ORBIT-HEADLAMP': 'headlamp', 'ORBIT-QRX16-REMOTE': 'remote', 'ORBIT-POWERBANK': 'bank',
};

export async function seedPower() {
  for (const [n, d] of SEED.entries()) {
    // Names, sizes and order follow the code; a level already measured is kept.
    await q(`INSERT INTO devices (id, name, capacity_wh, level, charge_w, charging, sort, use_w) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
             ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, capacity_wh = EXCLUDED.capacity_wh, charge_w = EXCLUDED.charge_w, sort = EXCLUDED.sort, use_w = EXCLUDED.use_w`,
      [d.id, d.name, d.capacity_wh, d.level, d.charge_w, d.charging, n, d.use_w ?? 0]);
  }
  await q('DELETE FROM devices WHERE NOT (id = ANY($1))', [SEED.map((d) => d.id)]);
  for (const [code, id] of Object.entries(GEAR_DEVICE)) await q('UPDATE gear SET device_id = $1 WHERE qr_code = $2', [id, code]);
  // Existing trips: the cable set names each connector and is critical (charged devices are always packed).
  await q("UPDATE gear SET name = $1, critical = true WHERE qr_code = 'ORBIT-CABLES'", [CABLES]);
}

export const loadDevices = () => q<Device>('SELECT * FROM devices ORDER BY sort');

/** What the screens show: levels plus how fast things move right now. */
export function powerView(rows: Device[]) {
  const bank = rows.find((d) => d.id === 'bank')!;
  const devices = rows.filter((d) => d.id !== 'bank').map((d) => {
    const active = d.charging && d.level < 1 && bank.level > 0;
    const pctPerMin = active ? (d.charge_w * SPEED / 60) / d.capacity_wh * 100 : 0;
    const usePctPerMin = d.in_use ? (d.use_w * SPEED / 60) / d.capacity_wh * 100 : 0;
    return { ...d, active, pctPerMin: +pctPerMin.toFixed(2), fullInMin: active ? Math.ceil((1 - d.level) * 100 / pctPerMin) : null,
      usePctPerMin: +usePctPerMin.toFixed(2), emptyInMin: d.in_use && usePctPerMin > 0 ? Math.floor(d.level * 100 / usePctPerMin) : null };
  });
  const drawW = devices.filter((d) => d.active).reduce((s, d) => s + d.charge_w / EFFICIENCY, 0);
  return {
    bank: { ...bank, wh: +(bank.level * bank.capacity_wh).toFixed(1), drawW: +drawW.toFixed(1), pctPerMin: +((drawW * SPEED / 60) / bank.capacity_wh * 100).toFixed(3) },
    devices, speed: SPEED,
  };
}

let last = Date.now();
export function startPower(io: Server) {
  setInterval(async () => {
    const now = Date.now();
    const dtH = ((now - last) / 3_600_000) * SPEED;
    last = now;
    try {
      const rows = await loadDevices();
      const bank = rows.find((d) => d.id === 'bank');
      if (!bank) return;
      let bankWh = bank.level * bank.capacity_wh;
      const full: string[] = [];
      let changed = false;
      const empty: string[] = [];
      for (const d of rows) {
        if (d.id === 'bank' || !d.in_use) continue;
        const left = d.level - (d.use_w * dtH) / d.capacity_wh;
        if (left <= 0) { await q('UPDATE devices SET level = 0, in_use = false WHERE id = $1', [d.id]); empty.push(d.name); }
        else await q('UPDATE devices SET level = $1 WHERE id = $2', [left, d.id]);
        d.level = Math.max(0, left);
        changed = true;
      }
      for (const d of rows) {
        if (d.id === 'bank' || !d.charging) continue;
        if (d.level >= 1) { await q('UPDATE devices SET charging = false WHERE id = $1', [d.id]); full.push(d.name); changed = true; continue; }
        if (bankWh <= 0) continue;
        const give = Math.min(d.charge_w * dtH, (1 - d.level) * d.capacity_wh, bankWh * EFFICIENCY);
        bankWh -= give / EFFICIENCY;
        await q('UPDATE devices SET level = LEAST(1, level + $1) WHERE id = $2', [give / d.capacity_wh, d.id]);
        changed = true;
      }
      if (!changed) return;
      const level = Math.max(0, bankWh / bank.capacity_wh);
      await q("UPDATE devices SET level = $1 WHERE id = 'bank'", [level]);
      await q("UPDATE supplies SET qty = $1, updated_at = now() WHERE key = 'power_bank'", [Math.round(level * 1000) / 10]);
      io.emit('power:update', { ...powerView(await loadDevices()), full, empty });
    } catch (e) { console.error('power tick', (e as Error).message); }
  }, 3000);
}
