// The safety ladder and the score, tested without a database: the Engine's database and socket calls are
// replaced by recorders, and time is passed in explicitly. Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeScore, type VigilanceInput } from '../src/vigilance.js';
import { Engine } from '../src/engine.js';
import { config } from '../src/config.js';

// ── The score ──────────────────────────────────────────────────

const base = (over: Partial<VigilanceInput> = {}): VigilanceInput => ({
  now: 1_000_000_000, lastSeen: 1_000_000_000, lastMotionAt: 1_000_000_000, cadenceVar: null,
  reactionMs: null, baselineReactionMs: 400, heatIndexC: null, heartRate: null, moving: false,
  overdueTasks: 0, silenceS: 120, ...over,
});

test('all signals normal gives 100', () => {
  assert.equal(computeScore(base()).score, 100);
});

test('a silent phone caps the score at 25', () => {
  const r = computeScore(base({ lastSeen: 1_000_000_000 - 200_000 }));
  assert.equal(r.score, 25);
  assert.ok(r.factors.some((f) => f.key === 'silence'));
});

test('one slow reaction test counts for half, two count fully', () => {
  const one = computeScore(base({ reactionMs: 800, reactionTests: 1 }));
  const two = computeScore(base({ reactionMs: 800, reactionTests: 2 }));
  assert.equal(one.score, 85);
  assert.equal(two.score, 70);
});

test('lying still while asleep is not a collapse', () => {
  const still = { lastMotionAt: 1_000_000_000 - 20 * 60_000 };
  assert.equal(computeScore(base(still)).score, 65);
  assert.equal(computeScore(base({ ...still, asleep: true })).score, 100);
});

// ── The ladder ─────────────────────────────────────────────────

/** An Engine whose outside world is recorded instead of touched. */
function makeEngine() {
  const emitted: string[] = [];
  const chain = { emit: (ev: string) => { emitted.push(ev); return true; }, timeout: () => chain, fetchSockets: async () => [] };
  const io = { to: () => chain, in: () => chain, emit: chain.emit };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const e = new Engine(io as any) as any;
  const alerts: { level: string; kind: string; topic?: string }[] = [];
  const dispatches: string[] = [];
  e.persist = async () => {};
  e.alarmOpen = true;
  e.offlineAlarmOpen = async () => e.alarmOpen;
  e.closeOfflineAlarm = async () => {};
  e.raiseAlert = async (level: string, kind: string, _m: string, _p: unknown, topic?: string) => { alerts.push({ level, kind, topic }); return { id: alerts.length }; };
  e.dispatch = async (unit: string) => { dispatches.push(unit); e.phase = 'dispatched'; };
  return { e, alerts, dispatches, emitted };
}
const pos = { lat: -24.7, lon: 15.3 };
const S = 1000;

test('no answer while the phone is alive: ça va, then alarm, then the rover leaves', async () => {
  const { e, alerts, dispatches } = makeEngine();
  const t0 = Date.now();
  await e.escalate(40, t0, pos);
  assert.equal(e.phase, 'prompted');
  await e.escalate(40, t0 + (config.promptTimeoutS + 1) * S, pos);
  assert.equal(e.phase, 'alarm');
  assert.ok(e.incident, 'an incident is open');
  assert.ok(alerts.some((a) => a.kind === 'vigilance' && a.level === 'alarm'));
  await e.escalate(40, t0 + (config.dispatchTimeoutS + 1) * S, pos);
  assert.deepEqual(dispatches, ['QrX16']);
});

test('a silent phone never sends the rover by itself: the base is told once', async () => {
  const { e, alerts, dispatches } = makeEngine();
  const t0 = Date.now();
  await e.escalate(25, t0, pos, true);
  await e.escalate(25, t0 + (config.promptTimeoutS + 1) * S, pos, true);
  await e.escalate(25, t0 + (config.dispatchTimeoutS + 1) * S, pos, true);
  await e.escalate(25, t0 + (config.dispatchTimeoutS + 60) * S, pos, true);
  assert.deepEqual(dispatches, []);
  assert.equal(alerts.filter((a) => a.kind === 'offline').length, 1);
});

test('screen locked inside the pocket window: no ça va, nothing happens', async () => {
  const { e, alerts } = makeEngine();
  await e.escalate(25, Date.now(), pos, true, false, false, true);
  assert.equal(e.phase, 'normal');
  assert.equal(alerts.length, 0);
});

test('pocket window over at camp: a warning first, the incident only after 20 minutes', async () => {
  const { e, alerts } = makeEngine();
  const t0 = Date.now();
  await e.escalate(25, t0, pos, true, true, true);
  assert.ok(alerts.some((a) => a.topic === 'camp-silent'));
  assert.equal(e.incident, null);
  await e.escalate(25, t0 + 10 * 60 * S, pos, true, true, true);
  assert.equal(e.incident, null);
  await e.escalate(25, t0 + 21 * 60 * S, pos, true, true, true);
  assert.ok(e.incident, 'incident after 20 min');
  assert.equal(e.phase, 'alarm');
});

test('pocket window over on the trail: the base is alerted straight away', async () => {
  const { e, alerts } = makeEngine();
  await e.escalate(25, Date.now(), pos, true, true, false);
  assert.ok(e.incident);
  assert.ok(alerts.some((a) => a.kind === 'offline' && a.level === 'alarm'));
});

test('after « ça va », a small further drop does not ask again, a big one does', async () => {
  const { e } = makeEngine();
  const t0 = Date.now();
  e.ackQuietUntil = t0 + 10 * 60 * S; e.ackScore = 45;
  await e.escalate(40, t0, pos);
  assert.equal(e.phase, 'normal', 'he just answered: no nagging');
  await e.escalate(25, t0 + S, pos);
  assert.equal(e.phase, 'prompted');
});

test('the score recovering on its own ends the reminder', async () => {
  const { e } = makeEngine();
  const t0 = Date.now();
  await e.escalate(65, t0, pos);
  assert.equal(e.phase, 'nudged');
  await e.escalate(80, t0 + S, pos);
  assert.equal(e.phase, 'normal');
});

test('an unacknowledged offline alarm rings again every 5 minutes, and stops once acknowledged', async () => {
  const { e, alerts } = makeEngine();
  const t0 = Date.now();
  const at = (min: number) => t0 + (config.dispatchTimeoutS + 1) * S + min * 60 * S;
  await e.escalate(25, t0, pos, true);
  await e.escalate(25, t0 + (config.promptTimeoutS + 1) * S, pos, true);
  await e.escalate(25, at(0), pos, true);
  const offline = () => alerts.filter((a) => a.kind === 'offline').length;
  assert.equal(offline(), 1);
  await e.escalate(25, at(3), pos, true);
  assert.equal(offline(), 1, 'not before 5 min');
  await e.escalate(25, at(5), pos, true);
  assert.equal(offline(), 2, 'rings again');
  e.alarmOpen = false;
  await e.escalate(25, at(10), pos, true);
  await e.escalate(25, at(15), pos, true);
  assert.equal(offline(), 2, 'acknowledged: quiet');
});
