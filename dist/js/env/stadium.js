import * as THREE from '../../vendor/three.module.js';
import { StaticBatch, canvasTexture, sceneZ } from './common.js';
import { applyBowlShade, bowlShaded } from './bowl.js';
import { bakeFigure, FIGURE_POSES } from '../athletes/figures.js';
import { CLUB, drawMark, figures, fitText, lettering, letteredTexture, whenLettered } from './club.js';

// The stadium: a two-tier bowl around the main field with a ring roof, a full
// house, LED ribbon and video boards, lamps along the roof edge and both
// teams' sidelines. It is built once, the first time the venue is chosen.
//
// The bowl is one profile (offset from the field wall, height) swept round a
// rounded rectangle, so every stand, wall and fascia is a strip of it. The
// crowd is not geometry: the stands are four such strips and each spectator
// is drawn by their shader from the seat's row and number (see CROWD below),
// which costs the same whether the house holds five people or fifty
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
// Each side and corner numbers its seats from a multiple of this. Only the
// crowd's strips: a textured strip counts from 0, where a float still
// resolves the texels of a 2048-pixel map.
const SEGMENT_U = 512;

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
          this.uv.push((info ? s.seg * SEGMENT_U : 0) + along / uScale, v);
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
// (the home colours for half, dark and plain for many), a skin tone, hair or
// a cap, a build, and a tempo to bob and cheer to. Someone is drawn from the
// lap to the top of the head, which is taller than a row: the head shows over
// the lap of whoever sits behind, so a full house is shoulders and heads with
// no seats to be seen, as from the field. Aisles cut the rows every 26 seats
// and a vomitory opens under every other aisle. Far away, where a seat is
// smaller than a pixel, the drawing fades to what it averages to, so the
// stands do not shimmer.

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
  if (h < 0.3) return vec3(0.024, 0.044, 0.105);
  if (h < 0.48) return vec3(0.62, 0.62, 0.6);
  if (h < 0.58) return vec3(0.36, 0.38, 0.42);
  if (h < 0.74) return vec3(0.04, 0.04, 0.045);
  if (h < 0.82) return vec3(0.07, 0.1, 0.17);
  if (h < 0.85) return vec3(0.42, 0.045, 0.035);
  vec3 any = 0.03 + 0.3 * (0.5 + 0.5 * cos(6.2831853 * (fract(h * 37.0) + vec3(0.0, 0.33, 0.67))));
  return mix(vec3(dot(any, vec3(0.3333))), any, 0.5);
}
vec3 crowdSkinTone(float h) {
  return mix(vec3(0.58, 0.36, 0.24), vec3(0.13, 0.065, 0.04), smoothstep(0.3, 0.95, h));
}
// What is on top of the head: a cap in the home colours for three in ten, or hair.
vec3 crowdCrown(float cap, float h) {
  if (cap < 0.3) return crowdShirt(h * 0.56) * 0.9;
  return h < 0.6 ? vec3(0.022, 0.016, 0.012) : h < 0.8 ? vec3(0.12, 0.07, 0.035) : h < 0.92 ? vec3(0.36, 0.26, 0.12) : vec3(0.4);
}
float crowdTaken(vec2 cell, float fill) {
  float thin = 0.14 * step(0.72, crowdHash(floor(cell / vec2(11.0, 6.0))));
  return step(crowdHash(cell), fill - thin) * (1.0 - step(mod(cell.x, 26.0), 1.5));
}
// The spectator of seat \`cell\` at p: x across the seat from its middle, y up
// from the seat in rows. rgb: their colour there; a: whether they are there.
vec4 crowdPerson(vec2 cell, vec2 p, float fill, float aa) {
  if (crowdTaken(cell, fill) < 0.5) return vec4(0.0);
  float h1 = crowdHash(cell), h2 = crowdHash(cell + 17.3), h3 = crowdHash(cell * 1.7 + 4.1), h4 = crowdHash(cell + 3.3);
  float up = clamp(crowdCheer * (0.5 + h3), 0.0, 1.0);
  float lift = 0.4 * up + (0.012 + 0.07 * up) * sin(crowdTime * (4.0 + 5.0 * h2) + h1 * 60.0);
  vec2 q = vec2(p.x - (h3 - 0.5) * 0.1, p.y - lift) / (0.92 + 0.16 * h4);
  float ax = abs(q.x), wide = 0.42 - 0.07 * (1.0 - clamp(q.y / 0.8, 0.0, 1.0));
  float torso = (1.0 - smoothstep(-aa, aa, ax - wide)) * (1.0 - smoothstep(-aa, aa, q.y - (0.82 - 0.4 * ax)));
  float head = 1.0 - smoothstep(1.0 - aa * 5.0, 1.0 + aa * 5.0, length((q - vec2(0.0, 0.99)) / vec2(0.17, 0.215)));
  // On their feet, a little over half of them throw their arms up, in a V.
  float reach = 0.72 + 0.7 * smoothstep(0.6, 0.95, up);
  float arms = step(0.6, up) * step(fract(h1 * 7.0), 0.56) * (1.0 - smoothstep(-aa, aa, abs(ax - 0.31 - 0.2 * (q.y - 0.72)) - 0.045))
    * step(0.72, q.y) * (1.0 - smoothstep(-aa, aa, q.y - reach));
  vec3 shirt = crowdShirt(h2) * (0.8 + 0.3 * h3);
  vec3 skin = crowdSkinTone(h4);
  vec3 legs = h4 < 0.45 ? vec3(0.05, 0.065, 0.11) : h4 < 0.8 ? vec3(0.028, 0.028, 0.032) : vec3(0.27, 0.22, 0.15);
  // A trunk is round, the lap is in the shade of the row in front, and below
  // the belt (which shows only when they stand) are the legs.
  vec3 color = mix(legs, shirt * (0.72 + 0.4 * clamp(q.y / 0.8, 0.0, 1.0)), smoothstep(0.0, 0.03 + aa, q.y)) * (0.7 + 0.3 * (1.0 - ax * ax / (wide * wide + 1e-3)));
  color = mix(color, mix(shirt, skin, smoothstep(reach - 0.42, reach - 0.36, q.y)), arms * (1.0 - torso));
  color = mix(color, mix(skin, crowdCrown(h3, fract(h1 * 13.0)), smoothstep(1.03, 1.03 + aa + 0.03, q.y)), head);
  return vec4(color, max(torso, max(head, arms)));
}
`;

const CROWD_FRAGMENT = /* glsl */`
vec2 crowdCell = floor(vCrowd), crowdF = fract(vCrowd);
float crowdFoot = max(max(abs(dFdx(vCrowd.x)), abs(dFdy(vCrowd.x))), max(abs(dFdx(vCrowd.y)), abs(dFdy(vCrowd.y))));
float crowdAA = clamp(crowdFoot * 0.75, 0.012, 0.22);
float crowdH1 = crowdHash(crowdCell), crowdH2 = crowdHash(crowdCell + 17.3), crowdH3 = crowdHash(crowdCell * 1.7 + 4.1);
float crowdAisle = step(mod(crowdCell.x, 26.0), 1.5);
float crowdPortal = step(abs(mod(crowdCell.x + 25.0, 52.0) - 25.5), 3.1) * step(2.5, crowdCell.y) * step(crowdCell.y, 5.5);
float crowdThere = crowdTaken(crowdCell, vCrowdInfo.y);
// Whoever has this seat, and over their lap the head of whoever sits in front.
vec4 crowdBack = crowdPerson(crowdCell, vec2(crowdF.x - 0.5, crowdF.y), vCrowdInfo.y, crowdAA);
vec4 crowdNear = crowdPerson(crowdCell - vec2(0.0, 1.0), vec2(crowdF.x - 0.5, crowdF.y + 1.0), vCrowdInfo.y, crowdAA) * step(0.5, crowdCell.y);
// An empty seat shows its folded back; between two people it is dark.
float crowdFold = step(0.08, crowdF.x) * step(crowdF.x, 0.92) * smoothstep(0.12, 0.2, crowdF.y) * (1.0 - smoothstep(0.64, 0.72, crowdF.y));
vec3 crowdSeat = mix(vec3(0.014, 0.016, 0.022), vec3(0.03, 0.05, 0.11) * (0.7 + 0.6 * crowdF.y), crowdFold);
vec3 crowdColor = mix(crowdSeat, vec3(0.016, 0.016, 0.02), crowdThere);
crowdColor = mix(crowdColor, crowdBack.rgb, crowdBack.a);
crowdColor = mix(crowdColor, crowdNear.rgb, crowdNear.a);
float crowdMask = max(crowdBack.a, crowdNear.a);
// A seat under a pixel: its average. Many under one: the average of the house.
vec3 crowdMean = mix(vec3(0.022, 0.032, 0.062),
  0.5 * crowdShirt(crowdH2) * (0.8 + 0.3 * crowdH3) + 0.11 * mix(crowdSkinTone(crowdHash(crowdCell + 3.3)), crowdCrown(crowdH3, fract(crowdH1 * 13.0)), 0.45), crowdThere);
crowdColor = mix(crowdColor, crowdMean, smoothstep(0.28, 0.8, crowdFoot));
crowdColor = mix(crowdColor, vec3(0.115, 0.108, 0.118) * (0.8 + 0.4 * crowdHash(floor(crowdCell / 6.0))), smoothstep(1.3, 3.2, crowdFoot));
vec3 crowdConcrete = vec3(0.27, 0.28, 0.29) * (0.82 + 0.3 * step(0.8, crowdF.y));
crowdColor = mix(crowdColor, crowdConcrete, max(crowdAisle * (1.0 - crowdNear.a), step(vCrowd.y, 0.3)) * (1.0 - smoothstep(1.3, 3.2, crowdFoot) * 0.5));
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
  float crowdLens = 1.0 - smoothstep(0.05, 0.2, length(crowdF - vec2(0.5, 0.86)));
  totalEmissiveRadiance += vec3(20.0, 21.0, 24.0) * crowdPop * mix(crowdLens, 0.5, smoothstep(0.3, 0.9, crowdFoot));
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
  material.customProgramCacheKey = () => 'crowd-v4';
  return material;
}

// --- signs -----------------------------------------------------------------------

function repeating(texture, anisotropy = 4) {
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.anisotropy = anisotropy;
  return texture;
}

// The LED ribbon round the upper deck's fascia: one repeat is 64 yd, four
// messages long. It carries the club's name until the offense gives it
// something to announce.
const RIBBON = {
  idle: [CLUB.name, 'MOVE THE CHAINS', CLUB.name, 'READ THE DEFENSE'],
  touchdown: ['TOUCHDOWN'],
  first: ['FIRST DOWN'],
  good: ["IT'S GOOD"], win: ['VICTORY', CLUB.name],
};

function drawRibbon(c, w, h, words, hot) {
  const g = c.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, hot ? '#eef0f2' : '#0b1d36'); g.addColorStop(1, hot ? '#c6cad0' : '#122c52');
  c.fillStyle = g; c.fillRect(0, 0, w, h);
  c.textBaseline = 'middle'; c.textAlign = 'center';
  const fill = hot ? CLUB.paint : CLUB.silver, edge = hot ? CLUB.navy : '#eef0f2';
  for (let i = 0; i < 4; i++) {
    const x = (i + 0.5) * w / 4;
    c.save(); c.translate(x - 205, h / 2); c.rotate(Math.PI / 2); drawMark(c, 0, 0, 44, fill, edge); c.restore();
    c.fillStyle = hot ? CLUB.navy : CLUB.white; c.font = lettering(52);
    fitText(c, words[i % words.length], x, h / 2 + 3, 340);
    c.save(); c.translate(x + 205, h / 2); c.rotate(-Math.PI / 2); drawMark(c, 0, 0, 44, fill, edge); c.restore();
  }
  c.fillStyle = hot ? CLUB.navy : CLUB.silver; c.fillRect(0, 0, w, 3); c.fillRect(0, h - 3, w, 3);
}

// The padded field wall: one repeat is 32 yd.
function drawWall(c, w, h) {
  c.fillStyle = '#0d2038'; c.fillRect(0, 0, w, h);
  c.fillStyle = '#0a1a2e';
  for (let x = 0; x < w; x += 64) c.fillRect(x, 0, 2, h);
  c.fillStyle = '#d9dcdf'; c.fillRect(0, 0, w, 7);
  c.textBaseline = 'middle'; c.textAlign = 'center';
  c.fillStyle = '#c8ccd2'; c.font = lettering(40);
  for (const x of [0.25, 0.75]) fitText(c, CLUB.name, w * x, h * 0.59, 300);
  c.save(); c.translate(w * 0.5, h * 0.58); c.rotate(Math.PI / 2); drawMark(c, 0, 0, 34); c.restore();
  c.save(); c.translate(w - 2, h * 0.58); c.rotate(Math.PI / 2); drawMark(c, 0, 0, 34); c.restore();
}

function wallTexture() {
  return letteredTexture(repeating(canvasTexture(1024, 64, drawWall)), drawWall);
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
  c.textBaseline = 'middle'; c.textAlign = 'center';
  if (!info) {
    drawMark(c, w * 0.17, h * 0.5, 226);
    c.fillStyle = CLUB.white; c.font = lettering(168);
    fitText(c, CLUB.name, w * 0.61, h * 0.53, w * 0.66);
  } else {
    drawMark(c, w * 0.09, h * 0.36, 120);
    c.fillStyle = CLUB.silver; c.font = figures(46);
    c.fillText('NAVY', w * 0.25, h * 0.2); c.fillText('WHITE', w * 0.75, h * 0.2);
    c.fillStyle = CLUB.white; c.font = figures(150);
    c.fillText(String(info.home), w * 0.25, h * 0.57); c.fillText(String(info.away), w * 0.75, h * 0.57);
    c.fillStyle = '#ffd24a'; c.font = figures(88); c.fillText(info.clock || '', w * 0.5, h * 0.44);
    c.fillStyle = CLUB.white; c.font = figures(40); c.fillText(info.quarter || '', w * 0.5, h * 0.17);
    c.fillStyle = '#c8d2e0'; c.font = figures(44); fitText(c, info.line || '', w * 0.5, h * 0.86, w * 0.9);
  }
  c.fillStyle = CLUB.silver; c.fillRect(0, 0, w, 6); c.fillRect(0, h - 6, w, 6);
}

function sign(texture, intensity) {
  // Lit from inside; what the sun adds is its glint, which the roof's shadow takes away.
  return bowlShaded(new THREE.MeshStandardMaterial({ color: '#000000', roughness: 0.5, metalness: 0, emissive: '#ffffff', emissiveMap: texture, emissiveIntensity: intensity }));
}

// --- the sidelines --------------------------------------------------------------

// Where the glow goes in three's standard fragment shader (after the vertex colour is in).
export const MATTE_GLOW = '#include <emissivemap_fragment>';

let matte = null;
// Everything matte along the sidelines (clothes, skin, plastic, rubber) is
// one material: each part brings its colour per vertex, so the whole of it
// is one draw call (and one more in each shadow map). The bowl's shadow
// falls on it, and it is lit a little from all round, as the players are.
function paint() {
  if (!matte) {
    matte = new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0, vertexColors: true });
    matte.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace(MATTE_GLOW, 'totalEmissiveRadiance = diffuseColor.rgb * 0.18;');
      applyBowlShade(shader);
    };
    matte.customProgramCacheKey = () => 'stadium-matte';
  }
  return matte;
}
const tints = new Map();
function tint(hex) {
  if (!tints.has(hex)) tints.set(hex, new THREE.Color(hex));
  return tints.get(hex);
}

const SKINS = ['#c98f66', '#6e452e', '#e2b08d'];

// A standing figure with feet at (x, 0, z), facing (fx, fz).
function person(batch, x, z, fx, fz, shirt, trousers, index) {
  const parts = bakeFigure(FIGURE_POSES[index % FIGURE_POSES.length]);
  const at = new THREE.Matrix4().compose(new THREE.Vector3(x, 0, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(fx, fz)), new THREE.Vector3(1, 1, 1));
  const colours = { shirt, trousers, cap: shirt, skin: SKINS[index % SKINS.length], shoes: '#1b1c1e', dark: '#221915', white: '#d8d2c8', sheet: '#e8e6df' };
  for (const [kind, geometry] of Object.entries(parts)) if (geometry) batch.add(paint(), geometry, at, tint(colours[kind] || colours.dark));
}

let steel = null;
// Benches, frames and table legs.
function metalwork() {
  return steel ||= bowlShaded(new THREE.MeshStandardMaterial({ color: '#b9bec4', roughness: 0.42, metalness: 0.7 }));
}

// Everything that stands still along the sidelines goes into one batch, so
// that it is one mesh per material however many things share it.
function buildSidelines(batch) {
  const metal = metalwork();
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
}

// What else stands along a sideline on game day: a marker at every ten
// yards, the water tables at the ends of the benches, a kicking net, and
// television's cameras with their operators.
function buildKit(batch) {
  const metal = metalwork();
  const matte = paint(), dark = tint('#1a1c20'), white = tint('#e9e9e4'), orange = tint('#e2601a'), rubber = tint('#0e0f11');

  // Yard markers: an orange tent with the number on both faces. One texture
  // carries the five numbers side by side; a face shows its fifth of it.
  const drawNumbers = (c, w, h) => {
    c.fillStyle = '#e2601a'; c.fillRect(0, 0, w, h);
    c.fillStyle = '#f4f5f6'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = figures(92);
    for (let k = 0; k < 5; k++) fitText(c, String(10 * (k + 1)), (k + 0.5) * w / 5, h * 0.54, w / 5 * 0.82);
  };
  const numbers = letteredTexture(canvasTexture(640, 128, drawNumbers), drawNumbers);
  numbers.anisotropy = 4;
  const marker = bowlShaded(new THREE.MeshStandardMaterial({ map: numbers, roughness: 0.6, metalness: 0, emissive: '#ffffff', emissiveMap: numbers, emissiveIntensity: 0.12 }));
  const faces = [0, 1, 2, 3, 4].map(k => {
    const face = new THREE.PlaneGeometry(0.62, 0.56), uv = face.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setX(i, (k + uv.getX(i)) / 5);
    return face;
  });
  for (const side of [1, -1]) {
    for (let line = 10; line <= 90; line += 10) {
      const x = side * 29.5, z = sceneZ(10 + line), face = faces[Math.min(line, 100 - line) / 10 - 1];
      // One face to the field, one to the stands, leaning on each other.
      batch.place(marker, face, x - side * 0.09, 0.27, z, { yaw: -side * Math.PI / 2, pitch: -0.32 });
      batch.place(marker, face, x + side * 0.09, 0.27, z, { yaw: side * Math.PI / 2, pitch: -0.32 });
    }
  }

  for (const side of [1, -1]) {
    // Water: a folding table with three coolers and the cups, at both ends of the benches.
    for (const yard of [35.6, 84.6]) {
      const x = side * 33.4, z = sceneZ(yard);
      batch.box(matte, x, 0.84, z, 0.8, 0.04, 2.1, 0, white);
      for (const [dx, dz] of [[-0.34, -0.95], [0.34, -0.95], [-0.34, 0.95], [0.34, 0.95]]) batch.tube(metal, [x + dx, 0, z + dz], [x + dx, 0.82, z + dz], 0.018, { segments: 6 });
      for (const dz of [-0.62, 0, 0.62]) {
        batch.tube(matte, [x + 0.05, 0.86, z + dz], [x + 0.05, 1.3, z + dz], 0.17, { top: 0.185, segments: 14, color: orange });
        batch.tube(matte, [x + 0.05, 1.3, z + dz], [x + 0.05, 1.34, z + dz], 0.19, { segments: 14, color: white });
      }
      batch.tube(matte, [x - 0.26, 0.86, z + 0.3], [x - 0.26, 1.08, z + 0.3], 0.04, { segments: 8, color: white });
      batch.tube(matte, [x - 0.26, 0.86, z - 0.34], [x - 0.26, 1.02, z - 0.34], 0.04, { segments: 8, color: white });
    }
    // The kicking net, toward one end.
    {
      const x = side * 33.3, z = sceneZ(side > 0 ? 29.5 : 90.5), w = 1.15, h = 2.7;
      for (const dz of [-w, w]) {
        batch.tube(metal, [x, 0, z + dz], [x, h, z + dz], 0.03, { segments: 8 });
        batch.tube(metal, [x - 0.7, 0.03, z + dz], [x + 0.7, 0.03, z + dz], 0.03, { segments: 8 });
      }
      batch.tube(metal, [x, h, z - w], [x, h, z + w], 0.03, { segments: 8 });
      batch.place(netMaterial(), new THREE.PlaneGeometry(2 * w, h - 0.5), x, 0.5 + (h - 0.5) / 2, z, { yaw: Math.PI / 2 });
    }
    // Television: a camera on a tripod on a low cart, an operator behind it.
    for (const yard of [19, 101]) {
      const x = side * 33.2, z = sceneZ(yard), aim = Math.atan2(-x, sceneZ(60) - z);
      batch.box(matte, x, 0.22, z, 1.5, 0.08, 1.5, aim, rubber);
      for (const [dx, dz] of [[-0.6, -0.6], [0.6, -0.6], [-0.6, 0.6], [0.6, 0.6]]) batch.tube(matte, [x + dx - 0.05, 0.1, z + dz], [x + dx + 0.05, 0.1, z + dz], 0.1, { segments: 10, color: rubber });
      const top = [x, 1.55, z];
      for (let k = 0; k < 3; k++) {
        const a = aim + k * Math.PI * 2 / 3;
        batch.tube(matte, [x + Math.sin(a) * 0.42, 0.26, z + Math.cos(a) * 0.42], top, 0.022, { segments: 6, color: dark });
      }
      const fx = Math.sin(aim), fz = Math.cos(aim);
      batch.box(matte, x + fx * 0.05, 1.72, z + fz * 0.05, 0.3, 0.3, 0.62, aim, dark);
      batch.tube(matte, [x + fx * 0.36, 1.72, z + fz * 0.36], [x + fx * 0.86, 1.72, z + fz * 0.86], 0.085, { top: 0.11, segments: 12, color: dark });
      batch.box(matte, x - fx * 0.2, 1.95, z - fz * 0.2, 0.2, 0.14, 0.22, aim, dark);
      person(batch, x - fx * 0.75, z - fz * 0.75, fx, fz, '#24272b', '#24272b', yard + (side > 0 ? 3 : 7));
    }
  }
}

let net = null;
// Knotted cord: mostly holes.
function netMaterial() {
  if (!net) {
    const map = canvasTexture(64, 64, (c, w, h) => {
      c.clearRect(0, 0, w, h);
      c.strokeStyle = '#f2f2ee'; c.lineWidth = 5;
      c.strokeRect(0, 0, w, h);
    });
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.repeat.set(16, 15);
    map.anisotropy = 4;
    net = bowlShaded(new THREE.MeshStandardMaterial({ map, alphaTest: 0.35, side: THREE.DoubleSide, roughness: 0.8, metalness: 0, emissive: '#8a8a86', emissiveIntensity: 0.2 }));
  }
  return net;
}

// The chain crew: the down box and the two sticks, moved to each new spot.
// Each of the three, with what he carries, is one mesh.
function buildChains(group) {
  const crew = [];
  const matte = paint(), orange = tint('#e8641b'), black = tint('#17191c');
  for (let i = 0; i < 3; i++) {
    const member = new THREE.Group();
    member.name = 'stadium:chain';
    const batch = new StaticBatch('stadium:chain');
    person(batch, 0.35, 0, 1, 0, '#f2f2ee', '#17191c', i * 3 + 1);
    batch.tube(matte, [0, 0, -0.3], [0, 2.3, -0.3], 0.025, { segments: 6, color: orange });
    if (i === 0) batch.box(matte, 0, 2.15, -0.3, 0.06, 0.42, 0.42, 0, orange);
    else batch.box(matte, 0, 2.2, -0.3, 0.05, 0.5, 0.2, 0, orange);
    batch.box(matte, 0, 0.02, -0.3, 0.16, 0.04, 0.16, 0, black);
    for (const mesh of batch.build(member, { vertexColors: true })) mesh.castShadow = true;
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
  // Smooth enough that a lamp bank or the low sun shows in the glass as a
  // glint; any rougher and each one spreads into a patch of glow.
  const suites = sign(suiteTexture(), 0.25);
  suites.roughness = 0.1;
  suites.metalness = 0.6;
  suites.color.set('#1a222c');
  group.add(new Loft(samples).strip([e1[0], e1[1]], [e1[0], 17], { uScale: 24, v0: 0, v1: 1 }).mesh(suites, 'stadium:suites'));
  let ribbonWords = RIBBON.idle;
  const paintRibbon = (c, w, h) => drawRibbon(c, w, h, ribbonWords, ribbonWords !== RIBBON.idle);
  const ribbonMap = letteredTexture(repeating(canvasTexture(2048, 64, paintRibbon)), paintRibbon);
  const ribbon = sign(ribbonMap, 1);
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

  const sidelines = new StaticBatch('stadium:sideline');
  buildSidelines(sidelines);
  buildKit(sidelines);
  for (const mesh of sidelines.build(group, { vertexColors: true })) {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
  }
  const chains = buildChains(group);

  // Four floodlight banks under the roof edge, toward the corners.
  const heads = [];
  for (const sx of [-1, 1]) for (const z of [22, 98]) {
    heads.push({ position: new THREE.Vector3(sx * (S.inner.hx + C.inner - 1), C.y - 0.5, sceneZ(z)), aim: new THREE.Vector3(sx * 7, 0, sceneZ(z < 60 ? 42 : 78)) });
  }

  group.updateMatrixWorld(true);
  let cheer = 0.12, party = 0, boardKey = 'club', boardInfo = null;
  const paintBoard = () => {
    drawBoard(canvas.getContext('2d'), canvas.width, canvas.height, boardInfo);
    boardTexture.needsUpdate = true;
  };
  whenLettered(paintBoard);
  const announce = words => {
    if (words === ribbonWords) return;
    ribbonWords = words;
    paintRibbon(ribbonMap.image.getContext('2d'), ribbonMap.image.width, ribbonMap.image.height);
    ribbonMap.needsUpdate = true;
  };
  return {
    group, heads, crowd, ribbon, screen, suites,
    // How far the house is out of its seats, 0 to 1.
    get cheer() { return cheer; },

    // Per lighting preset: the lamps' spill on the crowd, camera flashes, how bright the signs are.
    setLighting({ spill = '#000000', flashes = 0, signs = 1, suites: rooms = 0.25 }) {
      crowd.userData.uniforms.crowdSpill.value.set(spill);
      this.flashes = flashes;
      ribbon.emissiveIntensity = screen.emissiveIntensity = signs;
      suites.emissiveIntensity = rooms;
    },

    // A game won: the house stays up for `seconds`, and the ribbon says so (0: over).
    celebrate(seconds) { party = seconds; },

    // The house follows the play: it stirs at the snap, rises as a pass goes
    // up and gets to its feet for a first down or a score, which the ribbon
    // announces. Behind the title screen (`menu`) nothing is being played:
    // the house sits, whatever the last play was.
    update(state, dt, menu = false) {
      const u = crowd.userData.uniforms, r = !menu && state.phase === 'dead' ? state.result : null;
      let want = menu ? 0.12 : state.phase === 'air' ? 0.45 : state.phase === 'live' ? 0.25 : 0.12;
      const score = r && (r.kind === 'touchdown' || r.kind === 'fieldgoal');
      if (r) {
        const good = score ? 1 : r.firstDown ? 0.85 : r.completed && r.yards > 3 ? 0.5 : 0.1;
        want = Math.max(0.12, good * Math.exp(-(state.deadTime || 0) / 4));
      }
      // After a win it is on its feet for eight seconds, and takes six more to sit.
      if (party > 0) {
        party = Math.max(0, party - dt);
        want = Math.max(want, 0.5 + 0.5 * Math.min(1, party / 6));
      }
      announce(party > 0 ? RIBBON.win : !r ? RIBBON.idle : r.kind === 'touchdown' ? RIBBON.touchdown : r.kind === 'fieldgoal' ? RIBBON.good : r.firstDown ? RIBBON.first : RIBBON.idle);
      cheer += (want - cheer) * (1 - Math.exp(-dt * (want > cheer ? 6 : 1.2)));
      u.crowdCheer.value = cheer;
      u.crowdTime.value = (u.crowdTime.value + dt) % 3600;
      u.crowdFlash.value = (this.flashes || 0) * (0.25 + 1.5 * cheer);
      ribbon.emissiveMap.offset.x = (ribbon.emissiveMap.offset.x + dt * (ribbonWords === RIBBON.idle ? 0.012 : 0.03)) % 1;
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
      boardInfo = info;
      paintBoard();
    },
  };
}
