import * as THREE from '../../vendor/three.module.js';

// The stadium bowl's shadow, analytic. The roof canopy leaves one opening
// above the field, a rounded rectangle at one height. A point inside the
// bowl is in the sun exactly when the ray from it toward the sun leaves
// through that opening, so the test is one ray-plane intersection and one
// rounded-box distance: no shadow map, no resolution, no edge where a map
// ends. Every material that should fall under the bowl's shadow multiplies it
// into the sun (the scene's one directional light): the turf, the athletes,
// the crowd, the sideline. The sun's own shadow map still draws the players'
// shadows on the grass. The shade is not black: the sunlit stands and grass
// throw light back into it, which is kept as a share of the sun (bowlBounce),
// so that a player in the shade is still modelled by light from one side.
export const BOWL = {
  // Half extents of the opening (x, z), its corner radius and its height.
  bowlRim: { value: new THREE.Vector4(74, 118, 54, 42) },
  bowlCentre: { value: new THREE.Vector2(0, -60) },
  // Direction to the sun, world axes.
  bowlSun: { value: new THREE.Vector3(0, 1, 0) },
  // 1 inside the stadium by day, 0 at the practice facility and at night.
  bowlOn: { value: 0 },
  // The share of the sun that reaches the shade as bounced light.
  bowlBounce: { value: 0.12 },
};

const PARS = /* glsl */`
uniform vec4 bowlRim;
uniform vec2 bowlCentre;
uniform vec3 bowlSun;
uniform float bowlOn;
uniform float bowlBounce;
// 1 in the sun, 0 in the bowl's shadow. The penumbra widens with the
// distance to the roof edge that casts it.
float bowlShade(vec3 p) {
  if (bowlOn < 0.5 || p.y >= bowlRim.w) return 1.0;
  float t = (bowlRim.w - p.y) / max(bowlSun.y, 0.02);
  vec2 q = abs(p.xz + bowlSun.xz * t - bowlCentre) - (bowlRim.xy - bowlRim.z);
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - bowlRim.z;
  float soft = 0.3 + 0.011 * t;
  return 1.0 - smoothstep(-soft, soft, d);
}
`;

const SUN = 'getDirectionalLightInfo( directionalLight, directLight );';

// For use inside a material's own onBeforeCompile.
export function applyBowlShade(shader) {
  Object.assign(shader.uniforms, BOWL);
  const lights = THREE.ShaderChunk.lights_fragment_begin;
  if (!lights.includes(SUN)) return;
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\n' + PARS)
    .replace('#include <lights_fragment_begin>',
      'float bowlLit = bowlShade( cameraPosition - vViewPosition * mat3( viewMatrix ) );\n' + lights.replace(SUN, SUN + '\n\t\tdirectLight.color *= mix( bowlBounce, 1.0, bowlLit );'));
}

// A plain lit material that falls under the bowl's shadow.
export function bowlShaded(material) {
  material.onBeforeCompile = applyBowlShade;
  material.customProgramCacheKey = () => 'bowl-' + material.type;
  return material;
}

// Sets the sun for the shadow: `on` only where the bowl stands and the sun shines.
export function setBowlSun(direction, on, bounce = 0.12) {
  BOWL.bowlSun.value.copy(direction);
  BOWL.bowlOn.value = on ? 1 : 0;
  BOWL.bowlBounce.value = bounce;
}
