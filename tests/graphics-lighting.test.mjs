import test from 'node:test';
import assert from 'node:assert/strict';
// Light, shadows and atmosphere. These need the vendored renderer, which is
// not committed (`npm run check` downloads it); on a fresh checkout they are skipped.
const THREE = await import('../dist/vendor/three.module.js').catch(() => null);
const envTest = (name, fn) => test(name, { skip: THREE ? false : 'vendored three.js not present (run npm run check)' }, fn);
const lighting = THREE ? await import('../dist/js/env/lighting.js') : null;
const atmosphere = THREE ? await import('../dist/js/env/atmosphere.js') : null;
const floodshadow = THREE ? await import('../dist/js/env/floodshadow.js') : null;
const bowl = THREE ? await import('../dist/js/env/bowl.js') : null;

const allPresets = () => [...Object.entries(lighting.PRESETS).map(([id, p]) => ['facility ' + id, p]), ...Object.entries(lighting.STADIUM_PRESETS).map(([id, p]) => ['stadium ' + id, p])];
const sunDirection = sun => {
  const el = THREE.MathUtils.degToRad(sun.elevation), az = THREE.MathUtils.degToRad(sun.azimuth);
  return new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
};

envTest('the soft shadow filter reads six compares first, is patched once, and refuses a changed chunk', () => {
  const PCF_SOFT = '#elif defined( SHADOWMAP_TYPE_PCF_SOFT )', END = '#elif defined( SHADOWMAP_TYPE_VSM )';
  const source = THREE.ShaderChunk.shadowmap_pars_fragment;
  assert.equal(source.split(PCF_SOFT).length, 2, 'one soft branch');
  const branch = source.slice(source.indexOf(PCF_SOFT), source.indexOf(END));
  assert.match(branch, /float six = c00 \+ c30 \+ c03 \+ c33 \+ c11 \+ c22;/);
  assert.equal(branch.split('texture2DCompare(').length - 1, 16, 'the full 4x4 filter is still there for penumbrae');
  lighting.patchShadowFilter();
  assert.equal(THREE.ShaderChunk.shadowmap_pars_fragment, source, 'patching again changes nothing');
  assert.throws(() => lighting.patchShadowFilter({ shadowmap_pars_fragment: '#ifdef SHADOWMAP_TYPE_PCF\n#endif' }), /Shadow chunk not found/);
});

envTest('every preset outlines the players against the light behind them, most at golden hour', () => {
  for (const [name, p] of allPresets()) {
    const r = p.athletes.backRim;
    assert.ok(r > 0 && r <= 1, `${name}: backRim ${r}`);
  }
  for (const presets of [lighting.PRESETS, lighting.STADIUM_PRESETS]) {
    assert.ok(presets.sunset.athletes.backRim > presets.night.athletes.backRim);
    assert.ok(presets.night.athletes.backRim > presets.day.athletes.backRim);
  }
});

envTest('stadium night: a bright field under a dark bowl, the moon only a trace of fill', () => {
  const { PRESETS, STADIUM_PRESETS } = lighting;
  const night = STADIUM_PRESETS.night;
  assert.ok(night.fillScale > 0 && night.fillScale < 0.5, 'the same moon, dimmed to a fill');
  for (const p of Object.values(PRESETS)) assert.equal(p.fillScale ?? 1, 1, 'the facility uses its sun and moon as they are');
  assert.ok(night.athletes.bounce[1] > night.athletes.fill[1], 'players are lit more from the grass below than from the black sky');
  for (const p of [night, PRESETS.night]) assert.ok(p.hemisphere.intensity <= 0.3, 'the night sky lights next to nothing');
  assert.ok(night.lamps > 1, 'the lenses burn above the bloom threshold');
});

envTest("the stadium's golden-hour sun clears the rim and lights the south half of the field", () => {
  const { BOWL } = bowl, [hx, hz, r, height] = BOWL.bowlRim.value.toArray(), centre = BOWL.bowlCentre.value;
  // bowl.js bowlShade without its penumbra: is the ray to the sun out through the opening?
  const sunlit = (x, z, d) => {
    const t = height / d.y, qx = Math.abs(x + d.x * t - centre.x) - (hx - r), qz = Math.abs(z + d.z * t - centre.y) - (hz - r);
    return Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0) - r < 0;
  };
  const share = sun => {
    const d = sunDirection(sun);
    let lit = 0, n = 0;
    for (let x = -26; x <= 26; x += 2) for (let z = -110; z <= -10; z += 2) { n++; if (sunlit(x, z, d)) lit++; }
    return lit / n;
  };
  const stadium = lighting.STADIUM_PRESETS.sunset.sun, facility = lighting.PRESETS.sunset.sun;
  assert.equal(share(facility), 0, "at the facility's sun the roof would shade the whole field");
  const s = share(stadium);
  assert.ok(s > 0.3 && s < 0.8, `part of the field in the sun, part in the roof's shade (${s.toFixed(2)})`);
  const d = sunDirection(stadium);
  assert.ok(sunlit(0, -20, d) && !sunlit(0, -100, d), 'the south end in the sun, the north end in shade');
});

envTest('flood shadows: the lamps cast whenever they are on, the sun only where it has no shadow map', () => {
  const { PRESETS, STADIUM_PRESETS } = lighting;
  const heads = [[-73, 41.5, -22], [-73, 41.5, -98], [73, 41.5, -22], [73, 41.5, -98]];
  const lightingFor = (mode, venue, shadowsEnabled) => {
    const p = (venue === 'stadium' ? STADIUM_PRESETS : PRESETS)[mode];
    const spots = heads.map(([x, y, z]) => {
      const spot = new THREE.SpotLight('#ffffff', p.poles, 0, THREE.MathUtils.degToRad(41), 0.7, 2);
      spot.position.set(x, y, z);
      spot.target.position.set(Math.sign(x) * -7, 0, z < -60 ? -78 : -42);
      return spot;
    });
    return { preset: p, spots, venue, mode, shadowsEnabled, sun: { intensity: p.sun.intensity * (p.fillScale ?? 1) }, sunDirection: sunDirection(p.sun) };
  };
  const check = (mode, venue, shadowsEnabled) => {
    const f = new floodshadow.FloodShadow(new THREE.Scene(), null, lightingFor(mode, venue, shadowsEnabled));
    f.setQuality({ shadow: shadowsEnabled ? 2048 : 0 });
    f.configure();
    const cast = f.uniforms.fsCast.value.map(v => v.x > 0.5), channel = f.uniforms.fsCast.value.map(v => v.z);
    assert.ok(f.uniforms.fsAmbient.value > 0, 'the sky lights the shadows');
    const result = { active: f.active, lamps: cast.slice(0, 4).filter(Boolean).length, sun: cast[4], channel, size: f.size };
    f.dispose();
    return result;
  };
  assert.deepEqual(check('day', 'facility', true), { active: false, lamps: 0, sun: false, channel: [0, 1, 2, 3, 0], size: 1024 }, 'the shadow map does the sun');
  assert.equal(check('day', 'stadium', false).sun, true, 'Performance gets the sun from the capsules');
  assert.equal(check('day', 'stadium', false).size, 512);
  for (const venue of ['stadium', 'facility']) for (const shadows of [true, false]) {
    const night = check('night', venue, shadows);
    assert.ok(night.active && night.lamps === 4 && !night.sun, `${venue} night: every bank casts, the moon does not`);
  }
  const golden = check('sunset', 'stadium', true);
  assert.ok(golden.lamps === 4 && !golden.sun, 'golden hour from Balanced up: lamps from capsules, the sun from its map');
  // Performance at golden hour: five lights in four channels, the sun alone,
  // the lamps in pairs from opposite corners.
  const five = check('sunset', 'stadium', false);
  assert.ok(five.lamps === 4 && five.sun);
  assert.equal(five.channel[4], 2);
  assert.deepEqual(five.channel.slice(0, 4), [0, 1, 1, 0], 'each lamp paired with the one diagonally across');
  // A change of tier chooses the casters again even where the mask keeps its
  // size (Performance and Balanced both draw a 512 mask): dropping to
  // Performance hands the sun to the capsules, and back up takes it away,
  // so the players neither lose their shadows nor get two of them.
  for (const venue of ['facility', 'stadium']) for (const mode of ['day', 'sunset']) {
    const L = lightingFor(mode, venue, true), f = new floodshadow.FloodShadow(new THREE.Scene(), null, L);
    f.setQuality({ shadow: 1024 });
    assert.equal(f.uniforms.fsCast.value[4].x, 0, `${venue} ${mode} Balanced: the sun's map, not the capsules`);
    L.shadowsEnabled = false;
    f.setQuality({ shadow: 0 });
    assert.equal(f.uniforms.fsCast.value[4].x, 1, `${venue} ${mode} down to Performance: the capsules take the sun`);
    assert.ok(f.active);
    L.shadowsEnabled = true;
    f.setQuality({ shadow: 1024 });
    assert.equal(f.uniforms.fsCast.value[4].x, 0, `${venue} ${mode} back to Balanced: one sun shadow, not two`);
    f.dispose();
  }
});

envTest('the haze glows toward the sun and cools away from it, hardly at all under the moon', () => {
  const { hazeTint } = atmosphere;
  const sunOf = p => {
    const c = new THREE.Color(p.sun.color).multiplyScalar(p.sun.intensity * (p.fillScale ?? 1));
    return { sun: { r: c.r, g: c.g, b: c.b }, y: sunDirection(p.sun).y };
  };
  for (const [name, p] of allPresets()) {
    const { sun, y } = sunOf(p);
    const toward = hazeTint(1, sun, y), away = hazeTint(-1, sun, y), side = hazeTint(0, sun, y), far = hazeTint(1, sun, y, 1);
    assert.deepEqual(side, [1, 1, 1], `${name}: across the sun the haze is the fog colour`);
    assert.deepEqual(far, [1, 1, 1], `${name}: where the haze swallows everything it meets the sky's horizon colour`);
    if (p.sky.night) {
      for (const v of [...toward, ...away]) assert.ok(Math.abs(v - 1) < 0.2, `${name}: the moon barely lights the haze`);
      continue;
    }
    assert.ok(toward[0] > 1.1 && toward[0] >= toward[2], `${name}: brighter and warmer toward the sun`);
    assert.ok(away[2] > away[0] && away[0] < 1, `${name}: cooler away from it`);
  }
  const low = sunOf(lighting.PRESETS.sunset), high = sunOf(lighting.PRESETS.day);
  assert.ok(hazeTint(1, low.sun, low.y)[0] > hazeTint(1, high.sun, high.y)[0], 'a low sun lights more of the air');
});
