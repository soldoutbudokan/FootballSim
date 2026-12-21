import * as THREE from '../../vendor/three.module.js';
import { StaticBatch, canvasTexture, sceneZ } from './common.js';
import { FIELD_GLOW, applyBowlShade, applyFieldBounce, bowlShaded } from './bowl.js';
import { bakeFigure, BENCH_SEAT, FIGURE_POSES } from '../athletes/figures.js';
import { buildSubstitutes } from './substitutes.js';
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

// The grass inside the field wall, which lights the bowl from below (see
// applyFieldBounce in bowl.js).
const { hx: FX, hz: FZ } = STADIUM.inner;
const LIT_FIELD = { x0: -FX, x1: FX, z0: STADIUM.centreZ - FZ, z1: STADIUM.centreZ + FZ };

// The bowl's own surfaces: in the roof's shadow by day, and lit by the field.
function lofted(material) {
  material.onBeforeCompile = shader => { applyBowlShade(shader); applyFieldBounce(shader, LIT_FIELD); };
  material.customProgramCacheKey = () => 'bowl-field-' + material.type;
  return material;
}

// People who asked for reduced motion get no wave and no twirling towels.
const CALM = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

const SEAT = 0.55;        // yards per seat along a row
const ROW = 0.9;          // yards per row, front to back
// Each side and corner numbers its seats from a multiple of this. Only the
// crowd's strips: a textured strip counts from 0, where a float still
// resolves the texels of a 2048-pixel map.
const SEGMENT_U = 512;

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
// (the club's navy for the most, greys, denim, a little white), a skin tone,
// hair or a cap, a build, and a tempo to bob and cheer to. Seats come in
// blocks from aisle to aisle, six rows deep: some are season tickets, nearly
// all navy, and the visitors have a few blocks of the upper deck in the far
// west corner, in their red. Alternate rows are staggered by half a seat.
// Aisles cut the rows every 26 seats and a vomitory opens under every other
// aisle.
//
// People are not painted on the slope: they sit upright in their rows, as
// cards facing the field. The shader follows the view ray back from where it
// met the stand to the rows it crossed on the way, and draws the people of
// the first three it can meet there; so the side
// stands seen along their length are tiers of heads and shoulders, not the
// streaks a drawing sheared by the slope would be. Where a seat is narrower
// than a pixel along the row, a row is drawn as its average across the seats,
// and where many rows are under one pixel, as the average of the house, so
// the far stands do not shimmer.

const CROWD_PARS = /* glsl */`
uniform float crowdTime;
uniform float crowdCheer;
uniform float crowdFlash;
uniform vec3 crowdSpill;
// How much of the spill the upper deck loses: the lamps aim at the field, so
// what sits behind and below them stays dim (0 by day).
uniform float crowdFalloff;
// The wave (how far up, where its front is round the bowl in radians), the
// towels (0 to 1), and whether anything may swing (0 with reduced motion).
uniform vec4 crowdLife;
varying vec2 vCrowd;
varying vec4 vCrowdInfo;
// Feet up per foot out of the stand's slope.
varying float vCrowdSlope;
#define CROWD_SEAT 0.55
#define CROWD_ROW 0.9
#define CROWD_BACK 0.55
#define CROWD_UNIT 0.75
// Per pixel, for the people drawn there: their block (see crowdBlock) and how far the wave lifts them.
vec2 crowdHere;
float crowdWaveHere;
float crowdHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
// A digit of a jersey number as seven bars, p from -1 to 1 across and up.
float crowdDigit(vec2 p, float h) {
  const int BARS[10] = int[10](119, 36, 93, 109, 46, 107, 123, 37, 127, 111);
  int bars = BARS[int(h * 9.99)];
  vec2 a = abs(p);
  if (max(a.x, a.y) > 1.0) return 0.0;
  int bit = a.y < 0.18 ? 3 : a.y > 0.72 ? (p.y > 0.0 ? 0 : 6) : p.y > 0.0 ? (p.x < 0.0 ? 1 : 2) : (p.x < 0.0 ? 4 : 5);
  if (a.y >= 0.18 && a.y <= 0.72 && a.x < 0.4) return 0.0;
  return float((bars >> bit) & 1);
}
// Where seat \`cell\` has its middle, counted, counted in the unstaggered seats of the stand.
float crowdCentre(vec2 cell) {
  return cell.x + 0.5 - 0.5 * mod(cell.y, 2.0);
}
// The block a seat is in, aisle to aisle and six rows deep: what kind (0 the
// home crowd, 1 season tickets, 2 the visitors, a few blocks of the upper
// deck in the far west corner) and how much thinner than the stand it is
// (one block in four has more empty seats). Found once per pixel: the people
// drawn there are all within a few seats of it.
vec2 crowdBlock(vec2 cell, float upper) {
  float h = crowdHash(floor(cell / vec2(26.0, 6.0)) + 71.3), seg = floor(cell.x / 512.0), local = cell.x - seg * 512.0;
  float kind = upper > 0.5 && abs(seg - 5.0) < 0.5 && local > 26.0 && local < 104.0 ? 2.0 : step(h, 0.28);
  return vec2(kind, 0.14 * step(0.74, h));
}
vec3 crowdShirt(float h, float kind) {
  if (kind > 1.5) {
    if (h < 0.4) return vec3(0.36, 0.035, 0.03);
    if (h < 0.62) return vec3(0.46, 0.45, 0.43);
    if (h < 0.72) return vec3(0.15, 0.022, 0.02);
  }
  float navy = kind > 0.5 && kind < 1.5 ? 0.6 : 0.3;
  if (h < navy) return vec3(0.026, 0.04, 0.082) * (0.7 + 0.7 * fract(h * 31.0));
  h = (h - navy) / (1.0 - navy);
  if (h < 0.18) return vec3(0.085, 0.085, 0.088);
  if (h < 0.32) return vec3(0.25, 0.25, 0.245);
  if (h < 0.42) return vec3(0.1, 0.135, 0.2);
  if (h < 0.6) return vec3(0.56, 0.55, 0.52);
  if (h < 0.72) return vec3(0.03, 0.03, 0.032);
  if (h < 0.86) return vec3(0.2, 0.15, 0.1);
  vec3 any = 0.025 + 0.3 * (0.5 + 0.5 * cos(6.2831853 * (fract(h * 37.0) + vec3(0.0, 0.33, 0.67))));
  return mix(vec3(dot(any, vec3(0.3333))), any, 0.55);
}
// What a block's shirts average to: navy-blue for the home crowd, deeper for
// the season tickets, red for the visitors.
vec3 crowdTone(float kind) {
  return kind > 1.5 ? vec3(0.3, 0.16, 0.15) : kind > 0.5 ? vec3(0.085, 0.094, 0.122) : vec3(0.135, 0.138, 0.148);
}
// What a block averages to: its shirts with the dark between the people.
vec3 crowdHouse(float kind) {
  return kind > 1.5 ? vec3(0.19, 0.1, 0.095) : kind > 0.5 ? vec3(0.072, 0.07, 0.08) : vec3(0.1, 0.096, 0.098);
}
vec3 crowdSkinTone(float h) {
  return mix(vec3(0.58, 0.36, 0.24), vec3(0.13, 0.065, 0.04), smoothstep(0.3, 0.95, h));
}
// What is on top of the head: a cap for three in ten (navy, or the colour of the shirt), or hair.
vec3 crowdCrown(float cap, float h, vec3 shirt) {
  if (cap < 0.3) return (h < 0.5 ? vec3(0.024, 0.044, 0.105) : shirt) * 0.9;
  return h < 0.5 ? vec3(0.022, 0.016, 0.012) : h < 0.76 ? vec3(0.1, 0.055, 0.028) : h < 0.92 ? vec3(0.34, 0.23, 0.1) : vec3(0.36);
}
// The vomitory under every other aisle, three rows deep; u in unstaggered seats.
float crowdPortalAt(float u, float k) {
  return step(abs(mod(u + 25.0, 52.0) - 26.0), 3.0) * step(2.5, k) * step(k, 5.5);
}
float crowdAisleAt(float u) {
  return step(mod(u, 26.0), 2.0);
}
// Whether a seat is taken. Staggered rows leave the seat by the aisle empty.
float crowdTaken(vec2 cell, float fill, float h1, float thin) {
  float u = crowdCentre(cell);
  return step(h1, fill - thin) * (1.0 - step(mod(u + 0.25, 26.0), 2.5)) * (1.0 - crowdPortalAt(u, cell.y));
}
// The spectator of seat \`cell\` at p: x across the seat from its middle, y up
// from the seat (person units, 0.75 yd). rgb: their colour there; a: whether
// they are there. aa: the pixel's footprint across and up.
vec4 crowdPerson(vec2 cell, vec2 p, float fill, vec2 aa) {
  float h1 = crowdHash(cell);
  if (crowdTaken(cell, fill, h1, crowdHere.y) < 0.5) return vec4(0.0);
  float h2 = crowdHash(cell + 17.3), h3 = crowdHash(cell * 1.7 + 4.1), h4 = crowdHash(cell + 3.3), kind = crowdHere.x;
  // The visitors do not get up for the home side's plays; everyone stands for the wave, each in their own time.
#ifdef CROWD_LITE
  float wave = crowdWaveHere;
#else
  float wave = smoothstep(0.2 + 0.35 * h2, 0.5 + 0.35 * h2, crowdWaveHere);
#endif
  float up = max(clamp(crowdCheer * (0.5 + h3) * (kind > 1.5 ? 0.25 : 1.0), 0.0, 1.0), wave);
  float lift = 0.4 * up + (0.012 + 0.07 * up) * sin(crowdTime * (4.0 + 5.0 * h2) + h1 * 60.0);
  vec2 q = vec2(p.x - (h3 - 0.5) * 0.1, p.y - lift) / (0.92 + 0.16 * h4);
  // Two in five have long hair and narrower shoulders.
  float slight = step(fract(h4 * 7.0), 0.4);
  float ax = abs(q.x), lean = max(ax - 0.27 + 0.03 * slight, 0.0);
  float wide = 0.42 - 0.035 * slight - 0.06 * (1.0 - clamp(q.y / 0.7, 0.0, 1.0));
  float torso = (1.0 - smoothstep(-aa.x, aa.x, ax - wide)) * (1.0 - smoothstep(-aa.y, aa.y, q.y - (0.84 - 0.24 * ax - 9.0 * lean * lean))) * smoothstep(-aa.y, aa.y, q.y + 0.05);
  float ha = 0.5 * (aa.x / 0.155 + aa.y / 0.19);
  vec2 hq = (q - vec2(0.0, 1.0)) / vec2(0.155, 0.195);
  float head = 1.0 - smoothstep(1.0 - ha, 1.0 + ha, length(hq));
  // On their feet, a little over half of them throw their arms up, in a V; in the wave, all of them.
  float reach = 0.72 + 0.7 * smoothstep(0.6, 0.95, up);
  float raised = step(0.6, up) * max(step(fract(h1 * 7.0), 0.56), step(0.5, wave));
  float arms = raised * (1.0 - smoothstep(-aa.x, aa.x, abs(ax - 0.31 - 0.2 * (q.y - 0.72)) - 0.05))
    * step(0.72, q.y) * (1.0 - smoothstep(-aa.y, aa.y, q.y - reach));
  vec3 shirt = crowdShirt(h2, kind) * (0.8 + 0.3 * h3);
  vec3 skin = crowdSkinTone(fract(h4 * 3.7)), crown = crowdCrown(h3, fract(h1 * 13.0), shirt);
  vec3 legs = h4 < 0.45 ? vec3(0.05, 0.065, 0.1) : h4 < 0.8 ? vec3(0.028, 0.028, 0.032) : vec3(0.27, 0.22, 0.15);
  vec3 cloth = shirt;
  float fine = 1.0 - smoothstep(0.07, 0.16, aa.x);
#ifndef CROWD_LITE
  // Near enough to see: bare forearms or long sleeves, the hands in the lap,
  // the fold where the arm lies against the side, an open collar, and on one
  // shirt in three a player's number.
  if (fine > 0.0) {
    float bare = step(fract(h2 * 11.0), 0.55) * (1.0 - raised);
    float t = clamp((0.4 - q.y) / 0.26, 0.0, 1.0);
    float forearm = (1.0 - smoothstep(0.045, 0.06 + aa.x, abs(ax - mix(0.35, 0.1, t * t)))) * (1.0 - smoothstep(0.38, 0.41, q.y)) * smoothstep(0.08, 0.12, q.y);
    float hands = 1.0 - smoothstep(0.9, 1.2, length((vec2(ax, q.y) - vec2(0.08, 0.14)) / vec2(0.075, 0.06)));
    float number = step(fract(h2 * 23.0), 0.33) * crowdDigit((vec2(ax, q.y) - vec2(0.09, 0.5)) * vec2(q.x < 0.0 ? -1.0 : 1.0, 1.0) / vec2(0.065, 0.12), fract(h1 * (q.x < 0.0 ? 57.0 : 91.0)));
    vec3 near = mix(shirt, dot(shirt, vec3(0.333)) < 0.2 ? vec3(0.5) : vec3(0.03, 0.045, 0.09), number);
    near *= 1.0 - 0.45 * (1.0 - smoothstep(0.012, 0.045, abs(ax - 0.27 + 0.05 * q.y))) * smoothstep(0.66, 0.5, q.y) * (1.0 - raised);
    near = mix(near, skin, (1.0 - smoothstep(0.05, 0.07, ax + 0.6 * max(0.78 - q.y, 0.0))) * step(0.72, q.y));
    near = mix(near, mix(shirt * 1.15, skin * 0.9, bare), forearm);
    near = mix(near, skin * 0.85, hands * (1.0 - raised));
    cloth = mix(shirt, near, fine);
  }
#endif
  // The light comes from above: shoulders catch it, the lap is in the shade
  // of the row in front, and below the belt (which shows only when they
  // stand) are the legs. A trunk is round.
  vec3 color = mix(legs, cloth * (0.58 + 0.56 * smoothstep(0.05, 0.8, q.y)), smoothstep(0.0, 0.03 + aa.y, q.y)) * (0.62 + 0.38 * sqrt(max(1.0 - ax * ax / (wide * wide + 1e-3), 0.0)));
  color = mix(color, mix(shirt, skin, smoothstep(reach - 0.42, reach - 0.36, q.y)), arms * (1.0 - torso));
  // The head: hair or a cap over the brow, the face shaded under it and
  // toward the chin, with the eyes and mouth a trace of dark.
  float hairline = 0.28 - 0.35 * hq.x * hq.x;
  vec3 face = skin * (1.12 - 0.3 * smoothstep(0.1, -0.9, hq.y));
#ifndef CROWD_LITE
  if (fine > 0.0) {
    float eyes = (1.0 - smoothstep(0.1, 0.24, abs(abs(hq.x) - 0.36))) * (1.0 - smoothstep(0.05, 0.16, abs(hq.y - 0.02)));
    float mouth = (1.0 - smoothstep(0.12, 0.3, abs(hq.x))) * (1.0 - smoothstep(0.02, 0.1, abs(hq.y + 0.52)));
    face *= 1.0 - fine * (0.6 * eyes + 0.35 * mouth);
    face *= 1.0 - 0.45 * fine * step(h3, 0.3) * (1.0 - smoothstep(0.02, 0.3, hairline - hq.y));
  }
#endif
  vec3 top = mix(face, crown * (0.75 + 0.45 * smoothstep(0.2, 1.0, hq.y)), smoothstep(hairline - 0.06, hairline + 0.06 + aa.y / 0.19, hq.y));
  float hair = slight * step(0.3, h3) * (1.0 - smoothstep(1.0 - ha, 1.0 + ha, length((q - vec2(0.0, 0.95)) / vec2(0.18, 0.25))));
  // It falls to the chin or to the shoulders, behind the neck.
  hair *= smoothstep(-0.02, 0.02, q.y - (fract(h1 * 17.0) < 0.5 ? 0.85 : 0.7)) * max(smoothstep(0.075, 0.1, ax), step(0.88, q.y));
  color = mix(color, crown * 0.75, hair * (1.0 - torso * smoothstep(0.84, 0.76, q.y) * step(0.1, ax) * 0.75));
  color = mix(color, mix(top, crown * 0.85, slight * step(0.3, h3) * smoothstep(0.7, 0.84, abs(hq.x) + 0.22 * min(hq.y, 0.0))), head);
  float cover = max(torso, max(max(head, hair), arms));
  // A big play: a share of those with their arms up twirl a towel over one hand.
#ifndef CROWD_LITE
  if (raised > 0.5 && fract(h2 * 5.3) < 0.45 * crowdLife.z && kind < 1.5) {
    float side = h3 > 0.5 ? 1.0 : -1.0, swing = crowdLife.w * sin(crowdTime * 8.0 + h1 * 20.0);
    vec2 t = vec2(q.x - side * (0.46 + 0.12 * swing), q.y - reach - 0.12);
    t.x -= 0.5 * swing * t.y;
    float towel = (1.0 - smoothstep(-aa.x, aa.x, abs(t.x) - 0.19)) * (1.0 - smoothstep(-aa.y, aa.y, abs(t.y) - 0.14));
    color = mix(color, vec3(0.58, 0.58, 0.56) * (0.85 + 0.3 * smoothstep(-0.14, 0.14, t.y)), towel);
    cover = max(cover, towel);
  }
#endif
  return vec4(color, cover);
}
// A row where a seat is narrower than a pixel: the people averaged across
// their seats at height y, a shirt for every five seats fading into the
// block's average between them, so the row neither stripes nor shimmers.
// Premultiplied: rgb is colour times coverage, a the coverage.
vec4 crowdRow(float u, float k, float y, float fill, vec2 aa, bool shirts) {
  vec2 block = crowdHere;
  float kind = block.x, g = u / 5.0, gi = floor(g + 0.5), apart = 1.0;
  vec3 shirt = crowdTone(kind);
  if (shirts) shirt = mix(crowdShirt(crowdHash(vec2(gi, k + 0.5)), kind), shirt, 0.5 + 0.4 * smoothstep(0.3, 0.5, abs(g - gi)));
#ifdef CROWD_LITE
  else {
    // Performance's row behind the first: where its seats are wider than a
    // pixel, each person's own shirt and the dark between people, without
    // their outlines.
    float c = u + 0.5 * mod(k, 2.0), ci = floor(c), sharp = 1.0 - smoothstep(0.2, 0.45, aa.x);
    shirt = mix(shirt, crowdShirt(crowdHash(vec2(ci, k) + 17.3), kind), sharp);
    apart = 1.0 - sharp * smoothstep(0.3, 0.45, abs(c - ci - 0.5));
  }
#endif
  float up = max(clamp(crowdCheer * (kind > 1.5 ? 0.25 : 1.0), 0.0, 1.0), crowdWaveHere);
  y -= 0.4 * up;
  float torso = (0.7 + 0.14 * clamp(y / 0.8, 0.0, 1.0)) * smoothstep(-0.05 - aa.y, -0.05 + aa.y, y) * (1.0 - smoothstep(0.66 - aa.y, 0.82 + aa.y, y));
  float head = 0.3 * (1.0 - smoothstep(0.5 - aa.y * 4.0, 1.0 + aa.y * 4.0, abs(y - 0.99) / 0.215));
  float arms = step(0.6, up) * (0.1 + 0.3 * crowdWaveHere) * step(0.72, y) * (1.0 - smoothstep(1.25, 1.45, y));
  float taken = (fill - block.y) * (1.0 - crowdAisleAt(u)) * (1.0 - crowdPortalAt(u, k));
  // Towels over the heads after a big play, averaged too.
  float towels = crowdLife.z * step(0.6, up) * step(kind, 1.5) * 0.2 * (1.0 - smoothstep(0.1, 0.25, abs(y - 1.55)));
  vec3 rgb = shirt * (0.72 + 0.4 * clamp(y / 0.8, 0.0, 1.0)) * 0.85 * torso + vec3(0.2, 0.13, 0.09) * head + vec3(0.3, 0.22, 0.17) * arms + vec3(0.58) * towels;
  return vec4(rgb, torso + head + arms + towels) * taken * apart;
}
// Row k, upright: the ray met the stand at uv and crossed the plane the
// people of row k sit in \`dv\` rows before that. Footprints come from the
// derivatives of the continuous quantities (uv, ratio, rise), so they do not
// jump where the first row drawn does. \`person\`: draw the people of the row
// (else only its average). Premultiplied colour and coverage; \`at\` gets
// (seat, height, footprint across, footprint up).
vec4 crowdCard(float k, vec2 uv, float ratio, float climb, vec2 dU, vec2 dV, vec2 dRatio, vec2 dRise, float fill, bool person, out vec4 at) {
  float dv = uv.y - CROWD_BACK - k;
  at = vec4(0.0, 0.0, 9.0, 9.0);
  if (dv < 0.0) return vec4(0.0);
  float u = uv.x - dv * (CROWD_ROW / CROWD_SEAT) * ratio;
  float h = dv * CROWD_ROW * climb / CROWD_UNIT;
  vec2 du = dU - (CROWD_ROW / CROWD_SEAT) * (dV * ratio + dv * dRatio);
  vec2 dh = (CROWD_ROW / CROWD_UNIT) * (dV * climb - dv * dRise);
  vec2 foot = vec2(abs(du.x) + abs(du.y), abs(dh.x) + abs(dh.y));
  at = vec4(u + 0.5 * mod(k, 2.0), h, foot);
  vec2 aa = clamp(foot * 0.5, 0.012, 0.45);
#ifdef CROWD_LITE
  float w = person ? step(0.6, foot.x) : 1.0;
#else
  float w = person ? smoothstep(0.45, 0.8, foot.x) : 1.0;
#endif
  vec4 result = vec4(0.0);
  if (w < 1.0) {
    vec4 one = crowdPerson(vec2(floor(at.x), k), vec2(fract(at.x) - 0.5, h), fill, aa);
    result = vec4(one.rgb * one.a, one.a);
  }
  if (w > 0.0) result = mix(result, crowdRow(u, k, h, fill, aa, true), w);
  // The lap is in the shade of the row in front.
  result.rgb *= 0.55 + 0.45 * smoothstep(0.05, 0.75, h);
  return result;
}
`;

const CROWD_FRAGMENT = /* glsl */`
// The ray in the stand's own frame: along the row, out from the field, up
// (only its ratios matter, so it is not normalised).
vec3 crowdRay = -vViewPosition * mat3(viewMatrix), crowdWorld = cameraPosition + crowdRay;
vec2 crowdOut = -vCrowdInfo.zw;
float crowdDO = max(dot(crowdRay.xz, crowdOut), 1e-3);
float crowdRatio = dot(crowdRay.xz, vec2(-crowdOut.y, crowdOut.x)) / crowdDO;
float crowdRise = crowdRay.y / crowdDO;
float crowdClimb = max(vCrowdSlope - crowdRise, 0.04);
vec2 crowdDU = vec2(dFdx(vCrowd.x), dFdy(vCrowd.x)), crowdDV = vec2(dFdx(vCrowd.y), dFdy(vCrowd.y));
#ifdef CROWD_LITE
vec2 crowdDRatio = vec2(0.0), crowdDRise = vec2(0.0);
#else
vec2 crowdDRatio = vec2(dFdx(crowdRatio), dFdy(crowdRatio)), crowdDRise = vec2(dFdx(crowdRise), dFdy(crowdRise));
#endif
vec2 crowdCellP = vec2(floor(vCrowd.x + 0.5 * mod(floor(vCrowd.y), 2.0)), floor(vCrowd.y));
crowdHere = crowdBlock(crowdCellP, step(18.0, crowdWorld.y));
crowdWaveHere = 0.0;
if (crowdLife.x > 0.0) {
  float d = mod(atan(crowdWorld.z + 60.0, crowdWorld.x) - crowdLife.y + 3.14159, 6.28318) - 3.14159;
  crowdWaveHere = crowdLife.x * exp(-d * d * 60.0);
}
// The first row whose people the ray can meet: the tallest of them (on
// their feet with their arms up, a towel over that) reach this high.
float crowdStand = clamp(max(crowdCheer * 1.5, crowdWaveHere * 2.0), 0.0, 1.0);
float crowdTop = CROWD_UNIT * (1.32 + 0.72 * crowdStand + 0.3 * crowdLife.z);
float crowdK = max(0.0, ceil(vCrowd.y - CROWD_BACK - crowdTop / (CROWD_ROW * crowdClimb)));
vec4 crowdAtA, crowdAtB = vec4(0.0, 0.0, 9.0, 9.0);
vec4 crowdA = crowdCard(crowdK, vCrowd, crowdRatio, crowdClimb, crowdDU, crowdDV, crowdDRatio, crowdDRise, vCrowdInfo.y, true, crowdAtA);
#ifdef CROWD_LITE
// Performance: one row of people and the row behind them averaged.
vec4 crowdB = vec4(0.0), crowdC = vec4(0.0);
if (crowdA.a < 0.995) {
  float dv = vCrowd.y - CROWD_BACK - crowdK - 1.0;
  if (dv >= 0.0) crowdB = crowdRow(vCrowd.x - dv * (CROWD_ROW / CROWD_SEAT) * crowdRatio, crowdK + 1.0, dv * CROWD_ROW * crowdClimb / CROWD_UNIT, vCrowdInfo.y, clamp(crowdAtA.zw * 0.5, 0.012, 0.45), false);
  crowdB.rgb *= 0.55 + 0.45 * smoothstep(0.05, 0.75, dv * CROWD_ROW * crowdClimb / CROWD_UNIT);
  // and the rows behind that, as the block's average.
  float h = (dv - 1.0) * CROWD_ROW * crowdClimb / CROWD_UNIT;
  crowdC = (dv >= 1.0 ? 0.85 * vCrowdInfo.y * (1.0 - smoothstep(0.75, 1.2, h)) : 0.0) * vec4(crowdTone(crowdHere.x) * 0.6, 1.0);
}
#else
vec4 crowdB = crowdA.a > 0.995 ? vec4(0.0) : crowdCard(crowdK + 1.0, vCrowd, crowdRatio, crowdClimb, crowdDU, crowdDV, crowdDRatio, crowdDRise, vCrowdInfo.y, true, crowdAtB);
// And a third, in the gaps between those two.
float crowdDv3 = vCrowd.y - CROWD_BACK - crowdK - 2.0;
vec4 crowdAtC, crowdC = crowdDv3 >= 0.0 && (1.0 - crowdA.a) * (1.0 - crowdB.a) > 0.005 ? crowdCard(crowdK + 2.0, vCrowd, crowdRatio, crowdClimb, crowdDU, crowdDV, crowdDRatio, crowdDRise, vCrowdInfo.y, true, crowdAtC) : vec4(0.0);
#endif
// Else the stand itself where the ray meets it: dark behind and between
// people, an empty seat's folded back, the aisles' concrete steps.
float crowdOpen = (1.0 - crowdA.a) * (1.0 - crowdB.a) * (1.0 - crowdC.a);
vec3 crowdColor = crowdA.rgb + (1.0 - crowdA.a) * (crowdB.rgb + (1.0 - crowdB.a) * crowdC.rgb);
vec2 crowdFP = vec2(fract(vCrowd.x + 0.5 * mod(crowdCellP.y, 2.0)), fract(vCrowd.y));
if (crowdOpen > 0.002) {
  vec3 seat = vec3(0.016, 0.016, 0.02);
#ifndef CROWD_LITE
  float fold = step(0.08, crowdFP.x) * step(crowdFP.x, 0.92) * smoothstep(0.12, 0.2, crowdFP.y) * (1.0 - smoothstep(0.64, 0.72, crowdFP.y));
  fold *= (1.0 - smoothstep(0.3, 0.8, dot(crowdDU, crowdDU))) * (1.0 - crowdTaken(crowdCellP, vCrowdInfo.y, crowdHash(crowdCellP), crowdHere.y));
  seat = mix(seat, vec3(0.03, 0.045, 0.085) * (0.7 + 0.6 * crowdFP.y), fold);
#endif
  seat = mix(seat, vec3(0.27, 0.28, 0.29) * (0.82 + 0.3 * step(0.8, crowdFP.y)), max(crowdAisleAt(vCrowd.x), step(vCrowd.y, 0.3)));
  crowdColor += crowdOpen * mix(seat, vec3(0.012), crowdPortalAt(vCrowd.x, crowdCellP.y));
}
float crowdMask = 1.0 - crowdOpen;
// The wave: a band of people up out of the shade of the rows in front, arms high.
crowdColor *= 1.0 + 0.6 * crowdWaveHere;
// Many rows under one pixel: the average of the house.
float crowdRows = abs(crowdDV.x) + abs(crowdDV.y);
if (crowdRows > 1.3) crowdColor = mix(crowdColor, crowdHouse(crowdHere.x) * (0.85 + 0.3 * crowdHash(floor(crowdCellP / 6.0))), smoothstep(1.3, 3.2, crowdRows));
// For the light and the flashes: the front person.
bool crowdFirst = crowdA.a > 0.02 || crowdB.a <= 0.0;
vec4 crowdAt = crowdFirst ? crowdAtA : crowdAtB;
vec2 crowdCell = vec2(floor(crowdAt.x), crowdFirst ? crowdK : crowdK + 1.0), crowdF = vec2(fract(crowdAt.x), crowdAt.y / 1.2);
float crowdFoot = max(min(crowdAt.z, 2.0), crowdRows);
#ifdef CROWD_LITE
float crowdH1 = fract(dot(crowdCell, vec2(0.618, 0.371)));
#else
float crowdH1 = crowdHash(crowdCell);
#endif
diffuseColor.rgb = crowdColor * vCrowdInfo.x;
`;

// People sit upright: their fronts face the field, not the sky the stand
// slopes toward, and each is turned a little differently.
const CROWD_NORMAL = /* glsl */`
{
  vec2 crowdTurn = vCrowdInfo.zw + vec2(-vCrowdInfo.w, vCrowdInfo.z) * ((crowdH1 - 0.5) * 0.7 + (0.5 - crowdF.x) * 2.4 * (1.0 - smoothstep(0.25, 0.6, crowdFoot)));
  vec3 crowdFront = normalize((viewMatrix * vec4(crowdTurn.x, 0.3, crowdTurn.y, 0.0)).xyz);
  normal = normalize(mix(normal, crowdFront, 0.6 * crowdMask * (1.0 - smoothstep(0.6, 1.5, crowdRows))));
}
`;

// The floodlights' spill (the lamps point at the field, but nobody in the
// house sits in the dark): under the lights the lower bowl is brightest and
// the upper deck sinks toward the roof. And at night the flashes of cameras.
const CROWD_EMISSIVE = /* glsl */`
totalEmissiveRadiance += diffuseColor.rgb * crowdSpill * mix(1.0, mix(1.25, 0.32, smoothstep(4.0, 34.0, crowdWorld.y)), crowdFalloff);
if (crowdFlash > 0.0) {
  float crowdPop = step(1.0 - 0.0016 * crowdFlash, crowdHash(crowdCell + floor(crowdTime * 15.0) * vec2(7.31, 3.17))) * crowdTaken(crowdCell, vCrowdInfo.y, crowdH1, crowdHere.y);
  float crowdLens = 1.0 - smoothstep(0.05, 0.2, length(crowdF - vec2(0.5, 0.86)));
  totalEmissiveRadiance += vec3(20.0, 21.0, 24.0) * crowdPop * mix(crowdLens, 0.5, smoothstep(0.3, 0.9, crowdFoot));
}
`;

function crowdMaterial() {
  const uniforms = {
    crowdTime: { value: 0 }, crowdCheer: { value: 0.12 }, crowdFlash: { value: 0 },
    crowdSpill: { value: new THREE.Color(0, 0, 0) }, crowdFalloff: { value: 0 }, crowdLife: { value: new THREE.Vector4(0, 0, 0, 1) },
  };
  const material = new THREE.MeshStandardMaterial({ name: 'crowd', color: '#ffffff', roughness: 0.88, metalness: 0 });
  material.userData.uniforms = uniforms;
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = 'attribute vec4 crowdInfo;\nvarying vec2 vCrowd;\nvarying vec4 vCrowdInfo;\nvarying float vCrowdSlope;\n'
      + inject(shader.vertexShader, '#include <begin_vertex>', '#include <begin_vertex>\nvCrowd = uv;\nvCrowdInfo = crowdInfo;\nvCrowdSlope = length(normal.xz) / max(normal.y, 0.2);');
    let fragment = inject(shader.fragmentShader, '#include <map_fragment>', CROWD_FRAGMENT);
    fragment = inject(fragment, '#include <normal_fragment_maps>', CROWD_NORMAL);
    shader.fragmentShader = CROWD_PARS + inject(fragment, '#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + CROWD_EMISSIVE);
    applyBowlShade(shader);
    applyFieldBounce(shader, LIT_FIELD);
  };
  material.customProgramCacheKey = () => 'crowd-v7' + (material.defines?.CROWD_LITE !== undefined ? '-lite' : '');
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
// ray goes on through the glass into the bay's room, 1.5 yd wide and 2.4
// deep, and stops at the first of its back wall, side walls, ceiling or
// floor: so the rooms shift with parallax as the camera moves. A panel of
// light in each ceiling, a screen on some back walls, and up to two people
// standing at the glass, dark against the room. What comes through the glass
// is what the glass does not reflect (Fresnel). Its light is the suites'
// intensity of the lighting preset. Performance keeps the flat picture.
const SUITE_PARS = /* glsl */`
#ifdef SUITE_ROOMS
float suiteHash(float n) { return fract(sin(n * 91.345) * 47453.5453); }
// 1 where x < edge, softened over aa.
float suiteBelow(float x, float edge, float aa) { return 1.0 - smoothstep(edge - aa, edge + aa, x); }
// g: where on the glass (yards along the strip, up from its foot); s: yards
// across and up the ray moves per yard into the room; aa: yards per pixel.
vec3 suiteRoom(vec2 g, vec2 s, float aa) {
  float bay = floor(g.x / 1.5), h = suiteHash(bay);
  vec2 q = vec2(g.x - bay * 1.5, g.y);
  // The frames: a mullion between bays, a sill and a head.
  float pane = (1.0 - suiteBelow(q.x, 0.05, aa)) * suiteBelow(q.x, 1.45, aa) * (1.0 - suiteBelow(q.y, 0.4, aa)) * suiteBelow(q.y, 3.4, aa);
  if (pane <= 0.0) return vec3(0.0);
  float tx = s.x > 0.0 ? (1.45 - q.x) / s.x : (0.05 - q.x) / min(s.x, -1e-4);
  float ty = s.y > 0.0 ? (3.45 - q.y) / s.y : (0.3 - q.y) / min(s.y, -1e-4);
  float t = min(2.4, min(tx, ty));
  vec2 p = q + s * t;
  // Each room its own walls, and its lights up, down, or (one in ten) off.
  vec3 wall = h < 0.3 ? vec3(0.13, 0.16, 0.24) : mix(vec3(0.4, 0.33, 0.25), vec3(0.37, 0.36, 0.35), fract(h * 7.0));
  float on = fract(h * 31.0) < 0.1 ? 0.06 : 0.5 + 0.5 * fract(h * 17.0);
  float lit = 0.25 + 0.75 * smoothstep(0.3, 3.4, p.y);
  vec3 color;
  if (t == ty && s.y > 0.0) {
    float panel = suiteBelow(abs(p.x - 0.75), 0.4, aa) * suiteBelow(abs(t - 1.2), 0.65, aa * 2.0);
    color = mix(vec3(0.3, 0.28, 0.25), vec3(2.4, 2.1, 1.6), panel);
  } else if (t == ty) {
    color = vec3(0.13, 0.11, 0.1) * (1.0 - 0.3 * t / 2.4);
  } else if (t == tx) {
    color = wall * 0.75 * lit;
  } else {
    float screen = step(0.55, fract(h * 13.0)) * suiteBelow(abs(p.x - 0.75), 0.32, aa) * suiteBelow(abs(p.y - 2.1), 0.2, aa);
    color = mix(wall * lit, vec3(0.3, 0.5, 0.85), screen);
  }
  for (int k = 0; k < 2; k++) {
    float hk = suiteHash(bay * 3.1 + float(k) * 7.7 + 1.0);
    float d = 0.45 + 0.9 * fract(hk * 11.0);
    if (hk > 0.6 || d > t) continue;
    vec2 r = q + s * d;
    float cx = 0.35 + 0.8 * fract(hk * 5.3);
    // Legs, a trunk with its shoulders, a head; a shirt lit from above.
    float body = suiteBelow(abs(r.x - cx), r.y < 0.95 ? 0.15 : 0.24, aa) * suiteBelow(r.y, 1.56, aa);
    float head = suiteBelow(length((r - vec2(cx, 1.72)) / vec2(0.11, 0.13)), 1.0, aa * 8.0);
    float who = max(body, head);
    vec3 shirt = fract(hk * 23.0) < 0.5 ? vec3(0.03, 0.05, 0.11) : fract(hk * 23.0) < 0.8 ? vec3(0.3) : vec3(0.06);
    vec3 dress = r.y < 0.95 ? vec3(0.03) : shirt;
    color = mix(color, mix(dress, vec3(0.3, 0.2, 0.14), head) * (0.45 + 0.8 * smoothstep(0.4, 1.9, r.y)), who);
    t = mix(t, d, step(0.5, who));
  }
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
function suiteGlass() {
  const material = new THREE.MeshStandardMaterial({ name: 'suites', color: '#1a222c', roughness: 0.1, metalness: 0.6, emissive: '#ffffff', emissiveMap: suiteTexture(), emissiveIntensity: 0.25 });
  material.onBeforeCompile = shader => {
    shader.fragmentShader = SUITE_PARS + inject(shader.fragmentShader, '#include <emissivemap_fragment>', SUITE_EMISSIVE);
    applyBowlShade(shader);
  };
  material.customProgramCacheKey = () => 'suites' + (material.defines?.SUITE_ROOMS !== undefined ? '-rooms' : '');
  return material;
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

// A standing figure with feet at (x, 0, z), facing (fx, fz): his body goes
// into site.figures, which casts no shadow, and his stand-in into
// site.shadows, which casts it for him. `far`: the lighter bake, for people
// no camera comes near.
function person(site, x, z, fx, fz, shirt, trousers, index, far = false) {
  const parts = bakeFigure(FIGURE_POSES[index % FIGURE_POSES.length], { far });
  const at = new THREE.Matrix4().compose(new THREE.Vector3(x, 0, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(fx, fz)), new THREE.Vector3(1, 1, 1));
  const colours = { shirt, trousers, cap: shirt, skin: SKINS[index % SKINS.length], shoes: '#1b1c1e', dark: '#221915', white: '#a89f96', sheet: '#e8e6df' };
  for (const [kind, geometry] of Object.entries(parts)) if (geometry) site.figures.add(paint(), geometry, at, tint(colours[kind] || colours.dark));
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
      batch.box(metal, side * 33.6, BENCH_SEAT - 0.02, z, 0.56, 0.05, 9.6);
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
    {
      const z = sceneZ(25.5), arch = new THREE.CylinderGeometry(1.15, 1.15, 2.7, 18, 1, false, -Math.PI / 2, Math.PI).rotateX(-Math.PI / 2);
      batch.place(matte, arch, side * 33.5, 1.0, z, { color: navy, yaw: 0 });
      batch.box(matte, side * 33.5, 0.5, z, 2.3, 1.0, 2.7, 0, navy);
      for (const dz of [-1.36, 0, 1.36]) batch.box(matte, side * 33.5, 0.5, z + dz, 2.33, 1.0, 0.05, 0, silver);
    }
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
export function buildStadium(lens) {
  const group = new THREE.Group();
  group.name = 'stadium';
  // The cut-outs of the roof (its truss and the colonnade): alpha to coverage from High up.
  const cutouts = [];
  const samples = ringSamples(), S = STADIUM, B = S.bands;
  const end = b => [b.d + b.rows * ROW, b.y + b.rows * ROW * b.slope];

  // The stands.
  const crowd = crowdMaterial(), stands = new Loft(samples);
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
  // Above the top row, a colonnade with the sky between its columns.
  const colonnade = lofted(new THREE.MeshStandardMaterial({ color: '#3a3f45', map: colonnadeTexture(), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.85, metalness: 0 }));
  group.add(new Loft(samples).strip(e3, [e3[0], S.canopy.y - 0.4], { uScale: 8, dRef: e3[0] }).mesh(colonnade, 'stadium:back'));

  // The field wall, the suites and the ribbon board.
  const wall = lofted(new THREE.MeshStandardMaterial({ map: wallTexture(), roughness: 0.75, metalness: 0 }));
  group.add(new Loft(samples).strip([0, 0], [0, S.wall], { uScale: 32, v0: 0, v1: 1, dRef: 0 }).mesh(wall, 'stadium:wall'));
  // Smooth enough that a lamp bank or the low sun shows in the glass as a
  // glint; any rougher and each one spreads into a patch of glow.
  const suites = suiteGlass();
  group.add(new Loft(samples).strip([e1[0], e1[1]], [e1[0], 17], { uScale: 24, v0: 0, v1: 1 }).mesh(suites, 'stadium:suites'));
  let ribbonWords = RIBBON.idle;
  const paintRibbon = (c, w, h) => drawRibbon(c, w, h, ribbonWords, ribbonWords !== RIBBON.idle);
  const ribbonMap = letteredTexture(repeating(canvasTexture(2048, 64, paintRibbon)), paintRibbon);
  const ribbon = sign(ribbonMap, 1);
  group.add(new Loft(samples).strip([22.6, 17], [22.6, 18.9], { uScale: 64, v0: 0, v1: 1 }).mesh(ribbon, 'stadium:ribbon'));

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

  const site = { kit: new StaticBatch('stadium:sideline'), figures: new StaticBatch('stadium:sideline'), shadows: new StaticBatch('stadium:sideline-shadow') };
  buildSidelines(site);
  buildKit(site);
  site.kit.build(group, { vertexColors: true });
  site.figures.buildByRegion(group, sidelineRegion, { vertexColors: true, castShadow: false });
  for (const mesh of site.shadows.build(group)) shadowOnly(mesh);
  const chains = buildChains(group);
  const substitutes = buildSubstitutes(group, BENCHES, { shadowOnly, caster: shadowCaster() });

  // Four floodlight banks under the roof edge, toward the corners.
  const heads = [];
  for (const sx of [-1, 1]) for (const z of [22, 98]) {
    heads.push({ position: new THREE.Vector3(sx * (S.inner.hx + C.inner - 1), C.y - 0.5, sceneZ(z)), aim: new THREE.Vector3(sx * 7, 0, sceneZ(z < 60 ? 42 : 78)) });
  }

  group.updateMatrixWorld(true);
  let cheer = 0.12, party = 0, boardKey = 'club', boardInfo = null, glareTier = true;
  // The wave: where its front is (radians round the bowl), how far up the
  // house is for it, how long the house has been idle, and laps left.
  const wave = { front: 0, up: 0, idle: 0, laps: 0 };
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
      ribbon.emissiveIntensity = screen.emissiveIntensity = signs;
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
      announce(party > 0 ? RIBBON.win : !r ? RIBBON.idle : r.kind === 'touchdown' ? RIBBON.touchdown : r.kind === 'fieldgoal' ? RIBBON.good : r.firstDown ? RIBBON.first : RIBBON.idle);
      cheer += (want - cheer) * (1 - Math.exp(-dt * (want > cheer ? 6 : 1.2)));
      u.crowdCheer.value = cheer;
      // Towels come out for a score or a first down, and go as the house sits.
      const big = party > 0 || score || !!r?.firstDown;
      u.crowdLife.value.z = big ? THREE.MathUtils.smoothstep(cheer, 0.45, 0.8) : 0;
      u.crowdLife.value.w = CALM ? 0 : 1;
      substitutes.update(dt, camera, big && cheer > 0.55);
      this.updateWave(state, dt, menu);
      u.crowdTime.value = (u.crowdTime.value + dt) % 3600;
      u.crowdFlash.value = (this.flashes || 0) * (0.25 + 1.5 * cheer);
      ribbon.emissiveMap.offset.x = (ribbon.emissiveMap.offset.x + dt * (ribbonWords === RIBBON.idle ? 0.012 : 0.03)) % 1;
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
