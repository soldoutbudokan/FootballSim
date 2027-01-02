import * as THREE from '../vendor/three.module.js';
import { ContactShadows, FIELD, sceneZ } from './env/common.js';
import { buildGoalPost, buildGround, buildPylons, createTurfMaterial, lineOverlay, setTurfFiltering, setTurfLook, setTurfQuality, setTurfVenue } from './env/field.js';
import { buildFence, buildFieldhouse, buildFilmTower, buildLampGlow, buildLightPoles, buildTeamBuilding } from './env/facility.js';
import { buildSidelineProps } from './env/props.js';
import { GROUND_CENTER, GROUND_RADIUS, buildHorizonBuildings, buildParking, buildTerrain, terrainHeight } from './env/landscape.js';
import { buildTrees } from './env/trees.js';
import { curtainWall, setGlassLight } from './env/glass.js';
import { SkyDome } from './env/sky.js';
import { VenueShadow } from './env/venueshadow.js';
import { Lighting } from './env/lighting.js';
import { buildStadium } from './env/stadium.js';
import { GrassTufts } from './env/grass.js';
import { TurfMarks } from './env/marks.js';
import { rebuildPlayArt } from './env/playart.js';
import { installHeightFog } from './env/atmosphere.js';
import { FloodShadow } from './env/floodshadow.js';

// Facility meshes (by name) in the baked sun shadow.
const BAKED_CASTERS = new Set(['trees', 'team-building', 'fence', 'light-pole', 'film-tower', 'fieldhouse', 'cars', 'lot-lights', 'goal-post',
  'staff', 'bleacher', 'scissor-lift', 'trainer-tent', 'play-clock', 'sled', 'water', 'ball-cart', 'cones', 'bench', 'dummies']);

// The two venues round the main field, plus sky, lighting, fog, exposure and
// pre-snap overlays. The practice facility: two natural-grass NFL fields, the
// team building, fence, light poles, film tower, sideline equipment, trees
// and horizon. The stadium (env/stadium.js): a bowl with a full house, built
// the first time it is chosen. The field, its posts and pylons are shared.
// Scene units are yards; simulation +z maps to scene -z.
export class Environment {
  constructor(scene, renderer, assetManager) {
    this.scene = scene;
    this.renderer = renderer;
    this.assetManager = assetManager;
    installHeightFog();
    this.root = new THREE.Group();
    this.root.name = 'field';
    this.facility = new THREE.Group();
    this.facility.name = 'facility';
    this.root.add(this.facility);
    this.stadium = null;
    this.venue = 'facility';
    scene.add(this.root);
    scene.background = null;

    this.sky = new SkyDome(scene, assetManager);
    this.lighting = new Lighting(scene, renderer, this.sky, assetManager);

    const textures = this.loadTextures();
    this.turf = createTurfMaterial(textures);
    buildGround(this.root, this.turf, GROUND_RADIUS);
    // The record of play in the grass (stamped by scene.js in live play).
    this.marks = new TurfMarks(renderer);
    this.turf.userData.uniforms.turfMarks.value = this.marks.texture;

    // Goal posts and pylons on both fields.
    this.ribbons = [];
    const own = new ContactShadows(), shadows = new ContactShadows(), F = this.facility;
    for (const centerX of [0, FIELD.secondFieldX]) {
      const parent = centerX ? F : this.root;
      this.ribbons.push(...buildGoalPost(parent, centerX, 0, -1).ribbons);
      this.ribbons.push(...buildGoalPost(parent, centerX, 120, 1).ribbons);
      buildPylons(parent, centerX);
      for (const z of [0, 120]) (centerX ? shadows : own).add(centerX, sceneZ(z + (z ? 2 : -2)), 1.1, 1.1, { strength: 0.5 });
    }
    own.build(this.root);

    this.building = buildTeamBuilding(F, shadows, curtainWall(this.sky));
    buildFence(F);
    const poles = buildLightPoles(F, shadows);
    this.lampLens = poles.lens;
    this.poles = poles.poles;
    this.poleHeads = poles.heads;
    this.lampGlow = buildLampGlow(F, poles.heads);
    this.lighting.addPoleLights(poles.heads);
    buildFilmTower(F, shadows);
    this.fieldhouse = buildFieldhouse(F);
    this.sideline = buildSidelineProps(F, shadows);
    buildTerrain(F);
    this.trees = buildTrees(F, { manager: assetManager, centre: GROUND_CENTER, ground: terrainHeight, onLoad: () => { if (this.venueShadow) this.venueShadow.dirty = true; } });
    this.lot = buildParking(F, shadows);
    this.horizon = buildHorizonBuildings(F);
    this.contactShadows = shadows.build(F);
    // By day the facility's standing structures and trees cast through a
    // shadow map baked from the sun (env/venueshadow.js).
    this.venueShadow = new VenueShadow(renderer);
    this.venueShadow.add(F, mesh => BAKED_CASTERS.has(mesh.name));

    // Line of scrimmage and first-down line, painted-on style overlays.
    this.los = lineOverlay('#3a87dc', 0.25, 0.975);
    this.firstDown = lineOverlay('#ecb928', 0.27, 0.975);
    this.firstDown.visible = false;
    this.root.add(this.los, this.firstDown);

    this.art = new THREE.Group();
    this.art.name = 'play-art';
    scene.add(this.art);

    this.grass = new GrassTufts(scene, this.turf.userData.uniforms);
    // The players' shadows from the lamps (and the sun where there is no shadow map).
    this.floodShadow = new FloodShadow(scene, renderer, this.lighting);
    this.time = 0;
    this.shadowFocus = new THREE.Vector3(0, 0, -30);
    this.shadowTarget = new THREE.Vector3();
    this.root.updateMatrixWorld(true);
    this.lighting.onEnvironment = (texture, preset) => {
      // Grass has a sheen from the sky, but it does not mirror a lit bowl.
      for (const material of [this.turf, this.grass.mesh.material]) {
        material.envMap = texture;
        material.envMapIntensity = preset.environment.intensity * (preset.turfReflection ?? 1);
      }
      this.onEnvironment?.(texture, preset);
    };
    this.setLighting('day');
  }

  loadTextures() {
    const loader = new THREE.TextureLoader(this.assetManager);
    const anisotropy = this.maxAnisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    const tiled = (url, srgb) => {
      const texture = loader.load(url);
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      texture.anisotropy = anisotropy;
      if (srgb) texture.colorSpace = THREE.SRGBColorSpace;
      return texture;
    };
    return {
      grass: tiled('./assets/grasslight-big.jpg', true),
      dirt: tiled('./assets/sparse_grass_diff_1k.jpg', true),
      normal: tiled('./assets/sparse_grass_nor_gl_1k.jpg', false),
    };
  }

  // The post-processing grade of the current lighting preset.
  get grade() { return this.lighting.preset.grade; }

  // 'facility' or 'stadium'. The stadium is built the first time it is asked for.
  setVenue(venue) {
    venue = venue === 'stadium' ? 'stadium' : 'facility';
    if (venue === this.venue) return;
    this.venue = venue;
    const stadium = venue === 'stadium';
    if (stadium && !this.stadium) {
      this.stadium = buildStadium(this.lampLens, this.assetManager);
      if (this.profile) this.stadium.setQuality(this.profile);
      this.root.add(this.stadium.group);
      this.stadium.group.updateMatrixWorld(true);
    }
    this.facility.visible = !stadium;
    if (this.stadium) this.stadium.group.visible = stadium;
    this.lighting.setPoleHeads(stadium ? this.stadium.heads : this.poleHeads);
    setTurfVenue(this.turf, stadium);
    this.grass.setVenue(stadium);
    this.marks.clear();
    this.setLighting(this.lighting.mode);
    if (stadium && this.spot !== undefined) this.stadium.setChains(this.spot, this.toGo ?? null);
  }

  setLighting(mode) {
    this.lighting.setPreset(mode, this.venue);
    this.floodShadow.configure();
    setTurfLook(this.turf, this.venue, this.lighting.mode, this.lighting.sunDirection);
    const p = this.lighting.preset;
    this.lampLens.emissiveIntensity = p.lamps * 9;
    this.lampGlow.visible = this.lot.glow.visible = p.lamps > 0.5;
    if (this.stadium) this.stadium.setLighting(p.stadium || {});
    this.fieldhouse.glazing.emissiveIntensity = p.lamps * 0.5;
    this.fieldhouse.setWarmth(p.walls || '#ffffff');
    // Only the real sun shines through leaves (at night the "sun" is a pole bank).
    const leaves = new THREE.Color(p.leaves[0]).multiplyScalar(p.leaves[1]), sun = p.poles > 0 ? 0 : p.sun.intensity;
    this.trees.setSun(this.lighting.sunDirection, this.lighting.sun.color, sun, leaves);
    setGlassLight(this.building.glass, { sun: this.lighting.sun.color.clone().multiplyScalar(sun), leaves, rooms: p.windows });
    this.building.setLamps(p.lamps);
    this.trees.setSpill(p.sky.night ? 2.8 : 0);
    this.venueShadow.setSun(this.lighting.sunDirection);
    this.lighting.followFocus(this.shadowFocus, true);
  }

  setQuality(profile) {
    this.profile = profile;
    this.lighting.setQuality(profile);
    this.floodShadow.setQuality(profile);
    const level = profile.props ?? 1;
    this.trees.setLevel(level);
    // From High up the leaves' edge is alpha to coverage; below, an alpha test.
    const leaves = this.trees.mesh.material, full = level >= 2;
    if (leaves.alphaToCoverage !== full) {
      leaves.alphaToCoverage = full;
      leaves.needsUpdate = true;
    }
    this.sideline.detail.visible = level >= 1;
    this.venueShadow.setQuality(level);
    setTurfQuality(this.turf, level >= 1);
    this.marks.enabled = level >= 1;
    // Anisotropic filtering of the turf is close to free on a GPU but the
    // dearest part of the turf on a software renderer (about a fifth of a
    // Balanced frame on SwiftShader), so it is kept from High up. The paint is
    // analytic, so the lines stay sharp without it.
    setTurfFiltering(this.turf, full ? this.maxAnisotropy : 1);
    this.grass.setCount(profile.grass || 0);
    this.stadium?.setQuality(profile);
  }

  setPlay(play, spot, flip, toGo = null, ballX = 0) {
    rebuildPlayArt(this.art, play, spot, flip, ballX);
    this.los.position.z = sceneZ(spot);
    this.firstDown.visible = toGo !== null;
    this.firstDown.position.z = sceneZ(Math.min(110, spot + (toGo ?? 0)));
    this.spot = spot;
    this.toGo = toGo;
    if (this.venue === 'stadium') this.stadium.setChains(spot, toGo);
    this.shadowFocus.set(0, 0, sceneZ(spot + 6));
    this.lighting.followFocus(this.shadowFocus, true);
  }

  // Once per rendered frame: wind, clouds, the shadow frustum that follows the
  // ball, and the grass tile that follows the camera. `focus` (scene
  // coordinates) is where the camera looks; it defaults to the ball.
  update(state, dt, { menu = false, focus = null, grass = true, camera = null } = {}) {
    this.time += dt;
    const stadium = this.venue === 'stadium';
    if (camera && !stadium) this.clearView(camera);
    if (stadium) this.stadium.update(state, dt, menu, camera);
    this.sky.update(dt);
    this.trees.update(this.time);
    this.horizon.update(this.time, this.lampGlow.visible);
    this.venueShadow.use(!stadium && !this.lighting.preset.sky.night, this.facility);
    const wind = 0.6 + 0.4 * Math.sin(this.time * 0.37) * Math.sin(this.time * 0.13 + 1.7);

    // Shadow frustum: around the controlled player / ball, biased downfield so
    // receivers in their routes keep their shadows.
    // The menu's wide cinematic shot gets a larger (softer) shadow area that
    // also reaches the south goal post and the front of the team building.
    const anchor = this.actionPoint(state);
    const target = menu
      ? this.shadowTarget.set(-6, 0, sceneZ(state.spot - 12))
      : this.shadowTarget.set(anchor.x * 0.6, 0, sceneZ(anchor.z + 7));
    this.lighting.setShadowSize(menu ? 110 : 48);
    const k = 1 - Math.exp(-dt * 10);
    this.shadowFocus.lerp(target, menu ? 1 : k);
    this.lighting.followFocus(this.shadowFocus);
    this.floodShadow.follow(this.shadowFocus, menu ? 110 : 64);

    if (this.grass.enabled) {
      this.grass.mesh.visible = grass;
      this.grass.update(dt, focus || target, wind, camera, this.renderer.domElement.height);
    }
    if (this.profile?.detail !== false) this.animateRibbons(wind);
  }

  // A light pole close in front of the lens (the sideline camera looks past
  // the west poles) would wipe a grey bar across the play: it is not drawn
  // while it is within 28 yd and less than 60 degrees off the view axis. That
  // is well outside any camera's frame when it switches, and its shadow stays.
  clearView(camera) {
    const e = camera.matrixWorld.elements, fx = -e[8], fz = -e[10], flat = Math.hypot(fx, fz) || 1;
    for (const pole of this.poles) {
      const dx = pole.x - camera.position.x, dz = pole.z - camera.position.z, distance = Math.hypot(dx, dz);
      const hidden = distance < 28 && distance > 0 && (dx * fx + dz * fz) / (distance * flat) > 0.5;
      if (pole.hidden === hidden) continue;
      pole.hidden = hidden;
      pole.hide(hidden);
    }
  }

  actionPoint(state) {
    if (state.phase === 'air') return state.ball;
    const id = state.carrier || state.selected;
    return state.players.find(p => p.id === id) || state.ball;
  }

  // Goal-post wind ribbons ripple downwind.
  animateRibbons(wind) {
    for (let r = 0; r < this.ribbons.length; r++) {
      const ribbon = this.ribbons[r], base = ribbon.userData.base, pos = ribbon.geometry.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const x = base[i * 3], y = base[i * 3 + 1];
        const wave = Math.sin(this.time * 7 + x * 5 + r) * 0.07 * x;
        pos.setXYZ(i, x * 0.96, y - x * (0.32 - wind * 0.22), wave);
      }
      pos.needsUpdate = true;
    }
  }
}
