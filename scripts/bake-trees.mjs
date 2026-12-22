// Bakes the trees round the practice facility into two pictures in dist/art/
// (see scripts/bake/tree.mjs for how they grow and dist/js/env/trees.js for
// how they are lit):
//   trees-sun.png  the sun's light with the sun behind the camera (red) and
//                  120 degrees to its right (green) and left (blue)
//   trees-form.png the sky's light (red), coverage (green), leaf or bark (blue)
// node scripts/bake-trees.mjs                writes both
// node scripts/bake-trees.mjs preview oak …  writes lit previews to test-results/
import { mkdir, writeFile } from 'node:fs/promises';
import { ATLAS, SPECIES } from '../dist/js/env/treeatlas.js';
import { drawTree, growBroadleaf, growPine, growSpruce } from './bake/tree.mjs';
import { encodePng } from './bake/png.mjs';

const RECIPES = {
  oak: { seed: 11, grow: growBroadleaf, height: 13, base: 2.3, width: 13.4, masses: 19, lump: 0.42, wants: 3000, leaves: 76, leaf: 0.115 },
  // Wide and lopsided, a shoulder on one side and a low limb on the other.
  oak2: { seed: 29, grow: growBroadleaf, height: 12.4, base: 2, width: 12.6, wants: 2500, leaves: 76, leaf: 0.115, kill: 0.46,
    crown: [[-3.7, 6.0, 0.5, 2.0], [-2.3, 8.7, -0.6, 1.9], [0.5, 10.3, 0.4, 1.8], [3.0, 8.3, 0.2, 2.0], [4.6, 5.6, -0.5, 1.5], [1.3, 6.0, 1.6, 1.8], [-1.2, 5.2, 1.2, 1.5], [0, 7.4, -1.5, 1.8], [-5.2, 4.2, 0, 0.9], [2.6, 4.2, 0.4, 1.1]] },
  maple: { seed: 37, grow: growBroadleaf, height: 14.4, base: 1.9, width: 10.6, masses: 17, lump: 0.46, wants: 2900, leaves: 76, leaf: 0.12, vase: -0.12 },
  // Two leaders, one the taller, and the cleft between them.
  linden: { seed: 41, grow: growBroadleaf, height: 15, base: 2, width: 9.4, wants: 2700, leaves: 80, leaf: 0.11, kill: 0.46,
    crown: [[-1.5, 13.0, 0, 1.3], [-2.3, 11.6, 0.5, 1.3], [-1.0, 11.0, -0.4, 1.4], [-2.9, 9.6, 0.2, 1.5], [-2.7, 7.4, 0, 1.7], [1.7, 11.0, 0.2, 1.1], [2.6, 9.8, -0.2, 1.3], [2.2, 8.2, 0.3, 1.6], [3.0, 6.6, 0, 1.3], [2.0, 5.0, 0.5, 1.4], [0, 8.6, 0.6, 1.4], [0.2, 6.6, 1.2, 1.6], [-1.6, 5.3, 0.6, 1.4], [0.2, 4.2, -0.4, 1.0], [-3.4, 5.6, -0.2, 0.8]] },
  // Open: each limb holds up its own cloud of leaves, with sky between them.
  ash: { seed: 59, grow: growBroadleaf, height: 15.4, base: 4.2, width: 10.4, wants: 2300, leaves: 66, leaf: 0.11, spread: 0.3, kill: 0.44,
    crown: [[0.6, 14.2, 0, 0.9], [-0.4, 13.2, 0.3, 1.1], [1.7, 13.0, -0.2, 1.0], [-2.2, 12.3, 0.4, 1.1], [-1.0, 11.3, -0.4, 1.3], [0.9, 11.4, 0.7, 1.2], [3.0, 11.6, -0.3, 1.0], [2.5, 10.3, 0.3, 1.1], [-3.3, 10.6, 0, 1.0], [-3.9, 9.1, 0.2, 0.9], [-2.4, 9.3, 0.6, 1.2], [0, 9.4, 0.9, 1.2], [4.1, 9.0, 0.3, 0.8], [3.0, 8.4, -0.3, 1.1], [1.3, 7.8, 0.5, 1.1], [-1.4, 7.5, 0.7, 1.0], [-3.3, 7.3, -0.2, 0.7], [3.6, 6.9, 0.2, 0.6], [2.2, 6.3, 0.1, 0.7]] },
  // A young tree of the wood's edge: one leader off to a side, low limbs reaching for the light.
  edge2: { seed: 73, grow: growBroadleaf, height: 9.4, base: 0.1, width: 7.4, wants: 2600, leaves: 66, leaf: 0.095, floor: 0.1, fork: 0.8, spread: 0.26, kill: 0.42,
    crown: [[0.9, 8.3, 0, 0.8], [0.6, 7.2, 0.2, 1.1], [1.5, 6.2, -0.2, 1.1], [-0.5, 5.9, 0.4, 1.2], [-1.9, 5.3, 0, 0.9], [0.8, 4.6, 0.7, 1.4], [2.4, 4.3, 0, 1.0], [-1.4, 3.6, 0.6, 1.4], [-2.8, 3.1, 0, 0.8], [1.9, 2.6, 0.5, 1.3], [0, 2.2, 0.9, 1.4], [-2.1, 1.5, 0.4, 1.1], [2.9, 1.2, 0.2, 0.8]] },
  edge: { seed: 71, grow: growBroadleaf, height: 9, base: 0.2, width: 9.4, masses: 17, lump: 0.44, wants: 3000, leaves: 66, leaf: 0.095, floor: 0.1, fork: 0.9, vase: -0.14, spread: 0.24 },
  spruce: { seed: 83, grow: growSpruce, height: 15.4, base: 0.45, width: 7.2, leaves: 6, leaf: 0.16 },
  pine: { seed: 97, grow: growPine, height: 14.6, base: 3.4, width: 7.6, leaves: 5, leaf: 0.19 },
  poplar: { seed: 101, grow: growBroadleaf, height: 15.6, base: 1.2, width: 5.6, masses: 24, lump: 0.7, wants: 2600, leaves: 92, leaf: 0.105, trunk: 0.2 },
  brush: { seed: 113, grow: growBroadleaf, height: 3.7, base: -0.9, width: 7.4, masses: 13, lump: 0.7, wants: 2200, leaves: 44, leaf: 0.075, floor: 0.05, fork: 0.2, stems: 7, step: 0.2, kill: 0.26, spread: 0.17, trunk: 0.05 },
  brush2: { seed: 127, grow: growBroadleaf, height: 3.6, base: -1.1, width: 7.2, masses: 10, lump: 0.64, wants: 2000, leaves: 46, leaf: 0.08, floor: 0.05, fork: 0.2, stems: 6, step: 0.2, kill: 0.26, spread: 0.17, trunk: 0.05 },
};

const [mode, ...names] = process.argv.slice(2);
const preview = mode === 'preview';
const chosen = preview && names.length ? names : Object.keys(RECIPES);
const drawn = {};
for (const name of chosen) {
  const recipe = RECIPES[name], cell = SPECIES[name], t = Date.now();
  const tree = recipe.grow(recipe.seed, recipe);
  drawn[name] = drawTree(tree, { w: cell.w, h: cell.h, yards: cell.yards, over: 3 });
  console.log(name, tree.leaves.length, 'leaves,', tree.twigs.length, 'twigs,', ((Date.now() - t) / 1000).toFixed(1) + ' s');
}

if (preview) {
  // Four suns on a plain sky, roughly as the game lights and grades them.
  await mkdir('test-results', { recursive: true });
  const srgb = v => { v = v * 1.05; v = v * (2.51 * v + 0.03) / (v * (2.43 * v + 0.59) + 0.14); return Math.round(255 * Math.pow(Math.min(1, Math.max(0, v)), 1 / 2.2)); };
  for (const name of chosen) {
    const d = drawn[name], views = [0, 70, -100, 180], W = d.w * views.length, data = new Uint8Array(W * d.h * 3);
    views.forEach((deg, n) => {
      const weights = [0, 120, -120].map(a => Math.max(0, (1 + 2 * Math.cos((deg - a) * Math.PI / 180)) / 3)), total = weights.reduce((a, b) => a + b);
      for (let y = 0; y < d.h; y++) for (let x = 0; x < d.w; x++) {
        const i = y * d.w + x, o = (y * W + n * d.w + x) * 3, a = d.alpha[i];
        const sun = weights.reduce((s, w, k) => s + w / total * d.sun[i * 3 + k], 0), bg = [0.25, 0.42, 0.7];
        const leaf = [0.07, 0.112, 0.026], bark = [0.12, 0.1, 0.08];
        for (let c = 0; c < 3; c++) {
          const albedo = bark[c] + (leaf[c] - bark[c]) * d.leaf[i];
          data[o + c] = srgb(bg[c] * (1 - a) + a * albedo * (sun * [3.6, 3.3, 2.8][c] + d.sky[i] * [0.7, 0.9, 1.2][c]));
        }
      }
    });
    await writeFile(`test-results/tree-${name}.png`, encodePng(W, d.h, 3, data));
  }
} else {
  const { width: W, height: H } = ATLAS, levels = 40;
  const sun = new Uint8Array(W * H * 3), form = new Uint8Array(W * H * 3);
  const step = v => Math.round(Math.round(Math.min(1, Math.max(0, v)) * levels) / levels * 255);
  for (const [name, d] of Object.entries(drawn)) {
    const cell = SPECIES[name];
    fill(d);
    for (let y = 0; y < d.h; y++) for (let x = 0; x < d.w; x++) {
      const i = y * d.w + x, o = ((cell.y + y) * W + cell.x + x) * 3;
      for (let k = 0; k < 3; k++) sun[o + k] = step(d.sun[i * 3 + k] / 1.2);
      form[o] = step(d.sky[i] / 1.2); form[o + 1] = Math.round(d.alpha[i] * 9) * 28; form[o + 2] = step(d.leaf[i]);
    }
  }
  await mkdir('dist/art', { recursive: true });
  for (const [file, data] of [['trees-sun', sun], ['trees-form', form]]) {
    const png = encodePng(W, H, 3, data);
    await writeFile(`dist/art/${file}.png`, png);
    console.log(`dist/art/${file}.png`, Math.round(png.length / 1024) + ' KB');
  }
}

// Empty texels take the light of the covered ones round them (smaller and
// smaller pictures, then back up), so that filtering at a leaf's edge mixes in
// more leaf, not black.
function fill(d) {
  const channels = [0, 1, 2].map(k => ({ get: i => d.sun[i * 3 + k], set: (i, v) => { d.sun[i * 3 + k] = v; } }));
  channels.push({ get: i => d.sky[i], set: (i, v) => { d.sky[i] = v; } }, { get: i => d.leaf[i], set: (i, v) => { d.leaf[i] = v; } });
  const { w, h } = d, pyramid = [{ w, h, v: channels.map(c => Float32Array.from({ length: w * h }, (_, i) => c.get(i) * d.alpha[i])), a: d.alpha.slice() }];
  while (pyramid.at(-1).w > 2 && pyramid.at(-1).h > 2) {
    const p = pyramid.at(-1), nw = p.w >> 1, nh = p.h >> 1, q = { w: nw, h: nh, v: channels.map(() => new Float32Array(nw * nh)), a: new Float32Array(nw * nh) };
    for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const from = (y * 2 + j) * p.w + x * 2 + i, to = y * nw + x;
      q.a[to] += p.a[from] / 4; q.v.forEach((v, k) => { v[to] += p.v[k][from] / 4; });
    }
    pyramid.push(q);
  }
  for (let i = 0; i < w * h; i++) {
    if (d.alpha[i] > 0) continue;
    const x = i % w, y = Math.floor(i / w);
    for (let l = 1; l < pyramid.length; l++) {
      const p = pyramid[l], at = Math.min(p.h - 1, y >> l) * p.w + Math.min(p.w - 1, x >> l);
      if (p.a[at] < 1e-4) continue;
      channels.forEach((c, k) => c.set(i, p.v[k][at] / p.a[at]));
      break;
    }
  }
}
