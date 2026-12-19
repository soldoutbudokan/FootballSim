import test from 'node:test';
import assert from 'node:assert/strict';

// Wrap-ups in a fumble's pile, dives, stiff-arms and celebrations, posed by
// the real simulation without WebGL (as in athlete-poses.test.mjs).
const THREE = await import('../dist/vendor/three.module.js').catch(() => null);
const poseTest = (name, fn) => test(name, { skip: THREE ? false : 'run npm run check to vendor three.js' }, fn);
const noop = new Proxy(function () {}, { get: (t, k) => (k === 'width' ? 10 : k === 'data' ? new Uint8ClampedArray(4) : noop), apply: () => noop, set: () => true });
const context = new Proxy({}, { get: (t, k) => (k in t ? t[k] : noop), set: (t, k, v) => { t[k] = v; return true; } });
globalThis.document ??= { createElement: () => ({ width: 0, height: 0, style: {}, getContext: () => context }) };
const { Simulation, STEP, GRAVITY } = await import('../dist/js/sim.js');
const { Athletes } = THREE ? await import('../dist/js/athletes.js') : {};
const { diveFor } = THREE ? await import('../dist/js/athletes/dive.js') : {};
const { celebration } = THREE ? await import('../dist/js/athletes/actions.js') : {};

function rep(seed, options) {
  const sim = new Simulation(seed, { mode: 'reps', difficulty: 'pro', coverage: 'cover3', ...options });
  const athletes = new Athletes(new THREE.Scene(), sim.players, { camera: new THREE.PerspectiveCamera(46, 1.6, 0.1, 500) });
  athletes.setQuality({ id: 'high' });
  athletes.update(sim.snapshot(), 1 / 60);
  let n = 0;
  // Simulation at 120 Hz, athletes at 60 Hz; `each` sees every rendered frame.
  const step = (input = {}, each = () => {}) => { sim.step(STEP, input); if (n++ % 2) { const s = sim.snapshot(); athletes.update(s, 1 / 60); each(s); } };
  return { sim, athletes, step };
}
const run = (r, seconds, each, input) => { for (let i = 0; i < seconds / STEP; i++) r.step(input, each); };

// A handoff, and a linebacker meeting the back head on hard enough that the
// ball comes out (the draw on the hit forced). `held`: every later draw on
// the fumble stream comes up 0 too, so whoever gets his hands on it has it.
function fumble({ seed = 1, held = false } = {}) {
  const r = rep(seed, { offense: 'zone' });
  r.sim.snap();
  run(r, 0.8);
  const c = r.sim.byId.R, d = r.sim.defense.find(p => p.role === 'lb');
  c.vx = 0; c.vz = 6; d.vx = 0; d.vz = -6; d.x = c.x; d.z = c.z + 0.6;
  const real = r.sim.fumbleRandom;
  r.sim.fumbleRandom = () => 0;
  r.sim.startTackle(d, c);
  if (!held) r.sim.fumbleRandom = real;
  assert.equal(r.sim.phase, 'loose');
  return { ...r, c, d };
}

// The fumble, then the ball rolled to a stop 3 yd from `who` with nobody
// else on his feet: he runs to it and falls on it.
function recovery(team) {
  const r = fumble({ held: true });
  const man = team === 'offense' ? r.sim.byId.X : r.sim.defense.find(p => p.role === 'cb');
  run(r, 10 * STEP);
  r.sim.ball = { x: man.x + 3, y: 0.1, z: man.z + 1, vx: 0, vy: 0, vz: 0 };
  for (const p of r.sim.players) if (p !== man && p.id !== r.c.id && p.id !== r.d.id) { p.action = 'down'; p.actionTime = 10; p.vx = p.vz = 0; }
  for (let i = 0; r.sim.phase === 'loose' && i < 4 / STEP; i++) r.step();
  assert.equal(r.sim.phase, 'dead');
  return { ...r, man };
}

// A pass to X, then the ball moved to hang low across his path; `roll` forces
// the catch draw (0 drops it, 0.99 catches it and the play goes on).
function lowBall(roll) {
  const r = rep(6, { offense: 'mesh' });
  r.sim.snap();
  for (let i = 0; r.sim.phase !== 'air'; i++) {
    if (r.sim.phase === 'live' && r.sim.time > 1.8 && !r.sim.throwIntent) r.sim.requestThrow('X', 'touch');
    r.step();
    assert.ok(r.sim.time < 6, 'the pass is thrown');
  }
  const x = r.sim.byId.X, lead = 0.4;
  r.sim.ball = { x: x.x + x.vx * lead, y: 0.6, z: x.z + x.vz * lead, vx: 0, vy: 0.5 * GRAVITY * lead, vz: 0 };
  const real = r.sim.random;
  r.sim.random = () => roll;
  for (let i = 0; r.sim.phase === 'air' && i < 2 / STEP; i++) r.step();
  r.sim.random = real;
  return r;
}

const JOINTS = rig => [rig.world.pelvis, rig.world.chest, rig.world.head, ...rig.world.hands, ...rig.world.feet];
const FLOOR = [0.08, 0.09, 0.05, -0.04, -0.04, 0.02, 0.02];
const standing = rig => rig.world.pelvis.y > 0.85 * rig.dims.hipY && rig.world.head.y > 1.5 * rig.dims.k;

poseTest('in a fumble the tackler and the second men are up before they chase the ball; the fumbler stays down', () => {
  const r = fumble();
  let chasing = 0, down = 0;
  const tackler = r.athletes.animators.get(r.d.id), fumbler = r.athletes.animators.get(r.c.id);
  for (let i = 0; r.sim.phase === 'loose' && i < 6 / STEP; i++) r.step({}, s => {
    // (Riding the runner down he moves with him; once the simulation lets
    // him go he runs after the ball.)
    for (const id of [s.tackle.tackler, ...s.tackle.helpers.map(h => h.id)]) {
      const p = s.players.find(q => q.id === id);
      if (p.action === 'tackle' || p.speed < 1.5) continue;
      chasing++;
      const rig = r.athletes.rigs.get(id), anim = r.athletes.animators.get(id);
      assert.ok(!['tackle', 'assist'].includes(anim.action), `${id} runs at ${p.speed.toFixed(1)} yd/s in his ${anim.action} pose`);
      assert.ok(Math.abs(anim.pose.tiltPitch) < 0.3 && rig.world.pelvis.y > 0.7 * rig.dims.hipY, `${id} runs at ${p.speed.toFixed(1)} yd/s lying down`);
    }
    if (s.time - s.tackle.at > 1.2) {
      down++;
      assert.equal(fumbler.action, 'tackled', 'the fumbler stays in the pile');
      assert.ok(r.athletes.rigs.get(r.c.id).world.pelvis.y < 0.5 * r.athletes.rigs.get(r.c.id).dims.hipY, 'the fumbler is on the turf');
    }
  });
  assert.ok(chasing > 10 && down > 10, `frames chasing ${chasing}, fumbler down ${down}`);
  assert.notEqual(tackler.action, 'tackle');
});

poseTest('a man who falls on a loose ball dives on it, comes up with it, and a defender holds it up', () => {
  for (const team of ['offense', 'defense']) {
    const r = recovery(team), id = r.man.id, anim = r.athletes.animators.get(id), rig = r.athletes.rigs.get(id);
    let frames = 0, flat = 0, onBall = 0, raised = 0;
    run(r, 4, s => {
      frames++;
      const t = s.deadTime;
      if (t < 1.0) assert.equal(anim.action, 'dive', `${team}: ${id} at ${t.toFixed(2)} s`);
      JOINTS(rig).forEach((v, k) => assert.ok(v.y > FLOOR[k], `${team}: joint ${k} at ${v.y.toFixed(2)} yd, ${t.toFixed(2)} s into the dive`));
      if (t > 0.5 && t < 1.1) {
        if (anim.pose.tiltPitch > 1.3 && rig.world.chest.y < 0.35) flat++;
        if (r.athletes.ball.position.distanceTo(rig.world.chest) < 0.3) onBall++;
      }
      if (r.athletes.ball.position.y > rig.world.head.y + 0.2) raised++;
    });
    assert.ok(flat > 25 && onBall > 25, `${team}: frames flat on his front ${flat}, on the ball ${onBall}`);
    assert.equal(anim.action, 'carry', `${team}: back up with the ball`);
    assert.ok(standing(rig), `${team}: ${id} is back on his feet`);
    if (team === 'defense') assert.ok(raised > 20, `the defender holds the ball up for ${raised} frames`);
    else assert.equal(raised, 0, 'an offensive recovery is no celebration');
  }
});

poseTest('a low ball that ends the play is a diving attempt; one he runs on with is caught on his feet', () => {
  const drop = lowBall(0), anim = drop.athletes.animators.get('X'), rig = drop.athletes.rigs.get('X');
  assert.equal(drop.sim.result.kind, 'incomplete');
  let prone = 0;
  run(drop, 3, s => {
    if (s.deadTime < 1) assert.equal(anim.action, 'dive', `X at ${s.deadTime.toFixed(2)} s`);
    if (anim.pose.tiltPitch > 1.3) prone++;
    JOINTS(rig).forEach((v, k) => assert.ok(v.y > FLOOR[k], `joint ${k} at ${v.y.toFixed(2)} yd`));
  });
  assert.ok(prone > 40, `frames laid out ${prone}`);
  assert.ok(standing(rig) && anim.action !== 'dive', 'X is back up');

  const caught = lowBall(0.99), x = caught.athletes.animators.get('X');
  assert.equal(caught.sim.carrier, 'X');
  let actions = new Set();
  run(caught, 0.6, () => actions.add(x.action), { z: 1 });
  assert.ok(!actions.has('dive') && actions.has('catch'), [...actions].join(', '));
});

poseTest('the runner stiff-arms a man closing on his free side, not one on his ball side or dead ahead', () => {
  const r = rep(1, { offense: 'zone' });
  r.sim.snap();
  run(r, 1.3, undefined, { z: 1 });
  assert.equal(r.sim.carrier, 'R');
  const base = r.sim.snapshot(), anim = r.athletes.animators.get('R'), free = 1 - anim.carryArm;
  // Facing downfield (simulation +z) his left is simulation -x.
  const freeX = free === 0 ? -1 : 1;
  const cases = { free: [freeX * 0.85, 0.4, true], ball: [-freeX * 0.85, 0.4, false], ahead: [0, 1.4, false] };
  for (const [where, [dx, dz, expect]] of Object.entries(cases)) {
    const snap = structuredClone(base), R = snap.players.find(p => p.id === 'R'), lb = snap.players.find(p => p.id.startsWith('LB'));
    Object.assign(R, { vx: 0, vz: 6, speed: 6, facing: 0 });
    anim.stiffW = 0;
    for (let f = 0; f < 30; f++) {
      snap.time += 1 / 60;
      Object.assign(lb, { x: R.x + dx, z: R.z + dz, vx: -Math.sign(dx) * 4, vz: dz > 1 ? -4 : 3, speed: 5, engaged: null, action: 'run' });
      r.athletes.update(snap, 1 / 60);
    }
    const hand = r.athletes.rigs.get('R').world.hands[free], chest = r.athletes.rigs.get(lb.id).world.chest;
    if (expect) {
      assert.ok(anim.stiffW > 0.5, `${where}: stiff-arm weight ${anim.stiffW.toFixed(2)}`);
      assert.ok(hand.distanceTo(chest) < 0.5, `${where}: free hand ${hand.distanceTo(chest).toFixed(2)} yd from his chest`);
    } else {
      assert.ok((anim.stiffW || 0) < 0.05, `${where}: stiff-arm weight ${anim.stiffW.toFixed(2)}`);
    }
    if (where === 'ahead') assert.ok(anim.brace > 0.5, `a man dead ahead is braced for: ${anim.brace.toFixed(2)}`);
  }
});

poseTest('a dive is chosen only for a catch that ends the play, low and on the move, or a loose ball', () => {
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const anim = { speed: 6, heading: 0, yaw: Math.PI };
  const p = { action: 'catch', x: 0, z: 20 };
  const ctx = (o = {}) => ({ dead: true, lining: false, clock: 3, catchFrom: V(0, 0.7, -21), looseBall: false, ...o });
  assert.ok(diveFor(anim, p, ctx()), 'a low ball, play over, at speed');
  assert.equal(diveFor(anim, p, ctx({ dead: false })), null, 'a catch he runs on with');
  assert.equal(diveFor(anim, p, ctx({ catchFrom: V(0, 1.3, -21) })), null, 'a ball at his chest');
  assert.equal(diveFor({ ...anim, speed: 1 }, p, ctx()), null, 'a low ball standing still');
  assert.equal(diveFor(anim, { ...p, action: 'run' }, ctx()), null, 'no catch');
  assert.equal(diveFor(anim, p, ctx({ catchFrom: null })), null, 'no ball to go to');
  const loose = diveFor({ ...anim, speed: 0.5 }, p, ctx({ looseBall: true, catchFrom: V(1, 0.1, -20) }));
  assert.ok(loose && loose.loose, 'a fumble on the turf at any speed');
  assert.ok(Math.abs(loose.yaw - Math.atan2(1, 0)) < 1e-9, 'standing, he falls toward the ball');
  assert.equal(diveFor(anim, p, ctx({ looseBall: true, catchFrom: V(0, 0.9, -21) })), null, 'a bouncing ball at his waist is scooped');
  assert.equal(diveFor(anim, p, ctx({ lining: true })), null);
  assert.equal(diveFor(anim, p, ctx()).at, 3);
});

poseTest('after the whistle the scorer, his teammates and a defense with the ball each celebrate their own way', () => {
  const man = (team, seed) => ({ spec: { team }, seed });
  const ctx = (kind, holderId = null, o = {}) => ({ dead: true, state: { result: { kind } }, holderId, ball: { x: 0, z: 100 }, ...o });
  const near = id => ({ id, x: 2, z: 102 }), far = id => ({ id, x: 20, z: 60 });
  assert.equal(celebration(man('offense', 0.5), near('X'), ctx('touchdown', 'X')), 'score');
  assert.equal(celebration(man('offense', 0.5), near('Y'), ctx('touchdown', 'X')), 'arms-up');
  assert.equal(celebration(man('offense', 0.2), near('Y'), ctx('touchdown', 'X')), null, 'not everyone');
  assert.equal(celebration(man('offense', 0.5), far('Y'), ctx('touchdown', 'X')), null, 'not from across the field');
  assert.equal(celebration(man('defense', 0.9), near('CB1'), ctx('touchdown', 'X')), null);
  assert.equal(celebration(man('defense', 0.5), near('CB1'), ctx('interception', 'CB1')), 'ball-up');
  assert.equal(celebration(man('defense', 0.5), near('S1'), ctx('fumble', 'CB1')), 'our-ball');
  assert.equal(celebration(man('offense', 0.5), near('X'), ctx('interception', 'CB1')), null);
  assert.equal(celebration(man('defense', 0.5), near('CB1'), ctx('incomplete')), 'wave-off');
  assert.equal(celebration(man('offense', 0.5), near('X'), ctx('touchdown', 'X', { dead: false })), null, 'not before the whistle');
});
