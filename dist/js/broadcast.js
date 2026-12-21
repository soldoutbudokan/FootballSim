import { GOAL } from './sim.js';

// The television side of the game, as plain functions of the simulation's
// numbers: the down-and-distance text, where the line to gain and the
// on-field down marker go, which plays earn a replay of their own and how
// that replay is cut. Nothing here touches the page or the renderer, so it
// is tested in Node.

export const DOWN_NAMES = ['', '1ST', '2ND', '3RD', '4TH'];

// "3RD & 4", "1ST & GOAL", or what the snap is for when it is not a down:
// `kick` is the simulation's kick ({ kind: 'xp' | 'fg' }), `stage` a
// comeback's stage ('try' for a two-point try).
export function downText({ down, toGo, spot, kick = null, stage = null }) {
  if (kick) return kick.kind === 'xp' ? 'EXTRA POINT' : 'FIELD GOAL';
  if (stage === 'try') return '2-POINT TRY';
  return DOWN_NAMES[down] + ' & ' + (spot + toGo >= GOAL ? 'GOAL' : toGo);
}

// Where the yellow line goes (simulation z), or null for none: none
// without downs to play, and none when it is goal to go, where the goal line
// is the line to gain, as on television.
export function lineToGain(spot, toGo) {
  if (toGo === null || toGo === undefined) return null;
  const line = spot + toGo;
  return line >= GOAL ? null : line;
}

// The down marker painted on the turf before the snap: a plate MARKER.width
// yards long and MARKER.depth deep. From behind the offense (the game camera
// and the all-22) it lies across the field just past the line to gain,
// reading downfield. From the press box (the broadcast camera, on the -x
// side) it lies along the far side of the formation from the line of
// scrimmage downfield, reading across the field. `yaw` turns it about the
// vertical (radians, scene space). Simulation coordinates.
export const MARKER = { width: 7, depth: 1.75, gap: 1.6, farSide: 12, ahead: 0.6 };
export function markerPlacement(mode, spot, toGo) {
  if (mode === 'broadcast') return { x: MARKER.farSide, z: spot + MARKER.ahead + MARKER.width / 2, yaw: -Math.PI / 2 };
  const line = Math.min(GOAL, spot + toGo);
  return { x: 0, z: line + MARKER.gap + MARKER.depth / 2, yaw: 0 };
}

// The plays that get a replay without being asked for: a touchdown, a
// takeaway, a safety and a gain of 20 yards or more. The reason, or null.
// A kick, a spike and a try are not plays to replay.
export const BIG_GAIN = 20;
export function bigPlay(result) {
  if (!result || result.conversion !== undefined || result.spike) return null;
  if (['fieldgoal', 'nogood'].includes(result.kind)) return null;
  if (result.kind === 'touchdown') return 'touchdown';
  if (result.kind === 'interception') return 'interception';
  if (result.kind === 'fumble') return 'fumble';
  if (result.kind === 'safety') return 'safety';
  if (result.yards >= BIG_GAIN) return 'big gain';
  return null;
}

// The replay after a big play: once the ball has been dead `delay` seconds
// (the result banner has had its moment), from `lead` seconds before the
// snap, or the last `longest` seconds before the whistle on a long play; at
// full speed, then at half speed for the last `slow` seconds before the
// whistle, and on `tail` seconds after it (the runner going down).
export const AUTO_REPLAY = { delay: 2.4, lead: 0.3, longest: 6.5, slow: 2.6, tail: 1.3, slowRate: 0.5 };

// Whether the replay should start now. `replayed`: this play has had its
// replay already (or one was opened by hand). `clockRunning`, `stage` and
// `over` are a comeback's; a replay is never offered while its clock runs,
// before a try, or once it is over.
export function autoReplayDue({ result, deadTime, enabled = true, replayed = false, clockRunning = false, stage = null, over = false, frames = 0 }) {
  if (!enabled || replayed || clockRunning || over || stage === 'pat' || stage === 'try') return false;
  if (frames < 2 || deadTime < AUTO_REPLAY.delay) return false;
  return bigPlay(result) !== null;
}

// The cut of a recording (frames 0.05 s apart; replay time is seconds from
// its first frame): where it starts, where it slows down and where it ends.
export const FRAME = 0.05;
export function replayCue(frames) {
  const last = Math.max(0, frames.length - 1);
  let snap = frames.findIndex(f => f.phase !== 'presnap');
  if (snap < 0) snap = 0;
  let whistle = frames.findIndex(f => f.phase === 'dead');
  if (whistle < 0) whistle = last;
  const duration = last * FRAME, at = whistle * FRAME, A = AUTO_REPLAY;
  const start = Math.max(0, snap * FRAME - A.lead, at - A.longest);
  return { start, slowFrom: Math.max(start, at - A.slow), end: Math.min(duration, at + A.tail) };
}

// Replay speed at `time`: a replay opened by hand runs at half speed
// throughout (cue null); a big play's runs at full speed up to its slow part.
export function replayRate(time, cue = null) {
  if (!cue) return AUTO_REPLAY.slowRate;
  return time < cue.slowFrom ? 1 : AUTO_REPLAY.slowRate;
}
