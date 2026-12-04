/** A number for French text: one decimal, decimal comma (4,3 km). */
const frN = (n: number, d = 1) => n.toFixed(d).replace('.', ',');
export type Level = 'ok' | 'watch' | 'danger';

export interface VigilanceInput {
  now: number;                     // ms
  lastSeen: number | null;         // last telemetry, ms
  lastMotionAt: number | null;     // last telemetry with real movement, ms
  cadenceVar: number | null;       // latest gait irregularity
  reactionMs: number | null;       // median of the recent reaction tests
  reactionTests?: number;          // how many tests that median is made of
  baselineReactionMs: number;      // the explorer's own normal
  heatIndexC: number | null;
  heartRate: number | null;        // latest bpm (null = no strap connected)
  moving: boolean;                 // walking right now
  overdueTasks: number;
  silenceS: number;
  asleep?: boolean;                // mission night: lying still is sleep, not a collapse
  extra?: Factor[];                // water & food, from fuel.ts
}

export interface Factor { key: string; penalty: number; detail: string }

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const lerp01 = (v: number, from: number, to: number) => clamp((v - from) / (to - from), 0, 1);

/**
 * Vigilance Score, 0..100. Starts at 100 and subtracts a penalty per signal,
 * so the HQ can always see *why* the score dropped.
 */
export function computeScore(i: VigilanceInput): { score: number; level: Level; factors: Factor[] } {
  const factors: Factor[] = [];
  const add = (key: string, penalty: number, detail: string) => {
    if (penalty >= 1) factors.push({ key, penalty: Math.round(penalty), detail });
  };

  // 1. Immobility: no real movement for 5 → 15 minutes costs up to 35 points.
  if (i.lastMotionAt !== null && !i.asleep) {
    const still = (i.now - i.lastMotionAt) / 60000;
    add('immobile', 35 * lerp01(still, 5, 15), `aucun mouvement depuis ${Math.round(still)} min`);
  }

  // 2. Irregular gait: variability 0.15 → 0.45 costs up to 25 points.
  if (i.cadenceVar !== null) {
    add('gait', 25 * lerp01(i.cadenceVar, 0.15, 0.45), `marche irrégulière ${(i.cadenceVar * 100).toFixed(0)} %`);
  }

  // 3. Slower reactions than his own baseline: +20% → +100% costs up to 30 points.
  if (i.reactionMs !== null) {
    const ratio = i.reactionMs / i.baselineReactionMs;
    // A single test counts for half: it takes a second slow one to confirm.
    const single = (i.reactionTests ?? 1) < 2;
    add('reaction', (single ? 15 : 30) * lerp01(ratio, 1.2, 2), `réflexes ${Math.round(i.reactionMs)} ms (normal ${Math.round(i.baselineReactionMs)} ms)${single ? ', un seul test : refaites-le' : ''}`);
  }

  // 4. Heat: heat index 38 → 54 °C costs up to 20 points.
  if (i.heatIndexC !== null) {
    add('heat', 20 * lerp01(i.heatIndexC, 38, 54), `indice de chaleur ${frN(i.heatIndexC)} °C`);
  }

  // 5. Heart rate. A racing pulse at rest is an early heatstroke sign; very low is just as bad.
  if (i.heartRate !== null) {
    const hr = i.heartRate;
    const high = i.moving ? lerp01(hr, 150, 185) : lerp01(hr, 105, 140);
    const low = lerp01(-hr, -45, -35);
    add('pulse', 30 * Math.max(high, low), `pouls ${Math.round(hr)} bpm${i.moving ? ' en marche' : ' au repos'}`);
  }

  // 6. Missed routines: 3 points each, max 10.
  add('tasks', Math.min(10, i.overdueTasks * 3), `${i.overdueTasks} ${i.overdueTasks > 1 ? 'tâches' : 'tâche'} en retard`);

  for (const f of i.extra ?? []) add(f.key, f.penalty, f.detail);

  let score = clamp(100 - factors.reduce((s, f) => s + f.penalty, 0), 0, 100);

  // 7. Silence overrides everything: the phone stopped talking to us.
  if (i.lastSeen !== null) {
    const silentS = (i.now - i.lastSeen) / 1000;
    if (silentS > i.silenceS) {
      factors.push({ key: 'silence', penalty: Math.max(0, Math.round(score - 25)), detail: `aucune donnée depuis ${Math.round(silentS)} s` });
      score = Math.min(score, 25);
    }
  }

  score = Math.round(score);
  const level: Level = score >= 70 ? 'ok' : score >= 50 ? 'watch' : 'danger';
  return { score, level, factors };
}
