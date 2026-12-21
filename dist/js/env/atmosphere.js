import * as THREE from '../../vendor/three.module.js';

// Aerial perspective for every fogged material in the scene (the facility and
// the athletes alike): three.js's exponential-squared distance fog is replaced
// by analytic height fog. Haze is densest at ground level and thins with a
// scale height of FOG_SCALE_HEIGHT yards, so the far end zone, the tree belts
// and the hills step back in distinct layers while tree tops and light poles
// stay clearer than their bases. Extinction also grows with distance (by
// FOG_DISTANCE_GAIN per yard), which keeps the play itself clear while the
// horizon still dissolves into the sky. It still reads scene.fog
// (THREE.FogExp2): `fogDensity` is the extinction per yard at ground level
// next to the camera and `fogColor` the colour the distance fades to, which
// is also the sky's horizon haze.
//
// The haze is lit by the sun (aerial perspective): looking toward it, it
// glows brighter and takes the sun's colour, most of all when the sun is low
// and its light crosses the most air; looking away, it is a cooler,
// greyer blue. At golden hour the tree line under the sun sits in a warm
// glowing veil while the far end of the other field goes lavender; at noon
// the haze is whiter toward the sun and bluer away from it; under the moon
// it hardly changes. The sun is the scene's directional light, which every
// lit material already receives, so this needs no uniforms of its own.
// Where the haze swallows everything, on the far horizon, it fades back to
// the plain fog colour, the sky's horizon haze, so the hills meet the sky
// without a seam.
//
// The fog chunks are shared by all built-in materials, so they are patched
// once, before any material is compiled.

export const FOG_SCALE_HEIGHT = 55;   // yards
export const FOG_DISTANCE_GAIN = 0.0025;
// Sun-lit haze: the tint away from the sun, the glow toward it and how
// narrow the glow is.
const HAZE_AWAY = [0.84, 0.9, 1.04];
const HAZE_GLOW = 1.2;
const HAZE_GLOW_POWER = 5;

const PARS_VERTEX = /* glsl */`
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogRay;   // camera to fragment, world axes
#endif
`;

const VERTEX = /* glsl */`
#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  vFogRay = transpose( mat3( viewMatrix ) ) * mvPosition.xyz;
#endif
`;

const PARS_FRAGMENT = /* glsl */`
#ifdef USE_FOG
  uniform vec3 fogColor;
  varying float vFogDepth;
  varying vec3 vFogRay;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
#endif
`;

const FRAGMENT = /* glsl */`
#ifdef USE_FOG
  #ifdef FOG_EXP2
    // Optical depth of an exponential atmosphere along the view ray.
    float fogRise = vFogRay.y * ${(1 / FOG_SCALE_HEIGHT).toFixed(6)};
    float fogColumn = abs( fogRise ) > 0.001 ? ( 1.0 - exp( - fogRise ) ) / fogRise : 1.0 - 0.5 * fogRise;
    float fogLength = length( vFogRay );
    float fogFactor = 1.0 - exp( - fogDensity * fogLength * ( 1.0 + fogLength * ${FOG_DISTANCE_GAIN.toFixed(6)} ) * fogColumn * exp( - max( cameraPosition.y, 0.0 ) * ${(1 / FOG_SCALE_HEIGHT).toFixed(6)} ) );
  #else
    float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
  #endif
  vec3 fogTinted = fogColor;
  #if ( defined( STANDARD ) || defined( LAMBERT ) || defined( PHONG ) ) && NUM_DIR_LIGHTS > 0
    // The sun's light and its direction in world axes (the light's direction is in view space).
    vec3 hazeSun = directionalLights[ 0 ].color;
    vec3 hazeToSun = normalize( ( vec4( directionalLights[ 0 ].direction, 0.0 ) * viewMatrix ).xyz );
    float hazeCos = dot( normalize( vFogRay ), hazeToSun );
    float hazeLight = clamp( 0.5 * dot( hazeSun, vec3( 0.2126, 0.7152, 0.0722 ) ), 0.0, 1.0 ) * ( 1.0 - 0.6 * max( hazeToSun.y, 0.0 ) );
    vec3 hazeTint = mix( vec3( 1.0 ), vec3( ${HAZE_AWAY.map(v => v.toFixed(3)).join(', ')} ), clamp( - hazeCos, 0.0, 1.0 ) )
      + ${HAZE_GLOW.toFixed(3)} * pow( max( hazeCos, 0.0 ), ${HAZE_GLOW_POWER.toFixed(1)} ) * hazeSun / max( max( hazeSun.r, hazeSun.g ), 1e-4 );
    float hazeFade = fogFactor * fogFactor;
    fogTinted *= mix( vec3( 1.0 ), hazeTint, hazeLight * ( 1.0 - hazeFade * hazeFade ) );
  #endif
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogTinted, fogFactor );
#endif
`;

let installed = false;

export function installHeightFog() {
  if (installed) return;
  installed = true;
  THREE.ShaderChunk.fog_pars_vertex = PARS_VERTEX;
  THREE.ShaderChunk.fog_vertex = VERTEX;
  THREE.ShaderChunk.fog_pars_fragment = PARS_FRAGMENT;
  THREE.ShaderChunk.fog_fragment = FRAGMENT;
}

// The fraction of light from `distance` yards away, at height `y`, that the
// haze replaces for a camera at height `cameraY` (the shader's formula; used
// by tests and to place the sky's horizon haze).
export function fogAmount(density, distance, y = 0, cameraY = 0) {
  const rise = (y - cameraY) / FOG_SCALE_HEIGHT;
  const column = Math.abs(rise) > 0.001 ? (1 - Math.exp(-rise)) / rise : 1 - 0.5 * rise;
  return 1 - Math.exp(-density * distance * (1 + distance * FOG_DISTANCE_GAIN) * column * Math.exp(-Math.max(cameraY, 0) / FOG_SCALE_HEIGHT));
}

// The shader's sun-lit haze, as a multiplier of the fog colour: `cosToSun` is
// the cosine between the view ray and the direction to the sun, `sun` its
// linear colour times intensity ({r, g, b}), `sunY` the height of the
// direction to it, `fog` the fraction the haze replaces (used by tests).
export function hazeTint(cosToSun, sun, sunY, fog = 0) {
  const light = Math.min(1, Math.max(0, 0.5 * (0.2126 * sun.r + 0.7152 * sun.g + 0.0722 * sun.b))) * (1 - 0.6 * Math.max(sunY, 0));
  const away = Math.min(1, Math.max(0, -cosToSun)), glow = HAZE_GLOW * Math.max(cosToSun, 0) ** HAZE_GLOW_POWER / Math.max(sun.r, sun.g, 1e-4);
  const k = light * (1 - fog ** 4);
  return ['r', 'g', 'b'].map((c, i) => 1 + (1 + (HAZE_AWAY[i] - 1) * away + glow * sun[c] - 1) * k);
}
