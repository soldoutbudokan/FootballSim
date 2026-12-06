import * as THREE from '../vendor/three.module.js';
import { Environment } from './environment.js';
import { Athletes } from './athletes.js';
import { AthletesLayer } from './characters/layer.js';
import { pixelRatio, PROFILES } from './graphics.js';
import { CameraDirector, normalizeCameraMode } from './env/camera.js';
import { PostPipeline, postSettings } from './env/post.js';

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
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'default' });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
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
    this.athletes = new AthletesLayer(this.scene, players, { Athletes, camera: this.camera, quality: this.profile });
    this.athletes.setLighting(this.environment.lighting.preset);
    this.projectVector = new THREE.Vector3();
    this.groundFocus = new THREE.Vector3();
    this.helmetPoint = new THREE.Vector3();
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
    this.athletes.setLighting(this.environment.lighting.preset);
    this.post?.setGrade(this.environment.grade);
  }

  // What the stadium's video boards show (null: the club card).
  setBoard(info) {
    this.environment.stadium?.setBoard(info);
  }

  setLighting(mode) {
    this.environment.setLighting(mode);
    this.athletes.setLighting(this.environment.lighting.preset);
    this.post?.setGrade(this.environment.grade);
  }

  setQuality(profile, scale = 1) {
    this.profile = profile;
    this.scale = scale;
    this.environment.setQuality(profile);
    this.athletes.setQuality(profile);
    this.post?.configure(postSettings(profile));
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

  setPlay(play, spot, flip, toGo = null) {
    this.currentSpot = spot;
    this.environment.setPlay(play, spot, flip, toGo);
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
    this.athletes.update(state, dt, { menu });
    this.renderer.info.reset();
    if (this.post?.enabled) {
      this.post.render(this.scene, this.camera, dt, { dof: this.director.depthOfField?.({ menu, replay }) ?? null, cinematic: menu || replay });
    } else {
      this.renderer.setRenderTarget(null);
      this.renderer.render(this.scene, this.camera);
    }
  }

  // Centre of the grass tile: on the ground about 10 yd in front of the camera.
  tuftFocus() {
    const camera = this.camera.position, target = this.director.target;
    const dx = target.x - camera.x, dz = -target.z - camera.z, length = Math.hypot(dx, dz) || 1;
    return this.groundFocus.set(camera.x + dx / length * 10, 0, camera.z + dz / length * 10);
  }
}
