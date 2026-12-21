import * as THREE from '../../vendor/three.module.js';
import { WEAR_DOMAIN } from './field.js';

// A record of play in the grass: cleat scuffs where players plant and cut,
// a skid where a tackle takes a man down, a smaller mark where a diving
// tackler or the ball lands. They are stamped into a small two-channel map
// over the main field (the turf's wear domain, an eighth of a yard per
// texel): red is grass torn and flattened, green is soil showing. The turf
// shader reads it once (Balanced and up). A stamp adds to what is there as
// coverage does, never past full, so a spot stamped over and over saturates
// instead of turning to mud, and each stamp is light: the line of scrimmage
// reads as worked after a few reps, not as a ploughed field after many.
//
// Marks are made in live play only: a replay, the title screen and a paused
// game show what has already happened and add nothing. The map is cleared
// for a new session, a comeback and a change of venue.

const SIZE = { x: 512, z: 1056 };
const MAX_STAMPS = 64;

const STAMP_VERTEX = /* glsl */`
attribute vec4 stampAt;     // centre (x, simulation z) and half-axis along the mark, yards
attribute vec4 stampLook;   // half-width (yd), torn, soil, streaks (0 round .. 1 skid)
uniform vec4 stampDomain;   // x0, z0, 1 / width, 1 / length
varying vec2 vLocal;
varying vec2 vHalf;
varying vec2 vWorld;
varying vec3 vLook;
void main() {
  float axis = length(stampAt.zw);
  vec2 along = axis > 1e-4 ? stampAt.zw / axis : vec2(1.0, 0.0), across = vec2(-along.y, along.x);
  vHalf = vec2(max(axis, stampLook.x), stampLook.x);
  vLocal = position.xy * vHalf;
  vWorld = stampAt.xy + along * vLocal.x + across * vLocal.y;
  vLook = stampLook.yzw;
  gl_Position = vec4((vWorld - stampDomain.xy) * stampDomain.zw * 2.0 - 1.0, 0.0, 1.0);
}`;

const STAMP_FRAGMENT = /* glsl */`
varying vec2 vLocal;
varying vec2 vHalf;
varying vec2 vWorld;
varying vec3 vLook;
float stampHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  // A capsule with a soft edge, broken up per texel, and for a skid torn in
  // streaks along its length.
  float reach = max(abs(vLocal.x) - (vHalf.x - vHalf.y), 0.0);
  float d = length(vec2(reach, vLocal.y)) / max(vHalf.y, 1e-3);
  float cover = 1.0 - smoothstep(0.3, 1.0, d);
  cover *= 0.55 + 0.45 * stampHash(floor(vWorld * 8.0));
  cover *= mix(1.0, 0.35 + 0.65 * stampHash(vec2(floor(vLocal.y * 14.0), floor(vHalf.x * 31.0))), vLook.z);
  gl_FragColor = vec4(vLook.x * cover, vLook.y * cover, 0.0, 1.0);
}`;

export class TurfMarks {
  constructor(renderer) {
    this.renderer = renderer;
    this.target = new THREE.WebGLRenderTarget(SIZE.x, SIZE.z, {
      format: THREE.RGFormat, type: THREE.UnsignedByteType, depthBuffer: false,
      generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping,
    });
    this.target.texture.name = 'turf-marks';
    this.texture = this.target.texture;
    const geometry = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(2, 2);
    geometry.index = quad.index;
    geometry.setAttribute('position', quad.attributes.position);
    this.at = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STAMPS * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.look = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STAMPS * 4), 4).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('stampAt', this.at);
    geometry.setAttribute('stampLook', this.look);
    const D = WEAR_DOMAIN;
    const material = new THREE.ShaderMaterial({
      vertexShader: STAMP_VERTEX, fragmentShader: STAMP_FRAGMENT,
      uniforms: { stampDomain: { value: new THREE.Vector4(D.x0, D.z0, 1 / (D.x1 - D.x0), 1 / (D.z1 - D.z0)) } },
      // new = old + stamp * (1 - old): coverage, saturating at full.
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneMinusDstColorFactor, blendDst: THREE.OneFactor,
      depthTest: false, depthWrite: false,
    });
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.scene = new THREE.Scene();
    this.scene.add(this.mesh);
    this.camera = new THREE.Camera();
    // Off on Performance, whose turf does not read the map.
    this.enabled = true;
    this.memory = null;    // what the last frame of live play looked like (stampPlay)
    this.count = 0;        // stamps waiting to be drawn
    this.wait = 0;         // seconds the oldest of them has waited
    this.stamped = 0;      // stamps made since the last clear
    this.blank = false;    // the target needs clearing before it is drawn into
    this.clear();
  }

  // A mark centred at (x, z), simulation yards, `length` yd long along the
  // direction (dx, dz) and `width` yd across; `torn` and `soil` 0..1, `streaks`
  // 0 for a round scuff to 1 for a skid torn along its length.
  stamp(x, z, dx, dz, length, width, torn, soil, streaks = 0) {
    if (this.count >= MAX_STAMPS) return false;
    const D = WEAR_DOMAIN;
    if (x < D.x0 || x > D.x1 || z < D.z0 || z > D.z1) return false;
    const n = Math.hypot(dx, dz) || 1, half = Math.max(length, width) / 2, i = this.count++;
    this.at.array.set([x, z, dx / n * half, dz / n * half], i * 4);
    this.look.array.set([width / 2, torn, soil, streaks], i * 4);
    this.stamped++;
    return true;
  }

  // Every frame, with the state the picture shows: only live play leaves
  // marks. Out of it (a replay, the menu, a lower tier) the memory goes, so
  // coming back nothing already on the field counts as new.
  observe(state, live) {
    this.memory = live && this.enabled ? stampPlay(this, this.memory, state) : null;
  }

  // Draws the waiting stamps into the map (clearing it first if asked). They
  // are gathered for a few frames: one draw and one mipmap rebuild for a
  // burst of cuts at the snap, not one a frame, and a mark that shows a
  // tenth of a second late is not seen to.
  flush(dt = 0) {
    if (this.count) this.wait += dt;
    if (!this.blank && (!this.count || (this.wait < 0.15 && this.count < MAX_STAMPS / 2))) return;
    const r = this.renderer, previous = r.getRenderTarget(), autoClear = r.autoClear;
    r.setRenderTarget(this.target);
    if (this.blank) {
      const color = r.getClearColor(new THREE.Color()), alpha = r.getClearAlpha();
      r.setClearColor(0x000000, 0);
      r.clear(true, false, false);
      r.setClearColor(color, alpha);
      this.blank = false;
    }
    // Rendered even with nothing to stamp after a clear: render() is what
    // rebuilds the mipmaps, and the far field reads those.
    this.mesh.visible = this.count > 0;
    this.mesh.geometry.instanceCount = this.count;
    this.at.needsUpdate = this.look.needsUpdate = true;
    r.autoClear = false;
    r.render(this.scene, this.camera);
    r.autoClear = autoClear;
    r.setRenderTarget(previous);
    this.count = 0;
    this.wait = 0;
  }

  // A fresh field.
  clear() {
    this.count = 0;
    this.wait = 0;
    this.stamped = 0;
    this.memory = null;
    this.blank = true;
  }

  dispose() {
    this.target.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

// The marks one frame of live play leaves, from the simulation's snapshots.
// A player whose velocity changes hard (a start, a plant, a cut) scuffs the
// grass about once per 3 yd/s of change beyond what a stride does, so the
// linemen driving off the ball work the line of scrimmage and route breaks
// leave cuts. A new tackle skids along the carrier's path and the tackler
// lands beside it; a tackler who left his feet and missed lands short of the
// runner; the ball coming down leaves a small mark. The clock is the
// simulation's, not the frame's, so the marks do not depend on the frame
// rate. Returns the memory for the next frame (null: none yet).
export const SCUFF = { threshold: 12, step: 3 };
const DIVE_GAP = 1.0;   // athletes/tackle.js: a miss from farther than this was a dive
export function stampPlay(marks, memory, state) {
  const clock = state.time + (state.deadTime || 0), misses = state.misses || [];
  const now = {
    clock, tackle: state.tackle ? state.tackle.at : null, ballY: state.ball?.y || 0,
    miss: misses.length ? misses[misses.length - 1].at : -1, players: new Map(),
  };
  for (const p of state.players) now.players.set(p.id, { vx: p.vx, vz: p.vz, push: 0 });
  // A first look, or a new rep (its clock starts again): what is on the
  // field already is not new. Paused (or no step since the last frame):
  // nothing has happened.
  if (!memory || clock < memory.clock) return now;
  const dt = clock - memory.clock;
  if (dt <= 0) return memory;
  const moving = state.phase !== 'presnap' && state.phase !== 'dead';
  for (const p of state.players) {
    const last = memory.players.get(p.id), m = now.players.get(p.id);
    if (!last || !moving) continue;
    const ax = (p.vx - last.vx) / dt, az = (p.vz - last.vz) / dt, a = Math.hypot(ax, az);
    m.push = last.push + Math.max(0, a - SCUFF.threshold) * dt;
    if (m.push < SCUFF.step) continue;
    m.push -= SCUFF.step;
    // The plant foot drives against the change and slides a little along it.
    const k = Math.min(1, (a - SCUFF.threshold) / 30);
    marks.stamp(p.x, p.z, ax, az, 0.5 + 0.3 * k, 0.3 + 0.1 * k, 0.4 + 0.3 * k, 0.1 + 0.15 * k, 0.5);
  }
  const byId = id => state.players.find(p => p.id === id);
  const tackle = state.tackle, carrier = tackle && now.tackle !== memory.tackle && state.phase !== 'presnap' ? byId(tackle.carrier) : null;
  if (carrier) {
    const speed = Math.hypot(carrier.vx, carrier.vz), tackler = byId(tackle.tackler);
    const dx = speed > 0.3 ? carrier.vx / speed : 0, dz = speed > 0.3 ? carrier.vz / speed : 1;
    const length = 0.8 + 0.25 * Math.min(speed, 8);
    marks.stamp(carrier.x + dx * length * 0.5, carrier.z + dz * length * 0.5, dx, dz, length, 0.7, 0.85, 0.55, 1);
    if (tackler) marks.stamp(tackler.x + dx * 0.6, tackler.z + dz * 0.6, dx, dz, 1.0, 0.6, 0.6, 0.35, 0.7);
  }
  for (const miss of misses) {
    if (miss.at <= memory.miss || Math.hypot(miss.dx, miss.dz) <= DIVE_GAP) continue;
    const diver = byId(miss.tackler), speed = Math.hypot(miss.dvx, miss.dvz);
    if (!diver || speed < 0.5) continue;
    const dx = miss.dvx / speed, dz = miss.dvz / speed;
    marks.stamp(diver.x + dx * 1.1, diver.z + dz * 1.1, dx, dz, 1.1, 0.55, 0.55, 0.3, 0.7);
  }
  if (memory.ballY > 0.45 && now.ballY <= 0.45 && !state.carrier && (state.phase === 'dead' || state.phase === 'air')) {
    marks.stamp(state.ball.x, state.ball.z, 1, 0, 0.4, 0.35, 0.4, 0.25, 0);
  }
  return now;
}
