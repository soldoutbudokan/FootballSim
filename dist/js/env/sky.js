import * as THREE from '../../vendor/three.module.js';
import { Sky } from '../../vendor/Sky.js';
import { noiseTexture } from './common.js';

// Physically based sky: the three.js r180 Preetham `Sky`, extended with a
// drifting procedural cloud layer, a night sky (stars and light-pollution
// glow) and a horizon haze that blends into the scene fog.

const EXTRA_UNIFORMS = /* glsl */`
uniform float skyGain;
uniform float skySaturation;
uniform sampler2D cloudMap;
uniform vec2 cloudOffset;
uniform float cloudCoverage;
uniform float cloudSoftness;
uniform float cloudOpacity;
uniform vec3 cloudLit;
uniform vec3 cloudShade;
uniform float nightMix;
uniform vec3 nightZenith;
uniform vec3 nightHorizon;
uniform vec3 nightGlow;
uniform vec2 nightTown;
uniform vec3 hazeColor;
uniform float hazeHeight;
float skyHash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
`;

const COMPOSE = /* glsl */`
vec3 col = retColor * skyGain;
// The analytic model washes out toward white once tone mapped; restore the
// saturation of a clear sky (1 = unchanged).
col = max(mix(vec3(dot(col, vec3(0.2126, 0.7152, 0.0722))), col, skySaturation), 0.0);
float up = max(direction.y, 0.0);

// Night: replace the (black) Preetham sky with a deep gradient and stars.
if (nightMix > 0.0) {
  vec3 night = mix(nightHorizon, nightZenith, pow(up, 0.45));
  vec3 cell = floor(direction * 420.0);
  float star = step(0.9972, skyHash(cell)) * smoothstep(0.42, 0.0, length(fract(direction * 420.0) - 0.5));
  night += vec3(0.9, 0.95, 1.0) * star * 0.05 * smoothstep(0.08, 0.35, up);
  col = mix(col, night, nightMix);
}

// Clouds: a noise layer projected on a plane high above the facility.
vec2 cuv = direction.xz / (direction.y + 0.09) * 0.32 + cloudOffset;
float n = texture2D(cloudMap, cuv).r * 0.6 + texture2D(cloudMap, cuv * 2.37 + 0.31).r * 0.28
        + texture2D(cloudMap, cuv * 5.9 + 0.77).r * 0.12;
float density = smoothstep(cloudCoverage, cloudCoverage + cloudSoftness, n) * smoothstep(0.03, 0.16, direction.y);
float thick = smoothstep(cloudCoverage, cloudCoverage + 0.42, n);
float toward = max(dot(direction, vSunDirection), 0.0);
// Self-shadowing: how much cloud lies a step toward the sun. Sunward edges
// stay bright, the far side and the thick middles fall into shade, which
// gives the layer form instead of flat white patches.
vec2 sunStep = normalize(vSunDirection.xz + vec2(1e-4)) * 0.03;
float sunward = texture2D(cloudMap, cuv + sunStep).r * 0.6 + texture2D(cloudMap, (cuv + sunStep) * 2.37 + 0.31).r * 0.28 + 0.06;
float shade = max(thick * 0.55, smoothstep(cloudCoverage - 0.04, cloudCoverage + 0.3, sunward) * 0.9);
vec3 cloud = mix(cloudLit, cloudShade, shade) + cloudLit * pow(toward, 12.0) * 0.6 * (1.0 - thick);
col = mix(col, cloud, density * cloudOpacity);

// Fair-weather cumulus on the horizon, where a flat layer would lie in thin
// streaks: two rows of heaped clouds round the compass, just clear of the
// distant hills and the tree line, the farther row lower and smaller. Each
// cloud has a level base in its own grey shade and a billowed top in the sun;
// the billows eat into its outline. The rows read the noise along the azimuth
// (whole turns of it, so they close without a seam), three reads a row, and
// only the low sky pays for them. The azimuth jumps by a turn behind the
// field; its derivatives are taken from whichever of two copies, wrapping on
// opposite sides, is smooth at the pixel, so the mip level does not jump there.
float turn = atan(direction.x, -direction.z) / 6.2832;
vec2 dTurn = vec2(dFdx(turn), dFdy(turn));
float turnB = fract(turn + 0.5);
vec2 dTurnB = vec2(dFdx(turnB), dFdy(turnB));
if (dot(dTurnB, dTurnB) < dot(dTurn, dTurn)) dTurn = dTurnB;
vec2 dY = vec2(dFdx(direction.y), dFdy(direction.y));
if (direction.y < 0.2 && cloudOpacity > 0.0) {
  vec2 flat2 = normalize(direction.xz + vec2(1e-5));
  // Faces turned to the viewer are lit when the sun is behind the viewer.
  float facing = 0.5 - 0.5 * dot(flat2, normalize(vSunDirection.xz + vec2(1e-4)));
  for (int i = 0; i < 2; i++) {
    float row = float(i);
    float cycles = row > 0.5 ? 6.0 : 9.0;
    float u = turn * cycles + cloudOffset.x * (1.5 + row) + row * 0.43;
    vec2 du = dTurn * cycles;
    float shape = textureGrad(cloudMap, vec2(u, 0.17 + 0.29 * row), vec2(du.x, 0.0), vec2(du.y, 0.0)).r + 0.06;
    // A whole number of noise periods per cloud cycle, as for the others.
    float tm = 4.0 + 4.0 * row;
    float turrets = textureGrad(cloudMap, vec2(u * tm, 0.61 + 0.23 * row), vec2(du.x * tm, 0.0), vec2(du.y * tm, 0.0)).r;
    // Billows: square on screen, so the height is scaled like the azimuth.
    float bv = cycles * 9.0 / 6.2832;
    float billow = textureGrad(cloudMap, vec2(u * 9.0, direction.y * bv + row * 0.5), vec2(du.x * 9.0, dY.x * bv), vec2(du.y * 9.0, dY.y * bv)).r;
    float base = mix(0.075, 0.11, row) + 0.012 * (shape - 0.5);
    float height = mix(0.03, 0.056, row) * sqrt(clamp((shape - 0.5) / 0.28, 0.0, 1.0)) * (0.45 + 0.85 * turrets);
    float rise = (direction.y - base) / max(height, 1e-4);
    float a = smoothstep(-0.003, 0.003, direction.y - base) * smoothstep(0.0, 0.25, 1.0 - rise + 0.6 * (billow - 0.5)) * step(1e-4, height);
    float light = clamp(0.1 + 0.8 * smoothstep(0.0, 0.75, rise) * (0.7 + 0.6 * billow) + 0.25 * facing, 0.0, 1.0);
    vec3 heap = mix(cloudShade, cloudLit, light) + cloudLit * pow(toward, 8.0) * 0.4 * (1.0 - a);
    heap = mix(heap, hazeColor, row > 0.5 ? 0.22 : 0.42);
    col = mix(col, heap, a * cloudOpacity);
  }
}

// Horizon haze in the scene's fog colour, mixed in before tone mapping exactly
// as the fog is mixed into distant geometry, so the horizon meets the fogged
// hills at the same colour on every tier.
float haze = 1.0 - smoothstep(-0.02, hazeHeight, direction.y);
col = mix(col, hazeColor, haze);

// At night the towns round the facility light the bottom of the sky, most
// toward the nearest one: the tree line stands against it in silhouette.
if (nightMix > 0.0) {
  float town = pow(max(dot(normalize(direction.xz + vec2(1e-5)), nightTown), 0.0), 3.0);
  col += nightGlow * nightMix * exp(-max(direction.y, 0.0) * 14.0) * (0.5 + 0.5 * town);
}

gl_FragColor = vec4(col, 1.0);
`;

function patch(source, search, replacement) {
  if (!source.includes(search)) throw new Error('Sky shader chunk not found: ' + search);
  return source.replace(search, replacement);
}

export class SkyDome {
  constructor(scene) {
    this.mesh = new Sky();
    this.mesh.scale.setScalar(2400);
    this.mesh.frustumCulled = false;
    // Drawn after the opaque scene, not first: the dome sits on the far plane
    // and is depth tested, so it shades only the pixels nothing else covered
    // (a fifth of a game-camera frame instead of all of it). The turf goes at
    // 1; the grass tufts (4) do not write depth and must come after it.
    this.mesh.renderOrder = 3;
    this.mesh.name = 'sky';
    const material = this.mesh.material;
    this.uniforms = material.uniforms;
    Object.assign(this.uniforms, {
      skyGain: { value: 0.5 },
      skySaturation: { value: 1 },
      cloudMap: { value: noiseTexture(256, 4242, 6, 6) },
      cloudOffset: { value: new THREE.Vector2(0.13, 0.41) },
      cloudCoverage: { value: 0.55 },
      cloudSoftness: { value: 0.22 },
      cloudOpacity: { value: 0.9 },
      cloudLit: { value: new THREE.Color(1, 1, 1) },
      cloudShade: { value: new THREE.Color(0.6, 0.62, 0.66) },
      nightMix: { value: 0 },
      nightZenith: { value: new THREE.Color('#02050b') },
      nightHorizon: { value: new THREE.Color('#1b2433') },
      // Warm sodium and white LED light of the towns, and the way to the nearest (scene x, z).
      nightGlow: { value: new THREE.Color(0.06, 0.038, 0.024) },
      nightTown: { value: new THREE.Vector2(0.6, -0.8) },
      hazeColor: { value: new THREE.Color('#c8d4dc') },
      hazeHeight: { value: 0.08 },
    });
    let fragment = EXTRA_UNIFORMS + material.fragmentShader;
    fragment = patch(fragment, 'gl_FragColor = vec4( retColor, 1.0 );', COMPOSE);
    material.fragmentShader = fragment;
    scene.add(this.mesh);
    this.sunDirection = new THREE.Vector3(0, 1, 0);
    this.wind = new THREE.Vector2(0.0022, 0.0009);
  }

  // Elevation and compass azimuth in degrees (0 = north = downfield = scene -z).
  setSun(elevation, azimuth) {
    const el = THREE.MathUtils.degToRad(elevation), az = THREE.MathUtils.degToRad(azimuth);
    this.sunDirection.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();
    this.uniforms.sunPosition.value.copy(this.sunDirection);
  }

  apply(preset) {
    const u = this.uniforms, s = preset.sky;
    u.turbidity.value = s.turbidity;
    u.rayleigh.value = s.rayleigh;
    u.mieCoefficient.value = s.mieCoefficient;
    u.mieDirectionalG.value = s.mieDirectionalG;
    u.skyGain.value = s.gain;
    u.skySaturation.value = s.saturation ?? 1;
    u.cloudCoverage.value = s.cloudCoverage;
    u.cloudSoftness.value = s.cloudSoftness;
    u.cloudOpacity.value = s.cloudOpacity;
    u.cloudLit.value.set(s.cloudLit).multiplyScalar(s.cloudBrightness);
    u.cloudShade.value.set(s.cloudShade).multiplyScalar(s.cloudBrightness);
    u.nightMix.value = s.night ? 1 : 0;
    u.hazeColor.value.set(preset.fog);
    u.hazeHeight.value = s.hazeHeight;
    this.setSun(preset.sun.elevation, preset.sun.azimuth);
  }

  update(dt) {
    this.uniforms.cloudOffset.value.addScaledVector(this.wind, dt);
  }

  // A second mesh sharing the sky material, for rendering environment maps.
  clone() {
    const copy = new THREE.Mesh(this.mesh.geometry, this.mesh.material);
    copy.scale.setScalar(100);
    copy.frustumCulled = false;
    return copy;
  }
}
