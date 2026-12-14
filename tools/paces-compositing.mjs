/**
 * Compositing paces: the checks that need a context with real state semantics.
 *
 * `tools/paces.mjs` covers the layer types with a simple context stub. This
 * module covers what happens between the layers — draw order, per-layer alpha,
 * context isolation, the DPR cap and the frame-budget warning — with a stub
 * that saves and restores the state a canvas actually keeps, so leaked state is
 * observable instead of silently ignored.
 *
 * Run by `npm run paces`, after the layer checks.
 */

import assert from 'node:assert/strict';
import { beginCheck } from './paces-control.mjs';

import {
  color,
  createDisplaySystem,
  createPage,
  displayMode,
  DisplayManager,
  SolidColorDisplay,
  TextDisplay,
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
  const finish = beginCheck(`compositing / ${name}`);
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
 * A fake 2D context that keeps the state a real one saves and restores, so a
 * layer that leaks a transform, alpha or composite mode is caught instead of
 * silently ignored. Draws are recorded, not rasterised.
 *
 * @typedef {object} CanvasContextStub
 * @property {string} fillStyle the color the next fill uses
 * @property {Array<unknown[]>} fills every `fillRect` call, style first
 * @property {Array<unknown[]>} draws every `drawImage` call
 * @property {Array<number[]>} transforms every `setTransform` call
 * @property {number[]} fillAlphas the `globalAlpha` in force for each fill
 * @property {number[]} drawAlphas the `globalAlpha` in force for each draw
 * @property {boolean} imageSmoothingEnabled smoothing, saved and restored
 * @property {string} globalCompositeOperation composite mode, saved and restored
 * @property {number} globalAlpha layer alpha, saved and restored
 * @property {(...args: number[]) => void} setTransform replace the current transform
 * @property {() => void} save push the current state
 * @property {() => void} restore pop the last saved state
 * @property {() => void} translate accepted and ignored
 * @property {() => void} rotate accepted and ignored
 * @property {() => void} scale accepted and ignored
 * @property {(...args: unknown[]) => void} fillRect record a fill
 * @property {(...args: unknown[]) => void} drawImage record a draw
 * @property {(width: number, height: number) => {width: number, height: number, data: Uint8ClampedArray}} createImageData a blank image
 * @property {() => void} putImageData accepted and ignored
 * @property {(x: number, y: number, width: number, height: number) => {width: number, height: number, data: Uint8ClampedArray}} getImageData a blank image
 */

/**
 * A context stub that keeps the state a real 2D context saves and restores.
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
    fillAlphas: [],
    drawAlphas: [],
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
    translate() {},
    rotate() {},
    scale() {},
    fillRect(...args) {
      context.fills.push([context.fillStyle, ...args]);
      context.fillAlphas.push(state.globalAlpha);
    },
    drawImage(...args) {
      context.draws.push(args);
      context.drawAlphas.push(state.globalAlpha);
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
 * The window a page measures, with no events to listen to.
 *
 * @typedef {object} WindowStub
 * @property {number} innerWidth viewport width in CSS pixels
 * @property {number} innerHeight viewport height in CSS pixels
 * @property {number} devicePixelRatio the screen's pixel ratio
 * @property {null} visualViewport absent, so the page falls back to `inner*`
 * @property {() => void} addEventListener accepted and ignored
 * @property {() => void} removeEventListener accepted and ignored
 * @property {(callback: () => void) => number} requestAnimationFrame a timer id
 * @property {(id: number) => void} cancelAnimationFrame stop that timer
 */

/**
 * A window stub reporting the size and pixel ratio a check asks for.
 *
 * @param {object} [options] the viewport to report
 * @param {number} [options.width=800] viewport width in CSS pixels
 * @param {number} [options.height=600] viewport height in CSS pixels
 * @param {number} [options.dpr=1] device pixel ratio
 * @returns {WindowStub & Window} a quiet window of that size
 */
function makeWindow({ width = 800, height = 600, dpr = 1 } = {}) {
  /** @type {WindowStub} */
  const window = {
    innerWidth: width,
    innerHeight: height,
    devicePixelRatio: dpr,
    visualViewport: null,
    addEventListener() {},
    removeEventListener() {},
    // Node's timer handle is an object, not the number a frame id is in a
    // browser; the page only hands the id back to cancelAnimationFrame.
    requestAnimationFrame: (callback) =>
      /** @type {number} */ (/** @type {unknown} */ (setTimeout(callback, 0))),
    cancelAnimationFrame: (id) => clearTimeout(id),
  };
  return /** @type {WindowStub & Window} */ (/** @type {unknown} */ (window));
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
 * A manager with just the two layer types these checks use.
 *
 * @returns {DisplayManager} a manager that can build solid-color and text layers
 */
function makeManager() {
  const manager = new DisplayManager();
  manager.registerType(displayMode.solidColor, (options) => new SolidColorDisplay(options));
  manager.registerType(displayMode.text, (options) => new TextDisplay({ ...options, atlas: ATLAS }));
  return manager;
}

/* -------------------------------------------------------------- draw order */

await check('strict back-to-front order puts layer 0 last', () => {
  const manager = makeManager();
  manager.layout(pageOf(64, 36));
  manager.reset({
    0: displayMode.text,
    2: displayMode.text,
    5: displayMode.text,
    7: displayMode.solidColor,
  });

  /** @type {number[]} */
  const order = [];
  for (let index = 0; index < manager.layerCount; index += 1) {
    const display = manager.display(index);
    if (display.mode === displayMode.off) continue;
    // Wrap each visible layer's render, so the order the manager calls them in
    // is observable.
    const original = display.render.bind(display);
    display.render = (ctx, page) => {
      order.push(index);
      original(ctx, page);
    };
  }

  manager.render(makeContext(), pageOf(64, 36));
  assert.deepEqual(order, [7, 5, 2, 0]);
});

/* ------------------------------------------------------------- layer alpha */

await check('global alpha fades a layer without touching its contents', () => {
  const manager = makeManager();
  manager.layout(pageOf(64, 36));
  manager.reset({ 3: displayMode.text, 7: displayMode.solidColor });

  const text = /** @type {TextDisplay} */ (manager.display(3));
  const solid = /** @type {SolidColorDisplay} */ (manager.display(7));
  text.print('A');
  solid.color = color.blue;

  solid.alpha = 0.5;
  const context = makeContext();
  manager.render(context, pageOf(64, 36));
  assert.deepEqual(context.fillAlphas, [0.5], 'the background fades as one layer');
  assert.deepEqual(context.drawAlphas, [1], 'the layer above is untouched');

  text.alpha = 0.25;
  const faded = makeContext();
  manager.render(faded, pageOf(64, 36));
  assert.deepEqual(faded.drawAlphas, [0.25], 'the glyphs fade too');
  assert.equal(faded.draws[0]?.[0], ATLAS.image, 'the glyphs come from the same atlas');
  assert.equal(text.cell(0, 0), 'A', 'the layer still holds its text');
});

await check('a fully transparent layer is not composited at all', () => {
  const manager = makeManager();
  manager.layout(pageOf(64, 36));
  manager.reset({ 3: displayMode.text });
  const text = /** @type {TextDisplay} */ (manager.display(3));
  text.print('A');
  text.alpha = 0;

  const context = makeContext();
  manager.render(context, pageOf(64, 36));
  assert.equal(context.transforms.length, 0, 'no transform work for an invisible layer');
  assert.equal(context.draws.length, 0);
});

await check('alpha is validated, wakes the layer and survives a layout', () => {
  const display = new TextDisplay({ atlas: ATLAS });
  assert.equal(display.alpha, 1, 'layers start opaque');
  display.layout(pageOf(64, 36));
  display.clearDirty();

  display.alpha = 0.5;
  assert.equal(display.dirty, true, 'changing alpha wakes the layer');
  display.clearDirty();
  display.alpha = 0.5;
  assert.equal(display.dirty, false, 'the same value is not a change');

  assert.throws(() => {
    display.alpha = 1.5;
  }, RangeError);
  assert.throws(() => {
    display.alpha = -0.1;
  }, RangeError);
  assert.throws(() => {
    // @ts-expect-error - a string is not a valid alpha; the setter must throw
    display.alpha = '0.5';
  }, TypeError);
  assert.throws(() => {
    display.alpha = NaN;
  }, TypeError);

  display.layout(pageOf(80, 48));
  assert.equal(display.alpha, 0.5, 'a resize keeps the fade');
});

await check('a leaked context state cannot reach the layer above', () => {
  const manager = makeManager();
  manager.layout(pageOf(64, 36));
  manager.reset({ 3: displayMode.text, 7: displayMode.solidColor });
  /** @type {SolidColorDisplay} */ (manager.display(7)).color = color.blue;

  // A layer that misbehaves: alpha, composite mode, smoothing and transform all
  // leaked into the shared context.
  manager.display(3).render = (ctx) => {
    ctx.globalAlpha = 0.1;
    ctx.globalCompositeOperation = 'lighter';
    ctx.imageSmoothingEnabled = true;
    ctx.setTransform(3, 0, 0, 3, 0, 0);
    ctx.fillRect(0, 0, 1, 1);
  };

  const context = makeContext();
  manager.render(context, pageOf(64, 36));

  assert.deepEqual(context.fillAlphas, [1, 0.1], 'the background keeps its own alpha');
  assert.deepEqual(
    context.transforms,
    [
      [1, 0, 0, 1, 0, 0],
      [1, 0, 0, 1, 0, 0],
      [3, 0, 0, 3, 0, 0],
      [1, 0, 0, 1, 0, 0],
    ],
    'every layer starts from the page transform and the stack ends clean',
  );
  assert.equal(context.globalAlpha, 1, 'alpha is reset');
  assert.equal(context.globalCompositeOperation, 'source-over', 'compositing is reset');
  assert.equal(context.imageSmoothingEnabled, false, 'smoothing stays off');
});

/* ---------------------------------------------------------------- DPR cap */

await check('DPR is capped at 2 unless the page asks for more', () => {
  const capped = createPage({
    canvas: makeCanvas(),
    window: makeWindow({ width: 640, height: 480, dpr: 3 }),
    document: makeDocument(),
  });
  assert.equal(capped.dpr, 2, 'a 3x screen renders at 2x');
  assert.equal(capped.canvas.width, 1280);

  const uncapped = createPage({
    canvas: makeCanvas(),
    window: makeWindow({ width: 640, height: 480, dpr: 3 }),
    document: makeDocument(),
    maxDpr: 3,
  });
  assert.equal(uncapped.dpr, 3, 'an explicit cap wins');
  assert.equal(uncapped.canvas.width, 1920);

  assert.throws(
    () =>
      createPage({
        canvas: makeCanvas(),
        window: makeWindow(),
        document: makeDocument(),
        maxDpr: 0,
      }),
    RangeError,
  );
});

/* ------------------------------------------------------------ frame budget */

await check('the loop warns when a paint passes the frame budget', () => {
  let time = 0;
  /** @type {string[]} */
  const warnings = [];
  const window = makeWindow({ width: 320, height: 240 });
  window.visualViewport = null;

  const system = createDisplaySystem({
    canvas: makeCanvas(),
    window,
    document: makeDocument(),
    atlas: ATLAS,
    now: () => time,
    stack: { 3: displayMode.text },
    frameBudget: 16,
    warn: (message) => warnings.push(message),
  });

  // Charge the next paint a chosen number of milliseconds, so the budget can be
  // crossed on demand without an actual slow draw.
  let slow = 0;
  const original = system.manager.render.bind(system.manager);
  system.manager.render = (ctx, page) => {
    time += slow;
    original(ctx, page);
  };

  system.render();
  assert.equal(system.lastFrameMs, 0);
  assert.equal(system.overBudgetFrames, 0);
  assert.equal(warnings.length, 0, 'a fast paint says nothing');

  slow = 21;
  system.render();
  assert.equal(system.lastFrameMs, 21);
  assert.equal(system.overBudgetFrames, 1);
  const [slowWarning] = warnings;
  assert.ok(slowWarning, 'the slow paint warns');
  assert.match(slowWarning, /frame took 21\.0 ms, budget is 16 ms/);
  assert.equal(system.frameBudget, 16);

  slow = 25;
  system.render();
  assert.equal(system.overBudgetFrames, 2, 'every slow paint is counted');
  assert.equal(warnings.length, 1, 'but warnings are throttled to one a second');

  time += 1000;
  system.render();
  assert.equal(warnings.length, 2, 'and resume once a second has passed');
});

/* ----------------------------------------------------------------- report */

const failed = results.filter((result) => result.status === 'fail');

console.log('\ncompositing paces');
for (const result of results) {
  const label = result.status === 'ok' ? 'ok  ' : 'FAIL';
  console.log(`  ${label} compositing / ${result.name}`);
  if (result.error) {
    console.log(`       ${result.error.message.split('\n').join('\n       ')}`);
  }
}

console.log(`\n${results.length - failed.length} compositing checks passed, ${failed.length} failed`);

if (failed.length > 0) process.exitCode = 1;
