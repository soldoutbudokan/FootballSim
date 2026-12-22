import * as THREE from '../../vendor/three.module.js';
import { smoothstep } from './math.js';
import { applyBowlShade } from '../env/bowl.js';

// GPU skinning for the whole squad.
//
// Every body part of every athlete is baked, in that athlete's own rest pose,
// into one merged geometry per material (the cloth/skin body and the glossy
// helmets). Each vertex follows up to four bones of its athlete, and the
// bones of all athletes live in one float texture, so the 22 bodies cost a
// single draw call (plus one per shadow-casting light) and joints bend
// smoothly instead of showing rigid seams at the knees, elbows and waist.
// Most vertices follow a single bone and fetch only that one.
//
// Bone matrices are skinning matrices: boneWorld x inverse(bindWorld).

const _m = new THREE.Matrix4(), _n = new THREE.Matrix3(), _v = new THREE.Vector3(), _c = new THREE.Color();
const NO_GRAIN = [0, 1, 1, 0];

// ---------------------------------------------------------------------------
// Bone texture: one row per athlete, `stride` matrices along it, each matrix
// 4 RGBA32F texels. Bone b of athlete a is matrix a * stride + b, and its 16
// floats start at that number times 16 in `data`.

export class BoneTexture {
  constructor(athletes, stride) {
    this.stride = stride;
    this.count = athletes * stride;
    this.data = new Float32Array(this.count * 16);
    for (let i = 0; i < this.count; i++) _m.identity().toArray(this.data, i * 16);
    this.texture = new THREE.DataTexture(this.data, 4 * stride, athletes, THREE.RGBAFormat, THREE.FloatType);
    this.texture.minFilter = this.texture.magFilter = THREE.NearestFilter;
    this.texture.generateMipmaps = false;
    this.texture.userData.stride = stride;
    this.texture.needsUpdate = true;
  }

  set(index, matrix) {
    matrix.toArray(this.data, index * 16);
  }

  commit() {
    this.texture.needsUpdate = true;
  }
}

// ---------------------------------------------------------------------------
// Merged geometry builder. Parts arrive with their geometry in bone-local
// space; they are baked into the rest pose (bind space) of their athlete.

// Up to four influences per vertex: the four largest shares, renormalised.
// Shares are stored in 1/255 steps; the first bone takes what is left of one.
const _slots = [[0, 0], [0, 0], [0, 0], [0, 0]];
function packWeights(list, bones, weights) {
  let n = 0;
  if (typeof list[0] === 'number') {
    // The two-bone form [own, other, ownShare].
    _slots[0][0] = list[0]; _slots[0][1] = list[2];
    _slots[1][0] = list[1]; _slots[1][1] = 1 - list[2];
    n = 2;
  } else {
    for (const [bone, w] of list) {
      if (!(w > 0)) continue;
      let k = -1;
      for (let i = 0; i < n; i++) if (_slots[i][0] === bone) k = i;
      if (k >= 0) { _slots[k][1] += w; continue; }
      if (n < 4) { _slots[n][0] = bone; _slots[n][1] = w; n++; continue; }
      let least = 0;
      for (let i = 1; i < 4; i++) if (_slots[i][1] < _slots[least][1]) least = i;
      if (w > _slots[least][1]) { _slots[least][0] = bone; _slots[least][1] = w; }
    }
  }
  // Largest first, so the remainder (the unquantised share) is the main bone's.
  for (let i = 1; i < n; i++) for (let k = i; k > 0 && _slots[k][1] > _slots[k - 1][1]; k--) { const t = _slots[k]; _slots[k] = _slots[k - 1]; _slots[k - 1] = t; }
  let sum = 0;
  for (let i = 0; i < n; i++) sum += _slots[i][1];
  const main = _slots[0][0];
  for (let i = 0; i < 4; i++) {
    const share = i < n && sum > 0 ? Math.round(_slots[i][1] / sum * 255) : 0;
    bones.push(i > 0 && share === 0 ? main : _slots[i][0]);
    if (i > 0) weights.push(share);
  }
}

export class SkinnedGeometryBuilder {
  constructor() {
    this.position = []; this.normal = []; this.uv = []; this.color = [];
    this.bones = []; this.weights = []; this.surface = []; this.grain = []; this.fold = [];
    this.indices = []; this.detailIndices = [];
    this.vertexCount = 0;
    // Per owner (athlete index): where his triangles sit in the base and the
    // detail index lists. Each athlete's parts are added in one go.
    this.ranges = [];
  }

  // geometry: indexed BufferGeometry with position/normal (uv, color optional)
  // bind: Matrix4 part -> bind space (bone bind world x part local). A
  //   mirrored matrix (negative scale: the right-hand copy of a left limb)
  //   keeps its faces outwards.
  // weights(p, i) -> [[bone, share], ...] for a bind-space point (vertex i of
  //   the part), or the two-bone form [ownBone, otherBone, ownShare]
  // color: linear THREE.Color multiplied into the vertex colour
  // The part's own `occlusion` attribute (geometry.js loft), if it has one, is
  // its baked ambient occlusion; it rides as the surface's fourth value.
  // uv: function(u, v, i) -> [u, v] remapping the part's own uv (vertex i);
  //   it may add the point's place in the fold map: [u, v, foldU, foldV]
  // surface: [roughness, metalness, sheen] (occlusion is added as a fourth)
  // grain: [layer, tilesU, tilesV, strength] in the detail texture array
  //   (uniform.js); the part's own uv times the tile counts is its detail uv
  // owner: the athlete index (per-athlete draw ranges, level of detail)
  // warp(v): reshapes a vertex of the part in place before it is placed
  add(geometry, { bind, weights, color, uv = null, surface = [0.8, 0, 0], grain = NO_GRAIN, detail = false, owner = 0, warp = null }) {
    const pos = geometry.attributes.position, nor = geometry.attributes.normal;
    const uvs = geometry.attributes.uv, col = geometry.attributes.color, occ = geometry.attributes.occlusion;
    _n.getNormalMatrix(bind);
    const base = this.vertexCount;
    for (let i = 0; i < pos.count; i++) {
      _v.fromBufferAttribute(pos, i);
      if (warp) warp(_v);
      _v.applyMatrix4(bind);
      this.position.push(_v.x, _v.y, _v.z);
      packWeights(weights(_v, i), this.bones, this.weights);
      _v.fromBufferAttribute(nor, i).applyMatrix3(_n).normalize();
      this.normal.push(_v.x, _v.y, _v.z);
      const u0 = uvs ? uvs.getX(i) : 0.5, v0 = uvs ? uvs.getY(i) : 0.5;
      const mapped = uv ? uv(u0, v0, i) : null;
      this.uv.push(mapped ? mapped[0] : u0, mapped ? mapped[1] : v0);
      if (mapped && mapped.length > 3) this.fold.push(mapped[2], mapped[3]); else this.fold.push(-1, -1);
      const ao = col ? col.getX(i) : 1, g = col ? col.getY(i) : 1, bl = col ? col.getZ(i) : 1;
      this.color.push(color.r * ao, color.g * g, color.b * bl);
      this.surface.push(surface[0], surface[1], surface[2] || 0, occ ? occ.getX(i) : 1);
      this.grain.push(u0 * grain[1], v0 * grain[2], grain[0], grain[3]);
    }
    const target = detail ? this.detailIndices : this.indices;
    const range = this.ranges[owner] ||= { base: [this.indices.length, this.indices.length], detail: [this.detailIndices.length, this.detailIndices.length] };
    const index = geometry.index, mirrored = bind.determinant() < 0;
    const count = index ? index.count : pos.count, at = i => base + (index ? index.getX(i) : i);
    for (let i = 0; i < count; i += 3) target.push(at(i), at(mirrored ? i + 2 : i + 1), at(mirrored ? i + 1 : i + 2));
    range[detail ? 'detail' : 'base'][1] = target.length;
    this.vertexCount += pos.count;
    return [base, this.vertexCount];
  }

  // Two parts added earlier (the ranges `add` returned) are one piece of
  // cloth where they meet: the closer a vertex of one lies to the other, the
  // more its normal leans to the other's, half way where they touch. Without
  // it the light breaks along the line where a sleeve runs into the chest.
  knit(a, b, radius) {
    const p = this.position, n = this.normal, next = [];
    for (const [from, to] of [[a, b], [b, a]]) for (let i = from[0]; i < from[1]; i++) {
      let near = radius * radius, at = -1;
      for (let j = to[0]; j < to[1]; j++) {
        const dx = p[3 * i] - p[3 * j], d = dx * dx + (p[3 * i + 1] - p[3 * j + 1]) ** 2 + (p[3 * i + 2] - p[3 * j + 2]) ** 2;
        // Only faces that look the same way: not the far side of the arm.
        if (d < near && n[3 * i] * n[3 * j] + n[3 * i + 1] * n[3 * j + 1] + n[3 * i + 2] * n[3 * j + 2] > -0.2) { near = d; at = j; }
      }
      if (at < 0) continue;
      const t = 1 - Math.sqrt(near) / radius, w = t * t * (3 - 2 * t);
      const x = n[3 * i] + w * n[3 * at], y = n[3 * i + 1] + w * n[3 * at + 1], z = n[3 * i + 2] + w * n[3 * at + 2], l = Math.hypot(x, y, z) || 1;
      next.push(i, x / l, y / l, z / l);
    }
    for (let k = 0; k < next.length; k += 4) { n[3 * next[k]] = next[k + 1]; n[3 * next[k] + 1] = next[k + 2]; n[3 * next[k] + 2] = next[k + 3]; }
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.color, 3));
    g.setAttribute('athBones', new THREE.Uint16BufferAttribute(this.bones, 4));
    g.setAttribute('athWeights', new THREE.Uint8BufferAttribute(this.weights, 3, true));
    g.setAttribute('athSurface', new THREE.Float32BufferAttribute(this.surface, 4));
    g.setAttribute('athDetail', new THREE.Float32BufferAttribute(this.grain, 4));
    g.setAttribute('athFold', new THREE.Float32BufferAttribute(this.fold, 2));
    const all = this.indices.concat(this.detailIndices);
    g.setIndex(this.vertexCount > 65535 ? new THREE.Uint32BufferAttribute(all, 1) : new THREE.Uint16BufferAttribute(all, 1));
    g.userData.baseCount = this.indices.length;
    g.userData.totalCount = all.length;
    // [start, count] of each athlete's base and detail triangles in the index.
    g.userData.ranges = this.ranges.map(r => r && {
      base: [r.base[0], r.base[1] - r.base[0]],
      detail: [this.indices.length + r.detail[0], r.detail[1] - r.detail[0]],
    });
    // Bodies move anywhere on the field; the mesh is never frustum culled.
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
    return g;
  }
}

// What the vertex shader does, on the CPU: vertex i of a built geometry
// skinned by the matrices in `boneData` (BoneTexture.data). For tests and
// measurements.
export function skinVertex(geometry, boneData, i, out) {
  const p = geometry.attributes.position, b = geometry.attributes.athBones, w = geometry.attributes.athWeights;
  const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
  const w1 = w.getX(i), w2 = w.getY(i), w3 = w.getZ(i), share = [1 - w1 - w2 - w3, w1, w2, w3];
  out.set(0, 0, 0);
  for (let k = 0; k < 4; k++) {
    if (!(share[k] > 0)) continue;
    const o = b.getComponent(i, k) * 16, d = boneData;
    out.x += share[k] * (d[o] * x + d[o + 4] * y + d[o + 8] * z + d[o + 12]);
    out.y += share[k] * (d[o + 1] * x + d[o + 5] * y + d[o + 9] * z + d[o + 13]);
    out.z += share[k] * (d[o + 2] * x + d[o + 6] * y + d[o + 10] * z + d[o + 14]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Joint blending. A joint between a parent bone and its child sits at a point
// of bind space, with a direction that runs from the parent's side to the
// child's (down a limb, up the spine, forward along the foot). Vertices
// within `radius` of the joint's plane are shared between the two bones
// (50/50 exactly at the joint), so both sides deform as one surface. A hinge
// (knee, elbow, the front of the hip) folds on one side: there the blend
// narrows to `crease.radius` so the fold stays a tight crease instead of the
// parent's surface sticking out past the child's.
//
// A hinge may also name a `helper` bone, which turns half as far as the
// child. The ring at the joint then rides the helper alone and keeps its
// size, and each neighbouring ring blends two bones only half the bend apart,
// so a deep knee or elbow no longer collapses.
//
// joints: [{ x, y, z, dx, dy, dz, radius, ownIsChild, other, helper?, crease? }]
// Several joints multiply: each takes its share of what the earlier ones left
// to the part's own bone.

export function jointWeights(own, joints) {
  return p => {
    const out = [];
    let mine = 1;
    for (const j of joints) {
      const along = (p.x - j.x) * j.dx + (p.y - j.y) * j.dy + (p.z - j.z) * j.dz;   // > 0 on the child's side
      let r = j.radius;
      if (j.crease) {
        const cx = p.x - j.x, cz = p.z - j.z, len = Math.hypot(cx, cz) || 1;
        const facing = (cx * j.crease.x + cz * j.crease.z) / len;
        // Narrow on the fold side, full width on the outside, with a wide
        // transition around the limb so neighbouring vertices stay close.
        r += (j.crease.radius - r) * smoothstep(-0.6, 0.9, facing);
      }
      const child = along <= -r ? 0 : along >= r ? 1 : smoothstep(-r, r, along);
      const keep = j.ownIsChild ? child : 1 - child;
      if (keep >= 1) continue;
      if (j.helper === undefined) {
        out.push([j.other, mine * (1 - keep)]);
        mine *= keep;
      } else {
        const far = Math.max(0, 1 - 2 * keep), near = Math.max(0, 2 * keep - 1);
        out.push([j.other, mine * far], [j.helper, mine * (1 - far - near)]);
        mine *= near;
      }
    }
    out.push([own, mine]);
    return out;
  };
}

// Spreads a share over a chain of bones by how far along a bind-space segment
// the point lies: bones = [[bone, t], ...] with t rising from 0 at `a` to 1 at
// `b`; between two entries the share passes linearly from one to the next.
export function chainWeights(a, b, bones) {
  const ax = b.x - a.x, ay = b.y - a.y, az = b.z - a.z, len2 = ax * ax + ay * ay + az * az;
  return (p, share, out) => {
    const t = ((p.x - a.x) * ax + (p.y - a.y) * ay + (p.z - a.z) * az) / len2;
    let k = 0;
    while (k < bones.length - 1 && t > bones[k + 1][1]) k++;
    if (k === bones.length - 1 || t <= bones[k][1]) { out.push([bones[k][0], share]); return out; }
    const u = (t - bones[k][1]) / (bones[k + 1][1] - bones[k][1]);
    out.push([bones[k][0], share * (1 - u)], [bones[k + 1][0], share * u]);
    return out;
  };
}

// ---------------------------------------------------------------------------
// Material patch: skins position and normal from the bone texture and takes
// roughness, metalness and sheen per vertex (the body merges cloth, skin,
// rubber and metal into one draw call). With a detail map (a texture array of
// tiling micro-surfaces: mesh weave, stretch knit, skin, rib knit, grain) each
// part also picks a layer, which bends the normal and varies the roughness
// and the shade in the creases of the weave. With a fold map (folds.js) the
// cloth also takes its folds: a normal and a shade in the creases, looked up
// at each vertex's place in that map. `material.userData.athDetail = false`
// (and needsUpdate) compiles the patch without either: the lowest tier.

// The colour, depth and distance programs all skin with this.
const skinHeader = stride => `
attribute vec4 athBones;
attribute vec3 athWeights;
uniform highp sampler2D athBoneTexture;
mat4 athBone(float index) {
  int bone = int(index + 0.5), x = (bone % ${stride}) * 4, y = bone / ${stride};
  return mat4(
    texelFetch(athBoneTexture, ivec2(x, y), 0),
    texelFetch(athBoneTexture, ivec2(x + 1, y), 0),
    texelFetch(athBoneTexture, ivec2(x + 2, y), 0),
    texelFetch(athBoneTexture, ivec2(x + 3, y), 0));
}
mat4 athSkin() {
  mat4 m = athBone(athBones.x) * (1.0 - athWeights.x - athWeights.y - athWeights.z);
  if (athWeights.x > 0.0) m += athBone(athBones.y) * athWeights.x;
  if (athWeights.y > 0.0) m += athBone(athBones.z) * athWeights.y;
  if (athWeights.z > 0.0) m += athBone(athBones.w) * athWeights.z;
  return m;
}
`;

const SURFACE_HEADER = `
attribute vec4 athSurface;
attribute vec4 athDetail;
attribute vec2 athFold;
varying vec4 vAthSurface;
varying vec4 vAthDetail;
varying vec2 vAthFold;
`;

const FRAGMENT_HEADER = `
varying vec4 vAthSurface;
varying vec4 vAthDetail;
uniform vec3 athFill;
uniform vec3 athBounce;
uniform vec3 athRim;
uniform float athBackRim;
// What the light a surface throws back is multiplied by: dyed cloth tints it.
vec3 athGloss = vec3(1.0);
varying vec2 vAthFold;
// Each direct light that stands behind a player, as the camera sees him,
// catches his edges: a rim on the side the light comes from (a warm outline
// against a low sun, the lamp banks behind the play at night). Cloth with a
// sheen already glows at those angles, so it takes a little less.
void athBacklight(const in IncidentLight directLight, const in vec3 n, const in vec3 v, inout ReflectedLight reflectedLight) {
  float back = saturate(dot(directLight.direction, -v));
  float edge = 1.0 - saturate(dot(n, v));
  float wrap = saturate(dot(n, directLight.direction) + 0.35);
  reflectedLight.directSpecular += directLight.color * athGloss * (athBackRim * (1.0 - vAthSurface.z) * back * back * edge * edge * edge * wrap);
}
#ifdef ATH_DETAIL
uniform mediump sampler2DArray athDetailMap;
#endif
#ifdef ATH_FOLDS
uniform sampler2D athFoldMap;
#endif
#ifdef ATH_WEAR
uniform mediump sampler3D athStainMap;
varying vec4 vAthWear;
varying vec3 vAthBind;
#endif
#ifdef ATH_FADE
varying float vAthFade;
#endif
`;

// The detail layer's blue channel varies the roughness; its alpha darkens the
// creases of the weave.
const ROUGHNESS = `
roughnessFactor = vAthSurface.x;
#ifdef ATH_DETAIL
vec4 athGrain = texture(athDetailMap, vec3(vAthDetail.xy, floor(vAthDetail.z + 0.5)));
roughnessFactor = clamp(roughnessFactor + (athGrain.b - 0.5) * 0.6 * vAthDetail.w, 0.04, 1.0);
diffuseColor.rgb *= 1.0 + (athGrain.a - 0.5) * 1.2 * vAthDetail.w;
#endif
#ifdef ATH_FOLDS
// Parts with no place in the fold map carry a negative one.
vec4 athFolds = mix(vec4(0.5, 0.5, 1.0, 1.0), texture2D(athFoldMap, max(vAthFold, 0.0)), step(0.0, vAthFold.x));
diffuseColor.rgb *= 0.7 + 0.3 * athFolds.b;
#endif
`;

// Wear (wear.js): each athlete's sixteen numbers sit in the last matrix of his
// row of the bone texture. The vertex shader picks the region of the uniform a
// point belongs to from its bone and its place and facing in the bind pose
// (front +z, his left +x, feet at y = 0) and passes on how worn it is.
const wearHeader = stride => `
#ifdef ATH_WEAR
varying vec4 vAthWear;
varying vec3 vAthBind;
// w0: knees and thighs (left, right); w1: seat, hips (left, right), gloves;
// w2: jersey front and back, elbows (left, right).
float athWearAt(int b, vec3 p, vec3 n, float knee, vec4 w0, vec4 w1, vec4 w2) {
  float left = step(0.0, p.x), front = 0.3 + 0.7 * smoothstep(-0.2, 0.6, n.z), back = smoothstep(-0.2, 0.6, -n.z);
  vec2 side = vec2(left, 1.0 - left);
  if (b == 12 || b == 15 || b >= 36) return w1.w;
  if (b == 35) return 0.0;     // the towel
  // The jersey: the belly takes the turf most, the shoulders least.
  if (b == 1 || b == 2 || (b >= 17 && b <= 22)) return (w2.x * smoothstep(-0.2, 0.6, n.z) + w2.y * back) * (b == 1 ? 1.0 : b == 2 ? 0.65 : 0.3);
  if (b == 0) return mix(dot(w0.zw, side) * front * 0.7 + w1.x * back, dot(w1.yz, side), smoothstep(0.35, 0.75, abs(n.x)));
  if (b == 4 || b == 7 || b == 5 || b == 8 || b == 33 || b == 34) {
    float k = 1.0 - smoothstep(0.07, 0.2, abs(p.y - knee)), thigh = (b == 4 || b == 7) ? 1.0 - k : 0.0;
    return dot(w0.xy, side) * k * front + thigh * (dot(w0.zw, side) * front + w1.x * 0.4 * back);
  }
  float elbow = dot(w2.zw, side);
  if (b == 26 || b == 30) return elbow;
  if (b == 11 || b == 14) return elbow * 0.6;
  if (b == 25 || b == 27 || b == 29 || b == 31) return elbow * 0.4;
  if (b == 10 || b == 13 || b == 28 || b == 32) return elbow * 0.15;
  return 0.0;
}
#endif
#ifdef ATH_FADE
varying float vAthFade;
#endif
#define ATH_STRIDE ${stride}
`;
const WEAR_VERTEX = `
#ifdef ATH_FADE
{
  int athId = int(athBones.x + 0.5), athRow = athId / ATH_STRIDE;
  vAthFade = texelFetch(athBoneTexture, ivec2((ATH_STRIDE - 1) * 4 + 3, athRow), 0).w;
}
#endif
#ifdef ATH_WEAR
{
  int athId = int(athBones.x + 0.5), athRow = athId / ATH_STRIDE, athX = (ATH_STRIDE - 1) * 4;
  vec4 athW0 = texelFetch(athBoneTexture, ivec2(athX, athRow), 0), athW1 = texelFetch(athBoneTexture, ivec2(athX + 1, athRow), 0);
  vec4 athW2 = texelFetch(athBoneTexture, ivec2(athX + 2, athRow), 0), athW3 = texelFetch(athBoneTexture, ivec2(athX + 3, athRow), 0);
  vAthWear = vec4(athWearAt(athId - athRow * ATH_STRIDE, position, normal, athW3.z, athW0, athW1, athW2), athW3.xy, 0.0);
  // Each man's stains fall on another part of the noise.
  vAthBind = position + fract(vec3(0.618, 0.382, 0.271) * float(athRow)) * 4.0;
}
#endif
`;

// A man changing level of detail (athletes.js) is drawn by both levels for a
// moment, each keeping its share of a 4x4 ordered dither: the reduced level
// the pixels under his fade (0 to 1), the full level the rest.
const FADE = `
#ifdef ATH_FADE
{
  const float athBayer[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
  ivec2 athPx = ivec2(gl_FragCoord.xy) & 3;
  bool athLow = (athBayer[athPx.y * 4 + athPx.x] + 0.5) / 16.0 < vAthFade;
  #ifdef ATH_FADE_LOW
  if (!athLow) discard;
  #else
  if (athLow) discard;
  #endif
}
#endif
`;

// The stain: grass green to mud brown (vAthWear.y), darkening light cloth and
// dulling dark cloth, matte where it lies; streaked along the body, the way
// a slide on the turf drags it, and lighter on skin. Sweat makes the skin
// shine.
const STAIN = `
#ifdef ATH_WEAR
float athStain = 0.0;
{
  vec2 athN = texture(athStainMap, vAthBind * vec3(2.6, 1.2, 2.6)).rg;
  float athSkin = step(abs(vAthDetail.z - 3.0), 0.5);
  athStain = smoothstep(athN.r * 0.85 + 0.1, athN.r * 0.85 + 0.38, vAthWear.x) * (0.3 + 0.7 * athN.g) * (1.0 - 0.5 * athSkin);
  vec3 athTint = mix(vec3(0.6, 0.7, 0.36), vec3(0.62, 0.5, 0.38), vAthWear.y);
  vec3 athDirt = mix(vec3(0.07, 0.09, 0.025), vec3(0.1, 0.07, 0.04), vAthWear.y);
  diffuseColor.rgb = mix(diffuseColor.rgb, mix(diffuseColor.rgb * athTint, athDirt, 0.15), athStain);
  roughnessFactor = mix(roughnessFactor, 0.95, athStain);
  roughnessFactor *= 1.0 - 0.35 * vAthWear.z * athSkin;
}
#endif
`;

// Tangent frame from screen-space derivatives of the detail uv (no tangent
// attribute), as three.js does for its own normal maps.
const NORMAL = `
#ifdef ATH_DETAIL
{
  vec3 athQ0 = dFdx(-vViewPosition), athQ1 = dFdy(-vViewPosition);
  vec2 athS = dFdx(vAthDetail.xy), athT = dFdy(vAthDetail.xy);
  vec3 athQ1p = cross(athQ1, normal), athQ0p = cross(normal, athQ0);
  vec3 athTan = athQ1p * athS.x + athQ0p * athT.x, athBit = athQ1p * athS.y + athQ0p * athT.y;
  float athDet = max(dot(athTan, athTan), dot(athBit, athBit));
  vec2 athXY = (athGrain.xy * 2.0 - 1.0) * vAthDetail.w * (athDet == 0.0 ? 0.0 : inversesqrt(athDet));
  normal = normalize(normal + athTan * athXY.x + athBit * athXY.y);
}
#endif
#ifdef ATH_FOLDS
{
  vec3 athQ0 = dFdx(-vViewPosition), athQ1 = dFdy(-vViewPosition);
  vec2 athS = dFdx(vAthFold), athT = dFdy(vAthFold);
  vec3 athQ1p = cross(athQ1, normal), athQ0p = cross(normal, athQ0);
  vec3 athTan = athQ1p * athS.x + athQ0p * athT.x, athBit = athQ1p * athS.y + athQ0p * athT.y;
  // The map holds slopes in yards per yard, and its two axes are drawn at
  // different scales (a jersey's chest is wider than it is tall): each
  // direction is brought to unit length by itself.
  float athTT = dot(athTan, athTan), athBB = dot(athBit, athBit);
  vec2 athXY = athFolds.xy * 2.0 - 1.0;
  athXY /= sqrt(max(1.0 - dot(athXY, athXY), 0.1));
  if (athTT > 0.0 && athBB > 0.0) normal = normalize(normal + athTan * (athXY.x * inversesqrt(athTT)) + athBit * (athXY.y * inversesqrt(athBB)));
}
#endif
`;

// The players' own light, on top of the scene's: an outdoor scene lit by one
// sun leaves the shadow side of a body near black, where a real one is filled
// by the whole sky above and by the light off the grass below. A rim along
// the edges that face away from the camera keeps a dark jersey apart from a
// dark background. Shared by every athlete material; setCharacterLight sets
// it for the lighting preset.
const CHARACTER_LIGHT = { athFill: { value: new THREE.Color(0, 0, 0) }, athBounce: { value: new THREE.Color(0, 0, 0) }, athRim: { value: new THREE.Color(0, 0, 0) }, athBackRim: { value: 0 } };
const LIGHT = `
{
  vec3 athUp = inverseTransformDirection(normal, viewMatrix);
  reflectedLight.indirectDiffuse += mix(athBounce, athFill, athUp.y * 0.5 + 0.5) * BRDF_Lambert(material.diffuseColor);
  float athEdge = 1.0 - saturate(dot(normal, normalize(vViewPosition)));
  reflectedLight.indirectSpecular += athRim * athGloss * athEdge * athEdge * athEdge * (0.3 + 0.7 * saturate(athUp.y + 0.6));
}
`;

// Baked occlusion (vAthSurface.w, the share of the sky a point sees) dims the
// light that comes from all round: the sky fill and the bounce, the
// environment's reflections, the cloth's sheen and the rim. That glow left in
// the armpits, between the legs and behind the knees is what makes a body
// read as plastic. The sun is dimmed only a little (the crease's own shadow,
// finer than the shadow map): it still lights a fold in the cloth's colour.
const OCCLUSION = `
{
  float athAO = vAthSurface.w;
  reflectedLight.indirectDiffuse *= athAO;
  // (three's computeSpecularOcclusion comes to the same for every athlete
  // surface: the cloth and skin are too rough for it to differ from the
  // plain product, the glossy shell sees the whole sky; and it costs a pow
  // and an exp2 a pixel.)
  reflectedLight.indirectSpecular *= athAO;
  reflectedLight.directDiffuse *= mix(1.0, athAO, 0.45);
  reflectedLight.directSpecular *= athAO;
  #ifdef USE_SHEEN
  sheenSpecularIndirect *= athAO;
  sheenSpecularDirect *= athAO;
  #endif
  #ifdef USE_CLEARCOAT
  clearcoatSpecularIndirect *= athAO;
  #endif
}
`;

// The sheen (the soft glow of cloth at grazing angles) takes the cloth's own
// colour, so a navy or red jersey does not wear a whitish edge; white stays
// white. So, in part, does what the threads mirror: a navy jersey against a
// low red sun turned brown, and red trousers under the lamp banks pink.
const SHEEN = `
{
vec3 athHue = diffuseColor.rgb / max(max(diffuseColor.r, diffuseColor.g), max(diffuseColor.b, 1e-3));
float athDyed = 1.0 - min(athHue.r, min(athHue.g, athHue.b));
athGloss = mix(vec3(1.0), (0.75 - 0.3 * athDyed) * mix(vec3(1.0), athHue, 0.92), smoothstep(0.1, 0.17, vAthSurface.z));
material.specularColor *= athGloss;
#ifdef USE_SHEEN
material.sheenColor *= vAthSurface.z * mix(vec3(1.0), athHue, 0.92);
#ifdef ATH_WEAR
material.sheenColor *= 1.0 - 0.7 * athStain;
#endif
#endif
}
`;

// A helmet's glints stay steady: where the shell curves fast across a pixel
// (a small or distant helmet) its clear coat and paint are made rougher by
// how much the normal turns within that pixel, so the sun's highlight is a
// small spot that blooms the same every frame, not a one-pixel star that
// twinkles as the head bobs.
const GLINT = `
#ifdef USE_CLEARCOAT
{
  vec3 athDx = dFdx(nonPerturbedNormal), athDy = dFdy(nonPerturbedNormal);
  float athSpread = min(2.0 * (dot(athDx, athDx) + dot(athDy, athDy)), 0.18);
  material.clearcoatRoughness = min(sqrt(sqrt(pow4(material.clearcoatRoughness) + athSpread)), 1.0);
  material.roughness = min(sqrt(sqrt(pow4(material.roughness) + athSpread)), 1.0);
}
#endif
`;

// light: { fill, bounce, rim }, each [colour, strength], and backRim, the
// strength of the rim the real lights draw (athBacklight); null turns it off.
// The rim that only follows the camera is kept at half the preset's strength:
// the outline mostly comes from where the lights really are.
export function setCharacterLight(light) {
  for (const [key, name, k] of [['fill', 'athFill', 1], ['bounce', 'athBounce', 1], ['rim', 'athRim', 0.5]]) {
    const value = CHARACTER_LIGHT[name].value;
    if (light?.[key]) value.set(light[key][0]).multiplyScalar(light[key][1] * k); else value.setScalar(0);
  }
  CHARACTER_LIGHT.athBackRim.value = light ? light.backRim ?? 0.25 : 0;
}

// What moves by itself says so in the alpha it writes (0; the still world
// writes 1): the camera motion blur leaves those pixels alone, so a runner the
// camera tracks stays sharp over streaking grass (env/post.js). Opaque
// surfaces only: nothing reads the alpha but that pass.
const MOVING = '#include <dithering_fragment>\ngl_FragColor.a = 0.0;';

// Every injection must find its place in three's shader, or the change would
// be lost silently: a missing chunk throws.
function patch(source, search, replacement, all = false) {
  if (!source.includes(search)) throw new Error('Athlete shader chunk not found: ' + search);
  return all ? source.replaceAll(search, replacement) : source.replace(search, replacement);
}

// Every direct light's shading in three's lights_fragment_begin.
const RE_DIRECT = 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';

// For a material that is not skinned (the ball).
export function markMoving(material) {
  material.onBeforeCompile = shader => {
    shader.fragmentShader = patch(shader.fragmentShader, '#include <dithering_fragment>', MOVING);
    // In the stadium the roof's shadow falls on the ball as on whoever carries it.
    applyBowlShade(shader);
  };
  material.customProgramCacheKey = () => 'moving-' + material.type;
  return material;
}

// boneTexture: BoneTexture.texture (it carries the stride of its rows).
// fade: 'full' or 'low' compiles the cross-fade variant of that level.
export function skinMaterial(material, boneTexture, { depth = false, detailMap = null, foldMap = null, stainMap = null, fade = null } = {}) {
  const detailed = () => !!detailMap && material.userData.athDetail !== false;
  const folded = () => !!foldMap && material.userData.athDetail !== false;
  const worn = () => !!stainMap && detailed();
  const stride = boneTexture.userData.stride, header = skinHeader(stride);
  material.onBeforeCompile = shader => {
    shader.uniforms.athBoneTexture = { value: boneTexture };
    if (depth) {
      shader.vertexShader = patch(patch(shader.vertexShader, '#include <common>', '#include <common>\n' + header),
        '#include <begin_vertex>', 'mat4 athM = athSkin();\nvec3 transformed = (athM * vec4(position, 1.0)).xyz;');
      return;
    }
    // Always present: three.js keeps one uniforms object per material, the
    // last compiled program's, so a program compiled with the detail layer
    // and reused after a plain one would otherwise never get its texture.
    if (detailMap) shader.uniforms.athDetailMap = { value: detailMap };
    if (foldMap) shader.uniforms.athFoldMap = { value: foldMap };
    if (stainMap) shader.uniforms.athStainMap = { value: stainMap };
    Object.assign(shader.uniforms, CHARACTER_LIGHT);
    let vertex = shader.vertexShader, fragment = shader.fragmentShader;
    vertex = patch(vertex, '#include <common>', '#include <common>\n' + header + SURFACE_HEADER + wearHeader(stride));
    vertex = patch(vertex, '#include <beginnormal_vertex>', 'mat4 athM = athSkin();\nvec3 objectNormal = normalize(mat3(athM) * normal);');
    vertex = patch(vertex, '#include <begin_vertex>', 'vec3 transformed = (athM * vec4(position, 1.0)).xyz;\nvAthSurface = athSurface;\nvAthDetail = athDetail;\nvAthFold = athFold;\n' + WEAR_VERTEX);
    fragment = patch(fragment, '#include <common>', '#include <common>\n' + FRAGMENT_HEADER);
    if (fade) fragment = patch(fragment, '#include <clipping_planes_fragment>', FADE + '#include <clipping_planes_fragment>');
    fragment = patch(fragment, '#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n' + ROUGHNESS + STAIN);
    fragment = patch(fragment, '#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = vAthSurface.y;');
    fragment = patch(fragment, '#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + NORMAL);
    fragment = patch(fragment, '#include <lights_fragment_end>', '#include <lights_fragment_end>\n' + LIGHT);
    fragment = patch(fragment, '#include <aomap_fragment>', '#include <aomap_fragment>\n' + OCCLUSION);
    fragment = patch(fragment, '#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n' + SHEEN + GLINT);
    // With the weave layers (Balanced and up) the jersey atlas is read half a
    // mip sharper: numerals and nameplates stay legible a fifth further out.
    if (detailed()) fragment = patch(fragment, '#include <map_fragment>', patch(THREE.ShaderChunk.map_fragment, 'texture2D( map, vMapUv )', 'texture( map, vMapUv, -0.5 )'));
    fragment = patch(fragment, '#include <dithering_fragment>', MOVING);
    const fading = fade ? '#define ATH_FADE\n' + (fade === 'low' ? '#define ATH_FADE_LOW\n' : '') : '';
    shader.vertexShader = (worn() ? '#define ATH_WEAR\n' : '') + fading + vertex;
    shader.fragmentShader = (detailed() ? '#define ATH_DETAIL\n' : '') + (folded() ? '#define ATH_FOLDS\n' : '') + (worn() ? '#define ATH_WEAR\n' : '') + fading + fragment;
    // In the stadium the roof's shadow falls on the players too.
    applyBowlShade(shader);
    // Then each direct light, the bowl's shade and the shadows already in its
    // colour, also draws its backlight rim.
    let lit = shader.fragmentShader;
    if (lit.includes('#include <lights_fragment_begin>')) lit = lit.replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin);
    shader.fragmentShader = patch(lit, RE_DIRECT, RE_DIRECT + '\n\t\tathBacklight( directLight, geometryNormal, geometryViewDir, reflectedLight );', true);
  };
  material.customProgramCacheKey = () => 'athlete-skin-9-' + stride + '-' + material.type + (depth ? '-depth' : (detailed() ? '-detail' : '') + (folded() ? '-folds' : '') + (worn() ? '-wear' : '') + (fade ? '-fade-' + fade : ''));
  return material;
}

// A merged, skinned mesh ready for the scene, with shadow materials that skin
// the same way.
export function skinnedMesh(geometry, material, boneTexture, name, detailMap = null, foldMap = null, stainMap = null) {
  const mesh = new THREE.Mesh(geometry, skinMaterial(material, boneTexture, { detailMap, foldMap, stainMap }));
  mesh.name = name;
  mesh.frustumCulled = false;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;
  mesh.customDepthMaterial = skinMaterial(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }), boneTexture, { depth: true });
  mesh.customDistanceMaterial = skinMaterial(new THREE.MeshDistanceMaterial(), boneTexture, { depth: true });
  return mesh;
}

// Linear colour from a CSS colour string, for baking into vertex colours.
export function linearColor(css) {
  return _c.set(css).clone();
}
