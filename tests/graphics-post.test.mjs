import test from 'node:test';
import assert from 'node:assert/strict';
// The image pipeline: the broadcast tone curve, its grade and the render
// targets. These need the vendored renderer, which is not committed (`npm
// run check` downloads it); on a fresh checkout they are skipped.
const THREE = await import('../dist/vendor/three.module.js').catch(() => null);
const post = THREE ? await import('../dist/js/env/post.js') : null;
const lighting = THREE ? await import('../dist/js/env/lighting.js') : null;
const vendored = (name, fn) => test(name, { skip: THREE ? false : 'vendored three.js not present (run npm run check)' }, fn);
const allPresets = () => [...Object.entries(lighting.PRESETS), ...Object.entries(lighting.STADIUM_PRESETS).map(([id, p]) => ['stadium ' + id, p])];
const srgb = y => y <= 0.0031308 ? y * 12.92 : 1.055 * Math.pow(y, 1 / 2.4) - 0.055;

vendored('the broadcast curve keeps mid grey, carries sunlit white to white and never folds back', () => {
  const { toneCurve, acesGrey } = post;
  // Without a grade it is the renderer's ACES fit, but for a softer roll into white.
  for (const x of [0.01, 0.18, 0.5]) assert.ok(Math.abs(toneCurve(x) - srgb(acesGrey(x))) < 1e-9);
  for (const x of [0.7, 2, 8]) assert.ok(Math.abs(toneCurve(x) - srgb(acesGrey(x))) < 0.03);
  for (const [id, p] of allPresets()) {
    const g = p.grade;
    assert.ok(g.white >= 1.5 && g.white <= 6, `${id}: white point ${g.white}`);
    // Exposures were set against the plain curve: the middle stays put.
    const grey = toneCurve(0.18, g), aces = srgb(acesGrey(0.18));
    assert.ok(Math.abs(grey - aces) < 0.02, `${id}: mid grey ${grey.toFixed(3)} against ${aces.toFixed(3)}`);
    // Sunlit paint (exposed about 0.7) reads white, not grey.
    assert.ok(toneCurve(0.7, g) >= 0.93, `${id}: exposed 0.7 reaches ${toneCurve(0.7, g).toFixed(3)}`);
    assert.ok(toneCurve(0.7, g) > srgb(acesGrey(0.7)) + 0.07, `${id}: whites brighter than the plain curve`);
    // Darker than the plain curve below mid grey (contrast), never by more than a fifth.
    assert.ok(toneCurve(0.05, g) <= srgb(acesGrey(0.05)) && toneCurve(0.05, g) > 0.8 * srgb(acesGrey(0.05)), `${id}: shadows`);
    let last = -1;
    for (let x = 0.004; x < g.white; x *= 1.03) {
      const v = toneCurve(x, g);
      assert.ok(v > last, `${id}: rises at ${x.toFixed(3)}`);
      assert.ok(v < 1, `${id}: nothing below the white point clips (${x.toFixed(3)})`);
      last = v;
    }
    assert.ok(toneCurve(g.white, g) > 0.998 && toneCurve(g.white * 4, g) > 0.9998, `${id}: the white point reaches white`);
  }
});

vendored('the composite carries the curve and normalises the split-tone tints', () => {
  const { PostPipeline, postSettings, BROADCAST_GLSL, whiteKnee, acesGrey } = post;
  const renderer = { capabilities: { maxSamples: 4 }, toneMappingExposure: 1, setRenderTarget() {}, render() {} };
  const pipeline = new PostPipeline(renderer);
  pipeline.configure(postSettings({ post: { bloom: 4, streak: true } }));
  assert.ok(pipeline.compositeMaterial.fragmentShader.includes(BROADCAST_GLSL));
  const grade = lighting.PRESETS.night.grade;
  pipeline.setGrade(grade);
  const u = pipeline.compositeMaterial.uniforms;
  assert.equal(u.whiteKnee.value, acesGrey(grade.white));
  assert.equal(whiteKnee(0), 1, 'no white point: the plain shoulder');
  for (const tint of [u.shadowTint.value, u.highlightTint.value]) {
    assert.ok(Math.abs(0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b - 1) < 1e-6, 'a tint turns the hue, it does not darken');
  }
  assert.ok(u.shadowTint.value.b > u.shadowTint.value.r && u.highlightTint.value.r > u.highlightTint.value.b);
  // A broadcast lens barely vignettes; the title and replay lenses do.
  const camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.25, 2600);
  camera.updateMatrixWorld();
  pipeline.setSize(640, 360);
  pipeline.render(new THREE.Scene(), camera, 1 / 60);
  assert.ok(Math.abs(u.vignette.value - grade.vignette * 0.4) < 1e-9);
  pipeline.render(new THREE.Scene(), camera, 1 / 60, { cinematic: true });
  assert.equal(u.vignette.value, grade.vignette);
  pipeline.dispose();
});
