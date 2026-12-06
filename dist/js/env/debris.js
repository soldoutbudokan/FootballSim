import * as THREE from '../../vendor/three.module.js';

// Turf spray: the crumbs of grass and soil a tackle or a ball hitting the
// ground kicks up. One small pool of points, moved on the CPU (a burst is a
// few dozen specks that live half a second).

const COUNT = 220;
const GRAVITY = 10.7;   // yards / s^2

export class Debris {
  constructor(scene) {
    this.position = new Float32Array(COUNT * 3);
    this.velocity = new Float32Array(COUNT * 3);
    this.life = new Float32Array(COUNT);
    this.next = 0;
    this.live = 0;
    this.seed = 1;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.position, 3));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
    for (let i = 0; i < COUNT; i++) this.position[i * 3 + 1] = -5;
    const material = new THREE.PointsMaterial({ color: '#2f3d1f', size: 0.055, sizeAttenuation: true });
    this.points = new THREE.Points(geometry, material);
    this.points.name = 'debris';
    this.points.frustumCulled = false;
    this.points.visible = false;
    scene.add(this.points);
    this.enabled = true;
  }

  random() {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }

  // A burst at scene (x, z), thrown mostly along (dx, dz).
  burst(x, z, dx = 0, dz = 0, amount = 40, power = 1) {
    if (!this.enabled) return;
    for (let k = 0; k < amount; k++) {
      const i = this.next, a = this.random() * Math.PI * 2, speed = (0.6 + this.random() * 2.2) * power;
      this.next = (this.next + 1) % COUNT;
      this.position[i * 3] = x + (this.random() - 0.5) * 0.5;
      this.position[i * 3 + 1] = 0.03;
      this.position[i * 3 + 2] = z + (this.random() - 0.5) * 0.5;
      this.velocity[i * 3] = Math.cos(a) * speed * 0.6 + dx * (0.3 + this.random() * 0.5);
      this.velocity[i * 3 + 1] = (1.2 + this.random() * 2.6) * power;
      this.velocity[i * 3 + 2] = Math.sin(a) * speed * 0.6 + dz * (0.3 + this.random() * 0.5);
      this.life[i] = 0.35 + this.random() * 0.4;
    }
    this.live = Math.max(this.live, 0.8);
    this.points.visible = true;
  }

  update(dt) {
    if (this.live <= 0) return;
    this.live -= dt;
    const p = this.position, v = this.velocity;
    for (let i = 0; i < COUNT; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      v[i * 3 + 1] -= GRAVITY * dt;
      p[i * 3] += v[i * 3] * dt;
      p[i * 3 + 1] += v[i * 3 + 1] * dt;
      p[i * 3 + 2] += v[i * 3 + 2] * dt;
      // Spent, or back in the grass.
      if (this.life[i] <= 0 || p[i * 3 + 1] < 0) { p[i * 3 + 1] = -5; this.life[i] = 0; }
    }
    this.points.geometry.attributes.position.needsUpdate = true;
    if (this.live <= 0) this.points.visible = false;
  }
}
