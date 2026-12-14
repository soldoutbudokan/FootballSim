import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation, STEP, seededRandom } from '../dist/js/sim.js';

// Fumbles (sim.js FUMBLE): a hard hit can knock the ball loose, everybody
// near it scrambles, and whoever falls on it decides the possession.
function advance(s, seconds, input = {}) { for (let i = 0; i < Math.round(seconds / STEP); i++) s.step(STEP, input); }
function practice(seed = 1, options = {}) { return new Simulation(seed, { offense: 'zone', coverage: 'cover3', difficulty: 'pro', mode: 'reps', ...options }); }

// The back has the ball on a handoff; one linebacker meets him head on at
// `closing` yd/s, every draw on the fumble stream coming up `roll`.
function hit(s, closing, roll = 0) {
  s.snap(); advance(s, 0.8);
  assert.equal(s.carrier, 'R');
  const c = s.byId.R, d = s.defense.find(p => p.role === 'lb');
  c.vx = 0; c.vz = closing / 2; d.vx = 0; d.vz = -closing / 2;
  d.x = c.x; d.z = c.z + 0.6;
  s.fumbleRandom = () => roll;
  s.startTackle(d, c);
  return { c, d };
}

// The ball on the turf at (x, z) with one man on his feet next to it;
// everybody else is down.
function loose(s, x, z, recoverer) {
  s.ball = { x, y: 0.1, z, vx: 0, vy: 0, vz: 0 };
  for (const p of s.players) if (p !== recoverer && p.id !== s.loose.from) { p.action = 'down'; p.actionTime = 10; }
  recoverer.action = 'run'; recoverer.x = x + 0.3; recoverer.z = z;
  s.loose.at = s.time - 1;
  s.checkRecovery();
}

test('a hard hit can knock the ball loose; a soft one never does', () => {
  const s = practice();
  const { c } = hit(s, 12);
  assert.equal(s.phase, 'loose');
  assert.equal(s.carrier, null);
  assert.equal(s.loose.from, c.id);
  assert.ok(s.drainEvents().includes('fumble'));
  assert.ok(s.ball.vy > 0, 'the ball pops up out of his hands');
  const soft = practice();
  hit(soft, 3);
  assert.equal(soft.phase, 'tackle');
  assert.equal(soft.carrier, 'R');
});

test('fumbles can be switched off', () => {
  const s = practice(1, { fumbles: false });
  hit(s, 14);
  assert.equal(s.phase, 'tackle');
});

test('the defense falling on it is a turnover that starts a new drive', () => {
  const s = practice(1, { mode: 'drive' });
  hit(s, 12);
  const at = s.loose.z, spot = s.spot;
  const d = s.defense.find(p => p.role === 'cb');
  loose(s, s.ball.x, s.ball.z + 2, d);
  assert.equal(s.phase, 'dead');
  assert.equal(s.result.kind, 'fumble');
  assert.equal(s.result.label, 'Fumble lost');
  assert.equal(s.result.yards, Math.round(at - spot));
  assert.equal(s.stats.fumbles, 1);
  assert.equal(s.holder, d.id);
  s.next();
  assert.equal(s.spot, 35); assert.equal(s.down, 1); assert.equal(s.toGo, 10);
});

test('the offense falling on it keeps the ball where he recovers it', () => {
  const s = practice();
  hit(s, 12);
  const x = s.offense.find(p => p.id === 'X'), spot = s.spot;
  loose(s, s.ball.x, s.ball.z + 3, x);
  assert.equal(s.result.kind, 'tackle');
  assert.equal(s.result.label, 'Fumble recovered');
  assert.equal(s.carrier, 'X');
  assert.equal(s.result.yards, Math.round(x.z - spot));
  assert.equal(s.stats.fumbles, 0);
});

test('a missed try knocks the ball on instead of ending the scramble', () => {
  const s = practice();
  hit(s, 12);
  const d = s.defense.find(p => p.role === 'cb');
  s.fumbleRandom = () => 0.99;
  loose(s, s.ball.x, s.ball.z + 2, d);
  assert.equal(s.phase, 'loose');
  assert.ok(Math.hypot(s.ball.vx, s.ball.vz) > 0, 'the ball squirts away');
});

test('a fumble out of bounds stays with the offense, no further on than the fumble', () => {
  const s = practice();
  hit(s, 12);
  const at = s.loose.z, spot = s.spot;
  s.ball = { x: 27, y: 0.1, z: at + 6, vx: 3, vy: 0, vz: 0 };
  s.loose.at = s.time - 1;
  s.checkRecovery();
  assert.equal(s.result.kind, 'out');
  assert.equal(s.result.yards, Math.round(at - spot));
});

test('a fumble lost ends a comeback', () => {
  const s = new Simulation(3, { mode: 'comeback', difficulty: 'pro', offense: 'zone', scenario: { deficit: 3, clock: 90, timeouts: 2, spot: 50, down: 1, toGo: 10 } });
  hit(s, 12);
  loose(s, s.ball.x, s.ball.z + 2, s.defense.find(p => p.role === 'cb'));
  assert.deepEqual([s.game.over.result, s.game.over.reason], ['loss', 'Fumble lost']);
});

test('every forced fumble ends in a recovery or a dead ball, with finite positions', () => {
  const outcomes = new Set();
  for (let seed = 1; seed <= 60; seed++) {
    const s = practice(seed);
    hit(s, 12);
    s.fumbleRandom = seededRandom(seed * 7);
    for (let i = 0; i < 6000 && s.phase !== 'dead'; i++) s.step(STEP);
    assert.equal(s.phase, 'dead', 'seed ' + seed);
    outcomes.add(s.result.kind);
    for (const p of s.players) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.z), 'seed ' + seed);
    assert.ok(Number.isFinite(s.ball.x) && Number.isFinite(s.ball.z), 'seed ' + seed);
  }
  assert.ok(outcomes.has('fumble') && outcomes.has('tackle'), [...outcomes].join(', '));
});

test('a seeded rep with a fumble replays exactly', () => {
  const run = () => {
    const s = practice(9);
    hit(s, 12);
    s.fumbleRandom = seededRandom(99);
    for (let i = 0; i < 6000 && s.phase !== 'dead'; i++) s.step(STEP);
    return s.snapshot();
  };
  assert.deepEqual(run(), run());
});
