// Offline clouds for scripts/bake-clouds.mjs. A cumulus is a heap of puffs on
// a level base, puffs on puffs, roughened with cellular noise, as a block of
// density; the sun is marched through it to every point that shows, and the
// sky from above; then the whole field of clouds is marched from the ground
// into a panorama that turns with the sun. Kilometres; y up; the sun over +x.

import { makeRandom } from './tree.mjs';

const TAU = Math.PI * 2, clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };

// Tiling cellular noise, 1 at a cell's middle and 0 at its edge, n^3 cells in
// a block of size^3 samples.
function cells(random, size, n) {
  const at = new Float32Array(n * n * n * 3);
  for (let i = 0; i < at.length; i++) at[i] = random();
  const out = new Float32Array(size ** 3), k = n / size;
  for (let z = 0, o = 0; z < size; z++) for (let y = 0; y < size; y++) for (let x = 0; x < size; x++, o++) {
    const px = x * k, py = y * k, pz = z * k, ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz);
    let best = 9;
    for (let c = -1; c <= 1; c++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
      const X = (ix + a + n) % n, Y = (iy + b + n) % n, Z = (iz + c + n) % n, q = (Z * n * n + Y * n + X) * 3;
      const dx = ix + a + at[q] - px, dy = iy + b + at[q + 1] - py, dz = iz + c + at[q + 2] - pz, d = dx * dx + dy * dy + dz * dz;
      if (d < best) best = d;
    }
    out[o] = 1 - Math.min(1, Math.sqrt(best));
  }
  return out;
}

const NOISE = 64;
let noises = null;
function roughness(x, y, z) {
  if (!noises) { const random = makeRandom(5); noises = [5, 11, 23].map(n => cells(random, NOISE, n)); }
  const read = (field, period) => {
    const fx = ((x / period) % 1 + 1) % 1 * NOISE, fy = ((y / period) % 1 + 1) % 1 * NOISE, fz = ((z / period) % 1 + 1) % 1 * NOISE;
    const i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz), a = fx - i, b = fy - j, c = fz - k, m = NOISE - 1;
    const at = (p, q, r) => field[((k + r) & m) * NOISE * NOISE + ((j + q) & m) * NOISE + ((i + p) & m)];
    return ((at(0, 0, 0) * (1 - a) + at(1, 0, 0) * a) * (1 - b) + (at(0, 1, 0) * (1 - a) + at(1, 1, 0) * a) * b) * (1 - c)
      + ((at(0, 0, 1) * (1 - a) + at(1, 0, 1) * a) * (1 - b) + (at(0, 1, 1) * (1 - a) + at(1, 1, 1) * a) * b) * c;
  };
  return read(noises[0], 1.3) * 0.5 + read(noises[1], 1.17) * 0.32 + read(noises[2], 0.97) * 0.18 - 0.44;
}

// One cloud: `wide` across, `tall` from its base; `towers` how many heaps.
export function makeCloud(seed, { wide, tall, towers = 3, cell = 0.018, sunRise, thick = 42, ragged = 0.34 }) {
  const random = makeRandom(seed), puffs = [];
  const puff = (x, y, z, r, depth) => {
    puffs.push([x, y, z, r]);
    if (!depth) return;
    const n = depth > 1 ? 7 : 5;
    for (let k = 0; k < n; k++) {
      const a = random() * TAU, up = random() * 1.5 - 0.35, out = Math.sqrt(Math.max(0, 1 - Math.min(1, up) ** 2)), s = r * (0.36 + 0.24 * random());
      puff(x + Math.cos(a) * out * r * 0.85, y + Math.min(1, up) * r * 0.85, z + Math.sin(a) * out * r * 0.85, s, depth - 1);
    }
  };
  // The body, low and broad, thinner toward its ends, then the towers on it.
  const long = random() * TAU, stretch = 0.55 + 0.3 * random();
  for (let k = 0; k < 11; k++) {
    const t = (k + 0.5) / 11 * 2 - 1, a = random() - 0.5, r = tall * 0.3 * (1 - 0.55 * t * t) * (0.75 + 0.5 * random());
    const u = t * (wide / 2 - r), v = a * wide * stretch * 0.5 * (1 - t * t);
    puff(Math.cos(long) * u - Math.sin(long) * v, r * 0.45, Math.sin(long) * u + Math.cos(long) * v, r, 1);
  }
  for (let k = 0; k < towers; k++) {
    const t = (random() - 0.5) * 1.05, lean = (random() - 0.5) * 0.3, top = tall * (0.55 + 0.5 * random()) * (1 - 0.7 * t * t);
    let y = tall * 0.15, r = tall * (0.24 + 0.1 * random());
    const u = t * wide * 0.7, v = (random() - 0.5) * wide * 0.25;
    while (y + r * 0.6 < top) {
      puff(Math.cos(long) * u - Math.sin(long) * v + lean * y + (random() - 0.5) * r * 0.7, y, Math.sin(long) * u + Math.cos(long) * v + (random() - 0.5) * r * 0.7, r, 2);
      y += r * 0.75; r *= 0.86;
    }
  }
  const reach = Math.max(...puffs.map(p => Math.max(Math.abs(p[0]), Math.abs(p[2])) + p[3])) + 0.12, high = Math.max(...puffs.map(p => p[1] + p[3])) + 0.12;
  const n = [Math.ceil(2 * reach / cell), Math.ceil((high + 0.06) / cell), Math.ceil(2 * reach / cell)], lo = [-reach, -0.06, -reach];
  const solid = new Float32Array(n[0] * n[1] * n[2]).fill(-1);
  for (const [x, y, z, r] of puffs) {
    const a = [x, y, z].map((v, i) => Math.max(0, Math.floor((v - r - 0.08 - lo[i]) / cell))), b = [x, y, z].map((v, i) => Math.min(n[i] - 1, Math.ceil((v + r + 0.08 - lo[i]) / cell)));
    for (let k = a[2]; k <= b[2]; k++) for (let j = a[1]; j <= b[1]; j++) for (let i = a[0]; i <= b[0]; i++) {
      const d = r - Math.hypot(lo[0] + (i + 0.5) * cell - x, lo[1] + (j + 0.5) * cell - y, lo[2] + (k + 0.5) * cell - z), o = (k * n[1] + j) * n[0] + i;
      if (d > solid[o]) solid[o] = d;
    }
  }
  const sx = random() * 9, sz = random() * 9, density = new Float32Array(solid.length);
  for (let k = 0, o = 0; k < n[2]; k++) for (let j = 0; j < n[1]; j++) for (let i = 0; i < n[0]; i++, o++) {
    if (solid[o] < -0.1) continue;
    const x = lo[0] + (i + 0.5) * cell, y = lo[1] + (j + 0.5) * cell, z = lo[2] + (k + 0.5) * cell, rough = roughness(x + sx, y, z + sz);
    const d = solid[o] + ragged * rough;
    density[o] = smooth(0, 0.05, d) * smooth(-0.02, 0.05, y + 0.1 * rough) * (0.55 + 0.45 * smooth(0, 0.2, d));
  }
  const cloud = { n, lo, cell, density, radius: Math.hypot(reach * 1.0, high), high };
  light(cloud, sunRise, thick);
  return cloud;
}

// A bank of evening cloud: a flat bar, long along x (the wind), torn into
// lumps and wisps, thin enough for a low sun to shine through its edges.
export function makeBank(seed, { wide, deep, tall, cell = 0.03, sunRise, thick = 16, ragged = 0.8 }) {
  const random = makeRandom(seed), sx = random() * 40, sz = random() * 40, shear = (random() - 0.5) * 0.3;
  const reach = [wide / 2 + 0.3, tall * 1.5 + 0.1, deep / 2 + 0.3], n = [Math.ceil(2 * reach[0] / cell), Math.ceil(2 * reach[1] / cell), Math.ceil(2 * reach[2] / cell)], lo = reach.map(v => -v);
  const density = new Float32Array(n[0] * n[1] * n[2]);
  for (let k = 0; k < n[2]; k++) for (let i = 0; i < n[0]; i++) {
    const x = lo[0] + (i + 0.5) * cell, z = lo[2] + (k + 0.5) * cell, v = z - shear * x;
    // How thick the layer is here: full in the middle, tapering to the ends,
    // broken by lumps drawn out along the wind.
    const round = 1 - (2 * x / wide) ** 2 - (2 * v / deep) ** 2;
    const broken = roughness(sx + x * 0.16, 3.1, sz + v * 0.4) * 3.4 + roughness(sx + x * 0.62, 8.7, sz + v * 1.2) * 2.2;
    const h = tall * Math.min(1, round * 0.8 - 0.08 + broken);
    if (h < -0.06) continue;
    for (let j = 0; j < n[1]; j++) {
      const y = lo[1] + (j + 0.5) * cell, d = h - Math.abs(y - 0.3 * h) * (y > 0 ? 1 : 1.7) + ragged * tall * roughness(sx + x * 0.8, y * 1.6, sz + z);
      if (d > 0) density[(k * n[1] + j) * n[0] + i] = smooth(0, 0.16, d) * (0.35 + 0.65 * smooth(0.02, 0.22, d));
    }
  }
  const cloud = { n, lo, cell, density, radius: Math.hypot(reach[0], reach[2], reach[1]), high: reach[1] };
  light(cloud, sunRise, thick);
  return cloud;
}

function read(field, cloud, x, y, z) {
  const { n, lo, cell } = cloud, fx = (x - lo[0]) / cell - 0.5, fy = (y - lo[1]) / cell - 0.5, fz = (z - lo[2]) / cell - 0.5;
  const i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz);
  if (i < 0 || j < 0 || k < 0 || i >= n[0] - 1 || j >= n[1] - 1 || k >= n[2] - 1) return 0;
  const a = fx - i, b = fy - j, c = fz - k, o = (k * n[1] + j) * n[0] + i, X = 1, Y = n[0], Z = n[0] * n[1];
  return ((field[o] * (1 - a) + field[o + X] * a) * (1 - b) + (field[o + Y] * (1 - a) + field[o + Y + X] * a) * b) * (1 - c)
    + ((field[o + Z] * (1 - a) + field[o + Z + X] * a) * (1 - b) + (field[o + Z + Y] * (1 - a) + field[o + Z + Y + X] * a) * b) * c;
}

// The optical depth from every point toward the sun, and how open it is to
// the sky, on a grid of twice the spacing.
function light(cloud, rise, thick) {
  const { n, lo, cell, density } = cloud, m = n.map(v => Math.ceil(v / 2) + 1), step = cell * 2;
  const sun = new Float32Array(m[0] * m[1] * m[2]), sky = new Float32Array(sun.length), to = [Math.cos(rise), Math.sin(rise), 0];
  const domes = [[0, 1, 0], [0.75, 0.66, 0], [-0.75, 0.66, 0], [0, 0.66, 0.75], [0, 0.66, -0.75], [0.9, 0.2, 0.4], [-0.9, 0.2, 0.4], [0.1, 0.2, -0.97]];
  const depth = (x, y, z, d, far) => {
    let sum = 0;
    for (let t = cell * 0.7, dt = cell; t < far; t += dt, dt *= 1.06) {
      const v = read(density, cloud, x + d[0] * t, y + d[1] * t, z + d[2] * t);
      sum += v * dt;
      if (sum * thick > 40) break;
    }
    return sum * thick;
  };
  for (let k = 0, o = 0; k < m[2]; k++) for (let j = 0; j < m[1]; j++) for (let i = 0; i < m[0]; i++, o++) {
    const x = lo[0] + (i + 0.5) * step, y = lo[1] + (j + 0.5) * step, z = lo[2] + (k + 0.5) * step;
    // Only where there is cloud, or next to it.
    let near = 0;
    for (const d of [-1.2, -0.5, 0, 0.5, 1.2]) near += read(density, cloud, x + d * step, y, z) + read(density, cloud, x, y + d * step, z) + read(density, cloud, x, y, z + d * step);
    if (near < 1e-5) { sky[o] = 0.6; continue; }
    sun[o] = depth(x, y, z, to, 6);
    let open = 0;
    for (const d of domes) open += Math.exp(-0.16 * depth(x, y, z, d, 1.2)) * (0.45 + 0.55 * d[1]);
    // The ground below throws some light back up.
    sky[o] = 0.2 + 0.8 * open / 5.0;
  }
  cloud.lit = { n: m, lo, cell: step, sun, sky };
  cloud.thick = thick;
}

// Henyey and Greenstein's phase function, as a ratio to even scattering.
const forward = (c, g) => (1 - g * g) / Math.pow(1 + g * g - 2 * g * c, 1.5);

// The panorama: `width` directions round from the sun (u 0 is the sun's own),
// `height` elevations, elevation = 90 degrees x v^(1 / CURVE), top row the
// zenith. Three channels: sunlight on the cloud (1.6 at full scale), skylight,
// and how much of the sky it covers. `rows` [from, to) of it.
export const CURVE = 0.6;
export function drawSky({ clouds, sheet, sunRise, width, height, rows, samples = 2 }) {
  const [from, to] = rows, out = new Float32Array(width * (to - from) * 3), sun = [Math.cos(sunRise), Math.sin(sunRise), 0], random = makeRandom(99 + from);
  // Nearest first.
  const field = clouds.map(c => ({ ...c, far: Math.hypot(c.x, c.y, c.z) })).sort((a, b) => a.far - b.far);
  for (let row = from; row < to; row++) for (let col = 0; col < width; col++) {
    let S = 0, A = 0, O = 0;
    for (let s = 0; s < samples * samples; s++) {
      const v = 1 - (row + (Math.floor(s / samples) + 0.5) / samples) / height, a = (col + (s % samples + 0.5) / samples) / width * TAU;
      const e = Math.pow(v, 1 / CURVE) * Math.PI / 2, d = [Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e)];
      const cosSun = d[0] * sun[0] + d[1] * sun[1] + d[2] * sun[2];
      // Bright rims toward the sun, and a little back toward the viewer.
      const near = 0.62 + 0.3 * Math.min(5, forward(cosSun, 0.62)) * 0.5 + 0.16 * forward(cosSun, -0.3);
      let clear = 1, sunlit = 0, skylit = 0;
      for (const c of field) {
        const along = d[0] * c.x + d[1] * (c.y + c.shape.high / 2 * c.size) + d[2] * c.z, off2 = c.x * c.x + (c.y + c.shape.high / 2 * c.size) ** 2 + c.z * c.z - along * along, r = c.shape.radius * c.size;
        if (along < 0 || off2 > r * r) continue;
        const half = Math.sqrt(r * r - off2), step = c.shape.cell * c.size * 0.9, { shape } = c;
        const sign = c.mirror ? -1 : 1;
        for (let t = Math.max(0.2, along - half) + step * random(); t < along + half && clear > 0.012; t += step) {
          const x = (d[0] * t - c.x) / c.size, y = (d[1] * t - c.y) / c.size, z = sign * (d[2] * t - c.z) / c.size;
          if (y < shape.lo[1] || y > shape.high) continue;
          const rho = read(shape.density, shape, x, y, z);
          if (rho < 0.004) continue;
          const tau = Math.max(0, read(shape.lit.sun, shape.lit, x, y, z)), open = read(shape.lit.sky, shape.lit, x, y, z);
          const go = Math.exp(-rho * shape.thick * step / c.size * (c.faint ?? 1)), took = clear * (1 - go);
          // Once-scattered light, and what has bounced a few and many times,
          // which reaches deeper and has forgotten where it came from.
          sunlit += took * (near * 0.72 * Math.exp(-tau) + 0.4 * Math.exp(-0.28 * tau) + 0.17 * Math.exp(-0.06 * tau));
          skylit += took * open;
          clear *= go;
        }
        if (clear < 0.012) break;
      }
      if (sheet) {
        const thin = sheet(d, e, a) * clear;
        sunlit += thin * (0.7 + 0.25 * Math.min(3, forward(cosSun, 0.5))); skylit += thin * 0.9; clear -= thin;
      }
      S += sunlit; A += skylit; O += 1 - clear;
    }
    const n = samples * samples, o = ((row - from) * width + col) * 3;
    out[o] = O > 1e-4 ? S / O : 0; out[o + 1] = O > 1e-4 ? A / O : 0; out[o + 2] = O / n;
  }
  return out;
}

// Ice cloud far above: long torn streaks along the wind, `amount` at its thickest.
export function cirrus(seed, { amount, height = 9, wind = 0.5, cover = 0.5 }) {
  const random = makeRandom(seed), table = Float32Array.from({ length: 256 * 256 }, () => random());
  const value = (x, y) => {
    const i = Math.floor(x), j = Math.floor(y), a = x - i, b = y - j, u = a * a * (3 - 2 * a), v = b * b * (3 - 2 * b), at = (p, q) => table[((j + q) & 255) * 256 + ((i + p) & 255)];
    return (at(0, 0) * (1 - u) + at(1, 0) * u) * (1 - v) + (at(0, 1) * (1 - u) + at(1, 1) * u) * v;
  };
  const fbm = (x, y, n) => { let s = 0, w = 0.5, t = 0; for (let k = 0; k < n; k++) { s += w * value(x, y); t += w; w *= 0.55; x = x * 2.03 + 7.1; y = y * 2.03 + 3.7; } return s / t; };
  return (d, e) => {
    if (d[1] < 0.03) return 0;
    const t = height / (d[1] + 0.03), x = d[0] * t, z = d[2] * t, c = Math.cos(wind), s = Math.sin(wind);
    let a = (x * c + z * s) / 16, b = (-x * s + z * c) / 5;
    const bend = fbm(a * 0.5 + 3, b * 0.2, 2) - 0.5;
    b += bend * 1.6;
    const streak = fbm(a * 1.1, b * 2.6, 6), patch = fbm(a * 0.6 + 11, b * 0.55 + 5, 5), fibre = fbm(a * 2.2 + bend, b * 13, 4);
    return amount * smooth(cover - 0.04, cover + 0.3, patch) * smooth(0.34, 0.78, streak * 0.7 + fibre * 0.36) * smooth(0.03, 0.16, d[1]);
  };
}
