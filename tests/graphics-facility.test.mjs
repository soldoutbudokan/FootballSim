import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// The practice facility and its sky, built without a page. The vendored
// renderer is not committed (`npm run check` downloads it): without it these
// are skipped. Canvas textures draw on a do-nothing 2D context.
const THREE = await import('../dist/vendor/three.module.js').catch(() => null);
const facilityTest = (name, fn) => test(name, { skip: THREE ? false : 'vendored three.js not present (run npm run check)' }, fn);
const noop = new Proxy(function () {}, { get: (t, k) => (k === 'width' ? 10 : k === 'data' ? new Uint8ClampedArray(4) : noop), apply: () => noop, set: () => true });
const context = new Proxy({}, { get: (t, k) => (k in t ? t[k] : noop), set: (t, k, v) => { t[k] = v; return true; } });
globalThis.document ??= { createElement: () => ({ width: 0, height: 0, style: {}, getContext: () => context }) };
const load = async () => ({
  common: await import('../dist/js/env/common.js'),
  facility: await import('../dist/js/env/facility.js'),
  props: await import('../dist/js/env/props.js'),
  landscape: await import('../dist/js/env/landscape.js'),
  sky: await import('../dist/js/env/sky.js'),
  bowl: await import('../dist/js/env/bowl.js'),
  venue: await import('../dist/js/env/venueshadow.js'),
});
const meshes = root => { const list = []; root.traverse(o => { if (o.isMesh) list.push(o); }); return list; };
const compiled = material => {
  const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
  material.onBeforeCompile(shader);
  return shader;
};

facilityTest('the sky is drawn after the opaque scene and before the grass tufts', async () => {
  const { sky: { SkyDome } } = await load();
  const dome = new SkyDome(new THREE.Scene());
  // It sits on the far plane and is depth tested: drawn late it shades only what nothing covered.
  assert.ok(dome.mesh.renderOrder > 1 && dome.mesh.renderOrder < 4, 'after the turf (1), before the tufts (4)');
  assert.equal(dome.mesh.material.depthTest, true);
  assert.equal(dome.clone().material, dome.mesh.material, 'the environment map draws the same sky');
  // The heaped clouds on the horizon cost only the low sky, and go with the cloud layer.
  assert.match(dome.mesh.material.fragmentShader, /if \(direction\.y < 0\.2 && cloudOpacity > 0\.0\)/);
});

facilityTest('the tree line is one draw of three rings, and its empty texels are the colour of its leaves', async () => {
  const { landscape } = await load();
  const group = new THREE.Group();
  landscape.buildTreeLine(group);
  const [ring, ...more] = meshes(group);
  assert.equal(more.length, 0, 'one draw');
  assert.equal(ring.material.side, THREE.BackSide);
  assert.ok(ring.geometry.boundingSphere.radius > 450, 'the farthest ring is in it');
  // Mip-mapped, black empty texels would outline every crown in black.
  const data = ring.material.map.image.data;
  let empty = 0, black = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]) continue;
    empty++;
    if (data[i] === 0 && data[i + 2] === 0) black++;
  }
  assert.ok(empty > 0 && black === 0, `${black} of ${empty} empty texels are black`);
});

facilityTest('trees: every tier draws more of them, within a card budget', async () => {
  const { landscape } = await load();
  const group = new THREE.Group();
  const trees = landscape.buildTrees(group);
  const geometry = trees.mesh.geometry;
  // Cards cut to their painting cost six triangles where a square cost two,
  // and the belts' edges add trees and shrubs: 110k triangles (63k before)
  // for 44% fewer leaf pixels. Far crowns of whole lobes keep it there.
  assert.ok(geometry.index.count / 3 < 125000, `${geometry.index.count / 3} triangles`);
  let last = 0;
  for (const share of landscape.TREE_TIERS) {
    trees.setCount(share);
    assert.ok(geometry.drawRange.count > last, `${share} draws more than the tier below`);
    last = geometry.drawRange.count;
  }
  assert.equal(last, geometry.index.count, 'the top tier draws them all');
});

facilityTest('plain parts of a palette batch fold into one draw; textured, weathered and see-through ones keep theirs', async () => {
  const { common: { StaticBatch, standard, weathered, canvasTexture }, facility: { palette } } = await load();
  const red = standard('#ff0000', 0.3, 0.6), blue = standard('#0000ff', 0.9, 0), cloth = standard('#00ff00', 0.8, 0, { side: THREE.DoubleSide });
  const skin = standard('#804020', 0.7, 0, { emissive: '#804020', emissiveIntensity: 0.22 });
  const tinted = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.6 });
  const stone = weathered(standard('#a0a0a0', 0.95, 0.01), 5, 0.3);
  const sign = new THREE.MeshStandardMaterial({ map: canvasTexture(4, 4, () => {}) });
  const glass = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.5 });
  const batch = new StaticBatch('test', palette);
  for (const material of [red, blue, cloth, skin, stone, sign, glass]) batch.box(material, 0, 0, 0, 1, 1, 1);
  batch.box(tinted, 0, 0, 0, 1, 1, 1, 0, new THREE.Color(0.5, 0.25, 1));
  const parent = new THREE.Group();
  const built = batch.build(parent);
  const front = built.find(m => m.material === palette()), double = built.find(m => m.material === palette(THREE.DoubleSide));
  assert.ok(front && double, 'one palette draw per side');
  assert.equal(built.length, 5, 'front, double-sided, weathered, textured, see-through');
  for (const material of [stone, sign, glass]) assert.ok(built.some(m => m.material === material));
  // Five boxes in the front palette: red, blue, skin, tinted; the cloth double-sided.
  const paint = front.geometry.attributes.paint, color = front.geometry.attributes.color;
  assert.equal(paint.count, 4 * 24);
  assert.deepEqual([...paint.array.slice(0, 4)].map(v => +v.toFixed(3)), [0.3, 0.6, 0, 0], 'roughness, metalness, glow, lamp');
  assert.deepEqual([color.getX(0), color.getY(0), color.getZ(0)], [red.color.r, red.color.g, red.color.b]);
  assert.ok(Math.abs(paint.getZ(2 * 24) - 0.22) < 1e-6, 'a figure\'s own-colour glow is kept');
  assert.ok(Math.abs(color.getZ(3 * 24) - 1) < 1e-6 && Math.abs(color.getX(3 * 24) - 0.5) < 1e-6, 'a tint is multiplied in where the material takes vertex colours');
  assert.equal(double.geometry.attributes.paint.count, 24);
});

facilityTest('the palette reads its paint, glows with the lamps and takes the baked sun shadow', async () => {
  const { common: { patchShader }, facility: { palette, buildLightPoles }, common: { ContactShadows } } = await load();
  const shader = compiled(palette());
  assert.match(shader.vertexShader, /vPaint = paint;/);
  for (const line of ['roughnessFactor = vPaint.x;', 'metalnessFactor = vPaint.y;', 'paletteLamp * vPaint.w']) assert.ok(shader.fragmentShader.includes(line), line);
  assert.ok(shader.fragmentShader.includes('bowlShade(') && 'venueShadow' in shader.uniforms, 'under the baked shadow');
  assert.notEqual(palette().customProgramCacheKey(), new THREE.MeshStandardMaterial().customProgramCacheKey());
  assert.throws(() => patchShader('void main() {}', [['#include <nothing>', '']]), /not found/);
  // The poles' lenses glow as the lamp lens does, whatever sets it.
  const { lens } = buildLightPoles(new THREE.Group(), new ContactShadows());
  lens.emissiveIntensity = 9;
  const glow = shader.uniforms.paletteLamp.value;
  assert.ok(Math.abs(glow.b - 9 * lens.emissive.b) < 1e-6);
  lens.emissiveIntensity = 0;
  assert.equal(shader.uniforms.paletteLamp.value.b, 0);
});

facilityTest('each light pole is one draw, and one hidden from the camera still casts its shadow', async () => {
  const { facility: { buildLightPoles }, common: { ContactShadows } } = await load();
  const group = new THREE.Group();
  const { poles, heads } = buildLightPoles(group, new ContactShadows());
  assert.equal(poles.length, 4);
  assert.equal(heads.length, 4);
  assert.equal(meshes(group).length, 4, 'no separate shadow copies');
  for (const pole of poles) {
    const [mesh] = pole.meshes, own = mesh.material;
    assert.equal(pole.meshes.length, 1);
    assert.ok(mesh.castShadow);
    assert.ok([...mesh.geometry.attributes.paint.array].some((v, i) => i % 4 === 3 && v === 1), 'its lenses are lamps');
    pole.hide(true);
    assert.ok(mesh.visible && mesh.castShadow, 'still in the shadow maps');
    assert.equal(mesh.material.colorWrite, false);
    assert.equal(mesh.material.depthWrite, false);
    pole.hide(false);
    assert.equal(mesh.material, own);
  }
});

facilityTest('the facility is drawn in a few dozen calls: a draw or two a prop', async () => {
  const { facility, props, landscape, common: { ContactShadows } } = await load();
  const group = new THREE.Group(), shadows = new ContactShadows();
  const sideline = props.buildSidelineProps(group, shadows);
  const count = root => meshes(root).length;
  // Eleven props, the trainer's tent with a double-sided roof, and the play clock's face.
  assert.ok(count(sideline.essential) + count(sideline.detail) <= 13, `${count(sideline.essential) + count(sideline.detail)} sideline draws`);
  const byName = {};
  for (const mesh of meshes(group)) byName[mesh.name] = (byName[mesh.name] || 0) + 1;
  for (const [name, n] of Object.entries(byName)) assert.ok(n <= (name === 'trainer-tent' ? 2 : 1), `${name}: ${n}`);
  const building = new THREE.Group();
  facility.buildTeamBuilding(building, shadows);
  facility.buildFilmTower(building, shadows);
  landscape.buildParking(building, shadows);
  const names = meshes(building).map(m => m.name);
  assert.equal(names.filter(n => n === 'film-tower').length, 1);
  assert.equal(names.filter(n => n === 'cars').length, 1, 'body, glass and tyres in one');
  assert.ok(names.filter(n => n === 'team-building').length <= 4, 'the plain parts, the panels, the doors\' glass and the concrete');
});

facilityTest('the baked sun shadow: drawn once per light, never from a sun below 16 degrees, its casters out of the sun\'s own map', async () => {
  const { venue: { VenueShadow }, bowl: { BOWL } } = await load();
  let renders = 0;
  const renderer = { getRenderTarget: () => null, setRenderTarget() {}, clear() {}, render() { renders++; } };
  const shadow = new VenueShadow(renderer);
  // A depth-compare sampler with nothing (or anything but a depth map) bound draws nothing at all.
  assert.ok(BOWL.venueShadow.value?.isDepthTexture && BOWL.venueShadow.value.compareFunction, 'the stadium and the night bind a map too');
  const root = new THREE.Group();
  const wall = new THREE.Mesh(new THREE.BoxGeometry(10, 8, 1), new THREE.MeshStandardMaterial());
  wall.name = 'wall';
  wall.castShadow = true;
  const veil = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshStandardMaterial({ transparent: true }));
  veil.name = 'wall';
  const other = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
  other.castShadow = true;
  root.add(wall, veil, other);
  shadow.add(root, mesh => mesh.name === 'wall');
  assert.equal(shadow.casters.length, 1, 'see-through and unnamed meshes are left out');
  // Golden hour: 9 degrees would shade the whole main field from the west belt.
  const low = new THREE.Vector3(Math.sin(THREE.MathUtils.degToRad(292)), Math.tan(THREE.MathUtils.degToRad(9)), -Math.cos(THREE.MathUtils.degToRad(292))).normalize();
  shadow.setSun(low);
  assert.ok(Math.abs(Math.asin(shadow.sun.y) - THREE.MathUtils.degToRad(16)) < 1e-6);
  shadow.setQuality(0);
  shadow.use(true, root);
  shadow.use(true, root);
  assert.equal(renders, 1, 'baked once, not per frame');
  assert.equal(shadow.target.width, 1024, 'Performance bakes a smaller map');
  assert.equal(BOWL.bowlOn.value, 2);
  assert.equal(wall.castShadow, false, 'out of the sun\'s own map while the bake is in use');
  assert.equal(other.castShadow, true);
  // The middle of the main field maps inside the baked map.
  const p = new THREE.Vector4(0, 0, -60, 1).applyMatrix4(BOWL.venueShadowMatrix.value);
  for (const v of [p.x, p.y, p.z]) assert.ok(v > 0 && v < 1, `${v} inside the map`);
  shadow.setSun(low);
  shadow.use(true, root);
  assert.equal(renders, 1, 'the same sun is not baked again');
  shadow.setQuality(2);
  shadow.use(true, root);
  assert.equal(renders, 2);
  assert.ok(BOWL.venueShadowBias.value.y > 0, 'soft taps from High up');
  shadow.use(false, root);
  assert.equal(BOWL.bowlOn.value, 0, 'at night nothing is baked');
  assert.equal(wall.castShadow, true, 'and the casters cast from the pole banks');
});

facilityTest('the indoor fieldhouse stands beyond the north-east trees, with its gable to the fields', async () => {
  const { facility: { LAYOUT, buildFieldhouse } } = await load();
  const group = new THREE.Group();
  const house = buildFieldhouse(group);
  const H = LAYOUT.fieldhouse;
  assert.ok(H.south > LAYOUT.fence.north + 40, 'outside the fence, beyond a belt of trees');
  assert.ok(H.crown > H.eaves && H.north - H.south >= 80, 'a barrel roof over a long hall');
  assert.equal(house.glazing.emissiveIntensity, 0, 'the clerestory is lit only after dark');
  const box = new THREE.Box3().setFromObject(house.group);
  assert.ok(Math.abs(box.max.y - H.crown) < 0.5);
});

facilityTest('after dark the water tower\'s beacon blinks, and the lot lamps are off by day', async () => {
  const { landscape } = await load();
  const group = new THREE.Group(), shadows = { add() {} };
  const horizon = landscape.buildHorizonBuildings(group);
  horizon.update(0.2, false);
  assert.equal(horizon.beacon.visible, false);
  horizon.update(0.2, true);
  assert.equal(horizon.beacon.visible, true);
  horizon.update(0.7, true);
  assert.equal(horizon.beacon.visible, false, 'once a second');
  const lot = landscape.buildParking(group, shadows);
  assert.equal(lot.glow.visible, false);
});

test('the facility paints only the club\'s own name and football\'s own words', async () => {
  for (const file of ['facility.js', 'landscape.js', 'props.js']) {
    const source = await readFile(new URL('../dist/js/env/' + file, import.meta.url), 'utf8');
    const painted = [...source.matchAll(/(?:fillText|fitText)\(c?,?\s*'([A-Za-z][A-Za-z' ]+)'/g)].map(m => m[1]);
    for (const text of painted) assert.ok(['P E R F O R M A N C E   C E N T E R'].includes(text), `${file} paints "${text}"`);
    assert.ok(!/fillText\(c?,?\s*"[A-Za-z]/.test(source), `${file}: no other lettering`);
  }
});
