// 生成程序图标：像素风「方块头 + 画笔」，导出多尺寸 .ico（16/24/32/48/64/128/256）。
// 直接按像素网格绘制，不依赖任何第三方库。
//   node tools/make-icon.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

// 项目路径含中文，必须用 fileURLToPath 解码，不能直接读 URL.pathname
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** 16×16 的调色板图，值是颜色或 null（透明）。 */
const PALETTE = {
  bg: '#1e2128',
  bgEdge: '#2b303a',
  skin: '#5b9e37',
  skinTop: '#79c24a',
  skinBot: '#3f7326',
  eye: '#16181d',
  brush: '#e0e4ea',
  brushDark: '#c3c9d4',
  handle: '#8a5a2b',
  paint: '#7cb342',
  trim: '#4f8ef7',
};

const W = 16;

/** 用矩形块拼出图案：每项 [x, y, w, h, colorKey]。 */
const SHAPES = [
  // 圆角底板
  [0, 1, W, 14, 'bg'],
  [1, 0, 14, 16, 'bg'],
  [0, 0, 1, 1, null], [15, 0, 1, 1, null], [0, 15, 1, 1, null], [15, 15, 1, 1, null],
  [0, 1, 1, 1, null], [15, 1, 1, 1, null], [0, 14, 1, 1, null], [15, 14, 1, 1, null],

  // 方块头（绿）
  [2, 2, 10, 10, 'skin'],
  [2, 2, 10, 2, 'skinTop'],
  [2, 10, 10, 2, 'skinBot'],
  // 眼睛
  [4, 5, 2, 3, 'eye'],
  [8, 5, 2, 3, 'eye'],
  // 嘴
  [5, 9, 4, 1, 'eye'],

  // 斜置画笔：笔杆 + 笔尖 + 一滴颜料
  [10, 10, 2, 2, 'brush'],
  [11, 11, 2, 2, 'brushDark'],
  [12, 12, 2, 2, 'handle'],
  [13, 13, 2, 2, 'paint'],
  [14, 14, 1, 1, 'trim'],
];

/** 生成 16×16 的 RGBA 像素表。 */
function raster16() {
  const px = new Array(W * W).fill(null);
  for (const [x, y, w, h, key] of SHAPES) {
    if (!key) {
      for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) px[(y + dy) * W + (x + dx)] = null;
      continue;
    }
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        const gx = x + dx;
        const gy = y + dy;
        if (gx < 0 || gy < 0 || gx >= W || gy >= W) continue;
        px[gy * W + gx] = PALETTE[key];
      }
    }
  }
  return px;
}

const hex = (h) => [
  parseInt(h.slice(1, 3), 16),
  parseInt(h.slice(3, 5), 16),
  parseInt(h.slice(5, 7), 16),
];

/** 最近邻放大到 size×size，返回 RGBA Buffer（自上而下）。 */
function scale(px, size) {
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sx = Math.min(W - 1, Math.floor((x * W) / size));
      const sy = Math.min(W - 1, Math.floor((y * W) / size));
      const c = px[sy * W + sx];
      const o = (y * size + x) * 4;
      if (!c) {
        out[o + 3] = 0;
        continue;
      }
      const [r, g, b] = hex(c);
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
      out[o + 3] = 255;
    }
  }
  return out;
}

/** RGBA（自上而下）→ PNG 文件字节。 */
function png(size, rgba) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // RGBA
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

let CRC_TABLE = null;
function crc32(buf) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c;
    }
  }
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return c ^ -1;
}

/** 32 位 DIB（ICO 内嵌格式：BITMAPINFOHEADER + BGRA 自下而上 + AND 掩码）。 */
function dib(size, rgba) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8); // 高度含掩码，按规范写两倍
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(0, 16);
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    const srcY = size - 1 - y; // DIB 自下而上
    for (let x = 0; x < size; x++) {
      const s = (srcY * size + x) * 4;
      const d = (y * size + x) * 4;
      pixels[d] = rgba[s + 2];     // B
      pixels[d + 1] = rgba[s + 1]; // G
      pixels[d + 2] = rgba[s];     // R
      pixels[d + 3] = rgba[s + 3]; // A
    }
  }
  // AND 掩码：1 位/像素，行按 4 字节对齐，全 0 表示由 alpha 决定
  const maskStride = (((size + 31) >> 5) << 2);
  const mask = Buffer.alloc(maskStride * size);
  return Buffer.concat([header, pixels, mask]);
}

const px = raster16();
const SIZES = [16, 24, 32, 48, 64, 128, 256];

const images = SIZES.map((size) => {
  const rgba = scale(px, size);
  return { size, png: png(size, rgba), dib: dib(size, rgba) };
});

// ICO 目录
const count = images.length;
const dir = Buffer.alloc(6 + 16 * count);
dir.writeUInt16LE(0, 0);
dir.writeUInt16LE(1, 2); // type = icon
dir.writeUInt16LE(count, 4);

// 256 用 PNG 存储更省，其余用 DIB
const payloads = images.map((im) => (im.size >= 256 ? im.png : im.dib));
let offset = dir.length;
images.forEach((im, i) => {
  const p = 6 + i * 16;
  dir[p] = im.size >= 256 ? 0 : im.size;
  dir[p + 1] = im.size >= 256 ? 0 : im.size;
  dir[p + 2] = 0;
  dir[p + 3] = 0;
  dir.writeUInt16LE(1, p + 4);
  dir.writeUInt16LE(32, p + 6);
  dir.writeUInt32LE(payloads[i].length, p + 8);
  dir.writeUInt32LE(offset, p + 12);
  offset += payloads[i].length;
});

mkdirSync(join(ROOT, 'assets'), { recursive: true });
const icoPath = join(ROOT, 'assets', 'app.ico');
writeFileSync(icoPath, Buffer.concat([dir, ...payloads]));
console.log(`已生成 ${icoPath}（${SIZES.join('/')}，${(Buffer.concat([dir, ...payloads]).length / 1024).toFixed(1)} KB）`);

// 同时刷新网页用的 svg / 预览 png
const svgRows = [];
for (let y = 0; y < W; y++) {
  for (let x = 0; x < W; x++) {
    const c = px[y * W + x];
    if (!c) continue;
    svgRows.push(`<rect x="${x}" y="${y}" width="1" height="1" fill="${c}"/>`);
  }
}
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 16 16" shape-rendering="crispEdges">
${svgRows.join('\n')}
</svg>
`;
writeFileSync(join(ROOT, 'web', 'icon.svg'), svg);
console.log('已刷新 web/icon.svg');
writeFileSync(join(ROOT, 'data', 'icon-preview.png'), png(256, scale(px, 256)));
console.log('已输出 data/icon-preview.png（256×256 预览）');
