import * as THREE from '../../vendor/three.module.js';
import { TAU, lerp, smoothstep } from './math.js';
import { EYE } from './face.js';

// Procedural geometry for the athletes and the ball. Every body part is built
// once and baked into the squad meshes by each rig (rig.js), so these builders
// spend their triangles where the silhouette shows: muscle and pad forms are
// sculpted into the lofts instead of being left to shading.

// ---------------------------------------------------------------------------
// Lofts: tubes along +Y whose cross-sections are superellipses. Key rings are
// {y, w, d, n?, x?, z?}: half width (x), half depth (z), squareness exponent
// (2 = ellipse, higher = squarer) and an optional centre offset.

const bumpAt = (x, c, w) => Math.exp(-(((x - c) / w) ** 2));

function superellipse(t, w, d, n) {
  const c = Math.cos(t), s = Math.sin(t), e = 2 / n;
  return [w * Math.sign(c) * Math.abs(c) ** e, d * Math.sign(s) * Math.abs(s) ** e];
}

function catmull(a, b, c, d, u) {
  return 0.5 * (2 * b + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (-a + 3 * b - 3 * c + d) * u * u * u);
}

function interpolateRings(keys, subdiv) {
  const full = keys.map(k => ({ x: 0, z: 0, n: 2, ...k }));
  const rings = [];
  for (let i = 0; i < full.length - 1; i++) {
    const k0 = full[Math.max(0, i - 1)], k1 = full[i], k2 = full[i + 1], k3 = full[Math.min(full.length - 1, i + 2)];
    for (let s = 0; s < subdiv; s++) {
      const u = s / subdiv;
      const ring = { y: k1.y + (k2.y - k1.y) * u };
      for (const key of ['w', 'd', 'n', 'x', 'z']) ring[key] = catmull(k0[key], k1[key], k2[key], k3[key], u);
      ring.w = Math.max(ring.w, 1e-4); ring.d = Math.max(ring.d, 1e-4); ring.n = Math.max(ring.n, 1.2);
      rings.push(ring);
    }
  }
  rings.push(full[full.length - 1]);
  return rings;
}

// Averages the duplicated normals along a UV seam so lofts shade smoothly.
function weldSeam(geometry, rows, cols) {
  const n = geometry.attributes.normal;
  for (let i = 0; i < rows; i++) {
    const a = i * cols, b = i * cols + cols - 1;
    const x = n.getX(a) + n.getX(b), y = n.getY(a) + n.getY(b), z = n.getZ(a) + n.getZ(b);
    const len = Math.hypot(x, y, z) || 1;
    n.setXYZ(a, x / len, y / len, z / len); n.setXYZ(b, x / len, y / len, z / len);
  }
}

// Angular distance between two angles, in 0..PI.
export function angleBetween(a, b) {
  const d = Math.abs(a - b) % TAU;
  return d > Math.PI ? TAU - d : d;
}

// A sculpt function for `loft`: a sum of soft mounds on the surface of the
// tube. Each mound is {y, t, sy, st, a}: centre height and angle (0 = +X,
// PI/2 = +Z), half sizes along and around, and height in yards (negative for
// a groove). `flat` (0..1) squares the mound off into a plate with soft
// edges: a pad under the cloth instead of a muscle belly.
export function mounds(list) {
  return (y, t) => {
    let h = 0;
    for (const m of list) {
      const dy = (y - m.y) / m.sy, dt = m.st ? angleBetween(t, m.t) / m.st : 0;
      const r2 = dy * dy + dt * dt;
      if (r2 > 6) continue;
      const g = Math.exp(-r2);
      h += m.a * (m.flat ? Math.min(1, g * (1 + 1.6 * m.flat)) : g);
    }
    return h;
  };
}

// `ao(v, t)` optionally bakes ambient occlusion into an `occlusion`
// attribute (the share of the sky a point sees, 0..1), with v running from
// the first key (0) to the last (1) and t the angle around the loft (0 = +X).
// It shades the light that comes from all round (sky, bounce, reflections,
// sheen), not the colour of the cloth: a crease stays its colour in the sun. `sculpt(y, t)` pushes the surface out (yards) along the
// ring's radius: muscle bellies, pads under the cloth, wrinkles. Keys may run
// up or down (limbs are authored from the joint downwards); `capTop` and
// `capBottom` always mean the upper and lower end, and faces always point
// outwards; keys that climb and then turn down inside themselves (a collar)
// are `turned`: they start at the outside, and v runs along them. `shape(y, t, point)` may move the finished point itself. A partial arc builds a fitted cloth panel; unlike a full tube,
// its two edges are not welded. `swing(y, t)` turns the points of a ring
// round it (radians) and leaves their u: the surface stays, its map slides.
export function loft(keys, { radial = 16, subdiv = 3, capTop = true, capBottom = true, flipU = false, ao = null, sculpt = null, shape = null, turned = false, arcStart = 0, arcLength = TAU, swing = null } = {}) {
  const rings = interpolateRings(keys, subdiv);
  const positions = [], uvs = [], indices = [], colors = [], occlusion = [];
  const cols = radial + 1, y0 = rings[0].y, y1 = rings[rings.length - 1].y, span = (y1 - y0) || 1;
  const shade = (v, t) => { colors.push(1, 1, 1); occlusion.push(ao ? ao(v, t) : 1); };
  for (const [row, r] of rings.entries()) {
    for (let j = 0; j <= radial; j++) {
      let t = arcStart + (j === radial && arcLength === TAU ? 0 : j / radial * arcLength);
      if (swing) t += swing(r.y, t);
      const v = turned ? row / (rings.length - 1) : (r.y - y0) / span;
      let [px, pz] = superellipse(t, r.w, r.d, r.n);
      if (sculpt) {
        const h = sculpt(r.y, t), len = Math.hypot(px, pz) || 1;
        px += px / len * h; pz += pz / len * h;
      }
      const at = [r.x + px, r.y, r.z + pz];
      if (shape) shape(r.y, t, at);
      positions.push(...at);
      uvs.push(flipU ? 1 - j / radial : j / radial, v);
      shade(v, t);
    }
  }
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * cols + j, b = (i + 1) * cols + j, c = a + 1, d = b + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  const cap = (ring, rowStart, up) => {
    const centre = positions.length / 3;
    positions.push(ring.x, ring.y, ring.z);
    uvs.push(0.5, (ring.y - y0) / span);
    shade((ring.y - y0) / span, Math.PI / 2);
    for (let j = 0; j < radial; j++) {
      const a = rowStart + j, b = a + 1;
      if (up) indices.push(centre, b, a); else indices.push(centre, a, b);
    }
  };
  // Built as if the keys ascend; a descending loft is flipped inside out
  // afterwards, which turns its first-ring cap into the top one.
  const descending = !turned && y1 < y0;
  if (descending ? capTop : capBottom) cap(rings[0], 0, false);
  if (descending ? capBottom : capTop) cap(rings[rings.length - 1], (rings.length - 1) * cols, true);
  if (descending) {
    for (let i = 0; i < indices.length; i += 3) { const t = indices[i + 1]; indices[i + 1] = indices[i + 2]; indices[i + 2] = t; }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('occlusion', new THREE.Float32BufferAttribute(occlusion, 1));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  if (Math.abs(arcLength - TAU) < 1e-6) weldSeam(geometry, rings.length, cols);
  return geometry;
}

// ---------------------------------------------------------------------------
// Pants. One piece for the left half of the body, from the waistband over the
// hip and the seat, down the thigh and over the knee to the cuff; the right
// half is its mirror image. Above the crotch each ring runs round the whole
// pelvis and is cut off flat at the midline, where the two halves meet along
// the fly and the seat seam; below it the ring closes round the thigh. So
// the seat runs into the leg as one surface: no shell hangs over another.
//
// Coordinates are the left thigh's: the hip joint at the origin, +X outward
// (the midline is at x = -PANTS.hip), +Z forward. The uv is the leg's (u
// round the ring from the outside seam, v from the hip to the cuff, running
// on above the hip); vertices above PANTS.split also carry `seat`, their
// place on the hips panel of the uniform atlas (u round the whole pelvis from
// the left side seam, v from the crotch to the waist), others (-1, -1). The
// split is the lowest ring that still runs round the whole pelvis: below it
// the inside of the thigh has no bearing round the body to map by.
export const PANTS = { hip: 0.112, split: 0.02, crotch: -0.078, top: 0.158, waist: 0.166, legTop: 0.075, cuff: -0.574 };

export function pants({ low = false, hero = false } = {}) {
  const radial = low ? 12 : hero ? 40 : 28, subdiv = low ? 1 : hero ? 3 : 2, H = PANTS.hip, cols = radial + 1;
  // [y, outer edge, inner edge (both from the midline), half depth, z]
  const rows = [
    // The waistband turns in under the jersey behind the belt.
    [PANTS.top, 0.15, -0.15, 0.103, 0], [0.14, 0.172, -0.172, 0.119, -0.003], [0.1, 0.188, -0.188, 0.124, -0.006], [0.06, 0.2026, -0.2026, 0.129, -0.013],
    [PANTS.split, 0.207, -0.207, 0.124, -0.013], [-0.02, 0.213, -0.12, 0.12, -0.008], [-0.05, 0.216, -0.04, 0.119, -0.003], [PANTS.crotch, 0.218, 0.004, 0.119, 0.001],
    [-0.105, 0.22, 0.008, 0.121, 0.003], [-0.2, 0.215, 0.009, 0.115, 0.006], [-0.3, 0.201, 0.023, 0.095, 0.005], [-0.39, 0.187, 0.037, 0.08, 0.002],
    [-0.45, 0.178, 0.046, 0.073, 0.008], [-0.5, 0.176, 0.048, 0.072, 0.011], [-0.545, 0.17, 0.054, 0.062, 0.004], [-0.566, 0.168, 0.056, 0.058, 0], [PANTS.cuff, 0.158, 0.066, 0.047, 0],
  ];
  const FRONT = Math.PI / 2, BACK = -Math.PI / 2, OUT = 0, IN = Math.PI, span = PANTS.top - PANTS.cuff, legSpan = PANTS.legTop - PANTS.cuff;
  const g = loft(rows.map(([y, outer, inner, d, z]) => ({ y, w: (outer - inner) / 2, d, x: (outer + inner) / 2 - H, z })), {
    radial, subdiv, capTop: false,
    // The outside seam, and with it the stripe, passes behind the hip joint:
    // through it, a raised thigh would fold the stripe in half at one point;
    // behind it, the bend is spread over an arc round the seat.
    swing: (y, t) => {
      const from = Math.min(t, 2 * Math.PI - t) / 1.45;
      return from < 1 ? -0.42 * (1 - from * from) ** 2 * Math.exp(-(((y - 0.005) / 0.125) ** 2)) : 0;
    },
    // Shaded in the crotch and down the inside of the thigh, under the
    // jersey at the waist, in the fold under the seat, behind the knee,
    // above the knee pad and at the tucked cuff.
    ao: (v, t) => {
      const y = PANTS.top - v * span, leg = (PANTS.legTop - y) / legSpan, front = smoothstep(-0.2, 0.6, Math.sin(t)), back = smoothstep(-0.2, 0.6, -Math.sin(t));
      const inside = smoothstep(0.2, 1, -Math.cos(t));
      return (1 - 0.2 * (1 - smoothstep(0.05, 0.3, leg)) * inside * smoothstep(0.03, -0.02, y))
        * (1 - 0.2 * (1 - smoothstep(0.1, 0.45, leg)) * inside * smoothstep(-0.02, -0.06, y))
        * (1 - 0.18 * smoothstep(0.12, PANTS.top, y)) * (1 - 0.36 * smoothstep(0.95, 1, leg))
        * (1 - 0.3 * Math.exp(-(((leg - 0.22) / 0.05) ** 2)) * back) * (1 - 0.28 * Math.exp(-(((leg - 0.84) / 0.04) ** 2)) * back)
        * (1 - 0.25 * Math.exp(-(((leg - 0.74) / 0.03) ** 2)) * front) * (1 - 0.18 * Math.exp(-(((leg - 0.92) / 0.025) ** 2)) * front);
    },
    sculpt: mounds([
      { y: 0.03, t: BACK + 0.5, sy: 0.085, st: 0.9, a: 0.014 },                // the seat: knit stretched over it, not into it
      { y: 0.115, t: OUT + 0.25, sy: 0.03, st: 0.4, a: 0.006, flat: 0.6 },     // hip pad
      { y: -0.2, t: FRONT - 0.15, sy: 0.085, st: 0.5, a: 0.013, flat: 0.7 },   // thigh pad
      { y: -0.27, t: OUT + 0.35, sy: 0.1, st: 0.45, a: 0.006 },               // outer quad
      { y: -0.37, t: IN - 0.5, sy: 0.04, st: 0.4, a: 0.006 },                 // teardrop above the knee
      { y: -0.2, t: BACK, sy: 0.11, st: 0.6, a: 0.009 },                      // hamstrings
      { y: -0.475, t: FRONT, sy: 0.036, st: 0.55, a: 0.013, flat: 0.5 },      // knee pad
      { y: -0.47, t: BACK, sy: 0.03, st: 0.5, a: -0.006 },                    // back of the knee
      { y: -0.562, t: 0, sy: 0.008, st: 0, a: 0.003 },                        // cuff band
    ]),
  });
  const p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv, col = g.attributes.color, occ = g.attributes.occlusion;
  // Cut at the midline: what would lie across it is brought onto it, and the
  // faces that end up wholly in that plane (the wall between the two halves)
  // are dropped. The surface meets its mirror image there, so its normals
  // there lie in the plane.
  const flat = new Uint8Array(p.count);
  for (let i = 0; i < p.count; i++) {
    // The cleft of the seat and the crotch lie in shade.
    const deep = (1 - smoothstep(0, 0.03, p.getX(i) + H)) * smoothstep(0.12, 0.05, p.getY(i)) * (p.getZ(i) < 0.02 ? 1 : 0.5);
    if (deep > 0) occ.setX(i, occ.getX(i) * (1 - 0.24 * deep));
    if (p.getX(i) > -H) continue;
    flat[i] = 1;
    p.setX(i, -H);
    const ny = n.getY(i), nz = n.getZ(i), len = Math.hypot(ny, nz);
    if (len > 1e-4) n.setXYZ(i, 0, ny / len, nz / len); else n.setXYZ(i, 0, 0, p.getZ(i) < 0 ? -1 : 1);
  }
  // The ring at the split is doubled: the faces above it take the hips panel,
  // the faces below it the leg panel.
  const first = rows.findIndex(r => r[0] === PANTS.split) * subdiv * cols, extra = cols, total = p.count + extra;
  const position = new Float32Array(total * 3), normal = new Float32Array(total * 3), uvs = new Float32Array(total * 2), color = new Float32Array(total * 3), shade = new Float32Array(total), seat = new Float32Array(total * 2).fill(-1);
  const put = (to, from, hips) => {
    const x = p.getX(from), y = p.getY(from), z = p.getZ(from);
    position.set([x, y, z], to * 3); normal.set([n.getX(from), n.getY(from), n.getZ(from)], to * 3); color.set([col.getX(from), col.getY(from), col.getZ(from)], to * 3);
    shade[to] = occ.getX(from);
    uvs.set([uv.getX(from), (PANTS.legTop - y) / legSpan], to * 2);
    if (hips) {
      // (The ring closes on itself at the outside seam: u is 0 where it starts
      // and 1 where it ends, and never crosses over.)
      // Measured round the split ring's own middle, so that the side stripe
      // runs on from one panel to the other without a jog.
      // (Its place in the ring counts from the seam, wherever that lies.)
      const at = i => Math.atan2(p.getZ(i) + 0.013, p.getX(i) + H) / (2 * Math.PI), seam = at(from - from % cols), ahead = uv.getX(from) < 0.5;
      let turn = at(from);
      // (True to size beside the seam, for the stripe; the difference is made
      // up toward the fly and the seat.)
      if (Math.abs(turn) < 0.25) {
        const off = Math.abs(turn - seam), reach = turn > seam ? 0.25 - seam : 0.25 + seam;
        turn = Math.sign(turn - seam) * (off + (0.25 - reach) * smoothstep(0.06, reach, off));
      }
      const around = ahead ? Math.max(0, turn < -0.25 ? turn + 1 : turn) : Math.min(1, turn < 0.25 ? turn + 1 : turn);
      seat.set([around, (y - PANTS.crotch) / (PANTS.waist - PANTS.crotch)], to * 2);
    }
  };
  for (let i = 0; i < p.count; i++) put(i, i, i < first);
  for (let j = 0; j < cols; j++) put(p.count + j, first + j, true);
  const index = [];
  for (let i = 0; i < g.index.count; i += 3) {
    const tri = [g.index.getX(i), g.index.getX(i + 1), g.index.getX(i + 2)];
    if (tri.every(v => flat[v])) continue;
    const upper = tri.some(v => v < first);
    index.push(...tri.map(v => (upper && v >= first && v < first + cols ? p.count + v - first : v)));
  }
  g.dispose();
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(position, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  out.setAttribute('color', new THREE.BufferAttribute(color, 3));
  out.setAttribute('occlusion', new THREE.BufferAttribute(shade, 1));
  out.setAttribute('seat', new THREE.BufferAttribute(seat, 2));
  out.setIndex(index);
  return out;
}

// ---------------------------------------------------------------------------
// Utilities

export function mergeGeometries(list) {
  const positions = [], normals = [], uvs = [], colors = [], occlusion = [], indices = [];
  let offset = 0;
  for (const g of list) {
    const geo = g.index ? g : g.toNonIndexed();
    const p = geo.attributes.position, n = geo.attributes.normal, uv = geo.attributes.uv, col = geo.attributes.color, occ = geo.attributes.occlusion;
    for (let i = 0; i < p.count; i++) {
      positions.push(p.getX(i), p.getY(i), p.getZ(i));
      normals.push(n.getX(i), n.getY(i), n.getZ(i));
      uvs.push(uv ? uv.getX(i) : 0, uv ? uv.getY(i) : 0);
      colors.push(col ? col.getX(i) : 1, col ? col.getY(i) : 1, col ? col.getZ(i) : 1);
      occlusion.push(occ ? occ.getX(i) : 1);
    }
    if (geo.index) for (let i = 0; i < geo.index.count; i++) indices.push(geo.index.getX(i) + offset);
    else for (let i = 0; i < p.count; i++) indices.push(i + offset);
    offset += p.count;
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  merged.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  merged.setAttribute('occlusion', new THREE.Float32BufferAttribute(occlusion, 1));
  merged.setIndex(indices);
  return merged;
}

// Uniform vertex colour, so parts can be merged with differently tinted parts.
export function tint(geometry, color) {
  const c = new THREE.Color(color), count = geometry.attributes.position.count, data = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) { data[i * 3] = c.r; data[i * 3 + 1] = c.g; data[i * 3 + 2] = c.b; }
  geometry.setAttribute('color', new THREE.BufferAttribute(data, 3));
  return geometry;
}

// Multiplies the vertex colours by shade(x, y, z): baked occlusion or a
// second tone on part of a mesh.
export function shadeBy(geometry, shade) {
  const p = geometry.attributes.position;
  if (!geometry.attributes.color) tint(geometry, '#ffffff');
  const c = geometry.attributes.color;
  for (let i = 0; i < p.count; i++) {
    const k = shade(p.getX(i), p.getY(i), p.getZ(i));
    c.setXYZ(i, c.getX(i) * k, c.getY(i) * k, c.getZ(i) * k);
  }
  return geometry;
}

// Mirror image across the YZ plane with corrected winding.
export function mirrorX(geometry) {
  const g = geometry.clone();
  g.scale(-1, 1, 1);
  const index = g.index.array;
  for (let i = 0; i < index.length; i += 3) { const t = index[i + 1]; index[i + 1] = index[i + 2]; index[i + 2] = t; }
  g.index.needsUpdate = true;
  g.computeVertexNormals();
  return g;
}

function tube(points, radius, radial = 6, tubular = 20) {
  const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)));
  return new THREE.TubeGeometry(curve, tubular, radius, radial, false);
}

function ellipsoid(x, y, z, rx, ry, rz, w = 12, h = 8) {
  const g = new THREE.SphereGeometry(1, w, h);
  g.scale(rx, ry, rz); g.translate(x, y, z);
  return g;
}

function box(x, y, z, sx, sy, sz, rot = null) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (rot) { g.rotateX(rot[0]); g.rotateY(rot[1]); g.rotateZ(rot[2]); }
  g.translate(x, y, z);
  return g;
}

// ---------------------------------------------------------------------------
// Helmet. Spherical parameterisation around the shell centre: theta runs
// around the vertical axis (0 = front, +PI/2 = the athlete's left, +X) and phi
// down from the crown. The lower edge depends on theta, which carves the face
// opening, the long jaw flaps and the lower back of the shell in one surface.
// The shell is a modern one: longer than it is wide, with a raised centre
// spine from the brow over the crown, a brow bumper, cheek flaps that reach
// forward along the jaw, and a flared rear bumper over the neck.

export const HELMET = { rx: 0.128, ry: 0.135, rz: 0.156 };
const DEG = Math.PI / 180;
const HELMET_PHI_MAX = 152 * DEG;
// Texels of the helmet texture (uniform.js) for parts that take their colour
// from vertex colours, and for the dark padding and edge trim.
export const HELMET_UV = { white: [0.03, 0.03], dark: [0.97, 0.03] };

// The face opening is a rounded rectangle: a level brow, then the front edge
// of the cheek flap dropping almost straight down to the jaw line, which runs
// level back past the ear before the edge climbs to the nape.
function helmetEdge(theta) {
  const a = Math.abs(theta);
  return (85 + 63 * smoothstep(35 * DEG, 49 * DEG, a) - 19 * smoothstep(100 * DEG, 150 * DEG, a)) * DEG;
}

// Column angles (degrees, one side): close together across the corner of the
// face opening, where the edge turns.
const HELMET_COLUMNS = [0, 5, 10, 15, 20, 25, 30, 36, 40, 44, 48, 52, 60, 70, 82, 94, 106, 118, 130, 142, 154, 167, 180];
const HELMET_COLUMNS_LOW = [0, 18, 36, 43, 50, 70, 95, 120, 150, 180];

function helmetPoint(theta, phi, scale, out) {
  // A dome down to the widest line; below it the shell is no longer a ball
  // but drops as a wall past the ears and the jaw, tucking in only slightly.
  const below = Math.max(0, (phi - Math.PI / 2) / (HELMET_PHI_MAX - Math.PI / 2));
  const girth = below > 0 ? 1 - 0.17 * below * below : Math.sin(phi), sy = below > 0 ? -0.95 * below : Math.cos(phi);
  const sx = girth * Math.sin(theta), sz = girth * Math.cos(theta);
  let x = HELMET.rx * sx, y = HELMET.ry * sy, z = HELMET.rz * sz;
  const a = Math.abs(theta), edge = helmetEdge(theta), rim = phi / edge;
  // The sides are flatter than an ellipsoid; the cheek flaps hug the face
  // and reach forward along the jaw.
  x *= 1 - 0.05 * smoothstep(0.5, 1, Math.abs(sx)) - 0.1 * smoothstep(-0.2, -0.9, sy);
  if (sz > 0) z += 0.012 * smoothstep(-0.2, -0.75, sy) * smoothstep(0.1, 0.5, Math.abs(sx));
  // The back is longer and fuller low down, then tucks in over the neck.
  if (sz < 0) z *= 1 + 0.1 * -sz * (1 - 0.9 * smoothstep(-0.2, -0.7, sy));
  // A slightly flatter crown than a pure ellipsoid.
  if (sy > 0) y *= 1 - 0.05 * sy * sy;
  // Raised centre spine, fading out towards the nape.
  let lift = 0.05 * Math.exp(-((x / 0.036) ** 2)) * smoothstep(-0.2, 0.45, sy) * (sz > 0 ? 1 : 1 - 0.6 * smoothstep(0, 0.8, -sz));
  // Shallow channels either side of the spine.
  lift -= 0.022 * Math.exp(-(((Math.abs(x) - 0.066) / 0.02) ** 2)) * smoothstep(0.1, 0.5, sy) * smoothstep(-0.6, 0.2, sz);
  // Brow bumper above the face opening and the rear bumper at the nape.
  lift += 0.055 * smoothstep(0.84, 1, rim) * (1 - smoothstep(28 * DEG, 38 * DEG, a));
  lift += 0.05 * smoothstep(0.86, 1, rim) * smoothstep(125 * DEG, 155 * DEG, a);
  const k = scale * (1 + lift);
  out.push(x * k, y * k, z * k);
}

// u, v on an azimuthal disc seen from above: the centre stripe is the line
// u = 0.5, the front of the shell is the top of the texture.
function helmetUV(theta, phi, out) {
  const r = 0.5 * phi / HELMET_PHI_MAX;
  out.push(0.5 + r * Math.sin(theta), 0.5 + r * Math.cos(theta));
}

export function helmetShell({ low = false, inner = 0.93 } = {}) {
  const half = low ? HELMET_COLUMNS_LOW : HELMET_COLUMNS, rows = low ? 7 : 20;
  // All the way round, from the back (-180) by the right side to the back.
  const ring = h => [...h.slice(1).reverse().map(d => -d), ...h].map(d => d * DEG);
  const outer = ring(half), padded = ring(half.filter((d, i) => i % 2 === 0 || i === half.length - 1));
  const positions = [], uvs = [], indices = [];
  const grid = (angles, rws, scale, uv, flip) => {
    const base = positions.length / 3, stride = angles.length;
    for (let i = 0; i <= rws; i++) {
      for (const theta of angles) {
        const phi = helmetEdge(theta) * i / rws;
        helmetPoint(theta, phi, scale, positions);
        if (uv) uvs.push(...uv); else helmetUV(theta, phi, uvs);
      }
    }
    for (let i = 0; i < rws; i++) {
      for (let j = 0; j < stride - 1; j++) {
        const a = base + i * stride + j, b = a + stride, c = a + 1, d = b + 1;
        if (flip) indices.push(a, c, b, b, c, d); else indices.push(a, b, c, b, d, c);
      }
    }
    return base;
  };
  grid(outer, rows, 1, null, false);
  const innerBase = grid(padded, Math.max(4, rows >> 1), inner, HELMET_UV.dark, true);
  // The edge trim: a dark band from the outer edge to the padding inside.
  const rim = positions.length / 3;
  for (const theta of outer) {
    const phi = helmetEdge(theta);
    helmetPoint(theta, phi, 1.005, positions); uvs.push(...HELMET_UV.dark);
    helmetPoint(theta, phi, inner, positions); uvs.push(...HELMET_UV.dark);
  }
  for (let j = 0; j < outer.length - 1; j++) {
    const o = rim + j * 2, inn = o + 1;
    indices.push(o, inn, o + 2, inn, inn + 2, o + 2);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  // The padding inside the shell sees little of the sky: it neither glows
  // with reflections nor catches the fill (the trim is half in, half out).
  const occlusion = new Float32Array(positions.length / 3).fill(1);
  occlusion.fill(0.35, innerBase, rim);
  for (let i = rim + 1; i < occlusion.length; i += 2) occlusion[i] = 0.5;
  geometry.setAttribute('occlusion', new THREE.BufferAttribute(occlusion, 1));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  weldSeam(geometry, rows + 1, outer.length);
  const n = geometry.attributes.normal;
  for (let j = 0; j < outer.length; j++) n.setXYZ(j, 0, 1, 0);
  for (let j = 0; j < padded.length; j++) n.setXYZ(innerBase + j, 0, -1, 0);
  return geometry;
}

// A thin block lying on the shell between two angles round it and two down
// from the crown (degrees), standing off it by `lift`.
function shellSlab(theta0, theta1, phi0, phi1, lift, nt = 4, np = 2) {
  const positions = [], indices = [];
  const at = (i, j, k) => helmetPoint((theta0 + (theta1 - theta0) * i / nt) * DEG, (phi0 + (phi1 - phi0) * j / np) * DEG, k, positions);
  const quad = (a, b, c, d) => indices.push(a, c, b, b, c, d);
  for (let j = 0; j <= np; j++) for (let i = 0; i <= nt; i++) at(i, j, lift);
  for (let j = 0; j < np; j++) for (let i = 0; i < nt; i++) { const a = j * (nt + 1) + i; quad(a, a + 1, a + nt + 1, a + nt + 2); }
  // Its four edges, each with vertices of its own so they stay sharp.
  const edge = list => {
    const base = positions.length / 3;
    for (const [i, j] of list) { at(i, j, lift); at(i, j, 0.99); }
    for (let n = 0; n < list.length - 1; n++) { const a = base + n * 2; quad(a, a + 2, a + 1, a + 3); }
  };
  const across = [...Array(nt + 1).keys()], down = [...Array(np + 1).keys()];
  edge(across.map(i => [nt - i, 0])); edge(across.map(i => [i, np])); edge(down.map(j => [0, j])); edge(down.map(j => [nt, np - j]));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(indices); g.computeVertexNormals();
  return g;
}

// Facemask and its clips in one vertex-coloured mesh (shell-local). The bars
// spring from the front edges of the cheek flaps. `cage`: the lineman's mask,
// with an extra bar across the eyes and three uprights to the brow; otherwise
// the open skill-position mask. `low`: the distant-athlete version, thicker
// tubes with fewer segments and no clips.
export function helmetHardware({ low = false, cage = false } = {}) {
  const parts = [], steel = '#a3a8ae', clip = '#14171b';
  const bar = (points, r = 0.0056, segments = 12) => parts.push(tint(low ? tube(points, r * 1.5, 3, Math.max(2, segments >> 1)) : tube(points, r, 8, segments), steel));
  const across = (side, mid, front, r, segments) => {
    const points = [[-side[0], side[1], side[2]], [-mid[0], mid[1], mid[2]], [0, front[1], front[2]], [mid[0], mid[1], mid[2]], side];
    bar(points, r, segments);
    return new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)));
  };
  // Where a bar passes x (it runs from -x to x): an upright starts and ends
  // inside the bars it is welded to.
  const cross = (curve, x) => {
    let a = 0, b = 1;
    for (let i = 0; i < 24; i++) { const m = (a + b) / 2; if (curve.getPoint(m).x < x) a = m; else b = m; }
    const p = curve.getPoint(a);
    return [p.x, p.y, p.z - 0.0012];
  };
  const sides = [[0.093, 0.0, 0.11], [0.097, -0.05, 0.107], [0.096, -0.094, 0.101], [0.088, -0.13, 0.09]];
  // The frame: a brow bar tucked under the bumper, bars under the eyes, at
  // the mouth and at the chin, tied together down both sides.
  const brow = across(sides[0], [0.07, 0.004, 0.154], [0, 0.006, 0.174]);
  const under = across(sides[1], [0.08, -0.056, 0.162], [0, -0.06, 0.202]);
  const mouth = across(sides[2], [0.077, -0.101, 0.158], [0, -0.106, 0.198]);
  const chin = across(sides[3], [0.062, -0.141, 0.14], [0, -0.148, 0.17]);
  const eyes = cage ? across([0.096, -0.025, 0.109], [0.078, -0.027, 0.16], [0, -0.028, 0.192], 0.005) : null;
  for (const s of [-1, 1]) {
    bar(sides.map(([x, y, z]) => [s * x, y, z]), 0.0054, 8);
    bar([cross(under, s * 0.03), cross(mouth, s * 0.031), cross(chin, s * 0.029)], 0.0048, 8);
    if (cage) bar([cross(brow, s * 0.05), cross(eyes, s * 0.053), cross(under, s * 0.054)], 0.0048, 6);
    if (low) continue;
    // Clips that hold the mask to the cheek flaps, and two loops over the
    // brow bar, each with its screw.
    for (const [x, y, z] of [[0.1, -0.024, 0.1], [0.099, -0.096, 0.095]]) {
      parts.push(tint(box(s * x, y, z, 0.006, 0.015, 0.024, [0, s * 0.62, 0]), clip));
      parts.push(tint(ellipsoid(s * (x + 0.0034), y, z - 0.004, 0.0028, 0.0042, 0.0042, 6, 4), '#c9cdd2'));
    }
  }
  if (cage) bar([cross(brow, 0), cross(eyes, 0), cross(under, 0)], 0.0048, 6);
  return mergeGeometries(parts);
}

// Chin cup with a high and a low strap to each side, buttoned to the outside
// of the shell.
export function chinStrap() {
  const parts = [], band = '#dcdcd6', snap = '#23272c';
  // A flat webbing: a tube pressed thin across the side of the head.
  const web = points => { const g = tube(points, 0.0072, 5, 7), p = g.attributes.position, n = g.attributes.normal; for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) - 0.0048 * n.getX(i)); return tint(g, band); };
  for (const s of [-1, 1]) {
    parts.push(web([[s * 0.1235, -0.05, 0.05], [s * 0.1125, -0.108, 0.088], [s * 0.078, -0.15, 0.112], [s * 0.034, -0.166, 0.126]]));
    parts.push(web([[s * 0.1125, -0.112, 0.004], [s * 0.1, -0.143, 0.05], [s * 0.07, -0.166, 0.092], [s * 0.032, -0.176, 0.116]]));
    parts.push(tint(ellipsoid(s * 0.125, -0.049, 0.05, 0.004, 0.0085, 0.0085, 6, 4), snap));
    parts.push(tint(ellipsoid(s * 0.1135, -0.111, 0.004, 0.004, 0.0085, 0.0085, 6, 4), snap));
  }
  // The brow bumper: a raised plate with a lip, a dark label and two screws,
  // and either side of it the loops that hold the mask's top bar.
  const slab = (t0, t1, p0, p1, lift, color) => parts.push(tint(shellSlab(t0, t1, p0, p1, lift), color));
  slab(-15, 15, 73.5, 84, 1.052, '#dfe1e3'); slab(-9, 9, 76.8, 80.6, 1.06, '#20262e');
  for (const s of [-1, 1]) {
    slab(s > 0 ? 11.2 : -13.6, s > 0 ? 13.6 : -11.2, 76.6, 80.8, 1.064, '#6d747c');
    slab(s > 0 ? 24 : -30, s > 0 ? 30 : -24, 74, 88, 1.05, '#1a1e23'); slab(s > 0 ? 26 : -28, s > 0 ? 28 : -26, 76, 79.2, 1.062, '#b9bec4');
  }
  // The jaw pads: they fill the shell either side of the cheeks, dull cloth
  // over foam (so little of the sky shows in them).
  for (const s of [-1, 1]) {
    const pad = tint(ellipsoid(s * 0.0745, -0.05, 0.057, 0.0215, 0.05, 0.043, 12, 10), '#2f3338'), n = pad.attributes.position.count, own = new Float32Array(n);
    for (let i = 0; i < n; i++) own[i] = 0.12 + 0.2 * smoothstep(0.02, 0.098, pad.attributes.position.getZ(i));
    pad.setAttribute('occlusion', new THREE.BufferAttribute(own, 1));
    parts.push(pad);
  }
  // The cup, open toward the chin, with a darker pad's edge above it.
  parts.push(tint(ellipsoid(0, -0.171, 0.112, 0.04, 0.0185, 0.025, 12, 6), '#e6e6e0'));
  parts.push(tint(ellipsoid(0, -0.1605, 0.111, 0.037, 0.0085, 0.022, 10, 4), '#4a4f55'));
  return mergeGeometries(parts);
}

// The tinted shield between the brow bar and the bar under the eyes.
export function helmetVisor({ low = false } = {}) {
  const positions = [], indices = [], cols = low ? 6 : 12, rows = low ? 1 : 3;
  for (let i = 0; i <= rows; i++) {
    for (let j = 0; j <= cols; j++) {
      const theta = (-84 + 168 * j / cols) * DEG, s = i / rows;
      positions.push(0.092 * Math.sin(theta), 0.006 - 0.062 * s, 0.103 + (0.064 + 0.027 * s) * Math.cos(theta));
    }
  }
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
    const a = i * (cols + 1) + j, b = a + cols + 1;
    indices.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(indices); g.computeVertexNormals();
  return g;
}

// The head: the jaw, the cheekbones, the brow over the sockets, the nose and
// the lips modelled in one skin, dense over the face and coarse behind it.
// What is finer (brows, lids' creases, stubble, the lips' edges) is painted
// and embossed (face.js). The face stays behind the facemask; it shows
// through the open cage on unvisored players and in every close view.
const HEAD_RINGS = [
  { y: -0.105, w: 0.032, d: 0.036, z: 0.022, n: 2.4 },
  { y: -0.09, w: 0.052, d: 0.056, z: 0.015, n: 2.7 },
  { y: -0.064, w: 0.0635, d: 0.066, z: 0.009, n: 2.5 },
  { y: -0.04, w: 0.069, d: 0.071, z: 0.005, n: 2.4 },
  { y: 0.005, w: 0.0765, d: 0.079, n: 2.1 },
  { y: 0.054, w: 0.0745, d: 0.084, z: -0.005 },
  { y: 0.093, w: 0.061, d: 0.07, z: -0.011 },
  { y: 0.113, w: 0.028, d: 0.037, z: -0.011 },
];
const HEAD_ROWS = [-0.105, -0.1, -0.095, -0.089, -0.083, -0.077, -0.072, -0.067, -0.063, -0.0595, -0.0565, -0.0535, -0.051, -0.0487, -0.0465, -0.044, -0.0415, -0.0385, -0.035, -0.031, -0.0275, -0.0245, -0.0215, -0.0185, -0.015, -0.011, -0.0065, -0.002, 0.003, 0.0075, 0.0115, 0.0155, 0.0195, 0.0235, 0.0275, 0.0315, 0.0355, 0.0395, 0.0435, 0.048, 0.055, 0.064, 0.074, 0.084, 0.093, 0.1, 0.107, 0.113];
// Angles from the nose round to the back, one side, degrees.
const HEAD_COLUMNS = [0, 3, 6, 9, 12, 16, 20, 24.5, 29, 34, 39, 45, 52, 60, 70, 84, 104, 128, 154, 180];

// How far a point of the face stands off the bare head, forward (yards).
function faceForm(x, y) {
  const at = (cx, cy, sx, sy, a) => a * Math.exp(-(((x - cx) / sx) ** 2) - ((y - cy) / sy) ** 2);
  let h = at(0.027, 0.0405, 0.02, 0.0075, 0.0052) + at(0, 0.036, 0.014, 0.009, 0.0035)          // brow ridge
    + at(EYE.x, 0.021, 0.0165, 0.0094, -0.0092) + at(0.0165, 0.02, 0.0055, 0.009, -0.004)       // sockets
    + at(0.045, 0.001, 0.016, 0.011, 0.0042) + at(0.034, -0.012, 0.014, 0.014, 0.0032)           // cheekbones, cheeks
    + at(0.05, -0.045, 0.012, 0.022, -0.0045)                                                    // the hollow of the cheek
    + at(0, -0.047, 0.026, 0.02, 0.0065)                                                         // muzzle
    + at(0, -0.0435, 0.02, 0.0042, 0.0026) + at(0, -0.0545, 0.0175, 0.005, 0.0036)               // lips
    + at(0, -0.0487, 0.023, 0.0019, -0.0026) + at(0, -0.066, 0.016, 0.006, -0.0028)
    + at(0, -0.087, 0.0175, 0.012, 0.0082) + at(0.05, -0.072, 0.012, 0.012, 0.003);              // chin, corner of the jaw
  // The nose: a bridge from between the brows that widens to the tip, the
  // tip's ball, a wing either side, cut back under them.
  const down = Math.min(1, Math.max(0, (0.034 - y) / 0.05)), under = smoothstep(-0.0275, -0.0205, y), start = 1 - smoothstep(0.022, 0.04, y);
  const wide = 0.0062 + 0.0042 * down * down;
  h += (0.0035 + 0.0185 * down ** 1.25) * start * under * Math.exp(-((Math.abs(x) / wide) ** 2.6));
  h += at(0, -0.0145, 0.0085, 0.0065, 0.0035) + at(0.0135, -0.018, 0.0058, 0.0062, 0.0088) * under;
  return h;
}

export function athleteFace({ low = false, hero = false } = {}) {
  // Back of the head at half the rows; a coarser set for the usual distance.
  const rows = hero ? HEAD_ROWS : low ? [-0.105, -0.088, -0.062, -0.04, -0.012, 0.022, 0.054, 0.093, 0.113] : HEAD_ROWS.filter((y, i) => i % 2 === 0 || i === HEAD_ROWS.length - 1);
  const half = hero ? HEAD_COLUMNS : low ? [0, 30, 65, 110, 180] : HEAD_COLUMNS.filter((a, i) => i % 2 === 0 || i === HEAD_COLUMNS.length - 1);
  // t = 0 is +X and a quarter turn is the nose; the seam is at the back.
  const angles = [...half.slice(1).reverse().map(a => -a), ...half].map(a => Math.PI / 2 + a * DEG);
  const rings = interpolateRings(HEAD_RINGS, 6), positions = [], uvs = [], colors = [], occlusion = [], indices = [], cols = angles.length;
  const bottom = rows[0], span = rows[rows.length - 1] - bottom;
  for (const y of rows) {
    let i = 0;
    while (i < rings.length - 2 && rings[i + 1].y < y) i++;
    const p = rings[i], q = rings[i + 1], k = Math.min(1, Math.max(0, (y - p.y) / (q.y - p.y))), mix = key => p[key] + (q[key] - p[key]) * k;
    for (const t of angles) {
      const [x, z] = superellipse(t, mix('w'), mix('d'), mix('n')), ahead = smoothstep(0.1, 0.45, Math.sin(t));
      positions.push(x, y, mix('z') + z + (low ? 0 : ahead * faceForm(Math.abs(x), y)));
      // The front half of the head unrolled (face.js); behind the ears its edge.
      uvs.push(Math.min(1, Math.max(0, 1 - t / Math.PI)), (y - bottom) / span);
      colors.push(1, 1, 1);
      // The helmet shades the brow, the temples and everything behind them;
      // the sockets and the underside of the nose are in their own shade.
      const v = (y - bottom) / span, ax = Math.abs(x);
      const own = 1 - 0.42 * Math.exp(-(((ax - EYE.x) / 0.016) ** 2) - ((y - 0.024) / 0.009) ** 2) - 0.35 * Math.exp(-((ax / 0.016) ** 2) - ((y + 0.028) / 0.005) ** 2);
      occlusion.push((0.64 + 0.36 * smoothstep(-0.2, 0.75, Math.sin(t))) * (1 - 0.36 * smoothstep(0.62, 0.86, v)) * (low || Math.sin(t) < 0 ? 1 : own));
    }
  }
  for (let i = 0; i < rows.length - 1; i++) for (let j = 0; j < cols - 1; j++) {
    const a = i * cols + j, b = a + cols;
    indices.push(a, b, a + 1, b, b + 1, a + 1);
  }
  // The crown and the underside of the chin are closed with a fan each.
  for (const [row, up] of [[0, false], [rows.length - 1, true]]) {
    const c = positions.length / 3, y = rows[row];
    positions.push(0, y, up ? HEAD_RINGS.at(-1).z : HEAD_RINGS[0].z); uvs.push(0, up ? 1 : 0); colors.push(1, 1, 1); occlusion.push(0.6);
    for (let j = 0; j < cols - 1; j++) { const a = row * cols + j; if (up) indices.push(c, a + 1, a); else indices.push(c, a, a + 1); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  g.setAttribute('occlusion', new THREE.Float32BufferAttribute(occlusion, 1));
  g.setIndex(indices);
  g.computeVertexNormals();
  weldSeam(g, rows.length, cols);
  return g;
}

// A patch of a sphere round each eye: `at(row, azimuth)` gives the elevation,
// `shade(row)` the colour. Angles in radians from straight ahead.
function eyePatch(radius, rows, azimuths, at, shade) {
  const parts = [];
  for (const s of [-1, 1]) {
    const positions = [], colors = [], indices = [], c = new THREE.Color(), cols = azimuths.length;
    for (let i = 0; i <= rows; i++) for (const az of azimuths) {
      const el = at(i / rows, az);
      positions.push(s * EYE.x + radius * Math.cos(el) * Math.sin(az), EYE.y + radius * Math.sin(el), EYE.z + radius * Math.cos(el) * Math.cos(az));
      c.set(shade(i / rows)); colors.push(c.r, c.g, c.b);
    }
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols - 1; j++) {
      const a = i * cols + j, b = a + cols;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    g.setIndex(indices); g.computeVertexNormals();
    parts.push(g);
  }
  return mergeGeometries(parts);
}

// The eyes: a ball each, the white greyed and shaded under the upper lid, the
// iris with its dark rim, the pupil. Both look the same way, a little in.
export function eyeballs() {
  const parts = [], c = new THREE.Color();
  // Rings round the axis of sight: angle, colour.
  const rings = [[0, '#050404'], [9.5, '#050404'], [10, '#3c2415'], [22, '#4a2d1a'], [25, '#180d08'], [28, '#8e857d'], [46, '#867a71'], [70, '#5c463d'], [88, '#2a1d19']];
  for (const s of [-1, 1]) {
    const positions = [], colors = [], indices = [], around = 10, toe = -s * 0.05;
    for (const [deg, hex] of rings) for (let j = 0; j <= around; j++) {
      const a = j / around * TAU, r = Math.sin(deg * DEG), x0 = r * Math.cos(a), y = r * Math.sin(a), z0 = Math.cos(deg * DEG);
      const x = x0 * Math.cos(toe) + z0 * Math.sin(toe), z = z0 * Math.cos(toe) - x0 * Math.sin(toe);
      positions.push(s * EYE.x + EYE.radius * x, EYE.y + EYE.radius * y, EYE.z + EYE.radius * z);
      c.set(hex).multiplyScalar(1 - 0.72 * smoothstep(-0.08, 0.36, y));
      colors.push(c.r, c.g, c.b);
    }
    for (let i = 0; i < rings.length - 1; i++) for (let j = 0; j < around; j++) {
      const a = i * (around + 1) + j, b = a + around + 1;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    g.setIndex(indices); g.computeVertexNormals();
    parts.push(g);
  }
  return mergeGeometries(parts);
}

// The lids: shells over the balls that leave an almond between them. The
// upper one ends in the dark line of the lashes. They take the skin's colour.
export function eyelids() {
  const azimuths = [-1.5, -1.05, -0.65, -0.22, 0.22, 0.65, 1.05, 1.5], almond = az => Math.max(0, Math.cos(az * 1.12));
  const upper = eyePatch(EYE.radius * 1.09, 7, azimuths, (r, az) => { const edge = 0.17 * almond(az) - 0.06; return r < 0.15 ? edge + 0.5 * r : edge + 0.07 + (1.38 - edge) * (r - 0.142) / 0.858; }, r => (r < 0.15 ? '#2c1d18' : r < 0.3 ? '#c2aaa0' : '#e6d6ce'));
  const lower = eyePatch(EYE.radius * 1.09, 4, azimuths, (r, az) => { const edge = -0.3 * almond(az) - 0.05; return -1.45 + (edge + 1.45) * r; }, r => (r > 0.95 ? '#b08c80' : '#e2d2ca'));
  return mergeGeometries([upper, lower]);
}

// The brows and the line of the mouth as solids, for the staff on the
// sideline, whose faces have no painted skin.
export function faceDetails() {
  const parts = [];
  for (const s of [-1, 1]) {
    parts.push(tint(ellipsoid(s * 0.032, 0.0395, 0.0765, 0.019, 0.0032, 0.0045, 6, 3), '#2a1f1a'));
    parts.push(tint(ellipsoid(s * 0.0072, -0.0242, 0.089, 0.0028, 0.0014, 0.003, 5, 3), '#2a1512'));
  }
  parts.push(tint(ellipsoid(0, -0.0487, 0.0775, 0.021, 0.0014, 0.0035, 6, 3), '#3b2620'));
  parts.push(tint(ellipsoid(0, -0.0545, 0.0785, 0.016, 0.0032, 0.0035, 6, 3), '#7a4a40'));
  return mergeGeometries(parts);
}

// ---------------------------------------------------------------------------
// What a head without a helmet wears: the sideline staff (figures.js) and the
// officials (officials.js).

// A sheet of quads over rows x columns points, `at(row, column)` giving each
// as [x, y, z, shade]. `out`: which way the triangles wind.
function sheetOf(rows, cols, at, out = 1) {
  const positions = [], colors = [], indices = [];
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
    const [x, y, z, shade = 1] = at(i, j);
    positions.push(x, y, z); colors.push(shade, shade, shade);
    if (i < rows - 1 && j < cols - 1) {
      const a = i * cols + j, b = a + cols;
      if (out > 0) indices.push(a, a + 1, b, b, a + 1, b + 1); else indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  g.setIndex(indices); g.computeVertexNormals();
  return g;
}

// A club cap in the face's frame (faceFrame): six panels sewn to a button,
// the front two standing up off the brow, and a curved bill. [crown, bill].
export function capGeometry(far = false) {
  // Round the head from the back; at a seam three columns close together.
  const columns = far ? Array.from({ length: 11 }, (_, i) => [-180 + 36 * i, 1])
    : Array.from({ length: 6 }, (_, k) => [[-180 + 60 * k, 0.62], [-176.5 + 60 * k, 1], [-150 + 60 * k, 1], [-123.5 + 60 * k, 1]]).flat().concat([[180, 0.62]]);
  const rows = far ? [0, 0.4, 0.75, 1] : [-1, 0, 0.2, 0.42, 0.62, 0.79, 0.92, 1];
  const rim = (a, out = 0) => [Math.sin(a) * (0.0808 + out), 0.0525 - 0.0085 * (1 - Math.cos(a)), Math.cos(a) * (0.0915 + out) - 0.0062];
  const crown = sheetOf(rows.length, columns.length, (i, j) => {
    const t = rows[i], a = columns[j][0] * DEG, seam = columns[j][1];
    if (t < 0) { const [x, y, z] = rim(a, -0.006); return [x, y + 0.004, z, 0.4]; }   // turned in under the edge
    const r = (1 - t ** 3) ** (1 / 2.3), front = 0.007 * Math.max(0, Math.cos(a)) ** 2 * bumpAt(t, 0.5, 0.35), dent = seam < 1 ? 0.0011 * r : 0;
    const [x, y, z] = rim(a);
    return [(x + Math.sin(a) * (0.0015 - dent)) * r, y + (0.1235 - y) * t, -0.0062 + (z + 0.0062 + Math.cos(a) * (front - dent)) * r - 0.002 * t, i === 1 ? 0.8 : seam];
  });
  const button = new THREE.SphereGeometry(0.0058, far ? 4 : 8, far ? 3 : 5).scale(1, 0.55, 1).translate(0, 0.1235, -0.0082);
  // The bill: from the rim over the brow, bent down at both sides.
  const across = far ? 5 : 11, along = far ? 3 : 5, thick = 0.0032;
  const face = under => sheetOf(along, across, (i, j) => {
    const u = 2 * j / (across - 1) - 1, v = i / (along - 1), a = u * 66 * DEG, [x, y, z] = rim(a, 0.001);
    const reach = 0.071 * (1 - Math.abs(u) ** 2.4) ** 0.62, wide = x * (1 + 0.04 * v);
    const drop = 0.006 * v + 2.2 * wide * wide * (0.3 + 0.7 * v);
    return [wide, y + 0.0055 - drop - under * thick * (1 - v ** 6), z + reach * v, under ? 0.62 : 1 - 0.12 * (1 - v) ** 3];
  }, under ? 1 : -1);
  return [mergeGeometries([crown, button]), mergeGeometries([face(0), face(1)])];
}

// Ears, in the face's frame (faceFrame): only a helmet hides that a head has none. Two
// flat shells, the rim thicker than the hollow inside it.
export function earGeometry(far = false) {
  return [1, -1].map(side => {
    const g = new THREE.SphereGeometry(1, far ? 6 : 14, far ? 5 : 11), p = g.attributes.position, shades = [];
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i), round = Math.hypot(y, z * (y < 0 ? 1.15 : 1)), outer = x * side > 0 ? 1 : 0;
      // The bowl of the ear, low and forward in it, the groove inside its rim, and the small knob before the canal.
      const bowl = outer * Math.exp(-(((y + 0.12) / 0.34) ** 2) - ((z - 0.12) / 0.3) ** 2), groove = outer * bumpAt(round, 0.7, 0.1) * smoothstep(0.35, -0.2, z) * smoothstep(-0.75, -0.2, y);
      const knob = outer * Math.exp(-(((y + 0.1) / 0.16) ** 2) - ((z - 0.62) / 0.16) ** 2);
      // Narrower at the lobe, its top leaning back and out.
      p.setXYZ(i, side * (0.0785 + 0.0068 * Math.abs(x) * Math.sign(x * side) - 0.0085 * bowl - 0.0035 * groove + 0.003 * knob + 0.006 * Math.max(0, y) + 0.006 * Math.max(0, -z)),
        0.031 * y, -0.008 + (y < 0 ? 0.0125 + 0.0065 * (1 + y) : 0.019) * z - 0.009 * y);
      const shade = 1 - 0.55 * bowl - 0.38 * groove - 0.25 * smoothstep(0.75, 1, z) * outer;
      shades.push(shade, shade, shade);
    }
    g.setAttribute('color', new THREE.Float32BufferAttribute(shades, 3));
    g.computeVertexNormals();
    return g;
  });
}

// Cropped hair for a bare head under a cap, in the face's frame: a skin over
// the skull from the temples round, down to the nape and the sideburns, full
// at the back of the head. Its edge runs in under the skin.
export function hairGeometry(low = false) {
  const rings = interpolateRings(HEAD_RINGS, 6), rows = low ? 6 : 11, cols = low ? 9 : 25, top = 0.06;
  return sheetOf(rows, cols, (i, j) => {
    const a = (72 + 216 * j / (cols - 1)) * DEG, back = smoothstep(0.1, -0.75, Math.cos(a)), burn = bumpAt(Math.abs(Math.sin(a)), 0.965, 0.03) * smoothstep(-0.2, 0.05, Math.cos(a));
    const hem = lerp(0.012, -0.052, smoothstep(0.12, 0.7, back)) - 0.024 * burn, y = hem + (top - hem) * i / (rows - 1);
    let k = 0;
    while (k < rings.length - 2 && rings[k + 1].y < y) k++;
    const p = rings[k], q = rings[k + 1], w = Math.min(1, Math.max(0, (y - p.y) / (q.y - p.y))), mix = key => p[key] + (q[key] - p[key]) * w;
    const [x, z] = superellipse(Math.PI / 2 - a, mix('w'), mix('d'), mix('n')), size = Math.hypot(x, z);
    const inside = Math.min(1, (y - hem) / 0.014) * smoothstep(0.32, 0.2, Math.cos(a)), off = -0.0025 + 0.0065 * inside + 0.0085 * back * bumpAt(y, 0.006, 0.034) * inside - 0.006 * smoothstep(0.036, 0.05, y);
    return [x * (1 + off / size), y, mix('z') + z * (1 + off / size), 0.8 + 0.2 * smoothstep(0.045, 0.0, y)];
  });
}

// ---------------------------------------------------------------------------
// Hands and feet

// Left glove: palm faces +X, thumb on the -Z side, fingers along -Y. The
// wrist is at the origin and the fingertips about 0.19 yd below it. The palm
// (`glove`) and the five digits (`digits`) are separate pieces in the same
// coordinates, modelled flat and straight: each digit bends at its own three
// joints (rig.js), so the shape of the hand is a matter of pose. `low`: the
// distant-athlete mitten, one piece on the hand bone.
//
// HAND_DIGITS: where each digit springs from the palm (its first joint), how
// long it is and how far along it the two outer joints lie; the thumb also
// leans out of the palm (Euler x then z).
export const HAND_DIGITS = [
  { name: 'thumb', base: [0.008, -0.04, -0.036], lean: [0.5, 0.32], length: 0.078, joints: [0.44, 0.78], radius: 0.0152 },
  { name: 'index', base: [0.004, -0.106, -0.0345], length: 0.07, joints: [0.42, 0.78], radius: 0.0112 },
  { name: 'middle', base: [0.004, -0.102, -0.0115], length: 0.079, joints: [0.42, 0.78], radius: 0.0112 },
  { name: 'ring', base: [0.004, -0.105, 0.0115], length: 0.073, joints: [0.42, 0.78], radius: 0.0112 },
  { name: 'pinky', base: [0.004, -0.114, 0.0345], length: 0.057, joints: [0.42, 0.78], radius: 0.0098 },
];

// The palm (+X) side of the glove is a darker grip surface; the wrist closes
// with a darker strap.
const gripShade = g => shadeBy(g, (x, y) => (y < -0.02 && x > 0.008 ? 0.5 : y > -0.013 ? 0.62 : 1));

export function glove({ low = false, hero = false } = {}) {
  if (low) {
    const hand = loft([
      { y: 0.012, w: 0.026, d: 0.029 }, { y: -0.04, w: 0.024, d: 0.044 },
      { y: -0.1, w: 0.022, d: 0.048, x: 0.004, n: 2.5 }, { y: -0.15, w: 0.02, d: 0.04, x: 0.016 }, { y: -0.176, w: 0.009, d: 0.024, x: 0.026 },
    ], { radial: 6, subdiv: 1 });
    return hand;
  }
  // Wrist band, the back of the hand with its knuckle ridge, and the palm.
  return gripShade(loft([
    { y: 0.016, w: 0.0335, d: 0.0345 }, { y: -0.012, w: 0.029, d: 0.034 },
    { y: -0.04, w: 0.021, d: 0.042, n: 2.4 }, { y: -0.075, w: 0.019, d: 0.048, x: 0.001, n: 2.8 },
    { y: -0.098, w: 0.0185, d: 0.049, x: 0.003, n: 3 }, { y: -0.113, w: 0.0135, d: 0.0465, x: 0.005, n: 3 },
  ], { radial: hero ? 16 : 10, subdiv: hero ? 2 : 1 }));
}

// One geometry per digit of HAND_DIGITS, each with a ring on either side of
// its joints so a knuckle folds between two rings instead of across one.
export function digits({ hero = false } = {}) {
  return HAND_DIGITS.map(({ base, lean, length: L, joints: [j1, j2], radius: r }) => {
    const ring = (t, k, x = 0) => ({ y: -L * t, w: r * 0.92 * k, d: r * k, x });
    const g = loft([
      { y: 0.008, w: r * 0.9, d: r * 0.98 }, ring(0.1, 1), ring(j1 - 0.08, 0.97), ring(j1, 1.03, -0.0006), ring(j1 + 0.08, 0.95),
      ring(j2 - 0.06, 0.89), ring(j2, 0.92, -0.0005), ring(j2 + 0.07, 0.85), ring(0.95, 0.68), ring(1, 0.36),
    ], { radial: hero ? 10 : 6, subdiv: hero ? 2 : 1, capTop: false });
    if (lean) { g.rotateX(lean[0]); g.rotateZ(lean[1]); }
    g.translate(...base);
    return gripShade(g);
  });
}

// Cleat around the ankle joint: heel at -Z, toe at +Z, the outsole at about
// y = -0.086 and the studs just below it. A moulded upper with a padded
// collar, a darker outsole plate and (`studs`) seven studs.
export function cleat({ low = false, hero = false } = {}) {
  const detail = low ? { radial: 6, subdiv: 1 } : hero ? { radial: 24, subdiv: 3 } : { radial: 14, subdiv: 2 };
  // Authored along +Y (heel to toe), then laid down: z offsets are heights.
  const h = v => -v;
  const upper = loft([
    { y: -0.079, w: 0.018, d: 0.022, z: h(-0.052), n: 2.3 },
    { y: -0.068, w: 0.03, d: 0.035, z: h(-0.044), n: 2.5 },
    { y: -0.03, w: 0.0365, d: 0.042, z: h(-0.039), n: 2.6 },
    { y: 0.02, w: 0.039, d: 0.039, z: h(-0.042), n: 2.6 },
    { y: 0.06, w: 0.0415, d: 0.031, z: h(-0.05), n: 2.7 },
    { y: 0.1, w: 0.045, d: 0.0245, z: h(-0.0565), n: 2.8 },
    { y: 0.135, w: 0.0465, d: 0.0205, z: h(-0.06), n: 2.8 },
    { y: 0.17, w: 0.0435, d: 0.0175, z: h(-0.0625), n: 2.6 },
    { y: 0.2, w: 0.0355, d: 0.0145, z: h(-0.065), n: 2.4 },
    { y: 0.217, w: 0.0245, d: 0.0105, z: h(-0.0675), n: 2.2 },
    { y: 0.226, w: 0.01, d: 0.005, z: h(-0.07) },
  ], detail);
  upper.rotateX(Math.PI / 2);
  // The outsole: a thin plate under the upper, waisted at the arch.
  const plate = (y, w) => ({ y, w, d: 0.0048, z: h(-0.0835), n: 3 });
  const sole = loft([
    { y: -0.082, w: 0.018, d: 0.004, z: h(-0.081), n: 3 }, plate(-0.066, 0.0325), plate(-0.02, 0.0375), plate(0.03, 0.0375), plate(0.07, 0.042),
    plate(0.11, 0.0475), plate(0.14, 0.0485), { y: 0.175, w: 0.0445, d: 0.0046, z: h(-0.082), n: 3 },
    { y: 0.207, w: 0.0335, d: 0.0042, z: h(-0.0785), n: 3 }, { y: 0.227, w: 0.012, d: 0.003, z: h(-0.0755) },
  ], low ? { radial: 4, subdiv: 1 } : hero ? { radial: 14, subdiv: 3 } : { radial: 10, subdiv: 2 });
  sole.rotateX(Math.PI / 2);
  shadeBy(sole, () => 0.13);
  // Baked shading: darker down by the sole. (The panels, the seams and the
  // tongue are painted: uniform.js, the region 'shoe'. What is not the upper
  // takes the paint's blank corner.)
  shadeBy(upper, (x, y) => 0.8 + 0.2 * smoothstep(-0.082, -0.05, y));
  const blank = g => { const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.25, 0.02); return g; };
  blank(sole);
  if (low) return mergeGeometries([upper, sole]);
  // The padded collar, close round the ankle, and the tab at the heel.
  const collar = loft([
    { y: -0.04, w: 0.0385, d: 0.05, z: -0.012 }, { y: -0.004, w: 0.0385, d: 0.0465, z: -0.008 }, { y: 0.02, w: 0.0385, d: 0.044, z: -0.004 }, { y: 0.031, w: 0.0365, d: 0.0415, z: -0.002 }, { y: 0.033, w: 0.0335, d: 0.0385, z: -0.001 },
  ], { radial: hero ? 20 : 12, subdiv: 1, capBottom: false, capTop: false });
  return mergeGeometries([upper, sole, blank(collar)]);
}

// The dark small parts of a cleat: the studs under the outsole and the laces
// across the instep.
export function cleatStuds() {
  const parts = [];
  for (const [z, y] of [[0.026, -0.006], [0.044, -0.014], [0.062, -0.021], [0.08, -0.027], [0.098, -0.032]]) {
    const lace = new THREE.BoxGeometry(0.036, 0.004, 0.0055, 2, 1, 1), p = lace.attributes.position;
    for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) - 7 * p.getX(i) ** 2);
    lace.computeVertexNormals();
    lace.rotateX(0.42); lace.translate(0, y, z);
    parts.push(lace);
  }
  for (const [x, z] of [[0.024, 0.165], [-0.024, 0.165], [0.03, 0.105], [-0.03, 0.105], [0, 0.2], [0.02, -0.045], [-0.02, -0.045]]) {
    const s = new THREE.CylinderGeometry(0.0075, 0.0045, 0.011, 5, 1);
    s.translate(x, -0.0925, z);
    parts.push(s);
  }
  return mergeGeometries(parts);
}

// ---------------------------------------------------------------------------
// The practice football: 11 in long, 6.7 in across, long axis along +Z with
// the laces on top (+Y).

export const BALL = { length: 0.305, radius: 0.093 };

export function ballRadiusAt(z) {
  const t = Math.min(1, Math.abs(2 * z / BALL.length));
  return BALL.radius * Math.max(0, 1 - t ** 2.05) ** 0.72;
}

export function football() {
  const points = [];
  for (let i = 0; i <= 32; i++) {
    const y = -BALL.length / 2 + BALL.length * i / 32;
    points.push(new THREE.Vector2(ballRadiusAt(y), y));
  }
  const g = new THREE.LatheGeometry(points, 32);
  // Lathe axis Y -> ball axis Z; the lathe's phi = PI seam ends up on top.
  g.rotateX(Math.PI / 2);
  return g;
}

// Laces on top of the ball: two lace strips along the seam that follow the
// curve of the ball, crossed by eight raised stitches, each bent around the
// girth and tilted to the surface.
export function footballLaces() {
  const parts = [], lift = 0.0022;
  const surface = z => ballRadiusAt(z) + lift;
  for (const x of [-0.0052, 0.0052]) {
    const points = [];
    for (let i = 0; i <= 12; i++) {
      const z = -0.068 + 0.136 * i / 12;
      points.push(new THREE.Vector3(x, surface(z) - 0.0004, z));
    }
    const strip = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 16, 0.0034, 5, false);
    parts.push(strip);
  }
  for (let i = 0; i < 8; i++) {
    const z = -0.056 + i * 0.016, slope = (surface(z + 0.002) - surface(z - 0.002)) / 0.004;
    const stitch = new THREE.BoxGeometry(0.034, 0.0058, 0.0062, 4, 1, 1);
    // Bend the stitch around the ball's girth and round its ends down.
    const p = stitch.attributes.position;
    for (let k = 0; k < p.count; k++) p.setY(k, p.getY(k) - 2.9 * p.getX(k) ** 2 - (Math.abs(p.getX(k)) > 0.016 && p.getY(k) > 0 ? 0.002 : 0));
    stitch.computeVertexNormals();
    stitch.rotateX(-Math.atan(slope));
    stitch.translate(0, surface(z) + 0.0018, z);
    parts.push(stitch);
  }
  return mergeGeometries(parts);
}
