/**
 * The page: the whole viewport is the display surface.
 *
 * The canvas backing store follows the viewport size, the device pixel ratio
 * and browser zoom. Sizes are in CSS pixels; `canvas.width`/`height` are the
 * device-pixel backing store. Nothing here draws — it only measures, resizes
 * and announces changes.
 */

/**
 * The measured page: the size and ratio every display lays itself out against.
 *
 * Sizes are whole CSS pixels. `dpr` is the device pixel ratio the backing store
 * uses, already capped. A width or height of 0 is a real size — a hidden tab or
 * a minimised window — and the display system skips the paint for it.
 *
 * @typedef {object} Page
 * @property {number} width viewport width in CSS pixels
 * @property {number} height viewport height in CSS pixels
 * @property {number} dpr device pixel ratio, from 1 to the cap
 * @property {HTMLCanvasElement} canvas the canvas the displays draw into
 * @property {CanvasRenderingContext2D} context its 2D context, smoothing off
 * @property {boolean} pending true while a resize may be waiting for a poll
 * @property {() => boolean} poll re-measure now; true when the size changed
 * @property {(listener: (page: Page) => void) => () => void} onResize listen for size changes; returns an unsubscribe
 * @property {(listener: (page: Page) => void) => () => void} onInvalidate listen for "might have resized"; returns an unsubscribe
 * @property {() => void} dispose remove every listener and observer
 */

/**
 * Default cap on the device pixel ratio, to keep fill rate sane on dense screens
 * (a 3x backing store costs 2.25x the pixels of 2x for no visible gain).
 *
 * @type {number}
 */
const MAX_DPR = 2;

/**
 * The part of the page a layer needs: its CSS size and pixel ratio. Layers
 * that only size themselves, or position what they draw, take this instead of a
 * whole `Page`, so a bare `{ width, height, dpr }` is enough.
 *
 * @typedef {object} PageLike
 * @property {number} width - viewport width in CSS pixels
 * @property {number} height - viewport height in CSS pixels
 * @property {number} dpr - device pixel ratio the canvas is scaled by
 */

/**
 * Make the canvas cover the page, and the page hold nothing else: no margin, no
 * scrollbars, no browser background showing through.
 *
 * @param {HTMLCanvasElement} canvas the display canvas
 * @param {Document | null | undefined} doc the document to style, if there is one
 * @returns {HTMLCanvasElement} the same canvas
 */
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

/**
 * Measure the page, keep the canvas backing store in step with it, and announce
 * every change. Nothing is drawn here.
 *
 * `win` and `doc` are injectable so the pacing checks can run a fake viewport: a
 * stub only needs `innerWidth`, `innerHeight`, `devicePixelRatio`,
 * `visualViewport` and `addEventListener`/`removeEventListener`.
 *
 * @param {object} [options]
 * @param {HTMLCanvasElement} [options.canvas] the canvas to size and watch
 * @param {Window} [options.window=globalThis.window] the window to measure
 * @param {Document} [options.document=globalThis.document] the document to style
 * @param {number} [options.maxDpr=2] the highest device pixel ratio to honour
 * @returns {Page} the live page, already measured once
 * @throws {Error} when the canvas, its 2D context or the window is missing
 * @throws {RangeError} when `maxDpr` is not a number of at least 1
 */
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

  // The aliases carry the guards above into the closures that resize and draw.
  /** @type {HTMLCanvasElement} */
  const element = canvas;
  /** @type {CanvasRenderingContext2D} */
  const ctx = context;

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
    /** @type {boolean} true until the first poll has measured the page */
    pending: true,
    poll,
    /**
     * Listen for a committed size change, after the backing store is resized.
     *
     * @param {(page: Page) => void} listener called with the new page
     * @returns {() => void} removes the listener again
     */
    onResize(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /**
     * Called whenever the page might have changed size, including a canvas
     * resize seen by the ResizeObserver. The display system uses it to wake a
     * sleeping render loop.
     *
     * @param {(page: Page) => void} listener called when the page might have changed
     * @returns {() => void} removes the listener again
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
   *
   * @param {unknown} value a raw measurement from the window
   * @returns {number} a whole, non-negative number of pixels
   */
  function dimension(value) {
    const size = Number(value);
    if (!Number.isFinite(size) || size <= 0) return 0;
    return Math.round(size);
  }

  /**
   * Read the viewport and the device pixel ratio right now.
   *
   * @returns {{ width: number, height: number, dpr: number }} the current size
   */
  function measure() {
    const viewport = win.visualViewport;
    const width = dimension(viewport ? viewport.width : win.innerWidth);
    const height = dimension(viewport ? viewport.height : win.innerHeight);
    const raw = Number.isFinite(win.devicePixelRatio) ? win.devicePixelRatio : 1;
    const dpr = Math.min(maxDpr, Math.max(1, Math.round(raw * 100) / 100));
    return { width, height, dpr };
  }

  /**
   * Compare against the last size; resize and notify if it changed.
   *
   * @returns {boolean} true when the page changed size or ratio
   */
  function poll() {
    const next = measure();
    page.pending = false;

    if (next.width === page.width && next.height === page.height && next.dpr === page.dpr) {
      return false;
    }

    page.width = next.width;
    page.height = next.height;
    page.dpr = next.dpr;

    element.width = Math.round(next.width * next.dpr);
    element.height = Math.round(next.height * next.dpr);
    // Resizing the backing store resets the context state.
    ctx.imageSmoothingEnabled = false;

    for (const listener of listeners) listener(page);
    return true;
  }

  /**
   * The page might have changed: mark a poll pending and wake anything that is
   * asleep on the page's invalidation listeners.
   */
  function invalidate() {
    page.pending = true;
    for (const listener of invalidations) listener(page);
  }

  const viewport = win.visualViewport;
  win.addEventListener?.('resize', invalidate);
  win.addEventListener?.('orientationchange', invalidate);
  viewport?.addEventListener?.('resize', invalidate);
  viewport?.addEventListener?.('scroll', invalidate);

  /** @type {ResizeObserver | null} */
  let observer = null;
  if (typeof ResizeObserver === 'function') {
    observer = new ResizeObserver(invalidate);
    observer.observe(canvas);
  }

  /**
   * Stop watching the window, the viewport and the canvas, and forget every
   * listener. The page object stays valid but never updates again.
   */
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
