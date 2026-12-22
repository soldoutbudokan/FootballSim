import * as THREE from '../../vendor/three.module.js';
import { StaticBatch, canvasTexture, clustered, sceneZ } from './common.js';
import { FIELD_GLOW, applyBowlShade, applyFieldBounce, bowlShaded } from './bowl.js';
import { CROWD_ATLAS, crowdMaterial, SEGMENT } from './crowd.js';
import { buildBarriers } from './barriers.js';
import { bakeFigure, BENCH_SEAT, FIGURE_BUILDS, FIGURE_POSES } from '../athletes/figures.js';
import { buildSubstitutes } from './substitutes.js';
import { figures, fitText, letteredTexture } from './club.js';
import { RIBBON, WALL, Ribbon, VideoBoard, wallTexture } from './signs.js';

// The stadium: a two-tier bowl around the main field with a ring roof, a full
// house, LED ribbon and video boards, lamps along the roof edge and both
// teams' sidelines. It is built once, the first time the venue is chosen.
//
// The bowl is one profile (offset from the field wall, height) swept round a
// rounded rectangle, so every stand, wall and fascia is a strip of it. The
// crowd is not geometry: the stands are four such strips and each spectator
// is drawn by their shader (env/crowd.js).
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

// The grass inside the field wall, which lights the bowl from below (see
// applyFieldBounce in bowl.js).
const { hx: FX, hz: FZ } = STADIUM.inner;
const LIT_FIELD = { x0: -FX, x1: FX, z0: STADIUM.centreZ - FZ, z1: STADIUM.centreZ + FZ };

// The bowl's own surfaces: in the roof's shadow by day, and lit by the field.
function lofted(material) {
  material.onBeforeCompile = shader => { applyBowlShade(shader); applyFieldBounce(shader, LIT_FIELD); };
  material.customProgramCacheKey = () => 'bowl-field-2-' + material.type;
  return material;
}

// People who asked for reduced motion get no wave and no twirling towels.
const CALM = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

const SEAT = 0.55;        // yards per seat along a row
const ROW = 0.9;          // yards per row, front to back

// A shader chunk replaced, or an error: a three.js update that renamed it
// must not leave a material silently unchanged.
function inject(source, search, replacement) {
  if (!source.includes(search)) throw new Error('Stadium shader chunk not found: ' + search);
  return source.replace(search, replacement);
}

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
    this.fan = [];
    this.index = [];
  }

  // One strip from profile point a = [offset, height] to b. Walking from a to
  // b, the visible side is on the left as seen with the field to the left: a
  // stand rises away from the field, a wall goes up, a ceiling comes back in.
  // u runs along the bowl (yards / uScale, measured at offset dRef), v goes
  // from v0 at a to v1 at b. `info` (the crowd's strips): [value at a, value
  // at b, constant]; there u starts from a multiple of SEGMENT on each side
  // and corner (a textured strip counts from 0, where a float still resolves
  // the texels of a 2048-pixel map).
  // `wrap` = { repeat, parts } makes u run on round the whole bowl instead of
  // starting again on every side: a whole number of repeats (yards) all the
  // way round, or with `parts` a whole number of a repeat's parts on every
  // side and corner, so that no sign is cut at either end.
  strip(a, b, { uScale = 1, v0 = 0, v1 = 1, dRef = (a[0] + b[0]) / 2, info = null, wrap = null } = {}) {
    const dd = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dd, dy) || 1, S = this.samples, r = STADIUM.inner.r;
    const run = wrap && this.run(dRef, wrap);
    for (let i = 0; i < S.length - 1; i++) {
      if (S[i].seg !== S[i + 1].seg) continue;
      const base = this.position.length / 3;
      for (const s of [S[i], S[i + 1]]) {
        const along = s.straight ? s.s : s.s * (r + dRef);
        for (const [point, v, k] of [[a, v0, 0], [b, v1, 1]]) {
          this.position.push(s.x + s.nx * point[0], point[1], s.z + s.nz * point[0]);
          this.normal.push(-s.nx * dy / length, dd / length, -s.nz * dy / length);
          this.uv.push(run ? run[s.seg].from + along * run[s.seg].each : (info ? s.seg * SEGMENT : 0) + along / uScale, v);
          if (info) { this.info.push(info[k], info[2], -s.nx, -s.nz); this.fan.push(...(s.straight ? [0, 0] : [r + a[0], r + dRef])); }
        }
      }
      this.index.push(base, base + 2, base + 1, base + 2, base + 3, base + 1);
    }
    return this;
  }

  // Where u starts on each side and corner, and how much of it a yard is (see strip's `wrap`).
  run(dRef, { repeat, parts = 0 }) {
    const lengths = [];
    for (const s of this.samples) lengths[s.seg] = Math.max(lengths[s.seg] || 0, s.straight ? s.s : s.s * (STADIUM.inner.r + dRef));
    const total = lengths.reduce((n, l) => n + l, 0), whole = Math.max(1, Math.round(total / repeat));
    let from = 0;
    return lengths.map(l => {
      const u = parts ? Math.max(1, Math.round(l * parts / repeat)) / parts : l * whole / total, out = { from, each: u / l };
      from += u;
      return out;
    });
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
    if (this.info.length) {
      geometry.setAttribute('crowdInfo', new THREE.Float32BufferAttribute(this.info, 4));
      geometry.setAttribute('crowdFan', new THREE.Float32BufferAttribute(this.fan, 2));
    }
    geometry.setIndex(this.index);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    return mesh;
  }
}

// --- signs -----------------------------------------------------------------------

function repeating(texture, anisotropy = 4) {
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.anisotropy = anisotropy;
  return texture;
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

// The roof's leading edge is a truss: between its chords, a lattice of
// verticals and diagonals (a W every four yards), cut out of the sky.
function latticeTexture() {
  const texture = canvasTexture(128, 88, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    c.strokeStyle = '#ffffff'; c.lineCap = 'square';
    c.lineWidth = 9; c.beginPath(); c.moveTo(0, 0); c.lineTo(0, h); c.moveTo(w, 0); c.lineTo(w, h); c.moveTo(w / 2, 0); c.lineTo(w / 2, h); c.stroke();
    c.lineWidth = 7; c.beginPath(); c.moveTo(0, h); c.lineTo(w / 2, 0); c.lineTo(w, h); c.stroke();
  });
  texture.wrapS = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

// The top of the back wall is open, as a concourse is: a parapet behind the
// last row, a rail, and columns every eight yards up to a beam under the
// roof, with the sky between them.
function colonnadeTexture() {
  const texture = canvasTexture(256, 64, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    c.fillStyle = '#ffffff';
    c.fillRect(0, h - 11, w, 11);
    c.fillRect(0, h * 0.62, w, 2);
    c.fillRect(0, 0, w, 5);
    c.fillRect(0, 0, 40, h);
    c.fillStyle = '#c8ccd1'; c.fillRect(34, 0, 6, h);
  });
  texture.wrapS = THREE.RepeatWrapping;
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

// The rooms behind the glass, from Balanced up (interior mapping). The view
// ray goes on through the glass into the suite, 6 yd wide (four panes) and
// 3.4 deep, and stops at the first of its back wall, side walls, ceiling or
// floor: so the rooms shift with parallax as the camera moves. Two strips of
// light in each ceiling, a counter and a couple of televisions along the
// back, and up to five people, on stools at the bar by the glass or on their
// feet behind it. What comes through the glass is what the glass does not reflect
// (Fresnel). Its light is the suites' intensity of the lighting preset.
// Performance keeps the flat picture.
const SUITE_PARS = /* glsl */`
#ifdef SUITE_ROOMS
uniform sampler2D suiteWeights;
uniform sampler2D suiteForm;
#define ATLAS_SCALE ${(CROWD_ATLAS.cell / CROWD_ATLAS.metres).toFixed(2)}
#define SUITE_WIDE 6.0
#define SUITE_DEEP 3.4
float suiteHash(float n) { return fract(sin(n * 91.345) * 47453.5453); }
// 1 where x < edge, softened over aa.
float suiteBelow(float x, float edge, float aa) { return 1.0 - smoothstep(edge - aa, edge + aa, x); }
// g: where on the glass (yards along the strip, up from its foot); s: yards
// across and up the ray moves per yard into the room; aa: yards per pixel.
vec3 suiteRoom(vec2 g, vec2 s, float aa) {
  float room = floor(g.x / SUITE_WIDE), h = suiteHash(room);
  vec2 q = vec2(g.x - room * SUITE_WIDE, g.y);
  // The frames: a slim mullion between panes, the wall between suites, a
  // sill and a head.
  float bar = abs(q.x - 1.5 * floor(q.x / 1.5 + 0.5)), wide = min(q.x, SUITE_WIDE - q.x) < 0.5 ? 0.13 : 0.035;
  float pane = (1.0 - suiteBelow(bar, wide, aa)) * (1.0 - suiteBelow(q.y, 0.4, aa)) * suiteBelow(q.y, 3.4, aa);
  if (pane <= 0.0) return vec3(0.0);
  float tx = s.x > 0.0 ? (SUITE_WIDE - 0.1 - q.x) / s.x : (0.1 - q.x) / min(s.x, -1e-4);
  float ty = s.y > 0.0 ? (3.45 - q.y) / s.y : (0.3 - q.y) / min(s.y, -1e-4);
  float t = min(SUITE_DEEP, min(tx, ty));
  vec2 p = q + s * t;
  // Each room its own walls, and its lights up, down, or (one in ten) off.
  vec3 wall = h < 0.3 ? vec3(0.13, 0.16, 0.24) : mix(vec3(0.36, 0.29, 0.21), vec3(0.33, 0.32, 0.31), fract(h * 7.0));
  float on = fract(h * 31.0) < 0.1 ? 0.06 : 0.55 + 0.45 * fract(h * 17.0);
  float lit = 0.2 + 0.8 * smoothstep(0.3, 3.4, p.y);
  vec3 color;
  if (t == ty && s.y > 0.0) {
    // Two long strips, and a row of small lamps over the back counter.
    float strip = suiteBelow(abs(t - 1.1), 0.09, aa * 2.0) * suiteBelow(abs(p.x - 3.0), 2.3, aa) + suiteBelow(length(vec2(abs(fract(p.x) - 0.5), t - 2.7)), 0.12, aa * 2.0);
    color = mix(vec3(0.26, 0.245, 0.225), vec3(3.2, 2.8, 2.1), min(strip, 1.0));
  } else if (t == ty) {
    color = vec3(0.13, 0.1, 0.085) * (1.0 - 0.3 * t / SUITE_DEEP);
  } else if (t == tx) {
    color = wall * 0.7 * lit;
  } else {
    // The back wall: a counter with a pale top, screens above it.
    float tv = fract(h * 13.0), at = 1.2 + 1.2 * tv;
    // The game on television, from the sideline: the stands, the grass with
    // its yard lines, the players' dots about the ball, the score along the foot.
    vec2 c = vec2(min(abs(p.x - at), tv < 0.5 ? 9.0 : abs(p.x - at - 2.3)), abs(p.y - 2.25));
    float screen = suiteBelow(c.x, 0.56, aa) * suiteBelow(c.y, 0.33, aa), picture = suiteBelow(c.x, 0.53, aa) * suiteBelow(c.y, 0.3, aa);
    vec2 v = vec2(p.x - at - (p.x - at > 1.2 ? 2.3 : 0.0), p.y - 2.25) / vec2(0.53, 0.3), va = vec2(aa / 0.53, aa / 0.3);
    float deep = 1.0 / max(1.15 - v.y, 0.2), yard = abs(fract(v.x * deep * 1.9 + 0.2 * h) - 0.5), sharp = 1.0 - smoothstep(0.1, 0.4, va.x * deep * 1.9);
    vec3 show = mix(vec3(0.05, 0.13, 0.035), vec3(0.3, 0.36, 0.28), smoothstep(0.44, 0.48, yard) * sharp * 0.8);
    vec2 man = floor(v * vec2(9.0, 7.0)), spot = fract(v * vec2(9.0, 7.0)) - 0.5;
    float mh = suiteHash(man.x * 3.1 + man.y * 17.7 + room);
    show = mix(show, mh < 0.2 ? vec3(0.03, 0.045, 0.12) : vec3(0.45, 0.4, 0.4), step(mh, 0.42) * step(abs(v.x), 0.62) * step(abs(v.y + 0.1), 0.38) * suiteBelow(length(spot * vec2(1.3, 0.9)), 0.3, va.y * 5.0));
    show = mix(show, vec3(0.13, 0.14, 0.18) * (0.7 + 0.6 * suiteHash(floor(v.x * 14.0) + floor(v.y * 14.0) * 3.0)), smoothstep(0.42, 0.42 + 2.0 * va.y, v.y));
    show = mix(show, vec3(0.02, 0.035, 0.09), suiteBelow(v.y, -0.74, va.y));
    show = mix(show, vec3(0.5), suiteBelow(abs(abs(v.x) - 0.3), 0.1, va.x) * suiteBelow(abs(v.y + 0.87), 0.05, va.y));
    color = mix(wall * lit, vec3(0.012), screen);
    color = mix(color, show * 2.1, picture);
    color = mix(color, vec3(0.07, 0.045, 0.03), suiteBelow(p.y, 1.12, aa) * suiteBelow(abs(p.x - 3.0), 2.4, aa));
    color = mix(color, vec3(0.5, 0.45, 0.38), suiteBelow(abs(p.y - 1.14), 0.025, aa) * suiteBelow(abs(p.x - 3.0), 2.45, aa));
  }
  // Two on their feet at the back, then three on stools at the bar along the
  // glass: people of the crowd's atlas (env/crowd.js), its relaxed ones.
  float lod = max(log2(aa * 0.9144 * ATLAS_SCALE), 0.0);
  for (int k = 0; k < 5; k++) {
    bool sits = k > 1;
    float hk = suiteHash(room * 5.1 + float(k) * 7.7 + 1.0), hs = fract(hk * 23.0), d = sits ? 0.62 + 0.12 * fract(hk * 11.0) : 1.25 + 1.1 * fract(hk * 11.0);
    if (hk > (sits ? 0.78 : 0.75) || d > t) continue;
    vec2 r = q + s * d;
    float cx = sits ? 1.05 + 1.5 * float(k - 2) + 0.7 * fract(hk * 5.3) : 1.4 + 2.5 * float(k) + 0.9 * (fract(hk * 5.3) - 0.5);
    float x = (r.x - cx) * (fract(hk * 61.0) < 0.5 ? -0.9144 : 0.9144) / 1.1 + 0.5, tall = sits ? 160.0 : 256.0;
    float y = ((r.y - 0.3) * 0.9144 / (0.94 + 0.1 * fract(hk * 41.0)) - 0.41) * ATLAS_SCALE;
    if (x < 0.01 || x > 0.99 || y < 0.5 || y > tall - 1.0) continue;
    float pick = sits ? 16.0 + floor(fract(hk * 97.0) * 32.0) : floor(fract(hk * 97.0) * 5.0);
    if (sits) pick += pick == 24.0 || pick == 25.0 || pick == 40.0 || pick == 41.0 ? 4.0 : 0.0;
    else pick = pick < 0.5 ? 10.0 : pick < 1.5 ? 24.0 : 25.0 + pick + step(3.5, pick) * -11.0;
    vec2 at = vec2((mod(pick, 16.0) + x) / 16.0, ((sits ? 0.0 : 480.0) + floor(pick / 16.0) * tall + y) / 1024.0);
    vec3 cloth = textureLod(suiteWeights, at, lod).rgb, form = textureLod(suiteForm, at, lod).rgb;
    float who = min(dot(cloth, vec3(1.0)) + form.z, 1.0);
    if (who < 0.02) continue;
    vec3 shirt = hs < 0.3 ? vec3(0.03, 0.05, 0.12) : hs < 0.5 ? vec3(0.42, 0.42, 0.41) : hs < 0.68 ? vec3(0.05, 0.05, 0.055) : hs < 0.82 ? vec3(0.17, 0.2, 0.26) : hs < 0.92 ? vec3(0.3, 0.25, 0.18) : vec3(0.3, 0.05, 0.06);
    vec3 skin = mix(vec3(0.6, 0.37, 0.26), vec3(0.14, 0.07, 0.045), smoothstep(0.3, 0.9, fract(hk * 131.0)));
    vec3 hair = fract(hk * 71.0) < 0.6 ? vec3(0.03, 0.02, 0.016) : fract(hk * 71.0) < 0.85 ? vec3(0.12, 0.065, 0.035) : vec3(0.36, 0.26, 0.13);
    vec3 third = mix(vec3(0.045, 0.05, 0.065), hair, step(tall == 160.0 ? 79.0 : 127.0, y));
    vec3 dress = (shirt * cloth.r + skin * cloth.g + third * cloth.b + vec3(0.4) * form.z) * form.x / (who * who) * 1.9;
    color = mix(color, dress * 0.85 * lit / max(lit, 0.6), who);
    t = mix(t, d, step(0.5, who));
  }
  // The bar: a dark front under a pale top, across the panes.
  float bar2 = q.y + s.y * 0.3;
  color = mix(color, bar2 > 1.02 ? vec3(0.5, 0.42, 0.32) : vec3(0.06, 0.05, 0.045), suiteBelow(bar2, 1.09, aa));
  return color * pane * on * vec3(1.0, 0.92, 0.8);
}
#endif
`;

const SUITE_EMISSIVE = /* glsl */`
#ifdef SUITE_ROOMS
{
  vec3 ray = -vViewPosition * mat3(viewMatrix), n = normalize(vNormal) * mat3(viewMatrix);
  vec2 into = -normalize(n.xz);
  float depth = max(dot(ray.xz, into), 0.04 * length(ray));
  vec2 g = vec2(vEmissiveMapUv.x * 24.0, vEmissiveMapUv.y * 3.7);
  vec2 s = vec2(dot(ray.xz, vec2(-into.y, into.x)), ray.y) / depth;
  float fresnel = 0.04 + 0.96 * pow(1.0 - clamp(depth / length(ray), 0.0, 1.0), 5.0);
  totalEmissiveRadiance *= suiteRoom(g, s, fwidth(g.x) + 1e-4) * (1.0 - fresnel);
}
#else
#include <emissivemap_fragment>
#endif
`;

// The suite level's glass in front of its rooms.
function suiteGlass(people) {
  const material = new THREE.MeshStandardMaterial({ name: 'suites', color: '#1a222c', roughness: 0.1, metalness: 0.6, emissive: '#ffffff', emissiveMap: suiteTexture(), emissiveIntensity: 0.25 });
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, { suiteWeights: people.crowdWeights, suiteForm: people.crowdForm });
    shader.fragmentShader = SUITE_PARS + inject(inject(shader.fragmentShader, '#include <emissivemap_fragment>', SUITE_EMISSIVE),
      // A bank of lamps mirrored in the glass is a glint, not a second bank.
      '#include <lights_fragment_end>', '#include <lights_fragment_end>\n  reflectedLight.directSpecular = min(reflectedLight.directSpecular, vec3(0.045));');
    applyBowlShade(shader);
  };
  material.customProgramCacheKey = () => 'suites-3' + (material.defines?.SUITE_ROOMS !== undefined ? '-rooms' : '');
  return material;
}

// --- the sidelines --------------------------------------------------------------

// Where the glow goes in three's standard fragment shader (after the vertex colour is in).
export const MATTE_GLOW = '#include <emissivemap_fragment>';

let matte = null;
// Everything matte along the sidelines (clothes, skin, plastic, rubber) is
// one material: each part brings its colour per vertex, so a cluster of it
// is one draw call. The bowl's shadow falls on it, and it is lit a little
// from all round, as the players are.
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

// The scene z of the middle of each bench.
const BENCHES = [0, 1, 2, 3].map(i => sceneZ(43 + i * 11.4));
const SKINS = ['#c98f66', '#6e452e', '#e2b08d'];

const coarsened = new Map(), EYE = new THREE.Vector3();
// A standing figure with feet at (x, 0, z), facing (fx, fz): his body goes
// into site.figures, which casts no shadow, a coarse copy of it for when he is
// small in the picture into site.coarse, and his stand-in into site.shadows,
// which casts his shadow for him. `far`: the lighter bake, for people
// no camera comes near.
function person(site, x, z, fx, fz, shirt, trousers, index, far = false) {
  const parts = bakeFigure(FIGURE_POSES[index % FIGURE_POSES.length], { far });
  const at = new THREE.Matrix4().compose(new THREE.Vector3(x, 0, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(fx, fz)), new THREE.Vector3(...FIGURE_BUILDS[index % FIGURE_BUILDS.length]));
  const colours = { shirt, trousers, cap: shirt, skin: SKINS[index % SKINS.length], shoes: '#1b1c1e', dark: '#221915', white: '#a89f96', sheet: '#e8e6df' };
  for (const [kind, geometry] of Object.entries(parts)) {
    if (!geometry) continue;
    const colour = tint(colours[kind] || colours.dark);
    site.figures.add(paint(), geometry, at, colour, true);
    if (!coarsened.has(geometry)) coarsened.set(geometry, clustered(geometry, 0.09));
    site.coarse?.add(paint(), coarsened.get(geometry), at, colour, true);
  }
  site.shadows.add(shadowCaster(), parts.proxy, at);
}

let caster = null;
// What the people's shadow stand-ins are drawn with. They are drawn into the
// shadow maps only (see shadowOnly).
function shadowCaster() {
  return caster ||= new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
}

// A mesh that casts a shadow and is otherwise never seen: in every other
// pass (the camera's, the environment map's) its draw range is negative, so
// three skips the draw call itself.
function shadowOnly(mesh) {
  mesh.castShadow = true;
  mesh.receiveShadow = false;
  mesh.onBeforeRender = (renderer, scene, camera, geometry) => { geometry.drawRange.count = -1; };
  mesh.onAfterRender = (renderer, scene, camera, geometry) => { geometry.drawRange.count = Infinity; };
  return mesh;
}

// The sidelines' people in clusters, which the camera and the shadow maps
// cull one by one: each end line, and each side in stretches of twenty yards.
const sidelineRegion = p => Math.abs(p.x) < 26 ? (p.z > sceneZ(60) ? 'south' : 'north') : (p.x > 0 ? 'east' : 'west') + Math.min(4, Math.max(0, Math.floor((-p.z - 10) / 20)));

let steel = null;
// Benches, frames and table legs.
function metalwork() {
  return steel ||= bowlShaded(new THREE.MeshStandardMaterial({ color: '#b9bec4', roughness: 0.42, metalness: 0.7 }));
}

// Everything that stands still along the sidelines goes into a few batches:
// the kit into one, a mesh per material however many things share it; the
// people into one per stretch of sideline (see sidelineRegion). The east
// side, which no camera comes within a dozen yards of (the title camera
// passes along the west), has the lighter bake.
function buildSidelines(site) {
  const batch = site.kit;
  const metal = metalwork(), matte = paint(), navy = tint('#101f38'), silver = tint('#9fa5ad');
  const random = (() => { let s = 20241; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
  let index = 0;
  for (const side of [1, -1]) {
    const shirt = side > 0 ? '#16294a' : '#c9c9c4', staff = side > 0 ? '#b4b9c1' : '#1b2a44';
    // Benches between the 30s, backs to the wall: a heated box in the club's
    // navy with a silver lid to sit on, and a padded back with a rail along it.
    for (const z of BENCHES) {
      batch.box(matte, side * 33.62, 0.23, z, 0.5, 0.46, 9.5, 0, navy);
      // (Painted: bare metal lying flat mirrors a lamp bank as a white flare.)
      batch.box(matte, side * 33.6, BENCH_SEAT - 0.02, z, 0.56, 0.05, 9.6, 0, silver);
      batch.box(matte, side * 33.93, 0.79, z, 0.09, 0.44, 9.5, 0, navy);
      batch.box(matte, side * 33.88, 0.79, z, 0.02, 0.05, 9.5, 0, silver);
      batch.tube(metal, [side * 33.95, 1.04, z - 4.8], [side * 33.95, 1.04, z + 4.8], 0.025, { segments: 6 });
      for (const dz of [-4.7, -1.6, 1.6, 4.7]) batch.box(metal, side * 33.93, 0.52, z + dz, 0.12, 1.04, 0.06);
    }
    // The coaches, spread along the edge of the bench area; the players
    // are the substitutes (env/substitutes.js).
    for (let i = 0; i < 6; i++) {
      person(site, side * (29.7 + random() * 0.6), sceneZ(38 + i * 8.6 + random() * 3), -side, (random() - 0.5) * 0.9, i % 2 ? staff : shirt, i % 2 ? '#2a2d31' : '#a3977b', index++);
    }
    // Equipment trunks along the wall beyond the benches, navy with
    // silver corners, and the trainers' tent.
    for (const [yard, h] of [[31.4, 0.95], [32.9, 0.7], [88.4, 0.95], [89.9, 0.95], [91.4, 0.6]]) {
      const z = sceneZ(yard);
      batch.box(matte, side * 34.3, h / 2 + 0.08, z, 0.75, h, 1.25, 0, navy);
      for (const y of [0.1, h + 0.06]) batch.box(metal, side * 34.3, y, z, 0.79, 0.05, 1.29);
      for (const [dx, dz] of [[-0.38, -0.63], [-0.38, 0.63], [0.38, -0.63], [0.38, 0.63]]) batch.box(metal, side * 34.3 + dx, h / 2 + 0.08, z + dz, 0.05, h, 0.05);
    }
    trainersTent(batch, side * 33.35, sceneZ(25.5), side);
    // Photographers and security along the wall.
    for (let i = 0; i < 5; i++) {
      person(site, side * 34.7, sceneZ(6 + i * 26 + random() * 4), -side, random() - 0.5, i % 3 ? '#d7c21f' : '#24272b', '#24272b', index++, side > 0);
    }
  }
  // And behind both end lines.
  for (const z of [-7, 127]) {
    for (let i = 0; i < 3; i++) person(site, -16 + i * 16 + random() * 3, sceneZ(z), (random() - 0.5) * 0.5, z < 0 ? -1 : 1, i % 2 ? '#d7c21f' : '#24272b', '#24272b', index++);
  }
}

// The trainers' tent: a pop-up shelter of navy cloth drawn over three white
// hoops, upright at the sides and round on top, with a zipped door toward the
// field and the club's bar along its foot.
const TENT = { half: 1.25, wall: 1.15, length: 3.1 };
function tentProfile(grow = 0) {
  const r = TENT.half + grow, points = [[r, 0]];
  for (let i = 0; i <= 14; i++) {
    const a = i / 14 * Math.PI;
    points.push([r * Math.cos(a), TENT.wall + (1.02 + grow) * Math.sin(a) ** 0.82]);
  }
  points.push([-r, 0]);
  return points;
}
function trainersTent(batch, x, z, side) {
  const cloth = paint(), navy = tint('#14264d'), seam = tint('#0b1730'), white = tint('#e4e7ea'), silver = tint('#b9c0c7'), L = TENT.length / 2;
  const shape = new THREE.Shape(tentProfile().map(([a, b]) => new THREE.Vector2(a, b)));
  // Between the hoops the cloth hangs a little slack.
  const body = new THREE.ExtrudeGeometry(shape, { depth: TENT.length, steps: 12, bevelEnabled: false }).translate(0, 0, -L);
  const p = body.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const sag = 0.055 * Math.abs(Math.sin(Math.PI * (p.getZ(i) + L) / L)) * Math.min(1, p.getY(i));
    p.setXY(i, p.getX(i) * (1 - sag), p.getY(i) - sag * Math.max(0, p.getY(i) - TENT.wall));
  }
  body.computeVertexNormals();
  batch.place(cloth, body, x, 0, z, { color: navy });
  for (const dz of [-L, 0, L]) {
    const hoop = tentProfile(0.015).map(([a, b]) => [x + a, b, z + dz]);
    for (let i = 1; i < hoop.length; i++) batch.tube(cloth, hoop[i - 1], hoop[i], 0.026, { segments: 6, color: white });
  }
  // The foot of the cloth, the door and its zip, and the guys' sandbags.
  const face = x - side * (TENT.half + 0.012);
  for (const s of [-1, 1]) batch.box(cloth, x + s * TENT.half, 0.09, z, 0.03, 0.18, TENT.length + 0.04, 0, silver);
  batch.box(cloth, face, 0.72, z + L / 2, 0.012, 1.3, 0.92, 0, seam);
  batch.box(cloth, face - side * 0.008, 0.72, z + L / 2 - 0.4, 0.01, 1.26, 0.03, 0, silver);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) batch.box(cloth, x + sx * (TENT.half - 0.05), 0.1, z + sz * (L + 0.16), 0.42, 0.2, 0.22, 0.2 * sx * sz, seam);
}

// What else stands along a sideline on game day: a marker at every ten
// yards, the water tables at the ends of the benches, a kicking net, and
// television's cameras with their operators.
function buildKit(site) {
  const batch = site.kit, metal = metalwork();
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
  const marker = bowlShaded(new THREE.MeshStandardMaterial({ color: '#c4c4c4', map: numbers, roughness: 0.6, metalness: 0, emissive: '#ffffff', emissiveMap: numbers, emissiveIntensity: 0.03 }));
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
      person(site, x - fx * 0.75, z - fz * 0.75, fx, fz, '#24272b', '#24272b', yard + (side > 0 ? 3 : 7), side > 0);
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
// Each of the three, with what he carries, is one mesh, and his shadow
// (his stand-in, the stick and the box) one more.
function buildChains(group) {
  const crew = [];
  const matte = paint(), orange = tint('#e8641b'), black = tint('#17191c');
  for (let i = 0; i < 3; i++) {
    const member = new THREE.Group();
    member.name = 'stadium:chain';
    const site = { figures: new StaticBatch('stadium:chain'), shadows: new StaticBatch('stadium:chain-shadow') };
    person(site, 0.35, 0, 1, 0, '#f2f2ee', '#17191c', i * 3 + 1);
    for (const [batch, material] of [[site.figures, matte], [site.shadows, shadowCaster()]]) {
      batch.tube(material, [0, 0, -0.3], [0, 2.3, -0.3], 0.025, { segments: 6, color: orange });
      if (i === 0) batch.box(material, 0, 2.15, -0.3, 0.06, 0.42, 0.42, 0, orange);
      else batch.box(material, 0, 2.2, -0.3, 0.05, 0.5, 0.2, 0, orange);
      batch.box(material, 0, 0.02, -0.3, 0.16, 0.04, 0.16, 0, black);
    }
    site.figures.build(member, { vertexColors: true, castShadow: false });
    for (const mesh of site.shadows.build(member)) shadowOnly(mesh);
    group.add(member);
    crew.push(member);
  }
  return crew;
}

// --- the lamps -------------------------------------------------------------------

const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);

// A lamp's face: two rows of six round LED heads in a dark panel. By day they
// are grey glass; under the lights each head glows (the emissive map is the
// same picture), so a gantry reads as a grid of points, not a white bar.
function lampFace() {
  const texture = canvasTexture(96, 32, (c, w, h) => {
    c.fillStyle = '#16191d'; c.fillRect(0, 0, w, h);
    for (let row = 0; row < 2; row++) for (let k = 0; k < 6; k++) {
      const x = 8 + k * 16, y = 8 + row * 16;
      const g = c.createRadialGradient(x - 1.5, y - 1.5, 0.5, x, y, 6.5);
      g.addColorStop(0, '#f2f4f6'); g.addColorStop(0.75, '#b9c0c7'); g.addColorStop(1, '#4d545b');
      c.fillStyle = g; c.beginPath(); c.arc(x, y, 6.5, 0, Math.PI * 2); c.fill();
    }
  });
  texture.anisotropy = 4;
  return new THREE.MeshStandardMaterial({ name: 'lamp-face', map: texture, emissive: '#f4f7ff', emissiveMap: texture, emissiveIntensity: 0, roughness: 0.25, metalness: 0.1, side: THREE.DoubleSide });
}

// The glare of the lamps, one sprite a lamp in one draw: a hot core, a halo
// and a faint star, strongest for the lamps aimed back at the camera (their
// beams point at it). Additive, tested against depth so the roof and the
// boards hide what is behind them; drawn only when the lamps are on, from
// Balanced up, where bloom spreads it. The environment map is rendered from
// a scene of its own, so the glare is never mirrored in a helmet.
function lampGlare(positions, aims) {
  const texture = canvasTexture(128, 128, (c, w, h) => {
    c.fillStyle = '#000'; c.fillRect(0, 0, w, h);
    c.globalCompositeOperation = 'lighter';
    const halo = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    halo.addColorStop(0, 'rgba(255,255,255,1)'); halo.addColorStop(0.08, 'rgba(240,245,255,0.75)');
    halo.addColorStop(0.25, 'rgba(200,215,255,0.16)'); halo.addColorStop(1, 'rgba(180,200,255,0)');
    c.fillStyle = halo; c.fillRect(0, 0, w, h);
    for (const angle of [0, Math.PI / 2, Math.PI / 4, -Math.PI / 4]) {
      const long = angle % (Math.PI / 2) === 0 ? 0.5 : 0.3;
      c.save(); c.translate(w / 2, h / 2); c.rotate(angle);
      const ray = c.createLinearGradient(-w * long, 0, w * long, 0);
      ray.addColorStop(0, 'rgba(210,225,255,0)'); ray.addColorStop(0.5, 'rgba(230,238,255,0.4)'); ray.addColorStop(1, 'rgba(210,225,255,0)');
      c.fillStyle = ray; c.fillRect(-w * long, -0.8, 2 * w * long, 1.6);
      c.restore();
    }
  }, { srgb: false });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('aim', new THREE.Float32BufferAttribute(aims, 3));
  geometry.computeBoundingSphere();
  const uniforms = { glareMap: { value: texture }, glareStrength: { value: 0 }, glareViewport: { value: 720 } };
  const material = new THREE.ShaderMaterial({
    name: 'lamp-glare', uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */`
      attribute vec3 aim;
      uniform float glareStrength;
      uniform float glareViewport;
      varying float vGlare;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float facing = max(0.0, dot(aim, normalize(cameraPosition - position)));
        vGlare = glareStrength * (0.12 + 0.88 * pow(facing, 4.0));
        gl_Position = projectionMatrix * mv;
        // A yard and a half across, three facing the camera.
        gl_PointSize = (1.5 + 1.6 * facing * facing) * projectionMatrix[1][1] * 0.5 * glareViewport / -mv.z;
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D glareMap;
      varying float vGlare;
      void main() {
        gl_FragColor = vec4(texture2D(glareMap, gl_PointCoord).rgb * vec3(1.0, 0.98, 0.94) * vGlare, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const points = new THREE.Points(geometry, material);
  points.name = 'stadium:glare';
  points.matrixAutoUpdate = false;
  points.renderOrder = 2;
  const viewport = new THREE.Vector4();
  points.onBeforeRender = renderer => { uniforms.glareViewport.value = renderer.getCurrentViewport(viewport).w; };
  points.visible = false;
  return points;
}

// --- the whole -------------------------------------------------------------------

// `lens`: the lamp-lens material of the light poles (its glow follows the
// lighting preset). Returns the group, the handles the environment drives and
// the four floodlight positions.
export function buildStadium(lens, manager) {
  const group = new THREE.Group();
  group.name = 'stadium';
  // The cut-outs of the roof (its truss and the colonnade): alpha to coverage from High up.
  const cutouts = [];
  const samples = ringSamples(), S = STADIUM, B = S.bands;
  const end = b => [b.d + b.rows * ROW, b.y + b.rows * ROW * b.slope];

  // The stands.
  const crowd = crowdMaterial(LIT_FIELD, manager), stands = new Loft(samples);
  for (const b of B) stands.strip([b.d, b.y], end(b), { uScale: SEAT, v0: 0, v1: b.rows, info: [b.shade[0], b.shade[1], b.fill] });
  group.add(stands.mesh(crowd, 'stadium:stands'));

  // Concrete: ledges, walkways, risers, the slab under the upper deck and the wall behind it.
  const concrete = lofted(new THREE.MeshStandardMaterial({ color: '#7f8387', roughness: 0.9, metalness: 0 }));
  const dark = lofted(new THREE.MeshStandardMaterial({ color: '#2b2f34', roughness: 0.9, metalness: 0 }));
  const [e0, e1, e2, e3] = B.map(end);
  const structure = new Loft(samples)
    .profile([[0, S.wall], [B[0].d, S.wall], [B[0].d, B[0].y]])
    .profile([e0, [B[1].d, e0[1]], [B[1].d, B[1].y]])
    .profile([[e1[0], 17], [22.6, 17]])
    .profile([[22.6, 18.9], [B[2].d, 18.9]])
    .profile([e2, [B[3].d, e2[1]], [B[3].d, B[3].y]]);
  group.add(structure.mesh(concrete, 'stadium:concrete'));
  // A barrier before the first row of each tier (the ribbon board's top is the third one's).
  const middle = b => b.d + b.rows * ROW / 2;
  group.add(buildBarriers(samples, S.inner.r, [
    { offset: 0.34, bottom: S.wall, top: B[0].y + 0.56, along: middle(B[0]), open: false, sheets: 16 },
    { offset: B[1].d - 0.3, bottom: e0[1], top: B[1].y + 0.56, along: middle(B[1]), open: true, sheets: 7 },
    { offset: B[3].d - 0.3, bottom: e2[1], top: B[3].y + 0.62, along: middle(B[3]), open: true, sheets: 12 },
  ], { seat: SEAT, count: 26, aisle: 2 }, lofted));
  // Above the top row, a colonnade with the sky between its columns.
  const colonnade = lofted(new THREE.MeshStandardMaterial({ color: '#3a3f45', map: colonnadeTexture(), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.85, metalness: 0 }));
  group.add(new Loft(samples).strip(e3, [e3[0], S.canopy.y - 0.4], { uScale: 8, dRef: e3[0] }).mesh(colonnade, 'stadium:back'));

  // The field wall, the suites and the ribbon board.
  const wall = lofted(new THREE.MeshStandardMaterial({ map: wallTexture(), roughness: 0.75, metalness: 0 }));
  group.add(new Loft(samples).strip([0, 0], [0, S.wall], { wrap: WALL, dRef: 0 }).mesh(wall, 'stadium:wall'));
  // Smooth enough that a lamp bank or the low sun shows in the glass as a
  // glint; any rougher and each one spreads into a patch of glow.
  const suites = suiteGlass(crowd.userData.uniforms);
  group.add(new Loft(samples).strip([e1[0], e1[1]], [e1[0], 17], { uScale: 24, v0: 0, v1: 1 }).mesh(suites, 'stadium:suites'));
  const ribbon = new Ribbon();
  group.add(new Loft(samples).strip([22.6, 17], [22.6, 18.9], { wrap: { repeat: RIBBON.repeat } }).mesh(ribbon.material, 'stadium:ribbon'));

  // The roof: its underside and the edge that faces the field.
  const C = S.canopy;
  const roof = lofted(new THREE.MeshStandardMaterial({ map: canopyTexture(), roughness: 0.8, metalness: 0.1 }));
  // In three strips across, so the field's glow on it fades toward the back.
  const span = [0, 1, 2, 3].map(k => [C.outer + (C.inner - C.outer) * k / 3, C.y - 0.8 + 0.8 * k / 3]);
  group.add(new Loft(samples).profile(span, { uScale: 12, vScale: 12, dRef: (C.inner + C.outer) / 2 }).mesh(roof, 'stadium:roof'));
  // The leading edge: a truss three and a half yards deep and a yard and a
  // half thick above the roof's edge, its two chords solid and its webs a
  // lattice the sky shows through. The lamps hang under the bottom chord.
  // The chords, the rafters, the catwalk and the lamps' housings are one
  // mesh, each part painted its colour.
  const crown = lofted(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.4 }));
  const steel = new StaticBatch('stadium:steelwork'), whole = new THREE.Matrix4();
  const paint = { trim: new THREE.Color('#dfe2e6'), steel: new THREE.Color('#8b9299'), housing: new THREE.Color('#25292e') };
  const T = { inner: C.inner, outer: C.inner + 1.5, y0: C.y, y1: C.y + 3.5, chord: 0.4 };
  const box = (y0, y1) => [[T.inner, y0], [T.inner, y1], [T.outer, y1], [T.outer, y0], [T.inner, y0]];
  const chords = new Loft(samples);
  for (const [y0, y1] of [[T.y0, T.y0 + T.chord], [T.y1 - T.chord, T.y1]]) {
    const ring = box(y0, y1);
    for (let i = 0; i < 4; i++) chords.strip(ring[i], ring[i + 1]);
  }
  steel.add(crown, chords.mesh(crown).geometry, whole, paint.trim);
  const web = lofted(new THREE.MeshStandardMaterial({ color: '#d4d8dc', map: latticeTexture(), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.55, metalness: 0.3 }));
  const webs = new Loft(samples);
  for (const d of [T.inner, T.outer]) webs.strip([d, T.y0 + T.chord], [d, T.y1 - T.chord], { uScale: 4, dRef: d });
  group.add(webs.mesh(web, 'stadium:truss'));
  cutouts.push(colonnade, web);

  // Under the roof, a rafter every eight yards from the edge to the back, and
  // a catwalk along the middle with its toe plate and rail.
  const fall = 0.8 / (C.outer - C.inner), near = C.inner + 1.6, far = C.outer - 0.2, mid = (near + far) / 2;
  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i], b = samples[i + 1];
    if (a.seg !== b.seg) continue;
    const ax = a.x + a.nx * mid, az = a.z + a.nz * mid, bx = b.x + b.nx * mid, bz = b.z + b.nz * mid;
    const n = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / 8));
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n, nx = a.nx + (b.nx - a.nx) * t, nz = a.nz + (b.nz - a.nz) * t;
      steel.place(crown, UNIT_BOX, ax + (bx - ax) * t, C.y - fall * (mid - C.inner) - 0.6, az + (bz - az) * t, { yaw: Math.atan2(nx, nz), pitch: fall, scale: [0.18, 1.2, far - near], color: paint.steel });
    }
  }
  const walk = 45, floor = C.y - fall * (walk - C.inner) - 1.7;
  steel.add(crown, new Loft(samples)
    .strip([walk + 1.3, floor], [walk, floor], { dRef: walk })
    .strip([walk, floor], [walk, floor + 0.2], { dRef: walk })
    .strip([walk, floor + 1.0], [walk, floor + 1.1], { dRef: walk })
    .mesh(crown).geometry, whole, paint.steel);

  // Lamps under the roof's edge, a gantry every few yards all the way round:
  // a dark housing, and a face of LED heads turned down at the field.
  const lamps = new StaticBatch('stadium:lamps'), leds = lampFace(), at = [], aims = [];
  const unitFace = new THREE.PlaneGeometry(1, 1), basis = new THREE.Matrix4(), along = new THREE.Vector3(), up = new THREE.Vector3(), aim = new THREE.Vector3();
  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i], b = samples[i + 1];
    if (a.seg !== b.seg) continue;
    const ax = a.x + a.nx * (C.inner + 0.5), az = a.z + a.nz * (C.inner + 0.5), bx = b.x + b.nx * (C.inner + 0.5), bz = b.z + b.nz * (C.inner + 0.5);
    const length = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.round(length / 7)), yaw = Math.atan2(-(bz - az), bx - ax);
    const w = Math.min(3.4, length / n * 0.6);
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n, x = ax + (bx - ax) * t, z = az + (bz - az) * t, y = C.y - 0.5;
      steel.box(crown, x, y, z, w + 0.24, 0.7, 0.8, yaw, paint.housing);
      // Aimed at a point on the field in front, as the real ones are; the
      // rows of heads run along the roof edge.
      aim.set(x * 0.25 - x, -y, THREE.MathUtils.clamp(z, -112, -8) - z).normalize();
      up.crossVectors(aim, along.set(bx - ax, 0, bz - az)).normalize();
      if (up.y < 0) up.negate();
      along.crossVectors(up, aim);
      basis.makeBasis(along, up, aim).scale(new THREE.Vector3(w, w / 3, 1)).setPosition(x + aim.x * 0.42, y + aim.y * 0.42, z + aim.z * 0.42);
      lamps.add(leds, unitFace, basis);
      at.push(x + aim.x * 0.5, y + aim.y * 0.5, z + aim.z * 0.5);
      aims.push(aim.x, aim.y, aim.z);
    }
  }
  lamps.build(group, { castShadow: false, receiveShadow: false });
  steel.build(group, { castShadow: false, receiveShadow: false, vertexColors: true });
  const glare = lampGlare(at, aims);
  group.add(glare);

  // Video boards hung from the roof at both ends.
  const boards = [];
  const video = new VideoBoard(), screen = video.material;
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

  const site = { kit: new StaticBatch('stadium:sideline'), figures: new StaticBatch('stadium:sideline'), coarse: new StaticBatch('stadium:sideline'), shadows: new StaticBatch('stadium:sideline-shadow') };
  buildSidelines(site);
  buildKit(site);
  site.kit.build(group, { vertexColors: true });
  const people = site.figures.buildByRegion(group, sidelineRegion, { vertexColors: true, castShadow: false });
  site.coarse.buildByRegion(group, sidelineRegion, { vertexColors: true, castShadow: false }).forEach((mesh, i) => { people[i] = [people[i], mesh]; mesh.visible = false; });
  for (const mesh of site.shadows.build(group)) shadowOnly(mesh);
  const chains = buildChains(group);
  const substitutes = buildSubstitutes(group, BENCHES, { shadowOnly, caster: shadowCaster() });

  // Four floodlight banks under the roof edge, toward the corners.
  const heads = [];
  for (const sx of [-1, 1]) for (const z of [22, 98]) {
    heads.push({ position: new THREE.Vector3(sx * (S.inner.hx + C.inner - 1), C.y - 0.5, sceneZ(z)), aim: new THREE.Vector3(sx * 7, 0, sceneZ(z < 60 ? 42 : 78)) });
  }

  group.updateMatrixWorld(true);
  let cheer = 0.12, party = 0, glareTier = true;
  // The wave: where its front is (radians round the bowl), how far up the
  // house is for it, how long the house has been idle, and laps left.
  const wave = { front: 0, up: 0, idle: 0, laps: 0 };
  return {
    group, heads, crowd, ribbon, screen, suites, glare, substitutes,
    // How far the house is out of its seats, 0 to 1.
    get cheer() { return cheer; },

    // Performance draws one row of people and the row behind it averaged,
    // and no glare round the lamps (there is no bloom to spread it).
    setQuality(profile) {
      substitutes.setQuality(profile.props ?? 1);
      glareTier = !!profile.post?.bloom;
      // The truss and the colonnade are cut out like the trees' leaves: alpha
      // to coverage from High up, a plain alpha test below.
      const full = (profile.props ?? 1) >= 2;
      for (const m of cutouts) if (m.alphaToCoverage !== full) { m.alphaToCoverage = full; m.needsUpdate = true; }
      glare.visible = glareTier && lens.emissiveIntensity > 0;
      const lite = (profile.props ?? 1) < 1;
      if (lite === (suites.defines?.SUITE_ROOMS !== undefined)) {
        suites.defines = lite ? {} : { SUITE_ROOMS: '' };
        suites.needsUpdate = true;
      }
      if (lite === (crowd.defines?.CROWD_LITE !== undefined)) return;
      crowd.defines = lite ? { CROWD_LITE: '' } : {};
      crowd.needsUpdate = true;
    },

    // Per lighting preset: the lamps' spill on the crowd (and how much of it
    // the upper deck loses), camera flashes, how bright the signs are, and the
    // light the grass throws back up at the bowl.
    setLighting({ spill = '#000000', falloff = 0, flashes = 0, signs = 1, suites: rooms = 0.25, field = '#000000' }) {
      crowd.userData.uniforms.crowdSpill.value.set(spill);
      crowd.userData.uniforms.crowdFalloff.value = falloff;
      FIELD_GLOW.bowlField.value.set(field);
      // The lamps' own glow follows the lens of the light poles.
      leds.emissiveIntensity = lens.emissiveIntensity * 1.6;
      glare.material.uniforms.glareStrength.value = lens.emissiveIntensity / 9 * 1.5;
      glare.visible = glareTier && lens.emissiveIntensity > 0;
      this.flashes = flashes;
      ribbon.material.emissiveIntensity = screen.emissiveIntensity = signs;
      suites.emissiveIntensity = rooms;
    },

    // A game won: the house stays up for `seconds`, and the ribbon says so (0: over).
    celebrate(seconds) { party = seconds; },

    // The house follows the play: it stirs at the snap, rises as a pass goes
    // up and gets to its feet for a first down or a score, which the ribbon
    // announces. Behind the title screen (`menu`) nothing is being played:
    // the house sits, whatever the last play was.
    update(state, dt, menu = false, camera = null) {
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
      ribbon.update(dt, party > 0 ? 'win' : !r ? null : r.kind === 'touchdown' ? 'touchdown' : r.kind === 'fieldgoal' ? 'good' : r.firstDown ? 'first' : null);
      cheer += (want - cheer) * (1 - Math.exp(-dt * (want > cheer ? 6 : 1.2)));
      u.crowdCheer.value = cheer;
      // Towels come out for a score or a first down, and go as the house sits.
      const big = party > 0 || score || !!r?.firstDown;
      u.crowdLife.value.z = big ? THREE.MathUtils.smoothstep(cheer, 0.45, 0.8) : 0;
      u.crowdLife.value.w = CALM ? 0 : 1;
      substitutes.update(dt, camera, big && cheer > 0.55);
      // The staff of a stretch of sideline too small to make out are drawn from
      // their coarse copies (at the size the substitutes are).
      if (camera) {
        const reach = 14 / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
        for (const [fine, coarse] of people) {
          const far = fine.geometry.boundingBox.distanceToPoint(EYE.setFromMatrixPosition(camera.matrixWorld)) > reach;
          fine.visible = !far;
          coarse.visible = far;
        }
      }
      this.updateWave(state, dt, menu);
      u.crowdTime.value = (u.crowdTime.value + dt) % 3600;
      u.crowdFlash.value = (this.flashes || 0) * (0.25 + 1.5 * cheer);
    },

    // A house kept waiting starts a wave: after eight idle seconds behind the
    // title screen, or a dead ball left lying for twelve. It goes round the
    // bowl twice (about 25 s a lap) and dies away; the house sits at once when
    // a play starts. Never with reduced motion.
    updateWave(state, dt, menu) {
      const u = crowd.userData.uniforms.crowdLife.value;
      const waiting = !CALM && cheer < 0.3 && (menu || (state.phase === 'dead' && (state.deadTime || 0) > 12));
      wave.idle = waiting ? wave.idle + dt : Math.min(wave.idle, 0);
      if (waiting && !wave.laps && wave.idle > (menu ? 8 : 0)) {
        wave.laps = 2;
        wave.front = Math.random() * Math.PI * 2;
      }
      if (wave.laps) {
        wave.laps = waiting ? Math.max(0, wave.laps - dt * 0.25 / (Math.PI * 2)) : 0;
        // The next one waits a while.
        if (!wave.laps) wave.idle = -12;
      }
      if (wave.laps || wave.up > 0.01) wave.front = (wave.front + dt * 0.25) % (Math.PI * 2);
      const want = wave.laps > 0.03 ? 1 : 0;
      wave.up += (want - wave.up) * (1 - Math.exp(-dt * (want ? 1.5 : waiting ? 1 : 4)));
      u.x = wave.up < 0.01 ? 0 : wave.up;
      u.y = wave.front;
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

    // What the video boards show: a score line or the club's columns, and
    // between them the live picture where there is one.
    setBoard(info) { video.set(info); },
    setFeed(texture) { video.live(texture); },
  };
}
