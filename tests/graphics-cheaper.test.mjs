import test from 'node:test';
import assert from 'node:assert/strict';
const THREE = await import('../dist/vendor/three.module.js').catch(() => null);
const gfxTest = (name, fn) => test(name, { skip: THREE ? false : 'vendored three.js not present (run npm run check)' }, fn);

gfxTest('the soft shadow filter reads the map through a spline whose weights sum to one', async () => {
  const { SOFT_SHADOW } = await import('../dist/js/env/softshadow.js');
  const chunk = THREE.ShaderChunk.shadowmap_pars_fragment;
  assert.ok(chunk.includes(SOFT_SHADOW), 'in three.js\'s own shader');
  assert.equal(chunk.split('#elif defined( SHADOWMAP_TYPE_PCF_SOFT )').length, 2, 'in place of three.js\'s filter, not beside it');
  assert.ok(chunk.indexOf('SHADOWMAP_TYPE_VSM') > chunk.indexOf(SOFT_SHADOW), 'and what follows is still there');
  // The same weights as the shader's: a shadow's edge moves without a step from texel to texel.
  const weights = f => [0.5 * (0.5 - f) ** 2, 0.75 - f * f, 0.5 * (0.5 + f) ** 2];
  for (const f of [-0.5, -0.2, 0, 0.31, 0.5]) assert.ok(Math.abs(weights(f).reduce((a, b) => a + b) - 1) < 1e-12);
  assert.deepEqual(weights(0.5).slice(1), weights(-0.5).slice(0, 2));
});

gfxTest('rough surfaces read the environment from tiles in the part of its texture three.js leaves empty', async () => {
  await import('../dist/js/env/softenv.js');
  const cube = THREE.ShaderChunk.cube_uv_reflection_fragment;
  assert.ok(cube.includes('softEnvTile') && cube.includes('bilinearCubeUV'), 'glossy ones still read the cube');
  assert.ok(THREE.ShaderChunk.envmap_physical_pars_fragment.includes('softEnvTile'));
  // Three.js's layout for a cube of 256: each size twice as high as a face, below the one before; the
  // smallest repeated to the right, once a blur. The tiles' corner must not touch any of it.
  const size = 256, corner = { x0: 1.5 * size, x1: 1.5 * size + 8 * 48, y0: 2 * size, y1: 2 * size + 2 * 48 };
  assert.ok(corner.x1 <= 3 * size && corner.y1 <= 4 * size, 'inside the texture');
  const rects = [];
  for (let face = size; face >= 16; face /= 2) rects.push({ x0: 0, x1: 3 * face, y0: 4 * (size - face), y1: 4 * (size - face) + 2 * face });
  for (let extra = 1; extra <= 6; extra++) rects.push({ x0: extra * 48, x1: extra * 48 + 48, y0: 4 * (size - 16), y1: 4 * size });
  for (const r of rects) assert.ok(r.x1 <= corner.x0 || r.x0 >= corner.x1 || r.y1 <= corner.y0 || r.y0 >= corner.y1, JSON.stringify(r));
});

gfxTest('a coarse copy keeps the shape and drops its triangles', async () => {
  const { clustered } = await import('../dist/js/env/common.js');
  const ball = new THREE.SphereGeometry(1, 48, 32), coarse = clustered(ball, 0.35);
  assert.ok(coarse.index.count * 4 < ball.index.count);
  coarse.computeBoundingBox();
  for (const axis of ['x', 'y', 'z']) assert.ok(coarse.boundingBox.max[axis] > 0.85 && coarse.boundingBox.min[axis] < -0.85);
  const n = coarse.attributes.normal, p = coarse.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const away = (p.getX(i) * n.getX(i) + p.getY(i) * n.getY(i) + p.getZ(i) * n.getZ(i)) / Math.hypot(p.getX(i), p.getY(i), p.getZ(i));
    assert.ok(away > 0.9, 'its normals still point outward');
  }
});

gfxTest('a far substitute keeps the size of his helmet', async () => {
  const { coarsen } = await import('../dist/js/env/substitutes.js');
  const part = (geometry, surface) => {
    const g = geometry, n = g.attributes.position.count;
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(0.5), 3));
    g.setAttribute('surface', new THREE.BufferAttribute(new Float32Array(n * 2).fill(surface), 2));
    g.setAttribute('open', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
    return g;
  };
  const shell = part(new THREE.SphereGeometry(0.17, 32, 24).translate(0.02, 1.9, 0.03), 0.1), body = part(new THREE.CapsuleGeometry(0.25, 1.1, 8, 24).translate(0, 0.9, 0), 0.8);
  const far = coarsen(body, shell), p = far.attributes.position, box = new THREE.Box3(), at = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) if (at.fromBufferAttribute(p, i).y > 1.72) box.expandByPoint(at);
  const size = box.getSize(new THREE.Vector3());
  // (Averaging each cell's corners pulled a round shell in to a flat disc.)
  assert.ok(size.x > 0.31 && size.z > 0.31, `the far helmet is ${size.x.toFixed(2)} by ${size.z.toFixed(2)}`);
  assert.ok(box.max.y > 2.05, `and reaches ${box.max.y.toFixed(2)}`);
  assert.ok(far.index.count * 3 < shell.index.count + body.index.count);
});

gfxTest('contact shadows are painted as light on dark, as an alpha map is read', async () => {
  const stops = [], context = new Proxy({}, { get: (t, k) => k in t ? t[k] : k === 'createRadialGradient' ? () => ({ addColorStop: (at, color) => stops.push([at, color]) }) : () => {}, set: (t, k, v) => { t[k] = v; return true; } });
  const before = globalThis.document;
  globalThis.document = { createElement: () => ({ width: 0, height: 0, style: {}, getContext: () => context }) };
  try {
    const { ContactShadows } = await import('../dist/js/env/common.js'), shadows = new ContactShadows(), group = new THREE.Group();
    shadows.add(1, 2, 3, 4, { strength: 0.5 });
    const mesh = shadows.build(group);
    assert.equal(mesh.count, 1);
    assert.ok(mesh.material.alphaMap);
  } finally { globalThis.document = before; }
  const green = color => new THREE.Color(color).g;
  assert.equal(green(stops[0][1]), 1, 'darkest in the middle');
  assert.equal(green(stops.at(-1)[1]), 0, 'and nothing at the edge');
  for (let i = 1; i < stops.length; i++) assert.ok(green(stops[i][1]) < green(stops[i - 1][1]));
});
