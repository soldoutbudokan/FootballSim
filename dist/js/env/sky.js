import * as THREE from '../../vendor/three.module.js';
import { noiseTexture } from './common.js';
import { HAZE_FORWARD, SKY, skyTable } from './atmos.js';

// The sky: a clear sky worked out from the scattering of sunlight in air and
// haze (env/atmos.js, a small table per lighting preset), clouds that were
// modelled and lit offline (scripts/bake-clouds.mjs, a panorama that turns
// with the sun, so they are lit from where it stands), the haze on the
// horizon that the scene's fog fades into, and at night stars and the glow of
// the towns round about. One full-screen pass over what the scene leaves
// open: two table reads, one of the clouds and one of noise.

// As the pictures were baked: elevation = 90 degrees x v^(1 / CURVE), v 1 at the top.
const CLOUD_CURVE = 0.6;

const VERTEX = /* glsl */`
varying vec3 vSkyRay;
void main() {
  vec4 at = modelMatrix * vec4(position, 1.0);
  vSkyRay = at.xyz - cameraPosition;
  gl_Position = projectionMatrix * viewMatrix * at;
  gl_Position.z = gl_Position.w;   // on the far plane
}
`;

// The sky in the direction `ray` (a unit vector), for the dome and for what
// mirrors it (env/glass.js). Reads SkyDome.uniforms.
export const SKY_PARS = /* glsl */`
uniform vec3 sunPosition;      // direction to the sun
uniform sampler2D skyAir;
uniform sampler2D skyHaze;
uniform float skyGain;
uniform vec3 skyDisc;          // the sun's own light
uniform sampler2D cloudMap;
uniform sampler2D cloudNoise;
uniform float cloudTurn;       // how far they have drifted, in turns
uniform float cloudAmount;
uniform vec3 cloudSun;
uniform vec3 cloudSky;
uniform float cloudDeep;       // how fast the sun's light falls off into a cloud: over 1, darker folds
uniform float cloudFar;        // one over the clouds' height over the depth of clear air
uniform float nightMix;
uniform vec3 nightZenith;
uniform vec3 nightHorizon;
uniform vec3 nightGlow;
uniform vec2 nightTown;
uniform vec3 hazeColor;
uniform float hazeHeight;
float skyHash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
vec3 skyLook(vec3 ray) {
  float up = max(ray.y, 0.0), rise = asin(min(up, 1.0)) / 1.5707963;   // 0..1, horizon to zenith
  // Round from the sun, -pi..pi.
  vec2 sunward = normalize(sunPosition.xz + vec2(1e-5)), level = ray.xz;
  float turn = atan(dot(level, vec2(-sunward.y, sunward.x)), dot(level, sunward));
  vec3 col = vec3(0.0);
  float toward = dot(ray, sunPosition);
  if (nightMix < 1.0) {
    vec2 at = vec2(abs(turn) / 3.14159265, sqrt(rise));
    at = (at * vec2(${(SKY.width - 1).toFixed(1)}, ${(SKY.height - 1).toFixed(1)}) + 0.5) / vec2(${SKY.width.toFixed(1)}, ${SKY.height.toFixed(1)});
    // The haze's glow round the sun, held down close in: a lens would clip it.
    float glow = 0.0596831 * ${(1 - HAZE_FORWARD ** 2).toFixed(4)} * 2.0 * (1.0 + toward * toward) / (${(2 + HAZE_FORWARD ** 2).toFixed(4)} * pow(max(${(1 + HAZE_FORWARD ** 2 + 0.006).toFixed(4)} - ${(2 * HAZE_FORWARD).toFixed(4)} * toward, 1e-4), 1.5));
    col = (texture2D(skyAir, at).rgb + texture2D(skyHaze, at).rgb * min(glow, 1.3)) * skyGain;
    col += skyDisc * smoothstep(0.99994, 0.99997, toward);
  }
  // Night: a deep gradient and stars.
  if (nightMix > 0.0) {
    vec3 night = mix(nightHorizon, nightZenith, pow(up, 0.45));
    vec3 cell = floor(ray * 420.0);
    float star = step(0.9972, skyHash(cell)) * smoothstep(0.42, 0.0, length(fract(ray * 420.0) - 0.5));
    night += vec3(0.9, 0.95, 1.0) * star * 0.05 * smoothstep(0.08, 0.35, up);
    col = mix(col, night, nightMix);
  }
  // The clouds. Read without mip levels: the picture is always magnified, and
  // its ends meet behind the sun, where the derivatives jump.
  if (cloudAmount > 0.0 && ray.y > 0.0) {
    vec3 cloud = textureLod(cloudMap, vec2(turn / 6.2831853 + cloudTurn, 1.0 - pow(rise, ${CLOUD_CURVE.toFixed(2)})), 0.0).rgb;
    // Finer than the picture: wisps at the edges, a little grain in the body.
    float fine = textureLod(cloudNoise, vec2(turn * 5.0 + cloudTurn * 31.4, rise * 12.0), 0.0).r + 0.5 * textureLod(cloudNoise, vec2(turn * 13.0 + cloudTurn * 81.7, rise * 31.0), 0.0).r - 0.78;
    float cover = clamp(cloud.b + fine * 1.1 * cloud.b * (1.0 - cloud.b), 0.0, 1.0) * cloudAmount;
    vec3 lit = (pow(cloud.r, cloudDeep) * 1.6 * cloudSun + cloud.g * cloudSky) * (1.0 + 0.16 * fine);
    // Far off, low down, they sink into the haze.
    col = mix(col, mix(col, lit, exp(-cloudFar / max(up, 0.004))), cover);
  }
  // Horizon haze in the scene's fog colour, mixed in before tone mapping
  // exactly as the fog is mixed into distant geometry, so the horizon meets
  // the fogged hills at the same colour on every tier.
  col = mix(col, hazeColor, 1.0 - smoothstep(-0.02, hazeHeight, ray.y));
  // At night the towns round the facility light the bottom of the sky, most
  // toward the nearest one: the tree line stands against it in silhouette.
  if (nightMix > 0.0) {
    float town = pow(max(dot(normalize(ray.xz + vec2(1e-5)), nightTown), 0.0), 3.0);
    col += nightGlow * nightMix * exp(-up * 14.0) * (0.5 + 0.5 * town);
  }
  return col;
}
`;

const FRAGMENT = SKY_PARS + /* glsl */`
varying vec3 vSkyRay;
void main() {
  gl_FragColor = vec4(skyLook(normalize(vSkyRay)), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// The tables for a sun and an amount of haze, worked out once each.
const tables = new Map();
function skyTextures(elevation, haze) {
  const key = elevation + ':' + haze;
  if (!tables.has(key)) {
    const t = skyTable(elevation, haze), pack = source => {
      const data = new Uint16Array(t.width * t.height * 4);
      for (let i = 0; i < t.width * t.height; i++) {
        for (let c = 0; c < 3; c++) data[i * 4 + c] = THREE.DataUtils.toHalfFloat(source[i * 3 + c]);
        data[i * 4 + 3] = THREE.DataUtils.toHalfFloat(1);
      }
      const texture = new THREE.DataTexture(data, t.width, t.height, THREE.RGBAFormat, THREE.HalfFloatType);
      texture.magFilter = texture.minFilter = THREE.LinearFilter;
      texture.needsUpdate = true;
      return texture;
    };
    tables.set(key, { air: pack(t.air), haze: pack(t.haze), sun: t.sun });
  }
  return tables.get(key);
}

export class SkyDome {
  constructor(scene, manager) {
    this.manager = manager;
    const blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    blank.needsUpdate = true;
    this.uniforms = {
      sunPosition: { value: new THREE.Vector3(0, 1, 0) },
      skyAir: { value: blank }, skyHaze: { value: blank }, skyGain: { value: 10 }, skyDisc: { value: new THREE.Color(0, 0, 0) },
      cloudMap: { value: blank }, cloudNoise: { value: noiseTexture(256, 4242, 6, 6) }, cloudTurn: { value: 0 }, cloudAmount: { value: 0 },
      cloudSun: { value: new THREE.Color(1, 1, 1) }, cloudSky: { value: new THREE.Color(0.5, 0.5, 0.5) }, cloudFar: { value: 0.05 }, cloudDeep: { value: 1 },
      nightMix: { value: 0 }, nightZenith: { value: new THREE.Color('#02050b') }, nightHorizon: { value: new THREE.Color('#1b2433') },
      // Warm sodium and white LED light of the towns, and the way to the nearest (scene x, z).
      nightGlow: { value: new THREE.Color(0.06, 0.038, 0.024) }, nightTown: { value: new THREE.Vector2(0.6, -0.8) },
      hazeColor: { value: new THREE.Color('#c8d4dc') }, hazeHeight: { value: 0.08 },
    };
    const material = new THREE.ShaderMaterial({ name: 'sky', uniforms: this.uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, side: THREE.BackSide, depthWrite: false });
    this.mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
    this.mesh.scale.setScalar(2400);
    this.mesh.frustumCulled = false;
    // Drawn after the opaque scene, not first: the dome sits on the far plane
    // and is depth tested, so it shades only the pixels nothing else covered
    // (a fifth of a game-camera frame instead of all of it). The turf goes at
    // 1; the grass tufts (4) do not write depth and must come after it.
    this.mesh.renderOrder = 3;
    this.mesh.name = 'sky';
    scene.add(this.mesh);
    this.sunDirection = new THREE.Vector3(0, 1, 0);
    this.pictures = new Map();
    this.wind = 1 / 21600;   // turns a second: a degree a minute
    this.onClouds = null;    // called when a picture has arrived
  }

  // Elevation and compass azimuth in degrees (0 = north = downfield = scene -z).
  setSun(elevation, azimuth) {
    const el = THREE.MathUtils.degToRad(elevation), az = THREE.MathUtils.degToRad(azimuth);
    this.sunDirection.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();
    this.uniforms.sunPosition.value.copy(this.sunDirection);
  }

  // The cloud picture `name`, loaded when it is first wanted. The first load
  // is part of the game's (its manager); a later one fades in.
  clouds(name) {
    let picture = this.pictures.get(name);
    if (!picture) {
      picture = { ready: false, texture: null };
      this.pictures.set(name, picture);
      if (typeof document !== 'undefined' && document.createElementNS) {
        const first = this.pictures.size === 1;
        picture.texture = new THREE.TextureLoader(first ? this.manager : undefined).load(`./art/clouds-${name}.png`, () => {
          picture.ready = true;
          if (this.wanted === name) { this.uniforms.cloudMap.value = picture.texture; this.fade = first ? 1 : 0; this.uniforms.cloudAmount.value = this.amount * this.fade; }
          this.onClouds?.(name);
        });
        Object.assign(picture.texture, { flipY: false, wrapS: THREE.RepeatWrapping, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false, colorSpace: THREE.NoColorSpace });
      }
    }
    return picture;
  }

  apply(preset) {
    const u = this.uniforms, s = preset.sky;
    const { air, haze, sun } = skyTextures(s.elevation ?? preset.sun.elevation, s.haze);
    u.skyAir.value = air; u.skyHaze.value = haze;
    u.skyGain.value = s.gain;
    u.skyDisc.value.setRGB(...sun).multiplyScalar(s.night ? 0 : s.disc ?? 60);
    u.cloudSun.value.set(s.cloudSun[0]).multiplyScalar(s.cloudSun[1]);
    u.cloudSky.value.set(s.cloudSky[0]).multiplyScalar(s.cloudSky[1]);
    u.cloudFar.value = s.cloudFar;
    u.cloudDeep.value = s.cloudDeep ?? 1;
    u.nightMix.value = s.night ? 1 : 0;
    u.hazeColor.value.set(preset.fog);
    u.hazeHeight.value = s.hazeHeight;
    this.setSun(preset.sun.elevation, preset.sun.azimuth);
    this.amount = s.clouds[1];
    this.wanted = s.clouds[0];
    const picture = this.clouds(this.wanted);
    this.fade = picture.ready ? 1 : 0;
    if (picture.ready) u.cloudMap.value = picture.texture;
    u.cloudAmount.value = this.amount * this.fade;
  }

  update(dt) {
    const u = this.uniforms;
    u.cloudTurn.value = (u.cloudTurn.value + this.wind * dt) % 1;
    if (this.fade < 1 && this.pictures.get(this.wanted)?.ready) {
      this.fade = Math.min(1, this.fade + dt / 0.8);
      u.cloudAmount.value = this.amount * this.fade;
    }
  }

  // A second mesh sharing the sky material, for rendering environment maps.
  clone() {
    const copy = new THREE.Mesh(this.mesh.geometry, this.mesh.material);
    copy.scale.setScalar(200);
    copy.frustumCulled = false;
    return copy;
  }
}
