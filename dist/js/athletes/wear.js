import * as THREE from '../../vendor/three.module.js';
import { hashString } from './math.js';

// Wear: grass stains, dirt and sweat that build up over a session. Every
// athlete keeps sixteen numbers in the last, spare matrix of his row of the
// bone texture (rig.js BONE_STRIDE), so they ride in the upload that already
// happens every frame: how worn each region of his uniform is, how much of
// it is mud rather than grass, how much he sweats, the height of his knees
// in the bind pose (the shader finds the knee region by it) and his level of
// detail cross-fade (athletes.js). skin.js reads them in the body's vertex
// shader and lays a stain over the cloth, broken up by a tiling noise.
//
// It builds up only in live play, from the parts of the body that touch the
// turf: knees and elbows, hands down in a stance, the hips, seat, chest and
// back of a man on the ground. A replay or the title screen never adds to it,
// so a replay looks the same at any speed and in either direction, and a new
// session starts with clean uniforms. The quarterback stays clean.
export const WEAR = {
  kneeL: 0, kneeR: 1, thighL: 2, thighR: 3, seat: 4, hipL: 5, hipR: 6, gloves: 7,
  front: 8, back: 9, elbowL: 10, elbowR: 11, mud: 12, sweat: 13, knee: 14, fade: 15,
};
// No region is ever more than this much covered.
export const WEAR_CAP = 0.7;
// Height (yards) under which a joint is on the turf (for a hand, the middle
// of the palm: knuckles down in a stance), and the wear per second on the
// turf of each kind of contact. The moment of touching down counts as
// SMEAR seconds more: a dive or a tackle leaves its mark at once.
const GROUND = { knee: 0.13, elbow: 0.12, palm: 0.16, pelvis: 0.3, chest: 0.4 };
const RATE = { knee: 0.3, elbow: 0.3, hand: 0.015, body: 0.09 };
const SMEAR = 0.4;
const _f = new THREE.Vector3(), _l = new THREE.Vector3();

export class Wear {
  // squad: rig.js Squad (its bone texture), rigs: the athletes' rigs by squad
  // index, players: the squad's specs.
  constructor(squad, rigs, players, qbId) {
    this.data = squad.bones.data;
    this.stride = squad.bones.stride;
    this.rigs = rigs;
    this.clean = players.map(p => p.id === qbId);
    // Linemen grind in the dirt; the others mostly pick up grass.
    this.mud = players.map(p => { const h = hashString(p.id + ':mud'); return ['ol', 'dl'].includes(p.role) ? 0.35 + 0.4 * h : 0.1 + 0.3 * h; });
    this.touching = new Uint8Array(players.length * 8);
    rigs.forEach((rig, i) => this.row(i).fill(0));
    this.reset();
  }

  // The sixteen numbers of athlete i.
  row(i) {
    const at = (i * this.stride + this.stride - 1) * 16;
    return this.data.subarray(at, at + 16);
  }

  // Clean uniforms (a new session).
  reset() {
    this.rigs.forEach((rig, i) => {
      const w = this.row(i), fade = w[WEAR.fade];
      w.fill(0);
      w[WEAR.mud] = this.mud[i];
      w[WEAR.knee] = rig.kneeHeight;
      w[WEAR.fade] = fade;
    });
    this.touching.fill(0);
  }

  // One frame of live play: dt is simulation time (zero while it stands still).
  // (No closures or temporaries: this runs for every man every frame.)
  update(state, index, dt) {
    if (!(dt > 0)) return;
    for (const p of state.players) {
      const i = index.get(p.id);
      if (i === undefined || this.clean[i]) continue;
      const rig = this.rigs[i], W = rig.world, w = this.row(i), t = i * 8, speed = Math.hypot(p.vx || 0, p.vz || 0);
      // Sliding along the turf smears more than resting on it.
      const slide = dt * (1 + 0.25 * Math.min(speed, 6));
      for (let s = 0; s < 2; s++) {
        let a = this.touch(t + s, W.knees[s].y < GROUND.knee, slide);
        if (a) { put(w, WEAR.kneeL + s, a * RATE.knee); put(w, WEAR.thighL + s, a * RATE.knee * 0.25); }
        a = this.touch(t + 2 + s, W.elbows[s].y < GROUND.elbow, slide);
        if (a) put(w, WEAR.elbowL + s, a * RATE.elbow);
        a = this.touch(t + 4 + s, W.palms[s].y < GROUND.palm, slide);
        if (a) put(w, WEAR.gloves, a * RATE.hand);
      }
      // On the ground: which way the chest faces says what took the turf.
      const pelvis = W.pelvis.y < GROUND.pelvis, chest = W.chest.y < GROUND.chest;
      if (pelvis || chest) {
        const down = -_f.set(0, 0, 1).applyQuaternion(rig.chestQuat).y, leftDown = -_l.set(1, 0, 0).applyQuaternion(rig.chestQuat).y;
        let a = this.touch(t + 6, pelvis, slide) * RATE.body;
        if (a) {
          if (down > 0.4) { put(w, WEAR.front, a * 0.5); put(w, WEAR.thighL, a * 0.6); put(w, WEAR.thighR, a * 0.6); }
          else if (down < -0.4) put(w, WEAR.seat, a);
          else put(w, leftDown > 0 ? WEAR.hipL : WEAR.hipR, a);
        }
        a = this.touch(t + 7, chest, slide);
        if (a) put(w, down > -0.2 ? WEAR.front : WEAR.back, a * RATE.body);
      } else this.touching[t + 6] = this.touching[t + 7] = 0;
      // Sweat comes with running.
      w[WEAR.sweat] = Math.min(1, w[WEAR.sweat] + dt * (0.002 + 0.0015 * Math.min(speed, 9)));
    }
  }

  // A contact k this frame: how much it wears (0 when off the turf), the
  // moment of touching down counting SMEAR seconds more.
  touch(k, on, slide) {
    const was = this.touching[k];
    this.touching[k] = on ? 1 : 0;
    return on ? slide + (was ? 0 : SMEAR) : 0;
  }
}

// Adds wear to one region of a man's row, up to the cap.
function put(w, slot, amount) { w[slot] = Math.min(WEAR_CAP, w[slot] + amount); }

// The noise that breaks the wear into smears: a tiling 32-cube of fractal
// value noise (red, equalised so that wear w covers about a share w of a
// region) and broader patches (green) that vary how heavy the stain is.
// Sampled at the bind-pose position, so a stain stays put on the cloth.
let stainData = null;
export function stainTexture() {
  const N = 32;
  if (!stainData) {
    let seed = 91;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const lattice = period => Float32Array.from({ length: period ** 3 }, rnd);
    const value = (grid, period, x, y, z) => {
      const fx = x * period / N, fy = y * period / N, fz = z * period / N;
      const x0 = Math.floor(fx), y0 = Math.floor(fy), z0 = Math.floor(fz);
      const s = t => t * t * (3 - 2 * t), u = s(fx - x0), v = s(fy - y0), w = s(fz - z0);
      const at = (i, j, k) => grid[((i % period) * period + (j % period)) * period + (k % period)];
      const lerp = (a, b, t) => a + (b - a) * t;
      const plane = k => lerp(lerp(at(x0, y0, k), at(x0 + 1, y0, k), u), lerp(at(x0, y0 + 1, k), at(x0 + 1, y0 + 1, k), u), v);
      return lerp(plane(z0), plane(z0 + 1), w);
    };
    const octaves = [[4, 0.5], [8, 0.3], [16, 0.2]].map(([period, k]) => [lattice(period), period, k]);
    const patch = lattice(3);
    const fine = new Float32Array(N ** 3), coarse = new Float32Array(N ** 3);
    for (let z = 0, n = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++, n++) {
      for (const [grid, period, k] of octaves) fine[n] += k * value(grid, period, x, y, z);
      coarse[n] = value(patch, 3, x, y, z);
    }
    // Equalise by rank.
    const order = Array.from(fine.keys()).sort((a, b) => fine[a] - fine[b]);
    stainData = new Uint8Array(N ** 3 * 4);
    order.forEach((n, rank) => { stainData[n * 4] = Math.round(rank / (order.length - 1) * 255); });
    for (let n = 0; n < N ** 3; n++) { stainData[n * 4 + 1] = Math.round(coarse[n] * 255); stainData[n * 4 + 3] = 255; }
  }
  const t = new THREE.Data3DTexture(stainData, N, N, N);
  t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}
