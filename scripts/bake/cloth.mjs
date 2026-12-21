// A sheet of cloth that has more of itself than it has room for, and so
// wrinkles: the solver behind scripts/bake-folds.mjs.
//
// The body's surface is unrolled into a plane (x round the body, closing on
// itself, y up it) and the cloth is a grid of particles over it, held down by
// a light pull and kept above the body's own relief. How much spare cloth
// there is, and which way it runs, is a field over the plane: spare round the
// waist makes folds that hang, spare height above the belt makes it blouse,
// a pull from the armpit makes creases that run along the pull. Where the
// spare length goes is left to the sheet: position-based dynamics (stretch,
// shear and bending) on three grids, each started from the coarser one's
// answer, so there are broad folds with narrower ones riding on them.

const wrap = (i, n) => (i < 0 ? i + n : i >= n ? i - n : i);

export function makeNoise(seed) {
  const lattice = (i, j) => {
    let h = Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(seed, 1103515245) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 2147483648 - 1;
  };
  // Smooth value noise, -1..1, that repeats every `period` cells across.
  return (x, y, period) => {
    const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j, a = ((i % period) + period) % period, b = (a + 1) % period;
    const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const p = lattice(a, j), q = lattice(b, j), r = lattice(a, j + 1), s = lattice(b, j + 1);
    return p + (q - p) * u + (r - p + (p - q - r + s) * u) * v;
  };
}

// width, height: the panel, millimetres. strain(u, v) -> [exx, eyy, exy], the
// share of spare length round, up and across the two. body(u, v) -> the
// relief under the cloth, mm. pin(u, v) -> 0..1, how firmly it is held to the
// body there. bend: stiffness, 0..1, over a span of `thick` mm. `levels`: [columns, steps] from coarse
// to fine. Returns { columns, rows, z } with z in mm.
export function drape({ width, height, strain, body, pin = () => 0, bend = 0.25, thick = 20, pull = 0.05, soft = 2.6, relief = 1, seed = 1, levels = [[96, 500], [192, 350], [384, 220]], closed = true }) {
  let previous = null;
  const noise = makeNoise(seed);
  for (const [columns, steps] of levels) {
    const rows = Math.max(8, Math.round(columns * height / width)), n = columns * rows, dx = width / columns, dy = height / (rows - 1);
    const X = new Float32Array(n), Y = new Float32Array(n), Z = new Float32Array(n), PX = new Float32Array(n), PY = new Float32Array(n), PZ = new Float32Array(n);
    const floor = new Float32Array(n), held = new Float32Array(n);
    const E = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
    for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) {
      const k = j * columns + i, u = i / columns, v = j / (rows - 1);
      const e = strain(u, v);
      for (let c = 0; c < 3; c++) E[c][k] = e[c];
      floor[k] = body(u, v); held[k] = pin(u, v);
      X[k] = i * dx; Y[k] = j * dy;
      if (previous) {
        // The coarser answer, bilinearly: where it slid and how high it stood.
        const p = previous, pi = u * p.columns, pj = v * (p.rows - 1), i0 = Math.floor(pi), j0 = Math.min(p.rows - 2, Math.floor(pj)), fx = pi - i0, fy = pj - j0;
        const at = (A, off) => {
          const a = p.columns * j0, b = a + p.columns, i1 = (i0 + 1) % p.columns;
          const g = (row, col) => A[row + col] - (off === 1 ? col * p.dx : off === 2 ? (row / p.columns) * p.dy : 0);
          return (g(a, i0) * (1 - fx) + g(a, i1) * fx) * (1 - fy) + (g(b, i0) * (1 - fx) + g(b, i1) * fx) * fy;
        };
        X[k] += at(p.X, 1); Y[k] += at(p.Y, 2); Z[k] = Math.max(floor[k], at(p.Z, 0));
      } else {
        // It starts lifted off the body in soft waves, the more the more spare
        // it has, for the solver to sharpen into folds.
        const spare = Math.sqrt(Math.max(0, e[0], e[1])), wide = Math.round(width / 46);
        Z[k] = floor[k] + spare * (26 + 34 * noise(u * wide, v * wide * height / width, wide) + 14 * noise(u * wide * 2 + 3, v * wide * 2 * height / width, wide * 2));
      }
      Z[k] += 0.35 * noise(u * columns / 3, j / 3, Math.round(columns / 3)) * Math.min(1, 30 * Math.max(0, E[0][k], E[1][k]));
      Z[k] = Math.max(floor[k], Z[k]);
      PX[k] = X[k]; PY[k] = Y[k]; PZ[k] = Z[k];
    }
    // Rest lengths: of a step (a, b) cells, by the strain at its start.
    const links = [];
    const link = (a, b, stiff) => {
      const rest = new Float32Array(n), ex = a * dx, ey = b * dy;
      for (let k = 0; k < n; k++) rest[k] = Math.sqrt(Math.max(1e-6, ex * ex * (1 + 2 * E[0][k]) + ey * ey * (1 + 2 * E[1][k]) + 4 * ex * ey * E[2][k]));
      links.push({ a, b, rest, stiff });
    };
    link(1, 0, 0.9); link(0, 1, 0.9); link(1, 1, 0.45); link(-1, 1, 0.45);
    // Bending: two spans across which it would sooner stay straight, in mm.
    for (const [span, share] of [[thick * 0.5, 1], [thick, 0.55]]) {
      const c = Math.max(2, Math.round(span / dx)), d = Math.max(1, Math.round(c * 0.707));
      link(c, 0, bend * share); link(0, c, bend * share); link(d, d, bend * share * 0.7); link(-d, d, bend * share * 0.7);
    }
    const relax = ({ a, b, rest, stiff }, forward) => {
      const jEnd = rows - b;
      for (let jj = 0; jj < jEnd; jj++) {
        const j = forward ? jj : jEnd - 1 - jj;
        for (let ii = 0; ii < columns; ii++) {
          const i = forward ? ii : columns - 1 - ii;
          let i2 = i + a, shift = 0;
          if (i2 >= columns) { if (!closed) continue; i2 -= columns; shift = width; } else if (i2 < 0) { if (!closed) continue; i2 += columns; shift = -width; }
          const p = j * columns + i, q = (j + b) * columns + i2;
          const ddx = X[q] + shift - X[p], ddy = Y[q] - Y[p], ddz = Z[q] - Z[p], length = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz) || 1e-6;
          const gap = (length - rest[p]) / length;
          // (Bending links only push: they keep a fold open, not the cloth flat.)
          const s = gap * stiff * 0.5;
          const mx = ddx * s, my = ddy * s, mz = ddz * s;
          X[p] += mx; Y[p] += my; Z[p] += mz; X[q] -= mx; Y[q] -= my; Z[q] -= mz;
        }
      }
    };
    for (let step = 0; step < steps; step++) {
      // First it buckles, then its weight comes on, then it comes to rest.
      const damp = 0.94, settle = step > steps * 0.8, weight = pull * Math.min(1, Math.max(0, step / steps - 0.25) / 0.4);
      for (let k = 0; k < n; k++) {
        const vx = (X[k] - PX[k]) * (settle ? 0.8 : damp), vy = (Y[k] - PY[k]) * (settle ? 0.8 : damp), vz = (Z[k] - PZ[k]) * (settle ? 0.8 : damp);
        PX[k] = X[k]; PY[k] = Y[k]; PZ[k] = Z[k];
        X[k] += vx; Y[k] += vy; Z[k] += vz - weight;
      }
      const forward = step % 2 === 0;
      for (const l of links) relax(l, forward);
      for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) {
        const k = j * columns + i, hold = held[k];
        // It does not wander off: friction with what is under it.
        const grip = 0.004 + hold * 0.5;
        X[k] += (i * dx - X[k]) * grip; Y[k] += (j * dy - Y[k]) * grip;
        if (hold > 0) Z[k] += (floor[k] - Z[k]) * hold * 0.5;
        if (Z[k] < floor[k]) { Z[k] = floor[k]; PZ[k] = floor[k]; }
      }
      // The top and bottom edges stay on their lines.
      for (let i = 0; i < columns; i++) { const a = i, b = (rows - 1) * columns + i; Y[a] += -Y[a] * 0.6; Y[b] += (height - Y[b]) * 0.6; }
    }
    previous = { columns, rows, dx, dy, X, Y, Z };
  }
  // The particles have slid: put the sheet's height back on a square grid by
  // splatting it where its particles ended up.
  const { columns, rows, dx, dy, X, Y, Z } = previous, sum = new Float32Array(columns * rows), weight = new Float32Array(columns * rows);
  for (let k = 0; k < columns * rows; k++) {
    const gx = X[k] / dx, gy = Math.min(rows - 1.001, Math.max(0, Y[k] / dy)), i0 = Math.floor(gx), j0 = Math.floor(gy), fx = gx - i0, fy = gy - j0;
    for (const [i, j, w] of [[i0, j0, (1 - fx) * (1 - fy)], [i0 + 1, j0, fx * (1 - fy)], [i0, j0 + 1, (1 - fx) * fy], [i0 + 1, j0 + 1, fx * fy]]) {
      const c = Math.min(rows - 1, j) * columns + ((i % columns) + columns) % columns;
      sum[c] += Z[k] * w; weight[c] += w;
    }
  }
  let z = new Float32Array(columns * rows);
  for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) {
    const c = j * columns + i;
    if (weight[c] > 0.05) { z[c] = sum[c] / weight[c]; continue; }
    let s = 0, w = 0;
    for (let r = 1; r < 4 && w < 0.05; r++) for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) { const q = Math.min(rows - 1, Math.max(0, j + b)) * columns + wrap(i + a, columns); s += sum[q]; w += weight[q]; }
    z[c] = w > 0 ? s / w : Z[c];
  }
  // The weave has a thickness: take off the grid's own grain.
  for (const [along, spread] of [[0, soft / dx], [1, soft / dy]]) {
    const r = Math.ceil(spread * 2.5), kernel = Array.from({ length: 2 * r + 1 }, (_, q) => Math.exp(-0.5 * ((q - r) / spread) ** 2)), total = kernel.reduce((a, b) => a + b, 0), out = new Float32Array(z.length);
    for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) {
      let s = 0;
      for (let q = -r; q <= r; q++) s += kernel[q + r] * (along ? z[Math.min(rows - 1, Math.max(0, j + q)) * columns + i] : z[j * columns + wrap(i + q, columns)]);
      out[j * columns + i] = s / total;
    }
    z = out;
  }
  // Folds stand over the body's own shape; `relief` presses them down.
  if (relief !== 1) for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) { const c = j * columns + i, base = body(i / columns, j / (rows - 1)); z[c] = base + (z[c] - base) * relief; }
  return { columns, rows, z };
}

// Reads a draped panel at (u, v), 0..1, smoothly (cubic B-spline: a height
// whose slope has no steps).
export function reader({ columns, rows, z }) {
  const w = t => { const s = 1 - t; return [s * s * s / 6, (3 * t * t * t - 6 * t * t + 4) / 6, (3 * s * s * s - 6 * s * s + 4) / 6, t * t * t / 6]; };
  return (u, v) => {
    const x = u * columns, y = Math.min(1, Math.max(0, v)) * (rows - 1), i = Math.floor(x), j = Math.floor(y), a = w(x - i), b = w(y - j);
    let sum = 0;
    for (let q = 0; q < 4; q++) {
      const row = Math.min(rows - 1, Math.max(0, j - 1 + q)) * columns;
      let line = 0;
      for (let p = 0; p < 4; p++) line += a[p] * z[row + (((i - 1 + p) % columns) + columns) % columns];
      sum += b[q] * line;
    }
    return sum;
  };
}
