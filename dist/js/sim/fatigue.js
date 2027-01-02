// Fatigue that lasts from one play to the next. A player's tank (`stamina`,
// 1 full) drains as he sprints and below 60 % costs him speed and
// acceleration (fatigueOf, sim/common.js). `condition` is what every man has
// in the tank at the snap, by the man (`man`, where several can play one
// position, else the id), and keeps the men who are off the field too: they
// rest on the sideline and come back as they are.
//
// Mixed into Simulation.prototype. No random draws.
import { clamp } from './common.js';
import { CLOCK } from './comeback.js';

// Yards and seconds; shares of a full tank. A sprint empties the tank in
// nine seconds (`sprint` a second) and a man locked up in a block loses
// `push` a second. Doing neither he gets `breath` a second back, but never
// past what he had at the snap: real recovery is between plays, where what
// is missing from the tank shrinks by half every `half` seconds. So a huddle
// (CLOCK.huddle) gives back a little over half and a no-huddle lineup about
// a quarter.
export const FATIGUE = { sprint: 1 / 9, push: 0.05, breath: 0.12, half: 20 };

const nameOf = p => p.man ?? p.id;

export const fatigue = {
  conditionOf(p) { return this.condition.get(nameOf(p)) ?? 1; },

  // During a play, every step.
  tire(p, speed, dt) {
    const most = Math.max(p.stamina, this.conditionOf(p));
    const rate = p.sprinting && speed > 1 ? -FATIGUE.sprint : p.engaged ? -FATIGUE.push : FATIGUE.breath;
    p.stamina = clamp(p.stamina + rate * dt, 0, most);
  },

  // What the men on the field have left now is what they start the next
  // play with.
  keepCondition() { for (const p of this.players) this.condition.set(nameOf(p), p.stamina); },

  // `s` seconds between plays, for the men on the field and those off it.
  rest(s) {
    if (s <= 0) return;
    const left = 0.5 ** (s / FATIGUE.half), back = x => 1 - (1 - x) * left;
    for (const [id, x] of this.condition) this.condition.set(id, back(x));
    for (const p of this.players) p.stamina = back(p.stamina);
  },

  // The rest of a huddle, for a down played without the clock running up to
  // it: after an incompletion, say, or in a drive without a clock.
  huddleRest(since = 0) { this.rest(CLOCK.huddle - since); },

  // Everybody gets his wind back: a timeout, the two-minute warning, a new
  // drive.
  refresh() {
    this.condition.clear();
    for (const p of this.players || []) p.stamina = 1;
  },
};
