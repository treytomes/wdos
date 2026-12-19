/**
 * The display system: a page-sized canvas, an eight-layer manager and one
 * requestAnimationFrame loop that lays out and composites only when something
 * changed.
 *
 *   const screen = createDisplaySystem();
 *   screen.start();
 *   screen.display(7).color = color.blue;
 */

import { displayMode } from './display.js';
import { DisplayManager } from './manager.js';
import { createPage } from './page.js';
import { PixelDisplay } from './pixel.js';
import { SolidColorDisplay } from './solid-color.js';
import { SpriteDisplay } from './sprite.js';
import { TextDisplay } from './text.js';
import { TileDisplay } from './tile.js';
import { ToastDisplay } from './toasts.js';

export { color, equals, isColor, lerp, rgb, rgba, toCss, withAlpha } from './color.js';
export { Display, displayMode, displayModeName, isDisplayMode } from './display.js';
export { DisplayManager } from './manager.js';
export { createPage, mountCanvas } from './page.js';
export { PixelDisplay } from './pixel.js';
export { SolidColorDisplay } from './solid-color.js';
export { Sprite, SpriteDisplay } from './sprite.js';
export { TextDisplay } from './text.js';
export { TileDisplay } from './tile.js';
export { atlasFromDescriptor, loadFontAtlas } from './font-atlas.js';

/**
 * Interim default stack: text over the background. The sprite, pixel and tile
 * layers are available but not in the stack yet.
 *
 * @type {Readonly<Record<number, number>>}
 */
export const DEFAULT_STACK = Object.freeze({
  3: displayMode.text,
  7: displayMode.solidColor,
});

/**
 * Without a font atlas there is nothing to draw text with, so only the
 * background lights.
 *
 * @type {Readonly<Record<number, number>>}
 */
export const BACKGROUND_ONLY = Object.freeze({ 7: displayMode.solidColor });

/**
 * The running display system: the page, the layer manager and the loop that
 * paints them. `createDisplaySystem()` returns this object.
 *
 * @typedef {object} DisplaySystem
 * @property {import('./page.js').Page} page - the measured viewport
 * @property {import('./manager.js').DisplayManager} manager - the eight layer slots
 * @property {import('./toasts.js').ToastDisplay|null} toasts system-owned notification plane
 * @property {(index?: number) => import('./display.js').Display} display - the display installed in one slot
 * @property {import('./text.js').TextDisplay | null} text - the frontmost text layer
 * @property {import('./pixel.js').PixelDisplay | null} gfx - the frontmost pixel layer
 * @property {boolean} dirty - true while any layer needs a redraw
 * @property {number} lastFrameMs - milliseconds spent in the most recent paint
 * @property {number} overBudgetFrames - paints that have exceeded the frame budget
 * @property {number} frameBudget - the budget in milliseconds
 * @property {boolean} running - true between `start()` and `stop()`
 * @property {boolean} asleep - running, with no frame or timer pending
 * @property {() => import('./page.js').Page} layout - lay every layer out again
 * @property {() => void} render - paint now, if the page has a size
 * @property {() => void} start - start the loop and paint once
 * @property {() => void} stop - stop the loop and cancel anything pending
 * @property {() => void} dispose - stop the loop and release the page listeners
 */

/**
 * The page's `#screen` canvas, created on first use when the page has none.
 *
 * @param {Document | null | undefined} doc - the document to look in and append to
 * @returns {HTMLCanvasElement} the existing or freshly created canvas
 * @throws {Error} when there is no document to create it with
 */
function getOrCreateCanvas(doc) {
  if (!doc) throw new Error('createDisplaySystem needs a document or a canvas');
  const existing = doc.getElementById?.('screen');
  if (existing) return /** @type {HTMLCanvasElement} */ (existing);

  const canvas = doc.createElement('canvas');
  canvas.id = 'screen';
  (doc.body ?? doc.documentElement)?.appendChild(canvas);
  return canvas;
}

/**
 * Build the display system: measure the page, wire the five display types into
 * the manager and restore a stack. Nothing is painted until `start()` runs.
 *
 * Everything here is injectable so the pacing scripts can run it without a
 * browser: the window, the document, the canvas, the clock and the frame
 * budget all default to the real ones.
 *
 * @param {object} [options] - host overrides, mainly for tests
 * @param {HTMLCanvasElement} [options.canvas] - the canvas to draw on; a
 *   `#screen` canvas in the document is created when this is omitted
 * @param {Window} [options.window=globalThis.window] - window for sizes, frames and timers
 * @param {Document} [options.document=globalThis.document] - document used to find or create the canvas
 * @param {Record<number, number>} [options.stack] - layer index to display mode; defaults to `DEFAULT_STACK` with an atlas and `BACKGROUND_ONLY` without one
 * @param {import('./font-atlas.js').FontAtlas | null} [options.atlas=null] - the glyph atlas the text layer renders from
 * @param {(width: number, height: number) => (HTMLCanvasElement | OffscreenCanvas | null)} [options.createCanvas] - canvas factory for `ImageData` sources
 * @param {() => number} [options.now] - clock in milliseconds, `performance.now` by default
 * @param {number} [options.maxDpr] - cap on the device pixel ratio passed to the page
 * @param {number} [options.insetBottom=0] - CSS pixels of page chrome along the
 *   bottom, such as the toolbar, that the display leaves clear
 * @param {number} [options.frameBudget=16] - milliseconds a paint may take before it is counted and warned about
 * @param {(message: string) => void} [options.warn] - where over-budget warnings go, `console.warn` by default
 * @param {string} [options.toastSource] trusted isolated Lisp service source; requires atlas
 * @returns {DisplaySystem} the running system
 * @throws {Error} when no window is available
 * @throws {RangeError} when `frameBudget` is not a non-negative number
 */
export function createDisplaySystem({
  canvas,
  window: win = globalThis.window,
  document: doc = globalThis.document,
  stack,
  atlas = null,
  createCanvas,
  now,
  maxDpr,
  insetBottom,
  frameBudget = 16,
  warn,
  toastSource,
} = {}) {
  if (!win) throw new Error('createDisplaySystem needs a window');
  if (typeof frameBudget !== 'number' || !Number.isFinite(frameBudget) || frameBudget < 0) {
    throw new RangeError(`frameBudget must be a number of milliseconds, got ${String(frameBudget)}`);
  }

  const clock = typeof now === 'function' ? now : () => globalThis.performance.now();
  const report =
    typeof warn === 'function'
      ? warn
      : (/** @type {string} */ message) => globalThis.console?.warn?.(message);
  const frameStats = { lastFrameMs: 0, overBudgetFrames: 0 };
  let lastOverBudgetWarn = -Infinity;

  const target = canvas ?? getOrCreateCanvas(doc);
  const page = createPage({ canvas: target, window: win, document: doc, maxDpr, insetBottom });

  const manager = new DisplayManager();
  if(toastSource && atlas) manager.toasts=new ToastDisplay({source:toastSource,atlas,now:clock,wake:()=>manager._noteDirty()});
  manager.registerType(displayMode.solidColor, (options) => new SolidColorDisplay(options));
  manager.registerType(
    displayMode.pixel,
    (options) => new PixelDisplay({ ...options, createCanvas }),
  );
  manager.registerType(
    displayMode.sprite,
    (options) => new SpriteDisplay({ ...options, createCanvas }),
  );
  manager.registerType(
    displayMode.text,
    (options) => new TextDisplay({ ...options, atlas, createCanvas, now, window: win }),
  );
  manager.registerType(
    displayMode.tile,
    (options) => new TileDisplay({ ...options, createCanvas }),
  );
  manager.reset(stack ?? (atlas ? DEFAULT_STACK : BACKGROUND_ONLY));
  manager.layout(page);

  page.onResize(() => manager.layout(page));

  const requestFrame =
    win.requestAnimationFrame?.bind(win) ??
    ((/** @type {FrameRequestCallback} */ callback) => setTimeout(callback, 16));
  const startTimer = win.setTimeout?.bind(win) ?? setTimeout;

  /**
   * Release a queued callback through the pair that queued it: the window's own
   * numbers when it has them, the host timer object otherwise.
   *
   * @param {number | ReturnType<typeof setTimeout>} handle the handle to release
   * @returns {void}
   */
  function cancelFrame(handle) {
    if (typeof handle === 'number' && win.cancelAnimationFrame) win.cancelAnimationFrame(handle);
    else clearTimeout(handle);
  }

  /**
   * @param {number | ReturnType<typeof setTimeout>} handle the handle to release
   * @returns {void}
   */
  function stopTimer(handle) {
    if (typeof handle === 'number' && win.clearTimeout) win.clearTimeout(handle);
    else clearTimeout(handle);
  }

  /** @type {ReturnType<typeof requestFrame> | null} */
  let frameHandle = null;
  /** @type {ReturnType<typeof startTimer> | null} */
  let timerHandle = null;
  let running = false;
  let busy = false;

  /** Paint one frame: black the page, then composite every lit layer. */
  function render() {
    const { width, height, dpr } = page;

    if (width === 0 || height === 0) {
      // A zero-sized page (hidden tab, minimised window) has nothing to draw.
      // Clearing the dirty flags lets the loop sleep; the next resize lays
      // every layer out again and marks it dirty.
      manager.clearDirty();
      frameStats.lastFrameMs = 0;
      return;
    }

    const started = clock();
    const ctx = page.context;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, width, height);
    manager.render(ctx, page);
    manager.clearDirty();

    const elapsed = clock() - started;
    frameStats.lastFrameMs = elapsed;
    if (elapsed > frameBudget) {
      frameStats.overBudgetFrames += 1;
      const at = clock();
      // One warning a second is enough to notice a slow frame without flooding.
      if (at - lastOverBudgetWarn >= 1000) {
        lastOverBudgetWarn = at;
        report(`wdos display: frame took ${elapsed.toFixed(1)} ms, budget is ${frameBudget} ms`);
      }
    }
  }

  /** One unit of work: notice size changes, advance animations, draw if due. */
  function draw() {
    busy = true;
    try {
      page.poll();
      manager.tick(page);
      if (manager.dirty) render();
    } finally {
      busy = false;
    }
  }

  /**
   * Decide when to run next, and otherwise sleep. A dirty layer gets the next
   * animation frame; a layer that changes on its own (the blinking cursor) gets
   * a timer for that moment; nothing pending means no pending callbacks at all.
   */
  function schedule() {
    if (!running || busy) return;

    if (manager.dirty) {
      if (timerHandle !== null) {
        stopTimer(timerHandle);
        timerHandle = null;
      }
      if (frameHandle === null) frameHandle = requestFrame(onFrame);
      return;
    }

    if (frameHandle !== null) return;

    const delay = manager.nextWakeDelay();
    if (!Number.isFinite(delay)) return;
    if (timerHandle === null) {
      timerHandle = startTimer(onTimer, Math.max(1, Math.ceil(delay)));
    }
  }

  /** The animation-frame callback: one unit of work, then decide when to run again. */
  function onFrame() {
    frameHandle = null;
    if (!running) return;
    draw();
    schedule();
  }

  /** The timer callback, used when the only work due is an animation flip. */
  function onTimer() {
    timerHandle = null;
    if (!running) return;
    draw();
    schedule();
  }

  manager.wakeOn(schedule);

  // The page owns the resize sources (window, visualViewport and the canvas
  // ResizeObserver); its invalidation is what wakes the loop.
  page.onInvalidate(() => {
    page.poll();
    schedule();
  });

  /** Start the loop, painting once straight away. Calling it twice is harmless. */
  function start() {
    if (running) return;
    running = true;
    draw();
    schedule();
  }

  /** Stop the loop and cancel whatever it had pending. */
  function stop() {
    running = false;
    if (frameHandle !== null) cancelFrame(frameHandle);
    if (timerHandle !== null) stopTimer(timerHandle);
    frameHandle = null;
    timerHandle = null;
  }

  return {
    page,
    manager,
    toasts:manager.toasts,
    /** @param {number} [index=0] - the layer slot, 0 frontmost @returns {import('./display.js').Display} the display in that slot */
    display: (index = 0) => manager.display(index),
    /** @returns {import('./text.js').TextDisplay | null} the frontmost text layer */
    get text() {
      return /** @type {import('./text.js').TextDisplay | null} */ (manager.text);
    },
    /** @returns {import('./pixel.js').PixelDisplay | null} the frontmost pixel layer */
    get gfx() {
      return /** @type {import('./pixel.js').PixelDisplay | null} */ (manager.gfx);
    },
    /** @returns {boolean} true while any layer needs a redraw */
    get dirty() {
      return manager.dirty;
    },
    /**
     * Milliseconds spent in the most recent paint.
     *
     * @returns {number} the last frame's time in milliseconds
     */
    get lastFrameMs() {
      return frameStats.lastFrameMs;
    },
    /**
     * How many paints have exceeded the frame budget since the system started.
     *
     * @returns {number} the count of over-budget frames
     */
    get overBudgetFrames() {
      return frameStats.overBudgetFrames;
    },
    frameBudget,
    /** @returns {boolean} whether the loop is started */
    get running() {
      return running;
    },
    /**
     * True when the loop is started but has nothing scheduled.
     *
     * @returns {boolean} whether the loop is sleeping
     */
    get asleep() {
      return running && frameHandle === null && timerHandle === null;
    },
    /**
     * Lay every registered display out for the current page.
     *
     * @returns {import('./page.js').Page} the page that was laid out
     */
    layout() {
      manager.layout(page);
      return page;
    },
    render,
    start,
    stop,
    /** Stop the loop and release the page's listeners. */
    dispose() {
      stop();
      manager.toasts?.dispose();
      page.dispose();
    },
  };
}
