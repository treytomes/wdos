/**
 * The eight-slot display manager.
 *
 * Each slot keeps one display per type on hand, so switching `.mode` swaps in
 * an existing object instead of constructing one. Off-screen displays can be
 * adopted with `install()`, and become the slot's on-hand display for that type.
 */

import { Display, displayMode, displayModeName, isDisplayMode } from './display.js';

const LAYER_COUNT = 8;

export class DisplayManager {
  constructor({ layerCount = LAYER_COUNT } = {}) {
    if (!Number.isInteger(layerCount) || layerCount < 1) {
      throw new RangeError(`layerCount must be a positive integer, got ${String(layerCount)}`);
    }

    this._types = new Map();
    this._dirty = true;
    this._page = null;
    this._wake = null;
    this._slots = Array.from({ length: layerCount }, (_, index) => {
      const display = new Display({ manager: this, index });
      return {
        index,
        mode: displayMode.off,
        display,
        reserve: new Map([[displayMode.off, display]]),
      };
    });
  }

  get layerCount() {
    return this._slots.length;
  }

  /** True when the manager or any installed layer needs a redraw. */
  get dirty() {
    if (this._dirty) return true;
    for (const slot of this._slots) {
      if (slot.mode === displayMode.off) continue;
      if (slot.display.dirty) return true;
    }
    return false;
  }

  /** True while an installed display asks for a frame of its own. */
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
   */
  wakeOn(callback) {
    this._wake = typeof callback === 'function' ? callback : null;
    return this;
  }

  _noteDirty() {
    this._wake?.();
  }

  /** Advance every installed layer's animation state; cheap when idle. */
  tick(page) {
    let changed = false;
    for (const slot of this._slots) {
      if (slot.mode === displayMode.off) continue;
      if (slot.display.tick(page)) changed = true;
    }
    if (changed) {
      this._dirty = true;
      this._noteDirty();
    }
    return changed;
  }

  /**
   * Milliseconds until any installed layer changes on its own, 0 when a redraw
   * is already due, or Infinity when the loop can sleep indefinitely.
   */
  nextWakeDelay() {
    if (this._dirty) return 0;
    let delay = Infinity;
    for (const slot of this._slots) {
      if (slot.mode === displayMode.off) continue;
      if (slot.display.dirty) return 0;
      const next = slot.display.nextWakeDelay();
      if (next < delay) delay = next;
    }
    return delay;
  }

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

  /** An off-screen display of the given type, owned by this manager. */
  create(mode) {
    if (!isDisplayMode(mode)) throw new RangeError(`unknown display mode: ${String(mode)}`);
    if (mode === displayMode.off) return new Display({ manager: this, index: -1 });

    const factory = this._types.get(mode);
    if (!factory) {
      throw new Error(`no display type registered for ${displayModeName(mode)}`);
    }
    return factory({ manager: this, index: -1 });
  }

  display(index = 0) {
    return this._slot(index).display;
  }

  setMode(index, mode) {
    if (!isDisplayMode(mode)) throw new RangeError(`unknown display mode: ${String(mode)}`);
    const slot = this._slot(index);
    if (slot.mode === mode) return slot.display;

    const next = this._reserveFor(slot, mode);
    const previous = slot.display;

    if (this._page) next.layout(this._page);
    slot.mode = mode;
    slot.display = next;
    next._attach(this, slot.index);
    if (previous && previous !== next) previous._detach();

    this._dirty = true;
    this._noteDirty();
    return next;
  }

  /** Adopt an off-screen display into a slot, replacing its on-hand display. */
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

    slot.reserve.set(mode, display);
    if (this._page) display.layout(this._page);
    slot.mode = mode;
    slot.display = display;
    display._attach(this, index);
    if (previous && previous !== display) previous._detach();

    this._dirty = true;
    this._noteDirty();
    return display;
  }

  /** The frontmost display in the given mode, or null. */
  find(mode) {
    for (const slot of this._slots) {
      if (slot.mode === mode) return slot.display;
    }
    return null;
  }

  get text() {
    return this.find(displayMode.text);
  }

  get gfx() {
    return this.find(displayMode.pixel);
  }

  layout(page) {
    this._page = page;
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
   */
  render(ctx, page) {
    const dpr = page && Number.isFinite(page.dpr) ? page.dpr : 1;
    let drew = false;

    for (let index = this._slots.length - 1; index >= 0; index -= 1) {
      const slot = this._slots[index];
      if (slot.mode === displayMode.off) continue;

      const display = slot.display;
      if (display.alpha <= 0) continue;

      drew = true;
      if (typeof ctx.setTransform === 'function') ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalAlpha = display.alpha;
      ctx.globalCompositeOperation = 'source-over';
      ctx.imageSmoothingEnabled = false;

      display.render(ctx, page);
    }

    if (!drew) return;

    if (typeof ctx.setTransform === 'function') ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.imageSmoothingEnabled = false;
  }

  clearDirty() {
    this._dirty = false;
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
   */
  reset(stack = { 7: displayMode.solidColor }) {
    for (const slot of this._slots) {
      const mode = stack[slot.index] ?? displayMode.off;
      this.setMode(slot.index, mode);
    }
  }

  _reserveFor(slot, mode) {
    const existing = slot.reserve.get(mode);
    if (existing) return existing;
    const created = this.create(mode);
    slot.reserve.set(mode, created);
    return created;
  }

  _slot(index) {
    if (!Number.isInteger(index) || index < 0 || index >= this._slots.length) {
      throw new RangeError(
        `display index must be an integer from 0 to ${this._slots.length - 1}, got ${String(index)}`,
      );
    }
    return this._slots[index];
  }
}
