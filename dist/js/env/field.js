import * as THREE from '../../vendor/three.module.js';
import { FIELD, StaticBatch, canvasTexture, makeFbm, noiseChannels, sceneZ } from './common.js';
import { applyBowlShade, bowlShaded } from './bowl.js';
import { CLUB, drawMark, fitText, lettering, letteredTexture } from './club.js';

// The playing surfaces: one large natural-grass ground whose shader paints the
// NFL markings of both practice fields analytically (crisp at any distance),
// plus goal posts and pylons. No logos and no end-zone lettering.

// ---------------------------------------------------------------------------
// Field numbers

// Block numerals drawn on a 4 ft x 6 ft grid (units are feet, y down).
const STROKE = 1.0;
const DIGITS = {
  0(c) { roundedRect(c, 0.5, 0.5, 3, 5, 1.35); c.stroke(); },
  1(c) {
    c.beginPath();
    c.moveTo(1.55, 0); c.lineTo(2.85, 0); c.lineTo(2.85, 6); c.lineTo(1.85, 6); c.lineTo(1.85, 1.55);
    c.lineTo(0.7, 2.05); c.lineTo(0.7, 1.0); c.closePath(); c.fill();
  },
  2(c) {
    c.beginPath();
    c.arc(2, 1.95, 1.45, Math.PI * 1.04, Math.PI * 2.16);
    c.lineTo(0.55, 5.5); c.lineTo(4, 5.5); c.stroke();
  },
  3(c) {
    c.beginPath();
    c.arc(1.95, 1.72, 1.22, Math.PI * 1.08, Math.PI * 2.5);
    c.stroke();
    c.beginPath();
    c.arc(1.95, 4.2, 1.3, Math.PI * 1.5, Math.PI * 2.92);
    c.stroke();
  },
  4(c) {
    c.beginPath(); c.moveTo(3.0, 0); c.lineTo(3.0, 6); c.stroke();
    c.beginPath(); c.moveTo(3.05, 0.3); c.lineTo(0.5, 4.15); c.lineTo(4, 4.15); c.stroke();
  },
  5(c) {
    c.beginPath();
    c.moveTo(3.85, 0.5); c.lineTo(0.95, 0.5); c.lineTo(0.8, 2.85);
    c.arc(1.95, 3.95, 1.55, Math.PI * 1.3, Math.PI * 2.82);
    c.stroke();
  },
};
function roundedRect(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y); c.lineTo(x + w - r, y); c.arcTo(x + w, y, x + w, y + r, r);
  c.lineTo(x + w, y + h - r); c.arcTo(x + w, y + h, x + w - r, y + h, r);
  c.lineTo(x + r, y + h); c.arcTo(x, y + h, x, y + h - r, r);
  c.lineTo(x, y + r); c.arcTo(x, y, x + r, y, r); c.closePath();
}

// Atlas of the five yard numbers (10..50). Each block is two 4 ft digits with
// a gap for the yard line through the middle: 9.5 ft x 6 ft.
export const NUMBER_BLOCK = { widthFt: 9.5, heightFt: 6, gapFt: 1.5 };
const ATLAS = { cellW: 300, cellH: 200, scale: 28, cells: 5 };
const REACH = 16;   // texels either side of an outline that its distance is kept for

// Squared distance to the nearest set texel, along one line of the grid
// (Felzenszwalb and Huttenlocher's lower envelope of parabolas).
function envelope(grid, start, stride, n, f, v, z) {
  for (let q = 0; q < n; q++) f[q] = grid[start + q * stride];
  let k = 0;
  v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s;
    do {
      const r = v[k];
      s = (f[q] - f[r] + q * q - r * r) / (2 * (q - r));
    } while (s <= z[k] && --k >= 0);
    k++;
    v[k] = q; z[k] = s; z[k + 1] = Infinity;
  }
  for (let q = 0, i = 0; q < n; q++) {
    while (z[i + 1] < q) i++;
    grid[start + q * stride] = f[v[i]] + (q - v[i]) ** 2;
  }
}

// From coverage (0..1 per texel) to the signed distance to its outline, in
// texels, positive inside.
export function outlineDistance(cover, w, h) {
  const FAR = 1e9, inside = new Float64Array(w * h), outside = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const a = cover[i];
    outside[i] = a >= 1 ? 0 : a <= 0 ? FAR : Math.max(0, 0.5 - a) ** 2;
    inside[i] = a >= 1 ? FAR : a <= 0 ? 0 : Math.max(0, a - 0.5) ** 2;
  }
  const n = Math.max(w, h), f = new Float64Array(n), v = new Uint16Array(n), z = new Float64Array(n + 1);
  for (const grid of [inside, outside]) {
    for (let x = 0; x < w; x++) envelope(grid, x, w, h, f, v, z);
    for (let y = 0; y < h; y++) envelope(grid, y * w, 1, w, f, v, z);
  }
  return Float32Array.from(inside, (d, i) => Math.sqrt(d) - Math.sqrt(outside[i]));
}
// Red holds the distance to the outline, for edges as clean as the lines'
// however near or slanted they are seen; green how much of the texel is
// painted, whose mips serve the numbers far away.
function numberAtlas() {
  const drawn = canvasTexture(ATLAS.cellW * ATLAS.cells, ATLAS.cellH, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    c.fillStyle = c.strokeStyle = '#ffffff';
    c.lineWidth = STROKE;
    c.lineJoin = 'miter';
    c.lineCap = 'butt';
    const padX = (ATLAS.cellW - NUMBER_BLOCK.widthFt * ATLAS.scale) / 2;
    const padY = (ATLAS.cellH - NUMBER_BLOCK.heightFt * ATLAS.scale) / 2;
    for (let i = 0; i < ATLAS.cells; i++) {
      const tens = String(i + 1), offsets = [0, 4 + NUMBER_BLOCK.gapFt];
      [tens, '0'].forEach((digit, k) => {
        c.save();
        c.translate(i * ATLAS.cellW + padX + offsets[k] * ATLAS.scale, padY);
        c.scale(ATLAS.scale, ATLAS.scale);
        DIGITS[digit](c);
        c.restore();
      });
    }
  }, { srgb: false });
  const w = ATLAS.cellW * ATLAS.cells, h = ATLAS.cellH, data = new Uint8Array(w * h * 2), cover = new Float32Array(w * h);
  const pixels = drawn.image.getContext('2d').getImageData(0, 0, w, h)?.data;
  drawn.dispose();
  // (Rows are stored bottom first, as the shader counts them.)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) cover[(h - 1 - y) * w + x] = (pixels?.[(y * w + x) * 4 + 3] ?? 0) / 255;
  const distance = outlineDistance(cover, w, h);
  for (let i = 0; i < w * h; i++) {
    data[i * 2] = Math.round(255 * Math.min(1, Math.max(0, 0.5 + distance[i] / (2 * REACH))));
    data[i * 2 + 1] = Math.round(255 * cover[i]);
  }
  const texture = new THREE.DataTexture(data, w, h, THREE.RGFormat);
  texture.unpackAlignment = 1;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

// ---------------------------------------------------------------------------
// Wear map: browner, thinner grass between the hashes, at the practice spots
// near the 25-40, in the goal mouths and along the team sideline. Domain is
// field-local x in [-32, 32], simulation z in [-6, 126].
export const WEAR_DOMAIN = { x0: -32, x1: 32, z0: -6, z1: 126 };
function wearTexture() {
  const w = 256, h = 528, data = new Uint8Array(w * h * 4);
  const patch = makeFbm(771, 6, 5), grain = makeFbm(1203, 32, 3), edge = makeFbm(415, 10, 3);
  const gauss = (v, c, s) => Math.exp(-(((v - c) / s) ** 2));
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const u = i / w, v = j / h;
      const x = WEAR_DOMAIN.x0 + (i + 0.5) / w * (WEAR_DOMAIN.x1 - WEAR_DOMAIN.x0);
      const z = WEAR_DOMAIN.z0 + (j + 0.5) / h * (WEAR_DOMAIN.z1 - WEAR_DOMAIN.z0);
      // Irregular zone edges: displace the distance from the middle with noise.
      const wobble = (edge(u * 10, v * 10 * 2.06) - 0.5) * 7;
      const between = 1 - smooth(1.5, 8.5, Math.abs(x) + wobble);
      const practice = 0.35 + 0.65 * gauss(z + wobble * 0.8, 36, 10) + 0.3 * gauss(z, 61, 8);
      const goalMouth = (gauss(z, 9, 4.5) + gauss(z, 111, 4.5)) * (1 - smooth(2, 8, Math.abs(x) + wobble * 0.5));
      const sideline = gauss(x + wobble * 0.15, -25.3, 1.6) * smooth(22, 34, z) * (1 - smooth(84, 98, z));
      const n = patch(u * 6, v * 6 * 2.06);
      const fine = grain(u * 32, v * 32 * 2.06);
      const zone = between * practice * 0.7 + goalMouth * 0.5 + sideline * 0.35;
      // Patchy: worn clumps with healthy grass between them.
      const patchy = smooth(0.38, 0.78, n * 0.7 + fine * 0.45);
      const wear = Math.min(1, zone * (0.25 + 0.75 * patchy));
      const o = (j * w + i) * 4;
      data[o] = Math.round(wear * 255);
      data[o + 1] = Math.round(n * 255);
      data[o + 2] = Math.round(fine * 255);
      data[o + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}
function smooth(a, b, v) {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------------------
// Turf shader (injected into MeshStandardMaterial so lighting, shadows, fog and
// IBL stay standard). Coordinates inside are simulation yards: p.x across,
// p.y = simulation z (downfield).

const TURF_PARS = /* glsl */`
uniform sampler2D turfGrass;
uniform sampler2D turfDirt;
uniform sampler2D turfWear;
uniform sampler2D turfNoise;
uniform sampler2D turfSpray;
uniform sampler2D turfMarks;
uniform sampler2D turfNumbers;
uniform sampler2D turfNormal;
uniform vec3 turfMean;
uniform vec3 turfColor;
uniform vec3 turfRough;
uniform vec3 turfDirtTint;
uniform vec3 turfPaint;
uniform float turfStripe;
uniform float turfNormalScale;
uniform float turfSecondX;
uniform float turfSheen;
uniform float turfTilt;
uniform float turfBlades;    // 1 where blades stand on it (env/grass.js)
uniform vec3 turfRaked;      // toward a low sun, by how much the blades stand up to it
uniform vec3 turfSpecTint;
uniform vec2 turfLight;      // how much of the sun's light and of the sky's the canopy returns
#ifdef TURF_STADIUM
uniform sampler2D turfArt;
#endif
varying vec3 vTurfWorld;

// Box-filtered coverage of the band |d| < w for a pixel footprint fw.
float band(float d, float w, float fw) {
  fw = max(fw, 1e-4);
  return (clamp(d + 0.5 * fw, -w, w) - clamp(d - 0.5 * fw, -w, w)) / fw;
}
float span(float v, float lo, float hi, float fw) {
  return band(v - 0.5 * (lo + hi), 0.5 * (hi - lo), fw);
}
float rect(vec2 p, vec2 lo, vec2 hi, vec2 fw) {
  return span(p.x, lo.x, hi.x, fw.x) * span(p.y, lo.y, hi.y, fw.y);
}
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

// All paint of one field. p: field-local (x, simulation z); fw: footprint.
float fieldPaint(vec2 p, vec2 fw) {
  const float HW = 26.666667;
  float paint = rect(p, vec2(-HW - 2.0, -2.0), vec2(HW + 2.0, 122.0), fw)
              - rect(p, vec2(-HW, 0.0), vec2(HW, 120.0), fw);
  float across = span(p.x, -HW, HW, fw.x);

  // Yard lines every 5 yd (4 in), goal lines 8 in.
  float zl = p.y - 10.0;
  float k = clamp(floor(zl / 5.0 + 0.5), 0.0, 20.0);
  float lineHalf = (k < 0.5 || k > 19.5) ? 0.1111 : 0.0556;
  paint = max(paint, band(zl - 5.0 * k, lineHalf, fw.y) * across);

  // One-yard hash marks (inbound lines) and sideline ticks, 2 ft long.
  float kh = floor(zl + 0.5);
  float tick = step(0.5, kh) * step(kh, 99.5) * step(0.5, mod(kh, 5.0));
  float hz = band(zl - kh, 0.0556, fw.y) * tick;
  float ax = abs(p.x);
  float hashes = span(ax, 3.0833, 3.75, fw.x) + span(ax, HW - 0.7778, HW - 0.1111, fw.x);
  paint = max(paint, hz * hashes);

  // Two-yard try marks, 1 yd long.
  float tryLine = band(p.y - 12.0, 0.0556, fw.y) + band(p.y - 108.0, 0.0556, fw.y);
  paint = max(paint, tryLine * span(p.x, -0.5, 0.5, fw.x));

  // Numbers every 10 yd, bottoms 12 yd from the sideline, reading from that sideline.
  float kn = clamp(floor(zl / 10.0 + 0.5), 1.0, 9.0);
  float zc = 10.0 + 10.0 * kn;
  float side = p.x < 0.0 ? -1.0 : 1.0;
  float xc = side * (HW - 13.0);
  float u = side * (p.y - zc);            // along the reading direction
  float v = -side * (p.x - xc);           // up = toward the middle of the field
  const float BW = 1.583333;              // half block width (9.5 ft)
  vec2 cell = vec2((u + BW) / (2.0 * BW), (v + 1.0) * 0.5);
  // (The digits fill the block: a margin round it holds the soft outer half of
  // their edges.)
  vec2 beyond = abs(cell - 0.5) - vec2(0.55, 0.58);
  float inside = step(beyond.x, 0.0) * step(beyond.y, 0.0);
  float value = 5.0 - abs(5.0 - kn);      // 1..5 -> 10..50
  vec2 atlas = vec2((value - 1.0 + (17.0 + cell.x * 266.0) / 300.0) / 5.0, (16.0 + cell.y * 168.0) / 200.0);
  // The numbers cover a few per cent of the field, so the atlas is read only
  // inside a block. The derivatives are taken first, where every pixel of a
  // quad still runs the same code.
  vec2 atlasDx = dFdx(atlas), atlasDy = dFdy(atlas);
#ifndef TURF_ANISO
  // Without anisotropic filtering: the mip level follows the footprint's
  // short axis (at most 4x sharper than its long one), which keeps distant
  // numbers legible for a little aliasing along the long axis.
  float major = max(length(atlasDx), length(atlasDy)), minor = min(length(atlasDx), length(atlasDy));
  float sharpen = max(major * 0.25, minor) / max(major, 1e-6);
  atlasDx *= sharpen;
  atlasDy *= sharpen;
#endif
  if (inside > 0.0) {
    // The outline's distance (yards) and which way it runs give the same box
    // filter as the lines have. Where a pixel is as wide as a stroke that no
    // longer holds, and the painted share of the footprint takes over.
    const vec2 texel = vec2(1.0 / ${ATLAS.cellW * ATLAS.cells}.0, 1.0 / ${ATLAS.cellH}.0);
    float ink = textureLod(turfNumbers, atlas, 0.0).r - 0.5;
    vec2 slope = vec2(textureLod(turfNumbers, atlas + vec2(1.5 * texel.x, 0.0), 0.0).r, textureLod(turfNumbers, atlas + vec2(0.0, 1.5 * texel.y), 0.0).r) - 0.5 - ink;
    slope = abs(slope) / max(length(slope), 1e-4);
    float footing = max(dot(slope, fw.yx), 0.006);
    float cover = clamp(ink * ${(2 * REACH / (3 * ATLAS.scale)).toFixed(5)} / footing + 0.5, 0.0, 1.0);
    paint = max(paint, mix(cover, textureGrad(turfNumbers, atlas, atlasDx, atlasDy).g, smoothstep(0.1, 0.24, footing)));
  }

  // Directional arrows beside every number except the 50, toward the nearer goal.
  float goalward = kn < 5.0 ? -1.0 : 1.0;
  float du = (p.y - zc) * goalward;        // > 0 on the goal side of the block
  float t = clamp((du - (BW + 0.2)) / 0.97, 0.0, 1.0);
  float arrowHalf = 0.25 * (1.0 - t);
  float arrow = span(du, BW + 0.2, BW + 1.17, fw.y) * band(v - 0.72, arrowHalf, fw.x)
              * step(0.5, abs(kn - 5.0));
  paint = max(paint, arrow);
  return clamp(paint, 0.0, 1.0);
}
`;

const TURF_FRAGMENT = /* glsl */`
vec2 wp = vec2(vTurfWorld.x, -vTurfWorld.z);
vec2 wfw = fwidth(wp);
float turfFoot = max(wfw.x, wfw.y);   // yards per pixel

// Which field (if any) this fragment belongs to, in field-local coordinates.
#ifdef TURF_STADIUM
// The stadium has the one field, and its whole floor is kept like it.
bool second = false;
vec2 fp = wp;
float onField = 1.0;
#else
bool second = wp.x > 31.666667;
vec2 fp = second ? vec2(wp.x - turfSecondX, wp.y) : wp;
float onField = span(fp.x, -29.2, 29.2, 1.6) * span(fp.y, -2.6, 122.6, 1.6);
#endif

// Grass albedo: two scales of the lawn photograph, re-tinted toward real turf.
vec3 g1 = texture2D(turfGrass, wp / 3.1).rgb;
#ifdef TURF_HQ
vec3 g2 = texture2D(turfGrass, mat2(0.8, -0.6, 0.6, 0.8) * wp / 9.3 + 0.37).rgb;
vec3 grassTex = mix(g1, g2, 0.4);
#else
vec3 grassTex = g1;
#endif
// Mostly luminance detail with a little of the photo's hue, softened.
vec3 variation = clamp(grassTex / turfMean, vec3(0.25), vec3(2.5));
float detail = luma(grassTex) / luma(turfMean);
variation = mix(vec3(1.0), mix(vec3(detail), variation, 0.25), 0.7);
// Three noises from one fetch of a tile 37 yd across, turned off the field's
// axes: broad patches (r), mottling about a yard and a half across (g) and
// clumps half a yard across (b). No lawn is one colour, and the clumps are
// what still reads from the high cameras once the blade detail has averaged
// away.
vec4 turfVary = texture2D(turfNoise, mat2(0.6, -0.8, 0.8, 0.6) * wp / 37.0 + 0.21);
float broad = turfVary.r, mottled = turfVary.g, clumps = turfVary.b;
// The record of play on the main field (env/marks.js): grass torn and
// flattened (r) and soil showing (g) where players planted, cut and went down.
#ifdef TURF_HQ
// The map is coarse (an eighth of a yard) and its marks small: it is read a
// mip sharper than the footprint asks, or a scuff seen at a low angle would
// blur away.
vec2 played = texture(turfMarks, vec2((fp.x + 32.0) / 64.0, (fp.y + 6.0) / 132.0), -1.0).rg
  * (second ? 0.0 : 1.0) * step(abs(fp.x), 31.9) * step(-5.9, fp.y) * step(fp.y, 125.9);
#else
const vec2 played = vec2(0.0);
#endif

// Mow stripes: 5 yd bands between the goal lines, cross-cut in the end zones.
// The mower lays the blades over, away from itself, so neighbouring bands lean
// in opposite directions: across the field between the goal lines, along it
// in the end zones.
// The bands are a square wave box-filtered over the pixel's footprint: its
// integral is a triangle wave, so a pixel's average is the difference of two
// triangle values. Far away a pixel still shows the band it lies in, and one
// that straddles two shows their mix.
bool midfield = fp.y > 10.0 && fp.y < 110.0;
float stripeU = midfield ? (fp.y - 10.0) / 10.0 : (fp.x + 26.666667) / 10.666667;
float stripeW = max((midfield ? wfw.y / 10.0 : wfw.x / 10.666667), 1e-4);
float stripe = clamp(((0.5 - abs(fract(stripeU + 0.5 * stripeW) - 0.5)) - (0.5 - abs(fract(stripeU - 0.5 * stripeW) - 0.5))) / stripeW, -1.0, 1.0);
// Lean in (x, north) = the turf's tangent frame. Zero off the fields, and
// gone where the grass has been torn up.
vec2 turfLean = (midfield ? vec2(1.0, 0.0) : vec2(0.0, 1.0)) * stripe * onField * (1.0 - played.r);
// A blade's broad upper face looks back along its lean: seen (or lit) from
// behind the lean a band is light and glossy, from in front of it dark. That
// is why the bands swap as the camera moves around the field. The tilted
// shading normal (below) carries the sun's and the lamps' share of this; this
// term is the eye's, strongest at grazing angles.
vec3 toEye = cameraPosition - vTurfWorld;
float eyeDistance = length(toEye);
vec2 eyeFlat = vec2(toEye.x, -toEye.z) / max(length(toEye.xz), 1e-3);
float grazing = 1.0 - clamp(toEye.y / max(eyeDistance, 1e-3), 0.0, 1.0);
float nap = dot(turfLean, -eyeFlat) * (0.25 + 0.45 * grazing) + 0.5 * stripe * onField * (1.0 - played.r);
vec3 maintained = turfColor * (1.0 + turfStripe * nap) * (0.9 + 0.2 * broad);
// Light bands run a little yellower (more blade face), dark ones show more
// of the thatch under the blades, which is warm, not blue.
maintained *= mix(vec3(0.97, 1.0, 0.95), vec3(1.05, 1.0, 0.9), 0.5 + 0.5 * clamp(nap, -1.0, 1.0));
maintained *= mix(vec3(1.06, 1.0, 0.84), vec3(0.95, 1.0, 1.08), clumps) * (0.93 + 0.14 * clumps);
vec3 rough = turfRough * (0.8 + 0.4 * broad) * mix(vec3(1.0), vec3(1.1, 1.02, 0.78), smoothstep(0.45, 0.8, mottled));
vec3 grass = mix(rough, maintained, onField) * variation;

// Wear: thinner, browner grass with soil showing through.
vec2 wuv = vec2((fp.x + 32.0) / 64.0, (fp.y + 6.0) / 132.0);
vec4 wearSample = texture2D(turfWear, second ? vec2(1.0 - wuv.x, wuv.y) : wuv);
float wear = wearSample.r * (second ? 0.55 : 1.0) * onField;
#ifdef TURF_STADIUM
wear *= step(abs(fp.x), 31.9) * step(-5.9, fp.y) * step(fp.y, 125.9);
#endif
wear = max(wear, 0.5 * played.r);
// Soil shows only where the wear passes 0.45 or play has dug it up:
// elsewhere it is not read.
vec2 dirtUv = wp / 2.4, dirtDx = dFdx(dirtUv), dirtDy = dFdy(dirtUv);
vec3 dirt = vec3(0.0);
if (wear > 0.44 || played.g > 0.004) dirt = textureGrad(turfDirt, dirtUv, dirtDx, dirtDy).rgb * turfDirtTint;
// Worn turf first goes thin and straw-coloured, then shows soil in the worst spots.
grass = mix(grass, grass * vec3(1.1, 1.0, 0.7) * 0.94, smoothstep(0.05, 0.6, wear) * 0.7);
// Where play tore it, the grass is crushed every which way: paler and
// straw-coloured, then soil kicked up through it (never more than about
// two thirds, however often a spot is dug).
grass = mix(grass, mix(grass, vec3(luma(grass)) * vec3(1.6, 1.35, 0.7), 0.6) * 1.25, 0.6 * played.r);
grass = mix(grass, dirt, max(smoothstep(0.45, 0.95, wear) * 0.6 * (0.6 + 0.4 * wearSample.b), 0.65 * played.g));

// Paint, sprayed on the grass: the edges follow the blades (a noise offset as
// fine as they are and half an inch deep; its mips fade it in as the blades
// come to show, so that a line stays straight), the troughs between
// blades stay green, and traffic wears it thin.
float nearPaint = 1.0 - smoothstep(0.006, 0.03, turfFoot);
#ifdef TURF_HQ
vec2 wpDx = dFdx(wp), wpDy = dFdy(wp), spray = vec2(0.0);
if (nearPaint > 0.0) spray = (textureGrad(turfSpray, wp / 0.38, wpDx / 0.38, wpDy / 0.38).rg - 0.5) * 0.05 * nearPaint;
float paint = fieldPaint(fp + spray, wfw) * step(0.001, onField);
#else
float paint = fieldPaint(fp, wfw) * step(0.001, onField);
#endif
float paintWear = 0.86 + 0.14 * mottled - 0.35 * wear * (0.6 + 0.4 * wearSample.b);
// The troughs between the painted blades are darker, and only a little green
// (read from the finer of the lawn's two scales: the coarse one has blades a
// foot long).
float fine = luma(g1) / luma(turfMean);
float paintCover = mix(0.94, clamp(0.74 + 0.26 * fine, 0.8, 0.98), nearPaint);
float paintTone = mix(0.96, clamp(0.62 + 0.38 * fine, 0.66, 1.08), nearPaint);
// Cleats chew the paint where they tear the grass.
paint *= clamp(paintWear, 0.0, 1.0) * paintCover * clamp(1.0 - 0.3 * played.r - 0.55 * played.g, 0.0, 1.0);
float turfCoat = paint;   // how much of the grass is under paint (for its sheen)
#ifdef TURF_STADIUM
{
  // The club's paint (premultiplied): both end zones in its colour with its
  // name, read from the field of play, and its mark at midfield.
  const float HW = 26.666667;
  vec2 ez = fp.y > 60.0 ? vec2((fp.x + HW) / (2.0 * HW), (fp.y - 110.0) / 10.0) : vec2((HW - fp.x) / (2.0 * HW), (10.0 - fp.y) / 10.0);
  float inZone = span(ez.x, 0.0, 1.0, wfw.x / (2.0 * HW)) * span(ez.y, 0.0, 1.0, wfw.y / 10.0);
  vec2 lg = vec2(fp.x + 7.5, fp.y - 52.5) / 15.0;
  float inMark = step(0.0, lg.x) * step(lg.x, 1.0) * step(0.0, lg.y) * step(lg.y, 1.0);
  // The art covers the end zones and the mark, a sixth of the field: it is
  // read only there, with the derivatives taken before the branch.
  vec2 ezUv = vec2(clamp(ez.x, 0.002, 0.998), 0.625 + 0.375 * clamp(ez.y, 0.006, 0.994)), ezDx = dFdx(ezUv), ezDy = dFdy(ezUv);
  vec2 lgUv = vec2(0.25 * clamp(lg.x, 0.004, 0.996), 0.0625 + 0.5 * clamp(lg.y, 0.004, 0.996)), lgDx = dFdx(lgUv), lgDy = dFdy(lgUv);
  vec4 art = vec4(0.0);
  if (inZone > 0.0) art = textureGrad(turfArt, ezUv, ezDx, ezDy) * inZone;
  if (inMark > 0.0) art += textureGrad(turfArt, lgUv, lgDx, lgDy);
  float artCover = clamp(paintWear, 0.0, 1.0) * paintCover;
  grass = grass * (1.0 - art.a * artCover) + art.rgb * artCover * paintTone;
  turfCoat = max(turfCoat, art.a * artCover);
}
#endif
// The paint is sprayed on the blades, so it leans with them: a line is a
// touch brighter across a light band than across a dark one.
vec3 albedo = mix(grass, turfPaint * paintTone * (1.0 + 0.16 * turfStripe * clamp(nap, -1.0, 1.0)), paint);
// Under the drawn blades it is the floor between them: in their shade and
// without their gloss.
float turfUnder = turfBlades * (1.0 - smoothstep(5.0, 12.5, eyeDistance)) * onField;
diffuseColor.rgb = albedo * (1.0 - 0.12 * turfUnder * (1.0 - turfCoat));
// Blades are glossy; painted and worn grass less so. Far away the blade
// normals average out, so the surface is rougher there (no sparkle).
float turfGloss = onField * (1.0 - 0.6 * paint) * (1.0 - smoothstep(0.1, 0.7, wear)) * (1.0 - 0.7 * played.r);
float turfRoughness = mix(0.93, mix(turfSheen, 0.88, smoothstep(0.02, 0.12, turfFoot)), turfGloss);
`;

export function createTurfMaterial(textures) {
  const uniforms = {
    turfGrass: { value: textures.grass },
    turfDirt: { value: textures.dirt },
    turfWear: { value: wearTexture() },
    // The turf's own noise: broad, mottled and clumps in one tile 37 yd
    // across, and the two offsets of the paint's ragged edge in another.
    turfNoise: { value: noiseChannels(512, [{ seed: 1907, period: 8, octaves: 5 }, { seed: 1931, period: 27, octaves: 4 }, { seed: 1949, period: 80, octaves: 3 }]) },
    turfSpray: { value: noiseChannels(256, [{ seed: 1973, period: 12, octaves: 4 }, { seed: 1979, period: 12, octaves: 4 }]) },
    turfNumbers: { value: numberAtlas() },
    turfMarks: { value: null },
    turfNormal: { value: textures.normal },
    // Mean linear colour of the lawn photograph (used to normalise it).
    turfMean: { value: new THREE.Vector3(0.130, 0.244, 0.018) },
    turfColor: { value: new THREE.Color('#33561d') },
    turfRough: { value: new THREE.Color('#4a5c2e') },
    turfDirtTint: { value: new THREE.Color('#d8c8b0') },
    turfPaint: { value: new THREE.Color(PAINT) },
    // Mow stripes: albedo contrast of the nap, how far the bands' shading
    // normals lean (tangent of the angle) and the roughness of healthy blades.
    turfStripe: { value: 0.24 },
    turfSpecTint: { value: new THREE.Color(1, 1, 1) },
    turfTilt: { value: 0.065 },
    turfLight: { value: new THREE.Vector2(1, 1) },
    turfRaked: { value: new THREE.Vector3() },
    turfBlades: { value: 0 },
    turfSheen: { value: 0.74 },
    turfNormalScale: { value: 0.55 },
    turfSecondX: { value: FIELD.secondFieldX },
    turfArt: { value: null },
  };
  const material = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.94, metalness: 0 });
  material.defines.TURF_HQ = '';
  material.defines.TURF_ANISO = '';
  material.userData.uniforms = uniforms;
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = 'varying vec3 vTurfWorld;\n' + shader.vertexShader.replace(
      '#include <project_vertex>',
      '#include <project_vertex>\n vTurfWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;',
    );
    let fragment = TURF_PARS + shader.fragmentShader;
    fragment = replaceOnce(fragment, '#include <map_fragment>', TURF_FRAGMENT);
    fragment = replaceOnce(fragment, '#include <roughnessmap_fragment>', 'float roughnessFactor = turfRoughness;');
    // Tangent-space normal map sampled in world space; the ground is flat so
    // the tangent frame is the world x / north / up axes in view space.
    // Light that leaves a grass canopy has been scattered among the blades,
    // so its sheen is green-yellow, not the white or blue of the sky it
    // mirrors. The paint's sheen stays neutral.
    fragment = replaceOnce(fragment, '#include <aomap_fragment>', /* glsl */`
      vec3 turfSheenTint = mix(turfSpecTint, vec3(1.0), turfCoat) * (1.0 - 0.75 * turfUnder);
      reflectedLight.directSpecular *= turfSheenTint;
      reflectedLight.indirectSpecular *= turfSheenTint;
      // Blades hide much of the sky from each other, but not the sun from the
      // tips: shadows on a lawn are deeper than on a floor.
      reflectedLight.directDiffuse *= turfLight.x;
      reflectedLight.indirectDiffuse *= turfLight.y;
      #include <aomap_fragment>`);
    fragment = replaceOnce(fragment, '#include <normal_fragment_maps>', /* glsl */`
      vec3 mapN = texture2D(turfNormal, wp / 2.19).xyz * 2.0 - 1.0;
      // Blade detail fades as it drops under a pixel; the mown bands lean.
      mapN.xy *= turfNormalScale * (1.0 - 0.7 * smoothstep(0.02, 0.15, turfFoot)) * (1.0 + 1.5 * played.r);
      mapN.xy -= turfLean * turfTilt * (1.0 - 0.75 * turfCoat);
      mat3 turfTbn = mat3(
        normalize((viewMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz),
        normalize((viewMatrix * vec4(0.0, 0.0, -1.0, 0.0)).xyz),
        normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz));
      normal = normalize(turfTbn * mapN + (viewMatrix * vec4(turfRaked, 0.0)).xyz);
    `);
    shader.fragmentShader = fragment;
    applyBowlShade(shader);
  };
  material.customProgramCacheKey = () => 'turf-v14-' + ('TURF_HQ' in material.defines ? 'hq' : 'lq') + ('TURF_ANISO' in material.defines ? '-af' : '') + ('TURF_STADIUM' in material.defines ? '-stadium' : '');
  return material;
}

// The grass's look per venue and time of day: the albedo of maintained
// blades (sRGB), the tint of their sheen (linear; see the shader) and the
// albedo contrast of the mown bands. The stadium's sky reflection is blue and
// its haze long, and both land on a green with almost no blue in it, which
// swings the hue to teal: its grass is lighter and less blue-starved, and its
// sheen more strongly tinted. At golden hour the low sun and the lamps are
// warm already, and the same grass would turn khaki: it stays nearer the old
// green. The facility's photographed sky has a green ground, so its grass was
// already natural and changes less. The tufts take the same colour and bands.
// `raked`: a lawn is upright blades, which catch a low sun that a flat floor
// would hardly feel: how far its shading leans toward the sun. `light`: how
// much of the sun's light and of the sky's it returns.
const PAINT = '#f2f1ea';
export const TURF_LOOK = {
  stadium: {
    day: { color: '#4f6630', specTint: [0.9, 1, 0.62], stripe: 0.34 },
    sunset: { color: '#456030', specTint: [0.85, 1, 0.65], stripe: 0.26, paint: 0.95, raked: 0.2, light: [1.2, 1.2] },
    night: { color: '#46602b', specTint: [0.9, 1, 0.7], stripe: 0.3, paint: 0.66 },
  },
  facility: {
    day: { color: '#435a2a', specTint: [0.9, 1, 0.66], stripe: 0.3, paint: 0.74, light: [1.28, 0.68] },
    sunset: { color: '#405f2b', specTint: [0.85, 1, 0.65], stripe: 0.22, raked: 0.3, light: [1.25, 1.35] },
    night: { color: '#41562a', specTint: [0.92, 1, 0.7], stripe: 0.3, paint: 0.6 },
  },
};

export function setTurfLook(material, venue, mode, sun = null) {
  const looks = TURF_LOOK[venue] || TURF_LOOK.facility, look = looks[mode] || looks.day;
  const uniforms = material.userData.uniforms;
  uniforms.turfColor.value.set(look.color);
  uniforms.turfSpecTint.value.setRGB(...look.specTint);
  uniforms.turfStripe.value = look.stripe;
  uniforms.turfLight.value.set(...(look.light ?? [1, 1]));
  uniforms.turfRaked.value.set(0, 0, 0);
  if (sun && look.raked) uniforms.turfRaked.value.set(sun.x, 0, sun.z).normalize().multiplyScalar(look.raked);
  uniforms.turfPaint.value.set(PAINT).multiplyScalar(look.paint ?? 1);
}

// The stadium field's paint, one atlas: the end zone (53 1/3 x 10 yd) across
// the top, the midfield mark in a square below it. Premultiplied, so the
// mark's edge filters cleanly against the grass.
function drawFieldArt(c, w) {
  c.fillStyle = CLUB.paint;
  c.fillRect(0, 0, w, 384);
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.font = lettering(318);
  if ('letterSpacing' in c) c.letterSpacing = '10px';
  c.lineJoin = 'round';
  c.lineWidth = 18;
  c.strokeStyle = CLUB.silver;
  c.fillStyle = CLUB.white;
  fitText(c, CLUB.name, w / 2 + 6, 206, 1440, true);
  for (const x of [150, w - 150]) drawMark(c, x, 200, 215);
  // Midfield: the mark on a navy disc with a silver ring.
  const cx = 256, cy = 704;
  c.fillStyle = CLUB.silver; c.beginPath(); c.arc(cx, cy, 236, 0, Math.PI * 2); c.fill();
  c.fillStyle = CLUB.paint; c.beginPath(); c.arc(cx, cy, 216, 0, Math.PI * 2); c.fill();
  drawMark(c, cx, cy + 4, 300);
}

function fieldArt() {
  const texture = letteredTexture(canvasTexture(2048, 1024, drawFieldArt), drawFieldArt);
  texture.premultiplyAlpha = true;
  texture.anisotropy = 8;
  return texture;
}

// The stadium's field: one field, kept wall to wall, with the club's paint.
export function setTurfVenue(material, stadium) {
  const has = 'TURF_STADIUM' in material.defines;
  if (has === stadium) return;
  if (stadium) {
    const uniforms = material.userData.uniforms;
    if (!uniforms.turfArt.value) uniforms.turfArt.value = fieldArt();
    material.defines.TURF_STADIUM = '';
  } else delete material.defines.TURF_STADIUM;
  material.needsUpdate = true;
}

// Anisotropic filtering of every turf texture on (High up) or off. Off, the
// yard numbers pick their mip level in the shader instead (TURF_ANISO).
export function setTurfFiltering(material, anisotropy) {
  const uniforms = material.userData.uniforms;
  for (const key of ['turfGrass', 'turfDirt', 'turfNormal', 'turfNumbers']) {
    const texture = uniforms[key]?.value;
    if (!texture?.isTexture || texture.anisotropy === anisotropy) continue;
    texture.anisotropy = anisotropy;
    // Before an image arrives its first upload applies the setting.
    if (texture.image) texture.needsUpdate = true;
  }
  const on = anisotropy > 1, has = 'TURF_ANISO' in material.defines;
  if (on === has) return;
  if (on) material.defines.TURF_ANISO = '';
  else delete material.defines.TURF_ANISO;
  material.needsUpdate = true;
}

export function setTurfQuality(material, high) {
  const has = 'TURF_HQ' in material.defines;
  if (has === high) return;
  if (high) material.defines.TURF_HQ = '';
  else delete material.defines.TURF_HQ;
  material.needsUpdate = true;
}

export function replaceOnce(source, search, replacement) {
  if (!source.includes(search)) throw new Error('Shader chunk not found: ' + search);
  return source.replace(search, replacement);
}

// Flat practice-facility ground: a disc that holds both fields and the grass
// around them. The terrain ring outside it starts slightly below its edge.
export function buildGround(parent, material, radius) {
  const geometry = new THREE.CircleGeometry(radius, 96);
  geometry.rotateX(-Math.PI / 2);
  const ground = new THREE.Mesh(geometry, material);
  ground.position.set(18, 0, sceneZ(60));
  ground.receiveShadow = true;
  // The turf is the dearest shader in the frame and lies under nearly
  // everything else: drawn after the other opaque meshes (renderOrder 0), the
  // depth test rejects the grass behind the stands, the sideline and the
  // players instead of shading it and painting over it. The tufts (4) and
  // everything transparent still come after it.
  ground.renderOrder = 1;
  ground.name = 'turf';
  parent.add(ground);
  return ground;
}

// ---------------------------------------------------------------------------
// Goal posts and pylons

// The posts and pylons stand in the stadium too, where the roof's shadow
// falls on them: their materials are their own, not the shared cache's.
const shadedMaterials = new Map();
function shaded(color, roughness, metalness = 0, extra = {}) {
  const key = JSON.stringify([color, roughness, metalness, extra]);
  if (!shadedMaterials.has(key)) shadedMaterials.set(key, bowlShaded(new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra })));
  return shadedMaterials.get(key);
}
const POST_YELLOW = () => shaded('#e9c22a', 0.45, 0.2);
const PAD_NAVY = () => shaded('#13263b', 0.85, 0);

// NFL gooseneck goal post on the end line at simulation z = `endZ`; `back`
// is +1 when the post base stands beyond z = 120 and -1 beyond z = 0.
export function buildGoalPost(parent, centerX, endZ, back) {
  const batch = new StaticBatch('goal-post');
  const yellow = POST_YELLOW(), pad = PAD_NAVY();
  const z = sceneZ(endZ), baseZ = sceneZ(endZ + back * 2.0);
  const crossbar = 3.3333, halfWidth = 3.0833, upright = 11.6667;
  batch.tube(yellow, [centerX, 0, baseZ], [centerX, 2.55, baseZ], 0.115, { segments: 14 });
  const neck = new THREE.QuadraticBezierCurve3(
    new THREE.Vector3(centerX, 2.5, baseZ),
    new THREE.Vector3(centerX, crossbar + 0.05, baseZ),
    new THREE.Vector3(centerX, crossbar, z),
  );
  batch.add(yellow, new THREE.TubeGeometry(neck, 16, 0.105, 12, false), new THREE.Matrix4());
  batch.tube(yellow, [centerX - halfWidth - 0.06, crossbar, z], [centerX + halfWidth + 0.06, crossbar, z], 0.075, { segments: 12 });
  for (const s of [-1, 1]) {
    batch.tube(yellow, [centerX + s * halfWidth, crossbar - 0.06, z], [centerX + s * halfWidth, crossbar + upright, z], 0.06, { top: 0.05, segments: 10 });
  }
  // Padding around the base post.
  batch.tube(pad, [centerX, 0, baseZ], [centerX, 2.1, baseZ], 0.32, { segments: 16 });
  batch.build(parent);
  // Wind ribbons on top of each upright (animated by the environment).
  const ribbons = [];
  const ribbonMaterial = shaded('#e8742c', 0.8, 0, { side: THREE.DoubleSide });
  for (const s of [-1, 1]) {
    const geometry = new THREE.PlaneGeometry(1.15, 0.11, 6, 1);
    geometry.translate(0.575, 0, 0);
    const ribbon = new THREE.Mesh(geometry, ribbonMaterial);
    ribbon.position.set(centerX + s * halfWidth, crossbar + upright - 0.05, z);
    ribbon.castShadow = true;
    ribbon.userData.base = geometry.attributes.position.array.slice();
    parent.add(ribbon);
    ribbons.push(ribbon);
  }
  return { ribbons, base: [centerX, baseZ] };
}

// Pylons: inside edge on the line at the four corners of each end zone, plus two
// on each end line in line with the hashes.
export function buildPylons(parent, centerX) {
  const batch = new StaticBatch('pylons');
  const orange = shaded('#ff6a1f', 0.62, 0);
  const s = 0.111, h = 0.5, hw = FIELD.halfWidth;
  for (const z of [0, 10, 110, 120]) {
    const out = z === 0 || z === 10 ? -1 : 1;
    for (const side of [-1, 1]) {
      batch.block(orange, centerX + side * (hw + s / 2), 0, sceneZ(z + out * s / 2), s, h, s);
    }
  }
  for (const z of [0, 120]) {
    const out = z === 0 ? -1 : 1;
    for (const side of [-1, 1]) batch.block(orange, centerX + side * FIELD.hashX, 0, sceneZ(z + out * s / 2), s, h, s);
  }
  batch.build(parent);
}

// Overlays drawn on top of the turf: line of scrimmage and first-down line.
export function lineOverlay(color, width, opacity) {
  const geometry = new THREE.PlaneGeometry(FIELD.width, width);
  geometry.rotateX(-Math.PI / 2);
  const material = new THREE.MeshBasicMaterial({
    color, transparent: true, opacity, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.y = 0.01;
  mesh.renderOrder = 2;
  return mesh;
}

