/**
 * The display base class and the mode constants.
 *
 * Every layer holds exactly one display object. Changing `.mode` does not
 * mutate the object: it asks the manager for a display of the new type and
 * swaps it into the slot, detaching the object you were holding.
 */

export const displayMode = Object.freeze({
  off: 0,
  solidColor: 1,
  text: 2,
  pixel: 3,
  tile: 4,
  sprite: 5,
});

const MODES = new Set(Object.values(displayMode));

export function isDisplayMode(value) {
  return MODES.has(value);
}

export function displayModeName(mode) {
  return Object.keys(displayMode).find((name) => displayMode[name] === mode) ?? `mode ${mode}`;
}

export class Display {
  static mode = displayMode.off;

  constructor({ manager = null, index = -1 } = {}) {
    this._manager = manager;
    this._index = index;
    this._alpha = 1;
    this._dirty = true;
  }

  get mode() {
    return this.constructor.mode ?? displayMode.off;
  }

  set mode(value) {
    this.requireAttached('change mode');
    this._manager.setMode(this._index, value);
  }

  get index() {
    return this._index;
  }

  get attached() {
    return this._index >= 0 && this._manager !== null;
  }

  get dirty() {
    return this._dirty;
  }

  /**
   * How opaque this whole layer is when composited, from 0 (invisible) to 1
   * (fully opaque). It scales everything the layer draws without touching the
   * layer's contents, so a fade or a dimmed modal is one assignment.
   */
  get alpha() {
    return this._alpha;
  }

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

  install(index) {
    if (!this._manager) {
      throw new Error('cannot install a display that was not created by a display manager');
    }
    this._manager.install(index, this);
  }

  /** Called once per size change, before the next render. */
  layout(_page) {}

  /**
   * Called once per frame while the display is installed. Advance any internal
   * animation here and mark the layer dirty only when what it draws changes.
   * Returns true when it did change.
   */
  tick(_page) {
    return false;
  }

  /** Draw into `ctx`, whose transform is already scaled to CSS pixels. */
  render(_ctx, _page) {}

  markDirty() {
    this._dirty = true;
    this._manager?._noteDirty?.();
  }

  /** True while the display animates on its own (a blinking cursor, say). */
  wantsFrame() {
    return false;
  }

  /**
   * Milliseconds until this display next changes on its own, or Infinity when
   * it has no pending animation. The loop uses it to sleep between changes.
   */
  nextWakeDelay() {
    return Infinity;
  }

  clearDirty() {
    this._dirty = false;
  }

  requireAttached(action) {
    if (!this.attached) {
      throw new Error(`cannot ${action} on a display that is not installed`);
    }
  }

  _attach(manager, index) {
    this._manager = manager;
    this._index = index;
    this.markDirty();
  }

  _detach() {
    this._index = -1;
    this.markDirty();
  }
}
