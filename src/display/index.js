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
 */
export const DEFAULT_STACK = Object.freeze({
  3: displayMode.text,
  7: displayMode.solidColor,
});

/** Without a font atlas there is nothing to draw text with, so only the background lights. */
export const BACKGROUND_ONLY = Object.freeze({ 7: displayMode.solidColor });

function getOrCreateCanvas(doc) {
  if (!doc) throw new Error('createDisplaySystem needs a document or a canvas');
  const existing = doc.getElementById?.('screen');
  if (existing) return existing;

  const canvas = doc.createElement('canvas');
  canvas.id = 'screen';
  (doc.body ?? doc.documentElement)?.appendChild(canvas);
  return canvas;
}

export function createDisplaySystem({
  canvas,
  window: win = globalThis.window,
  document: doc = globalThis.document,
  stack,
  atlas = null,
  createCanvas,
  now,
  maxDpr,
  frameBudget = 16,
  warn,
} = {}) {
  if (!win) throw new Error('createDisplaySystem needs a window');
  if (typeof frameBudget !== 'number' || !Number.isFinite(frameBudget) || frameBudget < 0) {
    throw new RangeError(`frameBudget must be a number of milliseconds, got ${String(frameBudget)}`);
  }

  const clock = typeof now === 'function' ? now : () => globalThis.performance.now();
  const report =
    typeof warn === 'function' ? warn : (message) => globalThis.console?.warn?.(message);
  const frameStats = { lastFrameMs: 0, overBudgetFrames: 0 };
  let lastOverBudgetWarn = -Infinity;

  const target = canvas ?? getOrCreateCanvas(doc);
  const page = createPage({ canvas: target, window: win, document: doc, maxDpr });

  const manager = new DisplayManager();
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
    win.requestAnimationFrame?.bind(win) ?? ((callback) => setTimeout(callback, 16));
  const cancelFrame = win.cancelAnimationFrame?.bind(win) ?? clearTimeout;
  const startTimer = win.setTimeout?.bind(win) ?? setTimeout;
  const stopTimer = win.clearTimeout?.bind(win) ?? clearTimeout;

  let frameHandle = null;
  let timerHandle = null;
  let running = false;
  let busy = false;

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

  function onFrame() {
    frameHandle = null;
    if (!running) return;
    draw();
    schedule();
  }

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

  function start() {
    if (running) return;
    running = true;
    draw();
    schedule();
  }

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
    display: (index = 0) => manager.display(index),
    get text() {
      return manager.text;
    },
    get gfx() {
      return manager.gfx;
    },
    get dirty() {
      return manager.dirty;
    },
    /** Milliseconds spent in the most recent paint. */
    get lastFrameMs() {
      return frameStats.lastFrameMs;
    },
    /** How many paints have exceeded the frame budget since the system started. */
    get overBudgetFrames() {
      return frameStats.overBudgetFrames;
    },
    frameBudget,
    get running() {
      return running;
    },
    /** True when the loop is started but has nothing scheduled. */
    get asleep() {
      return running && frameHandle === null && timerHandle === null;
    },
    layout() {
      manager.layout(page);
      return page;
    },
    render,
    start,
    stop,
    dispose() {
      stop();
      page.dispose();
    },
  };
}
