// The face's skin: what the head's mesh (geometry.js) is too coarse to carry.
// A place on the face is (x, y) in yards, x across from the nose and y up
// from the middle of the head, as the mesh has it. The map is the front half
// of the head unrolled: u from one ear over the nose to the other, v from the
// chin to the crown.

export const FACE = { width: 0.24, height: 0.218, bottom: -0.105, radius: 0.077 };
// How many painted faces share the atlas's face cell, side by side.
export const FACES = 4;
export const EYE = { x: 0.0322, y: 0.0212, z: 0.0562, radius: 0.0128 };

const mm = 0.0011;
const step = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const hump = (v, c, w) => { const d = (v - c) / w; return Math.exp(-d * d); };

// The curves the paint and the relief share, y for a distance x (>= 0) from the middle.
const lidCrease = x => 0.0302 - 0.9 * (x - 0.031) ** 2 / 0.031;
const lipTop = x => -0.0408 - 0.0014 * hump(x, 0, 0.0035) + 0.0006 * hump(x, 0.0065, 0.004) - 9 * x * x * step(0.004, 0.012, x);
const lipLine = x => -0.0482 - 0.0012 * hump(x, 0, 0.006) + 0.6 * x * x;
const lipBottom = x => -0.0588 + 13 * x * x * step(0.004, 0.02, x);
const MOUTH = 0.0262;

// Height (yards) of the fine relief at (u, v) of the map.
export function faceRelief(u, v) {
  const x = Math.abs(FACE.radius * Math.sin((u - 0.5) * Math.PI)), y = FACE.bottom + v * FACE.height;
  if (Math.abs(u - 0.5) > 0.36) return 0;
  let h = 0;
  // The fold of the upper lid, the bag under the eye.
  if (x > 0.012 && x < 0.053) {
    const ends = step(0.012, 0.022, x) * step(0.053, 0.043, x);
    h -= 1.7 * mm * ends * hump(y, lidCrease(x), 0.0016);
    h -= 0.9 * mm * ends * hump(y, 0.0105 + 0.5 * (x - 0.031) ** 2 / 0.031, 0.0024);
  }
  // Brows stand a little proud.
  h += 1.1 * mm * step(0.011, 0.018, x) * step(0.054, 0.042, x) * hump(y, 0.0395 - 6 * (x - 0.036) ** 2, 0.004);
  // The nose's wings, and the crease that runs from them round the mouth.
  h -= 1.8 * mm * hump(Math.hypot(x - 0.0135, (y + 0.017) * 0.9), 0.0085, 0.0014) * step(0.011, 0.0165, x);
  const fold = 0.0185 + 0.016 * step(-0.014, -0.05, y);
  h -= 1.6 * mm * step(-0.012, -0.022, y) * step(-0.062, -0.046, y) * hump(x, fold, 0.0032);
  // Philtrum, lips and the hollow under them.
  h -= 0.8 * mm * hump(x, 0, 0.0022) * step(-0.043, -0.038, y) * step(-0.024, -0.03, y);
  if (x < MOUTH + 0.004) {
    const ends = step(MOUTH + 0.002, MOUTH - 0.008, x), top = lipTop(x), line = lipLine(x), bottom = lipBottom(x);
    h += 1.5 * mm * ends * step(top + 0.0012, top - 0.001, y) * step(bottom - 0.0014, bottom + 0.0016, y);
    h -= 2.4 * mm * step(MOUTH + 0.003, MOUTH - 0.004, x) * hump(y, line, 0.0011);
  }
  h -= 1.2 * mm * hump(y, -0.0665, 0.0035) * step(0.02, 0.008, x);
  h -= 0.6 * mm * hump(x, 0, 0.002) * hump(y, -0.087, 0.008);
  // Lines of the forehead, faint, and between the brows.
  h -= 0.45 * mm * step(0.05, 0.03, x) * (hump(y, 0.056 - 1.5 * x * x, 0.0014) + hump(y, 0.0645 - 1.5 * x * x, 0.0014));
  h -= 0.7 * mm * hump(x, 0.0065, 0.0014) * hump(y, 0.037, 0.006);
  return h;
}

// Paints one face into the rectangle (X, Y, W, H) of a canvas, y down: what
// multiplies the skin's colour. `look` picks the beard and the eye-black.
export const FACE_LOOKS = [
  { beard: 0.35, black: true }, { beard: 0.85, black: false }, { beard: 0.12, black: true, thick: 0.8 }, { beard: 0.6, black: false, goatee: true },
];
export function paintFace(ctx, X, Y, W, H, look, random) {
  const px = x => X + W * (0.5 + Math.asin(Math.max(-1, Math.min(1, x / FACE.radius))) / Math.PI);
  const py = y => Y + H * (1 - (y - FACE.bottom) / FACE.height);
  const sx = W / FACE.width, sy = H / FACE.height;
  ctx.save();
  ctx.beginPath(); ctx.rect(X, Y, W, H); ctx.clip();
  ctx.fillStyle = '#ffffff'; ctx.fillRect(X, Y, W, H);
  // A soft stain of `rgb` on both sides (or once, on the middle).
  const blot = (x, y, rx, ry, rgb, a) => {
    for (const s of x ? [-1, 1] : [1]) {
      ctx.save();
      ctx.translate(px(s * x), py(y)); ctx.scale(rx * sx, ry * sy);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      g.addColorStop(0, `rgba(${rgb},${a})`); g.addColorStop(0.5, `rgba(${rgb},${a * 0.6})`); g.addColorStop(1, `rgba(${rgb},0)`);
      ctx.fillStyle = g; ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    }
  };
  // Blood in the cheeks, the nose and the chin; the sockets' shade.
  blot(0.04, -0.004, 0.024, 0.02, '205,105,85', 0.24);
  blot(0, -0.012, 0.018, 0.018, '205,105,85', 0.22);
  blot(0, -0.086, 0.02, 0.014, '205,115,95', 0.14);
  blot(0.031, 0.0225, 0.026, 0.018, '92,48,42', 0.36);
  blot(0.03, 0.0095, 0.018, 0.007, '105,60,62', 0.28);
  blot(0.021, -0.036, 0.01, 0.02, '92,50,40', 0.22);
  blot(0, -0.067, 0.017, 0.006, '92,50,40', 0.3);
  blot(0.0145, -0.019, 0.007, 0.009, '92,50,40', 0.35);
  // Beard: a shadow over the jaw, the chin and the lip, then the hairs.
  const jaw = (x, y) => {
    const ax = Math.abs(x), lip = hump(y, -0.0335, 0.0055) * step(0.03, 0.022, ax);
    const cheek = step(-0.022 - 0.9 * Math.max(0, 0.06 - ax), -0.046 - 0.5 * Math.max(0, 0.055 - ax), y);
    const bare = step(0.028, 0.021, ax) * step(-0.069, -0.063, y) * step(-0.036, -0.042, y);
    const all = look.goatee ? Math.max(lip, step(0.034, 0.024, ax) * step(-0.036, -0.05, y)) : Math.max(lip, cheek);
    return all * (1 - bare);
  };
  const cells = 54;
  for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) {
    const x = -0.0765 + 0.153 * (i + 0.5) / cells, y = -0.105 + 0.085 * (j + 0.5) / cells, k = jaw(x, y);
    if (k < 0.02) continue;
    // Soft spots that run into one another: hairs under the skin.
    const cx = px(x), cy = py(y), r = 0.0034 * sx, g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, `rgba(40,30,27,${(0.3 * look.beard * k).toFixed(3)})`); g.addColorStop(1, 'rgba(40,30,27,0)');
    ctx.fillStyle = g; ctx.fillRect(cx - r, cy - r, 2 * r, 2 * r);
  }
  ctx.lineCap = 'round';
  for (let n = 0; n < 5200; n++) {
    const x = (random() - 0.5) * 0.15, y = -0.105 + 0.085 * random();
    if (random() > jaw(x, y)) continue;
    ctx.strokeStyle = `rgba(26,18,16,${((0.06 + 0.2 * look.beard) * (0.5 + random())).toFixed(3)})`; ctx.lineWidth = 0.0006 * sy * (0.8 + look.beard);
    const l = 0.0012 + 0.002 * look.beard;
    ctx.beginPath(); ctx.moveTo(px(x), py(y)); ctx.lineTo(px(x + (random() - 0.5) * 0.0014), py(y - l)); ctx.stroke();
  }
  // Lips.
  const curve = (f, from, to, first) => { for (let i = 0; i <= 14; i++) { const x = from + (to - from) * i / 14; if (first && !i) ctx.moveTo(px(x), py(f(Math.abs(x)))); else ctx.lineTo(px(x), py(f(Math.abs(x)))); } };
  ctx.fillStyle = 'rgba(150,62,60,0.42)';
  ctx.beginPath(); curve(lipTop, -MOUTH, MOUTH, true); curve(lipLine, MOUTH, -MOUTH); ctx.closePath(); ctx.fill();
  ctx.fillStyle = 'rgba(168,78,74,0.36)';
  ctx.beginPath(); curve(lipLine, -MOUTH, MOUTH, true); curve(lipBottom, MOUTH, -MOUTH); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(38,12,12,0.85)'; ctx.lineWidth = 0.0013 * sy;
  ctx.beginPath(); curve(lipLine, -MOUTH, MOUTH, true); ctx.stroke();
  // Nostrils, the lids' crease, the brows hair by hair.
  for (const s of [-1, 1]) {
    ctx.fillStyle = 'rgba(28,10,8,0.8)';
    ctx.beginPath(); ctx.ellipse(px(s * 0.0072), py(-0.0236), 0.0034 * sx, 0.0017 * sy, s * 0.35, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(48,22,18,0.5)'; ctx.lineWidth = 0.0012 * sy;
    ctx.beginPath();
    for (let i = 0; i <= 12; i++) { const x = 0.018 + 0.029 * i / 12; ctx[i ? 'lineTo' : 'moveTo'](px(s * x), py(lidCrease(x))); }
    ctx.stroke();
    const thick = look.thick || 1;
    for (let n = 0; n < 190; n++) {
      const t = random(), x = 0.0135 + 0.038 * t, mid = 0.0355 + 0.0065 * Math.sin(Math.PI * Math.min(1, t * 0.72 + 0.14)) - 0.0045 * t * t;
      const y = mid + (random() - 0.5) * 0.0068 * thick * (1 - 0.65 * t);
      ctx.strokeStyle = 'rgba(20,13,10,0.62)'; ctx.lineWidth = 0.0006 * sy;
      ctx.beginPath(); ctx.moveTo(px(s * x), py(y)); ctx.lineTo(px(s * (x + 0.0042)), py(y + 0.0022 * (1 - 1.6 * t))); ctx.stroke();
    }
    // Eye-black on the cheekbone.
    if (look.black) {
      ctx.fillStyle = 'rgba(16,15,15,0.9)';
      ctx.beginPath();
      ctx.moveTo(px(s * 0.0205), py(0.0062)); ctx.quadraticCurveTo(px(s * 0.036), py(0.0028), px(s * 0.0515), py(0.0075));
      ctx.lineTo(px(s * 0.0505), py(0.0005)); ctx.quadraticCurveTo(px(s * 0.036), py(-0.0048), px(s * 0.022), py(-0.0014));
      ctx.closePath(); ctx.fill();
    }
  }
  ctx.restore();
}
