// Offline trees for scripts/bake-trees.mjs: grows a tree (its limbs by space
// colonisation, its leaves in sprays on the last twigs, or a conifer's whorls
// of boughs), then draws it from the side into a texture that holds its light
// instead of its colour: how much sun reaches every spot with the sun behind
// the camera and 120 degrees to either side of that, how much sky, and
// whether the spot is leaf or bark. The game's shader (dist/js/env/trees.js)
// blends the three suns for whatever sun there is.
// Units are yards; x is right, y up, z toward the camera.

const TAU = Math.PI * 2;
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };

export function makeRandom(seed) {
  let s = seed >>> 0;
  const random = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  random.normal = () => Math.sqrt(-2 * Math.log(1 - random() * 0.9999)) * Math.cos(TAU * random());
  random.range = (a, b) => a + (b - a) * random();
  return random;
}

const normalize = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

// ---------------------------------------------------------------------------
// Growing. Returns { twigs: [{a, b, ra, rb}], leaves: [{p, n, d, len, wide, tone}] }.

// The crown as a heap of rounded masses, one per main limb, with gaps
// between them; that is what gives a broadleaf its bright clumps and dark
// clefts.
function crownMasses(random, s) {
  // `crown`: the masses themselves, [x, y, z, radius], for a tree with a shape
  // of its own (a fork, a lopsided spread, limbs with sky between them).
  if (s.crown) return s.crown.map(([x, y, z, r]) => ({ x, y, z, r }));
  const masses = [];
  const cy = (s.base + s.height) / 2, ry = (s.height - s.base) / 2, rx = s.width / 2;
  const count = s.masses ?? 13;
  for (let i = 0; i < count; i++) {
    // Spread over the crown's shell by the golden angle, top to bottom.
    const t = (i + 0.5) / count, up = 1 - 2 * t, a = i * 2.39996 + random() * 0.7;
    const out = Math.sqrt(1 - up * up) * (0.62 + 0.16 * random());
    // `vase`: widest high up; `cone`: widest low down.
    const w = 1 + (s.vase ?? 0) * up, r = (s.lump ?? 0.42) * (0.62 + 0.75 * random()) * Math.min(rx, ry) * (1 - 0.12 * Math.abs(up));
    masses.push({ x: Math.cos(a) * out * (rx - r * 0.55) * w, y: cy + up * (ry - r * 0.75) * 0.96, z: Math.sin(a) * out * (rx - r * 0.55) * w, r });
  }
  masses.push({ x: 0, y: cy, z: 0, r: 0.5 * Math.min(rx, ry) });
  return masses;
}

export function growBroadleaf(seed, s) {
  const random = makeRandom(seed), masses = crownMasses(random, s);
  // Points for the twigs to reach for, mostly near the surface of each mass.
  const wants = [];
  while (wants.length < s.wants) {
    const m = masses[Math.floor(random() * masses.length)];
    const d = normalize([random.normal(), random.normal(), random.normal()]), r = m.r * Math.pow(random(), 0.24);
    const p = [m.x + d[0] * r, m.y + d[1] * r * 0.86, m.z + d[2] * r];
    if (p[1] > (s.floor ?? s.base * 0.75)) wants.push(p);
  }
  const step = s.step ?? 0.34, nodes = [], kids = [];
  const add = (p, parent) => { nodes.push({ p, parent }); kids.push(0); if (parent >= 0) kids[parent]++; return nodes.length - 1; };
  let last = -1;
  const stems = s.stems ?? 1;
  for (let k = 0; k < stems; k++) {
    // The trunk, leaning and bending a little.
    let at = stems > 1 ? [random.normal() * 0.3, 0, random.normal() * 0.3] : [0, 0, 0], lean = [random.normal() * 0.05 * stems, random.normal() * 0.05 * stems];
    last = -1;
    const top = Math.max(step, s.fork ?? s.base * 0.95);
    for (let y = 0; y <= top; y += step) {
      last = add(at.slice(), last);
      lean = [lean[0] + random.normal() * 0.012, lean[1] + random.normal() * 0.012];
      at = [at[0] + lean[0] * step, y + step, at[2] + lean[1] * step];
    }
  }
  const near = new Int32Array(wants.length).fill(-1), gap = new Float64Array(wants.length).fill(Infinity), done = new Uint8Array(wants.length);
  let from = 0;
  const reach = s.reach ?? 6, kill = s.kill ?? 0.5;
  for (let round = 0; round < 260; round++) {
    for (let i = 0; i < wants.length; i++) {
      if (done[i]) continue;
      const w = wants[i];
      for (let j = from; j < nodes.length; j++) {
        const q = nodes[j].p, d = Math.hypot(w[0] - q[0], w[1] - q[1], w[2] - q[2]);
        if (d < gap[i]) { gap[i] = d; near[i] = j; }
      }
      if (gap[i] < kill) done[i] = 1;
    }
    from = nodes.length;
    const pull = new Map();
    for (let i = 0; i < wants.length; i++) {
      if (done[i] || gap[i] > reach) continue;
      const q = nodes[near[i]].p, w = wants[i], v = pull.get(near[i]) || [0, 0, 0], g = gap[i];
      v[0] += (w[0] - q[0]) / g; v[1] += (w[1] - q[1]) / g; v[2] += (w[2] - q[2]) / g;
      pull.set(near[i], v);
    }
    if (!pull.size) break;
    for (const [j, v] of pull) {
      const d = normalize(v), q = nodes[j].p, parent = nodes[j].parent;
      // A limb keeps some of its heading, bends a little upward and is never straight.
      const was = parent >= 0 ? normalize([q[0] - nodes[parent].p[0], q[1] - nodes[parent].p[1], q[2] - nodes[parent].p[2]]) : [0, 1, 0];
      const n = normalize([d[0] + was[0] * 0.55 + random.normal() * 0.16, d[1] + was[1] * 0.55 + 0.1 + random.normal() * 0.16, d[2] + was[2] * 0.55 + random.normal() * 0.16]);
      if (kids[j] > 4) continue;
      add([q[0] + n[0] * step, q[1] + n[1] * step, q[2] + n[2] * step], j);
    }
  }
  // Thickness by the pipe model: a limb carries what grows from it.
  const load = new Float64Array(nodes.length), order = new Int32Array(nodes.length);
  for (let i = nodes.length - 1; i >= 0; i--) {
    if (!kids[i]) load[i] = 1;
    const parent = nodes[i].parent;
    if (parent >= 0) { load[parent] += load[i]; order[parent] = Math.max(order[parent], order[i] + 1); }
  }
  const total = load[0] || 1, trunk = s.trunk ?? s.height * 0.017, thick = i => Math.max(0.012, trunk * Math.pow(load[i] / total, 0.46));
  const twigs = [], leaves = [];
  for (let i = 0; i < nodes.length; i++) {
    const { p, parent } = nodes[i];
    if (parent >= 0) twigs.push({ a: nodes[parent].p, b: p, ra: Math.min(thick(parent), thick(i) * 1.6), rb: thick(i) });
    if (order[i] > (s.leafy ?? 5) || p[1] < (s.floor ?? 0) * 0.8) continue;
    // A spray of leaves, turned outward and up, hanging a little at the rim.
    const mid = (s.base + s.height) / 2, out = normalize([p[0], (p[1] - mid) * 0.8, p[2]]);
    const many = Math.round(s.leaves * (0.7 + 0.6 * random())), spread = s.spread ?? 0.3, sprays = 4;
    for (let c = 0; c < sprays; c++) {
      const at = [p[0] + random.normal() * spread, p[1] + random.normal() * spread * 0.8, p[2] + random.normal() * spread], tone = random.range(0.82, 1.16);
      const face = normalize([out[0] * 0.55 + random.normal() * 0.4, out[1] * 0.4 + 0.6 + random.normal() * 0.35, out[2] * 0.55 + random.normal() * 0.4]);
      for (let k = 0; k < many / sprays; k++) {
        const q = [at[0] + random.normal() * spread * 0.5, at[1] + random.normal() * spread * 0.3, at[2] + random.normal() * spread * 0.5];
        if (q[1] < 0) continue;
        const n = normalize([face[0] + random.normal() * 0.42, face[1] + random.normal() * 0.42, face[2] + random.normal() * 0.42]);
        const d = normalize([random.normal(), random.normal() - 0.5, random.normal()]);
        leaves.push({ p: q, n, d, len: s.leaf * random.range(0.75, 1.3), wide: s.leaf * random.range(0.45, 0.72), tone: tone * random.range(0.8, 1.2) });
      }
    }
  }
  return { twigs, leaves };
}

// Tufts of needles: fine blades fanned round a twig's direction.
function needles(random, leaves, s) {
  return (p, dir, tone, many = s.leaves, loose = 0.05) => {
    for (let k = 0; k < many; k++) {
      const q = [p[0] + random.normal() * loose, p[1] + random.normal() * loose - 0.03, p[2] + random.normal() * loose];
      const d = normalize([dir[0] + random.normal() * 0.55, dir[1] - 0.2 + random.normal() * 0.4, dir[2] + random.normal() * 0.55]);
      const n = normalize([random.normal() * 0.6, 0.8 + random.normal() * 0.4, random.normal() * 0.6]);
      leaves.push({ p: q, n, d, len: s.leaf * random.range(0.8, 1.35), wide: s.leaf * random.range(0.16, 0.26), tone: tone * random.range(0.75, 1.2) });
    }
  };
}

// A spruce: boughs up the whole trunk, each hanging from it at its own angle,
// sweeping down and lifting at the tip, with side shoots and tufts of needles
// that hang under them. No two are as long, some are missing, one side is
// thinner than the other: seen from the side it is a ragged cone with the sky
// showing through the edges, not a stack of plates.
export function growSpruce(seed, s) {
  const random = makeRandom(seed), twigs = [], leaves = [], tuft = needles(random, leaves, s);
  const H = s.height, thin = random() * TAU, lean = random.range(-0.012, 0.012);
  twigs.push({ a: [0, 0, 0], b: [lean * H, H * 0.985, 0], ra: H * 0.015, rb: 0.02 });
  let a = random() * TAU;
  for (let y = s.base; y < H * 0.985; y += random.range(0.35, 1.65) * (0.028 + 0.052 * (1 - y / H))) {
    a += 2.4 + random.normal() * 0.5;
    const t = (y - s.base) / (H - s.base), c = Math.cos(a), z = Math.sin(a);
    // Longer and shorter stretches up the trunk, and the thin side.
    const waves = 1 + 0.13 * Math.sin(t * 23 + 2 * Math.cos(a - thin)) + 0.09 * Math.sin(t * 61 + a);
    const profile = s.width / 2 * (Math.pow(1 - t, s.taper ?? 0.95) * (1 - 0.35 * smooth(0.12, 0, t)) + 0.02) * waves * (1 - 0.2 * Math.max(0, Math.cos(a - thin)));
    const long = Math.max(0.12, profile * (random() < 0.16 ? random.range(0.35, 0.7) : random.range(0.78, 1.16))), tone = random.range(0.8, 1.18);
    const drop = (0.42 - 0.75 * t) * random.range(0.7, 1.3), lift = random.range(0.2, 0.42), steps = Math.max(2, Math.ceil(long / 0.17));
    let was = [lean * y, y, 0];
    for (let k = 1; k <= steps; k++) {
      const u = k / steps, r = u * long, bend = 0.12 * Math.sin(u * 5 + a * 3) * long * 0.2;
      const p = [lean * y + c * r - z * bend, y - drop * long * u + lift * long * u * u * u, z * r + c * bend];
      twigs.push({ a: was, b: p, ra: 0.028 * (1.2 - u), rb: 0.028 * (1.05 - u) });
      const dir = normalize([p[0] - was[0], p[1] - was[1], p[2] - was[2]]);
      if (u > 0.2) tuft(p, dir, tone);
      const shoot = 0.34 * long * Math.sin(Math.PI * Math.min(1, u * 0.8 + 0.16)) * random.range(0.5, 1.15);
      for (const side of [-1, 1]) for (let m = 0.13; m < shoot; m += 0.15) {
        // The shoots hang: the farther out, the lower.
        const q = [p[0] + (-z * side * 0.8 + c * 0.6) * m, p[1] - 0.34 * m - 0.25 * m * m, p[2] + (c * side * 0.8 + z * 0.6) * m];
        tuft(q, normalize([-z * side * 0.8 + c * 0.6, -0.45, c * side * 0.8 + z * 0.6]), tone * (1 - 0.15 * m));
      }
      was = p;
    }
  }
  return { twigs, leaves };
}

// A white pine: a straight trunk that shows between the limbs, limbs in loose
// tiers that reach out nearly level, each forking into sprays that carry flat
// plumes of needles on their ends; the upper limbs climb, the crown is broad
// and broken, and the lowest limbs are bare or gone.
export function growPine(seed, s) {
  const random = makeRandom(seed), twigs = [], leaves = [], tuft = needles(random, leaves, s);
  const H = s.height, sway = y => 0.16 * Math.sin(y * 0.42 + seed);
  let low = [0, 0, 0];
  for (let k = 1; k <= 12; k++) { const y = H * 0.97 * k / 12, p = [sway(y), y, 0.5 * sway(y + 3)]; twigs.push({ a: low, b: p, ra: H * 0.0175 * (1.03 - (k - 1) / 12), rb: H * 0.0175 * (1.03 - k / 12) }); low = p; }
  const plume = (p, dir, size, tone) => {
    const many = Math.round(36 * size);
    for (let k = 0; k < many; k++) {
      const a = random() * TAU, r = Math.sqrt(random()) * size, up = (1 - (r / size) ** 2) * 0.24 * size;
      tuft([p[0] + Math.cos(a) * r + dir[0] * 0.3 * size, p[1] + up + random.normal() * 0.05, p[2] + Math.sin(a) * r + dir[2] * 0.3 * size], normalize([Math.cos(a) + dir[0], 0.35, Math.sin(a) + dir[2]]), tone, s.leaves, 0.07);
    }
  };
  for (let y = s.base; y < H * 0.99; y += random.range(0.6, 1.4) * (0.54 - 0.2 * y / H)) {
    const t = (y - s.base) / (H - s.base), limbs = 3 + Math.floor(random() * 2.4), turn = random() * TAU;
    for (let b = 0; b < limbs; b++) {
      const a = turn + (b + random.range(-0.25, 0.25)) * TAU / limbs, c = Math.cos(a), z = Math.sin(a);
      const wide = s.width / 2 * Math.pow(Math.sin(Math.PI * Math.min(1, 0.2 + 0.8 * (1 - t) ** 0.8)), 0.55) * (1 - 0.88 * smooth(0.42, 1, t));
      const long = Math.max(0.35, wide * random.range(0.42, 1.18)), climb = 0.04 + 0.62 * t * t + random.normal() * 0.1, tone = random.range(0.85, 1.15);
      let was = [sway(y), y, 0.5 * sway(y + 3)];
      const root = was, steps = Math.max(2, Math.ceil(long / 0.4));
      for (let k = 1; k <= steps; k++) {
        const u = k / steps, r = u * long, p = [root[0] + c * r, y + climb * r - 0.05 * long * Math.sin(u * 3), root[2] + z * r];
        twigs.push({ a: was, b: p, ra: 0.055 * (1.25 - u), rb: 0.055 * (1.02 - u) });
        if (u > 0.38 || t > 0.8) for (const side of u === 1 ? [0] : [-1, 1]) {
          const out = side ? random.range(0.25, 0.62) * (0.35 + 0.3 * long) : 0.12, q = [p[0] + (c * 0.75 - z * side) * out, p[1] + 0.12 * out + random.normal() * 0.05, p[2] + (z * 0.75 + c * side) * out];
          twigs.push({ a: p, b: q, ra: 0.022, rb: 0.012 });
          if (random() < 0.86) plume(q, [c, 0, z], random.range(0.34, 0.62) * (1.05 - 0.35 * t), tone * random.range(0.88, 1.1));
        }
        was = p;
      }
    }
  }
  plume([low[0], H * 0.975, low[2]], [0, 0, 0], 0.34, 1);
  return { twigs, leaves };
}

// ---------------------------------------------------------------------------
// Drawing.

// How the leaves fill space: for the sky's light and for what little sun
// filters through several layers.
function density(tree, cell) {
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const { p } of tree.leaves) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); }
  lo = lo.map(v => v - cell); const n = hi.map((v, k) => Math.ceil((v - lo[k]) / cell) + 2);
  const grid = new Float32Array(n[0] * n[1] * n[2]);
  for (const { p, len, wide } of tree.leaves) {
    // Leaf area per volume, shared among the eight cells round it.
    const g = p.map((v, k) => (v - lo[k]) / cell - 0.5), i = g.map(Math.floor), f = g.map((v, k) => v - i[k]);
    for (let c = 0; c < 8; c++) {
      const x = i[0] + (c & 1), y = i[1] + (c >> 1 & 1), z = i[2] + (c >> 2);
      if (x < 0 || y < 0 || z < 0 || x >= n[0] || y >= n[1] || z >= n[2]) continue;
      grid[(z * n[1] + y) * n[0] + x] += (c & 1 ? f[0] : 1 - f[0]) * (c >> 1 & 1 ? f[1] : 1 - f[1]) * (c >> 2 ? f[2] : 1 - f[2]) * len * wide * 0.785 / cell ** 3;
    }
  }
  // The leaf area a ray from p meets (half of it square on).
  return (p, d, far = 30) => {
    let sum = 0;
    for (let t = cell * 1.2; t < far; t += cell) {
      const x = Math.floor((p[0] + d[0] * t - lo[0]) / cell), y = Math.floor((p[1] + d[1] * t - lo[1]) / cell), z = Math.floor((p[2] + d[2] * t - lo[2]) / cell);
      if (x < 0 || y < 0 || z < 0 || x >= n[0] || y >= n[1] || z >= n[2]) break;
      sum += grid[(z * n[1] + y) * n[0] + x];
    }
    return sum * cell * 0.5;
  };
}

// Draws every leaf and twig along -w of the frame (u, v, w) into a depth
// buffer; `hit` gets the primitive's index where it is in front.
function raster(tree, frame, { W, H, scale, cx, cy }, depth, hit) {
  const [u, v, w] = frame, dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const plot = (x, y, z, id) => {
    const i = y * W + x;
    if (z > depth[i]) { depth[i] = z; if (hit) hit[i] = id; }
  };
  tree.leaves.forEach((leaf, id) => {
    // An ellipse in the leaf's plane, as it looks from here.
    const { p, n, d } = leaf, along = dot(d, n), a = normalize([d[0] - n[0] * along, d[1] - n[1] * along, d[2] - n[2] * along]);
    const b = [n[1] * a[2] - n[2] * a[1], n[2] * a[0] - n[0] * a[2], n[0] * a[1] - n[1] * a[0]];
    const ax = dot(a, u) * leaf.len / 2 * scale, ay = dot(a, v) * leaf.len / 2 * scale, bx = dot(b, u) * leaf.wide / 2 * scale, by = dot(b, v) * leaf.wide / 2 * scale;
    const px = dot(p, u) * scale + cx, py = dot(p, v) * scale + cy, pz = dot(p, w);
    let det = ax * by - ay * bx;
    if (Math.abs(det) < 0.6) det = 0.6 * (Math.sign(det) || 1);   // edge on it is still a line
    const rx = Math.hypot(ax, bx) + 0.5, ry = Math.hypot(ay, by) + 0.5;
    for (let y = Math.max(0, Math.floor(py - ry)); y <= Math.min(H - 1, Math.ceil(py + ry)); y++) {
      for (let x = Math.max(0, Math.floor(px - rx)); x <= Math.min(W - 1, Math.ceil(px + rx)); x++) {
        const dx = x + 0.5 - px, dy = y + 0.5 - py, s = (dx * by - dy * bx) / det, t = (dy * ax - dx * ay) / det;
        // Pointed at both ends.
        if (Math.abs(s) > 1 || Math.abs(t) > 1 - s * s * 0.92) continue;
        plot(x, y, pz + (dot(a, w) * s * leaf.len + dot(b, w) * t * leaf.wide) / 2, id);
      }
    }
  });
  tree.twigs.forEach((twig, k) => {
    const id = -2 - k, x0 = dot(twig.a, u) * scale + cx, y0 = dot(twig.a, v) * scale + cy, x1 = dot(twig.b, u) * scale + cx, y1 = dot(twig.b, v) * scale + cy;
    const z0 = dot(twig.a, w), z1 = dot(twig.b, w), dx = x1 - x0, dy = y1 - y0, l2 = dx * dx + dy * dy || 1e-6, r = Math.max(twig.ra, twig.rb) * scale + 1;
    for (let y = Math.max(0, Math.floor(Math.min(y0, y1) - r)); y <= Math.min(H - 1, Math.ceil(Math.max(y0, y1) + r)); y++) {
      for (let x = Math.max(0, Math.floor(Math.min(x0, x1) - r)); x <= Math.min(W - 1, Math.ceil(Math.max(x0, x1) + r)); x++) {
        const t = clamp(((x + 0.5 - x0) * dx + (y + 0.5 - y0) * dy) / l2), off = Math.hypot(x + 0.5 - x0 - dx * t, y + 0.5 - y0 - dy * t);
        const rad = Math.max(0.55, (twig.ra + (twig.rb - twig.ra) * t) * scale);
        if (off > rad) continue;
        plot(x, y, z0 + (z1 - z0) * t + Math.sqrt(Math.max(0, rad * rad - off * off)) / scale, id);
      }
    }
  });
}

// The sun's height for the baked light.
const SUN_RISE = 36 * Math.PI / 180;
export const SUNS = [0, TAU / 3, -TAU / 3].map(a => [Math.sin(a) * Math.cos(SUN_RISE), Math.sin(SUN_RISE), Math.cos(a) * Math.cos(SUN_RISE)]);

// Draws a tree into a w x h cell, its foot at the middle of the bottom edge,
// `yards` tall. Returns { sun: Float32 (w*h*3), sky, leaf, alpha: Float32 (w*h) }.
export function drawTree(tree, { w, h, yards, over = 3 }) {
  const W = w * over, H = h * over, scale = H / yards;
  const view = { W, H, scale, cx: W / 2, cy: 0 };
  const depth = new Float32Array(W * H).fill(-Infinity), hit = new Int32Array(W * H).fill(-1);
  // Seen from a little above, as the game's cameras do.
  const tip = 0.09, frame = [[1, 0, 0], [0, Math.cos(tip), -Math.sin(tip)], [0, Math.sin(tip), Math.cos(tip)]];
  raster(tree, frame, view, depth, hit);
  const through = density(tree, 0.32);
  // Per leaf: the sky it sees, and its light from each sun before shadows.
  const domes = Array.from({ length: 28 }, (_, i) => { const y = (i + 0.5) / 28, r = Math.sqrt(1 - y * y), a = i * 2.39996; return [Math.cos(a) * r, y, Math.sin(a) * r]; });
  const nLeaf = tree.leaves.length, sky = new Float32Array(nLeaf), veil = SUNS.map(() => new Float32Array(nLeaf));
  tree.leaves.forEach((leaf, i) => {
    let sum = 0, all = 0;
    for (const d of domes) {
      const facing = Math.abs(leaf.n[0] * d[0] + leaf.n[1] * d[1] + leaf.n[2] * d[2]) * 0.7 + 0.3;
      sum += facing * Math.exp(-1.25 * through(leaf.p, d)); all += facing;
    }
    sky[i] = sum / all;
    SUNS.forEach((d, k) => { veil[k][i] = through(leaf.p, d); });
  });
  // Shadow maps, one per sun.
  const size = 1536, reach = Math.max(yards, w / h * yards) * 1.35;
  const maps = SUNS.map(sun => {
    const side = normalize([sun[2], 0, -sun[0]]), up = [sun[1] * side[2] - sun[2] * side[1], sun[2] * side[0] - sun[0] * side[2], sun[0] * side[1] - sun[1] * side[0]];
    const map = new Float32Array(size * size).fill(-Infinity), at = [0, yards / 2, 0], s = size / reach, dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const box = { W: size, H: size, scale: s, cx: size / 2 - dot(at, side) * s, cy: size / 2 - dot(at, up) * s };
    raster(tree, [side, up, sun], box, map, null);
    return p => {
      // Five taps over a leaf's half shadow.
      const x = dot(p, side) * s + box.cx, y = dot(p, up) * s + box.cy, z = dot(p, sun) + 0.09;
      let lit = 0;
      for (const [ox, oy] of [[0, 0], [4, 1.5], [-1.5, 4], [-4, -1.5], [1.5, -4]]) {
        const i = Math.floor(x + ox), j = Math.floor(y + oy);
        if (i < 0 || j < 0 || i >= size || j >= size || map[j * size + i] <= z) lit++;
      }
      return lit / 5;
    };
  });
  const out = { w, h, sun: new Float32Array(w * h * 3), sky: new Float32Array(w * h), leaf: new Float32Array(w * h), alpha: new Float32Array(w * h) };
  const [u, v, back] = frame;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, id = hit[i];
    if (id === -1) continue;
    const o = (h - 1 - Math.floor(y / over)) * w + Math.floor(x / over);   // rows run top to bottom
    const a = (x + 0.5 - view.cx) / scale, b = (y + 0.5 - view.cy) / scale, z = depth[i];
    const p = [0, 1, 2].map(k => u[k] * a + v[k] * b + back[k] * z);
    out.alpha[o]++;
    if (id >= 0) {
      const leaf = tree.leaves[id];
      let n = leaf.n;
      if (n[0] * back[0] + n[1] * back[1] + n[2] * back[2] < 0) n = [-n[0], -n[1], -n[2]];
      for (let k = 0; k < 3; k++) {
        const l = SUNS[k], c = n[0] * l[0] + n[1] * l[1] + n[2] * l[2];
        // Sunlit from this side, or glowing with the sun behind it; and some
        // of what the leaves above let through, the deeper the less.
        const own = c > 0 ? 0.18 + 0.82 * c : 0.1 + 0.5 * -c;
        out.sun[o * 3 + k] += leaf.tone * (own * maps[k](p) + 0.16 * Math.exp(-0.8 * veil[k][id]));
      }
      out.sky[o] += leaf.tone * sky[id];
      out.leaf[o]++;
    } else {
      // Bark: a round limb.
      const twig = tree.twigs[-2 - id], d = normalize([twig.b[0] - twig.a[0], twig.b[1] - twig.a[1], twig.b[2] - twig.a[2]]);
      const rel = [p[0] - twig.a[0], p[1] - twig.a[1], p[2] - twig.a[2]], t = rel[0] * d[0] + rel[1] * d[1] + rel[2] * d[2];
      const n = normalize([rel[0] - d[0] * t, rel[1] - d[1] * t, rel[2] - d[2] * t]);
      const grain = 0.82 + 0.36 * Math.abs(Math.sin(a * 23 + Math.sin(b * 5) * 2) * Math.sin(b * 2.3 + a * 9));
      for (let k = 0; k < 3; k++) out.sun[o * 3 + k] += grain * (Math.max(0, n[0] * SUNS[k][0] + n[1] * SUNS[k][1] + n[2] * SUNS[k][2]) * maps[k](p) + 0.05);
      let s = 0;
      for (let k = 0; k < 28; k += 4) s += Math.exp(-1.25 * through(p, domes[k])) * (0.5 + 0.5 * Math.max(0, n[0] * domes[k][0] + n[1] * domes[k][1] + n[2] * domes[k][2]));
      out.sky[o] += grain * s / 7;
    }
  }
  for (let i = 0; i < w * h; i++) {
    const n = out.alpha[i];
    if (!n) continue;
    for (let k = 0; k < 3; k++) out.sun[i * 3 + k] /= n;
    out.sky[i] /= n; out.leaf[i] /= n; out.alpha[i] = n / (over * over);
  }
  return out;
}
