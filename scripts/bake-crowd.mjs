// Bakes the crowd's sprite atlas: node scripts/bake-crowd.mjs
//
// Eighty spectators, modelled as distance fields (bake/crowd.glsl.mjs) and
// posed and dressed by bake/crowd-people.mjs, each drawn once from the front.
// The pictures hold no colours: they say how much of a pixel is shirt, skin,
// hair or trousers and accent, how it is lit and which way it faces, so the
// stand's shader can dress every seat differently from the same 80 people.
//
//   dist/art/crowd-weights.png   r shirt, g skin, b hair (above) or trousers (below)
//   dist/art/crowd-form.png      r shade, g sideways normal, b accent
//   dist/art/crowd-far.png       both at a quarter of the size, for people a
//                                few pixels wide: r shirt, g skin, b hair or
//                                trousers, each shaded; a how much is covered
//
// The game loads the pictures; this script is only needed to change them.
// It needs Playwright's Chromium (a software renderer is fine: about a minute).
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { FRAGMENT, VERTEX } from './bake/crowd.glsl.mjs';
import { SEATED, STANDING, person } from './bake/crowd-people.mjs';
import { decodePng, encodePng } from './bake/png.mjs';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = createRequire('/opt/node-tools/node_modules/')('playwright'); }

// The atlas: 16 people across; the seated in rows 160 pixels high, the
// standing, with their arms up, in rows of 256. 116.36 pixels a metre.
// Keep in step with CROWD_ATLAS in dist/js/env/crowd.js.
const W = 2048, H = 1024, CELL = 128, SIT = 160, STAND = 256, SCALE = CELL / 1.1, Y0 = -0.35;
const cells = [];
SEATED.forEach((p, i) => cells.push({ p, x: (i % 16) * CELL, y: Math.floor(i / 16) * SIT, h: SIT }));
STANDING.forEach((p, i) => cells.push({ p, x: (i % 16) * CELL, y: 3 * SIT + Math.floor(i / 16) * STAND, h: STAND }));
const jobs = cells.map(({ p, x, y, h }) => {
  const small = p.small ?? 1;
  return { ...person(p), cell: [x, y, CELL, h], frame: [-0.55, Y0, 0.55, Y0 + h / SCALE].map(v => v / small), feet: p.small ? 1 : 0 };
});

const browser = await playwright.chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage();
const only = process.argv[2] === '--only' ? process.argv[3].split(',').map(Number) : null;
const files = await page.evaluate(async ({ W, H, VERTEX, FRAGMENT, jobs, only }) => {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { antialias: false });
  const compile = (type, source) => { const s = gl.createShader(type); gl.shaderSource(s, source); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX)); gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program); if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.bindAttribLocation(program, 0, 'at'); gl.vertexAttribPointer(gl.getAttribLocation(program, 'at'), 2, gl.FLOAT, false, 0, 0);
  const at = name => gl.getUniformLocation(program, name);
  const print = document.createElement('canvas'); print.width = 128; print.height = 96;
  const c = print.getContext('2d'), texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  gl.uniform1i(at('uPrint'), 0);
  // Both pictures at once, into two textures.
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
  const targets = [gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1];
  for (const target of targets) {
    const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, W, H); gl.framebufferTexture2D(gl.FRAMEBUFFER, target, gl.TEXTURE_2D, t, 0);
  }
  gl.activeTexture(gl.TEXTURE0); gl.drawBuffers(targets); gl.viewport(0, 0, W, H);
  gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.enable(gl.SCISSOR_TEST);
  for (const [i, j] of jobs.entries()) {
    if (only && !only.includes(i)) continue;
    gl.scissor(...j.cell); gl.uniform4fv(at('uCell'), j.cell); gl.uniform4fv(at('uFrame'), j.frame);
    gl.uniformMatrix3fv(at('uChest'), false, j.chest); gl.uniform3fv(at('uPelvis'), j.pelvis);
    gl.uniformMatrix3fv(at('uHead'), false, j.head); gl.uniform3fv(at('uHeadAt'), j.headAt);
    gl.uniform3fv(at('uArm'), j.arms.flat()); gl.uniform3fv(at('uLeg'), j.legs.flat());
    gl.uniform4fv(at('uBuild'), j.build); gl.uniform4fv(at('uCloth'), j.cloth); gl.uniform4fv(at('uHair'), j.hair); gl.uniform4fv(at('uProp'), j.prop);
    c.fillStyle = '#000'; c.fillRect(0, 0, 128, 96); c.fillStyle = '#fff'; c.font = '900 104px "Arial Black", "DejaVu Sans", Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.save(); c.translate(64, 52); c.scale(j.print.length > 1 ? 0.78 : 1, 1); c.fillText(j.print, 0, 0); c.restore();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, print); gl.uniform1f(at('uPrintOn'), j.print ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3); gl.finish();
    await new Promise(r => setTimeout(r, 0));
  }
  const out = [];
  for (const target of targets) {
    const pixels = new Uint8Array(W * H * 4), flat = document.createElement('canvas'); flat.width = W; flat.height = H;
    gl.readBuffer(target); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    const image = new ImageData(W, H);
    for (let y = 0; y < H; y++) image.data.set(pixels.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4);
    flat.getContext('2d').putImageData(image, 0, 0);
    const blob = await new Promise(r => flat.toBlob(r, 'image/png'));
    out.push(btoa(Array.from(new Uint8Array(await blob.arrayBuffer()), b => String.fromCharCode(b)).join('')));
  }
  return out;
}, { W, H, VERTEX, FRAGMENT, jobs, only });
await browser.close();
const dir = new URL(only ? '../test-results/' : '../dist/art/', import.meta.url);
await mkdir(dir, { recursive: true });
for (const [i, name] of ['crowd-weights.png', 'crowd-form.png'].entries()) {
  const bytes = Buffer.from(files[i], 'base64');
  await writeFile(new URL(name, dir), bytes);
  console.log(name, Math.round(bytes.length / 1024) + ' kB');
}

// The small picture, from the two large ones.
const [weights, form] = await Promise.all(['crowd-weights.png', 'crowd-form.png'].map(async name => decodePng(await readFile(new URL(name, dir)))));
const N = 4, far = new Uint8Array(W / N * (H / N) * 4);
for (let y = 0; y < H / N; y++) {
  for (let x = 0; x < W / N; x++) {
    const sum = [0, 0, 0, 0];
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const at = (y * N + j) * W + x * N + i, a = at * weights.channels, b = at * form.channels;
      const shirt = weights.data[a], skin = weights.data[a + 1], third = weights.data[a + 2], accent = form.data[b + 2], cover = Math.min(255, shirt + skin + third + accent);
      const shade = form.data[b] / Math.max(cover, 1);
      sum[0] += (shirt + accent) * shade; sum[1] += skin * shade; sum[2] += third * shade; sum[3] += cover;
    }
    far.set(sum.map(v => Math.min(255, Math.round(v / (N * N)))), (y * W / N + x) * 4);
  }
}
const small = encodePng(W / N, H / N, 4, far);
await writeFile(new URL('crowd-far.png', dir), small);
console.log('crowd-far.png', Math.round(small.length / 1024) + ' kB');
