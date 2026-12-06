#!/usr/bin/env node
/**
 * The installed-app icons: a 16x16 pixel-art grid scaled up and encoded as an
 * indexed PNG by hand, so `npm run icons` rebuilds them byte for byte with no
 * canvas and no image library, the same way `npm run atlas` owns the font atlas.
 *
 * `npm run icons -- --check` fails if the committed PNGs drift from the grid
 * here; the pacing checks run that comparison too.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** '.' is the background; the rest are the console's own colours. */
/** @type {Record<'.' | 'c' | 'g' | 'y', [number, number, number]>} */
const COLORS = {
  '.': [0x00, 0x00, 0x00],
  c: [0x6f, 0xd3, 0xe0],
  g: [0x9f, 0xe0, 0x8a],
  y: [0xff, 0xd4, 0x79],
};

/** Four colours, two bits each: the PNG palette and the index each letter uses. */
const PALETTE = [COLORS['.'], COLORS.c, COLORS.g, COLORS.y];
/** @type {Record<string, number>} */
const INDEX = { '.': 0, c: 1, g: 2, y: 3 };

/** The screen: a cyan frame, a green prompt chevron and an amber cursor block. */
const SCREEN = [
  '................',
  '................',
  '..cccccccccccc..',
  '..c..........c..',
  '..c..........c..',
  '..c....g.....c..',
  '..c.....g....c..',
  '..c......g...c..',
  '..c.....g....c..',
  '..c....g.....c..',
  '..c..........c..',
  '..c....yyyy..c..',
  '..c..........c..',
  '..cccccccccccc..',
  '................',
  '................',
];

/**
 * A launcher may crop a maskable icon to any shape, so that variant drops the
 * frame and keeps the prompt and cursor inside the middle 80% safe zone.
 */
const MASKABLE = [
  '................',
  '................',
  '................',
  '................',
  '......g.........',
  '.......g........',
  '........g.......',
  '.......g........',
  '......g.........',
  '................',
  '.....yyyyy......',
  '................',
  '................',
  '................',
  '................',
  '................',
];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

/**
 * CRC-32 of a PNG chunk, as the PNG spec defines it.
 *
 * @param {Buffer} buffer the chunk type and data.
 * @returns {number} the unsigned 32-bit checksum.
 */
function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) {
    value = /** @type {number} */ (CRC_TABLE[(value ^ byte) & 0xff]) ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

/**
 * One PNG chunk: length, type, data and CRC.
 *
 * @param {string} type the four ASCII letters, e.g. 'IHDR'.
 * @param {Buffer} data the chunk body.
 * @returns {Buffer} the encoded chunk.
 */
function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/**
 * A 2-bit indexed PNG with no filtering: four palette entries, four pixels a
 * byte, most significant first. Flat art like this compresses to under a
 * kilobyte even at 512 px.
 *
 * @param {number} size the image is size x size pixels.
 * @param {Uint8Array} indices one palette index per pixel, row-major.
 * @returns {Buffer} the complete PNG file.
 */
function png(size, indices) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 2; // bits per pixel: four palette entries
  header[9] = 3; // colour type: indexed
  header[10] = 0; // deflate
  header[11] = 0; // adaptive filtering
  header[12] = 0; // not interlaced

  const stride = size / 4;
  const raw = Buffer.alloc(size * (stride + 1));
  for (let y = 0; y < size; y += 1) {
    const row = y * (stride + 1);
    raw[row] = 0; // filter type: none
    for (let x = 0; x < size; x += 4) {
      let packed = 0;
      for (let pixel = 0; pixel < 4; pixel += 1) {
        packed = (packed << 2) | (indices[y * size + x + pixel] ?? 0);
      }
      raw[row + 1 + x / 4] = packed;
    }
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('PLTE', Buffer.from(PALETTE.flat())),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Scale the 16x16 grid to `size` pixels, nearest neighbour, as palette indices.
 *
 * @param {string[]} art 16 rows of 16 palette letters.
 * @param {number} size the output is size x size pixels.
 * @returns {Buffer} the encoded PNG.
 */
function rasterize(art, size) {
  const grid = art.length;
  const indices = new Uint8Array(size * size);

  for (let y = 0; y < size; y += 1) {
    const row = art[Math.floor((y * grid) / size)] ?? '';
    for (let x = 0; x < size; x += 1) {
      const letter = row[Math.floor((x * grid) / size)] ?? '.';
      indices[y * size + x] = INDEX[letter] ?? 0;
    }
  }

  return png(size, indices);
}

/**
 * Every icon the manifest declares: its site path, its size and its bytes.
 *
 * @returns {{ path: string, size: number, data: Buffer }[]} one entry per icon, paths relative to public/.
 */
export function iconFiles() {
  return [
    { path: 'icons/icon-192.png', size: 192, data: rasterize(SCREEN, 192) },
    { path: 'icons/icon-512.png', size: 512, data: rasterize(SCREEN, 512) },
    { path: 'icons/icon-maskable-512.png', size: 512, data: rasterize(MASKABLE, 512) },
  ];
}

/**
 * Write the icons, or with `--check` compare the committed ones without writing.
 *
 * @returns {Promise<void>}
 */
async function main() {
  const files = iconFiles();

  if (process.argv.includes('--check')) {
    let stale = 0;
    for (const file of files) {
      const committed = await readFile(join(ROOT, 'public', file.path)).catch(() => null);
      if (!committed || !committed.equals(file.data)) {
        console.error(`icons: public/${file.path} does not match tools/make-icons.mjs`);
        stale += 1;
      }
    }
    if (stale > 0) {
      console.error(`icons: ${stale} of ${files.length} differ; run npm run icons`);
      process.exitCode = 1;
      return;
    }
    console.log(`icons: ${files.length} committed icons match the art grid`);
    return;
  }

  for (const file of files) {
    const target = join(ROOT, 'public', file.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.data);
    console.log(`icons: wrote public/${file.path} (${file.size}x${file.size})`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`icons: ${error.message}`);
    process.exitCode = 1;
  });
}
