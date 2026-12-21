import * as THREE from '../../vendor/three.module.js';
import { sceneZ } from './common.js';
import { MARKER, markerPlacement } from '../broadcast.js';

// The broadcast's down-and-distance plate, painted on the turf before the
// snap ("3RD & 4"): navy with a gold edge, in the HUD's typeface. It fades
// in with the huddle, fades out at the snap, and is not drawn in the menu or
// a replay. Where it lies and which way it reads follow the camera
// (broadcast.js markerPlacement). Like the lines it is drawn over the turf
// and under the players.
const FADE = 0.3;   // seconds to fade in or out
const SIZE = [512, 128];
const FONT = 'italic 800 92px "Barlow Condensed", "Arial Narrow", sans-serif';

export class DownMarker {
  constructor(parent, anisotropy = 1) {
    this.canvas = document.createElement('canvas');
    [this.canvas.width, this.canvas.height] = SIZE;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = anisotropy;
    const geometry = new THREE.PlaneGeometry(MARKER.width, MARKER.depth);
    geometry.rotateX(-Math.PI / 2);
    this.material = new THREE.MeshBasicMaterial({
      map: this.texture, transparent: true, opacity: 0, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    });
    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.name = 'down-marker';
    this.mesh.position.y = 0.012;
    this.mesh.renderOrder = 3;
    this.mesh.visible = false;
    parent.add(this.mesh);
    this.text = null;
    this.spot = 0;
    this.toGo = 0;
    this.mode = null;
    this.opacity = 0;
    // The typeface may still be loading: draw again once it is there.
    document.fonts?.load?.(FONT).then(() => { if (this.text) this.draw(); }, () => {});
  }

  // `text` null: no plate for this snap (no downs to play, a kick, a try).
  set(text, spot, toGo) {
    this.spot = spot;
    this.toGo = toGo ?? 0;
    this.mode = null;
    if (text === this.text) return;
    this.text = text;
    if (text) this.draw();
  }

  draw() {
    const [w, h] = SIZE, g = this.canvas.getContext('2d');
    g.clearRect(0, 0, w, h);
    g.fillStyle = 'rgba(9, 26, 45, 0.86)';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#f2c230';
    g.fillRect(0, h - 14, w, 14);
    g.fillRect(0, 0, 14, h - 14);
    g.fillStyle = '#ffffff';
    g.font = FONT;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(this.text, w / 2 + 7, (h - 14) / 2 + 4, w - 60);
    this.texture.needsUpdate = true;
  }

  // Once per rendered frame. `show`: before the snap, in play (not the menu
  // or a replay). `mode`: the camera ('game', 'broadcast', 'all22').
  update(show, mode, dt) {
    const target = show && this.text ? 1 : 0;
    const step = dt > 0 ? dt / FADE : 1;
    this.opacity = target > this.opacity ? Math.min(target, this.opacity + step) : Math.max(target, this.opacity - step);
    this.mesh.visible = this.opacity > 0.01;
    if (!this.mesh.visible) return;
    this.material.opacity = this.opacity;
    if (mode !== this.mode) {
      this.mode = mode;
      const at = markerPlacement(mode, this.spot, this.toGo);
      this.mesh.position.set(at.x, this.mesh.position.y, sceneZ(at.z));
      this.mesh.rotation.y = at.yaw;
    }
  }
}
