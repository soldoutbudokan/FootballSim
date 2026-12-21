import * as THREE from '../../vendor/three.module.js';
import { HDRLoader } from '../../vendor/HDRLoader.js';
import { setBowlSun } from './bowl.js';

// Lighting presets. Sun azimuth is a compass bearing (0 = north = downfield,
// 90 = east = the second field). Colours are sRGB hex. Intensities are in
// three.js physical units (directional: lux-like irradiance; spot: candela).
// `fogDensity` is the haze extinction per yard at ground level (see
// atmosphere.js). `grade` is the look the post-processing pipeline applies
// after tone mapping (post.js): contrast and saturation (1 = unchanged), the
// tints multiplied into shadows and highlights, vignette and grain amounts,
// bloom strength and how much of the ambient occlusion is applied.
// `athletes` is the light the players get on top of the scene's (see
// athletes/skin.js): sky fill from above, the bounce off the grass from
// below and a rim along their edges, each [colour, strength], and
// `backRim`, how strongly a light behind a player outlines him.
// `fillScale` dims the directional light where it is only a fill (the
// stadium at night), so that both venues keep the same sun.
export const PRESETS = {
  day: {
    sun: { elevation: 38, azimuth: 276, color: '#fff0da', intensity: 4.3 },
    hemisphere: { sky: '#c6daf5', ground: '#55603a', intensity: 0.25 },
    athletes: { fill: ['#cfe0f7', 1.0], bounce: ['#9aae6c', 0.55], rim: ['#fff4e0', 0.3], backRim: 0.25 },
    environment: { source: 'hdr', intensity: 0.45 },
    exposure: 0.8,
    fog: '#a3bedd', fogDensity: 0.0007,
    grade: { contrast: 1.2, saturation: 1, vibrance: 0.18, shadows: '#eef3ff', highlights: '#fff8ee', vignette: 0.2, grain: 0.012, bloom: 0.14, ao: 1, sharpen: 0.55, streak: 0.08, streakTint: '#cfe0ff' },
    sky: {
      turbidity: 2.0, rayleigh: 3.0, mieCoefficient: 0.0022, mieDirectionalG: 0.8, gain: 0.29, saturation: 1.95,
      cloudCoverage: 0.59, cloudSoftness: 0.19, cloudOpacity: 0.9, cloudLit: '#ffffff', cloudShade: '#a4adb8',
      cloudBrightness: 1.35, hazeHeight: 0.05, night: false,
    },
    poles: 0, windows: 0.45, lamps: 0,
  },
  sunset: {
    // Golden hour: a low, deep orange sun with long shadows, a dimmer cool
    // fill from the darkening sky, warm haze, lights coming on indoors.
    sun: { elevation: 9, azimuth: 292, color: '#ff9a4e', intensity: 4.4 },
    hemisphere: { sky: '#959ac0', ground: '#5a4230', intensity: 0.98 },
    athletes: { fill: ['#a7abd0', 0.5], bounce: ['#8a6a42', 0.35], rim: ['#ffb37a', 0.4], backRim: 0.5 },
    environment: { source: 'sky', intensity: 0.8 },
    exposure: 1.12,
    fog: '#c98d5e', fogDensity: 0.0011,
    grade: { contrast: 1.18, saturation: 1.02, vibrance: 0.2, shadows: '#e9eeff', highlights: '#fff2e0', vignette: 0.26, grain: 0.014, bloom: 0.2, ao: 0.9, sharpen: 0.5, streak: 0.16, streakTint: '#ffd2a0' },
    sky: {
      turbidity: 8, rayleigh: 3.2, mieCoefficient: 0.008, mieDirectionalG: 0.88, gain: 0.4, saturation: 1.35,
      cloudCoverage: 0.58, cloudSoftness: 0.24, cloudOpacity: 0.85, cloudLit: '#ff9e62', cloudShade: '#5b4b60',
      cloudBrightness: 1.0, hazeHeight: 0.07, night: false,
    },
    poles: 0, windows: 0.7, lamps: 0.3,
  },
  night: {
    // The four pole banks (spot lights) do the lighting and cast the shadows;
    // the directional light is only a dim, shadowless fill for the stretch
    // between their pools.
    sun: { elevation: 52, azimuth: 300, color: '#e4ecff', intensity: 0.42, skyElevation: -9 },
    hemisphere: { sky: '#2b3c5c', ground: '#0b100a', intensity: 0.45 },
    athletes: { fill: ['#5b6f96', 0.45], bounce: ['#38482c', 0.35], rim: ['#dfe8ff', 0.16], backRim: 0.35 },
    environment: { source: 'sky', intensity: 1.0 },
    exposure: 1.28,
    fog: '#18222f', fogDensity: 0.0016,
    grade: { contrast: 1.2, saturation: 0.98, vibrance: 0.2, shadows: '#e4ecff', highlights: '#fffdf6', vignette: 0.3, grain: 0.02, bloom: 0.24, ao: 1, sharpen: 0.5, streak: 0.3, streakTint: '#b9d0ff' },
    sky: {
      turbidity: 2, rayleigh: 1, mieCoefficient: 0.005, mieDirectionalG: 0.8, gain: 0.3,
      cloudCoverage: 0.6, cloudSoftness: 0.3, cloudOpacity: 0.7, cloudLit: '#3a4252', cloudShade: '#171c25',
      cloudBrightness: 0.06, hazeHeight: 0.1, night: true,
    },
    poles: 6000, windows: 1.0, lamps: 1,
  },
};

// The same three times of day in the stadium: what differs from the facility.
// The roof shades part of the field by day and all of it at golden hour, when
// the floodlights are already on; the lamps hang twice as far from the play
// as the facility's poles, so they are that much stronger. `stadium` is what
// the house itself takes from the preset (env/stadium.js): the lamps' spill
// on the crowd, how often cameras flash, how bright the boards and the
// suites are.
const STADIUM_LIGHT = {
  day: {
    // The sunlit stands and grass light what the roof shades: more comes
    // from all round than on an open field.
    hemisphere: { sky: '#c6daf5', ground: '#55603a', intensity: 0.4 },
    environment: { source: 'sky', intensity: 0.7 },
    fogDensity: 0.001,
    stadium: { spill: '#8e96a6', flashes: 0, signs: 1.15, suites: 0.07, bounce: 0.15 },
  },
  sunset: {
    hemisphere: { sky: '#959ac0', ground: '#4a4034', intensity: 0.8 },
    environment: { source: 'sky', intensity: 0.85 },
    exposure: 1.05, poles: 7500, lamps: 1, turfReflection: 0.7,
    stadium: { spill: '#9aa0ad', flashes: 0.35, signs: 1.25, suites: 0.5, bounce: 0.05 },
  },
  night: {
    // A bright field under a dark bowl: the lamps light the grass about as
    // brightly as the afternoon sun does, the stands and the roof fall away
    // into the dark above it, and the sky is black. The moon is only a trace
    // of fill, and the lenses burn above the bloom threshold.
    exposure: 1.1, poles: 15000, turfReflection: 0.45, fillScale: 0.25, lamps: 1.35,
    hemisphere: { sky: '#1d2a44', ground: '#1a2414', intensity: 0.3 },
    // The air in a lit bowl glows a little, without lifting the far stands into a daytime haze.
    fog: '#1b2331', fogDensity: 0.0012,
    // Under a full ring of lamps the grass is a rich green, not moonlit.
    grade: { ...PRESETS.night.grade, saturation: 1.05, vibrance: 0.3 },
    // The players are lit from below by the bright grass and hardly at all
    // by the black sky; the banks behind them outline them.
    athletes: { fill: ['#5b6f96', 0.2], bounce: ['#55764a', 0.6], rim: ['#e8eeff', 0.35], backRim: 0.35 },
    stadium: { spill: '#8a92a4', flashes: 1, signs: 1.35, suites: 0.9 },
  },
};
export const STADIUM_PRESETS = Object.fromEntries(Object.entries(PRESETS).map(([id, p]) => [id, { ...p, ...STADIUM_LIGHT[id] }]));

export function presetFor(mode, venue = 'facility') {
  const presets = venue === 'stadium' ? STADIUM_PRESETS : PRESETS;
  return presets[mode] || presets.day;
}

// three.js's soft shadow filter (PCFSoftShadowMap) reads 16 depth compares
// per pixel for every light that casts, on the turf, the tufts and the
// bodies alike. Most of those pixels are wholly lit or wholly in shadow, and
// six of the 16, spread over the filter's 4x4 footprint (its corners and its
// inner diagonal), already say so. The other ten are read only where the six
// disagree, in a penumbra, and there the result is the full filter's.
const PCF_SOFT = '#elif defined( SHADOWMAP_TYPE_PCF_SOFT )', PCF_SOFT_END = '#elif defined( SHADOWMAP_TYPE_VSM )';
const PCF_SOFT_EARLY_OUT = /* glsl */`${PCF_SOFT}
			vec2 texelSize = vec2( 1.0 ) / shadowMapSize;
			float dx = texelSize.x;
			float dy = texelSize.y;
			vec2 uv = shadowCoord.xy;
			vec2 f = fract( uv * shadowMapSize + 0.5 );
			uv -= f * texelSize;
			float c00 = texture2DCompare( shadowMap, uv + vec2( -dx, -dy ), shadowCoord.z );
			float c30 = texture2DCompare( shadowMap, uv + vec2( 2.0 * dx, -dy ), shadowCoord.z );
			float c03 = texture2DCompare( shadowMap, uv + vec2( -dx, 2.0 * dy ), shadowCoord.z );
			float c33 = texture2DCompare( shadowMap, uv + vec2( 2.0 * dx, 2.0 * dy ), shadowCoord.z );
			float c11 = texture2DCompare( shadowMap, uv, shadowCoord.z );
			float c22 = texture2DCompare( shadowMap, uv + texelSize, shadowCoord.z );
			float six = c00 + c30 + c03 + c33 + c11 + c22;
			if ( six < 0.5 || six > 5.5 ) shadow = six / 6.0;
			else shadow = (
				c11 + c22 +
				texture2DCompare( shadowMap, uv + vec2( dx, 0.0 ), shadowCoord.z ) +
				texture2DCompare( shadowMap, uv + vec2( 0.0, dy ), shadowCoord.z ) +
				mix( texture2DCompare( shadowMap, uv + vec2( -dx, 0.0 ), shadowCoord.z ),
					 texture2DCompare( shadowMap, uv + vec2( 2.0 * dx, 0.0 ), shadowCoord.z ), f.x ) +
				mix( texture2DCompare( shadowMap, uv + vec2( -dx, dy ), shadowCoord.z ),
					 texture2DCompare( shadowMap, uv + vec2( 2.0 * dx, dy ), shadowCoord.z ), f.x ) +
				mix( texture2DCompare( shadowMap, uv + vec2( 0.0, -dy ), shadowCoord.z ),
					 texture2DCompare( shadowMap, uv + vec2( 0.0, 2.0 * dy ), shadowCoord.z ), f.y ) +
				mix( texture2DCompare( shadowMap, uv + vec2( dx, -dy ), shadowCoord.z ),
					 texture2DCompare( shadowMap, uv + vec2( dx, 2.0 * dy ), shadowCoord.z ), f.y ) +
				mix( mix( c00, c30, f.x ), mix( c03, c33, f.x ), f.y )
			) * ( 1.0 / 9.0 );
		`;

// Patches the shader chunk once, before anything is compiled (and again
// harmlessly if the module is loaded twice). Throws if three.js changed it.
export function patchShadowFilter(chunks = THREE.ShaderChunk) {
  const source = chunks.shadowmap_pars_fragment;
  const start = source.indexOf(PCF_SOFT), end = source.indexOf(PCF_SOFT_END);
  if (start < 0 || end < start || source.indexOf(PCF_SOFT, start + 1) >= 0) throw new Error('Shadow chunk not found: ' + PCF_SOFT);
  chunks.shadowmap_pars_fragment = source.slice(0, start) + PCF_SOFT_EARLY_OUT + source.slice(end);
}
patchShadowFilter();

// A light that stops casting gives its shadow map back (on Ultra the sun's is
// 4096 x 4096); three.js makes a new one if it casts again.
function dropShadowMap(light) {
  light.shadow.map?.dispose();
  light.shadow.map = null;
}

const SHADOW_SIZE = 48;   // yards covered by the sun's shadow map during play
const FIELD_UNDER_LAMPS = new THREE.Color(0.034, 0.092, 0.012);   // linear radiance of the turf under the lamps
const LAMP_RING = 48;     // lamp clusters round the stadium's roof edge in its environment map
const POLE_CONE = 41;     // half-angle in degrees of each pole bank's beam
const UP = new THREE.Vector3(0, 1, 0);
const TMP_RIGHT = new THREE.Vector3(), TMP_UP = new THREE.Vector3();

// Spot-light shadow aimed at the action instead of down the cone axis, so the
// dominant pole bank's shadow map spends its texels on the play (the same
// ~48 yd area the sun's frustum covers by day). The light itself, its cone and
// its pool on the grass are unchanged. (three.js does not export
// SpotLightShadow, so the instance's updateMatrices is wrapped.)
function aimShadowAtAction(spot) {
  const shadow = spot.shadow, base = shadow.updateMatrices.bind(shadow);
  shadow.aim = new THREE.Object3D();
  shadow.coverRadius = SHADOW_SIZE / 2;   // yards around the aim point
  shadow.updateMatrices = light => {
    const distance = light.position.distanceTo(shadow.aim.position);
    shadow.focus = Math.min(1.5, Math.atan(shadow.coverRadius / Math.max(1, distance)) / light.angle);
    shadow.aim.updateMatrixWorld();
    const target = light.target;
    light.target = shadow.aim;
    base(light);
    light.target = target;
  };
}

export class Lighting {
  constructor(scene, renderer, sky, assetManager) {
    this.scene = scene;
    this.renderer = renderer;
    this.sky = sky;
    this.mode = 'day';
    this.venue = 'facility';
    this.preset = PRESETS.day;

    this.hemisphere = new THREE.HemisphereLight('#ffffff', '#445533', 0.7);
    scene.add(this.hemisphere);

    this.sun = new THREE.DirectionalLight('#ffffff', 3);
    this.sun.castShadow = true;
    const shadow = this.sun.shadow;
    shadow.mapSize.set(1024, 1024);
    shadow.camera.near = 1;
    shadow.camera.far = 260;
    shadow.bias = -0.0004;
    shadow.normalBias = 0.025;
    scene.add(this.sun, this.sun.target);
    this.sunDirection = new THREE.Vector3(0, 1, 0);
    this.focus = new THREE.Vector3(0, 0, -35);
    this.spots = [];
    this.casters = [];             // the pole lights that cast shadows at night
    this.poleShadows = 1;          // how many of them (the nearest to the play)
    this.shadowsEnabled = true;
    this.setShadowSize(SHADOW_SIZE);
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.generated = new Map();
    this.hdr = null;
    new HDRLoader(assetManager).load('./assets/noon_grass_1k.hdr', texture => {
      texture.mapping = THREE.EquirectangularReflectionMapping;
      this.hdr = texture;
      if (this.preset.environment.source === 'hdr') this.applyEnvironment();
    });
    scene.fog = new THREE.FogExp2('#c9d6df', 0.0017);
  }

  // Pole lights: `heads` are {position, aim} in scene coordinates.
  addPoleLights(heads) {
    for (const head of heads) {
      const spot = new THREE.SpotLight('#eef3ff', 0, 0, THREE.MathUtils.degToRad(POLE_CONE), 0.7, 2);
      spot.position.copy(head.position);
      spot.target.position.copy(head.aim);
      spot.visible = false;
      aimShadowAtAction(spot);
      spot.shadow.camera.near = 6;
      spot.shadow.camera.far = 160;
      spot.shadow.bias = -0.0003;
      spot.shadow.normalBias = 0.03;
      spot.shadow.mapSize.copy(this.sun.shadow.mapSize);
      this.scene.add(spot, spot.target);
      this.spots.push(spot);
    }
  }

  // Moves the lamps to another venue's banks.
  setPoleHeads(heads) {
    heads.forEach((head, i) => {
      const spot = this.spots[i];
      if (!spot) return;
      spot.position.copy(head.position);
      spot.target.position.copy(head.aim);
      spot.target.updateMatrixWorld();
    });
  }

  // By day the sun casts the shadows. At night the pole banks nearest the
  // play do: one on Balanced, two from High up, so every player throws the
  // crossed pair of shadows that says "under the lights". None on the
  // performance tier.
  updateShadowCasters() {
    const night = this.preset.poles > 0;
    this.sun.castShadow = this.shadowsEnabled && !night;
    for (const spot of this.spots) spot.castShadow = this.shadowsEnabled && night && this.casters.includes(spot);
    for (const light of [this.sun, ...this.spots]) if (!light.castShadow) dropShadowMap(light);
  }

  // The pole lights nearest a scene-space point (re-chosen only between reps).
  chooseDominant(point) {
    const distance = spot => Math.hypot(spot.position.x - point.x, spot.position.z - point.z);
    this.casters = [...this.spots].sort((a, b) => distance(a) - distance(b)).slice(0, this.poleShadows);
    this.updateShadowCasters();
  }

  get dominant() { return this.casters[0] || null; }

  setPreset(mode, venue = this.venue) {
    this.mode = PRESETS[mode] ? mode : 'day';
    this.venue = venue === 'stadium' ? 'stadium' : 'facility';
    const p = this.preset = presetFor(this.mode, this.venue);
    this.sky.apply(p);
    if (p.sun.skyElevation !== undefined) this.sky.setSun(p.sun.skyElevation, p.sun.azimuth);
    const el = THREE.MathUtils.degToRad(p.sun.elevation), az = THREE.MathUtils.degToRad(p.sun.azimuth);
    this.sunDirection.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();
    this.sun.color.set(p.sun.color);
    this.sun.intensity = p.sun.intensity * (p.fillScale ?? 1);
    // The bowl shades the real sun only: at night the directional light is a fill.
    setBowlSun(this.sunDirection, this.venue === 'stadium' && !p.sky.night, p.stadium?.bounce);
    this.hemisphere.color.set(p.hemisphere.sky);
    this.hemisphere.groundColor.set(p.hemisphere.ground);
    this.hemisphere.intensity = p.hemisphere.intensity;
    this.scene.fog.color.set(p.fog);
    this.scene.fog.density = p.fogDensity;
    this.renderer.toneMappingExposure = p.exposure;
    for (const spot of this.spots) {
      spot.visible = p.poles > 0;
      spot.intensity = p.poles;
    }
    this.applyEnvironment();
    this.followFocus(this.focus, true);
  }

  applyEnvironment() {
    const p = this.preset;
    let texture = null;
    if (p.environment.source === 'hdr') texture = this.hdr;
    else texture = this.generatedEnvironment(this.mode, this.venue);
    this.scene.environment = texture;
    this.scene.environmentIntensity = p.environment.intensity;
    this.onEnvironment?.(texture, p);
  }

  // Pre-filtered environment rendered from the sky itself (plus a ground
  // hemisphere and, at night, the four light banks) so reflections match. In
  // the stadium the stands and the roof ring close the horizon, which is what
  // a helmet there mirrors. With the lamps on, the ground is the lit field,
  // the largest bright surface in the bowl, and the stadium's roof edge is a
  // ring of lamps: a helmet carries a string of small highlights round its
  // crown and the green field in its lower half, and everything takes a
  // little green light from below.
  generatedEnvironment(mode, venue = 'facility') {
    const key = venue + ':' + mode;
    if (this.generated.has(key)) return this.generated.get(key);
    const envScene = new THREE.Scene();
    envScene.add(this.sky.clone());
    const p = presetFor(mode, venue), stadium = venue === 'stadium';
    if (stadium) {
      const level = mode === 'night' ? 0.1 : mode === 'sunset' ? 0.3 : 0.55;
      const stands = new THREE.Mesh(
        new THREE.CylinderGeometry(78, 46, 23, 48, 1, true),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(0.2, 0.23, 0.29).multiplyScalar(level * 2), side: THREE.BackSide }));
      stands.position.y = 10;
      const roof = new THREE.Mesh(
        new THREE.RingGeometry(56, 84, 48).rotateX(Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(0.6, 0.62, 0.66).multiplyScalar(level), side: THREE.DoubleSide }));
      roof.position.y = 24;
      envScene.add(stands, roof);
    }
    // Lit turf: its albedo times the lamps' irradiance (about 3) over pi; the
    // practice field's pools are about half as bright.
    const lit = p.poles > 0 && mode === 'night';
    const groundColor = lit ? FIELD_UNDER_LAMPS.clone().multiplyScalar(stadium ? 1 : 0.5) : new THREE.Color(p.hemisphere.ground).multiplyScalar(mode === 'night' ? 0.25 : 0.9);
    const ground = new THREE.Mesh(new THREE.CircleGeometry(90, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: groundColor }));
    ground.position.y = -1.5;
    envScene.add(ground);
    if (p.poles > 0) {
      const lamp = new THREE.MeshBasicMaterial({ color: new THREE.Color(14, 14, 15) });
      for (const spot of this.spots) {
        const panel = new THREE.Mesh(stadium ? new THREE.PlaneGeometry(8, 3) : new THREE.PlaneGeometry(4, 2), lamp);
        const dir = spot.position.clone().sub(spot.target.position).normalize();
        panel.position.copy(dir.multiplyScalar(60));
        panel.lookAt(0, 0, 0);
        envScene.add(panel);
      }
      // The ring under the roof's inner edge: a lamp cluster every 7.5
      // degrees, with dark gaps between them.
      if (stadium) {
        const ring = new THREE.InstancedMesh(new THREE.PlaneGeometry(2.6, 0.8), lamp, LAMP_RING);
        const o = new THREE.Object3D();
        for (let i = 0; i < LAMP_RING; i++) {
          const a = (i + 0.5) / LAMP_RING * Math.PI * 2;
          o.position.set(Math.sin(a) * 55.5, 23.4, Math.cos(a) * 55.5);
          o.lookAt(0, 0, 0);
          o.updateMatrix();
          ring.setMatrixAt(i, o.matrix);
        }
        envScene.add(ring);
      }
    }
    const target = this.pmrem.fromScene(envScene, 0.02, 0.5, 600);
    this.generated.set(key, target.texture);
    return target.texture;
  }

  setQuality(profile) {
    const enabled = profile.shadow > 0;
    this.shadowsEnabled = enabled;
    const poleShadows = profile.shadow >= 2048 ? 2 : 1;
    if (poleShadows !== this.poleShadows) {
      this.poleShadows = poleShadows;
      this.chooseDominant(this.focus);
    }
    this.renderer.shadowMap.enabled = enabled;
    if (enabled) {
      // A lamp bank is yards wide, so its shadow is soft: past 2048 texels a
      // spot map only costs memory.
      for (const light of [this.sun, ...this.spots]) {
        const size = light === this.sun ? profile.shadow : Math.min(2048, profile.shadow);
        if (light.shadow.mapSize.x === size) continue;
        light.shadow.mapSize.set(size, size);
        dropShadowMap(light);
      }
    }
    this.updateShadowCasters();
  }

  // Width in yards of the square area the shadow map covers.
  setShadowSize(size) {
    if (this.shadowSize === size) return;
    this.shadowSize = size;
    const camera = this.sun.shadow.camera;
    camera.left = camera.bottom = -size / 2;
    camera.right = camera.top = size / 2;
    camera.updateProjectionMatrix();
    for (const spot of this.spots) spot.shadow.coverRadius = size / 2;
  }

  // Keeps the tight shadow frustum centred on the action. The centre snaps to
  // whole shadow texels in light space so edges do not shimmer as it moves.
  followFocus(point, immediate = false) {
    this.focus.copy(point);
    const d = this.sunDirection;
    const right = TMP_RIGHT.crossVectors(UP, d).normalize();
    const up = TMP_UP.crossVectors(d, right);
    const texel = this.shadowSize / this.sun.shadow.mapSize.x;
    const a = Math.round(point.dot(right) / texel) * texel;
    const b = Math.round(point.dot(up) / texel) * texel;
    const c = point.dot(d);
    const snapped = right.multiplyScalar(a).addScaledVector(up, b).addScaledVector(d, c);
    this.sun.target.position.copy(snapped);
    this.sun.position.copy(snapped).addScaledVector(d, 120);
    this.sun.target.updateMatrixWorld();
    this.sun.updateMatrixWorld();
    for (const spot of this.spots) spot.shadow.aim.position.copy(point);
    if (immediate) this.chooseDominant(point);
  }
}
