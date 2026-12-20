#!/usr/bin/env node
/**
 * `npm run paces` — drive the display system through its checks.
 *
 * Runs headless in Node against the fixtures in `tools/paces-fixtures.mjs`, so
 * it needs no browser and no dependencies. Every check is reported by name,
 * grouped by the part of the display system it covers; the process exits
 * non-zero when any check fails.
 *
 * This module covers color, the page, the manager, solid color, text and the
 * loop; `tools/paces-layers.mjs` covers the pixel, sprite and tile layers.
 * TODO §9 has the checklist it implements. The browser pacing page is the only
 * entry reported as skipped here, because it needs a real canvas and keyboard;
 * `npm run paces -- --browser` runs it in a visible page.
 */

import assert from 'node:assert/strict';

import {
  color,
  createDisplaySystem,
  createPage,
  displayMode,
  DisplayManager,
  equals,
  lerp,
  rgb,
  rgba,
  SolidColorDisplay,
  TextDisplay,
  toCss,
  withAlpha,
} from '../src/display/index.js';
import {
  ATLAS,
  check,
  draws,
  group,
  makeCanvas,
  makeContext,
  makeDocument,
  makeManager,
  makeWindow,
  pageOf,
  report,
  renderText,
  skip,
  textAt,
} from './paces-fixtures.mjs';

/* ----------------------------------------------------------------- color */

group('color');

await check('Color objects are frozen and every channel is a 0-255 integer', () => {
  const value = rgb(1, 2, 3);
  assert.ok(Object.isFrozen(value));
  assert.deepEqual({ ...value }, { r: 1, g: 2, b: 3, a: 255 });
  assert.throws(() => rgb(256, 0, 0), RangeError);
  assert.throws(() => rgb(1.5, 0, 0), RangeError);
  assert.throws(() => rgba(0, 0, 0, -1), RangeError);
  // @ts-expect-error deliberately passing a string channel, to check the range guard
  assert.throws(() => rgb('1', 2, 3), RangeError);
});

await check('equals, withAlpha and lerp work on values, not identity', () => {
  assert.equal(equals(rgb(1, 2, 3), rgb(1, 2, 3)), true);
  assert.equal(equals(rgb(1, 2, 3), rgb(1, 2, 4)), false);
  assert.equal(equals(rgb(1, 2, 3), '#010203'), false);
  assert.equal(withAlpha(color.red, 51).a, 51);
  assert.deepEqual({ ...lerp(color.black, color.white, 0.5) }, { r: 128, g: 128, b: 128, a: 255 });
  // @ts-expect-error deliberately passing a color name, to check the guard
  assert.throws(() => lerp(color.black, 'white', 0.5), TypeError);
});

await check('toCss is the only string conversion and keeps alpha', () => {
  assert.equal(toCss(color.red), 'rgba(170, 0, 0, 1)');
  assert.equal(toCss(color.clear), 'rgba(0, 0, 0, 0)', 'alpha 0 is fully transparent');
  assert.equal(toCss(rgba(1, 2, 3, 51)), 'rgba(1, 2, 3, 0.2)');
  assert.equal(toCss(color.red), toCss(rgb(170, 0, 0)));
  // @ts-expect-error deliberately passing a color name, to check the guard
  assert.throws(() => toCss('red'), /color object/);
  // @ts-expect-error deliberately passing a CSS string, to check the guard
  assert.throws(() => toCss('#ff0000'), /color object/);
});

/* ------------------------------------------------------------------- page */

group('page');

await check('the page follows the viewport and scales the backing store', () => {
  const canvas = makeCanvas();
  const page = createPage({
    canvas,
    window: makeWindow({ width: 800, height: 600, dpr: 2 }),
    document: makeDocument(),
  });
  assert.equal(page.width, 800);
  assert.equal(page.height, 600);
  assert.equal(page.dpr, 2);
  assert.equal(canvas.width, 1600);
  assert.equal(canvas.height, 1200);
  assert.equal(canvas.style.position, 'fixed');
  assert.equal(canvas.style.imageRendering, 'pixelated');
});

await check('resize and DPR changes are detected, sub-pixel noise is not', () => {
  const canvas = makeCanvas();
  const win = makeWindow({ width: 800, height: 600, dpr: 1 });
  const page = createPage({ canvas, window: win, document: makeDocument() });

  let resizes = 0;
  page.onResize(() => {
    resizes += 1;
  });

  assert.equal(page.poll(), false, 'no change on the first poll');
  win.innerWidth = 1024;
  assert.equal(page.poll(), true);
  assert.equal(page.width, 1024);
  assert.equal(page.poll(), false, 'the same size is not a change');

  win.devicePixelRatio = 2;
  assert.equal(page.poll(), true);
  assert.equal(canvas.width, 2048);

  win.devicePixelRatio = 2.004;
  assert.equal(page.poll(), false, 'sub-pixel DPR changes are ignored');
  assert.equal(resizes, 2);
});

/* ---------------------------------------------------------------- manager */

group('manager');

await check('eight slots, front-to-back accessors and bounds', () => {
  const manager = makeManager();
  manager.layout(pageOf(800, 600));
  manager.reset({ 3: displayMode.text, 7: displayMode.solidColor });

  assert.equal(manager.layerCount, 8);
  assert.equal(manager.display(3).mode, displayMode.text);
  assert.equal(manager.display(7).mode, displayMode.solidColor);
  assert.equal(manager.display(0).mode, displayMode.off);
  assert.equal(manager.text, manager.display(3));
  assert.equal(manager.gfx, null);
  assert.throws(() => manager.display(8), RangeError);
  assert.throws(() => manager.display(-1), RangeError);
  assert.throws(() => manager.display(1.5), RangeError);
});

await check('every supported mode on every layer, re-fetched each time', () => {
  const manager = makeManager();
  manager.layout(pageOf(640, 480));
  const supported = [
    displayMode.off,
    displayMode.solidColor,
    displayMode.pixel,
    displayMode.sprite,
    displayMode.text,
    displayMode.tile,
  ];

  for (let index = 0; index < manager.layerCount; index += 1) {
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

  const stale = manager.display(2);
  assert.equal(stale.attached, true);

  stale.mode = displayMode.off;
  assert.equal(stale.attached, false);
  assert.throws(() => {
    stale.mode = displayMode.text;
  }, /not installed/);
  assert.equal(manager.display(2).mode, displayMode.off);
  assert.equal(stale.index, -1);
});

await check('off-screen displays install into a slot and adopt the page', () => {
  const manager = makeManager();
  manager.layout(pageOf(160, 120));

  const layer = /** @type {TextDisplay} */ (manager.create(displayMode.text));
  assert.equal(layer.attached, false);
  assert.equal(layer.cols, 80, 'a fresh display keeps its 80x25 default');

  layer.install(4);
  assert.equal(layer.index, 4);
  assert.equal(manager.display(4), layer);
  assert.equal(layer.cols, 20);
  assert.equal(layer.rows, 10);
  assert.throws(() => layer.install(5), /already installed/);
  assert.throws(
    () => manager.install(5, new TextDisplay({ atlas: ATLAS })),
    /not created by this display manager/,
  );
});

await check('reset restores a stack and unknown modes are rejected', () => {
  const manager = makeManager();
  manager.layout(pageOf(400, 300));
  manager.reset({ 0: displayMode.text, 7: displayMode.solidColor });
  assert.equal(manager.display(0).mode, displayMode.text);

  manager.reset();
  assert.equal(manager.display(0).mode, displayMode.off);
  assert.equal(manager.display(7).mode, displayMode.solidColor);
  assert.throws(() => {
    manager.display(1).mode = 42;
  }, RangeError);
});

/* ---------------------------------------------------------- solid color */

group('solid color');

await check('fills the page with a color object, alpha included', () => {
  const manager = makeManager();
  manager.layout(pageOf(400, 300));
  manager.reset({ 7: displayMode.solidColor });

  const display = /** @type {SolidColorDisplay} */ (manager.display(7));
  display.color = rgba(10, 20, 30, 128);

  const context = makeContext();
  manager.render(context, pageOf(400, 300));
  assert.deepEqual(context.fills.at(-1), ['rgba(10, 20, 30, 0.502)', 0, 0, 400, 300]);
  assert.throws(() => {
    // @ts-expect-error deliberately passing a CSS string, to check the guard
    display.color = '#ff0000';
  }, TypeError);
});

/* ------------------------------------------------------------------- text */

group('text');

await check('the grid is derived from the page size', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(800, 600));
  assert.equal(text.cols, 100);
  assert.equal(text.rows, 50);

  text.layout(pageOf(733, 517));
  assert.equal(text.cols, 91, '733 / 8, floored');
  assert.equal(text.rows, 43, '517 / 12, floored');

  text.layout(pageOf(1, 1));
  assert.equal(text.cols, 1);
  assert.equal(text.rows, 1);
});

await check('print writes sequential glyphs at the cursor', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(800, 600));
  text.print('AB');

  const context = makeContext();
  renderText(text, context);
  assert.deepEqual(
    draws(context).map(({ sx, sy, dx, dy }) => [sx, sy, dx, dy]),
    [
      [(0x41 % 16) * 8, Math.floor(0x41 / 16) * 12, 0, 0],
      [(0x42 % 16) * 8, Math.floor(0x42 / 16) * 12, 8, 0],
    ],
  );
});

await check('print wraps at the right column and scrolls at the bottom', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(16, 24));

  text.print('ABC');
  let context = makeContext();
  renderText(text, context);
  assert.deepEqual(
    draws(context).map(({ dx, dy }) => [dx, dy]),
    [[0, 0], [8, 0], [0, 12]],
  );

  text.print('DE');
  context = makeContext();
  renderText(text, context);
  const cells = draws(context);
  assert.deepEqual(cells.map(({ dx, dy }) => [dx, dy]), [[0, 0], [8, 0], [0, 12]]);
  assert.deepEqual(
    cells.map(({ sx }) => sx),
    ['C', 'D', 'E'].map((char) => (char.charCodeAt(0) % 16) * 8),
  );
});

await check('newline and carriage return move the cursor', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(16, 24));

  text.print('A\nB');
  let context = makeContext();
  renderText(text, context);
  assert.deepEqual(draws(context).map(({ dx, dy }) => [dx, dy]), [[0, 0], [0, 12]]);

  text.clear();
  text.print('AB\rC');
  context = makeContext();
  renderText(text, context);
  assert.deepEqual(draws(context).map(({ dx, dy }) => [dx, dy]), [[0, 0], [8, 0]]);
  assert.deepEqual(
    draws(context).map(({ sx }) => sx),
    ['C', 'B'].map((char) => (char.charCodeAt(0) % 16) * 8),
  );
});

await check('horizontal tabs advance to eight-column stops across print calls', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(8 * 32, 12 * 3));
  text.print('a');
  text.print('\t');
  assert.equal(text.column, 8);
  text.print('c\tz');
  assert.equal(text.cell(0, 0), 'a');
  assert.equal(text.cell(8, 0), 'c');
  assert.equal(text.cell(16, 0), 'z');
  for (let col = 1; col < 8; col += 1) assert.equal(text.cell(col, 0), ' ');
  text.print('\r\tq');
  assert.equal(text.cell(8, 0), 'q', 'return resets tab positioning to the row start');
  text.print('\n\tq');
  assert.equal(text.cell(8, 1), 'q', 'newline also resets the stops');
});

await check('horizontal tabs stop at row edges and wrap pending full rows', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(8 * 10, 12 * 3));
  text.print('123456789\tc');
  assert.equal(text.cell(9, 0), ' ');
  assert.equal(text.cell(0, 1), 'c');
  text.print('123456789');
  text.print('\tx');
  assert.equal(text.cell(8, 2), 'x', 'a tab after a full row starts on the next row');
  text.layout(pageOf(8, 12 * 3));
  text.clear();
  text.print('a\tb');
  assert.equal(text.cell(0, 0), 'a');
  assert.equal(text.cell(0, 1), ' ');
  assert.equal(text.cell(0, 2), 'b', 'one-column grids still advance without looping');
});

await check('horizontal tab padding clears old glyphs with the current colors', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(8 * 16, 12 * 2));
  text.print('abcdefgh');
  text.color = color.red;
  text.backgroundColor = color.blue;
  text.print('\r\t');
  for (let col = 0; col < 8; col += 1) {
    assert.equal(text.cell(col, 0), ' ');
    assert.deepEqual(text.getCellColor(col, 0), { fg: color.red, bg: color.blue });
  }
  text.setCell(0, 1, 9);
  assert.equal(text.cell(0, 1), '\t', 'raw cell placement still addresses all CP437 glyphs');
});

await check('the full 256-glyph sheet maps to distinct, aligned atlas cells', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(8 * 17, 12 * 18));

  let sheet = '';
  for (let code = 0x20; code <= 0xff; code += 1) sheet += String.fromCharCode(code);

  const context = makeContext();
  text.print(sheet);
  renderText(text, context);

  const expected = [];
  for (let code = 0x21; code <= 0xff; code += 1) {
    expected.push([(code % 16) * 8, Math.floor(code / 16) * 12]);
  }
  assert.deepEqual(draws(context).map(({ sx, sy }) => [sx, sy]), expected);
  assert.equal(new Set(expected.map(String)).size, 223);
});

await check('glyphs outside the code page print as "?"', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(16, 12));
  text.print('\u20ac');

  const context = makeContext();
  renderText(text, context);
  assert.deepEqual(draws(context).map(({ sx, sy }) => [sx, sy]), [[120, 36]]);
});

await check('shrink clips, grow restores, and every size keeps the grid in sync', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(16, 24));
  text.print('AB');

  text.layout(pageOf(8, 12));
  let context = makeContext();
  renderText(text, context);
  assert.deepEqual(draws(context).map(({ dx, dy }) => [dx, dy]), [[0, 0]]);

  text.layout(pageOf(16, 24));
  context = makeContext();
  renderText(text, context);
  assert.deepEqual(draws(context).map(({ dx, dy }) => [dx, dy]), [[0, 0], [8, 0]]);

  for (const [width, height] of /** @type {Array<[number, number]>} */ ([
    [1, 1],
    [17, 13],
    [733, 517],
    [1920, 1080],
  ])) {
    text.layout(pageOf(width, height));
    assert.equal(text.cols, Math.max(1, Math.floor(width / 8)));
    assert.equal(text.rows, Math.max(1, Math.floor(height / 12)));

    text.print('x');
    context = makeContext();
    renderText(text, context);
    for (const { dx, dy } of draws(context)) {
      assert.ok(dx < text.cols * 8, `glyph x ${dx} stays inside ${text.cols} columns`);
      assert.ok(dy < text.rows * 12, `glyph y ${dy} stays inside ${text.rows} rows`);
    }
  }
});

await check('per-cell colors drive background fills and tinted glyphs', () => {
  const text = new TextDisplay({ atlas: ATLAS, createCanvas: () => makeCanvas() });
  text.layout(pageOf(64, 36));

  text.setCell(1, 1, 'A');
  text.setCellColor(1, 1, color.yellow, color.blue);

  const context = makeContext();
  renderText(text, context);
  assert.ok(
    context.fills.some(
      ([style, x, y, width, height]) =>
        style === toCss(color.blue) && x === 8 && y === 12 && width === 8 && height === 12,
    ),
    'the cell background is filled',
  );

  const glyph = draws(context).find(({ dx, dy }) => dx === 8 && dy === 12);
  assert.ok(glyph, 'the glyph is drawn over its background');
  assert.notEqual(glyph.image, ATLAS.image, 'the glyph comes from a tinted atlas copy');

  assert.deepEqual(text.getCellColor(1, 1), { fg: color.yellow, bg: color.blue });
  assert.equal(text.cell(1, 1), 'A');
  // @ts-expect-error deliberately passing a color name, to check the guard
  assert.throws(() => text.setCellColor(0, 0, 'red'), TypeError);
  // @ts-expect-error deliberately passing a color name, to check the guard
  assert.throws(() => text.setCellColor(0, 0, color.red, 'blue'), TypeError);
  assert.throws(() => text.setCell(99, 0, 'A'), RangeError);
});

await check('a transparent background paints nothing behind glyphs', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(64, 36));
  text.print('A');

  const context = makeContext();
  renderText(text, context);
  assert.equal(context.fills.length, 0);
  assert.equal(context.draws.length, 1);
});

await check('inverse swaps foreground and background for printed text', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(64, 36));
  text.color = color.white;
  text.backgroundColor = color.blue;

  text.inverse = true;
  text.print('A');
  assert.deepEqual(text.getCellColor(0, 0), { fg: color.blue, bg: color.white });

  text.inverse = false;
  text.print('B');
  assert.deepEqual(text.getCellColor(1, 0), { fg: color.white, bg: color.blue });
});

await check('text rendering shares tint atlases by RGBA value and keeps alpha and quotas distinct', () => {
  let created = 0;
  const text = new TextDisplay({atlas: ATLAS, createCanvas: () => { created++; return makeCanvas(); }});
  text.layout(pageOf(512, 12));
  for (let x = 0; x < 64; x++) text.setConsoleCell(x, 0, 65,
    rgba(40 + (x % 6), 50, 60, 255), rgba(9, 8, 7, 0));
  for (let frame = 0; frame < 3; frame++) renderText(text, makeContext());
  assert.equal(created, 6, 'equal freshly decoded colors reuse six atlases across frames');
  text.setConsoleCell(0, 0, 65, rgba(40, 50, 60, 128), rgba(9, 8, 7, 0));
  renderText(text, makeContext());
  assert.equal(created, 7, 'alpha is part of the key');
  for (let value = 0; value < 40; value++) text._tintedAtlas(rgba(value, 1, 2, 255));
  assert.ok(text._tinted.size <= 32);
});

await check('text rendering skips alpha-zero backgrounds and coalesces adjacent RGBA runs', () => {
  const text = new TextDisplay({atlas: ATLAS});
  text.layout(pageOf(65, 12));
  for (let x = 0; x < 4; x++) text.setConsoleCell(x, 0, x === 1 ? 65 : 32, color.white, rgba(0, 0, 170, 255));
  for (let x = 4; x < 6; x++) text.setConsoleCell(x, 0, 32, color.white, rgba(170, 0, 0, 128));
  text.setConsoleCell(6, 0, 32, color.white, rgba(9, 8, 7, 0));
  const context = makeContext();
  renderText(text, context);
  assert.deepEqual(context.fills, [
    [toCss(rgba(0, 0, 170, 255)), 0, 0, 32, 12],
    [toCss(rgba(170, 0, 0, 128)), 32, 0, 16, 12],
  ]);
  assert.deepEqual(text.getCellColor(6, 0).bg, rgba(9, 8, 7, 0), 'literal transparent RGB is retained');
  assert.equal(draws(context).length, 1);
});

await check('the cursor draws an underline at its cell, and can blink', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(64, 36));
  text.column = 2;
  text.row = 1;
  text.cursorBlink = false;
  text.cursorVisible = true;

  const context = makeContext();
  renderText(text, context);
  assert.deepEqual(context.fills.at(-1), [toCss(color.lightGray), 16, 22, 8, 2]);
  assert.equal(text.wantsFrame(), false, 'no blink, no extra frames');

  text.cursorBlink = true;
  assert.equal(text.wantsFrame(), true);

  text.column = 999;
  assert.equal(text.column, text.cols - 1, 'column clamps to the grid');
  text.row = -5;
  assert.equal(text.row, 0, 'row clamps to the grid');
});

await check('a blinking cursor keeps the manager animating', () => {
  const manager = makeManager();
  manager.layout(pageOf(320, 240));
  manager.reset({ 3: displayMode.text });

  const text = textAt(manager, 3);
  assert.equal(manager.animating, false);

  text.cursorVisible = true;
  assert.equal(manager.animating, true);

  text.cursorBlink = false;
  assert.equal(manager.animating, false);

  text.cursorBlink = true;
  manager.display(3).mode = displayMode.off;
  assert.equal(manager.animating, false, 'an off layer never animates');
});

await check('a blinking cursor marks the layer dirty only when the phase flips', () => {
  let clock = 0;
  const text = new TextDisplay({ atlas: ATLAS, now: () => clock });
  text.layout(pageOf(64, 36));
  text.column = 2;
  text.row = 1;
  text.cursorVisible = true;

  /**
   * Every fill that draws the cursor's underline.
   *
   * @param {ReturnType<typeof makeContext>} context the recording context
   * @returns {Array<[string, ...number[]]>} the cursor fills
   */
  const cursorFills = (context) =>
    context.fills.filter(([, x, y, width, height]) => x === 16 && y === 22 && width === 8 && height === 2);

  renderText(text, makeContext());
  text.clearDirty();

  assert.equal(text.tick(), false, 'the same phase does not redraw');
  assert.equal(text.dirty, false);
  clock = 499;
  assert.equal(text.tick(), false);
  assert.equal(text.dirty, false);

  clock = 500;
  assert.equal(text.tick(), true, 'the phase flips at 500 ms');
  assert.equal(text.dirty, true);

  text.clearDirty();
  let context = makeContext();
  renderText(text, context);
  assert.equal(cursorFills(context).length, 0, 'the cursor is hidden on the off phase');

  clock = 1000;
  assert.equal(text.tick(), true, 'and again at 1000 ms');
  text.clearDirty();
  context = makeContext();
  renderText(text, context);
  assert.equal(cursorFills(context).length, 1, 'the cursor is back on the on phase');

  text.cursorBlink = false;
  text.clearDirty();
  clock = 1500;
  assert.equal(text.tick(), false, 'a steady cursor has no animation to advance');
  assert.equal(text.dirty, false);
});

await check('a layer change marks the manager dirty so the loop redraws', () => {
  const manager = makeManager();
  manager.layout(pageOf(320, 240));
  manager.reset({ 3: displayMode.text });

  manager.render(makeContext(), pageOf(320, 240));
  manager.clearDirty();
  assert.equal(manager.dirty, false);

  textAt(manager, 3).print('hi');
  assert.equal(manager.dirty, true, 'layer dirtiness reaches the manager');
});

await check('the loop redraws on blink flips, not every frame', () => {
  let clock = 0;
  const manager = new DisplayManager();
  manager.registerType(
    displayMode.text,
    (options) => new TextDisplay({ ...options, atlas: ATLAS, now: () => clock }),
  );
  manager.layout(pageOf(320, 240));
  manager.reset({ 3: displayMode.text });

  const text = textAt(manager, 3);
  text.cursorVisible = true;

  const context = makeContext();
  const page = pageOf(320, 240);
  let renders = 0;
  const frame = () => {
    manager.tick(page);
    if (manager.dirty) {
      manager.render(context, page);
      manager.clearDirty();
      renders += 1;
    }
    clock += 16;
  };

  frame();
  renders = 0;
  for (let i = 0; i < 120; i += 1) frame();
  assert.equal(renders, 3, '120 frames over 1.92 s redraw 3 times, once per blink flip');

  text.cursorBlink = false;
  manager.clearDirty();
  renders = 0;
  for (let i = 0; i < 120; i += 1) frame();
  assert.equal(renders, 0, 'a steady cursor draws nothing at all');
});

/* ------------------------------------------------------------------- loop */

group('loop');

/**
 * Stands in for `window` plus the clock: frames and timers are queued and only
 * run when a check calls `runFrame` or `advance`, so idle and blink behavior
 * is observable instead of timing-dependent.
 *
 * @returns {import('./paces-fixtures.mjs').Scheduler} the scheduler, its window and the time it reports
 */
function makeScheduler() {
  let time = 0;
  let ids = 0;
  const frames = new Map();
  const timers = new Map();
  const listeners = new Map();

  const win = {
    innerWidth: 320,
    innerHeight: 240,
    devicePixelRatio: 1,
    visualViewport: null,
    /**
     * @param {string} type the event type
     * @param {(event: {type: string}) => void} listener what to call
     */
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    /**
     * @param {string} type the event type
     * @param {(event: {type: string}) => void} listener what to stop calling
     */
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    /**
     * @param {(time: number) => void} callback the frame callback
     * @returns {number} the frame's handle
     */
    requestAnimationFrame(callback) {
      ids += 1;
      frames.set(ids, callback);
      return ids;
    },
    /** @param {number} id the handle to drop */
    cancelAnimationFrame(id) {
      frames.delete(id);
    },
    /**
     * @param {(time: number) => void} callback the timer callback
     * @param {number} [ms=0] when it is due
     * @returns {number} the timer's handle
     */
    setTimeout(callback, ms = 0) {
      ids += 1;
      timers.set(ids, { callback, due: time + ms });
      return ids;
    },
    /** @param {number} id the handle to drop */
    clearTimeout(id) {
      timers.delete(id);
    },
  };

  return {
    win: /** @type {import('./paces-fixtures.mjs').StubWindow & Window} */ (/** @type {unknown} */ (win)),
    now: () => time,
    pendingFrames: () => frames.size,
    pendingTimers: () => timers.size,
    nextTimerDelay() {
      if (timers.size === 0) return Infinity;
      return Math.min(...[...timers.values()].map((timer) => timer.due - time));
    },
    runFrame() {
      const [id, callback] = [...frames.entries()][0] ?? [];
      if (!callback) return false;
      frames.delete(id);
      time += 16;
      callback(time);
      return true;
    },
    advance(ms) {
      time += ms;
      for (const [id, timer] of [...timers.entries()]) {
        if (timer.due > time) continue;
        timers.delete(id);
        timer.callback(time);
      }
    },
    fire(type) {
      for (const listener of listeners.get(type) ?? []) listener({ type });
    },
  };
}

/**
 * A display system wired to the scheduler's window and clock, so a check can
 * step frames and timers by hand instead of waiting for a real animation loop.
 *
 * @param {import('./paces-fixtures.mjs').Scheduler} scheduler the fixture from {@link makeScheduler}
 * @returns {ReturnType<typeof createDisplaySystem>} a system on a recording canvas
 */
function makeSystem(scheduler) {
  return createDisplaySystem({
    canvas: makeCanvas(),
    window: scheduler.win,
    document: makeDocument(),
    atlas: ATLAS,
    now: scheduler.now,
    stack: { 3: displayMode.text },
  });
}

/**
 * The text layer of a system `makeSystem()` builds: its stack always installs
 * one on slot 3, so the loop's `text` is never null here.
 *
 * @param {import('../src/display/index.js').DisplaySystem} system
 * @returns {import('../src/display/text.js').TextDisplay}
 */
function textOf(system) {
  return /** @type {import('../src/display/text.js').TextDisplay} */ (system.text);
}

await check('the loop sleeps once it has drawn and wakes on the next change', () => {
  const scheduler = makeScheduler();
  const system = makeSystem(scheduler);

  system.start();
  assert.equal(scheduler.pendingFrames(), 0, 'the first paint is synchronous');
  assert.equal(scheduler.pendingTimers(), 0);
  assert.equal(system.asleep, true, 'nothing dirty, nothing animating: no callbacks pending');

  textOf(system).print('x');
  assert.equal(scheduler.pendingFrames(), 1, 'a layer change wakes the loop');
  assert.equal(system.asleep, false);

  scheduler.runFrame();
  assert.equal(system.asleep, true, 'and it sleeps again after drawing');

  system.stop();
  textOf(system).print('y');
  assert.equal(scheduler.pendingFrames(), 0, 'a stopped loop never wakes');
  system.dispose();
});

await check('a blinking cursor sleeps until the next phase flip', () => {
  const scheduler = makeScheduler();
  const system = makeSystem(scheduler);
  const text = textOf(system);

  let draws = 0;
  const originalRender = text.render;
  text.render = function (ctx, page) {
    draws += 1;
    return originalRender.call(this, ctx, page);
  };

  text.column = 2;
  text.row = 1;
  text.cursorVisible = true;
  system.start();
  assert.equal(draws, 1, 'the cursor paints immediately');
  assert.equal(scheduler.pendingFrames(), 0, 'no animation frames while blinking');
  assert.equal(scheduler.pendingTimers(), 1);
  assert.equal(scheduler.nextTimerDelay(), 500, 'the timer is set for the next flip');

  scheduler.advance(500);
  assert.equal(draws, 2, 'the flip redraws once');
  assert.equal(scheduler.pendingTimers(), 1, 'and schedules the following flip');
  assert.equal(scheduler.nextTimerDelay(), 500);

  for (let i = 0; i < 4; i += 1) scheduler.advance(500);
  assert.equal(draws, 6, 'two seconds of blinking is six draws, not 120 frames');
  assert.equal(scheduler.pendingFrames(), 0, 'still no animation frames');
  system.dispose();
});

await check('a resize wakes the sleeping loop and re-lays the grid', () => {
  const scheduler = makeScheduler();
  const system = makeSystem(scheduler);

  system.start();
  assert.equal(textOf(system).cols, 40);
  assert.equal(system.asleep, true);

  scheduler.win.innerWidth = 400;
  scheduler.fire('resize');
  assert.equal(textOf(system).cols, 50, 'the grid follows the new width');
  assert.equal(scheduler.pendingFrames(), 1, 'the redraw is queued');

  scheduler.runFrame();
  assert.equal(system.asleep, true);
  system.dispose();
});

await check('a canvas resize wakes the loop without any window event', () => {
  const scheduler = makeScheduler();
  /** @type {Array<(entries: unknown[]) => void>} */
  const observers = [];
  const previous = globalThis.ResizeObserver;

  globalThis.ResizeObserver = /** @type {typeof ResizeObserver} */ (/** @type {unknown} */ (class {
    /** @param {(entries: unknown[]) => void} callback the observer's notify function */
    constructor(callback) {
      observers.push(callback);
    }

    observe() {}

    disconnect() {}
  }));

  try {
    const system = makeSystem(scheduler);
    system.start();
    assert.equal(textOf(system).cols, 40);
    assert.equal(system.asleep, true);
    assert.equal(observers.length, 1, 'the page observes its canvas');

    // The canvas changed size; no window resize was fired.
    scheduler.win.innerWidth = 480;
    for (const notify of observers) notify([{ target: system.page.canvas }]);

    assert.equal(textOf(system).cols, 60, 'the grid follows the canvas resize');
    assert.equal(scheduler.pendingFrames(), 1, 'and the redraw is queued');

    scheduler.runFrame();
    assert.equal(system.asleep, true);
    system.dispose();
  } finally {
    globalThis.ResizeObserver = previous;
  }
});

report();
