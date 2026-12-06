/**
 * The page: the whole viewport is the display surface.
 *
 * The canvas backing store follows the viewport size, the device pixel ratio
 * and browser zoom. Sizes are in CSS pixels; `canvas.width`/`height` are the
 * device-pixel backing store. Nothing here draws — it only measures, resizes
 * and announces changes.
 */

/**
 * Default cap on the device pixel ratio, to keep fill rate sane on dense screens
 * (a 3x backing store costs 2.25x the pixels of 2x for no visible gain).
 */
const MAX_DPR = 2;

/** Make the canvas cover the page, and the page hold nothing else. */
export function mountCanvas(canvas, doc) {
  const { style } = canvas;
  style.position = 'fixed';
  style.top = '0';
  style.left = '0';
  style.width = '100%';
  style.height = '100%';
  style.display = 'block';
  style.imageRendering = 'pixelated';
  style.touchAction = 'none';
  style.background = '#000000';

  if (doc && doc.body && doc.body.style) {
    doc.body.style.margin = '0';
    doc.body.style.overflow = 'hidden';
    doc.body.style.background = '#000000';
  }
  if (doc && doc.documentElement && doc.documentElement.style) {
    doc.documentElement.style.height = '100%';
  }

  return canvas;
}

export function createPage({
  canvas,
  window: win = globalThis.window,
  document: doc = globalThis.document,
  maxDpr = MAX_DPR,
} = {}) {
  if (!canvas) throw new Error('createPage needs a canvas');
  if (!win) throw new Error('createPage needs a window');
  if (typeof maxDpr !== 'number' || !Number.isFinite(maxDpr) || maxDpr < 1) {
    throw new RangeError(`maxDpr must be a number of at least 1, got ${String(maxDpr)}`);
  }

  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('canvas 2D context is unavailable');

  mountCanvas(canvas, doc);
  context.imageSmoothingEnabled = false;

  const listeners = new Set();
  const invalidations = new Set();

  const page = {
    width: 0,
    height: 0,
    dpr: 1,
    canvas,
    context,
    pending: true,
    poll,
    onResize(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /**
     * Called whenever the page might have changed size, including a canvas
     * resize seen by the ResizeObserver. The display system uses it to wake a
     * sleeping render loop.
     */
    onInvalidate(listener) {
      invalidations.add(listener);
      return () => invalidations.delete(listener);
    },
    dispose,
  };

  /**
   * A viewport dimension in whole CSS pixels. Zero is a real size — a hidden
   * tab or a minimised window reports 0 — and the display system skips the
   * paint for it instead of pretending the page is 1x1.
   */
  function dimension(value) {
    const size = Number(value);
    if (!Number.isFinite(size) || size <= 0) return 0;
    return Math.round(size);
  }

  function measure() {
    const viewport = win.visualViewport;
    const width = dimension(viewport ? viewport.width : win.innerWidth);
    const height = dimension(viewport ? viewport.height : win.innerHeight);
    const raw = Number.isFinite(win.devicePixelRatio) ? win.devicePixelRatio : 1;
    const dpr = Math.min(maxDpr, Math.max(1, Math.round(raw * 100) / 100));
    return { width, height, dpr };
  }

  /** Compare against the last size; resize and notify if it changed. */
  function poll() {
    const next = measure();
    page.pending = false;

    if (next.width === page.width && next.height === page.height && next.dpr === page.dpr) {
      return false;
    }

    page.width = next.width;
    page.height = next.height;
    page.dpr = next.dpr;

    canvas.width = Math.round(next.width * next.dpr);
    canvas.height = Math.round(next.height * next.dpr);
    // Resizing the backing store resets the context state.
    context.imageSmoothingEnabled = false;

    for (const listener of listeners) listener(page);
    return true;
  }

  function invalidate() {
    page.pending = true;
    for (const listener of invalidations) listener(page);
  }

  const viewport = win.visualViewport;
  win.addEventListener?.('resize', invalidate);
  win.addEventListener?.('orientationchange', invalidate);
  viewport?.addEventListener?.('resize', invalidate);
  viewport?.addEventListener?.('scroll', invalidate);

  let observer = null;
  if (typeof ResizeObserver === 'function') {
    observer = new ResizeObserver(invalidate);
    observer.observe(canvas);
  }

  function dispose() {
    win.removeEventListener?.('resize', invalidate);
    win.removeEventListener?.('orientationchange', invalidate);
    viewport?.removeEventListener?.('resize', invalidate);
    viewport?.removeEventListener?.('scroll', invalidate);
    observer?.disconnect();
    listeners.clear();
    invalidations.clear();
  }

  poll();
  return page;
}
