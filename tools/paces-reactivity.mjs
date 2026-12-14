/**
 * Reactivity paces: TODO §8, in the order the checklist gives it.
 *
 * `tools/paces.mjs` covers the layer types and `tools/paces-compositing.mjs`
 * covers what happens between them. This module covers what happens when the
 * page itself changes: a resize must reach every layer exactly once, a
 * scrolling text buffer must survive it, sprites keep world coordinates while
 * the page scale changes, zoom and monitor DPR changes re-layout once, a
 * zero-sized page paints nothing at all, and an orientation flip or the
 * on-screen keyboard follows `visualViewport`.
 *
 * Run by `npm run paces`, after the compositing checks.
 */

import assert from 'node:assert/strict';
import { beginCheck } from './paces-control.mjs';

import {
  createDisplaySystem,
  displayMode,
  DisplayManager,
  PixelDisplay,
  SolidColorDisplay,
  Sprite,
  SpriteDisplay,
  TextDisplay,
  TileDisplay,
} from '../src/display/index.js';

/**
 * A stand-in glyph atlas: TextDisplay only hands `image` to `drawImage` and
 * reads the cell size, so the drawing can be recorded rather than repeated.
 *
 * @typedef {object} AtlasStub
 * @property {{kind: string}} image the opaque token every glyph draw carries
 * @property {number} cellWidth glyph width in pixels
 * @property {number} cellHeight glyph height in pixels
 * @property {number} columns glyph columns in the atlas image
 * @property {number} rows glyph rows in the atlas image
 * @property {number} width atlas image width in pixels
 * @property {number} height atlas image height in pixels
 */

/**
 * A glyph-atlas stub as the atlas record the text layer takes. The image token
 * stands in for the decoded sheet; every other field is shared with the record.
 *
 * @param {AtlasStub} stub the recording stub
 * @returns {AtlasStub & import('../src/display/font-atlas.js').FontAtlas} the same object
 */
function asAtlas(stub) {
  return /** @type {AtlasStub & import('../src/display/font-atlas.js').FontAtlas} */ (
    /** @type {unknown} */ (stub)
  );
}

/** @type {AtlasStub & import('../src/display/font-atlas.js').FontAtlas} */
const ATLAS = asAtlas({
  image: { kind: 'atlas-image' },
  cellWidth: 8,
  cellHeight: 12,
  columns: 16,
  rows: 16,
  width: 128,
  height: 192,
});

/**
 * A tile-set image stub: the tile layer reads its size and nothing else.
 *
 * @type {{width: number, height: number}}
 */
const TILES = { width: 32, height: 32 };

/**
 * One check's outcome, collected for the summary at the end.
 *
 * @typedef {object} CheckResult
 * @property {string} name the check's label, without its section prefix
 * @property {'ok' | 'fail'} status whether the check passed
 * @property {Error} [error] what it threw, present only on a failure
 */

/** @type {CheckResult[]} */
const results = [];

/**
 * Run one check and record whether it passed, so a failure cannot hide the rest.
 *
 * @param {string} name the check's label
 * @param {() => void | Promise<void>} fn the assertions; throwing fails the check
 * @returns {Promise<void>} resolves once the check has been recorded
 */
async function check(name, fn) {
  const finish = beginCheck(`reactivity / ${name}`);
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

/* ------------------------------------------------------------------ stubs */

/**
 * A fake 2D context that records the calls a reactive check needs to see: every
 * fill, glyph draw, transform and the sprite transform calls, plus the state a
 * real context saves and restores.
 *
 * @typedef {object} CanvasContextStub
 * @property {string} fillStyle the color the next fill uses
 * @property {Array<unknown[]>} fills every `fillRect` call, style first
 * @property {Array<unknown[]>} draws every `drawImage` call
 * @property {Array<number[]>} transforms every `setTransform` call
 * @property {Array<number[]>} translates every `translate` call
 * @property {number[]} rotations every `rotate` call, in radians
 * @property {Array<number[]>} scales every `scale` call
 * @property {boolean} imageSmoothingEnabled smoothing, saved and restored
 * @property {string} globalCompositeOperation composite mode, saved and restored
 * @property {number} globalAlpha layer alpha, saved and restored
 * @property {(...args: number[]) => void} setTransform replace the current transform
 * @property {() => void} save push the current state
 * @property {() => void} restore pop the last saved state
 * @property {(x: number, y: number) => void} translate record a translation
 * @property {(angle: number) => void} rotate record a rotation
 * @property {(x: number, y: number) => void} scale record a scale
 * @property {(...args: unknown[]) => void} fillRect record a fill
 * @property {(...args: unknown[]) => void} drawImage record a draw
 * @property {(width: number, height: number) => {width: number, height: number, data: Uint8ClampedArray}} createImageData a blank image
 * @property {() => void} putImageData accepted and ignored
 * @property {(x: number, y: number, width: number, height: number) => {width: number, height: number, data: Uint8ClampedArray}} getImageData a blank image
 */

/**
 * A context stub that records the calls a reactive check needs to see.
 *
 * The intersection keeps the recorder members visible and lets the stub stand
 * in wherever a layer's `render` takes a real context.
 *
 * @returns {CanvasContextStub & CanvasRenderingContext2D} an empty, opaque,
 *   untransformed context
 */
function makeContext() {
  const state = {
    imageSmoothingEnabled: true,
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    transform: [1, 0, 0, 1, 0, 0],
  };
  /** @type {Array<typeof state>} */
  const stack = [];

  /** @type {CanvasContextStub} */
  const context = {
    fillStyle: '',
    fills: [],
    draws: [],
    transforms: [],
    translates: [],
    rotations: [],
    scales: [],
    get imageSmoothingEnabled() {
      return state.imageSmoothingEnabled;
    },
    set imageSmoothingEnabled(value) {
      state.imageSmoothingEnabled = value;
    },
    get globalCompositeOperation() {
      return state.globalCompositeOperation;
    },
    set globalCompositeOperation(value) {
      state.globalCompositeOperation = value;
    },
    get globalAlpha() {
      return state.globalAlpha;
    },
    set globalAlpha(value) {
      state.globalAlpha = value;
    },
    setTransform(...args) {
      state.transform = args;
      context.transforms.push(args);
    },
    save() {
      stack.push({ ...state, transform: state.transform.slice() });
    },
    restore() {
      const previous = stack.pop();
      if (previous) Object.assign(state, previous);
    },
    translate(x, y) {
      context.translates.push([x, y]);
    },
    rotate(angle) {
      context.rotations.push(angle);
    },
    scale(x, y) {
      context.scales.push([x, y]);
    },
    fillRect(...args) {
      context.fills.push([context.fillStyle, ...args]);
    },
    drawImage(...args) {
      context.draws.push(args);
    },
    createImageData(width, height) {
      return { width, height, data: new Uint8ClampedArray(width * height * 4) };
    },
    putImageData() {},
    getImageData(x, y, width, height) {
      return { width, height, data: new Uint8ClampedArray(width * height * 4) };
    },
  };

  return /** @type {CanvasContextStub & CanvasRenderingContext2D} */ (
    /** @type {unknown} */ (context)
  );
}

/**
 * A canvas stand-in: a size, a style bag and one recording context.
 *
 * @typedef {object} CanvasStub
 * @property {number} width backing-store width in device pixels
 * @property {number} height backing-store height in device pixels
 * @property {Record<string, string>} style the CSS the page sets on it
 * @property {CanvasContextStub} context the context it hands out
 * @property {() => CanvasContextStub} getContext always the same context
 */

/**
 * A canvas stub with its own context, so each check can inspect what was drawn.
 *
 * @returns {CanvasStub & HTMLCanvasElement} an empty canvas
 */
function makeCanvas() {
  const context = makeContext();
  /** @type {CanvasStub} */
  const canvas = {
    width: 0,
    height: 0,
    style: {},
    context,
    getContext: () => context,
  };
  return /** @type {CanvasStub & HTMLCanvasElement} */ (/** @type {unknown} */ (canvas));
}

/**
 * The recording canvas a page was built over. The page types its canvas as a DOM
 * canvas; the checks want the stub's recorder back.
 *
 * @param {HTMLCanvasElement} canvas the page's canvas
 * @returns {CanvasStub} the same object, with its recorder visible
 */
function stubCanvas(canvas) {
  return /** @type {CanvasStub} */ (/** @type {unknown} */ (canvas));
}

/**
 * A document stub: enough for the page to style the body and ask for canvases.
 *
 * @typedef {object} DocumentStub
 * @property {{style: Record<string, string>, appendChild: () => void}} body the page styles this
 * @property {{style: Record<string, string>}} documentElement and this
 * @property {() => null} getElementById nothing is in the document
 * @property {() => CanvasStub} createElement a fresh canvas stub
 */

/**
 * A document with a styleable body and no elements in it.
 *
 * @returns {DocumentStub & Document} the document
 */
function makeDocument() {
  /** @type {DocumentStub} */
  const doc = {
    body: { style: {}, appendChild() {} },
    documentElement: { style: {} },
    getElementById: () => null,
    createElement: () => makeCanvas(),
  };
  return /** @type {DocumentStub & Document} */ (/** @type {unknown} */ (doc));
}

/**
 * The part of a `Page` these checks need: a size and a pixel ratio. A real page
 * also carries the canvas and its listeners, which nothing here touches.
 *
 * @typedef {object} PageSize
 * @property {number} width viewport width in CSS pixels
 * @property {number} height viewport height in CSS pixels
 * @property {number} dpr device pixel ratio
 */

/**
 * Make the page descriptor every layer's `layout` and `render` takes.
 *
 * @param {number} width viewport width in CSS pixels
 * @param {number} height viewport height in CSS pixels
 * @param {number} [dpr=1] device pixel ratio
 * @returns {PageSize} the page
 */
function pageOf(width, height, dpr = 1) {
  return { width, height, dpr };
}

/**
 * A manager with every layer type a reactivity check needs, each factory
 * supplying the canvas or tile image the layer would normally build itself.
 *
 * @returns {DisplayManager} a manager with all five display types registered
 */
function makeManager() {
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
    (options) => new TileDisplay({ ...options, image: TILES, createCanvas: () => makeCanvas() }),
  );
  manager.registerType(displayMode.text, (options) => new TextDisplay({ ...options, atlas: ATLAS }));
  return manager;
}

/**
 * A minimal event registry: listeners by type, fired on demand.
 *
 * @typedef {object} Emitter
 * @property {(type: string, listener: (event: {type: string}) => void) => void} add listen for a type
 * @property {(type: string, listener: (event: {type: string}) => void) => void} remove stop listening
 * @property {(type: string) => void} fire call every listener of a type
 */

/**
 * The part of `visualViewport` the page reads: a size and its listeners.
 *
 * @typedef {object} ViewportStub
 * @property {number} width visible width in CSS pixels
 * @property {number} height visible height in CSS pixels
 * @property {(type: string, listener: (event: {type: string}) => void) => void} addEventListener
 * @property {(type: string, listener: (event: {type: string}) => void) => void} removeEventListener
 */

/**
 * The window a display system needs, with listeners, frames and timers a check
 * drives by hand.
 *
 * @typedef {object} WindowStub
 * @property {number} innerWidth window width in CSS pixels
 * @property {number} innerHeight window height in CSS pixels
 * @property {number} devicePixelRatio the screen's pixel ratio
 * @property {ViewportStub | null} visualViewport the visible viewport, when the check has one
 * @property {(type: string, listener: (event: {type: string}) => void) => void} addEventListener
 * @property {(type: string, listener: (event: {type: string}) => void) => void} removeEventListener
 * @property {(callback: (time: number) => void) => number} requestAnimationFrame queue a frame
 * @property {(id: number) => void} cancelAnimationFrame drop a queued frame
 * @property {(callback: () => void, ms?: number) => number} setTimeout queue a timer
 * @property {(id: number) => void} clearTimeout drop a queued timer
 */

/**
 * A fake browser the display system runs inside, with a clock a check advances.
 *
 * @typedef {object} Scheduler
 * @property {WindowStub & Window} win the window the display system uses
 * @property {() => number} now monotonic time in milliseconds, 16 ms a frame
 * @property {() => number} pendingFrames frames queued but not run yet
 * @property {(width: number, height: number) => void} setViewport resize the visual viewport only
 * @property {() => boolean} runFrame run the next queued frame; false when none is queued
 * @property {(type: string) => void} fire fire a window event
 * @property {(type: string) => void} fireViewport fire a visual-viewport event
 */

/**
 * A window whose events, animation frames and timers only run when the check
 * says so, so one "browser zoom" is one deterministic burst of events.
 *
 * The helpers it returns are the handles a check uses to simulate the browser:
 * resize the visual viewport, fire an event, or run the frame the display system
 * queued — nothing happens on its own.
 *
 * @param {object} [options] the initial viewport
 * @param {number} [options.width=800] window width in CSS pixels
 * @param {number} [options.height=600] window height in CSS pixels
 * @param {number} [options.dpr=1] device pixel ratio
 * @param {{width: number, height: number} | null} [options.viewport=null] visible viewport, when one is wanted
 * @returns {Scheduler} the window, its clock and the handles to drive it with
 */
function makeScheduler({ width = 800, height = 600, dpr = 1, viewport = null } = {}) {
  let time = 0;
  let ids = 0;
  const frames = new Map();
  const timers = new Map();
  const windowListeners = new Map();
  const viewportListeners = new Map();

  /**
   * Build one event registry over a map of listener sets.
   *
   * @param {Map<string, Set<(event: {type: string}) => void>>} listeners where the listeners live
   * @returns {Emitter} add, remove and fire for those listeners
   */
  function emitter(listeners) {
    return {
      add(type, listener) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)?.add(listener);
      },
      remove(type, listener) {
        listeners.get(type)?.delete(listener);
      },
      fire(type) {
        for (const listener of listeners.get(type) ?? []) listener({ type });
      },
    };
  }

  const windowEvents = emitter(windowListeners);
  const viewportEvents = emitter(viewportListeners);

  const visualViewport = viewport
    ? {
        width: viewport.width,
        height: viewport.height,
        addEventListener: viewportEvents.add,
        removeEventListener: viewportEvents.remove,
      }
    : null;

  /** @type {WindowStub} */
  const window = {
    innerWidth: width,
    innerHeight: height,
    devicePixelRatio: dpr,
    visualViewport,
    addEventListener: windowEvents.add,
    removeEventListener: windowEvents.remove,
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
    win: /** @type {WindowStub & Window} */ (/** @type {unknown} */ (window)),
    now: () => time,
    pendingFrames: () => frames.size,
    setViewport(nextWidth, nextHeight) {
      if (!visualViewport) return;
      visualViewport.width = nextWidth;
      visualViewport.height = nextHeight;
    },
    runFrame() {
      const entry = [...frames.entries()][0];
      if (!entry) return false;
      frames.delete(entry[0]);
      time += 16;
      entry[1](time);
      return true;
    },
    fire: windowEvents.fire,
    fireViewport: viewportEvents.fire,
  };
}

/**
 * A display system over a scheduler's window, with no real canvas behind it.
 *
 * @param {Scheduler} scheduler the fake browser to draw into
 * @param {object} [options] the layer stack, when the default is not wanted
 * @param {Record<number, number>} [options.stack] layer index to display mode
 * @returns {ReturnType<typeof createDisplaySystem>} the system, not yet started
 */
function makeSystem(scheduler, { stack = { 3: displayMode.text, 7: displayMode.solidColor } } = {}) {
  return createDisplaySystem({
    canvas: makeCanvas(),
    window: scheduler.win,
    document: makeDocument(),
    atlas: ATLAS,
    now: scheduler.now,
    stack,
  });
}

/* ------------------------------------------------------------- page layout */

await check('every layer surface follows the page through a series of resizes', () => {
  const manager = makeManager();
  /** @type {Array<[number, number]>} */
  const sizes = [
    [1024, 768],
    [320, 200],
    [333, 217],
    [800, 600],
  ];

  const first = sizes[0];
  assert.ok(first, 'the first page size');
  const [firstWidth, firstHeight] = first;
  manager.layout(pageOf(firstWidth, firstHeight));
  manager.reset({
    0: displayMode.sprite,
    1: displayMode.tile,
    2: displayMode.pixel,
    3: displayMode.text,
    7: displayMode.solidColor,
  });

  const text = /** @type {TextDisplay} */ (manager.display(3));
  const pixel = /** @type {PixelDisplay} */ (manager.display(2));
  const tile = /** @type {TileDisplay} */ (manager.display(1));

  for (const [width, height] of sizes) {
    const page = pageOf(width, height);
    manager.layout(page);

    const cols = Math.max(1, Math.floor(width / 8));
    const rows = Math.max(1, Math.floor(height / 12));
    assert.equal(text.cols, cols, `text columns at ${width}x${height}`);
    assert.equal(text.rows, rows, `text rows at ${width}x${height}`);
    assert.ok(cols * 8 <= width && (cols + 1) * 8 > width, 'the text grid covers the page width');

    assert.equal(pixel.width, width, `pixel buffer width at ${width}x${height}`);
    assert.equal(pixel.height, height, `pixel buffer height at ${width}x${height}`);

    assert.equal(tile.cols, Math.max(1, Math.floor(width / 16)), 'tile columns match the page');
    assert.equal(tile.rows, Math.max(1, Math.floor(height / 16)), 'tile rows match the page');

    // A cell in the last visible column is drawn, not culled: the tile layer's
    // bounds are the page's bounds.
    tile.clear();
    tile.setCell(tile.cols - 1, 0, 0);
    const context = makeContext();
    manager.render(context, page);
    assert.equal(tile.drawn, 1, 'the last visible tile column is on the page');
    assert.equal(tile.culled, 0, 'and nothing visible is culled');
  }
});

/* ------------------------------------------------------------ text scroll */

/**
 * Read a text layer's visible rows as strings, trailing blanks trimmed, so a
 * resize can be compared line for line.
 *
 * @param {TextDisplay} display the layer to read
 * @returns {string[]} one string per visible row
 */
function readRows(display) {
  const rows = [];
  for (let row = 0; row < display.rows; row += 1) {
    let line = '';
    for (let column = 0; column < display.cols; column += 1) line += display.cell(column, row);
    rows.push(line.replace(/ +$/u, ''));
  }
  return rows;
}

await check('resizing a scrolling text layer neither duplicates nor drops lines', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(400, 120));
  assert.equal(text.cols, 50);
  assert.equal(text.rows, 10);

  const lines = [
    'alpha',
    'bravo',
    'charlie',
    'delta',
    'echo',
    'foxtrot',
    'golf',
    'hotel',
    'india',
    'juliet',
    'kilo',
    'lima',
  ];
  text.print(lines.join('\n'));

  const expected = lines.slice(2);
  assert.deepEqual(readRows(text), expected, 'two newlines at the bottom scroll two lines out');

  text.layout(pageOf(240, 120));
  assert.equal(text.cols, 30);
  assert.deepEqual(readRows(text), expected, 'a narrower page clips columns without reflowing');

  text.print('\nmike');
  const continued = [...expected.slice(1), 'mike'];
  assert.deepEqual(readRows(text), continued, 'scrolling continues from the kept buffer');

  text.layout(pageOf(240, 84));
  assert.equal(text.rows, 7);
  assert.deepEqual(readRows(text), continued.slice(0, 7), 'a shorter page clips rows, it does not lose them');

  text.layout(pageOf(400, 120));
  assert.equal(text.rows, 10);
  assert.deepEqual(readRows(text), continued, 'growing the page again reveals every line');
});

/* ---------------------------------------------------------------- sprites */

await check('sprites keep their world coordinates when the page resizes', () => {
  const layer = new SpriteDisplay({ createCanvas: () => makeCanvas() });
  const image = { width: 16, height: 16 };
  const sprite = new Sprite({ image, x: 120, y: 90, scale: 2, rotation: 45 });
  layer.layout(pageOf(800, 600));
  layer.add(sprite);

  const big = makeContext();
  layer.render(big, pageOf(800, 600));
  assert.equal(layer.drawn, 1);
  assert.deepEqual(big.translates, [[120, 90]], 'the centre is the world coordinate');
  assert.deepEqual(big.scales, [[2, 2]], 'the sprite scale is its own, not the page scale');
  assert.deepEqual(big.rotations, [Math.PI / 4]);
  assert.deepEqual(big.draws, [[image, -8, -8, 16, 16]], 'the image is drawn around its centre');

  layer.layout(pageOf(400, 300));
  const small = makeContext();
  layer.render(small, pageOf(400, 300));
  assert.equal(sprite.x, 120, 'a resize does not move the sprite');
  assert.equal(sprite.y, 90);
  assert.equal(sprite.scale, 2);
  assert.deepEqual(small.translates, [[120, 90]], 'the same world coordinate in the new page');
  assert.deepEqual(small.scales, [[2, 2]]);
  assert.deepEqual(small.draws, [[image, -8, -8, 16, 16]]);

  // At 2x the context is scaled, not the sprite: coordinates stay in CSS pixels.
  const zoomed = makeContext();
  layer.render(zoomed, pageOf(400, 300, 2));
  assert.deepEqual(zoomed.translates, [[120, 90]]);

  // Culling follows the page, so a sprite off the smaller page comes back.
  const offPage = new Sprite({ image, x: 600, y: 120 });
  layer.add(offPage);
  const clipped = makeContext();
  layer.render(clipped, pageOf(400, 300));
  assert.equal(layer.drawn, 1);
  assert.equal(layer.culled, 1, 'a sprite past the page edge is culled');

  const restored = makeContext();
  layer.render(restored, pageOf(800, 600));
  assert.equal(layer.drawn, 2, 'and drawn again when the page grows back');
  assert.equal(layer.culled, 0);
});

/* -------------------------------------------------------------- zoom / DPR */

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

await check('browser zoom and DPR changes re-layout exactly once', () => {
  const scheduler = makeScheduler({
    width: 800,
    height: 600,
    dpr: 1,
    viewport: { width: 800, height: 600 },
  });
  const system = makeSystem(scheduler);
  textOf(system).print('A');
  system.start();

  // Count re-layouts, so "exactly once" is measured rather than assumed.
  let layouts = 0;
  const layout = system.manager.layout.bind(system.manager);
  system.manager.layout = (page) => {
    layouts += 1;
    return layout(page);
  };

  const canvas = stubCanvas(system.page.canvas);
  canvas.context.transforms.length = 0;
  canvas.context.draws.length = 0;

  // Browser zoom: the CSS viewport shrinks while the device pixel ratio rises,
  // and every resize source fires before the next frame.
  scheduler.win.innerWidth = 640;
  scheduler.win.innerHeight = 480;
  scheduler.win.devicePixelRatio = 1.25;
  scheduler.setViewport(640, 480);
  scheduler.fire('resize');
  scheduler.fire('orientationchange');
  scheduler.fireViewport('resize');
  scheduler.fireViewport('scroll');

  assert.equal(layouts, 1, 'four invalidations, one coalesced re-layout');
  assert.equal(scheduler.pendingFrames(), 1, 'and one queued paint');
  assert.equal(system.page.width, 640);
  assert.equal(system.page.height, 480);
  assert.equal(system.page.dpr, 1.25);
  assert.equal(canvas.width, 800, 'the backing store follows the zoomed size');
  assert.equal(canvas.height, 600);
  assert.equal(textOf(system).cols, 80, 'the grid follows the zoomed CSS width');
  assert.equal(textOf(system).rows, 40);

  scheduler.runFrame();
  assert.equal(layouts, 1, 'painting does not re-layout again');
  assert.deepEqual(
    canvas.context.transforms.at(-1),
    [1.25, 0, 0, 1.25, 0, 0],
    'the context is scaled to the device pixel ratio',
  );
  assert.equal(canvas.context.imageSmoothingEnabled, false, 'nearest-neighbour stays on');

  const glyph = canvas.context.draws.find((draw) => draw[0] === ATLAS.image);
  assert.ok(glyph, 'the text layer painted');
  assert.deepEqual(glyph.slice(3, 5), [8, 12], 'a glyph is 8x12 source pixels');
  assert.deepEqual(glyph.slice(7, 9), [8, 12], 'and 8x12 CSS pixels on the page: crisp, not blurred');

  // Panel or monitor DPR changes without a CSS size change.
  scheduler.win.devicePixelRatio = 2;
  scheduler.fire('resize');
  assert.equal(layouts, 2, 'a monitor DPR change is one more re-layout');
  assert.equal(canvas.width, 1280);
  assert.equal(canvas.height, 960);

  // Sub-pixel DPR noise is not a size change.
  scheduler.win.devicePixelRatio = 2.004;
  scheduler.fire('resize');
  assert.equal(layouts, 2, 'sub-pixel DPR noise is ignored');
  assert.equal(system.page.dpr, 2);

  system.dispose();
});

/* --------------------------------------------------------------- zero size */

await check('a zero-sized page paints nothing and never divides by zero', () => {
  const scheduler = makeScheduler({
    width: 0,
    height: 0,
    dpr: 1,
    viewport: { width: 0, height: 0 },
  });
  const system = makeSystem(scheduler, {
    stack: { 2: displayMode.pixel, 3: displayMode.text, 7: displayMode.solidColor },
  });
  const canvas = stubCanvas(system.page.canvas);
  system.start();

  assert.equal(system.page.width, 0, 'a hidden page is zero wide');
  assert.equal(system.page.height, 0);
  assert.equal(canvas.width, 0, 'the backing store is zero too');
  assert.equal(canvas.height, 0);
  assert.equal(canvas.context.fills.length, 0, 'no background fill on an empty page');
  assert.equal(canvas.context.draws.length, 0, 'no glyphs on an empty page');
  assert.equal(system.lastFrameMs, 0, 'nothing was timed');
  assert.equal(system.overBudgetFrames, 0);
  assert.equal(system.asleep, true, 'the loop clears its dirty flags and sleeps');

  const text = textOf(system);
  assert.equal(text.cols, 1, 'the grid stays at least one cell wide');
  assert.equal(text.rows, 1, 'and one row tall');
  const gfx = /** @type {PixelDisplay} */ (system.display(2));
  assert.equal(gfx.width, 1, 'the pixel buffer stays at least one pixel');
  assert.equal(gfx.height, 1);

  // The page comes back: every layer follows and painting resumes.
  scheduler.win.innerWidth = 320;
  scheduler.win.innerHeight = 240;
  scheduler.setViewport(320, 240);
  scheduler.fire('resize');
  assert.equal(scheduler.pendingFrames(), 1, 'the visible page queues a paint');
  scheduler.runFrame();

  assert.equal(system.page.width, 320);
  assert.equal(system.page.height, 240);
  assert.equal(canvas.width, 320);
  assert.equal(canvas.height, 240);
  assert.equal(text.cols, 40);
  assert.equal(text.rows, 20);
  assert.equal(gfx.width, 320);
  assert.equal(gfx.height, 240);
  assert.ok(canvas.context.fills.length > 0, 'the resized page paints again');

  system.dispose();
});

/* --------------------------------------------- orientation and keyboard */

await check('orientation flips and the on-screen keyboard follow the visual viewport', () => {
  const scheduler = makeScheduler({
    width: 800,
    height: 400,
    dpr: 1,
    viewport: { width: 800, height: 400 },
  });
  const system = makeSystem(scheduler);
  const canvas = stubCanvas(system.page.canvas);
  system.start();

  assert.equal(system.page.width, 800);
  assert.equal(system.page.height, 400);

  // Count re-layouts, so "exactly once" is measured rather than assumed.
  let layouts = 0;
  const layout = system.manager.layout.bind(system.manager);
  system.manager.layout = (page) => {
    layouts += 1;
    return layout(page);
  };

  // Landscape to portrait: window and visual viewport swap together.
  scheduler.win.innerWidth = 400;
  scheduler.win.innerHeight = 800;
  scheduler.setViewport(400, 800);
  scheduler.fire('orientationchange');

  assert.equal(system.page.width, 400);
  assert.equal(system.page.height, 800);
  assert.equal(textOf(system).cols, 50, 'the text grid turns with the page');
  assert.equal(textOf(system).rows, 66);
  assert.equal(canvas.width, 400);
  assert.equal(canvas.height, 800);
  assert.equal(layouts, 1);
  scheduler.runFrame();

  // The on-screen keyboard covers the bottom half: only the visual viewport
  // shrinks, the window does not.
  scheduler.setViewport(400, 400);
  scheduler.fireViewport('resize');

  assert.equal(system.page.height, 400, 'the visual viewport wins over innerHeight');
  assert.equal(canvas.height, 400);
  assert.equal(textOf(system).rows, 33, 'the grid follows the visible height');
  assert.equal(layouts, 2);
  scheduler.runFrame();

  scheduler.fireViewport('scroll');
  assert.equal(layouts, 2, 'a viewport scroll with no size change does not re-layout');
  assert.equal(system.asleep, true);

  system.dispose();
});

/* ----------------------------------------------------------------- report */

const failed = results.filter((result) => result.status === 'fail');

console.log('\nreactivity paces');
for (const result of results) {
  const label = result.status === 'ok' ? 'ok  ' : 'FAIL';
  console.log(`  ${label} reactivity / ${result.name}`);
  if (result.error) {
    console.log(`       ${result.error.message.split('\n').join('\n       ')}`);
  }
}

console.log(`\n${results.length - failed.length} reactivity checks passed, ${failed.length} failed`);

if (failed.length > 0) process.exitCode = 1;
