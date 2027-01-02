import * as THREE from '../vendor/three.module.js';
import { GRAVITY } from './sim.js';
import { smoothstep } from './athletes/math.js';
import { Squad, Rig, createGeometries, HIDDEN, HERO, LENS } from './athletes/rig.js';
import { setCharacterLight } from './athletes/skin.js';
import { Animator } from './athletes/motion.js';
import { createMaterials, helmetTexture } from './athletes/uniform.js';
import { Football } from './athletes/ball.js';
import { Markers } from './athletes/markers.js';
import { tackleContext, inferTackle, contactThreats, recentMiss } from './athletes/tackle.js';
import { handoffMesh } from './athletes/ballskills.js';
import { Wear } from './athletes/wear.js';
import { OFFICIALS, Crew, signalPose, waitPose } from './athletes/officials.js';

// Everything that moves: the athletes, the ball, the control indicator and
// the contact shadows. Scene units are yards; simulation +z maps to scene -z.
// The layer builds the whole squad once (everybody on either side who can
// come on: defense.js fullSquad) and draws only the players in this frame's
// state, so a change of personnel needs no new rigs. On offense a state's id
// is a position and its `man` is who plays it (plays.js BENCH): seat() points
// the position at his rig.
//
// Interface (plan section 3.5):
//   new Athletes(scene, players, {camera})  players = the squad (id, team, role, number, speed)
//   setQuality(profile)
//   update(state, dt, {menu, replay, height}) -> the controlled player's snapshot
// update() poses every rig, the ball, the indicator and the shadows, and leaves
// their world matrices and instance buffers ready for renderer.render().
// Level of detail by size on screen: an athlete less than LOD_PIXELS tall
// (drawing-buffer pixels, per graphics tier) is drawn from the reduced
// meshes, and from the full ones again once he is LOD_BAND taller than that.
// Under about 130 px the two can hardly be told apart (a glove, a cuff), so
// every tier uses the reduced level for most of the field; the broadcast camera's
// long lens keeps its players large, and so detailed. A man changing level
// fades from one to the other over LOD_FADE seconds (a dither, skin.js) instead
// of popping. FIGURE is a player's height (yards) for the projection.
export const LOD_PIXELS = { performance: 125, balanced: 120, high: 130, ultra: 150 };
const LENS_CLEAR = 0.9;   // yards from the lens to the middle of a man
const LOD_BAND = 0.1, LOD_FADE = 0.25, FIGURE = 2.1;
// Fingers and close-ups go by distance (yards) seen through the game
// camera's lens (REFERENCE_FOV); a longer lens brings them nearer.
const REFERENCE_FOV = 46;
// The close-up level: on the tiers that have it (profile.hero, yards from the
// camera) the nearest few athletes inside that distance are drawn from finer
// bodies of their own. A man keeps his until he is HERO_BAND further out. His
// mesh is baked the first time he comes within HERO_AHEAD of the distance (a
// bake takes some tens of milliseconds, so they are HERO_SPACING frames
// apart), and the HERO_KEEP most recently used are kept.
export const HERO_MAX = 6;
const HERO_BAND = 1.5, HERO_AHEAD = 2, HERO_KEEP = 12, HERO_SPACING = 4;
// Close-ups are baked off the frame, in the browser's idle time (within
// BAKE_WAIT ms at the latest); the men nearest the ball at the snap are baked
// at the first presnap, before anyone needs them. Without idle callbacks
// (Node) a bake runs in the frame, HERO_SPACING frames apart.
const PREBAKE = ['R', 'C', 'LG', 'RG'], BAKE_WAIT = 400;
// Highest ball (yards) a player reaches for: a leaping two-hand catch.
const CATCH_TOP = 2.6;

// How much more of the environment a helmet reflects than the rest of the scene.
export const HELMET_REFLECTION = 1.6;

export class Athletes {
  // options.camera: the scene camera, for the distance level of detail
  // (without it the controlled player stands in for the camera);
  // options.quality: the graphics profile it starts with; options.officials:
  // whether the crew in stripes is built (it shows only in a match).
  constructor(scene, squad, options = {}) {
    const players = options.officials ? [...squad, ...OFFICIALS] : squad;
    this.crew = options.officials ? new Crew(OFFICIALS) : null;
    this.scene = scene;
    this.camera = options.camera || null;
    this.handheld = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 900;
    this.fixedAtlas = options.atlasScale !== undefined;
    // (Painted before the first frame: setQuality may change its size first.)
    this.materials = createMaterials(players, { atlasScale: options.atlasScale ?? this.atlasScale(options.quality), defer: true, manager: options.manager });
    const geometry = createGeometries(), low = createGeometries({ low: true });
    this.squad = new Squad(scene, players.length, this.materials);
    this.group = this.squad.group;
    this.rigs = new Map();
    this.rigList = [];
    this.animators = new Map();
    const atlas = this.materials.atlas;
    players.forEach((spec, i) => {
      const away = spec.team === 'defense';
      const cell = { offset: atlas.offsets.get(spec.id), scale: atlas.scale, white: atlas.white, faces: atlas.faces, shared: away ? atlas.sharedAway : atlas.shared, shell: away ? 1 : 0 };
      const rig = new Rig(this.squad, spec, i, geometry, cell, low);
      this.rigs.set(spec.id, rig);
      this.rigList[i] = rig;
      this.animators.set(spec.id, new Animator(rig, spec));
    });
    this.squad.finish();
    for (const g of [...Object.values(geometry), ...Object.values(low)]) g.dispose();
    this.index = new Map(players.map((spec, i) => [spec.id, i]));
    this.seats = new Map(players.map((spec, i) => [spec.id, { index: i, rig: this.rigList[i], animator: this.animators.get(spec.id) }]));
    this.levels = new Uint8Array(players.length);
    this.lodPixels = 0;
    this.low = new Uint8Array(players.length);
    this.fade = new Float32Array(players.length);
    this.lastX = new Float32Array(players.length); this.lastZ = new Float32Array(players.length);
    this.lastEye = null; this.lastFov = 0;
    this.heroDistance = 0;
    this.heroGeometry = null;
    this.heroUsed = new Float64Array(players.length);
    this.frame = 0;
    this.lastBake = -Infinity;
    this.bakes = new Set();   // athletes waiting for their close-up body, nearest first
    this.idle = 0;
    this.prebaked = false;
    this.ball = new Football(this.group, this.materials);
    this.markers = new Markers(this.group, players.length);
    this.qbId = players.find(p => p.role === 'qb')?.id ?? 'QB';
    this.wear = new Wear(this.squad, this.rigList, players, this.qbId);
    this.lastClock = null;
    this.time = 0;
    this.byId = new Map();
    this.ballScene = new THREE.Vector3();
    this.tackleCache = {}; this.tackleMemo = {}; this.threats = new Map();
  }

  // Who plays each position in this state: a position's rig, animator and
  // index are its man's.
  seat(state) {
    for (const p of state.players) {
      const seat = this.seats.get(p.man ?? p.id);
      if (!seat || this.index.get(p.id) === seat.index) continue;
      this.index.set(p.id, seat.index); this.rigs.set(p.id, seat.rig); this.animators.set(p.id, seat.animator);
    }
  }

  setQuality(profile) {
    // Small parts (towels, tape, belts, chin straps) are skipped on the lowest tier.
    this.squad.setDetail(profile.detail !== false);
    this.squad.setFabric(profile.detail !== false);
    this.squad.setShadows(profile.shadow !== 0);
    this.markers.setQuality(profile);
    this.lodPixels = LOD_PIXELS[profile.id] ?? 0;
    this.heroDistance = profile.hero || 0;
    this.squad.warmFades();
    if (!this.heroDistance) {
      for (const i of [...this.squad.hero.keys()]) this.squad.removeHero(i);
      this.bakes.clear(); this.prebaked = false;
    }
    if (!this.fixedAtlas) this.setAtlas(this.atlasScale(profile));
  }

  // The jersey atlas: 4096 px on High and Ultra, where close-ups show it;
  // 2048 px on the lower tiers and on phones and tablets.
  atlasScale(profile) {
    return !this.handheld && (profile?.id === 'high' || profile?.id === 'ultra') ? 2 : 1;
  }

  setAtlas(px) {
    const atlas = this.materials.atlas;
    if (atlas.px === px) return;
    const old = atlas.texture, texture = atlas.repaint(px);
    for (const material of this.squad.variants('body')) { material.map = texture; material.needsUpdate = true; }
    old.dispose();
  }

  // Dressed for a match (the stadium: the club in navy, the visitors in white
  // and crimson) or for practice (all of them the club's).
  setGame(game) {
    this.game = !!game;
    if (this.crew) this.crew.placed = false;
    this.materials.atlas.dress(game);
    const shells = helmetTexture(game);
    for (const helmet of this.squad.variants('helmet')) if (helmet.map !== shells) { helmet.map = shells; helmet.needsUpdate = true; }
  }

  // The lighting preset's fill, bounce and rim for the players (env/lighting.js).
  setLighting(preset) {
    setCharacterLight(preset?.athletes || null);
    this.squad.warmFades();
  }

  // A helmet's clear coat mirrors the sky, the stands and the lamps more
  // strongly than the scene's general level (three.js applies a material's
  // own intensity only to a map the material holds itself).
  setEnvironment(texture, preset) {
    for (const helmet of this.squad.variants('helmet')) {
      helmet.envMap = texture || null;
      helmet.envMapIntensity = (preset?.environment?.intensity ?? 1) * HELMET_REFLECTION;
    }
    this.squad.warmFades();
  }

  // The camera's lens: tan of half its field of view, and how much nearer
  // than through the game camera's lens a man looks.
  // (One object, refilled: this runs twice a frame.)
  lens() {
    const lens = this.lensState ||= { fov: 0, tan: 0, scale: 0 };
    lens.fov = this.camera?.fov ?? REFERENCE_FOV;
    lens.tan = Math.tan(lens.fov * Math.PI / 360);
    lens.scale = lens.tan / Math.tan(REFERENCE_FOV * Math.PI / 360);
    return lens;
  }

  // Full or reduced meshes per athlete, by his height on screen, cross-faded
  // over LOD_FADE; close-ups for the nearest; an athlete who is not in the
  // state is hidden. height: the drawing buffer's (px); dt: real seconds.
  chooseLevels(state, controlled, height = 0, dt = 0) {
    const eye = this.camera?.position, lens = this.lens();
    const near = eye ? this.heroDistance : 0, perYard = FIGURE * (height || 720) / (2 * lens.tan);
    const levels = this.levels, here = this.here ||= new Uint8Array(levels.length), close = this.close ||= [];
    const fresh = this.fresh ||= new Uint8Array(levels.length);
    close.length = 0;
    here.fill(0); fresh.fill(0);
    const cast = this.cast(state);
    for (const p of cast) { const i = this.index.get(p.id); if (i !== undefined) here[i] = 1; }
    for (let i = 0; i < levels.length; i++) if (!here[i]) levels[i] = HIDDEN; else if (levels[i] === HIDDEN) { levels[i] = 0; fresh[i] = 1; }
    // A new shot (a cut, a change of lens) starts with everybody at his level.
    const cut = !eye || !this.lastEye || this.lastEye.distanceToSquared(eye) > 9 || Math.abs(lens.fov - this.lastFov) > 8;
    for (const p of cast) {
      const i = this.index.get(p.id);
      if (i === undefined) continue;
      const d = eye ? Math.hypot(p.x - eye.x, 1.1 - eye.y, -p.z - eye.z) : Math.hypot(p.x - controlled.x, p.z - controlled.z) + 11;
      const was = levels[i];
      this.low[i] = this.lodPixels > 0 && perYard / d < this.lodPixels * (this.low[i] ? 1 + LOD_BAND : 1) ? 1 : 0;
      // Nobody walks through the lens: a man whose body it touches is not drawn.
      if (eye && eye.y < 2.6 && Math.hypot(p.x - eye.x, Math.max(0, eye.y - 1.9), -p.z - eye.z) < LENS_CLEAR) { levels[i] = LENS; continue; }
      levels[i] = this.low[i];
      if (near > 0 && d * lens.scale < near + HERO_AHEAD) close.push([d * lens.scale, i, was === HERO]);
    }
    if (near > 0) this.chooseHeroes(close, near);
    for (const p of cast) {
      const i = this.index.get(p.id);
      if (i === undefined) continue;
      // Nobody fades into a close-up, onto the field, or across a jump of
      // the simulation (a new rep).
      const target = levels[i] === HERO ? 0 : this.low[i], jump = Math.hypot(p.x - this.lastX[i], p.z - this.lastZ[i]) > 2;
      if (levels[i] === HERO || cut || fresh[i] || jump || !(dt > 0)) this.fade[i] = target;
      else this.fade[i] += Math.max(-dt / LOD_FADE, Math.min(dt / LOD_FADE, target - this.fade[i]));
      if (levels[i] < HIDDEN) levels[i] = this.fade[i] >= 0.5 ? 1 : 0;
      this.lastX[i] = p.x; this.lastZ[i] = p.z;
    }
    if (eye) { (this.lastEye ||= new THREE.Vector3()).copy(eye); this.lastFov = lens.fov; }
    this.squad.setLevels(levels, this.fade);
  }

  // The nearest athletes inside the close-up distance take the HERO level
  // (the squad draws a man from his full mesh until his close-up one exists).
  chooseHeroes(close, near) {
    close.sort((a, b) => a[0] - b[0]);
    this.frame++;
    let heroes = 0;
    for (const [d, i, was] of close) {
      if (heroes < HERO_MAX && d < (was ? near + HERO_BAND : near)) { this.levels[i] = HERO; heroes++; }
      if (this.squad.hero.has(i)) this.heroUsed[i] = this.frame;
      else this.bakes.add(i);
    }
    this.drainBakes();
    if (this.squad.hero.size > HERO_KEEP) {
      let stale = -1;
      for (const i of this.squad.hero.keys()) if (this.levels[i] !== HERO && (stale < 0 || this.heroUsed[i] < this.heroUsed[stale])) stale = i;
      if (stale >= 0) this.squad.removeHero(stale);
    }
  }

  // height: the drawing buffer's height (px), for the level of detail.
  update(state, dt, { menu = false, replay = false, height = 0 } = {}) {
    this.materials.atlas.flush();
    this.seat(state);
    const ctx = this.frameContext(state, dt, menu);
    if (ctx.presnap && !menu && this.heroDistance > 0 && !this.prebaked) {
      this.prebaked = true;
      for (const id of [this.qbId, ...PREBAKE]) if (this.index.has(id) && !this.squad.hero.has(this.index.get(id))) this.bakes.add(this.index.get(id));
      this.drainBakes();
    }
    const eye = this.camera?.position, lens = this.lens();
    for (const p of state.players) {
      const anim = this.animators.get(p.id);
      if (!anim) continue;
      // Fingers are posed for the men near the camera (within about 24 yd
      // through the game camera's lens).
      if (eye) anim.rig.setFingers(Math.hypot(p.x - eye.x, 1.1 - eye.y, -p.z - eye.z) * lens.scale < (anim.rig.fingersOn ? 26 : 22));
      anim.rig.apply(anim.update(p, ctx), p.x, p.z, anim.yaw);
    }
    if (this.crew && this.game) this.workOfficials(state, ctx, menu, eye, lens);
    // Stains build up in live play only, never on the title screen or in a
    // replay; a new session (leaving the title screen) starts clean.
    if (this.inMenu && !menu) this.wear.reset();
    this.inMenu = menu;
    if (!menu && !replay) this.wear.update(state, this.index, ctx.dt);
    this.squad.commit();
    this.ball.update(ctx, this);
    const controlled = state.players.find(p => p.id === (state.carrier || state.selected)) || state.players[0];
    this.chooseLevels(state, controlled, height, ctx.realDt);
    this.markers.update(ctx, this, controlled, this.ball, menu);
    // Everything this module draws lives under one group; its world matrices
    // are current when update() returns, whatever the scene's auto-update.
    this.group.updateMatrixWorld(true);
    return controlled;
  }

  // Everybody drawn this frame: the players, and in a match the officials.
  cast(state) {
    if (!this.crew || !this.game) return state.players;
    const all = this.castList ||= [];
    all.length = 0;
    all.push(...state.players, ...this.crew.men);
    return all;
  }

  // The officials walk by the players' animator: for them the play is always
  // on (no stances, no tackles, nothing of a dead ball's posture but its ease).
  workOfficials(state, ctx, menu, eye, lens) {
    const own = Object.assign(this.crewContext ||= {}, ctx, { presnap: false, lining: false, dead: true, phase: 'dead', holderId: null, carrierId: null, tackle: null, miss: null, mesh: null, brace: 0 });
    for (const m of this.crew.update(state, ctx.dt, ctx.reset)) {
      const anim = this.animators.get(m.id);
      if (eye) anim.rig.setFingers(Math.hypot(m.x - eye.x, 1.1 - eye.y, -m.z - eye.z) * lens.scale < (anim.rig.fingersOn ? 26 : 22));
      const pose = anim.update(m, own);
      m.wait += ((state.phase === 'presnap' && !state.lining && m.speed < 0.3 ? 1 : 0) - m.wait) * (ctx.reset ? 1 : 1 - Math.exp(-4 * ctx.dt));
      waitPose(pose, m, anim.rig.dims, m.wait);
      signalPose(pose, m.signal, m, anim.rig.dims);
      anim.rig.apply(pose, m.x, m.z, anim.yaw);
    }
  }

  // Per-frame facts shared by every animator.
  frameContext(state, dt, menu) {
    // A hurry-up lineup (state.lining) is not the pre-snap stillness: the
    // dead ball carries on (the snapshot keeps its clocks and its tackle
    // running) while everybody runs to the line, and each man gets into his
    // stance as he arrives.
    const lining = !!state.lining, presnap = state.phase === 'presnap' && !lining;
    // Animation advances with simulation time so replays (half speed, paused,
    // scrubbed) stay in step with the recorded motion.
    const clock = (state.time || 0) + (state.deadTime || 0);
    let animDt = dt, reset = false;
    if (!presnap && !menu && this.lastClock !== null) {
      animDt = clock - this.lastClock;
      if (animDt < -1e-6 || animDt > 0.3) { reset = true; animDt = 0; }
    }
    this.lastClock = presnap ? null : clock;
    animDt = Math.max(0, Math.min(animDt, 0.1));
    this.time += animDt;

    this.byId.clear();
    for (const p of state.players) this.byId.set(p.id, p);
    const dead = state.phase === 'dead' || lining;
    let holderId = null;
    if (!presnap && !lining && state.phase !== 'air') {
      holderId = state.carrier || null;
      if (!holderId && dead) holderId = this.deadBallHolder(state);
    }
    const qb = this.byId.get(this.qbId);
    const b = state.ball;
    this.ballScene.set(b.x, b.y, -b.z);
    const pocket = holderId === this.qbId && state.phase === 'live' && !!qb && qb.z < (state.spot ?? 35) + 0.3;
    const ctx = {
      state, phase: state.phase, presnap, lining, dead, reset,
      dt: animDt, realDt: Math.max(0, Math.min(dt, 0.1)), time: this.time,
      deadTime: state.deadTime || 0, spot: state.spot ?? 35, ball: b, ballScene: this.ballScene,
      byId: this.byId, rigs: this.rigs, animators: this.animators,
      holderId, carrierId: state.carrier, qbId: this.qbId,
      // In a lineup the ball is back at the line, but the man who was tackled
      // with it gets up as he went down, the arm that had it still tucked.
      downedId: lining ? state.tackle?.carrier ?? null : null,
      pocket,
      // Linemen pass protect while the simulation's line protects the pocket
      // (never on a run play); otherwise they run block. A snapshot without
      // the field: while the quarterback holds the ball behind the line and
      // while a pass is in the air.
      protect: state.pocket ?? (pocket || state.phase === 'air'),
      // Where the ball was when a pass was caught (or a loose ball picked
      // up): the snapshot already puts it in his hands, the hands still have
      // to meet it there.
      catchFrom: (this.lastPhase === 'air' && state.phase !== 'air') || this.lastPhase === 'loose' ? this.ball.position.clone() : null,
      // A fumble on the turf this frame or the last (the ball he falls on).
      looseBall: state.phase === 'loose' || this.lastPhase === 'loose',
      clock,
    };
    // Seconds the ball has been in the air (a replay that jumps into the
    // flight has no release to count from: long enough).
    if (state.phase !== 'air') this.airSince = null;
    else if (this.lastPhase !== 'air') this.airSince = reset ? -Infinity : clock;
    else if (reset || this.airSince === null || this.airSince > clock) this.airSince = -Infinity;
    ctx.airTime = state.phase === 'air' ? clock - this.airSince : 0;
    this.lastPhase = state.phase;
    // The tackle in progress (tackle.js): from the snapshot, or worked out
    // from the actions for a simulation that does not publish it.
    const record = state.tackle !== undefined ? state.tackle : inferTackle(state, clock, this.byId, this.tackleMemo);
    // A fumble's pile: the ball came out of the tackled man's hands (it is
    // loose, or somebody else has fallen on it).
    const loose = !lining && !!record && (state.phase === 'loose' || (state.phase === 'dead' && state.carrier !== record.carrier));
    ctx.tackle = tackleContext(record, lining ? 'dead' : state.phase, clock, this.byId, this.tackleCache, loose);
    ctx.miss = holderId ? recentMiss(state, clock, holderId) : null;
    ctx.mesh = handoffMesh(ctx, this.qbId);
    ctx.threats = this.threats;
    ctx.brace = contactThreats(ctx, this.threats);
    this.anticipateCatches(ctx);
    return ctx;
  }

  // Bakes the next close-up body waiting: in an idle callback where there is
  // one, else in this frame if the last bake was HERO_SPACING frames ago.
  drainBakes() {
    if (!this.bakes.size || this.idle) return;
    if (typeof requestIdleCallback === 'function') {
      this.idle = requestIdleCallback(() => { this.idle = 0; this.bakeNext(); this.drainBakes(); }, { timeout: BAKE_WAIT });
    } else if (this.frame - this.lastBake >= HERO_SPACING) this.bakeNext();
  }

  bakeNext() {
    for (const i of this.bakes) {
      this.bakes.delete(i);
      if (this.disposed || !this.heroDistance || this.squad.hero.has(i)) continue;
      this.heroGeometry ||= createGeometries({ hero: true });
      this.squad.addHero(i, this.rigList[i].buildHero(this.heroGeometry));
      this.heroUsed[i] = this.lastBake = this.frame;
      return;
    }
  }

  // Scene-space point at the crown of player `id`'s helmet, wherever his
  // pose puts it (a crouched stance, a dive). Used for the receiver badges.
  helmetTop(id, out) {
    const rig = this.rigs.get(id);
    if (!rig) return null;
    // Head joint -> shell centre (0.115) -> crown (0.135, flattened), helmet scale 1.05.
    return out.copy(rig.world.head).setY(rig.world.head.y + 0.255);
  }

  // Read-only accessor for the floodlight shadows (env/floodshadow.js):
  // calls visit(world, dims) for every athlete in the last update, with his
  // joints as posed (rig.world) and his build. Returns true.
  eachSkeleton(visit) {
    for (const id of this.byId.keys()) {
      const rig = this.rigs.get(id);
      if (rig) visit(rig.world, rig.dims);
    }
    if (this.crew && this.game) for (const m of this.crew.men) { const rig = this.rigs.get(m.id); visit(rig.world, rig.dims); }
    return true;
  }

  // Removes this layer from the scene and frees its GPU resources (when the
  // skinned athletes replace it). Every geometry, material and texture under
  // the group belongs to this instance.
  dispose() {
    this.disposed = true;
    if (this.idle && typeof cancelIdleCallback === 'function') cancelIdleCallback(this.idle);
    this.bakes.clear();
    this.group.removeFromParent();
    const textures = new Set();
    this.group.traverse(o => {
      o.geometry?.dispose?.();
      for (const m of [].concat(o.material || [])) {
        for (const value of Object.values(m)) if (value?.isTexture) textures.add(value);
        m.dispose();
      }
    });
    for (const t of textures) t.dispose();
    this.squad.bones.texture.dispose();   // shader uniforms, not material properties
    this.materials.detail?.dispose();
    this.materials.folds?.dispose();
    this.materials.stain?.dispose();
    if (this.heroGeometry) for (const g of Object.values(this.heroGeometry)) g.dispose();
  }

  // After the whistle with no carrier (an interception) the simulation keeps
  // the ball, motionless, in a player's hands. A dropped or incomplete ball
  // is moving or on the turf, so nobody holds it.
  deadBallHolder(state) {
    const b = state.ball;
    if (b.y < 0.8 || Math.hypot(b.vx || 0, b.vy || 0, b.vz || 0) > 0.01) return null;
    let best = null, gap = 0.6;
    for (const p of state.players) {
      const d = Math.hypot(p.x - b.x, p.z - b.z);
      if (d < gap) { gap = d; best = p.id; }
    }
    return best;
  }

  // While the ball is in the air, every player it will pass within reach of
  // (about 1.3 yd, at a height his hands can get to) gets the point and time
  // of its closest approach, so his hands can reach for it early. Linemen and
  // anyone locked in a block do not reach.
  anticipateCatches(ctx) {
    const air = ctx.phase === 'air';
    for (const { animator: anim } of this.seats.values()) {
      if (ctx.presnap) anim.catchPoint = null;
      anim.reach = null;
    }
    if (air) this.findReaches(ctx);
    // How far each man's hands are out for the ball (0..1): up as it gets
    // close, and eased, so they neither appear on a ball the instant it is
    // thrown past him nor vanish when the flight ends.
    const ramp = smoothstep(0, 0.16, ctx.airTime), step = ctx.dt / 0.13;
    for (const { animator: anim } of this.seats.values()) {
      const r = anim.reach;
      if (r) anim.lastReach = r;
      const want = r ? (1 - smoothstep(0.12, 0.4, r.t)) * (1 - smoothstep(0.8, 1.3, r.dist)) * ramp : 0, now = anim.reachW || 0;
      anim.reachW = ctx.reset || ctx.presnap ? want : now + Math.max(-step, Math.min(step, want - now));
    }
  }

  findReaches(ctx) {
    const b = ctx.ball, vx = b.vx || 0, vy = b.vy || 0, vz = b.vz || 0;
    for (const [id, anim] of this.animators) {
      const role = anim.spec.role;
      if (id === this.qbId || role === 'ol') continue;
      const p = ctx.byId.get(id);
      if (!p || p.engaged != null || Math.hypot(p.x - b.x, p.z - b.z) > 30) continue;
      let best = null;
      for (let t = 0; t <= 1.6; t += 1 / 60) {
        const y = b.y + vy * t - 0.5 * GRAVITY * t * t;
        if (y < 0.3) break;
        if (y > CATCH_TOP) continue;
        const bx = b.x + vx * t, bz = b.z + vz * t;
        const d = Math.hypot(bx - (p.x + (p.vx || 0) * t), bz - (p.z + (p.vz || 0) * t));
        if (!best || d < best.dist) best = { t, dist: d, x: bx, y, z: bz };
      }
      if (!best || best.dist > 1.3) continue;
      // The hands meet the ball out along its incoming path (relative to the
      // runner), not at the body: back off 0.42 yd from the closest approach.
      const rx = vx - (p.vx || 0), ry = vy - GRAVITY * best.t, rz = vz - (p.vz || 0), rl = Math.hypot(rx, ry, rz) || 1;
      const back = 0.42;
      const point = new THREE.Vector3(
        best.x - (p.vx || 0) * best.t - rx / rl * back,
        Math.max(0.45, best.y - ry / rl * back),
        -(best.z - (p.vz || 0) * best.t - rz / rl * back),
      );
      anim.reach = { point, t: best.t, dist: best.dist };
      if (best.t < 0.3 && best.dist < 1.3) anim.catchPoint = point.clone();
    }
  }
}
