import * as THREE from '../../vendor/three.module.js';
import { HDRLoader } from '../../vendor/HDRLoader.js';
import { setBowlSun } from './bowl.js';
import { sceneZ } from './common.js';
import { LAYOUT } from './facility.js';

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
// `air` is how much of the light the haze itself throws at the lens, per yard
// (the post pipeline's lit air: sun shafts and lamp beams).
// `leaves` is the whole sky's light on the trees [colour, strength]
// (env/trees.js); the sun's they take from `sun`.
// `fillScale` dims the directional light where it is only a fill (the
// stadium at night), so that both venues keep the same sun.
export const PRESETS = {
  day: {
    sun: { elevation: 38, azimuth: 276, color: '#fff1dc', intensity: 4.6 },
    hemisphere: { sky: '#c6daf5', ground: '#55603a', intensity: 0.25 },
    athletes: { fill: ['#cfe0f7', 1.0], bounce: ['#98a07a', 0.5], rim: ['#fff4e0', 0.3], backRim: 0.25 },
    environment: { source: 'hdr', intensity: 0.45 },
    exposure: 0.79,
    fog: '#a9c3df', fogDensity: 0.00028,
    // white: the exposed level the tone curve carries to display white;
    // local: how strongly the local exposure pulls each neighbourhood toward
    // key, the exposed luminance of the field; ghost: the lens ghosts and
    // halo the lamps throw (post.js). Saturation and vibrance stand in for
    // what the old per-channel contrast curve added: the broadcast curve's
    // contrast works on luminance and leaves colours as they are.
    grade: { white: 2.3, local: 0.2, key: 0.17, contrast: 1.21, saturation: 1.02, vibrance: 0.14, shadows: '#eef3ff', highlights: '#fff8ee', vignette: 0.2, grain: 0.012, bloom: 0.14, ao: 1, sharpen: 0.7, streak: 0.08, streakTint: '#cfe0ff', ghost: 0 },
    sky: {
      haze: 1.2, gain: 7.5, clouds: ['day', 1], cloudSun: ['#fff6e8', 1.2], cloudSky: ['#aebfd8', 0.66], cloudFar: 0.042,
      hazeHeight: 0.035, night: false,
    },
    leaves: ['#b9d2f2', 1.5], air: { sun: 0.00018 },
    poles: 0, windows: 0.45, lamps: 0,
  },
  sunset: {
    // Golden hour: a low sun, as orange as nine degrees of air make it (redder,
    // the grass goes brown), with long shadows, a dimmer cool
    // fill from the darkening sky, warm haze, lights coming on indoors.
    sun: { elevation: 14, azimuth: 292, color: '#ffcf9e', intensity: 4.2 },
    hemisphere: { sky: '#8a9cda', ground: '#5a4a3c', intensity: 1.6 },
    athletes: { fill: ['#a7abd0', 0.5], bounce: ['#8a6a42', 0.35], rim: ['#ffb37a', 0.4], backRim: 0.5 },
    environment: { source: 'sky', intensity: 0.8 },
    exposure: 1.25,
    fog: '#c9a184', fogDensity: 0.0003,
    grade: { white: 3, local: 0.15, key: 0.062, contrast: 1.18, saturation: 1.0, vibrance: 0.14, shadows: '#e2e9ff', highlights: '#fff6ea', vignette: 0.26, grain: 0.014, bloom: 0.2, ao: 0.9, sharpen: 0.65, streak: 0.16, streakTint: '#ffd2a0', ghost: 0.03 },
    // The sky's colours are those of a sun a little lower than the one that lights the field.
    sky: {
      elevation: 4, haze: 2.2, gain: 9, clouds: ['low', 0.95], cloudSun: ['#ffa568', 1.05], cloudSky: ['#747ba3', 0.42], cloudFar: 0.03, cloudDeep: 2,
      hazeHeight: 0.045, night: false,
    },
    leaves: ['#a9a7c4', 1.1], air: { sun: 0.0003 },
    poles: 0, windows: 0.7, lamps: 0.3,
  },
  night: {
    // The four pole banks (spot lights) do the lighting, and each throws its
    // own shadow of every player (from the players' limbs, env/floodshadow.js);
    // the directional light is only a dim, shadowless fill for the stretch
    // between their pools.
    sun: { elevation: 52, azimuth: 300, color: '#e4ecff', intensity: 0.6, skyElevation: -9 },
    hemisphere: { sky: '#26344f', ground: '#141b10', intensity: 0.3 },
    athletes: { fill: ['#5b6f96', 0.45], bounce: ['#38482c', 0.35], rim: ['#dfe8ff', 0.16], backRim: 0.35 },
    environment: { source: 'sky', intensity: 1.0 },
    exposure: 1.12,
    // Dark air: a veil of it over the field took all the blacks out.
    fog: '#141c28', fogDensity: 0.0007,
    grade: { white: 4, local: 0, key: 0.17, contrast: 1.28, saturation: 1, vibrance: 0.2, shadows: '#e4ecff', highlights: '#fffdf6', vignette: 0.3, grain: 0.02, bloom: 0.24, ao: 1, sharpen: 0.65, streak: 0.3, streakTint: '#b9d0ff', ghost: 0.06 },
    sky: {
      haze: 1.2, gain: 0, clouds: ['low', 0.6], cloudSun: ['#000000', 0], cloudSky: ['#2a3140', 0.12], cloudFar: 0.03,
      hazeHeight: 0.1, night: true,
    },
    leaves: ['#5b6f96', 0.05], air: { lamp: 0.0011 },
    // Wide, soft pools that run into one another down the field.
    poles: 8200, cone: [52, 1], lampColor: '#fff9ee', windows: 1.0, lamps: 1,
  },
};

// The same three times of day in the stadium: what differs from the facility.
// The roof shades part of the field by day and its north end at golden hour,
// when the floodlights are already on; the lamps hang twice as far from the play
// as the facility's poles, so they are that much stronger. `stadium` is what
// the house itself takes from the preset (env/stadium.js): the lamps' spill
// on the crowd, how often cameras flash, how bright the boards and the
// suites are.
const STADIUM_LIGHT = {
  day: {
    // The sunlit stands and grass light what the roof shades: more comes
    // from all round than on an open field.
    hemisphere: { sky: '#c6daf5', ground: '#6a6f58', intensity: 0.62 },
    athletes: { fill: ['#cfe0f7', 1.35], bounce: ['#98a07a', 0.6], rim: ['#fff4e0', 0.3], backRim: 0.25 },
    environment: { source: 'sky', intensity: 0.7 },
    // Clear air: the bowl closes the horizon, so there is nothing far away
    // to dissolve. Haze only veils the stands and lifts every dark in the
    // picture; there is just enough of it to set the far end back a little.
    fogDensity: 0.00014,
    exposure: 1.06,
    // Half the field and the west stand lie in the roof's shade, the upper deck in the sun.
    grade: { ...PRESETS.day.grade, white: 2.4, local: 0.26, key: 0.16, contrast: 1.17, saturation: 1.0, vibrance: 0.12 },
    air: { sun: 0.00013 },
    stadium: { spill: '#6f7683', flashes: 0, signs: 1.15, suites: 0.07, bounce: 0.15, field: '#2a2d27' },
  },
  sunset: {
    // The same sun as at the facility, but the bowl is turned so that it
    // sets over the north-north-west rim, still high enough (20 degrees) to
    // clear it: the south half of the field is in low warm sun, every player
    // there throws a long shadow back toward the camera, and the roof's
    // shadow edge crosses the field diagonally into the lamp-lit shade. At
    // the facility's 9 degrees the roof would shade the whole field. Higher,
    // the sun passes through less air and is less red.
    sun: { ...PRESETS.sunset.sun, elevation: 20, azimuth: 330, color: '#ffd3a4' },
    hemisphere: { sky: '#959ac0', ground: '#4a4034', intensity: 0.8 },
    environment: { source: 'sky', intensity: 0.85 },
    exposure: 1.05, poles: 7500, lamps: 1, turfReflection: 0.7,
    fogDensity: 0.0002,
    grade: { ...PRESETS.sunset.grade, contrast: 1.26, local: 0.2, key: 0.085, ghost: 0.04 },
    // The sunlit upper deck throws a little warm light into the shade.
    air: { sun: 0.0004, lamp: 0.0007 },
    stadium: { spill: '#7c818c', flashes: 0.35, signs: 1.25, suites: 0.5, bounce: 0.08, falloff: 0.6, field: '#4a5040' },
  },
  night: {
    // A bright field under a dark bowl: the lamps light the grass about as
    // brightly as the afternoon sun does, the stands and the roof fall away
    // into the dark above it, and the sky is black. The moon is only a trace
    // of fill, and the lenses burn above the bloom threshold. Without the
    // moon's fill and at the lower exposure the grass would lose a quarter
    // of its light with the bowl, so the banks are brighter (15000 before):
    // the field keeps its brightness, and only the stands and roof go dark.
    exposure: 1.1, poles: 18500, cone: null, lampColor: null, turfReflection: 0.45, fillScale: 0.18, lamps: 1.35,
    hemisphere: { sky: '#1d2a44', ground: '#1a2414', intensity: 0.3 },
    // The air in a lit bowl glows a very little; the darks stay dark.
    fog: '#1b2331', fogDensity: 0.0003,
    // Under a full ring of lamps the grass is a rich green, not moonlit.
    // The local exposure lifts the tiers and the roof's underside a little
    // toward the lit field, gently: the bowl stays dark above the grass.
    grade: { ...PRESETS.night.grade, contrast: 1.27, saturation: 1.03, vibrance: 0.16, local: 0.1, key: 0.13 },
    // The players are lit from below by the bright grass and hardly at all
    // by the black sky; the banks behind them outline them.
    athletes: { fill: ['#5b6f96', 0.2], bounce: ['#55764a', 0.6], rim: ['#e8eeff', 0.35], backRim: 0.35 },
    air: { lamp: 0.0014 },
    stadium: { spill: '#646b7a', flashes: 1, signs: 1.35, suites: 0.9, falloff: 1, field: '#8fa88a' },
  },
};
export const STADIUM_PRESETS = Object.fromEntries(Object.entries(PRESETS).map(([id, p]) => [id, { ...p, ...STADIUM_LIGHT[id] }]));

// The facility's open ground in scene coordinates (x0, z0, x1, z1): the tree
// belts of env/trees.js stand round it.
const F = LAYOUT.fence;
const CLEARING = [F.west - 13, sceneZ(F.north + 10), F.east + 15, sceneZ(-54)];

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
const FIELD_UNDER_LAMPS = new THREE.Color(0.034, 0.092, 0.012);   // linear radiance of the turf under 15000 cd stadium banks
const LAMP_RING = 48;     // lamp clusters round the stadium's roof edge in its environment map
const POLE_CONE = 41;     // half-angle in degrees of each pole bank's beam
const UP = new THREE.Vector3(0, 1, 0);
const TMP_RIGHT = new THREE.Vector3(), TMP_UP = new THREE.Vector3();

export class Lighting {
  constructor(scene, renderer, sky, assetManager) {
    this.scene = scene;
    this.renderer = renderer;
    this.sky = sky;
    // The clouds arrive after the first reflections of the sky were made.
    sky.onClouds = () => {
      for (const { target } of this.generated.values()) target.dispose();
      this.generated.clear();
      this.applyEnvironment();
    };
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
    // The lamp banks. They cast no shadow maps: their shadows of the players
    // are drawn from the players' limbs (env/floodshadow.js).
    this.spots = [];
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
      this.scene.add(spot, spot.target);
      this.spots.push(spot);
    }
  }

  // What lights the haze (PostPipeline.setAir): the sun by day, the lamp banks
  // while they burn.
  get air() {
    const p = this.preset, a = p.air || {};
    return {
      sun: a.sun ? this.sun.color.clone().multiplyScalar(p.sun.intensity * a.sun) : null,
      direction: this.sunDirection,
      clearing: this.venue === 'facility' ? CLEARING : null,
      lamp: a.lamp && p.poles > 0 ? new THREE.Color('#e2ebff').multiplyScalar(a.lamp) : null,
      lamps: a.lamp && p.poles > 0 ? this.spots.map(s => ({
        position: s.position, direction: s.target.position.clone().sub(s.position).normalize(), angle: s.angle * 0.72,
      })) : [],
    };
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

  // The sun casts the shadow map, from Balanced up and while it is the real
  // sun. The lamps' and (on Performance) the sun's shadows of the players
  // are the flood shadows' (env/floodshadow.js).
  updateShadowCasters() {
    this.sun.castShadow = this.shadowsEnabled && !this.preset.sky.night;
    if (!this.sun.castShadow) dropShadowMap(this.sun);
  }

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
      const [half, soft] = p.cone || [POLE_CONE, 0.7];
      spot.angle = THREE.MathUtils.degToRad(half); spot.penumbra = soft;
      spot.color.set(p.lampColor || '#eef3ff');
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
    if (this.generated.has(key)) return this.generated.get(key).target.texture;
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
    // Lit turf: its albedo times the lamps' irradiance (about 3 under 15000 cd
    // banks, and in step with them) over pi; the practice field's pools are
    // about half as bright.
    const lit = p.poles > 0 && mode === 'night';
    const groundColor = lit ? FIELD_UNDER_LAMPS.clone().multiplyScalar(stadium ? p.poles / 15000 : 0.5) : new THREE.Color(p.hemisphere.ground).multiplyScalar(mode === 'night' ? 0.25 : 0.9);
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
    this.generated.set(key, { target });
    return target.texture;
  }

  setQuality(profile) {
    const enabled = profile.shadow > 0;
    this.shadowsEnabled = enabled;
    this.renderer.shadowMap.enabled = enabled;
    if (enabled && this.sun.shadow.mapSize.x !== profile.shadow) {
      this.sun.shadow.mapSize.set(profile.shadow, profile.shadow);
      dropShadowMap(this.sun);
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
    if (immediate) this.updateShadowCasters();
  }
}
