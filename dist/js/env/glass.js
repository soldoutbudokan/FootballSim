import * as THREE from '../../vendor/three.module.js';
import { patchShader } from './common.js';
import { SKY_PARS } from './sky.js';

// The team building's curtain wall. What a pane shows is worked out per
// pixel, on flat geometry: the mirrored ray sees the very sky overhead
// (env/sky.js, clouds and all), the tree line across the fields or the lit
// grass; the ray that goes on through sees a room with a floor, a lit
// ceiling, furniture and a few people, which shift behind the mullions as
// the camera moves. Coated glass mirrors a third of the light square on and
// all of it at a glancing angle.

const PARS = /* glsl */`
uniform vec3 glassSun;       // the sun's colour x intensity (none at night)
uniform vec3 glassLeaves;    // the sky's light on trees and grass
uniform float glassRooms;    // how brightly the rooms are lit
varying vec3 vGlassWorld;
varying vec3 vGlassNormal;
float glassHash(float n) { return fract(sin(n * 91.345) * 47453.5453); }
float glassBelow(float x, float edge, float aa) { return 1.0 - smoothstep(edge - aa, edge + aa, x); }
// What stands across the fields, as the glass mirrors it.
vec3 glassMirror(vec3 at, vec3 ray) {
  float turn = atan(ray.x, -ray.z);
  // Crowns of the belt beyond the far fence, a hundred and eighty yards off.
  float crowns = textureLod(cloudNoise, vec2(turn * 1.9, 0.31), 0.0).r + 0.55 * textureLod(cloudNoise, vec2(turn * 9.0, 0.77), 0.0).r + 0.25 * textureLod(cloudNoise, vec2(turn * 31.0, 0.13), 0.0).r;
  float line = 0.03 + 0.05 * crowns, soft = 0.0035;
  vec3 sky = skyLook(normalize(vec3(ray.x, max(ray.y, 0.004), ray.z)));
  float shade = textureLod(cloudNoise, vec2(turn * 14.0, ray.y * 9.0), 0.0).r;
  vec3 leaves = vec3(0.055, 0.085, 0.028) * (glassSun * 0.32 * (0.25 + 1.2 * shade * smoothstep(-0.01, line, ray.y)) + glassLeaves * 0.4);
  vec3 color = mix(sky, mix(leaves, hazeColor, 0.12), glassBelow(ray.y, line, soft));
  if (ray.y < 0.0) {
    // The fields themselves, with their yard lines.
    vec3 ground = at + ray * (at.y / max(-ray.y, 1e-3));
    float aa = clamp(length(ground - at) * 0.012, 0.03, 2.0), across = abs(fract((ground.z - 2.5) / 5.0) - 0.5) * 5.0;
    float paint = glassBelow(abs(across - 2.5) , 0.09, aa) * (0.09 / max(aa, 0.09)) * step(abs(ground.x), 26.7) * step(ground.z, 0.0);
    vec3 grass = mix(vec3(0.06, 0.105, 0.026), vec3(0.55), paint) * (glassSun * 0.2 + glassLeaves * 0.3);
    color = mix(grass, color, smoothstep(-0.012, 0.0, ray.y));
  }
  return color;
}
// The rooms, four mullions wide and seven yards deep, on two floors. g: where
// on the glass; s: how far across and up a ray moves per yard into the room.
vec3 glassRoom(vec2 g, vec2 s, float aa) {
  float upper = step(4.62, g.y), foot = upper * 4.85 + 0.1, head = foot + 4.1;
  float room = floor(g.x / 6.4), id = glassHash(room + 40.0 * upper), x = g.x - room * 6.4, y = g.y - foot;
  float tx = s.x > 0.0 ? (6.3 - x) / s.x : (0.1 - x) / min(s.x, -1e-4);
  float ty = s.y > 0.0 ? (head - foot - y) / s.y : -y / min(s.y, -1e-4);
  float t = min(7.0, min(tx, ty));
  vec2 p = vec2(x, y) + s * t;
  float on = fract(id * 31.0) < 0.22 ? 0.12 : 0.55 + 0.45 * fract(id * 17.0);
  vec3 wall = mix(vec3(0.42, 0.4, 0.37), vec3(0.3, 0.33, 0.38), step(0.5, fract(id * 7.0)));
  if (fract(id * 5.0) < 0.3) wall = vec3(0.07, 0.11, 0.2);
  float fall = 0.35 + 0.65 * smoothstep(0.0, 4.0, p.y);
  vec3 color;
  if (t == ty && s.y > 0.0) {
    // Ceiling panels in rows.
    float cell = abs(fract(p.x / 1.6) - 0.5) * 1.6, row = abs(fract(t / 2.3) - 0.5) * 2.3;
    color = mix(vec3(0.34, 0.33, 0.31), vec3(3.2, 3.0, 2.6), glassBelow(cell, 0.3, aa) * glassBelow(row, 0.6, aa * 3.0));
  } else if (t == ty) {
    color = vec3(0.16, 0.14, 0.12) * (1.0 - 0.06 * t);
  } else if (t == tx) {
    color = wall * 0.7 * fall;
  } else {
    float screen = step(0.45, fract(id * 13.0)) * glassBelow(abs(p.x - 3.2), 1.15, aa) * glassBelow(abs(p.y - 2.2), 0.62, aa);
    // On it, a game seen from the stand: grass with its yard lines under a dark
    // crowd, or a coach's board, white with a few marks.
    vec2 tv = vec2((p.x - 3.2) / 1.15, (p.y - 2.2) / 0.62);
    float yard = 1.0 - smoothstep(0.06, 0.06 + 3.0 * aa, abs(fract(tv.x * 2.0 * (1.0 - 0.3 * tv.y) + id * 7.0) - 0.5));
    vec3 match = tv.y > 0.45 ? vec3(0.16, 0.17, 0.24) : mix(vec3(0.085, 0.115, 0.075), vec3(0.34, 0.36, 0.34), 0.6 * yard);
    vec3 board = vec3(0.46, 0.5, 0.56) * (1.0 - 0.5 * step(abs(tv.y - 0.5 * sin(tv.x * 4.0 + id * 9.0)), 0.08) * step(abs(tv.x), 0.7));
    color = mix(wall * fall, fract(id * 31.0) < 0.65 ? match * 1.15 : board, screen);
  }
  // Two rows of things on the floor: weights racks below, desks above.
  for (int k = 1; k >= 0; k--) {
    float d = k == 0 ? 1.5 : 4.0;
    if (d > t) continue;
    vec2 r = vec2(x, y) + s * d;
    float step_ = upper > 0.5 ? 1.6 : 1.28, n = floor(r.x / step_), h = glassHash(n + 9.0 * room + 53.0 * float(k) + 17.0 * upper), u = abs(fract(r.x / step_) - 0.5) * step_;
    float thing;
    if (upper > 0.5) thing = max(glassBelow(u, 0.62, aa) * glassBelow(abs(r.y - 0.78), 0.05, aa), glassBelow(u, 0.24, aa) * glassBelow(abs(r.y - 1.12), 0.17, aa) * step(0.3, h));
    else thing = h < 0.55 ? max(glassBelow(abs(u - 0.5), 0.05, aa) * glassBelow(r.y, 2.4, aa), glassBelow(u, 0.62, aa) * glassBelow(abs(r.y - 1.0 - h), 0.05, aa)) : glassBelow(u, 0.3, aa) * glassBelow(r.y, 0.5 + 0.6 * h, aa);
    color = mix(color, vec3(0.05, 0.055, 0.065) * (0.6 + 0.6 * r.y), thing * step(0.0, r.y));
    // Now and then somebody.
    float who = glassHash(n * 1.7 + 3.0 * room + 71.0 * float(k) + 29.0 * upper);
    if (who < 0.16) {
      // Feet apart, the weight on one leg; hips, waist, shoulders and neck in
      // one outline; the arms hang, or one elbow is out; short hair.
      float way = fract(who * 97.0) < 0.5 ? -1.0 : 1.0, soft = max(aa, 0.02), tall = r.y / (0.95 + 0.1 * fract(who * 53.0));
      float off = ((fract(r.x / step_) - 0.5) * step_ - (who / 0.16 - 0.5) * 0.7 - way * 0.03 * sin(1.9 * tall)) * way, dx = abs(off);
      float wide = mix(0.15 + 0.03 * smoothstep(0.95, 0.7, tall), 0.13, smoothstep(0.9, 1.1, tall)) + 0.075 * smoothstep(1.08, 1.4, tall);
      wide = mix(wide, 0.05, smoothstep(1.43, 1.57, tall));
      float body = glassBelow(dx, wide, soft) * glassBelow(tall, 1.62, soft) * (1.0 - glassBelow(dx, 0.045 * smoothstep(0.8, 0.0, tall), soft) * step(tall, 0.8));
      // Arms: each a band from the shoulder to the hand.
      float bent = fract(who * 211.0) < 0.6 && off > 0.0 ? 0.12 : 0.0, down = clamp((1.42 - tall) / 0.62, 0.0, 1.0);
      float arm = glassBelow(abs(dx - 0.2 - 0.035 * down - bent * sin(3.14 * down)), 0.042 - 0.012 * down, soft) * step(0.8, tall) * glassBelow(tall, 1.45, soft);
      vec2 skull = vec2(off, tall - 1.72) / vec2(0.088, 0.125);
      float head = glassBelow(length(skull), 1.0, soft * 8.0), hair = smoothstep(0.0, 0.35, skull.y + 0.4 * abs(skull.x));
      vec3 shirt = who < 0.08 ? vec3(0.03, 0.05, 0.11) : fract(who * 71.0) < 0.5 ? vec3(0.3) : vec3(0.1, 0.105, 0.115), skin = fract(who * 37.0) < 0.5 ? vec3(0.27, 0.18, 0.125) : vec3(0.12, 0.075, 0.05);
      vec3 dress = mix(vec3(0.045), shirt, smoothstep(0.93, 0.97, tall));
      dress = mix(dress, tall < 1.2 ? skin : shirt * 0.8, arm * (1.0 - glassBelow(dx, wide - 0.02, soft)));
      dress *= 0.45 + 0.55 * smoothstep(0.6, 1.5, tall);
      dress = mix(dress, mix(skin, vec3(0.03, 0.022, 0.018), hair), head);
      color = mix(color, dress, max(max(body, arm), head) * step(0.0, r.y));
    }
  }
  return color * on * vec3(1.0, 0.94, 0.84);
}
`;

const LOOK = /* glsl */`
{
  vec3 ray = normalize(vGlassWorld - cameraPosition), n = normalize(vGlassNormal);
  float facing = clamp(-dot(ray, n), 0.0, 1.0);
  float mirror = 0.3 + 0.7 * pow(1.0 - facing, 5.0);
  // No two panes hang quite true: each mirrors a hair off its neighbour.
  float pane = floor(vGlassWorld.x / 1.6) + 31.0 * step(4.62, vGlassWorld.y);
  vec3 off = vec3(glassHash(pane) - 0.5, glassHash(pane + 7.7) - 0.5, 0.0) * 0.0045;
  vec3 back = reflect(ray, normalize(n + off));
  vec2 g = vec2(vGlassWorld.x + 64.0, vGlassWorld.y), s = vec2(ray.x, ray.y) / max(facing, 0.05);
  vec3 room = glassRoom(g, s, fwidth(g.x) + 1e-4) * (glassRooms + 0.05 * dot(glassLeaves, vec3(0.33)));
  totalEmissiveRadiance = room * (1.0 - mirror) * 0.72 + glassMirror(vGlassWorld, back) * mirror * vec3(0.93, 0.98, 1.0);
}
`;

// `sky` is the SkyDome; the lighting sets `light` (setGlassLight).
export function curtainWall(sky) {
  const light = { glassSun: { value: new THREE.Color(0, 0, 0) }, glassLeaves: { value: new THREE.Color(0, 0, 0) }, glassRooms: { value: 0 } };
  const material = new THREE.MeshStandardMaterial({ name: 'curtain-wall', color: '#000000', roughness: 0.12, metalness: 0, envMapIntensity: 0 });
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, sky.uniforms, light);
    shader.vertexShader = patchShader(shader.vertexShader, [
      ['#include <common>', '#include <common>\nvarying vec3 vGlassWorld;\nvarying vec3 vGlassNormal;'],
      ['#include <project_vertex>', '#include <project_vertex>\n  vGlassWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;\n  vGlassNormal = normalize(mat3(modelMatrix) * objectNormal);'],
    ]);
    shader.fragmentShader = patchShader(shader.fragmentShader, [
      ['#include <common>', '#include <common>\n' + SKY_PARS + PARS],
      ['#include <emissivemap_fragment>', LOOK],
      // The lamps' own glints, not whole banks of light.
      ['#include <lights_fragment_end>', '#include <lights_fragment_end>\n  reflectedLight.directSpecular = min(reflectedLight.directSpecular, vec3(0.8));'],
    ]);
  };
  material.customProgramCacheKey = () => 'curtain-wall-v5';
  material.userData.light = light;
  return material;
}

export function setGlassLight(material, { sun, leaves, rooms }) {
  const { glassSun, glassLeaves, glassRooms } = material.userData.light;
  glassSun.value.copy(sun);
  glassLeaves.value.copy(leaves);
  glassRooms.value = rooms;
}
