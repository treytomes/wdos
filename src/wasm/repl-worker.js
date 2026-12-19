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
 *   Terminal `control` uses one atomic input/reply buffer, not split file writes.
 * - `{ type: 'console-batch', fd, bytes }`: bounded default-console mutations,
 *   posted without waiting per cell. Non-empty output and other messages submit
 *   preceding mutations; control 21 acknowledges delivery and the first refusal.
 * - `wait_frame` is a blocking call answered only on a later page tick. Time
 *   reads use the page's shared monotonic millisecond sample, without a call.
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
 * Nor does `interrupted` (24): the page sets `control[2]` when Host+C is
 * pressed while a line runs, and the worker reads it and clears it, without
 * waiting. A trap (a stack overflow, or a bug the compiler let through) ends
 * the call into the runtime with a JavaScript error. The worker stages its
 * words and calls the runtime's `reset`, which reports it and puts the top
 * level back, and the session goes on.
 */

import { createIdentity } from './identity.js';
import { mathCall } from './math.js';
import { READ_LINE, SYSCALL } from '../os/abi.js';
import { CONSOLE_CONTROL } from '../fs/control.js';
import { AUDIO_CONTROL, audioPacket } from '../fs/audio-protocol.js';
import { CONSOLE_BATCH_BYTES, decodeConsoleDeferred, encodeConsoleBatch } from '../fs/console-batch.js';
import { consoleKeyName } from '../input/console.js';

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
 * @property {string} [homeSource] cached mounted source (UTF-8, not a typed line)
 * @property {Int32Array<SharedArrayBuffer>} control 0: answer ready; 1: answer; 3: page-attested open identity (1 terminal, 2 sound, 0 other);
 *   2: set by the page when Host+C is pressed
 * @property {Uint8Array<SharedArrayBuffer>} data bytes the page delivers with an answer
 * @property {number} room the most file bytes one call carries either way
 * @property {Int32Array<SharedArrayBuffer>} [keys] held-key bitset mirrored by the page
 * @property {BigInt64Array<SharedArrayBuffer>} [clock] monotonic elapsed milliseconds sampled by the page
 * @property {boolean} [interactive] whether a person types the lines, so an
 *   error opens the break loop; true unless said
 * @property {Uint8Array} [script] bounded batch-entry data for a fresh VM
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
  const clockStartedAt = performance.now();
  const terminalFds = new Set();
  /** @type {Set<number>} page-attested sound descriptors, never path guesses */
  const audioFds = new Set();
  /** @type {Set<number>} unfinished uploads in the current compiled datum */
  const audioUploads = new Set();
  // Whether the compiler has joined the session, so an interrupt has a top
  // level to enter.
  let booted = false;
  let bootHomeSourcePending = true;
  /** @type {WebAssembly.Memory | null} */
  let memory = null;
  /** @type {WebAssembly.Exports | null} */
  let exports = null;
  /** @type {string[] | null} local metadata capture, never sent as terminal output */
  let symbolCapture = null;
  let symbolBytes = 0;
  let symbolFailed = false;
  /** @type {string[]} separate bounded worker-local presentation capture */
  let presentationCapture = [];
  let presentationBytes = 0;
  let capturingPresentation = false;
  /** @type {string[] | null} bounded private debugger capture */
  let debugCapture = null;
  let debugBytes = 0;
  const debuggerSnapshot = () => {
    const getter = exports?.debugger_snapshot;
    if (typeof getter !== 'function') return undefined;
    debugCapture = []; debugBytes = 0;
    try { getter(0, 0); return JSON.parse(debugCapture.join('')); }
    catch { return undefined; }
    finally { debugCapture = null; debugBytes = 0; }
  };
  const promptPresentation = () => {
    const getter = exports?.prompt_presentation;
    if (typeof getter !== 'function') return undefined;
    capturingPresentation = true; presentationCapture = []; presentationBytes = 0;
    try { getter(0, 0); return JSON.parse(presentationCapture.join('')); }
    catch { return undefined; }
    finally { capturingPresentation = false; presentationCapture = []; presentationBytes = 0; }
  };
  const promptSymbols = () => {
    const getter = exports?.prompt_symbols;
    if (typeof getter !== 'function') return [];
    symbolCapture = []; symbolBytes = 0; symbolFailed = false;
    try {
      getter(0, 0);
      return symbolFailed ? [] : symbolCapture;
    } catch { return []; }
    finally { symbolCapture = null; }
  };
  const bytes = (/** @type {number} */ address, /** @type {number} */ length) =>
    new Uint8Array(/** @type {WebAssembly.Memory} */ (memory).buffer, address, length);
  /** Protected VM export supplied by the prompt agent. Older runtimes omit it.
   * @param {Uint8Array} source UTF-8 bytes
   */
  const deliverHomeSource = (source) => {
    const setter = exports?.prompt_home_source;
    if (typeof setter !== 'function') return;
    bytes(RUNTIME_LINE_AT, source.length).set(source);
    setter(RUNTIME_LINE_AT, source.length);
  };
  /** @type {import('../fs/console-batch.js').ConsoleCommand[]} */
  let consoleCommands = [];
  let consoleBytes = 0;
  let consoleFd = -1;
  let consoleDirty = false;
  /** @type {Uint8Array[]} */ let graphicsCommands = [];
  /** @type {Uint8Array[]} */ let graphicsText = [];
  let graphicsTextBytes = 0;
  const submitGraphics = () => {
    if (graphicsText.length !== 0) {
      const packet = new Uint8Array(graphicsTextBytes);
      const view = new DataView(packet.buffer);
      let at = 0;
      for (const command of graphicsText) {
        view.setUint32(at, command.length, true);
        packet.set(command, at + 4);
        at += command.length + 4;
      }
      globalThis.postMessage({ type: 'graphics-text-batch', bytes: packet });
      graphicsText = [];
      graphicsTextBytes = 0;
    }
    if (graphicsCommands.length === 0) return;
    const packet = new Uint8Array(graphicsCommands.length * 20);
    graphicsCommands.forEach((command, index) => packet.set(command, index * 20));
    globalThis.postMessage({ type: 'graphics-batch', bytes: packet });
    graphicsCommands = [];
  };
  const submitConsole = () => {
    if (consoleCommands.length === 0) return;
    globalThis.postMessage({ type: 'console-batch', fd: consoleFd, bytes: encodeConsoleBatch(consoleCommands) });
    consoleCommands = [];
    consoleBytes = 0;
  };

  /**
   * Ask the page to make a call, and wait for its answer.
   *
   * @param {number} number the machine's call
   * @param {number[]} args its numeric arguments
   * @param {Uint8Array} [payload] bytes for the page to stage
   * @returns {number} the answer
   */
  const call = (number, args, payload) => {
    submitConsole();
    submitGraphics();
    Atomics.store(control, 0, 0);
    globalThis.postMessage({ type: 'call', number, args, payload });
    Atomics.wait(control, 0, 0);
    if (number === SYSCALL.control && terminalFds.has(args[0] ?? -1) && args[1] === CONSOLE_CONTROL.flush) consoleDirty = false;
    return Atomics.load(control, 1);
  };
  /** Gather a private metadata packet across the existing staging room. */
  const receiveHomeSource = () => {
    for (;;) {
      const length = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0, true);
      const source = new Uint8Array(length);
      let done = Math.min(length, room - 4);
      source.set(data.subarray(4, 4 + done));
      while (done < length) {
        const count = call(SYSCALL.read_line, [-3, done]);
        if (count <= 0 || count > Math.min(room, length - done)) throw new Error('invalid home metadata packet');
        source.set(data.subarray(0, count), done);
        done += count;
      }
      // A mount that overtook a multi-piece transfer must replace it BEFORE
      // updating the VM cache/loading the script, not cause a second stale load.
      const fresh = call(SYSCALL.read_line, [-4]);
      if (fresh === -1048576) continue;
      if (fresh !== 0) throw new Error('invalid home metadata confirmation');
      deliverHomeSource(source);
      return;
    }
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
      case SYSCALL.graphics: {
        if (!Number.isSafeInteger(b) || !Number.isSafeInteger(c) || b < 0 || c < 0 || c > 3000 ||
            b + c > /** @type {WebAssembly.Memory} */ (memory).buffer.byteLength) return INVALID;
        const packet = bytes(b, c).slice();
        if (a === 13) {
          if (c < 8 || c + 4 > 3000 || ![0, 5, 7, 15, 16, 17, 19, 100, 103, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 206, 302,303,304,305,306,307,308,309,315,408,409,411,413,415,416,431].includes(new DataView(packet.buffer).getUint32(4, true))) return INVALID;
          submitConsole();
          if (graphicsCommands.length !== 0) submitGraphics();
          if (graphicsTextBytes + c + 4 > 3000) {
            const status = call(number, [10, 0], new Uint8Array(0));
            if (status < 0) return status;
          }
          graphicsText.push(packet);
          graphicsTextBytes += c + 4;
          return 0;
        }
        if (a === 8) {
          if (c !== 20 || ![4, 6].includes(new DataView(packet.buffer).getUint32(0, true))) return INVALID;
          submitConsole();
          if (graphicsText.length !== 0) submitGraphics();
          if ((graphicsCommands.length + 1) * 20 > 3000) {
            const status = call(number, [10, 0], new Uint8Array(0));
            if (status < 0) return status;
          }
          graphicsCommands.push(packet);
          return 0;
        }
        const count = call(number, [a, c], packet);
        if (count > c) return INVALID;
        if (count > 0) bytes(b, count).set(data.subarray(0, count));
        return count;
      }
      case SYSCALL.wait_frame:
        return call(number, []);
      case SYSCALL.real_time: {
        if (b !== 8 || a < 0 || a + 8 > /** @type {WebAssembly.Memory} */ (memory).buffer.byteLength) return INVALID;
        const elapsed = start.clock === undefined ? BigInt(Math.max(0, Math.round(performance.now() - clockStartedAt))) : Atomics.load(start.clock, 0);
        new DataView(/** @type {WebAssembly.Memory} */ (memory).buffer).setBigUint64(a, elapsed, true);
        return 8;
      }
      case SYSCALL.display_size: {
        if (b !== 8 || !Number.isSafeInteger(a) || a < 0 || a + 8 > /** @type {WebAssembly.Memory} */ (memory).buffer.byteLength) return INVALID;
        const count = call(number, [8]);
        if (count > 8) return INVALID;
        if (count > 0) bytes(a, count).set(data.subarray(0, count));
        return count;
      }
      case 1:
        if (b === 0) return 0; // the runtime's empty buffer flush is not an ordering boundary
        submitConsole();
        submitGraphics();
        globalThis.postMessage({ type: 'write', bytes: bytes(a, b).slice() });
        return b;
      case SYSCALL.console_env:
        // Ordered with output, but not a blocking page call.
        submitConsole();
        submitGraphics();
        globalThis.postMessage({ type: 'environment', tabWidth: a });
        return 0;
      case SYSCALL.open: {
        const staged = path(a);
        if (staged === null) return INVALID;
        const name = new TextDecoder().decode(staged.subarray(0, staged.length - 1));
        if (booted && bootHomeSourcePending && name === '/home/init.lisp') {
          // System boot's final optional load is a service boundary too. Fetch
          // the current snapshot, not a possibly obsolete start-message label.
          bootHomeSourcePending = false;
          if (call(SYSCALL.read_line, [-2]) !== -1048576) throw new Error('invalid home metadata reply');
          receiveHomeSource();
        }
        const fd = call(number, [b], staged);
        // The page attests actual provider/handle identity in the shared reply.
        // A path spelling (including a forged provider at /dev/console) is not authority.
        if (fd >= 0 && control.length > 3) {
          const device = Atomics.load(control,3);
          if (device === 1) terminalFds.add(fd);
          if (device === 2) audioFds.add(fd);
        }
        return fd;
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
           if (wrote <= 0 || wrote > Math.min(c - done,room)) return wrote < 0 ? wrote : INVALID;
           if (audioFds.has(a)) audioUploads.add(a);
          done += wrote;
        }
        return c;
      }
      case SYSCALL.control: {
        // Atomic payload/reply, never fragmented like file writes.
        if (d < 0 || d > room || c < 0 ||
          c + d > /** @type {WebAssembly.Memory} */ (memory).buffer.byteLength) return INVALID;
        const packet = bytes(c, d).slice();
        if (b === CONSOLE_CONTROL.keyDown && start.keys !== undefined && terminalFds.has(a)) {
          if (d !== 4) return INVALID;
          const index = new DataView(packet.buffer).getUint32(0, true);
          if (consoleKeyName(index) === null) return INVALID;
          const down = (Atomics.load(start.keys, index >>> 5) & (1 << (index & 31))) !== 0;
          new DataView(/** @type {WebAssembly.Memory} */ (memory).buffer).setUint32(c, down ? 1 : 0, true);
          return 4;
        }
        if (b === CONSOLE_CONTROL.defer && terminalFds.has(a)) {
          submitGraphics();
          const command = decodeConsoleDeferred(packet);
          if (command === null) return INVALID;
          const size = 8 + command.bytes.length;
          if ((consoleFd !== a && consoleCommands.length > 0) || consoleBytes + size > CONSOLE_BATCH_BYTES) {
            submitConsole();
            const status = call(SYSCALL.control, [consoleFd, CONSOLE_CONTROL.flush, 0], new Uint8Array(0));
            if (status < 0) return status;
          }
          consoleFd = a;
          consoleCommands.push(command);
          consoleBytes += size;
          consoleDirty = true;
          return 0;
        }
        const count = call(number, [a, b, d], packet);
        if (audioFds.has(a)) {
          if (b === AUDIO_CONTROL.begin && count === 0) audioUploads.add(a);
          if ((b === AUDIO_CONTROL.commit && count === 16) || (b === AUDIO_CONTROL.abort && count === 0))
            audioUploads.delete(a);
        }
        if (count > d) return INVALID;
        if (count > 0) bytes(c, count).set(data.subarray(0, count));
        return count;
      }
      case SYSCALL.scan: {
        // scan(handle, index, address, capacity): one entry's name.
        const count = call(number, [a, b, Math.min(d, room)]);
        if (count > 0) bytes(c, count).set(data.subarray(0, count));
        return count;
      }
      case SYSCALL.close:
        terminalFds.delete(a);
        audioFds.delete(a); audioUploads.delete(a);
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
        if (c === -7 && debugCapture !== null) {
          if (b < 0 || b > 1024 || debugBytes + b > 65536) throw new Error('invalid debugger snapshot');
          debugCapture.push(new TextDecoder('utf-8', { fatal: true }).decode(bytes(a, b)));
          debugBytes += b;
          return 0;
        }
        if (c === -6 && capturingPresentation) {
          if (b <= 0 || b > 1024 || presentationCapture.length >= 256 || presentationBytes + b > 60000)
            throw new Error('invalid presentation snapshot');
          presentationCapture.push(new TextDecoder('utf-8', { fatal: true }).decode(bytes(a, b)));
          presentationBytes += b;
          return 0;
        }
        if (c === -5 && symbolCapture !== null) {
          if (b < 0 || b > 512 || symbolCapture.length >= 2048 || symbolBytes + b + 1 > 65536) {
            symbolFailed = true;
            return INVALID;
          }
          symbolCapture.push(new TextDecoder('utf-8', { fatal: true }).decode(bytes(a, b)));
          symbolBytes += b + 1;
          return 0;
        }
        // read_line(address, capacity, stop): a line for compiled code, for the
        // break loop or for a program's read. `stop` says a program's read may
        // be left by Host+C, which the page needs to tell it from the prompt's
        // own read: that one is made by the loop below, with no arguments.
        if (start.interactive === false) return READ_LINE.unavailable;
        if (b === 0) return 0;
        const symbols = c === 0 ? promptSymbols() : null;
        if (c === 0) globalThis.postMessage({ type: 'debugger-snapshot', snapshot: debuggerSnapshot() });
        globalThis.postMessage({ type: 'repl-state', state: c === 0 ? 'debugger-input' : 'application-input' });
        if (symbols !== null) globalThis.postMessage({ type: 'prompt-symbols', symbols });
        if (c === 0) globalThis.postMessage({ type: 'prompt-presentation', presentation: promptPresentation() });
        const count = call(SYSCALL.read_line, [b, c]);
        if (count <= 0) return count;
        const length = Math.min(count, b);
        bytes(a, length).set(data.subarray(0, length));
        return length;
      }
      case SYSCALL.interrupted:
        // Snapshot work is bounded and cannot enter a debugger or consume an
        // interrupt intended for the suspended computation.
        return symbolCapture === null && !capturingPresentation && debugCapture === null && booted && Atomics.exchange(control, 2, 0) !== 0 ? 1 : 0;
      case SYSCALL.reboot:
        // The page halts this machine and boots another; this worker goes with
        // the one it was running.
        submitConsole();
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
    if (!open) audioUploads.clear();
    const entries = /** @type {{ repl: (a: number, n: number) => number, reset: (a: number, n: number) => number }} */ (
      /** @type {unknown} */ (exports)
    );
    let answer;
    try {
      answer = entries.repl(RUNTIME_LINE_AT, length);
    } catch (error) {
      // Private lifecycle: a recovered native trap is not successful completion
      // of a page-owned image command, even when reset returns a fresh prompt.
      globalThis.postMessage({ type: 'repl-state', state: 'failed' });
      submitConsole();
      for (const fd of audioUploads) if (audioFds.has(fd))
        call(SYSCALL.control,[fd,AUDIO_CONTROL.abort,8],audioPacket(8));
      audioUploads.clear();
      const words = new TextEncoder().encode(trapWords(error));
      bytes(RUNTIME_LINE_AT, words.length).set(words);
      answer = entries.reset(RUNTIME_LINE_AT, words.length);
    }
    submitConsole();
    if (consoleDirty && consoleFd >= 0) {
      const status = call(SYSCALL.control, [consoleFd, CONSOLE_CONTROL.flush, 0], new Uint8Array(0));
      if (status < 0) {
        globalThis.postMessage({ type: 'repl-state', state: 'failed' });
        const words = new TextEncoder().encode(`console-flush: terminal batch refused (${status})`);
        bytes(RUNTIME_LINE_AT, words.length).set(words);
        answer = entries.reset(RUNTIME_LINE_AT, words.length);
      }
    }
    open = answer === 1;
    globalThis.postMessage({ type: 'repl-state', state: open ? 'continuation' : 'complete' });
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
  if (start.script !== undefined) {
    if (start.script.length > 65536) throw new Error('script arguments exceed 64 KiB');
    bytes(RUNTIME_LINE_AT, start.script.length).set(start.script);
    const entry = exports.run_script;
    if (typeof entry !== 'function') throw new Error('rebuild compiler: missing run_script entry');
    const answer = entry(RUNTIME_LINE_AT, start.script.length);
    submitConsole();
    submitGraphics();
    globalThis.postMessage({ type: 'exit', status: answer >= 256 ? answer - 256 : answer });
    return;
  }
  deliverHomeSource(new TextEncoder().encode(start.homeSource ?? 'home'));
  let open = false;
  let going;
  if (start.init) {
    const staged = new TextEncoder().encode(start.init);
    bytes(RUNTIME_LINE_AT, staged.length).set(staged);
    going = repl(-1 - staged.length);
  } else {
    going = repl(-1);
  }
  while (going) {
    bootHomeSourcePending = false;
    // Only an empty top-level read may receive the private home-init signal.
    globalThis.postMessage({ type: 'prompt-symbols', symbols: promptSymbols() });
    globalThis.postMessage({ type: 'prompt-presentation', presentation: promptPresentation() });
    globalThis.postMessage({ type: 'repl-state', state: open ? 'continuation' : 'prompt' });
    const count = call(SYSCALL.read_line, open ? [-1] : []);
    if (count === READ_LINE.unavailable) return;
    if (count === -1048576) {
      receiveHomeSource();
      going = repl(count);
      continue;
    }
    // An interrupt the last line finished before seeing is not this line's.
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
