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

const ATLAS = {
  image: { kind: 'atlas-image' },
  cellWidth: DESCRIPTOR.glyph.width,
  cellHeight: DESCRIPTOR.glyph.height,
  columns: DESCRIPTOR.atlas.columns,
  rows: DESCRIPTOR.atlas.rows,
  width: DESCRIPTOR.atlas.width,
  height: DESCRIPTOR.atlas.height,
};

const GLYPH_COUNT = 256;
const SPACE = 0x20;
const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;

const results = [];

async function check(name, fn) {
  try {
    await fn();
    results.push({ name, status: 'ok' });
  } catch (error) {
    results.push({ name, status: 'fail', error });
  }
}

function makeContext() {
  const context = {
    fillStyle: '',
    fills: [],
    draws: [],
    fillRect(...args) {
      context.fills.push([context.fillStyle, ...args]);
    },
    drawImage(...args) {
      context.draws.push(args);
    },
  };
  return context;
}

function hex(code) {
  return `0x${code.toString(16).padStart(2, '0')}`;
}

/** Read the vendored BDF, plain or gzipped. */
async function readFontText() {
  for (const name of ['cp437-8x12.bdf.gz', 'cp437-8x12.bdf']) {
    try {
      const data = await readFile(new URL(name, FONT_DIR));
      return (name.endsWith('.gz') ? gunzipSync(data) : data).toString('utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  throw new Error('the vendored cp437-8x12 font is missing');
}

/** The subset of BDF the atlas generator reads: ENCODING, BITMAP rows, ENDCHAR. */
function parseBdf(text) {
  const glyphs = new Map();
  let encoding = null;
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

/** Fill a 16x16 page, one code point per cell. */
function sheetOf() {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout({ width: ATLAS.width, height: ATLAS.height });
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
  text.render(context);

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
    const [label, ...geometry] = expectedDraws[index];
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
