import * as THREE from '../../vendor/three.module.js';
import { makeRandom, mergeGeometries, patchShader, sceneZ } from './common.js';
import { LAYOUT } from './facility.js';
import { BOWL, BOWL_PARS } from './bowl.js';
import { ATLAS, SPECIES } from './treeatlas.js';

// The trees round the practice facility: the belts beyond the fences, the
// undergrowth along their edges, and the woods on the hills behind. Every
// tree is one upright card that turns to face the camera, two triangles, and
// what is on it is a picture of a grown tree with its own shadows in it
// (scripts/bake-trees.mjs). The picture holds light, not colour: how much sun
// each leaf gets with the sun behind the camera and 120 degrees to either
// side, and how much sky. The vertex shader blends the three for where the
// sun really is, seen from here; the leaves' colour, the light and the baked
// shadow of the neighbours (env/venueshadow.js) come in here. So a crown has
// bright clumps and dark gaps on the proper sides at noon and at golden hour,
// for the price of two texture reads.

// Props levels (Environment.setQuality), each with more trees than the last.
export const TREE_LEVELS = 3;

const WOODS = ['oak', 'oak2', 'maple', 'linden', 'ash', 'ash', 'oak', 'maple', 'linden', 'oak2', 'poplar', 'spruce', 'pine'];
const DEEP = ['oak', 'oak2', 'maple', 'linden', 'ash', 'spruce', 'maple', 'linden', 'oak', 'oak2', 'pine'];
// Along the edges: low crowns mostly, among them young trees of the wood.
const EDGES = ['edge', 'edge2', 'edge2', 'oak2', 'maple', 'linden', 'ash', 'oak2', 'spruce', 'poplar'];
const CONIFERS = new Set(['spruce', 'pine']);

const inFieldhouse = site => {
  const H = LAYOUT.fieldhouse;
  return site.x > H.west - 7 && site.x < H.east + 7 && site.z > H.south - 7 && site.z < H.north + 7;
};

// The edges of the belts that face the fields: low-crowned trees and
// undergrowth, so a belt ends in a wall of leaves rather than a row of trunks
// standing on a bright lawn. The brush stands a little in front.
function edgeSites(random) {
  const sites = [], F = LAYOUT.fence;
  const edge = (x0, z0, x1, z1, step, out) => {
    const length = Math.hypot(x1 - x0, z1 - z0);
    for (let d = random() * step; d < length; d += step * (0.55 + random() * 0.9)) {
      const t = d / length, brush = random() < 0.52, back = (brush ? 0 : 2) + random() * 4;
      const site = { edge: true, x: x0 + (x1 - x0) * t + out[0] * back, z: z0 + (z1 - z0) * t + out[1] * back, kind: brush ? (random() < 0.5 ? 'brush' : 'brush2') : EDGES[Math.floor(random() * EDGES.length)], scale: brush ? 0.6 + random() * 0.7 : 0.7 + random() * 0.6 };
      if (!brush && !site.kind.startsWith('edge')) site.scale *= 0.72;
      if (!inFieldhouse(site)) sites.push(site);
    }
  };
  edge(-150, F.north + 9, 190, F.north + 9, 3.6, [0, 1]);         // south face of the north belt
  edge(F.west - 11, -78, F.west - 11, F.north + 9, 3.6, [-1, 0]); // east face of the west belt
  edge(F.east + 13, -28, F.east + 13, F.north + 9, 4.6, [1, 0]);  // west face of the east belt
  return sites;
}

// Positions of trees (simulation coordinates) in belts around the facility.
function beltSites(random) {
  const sites = [], F = LAYOUT.fence;
  // Trees grow in clumps, a clump mostly of one kind: pick clump centres in
  // the belt, then scatter round them.
  const belt = (x0, x1, z0, z1, count, scale = 1) => {
    let placed = 0;
    while (placed < count) {
      const cx = x0 + random() * (x1 - x0), cz = z0 + random() * (z1 - z0), own = WOODS[Math.floor(random() * WOODS.length)];
      const clump = 3 + Math.floor(random() * 9);
      for (let k = 0; k < clump && placed < count; k++, placed++) {
        const kind = random() < 0.6 ? own : WOODS[Math.floor(random() * WOODS.length)];
        // Now and then one stands well above the canopy, or is still young.
        const size = random(), grown = size > 0.93 ? 1.28 : size < 0.14 ? 0.62 : 0.8 + 0.34 * random();
        sites.push({ x: cx + (random() - 0.5) * 18, z: cz + (random() - 0.5) * 13, kind, scale: scale * grown });
      }
    }
  };
  belt(-150, 190, F.north + 10, F.north + 62, 330);       // behind the far end zone
  belt(F.west - 80, F.west - 13, -80, F.north + 30, 190); // west
  belt(F.east + 15, F.east + 72, -30, F.north + 30, 170); // east, beyond the second field
  belt(-70, 45, -78, -52, 60, 1.25);                      // tall trees right behind the team building
  belt(-130, 36, -110, -54, 80);                          // behind the team building
  belt(108, 190, -110, -50, 50);
  return sites.filter(site => !inFieldhouse(site));
}

// The woods beyond, in broken rings out to the hills round the site; `ground`
// is the terrain's height at an offset from `centre` (scene axes). [distance,
// yards between trees, share of the ring that is wooded].
const RINGS = [[238, 6, 0.9], [252, 7, 0.85], [272, 8, 0.8], [300, 9, 0.72], [345, 10, 0.62], [400, 11, 0.66], [455, 12, 0.7], [520, 12, 0.8], [590, 12, 0.9], [650, 13, 1]];
function ringSites(random, centre, ground) {
  const sites = [];
  RINGS.forEach(([radius, step, wooded], ring) => {
    const count = Math.floor(Math.PI * 2 * radius / step);
    for (let i = 0; i < count; i++) {
      const a = (i + random() * 0.9) / count * Math.PI * 2, r = radius + (random() - 0.5) * step * 2.6;
      // Woods and clearings, a few to the ring, not the same ones in every ring.
      const cover = 0.5 + 0.28 * Math.sin(a * 3 + ring * 1.7) + 0.22 * Math.sin(a * 7 + ring * 2.9);
      if (cover > wooded + 0.12 * (random() - 0.5)) continue;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const kind = DEEP[Math.floor(random() * DEEP.length)];
      sites.push({ x: centre.x + x, z: centre.z - z, y: ground(x, z) - 0.6, kind, scale: (0.8 + 0.45 * random()) * (radius > 440 ? 1.15 : 1), far: true });
    }
  });
  return sites;
}

// The light on the leaves, shared by every tree: direction to the sun (world
// axes) and its colour x intensity (none at night, when the "sun" is a pole
// bank); the sky's; the time for the wind; at night, the floodlit field's own
// light on the nearest crowns, and the ground it comes from.
const LIGHT = {
  treeSun: { value: new THREE.Vector3(0, 1, 0) }, treeSunColor: { value: new THREE.Color(0, 0, 0) },
  treeSky: { value: new THREE.Color(0, 0, 0) }, treeTime: { value: 0 },
  treeSpill: { value: new THREE.Color(0, 0, 0) }, treeSpillArea: { value: new THREE.Vector4(-36, -126, 36, 6) },
};

const VERTEX_PARS = /* glsl */`
attribute vec4 treeFoot;    // where it stands, and its phase in the wind
attribute vec4 treeSize;    // half its card's width (negative: mirrored), height, how shut in it stands, crown radius
attribute vec4 treeCell;    // its cell of the atlas: u, v of the top left, and size
attribute vec3 treeTint;
uniform vec3 treeSun;
uniform float treeTime;
uniform vec4 treeSpillArea;
varying vec2 vTreeUv;
varying vec4 vTreeTint;     // and how shut in
varying vec3 vTreeSuns;     // the share of each baked sun
varying vec4 vTreeGlow;     // the same for the light off the field, and its strength
varying vec4 vTreeAt;
varying float vTreeSide;       // crown radius along the way to the sun; height above the foot; the sun behind it
// How much each baked sun (0, 120 and -120 degrees round from the camera's
// back) stands in for one whose level direction is l.
vec3 treeLobes(vec2 l, vec2 front, vec2 right) {
  float c = dot(l, front), s = dot(l, right);
  vec3 w = max(vec3(0.0), vec3(1.0 + 2.0 * c, 1.0 - c + 1.7320508 * s, 1.0 - c - 1.7320508 * s));
  if (treeSize.x < 0.0) w = w.xzy;
  return w / (w.x + w.y + w.z);
}
`;

const VERTEX = /* glsl */`
  vec2 treeFront = cameraPosition.xz - treeFoot.xz;
  float treeFar = max(length(treeFront), 0.001);
  treeFront /= treeFar;
  vec2 treeRight = vec2(treeFront.y, -treeFront.x);
  // The wind leans the whole crown a little, one after another.
  float treeSway = position.y * position.y * treeSize.y * 0.006 * (sin(treeTime * 0.8 + treeFoot.w) + 0.5 * sin(treeTime * 2.1 + treeFoot.w * 3.0));
  float treeAcross = position.x * abs(treeSize.x) + treeSway;
  vec3 transformed = vec3(treeFoot.x + treeRight.x * treeAcross, treeFoot.y + position.y * treeSize.y, treeFoot.z + treeRight.y * treeAcross);
  vTreeUv = treeCell.xy + vec2(0.5 + 0.5 * position.x * sign(treeSize.x), 1.0 - position.y) * treeCell.zw;
  vTreeTint = vec4(treeTint, treeSize.z);
  vec2 treeSunward = normalize(treeSun.xz + vec2(1e-5));
  vTreeSuns = treeLobes(treeSunward, treeFront, treeRight);
  vec2 treeToField = clamp(treeFoot.xz, treeSpillArea.xy, treeSpillArea.zw) - treeFoot.xz;
  float treeOff = length(treeToField);
  vTreeGlow = vec4(treeLobes(treeToField / max(treeOff, 1e-3), treeFront, treeRight), 1.0 / (1.0 + treeOff * treeOff / 900.0));
  // The banks point down: a crown's top stands above most of their light.
  vTreeGlow.a *= mix(1.3, 0.22, smoothstep(1.0, 17.0, position.y * treeSize.y));
  vTreeAt = vec4(treeSize.w, position.y, max(0.0, -dot(treeSunward, treeFront)), dot(treeRight, treeSunward));
  vTreeSide = position.x * abs(treeSize.x);
`;

const FRAGMENT_PARS = /* glsl */`
uniform sampler2D treeLight;
uniform sampler2D treeForm;
uniform vec3 treeSun;
uniform vec3 treeSunColor;
uniform vec3 treeSky;
uniform vec3 treeSpill;
varying vec2 vTreeUv;
varying vec4 vTreeTint;
varying vec3 vTreeSuns;
varying vec4 vTreeGlow;
varying vec4 vTreeAt;
varying float vTreeSide;
`;

const LIT = /* glsl */`
  // Leaves in the picture's light. The scene's lights are not looped over:
  // there is one sun, and it is in the picture.
  vec3 treeLit = texture2D(treeLight, vTreeUv).rgb * 1.2;
  vec3 treeAt = cameraPosition - vViewPosition * mat3(viewMatrix);
  // In the shade of its neighbours, but not of itself (that is painted).
  // Looked up from where the way to the sun leaves the round of its own
  // crown (short of that its own cards would draw a straight edge through
  // it); leaves let some by.
  float treeOut = sqrt(max(vTreeAt.x * vTreeAt.x - vTreeSide * vTreeSide * (1.0 - vTreeAt.w * vTreeAt.w), 0.0)) - vTreeSide * vTreeAt.w;
  float treeShade = 0.16 + 0.84 * bowlShade(treeAt + treeSun * (treeOut / max(length(treeSun.xz), 0.15)));
  // Deep in the woods little light reaches the foot of a tree.
  float treeOpen = mix(1.0, smoothstep(-0.15, 0.8, vTreeAt.y), vTreeTint.w);
  float treeLeaf = treeForm_.b, treeBare = treeForm_.r * 1.2;
  vec3 treeColor = mix(vec3(0.085, 0.072, 0.058), vTreeTint.rgb, treeLeaf);
  // With the sun behind them the leaves glow yellower.
  vec3 treeGlow = mix(vec3(1.0), vec3(1.22, 1.12, 0.62), vTreeAt.z * treeLeaf);
  reflectedLight.directDiffuse = RECIPROCAL_PI * treeColor * (treeGlow * treeSunColor * (dot(treeLit, vTreeSuns) * treeShade * treeOpen)
    + treeSpill * (dot(treeLit, vTreeGlow.rgb) * vTreeGlow.a));
  reflectedLight.indirectDiffuse = RECIPROCAL_PI * treeColor * treeSky * (treeBare * (0.35 + 0.65 * treeOpen));
`;

// Nothing is drawn until the pictures are there, nor where there is none to
// load (tests).
function atlasTexture(name, manager, ready) {
  const canLoad = typeof document !== 'undefined' && !!document.createElementNS;
  const texture = canLoad ? new THREE.TextureLoader(manager).load(`./art/${name}.png`, ready) : new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
  texture.name = name;
  texture.colorSpace = THREE.NoColorSpace;
  texture.flipY = false;
  texture.magFilter = THREE.LinearFilter; texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  if (!canLoad) texture.needsUpdate = true;
  return texture;
}

export function buildTrees(parent, { manager, centre, ground, onLoad = () => {} } = {}) {
  const random = makeRandom(8123);
  const sites = [...edgeSites(makeRandom(8126)), ...beltSites(random), ...(ground ? ringSites(makeRandom(8127), centre, ground) : [])];
  // Which level first draws a tree; the belts' edges and the far woods are in
  // all of them, so that no level has a bare horizon.
  const pick = makeRandom(8128);
  for (const site of sites) {
    const p = pick();
    site.tier = site.edge || (site.far && pick() < 0.7) ? 0 : p < 0.5 ? 0 : p < 0.8 ? 1 : 2;
    // Clumps stay together: nearer trees are drawn first within a level, so a
    // GPU can skip what they hide.
    site.off = Math.hypot(site.x, site.z - 60);
  }
  sites.sort((a, b) => a.tier - b.tier || a.off - b.off);

  const n = sites.length, foot = new Float32Array(n * 4), size = new Float32Array(n * 4), cell = new Float32Array(n * 4), tint = new Float32Array(n * 3);
  const color = new THREE.Color(), casts = [], castEnds = [];
  sites.forEach((site, i) => {
    const kind = SPECIES[site.kind], scale = site.scale, squat = 0.88 + random() * 0.26, tall = kind.yards * scale / squat ** 0.6, wide = kind.yards * scale * kind.w / kind.h * squat ** 0.6;
    const x = site.x, z = sceneZ(site.z), y = site.y ?? -0.05;
    foot.set([x, y, z, random() * 6.28], i * 4);
    const deep = kind.height > 9.5 ? (site.far ? 0.75 : 0.85) : 0.25;
    size.set([wide / 2 * (random() < 0.5 ? -1 : 1), tall, deep, wide * 0.53], i * 4);
    cell.set([kind.x / ATLAS.width, kind.y / ATLAS.height, kind.w / ATLAS.width, kind.h / ATLAS.height], i * 4);
    // No two of a kind are quite the same green, some stands are lighter, and
    // now and then one is well off the rest: dusky, or already yellowing.
    const odd = random(), warm = odd < 0.12 ? -1.1 : odd > 0.9 ? 1 : random() - 0.5, stand = 0.5 + 0.5 * Math.sin(x * 0.045 + 1.3) * Math.sin(z * 0.038);
    color.set(kind.tint).multiplyScalar((CONIFERS.has(site.kind) ? 0.62 : 0.52) * (0.84 + 0.2 * random() + 0.18 * stand));
    tint.set([color.r * (1 + 0.24 * warm), color.g, color.b * (1 - 0.2 * warm)], i * 3);
    // What it casts into the baked sun shadow: two crossed cards.
    if (!site.far) {
      for (const turn of [0.4, 0.4 + Math.PI / 2]) {
        const card = new THREE.PlaneGeometry(wide, tall), uv = card.attributes.uv;
        card.translate(0, tall / 2, 0).rotateY(turn + i);
        for (let k = 0; k < uv.count; k++) uv.setXY(k, (kind.x + uv.getX(k) * kind.w) / ATLAS.width, (kind.y + (1 - uv.getY(k)) * kind.h) / ATLAS.height);
        casts.push({ geometry: card, matrix: new THREE.Matrix4().makeTranslation(x, y, z) });
      }
    }
    castEnds.push(casts.length * 6);
  });
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  geometry.setAttribute('treeFoot', new THREE.InstancedBufferAttribute(foot, 4));
  geometry.setAttribute('treeSize', new THREE.InstancedBufferAttribute(size, 4));
  geometry.setAttribute('treeCell', new THREE.InstancedBufferAttribute(cell, 4));
  geometry.setAttribute('treeTint', new THREE.InstancedBufferAttribute(tint, 3));
  geometry.instanceCount = n;

  let waiting = 2;
  const ready = () => { if (!--waiting) onLoad(); };
  const light = atlasTexture('trees-sun', manager, ready), form = atlasTexture('trees-form', manager, ready);
  // Lambert only for what the fog reads of it (the sun's colour and direction).
  const material = new THREE.MeshLambertMaterial({ alphaTest: 0.42, alphaToCoverage: true, side: THREE.DoubleSide });
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, LIGHT, BOWL, { treeLight: { value: light }, treeForm: { value: form } });
    shader.vertexShader = VERTEX_PARS + patchShader(shader.vertexShader, [['#include <begin_vertex>', VERTEX]]);
    shader.fragmentShader = patchShader(shader.fragmentShader, [
      ['#include <common>', '#include <common>\n' + FRAGMENT_PARS + BOWL_PARS],
      // The leaves' coverage, first: most of a card is air.
      ['#include <map_fragment>', /* glsl */`
        vec4 treeForm_ = texture2D(treeForm, vTreeUv);
        diffuseColor.a = treeForm_.g;`],
      ['#include <lights_fragment_begin>', LIT],
      ['#include <lights_fragment_maps>', ''],
      ['#include <lights_fragment_end>', ''],
    ]);
  };
  material.customProgramCacheKey = () => 'trees-v8';
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'trees';
  mesh.matrixAutoUpdate = false;
  mesh.frustumCulled = false;
  const shadow = mergeGeometries(casts);
  mesh.userData.caster = {
    geometry: shadow,
    material: new THREE.MeshBasicMaterial({ alphaMap: form, alphaTest: 0.4, side: THREE.DoubleSide, colorWrite: false }),
  };
  parent.add(mesh);
  return {
    mesh,
    count: n,
    // The props level, 0 .. TREE_LEVELS - 1.
    setLevel(level) {
      let k = 0;
      while (k < n && sites[k].tier <= level) k++;
      geometry.instanceCount = k;
      shadow.setDrawRange(0, castEnds[k - 1]);
    },
    // World-space direction to the sun and its colour x intensity (linear),
    // and the light of the whole sky on open ground.
    setSun(direction, sun, intensity, sky) {
      LIGHT.treeSun.value.copy(direction);
      LIGHT.treeSunColor.value.copy(sun).multiplyScalar(intensity);
      LIGHT.treeSky.value.copy(sky);
    },
    // The floodlit field's glow on the nearest crowns (0 by day).
    setSpill(strength) { LIGHT.treeSpill.value.setRGB(0.85, 0.92, 1).multiplyScalar(strength); },
    update(time) { LIGHT.treeTime.value = time; },
  };
}
