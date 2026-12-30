// The call sheet: the handful of plays the coordinator would read out for
// this down. offense.js knows the down, the distance and the field; this
// adds what a coach weighs on top of it in the last two minutes (what the
// clock, the timeouts and the score are asking for: readPlan), what has
// already been called, and enough variety that the sheet is a choice. Pure
// functions: the same situation, history and seed print the same sheet.
//
// What each situation asks for follows published two-minute scripts and
// clock-management forms (README, "The playbook"). Units are yards past the
// line and seconds.
import { PLAYS, formationFor } from '../plays.js';
import { firstReads, playWeights, profilePlay, readSituation } from './offense.js';

// A read counts as a sideline read when it is caught `edge` yd or more from
// the middle of the field, on his way out by `away` yd or more, no deeper
// than `deep` yd (an out, a comeback, a flat route: he can step out), and as a middle read within `middle` yd.
// The first read counts most (`order`), then the second and the third.
const WHERE = { edge: 19.5, middle: 11, deep: 20, up: 4, away: 1.5, order: [0.6, 0.3, 0.2] };

// Where he is (x) when he is `z` yd past the line.
function xAt(route, start, z) {
  let from = [start.x, start.z];
  for (const to of route) {
    if (to[1] >= z && to[1] > from[1]) return from[0] + (to[0] - from[0]) * Math.max(0, (z - from[1]) / (to[1] - from[1]));
    from = to;
  }
  return from[0];
}

const traits = new WeakMap();
// Where the ball goes on this play: `sideline` and `middle` (0 to 1).
export function playTraits(play) {
  if (traits.has(play)) return traits.get(play);
  const out = { sideline: 0, middle: 0 };
  if (play.type !== 'run') {
    const { shapes } = profilePlay(play), starts = Object.fromEntries(formationFor(play).map(p => [p.id, p]));
    const reads = play.screen ? [play.screen.to] : firstReads(play);
    reads.filter(id => shapes[id]).slice(0, 3).forEach((id, i) => {
      const s = shapes[id], route = play.routes[id], settles = s.hi - s.lo < 6;
      const x = Math.abs(settles ? route[route.length - 1][0] : xAt(route, starts[id], s.lo + WHERE.up));
      const from = route.length > 1 ? route[route.length - 2][0] : starts[id].x, away = x - Math.abs(from) >= WHERE.away;
      if (settles && away && x >= WHERE.edge && s.lo <= WHERE.deep) out.sideline += WHERE.order[i];
      if (x <= WHERE.middle) out.middle += WHERE.order[i];
    });
    out.sideline = Math.min(1, out.sideline); out.middle = Math.min(1, out.middle);
  }
  traits.set(play, out);
  return out;
}

// The share of his receivers who can catch it in the end zone, `togoal` yd
// away, the first two reads counted twice; `room` yd of it to break in.
const END = { room: 8.5, first: 2 };
export function endZoneShare(play, togoal) {
  if (play.type === 'run') return 0;
  if (play.endzone) return 1;
  const { shapes } = profilePlay(play), first = firstReads(play).slice(0, 2);
  let there = 0, all = 0;
  for (const [id, s] of Object.entries(shapes)) {
    const k = first.includes(id) ? END.first : 1;
    all += k;
    if (s.hi >= togoal && s.lo <= togoal + END.room) there += k;
  }
  return all ? there / all : 0;
}

// What the last two minutes ask for. Each plan has a line for the sheet and
// what it wants: `cls` multiplies a class's share; `sideline`, `middle` and
// `end` favour plays that throw there (as a power of how much they do).
const PLANS = {
  hail: { cls: { shot: 2, quick: 0, mid: 0.2, run: 0, pa: 0, screen: 0 }, end: 1 },
  score: { cls: { run: 0, screen: 0, pa: 0 }, end: 6 },
  setup: { cls: { run: 0, screen: 0, pa: 0, shot: 0.3, quick: 2.5 }, sideline: 2 },
  goal: { cls: {}, end: 1 },
  endzone: { cls: { run: 0.6, screen: 0.4, pa: 1.2 }, end: 1.5 },
  boundary: { cls: { run: 0, screen: 0, pa: 0.5 }, end: 2 },
  fourth: { cls: { screen: 0.3 } },
  third: { cls: {} },
  protect: { cls: { run: 6, quick: 1.4, mid: 0.6, shot: 0.15, pa: 0, screen: 0.6 } },
  range: { cls: { shot: 0.4, screen: 0.8, pa: 0.4 }, sideline: 0.6 },
  chunk: { cls: { screen: 0.2, quick: 0.7 }, sideline: 0.5 },
  sideline: { cls: { run: 0.1, screen: 0.25, pa: 0.4 }, sideline: 1.6 },
  middle: { cls: { run: 0.8, screen: 0.8 }, middle: 0.8 },
  open: { cls: { run: 1.8, screen: 1.2, pa: 1.8, shot: 0.8 } },
};
// `last`: with this much time or less this is the last play, or the last
// before a kick from `setup` yd short of the range (needs `kick` s or a
// timeout for the kick). `red`: this close, throw it to the end zone. `near`:
// this short of field-goal range, get there first. `rich`: with a timeout
// and this much time the whole book is open.
const CLOCK = { last: 8, setup: 12, kick: 4, heave: 26, red: 22, goal: 5, near: 15, rich: 60, protect: 25, short: 2, run: 18 };
const mmss = t => `${Math.floor(t / 60)}:${String(Math.ceil(t) % 60).padStart(2, '0')}`;
const NTH = ['', 'First', 'Second', 'Third', 'Fourth'];
const yards = n => `${Math.max(1, Math.round(n))} ${Math.round(n) > 1 ? 'yards' : 'yard'}`;

export function readPlan(situation) {
  const s = situation.downs ? situation : readSituation(situation), h = situation.hurry;
  if (!h) return { id: null, label: 'For this down', cls: {} };
  // With a yard or two to go the run is back in the book, clock or no clock.
  // A run or a screen that ends in bounds costs too much of the last seconds,
  // unless a timeout can stop it at the goal line.
  const late = h.clock <= CLOCK.run && !(h.fg && h.need <= 0) && !(s.togoal <= CLOCK.goal && h.timeouts > 0 && h.clock > CLOCK.last);
  const short = situation.toGo <= CLOCK.short;
  const plan = (id, label) => ({ id, label, ...PLANS[id], cls: { ...PLANS[id].cls, ...(short && (id === 'third' || id === 'fourth') ? { run: 3.5 } : {}), ...(late ? { run: 0, screen: 0 } : {}) } });
  const { clock, need, timeouts = 0, fg = false } = h, { down, toGo, togoal } = s;
  const and = `${NTH[down]} and ${toGo >= togoal ? 'goal' : Math.max(1, Math.round(toGo))}`;
  if (clock <= CLOCK.last) {
    if (fg && need <= 0) return plan('protect', 'In range: get the kick off');
    if (fg && need <= CLOCK.setup && clock >= CLOCK.kick) return plan('setup', `${yards(need)} short: throw it out of bounds, then kick`);
    if (togoal > CLOCK.heave) return plan('hail', 'Last play: heave it to the end zone');
    return plan('score', 'Last play: it has to score');
  }
  if (down === 4) return plan(togoal <= toGo ? 'score' : 'fourth', `${and}: this one or nothing`);
  if (fg && need <= 0 && clock <= CLOCK.protect) return plan('protect', 'In range: no sacks, set up the kick');
  if (togoal <= CLOCK.goal) return plan('goal', timeouts || clock > 20 ? `${and} at the ${Math.max(1, Math.round(togoal))}` : 'End zone or incomplete: no timeouts');
  if (togoal <= CLOCK.red) return timeouts || clock > 40 ? plan('endzone', 'Take shots at the end zone') : plan('boundary', 'End zone or incomplete: no timeouts');
  if (down === 3) return plan('third', `${and}: move the chains`);
  if (fg && need > 0 && need <= CLOCK.near) return plan('range', `${yards(need)} from a field goal try`);
  if (s.tempo === 'chase') return plan('chunk', `${yards(need)} in ${mmss(clock)}: need chunks`);
  if (!timeouts) return plan('sideline', 'No timeouts: work the sideline');
  if (clock > CLOCK.rich) return plan('open', 'Time to use the whole book');
  return plan('middle', `${timeouts === 1 ? 'One timeout' : timeouts + ' timeouts'} left: the middle is open`);
}

// How much a play is held back for having been called lately (`called`,
// latest first; anything older than the list counts in full) or for having
// been on the last sheets without being called (`shown`).
const RECENT = { called: [0.05, 0.2, 0.35, 0.5, 0.65, 0.75, 0.85], shown: [0.3, 0.6], same: 0.6 };
// Plays that are the same idea from another look: one of each on a sheet.
const CONCEPTS = [
  ['stick', 'ystick', 'spacing'], ['slants', 'dslant', 'ghost'], ['corners', 'fadesmash', 'sprintsmash', 'divide', 'china'], ['snag', 'spot'],
  ['verts', 'tripverts', 'switch'], ['mesh', 'shallowmesh'], ['shallow', 'drivedig', 'levels'], ['ycross', 'deepover', 'stackcross'],
  ['sluggo', 'hitchgo', 'dino'], ['sail', 'flood', 'ohio'], ['quickouts', 'deepouts', 'comebacks'], ['boot', 'bootslide', 'bootcorner'],
  ['yankee', 'strike'], ['hoss', 'curlflat', 'hank'], ['stackrub', 'whip'], ['slip', 'tunnel', 'bubble'], ['mills', 'postcorner', 'drive'],
  ['power', 'ipower', 'counter', 'guncounter'], ['stretch', 'widezone', 'sweep', 'cracksweep'], ['zone', 'splitzone', 'duo', 'iso'],
];
const concept = Object.fromEntries(CONCEPTS.flatMap(ids => ids.map(id => [id, ids[0]])));
// No more than this many of a kind on one sheet, until there is nothing else.
const MOST = { cls: 3, formation: 2, concept: 1 };
// How far the draw may move a play up or down the list (in e-folds).
const SHUFFLE = 0.55;
// Fit counts for more than on a single call (SHARP, a power): a sheet of six
// has no room for long shots. A play drawn for the red zone gets RED.in
// times its share there and RED.out between the 20s.
// The Hail Mary tops the last-play sheet, and a draw is worth more when they
// expect a pass: 2nd and long, or a two-minute drill with time on it.
const HEAVE = 20, DRAW = 3;
const SHARP = 1.3, RED = { in: 2, out: 0.03 };

// A number in (0, 1) from the seed and the play.
function draw(seed, id) {
  let h = (seed ^ 0x9e3779b9) >>> 0;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0; h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
  return (((h ^ (h >>> 15)) >>> 0) + 0.5) / 4294967296;
}

const power = (v, k) => (k ? (0.12 + v) ** k : 1);

// The sheet for a situation: { plan, plays }, `count` plays, the first the
// one he would call. `called`: the ids run so far, latest first; `shown`:
// the last sheets, latest first.
export function callSheet(situation, { called = [], shown = [], seed = 0, count = 6 } = {}, book = PLAYS) {
  const plan = readPlan(situation), situ = readSituation(situation), w = playWeights(situation, book);
  const list = book.map((play, i) => {
    const { cls } = profilePlay(play), t = playTraits(play);
    let v = w[i] ** SHARP * (plan.id && play.tag === 'RED ZONE' ? (situ.togoal <= CLOCK.red ? RED.in : RED.out) : 1) * (plan.cls[cls] ?? 1) * power(t.sideline, plan.sideline) * power(t.middle, plan.middle);
    if (plan.end) v *= power(endZoneShare(play, situ.togoal), plan.end * (cls === 'run' ? 0 : 1));
    if (play.family === 'hail') v *= plan.id === 'hail' ? HEAVE : 0;
    if (play.blocking === 'draw' && (plan.id === 'open' || plan.id === 'middle' || situ.downs === 'second')) v *= DRAW;
    const at = called.indexOf(play.id);
    // A sneak is the call on a yard to go however often it has been run.
    if (at >= 0 && !play.keeper) v *= RECENT.called[at] ?? 1;
    else {
      const same = called.slice(0, 2).some(id => concept[id] && concept[id] === concept[play.id]);
      if (same) v *= RECENT.same;
      if (play.family !== 'hail') shown.slice(0, 2).forEach((ids, k) => { if (ids.includes(play.id)) v *= RECENT.shown[k]; });
    }
    return { play, cls, v, key: v > 0 ? Math.log(v) - SHUFFLE * Math.log(-Math.log(draw(seed, play.id))) : -Infinity };
  }).filter(e => e.v > 0).sort((a, b) => b.key - a.key);
  const out = [], n = {};
  const full = (kind, k) => k != null && (n[kind + k] || 0) >= MOST[kind];
  const take = e => {
    out.push(e);
    for (const [kind, k] of [['cls', e.cls], ['formation', e.play.formationId || 'doubles'], ['concept', concept[e.play.id]]]) if (k != null) n[kind + k] = (n[kind + k] || 0) + 1;
  };
  const oneKind = plan.id === 'hail' || plan.id === 'score';
  for (const strict of [true, false]) for (const e of list) {
    if (out.length >= count) break;
    if (out.includes(e) || (strict && ((!oneKind && full('cls', e.cls)) || full('formation', e.play.formationId || 'doubles') || full('concept', concept[e.play.id])))) continue;
    take(e);
  }
  return { plan, plays: out.map(e => e.play.id) };
}
