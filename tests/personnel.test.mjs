import test from 'node:test';
import assert from 'node:assert/strict';
import { BENCH, FORMATION, FORMATIONS, PLAYS, RECEIVERS, personnelOf } from '../dist/js/plays.js';
import { Simulation, STEP } from '../dist/js/sim.js';

const men = s => RECEIVERS.map(id => s.byId[id].man);
const practice = (offense, options = {}) => new Simulation(3, { offense, coverage: 'cover3', difficulty: 'pro', mode: 'reps', ...options });
// A last drive with the clock running after a tackle in the field of play.
function drive(play) {
  const s = new Simulation(5, { mode: 'comeback', offense: 'random', difficulty: 'allpro', scenario: { clock: 100, timeouts: 2, spot: 40, down: 1, toGo: 10, us: 17, them: 21 } });
  assert.ok(s.setPlay(play));
  assert.equal(s.play.id, play);
  return s;
}
function tackled(s) {
  assert.ok(s.snap());
  s.finish('Tackled', 3, 'tackle');
  assert.equal(s.game.running, true);
}

test('every formation brings on the personnel it is named for', () => {
  const numbers = [...FORMATION, ...BENCH].map(p => p.number);
  assert.equal(new Set(numbers).size, numbers.length, 'distinct numbers');
  for (const f of Object.values(FORMATIONS)) assert.equal(personnelOf(f.players), f.personnel, f.id);
  assert.deepEqual([...new Set(Object.values(FORMATIONS).map(f => f.personnel))].sort(), ['10', '11', '12', '20', '21']);
  for (const play of PLAYS) {
    const s = practice(play.id);
    assert.equal(personnelOf(s.offense), play.personnel, play.id);
    assert.deepEqual(s.offense.map(p => p.id), FORMATION.map(p => p.id), 'the positions keep their ids');
    assert.equal(new Set(s.offense.map(p => p.man)).size, 11);
  }
});

test('out of a huddle the men change with the call, and an audible keeps them on', () => {
  const s = practice('mesh');
  assert.deepEqual(men(s), RECEIVERS);
  s.selectPlay('iso');
  assert.equal(s.byId.A.man, 'FB');
  assert.ok(s.byId.A.mass > s.byId.R.mass, 'a fullback is heavier than the back');
  assert.ok(s.audible('shallow'));
  assert.deepEqual(men(s), ['X', 'Y', 'FB', 'B', 'R'], 'nobody comes on for an audible');
  assert.equal(s.byId.Y.start.x, -5.5, 'but they line up in its formation');
  s.snap(); s.finish('Incomplete', 0, 'incomplete'); s.next();
  s.selectPlay('shallow');
  assert.equal(s.byId.Y.man, 'TE2');
  assert.equal(s.snapshot().players.find(p => p.id === 'Y').man, 'TE2');
});

test('in the hurry-up the men on the field stay on it', () => {
  const s = drive('mesh');
  tackled(s);
  s.setPlay('shallow');
  assert.ok(s.hurry());
  assert.equal(s.play.id, 'shallow');
  assert.deepEqual(men(s), RECEIVERS, 'no second tight end');
  s.setPlay('iso');
  assert.deepEqual(men(s), RECEIVERS, 'nor a fullback for a new call at the line');
  // A timeout stops the clock: now they can come on.
  assert.ok(s.timeout());
  assert.deepEqual(men(s), ['X', 'Y', 'FB', 'B', 'R']);
  assert.equal(s.lining, null);
  assert.equal(s.ready, true);
});

test('a huddle brings the formation its own men with the clock running', () => {
  const s = drive('mesh');
  tackled(s);
  s.setPlay('shallow');
  assert.ok(s.huddle());
  assert.equal(s.byId.Y.man, 'TE2');
});

test('whoever is caught on the field can run any play', () => {
  for (const on of ['shallow', 'iso', 'trap', 'ystick']) for (const play of PLAYS) {
    const s = practice(on);
    s.audible(play.id); s.snap();
    for (let i = 0; i < 2 / STEP && s.phase !== 'dead'; i++) s.step(STEP, i === 60 && play.type !== 'run' ? { throw: 'A' } : {});
    assert.ok(s.players.every(p => Number.isFinite(p.x) && Number.isFinite(p.z)), `${on}: ${play.id}`);
  }
});
