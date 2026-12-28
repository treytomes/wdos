import { deviceListing } from '../listing.js';
/**
 * `/dev/proc`: native programs a person has allowed, as folders of files.
 * docs/fs.md, "The program device", is the design; this is it.
 *
 * Opening `clone` makes a run, numbered from 1 and never reused, whose folder
 * is `<n>/`:
 *
 * - `ctl`: reading answers `<n>`; writing gives commands, one a line:
 *   `program <name>`, `arg <text>` (the rest of the line as it is, spaces and
 *   all) and `kill`. The open `clone` is this file. A write is taken whole or
 *   not at all, a line the device does not know is `-7`, and `program` and
 *   `arg` are `-7` once the program has started.
 * - `stdin`: opened to write, or to read and write as
 *   `open-input-output-file` opens it, though it is never read. Written
 *   before the start, it is kept and given to the program first; written after, it reaches the program at once, the write waiting
 *   while the program does not read. Standard input is closed when the last
 *   `stdin` handle closes after the start, or at the start when none is open.
 * - `stdout`: the first open starts the program, and answers once it has
 *   started or could not (`-7`, `status` saying why). Reads answer what it has
 *   written as it comes, wait while it has written nothing new, and end at
 *   its exit.
 * - `stderr`: its error output, the same way. An open before the start waits
 *   for it.
 * - `status`: `ready`, `running`, `exit <code>`, `killed`, or `error` and why,
 *   as things stood when it was opened.
 * - `wait`: the same, once the program has ended: the open waits for the
 *   start, then for the end, as Plan 9's `/proc/n/wait` does. A program can
 *   close its output and run on, so the end of `stdout` is not its end.
 *
 * A run lives while any handle on it or in it is open; with the last, a
 * program still running is killed. Sixteen runs may be open at once (`-5`
 * past them), and `stdin` holds up to `limit` bytes before the start.
 *
 * The transport is handed in by the page, so a pace drives this against a
 * fake and nothing here knows Tauri. Every answer that waits on it is a
 * promise, which the kernel sees as `-1` and asks again for.
 */

import { OPEN, SEEK, STATUS } from '../status.js';

/** @typedef {import('../vfs.js').Provider} Provider */
/** @typedef {import('../../os/native.js').ProcTransport} ProcTransport */
/** @typedef {import('../../os/native.js').ProcStatus} ProcStatus */

/**
 * One run, as the device keeps it.
 *
 * @typedef {object} Run
 * @property {number} number its folder's number
 * @property {string | null} program the name `program` gave
 * @property {string[]} args the arguments, in order
 * @property {Uint8Array} input what `stdin` held before the start
 * @property {number} inputLength how much of `input` is in use
 * @property {number} writers `stdin` handles open
 * @property {boolean} inputClosed whether the program's standard input is closed
 * @property {Promise<number> | null} starting the start, once asked for
 * @property {(() => void)[]} waiting opens of `stderr` waiting for the start to be asked for
 * @property {number | null} id the transport's number, once started
 * @property {string | null} failure why the start failed, if it did
 * @property {number} handles handles open on it or in it
 * @property {boolean} gone whether it was let go
 */

/**
 * What a handle is open on.
 *
 * @typedef {'root' | 'folder' | 'ctl' | 'stdin' | 'stdout' | 'stderr' | 'status' | 'wait'} Kind
 */

/**
 * One open handle.
 *
 * @typedef {object} Handle
 * @property {Kind} kind what it is open on
 * @property {Run | null} run its run
 * @property {number} flags bits from {@link OPEN}
 * @property {number} offset bytes read or written
 * @property {Uint8Array | null} text what `status` or `wait` read when opened
 */

const EMPTY = new Uint8Array(0);

/** A run's files, in the order a folder lists them. */
const FILES = /** @type {const} */ (['ctl', 'stdin', 'stdout', 'stderr', 'status', 'wait']);

/** A program's name: the bridge's rule, said here first. */
const NAME = /^[A-Za-z0-9._-]{1,64}$/u;

/**
 * A path's components, or null when one climbs.
 *
 * @param {string} path absolute path in the provider's namespace
 * @returns {string[] | null} its components
 */
function componentsOf(path) {
  const parts = path.split('/').filter((part) => part !== '' && part !== '.');
  return parts.includes('..') ? null : parts;
}

/**
 * `bytes` appended to the first `length` bytes of `into`, growing it.
 *
 * @param {Uint8Array} into what holds the bytes so far
 * @param {number} length how many are in use
 * @param {Uint8Array} bytes what to append
 * @returns {Uint8Array} the holder, perhaps a new one
 */
function grown(into, length, bytes) {
  if (length + bytes.length <= into.length) {
    into.set(bytes, length);
    return into;
  }
  const next = new Uint8Array(Math.max(length + bytes.length, into.length * 2, 64));
  next.set(into.subarray(0, length));
  next.set(bytes, length);
  return next;
}

/**
 * The status a transport's failure means: `-5` past its runs, `-2` for a run
 * it no longer has, and `-7` for the rest.
 *
 * @param {unknown} error what the transport rejected with
 * @returns {number} a negative {@link STATUS}
 */
function statusOf(error) {
  const kind = typeof error === 'object' && error !== null ? /** @type {{ kind?: unknown }} */ (error).kind : undefined;
  if (kind === 'limit') return STATUS.noSpace;
  if (kind === 'gone') return STATUS.notFound;
  return STATUS.invalid;
}

/**
 * Words for a person from a transport's failure.
 *
 * @param {unknown} error what the transport rejected with
 * @returns {string} the words, on one line
 */
function wordsOf(error) {
  const words = error instanceof Error ? error.message : String(error);
  return words.replace(/\s+/gu, ' ').trim();
}

/** @implements {Provider} */
export class ProcProvider {
  /** @type {ProcTransport} */
  #transport;

  /** @type {number} */
  #limit;

  /** @type {number} */
  #most;

  /** @type {Map<number, Handle>} */
  #handles = new Map();

  #next = 1;

  /** @type {Map<number, Run>} */
  #runs = new Map();

  #nextRun = 1;

  /**
   * @param {object} options what the device runs through
   * @param {ProcTransport} options.transport the program bridge
   * @param {number} [options.limit=4194304] the most `stdin` holds before the start
   * @param {number} [options.runs=16] how many runs may be open at once
   */
  constructor({ transport, limit = 4 * 1024 * 1024, runs = 16 }) {
    if (transport === undefined || transport === null) throw new TypeError('ProcProvider needs a transport');
    if (!Number.isSafeInteger(limit) || limit < 1) throw new TypeError('invalid program input limit');
    if (!Number.isSafeInteger(runs) || runs < 1) throw new TypeError('invalid number of runs');
    this.#transport = transport;
    this.#limit = limit;
    this.#most = runs;
  }

  /** @returns {number} how many handles are open */
  get openHandles() {
    return this.#handles.size;
  }

  /** @returns {number} how many runs are open */
  get openRuns() {
    return this.#runs.size;
  }

  /** @param {string} path */
  listing(path) {
    const parts = componentsOf(path);
    if (!parts) return STATUS.invalid;
    return deviceListing(parts, [...this.#runs.keys()].sort((a,b) => a-b), FILES);
  }

  /**
   * Open the root, `clone`, a run's folder or one of its files.
   *
   * @param {string} path absolute path in the provider's namespace
   * @param {number} [flags=OPEN.read] bits from {@link OPEN}
   * @returns {number | Promise<number>} a handle, or a negative {@link STATUS}
   */
  open(path, flags = OPEN.read) {
    const writing = (flags & OPEN.write) !== 0;
    const parts = componentsOf(path);
    if (parts === null) return STATUS.invalid;
    if (parts.length === 0) return writing ? STATUS.isDirectory : this.#handle('root', null, flags);

    const first = /** @type {string} */ (parts[0]);
    if (first === 'clone') {
      if (parts.length > 1) return STATUS.notDirectory;
      const run = this.#make();
      return run === null ? STATUS.noSpace : this.#handle('ctl', run, flags);
    }
    const run = /^[1-9]\d*$/u.test(first) ? this.#runs.get(Number(first)) : undefined;
    if (run === undefined) return STATUS.notFound;
    const rest = parts.slice(1);
    if (rest.length === 0) return writing ? STATUS.isDirectory : this.#handle('folder', run, flags);

    const file = /** @type {string} */ (rest[0]);
    if (!(/** @type {readonly string[]} */ (FILES).includes(file))) return STATUS.notFound;
    if (rest.length > 1) return STATUS.notDirectory;
    const kind = /** @type {Kind} */ (file);

    if (kind === 'ctl') return this.#handle('ctl', run, flags);
    if (kind === 'stdin') {
      // Opened to write, or to read and write as `open-input-output-file`
      // opens it: that port writes through, where an output file port of the
      // compiled runtime gathers its text and writes it at its close.
      if (!writing || run.inputClosed) return STATUS.invalid;
      if ((flags & OPEN.truncate) !== 0 && run.starting === null) run.inputLength = 0;
      const handle = this.#handle('stdin', run, flags);
      run.writers += 1;
      return handle;
    }
    if (writing) return STATUS.invalid;
    if (kind === 'status') return this.#statusHandle(run, flags);
    if (kind === 'wait') return this.#waitHandle(run, flags);

    // `stdout` starts the program; `stderr` waits for the start. The open
    // holds the run while it waits, so a folder let go meanwhile — Host+C and
    // abort, say, while a program is found and allowed — is let go after it.
    if (kind === 'stderr' && run.starting === null) return this.#waitForStart(run, flags);
    const held = this.#handle(kind, run, flags);
    return this.#start(run).then((status) => {
      if (status !== STATUS.ok) {
        this.close(held);
        return status;
      }
      return held;
    });
  }

  /**
   * Make a run, unless as many are open as may be.
   *
   * @returns {Run | null} the run, or null when there is no room
   */
  #make() {
    if (this.#runs.size >= this.#most) return null;
    /** @type {Run} */
    const run = {
      number: this.#nextRun,
      program: null,
      args: [],
      input: EMPTY,
      inputLength: 0,
      writers: 0,
      inputClosed: false,
      starting: null,
      waiting: [],
      id: null,
      failure: null,
      handles: 0,
      gone: false,
    };
    this.#nextRun += 1;
    this.#runs.set(run.number, run);
    return run;
  }

  /**
   * Start a run's program, once: the same promise for every open that asks.
   *
   * @param {Run} run the run
   * @returns {Promise<number>} {@link STATUS.ok}, or why it did not start
   */
  #start(run) {
    if (run.starting !== null) return run.starting;
    run.starting = this.#started(run);
    for (const wake of run.waiting.splice(0)) wake();
    return run.starting;
  }

  /**
   * Ask the transport to start a run's program.
   *
   * @param {Run} run the run
   * @returns {Promise<number>} {@link STATUS.ok}, or why it did not start
   */
  #started(run) {
    if (run.program === null) {
      run.failure = 'no program: write "program <name>" to ctl first';
      return Promise.resolve(STATUS.invalid);
    }
    const closeInput = run.writers === 0;
    const input = run.input.slice(0, run.inputLength);
    run.input = EMPTY;
    run.inputLength = 0;
    return Promise.resolve()
      .then(() => this.#transport.start(/** @type {string} */ (run.program), run.args, input, closeInput))
      .then(
        (id) => {
          if (run.gone) {
            // Let go while it started: nobody is left to read it.
            this.#transport.close(id).catch(() => {});
            return STATUS.notFound;
          }
          run.id = id;
          run.inputClosed = closeInput;
          return STATUS.ok;
        },
        (error) => {
          run.failure = wordsOf(error);
          return statusOf(error);
        },
      );
  }

  /**
   * An open of `stderr` before the start: it waits until an open of `stdout`
   * starts the program.
   *
   * @param {Run} run the run
   * @param {number} flags bits from {@link OPEN}
   * @returns {Promise<number>} the handle, or why the start failed
   */
  #waitForStart(run, flags) {
    const held = this.#handle('stderr', run, flags);
    return new Promise((/** @type {(value: void) => void} */ wake) => {
      run.waiting.push(wake);
    })
      .then(() => /** @type {Promise<number>} */ (run.starting))
      .then((status) => {
        if (!this.#handles.has(held)) return STATUS.badHandle;
        if (status !== STATUS.ok) {
          this.close(held);
          return status;
        }
        return held;
      });
  }

  /**
   * Open `status`, reading how the run stands now.
   *
   * @param {Run} run the run
   * @param {number} flags bits from {@link OPEN}
   * @returns {number | Promise<number>} the handle
   */
  #statusHandle(run, flags) {
    /** @param {string} text @returns {number} */
    const opened = (text) => {
      const handle = this.#handle('status', run, flags);
      /** @type {Handle} */ (this.#handles.get(handle)).text = new TextEncoder().encode(text);
      return handle;
    };
    if (run.failure !== null) return opened(`error ${run.failure}`);
    if (run.starting === null) return opened('ready');
    return run.starting.then((status) => {
      if (status !== STATUS.ok || run.id === null) return opened(`error ${run.failure ?? 'the program did not start'}`);
      return this.#transport.status(run.id).then(
        (now) => opened(now.state === 'exit' ? `exit ${String(now.code)}` : now.state),
        (error) => opened(`error ${wordsOf(error)}`),
      );
    });
  }

  /**
   * Open `wait`: once the program has started and then ended, how it ended.
   * The open holds the run while it waits, so letting the folder go kills the
   * program, which ends the wait.
   *
   * @param {Run} run the run
   * @param {number} flags bits from {@link OPEN}
   * @returns {Promise<number>} the handle
   */
  #waitHandle(run, flags) {
    const held = this.#handle('wait', run, flags);
    /** @param {string} words @returns {number} */
    const answer = (words) => {
      const open = this.#handles.get(held);
      if (open === undefined) return STATUS.badHandle;
      open.text = new TextEncoder().encode(words);
      return held;
    };
    const started =
      run.starting !== null
        ? run.starting
        : new Promise((/** @type {(value: void) => void} */ wake) => {
            run.waiting.push(wake);
          }).then(() => /** @type {Promise<number>} */ (run.starting));
    return started.then((status) => {
      if (status !== STATUS.ok || run.id === null) return answer(`error ${run.failure ?? 'the program did not start'}`);
      return this.#transport.wait(run.id).then(
        (now) => answer(now.state === 'exit' ? `exit ${String(now.code)}` : now.state),
        (error) => answer(`error ${wordsOf(error)}`),
      );
    });
  }

  /**
   * Remember one open handle.
   *
   * @param {Kind} kind what it is open on
   * @param {Run | null} run its run
   * @param {number} flags bits from {@link OPEN}
   * @returns {number} its handle
   */
  #handle(kind, run, flags) {
    const handle = this.#next;
    this.#next += 1;
    this.#handles.set(handle, { kind, run, flags, offset: 0, text: null });
    if (run !== null) run.handles += 1;
    return handle;
  }

  /**
   * Let a run go when nothing holds it, killing its program if it runs.
   *
   * @param {Run} run the run
   */
  #release(run) {
    if (run.handles > 0 || run.gone) return;
    run.gone = true;
    this.#runs.delete(run.number);
    if (run.id !== null) this.#transport.close(run.id).catch(() => {});
  }

  /**
   * Close a handle. The last `stdin` handle after the start closes the
   * program's standard input, and the last handle on a run lets it go.
   *
   * @param {number} handle the handle to release
   * @returns {number} {@link STATUS.ok}, or {@link STATUS.badHandle}
   */
  close(handle) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    this.#handles.delete(handle);
    const run = open.run;
    if (run === null) return STATUS.ok;
    if (open.kind === 'stdin') {
      run.writers -= 1;
      if (run.writers === 0 && run.id !== null && !run.inputClosed) {
        run.inputClosed = true;
        this.#transport.closeInput(run.id).catch(() => {});
      }
    }
    run.handles -= 1;
    this.#release(run);
    return STATUS.ok;
  }

  /**
   * Read at a handle's offset and advance it. `stdout` and `stderr` answer the
   * program's output once there is some, and zero bytes at its end.
   *
   * @param {number} handle the open handle
   * @param {Uint8Array} buffer destination; `buffer.length` is the capacity
   * @returns {number | Promise<number>} bytes read, or a negative {@link STATUS}
   */
  read(handle, buffer) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind === 'root' || open.kind === 'folder') return STATUS.isDirectory;
    if (open.kind === 'stdin' || (open.flags & OPEN.read) === 0) return STATUS.invalid;
    const run = /** @type {Run} */ (open.run);
    if (open.kind === 'ctl' || open.kind === 'status' || open.kind === 'wait') {
      const text = open.kind === 'ctl' ? new TextEncoder().encode(String(run.number)) : /** @type {Uint8Array} */ (open.text);
      const count = Math.min(buffer.length, Math.max(0, text.length - open.offset));
      if (count > 0) buffer.set(text.subarray(open.offset, open.offset + count));
      open.offset += count;
      return count;
    }
    if (buffer.length === 0) return 0;
    if (run.id === null) return STATUS.invalid;
    return this.#transport.read(run.id, open.kind, buffer.length).then(
      (bytes) => {
        if (this.#handles.get(handle) !== open) return STATUS.badHandle;
        const count = Math.min(bytes.length, buffer.length);
        buffer.set(bytes.subarray(0, count));
        open.offset += count;
        return count;
      },
      (error) => statusOf(error),
    );
  }

  /**
   * Move a handle's offset. `ctl`, `status` and `wait` are text and seek anywhere in
   * it; a stream only tells where it is, since what was read is gone.
   *
   * @param {number} handle the open handle
   * @param {number} offset signed displacement
   * @param {number} [whence=SEEK.start] one of {@link SEEK}
   * @returns {number} the new absolute offset, or a negative {@link STATUS}
   */
  seek(handle, offset, whence = SEEK.start) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind === 'root' || open.kind === 'folder') return STATUS.isDirectory;
    if (!Number.isInteger(offset)) return STATUS.invalid;
    if (open.kind !== 'ctl' && open.kind !== 'status' && open.kind !== 'wait') {
      return whence === SEEK.current && offset === 0 ? open.offset : STATUS.invalid;
    }
    const run = /** @type {Run} */ (open.run);
    const length = open.kind === 'ctl' ? String(run.number).length : /** @type {Uint8Array} */ (open.text).length;
    let base;
    if (whence === SEEK.start) base = 0;
    else if (whence === SEEK.current) base = open.offset;
    else if (whence === SEEK.end) base = length;
    else return STATUS.invalid;
    const next = base + offset;
    if (next < 0) return STATUS.invalid;
    open.offset = next;
    return next;
  }

  /**
   * List the root — `clone` and the open runs — or a run's files.
   *
   * @param {number} handle a handle on the root or a folder
   * @param {number} index which entry
   * @param {Uint8Array} buffer destination for the name's bytes
   * @returns {number} name bytes written, zero at the end, or a negative {@link STATUS}
   */
  scan(handle, index, buffer) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind !== 'root' && open.kind !== 'folder') return STATUS.notDirectory;
    if (!Number.isInteger(index) || index < 0) return STATUS.invalid;
    const names =
      open.kind === 'root'
        ? ['.', '..', 'clone', ...[...this.#runs.keys()].sort((a, b) => a - b).map(String)]
        : ['.', '..', ...FILES];
    const name = names[index];
    if (name === undefined) return STATUS.ok;
    const bytes = new TextEncoder().encode(name);
    const count = Math.min(bytes.length, buffer.length);
    buffer.set(bytes.subarray(0, count));
    return count;
  }

  /**
   * Write `ctl`'s commands, or bytes for the program's standard input.
   *
   * @param {number} handle the handle to write to
   * @param {Uint8Array} bytes what to write
   * @returns {number | Promise<number>} the bytes taken, or a negative {@link STATUS}
   */
  write(handle, bytes) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind === 'root' || open.kind === 'folder') return STATUS.isDirectory;
    const run = open.run;
    if (run === null || (open.flags & OPEN.write) === 0) return STATUS.invalid;
    if (open.kind === 'ctl') return this.#command(run, bytes);
    if (open.kind !== 'stdin') return STATUS.invalid;
    if (run.starting === null) {
      if (run.inputLength + bytes.length > this.#limit) return STATUS.noSpace;
      run.input = grown(run.input, run.inputLength, bytes);
      run.inputLength += bytes.length;
      open.offset += bytes.length;
      return bytes.length;
    }
    return run.starting.then((status) => {
      if (status !== STATUS.ok || run.id === null || run.inputClosed) return STATUS.invalid;
      if (bytes.length === 0) return 0;
      return this.#transport.write(run.id, bytes.slice()).then(
        () => {
          open.offset += bytes.length;
          return bytes.length;
        },
        (error) => statusOf(error),
      );
    });
  }

  /**
   * Take a write to `ctl`: every line, or none of them.
   *
   * @param {Run} run the run
   * @param {Uint8Array} bytes the write
   * @returns {number} the bytes taken, or `-7` when a line was refused
   */
  #command(run, bytes) {
    /** @type {string} */
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return STATUS.invalid;
    }
    /** @type {((run: Run) => void)[]} */
    const changes = [];
    for (const raw of text.split('\n')) {
      const line = raw.replace(/\r$/u, '');
      if (line.trim() === '') continue;
      const change = this.#change(run, line);
      if (change === null) return STATUS.invalid;
      changes.push(change);
    }
    for (const change of changes) change(run);
    return bytes.length;
  }

  /**
   * What one `ctl` line does, or null when it is refused.
   *
   * @param {Run} run the run, whose state decides what may change
   * @param {string} line the line, without its break
   * @returns {((run: Run) => void) | null} the change it makes
   */
  #change(run, line) {
    // An argument is the rest of the line as it is, so one may hold spaces
    // at either end, or be empty.
    if (line === 'arg' || line.startsWith('arg ')) {
      if (run.starting !== null) return null;
      const argument = line.slice(4);
      return (into) => {
        into.args.push(argument);
      };
    }
    const trimmed = line.trim();
    const space = trimmed.search(/\s/u);
    const command = space < 0 ? trimmed : trimmed.slice(0, space);
    const argument = space < 0 ? '' : trimmed.slice(space).trim();
    if (command === 'program') {
      if (run.starting !== null || !NAME.test(argument) || argument === '.' || argument === '..') return null;
      return (into) => {
        into.program = argument;
      };
    }
    if (command === 'kill' && argument === '') {
      return (into) => {
        if (into.id !== null) this.#transport.kill(into.id).catch(() => {});
      };
    }
    return null;
  }

  /**
   * @param {string} _path what to make
   * @returns {number} `-7`: a run is made with `clone`
   */
  mkdir(_path) {
    return STATUS.invalid;
  }

  /**
   * @param {string} _path what to remove
   * @returns {number} `-7`: a run goes with its last handle
   */
  remove(_path) {
    return STATUS.invalid;
  }
}
