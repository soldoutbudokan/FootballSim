import * as THREE from '../../vendor/three.module.js';
import { REGIONS } from './uniform.js';
import { faceRelief, FACE } from './face.js';

// The relief of the uniform and the face, as a normal map. The jersey atlas
// only colours the cloth; this layer bends the light on it: a jersey drawn
// tight over the shoulder pads (the edges of the plates show through),
// hanging in folds below them, pulled from under the arms and bunched into
// the belt; rings round the sleeve; creases behind the knee and at the hip,
// the pockets of the thigh and knee pads standing proud of the pants. One map
// serves every player: two atlas cells side by side, a jersey's (torso and
// sleeves) and the shared one (leg, hips, and in its spare corner the face),
// each laid out exactly as in the uniform atlas (REGIONS), so a part's place
// in it follows from its place in the atlas; and half a cell for the lower
// jersey, which the atlas has no panel for.
//
// The relief is written as heights in yards over each panel measured in
// yards; the map stores the slope (red, green: the tangent-space normal's x
// and y) and how deep in a crease the point lies (blue: 1 on open cloth).

export const FOLD_MAP = { width: 2560, height: 512 };
export const CELLS = 2.5;

// A panel's size in yards: round the body, and along it.
const SIZE = { torso: [1.36, 0.435], belly: [1.05, 0.31], sleeveL: [0.62, 0.29], sleeveR: [0.62, 0.29], leg: [0.62, 0.649], hips: [1.2, 0.244] };
const CELL = { torso: 0, belly: 2, sleeveL: 0, sleeveR: 0, leg: 1, hips: 1 };
const BELLY = [0.004, 0.01, 0.492, 0.98];
const mm = 0.0011;   // a millimetre, in yards

const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);
const step = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const hump = (v, c, w) => { const d = (v - c) / w; return Math.exp(-d * d); };

// Smooth value noise, -1..1, that repeats every `period` cells across (so a
// panel closes round the body without a seam).
function lattice(i, j, seed) {
  let h = Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(seed, 2147483647 / 7 | 0) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 2147483648 - 1;
}
function noise(x, y, period, seed) {
  const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
  const a = ((i % period) + period) % period, b = (a + 1) % period;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const p = lattice(a, j, seed), q = lattice(b, j, seed), r = lattice(a, j + 1, seed), s = lattice(b, j + 1, seed);
  return p + (q - p) * u + (r - p + (p - q - r + s) * u) * v;
}

// The section of a row of folds, 0..1: round on top, narrow in the valley, as
// cloth hangs. `phase` counts folds.
const pleat = phase => { const s = Math.abs(Math.sin(Math.PI * phase)); return 1 - (1 - s) * (1 - s); };
// A line of stitching or the edge of something hard under the cloth.
const pocket = (u, v, u0, v0, u1, v1, sx, sy, soft) => {
  const d = Math.min((u - u0) * sx, (u1 - u) * sx, (v - v0) * sy, (v1 - v) * sy) / soft;
  return d <= 0 ? 0 : d >= 1 ? 1 : d * d * (3 - 2 * d);
};
// Signed distance round the panel from u to c, in turns (-0.5..0.5).
const around = (u, c) => { const d = u - c; return d - Math.round(d); };

// The jersey between the pads and the belt, y yards above the waist joint
// (the belt is at about 0.04): folds that hang from under the arms and close
// in toward the belt, broken up along their length, blousing and bunched
// where they go into it. Two pieces of the body share it: where they overlap
// the upper one starts BELLY_TOP up.
const BELLY_TOP = 0.18;
function hanging(u, y) {
  const face = Math.abs(around(u, 0.75)) < 0.25 ? around(u, 0.75) : around(u, 0.25);
  const wander = noise(u * 5, y * 5, 5, 3), rough = noise(u * 13, y * 13, 13, 5), some = step(-0.45, 0.45, noise(u * 6 + 0.4, y * 7, 6, 11));
  const s = face * (1.12 - 0.95 * y);
  let h = 5.2 * mm * (0.2 + 0.8 * some) * pleat(s * 10 + 1.4 * wander + 0.4 * rough);
  h += 2.6 * mm * (1 - some) * pleat(y * 19 + 7 * Math.abs(face) + 1.2 * wander + 0.3 * rough);
  h += 3.8 * mm * (1 - step(0.05, 0.11, y)) * pleat(u * 17 + 1.3 * noise(u * 9, y * 20, 9, 17) + 0.5 * rough);
  h += 5 * mm * hump(y, 0.085 + 0.02 * wander, 0.03);
  return h + 0.8 * mm * noise(u * 30, y * 30, 30, 41);
}

// Height (yards) of each panel at (u, v), 0..1. u closes on itself.
const RELIEF = {
  // u: the left side, the back at 0.25, the right side, the front at 0.75.
  // v: the lower edge of the piece over the pads to the collar.
  torso(u, v) {
    const face = Math.abs(around(u, 0.75)) < 0.25 ? around(u, 0.75) : around(u, 0.25), front = Math.abs(around(u, 0.75)) < 0.25;
    const wander = noise(u * 6, v * 2.6, 6, 3);
    let h = hanging(u, BELLY_TOP + v * SIZE.torso[1]) * (1 - step(0.36, 0.55, v));
    // Drawn from each armpit: creases that radiate from it.
    const ax = (Math.abs(face) - 0.25) * 1.36, ay = (v - 0.6) * 0.435, r = Math.hypot(ax, ay);
    const pull = step(0.02, 0.06, r) * (1 - step(0.1, 0.23, r));
    h += 3.8 * mm * pull * pleat(Math.atan2(ay, ax) * 3.1 + 0.5 * wander + 0.25 * noise(u * 20, v * 9, 20, 23)) * (0.45 + 0.55 * step(-0.4, 0.5, noise(u * 9, v * 4, 9, 29)));
    // The plates under the cloth: an arch across the chest (lower on the
    // back), the flat of the plate, the lacing down the middle, the edge of
    // the flap over the shoulder.
    const arch = (front ? 0.4 : 0.36) + 0.5 * face * face * (front ? 4.2 : 1.6);
    h += 5 * mm * step(arch - 0.02, arch + 0.035, v) * (1 - step(0.17, 0.235, Math.abs(face)));
    h -= 3 * mm * hump(face, 0, 0.012) * step(arch, arch + 0.06, v) * (1 - step(0.8, 0.92, v));
    const flap = Math.abs(face) - (0.125 + 0.12 * (0.88 - v));
    h += 3.4 * mm * step(-0.006, 0.01, flap) * step(0.6, 0.72, v) * (1 - step(0.9, 0.97, v));
    // Cloth stretched over them: long shallow ripples from shoulder to shoulder.
    const taut = step(0.42, 0.56, v);
    h += 1.5 * mm * taut * pleat(v * 5.5 + 9 * face * face + 0.8 * noise(u * 5, v * 3, 5, 31)) * (0.4 + 0.6 * step(-0.2, 0.7, noise(u * 6 + 2, v * 4, 6, 37)));
    // (Not at the collar, where the rings are short and the noise would crowd into rays.)
    const open = 1 - step(0.78, 0.9, v);
    return h * (0.25 + 0.75 * (1 - step(0.9, 0.97, v))) + open * (0.9 * mm * noise(u * 34, v * 12, 34, 41) + 0.45 * mm * noise(u * 80, v * 27, 80, 43));
  },
  // v: the hem, inside the pants, to the overlap with the piece above.
  belly: (u, v) => hanging(u, -0.04 + v * SIZE.belly[1]),
  // v: the cuff to the top of the cap.
  sleeve(u, v) {
    const wander = noise(u * 4, v * 3, 4, 53);
    // The cloth hangs off the pad's edge and rides up in rings above the cuff.
    let h = 4 * mm * step(0.33, 0.42, v + 0.02 * wander);
    const low = step(0.03, 0.1, v) * (1 - step(0.3, 0.42, v));
    h += 3.2 * mm * low * pleat(v * 13 + 1.3 * wander + 0.35 * noise(u * 9, v * 5, 9, 59)) * (0.35 + 0.65 * step(-0.4, 0.4, noise(u * 5, v * 4, 5, 61)));
    // From under the arm, across the front and the back of the cap.
    h += 2.4 * mm * step(0.42, 0.5, v) * (1 - step(0.72, 0.86, v)) * pleat(v * 7 + 2.2 * Math.cos(2 * Math.PI * u) + 0.6 * wander) * step(0.16, 0.3, Math.abs(around(u, 0.5)));
    return h + 0.8 * mm * noise(u * 18, v * 8, 18, 67) + 0.4 * mm * noise(u * 42, v * 19, 42, 71);
  },
  // u = 0 and 1 the outside of the leg, 0.25 the front, 0.75 the back; v = 0
  // the cuff, 1 the hip.
  leg(u, v) {
    const wander = noise(u * 4, v * 5, 4, 73), some = step(-0.35, 0.45, noise(u * 6, v * 9, 6, 79));
    // The pads in their pockets, dished in the middle.
    let h = 4.4 * mm * pocket(u, v, 0.135, 0.5, 0.365, 0.79, 0.62, 0.649, 11 * mm) + 4.6 * mm * pocket(u, v, 0.15, 0.1, 0.35, 0.26, 0.62, 0.649, 10 * mm);
    // Behind the knee the cloth buckles in deep horizontal creases, which run
    // out round the sides; stretched knit pulls from the pad's corners.
    const back = step(0.2, 0.36, Math.abs(around(u, 0.25)));
    h += 5 * mm * back * hump(v, 0.18, 0.085) * pleat(v * 26 + 1.1 * wander + 3 * around(u, 0.75) * around(u, 0.75));
    h += 1.8 * mm * hump(v, 0.31, 0.06) * some * pleat(v * 20 + 7 * Math.abs(around(u, 0.25)) + wander);
    h += 1.8 * mm * hump(v, 0.055, 0.035) * pleat(u * 15 + wander);
    // The front of the hip folds; the seat pulls from behind.
    h += 4.2 * mm * hump(v, 0.93, 0.075) * step(0.3, 0.12, Math.abs(around(u, 0.27))) * pleat(v * 21 + 5 * around(u, 0.27) + 0.8 * wander);
    h += 2.4 * mm * hump(v, 0.86, 0.1) * step(0.24, 0.1, Math.abs(around(u, 0.6))) * pleat(v * 15 - 9 * around(u, 0.6) + wander);
    // Long tension lines down the inside and the outside of the thigh, and
    // the hamstring's edge.
    h += 1.6 * mm * step(0.34, 0.48, v) * (1 - step(0.78, 0.9, v)) * some * pleat(u * 10 + 1.7 * v + 1.2 * wander);
    h -= 2 * mm * hump(around(u, 0.75), 0, 0.02) * step(0.4, 0.55, v);
    return h + 0.7 * mm * noise(u * 22, v * 24, 22, 83) + 0.35 * mm * noise(u * 52, v * 56, 52, 89);
  },
  // u = 0.25 the fly, 0.75 the seat seam, 0 the left side; v = 0 the crotch, 1 the waist.
  hips(u, v) {
    const wander = noise(u * 7, v * 2, 7, 97), fly = around(u, 0.25), seat = around(u, 0.75);
    // From the crotch out to each hip, and across the seat.
    let h = 3.6 * mm * step(0.2, 0.09, Math.abs(fly)) * step(0.95, 0.5, v) * pleat(Math.atan2(v * 0.244 + 0.01, Math.abs(fly) * 1.2 + 0.004) * 4.2 + 0.6 * wander);
    h += 2.6 * mm * step(0.03, 0.08, Math.abs(seat)) * step(0.25, 0.14, Math.abs(seat)) * hump(v, 0.28, 0.3) * pleat(v * 5 - 5 * Math.abs(seat) + 0.7 * wander);
    h -= 3 * mm * hump(seat, 0, 0.007) * step(1, 0.85, v);
    h += 2 * mm * step(0.7, 0.86, v) * pleat(u * 30 + wander) * step(0.985, 0.93, v);
    return h + 0.7 * mm * noise(u * 40, v * 9, 40, 101);
  },
};
const PANEL = { torso: 'torso', belly: 'belly', sleeveL: 'sleeve', sleeveR: 'sleeve', leg: 'leg', hips: 'hips' };

// The map's pixels (RGBA8, first row = v 0). `scale` 1 is the full map.
export function buildFoldData({ width: W, height: H } = FOLD_MAP) {
  const data = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H * 4; i += 4) { data[i] = data[i + 1] = 128; data[i + 2] = data[i + 3] = 255; }
  const cellW = Math.round(W / CELLS);
  const panel = (region, cell, sx, sy, relief, wrap, deep) => {
    const [rx, ry, rw, rh] = region;
    const x0 = Math.round((cell + rx) * cellW), y0 = Math.round(ry * H), w = Math.round(rw * cellW), h = Math.round(rh * H);
    const stepX = sx / w, stepY = sy / h, stride = w + 2, field = new Float32Array(stride * (h + 2));
    for (let j = 0; j < h + 2; j++) for (let i = 0; i < stride; i++) field[j * stride + i] = relief((i - 0.5) / w, (j - 0.5) / h);
    // How far a point lies below its surroundings, 14 mm out on each axis.
    const rX = Math.max(1, Math.round(14 * mm / stepX)), rY = Math.max(1, Math.round(14 * mm / stepY));
    const at = (i, j) => field[Math.min(h + 1, Math.max(0, j)) * stride + (wrap ? ((i - 1) % w + w) % w + 1 : Math.min(w + 1, Math.max(0, i)))];
    for (let j = 1; j <= h; j++) {
      for (let i = 1; i <= w; i++) {
        const c = j * stride + i, here = field[c];
        const nx = -(field[c + 1] - field[c - 1]) / (2 * stepX), ny = -(field[c + stride] - field[c - stride]) / (2 * stepY), len = Math.hypot(nx, ny, 1);
        const sunk = (at(i - rX, j) + at(i + rX, j) + at(i, j - rY) + at(i, j + rY)) / 4 - here;
        const o = ((y0 + j - 1) * W + x0 + i - 1) * 4;
        data[o] = Math.round(127.5 + 127.5 * nx / len);
        data[o + 1] = Math.round(127.5 + 127.5 * ny / len);
        data[o + 2] = Math.round(255 * (1 - Math.min(0.75, Math.max(0, sunk / (deep * mm)))));
      }
    }
  };
  for (const [name, kind] of Object.entries(PANEL)) panel(name === 'belly' ? BELLY : REGIONS[name], CELL[name], SIZE[name][0], SIZE[name][1], RELIEF[kind], true, 3.2);
  panel(REGIONS.face, 1, FACE.width, FACE.height, faceRelief, false, 2.2);
  return data;
}

export function foldTexture() {
  const t = new THREE.DataTexture(buildFoldData(), FOLD_MAP.width, FOLD_MAP.height, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.name = 'athlete-folds';
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

// Where a point of a panel lies in the fold map: `cell` 0 for a player's own
// cell, 1 for the shared one; (u, v) the point's place in the cell (0..1).
export const foldUV = (cell, u, v) => [(cell + u) / CELLS, v];
export const bellyUV = (u, v) => foldUV(CELL.belly, BELLY[0] + u * BELLY[2], BELLY[1] + v * BELLY[3]);
