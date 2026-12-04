import { q } from './db.js';
/** A number for French text: one decimal, decimal comma (4,3 km). */
const frN = (n: number, d = 1) => n.toFixed(d).replace('.', ',');

/**
 * Water & food: what his body has spent today vs. what he has put back.
 *
 * Water need (sweat + breathing), field-medicine rules of thumb:
 *   at rest   100 ml/h at a heat index of 25 °C, +15 ml/h per °C above (≈325 ml/h at 40 °C)
 *   walking    60 ml/km at 25 °C, +6 ml/km per °C above (≈150 ml/km at 40 °C → ~1 L/h at 4–5 km/h with a pack)
 *   fatigue   up to +20 % (a tired body regulates heat worse)
 * Kidneys clear at most ~0.8–1 L an hour. Drinking much more than that, or far more than he
 * sweats, dilutes blood sodium (hyponatremia), which is as dangerous as dehydration.
 *
 * Food need (≈75 kg man): ~70 kcal/h awake + ~65 kcal per km walked with a pack.
 */

export type WaterStatus = 'ok' | 'low' | 'dry' | 'over';
export type FoodStatus = 'ok' | 'low' | 'empty' | 'over';

export interface Advice { key: string; severity: 'info' | 'warning'; text: string; params: Record<string, number> }

export interface FuelInput {
  now: number;
  awakeSince: number;          // first sign of life today
  dayFrom: number;             // real ms of 06:00 on the current mission day
  heatIndexC: number;
  dayMaxC: number;             // today's forecast high, for the daily goal
  km: number;                  // walked today
  kmDemo?: boolean;            // part of it came from the base station's field simulator
  kmLastHour: number;
  fatigue: number;             // 0..1
  water: { ts: number; ml: number }[];  // today
  food: { ts: number; kcal: number }[]; // today
  salts: number[];             // electrolyte sachets today (timestamps)
}

export interface Fuel {
  water: { status: WaterStatus; drunkMl: number; needMl: number; goalMl: number; balanceMl: number; lastHourMl: number; lastDrinkMin: number | null; everyMin: number };
  food: { status: FoodStatus; eatenKcal: number; needKcal: number; goalKcal: number; balanceKcal: number; lastMealMin: number | null };
  km: number;
  kmDemo: boolean;
  fatigue: number;
  advice: Advice[];
  penalties: { key: string; penalty: number; detail: string }[];
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const dur = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`);
const L = (ml: number) => frN(ml / 1000);

/**
 * The demo runs on a sped-up body clock (same speed as the power simulation): one real minute
 * counts as SPEED minutes for his body. The body day starts at 06:00 of the mission day,
 * so need and intake are always counted over the same window.
 */
/** Default from the environment; the base station can switch it (real time = 1) and the choice is saved. */
export const DEFAULT_SPEED = Number(process.env.BODY_SPEED ?? process.env.POWER_SPEED ?? 72);
export let BODY_SPEED = DEFAULT_SPEED;
export function setBodySpeed(speed: number) { BODY_SPEED = speed; }
/** The base station's last choice, saved across restarts. */
export async function loadBodySpeed() {
  const [row] = await q<{ value: { speed: number } }>("SELECT value FROM settings WHERE key = 'speed'");
  if (row && (row.value.speed === 1 || row.value.speed === DEFAULT_SPEED)) BODY_SPEED = row.value.speed;
}
function toBodyTime(i: FuelInput): FuelInput {
  const b = (ts: number) => i.now - (i.now - ts) * BODY_SPEED;
  // The body day is the mission day: it starts at 06:00 mission time (at most 24 body hours back).
  const from = Math.max(i.now - 24 * 3_600_000, b(i.dayFrom));
  return {
    ...i,
    awakeSince: Math.max(from, b(i.awakeSince)),
    water: i.water.map((w) => ({ ...w, ts: b(w.ts) })).filter((w) => w.ts >= from),
    food: i.food.map((f) => ({ ...f, ts: b(f.ts) })).filter((f) => f.ts >= from),
    salts: i.salts.map(b).filter((t) => t >= from),
  };
}

export function computeFuel(real: FuelInput): Fuel {
  const i = toBodyTime(real);
  // Awake hours count toward the need up to a 16 h day; asleep at night the need stops growing.
  const hours = clamp((i.now - i.awakeSince) / 3_600_000, 0, 16);
  const hot = Math.max(0, i.heatIndexC - 25);
  const tired = 1 + 0.2 * clamp(i.fatigue, 0, 1);

  // ── Today's goals: a full desert day (16 h awake, at least 8 km), at today's heat ──
  const hotDay = Math.max(0, Math.max(i.dayMaxC, i.heatIndexC) - 25);
  const dayKm = Math.max(i.km, 8);
  const round = (v: number, to: number) => Math.round(v / to) * to;
  const goalMl = round((16 * (100 + 15 * hotDay * 0.7) + dayKm * (60 + 6 * hotDay)) * tired, 100);
  const goalKcal = round(2300 + 65 * dayKm, 50);

  // ── Water ──
  const needMl = Math.round((hours * (100 + 15 * hot) + i.km * (60 + 6 * hot)) * tired);
  const drunkMl = sum(i.water.map((w) => w.ml));
  const balanceMl = drunkMl - needMl;
  const lastHourMl = sum(i.water.filter((w) => i.now - w.ts < 3_600_000).map((w) => w.ml));
  const lastDrink = i.water.length ? Math.max(...i.water.map((w) => w.ts)) : null;
  const lastDrinkMin = lastDrink ? Math.round((i.now - lastDrink) / 60000) : null;
  // How often he should sip: hotter and faster → more often.
  const everyMin = i.heatIndexC >= 40 || i.kmLastHour >= 3 ? 30 : i.heatIndexC >= 32 ? 45 : 75;
  const sinceDrinkMin = lastDrinkMin ?? Math.round(hours * 60);
  const saltsRecent = i.salts.some((t) => i.now - t < 3 * 3_600_000);

  let water: WaterStatus = 'ok';
  const advice: Advice[] = [];
  const penalties: Fuel['penalties'] = [];

  // Only the clear signal: more than the kidneys clear in one hour. The daily need is an estimate,
  // and in the desert telling someone to stop drinking on an estimate is the riskier mistake.
  if (lastHourMl > 1000) {
    water = 'over';
    advice.push({
      key: 'waterOver', severity: 'warning', params: { lastHourMl, drunkMl, needMl },
      text: `Vous avez bu ${L(lastHourMl)} L en une heure. Les reins en éliminent environ 1 L par heure. Ralentissez un moment, par petites gorgées${saltsRecent ? '' : ', et prenez un sachet de sels ou mangez salé'}.`,
    });
    penalties.push({ key: 'water', penalty: lastHourMl > 1500 ? 15 : 8, detail: `boit trop vite : ${L(lastHourMl)} L en une heure` });
  } else if (balanceMl < -1500) {
    water = 'dry';
    advice.push({ key: 'waterDry', severity: 'warning', params: { deficitMl: -balanceMl },
      text: `Il vous manque environ ${L(-balanceMl)} L aujourd’hui. Arrêtez-vous à l’ombre et buvez 500 ml maintenant, puis 250 ml toutes les 15 minutes.` });
    penalties.push({ key: 'water', penalty: 15, detail: `déshydratation : il manque ${L(-balanceMl)} L` });
  } else if (hours >= 0.75 && (balanceMl < -600 || sinceDrinkMin > everyMin)) {
    water = 'low';
    advice.push({ key: 'waterLow', severity: 'info', params: { sinceDrinkMin, deficitMl: Math.max(0, -balanceMl) },
      text: balanceMl < -600
        ? `Vous avez ${L(-balanceMl)} L de retard. Buvez 500 ml.`
        : `Rien bu depuis ${dur(sinceDrinkMin)}. Par cette chaleur, buvez toutes les ${everyMin} min.` });
    penalties.push({ key: 'water', penalty: 5, detail: `eau : ${balanceMl < -600 ? L(-balanceMl) + ' L de retard' : sinceDrinkMin + ' min sans boire'}` });
  }

  // ── Food ──
  const needKcal = Math.round(hours * 70 + i.km * 65);
  const eatenKcal = sum(i.food.map((f) => f.kcal));
  const balanceKcal = eatenKcal - needKcal;
  const lastMeal = i.food.length ? Math.max(...i.food.map((f) => f.ts)) : null;
  const lastMealMin = lastMeal ? Math.round((i.now - lastMeal) / 60000) : null;
  const sinceMealMin = lastMealMin ?? Math.round(hours * 60);
  // A long walk or a tired body burns through reserves faster.
  const mealEvery = i.km >= 10 || i.fatigue >= 0.5 ? 150 : 240;

  let food: FoodStatus = 'ok';
  // Same entry tapped again and again: probably a mistake, say so before it skews everything.
  const recentFood = i.food.filter((f) => i.now - f.ts < 10 * 60_000).length;
  if (recentFood >= 4) {
    advice.push({ key: 'foodRepeat', severity: 'info', params: { count: recentFood },
      text: `${recentFood} repas notés en 10 minutes. Si certains sont des erreurs, utilisez Annuler.` });
  }
  if (eatenKcal > goalKcal * 1.4) {
    food = 'over';
    advice.push({ key: 'foodOver', severity: 'info', params: { eatenKcal, goalKcal },
      text: `${eatenKcal} kcal notées aujourd’hui, bien au-dessus de l’objectif d’environ ${goalKcal}. Levez le pied, et vérifiez les erreurs de saisie.` });
  } else if (hours >= 2 && (sinceMealMin > mealEvery * 1.6 || balanceKcal < -1200)) {
    food = 'empty';
    advice.push({ key: 'foodEmpty', severity: 'warning', params: { sinceMealMin, deficitKcal: -balanceKcal, km: +i.km.toFixed(1) },
      text: `Rien mangé depuis ${Math.round(sinceMealMin / 60)} h et ${frN(i.km)} km marchés${i.kmDemo ? ' (démo)' : ''}. Prenez un vrai repas avant de repartir.` });
    penalties.push({ key: 'food', penalty: 10, detail: `rien mangé depuis ${Math.round(sinceMealMin / 60)} h` });
  } else if (hours >= 2 && (sinceMealMin > mealEvery || balanceKcal < -600)) {
    food = 'low';
    advice.push({ key: 'foodLow', severity: 'info', params: { sinceMealMin, km: +i.km.toFixed(1) },
      text: i.fatigue >= 0.5
        ? `Vous semblez fatigué et votre dernier repas date de ${Math.round(sinceMealMin / 60)} h. Prenez un en-cas maintenant.`
        : `${frN(i.km)} km aujourd’hui${i.kmDemo ? ' (démo)' : ''}, dernier repas il y a ${Math.round(sinceMealMin / 60)} h. C’est l’heure d’un en-cas.` });
    penalties.push({ key: 'food', penalty: 4, detail: `${Math.round(sinceMealMin / 60)} h sans manger` });
  }

  return {
    water: { status: water, drunkMl, needMl, goalMl, balanceMl, lastHourMl, lastDrinkMin, everyMin },
    food: { status: food, eatenKcal, needKcal, goalKcal, balanceKcal, lastMealMin },
    km: +i.km.toFixed(2),
    kmDemo: !!i.kmDemo && i.km > 0,
    fatigue: +i.fatigue.toFixed(2),
    advice,
    penalties,
  };
}

// ── Loading from the database ──────────────────────────────────


function metres(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Distance is summed incrementally so a long day doesn't re-read every GPS point each tick.
const walk = { day: 0, lastId: 0, last: null as { lat: number; lon: number } | null, segs: [] as { ts: number; m: number }[], m: 0, demoM: 0 };

export async function walkedToday(now: number, day: number) {
  if (walk.day !== day) Object.assign(walk, { day, lastId: 0, last: null, segs: [], m: 0, demoM: 0 });
  const rows = await q<{ id: number; ts: string; lat: number; lon: number; carried: boolean; walking: boolean; demo: boolean | null }>(
    `SELECT id, ts, lat, lon, (motion IS NULL AND cadence IS NULL AND battery IS NULL) AS carried,
            (coalesce(cadence, 0) >= 30 OR coalesce(motion, 0) >= 0.6) AS walking,
            source = 'hq-demo' AS demo
     FROM telemetry WHERE lat IS NOT NULL AND ts >= to_timestamp($1 / 1000.0) AND id > $2 ORDER BY id`,
    [day, walk.lastId],
  );
  for (const r of rows) {
    walk.lastId = r.id;
    const p = { lat: r.lat, lon: r.lon };
    if (!walk.last) { walk.last = p; continue; }
    const d = metres(walk.last, p);
    // GPS drifts by several metres while he stands still. A step only counts when the phone also feels
    // him walking, and when he is at least 15 m from the last counted point: drift around one spot never adds up.
    // Jumps over 300 m between fixes are a bad fix or a ride, not walking.
    if (d < 15) continue;
    if (!r.carried && r.walking && d <= 300) { walk.m += d; if (r.demo) walk.demoM += d; walk.segs.push({ ts: Date.parse(r.ts), m: d }); }
    walk.last = p;
  }
  // Same sped-up body clock as water and food: only the last body-day (16 h) of walking counts,
  // and "last hour" is one body hour, so need and intake are measured over the same window.
  const kmSince = (ms: number) => walk.segs.filter((s) => now - s.ts < ms).reduce((a, s) => a + s.m, 0) / 1000;
  walk.segs = walk.segs.filter((s) => now - s.ts < 3_600_000 / BODY_SPEED);
  return { km: walk.m / 1000, kmDemo: walk.demoM > 0, kmLastHour: kmSince(3_600_000 / BODY_SPEED) };
}

export async function loadIntake(day: number) {
  const rows = await q<{ ts: string; kind: string; amount: number }>(
    'SELECT ts, kind, amount FROM intake WHERE ts >= to_timestamp($1 / 1000.0) ORDER BY ts', [day]);
  const t = (r: { ts: string }) => Date.parse(r.ts);
  return {
    water: rows.filter((r) => r.kind === 'water').map((r) => ({ ts: t(r), ml: r.amount })),
    food: rows.filter((r) => r.kind === 'food').map((r) => ({ ts: t(r), kcal: r.amount })),
    salts: rows.filter((r) => r.kind === 'salts').map(t),
  };
}

export async function awakeSince(now: number, day: number) {
  const [r] = await q<{ ts: string }>(
    `SELECT min(ts) AS ts FROM (
       SELECT min(ts) AS ts FROM telemetry WHERE ts >= to_timestamp($1 / 1000.0)
       UNION ALL SELECT min(ts) FROM intake WHERE ts >= to_timestamp($1 / 1000.0)) x`, [day]);
  const first = r?.ts ? Date.parse(r.ts) : now;
  // The body clock is sped up: he counts as awake from his first sign of life, nothing assumed before.
  return first;
}
