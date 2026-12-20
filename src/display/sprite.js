/**
 * The sprite layer: a list of sprites drawn in world coordinates over the page.
 *
 * A sprite's `x`/`y` is its centre, so rotation and scaling happen around the
 * middle of the image. `rotation` is in degrees clockwise, `scale` is a
 * positive multiplier, and `tint` multiplies every pixel's channels by a color
 * object (its alpha scales the sprite's own alpha). Coordinates are CSS pixels
 * with the top-left origin, the same as every other layer.
 *
 * Sprites outside the page are culled before they reach the canvas. Culling
 * uses each sprite's rotated bounding box, so a rotated sprite is never dropped
 * while part of it is still visible.
 */

import { isColor, toCss } from './color.js';
import { Display, displayMode } from './display.js';

/**
 * Anything a sprite layer can draw: a canvas, an `ImageData`, or any object
 * shaped like one.
 *
 * @typedef {object} SpriteImage
 * @property {number} width - width in pixels
 * @property {number} height - height in pixels
 * @property {Uint8ClampedArray} [data] - RGBA pixels, one byte per channel;
 *   absent on a canvas, which draws directly
 * @property {Function} [getContext] - present on a canvas, so its pixels can be read
 */

/**
 * A world-space rectangle, used for culling and overlap tests.
 *
 * @typedef {object} Bounds
 * @property {number} left - left edge in CSS pixels
 * @property {number} top - top edge in CSS pixels
 * @property {number} right - right edge in CSS pixels
 * @property {number} bottom - bottom edge in CSS pixels
 */

/**
 * Something a sprite layer can hand to `drawImage`: the source image itself, or
 * the canvas it was decoded into. Both carry their pixel size.
 *
 * @typedef {CanvasImageSource & { width: number, height: number }} Drawable
 */

/**
 * An image's pixels, as the tint path reads them: the size and the RGBA bytes.
 *
 * @typedef {{ width: number, height: number, data: Uint8ClampedArray }} Pixels
 */

/**
 * A backing canvas of the given size: in the document when there is one, else
 * off-screen. Tests can pass their own through the `createCanvas` option.
 *
 * @param {number} width - backing-store width in pixels
 * @param {number} height - backing-store height in pixels
 * @returns {HTMLCanvasElement | OffscreenCanvas | null} the canvas, or null
 *   when the host has neither kind
 */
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

/**
 * Whether `value` can be drawn: a non-null object with a positive, finite
 * width and height. A canvas and an `ImageData` both qualify.
 *
 * @param {unknown} value - the candidate image
 * @returns {value is SpriteImage} true when it has a usable size
 */
function isImageLike(value) {
  if (value === null || typeof value !== 'object') return false;
  const image = /** @type {SpriteImage} */ (value);
  return (
    Number.isFinite(image.width) &&
    Number.isFinite(image.height) &&
    image.width > 0 &&
    image.height > 0
  );
}

/**
 * One image placed in world coordinates.
 *
 * `x`/`y` is the sprite's centre and `rotation` turns it around that centre.
 * Assigning any property marks the owning layer dirty, so a change is enough
 * to get the sprite redrawn.
 */
export class Sprite {
  /**
   * @param {object} [options] - initial properties
   * @param {SpriteImage | null} [options.image=null] - the source image
   * @param {number} [options.x=0] - centre x in world pixels
   * @param {number} [options.y=0] - centre y in world pixels
   * @param {number} [options.scale=1] - positive multiplier around the centre
   * @param {number} [options.rotation=0] - degrees clockwise
   * @param {import('./color.js').Color | null} [options.tint=null] - color
   *   multiplied into every pixel; its alpha also scales the sprite's alpha
   * @param {boolean} [options.visible=true] - false keeps the sprite in the
   *   list but skips it when drawing
   */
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

  /** @returns {SpriteImage | null} the source image, or null for none */
  get image() {
    return this._image;
  }

  /**
   * @param {SpriteImage | null} value - the source image
   * @throws {TypeError} when the value is neither null nor image-like
   */
  set image(value) {
    if (value !== null && !isImageLike(value)) {
      throw new TypeError('sprite image must be a canvas or { width, height, data }');
    }
    this._image = value;
    this._changed();
  }

  /** @returns {number} the centre x in world pixels */
  get x() {
    return this._x;
  }

  /**
   * @param {number} value - the centre x in world pixels
   * @throws {RangeError} when the value is not a finite number
   */
  set x(value) {
    this._x = finite(value, 'sprite x');
    this._changed();
  }

  /** @returns {number} the centre y in world pixels */
  get y() {
    return this._y;
  }

  /**
   * @param {number} value - the centre y in world pixels
   * @throws {RangeError} when the value is not a finite number
   */
  set y(value) {
    this._y = finite(value, 'sprite y');
    this._changed();
  }

  /**
   * Positive multiplier applied around the sprite's centre.
   *
   * @returns {number} the scale, 1 being the image's own size
   */
  get scale() {
    return this._scale;
  }

  /**
   * @param {number} value - a positive multiplier
   * @throws {RangeError} when the value is not a finite number above zero
   */
  set scale(value) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new RangeError('sprite scale must be a positive number');
    }
    this._scale = value;
    this._changed();
  }

  /**
   * Degrees clockwise around the sprite's centre.
   *
   * @returns {number} the rotation in degrees
   */
  get rotation() {
    return this._rotation;
  }

  /**
   * @param {number} value - degrees clockwise; 360 is a full turn
   * @throws {RangeError} when the value is not a finite number
   */
  set rotation(value) {
    this._rotation = finite(value, 'sprite rotation');
    this._changed();
  }

  /**
   * Color object multiplied into every pixel, or null for no tint.
   *
   * @returns {import('./color.js').Color | null} the tint color
   */
  get tint() {
    return this._tint;
  }

  /**
   * @param {import('./color.js').Color | null} value - the tint, or null to
   *   draw the image unchanged
   * @throws {TypeError} when the value is neither null nor a color object
   */
  set tint(value) {
    if (value !== null && !isColor(value)) {
      throw new TypeError('sprite tint must be a color object { r, g, b, a } or null');
    }
    this._tint = value;
    this._changed();
  }

  /** @returns {boolean} whether the sprite is drawn at all */
  get visible() {
    return this._visible;
  }

  /** @param {boolean} value - false hides the sprite but keeps it in the list */
  set visible(value) {
    this._visible = Boolean(value);
    this._changed();
  }

  /**
   * Width in world pixels after scaling.
   *
   * @returns {number} the scaled image width, 0 without an image
   */
  get width() {
    return this._image ? Math.abs(this._image.width * this._scale) : 0;
  }

  /** @returns {number} the scaled image height, 0 without an image */
  get height() {
    return this._image ? Math.abs(this._image.height * this._scale) : 0;
  }

  /**
   * Axis-aligned bounding box in world pixels. Rotation does not change it:
   * the box is the square that contains the rotated sprite, which is what
   * culling and `overlap()` need.
   *
   * @returns {Bounds} the box around the rotated, scaled sprite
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

  /**
   * True when this sprite's bounding box intersects another's.
   *
   * @param {Sprite | null | undefined} other - the other sprite
   * @returns {boolean} true when the two boxes overlap or touch; false for a
   *   missing sprite
   */
  overlap(other) {
    if (!other || !other.bounds) return false;
    const a = this.bounds;
    const b = other.bounds;
    return a.left <= b.right && b.left <= a.right && a.top <= b.bottom && b.top <= a.bottom;
  }

  /**
   * Point the sprite at the layer that owns it, so property changes dirty it.
   *
   * @param {SpriteDisplay} display - the layer the sprite now belongs to
   */
  _attach(display) {
    this._display = display;
  }

  /** Forget the owning layer; a detached sprite's changes dirty nothing. */
  _detach() {
    this._display = null;
  }

  /** Ask the owning layer to redraw, if there is one. */
  _changed() {
    this._display?.markDirty?.();
  }
}

/**
 * Coerce to a finite number or throw.
 *
 * @param {unknown} value - the value as given by the caller
 * @param {string} label - name used in the error message
 * @returns {number} the value as a number
 * @throws {RangeError} when it is not finite
 */
function finite(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new RangeError(`${label} must be a finite number`);
  return number;
}

/**
 * The sprite layer: a list of sprites drawn in world coordinates, with
 * off-page sprites culled before they reach the canvas.
 */
export class SpriteDisplay extends Display {
  /** @type {number} the mode this display answers to */
  static mode = displayMode.sprite;

  /**
   * @param {object} [options] - layer options
   * @param {(width: number, height: number) => (HTMLCanvasElement | OffscreenCanvas | null)} [options.createCanvas=defaultCreateCanvas] - canvas factory for `ImageData` images
   * @param {boolean} [options.sortByY=false] - draw sprites further down the
   *   page last, so they overlap the ones above them
   * @param {import('./manager.js').DisplayManager} [options.manager] - the owning manager, set by `create()`
   * @param {number} [options.index] - the slot index, -1 off-screen
   */
  constructor({ createCanvas = defaultCreateCanvas, sortByY = false, ...options } = {}) {
    super(options);
    this._createCanvas = createCanvas;
    /** @type {Sprite[]} */
    this._sprites = [];
    /** @type {Map<SpriteImage, { canvas: Drawable | null, tints: Map<string, Drawable> }>} */
    this._assets = new Map();
    this._assetPixels = 0;
    this._assetCount = 0;
    /** @type {Map<Drawable,{image:SpriteImage,key:string|null,pixels:number}>} */
    this._surfaceLRU = new Map();
    this._sortByY = Boolean(sortByY);
    this._width = 0;
    this._height = 0;
    this._drawn = 0;
    this._culled = 0;
  }

  /**
   * The live sprite list; `add`/`remove` keep the layer dirty for you.
   *
   * @returns {Sprite[]} the sprites, in draw order unless `sortByY` is set
   */
  get sprites() {
    return this._sprites;
  }

  /**
   * Draw lower sprites first, so ones further down the page overlap them.
   *
   * @returns {boolean} whether the list is sorted by `y` at draw time
   */
  get sortByY() {
    return this._sortByY;
  }

  /** @param {boolean} value - true to sort by `y` at draw time */
  set sortByY(value) {
    this._sortByY = Boolean(value);
    this.markDirty();
  }

  /** @returns {number} sprites drawn by the last render */
  get drawn() {
    return this._drawn;
  }

  /** @returns {number} sprites the last render culled because they were off the page */
  get culled() {
    return this._culled;
  }

  /** @param {import('./page.js').PageLike} page - the page to size the layer to */
  layout(page) {
    this._width = page.width;
    this._height = page.height;
    this.markDirty();
  }

  /**
   * Add a sprite to the end of the list, so it draws over the ones before it.
   *
   * @param {Sprite} sprite - the sprite to adopt
   * @returns {Sprite} the same sprite, for chaining
   * @throws {TypeError} when the value is not a `Sprite`
   */
  add(sprite) {
    if (!(sprite instanceof Sprite)) throw new TypeError('add expects a Sprite');
    if (sprite._display && sprite._display !== this) throw new Error('sprite belongs to another display');
    if (this._sprites.includes(sprite)) return sprite;
    this._sprites.push(sprite);
    sprite._attach(this);
    this.markDirty();
    return sprite;
  }

  /**
   * Detach a sprite and drop it from the list.
   *
   * @param {Sprite} sprite - the sprite to remove
   * @returns {boolean} true when it was in the list
   */
  remove(sprite) {
    const index = this._sprites.indexOf(sprite);
    if (index < 0) return false;
    this._sprites.splice(index, 1);
    sprite._detach();
    this.clearAssets();
    this.markDirty();
    return true;
  }

  /**
   * Detach and drop every sprite.
   *
   * @returns {SpriteDisplay} this layer, for chaining
   */
  clear() {
    for (const sprite of this._sprites) sprite._detach();
    this._sprites.length = 0;
    this.clearAssets();
    this.markDirty();
    return this;
  }

  /**
   * Draw every visible, on-page sprite, tinted or plain, around its centre.
   *
   * @param {CanvasRenderingContext2D} ctx - context already scaled to CSS pixels
   * @param {import('./page.js').PageLike} page - the page being painted
   */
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

  /**
   * An `ImageData`-like image becomes a canvas once, the first time it draws.
   *
   * @param {SpriteImage} image - the sprite's source image
   * @returns {Drawable | null} something `drawImage` accepts, or null when
   *   no canvas could be made
   */
  _drawableSurface(image) {
    const source = image.data;
    if (!source) return /** @type {Drawable} */ (/** @type {unknown} */ (image));

    const entry = this._assetsFor(image);
    if (entry.canvas) { this._touchSurface(entry.canvas); return entry.canvas; }

    let canvas;
    try {
      this._assetRoom(image.width * image.height);
      canvas = this._uploadPixels(image.width, image.height, target => target.set(source));
    }
    finally { this._dropEmptyAsset(image, entry); }
    if (!canvas) return null;
    this._cacheSurface(image, entry, null, canvas, image.width * image.height);
    return canvas;
  }

  /**
   * A canvas of the image with `tint` multiplied in, cached per tint.
   *
   * @param {SpriteImage} image - the sprite's source image
   * @param {import('./color.js').Color} tint - the color to multiply in
   * @returns {Drawable | null} the tinted canvas, or null when the pixels or
   *   the canvas are unavailable
   */
  _tintedSurface(image, tint) {
    const entry = this._assetsFor(image);
    const key = toCss(tint);
    const cached = entry.tints.get(key);
    if (cached) { this._touchSurface(cached); return cached; }

    let pixels;
    try { pixels = this._readPixels(image); }
    finally { if (!pixels) this._dropEmptyAsset(image, entry); }
    if (!pixels) { this._dropEmptyAsset(image, entry); return null; }

    const source = pixels.data;
    let canvas;
    try { this._assetRoom(pixels.width * pixels.height);
      canvas = this._uploadPixels(pixels.width, pixels.height, output => {
      for (let i = 0; i < source.length; i += 4) {
        const r = source[i];
        const g = source[i + 1];
        const b = source[i + 2];
        const a = source[i + 3];
        if (r === undefined || g === undefined || b === undefined || a === undefined) break;
        output[i] = Math.round((r * tint.r) / 255);
        output[i + 1] = Math.round((g * tint.g) / 255);
        output[i + 2] = Math.round((b * tint.b) / 255);
        output[i + 3] = Math.round((a * tint.a) / 255);
      }
    }); } finally { this._dropEmptyAsset(image, entry); }
    if (!canvas) return null;
    this._cacheSurface(image, entry, key, canvas, pixels.width * pixels.height);
    return canvas;
  }

  /** Own a provisional native surface until upload succeeds; failed conversion
   * never leaves canvas backing for a finalizer to reclaim.
   * @param {number} width pixels @param {number} height pixels
   * @param {(target:Uint8ClampedArray)=>void} paint bounded CPU conversion
   * @returns {Drawable|null} accepted surface */
  _uploadPixels(width, height, paint) {
    const canvas = this._createCanvas(width, height);
    if (!canvas) return null;
    let accepted = false;
    try {
      if (typeof canvas.getContext !== 'function') return null;
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context || typeof context.putImageData !== 'function') return null;
      const pixels = this._blankPixels(context, width, height);
      if (!pixels) return null;
      paint(pixels.data);
      context.putImageData(pixels, 0, 0);
      accepted = true;
      return canvas;
    } finally {
      if (!accepted) { canvas.width = 0; canvas.height = 0; }
    }
  }

  /** Bounded conversion cache: at most 32 surfaces/4194304 pixels per layer.
   * Eviction changes no sprite or image authority. @param {number} pixels size */
  _assetRoom(pixels) {
    if (pixels > 4194304) throw new Error('sprite conversion exceeds pixel limit');
    while (this._assetCount >= 32 || this._assetPixels + pixels > 4194304) {
      const oldest = this._surfaceLRU.entries().next().value;
      if (!oldest) throw new Error('sprite conversion cache accounting');
      const [surface, record] = oldest;
      const entry = this._assets.get(record.image);
      if (entry) {
        if (record.key === null) entry.canvas = null; else entry.tints.delete(record.key);
        this._dropEmptyAsset(record.image, entry);
      }
      surface.width = surface.height = 0;
      this._surfaceLRU.delete(surface);
      this._assetCount -= 1;
      this._assetPixels -= record.pixels;
    }
  }

  /** @param {Drawable} surface accepted cache hit */
  _touchSurface(surface) {
    const record = this._surfaceLRU.get(surface);
    if (record) { this._surfaceLRU.delete(surface); this._surfaceLRU.set(surface, record); }
  }
  /** @param {SpriteImage} image source @param {{canvas:Drawable|null,tints:Map<string,Drawable>}} entry */
  _dropEmptyAsset(image, entry) {
    if (!entry.canvas && entry.tints.size === 0 && this._assets.get(image) === entry) this._assets.delete(image);
  }
  /** @param {SpriteImage} image source @param {{canvas:Drawable|null,tints:Map<string,Drawable>}} entry
   * @param {string|null} key tint key @param {Drawable} surface accepted surface @param {number} pixels charge */
  _cacheSurface(image, entry, key, surface, pixels) {
    if (key === null) entry.canvas = surface; else entry.tints.set(key, surface);
    this._assets.set(image, entry);
    this._surfaceLRU.set(surface, {image, key, pixels});
    this._assetPixels += pixels; this._assetCount += 1;
  }

  /** Deterministically discard native canvas backing, including replaced tints. */
  clearAssets() {
    for (const entry of this._assets.values()) {
      const surfaces = [...entry.tints.values()];
      if (entry.canvas) surfaces.push(entry.canvas);
      for (const surface of surfaces) { surface.width = 0; surface.height = 0; }
      entry.canvas = null;
      entry.tints.clear();
    }
    this._assets.clear();
    this._surfaceLRU.clear();
    this._assetPixels = 0;
    this._assetCount = 0;
  }

  /**
   * The per-image cache of converted canvas and tinted variants.
   *
   * @param {SpriteImage} image - the source image used as the cache key
   * @returns {{ canvas: Drawable | null, tints: Map<string, Drawable> }}
   *   the cache entry, created on first use
   */
  _assetsFor(image) {
    let entry = this._assets.get(image);
    if (!entry) {
      entry = { canvas: null, tints: new Map() };
      this._assets.set(image, entry);
    }
    return entry;
  }

  /**
   * A blank `ImageData` of the given size, however the host lets us make one.
   *
   * @param {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D} context - a context that may create it
   * @param {number} width - width in pixels
   * @param {number} height - height in pixels
   * @returns {ImageData | null} the pixels, or null without `ImageData`
   */
  _blankPixels(context, width, height) {
    if (typeof context.createImageData === 'function') return context.createImageData(width, height);
    if (typeof ImageData === 'function') return new ImageData(width, height);
    return null;
  }

  /**
   * Read an image's pixels, from its own `data` or from a canvas it draws on.
   *
   * @param {SpriteImage} image - the source image
   * @returns {Pixels | null} its pixels, or null when they cannot be read
   */
  _readPixels(image) {
    if (image.data) {
      return Number.isFinite(image.width) && Number.isFinite(image.height)
        ? /** @type {Pixels} */ (image)
        : null;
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
