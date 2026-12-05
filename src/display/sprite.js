/**
 * The sprite layer: a list of sprites drawn in world coordinates over the page.
 *
 * A sprite's `x`/`y` is its centre, so rotation and scaling happen around the
 * middle of the image. `rotation` is in degrees clockwise, `scale` is a
 * positive multiplier, and `tint` multiplies every pixel's channels by a colour
 * object (its alpha scales the sprite's own alpha). Coordinates are CSS pixels
 * with the top-left origin, the same as every other layer.
 *
 * Sprites outside the page are culled before they reach the canvas. Culling
 * uses each sprite's rotated bounding box, so a rotated sprite is never dropped
 * while part of it is still visible.
 */

import { isColor, toCss } from './color.js';
import { Display, displayMode } from './display.js';

function defaultCreateCanvas(width, height) {
  if (typeof document !== 'undefined' && document.createElement) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(width, height);
  return null;
}

function isImageLike(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    Number.isFinite(value.width) &&
    Number.isFinite(value.height) &&
    value.width > 0 &&
    value.height > 0
  );
}

export class Sprite {
  constructor({
    image = null,
    x = 0,
    y = 0,
    scale = 1,
    rotation = 0,
    tint = null,
    visible = true,
  } = {}) {
    this._display = null;
    this._image = null;
    this._x = 0;
    this._y = 0;
    this._scale = 1;
    this._rotation = 0;
    this._tint = null;
    this._visible = true;

    if (image !== null) this.image = image;
    this.x = x;
    this.y = y;
    this.scale = scale;
    this.rotation = rotation;
    if (tint !== null) this.tint = tint;
    this.visible = visible;
  }

  /** The source image: a canvas or an `ImageData`-like `{ width, height, data }`. */
  get image() {
    return this._image;
  }

  set image(value) {
    if (value !== null && !isImageLike(value)) {
      throw new TypeError('sprite image must be a canvas or { width, height, data }');
    }
    this._image = value;
    this._changed();
  }

  get x() {
    return this._x;
  }

  set x(value) {
    this._x = finite(value, 'sprite x');
    this._changed();
  }

  get y() {
    return this._y;
  }

  set y(value) {
    this._y = finite(value, 'sprite y');
    this._changed();
  }

  /** Positive multiplier applied around the sprite's centre. */
  get scale() {
    return this._scale;
  }

  set scale(value) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new RangeError('sprite scale must be a positive number');
    }
    this._scale = value;
    this._changed();
  }

  /** Degrees clockwise. */
  get rotation() {
    return this._rotation;
  }

  set rotation(value) {
    this._rotation = finite(value, 'sprite rotation');
    this._changed();
  }

  /** Colour object multiplied into every pixel, or null for no tint. */
  get tint() {
    return this._tint;
  }

  set tint(value) {
    if (value !== null && !isColor(value)) {
      throw new TypeError('sprite tint must be a colour object { r, g, b, a } or null');
    }
    this._tint = value;
    this._changed();
  }

  get visible() {
    return this._visible;
  }

  set visible(value) {
    this._visible = Boolean(value);
    this._changed();
  }

  /** Width in world pixels after scaling. */
  get width() {
    return this._image ? Math.abs(this._image.width * this._scale) : 0;
  }

  get height() {
    return this._image ? Math.abs(this._image.height * this._scale) : 0;
  }

  /**
   * Axis-aligned bounding box in world pixels. Rotation does not change it:
   * the box is the square that contains the rotated sprite, which is what
   * culling and `overlap()` need.
   */
  get bounds() {
    const radius = 0.5 * Math.hypot(this.width, this.height);
    return {
      left: this._x - radius,
      top: this._y - radius,
      right: this._x + radius,
      bottom: this._y + radius,
    };
  }

  /** True when this sprite's bounding box intersects another's. */
  overlap(other) {
    if (!other || !other.bounds) return false;
    const a = this.bounds;
    const b = other.bounds;
    return a.left <= b.right && b.left <= a.right && a.top <= b.bottom && b.top <= a.bottom;
  }

  _attach(display) {
    this._display = display;
  }

  _detach() {
    this._display = null;
  }

  _changed() {
    this._display?.markDirty?.();
  }
}

function finite(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new RangeError(`${label} must be a finite number`);
  return number;
}

export class SpriteDisplay extends Display {
  static mode = displayMode.sprite;

  constructor({ createCanvas = defaultCreateCanvas, sortByY = false, ...options } = {}) {
    super(options);
    this._createCanvas = createCanvas;
    this._sprites = [];
    this._assets = new WeakMap();
    this._sortByY = Boolean(sortByY);
    this._width = 0;
    this._height = 0;
    this._drawn = 0;
    this._culled = 0;
  }

  /** The live sprite list; `add`/`remove` keep the layer dirty for you. */
  get sprites() {
    return this._sprites;
  }

  /** Draw lower sprites first, so ones further down the page overlap them. */
  get sortByY() {
    return this._sortByY;
  }

  set sortByY(value) {
    this._sortByY = Boolean(value);
    this.markDirty();
  }

  /** Sprites drawn by the last render. */
  get drawn() {
    return this._drawn;
  }

  /** Sprites skipped by the last render because they were off the page. */
  get culled() {
    return this._culled;
  }

  layout(page) {
    this._width = page.width;
    this._height = page.height;
    this.markDirty();
  }

  add(sprite) {
    if (!(sprite instanceof Sprite)) throw new TypeError('add expects a Sprite');
    if (this._sprites.includes(sprite)) return sprite;
    this._sprites.push(sprite);
    sprite._attach(this);
    this.markDirty();
    return sprite;
  }

  remove(sprite) {
    const index = this._sprites.indexOf(sprite);
    if (index < 0) return false;
    this._sprites.splice(index, 1);
    sprite._detach();
    this.markDirty();
    return true;
  }

  clear() {
    for (const sprite of this._sprites) sprite._detach();
    this._sprites.length = 0;
    this.markDirty();
    return this;
  }

  render(ctx, page) {
    this._drawn = 0;
    this._culled = 0;
    if (this._sprites.length === 0) return;

    const width = page.width;
    const height = page.height;
    const sprites = this._sortByY
      ? [...this._sprites].sort((a, b) => a.y - b.y)
      : this._sprites;

    ctx.save();
    ctx.imageSmoothingEnabled = false;

    for (const sprite of sprites) {
      if (!sprite.visible || !sprite.image) continue;

      const bounds = sprite.bounds;
      if (bounds.right < 0 || bounds.bottom < 0 || bounds.left > width || bounds.top > height) {
        this._culled += 1;
        continue;
      }

      const source = sprite.tint
        ? this._tintedSurface(sprite.image, sprite.tint)
        : this._drawableSurface(sprite.image);
      if (!source) continue;

      const sourceWidth = source.width;
      const sourceHeight = source.height;

      ctx.save();
      ctx.translate(sprite.x, sprite.y);
      if (sprite.rotation !== 0) ctx.rotate((sprite.rotation * Math.PI) / 180);
      ctx.scale(sprite.scale, sprite.scale);
      ctx.drawImage(source, -sourceWidth / 2, -sourceHeight / 2, sourceWidth, sourceHeight);
      ctx.restore();

      this._drawn += 1;
    }

    ctx.restore();
  }

  /** An `ImageData`-like image becomes a canvas once, the first time it draws. */
  _drawableSurface(image) {
    if (!image.data) return image;

    const entry = this._assetsFor(image);
    if (entry.canvas) return entry.canvas;

    const canvas = this._createCanvas(image.width, image.height);
    if (!canvas || typeof canvas.getContext !== 'function') return null;
    canvas.width = image.width;
    canvas.height = image.height;

    const context = canvas.getContext('2d');
    if (!context || typeof context.putImageData !== 'function') return null;
    const pixels = this._blankPixels(context, image.width, image.height);
    if (!pixels) return null;

    pixels.data.set(image.data);
    context.putImageData(pixels, 0, 0);
    entry.canvas = canvas;
    return canvas;
  }

  /** A canvas of the image with `tint` multiplied in, cached per tint. */
  _tintedSurface(image, tint) {
    const entry = this._assetsFor(image);
    const key = toCss(tint);
    const cached = entry.tints.get(key);
    if (cached) return cached;

    const pixels = this._readPixels(image);
    if (!pixels) return null;

    const canvas = this._createCanvas(pixels.width, pixels.height);
    if (!canvas || typeof canvas.getContext !== 'function') return null;
    canvas.width = pixels.width;
    canvas.height = pixels.height;

    const context = canvas.getContext('2d');
    if (!context || typeof context.putImageData !== 'function') return null;
    const target = this._blankPixels(context, pixels.width, pixels.height);
    if (!target) return null;

    const source = pixels.data;
    const output = target.data;
    for (let i = 0; i < source.length; i += 4) {
      output[i] = Math.round((source[i] * tint.r) / 255);
      output[i + 1] = Math.round((source[i + 1] * tint.g) / 255);
      output[i + 2] = Math.round((source[i + 2] * tint.b) / 255);
      output[i + 3] = Math.round((source[i + 3] * tint.a) / 255);
    }

    context.putImageData(target, 0, 0);
    entry.tints.set(key, canvas);
    return canvas;
  }

  _assetsFor(image) {
    let entry = this._assets.get(image);
    if (!entry) {
      entry = { canvas: null, tints: new Map() };
      this._assets.set(image, entry);
    }
    return entry;
  }

  _blankPixels(context, width, height) {
    if (typeof context.createImageData === 'function') return context.createImageData(width, height);
    if (typeof ImageData === 'function') return new ImageData(width, height);
    return null;
  }

  _readPixels(image) {
    if (image.data) {
      return Number.isFinite(image.width) && Number.isFinite(image.height) ? image : null;
    }
    if (typeof image.getContext === 'function') {
      const width = image.width;
      const height = image.height;
      const context = image.getContext('2d');
      if (!context || typeof context.getImageData !== 'function') return null;
      return context.getImageData(0, 0, width, height);
    }
    return null;
  }
}
