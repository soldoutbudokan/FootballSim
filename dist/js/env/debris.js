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

// Pyro: the spark fountains a stadium sets off behind the end zone when the
// home team scores. A pool of additive points far brighter than white, so
// the bloom takes them, and a glowing core at each fountain; a fountain
// throws sparks up some twelve yards for a second and a half, and they fall
// and die.

const SPARKS = 2400;
const SPARK_RATE = 1500;                 // sparks a second, all fountains together
const SPARK_COLOR = [9, 6.6, 2.9];

// A soft round dot (sparks) or a tall soft flame (the core).
function glowTexture(tall) {
  const canvas = document.createElement('canvas');
  canvas.width = 64; canvas.height = tall ? 256 : 64;
  const c = canvas.getContext('2d');
  if (tall) {
    // Half an ellipse standing on its base: brightest low and in the middle.
    c.translate(32, 256); c.scale(1, 8);
    const g = c.createRadialGradient(0, 0, 0, 0, 0, 32);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.22, 'rgba(255,255,255,0.55)'); g.addColorStop(0.6, 'rgba(255,255,255,0.12)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g; c.fillRect(-32, -32, 64, 32);
  } else {
    const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.3, 'rgba(255,255,255,0.7)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g; c.fillRect(0, 0, 64, 64);
  }
  return new THREE.CanvasTexture(canvas);
}

export class Pyro {
  constructor(scene) {
    this.scene = scene;
    this.position = new Float32Array(SPARKS * 3);
    this.velocity = new Float32Array(SPARKS * 3);
    this.color = new Float32Array(SPARKS * 3);
    this.life = new Float32Array(SPARKS);
    this.span = new Float32Array(SPARKS).fill(1);
    this.next = 0;
    this.seed = 7;
    this.sites = [];
    this.cores = [];
    this.burning = 0;     // seconds of emission left
    this.burn = 1;        // seconds of emission asked for
    this.owed = 0;        // sparks owed by the emission rate
    this.live = 0;        // seconds until the last spark is out
    this.points = null;   // built at the first touchdown
  }

  build() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.position, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(this.color, 3));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
    for (let i = 0; i < SPARKS; i++) this.position[i * 3 + 1] = -5;
    const material = new THREE.PointsMaterial({ map: glowTexture(false), size: 0.34, sizeAttenuation: true, vertexColors: true, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false });
    this.points = new THREE.Points(geometry, material);
    this.points.name = 'pyro';
    this.points.frustumCulled = false;
    this.points.renderOrder = 6;
    this.scene.add(this.points);
    this.coreMaterial = new THREE.SpriteMaterial({ map: glowTexture(true), color: new THREE.Color(0, 0, 0), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false });
  }

  random() {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }

  // Fountains at scene points [[x, z], ...], burning for `seconds`.
  fire(sites, seconds = 1.5) {
    if (!this.points) this.build();
    this.sites = sites;
    this.burning = this.burn = seconds;
    this.live = seconds + 1.8;
    this.points.visible = true;
    while (this.cores.length < sites.length) {
      const core = new THREE.Sprite(this.coreMaterial);
      core.name = 'pyro-core';
      core.center.set(0.5, 0);
      core.scale.set(2.6, 9, 1);
      core.renderOrder = 6;
      this.scene.add(core);
      this.cores.push(core);
    }
    this.cores.forEach((core, i) => {
      core.visible = i < sites.length;
      if (core.visible) core.position.set(sites[i][0], 0.3, sites[i][1]);
    });
  }

  update(dt) {
    if (this.live <= 0) return;
    this.live -= dt;
    const p = this.position, v = this.velocity, c = this.color;
    if (this.burning > 0 && this.sites.length) {
      this.burning -= dt;
      this.owed += SPARK_RATE * dt;
      while (this.owed >= 1) {
        this.owed -= 1;
        const i = this.next, site = this.sites[Math.floor(this.random() * this.sites.length) % this.sites.length], a = this.random() * Math.PI * 2, out = this.random() * this.random() * 2.6;
        this.next = (this.next + 1) % SPARKS;
        p[i * 3] = site[0]; p[i * 3 + 1] = 0.4; p[i * 3 + 2] = site[1];
        v[i * 3] = Math.cos(a) * out; v[i * 3 + 1] = 9 + this.random() * 9; v[i * 3 + 2] = Math.sin(a) * out;
        this.life[i] = this.span[i] = 0.7 + this.random() * 0.9;
      }
    }
    // The core swells as the fountain lights and dies with it.
    const lit = this.burning > 0 ? Math.min(1, (this.burn - this.burning) / 0.12) * (0.85 + 0.15 * this.random()) : 0;
    this.coreMaterial.color.setRGB(5.2 * lit, 3.8 * lit, 1.7 * lit);
    for (const core of this.cores) if (core.visible) core.scale.y = 8 + 4 * lit;
    for (let i = 0; i < SPARKS; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      v[i * 3 + 1] -= GRAVITY * dt;
      p[i * 3] += v[i * 3] * dt;
      p[i * 3 + 1] += v[i * 3 + 1] * dt;
      p[i * 3 + 2] += v[i * 3 + 2] * dt;
      const k = Math.max(0, this.life[i] / this.span[i]), glow = k * k;
      c[i * 3] = SPARK_COLOR[0] * glow; c[i * 3 + 1] = SPARK_COLOR[1] * glow; c[i * 3 + 2] = SPARK_COLOR[2] * glow;
      if (this.life[i] <= 0 || p[i * 3 + 1] < 0) { p[i * 3 + 1] = -5; this.life[i] = 0; }
    }
    this.points.geometry.attributes.position.needsUpdate = true;
    this.points.geometry.attributes.color.needsUpdate = true;
    if (this.live <= 0) {
      this.points.visible = false;
      for (const core of this.cores) core.visible = false;
    }
  }
}
