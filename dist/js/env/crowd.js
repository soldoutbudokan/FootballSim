import * as THREE from '../../vendor/three.module.js';
import { applyBowlShade, applyFieldBounce } from './bowl.js';

// The full house. The stands are four strips of the bowl (env/stadium.js) and
// every spectator on them is drawn by their shader from the seat's row and
// number, so fifty thousand cost what five would.
//
// uv is (seat, row). Every seat hashes to a spectator: there or not, which of
// the eighty people of the atlas, a shirt (the club's navy, white and silver
// on those in jerseys, anything at all on the rest), a skin tone, hair or a
// cap, a size, and a moment to get up and a tempo to jump to. Seats come in
// blocks from aisle to aisle, six rows deep: some are season tickets, nearly
// all navy, and the visitors have a few blocks of the upper deck in the far
// west corner, in their red. Alternate rows are staggered by half a seat.
// Aisles cut the rows every 26 seats, with now and then somebody on the
// steps, and a vomitory opens under every other aisle.
//
// The atlas (scripts/bake-crowd.mjs) is pictures of modelled people, seated
// and on their feet. They carry no colours: they say how much of a pixel is
// shirt, skin, hair or trousers and accent, how it is lit and which way it
// faces, so each seat dresses and lights its own.
//
// Nor are people painted on the slope: they sit upright in their rows, as
// cards facing the field. The shader follows the view ray back from where it
// met the stand to the rows it crossed on the way, and draws the people of
// the first three it can meet there, each overlapped by the neighbour whose
// shoulder it is; so the stands are tiers of heads and shoulders from any
// side. Where a seat is narrower than a pixel along the row, a row is drawn
// as its average across the seats, and where many rows are under one pixel,
// as the average of the house, so the far stands do not shimmer.

const SEAT = 0.55, ROW = 0.9;   // yards along a row, front to back
// Each side and corner of the bowl counts its seats from a multiple of this (stadium.js).
export const SEGMENT = 512;
// Heights between the four tiers (stadium.js, STADIUM.bands).
export const TIERS = [6.85, 16, 26.4];
// The centres of the corners (stadium.js, STADIUM.inner).
const CORNER = [20, 4, -124];

// The atlas, in step with scripts/bake-crowd.mjs.
export const CROWD_ATLAS = { width: 2048, height: 1024, cell: 128, seated: 48, standing: 32, sit: 160, stand: 256, metres: 1.1, foot: -0.35, numbered: [12, 8] };
// Who wears a hat (a cap either way round, a beanie), a bit for each: the
// first and the last 24 of the seated, the standing.
export const CROWD_HATS = [8987274, 3187856, 1717110034];

function inject(source, search, replacement) {
  if (!source.includes(search)) throw new Error('Crowd shader chunk not found: ' + search);
  return source.replace(search, replacement);
}

const PARS = /* glsl */`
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
uniform sampler2D crowdWeights;
uniform sampler2D crowdForm;
uniform sampler2D crowdFar;
varying vec2 vCrowd;
varying vec4 vCrowdInfo;
// Feet up per foot out of the stand's slope.
varying float vCrowdSlope;
// In a corner of the bowl: how far its first row and the row its seats are
// counted along are from the corner's centre (0 on the straight sides).
flat varying vec2 vCrowdFan;
#define CROWD_SEAT ${SEAT}
#define CROWD_ROW ${ROW}
#define CROWD_BACK 0.55
// Metres a yard, and a seat.
#define CROWD_M 0.9144
#define CROWD_SM ${(SEAT * 0.9144).toFixed(4)}
// The centres of the bowl's corners: x, and z at the near and the far end.
#define CROWD_CORNER vec3(${CORNER.map(n => n.toFixed(3)).join(', ')})
// How far the seat is above the slope where the row's people are drawn.
#define CROWD_LAP 0.13
// Seats a pixel from which people come from the small picture.
#define CROWD_SMALL 0.12
// The most people of a row looked at where they stand one behind the other.
#ifdef CROWD_LITE
#define CROWD_ALONG 2
#else
#define CROWD_ALONG 3
#endif
// Per pixel, for the people drawn there: their block (see crowdBlock) and how far the wave lifts them.
vec2 crowdHere;
// Added to a seat's row before it is hashed, a different number for each tier:
// else the people of one tier sit again in the next.
vec2 crowdTier;
float crowdStand;    // 1 where somebody may be on their feet
float crowdWaveHere;
float crowdHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
// Four numbers for a seat.
vec4 crowdHash4(vec2 p) {
  vec4 p4 = fract(vec4(p.xyxy) * vec4(0.1031, 0.1030, 0.0973, 0.1099));
  p4 += dot(p4, p4.wzxy + 33.33);
  return fract((p4.xxyz + p4.yzzw) * p4.zywx);
}
// Along a row, u counts 26 seats from aisle to aisle: two for the aisle, 24
// to sit on. In a corner the sections are wedges: every row further up is
// longer, and has more seats.
float crowdStretch(float k) {
  return vCrowdFan.y > 0.0 ? (vCrowdFan.x + (k + 0.5) * CROWD_ROW) / vCrowdFan.y : 1.0;
}
float crowdSeats(float k) {
  return floor(24.0 * crowdStretch(k) + 0.5);
}
// Where u is among the seats of row k, alternate rows staggered: 32 numbers
// for each section, of which the first two are the aisle.
float crowdSeatAt(float u, float k, float seats) {
  float section = floor(u / 26.0), local = u - 26.0 * section;
  return 32.0 * section + (local < 2.0 ? local : 2.0 + (local - 2.0) * seats / 24.0) + 0.5 * mod(k, 2.0);
}
// The block a seat is in, aisle to aisle and six rows deep: what kind (0 the
// home crowd, 1 season tickets, 2 the visitors, a few blocks of the upper
// deck in the far west corner) and how much thinner than the stand it is
// (one block in four has more empty seats). Found once per pixel: the people
// drawn there are all within a few seats of it.
vec2 crowdBlock(vec2 uv, float upper) {
  float h = crowdHash(floor(uv / vec2(26.0, 6.0)) + 71.3), seg = floor(uv.x / 512.0), local = uv.x - seg * 512.0;
  float kind = upper > 0.5 && abs(seg - 5.0) < 0.5 && local > 26.0 && local < 104.0 ? 2.0 : step(h, 0.28);
  return vec2(kind, 0.12 * step(0.78, h));
}
// A shirt: \`fan\` 1 for one of those in a jersey.
vec3 crowdShirt(float h, float fan, float kind) {
  if (kind > 1.5) {
    if (h < 0.3 + 0.35 * fan) return vec3(0.25, 0.02, 0.022) * (0.7 + 0.6 * fract(h * 31.0));
    if (h < 0.62 + 0.3 * fan) return vec3(0.42, 0.41, 0.39);
    if (h < 0.75) return vec3(0.025, 0.024, 0.026);
  }
  float navy = kind > 0.5 && kind < 1.5 ? 0.56 + 0.28 * fan : 0.32 + 0.33 * fan;
  if (h < navy) return vec3(0.017, 0.030, 0.070) * (0.6 + 0.9 * fract(h * 31.0));
  h = (h - navy) / (1.0 - navy);
  if (fan > 0.5) return h < 0.68 ? vec3(0.44, 0.44, 0.43) : h < 0.9 ? vec3(0.19, 0.20, 0.215) : vec3(0.02, 0.02, 0.024);
  if (h < 0.19) return vec3(0.41, 0.40, 0.38);
  if (h < 0.36) return vec3(0.14, 0.145, 0.15) * (0.6 + 0.8 * fract(h * 53.0));
  if (h < 0.55) return vec3(0.017, 0.017, 0.02);
  if (h < 0.64) return vec3(0.055, 0.085, 0.145);
  if (h < 0.72) return vec3(0.27, 0.22, 0.155);
  if (h < 0.785) return vec3(0.23, 0.022, 0.025);
  if (h < 0.835) return vec3(0.045, 0.055, 0.032);
  if (h < 0.875) return vec3(0.095, 0.018, 0.03);
  if (h < 0.895) return vec3(0.34, 0.21, 0.035);
  if (h < 0.925) return vec3(0.026, 0.095, 0.065);
  if (h < 0.955) return vec3(0.17, 0.25, 0.35);
  if (h < 0.975) return vec3(0.32, 0.085, 0.025);
  if (h < 0.99) return vec3(0.33, 0.17, 0.2);
  return vec3(0.09, 0.045, 0.13);
}
// What a block's shirts average to.
vec3 crowdTone(float kind) {
  return kind > 1.5 ? vec3(0.22, 0.125, 0.12) : kind > 0.5 ? vec3(0.083, 0.084, 0.109) : vec3(0.128, 0.121, 0.136);
}
vec3 crowdSkinTone(float h) {
  return h < 0.62 ? mix(vec3(0.62, 0.37, 0.26), vec3(0.45, 0.25, 0.155), h / 0.62) : mix(vec3(0.27, 0.13, 0.075), vec3(0.085, 0.043, 0.028), (h - 0.62) / 0.38);
}
bool crowdHat(float pick, bool stands) {
  int bits = stands ? ${CROWD_HATS[2]} : pick < 24.0 ? ${CROWD_HATS[0]} : ${CROWD_HATS[1]};
  return ((bits >> int(stands || pick < 24.0 ? pick : pick - 24.0)) & 1) == 1;
}
// Hair, or the hat: the club's navy, the shirt's colour, or anything.
vec3 crowdCrown(float h, float skin, vec3 shirt, bool hat) {
  if (hat) return h < 0.42 ? vec3(0.02, 0.04, 0.11) : h < 0.56 ? shirt * 0.9 : h < 0.72 ? vec3(0.02, 0.02, 0.024) : h < 0.84 ? vec3(0.36, 0.355, 0.34) : h < 0.92 ? vec3(0.15, 0.155, 0.165) : vec3(0.2, 0.15, 0.09);
  if (h < 0.42 || skin > 0.62) return vec3(0.02, 0.0145, 0.011);
  return h < 0.7 ? vec3(0.085, 0.046, 0.024) : h < 0.88 ? vec3(0.34, 0.225, 0.095) : vec3(0.33, 0.32, 0.31);
}
// The vomitory under every other aisle, three rows deep; u in unstaggered
// seats: 1 in the opening, and in y 1 on the concrete round it.
vec2 crowdPortalAt(float u, float k) {
  vec2 d = vec2(abs(mod(u + 25.0, 52.0) - 26.0) - 3.0, abs(k - 4.5) - 1.5);
  float edge = max(d.x, d.y);
  return vec2(step(edge, 0.0), step(edge, 0.45));
}
float crowdAisleAt(float u) {
  return step(mod(u, 26.0), 2.0);
}
// Whether a seat is taken. Staggered rows leave the seat by the aisle empty;
// one step in thirty of an aisle has someone on it. \`seat\`: there is one.
float crowdTaken(vec2 cell, float fill, float h, float thin, out float steps, out float seat) {
  float seats = crowdSeats(cell.y), section = floor(cell.x / 32.0), m = cell.x - 32.0 * section + 0.5 - 0.5 * mod(cell.y, 2.0);
  steps = step(abs(m - 1.0), 0.6);
  float open = 1.0 - crowdPortalAt(26.0 * section + (m < 2.0 ? m : 2.0 + (m - 2.0) * 24.0 / seats), cell.y + 0.5).y;
  seat = step(2.25, m) * step(m, seats + 1.7) * open;
  float there = step(h, fill - thin) * seat;
#ifndef CROWD_LITE
  there += steps * step(h, 0.034) * open;
#endif
  return there;
}
// An empty seat, folded: a rounded back, brightest along its top edge.
vec4 crowdFolded(vec2 p, vec2 pixel) {
  float aa = clamp(0.5 * (pixel.x + pixel.y), 0.004, 0.2);
  vec2 d = abs(p - vec2(0.0, 0.2)) - vec2(0.13, 0.2);
  float edge = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - 0.1;
  float cover = 1.0 - smoothstep(-aa, aa, edge), lip = smoothstep(0.36, 0.47, p.y);
  return vec4(vec3(0.016, 0.028, 0.066) * (0.4 + 0.9 * clamp(p.y / 0.5, 0.0, 1.0) + 1.2 * lip), 1.0) * cover;
}
// The spectator of seat \`cell\` at p: metres across from the middle of the
// seat and up from it, where a pixel covers \`pixel\` of them; \`lod\` is the
// level of detail of the atlas to match (found once for a row: its pictures
// face the viewer, so one read of the right level does what a dearer one with
// gradients would). Premultiplied colour (rgb) and coverage; \`side\` is how much
// that point faces along the row. \`small\`: a few pixels wide, one look at
// the atlas's small picture instead of two at the large ones.
vec4 crowdPerson(vec2 cell, vec2 p, float fill, vec2 pixel, float lod, bool small, inout float side) {
  // Before the first of a section: the last of the one before.
  if (mod(cell.x, 32.0) > 30.5) cell.x -= 30.0 - crowdSeats(cell.y);
  float steps, seat, h0 = crowdHash(cell + crowdTier);
  if (crowdTaken(cell, fill, h0, crowdHere.y, steps, seat) < 0.5) {
#ifndef CROWD_LITE
    if (seat > 0.5) return crowdFolded(p, pixel);
#endif
    return vec4(0.0);
  }
  vec4 h = crowdHash4(cell + crowdTier + 17.3), g = crowdHash4((cell + crowdTier) * 1.7 + 4.1);
  float kind = crowdHere.x;
  // Each has a point of excitement at which they get up; the visitors do not
  // get up for the home side's plays; everyone stands for the wave.
  float excited = crowdCheer * (kind > 1.5 ? 0.25 : 1.0), rise = 0.17 + 0.72 * g.x;
  float up = max(max(smoothstep(rise, rise + 0.07, excited), smoothstep(0.1 + 0.4 * h.y, 0.4 + 0.4 * h.y, crowdWaveHere)), steps);
  bool stands = up > 0.5;
  // Every third seat (standing, every other) draws from the same pictures: no
  // two side by side are one person twice, or wear one number.
  float apart = stands ? 2.0 : 3.0, pick = mod(floor(cell.x) + floor(cell.y), apart) + apart * floor(g.y * 16.0), jump = 0.0;
  bool towel = false;
  if (steps > 0.5) pick = 28.0 + floor(g.y * 3.0);
  else if (stands) {
    // For a big play some have a towel to twirl; in the wave all throw their arms up.
#ifndef CROWD_LITE
    towel = kind < 1.5 && g.w < 0.4 * crowdLife.z;
#endif
    if (towel) pick = g.w < 0.2 * crowdLife.z ? 4.0 : 15.0;
    else if (crowdWaveHere > 0.4) pick = g.y < 0.25 ? 8.0 : g.y < 0.5 ? 9.0 : g.y < 0.75 ? 17.0 : 11.0;
    jump = 0.075 * smoothstep(0.5, 0.95, excited) * crowdLife.w * abs(sin(crowdTime * (4.2 + 2.6 * h.y) + h0 * 60.0));
  }
  // A size of their own, and nobody sits quite in the middle or quite still.
  float size = 0.94 + 0.13 * g.z, sway = sin(crowdTime * (0.5 + 1.5 * h.x) + h0 * 60.0) * (stands ? 0.022 : 0.008) * crowdLife.w;
  // On the way up or down: out of the seat, then to their full height.
  float lift = stands ? jump - 0.36 * (1.0 - up) * 2.0 : 0.3 * up;
  vec2 q = vec2(p.x - (h.w - 0.5) * 0.09 - sway * max(p.y - 0.3, 0.0) * (stands ? 2.2 : 1.0), p.y - CROWD_LAP - lift) / size;
  // Those without a number on the chest come both ways round.
  bool fan = stands ? pick < 8.0 : pick < 12.0;
  float flip = !fan && g.z * 7.0 - floor(g.z * 7.0) > 0.5 ? -1.0 : 1.0;
  float tall = stands ? 256.0 : 160.0;
  vec2 at = vec2(q.x * flip / 1.1 + 0.5, (q.y + 0.35) * ${(128 / 1.1).toFixed(4)});
  if (at.x < 0.008 || at.x > 0.992 || at.y < 0.5) return vec4(0.0);
  vec4 cloth = vec4(0.0), tiny = vec4(0.0);
  vec3 form = vec3(0.0);
  if (at.y < tall - 1.0) {
    vec2 uv = vec2((mod(pick, 16.0) + at.x) / 16.0, ((stands ? 480.0 : 0.0) + floor(pick / 16.0) * tall + at.y) / 1024.0);
    if (small) tiny = textureLod(crowdFar, uv, lod);
    else {
      cloth.rgb = textureLod(crowdWeights, uv, lod).rgb;
      form = textureLod(crowdForm, uv, lod).rgb;
      cloth.a = form.z;
    }
  }
  float cover = small ? tiny.a : min(dot(cloth, vec4(1.0)), 1.0);
  if (cover < 0.004 && !towel) return vec4(0.0);
  // Their clothes. The lower half of the picture's third region is trousers.
  vec3 shirt = steps > 0.5 && h0 < 0.017 ? vec3(0.40, 0.33, 0.04) : crowdShirt(h.x, fan ? 1.0 : 0.0, kind);
  vec3 skin = crowdSkinTone(h.z), crown = crowdCrown(h.w, h.z, shirt, crowdHat(pick, stands));
  vec3 legs = h.y < 0.5 ? vec3(0.032, 0.05, 0.095) : h.y < 0.8 ? vec3(0.018, 0.018, 0.021) : vec3(0.23, 0.18, 0.115);
  vec3 accent = dot(shirt, vec3(0.3333)) < 0.18 ? vec3(0.45) : kind > 1.5 ? vec3(0.24, 0.02, 0.022) : vec3(0.018, 0.032, 0.075);
  float below = stands ? 0.74 : 0.33;
  vec3 third = mix(legs, crown, step(below, q.y)), color;
  if (small) color = (shirt * tiny.r + skin * tiny.g + third * tiny.b) * 1.9;
  else {
    float inside = max(cover, 1e-3);
    color = (shirt * cloth.r + skin * cloth.g + third * cloth.b + accent * cloth.a) * (form.x / inside * 1.9);
    side = mix(side, flip * (form.y / inside * 2.0 - 1.0), step(0.05, cover));
  }
#ifndef CROWD_LITE
  if (towel) {
    float swing = crowdLife.w * sin(crowdTime * 8.0 + h0 * 20.0);
    vec2 t = vec2(q.x - 0.27 - 0.12 * swing, q.y - 1.60), aa = clamp(pixel, 0.01, 0.4);
    t.x -= 0.5 * swing * t.y;
    float cloths = (1.0 - smoothstep(-aa.x, aa.x, abs(t.x) - 0.15)) * (1.0 - smoothstep(-aa.y, aa.y, abs(t.y) - 0.11));
    color = mix(color, vec3(0.62, 0.62, 0.60) * (0.8 + 0.3 * smoothstep(-0.11, 0.11, t.y + 0.3 * t.x)), cloths);
    cover = max(cover, cloths);
  }
#endif
  return vec4(color, cover);
}
// A row where a seat is narrower than a pixel: the people averaged across
// their seats at height y (metres above the seat), a shirt for every five
// seats fading into the block's average between them, so the row neither
// stripes nor shimmers. Premultiplied: rgb is colour times coverage.
vec4 crowdRow(float u, float k, float y, float fill, float aa, bool shirts) {
  vec2 block = crowdHere;
  float kind = block.x, g = u / 5.0, gi = floor(g + 0.5);
  vec3 shirt = crowdTone(kind);
  if (shirts) shirt = mix(crowdShirt(crowdHash(vec2(gi, k + 0.5)), step(0.75, crowdHash(vec2(gi, k + 9.5))), kind), shirt, 0.55 + 0.4 * smoothstep(0.3, 0.5, abs(g - gi)));
  float up = max(clamp((crowdCheer * (kind > 1.5 ? 0.25 : 1.0) - 0.17) / 0.75, 0.0, 1.0), crowdWaveHere);
  y -= CROWD_LAP + 0.38 * up;
  float torso = 0.92 * smoothstep(-0.05 - aa, 0.02 + aa, y) * (1.0 - smoothstep(0.46 - aa, 0.60 + aa, y));
  float head = 0.36 * smoothstep(0.52 - aa, 0.58 + aa, y) * (1.0 - smoothstep(0.80 - aa, 0.90 + aa, y));
  float arms = up * 0.2 * step(0.5, y) * (1.0 - smoothstep(1.0, 1.3, y));
  float taken = (fill - block.y) * (1.0 - crowdAisleAt(u)) * (1.0 - crowdPortalAt(u, k + 0.5).y);
  // Towels over the heads after a big play, averaged too.
  float towels = crowdLife.z * step(0.5, up) * step(kind, 1.5) * 0.2 * (1.0 - smoothstep(0.08, 0.2, abs(y - 1.2)));
  vec3 rgb = shirt * (0.5 + 0.4 * clamp(y / 0.5, 0.0, 1.0)) * torso + vec3(0.155, 0.095, 0.068) * head + vec3(0.25, 0.17, 0.12) * arms + vec3(0.5) * towels;
  return vec4(rgb, min(torso + head + arms + towels, 1.0)) * taken;
}
// Row k, upright: the ray met the stand at uv and crossed the plane the
// people of row k sit in \`dv\` rows before that. Footprints come from the
// derivatives of the continuous quantities (uv, ratio, rise), so they do not
// jump where the first row drawn does. \`person\`: draw the people of the row
// (else only its average). Premultiplied colour and coverage; \`at\` gets
// (seat, metres up, seats per pixel, metres up per pixel).
vec4 crowdCard(float k, vec2 uv, float ratio, float climb, vec2 dU, vec2 dV, vec2 dRatio, vec2 dRise, float fill, bool person, inout float side, out vec4 at) {
  float dv = uv.y - CROWD_BACK - k;
  at = vec4(0.0, 0.0, 9.0, 9.0);
  if (dv < 0.0) return vec4(0.0);
  float stretch = crowdStretch(k), seats = crowdSeats(k), each = seats / 24.0, across = CROWD_ROW / (CROWD_SEAT * stretch);
  float u = uv.x - dv * across * ratio;
  float h = dv * CROWD_ROW * climb * CROWD_M;
  vec2 du = (dU - across * (dV * ratio + dv * dRatio)) * each;
  // Metres a seat.
  float metres = CROWD_SM * stretch / each;
  vec2 dh = (CROWD_ROW * CROWD_M) * (dV * climb - dv * dRise);
  // Nobody is a card in the plane of the row: seen along it (the corners of the
  // bowl) that would be a sheared sliver. Each turns to the viewer, as wide as
  // someone 0.6 as deep as they are broad: \`wide\` is the seats of the row
  // that hides, and \`lean\` how far up the ray moves, per seat, to their card.
  float wide = min(sqrt(1.0 + 0.36 * ratio * ratio), 2.2), lean = metres * ratio / (1.0 + ratio * ratio) * (vCrowdSlope - climb);
  vec2 foot = vec2((abs(du.x) + abs(du.y)) / wide, abs(dh.x) + abs(dh.y));
  at = vec4(crowdSeatAt(u, k, seats), h, foot);
#ifdef CROWD_LITE
  float w = person ? step(0.6, foot.x) : 1.0;
#else
  float w = person ? smoothstep(0.5, 0.85, foot.x) : 1.0;
#endif
  vec4 result = vec4(0.0);
  if (w < 1.0) {
    // Whoever sits here, and the neighbour on the nearer side, whose arm or
    // shoulder may reach over: every other one sits a little forward.
    float cell = floor(at.x), x = at.x - cell - 0.5, near = x < 0.0 ? -1.0 : 1.0, front = mod(cell, 2.0) < 0.5 ? 0.0 : near;
    vec2 px = vec2(du.x * metres / wide, dh.x - du.x * lean), py = vec2(du.y * metres / wide, dh.y - du.y * lean);
    vec2 pixel = 0.5 * (abs(px) + abs(py));
    bool small = foot.x > CROWD_SMALL;
    float na = dot(px, px), nb = dot(py, py), lod = 0.5 * log2(max(max(na, nb), 1e-9)) + ${Math.log2(128 / 1.1).toFixed(3)};
    lod = max(small ? lod - 2.0 : mix(lod, 0.25 * log2(max(na * nb, 1e-18)) + ${Math.log2(128 / 1.1).toFixed(3)}, 0.5), 0.0);
    // Seen along the row they overlap one behind the other, nearest first.
    bool along = wide > 1.25;
    float behind = ratio < 0.0 ? -1.0 : 1.0;
    if (along) front = -behind;
    // In the middle of a seat, with everyone sitting, no neighbour reaches;
    // of people a few pixels wide it would be the tip of an elbow.
    bool alone = !along && (small || (crowdStand < 0.5 && abs(x) < 0.2));
    if (alone) front = 0.0;
    // (One loop, not three calls: the compiler pastes a function in wherever
    // it is called, and this is the bulk of the shader.)
    float back = along ? 0.0 : near - front;
    int most = alone ? 1 : along ? CROWD_ALONG : 2;
    for (int j = 0; j < most; j++) {
      float off = j == 0 ? front : j == 1 ? back : behind, turned = 0.0;
      vec4 one = crowdPerson(vec2(cell + off, k), vec2((x - off) * metres / wide, h - (x - off) * lean), fill, pixel, lod, small, turned);
      side += j < 1 ? turned * one.a : j < 2 ? turned * (1.0 - result.a) : 0.0;
      result += (1.0 - result.a) * one;
      if (result.a > 0.98) break;
    }
  }
  if (w > 0.0) result = mix(result, crowdRow(u, k, h, fill, clamp(foot.y * 0.5, 0.012, 0.4), true), w);
  // The lap is in the shade of the row in front.
  result.rgb *= 0.3 + 0.7 * smoothstep(0.1, 0.66, h);
  return result;
}
`;

const DRAW = /* glsl */`
// The ray in the stand's own frame: along the row, out from the field, up
// (only its ratios matter, so it is not normalised).
vec3 crowdRay = -vViewPosition * mat3(viewMatrix), crowdWorld = cameraPosition + crowdRay;
vec2 crowdOut = -vCrowdInfo.zw, crowdUV = vCrowd;
if (vCrowdFan.y > 0.0) {
  // In a corner the seats are counted by the angle round its centre: the
  // triangles there would bend the rows and the aisles.
  float corner = floor(vCrowd.x / ${SEGMENT}.0 + 0.5), from = (corner - 1.0) * 0.78539816;
  vec2 arm = crowdWorld.xz - vec2(corner < 2.0 || corner > 6.0 ? CROWD_CORNER.x : -CROWD_CORNER.x, corner < 4.0 ? CROWD_CORNER.y : CROWD_CORNER.z);
  crowdOut = normalize(arm);
  crowdUV.x = corner * ${SEGMENT}.0 + (mod(atan(arm.y, arm.x) - from + 3.14159265, 6.28318531) - 3.14159265) * vCrowdFan.y / CROWD_SEAT;
}
float crowdDO = max(dot(crowdRay.xz, crowdOut), 1e-3);
float crowdRatio = dot(crowdRay.xz, vec2(-crowdOut.y, crowdOut.x)) / crowdDO;
float crowdRise = crowdRay.y / crowdDO;
float crowdClimb = max(vCrowdSlope - crowdRise, 0.04);
vec2 crowdDU = vec2(dFdx(crowdUV.x), dFdy(crowdUV.x)), crowdDV = vec2(dFdx(vCrowd.y), dFdy(vCrowd.y));
#ifdef CROWD_LITE
vec2 crowdDRatio = vec2(0.0), crowdDRise = vec2(0.0);
#else
vec2 crowdDRatio = vec2(dFdx(crowdRatio), dFdy(crowdRatio)), crowdDRise = vec2(dFdx(crowdRise), dFdy(crowdRise));
#endif
float crowdFloor = floor(vCrowd.y), crowdOn = crowdSeatAt(crowdUV.x, crowdFloor, crowdSeats(crowdFloor));
vec2 crowdCellP = vec2(floor(crowdOn), crowdFloor);
crowdHere = crowdBlock(crowdUV, step(18.0, crowdWorld.y));
crowdTier = vec2(0.0, 41.0 * (${TIERS.map(y => `step(${y.toFixed(2)}, crowdWorld.y)`).join(' + ')}));
crowdWaveHere = 0.0;
if (crowdLife.x > 0.0) {
  float d = mod(atan(crowdWorld.z + 60.0, crowdWorld.x) - crowdLife.y + 3.14159, 6.28318) - 3.14159;
  crowdWaveHere = crowdLife.x * exp(-d * d * 60.0);
}
// The first row whose people the ray can meet: the tallest of them, seated or
// on their feet with their arms up, reach this many yards. (Somebody on the
// steps stands even in a quiet house: where the ray passes over an aisle on
// its way to the stand, not only where it lands on one.)
crowdStand = max(step(0.17, crowdCheer), step(0.05, crowdWaveHere));
#ifndef CROWD_LITE
float crowdOver = crowdUV.x - 2.2 / crowdClimb * crowdRatio / CROWD_SEAT;
crowdStand = max(crowdStand, step(min(crowdUV.x, crowdOver) - 0.8, floor((max(crowdUV.x, crowdOver) + 0.8) / 26.0) * 26.0 + 2.0));
#endif
float crowdTop = mix(1.13, 2.2, crowdStand);
float crowdK = max(0.0, ceil(vCrowd.y - CROWD_BACK - crowdTop / (CROWD_ROW * crowdClimb)));
// Row by row from the front, each behind the gaps of those before it, down to
// where the ray lands. From above that is three or four; from the field,
// looking up along the stand, it skims over half a dozen before it comes down
// to someone's head. The first two are always drawn as people; between people
// a few pixels wide only specks of those further back show, and the average
// of their row does. Performance stops at two and takes the block's average
// from the first row the ray meets below its people's chins (from above, the
// third).
vec4 crowdSum = vec4(0.0), crowdAt = vec4(0.0, 0.0, 9.0, 9.0);
float crowdSide = 0.0, crowdFirst = 0.0, crowdFront = 0.0;
bool crowdNear = false;
#ifdef CROWD_LITE
#define CROWD_ROWS 12.0
#define CROWD_GAP 0.05
#else
#define CROWD_ROWS 9.0
#define CROWD_GAP 0.01
#endif
for (float k = 0.0; k < CROWD_ROWS; k++) {
  float gap = 1.0 - crowdSum.a, dv = vCrowd.y - CROWD_BACK - crowdK - k;
  if (dv < 0.0 || gap < (k < 2.0 ? 0.02 : CROWD_GAP)) break;
#ifdef CROWD_LITE
  if (k > 1.5 && (k > 10.5 || dv * CROWD_ROW * crowdClimb * CROWD_M < 0.7)) {
    crowdSum += gap * 0.85 * vCrowdInfo.y * vec4(crowdTone(crowdHere.x) * 0.45, 1.0);
    break;
  }
  bool person = true;
#else
  bool person = k < 1.5 || crowdNear || gap > 0.4;
#endif
  vec4 at;
  float side = 0.0;
  vec4 card = crowdCard(crowdK + k, crowdUV, crowdRatio, crowdClimb, crowdDU, crowdDV, crowdDRatio, crowdDRise, vCrowdInfo.y, person, side, at);
  // For the light and the flashes: which way the front person faces, and where that is.
  if (k < 0.5) { crowdNear = at.z < 0.16; crowdFront = card.a; crowdAt = at; }
  else if (k < 1.5 && crowdFront <= 0.02 && card.a > 0.0) { crowdAt = at; crowdFirst = 1.0; }
  if (k < 1.5) crowdSide += side * (k < 0.5 ? card.a : gap);
  crowdSum += gap * card;
}
// Else the stand itself where the ray meets it: dark behind and between
// people, the aisles' concrete steps.
float crowdOpen = 1.0 - crowdSum.a;
vec3 crowdColor = crowdSum.rgb;
vec2 crowdFP = vec2(fract(crowdOn), fract(vCrowd.y));
if (crowdOpen > 0.002) {
  vec3 seat = vec3(0.012, 0.012, 0.015);
  float far = smoothstep(0.3, 0.8, dot(crowdDU, crowdDU));
  // The steps: worn concrete, dark in the angle of each, a yellow nosing.
  float step1 = fract(vCrowd.y * 2.0), aisle = crowdAisleAt(crowdUV.x), rowPixel = abs(crowdDV.x) + abs(crowdDV.y), fineRow = 1.0 - smoothstep(0.08, 0.25, rowPixel);
  vec3 concrete = vec3(0.125, 0.13, 0.135) * (0.82 + 0.3 * crowdHash(floor(vec2(crowdUV.x * 2.0, vCrowd.y * 2.0))) * fineRow);
  concrete *= mix(0.82, 0.55 + 0.6 * smoothstep(0.0, 0.5, step1), fineRow);
  // (The nosings as the share of the pixel they cover, at any distance: a
  // line that is there or not at the pixel's centre crawls.)
  vec2 ends = vCrowd.y * 2.0 + max(rowPixel * 2.0, 0.02) * vec2(-0.5, 0.5), nosed = floor(ends) * 0.14 + clamp(fract(ends) - 0.86, 0.0, 0.14);
  float nosing = (nosed.y - nosed.x) / (ends.y - ends.x), seatPixel = abs(crowdDU.x) + abs(crowdDU.y);
  concrete = mix(concrete, vec3(0.42, 0.33, 0.06), 0.8 * nosing);
  // Its handrail, down the middle.
  float rail = aisle * (1.0 - smoothstep(0.04, 0.04 + 1.5 * seatPixel, abs(mod(crowdUV.x, 26.0) - 1.0)));
  concrete = mix(concrete, vec3(0.3, 0.31, 0.32), 0.8 * rail * (1.0 - far));
  // The ends of the rows: a tread to each, in the shade of the seats, and
  // the side of the last seat's stanchion.
  float end = abs(mod(crowdUV.x - 1.0 + 13.0, 26.0) - 13.0) - 1.0;
  seat = mix(vec3(0.062, 0.065, 0.07) * mix(0.7, 0.35 + 0.8 * smoothstep(0.02, 0.2, step1 * 0.5 + 0.5 * step(0.5, fract(vCrowd.y))), fineRow), seat, smoothstep(0.35, 1.1, end));
  aisle = clamp(0.5 - end / max(seatPixel, 0.01), 0.0, 1.0);
  seat = mix(seat, concrete, max(aisle, step(vCrowd.y, 0.3)));
  // The way in: its concrete surround, and the lit passage behind.
  vec2 portal = crowdPortalAt(crowdUV.x, vCrowd.y);
  if (portal.y > 0.5) seat = mix(vec3(0.21, 0.215, 0.22), vec3(0.05, 0.04, 0.028) * smoothstep(3.2, 6.2, vCrowd.y) * (0.6 + 0.6 * step(abs(mod(crowdUV.x + 25.0, 52.0) - 26.0), 1.6)), portal.x);
  crowdColor += crowdOpen * seat;
}
float crowdMask = 1.0 - crowdOpen;
// The wave: a band of people up out of the shade of the rows in front, arms high.
crowdColor *= 1.0 + 0.6 * crowdWaveHere;
// Many rows under one pixel: the average of the house.
float crowdRows = abs(crowdDV.x) + abs(crowdDV.y);
if (crowdRows > 1.3) crowdColor = mix(crowdColor, crowdTone(crowdHere.x) * 0.62 * (0.85 + 0.3 * crowdHash(floor(crowdCellP / 6.0))), smoothstep(1.3, 3.2, crowdRows));
vec2 crowdCell = vec2(floor(crowdAt.x), crowdK + crowdFirst);
float crowdFoot = max(min(crowdAt.z, 2.0), crowdRows);
diffuseColor.rgb = crowdColor * vCrowdInfo.x;
`;

// People sit upright: their fronts face the field, not the sky the stand
// slopes toward, and each part of them its own way.
const NORMAL = /* glsl */`
{
  vec2 crowdTurn = vCrowdInfo.zw + vec2(-vCrowdInfo.w, vCrowdInfo.z) * 1.5 * crowdSide * (1.0 - smoothstep(0.5, 1.0, crowdFoot));
  vec3 crowdFront = normalize((viewMatrix * vec4(crowdTurn.x, 0.35, crowdTurn.y, 0.0)).xyz);
  normal = normalize(mix(normal, crowdFront, 0.85 * crowdMask * (1.0 - smoothstep(0.6, 1.5, crowdRows))));
}
`;

// The floodlights' spill (the lamps point at the field, but nobody in the
// house sits in the dark): under the lights the lower bowl is brightest and
// the upper deck sinks toward the roof. And at night the flashes of cameras.
const EMISSIVE = /* glsl */`
totalEmissiveRadiance += diffuseColor.rgb * crowdSpill * mix(1.0, mix(1.25, 0.32, smoothstep(4.0, 34.0, crowdWorld.y)), crowdFalloff);
if (crowdFlash > 0.0) {
  float crowdSteps, crowdChair, crowdPop = step(1.0 - 0.0016 * crowdFlash, crowdHash(crowdCell + floor(crowdTime * 15.0) * vec2(7.31, 3.17))) * crowdTaken(crowdCell, vCrowdInfo.y, crowdHash(crowdCell + crowdTier), crowdHere.y, crowdSteps, crowdChair);
  float crowdLens = 1.0 - smoothstep(0.03, 0.1, length(vec2((fract(crowdAt.x) - 0.5) * CROWD_SM, crowdAt.y - 0.86)));
  totalEmissiveRadiance += vec3(20.0, 21.0, 24.0) * crowdPop * mix(crowdLens, 0.5, smoothstep(0.3, 0.9, crowdFoot));
}
`;

// The atlas's pictures. They are data, not colour; a mip level coarser
// than a few pixels a person would mix neighbours, and by then the shader
// draws the average of the row instead.
function atlas(name, manager) {
  const canLoad = typeof document !== 'undefined' && typeof document.createElementNS === 'function';
  const texture = canLoad ? new THREE.TextureLoader(manager).load(`./art/crowd-${name}.png`) : new THREE.Texture();
  texture.colorSpace = THREE.NoColorSpace;
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
  // (The small picture from its nearest level: between two of them the people
  // are a pixel or two either way.)
  texture.minFilter = name === 'far' ? THREE.LinearMipmapNearestFilter : THREE.LinearMipmapLinearFilter;
  texture.anisotropy = 1;
  return texture;
}

// The stands' material. `field`: the lit rectangle of grass (see bowl.js).
export function crowdMaterial(field, manager) {
  const uniforms = {
    crowdTime: { value: 0 }, crowdCheer: { value: 0.12 }, crowdFlash: { value: 0 },
    crowdSpill: { value: new THREE.Color(0, 0, 0) }, crowdFalloff: { value: 0 }, crowdLife: { value: new THREE.Vector4(0, 0, 0, 1) },
    crowdWeights: { value: atlas('weights', manager) }, crowdForm: { value: atlas('form', manager) }, crowdFar: { value: atlas('far', manager) },
  };
  const material = new THREE.MeshStandardMaterial({ name: 'crowd', color: '#ffffff', roughness: 0.92, metalness: 0 });
  material.userData.uniforms = uniforms;
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = 'attribute vec4 crowdInfo;\nattribute vec2 crowdFan;\nvarying vec2 vCrowd;\nvarying vec4 vCrowdInfo;\nvarying float vCrowdSlope;\nflat varying vec2 vCrowdFan;\n'
      + inject(shader.vertexShader, '#include <begin_vertex>', '#include <begin_vertex>\nvCrowd = uv;\nvCrowdInfo = crowdInfo;\nvCrowdFan = crowdFan;\nvCrowdSlope = length(normal.xz) / max(normal.y, 0.2);');
    let fragment = inject(shader.fragmentShader, '#include <map_fragment>', DRAW);
    fragment = inject(fragment, '#include <normal_fragment_maps>', NORMAL);
    shader.fragmentShader = PARS + inject(fragment, '#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + EMISSIVE);
    applyBowlShade(shader);
    applyFieldBounce(shader, field);
  };
  material.customProgramCacheKey = () => 'crowd-v21' + (material.defines?.CROWD_LITE !== undefined ? '-lite' : '');
  return material;
}
