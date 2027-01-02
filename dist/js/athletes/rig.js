import * as THREE from '../../vendor/three.module.js';
import { loft, mounds, angleBetween, shadeBy, helmetShell, helmetHardware, chinStrap, helmetVisor, glove, digits, HAND_DIGITS, pants, PANTS, cleat, cleatStuds, athleteFace, eyeballs, eyelids, faceDetails, capGeometry, earGeometry, hairGeometry, mergeGeometries, HELMET_UV } from './geometry.js';
import { solveTwoBone } from './ik.js';
import { eulerQuat, SPINE_SPLIT } from './pose.js';
import { hashString, SIDES, smoothstep, clamp, lerp, bump } from './math.js';
import { accessoriesFor, TEAM, SURFACE, REGIONS, GRAIN, GRAIN_TILE } from './uniform.js';
import { BoneTexture, SkinnedGeometryBuilder, jointWeights, chainWeights, skinnedMesh, skinMaterial } from './skin.js';
import { foldUV, bellyUV } from './folds.js';
import { FACES } from './face.js';

// ---------------------------------------------------------------------------
// Skeleton. Sixty-six bones per athlete; every visible part is skinned to
// them, with the vertices around each joint shared between the bones that
// meet there. The first sixteen are the limbs and spine the pose solver
// places; the rest refine them: a neck, collarbones, the shoulder-pad caps
// and the twist-free direction of each upper arm, toes, the halves of the
// twist along the upper arm and the forearm, half-way helpers inside the
// elbows and knees, the towel at the belt, and three joints for each finger
// and thumb.

const FINGERS = i => ['thumb', 'index', 'middle', 'ring', 'pinky'].flatMap(d => [1, 2, 3].map(n => d + n + '_' + i));
export const BONES = [
  'pelvis', 'abdomen', 'chest', 'head',
  'thigh0', 'shin0', 'foot0', 'thigh1', 'shin1', 'foot1',
  'upper0', 'fore0', 'hand0', 'upper1', 'fore1', 'hand1',
  'neck', 'clav0', 'clav1', 'pad0', 'pad1', 'swing0', 'swing1', 'toe0', 'toe1',
  'upMid0', 'elbow0', 'foreMid0', 'foreTwist0', 'upMid1', 'elbow1', 'foreMid1', 'foreTwist1',
  'knee0', 'knee1', 'towel',
  ...FINGERS(0), ...FINGERS(1),
];
const BONE_INDEX = Object.fromEntries(BONES.map((b, i) => [b, i]));
// Bone rows per athlete in the bone texture (with room to spare).
export const BONE_STRIDE = 72;

// ---------------------------------------------------------------------------
// The whole squad's meshes: one skinned body mesh (cloth, skin, rubber) and
// one skinned helmet mesh (clear-coated shells, facemasks, visors), sharing a
// bone texture, plus a reduced pair (level of detail 1) for distant athletes
// on the same bones. Parts flagged `detail` (towels, tape, chin
// straps) are stored after every athlete's base parts; the lowest tier drops
// them and the reduced meshes never have them.
//
// Each athlete's triangles are a contiguous range of his mesh's index, so a
// mesh draws exactly the athletes at its level: one draw range per run of
// neighbouring athletes at the same level (geometry groups), usually a
// handful of draw calls instead of one, and no vertex work for the others.

// The level of an athlete who is not drawn at all (no mesh has it).
export const HIDDEN = 2, LENS = 4;   // LENS: at the camera's very nose, only his shadow is drawn
// The level of an athlete drawn close up: his body from a finer mesh of his
// own (Squad.addHero), his helmet from the squad's full mesh.
export const HERO = 3;

export class Squad {
  constructor(scene, count, materials, { lod = true } = {}) {
    this.scene = scene;
    this.count = count;
    this.materials = materials;
    this.bones = new BoneTexture(count, BONE_STRIDE);
    this.builders = { body: new SkinnedGeometryBuilder(), helmet: new SkinnedGeometryBuilder() };
    if (lod) Object.assign(this.builders, { bodyLow: new SkinnedGeometryBuilder(), helmetLow: new SkinnedGeometryBuilder() });
    this.group = new THREE.Group();
    this.group.name = 'athletes';
    scene.add(this.group);
    this.meshes = {};
    this.detail = true;
    this.levels = new Uint8Array(count);   // per athlete: 0 full, 1 reduced, HIDDEN, HERO
    this.hero = new Map();                 // athlete index -> his close-up body mesh
    this.fading = new Uint8Array(count);   // per athlete: drawn by both levels, cross-fading
    this.warm = 0;
    this.groupsKey = null;
  }

  finish() {
    const t = this.bones.texture;
    const names = { body: 'athletes:bodies', helmet: 'athletes:helmets', bodyLow: 'athletes:bodies-lod1', helmetLow: 'athletes:helmets-lod1' };
    for (const [key, builder] of Object.entries(this.builders)) {
      const material = key.startsWith('body') ? this.materials.body : this.materials.helmet;
      const body = key.startsWith('body');
      const maps = body ? { detailMap: this.materials.detail || null, foldMap: this.materials.folds || null, stainMap: this.materials.stain || null } : {};
      const mesh = skinnedMesh(builder.build(), material, t, names[key], maps.detailMap, maps.foldMap, maps.stainMap);
      // A material array makes the renderer (and the shadow pass) draw the
      // geometry groups, i.e. only the athletes at this mesh's level. With
      // the reduced level, the second material draws a man changing level
      // (dithered; skin.js FADE).
      mesh.userData.level = key.endsWith('Low') ? 1 : 0;
      mesh.material = [mesh.material];
      if (this.builders.bodyLow) mesh.material.push(skinMaterial(material.clone(), t, { ...maps, fade: mesh.userData.level ? 'low' : 'full' }));
      this.meshes[key] = mesh;
      this.group.add(mesh);
    }
    // Shadows are cast from the reduced level, whatever level a man is drawn
    // at: under the shadow map's blur the mitten hands and coarser limbs cast
    // the same shadow, at a fifth of the triangles and skinned vertices per
    // shadow-casting light. A caster per reduced mesh shares its buffers (no
    // new GPU memory) and draws every athlete on the field in the shadow
    // pass; in the main pass it draws nothing (its range is moved past the
    // end of the index while it renders). The reduced lofts lie just inside
    // the full surface, well within the lights' normal bias, so the full and
    // close-up bodies do not shadow themselves with acne.
    this.casters = [];
    if (this.meshes.bodyLow) {
      for (const key of ['bodyLow', 'helmetLow']) {
        const low = this.meshes[key], source = low.geometry, g = new THREE.BufferGeometry();
        for (const name in source.attributes) g.setAttribute(name, source.attributes[name]);
        g.setIndex(source.index);
        g.userData.ranges = source.userData.ranges;
        g.boundingSphere = source.boundingSphere;
        const caster = new THREE.Mesh(g, [low.material[0]]);
        caster.name = low.name.replace('lod1', 'shadow');
        caster.frustumCulled = false; caster.matrixAutoUpdate = false;
        caster.castShadow = true; caster.receiveShadow = true;
        caster.customDepthMaterial = low.customDepthMaterial; caster.customDistanceMaterial = low.customDistanceMaterial;
        caster.onBeforeRender = () => { g.drawRange.start = Infinity; };
        caster.onAfterRender = () => { g.drawRange.start = 0; };
        this.casters.push(caster);
        this.group.add(caster);
      }
      for (const mesh of Object.values(this.meshes)) mesh.castShadow = false;
    }
    this.builders = null;
    this.warmFades();
    this.updateGroups();
  }

  // The cross-fade programs are compiled ahead of their first use: for the
  // next few frames every mesh also carries an empty group with that
  // material (three compiles a group's program before it finds nothing to
  // draw), so no player's first fade stalls a frame. After a change of tier,
  // lighting or environment, which recompiles them.
  warmFades(frames = 3) {
    if (this.meshes.body?.material.length > 1) this.warm = frames;
  }

  // The materials that draw the bodies or the helmets ('body', 'helmet'):
  // the base one and its cross-fade variants.
  variants(kind) {
    return [...new Set([...this.meshes[kind].material, ...(this.meshes[kind + 'Low']?.material || [])])];
  }

  // Shadow casting on or off (a tier without shadow maps skips the casters).
  setShadows(on) {
    for (const caster of this.casters) caster.visible = on;
  }

  setDetail(visible) {
    this.detail = visible;
    this.updateGroups();
  }

  // Fabric shading (the weave detail layers and the cloth sheen) on or off;
  // the lowest graphics tier keeps the plain surface.
  setFabric(on) {
    const body = this.materials.body;
    if (!body || (body.userData.athDetail !== false) === on) return;
    for (const material of this.meshes.body ? this.variants('body') : [body]) {
      material.userData.athDetail = on;
      if ('sheen' in material) material.sheen = on ? 1 : 0;
      material.needsUpdate = true;
    }
    this.warmFades();
  }

  // levels: per athlete 0 (full), 1 (reduced) or HIDDEN (not drawn: a
  // squad member who is not on the field this rep). Without the reduced
  // meshes 1 draws full detail. fade (optional): per athlete the share of
  // him drawn from the reduced level; strictly between 0 and 1 both levels
  // draw him, dithered. It rides in the spare matrix of his bone row (wear.js).
  setLevels(levels, fade = null) {
    let changed = false;
    const low = !!this.meshes.bodyLow;
    for (let i = 0; i < this.count; i++) {
      let level = levels[i] === 1 && !low ? 0 : levels[i];
      if (level === HERO && !this.hero.has(i)) level = 0;
      if (this.levels[i] !== level) { this.levels[i] = level; changed = true; }
      const f = low && fade && level < HIDDEN ? fade[i] : level === 1 ? 1 : 0, fading = f > 0 && f < 1 ? 1 : 0;
      this.bones.data[((i + 1) * BONE_STRIDE - 1) * 16 + 15] = f;
      if (this.fading[i] !== fading) { this.fading[i] = fading; changed = true; }
    }
    if (this.warm > 0) { this.warm--; changed = true; }
    if (changed) this.updateGroups();
  }

  updateGroups() {
    const key = this.levels.join('') + (this.detail ? 'd' : '') + this.fading.join('') + (this.warm > 0 ? 'w' : '');
    if (key === this.groupsKey) return;
    this.groupsKey = key;
    for (const mesh of Object.values(this.meshes)) {
      const g = mesh.geometry, level = mesh.userData.level, ranges = g.userData.ranges;
      g.clearGroups();
      // Runs of neighbouring ranges, one list per material.
      const runs = [[], []];
      const push = ([start, count], m) => {
        if (!count) return;
        const list = runs[m], last = list[list.length - 1];
        if (last && last[0] + last[1] === start) last[1] += count;
        else list.push([start, count]);
      };
      // A close-up athlete's helmet is the full one; a man changing level is
      // drawn by both, with the cross-fade material.
      const fading = i => this.fading[i] && this.levels[i] < HIDDEN;
      const here = i => fading(i) || this.levels[i] === level || (mesh === this.meshes.helmet && this.levels[i] === HERO);
      for (const part of this.detail && level === 0 ? ['base', 'detail'] : ['base']) {
        for (let i = 0; i < this.count; i++) if (ranges[i] && here(i)) push(ranges[i][part], fading(i) ? 1 : 0);
      }
      for (const m of [0, 1]) for (const [start, count] of runs[m]) g.addGroup(start, count, m);
      if (this.warm > 0 && mesh.material.length > 1) g.addGroup(0, 0, 1);
    }
    // The shadow casters: everybody on the field, at the reduced level.
    for (const caster of this.casters) {
      const g = caster.geometry, ranges = g.userData.ranges;
      g.clearGroups();
      let run = null;
      for (let i = 0; i < this.count; i++) {
        if (!ranges[i] || this.levels[i] === HIDDEN || !ranges[i].base[1]) continue;
        const [start, count] = ranges[i].base;
        if (run && run.start + run.count === start) run.count += count;
        else { g.addGroup(start, count, 0); run = g.groups[g.groups.length - 1]; }
      }
    }
    for (const [i, mesh] of this.hero) mesh.visible = this.levels[i] === HERO;
  }

  // An athlete's close-up body (Rig.buildHero), drawn in place of his share
  // of the merged body mesh while his level is HERO. It skins from the same
  // bones with the same materials.
  addHero(index, geometry) {
    const body = this.meshes.body, mesh = new THREE.Mesh(geometry, body.material[0]);
    mesh.name = 'athletes:hero';
    // His shadow comes from the reduced caster like everybody's.
    mesh.frustumCulled = false; mesh.castShadow = !this.casters.length; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false;
    mesh.customDepthMaterial = body.customDepthMaterial; mesh.customDistanceMaterial = body.customDistanceMaterial;
    mesh.visible = false;
    this.group.add(mesh);
    this.hero.set(index, mesh);
  }

  removeHero(index) {
    const mesh = this.hero.get(index);
    if (!mesh) return;
    if (this.levels[index] === HERO) { this.levels[index] = 0; this.updateGroups(); }
    mesh.removeFromParent(); mesh.geometry.dispose();
    this.hero.delete(index);
  }

  commit() {
    this.bones.commit();
  }
}

// ---------------------------------------------------------------------------
// Body types. Proportions follow a 6 ft 2 in athlete (H = 2.06 yd): head and
// helmet about 0.135 H, shoulder-to-hip 0.31 H, hip-to-ground 0.50 H,
// shoulder-to-wrist 0.36 H. Heights (to the top of the helmet) are the
// league's averages by position: a tackle stands a head over a corner.
// Linemen have a broader torso, more upper-leg mass and a belly that stands
// out past the chest plate; no two men of a position are quite the same build.

export const BODY_TYPES = {
  ol: { height: 2.175, torso: 1.29, limb: 1.24, belly: 1.2 },
  dl: { height: 2.135, torso: 1.25, limb: 1.2, belly: 1.12 },
  te: { height: 2.16, torso: 1.1, limb: 1.07, belly: 1.03 },
  lb: { height: 2.09, torso: 1.1, limb: 1.08, belly: 1.03 },
  rb: { height: 1.995, torso: 1.07, limb: 1.13, belly: 1.0 },
  qb: { height: 2.115, torso: 1.0, limb: 1.0, belly: 1.0 },
  wr: { height: 2.05, torso: 0.96, limb: 0.95, belly: 0.95 },
  cb: { height: 2.005, torso: 0.95, limb: 0.95, belly: 0.94 },
  s: { height: 2.035, torso: 0.98, limb: 0.97, belly: 0.96 },
};

function dimensionsFor(spec) {
  // (A spec may bring its own build: the sideline staff do.)
  const base = spec.build || BODY_TYPES[spec.frame] || BODY_TYPES[spec.role] || BODY_TYPES.wr;
  const vary = (salt, spread) => 1 + (hashString(spec.id + salt) - 0.5) * 2 * spread;
  const type = { ...base, torso: base.torso * vary('torso', 0.03), limb: base.limb * vary('limb', 0.03) };
  const k = (type.height + (hashString(spec.id) - 0.5) * 0.06) / 2.06;
  return {
    ...type, k,
    hipY: 1.03 * k,            // hip joint height standing straight
    hipX: 0.112 * (1 + (type.torso - 1) * 0.7),
    thigh: 0.47 * k, shin: 0.47 * k, ankle: 0.09 * k,
    waist: 0.13 * k,           // pelvis -> abdomen joint
    mid: 0.25 * k,             // abdomen -> chest joint
    shoulder: [0.225 * type.torso ** 0.85, 0.255 * k, -0.012],
    neck: 0.39 * k,            // chest -> head joint
    upperArm: 0.37 * k, forearm: 0.34 * k,
  };
}

// ---------------------------------------------------------------------------
// Shared part geometry, built once (see geometry.js for the shapes). Each
// rig bakes scaled copies of these into the squad meshes.

// Baked occlusion for the cloth: armpits and the sides under the arms, the
// jersey tucked into the belt, the seat and crotch of the pants, skin under
// the sleeves and socks under the pant cuffs, the inside of the upper arm
// against the body and the neck inside the helmet. It dims the light from
// all round, not the cloth's colour (skin.js), so it is baked a quarter
// stronger than an albedo darkening would be.
const side = t => Math.abs(Math.cos(t)) ** 6;
const AO = {
  // Under the arms, under the edge of the shoulder pads (front and back), and
  // down by the belt.
  chest: (v, t) => (1 - 0.42 * side(t) * smoothstep(0.15, 0.5, v) * (1 - smoothstep(0.58, 0.8, v)))
    * (1 - 0.36 * bumpAt(v, 0.335, 0.045) * Math.abs(Math.sin(t)))
    * (1 - 0.36 * smoothstep(0.93, 1, v)),
  abdomen: (v, t) => (0.58 + 0.42 * smoothstep(0.08, 0.5, v)) * (1 - 0.14 * side(t)),
  // v = 0 at the shoulder, under the sleeve; the inside (+X) faces the body.
  upperArm: (v, t) => (1 - 0.45 * (1 - smoothstep(0.3, 0.62, v))) * (1 - 0.28 * smoothstep(0.2, 1, Math.cos(t)) * (1 - smoothstep(0.55, 0.95, v))),
  sleeve: (v, t) => (1 - 0.38 * smoothstep(0.3, 1, Math.cos(t)) * smoothstep(0.15, 0.6, v)) * (1 - 0.22 * bumpAt(v, 0.63, 0.05)),
  // Dark under the collar and again up inside the helmet.
  neck: v => (0.4 + 0.5 * v) * (1 - 0.4 * smoothstep(0.7, 1, v)),
  sock: v => 1 - 0.5 * (1 - smoothstep(0.1, 0.22, v)),
  // As light at the elbow as the arm above it, or the joint shows as a line.
  forearm: () => 1,
  // Down inside the neck of the pads it is dark.
  collar: v => 1 - 0.8 * smoothstep(0.55, 0.95, v),
};
// Skin is not one colour: ruddier and darker over the point of the elbow (at
// height `elbow` on the piece, on its back side, +Z), paler along the inside.
function flushed(g, elbow) {
  const p = g.attributes.position, c = g.attributes.color;
  for (let i = 0; i < p.count; i++) {
    const back = smoothstep(-0.02, 0.05, p.getZ(i)), red = back * bumpAt(p.getY(i), elbow, 0.045), pale = 1 - back;
    c.setXYZ(i, c.getX(i) * (1 - 0.1 * red + 0.05 * pale), c.getY(i) * (1 - 0.2 * red + 0.06 * pale), c.getZ(i) * (1 - 0.2 * red + 0.06 * pale));
  }
  return g;
}
// The neck of the jersey dips to a V in front, and a little behind: what lies
// near the rim is let down the slope of the yoke.
function neckline(y, t, p) {
  const front = angleBetween(t, FRONT), dip = 0.052 * Math.max(0, 1 - Math.sqrt(front * front + 0.01) / 1.05) + 0.008 * Math.max(0, -Math.sin(t)), s = smoothstep(0.3, 0.37, y);
  p[1] -= dip * s; p[2] += Math.sign(p[2]) * 0.62 * dip * s;
}
// A soft 0..1 bump of half-width w centred on c.
function bumpAt(x, c, w) { const d = (x - c) / w; return Math.exp(-d * d); }

const FRONT = Math.PI / 2, BACK = -Math.PI / 2, OUT = 0, IN = Math.PI;

// `low`: the distant-athlete set (level of detail 1): about half the
// segments around and no in-between rings on the lofted parts, a coarser
// helmet shell, a simpler facemask and mitten hands. Detail-only parts are
// never drawn at that distance, so their low versions are not used.
// `hero`: the close-up set, for an athlete right in front of the camera: half
// as many segments again around every loft and one more ring between its
// keys, finer hands, feet and face. It is the body only: his helmet is drawn
// from the full set.
//
// Limbs are authored for the left side, running down from the joint: the
// outside of a leg is +X and its front +Z; the inside of an arm is +X and its
// back +Z (the bind pose turns the arms half a turn, see Rig). The right-hand
// copies are mirrored when they are baked.
export function createGeometries({ low = false, hero = false } = {}) {
  // Segments round a loft at full detail; the reduced set halves `coarse`.
  const L = (radial, subdiv, coarse = radial) => (low ? { radial: Math.max(6, Math.round(coarse / 2)), subdiv: 1 } : hero ? { radial: 2 * Math.round(radial * 0.75), subdiv: subdiv + 1 } : { radial, subdiv });
  return {
    // The pants, one piece per side from the waistband to the cuff below
    // the knee (see geometry.js).
    pants: pants({ low, hero }),
    // The jersey is tucked in: its hem stays well inside the pants, whose top
    // edge and belt sit clearly outside it, so the two never intersect.
    belt: loft([{ y: 0.122, w: 0.197, d: 0.134 }, { y: 0.158, w: 0.192, d: 0.132 }], { ...L(28, 1, 20), capTop: false, capBottom: false }),
    // The jersey below the pads: pulled into the belt, blousing a little over
    // it, with soft folds where it bunches at the waist. It ends inside the
    // chest piece, so the numbers' lower edge is the chest's own.
    abdomen: loft([
      { y: -0.04, w: 0.156, d: 0.104 }, { y: 0.024, w: 0.174, d: 0.12 }, { y: 0.05, w: 0.2, d: 0.142 }, { y: 0.09, w: 0.21, d: 0.151 },
      { y: 0.165, w: 0.2005, d: 0.1425 }, { y: 0.27, w: 0.172, d: 0.114 },
    ], {
      // (As many sides as the chest: where the two cross they cross evenly.)
      ...L(30, 2, 24), capTop: false, capBottom: false, ao: AO.abdomen,
      sculpt: (y, t) => (0.0045 * Math.sin(t * 5 + y * 30 + 1.3) + 0.003 * Math.sin(t * 3 - y * 55)) * smoothstep(0.0, 0.05, y) * (1 - smoothstep(0.09, 0.2, y)),
    }),
    // The jersey over the shoulder pads: a wide, squared yoke whose edge shows
    // through the cloth front and back, split down the sternum and the spine.
    // Its hem goes in under the piece below: overhanging it, the edge would show
    // as a line ruled round the body.
    chest: loft([
      { y: -0.06, w: 0.18, d: 0.123, n: 2.02 }, { y: -0.036, w: 0.1975, d: 0.139, n: 2.04 }, { y: 0.045, w: 0.223, d: 0.157, n: 2.18 },
      { y: 0.11, w: 0.239, d: 0.163, n: 2.35 }, { y: 0.17, w: 0.256, d: 0.168, n: 2.55 },
      { y: 0.23, w: 0.274, d: 0.163, n: 2.7 }, { y: 0.28, w: 0.281, d: 0.153, n: 2.7 },
      { y: 0.312, w: 0.268, d: 0.141, n: 2.6 }, { y: 0.334, w: 0.232, d: 0.127, n: 2.4 },
      { y: 0.35, w: 0.18, d: 0.113, n: 2.2 }, { y: 0.361, w: 0.137, d: 0.101 }, { y: 0.37, w: 0.112, d: 0.092 },
    ], {
      ...L(30, 2, 24), capBottom: false, capTop: false, shape: neckline, flipU: true, ao: AO.chest,
      sculpt: (y, t) => {
        const face = Math.abs(Math.sin(t)), plate = smoothstep(0.085, 0.12, y) * (1 - smoothstep(0.2, 0.3, y));
        // The back plate shows less than the chest plate: it would stand off
        // the spine as a ledge when he bends over.
        return (Math.sin(t) > 0 ? 0.019 : 0.011) * plate * face ** 1.5
          - 0.007 * plate * (bumpAt(angleBetween(t, FRONT), 0, 0.14) + bumpAt(angleBetween(t, BACK), 0, 0.14)) * smoothstep(0.1, 0.16, y)
          + 0.004 * Math.sin(t * 4 + y * 26) * (1 - smoothstep(0.02, 0.1, y));
      },
    }),
    // The collar band round the open neck, turned in over the edge and closed
    // down onto the neck inside it, and on in under his skin: however he
    // turns his head, nobody looks down into the jersey.
    collar: loft([{ y: 0.35, w: 0.148, d: 0.1 }, { y: 0.3645, w: 0.129, d: 0.101 }, { y: 0.374, w: 0.111, d: 0.092 }, { y: 0.379, w: 0.102, d: 0.085 }, { y: 0.376, w: 0.097, d: 0.08 }, { y: 0.35, w: 0.093, d: 0.077 }, { y: 0.336, w: 0.05, d: 0.042 }], { ...L(24, 1, 16), capTop: false, capBottom: false, turned: true, ao: AO.collar, shape: neckline }),
    // Neck and the slope of the trapezius under the collar.
    neck: loft([
      { y: 0.235, w: 0.13, d: 0.122 }, { y: 0.3, w: 0.114, d: 0.1 }, { y: 0.35, w: 0.09, d: 0.077, z: -0.004 }, { y: 0.39, w: 0.077, d: 0.072, z: -0.004 }, { y: 0.47, w: 0.067, d: 0.067 },
    ], { ...L(14, 1, 10), capBottom: false, ao: AO.neck }),
    // The lower leg of a pair of long trousers (staff, officials): straight
    // down from over the knee, breaking on the shoe.
    trouser: loft([
      { y: 0.03, w: 0.054, d: 0.056 }, { y: 0.0, w: 0.066, d: 0.07 }, { y: -0.05, w: 0.0685, d: 0.0745 }, { y: -0.12, w: 0.0675, d: 0.0735, z: -0.003 },
      { y: -0.24, w: 0.065, d: 0.0715, z: -0.005 }, { y: -0.34, w: 0.064, d: 0.07, z: -0.003 }, { y: -0.375, w: 0.0665, d: 0.0725, z: -0.001 }, { y: -0.405, w: 0.0635, d: 0.0705, z: 0.001 }, { y: -0.44, w: 0.067, d: 0.0745, z: 0.002 }, { y: -0.46, w: 0.0645, d: 0.073, z: 0.004 }, { y: -0.478, w: 0.0665, d: 0.076, z: 0.006 },
    ], {
      ...L(16, 1, 12), capTop: false, capBottom: false, ao: AO.sock,
      // Folds round the ankle and behind the knee, a crease down the front and the back.
      sculpt: (y, t) => 0.0035 * Math.sin(-y * 60 + 2 * Math.sin(t + 0.6)) * bumpAt(y, -0.415, 0.05) + 0.003 * Math.sin(-y * 70 + t) * bumpAt(y, -0.06, 0.05) + 0.0028 * Math.cos(2 * (t - FRONT)) ** 8 * smoothstep(-0.06, -0.16, y),
    }),
    // The lower leg in its sock: calf high at the back, shin to the front, a
    // slim ankle.
    sock: loft([
      { y: -0.05, w: 0.05, d: 0.052 }, { y: -0.1, w: 0.054, d: 0.058, z: -0.004 }, { y: -0.17, w: 0.06, d: 0.068, z: -0.012 },
      { y: -0.25, w: 0.054, d: 0.06, z: -0.01 }, { y: -0.33, w: 0.043, d: 0.047, z: -0.004 }, { y: -0.4, w: 0.036, d: 0.04 },
      { y: -0.45, w: 0.034, d: 0.04 }, { y: -0.5, w: 0.034, d: 0.041 },
    ], {
      ...L(18, 2, 14), capTop: false, capBottom: false, ao: AO.sock,
      sculpt: mounds([
        // The calf's two heads, clear of the pant cuff above them.
        { y: -0.2, t: BACK - 0.45, sy: 0.055, st: 0.55, a: 0.013 }, { y: -0.215, t: BACK + 0.5, sy: 0.05, st: 0.5, a: 0.009 },
        { y: -0.3, t: FRONT, sy: 0.12, st: 0.3, a: 0.003 },
      ]),
    }),
    // Upper arm: biceps to the front (-Z), triceps behind.
    upperArm: flushed(loft([
      { y: 0.05, w: 0.064, d: 0.066 }, { y: -0.02, w: 0.077, d: 0.082 }, { y: -0.12, w: 0.075, d: 0.085, z: -0.003 },
      { y: -0.21, w: 0.069, d: 0.079, z: -0.004 }, { y: -0.3, w: 0.055, d: 0.0585, z: -0.002 }, { y: -0.36, w: 0.051, d: 0.0505 }, { y: -0.4, w: 0.045, d: 0.045 },
    ], {
      ...L(18, 2, 14), capTop: false, capBottom: false, ao: AO.upperArm,
      sculpt: mounds([
        { y: -0.205, t: BACK, sy: 0.055, st: 0.55, a: 0.0125 },    // -Z is the front of the arm: the biceps
        { y: -0.17, t: FRONT - 0.45, sy: 0.075, st: 0.42, a: 0.0095 }, { y: -0.18, t: FRONT + 0.5, sy: 0.06, st: 0.36, a: 0.007 }, // the two heads of the triceps
        { y: -0.2, t: OUT, sy: 0.08, st: 0.24, a: -0.0045 }, { y: -0.2, t: IN, sy: 0.08, st: 0.24, a: -0.0045 }, // the grooves between
        // The point of the elbow, the flat tendon that runs down to it, and the hollows on both sides.
        { y: -0.368, t: FRONT, sy: 0.026, st: 0.3, a: 0.012 }, { y: -0.3, t: FRONT, sy: 0.045, st: 0.3, a: 0.003 },
        { y: -0.345, t: FRONT - 0.72, sy: 0.034, st: 0.26, a: -0.0055 }, { y: -0.345, t: FRONT + 0.72, sy: 0.034, st: 0.26, a: -0.0055 },
        // The bone's inner knob, and the forearm muscle that starts above the elbow on the outside.
        { y: -0.365, t: OUT + 0.1, sy: 0.02, st: 0.3, a: 0.004 }, { y: -0.35, t: IN + 0.45, sy: 0.055, st: 0.4, a: 0.007 },
      ]),
    }), -0.37),
    // The shoulder-pad cap under the jersey, and the tight sleeve that ends
    // on the biceps. The cap sits out over the deltoid, away from the neck.
    sleeve: loft([
      { y: 0.067, w: 0.06, d: 0.072, x: 0.004, z: -0.004, n: 2.4 }, { y: 0.057, w: 0.088, d: 0.102, x: 0.0, z: -0.006, n: 2.6 },
      { y: 0.03, w: 0.103, d: 0.119, x: -0.004, z: -0.008, n: 2.8 }, { y: -0.025, w: 0.107, d: 0.122, x: -0.006, z: -0.008, n: 2.8 },
      { y: -0.075, w: 0.102, d: 0.114, x: -0.005, z: -0.006, n: 2.6 }, { y: -0.107, w: 0.093, d: 0.102, x: -0.002, z: -0.003, n: 2.3 },
      { y: -0.15, w: 0.091, d: 0.1, z: -0.002 }, { y: -0.196, w: 0.091, d: 0.1, z: -0.003 }, { y: -0.203, w: 0.078, d: 0.086, z: -0.003 },
    ], { ...L(22, 2, 18), capBottom: false, ao: AO.sleeve }),
    // Forearm: full below the elbow, tapering to a narrow wrist.
    forearm: flushed(loft([
      { y: 0.035, w: 0.047, d: 0.047 }, { y: -0.012, w: 0.0525, d: 0.051, z: -0.001 },
      { y: -0.075, w: 0.063, d: 0.062, z: -0.006 }, { y: -0.13, w: 0.058, d: 0.055, z: -0.005 },
      { y: -0.2, w: 0.046, d: 0.042 }, { y: -0.27, w: 0.035, d: 0.032, z: 0.002 },
      { y: -0.33, w: 0.03, d: 0.027, z: 0.002 }, { y: -0.36, w: 0.03, d: 0.026 },
    ], {
      ...L(18, 2, 14), capTop: false, capBottom: false, ao: AO.forearm,
      sculpt: mounds([
        { y: -0.075, t: OUT + 2.6, sy: 0.065, st: 0.5, a: 0.0085 }, { y: -0.095, t: BACK, sy: 0.07, st: 0.42, a: 0.0055 },   // the outer mass, the flexors
        { y: -0.1, t: FRONT - 0.3, sy: 0.08, st: 0.35, a: 0.0045 }, { y: -0.12, t: OUT + 2.1, sy: 0.09, st: 0.2, a: -0.0035 },
        { y: -0.12, t: BACK - 0.75, sy: 0.09, st: 0.2, a: -0.0035 },
        { y: -0.045, t: IN + 0.55, sy: 0.06, st: 0.4, a: 0.008 },      // the muscle that crosses the elbow
        { y: 0.002, t: FRONT, sy: 0.028, st: 0.3, a: 0.012 }, { y: -0.14, t: FRONT + 0.1, sy: 0.12, st: 0.16, a: 0.0035 },   // the point of the elbow, and the edge of the bone below it
        { y: -0.02, t: FRONT - 0.72, sy: 0.034, st: 0.26, a: -0.005 }, { y: -0.03, t: FRONT + 0.6, sy: 0.034, st: 0.2, a: -0.005 },
      ]),
    }), 0),
    // A sweatband around the biceps, below the sleeve.
    band: loft([{ y: -0.232, w: 0.074, d: 0.087, z: -0.004 }, { y: -0.247, w: 0.0735, d: 0.086, z: -0.004 }, { y: -0.262, w: 0.07, d: 0.081, z: -0.003 }], { ...L(18, 1, 14), capTop: false, capBottom: false }),
    tape: loft([{ y: -0.25, w: 0.0428, d: 0.0392 }, { y: -0.28, w: 0.0395, d: 0.036 }, { y: -0.34, w: 0.0345, d: 0.031 }], { ...L(18, 1, 14), capTop: false, capBottom: false }),
    glove: glove({ low, hero }),
    // Thumb and fingers (digit0..digit4); the reduced hand is a mitten.
    ...(low ? {} : Object.fromEntries(digits({ hero }).map((g, n) => ['digit' + n, g]))),
    cleat: cleat({ low, hero }),
    studs: cleatStuds(),
    ...(hero ? {} : { helmet: helmetShell({ low }), hardware: helmetHardware({ low }), hardwareCage: helmetHardware({ low, cage: true }), strap: chinStrap(), visor: helmetVisor({ low }) }),
    face: athleteFace({ low, hero }),
    eyes: eyeballs(), lids: eyelids(),
    faceDetails: faceDetails(),
    // A bare head's (the officials').
    cap: mergeGeometries(capGeometry(low)), ears: mergeGeometries(earGeometry(low)), hair: hairGeometry(low),
    // A hand towel tucked into the belt: gathered where it goes in, opening
    // out below into three or four soft folds, one corner lower than the
    // other, hanging over the front of the thigh.
    towel: (() => {
      const g = new THREE.BoxGeometry(1, 1, 1, low ? 4 : 7, low ? 3 : 4, 1), p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const u = p.getX(i) * 2, v = 0.5 - p.getY(i), back = p.getZ(i) < 0 ? -1 : 1;      // u -1..1 across, v 0 at the belt to 1 at the hem
        const open = smoothstep(0, 0.45, v), wide = 0.024 + 0.022 * open + 0.01 * v;
        const fold = (0.0075 * Math.sin(u * 5.2 + 0.7 + 0.5 * v) + 0.004 * Math.sin(u * 10.5 + 2.1 - v)) * (0.65 + 0.5 * v);
        const y = -v * (0.262 + 0.024 * u + 0.008 * Math.sin(u * 5.2 + 0.7));
        p.setXYZ(i, u * wide + 0.004 * Math.sin(v * 5), y, back * 0.0028 + fold + 0.014 * bumpAt(v, 0.16, 0.12) + 0.016 * v - 0.005 * u * u);
      }
      g.computeVertexNormals();
      return g;
    })(),
  };
}

// ---------------------------------------------------------------------------
// One athlete: joint hierarchy, the parts baked into the squad meshes, and
// the pose solver.

export const HELMET_CENTRE = 0.115;
// The neck joint sits at the seventh vertebra, this far up from the chest
// joint to the base of the skull; it takes this share of a turn of the head.
const NECK_BASE = 0.78, NECK_SPLIT = 0.45, NECK_LIMIT = 1.15;
// The joints of the rig being built whose bone stands above them.
const SPINE = new Set();
const UP = [0, 1, 0], DOWN = [0, -1, 0], FORWARD = [0, 0, 1];
// How far each finger fans out for a full spread (radians about the palm
// normal; the thumb side is positive).
const FAN = [0.5, 0.26, 0.07, -0.1, -0.28];

const _q = new THREE.Quaternion(), _qi = new THREE.Quaternion(), _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion(), _qc = new THREE.Quaternion();
const _t = new THREE.Vector3(), _pole = new THREE.Vector3(), _origin = new THREE.Vector3(), _u = new THREE.Vector3();
const _vx = new THREE.Vector3(), _vy = new THREE.Vector3(), _vz = new THREE.Vector3();
const _e = new THREE.Euler(), X_AXIS = new THREE.Vector3(1, 0, 0), Y_AXIS = new THREE.Vector3(0, 1, 0), Z_AXIS = new THREE.Vector3(0, 0, 1);
const HANG = new THREE.Vector3(0, -1, 0), IDENTITY = new THREE.Quaternion();
const HALF_TURN = new THREE.Quaternion().setFromAxisAngle(Y_AXIS, Math.PI);
const _m = new THREE.Matrix4(), _local = new THREE.Matrix4(), _c = new THREE.Color();
const _ik = { stretch: 0, short: 0 };

// The turn of a quaternion about the Y axis (its twist), in -PI..PI.
function twistY(q) {
  return 2 * Math.atan2(q.w < 0 ? -q.y : q.y, Math.abs(q.w));
}

// Limits a hand's rotation on the forearm to what a wrist and forearm do:
// the turn about the forearm's length (pronation) and the bend away from it.
function limitWrist(q) {
  const twist = clamp(twistY(q), -1.6, 1.6);
  _qc.setFromAxisAngle(Y_AXIS, twistY(q)).invert().premultiply(q);       // the bend, twist removed
  const bend = 2 * Math.acos(Math.min(1, Math.abs(_qc.w)));
  if (bend > 1.15) _qc.slerp(IDENTITY, 1 - 1.15 / bend);
  return q.copy(_qc).multiply(_qb.setFromAxisAngle(Y_AXIS, twist));
}

export class Rig {
  // lowGeometry: createGeometries({ low: true }), baked into the squad's
  // reduced meshes when it has them. geometry: null bakes only those (the
  // substitutes on the sideline, figures.js).
  constructor(squad, spec, index, geometry, atlas, lowGeometry = null) {
    this.id = spec.id;
    this.spec = spec;
    this.squad = squad;
    this.index = index;
    this.level = '';   // '' while baking the full meshes, 'Low' for the reduced ones
    this.boneBase = index * BONE_STRIDE;
    const d = this.dims = dimensionsFor(spec);
    // (A spec may bring its own look: the sideline staff, in figures.js, are
    // dressed in plain colours and wear no helmet.)
    const look = this.look = spec.look || accessoriesFor(spec, index);
    this.headSize = 1.04 * (1 + (d.torso - 1) * 0.2);
    this.gloveScale = [1.13 * d.limb ** 0.5, 1.13 * d.k, 1.13 * d.limb ** 0.5];

    const bone = this.bone = {};
    const joint = (name, parent, x = 0, y = 0, z = 0) => {
      const o = new THREE.Object3D();
      o.position.set(x, y, z);
      if (parent) parent.add(o);
      if (name) bone[name] = o;
      return o;
    };
    this.root = joint(null, null);
    this.tilt = joint(null, this.root);
    this.pelvis = joint('pelvis', this.tilt, 0, d.hipY, 0);
    this.abdomen = joint('abdomen', this.pelvis, 0, d.waist, 0);
    this.chest = joint('chest', this.abdomen, 0, d.mid, 0);
    this.neck = joint('neck', this.chest, 0, NECK_BASE * d.neck, 0);
    this.head = joint('head', this.neck, 0, (1 - NECK_BASE) * d.neck, 0.012);
    // Where the hand towel is tucked in.
    this.towel = joint('towel', this.pelvis, -0.1 * d.torso, 0.122 * d.k, 0.0605 * (1 + d.torso) * d.belly ** 0.3);
    this.thighs = []; this.shins = []; this.feet = []; this.kneeBones = []; this.toes = [];
    this.clavs = []; this.pads = []; this.swings = []; this.uppers = []; this.upMids = []; this.elbowBones = [];
    this.forearms = []; this.foreMids = []; this.foreTwists = []; this.hands = []; this.digits = [];
    const [sx, sy, sz] = d.shoulder, gs = this.gloveScale;
    SIDES.forEach((s, i) => {
      const thigh = joint('thigh' + i, this.pelvis, s * d.hipX, 0, 0);
      const shin = joint('shin' + i, thigh, 0, -d.thigh, 0);
      const foot = joint('foot' + i, shin, 0, -d.shin, 0);
      this.thighs.push(thigh); this.shins.push(shin); this.feet.push(foot);
      // The knee's helper turns half as far as the shin; the toes hinge at
      // the ball of the foot.
      this.kneeBones.push(joint('knee' + i, thigh, 0, -d.thigh, 0));
      this.toes.push(joint('toe' + i, foot, 0, -0.69 * d.ankle, 1.65 * d.ankle));

      // The collarbone pivots at the breastbone and carries the shoulder
      // joint; the arm itself stays a child of the chest (hand targets and
      // elbow poles are chest-frame), its shoulder moved to where the
      // collarbone puts it. `pad` is the shoulder-pad cap and `swing` the
      // arm's direction without its twist: the cloth over the shoulder rides
      // those two instead of spinning with the upper arm.
      this.clavs.push(joint('clav' + i, this.chest, s * 0.15 * sx, 1.05 * sy, 0.03));
      const upper = joint('upper' + i, this.chest, s * sx, sy, sz);
      this.pads.push(joint('pad' + i, this.chest, s * sx, sy, sz));
      this.swings.push(joint('swing' + i, this.chest, s * sx, sy, sz));
      this.upMids.push(joint('upMid' + i, upper));
      this.elbowBones.push(joint('elbow' + i, upper, 0, -d.upperArm, 0));
      const fore = joint('fore' + i, upper, 0, -d.upperArm, 0);
      this.foreMids.push(joint('foreMid' + i, fore));
      this.foreTwists.push(joint('foreTwist' + i, fore));
      const hand = joint('hand' + i, fore, 0, -d.forearm, 0);
      this.uppers.push(upper); this.forearms.push(fore); this.hands.push(hand);
      // Three joints per digit, hanging along the digit's own -Y.
      this.digits.push(HAND_DIGITS.map(({ name, base, lean, length, joints: [j1, j2] }) => {
        const L = length * gs[1], rest = new THREE.Quaternion();
        if (lean) rest.setFromAxisAngle(Z_AXIS, s * lean[1]).multiply(_q.setFromAxisAngle(X_AXIS, lean[0]));
        const a = joint(name + '1_' + i, hand, s * base[0] * gs[0], base[1] * gs[1], base[2] * gs[2]);
        a.quaternion.copy(rest);
        const b = joint(name + '2_' + i, a, 0, -j1 * L, 0), c = joint(name + '3_' + i, b, 0, -(j2 - j1) * L, 0);
        return { rest, joints: [a, b, c], length: L };
      }));
    });
    SPINE.clear(); SPINE.add(this.abdomen).add(this.chest).add(this.neck).add(this.head);
    this.joints = BONES.map(name => bone[name]);

    // Rest pose = bind pose: standing straight, arms hanging, hands flat, at
    // the origin. The arm solver points each upper arm's local +Z at the
    // elbow, which hangs behind him, so the bind arms are turned the same way
    // (half a turn about their length); otherwise the shoulder blend would
    // average two orientations 180 degrees apart and pinch the sleeves. Rigid
    // parts look the same whatever the bind pose.
    for (const list of [this.uppers, this.pads, this.swings]) for (const o of list) o.quaternion.copy(HALF_TURN);
    this.root.updateMatrixWorld(true);
    this.bindInverse = this.joints.map(j => j.matrixWorld.clone().invert());
    // The shader finds the knee region of his uniform by this (wear.js).
    this.kneeHeight = this.joints[BONE_INDEX.knee0].matrixWorld.elements[13];
    // Every node as it stands now, so a part can be baked later (buildHero).
    this.nodes = [];
    this.root.traverse(o => this.nodes.push(o));
    this.bindLocal = this.nodes.map(o => [o.position.clone(), o.quaternion.clone()]);
    this.atlas = atlas;
    // Finger bones come last. From far off they are not worth posing: the
    // digits then stay flat on the hand (setFingers).
    this.fingerBase = [BONE_INDEX.thumb1_0, BONE_INDEX.thumb1_1];
    this.fingersOn = true;
    if (geometry) this.buildParts(geometry, atlas, look);
    if (lowGeometry && squad.builders.bodyLow) {
      this.level = 'Low';
      this.buildParts(lowGeometry, atlas, look);
      this.level = '';
    }

    // Resolved points in world space, refreshed after every apply(). palms
    // are the middle of each palm, palmNormals the way it faces, fingerDirs
    // the way straight fingers run; headTop is the crown of the helmet;
    // reachShort is how far each hand and foot stayed from a target the limb
    // could not reach.
    const pair = () => [new THREE.Vector3(), new THREE.Vector3()];
    this.world = {
      pelvis: new THREE.Vector3(), chest: new THREE.Vector3(), neck: new THREE.Vector3(), head: new THREE.Vector3(), headTop: new THREE.Vector3(),
      hands: pair(), elbows: pair(), shoulders: pair(), palms: pair(), palmNormals: pair(), fingerDirs: pair(),
      feet: pair(), knees: pair(), toes: pair(),
      reachShort: { hands: [0, 0], feet: [0, 0] },
    };
    this.chestQuat = new THREE.Quaternion();
  }

  // Whether the fingers are posed. Off, the thirty finger joints are left out
  // of the joint tree and their bones follow the hand, flat as modelled; an
  // athlete too far away for fingers to show is posed that way.
  setFingers(on) {
    if (on === this.fingersOn) return;
    this.fingersOn = on;
    for (let i = 0; i < 2; i++) for (const { joints } of this.digits[i]) { if (on) this.hands[i].add(joints[0]); else this.hands[i].remove(joints[0]); }
  }

  // Bakes this athlete's close-up body from the hero set of geometries
  // (createGeometries({ hero: true })) and returns it. Parts are baked in the
  // bind pose, so the joints are stood back in it for the baking and then
  // returned to the pose they were in.
  buildHero(geometry) {
    const fingers = this.fingersOn, posed = this.nodes.map(o => [o.position.clone(), o.quaternion.clone()]);
    this.setFingers(true);
    this.nodes.forEach((o, i) => { o.position.copy(this.bindLocal[i][0]); o.quaternion.copy(this.bindLocal[i][1]); });
    this.root.updateMatrixWorld(true);
    SPINE.clear(); SPINE.add(this.abdomen).add(this.chest).add(this.neck).add(this.head);
    const builder = this.heroBuilder = new SkinnedGeometryBuilder();
    this.level = 'Hero';
    this.buildParts(geometry, this.atlas, this.look);
    this.level = ''; this.heroBuilder = null;
    this.nodes.forEach((o, i) => { o.position.copy(posed[i][0]); o.quaternion.copy(posed[i][1]); });
    this.setFingers(fingers);
    this.root.updateMatrixWorld(true);
    return builder.build();
  }

  // Bakes one part into a squad mesh. `bone` is the bone it rides on.
  // `blend` lists the joints it bends across: [otherBone, radius, crease] or
  // { bone, radius, crease, helper, pivot, ownIsChild, dir } (see
  // jointWeights; pivot, ownIsChild and dir default from the hierarchy).
  // `chain` = { from, to, bones: [[bone, t], ...] } spreads the part's own
  // share along the line between two joints (twist that builds up down an
  // arm). `weights(p, field, i)` overrides: field(p) is what blend and chain
  // give. `warp(v)` reshapes the part's own vertices before they are placed.
  part(target, bone, geometry, { pos = [0, 0, 0], rot = [0, 0, 0], scale = [1, 1, 1], color = '#ffffff', surface = SURFACE.cloth, grain = undefined, uv = null, blend = [], chain = null, weights = null, warp = null, detail = false } = {}) {
    // Small details are not drawn on distant athletes; the close-up mesh is the body only.
    if (detail && this.level === 'Low') return;
    if (this.level === 'Hero' && target !== 'body') return;
    const own = this.bone[bone], index = name => this.boneBase + BONE_INDEX[name];
    _local.compose(_t.set(...pos), _q.setFromEuler(_e.set(...rot)), _origin.set(...scale));
    const bind = new THREE.Matrix4().multiplyMatrices(own.matrixWorld, _local);
    const joints = blend.map(entry => {
      const b = Array.isArray(entry) ? { bone: entry[0], radius: entry[1], crease: entry[2] } : entry;
      const other = this.bone[b.bone];
      // The joint is the origin of whichever bone is the child of the pair.
      // Down a limb the child hangs below its joint; up the spine (abdomen,
      // chest, neck, head) it stands above it.
      const ownIsChild = b.ownIsChild ?? own.parent === other;
      const pivot = b.pivot ? this.bone[b.pivot] : ownIsChild ? own : other, upper = ownIsChild ? other : own;
      const dir = b.dir || (SPINE.has(pivot) ? UP : DOWN);
      _t.setFromMatrixPosition(pivot.matrixWorld);
      const j = { x: _t.x, y: _t.y, z: _t.z, dx: dir[0], dy: dir[1], dz: dir[2], radius: b.radius, ownIsChild, other: index(b.bone) };
      if (b.helper) j.helper = index(b.helper);
      // The fold side of a hinge, given in the upper bone's frame.
      if (b.crease) {
        const fold = _origin.set(0, 0, b.crease.side).transformDirection(upper.matrixWorld);
        j.crease = { x: fold.x, z: fold.z, radius: b.crease.radius };
      }
      return j;
    });
    let field = jointWeights(index(bone), joints);
    if (chain) {
      const a = new THREE.Vector3().setFromMatrixPosition(this.bone[chain.from].matrixWorld), b = new THREE.Vector3().setFromMatrixPosition(this.bone[chain.to].matrixWorld);
      const spread = chainWeights(a, b, chain.bones.map(([name, t]) => [index(name), t])), jointed = field;
      field = p => { const list = jointed(p); return spread(p, list.pop()[1], list); };
    }
    const hero = this.level === 'Hero';
    return (hero ? this.heroBuilder : this.squad.builders[target + this.level]).add(geometry, {
      bind, weights: weights ? (p, i) => weights(p, field, i) : field, warp,
      color: _c.set(color), uv, surface, grain, detail, owner: hero ? 0 : this.index,
    });
  }

  buildParts(geometry, atlas, look) {
    const d = this.dims, torso = d.torso, depth = (1 + torso) / 2, limb = d.limb, k = d.k;
    const body = (...args) => this.part('body', ...args);
    // (Each side's helmets have a half of their texture: uniform.js. Alone,
    // as a figure is baked, he has the whole.)
    const half = atlas.shell, across = half === undefined ? u => u : u => (u + half) / 2;
    const helmet = (bone, part, options) => this.part('helmet', bone, part, { ...options, uv: options.uv ? () => { const at = options.uv(); return [across(at[0]), at[1]]; } : (u, v) => [across(u), v] });
    const index = name => this.boneBase + BONE_INDEX[name];
    const white = atlas.white, plain = () => white;
    // (u, v) of a part -> a region of this player's atlas cell, or of the
    // cell everybody shares (pants and socks).
    const region = (name, { shared = false, flipU = false, flipV = false } = {}) => {
      const [rx, ry, rw, rh] = REGIONS[name], o = shared ? atlas.shared || atlas.offset : atlas.offset, s = atlas.scale, cell = shared ? 1 : 0;
      // The same point of the cell in the atlas and in the fold map.
      return (u, v) => {
        const cu = rx + (flipU ? 1 - u : u) * rw, cv = ry + (flipV ? 1 - v : v) * rh;
        return [o[0] + cu * s[0], o[1] + cv * s[1], ...foldUV(cell, cu, cv)];
      };
    };
    // Detail tiles for a tube of this girth and length (yards).
    const grain = (layer, around, length, strength = 1) => [layer, Math.max(1, Math.round(around / GRAIN_TILE[layer])), length / GRAIN_TILE[layer], strength];
    // The clothes are the atlas's, so that the sides can change them. What is
    // worn in the club's first colour is a texel of the side's own cell, the
    // collar one of his jersey's.
    const texel = (name, u, v, cell) => { const [rx, ry, rw, rh] = REGIONS[name], at = [cell[0] + (rx + u * rw) * atlas.scale[0], cell[1] + (ry + v * rh) * atlas.scale[1]]; return () => at; };
    const primary = texel('primary', 0.5, 0.5, atlas.shared || atlas.offset), trim = texel('torso', 0.4, 0.985, atlas.offset);
    const paint = color => (color === TEAM.navy ? { color: '#ffffff', uv: primary } : { color, uv: plain });
    // Staff wear plain colours, not the uniform atlas.
    // (An official's shirt is the atlas's: his stripes.)
    const staff = !!look.staff, dress = kind => (staff && look.dress[kind] ? { color: look.dress[kind], uv: plain } : null);
    // Takes `share` of every entry of a weight list for another bone.
    const give = (list, bone, share) => {
      if (share <= 0) return list;
      for (const entry of list) entry[1] *= 1 - share;
      list.push([index(bone), share]);
      return list;
    };

    // Torso: pants and belt on the pelvis, the jersey over abdomen and chest.
    // Around each hip the pants pass from the pelvis to the thigh. The seat
    // and the pant leg are two shells there, so both take their weights from
    // this one field of the point in space, and what lies together moves
    // together. The share passes to the thigh over a deep band behind (the
    // glute rides with the leg) and a shallow one in front, where the hip
    // folds; close to the midline the crotch stays with the pelvis.
    const hips = [torso * 0.96, k, depth * d.belly ** 0.3];
    const hipY = _t.setFromMatrixPosition(this.thighs[0].matrixWorld).y;
    const thighShare = (p, s) => {
      const below = hipY - p.y, out = s * p.x - d.hipX;
      const front = smoothstep(-0.2, 0.9, p.z / (Math.hypot(out, p.z) || 1));
      const share = smoothstep(-lerp(0.1, 0.03, front) * k, lerp(0.08, 0.035, front) * k, below);
      return share * lerp(smoothstep(0.012, 0.07, s * p.x), 1, smoothstep(0.08 * k, 0.16 * k, below));
    };
    const belly = [torso * d.belly ** 0.2, k, depth * d.belly ** 0.5];
    // The pants are modelled on the quarterback's build. Round the pelvis
    // they take the torso's width and depth, measured from the midline; down
    // the leg the limb's girth, measured from the hip joint.
    const waistY = _t.setFromMatrixPosition(this.abdomen.matrixWorld).y, seatUV = geometry.pants.attributes.seat;
    const hipsPanel = region('hips', { shared: true }), legPanel = region('leg', { shared: true, flipV: true });
    // A big man's belly stands out in front, fullest at the navel, and takes
    // the waistband and the bottom of the chest with it; everybody's back
    // hollows above the belt.
    const paunch = Math.max(0, d.belly - 1) * 0.42, front = z => smoothstep(-0.03, 0.07, z);
    const pantsFit = v => {
      const leg = smoothstep(0, -0.14, v.y), across = v.x + PANTS.hip, ahead = front(v.z);
      // Inside the hip joint the cloth is measured from the midline at the
      // crotch (the two halves must meet there) and from the joint like the
      // rest of the leg further down, where it has to fit the sock.
      const out = d.hipX + (across - PANTS.hip) * limb;
      const down = across <= PANTS.hip ? lerp(across * d.hipX / PANTS.hip, out, smoothstep(-0.1, -0.24, v.y)) : out;
      v.x = (lerp(across * torso, down, leg) - d.hipX) / limb;
      // (Men in trousers do not have an athlete's seat.)
      if (staff && v.z < 0) v.z *= 1 - 0.24 * smoothstep(-0.2, -0.04, v.y) * (1 - smoothstep(0.08, 0.2, v.y));
      v.z = (v.z * lerp(hips[2], limb, leg) + 0.6 * paunch * ahead * smoothstep(0, 0.15, v.y)) / limb;
    };
    const beltFit = v => { v.z += 0.62 * paunch * front(v.z) / hips[2]; };
    const bellyFit = v => {
      v.z += (paunch * front(v.z) * bump(-0.16, 0.32, v.y) + 0.012 * smoothstep(0.03, -0.07, v.z) * bump(-0.06, 0.26, v.y)) / belly[2];
    };
    // No pads under a shirt: narrower across the top, the chest flatter, and
    // the shoulders fall away from the neck.
    const lean = v => {
      if (!staff) return;
      const up = smoothstep(0.02, 0.2, v.y), out = smoothstep(0.1, 0.27, Math.abs(v.x));
      v.x *= 1 - 0.1 * up; v.z *= 1 - (0.16 + 0.12 * out) * up; v.y -= 0.03 * out * smoothstep(0.2, 0.32, v.y);
    };
    const chestFit = v => {
      const low = 1 - smoothstep(-0.06, 0.1, v.y);
      v.x *= lerp(1, d.belly ** 0.2, low); v.z *= lerp(1, d.belly ** 0.5, low);
      v.z += 0.6 * paunch * front(v.z) * low / depth;
      lean(v);
    };
    body('pelvis', geometry.belt, { scale: hips, color: TEAM.belt, surface: SURFACE.belt, grain: grain(GRAIN.leather, 1, 0.04, 0.6), uv: plain, blend: [['abdomen', 0.06]], warp: beltFit });
    // The lower jersey takes the bottom row of the torso panel (its side
    // panels and the folds at the belt) all the way down.
    const hem = region('torso', { flipU: true });
    const waist = body('abdomen', geometry.abdomen, { scale: belly, surface: SURFACE.cloth, grain: grain(GRAIN.mesh, 1.05 * torso, 0.31, 0.55), uv: (u, v) => { const at = hem(u, 0.03); return [at[0], at[1], ...bellyUV(1 - u, v)]; }, blend: [['pelvis', 0.06], ['chest', 0.1]], warp: bellyFit, ...dress('shirt') });
    // The top of the yoke, out toward each shoulder, lifts with the collarbone.
    const chestY = _t.setFromMatrixPosition(this.chest.matrixWorld).y, span = d.shoulder[0];
    const yoke = (p, waist) => give(waist(p), p.x > 0 ? 'clav0' : 'clav1', 0.85 * smoothstep(0.4 * span, 0.9 * span, Math.abs(p.x)) * smoothstep(0.15 * k, 0.25 * k, p.y - chestY));
    const jersey = body('chest', geometry.chest, { scale: [torso, k, depth], surface: SURFACE.cloth, grain: grain(GRAIN.mesh, 1.36 * torso, 0.432, 0.55), uv: region('torso'), blend: [['abdomen', 0.1]], weights: yoke, warp: chestFit, ...dress('shirt') });
    // The two pieces of the jersey, and at each shoulder and elbow the piece
    // above and the one below, are lit as one surface.
    const knit = (a, b, radius) => (this.heroBuilder || this.squad.builders['body' + this.level]).knit(a, b, radius);
    knit(jersey, waist, 0.06);
    body('chest', geometry.collar, { scale: [torso ** 0.6, k, depth ** 0.6], surface: SURFACE.collar, grain: grain(GRAIN.rib, 0.66, 0.04, 0.8), uv: trim, detail: true, warp: lean, blend: [['abdomen', 0.1]], weights: yoke, ...dress('shirt') });
    // The neck is modelled from the chest joint up; it rides the neck bone.
    const slim = look.cap ? 0.92 : 1;
    body('neck', geometry.neck, { pos: [0, -NECK_BASE * d.neck, 0], scale: [slim * torso ** 0.6, k, slim * depth ** 0.6], color: look.skin, surface: SURFACE.skin, grain: grain(GRAIN.skin, 0.48, 0.17, 0.3), uv: plain, blend: [['chest', 0.04], ['head', 0.05]] });
    // The towel tucked into the front of the pants hangs over the right thigh
    // from a joint of its own (hangTowel); it bends over its first hand's breadth.
    const towelTop = _t.setFromMatrixPosition(this.towel.matrixWorld).y;
    const hung = p => { const free = smoothstep(-0.01, 0.09, towelTop - p.y); return [[index('towel'), free], [index('pelvis'), 1 - free]]; };
    if (look.towel) body('towel', geometry.towel, { rot: [-0.06, -0.42, 0.02], color: '#ecebe6', surface: SURFACE.towel, grain: [GRAIN.weave, 3, 7, 1], uv: plain, weights: hung, detail: true });

    // Head: face under the helmet; shell, facemask, strap and visor.
    const shell = [0, HELMET_CENTRE, 0], headSize = this.headSize, helmetScale = [headSize, headSize, headSize];
    const whiteTexel = () => HELMET_UV.white;
    // His face: one of the painted ones, and the relief they all share.
    const faceAt = [0, HELMET_CENTRE - 0.052, 0.022], faceMap = REGIONS.face, painted = ((look.face || 0) % FACES) / FACES;
    const skinUV = atlas.faces ? (u, v) => {
      const inset = 0.004 + 0.992 * u;
      return [atlas.faces[0] + (painted + inset / FACES) * atlas.scale[0], atlas.faces[1] + (0.004 + 0.992 * v) * atlas.scale[1], ...foldUV(1, faceMap[0] + u * faceMap[2], faceMap[1] + v * faceMap[3])];
    } : plain;
    body('head', geometry.face, { pos: faceAt, scale: helmetScale, color: look.skin, surface: SURFACE.skin, grain: grain(GRAIN.skin, 0.5, 0.22, 0.3), uv: skinUV });
    body('head', geometry.eyes, { pos: faceAt, scale: helmetScale, surface: SURFACE.eye, uv: plain, detail: true });
    body('head', geometry.lids, { pos: faceAt, scale: helmetScale, color: look.skin, surface: SURFACE.skin, uv: plain, detail: true });
    if (!atlas.faces) body('head', geometry.faceDetails, { pos: faceAt, scale: helmetScale, surface: SURFACE.skin, uv: plain, detail: true });
    if (look.cap) {
      body('head', geometry.cap, { pos: faceAt, scale: helmetScale, color: look.cap, surface: SURFACE.cap, uv: plain });
      body('head', geometry.ears, { pos: faceAt, scale: helmetScale, color: look.skin, surface: SURFACE.skin, uv: plain, detail: true });
      body('head', geometry.hair, { pos: faceAt, scale: helmetScale, color: look.hair || '#1c1613', surface: SURFACE.cap, uv: plain });
    }
    if (!staff) {
      helmet('head', geometry.helmet, { pos: shell, scale: helmetScale, surface: SURFACE.shell });
      helmet('head', look.cage ? geometry.hardwareCage : geometry.hardware, { pos: shell, scale: helmetScale, surface: SURFACE.facemask, uv: whiteTexel });
      helmet('head', geometry.strap, { pos: shell, scale: helmetScale, surface: SURFACE.strap, uv: whiteTexel, detail: true });
      if (look.visor) helmet('head', geometry.visor, { pos: shell, scale: helmetScale, color: '#0b0f15', surface: SURFACE.visor, uv: whiteTexel });
    }

    const armColor = look.armSleeve || look.skin, armSurface = look.armSleeve ? SURFACE.sleeve : SURFACE.skin, armGrain = look.armSleeve ? GRAIN.knit : GRAIN.skin;
    const gs = this.gloveScale;
    SIDES.forEach((s, i) => {
      const thigh = 'thigh' + i, shin = 'shin' + i, foot = 'foot' + i, upper = 'upper' + i, fore = 'fore' + i, hand = 'hand' + i;
      // Right-hand limbs are mirror images of the left.
      // (Staff wear a polo's short sleeve, not a cap over a shoulder pad, and trousers cut straight.)
      const cap = staff ? 0.84 * limb ** 0.7 : 1.02 * limb ** 0.7, loose = staff ? (look.cap ? 1.3 : 1.12) : 1;
      const arms = 1 + (limb - 1) * 0.6, legScale = [s * limb * loose, k, limb * loose], armScale = [s * arms, k, arms], capScale = [s * cap, k, cap];
      // Muscle scales with the build, more in the legs than the arms; wrists and ankles much less.
      const slim = limb ** -0.5, wristFit = v => { const w = lerp(1, arms ** -0.5, smoothstep(-0.18, -0.33, v.y)); v.x *= w; v.z *= w; };
      const ankleFit = staff
        ? v => { const w = lerp(1.12, 1.5, smoothstep(-0.08, -0.46, v.y)); v.x *= w; v.z *= w; }
        : v => { const w = lerp(1, slim, smoothstep(-0.3, -0.46, v.y)); v.x *= w; v.z *= w; };
      const shoe = [1.1 * limb ** 0.4, k, 1.1 * k];
      // Knee and elbow fold on one side and turn about a helper bone that
      // goes half way, so the joint keeps its girth when it is bent double.
      const knee = other => ({ bone: other, radius: 0.09, crease: { side: -1, radius: 0.03 }, helper: 'knee' + i });
      const elbow = other => ({ bone: other, radius: 0.042, crease: { side: -1, radius: 0.03 }, helper: 'elbow' + i });
      // What is not the thigh's is the pelvis's, and above the waist joint the abdomen's.
      // Between the legs the cloth belongs to neither thigh: the gusset goes
      // half way with each, so it follows both into a crouch and stays put
      // when they scissor in a stride. (The same on both halves: they share
      // the midline.)
      const hip = (p, below) => {
        const share = thighShare(p, s), list = below(p);
        if (share >= 1) return list;
        for (const entry of list) entry[1] *= share;
        const up = smoothstep(-0.06, 0.06, p.y - waistY), rest = 1 - share;
        const gusset = 0.6 * (1 - smoothstep(0.012, 0.07, s * p.x)) * smoothstep(-0.02 * k, 0.07 * k, hipY - p.y);
        list.push([index('pelvis'), rest * (1 - gusset) * (1 - up)], [index('abdomen'), rest * (1 - gusset) * up]);
        if (gusset > 0) list.push([index(thigh), rest * gusset / 2], [index(i ? 'thigh0' : 'thigh1'), rest * gusset / 2]);
        return list;
      };
      body(thigh, geometry.pants, { scale: legScale, surface: SURFACE.pants, grain: grain(GRAIN.knit, 0.62 * limb, 0.64), uv: (u, v, n) => (seatUV.getX(n) >= 0 ? hipsPanel(seatUV.getX(n), seatUV.getY(n)) : legPanel(u, v)), blend: [knee(shin)], weights: hip, warp: pantsFit, ...dress('trousers') });
      if (staff) body(shin, geometry.trouser, { scale: legScale, surface: SURFACE.pants, grain: grain(GRAIN.knit, 0.4 * limb, 0.5), uv: plain, blend: [knee(thigh), [foot, 0.03]], ...dress('trousers') });
      else body(shin, geometry.sock, { scale: legScale, surface: SURFACE.sock, grain: grain(GRAIN.rib, 0.34 * limb, 0.45, 0.7), uv: region('sock', { shared: true, flipV: true }), blend: [knee(thigh), [foot, 0.05]], warp: ankleFit });
      // The shoe bends at the ball of the foot.
      const ball = { bone: 'toe' + i, radius: 0.026 * k, dir: FORWARD };
      body(foot, geometry.cleat, { scale: shoe, color: look.cleat, surface: SURFACE.cleat, grain: [GRAIN.leather, 12, 8, 0.25], uv: staff ? plain : region('shoe', { shared: true }), blend: [[shin, 0.04], ball] });
      if (!staff) body(foot, geometry.studs, { scale: shoe, color: '#101114', surface: SURFACE.sole, uv: plain, blend: [ball], detail: true });

      // Shoulder to elbow, everything around the arm takes its weights from
      // one chain, so the sleeve and the arm inside it cannot part: the cap
      // sits on the pad bone, the cloth below it follows the arm's swing, and
      // the arm's twist only builds up toward the elbow. The sleeve's tube
      // keeps clear of the biceps of the biggest builds.
      const arm = { from: upper, to: fore, bones: [['pad' + i, 0.09], ['swing' + i, 0.3], ['upMid' + i, 0.6], [upper, 0.95]] };
      const fit = 1.05 * arms / cap;
      // Without a pad in it the top of a sleeve is the round of the shoulder.
      const round = v => { const up = smoothstep(-0.09, 0.06, v.y), w = lerp(1, fit, smoothstep(-0.05, -0.15, v.y)) * (1 - 0.2 * up); v.x *= w; v.z *= w; v.y -= 0.016 * up; };
      const sleeveFit = staff ? round : fit > 1 ? v => { const w = lerp(1, fit, smoothstep(-0.05, -0.15, v.y)); v.x *= w; v.z *= w; } : null;
      const shrug = staff ? v => { const up = smoothstep(-0.13, -0.03, v.y); v.x *= 1 - 0.3 * up; v.z *= 1 - 0.3 * up; v.y -= 0.04 * up; } : null;
      const above = body(upper, geometry.upperArm, { scale: armScale, warp: shrug, ...paint(armColor), surface: armSurface, grain: grain(armGrain, 0.44 * arms, 0.45, look.armSleeve ? 0.35 : 0.3), blend: [elbow(fore)], chain: arm });
      const sleeve = body(upper, geometry.sleeve, { scale: capScale, surface: SURFACE.cloth, grain: grain(GRAIN.mesh, 0.62 * limb ** 0.7, 0.29, 0.55), uv: region(i === 0 ? 'sleeveL' : 'sleeveR', { flipU: i === 0, flipV: true }), chain: arm, warp: sleeveFit, ...dress('shirt') });
      knit(jersey, sleeve, 0.055);
      // Elbow to wrist the forearm turns over with the hand, a little at the
      // elbow and all the way at the wrist; tape and gloves follow the same
      // weights as the arm they wrap.
      const turn = { from: fore, to: hand, bones: [[fore, 0.2], ['foreMid' + i, 0.6], ['foreTwist' + i, 1]] };
      const below = body(fore, geometry.forearm, { scale: armScale, ...paint(armColor), surface: armSurface, grain: grain(armGrain, 0.33 * arms, 0.4, look.armSleeve ? 0.35 : 0.3), blend: [elbow(upper), [hand, 0.03]], chain: turn, warp: wristFit });
      knit(above, below, 0.045);
      if (look.band && !look.armSleeve) body(upper, geometry.band, { scale: armScale, ...paint(look.band), surface: SURFACE.tape, grain: grain(GRAIN.rib, 0.46, 0.03, 0.7), chain: arm, detail: true });
      if (look.tape) body(fore, geometry.tape, { scale: armScale, color: '#ebe9e2', surface: SURFACE.tape, grain: grain(GRAIN.weave, 0.22, 0.09), uv: plain, blend: [[hand, 0.03]], chain: turn, warp: wristFit, detail: true });
      const gloveScale = [s * gs[0], gs[1], gs[2]], glove = { scale: gloveScale, ...paint(look.glove), surface: SURFACE.glove, grain: [GRAIN.leather, 4, 5, 0.22] };
      // (A bare hand has no cuff.)
      const bare = staff ? v => { const w = lerp(1, 0.84, smoothstep(-0.05, 0, v.y)); v.x *= w; v.z *= w; } : null;
      body(hand, geometry.glove, { ...glove, warp: bare, blend: [{ bone: 'foreTwist' + i, radius: 0.03, pivot: hand, ownIsChild: true }] });
      // Each digit is rigid between its joints and shared across them. The
      // reduced hand is a mitten with no digits.
      HAND_DIGITS.forEach(({ joints: [j1, j2] }, n) => {
        if (!geometry['digit' + n]) return;
        const { joints: [a, b, c], length } = this.digits[i][n], row = o => this.boneBase + this.joints.indexOf(o), e = 0.07;
        const root = new THREE.Vector3().setFromMatrixPosition(a.matrixWorld), tip = new THREE.Vector3(0, -length, 0).applyMatrix4(a.matrixWorld);
        const along = chainWeights(root, tip, [[index(hand), -e], [row(a), e], [row(a), j1 - e], [row(b), j1 + e], [row(b), j2 - e], [row(c), j2 + e]]);
        body(hand, geometry['digit' + n], { ...glove, weights: p => along(p, 1, []) });
      });
    });
  }

  // The towel hangs straight down from the belt, or lies on the right thigh
  // when that is further forward. In the pelvis's side view: the thigh is a
  // round bar from the hip joint, and the towel's hem has to clear it.
  hangTowel(down) {
    const d = this.dims, hip = this.thighs[1].position, top = this.towel.position, reach = 0.25;
    const t = _t.set(0, -1, 0).applyQuaternion(this.thighs[1].quaternion);
    const lift = Math.atan2(t.z, -t.y), py = top.y - hip.y, pz = top.z - hip.z;
    // How far the hem is to the side of the bar's axis: past its edge, there is less bar to clear.
    const aside = (top.x - hip.x) - t.x * reach, girth = 0.143 * d.limb ** 0.85;
    const clear = Math.sqrt(Math.max(0, girth * girth - aside * aside));
    const onThigh = lift + Math.asin(clamp((clear - py * Math.sin(lift) - pz * Math.cos(lift)) / reach, -1, 1));
    // Straight down, seen from the pelvis. (A man on the ground has it lie on him.)
    _t.set(0, -1, 0).applyQuaternion(_qa.copy(this.pelvis.quaternion).invert());
    const hang = down ? onThigh : Math.atan2(_t.z, -_t.y);
    this.towel.quaternion.setFromAxisAngle(X_AXIS, 0.1 - clamp(Math.max(hang, onThigh), -0.6, 1.7));
  }

  // Poses the joint tree for a body at simulation (x, z) facing `yaw` (scene
  // radians), refreshes its world matrices and writes the skinning matrices.
  apply(pose, x, z, yaw) {
    const d = this.dims, W = this.world;
    this.root.position.set(x, 0, -z);
    this.root.rotation.set(0, yaw + pose.yaw, 0);
    this.tilt.position.set(pose.tiltSide, pose.tiltLift, pose.tiltFwd);
    this.tilt.rotation.set(pose.tiltPitch, 0, pose.tiltRoll, 'XZY');

    this.pelvis.position.copy(pose.pelvis);
    eulerQuat(pose.hips, this.pelvis.quaternion);
    eulerQuat(pose.spine, this.abdomen.quaternion, SPINE_SPLIT);
    eulerQuat(pose.spine, this.chest.quaternion, 1 - SPINE_SPLIT);
    // Chest orientation in the tilt frame, used to stabilise the head.
    const chestQ = this.chestQuat.copy(this.pelvis.quaternion).multiply(this.abdomen.quaternion).multiply(this.chest.quaternion);

    // Head: an absolute orientation in the tilt frame, limited relative to
    // the chest. The neck takes part of the turn, so a head that looks down
    // also comes forward instead of nodding on one pivot.
    eulerQuat(pose.head, _q);
    _qa.copy(chestQ).invert().multiply(_q);
    const angle = 2 * Math.acos(Math.min(1, Math.abs(_qa.w)));
    if (angle > NECK_LIMIT) _qa.slerp(IDENTITY, 1 - NECK_LIMIT / angle);
    this.neck.quaternion.copy(IDENTITY).slerp(_qa, NECK_SPLIT);
    if (pose.neck.x || pose.neck.y || pose.neck.z) this.neck.quaternion.premultiply(eulerQuat(pose.neck, _q));
    this.head.quaternion.copy(this.neck.quaternion).invert().multiply(_qa);

    // Legs: solve in the pelvis frame. A body that is down lies on the turf,
    // not in it: an ankle that would be under the ground is lifted onto it,
    // and a knee that would be is turned upward until it clears.
    _qi.copy(this.pelvis.quaternion).invert();
    const down = Math.abs(pose.tiltPitch) > 0.12 || Math.abs(pose.tiltRoll) > 0.12;
    if (down) {
      _qc.copy(this.tilt.quaternion);                                   // tilt frame -> upright
      _vy.set(0, 1, 0).applyQuaternion(_qa.copy(_qc).invert());         // straight up, in the tilt frame
    }
    for (let i = 0; i < 2; i++) {
      _vx.copy(pose.feet[i]);
      _vz.copy(pose.knees[i]);
      if (down) {
        const low = 0.075 * d.k - (_t.copy(_vx).applyQuaternion(_qc).y + pose.tiltLift);
        if (low > 0) _vx.addScaledVector(_vy, low);
        // Nor do the toes dig in: the ball of the foot stays on top too.
        _t.set(0, -0.69 * d.ankle, 1.65 * d.ankle).applyQuaternion(eulerQuat(pose.footRot[i], _qb)).add(_vx);
        const dig = 0.02 * d.k - (_t.applyQuaternion(_qc).y + pose.tiltLift);
        if (dig > 0) _vx.addScaledVector(_vy, dig);
      } else if (pose.footRot[i].x > 0) {
        // Nor on his feet, when he comes up on the ball of one.
        _t.set(0, -0.69 * d.ankle, 1.65 * d.ankle).applyQuaternion(eulerQuat(pose.footRot[i], _qb)).add(_vx);
        _vx.y += Math.max(0, 0.022 * d.k - _t.y);
      }
      _origin.copy(this.thighs[i].position);
      let bend = 0;
      for (let pass = 0; pass < (down ? 3 : 1); pass++) {
        _t.copy(_vx).sub(pose.pelvis).applyQuaternion(_qi);
        _pole.copy(_vz).applyQuaternion(_qi);
        bend = solveTwoBone(_origin, _t, _pole, d.thigh, d.shin, this.thighs[i].quaternion, _ik);
        if (!down) break;
        // The knee, in the tilt frame, and its height over the turf.
        _t.set(0, -d.thigh, 0).applyQuaternion(this.thighs[i].quaternion).add(_origin).applyQuaternion(this.pelvis.quaternion).add(pose.pelvis);
        const low = 0.085 * d.limb - (_t.applyQuaternion(_qc).y + pose.tiltLift);
        if (low <= 0) break;
        _vz.normalize().addScaledVector(_vy, 0.6 + 6 * low);
      }
      W.reachShort.feet[i] = _ik.short;
      this.shins[i].position.y = this.kneeBones[i].position.y = -d.thigh - _ik.stretch / 2;
      this.feet[i].position.y = -d.shin - _ik.stretch / 2;
      this.shins[i].quaternion.setFromAxisAngle(X_AXIS, bend);
      this.kneeBones[i].quaternion.setFromAxisAngle(X_AXIS, bend / 2);
      // Foot orientation is given in the tilt frame; convert to shin-local.
      _qa.copy(this.pelvis.quaternion).multiply(this.thighs[i].quaternion).multiply(this.shins[i].quaternion).invert();
      eulerQuat(pose.footRot[i], _qb);
      this.feet[i].quaternion.copy(_qa.multiply(_qb));
    }

    if (this.look.towel) this.hangTowel(down);

    // Arms: targets are already in the chest frame.
    const [sx, sy, sz] = d.shoulder, reach = d.upperArm + d.forearm;
    for (let i = 0; i < 2; i++) {
      const s = SIDES[i], upper = this.uppers[i], hand = this.hands[i], target = pose.hands[i];
      // The shoulder girdle: a first solve from the resting shoulder says
      // where the arm is going; the collarbone lifts as the arm rises (about
      // a third of the way past the horizontal), comes forward as it reaches
      // across or ahead, and gives a little more to a target out of reach.
      _origin.set(s * sx, sy, sz);
      solveTwoBone(_origin, target, pose.elbows[i], d.upperArm, d.forearm, _q);
      _u.copy(HANG).applyQuaternion(_q);
      const phi = Math.acos(clamp(-_u.y, -1, 1));
      _t.subVectors(target, _origin);
      const far = _t.length(), over = smoothstep(0.9, 1.1, far / reach);
      _t.divideScalar(far || 1);
      const shrug = pose.shoulders[i];
      const lift = clamp(0.42 * smoothstep(0.6, 2.6, phi) + 0.25 * over * Math.max(0, _t.y) + shrug.x, -0.12, 0.6);
      const forward = clamp(0.3 * _u.z * Math.sin(phi) + 0.22 * smoothstep(0, 0.7, -s * _t.x) * (_t.z > 0 ? 1 : 0) + 0.3 * over * _t.z + shrug.y, -0.3, 0.5);
      const clav = this.clavs[i];
      clav.quaternion.setFromAxisAngle(Z_AXIS, s * lift).multiply(_q.setFromAxisAngle(Y_AXIS, -s * forward));
      _origin.sub(clav.position).applyQuaternion(clav.quaternion).add(clav.position);
      upper.position.copy(_origin); this.pads[i].position.copy(_origin); this.swings[i].position.copy(_origin);

      const bend = solveTwoBone(_origin, target, pose.elbows[i], d.upperArm, d.forearm, upper.quaternion, _ik);
      W.reachShort.hands[i] = _ik.short;
      this.forearms[i].position.y = this.elbowBones[i].position.y = -d.upperArm - _ik.stretch / 2;
      hand.position.y = -d.forearm - _ik.stretch / 2;
      this.forearms[i].quaternion.setFromAxisAngle(X_AXIS, bend);
      this.elbowBones[i].quaternion.setFromAxisAngle(X_AXIS, bend / 2);

      // The upper arm's turn is a swing (where it points) and a twist about
      // its own length. The twist is undefined for an arm straight overhead,
      // so it fades out there.
      _u.copy(HANG).applyQuaternion(upper.quaternion);
      const raise = Math.acos(clamp(-_u.y, -1, 1));
      _qa.setFromUnitVectors(HANG, _u).multiply(HALF_TURN);                       // the same direction, no twist
      const twist = twistY(_qb.copy(_qa).invert().multiply(upper.quaternion)) * (1 - smoothstep(2.4, 3.0, raise));
      this.swings[i].quaternion.copy(upper.quaternion).multiply(_q.setFromAxisAngle(Y_AXIS, -twist));
      this.upMids[i].quaternion.setFromAxisAngle(Y_AXIS, -twist / 2);
      // The pad cap stays put until the arm is well away from the side, then
      // tips part of the way with it (about forty degrees overhead).
      this.pads[i].quaternion.copy(HALF_TURN).slerp(this.swings[i].quaternion, 0.26 * smoothstep(0.35, 2.2, raise));

      // The hand on the forearm: the pose's Euler angles, or turned toward
      // the attitude it asks for (aim), within a wrist's range.
      const w = pose.wrists[i];
      hand.quaternion.setFromEuler(_e.set(w.x, w.y, w.z, 'XYZ'));
      if (pose.aim[i] > 0 && pose.palm[i].lengthSq() > 1e-8 && pose.point[i].lengthSq() > 1e-8) {
        // Hand axes: the palm faces +X on the left hand and -X on the right
        // (a mirror image), the fingers run along -Y.
        _vx.copy(pose.palm[i]).normalize().multiplyScalar(s);
        _vy.copy(pose.point[i]).normalize().negate();
        _vy.addScaledVector(_vx, -_vy.dot(_vx));
        if (_vy.lengthSq() > 1e-6) {
          _vy.normalize();
          _vz.crossVectors(_vx, _vy);
          _qa.setFromRotationMatrix(_m.makeBasis(_vx, _vy, _vz));
          _qi.copy(upper.quaternion).multiply(this.forearms[i].quaternion).invert();
          hand.quaternion.slerp(limitWrist(_qa.premultiply(_qi)), Math.min(1, pose.aim[i]));
        }
      }
      // The forearm turns over with the hand: half way at mid-forearm, all
      // the way at the wrist.
      const turn = twistY(hand.quaternion);
      this.foreMids[i].quaternion.setFromAxisAngle(Y_AXIS, turn / 2);
      this.foreTwists[i].quaternion.setFromAxisAngle(Y_AXIS, turn);

      // Fingers, from the hand shape. Flexion is about the hand's Z (toward
      // the palm, so mirrored on the right hand); the fan is about the palm
      // normal, the same way on both.
      if (!this.fingersOn) continue;
      const f = pose.fingers[i], digits = this.digits[i];
      for (let n = 1; n < 5; n++) {
        const [a, b, c] = digits[n].joints, curl = f[n];
        a.quaternion.setFromAxisAngle(X_AXIS, FAN[n] * f[5]).multiply(_q.setFromAxisAngle(Z_AXIS, s * 1.5 * f[0]));
        b.quaternion.setFromAxisAngle(Z_AXIS, s * 1.75 * curl);
        c.quaternion.setFromAxisAngle(Z_AXIS, s * 1.15 * curl);
      }
      // The thumb swings across the palm about the line of the fingers, rolls
      // to face them, and curls at its three joints.
      const [a, b, c] = digits[0].joints, tc = f[6], opp = f[7];
      a.quaternion.setFromAxisAngle(Y_AXIS, -s * 1.1 * opp).multiply(_qa.setFromAxisAngle(X_AXIS, FAN[0] * f[5])).multiply(digits[0].rest)
        .multiply(_q.setFromAxisAngle(Y_AXIS, -s * (0.5 + 0.5 * opp))).multiply(_qb.setFromAxisAngle(Z_AXIS, s * 0.45 * tc));
      b.quaternion.setFromAxisAngle(Z_AXIS, s * 0.7 * tc);
      c.quaternion.setFromAxisAngle(Z_AXIS, s * 0.9 * tc);
    }

    this.root.updateMatrixWorld(true);

    // Toes: when the heel is up and the ball of the foot is near the turf the
    // shoe bends there and the forefoot stays flat; in the air it is straight.
    for (let i = 0; i < 2; i++) {
      const foot = this.feet[i], toe = this.toes[i];
      const pitch = Math.asin(clamp(-foot.matrixWorld.elements[9], -1, 1));     // toe down is positive
      W.toes[i].copy(toe.position).applyMatrix4(foot.matrixWorld);
      const contact = 1 - smoothstep(0.03, 0.08, W.toes[i].y - 0.024 * d.k);
      toe.quaternion.setFromAxisAngle(X_AXIS, -(clamp(pitch, 0, 1.05) * contact + pose.toes[i]));
      toe.updateMatrixWorld(true);
    }

    const bones = this.squad.bones, posed = this.fingersOn ? this.joints.length : this.fingerBase[0];
    for (let b = 0; b < posed; b++) bones.set(this.boneBase + b, _m.multiplyMatrices(this.joints[b].matrixWorld, this.bindInverse[b]));
    if (!this.fingersOn) {
      const data = bones.data, row = this.boneBase * 16;
      for (let i = 0; i < 2; i++) {
        const hand = row + BONE_INDEX['hand' + i] * 16, first = row + this.fingerBase[i] * 16;
        for (let n = 0; n < 15; n++) data.copyWithin(first + n * 16, hand, hand + 16);
      }
    }

    W.pelvis.setFromMatrixPosition(this.pelvis.matrixWorld);
    W.chest.setFromMatrixPosition(this.chest.matrixWorld);
    W.neck.setFromMatrixPosition(this.neck.matrixWorld);
    W.head.setFromMatrixPosition(this.head.matrixWorld);
    W.headTop.set(0, HELMET_CENTRE + 0.14 * this.headSize, 0).applyMatrix4(this.head.matrixWorld);
    const gs = this.gloveScale;
    for (let i = 0; i < 2; i++) {
      const hand = this.hands[i].matrixWorld, h = hand.elements, s = SIDES[i];
      W.hands[i].setFromMatrixPosition(hand);
      W.elbows[i].setFromMatrixPosition(this.forearms[i].matrixWorld);
      W.shoulders[i].setFromMatrixPosition(this.uppers[i].matrixWorld);
      W.palms[i].set(s * 0.016 * gs[0], -0.072 * gs[1], 0).applyMatrix4(hand);
      W.palmNormals[i].set(s * h[0], s * h[1], s * h[2]).normalize();
      W.fingerDirs[i].set(-h[4], -h[5], -h[6]).normalize();
      W.feet[i].setFromMatrixPosition(this.feet[i].matrixWorld);
      W.knees[i].setFromMatrixPosition(this.shins[i].matrixWorld);
    }
  }
}
