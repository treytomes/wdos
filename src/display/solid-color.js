/**
 * A layer filled with one colour. Useful for backgrounds, fades and modal
 * dimming; translucent colours let the layers behind show through.
 */

import { color as palette, equals, isColor, toCss } from './color.js';
import { Display, displayMode } from './display.js';

export class SolidColorDisplay extends Display {
  static mode = displayMode.solidColor;

  constructor(options = {}) {
    super(options);
    this._color = palette.black;
  }

  get color() {
    return this._color;
  }

  set color(value) {
    if (!isColor(value)) {
      throw new TypeError('color must be a colour object { r, g, b, a } with channels 0-255');
    }
    if (!equals(value, this._color)) {
      this._color = value;
      this.markDirty();
    }
  }

  clear() {
    this.color = palette.black;
  }

  render(ctx, page) {
    ctx.fillStyle = toCss(this._color);
    ctx.fillRect(0, 0, page.width, page.height);
  }
}
