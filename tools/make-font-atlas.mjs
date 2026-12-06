#!/usr/bin/env node
/**
 * Build the CP437 8x12 glyph atlas from assets/fonts/cp437-8x12.bdf.
 *
 *   npm run atlas            write the atlas PNG and descriptor
 *   npm run atlas -- --check regenerate in memory and fail if the committed
 *                            descriptor no longer matches the BDF
 *
 * Output: a 16x16 grid of 8x12 cells (128x192 px), RGBA, white glyphs on a
 * transparent background, glyph index = CP437 byte value. No dependencies: the
 * PNG is encoded here with node:zlib.
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, gunzipSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const PNG_PATH = join(ROOT, 'assets/fonts/cp437-8x12.atlas.png');
const JSON_PATH = join(ROOT, 'assets/fonts/cp437-8x12.atlas.json');

const GLYPH_W = 8;
const GLYPH_H = 12;
const COLUMNS = 16;
const ROWS = 16;
const GLYPH_COUNT = COLUMNS * ROWS;

// --- BDF -------------------------------------------------------------------

/**
 * Parse a BDF font into CP437 code -> bitmap rows.
 *
 * @param {string} text the whole BDF file, plain or already gunzipped.
 * @returns {Map<number, string[]>} encoding -> one hex byte string per pixel row.
 * @throws {Error} when a glyph ends without ENCODING/BITMAP, or a bitmap row is not one or two hex digits.
 */
function parseBdf(text) {
  const glyphs = new Map();
  /** @type {number | null} */
  let encoding = null;
  /** @type {string[] | null} */
  let bitmap = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('ENCODING ')) {
      encoding = Number.parseInt(line.slice('ENCODING '.length), 10);
    } else if (line === 'BITMAP') {
      bitmap = [];
    } else if (line === 'ENDCHAR') {
      if (encoding === null || bitmap === null) {
        throw new Error('malformed BDF: glyph ended without ENCODING/BITMAP');
      }
      glyphs.set(encoding, bitmap);
      encoding = null;
      bitmap = null;
    } else if (bitmap !== null) {
      if (!/^[0-9a-fA-F]{1,2}$/.test(line)) {
        throw new Error(`unexpected BDF bitmap row: ${JSON.stringify(line)}`);
      }
      bitmap.push(line);
    }
  }

  return glyphs;
}

/**
 * Expand one glyph's hex rows into pixel booleans, most significant bit first.
 *
 * @param {string[]} hexRows the glyph's bitmap rows, one hex byte each.
 * @param {number} index the CP437 code, used only in error messages.
 * @returns {boolean[][]} 12 rows of 8 columns; true is ink.
 * @throws {Error} when the glyph does not have exactly 12 rows.
 */
function glyphPixels(hexRows, index) {
  if (hexRows.length !== GLYPH_H) {
    throw new Error(
      `glyph ${index}: expected ${GLYPH_H} bitmap rows, found ${hexRows.length}`,
    );
  }
  const rows = [];
  for (const hex of hexRows) {
    const value = Number.parseInt(hex, 16);
    const row = [];
    for (let x = 0; x < GLYPH_W; x += 1) {
      row.push(((value >> (GLYPH_W - 1 - x)) & 1) === 1);
    }
    rows.push(row);
  }
  return rows;
}

// --- atlas -----------------------------------------------------------------

/**
 * Paint every glyph into the 16x16 atlas buffer, white on transparent.
 *
 * @param {Map<number, string[]>} glyphs CP437 code -> hex bitmap rows.
 * @returns {{ width: number, height: number, pixels: Buffer }} RGBA pixels, row-major.
 * @throws {Error} when the font has fewer than 256 glyphs or is missing one.
 */
function buildAtlas(glyphs) {
  if (glyphs.size < GLYPH_COUNT) {
    throw new Error(`BDF has ${glyphs.size} glyphs, expected ${GLYPH_COUNT}`);
  }

  const width = COLUMNS * GLYPH_W;
  const height = ROWS * GLYPH_H;
  const pixels = Buffer.alloc(width * height * 4); // transparent black

  for (let index = 0; index < GLYPH_COUNT; index += 1) {
    const rows = glyphs.get(index);
    if (!rows) throw new Error(`BDF is missing glyph ${index}`);
    const bits = glyphPixels(rows, index);
    const originX = (index % COLUMNS) * GLYPH_W;
    const originY = Math.floor(index / COLUMNS) * GLYPH_H;

    for (let y = 0; y < GLYPH_H; y += 1) {
      const row = bits[y] ?? [];
      for (let x = 0; x < GLYPH_W; x += 1) {
        if (!row[x]) continue;
        const offset = ((originY + y) * width + (originX + x)) * 4;
        pixels[offset] = 255;
        pixels[offset + 1] = 255;
        pixels[offset + 2] = 255;
        pixels[offset + 3] = 255;
      }
    }
  }

  return { width, height, pixels };
}

// --- PNG -------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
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
  let c = 0xffffffff;
  for (const byte of buffer) {
    c = /** @type {number} */ (CRC_TABLE[(c ^ byte) & 0xff]) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * One PNG chunk: length, type, data and CRC.
 *
 * @param {string} type the four ASCII letters, e.g. 'IHDR'.
 * @param {Buffer} data the chunk body.
 * @returns {Buffer} the encoded chunk.
 */
function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const name = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, crc]);
}

/**
 * Encode the atlas as a truecolour-with-alpha PNG, unfiltered.
 *
 * @param {{ width: number, height: number, pixels: Buffer }} atlas the RGBA buffer to encode.
 * @returns {Buffer} the complete PNG file.
 */
function encodePng({ width, height, pixels }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: truecolour with alpha
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0; // filter type: none
    pixels.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- descriptor ------------------------------------------------------------

/**
 * The committed JSON sidecar: metrics, provenance and a hash of the pixels.
 *
 * @typedef {object} AtlasDescriptorJson
 * @property {string} name
 * @property {string} family
 * @property {string} source
 * @property {string} upstream
 * @property {string} generator
 * @property {string} encoding
 * @property {{ width: number, height: number, advance: number, baseline: number }} glyph
 * @property {{ file: string, columns: number, rows: number, width: number, height: number, format: string }} atlas
 * @property {{ glyph: string, background: string }} color
 * @property {string} pixelsSha256
 */

/**
 * The committed JSON sidecar: metrics, provenance and a hash of the pixels.
 *
 * @param {{ width: number, height: number, pixels: Buffer }} atlas the generated atlas.
 * @param {string} source repository path of the BDF the atlas came from.
 * @returns {AtlasDescriptorJson} the descriptor written to cp437-8x12.atlas.json.
 */
function buildDescriptor({ width, height, pixels }, source) {
  return {
    name: 'cp437-8x12',
    family: 'CP437 8x12 (unix4lyfe)',
    source,
    upstream: 'https://unix4lyfe.org/cp437/',
    generator: 'tools/make-font-atlas.mjs',
    encoding: 'Code Page 437, glyph index = byte value 0-255',
    glyph: { width: GLYPH_W, height: GLYPH_H, advance: GLYPH_W, baseline: GLYPH_H },
    atlas: {
      file: 'cp437-8x12.atlas.png',
      columns: COLUMNS,
      rows: ROWS,
      width,
      height,
      format: 'rgba8',
    },
    color: { glyph: 'white', background: 'transparent' },
    pixelsSha256: createHash('sha256').update(pixels).digest('hex'),
  };
}

/**
 * Read a PNG's IHDR and check it is the 8-bit RGBA atlas expected.
 *
 * @param {Buffer} buffer the PNG file.
 * @param {{ width: number, height: number }} expected the atlas size.
 * @returns {void}
 * @throws {Error} when the signature, the size or the pixel format is wrong.
 */
function checkPngHeader(buffer, expected) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!buffer.subarray(0, 8).equals(signature)) {
    throw new Error('atlas PNG is not a PNG file');
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  const bitDepth = buffer[24];
  const colorType = buffer[25];
  if (width !== expected.width || height !== expected.height) {
    throw new Error(`atlas is ${width}x${height}, expected ${expected.width}x${expected.height}`);
  }
  if (bitDepth !== 8 || colorType !== 6) {
    throw new Error(`atlas is bit depth ${bitDepth}/colour type ${colorType}, expected 8/6`);
  }
}

// --- main ------------------------------------------------------------------

/**
 * True for the error a read throws when the file is simply not there, so the
 * next candidate can be tried instead of failing.
 *
 * @param {unknown} error whatever the read threw
 * @returns {boolean} whether the file was missing
 */
function isMissingFile(error) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

/**
 * Read the vendored BDF, plain or gzipped, whichever is present.
 *
 * @returns {Promise<{ text: string, source: string }>} the font source and the path it came from.
 * @throws {Error} when neither file exists, or a read fails for another reason.
 */
async function readFont() {
  for (const name of ['cp437-8x12.bdf', 'cp437-8x12.bdf.gz']) {
    const path = join(ROOT, 'assets/fonts', name);
    try {
      let data = await readFile(path);
      if (name.endsWith('.gz')) data = gunzipSync(data);
      return { text: data.toString('utf8'), source: `assets/fonts/${name}` };
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }
  }
  throw new Error('neither assets/fonts/cp437-8x12.bdf nor cp437-8x12.bdf.gz exists');
}

const checkMode = process.argv.includes('--check');

const font = await readFont();
const glyphs = parseBdf(font.text);
const atlas = buildAtlas(glyphs);
const descriptor = buildDescriptor(atlas, font.source);
const png = encodePng(atlas);

if (checkMode) {
  const problems = [];

  let existingDescriptor = null;
  try {
    existingDescriptor = JSON.parse(await readFile(JSON_PATH, 'utf8'));
  } catch {
    problems.push(`missing or unreadable ${JSON_PATH}`);
  }

  if (existingDescriptor) {
    for (const [key, value] of Object.entries(descriptor)) {
      if (JSON.stringify(existingDescriptor[key]) !== JSON.stringify(value)) {
        problems.push(`descriptor field "${key}" does not match the BDF`);
      }
    }
  }

  // The image itself is generated on demand and in CI, so it is not committed;
  // check it only when a local copy is present.
  try {
    checkPngHeader(await readFile(PNG_PATH), atlas);
  } catch (error) {
    if (!isMissingFile(error)) problems.push(error instanceof Error ? error.message : String(error));
  }

  if (problems.length > 0) {
    console.error('atlas check failed:');
    for (const problem of problems) console.error(`  - ${problem}`);
    console.error('run "npm run atlas" to regenerate');
    process.exit(1);
  }

  console.log(
    `atlas check ok: ${GLYPH_COUNT} glyphs, ${atlas.width}x${atlas.height}, sha256 ${descriptor.pixelsSha256.slice(0, 12)}…`,
  );
} else {
  await writeFile(PNG_PATH, png);
  await writeFile(JSON_PATH, `${JSON.stringify(descriptor, null, 2)}\n`);
  console.log(
    `wrote ${PNG_PATH} (${png.length} bytes) and ${JSON_PATH} — ${GLYPH_COUNT} glyphs in a ${COLUMNS}x${ROWS} grid`,
  );
}
