import * as THREE from '../../vendor/three.module.js';
import { Squad, Rig, createGeometries, BONES, HELMET_CENTRE } from './rig.js';
import { Pose, armAngles } from './pose.js';
import { capGeometry, earGeometry } from './geometry.js';
import { HAND, setHand } from './hands.js';
import { skinVertex } from './skin.js';

// People who are not players: the coaches and staff on the sideline. They are
// the athletes' own body (the same skeleton, limbs, hands and face, at the
// reduced level of detail), dressed in a polo shirt, trousers and a cap
// instead of pads and a helmet, put in a pose and frozen: each pose is baked
// once into plain geometry, one piece per material, for the static scenery.

const BONE_HEAD = BONES.indexOf('head');

// Each kind of surface is baked in a marker colour and sorted out afterwards.
const KIND = { shirt: '#ff0000', trousers: '#00ff00', skin: '#0000ff', shoes: '#ffff00' };
const STAFF_LOOK = { staff: true, skin: KIND.skin, glove: KIND.skin, cleat: KIND.shoes, dress: KIND };

const _c = new THREE.Vector3(), _n = new THREE.Vector3(), _hand = new THREE.Vector3(), _pole = new THREE.Vector3();
const _axis = new THREE.Vector3(), _u = new THREE.Vector3(), _v = new THREE.Vector3(), _w = new THREE.Vector3();

// Poses, standing. Hand targets are in the chest frame (x to his left, z ahead).
const POSES = {
  // Weight on one leg, arms hanging.
  atEase(pose, d) {
    pose.pelvis.x = 0.025; pose.hips.z = 0.05; pose.spine.z = -0.04;
    armAngles(pose, 0, d, 0.1, 0.3, 0.1); armAngles(pose, 1, d, 0.04, 0.22, 0.12);
    pose.head.y = 0.25;
  },
  // Hands on the hips, elbows out.
  handsOnHips(pose, d) {
    for (let i = 0; i < 2; i++) {
      const s = i ? -1 : 1;
      pose.hands[i].set(s * 0.2 * d.torso, -0.33 * d.k, 0.03);
      pose.elbows[i].set(s, -0.1, -0.5);
      pose.wrists[i].set(0.5, 0, -0.5);
      setHand(pose, i, HAND.CARRY, 0.6);
    }
    pose.spine.x = -0.03; pose.head.y = -0.2;
  },
  // Arms folded across the chest.
  armsCrossed(pose, d) {
    pose.hands[0].set(-0.1, -0.08 * d.k, 0.165); pose.hands[1].set(0.11, -0.11 * d.k, 0.15);
    pose.elbows[0].set(1, -0.9, 0.1); pose.elbows[1].set(-1, -0.9, 0.1);
    pose.wrists[0].set(0.2, 0, 0.4); pose.wrists[1].set(0.2, 0, -0.4);
    setHand(pose, 0, HAND.CARRY, 0.5); setHand(pose, 1, HAND.CARRY, 0.5);
    pose.spine.x = -0.05; pose.pelvis.x = -0.02; pose.hips.z = -0.04;
  },
  // Reading a play sheet held in the left hand.
  clipboard(pose, d) {
    pose.hands[0].set(0.1, -0.1 * d.k, 0.25); pose.elbows[0].set(0.9, -1, -0.2); pose.wrists[0].set(-0.2, 0, -0.9);
    setHand(pose, 0, HAND.CARRY, 0.7);
    armAngles(pose, 1, d, 0.05, 0.25, 0.1);
    pose.head.x = 0.35; pose.spine.x = 0.06;
  },
};
export const FIGURE_POSES = Object.keys(POSES);
// Width, height and depth: a few men of different builds.
export const FIGURE_BUILDS = [[1.06, 1, 1.1], [0.98, 1.02, 0.98], [1.12, 0.99, 1.22], [1, 0.97, 1.04], [1.02, 1.04, 1.02]];
const HEADSETS = new Set(['clipboard', 'handsOnHips']);

// A coach's headset: a band over the cap, a cup on each ear, a microphone.
function headsetGeometry() {
  const arc = Array.from({ length: 9 }, (_, i) => { const t = i / 8 * Math.PI; return new THREE.Vector3(Math.cos(t) * 0.099, 0.004 + Math.sin(t) * 0.154, -0.012); });
  const band = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(arc), 18, 0.0055, 5).scale(1, 1, 2).translate(0, 0, 0.012);
  const cups = [1, -1].map(side => new THREE.CylinderGeometry(0.03, 0.026, 0.02, 14).rotateZ(-side * Math.PI / 2).translate(side * 0.096, 0, -0.01));
  const boom = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([[0.102, -0.012, 0], [0.095, -0.042, 0.045], [0.062, -0.056, 0.082], [0.026, -0.052, 0.1]].map(v => new THREE.Vector3(...v))), 10, 0.003, 5);
  const tip = new THREE.SphereGeometry(0.0085, 8, 6).translate(0.022, -0.052, 0.101);
  return [band, ...cups, boom, tip];
}

// From the measures of face.js and geometry.js's face to the head's frame, as the rig places it.
const faceFrame = rig => new THREE.Matrix4().makeTranslation(0, HELMET_CENTRE - 0.052, 0.022).scale(new THREE.Vector3(rig.headSize, rig.headSize, rig.headSize)).premultiply(rig.head.matrixWorld);

const bump = (x, c, w) => Math.exp(-(((x - c) / w) ** 2)), ramp = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
// What multiplies the skin's colour at (x, y, z) of a bare head, face.js's
// measures: cropped hair below the cap, brows, lips, a day's beard, blood in
// the cheeks and the nose, shade under the bill and in the sockets.
function headPaint(x, y, z, out) {
  const ax = Math.abs(x);
  out.setRGB(1, 1, 1);
  const mix = (r, g, b, k) => out.setRGB(out.r * (1 + (r - 1) * k), out.g * (1 + (g - 1) * k), out.b * (1 + (b - 1) * k));
  if (z > -0.01) {
    mix(1.0, 0.62, 0.55, 0.5 * bump(ax, 0.042, 0.018) * bump(y, -0.006, 0.02) + 0.45 * bump(ax, 0, 0.013) * bump(y, -0.014, 0.014));
    mix(0.5, 0.36, 0.34, 0.8 * bump(ax, 0.031, 0.019) * bump(y, 0.022, 0.011));
    mix(0.2, 0.15, 0.13, Math.min(1, 1.25 * ramp(0.009, 0.016, ax) * ramp(0.056, 0.046, ax) * bump(y, 0.0395 - 6 * (ax - 0.034) ** 2, 0.0042)));
    mix(0.78, 0.42, 0.42, ramp(0.027, 0.02, ax) * bump(y, -0.0487, 0.0085));
    mix(0.25, 0.15, 0.15, ramp(0.028, 0.022, ax) * bump(y, -0.0487, 0.0016));
    const jaw = Math.max(ramp(-0.024 - 0.7 * Math.max(0, 0.06 - ax), -0.05 - 0.4 * Math.max(0, 0.055 - ax), y) * (1 - ramp(0.028, 0.021, ax) * bump(y, -0.053, 0.011)), ramp(0.03, 0.022, ax) * bump(y, -0.0335, 0.005));
    mix(0.55, 0.5, 0.5, 0.75 * jaw);
    mix(0.62, 0.58, 0.6, ramp(0.03, 0.05, y));   // under the bill
  }
  // Hair round the back and down to the sideburns, short at the neck.
  const line = -0.052 + 0.035 * ramp(-0.075, -0.03, z) + 0.058 * ramp(-0.012, 0.022, z);
  mix(0.17, 0.14, 0.13, ramp(0.03, 0.012, z) * ramp(line - 0.008, line + 0.012, y));
  // The neck in the shade of the jaw.
  mix(0.6, 0.55, 0.55, 0.8 * bump(y, -0.112, 0.022) * ramp(-0.03, 0.02, z));
  return out;
}

// One plain piece's own shading, a colour per vertex: what it brings, times `value`.
function evenly(geometry, value = 1) {
  const own = geometry.attributes.color, colors = new Float32Array(geometry.attributes.position.count * 3).fill(value);
  if (own) for (let i = 0; i < colors.length; i++) colors[i] *= own.array[i];
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return geometry;
}

// What of the full set a near figure takes: what is bare on him.
const bare = full => Object.fromEntries(Object.entries(full).filter(([name]) => /^(face|eyes|lids|faceDetails|glove|digit\d)$/.test(name)));

// The club's two chevrons on the left breast of the shirt: laid on whatever
// cloth of `shirt` (triangles: position, normal, colour) lies there. `chest`
// is the chest's frame, `into` its inverse.
function chestMark(shirt, chest, into) {
  const tris = [], a = new THREE.Vector3(), out = [];
  for (let i = 0; i < shirt.length; i += 27) {
    const t = [0, 9, 18].map(o => a.fromArray(shirt, i + o).applyMatrix4(into).toArray());
    if (t.every(p => p[2] > 0 && Math.abs(p[0] - 0.09) < 0.14 && Math.abs(p[1] - 0.17) < 0.14)) tris.push(t);
  }
  const lay = (x, y) => {
    let z = 0;
    for (const [p, q, r] of tris) {
      const d = (q[1] - r[1]) * (p[0] - r[0]) + (r[0] - q[0]) * (p[1] - r[1]);
      if (Math.abs(d) < 1e-9) continue;
      const u = ((q[1] - r[1]) * (x - r[0]) + (r[0] - q[0]) * (y - r[1])) / d, v = ((r[1] - p[1]) * (x - r[0]) + (p[0] - r[0]) * (y - r[1])) / d;
      if (u >= -1e-4 && v >= -1e-4 && u + v <= 1.0001) z = Math.max(z, u * p[2] + v * q[2] + (1 - u - v) * r[2]);
    }
    return z;
  };
  const normal = new THREE.Vector3(0.1, 0.12, 1).transformDirection(chest);
  for (const low of [0, 0.019]) for (const s of [-1, 1]) for (let k = 0; k < 3; k++) {
    const at = (t, top) => { const x = 0.088 + s * 0.026 * t, y = 0.158 + low + 0.021 * (1 - t) + (top ? 0.0115 : 0); return a.set(x, y, lay(x, y) + 0.0022).applyMatrix4(chest).toArray(); };
    const A = at(k / 3, 0), B = at((k + 1) / 3, 0), C = at((k + 1) / 3, 1), D = at(k / 3, 1);
    for (const p of s > 0 ? [A, B, C, A, C, D] : [A, C, B, A, D, C]) out.push(...p, ...normal.toArray(), 1.6, 2.4, 5);
  }
  return out;
}

const baked = new Map();

// One person in `pose` (a FIGURE_POSES name), standing at the origin and
// facing +Z, feet on the ground: { shirt, trousers, skin, shoes, cap, dark,
// white, sheet }, each a geometry (position, normal, and color: its own
// shading, which multiplies the piece's colour) or null. `dark` and `white`
// are his eyes, his belt and a coach's headset; `sheet` the play sheet he reads.
// `proxy` (not enumerable) is his shadow caster (see proxyGeometry). `far`:
// for people no camera comes near, the reduced face without its eyes and
// mouth and a coarser cap, about 2,800 triangles instead of 6,800. Baked
// once per pose and shared.
export function bakeFigure(pose = 'atEase', { far = false } = {}) {
  const key = pose + (far ? ':far' : '');
  if (baked.has(key)) return baked.get(key);
  const materials = { body: new THREE.MeshBasicMaterial(), helmet: new THREE.MeshBasicMaterial() };
  const squad = new Squad(new THREE.Scene(), 1, materials, { lod: false });
  // The reduced body with the full face: a bare head is looked at.
  const low = createGeometries({ low: true }), full = far ? {} : createGeometries();
  const rig = new Rig(squad, { id: 'staff-' + pose, role: 'staff', team: 'offense', number: 0, look: STAFF_LOOK }, 0, far ? low : { ...low, ...bare(full) }, { offset: [0, 0], scale: [1, 1], white: [0.5, 0.5] });
  squad.finish();

  const p = new Pose(), d = rig.dims;
  p.pelvis.set(0, d.hipY - 0.006, 0);
  p.feet[0].set(0.13, d.ankle, 0.01); p.feet[1].set(-0.13, d.ankle, -0.02);
  p.footRot[0].y = 0.2; p.footRot[1].y = -0.2;
  (POSES[pose] || POSES.atEase)(p, d);
  rig.apply(p, 0, 0, 0);

  // Skin every vertex where the pose puts it and sort the triangles by kind.
  const g = squad.meshes.body.geometry, colour = g.attributes.color, kinds = { shirt: [], trousers: [], skin: [], shoes: [], dark: [], white: [] };
  const kindOf = v => {
    const r = colour.getX(v), gr = colour.getY(v), b = colour.getZ(v), top = Math.max(r, gr, b);
    if (top <= 0) return 'dark';
    if (b / top > 0.9 && r / top < 0.1 && gr / top < 0.1) return 'skin';
    if (r / top > 0.9 && gr / top > 0.9 && b / top < 0.1) return 'shoes';
    if (r / top > 0.9 && gr / top < 0.1) return 'shirt';
    if (gr / top > 0.9 && r / top < 0.1) return 'trousers';
    // The whites of the eyes are a grey, shaded under the lid.
    return top > 0.3 || (top > 0.06 && Math.min(r, gr, b) > 0.6 * top) ? 'white' : 'dark';
  };
  const neck = rig.world.neck.y, toFace = faceFrame(rig).invert(), shading = g.attributes.athSurface, chest = new THREE.Matrix4().copy(rig.chest.matrixWorld).invert();
  const own = new THREE.Color();
  for (let i = 0; i < g.index.count; i += 3) {
    const tri = [g.index.getX(i), g.index.getX(i + 1), g.index.getX(i + 2)], kind = kindOf(tri[0]), list = kinds[kind];
    for (const v of tri) {
      skinVertex(g, squad.bones.data, v, _c); skinNormal(g, squad.bones.data, v, _n);
      const shade = 0.45 + 0.55 * shading.getW(v);
      own.setRGB(shade, shade, shade);
      if (kind === 'skin' && _c.y > neck - 0.05) {
        _hand.copy(_c).applyMatrix4(toFace);
        headPaint(_hand.x, _hand.y, _hand.z, own).multiplyScalar(0.8 + 0.2 * shading.getW(v));
      } else if (kind === 'shirt') {
        // The placket down from the collar, and the shade the arms and the chest throw on the belly.
        _hand.copy(_c).applyMatrix4(chest);
        if (_hand.z > 0.05) own.multiplyScalar(1 - 0.3 * bump(_hand.x, 0, 0.012) * ramp(-0.02, 0.06, _hand.y));
      }
      list.push(_c.x, _c.y, _c.z, _n.x, _n.y, _n.z, own.r, own.g, own.b);
    }
    // A far face is a smooth one: its eyes and mouth would be a pixel.
    if (far && (kind === 'dark' || kind === 'white') && _c.y > neck) list.length -= 27;
  }
  if (!far) kinds.dark.push(...chestMark(kinds.shirt, rig.chest.matrixWorld, chest));
  const out = {};
  for (const [kind, positions] of Object.entries(kinds)) {
    if (!positions.length) { out[kind] = null; continue; }
    // Shared corners are welded so each surface shades smoothly.
    out[kind] = weld(positions);
  }
  out.cap = evenly(merge(capGeometry(far).map(part => part.applyMatrix4(faceFrame(rig)))));
  out.skin = join(out.skin, evenly(merge(earGeometry(far).map(part => part.applyMatrix4(faceFrame(rig)))), 0.8));
  if (HEADSETS.has(pose) && !far) out.dark = join(out.dark, evenly(merge(headsetGeometry().map(part => part.applyMatrix4(faceFrame(rig))))));
  // Not one of the pieces to draw: whoever lays out the pieces does not meet it.
  Object.defineProperty(out, 'proxy', { value: proxyGeometry(rig), enumerable: false });
  if (pose === 'clipboard') {
    const sheet = new THREE.BoxGeometry(0.2, 0.012, 0.27);
    _hand.copy(rig.world.palms[0]).addScaledVector(rig.world.palmNormals[0], 0.045).add(_w.set(0, 0.06, 0));
    sheet.applyMatrix4(new THREE.Matrix4().compose(_hand.add(_pole.set(0.02, 0.03, 0.02)), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.75, 0.25, 0)), new THREE.Vector3(1, 1, 1)));
    out.sheet = evenly(sheet);
  } else out.sheet = null;

  for (const x of [...Object.values(low), ...Object.values(full)]) x.dispose();
  for (const m of Object.values(squad.meshes)) m.geometry.dispose();
  squad.bones.texture.dispose(); materials.body.dispose(); materials.helmet.dispose();
  baked.set(key, out);
  return out;
}

// ---------------------------------------------------------------------------
// The substitutes: players in uniform, who stand, kneel and sit along the
// stadium's sidelines (env/substitutes.js). They are the squad's reduced
// bodies with the same pads, jerseys and helmets, posed and baked like the
// staff, but each pose is drawn many times over: what differs from man to
// man (his jersey, his skin, his gloves) is left open here and filled in per
// instance.

const lean = (pose, d, x, back = 0) => { pose.spine.x = x; pose.pelvis.z = -back; };
const onHip = (pose, d, i) => {
  const s = i ? -1 : 1;
  pose.hands[i].set(s * 0.21 * d.torso, -0.34 * d.k, 0.05);
  pose.elbows[i].set(s, -0.1, -0.5);
  pose.wrists[i].set(0.5, 0, -0.5);
  setHand(pose, i, HAND.CARRY, 0.6);
};
// `helmet`: worn, or held in the left hand ('hand'); a cap goes on instead.
const SUBSTITUTES = {
  watching: { pose(pose, d) {
    pose.pelvis.x = -0.03; pose.hips.z = -0.05; pose.spine.z = 0.04;
    armAngles(pose, 0, d, 0.06, 0.25, 0.2); armAngles(pose, 1, d, 0.12, 0.35, 0.2);
    pose.head.y = -0.3;
  } },
  hips: { pose(pose, d) { onHip(pose, d, 0); onHip(pose, d, 1); pose.head.y = 0.2; pose.spine.x = -0.02; } },
  // Both hands on the collar of the pads, elbows down, as players rest their arms.
  collar: { pose(pose, d) {
    for (let i = 0; i < 2; i++) {
      const s = i ? -1 : 1;
      pose.hands[i].set(s * 0.13, 0.1 * d.k, 0.25);
      pose.elbows[i].set(s * 0.8, -1, -0.1);
      setHand(pose, i, HAND.CLAMP, 0.8);
    }
    pose.pelvis.x = 0.03; pose.hips.z = 0.05; pose.head.y = 0.35;
  } },
  // Helmet hanging from the left hand by the facemask, the other on the hip.
  bareheaded: { helmet: 'hand', pose(pose, d) {
    armAngles(pose, 0, d, 0.05, 0.12, 0.2); setHand(pose, 0, HAND.FIST);
    onHip(pose, d, 1); pose.head.y = -0.15; pose.pelvis.x = 0.02;
  } },
  // Arms folded, bareheaded.
  folded: { helmet: 'none', pose(pose, d) {
    pose.hands[0].set(-0.12, -0.1 * d.k, 0.25); pose.hands[1].set(0.13, -0.14 * d.k, 0.24);
    pose.elbows[0].set(1, -0.9, 0.1); pose.elbows[1].set(-1, -0.9, 0.1);
    pose.wrists[0].set(0.2, 0, 0.4); pose.wrists[1].set(0.2, 0, -0.4);
    setHand(pose, 0, HAND.CARRY, 0.5); setHand(pose, 1, HAND.CARRY, 0.5);
    pose.head.y = 0.25; pose.spine.x = -0.03;
  } },
  // Down on the right knee, forearms on the left thigh.
  kneeling: { pose(pose, d) {
    pose.pelvis.set(-0.02, d.shin + 0.13, -0.06);
    pose.feet[0].set(0.15, d.ankle, 0.36); pose.feet[1].set(-0.15, d.ankle + 0.05, -0.5);
    pose.footRot[1].x = 0.9; pose.footRot[0].y = 0.1;
    pose.knees[0].set(0.3, 0.2, 1); pose.knees[1].set(-0.2, -1, 0.6);
    pose.spine.x = 0.3; pose.head.x = -0.1; pose.head.y = -0.2;
    pose.hands[0].set(0.14, -0.3 * d.k, 0.36); pose.hands[1].set(-0.02, -0.33 * d.k, 0.38);
  } },
  // On the bench, elbows on the knees.
  seated: { helmet: 'none', pose(pose, d) {
    pose.pelvis.set(0, BENCH_SEAT + 0.13, 0);
    pose.feet[0].set(0.19, d.ankle, 0.44); pose.feet[1].set(-0.19, d.ankle, 0.38);
    pose.footRot[0].y = 0.25; pose.footRot[1].y = -0.25;
    pose.knees[0].set(0.25, 0.5, 1); pose.knees[1].set(-0.25, 0.5, 1);
    pose.hips.x = 0.12; pose.spine.x = 0.5; pose.head.x = 0.05; pose.head.y = 0.2;
    pose.hands[0].set(0.1, -0.24 * d.k, 0.44); pose.hands[1].set(-0.1, -0.26 * d.k, 0.44);
    pose.elbows[0].set(0.8, -1, 0); pose.elbows[1].set(-0.8, -1, 0);
  } },
  // Sitting back, helmet on, hands on the thighs.
  waiting: { pose(pose, d) {
    pose.pelvis.set(0, BENCH_SEAT + 0.13, 0.02);
    pose.feet[0].set(0.17, d.ankle, 0.5); pose.feet[1].set(-0.2, d.ankle, 0.42);
    pose.footRot[0].y = 0.15; pose.footRot[1].y = -0.25;
    pose.knees[0].set(0.2, 0.5, 1); pose.knees[1].set(-0.3, 0.5, 1);
    pose.spine.x = 0.08; pose.head.y = -0.3; pose.head.x = 0.05;
    pose.hands[0].set(0.19, -0.36 * d.k, 0.28); pose.hands[1].set(-0.19, -0.36 * d.k, 0.28);
    pose.elbows[0].set(1, -0.6, -0.3); pose.elbows[1].set(-1, -0.6, -0.3);
  } },
  // Both arms up: what the bench does for a score.
  cheering: { pose(pose, d) {
    armAngles(pose, 0, d, 2.75, 0.25, 0.3); armAngles(pose, 1, d, 2.6, 0.5, 0.3);
    setHand(pose, 0, HAND.FIST); setHand(pose, 1, HAND.FIST);
    pose.spine.x = -0.12; pose.head.x = -0.2;
    pose.feet[0].set(0.17, d.ankle, 0.05); pose.feet[1].set(-0.17, d.ankle, -0.04);
  } },
};
export const SUBSTITUTE_POSES = Object.keys(SUBSTITUTES);
// Height of a bench's seat, in yards.
export const BENCH_SEAT = 0.5;

// Where a vertex takes its paint from: the uv of a substitute is a place in
// his own cell of the jersey atlas (u from 0), in the shared cell of pants
// and socks (from 2), in the painted faces (from 4), or v is -1: plain white.
const CELLS = { offset: [0, 0], shared: [2, 0], faces: [4, 0], scale: [1, 1], white: [0.5, -1] };
// Colours that differ from man to man are baked as a marker.
const OPEN = { skin: '#0000ff', glove: '#00ff00', cleat: '#ff0000' };
const _m = new THREE.Matrix4(), _m3 = new THREE.Matrix3(), _bind = new THREE.Matrix4();

// One pose, standing at the origin and facing +Z: { body, helmet, proxy }.
// body and helmet carry position, normal, uv, color (what is painted on the
// vertex times its baked occlusion), surface (roughness, metalness) and
// open (0: as painted, 1 skin, 2 glove, 3 cleat); helmet is null when he has
// none about him. The caller disposes `parts`, the reduced body's
// (createGeometries({ low: true })) or, with `full`, the full one's, for men
// close to the camera.
export function bakeSubstitute(name, parts, full = false) {
  const { helmet = 'worn', pose: strike } = SUBSTITUTES[name];
  const squad = new Squad(new THREE.Scene(), 1, {}, { lod: !full });
  const look = { skin: OPEN.skin, glove: OPEN.glove, cleat: OPEN.cleat, cage: name.length % 2 === 0, face: name.length };
  const rig = new Rig(squad, { id: 'sub-' + name, role: 'te', team: 'offense', number: 0, look }, 0, full ? parts : null, CELLS, full ? null : parts);
  const bodies = full ? 'body' : 'bodyLow', helmets = full ? 'helmet' : 'helmetLow';
  const p = new Pose(), d = rig.dims;
  p.pelvis.set(0, d.hipY - 0.006, 0);
  p.feet[0].set(0.15, d.ankle, 0.02); p.feet[1].set(-0.15, d.ankle, -0.02);
  p.footRot[0].y = 0.2; p.footRot[1].y = -0.2;
  strike(p, d);
  rig.apply(p, 0, 0, 0);

  const bones = squad.bones.data;
  const freeze = (source, move = null) => {
    const g = source, count = g.attributes.position.count;
    const position = new Float32Array(count * 3), normal = new Float32Array(count * 3), color = new Float32Array(count * 3);
    const surface = new Float32Array(count * 2), open = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      if (move) _c.fromBufferAttribute(g.attributes.position, i).applyMatrix4(move);
      else skinVertex(g, bones, i, _c);
      _c.toArray(position, i * 3);
      if (move) _n.fromBufferAttribute(g.attributes.normal, i).transformDirection(move);
      else skinNormal(g, bones, i, _n);
      _n.toArray(normal, i * 3);
      const c = g.attributes.color, s = g.attributes.athSurface, shade = 0.4 + 0.6 * s.getW(i);
      let r = c.getX(i), gr = c.getY(i), bl = c.getZ(i);
      open[i] = r === 0 && gr === 0 && bl > 0 ? 1 : r === 0 && bl === 0 && gr > 0 ? 2 : gr === 0 && bl === 0 && r > 0 ? 3 : 0;
      if (open[i]) r = gr = bl = r + gr + bl;
      color[i * 3] = r * shade; color[i * 3 + 1] = gr * shade; color[i * 3 + 2] = bl * shade;
      surface[i * 2] = s.getX(i); surface[i * 2 + 1] = s.getY(i);
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(position, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
    out.setAttribute('uv', g.attributes.uv);
    out.setAttribute('color', new THREE.BufferAttribute(color, 3));
    out.setAttribute('surface', new THREE.BufferAttribute(surface, 2));
    out.setAttribute('open', new THREE.BufferAttribute(open, 1));
    out.setIndex(g.index);
    return out;
  };
  let body = freeze(squad.builders[bodies].build()), shell = null;
  if (helmet === 'worn') shell = freeze(squad.builders[helmets].build());
  else {
    // A knitted cap or a club cap on his head, and the helmet hanging from
    // his fist by its facemask, open side in.
    const [crown, bill] = capGeometry(!full);
    body = addPlain(body, name === 'seated' ? [crown] : [crown, bill], faceFrame(rig));
    body = addPlain(body, earGeometry(!full), faceFrame(rig), true);
    if (helmet === 'hand') {
      _bind.copy(rig.bindInverse[BONE_HEAD]);
      _hand.copy(rig.world.palms[0]).addScaledVector(rig.world.fingerDirs[0], 0.06);
      _m.makeRotationFromEuler(new THREE.Euler(1.25, 0.5, 0, 'YXZ'));
      // From the helmet's centre in the head's frame to under the hand.
      const place = new THREE.Matrix4().makeTranslation(_hand.x + 0.03, _hand.y - 0.13, _hand.z - 0.02).multiply(_m)
        .multiply(new THREE.Matrix4().makeTranslation(0, -HELMET_CENTRE, 0)).multiply(_bind);
      shell = freeze(squad.builders[helmets].build(), place);
    }
  }
  const proxy = proxyGeometry(rig);
  squad.bones.texture.dispose();
  return { body, helmet: shell, proxy };
}

// Adds plain pieces (white in the atlas) to a frozen body: navy, or his own skin's colour.
function addPlain(body, pieces, matrix, skin = false) {
  const lists = { position: [...body.attributes.position.array], normal: [...body.attributes.normal.array], uv: [...body.attributes.uv.array], color: [...body.attributes.color.array], surface: [...body.attributes.surface.array], open: [...body.attributes.open.array] };
  const index = [...body.index.array], own = skin ? new THREE.Color(0.8, 0.8, 0.8) : new THREE.Color('#16294a');
  _m3.setFromMatrix4(matrix);
  for (const piece of pieces) {
    piece.computeVertexNormals();
    const base = lists.open.length, p = piece.attributes.position, n = piece.attributes.normal;
    for (let i = 0; i < p.count; i++) {
      _c.fromBufferAttribute(p, i).applyMatrix4(matrix); _n.fromBufferAttribute(n, i).applyMatrix3(_m3).normalize();
      lists.position.push(_c.x, _c.y, _c.z); lists.normal.push(_n.x, _n.y, _n.z);
      lists.uv.push(...CELLS.white); const shade = piece.attributes.color ? piece.attributes.color.getX(i) : 1; lists.color.push(own.r * shade, own.g * shade, own.b * shade); lists.surface.push(skin ? 0.6 : 0.9, 0); lists.open.push(skin ? 1 : 0);
    }
    for (let i = 0; i < piece.index.count; i++) index.push(base + piece.index.getX(i));
    piece.dispose();
  }
  body.dispose();
  const out = new THREE.BufferGeometry();
  for (const [name, size] of [['position', 3], ['normal', 3], ['uv', 2], ['color', 3], ['surface', 2], ['open', 1]]) out.setAttribute(name, new THREE.Float32BufferAttribute(lists[name], size));
  out.setIndex(index);
  return out;
}

// A stand-in that casts the posed body's shadow for a few per cent of its
// triangles: six-sided tubes between the joints, flattened across the torso,
// and a head. Each sits a little inside the body it stands for, so where
// the body faces the light it is never in its own stand-in's shadow. At a
// shadow map's 40-odd texels a yard the two shadows cannot be told apart.
function proxyGeometry(rig) {
  const W = rig.world, positions = [], index = [];
  const tube = (a, b, ra, rb, across = null, depth = 1) => {
    _axis.subVectors(b, a).normalize();
    // The tube's cross-section: `across` (the body's left-right) squared to
    // the axis, or any direction square to it.
    _u.copy(across || (Math.abs(_axis.y) < 0.9 ? _w.set(0, 1, 0) : _w.set(1, 0, 0)));
    _u.addScaledVector(_axis, -_u.dot(_axis)).normalize();
    _v.crossVectors(_axis, _u);
    const base = positions.length / 3;
    for (const [end, r] of [[a, ra], [b, rb]]) {
      for (let k = 0; k < 6; k++) {
        const t = k * Math.PI / 3;
        _w.copy(end).addScaledVector(_u, Math.cos(t) * r).addScaledVector(_v, Math.sin(t) * r * depth);
        positions.push(_w.x, _w.y, _w.z);
      }
    }
    for (let k = 0; k < 6; k++) {
      const i0 = base + k, i1 = base + (k + 1) % 6;
      index.push(i0, i0 + 6, i1, i1, i0 + 6, i1 + 6);
    }
  };
  const hips = [0, 1].map(i => new THREE.Vector3().setFromMatrixPosition(rig.thighs[i].matrixWorld));
  const across = new THREE.Vector3().subVectors(hips[0], hips[1]);
  for (let i = 0; i < 2; i++) {
    tube(hips[i], W.knees[i], 0.068, 0.048);
    tube(W.knees[i], W.feet[i], 0.046, 0.032);
    tube(W.feet[i], W.toes[i], 0.03, 0.026);
    tube(W.shoulders[i], W.elbows[i], 0.044, 0.036);
    tube(W.elbows[i], W.hands[i], 0.034, 0.026);
  }
  tube(W.pelvis, W.chest, 0.15, 0.15, across, 0.68);
  const shoulders = new THREE.Vector3().subVectors(W.shoulders[0], W.shoulders[1]);
  tube(W.chest, W.neck, 0.16, 0.17, shoulders, 0.64);
  // headTop is the top of a helmet: a bare head under a cap is lower.
  const crown = new THREE.Vector3().lerpVectors(W.neck, W.headTop, 0.5), top = new THREE.Vector3().lerpVectors(W.neck, W.headTop, 0.86);
  tube(W.neck, crown, 0.045, 0.08, shoulders);
  tube(crown, top, 0.08, 0.03, shoulders);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(index);
  return geometry;
}

// The normal of vertex i as its bones have turned it (skinVertex's partner).
function skinNormal(geometry, bones, i, out) {
  const b = geometry.attributes.athBones, w = geometry.attributes.athWeights;
  out.fromBufferAttribute(geometry.attributes.normal, i);
  const { x, y, z } = out, shares = [1 - w.getX(i) - w.getY(i) - w.getZ(i), w.getX(i), w.getY(i), w.getZ(i)];
  out.set(0, 0, 0);
  for (let k = 0; k < 4; k++) {
    const o = b.getComponent(i, k) * 16, s = shares[k];
    out.x += s * (bones[o] * x + bones[o + 4] * y + bones[o + 8] * z);
    out.y += s * (bones[o + 1] * x + bones[o + 5] * y + bones[o + 9] * z);
    out.z += s * (bones[o + 2] * x + bones[o + 6] * y + bones[o + 10] * z);
  }
  return out.normalize();
}

// Indexed geometry from a triangle soup (position, normal and colour per
// corner), with coincident corners merged and their normals averaged.
function weld(soup) {
  const index = [], positions = [], normals = [], colors = [], seen = new Map();
  for (let i = 0; i < soup.length; i += 9) {
    const key = Math.round(soup[i] * 2e4) + ',' + Math.round(soup[i + 1] * 2e4) + ',' + Math.round(soup[i + 2] * 2e4);
    let at = seen.get(key);
    if (at === undefined) { at = positions.length / 3; seen.set(key, at); positions.push(soup[i], soup[i + 1], soup[i + 2]); normals.push(0, 0, 0); colors.push(soup[i + 6], soup[i + 7], soup[i + 8]); }
    for (let k = 0; k < 3; k++) normals[at * 3 + k] += soup[i + 3 + k];
    index.push(at);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  out.setIndex(index);
  out.normalizeNormals();
  return out;
}

// Two finished pieces as one.
function join(a, b) {
  if (!a || !b) return a || b;
  const out = new THREE.BufferGeometry(), base = a.attributes.position.count;
  for (const name of ['position', 'normal', 'color']) out.setAttribute(name, new THREE.Float32BufferAttribute([...a.attributes[name].array, ...b.attributes[name].array], 3));
  out.setIndex([...a.index.array, ...[...b.index.array].map(i => i + base)]);
  a.dispose(); b.dispose();
  return out;
}

function merge(parts) {
  const positions = [], colors = [], index = [];
  for (const part of parts) {
    const base = positions.length / 3, p = part.attributes.position, c = part.attributes.color;
    for (let i = 0; i < p.count; i++) { positions.push(p.getX(i), p.getY(i), p.getZ(i)); colors.push(...(c ? [c.getX(i), c.getY(i), c.getZ(i)] : [1, 1, 1])); }
    for (let i = 0; i < part.index.count; i++) index.push(base + part.index.getX(i));
    part.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  out.setIndex(index);
  out.computeVertexNormals();
  return out;
}
