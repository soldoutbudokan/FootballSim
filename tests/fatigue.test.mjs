import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation, STEP } from '../dist/js/sim.js';
import { CLOCK } from '../dist/js/sim/comeback.js';
import { FATIGUE } from '../dist/js/sim/fatigue.js';
import { speedCap } from '../dist/js/sim/common.js';

// Fatigue from play to play (sim/fatigue.js). Plays are ended by hand.
function advance(s, seconds, input = {}) { for (let i = 0; i < Math.round(seconds / STEP); i++) s.step(STEP, input); }
function comeback(scenario = {}) {
  return new Simulation(3, { mode: 'comeback', difficulty: 'pro', offense: 'mesh', scenario: { deficit: 7, clock: 100, timeouts: 2, spot: 40, down: 1, toGo: 10, ...scenario } });
}
// Everybody has `stamina` left at the whistle of a short play.
function tired(s, stamina = 0.3, yards = 4, kind = 'tackle') {
  assert.equal(s.snap(), true);
  advance(s, 0.5);
  s.finish('Over', yards, kind);
  for (const p of s.players) p.stamina = stamina;
}
const after = (stamina, seconds) => 1 - (1 - stamina) * 0.5 ** (seconds / FATIGUE.half);
const all = (s, want, eps = 0.01) => s.players.every(p => Math.abs(p.stamina - want) < eps);
const lineUp = s => { for (let t = 0; s.lining && t < 40; t += STEP) s.step(STEP); };

test('a play that is run tires the men who sprint, and they start the next one tired', () => {
  const s = comeback();
  s.snap(); advance(s, 2);
  const x = s.byId.X;
  assert.ok(x.stamina < 0.9, 'a receiver on his route: ' + x.stamina);
  s.finish('Tackled', 4, 'tackle');
  const left = x.stamina;
  s.next(); lineUp(s);
  assert.ok(s.byId.X !== x && s.byId.X.stamina > left && s.byId.X.stamina < 1, 'partly recovered: ' + s.byId.X.stamina);
  assert.equal(s.byId.QB.stamina, 1, 'the passer has not run');
});

test('a huddle gives back more than a no-huddle lineup', () => {
  const hurry = comeback(), huddle = comeback();
  tired(hurry); hurry.next(); lineUp(hurry);
  assert.ok(all(hurry, after(0.3, hurry.game.sinceWhistle)), 'the seconds that really passed');
  tired(huddle);
  const men = new Set(huddle.players.map(p => p.man ?? p.id));
  huddle.huddle();
  // Whoever comes on out of the huddle is fresh.
  for (const p of huddle.players) assert.ok(Math.abs(p.stamina - (men.has(p.man ?? p.id) ? after(0.3, CLOCK.huddle) : 1)) < 0.01, `${p.man ?? p.id} ${p.stamina}`);
  assert.ok(huddle.byId.X.stamina > hurry.byId.X.stamina + 0.1);
  // At the line with the clock running they go on resting, and a new call keeps it.
  const was = hurry.byId.X.stamina;
  advance(hurry, 3);
  const now = hurry.byId.X.stamina;
  assert.ok(now > was);
  assert.equal(hurry.setPlay('slants'), true);
  assert.equal(hurry.byId.X.stamina, now);
});

test('a timeout gives everybody his wind back, with the ball dead or at the line', () => {
  const dead = comeback();
  tired(dead); assert.equal(dead.timeout(), true); dead.next();
  assert.ok(all(dead, 1, 1e-9));
  const line = comeback();
  tired(line); line.next(); lineUp(line);
  assert.ok(line.byId.X.stamina < 0.9);
  assert.equal(line.timeout(), true);
  assert.ok(all(line, 1, 1e-9));
  line.setPlay('slants');
  assert.ok(all(line, 1, 1e-9));
});

test('so does the two-minute warning, between plays or at the whistle', () => {
  const between = comeback({ clock: 125 });
  tired(between); advance(between, 6);
  assert.equal(between.game.stopped, 'warning');
  between.next();
  assert.ok(all(between, 1, 1e-9));
  // The play runs through 2:00: the warning comes with the whistle.
  const during = comeback({ clock: 120.3 });
  during.snap(); advance(during, 2);
  assert.ok(during.byId.X.stamina < 1);
  during.finish('Tackled', 4, 'tackle');
  assert.equal(during.game.stopped, 'warning');
  during.next();
  assert.ok(all(during, 1, 1e-9));
});

test('an incompletion, a runner out of bounds and a spike are only a huddle', () => {
  for (const kind of ['incomplete', 'out']) {
    const s = comeback();
    tired(s, 0.3, 0, kind);
    assert.equal(s.game.running, false);
    s.next();
    assert.ok(all(s, after(0.3, CLOCK.huddle)), kind + ' ' + s.byId.X.stamina);
  }
});

test('during a play nobody recovers past what he had at the snap', () => {
  const s = comeback();
  tired(s, 0.3); s.huddle();
  const had = s.byId.QB.stamina;
  s.snap(); s.byId.QB.stamina = had - 0.1; advance(s, 1.5);
  assert.ok(Math.abs(s.byId.QB.stamina - had) < 1e-9);
});

test('a tired man is slower, and one off the field rests and comes back as he is', () => {
  const s = comeback(), cap = speedCap(s.byId.X);
  s.condition.set('bench', 0.2);
  tired(s, 0); s.next(); lineUp(s);
  assert.ok(speedCap(s.byId.X) < cap);
  assert.ok(Math.abs(s.condition.get('bench') - after(0.2, s.game.sinceWhistle)) < 0.01);
});

test('a substitute comes on with his own legs, not those of the man he replaces', () => {
  const s = comeback();
  tired(s, 0.2);
  s.byId.Y.man = 'SUB'; s.byId.Y.stamina = 0.9;
  s.keepCondition();
  assert.equal(s.conditionOf({ id: 'Y', man: 'SUB' }), 0.9);
  assert.equal(s.conditionOf({ id: 'Y', man: 'OTHER' }), 1);
  assert.equal(s.conditionOf(s.byId.X), 0.2);
});

test('Move the chains: a huddle between downs, a new drive fresh, a rep done over as it began', () => {
  const s = new Simulation(3, { mode: 'drive', offense: 'mesh' });
  tired(s); s.next();
  const start = s.byId.X.stamina;
  assert.ok(all(s, after(0.3, CLOCK.huddle)));
  s.snap(); advance(s, 1.5); s.reset();
  assert.ok(all(s, start, 1e-9));
  tired(s, 0.3, 0, 'interception'); s.next();
  assert.ok(all(s, 1, 1e-9));
});

test('practice reps and a new situation start fresh', () => {
  const s = new Simulation(3, { mode: 'reps', offense: 'mesh' });
  tired(s); s.next();
  assert.ok(all(s, 1, 1e-9));
  const g = comeback();
  tired(g); g.configure({ mode: 'comeback' });
  assert.ok(all(g, 1, 1e-9));
});
