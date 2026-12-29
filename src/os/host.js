/**
 * The host side of the syscall boundary.
 *
 * A kernel does not call the display, the clock or the loader directly. It
 * writes its arguments into linear memory and calls a number. `Host` is the only
 * object that turns those numbers into effects, which is exactly the surface a
 * WASM kernel's imports will be linked against: one `syscall` function, integer
 * arguments, integer results.
 */

import { bitmapMaximum } from './bitmap.js';
import { OPEN, STATUS } from '../fs/status.js';
import { expandHome, normalize } from '../fs/path.js';
import { READ_LINE, SYSCALL } from './abi.js';
import { FILE_KIND, IMAGE_FILES_ROOM, applyFiles, collectFiles, decodeFiles, filesMutationStatus } from './image-files.js';
import { createTerminalControl } from './terminal-control.js';
import { CONSOLE_CONTROL } from '../fs/control.js';
import { CONSOLE_KEY_WORDS } from '../input/console.js';
import { Display } from '../display/display.js';
import { Graphics } from './graphics.js';
import { BitmapFiles } from './bitmap-files.js';
import { presentationSnapshot, presentationColor } from '../input/presentation.js';
import { rgba } from '../display/color.js';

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
 * @property {{ width: number, height: number } | null} [pageSize] optional actual CSS-pixel layout for a headless display host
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
 * @property {(options?: { prompt?: string, symbols?: readonly string[], presentation?: unknown, clipboard?:boolean, byteLimit?:number, notify?:(text:string,level:number,duration:number)=>boolean }) => Promise<string | null>} input read one line at the caret
 * @property {() => boolean} [cancelInput] leave the line being typed where it
 *   stands, as Escape does, so a read can be stopped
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
  get maxBitmapEntries() { return this._graphics.bitmaps.maximum; }
  /**
   * @param {object} options what the host is wired to
   * @param {number} [options.maxBitmapEntries] immutable per-Host maximum, default 256
   * @param {import('./memory.js').Memory} options.memory the machine's linear memory
   * @param {Terminal} options.terminal where `write` and `clear` go
   * @param {Screen | null} [options.screen] the grid the kernel presents through
   * @param {Pick<import('../display/page.js').PageLike, 'width' | 'height'> | null} [options.page] live committed CSS-pixel surface; otherwise use the terminal's actual layout
   * @param {() => number} [options.now] clock in milliseconds, used by `timeMs`
   * @param {import('../fs/vfs.js').Vfs | null} [options.vfs] the filesystem this machine's handles belong to
   * @throws {TypeError} when the terminal cannot print
   */
  constructor(options) {
    const maxBitmapEntries = bitmapMaximum(options);
    const { memory, terminal, screen = null, page = null, now = () => performance.now(), vfs = null } = options;
    if (!terminal || typeof terminal.print !== 'function') {
      throw new TypeError('a host needs a terminal with print(text)');
    }
    this._memory = memory;
    this._terminal = terminal;
    this._screen = screen;
    this._page = page;
    this._graphics = new Graphics(terminal instanceof Display ? terminal._manager : null, terminal instanceof Display ? terminal : null, maxBitmapEntries);
    this._now = now;
    const terminalDecoder = new TextDecoder();
    this._terminalControl = createTerminalControl(terminal);
    /** @type {Set<() => void>} held-key mirrors owned by this VM */
    this._consoleMirrors = new Set();
    this._vfs = vfs?.userView({
      clear: () => this._terminal.clear(), control: this._terminalControl,
      read: (buffer) => this._readTerminal(buffer),
      sink: (bytes) => { this._terminal.print(terminalDecoder.decode(bytes, { stream: true })); return bytes.length; },
    }) ?? null;
    this.bitmapFiles = new BitmapFiles(this._vfs, this._graphics.bitmaps);
    this.bitmapFiles.noteWrite = path => { this._noteWrite(path, FILE_KIND.file); };
    this._graphics.onReset = () => { this.cancelBitmapFiles(); };
    /** @type {Promise<string | null> | null} */
    this._terminalInput = null;
    this._terminalBytes = new Uint8Array(0);
    this._terminalGeneration = 0;
    /** @type {readonly string[]} private metadata scoped to a trusted prompt read */
    this._promptSymbols = [];
    /** @type {unknown} private trusted input metadata, scoped to acquisition */
    this._promptPresentation = undefined;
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
    /** @type {Map<string, AbortController>} */
    this._listings = new Map();
    this._bootedAt = now();
    this._realTime = 0;
    this._frame = 0;
    /** @type {number | null} next frame needed by the current wait */
    this._frameWait = null;
    this._halted = false;
    /** @type {number | null} */
    this._exitCode = null;
    /**
     * Whether the machine stopped because it asked to restart. The page that
     * booted it boots a fresh one; a host with no page treats it as a halt.
     */
    this._rebooted = false;
    /**
     * The line being read: `line` is undefined while the user is still typing,
     * null when the editor cancelled, and the line once it is ready.
     *
     * @type {{ buffer: number, capacity: number, line: string | null | undefined, utf8:boolean } | null}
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

  /**
   * @returns {boolean} whether the machine stopped to restart, so the page that
   *   booted it should boot a fresh one
   */
  get rebooted() {
    return this._rebooted;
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
    if (number !== SYSCALL.graphics && number !== SYSCALL.real_time && number !== SYSCALL.timeMs &&
        !(number === SYSCALL.write && second === 0)) this._graphics.submit();

    if ((/** @type {number[]} */ ([SYSCALL.write, SYSCALL.clear, SYSCALL.write_cells, SYSCALL.console_env, SYSCALL.read_line,
      SYSCALL.open, SYSCALL.close, SYSCALL.read, SYSCALL.write_file, SYSCALL.scan,
      SYSCALL.unlink, SYSCALL.mkdir, SYSCALL.image_files, SYSCALL.image_apply])).includes(number) &&
      !(number === SYSCALL.write && second === 0)) {
      this._terminalControl.submit();
    }
    switch (number) {
      case SYSCALL.graphics: {
        if (!Number.isSafeInteger(second) || !Number.isSafeInteger(third) || second < 0 || third < 0 ||
            third > 3000 || second + third > this._memory.byteLength) return STATUS.invalid;
        const packet = this._memory.readBytes(second, third).slice();
        if (first === 15 && packet.length >= 16 && new DataView(packet.buffer).getUint32(8,true) === 207) {
          const limit = new DataView(packet.buffer).getUint32(0,true);
          if (limit < 1 || limit > 256) return STATUS.invalid;
          return this._bitmapFile(second, packet, 4, limit);
        }
        if (first === 12 && packet.length >= 12 && [207, 208].includes(new DataView(packet.buffer).getUint32(4, true)))
          return this._bitmapFile(second, packet);
        const status = this._graphics.call(first, packet);
        if (first === 11 && status === 0) { this.resetAudio(); this.resetClipboard(); this.resetToasts(); }
        if (status > 0) this._memory.writeBytes(second, packet);
        return status;
      }
      case SYSCALL.exit:
        this._halted = true;
        this._exitCode = Math.trunc(first);
        this.closeFiles();
        return 0;
      case SYSCALL.reboot:
        // The machine cannot restart itself: it stops, exactly as `exit` stops
        // it, and the page that booted it boots another. Emptied memory and a
        // fresh kernel are the whole of the reboot.
        this._rebooted = true;
        this._halted = true;
        this._exitCode = 0;
        this.closeFiles();
        return 0;
      case SYSCALL.write:
        return this._write(first, second);
      case SYSCALL.console_env:
        if (!Number.isSafeInteger(first) || first < 1) return STATUS.invalid;
        if ('tabWidth' in this._terminal) this._terminal.tabWidth = first;
        return 0;
      case SYSCALL.timeMs:
        return Math.round(this._now() - this._bootedAt);
      case SYSCALL.real_time: {
        if (second !== 8 || !this._hasRoom(first, 8)) return STATUS.invalid;
        const bytes = new Uint8Array(8);
        new DataView(bytes.buffer).setBigUint64(0, this.realTime(), true);
        this._memory.writeBytes(first, bytes);
        return 8;
      }
      case SYSCALL.display_size: {
        if (second !== 8 || !Number.isSafeInteger(first) || first < 0 || !this._hasRoom(first, 8)) return STATUS.invalid;
        const page = this._page ?? this._terminal.pageSize;
        const width = page?.width, height = page?.height;
        if (typeof width !== 'number' || typeof height !== 'number' ||
            !Number.isFinite(width) || !Number.isFinite(height) ||
            width < 0 || height < 0 || width > 0xffffffff || height > 0xffffffff) return STATUS.invalid;
        const bytes = new Uint8Array(8);
        const view = new DataView(bytes.buffer);
        view.setUint32(0, Math.round(width), true);
        view.setUint32(4, Math.round(height), true);
        this._memory.writeBytes(first, bytes);
        return 8;
      }
      case SYSCALL.wait_frame:
        this._terminalControl.submit();
        if (this._frameWait === null) this._frameWait = this._frame + 1;
        if (this._frame < this._frameWait) return STATUS.pending;
        this._frameWait = null;
        return 0;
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
      case SYSCALL.control:
        return this._control(first, second, third, fourth);
      case SYSCALL.seek:
        return this._seek(first, second, third);
      case SYSCALL.scan:
        return this._scan(first, second, third, fourth);
      case SYSCALL.unlink:
        return this._unlink(first);
      case SYSCALL.mkdir:
        return this._mkdir(first);
      case SYSCALL.image_files:
        return this._imageFiles(first, second, third);
      case SYSCALL.image_apply:
        return this._imageApply(first, second);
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
    if (this._terminalInput !== null) return READ_LINE.waiting;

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

      const utf8 = this._promptUtf8 === true;
      /** @type {{ buffer: number, capacity: number, line: string | null | undefined, utf8:boolean }} */
      const read = { buffer, capacity: size, line: undefined, utf8 };
      this._read = read;
      console.input({ symbols: this._promptSymbols, presentation: this._promptPresentation,
        ...(utf8 ? {byteLimit: Math.min(size,4096), clipboard:this._promptClipboard === true,
          notify:(text,level,duration)=>this._vfs?.postToast(text,level,duration)===STATUS.ok} : {}) }).then((line) => {
        read.line = line;
      });
      return READ_LINE.waiting;
    }

    const read = this._read;
    if (read.line === undefined) return READ_LINE.waiting;

    this._read = null;
    if (read.line === null || read.line.length === 0) return READ_LINE.empty;
    if (read.utf8) {
      const bytes = new TextEncoder().encode(read.line);
      if (bytes.length > read.capacity) return STATUS.noSpace;
      this._memory.writeBytes(read.buffer, bytes);
      return bytes.length;
    }

    const count = Math.min(read.line.length, read.capacity);
    for (let index = 0; index < count; index += 1) {
      this._memory.writeU8(read.buffer + index, read.line.charCodeAt(index) & 0xff);
    }
    return count;
  }

  /** Private kernel entry; ordinary syscalls and terminal ports never inherit completion.
   * @param {number} buffer output @param {number} capacity size @param {number} origin caret
   * @param {readonly string[]} symbols trusted snapshot @param {unknown} [presentation] Lisp styling snapshot
   * @param {boolean} [clipboard=false] top-level/continuation only, never debugger/app @returns {number} trusted UTF-8 read_line reply */
  readPromptLine(buffer, capacity, origin, symbols, presentation, clipboard = false) {
    this._promptSymbols = symbols;
    this._promptPresentation = presentation;
    this._promptUtf8 = true;
    this._promptClipboard = clipboard;
    try { return this.syscall(SYSCALL.read_line, buffer, capacity, origin); }
    finally { this._promptSymbols = []; this._promptPresentation = undefined; this._promptUtf8 = false; this._promptClipboard = false; }
  }

  /** Last-resort worker fault presentation, no VM/user callback or live handle.
   * @param {string} prefix exact system prefix @param {string} body exact report
   * @param {unknown} metadata latest trusted presentation snapshot */
  reportWorkerFault(prefix, body, metadata) {
    const settings = presentationSnapshot(metadata);
    const saved = new Uint8Array(32);
    let haveState = false;
    const restore = () => {
      if (!haveState) return;
      try { this._terminalControl(CONSOLE_CONTROL.setColors, saved.slice(8, 16)); } catch { /* independent restoration */ }
      try { this._terminalControl(CONSOLE_CONTROL.setInverse, saved.slice(16, 20)); } catch { /* never recurse */ }
    };
    try {
      this.cancelTerminalRead();
      this._terminalControl(CONSOLE_CONTROL.flush, new Uint8Array());
      this._terminalControl(CONSOLE_CONTROL.setInputMode, new Uint8Array(4));
      if (settings?.diagnostics && this._terminalControl(CONSOLE_CONTROL.getState, saved) === 32) {
        haveState = true;
        const colors = saved.slice(8, 16);
        const inverse = new DataView(saved.buffer).getUint32(16, true);
        const bg = inverse === 0 ? colors.slice(4, 8) : colors.slice(0, 4);
        const accent = presentationColor(settings, 'error', rgba(bg[0] ?? 0, bg[1] ?? 0, bg[2] ?? 0, bg[3] ?? 255));
        if (accent) {
          this._terminalControl(CONSOLE_CONTROL.setInverse, new Uint8Array(4));
          this._terminalControl(CONSOLE_CONTROL.setColors, Uint8Array.of(accent.r, accent.g, accent.b, accent.a, ...bg));
        }
      }
    } catch { restore(); }
    try { this._terminal.print(prefix); }
    finally { restore(); }
    this._terminal.print(body);
  }

  /**
   * Leave the line the console is reading where it stands: an interrupt stopped the
   * read that waited for it, so no line of it is handed over, and the next read
   * opens a fresh editor.
   *
   * @returns {boolean} whether a read was in progress
   */
  cancelRead() {
    if (this._read === null && this._terminalInput === null) return false;
    this._read = null;
    this._terminalGeneration += 1;
    this._terminalInput = null;
    const console = /** @type {Terminal & Partial<LineConsole>} */ (this._terminal);
    if (typeof console.cancelInput === 'function') console.cancelInput();
    return true;
  }

  /** Suspend only an empty top-level editor; never discard accepted or partial input.
   * @returns {boolean} whether initialization may run now
   */
  suspendEmptyPrompt() {
    if (this._terminalInput !== null) return false;
    if (this._read === null) return true;
    const console = /** @type {Terminal & { typing?: string | null }} */ (this._terminal);
    if (this._read.line !== undefined || console.typing !== '') return false;
    this.cancelRead();
    return true;
  }

  /** Cancel a handle read for a debugger break, discarding its orphaned reply. */
  cancelTerminalRead() {
    if (this._terminalInput === null) return false;
    this.cancelRead();
    for (const [fd, open] of this._fds) {
      if (this.fdDeviceIdentity(fd) !== 'terminal') continue;
      const prefix = `${SYSCALL.read}:${fd}:`;
      for (const key of this._inFlight.keys()) if (key.startsWith(prefix)) this._inFlight.delete(key);
    }
    return true;
  }

  /** Cancel an event wait for the compiled debugger, without changing its enclosing input mode. */
  cancelConsoleEventRead() {
    const owner = /** @type {import('./terminal-control.js').StateTerminal} */ (this._terminal).consoleInput;
    if (owner?.pending == null) return false;
    owner.cancel();
    const prefix = `${SYSCALL.control}:`;
    for (const key of this._inFlight.keys()) {
      if (key.startsWith(prefix) && this.fdDeviceIdentity(Number(key.split(':')[1])) === 'terminal' &&
          [CONSOLE_CONTROL.readEvent, CONSOLE_CONTROL.readInputEvent].some(request => key.split(':')[2] === String(request))) this._inFlight.delete(key);
    }
    return true;
  }

  /** A machine tick is a page frame; unrelated I/O callbacks cannot advance it. */
  advanceFrame() { if (!this._halted) this._frame += 1; }
  /** @returns {boolean} whether the current frame request is pending */
  get waitingForFrame() { return this._frameWait !== null; }

  /** @returns {boolean} whether a pending frame wait was cancelled */
  cancelFrameWait() {
    const pending = this._frameWait !== null;
    this._frameWait = null;
    return pending;
  }

  /** @returns {bigint} monotonic whole milliseconds since this VM was created */
  realTime() {
    const elapsed = this._now() - this._bootedAt;
    if (Number.isFinite(elapsed)) this._realTime = Math.max(this._realTime, Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.round(elapsed))));
    return BigInt(this._realTime);
  }

  /** @param {Int32Array} keys shared held-key bitset @returns {() => void} release its subscription */
  mirrorConsoleKeys(keys) {
    if (keys.length !== CONSOLE_KEY_WORDS) throw new RangeError('wrong held-key mirror size');
    const owner = /** @type {import('./terminal-control.js').StateTerminal} */ (this._terminal).consoleInput;
    const mirror = () => {
      for (let word = 0; word < keys.length; word += 1) {
        let value = 0;
        for (const key of owner?.held ?? []) if ((key >>> 5) === word) value |= 1 << (key & 31);
        Atomics.store(keys, word, value);
      }
    };
    if (owner !== undefined) {
      const unobserve = owner.observe(mirror);
      const release = () => {
        unobserve();
        this._consoleMirrors.delete(release);
        for (let i = 0; i < keys.length; i += 1) Atomics.store(keys, i, 0);
      };
      this._consoleMirrors.add(release);
      return release;
    }
    mirror();
    return () => {};
  }

  /**
   * The same editor as read_line, returning accepted UTF-8 with its newline.
   * Unread bytes belong to the terminal, not a particular alias/descriptor.
   * @param {Uint8Array} buffer destination
   * @returns {number | Promise<number>} bytes read or a failure
   */
  _readTerminal(buffer) {
    if (buffer.length === 0) return 0;
    const take = () => {
      const count = Math.min(buffer.length, this._terminalBytes.length);
      buffer.set(this._terminalBytes.subarray(0, count));
      this._terminalBytes = this._terminalBytes.slice(count);
      return count;
    };
    if (this._terminalBytes.length > 0) return take();
    const console = this._lineEditor();
    if (!console) return STATUS.invalid;
    if (this._read !== null || this._terminalInput !== null || !hasRoomAtCaret(console)) return STATUS.busy;
    const generation = this._terminalGeneration;
    const input = console.input();
    this._terminalInput = input;
    return input.then((line) => {
      if (generation !== this._terminalGeneration) return STATUS.busy;
      this._terminalInput = null;
      this._terminalBytes = new TextEncoder().encode(`${line ?? ''}\n`);
      return take();
    }, () => {
      if (this._terminalInput === input) this._terminalInput = null;
      return STATUS.busy;
    });
  }

  /**
   * The console's line editor, or null when this terminal cannot read a line.
   *
   * @returns {LineConsole|null} the terminal as a console, or null
   */
  _lineEditor() {
    const candidate = /** @type {Terminal & Partial<LineConsole>} */ (this._terminal);
    if (/** @type {import('./terminal-control.js').StateTerminal} */ (this._terminal).consoleInput?.mode === 'raw') return null;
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
    // #68: distinct retry identity; never issue a regular open for ls.
    if (requested === 65537) {
      const key = `ls:${found.path}`;
      const result = this._join(key, () => {
        const controller = new AbortController();
        this._listings.set(key, controller);
        return this._takeHandle(found.path, requested, controller.signal);
      });
      if (result !== STATUS.pending) this._listings.delete(key);
      const open = this._fds.get(result);
      if (open && !this._vfs?.listingCurrent(open.handle)) {
        this._vfs?.close(open.handle);
        this._fds.delete(result);
        return STATUS.invalid;
      }
      return result;
    }
    // Private selector metadata descriptors: stat and bounded directory respectively.
    if (requested === 16385 || requested === 32769)
      return this._join(`picker:${requested}:${found.path}`, () => this._takeHandle(found.path, requested));
    const known = OPEN.read | OPEN.write | OPEN.create | OPEN.truncate;
    if (requested < 0 || (requested & known) !== requested) return STATUS.invalid;

    // An open that may write is a file the session owns now, so an image carries it.
    if ((requested & (OPEN.write | OPEN.create | OPEN.truncate)) !== 0) {
      const permission = this._requireVfs('open').mutationStatus(found.path, 'write');
      if (permission !== STATUS.ok) return permission;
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
   * @param {AbortSignal} [signal] cancelled listing invocation
   * @param {string} path the path, already out of the kernel's memory
   * @param {number} flags bits from {@link OPEN}
   * @returns {number | Promise<number>} an fd, a negative {@link STATUS}, or the
   *   fd arriving once a provider that cannot answer at once has answered
   * @throws {Error} when the machine has no filesystem
   */
  _takeHandle(path, flags, signal = undefined) {
    const handle = this._requireVfs('open').open(path, flags, signal);
    if (typeof handle === 'number') return handle >= 0 ? this._addFd(handle, flags, path) : handle;

    return handle.then((settled) => {
      if (settled < 0) return settled;
      // A handle that arrives after the halt has no machine to belong to.
      if (this._halted || signal?.aborted) {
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

  /** @param {number} fd VM fd @returns {'terminal'|'audio'|'clipboard'|'toast'|null} actual provider identity */
  fdDeviceIdentity(fd) {
    const open = this._fds.get(fd);
    return open ? this._vfs?.deviceIdentity(open.handle) ?? null : null;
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
    const permission = this._requireVfs('unlink').mutationStatus(found.path, 'remove');
    if (permission !== STATUS.ok) return permission;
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
    const permission = this._requireVfs('mkdir').mutationStatus(found.path, 'mkdir');
    if (permission !== STATUS.ok) return permission;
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
    const entries = decodeFiles(bytes);
    const permission = filesMutationStatus(vfs, entries);
    if (permission !== STATUS.ok) return permission;
    const paths = new Set(entries.map((entry) => entry.path));
    for (const [fd, open] of this._fds) {
      if (!paths.has(open.path)) continue;
      this._fds.delete(fd);
      await vfs.close(open.handle);
    }
    const status = await applyFiles(vfs, bytes);
    if (status === STATUS.ok) { this._graphics.reset(true); this.resetAudio(); this.resetClipboard(); this.resetToasts(); }
    return status;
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
   * @param {number} handle the host fd
   * @param {number} request terminal control operation
   * @param {number} address payload/reply address
   * @param {number} length buffer size
   * @returns {number} mutation status, reply length, or a negative status
   */
  _control(handle, request, address, length) {
    const fd = Math.trunc(handle);
    const open = this._fds.get(fd);
    if (!open) return STATUS.badHandle;
    if (!Number.isSafeInteger(request) || request < 0 || !Number.isSafeInteger(length) || length < 0 ||
      !Number.isSafeInteger(address) || address < 0 || address + length > this._memory.byteLength) return STATUS.invalid;
    // Sound is an ordered device boundary, never terminal deferral by number.
    if (['audio','clipboard'].includes(this.fdDeviceIdentity(fd) ?? '')) this._terminalControl.submit();
    const key = `${SYSCALL.control}:${fd}:${request}:${address}:${length}`;
    return this._join(key, (entry) => {
      const buffer = this._memory.readBytes(address, length).slice();
      entry.deliver = (count) => {
        if (count > 0) this._memory.writeBytes(address, buffer.subarray(0, count));
      };
      const validate = (/** @type {number} */ count) => {
        if (!Number.isInteger(count) || count > length) return STATUS.invalid;
        return count;
      };
      const result = this._requireVfs('control').control(open.handle, request, buffer);
      if (result instanceof Promise) return result.then(validate);
      const count = validate(result);
      entry.deliver(count);
      return count;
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
        try {
          // Lookup, permission checks, replay keys and image write logs must
          // agree on the expanded virtual path, including raw syscall callers.
          return { path: normalize(expandHome(new TextDecoder().decode(new Uint8Array(bytes)))) };
        } catch {
          return { status: STATUS.invalid };
        }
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

  /** Owned high-level PNG request, joined once and delivered into retry memory.
   * @param {number} address reply address @param {Uint8Array} packet owned request */
  _bitmapFile(address, packet, offset = 0, limit = 64) {
    const view = new DataView(packet.buffer, offset);
    const op = view.getUint32(4, true), target = view.getUint32(0, true);
    let path;
    try {
      if (packet.length - offset > 1012 || !target || view.getUint32(8, true) !== 0) return STATUS.invalid;
      path = new TextDecoder('utf-8', { fatal:true }).decode(packet.subarray(12 + offset));
      if (!path || path.includes('\0') || (!path.startsWith('/') && path !== '~' && !path.startsWith('~/'))) return STATUS.invalid;
      path = normalize(expandHome(path));
    } catch { return STATUS.invalid; }
    const key = `bitmap:${offset}:${limit}:${op}:${target}:${address}:${path}`;
    return this._join(key, entry => {
      if (this._graphics.call(10, new Uint8Array()) < 0) return STATUS.invalid;
      try {
        /** @param {ReturnType<BitmapFiles['begin']>} started */
        const run = started => {
          entry.deliver = status => {
            if (status > 0) {
              view.setUint32(8, this.bitmapFiles.accept(started.transaction), true);
              this._memory.writeBytes(address, packet);
            }
          };
          return started.work.then(status => status < 0 ? status : packet.length);
        };
        return this.bitmapFiles.policy
          ? this.bitmapFiles.beginAdmitted(op, target, path, limit).then(run, () => STATUS.invalid)
          : run(this.bitmapFiles.begin(op, target, path, undefined, limit));
      } catch { return STATUS.invalid; }
    });
  }
  /** Cancel only provisional file work, never committed image handles. */
  cancelBitmapFiles() {
    const cancelled = this.bitmapFiles.cancel();
    for (const key of this._inFlight.keys()) if (key.startsWith('bitmap:')) this._inFlight.delete(key);
    return cancelled;
  }

  /** Drop only listing retries; generic device opens retain their continuation. */
  cancelListings() {
    const pending = this._listings.size > 0;
    for (const [key, controller] of this._listings) {
      controller.abort();
      this._inFlight.delete(key);
    }
    this._listings.clear();
    for (const [fd, open] of this._fds) if (open.flags === 65537) {
      this._vfs?.close(open.handle);
      this._fds.delete(fd);
    }
    return pending;
  }

  /** CLOSE every file this machine opened: a halted machine holds nothing open. */
  closeFiles() {
    this.cancelListings();
    this.resetToasts();
    this.resetClipboard();
    this._graphics.reset();
    this.cancelFrameWait();
    for (const release of this._consoleMirrors) release();
    this.cancelRead();
    /** @type {import('./terminal-control.js').StateTerminal} */ (this._terminal).consoleInput?.reset();
    /** @type {import('./terminal-control.js').StateTerminal} */ (this._terminal).resetConsoleReservations?.();
    this._terminalBytes = new Uint8Array(0);
    for (const [, open] of this._fds) {
      this._vfs?.close(open.handle);
    }
    this._fds.clear();
    this._vfs?.resetAudio();
    // Calls still out answer into a table nobody reads, and `_takeHandle` closes
    // a handle that arrives after this point, so a halt leaves nothing open.
    this._inFlight.clear();
  }

  /** Accepted restore only; refused parsing/file application never calls this. */
  resetAudio() {
    for (const [fd,open] of this._fds) if (this.fdDeviceIdentity(fd) === 'audio') {
      this._vfs?.close(open.handle); this._fds.delete(fd);
    }
    this._vfs?.resetAudio();
  }
  cancelClipboard() { return this._vfs?.cancelClipboard() ?? false; }
  /** Datum/trap boundary: close private duplex operations, not ordinary
   * read-only ports (which retain their normal explicit close semantics). */
  finishClipboard() {
    this.cancelClipboard();
    for (const [fd,open] of [...this._fds]) if (open.flags===3 && this.fdDeviceIdentity(fd)==='clipboard') {
      this._close(fd);
      for (const key of this._inFlight.keys()) if (key.startsWith(`${SYSCALL.control}:${fd}:`)) this._inFlight.delete(key);
    }
  }
  resetClipboard() {
    const fds=new Set([...this._fds.keys()].filter(fd=>this.fdDeviceIdentity(fd)==='clipboard'));
    this._vfs?.resetClipboard();
    for (const fd of fds) {
      this._fds.delete(fd);
      for (const key of this._inFlight.keys()) if ([`${SYSCALL.control}:${fd}:`,`${SYSCALL.close}:${fd}`].some(prefix=>key.startsWith(prefix))) this._inFlight.delete(key);
    }
  }
  resetToasts(){
    for(const [fd,open] of this._fds)if(this._vfs?.deviceIdentity(open.handle)==='toast') {
      this._close(fd);
    }
    this._vfs?.resetToasts();
  }
}
