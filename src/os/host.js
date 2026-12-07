/**
 * The host side of the syscall boundary.
 *
 * A kernel does not call the display, the clock or the loader directly. It
 * writes its arguments into linear memory and calls a number. `Host` is the only
 * object that turns those numbers into effects, which is exactly the surface a
 * WASM kernel's imports will be linked against: one `syscall` function, integer
 * arguments, integer results.
 */

import { SYSCALL } from './abi.js';

/**
 * The output device a machine writes to. `TextDisplay` satisfies it as it
 * stands, and a check can pass a recorder instead.
 *
 * @typedef {object} Terminal
 * @property {(text: string) => void} print append text, honouring newlines and scrolling
 * @property {() => void} clear blank the console
 */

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
   * @returns {number} the call's result: bytes written, milliseconds, or 0
   * @throws {Error} when the machine has already halted
   * @throws {RangeError} when the number is not a syscall this ABI defines
   */
  syscall(number, first = 0, second = 0) {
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
