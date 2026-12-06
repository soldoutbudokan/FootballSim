// The home club's look, shared by the stadium's signs and the paint on its
// field: navy, silver and white, and the two chevrons the helmets carry.
export const CLUB = { navy: '#0e2440', paint: '#13305a', silver: '#b4b9c0', white: '#f4f5f6' };
export const FONT = '"Arial Black", "Helvetica Neue", Arial, sans-serif';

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
