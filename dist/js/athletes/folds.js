import * as THREE from '../../vendor/three.module.js';

// The relief of the uniform and the face, as a normal map. The jersey atlas
// only colours the cloth; this layer bends the light on it: a jersey drawn
// tight over the shoulder pads (the edges of the plates show through), pulled
// from under the arms and bloused over the belt; rings round the sleeve;
// creases behind the knee and at the hip, the thigh and knee pads standing
// proud of the pants. The folds are not drawn but simulated, offline: a sheet
// of cloth with more of itself than it has room for (scripts/bake-folds.mjs
// writes dist/art/folds.png). One map serves every player: two atlas cells
// side by side, a jersey's (torso and sleeves) and the shared one (leg, hips,
// and in its spare corner the face), each laid out exactly as in the uniform
// atlas (REGIONS), so a part's place in it follows from its place in the
// atlas; and half a cell for the lower jersey, which the atlas has no panel
// for.
//
// The map stores the slope of the cloth over a panel measured in yards (red,
// green: the tangent-space normal's x and y) and how deep in a crease the
// point lies (blue: 1 on open cloth). Its first row is v 0.

export const FOLD_MAP = { width: 2560, height: 512 };
export const CELLS = 2.5;

// A panel's size in yards: round the body, and along it. The lower jersey and
// the torso are cut from one sheet: they overlap on the body.
export const SIZE = { torso: [1.36, 0.435], belly: [1.05, 0.31], sleeveL: [0.62, 0.29], sleeveR: [0.62, 0.29], leg: [0.62, 0.649], hips: [1.2, 0.244] };
export const CELL = { torso: 0, belly: 2, sleeveL: 0, sleeveR: 0, leg: 1, hips: 1 };
export const BELLY = [0.004, 0.01, 0.492, 0.98];

// Flat cloth until the picture is there, and where there is none to load (tests).
export function foldTexture(manager) {
  const canLoad = typeof document !== 'undefined' && !!document.createElementNS;
  const t = canLoad ? new THREE.TextureLoader(manager).load('./art/folds.png') : new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
  t.name = 'athlete-folds';
  t.colorSpace = THREE.NoColorSpace;
  t.flipY = false;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  if (!canLoad) t.needsUpdate = true;
  return t;
}

// Where a point of a panel lies in the fold map: `cell` 0 for a player's own
// cell, 1 for the shared one; (u, v) the point's place in the cell (0..1).
export const foldUV = (cell, u, v) => [(cell + u) / CELLS, v];
export const bellyUV = (u, v) => foldUV(CELL.belly, BELLY[0] + u * BELLY[2], BELLY[1] + v * BELLY[3]);
