// Where each kind of tree lies in the baked pictures dist/art/trees-*.png
// (scripts/bake-trees.mjs draws them, env/trees.js reads them). A cell is in
// texels from the top left; `yards` is how tall the cell stands, `height` how
// tall the tree in it is.
export const ATLAS = { width: 2048, height: 1024 };
export const SPECIES = {
  oak: { x: 0, y: 0, w: 512, h: 512, yards: 14, height: 13, tint: '#8fa85a' },
  oak2: { x: 512, y: 0, w: 512, h: 512, yards: 13.4, height: 12.4, tint: '#86a052' },
  maple: { x: 1024, y: 0, w: 384, h: 512, yards: 15.2, height: 14.4, tint: '#7f9c50' },
  linden: { x: 1408, y: 0, w: 384, h: 512, yards: 16, height: 15, tint: '#8aa65c' },
  poplar: { x: 1792, y: 0, w: 256, h: 512, yards: 16, height: 15.6, tint: '#94ac66' },
  ash: { x: 0, y: 512, w: 384, h: 512, yards: 16, height: 15.4, tint: '#9cb468' },
  edge2: { x: 384, y: 512, w: 384, h: 512, yards: 10, height: 9.4, tint: '#86a254' },
  edge: { x: 768, y: 512, w: 512, h: 512, yards: 10, height: 9, tint: '#93ad5c' },
  spruce: { x: 1280, y: 512, w: 256, h: 512, yards: 16, height: 15.4, tint: '#55734c' },
  spruce2: { x: 1536, y: 512, w: 256, h: 512, yards: 16, height: 15.4, tint: '#4d6b4a' },
  brush: { x: 1792, y: 512, w: 256, h: 256, yards: 8, height: 3.7, tint: '#7f9a50' },
  brush2: { x: 1792, y: 768, w: 256, h: 256, yards: 8, height: 3.6, tint: '#8aa257' },
};
