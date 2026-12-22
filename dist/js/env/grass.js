import * as THREE from '../../vendor/three.module.js';
import { makeRandom } from './common.js';
import { applyBowlShade } from './bowl.js';
import { replaceOnce } from './field.js';

// Grass tufts near the camera (balanced profile and above). Each tuft is two
// crossed alpha-tested cards carrying a painted cluster of blades. Tufts live
// in a square tile that wraps around a focus point in the vertex shader, so
// they stay fixed in the world while the tile follows the action; tufts fade
// out toward the tile edge and where they would be too small to read. The
// blades that stand in a line or a numeral are painted like the turf under
// them, tips more than roots, with an inch of overspray at the edges.

const TILE = 20;          // yards
const MAX_TUFTS = 60000;
// The game camera stands 7-8 yd up: its nearest grass is 8-10 yd away and a
// blade there is a few pixels tall, a texture rather than a blade (side by
// side, frames with all, a third and none of the tufts cannot be told apart
// there). From there a third of them is drawn, for a third of the cost.
const HIGH_CAMERA = 6, HIGH_SHARE = 0.3;
// The shoes that press blades down: those of the players nearest the camera.
export const FEET = 16;

// A cluster of blades, drawn back to front. Not a picture but what the shader
// needs: how light a point is (r: dark at the roots, each blade its own
// shade, a pale vein down its middle), which way the blade is turned to the
// light (g, 0.5: to the card's front), how yellow it is (b), and its coverage
// (a). The colour under transparent texels is that of the roots, so filtering
// draws no dark outline round a blade. The blades are as fine as those in the
// turf's photograph, a millimetre or two across; they arch, some right over,
// and leave the ground at different heights, so that a card has no foot.
function tuftTexture() {
  const random = makeRandom(902), W = 512, H = 128, data = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) data.set([88, 128, 96, 0], i * 4);
  const BLADES = 190;
  for (let n = 0; n < BLADES; n++) {
    const front = n / BLADES, root = 24 + random() * (W - 48), foot = H * 0.3 * random() * random() * (1 - 0.5 * front);
    const tall = (H - 3 - foot) * (0.34 + 0.66 * random()) * (0.82 + 0.18 * front), lean = (random() - 0.5) * 120 * (0.35 + random()), droop = random() * random() * 0.75;
    const width = 2.1 + random() * 2.6, shade = 0.36 + 0.64 * random() * (0.45 + 0.55 * front) + 0.1 * front, turn = random(), hue = random();
    const steps = Math.ceil((tall + Math.abs(lean)) * 1.6);
    for (let k = 0; k <= steps; k++) {
      const t = k / steps, x = root + lean * t ** 1.7, y = foot + tall * (t - droop * t ** 2.4) / Math.max(1 - droop * 0.4, 0.7), half = 0.5 * width * (1 - 0.92 * t ** 2.2) * Math.min(1, 0.55 + 2 * t) + 0.12;
      // Across the blade, from its slope here.
      let ax = tall * (1 - 2.4 * droop * t ** 1.4), ay = -1.7 * lean * t ** 0.7;
      const l = Math.hypot(ax, ay) || 1; ax /= l; ay /= l;
      for (let py = Math.max(0, Math.floor(y - half - 1)); py <= Math.min(H - 1, Math.ceil(y + half + 1)); py++) for (let px = Math.max(0, Math.floor(x - half - 1)); px <= Math.min(W - 1, Math.ceil(x + half + 1)); px++) {
        const dx = px + 0.5 - x, dy = py + 0.5 - y, cover = Math.min(1, Math.max(0, half - Math.hypot(dx, dy) + 0.5));
        if (cover <= 0) continue;
        const o = (py * W + px) * 4, d = Math.max(-1, Math.min(1, (dx * ax + dy * ay) / half));
        const light = Math.min(1, shade * (0.4 + 0.72 * t ** 0.6) * (1 + 0.18 * Math.exp(-d * d * 10)));
        const turned = Math.min(1, Math.max(0, 0.5 + 0.6 * (turn - 0.5) + 0.2 * d));
        data[o] += (255 * light - data[o]) * cover; data[o + 1] += (255 * turned - data[o + 1]) * cover; data[o + 2] += (255 * hue - data[o + 2]) * cover;
        data[o + 3] = Math.max(data[o + 3], 255 * cover);
      }
    }
  }
  const texture = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

const PAINT_COVER = /* glsl */`
uniform sampler2D tuftNumbers;
// Paint over a band |d| < w, with about an inch of overspray past its edge.
float tuftBand(float d, float w) { return 1.0 - smoothstep(w - 0.01, w + 0.035, abs(d)); }
// How much paint there is at p (0..1): lines, hashes, ticks, border, numerals
// and arrows, as the turf shader paints them. p: field-local (x, simulation
// z). The blades are painted per pixel, not per tuft (a tuft is wider than a
// line: only the blades that stand in the paint are white); the vertex shader
// asks per tuft, without the numerals' atlas (numerals false).
float tuftPaintCover(vec2 p, bool numerals) {
  const float HW = 26.666667;
  float zl = p.y - 10.0;
  float k = clamp(floor(zl / 5.0 + 0.5), 0.0, 20.0);
  float cover = tuftBand(zl - 5.0 * k, (k < 0.5 || k > 19.5) ? 0.1111 : 0.0556) * step(abs(p.x), HW + 0.02);
  float kh = floor(zl + 0.5), ax = abs(p.x);
  float tick = step(0.5, kh) * step(kh, 99.5) * step(0.5, mod(kh, 5.0));
  float hashes = tuftBand(ax - 3.416667, 0.333333) + tuftBand(ax - (HW - 0.444444), 0.333333);
  cover = max(cover, tuftBand(zl - kh, 0.0556) * tick * min(hashes, 1.0));
  float border = tuftBand(ax - (HW + 1.0), 1.0) * step(-2.0, p.y) * step(p.y, 122.0);
  border = max(border, (tuftBand(p.y + 1.0, 1.0) + tuftBand(p.y - 121.0, 1.0)) * step(ax, HW + 2.0));
  cover = max(cover, min(border, 1.0));
  // The numerals (the turf's own atlas, a little blurred for the overspray)
  // and the arrows beside them.
  const float BW = 1.583333;
  float kn = clamp(floor(zl / 10.0 + 0.5), 1.0, 9.0), zc = 10.0 + 10.0 * kn;
  float side = p.x < 0.0 ? -1.0 : 1.0, v = -side * (p.x - side * (HW - 13.0));
  vec2 cell = vec2((side * (p.y - zc) + BW) / (2.0 * BW), (v + 1.0) * 0.5);
  if (numerals && abs(cell.x - 0.5) < 0.55 && abs(cell.y - 0.5) < 0.58) {
    float value = 5.0 - abs(5.0 - kn);
    vec2 atlas = vec2((value - 1.0 + (17.0 + cell.x * 266.0) / 300.0) / 5.0, (16.0 + cell.y * 168.0) / 200.0);
    cover = max(cover, textureLod(tuftNumbers, atlas, 1.0).g);
  }
  float du = (p.y - zc) * (kn < 5.0 ? -1.0 : 1.0);
  float arrowHalf = 0.25 * (1.0 - clamp((du - (BW + 0.2)) / 0.97, 0.0, 1.0));
  cover = max(cover, tuftBand(du - (BW + 0.685), 0.485) * tuftBand(v - 0.72, arrowHalf) * step(0.5, abs(kn - 5.0)));
  return cover * step(-2.2, p.y) * step(p.y, 122.2);
}
`;

const VERTEX_PARS = /* glsl */`
uniform vec3 tuftFocus;
uniform float tuftTile;
uniform float tuftTime;
uniform float tuftWind;
uniform float tuftSecondX;
uniform float tuftVenue;     // 1 in the stadium: one field, with painted end zones and a midfield mark
uniform float tuftStripe;
uniform float tuftFocal;     // pixels per yard of height at one yard from the lens
attribute vec4 tuftOffset;   // tile x, tile z (scene), height, yaw
attribute float tuftShade;
centroid varying float vTuftShade;
centroid varying float vTuftHeight;
centroid varying float vTuftFar;      // 0 near the lens, 1 where the last blades stand
centroid varying float vTuftBand;
centroid varying vec3 vTuftField;     // field-local (x, simulation z) of the blade, and whether it is on a field
centroid varying vec2 vTuftAcross;    // the card's direction along the ground (scene x, z)
uniform vec4 tuftFeet[${FEET}]; // shoes on the ground: heel and ball (scene x, z of each)
uniform sampler2D tuftArt;   // the stadium's painted end zones and mark (premultiplied, field.js)
centroid varying vec4 vTuftArt;       // the paint of that this tuft stands in
`;

// (Centroid: a card seen nearly edge on covers a sliver of a pixel, and at the
// pixel's middle its values would be those of a point far off the card.)
const FRAGMENT_PARS = /* glsl */`
uniform vec3 tuftColor;
uniform vec3 tuftPaint;
uniform vec3 tuftSpecTint;
uniform vec3 tuftRaked;
uniform vec2 tuftLight;
uniform float tuftStripe;
centroid varying float vTuftShade;
centroid varying float vTuftHeight;
centroid varying float vTuftFar;
centroid varying float vTuftBand;
centroid varying vec3 vTuftField;
centroid varying vec2 vTuftAcross;
centroid varying vec4 vTuftArt;
`;

const BEGIN_VERTEX = /* glsl */`
vec2 rel = tuftOffset.xy - tuftFocus.xz;
vec2 site = tuftFocus.xz + rel - tuftTile * floor(rel / tuftTile + 0.5);
// Fade with distance from the camera: tufts only read as blades up close,
// and one under two pixels tall is a smudge, not a blade.
// Each goes at a distance of its own, or from a low camera, where those few
// yards are a finger's breadth of the picture, the blades would end in a line.
float tuftAway = length(site - cameraPosition.xz), tuftReach = mix(10.5, 14.5, fract(tuftShade * 91.7));
float fade = 1.0 - smoothstep(0.7, 1.0, tuftAway / tuftReach);
// Before that they dissolve into the ground (see the coverage below), which is
// lighter than them in one mown band and darker in the next.
vTuftFar = clamp((tuftAway - 4.0) / 8.0 + 0.24 * (fract(tuftShade * 53.9) - 0.5), 0.0, 1.0);
fade *= 1.0 - smoothstep(0.75, 1.0, length(site - tuftFocus.xz) / (0.5 * tuftTile) + 0.3 * fract(tuftShade * 37.3));
fade *= smoothstep(1.5, 3.0, tuftOffset.z * tuftFocal / max(distance(vec3(site.x, 0.0, site.y), cameraPosition), 0.1));
// Looked down on, a card is a strip on the ground, and the turf's photograph
// has better blades: there they are gone.
fade *= smoothstep(1.3, 3.4, tuftAway / max(cameraPosition.y, 0.05) + 0.8 * (fract(tuftShade * 71.3) - 0.5));
vec2 sim = vec2(site.x, -site.y);
vec2 local = (tuftVenue < 0.5 && sim.x > 31.666667) ? vec2(sim.x - tuftSecondX, sim.y) : sim;
// Paint weighs the blades down, and the lines are cut short before they are
// sprayed: a tuft rooted in a line barely stands out of it, so the line keeps
// a soft edge, overhung by the green beside it, rather than a crest of white.
// In the six-foot border there is room for them to stand.
float tuftWide = step(26.7, abs(local.x)) + step(local.y, -0.05) + step(120.05, local.y);
// (Asked at the root and at this end of the card: a tuft beside a line whose
// blades reach into the paint would stand up white behind its edge.)
vec2 tuftEnd = local + vec2(cos(tuftOffset.w), -sin(tuftOffset.w)) * position.x;
fade *= 1.0 - mix(0.86, 0.45, min(tuftWide, 1.0)) * max(tuftPaintCover(local, false), tuftPaintCover(tuftEnd, false));
// In the stadium's end zones and its mark at midfield each tuft takes the
// colour sprayed on it (the turf shader's own art, at the same place).
vTuftArt = vec4(0.0);
if (tuftVenue > 0.5 && fade > 0.0) {
  vec2 end = local.y > 60.0 ? vec2((local.x + 26.666667) / 53.333333, (local.y - 110.0) / 10.0) : vec2((26.666667 - local.x) / 53.333333, (10.0 - local.y) / 10.0);
  vec2 mark = vec2(local.x + 7.5, local.y - 52.5) / 15.0;
  if (end == clamp(end, 0.0, 1.0)) vTuftArt = textureLod(tuftArt, vec2(clamp(end.x, 0.002, 0.998), 0.625 + 0.375 * clamp(end.y, 0.006, 0.994)), 1.0);
  else if (mark == clamp(mark, 0.0, 1.0)) vTuftArt = textureLod(tuftArt, vec2(0.25 * clamp(mark.x, 0.004, 0.996), 0.0625 + 0.5 * clamp(mark.y, 0.004, 0.996)), 1.0);
  fade *= 1.0 - 0.4 * vTuftArt.a;
}
// The mown band this tuft stands in (the turf shader's stripes), so the
// blades are as light or dark as the grass under them.
bool tuftMid = local.y > 10.0 && local.y < 110.0;
float tuftOn = tuftVenue > 0.5 ? 1.0 : step(abs(local.x), 29.2) * step(-2.6, local.y) * step(local.y, 122.6);
vTuftBand = sign(tuftMid ? sin(3.14159265 * (local.y - 10.0) / 5.0) : sin(3.14159265 * (local.x + 26.666667) / 5.333333)) * tuftOn;
// A shoe on the ground presses down the blades under it and round it (from a
// low camera those a foot in front of it would hide its toe).
if (fade > 0.0) {
  float under = 9.0;
  for (int i = 0; i < ${FEET}; i++) {
    vec2 heel = site - tuftFeet[i].xy, sole = tuftFeet[i].zw - tuftFeet[i].xy;
    vec2 off = heel - sole * clamp(dot(heel, sole) / max(dot(sole, sole), 1e-5), 0.0, 1.0);
    under = min(under, dot(off, off));
  }
  fade *= mix(0.12, 1.0, smoothstep(0.13, 0.4, sqrt(under)));
}
float h = tuftOffset.z * fade;
// One faded out altogether is a point: the wind would still give a card of no
// height some width, and it would lie on the paint as a green sliver.
float tuftStands = step(0.02, fade);
float c = cos(tuftOffset.w), s = sin(tuftOffset.w);
vec2 across = vec2(c, s) * position.x * tuftStands;
float sway = sin(tuftTime * 2.1 + site.x * 0.41 + site.y * 0.29 + tuftShade * 9.0) * tuftWind * position.y * position.y * fade * tuftStands;
// Each card leans its own way, some nearly down: a lawn, not rows of fences.
float lean = (fract(tuftShade * 57.31 + tuftOffset.w * 3.7) - 0.5) * 2.2 * h * position.y;
vec3 transformed = vec3(site.x + across.x - s * lean + sway * 0.06, position.y * h * tuftStands, site.y + across.y + c * lean + sway * 0.03);
vTuftShade = tuftShade;
vTuftAcross = vec2(c, s);
vTuftHeight = position.y;
vTuftField = vec3(local + vec2(across.x + sway * 0.06, -across.y - sway * 0.03), tuftVenue > 0.5 ? 1.0 : step(abs(local.x), 29.2));
`;

export class GrassTufts {
  constructor(scene, turfUniforms) {
    this.turf = turfUniforms;
    const random = makeRandom(1337);
    // Two crossed cards per tuft, each card 4 vertices.
    const base = [[-0.5, 0], [0.5, 0], [0.5, 1], [-0.5, 1]];
    const positions = new Float32Array(MAX_TUFTS * 8 * 3);
    const uvs = new Float32Array(MAX_TUFTS * 8 * 2);
    const offsets = new Float32Array(MAX_TUFTS * 8 * 4);
    const shades = new Float32Array(MAX_TUFTS * 8);
    const index = new Uint32Array(MAX_TUFTS * 12);
    for (let t = 0; t < MAX_TUFTS; t++) {
      // Evenly spread however many are drawn (the R2 sequence), with a little
      // jitter: at random they would leave bald spots.
      const x = ((t * 0.7548776662 + random() * 0.0025) % 1) * TILE, z = ((t * 0.5698402910 + random() * 0.0025) % 1) * TILE;
      // Blades 1.4-2.7 in tall, some lying over: a mown field, not a meadow.
      const height = 0.038 + random() * 0.036, width = 0.2 + random() * 0.12, yaw = random() * Math.PI * 2;
      const shade = random();
      for (let card = 0; card < 2; card++) {
        for (let k = 0; k < 4; k++) {
          const v = t * 8 + card * 4 + k;
          // Card 1 is rotated 90 degrees through the yaw stored per vertex.
          positions.set([base[k][0] * width, base[k][1], 0], v * 3);
          uvs.set([k === 0 || k === 3 ? 0 : 1, base[k][1]], v * 2);
          offsets.set([x, z, height, yaw + card * Math.PI / 2], v * 4);
          shades[v] = shade;
        }
        const o = t * 12 + card * 6, v0 = t * 8 + card * 4;
        index.set([v0, v0 + 1, v0 + 2, v0, v0 + 2, v0 + 3], o);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setAttribute('tuftOffset', new THREE.BufferAttribute(offsets, 4));
    geometry.setAttribute('tuftShade', new THREE.BufferAttribute(shades, 1));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);

    this.uniforms = {
      tuftFocus: { value: new THREE.Vector3(0, 0, -30) },
      tuftTile: { value: TILE },
      tuftTime: { value: 0 },
      tuftWind: { value: 0.35 },
      tuftSecondX: { value: 63.333333 },
      tuftVenue: { value: 0 },
      tuftFocal: { value: 600 },
      tuftFeet: { value: Array.from({ length: FEET }, () => new THREE.Vector4(1e4, 1e4, 1e4, 1e4)) },
      tuftStripe: turfUniforms.turfStripe,
      tuftColor: turfUniforms.turfColor,
      tuftPaint: turfUniforms.turfPaint,
      tuftSpecTint: turfUniforms.turfSpecTint,
      tuftRaked: turfUniforms.turfRaked,
      tuftLight: turfUniforms.turfLight,
      tuftNumbers: turfUniforms.turfNumbers,
      tuftArt: turfUniforms.turfArt,
    };
    const material = new THREE.MeshStandardMaterial({
      map: tuftTexture(), roughness: 0.84, metalness: 0, alphaTest: 0.4, alphaToCoverage: true, side: THREE.DoubleSide,
      // The blades are tested against depth but do not write it: thousands of
      // thin cards in the depth buffer would read as solid clutter to the
      // ambient-occlusion pass and turn black. Drawn after everything opaque
      // (renderOrder below), they still hide behind feet and props, and being
      // one colour they do not need to sort among themselves.
      depthWrite: false,
    });
    material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, this.uniforms);
      let vertex = replaceOnce(shader.vertexShader, '#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);');
      shader.vertexShader = PAINT_COVER + VERTEX_PARS + replaceOnce(vertex, '#include <begin_vertex>', BEGIN_VERTEX);
      // The lawn is lit as one surface facing up, each blade turned a little out
      // of it: across its card by what the texture says, and off the card's face.
      const fragment = replaceOnce(shader.fragmentShader, '#include <normal_fragment_begin>', /* glsl */`
        float faceDirection = 1.0;
        vec3 tuftUp = vec3(0.0, 1.0, 0.0) + tuftRaked + vec3(vTuftAcross.x, 0.0, vTuftAcross.y) * ((tuft.g - 0.5) * 1.5) + vec3(-vTuftAcross.y, 0.0, vTuftAcross.x) * ((tuft.b - 0.5) * 0.7);
        vec3 normal = normalize((viewMatrix * vec4(tuftUp, 0.0)).xyz);
        vec3 nonPerturbedNormal = normal;`);
      // The blades' sheen is the turf's: tinted by the canopy, neutral on paint.
      const sheen = replaceOnce(fragment, '#include <aomap_fragment>', /* glsl */`
        vec3 tuftSheenTint = mix(tuftSpecTint, vec3(1.0), tuftCoat);
        reflectedLight.directSpecular *= tuftSheenTint;
        reflectedLight.indirectSpecular *= tuftSheenTint;
        reflectedLight.directDiffuse *= tuftLight.x;
        reflectedLight.indirectDiffuse *= tuftLight.y;
        #include <aomap_fragment>`);
      shader.fragmentShader = PAINT_COVER + FRAGMENT_PARS + replaceOnce(sheen,
        '#include <map_fragment>',
        /* glsl */`
        vec4 tuft = texture2D(map, vMapUv);
        vec3 tuftAlbedo = tuftColor * vec3(0.95, 0.96, 0.84) * (1.0 + 0.5 * tuftStripe * vTuftBand) * (0.92 + 0.14 * vTuftShade) * mix(0.36 + 1.36 * tuft.r, 1.16, 0.7 * vTuftFar);
        // Blade by blade from blue-green to straw; the thatch at the roots is brown.
        tuftAlbedo *= mix(vec3(0.86, 1.0, 1.02), vec3(1.24, 1.07, 0.78), 0.85 * smoothstep(0.35, 1.0, tuft.b) + 0.1 * vTuftShade);
        tuftAlbedo *= mix(vec3(1.12, 0.92, 0.8), vec3(1.0), max(vTuftFar, smoothstep(0.0, 0.4, vTuftHeight)));
        // Paint is sprayed from above: it coats the tips and only partly the roots.
        float tuftCoat = tuftPaintCover(vTuftField.xy, true) * vTuftField.z;
        // In the border there is so much of it that the roots are white too: a
        // dark foot to every tuft drew a net of cracks over it.
        float tuftDeep = step(26.63, abs(vTuftField.x)) + step(vTuftField.y, 0.03) + step(119.97, vTuftField.y);
        tuftCoat *= mix(mix(0.55, 0.97, min(tuftDeep, 1.0)), 1.0, vTuftHeight);
        float tuftSprayed = mix(0.7, 1.0, vTuftHeight);
        tuftAlbedo = tuftAlbedo * (1.0 - tuftSprayed * vTuftArt.a) + tuftSprayed * vTuftArt.rgb * (0.55 + 0.5 * tuft.r);
        tuftAlbedo = mix(tuftAlbedo, tuftPaint * mix(mix(0.6, 0.84, min(tuftDeep, 1.0)) + 0.1 * tuft.r, 0.62 + 0.4 * tuft.r, smoothstep(0.0, 0.6, vTuftHeight)), tuftCoat);
        tuftCoat = max(tuftCoat, tuftSprayed * vTuftArt.a);
        diffuseColor = vec4(tuftAlbedo, tuft.a);
        `,
      );
      // Far blades cover fewer of a pixel's samples. All the blades in a pixel
      // leave the same ones open, so the ground shows through however many
      // stand behind each other.
      shader.fragmentShader = replaceOnce(shader.fragmentShader, '#include <alphatest_fragment>', '#include <alphatest_fragment>\n diffuseColor.a *= 1.0 - 0.9 * vTuftFar;');
      applyBowlShade(shader);
    };
    material.customProgramCacheKey = () => 'grass-tufts-v19';
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.name = 'grass-tufts';
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = 4;
    this.highShare = HIGH_SHARE;
    scene.add(this.mesh);
    this.setCount(0);
  }

  setCount(count) {
    const n = this.count = Math.min(MAX_TUFTS, Math.max(0, Math.round(count)));
    this.mesh.geometry.setDrawRange(0, n * 12);
    this.mesh.visible = n > 0;
    this.enabled = n > 0;
    // The turf darkens under them as far as there are enough to cover it.
    this.turf.turfBlades.value = Math.min(1, n / 20000);
  }

  setVenue(stadium) {
    this.uniforms.tuftVenue.value = stadium ? 1 : 0;
  }

  // The shoes on the ground this frame, nearest the camera first. `skeletons`:
  // whoever has an eachSkeleton (athletes.js).
  press(skeletons, camera) {
    if (!this.enabled || !this.mesh.visible) return;
    const near = this.near ||= [];
    near.length = 0;
    skeletons.eachSkeleton?.(world => {
      if (!world.toes) return;
      for (let i = 0; i < 2; i++) {
        const heel = world.feet[i], ball = world.toes[i];
        // (The ankle is 0.09 yd up when the shoe is flat on the ground; one
        // just off it is in the blades still.)
        if (Math.min(heel.y - 0.075, ball.y) > 0.13) continue;
        const d = (ball.x - camera.position.x) ** 2 + (ball.z - camera.position.z) ** 2;
        if (d < 200) near.push({ d, heel, ball });
      }
    });
    near.sort((a, b) => a.d - b.d);
    this.uniforms.tuftFeet.value.forEach((at, i) => {
      const f = near[i];
      // On to the end of the shoe, past the joint at the ball of the foot.
      if (f) at.set(f.heel.x, f.heel.z, f.ball.x + 0.4 * (f.ball.x - f.heel.x), f.ball.z + 0.4 * (f.ball.z - f.heel.z));
      else at.set(1e4, 1e4, 1e4, 1e4);
    });
  }

  // `camera` and `height` (the drawing buffer's, in pixels) size the blades
  // on screen. From a camera higher than HIGH_CAMERA the tile is centred on
  // the band of ground where blades can still be seen and drawn thinner.
  update(dt, focus, wind, camera = null, height = 720) {
    const u = this.uniforms;
    u.tuftTime.value += dt;
    u.tuftWind.value = wind;
    u.tuftFocus.value.copy(focus);
    let n = this.count;
    if (camera) {
      u.tuftFocal.value = height / (2 * Math.tan(camera.fov * Math.PI / 360));
      if (camera.position.y > HIGH_CAMERA) {
        const e = camera.matrixWorld.elements, fx = -e[8], fz = -e[10], flat = Math.hypot(fx, fz) || 1;
        const ahead = Math.max(10, 1.3 * camera.position.y);
        u.tuftFocus.value.set(camera.position.x + fx / flat * ahead, 0, camera.position.z + fz / flat * ahead);
        n = Math.round(n * this.highShare);
      }
    }
    this.mesh.geometry.setDrawRange(0, n * 12);
  }
}
