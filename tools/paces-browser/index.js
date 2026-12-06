/**
 * The visible pacing page: what only a real browser can check.
 *
 * The headless modules own the API contracts — colour maths, layer swapping,
 * glyph codes, wrapping, alpha validation, relayout. This page covers the other
 * half: the atlas fetched and decoded over HTTP, every layer mode actually
 * rasterising, a glyph landing in its device-pixel cell at the current DPR, the
 * 256 glyphs producing distinct raster cells with their box-drawing joins and
 * blocks tiling without a seam, and real keydown events driving the line editor.
 *
 * Each check paints on the page, pauses so it can be watched, and reports a
 * pass or fail line; the panel ends with a tally and the body is marked done.
 */

import {
  color,
  createDisplaySystem,
  displayMode,
  displayModeName,
  loadFontAtlas,
  rgba,
  Sprite,
} from '../../src/display/index.js';

const panel = /** @type {HTMLElement} */ (document.getElementById('results'));
/** @type {{ name: string, ok: boolean, error?: unknown }[]} */
const results = [];
let finished = false;

/**
 * Fail the current check when a condition does not hold.
 *
 * @param {boolean} condition
 * @param {string} message what the check expected.
 * @returns {void}
 * @throws {Error} when the condition is false.
 */
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/**
 * Fail the current check when two values differ.
 *
 * @param {unknown} actual
 * @param {unknown} expected
 * @param {string} message what the check expected.
 * @returns {void}
 * @throws {Error} naming both values when they differ.
 */
function equal(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

/**
 * Pause so a check can be watched before it moves on.
 *
 * @param {number} ms milliseconds to wait.
 * @returns {Promise<void>}
 */
function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** @returns {Promise<void>} resolves after the browser paints the next frame. */
function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/**
 * Two frames: one to paint the change, one to be sure it settled.
 *
 * @returns {Promise<void>}
 */
async function painted() {
  await nextFrame();
  await nextFrame();
}

/**
 * Send a keydown the way a browser would, for the line editor's listener.
 *
 * @param {string} key a KeyboardEvent.key value, e.g. 'Backspace'.
 * @returns {void}
 */
function press(key) {
  window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
}

/**
 * Read device pixels back from the page canvas through a scratch copy, so the
 * page's own context does not collect repeated-readback warnings. The scratch
 * canvas is created on first use, once the page and screen exist.
 */
/** @type {HTMLCanvasElement | null} */
let scratch = null;
/** @type {CanvasRenderingContext2D | null} */
let scratchContext = null;

/**
 * Read a rectangle of device pixels out of the page canvas.
 *
 * @param {number} x left edge, in device pixels.
 * @param {number} y top edge, in device pixels.
 * @param {number} width
 * @param {number} height
 * @returns {ImageData} the copied pixels.
 */
function readRegion(x, y, width, height) {
  if (!scratch) {
    scratch = document.createElement('canvas');
    scratch.width = screen.page.canvas.width;
    scratch.height = screen.page.canvas.height;
    scratchContext = scratch.getContext('2d', { willReadFrequently: true });
  }

  const context = scratchContext;
  if (!context) throw new Error('no 2D context for the read-back canvas');

  context.clearRect(0, 0, scratch.width, scratch.height);
  context.drawImage(screen.page.canvas, 0, 0);
  return context.getImageData(x, y, width, height);
}

/**
 * Whether one device pixel of a readback is brighter than the black page.
 *
 * @param {Uint8ClampedArray} data a readback's bytes
 * @param {number} index the byte offset of the pixel
 * @returns {boolean} true when the pixel is lit
 */
function litPixel(data, index) {
  const r = data[index];
  const g = data[index + 1];
  const b = data[index + 2];
  if (r === undefined || g === undefined || b === undefined) return false;
  return r + g + b > 60;
}

/**
 * Count pixels that are brighter than the black page.
 *
 * @param {ImageData} image a readback of the page canvas.
 * @returns {number} the lit device pixels.
 */
function litCount(image) {
  let count = 0;
  for (let index = 0; index + 3 < image.data.length; index += 4) {
    if (litPixel(image.data, index)) count += 1;
  }
  return count;
}

/**
 * Whether one device pixel of a readback is brighter than the black page.
 *
 * @param {ImageData} image a readback of the page canvas.
 * @param {number} x device pixel column.
 * @param {number} y device pixel row.
 * @returns {boolean}
 */
function ink(image, x, y) {
  const index = (y * image.width + x) * 4;
  return litPixel(image.data, index);
}

/**
 * True when every device pixel of a band is inked.
 *
 * @param {ImageData} image a readback of the page canvas.
 * @param {number} x0 left edge of the band, in device pixels.
 * @param {number} y0 top edge of the band, in device pixels.
 * @param {number} width
 * @param {number} height
 * @returns {boolean}
 */
function bandFullyLit(image, x0, y0, width, height) {
  for (let y = y0; y < y0 + height; y += 1) {
    for (let x = x0; x < x0 + width; x += 1) {
      if (!ink(image, x, y)) return false;
    }
  }
  return true;
}

/**
 * The ink of one device column, row by row, as a bit string.
 *
 * @param {ImageData} image a readback of the page canvas.
 * @param {number} x the device pixel column.
 * @param {number} y0 the first row, in device pixels.
 * @param {number} height how many rows to read.
 * @returns {string} one '1' or '0' per row, top to bottom.
 */
function columnProfile(image, x, y0, height) {
  let bits = '';
  for (let y = y0; y < y0 + height; y += 1) bits += ink(image, x, y) ? '1' : '0';
  return bits;
}

/**
 * The ink of one device row, column by column, as a bit string.
 *
 * @param {ImageData} image a readback of the page canvas.
 * @param {number} y the device pixel row.
 * @param {number} x0 the first column, in device pixels.
 * @param {number} width how many columns to read.
 * @returns {string} one '1' or '0' per column, left to right.
 */
function rowProfile(image, y, x0, width) {
  let bits = '';
  for (let x = x0; x < x0 + width; x += 1) bits += ink(image, x, y) ? '1' : '0';
  return bits;
}

/**
 * The lit/dark bitmap of one 8x12 text cell of a region that starts at (0, 0).
 *
 * @param {ImageData} image a readback of the page canvas.
 * @param {number} column the text column, in cells.
 * @param {number} row the text row, in cells.
 * @returns {string} the cell's device pixels, row by row, as '1' and '0'.
 */
function cellKey(image, column, row) {
  const dpr = screen.page.dpr;
  const bits = [];
  for (let y = 0; y < 12 * dpr; y += 1) {
    const start = ((row * 12 * dpr + y) * image.width + column * 8 * dpr) * 4;
    for (let x = 0; x < 8 * dpr; x += 1) {
      const index = start + x * 4;
      bits.push(litPixel(image.data, index) ? '1' : '0');
    }
  }
  return bits.join('');
}

/**
 * Repaint the on-page panel: one line per check, then the tally.
 *
 * @returns {void}
 */
function renderResults() {
  const failed = results.filter((result) => !result.ok);
  const lines = ['wdos browser paces — what the headless checks cannot see', ''];

  for (const result of results) {
    lines.push(`${result.ok ? 'ok  ' : 'FAIL'}  ${result.name}`);
    if (!result.ok) {
      const error = /** @type {Error | undefined} */ (result.error);
      const message = String(error?.message ?? error);
      lines.push(`      ${message.split('\n').join('\n      ')}`);
    }
  }

  lines.push('');
  lines.push(
    `${results.length - failed.length} browser checks passed, ${failed.length} failed${finished ? '' : ' (running…)'}`,
  );
  lines.push('Reload to run again. Resize the window to watch the grid follow.');
  panel.textContent = lines.join('\n');
}

/**
 * Run one check, catch its failure, and repaint the panel.
 *
 * @param {string} name the line shown in the panel.
 * @param {() => void | Promise<void>} fn the check itself.
 * @returns {Promise<void>}
 */
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, error });
  }
  renderResults();
}

/**
 * A canvas painted by `paint`, used as a sprite or tile-sheet texture.
 *
 * @param {number} width
 * @param {number} height
 * @param {(ctx: CanvasRenderingContext2D) => void} paint draws the image.
 * @returns {HTMLCanvasElement}
 */
function makeImage(width, height, paint) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('no 2D context for the fixture canvas');
  paint(context);
  return canvas;
}

/** Two 16x16 tiles in a 32x16 sheet: grass and brick. */
const tiles = makeImage(32, 16, (ctx) => {
  ctx.fillStyle = '#1d5c2c';
  ctx.fillRect(0, 0, 16, 16);
  ctx.fillStyle = '#2f8f45';
  ctx.fillRect(2, 3, 4, 3);
  ctx.fillRect(9, 9, 4, 2);
  ctx.fillStyle = '#7a3a26';
  ctx.fillRect(16, 0, 16, 16);
  ctx.fillStyle = '#c9c2b4';
  ctx.fillRect(16, 6, 16, 2);
  ctx.fillRect(20, 0, 2, 6);
});

/** A 16x16 sprite: a lit ball. */
const ball = makeImage(16, 16, (ctx) => {
  ctx.fillStyle = '#ff7b39';
  ctx.beginPath();
  ctx.arc(8, 8, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffd9a8';
  ctx.fillRect(4, 4, 3, 3);
  ctx.fillStyle = '#8a2d00';
  ctx.fillRect(4, 11, 8, 2);
});

/**
 * A display slot as the mode tour reconfigures it: the checks call whichever
 * layer's methods the mode they just set provides.
 *
 * @typedef {import('../../src/display/index.js').TextDisplay
 *   & import('../../src/display/index.js').PixelDisplay
 *   & import('../../src/display/index.js').TileDisplay
 *   & import('../../src/display/index.js').SpriteDisplay
 *   & import('../../src/display/index.js').SolidColorDisplay} AnyDisplay
 */

const atlas = await loadFontAtlas();
const screen = createDisplaySystem({ atlas });
const manager = screen.manager;
screen.start();

/**
 * Text layer on 3 over a solid background on 7.
 *
 * @returns {import('../../src/display/index.js').TextDisplay} the text layer.
 */
function baseStack() {
  manager.reset({ 3: displayMode.text, 7: displayMode.solidColor });
  const background = /** @type {AnyDisplay} */ (manager.display(7));
  background.color = color.black;
  return /** @type {import('../../src/display/index.js').TextDisplay} */ (manager.text);
}

/* ------------------------------------------------------------------ checks */

await check('atlas / the CP437 atlas is fetched and decoded', () => {
  const image = /** @type {{ width: number, height: number }} */ (/** @type {unknown} */ (atlas.image));
  equal(image.width, 128, 'the decoded atlas is 128 device pixels wide');
  equal(image.height, 192, 'the decoded atlas is 192 device pixels tall');
});

await check('render / every layer mode puts pixels on the canvas', async () => {
  const width = Math.min(600, screen.page.canvas.width);
  const height = Math.min(400, screen.page.canvas.height);

  for (const mode of [
    displayMode.solidColor,
    displayMode.text,
    displayMode.pixel,
    displayMode.tile,
    displayMode.sprite,
  ]) {
    manager.reset({ 7: displayMode.solidColor });
    const background = /** @type {AnyDisplay} */ (manager.display(7));
    background.color = color.black;
    manager.setMode(3, mode);
    const display = /** @type {AnyDisplay} */ (manager.display(3));

    if (mode === displayMode.solidColor) {
      display.color = rgba(40, 120, 180);
    } else if (mode === displayMode.text) {
      display.clear();
      display.color = color.white;
      display.print('layer mode tour: text\n');
    } else if (mode === displayMode.pixel) {
      display.clear(rgba(6, 20, 34));
      display.fillRect(24, 24, 184, 114, rgba(255, 170, 60));
      display.drawRect(24, 24, 184, 114, rgba(255, 235, 180));
    } else if (mode === displayMode.tile) {
      display.image = tiles;
      display.tileSize = 16;
      display.cellSize = 16;
      display.clear();
      for (let y = 0; y < Math.min(display.rows, 8); y += 1) {
        for (let x = 0; x < Math.min(display.cols, 20); x += 1) {
          display.setCell(x, y, (x + y) % 2);
        }
      }
    } else {
      display.clear();
      for (let index = 0; index < 4; index += 1) {
        display.add(
          new Sprite({
            image: ball,
            x: 120 + index * 110,
            y: 140 + index * 30,
            scale: 3,
            rotation: index * 25,
          }),
        );
      }
    }

    await painted();
    const lit = litCount(readRegion(0, 0, width, height));
    assert(lit > 40, `${displayModeName(mode)} painted ${lit} lit pixels`);
    await wait(350);
  }
});

await check('render / a glyph lands in its device-pixel cell at the current DPR', async () => {
  const text = baseStack();
  text.clear();
  text.color = color.white;
  text.row = 3;
  text.column = 2;
  text.print('A');
  await painted();

  const dpr = screen.page.dpr;
  const size = { width: 8 * dpr, height: 12 * dpr };
  const cell = readRegion(2 * 8 * dpr, 3 * 12 * dpr, size.width, size.height);
  const neighbour = readRegion(4 * 8 * dpr, 3 * 12 * dpr, size.width, size.height);

  assert(litCount(cell) > 10, `the glyph cell has ${litCount(cell)} lit pixels`);
  equal(litCount(neighbour), 0, 'the cell to the right stays blank');
  await wait(400);
});

await check('render / the 256 glyphs tile without a seam, joins included', async () => {
  const text = baseStack();
  assert(text.cols >= 16 && text.rows >= 16, 'enlarge the window to fit a 16x16 sheet');

  const dpr = screen.page.dpr;
  const cellWidth = 8 * dpr;
  const cellHeight = 12 * dpr;
  const halfWidth = Math.round(cellWidth / 2);
  const halfHeight = Math.round(cellHeight / 2);

  text.cursorVisible = false;
  /**
   * Print one glyph into a cell, on black.
   *
   * @param {number} column cell column
   * @param {number} row cell row
   * @param {number} code code-page glyph
   */
  const put = (column, row, code) => {
    text.setCell(column, row, code);
    text.setCellColor(column, row, color.white, color.black);
  };

  /* The whole font: one glyph per cell of a 16x16 sheet. */
  for (let code = 0; code < 256; code += 1) {
    put(code % 16, Math.floor(code / 16), code);
  }
  await painted();

  const sheet = readRegion(0, 0, 16 * cellWidth, 16 * cellHeight);
  const patterns = new Map();
  let blank = 0;

  for (let row = 0; row < 16; row += 1) {
    for (let column = 0; column < 16; column += 1) {
      const key = cellKey(sheet, column, row);
      if (!key.includes('1')) {
        blank += 1;
      } else {
        patterns.set(key, (patterns.get(key) ?? 0) + 1);
      }
    }
  }

  equal(blank, 3, 'NUL, space and NBSP rasterise blank');
  equal(patterns.size, 253, 'the 253 visible glyphs rasterise to distinct cells');
  assert(
    [...patterns.values()].every((count) => count === 1),
    "no visible glyph shares another glyph's pixels",
  );

  /* A single-line frame with a double-line frame inside it: every join between
   * two cells of a border has to line up, pixel for pixel. */
  text.clear();
  const outerWidth = 9;
  const outerHeight = 5;

  put(0, 0, 0xda);
  for (let column = 1; column < outerWidth - 1; column += 1) put(column, 0, 0xc4);
  put(outerWidth - 1, 0, 0xbf);
  for (let row = 1; row < outerHeight - 1; row += 1) {
    put(0, row, 0xb3);
    put(outerWidth - 1, row, 0xb3);
  }
  put(0, outerHeight - 1, 0xc0);
  for (let column = 1; column < outerWidth - 1; column += 1) put(column, outerHeight - 1, 0xc4);
  put(outerWidth - 1, outerHeight - 1, 0xd9);

  const innerLeft = 2;
  const innerTop = 1;
  const innerRight = 5;
  const innerBottom = 3;
  put(innerLeft, innerTop, 0xc9);
  for (let column = innerLeft + 1; column < innerRight; column += 1) put(column, innerTop, 0xcd);
  put(innerRight, innerTop, 0xbb);
  for (let row = innerTop + 1; row < innerBottom; row += 1) {
    put(innerLeft, row, 0xba);
    put(innerRight, row, 0xba);
  }
  put(innerLeft, innerBottom, 0xc8);
  for (let column = innerLeft + 1; column < innerRight; column += 1) put(column, innerBottom, 0xcd);
  put(innerRight, innerBottom, 0xbc);
  await painted();

  const frame = readRegion(0, 0, outerWidth * cellWidth, outerHeight * cellHeight);

  /* A join carries the same ink on both sides of a cell boundary, and carries
   * ink at all: the first pixel column of one cell matches the last of the cell
   * before it. A gap, or a stroke that stops short, shows up here. */
  /**
   * Check that two cells meet at a vertical join.
   *
   * @param {number} column the left cell
   * @param {number} row the cell row
   * @param {string} label what the join belongs to
   */
  const joinRight = (column, row, label) => {
    const left = columnProfile(frame, (column + 1) * cellWidth - 1, row * cellHeight, cellHeight);
    const right = columnProfile(frame, (column + 1) * cellWidth, row * cellHeight, cellHeight);
    assert(left.includes('1'), `${label}: no ink at the join after cell ${column}`);
    equal(right, left, `${label}: cells ${column} and ${column + 1} do not meet`);
  };

  /**
   * Check that two cells meet at a horizontal join.
   *
   * @param {number} column the cell column
   * @param {number} row the upper cell
   * @param {string} label what the join belongs to
   */
  const joinDown = (column, row, label) => {
    const top = rowProfile(frame, (row + 1) * cellHeight - 1, column * cellWidth, cellWidth);
    const bottom = rowProfile(frame, (row + 1) * cellHeight, column * cellWidth, cellWidth);
    assert(top.includes('1'), `${label}: no ink at the join below row ${row}`);
    equal(bottom, top, `${label}: rows ${row} and ${row + 1} do not meet`);
  };

  for (let column = 0; column < outerWidth - 1; column += 1) {
    joinRight(column, 0, 'the 0xDA/0xC4/0xBF top border');
    joinRight(column, outerHeight - 1, 'the 0xC0/0xC4/0xD9 bottom border');
  }
  for (let row = 0; row < outerHeight - 1; row += 1) {
    joinDown(0, row, 'the 0xDA/0xB3/0xC0 left border');
    joinDown(outerWidth - 1, row, 'the 0xBF/0xB3/0xD9 right border');
  }
  for (let column = innerLeft; column < innerRight; column += 1) {
    joinRight(column, innerTop, 'the 0xC9/0xCD/0xBB inner top border');
    joinRight(column, innerBottom, 'the 0xC8/0xCD/0xBC inner bottom border');
  }
  for (let row = innerTop; row < innerBottom; row += 1) {
    joinDown(innerLeft, row, 'the 0xC9/0xBA/0xC8 inner left border');
    joinDown(innerRight, row, 'the 0xBB/0xBA/0xBC inner right border');
  }

  /* The blocks. Full blocks, half blocks and the shades each have to cover
   * their cells and their cell boundaries without a gap. */
  text.clear();
  for (let column = 0; column < 8; column += 1) {
    put(column, 0, 0xdb);
    put(column, 1, 0xdb);
    // 0xDE is the right half of its cell and 0xDD the left half of the next, so
    // the two meet across the boundary; paired the other way round they would
    // leave a half-cell of background on each side.
    put(column, 2, column % 2 === 0 ? 0xde : 0xdd);
    put(column, 3, 0xdc);
    put(column, 4, 0xdf);
    put(column, 5, 0xb0);
    put(column, 6, 0xb1);
    put(column, 7, 0xb2);
  }
  await painted();

  const blocks = readRegion(0, 0, 8 * cellWidth, 8 * cellHeight);
  const blockWidth = 8 * cellWidth;

  assert(
    bandFullyLit(blocks, 0, 0, blockWidth, 2 * cellHeight),
    'two rows of 0xDB leave a seam',
  );
  assert(
    bandFullyLit(blocks, halfWidth, 2 * cellHeight, cellWidth, cellHeight),
    '0xDE beside 0xDD leaves a seam at the cell boundary',
  );

  const rightHalf = cellKey(blocks, 0, 2);
  const leftHalf = cellKey(blocks, 1, 2);
  for (let column = 0; column < 8; column += 1) {
    equal(
      cellKey(blocks, column, 2),
      column % 2 === 0 ? rightHalf : leftHalf,
      `half block cell ${column} breaks the tiling period`,
    );
  }
  assert(
    bandFullyLit(blocks, 0, 3 * cellHeight + halfHeight, blockWidth, cellHeight),
    '0xDC meeting 0xDF leaves a seam at the cell boundary',
  );

  /** @type {Array<[number, string]>} */
  const shadeRows = [
    [5, '0xB0'],
    [6, '0xB1'],
    [7, '0xB2'],
  ];
  for (const [row, name] of shadeRows) {
    const first = cellKey(blocks, 0, row);
    assert(first.includes('1'), `${name} rasterises blank`);
    for (let column = 1; column < 8; column += 1) {
      equal(
        cellKey(blocks, column, row),
        first,
        `${name} cell ${column} differs from cell 0, so the shade does not tile`,
      );
    }
  }

  await wait(600);
});

await check('input / real keydown events edit the line', async () => {
  const text = baseStack();
  text.clear();
  text.row = 5;
  text.column = 2;

  const line = text.input({ prompt: 'type> ' });
  assert(text.inputActive, 'the editor is reading a line');

  press('h');
  press('i');
  press('Backspace');
  press('o');
  press('Enter');
  equal(await line, 'ho', 'Enter resolves with the edited line');

  const cancelled = text.input({ prompt: 'escape> ' });
  press('Escape');
  equal(await cancelled, null, 'Escape cancels the line');
  await wait(300);
});

/* ------------------------------------------------------------------- scene */

const text = baseStack();
text.clear();
text.color = color.lightGray;
text.print('wdos browser paces\n\n');
const failed = results.filter((result) => result.ok === false).length;
text.color = failed === 0 ? color.lightGreen : color.lightRed;
text.print(`${results.length - failed} passed, ${failed} failed\n\n`);
text.color = color.lightGray;
text.print('These checks need a real canvas and keyboard; the API checks\n');
text.print('run headlessly in npm run paces.\n');
text.cursorVisible = true;

finished = true;
renderResults();
document.body.dataset.paces = 'done';
document.title = `wdos browser paces - ${results.length - failed} ok, ${failed} failed`;
Object.assign(globalThis, { wdosPaces: { screen, results, atlas } });
