import * as THREE from '../../vendor/three.module.js';
import { StaticBatch, canvasTexture, makeFbm, makeRandom, sceneZ, standard } from './common.js';
import { glowMaterial, palette } from './facility.js';
import { bowlShaded } from './bowl.js';
import { CLUB, drawMark, fitText, letteredTexture, lettering } from './club.js';

// Everything beyond the fence but the trees (env/trees.js): gentle hills, a
// parking lot and a few low buildings on the horizon. No city skyline.

export const GROUND_CENTER = { x: 18, z: 60 };   // simulation coordinates
export const GROUND_RADIUS = 232;

// ---------------------------------------------------------------------------
// Terrain: gentle hills round the site, wooded (env/trees.js)

const rolling = makeFbm(6021, 8, 5);

// The ground's height at (x, z) from GROUND_CENTER, scene axes.
export function terrainHeight(x, z) {
  const r = Math.hypot(x, z), n = rolling((x + 2000) / 260, (z + 2000) / 260);
  if (r < GROUND_RADIUS) return -0.35;
  return THREE.MathUtils.smoothstep(r, GROUND_RADIUS + 8, 620) * (6 + 30 * n) + (n - 0.5) * 2 * Math.min(1, (r - GROUND_RADIUS) / 30);
}

export function buildTerrain(parent) {
  const geometry = new THREE.RingGeometry(GROUND_RADIUS - 6, 1100, 180, 28);
  geometry.rotateX(-Math.PI / 2);
  const pos = geometry.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const field = new THREE.Color(), a = new THREE.Color('#5d7440'), b = new THREE.Color('#7b8a4d'), c = new THREE.Color('#3f5a33'), wood = new THREE.Color('#22301a');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i), r = Math.hypot(x, z);
    pos.setY(i, terrainHeight(x, z));
    const patch = rolling((x + 900) / 70, (z + 300) / 70);
    // Meadows near by; under the woods on the hills, the dark of the forest floor.
    field.copy(a).lerp(patch > 0.55 ? b : c, Math.abs(patch - 0.5) * 2).lerp(wood, 0.35 + 0.6 * THREE.MathUtils.smoothstep(r, 330, 560));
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
