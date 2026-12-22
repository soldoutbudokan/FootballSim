import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
// The people round the game (the crowd's pictures, the bench, the officials),
// the signs and the sky's light. Those that need the vendored renderer are
// skipped on a fresh checkout (`npm run check` downloads it).
const THREE = await import('../dist/vendor/three.module.js').catch(() => null);
const sceneTest = (name, fn) => test(name, { skip: THREE ? false : 'vendored three.js not present (run npm run check)' }, fn);
if (THREE) {
  const noop = new Proxy(function () {}, { get: (t, k) => (k === 'width' ? 10 : k === 'data' ? new Uint8ClampedArray(4) : noop), apply: () => noop, set: () => true });
  const context = new Proxy({}, { get: (t, k) => (k in t ? t[k] : noop), set: (t, k, v) => { t[k] = v; return true; } });
  globalThis.document ??= { createElement: () => ({ width: 0, height: 0, style: {}, getContext: () => context }) };
}
const load = path => (THREE ? import('../dist/js/' + path) : null);
const crowd = await load('env/crowd.js'), signs = await load('env/signs.js'), officials = await load('athletes/officials.js');
const { SEATED, STANDING, person } = await import('../scripts/bake/crowd-people.mjs');
const { ATLAS, SPECIES } = await import('../dist/js/env/treeatlas.js');
const { skyTable, hazePhase } = await import('../dist/js/env/atmos.js');

// Width and height from a PNG's header.
const pngSize = async name => { const b = await readFile(new URL('../dist/art/' + name, import.meta.url)); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
const compiled = material => {
  const lib = THREE.ShaderLib.standard, shader = { uniforms: {}, defines: {}, vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader };
  material.onBeforeCompile(shader, null);
  return shader;
};

// --- the crowd -------------------------------------------------------------------

sceneTest('the crowd\'s pictures hold the people the shader counts on', async () => {
  const a = crowd.CROWD_ATLAS;
  assert.equal(SEATED.length, a.seated);
  assert.equal(STANDING.length, a.standing);
  // Those with a number on the chest come first: they are never mirrored.
  for (const [list, n] of [[SEATED, a.numbered[0]], [STANDING, a.numbered[1]]]) {
    list.forEach((p, i) => assert.equal(!!p.print, i < n, `person ${i} of ${list.length}`));
    assert.equal(new Set(list.slice(0, n).map(p => p.print)).size, n, 'every jersey has its own number');
  }
  assert.ok(3 * a.sit + 2 * a.stand <= a.height, 'the rows of cells fit');
  for (const name of ['crowd-weights.png', 'crowd-form.png']) assert.deepEqual(await pngSize(name), [a.width, a.height]);
});

sceneTest('who wears a hat is the same in the shader as in the pictures', () => {
  const hat = p => [4, 5, 6].includes(person(p).hair[0]);
  const bits = list => list.reduce((sum, p, i) => sum + (hat(p) ? 2 ** i : 0), 0);
  assert.deepEqual([bits(SEATED.slice(0, 24)), bits(SEATED.slice(24)), bits(STANDING)], crowd.CROWD_HATS);
});

sceneTest('no two neighbours in a row share a picture', () => {
  const shader = compiled(crowd.crowdMaterial({ x0: -27, x1: 27, z0: -110, z1: -10 })).fragmentShader;
  const rule = shader.match(/apart = stands \? ([\d.]+) : ([\d.]+), pick = mod\(floor\(cell\.x\) \+ floor\(cell\.y\), apart\) \+ apart \* floor\(g\.y \* ([\d.]+)\)/);
  assert.ok(rule, 'a seat\'s place in the row is part of the choice');
  const [stand, sit, each] = rule.slice(1).map(Number);
  // The groups cover all the pictures, and nothing past them.
  assert.equal(stand * each, crowd.CROWD_ATLAS.standing);
  assert.equal(sit * each, crowd.CROWD_ATLAS.seated);
  // Every group has its share of numbered jerseys.
  assert.equal(crowd.CROWD_ATLAS.numbered[0] % sit, 0);
  assert.equal(crowd.CROWD_ATLAS.numbered[1] % stand, 0);
});

// --- the signs -------------------------------------------------------------------

sceneTest('the ribbon rolls to news at once, holds it, and goes back to its round', () => {
  const ribbon = new signs.Ribbon();
  const run = (seconds, news = null) => { for (let t = 0; t < seconds; t += 1 / 60) ribbon.update(1 / 60, news); };
  assert.equal(ribbon.message, signs.MESSAGE.club);
  run(1, 'touchdown');
  assert.equal(ribbon.message, signs.MESSAGE.touchdown);
  assert.equal(ribbon.show.z, 0, 'the roll is over within a second');
  run(5, 'touchdown');
  assert.equal(ribbon.message, signs.MESSAGE.touchdown);
  run(1);
  assert.notEqual(ribbon.message, signs.MESSAGE.touchdown);
  // Left alone it shows every sponsor.
  const seen = new Set();
  for (let i = 0; i < 130; i++) { run(1); seen.add(ribbon.message); }
  for (const name of ['norvale', 'brytwell', 'kestrin', 'lumenarc', 'emberkiln', 'tallbarrel']) assert.ok(seen.has(signs.MESSAGE[name]), name);
  assert.ok(Object.values(signs.MESSAGE).every(i => i < signs.RIBBON.rows));
});

sceneTest('the video board is painted only when the score line changes', () => {
  const board = new signs.VideoBoard();
  let painted = 0;
  const paint = board.paint.bind(board);
  board.paint = () => { painted++; paint(); };
  const line = { home: 7, away: 3, clock: '4:12', quarter: 2, line: '1ST & 10' };
  board.set(line); board.set({ ...line });
  assert.equal(painted, 1);
  board.set({ ...line, clock: '4:11' });
  assert.equal(painted, 2);
  board.set(null);
  assert.equal(painted, 3);
  const feed = new THREE.Texture();
  board.live(feed);
  assert.equal(board.uniforms.boardLive.value, 1);
  board.live(null);
  assert.equal(board.uniforms.boardLive.value, 0);
});

// --- the officials ----------------------------------------------------------------

const quiet = (more = {}) => ({ phase: 'presnap', spot: 40, players: [], ball: { x: 0, y: 0.2, z: 40 }, ...more });

sceneTest('seven officials start from places clear of the lines, on the field of play', () => {
  assert.equal(officials.OFFICIALS.length, 7);
  for (const spot of [2, 40, 98]) {
    const places = officials.OFFICIALS.map(o => officials.station(o.key, spot));
    places.forEach(([x, z], i) => {
      assert.ok(Math.abs(x) <= 27.5 && z <= 120 && z >= -14, `${officials.OFFICIALS[i].key} at ${x}, ${z}`);
      for (const [x2, z2] of places.slice(i + 1)) assert.ok(Math.hypot(x - x2, z - z2) > 5);
      // Between the tackles only the umpire and the referee, well behind the backs.
      if (Math.abs(x) < 10 && Math.abs(z - spot) < 12) assert.fail(`${officials.OFFICIALS[i].key} stands in the play`);
    });
  }
});

sceneTest('officials keep out of the players\' way and stop when nothing moves', () => {
  const crew = new officials.Crew(officials.OFFICIALS);
  crew.update(quiet(), 1 / 60, true);
  const still = crew.men.map(m => [m.x, m.z]);
  for (let i = 0; i < 120; i++) crew.update(quiet(), 1 / 60);
  crew.men.forEach((m, i) => { assert.ok(Math.hypot(m.x - still[i][0], m.z - still[i][1]) < 0.01); assert.equal(m.speed, 0); });
  // Somebody runs along the sideline straight at the head linesman.
  const runner = { x: -27.5, z: 30, vx: 0, vz: 7 };
  let near = Infinity;
  for (let i = 0; i < 150; i++) {
    runner.z += 7 / 60;
    crew.update(quiet({ phase: 'run', players: [runner], ball: { x: runner.x, y: 1, z: runner.z } }), 1 / 60);
    for (const m of crew.men) { near = Math.min(near, Math.hypot(m.x - runner.x, m.z - runner.z)); assert.ok(m.speed < 9); }
  }
  assert.ok(near > 0.7, `nobody runs through an official (${near.toFixed(2)} yd)`);
});

sceneTest('the right officials give the right signal', () => {
  const crew = new officials.Crew(officials.OFFICIALS);
  crew.update(quiet(), 1 / 60, true);
  const after = (kind, more = {}, deadTime = 1) => {
    const state = quiet({ phase: 'dead', deadTime, result: { kind, ...more.result }, ball: { x: 5, y: 0.2, z: 46, ...more.ball } });
    crew.update(state, 1 / 60);
    return Object.fromEntries(crew.men.filter(m => m.signal && m.signal.w > 0.2).map(m => [m.key, m.signal.kind]));
  };
  assert.deepEqual(after('tackle'), { L: 'stop' }, 'the man on the ball\'s side stops the clock');
  assert.deepEqual(after('tackle', { ball: { x: -5 } }), { H: 'stop' });
  assert.equal(after('tackle', { result: { firstDown: true } }, 2).R, 'first');
  assert.ok(Object.values(after('incomplete')).every(kind => kind === 'incomplete'));
  const score = after('touchdown', { ball: { x: 5, z: 60 } });
  assert.ok(Object.keys(score).length >= 2 && Object.values(score).every(kind => kind === 'score'));
  assert.deepEqual(after('tackle', {}, 9), {}, 'hands come down again');
});

// --- the trees and the sky ----------------------------------------------------------

test('every kind of tree has its own place in the baked pictures', async () => {
  const cells = Object.entries(SPECIES);
  cells.forEach(([name, c], i) => {
    assert.ok(c.x >= 0 && c.y >= 0 && c.x + c.w <= ATLAS.width && c.y + c.h <= ATLAS.height, `${name} lies inside`);
    assert.ok(c.height <= c.yards, `${name} fits its cell`);
    for (const [other, d] of cells.slice(i + 1)) assert.ok(c.x + c.w <= d.x || d.x + d.w <= c.x || c.y + c.h <= d.y || d.y + d.h <= c.y, `${name} and ${other} do not overlap`);
  });
  for (const name of ['trees-sun.png', 'trees-form.png']) assert.deepEqual(await pngSize(name), [ATLAS.width, ATLAS.height]);
});

test('the sky is blue overhead by day and red low down at sunset', () => {
  const at = (table, i, j) => [0, 1, 2].map(c => table.air[(j * table.width + i) * 3 + c]);
  const day = skyTable(50), late = skyTable(3);
  const top = at(day, 0, day.height - 1);
  assert.ok(top[2] > 1.6 * top[0], `overhead ${top.map(v => v.toFixed(3))}`);
  const warmth = t => t.sun[0] / t.sun[2];
  assert.ok(warmth(late) > 2.5 * warmth(day), 'the low sun is far redder');
  for (const table of [day, late]) for (const list of [table.air, table.haze]) assert.ok(list.every(v => Number.isFinite(v) && v >= 0));
  // Paler toward the horizon than overhead.
  const low = at(day, 16, 6);
  assert.ok(low[2] / low[0] < top[2] / top[0]);
});

test('haze throws light forward, and all of it goes somewhere', () => {
  assert.ok(hazePhase(1) > 20 * hazePhase(0));
  let sum = 0;
  const n = 20000;
  for (let i = 0; i < n; i++) sum += hazePhase(-1 + 2 * (i + 0.5) / n) * 2 * Math.PI * 2 / n;
  assert.ok(Math.abs(sum - 1) < 0.01, `the phase function integrates to ${sum.toFixed(4)}`);
});
