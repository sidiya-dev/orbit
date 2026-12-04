import { config } from './config.js';

export interface Weather {
  temperatureC: number;
  humidity: number;      // %
  windKmh: number;
  heatIndexC: number;
  rainMm: number;        // falling right now
  daily: { date: string; maxTempC: number; minTempC: number; maxWindKmh: number; rainMm: number; rainChance: number }[];
  /** Next 48 h, hour by hour: gusts, rain and thunder, to see a storm coming. */
  hourly: { time: number; gustKmh: number; rainMm: number; code: number }[];
  source: 'open-meteo' | 'fallback';
  fetchedAt: string;
}

export interface Storm { kind: 'thunderstorm' | 'sandstorm' | 'heavy rain'; startsAt: number; endsAt: number; gustKmh: number; rainMm: number; simulated: boolean }

// Thresholds: gusts from 60 km/h lift sand and flatten a tent; WMO codes 95–99 are thunderstorms; 5 mm in an hour floods a dry river bed.
export const STORM_GUST_KMH = 60, STORM_RAIN_MM = 5;

/** The next storm in the forecast (or the simulated one), within the next 48 h. */
export function findStorm(w: Weather, sim: Storm | null, now = Date.now()): Storm | null {
  if (sim && sim.endsAt > now) return sim;
  const bad = (h: Weather['hourly'][number]) => h.code >= 95 || h.gustKmh >= STORM_GUST_KMH || h.rainMm >= STORM_RAIN_MM;
  const hours = w.hourly.filter((h) => h.time + 3_600_000 > now);
  const i = hours.findIndex(bad);
  if (i < 0) return null;
  let j = i;
  while (j + 1 < hours.length && bad(hours[j + 1])) j++;
  const span = hours.slice(i, j + 1);
  const gust = Math.max(...span.map((h) => h.gustKmh)), rain = span.reduce((a, h) => a + h.rainMm, 0);
  const kind = span.some((h) => h.code >= 95) ? 'thunderstorm' : gust >= STORM_GUST_KMH ? 'sandstorm' : 'heavy rain';
  return { kind, startsAt: span[0].time, endsAt: span[span.length - 1].time + 3_600_000, gustKmh: Math.round(gust), rainMm: +rain.toFixed(1), simulated: false };
}

let cache: { at: number; data: Weather } | null = null;
/** Camp moved: fetch the weather for the new place on the next call. */
export function resetWeather() { cache = null; }
const TTL_MS = 10 * 60 * 1000;

/** Heat index (NOAA Rothfusz), in °C. */
export function heatIndexC(tempC: number, rh: number): number {
  const t = tempC * 9 / 5 + 32;
  const simple = 0.5 * (t + 61 + (t - 68) * 1.2 + rh * 0.094);
  let hi = simple;
  if ((simple + t) / 2 >= 80) {
    hi = -42.379 + 2.04901523 * t + 10.14333127 * rh - 0.22475541 * t * rh
      - 0.00683783 * t * t - 0.05481717 * rh * rh + 0.00122874 * t * t * rh
      + 0.00085282 * t * rh * rh - 0.00000199 * t * t * rh * rh;
    if (rh < 13 && t >= 80 && t <= 112) {
      hi -= ((13 - rh) / 4) * Math.sqrt((17 - Math.abs(t - 95)) / 17);
    }
  }
  // Very dry air can push the formula below the air temperature; never report less than it.
  return Math.max(tempC, (hi - 32) * 5 / 9);
}

export async function getWeather(): Promise<Weather> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.data;
  const { lat, lon } = config.camp;
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}`
    + '&current=temperature_2m,relative_humidity_2m,wind_speed_10m,precipitation'
    + '&daily=temperature_2m_max,temperature_2m_min,wind_speed_10m_max,precipitation_sum,precipitation_probability_max&hourly=wind_gusts_10m,precipitation,weather_code&forecast_hours=48&forecast_days=5&timezone=UTC&timeformat=unixtime';
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`open-meteo ${res.status}`);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const j: any = await res.json();
    const t = j.current.temperature_2m as number;
    const rh = j.current.relative_humidity_2m as number;
    const data: Weather = {
      temperatureC: t,
      humidity: rh,
      windKmh: j.current.wind_speed_10m,
      heatIndexC: heatIndexC(t, rh),
      rainMm: j.current.precipitation ?? 0,
      // Open-Meteo answers in unix seconds here: store an ISO day, like the offline estimate does.
      daily: (j.daily.time as number[]).map((t, i) => ({
        date: new Date(t * 1000).toISOString().slice(0, 10),
        maxTempC: j.daily.temperature_2m_max[i],
        minTempC: j.daily.temperature_2m_min[i],
        maxWindKmh: j.daily.wind_speed_10m_max[i],
        rainMm: j.daily.precipitation_sum[i] ?? 0,
        rainChance: j.daily.precipitation_probability_max[i] ?? 0,
      })),
      hourly: ((j.hourly?.time ?? []) as number[]).map((t, i) => ({
        time: t * 1000, gustKmh: j.hourly.wind_gusts_10m[i] ?? 0, rainMm: j.hourly.precipitation[i] ?? 0, code: j.hourly.weather_code[i] ?? 0,
      })),
      source: 'open-meteo',
      fetchedAt: new Date().toISOString(),
    };
    cache = { at: Date.now(), data };
    return data;
  } catch {
    // Offline or API down: keep the demo alive with typical Namib summer values.
    const data: Weather = {
      temperatureC: 44, humidity: 8, windKmh: 18, heatIndexC: heatIndexC(44, 8), rainMm: 0,
      daily: Array.from({ length: 5 }, (_, i) => ({
        date: new Date(Date.now() + i * 86400000).toISOString().slice(0, 10), maxTempC: 45 + (i % 2), minTempC: 14, maxWindKmh: 25, rainMm: 0, rainChance: 0,
      })),
      hourly: [],
      source: 'fallback',
      fetchedAt: new Date().toISOString(),
    };
    cache = { at: Date.now() - TTL_MS + 60_000, data }; // retry the real API in 1 min
    return data;
  }
}
