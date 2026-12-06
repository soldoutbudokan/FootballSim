import * as THREE from '../../vendor/three.module.js';
import { StaticBatch, canvasTexture, sceneZ } from './common.js';
import { applyBowlShade, bowlShaded } from './bowl.js';
import { bakeFigure, FIGURE_POSES } from '../athletes/figures.js';
import { FONT, drawMark } from './club.js';

// The stadium: a two-tier bowl around the main field with a ring roof, a full
// house, LED ribbon and video boards, lamps along the roof edge and both
// teams' sidelines. It is built once, the first time the venue is chosen.
//
// The bowl is one profile (offset from the field wall, height) swept round a
// rounded rectangle, so every stand, wall and fascia is a strip of it. The
// crowd is not geometry: the stands are four such strips and each spectator
// is drawn by their shader from the seat's row and number (see CROWD below),
// which costs the same whether the house holds five people or seventy
// thousand.
//
// Scene units are yards. The field runs from scene z = 0 (the back of the
// near end zone) to -120; the bowl is centred on the 50.

export const STADIUM = {
  // The field wall: half extents (x, z) about the centre and corner radius.
  inner: { hx: 36, hz: 80, r: 16 },
  centreZ: -60,
  wall: 2,
  // Stands, front to back: offset of the first row from the wall, rows,
  // height of the first row, rise per yard, share of seats taken, and the
  // light the back rows keep under whatever hangs over them.
  bands: [
    { d: 0.8, rows: 10, y: 2.2, slope: 0.5, fill: 0.97, shade: [1, 1] },
    { d: 11.2, rows: 14, y: 7.0, slope: 0.5, fill: 0.96, shade: [1, 0.5] },
    { d: 23.0, rows: 14, y: 18.4, slope: 0.62, fill: 0.93, shade: [1, 0.9] },
    { d: 37.0, rows: 14, y: 26.6, slope: 0.62, fill: 0.88, shade: [0.9, 0.6] },
  ],
  // The roof: a ring from `outer` in to `inner` (offsets), its edge at `y`.
  canopy: { inner: 38, outer: 53, y: 42 },
};

const SEAT = 0.55;        // yards per seat along a row
const ROW = 0.9;          // yards per row, front to back
const SEGMENT_U = 512;    // each side and corner numbers its seats from here

// The wall's line, sampled round the bowl (east side first, toward scene +z).
// A sample: the point on the wall, the outward normal, which of the eight
// sides and corners it belongs to, and how far along that one it is (yards on
// a side, radians in a corner).
function ringSamples() {
  const { hx, hz, r } = STADIUM.inner, cz = STADIUM.centreZ, out = [];
  const side = (x0, z0, x1, z1, nx, nz, seg) => {
    const length = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.round(length / 16));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      out.push({ x: x0 + (x1 - x0) * t, z: z0 + (z1 - z0) * t, nx, nz, seg, straight: true, s: length * t });
    }
  };
  const corner = (cx, cz0, a0, seg) => {
    for (let i = 0; i <= 8; i++) {
      const a = a0 + Math.PI / 2 * i / 8;
      out.push({ x: cx + Math.cos(a) * r, z: cz0 + Math.sin(a) * r, nx: Math.cos(a), nz: Math.sin(a), seg, straight: false, s: Math.PI / 2 * i / 8 });
    }
  };
  side(hx, cz - (hz - r), hx, cz + (hz - r), 1, 0, 0);
  corner(hx - r, cz + (hz - r), 0, 1);
  side(hx - r, cz + hz, -(hx - r), cz + hz, 0, 1, 2);
  corner(-(hx - r), cz + (hz - r), Math.PI / 2, 3);
  side(-hx, cz + (hz - r), -hx, cz - (hz - r), -1, 0, 4);
  corner(-(hx - r), cz - (hz - r), Math.PI, 5);
  side(-(hx - r), cz - hz, hx - r, cz - hz, 0, -1, 6);
  corner(hx - r, cz - (hz - r), Math.PI * 1.5, 7);
  return out;
}

// Strips of the bowl's profile swept round the ring, for one material.
class Loft {
  constructor(samples) {
    this.samples = samples;
    this.position = [];
    this.normal = [];
    this.uv = [];
    this.info = [];
    this.index = [];
  }

  // One strip from profile point a = [offset, height] to b. Walking from a to
  // b, the visible side is on the left as seen with the field to the left: a
  // stand rises away from the field, a wall goes up, a ceiling comes back in.
  // u runs along the bowl (yards / uScale, measured at offset dRef), v goes
  // from v0 at a to v1 at b. `info`: [value at a, value at b, constant].
  strip(a, b, { uScale = 1, v0 = 0, v1 = 1, dRef = (a[0] + b[0]) / 2, info = null } = {}) {
    const dd = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dd, dy) || 1, S = this.samples, r = STADIUM.inner.r;
    for (let i = 0; i < S.length - 1; i++) {
      if (S[i].seg !== S[i + 1].seg) continue;
      const base = this.position.length / 3;
      for (const s of [S[i], S[i + 1]]) {
        const along = s.straight ? s.s : s.s * (r + dRef);
        for (const [point, v, k] of [[a, v0, 0], [b, v1, 1]]) {
          this.position.push(s.x + s.nx * point[0], point[1], s.z + s.nz * point[0]);
          this.normal.push(-s.nx * dy / length, dd / length, -s.nz * dy / length);
          this.uv.push(s.seg * SEGMENT_U + along / uScale, v);
          if (info) this.info.push(info[k], info[2], -s.nx, -s.nz);
        }
      }
      this.index.push(base, base + 2, base + 1, base + 2, base + 3, base + 1);
    }
    return this;
  }

  // Consecutive points of a profile as strips, v counting yards along it.
  profile(points, options = {}) {
    let v = 0;
    for (let i = 0; i < points.length - 1; i++) {
      const length = Math.hypot(points[i + 1][0] - points[i][0], points[i + 1][1] - points[i][1]);
      this.strip(points[i], points[i + 1], { ...options, v0: v / (options.vScale || 1), v1: (v + length) / (options.vScale || 1) });
      v += length;
    }
    return this;
  }

  mesh(material, name) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    if (this.info.length) geometry.setAttribute('crowdInfo', new THREE.Float32BufferAttribute(this.info, 4));
    geometry.setIndex(this.index);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    return mesh;
  }
}

// --- the crowd -----------------------------------------------------------------
// uv is (seat, row). Every seat hashes to a spectator: there or not, a shirt
// (mostly the home colours), a skin tone, perhaps a cap, and a tempo to bob
// and cheer to. Aisles cut the rows every 26 seats and a vomitory opens under
// every other aisle. Far away, where a seat is smaller than a pixel, the
// drawing fades to what it averages to, so the stands do not shimmer.

const CROWD_PARS = /* glsl */`
uniform float crowdTime;
uniform float crowdCheer;
uniform float crowdFlash;
uniform vec3 crowdSpill;
varying vec2 vCrowd;
varying vec4 vCrowdInfo;
float crowdHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec3 crowdShirt(float h) {
  if (h < 0.3) return vec3(0.035, 0.085, 0.2);
  if (h < 0.54) return vec3(0.76, 0.76, 0.74);
  if (h < 0.64) return vec3(0.4, 0.43, 0.48);
  if (h < 0.68) return vec3(0.45, 0.035, 0.025);
  return 0.2 + 0.36 * (0.5 + 0.5 * cos(6.2831853 * (fract(h * 37.0) + vec3(0.0, 0.33, 0.67))));
}
`;

const CROWD_FRAGMENT = /* glsl */`
vec2 crowdCell = floor(vCrowd), crowdF = fract(vCrowd);
float crowdH1 = crowdHash(crowdCell), crowdH2 = crowdHash(crowdCell + 17.3), crowdH3 = crowdHash(crowdCell * 1.7 + 4.1);
float crowdFoot = max(max(abs(dFdx(vCrowd.x)), abs(dFdy(vCrowd.x))), max(abs(dFdx(vCrowd.y)), abs(dFdy(vCrowd.y))));
float crowdAisle = step(mod(crowdCell.x, 26.0), 1.5);
float crowdPortal = step(abs(mod(crowdCell.x + 25.0, 52.0) - 25.5), 3.1) * step(2.5, crowdCell.y) * step(crowdCell.y, 5.5);
float crowdThere = step(crowdH1, vCrowdInfo.y - 0.14 * step(0.72, crowdHash(floor(crowdCell / vec2(11.0, 6.0))))) * (1.0 - crowdAisle);
float crowdUp = clamp(crowdCheer * (0.5 + 1.0 * crowdH3), 0.0, 1.0);
float crowdBob = (0.012 + 0.085 * crowdUp) * sin(crowdTime * (4.0 + 5.0 * crowdH2) + crowdH1 * 60.0) + 0.1 * crowdUp;
float crowdTall = 1.0 + 0.32 * crowdUp;
vec2 crowdP = crowdF - vec2(0.5 + (crowdH3 - 0.5) * 0.12, 0.0);
float crowdBody = 1.0 - smoothstep(0.8, 1.0, length((crowdP - vec2(0.0, 0.36 * crowdTall + crowdBob)) / vec2(0.4, 0.33 * crowdTall)));
float crowdHead = 1.0 - smoothstep(0.72, 1.0, length((crowdP - vec2(0.0, 0.76 * crowdTall + crowdBob)) / vec2(0.19, 0.2)));
float crowdArms = step(0.55, crowdUp) * (1.0 - smoothstep(0.04, 0.085, abs(abs(crowdP.x) - 0.28 - (crowdP.y - 0.6) * 0.18))) * step(0.62, crowdP.y) * step(crowdP.y, 0.97);
vec3 crowdSeat = mix(vec3(0.03, 0.045, 0.08), vec3(0.06, 0.1, 0.19), smoothstep(0.5, 0.85, crowdF.y) * step(0.1, crowdF.x) * step(crowdF.x, 0.9));
vec3 crowdCloth = crowdShirt(crowdH2) * (0.72 + 0.5 * crowdH3);
vec3 crowdSkin = mix(vec3(0.6, 0.35, 0.21), vec3(0.15, 0.07, 0.04), smoothstep(0.35, 0.95, crowdHash(crowdCell + 3.3)));
vec3 crowdTop = crowdH3 < 0.3 ? crowdShirt(fract(crowdH2 * 7.0)) * 0.9 : crowdSkin;
vec3 crowdPerson = mix(mix(crowdCloth, crowdSkin, crowdArms), crowdTop, crowdHead);
float crowdMask = max(crowdBody, max(crowdHead, crowdArms)) * crowdThere;
vec3 crowdColor = mix(crowdSeat, crowdPerson, crowdMask);
// A seat under a pixel: its average. Many under one: the average of the house.
crowdColor = mix(crowdColor, mix(crowdSeat, mix(crowdCloth, crowdTop, 0.2), 0.78 * crowdThere), smoothstep(0.3, 0.9, crowdFoot));
crowdColor = mix(crowdColor, vec3(0.2, 0.21, 0.24) * (0.8 + 0.4 * crowdHash(floor(crowdCell / 6.0))), smoothstep(1.3, 3.2, crowdFoot));
vec3 crowdConcrete = vec3(0.27, 0.28, 0.29) * (0.82 + 0.3 * step(0.8, crowdF.y));
crowdColor = mix(crowdColor, crowdConcrete, max(crowdAisle, step(vCrowd.y, 0.3)) * (1.0 - smoothstep(1.3, 3.2, crowdFoot) * 0.5));
crowdColor = mix(crowdColor, vec3(0.012), crowdPortal);
diffuseColor.rgb = crowdColor * vCrowdInfo.x;
`;

// People sit upright: their fronts face the field, not the sky the stand
// slopes toward, and each is turned a little differently.
const CROWD_NORMAL = /* glsl */`
{
  vec2 crowdTurn = vCrowdInfo.zw + vec2(-vCrowdInfo.w, vCrowdInfo.z) * (crowdH1 - 0.5) * 0.9;
  vec3 crowdFront = normalize((viewMatrix * vec4(crowdTurn.x, 0.3, crowdTurn.y, 0.0)).xyz);
  normal = normalize(mix(normal, crowdFront, 0.6 * crowdMask * (1.0 - smoothstep(0.3, 0.9, crowdFoot))));
}
`;

// The floodlights' spill (the lamps point at the field, but nobody in the
// house sits in the dark) and, at night, the flashes of cameras.
const CROWD_EMISSIVE = /* glsl */`
totalEmissiveRadiance += diffuseColor.rgb * crowdSpill;
{
  float crowdPop = step(1.0 - 0.0016 * crowdFlash, crowdHash(crowdCell + floor(crowdTime * 15.0) * vec2(7.31, 3.17))) * crowdThere;
  totalEmissiveRadiance += vec3(20.0, 21.0, 24.0) * crowdPop * mix(crowdHead, 0.5, smoothstep(0.3, 0.9, crowdFoot));
}
`;

function crowdMaterial() {
  const uniforms = {
    crowdTime: { value: 0 }, crowdCheer: { value: 0.12 }, crowdFlash: { value: 0 },
    crowdSpill: { value: new THREE.Color(0, 0, 0) },
  };
  const material = new THREE.MeshStandardMaterial({ name: 'crowd', color: '#ffffff', roughness: 0.88, metalness: 0 });
  material.userData.uniforms = uniforms;
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = 'attribute vec4 crowdInfo;\nvarying vec2 vCrowd;\nvarying vec4 vCrowdInfo;\n'
      + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvCrowd = uv;\nvCrowdInfo = crowdInfo;');
    shader.fragmentShader = CROWD_PARS + shader.fragmentShader
      .replace('#include <map_fragment>', CROWD_FRAGMENT)
      .replace('#include <normal_fragment_maps>', CROWD_NORMAL)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + CROWD_EMISSIVE);
    applyBowlShade(shader);
  };
  material.customProgramCacheKey = () => 'crowd-v1';
  return material;
}

// --- signs -----------------------------------------------------------------------

function repeating(texture, anisotropy = 4) {
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.anisotropy = anisotropy;
  return texture;
}

// The LED ribbon round the upper deck's fascia: one repeat is 64 yd.
function ribbonTexture() {
  return repeating(canvasTexture(2048, 64, (c, w, h) => {
    const g = c.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#0b1d36'); g.addColorStop(1, '#122c52');
    c.fillStyle = g; c.fillRect(0, 0, w, h);
    c.textBaseline = 'middle'; c.textAlign = 'center';
    for (let i = 0; i < 4; i++) {
      const x = (i + 0.5) * w / 4;
      c.save(); c.translate(x - 190, h / 2); c.rotate(Math.PI / 2); drawMark(c, 0, 0, 44); c.restore();
      c.fillStyle = '#f4f5f6'; c.font = `italic 900 40px ${FONT}`;
      c.fillText(i % 2 ? 'FOOTBALLSIM' : 'NAVY', x, h / 2 + 2);
      c.save(); c.translate(x + 190, h / 2); c.rotate(-Math.PI / 2); drawMark(c, 0, 0, 44); c.restore();
    }
    c.fillStyle = '#b4b9c0'; c.fillRect(0, 0, w, 3); c.fillRect(0, h - 3, w, 3);
  }));
}

// The padded field wall: one repeat is 32 yd.
function wallTexture() {
  return repeating(canvasTexture(1024, 64, (c, w, h) => {
    c.fillStyle = '#0d2038'; c.fillRect(0, 0, w, h);
    c.fillStyle = '#0a1a2e';
    for (let x = 0; x < w; x += 64) c.fillRect(x, 0, 2, h);
    c.fillStyle = '#d9dcdf'; c.fillRect(0, 0, w, 7);
    c.textBaseline = 'middle'; c.textAlign = 'center';
    c.fillStyle = '#c8ccd2'; c.font = `italic 900 30px ${FONT}`;
    c.fillText('NAVY', w * 0.25, h * 0.58);
    c.fillText('FOOTBALLSIM', w * 0.75, h * 0.58);
    c.save(); c.translate(w * 0.5, h * 0.58); c.rotate(Math.PI / 2); drawMark(c, 0, 0, 34); c.restore();
    c.save(); c.translate(w - 2, h * 0.58); c.rotate(Math.PI / 2); drawMark(c, 0, 0, 34); c.restore();
  }));
}

// The roof's underside: panels between trusses, 12 yd a repeat.
function canopyTexture() {
  const texture = canvasTexture(128, 128, (c, w, h) => {
    c.fillStyle = '#c9cdd1'; c.fillRect(0, 0, w, h);
    c.fillStyle = '#b3b8bd';
    for (let i = 0; i < 4; i++) c.fillRect(0, i * 32, w, 2);
    c.fillStyle = '#7d848b'; c.fillRect(0, 0, 7, h);
    c.fillStyle = '#9aa0a6'; c.fillRect(60, 0, 3, h);
  });
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

// The suite level's glass: dark, with the rooms' ceiling lights showing
// through it bay by bay. One repeat is 24 yd.
function suiteTexture() {
  return repeating(canvasTexture(512, 64, (c, w, h) => {
    c.fillStyle = '#04070b'; c.fillRect(0, 0, w, h);
    for (let i = 0; i < 16; i++) {
      const lit = [0.9, 0.5, 0.75, 0.2, 1, 0.6, 0.35, 0.85][(i * 5) % 8];
      const g = c.createLinearGradient(0, 6, 0, h - 8);
      g.addColorStop(0, `rgba(255, 226, 170, ${0.75 * lit})`);
      g.addColorStop(0.45, `rgba(190, 200, 215, ${0.22 * lit})`);
      g.addColorStop(1, 'rgba(20, 30, 45, 0.3)');
      c.fillStyle = g; c.fillRect(i * 32 + 2, 6, 28, h - 14);
    }
    c.fillStyle = '#1b2026'; c.fillRect(0, 0, w, 5); c.fillRect(0, h - 7, w, 7);
  }));
}

// The video boards. `info`: { home, away, clock, quarter, line } or null for the club card.
function drawBoard(c, w, h, info) {
  const g = c.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, '#0a1a31'); g.addColorStop(1, '#16335e');
  c.fillStyle = g; c.fillRect(0, 0, w, h);
  c.textBaseline = 'middle';
  if (!info) {
    drawMark(c, w * 0.2, h * 0.5, 230);
    c.fillStyle = '#f4f5f6'; c.textAlign = 'left';
    c.font = `italic 900 104px ${FONT}`; c.fillText('NAVY', w * 0.36, h * 0.4);
    c.fillStyle = '#b4b9c0'; c.font = `italic 900 52px ${FONT}`; c.fillText('FOOTBALLSIM', w * 0.365, h * 0.72);
  } else {
    c.textAlign = 'center';
    drawMark(c, w * 0.09, h * 0.36, 120);
    c.fillStyle = '#b4b9c0'; c.font = `900 40px ${FONT}`;
    c.fillText('NAVY', w * 0.25, h * 0.2); c.fillText('WHITE', w * 0.75, h * 0.2);
    c.fillStyle = '#f4f5f6'; c.font = `900 132px ${FONT}`;
    c.fillText(String(info.home), w * 0.25, h * 0.55); c.fillText(String(info.away), w * 0.75, h * 0.55);
    c.fillStyle = '#ffd24a'; c.font = `900 76px ${FONT}`; c.fillText(info.clock || '', w * 0.5, h * 0.42);
    c.fillStyle = '#f4f5f6'; c.font = `900 34px ${FONT}`; c.fillText(info.quarter || '', w * 0.5, h * 0.16);
    c.fillStyle = '#c8d2e0'; c.font = `900 38px ${FONT}`; c.fillText(info.line || '', w * 0.5, h * 0.86);
  }
  c.fillStyle = '#b4b9c0'; c.fillRect(0, 0, w, 6); c.fillRect(0, h - 6, w, 6);
}

function sign(texture, intensity) {
  return new THREE.MeshStandardMaterial({ color: '#000000', roughness: 0.5, metalness: 0, emissive: '#ffffff', emissiveMap: texture, emissiveIntensity: intensity });
}

// --- the sidelines --------------------------------------------------------------

const cloths = new Map();
// A matte material that the bowl's shadow falls on, lit a little from all
// round as the players are.
function cloth(color, roughness = 0.82, glow = 0.18) {
  const key = color + roughness + glow;
  if (!cloths.has(key)) cloths.set(key, bowlShaded(new THREE.MeshStandardMaterial({ color, roughness, metalness: 0, emissive: color, emissiveIntensity: glow })));
  return cloths.get(key);
}

const SKINS = ['#c98f66', '#6e452e', '#e2b08d'];

// A standing figure with feet at (x, 0, z), facing (fx, fz).
function person(batch, x, z, fx, fz, shirt, trousers, index) {
  const parts = bakeFigure(FIGURE_POSES[index % FIGURE_POSES.length]);
  const at = new THREE.Matrix4().compose(new THREE.Vector3(x, 0, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(fx, fz)), new THREE.Vector3(1, 1, 1));
  const materials = {
    shirt: cloth(shirt), trousers: cloth(trousers), cap: cloth(shirt), skin: cloth(SKINS[index % SKINS.length], 0.7),
    shoes: cloth('#1b1c1e', 0.7, 0.05), dark: cloth('#221915', 0.8, 0.05), white: cloth('#d8d2c8', 0.6), sheet: cloth('#e8e6df', 0.8),
  };
  for (const [kind, geometry] of Object.entries(parts)) if (geometry) batch.add(materials[kind] || materials.dark, geometry, at);
}

function buildSidelines(group) {
  const batch = new StaticBatch('stadium:sideline');
  const metal = bowlShaded(new THREE.MeshStandardMaterial({ color: '#b9bec4', roughness: 0.42, metalness: 0.7 }));
  const random = (() => { let s = 20241; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
  let index = 0;
  for (const side of [1, -1]) {
    const shirt = side > 0 ? '#16294a' : '#e3e3df', staff = side > 0 ? '#d8dbe0' : '#1b2a44';
    // Benches between the 30s, backs to the wall.
    for (let i = 0; i < 4; i++) {
      const z = sceneZ(43 + i * 11.4);
      batch.box(metal, side * 33.6, 0.5, z, 0.5, 0.06, 9.6);
      batch.box(metal, side * 33.9, 0.86, z, 0.05, 0.3, 9.6);
      for (const dz of [-4.2, 0, 4.2]) batch.box(metal, side * 33.6, 0.25, z + dz, 0.4, 0.5, 0.08);
    }
    // The team: most of it along the bench area, a few toward the line to gain.
    for (let i = 0; i < 18; i++) {
      const z = sceneZ(37 + random() * 46), x = side * (30.4 + random() * 2.6);
      const coach = i % 6 === 5;
      person(batch, x, z, -side, (random() - 0.5) * 0.9, coach ? staff : shirt, coach ? '#2a2d31' : '#8e949d', index++);
    }
    // Photographers and security along the wall.
    for (let i = 0; i < 5; i++) {
      person(batch, side * 34.7, sceneZ(6 + i * 26 + random() * 4), -side, random() - 0.5, i % 3 ? '#d7c21f' : '#24272b', '#24272b', index++);
    }
  }
  // And behind both end lines.
  for (const z of [-7, 127]) {
    for (let i = 0; i < 3; i++) person(batch, -16 + i * 16 + random() * 3, sceneZ(z), (random() - 0.5) * 0.5, z < 0 ? -1 : 1, i % 2 ? '#d7c21f' : '#24272b', '#24272b', index++);
  }
  for (const mesh of batch.build(group)) {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
  }
}

// The chain crew: the down box and the two sticks, moved to each new spot.
function buildChains(group) {
  const crew = [];
  const orange = cloth('#e8641b', 0.7, 0.25), black = cloth('#17191c', 0.8, 0.05);
  for (let i = 0; i < 3; i++) {
    const member = new THREE.Group();
    member.name = 'stadium:chain';
    const batch = new StaticBatch('stadium:chain');
    person(batch, 0.35, 0, 1, 0, '#f2f2ee', '#17191c', i * 3 + 1);
    batch.tube(orange, [0, 0, -0.3], [0, 2.3, -0.3], 0.025, { segments: 6 });
    if (i === 0) batch.box(orange, 0, 2.15, -0.3, 0.06, 0.42, 0.42);
    else batch.box(orange, 0, 2.2, -0.3, 0.05, 0.5, 0.2);
    batch.box(black, 0, 0.02, -0.3, 0.16, 0.04, 0.16);
    for (const mesh of batch.build(member)) mesh.castShadow = true;
    group.add(member);
    crew.push(member);
  }
  return crew;
}

// --- the whole -------------------------------------------------------------------

// `lens`: the lamp-lens material of the light poles (its glow follows the
// lighting preset). Returns the group, the handles the environment drives and
// the four floodlight positions.
export function buildStadium(lens) {
  const group = new THREE.Group();
  group.name = 'stadium';
  const samples = ringSamples(), S = STADIUM, B = S.bands;
  const end = b => [b.d + b.rows * ROW, b.y + b.rows * ROW * b.slope];

  // The stands.
  const crowd = crowdMaterial(), stands = new Loft(samples);
  for (const b of B) stands.strip([b.d, b.y], end(b), { uScale: SEAT, v0: 0, v1: b.rows, info: [b.shade[0], b.shade[1], b.fill] });
  group.add(stands.mesh(crowd, 'stadium:stands'));

  // Concrete: ledges, walkways, risers, the slab under the upper deck and the wall behind it.
  const concrete = bowlShaded(new THREE.MeshStandardMaterial({ color: '#7f8387', roughness: 0.9, metalness: 0 }));
  const dark = bowlShaded(new THREE.MeshStandardMaterial({ color: '#2b2f34', roughness: 0.9, metalness: 0 }));
  const [e0, e1, e2, e3] = B.map(end);
  const structure = new Loft(samples)
    .profile([[0, S.wall], [B[0].d, S.wall], [B[0].d, B[0].y]])
    .profile([e0, [B[1].d, e0[1]], [B[1].d, B[1].y]])
    .profile([[e1[0], 17], [22.6, 17]])
    .profile([[22.6, 18.9], [B[2].d, 18.9]])
    .profile([e2, [B[3].d, e2[1]], [B[3].d, B[3].y]]);
  group.add(structure.mesh(concrete, 'stadium:concrete'));
  group.add(new Loft(samples).profile([e3, [e3[0], S.canopy.y - 0.4]]).mesh(dark, 'stadium:back'));

  // The field wall, the suites and the ribbon board.
  const wall = bowlShaded(new THREE.MeshStandardMaterial({ map: wallTexture(), roughness: 0.75, metalness: 0 }));
  group.add(new Loft(samples).strip([0, 0], [0, S.wall], { uScale: 32, v0: 0, v1: 1, dRef: 0 }).mesh(wall, 'stadium:wall'));
  const suites = sign(suiteTexture(), 0.25);
  suites.roughness = 0.15;
  suites.metalness = 0.6;
  suites.color.set('#1a222c');
  group.add(new Loft(samples).strip([e1[0], e1[1]], [e1[0], 17], { uScale: 24, v0: 0, v1: 1 }).mesh(suites, 'stadium:suites'));
  const ribbon = sign(ribbonTexture(), 1);
  group.add(new Loft(samples).strip([22.6, 17], [22.6, 18.9], { uScale: 64, v0: 0, v1: 1 }).mesh(ribbon, 'stadium:ribbon'));

  // The roof: its underside and the edge that faces the field.
  const C = S.canopy;
  const roof = bowlShaded(new THREE.MeshStandardMaterial({ map: canopyTexture(), roughness: 0.8, metalness: 0.1 }));
  group.add(new Loft(samples).strip([C.outer, C.y - 0.8], [C.inner, C.y], { uScale: 12, v0: 0, v1: 1.25 }).mesh(roof, 'stadium:roof'));
  const trim = bowlShaded(new THREE.MeshStandardMaterial({ color: '#e7e9ec', roughness: 0.6, metalness: 0.2 }));
  group.add(new Loft(samples).strip([C.inner, C.y], [C.inner, C.y + 1.1]).mesh(trim, 'stadium:roof-edge'));

  // Lamps under the roof's edge, a cluster every few yards all the way round.
  const lamps = new StaticBatch('stadium:lamps');
  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i], b = samples[i + 1];
    if (a.seg !== b.seg) continue;
    const ax = a.x + a.nx * (C.inner + 0.5), az = a.z + a.nz * (C.inner + 0.5), bx = b.x + b.nx * (C.inner + 0.5), bz = b.z + b.nz * (C.inner + 0.5);
    const length = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.round(length / 7)), yaw = Math.atan2(-(bz - az), bx - ax);
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n;
      lamps.box(lens, ax + (bx - ax) * t, C.y - 0.45, az + (bz - az) * t, Math.min(3.4, length / n * 0.6), 0.5, 0.8, yaw);
    }
  }
  lamps.build(group, { castShadow: false, receiveShadow: false });

  // Video boards hung from the roof at both ends.
  const boards = [];
  const canvas = document.createElement('canvas');
  canvas.width = 1024; canvas.height = 288;
  const boardTexture = new THREE.CanvasTexture(canvas);
  boardTexture.colorSpace = THREE.SRGBColorSpace;
  boardTexture.anisotropy = 4;
  drawBoard(canvas.getContext('2d'), canvas.width, canvas.height, null);
  const screen = sign(boardTexture, 1);
  const frame = new StaticBatch('stadium:board');
  for (const sign of [-1, 1]) {
    const z = S.centreZ + sign * (S.inner.hz + C.inner - 1.2);
    const face = new THREE.Mesh(new THREE.PlaneGeometry(46, 13), screen);
    face.position.set(0, C.y - 6.2, z - sign * 0.55);
    face.rotation.y = sign > 0 ? Math.PI : 0;
    face.name = 'stadium:screen';
    group.add(face);
    boards.push(face);
    frame.box(dark, 0, C.y - 6.2, z, 48, 14.4, 1);
  }
  frame.build(group, { castShadow: false, receiveShadow: false });

  buildSidelines(group);
  const chains = buildChains(group);

  // Four floodlight banks under the roof edge, toward the corners.
  const heads = [];
  for (const sx of [-1, 1]) for (const z of [22, 98]) {
    heads.push({ position: new THREE.Vector3(sx * (S.inner.hx + C.inner - 1), C.y - 0.5, sceneZ(z)), aim: new THREE.Vector3(sx * 7, 0, sceneZ(z < 60 ? 42 : 78)) });
  }

  group.updateMatrixWorld(true);
  let cheer = 0.12, boardKey = 'club';
  return {
    group, heads, crowd, ribbon, screen, suites,

    // Per lighting preset: the lamps' spill on the crowd, camera flashes, how bright the signs are.
    setLighting({ spill = '#000000', flashes = 0, signs = 1, suites: rooms = 0.25 }) {
      crowd.userData.uniforms.crowdSpill.value.set(spill);
      this.flashes = flashes;
      ribbon.emissiveIntensity = screen.emissiveIntensity = signs;
      suites.emissiveIntensity = rooms;
    },

    // The house follows the play: it holds its breath while the ball is in
    // the air and gets up for a first down or a score.
    update(state, dt) {
      const u = crowd.userData.uniforms, r = state.result;
      let want = state.phase === 'air' ? 0.45 : state.phase === 'live' ? 0.25 : 0.12;
      if (state.phase === 'dead' && r) {
        const good = r.kind === 'touchdown' || r.kind === 'fieldgoal' ? 1 : r.firstDown ? 0.85 : r.completed && r.yards > 3 ? 0.5 : 0.1;
        want = Math.max(0.12, good * Math.exp(-(state.deadTime || 0) / 4));
      }
      cheer += (want - cheer) * (1 - Math.exp(-dt * (want > cheer ? 6 : 1.2)));
      u.crowdCheer.value = cheer;
      u.crowdTime.value = (u.crowdTime.value + dt) % 3600;
      u.crowdFlash.value = (this.flashes || 0) * (0.25 + 1.5 * cheer);
      ribbon.emissiveMap.offset.x = (ribbon.emissiveMap.offset.x + dt * 0.012) % 1;
    },

    // The down box at the ball; the sticks ten yards apart from where the series began.
    setChains(spot, toGo) {
      const x = -30.2;
      chains[0].position.set(x, 0, sceneZ(spot));
      const line = toGo === null ? null : Math.min(110, spot + toGo);
      chains[1].visible = chains[2].visible = line !== null;
      if (line !== null) {
        chains[1].position.set(x, 0, sceneZ(line - 10));
        chains[2].position.set(x, 0, sceneZ(line));
      }
      for (const c of chains) c.updateMatrixWorld(true);
    },

    // What the video boards show: a score line, or the club card.
    setBoard(info) {
      const key = info ? [info.home, info.away, info.clock, info.quarter, info.line].join('|') : 'club';
      if (key === boardKey) return;
      boardKey = key;
      drawBoard(canvas.getContext('2d'), canvas.width, canvas.height, info);
      boardTexture.needsUpdate = true;
    },
  };
}
