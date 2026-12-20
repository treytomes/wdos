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
 * hold cells beyond the right/bottom edge. Cells crossing the left/top edge
 * are discarded by the scroll, not retained at negative coordinates.
 *
 * By default a tile is stretched to its cell, so tiles never overlap. With
 * `overlap` on, a tile is drawn at its own size at the cell's corner instead,
 * and a tile larger than its cell spills into its neighbours. The covering is
 * only predictable with a draw order, so overlapping cells draw row by row,
 * top to bottom and then left to right.
 */

import { Display, displayMode } from './display.js';

/**
 * A width and height in pixels.
 *
 * @typedef {object} Size
 * @property {number} width - width in pixels
 * @property {number} height - height in pixels
 */

/**
 * Anything usable as a tile set: a canvas, an `ImageData`, or any object
 * shaped like one.
 *
 * @typedef {object} TileImage
 * @property {number} width - width in pixels
 * @property {number} height - height in pixels
 * @property {Uint8ClampedArray} [data] - RGBA pixels; absent on a canvas,
 *   which draws directly
 * @property {Function} [getContext] - present on a canvas, so its pixels can be read
 */

/**
 * Something the tile layer can hand to `drawImage`: the tile set itself, or the
 * canvas it was decoded into. Both carry their pixel size.
 *
 * @typedef {CanvasImageSource & { width: number, height: number }} TileSource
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
 * Whether `value` can be used as a tile set: a non-null object with a
 * positive, finite width and height.
 *
 * @param {unknown} value - the candidate tile set
 * @returns {value is TileImage} true when it has a usable size
 */
function isImageLike(value) {
  if (value === null || typeof value !== 'object') return false;
  const image = /** @type {TileImage} */ (value);
  return (
    Number.isFinite(image.width) &&
    Number.isFinite(image.height) &&
    image.width > 0 &&
    image.height > 0
  );
}

/**
 * Normalise a size option: a number becomes a square, `{ width, height }`
 * keeps its own numbers, and a missing value falls back.
 *
 * @param {number | Size | null | undefined} value - the option as given
 * @param {number | Size | null | undefined} [fallback] - size for a missing dimension
 * @param {string} [label='size'] - name used in error messages
 * @returns {Size} whole pixels, at least 1
 * @throws {RangeError} when a given size is not a positive finite number
 * @throws {TypeError} when the value is neither a number nor a size object
 */
function sizeOf(value, fallback = 1, label = 'size') {
  const base = typeof fallback === 'number' ? { width: fallback, height: fallback } : fallback;
  const fallbackWidth = base?.width ?? 1;
  const fallbackHeight = base?.height ?? 1;
  if (value === null || value === undefined) {
    return { width: fallbackWidth, height: fallbackHeight };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) {
      throw new RangeError(`${label} must be a positive number of pixels`);
    }
    const size = Math.round(value);
    return { width: size, height: size };
  }
  if (typeof value === 'object') {
    return {
      width: sizeOf(value.width, fallbackWidth, `${label} width`).width,
      height: sizeOf(value.height, fallbackHeight, `${label} height`).height,
    };
  }
  throw new TypeError(`${label} must be a number or { width, height }`);
}

/**
 * The tile layer: a cell grid painted from a tile set image, with scrolling,
 * odd-row/odd-column offsets and an optional overlap mode.
 */
export class TileDisplay extends Display {
  /** @type {number} the mode this display answers to */
  static mode = displayMode.tile;

  /**
   * @param {object} [options] - layer options
   * @param {TileImage | null} [options.image=null] - the tile set
   * @param {number | Size} [options.tileSize=16] - tile size in the image
   * @param {number | Size | null} [options.cellSize=null] - cell size on the
   *   page; the tile size when omitted
   * @param {number} [options.oddRowOffset=0] - right shift of odd rows, as a
   *   fraction of a cell
   * @param {number} [options.oddColOffset=0] - down shift of odd columns, as a
   *   fraction of a cell
   * @param {boolean} [options.overlap=false] - draw tiles at their own size
   *   instead of stretched into the cell
   * @param {(width: number, height: number) => (HTMLCanvasElement | OffscreenCanvas | null)} [options.createCanvas=defaultCreateCanvas] - canvas factory for `ImageData` tile sets
   * @param {import('./manager.js').DisplayManager} [options.manager] - the owning manager, set by `create()`
   * @param {number} [options.index] - the slot index, -1 off-screen
   */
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
    this._originX = 0;
    this._originY = 0;
    this._overlap = false;
    this._cells = new Map();
    this._mapWidth = 0;
    this._mapHeight = 0;
    this._coordinateVersion = 0;
    this._indexedVersion = -1;
    /** @type {Map<string,number>|null} */
    this._indexedCells = null;
    /** @type {Map<number,Array<{key:string,x:number,y:number,order:number}>>} */
    this._indexedRows = new Map();
    /** @type {Array<{key:string,x:number,y:number,order:number}>} */
    this._indexedAll = [];
    this._visited = 0;
    /** @type {TileSource | null} the tile set, once it has been uploaded to a canvas */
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

  /** @returns {TileImage | null} the tile set image, or null for none */
  get image() {
    return this._image;
  }

  /**
   * @param {TileImage | null} value - the tile set
   * @throws {TypeError} when the value is neither null nor image-like
   */
  set image(value) {
    if (value !== null && !isImageLike(value)) {
      throw new TypeError('tile set must be a canvas or { width, height, data }');
    }
    this._image = value;
    this.clearAssets();
    this.markDirty();
  }

  /**
   * Tile size in the image, in pixels.
   *
   * @returns {Size} a copy, so mutating it cannot change the layer
   */
  get tileSize() {
    return { ...this._tile };
  }

  /** @param {number | Size} value - the tile size in pixels */
  set tileSize(value) {
    this._tile = sizeOf(value, this._tile, 'tileSize');
    this.clearAssets();
    this.markDirty();
  }

  /** @returns {number} tile width in the image, in pixels */
  get tileWidth() {
    return this._tile.width;
  }

  /** @returns {number} tile height in the image, in pixels */
  get tileHeight() {
    return this._tile.height;
  }

  /** @returns {number} global horizontal translation in drawable CSS pixels */
  get originX() { return this._originX; }
  /** @returns {number} global vertical translation in drawable CSS pixels */
  get originY() { return this._originY; }
  /** Translate drawing without changing stored cells or tile geometry.
   * @param {number} x CSS pixels @param {number} y CSS pixels */
  setOrigin(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y) ||
        Math.abs(x) > 1048576 || Math.abs(y) > 1048576)
      throw new RangeError('tile origin exceeds finite CSS pixel limits');
    if (x === this._originX && y === this._originY) return;
    this._originX = x; this._originY = y; this.markDirty();
  }

  /**
   * Cell size on the page; defaults to the tile size.
   *
   * @returns {Size} a copy, so mutating it cannot change the layer
   */
  get cellSize() {
    return { ...this._cell };
  }

  /** @param {number | Size} value - the cell size in pixels */
  set cellSize(value) {
    this._cell = sizeOf(value, this._tile, 'cellSize');
    this.markDirty();
  }

  /** @returns {number} cell width on the page, in pixels */
  get cellWidth() {
    return this._cell.width;
  }

  /** @returns {number} cell height on the page, in pixels */
  get cellHeight() {
    return this._cell.height;
  }

  /**
   * Tiles across and down in the tile set image.
   *
   * @returns {number} whole tiles across; 0 without a tile set
   */
  get tilesX() {
    return this._image ? Math.max(1, Math.floor(this._image.width / this.tileWidth)) : 0;
  }

  /** @returns {number} whole tiles down; 0 without a tile set */
  get tilesY() {
    return this._image ? Math.max(1, Math.floor(this._image.height / this.tileHeight)) : 0;
  }

  /**
   * Cells across and down that fit on the page.
   *
   * @returns {number} whole cells across the page, at least 1
   */
  get cols() {
    return Math.max(1, Math.floor(this._width / this.cellWidth));
  }

  /** @returns {number} whole cells down the page, at least 1 */
  get rows() {
    return Math.max(1, Math.floor(this._height / this.cellHeight));
  }

  /**
   * Horizontal shift of odd rows, as a fraction of a cell.
   *
   * @returns {number} the shift, 0.5 being half a cell right
   */
  get oddRowOffset() {
    return this._oddRowOffset;
  }

  /** @param {number} value - shift as a fraction of a cell width */
  set oddRowOffset(value) {
    this._oddRowOffset = finite(value, 'oddRowOffset');
    this.markDirty();
  }

  /**
   * Vertical shift of odd columns, as a fraction of a cell.
   *
   * @returns {number} the shift, 0.5 being half a cell down
   */
  get oddColOffset() {
    return this._oddColOffset;
  }

  /** @param {number} value - shift as a fraction of a cell height */
  set oddColOffset(value) {
    this._oddColOffset = finite(value, 'oddColOffset');
    this.markDirty();
  }

  /**
   * When true, tiles are drawn at their own size instead of their cell's, so a
   * tile larger than its cell overlaps its neighbours.
   *
   * @returns {boolean} whether overlapping cells are drawn at tile size
   */
  get overlap() {
    return this._overlap;
  }

  /** @param {boolean} value - true to draw tiles at their own size */
  set overlap(value) {
    this._overlap = Boolean(value);
    this.markDirty();
  }

  /** @returns {number} cells drawn by the last render */
  get drawn() {
    return this._drawn;
  }

  /** @returns {number} cells the last render culled as off the page */
  get culled() {
    return this._culled;
  }
  /** @returns {number} coordinate records visited by the last render */
  get visited() { return this._visited; }

  /** @param {import('./page.js').PageLike} page - the page to size the grid to */
  layout(page) {
    this._width = page.width;
    this._height = page.height;
    this.markDirty();
  }

  /**
   * The tile index in a cell, or null when the cell is empty.
   *
   * @param {number} x - cell column
   * @param {number} y - cell row
   * @returns {number | null} the tile index, or null for an empty cell
   */
  cell(x, y) {
    return this._cells.get(key(x, y)) ?? null;
  }

  /**
   * Put a tile in a cell inside the visible grid.
   *
   * @param {number} x - cell column, 0 to `cols - 1`
   * @param {number} y - cell row, 0 to `rows - 1`
   * @param {number} index - tile index in the tile set
   * @returns {TileDisplay} this layer, for chaining
   * @throws {RangeError} when the cell is off the page or the index is negative
   */
  setCell(x, y, index) {
    const cx = integer(x, 'cell x');
    const cy = integer(y, 'cell y');
    if (cx < 0 || cy < 0 || cx >= this.cols || cy >= this.rows) {
      throw new RangeError(`cell (${cx}, ${cy}) is outside the ${this.cols}x${this.rows} grid`);
    }
    const tile = integer(index, 'tile index');
    if (tile < 0) throw new RangeError('tile index must be zero or greater');
    if (!this._cells.has(key(cx, cy))) this._coordinateVersion++;
    this._cells.set(key(cx, cy), tile);
    this.markDirty();
    return this;
  }

  /**
   * Alias for `setCell`, named after the Mini Micro method.
   *
   * @param {number} x - cell column
   * @param {number} y - cell row
   * @param {number} index - tile index in the tile set
   * @returns {TileDisplay} this layer, for chaining
   */
  setCellTileIndex(x, y, index) {
    return this.setCell(x, y, index);
  }

  /**
   * Empty every cell.
   *
   * @returns {TileDisplay} this layer, for chaining
   */
  clear() {
    this._cells.clear();
    this._mapWidth = this._mapHeight = 0;
    this._coordinateVersion++;
    this._indexedRows.clear(); this._indexedAll = []; this._indexedCells = null;
    this.markDirty();
    return this;
  }
  /** @param {Map<string,number>} cells complete replacement @param {number} [width] declared width
   * @param {number} [height] declared height */
  replaceMap(cells, width = this._mapWidth, height = this._mapHeight) {
    this._cells = cells; this._mapWidth = width; this._mapHeight = height;
    this._coordinateVersion++; this.markDirty();
  }
  /** @param {Array<{x:number,y:number,index:number}>} changes prevalidated atomic patch */
  patchMap(changes) {
    for (const {x,y,index} of changes) {
      const k = key(x,y), present = this._cells.has(k);
      if (index < 0) { if (present) { this._cells.delete(k); this._coordinateVersion++; } }
      else { if (!present) this._coordinateVersion++; this._cells.set(k,index); }
    }
    if (changes.length) this.markDirty();
  }
  _indexCoordinates() {
    if (this._indexedCells === this._cells && this._indexedVersion === this._coordinateVersion) return;
    this._indexedRows.clear(); this._indexedAll = [];
    let order = 0;
    for (const k of this._cells.keys()) {
      const comma = k.indexOf(','), x = Number(k.slice(0,comma)), y = Number(k.slice(comma+1));
      const record = {key:k,x,y,order:order++};
      const row = this._indexedRows.get(y) ?? [];
      row.push(record); this._indexedRows.set(y,row); this._indexedAll.push(record);
    }
    this._indexedCells = this._cells; this._indexedVersion = this._coordinateVersion;
  }

  /**
   * Move the cells right (positive) or left (negative), clearing the gap.
   *
   * @param {number} dx - columns to shift by; rounded to a whole number
   * @returns {TileDisplay} this layer, for chaining
   */
  scrollX(dx) {
    const shift = Math.round(Number(dx)) || 0;
    if (shift === 0) return this;

    const moved = new Map();
    for (const [coords, index] of this._cells) {
      const [x, y] = coords.split(',').map(Number);
      const next = x + shift;
      if (next >= 0) moved.set(key(next, y), index);
    }
    this.replaceMap(moved);
    return this;
  }

  /**
   * Move the cells down (positive) or up (negative), clearing the gap.
   *
   * @param {number} dy - rows to shift by; rounded to a whole number
   * @returns {TileDisplay} this layer, for chaining
   */
  scrollY(dy) {
    const shift = Math.round(Number(dy)) || 0;
    if (shift === 0) return this;

    const moved = new Map();
    for (const [coords, index] of this._cells) {
      const [x, y] = coords.split(',').map(Number);
      const next = y + shift;
      if (next >= 0) moved.set(key(x, next), index);
    }
    this.replaceMap(moved);
    return this;
  }

  /**
   * Draw every non-empty cell that intersects the page, row-major when tiles
   * may overlap.
   *
   * @param {CanvasRenderingContext2D} ctx - context already scaled to CSS pixels
   * @param {import('./page.js').PageLike} page - the page being painted
   */
  render(ctx, page) {
    this._drawn = 0;
    this._culled = 0;
    this._visited = 0;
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
    this._indexCoordinates();
    let cells = this._indexedAll;
    if (this._oddRowOffset === 0 && this._oddColOffset === 0) {
      const minX = Math.floor((-this._originX-drawWidth)/cellWidth)+1;
      const maxX = Math.ceil((page.width-this._originX)/cellWidth)-1;
      const minY = Math.floor((-this._originY-drawHeight)/cellHeight)+1;
      const maxY = Math.ceil((page.height-this._originY)/cellHeight)-1;
      cells = [];
      for (const [y,row] of this._indexedRows) {
        if (y < minY || y > maxY) continue;
        for (const record of row) if (record.x >= minX && record.x <= maxX) cells.push(record);
      }
      this._culled = this._cells.size-cells.length;
    }
    // Preserve insertion order for nonoverlap, and covering order for overlap.
    if (cells !== this._indexedAll || this._overlap) cells = [...cells].sort(this._overlap
      ? (a,b)=>a.y-b.y||a.x-b.x : (a,b)=>a.order-b.order);

    ctx.save();
    ctx.imageSmoothingEnabled = false;

    for (const {key:k,x,y} of cells) {
      this._visited++;
      const index = this._cells.get(k);
      if (index === undefined) continue;
      const oddRow = Math.abs(y % 2) === 1;
      const oddCol = Math.abs(x % 2) === 1;

      const left = this._originX + x * cellWidth + (oddRow ? this._oddRowOffset * cellWidth : 0);
      const top = this._originY + y * cellHeight + (oddCol ? this._oddColOffset * cellHeight : 0);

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

  /**
   * An `ImageData`-like tile set becomes a canvas once, the first time it
   * draws.
   *
   * @returns {TileSource | null} something `drawImage` accepts, or null when
   *   no canvas could be made
   */
  _drawableSurface() {
    if (!this._image) return null;
    if (!this._image.data) return /** @type {TileSource} */ (/** @type {unknown} */ (this._image));
    if (this._surface) return this._surface;
    if (this._image.width > 4096 || this._image.height > 4096 ||
        this._image.width * this._image.height > 4194304) throw new RangeError('tile conversion exceeds limits');

    const canvas = this._createCanvas(this._image.width, this._image.height);
    if (!canvas) return null;
    if (typeof canvas.getContext !== 'function') { canvas.width = canvas.height = 0; return null; }
    canvas.width = this._image.width;
    canvas.height = this._image.height;

    try {
      const context = canvas.getContext('2d');
      if (!context || typeof context.putImageData !== 'function') { canvas.width = canvas.height = 0; return null; }

      let pixels;
      if (typeof context.createImageData === 'function') {
        pixels = context.createImageData(this._image.width, this._image.height);
      } else if (typeof ImageData === 'function') {
        pixels = new ImageData(this._image.width, this._image.height);
      } else {
        canvas.width = canvas.height = 0;
        return null;
      }

      pixels.data.set(this._image.data);
      context.putImageData(pixels, 0, 0);
      this._surface = canvas;
      return canvas;
    } catch (error) { canvas.width = canvas.height = 0; throw error; }
  }
  /** Drop the one bounded native conversion without changing map or source. */
  clearAssets() {
    if (this._surface) this._surface.width = this._surface.height = 0;
    this._surface = null;
  }
}

/**
 * The map key for a cell. Coordinates are integers, so a comma join is both
 * unambiguous and cheap to parse back.
 *
 * @param {number} x - cell column
 * @param {number} y - cell row
 * @returns {string} the key, `"x,y"`
 */
function key(x, y) {
  return `${x},${y}`;
}

/**
 * The cells sorted top to bottom, then left to right.
 *
 * @param {Map<string, number>} cells - cell key to tile index
 * @returns {Array<[string, number]>} the entries in draw order
 */
function rowMajor(cells) {
  /**
   * Split a `"x,y"` key back into its two numbers.
   *
   * @param {string} cell the key
   * @returns {{ x: number, y: number }} the column and row
   * @throws {Error} when the key is not two comma-separated numbers
   */
  const point = (cell) => {
    const [x, y] = cell.split(',').map(Number);
    if (x === undefined || y === undefined) throw new Error(`bad cell key: ${cell}`);
    return { x, y };
  };

  return [...cells].sort(([a], [b]) => {
    const first = point(a);
    const second = point(b);
    return first.y - second.y || first.x - second.x;
  });
}

/**
 * Coerce to an integer or throw.
 *
 * @param {unknown} value - the value as given by the caller
 * @param {string} label - name used in the error message
 * @returns {number} the value as an integer
 * @throws {RangeError} when it is not an integer
 */
function integer(value, label) {
  const number = Number(value);
  if (!Number.isInteger(number)) throw new RangeError(`${label} must be an integer`);
  return number;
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
