/**
 * The visible pacing page: what only a real browser can check.
 *
 * The headless modules own the API contracts — colour maths, layer swapping,
 * glyph codes, wrapping, alpha validation, relayout. This page covers the other
 * half: the atlas fetched and decoded over HTTP, every layer mode actually
 * rasterising, a glyph landing in its device-pixel cell at the current DPR, the
 * 256 glyphs producing distinct raster cells, and real keydown events driving
 * the line editor.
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

const panel = document.getElementById('results');
const results = [];
let finished = false;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function equal(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

/** Two frames: one to paint the change, one to be sure it settled. */
async function painted() {
  await nextFrame();
  await nextFrame();
}

/** Send a keydown the way a browser would, for the line editor's listener. */
function press(key) {
  window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
}

/**
 * Read device pixels back from the page canvas through a scratch copy, so the
 * page's own context does not collect repeated-readback warnings. The scratch
 * canvas is created on first use, once the page and screen exist.
 */
let scratch = null;
let scratchContext = null;

function readRegion(x, y, width, height) {
  if (!scratch) {
    scratch = document.createElement('canvas');
    scratch.width = screen.page.canvas.width;
    scratch.height = screen.page.canvas.height;
    scratchContext = scratch.getContext('2d', { willReadFrequently: true });
  }

  scratchContext.clearRect(0, 0, scratch.width, scratch.height);
  scratchContext.drawImage(screen.page.canvas, 0, 0);
  return scratchContext.getImageData(x, y, width, height);
}

/** Count pixels that are brighter than the black page. */
function litCount(image) {
  let count = 0;
  for (let index = 0; index < image.data.length; index += 4) {
    if (image.data[index] + image.data[index + 1] + image.data[index + 2] > 60) count += 1;
  }
  return count;
}

function renderResults() {
  const failed = results.filter((result) => !result.ok);
  const lines = ['wdos browser paces — what the headless checks cannot see', ''];

  for (const result of results) {
    lines.push(`${result.ok ? 'ok  ' : 'FAIL'}  ${result.name}`);
    if (!result.ok) {
      const message = String(result.error?.message ?? result.error);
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

async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, error });
  }
  renderResults();
}

function makeImage(width, height, paint) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  paint(canvas.getContext('2d'));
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

const atlas = await loadFontAtlas();
const screen = createDisplaySystem({ atlas });
const manager = screen.manager;
screen.start();

/** Text layer on 3 over a solid background on 7. */
function baseStack() {
  manager.reset({ 3: displayMode.text, 7: displayMode.solidColor });
  manager.display(7).color = color.black;
  return manager.text;
}

/* ------------------------------------------------------------------ checks */

await check('atlas / the CP437 atlas is fetched and decoded', () => {
  equal(atlas.image.width, 128, 'the decoded atlas is 128 device pixels wide');
  equal(atlas.image.height, 192, 'the decoded atlas is 192 device pixels tall');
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
    manager.display(7).color = color.black;
    manager.setMode(3, mode);
    const display = manager.display(3);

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

await check('render / all 256 glyphs rasterise to distinct cells', async () => {
  const text = baseStack();
  assert(text.cols >= 16 && text.rows >= 16, 'enlarge the window to fit a 16x16 sheet');

  text.cursorVisible = false;
  for (let code = 0; code < 256; code += 1) {
    const column = code % 16;
    const row = Math.floor(code / 16);
    text.setCell(column, row, code);
    text.setCellColor(column, row, color.white, color.black);
  }
  await painted();

  const dpr = screen.page.dpr;
  const sheet = readRegion(0, 0, 16 * 8 * dpr, 16 * 12 * dpr);
  const patterns = new Map();
  let blank = 0;

  for (let row = 0; row < 16; row += 1) {
    for (let column = 0; column < 16; column += 1) {
      const bits = [];
      for (let y = 0; y < 12 * dpr; y += 1) {
        const start = ((row * 12 * dpr + y) * sheet.width + column * 8 * dpr) * 4;
        for (let x = 0; x < 8 * dpr; x += 1) {
          const index = start + x * 4;
          bits.push(
            sheet.data[index] + sheet.data[index + 1] + sheet.data[index + 2] > 60 ? '1' : '0',
          );
        }
      }

      const key = bits.join('');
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
    'no visible glyph shares another glyph\'s pixels',
  );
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
globalThis.wdosPaces = { screen, results, atlas };
