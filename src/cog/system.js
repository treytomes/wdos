/**
 * The machine's files, as the cog-lisp evaluator's host hooks: whole-file reads
 * and writes, existence, removal and listing, made through the ABI's numbered
 * file calls over one machine's syscall surface.
 *
 * The evaluator is synchronous and a mount may answer late (`-1`, pending), so
 * a call that has not answered stops the whole line with {@link Pending}. The
 * kernel runs the line again on a later tick, and this log answers every call
 * the line already made with what it answered then, so an `open` is not made
 * twice and a `read` hands back the same bytes. Only the call that was out is
 * asked again, and the host joins it to the request already in flight
 * ([docs/os.md](../../docs/os.md)).
 *
 * A file's bytes are cells, one character per byte, as the console reads and
 * writes them, so what a program writes to a file reads back the same and
 * prints the same.
 */

import { normalize } from '../fs/path.js';
import { ERRNO, OPEN, STATUS } from '../fs/status.js';
import { CARET_ORIGIN, READ_LINE, SYSCALL } from '../os/abi.js';
import { CogError, Pending, Transfer } from './errors.js';
import { HashTable, MString, UNSPECIFIED, list, sym } from './values.js';

/** Where paths and byte runs are staged in the machine's memory. */
export const ARENA_BASE = 0x2000;

/** A console read this form has asked for and not been answered yet. */
const WAITING = Symbol('waiting');

/** How many bytes the arena has: 256 for a path, the rest for a run of bytes. */
export const ARENA_SIZE = 4096;

/** The most file calls one line may make and still be replayed. */
const LINE_CALLS = 256;

/** The most bytes of `read` and `scan` answers one line may keep to replay. */
const LINE_BYTES = 1 << 20;

/** The most bytes a path may take, its NUL included. */
const PATH_ROOM = 256;

/**
 * One file call the line already made, and what it answered.
 *
 * @typedef {object} LoggedCall
 * @property {number} number the syscall
 * @property {number[]} args its four arguments, which a replay must repeat
 * @property {number} answer what it answered
 * @property {Uint8Array | null} bytes what a `read` or `scan` delivered
 */

/**
 * The words for a failed file call, as a program reads them in a condition:
 * `open-input-file: file not found: /tmp/x`, the way cog-lisp words its own.
 *
 * @type {Readonly<Record<number, string>>}
 */
export const REASONS = Object.freeze({
  [STATUS.pending]: 'no answer yet',
  [STATUS.notFound]: 'file not found',
  [STATUS.notDirectory]: 'not a directory',
  [STATUS.isDirectory]: 'is a directory',
  [STATUS.noSpace]: 'no space left',
  [STATUS.badHandle]: 'bad handle',
  [STATUS.invalid]: 'invalid path or name',
  [STATUS.busy]: 'busy',
});

/** A file call that failed: the path, and the status the host answered. */
export class FileFailure extends Error {
  /**
   * @param {string} path the path the call was about
   * @param {number} status the negative status
   */
  constructor(path, status) {
    const reason = REASONS[status] ?? ERRNO[status] ?? `status ${String(status)}`;
    super(`${reason}: ${path}`);
    this.path = path;
    this.status = status;
    /** the words, without the path: what a primitive puts between its name and the path */
    this.reason = reason;
  }
}

/** One machine's files, for one evaluator. */
export class HostFiles {
  /** @type {import('../os/host.js').Host} */
  #host;

  #pathAt;

  #dataAt;

  #capacity;

  /** The directory a relative path resolves against. */
  #cwd = '/';

  /** The directory the line started in, which a retry starts in again. */
  #lineCwd = '/';

  /** @type {LoggedCall[]} */
  #log = [];

  #cursor = 0;

  #logged = 0;

  /**
   * Whether this line has made more calls than can be replayed. From then on a
   * pending call is waited out by asking again at once rather than stopping a
   * line that could not be run again.
   */
  #stuck = false;

  /** Where `read_line` stages a typed line, and how long a line it takes. */
  #lineAt;

  #lineCapacity;

  /** @type {(string | null | typeof WAITING)[]} the lines this form read, in order */
  #lines = [];

  #lineCursor = 0;

  /**
   * @param {object} options where the files are
   * @param {import('../os/host.js').Host} options.host the machine's syscall surface
   * @param {number} [options.base] where the arena starts
   * @param {number} [options.size] how many bytes it has
   * @param {number} [options.lineAt] where `read_line` stages a typed line
   * @param {number} [options.lineCapacity] the longest line `read_line` takes
   */
  constructor({ host, base = ARENA_BASE, size = ARENA_SIZE, lineAt = 0, lineCapacity = 0 }) {
    this.#host = host;
    this.#pathAt = base;
    this.#dataAt = base + PATH_ROOM;
    this.#capacity = size - PATH_ROOM;
    this.#lineAt = lineAt;
    this.#lineCapacity = lineCapacity;
  }

  /** @returns {string} the current directory, absolute */
  get cwd() {
    return this.#cwd;
  }

  /** Start a new line: the log belongs to one line. */
  beginLine() {
    this.#log = [];
    this.#lines = [];
    this.#lineCursor = 0;
    this.#cursor = 0;
    this.#logged = 0;
    this.#stuck = false;
    this.#lineCwd = this.#cwd;
  }

  /** Run the same line again: keep what it was answered, from the top. */
  retryLine() {
    this.#cursor = 0;
    this.#lineCursor = 0;
    this.#cwd = this.#lineCwd;
  }

  /**
   * A line typed at the console, for `read-line` with no port. `read_line` is
   * polled, so a line still being typed stops the form (`Pending`) and the
   * kernel runs it again; the lines this form already read are answered from a
   * log, so one line is read once and a replay gets what the first pass got.
   *
   * @returns {string | null} the line without its break, `''` for one emptied
   *   with Escape, and null when the console gives no more lines
   * @throws {Pending} when no line is complete yet
   */
  consoleLine() {
    if (this.#lines.length <= this.#lineCursor) this.#lines.push(WAITING);
    const logged = this.#lines[this.#lineCursor];
    if (logged !== undefined && logged !== WAITING) {
      this.#lineCursor += 1;
      return logged;
    }
    const count = this.#host.syscall(SYSCALL.read_line, this.#lineAt, this.#lineCapacity, CARET_ORIGIN);
    if (count === READ_LINE.waiting) throw new Pending();
    let line = null;
    if (count > 0) {
      line = '';
      for (const byte of this.#host.memory.readBytes(this.#lineAt, count)) line += String.fromCharCode(byte);
    } else if (count === READ_LINE.empty) {
      line = '';
    }
    this.#lines[this.#lineCursor] = line;
    this.#lineCursor += 1;
    return line;
  }

  /**
   * A path made absolute against the current directory.
   *
   * @param {string} path what the program wrote
   * @returns {string} the absolute path
   * @throws {FileFailure} when it is not a path
   */
  resolve(path) {
    try {
      return normalize(path, this.#cwd);
    } catch {
      throw new FileFailure(path, STATUS.invalid);
    }
  }

  /**
   * Make one file call, replaying what this line was already answered.
   *
   * @param {number} number the syscall
   * @param {number} [first] its first argument
   * @param {number} [second] its second argument
   * @param {number} [third] its third argument
   * @param {number} [fourth] its fourth argument
   * @returns {number} the answer
   * @throws {Pending} when the call has not answered and the line can be run again
   */
  #call(number, first = 0, second = 0, third = 0, fourth = 0) {
    const args = [first, second, third, fourth];
    if (this.#stuck) return this.#host.syscall(number, first, second, third, fourth);

    const entry = this.#log[this.#cursor];
    if (entry !== undefined) {
      if (entry.number === number && entry.args.every((value, index) => value === args[index])) {
        this.#cursor += 1;
        if (entry.answer !== STATUS.pending) {
          if (entry.bytes !== null) this.#host.memory.writeBytes(this.#target(number, args), entry.bytes);
          return entry.answer;
        }
        const settled = this.#host.syscall(number, first, second, third, fourth);
        if (settled === STATUS.pending) throw new Pending();
        entry.answer = settled;
        entry.bytes = this.#delivered(number, args, settled);
        if (entry.bytes !== null) this.#logged += entry.bytes.length;
        return settled;
      }
      // The line did not make the same call this time: what the log holds from
      // here on belongs to another path through the line, so it goes.
      this.#log.length = this.#cursor;
      this.#logged = this.#log.reduce((sum, call) => sum + (call.bytes?.length ?? 0), 0);
    }

    const answer = this.#host.syscall(number, first, second, third, fourth);
    const bytes = this.#delivered(number, args, answer);
    if (this.#log.length >= LINE_CALLS || (bytes !== null && this.#logged + bytes.length > LINE_BYTES)) {
      this.#stuck = true;
    }
    this.#log.push({ number, args, answer, bytes });
    this.#cursor += 1;
    if (bytes !== null) this.#logged += bytes.length;
    if (answer === STATUS.pending && !this.#stuck) throw new Pending();
    return answer;
  }

  /**
   * Where a call that delivers bytes puts them: `read`'s second argument,
   * `scan`'s third.
   *
   * @param {number} number the syscall
   * @param {number[]} args its arguments
   * @returns {number} the address
   */
  #target(number, args) {
    return /** @type {number} */ (number === SYSCALL.scan ? args[2] : args[1]);
  }

  /**
   * A copy of what a `read` or `scan` delivered, to replay.
   *
   * @param {number} number the syscall
   * @param {number[]} args its arguments
   * @param {number} answer what it answered
   * @returns {Uint8Array | null} the bytes, or null for any other call
   */
  #delivered(number, args, answer) {
    if ((number !== SYSCALL.read && number !== SYSCALL.scan) || answer <= 0) return null;
    return this.#host.memory.readBytes(this.#target(number, args), answer).slice();
  }

  /**
   * Stage a path where `open` wants it, NUL-terminated.
   *
   * @param {string} path the absolute path
   * @returns {number} its address
   * @throws {FileFailure} when it does not fit
   */
  #stagePath(path) {
    const bytes = new TextEncoder().encode(path);
    if (bytes.length + 1 > PATH_ROOM) throw new FileFailure(path, STATUS.invalid);
    this.#host.memory.writeBytes(this.#pathAt, bytes);
    this.#host.memory.writeU8(this.#pathAt + bytes.length, 0);
    return this.#pathAt;
  }

  /**
   * Text read back from the arena, a character per byte.
   *
   * @param {number} length how many bytes
   * @returns {string} the text
   */
  #text(length) {
    let text = '';
    for (const byte of this.#host.memory.readBytes(this.#dataAt, length)) text += String.fromCharCode(byte);
    return text;
  }

  /**
   * Open a path, or fail with its status.
   *
   * @param {string} path the absolute path
   * @param {number} flags `OPEN`'s bits
   * @returns {number} the handle
   * @throws {FileFailure} when it will not open
   */
  #open(path, flags) {
    const fd = this.#call(SYSCALL.open, this.#stagePath(path), flags);
    if (fd < 0) throw new FileFailure(path, fd);
    return fd;
  }

  /**
   * A whole file's text.
   *
   * @param {string} path the file, absolute or relative to the current directory
   * @returns {string} its text
   * @throws {FileFailure} when it cannot be read
   */
  readFile(path) {
    const full = this.resolve(path);
    const fd = this.#open(full, OPEN.read);
    let text = '';
    for (;;) {
      const count = this.#call(SYSCALL.read, fd, this.#dataAt, this.#capacity);
      if (count < 0) {
        this.#call(SYSCALL.close, fd);
        throw new FileFailure(full, count);
      }
      if (count === 0) break;
      text += this.#text(count);
    }
    this.#call(SYSCALL.close, fd);
    return text;
  }

  /**
   * Replace a file's text, making the file when it is not there.
   *
   * @param {string} path the file
   * @param {string} text its new text; a character past 0xFF is written as `?`
   * @returns {void}
   * @throws {FileFailure} when it cannot be written
   */
  writeFile(path, text) {
    const full = this.resolve(path);
    const fd = this.#open(full, OPEN.write | OPEN.create | OPEN.truncate);
    for (let at = 0; at < text.length; at += this.#capacity) {
      const chunk = text.slice(at, at + this.#capacity);
      for (let i = 0; i < chunk.length; i += 1) {
        const code = chunk.charCodeAt(i);
        this.#host.memory.writeU8(this.#dataAt + i, code > 0xff ? 0x3f : code);
      }
      const count = this.#call(SYSCALL.write_file, fd, this.#dataAt, chunk.length);
      if (count < 0) {
        this.#call(SYSCALL.close, fd);
        throw new FileFailure(full, count);
      }
    }
    const status = this.#call(SYSCALL.close, fd);
    if (status < 0) throw new FileFailure(full, status);
  }

  /**
   * Whether anything, a file or a directory, is at a path.
   *
   * @param {string} path the path
   * @returns {boolean} whether it opens
   */
  exists(path) {
    let full;
    try {
      full = this.resolve(path);
    } catch {
      return false;
    }
    const fd = this.#call(SYSCALL.open, this.#stagePath(full), OPEN.read);
    if (fd < 0) return false;
    this.#call(SYSCALL.close, fd);
    return true;
  }

  /**
   * Remove a file or an empty directory.
   *
   * @param {string} path the path
   * @returns {void}
   * @throws {FileFailure} when it cannot be removed
   */
  remove(path) {
    const full = this.resolve(path);
    const status = this.#call(SYSCALL.unlink, this.#stagePath(full));
    if (status < 0) throw new FileFailure(full, status);
  }

  /**
   * Make a directory below one that is there.
   *
   * @param {string} path the new directory
   * @returns {void}
   * @throws {FileFailure} when it cannot be made
   */
  makeDirectory(path) {
    const full = this.resolve(path);
    const status = this.#call(SYSCALL.mkdir, this.#stagePath(full));
    if (status < 0) throw new FileFailure(full, status);
  }

  /**
   * The names in a directory, in the order the filesystem keeps them, without
   * `.` and `..`.
   *
   * @param {string} path the directory
   * @returns {string[]} its names
   * @throws {FileFailure} when it is not a directory that opens
   */
  list(path) {
    const full = this.resolve(path);
    const fd = this.#open(full, OPEN.read);
    /** @type {string[]} */
    const names = [];
    for (let index = 2; ; index += 1) {
      const count = this.#call(SYSCALL.scan, fd, index, this.#dataAt, this.#capacity);
      if (count < 0) {
        this.#call(SYSCALL.close, fd);
        throw new FileFailure(full, count);
      }
      if (count === 0) break;
      names.push(new TextDecoder().decode(this.#host.memory.readBytes(this.#dataAt, count)));
    }
    this.#call(SYSCALL.close, fd);
    return names;
  }

  /**
   * Whether a path is a directory: one answers `scan`, a file does not.
   *
   * @param {string} path the path
   * @returns {boolean} whether it is a directory
   */
  isDirectory(path) {
    let full;
    try {
      full = this.resolve(path);
    } catch {
      return false;
    }
    const fd = this.#call(SYSCALL.open, this.#stagePath(full), OPEN.read);
    if (fd < 0) return false;
    const entry = this.#call(SYSCALL.scan, fd, 0, this.#dataAt, this.#capacity);
    this.#call(SYSCALL.close, fd);
    return entry >= 0;
  }

  /**
   * Make a directory the current one.
   *
   * @param {string} path the directory
   * @returns {string} it, absolute
   * @throws {FileFailure} when it is not a directory
   */
  changeDirectory(path) {
    const full = this.resolve(path);
    const fd = this.#open(full, OPEN.read);
    const entry = this.#call(SYSCALL.scan, fd, 0, this.#dataAt, this.#capacity);
    this.#call(SYSCALL.close, fd);
    if (entry < 0) throw new FileFailure(full, entry);
    this.#cwd = full;
    return full;
  }
}

/**
 * Bind the procedures a program reaches the machine's directories with. cog-lisp
 * has files but no directories, so these are wdos's own; they fail as cog-lisp's
 * file procedures fail, with a condition `file-error?` answers and words such as
 * `directory-list: not a directory: /etc/init.lisp`.
 *
 * - `(current-directory)`: the directory a relative path starts from.
 * - `(change-directory path)`: make it another, and answer it, absolute.
 * - `(directory-list path)`: the names in a directory, without `.` and `..`.
 * - `(directory? path)`: whether a directory is there.
 * - `(make-directory path)`: make one below a directory that is there.
 *
 * @param {import('./interpreter.js').Interpreter} interp the session
 * @param {HostFiles} files the machine's files
 * @returns {void}
 */
export function installSystem(interp, files) {
  const env = new HashTable('eq');
  const key = sym('tab-width');
  env.map.set(key, { key, value: 8n });
  interp.defineGlobal(sym('*env*'), env);
  /**
   * @param {string} who the procedure
   * @param {import('./values.js').Value} value its argument
   * @returns {string} the path
   */
  const path = (who, value) => {
    if (!(value instanceof MString)) throw new CogError(`${who}: not a string: ${String(value)}`);
    return value.text;
  };
  /**
   * A call that turns a failed file call into cog-lisp's file error.
   *
   * @template T
   * @param {string} who the procedure
   * @param {() => T} body the call
   * @returns {T} what it answered
   */
  const guarded = (who, body) => {
    try {
      return body();
    } catch (error) {
      if (error instanceof FileFailure) throw new CogError(`${who}: ${error.reason}: ${error.path}`, 'LispFileError');
      if (error instanceof Transfer) throw error;
      throw error;
    }
  };
  interp.primitive('current-directory', 0, 0, () => new MString(files.cwd));
  interp.primitive('change-directory', 1, 1, ([p]) =>
    guarded('change-directory', () => new MString(files.changeDirectory(path('change-directory', p)))),
  );
  interp.primitive('directory-list', 1, 1, ([p]) =>
    guarded('directory-list', () => list(files.list(path('directory-list', p)).map((name) => new MString(name)))),
  );
  interp.primitive('directory?', 1, 1, ([p]) => files.isDirectory(path('directory?', p)));
  interp.primitive('make-directory', 1, 1, ([p]) =>
    guarded('make-directory', () => {
      files.makeDirectory(path('make-directory', p));
      return UNSPECIFIED;
    }),
  );
}
