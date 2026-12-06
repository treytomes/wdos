/**
 * The tile layer: a cell grid painted from a tile set image.
 *
 * The tile set is a grid of equally sized tiles, unless `cellSize` gives the
 * cells a different size. Cells that have no tile are skipped, and cells whose
 * rectangle lies outside the page are culled before they reach the canvas.
 *
 * Each cell is positioned at `x * cellWidth, y * cellHeight`. `oddRowOffset`
 * shifts every odd row right by that fraction of a cell and `oddColOffset`
 * shifts every odd column down, which is enough for the usual hex-style and
 * brick-style layouts. Scrolling moves the cells themselves, so the map can
 * hold cells at negative coordinates after a scroll to the left or up; they
 * are culled until they come back into view.
 *
 * By default a tile is stretched to its cell, so tiles never overlap. With
 * `overlap` on, a tile is drawn at its own size at the cell's corner instead,
 * and a tile larger than its cell spills into its neighbours. The covering is
 * only predictable with a draw order, so overlapping cells draw row by row,
 * top to bottom and then left to right.
 */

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

function sizeOf(value, fallback, label) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) {
      throw new RangeError(`${label} must be a positive number of pixels`);
    }
    const size = Math.round(value);
    return { width: size, height: size };
  }
  if (typeof value === 'object') {
    return {
      width: sizeOf(value.width, fallback?.width ?? 1, `${label} width`).width,
      height: sizeOf(value.height, fallback?.height ?? 1, `${label} height`).height,
    };
  }
  throw new TypeError(`${label} must be a number or { width, height }`);
}

export class TileDisplay extends Display {
  static mode = displayMode.tile;

  constructor({
    image = null,
    tileSize = 16,
    cellSize = null,
    oddRowOffset = 0,
    oddColOffset = 0,
    overlap = false,
    createCanvas = defaultCreateCanvas,
    ...options
  } = {}) {
    super(options);
    this._createCanvas = createCanvas;
    this._image = null;
    this._tile = sizeOf(tileSize, { width: 16, height: 16 }, 'tileSize');
    this._cell = sizeOf(cellSize, this._tile, 'cellSize');
    this._oddRowOffset = 0;
    this._oddColOffset = 0;
    this._overlap = false;
    this._cells = new Map();
    this._surface = null;
    this._width = 0;
    this._height = 0;
    this._drawn = 0;
    this._culled = 0;

    if (image !== null) this.image = image;
    this.oddRowOffset = oddRowOffset;
    this.oddColOffset = oddColOffset;
    this.overlap = overlap;
  }

  /** The tile set: a canvas or an `ImageData`-like `{ width, height, data }`. */
  get image() {
    return this._image;
  }

  set image(value) {
    if (value !== null && !isImageLike(value)) {
      throw new TypeError('tile set must be a canvas or { width, height, data }');
    }
    this._image = value;
    this._surface = null;
    this.markDirty();
  }

  /** Tile size in the image, in pixels. */
  get tileSize() {
    return { ...this._tile };
  }

  set tileSize(value) {
    this._tile = sizeOf(value, this._tile, 'tileSize');
    this._surface = null;
    this.markDirty();
  }

  get tileWidth() {
    return this._tile.width;
  }

  get tileHeight() {
    return this._tile.height;
  }

  /** Cell size on the page; defaults to the tile size. */
  get cellSize() {
    return { ...this._cell };
  }

  set cellSize(value) {
    this._cell = sizeOf(value, this._tile, 'cellSize');
    this.markDirty();
  }

  get cellWidth() {
    return this._cell.width;
  }

  get cellHeight() {
    return this._cell.height;
  }

  /** Tiles across and down in the tile set image. */
  get tilesX() {
    return this._image ? Math.max(1, Math.floor(this._image.width / this.tileWidth)) : 0;
  }

  get tilesY() {
    return this._image ? Math.max(1, Math.floor(this._image.height / this.tileHeight)) : 0;
  }

  /** Cells across and down that fit on the page. */
  get cols() {
    return Math.max(1, Math.floor(this._width / this.cellWidth));
  }

  get rows() {
    return Math.max(1, Math.floor(this._height / this.cellHeight));
  }

  /** Horizontal shift of odd rows, as a fraction of a cell. */
  get oddRowOffset() {
    return this._oddRowOffset;
  }

  set oddRowOffset(value) {
    this._oddRowOffset = finite(value, 'oddRowOffset');
    this.markDirty();
  }

  /** Vertical shift of odd columns, as a fraction of a cell. */
  get oddColOffset() {
    return this._oddColOffset;
  }

  set oddColOffset(value) {
    this._oddColOffset = finite(value, 'oddColOffset');
    this.markDirty();
  }

  /**
   * When true, tiles are drawn at their own size instead of their cell's, so a
   * tile larger than its cell overlaps its neighbours.
   */
  get overlap() {
    return this._overlap;
  }

  set overlap(value) {
    this._overlap = Boolean(value);
    this.markDirty();
  }

  /** Cells drawn by the last render. */
  get drawn() {
    return this._drawn;
  }

  /** Cells skipped by the last render because they were off the page. */
  get culled() {
    return this._culled;
  }

  layout(page) {
    this._width = page.width;
    this._height = page.height;
    this.markDirty();
  }

  /** The tile index in a cell, or null when the cell is empty. */
  cell(x, y) {
    return this._cells.get(key(x, y)) ?? null;
  }

  setCell(x, y, index) {
    const cx = integer(x, 'cell x');
    const cy = integer(y, 'cell y');
    if (cx < 0 || cy < 0 || cx >= this.cols || cy >= this.rows) {
      throw new RangeError(`cell (${cx}, ${cy}) is outside the ${this.cols}x${this.rows} grid`);
    }
    const tile = integer(index, 'tile index');
    if (tile < 0) throw new RangeError('tile index must be zero or greater');
    this._cells.set(key(cx, cy), tile);
    this.markDirty();
    return this;
  }

  /** Alias for `setCell`, named after the Mini Micro method. */
  setCellTileIndex(x, y, index) {
    return this.setCell(x, y, index);
  }

  /** Empty every cell. */
  clear() {
    this._cells.clear();
    this.markDirty();
    return this;
  }

  /** Move the cells right (positive) or left (negative), clearing the gap. */
  scrollX(dx) {
    const shift = Math.round(Number(dx)) || 0;
    if (shift === 0) return this;

    const moved = new Map();
    for (const [coords, index] of this._cells) {
      const [x, y] = coords.split(',').map(Number);
      const next = x + shift;
      if (next >= 0) moved.set(key(next, y), index);
    }
    this._cells = moved;
    this.markDirty();
    return this;
  }

  /** Move the cells down (positive) or up (negative), clearing the gap. */
  scrollY(dy) {
    const shift = Math.round(Number(dy)) || 0;
    if (shift === 0) return this;

    const moved = new Map();
    for (const [coords, index] of this._cells) {
      const [x, y] = coords.split(',').map(Number);
      const next = y + shift;
      if (next >= 0) moved.set(key(x, next), index);
    }
    this._cells = moved;
    this.markDirty();
    return this;
  }

  render(ctx, page) {
    this._drawn = 0;
    this._culled = 0;
    if (this._cells.size === 0) return;

    const surface = this._drawableSurface();
    if (!surface) return;

    const cellWidth = this.cellWidth;
    const cellHeight = this.cellHeight;
    const tileWidth = this.tileWidth;
    const tileHeight = this.tileHeight;
    const tilesX = this.tilesX;
    const drawWidth = this._overlap ? tileWidth : cellWidth;
    const drawHeight = this._overlap ? tileHeight : cellHeight;
    // Cells sized to their tile cannot overlap, so they keep the map's order;
    // overlapping ones go row-major, which is what makes the cover predictable.
    const cells = this._overlap ? rowMajor(this._cells) : this._cells;

    ctx.save();
    ctx.imageSmoothingEnabled = false;

    for (const [coords, index] of cells) {
      const [x, y] = coords.split(',').map(Number);
      const oddRow = Math.abs(y % 2) === 1;
      const oddCol = Math.abs(x % 2) === 1;

      const left = x * cellWidth + (oddRow ? this._oddRowOffset * cellWidth : 0);
      const top = y * cellHeight + (oddCol ? this._oddColOffset * cellHeight : 0);

      if (left + drawWidth <= 0 || top + drawHeight <= 0) {
        this._culled += 1;
        continue;
      }
      if (left >= page.width || top >= page.height) {
        this._culled += 1;
        continue;
      }

      const column = index % tilesX;
      const row = Math.floor(index / tilesX);
      if (row >= this.tilesY) continue;

      ctx.drawImage(
        surface,
        column * tileWidth,
        row * tileHeight,
        tileWidth,
        tileHeight,
        left,
        top,
        drawWidth,
        drawHeight,
      );
      this._drawn += 1;
    }

    ctx.restore();
  }

  /** An `ImageData`-like tile set becomes a canvas once, the first time it draws. */
  _drawableSurface() {
    if (!this._image) return null;
    if (!this._image.data) return this._image;
    if (this._surface) return this._surface;

    const canvas = this._createCanvas(this._image.width, this._image.height);
    if (!canvas || typeof canvas.getContext !== 'function') return null;
    canvas.width = this._image.width;
    canvas.height = this._image.height;

    const context = canvas.getContext('2d');
    if (!context || typeof context.putImageData !== 'function') return null;

    let pixels;
    if (typeof context.createImageData === 'function') {
      pixels = context.createImageData(this._image.width, this._image.height);
    } else if (typeof ImageData === 'function') {
      pixels = new ImageData(this._image.width, this._image.height);
    } else {
      return null;
    }

    pixels.data.set(this._image.data);
    context.putImageData(pixels, 0, 0);
    this._surface = canvas;
    return canvas;
  }
}

function key(x, y) {
  return `${x},${y}`;
}

/** The cells sorted top to bottom, then left to right. */
function rowMajor(cells) {
  return [...cells].sort(([a], [b]) => {
    const [ax, ay] = a.split(',').map(Number);
    const [bx, by] = b.split(',').map(Number);
    return ay - by || ax - bx;
  });
}

function integer(value, label) {
  const number = Number(value);
  if (!Number.isInteger(number)) throw new RangeError(`${label} must be an integer`);
  return number;
}

function finite(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new RangeError(`${label} must be a finite number`);
  return number;
}
