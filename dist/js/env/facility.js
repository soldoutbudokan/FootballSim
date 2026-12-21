import * as THREE from '../../vendor/three.module.js';
import { StaticBatch, canvasTexture, makeRandom, patchShader, sceneZ, standard, weathered } from './common.js';
import { CLUB, drawMark, fitText, letteredTexture, lettering } from './club.js';
import { applyBowlShade, bowlShaded } from './bowl.js';

// Large practice-facility structures: the team building south of the fields,
// the windscreen fence, the four light poles and the film tower.

export const LAYOUT = {
  fence: { west: -58, east: 104, south: -12, north: 142 },
  building: { west: -46, east: 34, front: -18, back: -42, height: 9.4, overhang: 4.5 },
  poles: [
    { x: -37, z: 24 }, { x: -37, z: 96 },
    { x: 31.67, z: 24 }, { x: 31.67, z: 96 },
  ],
  poleHeight: 25,
  tower: { x: -33, z: 127.5, height: 12 },
  // The indoor fieldhouse beyond the north-east trees: a barrel roof over a
  // full-length field, its gable end to the practice fields.
  fieldhouse: { west: 70, east: 126, south: 194, north: 284, eaves: 13, crown: 21 },
};

export const materials = {
  galvanized: () => standard('#a6acb0', 0.42, 0.75),
  aluminium: () => standard('#c8ccd0', 0.3, 0.85),
  darkMetal: () => standard('#2a3037', 0.52, 0.55),
  steelDark: () => standard('#3a4047', 0.5, 0.6),
  concrete: () => weathered(standard('#a7a59d', 0.93, 0), 7, 0.34),
  navy: () => standard('#13263b', 0.88, 0),
  silver: () => standard('#c9ccd1', 0.45, 0.6),
  rubber: () => standard('#141617', 0.9, 0),
  white: () => standard('#eceeea', 0.7, 0),
};

// Everything plain at the facility (painted and bare metal, plastic, cloth,
// skin, rubber) is drawn through one material per side: a StaticBatch given
// `palette` folds each part's colour into its vertices and its roughness,
// metalness and glow into a `paint` attribute, so a prop of a dozen paints is
// one draw call, and one in each shadow map. It takes the baked sun shadow
// (env/venueshadow.js), so the trees' and the building's shade falls across
// the props and stands as it does across the grass. A part whose material is
// marked `lamp` glows as the lamp lens does, whatever sets its intensity.
const LENS_GLOW = new THREE.MeshStandardMaterial({ color: '#d9dde0', roughness: 0.2, metalness: 0.1, emissive: '#f4f7ff', emissiveIntensity: 0 });
const lampGlow = new THREE.Color();
const LAMP = { get value() { return lampGlow.copy(LENS_GLOW.emissive).multiplyScalar(LENS_GLOW.emissiveIntensity); } };
const palettes = new Map();
export function palette(side = THREE.FrontSide) {
  if (!palettes.has(side)) {
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, side });
    material.onBeforeCompile = shader => {
      shader.uniforms.paletteLamp = LAMP;
      shader.vertexShader = patchShader(shader.vertexShader, [
        ['#include <common>', '#include <common>\nattribute vec4 paint;\nvarying vec4 vPaint;'],
        ['#include <begin_vertex>', '#include <begin_vertex>\nvPaint = paint;'],
      ]);
      shader.fragmentShader = patchShader(shader.fragmentShader, [
        ['#include <common>', '#include <common>\nuniform vec3 paletteLamp;\nvarying vec4 vPaint;'],
        ['#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = vPaint.x;'],
        ['#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = vPaint.y;'],
        ['#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance = diffuseColor.rgb * vPaint.z + paletteLamp * vPaint.w;'],
      ]);
      applyBowlShade(shader);
    };
    material.customProgramCacheKey = () => 'facility-palette';
    palettes.set(side, material);
  }
  return palettes.get(side);
}

// ---------------------------------------------------------------------------
// Team building

function interiorTexture() {
  const random = makeRandom(9071);
  return canvasTexture(1024, 256, (c, w, h) => {
    // Two floors seen through the glass: a dim interior, ceiling light strips,
    // partitions and a few brighter rooms. Upper floor is y 0..0.47, lower 0.53..1.
    c.fillStyle = '#000000';
    c.fillRect(0, 0, w, h);
    for (const [y0, y1] of [[0.02, 0.45], [0.55, 0.98]]) {
      const top = y0 * h, height = (y1 - y0) * h;
      const back = c.createLinearGradient(0, top, 0, top + height);
      back.addColorStop(0, '#3a3a36');
      back.addColorStop(0.5, '#1d1e1d');
      back.addColorStop(1, '#0c0d0d');
      c.fillStyle = back;
      c.fillRect(0, top, w, height);
      for (let x = 0; x < w; x += 40 + random() * 50) {
        const roomW = 30 + random() * 60, bright = random();
        if (bright > 0.55) {
          c.fillStyle = `rgba(255, 238, 210, ${0.12 + 0.18 * bright})`;
          c.fillRect(x, top, roomW, height);
        }
        c.fillStyle = '#060606';
        c.fillRect(x, top + height * 0.15, 2, height * 0.85);
      }
      c.fillStyle = 'rgba(255, 250, 238, 0.85)';
      for (let x = 4; x < w; x += 22) c.fillRect(x, top + 3, 14, 2);
      // Silhouettes of furniture / equipment near the floor.
      c.fillStyle = '#050505';
      for (let x = 0; x < w; x += 12 + random() * 30) c.fillRect(x, top + height * (0.72 + random() * 0.1), 6 + random() * 14, height);
    }
  });
}

function panelTexture() {
  return canvasTexture(256, 256, (c, w, h) => {
    c.fillStyle = '#7d848a';
    c.fillRect(0, 0, w, h);
    c.fillStyle = '#5d646a';
    for (let x = 0; x < w; x += 64) c.fillRect(x, 0, 3, h);
    for (let y = 0; y < h; y += 128) c.fillRect(0, y, w, 2);
  });
}

// The tower's sign: the club's mark and name over the building's own.
function signTexture() {
  const draw = (c, w, h) => {
    c.clearRect(0, 0, w, h);
    drawMark(c, w * 0.12, h * 0.36, h * 0.6, CLUB.silver, '#eef0f2');
    c.fillStyle = '#e6e8eb';
    c.font = lettering(Math.round(h * 0.42));
    c.textAlign = 'left';
    c.textBaseline = 'middle';
    fitText(c, CLUB.name, w * 0.2, h * 0.38, w * 0.78);
    c.fillStyle = '#c3c7cc';
    c.font = '600 46px "Barlow Condensed", "Arial Narrow", Arial, sans-serif';
    c.textAlign = 'center';
    fitText(c, 'P E R F O R M A N C E   C E N T E R', w / 2, h * 0.82, w * 0.94);
  };
  return letteredTexture(canvasTexture(1024, 256, draw), draw);
}

export function buildTeamBuilding(parent, shadows) {
  const B = LAYOUT.building;
  const batch = new StaticBatch('team-building', palette);
  const dark = materials.darkMetal(), concrete = materials.concrete(), silver = materials.silver();
  const panel = new THREE.MeshStandardMaterial({ color: '#5d656d', roughness: 0.5, metalness: 0.45, map: panelTexture() });
  panel.map.wrapS = panel.map.wrapT = THREE.RepeatWrapping;
  const roof = standard('#5a5f63', 0.85, 0.1);
  const glass = new THREE.MeshStandardMaterial({
    color: '#aebdc7', roughness: 0.05, metalness: 0.9,
    emissive: '#ffffff', emissiveMap: interiorTexture(), emissiveIntensity: 0.05,
  });
  // Scene z: the facade faces north (-z) toward the fields.
  const front = sceneZ(B.front), back = sceneZ(B.back), depth = back - front;
  const width = B.east - B.west, cx = (B.west + B.east) / 2, cz = (front + back) / 2;

  // Core volume behind the glass (dark), with the stair / lobby tower at the west end.
  batch.block(dark, cx, 0, cz + 0.6, width, B.height, depth - 1.2);
  const towerW = 11;
  batch.block(panel, B.west + towerW / 2, 0, cz, towerW, B.height + 2.2, depth + 0.4);
  // Glass curtain wall on the field side, split by a dark floor band.
  const glassX0 = B.west + towerW, glassW = B.east - glassX0 - 3;
  const glassGeometry = new THREE.PlaneGeometry(glassW, B.height - 0.5);
  glassGeometry.attributes.uv.array.forEach((v, i, a) => { if (i % 2 === 0) a[i] = v * 2; });
  glass.emissiveMap.wrapS = THREE.RepeatWrapping;
  const glassMesh = new THREE.Mesh(glassGeometry, glass);
  glassMesh.rotation.y = Math.PI;
  glassMesh.position.set(glassX0 + glassW / 2, (B.height - 0.5) / 2 + 0.15, front - 0.02);
  glassMesh.receiveShadow = true;
  parent.add(glassMesh);
  batch.block(dark, glassX0 + glassW / 2, 4.35, front - 0.12, glassW, 0.55, 0.3);
  // Vertical mullions every ~1.6 yd.
  const bays = Math.round(glassW / 1.6);
  for (let i = 0; i <= bays; i++) {
    batch.block(silver, glassX0 + i * glassW / bays, 0.1, front - 0.1, 0.07, B.height - 0.4, 0.18);
  }
  for (const y of [0.9, 3.4, 5.4, 8.1]) batch.block(silver, glassX0 + glassW / 2, y, front - 0.09, glassW, 0.06, 0.12);
  // East end: solid panel block.
  batch.block(panel, B.east - 1.5, 0, cz, 3, B.height + 0.4, depth + 0.2);
  // Wide roof overhang with a silver fascia and slim columns.
  const roofFront = front - B.overhang;
  batch.block(roof, cx + 1, B.height, (roofFront + back) / 2, width + 4, 0.45, back - roofFront + 0.5);
  // Light metal soffit under the overhang so it does not read as a black slab.
  batch.block(standard('#b9bdc0', 0.6, 0.3), cx + 1, B.height - 0.04, roofFront + B.overhang / 2 + 0.1, width + 3.8, 0.05, B.overhang + 0.3);
  batch.block(silver, cx + 1, B.height - 0.05, roofFront - 0.25, width + 4, 0.6, 0.12);
  for (let x = glassX0 + 2; x < B.east - 3; x += 8) {
    batch.tube(silver, [x, 0, roofFront + 0.6], [x, B.height, roofFront + 0.6], 0.13, { segments: 10 });
  }
  // Rooftop mechanical units.
  for (const [x, w] of [[-20, 6], [-4, 4], [12, 7]]) batch.block(standard('#8a8f93', 0.7, 0.3), x, B.height + 0.45, cz + 3, w, 1.6, 4);
  // Entrance: doors and a concrete apron / walkway toward the fields.
  // Entrance: glass doors in a dark frame under a canopy.
  batch.block(standard('#1c242c', 0.35, 0.6), 2, 0, front - 0.1, 6.3, 3.15, 0.12);
  for (const x of [-0.6, 1.0, 3.0, 4.6]) batch.block(glass, x, 0.05, front - 0.18, 1.5, 2.9, 0.04);
  batch.block(silver, 2, 3.1, front - 1.3, 7, 0.18, 2.6);
  batch.block(concrete, cx, -0.04, front - 3.2, width + 6, 0.1, 6.4);
  batch.block(concrete, 2, -0.035, front - 8.5, 4, 0.1, 6);
  batch.build(parent, { castShadow: true, receiveShadow: true });

  const sign = new THREE.Mesh(new THREE.PlaneGeometry(9.5, 2.4), new THREE.MeshStandardMaterial({
    map: signTexture(), transparent: true, roughness: 0.4, metalness: 0.7, color: '#ffffff',
  }));
  sign.rotation.y = Math.PI;
  sign.position.set(B.west + towerW / 2, B.height - 0.6, front - 0.23);
  parent.add(sign);
  shadows.add(cx, front - 1.0, width + 2, 3.0, { strength: 0.55 });
  return { glass };
}

// ---------------------------------------------------------------------------
// Indoor fieldhouse beyond the north-east trees: the silhouette that says an
// NFL club trains here. Pale ribbed cladding over a navy base, a clerestory
// of translucent panels under the eaves (lit from inside after dark), a
// shallow barrel roof, and the club's mark on the gable facing the fields.

function claddingTexture() {
  // 8 yd of wall across, the full gable height up (v = y / crown).
  const random = makeRandom(4711);
  return canvasTexture(256, 512, (c, w, h) => {
    c.fillStyle = '#dde1e3';
    c.fillRect(0, 0, w, h);
    // Standing ribs every half yard: a lit edge and a shaded one.
    for (let x = 0; x < w; x += 16) {
      c.fillStyle = 'rgba(255,255,255,0.22)'; c.fillRect(x, 0, 2, h);
      c.fillStyle = 'rgba(0,0,0,0.16)'; c.fillRect(x + 3, 0, 2, h);
    }
    // Rain streaks from the eaves and a little grime near the ground.
    for (let i = 0; i < 40; i++) {
      const x = random() * w, len = h * (0.1 + random() * 0.4);
      const top = h * (1 - LAYOUT.fieldhouse.eaves / LAYOUT.fieldhouse.crown);
      const g = c.createLinearGradient(0, top, 0, top + len);
      g.addColorStop(0, `rgba(70,74,70,${0.05 + random() * 0.08})`);
      g.addColorStop(1, 'rgba(70,74,70,0)');
      c.fillStyle = g;
      c.fillRect(x, top, 2 + random() * 5, len);
    }
    // The navy base, 3 yd tall.
    const base = h * 3 / LAYOUT.fieldhouse.crown;
    c.fillStyle = CLUB.navy;
    c.fillRect(0, h - base, w, base);
    c.fillStyle = 'rgba(255,255,255,0.08)';
    for (let x = 0; x < w; x += 16) c.fillRect(x, h - base, 2, base);
  });
}

function gableSign() {
  const draw = (c, w, h) => {
    c.clearRect(0, 0, w, h);
    drawMark(c, h * 0.42, h * 0.52, h * 0.78, CLUB.navy, CLUB.silver);
    c.fillStyle = CLUB.navy;
    c.font = lettering(Math.round(h * 0.62));
    c.textAlign = 'left';
    c.textBaseline = 'middle';
    fitText(c, CLUB.name, h * 0.88, h * 0.56, w - h * 0.95);
  };
  return letteredTexture(canvasTexture(1024, 192, draw), draw);
}

export function buildFieldhouse(parent) {
  const H = LAYOUT.fieldhouse;
  const x0 = H.west, x1 = H.east, south = sceneZ(H.south), north = sceneZ(H.north);
  const span = x1 - x0, rise = H.crown - H.eaves, R = (span * span / 4 + rise * rise) / (2 * rise);
  const cx = (x0 + x1) / 2, cy = H.crown - R, half = Math.asin(span / 2 / R);
  const arch = Array.from({ length: 25 }, (_, i) => {
    const a = -half + 2 * half * i / 24;
    return [cx + R * Math.sin(a), cy + R * Math.cos(a)];
  });
  // Triangles wound to face `out`; u and v in yards, scaled by the texture.
  const build = (tris, uScale, vScale) => {
    const position = [], uv = [];
    for (const [a, b, c, out, ua, ub, uc] of tris) {
      const ab = new THREE.Vector3().subVectors(b, a), ac = new THREE.Vector3().subVectors(c, a);
      const flip = ab.cross(ac).dot(out) < 0;
      for (const [p, u] of flip ? [[a, ua], [c, uc], [b, ub]] : [[a, ua], [b, ub], [c, uc]]) {
        position.push(p.x, p.y, p.z);
        uv.push(u[0] * uScale, u[1] * vScale);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geometry.computeVertexNormals();
    return geometry;
  };
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const walls = [];
  const quad = (a, b, c, d, out, ua, ub, uc, ud) => walls.push([a, b, c, out, ua, ub, uc], [a, c, d, out, ua, uc, ud]);
  // Long walls (u along the wall, v up).
  for (const [x, out] of [[x0, V(-1, 0, 0)], [x1, V(1, 0, 0)]]) {
    const L = south - north;
    quad(V(x, 0, south), V(x, 0, north), V(x, H.eaves, north), V(x, H.eaves, south), out, [0, 0], [L, 0], [L, H.eaves], [0, H.eaves]);
  }
  // Gable ends: a fan from a bottom corner, up the arch.
  for (const [z, out] of [[south, V(0, 0, 1)], [north, V(0, 0, -1)]]) {
    const ring = [[x0, 0], [x1, 0], ...arch.slice().reverse()];
    for (let i = 1; i < ring.length - 1; i++) {
      walls.push([V(...ring[0], z), V(...ring[i], z), V(...ring[i + 1], z), out, [ring[0][0] - x0, ring[0][1]], [ring[i][0] - x0, ring[i][1]], [ring[i + 1][0] - x0, ring[i + 1][1]]]);
    }
  }
  const clad = new THREE.MeshStandardMaterial({ map: claddingTexture(), roughness: 0.62, metalness: 0.25 });
  clad.map.wrapS = THREE.RepeatWrapping;
  const wallMesh = new THREE.Mesh(build(walls, 1 / 8, 1 / H.crown), clad);
  // The roof: the arch carried the length of the hall, a yard past each gable.
  const roof = [];
  for (let i = 0; i < arch.length - 1; i++) {
    const [ax, ay] = arch[i], [bx, by] = arch[i + 1];
    const out = V((ax + bx) / 2 - cx, (ay + by) / 2 - cy, 0).normalize();
    const a = V(ax, ay + 0.15, south + 1), b = V(bx, by + 0.15, south + 1), c = V(bx, by + 0.15, north - 1), d = V(ax, ay + 0.15, north - 1);
    roof.push([a, b, c, out, [0, 0], [0, 0], [0, 0]], [a, c, d, out, [0, 0], [0, 0], [0, 0]]);
  }
  const roofGeometry = build(roof, 1, 1);
  // Smooth the barrel: average the facet normals along the arch.
  const rn = roofGeometry.attributes.normal, rp = roofGeometry.attributes.position;
  for (let i = 0; i < rn.count; i++) {
    const n = V(rp.getX(i) - cx, rp.getY(i) - cy, 0).normalize();
    rn.setXYZ(i, n.x, n.y, n.z);
  }
  const roofMesh = new THREE.Mesh(roofGeometry, standard('#aeb4b8', 0.42, 0.55));
  // Clerestory: translucent panels along both long walls under the eaves.
  const glazing = new THREE.MeshStandardMaterial({ color: '#dfe5e8', roughness: 0.3, metalness: 0.1, emissive: '#ffe9c8', emissiveIntensity: 0 });
  const strip = [];
  for (const [x, out] of [[x0 - 0.05, V(-1, 0, 0)], [x1 + 0.05, V(1, 0, 0)]]) {
    for (let z = south - 2; z > north + 2; z -= 6) {
      const a = V(x, H.eaves - 3, z), b = V(x, H.eaves - 3, z - 5.4), c = V(x, H.eaves - 0.8, z - 5.4), d = V(x, H.eaves - 0.8, z);
      strip.push([a, b, c, out, [0, 0], [0, 0], [0, 0]], [a, c, d, out, [0, 0], [0, 0], [0, 0]]);
    }
  }
  const glazingMesh = new THREE.Mesh(build(strip, 1, 1), glazing);
  // High on the gable, where it clears the trees in front.
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(30, 5.6), new THREE.MeshStandardMaterial({ map: gableSign(), transparent: true, roughness: 0.6, alphaTest: 0.02 }));
  sign.position.set(cx, H.eaves + 2, south + 0.06);
  const group = new THREE.Group();
  group.name = 'fieldhouse';
  for (const mesh of [wallMesh, roofMesh, glazingMesh, sign]) {
    mesh.name = 'fieldhouse';
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
  }
  parent.add(group);
  return { group, glazing };
}

// ---------------------------------------------------------------------------
// Windscreen fence on chain-link posts

// Windscreen fabric in the club's navy, a panel every 24 yd: the name, the
// mark, the name, the mark, in white, between hemmed and grommeted edges.
const SCREEN_PANEL = 24;
function windscreenTexture() {
  const draw = (c, w, h) => {
    c.fillStyle = CLUB.navy;
    c.fillRect(0, 0, w, h);
    // Weave and vertical folds.
    for (let x = 0; x < w; x += 2) {
      c.fillStyle = `rgba(0,0,0,${0.05 + 0.05 * Math.sin(x * 0.11 / 8)})`;
      c.fillRect(x, 0, 1, h);
    }
    for (let y = 9; y < h - 9; y += 2) {
      c.fillStyle = 'rgba(255,255,255,0.025)';
      c.fillRect(0, y, w, 1);
    }
    c.fillStyle = '#f4f5f6';
    c.font = lettering(Math.round(h * 0.52));
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    for (let k = 0; k < 2; k++) {
      fitText(c, CLUB.name, w * (0.25 + 0.5 * k), h * 0.54, w * 0.28);
      drawMark(c, w * 0.5 * k, h * 0.52, h * 0.62, CLUB.silver, CLUB.white);
      if (k === 0) drawMark(c, w, h * 0.52, h * 0.62, CLUB.silver, CLUB.white);   // the half that wraps
    }
    // Hems with grommets.
    c.fillStyle = '#0a1a2e';
    c.fillRect(0, 0, w, 7);
    c.fillRect(0, h - 7, w, 7);
    c.fillStyle = '#9aa29c';
    for (let x = 16; x < w; x += 64) {
      c.beginPath(); c.arc(x, 3.5, 2.2, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.arc(x, h - 3.5, 2.2, 0, Math.PI * 2); c.fill();
    }
  };
  return letteredTexture(canvasTexture(2048, 128, draw), draw);
}

function chainLinkTexture() {
  return canvasTexture(64, 64, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    c.strokeStyle = '#b6bcbf';
    c.lineWidth = 3;
    c.beginPath();
    c.moveTo(0, 0); c.lineTo(w, h); c.moveTo(w, 0); c.lineTo(0, h);
    c.stroke();
  });
}

export function buildFence(parent) {
  const F = LAYOUT.fence, B = LAYOUT.building;
  const batch = new StaticBatch('fence', palette);
  const post = materials.galvanized();
  // The windscreens take the baked sun shadow (env/venueshadow.js): tree and pole shadows fall across them.
  const fabric = bowlShaded(new THREE.MeshStandardMaterial({ color: '#ffffff', map: windscreenTexture(), roughness: 0.95, side: THREE.DoubleSide }));
  fabric.map.wrapS = THREE.RepeatWrapping;
  const link = new THREE.MeshStandardMaterial({
    color: '#c2c7c9', map: chainLinkTexture(), roughness: 0.5, metalness: 0.6, transparent: false,
    alphaTest: 0.35, alphaToCoverage: true, side: THREE.DoubleSide,
  });
  link.map.wrapS = link.map.wrapT = THREE.RepeatWrapping;
  // Its mesh is finer than a texel of the baked sun shadow: left out of it.
  link.userData.baked = false;
  const height = 2.75, screen = 2.05;
  // Polyline runs (scene coordinates), south side split around the building.
  const runs = [
    [[B.west, F.south], [F.west, F.south], [F.west, F.north], [F.east, F.north], [F.east, F.south], [B.east + 1, F.south]],
  ];
  for (const run of runs) {
    for (let i = 0; i < run.length - 1; i++) {
      const [x0, z0] = run[i], [x1, z1] = run[i + 1];
      const a = new THREE.Vector3(x0, 0, sceneZ(z0)), b = new THREE.Vector3(x1, 0, sceneZ(z1));
      const length = a.distanceTo(b), dir = b.clone().sub(a).normalize();
      const yaw = Math.atan2(-dir.z, dir.x);
      const mid = a.clone().add(b).multiplyScalar(0.5);
      const count = Math.max(1, Math.round(length / 3.2));
      for (let k = 0; k <= count; k++) {
        const p = a.clone().lerp(b, k / count);
        batch.tube(post, [p.x, 0, p.z], [p.x, height, p.z], 0.042, { segments: 6 });
      }
      batch.tube(post, [a.x, height, a.z], [b.x, height, b.z], 0.03, { segments: 6 });
      batch.tube(post, [a.x, 0.08, a.z], [b.x, 0.08, b.z], 0.02, { segments: 5 });
      // Windscreen panel and the chain link above it.
      const screenGeometry = new THREE.PlaneGeometry(length, screen);
      screenGeometry.attributes.uv.array.forEach((v, i, arr) => { if (i % 2 === 0) arr[i] = v * length / SCREEN_PANEL; });
      batch.place(fabric, screenGeometry, mid.x, screen / 2 + 0.04, mid.z, { yaw });
      const linkGeometry = new THREE.PlaneGeometry(length, height - screen);
      linkGeometry.attributes.uv.array.forEach((v, i, arr) => { arr[i] = i % 2 === 0 ? v * length / 0.09 : v * (height - screen) / 0.09; });
      batch.place(link, linkGeometry, mid.x, screen + (height - screen) / 2, mid.z, { yaw });
    }
  }
  batch.build(parent, { castShadow: true, receiveShadow: true });
}

// ---------------------------------------------------------------------------
// Light poles (~25 yd, three-fixture heads aimed at the main field)

// Each pole is one mesh (lenses and all: they glow through the palette's
// lamp term), so that one standing between a camera and the play can be
// hidden (see Environment.clearView). A hidden pole is drawn with no colour
// and no depth, and so still casts: its shadow stays on the grass, by day
// through the baked sun shadow (env/venueshadow.js), at night from the banks.
const SHADOW_ONLY = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
const LENS = new THREE.MeshStandardMaterial({ color: '#d9dde0', roughness: 0.2, metalness: 0.1 });
LENS.userData.lamp = 1;

export function buildLightPoles(parent, shadows) {
  const poles = [];
  // The footing's concrete is plain (the weathered kind is a draw call of its own).
  const steel = materials.galvanized(), housing = standard('#2b3035', 0.55, 0.5), concrete = standard('#a9a69c', 0.93, 0), lens = LENS;
  const heads = [];
  const H = LAYOUT.poleHeight;
  for (const pole of LAYOUT.poles) {
    const batch = new StaticBatch('light-pole', palette);
    const x = pole.x, z = sceneZ(pole.z);
    // Aim inside the near hash, a little toward the near goal line, so the
    // four wide beams overlap into an even field with brighter pools.
    const aim = new THREE.Vector3(pole.x < 0 ? -5 : 5, 0, sceneZ(pole.z < 60 ? 30 : 90));
    const toAim = aim.clone().sub(new THREE.Vector3(x, H, z));
    const yaw = Math.atan2(-toAim.z, toAim.x);
    batch.block(concrete, x, 0, z, 1.1, 0.35, 1.1);
    batch.tube(steel, [x, 0, z], [x, H, z], 0.3, { top: 0.17, segments: 12 });
    batch.block(standard('#8c9296', 0.5, 0.5), x + 0.35, 1.1, z, 0.25, 0.7, 0.45, yaw);
    batch.setFrame(x, H, z, yaw);
    batch.box(steel, 0.25, 0.1, 0, 0.22, 0.22, 4.6);
    batch.box(steel, 0.25, -0.5, 0, 0.12, 1.2, 0.12);
    const pitch = Math.atan2(-toAim.y, Math.hypot(toAim.x, toAim.z));
    for (const lateral of [-1.5, 0, 1.5]) {
      batch.place(housing, UNIT_BOX, 0.75, 0.2, lateral, { yaw: 0, roll: -pitch, scale: [0.55, 0.95, 1.15] });
      batch.place(lens, UNIT_PLANE_X, 0.75 + 0.29 * Math.cos(pitch), 0.2 - 0.29 * Math.sin(pitch), lateral, { roll: -pitch, scale: [1, 0.8, 1.0] });
      batch.place(housing, UNIT_BOX, 0.95, 0.66, lateral, { roll: -pitch - 0.25, scale: [0.6, 0.05, 1.2] });
    }
    batch.clearFrame();
    const headPosition = new THREE.Vector3(x, H, z).add(new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw)).multiplyScalar(0.9));
    heads.push({ position: headPosition, aim, yaw });
    shadows.add(x, z, 1.8, 1.8, { strength: 0.5 });
    const meshes = batch.build(parent, { castShadow: true }), own = meshes.map(mesh => mesh.material);
    poles.push({ x, z, meshes, hide(hidden) { meshes.forEach((mesh, i) => { mesh.material = hidden ? SHADOW_ONLY : own[i]; }); } });
  }
  // The lens material itself is the stadium's lamp banks' (and sets the poles' glow).
  return { heads, lens: LENS_GLOW, poles };
}
const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);
// A unit plane facing local +x (lens fronts).
const UNIT_PLANE_X = new THREE.PlaneGeometry(1, 1).rotateY(Math.PI / 2);

// The soft glow round a lamp seen at night, as an additive sprite material
// (one per colour, shared by every lamp of that colour).
let glowTexture = null;
const glowMaterials = new Map();
export function glowMaterial(color = '#ffffff') {
  glowTexture ||= canvasTexture(128, 128, (c, w, h) => {
    const g = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    g.addColorStop(0, 'rgba(255,255,255,0.9)');
    g.addColorStop(0.12, 'rgba(235,242,255,0.3)');
    g.addColorStop(0.45, 'rgba(200,215,255,0.06)');
    g.addColorStop(1, 'rgba(200,215,255,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
  });
  if (!glowMaterials.has(color)) glowMaterials.set(color, new THREE.SpriteMaterial({ map: glowTexture, color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
  return glowMaterials.get(color);
}

// Glow sprites and faint beams that make the poles read at night.
export function buildLampGlow(parent, heads) {
  // Soft light shafts: brightest near the lamp, fading along the beam and
  // toward the silhouette edges of the cone.
  const beamMaterial = new THREE.ShaderMaterial({
    uniforms: { beamColor: { value: new THREE.Color('#cfdcff') }, beamStrength: { value: 0.024 } },
    vertexShader: /* glsl */`
      varying float vAlong;
      varying float vFacing;
      void main() {
        vAlong = clamp(-position.y / 40.0, 0.0, 1.0);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vec3 n = normalize(normalMatrix * normal);
        vFacing = abs(dot(n, normalize(-mv.xyz)));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 beamColor;
      uniform float beamStrength;
      varying float vAlong;
      varying float vFacing;
      void main() {
        float a = beamStrength * pow(1.0 - vAlong, 2.0) * smoothstep(0.0, 0.12, vAlong) * vFacing * vFacing * vFacing;
        gl_FragColor = vec4(beamColor * a, 1.0);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
  const group = new THREE.Group();
  group.name = 'lamp-glow';
  for (const head of heads) {
    const sprite = new THREE.Sprite(glowMaterial());
    sprite.position.copy(head.position).add(new THREE.Vector3(0, 0.25, 0));
    sprite.scale.setScalar(9);
    group.add(sprite);
    const length = head.position.distanceTo(head.aim) * 0.85;
    const beam = new THREE.Mesh(new THREE.ConeGeometry(9, length, 24, 1, true), beamMaterial);
    beam.geometry.translate(0, -length / 2, 0);
    beam.position.copy(head.position);
    beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), head.aim.clone().sub(head.position).normalize());
    group.add(beam);
  }
  group.visible = false;
  parent.add(group);
  return group;
}

// ---------------------------------------------------------------------------
// Scaffold film tower at the north-west corner (~12 yd platform)

export function buildFilmTower(parent, shadows) {
  const T = LAYOUT.tower;
  const batch = new StaticBatch('film-tower', palette);
  const steel = materials.galvanized(), deck = standard('#4b4f52', 0.8, 0.2), black = standard('#15181b', 0.5, 0.3);
  const x0 = T.x, z0 = sceneZ(T.z), s = 1.1, H = T.height, level = 2;
  batch.setFrame(x0, 0, z0, Math.PI / 4);
  const corners = [[-s, -s], [s, -s], [s, s], [-s, s]];
  for (const [x, z] of corners) {
    batch.tube(steel, [x, 0, z], [x, H + 1.1, z], 0.045, { segments: 6 });
    batch.box(steel, x, 0.02, z, 0.3, 0.04, 0.3);
  }
  for (let y = level; y <= H; y += level) {
    for (let i = 0; i < 4; i++) {
      const [ax, az] = corners[i], [bx, bz] = corners[(i + 1) % 4];
      batch.tube(steel, [ax, y, az], [bx, y, bz], 0.035, { segments: 5 });
      // Diagonal braces alternate direction every level.
      const flip = (y / level + i) % 2 === 0;
      batch.tube(steel, [ax, y - (flip ? level : 0), az], [bx, y - (flip ? 0 : level), bz], 0.025, { segments: 5 });
    }
  }
  // Ladder on the field side.
  for (const side of [-0.25, 0.25]) batch.tube(steel, [s + 0.06, 0, side], [s + 0.06, H, side], 0.02, { segments: 4 });
  for (let y = 0.3; y < H; y += 0.33) batch.tube(steel, [s + 0.06, y, -0.25], [s + 0.06, y, 0.25], 0.012, { segments: 4 });
  // Platform, guard rails, toe boards, camera on a tripod and an operator.
  batch.box(deck, 0, H, 0, 2 * s + 0.5, 0.12, 2 * s + 0.5);
  for (const rail of [0.55, 1.05]) {
    for (let i = 0; i < 4; i++) {
      const [ax, az] = corners[i], [bx, bz] = corners[(i + 1) % 4];
      batch.tube(steel, [ax * 1.1, H + rail, az * 1.1], [bx * 1.1, H + rail, bz * 1.1], 0.025, { segments: 5 });
    }
  }
  batch.box(black, 0.3, H + 1.25, 0.3, 0.45, 0.32, 0.25, -Math.PI / 4);
  for (const a of [0, 2.1, 4.2]) batch.tube(black, [0.3, H + 1.08, 0.3], [0.3 + Math.cos(a) * 0.35, H + 0.06, 0.3 + Math.sin(a) * 0.35], 0.015, { segments: 4 });
  batch.tube(materials.navy(), [-0.4, H + 0.06, -0.3], [-0.4, H + 1.05, -0.3], 0.17, { segments: 8 });
  batch.place(standard('#c79a76', 0.7, 0), new THREE.SphereGeometry(0.11, 10, 8), -0.4, H + 1.2, -0.3);
  batch.place(materials.navy(), new THREE.SphereGeometry(0.12, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), -0.4, H + 1.24, -0.3);
  batch.clearFrame();
  batch.build(parent, { castShadow: true });
  shadows.add(x0, z0, 3.4, 3.4, { yaw: Math.PI / 4, strength: 0.45 });
}

