import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../dist/js/sim.js';
import { PLAYS, HASH } from '../dist/js/plays.js';

// What carries from one play to the next, all together: the spot, the men on
// the field and what each of them has left.
const inFormation = id => PLAYS.find(p => (p.formationId || 'doubles') === id).id;

test('a substitute comes on fresh, and the man he relieved comes back as he rested', () => {
  const s = new Simulation(3, { mode: 'drive', offense: inFormation('doubles') });
  s.snap();
  for (const p of s.players) p.stamina = 0.2;
  const c = s.byId.QB; c.x = 20; c.z = s.spot + 2; s.holdBall(c);
  s.finish('Tackled', 2, 'tackle');
  s.config.offense = inFormation('tight');
  s.next();
  assert.equal(s.byId.Y.man, 'TE2'); assert.equal(s.byId.Y.stamina, 1, 'the second tight end is fresh');
  const tired = s.byId.X.stamina;
  assert.ok(tired > 0.2 && tired < 1, 'who stayed on is still tired: ' + tired);
  assert.equal(s.ballX, HASH);
  assert.ok(Math.abs(s.snapshot().players.find(p => p.id === 'C').x - HASH) < 1e-9);
  // Back to the first formation: the slot receiver rested as long as the others.
  s.selectPlay(inFormation('doubles'));
  assert.equal(s.byId.Y.man, 'Y');
  assert.ok(Math.abs(s.byId.Y.stamina - tired) < 1e-9);
  assert.equal(s.ballX, HASH, 'the ball stays on its hash');
});
