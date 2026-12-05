/**
 * The text layer: a CP437 cell grid sized to the page.
 *
 * Cells are 8x12 CSS pixels, so the visible grid is the page divided by the
 * cell size. The backing buffer only ever grows, so shrinking the page clips
 * the grid without losing cells and growing it again reveals them.
 */

import { Display, displayMode } from './display.js';

const CELL_WIDTH = 8;
const CELL_HEIGHT = 12;
const COLUMN_COUNT = 80;
const ROW_COUNT = 25;

const SPACE = 0x20;
const QUESTION_MARK = 0x3f;
const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const LAST_GLYPH = 0xff;

export class TextDisplay extends Display {
  static mode = displayMode.text;

  constructor({ atlas = null, ...options } = {}) {
    super(options);
    this._atlas = atlas;
    this._cols = COLUMN_COUNT;
    this._rows = ROW_COUNT;
    this._backingCols = 0;
    this._backingRows = 0;
    this._cells = new Uint8Array(0);
    this._column = 0;
    this._row = 0;
    this._allocate(COLUMN_COUNT, ROW_COUNT);
  }

  get atlas() {
    return this._atlas;
  }

  set atlas(value) {
    if (value === this._atlas) return;
    this._atlas = value;
    this.markDirty();
  }

  /** Visible grid. */
  get cols() {
    return this._cols;
  }

  get rows() {
    return this._rows;
  }

  layout(page) {
    const cellWidth = this._atlas?.cellWidth ?? CELL_WIDTH;
    const cellHeight = this._atlas?.cellHeight ?? CELL_HEIGHT;
    const cols = Math.max(1, Math.floor(page.width / cellWidth));
    const rows = Math.max(1, Math.floor(page.height / cellHeight));

    if (cols === this._cols && rows === this._rows) return;

    this._cols = cols;
    this._rows = rows;
    this._allocate(Math.max(cols, this._backingCols), Math.max(rows, this._backingRows));
    this._column = Math.min(this._column, cols - 1);
    this._row = Math.min(this._row, rows - 1);
    this.markDirty();
  }

  /**
   * Write text at the cursor. `\n` starts a new line, `\r` returns to column 0;
   * every other byte is drawn as its CP437 glyph, including 0x01-0x1F, which
   * the code page maps to symbols.
   */
  print(value = '') {
    for (const char of String(value)) {
      const code = char.codePointAt(0);
      if (code === NEWLINE) {
        this._column = 0;
        this._newline();
      } else if (code === CARRIAGE_RETURN) {
        this._column = 0;
      } else {
        this._write(code > LAST_GLYPH ? QUESTION_MARK : code);
      }
    }
    return this;
  }

  scrollUp(lines = 1) {
    const count = Math.min(this._rows, Math.max(0, Math.floor(lines)));
    if (count === 0) return this;

    const width = this._backingCols;
    for (let y = count; y < this._rows; y += 1) {
      this._cells.copyWithin((y - count) * width, y * width, (y + 1) * width);
    }
    this._cells.fill(SPACE, (this._rows - count) * width, this._rows * width);

    this._row = Math.max(0, this._row - count);
    this.markDirty();
    return this;
  }

  clear() {
    this._cells.fill(SPACE);
    this._column = 0;
    this._row = 0;
    this.markDirty();
    return this;
  }

  render(ctx, _page) {
    const atlas = this._atlas;
    if (!atlas) return;

    const { image, cellWidth, cellHeight, columns } = atlas;

    for (let row = 0; row < this._rows; row += 1) {
      const offset = row * this._backingCols;
      for (let col = 0; col < this._cols; col += 1) {
        const glyph = this._cells[offset + col];
        if (glyph === SPACE) continue;

        const sourceX = (glyph % columns) * cellWidth;
        const sourceY = Math.floor(glyph / columns) * cellHeight;
        ctx.drawImage(
          image,
          sourceX,
          sourceY,
          cellWidth,
          cellHeight,
          col * cellWidth,
          row * cellHeight,
          cellWidth,
          cellHeight,
        );
      }
    }
  }

  _write(code) {
    if (this._column >= this._cols) {
      this._column = 0;
      this._newline();
    }
    this._cells[this._row * this._backingCols + this._column] = code;
    this._column += 1;
    this.markDirty();
  }

  _newline() {
    this._row += 1;
    if (this._row >= this._rows) {
      this._scrollOneLine();
      this._row = this._rows - 1;
    }
    this.markDirty();
  }

  _scrollOneLine() {
    const width = this._backingCols;
    this._cells.copyWithin(0, width, this._rows * width);
    this._cells.fill(SPACE, (this._rows - 1) * width, this._rows * width);
  }

  _allocate(cols, rows) {
    const cells = new Uint8Array(cols * rows).fill(SPACE);
    const copyCols = Math.min(cols, this._backingCols);
    const copyRows = Math.min(rows, this._backingRows);
    for (let y = 0; y < copyRows; y += 1) {
      const from = y * this._backingCols;
      cells.set(this._cells.subarray(from, from + copyCols), y * cols);
    }
    this._cells = cells;
    this._backingCols = cols;
    this._backingRows = rows;
    this.markDirty();
  }
}
