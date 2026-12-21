import test from 'node:test';
import assert from 'node:assert/strict';

// The athletes' look and its cost, without WebGL: shadow casters, levels of
// detail, wear. The jersey and marker textures draw on a canvas, so a
// do-nothing 2D context stands in for one.
const THREE = await import('../dist/vendor/three.module.js').catch(() => null);
const gfxTest = (name, fn) => test(name, { skip: THREE ? false : 'run npm run check to vendor three.js' }, fn);
const noop = new Proxy(function () {}, { get: (t, k) => (k === 'width' ? 10 : k === 'data' ? new Uint8ClampedArray(4) : noop), apply: () => noop, set: () => true });
const context = new Proxy({}, { get: (t, k) => (k in t ? t[k] : noop), set: (t, k, v) => { t[k] = v; return true; } });
globalThis.document ??= { createElement: () => ({ width: 0, height: 0, style: {}, getContext: () => context }) };
const { Simulation } = await import('../dist/js/sim.js');
const { Athletes } = THREE ? await import('../dist/js/athletes.js') : {};
const rig = THREE ? await import('../dist/js/athletes/rig.js') : {};
const { fullSquad } = await import('../dist/js/sim/defense.js');

function squadOnField(options = {}) {
  const sim = new Simulation(7, { offense: 'mesh', coverage: 'cover3', personnel: 'nickel', ...options });
  const players = fullSquad(sim.players);
  const camera = new THREE.PerspectiveCamera(46, 1.6, 0.1, 500);
  camera.position.set(0, 12, -sim.spot + 14);
  const athletes = new Athletes(new THREE.Scene(), players, { camera });
  return { sim, players, camera, athletes };
}

// The meshes a shadow pass draws (three's WebGLShadowMap: visible meshes
// that cast, one draw per geometry group of an array material), and which
// athletes each group covers.
function shadowDraws(athletes, players) {
  const draws = new Map(players.map(p => [p.id, []]));
  athletes.group.traverse(o => {
    if (!o.isMesh || !o.castShadow || !o.visible) return;
    const g = o.geometry, ranges = g.userData.ranges;
    const groups = Array.isArray(o.material) ? g.groups : [{ start: 0, count: g.index.count }];
    for (const q of groups) players.forEach((p, i) => {
      const r = ranges?.[i];
      if (r && r.base[1] && r.base[0] >= q.start && r.base[0] + r.base[1] <= q.start + q.count) draws.get(p.id).push(o);
    });
  });
  return draws;
}

gfxTest('every athlete on the field casts his shadow once, from the reduced level; close-ups cast none', () => {
  const { sim, players, camera, athletes } = squadOnField();
  athletes.setQuality({ id: 'high', shadow: 2048, hero: 9 });
  const squad = athletes.squad;
  // Close enough to the line for close-up bodies.
  camera.position.set(0, 2.5, -sim.spot);
  for (let frame = 0; frame < 60; frame++) athletes.update(sim.snapshot(), 1 / 60);
  assert.ok([...squad.levels].includes(rig.HERO), 'some close-up bodies are drawn');
  const onField = new Set(sim.players.map(p => p.id));
  const draws = shadowDraws(athletes, players);
  for (const p of players) {
    const list = draws.get(p.id);
    if (!onField.has(p.id)) { assert.equal(list.length, 0, `${p.id} is off the field and casts nothing`); continue; }
    // Body and helmet, each once, from the casters.
    assert.equal(list.length, 2, `${p.id} casts body and helmet once (${list.map(m => m.name)})`);
    assert.ok(list.every(m => squad.casters.includes(m)), `${p.id} casts from the reduced casters`);
  }
  for (const mesh of [...Object.values(squad.meshes), ...squad.hero.values()]) assert.equal(mesh.castShadow, false, `${mesh.name} casts nothing itself`);
  // The casters share the reduced meshes' buffers and draw nothing in the main pass.
  squad.casters.forEach((caster, k) => {
    const low = squad.meshes[k ? 'helmetLow' : 'bodyLow'].geometry, g = caster.geometry;
    assert.equal(g.index, low.index);
    for (const name in low.attributes) assert.equal(g.attributes[name], low.attributes[name], `${caster.name} shares ${name}`);
    caster.onBeforeRender();
    assert.equal(g.drawRange.start, Infinity, 'nothing is drawn while the main pass renders it');
    caster.onAfterRender();
    assert.equal(g.drawRange.start, 0);
  });
  // A tier without shadow maps leaves the casters out.
  athletes.setQuality({ id: 'performance', shadow: 0, hero: 0 });
  assert.ok(squad.casters.every(c => !c.visible));
  athletes.dispose();
});
