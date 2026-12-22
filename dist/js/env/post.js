import * as THREE from '../../vendor/three.module.js';
import { BOWL, BOWL_PARS } from './bowl.js';

// The post-processing pipeline (Balanced profile and above; Performance draws
// straight to the canvas). The scene is rendered into a multisampled HDR
// target (with a depth texture where a pass reads depth), then:
//   1. ambient occlusion from depth at half resolution (scalable-AO estimator,
//      depth-aware separable blur),
//   2. bloom of what is brighter than paper white (helmet glints, lamp lenses,
//      the sun) through a small downsample / upsample pyramid,
//      and from the same pyramid a long horizontal lens streak across the
//      hottest sources (lamps, the low sun, a glint on a helmet) and, from
//      the lamps, faint lens ghosts and a halo; the pyramid's alpha carries
//      the key of a local exposure,
//   3. the lit air (High and Ultra): at a quarter of the resolution every view
//      ray is walked through the haze, and what the sun lights of it (inside
//      the edge of the roof's shadow, or between the shadows of the trees)
//      or the lamps' beams do is added up, so light stands in the air as
//      shafts and cones,
//   4. camera motion blur (High and Ultra): every pixel of the still world is
//      smeared along the path it took across the frame since the last one,
//      found by reprojecting its depth with the previous camera. Athletes and
//      the ball mark themselves in the scene target's alpha (0) and are left
//      out, so a runner the camera tracks stays sharp over streaking grass,
//   5. depth of field for the replay and title cameras (far field only),
//   6. one composite pass: a contrast-adaptive luminance sharpen, a trace of
//      lateral colour at the frame edge on the cinematic cameras, occlusion,
//      exposure, the local exposure, bloom and streak, the broadcast tone
//      curve (ACES with its shoulder carried to white and contrast on
//      luminance; the Performance tier's materials use a refit of it), the
//      per-lighting grade (saturation, vibrance, split toning), vignette,
//      sRGB encoding and a little grain that also dithers away banding.
// In the stadium one more, tiny: the picture round the ball is copied out of
// the scene target for the video boards of the next frame (`feed`).
// Anti-aliasing is the scene target's multisampling. Everything is written
// here as compact passes; no third-party code.

const VERTEX = /* glsl */`
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

// The boards' live picture, pixels.
const FEED = { width: 384, height: 216 };

const DEPTH_PARS = /* glsl */`
uniform sampler2D tDepth;
uniform vec2 nearFar;
uniform vec2 projScale;   // tan(fov / 2) * (aspect, 1)
float linearDepth(float d) { return nearFar.x * nearFar.y / (nearFar.y - d * (nearFar.y - nearFar.x)); }
float depthAt(vec2 uv) { return linearDepth(textureLod(tDepth, uv, 0.0).x); }
// View-space position of the depth texel under uv. The position is rebuilt
// at that texel's centre, not at uv itself: on ground seen at a grazing angle depth
// changes so fast per texel that the half-texel difference shows up as bands
// of false occlusion.
vec3 viewPosition(vec2 uv) {
  ivec2 size = textureSize(tDepth, 0);
  ivec2 texel = clamp(ivec2(floor(uv * vec2(size))), ivec2(0), size - 1);
  float z = linearDepth(texelFetch(tDepth, texel, 0).x);
  return vec3(((vec2(texel) + 0.5) / vec2(size) * 2.0 - 1.0) * projScale * z, -z);
}
// Linear depth packed in two 8-bit channels (square-root encoded so the
// precision sits near the camera).
vec2 packDepth(float z) {
  float v = clamp(sqrt(z / nearFar.y), 0.0, 0.99999) * 255.0;
  return vec2(floor(v) / 255.0, fract(v));
}
float unpackDepth(vec2 p) {
  float v = p.x + p.y / 255.0;
  return v * v * nearFar.y;
}
`;

// Scalable ambient obscurance (McGuire et al.) on a spiral whose rotation
// repeats every 4 x 4 pixels, which the 4-tap blur below removes exactly.
const AO_FRAGMENT = /* glsl */`
${DEPTH_PARS}
uniform vec2 texel;       // one texel of the depth texture
uniform float radius;     // yards
uniform float intensity;
varying vec2 vUv;
const int BAYER[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
void main() {
  // This half-resolution pixel sits on a corner of four depth texels: use one.
  vec2 here = vUv + 0.25 * texel;
  vec3 P = viewPosition(here);
  float z = -P.z;
  vec2 ruv = radius / (2.0 * z * projScale);
  // Sky, and geometry so far away that the radius is under a texel.
  if (z > 0.8 * nearFar.y || ruv.y < 1.5 * texel.y) { gl_FragColor = vec4(1.0, packDepth(z), 1.0); return; }
  // Close to the lens the radius would cover half the screen: cap it.
  ruv *= min(1.0, 0.05 / ruv.y);
  vec3 Pr = viewPosition(here + vec2(texel.x, 0.0)), Pl = viewPosition(here - vec2(texel.x, 0.0));
  vec3 Pu = viewPosition(here + vec2(0.0, texel.y)), Pd = viewPosition(here - vec2(0.0, texel.y));
  vec3 dx = abs(Pr.z - P.z) < abs(P.z - Pl.z) ? Pr - P : P - Pl;
  vec3 dy = abs(Pu.z - P.z) < abs(P.z - Pd.z) ? Pu - P : P - Pd;
  vec3 N = normalize(cross(dx, dy));
  ivec2 cell = ivec2(gl_FragCoord.xy) & 3;
  float phi = float(BAYER[cell.x + cell.y * 4]) * (6.2831853 / 16.0);
  float r2 = radius * radius, sum = 0.0;
  for (int i = 0; i < AO_SAMPLES; i++) {
    float t = (float(i) + 0.5) / float(AO_SAMPLES);
    float angle = phi + float(i) * 2.3999632;
    vec2 uv = here + vec2(cos(angle), sin(angle)) * sqrt(t) * ruv;
    vec3 v = viewPosition(uv) - P;
    float vv = dot(v, v), vn = dot(v, N);
    float f = max(r2 - vv, 0.0);
    sum += f * f * f * max((vn - 0.002 * z - 0.012) / (vv + 0.0004), 0.0);
  }
  // Occlusion eases toward its most, 42 %: a hand held in front of a chest or
  // a sleeve over an arm shades it, it does not leave a patch of soot on it.
  float ao = 1.0 - 0.42 * (1.0 - exp(-1.7 * intensity * sum * 5.0 / (r2 * r2 * r2 * float(AO_SAMPLES))));
  // Fade out with distance: far geometry is fogged, and its occlusion would shimmer.
  ao = mix(ao, 1.0, smoothstep(90.0, 220.0, z));
  gl_FragColor = vec4(ao, packDepth(z), 1.0);
}`;

const AO_BLUR_FRAGMENT = /* glsl */`
uniform sampler2D tAo;
uniform ivec2 axis;       // (1, 0) or (0, 1)
uniform vec2 nearFar;
varying vec2 vUv;
float unpackDepth(vec2 p) { float v = p.x + p.y / 255.0; return v * v * nearFar.y; }
// Four taps at -2..1 texels: a box as wide as the rotation pattern. The
// result sits half a texel toward the origin; the composite samples it there.
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy), limit = textureSize(tAo, 0) - 1;
  vec4 centre = texelFetch(tAo, at, 0);
  float z = unpackDepth(centre.yz);
  float sum = centre.x, weight = 1.0;
  for (int i = -2; i <= 1; i++) {
    if (i == 0) continue;
    vec4 tap = texelFetch(tAo, clamp(at + axis * i, ivec2(0), limit), 0);
    float w = max(0.0, 1.0 - abs(unpackDepth(tap.yz) - z) / (0.04 * z + 0.05));
    sum += tap.x * w;
    weight += w;
  }
  gl_FragColor = vec4(sum / weight, centre.yz, 1.0);
}`;

// Bloom prefilter: 2x2 box of the scene, keeping only what exceeds the knee.
// The alpha carries the mean log2 of the exposed luminance of the same four
// pixels (a geometric mean, so a lamp cannot dominate it): the pyramid
// blurs it into the local exposure's key.
const BLOOM_PREFILTER_FRAGMENT = /* glsl */`
uniform sampler2D tColor;
uniform vec2 texel;
uniform float threshold;
uniform float exposure;
varying vec2 vUv;
vec4 bright(vec2 uv) {
  vec3 c = min(texture2D(tColor, uv).rgb * exposure, vec3(24.0));
  float l = max(c.r, max(c.g, c.b));
  // Soft knee; weighting by 1 / (1 + l) keeps single hot texels from flickering.
  float k = smoothstep(threshold * 0.6, threshold * 1.6, l);
  return vec4(c * k / (1.0 + l), log2(max(dot(c, vec3(0.2126, 0.7152, 0.0722)), 1e-4)));
}
void main() {
  vec4 sum = 0.25 * (bright(vUv + texel * vec2(-1.0, -1.0)) + bright(vUv + texel * vec2(1.0, -1.0))
                   + bright(vUv + texel * vec2(-1.0, 1.0)) + bright(vUv + texel * vec2(1.0, 1.0)));
  float l = max(sum.r, max(sum.g, sum.b));
  gl_FragColor = vec4(sum.rgb / max(1.0 - l, 0.04), sum.a);
}`;

// Downsample: thirteen bilinear reads, five overlapping 2x2 boxes over 6x6
// texels (the centre one weighted half, the corners an eighth each). A 2x2
// box alone made a small moving light square and pulsing. On the first level
// each box weighs 1 / (1 + its luminance), so a lone hot texel (a camera
// flash, a glint off a helmet) cannot flicker through the whole pyramid. The
// key in the alpha is a plain mean.
const DOWNSAMPLE_FRAGMENT = /* glsl */`
uniform sampler2D tColor;
uniform vec2 texel;       // one texel of the source
uniform float firefly;    // 1 on the first level, else 0
varying vec2 vUv;
vec4 tap(float x, float y) { return texture2D(tColor, vUv + texel * vec2(x, y)); }
vec4 box(vec4 p, vec4 q, vec4 r, vec4 s, float weight, inout float total) {
  vec4 mean = 0.25 * (p + q + r + s);
  float w = weight / (1.0 + firefly * dot(mean.rgb, vec3(0.2126, 0.7152, 0.0722)));
  total += w;
  return vec4(mean.rgb * w, mean.a * weight);
}
void main() {
  vec4 a = tap(-2.0, -2.0), b = tap(0.0, -2.0), c = tap(2.0, -2.0);
  vec4 d = tap(-1.0, -1.0), e = tap(1.0, -1.0);
  vec4 f = tap(-2.0, 0.0), g = tap(0.0, 0.0), h = tap(2.0, 0.0);
  vec4 i = tap(-1.0, 1.0), j = tap(1.0, 1.0);
  vec4 k = tap(-2.0, 2.0), l = tap(0.0, 2.0), m = tap(2.0, 2.0);
  float total = 0.0;
  vec4 sum = box(d, e, i, j, 0.5, total) + box(a, b, f, g, 0.125, total) + box(b, c, g, h, 0.125, total)
           + box(f, g, k, l, 0.125, total) + box(g, h, l, m, 0.125, total);
  gl_FragColor = vec4(sum.rgb / total, sum.a);
}`;

// 3x3 tent upsample (1-2-1 weights) of the smaller level added to the level
// above it: round, where four reads left a faint diamond. In the
// alpha, the key of the local exposure: this level's own log luminance
// weighted by keyBase, the coarser levels' by the rest, so the key is mostly
// the light of the neighbourhood, not of the pixel.
const UPSAMPLE_FRAGMENT = /* glsl */`
uniform sampler2D tColor;  // smaller level
uniform sampler2D tBase;   // this level's downsample
uniform vec2 texel;        // one texel of the smaller level
uniform float spread;
uniform float keyBase;
varying vec2 vUv;
void main() {
  vec2 dx = vec2(texel.x, 0.0), dy = vec2(0.0, texel.y);
  vec4 up = 0.25 * texture2D(tColor, vUv)
          + 0.125 * (texture2D(tColor, vUv + dx) + texture2D(tColor, vUv - dx) + texture2D(tColor, vUv + dy) + texture2D(tColor, vUv - dy))
          + 0.0625 * (texture2D(tColor, vUv + dx + dy) + texture2D(tColor, vUv - dx - dy) + texture2D(tColor, vUv + dx - dy) + texture2D(tColor, vUv - dx + dy));
  vec4 base = texture2D(tBase, vUv);
  gl_FragColor = vec4(base.rgb + up.rgb * spread, mix(up.a, base.a, keyBase));
}`;

// Lens streak: three horizontal passes, each wider than the last. The first
// reads the bloom prefilter at half resolution and keeps only its hot cores
// (a lamp, the sun, a glint), so a white jersey in sunlight blooms but does
// not streak; the next two draw those cores out across the frame.
const STREAK_FRAGMENT = /* glsl */`
uniform sampler2D tColor;
uniform vec2 texel;       // one texel of the source, times the tap spacing
uniform float floorLevel; // luminance below which nothing streaks (first pass)
varying vec2 vUv;
vec3 hot(vec2 uv) {
  vec3 c = texture2D(tColor, uv).rgb;
  float l = max(c.r, max(c.g, c.b));
  return c * smoothstep(floorLevel, floorLevel * 3.0 + 0.001, l);
}
void main() {
  vec3 sum = hot(vUv) * 0.2;
  float total = 0.2;
  for (int i = 1; i <= 6; i++) {
    float w = 0.2 * exp(-0.5 * float(i));
    vec2 d = vec2(texel.x * float(i), 0.0);
    sum += (hot(vUv + d) + hot(vUv - d)) * w;
    total += 2.0 * w;
  }
  gl_FragColor = vec4(sum / total, 1.0);
}`;

// Lens ghosts and a halo from the lamps, at an eighth of the resolution, added
// to the finished streak so the composite reads both at once. A ghost is the
// frame's hot cores (what the streak keeps) scaled through its centre, three
// of them mirrored to the far side, each colour scaled a little differently,
// as a lens's coatings tint and spread them. The halo is an arc of a ring
// about the centre, on the side of the lamp. Faint: a broadcast box lens
// under stadium lights, not a game's lens flare.
const GHOST_FRAGMENT = /* glsl */`
uniform sampler2D tColor;   // the bloom's eighth-resolution level: soft, as a defocused ghost is
uniform sampler2D tStreak;  // the finished streak
uniform vec3 streakTint;    // the streak's tint times its strength
uniform float ghost;        // strength of the ghosts and the halo
uniform float floorLevel;   // only the lamps and the sun are this bright at this level
uniform float aspect;       // width / height
varying vec2 vUv;
#define HALO_RADIUS 0.6
#define HALO 0.5
vec3 hot(vec2 uv) {
  vec3 c = texture2D(tColor, uv).rgb;
  // Nothing from beyond the frame's edge, where the texture repeats its edge.
  // (Written falling with the edges in order: smoothstep is undefined for edge0 >= edge1.)
  vec2 inside = 1.0 - smoothstep(vec2(0.46), vec2(0.5), abs(uv - 0.5));
  // Compressed: a ghost is as faint behind a bright lamp as behind a brighter one.
  float l = max(c.r, max(c.g, c.b));
  return c * (smoothstep(floorLevel, floorLevel * 2.5, l) / (1.0 + l) * inside.x * inside.y);
}
// This pixel sees the hot cores at 1 - k times its own distance from the
// centre: the ghost is the frame scaled by 1 / (1 - k), mirrored for k above 1.
vec3 ghostAt(vec2 fromCentre, float k, vec3 tint) {
  vec2 uv = 0.5 + fromCentre * (1.0 - k), split = fromCentre * 0.03;
  return vec3(hot(uv - split).r, hot(uv).g, hot(uv + split).b) * tint;
}
void main() {
  vec2 fromCentre = vUv - 0.5;
  vec3 sum = ghostAt(fromCentre, 2.0, vec3(0.5, 0.85, 0.6))       // mirrored, as large
           + ghostAt(fromCentre, 3.2, vec3(0.8, 0.55, 1.0)) * 1.4 // mirrored, smaller, nearer the centre
           + ghostAt(fromCentre, 1.6, vec3(1.0, 0.7, 0.4)) * 0.5  // mirrored, larger, softer
           + ghostAt(fromCentre, -1.0, vec3(0.55, 0.8, 1.0)) * 0.7; // on the lamp's side, halfway in
  // The halo: each pixel sees the hot cores 0.6 frame heights from it,
  // through the centre: a lamp near the top throws an arc below the centre.
  float r = length(fromCentre * vec2(aspect, 1.0));
  sum += hot(vUv - fromCentre * (HALO_RADIUS / max(r, 1e-3))) * vec3(0.7, 0.85, 1.0) * HALO;
  gl_FragColor = vec4(texture2D(tStreak, vUv).rgb * streakTint + sum * ghost, 1.0);
}`;

// Camera motion blur. The scene target's alpha is 1 on the still world and 0
// on what moves by itself (athletes, the ball): those neither blur nor bleed
// into the grass behind them. The first MOTION_SHARP of the longest path does
// not blur at all.
const MOTION_SHARP = '0.25';
const MOTION_FRAGMENT = /* glsl */`
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform mat4 reproject;   // this frame's clip space -> the last frame's
uniform float shutter;    // share of the frame-to-frame path that is exposed
uniform vec2 maxBlur;     // longest blur, in uv
uniform vec2 size;        // the frame, in pixels
varying vec2 vUv;
void main() {
  vec4 centre = texture2D(tColor, vUv);
  float still = clamp(centre.a, 0.0, 1.0);
  vec4 clip = vec4(vUv * 2.0 - 1.0, textureLod(tDepth, vUv, 0.0).x * 2.0 - 1.0, 1.0);
  vec4 before = reproject * clip;
  vec2 path = (vUv - (before.xy / before.w * 0.5 + 0.5)) * shutter;
  // Its length as a share of the longest (an ellipse: the limit is in pixels
  // on both axes). A camera that only drifts leaves the ground sharp, as an
  // operator's slow pan does; from there the streak grows from nothing.
  float over = length(path / maxBlur), kept = min(max(over - ${MOTION_SHARP}, 0.0), 1.0);
  if (still < 0.02 || before.w <= 0.0 || kept < 0.03) { gl_FragColor = centre; return; }
  path *= kept / over;
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
  // About one tap per 1.3 pixels of path: following play the path is a few
  // pixels, and more taps than that would read the same texels again.
  int taps = int(clamp(ceil(length(path * size) * 0.75), 2.0, float(MOTION_SAMPLES)));
  vec3 sum = centre.rgb;
  float weight = 1.0;
  for (int i = 0; i < MOTION_SAMPLES; i++) {
    if (i >= taps) break;
    float t = (float(i) + 0.5 + jitter) / float(taps) - 0.5;
    vec4 tap = texture2D(tColor, vUv + path * t);
    float w = clamp(tap.a, 0.0, 1.0);
    sum += min(tap.rgb, vec3(16.0)) * w;
    weight += w;
  }
  gl_FragColor = vec4(mix(centre.rgb, sum / weight, still), centre.a);
}`;

// The lit air. The ray through each pixel is walked in even steps from the
// lens to what it hits (at most `reach` yards), starting at an offset that
// repeats every 4 x 4 pixels, which the blur after it averages away exactly.
// At each step the haze, denser near the ground, scatters what light
// reaches it: the sun's, unless the roof or the trees shade that point
// (bowl.js, the same test as on the turf), in soft-edged sheaves as the roof's
// trusses and passing cloud would cut it; and each lamp bank's, inside its
// cone and falling off with distance. The alpha is the depth, for the upsample.
const AIR_FRAGMENT = /* glsl */`
${BOWL_PARS}
uniform sampler2D tDepth;
uniform vec2 nearFar;
uniform mat4 cameraWorld;
uniform vec2 projScale;
uniform float reach;
uniform vec3 airSun;       // the sun's colour times how strongly the haze scatters it
uniform vec3 airRight;     // two axes across the sun's rays
uniform vec3 airUp;
uniform vec4 airClearing;  // the open ground (scene x0, z0, x1, z1); the woods round it are shaded
uniform float time;
#if AIR_LAMPS > 0
uniform vec4 airLampAt[AIR_LAMPS];    // xyz the bank, w the cosine at its cone's edge
uniform vec3 airLampTo[AIR_LAMPS];    // where it points
uniform vec3 airLamp;                 // its colour times strength
#endif
varying vec2 vUv;
const int BAYER[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
float airHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float airNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(airHash(i), airHash(i + vec2(1.0, 0.0)), f.x), mix(airHash(i + vec2(0.0, 1.0)), airHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  float d = textureLod(tDepth, vUv, 0.0).x, z = nearFar.x * nearFar.y / (nearFar.y - d * (nearFar.y - nearFar.x));
  vec3 view = vec3((vUv * 2.0 - 1.0) * projScale, -1.0);
  float stretch = length(view), far = min(z * stretch, reach);
  vec3 ray = mat3(cameraWorld) * (view / stretch), from = cameraWorld[3].xyz;
  ivec2 cell = ivec2(gl_FragCoord.xy) & 3;
  float start = (float(BAYER[cell.x + cell.y * 4]) + 0.5) / 16.0, pace = far / float(AIR_STEPS);
  float toSun = dot(ray, bowlSun);
  // Haze throws light forward: brightest looking into the sun, never dark.
  float phase = 0.45 + 0.75 * pow(max(toSun, 0.0), 3.0) + 2.2 * pow(max(toSun, 0.0), 24.0);
  vec3 sum = vec3(0.0);
  for (int i = 0; i < AIR_STEPS; i++) {
    vec3 p = from + ray * (pace * (float(i) + start));
    float haze = exp(-max(p.y, 0.0) * 0.022) * step(0.0, p.y);
    if (airSun.r > 0.0) {
      vec2 woods = max(airClearing.xy - p.xz, p.xz - airClearing.zw);
      float canopy = smoothstep(0.0, 14.0, max(woods.x, woods.y)) * (1.0 - smoothstep(9.0, 20.0, p.y));
      float lit = bowlShade(p) * (1.0 - 0.92 * canopy);
      if (lit > 0.0) {
        vec2 across = vec2(dot(p, airRight), dot(p, airUp));
        float sheaf = airNoise(vec2(across.x * 0.075, across.y * 0.02 + time * 0.02)) * 0.7 + airNoise(across * vec2(0.21, 0.03) + 7.3) * 0.3;
        sum += airSun * (haze * lit * phase * (0.12 + 1.9 * smoothstep(0.35, 0.75, sheaf)));
      }
    }
#if AIR_LAMPS > 0
    for (int k = 0; k < AIR_LAMPS; k++) {
      vec3 to = p - airLampAt[k].xyz;
      float d2 = dot(to, to), along = dot(to, airLampTo[k]) * inversesqrt(d2), edge = airLampAt[k].w;
      // A bank is a few tight beams side by side, brightest along their middles.
      float beam = smoothstep(edge, mix(edge, 1.0, 0.75), along);
      vec3 side = to - airLampTo[k] * dot(to, airLampTo[k]);
      float ribs = 0.62 + 0.38 * sin(atan(side.y, length(side.xz) * sign(side.x + side.z)) * 14.0 + float(k) * 1.7);
      sum += airLamp * (exp(-max(p.y, 0.0) * 0.006) * beam * ribs * (0.7 + 0.6 * pow(max(-dot(ray, airLampTo[k]), 0.0), 2.0)) * 900.0 / (d2 + 260.0));
    }
#endif
  }
  gl_FragColor = vec4(sum * pace, z);
}`;

// Each output pixel is the plain average of the 4 x 4 pixels round it (four
// linear taps, each between four pixels), so every starting offset counts
// once and no pattern is left. Taps across a depth edge count for less. The
// 4 x 4 block is half a pixel off centre; the composite shifts it back.
const AIR_BLUR_FRAGMENT = /* glsl */`
uniform sampler2D tAir;
uniform vec2 texel;
varying vec2 vUv;
void main() {
  float z = texture2D(tAir, vUv).a;
  vec4 lit = vec4(0.0);
  for (int i = 0; i < 4; i++) {
    vec4 tap = texture2D(tAir, vUv + texel * vec2(i % 2 == 0 ? -0.5 : 1.5, i < 2 ? -0.5 : 1.5));
    lit += vec4(tap.rgb, 1.0) / (0.15 + abs(tap.a - z) / z);
  }
  gl_FragColor = vec4(lit.rgb / lit.a, z);
}`;

// Depth of field, far field only, at half resolution and in two passes.
// The first collects the far field: each texel is the mean of the four pixels
// under it, each weighted by how far it is beyond the focal plane (nothing
// for one in focus, so nothing sharp bleeds onto the background), with the
// mean weight in alpha. Its mipmaps are that picture at coarser scales.
// The second is a 12-tap disc whose radius follows the circle of confusion.
// Each tap reads the level whose texels are as wide as the taps are apart:
// twelve taps of the frame itself leave holes between them, and a camera
// flash in the crowd came out as a cluster of specks instead of a disc.
const DOF_FAR_FRAGMENT = /* glsl */`
${DEPTH_PARS}
uniform sampler2D tColor;
uniform vec2 texel;       // one texel of the frame
uniform float focus;      // yards
uniform float range;      // yards beyond the focus over which blur reaches its maximum
varying vec2 vUv;
vec4 farField(vec2 uv) {
  float w = smoothstep(0.0, 0.25, clamp((depthAt(uv) - focus) / range, 0.0, 1.0));
  return vec4(min(texture2D(tColor, uv).rgb, vec3(8.0)) * w, w);
}
void main() {
  vec2 d = texel * 0.5;
  gl_FragColor = 0.25 * (farField(vUv - d) + farField(vUv + vec2(d.x, -d.y)) + farField(vUv + vec2(-d.x, d.y)) + farField(vUv + d));
}`;

// Twelve taps spread evenly over a disc are this far apart, in radii:
// sqrt(pi / 12).
export const DOF_TAP_SPACING = 0.51;

const DOF_FRAGMENT = /* glsl */`
${DEPTH_PARS}
uniform sampler2D tColor;
uniform sampler2D tFar;   // the far field, with mipmaps
uniform vec2 texel;       // one texel of this (half-resolution) target
uniform float focus;
uniform float range;
uniform float maxBlur;    // texels
varying vec2 vUv;
void main() {
  float c = clamp((depthAt(vUv) - focus) / range, 0.0, 1.0);
  vec3 color = texture2D(tColor, vUv).rgb;
  if (c > 0.02) {
    float radius = c * maxBlur;
    float lod = max(0.0, log2(radius * ${DOF_TAP_SPACING}) + DOF_LOD_BIAS);
    // (The pixel's own colour, with next to no weight: never a division by zero.)
    vec4 sum = vec4(color, 1.0) * 0.001 + textureLod(tFar, vUv, lod);
    float phi = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
    for (int i = 0; i < 12; i++) {
      float angle = phi + float(i) * 2.3999632;
      sum += textureLod(tFar, vUv + vec2(cos(angle), sin(angle)) * sqrt((float(i) + 0.5) / 12.0) * radius * texel, lod);
    }
    color = sum.rgb / sum.a;
  }
  gl_FragColor = vec4(color, c);
}`;

// The broadcast picture: scene light, already exposed, to display light.
// Its base is the ACES fit the renderer itself uses, whose shoulder never
// quite lets anything reach white (an exposed 1.0 comes out at 0.76 of
// display light, about 225 of 255): sunlit paint, numerals and white
// jerseys looked grey. On top of it:
//   - above display 0.25 the shoulder is stretched so that the preset's
//     `white` (an exposed level) reaches display white; the mids and darks
//     are untouched, so the exposures stay as they were;
//   - contrast is a slope on luminance in log space about display mid grey
//     (where ACES puts a scene 0.18), rolled off softly into white. Colours
//     keep their hue and saturation; the old per-channel S-curve about sRGB
//     0.5 darkened most of the frame, the grass above all, and saturated it;
//   - saturation and vibrance push the channels apart in a square-root
//     encoding (close to how the eye spaces them) and then restore the
//     luminance (Rec. 709, linear light), so a colour grows more vivid
//     without changing its brightness or turning its hue: done on linear
//     values the grass turned yellow as its blue ran out.
// The Performance tier's materials take the same curve on grey, refitted
// into the form of the ACES fit itself (see PERFORMANCE_FIT), so the tiers
// look alike at no cost.
const acesFit = v => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081);
// The ACES fit of a grey of exposed scene level x (its matrices leave grey grey).
export const acesGrey = x => Math.min(1, Math.max(0, acesFit(x / 0.6)));
// Display mid grey: where ACES puts a scene 0.18.
const GREY = acesGrey(0.18);
// The display level at which a preset's `white` has been carried to white
// (1: no extension).
export const whiteKnee = white => white > 0 ? Math.min(1, Math.max(0.5, acesGrey(white))) : 1;

export const BROADCAST_GLSL = /* glsl */`
float broadcastLuma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 broadcastFit(vec3 v) {
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return a / b;
}
vec3 broadcastCurve(vec3 color, float whiteKnee, float contrast) {
  const mat3 ACESInputMat = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
  const mat3 ACESOutputMat = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
  color = clamp(ACESOutputMat * broadcastFit(ACESInputMat * (color / 0.6)), 0.0, 1.0);
  color *= 1.0 + (1.0 / whiteKnee - 1.0) * smoothstep(0.25, whiteKnee, broadcastLuma(color));
  float y = max(broadcastLuma(color), 1e-5);
  float y2 = ${GREY.toFixed(5)} * pow(y / ${GREY.toFixed(5)}, contrast);
  float over = max(y2 - 0.85, 0.0) / 0.15;
  y2 -= 0.15 * (over - over * inversesqrt(1.0 + over * over));
  return color * (y2 / y);
}
vec3 broadcastColour(vec3 color, float saturation, float vibrance) {
  float y = max(broadcastLuma(color), 1e-6);
  vec3 seen = sqrt(max(color, 0.0));   // near display gamma: how vivid it looks
  float vivid = max(seen.r, max(seen.g, seen.b)) - min(seen.r, min(seen.g, seen.b));
  float mid = broadcastLuma(seen);
  seen = max(mid + (seen - mid) * (saturation + vibrance * (1.0 - vivid)), 0.0);
  return seen * seen * (y / max(broadcastLuma(seen * seen), 1e-6));
}`;

// The curve in JavaScript, for a grey of exposed scene level x: the display
// value (sRGB-encoded, 0 to 1) the composite gives it under `grade`.
export function toneCurve(x, { white = 0, contrast = 1 } = {}) {
  const knee = whiteKnee(white);
  let y = acesGrey(x);
  const t = Math.min(1, Math.max(0, (y - 0.25) / (knee - 0.25)));
  y *= 1 + (1 / knee - 1) * t * t * (3 - 2 * t);
  y = GREY * Math.pow(Math.max(y, 1e-5) / GREY, contrast);
  const over = Math.max(y - 0.85, 0) / 0.15;
  y -= 0.15 * (over - over / Math.sqrt(1 + over * over));
  y = Math.min(1, y);
  return y <= 0.0031308 ? y * 12.92 : 1.055 * Math.pow(y, 1 / 2.4) - 0.055;
}

function replaceOnce(source, search, replacement) {
  if (!source.includes(search)) throw new Error('Shader chunk not found: ' + search);
  return source.replace(search, replacement);
}

// Performance draws straight to the canvas, and there the materials tone map
// themselves: three calls CustomToneMapping when the renderer asks for it,
// once for every fragment drawn, overdraw included. Run there, the
// composite's curve and grade cost the tier 3 to 18 % a frame in software
// rendering (noisy in-page measurements). Instead the ACES fit,
// (v (v + a) - b) / (v (c v + d) + e) between the same matrices, is given
// new coefficients, fitted (least squares on display values) so that a grey
// follows toneCurve() with PERFORMANCE_GRADE: within 2/255 rms and 6/255 at
// most, its white point reached at 2.5 and nothing clipped below 2.4. It
// costs exactly what three's ACESFilmicToneMapping did. Contrast acts per
// channel here, which saturates the mids about as much as the grade's
// vibrance does in the composite. A device that Auto moves between Balanced
// and Performance keeps the character of its picture. Patched when this
// module loads, before anything is compiled.
export const PERFORMANCE_GRADE = { white: 2.5, contrast: 1.18 };
export const PERFORMANCE_FIT = [0.0271502, 0.000319042, 1.00886, -0.101467, 0.400183];
// The Performance curve for a grey of exposed scene level x, in display light (0 to 1).
export function performanceGrey(x) {
  const [a, b, c, d, e] = PERFORMANCE_FIT, v = x / 0.6;
  return Math.min(1, Math.max(0, (v * (v + a) - b) / (v * (c * v + d) + e)));
}
const signed = k => (k < 0 ? '- ' : '+ ') + Math.abs(k);
THREE.ShaderChunk.tonemapping_pars_fragment = replaceOnce(THREE.ShaderChunk.tonemapping_pars_fragment,
  'vec3 CustomToneMapping( vec3 color ) { return color; }', `vec3 CustomToneMapping( vec3 color ) {
  const mat3 ACESInputMat = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
  const mat3 ACESOutputMat = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
  vec3 v = ACESInputMat * (color * (toneMappingExposure / 0.6));
  vec3 a = v * (v ${signed(PERFORMANCE_FIT[0])}) ${signed(-PERFORMANCE_FIT[1])};
  vec3 b = v * (${PERFORMANCE_FIT[2]} * v ${signed(PERFORMANCE_FIT[3])}) ${signed(PERFORMANCE_FIT[4])};
  return clamp(ACESOutputMat * (a / b), 0.0, 1.0);
}`);

const COMPOSITE_FRAGMENT = /* glsl */`
${BROADCAST_GLSL}
uniform sampler2D tColor;
uniform sampler2D tAo;
uniform sampler2D tBloom;
uniform sampler2D tStreak;
uniform sampler2D tDof;
uniform sampler2D tAir;
uniform sampler2D tDepth;
uniform vec2 nearFar;
uniform vec2 airTexel;
uniform vec2 texel;
uniform float exposure;
uniform float aoStrength;
uniform vec2 aoOffset;
uniform float bloomStrength;
uniform vec3 streakTint;
uniform float sharpen;
uniform float fringe;
uniform float localKey;
uniform float localStrength;
uniform float whiteKnee;
uniform float contrast;
uniform float saturation;
uniform float vibrance;
uniform vec3 shadowTint;
uniform vec3 highlightTint;
uniform float vignette;
uniform float grain;
uniform float time;
uniform float aspect;
varying vec2 vUv;

vec3 toSrgb(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}
float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float lumaOf(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
// The frame is as large as the picture: its pixels are read as they are.
vec3 pixel(int x, int y) { return texelFetch(tColor, clamp(ivec2(gl_FragCoord.xy) + ivec2(x, y), ivec2(0), textureSize(tColor, 0) - 1), 0).rgb; }
void main() {
  vec3 color = pixel(0, 0);
#ifdef USE_SHARPEN
  // Unsharp mask on luminance, in a compressed range so that a lamp or a
  // glint does not ring. It brightens by at most 0.06 of that range and
  // darkens by at most a quarter of the pixel's own level: a white line on
  // dark grass gains an edge, and the grass beside it no black outline.
  // The amount follows the local contrast, as in AMD's contrast-adaptive
  // sharpening: full on the grass and the faces of the numerals, little where
  // neighbours differ wildly (the crowd's seat-by-seat colour, the far
  // field's sub-pixel lines), which sharpening would only make fizz.
  // The colour keeps its hue: only its level moves.
  vec4 ln = vec4(lumaOf(pixel(1, 0)), lumaOf(pixel(-1, 0)), lumaOf(pixel(0, 1)), lumaOf(pixel(0, -1))) * exposure;
  float lc = lumaOf(color) * exposure, la = dot(ln, vec4(0.25));
  float tc = lc / (1.0 + lc), ta = la / (1.0 + la);
  vec4 tn = ln / (1.0 + ln);
  float lo = min(tc, min(min(tn.x, tn.y), min(tn.z, tn.w))), hi = max(tc, max(max(tn.x, tn.y), max(tn.z, tn.w)));
  float amount = sharpen * clamp(min(lo, 1.0 - hi) / max(hi, 1e-4), 0.0, 1.0);
  float sharper = clamp(tc + clamp((tc - ta) * amount, -0.25 * tc, 0.06), 0.0, 0.985);
  color *= (sharper / (1.0 - sharper)) / max(lc, 1e-4);
#endif
#ifdef USE_FRINGE
  // Lateral colour: red and blue part company toward the corners.
  vec2 fromCentre = vUv - 0.5;
  vec2 shift = fromCentre * dot(fromCentre, fromCentre) * fringe;
  color.r = mix(color.r, texture2D(tColor, vUv - shift).r, 0.85);
  color.b = mix(color.b, texture2D(tColor, vUv + shift).b, 0.85);
#endif
#ifdef USE_DOF
  vec4 dof = texture2D(tDof, vUv);
  color = mix(color, dof.rgb, smoothstep(0.05, 0.6, dof.a));
#endif
#ifdef USE_AO
  float ao = texture2D(tAo, vUv + aoOffset).r;
  // Occlusion mostly removes ambient light: bright, directly lit surfaces keep more of theirs.
  float lit = clamp(dot(color, vec3(0.2126, 0.7152, 0.0722)) * exposure * 1.4, 0.0, 1.0);
  color *= mix(1.0, ao, aoStrength * (1.0 - 0.35 * lit));
#endif
#ifdef USE_AIR
  // The lit air, from a quarter of the resolution: the four nearest texels,
  // each counted by how near its depth is to this pixel's, so a player keeps
  // the little light that stands in front of him, not the shaft behind.
  {
    float d = textureLod(tDepth, vUv, 0.0).x, z = nearFar.x * nearFar.y / (nearFar.y - d * (nearFar.y - nearFar.x));
    vec4 lit = vec4(0.0);
    for (int i = 0; i < 4; i++) {
      vec4 tap = texture2D(tAir, vUv + airTexel * vec2(i % 2 == 0 ? -1.0 : 0.0, i < 2 ? -1.0 : 0.0));
      float w = 1.0 / (0.05 + abs(tap.a - z) / z);
      lit += vec4(tap.rgb, 1.0) * w;
    }
    color += lit.rgb / lit.a;
  }
#endif
  color *= exposure;
#ifdef USE_LOCAL
  // Local exposure, as a broadcast camera's knee and a colourist's windows
  // would give it. The bloom pyramid's alpha is the log luminance of the
  // neighbourhood, blurred from a quarter to the coarsest level. Where that
  // is darker than the preset's key (the roof's shade on the stands and the
  // sideline, the dark tiers at night) the picture is lifted, where brighter
  // (a sunlit upper deck) lowered, by at most 0.6 EV. A pixel far from its
  // neighbourhood (a white line on the grass, a player in shade against the
  // light, the roof's edge on the sky) is left as it is: lines stay bright
  // and edges get no halo.
  vec4 bloomTap = texture2D(tBloom, vUv);
  float own = log2(max(lumaOf(color), 1e-4));
  color *= exp2(clamp((localKey - bloomTap.a) * localStrength, -0.6, 0.6) * (1.0 - smoothstep(1.0, 2.5, abs(own - bloomTap.a))));
#endif
#ifdef USE_BLOOM
#ifndef USE_LOCAL
  vec4 bloomTap = texture2D(tBloom, vUv);
#endif
  color += bloomTap.rgb * bloomStrength;
#endif
#ifdef USE_STREAK
  color += texture2D(tStreak, vUv).rgb * streakTint;
#endif
  // The broadcast curve (see BROADCAST_GLSL), then the grade in display
  // light: saturation, with vibrance lifting the duller colours more than
  // the vivid ones, and split toning by luminance, cool shadows and warm
  // highlights. The tints have a luminance of 1: they turn the hue without
  // darkening.
  color = broadcastColour(broadcastCurve(color, whiteKnee, contrast), saturation, vibrance);
  color *= mix(shadowTint, highlightTint, smoothstep(0.0, 0.75, lumaOf(color)));
  color = toSrgb(clamp(color, 0.0, 1.0));

  vec2 q = (vUv - 0.5) * vec2(min(aspect, 1.9) / 1.6, 1.0);
  color *= 1.0 - vignette * smoothstep(0.35, 1.05, length(q) * 1.25);

  float n = hash(gl_FragCoord.xy + fract(time) * 311.7) + hash(gl_FragCoord.yx * 1.31 + fract(time * 1.7) * 173.3) - 1.0;
  color += n * grain * mix(1.0, 0.45, lumaOf(color));
  gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}`;

const NEUTRAL_GRADE = { white: 0, local: 0, key: 0.1, contrast: 1, saturation: 1, vibrance: 0, shadows: '#ffffff', highlights: '#ffffff', vignette: 0, grain: 0, bloom: 0, ao: 1, sharpen: 0, streak: 0, streakTint: '#bcd2ff', ghost: 0 };
// The longest motion blur, in pixels of a 900-pixel-high frame, and the
// exposure the blur is normalised to (a 180 degree shutter at 60 fps), so the
// streak is as long at 30 fps as at 60.
const MOTION = { maxPixels: 13, shutterTime: 1 / 120 };
// What streaks: only what the bloom prefilter left brighter than this, in
// units of paper white.
const STREAK_FLOOR = 1.6;
// The streak passes' tap spacing, in texels of each one's source.
const STREAK_SPACING = [2, 4, 3];
// What throws ghosts: the same at the eighth-resolution level, where a lamp
// is a few texels: the stadium's lamps reach about 1.7 there, sunlit grass
// and sky at most 0.45.
const GHOST_FLOOR = 0.5;
// Lateral colour at the corners of the title and replay lenses: about two
// pixels of a 1600-pixel-wide frame, nothing at its centre.
const FRINGE = 0.0035;
// A broadcast lens barely vignettes: the game, broadcast and all-22 cameras
// take this share of the preset's vignette, the title and replay lenses all of it.
const PLAY_VIGNETTE = 0.4;
const WHITE = new THREE.Color(1, 1, 1), BLACK = new THREE.Color(0, 0, 0), UP = new THREE.Vector3(0, 1, 0);
// The local exposure's key: each pyramid level's own share of it, the rest
// from the levels below. The half-resolution level takes none, so a line or
// a jersey does not count as its own neighbourhood.
const KEY_BASE = 0.4;
const _position = new THREE.Vector3(), _forward = new THREE.Vector3();

function material(fragmentShader, uniforms, defines = {}) {
  return new THREE.ShaderMaterial({
    vertexShader: VERTEX, fragmentShader, uniforms, defines,
    depthTest: false, depthWrite: false, toneMapped: false, fog: false,
  });
}

// `mipmaps`: the renderer makes them each time the target has been drawn to.
// The live picture on the stadium's boards: a crop of the scene, exposed and
// eased into zero to one, stored as its square root.
const FEED_FRAGMENT = /* glsl */`
uniform sampler2D tColor;
uniform vec4 crop;       // centre and half extents, uv
uniform float exposure;
varying vec2 vUv;
void main() {
  vec2 at = crop.xy + (vUv * 2.0 - 1.0) * crop.zw, d = crop.zw / vec2(${FEED.width}.0, ${FEED.height}.0);
  vec3 c = 0.25 * (textureLod(tColor, at + d * vec2(-0.5, -0.5), 0.0).rgb + textureLod(tColor, at + d * vec2(0.5, -0.5), 0.0).rgb
    + textureLod(tColor, at + d * vec2(-0.5, 0.5), 0.0).rgb + textureLod(tColor, at + d * vec2(0.5, 0.5), 0.0).rgb);
  c = max(c, 0.0) * exposure * 1.15;
  c = c * (1.0 + c * 0.35) / (1.0 + c * 0.75);
  gl_FragColor = vec4(sqrt(min(c, 1.0)), 1.0);
}`;

function colorTarget([type, format], filter = THREE.LinearFilter, mipmaps = false) {
  const target = new THREE.WebGLRenderTarget(1, 1, {
    type, format, colorSpace: THREE.LinearSRGBColorSpace,
    minFilter: mipmaps ? THREE.LinearMipmapLinearFilter : filter, magFilter: filter,
    depthBuffer: false, stencilBuffer: false, generateMipmaps: mipmaps,
  });
  target.texture.wrapS = target.texture.wrapT = THREE.ClampToEdgeWrapping;
  return target;
}

// What a quality profile asks of the pipeline (see graphics.js).
export function postSettings(profile) {
  const post = profile?.post;
  if (!post) return null;
  return {
    msaa: post.msaa ?? 4, ao: post.ao ?? 0, bloom: post.bloom ?? 0, dof: !!post.dof,
    // sharpen and streak are cheap and on wherever the pipeline is; motion is
    // the number of taps of the camera motion blur (0: off); air the steps
    // through the lit haze (0: off); fringe is the
    // lateral colour of the title and replay lenses.
    air: post.air ?? 0, sharpen: post.sharpen !== false, streak: !!post.streak, motion: post.motion ?? 0, fringe: !!post.fringe,
  };
}

// The most samples, up to `wanted`, that this GPU gives a multisampled
// target of `format` (half float unless asked). The context's own limit
// (MAX_SAMPLES) is for formats in general; a float format may take fewer,
// or none, and a target asked for more than that is incomplete: a black
// picture, not an error on screen.
export function msaaSamples(gl, wanted, format = gl?.RGBA16F) {
  const counts = typeof gl?.getInternalformatParameter === 'function' ? gl.getInternalformatParameter(gl.RENDERBUFFER, format, gl.SAMPLES) : null;
  if (!counts) return wanted;
  let most = 0;
  for (const count of counts) if (count <= wanted && count > most) most = count;
  return most;
}

export class PostPipeline {
  // True when the renderer can draw to the half-float targets the pipeline needs.
  static supported(renderer) {
    return renderer.capabilities.isWebGL2 !== false
      && (renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float'));
  }

  constructor(renderer) {
    this.renderer = renderer;
    this.settings = null;
    this.width = this.height = 1;
    this.time = 0;
    this.grade = NEUTRAL_GRADE;
    this.sceneTarget = null;
    this.aoTargets = null;
    this.bloomDown = [];
    this.bloomUp = [];
    this.dofTarget = null;
    this.dofFar = null;
    this.streakTargets = null;
    this.motionTarget = null;
    this.airTarget = this.airBlurTarget = null;
    this.air = null;
    // What the boards show: a crop of the picture (uv centre and half
    // extents) set by the scene each frame, or null for none.
    this.feedCrop = null;
    this.feedTarget = null;
    this.variant = -1;
    // The camera of the frame before, for the motion blur.
    this.viewProjection = new THREE.Matrix4();
    this.previousViewProjection = new THREE.Matrix4();
    this.previousPosition = new THREE.Vector3();
    this.previousForward = new THREE.Vector3();
    this.previousFov = 0;
    this.hasPrevious = false;

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.quad = new THREE.Mesh(geometry, null);
    this.quad.frustumCulled = false;
    this.quadScene = new THREE.Scene();
    this.quadScene.add(this.quad);
    this.quadScene.matrixWorldAutoUpdate = false;
    this.quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const depth = () => ({ tDepth: { value: null }, nearFar: { value: new THREE.Vector2(0.25, 2600) }, projScale: { value: new THREE.Vector2(1, 1) } });
    this.aoMaterial = material(AO_FRAGMENT, { ...depth(), texel: { value: new THREE.Vector2() }, radius: { value: 0.5 }, intensity: { value: 1 } }, { AO_SAMPLES: 8 });
    this.aoBlurMaterial = material(AO_BLUR_FRAGMENT, { tAo: { value: null }, axis: { value: new THREE.Vector2(1, 0) }, nearFar: this.aoMaterial.uniforms.nearFar });
    this.prefilterMaterial = material(BLOOM_PREFILTER_FRAGMENT, { tColor: { value: null }, texel: { value: new THREE.Vector2() }, threshold: { value: 1 }, exposure: { value: 1 } });
    this.downMaterial = material(DOWNSAMPLE_FRAGMENT, { tColor: { value: null }, texel: { value: new THREE.Vector2() }, firefly: { value: 0 } });
    this.upMaterial = material(UPSAMPLE_FRAGMENT, { tColor: { value: null }, tBase: { value: null }, texel: { value: new THREE.Vector2() }, spread: { value: 1 }, keyBase: { value: 0 } });
    this.streakMaterial = material(STREAK_FRAGMENT, { tColor: { value: null }, texel: { value: new THREE.Vector2() }, floorLevel: { value: 0 } });
    this.streakTint = new THREE.Color(0, 0, 0);
    this.ghostMaterial = material(GHOST_FRAGMENT, {
      tColor: { value: null }, tStreak: { value: null }, streakTint: { value: this.streakTint },
      ghost: { value: 0 }, floorLevel: { value: GHOST_FLOOR }, aspect: { value: 1 },
    });
    this.motionMaterial = material(MOTION_FRAGMENT, {
      tColor: { value: null }, tDepth: { value: null }, reproject: { value: new THREE.Matrix4() },
      shutter: { value: 0.5 }, maxBlur: { value: new THREE.Vector2() }, size: { value: new THREE.Vector2(1, 1) },
    }, { MOTION_SAMPLES: 8 });
    this.dofFarMaterial = material(DOF_FAR_FRAGMENT, { ...depth(), tColor: { value: null }, texel: { value: new THREE.Vector2() }, focus: { value: 20 }, range: { value: 60 } });
    const far = this.dofFarMaterial.uniforms;
    this.dofMaterial = material(DOF_FRAGMENT, {
      tDepth: far.tDepth, nearFar: far.nearFar, projScale: far.projScale, tColor: far.tColor, focus: far.focus, range: far.range,
      tFar: { value: null }, texel: { value: new THREE.Vector2() }, maxBlur: { value: 5 },
    }, { DOF_LOD_BIAS: '0.5' });
    this.airMaterial = material(AIR_FRAGMENT, {
      ...depth(), ...BOWL, cameraWorld: { value: new THREE.Matrix4() }, reach: { value: 150 }, time: { value: 0 }, airClearing: { value: new THREE.Vector4(-1e4, -1e4, 1e4, 1e4) },
      airSun: { value: new THREE.Color(0, 0, 0) }, airRight: { value: new THREE.Vector3(1, 0, 0) }, airUp: { value: new THREE.Vector3(0, 1, 0) },
      airLampAt: { value: [] }, airLampTo: { value: [] }, airLamp: { value: new THREE.Color(0, 0, 0) },
    }, { AIR_STEPS: 12, AIR_LAMPS: 0 });
    this.feedMaterial = material(FEED_FRAGMENT, { tColor: { value: null }, crop: { value: new THREE.Vector4(0.5, 0.5, 0.5, 0.5) }, exposure: { value: 1 } });
    this.airBlurMaterial = material(AIR_BLUR_FRAGMENT, { tAir: { value: null }, texel: { value: new THREE.Vector2() } });
    this.compositeMaterial = material(COMPOSITE_FRAGMENT, {
      tAir: { value: null }, tDepth: { value: null }, nearFar: { value: new THREE.Vector2(0.25, 2600) }, airTexel: { value: new THREE.Vector2() },
      tColor: { value: null }, tAo: { value: null }, tBloom: { value: null }, tStreak: { value: null }, tDof: { value: null },
      texel: { value: new THREE.Vector2() },
      exposure: { value: 1 }, aoStrength: { value: 1 }, aoOffset: { value: new THREE.Vector2() }, bloomStrength: { value: 0 },
      streakTint: { value: new THREE.Color(0, 0, 0) }, sharpen: { value: 0 }, fringe: { value: 0 },
      localKey: { value: 0 }, localStrength: { value: 0 }, whiteKnee: { value: 1 }, contrast: { value: 1 }, saturation: { value: 1 }, vibrance: { value: 0 },
      shadowTint: { value: new THREE.Color(1, 1, 1) }, highlightTint: { value: new THREE.Color(1, 1, 1) },
      vignette: { value: 0 }, grain: { value: 0 }, time: { value: 0 }, aspect: { value: 1 },
    });
  }

  get enabled() { return !!this.settings; }

  // `settings` from postSettings(), or null to turn the pipeline off (its
  // targets are released).
  configure(settings) {
    const before = JSON.stringify(this.settings), after = JSON.stringify(settings);
    if (before === after) return;
    this.settings = settings;
    this.disposeTargets();
    if (!settings) return;
    // The streak and the motion blur's output, whose alpha nothing reads,
    // are R11G11B10F, four bytes a pixel instead of RGBA16F's eight, where
    // the GPU can draw to it. The multisampled scene target stays half float
    // on every profile: packed, Balanced measured 5 % slower in software
    // rendering (four samples converted per pixel), and the format's six-
    // and five-bit mantissas leave the dark sky's gradients little room. (On
    // a GPU it would halve that target's traffic: worth measuring there.)
    // The depth is kept only for a pass that reads it; three then neither
    // resolves nor stores the multisampled depth.
    const gl = this.renderer.getContext?.(), wanted = Math.min(settings.msaa, this.renderer.capabilities.maxSamples || 0);
    const float16 = [THREE.HalfFloatType, THREE.RGBAFormat];
    const packed = gl && this.renderer.extensions?.has('EXT_color_buffer_float') ? [THREE.UnsignedInt101111Type, THREE.RGBFormat] : float16;
    const samples = msaaSamples(gl, wanted);
    const readsDepth = !!(settings.ao || settings.motion || settings.dof || settings.air);
    this.sceneTarget = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType, format: THREE.RGBAFormat, colorSpace: THREE.LinearSRGBColorSpace,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
      samples, depthBuffer: true, stencilBuffer: false,
      depthTexture: readsDepth ? new THREE.DepthTexture(1, 1, THREE.UnsignedIntType) : null,
    });
    this.sceneTarget.resolveDepthBuffer = readsDepth;
    const bytes = [THREE.UnsignedByteType, THREE.RGBAFormat];
    if (settings.ao) {
      this.aoTargets = [colorTarget(bytes), colorTarget(bytes)];
      if (this.aoMaterial.defines.AO_SAMPLES !== settings.ao) {
        this.aoMaterial.defines.AO_SAMPLES = settings.ao;
        this.aoMaterial.needsUpdate = true;
      }
    }
    // (The bloom levels' alpha carries the local exposure's key; the depth of
    // field's carries its weights.)
    for (let i = 0; i < settings.bloom; i++) {
      this.bloomDown.push(colorTarget(float16));
      if (i < settings.bloom - 1) this.bloomUp.push(colorTarget(float16));
    }
    if (settings.dof) {
      this.dofTarget = colorTarget(float16);
      this.dofFar = colorTarget(float16, THREE.LinearFilter, true);
    }
    if (settings.streak && settings.bloom) this.streakTargets = [colorTarget(packed), colorTarget(packed), colorTarget(packed)];
    if (settings.motion) {
      this.motionTarget = colorTarget(packed);
      if (this.motionMaterial.defines.MOTION_SAMPLES !== settings.motion) {
        this.motionMaterial.defines.MOTION_SAMPLES = settings.motion;
        this.motionMaterial.needsUpdate = true;
      }
    }
    if (settings.air) {
      this.airTarget = colorTarget(float16);
      this.airBlurTarget = colorTarget(float16);
      if (this.airMaterial.defines.AIR_STEPS !== settings.air) {
        this.airMaterial.defines.AIR_STEPS = settings.air;
        this.airMaterial.needsUpdate = true;
      }
    }
    this.hasPrevious = false;
    this.variant = -1;
    this.applySize();
  }

  // Size of the drawing buffer in physical pixels.
  setSize(width, height) {
    width = Math.max(1, Math.floor(width));
    height = Math.max(1, Math.floor(height));
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.applySize();
  }

  applySize() {
    if (!this.settings) return;
    const w = this.width, h = this.height, half = v => Math.max(1, Math.ceil(v / 2));
    this.sceneTarget.setSize(w, h);
    if (this.aoTargets) for (const target of this.aoTargets) target.setSize(half(w), half(h));
    let bw = w, bh = h;
    for (let i = 0; i < this.bloomDown.length; i++) {
      bw = half(bw); bh = half(bh);
      this.bloomDown[i].setSize(bw, bh);
      if (this.bloomUp[i]) this.bloomUp[i].setSize(bw, bh);
    }
    if (this.dofTarget) {
      this.dofTarget.setSize(half(w), half(h));
      this.dofFar.setSize(half(w), half(h));
    }
    if (this.motionTarget) this.motionTarget.setSize(w, h);
    for (const t of [this.airTarget, this.airBlurTarget]) t?.setSize(half(half(w)), half(half(h)));
    if (this.streakTargets) {
      const qw = half(half(w)), qh = half(half(h));
      this.streakTargets[0].setSize(qw, qh);
      this.streakTargets[1].setSize(half(qw), half(qh));
      this.streakTargets[2].setSize(half(qw), half(qh));
    }
  }

  // The composite's compile-time switches. Each combination is compiled once
  // and kept by the renderer, so going in and out of a replay costs nothing
  // after the first time.
  // (Called every frame: the switches are compared as bits, and an object
  // is made only when they change.)
  setVariant(dof, streak, fringe, local, air) {
    const s = this.settings;
    const key = (s.ao ? 1 : 0) | (s.bloom ? 2 : 0) | (local ? 4 : 0) | (s.sharpen ? 8 : 0)
      | (streak ? 16 : 0) | (dof ? 32 : 0) | (fringe ? 64 : 0) | (air ? 128 : 0);
    if (key === this.variant) return;
    this.variant = key;
    const defines = {};
    if (key & 1) defines.USE_AO = '';
    if (key & 2) defines.USE_BLOOM = '';
    if (key & 4) defines.USE_LOCAL = '';
    if (key & 8) defines.USE_SHARPEN = '';
    if (key & 16) defines.USE_STREAK = '';
    if (key & 32) defines.USE_DOF = '';
    if (key & 64) defines.USE_FRINGE = '';
    if (key & 128) defines.USE_AIR = '';
    this.compositeMaterial.defines = defines;
    this.compositeMaterial.needsUpdate = true;
  }

  // Per-lighting look: { white, local, key, contrast, saturation, vibrance,
  // shadows, highlights, vignette, grain, bloom, ao, sharpen, streak,
  // streakTint, ghost }. `local` is the strength of the local exposure and
  // `key` the exposed luminance it pulls the neighbourhoods toward; `ghost`
  // the strength of the lens ghosts and halo, drawn only with the streak.
  setGrade(grade) {
    this.grade = { ...NEUTRAL_GRADE, ...grade };
    const u = this.compositeMaterial.uniforms, g = this.grade;
    u.localKey.value = Math.log2(g.key);
    u.localStrength.value = g.local;
    u.whiteKnee.value = whiteKnee(g.white);
    u.contrast.value = g.contrast;
    u.saturation.value = g.saturation;
    u.vibrance.value = g.vibrance;
    u.sharpen.value = g.sharpen;
    this.streakTint.set(g.streakTint).multiplyScalar(g.streak);
    this.ghostMaterial.uniforms.ghost.value = g.ghost;
    // Tints of luminance 1: they shift the hue, they do not darken.
    for (const [tint, hex] of [[u.shadowTint.value, g.shadows], [u.highlightTint.value, g.highlights]]) {
      tint.set(hex);
      tint.multiplyScalar(1 / Math.max(0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b, 0.05));
    }
    u.grain.value = g.grain;
    u.bloomStrength.value = g.bloom;
    // Only what is near a preset's white glows: a white shoe under the lights is lit, not a lamp.
    this.prefilterMaterial.uniforms.threshold.value = Math.max(1, 0.62 * g.white);
    u.aoStrength.value = g.ao;
  }

  // The light that stands in the air: { sun, direction, lamps: [{ position,
  // direction, angle }], lamp }, where sun and lamp are the colours times how
  // strongly the haze scatters them (null: none, and no pass is drawn).
  setAir(air) {
    this.air = air && (air.sun || air.lamps?.length) ? air : null;
    if (!this.air) return;
    const u = this.airMaterial.uniforms, lamps = air.lamps || [];
    u.airSun.value.copy(air.sun || BLACK);
    if (air.direction) {
      u.airRight.value.crossVectors(UP, air.direction).normalize();
      u.airUp.value.crossVectors(air.direction, u.airRight.value);
    }
    u.airClearing.value.set(...(air.clearing ?? [-1e4, -1e4, 1e4, 1e4]));
    u.airLamp.value.copy(air.lamp || BLACK);
    u.airLampAt.value = lamps.map(l => new THREE.Vector4(l.position.x, l.position.y, l.position.z, Math.cos(l.angle)));
    u.airLampTo.value = lamps.map(l => l.direction.clone());
    if (this.airMaterial.defines.AIR_LAMPS !== lamps.length) {
      this.airMaterial.defines.AIR_LAMPS = lamps.length;
      this.airMaterial.needsUpdate = true;
    }
  }

  pass(material, target) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.quadScene, this.quadCamera);
  }

  // Renders one frame. `dof`: { focus, range (yards), blur (pixels of a
  // 900-pixel-high frame) }, or null. `cinematic`: the title and replay
  // lenses, which fringe a little toward the corners.
  render(scene, camera, dt = 0, { dof = null, cinematic = false } = {}) {
    const renderer = this.renderer, settings = this.settings;
    const exposure = renderer.toneMappingExposure;
    this.time += dt;

    renderer.setRenderTarget(this.sceneTarget);
    renderer.render(scene, camera);

    let color = this.sceneTarget.texture;
    const depthTexture = this.sceneTarget.depthTexture;
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    const composite = this.compositeMaterial.uniforms;
    const w = this.width, h = this.height;

    if (this.aoTargets) {
      const u = this.aoMaterial.uniforms;
      u.tDepth.value = depthTexture;
      u.nearFar.value.set(camera.near, camera.far);
      u.projScale.value.set(tanHalf * camera.aspect, tanHalf);
      u.texel.value.set(1 / w, 1 / h);
      this.pass(this.aoMaterial, this.aoTargets[0]);
      const blur = this.aoBlurMaterial.uniforms, aw = this.aoTargets[0].width, ah = this.aoTargets[0].height;
      blur.tAo.value = this.aoTargets[0].texture;
      blur.axis.value.set(1, 0);
      this.pass(this.aoBlurMaterial, this.aoTargets[1]);
      blur.tAo.value = this.aoTargets[1].texture;
      blur.axis.value.set(0, 1);
      this.pass(this.aoBlurMaterial, this.aoTargets[0]);
      composite.tAo.value = this.aoTargets[0].texture;
      composite.aoOffset.value.set(0.5 / aw, 0.5 / ah);
    }

    const useAir = !!(this.airTarget && this.air);
    if (useAir) {
      const u = this.airMaterial.uniforms;
      u.tDepth.value = composite.tDepth.value = depthTexture;
      u.nearFar.value.set(camera.near, camera.far);
      composite.nearFar.value.copy(u.nearFar.value);
      u.projScale.value.set(tanHalf * camera.aspect, tanHalf);
      u.cameraWorld.value.copy(camera.matrixWorld);
      u.time.value = this.time % 3600;
      this.pass(this.airMaterial, this.airTarget);
      composite.airTexel.value.set(1 / this.airTarget.width, 1 / this.airTarget.height);
      this.airBlurMaterial.uniforms.tAir.value = this.airTarget.texture;
      this.airBlurMaterial.uniforms.texel.value.copy(composite.airTexel.value);
      this.pass(this.airBlurMaterial, this.airBlurTarget);
      composite.tAir.value = this.airBlurTarget.texture;
    }

    if (this.motionTarget && this.motionBlur(camera, dt)) {
      const u = this.motionMaterial.uniforms;
      u.tColor.value = color;
      u.tDepth.value = depthTexture;
      const pixels = MOTION.maxPixels * h / 900;
      u.maxBlur.value.set(pixels / w, pixels / h);
      u.size.value.set(w, h);
      this.pass(this.motionMaterial, this.motionTarget);
      color = this.motionTarget.texture;
    }

    const useDof = !!(dof && this.dofTarget);
    if (useDof) {
      // (The two passes share the depth, colour and focus uniforms.)
      const far = this.dofFarMaterial.uniforms, u = this.dofMaterial.uniforms;
      far.tDepth.value = depthTexture;
      far.tColor.value = color;
      far.nearFar.value.set(camera.near, camera.far);
      far.projScale.value.set(tanHalf * camera.aspect, tanHalf);
      far.texel.value.set(1 / w, 1 / h);
      far.focus.value = dof.focus;
      far.range.value = dof.range;
      this.pass(this.dofFarMaterial, this.dofFar);
      u.tFar.value = this.dofFar.texture;
      u.texel.value.set(1 / this.dofTarget.width, 1 / this.dofTarget.height);
      u.maxBlur.value = dof.blur * this.dofTarget.height / 900;
      this.pass(this.dofMaterial, this.dofTarget);
      composite.tDof.value = this.dofTarget.texture;
    }

    // The pyramid also carries the local exposure's key: it runs for either.
    let useStreak = false, useLocal = false;
    if (this.bloomDown.length && (this.grade.bloom > 0 || this.grade.local > 0)) {
      useLocal = this.grade.local > 0;
      const down = this.bloomDown, up = this.bloomUp;
      const pre = this.prefilterMaterial.uniforms;
      pre.tColor.value = color;
      pre.texel.value.set(0.5 / w, 0.5 / h);
      pre.exposure.value = exposure;
      this.pass(this.prefilterMaterial, down[0]);
      for (let i = 1; i < down.length; i++) {
        const u = this.downMaterial.uniforms;
        u.tColor.value = down[i - 1].texture;
        u.texel.value.set(1 / down[i - 1].width, 1 / down[i - 1].height);
        u.firefly.value = i === 1 ? 1 : 0;
        this.pass(this.downMaterial, down[i]);
      }
      let smaller = down[down.length - 1];
      for (let i = down.length - 2; i >= 0; i--) {
        const u = this.upMaterial.uniforms;
        u.tColor.value = smaller.texture;
        u.tBase.value = down[i].texture;
        u.texel.value.set(1 / smaller.width, 1 / smaller.height);
        u.keyBase.value = i > 0 ? KEY_BASE : 0;
        this.pass(this.upMaterial, up[i]);
        smaller = up[i];
      }
      composite.tBloom.value = smaller.texture;

      if (this.streakTargets && this.grade.streak > 0) {
        // Tap spacing in texels of each pass's source: 2 (half resolution to
        // quarter), 4 (quarter to eighth) and 3 (eighth).
        const u = this.streakMaterial.uniforms, targets = this.streakTargets;
        let source = down[0];
        for (let i = 0; i < 3; i++) {
          u.tColor.value = source.texture;
          u.texel.value.set(STREAK_SPACING[i] / source.width, 0);
          u.floorLevel.value = i === 0 ? STREAK_FLOOR : 0;
          this.pass(this.streakMaterial, targets[i]);
          source = targets[i];
        }
        // The ghosts and the streak (tinted) go to the eighth-resolution
        // target the streak has finished with; the composite then adds it as it is.
        const ghosts = this.grade.ghost > 0 && down.length > 2;
        if (ghosts) {
          const g = this.ghostMaterial.uniforms;
          g.tColor.value = down[Math.min(2, down.length - 1)].texture;
          g.tStreak.value = source.texture;
          g.aspect.value = w / h;
          this.pass(this.ghostMaterial, targets[1]);
          source = targets[1];
        }
        composite.streakTint.value.copy(ghosts ? WHITE : this.streakTint);
        composite.tStreak.value = source.texture;
        useStreak = true;
      }
    }

    this.setVariant(useDof, useStreak, cinematic && settings.fringe, useLocal, useAir);
    composite.tColor.value = color;
    composite.texel.value.set(1 / w, 1 / h);
    composite.fringe.value = FRINGE;
    composite.exposure.value = exposure;
    composite.vignette.value = this.grade.vignette * (cinematic ? 1 : PLAY_VIGNETTE);
    composite.time.value = this.time % 64;
    composite.aspect.value = w / h;
    this.pass(this.compositeMaterial, null);
    if (this.feedCrop) {
      const u = this.feedMaterial.uniforms;
      u.tColor.value = this.sceneTarget.texture;
      u.crop.value.copy(this.feedCrop);
      u.exposure.value = exposure;
      this.pass(this.feedMaterial, this.feed);
      renderer.setRenderTarget(null);
    }
  }

  // The boards' target (made the first time it is asked for).
  get feed() {
    if (!this.feedTarget) {
      this.feedTarget = colorTarget([THREE.UnsignedByteType, THREE.RGBAFormat], THREE.LinearFilter, true);
      this.feedTarget.setSize(FEED.width, FEED.height);
    }
    return this.feedTarget;
  }

  // Sets the motion blur up for this frame from the camera of the last one.
  // False when there is nothing to blur: the first frame, a still camera, a
  // cut (the camera jumped: there is no path between the two frames) or a
  // hitch.
  motionBlur(camera, dt) {
    const now = this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const before = this.previousViewProjection;
    const position = _position.setFromMatrixPosition(camera.matrixWorld);
    const forward = _forward.setFromMatrixColumn(camera.matrixWorld, 2);
    let blur = this.hasPrevious && dt > 1e-4 && dt < 0.12;
    if (blur) {
      const jump = position.distanceTo(this.previousPosition), turn = forward.dot(this.previousForward);
      if (jump > Math.max(1.5, 45 * dt) || turn < 0.94 || Math.abs(camera.fov - this.previousFov) > 5) blur = false;
    }
    if (blur) {
      let moved = 0;
      for (let i = 0; i < 16; i++) moved = Math.max(moved, Math.abs(now.elements[i] - before.elements[i]));
      if (moved < 1e-6) blur = false;
    }
    if (blur) {
      const u = this.motionMaterial.uniforms;
      u.reproject.value.copy(now).invert().premultiply(before);
      u.shutter.value = Math.min(1, MOTION.shutterTime / dt);
    }
    before.copy(now);
    this.previousPosition.copy(position);
    this.previousForward.copy(forward);
    this.previousFov = camera.fov;
    this.hasPrevious = true;
    return blur;
  }

  disposeTargets() {
    const all = [this.sceneTarget, ...(this.aoTargets || []), ...this.bloomDown, ...this.bloomUp, this.dofTarget, this.dofFar, this.motionTarget, this.airTarget, this.airBlurTarget, ...(this.streakTargets || [])];
    for (const target of all) {
      if (!target) continue;
      target.depthTexture?.dispose();
      target.dispose();
    }
    this.sceneTarget = this.airTarget = this.airBlurTarget = this.dofTarget = this.dofFar = this.aoTargets = this.motionTarget = this.streakTargets = null;
    this.bloomDown = [];
    this.bloomUp = [];
  }

  dispose() {
    this.disposeTargets();
    this.feedTarget?.dispose();
    this.feedTarget = null;
    this.quad.geometry.dispose();
    for (const m of [this.aoMaterial, this.aoBlurMaterial, this.prefilterMaterial, this.downMaterial, this.upMaterial, this.streakMaterial, this.ghostMaterial, this.motionMaterial, this.airMaterial, this.airBlurMaterial, this.feedMaterial, this.dofFarMaterial, this.dofMaterial, this.compositeMaterial]) m.dispose();
  }
}
