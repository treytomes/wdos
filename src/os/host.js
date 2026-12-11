/**
 * The host side of the syscall boundary.
 *
 * A kernel does not call the display, the clock or the loader directly. It
 * writes its arguments into linear memory and calls a number. `Host` is the only
 * object that turns those numbers into effects, which is exactly the surface a
 * WASM kernel's imports will be linked against: one `syscall` function, integer
 * arguments, integer results.
 */

import { OPEN, STATUS } from '../fs/status.js';
import { compileProgram, valueOfBits } from '../lisp/compile.js';
import { LispError, displayText, repr } from '../lisp/values.js';
import { READ_LINE, SYSCALL, VALUE_TEXT_LIMIT } from './abi.js';
import { FILE_KIND, IMAGE_FILES_ROOM, applyFiles, collectFiles, decodeFiles } from './image-files.js';

/**
 * The most bytes `open` will read out of memory looking for a path's NUL. A
 * kernel that forgets the terminator gets `STATUS.invalid` instead of a host
 * that walks off the end of its image.
 */
const PATH_LIMIT = 4096;

/**
 * The most calls one machine may have in flight at once. An entry is a request
 * the machine has not picked up yet, so a kernel that opened and never asked
 * again would otherwise pin a handle for as long as it runs.
 */
const MAX_IN_FLIGHT = 32;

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
   * @param {import('../fs/vfs.js').Vfs | null} [options.vfs] the filesystem this machine's handles belong to
   * @throws {TypeError} when the terminal cannot print
   */
  constructor({ memory, terminal, screen = null, now = () => performance.now(), vfs = null }) {
    if (!terminal || typeof terminal.print !== 'function') {
      throw new TypeError('a host needs a terminal with print(text)');
    }
    this._memory = memory;
    this._terminal = terminal;
    this._screen = screen;
    this._now = now;
    this._vfs = vfs;
    /**
     * The machine's file handles: a kernel integer mapped to the VFS handle it
     * really means. The table belongs to one machine, so two machines on one VFS
     * cannot reach each other's files by guessing a number, and a halt can close
     * exactly what this machine opened.
     *
     * `flags` records what each open asked for, which the provider already
     * enforces; it is kept here so a handle's mode is answerable without the
     * filesystem.
     *
     * @type {Map<number, { handle: number, flags: number, path: string }>}
     */
    this._fds = new Map();
    this._nextFd = 1;
    /**
     * Calls this machine has started and not been handed back yet, keyed by the
     * call and the arguments that identify it.
     *
     * A filesystem call that cannot answer at once returns `STATUS.pending`, and
     * a kernel cannot tell that number from a handle: all it can do is ask again.
     * The retry must therefore be the same request rather than a second one, and
     * this table is what makes it one. An entry carries its answer once it
     * settles; the retry that finds it settled takes the answer and drops it.
     *
     * @type {Map<string, { settled: boolean, result: number, deliver: ((result: number) => void) | null }>}
     */
    this._inFlight = new Map();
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
    /**
     * What this machine has written into the tree since it booted: the path of
     * every open that asked for writing, every `mkdir` and every `unlink`.
     *
     * An image carries these files, so a restored session finds its data again; a
     * path under `/dev` is left out, because a device belongs to the machine and
     * not to the session.
     *
     * @type {Map<string, number>}
     */
    this._written = new Map();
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

  /** @returns {number} how many calls are in flight or waiting to be picked up */
  get inFlight() {
    return this._inFlight.size;
  }

  /**
   * Dispatch one syscall: the kernel's whole interface to the outside world.
   *
   * @param {number} number the syscall number, from `SYSCALL`
   * @param {number} [first=0] the first argument: status for `exit`, address for `write`
   * @param {number} [second=0] the second argument: length for `write`
   * @param {number} [third=0] the third argument: the packed origin for `read_line`
   * @param {number} [fourth=0] the fourth argument: the capacity for `scan`
   * @returns {number} the call's result: bytes written, milliseconds, a line's
   *   length, a `READ_LINE` code, a handle, an offset, or 0
   * @throws {Error} when the machine has already halted
   * @throws {RangeError} when the number is not a syscall this ABI defines
   */
  syscall(number, first = 0, second = 0, third = 0, fourth = 0) {
    if (this._halted) {
      throw new Error(`syscall ${number} after the machine halted with ${String(this._exitCode)}`);
    }

    switch (number) {
      case SYSCALL.exit:
        this._halted = true;
        this._exitCode = Math.trunc(first);
        this.closeFiles();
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
      case SYSCALL.open:
        return this._open(first, second);
      case SYSCALL.close:
        return this._close(first);
      case SYSCALL.read:
        return this._readFile(first, second, third);
      case SYSCALL.write_file:
        return this._writeFile(first, second, third);
      case SYSCALL.seek:
        return this._seek(first, second, third);
      case SYSCALL.scan:
        return this._scan(first, second, third, fourth);
      case SYSCALL.unlink:
        return this._unlink(first);
      case SYSCALL.mkdir:
        return this._mkdir(first);
      case SYSCALL.compile:
        return this._compile(first, second, third, fourth);
      case SYSCALL.run_module:
        return this._runModule(first, second);
      case SYSCALL.image_files:
        return this._imageFiles(first, second, third);
      case SYSCALL.image_apply:
        return this._imageApply(first, second);
      case SYSCALL.write_value:
        // A compiled program's call: the value is in the module's memory, which
        // only `run_module` holds.
        throw new RangeError('write_value reads a compiled program\'s memory');
      case SYSCALL.pow:
        // A compiled program's call too: its two values are in its scratch area.
        throw new RangeError('pow reads a compiled program\'s memory');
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

    return this.printCells(this._memory.readBytes(address, count));
  }

  /**
   * Print cells at the console's caret, the way `write_cells` does.
   *
   * This is the one place a cell meets a console, so the `/dev/console` device
   * writes through it too: a byte a program wrote to that device is printed
   * exactly as a byte a kernel staged in memory would be.
   *
   * @param {Uint8Array} cells CP437 cells, one byte per cell
   * @returns {number} the number of cells printed
   */
  printCells(cells) {
    if (cells.length === 0) return 0;
    let text = '';
    for (const code of cells) text += String.fromCharCode(code);
    this._terminal.print(text);
    return cells.length;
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

  /**
   * `open`: copy a NUL-terminated path out of memory, then open it.
   *
   * The copy happens before the filesystem is touched at all, so a kernel may
   * reuse the buffer the moment the call returns. Every path problem is a status
   * rather than an exception: a missing terminator, an empty path, a component
   * that is too long or holds a NUL, a path no mount covers.
   *
   * @param {number} address byte offset of the path, NUL-terminated UTF-8
   * @param {number} flags bits from {@link OPEN}
   * @returns {number} a handle at or above zero, or a negative {@link STATUS}
   * @throws {Error} when the machine has no filesystem
   */
  _open(address, flags) {
    const found = this._pathAt(address);
    if ('status' in found) return found.status;

    const requested = Math.trunc(flags) || OPEN.read;
    const known = OPEN.read | OPEN.write | OPEN.create | OPEN.truncate;
    if (requested < 0 || (requested & known) !== requested) return STATUS.invalid;

    // An open that may write is a file the session owns now, so an image carries it.
    if ((requested & (OPEN.write | OPEN.create | OPEN.truncate)) !== 0) {
      this._noteWrite(found.path, FILE_KIND.file);
    }

    // The path and the flags are the identity of the open, not the address they
    // were staged at: a kernel that restages a path asks for the same open.
    const key = `${String(SYSCALL.open)}:${found.path}:${String(requested)}`;
    return this._join(key, () => this._takeHandle(found.path, requested));
  }

  /**
   * Open a copied path through the filesystem and give the result a kernel fd.
   *
   * @param {string} path the path, already out of the kernel's memory
   * @param {number} flags bits from {@link OPEN}
   * @returns {number | Promise<number>} an fd, a negative {@link STATUS}, or the
   *   fd arriving once a provider that cannot answer at once has answered
   * @throws {Error} when the machine has no filesystem
   */
  _takeHandle(path, flags) {
    const handle = this._requireVfs('open').open(path, flags);
    if (typeof handle === 'number') return handle >= 0 ? this._addFd(handle, flags, path) : handle;

    return handle.then((settled) => {
      if (settled < 0) return settled;
      // A handle that arrives after the halt has no machine to belong to.
      if (this._halted) {
        this._vfs?.close(settled);
        return STATUS.badHandle;
      }
      return this._addFd(settled, flags, path);
    });
  }

  /**
   * @param {number} handle the filesystem handle an open produced
   * @param {number} flags the flags it was opened with
   * @param {string} path the path it was opened at, so a restore can find it
   * @returns {number} this machine's fd for it
   */
  _addFd(handle, flags, path) {
    const fd = this._nextFd;
    this._nextFd += 1;
    this._fds.set(fd, { handle, flags, path });
    return fd;
  }

  /**
   * Answer a call that may not settle at once, joining work already in flight.
   *
   * Only the first call starts anything: a retry while the work is out answers
   * {@link STATUS.pending} without touching the filesystem, and the retry that
   * finds it settled takes the answer and drops the entry. A table this full
   * means the machine is not picking its answers up, so new work is
   * {@link STATUS.busy} rather than another entry.
   *
   * @param {string} key the call and the arguments that identify it
   * @param {(entry: { deliver: ((result: number) => void) | null }) => number | Promise<number>} start
   *   does the work if nobody has; it may leave a `deliver` on the entry for the
   *   answer's bytes, which the call that takes the answer runs
   * @returns {number} the answer, or {@link STATUS.pending} while it is coming
   */
  _join(key, start) {
    const entry = this._inFlight.get(key);
    if (entry) {
      if (!entry.settled) return STATUS.pending;
      this._inFlight.delete(key);
      // A call that answers bytes answers them into the attempt that takes the
      // answer, not the attempt that started the work: a kernel's buffer is
      // rebuilt every time it runs a line again, so what was delivered when the
      // promise settled can be gone by the time the answer is picked up. The
      // buffer is part of the key, so it is the same one either way.
      entry.deliver?.(entry.result);
      return entry.result;
    }
    if (this._inFlight.size >= MAX_IN_FLIGHT) return STATUS.busy;

    /** @type {{ settled: boolean, result: number, deliver: ((result: number) => void) | null }} */
    const fresh = { settled: false, result: STATUS.pending, deliver: null };
    const answer = start(fresh);
    if (typeof answer === 'number') return answer;
    this._inFlight.set(key, fresh);
    answer.then(
      (result) => {
        fresh.result = result;
        fresh.settled = true;
      },
      () => {
        // Nothing a provider throws may escape a syscall, so a rejected call is
        // an invalid argument like any other.
        fresh.result = STATUS.invalid;
        fresh.settled = true;
      },
    );
    return STATUS.pending;
  }

  /**
   * `close`: release a file handle.
   *
   * @param {number} handle the fd `open` answered
   * @returns {number} {@link STATUS.ok}, or a negative {@link STATUS}
   * @throws {Error} when the machine has no filesystem
   */
  _close(handle) {
    const fd = Math.trunc(handle);

    // The fd is looked up inside the call, not before it: a close that is still
    // in flight has already given the filesystem its handle back, so a retry
    // must take the answer the entry carries rather than `badHandle`.
    return this._join(`${String(SYSCALL.close)}:${String(fd)}`, () => {
      const open = this._fds.get(fd);
      if (!open) return STATUS.badHandle;

      const status = this._requireVfs('close').close(open.handle);
      if (typeof status !== 'number') {
        return status.then((settled) => {
          if (settled < 0) return settled;
          this._fds.delete(fd);
          return STATUS.ok;
        });
      }
      if (status < 0) return status;
      this._fds.delete(fd);
      return STATUS.ok;
    });
  }

  /**
   * `unlink`: remove a directory entry, copying the path out of memory first.
   *
   * Like `open`, the path is read before the filesystem is touched, so a kernel
   * may reuse its buffer. A missing name is `STATUS.notFound`; a non-empty
   * directory and the root are `STATUS.invalid`.
   *
   * @param {number} address byte offset of the path, NUL-terminated UTF-8
   * @returns {number} {@link STATUS.ok}, or a negative {@link STATUS}
   * @throws {Error} when the machine has no filesystem
   */
  _unlink(address) {
    const found = this._pathAt(address);
    if ('status' in found) return found.status;
    // A name the session removed is one a restored session must not still have.
    this._noteWrite(found.path, FILE_KIND.gone);
    return this._join(`${String(SYSCALL.unlink)}:${found.path}`, () =>
      this._requireVfs('unlink').remove(found.path),
    );
  }

  /**
   * `mkdir`: make a directory, copying the path out of memory first.
   *
   * A name that is already there is `STATUS.invalid`, as the memory mount
   * answers, and a parent that is not there is `STATUS.notFound`.
   *
   * @param {number} address byte offset of the path, NUL-terminated UTF-8
   * @returns {number} {@link STATUS.ok}, or a negative {@link STATUS}
   * @throws {Error} when the machine has no filesystem
   */
  _mkdir(address) {
    const found = this._pathAt(address);
    if ('status' in found) return found.status;
    this._noteWrite(found.path, FILE_KIND.dir);
    return this._join(`${String(SYSCALL.mkdir)}:${found.path}`, () =>
      this._requireVfs('mkdir').mkdir(found.path),
    );
  }

  /**
   * Remember a path the machine changed, unless it is a device's.
   *
   * @param {string} path the path the call named
   * @param {number} kind a {@link FILE_KIND}
   * @returns {void}
   */
  _noteWrite(path, kind) {
    if (path === '/dev' || path.startsWith('/dev/')) return;
    this._written.set(path, kind);
  }

  /**
   * The section of written files an image carries.
   *
   * @param {string | null} [except] a path to leave out, such as the image's own
   *   file: an image that carried the last image would grow with every save
   * @param {number} [room=IMAGE_FILES_ROOM] how many bytes the section may take: a
   *   file that would not fit is left out and counted
   * @returns {Uint8Array | Promise<Uint8Array>} the section, to follow an image's
   *   session part, or the promise of one for a tree that answers later
   */
  imageFiles(except = null, room = IMAGE_FILES_ROOM) {
    return collectFiles(this._requireVfs('image_files'), this._written, except, room);
  }

  /**
   * Put a section of written files back into the tree, as a restore does.
   *
   * A handle this machine still has open on one of those files is closed first:
   * the store locks a file for writing, so a program that wrote a file and left
   * its handle open would otherwise stop the image putting its own file back
   * (`-8`). The session is about to start over, so the handle is dead anyway.
   *
   * @param {Uint8Array} bytes the section an image carries
   * @returns {Promise<number>} {@link STATUS.ok}, or a status that stopped it
   */
  async imageApply(bytes) {
    const vfs = this._requireVfs('image_apply');
    const paths = new Set(decodeFiles(bytes).map((entry) => entry.path));
    for (const [fd, open] of this._fds) {
      if (!paths.has(open.path)) continue;
      this._fds.delete(fd);
      await vfs.close(open.handle);
    }
    return applyFiles(vfs, bytes);
  }

  /**
   * `image_files`: stage the files this session wrote, for an image to carry.
   *
   * The host reads them, so the answer can be `-1` and the kernel waits for it the
   * way it waits for a read. The path in the third argument is the image's own
   * file, which the section leaves out. The capacity is the room the section has:
   * a file that would not fit is left out and counted, not a reason to fail the
   * whole save.
   *
   * @param {number} stage byte offset to write the section at
   * @param {number} capacity how many bytes fit there
   * @param {number} [pathAddress=0] the image's own path, NUL-terminated, or 0
   * @returns {number} the section's byte count, or a negative {@link STATUS}
   * @throws {Error} when the machine has no filesystem
   */
  _imageFiles(stage, capacity, pathAddress = 0) {
    const size = Math.trunc(capacity);
    if (!Number.isFinite(size) || size < 0) return STATUS.invalid;
    if (!this._hasRoom(stage, size)) return STATUS.invalid;

    const found = pathAddress === 0 ? { path: null } : this._pathAt(pathAddress);
    const except = 'path' in found ? found.path : null;
    const key = `${String(SYSCALL.image_files)}:${String(stage)}:${String(size)}:${String(pathAddress)}`;
    return this._join(key, (entry) => {
      // A tree in memory answers the whole section at once, so a save on one is
      // done in the line that asked for it.
      const section = this.imageFiles(except, size);
      if (!(section instanceof Promise)) {
        if (section.length > size) return STATUS.noSpace;
        this._memory.writeBytes(stage, section);
        return section.length;
      }

      /** @type {Uint8Array | null} */
      let staged = null;
      // The attempt that takes the answer is the one that writes it.
      entry.deliver = (settled) => {
        if (staged !== null && settled > 0) {
          this._memory.writeBytes(stage, staged.subarray(0, settled));
        }
      };
      return section.then((bytes) => {
        if (bytes.length > size) return STATUS.noSpace;
        staged = bytes;
        this._memory.writeBytes(stage, bytes);
        return bytes.length;
      });
    });
  }

  /**
   * `image_apply`: put a staged section of files back into the tree.
   *
   * @param {number} stage byte offset of the section
   * @param {number} length how many bytes it is
   * @returns {number} {@link STATUS.ok}, or a status that stopped it
   * @throws {Error} when the machine has no filesystem
   */
  _imageApply(stage, length) {
    const size = Math.trunc(length);
    if (!Number.isFinite(size) || size < 0) return STATUS.invalid;
    if (size === 0) return STATUS.ok;
    if (!this._hasRoom(stage, size)) return STATUS.invalid;

    const key = `${String(SYSCALL.image_apply)}:${String(stage)}:${String(size)}`;
    return this._join(key, () => this.imageApply(this._memory.readBytes(stage, size)));
  }

  /**
   * `compile`: turn Lisp text in the kernel's memory into a `wasm32` module, in
   * the kernel's memory.
   *
   * The compiler is this project's own (`src/lisp/compile.js`), so a machine
   * compiles a script without a toolchain and without leaving the ABI: the text
   * arrives at an address and the module leaves at one.
   *
   * @param {number} source byte offset of the Lisp text, UTF-8
   * @param {number} length how many bytes of it
   * @param {number} buffer byte offset to write the module at
   * @param {number} capacity how many bytes fit there
   * @returns {number} the module's byte count, {@link STATUS.noSpace} when it does
   *   not fit, or {@link STATUS.invalid} when the compiler refuses the program
   */
  _compile(source, length, buffer, capacity) {
    const size = Math.trunc(length);
    const room = Math.trunc(capacity);
    if (!Number.isFinite(size) || size < 0 || !Number.isFinite(room) || room < 0) {
      return STATUS.invalid;
    }

    /** @type {Uint8Array<ArrayBuffer>} */
    let module;
    try {
      module = compileProgram(this._memory.readString(source, size)).bytes;
    } catch (error) {
      // A form the compiler cannot take is a program that will not compile, not a
      // host failure: the machine learns the status and the session carries on.
      if (error instanceof LispError) return STATUS.invalid;
      throw error;
    }

    if (module.length > room) return STATUS.noSpace;
    this._memory.writeBytes(buffer, module);
    return module.length;
  }

  /**
   * `run_module`: instantiate a module from the kernel's memory against this
   * host, run it, and print what it answers.
   *
   * The module imports `env.syscall`, and the function it gets is this host's
   * own, so a compiled program reaches the console and the filesystem by the same
   * numbers the kernel does. Its answer is printed at the caret as `display`
   * would print it, and the call answers a status rather than a value: a syscall
   * has one integer to give.
   *
   * @param {number} pointer byte offset of the module
   * @param {number} length how many bytes it is
   * @returns {number} {@link STATUS.ok} once the answer is printed, or
   *   {@link STATUS.invalid} for bytes this host cannot run
   */
  _runModule(pointer, length) {
    const size = Math.trunc(length);
    if (!Number.isFinite(size) || size < 0) return STATUS.invalid;

    /** @type {WebAssembly.Instance} */
    let instance;
    const output = new TextDecoder();
    try {
      const module = new WebAssembly.Module(new Uint8Array(this._memory.readBytes(pointer, size)));
      instance = new WebAssembly.Instance(module, {
        env: {
          /**
           * The kernel's boundary again, one level down: a compiled program's
           * calls land on the host that is running it.
           *
           * @param {number} number the syscall number
           * @param {number} first the first argument
           * @param {number} second the second
           * @param {number} third the third
           * @param {number} fourth the fourth
           * @returns {number} the call's result
           */
          syscall: (number, first, second, third, fourth) => {
            // A compiled program's memory is its own, so a write reads the
            // bytes there and not in the kernel's memory.
            if (number === SYSCALL.write) {
              const memory = /** @type {WebAssembly.Memory} */ (instance.exports.memory);
              const start = Math.max(0, Math.trunc(first));
              const length = Math.max(0, Math.trunc(second));
              if (start + length > memory.buffer.byteLength) return STATUS.invalid;
              // Streamed: a flush can end inside a character's UTF-8 bytes.
              const text = output.decode(new Uint8Array(memory.buffer, start, length), { stream: true });
              if (text.length > 0) this._terminal.print(text);
              return length;
            }
            // A value is a pointer into the module's memory too, so the host
            // reads it there and prints the form the evaluator prints: mode 0
            // the display form, mode 1 the written one.
            if (number === SYSCALL.write_value) {
              const memory = /** @type {WebAssembly.Memory} */ (instance.exports.memory);
              const bits = (BigInt(second >>> 0) << 32n) | BigInt(first >>> 0);
              const value = valueOfBits(bits, memory);
              const text = third === 1 ? repr(value) : displayText(value);
              if (text.length > 0) this._terminal.print(text);
              return text.length;
            }
            // A failure message reads as the evaluator's does, so the host
            // writes a value's text into the module's room for it and answers
            // the byte count. The text stops short of a character it cannot fit.
            if (number === SYSCALL.format_value) {
              const memory = /** @type {WebAssembly.Memory} */ (instance.exports.memory);
              const bits = (BigInt(second >>> 0) << 32n) | BigInt(first >>> 0);
              const value = valueOfBits(bits, memory);
              const text = third === 1 ? repr(value) : displayText(value);
              const at = Math.trunc(fourth);
              const room = memory.buffer.byteLength - at;
              if (!Number.isFinite(at) || at < 0 || room <= 0) return STATUS.invalid;
              const bytes = new TextEncoder().encode(text);
              let size = Math.min(bytes.length, VALUE_TEXT_LIMIT, room);
              // A byte past the cut that continues a character moves the cut
              // back to that character's start.
              while (size > 0 && size < bytes.length && ((bytes[size] ?? 0) & 0xc0) === 0x80) size -= 1;
              new Uint8Array(memory.buffer, at, size).set(bytes.subarray(0, size));
              return size;
            }
            // The module puts two values in its scratch area, and the host has
            // the power the evaluator uses, so the answer is the evaluator's.
            if (number === SYSCALL.pow) {
              const memory = /** @type {WebAssembly.Memory} */ (instance.exports.memory);
              if (first + 24 > memory.buffer.byteLength) return STATUS.invalid;
              const view = new DataView(memory.buffer);
              const base = view.getFloat64(first, true);
              const exponent = view.getFloat64(first + 8, true);
              view.setFloat64(first + 16, base ** exponent, true);
              return STATUS.ok;
            }
            return this.syscall(number, first, second, third, fourth);
          },
        },
      });
    } catch {
      return STATUS.invalid;
    }

    const run = /** @type {(() => bigint) | undefined} */ (instance.exports.run_bits);
    if (typeof run !== 'function') return STATUS.invalid;

    let bits;
    try {
      bits = run();
    } catch {
      // A module that traps is a program that failed, not a host that broke.
      return STATUS.invalid;
    }

    // A string or a list is a pointer into the module's memory, so the host
    // reads the value with the memory the module exported.
    const memory = /** @type {WebAssembly.Memory} */ (instance.exports.memory);
    this._terminal.print(`${displayText(valueOfBits(bits, memory))}\n`);
    return STATUS.ok;
  }

  /**
   * `read`: bytes from a handle, into the kernel's memory at its offset.
   *
   * @param {number} handle the fd to read
   * @param {number} buffer byte offset to write the bytes at
   * @param {number} capacity how many bytes fit there
   * @returns {number} bytes read (`0` at end of file), or a negative {@link STATUS}
   * @remarks What a handle may do is the provider's call, not the host's: the
   *   host only checks that the fd exists and that the buffer fits in memory.
   * @throws {Error} when the machine has no filesystem
   */
  _readFile(handle, buffer, capacity) {
    const fd = Math.trunc(handle);
    const open = this._fds.get(fd);
    if (!open) return STATUS.badHandle;

    const size = Math.trunc(capacity);
    if (!Number.isFinite(size) || size < 0) return STATUS.invalid;
    if (size === 0) return 0;
    if (!this._hasRoom(buffer, size)) return STATUS.invalid;

    const key = `${String(SYSCALL.read)}:${String(fd)}:${String(buffer)}:${String(size)}`;
    return this._join(key, (entry) => {
      const bytes = new Uint8Array(size);
      entry.deliver = (settled) => {
        if (settled > 0) this._memory.writeBytes(buffer, bytes.subarray(0, settled));
      };
      const count = this._requireVfs('read').read(open.handle, bytes);
      if (typeof count !== 'number') {
        return count.then((settled) => {
          if (settled < 0) return settled;
          this._memory.writeBytes(buffer, bytes.subarray(0, settled));
          return settled;
        });
      }
      if (count < 0) return count;
      this._memory.writeBytes(buffer, bytes.subarray(0, count));
      return count;
    });
  }

  /**
   * `write_file`: bytes from the kernel's memory into a handle, at its offset.
   *
   * @param {number} handle the fd to write
   * @param {number} buffer byte offset the bytes start at
   * @param {number} length how many bytes to write
   * @returns {number} bytes written, or a negative {@link STATUS}
   * @throws {Error} when the machine has no filesystem
   */
  _writeFile(handle, buffer, length) {
    const fd = Math.trunc(handle);
    const open = this._fds.get(fd);
    if (!open) return STATUS.badHandle;

    const size = Math.trunc(length);
    if (!Number.isFinite(size) || size < 0) return STATUS.invalid;
    if (size === 0) return 0;
    if (!this._hasRoom(buffer, size)) return STATUS.invalid;

    const key = `${String(SYSCALL.write_file)}:${String(fd)}:${String(buffer)}:${String(size)}`;
    return this._join(key, () => {
      // The bytes leave the kernel's memory before the filesystem is touched, so
      // a kernel may reuse the buffer the moment the call answers `-1`.
      const bytes = this._memory.readBytes(buffer, size);
      return this._requireVfs('write_file').write(open.handle, bytes);
    });
  }

  /**
   * `seek`: move a handle's offset.
   *
   * @param {number} handle the fd to move
   * @param {number} offset signed displacement, in bytes
   * @param {number} whence one of {@link import('../fs/status.js').SEEK}
   * @returns {number} the new absolute offset, or a negative {@link STATUS}
   * @throws {Error} when the machine has no filesystem
   */
  _seek(handle, offset, whence) {
    const fd = Math.trunc(handle);
    const open = this._fds.get(fd);
    if (!open) return STATUS.badHandle;

    const at = Math.trunc(offset);
    const from = Math.trunc(whence);
    const key = `${String(SYSCALL.seek)}:${String(fd)}:${String(at)}:${String(from)}`;
    return this._join(key, () => this._requireVfs('seek').seek(open.handle, at, from));
  }

  /**
   * `scan`: one directory entry name, by index.
   *
   * @param {number} handle the fd of a directory
   * @param {number} index which entry, zero being `.` and one `..`
   * @param {number} buffer byte offset the name is written at
   * @param {number} capacity how many bytes fit there
   * @returns {number} name bytes written (`0` at the end), or a negative {@link STATUS}
   * @throws {Error} when the machine has no filesystem
   */
  _scan(handle, index, buffer, capacity) {
    const fd = Math.trunc(handle);
    const open = this._fds.get(fd);
    if (!open) return STATUS.badHandle;

    const size = Math.trunc(capacity);
    if (!Number.isFinite(size) || size < 1) return STATUS.invalid;
    if (!this._hasRoom(buffer, size)) return STATUS.invalid;

    const at = Math.trunc(index);
    const key = `${String(SYSCALL.scan)}:${String(fd)}:${String(at)}:${String(buffer)}:${String(size)}`;
    return this._join(key, (entry) => {
      const bytes = new Uint8Array(size);
      entry.deliver = (settled) => {
        if (settled > 0) this._memory.writeBytes(buffer, bytes.subarray(0, settled));
      };
      const count = this._requireVfs('scan').scan(open.handle, at, bytes);
      if (typeof count !== 'number') {
        return count.then((settled) => {
          if (settled < 0) return settled;
          this._memory.writeBytes(buffer, bytes.subarray(0, settled));
          return settled;
        });
      }
      if (count < 0) return count;
      this._memory.writeBytes(buffer, bytes.subarray(0, count));
      return count;
    });
  }

  /**
   * Whether a run of bytes is inside the kernel's memory.
   *
   * @param {number} address byte offset of the first byte
   * @param {number} length how many bytes the run needs
   * @returns {boolean} true when every byte of the run is addressable
   */
  _hasRoom(address, length) {
    try {
      this._memory.readU8(address);
      this._memory.readU8(address + length - 1);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Read a NUL-terminated path out of the kernel's memory.
   *
   * @param {number} address byte offset of the first byte
   * @returns {{ path: string } | { status: number }} the path, or why it is not one
   */
  _pathAt(address) {
    const start = Math.trunc(address);
    if (!Number.isFinite(start) || start < 0) return { status: STATUS.invalid };

    /** @type {number[]} */
    const bytes = [];
    for (let at = start; at < start + PATH_LIMIT; at += 1) {
      let byte;
      try {
        byte = this._memory.readU8(at);
      } catch {
        return { status: STATUS.invalid };
      }
      if (byte === 0) {
        if (bytes.length === 0) return { status: STATUS.invalid };
        return { path: new TextDecoder().decode(new Uint8Array(bytes)) };
      }
      bytes.push(byte);
    }
    return { status: STATUS.invalid };
  }

  /**
   * The machine's filesystem, or a clear refusal: a machine wired without one is
   * a bug in the wiring, not a program asking for a file that is not there.
   *
   * @param {string} name the syscall asking
   * @returns {import('../fs/vfs.js').Vfs} the machine's filesystem
   * @throws {Error} when the machine has no filesystem
   */
  _requireVfs(name) {
    if (!this._vfs) throw new Error(`syscall ${name} needs a machine with a filesystem`);
    return this._vfs;
  }

  /** CLOSE every file this machine opened: a halted machine holds nothing open. */
  closeFiles() {
    for (const [, open] of this._fds) {
      this._vfs?.close(open.handle);
    }
    this._fds.clear();
    // Calls still out answer into a table nobody reads, and `_takeHandle` closes
    // a handle that arrives after this point, so a halt leaves nothing open.
    this._inFlight.clear();
  }
}
