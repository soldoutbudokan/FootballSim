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
