/**
 * The compiled REPL's machine in a worker: TODO.md, E7, "The machine in a
 * worker". This is the worker's half; `repl-worker-kernel.js` is the page's.
 *
 * The worker holds the runtime and the compiler linked into its session, and
 * runs the REPL as a loop that reads a line, runs it and reads the next. A call
 * that only the page can make (the console's line, the machine's files, `exit`)
 * is posted to the page, and the worker blocks on `Atomics.wait` until the page
 * answers. A file call the machine answers late (`-1`, pending) is retried by
 * the page until it has an answer. So a file in the browser's store reads
 * like any other: a prompt on the page's thread, which cannot wait, would have
 * to give up or replay the line, which is why there is none.
 *
 * The protocol, after the page's `start` message:
 *
 * - `{ type: 'write', bytes }`: console output, as the runtime's write (1)
 *   hands it over, posted without waiting. Messages keep their order, so it
 *   reaches the console before any later call.
 * - `{ type: 'environment', tabWidth }`: the effective width from *env*;
 *   posted without waiting, after earlier output was flushed, before later output.
 * - `{ type: 'call', number, args, payload }`: a machine call, with a payload of
 *   bytes for the page to stage (a path, or a piece of a file being written).
 *   The page writes the answer at `control[1]` and any bytes it delivers at the
 *   start of `data`, then sets `control[0]` and wakes the worker.
 * - `{ type: 'exit', status }`: the REPL called `exit`, or the session did not
 *   start; the machine halts.
 * - `{ type: 'reboot' }`: the REPL called `reboot`; the page halts this machine
 *   and boots a fresh one, which takes this worker with it.
 * - `{ type: 'fault', message }`: the module trapped.
 *
 * `math` (23) and `run_module` (17) never leave the worker: the first is
 * JavaScript's `Math`, and the second links a line against the runtime here.
 *
 * The break loop reads its own lines (`read_line`, 6, with the runtime's
 * address and capacity), as the loop below does, through the page. A
 * capacity of 0 only asks whether the console gives lines: 0 when the session
 * is interactive, as the page's is, and -1 when it is not, as typed
 * transcripts are, which then have no break loop.
 *
 * Nor does `interrupted` (24): the page sets `control[2]` when Ctrl+C is
 * pressed while a line runs, and the worker reads it and clears it, without
 * waiting. A trap (a stack overflow, or a bug the compiler let through) ends
 * the call into the runtime with a JavaScript error. The worker stages its
 * words and calls the runtime's `reset`, which reports it and puts the top
 * level back, and the session goes on.
 */

import { createIdentity } from './identity.js';
import { mathCall } from './math.js';
import { READ_LINE, SYSCALL } from '../os/abi.js';

/** Where the runtime takes a typed line, in its own memory. */
const RUNTIME_LINE_AT = 8192;

/** The longest path, NUL included, the page stages. */
const PATH_ROOM = 256;

/** The status for a path too long to stage, as the machine words it. */
const INVALID = -7;

/**
 * What the page hands the worker to start it.
 *
 * @typedef {object} StartMessage
 * @property {'start'} type
 * @property {Uint8Array<ArrayBuffer>} runtime the runtime's module
 * @property {Uint8Array<ArrayBuffer>} compiler lib/compiler/, as a line of the runtime's own code
 * @property {string | null} init the file to load at boot, or null
 * @property {Int32Array<SharedArrayBuffer>} control 0: set when an answer is ready; 1: the answer;
 *   2: set by the page when Ctrl+C is pressed
 * @property {Uint8Array<SharedArrayBuffer>} data bytes the page delivers with an answer
 * @property {number} room the most file bytes one call carries either way
 * @property {boolean} [interactive] whether a person types the lines, so an
 *   error opens the break loop; true unless said
 */

/**
 * Run the session the start message describes, until it exits or the console
 * has no lines to give.
 *
 * @param {StartMessage} start the page's message
 * @returns {void}
 */
function run(start) {
  const { control, data } = start;
  const { room } = start;
  // Whether the compiler has joined the session, so an interrupt has a top
  // level to enter.
  let booted = false;
  /** @type {WebAssembly.Memory | null} */
  let memory = null;
  /** @type {WebAssembly.Exports | null} */
  let exports = null;
  const bytes = (/** @type {number} */ address, /** @type {number} */ length) =>
    new Uint8Array(/** @type {WebAssembly.Memory} */ (memory).buffer, address, length);

  /**
   * Ask the page to make a call, and wait for its answer.
   *
   * @param {number} number the machine's call
   * @param {number[]} args its numeric arguments
   * @param {Uint8Array} [payload] bytes for the page to stage
   * @returns {number} the answer
   */
  const call = (number, args, payload) => {
    Atomics.store(control, 0, 0);
    globalThis.postMessage({ type: 'call', number, args, payload });
    Atomics.wait(control, 0, 0);
    return Atomics.load(control, 1);
  };

  /**
   * A NUL-terminated path in the runtime's memory, NUL included, or null when
   * it is too long to stage.
   *
   * @param {number} address where it starts
   * @returns {Uint8Array | null} its bytes
   */
  const path = (address) => {
    const all = bytes(address, /** @type {WebAssembly.Memory} */ (memory).buffer.byteLength - address);
    const end = all.indexOf(0);
    return end < 0 || end + 1 > PATH_ROOM ? null : all.slice(0, end + 1);
  };

  // The host's identity, for the runtime's image writer (identity.js).
  const identity = createIdentity();

  const syscall = (
    /** @type {number} */ number,
    /** @type {number} */ a,
    /** @type {number} */ b,
    /** @type {number} */ c,
    /** @type {number} */ d,
  ) => {
    switch (number) {
      case 1:
        globalThis.postMessage({ type: 'write', bytes: bytes(a, b).slice() });
        return b;
      case SYSCALL.console_env:
        // Ordered with output, but not a blocking page call.
        globalThis.postMessage({ type: 'environment', tabWidth: a });
        return 0;
      case SYSCALL.open: {
        const staged = path(a);
        return staged === null ? INVALID : call(number, [b], staged);
      }
      case SYSCALL.unlink:
      case SYSCALL.mkdir: {
        const staged = path(a);
        return staged === null ? INVALID : call(number, [], staged);
      }
      case SYSCALL.read: {
        // read(handle, address, capacity)
        const count = call(number, [a, Math.min(c, room)]);
        if (count > 0) bytes(b, count).set(data.subarray(0, count));
        return count;
      }
      case SYSCALL.write_file: {
        // write_file(handle, address, count), a piece the size of the page's
        // staging room at a time; it answers the count, or the first failure.
        for (let done = 0; done < c; ) {
          const wrote = call(number, [a], bytes(b + done, Math.min(c - done, room)).slice());
          if (wrote < 0) return wrote;
          done += wrote;
        }
        return c;
      }
      case SYSCALL.scan: {
        // scan(handle, index, address, capacity): one entry's name.
        const count = call(number, [a, b, Math.min(d, room)]);
        if (count > 0) bytes(c, count).set(data.subarray(0, count));
        return count;
      }
      case SYSCALL.close:
        return call(number, [a]);
      case SYSCALL.image_files: {
        // image_files(stage, capacity, path): the files the session wrote, as
        // the page gathers them, a piece the size of its staging room at a
        // time; it answers the section's length, and each piece's.
        const staged = c === 0 ? new Uint8Array([0]) : path(c);
        if (staged === null) return INVALID;
        const total = call(number, [b], staged);
        if (total <= 0) return total;
        let done = Math.min(total, room);
        bytes(a, done).set(data.subarray(0, done));
        while (done < total) {
          const count = call(number, [b, done]);
          if (count <= 0) return count < 0 ? count : INVALID;
          bytes(a + done, count).set(data.subarray(0, count));
          done += count;
        }
        return total;
      }
      case SYSCALL.image_apply: {
        // image_apply(stage, length): the section handed to the page a piece
        // at a time; the last piece's answer is the tree's.
        let answer = 0;
        for (let done = 0; done < b; ) {
          const piece = bytes(a + done, Math.min(b - done, room)).slice();
          answer = call(number, [b, done], piece);
          if (answer < 0) return answer;
          done += piece.length;
        }
        return answer;
      }
      case SYSCALL.run_module:
        return link(bytes(a, b).slice());
      case SYSCALL.math:
        return mathCall(/** @type {WebAssembly.Memory} */ (memory), a, b);
      case SYSCALL.read_line: {
        // read_line(address, capacity, stop): a line for compiled code, for the
        // break loop or for a program's read. `stop` says a program's read may
        // be left by Ctrl+C, which the page needs to tell it from the prompt's
        // own read: that one is made by the loop below, with no arguments.
        if (start.interactive === false) return READ_LINE.unavailable;
        if (b === 0) return 0;
        const count = call(SYSCALL.read_line, [b, c]);
        if (count <= 0) return count;
        const length = Math.min(count, b);
        bytes(a, length).set(data.subarray(0, length));
        return length;
      }
      case SYSCALL.interrupted:
        return booted && Atomics.exchange(control, 2, 0) !== 0 ? 1 : 0;
      case SYSCALL.reboot:
        // The page halts this machine and boots another; this worker goes with
        // the one it was running.
        globalThis.postMessage({ type: 'reboot' });
        return 0;
      default:
        return -1;
    }
  };

  /**
   * Link a line's module against the runtime's exports and run it.
   *
   * @param {Uint8Array<ArrayBuffer>} line the module
   * @returns {number} what its `run` answered
   */
  const link = (line) => {
    const instance = new WebAssembly.Instance(new WebAssembly.Module(line), {
      env: { syscall, identity },
      rt: /** @type {WebAssembly.Exports} */ (exports),
    });
    return /** @type {() => number} */ (instance.exports.run)();
  };

  /**
   * Run the REPL on what is staged at RUNTIME_LINE_AT, and say whether the
   * session goes on. A trap is reported through the runtime's `reset`, and
   * the session goes on.
   *
   * @param {number} length the line's length; to start, -1, or -1 minus the
   *   boot file's path length
   * @returns {boolean} false once the line called `exit`
   */
  const repl = (length) => {
    const entries = /** @type {{ repl: (a: number, n: number) => number, reset: (a: number, n: number) => number }} */ (
      /** @type {unknown} */ (exports)
    );
    let answer;
    try {
      answer = entries.repl(RUNTIME_LINE_AT, length);
    } catch (error) {
      const words = new TextEncoder().encode(trapWords(error));
      bytes(RUNTIME_LINE_AT, words.length).set(words);
      answer = entries.reset(RUNTIME_LINE_AT, words.length);
    }
    if (answer < 256) return true;
    globalThis.postMessage({ type: 'exit', status: answer - 256 });
    return false;
  };

  const runtime = new WebAssembly.Instance(new WebAssembly.Module(start.runtime), { env: { syscall, identity } });
  exports = runtime.exports;
  memory = /** @type {WebAssembly.Memory} */ (exports.memory);
  // The runtime starts, then the compiler joins the session.
  const status = /** @type {() => number} */ (exports.run)() || link(start.compiler);
  if (status !== 0) {
    globalThis.postMessage({ type: 'exit', status });
    return;
  }
  booted = true;
  let going;
  if (start.init) {
    const staged = new TextEncoder().encode(start.init);
    bytes(RUNTIME_LINE_AT, staged.length).set(staged);
    going = repl(-1 - staged.length);
  } else {
    going = repl(-1);
  }
  while (going) {
    const count = call(SYSCALL.read_line, []);
    if (count === READ_LINE.unavailable) return;
    // A Ctrl+C the last line finished before seeing is not this line's.
    Atomics.store(control, 2, 0);
    // An emptied line (Escape) runs as an empty one.
    const length = Math.max(count, 0);
    bytes(RUNTIME_LINE_AT, length).set(data.subarray(0, length));
    going = repl(length);
  }
}

/**
 * The words a trap is reported in: `stack overflow` for the engine's own, and
 * otherwise the engine's message, which for a WebAssembly trap names it
 * (`unreachable`, `illegal cast`, …).
 *
 * @param {unknown} error what the call into the runtime threw
 * @returns {string} the words
 */
function trapWords(error) {
  if (error instanceof RangeError && /call stack/iu.test(error.message)) return 'stack overflow';
  if (error instanceof Error && error.message !== '') return error.message;
  return String(error);
}

globalThis.onmessage = (/** @type {MessageEvent<StartMessage>} */ event) => {
  if (event.data?.type !== 'start') return;
  try {
    run(event.data);
  } catch (error) {
    globalThis.postMessage({ type: 'fault', message: error instanceof Error ? error.message : String(error) });
  }
};
