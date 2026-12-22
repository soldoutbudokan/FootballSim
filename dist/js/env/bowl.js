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

// The practice facility's sun shadow takes the same hook (bowlOn 2): a depth
// map of its trees, buildings and poles, baked from the sun whenever the light
// changes (env/venueshadow.js). Hardware-compared; one tap, four from High up.
export const VENUE_SHADE = {
  venueShadow: { value: null },
  venueShadowMatrix: { value: new THREE.Matrix4() },
  // Depth bias, and the offset of the soft taps in map units (0: one tap).
  venueShadowBias: { value: new THREE.Vector2(0.002, 0) },
};
Object.assign(BOWL, VENUE_SHADE);

// (Exported for the pass that draws the lit air, env/post.js.)
export const BOWL_PARS = /* glsl */`
uniform vec4 bowlRim;
uniform vec2 bowlCentre;
uniform vec3 bowlSun;
uniform float bowlOn;
uniform float bowlBounce;
uniform sampler2DShadow venueShadow;
uniform mat4 venueShadowMatrix;
uniform vec2 venueShadowBias;
// 1 in the sun, 0 in the baked shadow; fades out toward the map's edges.
float venueShade(vec3 p) {
  vec4 s = venueShadowMatrix * vec4(p, 1.0);
  vec2 edge = min(s.xy, 1.0 - s.xy);
  if (min(edge.x, edge.y) <= 0.0 || s.z >= 1.0) return 1.0;
  float z = s.z - venueShadowBias.x, d = venueShadowBias.y, lit;
  if (d > 0.0) {
    lit = 0.25 * (texture(venueShadow, vec3(s.xy + vec2(-0.4, -1.2) * d, z)) + texture(venueShadow, vec3(s.xy + vec2(1.2, -0.4) * d, z))
      + texture(venueShadow, vec3(s.xy + vec2(0.4, 1.2) * d, z)) + texture(venueShadow, vec3(s.xy + vec2(-1.2, 0.4) * d, z)));
  } else {
    lit = texture(venueShadow, vec3(s.xy, z));
  }
  return mix(1.0, lit, smoothstep(0.0, 0.02, min(edge.x, edge.y)));
}
// 1 in the sun, 0 in the bowl's shadow. The penumbra widens with the
// distance to the roof edge that casts it.
float bowlShade(vec3 p) {
  if (bowlOn > 1.5) return venueShade(p);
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
    .replace('#include <common>', '#include <common>\n' + BOWL_PARS)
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

// The lit field's light on the bowl itself. The grass under the lamps (or
// the sun) is a bright rectangle that the roof's underside, the walls and
// the stands all face: each vertex takes the share of its view that the
// rectangle fills, weighted by how squarely it faces it (the form factor of
// a polygon, Lambert's closed form: an angle per edge), and the fragment
// adds that share of the grass's light. So the soffit over the field picks
// up a soft glow, only a little green (the eye and the camera balance most of
// that away, and what comes back up is mixed with the lamps' own spill), that fades toward the back of the roof, and
// what faces away from the field gets none. `bowlField` is the light the
// grass gives off, set per lighting preset. Per vertex: no texture, no pass.
export const FIELD_GLOW = { bowlField: { value: new THREE.Color(0, 0, 0) } };

const FIELD_VERTEX = /* glsl */`
// One edge of the rectangle seen from the vertex, a to b (unit vectors).
float bowlFieldEdge(vec3 a, vec3 b, vec3 n) {
  vec3 c = cross(a, b);
  return acos(clamp(dot(a, b), -1.0, 1.0)) * dot(n, c) / max(length(c), 1e-6);
}
`;

// For use inside a material's own onBeforeCompile, after applyBowlShade.
// `field`: the lit rectangle on the ground, { x0, x1, z0, z1 }.
export function applyFieldBounce(shader, { x0, x1, z0, z1 }) {
  const corner = (x, z) => `normalize(vec3(${x.toFixed(2)}, 0.0, ${z.toFixed(2)}) - bowlP)`;
  Object.assign(shader.uniforms, FIELD_GLOW);
  shader.vertexShader = 'varying float vBowlField;\n' + FIELD_VERTEX + replaceOrThrow(shader.vertexShader, '#include <worldpos_vertex>', `#include <worldpos_vertex>
  {
    vec3 bowlP = (modelMatrix * vec4(transformed, 1.0)).xyz, bowlN = normalize(mat3(modelMatrix) * objectNormal);
    vec3 a = ${corner(x0, z0)}, b = ${corner(x1, z0)}, c = ${corner(x1, z1)}, d = ${corner(x0, z1)};
    vBowlField = max(0.0, (bowlFieldEdge(a, b, bowlN) + bowlFieldEdge(b, c, bowlN) + bowlFieldEdge(c, d, bowlN) + bowlFieldEdge(d, a, bowlN)) * 0.1591549);
  }`);
  shader.fragmentShader = 'uniform vec3 bowlField;\nvarying float vBowlField;\n' + replaceOrThrow(shader.fragmentShader, '#include <emissivemap_fragment>',
    '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * mix(vec3(dot(bowlField, vec3(0.2126, 0.7152, 0.0722))), bowlField, 0.4) * vBowlField;');
  // The reflections of the scene are lit from below by the same grass.
  shader.fragmentShader = replaceOrThrow(shader.fragmentShader, '#include <lights_fragment_end>', `#include <lights_fragment_end>
  reflectedLight.indirectDiffuse = mix(vec3(dot(reflectedLight.indirectDiffuse, vec3(0.2126, 0.7152, 0.0722))), reflectedLight.indirectDiffuse, 0.4);
  reflectedLight.indirectSpecular = mix(vec3(dot(reflectedLight.indirectSpecular, vec3(0.2126, 0.7152, 0.0722))), reflectedLight.indirectSpecular, 0.4);`);
}

function replaceOrThrow(source, search, replacement) {
  if (!source.includes(search)) throw new Error('Bowl shader chunk not found: ' + search);
  return source.replace(search, replacement);
}
