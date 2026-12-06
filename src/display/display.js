/**
 * The display base class and the mode constants.
 *
 * Every layer holds exactly one display object. Changing `.mode` does not
 * mutate the object: it asks the manager for a display of the new type and
 * swaps it into the slot, detaching the object you were holding.
 */

/**
 * Display modes, in Mini Micro's numbering: 0 is off and each of the rest is
 * one display type.
 *
 * The keys come from the object itself rather than an index signature, so
 * `displayMode.text` is a `number` and not a `number | undefined`.
 */
export const displayMode = Object.freeze({
  off: 0,
  solidColor: 1,
  text: 2,
  pixel: 3,
  tile: 4,
  sprite: 5,
});

/** Every valid mode number, for a cheap validity test. @type {Set<number>} */
const MODES = new Set(Object.values(displayMode));

/**
 * Whether a value is one of the display mode numbers.
 *
 * @param {unknown} value anything
 * @returns {boolean} true for a known mode
 */
export function isDisplayMode(value) {
  return typeof value === 'number' && MODES.has(value);
}

/**
 * The name of a mode, for messages: `displayMode.text` is `"text"`.
 *
 * @param {number} mode the mode number
 * @returns {string} its name, or `"mode 42"` when it has none
 */
export function displayModeName(mode) {
  return (
    Object.entries(displayMode).find(([, value]) => value === mode)?.[0] ?? `mode ${mode}`
  );
}

/**
 * The base class for whatever a layer draws.
 *
 * A display owns no DOM: it is given the page's canvas context during a render
 * pass. Subclasses fill in `layout()`, `tick()` and `render()`, and set a static
 * `mode` so the manager knows what they serve.
 */
export class Display {
  /** The mode this class serves; subclasses override it. @type {number} */
  static mode = displayMode.off;

  /**
   * @param {object} [options]
   * @param {import('./manager.js').DisplayManager | null} [options.manager=null] the manager that owns the display
   * @param {number} [options.index=-1] the slot it is installed in, or -1 off-screen
   */
  constructor({ manager = null, index = -1 } = {}) {
    /** @type {import('./manager.js').DisplayManager | null} */
    this._manager = manager;
    /** @type {number} the slot index, or -1 while off-screen */
    this._index = index;
    /** @type {number} layer opacity, 0 (invisible) to 1 (opaque) */
    this._alpha = 1;
    /** @type {boolean} true while a redraw is due */
    this._dirty = true;
  }

  /** @returns {number} the mode this display serves */
  get mode() {
    const { mode } = /** @type {typeof Display} */ (this.constructor);
    return mode ?? displayMode.off;
  }

  /**
   * Switch the slot to another mode. The slot then holds a different display
   * object, and this one is detached.
   *
   * @param {number} value the new mode
   * @throws {Error} when the display is not installed
   */
  set mode(value) {
    this.requireAttached('change mode').setMode(this._index, value);
  }

  /** @returns {number} the slot this display is installed in, or -1 */
  get index() {
    return this._index;
  }

  /** Whether the display is installed in a slot. @returns {boolean} */
  get attached() {
    return this._index >= 0 && this._manager !== null;
  }

  /** Whether a redraw of this layer is due. @returns {boolean} */
  get dirty() {
    return this._dirty;
  }

  /**
   * How opaque this whole layer is when composited, from 0 (invisible) to 1
   * (fully opaque). It scales everything the layer draws without touching the
   * layer's contents, so a fade or a dimmed modal is one assignment.
   *
   * @returns {number} the layer's opacity, 0 to 1
   */
  get alpha() {
    return this._alpha;
  }

  /**
   * @param {number} value the new opacity, 0 (invisible) to 1 (opaque)
   * @throws {TypeError} when the value is not a finite number
   * @throws {RangeError} when the value is outside 0–1
   */
  set alpha(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new TypeError(`alpha must be a finite number, got ${String(value)}`);
    }
    if (value < 0 || value > 1) {
      throw new RangeError(`alpha must be between 0 and 1, got ${value}`);
    }
    if (value === this._alpha) return;
    this._alpha = value;
    this.markDirty();
  }

  /**
   * Adopt an off-screen display into a slot. The slot's previous display is
   * detached, and this one becomes the slot's on-hand display for its mode.
   *
   * @param {number} index the slot, 0 (frontmost) to 7
   * @throws {Error} when the display was not created by a display manager
   */
  install(index) {
    if (!this._manager) {
      throw new Error('cannot install a display that was not created by a display manager');
    }
    this._manager.install(index, this);
  }

  /**
   * Called once per size change, before the next render. Subclasses re-lay
   * their storage out here; the base class has nothing to do.
   *
   * @param {import('./page.js').PageLike} _page the new page size
   */
  layout(_page) {}

  /**
   * Called once per frame while the display is installed. Advance any internal
   * animation here and mark the layer dirty only when what it draws changes.
   * Returns true when it did change.
   *
   * @param {import('./page.js').PageLike} _page the current page size
   * @returns {boolean} true when what the layer draws changed
   */
  tick(_page) {
    return false;
  }

  /**
   * Draw into `ctx`, whose transform is already scaled to CSS pixels.
   *
   * @param {CanvasRenderingContext2D} _ctx the page context, ready to draw into CSS pixels
   * @param {import('./page.js').PageLike} _page the current page size
   */
  render(_ctx, _page) {}

  /** Mark this layer for a redraw and wake the render loop. */
  markDirty() {
    this._dirty = true;
    this._manager?._noteDirty?.();
  }

  /**
   * True while the display animates on its own (a blinking cursor, say).
   *
   * @returns {boolean} true when a frame should be scheduled without a change
   */
  wantsFrame() {
    return false;
  }

  /**
   * Milliseconds until this display next changes on its own, or Infinity when
   * it has no pending animation. The loop uses it to sleep between changes.
   *
   * @returns {number} milliseconds until the display changes, or Infinity
   */
  nextWakeDelay() {
    return Infinity;
  }

  /** Record that this layer has just been drawn. */
  clearDirty() {
    this._dirty = false;
  }

  /**
   * Throw unless the display is installed, naming the attempted action.
   *
   * @param {string} action what the caller was trying to do, e.g. "change mode"
   * @returns {import('./manager.js').DisplayManager} the owning manager
   * @throws {Error} when the display is not installed
   */
  requireAttached(action) {
    if (!this._manager || this._index < 0) {
      throw new Error(`cannot ${action} on a display that is not installed`);
    }
    return this._manager;
  }

  /**
   * Point the display at a slot. The manager calls this; treat it as private.
   *
   * @param {import('./manager.js').DisplayManager} manager the owning manager
   * @param {number} index the slot
   */
  _attach(manager, index) {
    this._manager = manager;
    this._index = index;
    this.markDirty();
  }

  /** Leave the slot without removing the display from the manager's reserve. */
  _detach() {
    this._index = -1;
    this.markDirty();
  }
}
