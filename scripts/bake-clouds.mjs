// Bakes the clouds into panoramas in dist/art/ (scripts/bake/cloud.mjs says
// how, dist/js/env/sky.js reads them):
//   clouds-day.png  fair-weather cumulus and a little ice cloud, sun high
//   clouds-low.png  torn banks of low cloud under streaks of ice cloud, sun low
// Red is the sun's light on the cloud, green the sky's, blue how much of the
// sky it covers. The picture goes once round, starting at the sun.
// node scripts/bake-clouds.mjs [preview] [day|low]
import { availableParallelism } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { cirrus, drawSky, makeBank, makeCloud, CURVE } from './bake/cloud.mjs';
import { makeRandom } from './bake/tree.mjs';
import { encodePng } from './bake/png.mjs';

const RAD = Math.PI / 180, TAU = Math.PI * 2;
const SKIES = {
  day: {
    sunRise: 38 * RAD, seed: 21, count: 210, base: 1.25, clear: 3.1,
    shapes: [[2.8, 1.1, 4], [2.1, 0.9, 3], [1.5, 0.7, 2], [3.4, 1.1, 5], [2.5, 1.3, 3], [1.2, 0.5, 2], [3, 0.8, 4], [1, 0.4, 1], [2, 1.0, 2], [3.9, 1.4, 6]],
    sheet: { amount: 0.34, wind: 0.9, cover: 0.5 },
  },
  low: {
    // Evening banks: [length, depth, thickness], all lying along the wind.
    sunRise: 9 * RAD, seed: 34, count: 84, base: 2.2, clear: 7.5, banks: true,
    shapes: [[7, 2.2, 0.2], [5, 1.5, 0.15], [9, 2.8, 0.24], [3.4, 1.2, 0.11], [6, 3, 0.2], [4.4, 2.2, 0.17], [8, 1.6, 0.14]],
    sheet: { amount: 0.72, wind: 0.35, cover: 0.42 },
  },
};

function shapeOf(sky, i) {
  const [wide, a, b] = sky.shapes[i], seed = sky.seed * 100 + i;
  const shape = sky.banks ? makeBank(seed, { wide, deep: a, tall: b, sunRise: sky.sunRise, cell: Math.max(0.022, wide / 240) })
    : makeCloud(seed, { wide, tall: a, towers: b, sunRise: sky.sunRise, cell: Math.max(0.016, wide / 150) });
  // Shared between the threads that draw the sky.
  const share = a => { const b = new Float32Array(new SharedArrayBuffer(a.byteLength)); b.set(a); return b; };
  return { ...shape, density: share(shape.density), lit: { ...shape.lit, sun: share(shape.lit.sun), sky: share(shape.lit.sky) } };
}

function field(sky, shapes) {
  const random = makeRandom(sky.seed), clouds = [];
  let tries = 0;
  while (clouds.length < sky.count && tries++ < 9000) {
    // In streets and groups, more of them the farther out, none in front of the sun.
    const far = sky.clear + (44 - sky.clear) * Math.pow(random(), 0.62), a = random() * TAU, x = Math.cos(a) * far, z = Math.sin(a) * far;
    const crowd = Math.sin(x * 0.33 + z * 0.21 + 1) * Math.sin(z * 0.27 - x * 0.12 + 2);
    if (crowd < random() * 1.1 - 0.75) continue;
    const off = Math.abs(((a + Math.PI) % TAU) - Math.PI);
    if (off < 0.42 && far < 14) continue;
    const size = 0.65 + 0.6 * random(), shape = shapes[Math.floor(random() * shapes.length)];
    if (clouds.some(c => Math.hypot(c.x - x, c.z - z) < 0.62 * (c.size * c.shape.radius + size * shape.radius))) continue;
    clouds.push({ x, z, y: sky.base * (0.96 + 0.08 * random()) - far * far / 12740, size, shape, mirror: random() < 0.5 });
  }
  return clouds;
}

if (!isMainThread) {
  const { name, shapes, width, height, samples } = workerData, sky = SKIES[name];
  const clouds = shapes && field(sky, shapes), sheet = cirrus(sky.seed + 7, sky.sheet);
  parentPort.on('message', job => {
    if (job.shape !== undefined) parentPort.postMessage(shapeOf(sky, job.shape));
    else parentPort.postMessage(drawSky({ clouds, sheet, sunRise: sky.sunRise, width, height, rows: job.rows, samples }));
  });
} else {
  const args = process.argv.slice(2), preview = args.includes('preview'), names = Object.keys(SKIES).filter(n => args.includes(n)), chosen = names.length ? names : Object.keys(SKIES);
  const width = preview ? 2048 : 4096, height = preview ? 384 : 768, samples = preview ? 1 : 2;
  for (const name of chosen) {
    const start = Date.now(), out = new Float32Array(width * height * 3);
    const shapes = await deal(SKIES[name].shapes.map((_, shape) => ({ shape })), { name });
    console.log(name, shapes.length, 'clouds built,', ((Date.now() - start) / 1000).toFixed(0) + ' s');
    const strips = Array.from({ length: height / 8 }, (_, i) => ({ rows: [i * 8, i * 8 + 8] }));
    (await deal(strips, { name, shapes, width, height, samples })).forEach((data, i) => out.set(data, strips[i].rows[0] * width * 3));
    console.log(name, ((Date.now() - start) / 1000).toFixed(0) + ' s');
    if (preview) {
      const srgb = v => { v = v * (2.51 * v + 0.03) / (v * (2.43 * v + 0.59) + 0.14); return Math.round(255 * Math.min(1, Math.max(0, v)) ** (1 / 2.2)); };
      // Turned so that the sun is in the middle; elevation linear, 0 to 45.
      const W = 2048, H = 256, data = new Uint8Array(W * H * 3), low = name === 'low';
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const e = (1 - y / H) * 45, row = Math.min(height - 1, Math.floor((1 - Math.pow(e / 90, CURVE)) * height)), col = (Math.floor(x / W * width) + width / 2) % width, o = (row * width + col) * 3;
        const h = Math.exp(-e / 9), sky = low ? [0.22 + 0.9 * h, 0.32 + 0.42 * h, 0.55 + 0.1 * h] : [0.16 + 0.6 * h, 0.36 + 0.6 * h, 0.85 + 0.35 * h];
        const sun = low ? [1.5, 0.85, 0.45] : [1.25, 1.2, 1.1], amb = low ? [0.3, 0.32, 0.45] : [0.42, 0.5, 0.65], cover = out[o + 2] * (1 - Math.exp(-e / 1.6));
        for (let c = 0; c < 3; c++) data[(y * W + x) * 3 + c] = srgb(0.75 * (sky[c] * (1 - cover) + cover * (out[o] * sun[c] + out[o + 1] * amb[c])));
      }
      await mkdir('test-results', { recursive: true });
      await writeFile(`test-results/clouds-${name}.png`, encodePng(W, H, 3, data));
    } else {
      const data = new Uint8Array(width * height * 3), levels = 90, step = v => Math.round(Math.round(clamp01(v) * levels) / levels * 255);
      for (let i = 0; i < width * height; i++) { data[i * 3] = step(out[i * 3] / 1.6); data[i * 3 + 1] = step(out[i * 3 + 1]); data[i * 3 + 2] = Math.round(clamp01(out[i * 3 + 2]) * 255); }
      const png = encodePng(width, height, 3, data);
      await writeFile(`dist/art/clouds-${name}.png`, png);
      console.log(`dist/art/clouds-${name}.png`, Math.round(png.length / 1024) + ' KB');
    }
  }
}

// Hands the jobs to a thread per core as each comes free; the answers in order.
function deal(jobs, data) {
  const answers = [];
  let next = jobs.length;
  return Promise.all(Array.from({ length: Math.min(availableParallelism(), jobs.length) }, () => new Promise((done, fail) => {
    const worker = new Worker(fileURLToPath(import.meta.url), { workerData: data });
    let at;
    const give = () => { if (next > 0) worker.postMessage(jobs[at = --next]); else { worker.terminate(); done(); } };
    worker.on('message', answer => { answers[at] = answer; give(); });
    worker.on('error', fail);
    give();
  }))).then(() => answers);
}

function clamp01(v) { return Math.min(1, Math.max(0, v)); }
