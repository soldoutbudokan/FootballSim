import { Simulation, STEP, GOAL } from './sim.js';
import { PLAYS, formationFor, personnelOf, RECEIVERS, ROUTE_COLORS, COVERAGES, HOT_ROUTES, PASS_KEYS, passSlot, passKey, readParts, readText } from './plays.js';
import { playTraits } from './sim/callsheet.js';
import { FieldScene } from './scene.js';
import { PACKAGES, fullSquad } from './sim/defense.js';
import { AdaptiveGraphics, PROFILES, startingLevel } from './graphics.js';
import { FieldAudio } from './audio.js';
import { needText, kickDistance, fieldGoalOdds, makeScenario } from './sim/comeback.js';

// FootballSim front end: title menu, broadcast HUD, dialogs and the game loop.
// The simulation runs at a fixed 120 Hz step; rendering is throttled separately.

const $ = id => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const PREFS_KEY = 'footballsim.preferences.v1';
const CAMERAS = [
  { id: 'game', label: 'Game camera' },
  { id: 'broadcast', label: 'Broadcast' },
  { id: 'all22', label: 'All-22' },
];
const LIGHTING = [
  { id: 'day', label: 'Afternoon' },
  { id: 'sunset', label: 'Golden hour' },
  { id: 'night', label: 'Under the lights' },
];
const VENUES = [
  { id: 'stadium', label: 'Stadium' },
  { id: 'facility', label: 'Practice facility' },
];
const PASS_STYLES = ['timing', 'bullet', 'touch', 'lob'];
// Keep tap/hold selection, meter fill and its tick marks on the same scale.
const PASS_CHARGE = { touch: 0.12, bullet: 0.24, full: 0.30 };
const DOWN_NAMES = ['', '1st', '2nd', '3rd', '4th'];
// Gamepad buttons that pass after the snap, in the same slots as the keys
// A W S D Space (plays.js PASS_KEYS): pad A, X, Y, B, RB.
const PASS_BUTTONS = [0, 2, 3, 1, 5];
const ARROWS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
const BAD_RESULTS = ['interception', 'fumble', 'sack', 'safety', 'nogood'];
// Comeback: dialogs that leave the clock running when it is (a play is
// called while everybody lines up), and how long the last
// play stays on screen before the final score.
const LIVE_DIALOGS = ['playbook', 'audibles', 'hot-routes'];
const FINAL_DELAY = 2.6;

// ---------- Preferences ----------
const storage = {
  read() { try { return JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch { return {}; } },
  write(value) { try { localStorage.setItem(PREFS_KEY, JSON.stringify(value)); } catch { /* storage unavailable */ } },
};

function loadPrefs() {
  const prefs = { graphics: 'auto', lighting: 'day', venue: 'stadium', camera: 'game', passStyle: 'timing', fieldStrip: false, record: {}, ...storage.read() };
  // Older versions saved 'wide' and 'qb' camera ids; anything unknown falls back to the game camera.
  if (!CAMERAS.some(c => c.id === prefs.camera)) prefs.camera = 'game';
  if (!LIGHTING.some(l => l.id === prefs.lighting)) prefs.lighting = 'day';
  if (!VENUES.some(v => v.id === prefs.venue)) prefs.venue = 'stadium';
  if (!PASS_STYLES.includes(prefs.passStyle)) prefs.passStyle = 'timing';
  if (prefs.graphics !== 'auto' && !PROFILES.some(profile => profile.id === prefs.graphics)) prefs.graphics = 'auto';
  prefs.fieldStrip = prefs.fieldStrip === true;
  // Comebacks won, lost and sent to overtime, kept across sessions.
  const record = prefs.record && typeof prefs.record === 'object' ? prefs.record : {};
  prefs.record = Object.fromEntries(['win', 'loss', 'tie'].map(k => [k, Math.max(0, Math.floor(Number(record[k]) || 0))]));
  return prefs;
}

const prefs = loadPrefs();
const savePrefs = () => storage.write(prefs);
const sim = new Simulation();
const audio = new FieldAudio();
const isTouch = matchMedia('(pointer: coarse)').matches;
const debug = new URLSearchParams(location.search).has('debug');
document.body.classList.toggle('touch-active', isTouch);

// ---------- Session state ----------
let view, graphics;
let inMenu = true, paused = false, started = false, showArt = true;
let replay = null, charge = null, frameId = 0;
let activeDialog = null, dialogReturn = null;
let toastTimer = 0, playFilter = 'all', hotReceiver = 0, menuIndex = 0, padStickLatch = 0;
let audiblePage = 0, audibles = PLAYS;
const AUDIBLES_PER_PAGE = 8;
// Comeback: the practice format to go back to, the last simulation reset the
// HUD has seen, whether the final score has been shown, a huddle in progress
// (the playbook is open and its time is paid when it closes) and the plays
// on the call sheet.
let practiceMode = 'drive', seenSerial = -1, finalShown = false, huddling = false;
// The phase the HUD last drew, so the snap and the whistle show at once.
let hudPhase = null;
let sheetPlays = [], sheetKey = '';
const keys = new Set();
const touch = { x: 0, z: 0, sprint: false };
const padMove = { x: 0, z: 0, sprint: false };
let padButtons = [];
let last = performance.now(), lastRender = last, nextRender = 0, accumulator = 0;
let uiElapsed = 0, fpsElapsed = 0, fpsFrames = 0, fps = 0;

const markers = {};
const targetButtons = [];
const menuItems = [...document.querySelectorAll('.menu-item')];

// ---------- Small helpers ----------
function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

function fieldPosition(z) {
  const yard = Math.round(z - 10);
  return yard < 50 ? 'Own ' + yard : yard === 50 ? 'Midfield' : 'Opp ' + (100 - yard);
}

// `at`: the down to name (the simulation's, or a comeback's next one).
function downAndDistance(at = sim) {
  if (sim.kick) return sim.kick.kind === 'xp' ? 'Extra point' : 'Field goal';
  if (game()?.stage === 'try') return '2-point try';
  const goal = at.spot + at.toGo >= GOAL;
  return DOWN_NAMES[at.down] + ' & ' + (goal ? 'Goal' : at.toGo);
}

// Play data is in capitals ('GUN · TRIPS'); the sheet is not ('Gun, Trips').
// Abbreviations (TE) keep theirs.
function formationName(play) {
  return play.formation.split(' · ').map(w => (w.length < 3 ? w : w[0] + w.slice(1).toLowerCase())).join(', ');
}

// The comeback in progress, or null in the practice formats.
function game() { return sim.config.mode === 'comeback' ? sim.game : null; }

// A game clock rounds up: 0:01 until the last second is gone.
function clockText(seconds) {
  const s = Math.max(0, Math.ceil(seconds - 1e-6));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

// The HUD refreshes ten times a second; writing only changed values keeps style and paint work near zero.
function setText(id, value) {
  const el = $(id);
  if (el.textContent !== value) el.textContent = value;
}

function setHidden(id, hidden) {
  const el = $(id);
  if (el.hidden !== hidden) el.hidden = hidden;
}

function cameraLabel(id) { return CAMERAS.find(c => c.id === id)?.label || CAMERAS[0].label; }

function fillOptions(select, options) {
  select.replaceChildren(...options.map(({ id, label }) => new Option(label, id)));
}

// One figure of a stats grid: the value over its label.
function statCell([value, label]) {
  const cell = document.createElement('div');
  const strong = document.createElement('strong');
  const span = document.createElement('span');
  strong.textContent = String(value);
  span.textContent = label;
  cell.append(strong, span);
  return cell;
}

function button(className, html, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.innerHTML = html;
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

// ---------- Input ----------
function clearInput() {
  keys.clear();
  touch.x = touch.z = padMove.x = padMove.z = 0;
  touch.sprint = padMove.sprint = false;
  setCharge(null);
}

function movement() {
  // The arrow keys move the player; W A S D and Space are pass keys. An arrow
  // held when a charge begins keeps moving the quarterback, so a rollout
  // keeps its line through the throw; an arrow pressed during the charge
  // leads the pass instead (leadArrow).
  const arrow = code => (keys.has(code) && (!charge || charge.held.has(code)) ? 1 : 0);
  let x = arrow('ArrowRight') - arrow('ArrowLeft') + touch.x + padMove.x;
  let z = arrow('ArrowUp') - arrow('ArrowDown') + touch.z + padMove.z;
  const length = Math.hypot(x, z);
  if (length > 1) { x /= length; z /= length; }
  const sprint = keys.has('ShiftLeft') || keys.has('ShiftRight') || touch.sprint || padMove.sprint;
  return { x, z, sprint };
}

// ---------- Mode: title menu or game ----------
function setMode() {
  document.body.classList.toggle('in-menu', inMenu);
  document.body.classList.toggle('in-game', !inMenu);
  $('welcome').hidden = !inMenu;
  $('hud').hidden = inMenu;
}

// Practice from the title menu: out of a comeback left on in Settings.
function startPractice() {
  if (game()) leaveComeback();
  start();
}

function leaveComeback() {
  sim.configure({ mode: practiceMode });
  $('practice-mode').value = practiceMode;
}

// A new picture is uncovered once it has been drawn, not so long after the
// click: the first frame of a scene can take a while (its shaders are
// compiled and its textures uploaded when first used), and a fade or a wipe
// on a timer would be over before the picture it was for. `reveal` is the
// transition that is waiting: { frames, since, wipe, show }.
let reveal = null;

// A change of camera (into the game, back to the menu) comes up from black
// instead of popping: black at once, and the fade when the picture is there.
function cut() {
  // A plain cut ends a wipe that is still over the picture.
  if (held || reveal?.wipe) $('wipe').classList.remove('run', 'out');
  held = null;
  const el = $('cut');
  el.classList.remove('run');
  el.classList.add('hold');
  reveal = { frames: 0, since: performance.now(), wipe: false, show: () => { el.classList.remove('hold'); void el.offsetWidth; el.classList.add('run'); } };
}

// A replay is cut to, and left, behind a wipe: the club's panel comes across
// and stops over the picture, the picture changes under it, and it leaves
// when the new one has been drawn. The game's own state changes at once;
// `held` keeps the old picture on screen until the panel covers it. Call
// before the change. With reduced motion the cut is plain.
const WIPE_IN = 300;   // ms the panel takes to cover the picture (style.css: wipe-in)
let held = null;
function wipe() {
  if (held || reveal?.wipe) return;
  if (view.calm) { view.firstFrame = true; return; }
  const el = $('wipe');
  el.classList.remove('run', 'out');
  void el.offsetWidth;
  el.classList.add('run');
  // `until`: should the animation never report its end.
  held = { state: replay ? replayFrame(replay.frames, replay.time) : null, replay: !!replay, covered: false, until: performance.now() + WIPE_IN + 250 };
}
$('wipe').addEventListener('animationend', e => { if (held && e.animationName === 'wipe-in') held.covered = true; });

function start() {
  if (!view) return;
  cut();
  inMenu = false;
  started = true;
  setMode();
  view.firstFrame = true;
  graphics.reset();
  // A new session starts on a fresh field (env/marks.js).
  view.environment.marks.clear();
  last = performance.now();
  syncPlay();
}

function returnToMenu() {
  if (replay) closeReplay(true);
  closeAllDialogs();
  // A rep in progress restarts from the huddle when practice resumes; a
  // comeback is over.
  if (!['presnap', 'dead'].includes(sim.phase)) sim.reset();
  if (game()) leaveComeback();
  cut();
  inMenu = true;
  setMode();
  clearInput();
  view.firstFrame = true;
  waiting = makeScenario(Math.random);
  setMenuIndex(0);
  syncPlay();
}

// What the title screen's two big entries lead to: practice's down and spot,
// and the comeback that is waiting (the one it starts).
let waiting = makeScenario(Math.random);
function renderTitle() {
  const spot = fieldPosition(sim.spot).toLowerCase();
  const level = $('difficulty').selectedOptions[0].textContent;
  setText('start-note', sim.config.mode === 'reps' ? `Every rep from ${spot}. ${level} defense.` : `${downAndDistance()}, ${spot}. ${level} defense.`);
  const { win, loss, tie } = prefs.record, played = win + loss + tie;
  setText('comeback-note', `Down ${waiting.deficit}, ${clockText(waiting.clock)} left.` + (played ? ` You’ve won ${win} of ${played}.` : ''));
  setText('playbook-note', PLAYS.length + ' plays');
  setText('settings-note', VENUES.find(v => v.id === prefs.venue).label);
}

function setMenuIndex(index, focus = false) {
  menuIndex = (index + menuItems.length) % menuItems.length;
  menuItems.forEach((item, i) => item.classList.toggle('is-active', i === menuIndex));
  if (focus) menuItems[menuIndex].focus({ preventScroll: true });
}

function moveMenu(step) {
  setMenuIndex(menuIndex + step, true);
  audio.event('menu');
}

function activateMenu() { menuItems[menuIndex].click(); }

menuItems.forEach((item, i) => {
  item.addEventListener('pointerenter', () => setMenuIndex(i));
  item.addEventListener('focus', () => setMenuIndex(i));
});

// ---------- Dialogs ----------
// A comeback's clock is running between plays: calling a play does not stop it.
function clockLive() { return !!game()?.running && ['presnap', 'dead'].includes(sim.phase); }

function openDialog(id, returnTo = null) {
  if (activeDialog) return;
  clearInput();
  // A huddle's time is paid when it breaks, so its playbook stops the clock.
  const live = !huddling && clockLive() && LIVE_DIALOGS.includes(id);
  paused = !live;
  activeDialog = $(id);
  dialogReturn = returnTo;
  if (id === 'pause') renderPause();
  if (id === 'settings') segments.forEach(refresh => refresh());
  if (id === 'playbook') renderSpot();
  activeDialog.showModal();
  // A win goes on being heard behind the final score, as it goes on being seen.
  if (!live && !winOnShow()) audio.suspend();
}

// The final score of a comeback won is up.
function winOnShow() {
  return activeDialog?.id === 'comeback-final' && game()?.over?.result === 'win';
}

function closeDialog() {
  if (!activeDialog) return;
  const dialog = activeDialog, back = dialogReturn;
  activeDialog = null;
  dialogReturn = null;
  dialog.close();
  // The huddle breaks with the play already called.
  if (huddling) { toTheLine(); syncPlay(); }
  paused = false;
  clearInput();
  last = performance.now();
  accumulator = 0;
  graphics?.reset();
  audio.resume();
  if (back) openDialog(back);
}

function closeAllDialogs() {
  dialogReturn = null;
  closeDialog();
}

// Opens a dialog from another one (pause -> settings) and returns to it afterwards.
function swapDialog(id, returnTo) {
  if (activeDialog) {
    activeDialog.close();
    activeDialog = null;
    dialogReturn = null;
  }
  paused = false;
  openDialog(id, returnTo);
}

document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', closeDialog));
document.querySelectorAll('dialog').forEach(dialog => {
  dialog.addEventListener('cancel', e => { e.preventDefault(); closeDialog(); });
  dialog.addEventListener('click', e => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    const outside = e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    if (outside) closeDialog();
  });
});

// ---------- Play state ----------
function syncPlay() {
  seenSerial = sim.serial;
  // The line to gain: with downs to play, and not for a kick or a try.
  const chains = sim.config.mode !== 'reps' && !sim.kick && game()?.stage !== 'try';
  view?.setPlay(sim.effectivePlay, sim.spot, sim.config.flip, chains ? sim.toGo : null, sim.ballX);
  $('offense').value = sim.config.offense;
  $('random-play').setAttribute('aria-pressed', String(sim.config.offense === 'random' && !game()));
  $('play-name').textContent = sim.kick ? (sim.kick.kind === 'xp' ? 'Extra point' : 'Field goal') : sim.play.name;
  const flags = [sim.kick ? sim.kick.distance + ' yards' : formationName(sim.play)];
  if (!sim.kick) flags.push(personnelOf(sim.offense) + ' personnel');
  if (sim.config.offense === 'random' && !game()) flags.push('Coordinator');
  if (sim.audibled) flags.push('Audible');
  if (Object.keys(sim.hotRoutes).length) flags.push('Hot route');
  $('formation').textContent = flags.join(' · ');
  $('read-tip').replaceChildren(...readNodes(sim.play));
  labelReceivers();
  renderPlaybook();
  if (inMenu) renderTitle();
  clearInput();
  renderHUD();
}

function snap() {
  if (inMenu) { start(); return; }
  if (paused || replay) return;
  const g = game();
  if (g?.over) { showFinal(); return; }
  if (sim.phase === 'presnap') {
    if (sim.snap()) clearInput();
    else if (sim.lining) toast('Not set yet');
  } else if (sim.phase === 'dead') {
    if (g?.stage === 'pat') toast('Kick the extra point or go for two');
    else { toTheLine(); syncPlay(); }
  }
  renderHUD();
}

// From the dead ball to the next down. In a comeback: the huddle that was
// called, or no huddle while the clock runs. False if there is no next down.
function toTheLine() {
  if (sim.phase !== 'dead') return true;
  if (huddling) { huddling = false; return sim.huddle(); }
  return sim.next();
}

// ---------- Comeback ----------
function startComeback(scenario = null) {
  if (!view) return;
  if (replay) closeReplay(true);
  huddling = false;
  closeAllDialogs();
  if (!['presnap', 'dead'].includes(sim.phase)) sim.reset();
  if (!game()) practiceMode = sim.config.mode;
  sim.configure({ mode: 'comeback', scenario });
  finalShown = false;
  $('practice-mode').value = 'comeback';
  if (inMenu) start(); else syncPlay();
  view.firstFrame = true;
  view.environment.marks.clear();
  renderBrief();
  openDialog('comeback-brief');
}

function renderBrief() {
  const s = sim.game.scenario;
  setText('brief-deficit', String(s.deficit));
  setText('brief-us', String(s.us));
  setText('brief-them', String(s.them));
  setText('brief-clock', clockText(s.clock));
  setText('brief-timeouts', String(s.timeouts));
  setText('brief-ball', fieldPosition(s.spot));
  setText('brief-down', downAndDistance(s));
  setText('brief-need', needText(s.deficit));
  setText('brief-timeouts-word', s.timeouts === 1 ? 'timeout' : 'timeouts');
  setText('brief-far', String(GOAL - s.spot));
  $('brief-field').innerHTML = fieldDrawing(s.spot, s.toGo);
}

// The whole field on its side, the offense going right: the ball, the line to
// gain and what is left to the end zone.
function fieldDrawing(spot, toGo) {
  const x = z => (z * 3).toFixed(1), h = 150, goal = spot + toGo >= GOAL;
  let svg = `<svg viewBox="0 0 360 ${h}" preserveAspectRatio="xMidYMax slice" role="img" aria-label="Ball on ${fieldPosition(spot)}, ${GOAL - spot} yards from the end zone"><rect width="360" height="${h}" fill="#2c7434"/>`;
  for (let z = 10; z < 110; z += 20) svg += `<path d="M${x(z)} 0h30v${h}h-30z" fill="#36843e"/>`;
  svg += `<path d="M0 0h30v${h}H0z" fill="#12305c"/><path d="M330 0h30v${h}h-30z" fill="#c8202f"/>`;
  for (let z = 10; z <= 110; z += 10) svg += `<path d="M${x(z)} 0V${h}" stroke="#fff" stroke-width="1.5"/>`;
  for (let z = 20; z <= 100; z += 10) svg += `<text x="${x(z)}" y="${h - 9}">${z <= 60 ? z - 10 : 110 - z}</text>`;
  if (!goal) svg += `<path d="M${x(spot + toGo)} 0V${h}" stroke="#ffe83d" stroke-width="4"/>`;
  const mid = 66, from = Number(x(spot));
  svg += `<path d="M${from} 0V${h}" stroke="#8ec5ff" stroke-width="4"/>`;
  if (326 - from > 30) svg += `<path d="M${from + 12} ${mid}H318" stroke="#fff" stroke-width="3" stroke-dasharray="8 6"/>`;
  return svg + `<path d="M316 ${mid - 9}l13 9-13 9z" fill="#fff"/><ellipse cx="${from}" cy="${mid}" rx="10" ry="6.5" fill="#7a3d16" stroke="#fff" stroke-width="2"/></svg>`;
}

// The final score, once the last play has been seen (`now`: at once).
function showFinal(now = true) {
  const g = game();
  if (!g?.over || replay || activeDialog?.id === 'comeback-final') return;
  if (!now && (finalShown || (sim.phase === 'dead' && sim.deadTime < FINAL_DELAY))) return;
  huddling = false;
  closeAllDialogs();
  const o = g.over;
  if (!finalShown) { prefs.record[o.result]++; savePrefs(); }
  finalShown = true;
  const dialog = $('comeback-final');
  dialog.classList.toggle('win', o.result === 'win');
  dialog.classList.toggle('loss', o.result === 'loss');
  setText('final-title', { win: 'Comeback', tie: 'Overtime', loss: 'Final' }[o.result]);
  setText('final-us', String(o.us));
  setText('final-them', String(o.them));
  setText('final-reason', o.reason + (o.clock > 0 ? ' · ' + clockText(o.clock) + ' left' : ' · no time left'));
  const r = prefs.record, cells = [[o.plays, 'Plays'], [o.yards, 'Yards'], [`${r.win}-${r.loss}-${r.tie}`, 'Record']];
  $('final-stats').replaceChildren(...cells.map(statCell));
  setHidden('final-replay', sim.phase !== 'dead' || sim.recording.length < 2);
  openDialog('comeback-final');
}

function callTimeout() {
  const g = game();
  if (!g) return;
  if (sim.timeout()) { toast('Timeout · ' + g.timeouts + ' left · everyone is fresh'); syncPlay(); }
  else toast(g.stage !== 'drive' ? 'No timeout now' : !g.running ? 'The clock is stopped' : 'No timeouts left');
}

function callSpike() {
  const g = game();
  if (!g) return;
  if (sim.spikeBall()) syncPlay();
  else toast(g.stage === 'drive' && !g.running ? 'The clock is stopped' : 'No spike now');
}

// The field-goal unit, or the extra point after a touchdown.
function callKick() {
  const g = game();
  if (!g) return;
  const at = g.next || sim;
  if (g.stage === 'pat' ? sim.tryKick() : sim.fieldGoal()) syncPlay();
  else toast(g.stage === 'pat' ? 'An extra point is not enough: go for two' : g.stage !== 'drive' ? 'No kick now'
    : g.us + 3 < g.them ? 'A field goal is not enough' : fieldGoalOdds(kickDistance(at.spot)) <= 0 ? 'Out of field-goal range' : 'No kick now');
}

function callHuddle() {
  const g = game();
  if (!g) return;
  if (sim.phase !== 'dead' || g.stage !== 'drive' || !g.running) { toast(g.running ? 'Already at the line' : 'The clock is stopped: call the play'); return; }
  huddling = true;
  openDialog('playbook');
}

function goForTwo() {
  if (sim.tryTwo()) { syncPlay(); toast('Two-point try from the 2'); }
}

// A play off the call sheet. With the ball dead it also sends the offense
// to the line (without a huddle while the clock runs).
function quickCall(id) {
  if (!sim.setPlay(id)) return;
  toTheLine();
  syncPlay();
}

// What the row says beside a play: where the ball goes when that is what the
// clock is asking about, else the kind of play it is.
const STOP_THE_CLOCK = ['sideline', 'boundary', 'range', 'setup', 'chunk'];
function sheetNote(play, plan) {
  return STOP_THE_CLOCK.includes(plan.id) && playTraits(play).sideline >= .6 ? 'To the sideline' : play.tag;
}

// The coordinator's sheet for this down (the next one while the ball is
// dead): what the clock asks for, then his calls, the first the one that is
// on until another is made.
// The play that is on: in a comeback with the ball dead, the next one.
function calledPlay() {
  const g = game();
  if (g?.stage !== 'drive' || sim.phase !== 'dead') return sim.play;
  return PLAYS.find(p => p.id === (g.nextCall || sim.callSheet().plays[0]));
}

function renderCallSheet(g) {
  const sheet = sim.callSheet(), called = calledPlay().id;
  const key = [sim.phase, sheet.key, called].join('|');
  if (key === sheetKey) return;
  sheetKey = key;
  setText('sheet-label', sim.phase === 'dead' ? 'Next play' : 'The call');
  setText('sheet-call', PLAYS.find(p => p.id === called)?.name || '');
  setText('sheet-plan', sheet.plan.label);
  sheetPlays = sheet.plays.map(id => PLAYS.find(p => p.id === id));
  $('sheet-plays').replaceChildren(...sheetPlays.map((play, i) => {
    const b = button('sheet-play', `<kbd>${i + 1}</kbd><span></span><small></small>`, () => quickCall(play.id));
    b.querySelector('span').textContent = play.name;
    b.querySelector('small').textContent = sheetNote(play, sheet.plan);
    b.setAttribute('aria-label', 'Call ' + play.name);
    b.setAttribute('aria-pressed', String(play.id === called));
    return b;
  }));
}

// The keys a comeback adds between plays. True when the key was one.
function comebackKey(code) {
  const g = game();
  if (!g || replay || !['presnap', 'dead'].includes(sim.phase)) return false;
  switch (code) {
    case 'KeyT': callTimeout(); return true;
    case 'KeyK': callSpike(); return true;
    case 'KeyG': callKick(); return true;
    case 'KeyU': callHuddle(); return true;
  }
  if (g.stage === 'pat') {
    if (code === 'Digit2') { goForTwo(); return true; }
    return false;
  }
  const play = g.stage === 'drive' && !sim.kick && /^Digit[1-9]$/.test(code) ? sheetPlays[Number(code.slice(-1)) - 1] : null;
  if (play) quickCall(play.id);
  return !!play;
}

// ---------- Passing ----------
function setCharge(next) {
  charge = next;
  $('charge').hidden = !charge;
  targetButtons.forEach((b, i) => b.classList.toggle('active', !!charge && i === charge.index));
  RECEIVERS.forEach((id, i) => markers[id]?.classList.toggle('active', !!charge && i === charge.index));
  if (charge) $('charge').style.setProperty('--target-color', ROUTE_COLORS[charge.index]);
}

function beginCharge(index) {
  if (inMenu || paused || replay || sim.phase !== 'live' || sim.carrier !== 'QB' || sim.crossedLine || sim.play.type === 'run') return;
  if (sim.faking()) { toast('Let the play-action fake develop'); return; }
  // `held`: arrows already down at the start, which stay movement.
  setCharge({ id: RECEIVERS[index], index, started: performance.now(), held: new Set(ARROWS.filter(code => keys.has(code))) });
  $('charge-target').textContent = receiverLabel(index);
}

// What a receiver is called on screen: his pass key on a keyboard, his
// jersey number on a touch screen, where the buttons carry no key.
function receiverLabel(index) {
  return isTouch ? String(sim.byId[RECEIVERS[index]].number) : passKey(index, sim.config.flip).label;
}

// Receiver index for a pass key or gamepad slot (0-4) on this rep.
const slotReceiver = slot => passSlot(slot, sim.config.flip);

// Badges, target buttons and the pass meter show the label that works on
// this rep. The buttons sit in slot order (A W S D Space), so a flipped play
// keeps the left outside receiver's button on the left.
function labelReceivers() {
  RECEIVERS.forEach((id, i) => {
    const label = receiverLabel(i), wide = label.length > 2;
    const b = targetButtons[i];
    b.querySelector('strong').textContent = label;
    b.classList.toggle('wide', wide);
    b.style.order = String(passSlot(i, sim.config.flip));
    b.setAttribute('aria-label', 'Pass to ' + (isTouch ? 'number ' : 'receiver ') + label);
    if (isTouch) b.removeAttribute('aria-keyshortcuts');
    else b.setAttribute('aria-keyshortcuts', label);
    markers[id].textContent = label;
    markers[id].classList.toggle('wide', wide);
  });
}

// Why the simulation refused a throw, checked in the order a player would
// notice. The whistle already explains a dead ball; past the other checks
// only the play-action fake or the snap itself can be too recent.
function throwRefusal() {
  if (sim.phase === 'dead' || sim.phase === 'presnap') return null;
  if (sim.threw || sim.throwIntent || sim.phase === 'air') return 'The ball is already out';
  if (sim.crossedLine) return 'Past the line of scrimmage: run it';
  if (sim.carrier !== 'QB') return 'Only the quarterback can throw';
  if (sim.play.type === 'run') return 'Run play: hand it off';
  if (sim.play.type === 'pa' && sim.faking()) return 'Let the play-action fake develop';
  return 'Too soon after the snap';
}

function passStyleFor(seconds) {
  if (prefs.passStyle !== 'timing') return prefs.passStyle;
  return seconds < PASS_CHARGE.touch ? 'lob' : seconds < PASS_CHARGE.bullet ? 'touch' : 'bullet';
}

function releaseCharge(index) {
  if (!charge || charge.index !== index) return;
  const style = passStyleFor((performance.now() - charge.started) / 1000);
  // Only arrows pressed after the charge began lead the pass.
  const leadArrow = code => (keys.has(code) && !charge.held.has(code) ? 1 : 0);
  const lead = {
    x: leadArrow('ArrowRight') - leadArrow('ArrowLeft'),
    z: leadArrow('ArrowUp') - leadArrow('ArrowDown'),
  };
  if (!sim.requestThrow(charge.id, style, lead)) {
    const reason = throwRefusal();
    if (reason) toast(reason);
  }
  setCharge(null);
}

// ---------- Camera, pause, fullscreen ----------
function setCamera(id) {
  prefs.camera = id;
  if (view) view.cameraMode = id;
  $('camera').value = id;
  savePrefs();
}

function cycleCamera() {
  const index = CAMERAS.findIndex(c => c.id === prefs.camera);
  setCamera(CAMERAS[(index + 1) % CAMERAS.length].id);
  toast(cameraLabel(prefs.camera));
}

function openPlaybook() {
  if (replay) closeReplay(true);
  if (!inMenu && !['presnap', 'dead'].includes(sim.phase)) { toast('Call the next play after this rep'); return; }
  const g = game();
  if (g && (g.over || g.stage === 'pat' || sim.kick)) { toast('No play to call'); return; }
  // With the clock running the play is called on the way to the line.
  if (g?.running && sim.phase === 'dead') { toTheLine(); syncPlay(); }
  openDialog('playbook');
}

function togglePause() {
  if (inMenu) return;
  if (activeDialog) closeAllDialogs();
  else openDialog('pause');
}

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen();
    else toast('Fullscreen is not supported in this browser');
  } catch {
    toast('Fullscreen is unavailable here');
  }
}

document.addEventListener('fullscreenchange', () => {
  const active = !!document.fullscreenElement;
  $('fullscreen').setAttribute('aria-pressed', String(active));
  setText('menu-fullscreen', active ? 'Exit full screen' : 'Full screen');
  $('fullscreen').setAttribute('aria-label', (active ? 'Exit' : 'Enter') + ' fullscreen (F)');
  view?.resize();
});

// ---------- Hot routes and audibles ----------
function canAdjust() {
  if (inMenu || replay || sim.phase !== 'presnap') { toast('Make adjustments before the snap'); return false; }
  return true;
}

function openHotRoutes() {
  if (!canAdjust()) return;
  if (sim.play.type === 'run') { toast('Hot routes need a pass play. Press Z to audible'); return; }
  renderHotRoutes();
  openDialog('hot-routes');
}

function openAudibles() {
  if (!canAdjust()) return;
  // Everybody is lined up already: the plays from this formation come first,
  // the one that is on at the top, then the rest of the book.
  const same = p => p.formation === sim.play.formation;
  audibles = [sim.play, ...PLAYS.filter(p => p !== sim.play && same(p)), ...PLAYS.filter(p => !same(p))];
  audiblePage = 0;
  renderAudibles();
  openDialog('audibles');
}

function applyHotRoute(kind) {
  if (sim.setHotRoute(RECEIVERS[hotReceiver], kind)) {
    syncPlay();
    renderHotRoutes();
  }
}

function chooseAudible(id) {
  if (sim.audible(id)) {
    syncPlay();
    closeDialog();
    toast('Audible: ' + sim.play.name);
  }
}

// Pick the receiver with his pass key (or tap his badge), then the route with 1-8.
function renderHotRoutes() {
  const current = sim.hotRoutes[RECEIVERS[hotReceiver]];
  const route = HOT_ROUTES.find(r => r.id === current);
  $('hot-route-current').textContent = 'Receiver ' + receiverLabel(hotReceiver) + ' · ' + (route?.label || 'Original route');

  const receivers = RECEIVERS.map((id, i) => {
    const label = receiverLabel(i);
    const b = button('receiver-choice' + (label.length > 2 ? ' wide' : ''), label, () => { hotReceiver = i; renderHotRoutes(); });
    b.style.setProperty('--target-color', ROUTE_COLORS[i]);
    b.style.order = String(passSlot(i, sim.config.flip));
    b.setAttribute('aria-label', 'Receiver ' + label);
    b.setAttribute('aria-pressed', String(i === hotReceiver));
    return b;
  });
  $('hot-route-receivers').replaceChildren(...receivers);

  const routes = HOT_ROUTES.map((r, i) => {
    const b = button('option-card', `<span>${r.label}</span><kbd>${i + 1}</kbd>`, () => applyHotRoute(r.id));
    b.setAttribute('aria-label', r.label + ' route');
    b.setAttribute('aria-pressed', String(current === r.id));
    return b;
  });
  $('hot-route-grid').replaceChildren(...routes);
}

function renderAudibles() {
  const cards = audibles.slice(audiblePage * AUDIBLES_PER_PAGE, (audiblePage + 1) * AUDIBLES_PER_PAGE).map((play, i) => {
    const b = button('option-card', `<kbd>${i + 1}</kbd><div><span>${play.name}</span><small>${formationName(play)}</small></div>`, () => chooseAudible(play.id));
    b.setAttribute('aria-label', 'Audible ' + (i + 1) + ': ' + play.name);
    b.setAttribute('aria-pressed', String(play.id === sim.play.id));
    return b;
  });
  $('audible-grid').replaceChildren(...cards);
  $('audible-page').textContent = `Page ${audiblePage + 1} of ${Math.ceil(PLAYS.length / AUDIBLES_PER_PAGE)}`;
  $('audible-prev').disabled = audiblePage === 0;
  $('audible-next').disabled = (audiblePage + 1) * AUDIBLES_PER_PAGE >= PLAYS.length;
}

function changeAudiblePage(step) {
  audiblePage = clamp(audiblePage + step, 0, Math.ceil(PLAYS.length / AUDIBLES_PER_PAGE) - 1);
  renderAudibles();
}

// ---------- Pause ----------
// NFL passer rating: four parts per attempt, each held to 0-2.375, averaged
// and scaled so 100 is very good and 158.3 is perfect. Throw-aways count as
// attempts. Null before the first attempt.
function passerRating(s) {
  if (!s.attempts) return null;
  const part = v => clamp(v, 0, 2.375);
  const a = part((s.completions / s.attempts - 0.3) * 5);
  const b = part((s.passing / s.attempts - 3) * 0.25);
  const c = part(s.passTd / s.attempts * 20);
  const d = part(2.375 - s.ints / s.attempts * 25);
  return (a + b + c + d) / 6 * 100;
}

// Three rows: the passing line, the passing results, then the whole session.
function renderPause() {
  const s = sim.stats, rating = passerRating(s);
  setText('restart', game() ? 'Restart situation' : 'Reset rep');
  const items = [
    [`${s.completions}/${s.attempts}`, 'Comp / Att'], [s.passing, 'Pass yards'], [rating === null ? '–' : rating.toFixed(1), 'Passer rating'],
    [s.passTd, 'Pass TD'], [s.ints, 'Interceptions'], [s.sacks, 'Sacks'],
    [s.rushing, 'Rush yards'], [s.td, 'Touchdowns'], [s.reps, 'Reps'],
  ];
  $('session-stats').replaceChildren(...items.map(statCell));
  $('pause-system').textContent = [$('quality-label').textContent, fps ? fps + ' FPS' : '', $('input-device').textContent].filter(Boolean).join(' · ');
}

// ---------- Replay ----------
function setReplayPlaying(playing) {
  replay.playing = playing;
  $('replay-play').classList.toggle('is-paused', !playing);
  $('replay-play').setAttribute('aria-label', playing ? 'Pause replay' : 'Play replay');
}

// The recording holds a frame every 0.05 s; the replay shows the moment in
// between (positions, velocities, facing, stride and the ball eased from one
// frame to the next), so at half speed the players move every rendered frame
// instead of ten times a second. Everything discrete comes from the earlier
// frame.
function replayFrame(frames, time) {
  const at = Math.max(0, time / .05), i = Math.min(frames.length - 1, Math.floor(at)), a = frames[i], b = frames[Math.min(frames.length - 1, i + 1)], t = at - i;
  if (a === b || t <= 0 || a.phase === 'presnap') return a;
  const mix = (x, y) => x + (y - x) * t;
  const turn = (x, y) => x + Math.atan2(Math.sin(y - x), Math.cos(y - x)) * t;
  const players = a.players.map((p, k) => {
    const q = b.players[k];
    if (!q || q.id !== p.id) return p;
    return { ...p, x: mix(p.x, q.x), z: mix(p.z, q.z), vx: mix(p.vx, q.vx), vz: mix(p.vz, q.vz), speed: mix(p.speed, q.speed), facing: turn(p.facing, q.facing),
      lean: mix(p.lean, q.lean), phase: mix(p.phase, q.phase), actionTime: p.action === q.action && q.actionTime <= p.actionTime ? mix(p.actionTime, q.actionTime) : p.actionTime };
  });
  const same = a.phase === b.phase && a.carrier === b.carrier, ball = same ? { ...a.ball, x: mix(a.ball.x, b.ball.x), y: mix(a.ball.y, b.ball.y), z: mix(a.ball.z, b.ball.z) } : a.ball;
  return { ...a, time: mix(a.time, b.time), deadTime: mix(a.deadTime, b.deadTime), players, ball };
}

function openReplay() {
  if (sim.phase !== 'dead' || sim.recording.length < 2) return;
  if (game()?.running) { toast('The clock is running'); return; }
  clearInput();
  wipe();
  // One frame every 0.05 s, the last ones after the whistle (the simulation clock has stopped there).
  replay = { time: 0, playing: true, frames: sim.recording.slice(), duration: (sim.recording.length - 1) * .05 };
  setReplayPlaying(true);
  $('replay-controls').hidden = false;
  $('result').hidden = true;
  audio.suspend();
  renderHUD();
}

// `plain`: as part of another change of scene (to the menu, to a new game), without the wipe.
function closeReplay(plain = false) {
  if (plain) { cut(); view.firstFrame = true; } else wipe();
  replay = null;
  $('replay-controls').hidden = true;
  audio.resume();
  renderHUD();
}

// ---------- Playbook ----------
// Route diagram on the sheet: 2 px per yard downfield, the line of scrimmage
// at y = 100. The routes take a darker ink of each receiver's own hue: the
// colours on the grass and the badges are too pale for white paper.
const ROUTE_INKS = ['#1769c2', '#a86400', '#c2247f', '#6b3fc4', '#c8401c'];
function diagram(play) {
  const flip = sim.config.flip;
  const formation = formationFor(play), at = id => formation.find(p => p.id === id);
  // A route tree needs 44 yards of field; a run is all in the first 14, so it
  // is drawn larger (and the back's path stops there), and a Hail Mary goes
  // to the end zone. Behind the line everything is spread out to be read.
  const run = play.type === 'run', most = run ? 14 : Infinity;
  const deep = Math.max(...RECEIVERS.flatMap(id => (play.routes[id] || []).map(p => p[1])));
  const scale = run ? 5 : clamp(84 / deep, 1.6, 3), LINE = 90;
  const map = ([x, z]) => [100 + (flip ? -x : x) * 3.65, LINE - Math.min(z, most) * (z > 0 ? scale : 3)];
  const fmt = n => n.toFixed(1);
  const path = (points, color, extra = '') => `<polyline points="${points.map(p => p.map(fmt).join(',')).join(' ')}" stroke="${color}" fill="none" stroke-linejoin="round" stroke-linecap="round"${extra}/>`;
  // Faint lines every 5 yd (every 10 on a Hail Mary) give the depths.
  const every = scale < 1.8 && deep > 43 ? 10 : 5;
  let grid = '';
  for (let z = every; LINE - z * scale > 4; z += every) grid += `M8 ${fmt(LINE - z * scale)}H192`;
  let svg = `<svg viewBox="8 2 184 116" role="img" aria-label="Route diagram"><path d="${grid}" stroke="#111" stroke-opacity=".13" stroke-width=".7"/><path d="M8 90H192" stroke="#111" stroke-width="1.2"/>`;
  const linemen = linemenPaths(play, at), leads = play.screen?.lead || [];
  for (const points of linemen.map(l => l.map(map))) svg += path(points, '#111', ' class="line-path"') + routeEnd(points, '#111', true, 2.4);
  RECEIVERS.forEach((id, i) => {
    const spec = at(id);
    const route = play.routes[id], stop = route.findIndex(p => p[1] >= most);
    const points = [[spec.x, spec.z], ...(stop < 0 ? route : route.slice(0, stop + 1))].map(map);
    const color = ROUTE_INKS[i];
    const blocker = (run && id !== 'R') || leads.includes(id);
    svg += path(points, color);
    // (On a sneak the ball stays with the quarterback.) A man who blocks
    // before he goes out has a bar in front of him.
    svg += routeEnd(points, color, blocker || (!!play.keeper && id === 'R'));
    if (play.delay?.[id] && !run) svg += routeEnd([points[0], [points[0][0], points[0][1] - 8]], color, true);
    svg += `<circle cx="${fmt(points[0][0])}" cy="${fmt(points[0][1])}" r="3.4" fill="${color}"/>`;
  });
  // The quarterback's own path when he does not simply drop back.
  const qb = at('QB'), rolls = play.roll || (/boot/i.test(play.id + ' ' + play.name) ? bootSide(play) : 0);
  const own = play.keeper ? [[qb.x, qb.z], [play.lane, .6], [play.lane, 4]] : rolls ? [[qb.x, qb.z], [rolls * 4, -6.4], [rolls * 11, -5.4]] : null;
  if (own) { const points = own.map(map); svg += path(points, '#111', play.keeper ? '' : ' stroke-dasharray="3 2.6"') + routeEnd(points, '#111', false); }
  // Offensive line (centre drawn as a square) and the quarterback.
  for (const spec of formation.filter(p => p.role === 'ol')) {
    const [x, y] = map([spec.x, spec.z]);
    svg += spec.id === 'C'
      ? `<rect x="${fmt(x - 2.6)}" y="${fmt(y - 2.6)}" width="5.2" height="5.2" fill="#fff" stroke="#111" stroke-width="1.2"/>`
      : `<circle cx="${fmt(x)}" cy="${fmt(y)}" r="2.6" fill="#fff" stroke="#111" stroke-width="1.2"/>`;
  }
  const [qx, qy] = map([qb.x, qb.z]);
  return svg + `<circle cx="${fmt(qx)}" cy="${fmt(qy)}" r="3.2" fill="#111"/></svg>`;
}

// The linemen who do more than block the man in front: a pulling guard's
// path to the hole, and the men who get out in front of a screen.
function linemenPaths(play, at) {
  const out = [], pull = play.pullingGuard && at(play.pullingGuard), s = play.screen;
  const way = Math.sign(play.lane || 1);
  if (pull) {
    const short = Math.abs(play.lane) < 3;
    out.push([[pull.x, pull.z], [pull.x + way * .8, -2.4], [play.lane - way * (short ? .4 : 1.6), -2.4], [play.lane + way * .3, short ? .5 : 2]]);
  }
  // A run: every other lineman's first step. Zone, all of them to the play
  // side; a gap play, down away from it on the play side of the puller.
  if (play.type === 'run') {
    const gap = play.blocking === 'power' || play.blocking === 'counter';
    for (const id of ['LT', 'LG', 'C', 'RG', 'RT']) {
      const o = at(id);
      if (o === pull) continue;
      // A draw: he sets for the pass. A double team: two men on one, and up.
      if (play.blocking === 'draw') { out.push([[o.x, o.z], [o.x * 1.12, -1.7]]); continue; }
      const pair = play.doubles?.find(d => d.includes(id));
      if (pair) { const mid = (at(pair[0]).x + at(pair[1]).x) / 2; out.push([[o.x, o.z], [mid + (o.x - mid) * .25, 1.5], [mid + (o.x - mid) * .25, 3.4]]); continue; }
      const down = gap && pull && way * (o.x - pull.x) > 0, lean = play.keeper || play.blocking === 'draw' ? 0 : play.blocking === 'stretch' ? 1.5 : .8;
      out.push([[o.x, o.z], [o.x + (down ? -1 : 1) * way * lean, 1.7]]);
    }
  }
  if (s) {
    const side = Math.sign(s.x);
    [...s.men].map(at).sort((a, b) => side * (b.x - a.x)).forEach((o, i) => {
      const x = s.x + side * (3 - i * 3.4);
      // (One clean path each: under the line, then up at his own spot.)
      out.push([[o.x, o.z], [o.x + side * 1.2, -1.3 - i * 1.1], [x - side * .8, -1.3 - i * 1.1], [x, 2.2 + i * .6]]);
    });
  }
  return out;
}

// The side a boot rolls to: away from where the back is going.
function bootSide(play) {
  const [a, b] = play.routes.R;
  return -Math.sign((b || a)[0] - a[0]) || 1;
}

// Pass routes end in an arrowhead; run-play blockers end in a block bar.
function routeEnd(points, color, blocker, half = 3.5) {
  const [x1, y1] = points.at(-2), [x2, y2] = points.at(-1);
  const length = Math.hypot(x2 - x1, y2 - y1) || 1;
  const ux = (x2 - x1) / length, uy = (y2 - y1) / length, px = -uy, py = ux;
  const f = n => n.toFixed(1);
  if (blocker) return `<path d="M${f(x2 + px * half)} ${f(y2 + py * half)}L${f(x2 - px * half)} ${f(y2 - py * half)}" stroke="${color}" stroke-width="1.8" stroke-linecap="round"/>`;
  const bx = x2 - ux * 5, by = y2 - uy * 5;
  return `<path d="M${f(x2 + ux)} ${f(y2 + uy)}L${f(bx + px * 2.8)} ${f(by + py * 2.8)}L${f(bx - px * 2.8)} ${f(by - py * 2.8)}Z" fill="${color}"/>`;
}

// The coaching cue with each receiver as a small badge in his route colour,
// showing his pass key for this rep's flip. The badge text is the key, so on a
// keyboard the element's textContent equals readText(play, flip). Touch
// screens show jersey numbers, like the buttons.
function readNodes(play) {
  return readParts(play).map(part => {
    if (part.text !== undefined) return document.createTextNode(part.text);
    const badge = document.createElement('span');
    badge.className = 'read-badge';
    badge.textContent = receiverLabel(part.receiver);
    badge.style.setProperty('--target-color', ROUTE_COLORS[part.receiver]);
    return badge;
  });
}

function matchesFilter(play) {
  const typeMatches = playFilter === 'all' || (playFilter === 'run' ? play.type === 'run' : play.type !== 'run');
  const formationMatches = !$('play-formation-filter').value || play.formation === $('play-formation-filter').value;
  const query = $('play-search').value.trim().toLowerCase();
  const searchMatches = !query || `${play.name} ${play.tag} ${play.formation} ${play.family || ''} ${readText(play, sim.config.flip)}`.toLowerCase().includes(query);
  return typeMatches && formationMatches && searchMatches;
}

function choosePlay(id) {
  // (A comeback with no next down: the play is not called.)
  if (toTheLine()) sim.selectPlay(id);
  syncPlay();
  closeAllDialogs();
  if (inMenu) start();
}

// The bands of the sheet, in order: name, colour and the play tags under it.
const BANDS = [
  ['Quick game', 'green', ['QUICK GAME', 'SHORT']],
  ['Man beaters', 'navy', ['MAN BEATER', 'CROSSING']],
  ['To the sideline', 'black', ['SIDELINE READ']],
  ['Screens', 'navy', ['SCREEN']],
  ['Zone beaters', 'green', ['ZONE BEATER', 'TRIANGLE READ', 'FLOOD', 'HIGH-LOW', 'INTERMEDIATE']],
  ['Play action', 'black', ['PLAY ACTION']],
  ['Deep shots', 'red', ['DEEP', 'DEEP SHOT', 'DOUBLE MOVE', 'LAST PLAY']],
  ['Red zone', 'red', ['RED ZONE']],
  ['Runs', 'black', null],
];
function bandOf(play) {
  if (play.type === 'run') return 'Runs';
  return (BANDS.find(([, , tags]) => tags?.includes(play.tag)) || BANDS.find(b => b[0] === 'Zone beaters'))[0];
}

// One play: the card calls it, the arrow beside it opens its read. A play has
// the same number wherever it is listed.
function playRow(play, open) {
  const row = document.createElement('div');
  row.className = 'play-row' + (open ? ' open' : '');
  const card = button('play-card' + (play === calledPlay() ? ' selected' : ''), `<i class="play-number">${PLAYS.indexOf(play) + 1}</i><span class="play-title"><b>${play.name}</b><small>${formationName(play)}</small></span>${diagram(play)}`, () => choosePlay(play.id));
  const read = document.createElement('span');
  read.className = 'play-read';
  read.append(...readNodes(play));
  card.append(read);
  card.setAttribute('aria-label', play.name + ' — ' + play.tag);
  const more = button('play-more', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>', () => {
    more.setAttribute('aria-expanded', String(row.classList.toggle('open')));
  });
  more.setAttribute('aria-label', 'Read for ' + play.name);
  more.setAttribute('aria-expanded', String(!!open));
  row.append(card, more);
  return row;
}

function playBand(name, colour, plays, note = plays.length + (plays.length === 1 ? ' play' : ' plays'), open = false) {
  const head = document.createElement('h3');
  head.className = 'band ' + colour;
  head.innerHTML = `<b>${name}</b><span>${note}</span>`;
  const [first, ...rest] = plays.map(play => playRow(play, open));
  // The band stays with its first play when the sheet runs in columns.
  const top = document.createElement('div');
  top.className = 'band-top';
  top.append(head, first);
  return [top, ...rest];
}

// The call sheet: the play that is on, what the coordinator likes for this
// down, then the rest of the book by kind. A search shows only its bands.
function renderPlaybook() {
  const plays = PLAYS.filter(matchesFilter), left = new Set(plays), nodes = [];
  const take = list => { list.forEach(p => left.delete(p)); return list; };
  if (plays.length === PLAYS.length) {
    nodes.push(...playBand(game() ? (sim.phase === 'dead' ? 'Next play' : 'The call') : sim.config.offense === 'random' ? 'Coordinator’s call' : 'Your call', 'navy', take([calledPlay()]), '', true));
    const sheet = sim.callSheet();
    const liked = take(sheet.plays.map(id => PLAYS.find(p => p.id === id)).filter(p => left.has(p)));
    if (liked.length) nodes.push(...playBand('Coordinator likes', 'green', liked, sheet.plan.label));
  }
  for (const [name, colour] of BANDS) {
    const own = [...left].filter(p => bandOf(p) === name);
    if (own.length) nodes.push(...playBand(name, colour, own));
  }
  $('play-grid').replaceChildren(...nodes);
  $('playbook-results').textContent = plays.length === PLAYS.length ? '' : plays.length ? `${plays.length} of ${PLAYS.length} plays` : 'No matching plays. Try another formation or search.';
}

// The down the sheet is read for (a comeback's next one while the ball is dead).
function renderSpot() {
  const at = (sim.phase === 'dead' && game()?.next) || sim;
  setText('playbook-spot', (sim.config.mode === 'reps' ? '' : downAndDistance(at) + ', ') + fieldPosition(at.spot));
}

function renderPlayCounts() {
  $('count-all').textContent = String(PLAYS.length);
  $('count-pass').textContent = String(PLAYS.filter(p => p.type !== 'run').length);
  $('count-run').textContent = String(PLAYS.filter(p => p.type === 'run').length);
}

// ---------- HUD ----------
// The controlled player's state line. Every simulation phase has an entry
// (null: decided by his action and movement below), and so does every
// action (plan 3.4; null: decided by movement). Unknown values fall through.
const PHASE_STATES = { presnap: 'Ready', live: null, air: 'Pass away', run: null, tackle: 'Wrapped', loose: 'Loose ball', dead: null };
const ACTION_STATES = {
  ready: 'Ready', run: null, cut: null, juke: 'Juke', block: 'Engaged', throw: 'Throwing', catch: 'Catch',
  carry: null, wrapped: 'Wrapped', tackle: 'Tackling', down: 'Down', stumble: 'Stumbling',
};
// After the whistle: how the rep ended for him.
const DEAD_STATES = { tackle: 'Down', sack: 'Down', safety: 'Down', out: 'Out of bounds', touchdown: 'Touchdown', incomplete: 'Incomplete', interception: 'Intercepted', fumble: 'Fumble lost', timeout: 'Rep over' };

function playerState(p, pre) {
  const phase = pre ? 'presnap' : sim.phase;
  if (phase === 'dead') return p.action === 'down' ? 'Down' : DEAD_STATES[sim.result?.kind] || 'Whistle';
  if (sim.kick && phase !== 'presnap') return phase === 'air' ? 'Kick away' : 'Kicking';
  if (PHASE_STATES[phase]) return PHASE_STATES[phase];
  if (ACTION_STATES[p.action]) return ACTION_STATES[p.action];
  if (sim.crossedLine && p.id === 'QB') return 'Run only';
  if (p.stamina < .25) return 'Fatigued';
  return Math.hypot(p.vx, p.vz) > 1 ? 'On the move' : 'Feet set';
}

function staminaBar(fill, stamina) {
  const width = Math.round(stamina * 100) + '%';
  if (fill.style.width !== width) fill.style.width = width;
  fill.parentElement.classList.toggle('low', stamina < .25);
}

function renderHUD() {
  const phase = sim.phase, pre = phase === 'presnap', dead = phase === 'dead', live = !pre && !dead;
  hudPhase = phase;
  const g = game(), kick = !!sim.kick;
  const run = sim.play.type === 'run';
  const passing = phase === 'live' && !run && !sim.crossedLine && !sim.scripted;
  const drive = sim.config.mode !== 'reps';
  const body = document.body.classList;
  body.toggle('playing', live);
  body.toggle('presnap', pre);
  body.toggle('dead', dead);
  body.toggle('replaying', !!replay);
  body.toggle('drive-mode', drive);
  body.toggle('comeback-mode', !!g);

  // Score bug: practice shows field position and rep; drive mode shows down
  // and distance; a comeback adds the score, the clock and the timeouts, and
  // names the next down while the ball is dead.
  const at = (dead && g?.next) || sim;
  const goal = at.spot + at.toGo >= GOAL;
  setHidden('practice-label', drive);
  setHidden('rep-cell', drive);
  setHidden('down-distance', !drive);
  setHidden('to-go-cell', !drive || !!g);
  setText('down-distance', g?.over ? 'Final' : g?.stage === 'pat' ? 'Touchdown' : downAndDistance(at));
  setText('drive-detail', goal ? 'Goal to go' : at.toGo + ' yds to go');
  setText('field-position', fieldPosition(at.spot));
  setText('rep-number', String(sim.stats.reps + (pre ? 1 : 0)).padStart(2, '0'));
  // The personnel and the family ("Nickel · Cover 3"), hidden before the snap on a random call.
  setText('coverage-label', sim.config.coverage === 'random' && pre ? 'Disguised' : `${(PACKAGES[sim.personnel] || PACKAGES.base).name} · ${COVERAGES[sim.coverage].label}`);
  renderGame(g, at, pre, dead);
  renderBoard(g, at);

  // Play call card and actions.
  setHidden('presnap-adjustments', !pre || !!replay || kick);
  if ($('hot-routes-open').disabled !== run) {
    $('hot-routes-open').disabled = run;
    $('hot-routes-open').title = run ? 'Call a pass play to set hot routes' : 'Hot routes · H';
  }
  setHidden('read-tip', !pre || kick);
  setHidden('snap', !pre || kick || !!g?.over);
  if ($('snap').disabled !== (pre && !sim.ready)) $('snap').disabled = pre && !sim.ready;
  setText('snap-label', sim.lining ? 'Lining up' : sim.spikeCall ? 'Spike' : 'Snap');
  setHidden('throw-away', !passing);
  setHidden('targets', (!pre && !passing) || run || !!replay || kick);
  setHidden('result', !dead || !!replay);
  setHidden('touch-controls', !isTouch || !live || !!replay);
  setHidden('minimap', !prefs.fieldStrip || !!replay);

  const p = sim.byId[sim.carrier || sim.selected];
  setText('player-role', (p.man === 'FB' ? 'FB' : p.role.toUpperCase()) + ' ' + p.number);
  staminaBar($('stamina-fill'), p.stamina);
  // What each receiver has left, on his pass button.
  RECEIVERS.forEach((id, i) => staminaBar(targetButtons[i].lastElementChild, sim.byId[id].stamina));
  setText('player-state', playerState(p, pre));

  if (dead && sim.result) renderResult(sim.result, drive);
}

function renderResult(r, drive) {
  const g = game(), kicked = r.kind === 'fieldgoal' || r.kind === 'nogood', tried = r.conversion !== undefined;
  const touchdown = r.kind === 'touchdown' && !tried;
  const bad = BAD_RESULTS.includes(r.kind) || r.conversion === false || (drive && !kicked && !tried && sim.down === 4 && !r.firstDown && !touchdown);
  const good = touchdown || r.kind === 'fieldgoal' || r.conversion === true || (drive && r.firstDown && !bad);
  let tag = 'Rep ' + String(sim.stats.reps).padStart(2, '0') + ' · ' + fieldPosition(sim.spot);
  if (drive) {
    tag = downAndDistance() + ' · ' + fieldPosition(sim.spot);
    if (touchdown) tag = 'Score';
    else if (tried) tag = '2-point try';
    else if (kicked) tag = downAndDistance();
    else if (r.kind === 'interception' || r.kind === 'fumble') tag = 'Turnover';
    else if (r.firstDown) tag = 'First down';
    else if (sim.down === 4) tag = 'Turnover on downs';
  }
  const banner = $('result');
  banner.classList.toggle('good', good);
  banner.classList.toggle('bad', bad && !good);
  banner.classList.toggle('live', !!g?.running);
  // A kick shows how far it was.
  setText('result-yards', kicked ? String(r.distance) : r.yards > 0 ? '+' + r.yards : r.yards < 0 ? '−' + Math.abs(r.yards) : '0');
  setText('result-tag', tag);
  setText('result-title', r.label);
  setText('result-detail', g ? comebackDetail(g) : r.time.toFixed(1) + ' sec · ' + sim.stats.completions + '/' + sim.stats.attempts + ' passing');
}

// The line under a comeback result: what the clock is doing, or what is left to decide.
const STOPPED = { incomplete: 'Incomplete', out: 'Out of bounds', spike: 'Spike', timeout: 'Timeout', warning: 'Two-minute warning', penalty: 'Penalty', score: 'Score' };
function comebackDetail(g) {
  if (g.over) return g.over.reason;
  if (g.stage === 'pat') return g.us === g.them ? 'Tied · Kick it to win' : g.us + 1 === g.them ? 'Down one · Kick to tie or go for two to win' : 'Down two · Go for two to tie';
  return g.running ? 'Clock running · ' + clockText(g.clock) : 'Clock stopped' + (STOPPED[g.stopped] ? ' · ' + STOPPED[g.stopped] : '');
}

// The comeback's share of the HUD: score, clocks, the kick from here, the
// call sheet and the buttons that change with the clock.
function renderGame(g, at, pre, dead) {
  for (const id of ['score-cell', 'clock-cell', 'timeouts-cell']) setHidden(id, !g);
  const between = pre || dead, drive = g?.stage === 'drive', running = !!g?.running && between;
  const kickable = drive && !sim.kick && g.us + 3 >= g.them, distance = kickDistance(at.spot), odds = fieldGoalOdds(distance);
  const playClock = running && g.playClock !== null;
  setHidden('play-clock-cell', !playClock);
  setHidden('kick-cell', !kickable);
  setHidden('call-sheet', !drive || !between || !!replay || !!sim.kick);
  setHidden('line-actions', !drive || !pre || !!replay || !!sim.kick);
  // After the whistle: no huddle (or simply the next down), a huddle, a
  // timeout, a spike, a kick; after a touchdown, the try.
  const pat = g?.stage === 'pat';
  setHidden('next', pat);
  setText('next-label', !g ? 'Next rep' : g.over ? 'Final score' : running ? 'No huddle' : 'To the line');
  setHidden('cb-huddle', !(drive && running && dead));
  setHidden('cb-timeout', !(drive && running && dead));
  setHidden('cb-spike', !(drive && running && dead));
  setHidden('cb-kick', !(pat ? g.us + 1 >= g.them : kickable && odds > 0 && dead));
  setHidden('cb-two', !pat);
  setHidden('replay-open', !!g && (running || pat));
  setHidden('result-playbook', !!g && !drive);
  if (!g) return;

  setText('score-us', String(g.us));
  setText('score-them', String(g.them));
  setText('game-clock', clockText(g.clock));
  $('clock-cell').classList.toggle('running', g.running);
  $('clock-cell').classList.toggle('urgent', g.running && g.clock <= 30);
  setText('timeouts-left', '●'.repeat(g.timeouts) + '○'.repeat(3 - g.timeouts));
  if (playClock) {
    setText('play-clock', ':' + String(Math.max(0, Math.ceil(g.playClock))).padStart(2, '0'));
    $('play-clock').classList.toggle('urgent', g.playClock <= 10);
  }
  if (kickable) setText('kick-info', odds > 0 ? `${distance} yd · ${Math.round(odds * 100)}%` : 'Out of range');
  const timeoutText = `Timeout · ${g.timeouts}`;
  for (const id of ['cb-timeout', 'line-timeout']) {
    setText2($(id).querySelector('span'), timeoutText);
    if ($(id).disabled !== g.timeouts < 1) $(id).disabled = g.timeouts < 1;
  }
  setText2($('cb-kick').querySelector('span'), pat ? 'Extra point' : `Field goal · ${distance}`);
  setText2($('line-kick').querySelector('span'), `Field goal · ${distance}`);
  setHidden('line-timeout', !running);
  setHidden('line-spike', !running);
  setHidden('line-kick', !(kickable && odds > 0));
  if (drive && between && !sim.kick) renderCallSheet(g, at);
}

function setText2(el, value) { if (el.textContent !== value) el.textContent = value; }

// The field strip: the whole field drawn left to right with the line of scrimmage and line to gain.
function drawFieldStrip(state) {
  const canvas = $('minimap');
  if (canvas.hidden) return;
  const c = canvas.getContext('2d'), w = canvas.width, h = canvas.height;
  const sx = w / 120, sy = h / 53.33;
  const toX = z => z * sx, toY = x => h / 2 - x * sy;
  c.clearRect(0, 0, w, h);
  c.fillStyle = '#2c7434';
  c.fillRect(0, 0, w, h);
  c.fillStyle = '#12305c';
  c.fillRect(0, 0, toX(10), h);
  c.fillRect(toX(110), 0, toX(10), h);
  c.strokeStyle = 'rgba(255,255,255,.45)';
  c.lineWidth = 1.5;
  for (let z = 10; z <= 110; z += 10) {
    c.beginPath(); c.moveTo(toX(z), 0); c.lineTo(toX(z), h); c.stroke();
  }
  const line = (z, color, width) => { c.strokeStyle = color; c.lineWidth = width; c.beginPath(); c.moveTo(toX(z), 0); c.lineTo(toX(z), h); c.stroke(); };
  line(state.spot, '#c9ccd1', 3);
  if (sim.config.mode !== 'reps') line(Math.min(GOAL, state.spot + sim.toGo), '#ffe83d', 3);
  for (const p of state.players) {
    const offense = sim.byId[p.id]?.team === 'offense';
    c.fillStyle = p.id === state.carrier ? '#ffe83d' : offense ? '#ffffff' : '#111111';
    c.beginPath();
    c.arc(toX(p.z), toY(p.x), p.id === state.carrier ? 6 : 4, 0, Math.PI * 2);
    c.fill();
  }
}

function positionMarkers(state) {
  const visible = !inMenu && !replay && ['presnap', 'live'].includes(state.phase) && sim.play.type !== 'run' && !sim.crossedLine && !sim.kick;
  for (const id of RECEIVERS) {
    const el = markers[id];
    const p = visible && state.players.find(q => q.id === id);
    // Just above the rendered helmet, so badges sit on crouched receivers too.
    const top = p && view.helmetTop?.(id);
    const s = p && (top ? view.project(top.x, top.y + 0.12, top.z) : view.project(p.x, 2.55, p.z));
    const hidden = !s || !s.visible;
    if (el.hidden !== hidden) el.hidden = hidden;
    if (hidden) continue;
    el.style.transform = `translate(${s.x.toFixed(1)}px, ${s.y.toFixed(1)}px) translate(-50%, -100%)`;
  }
}

// The pass meter sits beside the quarterback while a throw is charging.
function updatePassMeter(state, now) {
  if (!charge) return;
  const seconds = (now - charge.started) / 1000;
  const style = passStyleFor(seconds);
  $('charge-fill').style.height = Math.min(100, seconds / PASS_CHARGE.full * 100) + '%';
  setText('charge-label', style);
  $('charge').classList.toggle('bullet', style === 'bullet');
  const qb = state.players.find(p => p.id === 'QB');
  if (!qb) return;
  const s = view.project(qb.x, 1.2, qb.z);
  const x = clamp(s.x + 30, 8, innerWidth - 120), y = clamp(s.y - 70, 8, innerHeight - 110);
  $('charge').style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
}

// ---------- Static UI setup ----------
function buildTargets() {
  const meterTicks = $('charge').querySelectorAll('.meter-tick');
  meterTicks[0].style.bottom = PASS_CHARGE.touch / PASS_CHARGE.full * 100 + '%';
  meterTicks[1].style.bottom = PASS_CHARGE.bullet / PASS_CHARGE.full * 100 + '%';
  // Labels and order come from labelReceivers() on every syncPlay.
  RECEIVERS.forEach((id, i) => {
    const b = button('target-button', '<strong></strong><i class="wind"></i>');
    b.style.setProperty('--target-color', ROUTE_COLORS[i]);
    b.addEventListener('pointerdown', e => { e.preventDefault(); b.setPointerCapture(e.pointerId); beginCharge(i); });
    b.addEventListener('pointerup', () => releaseCharge(i));
    b.addEventListener('pointercancel', clearInput);
    targetButtons.push(b);
    $('targets').append(b);

    const marker = document.createElement('div');
    marker.className = 'receiver-marker';
    marker.id = 'marker-' + id;
    marker.hidden = true;
    marker.style.setProperty('--target-color', ROUTE_COLORS[i]);
    markers[id] = marker;
    $('receiver-labels').append(marker);
  });
}

// The venue: the stadium with its crowd, or the practice facility.
function setVenue() {
  view?.setVenue(prefs.venue);
  if (inMenu) renderTitle();
  renderHUD();
}

// The stadium's video boards: the score, the clock and the down in a
// comeback; the club card on the title screen and in practice.
function renderBoard(g, at) {
  if (!view || prefs.venue !== 'stadium') return;
  view.setBoard(g && !inMenu
    ? { home: g.us, away: g.them, clock: clockText(g.clock), quarter: g.over ? 'FINAL' : '4TH QUARTER', line: g.over ? '' : (downAndDistance(at) + ' · ' + fieldPosition(at.spot)).toUpperCase() }
    : null);
}

function buildSettings() {
  PLAYS.forEach(play => $('offense').append(new Option(play.name, play.id)));
  [...new Set(PLAYS.map(play => play.formation))].forEach(name => $('play-formation-filter').append(new Option(name, name)));
  fillOptions($('lighting'), LIGHTING);
  fillOptions($('venue'), VENUES);
  fillOptions($('camera'), CAMERAS);
  $('graphics').value = prefs.graphics;
  $('lighting').value = prefs.lighting;
  $('venue').value = prefs.venue;
  setText('load-status', 'Loading ' + (prefs.venue === 'stadium' ? 'stadium' : 'facility'));
  $('camera').value = prefs.camera;
  $('pass-style').value = prefs.passStyle;
  $('field-strip').value = prefs.fieldStrip ? 'on' : 'off';

  // Display and control preferences apply immediately; practice settings wait for Apply.
  $('graphics').onchange = () => { prefs.graphics = $('graphics').value; savePrefs(); graphics?.select(prefs.graphics); };
  $('lighting').onchange = () => { prefs.lighting = $('lighting').value; savePrefs(); view?.setLighting(prefs.lighting); };
  $('venue').onchange = () => { prefs.venue = $('venue').value; savePrefs(); setVenue(); };
  $('camera').onchange = () => setCamera($('camera').value);
  $('pass-style').onchange = () => { prefs.passStyle = $('pass-style').value; savePrefs(); };
  $('field-strip').onchange = () => { prefs.fieldStrip = $('field-strip').value === 'on'; savePrefs(); renderHUD(); };
}

buildSettings();

// A choice of a few is a row of answers to tap instead of a list to open.
// The select stays, out of sight, as the value the rest of the code reads and
// writes; the row follows it.
const segments = [...document.querySelectorAll('select[data-seg]')].map(select => {
  const row = document.createElement('div');
  row.className = 'seg';
  row.setAttribute('role', 'radiogroup');
  row.setAttribute('aria-label', select.dataset.seg);
  select.tabIndex = -1;
  select.setAttribute('aria-hidden', 'true');
  const pick = value => { select.value = value; select.dispatchEvent(new Event('change')); };
  const refresh = () => [...row.children].forEach((b, i) => {
    const on = select.options[i].selected;
    b.setAttribute('aria-checked', String(on));
    b.tabIndex = on ? 0 : -1;
  });
  for (const option of select.options) {
    const b = button('seg-item', '', () => pick(option.value));
    b.textContent = option.dataset.short || option.textContent;
    b.setAttribute('role', 'radio');
    row.append(b);
  }
  row.addEventListener('keydown', e => {
    const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = (select.selectedIndex + step + select.options.length) % select.options.length;
    pick(select.options[next].value);
    row.children[next].focus();
  });
  select.addEventListener('change', refresh);
  select.after(row);
  refresh();
  return refresh;
});

$('playbook-find').onclick = () => {
  const open = $('playbook').classList.toggle('finding');
  $('playbook-find').setAttribute('aria-expanded', String(open));
  if (open) { $('playbook').scrollTop = 0; $('play-search').focus(); }
};
$('menu-sound').onclick = () => $('sound').click();
$('menu-fullscreen').onclick = toggleFullscreen;

$('start').onclick = startPractice;
$('menu-comeback').onclick = () => startComeback(waiting);
$('brief-another').onclick = () => { sim.startComeback(); syncPlay(); renderBrief(); };
$('final-next').onclick = () => startComeback();
$('final-retry').onclick = () => startComeback(sim.game.scenario);
$('final-replay').onclick = () => { closeAllDialogs(); openReplay(); };
$('final-menu').onclick = returnToMenu;
$('cb-huddle').onclick = callHuddle;
$('cb-timeout').onclick = $('line-timeout').onclick = callTimeout;
$('cb-spike').onclick = $('line-spike').onclick = callSpike;
$('cb-kick').onclick = $('line-kick').onclick = callKick;
$('cb-two').onclick = goForTwo;
$('menu-playbook').onclick = openPlaybook;
$('menu-settings').onclick = () => openDialog('settings');
$('menu-controls').onclick = () => openDialog('help');
$('snap').onclick = snap;
$('next').onclick = snap;
$('throw-away').onclick = () => sim.throwAway();
$('settings-open').onclick = () => openDialog('settings');
$('help-open').onclick = () => openDialog('help');
$('playbook-open').onclick = openPlaybook;
$('result-playbook').onclick = openPlaybook;
$('random-play').onclick = () => choosePlay('random');
$('hot-routes-open').onclick = openHotRoutes;
$('audible-open').onclick = openAudibles;
$('audible-prev').onclick = () => changeAudiblePage(-1);
$('audible-next').onclick = () => changeAudiblePage(1);
$('play-search').oninput = renderPlaybook;
$('play-formation-filter').onchange = renderPlaybook;
$('hot-route-reset').onclick = () => applyHotRoute('default');
$('pause-button').onclick = togglePause;
$('resume').onclick = closeAllDialogs;
// A comeback has no second try at a down: the situation starts over.
$('restart').onclick = () => {
  if (game()) { startComeback(sim.game.scenario); return; }
  sim.reset(); syncPlay(); closeAllDialogs();
};
$('pause-settings').onclick = () => swapDialog('settings', 'pause');
$('pause-controls').onclick = () => swapDialog('help', 'pause');
$('quit-menu').onclick = returnToMenu;
$('fullscreen').onclick = toggleFullscreen;
$('art-button').onclick = () => {
  showArt = !showArt;
  $('art-button').setAttribute('aria-pressed', String(showArt));
};
$('replay-open').onclick = openReplay;
$('replay-close').onclick = () => closeReplay();
$('replay-play').onclick = () => {
  if (!replay) return;
  if (replay.time >= replay.duration) replay.time = 0;
  setReplayPlaying(!replay.playing);
};
$('replay-scrub').oninput = () => {
  if (!replay) return;
  replay.time = Number($('replay-scrub').value) / 1000 * replay.duration;
  setReplayPlaying(false);
};
$('sound').onclick = async () => {
  await audio.setEnabled(!audio.enabled);
  $('sound').setAttribute('aria-pressed', String(audio.enabled));
  $('sound').setAttribute('aria-label', audio.enabled ? 'Mute sound' : 'Enable sound');
  setText('menu-sound', audio.enabled ? 'Sound on' : 'Sound off');
  if (paused) audio.suspend();
};
document.querySelectorAll('[data-filter]').forEach(b => {
  b.onclick = () => {
    playFilter = b.dataset.filter;
    document.querySelectorAll('[data-filter]').forEach(el => el.classList.toggle('active', el === b));
    renderPlaybook();
  };
});
$('flip-play').onchange = () => {
  toTheLine();
  sim.config.flip = $('flip-play').checked;
  if (sim.phase === 'presnap') sim.reset();
  syncPlay();
};
$('apply-settings').onclick = () => {
  if (replay) closeReplay(true);
  const mode = $('practice-mode').value;
  sim.reset();
  if (mode !== 'comeback') practiceMode = mode;
  else if (!game()) practiceMode = sim.config.mode;
  sim.configure({
    offense: $('offense').value, coverage: $('coverage').value, difficulty: $('difficulty').value,
    mode, spot: Number($('spot').value),
  });
  finalShown = false;
  syncPlay();
  // A comeback starts with its situation; from the title screen it starts the game.
  if (mode === 'comeback') {
    closeAllDialogs();
    if (inMenu) start();
    view?.environment.marks.clear();
    renderBrief();
    openDialog('comeback-brief');
    return;
  }
  closeDialog();
  if (!inMenu) toast('Settings applied');
};

// ---------- Keyboard ----------
const GAME_KEYS = ['Space', 'Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyB', 'KeyC', 'KeyH', 'KeyZ', 'KeyP', 'Escape', 'KeyX', 'KeyR', 'KeyT', 'KeyK', 'KeyG', 'KeyU', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'ShiftLeft', 'ShiftRight'];
// The receiver a key throws to on this rep: A W S D Space by slot, or the
// unlisted 1-5 by receiver order. -1 for any other key.
function passReceiver(code) {
  const slot = PASS_KEYS.findIndex(k => k.code === code);
  if (slot >= 0) return slotReceiver(slot);
  return /^Digit[1-5]$/.test(code) ? Number(code.slice(-1)) - 1 : -1;
}

function dialogKey(e) {
  if (e.code === 'Escape') { e.preventDefault(); closeDialog(); return; }
  if (e.repeat) return;
  if (activeDialog.id === 'hot-routes') {
    // The receiver by his pass key, the route by 1-8, 0 for the original.
    const slot = PASS_KEYS.findIndex(k => k.code === e.code);
    const digit = /^Digit[0-8]$/.test(e.code) ? Number(e.code.slice(-1)) : -1;
    if (slot >= 0) { e.preventDefault(); hotReceiver = slotReceiver(slot); renderHotRoutes(); }
    else if (digit === 0) { e.preventDefault(); applyHotRoute('default'); }
    else if (digit > 0) { e.preventDefault(); applyHotRoute(HOT_ROUTES[digit - 1].id); }
  } else if (activeDialog.id === 'audibles') {
    if (/^Digit[1-8]$/.test(e.code)) {
      const play = audibles[audiblePage * AUDIBLES_PER_PAGE + Number(e.code.slice(-1)) - 1];
      if (play) { e.preventDefault(); chooseAudible(play.id); }
    } else if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
      e.preventDefault(); changeAudiblePage(e.code === 'BracketLeft' ? -1 : 1);
    }
  }
}

function menuKey(e) {
  if (['ArrowUp', 'ArrowLeft', 'KeyW'].includes(e.code)) { e.preventDefault(); moveMenu(-1); }
  else if (['ArrowDown', 'ArrowRight', 'KeyS'].includes(e.code)) { e.preventDefault(); moveMenu(1); }
  else if (['Enter', 'Space'].includes(e.code)) { e.preventDefault(); if (!e.repeat) activateMenu(); }
  else if (e.code === 'KeyB' && !e.repeat) { e.preventDefault(); openPlaybook(); }
}

function gameKey(e) {
  if (GAME_KEYS.includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  keys.add(e.code);
  // An arrow pressed again during a charge is a lead, not movement.
  if (charge && ARROWS.includes(e.code)) charge.held.delete(e.code);
  // Space snaps and moves to the next rep, but once a pass play is live it is
  // the checkdown's pass key. Its first 0.28 s belong to the snap: a second
  // tap that quick is a double press, not a throw.
  if (e.code === 'Space' && sim.phase === 'live') {
    if (sim.time >= 0.28) beginCharge(passReceiver(e.code));
    return;
  }
  // A comeback's clock calls and its call sheet, between plays.
  if (comebackKey(e.code)) return;
  switch (e.code) {
    case 'Space': case 'Enter': snap(); break;
    case 'Escape': case 'KeyP': togglePause(); break;
    case 'KeyH': openHotRoutes(); break;
    case 'KeyZ': openAudibles(); break;
    case 'KeyB': openPlaybook(); break;
    case 'KeyC': cycleCamera(); break;
    case 'Tab': $('art-button').click(); break;
    case 'KeyR': openReplay(); break;
    case 'KeyX': sim.throwAway(); break;
    case 'KeyQ': sim.juke(-1); break;
    case 'KeyE': sim.juke(1); break;
    default: if (passReceiver(e.code) >= 0) beginCharge(passReceiver(e.code));
  }
}

window.addEventListener('keydown', e => {
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
  if (e.code === 'KeyF') { e.preventDefault(); if (!e.repeat) toggleFullscreen(); return; }
  if (activeDialog) dialogKey(e);
  else if (inMenu) menuKey(e);
  else gameKey(e);
});
window.addEventListener('keyup', e => {
  // Releasing a pass key throws; releaseCharge ignores a key that started no charge.
  const receiver = passReceiver(e.code);
  if (receiver >= 0) releaseCharge(receiver);
  keys.delete(e.code);
});
// Leaving the window pauses the game, a comeback's running clock included
// (a play being called with the clock running is not a pause).
function pauseAway() {
  if (!started || paused || inMenu) return;
  closeAllDialogs();
  openDialog('pause');
}

window.addEventListener('blur', () => {
  clearInput();
  pauseAway();
  // Behind a dialog that was already open (a win's final score) too.
  if (paused) audio.suspend();
});
window.addEventListener('focus', () => { if (winOnShow()) audio.resume(); });

// ---------- Touch ----------
const joystick = $('joystick'), thumb = joystick.querySelector('i');
let joyPointer = null;
function updateJoy(e) {
  const r = joystick.getBoundingClientRect();
  const x = e.clientX - r.left - r.width / 2, z = -(e.clientY - r.top - r.height / 2);
  const d = Math.max(36, Math.hypot(x, z));
  touch.x = x / d;
  touch.z = z / d;
  thumb.style.transform = `translate(${touch.x * 32}px, ${-touch.z * 32}px)`;
}
joystick.onpointerdown = e => { e.preventDefault(); joyPointer = e.pointerId; joystick.setPointerCapture(e.pointerId); updateJoy(e); };
joystick.onpointermove = e => { if (e.pointerId === joyPointer) updateJoy(e); };
joystick.onpointerup = joystick.onpointercancel = () => { joyPointer = null; touch.x = touch.z = 0; thumb.style.transform = ''; };
$('touch-sprint').onpointerdown = e => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); touch.sprint = true; };
$('touch-sprint').onpointerup = $('touch-sprint').onpointercancel = () => { touch.sprint = false; };
$('touch-juke-left').onclick = () => sim.juke(-1);
$('touch-juke-right').onclick = () => sim.juke(1);

// ---------- Gamepad ----------
// D-pad focus movement inside dialogs, so menus work without a mouse.
function moveDialogFocus(step) {
  const items = [...activeDialog.querySelectorAll('button:not(:disabled):not([tabindex="-1"]), select:not([data-seg]), input')].filter(el => el.offsetParent !== null);
  if (!items.length) return;
  const index = items.indexOf(document.activeElement);
  items[(index + step + items.length) % items.length].focus();
}

function onPadPress(i) {
  if (i === 9) { togglePause(); return; }
  if (activeDialog) {
    if (i === 1) closeDialog();
    else if (i === 12 || i === 14) moveDialogFocus(-1);
    else if (i === 13 || i === 15) moveDialogFocus(1);
    else if (i === 0 && activeDialog.contains(document.activeElement)) document.activeElement.click();
    return;
  }
  if (paused) return;
  if (inMenu) {
    if (i === 12) moveMenu(-1);
    else if (i === 13) moveMenu(1);
    else if (i === 0) activateMenu();
    return;
  }
  // A comeback between plays: Y timeout, X spike, LB kick, B huddle.
  const between = sim.phase === 'presnap' || sim.phase === 'dead';
  const call = game() && between ? { 3: callTimeout, 2: callSpike, 4: callKick, 1: callHuddle }[i] : null;
  if (call) call();
  else if (i === 0 && between) snap();
  else if (PASS_BUTTONS.includes(i)) beginCharge(slotReceiver(PASS_BUTTONS.indexOf(i)));
  else if (i === 8) cycleCamera();
  else if (i === 14) sim.juke(-1);
  else if (i === 15) sim.juke(1);
}

function pollGamepad() {
  const pad = navigator.getGamepads?.().find(p => p && p.mapping === 'standard');
  if (!pad) { padMove.x = padMove.z = 0; padMove.sprint = false; padButtons = []; return; }
  $('input-device').textContent = 'Controller';
  const deadzone = v => (Math.abs(v) < .18 ? 0 : (Math.abs(v) - .18) / .82 * Math.sign(v));
  padMove.x = deadzone(pad.axes[0]);
  padMove.z = -deadzone(pad.axes[1]);
  padMove.sprint = !!pad.buttons[7]?.pressed;
  // The left stick also steps through the title menu, one item per push.
  if (inMenu && !activeDialog) {
    const y = pad.axes[1] || 0;
    if (Math.abs(y) > .6 && !padStickLatch) { padStickLatch = Math.sign(y); moveMenu(padStickLatch); }
    else if (Math.abs(y) < .3) padStickLatch = 0;
  }
  pad.buttons.forEach((b, i) => {
    const was = padButtons[i] || false;
    if (b.pressed && !was) onPadPress(i);
    if (!b.pressed && was && PASS_BUTTONS.includes(i)) releaseCharge(slotReceiver(PASS_BUTTONS.indexOf(i)));
  });
  padButtons = pad.buttons.map(b => b.pressed);
}

window.addEventListener('resize', () => view?.resize());

// ---------- Frame loop ----------
function frame(now) {
  frameId = requestAnimationFrame(frame);
  if (document.hidden || !view) return;
  const raw = Math.max(0, (now - last) / 1000);
  last = now;
  graphics.display(raw * 1000);
  pollGamepad();
  // Behind the final score the picture goes on (the house celebrating a
  // win); the game itself has stopped, like behind any other dialog.
  const finale = paused && activeDialog?.id === 'comeback-final';
  // A cut made as a dialog opens (a comeback's brief) still gets its picture.
  if (paused && !finale && !reveal) return;
  const dt = Math.min(raw, .1);

  if (!inMenu && !replay && !paused) {
    accumulator += dt;
    while (accumulator >= STEP) { sim.step(STEP, movement()); accumulator -= STEP; }
    for (const event of sim.drainEvents()) audio.event(event);
    if (view.takePyro()) audio.event('pyro');
    // A comeback lines up, takes a penalty or ends without a key press.
    if (sim.serial !== seenSerial) syncPlay();
    // The HUD refreshes ten times a second, but a change of phase (the
    // snap, the whistle) shows on the frame it happens: the result banner
    // is up with the whistle, not a tenth of a second after it.
    if (sim.phase !== hudPhase) renderHUD();
    for (const text of sim.drainNotices()) toast(text);
    showFinal(false);
  }
  if (replay && replay.playing && !held && !reveal) {
    replay.time = Math.min(replay.duration, replay.time + dt * .5);
    if (replay.time >= replay.duration) setReplayPlaying(false);
  }

  // The title screen renders at 20 fps; the game is capped at 60 fps.
  if (now + .5 < nextRender) return;
  const interval = inMenu ? 50 : 1000 / 60;
  nextRender = now - nextRender > interval ? now + interval : nextRender + interval;
  const realDelta = Math.max(0, (now - lastRender) / 1000);
  const renderDelta = Math.min(.15, realDelta);
  lastRender = now;

  const live = sim.snapshot();
  let state = live;
  if (replay) {
    state = replayFrame(replay.frames, replay.time);
    $('replay-scrub').value = String(replay.time / replay.duration * 1000);
  }
  // Behind a wipe the old picture stays up until the panel covers the
  // screen; then the cut, and the panel leaves when the new picture is
  // there. The interface already follows the new state.
  if (held && (held.covered || performance.now() >= held.until)) {
    held = null;
    view.firstFrame = true;
    // (A fade still waiting for its picture is not left black.)
    reveal?.show();
    reveal = { frames: 0, since: performance.now(), wipe: true, show: () => $('wipe').classList.add('out') };
  }
  // A comeback won is celebrated until the game is left.
  view.celebrate(!inMenu && game()?.over?.result === 'win');
  view.render(held ? held.state || live : state, renderDelta, { menu: inMenu, showArt: showArt && !sim.kick, replay: held ? held.replay : !!replay });
  // The first frame of the new picture has gone to the GPU; when the GPU has
  // drawn it (or will not say), what covers it comes off.
  if (reveal) {
    if (reveal.frames++ === 0) view.markDrawn();
    else if (view.drawn || performance.now() - reveal.since > 2000) { const { show } = reveal; reveal = null; show(); }
  }
  // The house is heard as it is seen: in the menu and behind a win's final
  // score too, not only during play.
  audio.setCrowd(view.crowdCheer);
  graphics.sample(renderDelta * 1000, !inMenu && !replay && !paused, ['presnap', 'dead'].includes(sim.phase));
  positionMarkers(state);
  updatePassMeter(state, now);

  uiElapsed += renderDelta;
  // Real elapsed time, so a slow renderer reports its true frame rate.
  fpsElapsed += realDelta;
  fpsFrames++;
  if (view.assetsReady && !$('load-status').hidden) $('load-status').hidden = true;
  if (uiElapsed > .1) {
    renderHUD();
    drawFieldStrip(state);
    uiElapsed = 0;
  }
  if (fpsElapsed > 1) {
    fps = Math.round(fpsFrames / fpsElapsed);
    $('fps').textContent = fps + ' FPS';
    fpsElapsed = 0;
    fpsFrames = 0;
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    cancelAnimationFrame(frameId);
    clearInput();
    audio.suspend();
    pauseAway();
  } else {
    last = performance.now();
    lastRender = last;
    nextRender = 0;
    accumulator = 0;
    graphics?.reset();
    // Nothing was paused in the menu, so nothing else would bring its sound
    // back; nor behind a win's final score.
    if (!paused || winOnShow()) audio.resume();
    frameId = requestAnimationFrame(frame);
  }
});

// ---------- Boot ----------
// What the browser calls its graphics chip ('' where it will not say).
function gpuName(gl) {
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
}

buildTargets();
renderPlayCounts();
savePrefs();
try {
  // The whole squad: every defender who can come on in another package.
  view = new FieldScene($('field'), fullSquad(sim.players));
  view.setLighting(prefs.lighting);
  view.setVenue(prefs.venue);
  view.cameraMode = prefs.camera;
  graphics = new AdaptiveGraphics((profile, scale) => {
    view.setQuality(profile, scale);
    const auto = prefs.graphics === 'auto' ? 'Auto · ' : '';
    $('quality-label').textContent = auto + profile.label + (scale < 1 ? ' · ' + Math.round(scale * 100) + '%' : '');
  }, prefs.graphics, {
    // Where Auto was at the end of the last visit; on the first, a guess.
    start: prefs.auto || { level: startingLevel(gpuName(view.renderer.getContext())) },
    remember: at => { prefs.auto = at; savePrefs(); },
  });
  syncPlay();
  $('input-device').textContent = isTouch ? 'Touch' : 'Keyboard and mouse';
  frameId = requestAnimationFrame(frame);
  if (debug) {
    window.footballsim = { sim, view, graphics, start, snap, comeback: startComeback, get paused() { return paused; }, get replay() { return replay; }, get wiping() { return !!held || !!reveal?.wipe; } };
  }
} catch (error) {
  console.error(error);
  $('start').disabled = true;
  $('load-status').textContent = 'WebGL 2 required';
  $('error').hidden = false;
  $('error-message').textContent = 'FootballSim needs WebGL 2. Turn on hardware acceleration in your browser, then reload. ' + (error.message || '');
}
