/**
 * A layer filled with one colour. Useful for backgrounds, fades and modal
 * dimming; translucent colours let the layers behind show through.
 */

import { color as palette, equals, isColor, toCss } from './color.js';
import { Display, displayMode } from './display.js';

/** A layer filled with one colour. */
export class SolidColorDisplay extends Display {
  /** The mode this class serves. @type {number} */
  static mode = displayMode.solidColor;

  /**
   * @param {object} [options]
   * @param {import('./manager.js').DisplayManager | null} [options.manager=null] the manager that owns the display
   * @param {number} [options.index=-1] the slot it is installed in, or -1 off-screen
   */
  constructor(options = {}) {
    super(options);
    this._color = palette.black;
  }

  /**
   * The fill colour, black until something sets it.
   *
   * @returns {import('./color.js').Color} the current fill
   */
  get color() {
    return this._color;
  }

  /**
   * @param {import('./color.js').Color} value the new fill colour
   * @throws {TypeError} when the value is not a colour object
   */
  set color(value) {
    if (!isColor(value)) {
      throw new TypeError('color must be a colour object { r, g, b, a } with channels 0-255');
    }
    if (!equals(value, this._color)) {
      this._color = value;
      this.markDirty();
    }
  }

  /** Reset the fill to black. */
  clear() {
    this.color = palette.black;
  }

  /**
   * Fill the whole page in one draw call.
   *
   * @param {CanvasRenderingContext2D} ctx the layer's context
   * @param {import('./page.js').PageLike} page the page to cover
   */
  render(ctx, page) {
    ctx.fillStyle = toCss(this._color);
    ctx.fillRect(0, 0, page.width, page.height);
  }
}
