// The colour of a clear sky, from the physics of it: sunlight scattered by
// air (blue most), by haze (forward, all colours alike), and dimmed by ozone
// (which is what keeps a low sun's sky blue overhead instead of green), once
// along the view ray and, all later bounces together, by the multiple
// scattering factor of Hillaire, "A Scalable and Production Ready Sky and
// Atmosphere Rendering Technique" (2020). Worked out in JS for a table of
// directions when the light changes, some milliseconds; the sky's shader
// (env/sky.js) reads the table.
// Lengths are kilometres; the sun outside the air has radiance 1 per unit.

const GROUND = 6360, TOP = 6460;
const AIR = [5.802e-3, 13.558e-3, 33.1e-3], AIR_HEIGHT = 8;
const HAZE = 3.996e-3, HAZE_LOSS = 4.44e-3, HAZE_HEIGHT = 1.2;
const OZONE = [0.65e-3, 1.881e-3, 0.085e-3];
const ALBEDO = 0.25;

const toTop = (r, mu) => -r * mu + Math.sqrt(Math.max(0, r * r * (mu * mu - 1) + TOP * TOP));
const toGround = (r, mu) => { const d = r * r * (mu * mu - 1) + GROUND * GROUND; return mu < 0 && d >= 0 ? -r * mu - Math.sqrt(d) : -1; };

// How much each colour loses per kilometre at a height, and what scatters it.
function medium(h, haze, out) {
  const air = Math.exp(-h / AIR_HEIGHT), dust = haze * Math.exp(-h / HAZE_HEIGHT), ozone = Math.max(0, 1 - Math.abs(h - 25) / 15);
  for (let c = 0; c < 3; c++) {
    out.air[c] = AIR[c] * air;
    out.loss[c] = AIR[c] * air + HAZE_LOSS * dust + OZONE[c] * ozone;
  }
  out.haze = HAZE * dust;
  return out;
}
const medium0 = () => ({ air: [0, 0, 0], loss: [0, 0, 0], haze: 0 });

// The sunlight left at a height, for a sun whose direction has the cosine mu
// to the vertical: a table, read bilinearly.
const HS = 40, MS = 80;
function sunTable(haze) {
  const table = new Float64Array(HS * MS * 3), m = medium0();
  for (let i = 0; i < HS; i++) for (let j = 0; j < MS; j++) {
    const r = GROUND + 100 * (i / (HS - 1)) ** 2 + 0.001, mu = -0.25 + 1.25 * (j / (MS - 1)) ** 1.6, depth = [0, 0, 0];
    const blocked = toGround(r, mu) > 0;
    if (!blocked) {
      const far = toTop(r, mu), n = 48;
      for (let k = 0; k < n; k++) {
        const t = far * ((k + 0.5) / n) ** 2, dt = far * (((k + 1) / n) ** 2 - (k / n) ** 2);
        medium(Math.sqrt(r * r + t * t + 2 * r * t * mu) - GROUND, haze, m);
        for (let c = 0; c < 3; c++) depth[c] += m.loss[c] * dt;
      }
    }
    for (let c = 0; c < 3; c++) table[(i * MS + j) * 3 + c] = blocked ? 0 : Math.exp(-depth[c]);
  }
  return (h, mu, out) => {
    const x = Math.sqrt(Math.min(1, Math.max(0, h / 100))) * (HS - 1), y = Math.min(1, Math.max(0, (mu + 0.25) / 1.25)) ** (1 / 1.6) * (MS - 1);
    const i = Math.min(HS - 2, Math.floor(x)), j = Math.min(MS - 2, Math.floor(y)), fx = x - i, fy = y - j;
    for (let c = 0; c < 3; c++) {
      const at = (a, b) => table[((i + a) * MS + j + b) * 3 + c];
      out[c] = (at(0, 0) * (1 - fy) + at(0, 1) * fy) * (1 - fx) + (at(1, 0) * (1 - fy) + at(1, 1) * fy) * fx;
    }
    return out;
  };
}

// Light that has bounced more than once, per unit of scattering, by height.
const DEEP = 16;
function deepTable(sun, haze, sunMu) {
  const table = new Float64Array(DEEP * 3), m = medium0(), lit = [0, 0, 0], dirs = 48;
  for (let i = 0; i < DEEP; i++) {
    const h0 = 60 * (i / (DEEP - 1)) ** 2 + 0.01, r = GROUND + h0, second = [0, 0, 0], again = [0, 0, 0];
    for (let d = 0; d < dirs; d++) {
      const mu = 1 - 2 * (d + 0.5) / dirs, ground = toGround(r, mu), far = ground > 0 ? ground : toTop(r, mu), n = 18;
      const left = [1, 1, 1];
      // The sun's direction averaged over azimuth: its height alone matters here.
      for (let k = 0; k < n; k++) {
        const t = far * ((k + 0.5) / n) ** 2, dt = far * (((k + 1) / n) ** 2 - (k / n) ** 2), rr = Math.sqrt(r * r + t * t + 2 * r * t * mu), h = rr - GROUND;
        medium(h, haze, m);
        sun(h, sunMu, lit);
        for (let c = 0; c < 3; c++) {
          const s = m.air[c] + m.haze, step = Math.exp(-m.loss[c] * dt), sum = m.loss[c] > 0 ? (1 - step) / m.loss[c] : dt;
          second[c] += left[c] * s * lit[c] * sum / (4 * Math.PI) / dirs;
          again[c] += left[c] * s * sum / dirs;
          left[c] *= step;
        }
      }
      if (ground > 0) {
        sun(0, sunMu, lit);
        for (let c = 0; c < 3; c++) second[c] += left[c] * ALBEDO / Math.PI * Math.max(0, sunMu) * lit[c] / dirs;
      }
    }
    for (let c = 0; c < 3; c++) table[i * 3 + c] = second[c] / (1 - Math.min(0.95, again[c]));
  }
  return (h, c) => {
    const x = Math.sqrt(Math.min(1, Math.max(0, h / 60))) * (DEEP - 1), i = Math.min(DEEP - 2, Math.floor(x));
    return table[i * 3 + c] * (1 - x + i) + table[(i + 1) * 3 + c] * (x - i);
  };
}

// The table: SKY.width directions round from the sun (0 to 180 degrees) by
// SKY.height elevations (0 to 90, close together near the horizon). `air`:
// light scattered by air and by all later bounces, as it is seen. `haze`:
// light scattered once by haze, before the haze's own forward glow
// (hazePhase), which is too sharp for a table.
export const SKY = { width: 32, height: 64 };
export const HAZE_FORWARD = 0.8;
export function skyTable(elevation, haze = 1) {
  const { width: W, height: H } = SKY, air = new Float32Array(W * H * 3), dust = new Float32Array(W * H * 3);
  const el = elevation * Math.PI / 180, sunY = Math.sin(el), sunX = Math.cos(el), sun = sunTable(haze), deep = deepTable(sun, haze, sunY);
  const m = medium0(), lit = [0, 0, 0], eye = 0.05, r0 = GROUND + eye;
  for (let j = 0; j < H; j++) {
    const e = (j / (H - 1)) ** 2 * Math.PI / 2, mu = Math.sin(e), far = toTop(r0, mu), n = 40;
    for (let i = 0; i < W; i++) {
      const cosSun = mu * sunY + Math.cos(e) * sunX * Math.cos(i / (W - 1) * Math.PI), rayleigh = 3 / (16 * Math.PI) * (1 + cosSun * cosSun);
      const left = [1, 1, 1], o = (j * W + i) * 3;
      for (let k = 0; k < n; k++) {
        const t = far * ((k + 0.5) / n) ** 2, dt = far * (((k + 1) / n) ** 2 - (k / n) ** 2), rr = Math.sqrt(r0 * r0 + t * t + 2 * r0 * t * mu), h = rr - GROUND;
        medium(h, haze, m);
        // The sun's height as it is over there, on the curve of the earth.
        const muHere = (r0 * sunY + t * cosSun) / rr;
        sun(h, muHere, lit);
        for (let c = 0; c < 3; c++) {
          const step = Math.exp(-m.loss[c] * dt), sum = m.loss[c] > 0 ? (1 - step) / m.loss[c] : dt;
          air[o + c] += left[c] * sum * (m.air[c] * rayleigh * lit[c] + (m.air[c] + m.haze) * deep(h, c));
          dust[o + c] += left[c] * sum * m.haze * lit[c];
          left[c] *= step;
        }
      }
    }
  }
  return { width: W, height: H, air, haze: dust, sun: sun(0, sunY, [0, 0, 0]) };
}

// How strongly haze throws light on along its way (Cornette and Shanks).
export function hazePhase(cosine, g = HAZE_FORWARD) {
  return 3 / (8 * Math.PI) * (1 - g * g) * (1 + cosine * cosine) / ((2 + g * g) * Math.max(1e-4, 1 + g * g - 2 * g * cosine) ** 1.5);
}
