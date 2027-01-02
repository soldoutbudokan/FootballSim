import test from 'node:test';
import assert from 'node:assert/strict';
import {AdaptiveGraphics,PROFILES,pixelRatio,startingLevel} from '../dist/js/graphics.js';
import {Simulation} from '../dist/js/sim.js';
// The camera tests need the vendored renderer, which is not committed
// (`npm run check` downloads it). On a fresh checkout they are skipped.
const THREE = await import('../dist/vendor/three.module.js').catch(() => null);
const cameraModule = THREE ? await import('../dist/js/env/camera.js') : null;
const {CameraDirector, normalizeCameraMode, landingPoint, GAME_RIG, PRESNAP_RIG} = cameraModule || {};
const cameraTest = (name, fn) => test(name, {skip: THREE ? false : 'vendored three.js not present (run npm run check)'}, fn);
test('high DPI displays respect physical pixel budgets',()=>{for(const p of PROFILES){const r=pixelRatio(3840,2160,3,p);assert.ok(3840*2160*r*r<=p.pixels+1);assert.ok(r<=p.dpr);}});
// Auto on a device whose frame costs `fixed` ms, and `pixels` ms at Balanced's
// full resolution: run it for some seconds of play.
const device=(fixed,pixels,options={})=>{const a=new AdaptiveGraphics(()=>{},'auto',options);const cost=[.45,1,1.4,1.9];a.changes=0;a.apply=()=>a.changes++;a.play=(seconds,safe=true)=>{for(let t=0;t<seconds*1000;){const ms=Math.max(1000/60,(fixed+pixels*a.scale*a.scale)*cost[a.level]);a.sample(ms,true,safe);t+=ms;}return a;};return a;};
test('Auto draws fewer pixels, as many fewer as it takes, before it goes down a tier',()=>{const a=device(3,20).play(8);assert.equal(a.level,1);assert.ok(a.scale<.9&&a.scale>=.75,'at '+a.scale);assert.ok((3+20*a.scale**2)<1000/60*1.12,'and that is enough');assert.ok(a.changes<=2,'in a step or two');});
test('Auto goes down a tier at once where play runs at half speed',()=>{const a=device(5,40).play(6);assert.equal(a.level,0);});
test('one stall changes nothing',()=>{const a=new AdaptiveGraphics(()=>{});for(let i=0;i<180;i++)a.sample(16.67);a.sample(150);for(let i=0;i<180;i++)a.sample(16.67);assert.equal(a.level,1);assert.equal(a.scale,1);});
test('a tier changes only between plays; a struggling play may lose pixels',()=>{const a=new AdaptiveGraphics(()=>{});for(let i=0;i<200;i++)a.sample(40,true,false);assert.equal(a.level,1);a.sample(40,true,true);assert.equal(a.level,0);
  const b=new AdaptiveGraphics(()=>{});for(let i=0;i<300;i++)b.sample(22,true,false);assert.equal(b.scale,1,'a little slow can wait');b.sample(22,true,true);assert.ok(b.scale<1);
  const c=new AdaptiveGraphics(()=>{});for(let i=0;i<200;i++)c.sample(29,true,false);assert.ok(c.scale<1,'far too slow cannot');});
test('sustained headroom raises Auto, and a step up that does not hold is taken back whole',()=>{const a=device(4,10).play(15);assert.equal(a.level,2);const b=device(6,10);b.play(15);assert.equal(b.level,2);b.play(5);assert.deepEqual([b.level,b.scale],[1,1]);const n=b.changes;b.play(20);assert.equal(b.changes,n,'and waits twice as long before the next');b.play(10);assert.ok(b.changes>n);b.play(300);assert.ok(b.changes<16,b.changes+' changes in six minutes');});
test('where fewer pixels win nothing, Auto gives them back',()=>{const a=device(22,0).play(12);assert.equal(a.level,0,'and takes the lighter tier');assert.equal(a.scale,1);const b=device(60,0).play(60);assert.deepEqual([b.level,b.scale],[0,1]);});
test('a display slower than 60 pictures a second is no reason to draw less',()=>{const a=new AdaptiveGraphics(()=>{});for(let i=0;i<100;i++)a.display(20);for(let i=0;i<1000;i++)a.sample(20);assert.ok(a.level>=1&&a.scale===1);
  const b=new AdaptiveGraphics(()=>{});for(let i=0;i<100;i++)b.display(6.9);assert.ok(Math.abs(b.target-1000/60)<.01,'nor a quicker one a reason to ask for more');});
test('Auto starts where the last visit ended, or from what the chip is called',()=>{let at;const a=device(3,20,{remember:x=>at=x}).play(8);const b=new AdaptiveGraphics(()=>{},'auto',{start:at});assert.deepEqual([b.level,b.scale],[a.level,a.scale]);
  assert.equal(new AdaptiveGraphics(()=>{},'auto',{start:{level:'?',scale:-4}}).level,1);
  assert.equal(startingLevel('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))'),0);assert.equal(startingLevel('ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0)'),1);assert.equal(startingLevel('ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)'),2);assert.equal(startingLevel(''),1);});
test('manual quality cannot be changed by frame rate samples',()=>{const a=new AdaptiveGraphics(()=>{},'ultra');for(let i=0;i<400;i++)a.sample(100);assert.equal(a.profile.id,'ultra');});
test('paused/menu samples do not downgrade the device',()=>{const a=new AdaptiveGraphics(()=>{});for(let i=0;i<300;i++)a.sample(100,false);assert.equal(a.level,1);});
test('invalid saved graphics choices return to auto',()=>{const a=new AdaptiveGraphics(()=>{},'broken');assert.equal(a.mode,'auto');assert.equal(a.profile.id,'balanced');});

test('profiles describe environment props and keep the performance tier light', () => {
  for (const p of PROFILES) {
    for (const key of ['id', 'label', 'pixels', 'dpr', 'shadow', 'props', 'grass', 'detail', 'post']) assert.ok(key in p, `${p.id} has ${key}`);
    assert.ok(!('crowd' in p), 'the stadium crowd is drawn by the stands\' shader: no tier has a crowd budget');
  }
  const performance = PROFILES[0];
  assert.equal(performance.id, 'performance');
  assert.equal(performance.shadow, 0, 'no shadow maps');
  assert.equal(performance.grass, 0, 'no grass tufts');
  assert.equal(performance.props, 0);
  assert.equal(performance.detail, false);
  for (let i = 1; i < PROFILES.length; i++) {
    assert.ok(PROFILES[i].props >= PROFILES[i - 1].props);
    assert.ok(PROFILES[i].grass >= PROFILES[i - 1].grass);
    assert.ok(PROFILES[i].shadow >= PROFILES[i - 1].shadow);
  }
});

// --- camera direction ------------------------------------------------------

function director(mode) {
  const camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.25, 2600);
  const d = new CameraDirector(camera);
  d.setMode(normalizeCameraMode(mode));
  return { d, camera };
}
const run = (d, state, seconds, options = {}) => { for (let t = 0; t < seconds; t += 1 / 60) d.update(state, 1 / 60, { aspect: 16 / 9, ...options }); };

cameraTest('camera modes are game, broadcast and all22; old saved values fall back to game', () => {
  assert.equal(normalizeCameraMode('broadcast'), 'broadcast');
  assert.equal(normalizeCameraMode('all22'), 'all22');
  for (const old of ['wide', 'qb', undefined, 'nonsense']) assert.equal(normalizeCameraMode(old), 'game');
});

cameraTest('pre-snap game camera frames all five receivers and their badges at 16:9 and 16:10', () => {
  for (const aspect of [16 / 9, 16 / 10]) {
    const sim = new Simulation(7, { offense: 'mesh', coverage: 'cover3' });
    const { d, camera } = director('game');
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    run(d, sim.snapshot(), 1, { aspect });
    const qb = sim.byId.QB, behind = qb.z - -camera.position.z;
    assert.ok(behind >= PRESNAP_RIG.back - 0.05 && behind <= PRESNAP_RIG.maxBack + 0.05, `${behind.toFixed(1)} yd behind the quarterback`);
    assert.ok(camera.position.y >= PRESNAP_RIG.height - 0.05 && camera.position.y < 11, `${camera.position.y.toFixed(1)} yd up`);
    assert.ok(Math.abs(d.target.z - (qb.z + PRESNAP_RIG.ahead)) < 0.05, 'looking about 12 yd downfield');
    assert.equal(camera.fov, PRESNAP_RIG.fov);
    camera.updateMatrixWorld();
    for (const id of ['X', 'Y', 'A', 'B', 'R', 'QB']) {
      const p = sim.byId[id];
      for (const y of [0, 2.75]) { // feet and the badge over the helmet
        const v = new THREE.Vector3(p.x, y, -p.z).project(camera);
        assert.ok(Math.abs(v.x) < 0.95 && Math.abs(v.y) < 0.95, `${id} at ${y} yd is on screen at ${aspect.toFixed(2)} (${v.x.toFixed(2)}, ${v.y.toFixed(2)})`);
      }
    }
  }
});

cameraTest('the snap eases the game camera from the pre-snap framing into the play rig', () => {
  const sim = new Simulation(7, { offense: 'mesh', coverage: 'cover3' });
  const { d, camera } = director('game');
  const base = sim.snapshot();
  run(d, base, 1);
  const presnap = camera.position.clone();
  // Game time drives the ease: half-way after 0.35 s, settled well before 2.4 s.
  for (let t = 0; t < 0.35; t += 1 / 60) d.update({ ...base, phase: 'live', time: t }, 1 / 60, { aspect: 16 / 9 });
  const mid = camera.position.clone();
  for (let t = 0.35; t < 2.4; t += 1 / 60) d.update({ ...base, phase: 'live', time: t }, 1 / 60, { aspect: 16 / 9 });
  const qb = sim.byId.QB;
  assert.ok(Math.abs(camera.position.y - GAME_RIG.height) < 0.1, 'settled at the play rig height');
  assert.ok(Math.abs((qb.z - -camera.position.z) - GAME_RIG.back) < 0.3, 'and distance');
  assert.ok(mid.y < presnap.y - 0.2 && mid.y > GAME_RIG.height + 0.2, `half-way there after 0.35 s (${mid.y.toFixed(2)})`);
  assert.ok(Math.abs(camera.fov - GAME_RIG.fov) < 0.05, `${GAME_RIG.fov} degree lens (${camera.fov.toFixed(2)})`);
});

// Synthetic snapshots (independent of the movement model): a pass from the
// pocket to a receiver crossing at x = -6, then the receiver running with it.
cameraTest('a ball in the air widens the game camera; a catch swings it behind the receiver', () => {
  const sim = new Simulation(7, { offense: 'mesh', coverage: 'cover3' });
  const { d, camera } = director('game');
  const base = sim.snapshot();
  const qb = base.players.find(p => p.id === 'QB');
  run(d, { ...base, phase: 'live', time: 2 }, 1);
  let widest = 0;
  const flight = 0.9, from = { x: qb.x, z: qb.z }, to = { x: -6, z: qb.z + 16 };
  for (let t = 0; t < flight; t += 1 / 60) {
    const k = t / flight;
    const ball = { x: from.x + (to.x - from.x) * k, y: 1.8 + 4 * k * (1 - k), z: from.z + (to.z - from.z) * k,
      vx: (to.x - from.x) / flight, vy: 4 * (1 - 2 * k) / flight, vz: (to.z - from.z) / flight };
    d.update({ ...base, phase: 'air', time: 2 + t, carrier: null, selected: 'Y', ball }, 1 / 60, { aspect: 16 / 9 });
    widest = Math.max(widest, camera.fov);
  }
  assert.ok(widest > GAME_RIG.fov + 1, `wider lens while the ball is in the air (${widest.toFixed(1)} deg)`);
  let carrier;
  for (let t = 0; t < 1.5; t += 1 / 60) {
    carrier = { ...base.players.find(p => p.id === 'Y'), x: to.x, z: to.z + 7 * t, vx: 0, vz: 7, action: 'carry' };
    const players = base.players.map(p => (p.id === 'Y' ? carrier : p));
    d.update({ ...base, phase: 'run', time: 3 + t, carrier: 'Y', selected: 'Y', players, ball: { x: carrier.x, y: 1.2, z: carrier.z, vx: 0, vy: 0, vz: 0 } }, 1 / 60, { aspect: 16 / 9 });
  }
  const behind = carrier.z - -camera.position.z;
  assert.ok(behind > 9 && behind < 15, `camera is behind the new carrier (${behind.toFixed(2)} yd)`);
  assert.ok(Math.abs(camera.position.x - carrier.x * 0.88) < 1.5, 'and lined up with him');
  assert.ok(Math.abs(camera.position.y - GAME_RIG.height) < 0.8, 'back at the game rig height');
});

cameraTest('a tackle swings the game camera away from the tackler and up', () => {
  const sim = new Simulation(7, { offense: 'mesh', coverage: 'cover3' });
  const { d, camera } = director('game');
  const base = sim.snapshot();
  const runner = (t, action) => ({ ...base.players.find(p => p.id === 'Y'), x: -6, z: 40 + 3 * t, vx: 0, vz: 3, action });
  // The tackler comes in from the runner's right (+x).
  const tackler = t => ({ ...base.players.find(p => p.id === 'S1' || p.id === base.players[20].id), x: -5.2, z: 39.4 + 3 * t, vx: 0, vz: 3, action: 'tackle' });
  const frame = (t, phase, action) => {
    const c = runner(t, action), d2 = tackler(t);
    const players = base.players.map(p => (p.id === c.id ? c : p.id === d2.id ? d2 : p));
    return { ...base, phase, time: 3 + t, carrier: 'Y', selected: 'Y', players, ball: { x: c.x, y: 1.2, z: c.z, vx: 0, vy: 0, vz: 0 } };
  };
  for (let t = 0; t < 1.5; t += 1 / 60) d.update(frame(t, 'run', 'carry'), 1 / 60, { aspect: 16 / 9 });
  const before = camera.position.clone();
  for (let t = 1.5; t < 2.4; t += 1 / 60) d.update(frame(t, 'tackle', 'wrapped'), 1 / 60, { aspect: 16 / 9 });
  const carrier = runner(2.4);
  assert.ok(camera.position.x < carrier.x * 0.88 - 2, `swung to the carrier's left, away from the tackler (${camera.position.x.toFixed(2)})`);
  assert.ok(camera.position.y > before.y + 0.6, 'and higher');
});

cameraTest('after the whistle the camera cranes in on the ball, clear of the banner, then backs off to the huddle', () => {
  const sim = new Simulation(7, { offense: 'mesh', coverage: 'cover3' });
  for (const aspect of [16 / 9, 390 / 844]) {
    const { d, camera } = director('game');
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    run(d, sim.snapshot(), 1);
    const state = { ...sim.snapshot(), phase: 'dead', deadTime: 0 }, b = state.ball, ball = new THREE.Vector3(b.x, b.y, -b.z);
    const start = camera.position.distanceTo(ball);
    let last = camera.position.clone(), fastest = 0;
    const until = (from, to) => {
      for (let t = from; t < to; t += 1 / 60) {
        d.update({ ...state, deadTime: t }, 1 / 60, { aspect });
        fastest = Math.max(fastest, camera.position.distanceTo(last) * 60);
        last.copy(camera.position);
      }
      camera.updateMatrixWorld();
    };
    until(0, 4.6);
    const near = camera.position.distanceTo(ball), seen = ball.clone().project(camera);
    assert.ok(near < start - 4 && near > 8, `close to the ball (${start.toFixed(1)} -> ${near.toFixed(1)} yd)`);
    assert.ok(camera.position.y < 5, 'and lower');
    assert.ok(seen.y > -0.1 && seen.y < 0.6 && Math.abs(seen.x) < 0.4, `the ball stands clear of the banner (${seen.x.toFixed(2)}, ${seen.y.toFixed(2)})`);
    until(4.6, 12);
    assert.ok(camera.position.distanceTo(ball) > near + 5 && camera.position.y > 6, 'backed off to the huddle');
    assert.ok(fastest < 9, `a crane, not a jump (${fastest.toFixed(1)} yd/s)`);
  }
  // A kick keeps the posts in view.
  const { d, camera } = director('game');
  run(d, sim.snapshot(), 1);
  const height = camera.position.y;
  run(d, { ...sim.snapshot(), phase: 'dead', deadTime: 4, result: { kind: 'fieldgoal' } }, 3);
  assert.ok(camera.position.y > height - 0.8, 'the camera stays up for a kick');
});

cameraTest('the title menu frames the players right of centre on wide screens and high on phones', () => {
  const sim = new Simulation(7, { offense: 'mesh', coverage: 'cover3' });
  for (const [aspect, check] of [[16 / 10, v => v.x > 0.25 && v.x < 0.6], [390 / 844, v => v.y > 0.2 && Math.abs(v.x) < 0.2]]) {
    const { d, camera } = director('game');
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    for (let t = 0; t < 2; t += 1 / 20) d.update(sim.snapshot(), 1 / 20, { menu: true, aspect });
    camera.updateMatrixWorld();
    const v = new THREE.Vector3(0, 1, -(sim.spot - 1)).project(camera);
    assert.ok(check(v), `formation at (${v.x.toFixed(2)}, ${v.y.toFixed(2)}) at ${aspect.toFixed(2)}`);
  }
});

cameraTest('live game camera follows the controlled player with damping', () => {
  const sim = new Simulation(7, { offense: 'mesh', coverage: 'cover3' });
  const { d, camera } = director('game');
  run(d, sim.snapshot(), 0.5);
  sim.snap();
  for (let i = 0; i < 60; i++) sim.step(1 / 120, { x: 0, z: 0, sprint: false });
  assert.equal(sim.phase, 'live');
  const before = camera.position.clone();
  d.update(sim.snapshot(), 1 / 60, { aspect: 16 / 9 });
  assert.ok(camera.position.distanceTo(before) < 2, 'one frame moves the camera only a little');
  // Past the snap ease, the play rig alone.
  for (let i = 0; i < 60; i++) sim.step(1 / 120, { x: 0, z: 0, sprint: false });
  run(d, sim.snapshot(), 3);
  const qb = sim.byId.QB;
  assert.ok(Math.abs(camera.position.y - GAME_RIG.height) < 0.6, 'about 7.5 yd above');
  assert.ok(Math.abs((qb.z - -camera.position.z) - GAME_RIG.back) < 1.5, 'about 12 yd behind');
  assert.ok(Math.abs(camera.fov - GAME_RIG.fov) < 0.05, `${GAME_RIG.fov} degree lens (${camera.fov.toFixed(2)})`);
});

cameraTest('broadcast camera stays in the sideline press box with a 12-30 degree lens', () => {
  const sim = new Simulation(7, { offense: 'mesh', coverage: 'cover3' });
  const { d, camera } = director('broadcast');
  run(d, sim.snapshot(), 2);
  assert.ok(Math.abs(camera.position.x + 60) < 1);
  assert.ok(Math.abs(camera.position.y - 22) < 1);
  assert.ok(camera.fov >= 12 && camera.fov <= 30);
});

cameraTest('all-22 camera is high in the end zone behind the offense', () => {
  const sim = new Simulation(7, { offense: 'mesh', coverage: 'cover3' });
  const { d, camera } = director('all22');
  run(d, sim.snapshot(), 2);
  assert.ok(Math.abs(camera.position.y - 32) < 1);
  assert.ok(Math.abs((sim.spot - -camera.position.z) - 38) < 1.5);
  assert.equal(camera.fov, 38);
});

cameraTest('a thrown ball lands where its velocity says it will', () => {
  const p = landingPoint({ x: 0, y: 1.3, z: 30, vx: 2, vy: 5.365, vz: 10 });
  assert.ok(Math.abs(p.z - 40) < 0.05 && Math.abs(p.x - 2) < 0.05);
});

cameraTest('the athletes are built once for the whole squad and draw only the players on the field this rep', async () => {
  // The jersey and marker textures draw on a canvas: a do-nothing 2D context.
  const noop = new Proxy(function () {}, { get: (t, k) => (k === 'width' ? 10 : k === 'data' ? new Uint8ClampedArray(4) : noop), apply: () => noop, set: () => true });
  const context = new Proxy({}, { get: (t, k) => (k in t ? t[k] : noop), set: (t, k, v) => { t[k] = v; return true; } });
  globalThis.document ??= { createElement: () => ({ width: 0, height: 0, style: {}, getContext: () => context }) };
  const { Athletes } = await import('../dist/js/athletes.js');
  const { PlaceholderAthletes } = await import('../dist/js/characters/placeholders.js');
  const { fullSquad, ROSTER } = await import('../dist/js/sim/defense.js');
  const { BENCH } = await import('../dist/js/plays.js');
  const base = new Simulation(7, { offense: 'mesh', coverage: 'cover3', personnel: 'base' });
  const squad = fullSquad(base.players);
  assert.equal(squad.length, base.offense.length + BENCH.length + ROSTER.length, 'everybody who can play, on both sides');
  assert.equal(new Set(squad.map(p => p.id)).size, squad.length);
  assert.ok(squad.every(p => p.team && p.role && p.number), 'every member has a team, a role and a number');
  const camera = new THREE.PerspectiveCamera(46, 1.6, 0.1, 500);
  camera.position.set(0, 12, -base.spot + 14);
  const athletes = new Athletes(new THREE.Scene(), squad, { camera });
  athletes.setQuality({ id: 'balanced' });
  // Who the body meshes draw: an athlete whose draw range starts inside one
  // of a mesh's geometry groups.
  const drawn = () => {
    const out = new Set();
    for (const key of ['body', 'bodyLow']) {
      const g = athletes.squad.meshes[key].geometry;
      squad.forEach((p, i) => {
        const r = g.userData.ranges[i];
        if (r && g.groups.some(q => r.base[0] >= q.start && r.base[0] < q.start + q.count)) {
          assert.ok(!out.has(p.id), `${p.id} drawn once`);
          out.add(p.id);
        }
      });
    }
    return out;
  };
  const sameAs = (sim, label) => {
    athletes.update(sim.snapshot(), 1 / 60);
    assert.deepEqual([...drawn()].sort(), sim.players.map(p => p.man ?? p.id).sort(), label);
  };
  sameAs(base, 'base: the 4-3 and the offense');
  for (const personnel of ['nickel', 'dime', 'goal', 'heavy']) {
    const sim = new Simulation(7, { offense: 'mesh', coverage: 'cover1', personnel, spot: personnel === 'goal' ? 105 : 35 });
    sameAs(sim, personnel);
    // The men who came on stand where the simulation put them.
    for (const p of sim.defense) {
      const rig = athletes.rigs.get(p.id);
      assert.ok(Math.hypot(rig.world.pelvis.x - p.x, -rig.world.pelvis.z - p.z) < 1.5, `${personnel}: ${p.id} at his spot`);
    }
  }
  // Another formation brings on other men, who take over their positions.
  for (const offense of ['shallow', 'iso', 'trap', 'ystick']) {
    const sim = new Simulation(7, { offense, coverage: 'cover1', personnel: 'base' });
    sameAs(sim, offense);
    for (const p of sim.offense) {
      const rig = athletes.rigs.get(p.id);
      assert.equal(rig.id, p.man, `${offense}: ${p.man} plays ${p.id}`);
      assert.ok(Math.hypot(rig.world.pelvis.x - p.x, -rig.world.pelvis.z - p.z) < 1.5, `${offense}: ${p.man} at his spot`);
    }
  }
  sameAs(base, 'back to base');
  // The placeholder capsules fold away whoever is off the field.
  const capsules = new PlaceholderAthletes(new THREE.Scene(), squad), m = new THREE.Matrix4(), scale = new THREE.Vector3();
  const nickel = new Simulation(7, { offense: 'mesh', coverage: 'cover1', personnel: 'nickel' });
  capsules.update(nickel.snapshot(), 1 / 60);
  squad.forEach((p, i) => {
    capsules.bodies.getMatrixAt(i, m);
    m.decompose(new THREE.Vector3(), new THREE.Quaternion(), scale);
    assert.equal(scale.x > 0.5, !!nickel.byId[p.id], `${p.id} ${scale.x > 0.5 ? 'shown' : 'hidden'}`);
  });
});

// --- post-processing, atmosphere and grade ------------------------------------

test('the performance tier draws without post-processing; each tier above adds passes', () => {
  assert.equal(PROFILES[0].post, null, 'performance has no post pipeline');
  for (let i = 1; i < PROFILES.length; i++) {
    const post = PROFILES[i].post, id = PROFILES[i].id;
    assert.ok(post && typeof post === 'object', `${id} uses the post pipeline`);
    for (const key of ['msaa', 'bloom', 'ao', 'dof', 'sharpen', 'streak', 'motion', 'fringe']) assert.ok(key in post, `${id}.post has ${key}`);
    assert.ok([0, 2, 4, 8].includes(post.msaa), `${id} msaa is a sample count`);
    assert.ok(post.bloom >= 2 && post.bloom <= 7, `${id} bloom pyramid depth`);
    assert.ok(post.ao >= 0 && post.ao <= 16, `${id} ambient-occlusion samples`);
    assert.ok(post.motion >= 0 && post.motion <= 16, `${id} motion-blur taps`);
    assert.ok(!post.streak || post.bloom >= 3, `${id}: the lens streak is drawn from the bloom pyramid`);
    if (i > 1) {
      const lower = PROFILES[i - 1].post;
      for (const key of ['msaa', 'bloom', 'ao', 'motion']) assert.ok(post[key] >= lower[key], `${id} ${key} is not below the tier under it`);
      for (const key of ['dof', 'sharpen', 'streak', 'fringe']) assert.ok(post[key] || !lower[key], `${id} keeps ${key}`);
    }
  }
  // The default (auto starts on Balanced, which is also what CI renders in
  // software) stays cheap: no per-pixel occlusion, no extra full-screen pass.
  const balanced = PROFILES[1].post;
  assert.equal(balanced.ao, 0);
  assert.equal(balanced.dof, false);
  assert.equal(balanced.motion, 0);
  assert.equal(balanced.fringe, false);
  assert.ok(PROFILES[2].post.motion > 0, 'high has camera motion blur');
  assert.ok(PROFILES[2].post.ao > 0, 'high has ambient occlusion');
});

const envModules = THREE ? {
  post: await import('../dist/js/env/post.js'),
  atmosphere: await import('../dist/js/env/atmosphere.js'),
  lighting: await import('../dist/js/env/lighting.js'),
  stadium: await import('../dist/js/env/stadium.js'),
  bowl: await import('../dist/js/env/bowl.js'),
} : null;
// Every preset of both venues, as [name, preset].
const allPresets = () => {
  const { PRESETS, STADIUM_PRESETS } = envModules.lighting;
  return [...Object.entries(PRESETS), ...Object.entries(STADIUM_PRESETS).map(([id, p]) => ['stadium ' + id, p])];
};

cameraTest('profiles map onto pipeline settings', () => {
  const { postSettings } = envModules.post;
  assert.equal(postSettings(PROFILES[0]), null);
  assert.equal(postSettings({}), null, 'a profile without the field draws directly');
  for (const p of PROFILES.slice(1)) assert.deepEqual(postSettings(p), p.post);
  assert.deepEqual(postSettings({ post: {} }), { msaa: 4, ao: 0, bloom: 0, dof: false, sharpen: true, streak: false, motion: 0, air: 0, fringe: false });
});

cameraTest('the HDR target asks for no more samples than the GPU gives a float format', () => {
  const { msaaSamples } = envModules.post;
  const gl = counts => ({ RENDERBUFFER: 1, RGBA16F: 2, SAMPLES: 3, getInternalformatParameter: (...args) => (assert.deepEqual(args, [1, 2, 3]), counts) });
  assert.equal(msaaSamples(gl(new Int32Array([8, 4, 2, 1])), 4), 4);
  assert.equal(msaaSamples(gl(new Int32Array([2, 1])), 4), 2, 'fewer than the context\'s own limit');
  assert.equal(msaaSamples(gl(new Int32Array([])), 4), 0, 'none: the target is not multisampled, and is complete');
  assert.equal(msaaSamples(gl(null), 4), 4, 'a lost context cannot say');
  assert.equal(msaaSamples(undefined, 4), 4);
  assert.equal(msaaSamples(gl(new Int32Array([4, 2])), 0), 0);
});

cameraTest('depth of field: a far field with mipmaps, then the disc, and only for a lens that asks', () => {
  const { PostPipeline, postSettings, DOF_TAP_SPACING } = envModules.post;
  const passes = [];
  const renderer = {
    capabilities: { maxSamples: 4 }, toneMappingExposure: 1, target: null,
    setRenderTarget(target) { this.target = target; },
    render(scene) { passes.push({ target: this.target, material: scene.children[0]?.material }); },
  };
  const pipeline = new PostPipeline(renderer);
  pipeline.configure(postSettings(PROFILES[3]));
  pipeline.setSize(1601, 901);
  const camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.25, 2600);
  camera.updateMatrixWorld();
  const scene = new THREE.Scene(), blurs = [pipeline.dofFarMaterial, pipeline.dofMaterial];
  pipeline.render(scene, camera, 1 / 60);
  assert.ok(!passes.some(p => blurs.includes(p.material)), 'the game camera has none');
  assert.equal(passes.at(-1).target, null, 'the last pass draws to the screen');

  passes.length = 0;
  pipeline.render(scene, camera, 1 / 60, { dof: { focus: 30, range: 90, blur: 6 }, cinematic: true });
  const far = passes.findIndex(p => p.material === blurs[0]), disc = passes.findIndex(p => p.material === blurs[1]);
  assert.ok(far > 0 && disc === far + 1, 'the far field is collected, then blurred');
  const source = passes[far].target;
  assert.deepEqual([source.width, source.height], [801, 451], 'at half resolution');
  assert.equal(source.texture.generateMipmaps, true, 'the renderer makes its mipmaps after the pass');
  assert.equal(source.texture.minFilter, THREE.LinearMipmapLinearFilter);
  assert.equal(pipeline.dofMaterial.uniforms.tFar.value, source.texture);
  assert.notEqual(passes[disc].target, source, 'never read and written in one pass');
  assert.equal(pipeline.compositeMaterial.uniforms.tDof.value, passes[disc].target.texture);
  assert.equal(pipeline.dofMaterial.uniforms.maxBlur.value, 6 * 451 / 900, 'the same share of the frame at any size');
  // Each tap reads the level whose texels are as wide as the taps are apart;
  // taps of the frame itself leave holes that a camera flash shows up.
  assert.ok(Math.abs(DOF_TAP_SPACING - Math.sqrt(Math.PI / 12)) < 0.005);
  const shader = pipeline.dofMaterial.fragmentShader;
  assert.ok(shader.includes(`log2(radius * ${DOF_TAP_SPACING})`) && shader.includes('textureLod(tFar'));
  assert.equal(shader.split('tColor').length, 3, 'the frame is read once: the pixel itself');
  // What is in focus has no weight in the far field, so it cannot bleed.
  assert.ok(pipeline.dofFarMaterial.fragmentShader.includes('smoothstep(0.0, 0.25, clamp((depthAt(uv) - focus) / range, 0.0, 1.0))'));
  for (const name of ['tDepth', 'nearFar', 'tColor', 'focus', 'range']) assert.equal(pipeline.dofMaterial.uniforms[name], pipeline.dofFarMaterial.uniforms[name], name + ' is shared');

  // Balanced has no depth of field: no targets for it, and no passes.
  pipeline.configure(postSettings(PROFILES[1]));
  assert.equal(pipeline.dofTarget, null);
  assert.equal(pipeline.dofFar, null);
  passes.length = 0;
  pipeline.render(scene, camera, 1 / 60, { dof: { focus: 30, range: 90, blur: 6 }, cinematic: true });
  assert.ok(!passes.some(p => blurs.includes(p.material)));
  pipeline.dispose();
});

cameraTest('height fog thickens with distance, thins with height and leaves the play clear', () => {
  const { fogAmount } = envModules.atmosphere;
  for (const [id, p] of allPresets()) {
    const at = (distance, y = 0) => fogAmount(p.fogDensity, distance, y, 8);
    assert.ok(at(0) === 0 && at(50) < at(150) && at(150) < at(600), `${id}: more haze farther away`);
    assert.ok(at(300, 30) < at(300, 0), `${id}: less haze higher up`);
    assert.ok(at(40) < 0.09, `${id}: players 40 yd downfield stay clear (${at(40).toFixed(3)})`);
    // (From inside the bowl there is no horizon: its far side stays crisp.)
    if (id.startsWith('stadium')) assert.ok(at(200) < 0.15, `${id}: the far stands are clear (${at(200).toFixed(2)})`);
    else assert.ok(at(1000) > 0.5, `${id}: the horizon dissolves into the sky (${at(1000).toFixed(2)})`);
    assert.ok(at(300) < 0.6, `${id}: the tree belts are hazy, not hidden (${at(300).toFixed(2)})`);
  }
});

cameraTest('every lighting preset carries a broadcast grade that stays inside its bounds', () => {
  const luma = hex => { const c = new THREE.Color(hex); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; };
  for (const [id, p] of allPresets()) {
    const g = p.grade;
    assert.ok(g, `${id} has a grade`);
    // Contrast is the slope of the tone curve on luminance, in log space, at
    // display mid grey; it rolls off into white and never clips below its white point.
    assert.ok(g.contrast >= 1 && g.contrast <= 1.3, `${id}: contrast ${g.contrast}`);
    assert.ok(g.saturation >= 0.9 && g.saturation <= 1.1, `${id}: saturation ${g.saturation}`);
    assert.ok(g.vibrance >= 0 && g.vibrance <= 0.35, `${id}: vibrance ${g.vibrance}`);
    assert.ok(g.sharpen >= 0 && g.sharpen <= 0.8, `${id}: sharpen ${g.sharpen}`);
    assert.ok(g.streak >= 0 && g.streak <= 0.4, `${id}: streak ${g.streak}`);
    assert.ok(g.vignette >= 0 && g.vignette <= 0.32, `${id}: vignette ${g.vignette}`);
    assert.ok(g.grain >= 0 && g.grain <= 0.025, `${id}: grain ${g.grain}`);
    assert.ok(g.bloom >= 0 && g.bloom <= 0.3, `${id}: bloom ${g.bloom}`);
    assert.ok(g.ao > 0 && g.ao <= 1, `${id}: occlusion ${g.ao}`);
    // Split toning stays a tint: cool shadows, warm highlights, both near
    // white (the composite scales them to a luminance of 1).
    const s = new THREE.Color(g.shadows), h = new THREE.Color(g.highlights);
    assert.ok(luma(g.shadows) > 0.8 && luma(g.highlights) > 0.9, `${id}: tints are near white`);
    assert.ok(s.b >= s.r, `${id}: shadows are not warm`);
    assert.ok(h.r >= h.b, `${id}: highlights are not cool`);
  }
});

// --- the stadium -------------------------------------------------------------------

cameraTest('the stadium keeps every time of day, with the floodlights on from golden hour', () => {
  const { PRESETS, STADIUM_PRESETS, presetFor } = envModules.lighting;
  assert.deepEqual(Object.keys(STADIUM_PRESETS), Object.keys(PRESETS));
  for (const [id, p] of Object.entries(STADIUM_PRESETS)) {
    assert.equal(presetFor(id, 'stadium'), p);
    assert.equal(presetFor(id, 'facility'), PRESETS[id]);
    assert.equal(presetFor(id), PRESETS[id], 'the facility is the default venue');
    // The same sun in both venues; at golden hour the bowl is turned so that
    // it sets over the rim at a height that clears it, and a higher sun
    // crosses less air, so it is as strong and a little less red.
    if (id === 'sunset') {
      const here = new THREE.Color(p.sun.color), there = new THREE.Color(PRESETS[id].sun.color);
      assert.equal(p.sun.intensity, PRESETS[id].sun.intensity, `${id}: the same sunlight in both venues`);
      assert.ok(p.sun.elevation > PRESETS[id].sun.elevation, `${id}: the stadium's sun clears the rim`);
      assert.ok(here.b / here.r > there.b / there.r && here.b < here.r, `${id}: a higher sun is less red, still warm`);
    } else assert.deepEqual(p.sun, PRESETS[id].sun, `${id}: the same sun in both venues`);
    assert.equal(p.environment.source, 'sky', `${id}: reflections come from the bowl, not the facility's photograph`);
    const house = p.stadium;
    assert.ok(house && house.signs > 0.5 && house.signs < 2, `${id}: the boards are lit`);
    assert.ok(house.flashes >= 0 && house.flashes <= 1 && house.suites >= 0 && house.suites <= 1);
    assert.ok(new THREE.Color(house.spill).getHSL({}).l > 0.12, `${id}: nobody in the house sits in the dark`);
  }
  assert.equal(STADIUM_PRESETS.day.poles, 0);
  assert.equal(STADIUM_PRESETS.day.stadium.flashes, 0, 'no camera flashes in daylight');
  assert.ok(STADIUM_PRESETS.sunset.poles > 0 && STADIUM_PRESETS.sunset.poles < STADIUM_PRESETS.night.poles, 'the lamps come on at golden hour');
  // The lamps hang about twice as far from the play as the facility's poles.
  assert.ok(STADIUM_PRESETS.night.poles > 2 * PRESETS.night.poles);
});

cameraTest('the bowl is built front to back without gaps, and its roof shadow matches the roof', () => {
  const { STADIUM } = envModules.stadium, { BOWL } = envModules.bowl;
  const ROW = 0.9;
  let back = 0, top = STADIUM.wall;
  for (const b of STADIUM.bands) {
    assert.ok(b.d >= back && b.d - back < 2, `a stand starts where the last one ended (${b.d} after ${back})`);
    assert.ok(b.y >= top - 0.5, 'and no lower than it');
    assert.ok(b.slope >= 0.4 && b.slope <= 0.7, 'sight lines: each row sees over the one in front');
    assert.ok(b.fill > 0.8 && b.fill <= 1);
    back = b.d + b.rows * ROW;
    top = b.y + b.rows * ROW * b.slope;
    // The upper deck starts over the lower one's back rows.
    if (back > 23 && back < 24.5) { back = 23; top = 18.4; }
  }
  const { inner, canopy, centreZ } = STADIUM;
  assert.ok(canopy.y > top + 4, 'the roof clears the top row');
  assert.ok(canopy.inner < back && canopy.outer > back, 'and covers the upper deck');
  // The shadow is cast by the roof's inner edge.
  assert.deepEqual(BOWL.bowlRim.value.toArray(), [inner.hx + canopy.inner, inner.hz + canopy.inner, inner.r + canopy.inner, canopy.y]);
  assert.deepEqual(BOWL.bowlCentre.value.toArray(), [0, centreZ]);
  // The field (with its borders) and both benches fit inside the wall.
  assert.ok(inner.hx > 26.67 + 6 && inner.hz > 60 + 12);
  assert.equal(centreZ, -60, 'the bowl is centred on the 50');
});

cameraTest('every camera stays inside the bowl and above its stands', () => {
  const { STADIUM } = envModules.stadium;
  const ROW = 0.9, { inner, centreZ } = STADIUM;
  // Height of the stands (people included) under a point, or 0 inside the wall.
  const stand = (x, z) => {
    const qx = Math.abs(x) - (inner.hx - inner.r), qz = Math.abs(z - centreZ) - (inner.hz - inner.r);
    const offset = Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0) - inner.r;
    let height = offset > 0 ? STADIUM.wall : 0;
    for (const b of STADIUM.bands) if (offset >= b.d && offset <= b.d + b.rows * ROW) height = Math.max(height, b.y + (offset - b.d) * b.slope + 1);
    return height;
  };
  assert.equal(stand(0, -60), 0);
  assert.ok(stand(-60, -60) > 15, 'the west upper deck is under the broadcast position');
  for (const offense of ['mesh', 'verts']) {
    for (const spot of [11, 35, 60, 85, 99]) {
      const sim = new Simulation(7, { offense, coverage: 'cover3', spot });
      for (const mode of ['game', 'broadcast', 'all22']) {
        const { d, camera } = director(mode);
        run(d, sim.snapshot(), 0.5);
        const p = camera.position;
        assert.ok(p.y > stand(p.x, p.z) + 1.5, `${mode} at the ${spot}: ${p.y.toFixed(1)} yd up over stands ${stand(p.x, p.z).toFixed(1)} yd high`);
        assert.ok(p.y < STADIUM.canopy.y - 4, `${mode} stays under the roof`);
      }
    }
  }
});

cameraTest('the roof\'s shade keeps a share of the sun; helmets mirror the venue more than grass does', async () => {
  const { STADIUM_PRESETS } = envModules.lighting, { BOWL, setBowlSun } = envModules.bowl;
  const sun = new THREE.Vector3(0.6, 0.6, 0.5).normalize();
  setBowlSun(sun, true, 0.15);
  assert.deepEqual([BOWL.bowlOn.value, BOWL.bowlBounce.value], [1, 0.15]);
  assert.ok(BOWL.bowlSun.value.equals(sun));
  setBowlSun(sun, false);
  assert.equal(BOWL.bowlOn.value, 0);
  for (const id of ['day', 'sunset']) {
    const bounce = STADIUM_PRESETS[id].stadium.bounce;
    assert.ok(bounce > 0 && bounce <= 0.2, `${id}: shade is lit from the stands, and is still shade (${bounce})`);
  }
  // The lower the sun, the less of it the bowl throws back.
  assert.ok(STADIUM_PRESETS.sunset.stadium.bounce < STADIUM_PRESETS.day.stadium.bounce);
  for (const id of ['sunset', 'night']) {
    const share = STADIUM_PRESETS[id].turfReflection;
    assert.ok(share > 0.3 && share < 1, `${id}: grass under the lamps has a sheen, not a mirror (${share})`);
  }
  const { Athletes, HELMET_REFLECTION } = await import('../dist/js/athletes.js');
  assert.ok(HELMET_REFLECTION > 1 && HELMET_REFLECTION <= 2);
  // A material without a map of its own reflects at the scene's strength,
  // whatever it asks for: the helmet has to hold the map itself.
  const sim = new Simulation(7, { offense: 'mesh', coverage: 'cover3' });
  const athletes = new Athletes(new THREE.Scene(), sim.players, { camera: new THREE.PerspectiveCamera() });
  const map = new THREE.Texture(), helmet = athletes.materials.helmet;
  assert.equal(helmet.envMap, null);
  athletes.setEnvironment(map, STADIUM_PRESETS.night);
  assert.equal(helmet.envMap, map);
  assert.equal(helmet.envMapIntensity, STADIUM_PRESETS.night.environment.intensity * HELMET_REFLECTION);
  athletes.setEnvironment(null, null);
  assert.equal(helmet.envMap, null);
});

cameraTest('what stands or flies under the roof takes its shade: posts, pylons, the ball, the signs', async () => {
  const { buildGoalPost, buildPylons } = await import('../dist/js/env/field.js');
  const { markMoving } = await import('../dist/js/athletes/skin.js');
  const compiled = material => {
    const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    material.onBeforeCompile?.(shader);
    return shader;
  };
  const shaded = material => { const shader = compiled(material); return shader.fragmentShader.includes('bowlShade(') && 'bowlSun' in shader.uniforms; };
  assert.ok(!shaded(new THREE.MeshStandardMaterial()), 'a plain material is not');
  const parent = new THREE.Group();
  buildGoalPost(parent, 0, 120, 1);
  buildPylons(parent, 0);
  const materials = new Set();
  parent.traverse(o => { if (o.isMesh) materials.add(o.material); });
  assert.ok(materials.size >= 4, `post, pad, ribbon and pylon (${materials.size})`);
  for (const material of materials) assert.ok(shaded(material), `#${material.color.getHexString()} takes the shade`);
  const ball = compiled(markMoving(new THREE.MeshStandardMaterial()));
  assert.ok(ball.fragmentShader.includes('bowlShade(') && ball.fragmentShader.includes('gl_FragColor.a = 0.0'), 'the ball is shaded, and still marked as moving');
  const house = envModules.stadium.buildStadium(new THREE.MeshStandardMaterial());
  for (const material of [house.suites, house.ribbon.material, house.screen]) assert.ok(shaded(material), 'glass and signs under the roof');
  // Smooth glass: a lamp shows in it as a glint, not as a patch of glow.
  assert.ok(house.suites.roughness <= 0.12);
});

cameraTest('a score and a tackle are marked once: not again on leaving their replay or the menu', async () => {
  const { FieldScene } = await import('../dist/js/scene.js');
  let fountains = 0, turf = 0;
  const scene = {
    contact: { mode: '', tackle: null, ballY: 0, jolt: 0, time: 0, scored: false },
    environment: { venue: 'stadium', marks: { observe() {}, flush() {} } }, calm: false, celebrating: false, pyroFired: false,
    pyro: { fire() { fountains++; }, update() {} }, confetti: { update() {} },
    debris: { burst() { turf++; }, update() {} },
    director: { mode: 'game' }, camera: { rotateX() {}, rotateZ() {} },
  };
  const draw = (state, { menu = false, replay = false } = {}) => FieldScene.prototype.contacts.call(scene, state, 1 / 60, menu, replay);
  const run = { phase: 'live', players: [{ id: 'HB', x: 1, z: 108, vx: 0, vz: 3 }], tackle: null, ball: { x: 1, y: 0.9, z: 108 }, carrier: 'HB', result: null };
  const score = { ...run, phase: 'dead', tackle: { at: 4.2, carrier: 'HB' }, result: { kind: 'touchdown' } };
  draw(run); draw(score); draw(score);
  assert.deepEqual([fountains, turf], [1, 1], 'once, as it happens');
  assert.ok(scene.pyroFired, 'and the fountains are heard');
  draw(run, { replay: true }); draw(score, { replay: true });
  assert.deepEqual([fountains, turf], [1, 2], 'the replay shows the tackle again, not the fountains');
  draw(run, { replay: true });   // scrubbed back to before the tackle, and closed there
  draw(score);
  assert.deepEqual([fountains, turf], [1, 2], 'nothing on coming back from the replay');
  draw(score, { menu: true }); draw(score);
  assert.deepEqual([fountains, turf], [1, 2], 'nor from the menu');
  draw({ ...run, phase: 'presnap' }); draw(run); draw(score);
  assert.deepEqual([fountains, turf], [2, 3], 'the next play has its own');
  scene.calm = true;
  draw({ ...run, phase: 'presnap' }); draw(score);
  assert.equal(fountains, 2, 'none with reduced motion');
});

cameraTest('a touchdown\'s fountains throw sparks up from their sites, and every spark dies', async () => {
  const { Pyro } = await import('../dist/js/env/debris.js');
  const scene = new THREE.Scene(), pyro = new Pyro(scene);
  assert.equal(scene.children.length, 0, 'nothing is built until the first touchdown');
  assert.doesNotThrow(() => pyro.update(0.016));
  const sites = [[-10, -132], [10, -132]];
  pyro.fire(sites, 1.5);
  assert.ok(pyro.points.visible);
  assert.equal(pyro.cores.filter(core => core.visible).length, sites.length, 'a glowing core at each fountain');
  const alive = () => [...pyro.life.keys()].filter(i => pyro.life[i] > 0);
  let top = 0, widest = 0;
  for (let frame = 0; frame < 60; frame++) {
    pyro.update(1 / 60);
    for (const i of alive()) {
      const x = pyro.position[i * 3], y = pyro.position[i * 3 + 1], z = pyro.position[i * 3 + 2];
      top = Math.max(top, y);
      widest = Math.max(widest, Math.min(...sites.map(s => Math.hypot(x - s[0], z - s[1]))));
    }
  }
  assert.ok(alive().length > 600, `the air is full of sparks (${alive().length})`);
  assert.ok(top > 6 && top < 18, `sparks climb the height of a goal post, not out of the bowl (${top.toFixed(1)} yd)`);
  assert.ok(widest < 5, `and stay over their fountain (${widest.toFixed(1)} yd)`);
  assert.ok(pyro.coreMaterial.color.r > 1, 'the cores burn brighter than white, for the bloom');
  for (let frame = 0; frame < 60 * 3; frame++) pyro.update(1 / 60);
  assert.equal(alive().length, 0);
  assert.ok(!pyro.points.visible && pyro.cores.every(core => !core.visible), 'and the fountains are put away');
  assert.equal(pyro.coreMaterial.color.r, 0);
  // A second score lights them again without building anything new.
  const built = scene.children.length;
  pyro.fire(sites);
  pyro.update(0.1);
  assert.equal(scene.children.length, built);
  assert.ok(alive().length > 0);
});

cameraTest('the stadium is a handful of draw calls: the sidelines are one mesh per material', () => {
  const { buildStadium, MATTE_GLOW } = envModules.stadium;
  const house = buildStadium(new THREE.MeshStandardMaterial());
  const meshes = [];
  house.group.traverse(o => { if (o.isMesh) meshes.push(o); });
  // (The substitutes are instanced and tested in graphics-stadium.test.mjs.)
  const fixed = meshes.filter(m => !m.isInstancedMesh && m.visible);
  assert.ok(fixed.length <= 44, `${fixed.length} meshes`);
  // Thirty-odd figures, the benches, the kit: the figures' clothes, skin and
  // plastic are one material with a colour per vertex, in a mesh per
  // stretch of sideline so that what is out of view is culled.
  const sideline = meshes.filter(m => m.name === 'stadium:sideline' && m.visible);
  assert.ok(sideline.length <= 18, `${sideline.length} sideline meshes`);
  const matte = sideline.filter(m => m.material.vertexColors);
  assert.ok(matte.length >= 6 && matte.length <= 14, `${matte.length} stretches`);
  const colour = matte.reduce((a, b) => (a.geometry.index.count > b.geometry.index.count ? a : b)).geometry.attributes.color, seen = new Set();
  for (let i = 0; i < colour.count; i += 97) seen.add([colour.getX(i), colour.getY(i), colour.getZ(i)].map(v => v.toFixed(3)).join());
  assert.ok(seen.size >= 6, `shirts, trousers, skin and shoes keep their colours (${seen.size} of them)`);
  assert.ok(matte.reduce((n, m) => n + m.geometry.index.count / 3, 0) > 70000, 'and they hold nearly all the triangles');
  assert.ok(THREE.ShaderLib.standard.fragmentShader.includes(MATTE_GLOW), 'its glow is patched in where three reads the emissive map');
  // The chain crew moves, one mesh a man.
  assert.equal(meshes.filter(m => m.name === 'stadium:chain').length, 3);
  for (const m of sideline) assert.ok(m.receiveShadow);
  // From across the field each stretch is its coarse copy, a third of it or less.
  const camera = new THREE.PerspectiveCamera(46, 16 / 9, 0.1, 1000), triangles = list => list.reduce((n, m) => n + m.geometry.index.count / 3, 0);
  camera.position.set(0, 60, 80);
  camera.updateMatrixWorld();
  house.update({ phase: 'presnap' }, 1 / 60, false, camera);
  const far = meshes.filter(m => m.name === 'stadium:sideline' && m.visible && m.material.vertexColors && !matte.includes(m));
  assert.ok(far.length >= 6 && triangles(far) * 3 < triangles(matte), `${triangles(far)} of ${triangles(matte)} triangles`);
});

cameraTest('a comeback won: confetti falls for twenty seconds, and the house stays on its feet', async () => {
  const { Confetti, CONFETTI_PATCH } = await import('../dist/js/env/debris.js');
  const { STADIUM, buildStadium } = envModules.stadium;
  // The paper is three's own points material, patched: the lines the patches hang on are still there.
  const points = THREE.ShaderLib.points;
  for (const line of CONFETTI_PATCH.vertex) assert.ok(points.vertexShader.includes(line), line);
  for (const line of CONFETTI_PATCH.fragment) assert.ok(points.fragmentShader.includes(line), line);
  const scene = new THREE.Scene(), confetti = new Confetti(scene);
  assert.equal(scene.children.length, 0, 'nothing is built until the first win');
  assert.doesNotThrow(() => { confetti.update(0.1); confetti.stop(); });
  confetti.fire();
  assert.ok(confetti.points.visible && confetti.falling);
  const shader = { uniforms: {}, vertexShader: points.vertexShader, fragmentShader: points.fragmentShader };
  confetti.points.material.onBeforeCompile(shader);
  assert.equal(shader.uniforms.confettiClock, confetti.clock, 'the pieces fall by one clock, in the shader');
  assert.ok(shader.vertexShader.includes('confettiOut < 0.5 ) gl_Position') && shader.fragmentShader.includes('discard'));
  // Every piece starts under the roof, and is on the grass before the paper is put away.
  const at = confetti.points.geometry.attributes.position, piece = confetti.points.geometry.attributes.piece;
  let last = 0;
  for (let i = 0; i < at.count; i++) {
    assert.ok(at.getY(i) > 1 && at.getY(i) < STADIUM.canopy.y - 2);
    last = Math.max(last, piece.getX(i) + at.getY(i) / piece.getY(i));
  }
  let seconds = 0;
  while (confetti.falling && seconds < 60) { confetti.update(0.1); seconds += 0.1; }
  assert.ok(seconds > last && seconds < last + 3, `put away as the last piece lands (${seconds.toFixed(1)} s, last down at ${last.toFixed(1)} s)`);
  assert.ok(!confetti.points.visible);
  confetti.fire();
  assert.equal(confetti.clock.value, 0, 'a second win starts the fall again');
  confetti.stop();
  assert.ok(!confetti.falling && !confetti.points.visible);

  // The house: up for a score, down again in a few seconds; after a win it stays up.
  const house = buildStadium(new THREE.MeshStandardMaterial());
  const play = (state, seconds) => { for (let t = 0; t < seconds; t += 1 / 30) { if (state.phase === 'dead') state.deadTime += 1 / 30; house.update(state, 1 / 30); } return house.cheer; };
  const idle = play({ phase: 'presnap', result: null, deadTime: 0 }, 3);
  assert.ok(idle < 0.2);
  const score = { phase: 'dead', deadTime: 0, result: { kind: 'touchdown', completed: true, firstDown: true, yards: 20 } };
  assert.ok(play(score, 1) > 0.7, 'a touchdown brings it to its feet');
  assert.ok(play(score, 14) < 0.2, 'and it sits again');
  house.celebrate(14);
  assert.ok(play(score, 5) > 0.95, 'a win keeps it up');
  assert.ok(play(score, 6) > 0.5);
  assert.ok(play(score, 8) < 0.2, 'until the party is over');
  house.celebrate(14);
  house.celebrate(0);
  assert.ok(play(score, 4) < 0.2, 'or the game is left');
  // Behind the title screen nothing is being played: a score left standing
  // (the simulation's clock has stopped there) does not keep the house up.
  const left = { phase: 'dead', deadTime: 0.5, result: { kind: 'touchdown', completed: true, firstDown: true, yards: 20 } };
  for (let t = 0; t < 1.5; t += 1 / 30) house.update(left, 1 / 30);
  assert.ok(house.cheer > 0.7);
  for (let t = 0; t < 6; t += 1 / 30) house.update(left, 1 / 30, true);
  assert.ok(house.cheer < 0.2, `in the menu the house sits (${house.cheer.toFixed(2)})`);
});

cameraTest('only the title and replay cameras have depth of field, focused beyond the subject', () => {
  const sim = new Simulation(7, { offense: 'mesh', coverage: 'cover3' });
  for (const mode of ['game', 'broadcast', 'all22']) {
    const { d } = director(mode);
    run(d, sim.snapshot(), 0.5);
    assert.equal(d.depthOfField({}), null, `${mode} stays sharp`);
  }
  const { d } = director('game');
  for (const options of [{ menu: true }, { replay: true }]) {
    run(d, sim.snapshot(), 1, options);
    const dof = d.depthOfField(options), subject = d.position.distanceTo(d.subject);
    assert.ok(dof.focus > subject + 3, 'the subject and the players around it are in focus');
    assert.ok(dof.range > 20 && dof.blur > 0 && dof.blur <= 12);
  }
});

test('the stadium is lettered with the game\'s own wordmark, in the interface\'s typeface', async () => {
  const { readFile } = await import('node:fs/promises');
  const { CLUB, FONT, lettering, fitText, whenLettered } = await import('../dist/js/env/club.js');
  const page = await readFile(new URL('../dist/index.html', import.meta.url), 'utf8');
  const wordmark = page.match(/class="wordmark">([^<]+)</)[1];
  assert.equal(CLUB.name, wordmark.toUpperCase(), 'the club has no name of its own');
  const css = await readFile(new URL('../dist/style.css', import.meta.url), 'utf8');
  const face = FONT.split(',')[0].replaceAll('"', '').trim();
  assert.ok(new RegExp(`font-family: '${face}'[^}]*src: url`).test(css), `${face} is vendored`);
  assert.ok(lettering(40) === `400 52px ${FONT}`);
  // Nothing but that name and football's own words is painted on a sign or the field.
  for (const file of ['stadium.js', 'field.js']) {
    const source = await readFile(new URL('../dist/js/env/' + file, import.meta.url), 'utf8');
    const painted = [...source.matchAll(/(?:fillText|fitText)\(c?,?\s*'([A-Z][A-Z' ]+)'/g)].map(m => m[1]);
    for (const text of painted) assert.ok(['NAVY', 'WHITE'].includes(text), `${file} paints "${text}"`);
  }
  // Without a page there is nothing to wait for, and text wider than its box is squeezed into it.
  assert.doesNotThrow(() => whenLettered(() => assert.fail('no fonts to load')));
  const calls = [];
  const c = { measureText: () => ({ width: 400 }), save() {}, restore() {}, translate(x, y) { calls.push(['at', x, y]); }, scale(x, y) { calls.push(['scale', x, y]); }, fillText(t) { calls.push(['fill', t]); }, strokeText(t) { calls.push(['stroke', t]); } };
  fitText(c, 'FIRST DOWN', 10, 20, 100, true);
  assert.deepEqual(calls, [['at', 10, 20], ['scale', 0.25, 1], ['stroke', 'FIRST DOWN'], ['fill', 'FIRST DOWN']]);
});
