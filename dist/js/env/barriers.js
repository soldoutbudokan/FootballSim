import * as THREE from '../../vendor/three.module.js';
import { canvasTexture } from './common.js';

// The barrier in front of each tier's first row: vinyl panels under a pale
// cap, high enough to hide the row's legs from the field, open where the
// aisles come down to a walkway. Over some of the panels hang bedsheets the
// fans have painted. One mesh and one material, coloured by vertex, with the
// sheets' paint in an atlas (its last cell is plain white, for the panels).

const THICK = 0.16, CAP = 0.09, PANEL = 3.3;   // yards
const ATLAS = { columns: 2, rows: 4, width: 512, height: 128 };
const COLOURS = { panel: '#152239', cap: '#b4bac1', back: '#14181f', sheet: '#ffffff' };

// Letters as a brush paints them: strokes on a grid of 4 by 6.
const STROKES = {
  A: [[0, 6, 2, 0, 4, 6], [0.8, 4, 3.2, 4]], D: [[0, 0, 0, 6, 2.4, 5.7, 4, 4, 4, 2, 2.4, 0.2, 0, 0]], E: [[3.8, 0, 0, 0, 0, 6, 3.9, 6], [0, 2.9, 3, 2.9]],
  F: [[3.9, 0, 0, 0, 0, 6], [0, 2.9, 3, 2.9]], G: [[3.8, 1, 2.6, 0, 1, 0.2, 0, 2, 0, 4, 1, 5.8, 2.8, 6, 4, 4.8, 4, 3.3, 2.3, 3.3]], H: [[0, 0, 0, 6], [4, 0, 4, 6], [0, 3, 4, 3]],
  I: [[2, 0, 2, 6]], K: [[0, 0, 0, 6], [3.8, 0, 0.2, 3.4, 4, 6]], L: [[0, 0, 0, 6, 3.7, 6]], M: [[0, 6, 0.4, 0, 2, 3.6, 3.6, 0, 4, 6]], N: [[0, 6, 0, 0, 4, 6, 4, 0]],
  O: [[2, 0, 0.4, 1, 0, 3, 0.4, 5, 2, 6, 3.6, 5, 4, 3, 3.6, 1, 2, 0]], P: [[0, 6, 0, 0, 2.8, 0.1, 4, 1.6, 2.8, 3.2, 0, 3.3]], R: [[0, 6, 0, 0, 2.8, 0.1, 4, 1.6, 2.8, 3.1, 0, 3.2], [1.6, 3.2, 4, 6]],
  S: [[3.8, 0.8, 2.4, 0, 0.6, 0.5, 0.3, 1.9, 2, 2.9, 3.7, 3.9, 3.6, 5.4, 2, 6, 0.1, 5.2]], T: [[0, 0, 4, 0], [2, 0, 2, 6]], U: [[0, 0, 0, 4.4, 1, 5.8, 3, 5.8, 4, 4.4, 4, 0]],
  W: [[0, 0, 0.9, 6, 2, 2.2, 3.1, 6, 4, 0]], Y: [[0, 0, 2, 3, 4, 0], [2, 3, 2, 6]], '!': [[2, 0, 2, 4], [2, 5.7, 2, 6]], "'": [[2, 0, 1.7, 1.4]],
};
const SHEETS = [
  { text: "LET'S GO!", ink: '#1a2f66', cloth: '#eceae2' }, { text: 'DEFENSE', ink: '#eef0f2', cloth: '#22376f' }, { text: 'OUR HOUSE', ink: '#1a2f66', cloth: '#e6e8ea' },
  { text: 'HI MOM!', ink: '#a02b2b', cloth: '#efece0' }, { text: 'MAKE SOME NOISE', ink: '#eef0f2', cloth: '#2b3c70' }, { text: 'FIRST GAME!', ink: '#23262c', cloth: '#ead9a0' }, { text: 'STAND UP', ink: '#1a2f66', cloth: '#d8dde4' },
];

function painted() {
  return canvasTexture(ATLAS.columns * ATLAS.width, ATLAS.rows * ATLAS.height, (c, w, h) => {
    c.fillStyle = '#ffffff'; c.fillRect(0, 0, w, h);
    c.lineCap = c.lineJoin = 'round';
    let seed = 7;
    const shake = n => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - 0.5) * 2 * n; };
    SHEETS.forEach((sheet, i) => {
      const x = i % ATLAS.columns * ATLAS.width, y = Math.floor(i / ATLAS.columns) * ATLAS.height;
      c.fillStyle = sheet.cloth; c.fillRect(x, y, ATLAS.width, ATLAS.height);
      // The creases it was folded along, and a hem.
      c.lineWidth = 2; c.strokeStyle = 'rgba(0,0,0,.07)';
      for (let k = 1; k < 6; k++) { c.beginPath(); c.moveTo(x + k * 85 + shake(4), y); c.lineTo(x + k * 85 + shake(4), y + ATLAS.height); c.stroke(); }
      c.strokeRect(x + 5, y + 5, ATLAS.width - 10, ATLAS.height - 10);
      const each = Math.min(58, 452 / sheet.text.length), wide = each * 0.62 / 4, tall = 76 / 6;
      c.strokeStyle = sheet.ink;
      [...sheet.text].forEach((letter, k) => {
        const lx = x + ATLAS.width / 2 + (k - sheet.text.length / 2 + 0.19) * each + shake(1.5), ly = y + 26 + shake(3.5), tilt = shake(0.05);
        for (const points of STROKES[letter] || []) {
          c.lineWidth = Math.min(11, each * 0.2) + shake(1);
          c.beginPath();
          for (let p = 0; p < points.length; p += 2) {
            const px = points[p] * wide + shake(0.8), py = points[p + 1] * tall + shake(0.8);
            c.lineTo(lx + px - py * tilt, ly + py + px * tilt);
          }
          c.stroke();
        }
      });
    });
  });
}

// `tiers`: [{ offset, bottom, top, along, open, sheets }], where `along` is
// the offset from the wall at which the tier counts its seats (yards), `open`
// whether the aisles come through and `sheets` how many of its panels in a
// hundred have one hung over them. `sections`: { seat, count, aisle }: yards a
// seat, seats from aisle to aisle, and how many of those are the aisle.
export function buildBarriers(samples, radius, tiers, sections, dress) {
  const position = [], normal = [], uv = [], colour = [], index = [];
  const tint = Object.fromEntries(Object.entries(COLOURS).map(([k, hex]) => [k, new THREE.Color(hex)]));
  const white = [(ATLAS.columns - 0.5) / ATLAS.columns, 0.5 / ATLAS.rows];
  // A quad by its corners in order round it, turned to face its normal.
  const a = new THREE.Vector3(), b = new THREE.Vector3(), face = new THREE.Vector3();
  const quad = (corners, n, paint, tone = 1, at = null) => {
    const base = position.length / 3;
    corners.forEach((p, i) => {
      position.push(...p); normal.push(...n); uv.push(...(at ? at[i] : white));
      colour.push(paint.r * tone, paint.g * tone, paint.b * tone);
    });
    face.crossVectors(a.fromArray(corners[1]).sub(b.fromArray(corners[0])), new THREE.Vector3(...corners[2]).sub(b));
    const turned = face.dot(a.fromArray(n)) < 0;
    index.push(base, base + (turned ? 2 : 1), base + (turned ? 1 : 2), base, base + (turned ? 3 : 2), base + (turned ? 2 : 3));
  };
  const lines = [];
  for (const s of samples) (lines[s.seg] ||= []).push(s);

  let count = 0;
  const hung = { cell: 0, last: -9 };
  for (const tier of tiers) for (const line of lines) {
    const first = line[0], last = line[line.length - 1], reach = radius + tier.along;
    const length = first.straight ? last.s : last.s * reach, turn = Math.atan2(first.nz, first.nx);
    // Where the line is `s` yards along, `out` yards behind the wall.
    const at = (s, out) => {
      if (first.straight) { const t = s / length; return { x: first.x + (last.x - first.x) * t + first.nx * out, z: first.z + (last.z - first.z) * t + first.nz * out, nx: first.nx, nz: first.nz }; }
      const angle = turn + s / reach, nx = Math.cos(angle), nz = Math.sin(angle);
      return { x: first.x - first.nx * radius + nx * (radius + out), z: first.z - first.nz * radius + nz * (radius + out), nx, nz };
    };
    const every = sections.seat * sections.count, gap = sections.seat * sections.aisle;
    for (let from = 0; from < length - 0.3; from += every) {
      const start = tier.open ? from + gap : from, stop = Math.min(from + every, length);
      if (stop - start < 0.4) continue;
      const panels = Math.max(1, Math.round((stop - start) / PANEL)), o = tier.offset, y0 = tier.bottom, y1 = tier.top;
      for (let k = 0; k < panels; k++) {
        const s0 = start + (stop - start) * k / panels, s1 = start + (stop - start) * (k + 1) / panels;
        const f0 = at(s0, o), f1 = at(s1, o), r0 = at(s0, o + THICK), r1 = at(s1, o + THICK), tone = 1 + 0.07 * ((k * 7 + Math.round(from)) % 3 - 1);
        const mx = (f0.nx + f1.nx) / 2, mz = (f0.nz + f1.nz) / 2, front = [-mx, 0, -mz];
        const p = (q, y) => [q.x, y, q.z];
        quad([p(f0, y0), p(f1, y0), p(f1, y1 - CAP), p(f0, y1 - CAP)], front, tint.panel, tone);
        quad([p(f0, y1 - CAP), p(f1, y1 - CAP), p(f1, y1), p(f0, y1)], front, tint.cap);
        quad([p(f0, y1), p(f1, y1), p(r1, y1), p(r0, y1)], [0, 1, 0], tint.cap);
        quad([p(r0, y0), p(r1, y0), p(r1, y1), p(r0, y1)], [mx, 0, mz], tint.back);
        if (tier.open && k === 0) quad([p(f0, y0), p(r0, y0), p(r0, y1), p(f0, y1)], [f0.x - f1.x, 0, f0.z - f1.z].map(v => v / Math.hypot(f0.x - f1.x, f0.z - f1.z)), tint.cap, 0.8);
        if (tier.open && k === panels - 1) quad([p(f1, y0), p(r1, y0), p(r1, y1), p(f1, y1)], [f1.x - f0.x, 0, f1.z - f0.z].map(v => v / Math.hypot(f1.x - f0.x, f1.z - f0.z)), tint.cap, 0.8);
        // A sheet, tied at its top corners: the cloth sags between them and
        // stands off the panel in soft folds.
        count++;
        if (s1 - s0 < 2.7 || count - hung.last < 4 || Math.abs(Math.sin(count * 127.1 + 3.7) * 43758.5453) % 1 > tier.sheets / 100) continue;
        hung.last = count;
        const cell = hung.cell++ % SHEETS.length, u0 = cell % ATLAS.columns / ATLAS.columns, v1 = 1 - Math.floor(cell / ATLAS.columns) / ATLAS.rows;
        const wide = 2.62, tall = 0.66, folds = 10, columns = [];
        // Along the panel, which is straight, and not along the curve of the
        // stand behind it.
        const on = (t, out) => { const u = 0.5 + (t - 0.5) * wide / (s1 - s0); return { x: f0.x + (f1.x - f0.x) * u - mx * out, z: f0.z + (f1.z - f0.z) * u - mz * out }; };
        for (let i = 0; i <= folds; i++) {
          const t = i / folds, off = Math.sin(t * 19 + count) * 0.5 + Math.sin(t * 8 + count * 2.3) * 0.5, sag = 4 * t * (1 - t) * 0.05;
          columns.push({ t, top: on(t, 0.03 + 0.012 * (off + 1)), foot: on(t, 0.05 + 0.035 * (off + 1)), y1: y1 - 0.02 - sag, y0: y1 - tall - sag * 1.4 - 0.012 * off, off });
        }
        for (let i = 0; i < folds; i++) {
          const l = columns[i], r = columns[i + 1], lean = (r.off - l.off) * 0.45, n = new THREE.Vector3(-mx + mz * lean, 0.06, -mz - mx * lean).normalize().toArray();
          const u = t => u0 + (0.01 + 0.98 * t) / ATLAS.columns;
          quad([p(l.foot, l.y0), p(r.foot, r.y0), p(r.top, r.y1), p(l.top, l.y1)], n, tint.sheet, 1, [[u(l.t), v1 - 0.99 / ATLAS.rows], [u(r.t), v1 - 0.99 / ATLAS.rows], [u(r.t), v1 - 0.01 / ATLAS.rows], [u(l.t), v1 - 0.01 / ATLAS.rows]]);
        }
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colour, 3));
  geometry.setIndex(index);
  const map = painted();
  map.anisotropy = 4;
  const mesh = new THREE.Mesh(geometry, dress(new THREE.MeshStandardMaterial({ map, vertexColors: true, roughness: 0.7, metalness: 0 })));
  mesh.name = 'stadium:barriers';
  mesh.matrixAutoUpdate = mesh.castShadow = mesh.receiveShadow = false;
  return mesh;
}
