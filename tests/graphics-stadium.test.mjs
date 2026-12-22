import test from 'node:test';
import assert from 'node:assert/strict';
// The stadium's bowl, crowd and sidelines. These need the vendored renderer,
// which is not committed (`npm run check` downloads it); on a fresh checkout
// they are skipped.
const THREE = await import('../dist/vendor/three.module.js').catch(() => null);
const stadiumTest = (name, fn) => test(name, { skip: THREE ? false : 'vendored three.js not present (run npm run check)' }, fn);
if (THREE) {
  // The signs draw on a canvas: a do-nothing 2D context.
  const noop = new Proxy(function () {}, { get: (t, k) => (k === 'width' ? 10 : k === 'data' ? new Uint8ClampedArray(4) : noop), apply: () => noop, set: () => true });
  const context = new Proxy({}, { get: (t, k) => (k in t ? t[k] : noop), set: (t, k, v) => { t[k] = v; return true; } });
  globalThis.document ??= { createElement: () => ({ width: 0, height: 0, style: {}, getContext: () => context }) };
}
const stadium = THREE ? await import('../dist/js/env/stadium.js') : null;
const figures = THREE ? await import('../dist/js/athletes/figures.js') : null;

let built = null;
const house = () => (built ||= stadium.buildStadium(new THREE.MeshStandardMaterial()));
const meshes = name => { const out = []; house().group.traverse(o => { if ((o.isMesh || o.isPoints) && (!name || o.name === name)) out.push(o); }); return out; };
const triangles = m => (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3;
// The standard shader as three hands it to onBeforeCompile.
const compiled = material => {
  const lib = THREE.ShaderLib[material.isMeshBasicMaterial ? 'basic' : material.isPointsMaterial ? 'points' : 'standard'];
  const shader = { uniforms: {}, defines: {}, vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader };
  material.onBeforeCompile?.(shader, null);
  return shader;
};

// --- the sidelines ---------------------------------------------------------------

stadiumTest('the sideline people come in stretches the camera and the shadow maps can cull', () => {
  const sideline = meshes('stadium:sideline');
  const people = sideline.filter(m => !m.castShadow), kit = sideline.filter(m => m.castShadow);
  assert.ok(people.length >= 8, `${people.length} stretches`);
  for (const m of people) {
    m.geometry.computeBoundingSphere();
    assert.ok(m.geometry.boundingSphere.radius < 20, `a stretch is at most 40 yd across (${m.geometry.boundingSphere.radius.toFixed(1)})`);
    assert.ok(m.frustumCulled);
  }
  const bodies = people.reduce((n, m) => n + triangles(m), 0);
  assert.ok(bodies > 70000, `the people hold nearly all the triangles (${bodies})`);
  assert.ok(kit.reduce((n, m) => n + triangles(m), 0) < 9000, 'the benches and the kit still cast their own shadows, and are light');
});

stadiumTest('the people cast their shadows from stand-ins that no camera sees', () => {
  const bodies = meshes('stadium:sideline').filter(m => !m.castShadow).reduce((n, m) => n + triangles(m), 0);
  const [stand] = meshes('stadium:sideline-shadow');
  assert.ok(stand && stand.castShadow && !stand.receiveShadow);
  assert.ok(triangles(stand) < 0.06 * bodies, `${triangles(stand)} triangles stand in for ${bodies}`);
  // Drawn into the shadow maps (which do not call onBeforeRender), and with
  // no triangles in any other pass.
  const g = stand.geometry;
  stand.onBeforeRender(null, null, null, g);
  assert.ok(g.drawRange.count < 0, 'not even an empty draw call');
  stand.onAfterRender(null, null, null, g);
  assert.equal(g.drawRange.count, Infinity);
  // The chain crew the same: each man and his stand-in.
  const crew = meshes('stadium:chain'), shadows = meshes('stadium:chain-shadow');
  assert.equal(crew.length, 3);
  assert.equal(shadows.length, 3);
  for (const m of crew) assert.ok(!m.castShadow);
  for (const m of shadows) assert.ok(m.castShadow && triangles(m) < 400);
});

stadiumTest('the substitutes stand clear of each other and of the field, in both sides\' colours', async () => {
  const { lineup } = await import('../dist/js/env/substitutes.js');
  const benches = [-43, -54.4, -65.8, -77.2], men = lineup(benches);
  assert.deepEqual(lineup(benches), men, 'the same men every time');
  for (const side of [1, -1]) {
    const here = men.filter(m => m.side === side);
    assert.ok(here.length >= 18 && here.length <= 40, `${here.length} men on a side`);
    assert.ok(new Set(here.map(m => m.pose)).size >= 5, 'they do not all stand alike');
    const worn = {};
    for (const m of here) worn[m.number] = (worn[m.number] || 0) + 1;
    assert.ok(Math.max(...Object.values(worn)) <= 3, 'no number on half the bench');
  }
  for (const [i, m] of men.entries()) {
    // Behind the six-foot border (28.7 yd out), in front of the wall.
    assert.ok(Math.abs(m.x) > 29.5 && Math.abs(m.x) < 34, `x ${m.x.toFixed(1)}`);
    for (const o of men.slice(i + 1)) assert.ok(Math.hypot(m.x - o.x, m.z - o.z) > 0.6, 'nobody stands in anybody');
  }
});

stadiumTest('the substitutes are instances: a draw a pose, only those in view, half of them on Performance', () => {
  const { substitutes } = house(), { men, poses } = substitutes;
  const drawn = (set = null) => Object.values(poses).reduce((n, p) => n + (set === 'far' ? 0 : p.near.meshes[0].count) + (set === 'near' ? 0 : p.far.meshes[0].count), 0), cast = () => Object.values(poses).reduce((n, p) => n + p.cast.count, 0);
  const draws = Object.values(poses).reduce((n, p) => n + p.near.meshes.length + p.far.meshes.length, 0);
  assert.ok(draws <= 27, `${draws} draws at most, bodies and helmets, near and far`);
  for (const [name, { near: { meshes: [body, helmet] }, far: { meshes: [coarse] }, cast: stand }] of Object.entries(poses)) {
    assert.ok(triangles(body) + (helmet ? triangles(helmet) : 0) < 3600, `${name}: ${triangles(body)} triangles`);
    assert.ok(triangles(coarse) < 0.36 * (triangles(body) + (helmet ? triangles(helmet) : 0)), `${name}: ${triangles(coarse)} triangles far away`);
    coarse.geometry.computeBoundingBox(); body.geometry.computeBoundingBox();
    assert.ok(Math.abs(coarse.geometry.boundingBox.min.y - body.geometry.boundingBox.min.y) < 0.04, `${name}: as tall far away as near`);
    assert.ok([...coarse.geometry.attributes.normal.array].every(Number.isFinite));
    assert.ok(triangles(stand) < 200 && stand.castShadow && !body.castShadow, `${name}: his stand-in casts for him`);
    for (const key of ['position', 'normal', 'uv', 'color', 'surface', 'open']) assert.ok([...body.geometry.attributes[key].array].every(Number.isFinite), `${name} ${key}`);
    body.geometry.computeBoundingBox();
    assert.ok(body.geometry.boundingBox.min.y > -0.06 && body.geometry.boundingBox.min.y < 0.06, `${name}: on the ground (${body.geometry.boundingBox.min.y.toFixed(3)})`);
  }
  substitutes.setQuality(2);
  substitutes.update(0.016, null);
  assert.equal(drawn(), men.length);
  assert.equal(cast(), men.length);
  // A camera on the home sideline looking along it does not draw the visitors.
  const camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.25, 500);
  camera.position.set(20, 2, -60); camera.lookAt(33, 1, -60);
  substitutes.update(0.016, camera);
  assert.ok(drawn('near') > 0 && drawn('far') === 0, 'close to the bench they are drawn in full');
  assert.ok(drawn() > 0 && drawn() < men.length / 2, `${drawn()} of ${men.length} in view`);
  assert.equal(cast(), men.length, 'shadows are cast from out of view too');
  // From the game camera's place, high behind the play, nearly everybody is far.
  camera.position.set(0, 8, -8); camera.lookAt(0, 0, -45); camera.fov = 42; camera.updateProjectionMatrix();
  substitutes.update(0.016, camera);
  assert.ok(drawn('far') > 3 * drawn('near'), `${drawn('far')} far, ${drawn('near')} near`);
  // A score: the home side that is on its feet throws its arms up; the visitors do not.
  substitutes.update(0.016, null, true);
  assert.equal(poses.cheering.near.meshes[0].count, men.filter(m => m.side > 0 && m.pose !== 'seated').length);
  assert.equal(drawn(), men.length);
  substitutes.setQuality(0);
  substitutes.update(0.016, null);
  assert.equal(drawn(), Math.ceil(men.length / 2));
  substitutes.setQuality(2);
  // The shader edits find their places.
  const [body, helmet] = poses.watching.near.meshes;
  for (const material of [body.material, helmet.material]) {
    const { vertexShader, fragmentShader } = compiled(material);
    assert.match(vertexShader, /subTime/);
    assert.match(fragmentShader, /bowlShade/);
  }
});

stadiumTest('a far figure is lighter; every figure\'s stand-in sits inside him', () => {
  const box = new THREE.Box3(), part = new THREE.Box3();
  for (const pose of figures.FIGURE_POSES) {
    const near = figures.bakeFigure(pose), far = figures.bakeFigure(pose, { far: true });
    assert.equal(figures.bakeFigure(pose, { far: true }), far, 'baked once');
    const count = figure => Object.entries(figure).reduce((n, [kind, g]) => n + (g && kind !== 'proxy' ? g.index.count / 3 : 0), 0);
    assert.ok(count(far) < 0.75 * count(near), `${pose}: ${count(far)} triangles against ${count(near)}`);
    assert.ok(near.white && !far.white, 'eyes only where someone comes near');
    for (const figure of [near, far]) {
      box.makeEmpty();
      for (const [kind, g] of Object.entries(figure)) if (g && kind !== 'proxy') { g.computeBoundingBox(); box.union(g.boundingBox); }
      figure.proxy.computeBoundingBox();
      part.copy(figure.proxy.boundingBox);
      assert.ok(figure.proxy.index.count / 3 <= 200, `${pose}: a stand-in of ${figure.proxy.index.count / 3} triangles`);
      assert.ok(box.clone().expandByScalar(0.03).containsBox(part), `${pose}: the stand-in is inside the body`);
      assert.ok(part.max.y > box.max.y - 0.25 && part.min.y < 0.1, `${pose}: and as tall as he is`);
    }
  }
});

// --- the crowd ----------------------------------------------------------------------

stadiumTest('Performance draws the lighter crowd; every tier\'s crowd shader is put together', () => {
  const h = house(), crowd = h.crowd;
  for (const props of [0, 2, 0, 3]) {
    h.setQuality({ props });
    const lite = props < 1;
    assert.equal(crowd.defines?.CROWD_LITE !== undefined, lite);
    assert.match(crowd.customProgramCacheKey(), lite ? /-lite/ : /^(?!.*-lite)/);
  }
  const shader = compiled(crowd);
  for (const piece of ['crowdCard(', 'crowdRow(', 'crowdPerson(', 'crowdLife', 'bowlShade(']) assert.ok(shader.fragmentShader.includes(piece), piece);
  assert.ok(shader.vertexShader.includes('vCrowdSlope ='));
});

stadiumTest('the wave: only for a house kept waiting, never in play, and it dies away', () => {
  let h = null, life = null;
  const fresh = () => { h = stadium.buildStadium(new THREE.MeshStandardMaterial()); life = h.crowd.userData.uniforms.crowdLife.value; };
  const run = (state, seconds, menu = false) => { let most = 0; for (let t = 0; t < seconds; t += 1 / 30) { if (state.phase === 'dead') state.deadTime = (state.deadTime || 0) + 1 / 30; h.update(state, 1 / 30, menu); most = Math.max(most, life.x); } return most; };
  fresh();
  assert.equal(run({ phase: 'presnap', result: null }, 20), 0, 'not between plays');
  assert.equal(run({ phase: 'menu', result: null }, 6, true), 0, 'not in the first seconds behind the title screen');
  assert.ok(run({ phase: 'menu', result: null }, 6, true) > 0.5, 'then it starts');
  // A play starts: the house sits at once.
  run({ phase: 'live', result: null }, 1.5);
  assert.ok(life.x < 0.01, `and sits for the snap (${life.x.toFixed(3)})`);
  assert.equal(run({ phase: 'live', result: null }, 30), 0);
  // A dead ball left lying long enough.
  fresh();
  assert.equal(run({ phase: 'dead', deadTime: 0, result: { kind: 'tackle', yards: 2 } }, 10), 0);
  assert.ok(run({ phase: 'dead', deadTime: 10, result: { kind: 'tackle', yards: 2 } }, 6) > 0.5);
});

stadiumTest('towels come out for a score or a first down, and not for a short gain', () => {
  const h = stadium.buildStadium(new THREE.MeshStandardMaterial()), life = h.crowd.userData.uniforms.crowdLife.value;
  const run = (result, seconds) => { const state = { phase: 'dead', deadTime: 0, result }; for (let t = 0; t < seconds; t += 1 / 30) { state.deadTime += 1 / 30; h.update(state, 1 / 30); } return life.z; };
  assert.equal(run({ kind: 'tackle', completed: true, yards: 4 }, 1), 0);
  assert.ok(run({ kind: 'touchdown', completed: true, firstDown: true, yards: 20 }, 1) > 0.5);
  assert.ok(run({ kind: 'touchdown', completed: true, firstDown: true, yards: 20 }, 14) < 0.1, 'and go as the house sits');
});

// --- light in the bowl ----------------------------------------------------------------

// The form factor of the field rectangle seen from p with normal n, the same
// closed form the bowl's vertex shader evaluates (bowl.js, applyFieldBounce).
function fieldShare(p, n, { x0, x1, z0, z1 }) {
  const corner = (x, z) => new THREE.Vector3(x, 0, z).sub(p).normalize();
  const v = [corner(x0, z0), corner(x1, z0), corner(x1, z1), corner(x0, z1)];
  let sum = 0;
  for (let i = 0; i < 4; i++) {
    const a = v[i], b = v[(i + 1) % 4], c = new THREE.Vector3().crossVectors(a, b);
    sum += Math.acos(Math.min(1, Math.max(-1, a.dot(b)))) * n.dot(c) / Math.max(c.length(), 1e-6);
  }
  return Math.max(0, sum / (2 * Math.PI));
}

stadiumTest('the lit field glows on the bowl: what faces it most, most', () => {
  const { STADIUM } = stadium, { hx, hz } = STADIUM.inner, cz = STADIUM.centreZ;
  const rect = { x0: -hx, x1: hx, z0: cz - hz, z1: cz + hz }, down = new THREE.Vector3(0, -1, 0);
  assert.ok(fieldShare(new THREE.Vector3(0, 0.5, cz), down, rect) > 0.98, 'just over the grass it is all there is');
  assert.equal(fieldShare(new THREE.Vector3(0, 10, cz), new THREE.Vector3(0, 1, 0), rect), 0, 'nothing that faces away');
  const { canopy } = STADIUM, edge = hx + canopy.inner, back = hx + canopy.outer;
  const front = fieldShare(new THREE.Vector3(edge, canopy.y, cz), down, rect), rear = fieldShare(new THREE.Vector3(back, canopy.y - 0.8, cz), down, rect);
  assert.ok(front > 0.08 && front < 0.3 && rear < 0.7 * front, `the roof's underside: ${front.toFixed(2)} at the edge, ${rear.toFixed(2)} at the back`);
  // The shader is that sum, over 2 pi, on every surface of the bowl.
  for (const name of ['stadium:stands', 'stadium:concrete', 'stadium:roof', 'stadium:back', 'stadium:wall', 'stadium:truss', 'stadium:steelwork']) {
    const [mesh] = meshes(name), shader = compiled(mesh.material);
    assert.ok(shader.vertexShader.includes('acos(clamp(dot(a, b), -1.0, 1.0)) * dot(n, c) / max(length(c), 1e-6)') && shader.vertexShader.includes('* 0.1591549'), name);
    assert.ok(shader.fragmentShader.includes('bowlField, 0.4) * vBowlField') && 'bowlField' in shader.uniforms, name);
  }
});

stadiumTest('under the lights the upper deck sinks, and the grass lights the bowl; by day neither much', async () => {
  const { STADIUM_PRESETS } = await import('../dist/js/env/lighting.js');
  const { FIELD_GLOW } = await import('../dist/js/env/bowl.js');
  const h = house(), u = h.crowd.userData.uniforms, glow = () => FIELD_GLOW.bowlField.value.getHSL({}).l;
  h.setLighting(STADIUM_PRESETS.night.stadium);
  const night = glow();
  assert.equal(u.crowdFalloff.value, 1);
  h.setLighting(STADIUM_PRESETS.sunset.stadium);
  assert.ok(u.crowdFalloff.value > 0 && u.crowdFalloff.value < 1 && glow() < night);
  h.setLighting(STADIUM_PRESETS.day.stadium);
  assert.equal(u.crowdFalloff.value, 0, 'by day the spill is the light of the whole bowl');
  assert.ok(glow() < 0.5 * night);
  assert.ok(compiled(h.crowd).fragmentShader.includes('crowdFalloff'));
});

stadiumTest('the lamps: a gantry and a glare sprite each, the glare only under lights with bloom', () => {
  const lens = new THREE.MeshStandardMaterial({ emissiveIntensity: 0 });
  const lit = stadium.buildStadium(lens);
  assert.ok(!lit.glare.visible, 'a house built with its lamps off has no glare');
  const glare = lit.glare, faces = [];
  lit.group.traverse(o => { if (o.name === 'stadium:lamps' && o.material.emissiveMap) faces.push(o); });
  assert.equal(faces.length, 1, 'the faces are one mesh');
  const lamps = glare.geometry.attributes.position.count;
  assert.equal(triangles(faces[0]), 2 * lamps, 'a face a lamp');
  assert.ok(lamps > 80 && lamps < 140, `${lamps} lamps`);
  assert.ok(glare.isPoints && glare.material.depthTest && !glare.material.depthWrite && glare.material.blending === THREE.AdditiveBlending && !glare.material.fog);
  // Every lamp is aimed down at the field.
  const aim = glare.geometry.attributes.aim;
  for (let i = 0; i < lamps; i++) assert.ok(aim.getY(i) < -0.2, 'down');
  for (const [intensity, profile, visible] of [[0, { props: 2, post: { bloom: 5 } }, false], [9, { props: 2, post: { bloom: 5 } }, true], [9, { props: 0, post: null }, false], [9, { props: 1, post: { bloom: 4 } }, true]]) {
    lens.emissiveIntensity = intensity;
    lit.setLighting({});
    lit.setQuality(profile);
    assert.equal(glare.visible, visible, `lamps at ${intensity}, ${profile.props}`);
  }
});

stadiumTest('the roof crown: a cut-out truss over the roof edge and a colonnade over the top row', () => {
  const h = house(), { canopy, bands } = stadium.STADIUM;
  const [truss] = meshes('stadium:truss'), [back] = meshes('stadium:back');
  for (const m of [truss, back]) {
    assert.ok(m.material.alphaTest > 0 && m.material.map && m.material.side === THREE.DoubleSide);
    m.geometry.computeBoundingBox();
  }
  assert.ok(Math.abs(truss.geometry.boundingBox.max.y - canopy.y - 3.5) < 0.6 && truss.geometry.boundingBox.min.y >= canopy.y, 'the truss stands on the roof edge');
  const last = bands[bands.length - 1], top = last.y + last.rows * 0.9 * last.slope;
  assert.ok(Math.abs(back.geometry.boundingBox.min.y - top) < 0.05 && back.geometry.boundingBox.max.y < canopy.y, 'the colonnade runs from the top row up under the roof');
  const [lamps] = meshes('stadium:lamps');
  lamps.geometry.computeBoundingBox();
  assert.ok(lamps.geometry.boundingBox.max.y <= canopy.y, 'the lamps hang under it');
  for (const [props, full] of [[2, true], [1, false], [3, true], [0, false]]) {
    h.setQuality({ props });
    assert.equal(truss.material.alphaToCoverage, full);
    assert.equal(back.material.alphaToCoverage, full);
  }
  // The chords, the rafters, the catwalk and the lamps' housings: one draw, painted per vertex.
  const steel = meshes('stadium:steelwork');
  assert.ok(steel.length === 1 && steel[0].material.vertexColors && steel[0].geometry.attributes.color);
  assert.ok(triangles(steel[0]) > 3000 && triangles(steel[0]) < 5000, `${triangles(steel[0])} triangles of steel`);
});

stadiumTest('the suites have rooms behind the glass from Balanced up', () => {
  const h = house();
  for (const [props, rooms] of [[1, true], [0, false], [3, true]]) {
    h.setQuality({ props });
    assert.equal(h.suites.defines?.SUITE_ROOMS !== undefined, rooms);
    assert.equal(h.suites.customProgramCacheKey().endsWith('-rooms'), rooms);
  }
  const shader = compiled(h.suites);
  assert.ok(shader.fragmentShader.includes('suiteRoom(') && shader.fragmentShader.includes('#include <emissivemap_fragment>'), 'the rooms, and the flat picture without them');
  assert.ok(shader.fragmentShader.includes('bowlShade('));
});
