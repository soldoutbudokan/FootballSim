import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation, STEP } from '../dist/js/sim.js';
import { PLAYS } from '../dist/js/plays.js';
import { profilePlay } from '../dist/js/sim/offense.js';
import { callSheet, endZoneShare, playTraits, readPlan, scores } from '../dist/js/sim/callsheet.js';

// The coordinator's sheet in a two-minute drill (sim/callsheet.js).
const at = (down, toGo, spot, clock, timeouts, fg = false) =>
  ({ down, toGo, spot, mode: 'comeback', hurry: { clock, timeouts, need: Math.max(0, (fg ? 75 : 110) - spot), fg } });
const play = id => PLAYS.find(p => p.id === id);
const cls = id => profilePlay(play(id)).cls;
// Many sheets for one situation, one per seed.
const sheets = (situation, n = 60) => Array.from({ length: n }, (_, seed) => callSheet(situation, { seed }).plays.map(play));
const mean = (list, f) => list.reduce((a, p) => a + f(p), 0) / list.length;

test('each situation asks for its own thing', () => {
  const plan = (...a) => readPlan(at(...a)).id;
  assert.equal(plan(1, 10, 35, 110, 3), 'open');
  assert.equal(plan(1, 10, 60, 50, 2), 'middle');
  assert.equal(plan(1, 10, 70, 50, 0), 'sideline');
  assert.equal(plan(2, 10, 40, 35, 0), 'chunk');
  assert.equal(plan(3, 7, 60, 50, 1), 'third');
  assert.equal(plan(4, 7, 60, 50, 1), 'fourth');
  assert.equal(plan(1, 10, 95, 30, 1), 'endzone');
  assert.equal(plan(1, 10, 95, 30, 0), 'boundary');
  assert.equal(plan(1, 3, 107, 30, 1), 'goal');
  assert.equal(plan(2, 10, 60, 5, 0), 'hail');
  assert.equal(plan(2, 10, 40, 5, 0), 'far', 'nobody throws it 70 yards');
  assert.equal(plan(2, 10, 95, 5, 0), 'score');
  assert.equal(plan(1, 10, 65, 40, 1, true), 'range');
  assert.equal(plan(1, 10, 80, 20, 1, true), 'protect');
  assert.equal(plan(1, 10, 66, 7, 0, true), 'setup');
  assert.equal(readPlan({ down: 1, toGo: 10, spot: 35, mode: 'drive' }).id, null);
});

test('a sheet is a real choice: six different plays of several kinds', () => {
  for (const s of [at(1, 10, 35, 110, 3), at(2, 6, 55, 50, 1), at(1, 10, 70, 50, 0), at(3, 4, 60, 40, 2), at(1, 10, 95, 40, 2)]) {
    for (const list of sheets(s, 20)) {
      assert.equal(new Set(list).size, 6);
      assert.ok(new Set(list.map(p => p.formationId)).size >= 3, 'three formations or more');
      const kinds = {};
      for (const p of list) kinds[cls(p.id)] = (kinds[cls(p.id)] || 0) + 1;
      assert.ok(Math.max(...Object.values(kinds)) <= 3, 'no more than three of a kind');
    }
  }
});

test('over a drive the sheet moves on: most of the book comes up, and no play again and again', () => {
  const seen = {};
  let n = 0;
  for (let seed = 1; seed <= 25; seed++) {
    let called = [], shown = [];
    [at(1, 10, 35, 115, 2), at(2, 5, 40, 100, 2), at(1, 10, 48, 84, 2), at(2, 10, 48, 78, 2), at(3, 10, 48, 73, 1), at(1, 10, 62, 60, 1), at(2, 4, 68, 45, 1), at(1, 10, 80, 38, 0), at(2, 10, 80, 33, 0), at(1, 10, 95, 20, 0)].forEach((s, i) => {
      const { plays } = callSheet(s, { called, shown, seed: seed * 100 + i });
      assert.ok(!called.slice(0, 2).includes(plays[0]), 'not a play just run at the top');
      if (shown[0]) assert.ok(plays.filter(id => shown[0].includes(id)).length <= 3, 'at least half the sheet is new');
      plays.forEach(id => { seen[id] = (seen[id] || 0) + 1; }); n++;
      called = [plays[0], ...called]; shown = [plays, ...shown];
    });
  }
  assert.ok(Object.keys(seen).length > PLAYS.length * 0.8, 'plays that came up: ' + Object.keys(seen).length);
  assert.ok(Math.max(...Object.values(seen)) / n < 0.25, 'the most common play is on fewer than a quarter of the sheets');
});

test('without timeouts the ball goes to the sideline, with them the middle opens', () => {
  const side = p => playTraits(p).sideline, middle = p => playTraits(p).middle;
  const none = sheets(at(1, 10, 70, 45, 0)).flat(), some = sheets(at(1, 10, 70, 45, 2)).flat();
  assert.ok(mean(none, side) > mean(some, side) + 0.15, `sideline ${mean(none, side).toFixed(2)} vs ${mean(some, side).toFixed(2)}`);
  assert.ok(mean(some, middle) > mean(none, middle) + 0.05, `middle ${mean(some, middle).toFixed(2)} vs ${mean(none, middle).toFixed(2)}`);
  assert.ok(playTraits(play('comebacks')).sideline > 0.8 && playTraits(play('deepouts')).sideline > 0.8);
  assert.ok(playTraits(play('verts')).middle > 0.8 && playTraits(play('hoss')).sideline < 0.3, 'a hitch is not an out');
});

test('runs, screens and draws come with time on the clock, not at the end of it', () => {
  const inside = p => ['run', 'screen'].includes(cls(p.id));
  assert.ok(mean(sheets(at(1, 10, 35, 110, 3)).flat(), p => +inside(p)) > 0.2);
  assert.equal(sheets(at(1, 10, 60, 15, 0)).flat().filter(inside).length, 0);
  assert.equal(sheets(at(1, 10, 95, 12, 1)).flat().filter(inside).length, 0);
  assert.ok(sheets(at(3, 1, 55, 70, 1)).filter(l => l.some(p => p.type === 'run')).length > 40, 'a run on 3rd and 1');
});

test('close in, the ball goes into the end zone; from far out the last play is the Hail Mary', () => {
  const end = mean(sheets(at(2, 8, 95, 5, 0)).flat(), p => endZoneShare(p, 15));
  assert.ok(end > 0.5, 'targets in the end zone: ' + end.toFixed(2));
  // On a play that has to score, the first read is in the end zone.
  for (const s of [at(2, 4, 103, 4, 0), at(2, 8, 103, 12, 0), at(2, 8, 95, 5, 0)]) {
    const lists = sheets(s), short = lists.flat().filter(p => scores(p, 110 - s.spot) < 1).length / lists.flat().length;
    assert.ok(lists.filter(l => scores(l[0], 110 - s.spot) < 1).length <= 3, 'the call itself gets there');
    assert.ok(short < 0.2, 'thrown short: ' + short.toFixed(2));
  }
  for (const list of sheets(at(1, 10, 60, 5, 0), 30)) assert.equal(list[0].id, 'hail');
  for (const s of [at(1, 10, 60, 30, 0), at(1, 10, 95, 5, 0), { down: 1, toGo: 10, spot: 35, mode: 'drive' }]) {
    assert.ok(sheets(s, 30).flat().every(p => p.id !== 'hail'));
  }
});

test('the simulation keeps its sheet from the whistle to the snap, whatever the clock does', () => {
  const s = new Simulation(9, { mode: 'comeback', offense: 'random', scenario: { us: 20, them: 24, clock: 62, timeouts: 1, spot: 45 } });
  const first = s.callSheet();
  assert.equal(s.play.id, first.plays[0], 'the top of the sheet is on');
  assert.ok(s.snap());
  s.step(STEP, {}); s.finish('Tackled', 5, 'tackle');
  const dead = s.callSheet();
  assert.notDeepEqual(dead.plays, first.plays);
  s.next();
  for (let t = 0; t < 4; t += STEP) s.step(STEP, { x: 0, z: 0, sprint: false });
  assert.ok(s.game.clock < 62);
  assert.equal(s.callSheet(), dead);
  assert.equal(s.play.id, dead.plays[0]);
  // The coordinator's button goes down the sheet.
  assert.equal(s.setPlay('random'), true); assert.equal(s.play.id, dead.plays[1]);
});

// The calls that needed something new from the engine.
const rep = (offense, options = {}) => new Simulation(7, { offense, coverage: 'cover3', difficulty: 'pro', mode: 'reps', spot: 40, ...options });
const run = (s, until) => { while (s.phase !== 'dead' && s.time < until) s.step(STEP, { x: 0, z: 0, sprint: false }); };

test('a screen: the linemen let go and get out in front, none of them downfield before the throw', () => {
  for (const flip of [false, true]) for (const id of ['slip', 'tunnel', 'bubble']) {
    const s = rep(id, { flip }), { to, men, x } = s.play.screen, way = flip ? -1 : 1;
    s.snap();
    while (s.phase === 'live' && s.time < 1.7) {
      s.step(STEP, { x: 0, z: 0, sprint: false });
      for (const m of men) assert.ok(s.byId[m].z < s.spot + 1, `${id}: ${m} downfield at ${s.time.toFixed(2)}`);
    }
    for (const m of men.slice(0, 1)) assert.equal(s.byId[m].screening, true, id + ': ' + m);
    if (id !== 'bubble') assert.ok(men.some(m => Math.abs(s.byId[m].x - x * way) < 6), id + ': a lineman is out in front');
    assert.ok(s.byId[to].z < s.spot + 1, id + ': he waits behind the line');
    assert.equal(s.requestThrow(to, 'touch'), true);
    run(s, 6);
    assert.ok(['tackle', 'out', 'touchdown', 'incomplete', 'interception', 'fumble'].includes(s.result.kind), id);
  }
});

test('a draw looks like a pass until the late handoff', () => {
  const s = rep('draw'), zone = rep('zone');
  for (const g of [s, zone]) { g.snap(); while (!g.handoff && g.time < 2) g.step(STEP, { x: 0, z: 0, sprint: false }); }
  assert.ok(s.handoff && s.time > zone.time + 0.2, `${s.time.toFixed(2)} vs ${zone.time.toFixed(2)}`);
  assert.ok(s.line.every(o => o.z < s.spot + 0.6), 'nobody has fired out yet');
});

test('a sneak: the quarterback keeps it at once and gets a yard most of the time', () => {
  let made = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const s = new Simulation(seed, { offense: 'sneak', coverage: 'random', difficulty: 'pro', mode: 'reps', spot: 40 });
    s.snap();
    while (s.phase !== 'dead') { s.step(STEP, { x: 0, z: 1, sprint: true }); if (s.time > 0.3) assert.equal(s.carrier === 'QB' || s.phase !== 'run', true); }
    assert.notEqual(s.result.kind, 'sack');
    if (s.result.yards >= 1) made++;
  }
  assert.ok(made >= 28 && made < 40, 'made it: ' + made + ' of 40');
});

test('a sprint-out rolls to its side at the snap, untouched, and flips with the play', () => {
  for (const id of ['sprintsmash', 'sprintopt']) for (const flip of [false, true]) {
    const s = rep(id, { flip });
    s.snap(); run(s, 1.9);
    assert.ok(s.byId.QB.x * (flip ? -1 : 1) > 5, id + ' ' + s.byId.QB.x.toFixed(1));
  }
});
