/**
 * Reading the vendored OEM 437 glyph sheet.
 *
 * The font source is a plain PNG: a grid of 8x12 cells, one cell per code page
 * 437 byte, index 0 transparent and the ink opaque. `tools/make-font-atlas.mjs`
 * turns it into the atlas the display consumes, and `tools/paces-glyphs.mjs`
 * compares that atlas with the sheet's own bitmaps, so both need the same
 * decoder — this one, which needs no dependencies: `node:zlib` inflates the
 * image data and the filters are undone here.
 */

import { inflateSync } from 'node:zlib';

/** The PNG signature every file starts with. */
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Bytes per pixel for each PNG colour type at bit depth 8. */
const CHANNELS = new Map([
  [0, 1], // greyscale
  [2, 3], // truecolour
  [3, 1], // indexed
  [4, 2], // greyscale with alpha
  [6, 4], // truecolour with alpha
]);

/**
 * A decoded image: 8-bit RGBA pixels, row-major, four bytes each.
 *
 * @typedef {object} Image
 * @property {number} width the image width in pixels
 * @property {number} height the image height in pixels
 * @property {Buffer} rgba the pixels, `width * height * 4` bytes
 */

/**
 * One PNG chunk as the file stores it.
 *
 * @typedef {object} Chunk
 * @property {string} type the four ASCII letters, e.g. `IHDR`
 * @property {Buffer} data the chunk body
 */

/**
 * Split a PNG into its chunks, checking the signature.
 *
 * @param {Uint8Array} bytes the PNG file
 * @returns {Chunk[]} every chunk between the signature and `IEND`
 * @throws {Error} when the signature is missing or a chunk runs past the file
 */
function readChunks(bytes) {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!buffer.subarray(0, 8).equals(SIGNATURE)) {
    throw new Error('glyph sheet: not a PNG file');
  }

  /** @type {Chunk[]} */
  const chunks = [];
  let offset = 8;
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > buffer.length) throw new Error('glyph sheet: truncated PNG chunk');
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    chunks.push({ type, data: buffer.subarray(offset + 8, offset + 8 + length) });
    offset = end;
    if (type === 'IEND') break;
  }
  return chunks;
}

/**
 * Undo one scanline's filter in place.
 *
 * @param {number} filter the filter type, 0-4
 * @param {Buffer} line the filtered scanline, at its place in `raw`
 * @param {number} at the offset of `line` in `raw`
 * @param {number} stride the scanline length in bytes
 * @param {number} bpp bytes per pixel
 * @param {Buffer} raw the whole unfiltered-so-far image data
 * @returns {void}
 * @throws {Error} on a filter type PNG does not define
 */
function unfilterLine(filter, line, at, stride, bpp, raw) {
  for (let x = 0; x < stride; x += 1) {
    const byte = /** @type {number} */ (line[x]);
    const left = x >= bpp ? /** @type {number} */ (raw[at + x - bpp]) : 0;
    const up = at >= stride ? /** @type {number} */ (raw[at + x - stride]) : 0;
    const upLeft = at >= stride && x >= bpp ? /** @type {number} */ (raw[at + x - stride - bpp]) : 0;
    let value;
    switch (filter) {
      case 0:
        value = byte;
        break;
      case 1:
        value = byte + left;
        break;
      case 2:
        value = byte + up;
        break;
      case 3:
        value = byte + ((left + up) >> 1);
        break;
      case 4: {
        const estimate = left + up - upLeft;
        const toLeft = Math.abs(estimate - left);
        const toUp = Math.abs(estimate - up);
        const toUpLeft = Math.abs(estimate - upLeft);
        value = byte + (toLeft <= toUp && toLeft <= toUpLeft ? left : toUp <= toUpLeft ? up : upLeft);
        break;
      }
      default:
        throw new Error(`glyph sheet: unknown PNG filter ${filter}`);
    }
    line[x] = value & 0xff;
  }
}

/**
 * Decode a PNG into RGBA pixels.
 *
 * Supports what the sheet uses and a little more: 8-bit greyscale, truecolour,
 * indexed, or either with alpha, non-interlaced. Anything else is refused
 * rather than guessed at.
 *
 * @param {Uint8Array} bytes the PNG file
 * @returns {Image} the decoded image
 * @throws {Error} when the header is missing or not an 8-bit non-interlaced
 *   image in a colour type this decoder handles
 */
export function decodePng(bytes) {
  const chunks = readChunks(bytes);
  const header = chunks.find((chunk) => chunk.type === 'IHDR');
  if (!header) throw new Error('glyph sheet: PNG has no IHDR');

  const width = header.data.readUInt32BE(0);
  const height = header.data.readUInt32BE(4);
  const bitDepth = /** @type {number} */ (header.data[8]);
  const colorType = /** @type {number} */ (header.data[9]);
  const interlace = /** @type {number} */ (header.data[12]);
  const channels = CHANNELS.get(colorType);
  if (bitDepth !== 8 || channels === undefined || interlace !== 0) {
    throw new Error(
      `glyph sheet: PNG is bit depth ${bitDepth}, colour type ${colorType}, interlace ${interlace}; ` +
        'expected an 8-bit non-interlaced greyscale, truecolour or indexed image',
    );
  }
  if (width <= 0 || height <= 0) throw new Error('glyph sheet: PNG has no pixels');

  const palette = chunks.find((chunk) => chunk.type === 'PLTE')?.data ?? null;
  const alphas = chunks.find((chunk) => chunk.type === 'tRNS')?.data ?? null;
  if (colorType === 3 && !palette) throw new Error('glyph sheet: indexed PNG has no PLTE');

  const data = inflateSync(Buffer.concat(chunks.filter((chunk) => chunk.type === 'IDAT').map((chunk) => chunk.data)));
  const stride = width * channels;
  if (data.length < (stride + 1) * height) throw new Error('glyph sheet: PNG image data is short');

  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const lineStart = y * (stride + 1);
    const filter = /** @type {number} */ (data[lineStart]);
    data.copy(raw, y * stride, lineStart + 1, lineStart + 1 + stride);
    unfilterLine(filter, raw.subarray(y * stride, (y + 1) * stride), y * stride, stride, channels, raw);
  }

  const rgba = Buffer.alloc(width * height * 4);
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const source = pixel * channels;
    const target = pixel * 4;
    let r;
    let g;
    let b;
    let a = 255;

    if (colorType === 3) {
      const index = /** @type {number} */ (raw[source]);
      r = /** @type {number} */ (palette?.[index * 3] ?? 0);
      g = /** @type {number} */ (palette?.[index * 3 + 1] ?? 0);
      b = /** @type {number} */ (palette?.[index * 3 + 2] ?? 0);
      a = index < (alphas?.length ?? 0) ? /** @type {number} */ (alphas?.[index] ?? 255) : 255;
    } else if (colorType === 0) {
      r = g = b = /** @type {number} */ (raw[source]);
    } else if (colorType === 4) {
      r = g = b = /** @type {number} */ (raw[source]);
      a = /** @type {number} */ (raw[source + 1]);
    } else {
      r = /** @type {number} */ (raw[source]);
      g = /** @type {number} */ (raw[source + 1]);
      b = /** @type {number} */ (raw[source + 2]);
      a = colorType === 6 ? /** @type {number} */ (raw[source + 3]) : 255;
    }

    rgba[target] = r;
    rgba[target + 1] = g;
    rgba[target + 2] = b;
    rgba[target + 3] = a;
  }

  return { width, height, rgba };
}

/**
 * One glyph's bitmap: `glyphHeight` rows of `glyphWidth` booleans, true is ink.
 *
 * @typedef {boolean[][]} GlyphBitmap
 */

/**
 * A decoded glyph sheet: the grid it was laid out on and every cell's bitmap.
 *
 * @typedef {object} GlyphSheet
 * @property {number} columns cells across the sheet
 * @property {number} rows cells down the sheet
 * @property {number} glyphWidth one cell's width in pixels
 * @property {number} glyphHeight one cell's height in pixels
 * @property {number} width the sheet width in pixels
 * @property {number} height the sheet height in pixels
 * @property {GlyphBitmap[]} glyphs one bitmap per code page 437 byte, in cell order
 */

/** How many glyphs the sheet must hold: one per code page 437 byte. */
export const GLYPH_COUNT = 256;

/** How many cells across the sheet. */
const COLUMNS = 16;

/** How many cells down the sheet. */
const ROWS = 16;

/**
 * Read the sheet as 256 glyph bitmaps.
 *
 * Ink is any pixel that is not fully transparent and is at least mid-grey, so a
 * black-on-transparent sheet and an opaque black-on-white one both read the
 * same way.
 *
 * @param {Uint8Array} bytes the sheet PNG
 * @returns {GlyphSheet} the grid and every glyph's bitmap
 * @throws {Error} when the image is not a whole 16x16 grid of equal cells
 */
export function readGlyphSheet(bytes) {
  const image = decodePng(bytes);
  if (image.width % COLUMNS !== 0 || image.height % ROWS !== 0) {
    throw new Error(
      `glyph sheet: ${image.width}x${image.height} is not a ${COLUMNS}x${ROWS} grid of whole cells`,
    );
  }

  const glyphWidth = image.width / COLUMNS;
  const glyphHeight = image.height / ROWS;

  /** @type {GlyphBitmap[]} */
  const glyphs = [];
  for (let code = 0; code < GLYPH_COUNT; code += 1) {
    const originX = (code % COLUMNS) * glyphWidth;
    const originY = Math.floor(code / COLUMNS) * glyphHeight;
    /** @type {GlyphBitmap} */
    const bitmap = [];
    for (let y = 0; y < glyphHeight; y += 1) {
      /** @type {boolean[]} */
      const row = [];
      for (let x = 0; x < glyphWidth; x += 1) {
        const offset = ((originY + y) * image.width + (originX + x)) * 4;
        const r = /** @type {number} */ (image.rgba[offset]);
        const g = /** @type {number} */ (image.rgba[offset + 1]);
        const b = /** @type {number} */ (image.rgba[offset + 2]);
        const a = /** @type {number} */ (image.rgba[offset + 3]);
        row.push(a > 0 && (r + g + b) / 3 >= 128);
      }
      bitmap.push(row);
    }
    glyphs.push(bitmap);
  }

  return {
    columns: COLUMNS,
    rows: ROWS,
    glyphWidth,
    glyphHeight,
    width: image.width,
    height: image.height,
    glyphs,
  };
}
