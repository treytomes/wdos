/**
 * The shared fixtures behind the headless paces.
 *
 * The recording stubs every check draws into, the typed accessors that read a
 * manager slot back as the layer class the check installed, the harness that
 * records each check instead of throwing on the first failure, and the report
 * both check modules end with. `tools/paces.mjs` covers the layer types and
 * the loop; `tools/paces-layers.mjs` covers the pixel, sprite and tile layers.
 */

import { beginCheck } from './paces-control.mjs';

import {
  displayMode,
  DisplayManager,
  PixelDisplay,
  SolidColorDisplay,
  SpriteDisplay,
  TextDisplay,
  TileDisplay,
} from '../src/display/index.js';

/**
 * The render target the display system draws into, as these checks see it:
 * every call is recorded instead of rasterised, so a check can assert what was
 * drawn where. `calls` keeps the order, so a transform sequence can be checked
 * as a sequence.
 *
 * @typedef {object} StubContext
 * @property {string} fillStyle the color of the most recent fill
 * @property {boolean} imageSmoothingEnabled the smoothing flag as last set
 * @property {string} globalCompositeOperation the composite mode as last set
 * @property {Array<[string, number, number, number, number]>} fills one entry per fillRect
 * @property {Array<[unknown, ...number[]]>} draws the arguments of each drawImage, image first
 * @property {Array<number[]>} transforms the arguments of each setTransform
 * @property {Array<[ImageData, number, number]>} puts `[image, x, y]` per putImageData
 * @property {Array<unknown[]>} calls `[name, ...args]` for save, restore, translate, rotate, scale and drawImage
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
 * @property {StubWindow & Window} win the window the page measures and listens to
 * @property {() => number} now the current simulated time in milliseconds
 * @property {() => number} pendingFrames animation frames queued but not run
 * @property {() => number} pendingTimers timers queued but not run
 * @property {() => number} nextTimerDelay milliseconds until the earliest timer, or Infinity
 * @property {() => boolean} runFrame runs the oldest queued frame and advances 16 ms
 * @property {(ms: number) => void} advance moves the clock and fires the timers that came due
 * @property {(type: string) => void} fire delivers a window event to the page's listeners
 */

/**
 * Stands in for the decoded atlas: the metrics a text layer reads, plus the
 * fake drawable its glyph draws are checked against.
 */
export const ATLAS = /** @type {StubAtlas & import('../src/display/text.js').GlyphAtlas & import('../src/display/font-atlas.js').FontAtlas} */ ({
  image: { kind: 'atlas-image' },
  cellWidth: 8,
  cellHeight: 12,
  columns: 16,
  rows: 16,
  width: 128,
  height: 192,
});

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
export function group(name) {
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
export async function check(name, fn) {
  const finish = beginCheck(`${groupName} / ${name}`);
  if (finish === null) return;
  try {
    await fn();
    results.push({ group: groupName, name, status: 'ok' });
  } catch (error) {
    results.push({
      group: groupName,
      name,
      status: 'fail',
      error: error instanceof Error ? error : new Error(String(error)),
    });
  } finally {
    finish();
  }
}

/**
 * A handle a filesystem answered at once. Every tree a pace builds is a tree in
 * memory, so a promise from one would be a fail, not a slow answer.
 *
 * @param {number | Promise<number>} handle what `Vfs#open` answered
 * @returns {number} the handle, for a call that needs a number
 * @throws {TypeError} when the provider answered later than a check allows
 */
export function handleOf(handle) {
  return answered(handle);
}

/**
 * A number a filesystem answered at once: a count, an offset, a status. The
 * async mounts answer a promise, which a check that means to stay synchronous
 * cannot wait for.
 *
 * @param {number | Promise<number>} answer what a call answered
 * @returns {number} the answer
 * @throws {TypeError} when the provider answered later than a check allows
 */
export function answered(answer) {
  if (typeof answer !== 'number') throw new TypeError('this filesystem answers at once');
  return answer;
}

/**
 * Record a check this headless run cannot perform, with the reason and what
 * performs it instead.
 *
 * @param {string} name the check's name in the report
 * @param {string} reason why it was skipped and where it does run
 */
export function skip(name, reason) {
  const finish = beginCheck(`${groupName} / ${name}`);
  if (finish === null) return;
  results.push({ group: groupName, name, status: 'skip', reason });
  finish();
}

/* ------------------------------------------------------------------ stubs */

/**
 * Stands in for a 2D context: records fills, draws, transforms and uploads so a
 * check can assert what a layer painted, without a canvas.
 *
 * @returns {StubContext & CanvasRenderingContext2D} a context-shaped recorder
 */
export function makeContext() {
  const context = {
    fillStyle: '',
    imageSmoothingEnabled: true,
    globalCompositeOperation: 'source-over',
    /** @type {Array<[string, ...number[]]>} */
    fills: [],
    /** @type {unknown[][]} */
    draws: [],
    /** @type {number[][]} */
    transforms: [],
    /** @type {unknown[][]} */
    puts: [],
    /** @type {unknown[][]} */
    calls: [],
    /** @param {...number} args - the six transform values */
    setTransform(...args) {
      context.transforms.push(args);
    },
    save() {
      context.calls.push(['save']);
    },
    restore() {
      context.calls.push(['restore']);
    },
    /** @param {...number} args - dx, dy */
    translate(...args) {
      context.calls.push(['translate', ...args]);
    },
    /** @param {...number} args - the angle in radians */
    rotate(...args) {
      context.calls.push(['rotate', ...args]);
    },
    /** @param {...number} args - sx, sy */
    scale(...args) {
      context.calls.push(['scale', ...args]);
    },
    /** @param {...number} args - x, y, width, height */
    fillRect(...args) {
      context.fills.push([context.fillStyle, ...args]);
    },
    /** @param {...unknown} args - every drawImage overload's arguments */
    drawImage(...args) {
      context.draws.push(args);
      context.calls.push(['drawImage']);
    },
    /**
     * ImageData's two constructors: a blank size, or a copy of some pixels.
     * Node has no ImageData, so the object is shaped like one and cast.
     *
     * @param {number | ImageData} first - width, or the pixels to copy
     * @param {number} [second] - height, when `first` is a width
     */
    createImageData(first, second) {
      const source = typeof first === 'number' ? { width: first, height: second ?? 1 } : first;
      return /** @type {ImageData} */ (
        /** @type {unknown} */ ({
          width: source.width,
          height: source.height,
          data: new Uint8ClampedArray(source.width * source.height * 4),
        })
      );
    },
    /**
     * @param {ImageData} image - the pixels to place
     * @param {number} x - left, in device pixels
     * @param {number} y - top, in device pixels
     */
    putImageData(image, x, y) {
      context.puts.push([image, x, y]);
    },
    /**
     * @param {number} x - left, in device pixels
     * @param {number} y - top, in device pixels
     * @param {number} width - in device pixels
     * @param {number} height - in device pixels
     */
    getImageData(x, y, width, height) {
      return /** @type {ImageData} */ (
        /** @type {unknown} */ ({ width, height, data: new Uint8ClampedArray(width * height * 4) })
      );
    },
  };
  return /** @type {StubContext & CanvasRenderingContext2D} */ (/** @type {unknown} */ (context));
}

/**
 * Stands in for a canvas element: a backing size, a style bag and one of the
 * recording contexts above.
 *
 * @returns {StubCanvas & HTMLCanvasElement} a canvas-shaped fixture
 */
export function makeCanvas() {
  const context = makeContext();
  const canvas = {
    width: 0,
    height: 0,
    style: {},
    context,
    getContext: () => context,
  };
  return /** @type {StubCanvas & HTMLCanvasElement} */ (/** @type {unknown} */ (canvas));
}

/**
 * Stands in for `window`: a viewport the page measures and event methods that
 * do nothing, because the checks call `poll()` themselves.
 *
 * @param {object} [options] the viewport to report
 * @param {number} [options.width=800] `innerWidth`, in CSS pixels
 * @param {number} [options.height=600] `innerHeight`, in CSS pixels
 * @param {number} [options.dpr=1] `devicePixelRatio`
 * @returns {StubWindow & Window} a window-shaped fixture
 */
export function makeWindow({ width = 800, height = 600, dpr = 1 } = {}) {
  const win = {
    innerWidth: width,
    innerHeight: height,
    devicePixelRatio: dpr,
    visualViewport: null,
    addEventListener() {},
    removeEventListener() {},
    /** @param {FrameRequestCallback} callback - the frame callback */
    requestAnimationFrame(callback) {
      return setTimeout(callback, 0);
    },
    /** @param {number} id - the handle to drop */
    cancelAnimationFrame(id) {
      clearTimeout(id);
    },
  };
  return /** @type {StubWindow & Window} */ (/** @type {unknown} */ (win));
}

/**
 * Stands in for `document` when a display mounts its canvas: a body and a root
 * to style, and no elements to find.
 *
 * @returns {StubDocument & Document} a document-shaped fixture
 */
export function makeDocument() {
  const doc = {
    body: { style: {}, appendChild() {} },
    documentElement: { style: {} },
    getElementById: () => null,
    createElement: () => makeCanvas(),
  };
  return /** @type {StubDocument & Document} */ (/** @type {unknown} */ (doc));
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
export function pageOf(width, height, dpr = 1) {
  return { width, height, dpr };
}

/**
 * Stands in for an app's display manager: eight empty layers with every display
 * type registered, so `reset` can build any stack.
 *
 * @param {StubAtlas & import('../src/display/text.js').GlyphAtlas} [atlas] the atlas text layers draw from
 * @returns {import('../src/display/manager.js').DisplayManager} a manager ready for `layout` and `reset`
 */
export function makeManager(atlas = ATLAS) {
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
 * Render a text layer. Its grid is already laid out, so the page it is handed is
 * the one its own cells cover; `render` takes a page for symmetry with the
 * other layers.
 *
 * @param {TextDisplay} display the text layer to draw
 * @param {StubContext & CanvasRenderingContext2D} context the recorder to draw into
 */
export function renderText(display, context) {
  display.render(context, pageOf(display.cols * 8, display.rows * 12));
}

/**
 * The display in a slot, as the class the check put there. The manager hands out
 * the base `Display`, so a slot is read through one of these before calling the
 * layer's own methods.
 *
 * @param {DisplayManager} manager the stack to read
 * @param {number} index the slot
 * @returns {TextDisplay} the text layer in that slot
 */
export function textAt(manager, index) {
  return /** @type {TextDisplay} */ (manager.display(index));
}

/**
 * @param {DisplayManager} manager the stack to read
 * @param {number} index the slot
 * @returns {PixelDisplay} the pixel layer in that slot
 */
export function pixelAt(manager, index) {
  return /** @type {PixelDisplay} */ (manager.display(index));
}

/**
 * @param {DisplayManager} manager the stack to read
 * @param {number} index the slot
 * @returns {SpriteDisplay} the sprite layer in that slot
 */
export function spriteAt(manager, index) {
  return /** @type {SpriteDisplay} */ (manager.display(index));
}

/**
 * @param {DisplayManager} manager the stack to read
 * @param {number} index the slot
 * @returns {TileDisplay} the tile layer in that slot
 */
export function tileAt(manager, index) {
  return /** @type {TileDisplay} */ (manager.display(index));
}

/**
 * The drawImage calls a recording context saw, named by role: which image, from
 * which source rectangle, at which destination.
 *
 * @param {StubContext} context the recorder to read
 * @returns {Array<{image: CanvasImageSource, sx: number, sy: number, dx: number, dy: number}>} one entry per drawImage
 */
export function draws(context) {
  return context.draws.map((args) => {
    const [image, sx, sy, , , dx, dy] = args;
    if (sx === undefined || sy === undefined || dx === undefined || dy === undefined) {
      throw new Error(`drawImage call has too few arguments: ${String(args.length)}`);
    }
    return { image: /** @type {CanvasImageSource} */ (image), sx, sy, dx, dy };
  });
}

/* ---------------------------------------------------------------- report */

/**
 * Print every check the calling module recorded, grouped as it ran, and fail
 * the process when any of them did.
 *
 * @returns {void}
 */
export function report() {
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
}

/**
 * A window stub with a keyboard, so the console's line editor can attach without
 * a browser.
 *
 * @returns {{ window: Window, key: (key: string, options?: Partial<KeyboardEvent>) => KeyboardEvent, release: (key: string, options?: Partial<KeyboardEvent>) => KeyboardEvent, blur: () => void, focus: () => void }} the stub and keyboard
 */
export function makeKeyboard() {
  /** @type {Map<string, Set<(event: KeyboardEvent) => void>>} */
  const listeners = new Map();

  const target = {
    /**
     * @param {string} type the event type
     * @param {(event: KeyboardEvent) => void} listener the handler
     * @returns {void}
     */
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      /** @type {Set<(event: KeyboardEvent) => void>} */ (listeners.get(type)).add(listener);
    },
    /**
     * @param {string} type the event type
     * @param {(event: KeyboardEvent) => void} listener the handler
     * @returns {void}
     */
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
  };

  /** @param {string} type event @param {string} key key @param {Partial<KeyboardEvent>} [options] browser flags @returns {KeyboardEvent} event */
  const send = (type, key, options = {}) => {
    let prevented = options.defaultPrevented ?? false;
    const event = /** @type {KeyboardEvent} */ (/** @type {unknown} */ ({
      key, code: '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false,
      repeat: false, isComposing: false, ...options,
      get defaultPrevented() { return prevented; },
      preventDefault() { prevented = true; },
    }));
    for (const listener of [...(listeners.get(type) ?? [])]) listener(event);
    return event;
  };
  return {
    window: /** @type {Window} */ (/** @type {unknown} */ (target)),
    key: (key, options) => send('keydown', key, options),
    release: (key, options) => send('keyup', key, options),
    blur: () => { send('blur', ''); },
    focus: () => { send('focus', ''); },
  };
}
