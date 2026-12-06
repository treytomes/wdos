/**
 * Glyph sheet paces: all 256 CP437 glyphs on one page.
 *
 * `tools/paces.mjs` checks that printing maps characters to atlas cells. This
 * module is the §3 stress case: write every code point into its own cell of a
 * 16x16 page, then verify that each cell holds exactly its glyph, that each
 * glyph is drawn into its own 8x12 cell from its own atlas slot, and that the
 * glyphs in the vendored font are distinct — the only shared bitmap is the
 * blank one used by NUL, space and NBSP.
 *
 * Run by `npm run paces`, after the line editor checks.
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

import { color, TextDisplay, toCss } from '../src/display/index.js';

const FONT_DIR = new URL('../assets/fonts/', import.meta.url);
const DESCRIPTOR = JSON.parse(
  await readFile(new URL('cp437-8x12.atlas.json', FONT_DIR), 'utf8'),
);

/**
 * The atlas the fake canvas draws from: the committed descriptor's metrics, a
 * placeholder image, so these checks never need a decoder.
 * @type {import('../src/display/font-atlas.js').FontAtlas}
 */
const ATLAS = {
  image: /** @type {CanvasImageSource} */ (/** @type {unknown} */ ({ kind: 'atlas-image' })),
  cellWidth: DESCRIPTOR.glyph.width,
  cellHeight: DESCRIPTOR.glyph.height,
  columns: DESCRIPTOR.atlas.columns,
  rows: DESCRIPTOR.atlas.rows,
  width: DESCRIPTOR.atlas.width,
  height: DESCRIPTOR.atlas.height,
};

/** The page the sheet is laid out for: the atlas's own cell grid. */
const PAGE = { width: ATLAS.width, height: ATLAS.height, dpr: 1 };

const GLYPH_COUNT = 256;
const SPACE = 0x20;
const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;

/** @type {{ name: string, status: 'ok' | 'fail', error?: Error }[]} */
const results = [];

/**
 * Run one check and record its outcome, so one failure does not hide the rest.
 *
 * @param {string} name the check's display name
 * @param {() => void | Promise<void>} fn the assertions; throws on failure
 * @returns {Promise<void>} resolves once the outcome is recorded
 */
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, status: 'ok' });
  } catch (error) {
    results.push({
      name,
      status: 'fail',
      error: error instanceof Error ? error : new Error(String(error)),
    });
  }
}

/**
 * One recorded `drawImage` call: the atlas image first, then
 * `sx, sy, sw, sh, dx, dy, dw, dh`. A glyph's destination rectangle is
 * `call.slice(5, 9)`, which is how the draw check reads a cell back and proves
 * that no two glyphs share one and that every cell stays on the page.
 *
 * @typedef {[unknown, number, number, number, number, number, number, number, number]} DrawCall
 */

/**
 * A recording 2D context: it keeps every `fillRect` as
 * `[fillStyle, x, y, width, height]` and every `drawImage` as a `DrawCall`, so
 * one render pass can be compared with the cells it should have painted.
 *
 * @typedef {object} RecordedContext
 * @property {string} fillStyle the colour the next fill uses
 * @property {[string, number, number, number, number][]} fills backgrounds, in draw order
 * @property {DrawCall[]} draws glyph blits, in draw order
 * @property {(x: number, y: number, width: number, height: number) => void} fillRect record one background
 * @property {(image: unknown, ...geometry: number[]) => void} drawImage record one glyph blit
 */

/**
 * Make a recording context for one render pass.
 *
 * @returns {RecordedContext} the context, with `fills` and `draws` empty
 */
function makeContext() {
  /** @type {RecordedContext} */
  const context = {
    fillStyle: '',
    fills: [],
    draws: [],
    fillRect(...args) {
      context.fills.push([context.fillStyle, ...args]);
    },
    /** @param {DrawCall} call one glyph blit */
    drawImage(...call) {
      context.draws.push(call);
    },
  };
  return context;
}

/**
 * The recording context, handed to a render pass as the canvas context it
 * stands in for. The assertions keep reading the recorder.
 *
 * @param {RecordedContext} context the recorder
 * @returns {CanvasRenderingContext2D} the same object, as the layer's context
 */
function asContext(context) {
  return /** @type {CanvasRenderingContext2D} */ (/** @type {unknown} */ (context));
}

/**
 * A code point as the two-digit hex the failure messages quote.
 *
 * @param {number} code a CP437 code point, 0-255
 * @returns {string} e.g. `0x0a`
 */
function hex(code) {
  return `0x${code.toString(16).padStart(2, '0')}`;
}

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
 * Read the vendored BDF, plain or gzipped.
 *
 * @returns {Promise<string>} the BDF text
 * @throws {Error} when neither the gzipped nor the plain font is present
 */
async function readFontText() {
  for (const name of ['cp437-8x12.bdf.gz', 'cp437-8x12.bdf']) {
    try {
      const data = await readFile(new URL(name, FONT_DIR));
      return (name.endsWith('.gz') ? gunzipSync(data) : data).toString('utf8');
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }
  }
  throw new Error('the vendored cp437-8x12 font is missing');
}

/**
 * The subset of BDF the atlas generator reads: ENCODING, BITMAP rows, ENDCHAR.
 *
 * @param {string} text the BDF text
 * @returns {Map<number, string[]>} each code point's bitmap rows, one hex byte per row
 * @throws {Error} on a glyph that ends without ENCODING/BITMAP, or a row that is not one hex byte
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
 * Fill a 16x16 page, one code point per cell, so each glyph can be checked on
 * its own without the printer's wrapping or scrolling.
 *
 * @returns {TextDisplay} the page, with the cursor one cell past the last glyph
 */
function sheetOf() {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(PAGE);
  assert.equal(text.cols, 16);
  assert.equal(text.rows, 16);

  for (let code = 0; code < GLYPH_COUNT; code += 1) {
    text.column = code % 16;
    text.row = Math.floor(code / 16);
    if (code === NEWLINE || code === CARRIAGE_RETURN) {
      // print() reserves these two for line control, so the sheet places them
      // directly; every other code point goes through the printer.
      text.setCell(text.column, text.row, code);
    } else {
      text.print(String.fromCharCode(code));
    }
  }

  return text;
}

/* ---------------------------------------------------------- cells and page */

await check('the full 256-glyph sheet fills a 16x16 page, one glyph per cell', () => {
  const text = sheetOf();

  const seen = new Set();
  for (let code = 0; code < GLYPH_COUNT; code += 1) {
    const column = code % 16;
    const row = Math.floor(code / 16);
    const cell = text.cell(column, row);
    assert.equal(cell, String.fromCharCode(code), `cell (${column}, ${row}) holds ${hex(code)}`);
    assert.equal(seen.has(cell), false, `${hex(code)} is written into one cell only`);
    seen.add(cell);
  }

  assert.equal(seen.size, 256, 'all 256 cells differ');
  assert.equal(text.cell(0, 0), '\u0000', 'the sheet starts at the top-left cell');
  assert.equal(text.row, 15, 'the last row took the last glyph');
  assert.equal(text.column, 16, 'the cursor rests one cell past the last glyph');
});

/* -------------------------------------------------------------- draw calls */

await check('every glyph is drawn 8x12 into its own cell from its own atlas slot', () => {
  const text = sheetOf();
  for (let code = 0; code < GLYPH_COUNT; code += 1) {
    text.setCellColor(code % 16, Math.floor(code / 16), color.white, color.black);
  }

  const context = makeContext();
  text.render(asContext(context), PAGE);

  assert.equal(context.fills.length, 256, 'every cell gets its background');
  const expectedFills = [];
  for (let code = 0; code < GLYPH_COUNT; code += 1) {
    const column = code % 16;
    const row = Math.floor(code / 16);
    expectedFills.push([toCss(color.black), column * 8, row * 12, 8, 12]);
  }
  assert.deepEqual(
    context.fills,
    expectedFills,
    'the backgrounds tile the page in row-major order',
  );

  /** @type {Array<[string, number, number, number, number, number, number, number, number]>} */
  const expectedDraws = [];
  for (let code = 0; code < GLYPH_COUNT; code += 1) {
    if (code === SPACE) continue;
    const column = code % 16;
    const row = Math.floor(code / 16);
    const sourceX = (code % ATLAS.columns) * ATLAS.cellWidth;
    const sourceY = Math.floor(code / ATLAS.columns) * ATLAS.cellHeight;
    expectedDraws.push([hex(code), sourceX, sourceY, 8, 12, column * 8, row * 12, 8, 12]);
  }

  assert.equal(context.draws.length, 255, 'space is skipped; the other 255 cells draw');
  context.draws.forEach((draw, index) => {
    const expected = expectedDraws[index];
    assert.ok(expected, `a draw for cell ${index}`);
    const [label, ...geometry] = expected;
    assert.deepEqual(draw.slice(1), geometry, `${label} is drawn at its own cell`);
  });

  const rects = new Set(context.draws.map((draw) => draw.slice(5, 7).join(',')));
  assert.equal(rects.size, 255, 'no two glyphs share a cell rectangle');
  for (const [, , , , , dx, dy, dw, dh] of context.draws) {
    assert.ok(dx >= 0 && dx + dw <= ATLAS.width, `glyph x ${dx} stays inside the page`);
    assert.ok(dy >= 0 && dy + dh <= ATLAS.height, `glyph y ${dy} stays inside the page`);
  }
});

/* -------------------------------------------------------------------- font */

/*
 * The font check compares bitmaps rather than glyph shapes: each code point's
 * rows are joined into one hex key, so glyphs that are pixel-identical collide
 * in `bitmaps`. Exactly one key may repeat — the blank cell that NUL, space and
 * NBSP share — which is what makes "253 visible bitmaps" a checkable claim.
 */
await check('the font holds 256 distinct glyphs, each inside its 8x12 cell', async () => {
  assert.equal(DESCRIPTOR.atlas.columns, 16);
  assert.equal(DESCRIPTOR.atlas.rows, 16);
  assert.equal(DESCRIPTOR.atlas.columns * DESCRIPTOR.glyph.width, DESCRIPTOR.atlas.width);
  assert.equal(DESCRIPTOR.atlas.rows * DESCRIPTOR.glyph.height, DESCRIPTOR.atlas.height);

  const glyphs = parseBdf(await readFontText());
  assert.equal(glyphs.size, GLYPH_COUNT);

  const bitmaps = new Map();
  const blanks = [];
  for (let code = 0; code < GLYPH_COUNT; code += 1) {
    const rows = glyphs.get(code);
    assert.ok(rows, `the font has ${hex(code)}`);
    assert.equal(rows.length, ATLAS.cellHeight, `${hex(code)} is ${ATLAS.cellHeight} rows tall`);
    for (const row of rows) {
      assert.ok(Number.parseInt(row, 16) <= 0xff, `${hex(code)} fits ${ATLAS.cellWidth} pixels wide`);
    }

    if (rows.every((row) => Number.parseInt(row, 16) === 0)) blanks.push(code);
    const key = rows.map((row) => Number.parseInt(row, 16)).join(',');
    if (bitmaps.has(key)) bitmaps.get(key).push(code);
    else bitmaps.set(key, [code]);
  }

  assert.deepEqual(blanks, [0x00, SPACE, 0xff], 'only NUL, space and NBSP are blank');
  assert.equal(bitmaps.size, 254, '253 visible glyphs plus the shared blank');

  const shared = [...bitmaps.values()].filter((codes) => codes.length > 1);
  assert.equal(shared.length, 1, 'exactly one bitmap is reused');
  assert.deepEqual(shared[0], [0x00, SPACE, 0xff], 'and it is the blank cell');
});

/* ----------------------------------------------------------------- report */

const failed = results.filter((result) => result.status === 'fail');

console.log('\nglyph sheet paces');
for (const result of results) {
  const label = result.status === 'ok' ? 'ok  ' : 'FAIL';
  console.log(`  ${label} glyph sheet / ${result.name}`);
  if (result.error) {
    console.log(`       ${result.error.message.split('\n').join('\n       ')}`);
  }
}

console.log(`\n${results.length - failed.length} glyph-sheet checks passed, ${failed.length} failed`);

if (failed.length > 0) process.exitCode = 1;
