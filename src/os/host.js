/**
 * The host side of the syscall boundary.
 *
 * A kernel does not call the display, the clock or the loader directly. It
 * writes its arguments into linear memory and calls a number. `Host` is the only
 * object that turns those numbers into effects, which is exactly the surface a
 * WASM kernel's imports will be linked against: one `syscall` function, integer
 * arguments, integer results.
 */

import { READ_LINE, SYSCALL } from './abi.js';

/**
 * The output device a machine writes to. `TextDisplay` satisfies it as it
 * stands, and a check can pass a recorder instead.
 *
 * @typedef {object} Terminal
 * @property {(text: string) => void} print append text, honouring newlines and scrolling
 * @property {() => void} clear blank the console
 */

/**
 * A terminal that can also read a line: the console's text layer satisfies it as
 * it stands. `canInput` is false for a layer with no window to listen on, which
 * is how a headless terminal says it has no keyboard.
 *
 * @typedef {object} LineConsole
 * @property {boolean} canInput whether a line editor can open
 * @property {number} column caret column; setting it places the editor
 * @property {number} row caret row; setting it places the editor
 * @property {number} [cols] columns in the grid, when the console reports them
 * @property {number} [rows] rows in the grid, when the console reports them
 * @property {(options?: { prompt?: string }) => Promise<string | null>} input read one line at the caret
 */

/**
 * Whether the line editor can open at the caret.
 *
 * A prompt printed at the very last cell leaves no room for the caret, so the
 * editor would have nowhere to start. Only a console that reports its grid can
 * say; one that does not is taken at its word.
 *
 * @param {LineConsole} console the console the editor would open on
 * @returns {boolean} whether there is a cell to open on
 */
function hasRoomAtCaret(console) {
  const { cols, rows } = console;
  if (typeof cols !== 'number' || typeof rows !== 'number') return true;
  return (rows - console.row) * cols - console.column >= 1;
}

/**
 * The screen the core presents through: a grid the kernel paints into its own
 * memory and hands over. `TextScreen` in `src/core/screen.js` satisfies it.
 *
 * @typedef {object} Screen
 * @property {number} cols the grid's columns
 * @property {number} rows the grid's rows
 * @property {(memory: import('./memory.js').Memory, chars: number, attrs: number) => number} present copy the kernel's text planes
 */

/**
 * The kernel's window onto the machine: its memory, its console and the numbers
 * it may ask for.
 */
export class Host {
  /**
   * @param {object} options what the host is wired to
   * @param {import('./memory.js').Memory} options.memory the machine's linear memory
   * @param {Terminal} options.terminal where `write` and `clear` go
   * @param {Screen | null} [options.screen] the grid the kernel presents through
   * @param {() => number} [options.now] clock in milliseconds, used by `timeMs`
   * @throws {TypeError} when the terminal cannot print
   */
  constructor({ memory, terminal, screen = null, now = () => performance.now() }) {
    if (!terminal || typeof terminal.print !== 'function') {
      throw new TypeError('a host needs a terminal with print(text)');
    }
    this._memory = memory;
    this._terminal = terminal;
    this._screen = screen;
    this._now = now;
    this._bootedAt = now();
    this._halted = false;
    /** @type {number | null} */
    this._exitCode = null;
    /**
     * The line being read: `line` is undefined while the user is still typing,
     * null when the editor cancelled, and the line once it is ready.
     *
     * @type {{ buffer: number, capacity: number, line: string | null | undefined } | null}
     */
    this._read = null;
  }

  /** @returns {import('./memory.js').Memory} the machine's linear memory */
  get memory() {
    return this._memory;
  }

  /** @returns {boolean} whether the kernel has halted the machine */
  get halted() {
    return this._halted;
  }

  /** @returns {number | null} the exit code, or null while the machine runs */
  get exitCode() {
    return this._exitCode;
  }

  /**
   * Dispatch one syscall: the kernel's whole interface to the outside world.
   *
   * @param {number} number the syscall number, from `SYSCALL`
   * @param {number} [first=0] the first argument: status for `exit`, address for `write`
   * @param {number} [second=0] the second argument: length for `write`
   * @param {number} [third=0] the third argument: the packed origin for `read_line`
   * @returns {number} the call's result: bytes written, milliseconds, a line's
   *   length, a `READ_LINE` code, or 0
   * @throws {Error} when the machine has already halted
   * @throws {RangeError} when the number is not a syscall this ABI defines
   */
  syscall(number, first = 0, second = 0, third = 0) {
    if (this._halted) {
      throw new Error(`syscall ${number} after the machine halted with ${String(this._exitCode)}`);
    }

    switch (number) {
      case SYSCALL.exit:
        this._halted = true;
        this._exitCode = Math.trunc(first);
        return 0;
      case SYSCALL.write:
        return this._write(first, second);
      case SYSCALL.timeMs:
        return Math.round(this._now() - this._bootedAt);
      case SYSCALL.clear:
        this._terminal.clear();
        return 0;
      case SYSCALL.consoleSize: {
        const screen = this._requireScreen('console_size');
        return screen.cols | (screen.rows << 16);
      }
      case SYSCALL.present: {
        const screen = this._requireScreen('present');
        screen.present(this._memory, first, second);
        return 0;
      }
      case SYSCALL.read_line:
        return this._readLine(first, second, third);
      case SYSCALL.write_cells:
        return this._writeCells(first, second);
      default:
        throw new RangeError(`unknown syscall ${number}`);
    }
  }

  /**
   * The screen, or a clear refusal: a machine without a screen can run a kernel
   * that prints, but not one that paints.
   *
   * @param {string} name the syscall asking
   * @returns {Screen} the machine's screen
   * @throws {Error} when the machine has no screen
   */
  _requireScreen(name) {
    if (!this._screen) throw new Error(`syscall ${name} needs a machine with a screen`);
    return this._screen;
  }

  /**
   * Poll the console's line editor for one completed line.
   *
   * The first call puts the editor at `origin` and starts reading; every call
   * until the user presses Enter answers 0, so a kernel polls it once a tick and
   * paints nothing in the meantime (a repaint would erase the echoed line).
   *
   * A completed line is written into the kernel's own memory as bytes, one cell
   * of CP437 per character, exactly the codes the console drew: the bytes are
   * plane data, not UTF-8 text, so a kernel copies them onto its characters
   * plane instead of decoding them.
   *
   * @param {number} buffer byte offset the line is written at
   * @param {number} capacity how many bytes fit there; a longer line is cut
   * @param {number} origin packed caret cell: column in the low 16 bits, row in the high, or
   *   `CARET_ORIGIN` for wherever the console's caret already is
   * @returns {number} a positive byte count for a line, `READ_LINE.waiting` while
   *   nothing is complete, `READ_LINE.unavailable` without a line editor, or
   *   `READ_LINE.empty` for a cancelled or zero-length line
   * @throws {RangeError} when the buffer is outside memory or capacity is below one
   */
  _readLine(buffer, capacity, origin) {
    const size = Math.trunc(capacity);
    if (!Number.isFinite(size) || size < 1) {
      throw new RangeError(`read_line needs a buffer of at least one byte, got ${String(capacity)}`);
    }

    const console = this._lineEditor();
    if (!console) return READ_LINE.unavailable;

    if (this._read === null) {
      this._memory.readU8(buffer);
      this._memory.readU8(buffer + size - 1);

      if (origin < 0) {
        // The console's own caret, which is where a kernel that only prints has
        // left its prompt. A caret with no cell after it cannot open an editor:
        // answer "not yet" and let the next poll try again, so a very narrow
        // grid degrades instead of throwing.
        if (!hasRoomAtCaret(console)) return READ_LINE.waiting;
      } else {
        console.column = origin & 0xffff;
        console.row = (origin >>> 16) & 0xffff;
      }

      /** @type {{ buffer: number, capacity: number, line: string | null | undefined }} */
      const read = { buffer, capacity: size, line: undefined };
      this._read = read;
      console.input().then((line) => {
        read.line = line;
      });
      return READ_LINE.waiting;
    }

    const read = this._read;
    if (read.line === undefined) return READ_LINE.waiting;

    this._read = null;
    if (read.line === null || read.line.length === 0) return READ_LINE.empty;

    const count = Math.min(read.line.length, read.capacity);
    for (let index = 0; index < count; index += 1) {
      this._memory.writeU8(read.buffer + index, read.line.charCodeAt(index) & 0xff);
    }
    return count;
  }

  /**
   * The console's line editor, or null when this terminal cannot read a line.
   *
   * @returns {LineConsole|null} the terminal as a console, or null
   */
  _lineEditor() {
    const candidate = /** @type {Terminal & Partial<LineConsole>} */ (this._terminal);
    if (candidate.canInput !== true) return null;
    if (typeof candidate.input !== 'function') return null;
    if (typeof candidate.column !== 'number' || typeof candidate.row !== 'number') return null;
    return /** @type {LineConsole} */ (candidate);
  }

  /**
   * Print a run of cell codes at the console's caret: the output side of
   * `read_line`, in the same encoding.
   *
   * The bytes are CP437 cells, exactly the codes `read_line` hands back, so a
   * program echoes what it read without decoding anything, and the console keeps
   * the caret and decides when scrolling is due.
   *
   * @param {number} address byte offset of the first cell
   * @param {number} length how many cells to print
   * @returns {number} the number of cells printed
   * @throws {RangeError} when the length is not a run of cells inside memory
   */
  _writeCells(address, length) {
    const count = Math.trunc(length);
    if (!Number.isFinite(count) || count < 0) {
      throw new RangeError(`write_cells needs a run of cells, got ${String(length)}`);
    }
    if (count === 0) return 0;

    const cells = this._memory.readBytes(address, count);
    let text = '';
    for (const code of cells) text += String.fromCharCode(code);
    this._terminal.print(text);
    return count;
  }

  /**
   * Print a run of bytes from memory. The bytes are UTF-8, so a kernel can carry
   * accented text or box-drawing characters; the display folds anything outside
   * its code page to '?' on its own.
   *
   * @param {number} address byte offset of the first byte
   * @param {number} length how many bytes to print
   * @returns {number} the number of bytes printed, once the run is known to be readable
   * @throws {RangeError} when the run is not entirely inside memory
   */
  _write(address, length) {
    const text = this._memory.readString(address, length);
    if (text.length > 0) this._terminal.print(text);
    return length;
  }
}
