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
  equals,
  lerp,
  PixelDisplay,
  rgb,
  rgba,
  SolidColorDisplay,
  Sprite,
  SpriteDisplay,
  TextDisplay,
  TileDisplay,
  DisplayManager,
  toCss,
  withAlpha,
} from '../src/display/index.js';

/**
 * The render target the display system draws into, as these checks see it:
 * every call is recorded instead of rasterised, so a check can assert what was
 * drawn where. `calls` keeps the order, so a transform sequence can be checked
 * as a sequence.
 *
 * @typedef {object} StubContext
 * @property {string} fillStyle the colour of the most recent fill
 * @property {boolean} imageSmoothingEnabled the smoothing flag as last set
 * @property {string} globalCompositeOperation the composite mode as last set
 * @property {Array<[string, number, number, number, number]>} fills one entry per fillRect
 * @property {Array<Array>} draws the arguments of each drawImage
 * @property {Array<number[]>} transforms the arguments of each setTransform
 * @property {Array<Array>} puts `[image, x, y]` per putImageData
 * @property {Array<Array>} calls `[name, ...args]` for save, restore, translate, rotate, scale and drawImage
 */

/**
 * A canvas stand-in: a backing size, a style bag and one recording context.
 *
 * @typedef {object} StubCanvas
 * @property {number} width backing-store width, in device pixels
 * @property {number} height backing-store height, in device pixels
 * @property {Record<string, string>} style the inline style the page writes
 * @property {StubContext} context the recorded 2D context
 * @property {() => StubContext} getContext always answers with the same context
 */

/**
 * A `window` stand-in: a viewport size, a DPR and the listeners the page adds.
 *
 * @typedef {object} StubWindow
 * @property {number} innerWidth viewport width in CSS pixels
 * @property {number} innerHeight viewport height in CSS pixels
 * @property {number} devicePixelRatio the pixel ratio the page reads
 * @property {null} visualViewport left null, so the page measures the window
 * @property {(type: string, listener: (event: object) => void) => void} addEventListener swallows every listener
 * @property {(type: string, listener: (event: object) => void) => void} removeEventListener swallows every removal
 * @property {(callback: (time: number) => void) => number} requestAnimationFrame runs the callback on a timer
 * @property {(id: number) => void} cancelAnimationFrame clears that timer
 */

/**
 * A `document` stand-in: just enough body, root and element factory to mount a
 * canvas.
 *
 * @typedef {object} StubDocument
 * @property {{style: object, appendChild: () => void}} body the page's mount target
 * @property {{style: object}} documentElement the root element
 * @property {() => null} getElementById no element is ever found
 * @property {() => StubCanvas} createElement hands out a fresh stub canvas
 */

/**
 * The page descriptor a layer lays out against: the size and DPR it needs, with
 * no canvas and no listeners. This is the part `layout` and `render` read.
 *
 * @typedef {object} PageSize
 * @property {number} width the page width in CSS pixels
 * @property {number} height the page height in CSS pixels
 * @property {number} dpr the device pixel ratio
 */

/**
 * The decoded CP437 atlas stand-in: a fake drawable image plus the metrics the
 * text layer reads. Nothing rasterises, so glyph draws are checked by their
 * atlas source rectangle.
 *
 * @typedef {object} StubAtlas
 * @property {{kind: string}} image the stand-in drawable
 * @property {number} cellWidth glyph width in atlas pixels
 * @property {number} cellHeight glyph height in atlas pixels
 * @property {number} columns atlas columns
 * @property {number} rows atlas rows
 * @property {number} width atlas image width
 * @property {number} height atlas image height
 */

/**
 * A plain image-data object, in the shape the sprite, tile and pixel layers
 * read: RGBA bytes, row-major, no canvas behind them.
 *
 * @typedef {object} StubImageData
 * @property {number} width image width in pixels
 * @property {number} height image height in pixels
 * @property {Uint8ClampedArray} data the RGBA bytes
 */

/**
 * The hand-driven clock and event loop behind the display system checks.
 *
 * @typedef {object} Scheduler
 * @property {StubWindow} win the window the page measures and listens to
 * @property {() => number} now the current simulated time in milliseconds
 * @property {() => number} pendingFrames animation frames queued but not run
 * @property {() => number} pendingTimers timers queued but not run
 * @property {() => number} nextTimerDelay milliseconds until the earliest timer, or Infinity
 * @property {() => boolean} runFrame runs the oldest queued frame and advances 16 ms
 * @property {(ms: number) => void} advance moves the clock and fires the timers that came due
 * @property {(type: string) => void} fire delivers a window event to the page's listeners
 */

/** @type {StubAtlas} */
const ATLAS = {
  image: { kind: 'atlas-image' },
  cellWidth: 8,
  cellHeight: 12,
  columns: 16,
  rows: 16,
  width: 128,
  height: 192,
};

/** @type {Array<{group: string, name: string, status: 'ok' | 'fail' | 'skip', error?: Error, reason?: string}>} */
const results = [];

/** @type {string} */
let groupName = 'general';

/**
 * Start a named group: every check recorded after this lands under it in the
 * report.
 *
 * @param {string} name the part of the display system the next checks cover
 */
function group(name) {
  groupName = name;
}

/**
 * Run one check and record its outcome instead of throwing: `npm run paces`
 * reports every check, then exits non-zero if any of them failed.
 *
 * @param {string} name what the check proves, as printed in the report
 * @param {() => unknown | Promise<unknown>} fn the check body; a throw is a failure
 * @returns {Promise<void>} resolves once the result is recorded
 */
async function check(name, fn) {
  try {
    await fn();
    results.push({ group: groupName, name, status: 'ok' });
  } catch (error) {
    results.push({ group: groupName, name, status: 'fail', error });
  }
}

/**
 * Record a check this headless run cannot perform, with the reason and what
 * performs it instead.
 *
 * @param {string} name the check's name in the report
 * @param {string} reason why it was skipped and where it does run
 */
function skip(name, reason) {
  results.push({ group: groupName, name, status: 'skip', reason });
}

/* ------------------------------------------------------------------ stubs */

/**
 * Stands in for a 2D context: records fills, draws, transforms and uploads so a
 * check can assert what a layer painted, without a canvas.
 *
 * @returns {StubContext} a context-shaped recorder
 */
function makeContext() {
  const context = {
    fillStyle: '',
    imageSmoothingEnabled: true,
    globalCompositeOperation: 'source-over',
    fills: [],
    draws: [],
    transforms: [],
    puts: [],
    calls: [],
    setTransform(...args) {
      context.transforms.push(args);
    },
    save() {
      context.calls.push(['save']);
    },
    restore() {
      context.calls.push(['restore']);
    },
    translate(...args) {
      context.calls.push(['translate', ...args]);
    },
    rotate(...args) {
      context.calls.push(['rotate', ...args]);
    },
    scale(...args) {
      context.calls.push(['scale', ...args]);
    },
    fillRect(...args) {
      context.fills.push([context.fillStyle, ...args]);
    },
    drawImage(...args) {
      context.draws.push(args);
      context.calls.push(['drawImage']);
    },
    createImageData(width, height) {
      return { width, height, data: new Uint8ClampedArray(width * height * 4) };
    },
    putImageData(image, x, y) {
      context.puts.push([image, x, y]);
    },
    getImageData(x, y, width, height) {
      return { width, height, data: new Uint8ClampedArray(width * height * 4) };
    },
  };
  return context;
}

/**
 * Stands in for a canvas element: a backing size, a style bag and one of the
 * recording contexts above.
 *
 * @returns {StubCanvas} a canvas-shaped fixture
 */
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

/**
 * Stands in for `window`: a viewport the page measures and event methods that
 * do nothing, because the checks call `poll()` themselves.
 *
 * @param {object} [options] the viewport to report
 * @param {number} [options.width=800] `innerWidth`, in CSS pixels
 * @param {number} [options.height=600] `innerHeight`, in CSS pixels
 * @param {number} [options.dpr=1] `devicePixelRatio`
 * @returns {StubWindow} a window-shaped fixture
 */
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

/**
 * Stands in for `document` when a display mounts its canvas: a body and a root
 * to style, and no elements to find.
 *
 * @returns {StubDocument} a document-shaped fixture
 */
function makeDocument() {
  return {
    body: { style: {}, appendChild() {} },
    documentElement: { style: {} },
    getElementById: () => null,
    createElement: () => makeCanvas(),
  };
}

/**
 * Stands in for the page descriptor `createPage` builds: the size and DPR only,
 * which is all `layout` and `render` read, with no canvas to resize.
 *
 * @param {number} width the page width in CSS pixels
 * @param {number} height the page height in CSS pixels
 * @param {number} [dpr=1] the device pixel ratio
 * @returns {PageSize} the descriptor to lay a layer out against
 */
function pageOf(width, height, dpr = 1) {
  return { width, height, dpr };
}

/**
 * Stands in for an app's display manager: eight empty layers with every display
 * type registered, so `reset` can build any stack.
 *
 * @param {StubAtlas} [atlas] the atlas text layers draw from
 * @returns {import('../src/display/manager.js').DisplayManager} a manager ready for `layout` and `reset`
 */
function makeManager(atlas = ATLAS) {
  const manager = new DisplayManager();
  manager.registerType(displayMode.solidColor, (options) => new SolidColorDisplay(options));
  manager.registerType(
    displayMode.pixel,
    (options) => new PixelDisplay({ ...options, createCanvas: () => makeCanvas() }),
  );
  manager.registerType(
    displayMode.sprite,
    (options) => new SpriteDisplay({ ...options, createCanvas: () => makeCanvas() }),
  );
  manager.registerType(
    displayMode.tile,
    (options) => new TileDisplay({ ...options, createCanvas: () => makeCanvas() }),
  );
  manager.registerType(displayMode.text, (options) => new TextDisplay({ ...options, atlas }));
  return manager;
}

/**
 * The drawImage calls a recording context saw, named by role: which image, from
 * which source rectangle, at which destination.
 *
 * @param {StubContext} context the recorder to read
 * @returns {Array<{image: CanvasImageSource, sx: number, sy: number, dx: number, dy: number}>} one entry per drawImage
 */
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

/**
 * Stands in for `window` plus the clock: frames and timers are queued and only
 * run when a check calls `runFrame` or `advance`, so idle and blink behaviour
 * is observable instead of timing-dependent.
 *
 * @returns {Scheduler} the scheduler, its window and the time it reports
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

/**
 * A display system wired to the scheduler's window and clock, so a check can
 * step frames and timers by hand instead of waiting for a real animation loop.
 *
 * @param {Scheduler} scheduler the fixture from {@link makeScheduler}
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

/* ------------------------------------------------------------------ pixel */

group('pixel');

await check('the buffer follows the page and pixels round-trip', () => {
  const pixel = new PixelDisplay();
  pixel.layout(pageOf(32, 20));
  assert.equal(pixel.width, 32);
  assert.equal(pixel.height, 20);
  assert.equal(pixel.pixel(0, 0).a, 0, 'a fresh buffer is transparent');

  pixel.setPixel(3, 4, color.red);
  assert.deepEqual({ ...pixel.pixel(3, 4) }, { ...color.red });

  assert.equal(pixel.pixel(32, 0), null, 'reads outside the buffer are null');
  pixel.setPixel(-1, 0, color.red);
  assert.equal(pixel.pixel(-1, 0), null, 'writes outside the buffer are ignored');
  assert.throws(() => pixel.setPixel(0, 0, 'red'), TypeError);
});

await check('alpha blending is source-over', () => {
  const pixel = new PixelDisplay();
  pixel.layout(pageOf(4, 4));
  pixel.clear(color.black);

  pixel.setPixel(0, 0, rgba(255, 0, 0, 128));
  const blended = pixel.pixel(0, 0);
  assert.ok(Math.abs(blended.r - 128) <= 1, `red channel ${blended.r} is about half`);
  assert.equal(blended.g, 0);
  assert.equal(blended.b, 0);
  assert.equal(blended.a, 255, 'opaque destination stays opaque');

  pixel.setPixel(1, 0, color.clear);
  assert.deepEqual({ ...pixel.pixel(1, 0) }, { ...color.black }, 'alpha 0 leaves the pixel alone');
});

await check('drawLine covers both ends, including diagonals', () => {
  const pixel = new PixelDisplay();
  pixel.layout(pageOf(10, 10));
  pixel.clear(color.clear);

  pixel.drawLine(0, 0, 9, 0, color.white);
  let lit = 0;
  for (let x = 0; x < 10; x += 1) if (pixel.pixel(x, 0).a === 255) lit += 1;
  assert.equal(lit, 10);

  pixel.clear(color.clear);
  pixel.drawLine(9, 9, 0, 0, color.white);
  for (let i = 0; i < 10; i += 1) assert.equal(pixel.pixel(i, i).a, 255);
});

await check('drawRect is an outline, fillRect fills', () => {
  const pixel = new PixelDisplay();
  pixel.layout(pageOf(10, 10));
  pixel.clear(color.clear);

  pixel.drawRect(2, 2, 7, 7, color.white);
  assert.equal(pixel.pixel(2, 2).a, 255, 'corner');
  assert.equal(pixel.pixel(7, 7).a, 255, 'opposite corner (reversed corners allowed)');
  assert.equal(pixel.pixel(5, 2).a, 255, 'top edge');
  assert.equal(pixel.pixel(5, 5).a, 0, 'outline leaves the middle empty');

  pixel.fillRect(7, 7, 2, 2, color.white);
  assert.equal(pixel.pixel(5, 5).a, 255);
  assert.equal(pixel.pixel(1, 1).a, 0, 'and nothing outside the rectangle');
});

await check('drawPoly outlines and fillPoly fills', () => {
  const pixel = new PixelDisplay();
  pixel.layout(pageOf(10, 10));
  const triangle = [[1, 1], [8, 1], [1, 8]];

  pixel.clear(color.clear);
  pixel.drawPoly(triangle, color.white);
  assert.equal(pixel.pixel(1, 1).a, 255);
  assert.equal(pixel.pixel(8, 1).a, 255);
  assert.equal(pixel.pixel(4, 4).a, 0, 'outline only');

  pixel.clear(color.clear);
  pixel.fillPoly(triangle, color.white);
  assert.equal(pixel.pixel(2, 2).a, 255, 'inside the triangle');
  assert.equal(pixel.pixel(7, 7).a, 0, 'outside the triangle');
});

await check('ellipses stay inside their bounding box', () => {
  const pixel = new PixelDisplay();
  pixel.layout(pageOf(20, 20));

  pixel.clear(color.clear);
  pixel.fillEllipse(2, 2, 17, 17, color.white);
  assert.equal(pixel.pixel(9, 9).a, 255, 'centre is filled');
  assert.equal(pixel.pixel(2, 2).a, 0, 'corners stay empty');
  assert.equal(pixel.pixel(10, 2).a, 255, 'top of the ellipse');

  pixel.clear(color.clear);
  pixel.drawEllipse(2, 2, 17, 17, color.white);
  assert.equal(pixel.pixel(9, 2).a, 255, 'outline touches the top');
  assert.equal(pixel.pixel(9, 9).a, 0, 'centre stays empty');
});

await check('drawImage samples nearest-neighbour and scales', () => {
  const pixel = new PixelDisplay();
  pixel.layout(pageOf(8, 8));
  pixel.clear(color.clear);

  const source = {
    width: 2,
    height: 2,
    data: new Uint8ClampedArray([
      255, 0, 0, 255, 0, 255, 0, 255,
      0, 0, 255, 255, 255, 255, 255, 255,
    ]),
  };

  pixel.drawImage(source, 0, 0, 4, 4);
  assert.deepEqual({ ...pixel.pixel(0, 0) }, { ...rgba(255, 0, 0) });
  assert.deepEqual({ ...pixel.pixel(1, 0) }, { ...rgba(255, 0, 0) }, 'scaled up, not filtered');
  assert.deepEqual({ ...pixel.pixel(2, 0) }, { ...rgba(0, 255, 0) });
  assert.deepEqual({ ...pixel.pixel(3, 3) }, { ...color.white });
});

await check('scrollX and scrollY move the image and clear the gap', () => {
  const pixel = new PixelDisplay();
  pixel.layout(pageOf(5, 5));
  pixel.clear(color.clear);
  pixel.setPixel(1, 2, color.white);

  pixel.scrollX(1);
  assert.equal(pixel.pixel(2, 2).a, 255, 'moved right');
  assert.equal(pixel.pixel(1, 2).a, 0, 'old pixel cleared');

  pixel.scrollY(2);
  assert.equal(pixel.pixel(2, 4).a, 255, 'moved down');
  assert.equal(pixel.pixel(2, 2).a, 0, 'old row cleared');

  pixel.scrollY(-2);
  assert.equal(pixel.pixel(2, 2).a, 255, 'and back up');
});

await check('clear fills, resizes, and layout follows the page', () => {
  const pixel = new PixelDisplay();
  pixel.layout(pageOf(8, 6));

  pixel.clear(color.blue);
  assert.deepEqual({ ...pixel.pixel(0, 0) }, { ...color.blue });

  pixel.setPixel(1, 1, color.red);
  pixel.layout(pageOf(12, 9));
  assert.equal(pixel.width, 12);
  assert.equal(pixel.height, 9);
  assert.deepEqual({ ...pixel.pixel(1, 1) }, { ...color.red }, 'resizing keeps the overlap');

  pixel.clear(4, 3);
  assert.equal(pixel.width, 4);
  assert.equal(pixel.height, 3);
  assert.equal(pixel.pixel(5, 5), null);
});

await check('render presents through a buffer-sized surface and scales to the page', () => {
  const surface = makeCanvas();
  const pixel = new PixelDisplay({ createCanvas: () => surface });
  pixel.layout(pageOf(16, 12));
  pixel.clear(color.blue);

  const context = makeContext();
  pixel.render(context, pageOf(32, 24));

  assert.equal(surface.width, 16, 'the offscreen surface is buffer-sized');
  assert.equal(surface.context.puts.length, 1, 'the buffer is uploaded once');
  assert.equal(surface.context.puts[0][0].width, 16);
  assert.deepEqual(
    Array.from(surface.context.puts[0][0].data.slice(0, 4)),
    [0, 0, 170, 255],
    'the buffer pixels reach the uploaded image',
  );
  assert.deepEqual(context.draws.at(-1), [surface, 0, 0, 16, 12, 0, 0, 32, 24]);
  assert.equal(context.imageSmoothingEnabled, false);
});

await check('the pixel layer installs through the manager as gfx', () => {
  const manager = makeManager();
  manager.layout(pageOf(64, 48));
  manager.reset({ 3: displayMode.pixel });

  assert.equal(manager.gfx, manager.display(3));
  assert.equal(manager.display(3).width, 64);
  assert.equal(manager.display(3).height, 48);

  manager.display(3).mode = displayMode.off;
  assert.equal(manager.gfx, null);
});

/* ----------------------------------------------------------------- sprite */

group('sprite');

/**
 * Stands in for a sprite's source image: a 2x1 image data object holding one
 * opaque and one half-transparent pixel, so tint and alpha are both visible.
 *
 * @returns {StubImageData} the 2x1 image data
 */
function spriteImage() {
  return {
    width: 2,
    height: 1,
    data: new Uint8ClampedArray([200, 100, 50, 255, 200, 100, 50, 128]),
  };
}

/**
 * Stands in for an app's sprite layer, with a canvas factory that records
 * instead of rasterising.
 *
 * @param {object} [options] extra `SpriteDisplay` options, such as `sortByY`
 * @returns {import('../src/display/sprite.js').SpriteDisplay} the layer, off-screen until installed
 */
function spriteDisplay(options = {}) {
  return new SpriteDisplay({ createCanvas: () => makeCanvas(), ...options });
}

await check('a sprite holds validated properties and wakes its layer', () => {
  const display = spriteDisplay();
  display.layout(pageOf(100, 80));
  const sprite = display.add(new Sprite({ image: spriteImage(), x: 10, y: 20 }));

  assert.equal(display.sprites.length, 1);
  assert.equal(display.sprites[0], sprite);
  assert.equal(sprite.width, 2);
  assert.equal(sprite.height, 1, 'world size comes from the image and scale');

  display.clearDirty();
  sprite.x = 30;
  assert.equal(display.dirty, true, 'moving a sprite wakes the layer');

  display.clearDirty();
  sprite.tint = color.red;
  assert.equal(display.dirty, true, 'retinting wakes the layer');

  display.clearDirty();
  sprite.visible = false;
  assert.equal(display.dirty, true, 'hiding wakes the layer');

  display.clearDirty();
  display.sortByY = true;
  assert.equal(display.dirty, true, 'changing the draw order wakes the layer');

  assert.throws(() => {
    sprite.scale = 0;
  }, RangeError);
  assert.throws(() => {
    sprite.rotation = NaN;
  }, RangeError);
  assert.throws(() => {
    sprite.tint = 'red';
  }, TypeError);
  assert.throws(() => {
    sprite.image = 'nope';
  }, TypeError);
  assert.throws(() => display.add({}), TypeError);

  display.clearDirty();
  assert.equal(display.remove(sprite), true);
  assert.equal(display.sprites.length, 0);
  assert.equal(display.dirty, true, 'removing a sprite wakes the layer');
  assert.equal(display.remove(sprite), false);
});

await check('sprites draw through a transformed, centre-anchored path', () => {
  const display = spriteDisplay();
  display.layout(pageOf(100, 80));
  display.add(new Sprite({ image: spriteImage(), x: 50, y: 40, scale: 2, rotation: 90 }));

  const context = makeContext();
  display.render(context, pageOf(100, 80));

  assert.equal(display.drawn, 1);
  assert.equal(display.culled, 0);
  assert.equal(context.imageSmoothingEnabled, false);
  assert.deepEqual(context.calls, [
    ['save'],
    ['save'],
    ['translate', 50, 40],
    ['rotate', Math.PI / 2],
    ['scale', 2, 2],
    ['drawImage'],
    ['restore'],
    ['restore'],
  ]);

  const [source, sx, sy, sw, sh] = context.draws[0];
  assert.equal(source.width, 2, 'the image data was uploaded to a canvas');
  assert.deepEqual([sx, sy, sw, sh], [-1, -0.5, 2, 1], 'the image is centred on the sprite');

  display.clear();
  display.add(new Sprite({ image: spriteImage(), x: 50, y: 40 }));

  const upright = makeContext();
  display.render(upright, pageOf(100, 80));
  assert.equal(
    upright.calls.some(([name]) => name === 'rotate'),
    false,
    'an unrotated sprite skips the rotate call',
  );
});

await check('sprites outside the page are culled, not drawn', () => {
  const display = spriteDisplay();
  display.layout(pageOf(100, 100));
  display.add(new Sprite({ image: spriteImage(), x: 50, y: 50 }));
  display.add(new Sprite({ image: spriteImage(), x: 400, y: 50 }));
  display.add(new Sprite({ image: spriteImage(), x: 50, y: -400 }));
  display.add(new Sprite({ image: spriteImage(), x: 50, y: 50, visible: false }));

  const context = makeContext();
  display.render(context, pageOf(100, 100));
  assert.equal(display.drawn, 1);
  assert.equal(display.culled, 2, 'the two off-page sprites are skipped');
  assert.equal(context.draws.length, 1, 'a hidden sprite is not drawn at all');

  display.clear();
  display.add(new Sprite({ image: spriteImage(), x: -2, y: 50, scale: 10 }));
  const overlapping = makeContext();
  display.render(overlapping, pageOf(100, 100));
  assert.equal(display.drawn, 1, 'a sprite reaching into the page is kept');
  assert.equal(display.culled, 0);
});

await check('overlap uses a rotation-aware bounding box', () => {
  const image = { width: 4, height: 2, data: new Uint8ClampedArray(4 * 2 * 4) };
  const a = new Sprite({ image, x: 10, y: 10 });
  const b = new Sprite({ image, x: 13, y: 10 });
  assert.equal(a.overlap(b), true);
  assert.equal(a.overlap(b), b.overlap(a), 'overlap is symmetric');

  b.x = 16;
  assert.equal(a.overlap(b), false, 'separated boxes do not overlap');

  const turned = new Sprite({ image, x: 14, y: 10, rotation: 90 });
  assert.equal(a.overlap(turned), true, 'a rotated sprite has a larger box');
  assert.equal(a.overlap(null), false);
});

await check('sortByY draws upper sprites first', () => {
  const display = spriteDisplay({ sortByY: true });
  display.layout(pageOf(100, 100));
  display.add(new Sprite({ image: spriteImage(), x: 10, y: 70 }));
  display.add(new Sprite({ image: spriteImage(), x: 10, y: 10 }));

  const ys = (context) =>
    context.calls.filter(([name]) => name === 'translate').map(([, , y]) => y);

  const sorted = makeContext();
  display.render(sorted, pageOf(100, 100));
  assert.deepEqual(ys(sorted), [10, 70]);

  display.sortByY = false;
  const unsorted = makeContext();
  display.render(unsorted, pageOf(100, 100));
  assert.deepEqual(ys(unsorted), [70, 10], 'without sorting, array order wins');
});

await check('tint multiplies pixels and is cached per colour', () => {
  const display = spriteDisplay();
  display.layout(pageOf(100, 100));
  display.add(new Sprite({ image: spriteImage(), x: 50, y: 50, tint: rgba(255, 128, 0) }));

  const context = makeContext();
  display.render(context, pageOf(100, 100));

  const source = context.draws[0][0];
  const upload = source.context.puts[0][0];
  assert.deepEqual(Array.from(upload.data.slice(0, 4)), [200, 50, 0, 255]);
  assert.deepEqual(
    Array.from(upload.data.slice(4, 8)),
    [200, 50, 0, 128],
    'the sprite keeps its own alpha',
  );

  display.render(makeContext(), pageOf(100, 100));
  assert.equal(source.context.puts.length, 1, 'the tinted canvas is cached');

  display.clear();
  display.add(new Sprite({ image: spriteImage(), x: 50, y: 50, tint: rgba(255, 255, 255, 128) }));
  const translucent = makeContext();
  display.render(translucent, pageOf(100, 100));
  assert.equal(
    translucent.draws[0][0].context.puts[0][0].data[3],
    128,
    'the tint alpha scales the sprite alpha',
  );
});

await check('clear detaches a sprite so it stops waking the layer', () => {
  const display = spriteDisplay();
  display.layout(pageOf(100, 100));
  const sprite = display.add(new Sprite({ image: spriteImage(), x: 10, y: 10 }));

  display.clear();
  assert.equal(display.sprites.length, 0);
  assert.equal(display.dirty, true);

  display.clearDirty();
  sprite.x = 90;
  assert.equal(display.dirty, false, 'a removed sprite no longer wakes the layer');

  const context = makeContext();
  display.render(context, pageOf(100, 100));
  assert.equal(display.drawn, 0);
  assert.equal(context.calls.length, 0, 'an empty layer leaves the context untouched');
});

await check('a sprite layer composites over a text layer', () => {
  const manager = makeManager();
  manager.layout(pageOf(64, 36));
  manager.reset({ 2: displayMode.sprite, 3: displayMode.text });
  manager.display(3).print('A');

  const display = manager.display(2);
  display.add(new Sprite({ image: spriteImage(), x: 32, y: 18 }));

  const context = makeContext();
  manager.render(context, pageOf(64, 36));

  assert.equal(display.drawn, 1);
  assert.equal(context.draws.length, 2);
  assert.equal(context.draws[0][0], ATLAS.image, 'the text layer draws first');
  assert.equal(context.draws[1][0].width, 2, 'then the sprite');
  assert.deepEqual(context.calls.slice(-7), [
    ['save'],
    ['save'],
    ['translate', 32, 18],
    ['scale', 1, 1],
    ['drawImage'],
    ['restore'],
    ['restore'],
  ]);
});

/* ------------------------------------------------------------------- tile */

group('tile');

/**
 * Stands in for a tileset image: an 8x4 sheet of two 4x4 tiles, as image data.
 *
 * @returns {StubImageData} the 8x4 tile sheet
 */
function tileSet() {
  return { width: 8, height: 4, data: new Uint8ClampedArray(8 * 4 * 4) };
}

/**
 * Stands in for an app's tile layer, with a canvas factory that records instead
 * of rasterising.
 *
 * @param {object} [options] `TileDisplay` options: `image`, `tileSize`, `cellSize`, offsets
 * @returns {import('../src/display/tile.js').TileDisplay} the layer, off-screen until installed
 */
function tileDisplay(options = {}) {
  return new TileDisplay({ createCanvas: () => makeCanvas(), ...options });
}

await check('the tile grid follows the page, and cells round-trip', () => {
  const display = tileDisplay({ image: tileSet(), tileSize: 4, cellSize: 8 });
  display.layout(pageOf(50, 30));

  assert.equal(display.cellWidth, 8);
  assert.equal(display.cellHeight, 8);
  assert.equal(display.cols, 6, '50 / 8, floored');
  assert.equal(display.rows, 3, '30 / 8, floored');
  assert.equal(display.tilesX, 2);
  assert.equal(display.tilesY, 1);
  assert.equal(display.cell(0, 0), null, 'cells start empty');

  display.setCell(1, 1, 1);
  assert.equal(display.cell(1, 1), 1);

  display.setCellTileIndex(0, 0, 1);
  assert.equal(display.cell(0, 0), 1, 'setCellTileIndex is an alias');

  assert.throws(() => display.setCell(6, 0, 0), RangeError);
  assert.throws(() => display.setCell(0, 3, 0), RangeError);
  assert.throws(() => display.setCell(-1, 0, 0), RangeError);
  assert.throws(() => display.setCell(0, 0, -1), RangeError);
  assert.throws(() => display.setCell(0.5, 0, 0), RangeError);

  const square = tileDisplay({ tileSize: 12 });
  assert.equal(square.cellWidth, 12, 'cells default to the tile size');
  assert.equal(square.cellHeight, 12);
});

await check('render draws visible tiles and culls cells past the page', () => {
  const display = tileDisplay({ image: tileSet(), tileSize: 4, cellSize: 8 });
  display.layout(pageOf(64, 64));
  display.setCell(0, 0, 0);
  display.setCell(1, 0, 1);
  display.setCell(7, 7, 0);

  display.layout(pageOf(16, 16));
  assert.equal(display.cols, 2);
  assert.equal(display.rows, 2);

  const context = makeContext();
  display.render(context, pageOf(16, 16));

  assert.equal(display.drawn, 2, 'the two cells on the page are drawn');
  assert.equal(display.culled, 1, 'the cell past the right/bottom edge is skipped');
  assert.deepEqual(
    context.calls,
    [['save'], ['drawImage'], ['drawImage'], ['restore']],
    'one drawImage per visible cell',
  );
  assert.equal(context.imageSmoothingEnabled, false);

  const source = context.draws[0][0];
  assert.equal(source.width, 8, 'the image data became a canvas');
  assert.deepEqual(context.draws[0], [source, 0, 0, 4, 4, 0, 0, 8, 8]);
  assert.deepEqual(
    context.draws[1],
    [source, 4, 0, 4, 4, 8, 0, 8, 8],
    'tile 1 comes from the second tile slot and scales to the cell size',
  );
});

await check('scrollX and scrollY move cells and clear the gap', () => {
  const display = tileDisplay({ image: tileSet(), tileSize: 4, cellSize: 8 });
  display.layout(pageOf(64, 64));
  display.setCell(0, 0, 1);

  display.scrollX(1);
  assert.equal(display.cell(0, 0), null, 'the old column is cleared');
  assert.equal(display.cell(1, 0), 1, 'the cell moved right');

  display.scrollX(-1);
  assert.equal(display.cell(0, 0), 1, 'and back');

  display.scrollY(2);
  assert.equal(display.cell(0, 0), null);
  assert.equal(display.cell(0, 2), 1, 'the cell moved down');

  display.scrollY(-2);
  assert.equal(display.cell(0, 0), 1);
});

await check('odd rows and columns are offset by fractions of a cell', () => {
  const display = tileDisplay({ image: tileSet(), tileSize: 4, cellSize: 10 });
  display.layout(pageOf(100, 100));
  display.oddRowOffset = 0.5;
  display.oddColOffset = 0.25;

  display.setCell(0, 0, 0);
  display.setCell(1, 0, 1);
  display.setCell(0, 1, 0);

  const context = makeContext();
  display.render(context, pageOf(100, 100));

  const positions = context.draws.map(([, , , , , dx, dy]) => [dx, dy]);
  assert.deepEqual(positions, [[0, 0], [10, 2.5], [5, 10]]);
});

await check('setCell, scrolling and clear wake the layer', () => {
  const display = tileDisplay({ image: tileSet(), tileSize: 4, cellSize: 8 });
  display.layout(pageOf(64, 64));

  display.clearDirty();
  display.setCell(0, 0, 0);
  assert.equal(display.dirty, true, 'setting a cell wakes the layer');

  display.clearDirty();
  display.scrollX(1);
  assert.equal(display.dirty, true, 'scrolling wakes the layer');

  display.clearDirty();
  display.clear();
  assert.equal(display.dirty, true, 'clearing wakes the layer');
  assert.equal(display.cell(1, 0), null);
});

await check('a tile layer composites under a text layer', () => {
  const manager = makeManager();
  manager.layout(pageOf(64, 48));
  manager.reset({ 4: displayMode.text, 5: displayMode.tile });
  manager.display(4).print('A');

  const tile = manager.display(5);
  tile.image = tileSet();
  tile.tileSize = 8;
  tile.setCell(0, 0, 0);

  const context = makeContext();
  manager.render(context, pageOf(64, 48));

  assert.equal(context.draws.length, 2);
  assert.equal(context.draws[0][0].width, 8, 'layer 5 draws first');
  assert.equal(context.draws[1][0], ATLAS.image, 'then the text glyph');
  assert.equal(tile.drawn, 1);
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

await check('a translucent pixel layer draws over the text layer', () => {
  const manager = makeManager();
  manager.layout(pageOf(64, 36));
  manager.reset({ 3: displayMode.pixel, 4: displayMode.text });
  manager.display(4).print('A');

  const pixel = manager.display(3);
  pixel.clear(color.clear);
  pixel.fillRect(0, 0, 63, 35, rgba(255, 255, 255, 128));

  const context = makeContext();
  manager.render(context, pageOf(64, 36));

  assert.equal(context.draws.length, 2, 'the glyph and then the pixel layer');
  assert.equal(draws(context)[0].image, ATLAS.image, 'the text layer is the first draw');
  assert.deepEqual(context.draws[1].slice(-4), [0, 0, 64, 36], 'the pixel layer covers the page');
  assert.equal(pixel.pixel(0, 0).a, 128, 'the overlay keeps its alpha for compositing');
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
