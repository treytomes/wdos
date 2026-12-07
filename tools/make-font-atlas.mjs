#!/usr/bin/env node
/**
 * Build the CP437 8x12 glyph atlas from assets/fonts/oem437_12.png.
 *
 *   npm run atlas            write the atlas PNG and descriptor
 *   npm run atlas -- --check regenerate in memory and fail if the committed
 *                            descriptor no longer matches the sheet
 *
 * Output: a 16x16 grid of 8x12 cells (128x192 px), RGBA, white glyphs on a
 * transparent background, glyph index = CP437 byte value. No dependencies: the
 * sheet is decoded and the PNG encoded with node:zlib.
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

import { GLYPH_COUNT, readGlyphSheet } from './glyph-sheet.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const PNG_PATH = join(ROOT, 'assets/fonts/cp437-8x12.atlas.png');
const JSON_PATH = join(ROOT, 'assets/fonts/cp437-8x12.atlas.json');
const SHEET_PATH = join(ROOT, 'assets/fonts/oem437_12.png');

const GLYPH_W = 8;
const GLYPH_H = 12;
const COLUMNS = 16;
const ROWS = 16;

// --- atlas -----------------------------------------------------------------

/**
 * Paint every glyph of the sheet into the 16x16 atlas buffer, white on
 * transparent.
 *
 * @param {import('./glyph-sheet.mjs').GlyphSheet} sheet the decoded sheet.
 * @returns {{ width: number, height: number, pixels: Buffer }} RGBA pixels, row-major.
 * @throws {Error} when the sheet is not a 16x16 grid of 8x12 cells.
 */
function buildAtlas(sheet) {
  if (sheet.columns !== COLUMNS || sheet.rows !== ROWS) {
    throw new Error(`sheet is a ${sheet.columns}x${sheet.rows} grid, expected ${COLUMNS}x${ROWS}`);
  }
  if (sheet.glyphWidth !== GLYPH_W || sheet.glyphHeight !== GLYPH_H) {
    throw new Error(
      `sheet cells are ${sheet.glyphWidth}x${sheet.glyphHeight}, expected ${GLYPH_W}x${GLYPH_H}`,
    );
  }

  const width = COLUMNS * GLYPH_W;
  const height = ROWS * GLYPH_H;
  const pixels = Buffer.alloc(width * height * 4); // transparent black

  for (let index = 0; index < GLYPH_COUNT; index += 1) {
    const bitmap = sheet.glyphs[index];
    if (!bitmap) throw new Error(`sheet is missing glyph ${index}`);
    const originX = (index % COLUMNS) * GLYPH_W;
    const originY = Math.floor(index / COLUMNS) * GLYPH_H;

    for (let y = 0; y < GLYPH_H; y += 1) {
      const row = bitmap[y] ?? [];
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
 * @property {string} origin
 * @property {string} licence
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
 * @param {string} source repository path of the sheet the atlas came from.
 * @returns {AtlasDescriptorJson} the descriptor written to cp437-8x12.atlas.json.
 */
function buildDescriptor({ width, height, pixels }, source) {
  return {
    name: 'cp437-8x12',
    family: 'CP437 8x12 (oem437 sheet)',
    source,
    origin: 'project glyph sheet: 16x16 cells of 8x12, ink on a transparent background',
    licence: 'owned by the project; no third-party terms',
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
 * caller can report it as a missing asset rather than a crash.
 *
 * @param {unknown} error whatever the read threw
 * @returns {boolean} whether the file was missing
 */
function isMissingFile(error) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

/**
 * Read the vendored sheet.
 *
 * @returns {Promise<import('./glyph-sheet.mjs').GlyphSheet>} the decoded sheet.
 * @throws {Error} when assets/fonts/oem437_12.png is missing.
 */
async function readSheet() {
  try {
    return readGlyphSheet(await readFile(SHEET_PATH));
  } catch (error) {
    if (isMissingFile(error)) {
      throw new Error('assets/fonts/oem437_12.png is missing');
    }
    throw error;
  }
}

const checkMode = process.argv.includes('--check');

const sheet = await readSheet();
const atlas = buildAtlas(sheet);
const descriptor = buildDescriptor(atlas, 'assets/fonts/oem437_12.png');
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
        problems.push(`descriptor field "${key}" does not match the sheet`);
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
