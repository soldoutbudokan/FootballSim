import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation, STEP, GOAL } from '../dist/js/sim.js';
import { downText, lineToGain, markerPlacement, MARKER, bigPlay, BIG_GAIN, autoReplayDue, AUTO_REPLAY, replayCue, replayRate, FRAME } from '../dist/js/broadcast.js';

// The broadcast look (dist/js/broadcast.js): the down-and-distance text, the
// line to gain and the down marker on the turf, and the replay a big play
// gets on its own.

test('down and distance reads as on television', () => {
  assert.equal(downText({ down: 1, toGo: 10, spot: 35 }), '1ST & 10');
  assert.equal(downText({ down: 2, toGo: 4, spot: 76 }), '2ND & 4');
  assert.equal(downText({ down: 3, toGo: 1, spot: 60 }), '3RD & 1');
  assert.equal(downText({ down: 4, toGo: 12, spot: 50 }), '4TH & 12');
  assert.equal(downText({ down: 1, toGo: 7, spot: GOAL - 7 }), '1ST & GOAL', 'the line to gain is the goal line');
  assert.equal(downText({ down: 3, toGo: 2, spot: GOAL - 2 }), '3RD & GOAL');
  assert.equal(downText({ down: 1, toGo: 10, spot: 35, kick: { kind: 'fg' } }), 'FIELD GOAL');
  assert.equal(downText({ down: 1, toGo: 10, spot: 35, kick: { kind: 'xp' } }), 'EXTRA POINT');
  assert.equal(downText({ down: 1, toGo: 3, spot: 107, stage: 'try' }), '2-POINT TRY');
  assert.equal(downText({ down: 2, toGo: 6, spot: 70, stage: 'drive' }), '2ND & 6');
});

test('the yellow line sits at the line to gain, and not when it is goal to go or there are no downs', () => {
  assert.equal(lineToGain(35, 10), 45);
  assert.equal(lineToGain(97, 10), 107);
  assert.equal(lineToGain(100, 10), null, 'goal to go: the goal line is the line');
  assert.equal(lineToGain(103, 7), null);
  assert.equal(lineToGain(35, null), null, 'repeat-the-spot practice has no downs');
  assert.equal(lineToGain(35, undefined), null);
});

test('the down marker lies past the line to gain from behind the offense, and beside the line from the press box', () => {
  const behind = markerPlacement('game', 35, 10);
  assert.equal(behind.x, 0);
  assert.equal(behind.yaw, 0, 'reading downfield');
  assert.ok(behind.z - MARKER.depth / 2 > 45, 'clear of the yellow line');
  assert.ok(behind.z - MARKER.depth / 2 - 45 < 2.5, 'and close to it');
  assert.deepEqual(markerPlacement('all22', 35, 10), behind);
  const goal = markerPlacement('game', 104, 6);
  assert.ok(goal.z > GOAL && goal.z + MARKER.depth / 2 < GOAL + 10, 'goal to go: in the end zone, past the goal line');
  const side = markerPlacement('broadcast', 35, 10);
  assert.equal(side.yaw, -Math.PI / 2, 'reading across the field, away from the press box');
  assert.ok(side.x > 0 && side.x + MARKER.depth / 2 < 53.33 / 2, 'on the far side, inside the sideline');
  assert.ok(side.z - MARKER.width / 2 > 35 && side.z + MARKER.width / 2 < 45, 'between the line of scrimmage and the line to gain');
});

test('big plays: touchdowns, takeaways, safeties and long gains; nothing else', () => {
  assert.equal(bigPlay({ kind: 'touchdown', yards: 3 }), 'touchdown');
  assert.equal(bigPlay({ kind: 'interception', yards: 0 }), 'interception');
  assert.equal(bigPlay({ kind: 'fumble', yards: 4 }), 'fumble');
  assert.equal(bigPlay({ kind: 'safety', yards: -6 }), 'safety');
  assert.equal(bigPlay({ kind: 'tackle', yards: BIG_GAIN }), 'big gain');
  assert.equal(bigPlay({ kind: 'out', yards: 34 }), 'big gain');
  assert.equal(bigPlay({ kind: 'tackle', yards: BIG_GAIN - 1 }), null);
  assert.equal(bigPlay({ kind: 'incomplete', yards: 0 }), null);
  assert.equal(bigPlay({ kind: 'sack', yards: -9 }), null);
  assert.equal(bigPlay({ kind: 'fieldgoal', yards: 0, distance: 52 }), null, 'a kick is not replayed');
  assert.equal(bigPlay({ kind: 'nogood', yards: 0 }), null);
  assert.equal(bigPlay({ kind: 'touchdown', yards: 3, conversion: true }), null, 'nor a try');
  assert.equal(bigPlay({ kind: 'incomplete', yards: 0, spike: true }), null, 'nor a spike');
  assert.equal(bigPlay(null), null);
});

test('a big play\'s replay comes up once, after the result has had its moment, and never on a running clock', () => {
  const touchdown = { kind: 'touchdown', yards: 40 }, base = { result: touchdown, deadTime: AUTO_REPLAY.delay, frames: 120 };
  assert.equal(autoReplayDue(base), true);
  assert.equal(autoReplayDue({ ...base, deadTime: AUTO_REPLAY.delay - 0.1 }), false, 'the banner first');
  assert.equal(autoReplayDue({ ...base, replayed: true }), false, 'once a play');
  assert.equal(autoReplayDue({ ...base, enabled: false }), false, 'unless turned off');
  assert.equal(autoReplayDue({ ...base, clockRunning: true }), false, 'not with a comeback\'s clock running');
  assert.equal(autoReplayDue({ ...base, stage: 'pat' }), false, 'not before the try');
  assert.equal(autoReplayDue({ ...base, stage: 'try' }), false);
  assert.equal(autoReplayDue({ ...base, over: true }), false, 'not once the comeback is over');
  assert.equal(autoReplayDue({ ...base, frames: 1 }), false, 'not without a recording');
  assert.equal(autoReplayDue({ ...base, stage: 'drive' }), true, 'a comeback with the clock stopped');
  assert.equal(autoReplayDue({ ...base, result: { kind: 'tackle', yards: 6 } }), false, 'an ordinary play');
  assert.equal(autoReplayDue({ ...base, result: null }), false);
});

// A recording: `pre` frames before the snap, `live` in play, `dead` after the whistle.
const recording = (pre, live, dead) => [...Array(pre).fill('presnap'), ...Array(live).fill('live'), ...Array(dead).fill('dead')].map((phase, i) => ({ phase, time: i * FRAME }));

test('the replay is cut from just before the snap to just after the whistle, slowing for the end of the play', () => {
  const frames = recording(1, 100, 40), whistle = 101 * FRAME, cue = replayCue(frames);
  assert.ok(Math.abs(cue.start - Math.max(0, FRAME - AUTO_REPLAY.lead)) < 1e-9, 'from the snap');
  assert.ok(Math.abs(cue.slowFrom - (whistle - AUTO_REPLAY.slow)) < 1e-9);
  assert.ok(Math.abs(cue.end - (whistle + AUTO_REPLAY.tail)) < 1e-9, 'the runner going down, not the walk back');
  assert.equal(replayRate(cue.start, cue), 1);
  assert.equal(replayRate(cue.slowFrom, cue), AUTO_REPLAY.slowRate);
  assert.equal(replayRate(0, null), AUTO_REPLAY.slowRate, 'a replay opened by hand is at half speed throughout');
  // A long play: the last of it before the whistle.
  const long = replayCue(recording(1, 300, 40));
  assert.ok(Math.abs(long.start - (301 * FRAME - AUTO_REPLAY.longest)) < 1e-9);
  // A short one: all of it slow, and never past the recording.
  const short = replayCue(recording(1, 20, 10));
  assert.equal(short.slowFrom, short.start);
  assert.ok(short.end <= 30 * FRAME + 1e-9);
  // A recording that lost its first frames, or has no whistle yet.
  const cut = replayCue(recording(0, 60, 0));
  assert.ok(cut.start === 0 && cut.end <= 59 * FRAME + 1e-9 && cut.slowFrom <= cut.end);
});

test('on a real rep the cut lands on the play: the snap, the whistle and the frames after it', () => {
  const s = new Simulation(7, { offense: 'zone', coverage: 'cover3', difficulty: 'pro', mode: 'drive' });
  s.snap();
  for (let i = 0; i < 20 / STEP && s.phase !== 'dead'; i++) s.step(STEP, { z: 1, sprint: true });
  assert.equal(s.phase, 'dead');
  for (let i = 0; i < 3 / STEP; i++) s.step(STEP);
  const frames = s.recording, cue = replayCue(frames), at = t => frames[Math.round(t / FRAME)];
  assert.ok(cue.start >= 0 && cue.start <= cue.slowFrom && cue.slowFrom <= cue.end && cue.end <= (frames.length - 1) * FRAME + 1e-9);
  assert.notEqual(at(cue.slowFrom).phase, 'dead', 'it slows down before the whistle');
  assert.equal(at(cue.end).phase, 'dead', 'and ends after it');
  // Full speed, then half speed: shorter than the whole recording at half speed.
  const length = (cue.slowFrom - cue.start) + (cue.end - cue.slowFrom) / AUTO_REPLAY.slowRate;
  assert.ok(length < (frames.length - 1) * FRAME / AUTO_REPLAY.slowRate);
  assert.ok(length < 15, `${length.toFixed(1)} s`);
});
