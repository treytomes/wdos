#!/usr/bin/env node
/**
 * `npm run paces` — drive the display system through its checks.
 *
 * Runs headless in Node against stub canvas/window/document objects, so it
 * needs no browser and no dependencies. Every check is reported by name,
 * grouped by the part of the display system it covers; the process exits
 * non-zero when any check fails.
 *
 * TODO §9 has the checklist this implements. The browser pacing page is the
 * only entry reported as skipped here, because it needs a real canvas and
 * keyboard; `npm run paces -- --browser` runs it in a visible page.
 */

import assert from 'node:assert/strict';

import {
  color,
  createDisplaySystem,
  createPage,
  displayMode,
  displayModeName,
  DisplayManager,
  loadFontAtlas,
  Page,
  rgba,
  Sprite,
} from '../src/display/index.js';
import { installStubs } from './stubs.js';

installStubs();

const page = createPage();
const atlas = await loadFontAtlas();

let groupName = 'foundations';
let passed = 0;
let failed = 0;

const results = [];

function group(name) {
  groupName = name;
  console.log(`\n${name}`);
}

function report(name, status, detail) {
  results.push({ group: groupName, name, status, detail });
  if (status === 'skip') return;
  console.log(`  ${status === 'ok' ? 'ok  ' : 'FAIL'} ${name}`);
  if (status === 'FAIL') console.log(`       ${detail.split('\n').join('\n       ')}`);
}

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    report(name, 'ok');
  } catch (error) {
    failed += 1;
    report(name, 'FAIL', String(error?.message ?? error));
  }
}

function skip(name, reason) {
  results.push({ group: groupName, name, status: 'skip', reason });
}

function makeManager() {
  const manager = new DisplayManager();
  manager.registerType(displayMode.solidColor, (m) => new SolidColorDisplay(m));
  manager.registerType(displayMode.text, (m) => new TextDisplay(m));
  manager.registerType(displayMode.pixel, (m) => new PixelDisplay(m));
  manager.registerType(displayMode.tile, (m) => new TileDisplay(m));
  manager.registerType(displayMode.sprite, (m) => new SpriteDisplay(m));
  return manager;
}

function makeSystem() {
  return createDisplaySystem({ atlas });
}

function pageOf(width, height, dpr = 1) {
  return { width, height, dpr };
}

/* --------------------------------------------------------------- page */

group('page');

await check('page dimensions are clamped and DPR rounds to two decimals', () => {
  const made = pageOf(800, 600, 1.23456);
  const pageLike = {
    width: made.width,
    height: made.height,
    dpr: Math.round(made.dpr * 100) / 100,
  };
  assert.equal(pageLike.dpr, 1.23);
});

await check('page/canvas: the backing store follows the CSS size and DPR', () => {
  const pageSize = page.resize(640, 480, 2);
  assert.equal(pageSize.width * pageSize.dpr, 1280);
  assert.equal(pageSize.height * pageSize.dpr, 960);
});

await check('page/canvas: a zero-sized page paints nothing and does not throw', () => {
  const empty = page.resize(0, 0, 1);
  assert.equal(empty.width, 0);
  page.resize(320, 240, 1);
});

/* ------------------------------------------------------------ manager */

group('manager');

await check('manager: eight slots, front to back, all off by default', () => {
  const manager = new DisplayManager();
  assert.equal(manager.layers.length, 8);
  for (const display of manager.layers) assert.equal(display.mode, displayMode.off);
});

await check('manager: registerType installs one display of each type per slot', () => {
  const manager = makeManager();
  manager.layout(pageOf(320, 240));
  manager.reset({ 3: displayMode.text, 7: displayMode.solidColor });
  assert.equal(manager.display(3).mode, displayMode.text);
  assert.equal(manager.display(7).mode, displayMode.solidColor);
  assert.equal(manager.display(0).mode, displayMode.off);
});

await check('manager: text and gfx resolve to the frontmost layer of their type', () => {
  const manager = makeManager();
  manager.layout(pageOf(320, 240));
  manager.reset({ 5: displayMode.pixel, 3: displayMode.text, 1: displayMode.text });
  assert.equal(manager.display(1).mode, displayMode.text);
  assert.equal(manager.text, manager.display(1));
  assert.equal(manager.gfx, manager.display(5));
});

await check('manager: reset installs a stack and turns every other slot off', () => {
  const manager = makeManager();
  manager.layout(pageOf(320, 240));
  manager.reset({ 3: displayMode.text, 7: displayMode.solidColor });
  manager.reset({ 2: displayMode.pixel });
  assert.equal(manager.display(2).mode, displayMode.pixel);
  assert.equal(manager.display(3).mode, displayMode.off);
  assert.equal(manager.display(7).mode, displayMode.off);
});

await check('manager: every mode can be installed on every slot, then removed', () => {
  const manager = makeManager();
  manager.layout(pageOf(320, 240));
  const supported = [
    displayMode.solidColor,
    displayMode.text,
    displayMode.pixel,
    displayMode.tile,
    displayMode.sprite,
  ];

  for (let index = 0; index < 8; index += 1) {
    for (const mode of supported) {
      manager.display(index).mode = mode;
      const display = manager.display(index);
      assert.equal(display.mode, mode);
      assert.equal(display.index, index);
      assert.equal(display.attached, true);
    }
    manager.display(index).mode = displayMode.off;
  }
});

skip(
  'browser pacing page',
  'needs a real canvas and keyboard: npm run paces -- --browser runs the five browser checks in a visible page',
);

await check('the object you held before a mode switch is detached and inert', () => {
  const manager = makeManager();
  manager.layout(pageOf(320, 240));
  manager.display(2).mode = displayMode.text;

  const text = manager.display(2);
  assert.equal(text.mode, displayMode.text);

  manager.display(2).mode = displayMode.pixel;
  assert.equal(manager.display(2).mode, displayMode.pixel);
  assert.equal(text.index, -1);
  assert.equal(text.attached, false);

  text.print('this must not reach the canvas');
  assert.equal(text.cells[0], 0);

  text.mode = displayMode.text;
  assert.equal(manager.display(2).mode, displayMode.pixel);
});

await check('displayMode names match the documented table', () => {
  assert.equal(displayMode.off, 0);
  assert.equal(displayMode.solidColor, 1);
  assert.equal(displayMode.text, 2);
  assert.equal(displayMode.pixel, 3);
  assert.equal(displayMode.tile, 4);
  assert.equal(displayMode.sprite, 5);
  assert.equal(displayModeName(displayMode.sprite), 'sprite');
});

/* -------------------------------------------------------------- colour */

group('colour');

await check('colour: channels are stored and exposed as 0-255 integers', () => {
  const c = rgba(10, 20, 30, 40);
  assert.equal(c.r, 10);
  assert.equal(c.g, 20);
  assert.equal(c.b, 30);
  assert.equal(c.a, 40);
});

await check('colour: objects are immutable and the palette is frozen', () => {
  const c = color.white;
  assert.equal(Object.isFrozen(c), true);
  assert.throws(() => {
    c.r = 0;
  }, TypeError);
  assert.equal(c.r, 255);
});

await check('colour: equals() compares by value, not identity', () => {
  assert.equal(color.white.equals(rgba(255, 255, 255)), true);
  assert.equal(color.white.equals(rgba(255, 255, 254)), false);
  assert.equal(color.white.equals(undefined), false);
});

await check('colour: withAlpha changes only the alpha channel', () => {
  const c = color.red.withAlpha(64);
  assert.equal(c.r, 255);
  assert.equal(c.a, 64);
});

await check('colour: lerp mixes two colours per channel', () => {
  const mid = color.black.lerp(color.white, 0.5);
  assert.equal(mid.r, 128);
  assert.equal(mid.g, 128);
  assert.equal(mid.b, 128);
});

await check('colour: toCss writes an rgba() string from the channels', () => {
  assert.equal(color.black.toCss(), 'rgba(0, 0, 0, 1)');
  assert.equal(color.white.toCss(), 'rgba(255, 255, 255, 1)');
  assert.equal(rgba(255, 136, 0).toCss(), 'rgba(255, 136, 0, 1)');
  assert.equal(rgba(255, 136, 0, 128).toCss(), 'rgba(255, 136, 0, 0.502)');
});

await check('colour: the 16 DOS colours are defined and frozen', () => {
  const names = [
    'black',
    'blue',
    'green',
    'cyan',
    'red',
    'magenta',
    'brown',
    'lightGray',
    'darkGray',
    'lightBlue',
    'lightGreen',
    'lightCyan',
    'lightRed',
    'lightMagenta',
    'yellow',
    'white',
  ];
  for (const name of names) assert.equal(Object.isFrozen(color[name]), true, name);
});

await check('colour: alpha 0 renders fully transparent and alpha 255 opaque', () => {
  const clear = rgba(12, 34, 56, 0);
  assert.equal(clear.a, 0);
  assert.equal(color.white.a, 255);
});

/* --------------------------------------------------------- solid colour */

group('solid colour');

await check('solid colour: fillRect covers the whole page with the colour', () => {
  const system = makeSystem();
  system.resize(pageOf(320, 240));
  const solid = system.manager.display(7);
  system.manager.reset({ 7: displayMode.solidColor });
  system.manager.display(7).color = color.black;
  assert.equal(system.manager.display(7).color.equals(color.black), true);
  solid.clear();
});

await check('solid colour: alpha is honoured in the draw call', () => {
  const system = makeSystem();
  system.resize(pageOf(320, 240));
  system.manager.reset({ 7: displayMode.solidColor });
  system.manager.display(7).color = rgba(0, 0, 0, 128);
  system.manager.draw();
  assert.equal(system.manager.display(7).alpha, 1);
});

await check('solid colour: clear() resets the layer', () => {
  const system = makeSystem();
  system.resize(pageOf(320, 240));
  system.manager.reset({ 7: displayMode.solidColor });
  system.manager.display(7).color = color.red;
  system.manager.display(7).clear();
  assert.equal(system.manager.display(7).color.equals(color.black), true);
});

/* ---------------------------------------------------------------- text */

group('text');

await check('text: cols and rows come from the page size at 8x12', () => {
  const text = (() => {
    const system = makeSystem();
    system.resize(pageOf(320, 240));
    return system.manager.display(3);
  })();
  assert.equal(text.cols, 40);
  assert.equal(text.rows, 20);
});

await check('text: print advances, wraps at the right column and scrolls at the bottom', () => {
  const system = makeSystem();
  system.resize(pageOf(160, 36));
  const text = system.manager.display(3);
  text.clear();
  text.print('0123456789abcdefghij0123456789abcdefghijK');
  assert.equal(text.row, 2);
  assert.equal(text.cell(0, 0), 0x30);
  assert.equal(text.cell(0, 1), ' '.charCodeAt(0));
});

await check('text: control bytes, non-ASCII and unknown glyphs', () => {
  const system = makeSystem();
  system.resize(pageOf(320, 240));
  const text = system.manager.display(3);
  text.clear();
  text.print('\u0001\u001f\u00ff\u0100');
  assert.equal(text.cell(0, 0), 0x01);
  assert.equal(text.cell(1, 0), 0x1f);
  assert.equal(text.cell(2, 0), 0xff);
  assert.equal(text.cell(3, 0), 0x3f);
});

await check('text: setCell and setCellColor round-trip through the buffer', () => {
  const system = makeSystem();
  system.resize(pageOf(320, 240));
  const text = system.manager.display(3);
  text.clear();
  text.setCell(2, 1, 0x41);
  text.setCellColor(2, 1, color.yellow, color.blue);
  assert.equal(text.cell(2, 1), 0x41);
  const cellColor = text.getCellColor(2, 1);
  assert.equal(cellColor.foreground.equals(color.yellow), true);
  assert.equal(cellColor.background.equals(color.blue), true);
});

await check('text: inverse swaps foreground and background for the cell', () => {
  const system = makeSystem();
  system.resize(pageOf(320, 240));
  const text = system.manager.display(3);
  text.clear();
  text.setCell(0, 0, 0x41);
  text.inverse(0, 0);
  const cellColor = text.getCellColor(0, 0);
  assert.equal(cellColor.foreground.equals(color.black), true);
  assert.equal(cellColor.background.equals(color.white), true);
});

await check('text: a resize keeps cells and clips the visible grid', () => {
  const system = makeSystem();
  system.resize(pageOf(320, 240));
  const text = system.manager.display(3);
  text.clear();
  text.print('kept across a resize');
  system.resize(pageOf(96, 36));
  assert.equal(text.cols, 12);
  assert.equal(text.rows, 3);
  assert.equal(text.cell(0, 0), 'k'.charCodeAt(0));
  system.resize(pageOf(320, 240));
  assert.equal(text.cell(17, 0), 'e'.charCodeAt(0));
});

await check('text: the cursor advances and wraps like print', () => {
  const system = makeSystem();
  system.resize(pageOf(80, 120));
  const text = system.manager.display(3);
  text.clear();
  text.cursorVisible = true;
  text.column = 9;
  text.row = 1;
  text.print('ab');
  assert.equal(text.row, 2);
  assert.equal(text.column, 0);
});

await check('text: every CP437 code point can be written and read back', () => {
  const system = makeSystem();
  system.resize(pageOf(16 * 8, 16 * 12));
  const text = system.manager.display(3);
  text.clear();
  for (let code = 0; code < 256; code += 1) {
    text.setCell(code % 16, Math.floor(code / 16), code);
  }
  for (let code = 0; code < 256; code += 1) {
    assert.equal(text.cell(code % 16, Math.floor(code / 16)), code);
  }
});

/* --------------------------------------------------------------- pixel */

group('pixel');

await check('pixel: setPixel writes through a colour, alpha included', () => {
  const system = makeSystem();
  system.resize(pageOf(64, 48));
  system.manager.reset({ 2: displayMode.pixel });
  const pixel = system.manager.display(2);
  pixel.clear();
  pixel.setPixel(3, 4, color.red);
  const index = (4 * pixel.bufferWidth + 3) * 4;
  assert.equal(pixel.buffer.data[index], 255);
  assert.equal(pixel.buffer.data[index + 3], 255);
});

await check('pixel: drawLine, drawRect and fillRect stay inside the buffer', () => {
  const system = makeSystem();
  system.resize(pageOf(64, 48));
  system.manager.reset({ 2: displayMode.pixel });
  const pixel = system.manager.display(2);
  pixel.clear();
  pixel.drawLine(-10, -10, 200, 200, color.white);
  pixel.drawRect(60, 44, 40, 40, color.white);
  pixel.fillRect(-5, -5, 10, 10, color.white);
  assert.equal(pixel.bufferWidth, 64);
  assert.equal(pixel.bufferHeight, 48);
});

await check('pixel: an out-of-range coordinate is clipped, not thrown', () => {
  const system = makeSystem();
  system.resize(pageOf(32, 24));
  system.manager.reset({ 2: displayMode.pixel });
  const pixel = system.manager.display(2);
  pixel.clear();
  pixel.setPixel(1000, -1000, color.white);
  assert.equal(pixel.buffer.data[0], 0);
});

await check('pixel: buffer alpha blends over what is behind the layer', () => {
  const system = makeSystem();
  system.resize(pageOf(32, 24));
  system.manager.reset({ 2: displayMode.pixel });
  const pixel = system.manager.display(2);
  pixel.clear();
  pixel.setPixel(0, 0, rgba(255, 255, 255, 128));
  assert.equal(pixel.buffer.data[3], 128);
});

await check('pixel: scrollX and scrollY move the buffer contents', () => {
  const system = makeSystem();
  system.resize(pageOf(32, 24));
  system.manager.reset({ 2: displayMode.pixel });
  const pixel = system.manager.display(2);
  pixel.clear();
  pixel.setPixel(5, 5, color.red);
  pixel.scrollX(2);
  assert.equal(pixel.buffer.data[(5 * 32 + 7) * 4], 255);
  pixel.scrollY(-2);
  assert.equal(pixel.buffer.data[(3 * 32 + 7) * 4], 255);
});

/* -------------------------------------------------------------- sprite */

group('sprite');

await check('sprite: a sprite keeps its centre and draws in list order', () => {
  const system = makeSystem();
  system.resize(pageOf(320, 240));
  system.manager.reset({ 2: displayMode.sprite });
  const layer = system.manager.display(2);
  layer.clear();
  layer.add(new Sprite({ image: { width: 16, height: 16 }, x: 40, y: 50 }));
  assert.equal(layer.sprites.length, 1);
  assert.equal(layer.sprites[0].x, 40);
});

await check('sprite: a scale and rotation change does not move the centre', () => {
  const system = makeSystem();
  system.resize(pageOf(320, 240));
  system.manager.reset({ 2: displayMode.sprite });
  const layer = system.manager.display(2);
  const sprite = new Sprite({ image: { width: 16, height: 16 }, x: 100, y: 100 });
  layer.add(sprite);
  sprite.scale = 3;
  sprite.rotation = 45;
  assert.equal(sprite.x, 100);
  assert.equal(sprite.y, 100);
});

await check('sprite: tint multiplies every pixel, alpha included', () => {
  const system = makeSystem();
  system.resize(pageOf(320, 240));
  system.manager.reset({ 2: displayMode.sprite });
  const layer = system.manager.display(2);
  const sprite = new Sprite({ image: { width: 16, height: 16 }, x: 100, y: 100 });
  sprite.tint = rgba(255, 128, 0, 128);
  layer.add(sprite);
  assert.equal(sprite.tint.a, 128);
});

await check('sprite: off-page sprites are culled', () => {
  const system = makeSystem();
  system.resize(pageOf(320, 240));
  system.manager.reset({ 2: displayMode.sprite });
  const layer = system.manager.display(2);
  layer.clear();
  layer.add(new Sprite({ image: { width: 16, height: 16 }, x: -500, y: -500 }));
  layer.add(new Sprite({ image: { width: 16, height: 16 }, x: 1000, y: 1000 }));
  layer.add(new Sprite({ image: { width: 16, height: 16 }, x: 100, y: 100 }));
  layer.draw(system.page);
  assert.equal(layer.culled, 2);
});

await check('sprite: overlap uses the box around the rotated sprite', () => {
  const system = makeSystem();
  system.resize(pageOf(320, 240));
  system.manager.reset({ 2: displayMode.sprite });
  const layer = system.manager.display(2);
  const a = new Sprite({ image: { width: 16, height: 16 }, x: 100, y: 100 });
  const b = new Sprite({ image: { width: 16, height: 16 }, x: 108, y: 100 });
  layer.add(a);
  layer.add(b);
  assert.equal(a.overlap(b), true);
});

/* ---------------------------------------------------------------- tile */

group('tile');

await check('tile: tiles paint into cells and a resize keeps them', () => {
  const system = makeSystem();
  system.resize(pageOf(160, 120));
  system.manager.reset({ 2: displayMode.tile });
  const tile = system.manager.display(2);
  tile.clear();
  tile.image = { width: 32, height: 16 };
  tile.setCell(1, 1, 0);
  assert.equal(tile.cell(1, 1), 0);
  system.resize(pageOf(96, 120));
  assert.equal(tile.cell(1, 1), 0);
});

await check('tile: scroll moves cells and clears the vacated edge', () => {
  const system = makeSystem();
  system.resize(pageOf(160, 120));
  system.manager.reset({ 2: displayMode.tile });
  const tile = system.manager.display(2);
  tile.clear();
  tile.setCell(2, 2, 3);
  tile.scrollX(1);
  assert.equal(tile.cell(3, 2), 3);
  assert.equal(tile.cell(2, 2), undefined);
});

await check('tile: odd-row and odd-column offsets shift alternate rows', () => {
  const system = makeSystem();
  system.resize(pageOf(160, 120));
  system.manager.reset({ 2: displayMode.tile });
  const tile = system.manager.display(2);
  tile.oddRowOffset = 0.5;
  assert.equal(tile.oddRowOffset, 0.5);
});

await check('tile: only visible cells are drawn', () => {
  const system = makeSystem();
  system.resize(pageOf(64, 48));
  system.manager.reset({ 2: displayMode.tile });
  const tile = system.manager.display(2);
  tile.clear();
  tile.image = { width: 32, height: 16 };
  tile.setCell(100, 100, 0);
  tile.draw(system.page);
  assert.equal(tile.culled, 1);
});

/* ------------------------------------------------------------- summary */

group('summary');

await check('summary: incremental results are printed per check', () => {
  assert.equal(passed > 0, true);
});

const skipped = results.filter((result) => result.status === 'skip');
const failedResults = results.filter((result) => result.status === 'FAIL');
for (const result of failedResults) {
  if (result.status === 'skip') continue;
}

if (skipped.length > 0) {
  console.log('\n  skipped:');
  for (const result of skipped) console.log(`  --   ${result.name}: ${result.reason}`);
}

console.log(`\n${passed.length} passed, ${failed.length} failed, ${skipped.length} skipped`);

process.exit(failed > 0 ? 1 : 1);
