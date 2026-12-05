#!/usr/bin/env node
/**
 * `npm run paces` — drive the display system through its checks.
 *
 * Runs headless in Node against stub canvas/window/document objects, so it
 * needs no browser and no dependencies. Every check is reported by name,
 * grouped by the part of the display system it covers; the process exits
 * non-zero when any check fails.
 *
 * TODO §9 has the checklist this implements. Pixel, tile and sprite displays
 * do not exist yet, so their checks are reported as skipped.
 */

import assert from 'node:assert/strict';

import {
  color,
  createDisplaySystem,
  createPage,
  displayMode,
  equals,
  lerp,
  rgb,
  rgba,
  SolidColorDisplay,
  TextDisplay,
  DisplayManager,
  toCss,
  withAlpha,
} from '../src/display/index.js';

const ATLAS = {
  image: { kind: 'atlas-image' },
  cellWidth: 8,
  cellHeight: 12,
  columns: 16,
  rows: 16,
  width: 128,
  height: 192,
};

const results = [];
let groupName = 'general';

function group(name) {
  groupName = name;
}

async function check(name, fn) {
  try {
    await fn();
    results.push({ group: groupName, name, status: 'ok' });
  } catch (error) {
    results.push({ group: groupName, name, status: 'fail', error });
  }
}

function skip(name, reason) {
  results.push({ group: groupName, name, status: 'skip', reason });
}

/* ------------------------------------------------------------------ stubs */

function makeContext() {
  const context = {
    fillStyle: '',
    imageSmoothingEnabled: true,
    globalCompositeOperation: 'source-over',
    fills: [],
    draws: [],
    transforms: [],
    setTransform(...args) {
      context.transforms.push(args);
    },
    fillRect(...args) {
      context.fills.push([context.fillStyle, ...args]);
    },
    drawImage(...args) {
      context.draws.push(args);
    },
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

function makeWindow({ width = 800, height = 600, dpr = 1 } = {}) {
  return {
    innerWidth: width,
    innerHeight: height,
    devicePixelRatio: dpr,
    visualViewport: null,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame(callback) {
      return setTimeout(callback, 0);
    },
    cancelAnimationFrame(id) {
      clearTimeout(id);
    },
  };
}

function makeDocument() {
  return {
    body: { style: {}, appendChild() {} },
    documentElement: { style: {} },
    getElementById: () => null,
    createElement: () => makeCanvas(),
  };
}

function pageOf(width, height, dpr = 1) {
  return { width, height, dpr };
}

function makeManager(atlas = ATLAS) {
  const manager = new DisplayManager();
  manager.registerType(displayMode.solidColor, (options) => new SolidColorDisplay(options));
  manager.registerType(displayMode.text, (options) => new TextDisplay({ ...options, atlas }));
  return manager;
}

function draws(context) {
  return context.draws.map(([image, sx, sy, , , dx, dy]) => ({ image, sx, sy, dx, dy }));
}

/* ----------------------------------------------------------------- colour */

group('colour');

await check('colour objects are frozen and every channel is a 0-255 integer', () => {
  const value = rgb(1, 2, 3);
  assert.ok(Object.isFrozen(value));
  assert.deepEqual({ ...value }, { r: 1, g: 2, b: 3, a: 255 });
  assert.throws(() => rgb(256, 0, 0), RangeError);
  assert.throws(() => rgb(1.5, 0, 0), RangeError);
  assert.throws(() => rgba(0, 0, 0, -1), RangeError);
  assert.throws(() => rgb('1', 2, 3), RangeError);
});

await check('equals, withAlpha and lerp work on values, not identity', () => {
  assert.equal(equals(rgb(1, 2, 3), rgb(1, 2, 3)), true);
  assert.equal(equals(rgb(1, 2, 3), rgb(1, 2, 4)), false);
  assert.equal(equals(rgb(1, 2, 3), '#010203'), false);
  assert.equal(withAlpha(color.red, 51).a, 51);
  assert.deepEqual({ ...lerp(color.black, color.white, 0.5) }, { r: 128, g: 128, b: 128, a: 255 });
  assert.throws(() => lerp(color.black, 'white', 0.5), TypeError);
});

await check('toCss is the only string conversion and keeps alpha', () => {
  assert.equal(toCss(color.red), 'rgba(170, 0, 0, 1)');
  assert.equal(toCss(color.clear), 'rgba(0, 0, 0, 0)', 'alpha 0 is fully transparent');
  assert.equal(toCss(rgba(1, 2, 3, 51)), 'rgba(1, 2, 3, 0.2)');
  assert.equal(toCss(color.red), toCss(rgb(170, 0, 0)));
  assert.throws(() => toCss('red'), /colour object/);
  assert.throws(() => toCss('#ff0000'), /colour object/);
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
  const supported = [displayMode.off, displayMode.solidColor, displayMode.text];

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

  for (const mode of [displayMode.pixel, displayMode.tile, displayMode.sprite]) {
    assert.throws(() => manager.create(mode), /no display type registered/);
  }
});

skip('pixel display primitives', 'PixelDisplay is not implemented yet');
skip('sprite display', 'SpriteDisplay is not implemented yet');
skip('tile display', 'TileDisplay is not implemented yet');
skip('browser pacing page', 'npm run paces -- --browser is not implemented yet');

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

  const layer = manager.create(displayMode.text);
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

/* ---------------------------------------------------------- solid colour */

group('solid colour');

await check('fills the page with a colour object, alpha included', () => {
  const manager = makeManager();
  manager.layout(pageOf(400, 300));
  manager.reset({ 7: displayMode.solidColor });

  const display = manager.display(7);
  display.color = rgba(10, 20, 30, 128);

  const context = makeContext();
  manager.render(context, pageOf(400, 300));
  assert.deepEqual(context.fills.at(-1), ['rgba(10, 20, 30, 0.502)', 0, 0, 400, 300]);
  assert.throws(() => {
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
  text.render(context);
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
  text.render(context);
  assert.deepEqual(
    draws(context).map(({ dx, dy }) => [dx, dy]),
    [[0, 0], [8, 0], [0, 12]],
  );

  text.print('DE');
  context = makeContext();
  text.render(context);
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
  text.render(context);
  assert.deepEqual(draws(context).map(({ dx, dy }) => [dx, dy]), [[0, 0], [0, 12]]);

  text.clear();
  text.print('AB\rC');
  context = makeContext();
  text.render(context);
  assert.deepEqual(draws(context).map(({ dx, dy }) => [dx, dy]), [[0, 0], [8, 0]]);
  assert.deepEqual(
    draws(context).map(({ sx }) => sx),
    ['C', 'B'].map((char) => (char.charCodeAt(0) % 16) * 8),
  );
});

await check('the full 256-glyph sheet maps to distinct, aligned atlas cells', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(8 * 17, 12 * 18));

  let sheet = '';
  for (let code = 0x20; code <= 0xff; code += 1) sheet += String.fromCharCode(code);

  const context = makeContext();
  text.print(sheet);
  text.render(context);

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
  text.render(context);
  assert.deepEqual(draws(context).map(({ sx, sy }) => [sx, sy]), [[120, 36]]);
});

await check('shrink clips, grow restores, and every size keeps the grid in sync', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(16, 24));
  text.print('AB');

  text.layout(pageOf(8, 12));
  let context = makeContext();
  text.render(context);
  assert.deepEqual(draws(context).map(({ dx, dy }) => [dx, dy]), [[0, 0]]);

  text.layout(pageOf(16, 24));
  context = makeContext();
  text.render(context);
  assert.deepEqual(draws(context).map(({ dx, dy }) => [dx, dy]), [[0, 0], [8, 0]]);

  for (const [width, height] of [[1, 1], [17, 13], [733, 517], [1920, 1080]]) {
    text.layout(pageOf(width, height));
    assert.equal(text.cols, Math.max(1, Math.floor(width / 8)));
    assert.equal(text.rows, Math.max(1, Math.floor(height / 12)));

    text.print('x');
    context = makeContext();
    text.render(context);
    for (const { dx, dy } of draws(context)) {
      assert.ok(dx < text.cols * 8, `glyph x ${dx} stays inside ${text.cols} columns`);
      assert.ok(dy < text.rows * 12, `glyph y ${dy} stays inside ${text.rows} rows`);
    }
  }
});

await check('per-cell colours drive background fills and tinted glyphs', () => {
  const text = new TextDisplay({ atlas: ATLAS, createCanvas: () => makeCanvas() });
  text.layout(pageOf(64, 36));

  text.setCell(1, 1, 'A');
  text.setCellColor(1, 1, color.yellow, color.blue);

  const context = makeContext();
  text.render(context);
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
  assert.throws(() => text.setCellColor(0, 0, 'red'), TypeError);
  assert.throws(() => text.setCellColor(0, 0, color.red, 'blue'), TypeError);
  assert.throws(() => text.setCell(99, 0, 'A'), RangeError);
});

await check('a transparent background paints nothing behind glyphs', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(64, 36));
  text.print('A');

  const context = makeContext();
  text.render(context);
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

await check('the cursor draws an underline at its cell, and can blink', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(64, 36));
  text.column = 2;
  text.row = 1;
  text.cursorBlink = false;
  text.cursorVisible = true;

  const context = makeContext();
  text.render(context);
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

  const text = manager.display(3);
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

  const cursorFills = (context) =>
    context.fills.filter(([, x, y, width, height]) => x === 16 && y === 22 && width === 8 && height === 2);

  text.render(makeContext());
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
  text.render(context);
  assert.equal(cursorFills(context).length, 0, 'the cursor is hidden on the off phase');

  clock = 1000;
  assert.equal(text.tick(), true, 'and again at 1000 ms');
  text.clearDirty();
  context = makeContext();
  text.render(context);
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

  manager.display(3).print('hi');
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

  const text = manager.display(3);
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

/** A window whose frames and timers only run when the test says so. */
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
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    requestAnimationFrame(callback) {
      ids += 1;
      frames.set(ids, callback);
      return ids;
    },
    cancelAnimationFrame(id) {
      frames.delete(id);
    },
    setTimeout(callback, ms = 0) {
      ids += 1;
      timers.set(ids, { callback, due: time + ms });
      return ids;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  };

  return {
    win,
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

await check('the loop sleeps once it has drawn and wakes on the next change', () => {
  const scheduler = makeScheduler();
  const system = makeSystem(scheduler);

  system.start();
  assert.equal(scheduler.pendingFrames(), 0, 'the first paint is synchronous');
  assert.equal(scheduler.pendingTimers(), 0);
  assert.equal(system.asleep, true, 'nothing dirty, nothing animating: no callbacks pending');

  system.text.print('x');
  assert.equal(scheduler.pendingFrames(), 1, 'a layer change wakes the loop');
  assert.equal(system.asleep, false);

  scheduler.runFrame();
  assert.equal(system.asleep, true, 'and it sleeps again after drawing');

  system.stop();
  system.text.print('y');
  assert.equal(scheduler.pendingFrames(), 0, 'a stopped loop never wakes');
  system.dispose();
});

await check('a blinking cursor sleeps until the next phase flip', () => {
  const scheduler = makeScheduler();
  const system = makeSystem(scheduler);
  const text = system.text;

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
  assert.equal(system.text.cols, 40);
  assert.equal(system.asleep, true);

  scheduler.win.innerWidth = 400;
  scheduler.fire('resize');
  assert.equal(system.text.cols, 50, 'the grid follows the new width');
  assert.equal(scheduler.pendingFrames(), 1, 'the redraw is queued');

  scheduler.runFrame();
  assert.equal(system.asleep, true);
  system.dispose();
});

await check('a canvas resize wakes the loop without any window event', () => {
  const scheduler = makeScheduler();
  const observers = [];
  const previous = globalThis.ResizeObserver;

  globalThis.ResizeObserver = class {
    constructor(callback) {
      observers.push(callback);
    }

    observe() {}

    disconnect() {}
  };

  try {
    const system = makeSystem(scheduler);
    system.start();
    assert.equal(system.text.cols, 40);
    assert.equal(system.asleep, true);
    assert.equal(observers.length, 1, 'the page observes its canvas');

    // The canvas changed size; no window resize was fired.
    scheduler.win.innerWidth = 480;
    for (const notify of observers) notify([{ target: system.page.canvas }]);

    assert.equal(system.text.cols, 60, 'the grid follows the canvas resize');
    assert.equal(scheduler.pendingFrames(), 1, 'and the redraw is queued');

    scheduler.runFrame();
    assert.equal(system.asleep, true);
    system.dispose();
  } finally {
    globalThis.ResizeObserver = previous;
  }
});

/* ------------------------------------------------------------ compositing */

group('compositing');

await check('layers composite back to front', () => {
  const manager = makeManager();
  manager.layout(pageOf(64, 36));
  manager.reset({ 3: displayMode.text, 7: displayMode.solidColor });
  manager.display(7).color = color.blue;
  manager.display(3).print('A');

  const context = makeContext();
  manager.render(context, pageOf(64, 36));

  assert.deepEqual(context.fills[0], [toCss(color.blue), 0, 0, 64, 36], 'layer 7 is drawn first');
  assert.equal(context.draws.length, 1, 'then the text layer');
});

/* ---------------------------------------------------------------- frames */

group('frames');

await check('60 frames with populated layers', () => {
  const manager = makeManager();
  manager.layout(pageOf(640, 288));
  manager.reset({ 3: displayMode.text, 7: displayMode.solidColor });

  const text = manager.display(3);
  for (let row = 0; row < text.rows; row += 1) text.print('x'.repeat(text.cols));

  const context = makeContext();
  const page = pageOf(640, 288);
  const times = [];
  for (let frame = 0; frame < 60; frame += 1) {
    const start = performance.now();
    manager.render(context, page);
    times.push(performance.now() - start);
  }

  const average = times.reduce((sum, time) => sum + time, 0) / times.length;
  const worst = Math.max(...times);
  console.log(`\n  frame timing: ${average.toFixed(2)} ms average, ${worst.toFixed(2)} ms worst (stub canvas)`);
  assert.ok(average < 50, `average frame time ${average.toFixed(2)} ms stays under 50 ms`);
});

/* ---------------------------------------------------------------- report */

const passed = results.filter((result) => result.status === 'ok');
const failed = results.filter((result) => result.status === 'fail');
const skipped = results.filter((result) => result.status === 'skip');

console.log('\npaces');
for (const result of results) {
  if (result.status === 'skip') continue;
  const label = result.status === 'ok' ? 'ok  ' : 'FAIL';
  console.log(`  ${label} ${result.group} / ${result.name}`);
  if (result.error) {
    console.log(`       ${result.error.message.split('\n').join('\n       ')}`);
  }
}

if (skipped.length > 0) {
  console.log('\n  skipped:');
  for (const result of skipped) console.log(`  --   ${result.name}: ${result.reason}`);
}

console.log(`\n${passed.length} passed, ${failed.length} failed, ${skipped.length} skipped`);

if (failed.length > 0) process.exitCode = 1;
