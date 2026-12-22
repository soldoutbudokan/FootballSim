import * as THREE from '../../vendor/three.module.js';
import { ContactShadows, makeRandom, sceneZ } from './common.js';
import { applyBowlShade } from './bowl.js';
import { createGeometries } from '../athletes/rig.js';
import { bakeSubstitute, SUBSTITUTE_POSES } from '../athletes/figures.js';
import { buildJerseyAtlas, helmetTexture, CLUBS, SKIN_TONES } from '../athletes/uniform.js';

// The rest of both squads: players in uniform who stand, kneel and sit along
// the stadium's sidelines. They are the athletes' own reduced bodies, each
// pose baked once (athletes/figures.js) and drawn as instances: a draw call
// per pose for the bodies and one for the helmets, however many men there
// are. Their jerseys come from an atlas of their own, painted by the squad's
// painter at half its scale: fourteen numbers in navy on the home side and
// fourteen of the visitors' across the field, each worn by three at most, well
// apart.
//
// A man who stands less than a fourteenth of the picture tall, as nearly all
// do from the game camera, is drawn from a coarse copy of his pose: its
// vertices gathered into cells of about four inches, body and
// helmet in one mesh, under a third of the triangles. One who stands more
// than a fifth of it tall, in a replay or beside the title camera, gets the
// athletes' full body, with fingers and a clean hem.
//
// Nobody is posed per frame. A man shifts his weight in the vertex shader,
// each in his own time, and when his side has something to cheer he is drawn
// from the pose with both arms up and hops. Which men the camera sees is
// settled on the CPU, and the instance buffers change only when that does.

const NAVY = [4, 7, 13, 22, 29, 34, 41, 52, 57, 63, 70, 77, 81, 84];
const WHITE = [3, 8, 15, 20, 33, 38, 45, 51, 58, 64, 74, 79, 90, 95];
const BUILDS = [[0.97, 0.95], [1, 1], [1.02, 1.05], [1.04, 1.16], [1.03, 1.22]];   // height, girth
const STANDING = ['watching', 'hips', 'collar', 'bareheaded', 'watching', 'folded', 'collar', 'hips'];
const BENCH_X = 33.42;
const CALM = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// Who stands where: { side, x, z, yaw, pose, number, skin, build, phase }.
// Benches run between the thirties; men stand in twos and threes between
// them and the edge of the bench area, looking at the play or at each other.
export function lineup(benches) {
  const random = makeRandom(8117), men = [];
  const clear = (x, z, gap) => men.every(m => Math.hypot(m.x - x, m.z - z) > gap);
  for (const side of [1, -1]) {
    const numbers = side > 0 ? NAVY : WHITE;
    const add = (x, z, yaw, pose) => men.push({
      side, x, z, yaw, pose, number: 0,
      skin: SKIN_TONES[Math.floor(random() * SKIN_TONES.length)], build: BUILDS[Math.floor(random() * BUILDS.length)],
      phase: random() * 6.283, glove: random() < 0.6, cleat: random() < 0.55,
    });
    const toField = -side * Math.PI / 2;
    for (const centre of benches) {
      for (const seat of [-3.7, -2.6, -1.2, 0.3, 1.5, 2.9, 4.0]) {
        if (random() < 0.42) continue;
        add(side * BENCH_X, centre + seat + (random() - 0.5) * 0.3, toField + (random() - 0.5) * 0.5, random() < 0.6 ? 'seated' : 'waiting');
      }
    }
    for (let group = 0, tries = 0; group < 15 && tries < 200; tries++) {
      const x = side * (30.4 + random() * 1.8), z = sceneZ(35 + random() * 50);
      if (!clear(x, z, 1.5)) continue;
      group++;
      const n = 1 + Math.floor(random() * 3.2);
      for (let i = 0; i < n; i++) {
        const mx = x + side * (i === 1 ? 0.25 : 0) + (random() - 0.5) * 0.3, mz = z + (i - (n - 1) / 2) * (0.85 + random() * 0.25);
        if (!clear(mx, mz, 0.72)) continue;
        // In a group of three the outer two turn half toward the middle.
        const turn = n > 1 ? -side * (i - (n - 1) / 2) * 0.55 : (random() - 0.5) * 0.7;
        add(mx, mz, toField + turn, n === 1 && random() < 0.45 ? 'kneeling' : STANDING[Math.floor(random() * STANDING.length)]);
      }
    }
    // Numbers down the line: the two men who share one stand far apart.
    men.filter(m => m.side === side).sort((a, b) => a.z - b.z).forEach((m, i) => { m.number = numbers[(i * 5 + 3) % numbers.length]; });
  }
  return men;
}

const VERTEX_PARS = /* glsl */`
attribute vec2 surface;
attribute float open;
attribute vec4 subCell;    // his cell in the atlas, his phase, how high he hops
attribute vec4 subSkin;    // skin; gloves (1: light) + shoes (2: light) + side (4: a visitor)
uniform vec4 subAtlas;     // the scale of a cell, the home side's cell
uniform vec2 subAway;      // the visitors' cell
uniform vec4 subPlaces;    // the painted faces' cell, the white texel
uniform float subTime;
varying vec2 vSubSurface;
`;

// A coarse copy of one man: the vertices of each part that fall in the same
// cell of space, and in the same third of their piece of the jersey atlas (so
// that no triangle runs across a seam of it), become one at their middle.
// The helmet joins the body as paint of the side's own colour (open: 4), its
// bars as they are. Its cells are finer and centred on it, and it is drawn out
// to its own size again afterwards: middles lie inside a curve, and in the
// body's cells a round shell shrinks to a flat disc.
const SHELL = new THREE.Color(1, 1, 1);
export function coarsen(body, helmet, cell = 0.11) {
  const seen = new Map(), out = { position: [], normal: [], uv: [], color: [], surface: [], open: [] }, counts = [], index = [];
  const extent = box => box.getSize(new THREE.Vector3()), whole = new THREE.Box3(), middle = new THREE.Vector3(), shells = new Set();
  if (helmet) {
    const { position, surface } = helmet.attributes;
    for (let i = 0; i < position.count; i++) if (surface.getX(i) < 0.25) whole.expandByPoint(new THREE.Vector3().fromBufferAttribute(position, i));
    whole.getCenter(middle);
  }
  for (const g of helmet ? [body, helmet] : [body]) {
    const a = g.attributes, to = new Int32Array(a.position.count);
    for (let i = 0; i < to.length; i++) {
      const hard = g === helmet, shell = hard && a.surface.getX(i) < 0.25;
      const x = a.position.getX(i), y = a.position.getY(i), z = a.position.getZ(i), u = hard ? 0.5 : a.uv.getX(i), v = hard ? -1 : a.uv.getY(i);
      const open = shell ? 4 : a.open.getX(i);
      const c = shell ? cell * 0.62 : cell, o = shell ? middle : { x: 0, y: 0, z: 0 };
      const key = [Math.round((x - o.x) / c), Math.round((y - o.y) / c), Math.round((z - o.z) / c), Math.floor(u * 3), v < 0 ? 0 : v < 0.365 ? 1 : 2, open, hard ? (shell ? 1 : 2) : 0].join();
      let at = seen.get(key);
      if (at === undefined) {
        seen.set(key, at = counts.length);
        counts.push(0);
        for (const [name, size] of [['position', 3], ['normal', 3], ['uv', 2], ['color', 3], ['surface', 2], ['open', 1]]) for (let k = 0; k < size; k++) out[name].push(0);
        out.open[at] = open;
        if (shell) shells.add(at);
      }
      to[i] = at;
      counts[at]++;
      const tone = shell ? SHELL : { r: a.color.getX(i), g: a.color.getY(i), b: a.color.getZ(i) };
      [x, y, z].forEach((c, k) => { out.position[at * 3 + k] += c; });
      [a.normal.getX(i), a.normal.getY(i), a.normal.getZ(i)].forEach((c, k) => { out.normal[at * 3 + k] += c; });
      [tone.r, tone.g, tone.b].forEach((c, k) => { out.color[at * 3 + k] += c; });
      [u, v].forEach((c, k) => { out.uv[at * 2 + k] += c; });
      [a.surface.getX(i), a.surface.getY(i)].forEach((c, k) => { out.surface[at * 2 + k] += c; });
    }
    for (let i = 0; i < g.index.count; i += 3) {
      const [p, q, r] = [0, 1, 2].map(k => to[g.index.getX(i + k)]);
      if (p !== q && q !== r && r !== p) index.push(p, q, r);
    }
  }
  for (const [name, size] of [['position', 3], ['uv', 2], ['color', 3], ['surface', 2]]) counts.forEach((n, at) => { for (let k = 0; k < size; k++) out[name][at * size + k] /= n; });
  if (shells.size) {
    const now = new THREE.Box3(), centre = new THREE.Vector3();
    for (const at of shells) now.expandByPoint(new THREE.Vector3().fromArray(out.position, at * 3));
    now.getCenter(centre);
    const grow = extent(whole).divide(extent(now)).toArray(), from = centre.toArray(), onto = middle.toArray();
    for (const at of shells) for (let k = 0; k < 3; k++) out.position[at * 3 + k] = onto[k] + (out.position[at * 3 + k] - from[k]) * grow[k];
  }
  const g = new THREE.BufferGeometry();
  for (const [name, size] of [['position', 3], ['normal', 3], ['uv', 2], ['color', 3], ['surface', 2], ['open', 1]]) g.setAttribute(name, new THREE.Float32BufferAttribute(out[name], size));
  g.setIndex(index);
  g.normalizeNormals();
  return g;
}

const glsl = hex => { const c = new THREE.Color(hex); return `vec3(${[c.r, c.g, c.b].map(v => v.toFixed(4)).join(', ')})`; };

function dress(material, uniforms, helmet) {
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    const swap = (stage, from, to) => {
      if (!shader[stage].includes(from)) throw new Error('Substitute shader chunk not found: ' + from);
      shader[stage] = shader[stage].replace(from, to);
    };
    swap('vertexShader', '#include <common>', '#include <common>\n' + VERTEX_PARS);
    if (!helmet) {
      // The uv is a place in one of four cells (figures.js CELLS).
      swap('vertexShader', '#include <uv_vertex>', `#include <uv_vertex>
  vMapUv = uv.y < -0.5 ? subPlaces.zw : uv.x > 3.5 ? subPlaces.xy + (uv - vec2(4.0, 0.0)) * subAtlas.xy
    
    : uv.x > 1.5 ? (subSkin.w > 3.5 ? subAway : subAtlas.zw) + (uv - vec2(2.0, 0.0)) * subAtlas.xy : subCell.xy + uv * subAtlas.xy;`);
      swap('vertexShader', '#include <color_vertex>', `#include <color_vertex>
  if (open > 3.5) vColor *= subSkin.w > 3.5 ? ${glsl(CLUBS.visitors.shell)} : ${glsl(CLUBS.home.shell)};
  else if (open > 2.5) vColor *= mod(subSkin.w, 4.0) > 1.5 ? vec3(0.78, 0.78, 0.76) : vec3(0.012, 0.013, 0.015);
  else if (open > 1.5) vColor *= mod(subSkin.w, 2.0) > 0.5 ? vec3(0.76, 0.76, 0.74) : subSkin.w > 3.5 ? ${glsl(CLUBS.visitors.primary)} : ${glsl(CLUBS.home.primary)};
  else if (open > 0.5) vColor *= subSkin.rgb;`);
    } else {
      // The two sides' shells lie side by side.
      swap('vertexShader', '#include <uv_vertex>', '#include <uv_vertex>\n  vMapUv.x = (vMapUv.x + step(3.5, subSkin.w)) * 0.5;');
    }
    swap('vertexShader', '#include <begin_vertex>', `#include <begin_vertex>
  vSubSurface = surface;
  {
    // He shifts his weight from foot to foot and breathes; the feet stay put.
    float up = smoothstep(0.1, 2.0, position.y), t = subTime * 0.7 + subCell.z;
    transformed.x += up * (0.022 * sin(t) + 0.009 * sin(t * 2.7 + 1.0));
    transformed.z += up * 0.012 * sin(t * 1.3 + 2.0);
    transformed.y += subCell.w * abs(sin(subTime * 6.5 + subCell.z)) * 0.22;
  }`);
    swap('fragmentShader', '#include <common>', '#include <common>\nvarying vec2 vSubSurface;');
    swap('fragmentShader', '#include <roughnessmap_fragment>', 'float roughnessFactor = vSubSurface.x;');
    swap('fragmentShader', '#include <metalnessmap_fragment>', 'float metalnessFactor = vSubSurface.y;');
    // The same fill the players get from the sky and the grass.
    swap('fragmentShader', '#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * 0.12;');
    applyBowlShade(shader);
  };
  material.customProgramCacheKey = () => 'substitute-v2-' + helmet;
  return material;
}

const _frustum = new THREE.Frustum(), _view = new THREE.Matrix4(), _sphere = new THREE.Sphere(new THREE.Vector3(), 1.45), _matrix = new THREE.Matrix4(), _colour = new THREE.Color(), _eye = new THREE.Vector3();

// `benches`: the scene z of the middle of each bench. `shadowOnly` and
// `caster` are how the stadium draws the stand-ins that cast the shadows.
export function buildSubstitutes(parent, benches, { shadowOnly, caster }) {
  const men = lineup(benches), group = new THREE.Group();
  group.name = 'stadium:substitutes';
  parent.add(group);

  const specs = [...NAVY.map(n => ['offense', n]), ...WHITE.map(n => ['defense', n])]
    .map(([team, number]) => ({ id: 'sub' + team[0] + number, number, team, role: 'lb', substitute: true }));
  const atlas = buildJerseyAtlas(specs, { scale: 0.5, game: true });
  atlas.texture.anisotropy = 4;
  const uniforms = {
    subAtlas: { value: new THREE.Vector4(...atlas.scale, ...atlas.shared) },
    subAway: { value: new THREE.Vector2(...atlas.sharedAway) },
    subPlaces: { value: new THREE.Vector4(...atlas.faces, ...atlas.white) },
    subTime: { value: 0 },
  };
  const cloth = dress(new THREE.MeshStandardMaterial({ map: atlas.texture, vertexColors: true }), uniforms, false);
  const shell = dress(new THREE.MeshStandardMaterial({ map: helmetTexture(true), vertexColors: true, envMapIntensity: 1.3 }), uniforms, true);

  men.forEach((m, i) => {
    const [h, w] = m.build;
    m.matrix = new THREE.Matrix4().compose(new THREE.Vector3(m.x, 0, m.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), m.yaw), new THREE.Vector3(w, m.pose === 'seated' || m.pose === 'waiting' ? 1 : h, w));
    m.cell = atlas.offsets.get('sub' + (m.side > 0 ? 'o' : 'd') + m.number);
    m.thin = i % 2 === 1;   // left out on Performance
  });

  const low = createGeometries({ low: true }), full = createGeometries(), poses = {};
  for (const name of SUBSTITUTE_POSES) {
    const { body, helmet, proxy } = bakeSubstitute(name, low);
    const crowd = name === 'cheering' ? men.filter(m => m.pose !== 'seated').length : men.filter(m => m.pose === name).length;
    // Three sets: near men (body, helmet), far ones (one coarse mesh) and close ones.
    const fine = bakeSubstitute(name, full, true);
    const sets = [[[body, cloth], [helmet, shell]], [[coarsen(body, helmet), cloth]], [[fine.body, cloth], [fine.helmet, shell]]].map(parts => {
      const cells = new THREE.InstancedBufferAttribute(new Float32Array(crowd * 4), 4), skins = new THREE.InstancedBufferAttribute(new Float32Array(crowd * 4), 4);
      const meshes = [];
      for (const [geometry, material] of parts) {
        if (!geometry) continue;
        geometry.setAttribute('subCell', cells);
        geometry.setAttribute('subSkin', skins);
        const mesh = new THREE.InstancedMesh(geometry, material, crowd);
        mesh.name = 'stadium:substitutes';
        mesh.count = 0;
        mesh.frustumCulled = false; mesh.matrixAutoUpdate = false;
        mesh.receiveShadow = true;
        group.add(mesh);
        meshes.push(mesh);
      }
      return { meshes, cells, skins };
    });
    // The stand-ins cast for everybody, seen or not: a hundred and fifty
    // triangles each, into the sun's shadow map alone.
    const cast = shadowOnly(new THREE.InstancedMesh(proxy, caster, Math.max(1, crowd)));
    cast.name = 'stadium:substitutes-shadow';
    cast.matrixAutoUpdate = false; cast.frustumCulled = false;
    cast.count = 0;
    group.add(cast);
    poses[name] = { near: sets[0], far: sets[1], close: sets[2], cast };
  }
  for (const g of [...Object.values(low), ...Object.values(full)]) g.dispose();

  // Soft darkening under every man, which the lamps do not otherwise give: a
  // wide pool of it and a small deep one between his feet, so that he stands
  // on the grass in the shade too. (A seated man's feet are out in front of
  // him.) And one along the foot of every bench.
  const blobs = new ContactShadows();
  for (const m of men) {
    const out = m.pose === 'seated' || m.pose === 'waiting' ? 0.42 : 0, x = m.x + Math.sin(m.yaw) * out, z = m.z + Math.cos(m.yaw) * out;
    blobs.add(x, z, 1.25, 1.25, { strength: 0.42 });
    blobs.add(x, z, 0.62, 0.62, { strength: 0.6 });
  }
  for (const side of [-1, 1]) for (const z of benches) blobs.add(side * 33.5, z, 2, 10.6, { strength: 0.85 });
  blobs.build(group);

  let level = 1, key = '', cheering = 0;
  const seen = new Uint8Array(men.length);
  const poseOf = m => cheering && m.side > 0 && m.pose !== 'seated' ? 'cheering' : m.pose;
  const fill = () => {
    for (const [name, { near, far, close, cast }] of Object.entries(poses)) {
      let all = 0;
      const here = men.map((m, i) => i).filter(i => poseOf(men[i]) === name && !(level < 1 && men[i].thin));
      for (const i of here) cast.setMatrixAt(all++, men[i].matrix);
      cast.count = all; cast.visible = all > 0; cast.instanceMatrix.needsUpdate = true;
      for (const [set, { meshes, cells, skins }] of [[1, near], [2, far], [3, close]]) {
        let n = 0;
        for (const i of here) {
          const m = men[i];
          if (seen[i] !== set) continue;
          for (const mesh of meshes) mesh.setMatrixAt(n, m.matrix);
          cells.setXYZW(n, m.cell[0], m.cell[1], m.phase, name === 'cheering' && !CALM ? 1 : 0);
          _colour.set(m.skin);
          skins.setXYZW(n, _colour.r, _colour.g, _colour.b, (m.glove ? 1 : 0) + (m.cleat ? 2 : 0) + (m.side < 0 ? 4 : 0));
          n++;
        }
        for (const mesh of meshes) { mesh.count = n; mesh.visible = n > 0; mesh.instanceMatrix.needsUpdate = true; }
        cells.needsUpdate = skins.needsUpdate = true;
      }
    }
  };
  return {
    group, men, poses,
    // Performance keeps every second man.
    setQuality(props) { level = props; key = ''; },
    // `cheer`: whether the home side has scored or made a first down.
    update(dt, camera, cheer = false) {
      if (!CALM) uniforms.subTime.value = (uniforms.subTime.value + dt) % 3600;
      cheering = cheer ? 1 : 0;
      if (camera) {
        camera.updateMatrixWorld();
        _frustum.setFromProjectionMatrix(_view.multiplyMatrices(camera.projectionMatrix, _matrix.copy(camera.matrixWorld).invert()));
      }
      // 0 out of view, 1 near, 2 far: under a fourteenth of the picture's height, 3 close: over a fifth.
      const reach = camera ? 14 / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) : 1e9;
      men.forEach((m, i) => {
        _sphere.center.set(m.x, 1, m.z);
        const away = camera ? _eye.setFromMatrixPosition(camera.matrixWorld).distanceTo(_sphere.center) : reach / 2;
        seen[i] = camera && !_frustum.intersectsSphere(_sphere) ? 0 : away > reach ? 2 : away < reach * 5 / 14 && level > 0 ? 3 : 1;
      });
      const next = level + ':' + cheering + ':' + seen.join('');
      if (next === key) return;
      key = next;
      fill();
    },
  };
}
