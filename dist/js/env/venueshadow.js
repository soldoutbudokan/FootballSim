import * as THREE from '../../vendor/three.module.js';
import { BOWL } from './bowl.js';
import { sceneZ } from './common.js';

// The practice facility's sun shadow, baked. Its trees, buildings, poles,
// fence, film tower and sideline never move, so they are drawn once from the
// sun into a depth map over the whole site whenever the light or the tier
// changes, and every material that takes the stadium roof's shade samples it
// through the same hook (bowl.js, bowlOn 2): the turf out to the trees, the
// athletes, the ball, the posts, the props and the trees themselves. Every
// tier gets long tree and pole shadows, Performance included, with no pass
// per frame; the sun's own small map that follows the play is left with the
// players, the ball and the goal posts. At night the poles light the field
// and nothing is baked.

// The ground the baked shadow covers (scene coordinates): both fields, the
// fence, the sideline, the building, the lawn and the near belts of trees.
const AREA = { x0: -150, x1: 190, z0: sceneZ(204), z1: sceneZ(-112), y0: -1, y1: 32 };
// The lowest sun the shadows are baked from (see setSun).
const MIN_ELEVATION = THREE.MathUtils.degToRad(16);
// Map size and soft taps per tier (props level 0..3).
const TIERS = [{ size: 1024, soft: 0 }, { size: 2048, soft: 0 }, { size: 4096, soft: 1.1 }, { size: 4096, soft: 1.1 }];

// A depth map read with hardware compares.
function depthTarget(size) {
  const depth = new THREE.DepthTexture(size, size, THREE.UnsignedShortType);
  depth.compareFunction = THREE.LessEqualCompare;
  depth.minFilter = depth.magFilter = THREE.LinearFilter;
  return new THREE.WebGLRenderTarget(size, size, { format: THREE.RedFormat, depthTexture: depth, depthBuffer: true });
}

export class VenueShadow {
  constructor(renderer) {
    this.renderer = renderer;
    this.scene = new THREE.Scene();
    this.scene.matrixWorldAutoUpdate = false;
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 2);
    this.casters = [];
    this.solid = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
    this.target = null;
    this.tier = TIERS[1];
    this.sun = new THREE.Vector3(0, 1, 0);
    this.dirty = true;
    this.on = null;
    // Every shader under the bowl's hook binds the map, in the stadium and at
    // night too. A sampler of depth compares draws nothing with any other
    // texture bound (three's own stand-in is never allocated), so until the
    // first bake it gets a 1x1 map of its own, cleared to "in the sun".
    this.blank = depthTarget(1);
    const previous = renderer.getRenderTarget();
    renderer.setRenderTarget(this.blank);
    renderer.clear(false, true, false);
    renderer.setRenderTarget(previous);
    BOWL.venueShadow.value = this.blank.depthTexture;
  }

  // Meshes under `root` that cast, drawn through depth-only stand-ins that
  // share their geometry, or have their own (`userData.caster`: the trees,
  // whose cards turn to the camera, not to the sun). A stand-in
  // is drawn when its source's parents are visible, so the sideline's small
  // props go with their tier. While the bake is in use its sources leave the
  // sun's own map; at night they cast there again, from the pole banks.
  add(root, test) {
    root.updateMatrixWorld(true);
    root.traverse(object => {
      if (!object.isMesh || !test(object) || object.material.transparent || object.material.userData.baked === false) return;
      const source = object.material, own = object.userData.caster;
      const material = own ? own.material : source.alphaTest > 0 && source.map
        ? new THREE.MeshBasicMaterial({ map: source.map, alphaTest: source.alphaTest * 0.85, side: THREE.DoubleSide, colorWrite: false })
        : this.solid;
      const stand = new THREE.Mesh(own ? own.geometry : object.geometry, material);
      stand.matrixAutoUpdate = false;
      stand.matrixWorld.copy(object.matrixWorld);
      stand.frustumCulled = false;
      this.scene.add(stand);
      this.casters.push({ stand, object, casts: object.castShadow });
    });
    this.dirty = true;
  }

  setQuality(level) {
    const tier = TIERS[Math.max(0, Math.min(3, level))];
    if (tier === this.tier) return;
    this.tier = tier;
    this.dirty = true;
  }

  // At golden hour (9 degrees) the belts west of the fields would lay six
  // times their height of shade, over the whole main field, and the low sun
  // on the players is the point of that light: the baked shadows are cast as
  // if from at least 16 degrees, so they still reach well onto the west half.
  setSun(direction) {
    const flat = Math.hypot(direction.x, direction.z) || 1, rise = Math.max(direction.y / flat, Math.tan(MIN_ELEVATION));
    const sun = new THREE.Vector3(direction.x / flat, rise, direction.z / flat).normalize();
    if (this.sun.equals(sun)) return;
    this.sun.copy(sun);
    this.dirty = true;
  }

  // Turns the baked shade on (by day at the facility) or off, and bakes it
  // first if anything changed: `facility` is the group whose parents' state
  // is not the stand-ins' business.
  use(on, facility) {
    if (on !== this.on) {
      this.on = on;
      for (const { object, casts } of this.casters) object.castShadow = casts && !on;
    }
    if (!on) {
      if (BOWL.bowlOn.value > 1.5) BOWL.bowlOn.value = 0;
      return;
    }
    if (this.dirty) this.bake(facility);
    BOWL.bowlOn.value = 2;
    // Open sky over the facility: the shade under a crown keeps only a
    // little of the sun, through the leaves.
    BOWL.bowlBounce.value = 0.05;
  }

  bake(facility) {
    this.dirty = false;
    const { size, soft } = this.tier;
    if (this.target?.width !== size) {
      this.target?.dispose();
      this.target = depthTarget(size);
    }
    for (const { stand, object } of this.casters) {
      let shown = true;
      for (let o = object.parent; o && o !== facility; o = o.parent) shown &&= o.visible;
      stand.visible = shown;
    }
    // An orthographic view down the sun that just holds the area's box.
    const camera = this.camera, centre = new THREE.Vector3((AREA.x0 + AREA.x1) / 2, 0, (AREA.z0 + AREA.z1) / 2);
    camera.position.copy(centre).addScaledVector(this.sun, 600);
    camera.up.set(0, 1, 0);
    if (Math.abs(this.sun.y) > 0.999) camera.up.set(0, 0, -1);
    camera.lookAt(centre);
    camera.updateMatrixWorld();
    const box = new THREE.Box3(), corner = new THREE.Vector3();
    for (let i = 0; i < 8; i++) {
      corner.set(i & 1 ? AREA.x1 : AREA.x0, i & 2 ? AREA.y1 : AREA.y0, i & 4 ? AREA.z1 : AREA.z0).applyMatrix4(camera.matrixWorldInverse);
      box.expandByPoint(corner);
    }
    camera.left = box.min.x; camera.right = box.max.x;
    camera.bottom = box.min.y; camera.top = box.max.y;
    // Trees outside the area still shade into it when the sun is low.
    camera.near = Math.max(1, -box.max.z - 120); camera.far = -box.min.z + 5;
    camera.updateProjectionMatrix();
    const renderer = this.renderer, previous = renderer.getRenderTarget();
    renderer.setRenderTarget(this.target);
    renderer.clear(true, true, false);
    renderer.render(this.scene, camera);
    renderer.setRenderTarget(previous);
    // World to map: x, y in 0..1 and depth in 0..1, as the hardware compares.
    BOWL.venueShadowMatrix.value.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);
    BOWL.venueShadow.value = this.target.depthTexture;
    // A receiver that is also a caster (a crown, a wall) must not shade
    // itself: half a yard of depth, more as the sun gets low and one texel
    // spans more of a surface it grazes.
    const texel = (box.max.x - box.min.x) / size, low = Math.max(0.12, Math.tan(Math.asin(Math.min(1, this.sun.y))));
    BOWL.venueShadowBias.value.set((0.35 + 1.2 * texel / low) / (camera.far - camera.near), soft / size);
  }
}
