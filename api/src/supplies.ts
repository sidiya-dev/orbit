import { q } from './db.js';

/**
 * Supplies: what Stéphane carries (pack) and what is stored at base camp, plus the
 * water sources he knows. computeScenarios() turns stock + weather + position into
 * concrete emergencies ("not enough water to walk back", "no way to make fire tonight").
 */

export type SupplyKey =
  | 'water_pack' | 'water_camp' | 'food_pack' | 'food_camp' | 'gas_hours' | 'wood_dry'
  | 'fire_starters' | 'purif_tabs' | 'salts' | 'power_bank' | 'first_aid';

export interface Supply { key: SupplyKey; name: string; location: 'pack' | 'camp'; qty: number; unit: string; sort: number }
export interface WaterSource { id: number; name: string; lat: number; lon: number; treated: boolean; status: 'ok' | 'dry' | 'unknown'; note: string | null }
export interface Scenario { key: string; severity: 'info' | 'warning' | 'alarm'; title: string; text: string; action: string; params: Record<string, number | string> }

// Starting stock: enough for the first 15 days, until the first resupply drop (drops every 15 days). Editable from the phone and the base station.
export const SEED: Omit<Supply, 'sort'>[] = [
  { key: 'water_pack', name: 'Water in the pack', location: 'pack', qty: 3, unit: 'L' },
  { key: 'water_camp', name: 'Water at camp (tank)', location: 'camp', qty: 100, unit: 'L' },
  { key: 'food_pack', name: 'Food in the pack', location: 'pack', qty: 2500, unit: 'kcal' },
  { key: 'food_camp', name: 'Food at camp', location: 'camp', qty: 40000, unit: 'kcal' },
  { key: 'gas_hours', name: 'Stove gas', location: 'pack', qty: 16, unit: 'h of burn' },
  { key: 'wood_dry', name: 'Dry firewood', location: 'camp', qty: 10, unit: 'bundles' },
  { key: 'fire_starters', name: 'Matches / lighter strikes', location: 'pack', qty: 30, unit: 'pcs' },
  { key: 'purif_tabs', name: 'Water purification tablets', location: 'pack', qty: 40, unit: 'tabs' },
  { key: 'salts', name: 'Rehydration salts', location: 'pack', qty: 30, unit: 'sachets' },
  { key: 'power_bank', name: 'Power bank', location: 'pack', qty: 80, unit: '%' },
  { key: 'first_aid', name: 'First-aid kit items', location: 'pack', qty: 12, unit: 'items' },
];

function metres(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export interface ScenarioInput {
  stock: Record<SupplyKey, number>;
  waterGoalMl: number;      // today's goal from fuel.ts
  foodGoalKcal: number;
  heatIndexC: number;
  position: { lat: number; lon: number } | null;
  camp: { lat: number; lon: number };
  sources: WaterSource[];
  rainingNow: boolean;
  rainToday: boolean;       // ≥ 2 mm or ≥ 60 % chance
  nightMinC: number;
  phoneBattery: number | null; // 0..1
}

export interface SupplyStatus {
  atCamp: boolean;
  distanceToCampKm: number | null;
  waterDays: number;
  foodDays: number;
  packWaterHours: number;
  canMakeFire: boolean;
  nearestSource: { name: string; km: number; treated: boolean } | null;
  scenarios: Scenario[];
  outlook?: ReturnType<typeof computeOutlook>;
}

export function computeScenarios(i: ScenarioInput): SupplyStatus {
  const s = i.stock;
  const out: Scenario[] = [];
  const add = (sc: Scenario) => out.push(sc);
  const hot = Math.max(0, i.heatIndexC - 25);
  const perKmMl = 60 + 6 * hot;            // walking water cost (same rule as fuel.ts)
  const restMlH = 100 + 15 * hot;

  const dCamp = i.position ? metres(i.position, i.camp) / 1000 : null;
  const atCamp = dCamp !== null && dCamp < 0.15;

  // ── Water ──
  const waterL = s.water_pack + s.water_camp;
  const waterDays = waterL / Math.max(1, i.waterGoalMl / 1000);
  const packWaterHours = (s.water_pack * 1000) / Math.max(50, restMlH + 4 * perKmMl); // walking ~4 km/h
  const usable = i.sources.filter((w) => w.status !== 'dry');
  const near = i.position
    ? usable.map((w) => ({ w, km: metres(i.position!, w) / 1000 })).sort((a, b) => a.km - b.km)[0] ?? null
    : null;
  const nearestSource = near ? { name: near.w.name, km: +near.km.toFixed(1), treated: near.w.treated } : null;

  // Away from camp: does the pack hold enough water to walk back (with a 30 % margin)?
  if (!atCamp && dCamp !== null && dCamp > 0.3) {
    const needMl = (dCamp * perKmMl + (dCamp / 4) * restMlH) * 1.3;
    if (s.water_pack * 1000 < needMl) {
      add({ key: 'waterReturn', severity: 'alarm', title: 'Not enough water to walk back',
        text: `Camp is ${dCamp.toFixed(1)} km away. Getting there in this heat takes about ${(needMl / 1000).toFixed(1)} L; you carry ${s.water_pack.toFixed(1)} L.`,
        action: nearestSource && nearestSource.km < dCamp ? `Head for ${nearestSource.name} (${nearestSource.km} km) or call the rover.` : 'Turn back now, walk in the cool hours, or call the rover.',
        params: { km: +dCamp.toFixed(1), needL: +(needMl / 1000).toFixed(1), haveL: s.water_pack } });
    }
  }
  if (waterDays < 0.5 && (!nearestSource || nearestSource.km > 15)) {
    add({ key: 'waterOut', severity: 'alarm', title: 'Running out of water, no source in reach',
      text: `${waterL.toFixed(1)} L left in all, about ${Math.round(waterDays * 24)} h at today's needs. ${nearestSource ? `Nearest source ${nearestSource.km} km.` : 'No known working water source.'}`,
      action: 'Base station: send water with the rover now. Stéphane: stay in the shade, move only at night.',
      params: { litres: +waterL.toFixed(1), hours: Math.round(waterDays * 24) } });
  } else if (waterDays < 2) {
    add({ key: 'waterLowStock', severity: 'warning', title: 'Water stock low',
      text: `${waterL.toFixed(1)} L left, about ${waterDays.toFixed(1)} days at today's heat.`,
      action: nearestSource ? `Refill at ${nearestSource.name} (${nearestSource.km} km${nearestSource.treated ? '' : ', treat it'}) or ask for a resupply.` : 'Ask the base station for a resupply.',
      params: { litres: +waterL.toFixed(1), days: +waterDays.toFixed(1) } });
  }
  if (!atCamp && s.water_pack < 0.5 && s.water_camp > 0) {
    add({ key: 'packDry', severity: 'warning', title: 'Pack water almost empty',
      text: `${s.water_pack.toFixed(1)} L in the pack.`, action: 'Refill the pack before going further.', params: { litres: s.water_pack } });
  }

  // ── Food ──
  const foodKcal = s.food_pack + s.food_camp;
  const foodDays = foodKcal / Math.max(1, i.foodGoalKcal);
  if (foodDays < 1) {
    add({ key: 'foodOut', severity: 'alarm', title: 'Food almost gone',
      text: `${Math.round(foodKcal)} kcal left, less than a day.`, action: 'Base station: resupply now. Stéphane: ration to half, avoid long walks.',
      params: { kcal: Math.round(foodKcal), days: +foodDays.toFixed(1) } });
  } else if (foodDays < 3) {
    add({ key: 'foodLowStock', severity: 'warning', title: 'Food stock low',
      text: `About ${foodDays.toFixed(1)} days of food left.`, action: 'Plan a resupply drop now; it takes time to reach him.',
      params: { kcal: Math.round(foodKcal), days: +foodDays.toFixed(1) } });
  }
  if (!atCamp && s.food_pack <= 0) {
    add({ key: 'packNoFood', severity: 'info', title: 'No food in the pack',
      text: 'Nothing to eat on the way.', action: 'Head back to camp, or carry a ration next time.', params: {} });
  }

  // ── Fire: cooking, boiling water, warmth at night ──
  const gasOk = s.gas_hours >= 0.5;
  const woodOk = s.wood_dry > 0 && s.fire_starters > 0 && !i.rainingNow;
  const canMakeFire = gasOk || woodOk;
  if (!canMakeFire) {
    const why = [
      !gasOk && 'stove gas is empty',
      s.wood_dry <= 0 && 'no dry wood',
      s.wood_dry > 0 && i.rainingNow && 'it is raining and the wood is getting wet',
      s.fire_starters <= 0 && 'no matches or lighter left',
    ].filter(Boolean).join(', ');
    const cold = i.nightMinC < 8;
    add({ key: cold ? 'coldNoFire' : 'noFire', severity: cold ? 'alarm' : 'warning',
      title: cold ? `No fire, and ${Math.round(i.nightMinC)} °C tonight` : 'No way to make fire',
      text: `He cannot cook, boil water or keep warm: ${why}.`,
      action: cold ? 'Base station: send gas or a heater with the rover before dark. Stéphane: shelter, dry clothes, sleeping bag.' : 'Send gas or dry wood with the next resupply.',
      params: { nightMinC: Math.round(i.nightMinC) } });
  } else if (i.rainToday && s.wood_dry > 0 && !gasOk) {
    add({ key: 'coverWood', severity: 'info', title: 'Rain expected, wood is your only fire',
      text: 'Gas is empty; if the wood gets wet there is no fire.', action: 'Cover the firewood now, keep the matches dry.', params: {} });
  }
  if (s.fire_starters > 0 && s.fire_starters < 5) {
    add({ key: 'fewStarters', severity: 'info', title: 'Few fire starters left',
      text: `${s.fire_starters} matches or strikes left.`, action: 'Ask for a lighter in the next resupply.', params: { count: s.fire_starters } });
  }

  // ── Making water safe ──
  if (nearestSource && !nearestSource.treated && s.purif_tabs <= 0 && !canMakeFire) {
    add({ key: 'cantPurify', severity: 'warning', title: 'Cannot make source water safe',
      text: `${nearestSource.name} needs treating, but there are no tablets and no fire to boil it.`,
      action: 'Do not drink it raw unless it is that or nothing. Ask for tablets.', params: {} });
  }

  // ── Power: if the phone dies, ORBIT loses him ──
  if (i.phoneBattery !== null && i.phoneBattery < 0.3 && s.power_bank < 20) {
    add({ key: 'power', severity: 'warning', title: 'Phone and power bank both low',
      text: `Phone ${Math.round(i.phoneBattery * 100)} %, power bank ${Math.round(s.power_bank)} %.`,
      action: 'Charge from the solar panel at camp; when the phone dies the base station stops seeing him.', params: {} });
  }

  // ── Health kit ──
  if (s.first_aid <= 0) {
    add({ key: 'firstAid', severity: 'warning', title: 'First-aid kit empty', text: 'Nothing left to treat a wound or a burn.', action: 'Resupply the kit.', params: {} });
  }
  if (s.salts <= 0 && i.heatIndexC >= 35) {
    add({ key: 'noSalts', severity: 'info', title: 'No rehydration salts', text: 'In this heat water alone is not enough.', action: 'Eat salty food with water; ask for salts.', params: {} });
  }

  return {
    atCamp, distanceToCampKm: dCamp === null ? null : +dCamp.toFixed(2),
    waterDays: +waterDays.toFixed(1), foodDays: +foodDays.toFixed(1), packWaterHours: +packWaterHours.toFixed(1),
    canMakeFire, nearestSource, scenarios: out,
  };
}

// ── Database ──────────────────────────────────────────────────

export async function seedSupplies(camp: { lat: number; lon: number }) {
  for (const [n, it] of SEED.entries()) {
    await q(`INSERT INTO supplies (key, name, location, qty, unit, sort) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (key) DO NOTHING`,
      [it.key, it.name, it.location, it.qty, it.unit, n]);
  }
  const [{ count }] = await q<{ count: string }>('SELECT count(*) FROM water_sources');
  if (Number(count) === 0) {
    await q(`INSERT INTO water_sources (name, lat, lon, treated, status, note) VALUES
      ('Spring in the dry river bed', $1, $2, false, 'unknown', 'Seasonal. Treat before drinking.'),
      ('Resupply cache B', $3, $4, true, 'ok', 'Sealed jerrycans, 40 L.')`,
      [camp.lat + 0.045, camp.lon - 0.02, camp.lat - 0.08, camp.lon + 0.06]);
  }
}

export async function loadStock() {
  const rows = await q<Supply>('SELECT key, name, location, qty, unit, sort FROM supplies ORDER BY sort');
  const stock = Object.fromEntries(SEED.map((it) => [it.key, 0])) as Record<SupplyKey, number>;
  for (const r of rows) stock[r.key] = r.qty;
  return { rows, stock };
}

export const loadSources = () => q<WaterSource>('SELECT id, name, lat, lon, treated, status, note FROM water_sources ORDER BY id');

/** Take an amount out of stock: from where he is first, then the other store. Never below 0. */
export async function draw(kind: 'water' | 'food' | 'salts', amount: number, atCamp: boolean) {
  if (kind === 'salts') { await q('UPDATE supplies SET qty = GREATEST(0, qty - $1), updated_at = now() WHERE key = $2', [amount, 'salts']); return; }
  const [first, second] = atCamp ? [`${kind}_camp`, `${kind}_pack`] : [`${kind}_pack`, `${kind}_camp`];
  const [{ qty }] = await q<{ qty: number }>('SELECT qty FROM supplies WHERE key = $1', [first]);
  const take = Math.min(qty, amount);
  await q('UPDATE supplies SET qty = qty - $1, updated_at = now() WHERE key = $2', [take, first]);
  // Away from camp the camp tank can't be reached: only draw from it when he's there.
  if (amount - take > 0 && atCamp) await q('UPDATE supplies SET qty = GREATEST(0, qty - $1), updated_at = now() WHERE key = $2', [amount - take, second]);
}

/**
 * Mission outlook: how many days each consumable lasts at today's use, against the next resupply drop.
 * Drops come every 15 mission days (day 15, 30, … 120); after the last one the stock must reach day 121.
 */
export const DROP_EVERY = 15;
export interface OutlookRow { key: string; name: string; have: number; unit: string; perDay: number; lastsDays: number; short: number }
export function computeOutlook(stock: Record<SupplyKey, number>, day: number, of: number, use: { waterL: number; foodKcal: number; heatIndexC: number; nightMinC: number }) {
  const nextDrop = Math.ceil((day + 0.001) / DROP_EVERY) * DROP_EVERY;
  const until = nextDrop > of - 1 ? of : nextDrop;          // last stretch: to the end of the mission
  const daysToGo = Math.max(0, until - day);
  const hot = use.heatIndexC >= 32;
  const items: [SupplyKey | 'water' | 'food', string, number, string, number][] = [
    ['water', 'Water', stock.water_pack + stock.water_camp, 'L', use.waterL],
    ['food', 'Food', stock.food_pack + stock.food_camp, 'kcal', use.foodKcal],
    ['gas_hours', 'Stove gas', stock.gas_hours, 'h', 1],                            // ~1 h of cooking a day
    ['wood_dry', 'Dry firewood', stock.wood_dry, 'bundles', use.nightMinC < 12 ? 1 : 0.5], // a fire most evenings, every night when cold
    ['fire_starters', 'Matches / strikes', stock.fire_starters, 'pcs', 2],
    ['salts', 'Rehydration salts', stock.salts, 'sachets', hot ? 2 : 1],
    ['purif_tabs', 'Purification tablets', stock.purif_tabs, 'tabs', 2],
  ];
  const rows: OutlookRow[] = items.map(([key, name, have, unit, perDay]) => {
    const lastsDays = perDay > 0 ? have / perDay : 999;
    return { key, name, have: +have.toFixed(1), unit, perDay: +perDay.toFixed(1), lastsDays: +lastsDays.toFixed(1), short: +Math.max(0, daysToGo - lastsDays).toFixed(1) };
  });
  return { day, of, nextDrop: until === of && nextDrop > of - 1 ? null : nextDrop, daysToGo, rows };
}
