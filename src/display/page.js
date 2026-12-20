/**
 * The page: the whole viewport is the display surface, less any chrome the page
 * keeps along the bottom, such as its toolbar (`insetBottom`).
 *
 * The canvas backing store follows the viewport size, the device pixel ratio
 * and browser zoom. At VM zoom1 sizes are CSS pixels; magnification divides
 * that viewport into logical pixels for every layer. `canvas.width`/`height` are the
 * device-pixel backing store. Nothing here draws — it only measures, resizes
 * and announces changes.
 */

/**
 * The measured page: the size and ratio every display lays itself out against.
 *
 * Sizes are whole logical pixels, equal to CSS pixels at VM zoom1. `dpr` is the
 * backing ratio: capped device DPR at1x, one at enlarged zoom. A width or height
 * of 0 is a real size — a hidden tab or
 * a minimised window — and the display system skips the paint for it.
 *
 * @typedef {object} Page
 * @property {number} width logical viewport width (CSS width divided by VM zoom)
 * @property {number} height logical viewport height (chrome excluded before dividing)
 * @property {number} dpr device pixel ratio, from 1 to the cap
 * @property {number} zoom integer VM presentation scale1..16; distinct from browser zoom/DPR
 * @property {(zoom:number)=>void} setZoom commit VM zoom and relayout listeners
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
 * The part of the page a layer needs: its logical size and backing ratio. Layers
 * that only size themselves, or position what they draw, take this instead of a
 * whole `Page`, so a bare `{ width, height, dpr }` is enough.
 *
 * @typedef {object} PageLike
 * @property {number} width - logical viewport width, CSS pixels at VM zoom1
 * @property {number} height - logical viewport height, CSS pixels at VM zoom1
 * @property {number} dpr - device pixel ratio the canvas is scaled by
 * @property {number} [zoom] - integer presentation magnification; defaults1
 */

/**
 * Make the canvas cover the page, and the page hold nothing else: no margin, no
 * scrollbars, no browser background showing through. With a bottom inset the
 * canvas stops that many pixels above the viewport's bottom, so the page's own
 * chrome — the toolbar — takes space of its own instead of covering the display.
 *
 * @param {HTMLCanvasElement} canvas the display canvas
 * @param {Document | null | undefined} doc the document to style, if there is one
 * @param {number} [insetBottom=0] CSS pixels kept clear at the bottom
 * @returns {HTMLCanvasElement} the same canvas
 */
export function mountCanvas(canvas, doc, insetBottom = 0) {
  const { style } = canvas;
  style.position = 'fixed';
  style.top = '0';
  style.left = '0';
  style.width = '100%';
  style.height = insetBottom > 0 ? `calc(100% - ${insetBottom}px)` : '100%';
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
 * @param {number} [options.insetBottom=0] CSS pixels of page chrome along the
 *   bottom, such as the toolbar, that the display must leave clear
 * @returns {Page} the live page, already measured once
 * @throws {Error} when the canvas, its 2D context or the window is missing
 * @throws {RangeError} when `maxDpr` is not a number of at least 1
 * @throws {RangeError} when `insetBottom` is not a number of at least 0
 */
export function createPage({
  canvas,
  window: win = globalThis.window,
  document: doc = globalThis.document,
  maxDpr = MAX_DPR,
  insetBottom = 0,
} = {}) {
  if (!canvas) throw new Error('createPage needs a canvas');
  if (!win) throw new Error('createPage needs a window');
  if (typeof maxDpr !== 'number' || !Number.isFinite(maxDpr) || maxDpr < 1) {
    throw new RangeError(`maxDpr must be a number of at least 1, got ${String(maxDpr)}`);
  }
  if (typeof insetBottom !== 'number' || !Number.isFinite(insetBottom) || insetBottom < 0) {
    throw new RangeError(`insetBottom must be a number of at least 0, got ${String(insetBottom)}`);
  }

  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('canvas 2D context is unavailable');

  // The aliases carry the guards above into the closures that resize and draw.
  /** @type {HTMLCanvasElement} */
  const element = canvas;
  /** @type {CanvasRenderingContext2D} */
  const ctx = context;

  mountCanvas(canvas, doc, insetBottom);
  context.imageSmoothingEnabled = false;

  const listeners = new Set();
  const invalidations = new Set();

  const page = {
    width: 0,
    height: 0,
    dpr: 1,
    zoom: 1,
    setZoom,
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
  let committedZoom = 1;

  /** @param {number} zoom integer presentation magnification */
  function setZoom(zoom) {
    if (!Number.isInteger(zoom) || zoom < 1 || zoom > 16) throw new RangeError('VM zoom must be an integer1..16');
    if (zoom === page.zoom) return;
    page.zoom = zoom;
    // Invalidate also wakes a sleeping display loop. Its poll commits the new
    // logical geometry before applications or pointer ingress can observe it.
    invalidate();
    poll();
  }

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
    const width = Math.floor(dimension(viewport ? viewport.width : win.innerWidth) / page.zoom);
    // The chrome along the bottom is not the display's: rows lay out above it.
    const height = Math.floor(Math.max(0, dimension(viewport ? viewport.height : win.innerHeight) - insetBottom) / page.zoom);
    const raw = Number.isFinite(win.devicePixelRatio) ? win.devicePixelRatio : 1;
    // Magnification uses one backing pixel per logical pixel, then nearest-
    // neighbour CSS enlargement; do not spend DPR on smoothing enlarged art.
    const dpr = page.zoom === 1 ? Math.min(maxDpr, Math.max(1, Math.round(raw * 100) / 100)) : 1;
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

    if (next.width === page.width && next.height === page.height && next.dpr === page.dpr && committedZoom === page.zoom) {
      return false;
    }

    page.width = next.width;
    page.height = next.height;
    page.dpr = next.dpr;
    committedZoom = page.zoom;
    // Whole logical pixels enlarge to exact integer CSS blocks. Remainders
    // under one block stay black rather than stretching the last row/column.
    element.style.width = page.zoom === 1 ? '100%' : `${next.width * page.zoom}px`;
    element.style.height = page.zoom === 1 ? (insetBottom > 0 ? `calc(100% - ${insetBottom}px)` : '100%') : `${next.height * page.zoom}px`;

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
