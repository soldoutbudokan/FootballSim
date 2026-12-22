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

// Runs one rep of the simulation through the athletes as live play, keeping
// every frame's snapshot (what a replay would show again).
function playRep(sim, athletes, frames = []) {
  for (let f = 0; f < 240; f++) athletes.update(sim.snapshot(), 1 / 60);
  sim.snap();
  for (let f = 0; f < 60 * 14; f++) {
    sim.step(1 / 60);
    const state = sim.snapshot();
    frames.push(state);
    athletes.update(state, 1 / 60);
    if (sim.phase === 'dead' && sim.deadTime > 2.5) break;
  }
  return frames;
}

gfxTest('stains build up in live play only: a replay and the title screen never change them, a new session starts clean', async () => {
  const { WEAR, WEAR_CAP } = await import('../dist/js/athletes/wear.js');
  const { sim, players, athletes } = squadOnField({ offense: 'zone' });
  const rows = () => players.map((p, i) => Array.from(athletes.wear.row(i)));
  const clean = rows();
  const frames = playRep(sim, athletes);
  const after = rows(), at = id => after[athletes.index.get(id)];
  // Linemen had a hand down in their stance; the man brought down took the
  // turf; the quarterback stays clean.
  for (const id of ['LT', 'C', 'RT']) assert.ok(at(id)[WEAR.gloves] > 0.02, `${id}'s gloves pick up the turf`);
  const tackle = frames.at(-1).tackle;
  assert.ok(tackle, 'the run ends in a tackle');
  const carrier = at(tackle.carrier);
  assert.ok(carrier[WEAR.front] + carrier[WEAR.back] + carrier[WEAR.seat] + carrier[WEAR.hipL] + carrier[WEAR.hipR] > 0.05, 'the tackled man is stained');
  assert.deepEqual(at(athletes.qbId).slice(0, 12), clean[athletes.index.get(athletes.qbId)].slice(0, 12), 'the quarterback stays clean');
  for (const row of after) for (let k = 0; k < 12; k++) assert.ok(row[k] <= WEAR_CAP + 1e-6, 'no region past the cap');
  // The replay of that rep, forwards and backwards at any speed: nothing changes.
  for (const order of [frames, [...frames].reverse(), frames.filter((s, i) => i % 3 === 0)]) {
    for (const state of order) athletes.update(state, 1 / 120, { replay: true });
    assert.deepEqual(rows(), after, 'a replay leaves the stains as they are');
  }
  // The title screen plays on without adding any; leaving it starts a new session.
  for (const state of frames) athletes.update(state, 1 / 60, { menu: true });
  assert.deepEqual(rows(), after, 'the title screen leaves them as they are');
  athletes.update(sim.snapshot(), 1 / 60);
  for (const row of rows()) for (const k of [WEAR.kneeL, WEAR.thighL, WEAR.seat, WEAR.gloves, WEAR.front, WEAR.elbowR, WEAR.sweat]) assert.ok(row[k] < 0.01, 'a new session starts with clean uniforms');
  athletes.dispose();
});

// The geometry groups (mesh name and material index) that draw athlete i.
function drawnBy(athletes, i) {
  const out = [];
  for (const mesh of [athletes.squad.meshes.body, athletes.squad.meshes.bodyLow]) {
    const r = mesh.geometry.userData.ranges[i].base;
    for (const q of mesh.geometry.groups) if (q.count && r[0] >= q.start && r[0] + r[1] <= q.start + q.count) out.push(mesh.userData.level + ':' + q.materialIndex);
  }
  return out.sort().join(' ');
}

gfxTest('the level of detail goes by size on screen and cross-fades instead of popping', () => {
  const { sim, players, camera, athletes } = squadOnField();
  athletes.setQuality({ id: 'high', shadow: 2048, hero: 0 });
  const snapshot = sim.snapshot(), qb = snapshot.players.find(p => p.id === 'QB'), i = athletes.index.get('QB');
  // Each level's mesh carries its cross-fade variant, compiled as a program of its own.
  for (const mesh of Object.values(athletes.squad.meshes)) {
    assert.equal(mesh.material.length, 2);
    assert.notEqual(mesh.material[0].customProgramCacheKey(), mesh.material[1].customProgramCacheKey());
  }
  const at = (distance, fov = 46) => {
    camera.fov = fov;
    camera.position.set(qb.x, 1.1, -qb.z - distance);
    athletes.update(snapshot, 1 / 60, { height: 720 });
  };
  // A player about 14 yd away through the game camera's lens is about 130 px tall at 720 px.
  for (let f = 0; f < 10; f++) at(11);
  assert.equal(drawnBy(athletes, i), '0:0', 'full detail when large on screen');
  // Backing away a little each frame: he crosses the line and fades.
  const seen = new Set();
  for (let d = 11; d < 17; d += 0.1) { at(d); seen.add(drawnBy(athletes, i)); }
  for (let f = 0; f < 30; f++) { at(24); seen.add(drawnBy(athletes, i)); }
  assert.ok(seen.has('0:1 1:1'), 'drawn by both levels while he fades');
  assert.equal(drawnBy(athletes, i), '1:0', 'then by the reduced level alone');
  // The broadcast camera's long lens keeps a far player detailed.
  for (let f = 0; f < 10; f++) at(45, 12);
  assert.equal(drawnBy(athletes, i), '0:0', 'a long lens keeps him detailed');
  // A cut to a far shot switches at once.
  at(60, 46);
  assert.equal(drawnBy(athletes, i), '1:0', 'no fade across a cut');
  // The other tiers switch by the same measure at their own sizes.
  for (const [id, level] of [['balanced', '0:0'], ['ultra', '1:0']]) {
    athletes.setQuality({ id, shadow: 1024, hero: 0 });
    for (let f = 0; f < 30; f++) at(8);
    for (let f = 0; f < 30; f++) at(13);
    assert.equal(drawnBy(athletes, i), level, id);
  }
  athletes.dispose();
});

gfxTest('close-ups are baked in idle time, the men at the snap first; the jersey atlas is sized by tier', () => {
  const idle = [];
  globalThis.requestIdleCallback = callback => idle.push(callback);
  try {
    const { sim, camera, athletes } = squadOnField();
    const squad = athletes.squad, atlas = athletes.materials.atlas, offsets = new Map(atlas.offsets);
    assert.equal(atlas.px, 1, 'without a tier: the 2048 px atlas');
    athletes.setQuality({ id: 'high', shadow: 2048, hero: 9 });
    assert.equal(atlas.px, 2, 'High paints it at 4096 px');
    assert.deepEqual(new Map(atlas.offsets), offsets, 'every jersey keeps its place in it');
    for (const material of squad.variants('body')) assert.equal(material.map, atlas.texture);
    camera.position.set(0, 2.5, -sim.spot);
    const snapshot = sim.snapshot();
    assert.equal(snapshot.phase, 'presnap');
    for (let frame = 0; frame < 5; frame++) {
      const before = squad.hero.size;
      athletes.update(snapshot, 1 / 60);
      assert.equal(squad.hero.size, before, 'nothing is baked inside a frame');
    }
    // One bake per idle callback: the quarterback, the back, the center and the guards first.
    const first = [];
    while (idle.length && first.length < 5) { const before = new Set(squad.hero.keys()); idle.shift()(); for (const i of squad.hero.keys()) if (!before.has(i)) first.push(athletes.rigList[i].spec.id); }
    assert.deepEqual(first, ['QB', 'R', 'C', 'LG', 'RG']);
    athletes.setQuality({ id: 'balanced', shadow: 1024, hero: 0 });
    assert.equal(atlas.px, 1, 'Balanced goes back to 2048 px');
    assert.equal(squad.hero.size, 0);
    athletes.dispose();
  } finally {
    delete globalThis.requestIdleCallback;
  }
});

gfxTest('the jersey atlas is painted once, at the size of the tier it is first drawn at', () => {
  // Each canvas counts the cells painted into it (one clip per cell).
  const made = [], create = globalThis.document.createElement;
  globalThis.document.createElement = () => {
    const c = { width: 0, height: 0, style: {}, clips: 0 };
    const ctx = new Proxy({}, { get: (t, k) => (k === 'clip' ? () => { c.clips++; } : k in t ? t[k] : noop), set: (t, k, v) => { t[k] = v; return true; } });
    c.getContext = () => ctx;
    made.push(c);
    return c;
  };
  try {
    const sim = new Simulation(7, { offense: 'mesh', coverage: 'cover3', personnel: 'nickel' });
    const players = fullSquad(sim.players), camera = new THREE.PerspectiveCamera(46, 1.6, 0.1, 500);
    camera.position.set(0, 12, -sim.spot + 14);
    // The scene starts at Balanced and takes the player's tier before its first frame.
    const athletes = new Athletes(new THREE.Scene(), players, { camera, quality: { id: 'balanced' } });
    athletes.setQuality({ id: 'high', shadow: 2048, hero: 9 });
    const atlases = () => made.filter(c => c.width === 2048 || c.width === 4096);
    assert.ok(atlases().every(c => c.clips === 0), 'nothing painted before the first frame');
    athletes.update(sim.snapshot(), 1 / 60);
    assert.deepEqual(atlases().map(c => [c.width, c.clips > 0]), [[2048, false], [4096, true]], 'only the 4096 px atlas is painted');
    const painted = atlases()[1].clips;
    athletes.update(sim.snapshot(), 1 / 60);
    assert.equal(atlases()[1].clips, painted, 'and only once');
    athletes.dispose();
  } finally {
    globalThis.document.createElement = create;
  }
});
