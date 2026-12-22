import * as THREE from '../../vendor/three.module.js';
import { applyBowlShade } from './bowl.js';
import { CLUB, VISITORS, drawMark, drawVisitorMark, figures, fitText, lettering, whenLettered, letteredTexture } from './club.js';

// The stadium's signs: the padded wall round the field, the LED ribbon along
// the upper deck's fascia and the video boards hung at both ends.
//
// The sponsors are invented, name and mark; nobody real advertises here.

const SPONSORS = [
  { id: 'norvale', name: 'NORVALE AIR', back: '#0a4254', ink: '#ffffff', accent: '#7fd3e6' },
  { id: 'vantorro', name: 'VANTORRO TIRES', back: '#141414', ink: '#f6c21c', accent: '#ffffff' },
  { id: 'tallbarrel', name: 'TALLBARREL ROOT BEER', back: '#5a1c10', ink: '#f7e7c6', accent: '#e0a34a' },
  { id: 'hollowoak', name: 'HOLLOWOAK BANK', back: '#0f3d2b', ink: '#ffffff', accent: '#b9d89a' },
  { id: 'kestrin', name: 'KESTRIN TOOLS', back: '#c8480c', ink: '#ffffff', accent: '#1a1a1a' },
  { id: 'brytwell', name: 'BRYTWELL HEALTH', back: '#e9f1f3', ink: '#0b5c78', accent: '#19a3a0' },
  { id: 'lumenarc', name: 'LUMENARC FIBER', back: '#2a1560', ink: '#ffffff', accent: '#5fe0d2' },
  { id: 'emberkiln', name: 'EMBERKILN COFFEE', back: '#25160f', ink: '#f3e6d6', accent: '#d9803a' },
];
const sponsor = id => SPONSORS.find(s => s.id === id);

// Each sponsor's mark, in a box `size` high round (x, y).
const EMBLEMS = {
  // A tail fin with two cut stripes.
  norvale(c, r, ink, accent) {
    c.fillStyle = ink; c.beginPath(); c.moveTo(-r * 0.95, r * 0.8); c.lineTo(r * 0.1, -r * 0.9); c.lineTo(r * 0.75, -r * 0.9); c.lineTo(r * 0.45, r * 0.8); c.closePath(); c.fill();
    c.strokeStyle = accent; c.lineWidth = r * 0.17; c.beginPath(); c.moveTo(-r * 0.62, r * 0.45); c.lineTo(r * 0.62, r * 0.0); c.moveTo(-r * 0.3, r * 0.02); c.lineTo(r * 0.68, -r * 0.36); c.stroke();
  },
  // A tyre: tread blocks round a ring.
  vantorro(c, r, ink) {
    c.strokeStyle = ink; c.lineWidth = r * 0.34; c.beginPath(); c.arc(0, 0, r * 0.68, 0, Math.PI * 2); c.stroke();
    c.fillStyle = ink;
    for (let i = 0; i < 16; i++) { c.save(); c.rotate(i * Math.PI / 8); c.fillRect(-r * 0.09, -r * 1.02, r * 0.18, r * 0.2); c.restore(); }
    for (let i = 0; i < 5; i++) { c.save(); c.rotate(i * Math.PI * 0.4); c.fillRect(-r * 0.07, -r * 0.56, r * 0.14, r * 0.5); c.restore(); }
  },
  // A barrel with two hoops.
  tallbarrel(c, r, ink, accent) {
    c.fillStyle = accent; c.beginPath(); c.moveTo(-r * 0.5, -r * 0.92); c.quadraticCurveTo(-r * 0.92, 0, -r * 0.5, r * 0.92); c.lineTo(r * 0.5, r * 0.92); c.quadraticCurveTo(r * 0.92, 0, r * 0.5, -r * 0.92); c.closePath(); c.fill();
    c.fillStyle = ink; c.fillRect(-r * 0.68, -r * 0.55, r * 1.36, r * 0.17); c.fillRect(-r * 0.68, r * 0.38, r * 1.36, r * 0.17);
  },
  // An acorn.
  hollowoak(c, r, ink, accent) {
    c.fillStyle = accent; c.beginPath(); c.moveTo(-r * 0.62, -r * 0.18); c.quadraticCurveTo(-r * 0.6, r * 0.62, 0, r * 0.98); c.quadraticCurveTo(r * 0.6, r * 0.62, r * 0.62, -r * 0.18); c.closePath(); c.fill();
    c.fillStyle = ink; c.beginPath(); c.ellipse(0, -r * 0.3, r * 0.8, r * 0.38, 0, 0, Math.PI * 2); c.fill();
    c.fillRect(-r * 0.09, -r * 0.98, r * 0.18, r * 0.4);
  },
  // A hex nut.
  kestrin(c, r, ink, accent) {
    c.fillStyle = accent; c.beginPath();
    for (let i = 0; i < 6; i++) c.lineTo(Math.cos(i * Math.PI / 3) * r, Math.sin(i * Math.PI / 3) * r);
    c.closePath(); c.fill();
    c.strokeStyle = ink; c.lineWidth = r * 0.2; c.beginPath(); c.arc(0, 0, r * 0.45, 0, Math.PI * 2); c.stroke();
  },
  // Four petals in a cross.
  brytwell(c, r, ink, accent) {
    for (let i = 0; i < 4; i++) {
      c.save(); c.rotate(i * Math.PI / 2); c.fillStyle = i % 2 ? accent : ink;
      c.beginPath(); c.ellipse(0, -r * 0.54, r * 0.3, r * 0.46, 0, 0, Math.PI * 2); c.fill(); c.restore();
    }
  },
  // Three arcs from a point.
  lumenarc(c, r, ink, accent) {
    c.strokeStyle = accent; c.lineCap = 'round'; c.lineWidth = r * 0.22;
    for (const k of [0.5, 1, 1.5]) { c.beginPath(); c.arc(-r * 0.7, r * 0.7, r * k, -Math.PI / 2, 0); c.stroke(); }
    c.fillStyle = ink; c.beginPath(); c.arc(-r * 0.7, r * 0.7, r * 0.2, 0, Math.PI * 2); c.fill();
  },
  // A cup with a flame over it.
  emberkiln(c, r, ink, accent) {
    c.fillStyle = ink; c.beginPath(); c.moveTo(-r * 0.72, r * 0.1); c.lineTo(r * 0.52, r * 0.1); c.quadraticCurveTo(r * 0.48, r * 0.95, -r * 0.1, r * 0.95); c.quadraticCurveTo(-r * 0.68, r * 0.95, -r * 0.72, r * 0.1); c.fill();
    c.strokeStyle = ink; c.lineWidth = r * 0.14; c.beginPath(); c.arc(r * 0.55, r * 0.42, r * 0.24, -Math.PI / 2, Math.PI / 2); c.stroke();
    c.fillStyle = accent; c.beginPath(); c.moveTo(-r * 0.1, -r * 0.98); c.quadraticCurveTo(r * 0.42, -r * 0.42, r * 0.12, -r * 0.06); c.lineTo(-r * 0.34, -r * 0.06); c.quadraticCurveTo(-r * 0.6, -r * 0.42, -r * 0.1, -r * 0.98); c.fill();
  },
};

// A sponsor's mark and name side by side, centred on (x, y), at most `width`
// wide; `ink` and `accent` in place of its own colours.
function lockup(c, s, x, y, width, px, ink = s.ink, accent = s.accent) {
  c.font = figures(px);
  c.textBaseline = 'middle';
  const r = px * 0.44, gap = px * 0.34, text = c.measureText(s.name).width || 1;
  const k = Math.min(1, (width - 2 * r - gap) / text), whole = 2 * r + gap + text * k;
  c.save(); c.translate(x - whole / 2 + r, y); EMBLEMS[s.id](c, r, ink, accent); c.restore();
  c.save(); c.translate(x - whole / 2 + 2 * r + gap, y + px * 0.05); c.scale(k, 1); c.textAlign = 'left'; c.fillStyle = ink; c.fillText(s.name, 0, 0); c.restore();
  c.textAlign = 'center';
}

function canvasOf(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  return canvas;
}

// --- the wall ------------------------------------------------------------------------

// Eight pads of vinyl, eight yards each, then again. Mostly the club's navy
// with a sponsor's name printed on it, and two boards in their own colours.
export const WALL = { repeat: 64, parts: 8 };
const PADS = [null, 'norvale', 'mark', 'vantorro', null, 'hollowoak', 'mark', 'tallbarrel'];

function drawWall(c, w, h) {
  const pad = w / PADS.length;
  c.textBaseline = 'middle'; c.textAlign = 'center';
  PADS.forEach((what, i) => {
    const x = i * pad, mid = x + pad / 2, y = h * 0.56, s = sponsor(what);
    const own = what === 'vantorro' || what === 'tallbarrel';
    c.fillStyle = own ? s.back : '#0c1d34'; c.fillRect(x, 0, pad, h);
    if (s) lockup(c, s, mid, y, pad * 0.86, 62, own ? s.ink : '#dfe3e8', own ? s.accent : CLUB.silver);
    else if (what === 'mark') {
      for (const dx of [-0.3, 0, 0.3]) { c.save(); c.translate(mid + dx * pad, y); c.rotate(Math.PI / 2); drawMark(c, 0, 0, 58, '#8f99a6', '#c9ced6'); c.restore(); }
    } else { c.fillStyle = '#e8ebee'; c.font = lettering(84); fitText(c, CLUB.name, mid, y + 4, pad * 0.84); }
  });
  // The pads: a seam every two yards, each a little rounded; scuffs along the foot.
  for (let x = 0; x < w; x += pad / 4) {
    const g = c.createLinearGradient(x, 0, x + pad / 4, 0);
    g.addColorStop(0, 'rgba(0,0,0,0.55)'); g.addColorStop(0.03, 'rgba(255,255,255,0.05)'); g.addColorStop(0.5, 'rgba(255,255,255,0.035)'); g.addColorStop(0.97, 'rgba(0,0,0,0.1)'); g.addColorStop(1, 'rgba(0,0,0,0.55)');
    c.fillStyle = g; c.fillRect(x, 0, pad / 4, h);
  }
  const foot = c.createLinearGradient(0, h * 0.72, 0, h);
  foot.addColorStop(0, 'rgba(0,0,0,0)'); foot.addColorStop(1, 'rgba(0,0,0,0.45)');
  c.fillStyle = foot; c.fillRect(0, h * 0.72, w, h * 0.28);
  // The cap along the top.
  c.fillStyle = '#cfd4d9'; c.fillRect(0, 0, w, 7);
  c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(0, 7, w, 3);
}

export function wallTexture() {
  const canvas = canvasOf(4096, 128);
  drawWall(canvas.getContext('2d'), canvas.width, canvas.height);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.anisotropy = 8;
  return letteredTexture(texture, drawWall);
}

// --- the ribbon ----------------------------------------------------------------------

// Every message is a row of one texture, 32 yards long, and all of them are
// painted at the start. The ribbon shows one row all the way round the bowl;
// to change it the old one rolls up and the new one follows.
export const RIBBON = { repeat: 32, rows: 12, width: 2048, height: 128 };
export const MESSAGE = { club: 0, norvale: 1, offense: 2, brytwell: 3, kestrin: 4, lumenarc: 5, emberkiln: 6, tallbarrel: 7, first: 8, touchdown: 9, good: 10, win: 11 };
// The round the ribbon makes while nothing happens, and how long each stays (seconds).
const ROUND = ['club', 'norvale', 'offense', 'kestrin', 'club', 'lumenarc', 'brytwell', 'emberkiln', 'tallbarrel'], STAY = 13;
const HOT = new Set([MESSAGE.first, MESSAGE.touchdown, MESSAGE.good, MESSAGE.win]);

function drawRibbon(c, w, h) {
  const row = h / RIBBON.rows;
  c.textBaseline = 'middle'; c.textAlign = 'center';
  const chevrons = (x, y, turn, fill, edge) => { for (const dx of [0, 50]) { c.save(); c.translate(x + dx * turn, y); c.rotate(turn * Math.PI / 2); drawMark(c, 0, 0, 78, fill, edge); c.restore(); } };
  for (const [name, i] of Object.entries(MESSAGE)) {
    const y = i * row, mid = y + row / 2, s = sponsor(name);
    if (s) {
      c.fillStyle = s.back; c.fillRect(0, y, w, row);
      for (const x of [w * 0.25, w * 0.75]) lockup(c, s, x, mid, w * 0.44, 88);
      continue;
    }
    const hot = HOT.has(i), words = { club: [CLUB.name, 'MOVE THE CHAINS'], offense: ['OFFENSE AT WORK', 'QUIET PLEASE'], first: ['FIRST DOWN'], touchdown: ['TOUCHDOWN'], good: ["IT'S GOOD"], win: ['VICTORY', CLUB.name] }[name];
    const g = c.createLinearGradient(0, y, 0, y + row);
    g.addColorStop(0, hot ? '#f4f5f6' : '#0a1b33'); g.addColorStop(1, hot ? '#c9ced5' : '#143260');
    c.fillStyle = g; c.fillRect(0, y, w, row);
    [w * 0.25, w * 0.75].forEach((x, k) => {
      c.fillStyle = hot ? CLUB.navy : CLUB.white; c.font = lettering(102);
      fitText(c, words[k % words.length], x, mid + 5, w * 0.315);
      chevrons(x - w * 0.219, mid, 1, hot ? '#28548f' : CLUB.silver, hot ? CLUB.navy : '#eef0f2');
      chevrons(x + w * 0.219, mid, -1, hot ? '#28548f' : CLUB.silver, hot ? CLUB.navy : '#eef0f2');
    });
  }
}

// Lit from inside; what the sun adds is its glint, which the roof's shadow takes away.
const glowing = map => new THREE.MeshStandardMaterial({ color: '#000000', roughness: 0.5, metalness: 0, emissive: '#ffffff', emissiveMap: map, emissiveIntensity: 1 });

function inject(source, search, replacement) {
  if (!source.includes(search)) throw new Error('Sign shader chunk not found: ' + search);
  return source.replace(search, replacement);
}

const RIBBON_PARS = /* glsl */`
// The row showing, the row coming, how far it has rolled, how far the words have run.
uniform vec4 ribbonShow;
// The diodes, where the camera is near enough to see them: ${RIBBON.height / 2} rows of them.
float signDots(vec2 at) {
  vec2 cell = fract(at) - 0.5, foot = fwidth(at);
  float seen = 1.0 - smoothstep(0.25, 0.6, max(foot.x, foot.y));
  return mix(1.0, 1.32 * (1.0 - smoothstep(0.3, 0.56, length(cell))), seen);
}
`;
const RIBBON_EMISSIVE = /* glsl */`
{
  float roll = vEmissiveMapUv.y - ribbonShow.z;
  // (Rolling up: the row that comes follows from below.)
  float row = roll < 0.0 ? ribbonShow.y : ribbonShow.x;
  vec2 dx = dFdx(vEmissiveMapUv), dy = dFdy(vEmissiveMapUv), squeeze = vec2(1.0, 0.94 / ${RIBBON.rows.toFixed(1)});
  vec2 at = vec2(vEmissiveMapUv.x + ribbonShow.w, 1.0 - (row + 1.0 - (0.03 + 0.94 * fract(roll))) / ${RIBBON.rows.toFixed(1)});
  totalEmissiveRadiance *= textureGrad(emissiveMap, at, dx * squeeze, dy * squeeze).rgb * signDots(vEmissiveMapUv * vec2(${(RIBBON.width / 2).toFixed(1)}, ${(RIBBON.height / 2).toFixed(1)}));
}
`;

export class Ribbon {
  constructor() {
    const canvas = canvasOf(RIBBON.width, RIBBON.height * RIBBON.rows);
    drawRibbon(canvas.getContext('2d'), canvas.width, canvas.height);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = THREE.RepeatWrapping;
    texture.anisotropy = 8;
    letteredTexture(texture, drawRibbon);
    this.show = new THREE.Vector4(0, 0, 0, 0);
    this.next = null; this.held = 0; this.turn = 0;
    this.material = glowing(texture);
    this.material.onBeforeCompile = shader => {
      shader.uniforms.ribbonShow = { value: this.show };
      shader.fragmentShader = RIBBON_PARS + inject(shader.fragmentShader, '#include <emissivemap_fragment>', RIBBON_EMISSIVE);
      applyBowlShade(shader);
    };
    this.material.customProgramCacheKey = () => 'ribbon-v2';
  }

  // The message it shows, or rolls to.
  get message() { return this.show.z > 0 ? this.show.y : this.show.x; }

  // `news`: a key of MESSAGE to announce at once and hold, or null for the round.
  update(dt, news) {
    const show = this.show, hot = HOT.has(this.message);
    this.held += dt;
    let want = news ? MESSAGE[news] : this.message;
    if (!news && (hot || this.held > STAY)) { this.turn = (this.turn + 1) % ROUND.length; want = MESSAGE[ROUND[this.turn]]; }
    if (show.z <= 0 && want !== show.x) { show.y = want; show.z = 1e-4; this.held = 0; }
    if (show.z > 0) {
      show.z += dt * (HOT.has(show.y) ? 3.5 : 1.6);
      if (show.z >= 1) { show.x = show.y; show.z = 0; }
    }
    // An announcement runs round the bowl; a sponsor's name stays where it is.
    show.w = (show.w + dt * (HOT.has(this.message) ? 0.075 : 0)) % 1;
  }
}

// --- the video boards ------------------------------------------------------------------

// The board: a column for each side and between them, sixteen by nine, the
// picture. With the post pipeline the picture is live: the pipeline copies
// what the camera sees round the ball into a small target (PostPipeline.feed);
// without it, and on the title screen, it is the club's card.
export const BOARD = { width: 1536, height: 432, side: 384 };

function drawColumn(c, x, w, h, side, info, visitors) {
  const g = c.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, side === 0 ? '#0a1a31' : visitors ? '#3a0810' : '#0a1a31'); g.addColorStop(1, side === 0 ? '#17386a' : visitors ? '#7d1420' : '#17386a');
  c.fillStyle = g; c.fillRect(x, 0, w, h);
  const mid = x + w / 2;
  if (info) {
    c.fillStyle = 'rgba(0,0,0,0.5)'; c.fillRect(x, 0, w, 84); c.fillRect(x, h - 84, w, 84);
    c.fillStyle = side ? '#ffcf4a' : '#e6eaef'; c.font = figures(side ? 76 : 58); c.fillText(side ? info.clock : info.quarter, mid, 46);
    const [down, spot] = (info.line || '').split(' · ');
    c.fillStyle = '#e6eaef'; c.font = figures(56); fitText(c, (side ? spot : down) || '', mid, h - 38, w * 0.9);
    if (side) drawVisitorMark(c, x + w * 0.25, h * 0.45, 104); else drawMark(c, x + w * 0.25, h * 0.45, 116);
    c.fillStyle = '#b9c2cd'; c.font = figures(30); c.fillText(side ? VISITORS.label : 'HOME', x + w * 0.25, h * 0.66);
    c.fillStyle = CLUB.white; c.font = figures(196); c.fillText(String(side ? info.away : info.home), x + w * 0.68, h * 0.52);
  } else if (side === 0) {
    drawMark(c, mid, h * 0.4, 190);
    c.fillStyle = CLUB.white; c.font = lettering(70); fitText(c, CLUB.name, mid, h * 0.82, w * 0.86);
  } else {
    const s = sponsor('norvale');
    c.fillStyle = s.back; c.fillRect(x, 0, w, h);
    c.save(); c.translate(mid, h * 0.4); EMBLEMS.norvale(c, 96, s.ink, s.accent); c.restore();
    c.fillStyle = s.ink; c.font = figures(66); fitText(c, s.name, mid, h * 0.82, w * 0.86);
  }
}

function drawBoard(c, w, h, info) {
  c.textBaseline = 'middle'; c.textAlign = 'center';
  drawColumn(c, 0, BOARD.side, h, 0, info, !!info);
  drawColumn(c, w - BOARD.side, BOARD.side, h, 1, info, !!info);
  // The card in the middle, for when there is no live picture.
  const x = BOARD.side, wide = w - 2 * BOARD.side, g = c.createLinearGradient(x, 0, x + wide, h);
  g.addColorStop(0, '#0a1a31'); g.addColorStop(1, '#1c4279');
  c.fillStyle = g; c.fillRect(x, 0, wide, h);
  c.save(); c.beginPath(); c.rect(x, 0, wide, h); c.clip();
  c.globalAlpha = 0.1; drawMark(c, x + wide * 0.8, h * 0.5, h * 1.5, '#ffffff', '#ffffff'); c.globalAlpha = 1;
  c.restore();
  drawMark(c, x + wide * 0.5, h * 0.35, 190);
  c.fillStyle = CLUB.white; c.font = lettering(132); fitText(c, CLUB.name, x + wide / 2, h * 0.8, wide * 0.84);
  // The mullions.
  c.fillStyle = '#04070c'; c.fillRect(x - 4, 0, 8, h); c.fillRect(x + wide - 4, 0, 8, h);
}

const BOARD_PARS = /* glsl */`
uniform sampler2D boardFeed;
uniform float boardLive;
`;
const BOARD_EMISSIVE = /* glsl */`
{
  vec3 shown = texture2D(emissiveMap, vEmissiveMapUv).rgb;
  vec2 at = vec2((vEmissiveMapUv.x - 0.25) * 2.0, vEmissiveMapUv.y);
  vec2 dx = dFdx(at), dy = dFdy(at);
  if (boardLive > 0.0 && at.x > 0.005 && at.x < 0.995) {
    // (Stored as its square root: eight bits go further in the darks.)
    vec3 live = textureGrad(boardFeed, at, dx, dy).rgb;
    shown = mix(shown, live * live, boardLive);
  }
  totalEmissiveRadiance *= shown;
}
`;

export class VideoBoard {
  constructor() {
    this.canvas = canvasOf(BOARD.width, BOARD.height);
    this.info = null; this.key = 'club';
    const texture = this.texture = new THREE.CanvasTexture(this.canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    this.uniforms = { boardFeed: { value: null }, boardLive: { value: 0 } };
    this.material = glowing(texture);
    this.material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.fragmentShader = BOARD_PARS + inject(shader.fragmentShader, '#include <emissivemap_fragment>', BOARD_EMISSIVE);
      applyBowlShade(shader);
    };
    this.material.customProgramCacheKey = () => 'video-board';
    this.paint();
    whenLettered(() => this.paint());
  }

  paint() {
    drawBoard(this.canvas.getContext('2d'), this.canvas.width, this.canvas.height, this.info);
    this.texture.needsUpdate = true;
  }

  // The score line { home, away, clock, quarter, line }, or null for the club's columns.
  set(info) {
    const key = info ? [info.home, info.away, info.clock, info.quarter, info.line].join('|') : 'club';
    if (key === this.key) return;
    this.key = key; this.info = info;
    this.paint();
  }

  // The live picture for the middle, or null for the card.
  live(texture) {
    this.uniforms.boardFeed.value = texture;
    this.uniforms.boardLive.value = texture ? 1 : 0;
  }
}
