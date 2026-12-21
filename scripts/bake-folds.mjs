// Bakes the relief of the uniform, cloth wrinkled by simulation
// (scripts/bake/cloth.mjs), into dist/art/folds.png, a normal map laid out as
// dist/js/athletes/folds.js describes. Run by hand when the clothes change:
//   node scripts/bake-folds.mjs            writes the map (a few minutes)
//   node scripts/bake-folds.mjs torso ...  only these panels, as shaded pictures in test-results/
import { mkdir, writeFile } from 'node:fs/promises';
import { drape, makeNoise, reader } from './bake/cloth.mjs';
import { encodePng } from './bake/png.mjs';

const MM = 914.4;   // a yard
const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);
const step = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };   // (either way round)
const hump = (v, c, w) => { const d = (v - c) / w; return Math.exp(-d * d); };
const around = (u, c) => { const d = u - c; return d - Math.round(d); };
// Spare cloth of `amount` across a direction at angle a (the folds run along it), and a pull along it.
const across = (a, amount, pull = 0) => { const c = Math.cos(a), s = Math.sin(a); return [amount * s * s - pull * c * c, amount * c * c - pull * s * s, -(amount + pull) * s * c]; };
const add = (...parts) => parts.reduce((sum, p) => [sum[0] + p[0], sum[1] + p[1], sum[2] + p[2]], [0, 0, 0]);

// The jersey from inside the belt to the collar, as one sheet: 1.2 yd round
// (between the girth of the belly and of the pads), y in yards above the waist
// joint from -0.04 to 0.615.
const JERSEY = { y0: -0.04, y1: 0.615, round: 1.22 };
function jersey() {
  const n = makeNoise(5), round = JERSEY.round, tall = JERSEY.y1 - JERSEY.y0;
  return {
    width: round * MM, height: tall * MM, seed: 11, bend: 0.2, thick: 15, soft: 3, relief: 0.75, pull: 0.012,
    strain(u, v) {
      const y = JERSEY.y0 + v * tall, front = Math.abs(around(u, 0.75)) < 0.25, face = front ? around(u, 0.75) : around(u, 0.25);
      const patch = 0.55 + 0.75 * n(u * 5, y * 6, 5), drift = n(u * 4 + 1.7, y * 4, 4);
      const under = 1 - step(0.3, 0.4, y);
      // Hanging from the pads and drawn in at the belt, more at the sides than in the middle.
      const hang = across(Math.PI / 2 + 0.5 * drift - 1.1 * face, (0.035 + 0.075 * (1 - step(0.08, 0.3, y))) * under * Math.max(0.15, patch));
      // Bloused over the belt.
      const blouse = across(0.35 * drift, 0.13 * hump(y, 0.115, 0.055) * (0.7 + 0.5 * n(u * 7, 3.3, 7)));
      // Pulled from each armpit down and across the body.
      const ax = (0.25 - Math.abs(face)) * round, ay = y - 0.43, r = Math.hypot(ax, ay), angle = Math.atan2(ay, -Math.sign(face || 1) * ax);
      const draw = across(angle, 0.10 * step(0.02, 0.06, r) * (1 - step(0.1, 0.3, r)) * (1 - step(0.42, 0.5, y)) * (0.75 + 0.5 * patch), 0.015);
      // A twist: long folds on the slant, one way on one side and the other on the other.
      const slant = across(Math.PI / 2 - Math.sign(face || 1) * (0.75 + 0.2 * drift), 0.05 * under * step(0.05, 0.2, Math.abs(face)) * clamp01(0.4 + n(u * 3 + 0.4, y * 3 + 7, 3)));
      // Stretched over the plates: a little spare from shoulder to shoulder.
      const taut = across(0.15 * drift, 0.012 * step(0.4, 0.46, y) * clamp01(0.3 + patch * 0.7));
      return add(hang, blouse, draw, slant, taut);
    },
    body(u, v) {
      const y = JERSEY.y0 + v * tall, front = Math.abs(around(u, 0.75)) < 0.25, face = front ? around(u, 0.75) : around(u, 0.25);
      const edge = (front ? 0.355 : 0.335) + 0.5 * face * face * (front ? 1.8 : 0.7);
      let h = 9 * step(edge - 0.03, edge + 0.012, y) * (1 - step(0.19, 0.245, Math.abs(face)));
      h -= 2.4 * hump(face, 0, 0.012) * step(edge, edge + 0.03, y) * (1 - step(0.53, 0.57, y));
      const flap = Math.abs(face) - (0.125 + 0.22 * (0.565 - y));
      return h + 3 * step(-0.006, 0.01, flap) * step(0.44, 0.5, y) * (1 - step(0.57, 0.6, y));
    },
    pin(u, v) { const y = JERSEY.y0 + v * tall; return Math.max(1 - step(0.03, 0.06, y), step(0.585, 0.61, y)); },
  };
}

// The sleeve: v from the cuff to the top of the cap, u = 0 under the arm.
function sleeve() {
  const n = makeNoise(21);
  return {
    width: 0.62 * MM, height: 0.29 * MM, seed: 23, bend: 0.2, thick: 14, soft: 3, relief: 0.6, pull: 0.012, levels: [[64, 450], [128, 320], [256, 220]],
    strain(u, v) {
      const under = Math.abs(around(u, 0)), drift = n(u * 3, v * 2, 3), patch = clamp01(0.65 + 0.7 * n(u * 4, v * 3, 4));
      // It rides up in rings above the cuff, most inside the elbow, and is drawn out of the armpit.
      const rings = across(0.35 * drift + 0.6 * around(u, 0), 0.085 * hump(v, 0.2, 0.13) * patch);
      const ax = around(u, 0) * 0.62, ay = (v - 0.72) * 0.29, r = Math.hypot(ax, ay);
      const draw = across(Math.atan2(ay, ax), 0.12 * step(0.015, 0.05, r) * (1 - step(0.1, 0.24, r)), 0.01);
      const hang = across(Math.PI / 2 + 0.4 * drift, 0.045 * (1 - step(0.3, 0.55, v)) * step(0.1, 0.3, under) * patch);
      return add(rings, draw, hang);
    },
    // (The pad's edge, half way down.)
    body: (u, v) => 6 * step(0.34, 0.44, v) * step(0.12, 0.25, Math.abs(around(u, 0))),
    pin: (u, v) => Math.max(1 - step(0.0, 0.05, v), step(0.9, 1, v)) * 0.6,
  };
}

// A pad in its pocket: a soft-cornered lens, h 0..1.
const pad = (u, v, u0, v0, wide, tall) => {
  const x = Math.abs(around(u, u0)) / wide, y = Math.abs(v - v0) / tall, d = Math.cbrt(x * x * x + y * y * y);
  return (0.75 + 0.25 * (1 - d * d)) * step(1, 0.8, d);
};
// The pant leg: stretch knit, tight on the leg. u = 0 the outside, 0.25 the
// front, 0.75 the back; v = 0 the cuff below the knee, 1 the hip.
function leg() {
  const n = makeNoise(33), W = 0.62, H = 0.649;
  return {
    width: W * MM, height: H * MM, seed: 37, bend: 0.2, thick: 12, relief: 0.6, pull: 0.012, levels: [[96, 450], [192, 320], [384, 240]],
    strain(u, v) {
      const drift = n(u * 4, v * 4, 4), patch = clamp01(0.6 + 0.8 * n(u * 5, v * 6, 5));
      const back = Math.abs(around(u, 0.75)), front = Math.abs(around(u, 0.25)), inner = Math.abs(around(u, 0.5));
      // Buckled behind the knee; the creases run out round its sides.
      const knee = across(0.25 * drift + 1.6 * around(u, 0.75), 0.17 * hump(v, 0.18, 0.085) * (1 - step(0.16, 0.32, back)) * (0.75 + 0.4 * patch));
      // Gathered over the knee pad, and at the cuff.
      const cap = across(-3.2 * around(u, 0.25), 0.1 * hump(v, 0.33, 0.05) * (1 - step(0.12, 0.28, front)) * patch);
      const cuff = across(Math.PI / 2 + 0.3 * drift, 0.05 * (1 - step(0.02, 0.09, v)));
      // Folded in front of the hip, the creases fanning from the crotch.
      const hip = across(0.55 + 0.35 * drift - 2.2 * around(u, 0.3), 0.13 * step(0.8, 0.92, v) * (1 - step(0.14, 0.32, Math.abs(around(u, 0.3)))) * (0.6 + 0.5 * patch));
      // Drawn up the inside of the thigh, and a few long pulls down the outside.
      const inside = across(1.05 + 0.4 * drift, 0.09 * step(0.5, 0.75, v) * (1 - step(0.1, 0.22, inner)) * patch);
      const long = across(Math.PI / 2 + 0.25 * drift, 0.04 * step(0.3, 0.45, v) * (1 - step(0.85, 0.95, v)) * clamp01(n(u * 4 + 2, v * 2, 4) + 0.2));
      const seat = across(0.2 - 1.8 * around(u, 0.62), 0.11 * hump(v, 0.82, 0.05) * (1 - step(0.08, 0.22, Math.abs(around(u, 0.66)))) * patch);
      return add(knee, cap, cuff, hip, inside, long, seat);
    },
    body: (u, v) => 4 * pad(u, v, 0.25, 0.655, 0.115, 0.155) + 4.5 * pad(u, v, 0.25, 0.185, 0.1, 0.09),
    pin: (u, v) => Math.max(0.7 * (1 - step(0.0, 0.03, v)), 0.25 * step(0.4, 0.5, v) * (1 - step(0.82, 0.9, v)) * step(0.03, 0.12, Math.abs(around(u, 0.5)))),
  };
}

// The hips: u = 0.25 the fly, 0.75 the seat seam; v = 0 the crotch, 1 the waist.
function hips() {
  const n = makeNoise(41), W = 1.2, H = 0.244;
  return {
    width: W * MM, height: H * MM, seed: 43, bend: 0.2, thick: 12, relief: 0.7, pull: 0.012, levels: [[128, 400], [256, 300], [448, 220]],
    strain(u, v) {
      const drift = n(u * 6, v * 2, 6), patch = clamp01(0.6 + 0.8 * n(u * 8, v * 3, 8)), fly = around(u, 0.25), seat = around(u, 0.75);
      // From the crotch out over each hip; under the seat; gathered into the belt.
      const fan = across(Math.sign(fly || 1) * (0.55 + 0.3 * drift), 0.13 * step(0.01, 0.04, Math.abs(fly)) * (1 - step(0.09, 0.17, Math.abs(fly))) * (1 - step(0.45, 0.85, v)) * (0.5 + 0.6 * patch));
      const under = across(-Math.sign(seat || 1) * 0.6, 0.11 * hump(v, 0.15, 0.16) * step(0.02, 0.05, Math.abs(seat)) * (1 - step(0.08, 0.17, Math.abs(seat))) * patch);
      const waist = across(Math.PI / 2 + 0.25 * drift, 0.07 * step(0.66, 0.88, v) * patch);
      return add(fan, under, waist);
    },
    body: () => 0,
    pin: (u, v) => Math.max(step(0.97, 1, v) * 0.7, 0.8 * hump(around(u, 0.75), 0, 0.006)),
  };
}

const SHEETS = { jersey, sleeve, leg, hips };
const which = process.argv.slice(2).filter(a => SHEETS[a]);

async function picture(name, sheet, spec) {
  const at = reader(sheet), w = 900, h = Math.round(w * spec.height / spec.width), data = new Uint8Array(w * h * 3), dx = spec.width / w;
  let top = 0;
  for (const v of sheet.z) top = Math.max(top, v);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const u = (i + 0.5) / w, v = 1 - (j + 0.5) / h, sx = (at(u + 1 / w, v) - at(u - 1 / w, v)) / (2 * dx), sy = (at(u, v + 1 / h) - at(u, v - 1 / h)) / (2 * dx), l = Math.hypot(sx, sy, 1);
    const lit = Math.max(0, (-sx * -0.45 - sy * 0.6 + 0.66) / l), c = Math.min(255, 235 * (0.12 + 0.95 * lit));
    data.set([c, c, c], (j * w + i) * 3);
  }
  await mkdir('test-results', { recursive: true });
  await writeFile(`test-results/cloth-${name}.png`, encodePng(w, h, 3, data));
  console.log(name, 'highest fold', top.toFixed(1), 'mm');
}

if (which.length) {
  for (const name of which) { const spec = SHEETS[name](), t = performance.now(), sheet = drape(spec); await picture(name, sheet, spec); console.log(name, ((performance.now() - t) / 1000).toFixed(1) + ' s'); }
} else {
  const { bakeFoldMap } = await import('./bake/foldmap.mjs');
  await bakeFoldMap(Object.fromEntries(Object.entries(SHEETS).map(([name, make]) => [name, reader(drape(make()))])), JERSEY);
}
