import * as THREE from '../../vendor/three.module.js';
import { BOWL } from './bowl.js';

// Shadows of the players drawn from their limbs, not from shadow maps.
//
// Under the lights every player stands on a soft star of shadows, one arm
// for each lamp bank: crisp at his cleats, soft at his helmet, each as dark
// as that bank's share of the light where it falls. A shadow map per bank
// would re-render the whole squad four times and filter four maps on every
// pixel of grass; instead each athlete is fourteen capsules between his
// joints (shins, thighs, torso, shoulder pads, neck, helmet, arms, feet),
// and each capsule is projected from each lamp onto the ground in a vertex
// shader. The projections are drawn into a small ground light mask, one
// colour channel per lamp, blended by MAX so that a lamp's shadows never
// darken twice where limbs overlap. Its value is the share of the light at
// that spot of grass that the lamp gives (worked out per texel from every
// lamp's cone and distance, the sun, the roof's shade and the sky), times
// how much of the lamp the limb hides: the penumbra widens with the height
// of the limb over the grass and with the size of the lamp. One quad on the
// ground then multiplies the grass (and the tufts on it) by one minus the
// sum of the channels.
//
// The same capsules give the Performance tier, which has no shadow map,
// shadows of the sun that follow every pose instead of round blobs; in the
// stadium the sun's shadow is cut by the roof's (bowlShade, as in bowl.js).
// Bodies hide the ground quad through the depth test, so the shadows fall on
// the grass and the tufts, not on other players; the contact blobs under the
// feet (athletes/markers.js) stay for the occlusion right at the ground.
// Athletes layers that cannot give their joints (the skinned models) keep
// their contact blobs only.

const LIGHTS = 5;                 // the four lamp banks and the sun
const SUN = 4;
const CAPSULES = 14;              // per athlete
const MAX_CAPSULES = 40 * CAPSULES + 1;
const STRIDE = 8;                 // floats per capsule: A.xyz, radius at A, B.xyz, radius at B
const SUN_SIZE = 0.0093;          // the sun's angular diameter, radians
// The lamps' shadows are drawn a little darker than their share of the
// light: a stadium bank on the far side gives a player's spot of grass an
// eighth of its light, and an arm that faint would not read through the
// grade. The facility's low poles throw harder shadows of their own.
const LAMP_STRENGTH = { stadium: 1.5, facility: 1.2 };
// The sun's shadow also takes away the glint of the sun off the blades,
// which its share of the irradiance leaves out: drawn this much darker,
// Performance's shadows read on screen as dark as the shadow map's do on
// High, at noon and at golden hour alike (measured).
const SUN_STRENGTH = 1.4;
// Width in yards of the light-emitting part of one bank (the penumbra grows
// with it): the stadium's banks are long rows of lamps under the roof, the
// facility's poles carry three fixtures side by side.
const LAMP_SIZE = { stadium: 5, facility: 2.5 };
// Irradiance on an up-facing surface from the environment map, per unit of
// its intensity: measured once by rendering a white diffuse plane lit only
// by each generated map (and the facility's photograph). The share of each
// light is taken against everything that lights the grass.
const ENVIRONMENT_UP = {
  'stadium:day': 1.17, 'stadium:sunset': 0.96, 'stadium:night': 0.25,
  'facility:day': 7.8, 'facility:sunset': 0.82, 'facility:night': 0.08,
};

const MASK_VERTEX = /* glsl */`
attribute vec4 capA;
attribute vec4 capB;
uniform vec4 fsLight[${LIGHTS}];     // xyz: lamp position, or the direction to the sun; w: 1 lamp, 0 sun
uniform vec4 fsCast[${LIGHTS}];      // x: casts here (0/1), y: size of the light, z: channel, w: strength
uniform float fsTexel;
varying vec2 vGround;
varying vec2 vQ;
varying vec4 vSeg;
varying vec4 vRadius;
varying vec4 vChannel;
varying vec4 vOwnLamp;
varying float vOwnSun;

void main() {
  int s = int(position.z + 0.5);
  vec4 L = fsLight[s], caster = fsCast[s];
  if (caster.x < 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec3 A = capA.xyz, B = capB.xyz;
  vec2 gA, gB, along;
  float rA = capA.w, rB = capB.w, pA, pB, sinEl;
  if (L.w > 0.5) {
    // A lamp: each end goes down the ray from the lamp; the penumbra is the
    // lamp's width seen from the limb, carried on to the grass.
    float hA = max(L.y - A.y, 0.5), hB = max(L.y - B.y, 0.5);
    gA = L.xz + (A.xz - L.xz) * L.y / hA;
    gB = L.xz + (B.xz - L.xz) * L.y / hB;
    rA *= L.y / hA; rB *= L.y / hB;
    pA = caster.y * A.y / hA; pB = caster.y * B.y / hB;
    vec3 mid = 0.5 * (A + B) - L.xyz;
    along = normalize(mid.xz + vec2(1e-4, 0.0));
    sinEl = -mid.y / length(mid);
  } else {
    gA = A.xz - L.xz * A.y / L.y;
    gB = B.xz - L.xz * B.y / L.y;
    pA = caster.y * A.y / L.y; pB = caster.y * B.y / L.y;
    along = -normalize(L.xz + vec2(1e-4, 0.0));
    sinEl = L.y;
  }
  // The shadow of a ball is an ellipse, longer along the light by 1 / sin
  // of its elevation: squeezed that way, it is a circle again, and the
  // capsule's shadow is a capsule. Below the texel size a penumbra would alias.
  sinEl = clamp(sinEl, 0.12, 1.0);
  pA = max(pA, fsTexel); pB = max(pB, fsTexel);
  vec2 across = vec2(-along.y, along.x);
  vec2 qB = vec2(dot(gB - gA, along) * sinEl, dot(gB - gA, across));
  float reach = max(rA + pA, rB + pB);
  vec2 u = dot(qB, qB) > 1e-8 ? normalize(qB) : vec2(1.0, 0.0), v = vec2(-u.y, u.x);
  vec2 q = (position.y < 0.0 ? -u * reach : qB + u * reach) + v * reach * position.x;
  vGround = gA + along * (q.x / sinEl) + across * q.y;
  vQ = q;
  vSeg = vec4(0.0, 0.0, qB);
  vRadius = vec4(rA, rB, pA, pB);
  vChannel = vec4(equal(vec4(caster.z), vec4(0.0, 1.0, 2.0, 3.0))) * caster.w;
  vOwnLamp = vec4(equal(vec4(float(s)), vec4(0.0, 1.0, 2.0, 3.0)));
  vOwnSun = s == ${SUN} ? 1.0 : 0.0;
  gl_Position = projectionMatrix * viewMatrix * vec4(vGround.x, 0.0, vGround.y, 1.0);
}
`;

const MASK_FRAGMENT = /* glsl */`
uniform vec4 fsLight[${LIGHTS}];
uniform vec4 fsSpot[${LIGHTS}];      // xyz: the beam's axis; w: cosine of its edge
uniform vec4 fsPower[${LIGHTS}];     // x: cosine where the beam is full, y: irradiance scale (candela, or the sun's lux)
uniform float fsAmbient;
uniform vec4 bowlRim;
uniform vec2 bowlCentre;
uniform vec3 bowlSun;
uniform float bowlOn;
varying vec2 vGround;
varying vec2 vQ;
varying vec4 vSeg;
varying vec4 vRadius;
varying vec4 vChannel;
varying vec4 vOwnLamp;
varying float vOwnSun;

// 1 in the sun, 0 in the stadium roof's shadow (bowl.js bowlShade).
float roofShade(vec3 p) {
  if (bowlOn < 0.5) return 1.0;
  float t = (bowlRim.w - p.y) / max(bowlSun.y, 0.02);
  vec2 q = abs(p.xz + bowlSun.xz * t - bowlCentre) - (bowlRim.xy - bowlRim.z);
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - bowlRim.z;
  float soft = 0.3 + 0.011 * t;
  return 1.0 - smoothstep(-soft, soft, d);
}

void main() {
  // How much of the light the limb hides here.
  vec2 a = vSeg.xy, ab = vSeg.zw - a;
  float t = clamp(dot(vQ - a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
  float d = length(vQ - a - ab * t);
  float r = mix(vRadius.x, vRadius.y, t), pen = mix(vRadius.z, vRadius.w, t);
  float hidden = 1.0 - smoothstep(r - pen, r + pen, d);
  if (hidden <= 0.0) discard;
  // That light's share of all the light on the grass here.
  vec3 p = vec3(vGround.x, 0.0, vGround.y);
  float total = fsAmbient, own = 0.0;
  for (int i = 0; i < 4; i++) {
    vec4 L = fsLight[i];
    if (fsPower[i].y <= 0.0) continue;
    vec3 toLight = L.xyz - p;
    float dist2 = dot(toLight, toLight);
    vec3 l = toLight * inversesqrt(dist2);
    float e = fsPower[i].y * smoothstep(fsSpot[i].w, fsPower[i].x, dot(-l, fsSpot[i].xyz)) * l.y / dist2;
    total += e;
    own += e * vOwnLamp[i];
  }
  float sun = fsPower[${SUN}].y * roofShade(p);
  total += sun;
  own += sun * vOwnSun;
  gl_FragColor = vChannel * (hidden * own / max(total, 1e-4));
}
`;

const GROUND_VERTEX = /* glsl */`
varying vec2 vMaskUv;
uniform vec4 fsArea;   // the mask's west and south edges (x, z) and 1 / its size
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vMaskUv = vec2(world.x - fsArea.x, fsArea.y - world.z) * fsArea.z;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const GROUND_FRAGMENT = /* glsl */`
uniform sampler2D fsMask;
uniform float fsDisplay;
varying vec2 vMaskUv;
void main() {
  vec4 mask = texture2D(fsMask, vMaskUv);
  vec2 edge = min(vMaskUv, 1.0 - vMaskUv);
  float dark = min(0.9, dot(mask, vec4(1.0)) * smoothstep(0.0, 0.04, min(edge.x, edge.y)));
  if (dark < 0.003) discard;
  // Multiplied into the picture: linear in the HDR target, and roughly
  // display-referred where the Performance tier draws straight to the canvas.
  float keep = 1.0 - dark;
  gl_FragColor = vec4(vec3(fsDisplay > 0.5 ? pow(keep, 0.4545) : keep), 1.0);
}
`;

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Color();

export class FloodShadow {
  constructor(scene, renderer, lighting) {
    this.renderer = renderer;
    this.lighting = lighting;
    this.size = 0;
    this.area = 64;
    this.centre = new THREE.Vector2();
    this.active = false;
    this.target = null;
    this.count = 0;
    this.visit = (W, d) => this.limbs(W, d);

    // Capsules: one instance each, drawn as five quads (one per light; the
    // quads of lights that do not cast here collapse off screen).
    const geometry = new THREE.InstancedBufferGeometry();
    const corners = [], index = [];
    for (let s = 0; s < LIGHTS; s++) {
      for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) corners.push(x, y, s);
      const o = s * 4;
      index.push(o, o + 1, o + 2, o, o + 2, o + 3);
    }
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(corners, 3));
    geometry.setIndex(index);
    this.data = new Float32Array(MAX_CAPSULES * STRIDE);
    const buffer = new THREE.InstancedInterleavedBuffer(this.data, STRIDE).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('capA', new THREE.InterleavedBufferAttribute(buffer, 4, 0));
    geometry.setAttribute('capB', new THREE.InterleavedBufferAttribute(buffer, 4, 4));
    geometry.instanceCount = 0;
    this.buffer = buffer;
    this.geometry = geometry;
    const vec4s = () => ({ value: Array.from({ length: LIGHTS }, () => new THREE.Vector4()) });
    this.uniforms = {
      fsLight: vec4s(), fsCast: vec4s(), fsSpot: vec4s(), fsPower: vec4s(),
      fsAmbient: { value: 0.3 }, fsTexel: { value: 0.1 },
      bowlRim: BOWL.bowlRim, bowlCentre: BOWL.bowlCentre, bowlSun: BOWL.bowlSun, bowlOn: BOWL.bowlOn,
    };
    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: MASK_VERTEX, fragmentShader: MASK_FRAGMENT,
      depthTest: false, depthWrite: false, transparent: true,
      blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendEquationAlpha: THREE.MaxEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor,
    });
    this.capsules = new THREE.Mesh(geometry, material);
    this.capsules.frustumCulled = false;
    this.maskScene = new THREE.Scene();
    this.maskScene.add(this.capsules);
    // Looking straight down; the mask's rows run along the field.
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10);
    this.camera.up.set(0, 0, -1);
    this.camera.position.set(0, 5, 0);
    this.camera.lookAt(0, 0, 0);

    // The ground quad that applies the mask, multiplying what is under it.
    const plane = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.groundUniforms = { fsMask: { value: null }, fsArea: { value: new THREE.Vector4() }, fsDisplay: { value: 0 } };
    this.ground = new THREE.Mesh(plane, new THREE.ShaderMaterial({
      uniforms: this.groundUniforms, vertexShader: GROUND_VERTEX, fragmentShader: GROUND_FRAGMENT,
      transparent: true, depthWrite: false,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }));
    this.ground.name = 'flood-shadows';
    this.ground.position.y = 0.011;
    this.ground.renderOrder = 1;
    this.ground.frustumCulled = false;
    this.ground.visible = false;
    this.ground.onBeforeRender = r => { this.groundUniforms.fsDisplay.value = r.getRenderTarget() === null ? 1 : 0; };
    scene.add(this.ground);
  }

  // The mask's resolution: finer where the sun's shadow map is finer too.
  // Which lights cast is chosen again on every change of tier, even where
  // the size stays: Performance and Balanced share a 512 mask, but only
  // Performance has no sun shadow map for the capsules to stand in for.
  setQuality(profile) {
    const size = (profile.shadow || 0) >= 2048 ? 1024 : 512;
    if (size !== this.size) {
      this.size = size;
      this.target?.dispose();
      this.target = new THREE.WebGLRenderTarget(size, size, {
        type: THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: false,
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
      });
      this.groundUniforms.fsMask.value = this.target.texture;
    }
    this.configure();
  }

  // Which lights cast here, after a change of lighting, venue or tier: the
  // lamps whenever they are on; the sun where it has no shadow map.
  configure() {
    const L = this.lighting, p = L.preset, u = this.uniforms;
    const lamps = p.poles > 0 ? L.spots : [];
    const sunCasts = !p.sky.night && !L.shadowsEnabled;
    // Channels: one per light, or with five, the sun alone and the lamps in
    // pairs from opposite corners, whose shadows run apart.
    const channel = [0, 1, 2, 3];
    if (lamps.length === 4 && sunCasts) {
      const from = L.spots[0].position, partner = [1, 2, 3].reduce((a, b) => (from.distanceTo(L.spots[b].position) > from.distanceTo(L.spots[a].position) ? b : a));
      for (let i = 1; i < 4; i++) channel[i] = i === partner ? 0 : 1;
    }
    const size = LAMP_SIZE[L.venue] ?? 3, strength = LAMP_STRENGTH[L.venue] ?? 1.5;
    for (let i = 0; i < 4; i++) {
      const spot = L.spots[i], on = !!spot && lamps.includes(spot);
      if (spot) {
        u.fsLight.value[i].set(spot.position.x, spot.position.y, spot.position.z, 1);
        _a.subVectors(spot.target.position, spot.position).normalize();
        u.fsSpot.value[i].set(_a.x, _a.y, _a.z, Math.cos(spot.angle));
      }
      u.fsPower.value[i].set(spot ? Math.cos(spot.angle * (1 - spot.penumbra)) : 1, on ? spot.intensity : 0, 0, 0);
      u.fsCast.value[i].set(on ? 1 : 0, size, channel[i], strength);
    }
    const d = L.sunDirection, real = !p.sky.night;
    u.fsLight.value[SUN].set(d.x, d.y, d.z, 0);
    u.fsPower.value[SUN].set(1, real ? L.sun.intensity * Math.max(0, d.y) : 0, 0, 0);
    u.fsCast.value[SUN].set(sunCasts ? 1 : 0, SUN_SIZE, lamps.length === 4 ? 2 : 0, SUN_STRENGTH);
    // Everything else on the grass: the sky, the moon's fill, the environment.
    const sky = _c.set(p.hemisphere.sky);
    u.fsAmbient.value = p.hemisphere.intensity * (0.2126 * sky.r + 0.7152 * sky.g + 0.0722 * sky.b)
      + (real ? 0 : L.sun.intensity * Math.max(0, d.y))
      + p.environment.intensity * (ENVIRONMENT_UP[L.venue + ':' + L.mode] ?? 1);
    this.active = lamps.length > 0 || sunCasts;
    if (!this.active) this.ground.visible = false;
  }

  // The square of ground the mask covers: `area` yards round `focus`, moved
  // in whole texels so that edges do not crawl.
  follow(focus, area) {
    this.area = area;
    const texel = area / (this.size || 512);
    this.centre.set(Math.round(focus.x / texel) * texel, Math.round(focus.z / texel) * texel);
  }

  // One capsule into the instance buffer: its two ends and their radii.
  push(A, B, rA, rB) {
    if (this.count >= MAX_CAPSULES) return;
    const data = this.data, o = this.count++ * STRIDE;
    data[o] = A.x; data[o + 1] = A.y; data[o + 2] = A.z; data[o + 3] = rA;
    data[o + 4] = B.x; data[o + 5] = B.y; data[o + 6] = B.z; data[o + 7] = rB;
  }

  // An athlete's fourteen capsules, from his posed joints and his build.
  // Made once, so that a frame allocates nothing.
  limbs(W, d) {
    const t = d.torso, l = d.limb * d.k;
    for (let i = 0; i < 2; i++) {
      this.push(W.feet[i], W.toes[i], 0.045 * l, 0.04 * l);
      this.push(W.feet[i], W.knees[i], 0.055 * l, 0.065 * l);
      this.push(W.knees[i], W.pelvis, 0.075 * l, 0.1 * l);
      this.push(W.shoulders[i], W.elbows[i], 0.062 * l, 0.055 * l);
      this.push(W.elbows[i], W.hands[i], 0.052 * l, 0.045 * l);
    }
    this.push(W.pelvis, W.chest, 0.165 * t, 0.19 * t);
    this.push(W.shoulders[0], W.shoulders[1], 0.12 * t, 0.12 * t);
    this.push(W.chest, W.neck, 0.12 * t, 0.09 * t);
    _a.lerpVectors(W.head, W.headTop, 0.45);
    this.push(_a, _a, 0.14 * d.k, 0.14 * d.k);
  }

  // Once per frame, after the athletes are posed and before the scene is
  // drawn. `layer` is the athletes layer (characters/layer.js).
  draw(layer) {
    if (!this.active || !this.target) return;
    this.count = 0;
    const posed = layer.eachSkeleton?.(this.visit);
    const ball = layer.ball;
    if (posed && ball?.position) this.push(ball.position, ball.position, 0.1, 0.1);
    const n = this.count;
    if (!posed || !n) {
      this.ground.visible = false;
      return;
    }
    this.geometry.instanceCount = n;
    this.buffer.clearUpdateRanges();
    this.buffer.addUpdateRange(0, n * STRIDE);
    this.buffer.needsUpdate = true;

    const half = this.area / 2, c = this.centre, cam = this.camera;
    cam.left = c.x - half; cam.right = c.x + half;
    cam.top = -(c.y - half); cam.bottom = -(c.y + half);
    cam.updateProjectionMatrix();
    this.uniforms.fsTexel.value = 0.7 * this.area / this.size;

    const r = this.renderer, previous = r.getRenderTarget();
    const clear = r.getClearColor(_c), alpha = r.getClearAlpha();
    r.setRenderTarget(this.target);
    r.setClearColor(0x000000, 0);
    if (!r.autoClear) r.clear(true, false, false);
    r.render(this.maskScene, cam);
    r.setRenderTarget(previous);
    r.setClearColor(clear, alpha);

    this.groundUniforms.fsArea.value.set(c.x - half, c.y + half, 1 / this.area, 0);
    this.ground.position.set(c.x, 0.011, c.y);
    this.ground.scale.set(this.area, 1, this.area);
    this.ground.visible = true;
  }

  dispose() {
    this.target?.dispose();
    this.geometry.dispose();
    this.capsules.material.dispose();
    this.ground.geometry.dispose();
    this.ground.material.dispose();
    this.ground.removeFromParent();
  }
}
