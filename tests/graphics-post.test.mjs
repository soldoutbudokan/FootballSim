import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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
    // Darker than the plain curve below mid grey (contrast), never by more than 30 %.
    // (The stadium's and the night's are the stronger grades: their air is nearly clear.)
    assert.ok(toneCurve(0.05, g) <= srgb(acesGrey(0.05)) && toneCurve(0.05, g) > (/stadium|night/.test(id) ? 0.7 : 0.8) * srgb(acesGrey(0.05)), `${id}: shadows`);
    let last = -1;
    for (let x = 0.004; x < g.white; x *= 1.03) {
      const v = toneCurve(x, g);
      assert.ok(v > last, `${id}: rises at ${x.toFixed(3)}`);
      assert.ok(v < 1, `${id}: nothing below the white point clips (${x.toFixed(3)})`);
      last = v;
    }
    assert.ok(toneCurve(g.white, g) > 0.995 && toneCurve(g.white * 4, g) > 0.997, `${id}: the white point reaches white (254 of 255)`);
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

vendored('local exposure rides on the bloom pyramid, and runs it even without bloom', () => {
  const { PostPipeline, postSettings } = post;
  const passes = [];
  const renderer = {
    capabilities: { maxSamples: 4 }, toneMappingExposure: 1, target: null,
    setRenderTarget(target) { this.target = target; },
    render(scene) { passes.push({ target: this.target, material: scene.children[0]?.material, keyBase: scene.children[0]?.material.uniforms.keyBase?.value }); },
  };
  const pipeline = new PostPipeline(renderer);
  pipeline.configure(postSettings({ post: { bloom: 4 } }));
  pipeline.setSize(640, 360);
  const camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.25, 2600);
  camera.updateMatrixWorld();
  const scene = new THREE.Scene(), defines = () => Object.keys(pipeline.compositeMaterial.defines);
  pipeline.setGrade({ bloom: 0, local: 0.3, key: 0.1 });
  pipeline.render(scene, camera, 1 / 60);
  assert.ok(passes.some(p => p.material === pipeline.prefilterMaterial), 'the pyramid runs for the key alone');
  assert.ok(defines().includes('USE_LOCAL'));
  assert.equal(pipeline.compositeMaterial.uniforms.localKey.value, Math.log2(0.1));
  // The key at the top level is its neighbourhood's, not the pixel's own.
  const ups = passes.filter(p => p.material === pipeline.upMaterial);
  assert.equal(ups.at(-1).target, pipeline.bloomUp[0]);
  assert.equal(ups.at(-1).keyBase, 0);
  assert.ok(ups.slice(0, -1).every(p => p.keyBase > 0 && p.keyBase < 1));
  // The composite guards edges and caps the change.
  const shader = pipeline.compositeMaterial.fragmentShader;
  assert.ok(shader.includes('clamp((localKey - bloomTap.a) * localStrength, -0.6, 0.6)') && shader.includes('smoothstep(1.0, 2.5, abs(own - bloomTap.a))'));
  passes.length = 0;
  pipeline.setGrade({ bloom: 0, local: 0 });
  pipeline.render(scene, camera, 1 / 60);
  assert.ok(!passes.some(p => p.material === pipeline.prefilterMaterial), 'neither: no pyramid');
  assert.ok(!defines().includes('USE_LOCAL'));
  pipeline.dispose();
});

vendored('every preset sets its local exposure about the field', () => {
  for (const [id, p] of allPresets()) {
    const g = p.grade;
    assert.ok(g.local >= 0 && g.local <= 0.4, `${id}: local exposure ${g.local}`);
    assert.ok(g.key > 0.03 && g.key < 0.3, `${id}: key ${g.key}`);
  }
  // Under the lights at the facility the dark is the night itself: nothing lifts it.
  assert.equal(lighting.PRESETS.night.grade.local, 0);
});

vendored('Performance tone maps its materials with the same curve at ACES\'s cost, and the page draws its vignette', async () => {
  const { readFile } = await import('node:fs/promises');
  const { performanceGrey, toneCurve, PERFORMANCE_GRADE, PERFORMANCE_FIT } = post;
  const chunk = THREE.ShaderChunk.tonemapping_pars_fragment;
  const custom = chunk.slice(chunk.indexOf('vec3 CustomToneMapping( vec3 color ) {'));
  // Run for every fragment drawn: the ACES fit's own form and operations,
  // with its coefficients refitted, and nothing more.
  assert.ok(custom.includes('ACESInputMat * (color * (toneMappingExposure / 0.6))') && custom.includes('clamp(ACESOutputMat * (a / b), 0.0, 1.0)'));
  for (const k of PERFORMANCE_FIT) assert.ok(custom.includes(String(Math.abs(k))), `coefficient ${k} in the chunk`);
  assert.ok(!custom.includes('pow(') && !custom.includes('sqrt(') && !custom.includes('broadcast'), 'no more work than ACES');
  // On grey it follows the composite's curve with Performance's grade.
  let last = -1, worst = 0;
  for (let x = 0.004; x < 6; x *= 1.03) {
    const v = srgb(performanceGrey(x)), want = toneCurve(x, PERFORMANCE_GRADE);
    worst = Math.max(worst, Math.abs(v - want));
    assert.ok(v >= last, `rises at ${x.toFixed(3)}`);
    if (x < 0.95 * PERFORMANCE_GRADE.white) assert.ok(performanceGrey(x) < 0.999, `nothing clips below the white point (${x.toFixed(3)})`);
    last = v;
  }
  assert.ok(worst < 6.5 / 255, `within 6/255 of the composite's curve (${(worst * 255).toFixed(1)})`);
  assert.ok(performanceGrey(PERFORMANCE_GRADE.white) > 0.997, 'the white point reaches white');
  assert.ok(Math.abs(srgb(performanceGrey(0.18)) - toneCurve(0.18, PERFORMANCE_GRADE)) < 2 / 255, 'mid grey where the composite puts it');
  // Its grade lies among the presets'.
  const grades = allPresets().map(([, p]) => p.grade);
  for (const key of ['white', 'contrast']) {
    const values = grades.map(v => v[key]);
    assert.ok(PERFORMANCE_GRADE[key] >= Math.min(...values) && PERFORMANCE_GRADE[key] <= Math.max(...values), `${key} ${PERFORMANCE_GRADE[key]}`);
  }
  const scene = await readFile(new URL('../dist/js/scene.js', import.meta.url), 'utf8');
  assert.ok(scene.includes('toneMapping = THREE.CustomToneMapping'));
  assert.ok(scene.includes("classList.toggle('direct', !this.post?.enabled)"));
  const page = await readFile(new URL('../dist/index.html', import.meta.url), 'utf8');
  assert.match(page, /<canvas id="field"[^>]*><\/canvas>\n\s*<div class="lens" aria-hidden="true"><\/div>/, 'the lens sits right after the canvas');
  const css = await readFile(new URL('../dist/style.css', import.meta.url), 'utf8');
  assert.ok(/\.lens \{[^}]*pointer-events: none; display: none;[^}]*radial-gradient/.test(css) && css.includes('#field.direct + .lens { display: block; }'));
});

vendored('targets: packed where alpha is unread, depth only where a pass reads it', () => {
  const { PostPipeline, postSettings } = post;
  // A GPU that draws to R11G11B10F and multisamples it as half float.
  const counts = { 1: new Int32Array([4, 2, 1]), 2: new Int32Array([4, 2, 1]) };
  const gl = { RENDERBUFFER: 0, SAMPLES: 0, RGBA16F: 1, R11F_G11F_B10F: 2, getInternalformatParameter: (a, format) => counts[format] };
  const renderer = {
    capabilities: { maxSamples: 4 }, toneMappingExposure: 1, extensions: { has: name => name === 'EXT_color_buffer_float' },
    getContext: () => gl, setRenderTarget() {}, render() {},
  };
  const pipeline = new PostPipeline(renderer);
  const balanced = postSettings({ post: { msaa: 4, bloom: 4, streak: true } });
  pipeline.configure(balanced);
  const scene = pipeline.sceneTarget;
  // The multisampled scene stays half float: packed, it cost Balanced 5 %
  // in software rendering and leaves dark gradients little precision.
  assert.equal(scene.texture.type, THREE.HalfFloatType);
  assert.equal(scene.texture.format, THREE.RGBAFormat);
  assert.equal(scene.samples, 4);
  assert.equal(scene.depthTexture, null, 'nothing reads its depth');
  assert.equal(scene.resolveDepthBuffer, false);
  assert.ok(pipeline.streakTargets.every(t => t.texture.type === THREE.UnsignedInt101111Type && t.texture.format === THREE.RGBFormat));
  assert.ok(pipeline.bloomDown.every(t => t.texture.type === THREE.HalfFloatType), 'the pyramid keeps its alpha: the key');
  // Half float multisampled less than the context allows: as many as it takes.
  counts[1] = new Int32Array([2, 1]);
  pipeline.configure(null);
  pipeline.configure(balanced);
  assert.equal(pipeline.sceneTarget.samples, 2);
  counts[1] = counts[2];
  // The motion blur reads the scene's alpha (what moves by itself) and its depth.
  pipeline.configure(postSettings({ post: { msaa: 4, ao: 8, bloom: 5, streak: true, motion: 8 } }));
  assert.equal(pipeline.sceneTarget.texture.type, THREE.HalfFloatType);
  assert.ok(pipeline.sceneTarget.depthTexture && pipeline.sceneTarget.resolveDepthBuffer);
  assert.equal(pipeline.motionTarget.texture.type, THREE.UnsignedInt101111Type);
  // Without EXT_color_buffer_float nothing is packed.
  pipeline.dispose();
  const plain = new PostPipeline({ ...renderer, extensions: { has: () => false } });
  plain.configure(balanced);
  assert.equal(plain.sceneTarget.texture.type, THREE.HalfFloatType);
  assert.ok(plain.streakTargets.every(t => t.texture.type === THREE.HalfFloatType));
  plain.dispose();
});

vendored('the motion blur takes about one tap per pixel and a third of its path', () => {
  const shader = new post.PostPipeline({ capabilities: { maxSamples: 4 }, toneMappingExposure: 1 }).motionMaterial.fragmentShader;
  assert.ok(shader.includes('int taps = int(clamp(ceil(length(path * size) * 0.75), 2.0, float(MOTION_SAMPLES)));'));
  assert.ok(shader.includes('if (i >= taps) break;') && shader.includes('/ float(taps) - 0.5'));
});

vendored('the bloom pyramid: thirteen-tap downsample, damped hot texels on the first level, a tent back up', () => {
  const { PostPipeline, postSettings } = post;
  const passes = [];
  const renderer = {
    capabilities: { maxSamples: 4 }, toneMappingExposure: 1, target: null,
    setRenderTarget(target) { this.target = target; },
    render(scene) {
      const m = scene.children[0]?.material;
      passes.push({ target: this.target, material: m, firefly: m?.uniforms.firefly?.value, texel: m?.uniforms.texel?.value.clone(), source: m?.uniforms.tColor?.value });
    },
  };
  const pipeline = new PostPipeline(renderer);
  pipeline.configure(postSettings({ post: { bloom: 5 } }));
  pipeline.setSize(1280, 720);
  const camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.25, 2600);
  camera.updateMatrixWorld();
  pipeline.setGrade({ bloom: 0.1 });
  pipeline.render(new THREE.Scene(), camera, 1 / 60);
  const downs = passes.filter(p => p.material === pipeline.downMaterial);
  assert.equal(downs.length, 4);
  assert.deepEqual(downs.map(p => p.firefly), [1, 0, 0, 0], 'only the first level damps hot texels');
  for (const p of downs) {
    const source = pipeline.bloomDown.find(t => t.texture === p.source);
    assert.ok(Math.abs(p.texel.x - 1 / source.width) < 1e-12 && Math.abs(p.texel.y - 1 / source.height) < 1e-12, 'taps a whole source texel apart');
  }
  const down = pipeline.downMaterial.fragmentShader, up = pipeline.upMaterial.fragmentShader;
  assert.equal(down.match(/tap\(-?\d\.0, -?\d\.0\)/g).length, 13);
  assert.ok(down.includes('weight / (1.0 + firefly * dot(mean.rgb') && down.includes('mean.a * weight'), 'the key is not damped');
  assert.equal(up.match(/texture2D\(tColor/g).length, 9);
  assert.ok(up.includes('0.25 * texture2D(tColor, vUv)') && up.includes('0.125 * (') && up.includes('0.0625 * ('));
  pipeline.dispose();
});

vendored('lens ghosts ride on the streak, and only the lamps throw them', () => {
  const { PostPipeline, postSettings } = post;
  const passes = [];
  const renderer = {
    capabilities: { maxSamples: 4 }, toneMappingExposure: 1, target: null,
    setRenderTarget(target) { this.target = target; },
    render(scene) { passes.push({ target: this.target, material: scene.children[0]?.material }); },
  };
  const pipeline = new PostPipeline(renderer);
  pipeline.configure(postSettings({ post: { bloom: 4, streak: true } }));
  pipeline.setSize(1280, 720);
  const camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.25, 2600);
  camera.updateMatrixWorld();
  const composite = pipeline.compositeMaterial.uniforms, ghosts = pipeline.ghostMaterial.uniforms;
  pipeline.setGrade({ bloom: 0.2, streak: 0.3, streakTint: '#b9d0ff', ghost: 0.06 });
  pipeline.render(new THREE.Scene(), camera, 1 / 60);
  const pass = passes.find(p => p.material === pipeline.ghostMaterial);
  assert.ok(pass, 'the ghosts are drawn');
  assert.equal(pass.target, pipeline.streakTargets[1], 'into the eighth-resolution target the streak has finished with');
  assert.equal(composite.tStreak.value, pipeline.streakTargets[1].texture, 'the composite reads both at once');
  assert.equal(ghosts.tStreak.value, pipeline.streakTargets[2].texture);
  assert.equal(ghosts.tColor.value, pipeline.bloomDown[2].texture, 'from the eighth level: soft, as a defocused ghost');
  assert.deepEqual(composite.streakTint.value.toArray(), [1, 1, 1], 'the streak is tinted in the ghost pass');
  assert.ok(Math.abs(ghosts.streakTint.value.r - new THREE.Color('#b9d0ff').r * 0.3) < 1e-6);
  passes.length = 0;
  pipeline.setGrade({ bloom: 0.2, streak: 0.3, streakTint: '#b9d0ff', ghost: 0 });
  pipeline.render(new THREE.Scene(), camera, 1 / 60);
  assert.ok(!passes.some(p => p.material === pipeline.ghostMaterial));
  assert.equal(composite.tStreak.value, pipeline.streakTargets[2].texture);
  assert.ok(Math.abs(composite.streakTint.value.g - new THREE.Color('#b9d0ff').g * 0.3) < 1e-6);
  pipeline.dispose();
  // Faint, and none by day: nothing in a day frame is that bright.
  for (const [id, p] of allPresets()) assert.ok(p.grade.ghost >= 0 && p.grade.ghost <= 0.08, `${id}: ghost ${p.grade.ghost}`);
  assert.equal(lighting.PRESETS.day.grade.ghost, 0);
  assert.ok(lighting.PRESETS.night.grade.ghost > 0);
});

vendored('the lit air: sun by day, lamps at night, a quarter of the resolution, and a blur that leaves no pattern', async () => {
  const { PROFILES } = await import('../dist/js/graphics.js');
  assert.deepEqual(PROFILES.map(p => p.post?.air ?? 0), [0, 0, 10, 16], 'High and Ultra only');
  // The haze only tints the picture: a hundred yards of it, fully lit, stay well under paint white.
  for (const [id, p] of allPresets()) {
    const night = p.sky.night;
    assert.ok(p.air && (night ? !p.air.sun && p.air.lamp > 0 : p.air.sun > 0), `${id}: lit by what shines`);
    if (p.air.sun) assert.ok(p.air.sun * p.sun.intensity * 100 * p.exposure < 0.45, `${id}: a veil, not a fog`);
    if (p.air.lamp) assert.ok(p.poles > 0, `${id}: no beams from lamps that are off`);
  }
  // Four linear taps between texels: each of the 4 x 4 texels round a pixel weighs the same.
  const weights = new Map(), at = (u, v, w) => weights.set(u + ',' + v, (weights.get(u + ',' + v) || 0) + w);
  for (const y of [-0.5, 1.5]) for (const x of [-0.5, 1.5]) for (const j of [-0.5, 0.5]) for (const i of [-0.5, 0.5]) at(x + i, y + j, 1 / 16);
  assert.equal(weights.size, 16);
  const source = await readFile(new URL('../dist/js/env/post.js', import.meta.url), 'utf8');
  assert.match(source, /texel \* vec2\(i % 2 == 0 \? -0\.5 : 1\.5, i < 2 \? -0\.5 : 1\.5\)/, 'which are the taps the shader takes');
  for (const w of weights.values()) assert.equal(w, 1 / 16);
});

test('the canvas is opaque: the scene asks for a context without alpha and hands it to three', async () => {
  const { readFile } = await import('node:fs/promises');
  const scene = await readFile(new URL('../dist/js/scene.js', import.meta.url), 'utf8');
  // three asks for alpha whatever it is told; only a context made here has none.
  const attributes = scene.match(/const attributes = \{([^}]*)\};/);
  assert.ok(attributes, 'the context attributes are spelled out');
  assert.match(attributes[1], /alpha: false/);
  assert.match(attributes[1], /antialias: true/, 'Performance draws straight to the canvas and keeps its multisampling');
  assert.ok(scene.includes("canvas.getContext('webgl2', attributes)"));
  assert.ok(scene.includes('new THREE.WebGLRenderer({ canvas, context, ...attributes })'));
});
