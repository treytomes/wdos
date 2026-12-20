/**
 * The text layer: a CP437 cell grid sized to the page.
 *
 * Cells are 8x12 CSS pixels, so the visible grid is the page divided by the
 * cell size. The backing buffer only ever grows, so shrinking the page clips
 * the grid without losing cells and growing it again reveals them.
 *
 * Every cell carries a glyph and a foreground/background color. The atlas is
 * white on transparent, so colored text is drawn from a tinted copy of the
 * atlas, cached per color object.
 */

import { color as palette, isColor, toCss } from './color.js';
import { Display, displayMode } from './display.js';
import { DEFAULT_USER_CONFIG, isTabWidth } from '../config.js';
import { ConsoleInput } from '../input/console.js';
import { completeSymbol, symbolSnapshot, tokenCursor } from '../input/editor-tokens.js';
import { presentationSnapshot, presentationColor, updateSyntaxTokens } from '../input/presentation.js';

/** Cell size in CSS pixels: one CP437 glyph, and the layout unit of the grid. */
const CELL_WIDTH = 8;
const CELL_HEIGHT = 12;

/** The grid a display starts with, before the first `layout()` measures the page. */
const COLUMN_COUNT = 80;
const ROW_COUNT = 25;

/** CP437 codes the printer and the line editor treat specially. */
const SPACE = 0x20;
/** Horizontal tabs keep their byte in the line, but occupy cells to a tab stop. */
const TAB = '\t';
const QUESTION_MARK = 0x3f;
const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const LAST_GLYPH = 0xff;

/** Half-period of the cursor blink, in milliseconds. */
const BLINK_MS = 500;

/** How many accepted lines the line editor remembers before the oldest goes. */
const HISTORY_LIMIT = 64;

/**
 * A canvas for the tinted copies of the atlas: a DOM canvas when there is a
 * document, an OffscreenCanvas where that is all the environment has.
 *
 * @param {number} width canvas width in device pixels
 * @param {number} height canvas height in device pixels
 * @returns {HTMLCanvasElement|OffscreenCanvas|null} the canvas, or null when the
 *   environment offers neither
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
 * True for every value a "no background" can arrive as: null, undefined, or a
 * color whose alpha is zero.
 *
 * @param {import('./color.js').Color|null|undefined} value the background to test
 * @returns {boolean} whether nothing should be drawn behind the cell
 */
function isTransparent(value) {
  return value === null || value === undefined || value.a === 0;
}

/**
 * A printable cell character: one code unit in the CP437 range, 0x20-0xFF.
 *
 * @param {string} char the key or character to test
 * @returns {boolean} whether it can be written into a cell
 */
function isInputChar(char) {
  if (typeof char !== 'string' || char.length !== 1) return false;
  const code = char.charCodeAt(0);
  return code >= SPACE && code <= LAST_GLYPH;
}

/** @param {number} column current column @param {number} cols row width @param {number} width tab interval @returns {number} cells to the next stop or row edge */
function tabPadding(column, cols, width) {
  return Math.min(width - column % width, cols - column);
}

/**
 * Expand tabs for display, keeping a cell offset for every character boundary
 * so editing moves over a tab as one character, not over its padding spaces.
 * @param {string[]} chars logical characters
 * @param {number} column starting column
 * @param {number} cols row width
 * @param {number} width tab-stop interval
 * @returns {{ cells: string[], offsets: number[] }} displayed cells and logical offsets
 */
function layoutChars(chars, column, cols, width) {
  /** @type {string[]} */
  const cells = [];
  const offsets = [0];
  for (const char of chars) {
    const padding = char === '\n' ? cols - (column + cells.length) % cols :
      char === TAB ? tabPadding((column + cells.length) % cols, cols, width) : 1;
    for (let i = 0; i < padding; i += 1) cells.push(char === TAB || char === '\n' ? ' ' : char);
    offsets.push(cells.length);
  }
  return { cells, offsets };
}

/**
 * The CP437 code to draw for a character, folding anything past 0xFF to '?'.
 *
 * @param {string} char one character
 * @returns {number} a code the grid can store, 0x00-0xFF
 */
function glyphCode(char) {
  const code = char.codePointAt(0) ?? 0;
  return code > LAST_GLYPH ? QUESTION_MARK : code;
}

/**
 * The cells in front of a prompt, kept while output is written over them.
 *
 * @typedef {object} KeptCells
 * @property {Uint8Array} cells their CP437 codes
 * @property {import('./color.js').Color[]} fg their foregrounds
 * @property {(import('./color.js').Color|null)[]} bg their backgrounds
 */

/**
 * The state of one in-progress `input()` call, held while the line editor reads.
 *
 * @typedef {object} InputState
 * @property {Window} target window the keydown listener is attached to
 * @property {string} prompt printable prompt text already accepted by the editor
 * @property {string|null} mask CP437 character drawn in place of the typed text
 * @property {string[]} text typed characters, in order
 * @property {number} cursor insertion point within `text`
 * @property {number} limit cells available to the typed text after the prompt
 * @property {number} capacity cells the prompt and the line can take: from the
 *   prompt's column on the top row to the bottom-right cell, as the page scrolls
 *   up under a line that reaches the bottom
 * @property {number} originColumn column the prompt starts at
 * @property {number} originRow row the prompt starts at
 * @property {number} drawn cells the previous redraw touched
 * @property {boolean} wasVisible cursor visibility to restore when the input ends
 * @property {((event: KeyboardEvent) => void)|null} listener keydown handler
 * @property {((line: string|null) => void)|null} resolve settles the returned promise
 * @property {number} history which accepted line is recalled, or -1 for the one
 *   being typed; 0 is the newest
 * @property {string} draft the line being typed, kept while history is recalled
 * @property {readonly string[]} symbols trusted prompt-only completion snapshot
 * @property {import('../input/presentation.js').Presentation | null} presentation trusted Lisp input metadata
 * @property {string | null} syntaxText last scanned editable text
 * @property {import('../input/editor-tokens.js').Token[]} syntaxTokens cached scalar spans
 * @property {boolean} clipboard trusted top-level/continuation REPL clipboard owner
 * @property {number|null} byteLimit trusted UTF-8 transport bound
 * @property {number} view visual offset of the bounded REPL viewport
 */

/**
 * Options for `TextDisplay#input`.
 *
 * @typedef {object} TextInputOptions
 * @property {string} [prompt=''] text printed before the editable line
 * @property {string} [value=''] initial contents of the line
 * @property {string|null} [mask=null] CP437 character drawn instead of typed text
 * @property {Window} [window] window to listen on; defaults to the display's own
 * @property {readonly string[]} [symbols] private trusted REPL snapshot; absent for application reads
 * @property {unknown} [presentation] private trusted Lisp snapshot; absent for application reads
 * @property {boolean} [clipboard=false] private REPL native clipboard-event capability
 * @property {number} [byteLimit] private trusted UTF-8 reply capacity
 * @property {(text:string,level:number,duration:number)=>boolean} [notify] trusted shared system-toast dispatcher
 */

/**
 * The atlas record `atlasFromDescriptor()` in `font-atlas.js` builds, described
 * here so this file needs no import just for a type.
 *
 * @typedef {object} GlyphAtlas
 * @property {CanvasImageSource} image the decoded atlas PNG, white on transparent
 * @property {number} cellWidth one glyph's width in pixels
 * @property {number} cellHeight one glyph's height in pixels
 * @property {number} columns glyphs per atlas row
 * @property {number} rows atlas rows
 * @property {number} width atlas image width in pixels
 * @property {number} height atlas image height in pixels
 * @property {string|null} [pixelsSha256] checksum of the glyph pixels, when known
 * @property {{width:number,height:number,data:Uint8ClampedArray}} [pixels] trusted portable atlas bytes
 */

/**
 * The text layer: a CP437 cell grid, a cursor and a line editor, drawn from a
 * glyph atlas and laid out to the page.
 */
export class TextDisplay extends Display {
  /** The display mode this class provides. */
  static mode = displayMode.text;

  /**
   * @param {object} [options] text options below, plus any `Display` option
   * @param {import('./manager.js').DisplayManager|null} [options.manager=null] owning display manager
   * @param {number} [options.index=-1] managed slot, or -1 when offscreen
   * @param {GlyphAtlas|null} [options.atlas=null] glyph atlas to render from
   * @param {(width: number, height: number) => (HTMLCanvasElement|OffscreenCanvas|null)} [options.createCanvas]
   *   canvas factory for the tinted atlas copies
   * @param {() => number} [options.now] clock for the cursor blink, in milliseconds
   * @param {Window|null} [options.window=null] window `input()` listens on by default
    * @param {number} [options.historyLimit=64] accepted lines the line editor remembers
    * @param {number} [options.tabWidth=8] positive whole-number interval between tab stops
    * @param {boolean} [options.dataOnly=false] prohibit any keyboard/input owner for owned F7 text
   */
  constructor({
    atlas = null,
    createCanvas = defaultCreateCanvas,
    now = () => performance.now(),
    window: win = null,
    historyLimit = HISTORY_LIMIT,
    tabWidth = DEFAULT_USER_CONFIG['tab-width'],
    dataOnly = false,
    ...options
  } = {}) {
    super(options);
    if (!Number.isInteger(historyLimit) || historyLimit < 1) {
      throw new TypeError('historyLimit must be a whole number of lines, at least one');
    }
    if (!isTabWidth(tabWidth)) throw new TypeError('tabWidth must be a positive safe integer');
    this._tabWidth = tabWidth;
    this._atlas = atlas;
    this._createCanvas = createCanvas;
    this._now = now;
    this._window = win;
    /** @type {{ width: number, height: number } | null} actual layout size, including partial cells and zero surfaces */
    this._pageSize = null;
    // Managed program layers never borrow the console's keyboard listeners,
    // even briefly while a factory constructs its reserved display.
    this.dataOnly=dataOnly;
    /** @type {ConsoleInput|null} */this._consoleInput=dataOnly?null:new ConsoleInput(options.manager && options.index !== 3 ? null : win);
    this._input = null;
    /** @type {string[]} */
    this._history = [];
    this._historyLimit = historyLimit;
    this._cols = COLUMN_COUNT;
    this._rows = ROW_COUNT;
    this._backingCols = 0;
    this._backingRows = 0;
    this._cells = new Uint8Array(0);
    /** @type {import('./color.js').Color[]} */
    this._fg = [];
    /** @type {Array<import('./color.js').Color | null>} */
    this._bg = [];
    this._color = palette.lightGray;
    this._backgroundColor = null;
    this._selectedBackgroundColor = palette.clear;
    this._column = 0;
    this._row = 0;
    this._cursorVisible = false;
    this._cursorBlink = true;
    this._blinkPhase = 0;
    this._inverse = false;
    /** @type {{ token: number, rows: number, width: number, cells: Uint8Array, fg: import('./color.js').Color[], bg: (import('./color.js').Color|null)[], color: import('./color.js').Color, background: import('./color.js').Color|null }[]} */
    this._consoleReservations = [];
    this._consoleReservationId = 0;
    /** @type {null | {token: number, width: number, height: number, columns: number, cells: Uint8Array, fg: import('./color.js').Color[], bg: (import('./color.js').Color|null)[], column: number, row: number, color: import('./color.js').Color, background: import('./color.js').Color|null, selectedBackground: import('./color.js').Color, inverse: boolean, visible: boolean, blink: boolean}} */
    this._consoleScreen = null;
    /** @type {Map<number,HTMLCanvasElement|OffscreenCanvas>} RGBA-value keys, not object identities */
    this._tinted = new Map();
    this._allocate(COLUMN_COUNT, ROW_COUNT);
  }

  /**
   * The glyph atlas in use.
   *
   * @returns {GlyphAtlas|null} the current atlas, or null when none was given
   */
  get atlas() {
    return this._atlas;
  }

  /**
   * Replace the atlas, dropping the tinted copies made for the old one.
   *
   * @param {GlyphAtlas|null} value the new atlas
   */
  set atlas(value) {
    if (value === this._atlas) return;
    this._atlas = value;
    this.clearAssets();
    this.markDirty();
  }

  /**
   * Visible grid, in cells.
   *
   * @returns {number} columns that fit the page
   */
  get cols() {
    return this._cols;
  }
  /** A data-only display cannot acquire or expose an input device.
   * @returns {ConsoleInput} the separately owned terminal input */
  get consoleInput(){
    if(!this._consoleInput)throw new Error('data-only text has no input owner');
    return this._consoleInput;
  }

  /**
   * @returns {number} rows that fit the page
   */
  get rows() {
    return this._rows;
  }

  /** Effective protected header height; shrinking always leaves one input row. */
  get consoleReservedTop() {
    return Math.min(this._consoleReservations.at(-1)?.rows ?? 0, this._rows - 1);
  }

  /** Explicit application-screen presentation, independent of keyboard mode. */
  get consoleScreenActive() { return this._consoleScreen !== null; }

  /** @returns {number} transient receipt for a bounded, exclusive screen scope */
  saveConsoleScreen() {
    if (this._consoleScreen || this._consoleReservations.length || this._input ||
        this._cells.length > 65536 || this._consoleReservationId >= 0xffffffff) {
      throw new RangeError('invalid or busy console screen scope');
    }
    const token = ++this._consoleReservationId;
    this._consoleScreen = {
      token, width: this._backingCols, height: this._backingRows, columns: this._cols,
      cells: this._cells.slice(), fg: this._fg.slice(), bg: this._bg.slice(),
      column: this._column, row: this._row, color: this._color,
      background: this._backgroundColor, selectedBackground: this._selectedBackgroundColor,
      inverse: this._inverse, visible: this._cursorVisible, blink: this._cursorBlink,
    };
    this.markDirty();
    return token;
  }

  /** @param {number} token the exact active screen receipt */
  restoreConsoleScreen(token) {
    const saved = this._consoleScreen;
    if (!saved || saved.token !== token || this._input) throw new RangeError('invalid or busy console screen receipt');
    this._consoleScreen = null;
    for (let y = 0; y < this._backingRows; y++) {
      for (let x = 0; x < this._backingCols; x++) {
        const to = y * this._backingCols + x, from = y * saved.width + x;
        const present = x < saved.width && y < saved.height;
        this._cells[to] = present ? saved.cells[from] ?? SPACE : SPACE;
        this._fg[to] = present ? saved.fg[from] ?? saved.color : saved.color;
        this._bg[to] = present ? saved.bg[from] ?? null : saved.background;
      }
    }
    this._color = saved.color; this._backgroundColor = saved.background;
    this._selectedBackgroundColor = saved.selectedBackground;
    this._inverse = saved.inverse; this._cursorVisible = saved.visible; this._cursorBlink = saved.blink;
    this.restoreConsolePosition(saved.column, saved.row, saved.column === saved.columns && this._cols === saved.columns);
    this.markDirty();
  }

  /**
   * Reserve a header for positioned console drawing, preserving its backing
   * cells for LIFO release. Tokens are transient receipts, not image authority.
   * @param {number} rows requested header height
   * @returns {number} unique release receipt
   */
  reserveConsoleTop(rows) {
    if (!Number.isInteger(rows) || rows < 1 || rows > 64 || rows >= this._rows ||
        rows < (this._consoleReservations.at(-1)?.rows ?? 0) ||
        this._consoleReservations.length >= 8 || this._input || this._consoleScreen ||
        rows * this._backingCols > 65536 ||
        this._consoleReservationId >= 0xffffffff) {
      throw new RangeError('invalid or busy console header reservation');
    }
    const count = rows * this._backingCols;
    const token = ++this._consoleReservationId;
    this._consoleReservations.push({
      token, rows, width: this._backingCols, cells: this._cells.slice(0, count),
      fg: this._fg.slice(0, count), bg: this._bg.slice(0, count),
      color: this._color, background: this._backgroundColor,
    });
    this.row = Math.max(rows, this._row);
    return token;
  }

  /** @param {number} token most recent receipt */
  releaseConsoleTop(token) {
    const saved = this._consoleReservations.at(-1);
    if (!saved || saved.token !== token || this._input) throw new RangeError('invalid or busy console header receipt');
    this._consoleReservations.pop();
    // Restore hidden backing too: clipped panels must not reappear after grow.
    // Columns allocated during the scope had no prior header content.
    for (let y = 0; y < saved.rows; y++) {
      for (let x = 0; x < this._backingCols; x++) {
        const to = y * this._backingCols + x;
        const from = y * saved.width + x;
        this._cells[to] = x < saved.width ? saved.cells[from] ?? SPACE : SPACE;
        this._fg[to] = x < saved.width ? saved.fg[from] ?? saved.color : saved.color;
        this._bg[to] = x < saved.width ? saved.bg[from] ?? null : saved.background;
      }
    }
    this.row = this._row;
    this.markDirty();
  }

  /** Trusted halt cleanup, after the line owner has been cancelled. */
  resetConsoleReservations() {
    // A direct terminal editor need not have a Host pending-read entry.
    if (this._input) this.cancelInput();
    while (this._consoleReservations.length) {
      const saved = this._consoleReservations.at(-1);
      if (saved) this.releaseConsoleTop(saved.token);
    }
    if (this._consoleScreen) this.restoreConsoleScreen(this._consoleScreen.token);
  }

  /** @returns {number} columns between horizontal tab stops */
  get tabWidth() {
    return this._tabWidth;
  }

  /**
   * Change stops for future output, without reflowing text already printed.
   * @param {number} value positive whole-number interval
   * @throws {TypeError} when the interval is invalid
   * @throws {Error} when an edit is active; its layout must stay stable
   */
  set tabWidth(value) {
    if (!isTabWidth(value)) throw new TypeError('tabWidth must be a positive safe integer');
    if (value === this._tabWidth) return;
    if (this._input) throw new Error('cannot change tabWidth while input is active');
    this._tabWidth = value;
  }

  /**
   * Color used for text printed from now on.
   *
   * @returns {import('./color.js').Color} the current foreground color
   */
  get color() {
    return this._color;
  }

  /**
   * @param {import('./color.js').Color} value foreground for later printing
   * @throws {TypeError} when the value is not a color object with 0-255 channels
   */
  set color(value) {
    if (!isColor(value)) {
      throw new TypeError('color must be a color object { r, g, b, a } with channels 0-255');
    }
    this._color = value;
  }

  /**
   * Background for text printed from now on; null is transparent.
   *
   * @returns {import('./color.js').Color|null} the current background color
   */
  get backgroundColor() {
    return this._backgroundColor;
  }

  /** @returns {import('./color.js').Color} selected background RGBA, even when rendering treats it as transparent */
  get selectedBackgroundColor() {
    return this._selectedBackgroundColor;
  }

  /**
   * A fully transparent color is stored as null, so `isTransparent()` agrees
   * with the getter.
   *
   * @param {import('./color.js').Color|null} value background for later printing
   * @throws {TypeError} when the value is neither a color object nor null
   */
  set backgroundColor(value) {
    if (isTransparent(value)) {
      this._backgroundColor = null;
      this._selectedBackgroundColor = isColor(value) ? value : palette.clear;
    } else if (isColor(value)) {
      this._backgroundColor = value;
      this._selectedBackgroundColor = value;
    } else {
      throw new TypeError('backgroundColor must be a color object or null');
    }
  }

  /**
   * When true, printed text swaps its foreground and background.
   *
   * @returns {boolean} whether inverse video is on
   */
  get inverse() {
    return this._inverse;
  }

  /**
   * @param {boolean} value true for inverse video
   */
  set inverse(value) {
    this._inverse = Boolean(value);
  }

  /**
   * What is typed at the input in progress: a caller that types for a person,
   * as the page's image buttons do, types only at an empty prompt.
   *
   * @returns {string | null} the typed text, or null when no input is in progress
   */
  get typing() {
    return this._input ? this._input.text.join('') : null;
  }

  /**
   * End the input in progress where it stands, as Escape does, keeping what was
   * typed on screen: a read the console was waiting for is stopped by Host+C.
   *
   * @returns {boolean} whether an input was in progress
   */
  cancelInput() {
    if (this._input === null) return false;
    this._finishInput(this._input, null);
    return true;
  }

  /**
   * Cursor column, clamped to the visible grid.
   *
   * @returns {number} the current column
   */
  get column() {
    return this._column;
  }

  /**
   * @param {number} value the column to move to; clamped to the grid
   */
  set column(value) {
    const next = Math.max(0, Math.min(this._cols - 1, Math.trunc(Number(value)) || 0));
    if (next !== this._column) {
      this._column = next;
      this.markDirty();
    }
  }

  /**
   * Cursor row, clamped to the visible grid.
   *
   * @returns {number} the current row
   */
  get row() {
    return this._row;
  }

  /**
   * @param {number} value the row to move to; clamped to the grid
   */
  set row(value) {
    const next = Math.max(this.consoleReservedTop, Math.min(this._rows - 1, Math.trunc(Number(value)) || 0));
    if (next !== this._row) {
      this._row = next;
      this.markDirty();
    }
  }

  /**
   * Scoped restoration preserves a pending wrap at the unchanged row width.
   * @param {number} column saved column
   * @param {number} row saved row
   * @param {boolean} pendingWrap saved one-past-right caret
   */
  restoreConsolePosition(column, row, pendingWrap) {
    this.column = column;
    this.row = row;
    if (pendingWrap) {
      this._column = this._cols;
      this.markDirty();
    }
  }

  /**
   * Whether the cursor is drawn at all.
   *
   * @returns {boolean} whether the cursor is visible
   */
  get cursorVisible() {
    return this._cursorVisible;
  }

  /**
   * Showing the cursor restarts the blink cycle from the current phase.
   *
   * @param {boolean} value true to draw the cursor
   */
  set cursorVisible(value) {
    const next = Boolean(value);
    if (next !== this._cursorVisible) {
      this._cursorVisible = next;
      if (next && this._cursorBlink) this._blinkPhase = this._phase();
      this.markDirty();
    }
  }

  /**
   * Whether a visible cursor blinks, or stays solid.
   *
   * @returns {boolean} whether the cursor blinks
   */
  get cursorBlink() {
    return this._cursorBlink;
  }

  /**
   * Turning the blink on restarts the cycle from the current phase, so the
   * cursor is visible as soon as it appears.
   *
   * @param {boolean} value true to blink
   */
  set cursorBlink(value) {
    const next = Boolean(value);
    if (next === this._cursorBlink) return;
    this._cursorBlink = next;
    if (next) this._blinkPhase = this._phase();
    this.markDirty();
  }

  /**
   * Whether a line editor can open on this layer: `input()` needs a window to
   * listen on, and a layer created without one can only be written to.
   *
   * @returns {boolean} whether `input()` can start
   */
  get canInput() {
    return this._window !== null && typeof this._window.addEventListener === 'function';
  }

  /**
   * True while `input()` is reading a line from the keyboard.
   *
   * @returns {boolean} whether a line editor is open on this layer
   */
  get inputActive() {
    return this._input !== null;
  }

  /**
   * The lines the editor accepted, oldest first. A copy: history is recalled with
   * Up and Down, not edited from outside.
   *
   * @returns {string[]} the remembered lines, up to `historyLimit` of them
   */
  get history() {
    return [...this._history];
  }

  /**
   * Remember an accepted line, dropping the oldest once the ring is full.
   *
   * An empty line is not a command, and repeating the last line does not add a
   * second copy of it: both keep Up useful instead of padding the ring.
   *
   * @param {string} line the line Enter accepted
   * @returns {void}
   */
  _remember(line) {
    if (line === '' || this._history[this._history.length - 1] === line) return;
    this._history.push(line);
    if (this._history.length > this._historyLimit) this._history.shift();
  }

  /**
   * Read one line at the cursor, echoing it into the grid.
   *
    * Printable keys insert at the cursor, and Tab advances to the next
    * configured tab stop (eight columns by default), retaining a single tab in the line; Backspace,
   * Delete, Left, Right, Home and End edit and move it. Up and Down walk the
   * lines this display already accepted — newest first, keeping the half-typed
   * line as a draft and putting it back when the walk returns past the newest.
   * Enter resolves with the line, Escape resolves
   * with null; both leave the typed line on screen and move to the next row,
   * scrolling at the bottom. The line wraps at the right edge; when it needs a
   * row below the last, the page scrolls up under it, as a terminal's does, so
   * a line typed on the bottom row loses nothing. It stops only when its first
   * row has reached the top and the screen is full.
   *
   * Options: `prompt`, `value`, `mask` (a CP437 character drawn instead of the
   * typed text) and `window` (defaults to the window the display was created
   * with). Only one input can be active on a display at a time.
   *
   * @param {TextInputOptions} [options] prompt text, initial value, mask and window
   * @returns {Promise<string|null>} the typed line when Enter is pressed, or null
   *   on Escape, on a resize or when the display is detached; the typed line and
   *   the prompt stay on screen either way
   * @throws {Error} when another input is already in progress, or the window
   *   cannot take a keydown listener
   * @throws {RangeError} when the prompt does not fit between the cursor's
   *   column on the top row and the bottom-right cell
   * @throws {TypeError} when the mask is neither one CP437 character nor null
   */
  input({ prompt = '', value = '', mask = null, window: win, symbols = [], presentation, clipboard = false, byteLimit, notify } = {}) {
    if (this._input) throw new Error('text input is already in progress');
    if (this.consoleInput.mode !== 'line') throw new Error('line input needs line mode');

    const target = win ?? this._window;
    if (!target || typeof target.addEventListener !== 'function') {
      throw new Error('text input needs a window with addEventListener');
    }

    const editable = (/** @type {string} */ char) => char === TAB || isInputChar(char);
    const promptText = [...String(prompt)].filter(editable).join('');
    const promptWidth = layoutChars([...promptText], this._column, this._cols, this._tabWidth).cells.length;
    this.row = this._row;
    const capacity = (this._rows - this.consoleReservedTop) * this._cols - this._column;
    if (promptWidth >= capacity) {
      throw new RangeError(
        `prompt needs ${promptWidth} cells but only ${capacity} fit on the screen`,
      );
    }
    if (mask !== null && !isInputChar(mask)) {
      throw new TypeError('mask must be one CP437 character or null');
    }

    if (byteLimit !== undefined && (!Number.isInteger(byteLimit) || byteLimit < 1 || byteLimit > PROMPT_BYTES))
      throw new RangeError('invalid trusted prompt byte limit');
    const nativeClipboard = clipboard && mask === null && byteLimit !== undefined;
    const limit = nativeClipboard ? byteLimit : capacity - promptWidth;
    const initial = [...String(value)].filter(editable).slice(0, limit);
    /** @type {InputState} */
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
      history: -1,
      draft: '',
      symbols: symbolSnapshot(symbols),
      presentation: mask === null ? presentationSnapshot(presentation) : null,
      syntaxText: null,
      syntaxTokens: [],
      clipboard: nativeClipboard,
      byteLimit: byteLimit ?? null,
      view: 0,
    };
    state.text = this._fitInput(state, initial);
    state.cursor = state.text.length;

    this._input = state;
    const pending = new Promise((resolve) => {
      state.resolve = resolve;
    });
    state.listener = (event) => this._inputKey(state, event);
    this.consoleInput.attach(target);
    this.consoleInput.line = state.listener;
    if (nativeClipboard) this.consoleInput.promptClipboard.open({
      paste: text => this.pastePromptText(text),
      copy: () => this._input === state ? state.text.join('') : null,
      notify,
    });

    this._cursorVisible = true;
    this._drawInput(state);
    return pending;
  }

  /**
   * A blinking cursor keeps the render loop interested; nothing else here animates.
   *
   * @returns {boolean} whether the layer needs frames of its own
   */
  wantsFrame() {
    return this._cursorVisible && this._cursorBlink;
  }

  /**
   * Advance the blink clock. The layer is only marked dirty when the phase
   * flips, so a blinking cursor costs two redraws a second instead of one a
   * frame.
   *
   * @returns {boolean} whether the phase flipped, i.e. whether a redraw is due
   */
  tick() {
    if (!this._cursorVisible || !this._cursorBlink) return false;
    const phase = this._phase();
    if (phase === this._blinkPhase) return false;
    this._blinkPhase = phase;
    this.markDirty();
    return true;
  }

  /**
   * Milliseconds until the blink phase next flips, or none when steady.
   *
   * @returns {number} milliseconds to sleep, or Infinity when the cursor is off
   *   or not blinking
   */
  nextWakeDelay() {
    if (!this._cursorVisible || !this._cursorBlink) return Infinity;
    return BLINK_MS - (this._now() % BLINK_MS);
  }

  /**
   * The blink phase at the current time: 0 is visible, 1 is hidden.
   *
   * @returns {number} 0 or 1
   */
  _phase() {
    return Math.floor(this._now() / BLINK_MS) % 2;
  }

  /**
   * Fit the grid to the page. The backing buffer only grows, so a narrower page
   * hides cells instead of discarding them, and a later wider page shows them
   * again.
   *
   * A nonempty trusted REPL block reflows without completing its reader. Empty
   * prompts reacquire their size-dependent prefix; ordinary line editors retain
   * their existing resize cancellation.
   *
   * @param {import('./page.js').PageLike} page the page to fit
   * @returns {void}
   */
  layout(page) {
    const zoom = page.zoom ?? 1;
    const scaleChanged = !this.dataOnly && this.consoleInput.presentationScale !== zoom;
    const pageChanged = this._pageSize === null ||
      this._pageSize.width !== page.width || this._pageSize.height !== page.height || scaleChanged;
    if (scaleChanged) {
      this.consoleInput.pointer.clear(true);
      this.consoleInput.presentationScale = zoom;
    }
    this._pageSize = { width: page.width, height: page.height };
    const cellWidth = this._atlas?.cellWidth ?? CELL_WIDTH;
    const cellHeight = this._atlas?.cellHeight ?? CELL_HEIGHT;
    if(!this.dataOnly)this.consoleInput.cell = {width:cellWidth,height:cellHeight};
    const cols = Math.max(1, Math.floor(page.width / cellWidth));
    const rows = Math.max(1, Math.floor(page.height / cellHeight));

    if (cols === this._cols && rows === this._rows) {
      if (pageChanged&&!this.dataOnly) this.consoleInput.resize(cols, rows, page.width, page.height);
      return;
    }

    // Only trusted REPL blocks opt into a reflowing viewport.
    const input = this._input?.clipboard && this._input.text.length > 0 ? this._input : null;
    if (input) {
      // A trusted REPL block has its own bounded viewport: preserve its data,
      // cursor/history and native proxy across zoom/fullscreen, not a null reply
      // that the VM could mistake for cancelled input. Erase only its old cells.
      for (let i = 0; i < input.drawn; i++) {
        const cell = this._inputCell(input, i);
        if (!cell) break;
        this._cells[cell.row * this._backingCols + cell.column] = SPACE;
      }
    } else if (this._input) this._finishInput(this._input, null, { newline: false });

    this._cols = cols;
    this._rows = rows;
    this._allocate(Math.max(cols, this._backingCols), Math.max(rows, this._backingRows));
    this._column = Math.min(this._column, cols - 1);
    this._row = Math.max(this.consoleReservedTop, Math.min(this._row, rows - 1));
    if(!this.dataOnly)this.consoleInput.resize(cols, rows, page.width, page.height);
    if (input) {
      input.originColumn = Math.min(input.originColumn, cols - 1);
      input.originRow = Math.max(this.consoleReservedTop, Math.min(input.originRow, rows - 1));
      input.capacity = Math.max(1, (rows - this.consoleReservedTop) * cols);
      input.drawn = 0; input.view = 0;
      this._drawInput(input);
    }
    this.markDirty();
  }

  /** @returns {{ width: number, height: number } | null} the last logical-pixel layout, not a grid-derived estimate */
  get pageSize() {
    return this._pageSize === null ? null : { ...this._pageSize };
  }

  /**
    * Write text at the cursor. `\n` starts a new line, `\r` returns to column 0,
    * and `\t` fills spaces to the next configured stop (or the row edge).
    * Every other byte is drawn as its CP437 glyph, including 0x01-0x1F, which
   * the code page maps to symbols.
   *
   * While a prompt is being read, the text goes *above* it: the prompt line is
   * taken off the grid, the text is written where it was, and the prompt and the
   * typed line are drawn again below. Output from outside — an answer to a key
   * that opened a dialog, a program writing to the console — therefore lands on a
   * line of its own, and what the user typed is still there, still editable.
   *
   * @param {string} [value=''] text to write; anything above 0xFF becomes '?'
   * @returns {this} the display, for chaining
   */
  print(value = '') {
    const text = String(value);
    const state = this._input;
    const prefix = state && text !== '' ? this._takeUpForOutput(state) : null;

    for (const char of text) {
      const code = char.codePointAt(0) ?? 0;
      if (code === NEWLINE) {
        this._column = 0;
        this._newline();
      } else if (code === CARRIAGE_RETURN) {
        this._column = 0;
      } else if (char === TAB) {
        if (this._column >= this._cols) {
          this._column = 0;
          this._newline();
        }
        const width = tabPadding(this._column, this._cols, this._tabWidth);
        for (let i = 0; i < width; i += 1) this._write(SPACE);
      } else {
        this._write(code > LAST_GLYPH ? QUESTION_MARK : code);
      }
    }

    if (state && prefix) this._restoreInput(state, prefix);
    return this;
  }

  /**
   * Take the prompt line off the grid and put the caret at the start of the row it
   * was on, so output is written where it can be read.
   *
   * The cells in front of the editor's own prompt are kept as well: a kernel that
   * prints `> ` itself and then reads a line owns those cells, and the line has to
   * keep its marker when it moves.
   *
   * @param {InputState} state the open line editor
   * @returns {KeptCells} what was in front of the prompt
   */
  _takeUpForOutput(state) {
    const row = state.originRow * this._backingCols;
    const width = Math.max(0, Math.min(state.originColumn, this._cols));
    const cells = new Uint8Array(width);
    /** @type {import('./color.js').Color[]} */
    const fg = [];
    /** @type {(import('./color.js').Color|null)[]} */
    const bg = [];
    for (let column = 0; column < width; column += 1) {
      cells[column] = this._cells[row + column] ?? SPACE;
      fg.push(this._fg[row + column] ?? this._color);
      bg.push(this._bg[row + column] ?? null);
    }

    for (let column = 0; column < width; column += 1) {
      this._cells[row + column] = SPACE;
      this._fg[row + column] = this._color;
      this._bg[row + column] = this._backgroundColor;
    }
    for (let index = 0; index < state.drawn; index += 1) {
      const cell = this._inputCell(state, index);
      if (!cell) break;
      const at = cell.row * this._backingCols + cell.column;
      this._cells[at] = SPACE;
      this._fg[at] = this._color;
      this._bg[at] = this._backgroundColor;
    }

    this._row = state.originRow;
    this._column = 0;
    return { cells, fg, bg };
  }

  /**
   * Draw the prompt and the typed line again where the output left the caret.
   *
   * The editor's origin moves with them, so the next key repaints the line in its
   * new place instead of over the output, and any cells that were in front of the
   * prompt go back in front of it.
   *
   * @param {InputState} state the open line editor
   * @param {KeptCells} prefix what was in front of the prompt
   * @returns {void}
   */
  _restoreInput(state, prefix) {
    const row = this._row * this._backingCols;
    const start = this._column;
    for (let index = 0; index < prefix.cells.length; index += 1) {
      const column = start + index;
      if (column >= this._cols) break;
      this._cells[row + column] = prefix.cells[index] ?? SPACE;
      this._fg[row + column] = prefix.fg[index] ?? this._color;
      this._bg[row + column] = prefix.bg[index] ?? null;
    }

    state.originRow = this._row;
    state.originColumn = Math.min(start + prefix.cells.length, this._cols);
    state.drawn = 0;
    this._drawInput(state);
  }

  /**
   * The glyph in one visible cell.
   *
   * @param {number} column column within the visible grid
   * @param {number} [row] row within the visible grid; defaults to the cursor row
   * @returns {string} the cell's character
   * @throws {RangeError} when the cell is outside the visible grid
   */
  cell(column, row = this._row) {
    return String.fromCharCode(this._cells[this._indexFor(column, row)] ?? SPACE);
  }

  /**
   * Set one visible cell's glyph, keeping its colors.
   *
   * @param {number} column column within the visible grid
   * @param {number} row row within the visible grid
   * @param {string|number} char a character, or a CP437 code 0-255
   * @returns {this} the display, for chaining
   * @throws {RangeError} when the cell is outside the visible grid
   */
  setCell(column, row, char) {
    const code = typeof char === 'number' ? char : String(char ?? ' ').codePointAt(0);
    this._cells[this._indexFor(column, row)] = Math.min(LAST_GLYPH, Math.max(0, code ?? SPACE));
    this.markDirty();
    return this;
  }

  /**
   * Set one visible cell's foreground and background; null background is
   * transparent.
   *
   * @param {number} column column within the visible grid
   * @param {number} row row within the visible grid
   * @param {import('./color.js').Color} foreground glyph color
   * @param {import('./color.js').Color|null} [background=null] cell background
   * @returns {this} the display, for chaining
   * @throws {TypeError} when either color is not a color object (or null)
   * @throws {RangeError} when the cell is outside the visible grid
   */
  setCellColor(column, row, foreground, background = null) {
    if (!isColor(foreground)) {
      throw new TypeError('foreground must be a color object { r, g, b, a } with channels 0-255');
    }
    if (!isTransparent(background) && !isColor(background)) {
      throw new TypeError('background must be a color object or null');
    }
    const index = this._indexFor(column, row);
    this._fg[index] = foreground;
    this._bg[index] = isTransparent(background) ? null : background;
    this.markDirty();
    return this;
  }

  /**
   * One visible cell's colors.
   *
   * @param {number} column column within the visible grid
   * @param {number} [row] row within the visible grid; defaults to the cursor row
   * @returns {{ fg: import('./color.js').Color, bg: import('./color.js').Color|null }}
   *   the cell's foreground and background (null when transparent)
   * @throws {RangeError} when the cell is outside the visible grid
   */
  getCellColor(column, row = this._row) {
    const index = this._indexFor(column, row);
    return { fg: this._fg[index] ?? this._color, bg: this._bg[index] ?? null };
  }

  /**
   * Scroll the visible rows up, blanking the rows that come into view at the
   * bottom. The cursor row follows the text up.
   *
   * @param {number} [lines=1] rows to scroll; clamped to the visible height
   * @returns {this} the display, for chaining
   */
  scrollUp(lines = 1) {
    const count = Math.min(this._rows - this.consoleReservedTop, Math.max(0, Math.floor(lines)));
    if (count === 0) return this;

    this._shiftRows(-count);
    this._row = Math.max(this.consoleReservedTop, this._row - count);
    this.markDirty();
    return this;
  }

  /**
   * Literal console cell colors, including the RGB of an alpha-zero background.
   * @param {number} column visible column
   * @param {number} row visible row
   * @param {number} glyph CP437 byte
   * @param {import('./color.js').Color} foreground literal foreground
   * @param {import('./color.js').Color} background literal background
   */
  setConsoleCell(column, row, glyph, foreground, background) {
    const at = this._indexFor(column, row);
    this._cells[at] = glyph;
    this._fg[at] = foreground;
    this._bg[at] = background;
    this.markDirty();
  }

  /**
   * Signed scrolling of visible cells only, with overlap-safe copying.
   * @param {number} lines positive moves up, negative down
   */
  consoleScroll(lines) {
    const top = this.consoleReservedTop;
    const count = Math.min(this._rows - top, Math.abs(lines));
    if (count === 0) return;
    const offset = lines > 0 ? -count : count;
    const fg = this._inverse ? this._backgroundColor ?? palette.black : this._color;
    const bg = this._inverse ? this._color : this._selectedBackgroundColor;
    for (let i = 0; i < this._rows - top; i += 1) {
      const y = offset < 0 ? top + i : this._rows - 1 - i;
      const source = y - offset;
      for (let x = 0; x < this._cols; x += 1) {
        const to = y * this._backingCols + x;
        const from = source * this._backingCols + x;
        const kept = source >= top && source < this._rows;
        this._cells[to] = kept ? this._cells[from] ?? SPACE : SPACE;
        this._fg[to] = kept ? this._fg[from] ?? fg : fg;
        this._bg[to] = kept ? this._bg[from] ?? null : bg;
      }
    }
    this._row = Math.max(top, Math.min(this._rows - 1, this._row + offset));
    this.markDirty();
  }

  /**
   * Blank the visible grid with the current colors and move the cursor home.
   *
   * @returns {this} the display, for chaining
   */
  clear() {
    const start = this.consoleReservedTop * this._backingCols;
    this._cells.fill(SPACE, start);
    this._fg.fill(this._inverse ? this._backgroundColor ?? palette.black : this._color, start);
    this._bg.fill(this._inverse ? this._color : this._backgroundColor, start);
    this._column = 0;
    this._row = this.consoleReservedTop;
    this.markDirty();
    return this;
  }

  /**
   * Draw the visible cells and cursor. Nontransparent backgrounds are filled
   * in equal-RGBA horizontal runs; glyphs come from a value-keyed tinted atlas,
   * `_tinted`, so a solidly colored page blits one image.
   *
   * @param {CanvasRenderingContext2D} ctx the page's context, already scaled to device pixels
   * @param {import('./page.js').PageLike} _page the current page (the layer is already laid out)
   * @returns {void}
   */
  render(ctx, _page) {
    const atlas = this._atlas;
    if (!atlas) return;

    const { cellWidth, cellHeight, columns } = atlas;
    const cursorOn = this._cursorVisible && (!this._cursorBlink || this._blinkPhase === 0);

    for (let row = 0; row < this._rows; row += 1) {
      const offset = row * this._backingCols;
      // Transparent source-over backgrounds do nothing. Equal adjacent RGBA
      // backgrounds are a single run, independent of their object identities.
      for (let col = 0; col < this._cols;) {
        const background = this._bg[offset + col];
        if (!background || background.a === 0) { col += 1; continue; }
        let end = col + 1;
        while (end < this._cols) {
          const next = this._bg[offset + end];
          if (!next || next.r !== background.r || next.g !== background.g ||
              next.b !== background.b || next.a !== background.a) break;
          end += 1;
        }
        ctx.fillStyle = toCss(background);
        ctx.fillRect(col * cellWidth, row * cellHeight, (end - col) * cellWidth, cellHeight);
        col = end;
      }
      for (let col = 0; col < this._cols; col += 1) {
        const index = offset + col;
        const glyph = this._cells[index] ?? SPACE;
        const x = col * cellWidth;
        const y = row * cellHeight;

        if (glyph === SPACE) continue;

        const image = this._tintedAtlas(this._fg[index] ?? null) ?? atlas.image;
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

  /**
     * A copy of the atlas in one RGBA value, shared by equal color objects: draw the
   * white glyphs, then keep only the ink (`source-in`) and repaint it.
   *
   * @param {import('./color.js').Color|null} color foreground to tint with
   * @returns {HTMLCanvasElement|OffscreenCanvas|null} the tinted copy, or null
   *   when there is no color, no atlas, or no canvas to draw into
   */
  _tintedAtlas(color) {
    if (!color) return null;
    const key = (color.r << 24) | (color.g << 16) | (color.b << 8) | color.a;
    const cached = this._tinted.get(key);
    if (cached) return cached;

    const atlas = this._atlas;
    if (!atlas) return null;
    if(atlas.width*atlas.height>4194304)throw new Error('text atlas conversion quota');
    if(this._tinted.size>=32||(this._tinted.size+1)*atlas.width*atlas.height>4194304)this.clearAssets();

    const canvas = this._createCanvas(atlas.width, atlas.height);
    if (!canvas) return null;
    if(typeof canvas.getContext!=='function'){canvas.width=canvas.height=0;return null;}
    let ctx;
    try{ctx=canvas.getContext('2d');}catch(error){canvas.width=canvas.height=0;throw error;}
    if (!ctx) {canvas.width=canvas.height=0;return null;}

    try {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(atlas.image, 0, 0);
      ctx.globalCompositeOperation = 'source-in';
      ctx.fillStyle = toCss(color);
      ctx.fillRect(0, 0, atlas.width, atlas.height);
      ctx.globalCompositeOperation = 'source-over';
    } catch(error){canvas.width=canvas.height=0;throw error;}

    this._tinted.set(key, canvas);
    return canvas;
  }

  /** Bounded transient tint surfaces, never session or off-screen source authority. */
  clearAssets(){
    for(const canvas of this._tinted.values())canvas.width=canvas.height=0;
    this._tinted.clear();
  }

  /**
   * Store one glyph at the cursor and advance it, wrapping and scrolling as
   * needed. Inverse video swaps the two colors here, so cells keep the pair
   * they were printed with.
   *
   * @param {number} code a CP437 code, 0x00-0xFF
   * @returns {void}
   */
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

  /**
   * Move to the start of the next row, scrolling up at the bottom.
   *
   * @returns {void}
   */
  _newline() {
    this._row += 1;
    if (this._row >= this._rows) {
      this._shiftRows(-1);
      this._row = this._rows - 1;
    }
    this.markDirty();
  }

  /**
   * Repaint the prompt and the typed line from the cursor's origin, clearing any
   * cells the line no longer covers.
   *
   * @param {InputState} state the open line editor
   * @returns {void}
   */
  _drawInput(state) {
    const { cells: chars, offsets } = this._inputLayout(state);
    // The cell after the last character, where the cursor rests, must be on
    // screen too, unless the line fills the screen.
    this._scrollForInput(state, Math.min(chars.length, state.capacity - 1));
    if (state.clipboard) {
      if (chars.length <= state.capacity) state.view = 0;
      const cursor = offsets[state.prompt.length + state.cursor] ?? 0;
      if (cursor < state.view) state.view = Math.floor(cursor / this._cols) * this._cols;
      if (cursor >= state.view + state.capacity)
        state.view = Math.min(cursor, Math.ceil((cursor - state.capacity + 1) / this._cols) * this._cols);
    }

    let foreground = this._color;
    let background = this._backgroundColor;
    if (this._inverse) {
      const swapped = background ?? palette.black;
      background = foreground;
      foreground = swapped;
    }

    const visible = Math.min(state.capacity, Math.max(0, chars.length - state.view));
    const total = Math.max(state.drawn, visible);
    const settings = state.presentation;
    if (settings?.syntax && settings.prefix !== null) {
      const text = state.text.join('');
      if (text !== state.syntaxText) {
        state.syntaxTokens = updateSyntaxTokens(state.text, settings.prefix, state.syntaxText, state.syntaxTokens);
        state.syntaxText = text;
      }
    }
    // Map scalar spans through the existing tab/wrap layout. Never select a
    // stream color or alter the raw glyphs (including literal tab padding).
    let tokenIndex = 0;
    const spans = settings?.syntax && settings.prefix !== null ? state.syntaxTokens : [];
    for (let index = 0; index < total; index += 1) {
      const cell = this._inputCell(state, index);
      if (!cell) break;
      const at = cell.row * this._backingCols + cell.column;
      const sourceIndex = index + state.view;
      const char = chars[sourceIndex];
      this._cells[at] = char === undefined ? SPACE : glyphCode(char);
      while (tokenIndex < spans.length &&
          (offsets[state.prompt.length + /** @type {import('../input/editor-tokens.js').Token} */ (spans[tokenIndex]).end] ?? 0) <= sourceIndex) tokenIndex++;
      const token = spans[tokenIndex];
      const styled = token && sourceIndex < chars.length &&
        sourceIndex >= (offsets[state.prompt.length + token.start] ?? Infinity);
      this._fg[at] = styled && settings ? presentationColor(settings, token.kind, background) ?? foreground : foreground;
      this._bg[at] = background;
    }
    state.drawn = visible;

    this._placeInputCursor(state);
    if (state.clipboard) this.consoleInput.promptClipboard.clear();
    this.markDirty();
  }

  /**
   * @param {InputState} state editor
   * @param {string[]} [text] logical text, or a proposed edit
   * @returns {{ cells: string[], offsets: number[] }} visual layout
   */
  _inputLayout(state, text = state.text) {
    return layoutChars([...state.prompt, ...text.map((char) => state.mask ?? char)], state.originColumn, this._cols, this._tabWidth);
  }

  /** @param {InputState} state editor @param {string[]} chars recalled or initial text @returns {string[]} the longest prefix that fits */
  _fitInput(state, chars) {
    if (state.clipboard) return this._validPromptEdit(state, chars) ? chars.slice() : [];
    const { offsets } = this._inputLayout(state, chars);
    let length = chars.length;
    while (length > 0 && (offsets[state.prompt.length + length] ?? Infinity) > state.capacity) length -= 1;
    return chars.slice(0, length);
  }

  /** @param {InputState} state editor @param {string} char inserted character @returns {boolean} whether the entire proposed edit fits */
  _insertInput(state, char) {
    if (state.text.length >= state.limit) return false;
    const text = [...state.text];
    text.splice(state.cursor, 0, char);
    if (state.clipboard ? !this._validPromptEdit(state, text) : this._inputLayout(state, text).cells.length > state.capacity) return false;
    if (state.byteLimit !== null && new TextEncoder().encode(text.join('')).length > state.byteLimit) return false;
    state.text = text;
    state.cursor += 1;
    return true;
  }

  /** Validate without constructing an unbounded newline-padding layout.
   * @param {InputState} state @param {string[]} chars */
  _validPromptEdit(state, chars) {
    try { promptText(chars.join(''), state.byteLimit ?? PROMPT_BYTES); } catch { return false; }
    let cells = 0;
    for (const char of [...state.prompt, ...chars]) {
      const column = (state.originColumn + cells) % this._cols;
      cells += char === '\n' ? this._cols - column : char === TAB ? tabPadding(column, this._cols, this._tabWidth) : 1;
      if (cells > PROMPT_CELLS) return false;
    }
    return true;
  }

  /** One staged native paste. No submission, key injection or app-input queue.
   * @param {string} text @returns {string} visible native status */
  pastePromptText(text) {
    const state = this._input;
    if (!state?.clipboard || this.consoleInput.selection !== 0 || !this.consoleInput.appFocused)
      throw new Error('Paste refused: a trusted REPL prompt must own input.');
    const value = promptText(text, state.byteLimit ?? PROMPT_BYTES);
    const chars = [...state.text.slice(0, state.cursor), ...value, ...state.text.slice(state.cursor)];
    if (!this._validPromptEdit(state, chars))
      throw new Error('Paste refused: complete input exceeds the byte or visual limit; input unchanged.');
    state.text = chars; state.cursor += [...value].length; state.history = -1;
    this._drawInput(state);
    return 'Pasted into REPL. Enter executes; Shift+Enter adds a line; Escape cancels.';
  }

  /**
   * Scroll the page up until the line's nth cell is on screen, moving the
   * editor's origin up with the text. The page never scrolls back down when the
   * line shrinks, as a terminal's does not.
   *
   * @param {InputState} state the open line editor
   * @param {number} index offset from the prompt's first cell; below capacity
   * @returns {void}
   */
  _scrollForInput(state, index) {
    const row = Math.floor((state.originColumn + index) / this._cols) + state.originRow;
    const over = Math.min(row - (this._rows - 1), state.originRow - this.consoleReservedTop);
    if (over <= 0) return;
    this._shiftRows(-over);
    state.originRow -= over;
    this._row = Math.max(this.consoleReservedTop, this._row - over);
    this.markDirty();
  }

  /**
   * Where the nth cell of the edited line sits, counted from the editor's origin
   * and wrapping row by row.
   *
   * @param {InputState} state the open line editor
   * @param {number} index offset from the prompt's first cell
   * @returns {{ column: number, row: number }|null} the cell, or null when the
   *   index would pass the bottom-right cell of the grid
   */
  _inputCell(state, index) {
    const absolute = state.originRow * this._cols + state.originColumn + index;
    if (absolute < this.consoleReservedTop * this._cols || absolute >= this._rows * this._cols) return null;
    return { column: absolute % this._cols, row: Math.floor(absolute / this._cols) };
  }

  /**
   * Move the cursor to the insertion point, stopping at the last cell the line
   * can reach instead of scrolling the page mid-edit.
   *
   * @param {InputState} state the open line editor
   * @returns {void}
   */
  _placeInputCursor(state) {
    const { offsets } = this._inputLayout(state);
    const index = Math.min(Math.max(0,(offsets[state.prompt.length + state.cursor] ?? 0) - state.view), state.capacity - 1);
    const cell = this._inputCell(state, index);
    if (!cell) return;
    this._column = cell.column;
    this._row = cell.row;
  }

  /**
   * Handle one keydown while the line editor is open: Enter and Escape finish
   * it, the editing keys move and change the text, and a printable character or
   * Tab inserts at the cursor until the line is full. Tab is the editor's so the
   * browser does not move the focus to the page's buttons instead, and it is
    * displayed with the same tab stops as output. Keys the editor does not use are
   * left alone, so the page still sees them.
   *
   * @param {InputState} state the open line editor
   * @param {KeyboardEvent} event the keydown event
   * @returns {void}
   */
  _inputKey(state, event) {
    if (this._input !== state || event.isComposing) return;
    if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        state.cursor = tokenCursor(state.text, state.cursor, event.key === 'ArrowLeft' ? -1 : 1);
      } else if (event.key === ' ' && state.symbols.length !== 0 && state.mask === null) {
        const result = completeSymbol(state.text, state.cursor, state.symbols);
        // Completion is atomic: it must not truncate the rest of the input.
        if (result && result.text.every(char => char === TAB || isInputChar(char)) &&
            this._fitInput(state, result.text).length === result.text.length) {
          state.text = result.text;
          state.cursor = result.cursor;
        }
      } else return;
      event.preventDefault?.();
      this._drawInput(state);
      return;
    }
    if (event.ctrlKey || event.metaKey) return;

    const { key } = event;
    let handled = true;
    let changed = false;

    switch (key) {
      case 'Enter':
        event.preventDefault?.();
        if (state.clipboard && event.shiftKey) {
          if (this._insertInput(state, '\n')) this._drawInput(state);
          return;
        }
        this._remember(state.text.join(''));
        this._finishInput(state, state.text.join(''));
        return;
      case 'Escape':
        event.preventDefault?.();
        this._finishInput(state, null);
        return;
      case 'Tab':
        // The console keeps the focus: the tab goes into the line, not to the
        // next control on the page.
        changed = this._insertInput(state, TAB);
        break;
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
      case 'ArrowUp':
        changed = this._recall(state, 1);
        break;
      case 'ArrowDown':
        changed = this._recall(state, -1);
        break;
      default:
        if (isInputChar(key)) {
          changed = this._insertInput(state, key);
        } else {
          handled = false;
        }
        break;
    }

    if (handled) event.preventDefault?.();
    if (changed) this._drawInput(state);
  }

  /**
   * Walk the history by one step and put the line it finds in the editor.
   *
   * Index -1 is the line being typed: stepping up from it saves that line as the
   * draft and shows the newest remembered one, and stepping down past the newest
   * puts the draft back. Recalling never changes the ring — a recalled line is a
   * copy, edited or not, until Enter accepts it as a new line.
   *
   * @param {InputState} state the open line editor
   * @param {number} step 1 for older, -1 for newer
   * @returns {boolean} whether the line changed
   */
  _recall(state, step) {
    const size = this._history.length;
    if (size === 0) return false;

    const next = state.history + step;
    if (next < -1 || next >= size) return false;
    if (state.history === -1) state.draft = state.text.join('').slice(0, state.limit);

    const line = next === -1 ? state.draft : (this._history[size - 1 - next] ?? '');
    const chars = this._fitInput(state, state.clipboard ? [...line] : [...line].filter((char) => char === TAB || isInputChar(char)).slice(0, state.limit));
    state.text = chars;
    state.cursor = chars.length;
    state.history = next;
    return true;
  }

  /**
   * Close the editor, restore the cursor, settle the promise and move past the
   * line.
   *
   * @param {InputState} state the line editor to close; ignored when it is not
   *   the one this display is running
   * @param {string|null} result the typed line, or null for a cancel
   * @param {object} [options] how to leave the grid
   * @param {boolean} [options.newline=true] move to the next row (true) or back
   *   to where the prompt started (false)
   * @returns {void}
   */
  _finishInput(state, result, { newline = true } = {}) {
    if (this._input !== state) return;
    this._input = null;
    if (state.clipboard) this.consoleInput.promptClipboard.close();
    if (this.consoleInput.line === state.listener) this.consoleInput.line = null;
    this._cursorVisible = state.wasVisible;

    if (newline) {
      const end =
        state.originRow * this._cols +
        state.originColumn +
        Math.max(0,Math.min(this._inputLayout(state).cells.length - state.view, state.capacity));
      this._row = Math.min(this._rows - 1, Math.floor(end / this._cols));
      this._column = 0;
      this._newline();
    } else {
      this._row = state.originRow;
      this._column = state.originColumn;
    }

    this.markDirty();
    state.resolve?.(result);
  }

  /** Private host submission after a semantic top-level lifecycle gate.
   * No synthetic key reaches the owner and no partial line is replaced.
   * @param {string} line complete command */
  submitHostLine(line) {
    const state = this._input;
    const chars = Array.from(line);
    if (state === null || this.consoleInput.selection !== 0 || state.text.length !== 0)
      throw new Error('busy: return to an empty top-level prompt');
    if (chars.length > state.limit || !chars.every(char => char === TAB || isInputChar(char)) ||
        this._fitInput(state, chars).length !== chars.length)
      throw new Error('the command does not fit the prompt');
    state.text = chars;
    state.cursor = chars.length;
    this._drawInput(state);
    this._remember(line);
    this._finishInput(state, line);
  }

  /**
   * Put a line at an empty prompt for a person to read, edit and enter, or
   * not: what another app shared waits for Enter (src/os/arrivals.js). Unlike
   * {@link submitHostLine} it finishes nothing, so the line is the person's.
   *
   * @param {string} line the line
   * @returns {void}
   * @throws {Error} when the prompt is not empty, or the line does not fit it
   */
  offerHostLine(line) {
    const state = this._input;
    const chars = Array.from(line);
    if (state === null || this.consoleInput.selection !== 0 || state.text.length !== 0)
      throw new Error('busy: return to an empty top-level prompt');
    if (!this.fitsHostLine(line)) throw new Error('the line does not fit the prompt');
    state.text = chars;
    state.cursor = chars.length;
    this._drawInput(state);
    this.markDirty();
  }

  /**
   * Whether a line could be put at the prompt in progress as it is.
   *
   * @param {string} line the line
   * @returns {boolean} whether it fits: no line breaks, and room for it
   */
  fitsHostLine(line) {
    const state = this._input;
    const chars = Array.from(line);
    return (
      state !== null &&
      chars.length <= state.limit &&
      chars.every((char) => char === TAB || isInputChar(char)) &&
      this._fitInput(state, chars).length === chars.length
    );
  }

  /**
   * Detaching cancels an open line editor, so its promise never hangs.
   *
   * @returns {void}
   */
  _detach() {
    if (this._input) this._finishInput(this._input, null, { newline: false });
    if(!this.dataOnly)this.consoleInput.dispose();
    super._detach();
  }

  /**
   * Shift the visible rows up (negative) without touching the rest of the
   * buffer, then blank the row that scrolled into view.
   *
   * @param {number} offset rows to shift by; normally -1
   * @returns {void}
   */
  _shiftRows(offset) {
    const width = this._backingCols;
    const top = this.consoleReservedTop;
    const count = Math.min(this._rows - top, Math.abs(offset));
    for (let i = 0; i < this._rows - top; i += 1) {
      const target = offset < 0 ? top + i : this._rows - 1 - i;
      const y = target - offset;
      if (y < top || y >= this._rows) continue;
      const from = y * width;
      const to = target * width;
      this._cells.copyWithin(to, from, from + width);
      for (let x = 0; x < width; x += 1) {
        this._fg[to + x] = this._fg[from + x] ?? this._color;
        this._bg[to + x] = this._bg[from + x] ?? null;
      }
    }

    const blankStart = (offset < 0 ? this._rows - count : top) * width;
    const blankEnd = blankStart + count * width;
    this._cells.fill(SPACE, blankStart, blankEnd);
    this._fg.fill(this._color, blankStart, blankEnd);
    this._bg.fill(this._backgroundColor, blankStart, blankEnd);
  }

  /**
   * The backing-buffer index of a visible cell.
   *
   * @param {number} column column within the visible grid
   * @param {number} row row within the visible grid
   * @returns {number} index into `_cells`, `_fg` and `_bg`
   * @throws {RangeError} when the cell is outside the visible grid
   */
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

  /**
   * Size the backing buffers, keeping the overlapping top-left corner of what
   * was already there. Only ever called with sizes at least as large as the
   * current ones, so a shrink never discards cells.
   *
   * @param {number} cols backing columns
   * @param {number} rows backing rows
   * @returns {void}
   */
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
import { promptText, PROMPT_BYTES, PROMPT_CELLS } from '../input/prompt-clipboard.js';
