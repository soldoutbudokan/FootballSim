import * as THREE from '../../vendor/three.module.js';
import { Squad, Rig, createGeometries } from './rig.js';
import { Pose, armAngles } from './pose.js';
import { HAND, setHand } from './hands.js';
import { skinVertex } from './skin.js';

// People who are not players: the coaches and staff on the sideline. They are
// the athletes' own body (the same skeleton, limbs, hands and face, at the
// reduced level of detail), dressed in a polo shirt, trousers and a cap
// instead of pads and a helmet, put in a pose and frozen: each pose is baked
// once into plain geometry, one piece per material, for the static scenery.

// Each kind of surface is baked in a marker colour and sorted out afterwards.
const KIND = { shirt: '#ff0000', trousers: '#00ff00', skin: '#0000ff', shoes: '#ffff00' };
const STAFF_LOOK = { staff: true, skin: KIND.skin, glove: KIND.skin, cleat: KIND.shoes, dress: KIND };

const _c = new THREE.Vector3(), _hand = new THREE.Vector3(), _pole = new THREE.Vector3();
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

function capGeometry(far = false) {
  // A crown over the top of the head and a bill out in front, in the head's frame.
  const crown = new THREE.SphereGeometry(1, far ? 8 : 14, far ? 4 : 7, 0, Math.PI * 2, 0, Math.PI * 0.56);
  crown.scale(0.092, 0.075, 0.103); crown.translate(0, 0.142, -0.004);
  const bill = far ? new THREE.BoxGeometry(0.15, 0.012, 0.1, 2, 1, 2) : new THREE.BoxGeometry(0.15, 0.012, 0.1, 4, 1, 3), p = bill.attributes.position;
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i); p.setZ(i, z - 2.6 * x * x * (z > 0 ? 1 : 0)); p.setY(i, p.getY(i) - 0.5 * x * x - 0.12 * Math.max(0, z)); }
  bill.translate(0, 0.143, 0.125);
  return [crown, bill];
}

const baked = new Map();

// One person in `pose` (a FIGURE_POSES name), standing at the origin and
// facing +Z, feet on the ground: { shirt, trousers, skin, shoes, cap, dark,
// white, sheet }, each a geometry (position, normal) or null. `dark` and
// `white` are his brows, eyes and mouth; `sheet` the play sheet he reads.
// `proxy` (not enumerable) is his shadow caster (see proxyGeometry). `far`:
// for people no camera comes near, the reduced face without its eyes and
// mouth and a coarser cap, about 2,700 triangles instead of 3,900. Baked
// once per pose and shared.
export function bakeFigure(pose = 'atEase', { far = false } = {}) {
  const key = pose + (far ? ':far' : '');
  if (baked.has(key)) return baked.get(key);
  const materials = { body: new THREE.MeshBasicMaterial(), helmet: new THREE.MeshBasicMaterial() };
  const squad = new Squad(new THREE.Scene(), 1, materials, { lod: false });
  // The reduced body with the full face: a bare head is looked at.
  const low = createGeometries({ low: true }), full = far ? {} : createGeometries();
  const rig = new Rig(squad, { id: 'staff-' + pose, role: 'staff', team: 'offense', number: 0, look: STAFF_LOOK }, 0, far ? low : { ...low, face: full.face, eyes: full.eyes, lids: full.lids, faceDetails: full.faceDetails }, { offset: [0, 0], scale: [1, 1], white: [0.5, 0.5] });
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
    return top > 0.3 ? 'white' : 'dark';
  };
  const neck = rig.world.neck.y;
  for (let i = 0; i < g.index.count; i += 3) {
    const tri = [g.index.getX(i), g.index.getX(i + 1), g.index.getX(i + 2)], kind = kindOf(tri[0]), list = kinds[kind];
    for (const v of tri) { skinVertex(g, squad.bones.data, v, _c); list.push(_c.x, _c.y, _c.z); }
    // A far face is a smooth one: its eyes and mouth would be a pixel.
    if (far && (kind === 'dark' || kind === 'white') && _c.y > neck) list.length -= 9;
  }
  const out = {};
  for (const [kind, positions] of Object.entries(kinds)) {
    if (!positions.length) { out[kind] = null; continue; }
    const piece = new THREE.BufferGeometry();
    piece.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    // Shared corners are welded so each surface shades smoothly.
    out[kind] = weld(piece);
  }
  const head = rig.head.matrixWorld;
  out.cap = merge(capGeometry(far).map(part => part.applyMatrix4(head)));
  // Not one of the pieces to draw: whoever lays out the pieces does not meet it.
  Object.defineProperty(out, 'proxy', { value: proxyGeometry(rig), enumerable: false });
  if (pose === 'clipboard') {
    const sheet = new THREE.BoxGeometry(0.2, 0.012, 0.27);
    _hand.copy(rig.world.palms[0]).addScaledVector(rig.world.palmNormals[0], 0.02);
    sheet.applyMatrix4(new THREE.Matrix4().compose(_hand.add(_pole.set(0.02, 0.03, 0.02)), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.75, 0.25, 0)), new THREE.Vector3(1, 1, 1)));
    out.sheet = sheet;
  } else out.sheet = null;

  for (const x of [...Object.values(low), ...Object.values(full)]) x.dispose();
  for (const m of Object.values(squad.meshes)) m.geometry.dispose();
  squad.bones.texture.dispose(); materials.body.dispose(); materials.helmet.dispose();
  baked.set(key, out);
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

// Indexed copy of a triangle soup with coincident vertices merged, and smooth normals.
function weld(geometry) {
  const p = geometry.attributes.position, index = [], positions = [], seen = new Map();
  for (let i = 0; i < p.count; i++) {
    const key = Math.round(p.getX(i) * 2e4) + ',' + Math.round(p.getY(i) * 2e4) + ',' + Math.round(p.getZ(i) * 2e4);
    let at = seen.get(key);
    if (at === undefined) { at = positions.length / 3; seen.set(key, at); positions.push(p.getX(i), p.getY(i), p.getZ(i)); }
    index.push(at);
  }
  geometry.dispose();
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  out.setIndex(index);
  out.computeVertexNormals();
  return out;
}

function merge(parts) {
  const positions = [], index = [];
  for (const part of parts) {
    const base = positions.length / 3, p = part.attributes.position;
    for (let i = 0; i < p.count; i++) positions.push(p.getX(i), p.getY(i), p.getZ(i));
    for (let i = 0; i < part.index.count; i++) index.push(base + part.index.getX(i));
    part.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  out.setIndex(index);
  out.computeVertexNormals();
  return out;
}
