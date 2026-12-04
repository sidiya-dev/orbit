import type { Server } from 'socket.io';
import { config, helipad } from './config.js';
import { q } from './db.js';
import { computeScore, type Factor, type Level } from './vigilance.js';
import { findStorm, getWeather, type Storm } from './weather.js';
import { computeOutlook, computeScenarios, loadSources, loadStock, type SupplyStatus } from './supplies.js';
import { missionNow } from './mission.js';
import { BODY_SPEED, awakeSince, computeFuel, loadIntake, walkedToday, type Fuel } from './fuel.js';

/**
 * Escalation ladder:
 *   normal ─(score<70)→ nudged ─(score<50 or HQ ping)→ prompted
 *   prompted ─(no answer PROMPT_TIMEOUT_S)→ alarm ─(no answer DISPATCH_TIMEOUT_S)→ dispatched
 * Rescue (an incident is open from alarm/SOS/HQ dispatch until HQ closes it):
 *   dispatched ─(QrX16 reaches him)→ on_scene ─(he boards, or HQ brings him)→ returning
 *   returning ─(QrX16 reaches camp)→ safe ─(HQ closes the incident)→ normal
 * "I'm OK" before the rover arrives recalls it and closes the incident as a false alarm.
 */
export type Phase = 'normal' | 'nudged' | 'prompted' | 'alarm' | 'dispatched' | 'on_scene' | 'returning' | 'safe';
const RESCUE: Phase[] = ['dispatched', 'on_scene', 'returning', 'safe'];
const QUIET_AFTER_CLOSE_MS = 2 * 60 * 1000; // let him recover before nagging again

export interface ExplorerState {
  score: number;
  level: Level;
  phase: Phase;
  factors: Factor[];
  lastSeen: string | null;
  position: { lat: number; lon: number } | null;
  battery: number | null;
  heartRate: number | null;
  promptedAt: string | null;
  incident: { openedAt: string; cause: string } | null;
  fuel: Fuel;
  supplies: SupplyStatus;
  evaluatedAt: string;
}

const ACK_QUIET_MS = 10 * 60_000;
const MOTION_THRESHOLD = 0.6; // m/s² above gravity = "really moving"
const DEFAULT_REACTION_MS = 350;

export class Engine {
  phase: Phase = 'normal';
  promptedAt: number | null = null;
  incident: { openedAt: number; cause: string } | null = null;
  private carrying = false;     // explorer is riding in QrX16
  private quietUntil = 0;
  private lastSeenMs: number | null = null;
  // The base closed an incident while the phone was silent: don't reopen one until the phone sends something new.
  private closedSilentAt: number | null = null;
  private offlineWarned = false;
  // Per paired phone: when it said its screen locked. Only the phone that sent the last data counts.
  screenOff = new Map<number | string, number>();
  lastDataAt = new Map<number | string, number>(); // per phone: when it last sent data
  // After "I'm OK": don't nag again for 10 min unless he goes silent or gets clearly worse.
  private ackQuietUntil = 0;
  private ackScore = 100;
  state: ExplorerState | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private water: Fuel['water']['status'] = 'ok';
  private adviceAt = new Map<string, number>(); // last time each water/food advice went out

  constructor(private io: Server) {}

  async start() {
    await this.restore();
    this.timer = setInterval(() => void this.tick(), config.evalIntervalMs);
    void this.tick();
  }

  // ── Persistence: phase, incident and timers survive an API restart ──
  private saved = '';
  private snapshot() {
    return JSON.stringify({
      phase: this.phase, promptedAt: this.promptedAt, incident: this.incident, carrying: this.carrying,
      quietUntil: this.quietUntil, closedSilentAt: this.closedSilentAt, ackQuietUntil: this.ackQuietUntil, ackScore: this.ackScore,
    });
  }
  async persist() {
    const snap = this.snapshot();
    if (snap === this.saved) return;
    await q(`INSERT INTO engine_state (id, data, updated_at) VALUES (1, $1, now())
             ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`, [snap]);
    this.saved = snap;
  }
  private async restore() {
    const [row] = await q<{ data: Record<string, unknown> }>('SELECT data FROM engine_state WHERE id = 1');
    if (!row) return;
    const d = row.data as Partial<{ phase: Phase; promptedAt: number | null; incident: { openedAt: number; cause: string } | null; carrying: boolean; quietUntil: number; closedSilentAt: number | null; ackQuietUntil: number; ackScore: number }>;
    this.phase = d.phase ?? 'normal';
    this.promptedAt = d.promptedAt ?? null;
    this.incident = d.incident ?? null;
    this.carrying = d.carrying ?? false;
    this.quietUntil = d.quietUntil ?? 0;
    this.closedSilentAt = d.closedSilentAt ?? null;
    this.ackQuietUntil = d.ackQuietUntil ?? 0;
    this.ackScore = d.ackScore ?? 100;
    this.saved = this.snapshot();
    if (this.phase !== 'normal') console.log(`engine restored mid-escalation: phase ${this.phase}${this.incident ? `, incident "${this.incident.cause}"` : ''}`);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.evaluate();
    } catch (err) {
      console.error('engine tick failed', err);
    } finally {
      this.running = false;
    }
  }

  async evaluate(): Promise<ExplorerState> {
    const now = Date.now();
    const [latest] = await q(
      'SELECT * FROM telemetry ORDER BY ts DESC LIMIT 1',
    );
    const [motion] = await q<{ ts: Date | null }>(
      'SELECT max(ts) AS ts FROM telemetry WHERE motion >= $1', [MOTION_THRESHOLD],
    );
    const [gait] = await q<{ cadence_var: number }>(
      // Gait only means something while he's really walking (≥ 60 steps/min, last 2 min).
      // Otherwise a phone shaken in the hand reads as "stumbling".
      "SELECT cadence_var FROM telemetry WHERE cadence_var IS NOT NULL AND cadence >= 60 AND ts > now() - interval '2 minutes' ORDER BY ts DESC LIMIT 1",
    );
    const [react] = await q<{ reaction_ms: number }>(
      'SELECT reaction_ms FROM telemetry WHERE reaction_ms IS NOT NULL ORDER BY ts DESC LIMIT 1',
    );
    // Baseline = median of the explorer's first 5 reaction tests (his own normal).
    const [base] = await q<{ m: number | null }>(
      `SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY reaction_ms) AS m FROM
         (SELECT reaction_ms FROM telemetry WHERE reaction_ms IS NOT NULL ORDER BY ts ASC LIMIT 5) s`,
    );
    const [{ count: overdue }] = await q<{ count: string }>(
      `SELECT count(*) FROM tasks
       WHERE last_done_at IS NULL OR last_done_at + make_interval(secs => interval_hours * 3600 / $1) < now()`, [BODY_SPEED],
    );
    const [pos] = await q<{ lat: number; lon: number }>(
      'SELECT lat, lon FROM telemetry WHERE lat IS NOT NULL ORDER BY ts DESC LIMIT 1',
    );
    const [batt] = await q<{ battery: number }>(
      'SELECT battery FROM telemetry WHERE battery IS NOT NULL ORDER BY ts DESC LIMIT 1',
    );
    // Only trust a pulse reading from the last 2 minutes (strap may have disconnected).
    const [pulse] = await q<{ heart_rate: number }>(
      "SELECT heart_rate FROM telemetry WHERE heart_rate IS NOT NULL AND ts > now() - interval '2 minutes' ORDER BY ts DESC LIMIT 1",
    );
    const weather = await getWeather();

    const lastSeen = latest ? new Date(latest.ts).getTime() : null;

    // Fatigue 0..1: slower reactions than his normal, racing pulse at rest, stumbling gait, long day.
    const lerp = (v: number, a: number, b: number) => Math.min(1, Math.max(0, (v - a) / (b - a)));
    const moving = (latest?.motion ?? 0) >= MOTION_THRESHOLD;
    const mission = await missionNow(now);
    const dayFrom = mission.bodyDayStart;
    // He is up at dawn: the mission day starts at 06:00 even if the phone was opened later.
    const since = Math.min(await awakeSince(now, dayFrom), dayFrom);
    const fatigue = Math.max(
      react ? lerp(react.reaction_ms / (base?.m ?? DEFAULT_REACTION_MS), 1.1, 1.8) : 0,
      pulse && !moving ? lerp(pulse.heart_rate, 90, 125) : 0,
      gait ? lerp(gait.cadence_var, 0.15, 0.45) : 0,
      lerp(((now - since) * BODY_SPEED) / 3_600_000, 10, 16), // body hours awake
    );
    const fuel = computeFuel({
      now, awakeSince: since, dayFrom, heatIndexC: weather.heatIndexC, dayMaxC: weather.daily[0]?.maxTempC ?? weather.heatIndexC, fatigue,
      ...(await walkedToday(now, dayFrom)), ...(await loadIntake(dayFrom)),
    });

    const { stock } = await loadStock();
    const today = weather.daily[0];
    const supplies = computeScenarios({
      stock, waterGoalMl: fuel.water.goalMl, foodGoalKcal: fuel.food.goalKcal, heatIndexC: weather.heatIndexC,
      position: pos ?? null, camp: config.camp, sources: await loadSources(),
      rainingNow: weather.rainMm > 0.1, rainToday: !!today && (today.rainMm >= 2 || today.rainChance >= 60),
      nightMinC: weather.daily[1]?.minTempC ?? today?.minTempC ?? 14, phoneBattery: batt?.battery ?? null,
    });
    // Mission outlook: does each consumable last until the next resupply drop?
    supplies.outlook = computeOutlook(stock, mission.day, mission.of, {
      waterL: fuel.water.goalMl / 1000, foodKcal: fuel.food.goalKcal, heatIndexC: weather.heatIndexC,
      nightMinC: weather.daily[1]?.minTempC ?? today?.minTempC ?? 14,
    });
    const short = supplies.outlook.rows.filter((r) => r.short > 0);
    if (short.length) {
      const where = supplies.outlook.nextDrop ? `the next drop (day ${supplies.outlook.nextDrop})` : 'the end of the mission';
      supplies.scenarios.push({ key: 'dropShort', severity: 'info',
        title: `Not enough until ${where}`,
        text: short.map((r) => `${r.name} lasts ${r.lastsDays} d, short by ${r.short} d`).join('; ') + '.',
        action: 'Ask base to bring the drop forward, or send it with QrX16.', params: { day: mission.day } });
    }

    // Screen locked in his pocket: the phone said so just after its last data, and not too long ago.
    // With several paired phones, silence only counts as "in the pocket" if every phone that was sending
    // in the last 15 min said its screen locked after its last data. The earliest lock starts the window.
    const recent = [...this.lastDataAt].filter(([, t]) => now - t < 15 * 60_000);
    const locks = recent.map(([id, t]) => { const off = this.screenOff.get(id); return off !== undefined && off >= t - 10_000 ? off : null; });
    const offAt = recent.length && locks.every((x) => x !== null) ? Math.min(...(locks as number[])) : undefined;
    const atCampNow = supplies.atCamp;
    const pocketWindowS = atCampNow ? 600 : 300; // 10 min at camp, 5 min on the trail; then the normal silence rules
    const pocketedNow = offAt !== undefined && lastSeen !== null;
    const pocketed = pocketedNow && now - offAt! < pocketWindowS * 1000;
    // On the trail, a pocket window that ran out goes straight to the base: no "ça va ?" can reach a locked phone anyway.
    const pocketedTimedOut = pocketedNow && !pocketed && !supplies.atCamp;
    const { score, level, factors } = computeScore({
      now,
      lastSeen,
      // Until the first real movement, count from the first data point.
      lastMotionAt: motion?.ts ? new Date(motion.ts).getTime() : lastSeen,
      cadenceVar: gait?.cadence_var ?? null,
      reactionMs: react?.reaction_ms ?? null,
      baselineReactionMs: base?.m ?? DEFAULT_REACTION_MS,
      heatIndexC: weather.heatIndexC,
      heartRate: pulse?.heart_rate ?? null,
      moving: (latest?.motion ?? 0) >= MOTION_THRESHOLD,
      overdueTasks: Number(overdue),
      silenceS: pocketed ? pocketWindowS : config.silenceS,
      // At mission night he sleeps: stillness is expected. Silence, pulse and heat still count.
      // Only at camp: lying still out in the desert at night could be a fall, so the rule stays on there.
      // Screen locked: no sensor data is not proof he is lying still, so immobility waits too.
      asleep: pocketed || (mission.phase === 'night' && supplies.atCamp && (latest?.motion ?? 0) < MOTION_THRESHOLD),
      extra: fuel.penalties,
    });

    // No telemetry yet = mission not started: show the score but never escalate.
    this.water = fuel.water.status;
    this.lastSeenMs = lastSeen;
    const silent = factors.some((f) => f.key === 'silence');
    const baseAlreadyDecided = silent && this.closedSilentAt !== null && lastSeen !== null && lastSeen <= this.closedSilentAt;
    if (lastSeen !== null && now > this.quietUntil && !baseAlreadyDecided) await this.escalate(score, now, pos ?? null, silent, pocketedTimedOut);
    // Water and food advice pauses only while the rover is actively rescuing him (its own screen says what to do).
    // Back at camp ("safe", waiting for HQ to close the incident) he needs it as much as ever.
    if (!['dispatched', 'on_scene', 'returning'].includes(this.phase)) {
      // At mission night he sleeps: only the dangerous one (drinking too much) still goes out.
      if (mission.phase === 'night') fuel.advice = fuel.advice.filter((a) => a.key === 'waterOver');
      await this.adviseFuel(fuel, now, pos ?? null);
      await this.adviseSupplies(supplies, now, pos ?? null);
    }
    await this.watchStorm(weather, now, pos ?? null);

    this.state = {
      score, level, factors, phase: this.phase,
      lastSeen: lastSeen ? new Date(lastSeen).toISOString() : null,
      position: pos ?? null,
      battery: batt?.battery ?? null,
      heartRate: pulse?.heart_rate ?? null,
      promptedAt: this.promptedAt ? new Date(this.promptedAt).toISOString() : null,
      incident: this.incident ? { openedAt: new Date(this.incident.openedAt).toISOString(), cause: this.incident.cause } : null,
      fuel,
      supplies,
      evaluatedAt: new Date(now).toISOString(),
    };
    await q('INSERT INTO vigilance_log (score, level, phase, factors) VALUES ($1,$2,$3,$4)',
      [score, level, this.phase, JSON.stringify(factors)]);
    this.io.emit('state:update', this.state);
    await this.persist();
    return this.state;
  }

  /** Water/food advice to his phone; the dangerous ones also reach the base station. Each at most every 20 min. */
  private async adviseFuel(fuel: Fuel, now: number, pos: { lat: number; lon: number } | null) {
    for (const a of fuel.advice) {
      const last = this.adviceAt.get(a.key) ?? 0;
      if (now - last < Math.max((20 / BODY_SPEED) * 60_000, 90_000)) continue; // 20 body-minutes, never more than one per 90 s
      this.adviceAt.set(a.key, now);
      this.io.to('explorer').emit('explorer:nudge', { key: a.key, params: a.params, message: a.text });
      if (a.severity === 'warning') await this.raiseAlert('warning', 'fuel', a.text, pos, 'fuel:' + a.key.replace(/(Over|Dry|Low|Repeat|Empty)$/, ''));
    }
    // Once the problem is gone, the next one can be announced straight away.
    for (const k of [...this.adviceAt.keys()]) if (!k.startsWith('sup:') && !fuel.advice.some((a) => a.key === k)) this.adviceAt.delete(k);
  }

  // ── Storm watch: warn once when a storm shows up in the forecast, again when it is under an hour away ──
  storm: Storm | null = null;
  private stormWarned = new Map<number, 'ahead' | 'soon' | 'now'>();
  async stormSim(): Promise<Storm | null> {
    const [row] = await q<{ value: Storm }>("SELECT value FROM settings WHERE key = 'stormSim'");
    return row?.value ?? null;
  }
  private async watchStorm(weather: Awaited<ReturnType<typeof getWeather>>, now: number, pos: { lat: number; lon: number } | null) {
    const st = findStorm(weather, await this.stormSim(), now);
    const changed = JSON.stringify(st) !== JSON.stringify(this.storm);
    this.storm = st;
    if (changed) this.io.emit('storm:update', st);
    if (!st) return;
    const inMin = Math.round((st.startsAt - now) / 60000);
    const stage = inMin <= 0 ? 'now' : inMin <= 60 ? 'soon' : 'ahead';
    const order = { ahead: 0, soon: 1, now: 2 };
    const was = this.stormWarned.get(st.startsAt);
    if (was && order[was] >= order[stage]) return;
    this.stormWarned.set(st.startsAt, stage);
    const what = { thunderstorm: 'Thunderstorm', sandstorm: 'Sandstorm', 'heavy rain': 'Heavy rain' }[st.kind];
    const when = stage === 'now' ? 'now' : inMin < 60 ? `in ${inMin} min` : `in about ${Math.round(inMin / 60)} h`;
    const detail = `${st.gustKmh >= 40 ? `gusts ${st.gustKmh} km/h` : ''}${st.gustKmh >= 40 && st.rainMm >= 1 ? ', ' : ''}${st.rainMm >= 1 ? `${st.rainMm} mm of rain` : ''}`;
    const advice = st.kind === 'thunderstorm' ? 'Get off the dunes and away from the mast. Crouch low if caught in the open.'
      : st.kind === 'sandstorm' ? 'Stay at camp or shelter behind QrX16. Cover your face and eyes, peg the tent down.'
      : 'Keep out of dry river beds: they flood fast. Stay on high ground.';
    const level = stage === 'ahead' ? 'warning' : 'alarm';
    await this.raiseAlert(level, 'storm', `${what} expected ${when}${detail ? ` (${detail})` : ''}.${st.simulated ? ' [simulated]' : ''}`, pos, 'storm');
    this.io.to('explorer').emit('explorer:nudge', { key: 'supply', title: `${what} ${when}`, severity: level, params: {}, message: `${what} ${when}${detail ? `, ${detail}` : ''}. ${advice}` });
  }

  /** Stock emergencies (no water to walk back, no fire on a cold night...). Warnings and alarms also reach the base station. */
  private async adviseSupplies(sup: SupplyStatus, now: number, pos: { lat: number; lon: number } | null) {
    for (const sc of sup.scenarios) {
      const k = 'sup:' + sc.key;
      const every = Math.max(2, (sc.severity === 'alarm' ? 15 : sc.severity === 'warning' ? 60 : 180) / BODY_SPEED);
      if (now - (this.adviceAt.get(k) ?? 0) < every * 60_000) continue;
      this.adviceAt.set(k, now);
      this.io.to('explorer').emit('explorer:nudge', { key: 'supply', title: sc.title, severity: sc.severity, params: sc.params, message: `${sc.title}. ${sc.action}` });
      if (sc.severity !== 'info') await this.raiseAlert(sc.severity, 'supplies', `${sc.title}: ${sc.text} ${sc.action}`, pos, 'sup:' + sc.key);
    }
    for (const k of [...this.adviceAt.keys()]) if (k.startsWith('sup:') && !sup.scenarios.some((s) => 'sup:' + s.key === k)) this.adviceAt.delete(k);
  }

  private async escalate(score: number, now: number, pos: { lat: number; lon: number } | null, silent = false, pocketTimedOut = false) {
    // He just said he's fine: respect it, unless the phone went silent or he dropped a further 15 points.
    if (!silent) this.offlineWarned = false; // back online: a new silence gets a new warning
    if (pocketTimedOut && silent && !this.offlineWarned && (this.phase === 'normal' || this.phase === 'nudged' || this.phase === 'prompted')) {
      this.offlineWarned = true;
      this.phase = 'alarm';
      this.promptedAt = this.promptedAt ?? now;
      this.openIncident('phone silent on the trail after its screen locked');
      await this.raiseAlert('alarm', 'offline',
        'Phone silent on the trail: its screen locked and nothing since. Try the radio or the satellite phone, then send QrX16 to his last position if there is still no contact.', pos);
      return;
    }
    const heardRecently = now < this.ackQuietUntil && !silent && score > this.ackScore - 15;
    if (heardRecently) return;
    if (this.phase === 'normal' && score < 70) {
      this.phase = 'nudged';
      // The break advice follows his water: never "drink" when he has drunk too much.
      const w = this.water;
      const key = w === 'over' ? 'shadeSalt' : w === 'low' || w === 'dry' ? 'shade' : 'shadeRest';
      const message = { shade: 'Take a break in the shade and drink 500 ml of water.', shadeSalt: 'Take a break in the shade. No more water for now; take a salt sachet.', shadeRest: 'Take a break in the shade and rest a few minutes.' }[key];
      this.io.to('explorer').emit('explorer:nudge', { key, message });
    }
    if ((this.phase === 'normal' || this.phase === 'nudged') && score < 50) {
      await this.prompt('vigilance score below 50');
    }
    if (this.phase === 'nudged' && score >= 75) {
      this.phase = 'normal'; // recovered on his own
    }
    if (this.phase === 'prompted' && this.promptedAt && now - this.promptedAt > config.promptTimeoutS * 1000) {
      this.phase = 'alarm';
      this.openIncident('no answer to check-in');
      await this.raiseAlert('alarm', 'vigilance',
        `Explorer did not answer the check-in for ${config.promptTimeoutS} s (score ${score}).`, pos);
    }
    if (this.phase === 'alarm' && this.promptedAt && now - this.promptedAt > config.dispatchTimeoutS * 1000) {
      if (!silent) {
        await this.dispatch('QrX16', pos, 'automatic: no answer from explorer');
      } else if (!this.offlineWarned) {
        // The phone is silent: maybe a fall, maybe a dead zone or an empty battery. The rover does not leave on its own;
        // the base decides (radio, satellite phone, beacon), with his last known position.
        this.offlineWarned = true;
        await this.raiseAlert('alarm', 'offline',
          'Phone offline: no data and no answer. Try the radio or the satellite phone, then send QrX16 to his last position if there is still no contact.', pos);
      }
    }
  }

  /** Ask the explorer "ça va ?" — his phone speaks and listens. */
  /**
   * Ask "ça va ?" on his phone. From normal/nudged this starts the escalation clock.
   * A base station ping always rings the phone, even mid-escalation or mid-rescue,
   * but then it never resets the alarm timers. Returns how many explorer phones heard it.
   */
  async prompt(reason: string, fromHq = false) {
    const starts = this.phase === 'normal' || this.phase === 'nudged';
    if (!starts && !fromHq) return { delivered: 0, startedClock: false };
    let timeoutS: number | null = null;
    if (starts) {
      this.phase = 'prompted';
      this.promptedAt = Date.now();
      timeoutS = config.promptTimeoutS;
    } else if (this.phase === 'prompted' && this.promptedAt) {
      timeoutS = Math.max(0, Math.round(config.promptTimeoutS - (Date.now() - this.promptedAt) / 1000));
    }
    // Each phone answers "shown" once the question is on screen; count those, not just open connections.
    const connected = (await this.io.in('explorer').fetchSockets()).length;
    const confirmed = new Promise<number>((resolve) => {
      this.io.to('explorer').timeout(5000).emit('explorer:prompt', { say: 'Stéphane, ça va ?', reason, timeoutS },
        (_err: unknown, replies: unknown[]) => resolve(Array.isArray(replies) ? replies.length : 0));
    });
    await this.persist();
    if (!fromHq) { void confirmed.then((n) => this.io.to('hq').emit('hq:prompted', { reason, delivered: n, connected, at: new Date().toISOString() })); return { delivered: 0, connected, startedClock: starts }; }
    const delivered = await confirmed;
    this.io.to('hq').emit('hq:prompted', { reason, delivered, connected, at: new Date().toISOString() });
    return { delivered, connected, startedClock: starts };
  }

  /** Explorer answered ("ça va" / tapped OK). */
  async ack(source: string) {
    const was = this.phase;
    // Once the rover is with him, "ça va" doesn't stop the rescue: HQ closes it.
    if (was === 'on_scene' || was === 'returning' || was === 'safe') {
      this.io.emit('explorer:ok', { source, previousPhase: was, ackedAlerts: [] });
      return { previousPhase: was };
    }
    if (was === 'dispatched') {
      await this.sendRover(config.camp, 'en_route');
      await this.raiseAlert('info', 'rescue', 'Explorer answered he is OK. QrX16 recalled to camp.', null);
      await this.closeIncident('false alarm: explorer answered before the rover arrived');
    }
    this.phase = 'normal';
    this.promptedAt = null;
    this.ackQuietUntil = Date.now() + ACK_QUIET_MS;
    this.ackScore = this.state?.score ?? 100;
    const acked = await q("UPDATE alerts SET status='acked', acked_at=now() WHERE status='open' AND kind IN ('vigilance','sos') RETURNING id");
    this.io.emit('explorer:ok', { source, previousPhase: was, ackedAlerts: acked.map((a) => a.id) });
    await this.persist();
    return { previousPhase: was };
  }

  async sos(pos: { lat: number; lon: number } | null, lateMin = 0, source: 'phone' | 'beacon' = 'phone') {
    await this.raiseAlert('alarm', 'sos',
      source === 'beacon' ? `GPS distress beacon activated${pos ? ` at ${pos.lat.toFixed(5)}, ${pos.lon.toFixed(5)}` : ''}. It keeps transmitting until switched off.`
      : lateMin ? `SOS triggered by the explorer ${lateMin} min ago (sent when his phone found signal).` : 'SOS triggered by the explorer.', pos);
    if (RESCUE.includes(this.phase)) return; // rescue already under way
    this.promptedAt ??= Date.now();
    this.openIncident(source === 'beacon' ? 'distress beacon' : 'SOS');
    await this.dispatch('QrX16', pos, source === 'beacon' ? 'distress beacon' : 'SOS');
  }

  private openIncident(cause: string) {
    this.incident ??= { openedAt: Date.now(), cause };
  }

  private async sendRover(target: { lat: number; lon: number }, status: 'en_route') {
    await q("UPDATE robots SET status=$3, target_lat=$1, target_lon=$2, updated_at=now() WHERE id='QrX16'",
      [target.lat, target.lon, status]);
  }

  /** Called on every robot position from the simulator: drives the rescue forward. */
  async onRobot(r: { id: string; lat: number; lon: number; status: string }) {
    if (r.id === 'HELI' && r.status === 'arrived') {
      await q("UPDATE robots SET status='idle', target_lat=NULL, target_lon=NULL WHERE id='HELI'");
      await this.raiseAlert('info', 'dispatch', 'Helicopter landed at the landing zone.', r);
      this.io.to('explorer').emit('explorer:nudge', { key: 'supply', title: 'Helicopter landed', severity: 'warning', params: {}, message: 'The helicopter is at the landing zone. Go there if you can.' });
      return;
    }
    if (r.id !== 'QrX16') return;
    if (this.carrying) {
      // He's riding in the rover: his position is the rover's.
      const [row] = await q('INSERT INTO telemetry (lat, lon) VALUES ($1,$2) RETURNING *', [r.lat, r.lon]);
      this.io.to('hq').emit('telemetry:update', row);
    }
    if (r.status !== 'arrived') return;
    if (this.phase === 'dispatched') {
      this.phase = 'on_scene';
      await this.raiseAlert('info', 'rescue', 'QrX16 reached the explorer.', r);
      this.emitRescue();
    } else if (this.phase === 'returning') {
      this.phase = 'safe';
      this.carrying = false;
      await this.raiseAlert('info', 'rescue', 'Explorer is back at base camp, safe.', r);
      this.emitRescue();
    } else if (this.remoteCall) {
      this.remoteCall = false;
      await q("UPDATE robots SET status='idle', target_lat=NULL, target_lon=NULL WHERE id='QrX16'");
      await this.raiseAlert('info', 'remote', 'QrX16 reached Stéphane (called with the remote).', r);
      this.io.emit('remote:update', { event: 'arrived' });
    } else if (await this.deliver(r)) {
      // supplies handed over; rover is now driving home
    } else if (!RESCUE.includes(this.phase)) {
      await q("UPDATE robots SET status='idle', target_lat=NULL, target_lon=NULL WHERE id='QrX16'");
    }
  }

  // ── QrX16 hand remote: Stéphane drives the rover himself when nothing else needs it ──
  private remoteCall = false;
  async remote(cmd: 'come' | 'camp' | 'stop' | 'horn', pos: { lat: number; lon: number } | null) {
    if (RESCUE.includes(this.phase)) return { ok: false, error: 'QrX16 is on a rescue. The remote is locked.' };
    if (await this.delivery()) return { ok: false, error: 'QrX16 is on a supply run. The remote is locked.' };
    const msg = {
      come: 'Stéphane called QrX16 to him with the remote.',
      camp: 'Stéphane sent QrX16 back to camp with the remote.',
      stop: 'Stéphane stopped QrX16 with the remote.',
      horn: 'Stéphane sounded QrX16\'s horn and lights.',
    }[cmd];
    if (cmd === 'come') {
      if (!pos) return { ok: false, error: 'No GPS fix on your phone yet.' };
      this.remoteCall = true;
      await this.sendRover(pos, 'en_route');
    } else if (cmd === 'camp') {
      this.remoteCall = false;
      await this.sendRover(config.camp, 'en_route');
    } else if (cmd === 'stop') {
      this.remoteCall = false;
      await q("UPDATE robots SET status='idle', target_lat=NULL, target_lon=NULL, updated_at=now() WHERE id='QrX16'");
    }
    await this.raiseAlert('info', 'remote', msg, cmd === 'come' ? pos : null);
    this.io.emit('remote:update', { event: cmd });
    return { ok: true };
  }

  // ── Resupply by rover ─────────────────────────────────────────
  // Stored in settings so a restart mid-delivery still hands the load over.
  async delivery() {
    const [row] = await q<{ value: Delivery }>("SELECT value FROM settings WHERE key = 'delivery'");
    return row?.value ?? null;
  }

  async sendSupplies(items: Record<string, number>, pos: { lat: number; lon: number } | null) {
    if (RESCUE.includes(this.phase)) return { ok: false, error: 'QrX16 is busy with a rescue' };
    if (await this.delivery()) return { ok: false, error: 'A delivery is already on its way' };
    const target = pos ?? config.camp;
    const d: Delivery = { items, target, sentAt: new Date().toISOString(), leg: 'out' };
    await q("INSERT INTO settings (key, value) VALUES ('delivery', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(d)]);
    await this.sendRover(target, 'en_route');
    const what = describeLoad(items);
    await this.raiseAlert('info', 'supplies', `QrX16 sent with supplies: ${what}.`, target);
    this.io.to('explorer').emit('explorer:nudge', { key: 'supply', title: 'Supplies on the way', severity: 'info', params: {}, message: `QrX16 is bringing ${what}. Stay where you are.` });
    this.io.emit('delivery:update', d);
    return { ok: true, delivery: d };
  }

  /** Rover arrived: on the way out, hand the load over and drive home; on the way back, park. */
  private async deliver(r: { lat: number; lon: number }) {
    const d = await this.delivery();
    if (!d) return false;
    // Only trust an arrival that is really at this leg's end (an old "arrived" can land just after sending).
    const end = d.leg === 'out' ? d.target : config.camp;
    if (Math.hypot(r.lat - end.lat, r.lon - end.lon) > 0.002) {
      await this.sendRover(end, 'en_route');
      return true;
    }
    if (d.leg === 'back') {
      await q("DELETE FROM settings WHERE key = 'delivery'");
      await q("UPDATE robots SET status='idle', target_lat=NULL, target_lon=NULL WHERE id='QrX16'");
      this.io.emit('delivery:update', null);
      return true;
    }
    // Delivered at camp → camp store; out in the desert → his pack.
    const atCamp = Math.hypot(d.target.lat - config.camp.lat, d.target.lon - config.camp.lon) < 0.0015;
    for (const [key, qty] of Object.entries(d.items)) {
      const k = (key === 'water' || key === 'food') ? `${key}_${atCamp ? 'camp' : 'pack'}` : key;
      await q('UPDATE supplies SET qty = qty + $1, updated_at = now() WHERE key = $2', [qty, k]);
    }
    d.leg = 'back';
    await q("UPDATE settings SET value = $1 WHERE key = 'delivery'", [JSON.stringify(d)]);
    await this.sendRover(config.camp, 'en_route');
    const what = describeLoad(d.items);
    await this.raiseAlert('info', 'supplies', `QrX16 delivered ${what}. Driving back to camp.`, r);
    this.io.to('explorer').emit('explorer:nudge', { key: 'supply', title: 'Supplies delivered', severity: 'info', params: {}, message: `QrX16 brought ${what}. Added to your ${atCamp ? 'camp store' : 'pack'}.` });
    this.io.emit('supplies:update', { delivered: true });
    this.io.emit('delivery:update', d);
    await this.evaluate();
    return true;
  }

  /** He climbed in (or HQ sends the rover back with him): drive to camp. */
  async board(source: string) {
    if (this.phase !== 'on_scene') return { ok: false, phase: this.phase };
    this.phase = 'returning';
    this.carrying = true;
    await this.sendRover(config.camp, 'en_route');
    await this.raiseAlert('info', 'rescue', `Explorer aboard QrX16, driving back to camp (${source}).`, null);
    this.emitRescue();
    return { ok: true, phase: this.phase };
  }

  /** HQ closes the incident and writes the report. */
  /** Demo reset (HQ): no incident, no pending nags, a short grace period so the jury starts on a calm screen. */
  async resetForDemo() {
    if (this.incident) await this.closeIncident('demo reset by base station');
    this.phase = 'normal'; this.promptedAt = null; this.carrying = false;
    this.adviceAt.clear(); this.stormWarned.clear(); this.storm = null;
    this.quietUntil = Date.now() + QUIET_AFTER_CLOSE_MS;
    this.emitRescue();
  }

  async closeIncident(outcome = 'explorer safe at base camp') {
    if (!this.incident) return null;
    const silentNow = this.lastSeenMs !== null && Date.now() - this.lastSeenMs > config.silenceS * 1000;
    this.closedSilentAt = silentNow ? this.lastSeenMs : null;
    const openedAt = new Date(this.incident.openedAt);
    const timeline = await q(
      "SELECT ts, level, kind, message FROM alerts WHERE ts >= $1 AND kind <> 'snake' ORDER BY ts", [openedAt],
    );
    const [report] = await q(
      `INSERT INTO incidents (opened_at, closed_at, cause, outcome, timeline)
       VALUES ($1, now(), $2, $3, $4) RETURNING *`,
      [openedAt, this.incident.cause, outcome, JSON.stringify(timeline)],
    );
    await q("UPDATE alerts SET status='acked', acked_at=now() WHERE status='open' AND kind <> 'snake'");
    if (this.phase === 'dispatched' || this.phase === 'on_scene') {
      // Closed before he came back (false alarm, or he walked home): the rover drives back to camp.
      await this.sendRover(config.camp, 'en_route');
    } else if (this.phase !== 'returning') {
      await q("UPDATE robots SET status='idle', target_lat=NULL, target_lon=NULL WHERE id='QrX16' AND status <> 'en_route'");
    }
    this.incident = null;
    this.offlineWarned = false;
    this.carrying = false;
    this.promptedAt = null;
    this.phase = 'normal';
    this.quietUntil = Date.now() + QUIET_AFTER_CLOSE_MS;
    this.io.emit('incident:closed', report);
    this.emitRescue();
    return report;
  }

  private emitRescue() {
    void this.persist();
    if (this.state) this.state = { ...this.state, phase: this.phase, incident: this.incident ? { openedAt: new Date(this.incident.openedAt).toISOString(), cause: this.incident.cause } : null } as ExplorerState;
    this.io.emit('rescue:update', { phase: this.phase, incident: this.incident });
  }

  /** `topic`: a repeating warning (food, water, a storm, a supply problem). A newer one replaces the open one, so the base sees only the latest. */
  async raiseAlert(level: 'info' | 'warning' | 'alarm', kind: string, message: string, pos: { lat: number; lon: number } | null, topic?: string) {
    if (topic) {
      const old = await q("UPDATE alerts SET status='acked', acked_at=now() WHERE status='open' AND topic=$1 RETURNING id", [topic]);
      if (old.length) this.io.emit('alerts:refresh', {});
    }
    const [alert] = await q(
      'INSERT INTO alerts (level, kind, message, lat, lon, topic) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
      [level, kind, message, pos?.lat ?? null, pos?.lon ?? null, topic ?? null],
    );
    this.io.emit('alert:raised', alert);
    return alert;
  }

  /** Send QrX16 to the explorer, or call the helicopter to the landing zone. */
  async dispatch(unit: 'QrX16' | 'helicopter', pos: { lat: number; lon: number } | null, reason: string) {
    if (unit === 'helicopter') {
      // Simulated: the helicopter takes off from the rescue base and flies to the landing zone.
      await q("UPDATE robots SET status='en_route', target_lat=$1, target_lon=$2, updated_at=now() WHERE id='HELI'", [helipad.lat, helipad.lon]);
      const a = await this.raiseAlert('alarm', 'dispatch', `Helicopter took off for the landing zone (${reason}).`, helipad);
      this.io.emit('dispatch', { unit, target: helipad, reason, alertId: a.id });
      return { unit, target: helipad };
    }
    const target = pos ?? config.camp;
    // A rescue takes the rover over: drop any supply run so it can't block later sends.
    this.remoteCall = false;
    const run = await this.delivery();
    if (run) {
      await q("DELETE FROM settings WHERE key = 'delivery'");
      if (run.leg === 'out') await this.raiseAlert('warning', 'supplies', `Supply run cancelled: QrX16 diverted to a rescue (${describeLoad(run.items)} not delivered). Resend it afterwards.`, null);
      this.io.emit('delivery:update', null);
    }
    // Say how old the position is: a lost phone means the rover drives to his LAST known fix.
    const [fix] = await q<{ ts: string }>('SELECT ts FROM telemetry WHERE lat IS NOT NULL ORDER BY ts DESC LIMIT 1');
    const ageMin = fix ? Math.round((Date.now() - Date.parse(fix.ts)) / 60000) : null;
    const where = !pos ? 'no GPS fix, sent to camp' : ageMin !== null && ageMin >= 2 ? `to his last fix, ${ageMin} min old` : 'to his live position';
    await this.sendRover(target, 'en_route');
    this.openIncident(reason);
    this.phase = 'dispatched';
    this.carrying = false;
    const a = await this.raiseAlert('alarm', 'dispatch', `QrX16 dispatched ${where} (${reason}).`, target);
    this.io.emit('dispatch', { unit, target, reason, alertId: a.id, fixAgeMin: ageMin });
    this.emitRescue();
    return { unit, target };
  }
}

export interface Delivery { items: Record<string, number>; target: { lat: number; lon: number }; sentAt: string; leg: 'out' | 'back' }
const UNITS: Record<string, string> = { water: 'L of water', food: 'kcal of food', gas_hours: 'h of gas', wood_dry: 'bundles of wood', fire_starters: 'fire starters', purif_tabs: 'purification tablets', salts: 'salt sachets', first_aid: 'first-aid items' };
function describeLoad(items: Record<string, number>) {
  return Object.entries(items).filter(([, v]) => v > 0).map(([k, v]) => `${v} ${UNITS[k] ?? k}`).join(', ') || 'nothing';
}
