/**
 * The eight-slot display manager.
 *
 * Each slot keeps one display per type on hand, so switching `.mode` swaps in
 * an existing object instead of constructing one. Off-screen displays can be
 * adopted with `install()`, and become the slot's on-hand display for that type.
 */

import { Display, displayMode, displayModeName, isDisplayMode } from './display.js';
import { SolidColorDisplay } from './solid-color.js';
import { color as palette, isColor, rgba } from './color.js';

/** How many layers a display stack has: 0 (frontmost) to 7 (backmost). @type {number} */
const LAYER_COUNT = 8;

/**
 * One layer slot: its index, the mode installed there, the display itself, and
 * one display of every type it has built, so a mode switch can swap rather than
 * construct.
 *
 * @typedef {object} Slot
 * @property {number} index the layer number, 0 (frontmost) to 7
 * @property {number} mode the mode currently installed
 * @property {number} generation monotonic attachment revision, including reserved-object reactivation
 * @property {Display} display the display currently installed
 * @property {Map<number, Display>} reserve the display for each mode, built on first use
 */

/**
 * Builds an off-screen display of one type for a manager.
 *
 * @typedef {(options: { manager: DisplayManager, index: number, dataOnly?:boolean }) => Display} DisplayFactory
 */

/** The display stack. See the file header for the model. */
export class DisplayManager {
  /**
   * @param {object} [options]
   * @param {number} [options.layerCount=8] how many layers the stack has
   * @throws {RangeError} when `layerCount` is not a positive integer
   */
  constructor({ layerCount = LAYER_COUNT } = {}) {
    if (!Number.isInteger(layerCount) || layerCount < 1) {
      throw new RangeError(`layerCount must be a positive integer, got ${String(layerCount)}`);
    }

    /** @type {Map<number, DisplayFactory>} mode to the factory that builds it */
    this._types = new Map();
    /** @type {boolean} true while the whole stack needs a redraw */
    this._dirty = true;
    /** @type {import('./toasts.js').ToastDisplay|null} */
    this.toasts = null;
    /** @type {import('./page.js').PageLike | null} the size every display is laid out for */
    this._page = null;
    /** @type {(() => void) | null} the render loop's wake-up, if one is attached */
    this._wake = null;
    /** @type {import('./color.js').Color | null} cached immutable backdrop source */
    this._backdropSource = null;
    this._backdropAlpha = -1;
    this._backdropColor = palette.black;
    /** @type {Slot[]} one entry per layer */
    this._slots = Array.from({ length: layerCount }, (_, index) => {
      const display = new Display({ manager: this, index });
      return {
        index,
        mode: displayMode.off,
        generation: 1,
        display,
        reserve: new Map([[displayMode.off, display]]),
      };
    });
  }

  /** @returns {number} how many layers the stack has */
  get layerCount() {
    return this._slots.length;
  }

  /**
   * True when the manager or any installed layer needs a redraw.
   *
   * @returns {boolean} true when a frame is due
   */
  get dirty() {
    if (this._dirty) return true;
    if(this.toasts?.dirty)return true;
    for (const slot of this._slots) {
      if (slot.mode === displayMode.off) continue;
      if (slot.display.dirty) return true;
    }
    return false;
  }

  /**
   * True while an installed display asks for a frame of its own.
   *
   * @returns {boolean} true when something animates without a change
   */
  get animating() {
    for (const slot of this._slots) {
      if (slot.mode === displayMode.off) continue;
      if (slot.display.wantsFrame()) return true;
    }
    return false;
  }

  /**
   * Register the loop's wake-up callback. It runs whenever a layer or the
   * manager changes, so a sleeping loop resumes on the next change.
   *
   * @param {(() => void) | null} callback the wake-up, or null to forget it
   * @returns {this} the manager, for chaining
   */
  wakeOn(callback) {
    this._wake = typeof callback === 'function' ? callback : null;
    return this;
  }

  /** Wake the render loop, if one is listening. */
  _noteDirty() {
    this._wake?.();
  }

  /**
   * Advance every installed layer's animation state; cheap when idle.
   *
   * @param {import('./page.js').PageLike} page the current page size
   * @returns {boolean} true when any layer's contents changed
   */
  tick(page) {
    let systemChanged=this.toasts?.tick()??false;
    let changed = false;
    for (const slot of this._slots) {
      if (slot.mode === displayMode.off) continue;
      if (slot.display.tick(page)) changed = true;
    }
    if (changed) {
      this._dirty = true;
      this._noteDirty();
    }
    return changed || systemChanged;
  }

  /**
   * Milliseconds until any installed layer changes on its own, 0 when a redraw
   * is already due, or Infinity when the loop can sleep indefinitely.
   *
   * @returns {number} milliseconds until the next change, 0 if one is due now
   */
  nextWakeDelay() {
    if (this._dirty) return 0;
    if(this.toasts?.dirty)return 0;
    let delay = Infinity;
    for (const slot of this._slots) {
      if (slot.mode === displayMode.off) continue;
      if (slot.display.dirty) return 0;
      const next = slot.display.nextWakeDelay();
      if (next < delay) delay = next;
    }
    if(this.toasts) delay=Math.min(delay,this.toasts.nextWakeDelay());
    return delay;
  }

  /**
   * Teach the manager how to build one display type. Every slot then keeps an
   * instance of it on hand for a mode switch.
   *
   * @param {number} mode the mode number the factory serves
   * @param {DisplayFactory} factory builds an off-screen display
   * @returns {this} the manager, for chaining
   * @throws {RangeError} when `mode` is not a positive mode number
   * @throws {TypeError} when `factory` is not a function
   */
  registerType(mode, factory) {
    if (!Number.isInteger(mode) || mode <= displayMode.off) {
      throw new RangeError(`cannot register a display type for mode ${String(mode)}`);
    }
    if (typeof factory !== 'function') {
      throw new TypeError('display type factory must be a function');
    }
    this._types.set(mode, factory);
    return this;
  }

  /**
   * An off-screen display of the given type, owned by this manager.
   *
   * @param {number} mode the type to build
   * @returns {Display} the new display, not installed
   * @throws {RangeError} when the mode is unknown
   * @throws {Error} when no display type is registered for the mode
   */
   create(mode, {dataOnly=false} = {}) {
    if (!isDisplayMode(mode)) throw new RangeError(`unknown display mode: ${String(mode)}`);
    if (mode === displayMode.off) return new Display({ manager: this, index: -1 });

    const factory = this._types.get(mode);
    if (!factory) {
      throw new Error(`no display type registered for ${displayModeName(mode)}`);
    }
    return factory({ manager: this, index: -1, dataOnly });
  }

  /**
   * The display in a slot, whether or not its mode is off.
   *
   * @param {number} [index=0] the slot
   * @returns {Display} that slot's display
   * @throws {RangeError} when the index is not a slot
   */
  display(index = 0) {
    return this._slot(index).display;
  }

  /** @param {number} index slot @returns {number} attachment revision */
  generation(index) { return this._slot(index).generation; }

  /** Effective line/debugger backing, independent of generic graphics handles.
   * @returns {import('./color.js').Color} solid layer 7 over opaque black, or black */
  focusedBackdropColor() {
    const display = this._slots[7]?.display;
    if (!(display instanceof SolidColorDisplay)) return palette.black;
    const source = display.color;
    const alpha = display.alpha;
    if (!isColor(source) || !Number.isFinite(alpha) || alpha < 0 || alpha > 1) throw new Error('invalid backdrop');
    if (source !== this._backdropSource || alpha !== this._backdropAlpha) {
      const scale = source.a / 255 * alpha;
      this._backdropColor = rgba(Math.round(source.r * scale), Math.round(source.g * scale), Math.round(source.b * scale));
      this._backdropSource = source;
      this._backdropAlpha = alpha;
    }
    return this._backdropColor;
  }

  /** Trusted VM cleanup: discard a program slot's reserves, never called for console 3.
   * @param {number} index slot @param {number} [mode=0] default mode */
  resetLayer(index, mode = displayMode.off) {
    const slot = this._slot(index);
    const next = this.create(mode);
    if (this._page) next.layout(this._page);
    for (const display of slot.reserve.values()) display._detach();
    slot.reserve = new Map([[mode, next]]);
    slot.mode = mode;
    slot.display = next;
    slot.generation += 1;
    next._attach(this, index);
    this._dirty = true;
    this._noteDirty();
  }

  /**
   * Switch a slot to a mode, swapping in the display of that type. The display
   * that was there is detached; the new one is laid out for the current page.
   *
   * @param {number} index the slot
   * @param {number} mode the mode to switch to
   * @returns {Display} the display now in the slot
   * @throws {RangeError} when the index or the mode is unknown
   */
  setMode(index, mode) {
    if (!isDisplayMode(mode)) throw new RangeError(`unknown display mode: ${String(mode)}`);
    const slot = this._slot(index);
    if (slot.mode === mode) return slot.display;

    const next = this._reserveFor(slot, mode);
    const previous = slot.display;

    if (this._page) next.layout(this._page);
    slot.mode = mode;
    slot.display = next;
    slot.generation += 1;
    next._attach(this, slot.index);
    if (previous && previous !== next) previous._detach();

    this._dirty = true;
    this._noteDirty();
    return next;
  }

  /**
   * Adopt an off-screen display into a slot, replacing its on-hand display.
   *
   * @param {number} index the slot
   * @param {Display} display the off-screen display to adopt
   * @returns {Display} the same display, now installed
   * @throws {TypeError} when `display` is not a `Display`
   * @throws {Error} when it belongs to another manager or is already installed
   * @throws {RangeError} when the index is not a slot
   */
  install(index, display) {
    if (!(display instanceof Display)) {
      throw new TypeError('install expects a Display');
    }
    if (display._manager !== this) {
      throw new Error('display was not created by this display manager');
    }
    if (display.index >= 0) {
      throw new Error('display is already installed');
    }

    const slot = this._slot(index);
    const { mode } = display;
    const previous = slot.display;

    if (this._page) display.layout(this._page);
    // Layout refusal must not change the old reserve or attachment.
    const displaced=slot.reserve.get(mode);
    slot.reserve.set(mode, display);
    slot.mode = mode;
    slot.display = display;
    slot.generation += 1;
    display._attach(this, index);
    if (previous && previous !== display) previous._detach();
    if(displaced&&displaced!==previous&&displaced!==display)displaced._detach();

    this._dirty = true;
    this._noteDirty();
    return display;
  }

  /**
   * The frontmost display in the given mode, or null.
   *
   * @param {number} mode the mode to look for
   * @returns {Display | null} the first installed display of that mode
   */
  find(mode) {
    for (const slot of this._slots) {
      if (slot.mode === mode) return slot.display;
    }
    return null;
  }

  /** The frontmost text display, or null. @returns {Display | null} */
  get text() {
    return this.find(displayMode.text);
  }

  /** The frontmost pixel display, or null. @returns {Display | null} */
  get gfx() {
    return this.find(displayMode.pixel);
  }

  /**
   * Lay every display this manager owns out for a new page, installed or not,
   * and mark them all dirty. Called once per size change.
   *
   * @param {import('./page.js').PageLike} page the new size
   */
  layout(page) {
    this._page = page;
    this.toasts?.layout(page);
    const seen = new Set();
    for (const slot of this._slots) {
      for (const display of slot.reserve.values()) {
        if (seen.has(display)) continue;
        seen.add(display);
        display.layout(page);
        display.markDirty();
      }
    }
    this._dirty = true;
    this._noteDirty();
  }

  /**
   * Composite every lit layer, layer 7 first and layer 0 last. Every layer is
   * given the page transform, its own global alpha, source-over compositing and
   * smoothing off before it draws, and those are set again for the next layer,
   * so a layer that leaks state cannot affect the one above it. The context is
   * left clean for whatever draws after the stack.
   *
   * @param {CanvasRenderingContext2D} ctx the page context
   * @param {import('./page.js').PageLike} page the size the layers are drawn at
   */
  render(ctx, page) {
    const dpr = page && Number.isFinite(page.dpr) ? page.dpr : 1;
    let drew = false;
    // A line editor or explicit restoring application-screen lease takes
    // presentation ownership. Selected alpha/content are untouched; ordinary
    // raw/program execution still draws normally without that explicit lease.
    const console = /** @type {import('./text.js').TextDisplay | undefined} */ (this._slots[3]?.display);
    const readingLine = console?.consoleInput?.line !== null && console?.consoleInput?.line !== undefined;
    const consolePresentation = readingLine || console?.consoleScreenActive === true;
    if (consolePresentation) {
      // A standalone manager render must not expose the previous program frame
      // through transparent cells or a translucent managed backdrop.
      if (typeof ctx.setTransform === 'function') ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, page.width, page.height);
      drew = true;
    }

    for (let index = this._slots.length - 1; index >= 0; index -= 1) {
      const slot = this._slots[index];
      if (!slot || slot.mode === displayMode.off) continue;
      if (consolePresentation && index !== 3 &&
          !(index === 7 && slot.display instanceof SolidColorDisplay)) continue;

      const display = slot.display;
      if (display.alpha <= 0) continue;

      drew = true;
      if (typeof ctx.setTransform === 'function') ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalAlpha = display.alpha;
      ctx.globalCompositeOperation = 'source-over';
      ctx.imageSmoothingEnabled = false;

      display.render(ctx, page);
    }

    if(this.toasts){
      if (typeof ctx.setTransform === 'function') ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';ctx.imageSmoothingEnabled=false;
      this.toasts.render(ctx,page);drew=true;
    }
    if (!drew) return;

    if (typeof ctx.setTransform === 'function') ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.imageSmoothingEnabled = false;
  }

  /** Record that the whole stack has just been drawn. */
  clearDirty() {
    this._dirty = false;
    this.toasts?.clearDirty();
    const seen = new Set();
    for (const slot of this._slots) {
      for (const display of slot.reserve.values()) {
        if (seen.has(display)) continue;
        seen.add(display);
        display.clearDirty();
      }
    }
  }

  /**
   * Restore a stack. The interim default only lights the background layer;
   * the full default lands with the text, sprite and pixel displays.
   *
   * @param {Record<number, number>} [stack] the mode for each slot index
   */
  reset(stack = { 7: displayMode.solidColor }) {
    for (const slot of this._slots) {
      const mode = stack[slot.index] ?? displayMode.off;
      this.setMode(slot.index, mode);
    }
  }

  /**
   * The slot's display of a type, building and keeping one on first use.
   *
   * @param {Slot} slot the slot to look in
   * @param {number} mode the display type wanted
   * @returns {Display} the slot's display of that type
   */
  _reserveFor(slot, mode) {
    const existing = slot.reserve.get(mode);
    if (existing) return existing;
    const factory = this._types.get(mode);
    const created = mode === displayMode.off ? new Display({ manager: this, index: slot.index }) :
      factory ? factory({ manager: this, index: slot.index }) : this.create(mode);
    slot.reserve.set(mode, created);
    return created;
  }

  /**
   * Validate and fetch a slot.
   *
   * @param {number} index the slot number
   * @returns {Slot} the slot
   * @throws {RangeError} when the index is not a slot
   */
  _slot(index) {
    const slot = Number.isInteger(index) ? this._slots[index] : undefined;
    if (!slot) {
      throw new RangeError(
        `display index must be an integer from 0 to ${this._slots.length - 1}, got ${String(index)}`,
      );
    }
    return slot;
  }
}
