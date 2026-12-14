/**
 * Tile overlap paces: tiles drawn at their own size over their neighbours.
 *
 * `tools/paces.mjs` checks the tile grid, culling and scrolling with tiles
 * stretched into their cells. This module is the optional overlap mode that sits
 * on top: a tile keeps its own size at its cell's corner, so a tile larger than
 * its cell spills into its neighbours, and the cells then draw row by row — top
 * to bottom, then left to right — which is what makes the cover predictable.
 *
 * Everything here is headless. A stub canvas hands out a context that records
 * each `drawImage` call as its argument list
 * `(source, sx, sy, sw, sh, dx, dy, dw, dh)`, and the page is the plain
 * `{ width, height, dpr }` a layout or render pass reads.
 *
 * Run by `npm run paces`, after the glyph sheet checks.
 */

import assert from 'node:assert/strict';
import { beginCheck } from './paces-control.mjs';

import { TileDisplay } from '../src/display/index.js';

/** @type {{ name: string, status: 'ok' | 'fail', error?: Error }[]} one entry per check */
const results = [];

/**
 * Run one check and record its outcome instead of throwing.
 *
 * @param {string} name - what the check proves, printed beside the tally
 * @param {() => void | Promise<void>} fn - the check itself; it throws on failure
 * @returns {Promise<void>} resolves once the outcome is recorded
 */
async function check(name, fn) {
  const finish = beginCheck(`tile / ${name}`);
  if (finish === null) return;
  try {
    await fn();
    results.push({ name, status: 'ok' });
  } catch (error) {
    results.push({
      name,
      status: 'fail',
      error: error instanceof Error ? error : new Error(String(error)),
    });
  } finally {
    finish();
  }
}

/**
 * A recording stand-in for a 2D context. The assertions only read the draw
 * calls, so every method a tile render needs is accepted and the ones that
 * matter are recorded.
 *
 * @typedef {object} RecordingContext
 * @property {boolean} imageSmoothingEnabled - set by the renderer on every draw
 * @property {any[][]} draws - the argument list of each `drawImage` call, in draw order
 * @property {() => void} save - accepted and ignored
 * @property {() => void} restore - accepted and ignored
 * @property {(image: any, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number) => void} drawImage - records one draw
 * @property {(width: number, height: number) => { width: number, height: number, data: Uint8ClampedArray }} createImageData - a zeroed RGBA buffer
 * @property {() => void} putImageData - accepted and ignored
 */

/**
 * A blank recorder: no smoothing flag to start with, no draws yet.
 *
 * @returns {RecordingContext} the stub context
 */
function makeContext() {
  /** @type {RecordingContext} */
  const context = {
    imageSmoothingEnabled: true,
    draws: [],
    save() {},
    restore() {},
    drawImage(...args) {
      context.draws.push(args);
    },
    createImageData(width, height) {
      return { width, height, data: new Uint8ClampedArray(width * height * 4) };
    },
    putImageData() {},
  };
  return context;
}

/**
 * A recording context, handed to a render pass as the canvas context it stands
 * in for. The assertions keep reading the original recorder.
 *
 * @param {RecordingContext} context - the recorder
 * @returns {CanvasRenderingContext2D} the same object, as the layer's context
 */
function asContext(context) {
  return /** @type {CanvasRenderingContext2D} */ (/** @type {unknown} */ (context));
}

/**
 * The stub canvas is handed to the layer as the canvas it creates images on, so
 * it is typed as one; at runtime it is only a size and a recording context.
 *
 * @returns {HTMLCanvasElement} a canvas whose context records its draws
 */
function makeCanvas() {
  const context = makeContext();
  return /** @type {HTMLCanvasElement} */ (/** @type {unknown} */ ({
    width: 0,
    height: 0,
    style: {},
    context,
    getContext: () => context,
  }));
}

/**
 * A page descriptor holding just the fields a layout or render pass reads. The
 * real page also owns the canvas and the context; a layer never touches those.
 *
 * @param {number} width - page width in CSS pixels
 * @param {number} height - page height in CSS pixels
 * @param {number} [dpr=1] - device pixel ratio
 * @returns {{ width: number, height: number, dpr: number }} the page subset
 */
function pageOf(width, height, dpr = 1) {
  return { width, height, dpr };
}

/**
 * A 2x1 tile sheet of 4x4 tiles: 8x4 RGBA pixels, all transparent. The sheet has
 * no ink in it, which is all the sizing and placement checks need.
 *
 * @returns {import('../src/display/tile.js').TileImage} image data of the sheet
 */
function tileSet() {
  return { width: 8, height: 4, data: new Uint8ClampedArray(8 * 4 * 4) };
}

/**
 * A TileDisplay wired to the stub canvas factory, so no DOM is involved.
 *
 * @param {object} [options] - TileDisplay options, e.g. `image`, `tileSize`, `cellSize`, `overlap`
 * @returns {import('../src/display/tile.js').TileDisplay} the layer, not installed in a manager
 */
function tileDisplay(options = {}) {
  return new TileDisplay({ createCanvas: () => makeCanvas(), ...options });
}

/* ----------------------------------------------------------------- overlap */

await check('overlap is off by default and can be switched on later', () => {
  const display = tileDisplay({ image: tileSet(), tileSize: 4, cellSize: 2 });
  display.layout(pageOf(16, 16));
  assert.equal(display.overlap, false, 'tiles are stretched into their cell by default');
  display.setCell(0, 0, 0);

  // slice(3) drops the source image and its corner, leaving
  // [sw, sh, dx, dy, dw, dh]: the size drawn from the sheet, then the
  // destination corner and size.
  const squashed = makeContext();
  display.render(asContext(squashed), pageOf(16, 16));
  assert.deepEqual(
    squashed.draws[0]?.slice(3),
    [4, 4, 0, 0, 2, 2],
    'the 4x4 tile is scaled down into the 2x2 cell',
  );

  display.clearDirty();
  display.overlap = true;
  assert.equal(display.overlap, true, 'overlap round-trips');
  assert.equal(display.dirty, true, 'switching overlap wakes the layer');

  const spaced = makeContext();
  display.render(asContext(spaced), pageOf(16, 16));
  assert.deepEqual(spaced.draws[0]?.slice(3), [4, 4, 0, 0, 4, 4], 'the tile keeps its own size');

  display.overlap = false;
  const back = makeContext();
  display.render(asContext(back), pageOf(16, 16));
  assert.deepEqual(back.draws[0]?.slice(3), [4, 4, 0, 0, 2, 2], 'and switching back squashes it');
});

await check('overlapping tiles draw at their own size, row by row', () => {
  const display = tileDisplay({ image: tileSet(), tileSize: 4, cellSize: 2, overlap: true });
  display.layout(pageOf(16, 16));
  assert.equal(display.cellWidth, 2, 'the grid still runs on the cell size');

  // Out of order on purpose: only row-major drawing keeps the first row under
  // the second, and (0, 1) under (2, 1).
  display.setCell(2, 1, 0);
  display.setCell(0, 1, 1);
  display.setCell(1, 0, 1);

  const context = makeContext();
  display.render(asContext(context), pageOf(16, 16));

  // The destination corner of each draw, in the order they were issued: the
  // cell (1, 0) of the top row first, then (0, 1) and (2, 1) of the row below.
  assert.deepEqual(
    context.draws.map(([, , , , , dx, dy]) => [dx, dy]),
    [[2, 0], [0, 2], [4, 2]],
    'top row first, then left to right',
  );
  // The source size (sw, sh) and the destination size (dw, dh) of every draw:
  // equal sizes mean the 4x4 tile is drawn unscaled, over its 2x2 cell.
  assert.deepEqual(
    context.draws.map(([, , , sw, sh, , , dw, dh]) => [sw, sh, dw, dh]),
    [[4, 4, 4, 4], [4, 4, 4, 4], [4, 4, 4, 4]],
    'every tile is drawn at its 4x4 size, overlapping its 2x2 cell',
  );
  assert.equal(display.drawn, 3);
  assert.equal(display.culled, 0);

  // The last cell of the row starts at x = 14, so its tile runs past the page
  // edge; the canvas clips it, the culling does not.
  display.setCell(7, 0, 1);
  const edge = makeContext();
  display.render(asContext(edge), pageOf(16, 16));
  assert.equal(display.drawn, 4);
  assert.equal(display.culled, 0);
  // The draw that starts on the last cell of the row: [sw, sh, dx, dy, dw, dh]
  // shows it drawn at 4x4 from x = 14, so two of its columns hang off the page.
  const edgeTile = edge.draws.find(([, , , , , dx]) => dx === 14);
  assert.ok(edgeTile, 'the tile on the last cell of the row is drawn');
  assert.deepEqual(edgeTile.slice(3), [4, 4, 14, 0, 4, 4], 'and spills past the page edge');
});

/* ------------------------------------------------------------------ report */

const failed = results.filter((result) => result.status === 'fail');

console.log('\ntile overlaps');
for (const result of results) {
  const label = result.status === 'ok' ? 'ok  ' : 'FAIL';
  console.log(`  ${label} tile / ${result.name}`);
  if (result.error) {
    console.log(`       ${result.error.message.split('\n').join('\n       ')}`);
  }
}

console.log(`\n${results.length - failed.length} tile checks passed, ${failed.length} failed`);

if (failed.length > 0) process.exitCode = 1;
