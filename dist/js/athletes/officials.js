import { clamp, smoothstep, SIDES } from './math.js';
import { HAND, setHand } from './hands.js';
import { armAngles } from './pose.js';

// The officials: seven men in stripes who work a match in the stadium. They
// are rigs of the athletes' own squad (athletes.js), dressed as staff with a
// striped shirt from the jersey atlas, walked by the same animator. Where
// each one stands and what he signals is worked out here from the state
// alone, so a replay shows them too; the simulation does not know them and
// nobody bumps into them: they keep out of the players' way.
//
// Places are those of a crew of seven, in simulation coordinates (x across,
// z downfield): the referee and the umpire behind the offense, the two men
// on the line at the sidelines, two more on the sidelines 20 yd downfield,
// and the back judge deep in the middle.

const SIDELINE = 27.5, GOAL = 110, END_LINE = 120;
const SHIRT = 'stripes';   // the shirt's place in the atlas (uniform.js)
const TROUSERS = '#16181c', SHOES = '#131417', CAP = '#121316';
const man = (key, skin, face, build, { cap = CAP, hair = '#1c1613' } = {}) => ({
  id: 'official-' + key, key, team: 'officials', role: 'official', number: 0, cell: SHIRT,
  build: { height: 2.0 * build[0], torso: 0.93 * build[1], limb: 0.84 * build[1], belly: build[2] },
  look: { staff: true, skin, face, glove: skin, cleat: SHOES, cap, hair, dress: { shirt: null, trousers: TROUSERS } },
});
export const OFFICIALS = [
  man('R', '#d0a07c', 1, [1.0, 1.02, 1.16], { cap: '#e9e9e4', hair: '#6d6862' }),
  man('U', '#7a4f38', 3, [1.01, 1.08, 1.2]),
  man('H', '#c99472', 3, [0.98, 1.0, 1.12], { hair: '#3a2718' }),
  man('L', '#5f3d2c', 1, [1.02, 1.0, 1.06]),
  man('S', '#d8ab88', 1, [0.99, 0.96, 1.0], { hair: '#57361f' }),
  man('F', '#8d5f45', 3, [1.01, 0.98, 1.08]),
  man('B', '#caa184', 1, [1.0, 1.0, 1.14], { hair: '#4d4741' }),
];

// Where man `key` works from before the snap.
export function station(key, spot, ballX = 0) {
  switch (key) {
    case 'R': return [ballX + 6.5, spot - 14];
    case 'U': return [ballX - 6.5, spot - 13];
    case 'H': return [-SIDELINE, spot];
    case 'L': return [SIDELINE, spot];
    case 'S': return [-SIDELINE, Math.min(GOAL, spot + 20)];
    case 'F': return [SIDELINE, Math.min(GOAL, spot + 20)];
    default: return [ballX + 2, Math.min(END_LINE, spot + 26)];
  }
}

export class Crew {
  constructor(specs) {
    this.men = specs.map((spec, i) => ({ spec, id: spec.id, key: spec.key, x: 0, z: 0, vx: 0, vz: 0, speed: 0, facing: 0, action: 'run', wave: i * 1.7, raise: 0, wait: 0 }));
    this.placed = false;
    this.deepest = 0;
  }

  // Where `m` wants to be now, and whether he hurries.
  aim(m, state, out) {
    const spot = state.spot ?? 35, b = state.ball, [hx, hz] = station(m.key, spot, state.ballX);
    out.x = hx; out.z = hz; out.pace = 4.6;
    if (state.phase === 'presnap' || state.lining) return out;
    const dead = state.phase === 'dead', t = state.deadTime || 0, over = b.z > spot + 0.5;
    if (dead && t > 5) { out.pace = 2.4; return out; }           // back to their places
    if (dead) {
      // The two men nearest the ball come in to mark the spot, the others stop.
      const line = clamp(state.result?.kind === 'incomplete' ? spot : b.z, 2, 118);
      out.x = m.x; out.z = m.z; out.pace = 3;
      if ((m.key === 'H' && b.x <= 0) || (m.key === 'L' && b.x > 0)) {
        out.z = line;
        if (t > 0.5 && state.result?.kind !== 'incomplete' && state.result?.kind !== 'touchdown') out.x = clamp(b.x + (m.key === 'H' ? -3.2 : 3.2), -SIDELINE, SIDELINE);
      }
      if (m.key === 'R' && t > 0.8) { out.x = clamp(b.x + 4.5, -20, 20); out.z = Math.min(line, spot + 40) - 7; }
      return out;
    }
    switch (m.key) {
      // Behind the ball, off to its side; never through the pocket.
      case 'R': out.z = Math.max(hz, b.z - 10); out.x = over ? clamp(b.x * 0.7 + 6, -22, 22) : hx + 0.25 * b.x; out.pace = 5.5; break;
      case 'U': out.z = Math.max(hz, b.z - 11); out.x = over ? clamp(b.x * 0.6 - 6, -22, 22) : hx + 0.2 * b.x; out.pace = 5; break;
      // On the line until the ball is past it, then level with it.
      case 'H': case 'L': out.z = over && state.phase !== 'air' ? clamp(b.z - 1.5, spot, GOAL) : spot + (state.phase === 'air' ? 5 : 0); out.pace = 6.6; break;
      // Ahead of the ball, to the goal line.
      case 'S': case 'F': out.z = clamp(Math.max(hz, b.z + 7), hz, GOAL); out.pace = 6.4; break;
      // Deeper than the deepest man.
      default: out.z = Math.min(END_LINE, Math.max(hz, this.deepest + 4.5)); out.x = 2 + 0.35 * clamp(b.x, -14, 14); out.pace = 6.4;
    }
    return out;
  }

  // Moves everybody on by dt seconds of simulation time and returns them as
  // the animator reads a player. `cut`: a jump in time, everybody in place.
  update(state, dt, cut) {
    const spot = state.spot ?? 35, waiting = state.phase === 'presnap' && !state.lining;
    this.deepest = 0;
    for (const p of state.players) if (p.z > this.deepest) this.deepest = p.z;
    // A new spot (the next down, set up while the picture was elsewhere).
    if (!this.placed || cut || (waiting && this.spot !== spot)) {
      for (const m of this.men) { [m.x, m.z] = station(m.key, spot, state.ballX); m.vx = m.vz = m.speed = 0; m.raise = 0; }
      this.placed = true;
    }
    if (waiting || this.spot === undefined) this.spot = spot;
    const to = this.to ||= { x: 0, z: 0, pace: 0 };
    for (const m of this.men) {
      this.aim(m, state, to);
      let dx = to.x - m.x, dz = to.z - m.z;
      // Give the players room, and step out of the way of one who is coming:
      // to the side his path leaves open (off the field, if it is dead on).
      let hurry = 0;
      for (const p of state.players) {
        const ax = m.x - p.x, az = m.z - p.z, gap = Math.hypot(ax, az), vx = p.vx || 0, vz = p.vz || 0, pace = Math.hypot(vx, vz);
        if (gap < 3 && gap > 1e-3) { dx += ax / gap * (3 - gap) * 1.6; dz += az / gap * (3 - gap) * 1.6; }
        if (pace < 2 || gap > 14) continue;
        const ahead = (ax * vx + az * vz) / pace, aside = (ax * vz - az * vx) / pace, when = ahead / pace;
        if (when < 0 || when > 1.3 || Math.abs(aside) > 2) continue;
        const side = Math.abs(aside) > 0.35 ? Math.sign(aside) : Math.sign(vz * (m.x || 1)) || 1, step = (2 - Math.abs(aside)) * 4;
        dx += side * vz / pace * step; dz -= side * vx / pace * step;
        hurry = Math.max(hurry, 1 - when / 1.3);
      }
      const far = Math.hypot(dx, dz), want = far < 0.25 ? 0 : Math.min(to.pace + 2 * hurry, 1.6 * far + 0.3), k = 1 - Math.exp(-dt * (3.2 + 6 * hurry));
      m.vx += ((far > 1e-3 ? dx / far : 0) * want - m.vx) * k;
      m.vz += ((far > 1e-3 ? dz / far : 0) * want - m.vz) * k;
      m.speed = Math.hypot(m.vx, m.vz);
      if (m.speed < 0.12 && want === 0) m.vx = m.vz = m.speed = 0;
      m.x += m.vx * dt; m.z += m.vz * dt;
      // Eyes on the ball; at a run, hips half way to where he is going.
      const look = Math.atan2(state.ball.x - m.x, state.ball.z - m.z);
      let turn = Math.atan2(m.vx, m.vz) - look;
      turn = Math.atan2(Math.sin(turn), Math.cos(turn));
      m.facing = look + turn * 0.8 * smoothstep(2.6, 5, m.speed);
      m.signal = this.signal(m, state);
    }
    return this.men;
  }

  // What he signals after the whistle: { kind, w } with w the weight, or null.
  signal(m, state) {
    if (state.phase !== 'dead' || !state.result) return null;
    const t = state.deadTime || 0, b = state.ball, near = Math.hypot(m.x - b.x, m.z - b.z), kind = state.result.kind;
    const hold = (from, to) => smoothstep(from, from + 0.28, t) * (1 - smoothstep(to, to + 0.4, t));
    if (kind === 'touchdown' || kind === 'fieldgoal') return near < 34 ? { kind: 'score', w: hold(0.25 + 0.12 * (m.wave % 1), 3.4), t } : null;
    if (kind === 'incomplete') return near < 26 || m.key === 'R' ? { kind: 'incomplete', w: hold(0.15 + 0.2 * (m.wave % 1), 1.9), t } : null;
    if ((m.key === 'H' && b.x <= 0) || (m.key === 'L' && b.x > 0)) return { kind: 'stop', w: hold(0.1, 1.5), t };
    if (m.key === 'R' && state.result.firstDown) return { kind: 'first', w: hold(1.2, 3), t };
    return null;
  }
}

// How each man waits for the snap, in the chest frame (as figures.js poses the
// staff): the two on the line and the back judge with their arms at their
// sides, the referee and the field judge with their hands on their hips, the
// umpire and the side judge bent over with their hands on their thighs.
const WAITS = { R: 'hips', F: 'hips', U: 'thighs', S: 'thighs' };
export function waitPose(pose, m, d, w) {
  const kind = WAITS[m.key] || 'sides';
  if (w <= 0) return;
  const mix = (v, x, y, z) => v.lerp({ x, y, z }, w);
  if (kind === 'thighs') {
    pose.pelvis.y -= 0.07 * w; pose.pelvis.z -= 0.15 * w;
    pose.hips.x += 0.42 * w; pose.spine.x += 0.3 * w; pose.head.x -= 0.1 * w;
    for (let i = 0; i < 2; i++) {
      pose.feet[i].x += SIDES[i] * 0.05 * w;
      mix(pose.hands[i], SIDES[i] * 0.2, -0.31 * d.k, 0.53); mix(pose.elbows[i], SIDES[i], -0.35, -0.5);
      pose.wrists[i].multiplyScalar(1 - w); setHand(pose, i, HAND.CARRY, 0.5 * w); pose.aim[i] = 0;
    }
  } else if (kind === 'hips') {
    pose.spine.x -= 0.05 * w;
    for (let i = 0; i < 2; i++) {
      mix(pose.hands[i], SIDES[i] * 0.2 * d.torso, -0.33 * d.k, 0.03); mix(pose.elbows[i], SIDES[i], -0.1, -0.5);
      mix(pose.wrists[i], 0.5, 0, -0.5 * SIDES[i]); setHand(pose, i, HAND.CARRY, 0.6 * w); pose.aim[i] = 0;
    }
  } else for (let i = 0; i < 2; i++) armAngles(pose, i, d, 0.03, 0.2 + 0.08 * i, 0.1, 0.06, w);
}

// Puts a signal into a pose the animator made. `d`: the rig's dimensions.
export function signalPose(pose, signal, m, d) {
  if (!signal || signal.w <= 0) return;
  const w = signal.w, reach = d.upperArm + d.forearm, [sx, sy] = d.shoulder;
  const arm = (i, x, y, z, ex, ey, ez, palm) => {
    pose.hands[i].lerp({ x, y, z }, w); pose.elbows[i].lerp({ x: ex, y: ey, z: ez }, w);
    pose.wrists[i].multiplyScalar(1 - w); setHand(pose, i, HAND.FLAT, w);
    if (palm) { pose.palm[i].set(...palm[0]); pose.point[i].set(...palm[1]); pose.aim[i] = w; }
  };
  if (signal.kind === 'score') for (let i = 0; i < 2; i++) arm(i, SIDES[i] * (sx + 0.03), sy + reach * 0.985, 0.03, SIDES[i], 0.4, -0.3, [[-SIDES[i], 0, 0], [0, 1, 0]]);
  else if (signal.kind === 'stop') arm(m.key === 'H' ? 0 : 1, (m.key === 'H' ? 1 : -1) * (sx + 0.02), sy + reach * 0.985, 0.04, m.key === 'H' ? 1 : -1, 0.4, -0.3, [[0, 0, 1], [0, 1, 0]]);
  else if (signal.kind === 'first') {
    // The arm out level, down the field (+z), whichever way he faces.
    const left = Math.sin(m.facing), ahead = Math.cos(m.facing), i = left > 0 ? 0 : 1;
    arm(i, SIDES[i] * sx + left * reach * 0.95, sy + 0.02, ahead * reach * 0.95, 0.2 * SIDES[i], -1, -0.3, null);
  } else if (signal.kind === 'incomplete') {
    // Arms level in front, crossing and swinging out three times.
    const swing = 0.5 - 0.5 * Math.cos(signal.t * 8.6);
    for (let i = 0; i < 2; i++) arm(i, SIDES[i] * (-0.12 + 0.66 * swing), sy - 0.16 + (i ? 0.03 : -0.03), 0.52 - 0.2 * swing, SIDES[i], -0.35, -0.2, null);
  }
}
