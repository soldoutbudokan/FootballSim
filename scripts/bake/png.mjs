import { deflateSync, inflateSync } from 'node:zlib';

// PNG files, eight bits a channel: just what the bakes write and the tests read.

const TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = bytes => { let c = 0xffffffff; for (const b of bytes) c = TABLE[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, body) {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0); out.write(type, 4, 'ascii'); body.copy(out, 8);
  out.writeUInt32BE(crc(out.subarray(4, 8 + body.length)), 8 + body.length);
  return out;
}
const paeth = (a, b, c) => { const p = a + b - c, x = Math.abs(p - a), y = Math.abs(p - b), z = Math.abs(p - c); return x <= y && x <= z ? a : y <= z ? b : c; };

// `data`: width * height * channels bytes, top row first; channels 1, 3 or 4.
export function encodePng(width, height, channels, data) {
  const stride = width * channels, raw = Buffer.alloc((stride + 1) * height), line = [0, 1, 2, 4].map(() => Buffer.alloc(stride));
  for (let y = 0; y < height; y++) {
    // The filter whose bytes are smallest, row by row.
    let best = 0, least = Infinity;
    [0, 1, 2, 4].forEach((filter, k) => {
      let sum = 0;
      for (let x = 0; x < stride; x++) {
        const at = y * stride + x, a = x >= channels ? data[at - channels] : 0, b = y ? data[at - stride] : 0, c = y && x >= channels ? data[at - stride - channels] : 0;
        const v = (data[at] - (filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : paeth(a, b, c))) & 255;
        line[k][x] = v; sum += v < 128 ? v : 256 - v;
      }
      if (sum < least) { least = sum; best = k; }
    });
    raw[y * (stride + 1)] = [0, 1, 2, 4][best];
    line[best].copy(raw, y * (stride + 1) + 1);
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = { 1: 0, 3: 2, 4: 6 }[channels];
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// { width, height, channels, data } of a PNG with eight bits a channel.
export function decodePng(file) {
  let at = 8, width = 0, height = 0, channels = 0;
  const parts = [];
  while (at < file.length) {
    const length = file.readUInt32BE(at), type = file.toString('ascii', at + 4, at + 8), body = file.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[body[9]]; if (body[8] !== 8 || !channels) throw new Error('Not an eight-bit PNG'); }
    if (type === 'IDAT') parts.push(body);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(parts)), stride = width * channels, data = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const o = y * stride + x, a = x >= channels ? data[o - channels] : 0, b = y ? data[o - stride] : 0, c = y && x >= channels ? data[o - stride - channels] : 0;
      data[o] = raw[y * (stride + 1) + 1 + x] + (filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : paeth(a, b, c));
    }
  }
  return { width, height, channels, data };
}
