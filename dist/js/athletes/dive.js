import * as THREE from '../../vendor/three.module.js';
import { SIDES, clamp, lerp, smoothstep, bump } from './math.js';
import { carryArm, cover, handOnGround } from './carry.js';
import { HAND, setHand } from './hands.js';
import { goDown } from './tackle.js';

// Laying out for the ball. A catch that ends the play (a touchdown, an
// interception, a drop or a breakup) of a ball arriving low to a man on the
// move is a dive: he leaves his feet, flies out flat with both arms
// stretched ahead to it, lands on his front (the ball pulled in under him if
// it is his), stays down a moment and pushes back up. A man who falls on a
// fumble does the same at any speed. The simulation decides every one of
// these plays; the dive is only how it looks, and his body slides no
// further than the simulation's own momentum after the whistle carries it.

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3();

export const DIVE = {
  top: 0.85,       // highest ball (yd) a man on the move lays out for
  speed: 2.5,      // slowest he does it at (yd/s); a loose ball at any speed
  loose: 0.7,      // highest loose ball he falls on
  flight: 0.36,    // seconds from leaving his feet to his chest on the turf
  lift: 0.22,      // how far off the ground he flies (yd)
  rest: 1.15,      // seconds on the turf before he starts up (plus his seed)
  rise: 0.85,      // seconds getting up
};

// Seconds the whole dive lasts for this man.
export const diveLength = anim => DIVE.rest + 0.4 * anim.seed + DIVE.rise;

// The dive (a record for Animator.dive) if the catch this frame is one, else
// null. Only the frame a catch first shows decides it: ctx.catchFrom is
// where the ball was as his hands met it.
export function diveFor(anim, p, ctx) {
  if (p.action !== 'catch' || !ctx.dead || ctx.lining) return null;
  const point = ctx.catchFrom;
  if (!point) return null;
  const loose = !!ctx.looseBall;
  if (loose ? point.y > DIVE.loose : point.y > DIVE.top || anim.speed < DIVE.speed) return null;
  // He goes the way he is travelling (his body slides on along it); a man
  // barely moving falls toward the ball.
  const dx = point.x - p.x, dz = point.z + p.z;
  const yaw = anim.speed > 1.5 ? Math.PI - anim.heading : Math.hypot(dx, dz) > 0.2 ? Math.atan2(dx, dz) : anim.yaw;
  return { at: ctx.clock ?? 0, point: point.clone(), yaw, loose };
}

// The dive action, `t` seconds into the animator's record.
export function dive(anim, pose, age, data, p, ctx) {
  const rec = anim.dive, d = anim.dims, k = d.k;
  const t = rec && Number.isFinite(ctx.clock) ? Math.max(0, ctx.clock - rec.at) : age;
  const holding = ctx.holderId === p.id, arm = holding ? carryArm(anim, p) : -1;
  const lay = smoothstep(0.02, DIVE.flight, t);
  const rise = smoothstep(0, 1, clamp((t - DIVE.rest - 0.4 * anim.seed) / DIVE.rise, 0, 1));
  const u = lay * (1 - rise), out = 1 - rise;
  const secure = holding ? smoothstep(DIVE.flight - 0.05, DIVE.flight + 0.25, t) : 0;
  // Load and go: hips sink and the chest goes out over the front foot, then
  // he is off the ground for the flight.
  const load = bump(-0.05, 0.16, t) * out;
  pose.pelvis.y -= 0.12 * k * load;
  pose.spine.x += 0.25 * load;
  goDown(anim, pose, 'prone', 0, u, { holding: arm, arms: true, pitch: 1.45, arch: 0.24, squat: rise > 0 ? 0.46 : 0.26 });
  pose.tiltLift += DIVE.lift * bump(0.04, DIVE.flight + 0.04, t) * out;
  // The turf takes the landing: chest and head give, then settle. A man
  // with the ball has it under his chest.
  const since = t - DIVE.flight;
  if (since > 0 && since < 0.35 && !rise) {
    const hit = Math.exp(-since / 0.07);
    pose.spine.x += 0.08 * hit; pose.head.x += 0.25 * hit; pose.neck.x += 0.15 * hit;
  }
  pose.tiltLift += 0.05 * secure * lay * out;
  // Arms: both hands to the ball as he leaves his feet; then, the ball his,
  // it comes in under his chest, or, the ball gone, the arms stay stretched
  // out ahead of him on the turf (past his helmet: the same chest-frame point
  // as straight ahead at shoulder height, his chest having turned over).
  const reach = 0.8 * (d.upperArm + d.forearm);
  const toBall = rec ? (1 - smoothstep(DIVE.flight, DIVE.flight + 0.2, t)) * out : 0;
  if (toBall > 0) {
    anim.worldToChest(pose, rec.point, _c);
    _d.set(0, d.shoulder[1], d.shoulder[2]);
    _c.sub(_d); if (_c.length() > 0.92 * (d.upperArm + d.forearm)) _c.setLength(0.92 * (d.upperArm + d.forearm)); _c.add(_d);
  }
  for (let i = 0; i < 2; i++) {
    _a.set(SIDES[i] * 0.11, d.shoulder[1], d.shoulder[2] + reach);
    _b.set(SIDES[i] * 0.12, d.shoulder[1] + reach, 0.17);
    _a.lerp(_b, lay);
    if (toBall > 0) { _b.copy(_c); _b.x += SIDES[i] * 0.075; _a.lerp(_b, toBall); }
    pose.hands[i].lerp(_a, out);
    pose.elbows[i].lerp(_b.set(SIDES[i] * 0.8, -0.2, -0.4), out);
    pose.wrists[i].lerp(_b.set(-0.2, 0, SIDES[i] * 0.6), out);
    setHand(pose, i, HAND.SPREAD, out);
  }
  if (secure > 0) {
    cover(pose, arm, secure * out);
    // Flat on his front the tuck is pressed in to his chest, not out in front.
    for (let i = 0; i < 2; i++) pose.hands[i].z -= 0.08 * secure * lay * out;
  }
  // Getting up he pushes off the turf with his free hands.
  const push = rise > 0 ? bump(0, 1, clamp((1 - u) / 0.75, 0, 1)) ** 0.6 * smoothstep(0.3, 0.6, u + 0.3) : 0;
  if (push > 0) {
    anim.prepareChest(pose);
    const pw = smoothstep(0, 0.3, push);
    for (let i = 0; i < 2; i++) if (i !== arm) handOnGround(anim, pose, i, SIDES[i] * lerp(0.4, 0.33, pw), lerp(1.52, 1.34, pw) * k, push);
  }
  // Eyes on the ball until it is his (or gone).
  if (rec && t < DIVE.flight + 0.2) anim.lookAt(pose, holding ? rec.point : ctx.ballScene, 0.6 * (1 - 0.5 * lay));
}
