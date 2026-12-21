import * as THREE from '../../vendor/three.module.js';
import { KEEP_NORMAL_FRAGMENT, StaticBatch, canvasTexture, makeFbm, makeRandom, mergeGeometries, patchShader, sceneZ, standard } from './common.js';
import { LAYOUT, glowMaterial, palette } from './facility.js';
import { applyBowlShade, bowlShaded } from './bowl.js';
import { CLUB, drawMark, fitText, letteredTexture, lettering } from './club.js';

// Everything beyond the fence: trees, gentle terrain, a distant tree line,
// a parking lot and a few low buildings on the horizon. No city skyline.

export const GROUND_CENTER = { x: 18, z: 60 };   // simulation coordinates
export const GROUND_RADIUS = 232;

// ---------------------------------------------------------------------------
// Trees. Broadleaf crowns are a few overlapping lobes, each a shell of crossed
// leaf-clump cards; conifers are three crossed cards carrying a painted spruce.
// Normals are rounded (they point away from the crown) so a tree lights as one
// volume, vertex colours carry the tint and the darkness inside the crown, and
// the shader adds the glow of sunlight coming through the leaves.

// One atlas: four leaf clumps on the left (2 x 2), two spruces, then four
// whole lobes (2 x 2) for distant crowns.
const ATLAS = { width: 1536, height: 512 };
const cell = (x, y, w, h) => ({ u0: x / ATLAS.width, v0: y / ATLAS.height, u1: (x + w) / ATLAS.width, v1: (y + h) / ATLAS.height });
const CLUMP_UV = [[0, 0], [256, 0], [0, 256], [256, 256]].map(([x, y]) => cell(x, y, 256, 256));
const SPRUCE_UV = [cell(512, 0, 256, 512), cell(768, 0, 256, 512)];
const LOBE_UV = [[1024, 0], [1280, 0], [1024, 256], [1280, 256]].map(([x, y]) => cell(x, y, 256, 256));
const LEAF_MEAN = [96, 128, 62];   // sRGB; also what transparent texels are filled with

function drawClump(c, random, x0, y0, size) {
  // Sub-clusters of leaves with gaps between them, sparser toward the rim.
  const clusters = 13 + Math.floor(random() * 5);
  for (let k = 0; k < clusters; k++) {
    const a = random() * Math.PI * 2, r = Math.sqrt(random()) * size * 0.33;
    const cx = x0 + size / 2 + Math.cos(a) * r, cy = y0 + size / 2 + Math.sin(a) * r * 0.92;
    const spread = size * (0.07 + random() * 0.05), leaves = 70 + Math.floor(random() * 50);
    const tone = 0.8 + random() * 0.3;
    for (let i = 0; i < leaves; i++) {
      const la = random() * Math.PI * 2, lr = Math.sqrt(-2 * Math.log(1 - random() * 0.98)) * spread * 0.62;
      const x = cx + Math.cos(la) * lr, y = cy + Math.sin(la) * lr;
      if (Math.hypot(x - x0 - size / 2, y - y0 - size / 2) > size * 0.47) continue;
      // Lit from above: leaves high in a sub-cluster are lighter.
      const lit = (0.74 + 0.18 * (cy - y) / spread + (random() - 0.5) * 0.3) * tone;
      const v = Math.max(0.42, Math.min(1.3, lit));
      c.fillStyle = `rgb(${Math.round(LEAF_MEAN[0] * v)},${Math.round(LEAF_MEAN[1] * v)},${Math.round(LEAF_MEAN[2] * v * (0.9 + random() * 0.2))})`;
      c.beginPath();
      c.ellipse(x, y, size * (0.012 + random() * 0.016), size * (0.007 + random() * 0.008), random() * Math.PI, 0, Math.PI * 2);
      c.fill();
    }
  }
}

// A whole lobe of a crown in one picture, for trees seen from afar: leaf
// clusters packed into a disc with a ragged rim, lit from above and shaded
// underneath, so three crossed cards read as a solid, rounded mass.
function drawLobe(c, random, x0, y0, size) {
  const clusters = 34 + Math.floor(random() * 8), R = size * 0.45;
  const cx0 = x0 + size / 2, cy0 = y0 + size / 2;
  for (let k = 0; k < clusters; k++) {
    // Lower and inner clusters first; the lit upper rim is painted last.
    const a = random() * Math.PI * 2, r = Math.sqrt(k / clusters) * R * 0.72;
    const cx = cx0 + Math.cos(a) * r, cy = cy0 + Math.sin(a) * r * 0.9;
    const spread = size * (0.07 + random() * 0.04), leaves = 60 + Math.floor(random() * 35);
    const tone = (0.78 + random() * 0.26) * (0.8 + 0.32 * (cy0 - cy) / R);
    for (let i = 0; i < leaves; i++) {
      const la = random() * Math.PI * 2, lr = Math.sqrt(-2 * Math.log(1 - random() * 0.98)) * spread * 0.62;
      const x = cx + Math.cos(la) * lr, y = cy + Math.sin(la) * lr;
      if (Math.hypot(x - cx0, y - cy0) > R) continue;
      const lit = (0.72 + 0.2 * (cy - y) / spread + (random() - 0.5) * 0.3) * tone;
      const v = Math.max(0.36, Math.min(1.3, lit));
      c.fillStyle = `rgb(${Math.round(LEAF_MEAN[0] * v)},${Math.round(LEAF_MEAN[1] * v)},${Math.round(LEAF_MEAN[2] * v * (0.9 + random() * 0.2))})`;
      c.beginPath();
      c.ellipse(x, y, size * (0.011 + random() * 0.014), size * (0.007 + random() * 0.007), random() * Math.PI, 0, Math.PI * 2);
      c.fill();
    }
  }
}

function drawSpruce(c, random, x0, y0, w, h) {
  const cx = x0 + w / 2, top = y0 + h * 0.02, bottom = y0 + h * 0.97;
  const tiers = 15;
  for (let i = 0; i < tiers; i++) {
    const t = i / (tiers - 1);
    const y = top + (bottom - top) * (0.03 + 0.83 * t);
    const half = w * 0.46 * Math.pow(0.08 + 0.92 * t, 0.85) * (0.82 + random() * 0.26);
    const drop = h * (0.06 + 0.05 * t);
    // A tier: boughs fanning out and drooping, each a spray of needle strokes.
    const boughs = 5 + Math.floor(t * 7);
    for (let k = 0; k < boughs; k++) {
      const side = (k / (boughs - 1)) * 2 - 1;
      const bx = cx + side * half * (0.9 + random() * 0.15), by = y + drop * (0.25 + 0.75 * Math.abs(side)) + (random() - 0.5) * drop * 0.3;
      const v = 0.52 + 0.5 * (1 - Math.abs(side) * 0.3) * (0.75 + random() * 0.4) - 0.14 * t;
      for (let n = 0; n < 24; n++) {
        const u = random(), px = cx + (bx - cx) * u, py = y + (by - y) * u * u;
        const tone = Math.max(0.36, v * (0.7 + 0.5 * u));
        c.strokeStyle = `rgb(${Math.round(50 * tone)},${Math.round(80 * tone)},${Math.round(46 * tone)})`;
        c.lineWidth = w * (0.012 + random() * 0.012);
        c.beginPath();
        c.moveTo(px, py);
        c.lineTo(px + side * w * 0.035 + (random() - 0.5) * w * 0.05, py + h * (0.012 + random() * 0.03));
        c.stroke();
      }
    }
  }
}

function leafAtlas() {
  const random = makeRandom(5511);
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS.width;
  canvas.height = ATLAS.height;
  const c = canvas.getContext('2d', { willReadFrequently: true });
  for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]]) drawClump(c, random, i * 256, j * 256, 256);
  drawSpruce(c, random, 512, 0, 256, 512);
  drawSpruce(c, random, 768, 0, 256, 512);
  for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]]) drawLobe(c, random, 1024 + i * 256, j * 256, 256);
  // Transparent texels are black in a canvas; filtered and mip-mapped, that
  // black bleeds into every leaf edge as a dark outline. Give them the mean
  // leaf colour instead (alpha stays 0).
  const image = c.getImageData(0, 0, ATLAS.width, ATLAS.height), data = image.data;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 8) { data[i] = LEAF_MEAN[0]; data[i + 1] = LEAF_MEAN[1]; data[i + 2] = LEAF_MEAN[2]; data[i + 3] = 0; }
  }
  const texture = new THREE.DataTexture(new Uint8Array(data.buffer), ATLAS.width, ATLAS.height, THREE.RGBAFormat);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.flipY = false;   // canvas rows run top to bottom: v = 0 is the top of the atlas
  texture.needsUpdate = true;
  return texture;
}

// A unit card (x and y in -0.5..0.5) showing one atlas cell; v runs down the
// image. The card is cut to the outline of what is painted in its cell (a
// convex polygon, a fan): a square card over a round clump spends a third of
// its pixels on transparent corners, and leaves are where the trees' cost is.
const OCTAGON = (inner => Array.from({ length: 8 }, (_, k) => {
  const a = (k + 0.5) * Math.PI / 4, r = inner / Math.cos(Math.PI / 8);
  return [Math.cos(a) * r, Math.sin(a) * r];
}));
const SPRUCE_OUTLINE = [[-0.18, 0.5], [0.18, 0.5], [0.5, -0.2], [0.5, -0.5], [-0.5, -0.5], [-0.5, -0.2]];
function atlasCard(cell, outline) {
  const position = [], uv = [], normal = [], index = [];
  for (const [x, y] of outline) {
    position.push(x, y, 0);
    normal.push(0, 0, 1);
    uv.push(cell.u0 + (x + 0.5) * (cell.u1 - cell.u0), cell.v0 + (0.5 - y) * (cell.v1 - cell.v0));
  }
  for (let i = 1; i < outline.length - 1; i++) index.push(0, i, i + 1);
  const card = new THREE.BufferGeometry();
  card.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  card.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  card.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  card.setIndex(index);
  return card;
}

const Y_AXIS = new THREE.Vector3(0, 1, 0);

// `far`: the same kinds of tree for the belts no camera comes near: each lobe
// is two crossed cards and a flat one on top showing a whole lobe, about a
// quarter of the cards and half the pixels of a near crown. Trees are the facility's dearest
// pixels, and what they cost is cards drawn over cards.
// `kind` 'edge': a broadleaf at a wood's edge, where the light reaches the
// whole tree and it carries foliage nearly to the ground; 'shrub': one low
// lobe of undergrowth.
function treeGeometry(random, tint, cards, far = false, kind = 'tree') {
  const parts = [];
  const edge = kind === 'edge', shrub = kind === 'shrub';
  const conifer = kind === 'tree' && random() < 0.2;
  const height = shrub ? 1.8 + random() * 1.6 : edge ? 6 + random() * 5 : conifer ? 10 + random() * 10 : 7 + random() * 10;
  const trunkTop = height * (shrub ? 0.1 : edge ? 0.2 + random() * 0.06 : conifer ? 0.3 : 0.42);
  const trunk = new THREE.CylinderGeometry(0.14, 0.27, trunkTop, 6, 1, true);
  trunk.translate(0, trunkTop / 2, 0);
  parts.push({ geometry: trunk, matrix: new THREE.Matrix4(), color: new THREE.Color('#3f372e') });
  const crown = [];   // per card: the centre its normals point away from
  if (conifer) {
    const card = cards.spruce[Math.floor(random() * cards.spruce.length)];
    const width = height * (0.36 + random() * 0.1), tall = height * 0.94, yaw = random() * Math.PI;
    const dark = tint.clone().multiply(new THREE.Color(0.8, 0.9, 0.95));
    for (let k = 0; k < 3; k++) {
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(0, height - tall / 2, 0),
        new THREE.Quaternion().setFromAxisAngle(Y_AXIS, yaw + k * Math.PI / 3),
        new THREE.Vector3(width, tall, 1));
      parts.push({ geometry: card, matrix: m, color: dark });
      crown.push({ centre: new THREE.Vector3(0, height * 0.45, 0), flatten: 0.25, lift: 0.5, count: card.attributes.position.count });
    }
  } else {
    // Two to four lobes: a main crown and smaller ones pushed out to the sides.
    const radius = height * (shrub ? 0.5 : edge ? 0.36 + random() * 0.06 : 0.3 + random() * 0.07);
    const main = new THREE.Vector3(0, height * (shrub ? 0.5 : edge ? 0.56 : 0.59), 0);
    const lobes = [{ centre: main, radius }];
    const extra = shrub ? 0 : 1 + Math.floor(random() * 3);
    if (edge) {
      const a = random() * Math.PI * 2;
      lobes.push({ centre: new THREE.Vector3(Math.cos(a) * radius * 0.6, height * 0.27, Math.sin(a) * radius * 0.6), radius: radius * 0.62 });
    }
    for (let i = 0; i < extra; i++) {
      const a = random() * Math.PI * 2, r = radius * (0.55 + random() * 0.35);
      lobes.push({
        centre: new THREE.Vector3(Math.cos(a) * r, height * (0.44 + random() * 0.24), Math.sin(a) * r),
        radius: radius * (0.55 + random() * 0.25),
      });
    }
    for (const lobe of far ? lobes : []) {
      const yaw = random() * Math.PI, size = lobe.radius * 2.3;
      const up = (lobe.centre.y - main.y + radius) / (2 * radius);
      const color = tint.clone().multiplyScalar((0.78 + 0.3 * Math.max(0, Math.min(1, up))) * (0.94 + random() * 0.12));
      for (let k = 0; k < 3; k++) {
        const card = cards.lobe[Math.floor(random() * cards.lobe.length)];
        const turn = k < 2 ? new THREE.Quaternion().setFromAxisAngle(Y_AXIS, yaw + k * Math.PI / 2)
          : new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, yaw));
        const at = k < 2 ? lobe.centre : lobe.centre.clone().add(new THREE.Vector3(0, lobe.radius * 0.3, 0));
        parts.push({ geometry: card, matrix: new THREE.Matrix4().compose(at, turn, new THREE.Vector3(size, size, size).multiplyScalar(k < 2 ? 1 : 0.8)), color });
        crown.push({ centre: main, flatten: 0.55, lift: 0.55, count: card.attributes.position.count });
      }
    }
    for (const lobe of far ? [] : lobes) {
      const clumps = shrub ? 3 : Math.max(3, Math.round(7 * lobe.radius / radius));
      for (let i = 0; i < clumps; i++) {
        // On the lobe's shell, a few more of them on the upper half.
        const a = random() * Math.PI * 2, e = Math.asin(Math.min(1, random() * 1.75 - 0.75));
        const shell = lobe.radius * (0.45 + random() * 0.35);
        const position = lobe.centre.clone().add(new THREE.Vector3(Math.cos(a) * Math.cos(e) * shell, Math.sin(e) * shell * 0.8, Math.sin(a) * Math.cos(e) * shell));
        const size = lobe.radius * (1.0 + random() * 0.5);
        const yaw = random() * Math.PI;
        // Darker inside and underneath, lighter on top and outside.
        const outward = position.clone().sub(main).length() / (radius * 1.6);
        const up = (position.y - main.y + radius) / (2 * radius);
        const shade = (0.62 + 0.28 * Math.min(1, outward) + 0.3 * Math.max(0, Math.min(1, up))) * (0.92 + random() * 0.16);
        for (const turn of [0, Math.PI / 2]) {
          const card = cards.clump[Math.floor(random() * cards.clump.length)];
          const m = new THREE.Matrix4().compose(position, new THREE.Quaternion().setFromAxisAngle(Y_AXIS, yaw + turn), new THREE.Vector3(size, size, size));
          parts.push({ geometry: card, matrix: m, color: tint.clone().multiplyScalar(shade) });
          crown.push({ centre: main, flatten: 0.55, lift: 0.55, count: card.attributes.position.count });
        }
      }
    }
  }
  const merged = mergeGeometries(parts, true);
  // Rounded normals: point away from the crown centre (tilted up) so each tree
  // shades as one volume instead of as flat cards.
  const pos = merged.attributes.position, nor = merged.attributes.normal;
  const v = new THREE.Vector3();
  let offset = trunk.attributes.position.count;
  for (const group of crown) {
    for (let i = offset; i < offset + group.count; i++) {
      v.fromBufferAttribute(pos, i).sub(group.centre).normalize();
      v.y = v.y * group.flatten + group.lift;
      v.normalize();
      nor.setXYZ(i, v.x, v.y, v.z);
    }
    offset += group.count;
  }
  return merged;
}

// The share of the trees each props level draws (Environment.setQuality).
export const TREE_TIERS = [0.35, 0.7, 1];

// A tree more than 50 yd outside the main field and its sidelines, where no
// camera comes near, is drawn from the far templates: about three in four.
const farSite = site => Math.hypot(Math.max(0, Math.abs(site.x) - 40), Math.max(0, -15 - site.z, site.z - 135)) > 50;

const inFieldhouse = site => {
  const H = LAYOUT.fieldhouse;
  return site.x > H.west - 6 && site.x < H.east + 6 && site.z > H.south - 6 && site.z < H.north + 6;
};

// The edges of the belts that face the fields: low-crowned trees and
// undergrowth, so a belt ends in a wall of leaves rather than a row of trunks
// standing on a bright lawn. Two in five are shrubs, a little in front.
function edgeSites(random) {
  const sites = [], F = LAYOUT.fence;
  const edge = (x0, z0, x1, z1, step, out) => {
    const length = Math.hypot(x1 - x0, z1 - z0);
    for (let d = random() * step; d < length; d += step * (0.6 + random() * 0.8)) {
      const t = d / length, shrub = random() < 0.4, back = (shrub ? 0 : 2.5) + random() * 4;
      const site = { x: x0 + (x1 - x0) * t + out[0] * back, z: z0 + (z1 - z0) * t + out[1] * back, scale: 1, kind: shrub ? 'shrub' : 'edge' };
      if (!inFieldhouse(site)) sites.push(site);
    }
  };
  edge(-150, F.north + 9, 190, F.north + 9, 4.6, [0, 1]);       // south face of the north belt
  edge(F.west - 11, -78, F.west - 11, F.north + 9, 4.6, [-1, 0]); // east face of the west belt
  edge(F.east + 13, -28, F.east + 13, F.north + 9, 6, [1, 0]);   // west face of the east belt
  return sites;
}

// Positions of trees (simulation coordinates) in belts around the facility.
function treeSites(random) {
  const sites = [];
  const F = LAYOUT.fence;
  // Trees grow in clumps: pick clump centres in the belt, then scatter around them.
  const belt = (x0, x1, z0, z1, count, scale = 1) => {
    let placed = 0;
    while (placed < count) {
      const cx = x0 + random() * (x1 - x0), cz = z0 + random() * (z1 - z0);
      const clump = 3 + Math.floor(random() * 9);
      for (let k = 0; k < clump && placed < count; k++, placed++) {
        sites.push({ x: cx + (random() - 0.5) * 18, z: cz + (random() - 0.5) * 13, scale });
      }
    }
  };
  belt(-150, 190, F.north + 8, F.north + 60, 330);     // behind the far end zone
  belt(F.west - 80, F.west - 10, -80, F.north + 30, 190); // west
  belt(F.east + 12, F.east + 70, -30, F.north + 30, 170); // east, beyond the second field
  belt(-70, 45, -78, -50, 70, 1.35);                   // tall trees right behind the team building
  belt(-130, 36, -110, -52, 80);                       // behind the team building
  belt(108, 190, -110, -50, 50);
  // Shuffle so that any prefix (lower graphics tiers) is spread evenly.
  for (let i = sites.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [sites[i], sites[j]] = [sites[j], sites[i]];
  }
  return sites.filter(site => !inFieldhouse(site));
}

// The sun as the leaves see it, shared by the trees and the distant tree line:
// world direction, and colour x intensity (none at night, when the "sun" is a
// pole bank).
const TREE_LIGHT = { treeSun: { value: new THREE.Vector3(0, 1, 0) }, treeSunColor: { value: new THREE.Color(0, 0, 0) } };
// At night, the floodlit field's own light on the nearest crowns (linear colour
// x strength; black by day). The lit area is the main field and its sidelines.
const TREE_SPILL = { treeSpill: { value: new THREE.Color(0, 0, 0) }, treeSpillArea: { value: new THREE.Vector4(-36, -126, 36, 6) } };

export function buildTrees(parent) {
  const random = makeRandom(8123);
  const templates = [];
  // Summer greens, from yellowish to the darker, bluer oak and maple.
  const tints = ['#a9bd86', '#93ae7c', '#bcc78a', '#839c74', '#c8cc8c', '#9bb583', '#beb87c', '#8ea57f', '#7f9a74', '#6f8f68'].map(c => new THREE.Color(c));
  const cards = {
    clump: CLUMP_UV.map(c => atlasCard(c, OCTAGON(0.47))), lobe: LOBE_UV.map(c => atlasCard(c, OCTAGON(0.455))),
    spruce: SPRUCE_UV.map(c => atlasCard(c, SPRUCE_OUTLINE)),
  };
  for (let i = 0; i < 20; i++) templates.push(treeGeometry(random, tints[i % tints.length], cards));
  const farRandom = makeRandom(8124), farTemplates = [];
  for (let i = 0; i < 20; i++) farTemplates.push(treeGeometry(farRandom, tints[i % tints.length], cards, true));
  const kindRandom = makeRandom(8125), kinds = { edge: [], shrub: [] };
  for (let i = 0; i < 8; i++) kinds.edge.push(treeGeometry(kindRandom, tints[(i * 3) % tints.length], cards, false, 'edge'));
  for (let i = 0; i < 6; i++) kinds.shrub.push(treeGeometry(kindRandom, tints[8 + (i % 2)].clone().multiplyScalar(0.85), cards, false, 'shrub'));
  // The belts' edges come first, so that every tier has them.
  const sites = [...edgeSites(makeRandom(8126)), ...treeSites(random)];
  // Each tier draws a prefix of the shuffled sites (TREE_TIERS). Within each
  // tier's share they go near to far, so a GPU can skip the cards hidden
  // behind nearer crowns.
  const fromField = site => Math.hypot(site.x, site.z - 60);
  for (let k = 0; k < TREE_TIERS.length; k++) {
    const a = Math.round(sites.length * (TREE_TIERS[k - 1] ?? 0)), b = Math.round(sites.length * TREE_TIERS[k]);
    sites.splice(a, b - a, ...sites.slice(a, b).sort((p, q) => fromField(p) - fromField(q)));
  }
  const parts = [], ranges = [];
  let indexCount = 0;
  for (const site of sites) {
    const set = kinds[site.kind] || (farSite(site) ? farTemplates : templates);
    const template = set[Math.floor(random() * set.length)];
    const scale = (0.85 + random() * 0.35) * site.scale;
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(site.x, 0, sceneZ(site.z)),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), random() * Math.PI * 2),
      new THREE.Vector3(scale, scale * (0.9 + random() * 0.2), scale));
    parts.push({ geometry: template, matrix: m });
    indexCount += template.index.count;
    ranges.push(indexCount);
  }
  const geometry = mergeGeometriesWithColor(parts);
  const material = new THREE.MeshStandardMaterial({
    map: leafAtlas(), vertexColors: true, roughness: 0.82, metalness: 0,
    alphaTest: 0.42, alphaToCoverage: true, side: THREE.DoubleSide,
  });
  // Sunlight through the canopy: looking toward the sun, leaves glow yellow-green.
  const uniforms = TREE_LIGHT;
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms, TREE_SPILL);
    shader.fragmentShader = 'uniform vec3 treeSun;\nuniform vec3 treeSunColor;\nuniform vec3 treeSpill;\nuniform vec4 treeSpillArea;\n' + shader.fragmentShader
      .replace('#include <normal_fragment_begin>', KEEP_NORMAL_FRAGMENT)
      // Distant cards would thin out as the mip-mapped alpha drops under the
      // cut-off: firm the alpha up with distance.
      .replace('#include <alphatest_fragment>', '#ifdef USE_FOG\n diffuseColor.a *= 1.0 + 0.012 * min(vFogDepth, 300.0);\n#endif\n#include <alphatest_fragment>')
      .replace('#include <lights_fragment_end>', /* glsl */`#include <lights_fragment_end>
        vec3 treeSunView = normalize((viewMatrix * vec4(treeSun, 0.0)).xyz);
        float treeThrough = pow(clamp(dot(-geometryViewDir, treeSunView), 0.0, 1.0), 2.0);
        // ... and a little of it is scattered around inside every crown, so
        // the side away from the sun is dim green, not black.
        // (Only where the sun reaches: a crown in another's shadow stays dark.)
        reflectedLight.directDiffuse += diffuseColor.rgb * vec3(1.15, 1.05, 0.45) * treeSunColor * (treeThrough * 0.11 + 0.03) * bowlLit;
        // Under the lights, the side of a crown that faces the lit field
        // catches its glow, fading with the distance from it.
        if (treeSpill.g > 0.0) {
          vec3 treeWorld = cameraPosition - vViewPosition * mat3(viewMatrix);
          vec2 treeToField = clamp(treeWorld.xz, treeSpillArea.xy, treeSpillArea.zw) - treeWorld.xz;
          float treeFar = length(treeToField);
          vec3 treeFacing = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
          float treeTurned = max(dot(treeFacing.xz, treeToField / max(treeFar, 1e-3)), 0.0) * 0.8 + 0.2;
          reflectedLight.directDiffuse += diffuseColor.rgb * treeSpill * treeTurned / (1.0 + treeFar * treeFar / 900.0);
        }`);
    // By day the facility's baked sun shadow (env/venueshadow.js) falls on
    // the crowns: one tree shades the next, and a crown its own far side.
    // Looked up two yards out along the crown's rounded normal, so that the
    // cards on the sunny side do not shade each other into hard-edged slabs,
    // and never quite dark: leaves pass light on to the leaves behind them.
    applyBowlShade(shader);
    shader.fragmentShader = patchShader(shader.fragmentShader, [['bowlShade( cameraPosition - vViewPosition * mat3( viewMatrix ) )',
      '0.3 + 0.7 * bowlShade( cameraPosition - vViewPosition * mat3( viewMatrix ) + 2.0 * normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz ) )']]);
  };
  material.customProgramCacheKey = () => 'trees-v5';
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'trees';
  mesh.matrixAutoUpdate = false;
  parent.add(mesh);
  return {
    mesh,
    // A share of the sites: one of TREE_TIERS.
    setCount(fraction) { geometry.setDrawRange(0, ranges[Math.max(0, Math.round(ranges.length * fraction) - 1)]); },
    // World-space direction to the sun and its colour x intensity (linear).
    setSun(direction, color, intensity) {
      uniforms.treeSun.value.copy(direction);
      uniforms.treeSunColor.value.copy(color).multiplyScalar(intensity);
    },
    // The floodlit field's glow on the nearest crowns (0 by day).
    setSpill(strength) { TREE_SPILL.treeSpill.value.setRGB(0.85, 0.92, 1).multiplyScalar(strength); },
  };
}

// mergeGeometries keeps per-part colours only through `part.color`; tree
// templates already carry a colour attribute, so copy it through here.
function mergeGeometriesWithColor(parts) {
  const merged = mergeGeometries(parts.map(p => ({ geometry: p.geometry, matrix: p.matrix })), true);
  const color = merged.attributes.color;
  let offset = 0;
  for (const part of parts) {
    const src = part.geometry.attributes.color;
    for (let i = 0; i < src.count; i++) color.setXYZ(offset + i, src.getX(i), src.getY(i), src.getZ(i));
    offset += src.count;
  }
  return merged;
}

// ---------------------------------------------------------------------------
// Terrain and the distant tree line

export function buildTerrain(parent) {
  const fbm = makeFbm(6021, 8, 5);
  const geometry = new THREE.RingGeometry(GROUND_RADIUS - 6, 1100, 180, 28);
  geometry.rotateX(-Math.PI / 2);
  const pos = geometry.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const field = new THREE.Color(), a = new THREE.Color('#5d7440'), b = new THREE.Color('#7b8a4d'), c = new THREE.Color('#3f5a33');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i), r = Math.hypot(x, z);
    const n = fbm((x + 2000) / 260, (z + 2000) / 260);
    const rise = THREE.MathUtils.smoothstep(r, GROUND_RADIUS + 8, 620);
    const y = r < GROUND_RADIUS ? -0.35 : rise * (6 + 30 * n) + (n - 0.5) * 2 * Math.min(1, (r - GROUND_RADIUS) / 30);
    pos.setY(i, y);
    const patch = fbm((x + 900) / 70, (z + 300) / 70);
    field.copy(a).lerp(patch > 0.55 ? b : c, Math.abs(patch - 0.5) * 2);
    colors.set([field.r, field.g, field.b], i * 3);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(GROUND_CENTER.x, 0, sceneZ(GROUND_CENTER.z));
  mesh.name = 'terrain';
  parent.add(mesh);
  return mesh;
}

// The distant tree line: three rings of painted forest standing on the
// terrain, each farther, higher and hazier than the last. A ring is seen from
// inside, so a facet's own normal would light it by the side of the compass it
// happens to stand on (the north arc faced away from the afternoon sun and
// read as a slate-blue cutout). Instead every texel says which way the foliage
// there faces: the band is drawn as rounded crowns, lit on top and on their
// sun side, with dark understorey between the trunks, in the near trees' greens.
// r: how light the foliage is (a ramp from shaded blue-green to sunlit yellow
// green), g: facing across the band, b: facing up, a: coverage. One fetch.
const LINE = { width: 2048, height: 256 };
// Linear albedo at the two ends of the ramp: its middle is the near trees' mean.
const LINE_DARK = new THREE.Color(0.009, 0.022, 0.013), LINE_LIGHT = new THREE.Color(0.056, 0.104, 0.014);

function treeLineTexture() {
  const { width: W, height: H } = LINE, random = makeRandom(4412);
  const data = new Uint8Array(W * H * 4);
  const hash = (x, y) => {
    let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  // Rows run top to bottom on the canvas; the texture's first row is its
  // bottom, and x wraps so the band tiles round the ring without a seam.
  const put = (x, y, tone, nx, ny) => {
    if (y < 0 || y >= H) return;
    const i = ((H - 1 - y) * W + ((x % W) + W) % W) * 4;
    data[i] = Math.max(0, Math.min(255, tone * 255));
    data[i + 1] = 127.5 + 127 * Math.max(-1, Math.min(1, nx));
    data[i + 2] = 127.5 + 127 * Math.max(-1, Math.min(1, ny));
    data[i + 3] = 255;
  };
  // A mass of foliage: a disc with a sphere's normals and a leafy, lumpy rim,
  // darker where it turns away and in the gaps between leaf clumps.
  const lobe = (cx, cy, r, tone, squash = 1) => {
    const phase = random() * 6.28, lumps = 4 + Math.floor(random() * 4);
    for (let y = Math.floor(cy - r * 1.1); y <= Math.ceil(cy + r * 1.1); y++) {
      for (let x = Math.floor(cx - r * 1.1); x <= Math.ceil(cx + r * 1.1); x++) {
        const dx = (x + 0.5 - cx) / r, dy = (y + 0.5 - cy) / (r * squash), d2 = dx * dx + dy * dy;
        const edge = 0.9 + 0.07 * Math.sin(Math.atan2(dy, dx) * lumps + phase) + 0.16 * (hash(x, y) - 0.5);
        if (d2 > edge * edge) continue;
        const nz = Math.sqrt(Math.max(0, 1 - d2)), leaf = 0.8 + 0.4 * hash(x >> 1, (y >> 1) + 7919);
        put(x, y, tone * (0.66 + 0.34 * nz) * leaf, dx, -dy + 0.15);
      }
    }
  };
  // Trunks and undergrowth below a crown: dark, facing out, ragged at the sides.
  const skirt = (cx, top, r, tone) => {
    for (let y = Math.floor(top); y < H; y++) {
      const depth = (y - top) / Math.max(1, H - top), w = r * (0.85 - 0.2 * depth);
      for (let x = Math.floor(cx - w - 2); x <= Math.ceil(cx + w + 2); x++) {
        if (Math.abs(x + 0.5 - cx) > w + 2.5 * (hash(x, y) - 0.5)) continue;
        put(x, y, tone * (0.42 - 0.2 * depth) * (0.8 + 0.4 * hash(x, y + 4001)), 0.2 * (hash(x + 9, y) - 0.5), 0.12);
      }
    }
  };
  // A spruce: stacked tiers narrowing to a spire, its sides turned away.
  const spruce = (cx, tip, height, half, tone) => {
    const tiers = 6 + Math.floor(random() * 4);
    for (let y = Math.floor(tip); y < tip + height; y++) {
      const t = (y - tip) / height, tier = (t * tiers) % 1;
      const w = half * Math.pow(t, 0.9) * (0.7 + 0.3 * tier) + 0.6;
      for (let x = Math.floor(cx - w - 1); x <= Math.ceil(cx + w + 1); x++) {
        const across = (x + 0.5 - cx) / w;
        if (Math.abs(across) > 1 + 0.25 * (hash(x, y) - 0.5)) continue;
        put(x, y, tone * (0.75 + 0.25 * tier) * (0.8 + 0.4 * hash(x >> 1, (y >> 1) + 131)), 0.8 * across, 0.3);
      }
    }
  };
  // Rows from the back (crowns highest on the band) to the front; [crown
  // centre as a share of the band's height, crown radius in texels].
  for (const [row, size] of [[0.42, 19], [0.52, 18], [0.62, 16], [0.72, 15]]) {
    for (let x = 0; x < W; x += size * (0.55 + random() * 0.7)) {
      const kind = random(), tone = 0.5 + random() * 0.4;
      const r = size * (0.65 + random() * 0.7) * (kind > 0.93 ? 1.45 : 1);   // now and then a tall crown above the rest
      const cy = H * row - random() * H * 0.14 - (kind > 0.93 ? r * 0.6 : 0);
      if (kind < 0.2) {
        // Conifers, some of them spires standing clear of the canopy.
        const tall = r * (2 + random() * 1.2) * (kind < 0.03 ? 1.35 : 1);
        skirt(x, cy + r * 0.6, r * 0.6, tone);
        spruce(x, cy + r * 0.9 - tall, tall, tall * (0.26 + random() * 0.08), tone * 0.62);
        continue;
      }
      skirt(x, cy, r, tone);
      lobe(x, cy, r, tone, 0.92);
      // The crown's surface: smaller masses round its upper half, lowest first.
      const masses = [];
      for (let k = 0, n = 3 + Math.floor(random() * 4); k < n; k++) {
        const a = Math.PI * (1.08 + random() * 0.84), d = r * (0.5 + random() * 0.3);
        masses.push([x + Math.cos(a) * d, cy + Math.sin(a) * d * 0.9, r * (0.38 + random() * 0.24)]);
      }
      masses.sort((a, b) => b[1] - a[1]);
      for (const [mx, my, mr] of masses) lobe(mx, my, mr, tone * (0.95 + random() * 0.15));
    }
  }
  // Transparent texels take the mean of the covered ones, so the mip-mapped
  // edges blend into foliage, not into black (as the leaf atlas does).
  const mean = [0, 0, 0];
  let covered = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    mean[0] += data[i]; mean[1] += data[i + 1]; mean[2] += data[i + 2]; covered++;
  }
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]) continue;
    data[i] = mean[0] / covered; data[i + 1] = 128; data[i + 2] = mean[2] / covered;
  }
  const texture = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
  texture.wrapS = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

// [radius, height, base y, times the band repeats round the ring]. The
// repeats differ so that the layers never line up.
const LINE_RINGS = [[262, 24, -2.5, 7], [318, 34, -2, 9], [470, 46, 6, 13]];

export function buildTreeLine(parent) {
  const material = new THREE.MeshStandardMaterial({
    map: treeLineTexture(), roughness: 1, metalness: 0, alphaTest: 0.5, alphaToCoverage: true, side: THREE.BackSide,
  });
  const uniforms = { lineDark: { value: LINE_DARK }, lineLight: { value: LINE_LIGHT } };
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms, TREE_LIGHT);
    shader.fragmentShader = 'uniform vec3 lineDark;\nuniform vec3 lineLight;\nuniform vec3 treeSun;\nuniform vec3 treeSunColor;\n' + patchShader(shader.fragmentShader, [
      ['#include <map_fragment>', /* glsl */`
        vec4 lineTexel = texture2D(map, vMapUv);
        diffuseColor = vec4(mix(lineDark, lineLight, lineTexel.r), opacity * lineTexel.a);`],
      // The facet's normal points into the ring (it is drawn from inside):
      // with world up it spans the crown's frame, and the texel turns it.
      ['#include <normal_fragment_begin>', /* glsl */`#include <normal_fragment_begin>
        {
          vec3 lineIn = normalize(vNormal), lineUp = normalize(viewMatrix[1].xyz);
          vec3 lineAcross = normalize(cross(lineIn, lineUp));
          vec2 lineFacing = lineTexel.gb * 2.0 - 1.0;
          normal = normalize(lineAcross * lineFacing.x + lineUp * lineFacing.y + lineIn * sqrt(max(0.04, 1.0 - dot(lineFacing, lineFacing))));
          nonPerturbedNormal = normal;
        }`],
      // The same glow through the leaves toward the sun as the near trees.
      ['#include <lights_fragment_end>', /* glsl */`#include <lights_fragment_end>
        float lineThrough = pow(clamp(dot(-geometryViewDir, normalize((viewMatrix * vec4(treeSun, 0.0)).xyz)), 0.0, 1.0), 2.0);
        reflectedLight.directDiffuse += diffuseColor.rgb * vec3(1.15, 1.05, 0.45) * treeSunColor * (lineThrough * 0.11 + 0.03);`],
    ]);
  };
  material.customProgramCacheKey = () => 'tree-line-v2';
  const group = new THREE.Group();
  group.name = 'tree-line';
  // The rings are one draw, nearest first, so the far ones' texels behind the
  // near crowns fail the depth test before they are shaded.
  const parts = LINE_RINGS.map(([radius, height, y, repeat]) => {
    const geometry = new THREE.CylinderGeometry(radius, radius, height, 96, 1, true);
    const uv = geometry.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * repeat);
    const matrix = new THREE.Matrix4().makeRotationY(radius * 0.01).setPosition(GROUND_CENTER.x, y + height / 2, sceneZ(GROUND_CENTER.z));
    return { geometry, matrix };
  });
  const mesh = new THREE.Mesh(mergeGeometries(parts), material);
  mesh.matrixAutoUpdate = false;
  group.add(mesh);
  parent.add(group);
  return group;
}

// ---------------------------------------------------------------------------
// Parking lot south-east of the building, and low buildings on the horizon

function stallTexture() {
  return canvasTexture(512, 256, (c, w, h) => {
    c.fillStyle = '#4a4c4e';
    c.fillRect(0, 0, w, h);
    const random = makeRandom(21);
    for (let i = 0; i < 3000; i++) {
      c.fillStyle = `rgba(${random() < 0.5 ? '0,0,0' : '255,255,255'},${random() * 0.05})`;
      c.fillRect(random() * w, random() * h, 2, 2);
    }
    c.fillStyle = '#d9d9d2';
    for (let x = 0; x <= w; x += w / 16) {
      c.fillRect(x, 4, 3, h * 0.36);
      c.fillRect(x, h * 0.6, 3, h * 0.36);
    }
  });
}

export function buildParking(parent, shadows) {
  const lot = { x0: 42, x1: 104, z0: -48, z1: -18 };
  const width = lot.x1 - lot.x0, depth = lot.z1 - lot.z0;
  // Under the baked sun shadow (env/venueshadow.js): the cars' and lamps' shadows lie on it.
  const asphalt = bowlShaded(new THREE.MeshStandardMaterial({ map: stallTexture(), roughness: 0.92 }));
  asphalt.map.wrapS = THREE.RepeatWrapping;
  asphalt.map.repeat.set(width / 46, 1);
  const surface = new THREE.Mesh(new THREE.PlaneGeometry(width, depth).rotateX(-Math.PI / 2), asphalt);
  surface.position.set((lot.x0 + lot.x1) / 2, 0.02, sceneZ((lot.z0 + lot.z1) / 2));
  surface.receiveShadow = true;
  parent.add(surface);

  const random = makeRandom(707);
  const batch = new StaticBatch('cars', palette);
  const paint = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.6 });
  const glass = standard('#1b2126', 0.15, 0.8), rubber = standard('#121314', 0.9, 0);
  const colors = ['#e9eaea', '#c0c4c8', '#8b9096', '#2a2d31', '#1d2b44', '#bfb5a0', '#5a6065', '#f2f2ef'].map(c => new THREE.Color(c));
  const stallWidth = width / (asphalt.map.repeat.x * 16);
  for (const row of [0.18, 0.82]) {
    for (let i = 0; i < Math.floor(width / stallWidth); i++) {
      if (random() < 0.35) continue;
      const x = lot.x0 + (i + 0.5) * stallWidth, z = sceneZ(lot.z0 + depth * row);
      const facing = row < 0.5 ? 1 : -1;
      const color = colors[Math.floor(random() * colors.length)];
      batch.setFrame(x, 0, z + (random() - 0.5) * 0.3, (random() - 0.5) * 0.05);
      batch.box(paint, 0, 0.58, 0, 1.9, 0.62, 4.7, 0, color);
      batch.box(glass, 0, 1.15, 0.15 * facing, 1.7, 0.55, 2.5);
      batch.box(paint, 0, 1.44, 0.15 * facing, 1.62, 0.05, 2.3, 0, color);
      for (const [wx, wz] of [[-0.88, -1.5], [0.88, -1.5], [-0.88, 1.5], [0.88, 1.5]]) {
        batch.box(rubber, wx, 0.3, wz, 0.24, 0.6, 0.6);
      }
      batch.clearFrame();
      shadows.add(x, z, 2.3, 5.0, { strength: 0.55 });
    }
  }
  batch.build(parent, { castShadow: true, vertexColors: true });
  // Lot lights.
  const posts = new StaticBatch('lot-lights', palette);
  for (const x of [52, 73, 94]) {
    const z = sceneZ(lot.z0 + depth / 2);
    posts.tube(standard('#6c7277', 0.5, 0.6), [x, 0, z], [x, 9, z], 0.11, { top: 0.08, segments: 8 });
    posts.box(standard('#2b3035', 0.5, 0.5), x, 9, z, 1.2, 0.18, 0.5);
  }
  posts.build(parent, { castShadow: false });
  // After dark: the heads glow and each lays a pool of warm light on the lot.
  const glow = new THREE.Group();
  glow.name = 'lot-glow';
  const pool = new THREE.MeshBasicMaterial({ map: poolTexture(), color: '#ffcf8a', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, polygonOffset: true, polygonOffsetFactor: -2 });
  for (const x of [52, 73, 94]) {
    const z = sceneZ(lot.z0 + depth / 2);
    const sprite = new THREE.Sprite(glowMaterial('#ffd9a0'));
    sprite.position.set(x, 8.85, z);
    sprite.scale.setScalar(4.5);
    const disc = new THREE.Mesh(new THREE.PlaneGeometry(22, 22).rotateX(-Math.PI / 2), pool);
    disc.position.set(x, 0.05, z);
    glow.add(sprite, disc);
  }
  glow.visible = false;
  parent.add(glow);
  return { glow };
}

function poolTexture() {
  return canvasTexture(128, 128, (c, w, h) => {
    const g = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    g.addColorStop(0, 'rgba(255,255,255,0.32)');
    g.addColorStop(0.5, 'rgba(255,255,255,0.1)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
  });
}

function officeTexture() {
  const random = makeRandom(66);
  return canvasTexture(256, 128, (c, w, h) => {
    c.fillStyle = '#8f9395';
    c.fillRect(0, 0, w, h);
    for (let f = 0; f < 4; f++) {
      c.fillStyle = '#364047';
      c.fillRect(0, 10 + f * 29, w, 16);
      for (let x = 0; x < w; x += 8) {
        if (random() < 0.3) { c.fillStyle = 'rgba(80,95,105,1)'; c.fillRect(x, 10 + f * 29, 7, 16); }
      }
    }
  });
}

// The water tower's tank: white, with the club's navy band, name and mark.
function tankTexture() {
  const draw = (c, w, h) => {
    c.fillStyle = '#e4e7e8';
    c.fillRect(0, 0, w, h);
    c.fillStyle = CLUB.navy;
    c.fillRect(0, h * 0.4, w, h * 0.22);
    c.fillStyle = CLUB.white;
    c.font = lettering(Math.round(h * 0.15));
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    for (const u of [0.25, 0.75]) {
      fitText(c, CLUB.name, w * u + h * 0.07, h * 0.515, w * 0.24);
      drawMark(c, w * u - w * 0.14, h * 0.51, h * 0.17, CLUB.silver, CLUB.white);
    }
  };
  return letteredTexture(canvasTexture(1024, 256, draw), draw);
}

export function buildHorizonBuildings(parent) {
  const batch = new StaticBatch('horizon', palette);
  const office = new THREE.MeshStandardMaterial({ map: officeTexture(), roughness: 0.8, metalness: 0.1 });
  const plain = standard('#9a9c98', 0.9, 0), roof = standard('#6d706f', 0.9, 0);
  // [x, z (simulation), width, height, depth, yaw]
  const blocks = [[205, 300, 46, 12, 18, -0.5], [250, 230, 34, 9, 22, -0.9], [-215, 285, 40, 10, 16, 0.6], [120, 360, 60, 14, 20, -0.2]];
  for (const [x, z, w, h, d, yaw] of blocks) {
    batch.block(office, x, 0, sceneZ(z), w, h, d, yaw);
    batch.block(roof, x, h, sceneZ(z), w * 0.3, 1.5, d * 0.4, yaw);
  }
  // A water tower to the north-west.
  const wx = -160, wz = sceneZ(330);
  for (let i = 0; i < 6; i++) {
    const a = i / 6 * Math.PI * 2;
    batch.tube(plain, [wx + Math.cos(a) * 5, 0, wz + Math.sin(a) * 5], [wx + Math.cos(a) * 3.4, 30, wz + Math.sin(a) * 3.4], 0.35, { segments: 6 });
  }
  batch.place(new THREE.MeshStandardMaterial({ map: tankTexture(), roughness: 0.55, metalness: 0.2 }), new THREE.SphereGeometry(7, 32, 16), wx, 34, wz, { scale: [1, 0.62, 1] });
  batch.tube(plain, [wx, 29, wz], [wx, 33, wz], 6.4, { segments: 24 });
  batch.build(parent, { castShadow: false, receiveShadow: false });
  // A red aircraft beacon on the tank, lit at night: it blinks once a
  // second, or burns steady for those who ask for reduced motion.
  const beacon = new THREE.Sprite(glowMaterial('#ff3a24'));
  beacon.position.set(wx, 38.9, wz);
  beacon.scale.setScalar(5);
  beacon.visible = false;
  parent.add(beacon);
  const calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  return {
    beacon,
    update(time, night) { beacon.visible = night && (calm || time % 1 < 0.45); },
  };
}
