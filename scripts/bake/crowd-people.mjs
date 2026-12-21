// Who sits in the stands: the variants of the crowd atlas, as poses and
// clothes for the shader in crowd.glsl.mjs. Metres; the origin is the seat
// and the field is toward +z. Left and right are the viewer's.
//
// The order here is the order in the atlas: SEATED first, then STANDING.
// Within each, those with a number on their chest come first (they cannot be
// mirrored).

const add = (a, b) => a.map((v, i) => v + b[i]), sub = (a, b) => a.map((v, i) => v - b[i]), mul = (a, k) => a.map(v => v * k);
const len = a => Math.hypot(...a), unit = a => mul(a, 1 / (len(a) || 1));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
// Column-major rotation: yaw about y, then pitch (forward) about x, then roll.
export function turn(yaw, pitch, roll = 0) {
  const [cy, sy, cp, sp, cr, sr] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch), Math.cos(roll), Math.sin(roll)];
  const Y = [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]], X = [[1, 0, 0], [0, cp, -sp], [0, sp, cp]], Z = [[cr, -sr, 0], [sr, cr, 0], [0, 0, 1]];
  const m = (A, B) => A.map(r => B[0].map((_, j) => r.reduce((s, v, k) => s + v * B[k][j], 0)));
  const R = m(m(Y, X), Z);
  return [0, 1, 2].flatMap(j => [0, 1, 2].map(i => R[i][j]));
}
const apply = (R, v) => [0, 1, 2].map(i => R[i] * v[0] + R[3 + i] * v[1] + R[6 + i] * v[2]);

const UPPER = 0.29, FORE = 0.265;
// Shoulder and hand to elbow, bent toward `hint`.
function elbow(s, h, hint) {
  const d = sub(h, s), l = Math.min(len(d), (UPPER + FORE) * 0.985), u = unit(d);
  const a = (UPPER * UPPER - FORE * FORE + l * l) / (2 * l), r = Math.sqrt(Math.max(0, UPPER * UPPER - a * a));
  const side = unit(sub(hint, mul(u, hint[0] * u[0] + hint[1] * u[1] + hint[2] * u[2])));
  return { e: add(add(s, mul(u, a)), mul(side, r)), h: add(s, mul(u, l)) };
}

// Hands by pose, in the upper body's own frame ([left, right] from the
// viewer; x across, y up from the pelvis, z toward the field), with the way
// each elbow points.
const DOWN = [[-0.6, -0.7, -0.4], [0.6, -0.7, -0.4]], OUT = [[-1, -0.2, -0.1], [1, -0.2, -0.1]];
const HANDS = {
  lap: [[-0.045, 0.02, 0.20], [0.055, 0.03, 0.22]],
  knees: [[-0.13, 0.03, 0.34], [0.13, 0.03, 0.34]],
  folded: [[0.10, 0.215, 0.185], [-0.10, 0.24, 0.20]],
  chin: [[-0.02, 0.05, 0.22], [0.035, 0.50, 0.155]],
  drink: [[-0.08, 0.03, 0.22], [0.13, 0.27, 0.27]],
  sip: [[-0.07, 0.03, 0.22], [0.05, 0.50, 0.17]],
  phone: [[-0.045, 0.24, 0.27], [0.045, 0.24, 0.27]],
  clasp: [[-0.025, 0.30, 0.24], [0.03, 0.31, 0.245]],
  wide: [[-0.24, 0.02, 0.24], [0.22, 0.03, 0.24]],
  point: [[-0.08, 0.04, 0.22], [0.40, 0.50, 0.28]],
  brow: [[-0.07, 0.04, 0.22], [0.11, 0.655, 0.12]],
  clap: [[-0.045, 0.36, 0.30], [0.045, 0.37, 0.30]],
  up: [[-0.33, 0.90, 0.05], [0.33, 0.92, 0.05]],
  high: [[-0.17, 0.97, 0.06], [0.17, 0.97, 0.06]],
  fist: [[-0.24, 0.10, 0.10], [0.27, 0.93, 0.08]],
  fists: [[-0.29, 0.63, 0.16], [0.29, 0.63, 0.16]],
  overhead: [[-0.035, 0.86, 0.14], [0.035, 0.87, 0.14]],
  shout: [[-0.085, 0.56, 0.19], [0.085, 0.56, 0.19]],
  film: [[-0.05, 0.80, 0.27], [0.05, 0.80, 0.27]],
  head: [[-0.15, 0.80, -0.02], [0.15, 0.80, -0.02]],
  hips: [[-0.21, 0.06, 0.02], [0.21, 0.06, 0.02]],
  foam: [[-0.23, 0.06, 0.10], [0.24, 0.88, 0.08]],
  half: [[-0.32, 0.45, 0.24], [0.33, 0.47, 0.24]],
};
const ELBOWS = { folded: OUT, chin: DOWN, up: OUT, high: OUT, fists: [[-0.6, -0.8, -0.2], [0.6, -0.8, -0.2]], overhead: OUT, shout: [[-0.9, -0.5, 0], [0.9, -0.5, 0]], head: [[-1, 0.1, 0.2], [1, 0.1, 0.2]], hips: [[-1, 0, -0.5], [1, 0, -0.5]], half: DOWN };

// One person. `pose` names the hands; the rest has defaults.
export function person(o) {
  const stand = !!o.stand, tall = o.tall ?? 1, wide = o.wide ?? 1;
  const pelvis = [0, stand ? 0.50 * tall : 0.10, stand ? 0 : -0.02];
  const chest = turn(o.yaw ?? 0, o.lean ?? (stand ? 0.03 : 0.08), o.roll ?? 0);
  const head = turn((o.yaw ?? 0) + (o.look ?? 0), (o.nod ?? 0.02), (o.tilt ?? 0));
  const world = v => add(pelvis, apply(chest, v));
  const arms = [];
  for (const side of [0, 1]) {
    const sx = side ? 1 : -1, s = world([sx * 0.165 * wide, 0.388, -0.01]);
    const { e, h } = elbow(s, world(HANDS[o.pose][side]), apply(chest, (ELBOWS[o.pose] || DOWN)[side]));
    arms.push(s, e, h);
  }
  const legs = [], hop = o.stride ?? 0;
  for (const side of [0, 1]) {
    const sx = side ? 1 : -1;
    if (stand) legs.push([sx * 0.085, pelvis[1] - 0.02, 0], [sx * (0.10 + hop * 0.03), 0.04, 0.03], [sx * (0.12 + hop * 0.05), -0.36, -0.01]);
    else legs.push([sx * 0.085, 0.085, 0.03], [sx * (0.12 + (o.spread ?? 0.03)), 0.085, 0.43], [sx * (0.12 + (o.spread ?? 0.03)), -0.34, 0.40]);
  }
  return {
    chest, pelvis, head, headAt: world([0, 0.645, 0.018]), arms, legs,
    build: [wide, o.deep ?? wide, o.belly ?? 0, o.bust ?? 0],
    cloth: [{ tee: 0, jersey: 1, hoodie: 2, jacket: 3 }[o.cloth ?? 'tee'], o.sleeve ?? ({ tee: 0.62, jersey: 0.86 }[o.cloth ?? 'tee'] ?? 1.93), o.loose ?? ({ tee: 0.35, jersey: 0.8, hoodie: 0.8, jacket: 1 }[o.cloth ?? 'tee']), o.seed ?? 0.3],
    hair: [{ bald: 0, short: 1, long: 2, bun: 3, cap: 4, back: 5, beanie: 6, hood: 7, curls: 8, tail: 9 }[o.hair ?? 'short'], o.beard ? 1 : 0, o.shades ? 1 : 0, o.mouth ?? 0],
    prop: [o.cup ? 1 : 0, o.phone ? 1 : 0, o.scarf ? 1 : 0, o.foam ? 1 : 0],
    print: o.print ?? '',
  };
}

const P = (pose, cloth, hair, rest = {}) => ({ pose, cloth, hair, ...rest });
export const SEATED = [
  // Numbered: never mirrored.
  P('lap', 'jersey', 'short', { print: '12', look: 0.2 }), P('knees', 'jersey', 'cap', { print: '26', lean: 0.22, look: -0.25, wide: 1.06 }),
  P('folded', 'jersey', 'short', { print: '54', beard: 1, wide: 1.12, belly: 0.7 }), P('drink', 'jersey', 'back', { print: '81', cup: 1, look: 0.3 }),
  P('clasp', 'jersey', 'long', { print: '7', wide: 0.9, look: 0.15, yaw: 0.12 }), P('chin', 'jersey', 'curls', { print: '34', lean: 0.18, look: -0.3 }),
  P('phone', 'jersey', 'tail', { print: '17', phone: 1, wide: 0.88, nod: 0.45 }), P('wide', 'jersey', 'beanie', { print: '99', wide: 1.16, belly: 1, beard: 1 }),
  P('lap', 'jersey', 'long', { print: '4', wide: 0.88, yaw: -0.25, look: -0.3 }), P('sip', 'jersey', 'cap', { print: '62', cup: 1, wide: 1.08 }),
  P('clap', 'jersey', 'short', { print: '21', mouth: 0.5, lean: 0.14 }), P('knees', 'jersey', 'bald', { print: '75', beard: 1, wide: 1.15, belly: 0.8, lean: 0.24 }),
  // The rest.
  P('lap', 'tee', 'short', { look: -0.35, yaw: -0.15 }), P('knees', 'hoodie', 'cap', { lean: 0.26, look: 0.3 }), P('folded', 'jacket', 'short', { look: 0.15, seed: 0.9 }), P('lap', 'jacket', 'long', { wide: 0.92, scarf: 1, seed: 0.1 }),
  P('drink', 'hoodie', 'beanie', { cup: 1, beard: 1, look: -0.2 }), P('phone', 'hoodie', 'long', { phone: 1, wide: 0.9, nod: 0.5 }), P('chin', 'hoodie', 'hood', { lean: 0.2 }), P('clasp', 'jacket', 'cap', { shades: 1, lean: 0.12, seed: 0.8 }),
  P('wide', 'tee', 'bald', { shades: 1, wide: 1.14, belly: 1 }), P('lap', 'tee', 'tail', { wide: 0.86, look: 0.45, yaw: 0.2 }), P('knees', 'tee', 'curls', { lean: 0.2, look: -0.15 }), P('folded', 'hoodie', 'back', { yaw: 0.2, look: 0.25, beard: 1 }),
  P('brow', 'tee', 'short', { look: 0.35, yaw: 0.15 }), P('sip', 'jacket', 'bun', { cup: 1, wide: 0.88, seed: 0.2 }), P('lap', 'hoodie', 'short', { yaw: 0.3, look: 0.4 }), P('clap', 'tee', 'long', { wide: 0.88, mouth: 0.6 }),
  P('clasp', 'tee', 'cap', { wide: 1.04, look: -0.1, beard: 1 }), P('point', 'jacket', 'short', { look: 0.4, yaw: 0.1, mouth: 0.4, seed: 0.7 }), P('lap', 'jacket', 'bald', { wide: 1.1, belly: 0.6, seed: 0.6 }), P('wide', 'hoodie', 'beanie', { look: -0.4, yaw: -0.2 }),
  P('phone', 'tee', 'short', { phone: 1, nod: 0.45, lean: 0.16 }), P('folded', 'tee', 'long', { wide: 0.88, look: 0.3, shades: 1 }), P('knees', 'jacket', 'back', { lean: 0.28, look: 0.1, seed: 0.9 }), P('drink', 'tee', 'curls', { cup: 1, look: -0.35, wide: 0.92 }),
  P('chin', 'tee', 'short', { lean: 0.22, beard: 1, look: 0.2 }), P('lap', 'hoodie', 'cap', { yaw: -0.3, look: -0.35, shades: 1 }), P('clasp', 'hoodie', 'bun', { wide: 0.86, scarf: 1 }), P('clap', 'jacket', 'beanie', { scarf: 1, mouth: 0.3, seed: 0.3 }),
  // Children, and people turned to their neighbours.
  P('lap', 'tee', 'short', { tall: 0.8, wide: 0.74, small: 0.78 }), P('clap', 'hoodie', 'tail', { wide: 0.72, small: 0.76, mouth: 0.6 }), P('lap', 'jacket', 'short', { yaw: 0.7, look: 0.5, mouth: 0.4, seed: 0.5 }), P('lap', 'hoodie', 'long', { yaw: -0.7, look: -0.5, wide: 0.9, mouth: 0.3 }),
  P('knees', 'tee', 'cap', { yaw: 0.45, look: 0.45, lean: 0.2 }), P('folded', 'jacket', 'cap', { yaw: -0.2, look: -0.45, wide: 1.1, belly: 0.5, seed: 0.8 }), P('sip', 'tee', 'tail', { cup: 1, wide: 0.86, yaw: -0.2 }), P('wide', 'jacket', 'short', { shades: 1, beard: 1, wide: 1.08, seed: 0.1 }),
];
export const STANDING = [
  P('up', 'jersey', 'short', { print: '12', mouth: 1 }), P('fists', 'jersey', 'cap', { print: '54', mouth: 1, wide: 1.1 }), P('high', 'jersey', 'long', { print: '7', mouth: 0.9, wide: 0.9 }), P('overhead', 'jersey', 'bald', { print: '75', beard: 1, wide: 1.14, belly: 0.8 }),
  P('fist', 'jersey', 'back', { print: '26', mouth: 1, look: 0.2 }), P('clap', 'jersey', 'curls', { print: '34', mouth: 0.6 }), P('foam', 'jersey', 'short', { print: '81', foam: 1, mouth: 0.8 }), P('shout', 'jersey', 'tail', { print: '17', wide: 0.88, mouth: 1 }),
  P('up', 'hoodie', 'beanie', { mouth: 1, yaw: 0.15 }), P('high', 'tee', 'short', { mouth: 1, yaw: -0.15 }), P('clap', 'jacket', 'cap', { mouth: 0.3, seed: 0.9 }), P('up', 'tee', 'long', { wide: 0.88, mouth: 1 }),
  P('film', 'tee', 'tail', { phone: 1, wide: 0.88 }), P('fists', 'hoodie', 'short', { beard: 1, mouth: 1 }), P('overhead', 'jacket', 'long', { wide: 0.9, scarf: 1, seed: 0.2, mouth: 0.6 }), P('fist', 'tee', 'curls', { mouth: 1, yaw: 0.2 }),
  P('shout', 'hoodie', 'cap', { mouth: 1 }), P('up', 'jacket', 'short', { shades: 1, mouth: 0.8, seed: 0.7, wide: 1.06 }), P('clap', 'tee', 'bun', { wide: 0.86, mouth: 0.6 }), P('head', 'hoodie', 'back', { mouth: 0.8 }),
  P('foam', 'hoodie', 'beanie', { foam: 1, mouth: 0.8 }), P('half', 'tee', 'bald', { beard: 1, wide: 1.12, belly: 0.9, mouth: 0.8 }), P('high', 'jacket', 'beanie', { scarf: 1, mouth: 1, seed: 0.4 }), P('fist', 'hoodie', 'long', { wide: 0.9, mouth: 1, yaw: -0.2 }),
  P('clap', 'hoodie', 'short', { yaw: 0.3, look: 0.2 }), P('film', 'jacket', 'cap', { phone: 1, seed: 0.8 }), P('up', 'tee', 'cap', { small: 0.8, wide: 0.76, mouth: 1 }), P('fists', 'tee', 'tail', { small: 0.84, wide: 0.78, mouth: 1 }),
  P('hips', 'jacket', 'short', { look: 0.3, seed: 0.6 }), P('hips', 'tee', 'cap', { shades: 1, wide: 1.1, belly: 0.8 }), P('folded', 'hoodie', 'beanie', { look: -0.2 }), P('overhead', 'tee', 'short', { mouth: 0.5, beard: 1 }),
].map(p => ({ ...p, stand: true }));
