/**
 * A kernel image whose prompt is the compiled runtime's REPL: TODO.md Track E,
 * E7.
 *
 * The REPL is Lisp, in `lib/compiler/runtime.lisp`, compiled into the runtime's
 * module, and so is the compiler that compiles each line: lib/compiler/,
 * compiled by itself (E6), is linked into the session at boot and installs
 * itself as the runtime's `eval`. The page boots the committed pair,
 * `assets/wasm/wdos-runtime.wasm` and `wdos-compiler.wasm`.
 *
 * This image only carries lines between the machine and that module,
 * as E3's prompt (`src/cog/kernel.js`) carries them to the reference
 * evaluator: it reads a line through `read_line` at the console's caret,
 * stages it in the runtime's memory, and calls the module's `repl` export,
 * which runs every complete datum and prints the prompt.
 *
 * The runtime calls back through its one import, `env.syscall`:
 *
 * - 1, write(address, length): UTF-8 text for the console, printed through
 *   `write_cells` a cell per character (one past 0xFF is drawn as `?`);
 * - the file calls, with the machine's numbers and statuses: 8 open, 9
 *   close, 10 read, 11 write_file, 13 scan, 14 unlink and 15 mkdir. The path
 *   and the bytes are copied between the runtime's memory and the machine's,
 *   through the arena E3's prompt reads files in, and the call is the
 *   machine's own. A pending answer (-1) goes back to the runtime, which
 *   reports it, as nothing can wait for it on this thread.
 * - 23, math(op, at): a float function, answered with JavaScript's `Math`
 *   (`src/wasm/math.js`), as the reference evaluator answers it.
 * - 17, run_module(address, length): a line module the compiler in the
 *   session compiled, for the REPL or for eval, linked against the runtime's
 *   exports and run. What the line raises passes through here untouched, to
 *   the REPL or the eval that called.
 *
 * At boot the runtime loads the machine's `/etc/init.lisp`, when it is there,
 * before the first prompt, as E3's prompt does.
 *
 * `repl` answers 0 at the prompt, 1 with a datum left open, and 256 plus the
 * status when the line called `exit`, which halts the machine.
 */

import { ARENA_BASE, ARENA_SIZE } from '../cog/system.js';
import { mathCall } from './math.js';
import { CARET_ORIGIN, READ_LINE, SYSCALL } from '../os/abi.js';

/** Where `read_line` writes a typed line, in the machine's memory. */
const LINE_AT = 0x1000;

/** The longest line `read_line` hands over. */
const LINE_CAPACITY = 0x1000;

/** Where output is staged for `write_cells`, in the machine's memory. */
const OUT_AT = 0x3000;

/** How many cells one `write_cells` call prints. */
const OUT_CAPACITY = 0x1000;

/** Where the runtime takes a typed line, in its own memory. */
const RUNTIME_LINE_AT = 8192;

/** Room for a path, NUL included, at the start of the file arena. */
const PATH_ROOM = 256;

/** Where file bytes are read, in the machine's memory, and how many fit. */
const DATA_AT = ARENA_BASE + PATH_ROOM;
const DATA_ROOM = ARENA_SIZE - PATH_ROOM;

/** The status for a path too long to stage, as the machine words it. */
const INVALID = -7;

/**
 * Options for the kernel.
 *
 * @typedef {object} ReplKernelOptions
 * @property {Uint8Array<ArrayBuffer>} runtime the runtime's module, from `compile-runtime`
 * @property {Uint8Array<ArrayBuffer>} compiler lib/compiler/ as a line of the runtime's own
 *   code, from `compile-runtime-line`, linked in at boot
 * @property {string | null} [init] a file to load at boot, when it is there:
 *   `/etc/init.lisp` unless a caller says otherwise; null loads nothing
 */

/**
 * Print text at the console's caret, a cell per character.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {string} text the text
 * @returns {void}
 */
function print(host, text) {
  const codes = Array.from(text, (c) => /** @type {number} */ (c.codePointAt(0)));
  for (let at = 0; at < codes.length; at += OUT_CAPACITY) {
    const chunk = codes.slice(at, at + OUT_CAPACITY);
    chunk.forEach((code, i) => host.memory.writeU8(OUT_AT + i, code > 0xff ? 0x3f : code));
    host.syscall(SYSCALL.write_cells, OUT_AT, chunk.length);
  }
}

/**
 * The compiled REPL as a kernel image.
 *
 * @param {ReplKernelOptions} options its runtime and its compiler
 * @returns {import('../os/index.js').KernelImage} the kernel
 */
export function createReplKernel(options) {
  /** @type {{ exports: WebAssembly.Exports, memory: WebAssembly.Memory, headless: boolean } | null} */
  let state = null;

  /**
   * Run the REPL on a line, or start it, and halt the machine on an exit.
   *
   * @param {import('../os/host.js').Host} host the syscall surface
   * @param {number} length the line's length at RUNTIME_LINE_AT; to start, -1,
   *   or -1 minus the length of the boot file's path there
   * @returns {void}
   */
  const repl = (host, length) => {
    const s = /** @type {NonNullable<typeof state>} */ (state);
    const answer = /** @type {(a: number, n: number) => number} */ (s.exports.repl)(RUNTIME_LINE_AT, length);
    if (answer >= 256) host.syscall(SYSCALL.exit, answer - 256);
  };

  return {
    name: 'cog-lisp (compiled)',
    boot(host) {
      /** @type {WebAssembly.Memory | null} */
      let memory = null;
      const output = new TextDecoder();
      /** @type {WebAssembly.Exports | null} */
      let exports = null;
      const bytes = (/** @type {number} */ address, /** @type {number} */ length) =>
        new Uint8Array(/** @type {WebAssembly.Memory} */ (memory).buffer, address, length);
      /**
       * Copy a NUL-terminated path from the runtime's memory into the arena.
       *
       * @param {number} address where it is
       * @returns {boolean} whether it fit
       */
      const stagePath = (address) => {
        const all = bytes(address, /** @type {WebAssembly.Memory} */ (memory).buffer.byteLength - address);
        const path = all.subarray(0, all.indexOf(0) + 1);
        if (path.length === 0 || path.length > PATH_ROOM) return false;
        host.memory.writeBytes(ARENA_BASE, path);
        return true;
      };
      const syscall = (
        /** @type {number} */ number,
        /** @type {number} */ address,
        /** @type {number} */ length,
        /** @type {number} */ c,
        /** @type {number} */ d,
      ) => {
        if (number === SYSCALL.open) return stagePath(address) ? host.syscall(SYSCALL.open, ARENA_BASE, length) : INVALID;
        if (number === SYSCALL.unlink || number === SYSCALL.mkdir) {
          return stagePath(address) ? host.syscall(number, ARENA_BASE) : INVALID;
        }
        if (number === SYSCALL.read) {
          const count = host.syscall(SYSCALL.read, address, DATA_AT, Math.min(c, DATA_ROOM));
          if (count > 0) bytes(length, count).set(host.memory.readBytes(DATA_AT, count));
          return count;
        }
        if (number === SYSCALL.write_file) {
          // write_file(handle, address, count): through the arena a piece at a
          // time; it answers the count, or the first failure's status.
          for (let done = 0; done < c; ) {
            const piece = Math.min(c - done, DATA_ROOM);
            host.memory.writeBytes(DATA_AT, bytes(length + done, piece));
            const wrote = host.syscall(SYSCALL.write_file, address, DATA_AT, piece);
            if (wrote < 0) return wrote;
            done += wrote;
          }
          return c;
        }
        if (number === SYSCALL.scan) {
          // scan(handle, index, address, capacity): one entry's name.
          const count = host.syscall(SYSCALL.scan, address, length, DATA_AT, Math.min(d, DATA_ROOM));
          if (count > 0) bytes(c, count).set(host.memory.readBytes(DATA_AT, count));
          return count;
        }
        if (number === SYSCALL.close) return host.syscall(SYSCALL.close, address);
        if (number === SYSCALL.run_module) return link(bytes(address, length).slice());
        if (number === SYSCALL.math) return mathCall(/** @type {WebAssembly.Memory} */ (memory), address, length);
        if (number === 1) {
          // Streamed, as the runtime flushes its output buffer where it fills,
          // which can fall inside a character's UTF-8 bytes.
          const printed = output.decode(bytes(address, length), { stream: true });
          if (printed !== '') print(host, printed);
          return length;
        }
        return -1;
      };
      /**
       * Link a line's module against the runtime's exports and run it.
       *
       * @param {Uint8Array<ArrayBuffer>} line the module
       * @returns {number} what its `run` answered
       */
      const link = (line) => {
        const instance = new WebAssembly.Instance(new WebAssembly.Module(line), {
          env: { syscall },
          rt: /** @type {WebAssembly.Exports} */ (exports),
        });
        return /** @type {() => number} */ (instance.exports.run)();
      };
      const runtime = new WebAssembly.Instance(new WebAssembly.Module(options.runtime), { env: { syscall } });
      exports = runtime.exports;
      memory = /** @type {WebAssembly.Memory} */ (exports.memory);
      state = { exports, memory, headless: false };
      host.syscall(SYSCALL.clear);
      // The runtime starts, then the compiler joins the session.
      const status = /** @type {() => number} */ (exports.run)() || link(options.compiler);
      if (status !== 0) {
        host.syscall(SYSCALL.exit, status);
        return;
      }
      const init = options.init === undefined ? '/etc/init.lisp' : options.init;
      if (init) {
        const path = new TextEncoder().encode(init);
        bytes(RUNTIME_LINE_AT, path.length).set(path);
        repl(host, -1 - path.length);
      } else {
        repl(host, -1);
      }
    },
    tick(host) {
      const s = state;
      if (s === null || host.halted) return 0;
      let lines = 0;
      while (!s.headless && !host.halted) {
        const count = host.syscall(SYSCALL.read_line, LINE_AT, LINE_CAPACITY, CARET_ORIGIN);
        if (count === READ_LINE.waiting) break;
        if (count === READ_LINE.unavailable) {
          s.headless = true;
          break;
        }
        lines += 1;
        new Uint8Array(s.memory.buffer, RUNTIME_LINE_AT, count).set(host.memory.readBytes(LINE_AT, count));
        repl(host, count);
      }
      return lines;
    },
  };
}
