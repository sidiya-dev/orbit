import { q } from './db.js';
import { BODY_SPEED } from './fuel.js';

/**
 * Mission clock: "Seul dans le Namib", 121 days alone during the austral summer.
 * It runs at the demo speed (same as his body and the batteries): one real minute = BODY_SPEED mission minutes,
 * so at 72× a mission day lasts 20 real minutes: a jury sees dawn, the hot hours, sunset and night in one review. Day 1 starts at 06:00 on 15 November.
 */
export const MISSION_DAYS = 121;
const DAY_MS = 86_400_000;
const FIRST_DAY = Date.UTC(2019, 10, 15); // 15 Nov, local mission calendar (shown as-is, no time zone)
const START_HOUR = 6;
// Namib, late spring to summer: sunrise around 05:50–06:20, sunset around 19:00–19:30.
const SUNRISE = 6.1, SUNSET = 19.2;

export interface MissionStart { realStart: number; speed: number }

export async function missionStart(): Promise<MissionStart> {
  const [row] = await q<{ value: MissionStart }>("SELECT value FROM settings WHERE key = 'mission'");
  if (row) {
    if (row.value.speed === BODY_SPEED) return row.value;
    // Demo speed changed: keep the mission exactly where it is (same day and hour), then run at the new speed.
    const now = Date.now();
    const m = { realStart: now - ((now - row.value.realStart) * row.value.speed) / BODY_SPEED, speed: BODY_SPEED };
    await q("UPDATE settings SET value = $1 WHERE key = 'mission'", [JSON.stringify(m)]);
    return m;
  }
  const m = { realStart: Date.now(), speed: BODY_SPEED };
  await q("INSERT INTO settings (key, value) VALUES ('mission', $1) ON CONFLICT (key) DO NOTHING", [JSON.stringify(m)]);
  return m;
}

/** Jump to a given day (HQ, for the demo): that day starts now at 06:00. */
export async function setMissionDay(day: number) {
  const d = Math.max(1, Math.min(MISSION_DAYS, Math.round(day)));
  const realStart = Date.now() - ((d - 1) * DAY_MS) / BODY_SPEED;
  await q("INSERT INTO settings (key, value) VALUES ('mission', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    [JSON.stringify({ realStart, speed: BODY_SPEED })]);
  return missionNow();
}

export async function missionNow(now = Date.now()) {
  const m = await missionStart();
  const elapsed = Math.max(0, (now - m.realStart) * m.speed) + START_HOUR * 3_600_000; // mission ms since midnight of day 1
  const dayIdx = Math.floor(elapsed / DAY_MS);
  const hour = (elapsed % DAY_MS) / 3_600_000;
  const day = Math.min(MISSION_DAYS, dayIdx + 1);
  const over = dayIdx + 1 > MISSION_DAYS;
  const phase = hour < SUNRISE - 0.5 || hour >= SUNSET + 0.5 ? 'night' : hour < SUNRISE + 0.5 ? 'dawn' : hour >= SUNSET - 0.5 ? 'dusk' : 'day';
  const date = new Date(FIRST_DAY + dayIdx * DAY_MS);
  return {
    ...m, day, of: MISSION_DAYS, daysLeft: over ? 0 : MISSION_DAYS - day, over,
    hour: +hour.toFixed(3), clock: `${String(Math.floor(hour)).padStart(2, '0')}:${String(Math.floor((hour % 1) * 60)).padStart(2, '0')}`,
    date: date.toISOString().slice(0, 10), phase, sunrise: SUNRISE, sunset: SUNSET,
    dayStartHour: START_HOUR, realMsPerDay: DAY_MS / m.speed,
    // Real time at which his body day began: 06:00 of this mission day (or of yesterday, before 06:00).
    bodyDayStart: now - (((hour - START_HOUR + 24) % 24) * 3_600_000) / m.speed,
  };
}
