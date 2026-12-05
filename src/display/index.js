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
import { SolidColorDisplay } from './solid-color.js';

export { color, equals, isColor, lerp, rgb, rgba, toCss, withAlpha } from './color.js';
export { Display, displayMode, displayModeName, isDisplayMode } from './display.js';
export { DisplayManager } from './manager.js';
export { createPage, mountCanvas } from './page.js';
export { SolidColorDisplay } from './solid-color.js';

/** Interim default: only the background layer is lit until more types exist. */
export const DEFAULT_STACK = Object.freeze({ 7: displayMode.solidColor });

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
  stack = DEFAULT_STACK,
} = {}) {
  if (!win) throw new Error('createDisplaySystem needs a window');

  const target = canvas ?? getOrCreateCanvas(doc);
  const page = createPage({ canvas: target, window: win, document: doc });

  const manager = new DisplayManager();
  manager.registerType(displayMode.solidColor, (options) => new SolidColorDisplay(options));
  manager.reset(stack);
  manager.layout(page);

  page.onResize(() => manager.layout(page));

  const requestFrame =
    win.requestAnimationFrame?.bind(win) ?? ((callback) => setTimeout(callback, 16));
  const cancelFrame = win.cancelAnimationFrame?.bind(win) ?? clearTimeout;

  let handle = null;
  let running = false;

  function render() {
    const ctx = page.context;
    const { width, height, dpr } = page;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, width, height);
    manager.render(ctx, page);
    manager.clearDirty();
  }

  function step() {
    if (!running) return;
    page.poll();
    if (manager.dirty) render();
    handle = requestFrame(step);
  }

  function start() {
    if (running) return;
    running = true;
    page.poll();
    if (manager.dirty) render();
    handle = requestFrame(step);
  }

  function stop() {
    running = false;
    if (handle !== null) cancelFrame(handle);
    handle = null;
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
    get running() {
      return running;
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

