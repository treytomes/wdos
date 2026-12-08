/**
 * The filesystem, as Lisp sees it: the ABI's file calls, a current directory and
 * an output fd, over one machine's syscall surface.
 *
 * Everything here answers a value: a failed call is `(errno not-found)`, never an
 * exception, so a program guards a call once and carries on. The only failures
 * that throw are a wrong argument type, which is a bug in the program rather than
 * something a disk did.
 *
 * Paths and byte runs are staged in a slice of the machine's own memory, which is
 * why a bridge needs a host: it is `write`/`read`/`scan` memory, not a string
 * buffer on the side.
 */

import { ERRNO, OPEN, STATUS } from '../fs/status.js';
import { normalize } from '../fs/path.js';
import { SYSCALL } from '../os/abi.js';
import { LChar, LSymbol, LispError, PendingCall, repr } from './values.js';

/** @typedef {import('./values.js').Ctx} Ctx */
/** @typedef {import('./session.js').LispSession} LispSession */
/** @typedef {import('./values.js').Env} Env */
/** @typedef {import('./values.js').LispValue} LispValue */

/** Where a bridge stages paths and bytes by default: past the REPL's own buffers. */
export const ARENA_BASE = 0x2000;

/** How many bytes a bridge stages at once, and the most one call moves. */
export const ARENA_SIZE = 4096;

/** The most file calls one line may make and still be replayed. */
const LINE_CALLS = 64;

/** The most bytes of `read` and `scan` answers one line may keep to replay. */
const LINE_BYTES = 32768;

/**
 * One file call the line already made, with the answer it got.
 *
 * `bytes` is what a `read` or a `scan` delivered into the kernel's memory, kept
 * so a replay can put it back: the call moved an offset, so asking again would
 * answer the next bytes, not those.
 *
 * @typedef {object} LoggedCall
 * @property {number} number the syscall, from {@link SYSCALL}
 * @property {number[]} args its four arguments, which must match on the replay
 * @property {number} answer what it answered
 * @property {Uint8Array | null} bytes what a read or scan delivered
 */

/**
 * The value a failed call answers: `(errno not-found)`.
 *
 * @param {number} status a negative {@link STATUS}
 * @returns {LispValue[]} the error value
 */
export function errnoValue(status) {
  return [new LSymbol('errno'), new LSymbol(ERRNO[status] ?? 'unknown')];
}

/**
 * The argument at a position, or a clear complaint: every primitive here checks
 * its own types, so a program that passes a symbol where a path goes hears about
 * it instead of writing to fd 0.
 *
 * @param {LispValue[]} args the call's arguments
 * @param {number} index which one
 * @param {string} who the primitive asking
 * @returns {LispValue} the argument
 * @throws {LispError} when it is missing
 */
function arg(args, index, who) {
  const value = args[index];
  if (value === undefined) throw new LispError(`${who}: missing argument ${String(index + 1)}`);
  return value;
}

/**
 * A number argument: an integer, and nothing clever.
 *
 * @param {LispValue[]} args the call's arguments
 * @param {number} index which one
 * @param {string} who the primitive asking
 * @returns {number} the integer
 * @throws {LispError} when it is not one
 */
function integer(args, index, who) {
  const value = arg(args, index, who);
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new LispError(`${who}: not an integer: ${repr(value)}`);
  }
  return value;
}

/**
 * A text argument: a string, which is what a path and a chunk both are.
 *
 * @param {LispValue[]} args the call's arguments
 * @param {number} index which one
 * @param {string} who the primitive asking
 * @returns {string} the text
 * @throws {LispError} when it is not text
 */
function text(args, index, who) {
  const value = arg(args, index, who);
  if (typeof value === 'string') return value;
  if (value instanceof LChar) return value.value;
  throw new LispError(`${who}: expected a string, got ${repr(value)}`);
}

/**
 * One machine's filesystem, as the primitives a Lisp program calls.
 *
 * A bridge owns the current directory and the output fd, so `(cd "/dev")` and
 * `(write (current-output) "x")` mean something without the evaluator knowing
 * what a file is.
 */
export class FileBridge {
  /** @type {import('../os/host.js').Host} */
  #host;

  /** Byte offset paths are staged at. */
  #pathAt;

  /** Byte offset byte runs are staged at. */
  #dataAt;

  /** How many bytes one staged run may take. */
  #capacity;

  /** The directory relative paths resolve against. */
  #cwd = '/';

  /** The fd text output goes to, or -1 when the machine has no console device. */
  #output = -1;

  /** @type {LispSession | null} the session `(load)` evaluates in, or null while the bridge is standalone. */
  #session = null;

  /** @type {LoggedCall[]} the calls this line has made, in the order it made them. */
  #log = [];

  /** Which logged call the current attempt has reached. */
  #cursor = 0;

  /** How many bytes of read and scan answers the log holds. */
  #logged = 0;

  /**
   * Whether this line has grown past what can be replayed. From then on a `-1`
   * is reported to the program as `(errno pending)` instead of stopping the
   * line: a line that cannot be run again must not be stopped for one.
   */
  #stuck = false;

  /**
   * @param {object} options what the bridge reads and writes through
   * @param {import('../os/host.js').Host} options.host the machine's syscall surface
   * @param {number} [options.base=ARENA_BASE] where its arena starts
   * @param {number} [options.size=ARENA_SIZE] how many bytes the arena has
   */
  constructor({ host, base = ARENA_BASE, size = ARENA_SIZE }) {
    this.#host = host;
    this.#pathAt = base;
    this.#dataAt = base + 256;
    this.#capacity = size - 256;
    this.#output = this.#openConsole();
  }

  /** @returns {string} the current directory, absolute */
  get cwd() {
    return this.#cwd;
  }

  /** @returns {number} the fd text output goes to, or -1 when there is none */
  get output() {
    return this.#output;
  }

  /**
   * Open `/dev/console` for writing, so output has an fd like any other stream.
   *
   * @returns {number} its fd, or -1 when the machine has no console device
   */
  #openConsole() {
    const fd = this.#file(SYSCALL.open, this.#stagePath('/dev/console'), OPEN.write);
    return fd < 0 ? -1 : fd;
  }

  /**
   * Stage a path in the arena, NUL-terminated, where `open` wants it.
   *
   * @param {string} path the path to stage
   * @returns {number} its address
   * @throws {LispError} when it will not fit
   */
  #stagePath(path) {
    const bytes = new TextEncoder().encode(path);
    if (bytes.length + 1 > 256) throw new LispError(`path too long: ${repr(path)}`);
    this.#host.memory.writeBytes(this.#pathAt, bytes);
    this.#host.memory.writeU8(this.#pathAt + bytes.length, 0);
    return this.#pathAt;
  }

  /**
   * Stage a run of text as cells: one byte per character, the encoding the
   * console reads and writes.
   *
   * @param {string} value the text to stage
   * @returns {number} how many bytes it took
   * @throws {LispError} when the run is longer than the arena
   */
  #stageBytes(value) {
    if (value.length > this.#capacity) {
      throw new LispError(`write: ${String(value.length)} bytes is more than one call moves`);
    }
    let at = 0;
    for (const char of value) {
      this.#host.memory.writeU8(this.#dataAt + at, char.charCodeAt(0) & 0xff);
      at += 1;
    }
    return at;
  }

  /** Start a fresh line: the log belongs to the line being evaluated, not the session. */
  beginLine() {
    this.#log = [];
    this.#cursor = 0;
    this.#logged = 0;
    this.#stuck = false;
  }

  /** Run the same line again: keep what it already answered, and start at the top. */
  retryLine() {
    this.#cursor = 0;
  }

  /**
   * Make one file syscall, replaying what this line already answered.
   *
   * A call the line made before is answered from the log rather than made again,
   * so a write, an unlink or a console write happens exactly once however many
   * attempts a line takes. A call that has not answered yet stops the attempt
   * with {@link PendingCall}; the next attempt reaches it again, and the host
   * joins it to the request already in flight.
   *
   * @param {number} number the syscall, from {@link SYSCALL}
   * @param {number} [first=0] its first argument
   * @param {number} [second=0] its second argument
   * @param {number} [third=0] its third argument
   * @param {number} [fourth=0] its fourth argument
   * @returns {number} the call's answer
   * @throws {PendingCall} when the call has not answered and the line can be run again
   */
  #file(number, first = 0, second = 0, third = 0, fourth = 0) {
    if (this.#stuck) return this.#host.syscall(number, first, second, third, fourth);

    const args = [first, second, third, fourth];
    const entry = this.#log[this.#cursor];
    if (entry) {
      if (entry.number === number && entry.args.every((value, index) => value === args[index])) {
        this.#cursor += 1;
        if (entry.answer !== STATUS.pending) {
          if (entry.bytes) this.#host.memory.writeBytes(second, entry.bytes);
          return entry.answer;
        }

        // This is the call the line stopped on. Ask again: the host joins it to
        // the request the first attempt started, so nothing opens twice.
        const settled = this.#host.syscall(number, first, second, third, fourth);
        if (settled === STATUS.pending) throw new PendingCall();
        const delivered = (number === SYSCALL.read || number === SYSCALL.scan) && settled > 0;
        entry.answer = settled;
        entry.bytes = delivered ? this.#host.memory.readBytes(second, settled).slice() : null;
        if (entry.bytes) this.#logged += entry.bytes.length;
        return settled;
      }
      // The line did not make the same calls twice. Nothing after this point can
      // be replayed, so the log is dropped and this call starts the line again.
      this.beginLine();
    }

    const answer = this.#host.syscall(number, first, second, third, fourth);
    const delivering = (number === SYSCALL.read || number === SYSCALL.scan) && answer > 0;
    const bytes = delivering ? this.#host.memory.readBytes(second, answer).slice() : null;

    if (this.#cursor >= LINE_CALLS || (bytes !== null && this.#logged + bytes.length > LINE_BYTES)) {
      this.#stuck = true;
    }
    if (answer === STATUS.pending && !this.#stuck) {
      this.#log.push({ number, args, answer, bytes: null });
      this.#cursor += 1;
      throw new PendingCall();
    }

    this.#log.push({ number, args, answer, bytes });
    this.#cursor += 1;
    if (bytes) this.#logged += bytes.length;
    return answer;
  }

  /**
   * Read a staged run back as text, one character per cell.
   *
   * @param {number} length how many bytes to read
   * @returns {string} the text
   */
  #readBytes(length) {
    let text = '';
    for (const byte of this.#host.memory.readBytes(this.#dataAt, length)) {
      text += String.fromCharCode(byte);
    }
    return text;
  }

  /**
   * Read a whole file into text.
   *
   * @param {string} path the file to read
   * @returns {{ status: number, text: string }} zero and its text, or a status and `''`
   */
  #readFile(path) {
    const fd = this.#file(SYSCALL.open, this.#stagePath(path), OPEN.read);
    if (fd < 0) return { status: fd, text: '' };

    let source = '';
    for (let chunk = 0; chunk < 256; chunk += 1) {
      const count = this.#file(SYSCALL.read, fd, this.#dataAt, this.#capacity);
      if (count < 0) {
        this.#file(SYSCALL.close, fd);
        return { status: count, text: '' };
      }
      if (count === 0) break;
      source += this.#readBytes(count);
      if (count < this.#capacity) break;
    }
    this.#file(SYSCALL.close, fd);
    return { status: STATUS.ok, text: source };
  }

  /**
   * Resolve a path against the current directory.
   *
   * @param {string} path what the program wrote
   * @returns {string} the absolute path
   * @throws {LispError} when the path is not one
   */
  #resolve(path) {
    try {
      return normalize(path, this.#cwd);
    } catch {
      throw new LispError(`not a path: ${repr(path)}`);
    }
  }

  /**
   * Bind the primitives on an environment.
   *
   * @param {Env} env the base environment to add them to
   * @param {LispSession | null} [session] the session `(load)` runs its files in,
   *   so a script is read and evaluated in the environment it was loaded from
   * @returns {void}
   */
  install(env, session = null) {
    this.#session = session;
    /**
     * @param {string} name the name a program calls it by
     * @param {number} min fewest arguments it accepts
     * @param {number} max most arguments it accepts
     * @param {(args: LispValue[], ctx: Ctx) => LispValue} fn what it does
     * @returns {void}
     */
    const def = (name, min, max, fn) => {
      env.define(name, { kind: 'primitive', name, min, max, fn });
    };

    def('open', 2, 2, (args) => {
      const path = this.#resolve(text(args, 0, 'open'));
      const flags = integer(args, 1, 'open');
      const fd = this.#file(SYSCALL.open, this.#stagePath(path), flags);
      return fd < 0 ? errnoValue(fd) : fd;
    });

    def('close', 1, 1, (args) => {
      const status = this.#file(SYSCALL.close, integer(args, 0, 'close'));
      return status < 0 ? errnoValue(status) : true;
    });

    def('read', 2, 2, (args) => {
      const fd = integer(args, 0, 'read');
      const wanted = integer(args, 1, 'read');
      if (wanted < 0) throw new LispError(`read: a negative count: ${String(wanted)}`);
      const count = this.#file(
        SYSCALL.read,
        fd,
        this.#dataAt,
        Math.min(wanted, this.#capacity),
      );
      return count < 0 ? errnoValue(count) : this.#readBytes(count);
    });

    def('write', 2, 2, (args) => {
      const fd = integer(args, 0, 'write');
      const length = this.#stageBytes(text(args, 1, 'write'));
      if (length === 0) return 0;
      const count = this.#file(SYSCALL.write_file, fd, this.#dataAt, length);
      return count < 0 ? errnoValue(count) : count;
    });

    def('seek', 3, 3, (args) => {
      const offset = this.#file(
        SYSCALL.seek,
        integer(args, 0, 'seek'),
        integer(args, 1, 'seek'),
        integer(args, 2, 'seek'),
      );
      return offset < 0 ? errnoValue(offset) : offset;
    });

    def('scan', 2, 2, (args) => {
      const fd = integer(args, 0, 'scan');
      const index = integer(args, 1, 'scan');
      if (index < 0) throw new LispError(`scan: a negative index: ${String(index)}`);
      const count = this.#file(SYSCALL.scan, fd, index, this.#dataAt, this.#capacity);
      return count < 0 ? errnoValue(count) : this.#readBytes(count);
    });

    def('unlink', 1, 1, (args) => {
      const path = this.#resolve(text(args, 0, 'unlink'));
      const status = this.#file(SYSCALL.unlink, this.#stagePath(path));
      return status < 0 ? errnoValue(status) : true;
    });

    def('cd', 1, 1, (args) => {
      const path = this.#resolve(text(args, 0, 'cd'));
      const fd = this.#file(SYSCALL.open, this.#stagePath(path), OPEN.read);
      if (fd < 0) return errnoValue(fd);

      // Only a directory can be listed, so the probe that tells a directory from a
      // file is `scan`: a file answers not-a-directory and the directory stays.
      const entry = this.#file(SYSCALL.scan, fd, 0, this.#dataAt, this.#capacity);
      const status = this.#file(SYSCALL.close, fd);
      if (entry < 0) return errnoValue(entry);
      if (status < 0) return errnoValue(status);

      this.#cwd = path;
      return path;
    });

    def('load', 1, 1, (args, ctx) => {
      const path = this.#resolve(text(args, 0, 'load'));
      const file = this.#readFile(path);
      if (file.status !== STATUS.ok) return errnoValue(file.status);
      if (this.#session === null) throw new LispError('load: this bridge has no session to read into');

      const result = this.#session.evaluate(file.text);
      for (const line of result.lines) ctx.out.push(line.text);
      if (result.error !== null) throw new LispError(`${path}: ${result.error}`);
      return true;
    });

    def('cwd', 0, 0, () => this.#cwd);

    def('pwd', 0, 0, (_args, ctx) => {
      ctx.out.push(this.#cwd);
      return [];
    });

    def('current-output', 0, 0, () => this.#output);

    def('set-output!', 1, 1, (args) => {
      const previous = this.#output;
      this.#output = integer(args, 0, 'set-output!');
      return previous;
    });

    def('errno?', 1, 1, (args) => {
      const value = args[0];
      return Array.isArray(value) && value.length === 2 && isErrnoHead(value[0]);
    });

    def('errno-symbol', 1, 1, (args) => {
      const value = args[0];
      if (!Array.isArray(value) || value.length !== 2 || !isErrnoHead(value[0])) {
        throw new LispError(`errno-symbol: not an errno: ${repr(value ?? [])}`);
      }
      const code = value[1];
      return code ?? new LSymbol('unknown');
    });
  }
}

/**
 * Whether a value is the `errno` head of an error value.
 *
 * @param {LispValue | undefined} value the value to test
 * @returns {boolean} true for the symbol `errno`
 */
function isErrnoHead(value) {
  return value instanceof LSymbol && value.name === 'errno';
}
