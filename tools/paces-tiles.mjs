/**
 * Tile overlap paces: tiles drawn at their own size over their neighbours.
 *
 * `tools/paces.mjs` checks the tile grid, culling and scrolling with tiles
 * stretched into their cells. This module is the optional overlap mode that sits
 * on top: a tile keeps its own size at its cell's corner, so a tile larger than
 * its cell spills into its neighbours, and the cells then draw row by row — top
 * to bottom, then left to right — which is what makes the cover predictable.
 *
 * Run by `npm run paces`, after the glyph sheet checks.
 */

import assert from 'node:assert/strict';

import { TileDisplay } from '../src/display/index.js';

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

function makeCanvas() {
  const context = makeContext();
  return {
    width: 0,
    height: 0,
    style: {},
    context,
    getContext: () => context,
  };
}

function pageOf(width, height, dpr = 1) {
  return { width, height, dpr };
}

/** A 2x1 tile sheet of 4x4 tiles, as image data. */
function tileSet() {
  return { width: 8, height: 4, data: new Uint8ClampedArray(8 * 4 * 4) };
}

function tileDisplay(options = {}) {
  return new TileDisplay({ createCanvas: () => makeCanvas(), ...options });
}

/* ----------------------------------------------------------------- overlap */

await check('overlap is off by default and can be switched on later', () => {
  const display = tileDisplay({ image: tileSet(), tileSize: 4, cellSize: 2 });
  display.layout(pageOf(16, 16));
  assert.equal(display.overlap, false, 'tiles are stretched into their cell by default');
  display.setCell(0, 0, 0);

  const squashed = makeContext();
  display.render(squashed, pageOf(16, 16));
  assert.deepEqual(
    squashed.draws[0].slice(3),
    [4, 4, 0, 0, 2, 2],
    'the 4x4 tile is scaled down into the 2x2 cell',
  );

  display.clearDirty();
  display.overlap = true;
  assert.equal(display.overlap, true, 'overlap round-trips');
  assert.equal(display.dirty, true, 'switching overlap wakes the layer');

  const spaced = makeContext();
  display.render(spaced, pageOf(16, 16));
  assert.deepEqual(spaced.draws[0].slice(3), [4, 4, 0, 0, 4, 4], 'the tile keeps its own size');

  display.overlap = false;
  const back = makeContext();
  display.render(back, pageOf(16, 16));
  assert.deepEqual(back.draws[0].slice(3), [4, 4, 0, 0, 2, 2], 'and switching back squashes it');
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
  display.render(context, pageOf(16, 16));

  assert.deepEqual(
    context.draws.map(([, , , , , dx, dy]) => [dx, dy]),
    [[2, 0], [0, 2], [4, 2]],
    'top row first, then left to right',
  );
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
  display.render(edge, pageOf(16, 16));
  assert.equal(display.drawn, 4);
  assert.equal(display.culled, 0);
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
