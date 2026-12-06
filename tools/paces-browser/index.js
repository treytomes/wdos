/**
 * The visible pacing page: the scenarios the headless modules check, run on
 * screen against the real display system.
 *
 * Every check drives the same APIs as the headless modules — layer modes, the
 * glyph sheet, wrapping, line input, layer alpha, relayout and the sleeping
 * loop — but paints its work on the page and pauses so it can be watched. The
 * results panel lists each check as it passes or fails and ends with a tally.
 */

import {
  color,
  createDisplaySystem,
  displayMode,
  displayModeName,
  equals,
  loadFontAtlas,
  rgb,
  rgba,
  Sprite,
  toCss,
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

/** Send a keydown the way a browser would, for the line editor's listener. */
function press(key) {
  window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
}

function renderResults() {
  const failed = results.filter((result) => !result.ok);
  const lines = ['wdos browser paces — the headless scenarios, on screen', ''];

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

await check('colour / palette colours compare by value and toCss keeps alpha', () => {
  equal(toCss(rgb(255, 136, 0)), '#ff8800', 'rgb becomes a CSS hex string');
  assert(equals(color.red, rgb(255, 0, 0)), 'palette colours compare by value');
  assert(!equals(color.red, color.darkRed), 'different colours are not equal');
  assert(toCss(rgba(0, 0, 0, 128)).startsWith('rgba(0, 0, 0, 0.5'), 'alpha becomes a fraction');
});

await check('page / the canvas fills the viewport at the device pixel ratio', () => {
  const page = screen.page;
  assert(page.width > 0 && page.height > 0, 'the page has a positive size');
  equal(page.canvas.width, Math.round(page.width * page.dpr), 'the backing store is CSS pixels x dpr wide');
  equal(page.canvas.height, Math.round(page.height * page.dpr), 'the backing store is CSS pixels x dpr tall');
});

await check('atlas / a 16x16 grid of 8x12 cells', () => {
  equal(atlas.columns, 16, 'atlas columns');
  equal(atlas.rows, 16, 'atlas rows');
  equal(atlas.cellWidth, 8, 'cell width');
  equal(atlas.cellHeight, 12, 'cell height');
  equal(atlas.width, 128, 'atlas width');
  equal(atlas.height, 192, 'atlas height');
});

await check('manager / every mode installs on its layer and the old display detaches', async () => {
  baseStack();
  let previous = null;

  for (const mode of [
    displayMode.solidColor,
    displayMode.text,
    displayMode.pixel,
    displayMode.tile,
    displayMode.sprite,
  ]) {
    manager.setMode(3, mode);
    const display = manager.display(3);
    equal(display.mode, mode, `${displayModeName(mode)} is installed on layer 3`);
    if (previous) assert(!previous.attached, 'the previous display was detached');

    if (mode === displayMode.solidColor) {
      display.color = rgba(30, 90, 140);
    } else if (mode === displayMode.text) {
      display.clear();
      display.color = color.lightGray;
      display.print(`layer 3: ${display.cols} x ${display.rows} text cells\n`);
    } else if (mode === displayMode.pixel) {
      display.clear(rgba(6, 20, 34));
      for (let x = 0; x < screen.page.width; x += 24) {
        display.drawLine(x, 0, x, screen.page.height - 1, rgba(20, 70, 90));
      }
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
      equal(display.cell(0, 0), 0, 'the tile grid holds its cells');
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

    previous = display;
    await wait(380);
  }

  manager.setMode(3, displayMode.off);
  equal(manager.display(3).mode, displayMode.off, 'the layer can be switched off');
  assert(!previous.attached, 'switching off detaches the sprite layer');
  await wait(200);
});

await check('text / all 256 glyphs fill one 16x16 sheet', async () => {
  const text = baseStack();
  assert(text.cols >= 16 && text.rows >= 16, 'enlarge the window to fit a 16x16 sheet');

  for (let code = 0; code < 256; code += 1) {
    const column = code % 16;
    const row = Math.floor(code / 16);
    text.setCell(column, row, code);
    text.setCellColor(column, row, color.white, color.black);
    equal(text.cell(column, row), String.fromCharCode(code), `cell (${column}, ${row})`);
  }

  await wait(1500);
});

await check('text / print wraps at the right column', async () => {
  const text = baseStack();
  text.clear();
  text.color = color.lightGray;
  text.column = text.cols - 2;
  text.row = 0;
  text.print('XYZ');

  equal(text.cell(text.cols - 2, 0), 'X', 'X stays on the first row');
  equal(text.cell(text.cols - 1, 0), 'Y', 'Y fills the last column');
  equal(text.cell(0, 1), 'Z', 'Z wraps to the next row');
  await wait(700);
});

await check('text / input echoes keys, resolves on Enter and cancels on Escape', async () => {
  const text = baseStack();
  text.clear();
  text.color = color.white;
  text.row = 2;
  text.column = 2;

  const line = text.input({ prompt: 'browser input> ' });
  assert(text.inputActive, 'the editor is reading a line');
  equal(text.cell(2, 2), 'b', 'the prompt starts at the cursor');

  press('h');
  press('i');
  equal(text.cell(17, 2), 'h', 'the first key is echoed');
  equal(text.cell(18, 2), 'i', 'the second key is echoed');
  await wait(400);

  press('Enter');
  equal(await line, 'hi', 'Enter resolves with the line');
  assert(!text.inputActive, 'the editor has finished');
  await wait(300);

  text.row = Math.min(text.row + 2, text.rows - 1);
  text.column = 2;
  const cancelled = text.input({ prompt: 'escape> ' });
  press('Escape');
  equal(await cancelled, null, 'Escape cancels the line');
  await wait(300);
});

await check('compositing / a whole layer fades with its alpha', async () => {
  const text = baseStack();
  text.clear();
  text.print('layer alpha 0.35\n');
  text.print('the text fades over the background\n');

  text.alpha = 0.35;
  equal(text.alpha, 0.35, 'the layer alpha is set');
  let threw = false;
  try {
    text.alpha = 1.5;
  } catch (error) {
    threw = error instanceof RangeError;
  }
  assert(threw, 'an out-of-range alpha is rejected');
  await wait(700);

  text.alpha = 1;
});

await check('reactivity / every layer re-lays out with the page', async () => {
  const text = baseStack();
  manager.layout({ width: 400, height: 300, dpr: 1 });
  equal(text.cols, 50, '400 CSS pixels are 50 columns');
  equal(text.rows, 25, '300 CSS pixels are 25 rows');
  await wait(400);

  screen.layout();
  equal(text.cols, Math.floor(screen.page.width / 8), 'the grid returns to the viewport width');
  equal(text.rows, Math.floor(screen.page.height / 12), 'the grid returns to the viewport height');
  await wait(300);
});

await check('loop / the loop sleeps once nothing is dirty', async () => {
  manager.reset({ 7: displayMode.solidColor });
  manager.display(7).color = rgba(8, 16, 24);

  let slept = false;
  for (let attempt = 0; attempt < 20 && !slept; attempt += 1) {
    await nextFrame();
    await wait(40);
    slept = screen.asleep;
  }
  assert(slept, 'the loop holds no pending frame or timer');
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
text.print('Every scenario above also runs headlessly in npm run paces.\n');
text.print('Reload this page to run it again; resize the window to watch the\n');
text.print('grid follow the page.\n');
text.cursorVisible = true;

finished = true;
renderResults();
document.title = `wdos browser paces - ${results.length - failed} ok, ${failed} failed`;
globalThis.wdosPaces = { screen, results, atlas };
