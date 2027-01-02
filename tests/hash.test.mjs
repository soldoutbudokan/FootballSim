import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation, WIDTH, GOAL } from '../dist/js/sim.js';
import { PLAYS, RECEIVERS, HASH, formationFor, routeFor, spread } from '../dist/js/plays.js';
import { HURRY } from '../dist/js/sim/comeback.js';

const STEP = 1 / 120;
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) <= e, `${a} is not ${b}`);

// Ends the play with the runner at `x` yd from the middle of the field.
function down(s, x, yards, label, kind) {
  assert.ok(s.ready && s.snap());
  const c = s.byId[s.carrier];
  c.x = x - s.ballX; c.z = s.spot + yards; s.holdBall(c); s.ball.x = c.x;
  s.finish(label, yards, kind);
}
const comeback = (scenario = {}) => new Simulation(5, { mode: 'comeback', scenario: { us: 17, them: 20, clock: 90, timeouts: 3, spot: 50, down: 1, toGo: 10, ...scenario } });

test('the ball is spotted where the runner went down, or on the nearer hash', () => {
  const s = new Simulation(3, { mode: 'drive' });
  assert.equal(s.ballX, 0);
  for (const [x, label, kind, spot] of [
    [1.5, 'Tackled', 'tackle', 1.5], [-20, 'Tackled', 'tackle', -HASH], [14, 'Sacked', 'sack', HASH],
    [-26.6, 'Out of bounds', 'out', -HASH], [26.6, 'Out of bounds', 'out', HASH],
  ]) {
    s.spot = 50; s.down = 1; s.toGo = 10; s.reset(true);
    down(s, x, 2, label, kind); s.next();
    near(s.ballX, spot); near(s.snapshot().ball.x, spot);
    near(s.snapshot().players.find(p => p.id === 'C').x, spot);
  }
});

test('an incompletion goes back to the same hash, a new drive to the middle', () => {
  const s = new Simulation(3, { mode: 'drive' });
  down(s, 20, 3, 'Tackled', 'tackle'); s.next(); near(s.ballX, HASH);
  down(s, -20, 9, 'Incomplete', 'incomplete'); s.next(); near(s.ballX, HASH);
  down(s, 0, 9, 'Intercepted', 'interception'); s.next(); near(s.ballX, 0);
});

test('a fumble forward out of bounds comes back to the spot of the fumble', () => {
  const s = new Simulation(3, { mode: 'drive' });
  s.snap(); s.phase = 'loose'; s.carrier = null;
  s.loose = { from: 'R', at: 0, x: -2, z: s.spot + 1, tried: {} };
  Object.assign(s.ball, { x: WIDTH / 2 + 0.1, z: s.spot + 4, y: 0.2 });
  s.checkRecovery();
  assert.equal(s.result.label, 'Fumble out of bounds'); near(s.nextX, -2);
});

test('from a hash the sidelines stay where they are', () => {
  const s = new Simulation(3, { mode: 'drive' });
  s.ballX = HASH; s.reset(true); s.snap(); s.step(STEP);
  const c = s.byId.QB;
  c.x = 23.3; s.checkCarrier(); assert.equal(s.phase, 'live', 'in bounds');
  c.x = 23.5; s.checkCarrier(); assert.equal(s.result.kind, 'out');
  near(s.nextX, HASH);
});

test('every formation and route fits the field from either hash, in the same order', () => {
  for (const play of PLAYS) for (const flip of [false, true]) for (const ballX of [-HASH, HASH]) {
    const from = formationFor(play), men = spread(from, ballX, flip);
    men.forEach((p, i) => men.forEach((q, j) => assert.equal(Math.sign(p.x - q.x), Math.sign(from[i].x - from[j].x), play.id)));
    for (const p of men) assert.ok(Math.abs((flip ? -p.x : p.x) + ballX) < 25, `${play.id} ${p.id}`);
    for (const id of RECEIVERS) for (const q of routeFor(play, id, 50, flip, ballX)) assert.ok(Math.abs(q.x + ballX) < WIDTH / 2 - 0.5, `${play.id} ${id} ${q.x + ballX}`);
  }
});

// (Two seconds: later the last digits of the two sums part, on a hash or not.)
test('a rep from one hash mirrors the flipped rep from the other', () => {
  for (const id of ['mesh', 'stretch', 'verts']) {
    const run = flip => {
      const s = new Simulation(11, { mode: 'reps', offense: id, flip });
      s.ballX = flip ? -HASH : HASH; s.reset(false); s.snap();
      for (let i = 0; i < 240 && s.phase !== 'dead'; i++) s.step(STEP);
      return s.snapshot();
    };
    const a = run(false), b = run(true);
    a.players.forEach((p, i) => { near(p.x, -b.players[i].x, 1e-6); near(p.z, b.players[i].z, 1e-6); });
  }
});

test('no huddle: nobody jumps across the field when the ball moves to a hash', () => {
  const s = comeback();
  down(s, -24, 4, 'Tackled', 'tackle');
  const before = new Map(s.snapshot().players.map(p => [p.id, p.x]));
  s.hurry(); near(s.ballX, -HASH);
  for (const p of s.snapshot().players) if (before.has(p.id)) near(p.x, before.get(p.id));
  for (let t = 0; s.lining && t < HURRY.most + 1; t += STEP) s.step(STEP);
  near(s.snapshot().players.find(p => p.id === 'C').x, -HASH);
});

test('a field goal is kicked from the hash at the posts; a try is from the middle', () => {
  for (const x of [-20, 20]) for (let seed = 1; seed < 7; seed++) {
    const s = new Simulation(seed, { mode: 'comeback', scenario: { us: 17, them: 20, clock: 90, timeouts: 3, spot: 85, down: 1, toGo: 10 } });
    down(s, x, 2, 'Out of bounds', 'out');
    assert.ok(s.fieldGoal());
    near(s.ballX, Math.sign(x) * HASH);
    const { good } = s.kick;
    for (let i = 0; i < 2400 && s.phase !== 'dead'; i++) s.step(STEP);
    assert.equal(s.result.kind, good ? 'fieldgoal' : 'nogood');
  }
  const s = comeback({ us: 13, them: 20 });
  s.ballX = HASH; s.reset(); down(s, 20, GOAL - s.spot, 'Touchdown', 'touchdown');
  assert.ok(s.tryKick()); near(s.ballX, 0);
});
