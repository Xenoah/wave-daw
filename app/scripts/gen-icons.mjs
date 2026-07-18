// Generates PWA PNG icons (192/512) without external deps: raw RGBA -> PNG via zlib.
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
  }
  let c = ~0;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(8 + data.length + 4);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4);
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])), 8 + data.length);
  return out;
}

function encodePng(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function drawIcon(size) {
  const px = Buffer.alloc(size * size * 4);
  const set = (x, y, r, g, b, a = 255) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a;
  };
  // background rounded rect
  const rad = size * 0.18;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = Math.max(rad - x, x - (size - rad), 0);
    const dy = Math.max(rad - y, y - (size - rad), 0);
    if (Math.hypot(dx, dy) <= rad) set(x, y, 23, 25, 31);
  }
  // waveform polyline
  const ptsN = [[0.12, 0.5], [0.22, 0.5], [0.28, 0.28], [0.38, 0.72], [0.47, 0.38], [0.56, 0.62], [0.65, 0.44], [0.75, 0.53], [0.88, 0.53]];
  const th = Math.max(2, size * 0.045);
  for (let i = 0; i < ptsN.length - 1; i++) {
    const [x0, y0] = ptsN[i].map(v => v * size);
    const [x1, y1] = ptsN[i + 1].map(v => v * size);
    const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0));
    for (let s = 0; s <= steps; s++) {
      const x = x0 + ((x1 - x0) * s) / steps;
      const y = y0 + ((y1 - y0) * s) / steps;
      for (let oy = -th; oy <= th; oy++) for (let ox = -th; ox <= th; ox++) {
        if (ox * ox + oy * oy <= th * th) set(Math.round(x + ox), Math.round(y + oy), 79, 156, 240);
      }
    }
  }
  return encodePng(size, size, px);
}

for (const size of [192, 512]) {
  writeFileSync(join(here, '..', 'public', `icon-${size}.png`), drawIcon(size));
  console.log(`icon-${size}.png written`);
}
