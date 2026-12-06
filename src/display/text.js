/**
 * The text layer: a CP437 cell grid sized to the page.
 *
 * Cells are 8x12 CSS pixels, so the visible grid is the page divided by the
 * cell size. The backing buffer only ever grows, so shrinking the page clips
 * the grid without losing cells and growing it again reveals them.
 *
 * Every cell carries a glyph and a foreground/background colour. The atlas is
 * white on transparent, so coloured text is drawn from a tinted copy of the
 * atlas, cached per colour object.
 */

import { color as palette, isColor, toCss } from './color.js';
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

/** Half-period of the cursor blink, in milliseconds. */
const BLINK_MS = 500;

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

function isTransparent(value) {
  return value === null || value === undefined || value.a === 0;
}

/** A printable cell character: one code unit in the CP437 range. */
function isInputChar(char) {
  if (typeof char !== 'string' || char.length !== 1) return false;
  const code = char.charCodeAt(0);
  return code >= SPACE && code <= LAST_GLYPH;
}

function glyphCode(char) {
  const code = char.codePointAt(0);
  return code > LAST_GLYPH ? QUESTION_MARK : code;
}

export class TextDisplay extends Display {
  static mode = displayMode.text;

  constructor({
    atlas = null,
    createCanvas = defaultCreateCanvas,
    now = () => performance.now(),
    window: win = null,
    ...options
  } = {}) {
    super(options);
    this._atlas = atlas;
    this._createCanvas = createCanvas;
    this._now = now;
    this._window = win;
    this._input = null;
    this._cols = COLUMN_COUNT;
    this._rows = ROW_COUNT;
    this._backingCols = 0;
    this._backingRows = 0;
    this._cells = new Uint8Array(0);
    this._fg = [];
    this._bg = [];
    this._color = palette.lightGray;
    this._backgroundColor = null;
    this._column = 0;
    this._row = 0;
    this._cursorVisible = false;
    this._cursorBlink = true;
    this._blinkPhase = 0;
    this._inverse = false;
    this._tinted = new WeakMap();
    this._allocate(COLUMN_COUNT, ROW_COUNT);
  }

  get atlas() {
    return this._atlas;
  }

  set atlas(value) {
    if (value === this._atlas) return;
    this._atlas = value;
    this._tinted = new WeakMap();
    this.markDirty();
  }

  /** Visible grid. */
  get cols() {
    return this._cols;
  }

  get rows() {
    return this._rows;
  }

  /** Colour used for text printed from now on. */
  get color() {
    return this._color;
  }

  set color(value) {
    if (!isColor(value)) {
      throw new TypeError('color must be a colour object { r, g, b, a } with channels 0-255');
    }
    this._color = value;
  }

  /** Background for text printed from now on; null is transparent. */
  get backgroundColor() {
    return this._backgroundColor;
  }

  set backgroundColor(value) {
    if (isTransparent(value)) {
      this._backgroundColor = null;
    } else if (isColor(value)) {
      this._backgroundColor = value;
    } else {
      throw new TypeError('backgroundColor must be a colour object or null');
    }
  }

  /** When true, printed text swaps its foreground and background. */
  get inverse() {
    return this._inverse;
  }

  set inverse(value) {
    this._inverse = Boolean(value);
  }

  get column() {
    return this._column;
  }

  set column(value) {
    const next = Math.max(0, Math.min(this._cols - 1, Math.trunc(Number(value)) || 0));
    if (next !== this._column) {
      this._column = next;
      this.markDirty();
    }
  }

  get row() {
    return this._row;
  }

  set row(value) {
    const next = Math.max(0, Math.min(this._rows - 1, Math.trunc(Number(value)) || 0));
    if (next !== this._row) {
      this._row = next;
      this.markDirty();
    }
  }

  get cursorVisible() {
    return this._cursorVisible;
  }

  set cursorVisible(value) {
    const next = Boolean(value);
    if (next !== this._cursorVisible) {
      this._cursorVisible = next;
      if (next && this._cursorBlink) this._blinkPhase = this._phase();
      this.markDirty();
    }
  }

  get cursorBlink() {
    return this._cursorBlink;
  }

  set cursorBlink(value) {
    const next = Boolean(value);
    if (next === this._cursorBlink) return;
    this._cursorBlink = next;
    if (next) this._blinkPhase = this._phase();
    this.markDirty();
  }

  /** True while `input()` is reading a line from the keyboard. */
  get inputActive() {
    return this._input !== null;
  }

  /**
   * Read one line at the cursor, echoing it into the grid.
   *
   * Printable keys insert at the cursor; Backspace, Delete, Left, Right, Home
   * and End edit and move it. Enter resolves with the line, Escape resolves
   * with null; both leave the typed line on screen and move to the next row,
   * scrolling at the bottom. The line wraps at the right edge and stops at the
   * bottom-right cell instead of scrolling the page mid-edit.
   *
   * Options: `prompt`, `value`, `mask` (a CP437 character drawn instead of the
   * typed text) and `window` (defaults to the window the display was created
   * with). Only one input can be active on a display at a time.
   */
  input({ prompt = '', value = '', mask = null, window: win } = {}) {
    if (this._input) throw new Error('text input is already in progress');

    const target = win ?? this._window;
    if (!target || typeof target.addEventListener !== 'function') {
      throw new Error('text input needs a window with addEventListener');
    }

    const promptText = [...String(prompt)].filter(isInputChar).join('');
    const capacity = (this._rows - this._row) * this._cols - this._column;
    if (promptText.length >= capacity) {
      throw new RangeError(
        `prompt needs ${promptText.length} cells but only ${capacity} fit from the cursor`,
      );
    }
    if (mask !== null && !isInputChar(mask)) {
      throw new TypeError('mask must be one CP437 character or null');
    }

    const limit = capacity - promptText.length;
    const initial = [...String(value)].filter(isInputChar).slice(0, limit);
    const state = {
      target,
      prompt: promptText,
      mask,
      text: initial,
      cursor: initial.length,
      limit,
      capacity,
      originColumn: this._column,
      originRow: this._row,
      drawn: 0,
      wasVisible: this._cursorVisible,
      listener: null,
      resolve: null,
    };

    this._input = state;
    const pending = new Promise((resolve) => {
      state.resolve = resolve;
    });
    state.listener = (event) => this._inputKey(state, event);
    target.addEventListener('keydown', state.listener);

    this._cursorVisible = true;
    this._drawInput(state);
    return pending;
  }

  /** A blinking cursor keeps the render loop interested. */
  wantsFrame() {
    return this._cursorVisible && this._cursorBlink;
  }

  /**
   * Advance the blink clock. The layer is only marked dirty when the phase
   * flips, so a blinking cursor costs two redraws a second instead of one a
   * frame.
   */
  tick() {
    if (!this._cursorVisible || !this._cursorBlink) return false;
    const phase = this._phase();
    if (phase === this._blinkPhase) return false;
    this._blinkPhase = phase;
    this.markDirty();
    return true;
  }

  /** Milliseconds until the blink phase next flips, or none when steady. */
  nextWakeDelay() {
    if (!this._cursorVisible || !this._cursorBlink) return Infinity;
    return BLINK_MS - (this._now() % BLINK_MS);
  }

  _phase() {
    return Math.floor(this._now() / BLINK_MS) % 2;
  }

  layout(page) {
    const cellWidth = this._atlas?.cellWidth ?? CELL_WIDTH;
    const cellHeight = this._atlas?.cellHeight ?? CELL_HEIGHT;
    const cols = Math.max(1, Math.floor(page.width / cellWidth));
    const rows = Math.max(1, Math.floor(page.height / cellHeight));

    if (cols === this._cols && rows === this._rows) return;

    // The edit is anchored to cells that are about to move, so end it instead
    // of redrawing a stale line at the old geometry.
    if (this._input) this._finishInput(this._input, null, { newline: false });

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

  cell(column, row = this._row) {
    return String.fromCharCode(this._cells[this._indexFor(column, row)]);
  }

  /** Set one visible cell's glyph, keeping its colours. */
  setCell(column, row, char) {
    const code = typeof char === 'number' ? char : String(char ?? ' ').codePointAt(0);
    this._cells[this._indexFor(column, row)] = Math.min(LAST_GLYPH, Math.max(0, code ?? SPACE));
    this.markDirty();
    return this;
  }

  /** Set one visible cell's foreground and background; null background is transparent. */
  setCellColor(column, row, foreground, background = null) {
    if (!isColor(foreground)) {
      throw new TypeError('foreground must be a colour object { r, g, b, a } with channels 0-255');
    }
    if (!isTransparent(background) && !isColor(background)) {
      throw new TypeError('background must be a colour object or null');
    }
    const index = this._indexFor(column, row);
    this._fg[index] = foreground;
    this._bg[index] = isTransparent(background) ? null : background;
    this.markDirty();
    return this;
  }

  getCellColor(column, row = this._row) {
    const index = this._indexFor(column, row);
    return { fg: this._fg[index], bg: this._bg[index] };
  }

  scrollUp(lines = 1) {
    const count = Math.min(this._rows, Math.max(0, Math.floor(lines)));
    if (count === 0) return this;

    this._shiftRows(-count);
    this._row = Math.max(0, this._row - count);
    this.markDirty();
    return this;
  }

  clear() {
    this._cells.fill(SPACE);
    this._fg.fill(this._color);
    this._bg.fill(this._backgroundColor);
    this._column = 0;
    this._row = 0;
    this.markDirty();
    return this;
  }

  render(ctx, _page) {
    const atlas = this._atlas;
    if (!atlas) return;

    const { cellWidth, cellHeight, columns } = atlas;
    const cursorOn = this._cursorVisible && (!this._cursorBlink || this._blinkPhase === 0);

    for (let row = 0; row < this._rows; row += 1) {
      const offset = row * this._backingCols;
      for (let col = 0; col < this._cols; col += 1) {
        const index = offset + col;
        const glyph = this._cells[index];
        const background = this._bg[index];
        const x = col * cellWidth;
        const y = row * cellHeight;

        if (background) {
          ctx.fillStyle = toCss(background);
          ctx.fillRect(x, y, cellWidth, cellHeight);
        }

        if (glyph === SPACE) continue;

        const image = this._tintedAtlas(this._fg[index]) ?? atlas.image;
        const sourceX = (glyph % columns) * cellWidth;
        const sourceY = Math.floor(glyph / columns) * cellHeight;
        ctx.drawImage(
          image,
          sourceX,
          sourceY,
          cellWidth,
          cellHeight,
          x,
          y,
          cellWidth,
          cellHeight,
        );
      }
    }

    if (cursorOn) {
      const index = this._row * this._backingCols + this._column;
      ctx.fillStyle = toCss(this._fg[index] ?? this._color);
      ctx.fillRect(this._column * cellWidth, this._row * cellHeight + cellHeight - 2, cellWidth, 2);
    }
  }

  _tintedAtlas(colour) {
    if (!colour) return null;
    const cached = this._tinted.get(colour);
    if (cached) return cached;

    const atlas = this._atlas;
    if (!atlas) return null;

    const canvas = this._createCanvas(atlas.width, atlas.height);
    if (!canvas || typeof canvas.getContext !== 'function') return null;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(atlas.image, 0, 0);
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = toCss(colour);
    ctx.fillRect(0, 0, atlas.width, atlas.height);
    ctx.globalCompositeOperation = 'source-over';

    this._tinted.set(colour, canvas);
    return canvas;
  }

  _write(code) {
    if (this._column >= this._cols) {
      this._column = 0;
      this._newline();
    }

    let foreground = this._color;
    let background = this._backgroundColor;
    if (this._inverse) {
      const swapped = background ?? palette.black;
      background = foreground;
      foreground = swapped;
    }

    const index = this._row * this._backingCols + this._column;
    this._cells[index] = code;
    this._fg[index] = foreground;
    this._bg[index] = background;

    this._column += 1;
    this.markDirty();
  }

  _newline() {
    this._row += 1;
    if (this._row >= this._rows) {
      this._shiftRows(-1);
      this._row = this._rows - 1;
    }
    this.markDirty();
  }

  _drawInput(state) {
    const chars = [...state.prompt];
    for (const char of state.text) chars.push(state.mask ?? char);

    const foreground = this._color;
    let background = this._backgroundColor;
    if (this._inverse) {
      const swapped = background ?? palette.black;
      background = foreground;
      foreground = swapped;
    }

    const total = Math.max(state.drawn, chars.length);
    for (let index = 0; index < total; index += 1) {
      const cell = this._inputCell(state, index);
      if (!cell) break;
      const at = cell.row * this._backingCols + cell.column;
      this._cells[at] = index < chars.length ? glyphCode(chars[index]) : SPACE;
      this._fg[at] = foreground;
      this._bg[at] = background;
    }
    state.drawn = chars.length;

    this._placeInputCursor(state);
    this.markDirty();
  }

  _inputCell(state, index) {
    const absolute = state.originRow * this._cols + state.originColumn + index;
    if (absolute < 0 || absolute >= this._rows * this._cols) return null;
    return { column: absolute % this._cols, row: Math.floor(absolute / this._cols) };
  }

  _placeInputCursor(state) {
    const index = Math.min(state.prompt.length + state.cursor, state.capacity - 1);
    const cell = this._inputCell(state, index);
    if (!cell) return;
    this._column = cell.column;
    this._row = cell.row;
  }

  _inputKey(state, event) {
    if (this._input !== state || event.isComposing) return;
    if (event.ctrlKey || event.metaKey) return;

    const { key } = event;
    let handled = true;
    let changed = false;

    switch (key) {
      case 'Enter':
        event.preventDefault?.();
        this._finishInput(state, state.text.join(''));
        return;
      case 'Escape':
        event.preventDefault?.();
        this._finishInput(state, null);
        return;
      case 'Backspace':
        if (state.cursor > 0) {
          state.text.splice(state.cursor - 1, 1);
          state.cursor -= 1;
          changed = true;
        }
        break;
      case 'Delete':
        if (state.cursor < state.text.length) {
          state.text.splice(state.cursor, 1);
          changed = true;
        }
        break;
      case 'ArrowLeft':
        if (state.cursor > 0) {
          state.cursor -= 1;
          changed = true;
        }
        break;
      case 'ArrowRight':
        if (state.cursor < state.text.length) {
          state.cursor += 1;
          changed = true;
        }
        break;
      case 'Home':
        if (state.cursor !== 0) {
          state.cursor = 0;
          changed = true;
        }
        break;
      case 'End':
        if (state.cursor !== state.text.length) {
          state.cursor = state.text.length;
          changed = true;
        }
        break;
      default:
        if (isInputChar(key)) {
          if (state.text.length < state.limit) {
            state.text.splice(state.cursor, 0, key);
            state.cursor += 1;
            changed = true;
          }
        } else {
          handled = false;
        }
        break;
    }

    if (handled) event.preventDefault?.();
    if (changed) this._drawInput(state);
  }

  _finishInput(state, result, { newline = true } = {}) {
    if (this._input !== state) return;
    this._input = null;
    state.target.removeEventListener?.('keydown', state.listener);
    this._cursorVisible = state.wasVisible;

    if (newline) {
      const end =
        state.originRow * this._cols +
        state.originColumn +
        state.prompt.length +
        state.text.length;
      this._row = Math.min(this._rows - 1, Math.floor(end / this._cols));
      this._column = 0;
      this._newline();
    } else {
      this._row = state.originRow;
      this._column = state.originColumn;
    }

    this.markDirty();
    state.resolve(result);
  }

  _detach() {
    if (this._input) this._finishInput(this._input, null, { newline: false });
    super._detach();
  }

  /** Shift the visible rows up (negative) without touching the rest of the buffer. */
  _shiftRows(offset) {
    const width = this._backingCols;
    for (let y = 0; y < this._rows; y += 1) {
      const target = y + offset;
      if (target < 0 || target >= this._rows) continue;
      const from = y * width;
      const to = target * width;
      this._cells.copyWithin(to, from, from + width);
      for (let x = 0; x < width; x += 1) {
        this._fg[to + x] = this._fg[from + x];
        this._bg[to + x] = this._bg[from + x];
      }
    }

    const blank = this._rows - 1;
    const blankStart = blank * width;
    this._cells.fill(SPACE, blankStart, blankStart + width);
    this._fg.fill(this._color, blankStart, blankStart + width);
    this._bg.fill(this._backgroundColor, blankStart, blankStart + width);
  }

  _indexFor(column, row) {
    const x = Math.trunc(Number(column));
    const y = Math.trunc(Number(row));
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= this._cols || y >= this._rows) {
      throw new RangeError(
        `cell (${String(column)}, ${String(row)}) is outside the visible ${this._cols}x${this._rows} grid`,
      );
    }
    return y * this._backingCols + x;
  }

  _allocate(cols, rows) {
    const size = cols * rows;
    const cells = new Uint8Array(size).fill(SPACE);
    const fg = new Array(size).fill(this._color);
    const bg = new Array(size).fill(this._backgroundColor);

    const copyCols = Math.min(cols, this._backingCols);
    const copyRows = Math.min(rows, this._backingRows);
    for (let y = 0; y < copyRows; y += 1) {
      const from = y * this._backingCols;
      const to = y * cols;
      cells.set(this._cells.subarray(from, from + copyCols), to);
      for (let x = 0; x < copyCols; x += 1) {
        fg[to + x] = this._fg[from + x];
        bg[to + x] = this._bg[from + x];
      }
    }

    this._cells = cells;
    this._fg = fg;
    this._bg = bg;
    this._backingCols = cols;
    this._backingRows = rows;
    this.markDirty();
  }
}
