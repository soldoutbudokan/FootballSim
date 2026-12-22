import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation, STEP } from '../dist/js/sim.js';
// The turf modules need the vendored renderer, which is not committed (`npm
// run check` downloads it). On a fresh checkout these tests are skipped.
const THREE = await import('../dist/vendor/three.module.js').catch(() => null);
const skip = THREE ? false : 'vendored three.js not present (run npm run check)';
const turfTest = (name, fn) => test(name, { skip }, fn);

// The canvas textures (yard numbers, blade cards) are drawn with a 2D context
// that does nothing here: the tests look at geometry, uniforms and shader text.
const context2d = new Proxy({}, { get: (target, key) => key in target ? target[key] : () => ({ width: 0 }), set: (target, key, value) => { target[key] = value; return true; } });
globalThis.document ??= { createElement: () => ({ width: 1, height: 1, getContext: () => context2d }) };

const field = THREE ? await import('../dist/js/env/field.js') : {};
const { GrassTufts } = THREE ? await import('../dist/js/env/grass.js') : {};
const { TurfMarks, stampPlay } = THREE ? await import('../dist/js/env/marks.js') : {};
const { PRESETS } = THREE ? await import('../dist/js/env/lighting.js') : {};
const { FieldScene } = THREE ? await import('../dist/js/scene.js') : {};

function turfMaterial() {
  const texture = () => new THREE.Texture();
  return field.createTurfMaterial({ grass: texture(), dirt: texture(), normal: texture() });
}
// Runs a material's shader patches on three's own standard shader.
function patched(material) {
  const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
  material.onBeforeCompile(shader);
  return shader;
}
// GLSL ES 3.0 reserves these; a variable named after one fails to compile.
const RESERVED = /\b(?:float|int|bool|vec[234]|mat[234])\s+(half|input|output|filter|sample|common|partition|active|fixed|cast|namespace|using|unsigned|long|short|double|external|interface|union|enum|class|template|this|goto|inline|volatile|public|static|extern|sizeof|typedef|packed|resource)\b/;

// A renderer that records what the marks map asks of it.
function fakeRenderer() {
  const calls = [];
  return {
    calls, autoClear: true,
    getRenderTarget: () => null, setRenderTarget: target => calls.push(['target', target]),
    getClearColor: color => color, getClearAlpha: () => 1, setClearColor: () => {},
    clear: () => calls.push(['clear']), render: scene => calls.push(['render', scene.children[0].geometry.instanceCount]),
  };
}

// One rep of practice as the app shows it: the simulation stepped at its
// fixed rate, a snapshot per rendered frame.
function playRep(seed, play, fps = 60) {
  const sim = new Simulation(seed, { offense: 'mesh', coverage: 'cover3' });
  if (play) sim.selectPlay(play);
  const frames = [sim.snapshot()];
  sim.snap();
  let accumulator = 0;
  for (let f = 0; f < fps * 16 && (sim.phase !== 'dead' || sim.deadTime < 1.5); f++) {
    accumulator += 1 / fps;
    while (accumulator >= STEP) { sim.step(STEP, play === 'zone' ? { z: 1 } : {}); accumulator -= STEP; }
    frames.push(sim.snapshot());
  }
  return frames;
}
function stampsOf(frames) {
  const stamps = [];
  const marks = { stamp: (...args) => { stamps.push(args); return true; } };
  let memory = null;
  for (const state of frames) memory = stampPlay(marks, memory, state);
  return stamps;
}

// --- draw order ------------------------------------------------------------

turfTest('the turf draws after the other opaque meshes and before the tufts', () => {
  const parent = new THREE.Group(), material = turfMaterial();
  const ground = field.buildGround(parent, material, 100);
  assert.equal(ground.renderOrder, 1, 'after renderOrder 0, so the depth test rejects what the stands and players cover');
  assert.equal(ground.material.transparent, false);
  const tufts = new GrassTufts(new THREE.Group(), material.userData.uniforms);
  assert.ok(tufts.mesh.renderOrder > ground.renderOrder, 'the blades stand on the turf and are drawn after it');
});

// --- the look --------------------------------------------------------------

turfTest('the turf look has an entry for every venue and time of day, applied from one table', () => {
  const material = turfMaterial(), uniforms = material.userData.uniforms;
  for (const venue of ['stadium', 'facility']) {
    for (const mode of Object.keys(PRESETS)) {
      const look = field.TURF_LOOK[venue][mode];
      assert.ok(look, `${venue} ${mode}`);
      field.setTurfLook(material, venue, mode);
      assert.equal(uniforms.turfColor.value.getHexString(), new THREE.Color(look.color).getHexString());
      assert.deepEqual(uniforms.turfSpecTint.value.toArray().map(v => +v.toFixed(4)), look.specTint);
      assert.equal(uniforms.turfStripe.value, look.stripe);
      // Grass: green the strongest channel, a sheen tinted toward green-yellow, bands that read without striping the field.
      const c = new THREE.Color(look.color);
      assert.ok(c.g > c.r && c.r > c.b, `${venue} ${mode} is a yellow-green, not teal`);
      assert.ok(look.specTint[1] === 1 && look.specTint[0] < 1 && look.specTint[2] < look.specTint[0]);
      assert.ok(look.stripe >= 0.15 && look.stripe <= 0.35);
      // Under the lamps the white paint is laid thinner, so that it does not burn out.
      const paint = uniforms.turfPaint.value.g / new THREE.Color('#f2f1ea').g;
      assert.ok(Math.abs(paint - (look.paint ?? 1)) < 1e-6 && paint > 0.5 && paint <= 1, `${venue} ${mode}: paint ${paint.toFixed(2)}`);
      if (mode === 'night') assert.ok(paint < 0.8, `${venue}: the lines keep their edge at night`);
    }
  }
  // An unknown time of day falls back to day, an unknown venue to the facility.
  field.setTurfLook(material, 'moon', 'dusk');
  assert.equal(uniforms.turfColor.value.getHexString(), new THREE.Color(field.TURF_LOOK.facility.day.color).getHexString());
});

turfTest('the numbers\u2019 outline map holds the true distance to a shape\u2019s edge, inside and out', () => {
  // A band 20 texels wide whose lower edge covers 40% of its row of texels.
  const w = 48, h = 48, cover = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) cover[y * w + x] = y > 10 && y <= 30 ? 1 : y === 10 ? 0.4 : 0;
  const distance = field.outlineDistance(cover, w, h);
  // Row y's middle lies y + 0.5 down; the edges at 10.6 and 31.
  for (const y of [0, 4, 9, 11, 15, 20, 25, 30, 32, 40]) {
    const expected = Math.min(y + 0.5 - 10.6, 31 - y - 0.5);
    assert.ok(Math.abs(distance[y * w + 24] - expected) < 0.55, `row ${y}: ${distance[y * w + 24].toFixed(2)} for ${expected.toFixed(2)}`);
  }
});

turfTest('the turf and tuft shader patches find their chunks and use no reserved names', () => {
  const turf = patched(turfMaterial());
  for (const name of ['turfMarks', 'turfSpecTint', 'textureGrad(turfNumbers', 'textureGrad(turfDirt']) assert.ok(turf.fragmentShader.includes(name), name);
  assert.ok(!RESERVED.test(turf.fragmentShader) && !RESERVED.test(turf.vertexShader));
  const tufts = new GrassTufts(new THREE.Group(), turfMaterial().userData.uniforms);
  const blades = patched(tufts.mesh.material);
  assert.ok(blades.fragmentShader.includes('tuftCoat') && blades.vertexShader.includes('tuftFocal'));
  assert.ok(!RESERVED.test(blades.fragmentShader) && !RESERVED.test(blades.vertexShader));
  // Every variant has its own program.
  const material = turfMaterial(), keys = new Set();
  for (const hq of [false, true]) for (const aniso of [1, 8]) for (const stadium of [false, true]) {
    field.setTurfQuality(material, hq);
    field.setTurfFiltering(material, aniso);
    if (!stadium) field.setTurfVenue(material, false);
    else material.defines.TURF_STADIUM = '';
    keys.add(material.customProgramCacheKey());
    delete material.defines.TURF_STADIUM;
  }
  assert.equal(keys.size, 8);
});

// --- tufts -----------------------------------------------------------------

turfTest('from the high game camera fewer tufts are drawn, centred where blades can be seen; low cameras keep them all', () => {
  const tufts = new GrassTufts(new THREE.Group(), turfMaterial().userData.uniforms);
  tufts.setCount(30000);
  const camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.25, 2600);
  const focus = new THREE.Vector3(0, 0, -40);
  const look = (y, z) => { camera.position.set(0, y, z); camera.lookAt(0, 0, -45); camera.updateMatrixWorld(); tufts.update(1 / 60, focus, 0.5, camera, 720); };
  look(1.6, -30);   // the title and replay cameras: low
  assert.equal(tufts.mesh.geometry.drawRange.count, 30000 * 12);
  assert.ok(tufts.uniforms.tuftFocus.value.equals(focus));
  look(9, -20);     // the game camera
  assert.ok(tufts.mesh.geometry.drawRange.count < 30000 * 12 * 0.5);
  const centre = tufts.uniforms.tuftFocus.value;
  assert.ok(centre.z < -20 - 9, 'the tile is moved ahead of the camera, toward where it looks');
  assert.ok(tufts.uniforms.tuftFocal.value > 500 && tufts.uniforms.tuftFocal.value < 2000, 'blade height is measured in pixels');
});

// --- the record of play ----------------------------------------------------

turfTest('the grass is pressed under the shoes on the ground nearest the camera, and springs back', () => {
  const tufts = new GrassTufts(new THREE.Group(), turfMaterial().userData.uniforms), at = tufts.uniforms.tuftFeet.value;
  const V = (x, y, z) => new THREE.Vector3(x, y, z), camera = { position: V(0, 1, 0) };
  // Men in a row away from the camera; the second has his right foot in the air.
  const men = Array.from({ length: 12 }, (_, n) => ({ feet: [V(0.2, 0.09, n), V(-0.2, n === 1 ? 0.5 : 0.09, n)], toes: [V(0.2, 0.02, n + 0.15), V(-0.2, n === 1 ? 0.4 : 0.02, n + 0.15)] }));
  const squad = list => ({ eachSkeleton: fn => list.forEach(fn) });
  tufts.enabled = true; tufts.mesh.visible = true;
  tufts.press(squad([...men].reverse()), camera);
  assert.ok(at.every(f => f.x < 1e3), 'every place is taken');
  assert.ok(Math.max(...at.map(f => f.y)) < 9, 'by the nearest feet, not the first ones asked');
  assert.equal(at.filter(f => f.y === 1).length, 1, 'a foot in the air presses nothing');
  assert.ok(at.every(f => f.w > f.y + 0.15), 'from the heel to past the ball of the foot');
  tufts.press(squad([]), camera);
  assert.ok(at.every(f => f.x > 1e3), 'nobody there: nothing is pressed');
});

turfTest('live play stamps scuffs, a tackle skid and a landing; the line of scrimmage is worked', () => {
  const pass = stampsOf(playRep(7)), run = stampsOf(playRep(42, 'zone'));
  for (const stamps of [pass, run]) {
    assert.ok(stamps.length >= 4 && stamps.length < 60, `a few dozen marks a rep at most (${stamps.length})`);
    assert.ok(stamps.some(s => s[8] === 1), 'a skid where the man went down');
    for (const [, , , , length, width, torn, soil] of stamps) {
      assert.ok(length > 0 && length <= 3 && width > 0 && width <= 0.8);
      assert.ok(torn > 0 && torn <= 1 && soil >= 0 && soil <= torn);
    }
  }
  // The linemen driving off the ball scuff the line (the spot is 35).
  const nearLine = pass.filter(s => Math.abs(s[1] - 35) < 4 && Math.abs(s[0]) < 6).length;
  assert.ok(nearLine >= 2, `scuffs at the line of scrimmage (${nearLine})`);
});

turfTest('marks follow the simulation clock, not the frame rate', () => {
  const count = fps => [1, 4, 9].reduce((n, seed) => n + stampsOf(playRep(seed, null, fps)).length + stampsOf(playRep(seed, 'zone', fps)).length, 0);
  const at60 = count(60), at30 = count(30);
  assert.ok(at30 > at60 * 0.7 && at30 < at60 * 1.3, `${at30} at 30 fps against ${at60} at 60`);
});

turfTest('nothing is stamped before the snap, while paused, in a replay, or on the title screen', () => {
  const frames = playRep(7);
  // Before the snap.
  assert.equal(stampsOf([frames[0], frames[0], frames[0]]).length, 0);
  const marks = new TurfMarks(fakeRenderer());
  // The title screen shows the field but no play is live.
  for (const state of frames) marks.observe(state, false);
  assert.equal(marks.stamped, 0);
  for (const state of frames) marks.observe(state, true);
  const live = marks.stamped;
  assert.ok(live > 0);
  // Paused on the dead ball.
  for (let i = 0; i < 100; i++) marks.observe(frames.at(-1), true);
  assert.equal(marks.stamped, live);
  // The replay of that rep, forward, backward and scrubbed, then back to the dead ball.
  for (const state of frames) marks.observe(state, false);
  for (const state of [...frames].reverse()) marks.observe(state, false);
  for (let i = 0; i < 50; i++) marks.observe(frames[(i * 37) % frames.length], false);
  marks.observe(frames.at(-1), true);
  marks.observe(frames.at(-1), true);
  assert.equal(marks.stamped, live, 'a replay adds no marks');
  // Performance does not read the map, so it is not stamped.
  const off = new TurfMarks(fakeRenderer());
  off.enabled = false;
  for (const state of frames) off.observe(state, true);
  assert.equal(off.stamped, 0);
});

turfTest('the scene stamps the turf in live play only', () => {
  const frames = playRep(42, 'zone');
  const run = (mode) => {
    const marks = new TurfMarks(fakeRenderer());
    const scene = {
      contact: { mode: '', tackle: null, ballY: 0, jolt: 0, time: 0, scored: false }, calm: true, celebrating: false,
      environment: { venue: 'stadium', marks },
      pyro: { update() {}, fire() {} }, confetti: { update() {} }, debris: { burst() {}, update() {} },
      director: { mode: 'game' }, camera: { rotateX() {}, rotateZ() {} },
    };
    for (const state of frames) FieldScene.prototype.contacts.call(scene, state, 1 / 60, mode === 'menu', mode === 'replay');
    return marks.stamped;
  };
  assert.ok(run('live') > 0);
  assert.equal(run('replay'), 0);
  assert.equal(run('menu'), 0);
});

turfTest('stamps saturate, are drawn in batches, and a clear starts a fresh field', () => {
  const renderer = fakeRenderer(), marks = new TurfMarks(renderer);
  const m = marks.mesh.material;
  // new = old + stamp * (1 - old): never past full however often a spot is stamped.
  assert.equal(m.blending, THREE.CustomBlending);
  assert.equal(m.blendEquation, THREE.AddEquation);
  assert.equal(m.blendSrc, THREE.OneMinusDstColorFactor);
  assert.equal(m.blendDst, THREE.OneFactor);
  let cover = 0;
  for (let i = 0; i < 500; i++) cover += 0.7 * (1 - cover);
  assert.ok(cover <= 1);
  // The first flush clears the map.
  marks.flush(1 / 60);
  assert.deepEqual(renderer.calls.filter(c => c[0] !== 'target').map(c => c[0]), ['clear', 'render']);
  renderer.calls.length = 0;
  // A stamp waits for company (or a tenth of a second and a half), then one draw.
  assert.ok(marks.stamp(0, 35, 1, 0, 0.5, 0.3, 0.5, 0.1));
  marks.flush(1 / 60);
  assert.equal(renderer.calls.length, 0);
  for (let i = 0; i < 10; i++) marks.flush(1 / 60);
  assert.deepEqual(renderer.calls.filter(c => c[0] === 'render'), [['render', 1]]);
  // Off the main field nothing is stamped.
  assert.equal(marks.stamp(63, 60, 1, 0, 0.5, 0.3, 0.5, 0.1), false);
  marks.clear();
  assert.equal(marks.stamped, 0);
  renderer.calls.length = 0;
  marks.flush(1 / 60);
  assert.ok(renderer.calls.some(c => c[0] === 'clear'));
});
