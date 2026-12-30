// The home club's look, shared by the stadium's signs and the paint on its
// field: navy, silver and white, the two chevrons the helmets carry, and the
// game's own wordmark for a name. It is nobody's real mark.
export const CLUB = { name: 'FOOTBALLSIM', navy: '#0e2440', paint: '#13305a', silver: '#b4b9c0', white: '#f4f5f6' };

// The visitors: crimson and white, a crown for a mark, and no name of their own.
export const VISITORS = { label: 'VISITORS', crimson: '#8c1524', deep: '#5c0c17', silver: '#c9c4c0', white: '#f4f3f1' };

// The interface's display face (vendored, see style.css), so the lettering in
// the stadium is the lettering of the title screen.
export const FONT = '"Jersey 10", "Arial Narrow", Arial, sans-serif';
// Its capitals are a little over half an em high, where most faces' are 0.7:
// `px` is the size of an ordinary face, and the letters come out as tall.
const CAPS = 1.3;
export const lettering = px => `400 ${Math.round(px * CAPS)}px ${FONT}`;
export const figures = lettering;

// The face arrives with the style sheet, perhaps after a sign was first
// drawn. `redraw` then runs once, when it is there.
export function whenLettered(redraw) {
  const fonts = typeof document !== 'undefined' ? document.fonts : null;
  if (!fonts?.load) return;
  const face = lettering(64);
  if (fonts.check(face)) return;
  fonts.load(face).then(redraw, () => {});
}

// A canvas texture with lettering on it: drawn now, and again when the face is there.
export function letteredTexture(texture, draw) {
  whenLettered(() => {
    const canvas = texture.image, c = canvas.getContext('2d');
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, canvas.width, canvas.height);
    draw(c, canvas.width, canvas.height);
    texture.needsUpdate = true;
  });
  return texture;
}

// Text centred on (x, y), squeezed to `width` if it is wider.
export function fitText(c, text, x, y, width, stroke = false) {
  const wide = c.measureText(text).width, k = Math.min(1, width / Math.max(1, wide));
  c.save();
  c.translate(x, y);
  c.scale(k, 1);
  if (stroke) c.strokeText(text, 0, 0);
  c.fillText(text, 0, 0);
  c.restore();
}

// The club mark on a 2D canvas: points up; (x, y) is its centre, `size` its height.
export function drawMark(c, x, y, size, fill = CLUB.silver, edge = '#eef0f2') {
  const chevron = (dy, k, colour) => {
    c.fillStyle = colour;
    c.beginPath();
    for (const [px, py] of [[0, -46], [34, 4], [34, 26], [0, -22], [-34, 26], [-34, 4]]) c.lineTo(x + px * k * size / 80, y + (dy + py * k) * size / 80);
    c.closePath();
    c.fill();
  };
  chevron(-8, 1.12, edge); chevron(-8, 1, fill); chevron(30, 0.92, edge);
}

// The visitors' mark: a crown of three points over a band, centred on (x, y), `size` high.
export function drawVisitorMark(c, x, y, size, fill = VISITORS.white, edge = null) {
  const k = size / 100;
  const crown = grow => {
    c.beginPath();
    for (const [px, py] of [[-46, 22], [-58, -34], [-26, -8], [0, -52], [26, -8], [58, -34], [46, 22]]) c.lineTo(x + px * k * grow, y + py * k * grow);
    c.closePath();
  };
  if (edge) { c.fillStyle = edge; crown(1.18); c.fill(); c.fillRect(x - 52 * k, y + 24 * k, 104 * k, 30 * k); }
  c.fillStyle = fill; crown(1); c.fill();
  c.fillRect(x - 46 * k, y + 30 * k, 92 * k, 17 * k);
}
