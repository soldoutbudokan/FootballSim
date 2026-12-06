// The home club's look, shared by the stadium's signs and the paint on its
// field: navy, silver and white, the two chevrons the helmets carry, and the
// game's own wordmark for a name. It is nobody's real mark.
export const CLUB = { name: 'FOOTBALLSIM', navy: '#0e2440', paint: '#13305a', silver: '#b4b9c0', white: '#f4f5f6' };

// The interface's display face (vendored, see style.css), so the lettering in
// the stadium is the lettering of the title screen.
export const FONT = '"Barlow Condensed", "Arial Narrow", Arial, sans-serif';
export const lettering = px => `italic 800 ${px}px ${FONT}`;
export const figures = px => `800 ${px}px ${FONT}`;

// The face arrives with the style sheet, perhaps after a sign was first
// drawn. `redraw` then runs once, when it is there.
export function whenLettered(redraw) {
  const fonts = typeof document !== 'undefined' ? document.fonts : null;
  if (!fonts?.load) return;
  const faces = [lettering(64), figures(64)];
  if (faces.every(face => fonts.check(face))) return;
  Promise.all(faces.map(face => fonts.load(face))).then(redraw, () => {});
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
