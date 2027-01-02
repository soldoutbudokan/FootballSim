import * as THREE from '../vendor/three.module.js';
import { Environment } from './environment.js';
import { Athletes } from './athletes.js';
import { AthletesLayer } from './characters/layer.js';
import { pixelRatio, PROFILES } from './graphics.js';
import { CameraDirector, normalizeCameraMode } from './env/camera.js';
import { PostPipeline, postSettings } from './env/post.js';
import { Confetti, Debris, Pyro } from './env/debris.js';

// The fountains: six along the back of the end zone the offense drives at
// (scene x, z), between the end line and the wall.
// How bright the grass is, for the crumbs a tackle kicks up out of it.
const CRUMB_LIGHT = { day: 1.3, sunset: 0.6, night: 0.8 };
const PYRO_SITES = [-25, -15, -5, 5, 15, 25].map(x => [x, -132]);

// Orchestrates the renderer, the camera, the two visual layers (Environment:
// field, facility, sky and light; AthletesLayer: players and ball, procedural
// or skinned) and the post-processing pipeline that the Balanced profile and
// above draw through (env/post.js). On the Performance profile, or without
// float render targets, the scene is drawn straight to the canvas.
// Simulation space is yards with +z toward the opponent's goal; scene space
// negates z.
export class FieldScene {
  constructor(canvas, players) {
    this.canvas = canvas;
    this.scene = new THREE.Scene();
    // An opaque canvas: three asks for an alpha channel whatever it is told,
    // and the browser then blends the whole picture with the page behind it
    // every frame. Asked for here, the context has none; three reads that
    // from it. (Multisampled for Performance, which draws to it directly. A
    // laptop with two graphics chips is asked for the quicker one.)
    const attributes = { alpha: false, antialias: true, depth: true, stencil: false, powerPreference: 'high-performance' };
    const context = canvas.getContext('webgl2', attributes);
    this.renderer = new THREE.WebGLRenderer({ canvas, context, ...attributes });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Only Performance draws to the canvas with the materials' own tone
    // mapping: the broadcast curve of the post pipeline, refitted (env/post.js).
    this.renderer.toneMapping = THREE.CustomToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // One frame is several render calls (shadow maps, scene, post passes), so
    // renderer.info is reset once per frame and counts all of them.
    this.renderer.info.autoReset = false;
    this.post = PostPipeline.supported(this.renderer) ? new PostPipeline(this.renderer) : null;
    this.drawingSize = new THREE.Vector2();

    this.camera = new THREE.PerspectiveCamera(42, 1, 0.25, 2600);
    this.director = new CameraDirector(this.camera);
    this.profile = PROFILES[1];
    this.scale = 1;
    this.firstFrame = true;
    this.currentSpot = 35;

    this.assetsReady = false;
    this.assetManager = new THREE.LoadingManager(() => { this.assetsReady = true; });
    this.assetManager.onError = url => console.error('Environment asset failed: ' + url);
    this.environment = new Environment(this.scene, this.renderer, this.assetManager);
    // The procedural athletes, swapped for skinned characters when a model is
    // published (dist/models/player.glb) or ?athletes= asks for them.
    this.athletes = new AthletesLayer(this.scene, players, { Athletes, camera: this.camera, quality: this.profile, manager: this.assetManager, officials: true });
    this.athletes.setLighting(this.environment.lighting.preset);
    // Helmets mirror the venue more strongly than cloth and skin do.
    this.environment.onEnvironment = (texture, preset) => this.athletes.setEnvironment(texture, preset);
    this.athletes.setEnvironment(this.scene.environment, this.environment.lighting.preset);
    this.projectVector = new THREE.Vector3();
    this.groundFocus = new THREE.Vector3();
    this.helmetPoint = new THREE.Vector3();
    // The moments of contact: turf spray, and a jolt of the low cameras.
    this.debris = new Debris(this.scene);
    this.debris.setLight(CRUMB_LIGHT[this.environment.lighting.mode] ?? 1);
    this.pyro = new Pyro(this.scene);
    this.pyroFired = false;
    this.confetti = new Confetti(this.scene);
    this.celebrating = false;
    this.contact = { mode: '', tackle: null, ballY: 0, jolt: 0, time: 0, scored: false };
    this.calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.resize();
  }

  // Camera mode ids: 'game' (default), 'broadcast', 'all22'. Unknown or old
  // saved values ('wide', 'qb') fall back to 'game'.
  get cameraMode() { return this.director.mode; }
  set cameraMode(mode) {
    this.director.setMode(normalizeCameraMode(mode));
  }

  get firstDown() { return this.environment.firstDown; }

  // 'facility' or 'stadium'.
  setVenue(venue) {
    this.environment.setVenue(venue);
    this.athletes.setGame(this.environment.venue === 'stadium');
    this.athletes.setLighting(this.environment.lighting.preset);
    this.post?.setGrade(this.environment.grade);
    this.post?.setAir(this.environment.lighting.air);
  }

  // A comeback won, in the stadium: the fountains, confetti from the roof and
  // the house on its feet, until the game is left. Called every frame with
  // whether there is something to celebrate.
  celebrate(on) {
    if (on === this.celebrating) return;
    this.celebrating = on;
    const stadium = this.environment.venue === 'stadium' ? this.environment.stadium : null;
    if (on && stadium) {
      stadium.celebrate(14);
      if (!this.calm) {
        this.pyro.fire(PYRO_SITES, 2.6);
        this.pyroFired = true;
        this.confetti.fire();
      }
    } else if (!on) {
      this.confetti.stop();
      this.environment.stadium?.celebrate(0);
    }
  }

  // Asks the GPU to say when it has drawn everything sent to it so far, and
  // `drawn` whether it has (true where it cannot be asked). The first frame
  // of a new picture can take it a while.
  markDrawn() {
    const gl = this.renderer.getContext();
    if (this.fence) gl.deleteSync(this.fence);
    this.fence = typeof gl.fenceSync === 'function' ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
    gl.flush();
  }

  get drawn() {
    if (!this.fence) return true;
    const gl = this.renderer.getContext();
    if (gl.clientWaitSync(this.fence, 0, 0) === gl.TIMEOUT_EXPIRED) return false;
    gl.deleteSync(this.fence);
    this.fence = null;
    return true;
  }

  // True once after the fountains went off (for their sound).
  takePyro() {
    const fired = this.pyroFired;
    this.pyroFired = false;
    return fired;
  }

  // How far the stadium's crowd is out of its seats (0 to 1); -1 where there is none.
  get crowdCheer() {
    return this.environment.venue === 'stadium' ? this.environment.stadium.cheer : -1;
  }

  // What the stadium's video boards show (null: the club card).
  setBoard(info) {
    this.environment.stadium?.setBoard(info);
  }

  setLighting(mode) {
    this.environment.setLighting(mode);
    this.debris.setLight(CRUMB_LIGHT[mode] ?? 1);
    this.athletes.setLighting(this.environment.lighting.preset);
    this.post?.setGrade(this.environment.grade);
    this.post?.setAir(this.environment.lighting.air);
  }

  setQuality(profile, scale = 1) {
    this.profile = profile;
    this.scale = scale;
    this.environment.setQuality(profile);
    this.athletes.setQuality(profile);
    this.post?.configure(postSettings(profile));
    // The pipeline's vignette, drawn by the page where there is no pipeline.
    this.canvas.classList.toggle('direct', !this.post?.enabled);
    this.resize();
  }

  resize() {
    const w = this.canvas.clientWidth || window.innerWidth, h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setPixelRatio(pixelRatio(w, h, window.devicePixelRatio || 1, this.profile, this.scale));
    this.renderer.setSize(w, h, false);
    this.renderer.getDrawingBufferSize(this.drawingSize);
    this.post?.setSize(this.drawingSize.x, this.drawingSize.y);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  setPlay(play, spot, flip, toGo = null, ballX = 0) {
    this.currentSpot = spot;
    this.environment.setPlay(play, spot, flip, toGo, ballX);
  }

  // Pixel position of a simulation-space point (receiver badges).
  project(x, y, z) {
    this.projectVector.set(x, y, -z).project(this.camera);
    return {
      x: (this.projectVector.x * 0.5 + 0.5) * this.canvas.clientWidth,
      y: (-0.5 * this.projectVector.y + 0.5) * this.canvas.clientHeight,
      visible: this.projectVector.z < 1 && this.projectVector.z > -1 && Math.abs(this.projectVector.x) < 1.05 && Math.abs(this.projectVector.y) < 1.05,
    };
  }

  // Simulation-space point at the top of a player's helmet as last rendered
  // (receiver badges), or null before the first frame.
  helmetTop(id) {
    const top = this.athletes.helmetTop(id, this.helmetPoint);
    return top ? { x: top.x, y: top.y, z: -top.z } : null;
  }

  render(state, dt, { menu = false, showArt = false, replay = false } = {}) {
    this.environment.art.visible = showArt && !menu && state.phase === 'presnap';
    if (this.firstFrame) this.director.cut();
    this.firstFrame = false;
    this.director.update(state, dt, { menu, replay, aspect: this.camera.aspect });
    // Grass tufts only matter for the low cameras.
    const low = menu || replay || this.director.mode === 'game';
    this.environment.update(state, dt, { menu, focus: this.tuftFocus(), grass: low, camera: this.camera });
    this.athletes.update(state, dt, { menu, replay, height: this.drawingSize.y });
    this.environment.grass.press(this.athletes, this.camera);
    this.contacts(state, dt, menu, replay);
    this.renderer.info.reset();
    this.environment.floodShadow.draw(this.athletes);
    this.updateFeed(state, dt, menu);
    if (this.post?.enabled) {
      this.post.render(this.scene, this.camera, dt, { dof: this.director.depthOfField?.({ menu, replay }) ?? null, cinematic: menu || replay });
    } else {
      this.renderer.setRenderTarget(null);
      this.renderer.render(this.scene, this.camera);
    }
  }

  // The stadium's boards show the play as it runs: the part of the picture
  // round the ball, copied each frame by the post pipeline for the boards of
  // the next. Followed as a cameraman does, a little behind, and wider once
  // the ball is in the air. No live picture on the title screen or without
  // the pipeline: the boards then show the club's card.
  updateFeed(state, dt, menu) {
    const stadium = this.environment.venue === 'stadium' ? this.environment.stadium : null, post = this.post;
    const live = !!(stadium && post?.enabled && !menu);
    if (post) post.feedCrop = live ? this.feedCrop ||= new THREE.Vector4(0.5, 0.5, 0.5, 0.5) : null;
    stadium?.setFeed(live && this.feedLive ? post.feed.texture : null);
    this.feedLive = live;
    if (!live) { this.feedAt = null; return; }
    const { x, y, z } = state.ball, camera = this.camera, crop = this.feedCrop, p = this.projectVector;
    const span = state.phase === 'presnap' ? 15 : state.phase === 'air' ? 17 : 11;
    const cut = !this.feedAt || this.feedAt.distanceToSquared(p.set(x, y, -z)) > 400, ease = cut ? 1 : 1 - Math.exp(-dt * 5);
    if (cut) this.feedAt ||= new THREE.Vector3(x, 1, -z);
    this.feedAt.lerp(p.set(x, 0.6 + y * 0.45, -z), ease);
    this.feedSpan = cut ? span : this.feedSpan + (span - this.feedSpan) * (1 - Math.exp(-dt * 2));
    camera.updateMatrixWorld();
    const depth = -p.copy(this.feedAt).applyMatrix4(camera.matrixWorldInverse).z;
    if (depth < 1) return;
    p.applyMatrix4(camera.projectionMatrix);
    // Sixteen by nine of the scene, no more than the picture holds.
    const tall = 2 * depth * Math.tan(camera.fov * Math.PI / 360);
    let halfV = this.feedSpan * 9 / 16 / tall / 2, halfU = this.feedSpan / (tall * camera.aspect) / 2;
    const fit = Math.min(1, 0.5 / halfU, 0.5 / halfV);
    halfU *= fit; halfV *= fit;
    const inside = (at, half) => Math.min(1 - half, Math.max(half, at * 0.5 + 0.5));
    crop.set(inside(p.x, halfU), inside(p.y, halfV), halfU, halfV);
  }

  // A tackle throws up turf and jolts the camera for a moment (the game and
  // replay cameras fully, the high ones a little); so does a ball that comes
  // down on the grass, without the jolt.
  contacts(state, dt, menu, replay = false) {
    const c = this.contact, tackle = state.tackle, key = tackle ? tackle.at : null;
    // Into or out of a replay or the menu, what the picture now shows has
    // already happened: no turf thrown for a tackle long over.
    const mode = menu ? 'menu' : replay ? 'replay' : 'live';
    if (mode !== c.mode) {
      c.mode = mode;
      c.tackle = key;
      c.ballY = state.ball.y || 0;
    }
    // A touchdown in the stadium sets off the fountains behind that end zone:
    // once, as it is scored on the field, not in its replay or after it.
    if (mode === 'live') {
      const scored = state.phase === 'dead' && state.result?.kind === 'touchdown';
      if (scored && !c.scored && this.environment.venue === 'stadium' && !this.calm && !this.celebrating) {
        this.pyro.fire(PYRO_SITES);
        this.pyroFired = true;
      }
      c.scored = scored;
    }
    this.pyro.update(dt);
    this.confetti.update(dt);
    if (key !== c.tackle) {
      c.tackle = key;
      const carrier = tackle && state.players.find(p => p.id === tackle.carrier);
      if (carrier && !menu && state.phase !== 'presnap') {
        this.debris.burst(carrier.x, -carrier.z, carrier.vx * 0.5, -carrier.vz * 0.5, 46, 1);
        c.jolt = tackle.sack ? 1.25 : 1;
        c.time = 0;
      }
    }
    const y = state.ball.y || 0;
    if (c.ballY > 0.45 && y <= 0.45 && !menu && (state.phase === 'dead' || state.phase === 'air') && !state.carrier) this.debris.burst(state.ball.x, -state.ball.z, 0, 0, 16, 0.6);
    c.ballY = y;
    this.debris.update(dt);
    // Live play leaves its record in the grass (env/marks.js); a replay or
    // the title screen shows what has already happened and adds nothing.
    this.environment.marks.observe(state, mode === 'live');
    this.environment.marks.flush(dt);
    if (c.jolt > 0.01 && !this.calm) {
      c.time += dt;
      const strength = c.jolt * Math.exp(-c.time / 0.15) * (this.director.mode === 'game' ? 1 : 0.35);
      this.camera.rotateX(0.0065 * strength * Math.sin(c.time * 58));
      this.camera.rotateZ(0.004 * strength * Math.sin(c.time * 47 + 1.3));
      if (c.time > 0.8) c.jolt = 0;
    }
  }

  // Centre of the grass tile: on the ground about 10 yd in front of the camera.
  tuftFocus() {
    const camera = this.camera.position, target = this.director.target;
    const dx = target.x - camera.x, dz = -target.z - camera.z, length = Math.hypot(dx, dz) || 1;
    return this.groundFocus.set(camera.x + dx / length * 10, 0, camera.z + dz / length * 10);
  }
}
