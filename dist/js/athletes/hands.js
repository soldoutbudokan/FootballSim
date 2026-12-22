import * as THREE from '../../vendor/three.module.js';
// Hand shapes. A shape is eight numbers that the rig turns into the angles
// of a hand's fifteen finger joints (rig.js):
//   [knuckle, index, middle, ring, pinky, spread, thumbCurl, thumbOppose]
// knuckle bends all four fingers at the knuckles (0 flat, 1 a right angle
// and a bit); each finger's own number curls its two outer joints (0
// straight, 1 closed); spread fans the fingers apart (0 together, 1 wide);
// thumbCurl bends the thumb's joints and thumbOppose swings it across the
// palm (negative: out to the side). All zeros is the flat hand the glove is
// modelled in. Shapes blend number by number.

export const HAND = {
  FLAT: [0, 0, 0, 0, 0, 0, 0, 0],
  // Hanging loose: a little curl, more toward the little finger.
  RELAXED: [0.2, 0.24, 0.3, 0.36, 0.42, 0.12, 0.25, 0.2],
  FIST: [0.95, 1, 1, 1, 1, 0, 0.75, 0.9],
  // A catching hand: wide and open, thumb out.
  SPREAD: [0.08, 0.12, 0.1, 0.12, 0.16, 1, 0.05, -0.25],
  // A passer's hand on the ball: fingers apart over the laces, thumb under.
  GRIP: [0.36, 0.34, 0.4, 0.44, 0.5, 0.8, 0.35, 0.55],
  // The two hands on a ball held at the chest: over the laces, and under the other half.
  LACES: [0.5, 0.48, 0.5, 0.5, 0.52, 0.55, 0.32, 0.55],
  PALMED: [0.12, 0.24, 0.25, 0.27, 0.32, 0.6, 0.24, 0.42],
  // The fingertips a lineman's stance rests on: knuckles bent, fingers straight.
  TRIPOD: [0.5, 0.05, 0.05, 0.05, 0.05, 0.55, 0.1, 0.05],
  // The claw over the point of a tucked ball.
  CARRY: [0.5, 0.45, 0.45, 0.5, 0.55, 0.45, 0.45, 0.6],
  // A tackler's grab at cloth or a leg.
  CLAMP: [0.7, 0.75, 0.75, 0.75, 0.75, 0.2, 0.6, 0.7],
  // A blocker's open hand: heel of the palm forward, fingers up and back.
  PUNCH: [0.04, 0.18, 0.18, 0.18, 0.2, 0.4, 0.1, -0.15],
  // A sprinter's blade hand: straight and together.
  BLADE: [0.06, 0.08, 0.08, 0.1, 0.12, 0, 0.1, 0.25],
  POINT: [0.9, 0, 1, 1, 1, 0, 0.7, 0.85],
};

// Moves hand i of a pose toward a shape by `weight` (0..1).
export function setHand(pose, i, shape, weight = 1) {
  if (weight <= 0) return;
  const f = pose.fingers[i];
  if (weight >= 1) { for (let k = 0; k < 8; k++) f[k] = shape[k]; return; }
  for (let k = 0; k < 8; k++) f[k] += (shape[k] - f[k]) * weight;
}

// Asks for a hand's attitude instead of leaving it to the forearm: `palm` is
// the direction the palm should face and `point` the direction the fingers
// should run, both in the chest frame (as the hand targets are). The rig
// turns the wrist as far as a wrist goes toward it. `weight` blends from the
// pose's current request.
export function aimHand(pose, i, palm, point, weight = 1) {
  if (weight <= 0) return;
  const a = pose.aim[i], t = a + weight > 0 ? weight / (a * (1 - weight) + weight) : 1;
  pose.palm[i].lerp(palm, t);
  pose.point[i].lerp(point, t);
  pose.aim[i] = a + (1 - a) * weight;
}

// How a passer holds the ball in front of his chest (chest frame): the ball
// nose up and to his left, the throwing hand on the back half over the laces,
// the other under the front half, each palm on the leather with the fingers
// round it. The wrists follow from where the palms are.
const RADIUS = 0.092, unit = v => v.multiplyScalar(1 / v.length());
export const PASSER = (() => {
  const centre = new THREE.Vector3(0, 0.2, 0.29), axis = unit(new THREE.Vector3(0.5, 0.42, 0.76));
  const up = new THREE.Vector3(0, 1, 0); up.addScaledVector(axis, -up.dot(axis)); unit(up);
  const left = new THREE.Vector3().crossVectors(up, axis);
  const hand = (along, side, turn, slant) => {
    // `turn`: how far up from the ball's side the palm sits.
    const out = left.clone().multiplyScalar(side * Math.cos(turn)).addScaledVector(up, Math.sin(turn));
    const point = unit(left.clone().multiplyScalar(-side * Math.sin(turn)).addScaledVector(up, Math.cos(turn)).addScaledVector(axis, slant));
    const palm = out.clone().negate();
    return { along, palm, point, wrist: centre.clone().addScaledVector(axis, along).addScaledVector(out, RADIUS + 0.02).addScaledVector(point, -0.072) };
  };
  const hands = [hand(0.05, 1, -0.45, 0.15), hand(-0.045, -1, 0.5, 0.3)];
  // The laces lie under the fingers of the throwing hand.
  const laces = hands[1].palm.clone().multiplyScalar(-0.75).addScaledVector(hands[1].point, 0.65);
  laces.addScaledVector(axis, -laces.dot(axis));
  return { centre, axis, laces: unit(laces), radius: RADIUS, hands };
})();
export function holdBall(pose, weight = 1) {
  for (let i = 0; i < 2; i++) {
    const h = PASSER.hands[i];
    pose.hands[i].lerp(h.wrist, weight);
    aimHand(pose, i, h.palm, h.point, weight);
    setHand(pose, i, i ? HAND.LACES : HAND.PALMED, weight);
  }
}
