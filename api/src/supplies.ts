import { q } from './db.js';
import { generatePackList } from './packlist.js';
/** A number for French text: one decimal, decimal comma (4,3 km). */
const frN = (n: number, d = 1) => n.toFixed(d).replace('.', ',');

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
  { key: 'water_pack', name: 'Eau dans le sac', location: 'pack', qty: 3, unit: 'L' },
  { key: 'water_camp', name: 'Eau au camp (citerne)', location: 'camp', qty: 100, unit: 'L' },
  { key: 'food_pack', name: 'Vivres dans le sac', location: 'pack', qty: 2500, unit: 'kcal' },
  { key: 'food_camp', name: 'Vivres au camp', location: 'camp', qty: 40000, unit: 'kcal' },
  { key: 'gas_hours', name: 'Gaz du réchaud', location: 'pack', qty: 16, unit: 'h de feu' },
  { key: 'wood_dry', name: 'Bois sec', location: 'camp', qty: 10, unit: 'fagots' },
  { key: 'fire_starters', name: 'Allumettes / briquet', location: 'pack', qty: 30, unit: 'pcs' },
  { key: 'purif_tabs', name: 'Pastilles de purification', location: 'pack', qty: 40, unit: 'pastilles' },
  { key: 'salts', name: 'Sels de réhydratation', location: 'pack', qty: 30, unit: 'sachets' },
  { key: 'power_bank', name: 'Batterie externe', location: 'pack', qty: 80, unit: '%' },
  { key: 'first_aid', name: 'Trousse de secours (articles)', location: 'pack', qty: 12, unit: 'articles' },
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
      add({ key: 'waterReturn', severity: 'alarm', title: 'Pas assez d’eau pour rentrer',
        text: `Le camp est à ${frN(dCamp)} km. Par cette chaleur il faut environ ${frN((needMl / 1000))} L pour y arriver ; vous portez ${frN(s.water_pack)} L.`,
        action: nearestSource && nearestSource.km < dCamp ? `Allez vers ${nearestSource.name} (${frN(nearestSource.km)} km) ou appelez le rover.` : 'Faites demi-tour maintenant, marchez aux heures fraîches, ou appelez le rover.',
        params: { km: +dCamp.toFixed(1), needL: +(needMl / 1000).toFixed(1), haveL: s.water_pack } });
    }
  }
  if (waterDays < 0.5 && (!nearestSource || nearestSource.km > 15)) {
    add({ key: 'waterOut', severity: 'alarm', title: 'Bientôt plus d’eau, aucun point d’eau à portée',
      text: `${frN(waterL)} L en tout, environ ${Math.round(waterDays * 24)} h aux besoins du jour. ${nearestSource ? `Point d’eau le plus proche : ${frN(nearestSource.km)} km.` : 'Aucun point d’eau connu en service.'}`,
      action: 'Base : envoyez de l’eau avec le rover maintenant. Stéphane : restez à l’ombre, ne bougez que la nuit.',
      params: { litres: +waterL.toFixed(1), hours: Math.round(waterDays * 24) } });
  } else if (waterDays < 2) {
    add({ key: 'waterLowStock', severity: 'warning', title: 'Réserve d’eau basse',
      text: `${frN(waterL)} L restants, environ ${frN(waterDays)} jours à la chaleur du jour.`,
      action: nearestSource ? `Remplissez à ${nearestSource.name} (${frN(nearestSource.km)} km${nearestSource.treated ? '' : ', à traiter'}) ou demandez un ravitaillement.` : 'Demandez un ravitaillement à la base.',
      params: { litres: +waterL.toFixed(1), days: +waterDays.toFixed(1) } });
  }
  if (!atCamp && s.water_pack < 0.5 && s.water_camp > 0) {
    add({ key: 'packDry', severity: 'warning', title: 'Presque plus d’eau dans le sac',
      text: `${frN(s.water_pack)} L dans le sac.`, action: 'Remplissez le sac avant d’aller plus loin.', params: { litres: s.water_pack } });
  }

  // ── Food ──
  const foodKcal = s.food_pack + s.food_camp;
  const foodDays = foodKcal / Math.max(1, i.foodGoalKcal);
  if (foodDays < 1) {
    add({ key: 'foodOut', severity: 'alarm', title: 'Presque plus de vivres',
      text: `${Math.round(foodKcal)} kcal restantes, moins d’une journée.`, action: 'Base : ravitaillez maintenant. Stéphane : rations de moitié, évitez les longues marches.',
      params: { kcal: Math.round(foodKcal), days: +foodDays.toFixed(1) } });
  } else if (foodDays < 3) {
    add({ key: 'foodLowStock', severity: 'warning', title: 'Réserve de vivres basse',
      text: `Environ ${frN(foodDays)} jours de vivres restants.`, action: 'Prévoyez un ravitaillement maintenant ; il faut du temps pour le rejoindre.',
      params: { kcal: Math.round(foodKcal), days: +foodDays.toFixed(1) } });
  }
  if (!atCamp && s.food_pack <= 0) {
    add({ key: 'packNoFood', severity: 'info', title: 'Pas de vivres dans le sac',
      text: 'Rien à manger en route.', action: 'Rentrez au camp, ou prenez une ration la prochaine fois.', params: {} });
  }

  // ── Fire: cooking, boiling water, warmth at night ──
  const gasOk = s.gas_hours >= 0.5;
  const woodOk = s.wood_dry > 0 && s.fire_starters > 0 && !i.rainingNow;
  const canMakeFire = gasOk || woodOk;
  if (!canMakeFire) {
    const why = [
      !gasOk && 'plus de gaz pour le réchaud',
      s.wood_dry <= 0 && 'pas de bois sec',
      s.wood_dry > 0 && i.rainingNow && 'il pleut et le bois se mouille',
      s.fire_starters <= 0 && 'plus d’allumettes ni de briquet',
    ].filter(Boolean).join(', ');
    const cold = i.nightMinC < 8;
    add({ key: cold ? 'coldNoFire' : 'noFire', severity: cold ? 'alarm' : 'warning',
      title: cold ? `Pas de feu, et ${Math.round(i.nightMinC)} °C cette nuit` : 'Impossible de faire du feu',
      text: `Il ne peut ni cuisiner, ni faire bouillir l’eau, ni se réchauffer : ${why}.`,
      action: cold ? 'Base : envoyez du gaz ou un chauffage avec le rover avant la nuit. Stéphane : abri, vêtements secs, sac de couchage.' : 'Envoyez du gaz ou du bois sec au prochain ravitaillement.',
      params: { nightMinC: Math.round(i.nightMinC) } });
  } else if (i.rainToday && s.wood_dry > 0 && !gasOk) {
    add({ key: 'coverWood', severity: 'info', title: 'Pluie prévue, le bois est votre seul feu',
      text: 'Plus de gaz ; si le bois se mouille, plus de feu.', action: 'Couvrez le bois maintenant, gardez les allumettes au sec.', params: {} });
  }
  if (s.fire_starters > 0 && s.fire_starters < 5) {
    add({ key: 'fewStarters', severity: 'info', title: 'Peu d’allume-feu',
      text: `Plus que ${s.fire_starters} allumettes ou étincelles.`, action: 'Demandez un briquet au prochain ravitaillement.', params: { count: s.fire_starters } });
  }

  // ── Making water safe ──
  if (nearestSource && !nearestSource.treated && s.purif_tabs <= 0 && !canMakeFire) {
    add({ key: 'cantPurify', severity: 'warning', title: 'Impossible de rendre l’eau potable',
      text: `${nearestSource.name} doit être traitée, mais il n’y a ni pastilles ni feu pour la faire bouillir.`,
      action: 'Ne la buvez pas telle quelle, sauf en dernier recours. Demandez des pastilles.', params: {} });
  }

  // ── Power: if the phone dies, ORBIT loses him ──
  if (i.phoneBattery !== null && i.phoneBattery < 0.3 && s.power_bank < 20) {
    add({ key: 'power', severity: 'warning', title: 'Téléphone et batterie externe faibles',
      text: `Téléphone ${Math.round(i.phoneBattery * 100)} %, batterie externe ${Math.round(s.power_bank)} %.`,
      action: 'Rechargez sur le panneau solaire du camp ; si le téléphone s’éteint, la base ne le voit plus.', params: {} });
  }

  // ── Health kit ──
  if (s.first_aid <= 0) {
    add({ key: 'firstAid', severity: 'warning', title: 'Trousse de secours vide', text: 'Plus rien pour soigner une plaie ou une brûlure.', action: 'Réapprovisionnez la trousse.', params: {} });
  }
  if (s.salts <= 0 && i.heatIndexC >= 35) {
    add({ key: 'noSalts', severity: 'info', title: 'Plus de sels de réhydratation', text: 'Par cette chaleur, l’eau seule ne suffit pas.', action: 'Mangez salé avec de l’eau ; demandez des sels.', params: {} });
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
      ('Source du lit de rivière', $1, $2, false, 'unknown', 'Saisonnière. À traiter avant de boire.'),
      ('Cache de ravitaillement B', $3, $4, true, 'ok', 'Jerricans scellés, 40 L.')`,
      [camp.lat + 0.045, camp.lon - 0.02, camp.lat - 0.08, camp.lon + 0.06]);
  }
  // Rows created before the French interface keep their old names: rename them in place.
  for (const it of SEED) await q('UPDATE supplies SET name = $2, unit = $3 WHERE key = $1', [it.key, it.name, it.unit]);
  await q(`UPDATE water_sources SET name = 'Source du lit de rivière', note = 'Saisonnière. À traiter avant de boire.' WHERE name = 'Spring in the dry river bed'`);
  await q(`UPDATE water_sources SET name = 'Cache de ravitaillement B', note = 'Jerricans scellés, 40 L.' WHERE name = 'Resupply cache B'`);
  for (const g of generatePackList(2, true, 35)) await q('UPDATE gear SET name = $2 WHERE qr_code = $1', [g.qrCode, g.name]);
  await q("UPDATE gear SET qty = replace(replace(qty, ' meals', ' repas'), '1 set', '1 lot') WHERE qty LIKE '% meals' OR qty = '1 set'");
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
    ['water', 'Eau', stock.water_pack + stock.water_camp, 'L', use.waterL],
    ['food', 'Vivres', stock.food_pack + stock.food_camp, 'kcal', use.foodKcal],
    ['gas_hours', 'Gaz du réchaud', stock.gas_hours, 'h', 1],                            // ~1 h of cooking a day
    ['wood_dry', 'Bois sec', stock.wood_dry, 'fagots', use.nightMinC < 12 ? 1 : 0.5], // a fire most evenings, every night when cold
    ['fire_starters', 'Allumettes / briquet', stock.fire_starters, 'pcs', 2],
    ['salts', 'Sels de réhydratation', stock.salts, 'sachets', hot ? 2 : 1],
    ['purif_tabs', 'Pastilles de purification', stock.purif_tabs, 'pastilles', 2],
  ];
  const rows: OutlookRow[] = items.map(([key, name, have, unit, perDay]) => {
    const lastsDays = perDay > 0 ? have / perDay : 999;
    return { key, name, have: +have.toFixed(1), unit, perDay: +perDay.toFixed(1), lastsDays: +lastsDays.toFixed(1), short: +Math.max(0, daysToGo - lastsDays).toFixed(1) };
  });
  return { day, of, nextDrop: until === of && nextDrop > of - 1 ? null : nextDrop, daysToGo, rows };
}
