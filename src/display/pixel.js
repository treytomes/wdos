/**
 * The pixel layer: an RGBA buffer sized to the page, with immediate-mode
 * drawing primitives.
 *
 * The buffer is the authoritative image; every primitive writes into it and
 * the renderer presents it once per frame through an offscreen canvas, scaled
 * with nearest-neighbour sampling so pixels stay square. Coordinates are in
 * buffer pixels with the top-left origin, the same as every other layer.
 *
 * Colors are `{ r, g, b, a }` objects. Pixels are blended source-over using
 * the color's alpha channel, and the buffer keeps its own alpha, so a
 * translucent layer shows what is behind it.
 */

import { color as palette, isColor, rgba } from './color.js';
import { Display, displayMode } from './display.js';

/**
 * The offscreen canvas the buffer is presented through.
 *
 * A document canvas comes first, because a page can hold the element anywhere;
 * `OffscreenCanvas` is the fallback for workers and hosts without a document.
 * null means the host has neither, and the layer then draws nothing.
 *
 * @param {number} width Buffer width in pixels.
 * @param {number} height Buffer height in pixels.
 * @returns {HTMLCanvasElement | OffscreenCanvas | null} A canvas of that size, or null.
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
 * Fail fast on anything that is not a color object.
 *
 * @param {unknown} value The value to check.
 * @param {string} [label='color'] Name to use in the error message.
 * @returns {import('./color.js').Color} The same value, narrowed to a color.
 * @throws {TypeError} When the value is not `{ r, g, b, a }` with 0-255 channels.
 */
function assertColor(value, label = 'color') {
  if (!isColor(value)) {
    throw new TypeError(`${label} must be a color object { r, g, b, a } with channels 0-255`);
  }
  return value;
}

/**
 * One polygon vertex as whole buffer pixels.
 *
 * @param {number[]} point An `[x, y]` pair.
 * @returns {[number, number]} The point rounded to integers.
 * @throws {TypeError} When the point is not an array of at least two entries.
 * @throws {RangeError} When a coordinate is not a finite number.
 */
function normalizePoint(point) {
  if (!Array.isArray(point) || point.length < 2) {
    throw new TypeError('polygon points must be [x, y] pairs');
  }
  const x = Math.round(Number(point[0]));
  const y = Math.round(Number(point[1]));
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new RangeError('polygon points must be finite numbers');
  }
  return [x, y];
}

/**
 * A page-sized RGBA buffer with immediate-mode primitives.
 *
 * The buffer is the drawing unit: one buffer pixel becomes one CSS pixel when
 * the layer is presented, so the surface follows the page size instead of a
 * fixed 960x640 buffer. Every primitive clips to the buffer and blends
 * source-over, so drawing a few pixels past an edge is harmless.
 */
export class PixelDisplay extends Display {
  /** The display mode this layer registers as. */
  static mode = displayMode.pixel;

  /**
   * @param {object} [options] Display options, forwarded to the base class.
   * @param {import('./manager.js').DisplayManager | null} [options.manager] Manager the display belongs to, when it was created by one.
   * @param {number} [options.index=-1] Layer slot the display sits in, or -1 while off-screen.
   * @param {(width: number, height: number) => (HTMLCanvasElement | OffscreenCanvas | null)} [options.createCanvas] Builds the offscreen canvas the buffer is presented through.
   */
  constructor({ createCanvas = defaultCreateCanvas, ...options } = {}) {
    super(options);
    /** @type {(width: number, height: number) => (HTMLCanvasElement | OffscreenCanvas | null)} */
    this._createCanvas = createCanvas;
    /** @type {number} Buffer width in pixels; 0 until the first layout. */
    this._width = 0;
    /** @type {number} Buffer height in pixels; 0 until the first layout. */
    this._height = 0;
    /** @type {Uint8ClampedArray} RGBA bytes, four per pixel, row-major from the top left. */
    this._data = new Uint8ClampedArray(0);
    /** @type {import('./color.js').Color} */
    this._color = palette.black;
    /** @type {import('./color.js').Color} F3 pen, separate from clear/console style. */
    this.penColor = palette.white;
    /** @type {{ canvas: HTMLCanvasElement | OffscreenCanvas, context: CanvasRenderingContext2D, image: ImageData } | null} */
    this._surface = null;
  }

  /**
   * @returns {number} Buffer width in pixels, which is the page width after a layout.
   */
  get width() {
    return this._width;
  }

  /**
   * @returns {number} Buffer height in pixels, which is the page height after a layout.
   */
  get height() {
    return this._height;
  }

  /**
   * @returns {import('./color.js').Color} The color `clear()` fills with.
   */
  get color() {
    return this._color;
  }

  /**
   * @param {import('./color.js').Color} value The color a later `clear()` fills the buffer with.
   * @throws {TypeError} When the value is not a color object.
   */
  set color(value) {
    this._color = assertColor(value, 'color');
  }

  /**
   * Match the buffer to the page, keeping the overlapping top-left corner.
   *
   * The page is measured in whole CSS pixels, and one buffer pixel is one CSS
   * pixel, so the two sizes are the same number.
   *
   * @param {import('./page.js').PageLike} page The current page.
   */
  layout(page) {
    const width = Math.max(1, Math.round(page.width));
    const height = Math.max(1, Math.round(page.height));
    if (width === this._width && height === this._height) return;
    this._resize(width, height);
  }

  /**
   * Fill the buffer, or resize it first: `clear()`, `clear(color)` or
   * `clear(width, height, color?)`. A resize keeps the overlapping top-left
   * corner.
   *
   * @param {...(import('./color.js').Color | number)} args `()` the current color, `(color)`, or `(width, height, color?)`.
   * @returns {this} The layer, for chaining.
   */
  clear(...args) {
    /** @type {number | null} */
    let width = null;
    /** @type {number | null} */
    let height = null;
    let color = this._color;

    if (isColor(args[0])) {
      color = args[0];
    } else if (Number.isFinite(args[0]) || Number.isFinite(args[1])) {
      width = Math.max(1, Math.round(Number(args[0]) || 1));
      height = Math.max(1, Math.round(Number(args[1]) || 1));
      if (isColor(args[2])) color = args[2];
    }

    if (width !== null && height !== null) {
      if (width !== this._width || height !== this._height) this._resize(width, height);
    }
    if (this._width === 0 || this._height === 0) return this;

    const source = assertColor(color);
    const { r, g, b, a } = source;
    const data = this._data;
    for (let i = 0; i < data.length; i += 4) {
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    }
    this.markDirty();
    return this;
  }

  /**
   * Read one pixel, without touching the buffer.
   *
   * @param {number} x Horizontal buffer coordinate, rounded to a whole pixel.
   * @param {number} y Vertical buffer coordinate, rounded to a whole pixel.
   * @returns {import('./color.js').Color | null} The pixel's color including its alpha, or null outside the buffer.
   */
  pixel(x, y) {
    if (!this._contains(x, y)) return null;
    const i = (y * this._width + x) * 4;
    const data = this._data;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const a = data[i + 3];
    if (r === undefined || g === undefined || b === undefined || a === undefined) return null;
    return rgba(r, g, b, a);
  }

  /**
   * Blend one pixel; points outside the buffer are ignored.
   *
   * @param {number} x Horizontal buffer coordinate, rounded to a whole pixel.
   * @param {number} y Vertical buffer coordinate, rounded to a whole pixel.
   * @param {import('./color.js').Color} color The source color; its alpha decides how much shows through.
   * @returns {this} The layer, for chaining.
   * @throws {TypeError} When the color is not a color object.
   */
  setPixel(x, y, color) {
    const px = Math.round(Number(x));
    const py = Math.round(Number(y));
    const value = assertColor(color);
    if (!this._contains(px, py)) return this;
    this._blend(px, py, value);
    this.markDirty();
    return this;
  }

  /**
   * Straight line between two pixels, both ends included (Bresenham, no gaps).
   *
   * Part of the line may fall outside the buffer: those pixels are skipped and
   * the rest still draws.
   *
   * @param {number} x0 Start x, in buffer pixels.
   * @param {number} y0 Start y, in buffer pixels.
   * @param {number} x1 End x, in buffer pixels.
   * @param {number} y1 End y, in buffer pixels.
   * @param {import('./color.js').Color} color The line color.
   * @returns {this} The layer, for chaining.
   * @throws {TypeError} When the color is not a color object.
   */
  drawLine(x0, y0, x1, y1, color) {
    const value = assertColor(color);
    let x = Math.round(Number(x0));
    let y = Math.round(Number(y0));
    const endX = Math.round(Number(x1));
    const endY = Math.round(Number(y1));

    const dx = Math.abs(endX - x);
    const dy = -Math.abs(endY - y);
    const stepX = x < endX ? 1 : -1;
    const stepY = y < endY ? 1 : -1;
    let error = dx + dy;

    for (;;) {
      if (this._contains(x, y)) this._blend(x, y, value);
      if (x === endX && y === endY) break;
      const doubled = 2 * error;
      if (doubled >= dy) {
        error += dy;
        x += stepX;
      }
      if (doubled <= dx) {
        error += dx;
        y += stepY;
      }
    }

    this.markDirty();
    return this;
  }

  /**
   * Rectangle outline between two opposite corners, both included.
   *
   * The corners may be given in any order and the rectangle is clipped to the
   * buffer; a rectangle entirely off the buffer draws nothing.
   *
   * @param {number} x0 One corner's x, in buffer pixels.
   * @param {number} y0 One corner's y, in buffer pixels.
   * @param {number} x1 The opposite corner's x, in buffer pixels.
   * @param {number} y1 The opposite corner's y, in buffer pixels.
   * @param {import('./color.js').Color} color The outline color.
   * @returns {this} The layer, for chaining.
   * @throws {TypeError} When the color is not a color object.
   */
  drawRect(x0, y0, x1, y1, color) {
    const value = assertColor(color);
    const rect = this._normalizedRect(x0, y0, x1, y1);
    if (!rect) return this;

    const { left, top, right, bottom } = rect;
    this.drawLine(left, top, right, top, value);
    this.drawLine(left, bottom, right, bottom, value);
    this.drawLine(left, top, left, bottom, value);
    this.drawLine(right, top, right, bottom, value);
    return this;
  }

  /**
   * Filled rectangle between two opposite corners, both included.
   *
   * Corners may be given in any order, the rectangle is clipped to the buffer,
   * and every pixel is blended source-over.
   *
   * @param {number} x0 One corner's x, in buffer pixels.
   * @param {number} y0 One corner's y, in buffer pixels.
   * @param {number} x1 The opposite corner's x, in buffer pixels.
   * @param {number} y1 The opposite corner's y, in buffer pixels.
   * @param {import('./color.js').Color} color The fill color.
   * @returns {this} The layer, for chaining.
   * @throws {TypeError} When the color is not a color object.
   */
  fillRect(x0, y0, x1, y1, color) {
    const value = assertColor(color);
    const rect = this._normalizedRect(x0, y0, x1, y1);
    if (!rect) return this;

    const { left, top, right, bottom } = rect;
    for (let y = top; y <= bottom; y += 1) {
      for (let x = left; x <= right; x += 1) this._blend(x, y, value);
    }
    this.markDirty();
    return this;
  }

  /**
   * Polygon outline; `points` is a list of `[x, y]` pairs.
   *
   * The outline closes itself (the last point joins the first) and every point
   * is clamped to the buffer first. One point draws a single pixel, two points
   * draw one line.
   *
   * @param {Array<[number, number]>} points The vertices, in buffer pixels.
   * @param {import('./color.js').Color} color The outline color.
   * @returns {this} The layer, for chaining.
   * @throws {TypeError} When the points are not an array of `[x, y]` pairs.
   * @throws {RangeError} When a coordinate is not a finite number.
   * @throws {TypeError} When the color is not a color object.
   */
  drawPoly(points, color) {
    const value = assertColor(color);
    const corners = this._normalizedPoints(points);
    if (corners.length === 0) return this;
    if (corners.length === 1) {
      const [only] = corners;
      if (only) this.setPixel(only[0], only[1], value);
      return this;
    }

    for (let i = 0; i < corners.length; i += 1) {
      const from = corners[i];
      const to = corners[(i + 1) % corners.length];
      if (!from || !to) continue;
      this.drawLine(from[0], from[1], to[0], to[1], value);
    }
    return this;
  }

  /**
   * Filled polygon, even-odd scanline fill.
   *
   * Each scanline is sampled at its centre row (y + 0.5), so a pixel belongs to
   * the shape when its centre does; fewer than three points fall back to the
   * outline.
   *
   * @param {Array<[number, number]>} points The vertices, in buffer pixels.
   * @param {import('./color.js').Color} color The fill color.
   * @returns {this} The layer, for chaining.
   * @throws {TypeError} When the points are not an array of `[x, y]` pairs.
   * @throws {RangeError} When a coordinate is not a finite number.
   * @throws {TypeError} When the color is not a color object.
   */
  fillPoly(points, color) {
    const value = assertColor(color);
    const corners = this._normalizedPoints(points);
    if (corners.length < 3) return this.drawPoly(points, value);

    let top = Infinity;
    let bottom = -Infinity;
    for (const [, y] of corners) {
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }

    const scanFrom = Math.max(top, 0);
    const scanTo = Math.min(bottom, this._height - 1);
    for (let y = scanFrom; y <= scanTo; y += 1) {
      const centre = y + 0.5;
      const crossings = [];
      for (let i = 0; i < corners.length; i += 1) {
        const current = corners[i];
        const next = corners[(i + 1) % corners.length];
        if (!current || !next) continue;
        const [ax, ay] = current;
        const [bx, by] = next;
        if ((ay <= centre && by > centre) || (by <= centre && ay > centre)) {
          crossings.push(ax + ((centre - ay) / (by - ay)) * (bx - ax));
        }
      }
      if (crossings.length < 2) continue;
      crossings.sort((a, b) => a - b);
      for (let i = 0; i + 1 < crossings.length; i += 2) {
        const left = crossings[i];
        const right = crossings[i + 1];
        if (left === undefined || right === undefined) break;
        const from = Math.max(0, Math.ceil(left - 0.5));
        const to = Math.min(this._width - 1, Math.floor(right - 0.5));
        for (let x = from; x <= to; x += 1) this._blend(x, y, value);
      }
    }

    this.markDirty();
    return this;
  }

  /**
   * Ellipse outline inside the rectangle between two corners.
   *
   * The corners may be given in any order. A rectangle too small for an outline
   * (under one pixel of radius) draws its centre pixel instead.
   *
   * @param {number} x0 One corner's x, in buffer pixels.
   * @param {number} y0 One corner's y, in buffer pixels.
   * @param {number} x1 The opposite corner's x, in buffer pixels.
   * @param {number} y1 The opposite corner's y, in buffer pixels.
   * @param {import('./color.js').Color} color The outline color.
   * @returns {this} The layer, for chaining.
   * @throws {TypeError} When the color is not a color object.
   */
  drawEllipse(x0, y0, x1, y1, color) {
    const value = assertColor(color);
    const rect = this._normalizedRect(x0, y0, x1, y1);
    if (!rect) return this;

    const { left, top, right, bottom } = rect;
    const centreX = (left + right) / 2;
    const centreY = (top + bottom) / 2;
    const radiusX = (right - left) / 2;
    const radiusY = (bottom - top) / 2;

    if (radiusX < 0.5 || radiusY < 0.5) {
      this.setPixel(centreX, centreY, value);
      return this;
    }

    for (let x = left; x <= right; x += 1) {
      const offset = (x - centreX) / radiusX;
      const height = radiusY * Math.sqrt(Math.max(0, 1 - offset * offset));
      this.setPixel(x, Math.round(centreY - height), value);
      this.setPixel(x, Math.round(centreY + height), value);
    }
    for (let y = top; y <= bottom; y += 1) {
      const offset = (y - centreY) / radiusY;
      const width = radiusX * Math.sqrt(Math.max(0, 1 - offset * offset));
      this.setPixel(Math.round(centreX - width), y, value);
      this.setPixel(Math.round(centreX + width), y, value);
    }

    return this;
  }

  /**
   * Filled ellipse inside the rectangle between two corners.
   *
   * The corners may be given in any order. A rectangle too small to fill (under
   * one pixel of radius) draws its centre pixel instead.
   *
   * @param {number} x0 One corner's x, in buffer pixels.
   * @param {number} y0 One corner's y, in buffer pixels.
   * @param {number} x1 The opposite corner's x, in buffer pixels.
   * @param {number} y1 The opposite corner's y, in buffer pixels.
   * @param {import('./color.js').Color} color The fill color.
   * @returns {this} The layer, for chaining.
   * @throws {TypeError} When the color is not a color object.
   */
  fillEllipse(x0, y0, x1, y1, color) {
    const value = assertColor(color);
    const rect = this._normalizedRect(x0, y0, x1, y1);
    if (!rect) return this;

    const { left, top, right, bottom } = rect;
    const centreX = (left + right) / 2;
    const centreY = (top + bottom) / 2;
    const radiusX = (right - left) / 2;
    const radiusY = (bottom - top) / 2;

    if (radiusX < 0.5 || radiusY < 0.5) {
      this.setPixel(centreX, centreY, value);
      return this;
    }

    for (let y = top; y <= bottom; y += 1) {
      const offset = (y - centreY) / radiusY;
      const width = radiusX * Math.sqrt(Math.max(0, 1 - offset * offset));
      const from = Math.max(0, Math.round(centreX - width));
      const to = Math.min(this._width - 1, Math.round(centreX + width));
      for (let x = from; x <= to; x += 1) this._blend(x, y, value);
    }

    this.markDirty();
    return this;
  }

  /**
   * Draw an image at `(x, y)` at `width` x `height` pixels. The source is an
   * `ImageData` (or anything with `width`, `height` and RGBA `data`), or a
   * canvas to read with `getImageData`. Sampling is nearest-neighbour.
   *
   * The destination may start off the buffer and is clipped; the source
   * rectangle defaults to the whole image. Transparent source pixels are
   * skipped, and the rest are blended, so an image with alpha composes onto
   * what is already there.
   *
   * @param {ImageData | HTMLCanvasElement | OffscreenCanvas | { width: number, height: number, data: Uint8ClampedArray }} source The image to read from.
   * @param {number} [x=0] Destination left edge, in buffer pixels.
   * @param {number} [y=0] Destination top edge, in buffer pixels.
   * @param {number | null} [width=null] Destination width, or null for the source width.
   * @param {number | null} [height=null] Destination height, or null for the source height.
   * @param {number} [sx=0] Source left edge, in source pixels.
   * @param {number} [sy=0] Source top edge, in source pixels.
   * @param {number | null} [sw=null] Source width, or null for the rest of the source.
   * @param {number | null} [sh=null] Source height, or null for the rest of the source.
   * @returns {this} The layer, for chaining.
   */
  drawImage(source, x = 0, y = 0, width = null, height = null, sx = 0, sy = 0, sw = null, sh = null) {
    const image = this._readImage(source);
    if (!image) return this;

    const destinationX = Math.round(Number(x)) || 0;
    const destinationY = Math.round(Number(y)) || 0;
    const destinationWidth = Math.max(1, Math.round(Number(width ?? image.width)));
    const destinationHeight = Math.max(1, Math.round(Number(height ?? image.height)));
    const sourceX = Math.max(0, Math.round(Number(sx)) || 0);
    const sourceY = Math.max(0, Math.round(Number(sy)) || 0);
    const sourceWidth = Math.max(1, Math.round(Number(sw ?? image.width - sourceX)));
    const sourceHeight = Math.max(1, Math.round(Number(sh ?? image.height - sourceY)));

    for (let row = 0; row < destinationHeight; row += 1) {
      const targetY = destinationY + row;
      if (targetY < 0 || targetY >= this._height) continue;
      const sampleY = sourceY + Math.min(sourceHeight - 1, Math.floor((row * sourceHeight) / destinationHeight));
      if (sampleY < 0 || sampleY >= image.height) continue;

      for (let column = 0; column < destinationWidth; column += 1) {
        const targetX = destinationX + column;
        if (targetX < 0 || targetX >= this._width) continue;
        const sampleX =
          sourceX + Math.min(sourceWidth - 1, Math.floor((column * sourceWidth) / destinationWidth));
        if (sampleX < 0 || sampleX >= image.width) continue;

        const i = (sampleY * image.width + sampleX) * 4;
        const r = image.data[i];
        const g = image.data[i + 1];
        const b = image.data[i + 2];
        const alpha = image.data[i + 3];
        if (r === undefined || g === undefined || b === undefined || alpha === undefined) continue;
        if (alpha === 0) continue;
        this._blend(targetX, targetY, { r, g, b, a: alpha });
      }
    }

    this.markDirty();
    return this;
  }

  /**
   * Move the image right (positive) or left (negative), clearing the gap.
   *
   * Each row is copied with one `set` rather than pixel by pixel, and a shift
   * wider than the buffer clears it.
   *
   * @param {number} dx Horizontal shift in buffer pixels; truncated to a whole number.
   * @returns {this} The layer, for chaining.
   */
  scrollX(dx) {
    const shift = Math.trunc(Number(dx)) || 0;
    if (shift === 0 || this._width === 0) return this;

    const width = this._width;
    const rowBytes = width * 4;
    const row = new Uint8ClampedArray(rowBytes);

    for (let y = 0; y < this._height; y += 1) {
      const start = y * rowBytes;
      row.set(this._data.subarray(start, start + rowBytes));
      this._data.fill(0, start, start + rowBytes);
      if (shift > 0) {
        if (shift < width) this._data.set(row.subarray(0, (width - shift) * 4), start + shift * 4);
      } else {
        const from = -shift;
        if (from < width) this._data.set(row.subarray(from * 4, rowBytes), start);
      }
    }

    this.markDirty();
    return this;
  }

  /**
   * Move the image down (positive) or up (negative), clearing the gap.
   *
   * The move is one `copyWithin` of whole rows, and a shift taller than the
   * buffer clears it.
   *
   * @param {number} dy Vertical shift in buffer pixels; truncated to a whole number.
   * @returns {this} The layer, for chaining.
   */
  scrollY(dy) {
    const shift = Math.trunc(Number(dy)) || 0;
    if (shift === 0 || this._height === 0) return this;

    const rowBytes = this._width * 4;
    const height = this._height;

    if (Math.abs(shift) >= height) {
      this._data.fill(0);
    } else if (shift > 0) {
      this._data.copyWithin(shift * rowBytes, 0, (height - shift) * rowBytes);
      this._data.fill(0, 0, shift * rowBytes);
    } else {
      const from = -shift;
      this._data.copyWithin(0, from * rowBytes, height * rowBytes);
      this._data.fill(0, (height - from) * rowBytes);
    }

    this.markDirty();
    return this;
  }

  /**
   * Present the buffer through an offscreen canvas, scaled to the page.
   *
   * The buffer is one CSS pixel per pixel, so this is a straight scale to the
   * layer rect with smoothing off: pixels stay square and crisp at any DPR.
   *
   * @param {CanvasRenderingContext2D} ctx The page context, already scaled to CSS pixels.
   * @param {import('./page.js').PageLike} page The current page.
   */
  render(ctx, page) {
    if (this._width === 0 || this._height === 0) return;

    const surface = this._surfaceFor();
    if (!surface) return;

    if (surface.image.data.length === this._data.length) {
      surface.image.data.set(this._data);
    }
    try{surface.context.putImageData(surface.image, 0, 0);}
    catch(error){surface.canvas.width=surface.canvas.height=0;this._surface=null;throw error;}
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      surface.canvas,
      0,
      0,
      this._width,
      this._height,
      0,
      0,
      page.width,
      page.height,
    );
  }

  /**
   * The offscreen canvas, its context and the `ImageData` the buffer is copied
   * into, created once per buffer size and dropped on a resize.
   *
   * @returns {{ canvas: HTMLCanvasElement | OffscreenCanvas, context: CanvasRenderingContext2D, image: ImageData } | null} The presentation surface, or null when the host cannot make one.
   */
  _surfaceFor() {
    if (this._surface) return this._surface;

    const canvas = this._createCanvas(this._width, this._height);
    if (!canvas) return null;
    let accepted=false;
    try{
      if(typeof canvas.getContext!=='function')return null;
      canvas.width = this._width;canvas.height = this._height;
      const context = canvas.getContext('2d');
      if (!context || typeof context.putImageData !== 'function') return null;
      let image;
      if (typeof context.createImageData === 'function')image=context.createImageData(this._width,this._height);
      else if(typeof ImageData==='function')image=new ImageData(this._width,this._height);
      else return null;
      this._surface={canvas,context:/** @type {CanvasRenderingContext2D} */(context),image};
      accepted=true;return this._surface;
    }finally{if(!accepted)canvas.width=canvas.height=0;}
  }

  /**
   * Reallocate the buffer at a new size, keeping the overlapping top-left
   * corner and clearing the rest.
   *
   * @param {number} width New width in pixels, at least 1.
   * @param {number} height New height in pixels, at least 1.
   */
  _resize(width, height) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        width > 4096 || height > 4096 || width * height > 4194304) {
      throw new RangeError('pixel surface exceeds 4096 per axis or 4194304 pixels');
    }
    const next = new Uint8ClampedArray(width * height * 4);
    const copyWidth = Math.min(width, this._width);
    const copyHeight = Math.min(height, this._height);
    for (let y = 0; y < copyHeight; y += 1) {
      const from = y * this._width * 4;
      next.set(this._data.subarray(from, from + copyWidth * 4), y * width * 4);
    }

    this._width = width;
    this._height = height;
    this._data = next;
    if(this._surface)this._surface.canvas.width=this._surface.canvas.height=0;
    this._surface = null;
    this.markDirty();
  }

  /**
   * Whether a whole-pixel coordinate is inside the buffer.
   *
   * @param {number} x Horizontal buffer coordinate.
   * @param {number} y Vertical buffer coordinate.
   * @returns {boolean} True when the pixel exists.
   */
  _contains(x, y) {
    return x >= 0 && y >= 0 && x < this._width && y < this._height;
  }

  /**
   * Order and clip a rectangle given as two opposite corners.
   *
   * @param {number} x0 One corner's x.
   * @param {number} y0 One corner's y.
   * @param {number} x1 The opposite corner's x.
   * @param {number} y1 The opposite corner's y.
   * @returns {{ left: number, top: number, right: number, bottom: number } | null} Inclusive buffer bounds, or null when a coordinate is not finite.
   */
  _normalizedRect(x0, y0, x1, y1) {
    const ax = Math.round(Number(x0));
    const ay = Math.round(Number(y0));
    const bx = Math.round(Number(x1));
    const by = Math.round(Number(y1));
    if (![ax, ay, bx, by].every(Number.isFinite)) return null;
    const rect = {
      left: Math.max(0, Math.min(ax, bx)),
      top: Math.max(0, Math.min(ay, by)),
      right: Math.min(this._width - 1, Math.max(ax, bx)),
      bottom: Math.min(this._height - 1, Math.max(ay, by)),
    };
    // Empty clipped bounds must not become a reversed, enormous outline.
    return rect.left > rect.right || rect.top > rect.bottom ? null : rect;
  }

  /**
   * Turn polygon vertices into whole pixels and clamp them to the buffer.
   *
   * @param {Array<[number, number]>} points The vertices, in buffer pixels.
   * @returns {Array<[number, number]>} The clamped vertices, in their original order.
   * @throws {TypeError} When the points are not an array of `[x, y]` pairs.
   * @throws {RangeError} When a coordinate is not a finite number.
   */
  _normalizedPoints(points) {
    if (!Array.isArray(points)) {
      throw new TypeError('polygon points must be an array of [x, y] pairs');
    }
    const corners = points.map(normalizePoint);
    if (corners.length > 0 && this._width > 0) {
      for (const point of corners) {
        point[0] = Math.min(this._width - 1, Math.max(0, point[0]));
        point[1] = Math.min(this._height - 1, Math.max(0, point[1]));
      }
    }
    return corners;
  }

  /**
   * Read a source image into RGBA pixels, copying it out of a canvas.
   *
   * @param {ImageData | HTMLCanvasElement | OffscreenCanvas | { width: number, height: number, data: Uint8ClampedArray }} source The image, a canvas, or anything image-shaped.
   * @returns {{ width: number, height: number, data: Uint8ClampedArray } | null} The pixels, or null when the source cannot be read.
   */
  _readImage(source) {
    if (!source) return null;
    if ('data' in source && 'width' in source && 'height' in source) {
      return source;
    }
    if ('getContext' in source && typeof source.getContext === 'function') {
      const context = source.getContext('2d');
      if (!context || typeof context.getImageData !== 'function') return null;
      return context.getImageData(0, 0, source.width, source.height);
    }
    return null;
  }

  /**
   * Blend one pixel into the buffer, source-over with premultiplied-by-alpha
   * maths on the straight (un-premultiplied) channels stored here.
   *
   * The caller has already checked the coordinate is inside the buffer.
   *
   * @param {number} x Horizontal buffer coordinate.
   * @param {number} y Vertical buffer coordinate.
   * @param {import('./color.js').Color} color The source color.
   */
  _blend(x, y, color) {
    const alpha = color.a;
    if (alpha === 0) return;

    const i = (y * this._width + x) * 4;
    const data = this._data;

    if (alpha === 255) {
      data[i] = color.r;
      data[i + 1] = color.g;
      data[i + 2] = color.b;
      data[i + 3] = 255;
      return;
    }

    const dr = data[i];
    const dg = data[i + 1];
    const db = data[i + 2];
    const da = data[i + 3];
    if (dr === undefined || dg === undefined || db === undefined || da === undefined) return;

    const sourceAlpha = alpha / 255;
    const destinationAlpha = da / 255;
    const outAlpha = sourceAlpha + destinationAlpha * (1 - sourceAlpha);
    if (outAlpha === 0) return;

    const keep = destinationAlpha * (1 - sourceAlpha);
    data[i] = Math.round((color.r * sourceAlpha + dr * keep) / outAlpha);
    data[i + 1] = Math.round((color.g * sourceAlpha + dg * keep) / outAlpha);
    data[i + 2] = Math.round((color.b * sourceAlpha + db * keep) / outAlpha);
    data[i + 3] = Math.round(outAlpha * 255);
  }
}
