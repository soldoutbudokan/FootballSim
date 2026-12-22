// The people of the crowd as signed distance fields: one fragment shader that
// ray-marches one spectator, posed by uniforms. Used only by bake-crowd.mjs.
//
// Metres. The origin is the seat; the viewer (the field) is toward +z.
export const VERTEX = /* glsl */`#version 300 es
in vec2 at;
void main() { gl_Position = vec4(at, 0.0, 1.0); }`;

export const FRAGMENT = /* glsl */`#version 300 es
precision highp float;
layout(location = 0) out vec4 outWeights;  // shirt, skin, hair or trousers
layout(location = 1) out vec4 outForm;     // shade, sideways normal, accent
uniform vec4 uCell;        // the cell's pixels: x, y, w, h
uniform vec4 uFrame;       // metres shown: x0, y0, x1, y1
uniform mat3 uChest;       // upper body to world
uniform vec3 uPelvis;
uniform mat3 uHead;
uniform vec3 uHeadAt;
uniform vec3 uArm[6];      // left shoulder, elbow, hand, then right
uniform vec3 uLeg[6];      // left hip, knee, ankle, then right
uniform vec4 uBuild;       // width, depth, belly, chest
uniform vec4 uCloth;       // kind (0 tee, 1 jersey, 2 hoodie, 3 jacket), sleeve (0 to 2 along the arm), looseness, seed
uniform vec4 uHair;        // kind (0 bald, 1 short, 2 long, 3 bun, 4 cap, 5 cap backwards, 6 beanie, 7 hood, 8 curls, 9 ponytail), beard, glasses, open mouth
uniform vec4 uProp;        // cup, phone, scarf, foam hand (1: there)
uniform sampler2D uPrint;  // the number on the chest
uniform float uPrintOn;

// Heads a little larger than life: at this size they carry the picture.
#define HEAD 1.12

float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
float cone(vec3 p, vec3 a, vec3 b, float r1, float r2) {
  vec3 ba = b - a, pa = p - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h) - mix(r1, r2, h);
}
float along(vec3 p, vec3 a, vec3 b) { vec3 ba = b - a; return dot(p - a, ba) / dot(ba, ba); }
float ball(vec3 p, vec3 r) { float k0 = length(p / r), k1 = length(p / (r * r)); return k0 * (k0 - 1.0) / max(k1, 1e-4); }
float box(vec3 p, vec3 b, float r) { vec3 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r; }
float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
}

// Materials: 1 shirt, 2 skin, 3 hair or cap, 4 trousers, 5 accent, 6 dark things.
vec2 pick(vec2 a, vec2 b) { return a.x < b.x ? a : b; }

float torso(vec3 q) {
  float w = uBuild.x, d = uBuild.y, loose = 0.012 + 0.03 * uCloth.z;
  vec3 s = vec3(q.x / w, q.y, q.z / d);
  float belly = cone(s, vec3(0, 0.0, 0.0), vec3(0, 0.2, 0.01 + 0.05 * uBuild.z), 0.15 + loose, 0.145 + loose + 0.03 * uBuild.z);
  float chest = ball(s - vec3(0, 0.30, 0.0), vec3(0.185 + loose, 0.19, 0.125 + loose + 0.02 * uBuild.w));
  float yoke = cone(vec3(abs(s.x), s.y, s.z), vec3(0.0, 0.425, -0.015), vec3(0.150, 0.388, -0.01), 0.072, 0.062 + loose);
  float t = smin(smin(belly, chest, 0.09), yoke, 0.09);
  return t * min(w, d) * 0.92;
}

vec2 map(vec3 p) {
  vec2 r = vec2(1e3, 0.0);
  int cloth = int(uCloth.x + 0.5), hair = int(uHair.x + 0.5);
  float loose = uCloth.z;
  vec3 q = transpose(uChest) * (p - uPelvis);
  float body = torso(q);
  // Folds: gathers across the belly and under the arms.
  float fold = noise(q * vec3(9.0, 16.0, 9.0) + uCloth.w * 7.0) - 0.5;
  float drape = noise(q * vec3(22.0, 7.0, 14.0) + uCloth.w * 3.0) - 0.5;
  float ruck = (0.010 + 0.014 * loose) * fold + (0.005 + 0.008 * loose) * drape;
  // Sleeves and arms.
  float sleeve = 1e3, arm = 1e3, hand = 1e3;
  for (int i = 0; i < 2; i++) {
    vec3 s = uArm[i * 3], e = uArm[i * 3 + 1], h = uArm[i * 3 + 2];
    float skinArm = min(cone(p, s, e, 0.052, 0.042), cone(p, e, h, 0.044, 0.028));
    arm = min(arm, skinArm);
    float t = uCloth.y;
    float puff = 0.016 + 0.024 * loose;
    vec3 end = t < 1.0 ? mix(s, e, t) : mix(e, h, t - 1.0);
    float up = cone(p, s, t < 1.0 ? end : e, 0.062 + puff, 0.050 + puff);
    if (t > 1.0) up = smin(up, cone(p, e, end, 0.050 + puff, 0.036 + puff * 0.8), 0.03);
    // A flat cuff, not a round end.
    vec3 dir = t < 1.0 ? normalize(e - s) : normalize(h - e);
    float cut = dot(p - end, dir);
    if (dot(p - (t < 1.0 ? s : e), dir) > 0.0) up = max(up, cut);
    sleeve = min(sleeve, up);
    vec3 fwd = normalize(h - e);
    vec3 palm = h + fwd * 0.045;
    hand = min(hand, smin(cone(p, h, palm, 0.030, 0.036), cone(p, palm, palm + fwd * 0.055, 0.028, 0.016), 0.02));
    hand = min(hand, cone(p, h + fwd * 0.02, palm + fwd * 0.02 + vec3(i == 0 ? 0.035 : -0.035, 0.02, 0.01), 0.014, 0.011));
  }
  float shirt = smin(body, sleeve, 0.045) + ruck;
  float hem = q.y + 0.045 + 0.02 * loose;
  shirt = max(shirt, -hem);
  r = pick(r, vec2(shirt * 0.8, 1.0));
  // An open collar: skin at the throat, or the tee under a jacket.
  r = pick(r, vec2(min(arm, hand), 2.0));
  // Trousers.
  float legs = ball(p - uPelvis - vec3(0, -0.02, 0.0), vec3(0.17 * uBuild.x, 0.12, 0.13 * uBuild.y));
  float shoe = 1e3;
  for (int i = 0; i < 2; i++) {
    vec3 h = uLeg[i * 3], k = uLeg[i * 3 + 1], a = uLeg[i * 3 + 2];
    legs = smin(legs, cone(p, h, k, 0.088, 0.066), 0.05);
    legs = smin(legs, cone(p, k, a, 0.066, 0.052), 0.03);
    shoe = min(shoe, cone(p, a + vec3(0, -0.02, 0), a + vec3(0, -0.04, 0.12), 0.05, 0.042));
  }
  legs += 0.008 * (noise(p * vec3(18.0, 12.0, 18.0)) - 0.5);
  r = pick(r, vec2(legs * 0.9, 4.0));
  r = pick(r, vec2(shoe, 6.0));
  // Head and neck.
  vec3 f = transpose(uHead) * (p - uHeadAt) / HEAD;
  float neck = cone(p, uPelvis + uChest * vec3(0, 0.44, -0.01), uHeadAt + uHead * vec3(0, -0.05, -0.015), 0.060, 0.056);
  float skull = ball(f - vec3(0, 0.02, -0.012), vec3(0.077, 0.102, 0.095));
  float jaw = ball(f - vec3(0, -0.052, 0.018), vec3(0.054, 0.062, 0.066));
  float face = smin(skull, jaw, 0.05);
  face = smin(face, ball(f - vec3(0, -0.012, 0.088), vec3(0.014, 0.026, 0.020)), 0.018);      // nose
  face = smin(face, ball(f - vec3(0, 0.030, 0.070), vec3(0.052, 0.010, 0.018)), 0.02);         // brow
  face = -smin(-face, ball(vec3(abs(f.x) - 0.030, f.y - 0.010, f.z - 0.094), vec3(0.018, 0.011, 0.016)), 0.018); // eye sockets
  face = smin(face, ball(vec3(abs(f.x) - 0.078, f.y - 0.0, f.z + 0.008), vec3(0.012, 0.028, 0.018)), 0.012); // ears
  if (uHair.w > 0.0) face = max(face, -ball(f - vec3(0, -0.062, 0.088), vec3(0.022, 0.012 + 0.012 * uHair.w, 0.03)));
  r = pick(r, vec2(smin(face, neck, 0.03), 2.0));
  float beard = uHair.y > 0.5 ? max(max(jaw - 0.010, f.y + 0.030), -(length(vec2(f.x, f.y + 0.052)) - 0.018)) : 1e3;
  r = pick(r, vec2(beard, 7.0));
  if (uHair.y > 0.5) r = pick(r, vec2(ball(f - vec3(0, -0.036, 0.082), vec3(0.030, 0.007, 0.012)), 7.0));
  // Hair and hats.
  float h = 1e3;
  float tuft = 0.006 * (noise(f * 60.0) - 0.5) + 0.006 * (noise(f * 24.0) - 0.5);
  float shell = ball(f - vec3(0, 0.030, -0.018), vec3(0.088, 0.108, 0.104)) + tuft;
  // The hairline: up at the brow, down behind the ears.
  float line = -(f.y - mix(0.062, -0.055, smoothstep(0.060, -0.030, f.z)));
  if (hair == 1 || hair == 9 || hair == 3) h = max(shell, line);
  if (hair == 9) h = min(h, cone(f, vec3(0, 0.05, -0.11), vec3(0.03, -0.10, -0.13), 0.028, 0.016) + tuft);
  if (hair == 3) h = min(h, ball(f - vec3(0, 0.125, -0.045), vec3(0.042, 0.038, 0.042)) + tuft);
  if (hair == 8) h = max(ball(f - vec3(0, 0.045, -0.02), vec3(0.118, 0.122, 0.118)) + 0.022 * (noise(f * 38.0) - 0.5), -(f.y - mix(0.056, -0.05, smoothstep(0.07, -0.02, f.z))));
  if (hair == 2) {
    h = max(shell, line);
    float fall = ball(vec3(abs(f.x) - 0.055, f.y + 0.075, f.z + 0.022), vec3(0.042, 0.150, 0.062));
    fall = min(fall, ball(f - vec3(0, -0.07, -0.062), vec3(0.090, 0.150, 0.050)));
    h = smin(h, fall + tuft + 0.004 * sin(f.x * 160.0), 0.03);
  }
  if (hair == 4 || hair == 5) {
    float dome = max(ball(f - vec3(0, 0.034, -0.014), vec3(0.090, 0.104, 0.106)), -(f.y - 0.050));
    float s = hair == 4 ? 1.0 : -1.0;
    vec3 b = vec3(f.x, f.y - 0.054 + 0.9 * f.x * f.x + 0.10 * max(s * f.z - 0.09, 0.0), f.z * s);
    float brim = max(ball(b - vec3(0, 0, 0.115), vec3(0.074, 0.007, 0.072)), -(b.z - 0.05));
    h = min(dome, brim);
    r = pick(r, vec2(max(ball(f - vec3(0, 0.022, -0.020), vec3(0.082, 0.098, 0.094)), max(f.z - 0.02, -(f.y + 0.045))), 3.0));
  }
  if (hair == 6) h = min(max(ball(f - vec3(0, 0.040, -0.012), vec3(0.094, 0.112, 0.108)) + 0.0016 * sin(f.x * 260.0), -(f.y - 0.036)), ball(f - vec3(0, 0.158, -0.02), vec3(0.027)) + tuft);
  r = pick(r, vec2(h, 3.0));
  if (hair == 7) {
    // The hood up: the shirt's cloth round the face.
    float hood = ball(f - vec3(0, 0.012, -0.022), vec3(0.108, 0.138, 0.122));
    hood = max(hood, -ball(f - vec3(0, -0.006, 0.105), vec3(0.070, 0.098, 0.090)));
    r = pick(r, vec2(smin(hood, shirt, 0.05), 1.0));
  } else if (cloth == 2) {
    float down = ball(q - vec3(0, 0.455, -0.085), vec3(0.115, 0.055, 0.060));
    down = min(down, cone(vec3(abs(q.x), q.y, q.z), vec3(0.0, 0.415, 0.082), vec3(0.085, 0.475, -0.01), 0.022, 0.026));
    r = pick(r, vec2(down + ruck, 1.0));
  }
  if (cloth == 3) {
    float collar = cone(vec3(abs(q.x), q.y, q.z), vec3(0.030, 0.40, 0.105), vec3(0.080, 0.49, 0.0), 0.018, 0.026);
    r = pick(r, vec2(collar, 1.0));
  }
  if (uHair.z > 0.5) {
    float lens = min(ball(vec3(abs(f.x) - 0.031, f.y - 0.010, f.z - 0.092), vec3(0.026, 0.019, 0.012)), box(vec3(abs(f.x) - 0.074, f.y - 0.014, f.z - 0.04), vec3(0.003, 0.004, 0.055), 0.002));
    r = pick(r, vec2(lens, 6.0));
  }
  // What they hold.
  vec3 rh = uArm[5], lh = uArm[2];
  vec3 rf = normalize(rh - uArm[4]), lf = normalize(lh - uArm[1]);
  if (uProp.x > 0.5) {
    vec3 c = p - rh - rf * 0.06 - vec3(0, 0.03, 0.025);
    r = pick(r, vec2(max(length(c.xz) - 0.036 - 0.10 * (c.y - 0.0) * 0.5, abs(c.y) - 0.065), 5.0));
  }
  if (uProp.y > 0.5) {
    vec3 c = p - mix(rh, lh, 0.5) - vec3(0.0, 0.075, -0.02);
    r = pick(r, vec2(box(c, vec3(0.075, 0.038, 0.006), 0.005), 6.0));
  }
  if (uProp.z > 0.5) {
    float s = length(vec2(length((q - vec3(0, 0.455, -0.005)) .xz * vec2(1.0, 1.15)) - 0.088, (q.y - 0.455 - 0.25 * q.z * -1.0 * 0.2) * 0.75)) - 0.032;
    s = min(s, box(q - vec3(0.05, 0.27, 0.165), vec3(0.036, 0.15, 0.012), 0.01));
    r = pick(r, vec2(s + 0.5 * ruck, 5.0));
  }
  if (uProp.w > 0.5) {
    vec3 c = p - rh - rf * 0.17; vec3 ax = rf;
    float palm = ball(vec3(c.x, dot(c, ax), c.z), vec3(0.082, 0.11, 0.045));
    float fing = cone(p, rh + rf * 0.24, rh + rf * 0.44, 0.030, 0.026);
    r = pick(r, vec2(smin(palm, fing, 0.03), 5.0));
  }
  return r;
}

vec3 normal(vec3 p) {
  vec2 e = vec2(0.0018, -0.0018);
  return normalize(e.xyy * map(p + e.xyy).x + e.yyx * map(p + e.yyx).x + e.yxy * map(p + e.yxy).x + e.xxx * map(p + e.xxx).x);
}
float occlusion(vec3 p, vec3 n) {
  float o = 0.0, k = 1.0;
  for (int i = 1; i <= 6; i++) { float h = 0.012 * float(i * i) * 0.55 + 0.008; o += (h - map(p + n * h).x) * k; k *= 0.72; }
  return clamp(1.0 - 2.6 * o, 0.0, 1.0);
}
// Light from the sky above: how much of a cone upward is open.
float skyward(vec3 p, vec3 n) {
  float open = 1.0; vec3 d = normalize(vec3(0.0, 1.0, 0.45)); float t = 0.03;
  for (int i = 0; i < 12; i++) { float h = map(p + n * 0.01 + d * t).x; open = min(open, 5.0 * h / t); t += clamp(h, 0.02, 0.08); if (t > 0.6) break; }
  return clamp(open, 0.0, 1.0);
}

void main() {
  vec4 weight = vec4(0.0), form = vec4(0.0);
  const int N = 3;
  for (int sy = 0; sy < N; sy++) for (int sx = 0; sx < N; sx++) {
    vec2 uv = (gl_FragCoord.xy - uCell.xy + (vec2(sx, sy) + 0.5) / float(N) - 0.5) / uCell.zw;
    vec2 at = mix(uFrame.xy, uFrame.zw, uv);
    // Seen from a little below, as the field and most cameras see them... and nearly without perspective.
    vec3 ro = vec3(at, 1.6), rd = normalize(vec3(at * 0.02, -1.0));
    float t = 0.0; vec2 h = vec2(1.0, 0.0); bool hit = false;
    for (int i = 0; i < 96; i++) { h = map(ro + rd * t); if (h.x < 0.0008) { hit = true; break; } t += h.x * 0.85; if (t > 2.6) break; }
    if (!hit) continue;
    vec3 p = ro + rd * t, n = normal(p);
    int m = int(h.y + 0.5);
    vec3 q = transpose(uChest) * (p - uPelvis), f = transpose(uHead) * (p - uHeadAt) / HEAD;
    float shade = occlusion(p, n) * (0.50 + 0.30 * skyward(p, n) + 0.28 * n.y) * (0.72 + 0.28 * n.z);
    int cloth = int(uCloth.x + 0.5), hair = int(uHair.x + 0.5);
    // What is printed or sewn on the cloth.
    if (m == 1) {
      float front = step(0.02, q.z);
      if (uPrintOn > 0.5 && front > 0.5) {
        vec2 c = (q.xy - vec2(0.0, 0.255)) / vec2(0.30, 0.215) + 0.5;
        if (all(greaterThan(c, vec2(0.0))) && all(lessThan(c, vec2(1.0))) && texture(uPrint, c).r > 0.5) m = 5;
      }
      if (cloth == 0 || cloth == 1) {
        // The neck of a tee: skin inside the collar.
        float neck = length((q.xy - vec2(0.0, 0.475)) / vec2(0.072, cloth == 1 ? 0.085 : 0.066));
        if (front > 0.5 && neck < 1.0) m = 2;
        if (cloth == 1 && front > 0.5 && neck > 1.0 && neck < 1.22) m = 5;
      }
      if (cloth == 3 && front > 0.5) {
        float open = 0.028 + 0.075 * smoothstep(0.05, 0.42, q.y);
        if (abs(q.x) < open) m = uCloth.w > 0.5 ? 5 : 6;
        else shade *= 1.0 - 0.45 * (1.0 - smoothstep(0.0, 0.012, abs(q.x) - open));
      }
      if (cloth == 2 && front > 0.5) {
        if (hair == 2 || hair == 6) for (float s = -1.0; s < 2.0; s += 2.0) if (abs(q.x - s * 0.024) < 0.0032 && q.y > 0.30 && q.y < 0.40) m = 5;
        float pocket = max(abs(q.x) - 0.115 + 0.35 * max(q.y - 0.06, 0.0), abs(q.y - 0.075) - 0.062);
        shade *= 1.0 - 0.3 * (1.0 - smoothstep(0.0, 0.010, abs(pocket)));
      }
      if (cloth == 1) {
        // Two stripes round each sleeve.
        for (int i = 0; i < 2; i++) {
          float s = along(p, uArm[i * 3], uArm[i * 3 + 1]);
          if (length(p - mix(uArm[i * 3], uArm[i * 3 + 1], clamp(s, 0.0, 1.0))) < 0.13 && ((s > 0.42 && s < 0.50) || (s > 0.56 && s < 0.64))) m = 5;
        }
      }
    }
    // The face: brows, eyes, lips.
    if (m == 2 && length(f) < 0.15 && f.z > 0.02) {
      float brow = (1.0 - smoothstep(0.004, 0.009, abs(f.y - 0.032 + 0.12 * abs(abs(f.x) - 0.03)))) * (1.0 - smoothstep(0.018, 0.026, abs(abs(f.x) - 0.032)));
      float eye = 1.0 - smoothstep(0.7, 1.2, length(vec2(abs(f.x) - 0.031, f.y - 0.010) / vec2(0.016, 0.009)));
      float lips = 1.0 - smoothstep(0.7, 1.2, length(vec2(f.x, f.y + 0.060) / vec2(0.026, 0.008)));
      shade *= 1.0 - 0.55 * brow - 0.75 * eye * (1.0 - brow) - 0.35 * lips;
      if (length(vec2(abs(f.x) - 0.031, f.y - 0.010) / vec2(0.02, 0.012)) < 0.9) shade = max(shade, 0.12);
    }
    // A cap's button, its brim's underside.
    if (m == 3 && hair == 4 && n.y < -0.3) shade *= 0.6;
    if (m == 6) shade *= 0.35;
    // A beard goes with the face, not with the hat: dark skin.
    if (m == 7) { shade *= 0.2; m = 2; }
    shade = clamp(shade, 0.0, 1.0);
    if (m == 6) m = 3 - 0;
    // Dark things ride with the hair above the neck and with the trousers below.
    if (m == 4) m = 3;
    weight += vec4(m == 1, m == 2, m == 3, m == 5);
    form += vec4(shade, n.x * 0.5 + 0.5, n.y * 0.5 + 0.5, 0.0);
  }
  float k = 1.0 / float(N * N);
  outWeights = vec4(weight.rgb * k, 1.0);
  outForm = vec4(form.x * k, form.y * k, weight.a * k, 1.0);
}`;
