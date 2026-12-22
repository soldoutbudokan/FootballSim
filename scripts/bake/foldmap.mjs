// Lays the draped cloth (and the face's relief) out as the game reads it: see
// dist/js/athletes/folds.js.
import { writeFile } from 'node:fs/promises';
import { FOLD_MAP, CELLS, CELL, SIZE, BELLY } from '../../dist/js/athletes/folds.js';
import { REGIONS } from '../../dist/js/athletes/uniform.js';
import { faceRelief, FACE } from '../../dist/js/athletes/face.js';
import { encodePng } from './png.mjs';

const MM = 914.4, mm = 1 / MM;
// The jersey's girth y yards above the waist joint. The torso and the lower
// jersey overlap on the body: with a girth each, the same fold would be steeper
// in one than in the other, and the join would show as a line.
const girth = y => { const t = Math.min(1, Math.max(0, (y - 0.15) / 0.3)); return 1.08 + 0.3 * t * t * (3 - 2 * t); };

// `cloth`: a height in mm at (u, v) for each sheet. `jersey`: the stretch of
// the body its sheet covers, y0..y1 in yards.
export async function bakeFoldMap(cloth, jersey, file = 'dist/art/folds.png') {
  const { width: W, height: H } = FOLD_MAP, data = new Uint8Array(W * H * 3), cellW = Math.round(W / CELLS);
  for (let i = 0; i < data.length; i += 3) { data[i] = data[i + 1] = 128; data[i + 2] = 255; }
  const up = y => (y - jersey.y0) / (jersey.y1 - jersey.y0);
  const RELIEF = {
    torso: (u, v) => cloth.jersey(u, up(0.18 + v * SIZE.torso[1])) * mm,
    belly: (u, v) => cloth.jersey(u, up(-0.04 + v * SIZE.belly[1])) * mm,
    sleeveL: (u, v) => cloth.sleeve(u, v) * mm, sleeveR: (u, v) => cloth.sleeve(-u, v) * mm,
    leg: (u, v) => cloth.leg(u, v) * mm, hips: (u, v) => cloth.hips(u, v) * mm,
    face: faceRelief,
  };
  for (const [name, relief] of Object.entries(RELIEF)) {
    const [rx, ry, rw, rh] = name === 'belly' ? BELLY : REGIONS[name], [sx, sy] = name === 'face' ? [FACE.width, FACE.height] : SIZE[name], wrap = name !== 'face', deep = name === 'face' ? 2.2 : 4.5;
    const x0 = Math.round(((name === 'face' ? 1 : CELL[name]) + rx) * cellW), y0 = Math.round(ry * H), w = Math.round(rw * cellW), h = Math.round(rh * H);
    const stepX = sx / w, stepY = sy / h, stride = w + 2, field = new Float32Array(stride * (h + 2));
    for (let j = 0; j < h + 2; j++) for (let i = 0; i < stride; i++) field[j * stride + i] = relief((i - 0.5) / w, (j - 0.5) / h);
    const at = (i, j) => field[Math.min(h + 1, Math.max(0, j)) * stride + (wrap ? ((i - 1) % w + w) % w + 1 : Math.min(w + 1, Math.max(0, i)))];
    // How far a point lies below its surroundings, 12 and 24 mm out.
    const rings = [12, 24].map(r => { const a = Math.max(1, Math.round(r * mm / stepX)), b = Math.max(1, Math.round(r * mm / stepY)), p = Math.max(1, Math.round(a * 0.7)), q = Math.max(1, Math.round(b * 0.7)); return [[a, 0], [-a, 0], [0, b], [0, -b], [p, q], [-p, q], [p, -q], [-p, -q]]; });
    const across = j => (name === 'torso' ? girth(0.18 + (j - 0.5) / h * sy) : name === 'belly' ? girth(-0.04 + (j - 0.5) / h * sy) : sx) / w;
    for (let j = 1; j <= h; j++) for (let i = 1; i <= w; i++) {
      const c = j * stride + i, here = field[c];
      const nx = -(field[c + 1] - field[c - 1]) / (2 * across(j)), ny = -(field[c + stride] - field[c - stride]) / (2 * stepY), len = Math.hypot(nx, ny, 1);
      let sunk = 0;
      for (const ring of rings) for (const [a, b] of ring) sunk += Math.max(0, at(i + a, j + b) - here) / 16;
      const o = ((y0 + j - 1) * W + x0 + i - 1) * 3;
      data[o] = Math.round(127.5 + 127.5 * nx / len);
      data[o + 1] = Math.round(127.5 + 127.5 * ny / len);
      data[o + 2] = Math.round(255 * (1 - Math.min(0.75, sunk / (deep * mm))));
    }
  }
  const png = encodePng(W, H, 3, data);
  await writeFile(file, png);
  console.log(file, W + 'x' + H, (png.length / 1024).toFixed(0) + ' KB');
}
