import * as THREE from '../../vendor/three.module.js';
import { hashString, smoothstep } from './math.js';
import { foldTexture } from './folds.js';
import { stainTexture } from './wear.js';
import { drawVisitorMark } from '../env/club.js';
import { FACES, FACE_LOOKS, paintFace } from './face.js';
import { BALL, ballRadiusAt } from './geometry.js';

// Team identity: a fictional navy and silver club, and in the stadium its
// visitors, in white over crimson with a crown on the helmet. On the practice
// field both sides are the club: offense in navy jerseys, defense in white,
// the quarterback in a red non-contact jersey.
export const TEAM = {
  // (As cloth and paint in the light: a step above the navy of the print.)
  navy: '#132b50',
  white: '#eeeeea',
  // The white jersey's cloth is a step below paint white, so its sunlit side
  // keeps its folds instead of clipping flat (numbers and trim stay white).
  whiteJersey: '#e0e0da',
  red: '#b9281f',
  silver: '#b4b9c0',
  pants: '#9a9b9c',
  numberLight: '#f2f2ee',
  numberDark: '#0e2440',
  belt: '#0a121d',
  sock: '#142a4c',
};
const CRIMSON = '#861222';

// What each side wears below the jersey and on its head, and the colour its
// gloves, sleeves and collars take. `game`: a match in the stadium.
export const CLUBS = {
  home: { primary: TEAM.navy, pants: TEAM.pants, stripe: [TEAM.navy, TEAM.white], sock: [TEAM.sock, TEAM.silver], shell: TEAM.navy, band: ['#081425', TEAM.silver, '#e9ebee'], mark: 'chevrons' },
  visitors: { primary: CRIMSON, pants: '#7c1020', stripe: ['#e9e7e2', CRIMSON], sock: [CRIMSON, '#e9e7e2'], shell: '#7c0f1f', band: ['#2a060c', '#f0eee9', '#b8b4ae'], mark: 'crown' },
};
export const clubFor = (spec, game = false) => (game && spec.team === 'defense' ? CLUBS.visitors : CLUBS.home);

export const SKIN_TONES = ['#e0b496', '#c5946f', '#a27151', '#82593f', '#613f31', '#472b21', '#b08064', '#6e4935'];

// Jersey, number, outline, trim and sleeve-stripe colours for one player.
export function jerseyFor(spec, game = false) {
  if (spec.role === 'qb' && !game) return { jersey: TEAM.red, number: TEAM.numberLight, outline: '#0b1522', trim: TEAM.numberLight, stripe: TEAM.numberLight, light: false };
  if (spec.team === 'offense') return { jersey: TEAM.navy, number: TEAM.numberLight, outline: TEAM.silver, trim: TEAM.silver, stripe: TEAM.silver, light: false };
  if (game) return { jersey: TEAM.whiteJersey, number: CRIMSON, outline: '#26262a', trim: CRIMSON, stripe: CRIMSON, light: true };
  return { jersey: TEAM.whiteJersey, number: TEAM.numberDark, outline: TEAM.silver, trim: TEAM.navy, stripe: TEAM.navy, light: true };
}

// Per-player look that does not depend on the jersey: skin, gloves, cleats,
// facemask, visor, tape. Derived from the id so it is stable between reps.
export function accessoriesFor(spec, index) {
  const h = hashString(spec.id + ':' + spec.number);
  const h2 = hashString(spec.number + spec.id);
  const h3 = (h * 13.37 + h2 * 7.77) % 1;
  const line = spec.role === 'ol' || spec.role === 'dl';
  const skilled = ['wr', 'cb', 's', 'rb', 'te'].includes(spec.role);
  return {
    skin: SKIN_TONES[(index * 5 + Math.floor(h * 8)) % SKIN_TONES.length],
    glove: line ? (h2 < 0.5 ? '#dcdddd' : '#15181d') : (h < 0.55 ? '#e6e6e3' : TEAM.navy),
    cleat: h2 < 0.55 ? '#e9e9e6' : '#17181b',
    // Linemen and linebackers wear the closed cage, everyone else the open mask.
    cage: line || spec.role === 'lb',
    visor: (skilled && h > 0.4) || (spec.role === 'lb' && h > 0.6),
    face: Math.floor(h3 * 97),
    tape: h2 > 0.35,
    // Compression arm sleeves on some players (mostly linemen).
    armSleeve: (h * 7.31) % 1 < (line ? 0.45 : 0.18) ? (h2 < 0.5 ? '#121720' : TEAM.navy) : null,
    towel: spec.role === 'qb' || spec.role === 'rb' || (spec.role === 'wr' && h3 < 0.4),
    // A sweatband on the biceps of some skill players.
    band: skilled && (h3 * 3.7) % 1 > 0.55 ? (h < 0.5 ? '#ecebe6' : TEAM.navy) : null,
  };
}

// ---------------------------------------------------------------------------
// The numerals of Jersey 10, the interface's face (SIL OFL 1.1, see
// dist/fonts), as outlines on its own grid of 7 x 10 squares, so the numbers
// are there before the font is. Each glyph is a list of closed paths (the
// first is the outside, the rest are counters cut out with the even-odd
// rule), scaled to a cell of 10 x 14.
const SQUARES = {
  0: [[[0.5, 1], [1.5, 1], [1.5, 0], [5.5, 0], [5.5, 1], [6.5, 1], [6.5, 9], [5.5, 9], [5.5, 10], [1.5, 10], [1.5, 9], [0.5, 9]], [[4.5, 2], [2.5, 2], [2.5, 8], [4.5, 8]]],
  1: [[[2, 0], [5, 0], [5, 10], [3, 10], [3, 2], [2, 2]]],
  2: [[[0, 7], [1, 7], [1, 6], [2, 6], [2, 5], [3, 5], [3, 4], [4, 4], [4, 3], [5, 3], [5, 2], [2, 2], [2, 3], [0, 3], [0, 1], [1, 1], [1, 0], [6, 0], [6, 1], [7, 1], [7, 4], [6, 4], [6, 5], [5, 5], [5, 6], [4, 6], [4, 7], [3, 7], [3, 8], [7, 8], [7, 10], [0, 10]]],
  3: [[[0, 7], [2, 7], [2, 8], [5, 8], [5, 6], [2, 6], [2, 4], [5, 4], [5, 2], [2, 2], [2, 3], [0, 3], [0, 1], [1, 1], [1, 0], [6, 0], [6, 1], [7, 1], [7, 4], [6, 4], [6, 6], [7, 6], [7, 9], [6, 9], [6, 10], [1, 10], [1, 9], [0, 9]]],
  4: [[[0.5, 4], [1.5, 4], [1.5, 3], [2.5, 3], [2.5, 2], [3.5, 2], [3.5, 1], [4.5, 1], [4.5, 0], [6.5, 0], [6.5, 10], [4.5, 10], [4.5, 8], [0.5, 8]], [[3.5, 3], [3.5, 4], [2.5, 4], [2.5, 6], [4.5, 6], [4.5, 3]]],
  5: [[[0.5, 7], [2.5, 7], [2.5, 8], [4.5, 8], [4.5, 6], [1.5, 6], [1.5, 5], [0.5, 5], [0.5, 0], [6.5, 0], [6.5, 2], [2.5, 2], [2.5, 4], [5.5, 4], [5.5, 5], [6.5, 5], [6.5, 9], [5.5, 9], [5.5, 10], [1.5, 10], [1.5, 9], [0.5, 9]]],
  6: [[[2, 4], [6, 4], [6, 5], [7, 5], [7, 9], [6, 9], [6, 10], [1, 10], [1, 9], [0, 9], [0, 1], [1, 1], [1, 0], [6, 0], [6, 1], [7, 1], [7, 3], [5, 3], [5, 2], [2, 2]], [[5, 6], [2, 6], [2, 8], [5, 8]]],
  7: [[[2.5, 5], [3.5, 5], [3.5, 4], [4.5, 4], [4.5, 2], [0.5, 2], [0.5, 0], [6.5, 0], [6.5, 5], [5.5, 5], [5.5, 7], [4.5, 7], [4.5, 10], [2.5, 10]]],
  8: [[[0, 5], [1, 5], [1, 4], [0, 4], [0, 1], [1, 1], [1, 0], [6, 0], [6, 1], [7, 1], [7, 4], [6, 4], [6, 5], [7, 5], [7, 9], [6, 9], [6, 10], [1, 10], [1, 9], [0, 9]], [[2, 4], [5, 4], [5, 2], [2, 2]], [[5, 6], [2, 6], [2, 8], [5, 8]]],
  9: [[[1, 9], [0, 9], [0, 7], [2, 7], [2, 8], [5, 8], [5, 6], [1, 6], [1, 5], [0, 5], [0, 1], [1, 1], [1, 0], [6, 0], [6, 1], [7, 1], [7, 9], [6, 9], [6, 10], [1, 10]], [[2, 4], [5, 4], [5, 2], [2, 2]]],
};
const GLYPHS = Object.fromEntries(Object.entries(SQUARES).map(([digit, paths]) => [digit, paths.map(path => path.map(([x, y]) => [x * 10 / 7, y * 1.4]))]));
// A numeral on a jersey is a good deal taller than it is wide.
const GLYPH_WIDTH = 0.84;
export const GLYPH_GAP = 2.9;

// Draws `text` centred at (cx, cy) with glyph height h (px). `squeeze` scales
// horizontally to compensate for the texture's unequal u/v densities.
// `outlines` are [colour, width in glyph units] pairs drawn widest first
// under the fill: the twill border and its keyline.
export function drawNumber(ctx, text, cx, cy, h, color, squeeze = 1, outlines = []) {
  const unit = h / 14, digits = [...String(text)];
  const total = digits.length * 10 + (digits.length - 1) * GLYPH_GAP;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(squeeze * unit * GLYPH_WIDTH, unit);
  ctx.translate(-total / 2, -7);
  ctx.lineJoin = 'miter';
  ctx.miterLimit = 3;
  const trace = () => {
    ctx.beginPath();
    digits.forEach((d, i) => {
      const x = i * (10 + GLYPH_GAP);
      for (const path of GLYPHS[d] || []) {
        path.forEach(([px, py], k) => (k ? ctx.lineTo(x + px, py) : ctx.moveTo(x + px, py)));
        ctx.closePath();
      }
    });
  };
  for (const [stroke, width] of outlines) {
    trace(); ctx.strokeStyle = stroke; ctx.lineWidth = width * 2; ctx.stroke();
    // The stroke also runs around the counters; fill them in under the number.
    trace(); ctx.fillStyle = stroke; ctx.fill('evenodd');
  }
  trace(); ctx.fillStyle = color; ctx.fill('evenodd');
  ctx.restore();
}

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

// ---------------------------------------------------------------------------
// Jersey atlas: one 512 x 256 cell per player. A cell holds the unwrapped
// torso of his jersey (u around the body starting at the left side, back at
// u = 0.25, front at u = 0.75, so both numbers read left to right; v from the
// waist seam up to the collar) above his two sleeves (u around the arm with
// the outside of the shoulder in the middle, v from the top of the shoulder
// cap down to the cuff). The last cell but one holds the painted faces
// (face.js), side by side. The last is shared by everybody on a side: plain
// white for the parts that take their colour from vertex colours, the club's
// first colour for those that wear it, the pant leg and hips with their side
// stripes, and the sock; the defense's is two before it. Eight rows (a 2048 px square) hold
// the offense and every defender who can come on in another personnel
// package, with room to spare.

export const ATLAS = { cols: 4, rows: 8, cellW: 512, cellH: 256, pad: 4 };
// Cells are painted at a scale times that size: 2 (a 4096 px atlas) keeps
// the numerals, nameplates and seams crisp in close-ups on High and Ultra;
// the lower tiers, which have no close-ups, paint 1 (2048 px, a quarter of
// the memory and of the texture reads' bandwidth).
let PX = 1;

// Invented surnames for the nameplates: no two men of an atlas share one,
// and the substitutes' atlas starts in the second half of the list.
const SURNAMES = ['HOLLIS', 'BRANDT', 'OKAFOR', 'MERCER', 'DELANEY', 'VOSS', 'TILLMAN', 'REYES', 'KOWALSKI', 'BANKS', 'STROUD', 'AMADI', 'LINDQVIST', 'PRUITT', 'CASTELLO', 'WHITAKER', 'NAKASHIMA', 'DUPREE', 'HARGROVE', 'ODUYA', 'FENWICK', 'SALAZAR', 'MCALLEN', 'TRASK', 'BOYETTE', 'IRONS', 'KEALOHA', 'RADFORD', 'SUMNER', 'ABARA', 'COLTER', 'VANCE',
  'ASHBY', 'BECKFORD', 'CALLOWAY', 'DRUMM', 'EASLEY', 'FALEOLO', 'GRADY', 'HOLLOWAY', 'IBEKWE', 'JESSUP', 'KIRKLAND', 'LOFTON', 'MACKEY', 'NORWOOD', 'OSBORNE', 'PELL', 'QUARLES', 'RENFROW', 'STANCIL', 'TAUFUA', 'UNDERHILL', 'VICKERS', 'WADLEY', 'YARBROUGH', 'ZELLER', 'ARCENEAUX', 'BIGELOW', 'CROWELL', 'DEVEREAUX', 'ENOS', 'FULCHER', 'GAITHER', 'HUXLEY', 'KINCAID'];
export function surnameFor(spec, index = 0) {
  return SURNAMES[((index * 7 + 19) % 32) + (spec.substitute ? 32 : 0)];
}

// Regions [x, y, w, h] as fractions of a cell inside its padding, y up.
export const REGIONS = {
  torso: [0, 0.38, 1, 0.62],
  sleeveL: [0.01, 0, 0.48, 0.35],
  sleeveR: [0.51, 0, 0.48, 0.35],
  // In the shared cell:
  white: [0.01, 0.8, 0.1, 0.19],
  primary: [0.01, 0.55, 0.1, 0.19],
  leg: [0.15, 0, 0.34, 1],
  hips: [0.53, 0, 0.34, 1],
  sock: [0.91, 0, 0.08, 1],
  shoe: [0.01, 0.02, 0.125, 0.48],
  // The face's relief in the fold map only: its paint has a cell of its own.
  face: [0.01, 0.02, 0.125, 0.74],
};

// Measured from the lofts in rig.js: perimeter and height of the torso piece
// and of the sleeve, in yards.
const TORSO = { around: 1.36, span: 0.435 }, SLEEVE = { around: 0.62, span: 0.29 };

// A painter for one region of one cell: rect(u0, v0, u1, v1) fills in the
// region's own 0..1 coordinates (v up), `bleed` paints a little past the
// region's edge so filtering never picks up a neighbour.
function painter(ctx, x0, y0, name) {
  const cellW = ATLAS.cellW * PX, cellH = ATLAS.cellH * PX, pad = ATLAS.pad * PX, [rx, ry, rw, rh] = REGIONS[name];
  const X = x0 + pad + rx * (cellW - 2 * pad), W = rw * (cellW - 2 * pad);
  const H = rh * (cellH - 2 * pad), Y = y0 + pad + (1 - ry - rh) * (cellH - 2 * pad);
  return {
    X, Y, W, H,
    x: u => X + u * W, y: v => Y + (1 - v) * H,
    rect(u0, v0, u1, v1, color, bleed = 0) {
      ctx.fillStyle = color;
      ctx.fillRect(X + u0 * W - bleed, Y + (1 - v1) * H - bleed, (u1 - u0) * W + 2 * bleed, (v1 - v0) * H + 2 * bleed);
    },
  };
}

function paintJersey(ctx, x0, y0, spec, index = 0, game = false) {
  const cellW = ATLAS.cellW * PX, cellH = ATLAS.cellH * PX, look = jerseyFor(spec, game);
  const shade = look.light ? 'rgba(24,38,56,' : 'rgba(0,0,0,', tintTo = look.light ? 'rgba(255,255,255,' : 'rgba(255,255,255,';
  ctx.fillStyle = look.jersey;
  ctx.fillRect(x0, y0, cellW, cellH);
  const t = painter(ctx, x0, y0, 'torso');
  const pxU = t.W / TORSO.around, pxV = t.H / TORSO.span, squeeze = pxU / pxV;
  // Ventilated side panels under the arms and their seams.
  for (const u of [0, 0.5, 1]) {
    t.rect(u - 0.045, 0, u + 0.045, 0.6, shade + (look.light ? '0.1)' : '0.16)'));
    for (const e of [-0.045, 0.045]) t.rect(u + e - 0.002, 0, u + e + 0.002, 0.6, shade + '0.2)');
  }
  // The yoke seam over the shoulder pads, front and back, and a faint
  // highlight on the panel above it.
  t.rect(0, 0.735, 1, 0.742, shade + '0.2)');
  t.rect(0, 0.742, 1, 0.93, tintTo + '0.035)');
  // The seam of the collar, and the club's diamond under its V. (The top rows
  // are the trim's: the collar band and the cuffs of the jersey sample them.)
  t.rect(0, 0.965, 1, 1.02, look.trim);
  t.rect(0, 0.958, 1, 0.966, shade + '0.3)');
  const dx = 0.009 * t.W, dy = 0.026 * t.H, cx = t.x(0.75), cy = t.y(0.815);
  ctx.fillStyle = look.light ? look.trim : TEAM.silver;
  ctx.beginPath(); ctx.moveTo(cx, cy - dy); ctx.lineTo(cx + dx, cy); ctx.lineTo(cx, cy + dy); ctx.lineTo(cx - dx, cy); ctx.closePath(); ctx.fill();
  // Numbers: front and back.
  // Big enough to read from the game camera; one thin twill border, so the
  // fill stays bold when the texture is minified.
  // A silver twill border is set off from the fill by a keyline of the
  // jersey's own colour, so the edge of the numeral stays sharp.
  const keyed = look.outline === TEAM.silver;
  const outlines = keyed ? [[look.outline, 0.95], [look.jersey, 0.4]] : [[look.outline, 0.7]];
  for (const [u, v, height] of [[0.75, 0.43, 0.225], [0.25, 0.42, 0.265]]) {
    drawNumber(ctx, spec.number, t.x(u), t.y(v), pxV * height, look.number, squeeze, outlines);
  }
  // Nameplate across the back of the pads: a sewn-on strip with the surname
  // in the interface's block capitals.
  {
    const name = surnameFor(spec, index), h = pxV * 0.044, cx = t.x(0.25), cy = t.y(0.83);
    ctx.save();
    ctx.translate(cx, cy); ctx.scale(squeeze, 1);
    ctx.font = `400 ${h * 1.75}px "Jersey 10", "Arial Narrow", Arial, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    try { ctx.letterSpacing = (h * 0.06) + 'px'; } catch { /* older canvases */ }
    const half = ctx.measureText(name).width / 2 + h * 0.5;
    // (Only a whisper of the strip's edge: a dark one eats the letters once
    // they are a few pixels high.)
    ctx.fillStyle = shade + '0.1)'; ctx.fillRect(-half, -h * 0.72, half * 2, h * 1.44);
    ctx.strokeStyle = shade + '0.16)'; ctx.lineWidth = Math.max(1, 0.7 * PX); ctx.strokeRect(-half, -h * 0.72, half * 2, h * 1.44);
    ctx.fillStyle = look.number; ctx.fillText(name, 0, h * 0.06);
    ctx.restore();
  }
  // Seams: down both sides of the chest and back panels, and the stitched
  // hem of the collar.
  for (const u of [0.25, 0.75]) for (const e of [-0.155, 0.155]) t.rect(u + e - 0.0012, 0.02, u + e + 0.0012, 0.735, shade + '0.14)');
  // Sleeves: the number on the shoulder cap and two stripes above the hem.
  // On the left sleeve u runs from front to back, on the right back to front.
  for (const name of ['sleeveL', 'sleeveR']) {
    const s = painter(ctx, x0, y0, name), sqz = (s.W / SLEEVE.around) / (s.H / SLEEVE.span);
    drawNumber(ctx, spec.number, s.x(0.5), s.y(0.64), s.H / SLEEVE.span * 0.095, look.number, sqz, keyed ? [[look.outline, 1.0], [look.jersey, 0.42]] : [[look.outline, 0.9]]);
    s.rect(-0.02, 0.30, 1.02, 0.315, shade + '0.25)');
    s.rect(-0.02, 0.07, 1.02, 0.13, look.stripe); s.rect(-0.02, 0.17, 1.02, 0.23, look.stripe);
    s.rect(-0.02, -0.03, 1.02, 0.035, look.light ? look.stripe : shade + '0.35)');
  }
}

// The officials' shirt: black and white stripes down the body and the
// sleeves, a black collar, cuffs and side panels, and a small flash on the chest.
function paintStripes(ctx, x0, y0) {
  const white = '#eceae4', black = '#17181b', p = painter(ctx, x0, y0, 'torso');
  p.rect(0, 0, 1, 1, white, 5 * PX);
  const pairs = 12;
  for (let i = 0; i < pairs; i++) p.rect((i + 0.25) / pairs, -0.02, (i + 0.75) / pairs, 1.02, black);
  p.rect(-0.01, 0.955, 1.01, 1.03, black);
  for (const name of ['sleeveL', 'sleeveR']) {
    const s = painter(ctx, x0, y0, name);
    s.rect(0, 0, 1, 1, white, 5 * PX);
    for (let i = 0; i < 6; i++) s.rect((i + 0.25) / 6, -0.02, (i + 0.75) / 6, 1.02, black);
    s.rect(-0.02, -0.03, 1.02, 0.09, black);
  }
}

// A side's cell: white, its first colour, the pant leg, the hips and the sock.
function paintShared(ctx, x0, y0, club) {
  const cellW = ATLAS.cellW * PX, cellH = ATLAS.cellH * PX;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(x0, y0, cellW, cellH);
  painter(ctx, x0, y0, 'primary').rect(0, 0, 1, 1, club.primary, 3 * PX);
  const stripes = (p, at, k = 1) => {
    for (const u of at) {
      p.rect(u - 0.055 * k, -0.02, u + 0.055 * k, 1.02, club.stripe[0], 0);
      p.rect(u - 0.019 * k, -0.02, u + 0.019 * k, 1.02, club.stripe[1], 0);
    }
  };
  // Leg: u = 0 and 1 are the outside of the leg; v = 0 the cuff below the
  // knee, v = 1 the hip.
  const leg = painter(ctx, x0, y0, 'leg');
  leg.rect(0, 0, 1, 1, club.pants, 5 * PX);
  stripes(leg, [0, 1]);
  leg.rect(-0.03, 0, 1.03, 0.03, 'rgba(0,0,0,0.3)');                    // hem
  // Panel seams: the inseam, and the pockets of the thigh and knee pads on
  // the front of the leg (u = 0.25 is the front, 0.5 the inside).
  const dark = 'rgba(28,34,44,', lite = 'rgba(255,255,255,';
  leg.rect(0.497, 0, 0.503, 1, dark + '0.3)');
  leg.rect(0.746, 0, 0.754, 1, dark + '0.1)');
  const pocket = (u0, v0, u1, v1, r) => {
    const x = leg.x(u0), y = leg.y(v1), w = leg.x(u1) - x, h = leg.y(v0) - y;
    ctx.beginPath(); ctx.roundRect(x, y, w, h, r * PX);
    ctx.fillStyle = lite + '0.04)'; ctx.fill();
    ctx.strokeStyle = dark + '0.1)'; ctx.lineWidth = 1.5 * PX; ctx.stroke();
  };
  pocket(0.14, 0.52, 0.36, 0.78, 16);
  pocket(0.16, 0.11, 0.34, 0.24, 12);
  // The elastic cuff below the knee.
  leg.rect(-0.03, 0.03, 1.03, 0.036, lite + '0.1)');
  // Hips: the stripes run on up both sides to the waist; a laced fly.
  const hips = painter(ctx, x0, y0, 'hips');
  hips.rect(0, 0, 1, 1, club.pants, 5 * PX);
  stripes(hips, [0, 0.5, 1], 0.6);
  hips.rect(0.245, 0.55, 0.255, 0.9, 'rgba(30,38,50,0.4)');
  for (let i = 0; i < 4; i++) hips.rect(0.235, 0.6 + i * 0.07, 0.265, 0.615 + i * 0.07, 'rgba(240,240,240,0.8)');
  // The waistband seam and the seat seam down the back.
  hips.rect(0, 0.9, 1, 0.908, 'rgba(28,34,44,0.22)');
  hips.rect(0.747, 0.05, 0.753, 0.9, 'rgba(28,34,44,0.2)');
  // Sock: v = 1 below the knee, v = 0 at the ankle. Navy with two silver
  // hoops over a white lower leg.
  const sock = painter(ctx, x0, y0, 'sock');
  sock.rect(0, 0, 1, 1, TEAM.white, 5 * PX);
  sock.rect(-0.2, 0.46, 1.2, 1.05, club.sock[0]);
  sock.rect(-0.2, 0.56, 1.2, 0.6, club.sock[1]); sock.rect(-0.2, 0.64, 1.2, 0.68, club.sock[1]);
  paintShoe(ctx, x0, y0, club);
}

// The upper of a cleat laid flat: u round it from the +X side by the sole
// (0.25) and the other side to the instep (0.75), v from the heel to the toe.
function paintShoe(ctx, x0, y0, club) {
  const p = painter(ctx, x0, y0, 'shoe');
  p.rect(0, 0, 1, 1, '#ffffff', 3 * PX);
  const path = (points, close = true) => { ctx.beginPath(); points.forEach(([u, v], i) => ctx[i ? 'lineTo' : 'moveTo'](p.x(u), p.y(v))); if (close) ctx.closePath(); };
  const seam = 'rgba(40,46,56,0.55)';
  // Both sides: a wedge in the club's colour from the arch to the heel, and
  // the darker rand above the sole. `side(u)` measures up from the sole's edge.
  for (const side of [k => 0.04 - k, k => 0.46 + k]) {
    path([[side(0.0), 0.13], [side(0.13), 0.1], [side(0.17), 0.24], [side(0.03), 0.62]]); ctx.fillStyle = club.primary; ctx.fill();
    path([[side(0.155), 0.3], [side(0.19), 0.31], [side(0.05), 0.68], [side(0.035), 0.66]]); ctx.fillStyle = club.primary; ctx.fill();
    path([[side(-0.06), 0], [side(-0.005), 0], [side(-0.005), 1], [side(-0.06), 1]]); ctx.fillStyle = 'rgba(30,34,42,0.55)'; ctx.fill();
    ctx.strokeStyle = seam; ctx.lineWidth = 1.2 * PX;
    // The eyestay beside the laces, and the toe cap's curved seam.
    path([[side(0.235), 0.36], [side(0.215), 0.5], [side(0.245), 0.66]], false); ctx.stroke();
    path([[side(0.0), 0.7], [side(0.1), 0.735], [side(0.29), 0.72]], false); ctx.stroke();
    path([[side(0.0), 0.14], [side(0.14), 0.09], [side(0.24), 0.1]], false); ctx.stroke();
  }
  // The tongue down the middle of the instep, and the toe box's vents.
  p.rect(0.69, 0.3, 0.81, 0.655, 'rgba(38,42,52,0.72)');
  ctx.fillStyle = 'rgba(40,46,56,0.5)';
  for (let i = 0; i < 4; i++) for (let j = -2; j <= 2; j++) { ctx.beginPath(); ctx.arc(p.x(0.75 + j * 0.035), p.y(0.76 + i * 0.03), 0.8 * PX, 0, Math.PI * 2); ctx.fill(); }
}

// The cell of faces.
function paintFaces(ctx, x0, y0) {
  const cellW = ATLAS.cellW * PX, cellH = ATLAS.cellH * PX, pad = ATLAS.pad * PX, w = (cellW - 2 * pad) / FACES;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(x0, y0, cellW, cellH);
  let s = 11;
  const random = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  FACE_LOOKS.forEach((look, i) => paintFace(ctx, x0 + pad + i * w, y0 + pad, w, cellH - 2 * pad, look, random));
}

// The atlas can be painted again at another scale (atlas.repaint(px), into a
// new texture); every place in it is a fraction of its size, so the bodies'
// texture coordinates hold at any scale. With `defer` a paint waits for
// atlas.flush() (the athletes call it before each frame), so a scale chosen
// and then changed before the first frame (the scene starts at Balanced,
// then takes the player's tier) is painted only once. `game`: dressed for a
// match (jerseyFor); atlas.dress(game) changes everybody's clothes.
export function buildJerseyAtlas(players, { scale: px = 2, defer = false, game = false } = {}) {
  const { cols, rows } = ATLAS;
  const last = cols * rows - 1, offsets = new Map();
  const origin = (col, row) => [(col * ATLAS.cellW + ATLAS.pad) / (cols * ATLAS.cellW), 1 - ((row + 1) * ATLAS.cellH - ATLAS.pad) / (rows * ATLAS.cellH)];
  // Those who bring a cell of their own (`cell`: the officials' stripes) share
  // one, after everybody's.
  const guests = players.filter(p => p.cell);
  players = players.filter(p => !p.cell);
  if (guests.length && players.length >= cols * rows - 3) throw new Error('Jersey atlas has no cell left for the officials');
  players.forEach((spec, i) => offsets.set(spec.id, origin(i % cols, Math.floor(i / cols))));
  for (const g of guests) offsets.set(g.id, origin((last - 3) % cols, Math.floor((last - 3) / cols)));
  if (players.length >= cols * rows - 2) throw new Error('Jersey atlas holds ' + (cols * rows - 3) + ' players');
  let ctx = null, pending = false;
  const paint = () => {
    const cellW = ATLAS.cellW * px, cellH = ATLAS.cellH * px;
    PX = px;
    players.forEach((spec, i) => {
      const x0 = (i % cols) * cellW, y0 = Math.floor(i / cols) * cellH;
      ctx.save(); ctx.beginPath(); ctx.rect(x0, y0, cellW, cellH); ctx.clip();
      paintJersey(ctx, x0, y0, spec, i, game);
      ctx.restore();
    });
    for (const [cell, club] of [[last, CLUBS.home], [last - 2, game ? CLUBS.visitors : CLUBS.home]]) paintShared(ctx, (cell % cols) * cellW, Math.floor(cell / cols) * cellH, club);
    if (guests.length) paintStripes(ctx, ((last - 3) % cols) * cellW, Math.floor((last - 3) / cols) * cellH);
    paintFaces(ctx, ((last - 1) % cols) * cellW, Math.floor((last - 1) / cols) * cellH);
    PX = 1;
  };
  const scale = [(ATLAS.cellW - 2 * ATLAS.pad) / (cols * ATLAS.cellW), (ATLAS.cellH - 2 * ATLAS.pad) / (rows * ATLAS.cellH)];
  const faces = origin((last - 1) % cols, Math.floor((last - 1) / cols));
  const shared = origin(last % cols, Math.floor(last / cols)), sharedAway = origin((last - 2) % cols, Math.floor((last - 2) / cols)), [wx, wy, ww, wh] = REGIONS.white;
  const white = [shared[0] + (wx + ww / 2) * scale[0], shared[1] + (wy + wh / 2) * scale[1]];
  const atlas = {
    offsets, scale, white, shared, sharedAway, faces, texture: null, px: 0,
    get game() { return game; },
    // Paints the atlas at px times the cell size into a new texture (at the
    // next flush() when deferred); the old one is the caller's to dispose.
    repaint(scaleTo) {
      px = scaleTo;
      const c = canvas(cols * ATLAS.cellW * px, rows * ATLAS.cellH * px);
      ctx = c.getContext('2d');
      const texture = new THREE.CanvasTexture(c);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 8;
      atlas.texture = texture; atlas.px = px;
      pending = true;
      if (!defer) atlas.flush();
      return texture;
    },
    // Dresses everybody for a match or for practice, in the same texture.
    dress(match) {
      if (match === game) return;
      game = match; pending = true;
      if (!defer) atlas.flush();
    },
    // Paints a deferred repaint; nothing to do otherwise.
    flush() {
      if (!pending) return;
      pending = false;
      paint();
      atlas.texture.needsUpdate = true;
    },
  };
  atlas.repaint(px);
  // The nameplates are set in the interface's face; if it was not
  // loaded yet they were painted in a fallback, so paint again once it is.
  const face = '400 20px "Jersey 10"';
  if (typeof document !== 'undefined' && document.fonts?.load && !document.fonts.check(face)) {
    document.fonts.load(face).then(found => { if (found.length && !pending) { paint(); atlas.texture.needsUpdate = true; } }).catch(() => {});
  }
  return atlas;
}

// ---------------------------------------------------------------------------
// Helmet texture, on the azimuthal disc the shell is unwrapped to
// (geometry.js helmetUV): the crown in the middle, the front of the shell at
// the top, the athlete's left on the right. The club's shell is navy with a
// silver centre stripe from brow to nape and its two chevrons on both sides;
// the visitors' crimson with a white stripe and their crown. Vent slots, ear
// holes and bumper labels. The corners are outside the disc: bottom left is
// white (facemask, strap and visor take vertex colours), bottom right is the
// dark padding and edge trim.
//
// The disc of a defender is one to the right of the other's (rig.js), so a
// match has a texture of two shells side by side, and practice repeats one.
const helmetPaint = {};
// Each painted once: the squad and the substitutes on the sideline share it.
export function helmetTexture(game = false) {
  return helmetPaint[game ? 'game' : 'practice'] ||= paintHelmets(game ? [CLUBS.home, CLUBS.visitors] : [CLUBS.home]);
}
function paintHelmets(clubs) {
  const S = 1024, c = canvas(S * clubs.length, S), ctx = c.getContext('2d');
  clubs.forEach((club, i) => { ctx.save(); ctx.beginPath(); ctx.rect(i * S, 0, S, S); ctx.clip(); ctx.translate(i * S, 0); paintHelmet(ctx, club); ctx.restore(); });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (clubs.length === 1) { t.wrapS = THREE.RepeatWrapping; t.repeat.x = 2; }
  return t;
}
// `hex` moved toward white by k.
const shadeHex = (hex, k) => '#' + new THREE.Color(hex).lerp(new THREE.Color('#ffffff'), k * k).getHexString();
function paintHelmet(ctx, club) {
  const S = 512;
  ctx.scale(2, 2);
  const R = phi => 0.5 * phi / 152 * S, at = (thetaDeg, phiDeg) => {
    const th = thetaDeg * Math.PI / 180;
    return [S / 2 + R(phiDeg) * Math.sin(th), S / 2 - R(phiDeg) * Math.cos(th)];
  };
  ctx.fillStyle = club.shell; ctx.fillRect(0, 0, S, S);
  // Centre stripe, with a core and dark keylines.
  const w = 0.05 * S;
  ctx.fillStyle = club.band[0]; ctx.fillRect(S / 2 - w / 2 - 2, 0, w + 4, S);
  ctx.fillStyle = club.band[1]; ctx.fillRect(S / 2 - w / 2, 0, w, S);
  ctx.fillStyle = club.band[2]; ctx.fillRect(S / 2 - w * 0.17, 0, w * 0.34, S);
  // What is cut into the shell and screwed to it. Each cut has a lit lower
  // lip, each screw a bright head: the paint has no relief of its own.
  const lip = shadeHex(club.shell, 0.34), deep = '#04070c';
  const slot = (th, ph, rot, long, wide) => {
    const [x, y] = at(th, ph);
    ctx.save(); ctx.translate(x, y); ctx.rotate(rot);
    ctx.fillStyle = lip; ctx.beginPath(); ctx.ellipse(0, 0, wide + 1.4, long + 1.4, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = deep; ctx.beginPath(); ctx.ellipse(0, 0, wide, long, 0, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  };
  // A ridge moulded into the shell along points (theta, phi): the shell's own
  // colour, a shade darker on one side and lighter on the other. (A dark line
  // looked like a crack.)
  const under = '#' + new THREE.Color(club.shell).multiplyScalar(0.62).getHexString();
  const seam = (points, side) => {
    const line = points.map(([th, ph]) => at(side * th, ph));
    ctx.lineCap = 'round';
    for (const [d, color, width] of [[1.6, under, 2.6], [0, lip, 1.5]]) {
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.globalAlpha = d ? 0.8 : 0.42;
      ctx.beginPath(); ctx.moveTo(line[0][0] + d, line[0][1] + d);
      for (let i = 1; i < line.length - 1; i++) ctx.quadraticCurveTo(line[i][0] + d, line[i][1] + d, (line[i][0] + line[i + 1][0]) / 2 + d, (line[i][1] + line[i + 1][1]) / 2 + d);
      ctx.lineTo(line.at(-1)[0] + d, line.at(-1)[1] + d); ctx.stroke();
    }
    ctx.globalAlpha = 1;
  };
  const screw = (th, ph, r = 3) => {
    const [x, y] = at(th, ph);
    ctx.fillStyle = deep; ctx.beginPath(); ctx.arc(x, y, r + 1, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#c3c8ce'; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#5a616a'; ctx.beginPath(); ctx.arc(x, y, r * 0.4, 0, Math.PI * 2); ctx.fill();
  };
  // Vents either side of the spine, front and back, and one over each temple.
  for (const s of [-1, 1]) {
    slot(s * 36, 43, s * 0.5, 13, 3.6); slot(s * 24, 60, s * 0.25, 9, 3); slot(s * 148, 50, -s * 0.45, 13, 3.6); slot(s * 70, 34, s * 1.2, 11, 3.2); slot(s * 160, 74, -s * 0.3, 9, 3);
    // The edge of the jaw flap, up round the ear, and the seam of the back.
    seam([[60, 92], [70, 100], [82, 121], [98, 128], [112, 122]], s);
    seam([[118, 96], [140, 101], [166, 103]], s);
    screw(s * 57, 97); screw(s * 60, 126); screw(s * 34, 79, 2.6); screw(s * 118, 116); screw(s * 104, 88, 2.4);
  }
  for (const s of [-1, 1]) {
    // Ear hole: a rubber ring in a cut edge.
    const [ex, ey] = at(s * 92, 110);
    for (const [r, color] of [[12.5, lip], [11.4, '#15191f'], [9.6, '#3a414b'], [8.6, '#020305']]) { ctx.fillStyle = color; ctx.beginPath(); ctx.arc(ex, ey, r, 0, Math.PI * 2); ctx.fill(); }
    // The club mark: two silver chevrons pointing forward (up the texture).
    const [lx, ly] = at(s * 90, 84);
    if (club.mark === 'crown') { crown(ctx, lx, ly + 2, 96, s); continue; }
    const chevron = (y, k, fill) => {
      ctx.fillStyle = fill; ctx.beginPath();
      for (const [px, py] of [[0, -46], [34, 4], [34, 26], [0, -22], [-34, 26], [-34, 4]]) ctx.lineTo(lx + px * k, ly + y + py * k);
      ctx.closePath(); ctx.fill();
    };
    chevron(-8, 1.12, '#eef0f2'); chevron(-8, 1, TEAM.silver); chevron(30, 0.92, '#eef0f2');
  }
  // The bumper label at the nape (the brow's is modelled, geometry.js).
  ctx.fillStyle = '#e4e6e9';
  const [nx, ny] = at(180, 121); ctx.fillRect(nx - 30, ny - 6, 60, 12);
  ctx.fillStyle = club.primary; ctx.fillRect(nx - 20, ny - 1, 40, 3);
  // Corners.
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, S - 56, 56, 56);
  ctx.fillStyle = '#0b0d11'; ctx.fillRect(S - 56, S - 56, 56, 56);
}

// The visitors' crown on the side of a shell. (Up the head is toward the
// middle of the disc, so it stands on its side here, mirrored left and right.)
function crown(ctx, x, y, size, side) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(-side * Math.PI / 2);
  drawVisitorMark(ctx, 0, 0, size * 0.62, '#f3f1ec', '#26060b');
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Detail layers: small tiling micro-surfaces computed as height fields, one
// layer of a texture array each. Texel = (normal x, normal y, roughness
// variation, crease shading); 0.5 is neutral everywhere.

export const GRAIN = { none: 0, mesh: 1, knit: 2, skin: 3, rib: 4, leather: 5, weave: 6 };
// World size of one tile of each layer, yards.
export const GRAIN_TILE = [1, 0.026, 0.02, 0.035, 0.03, 0.03, 0.03];
const DETAIL_SIZE = 128;

const hash2 = (x, y) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };
// Distance to the nearest point of a jittered n x n grid, wrapping at the
// tile edge, in cells.
function cellular(u, v, n, jitter = 0.8) {
  const x = u * n, y = v * n, ix = Math.floor(x), iy = Math.floor(y);
  let best = 9;
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const cx = ix + i, cy = iy + j, wx = ((cx % n) + n) % n, wy = ((cy % n) + n) % n;
    const px = cx + 0.5 + (hash2(wx, wy) - 0.5) * jitter, py = cy + 0.5 + (hash2(wy + 17, wx + 5) - 0.5) * jitter;
    best = Math.min(best, Math.hypot(x - px, y - py));
  }
  return best;
}
const wave = x => Math.sin(x * Math.PI * 2);

const DETAIL_LAYERS = [
  { height: () => 0.5, gain: 0 },
  // Jersey mesh: staggered round perforations in a fine knit.
  { height(u, v) {
    const n = 6, row = Math.floor(v * n), uu = (u * n + 0.5 * (row % 2)) % 1, vv = (v * n) % 1;
    const hole = 1 - smoothstep(0.14, 0.3, Math.hypot(uu - 0.5, vv - 0.5));
    return 0.82 - 0.8 * hole + 0.09 * wave(u * 24) * wave(v * 24);
  }, gain: 1.0, crease: 0.7, rough: 0.5 },
  // Stretch knit of the pants: fine diagonal ribs.
  { height: (u, v) => 0.5 + 0.3 * wave(12 * (u + v)) + 0.2 * wave(24 * u) * wave(24 * v), gain: 0.55, crease: 0.35, rough: 0.5 },
  // Skin: pores and a little mottling.
  { height: (u, v) => 0.7 - 0.5 * Math.exp(-((cellular(u, v, 14) / 0.3) ** 2)) + 0.15 * wave(3 * u + 0.2) * wave(2 * v), gain: 0.35, crease: 0.5, rough: 0.8 },
  // Rib knit (socks, sleeves, collars): ribs along v.
  { height: (u, v) => Math.abs(Math.cos(u * Math.PI * 10)) ** 0.7 + 0.06 * wave(v * 40), gain: 0.9, crease: 0.6, rough: 0.4 },
  // Pebbled grain (gloves, cleats, belts).
  { height: (u, v) => 1 - smoothstep(0.1, 0.62, cellular(u, v, 12)), gain: 0.8, crease: 0.5, rough: 0.6 },
  // Plain weave (tape, towels).
  { height: (u, v) => 0.5 + 0.25 * wave(16 * u) + 0.25 * wave(16 * v) + 0.2 * (hash2(Math.floor(u * 64), Math.floor(v * 64)) - 0.5), gain: 0.7, crease: 0.6, rough: 0.5 },
];

let detailData = null;
function buildDetailData() {
  if (detailData) return detailData;
  const S = DETAIL_SIZE, data = new Uint8Array(S * S * 4 * DETAIL_LAYERS.length), e = 1 / S;
  const byte = v => Math.max(0, Math.min(255, Math.round(v * 255)));
  DETAIL_LAYERS.forEach((layer, index) => {
    const h = new Float32Array(S * S);
    let mean = 0;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const k = layer.height((x + 0.5) * e, (y + 0.5) * e); h[y * S + x] = k; mean += k; }
    mean /= S * S;
    const at = (x, y) => h[((y + S) % S) * S + ((x + S) % S)];
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const o = (index * S * S + y * S + x) * 4, here = at(x, y);
      const dx = (at(x + 1, y) - at(x - 1, y)) * 0.5, dy = (at(x, y + 1) - at(x, y - 1)) * 0.5;
      data[o] = byte(0.5 - dx * layer.gain * 4);
      data[o + 1] = byte(0.5 - dy * layer.gain * 4);
      data[o + 2] = byte(0.5 - (here - mean) * (layer.rough || 0));
      data[o + 3] = byte(0.5 + (here - mean) * (layer.crease || 0) * 0.5);
    }
  });
  return (detailData = data);
}

export function detailTexture() {
  const t = new THREE.DataArrayTexture(buildDetailData(), DETAIL_SIZE, DETAIL_SIZE, DETAIL_LAYERS.length);
  t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

// ---------------------------------------------------------------------------
// The ball: tanned leather with a white stripe near each tip, four panel
// seams, and a pebble-grain normal map computed like the detail layers.

// How far round the ball is at v (0..1 tip to tip), as a share of its middle.
const girth = v => ballRadiusAt((v - 0.5) * BALL.length) / BALL.radius;

function leatherTexture() {
  const W = 512, H = 256, c = canvas(W, H), ctx = c.getContext('2d');
  ctx.fillStyle = '#6f3a1f'; ctx.fillRect(0, 0, W, H);
  let s = 7;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  // The panels narrow to the tips, so marks there are drawn wider to come out round.
  const mark = (x, y, a, b, turn) => { ctx.beginPath(); ctx.ellipse(x, y, a / Math.max(0.06, girth(y / H)), b, turn, 0, Math.PI * 2); ctx.fill(); };
  // Wear: darker scuffs and lighter rubbed patches, then the pebble speckle.
  for (let i = 0; i < 90; i++) {
    ctx.fillStyle = rnd() < 0.5 ? 'rgba(38,16,6,0.10)' : 'rgba(150,92,54,0.08)';
    mark(rnd() * W, rnd() * H, 8 + rnd() * 26, 6 + rnd() * 18, 0);
  }
  for (let i = 0; i < 9000; i++) {
    ctx.fillStyle = rnd() < 0.5 ? 'rgba(40,18,6,0.22)' : 'rgba(160,98,58,0.16)';
    const size = 0.7 + rnd() * 0.9, y = rnd() * H; if (rnd() < girth(y / H) + 0.05) mark(rnd() * W, y, size, size, 0);
  }
  // Practice-ball stripes near both tips, on the two panels either side of
  // the laces (u = 0.5 is the lace seam).
  ctx.fillStyle = '#ece8dc';
  for (const v of [0.2, 0.8]) ctx.fillRect(0.25 * W + 4, v * H - 7, 0.5 * W - 8, 14);
  // Four panel seams from tip to tip (u = 0, .25, .5, .75), with stitches.
  for (const u of [0, 0.25, 0.5, 0.75, 1]) {
    ctx.fillStyle = 'rgba(24,9,3,0.85)'; ctx.fillRect(u * W - 1.5, 0, 3, H);
    ctx.fillStyle = 'rgba(190,150,110,0.45)';
    for (let y = 4; y < H; y += 7) { ctx.fillRect(u * W - 5, y, 2.5, 2); ctx.fillRect(u * W + 2.5, y, 2.5, 2); }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

let leatherNormalData = null;
function leatherNormal() {
  const W = 1024, H = 512;
  if (!leatherNormalData) {
    const h = new Float32Array(W * H), data = new Uint8Array(W * H * 4);
    // Pebbles, and the grooves of the four seams. Fewer pebbles go round
    // toward the tips (halving, one count blended into the next), so they
    // keep their size and shape there.
    const pebbles = (u, v, k) => 1 - smoothstep(0.1, 0.62, cellular(u, v * 0.56 * 132 / k, k, 0.9));
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const u = (x + 0.5) / W, v = (y + 0.5) / H;
      const step = Math.min(3.999, Math.log2(1 / Math.max(0.03, girth(v)))), k = 132 >> Math.floor(step), t = smoothstep(0.35, 0.65, step % 1);
      const pebble = (t < 1 ? (1 - t) * pebbles(u, v, k) : 0) + (t > 0 ? t * pebbles(u, v, k >> 1) : 0);
      const seam = Math.abs(((u * 4 + 0.5) % 1) - 0.5) / 4;
      h[y * W + x] = 0.5 * pebble - 1.6 * (1 - smoothstep(0, 0.004, seam));
    }
    const at = (x, y) => h[Math.max(0, Math.min(H - 1, y)) * W + ((x + W) % W)];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4, dx = at(x + 1, y) - at(x - 1, y), dy = at(x, y + 1) - at(x, y - 1);
      const n = 1 / Math.hypot(dx * 2, dy * 2, 1);
      data[o] = Math.round(255 * (0.5 - dx * n)); data[o + 1] = Math.round(255 * (0.5 - dy * n)); data[o + 2] = Math.round(255 * (0.5 + 0.5 * n)); data[o + 3] = 255;
    }
    leatherNormalData = data;
  }
  const t = new THREE.DataTexture(leatherNormalData, W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

// Roughness, metalness and sheen per kind of surface; baked per vertex because
// the squad's cloth, skin, rubber and metal share one material.
export const SURFACE = {
  cloth: [0.76, 0, 0.2], pants: [0.7, 0, 0.17], belt: [0.5, 0, 0], sock: [0.86, 0, 0.2], skin: [0.5, 0, 0.1],
  eye: [0.12, 0, 0], sleeve: [0.55, 0, 0.3], glove: [0.6, 0, 0.1], grip: [0.82, 0, 0], cleat: [0.36, 0, 0], sole: [0.6, 0, 0], tape: [0.9, 0, 0.15], towel: [1, 0, 0.3],
  collar: [0.85, 0, 0.2], cap: [0.9, 0, 0.1],
  shell: [0.2, 0.08, 0], padding: [0.9, 0, 0], facemask: [0.36, 0.55, 0], strap: [0.62, 0, 0], visor: [0.05, 0.85, 0],
};

// The squad's materials: one for every body (vertex colours carry the skin,
// glove and cleat colours; the atlas carries the jerseys,
// their numbers and the striped pants and socks; the detail array carries the
// weave of each fabric, the stain noise the wear of a session), one
// clear-coated material for the helmets, and the ball.
export function createMaterials(players, { atlasScale = 2, defer = false, manager } = {}) {
  const atlas = buildJerseyAtlas(players, { scale: atlasScale, defer });
  return {
    atlas,
    detail: detailTexture(),
    folds: foldTexture(manager),
    stain: stainTexture(),
    body: new THREE.MeshPhysicalMaterial({ name: 'athlete-body', map: atlas.texture, vertexColors: true, roughness: 1, metalness: 1, sheen: 1, sheenRoughness: 0.5, sheenColor: '#ffffff' }),
    helmet: new THREE.MeshPhysicalMaterial({ name: 'athlete-helmet', map: helmetTexture(atlas.game), vertexColors: true, roughness: 1, metalness: 1, clearcoat: 1, clearcoatRoughness: 0.08 }),
    leather: new THREE.MeshStandardMaterial({ name: 'ball-leather', map: leatherTexture(), normalMap: leatherNormal(), normalScale: new THREE.Vector2(0.7, 0.7), roughness: 0.58 }),
    laces: new THREE.MeshStandardMaterial({ name: 'ball-laces', color: '#efece2', roughness: 0.75 }),
  };
}
