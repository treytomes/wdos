/**
 * How deep a compiled procedure recurses, measured in the machine the page
 * runs: the compiled REPL in a worker (TODO.md, E10, "Stack depth";
 * docs/runtime.md, "Stack depth"). Shared by the Node measurement,
 * `tools/stack-depth.mjs`, and the browser's, `tools/stack-depth/index.html`.
 *
 * It measures two things. First, with the depth mark lifted, how deep the
 * engine's own stack goes: each shape recurses until the stack overflows,
 * noting how deep it got in a global before each call deeper, and the depth
 * the compiled code counted there (`%stack-depth`, docs/runtime.md, "Frames
 * on the heap"), which the default mark is chosen from. The overflow is a
 * trap, which the REPL reports as `error: stack overflow` and keeps the
 * session, so the next line reads the globals. Then, with the default mark
 * put back, that each shape and `write` go a million deep, as their frames
 * spill to the heap. The machine here is a stand-in for the page's: a
 * console that types the lines and keeps what is printed, and no files.
 */

import { createReplWorkerKernel } from '../../src/wasm/repl-worker-kernel.js';
import { READ_LINE, SYSCALL } from '../../src/os/abi.js';
import { STATUS } from '../../src/fs/status.js';

/** What each shape does first: note how deep it is, and the depth counted. */
const NOTE = '(set! depth n) (set! units (%runtime.%stack-depth))';

/** The mark that lets the engine's stack overflow: no depth reaches it. */
const NO_MARK = 1073741823;

/** How deep each shape and `write` go with the default mark. */
export const DEEP = 1000000;

/**
 * The procedures measured: a name; a definition that recurses on n without
 * end, noting how deep it is first; one that recurses n deep and returns,
 * with the same body; and what that one answers, for a list its length.
 * Each is non-tail, as a recursion that builds or sums as it returns is.
 */
export const SHAPES = Object.freeze([
  {
    name: 'one argument, adding as it returns',
    define: `(define (down n) ${NOTE} (+ 1 (down (+ n 1))))`,
    deep: '(define (deep n) (if (= n 0) 0 (+ 1 (deep (- n 1)))))',
    call: `(deep ${DEEP})`,
    answer: DEEP,
  },
  {
    name: 'building a list as it returns',
    define: `(define (down n) ${NOTE} (cons n (down (+ n 1))))`,
    deep: "(define (deep n) (if (= n 0) '() (cons n (deep (- n 1)))))",
    call: `(length (deep ${DEEP}))`,
    answer: DEEP,
  },
  {
    name: 'three locals live across the call',
    define: `(define (down n) ${NOTE} (let ((a (* n 2)) (b (+ n 1)) (c (list n))) (+ a b (car c) (down (+ n 1)))))`,
    deep: '(define (deep n) (if (= n 0) 0 (let ((a (* n 2)) (b (+ n 1)) (c (list n))) (+ a b (car c) (deep (- n 1))))))',
    call: `(deep ${DEEP})`,
    // 4n + 1 summed for n from 1 to DEEP.
    answer: 2 * DEEP * (DEEP + 1) + DEEP,
  },
]);

/**
 * Nesting depths at which `write` prints ((((...)))) or overflows, with the
 * mark lifted; with the default mark it prints DEEP.
 */
export const NESTINGS = Object.freeze([1000, 2000, 5000, 10000, 20000, 50000]);

/**
 * The lines a measurement types, and how to read its answers from the output.
 *
 * @returns {string[]} the lines
 */
export function lines() {
  /** @type {string[]} */
  /** @param {number} n how deep @returns {string} a line that writes a list nested n deep and prints its length */
  const nest = (n) => `(display (list 'nest ${n} (string-length (with-output-to-string (lambda () (write (nest ${n}))))))) (newline)`;
  const out = ['(define depth 0)', '(define units 0)', `(define default-mark (%runtime.%stack-mark ${NO_MARK}))`];
  SHAPES.forEach((shape, i) => {
    out.push('(set! depth 0)', shape.define, '(down 0)', `(display (list 'shape ${i} depth units)) (newline)`);
  });
  out.push('(define (nest n) (let loop ((i 0) (x 0)) (if (= i n) x (loop (+ i 1) (list x)))))', ...NESTINGS.map(nest));
  out.push("(%runtime.%stack-mark default-mark) (display (list 'mark default-mark)) (newline)");
  SHAPES.forEach((shape, i) => {
    out.push(shape.deep, `(display (list 'deep ${i} ${shape.call})) (newline)`);
  });
  out.push(nest(DEEP), "(display 'done) (newline)");
  return out;
}

/**
 * @typedef {object} Measurement
 * @property {{ name: string, depth: number, units: number, deep: boolean }[]} shapes how deep each shape
 *   got with the mark lifted, the depth the compiled code counted there, and whether it answered right
 *   DEEP deep with the default mark
 * @property {number} nesting the deepest nesting `write` printed with the mark lifted, of those tried
 * @property {boolean} deepNesting whether `write` printed a list nested DEEP deep with the default mark
 * @property {number} mark the default mark
 * @property {string} output everything the session printed
 */

/**
 * Read a measurement from what the session printed.
 *
 * @param {string} output the session's output
 * @returns {Measurement} what it says
 */
export function readOutput(output) {
  const shapes = SHAPES.map((shape, i) => {
    const found = new RegExp(`\\(shape ${i} (\\d+) (\\d+)\\)`, 'u').exec(output);
    const deep = output.includes(`(deep ${i} ${shape.answer})`);
    return {
      name: shape.name,
      depth: found === null ? -1 : Number(found[1]),
      units: found === null ? -1 : Number(found[2]),
      deep,
    };
  });
  let nesting = 0;
  for (const n of NESTINGS) if (new RegExp(`\\(nest ${n} ${2 * n + 1}\\)`, 'u').test(output)) nesting = n;
  const deepNesting = output.includes(`(nest ${DEEP} ${2 * DEEP + 1})`);
  const mark = /\(mark (\d+)\)/u.exec(output);
  return { shapes, nesting, deepNesting, mark: mark === null ? -1 : Number(mark[1]), output };
}

/**
 * Run the measurement in the compiled REPL's worker.
 *
 * @param {object} options what to run
 * @param {Uint8Array<ArrayBuffer>} options.runtime the runtime's module
 * @param {Uint8Array<ArrayBuffer>} options.compiler the compiler's module
 * @param {import('../../src/config.js').AppConfig} options.config the app's name and version, which the boot header prints
 * @param {() => import('../../src/wasm/repl-worker-kernel.js').WorkerPort} [options.spawn] how to start the
 *   worker: the page's module worker by default, or Node's
 * @param {number} [options.timeout] how long to wait, in milliseconds
 * @returns {Promise<Measurement>} how deep each shape got
 */
export async function measure({ runtime, compiler, config, spawn, timeout = 120000 }) {
  const typed = lines();
  const memory = new Uint8Array(1 << 16);
  let printed = '';
  let halted = false;
  const bootTime = performance.now();
  /** @type {import('../../src/os/host.js').Host} */
  const host = /** @type {any} */ ({
    get halted() {
      return halted;
    },
    realTime: () => BigInt(Math.floor(performance.now() - bootTime)),
    // This nongraphical measurement owns no bitmap jobs or tile map staging,
    // but must satisfy the worker bridge's top-level lifecycle cleanup contract.
    cancelBitmapFiles: () => false,
    finishClipboard: () => {},
    _graphics: { tiles: { transaction: null } },
    mirrorConsoleKeys: (/** @type {Int32Array} */ keys) => {
      keys.fill(0); // This non-interactive measurement has no physical keyboard.
      return () => {};
    },
    memory: {
      writeU8: (/** @type {number} */ at, /** @type {number} */ value) => {
        memory[at] = value;
      },
      readBytes: (/** @type {number} */ at, /** @type {number} */ count) => memory.slice(at, at + count),
      writeBytes: (/** @type {number} */ at, /** @type {Uint8Array} */ bytes) => memory.set(bytes, at),
    },
    syscall(/** @type {number} */ number, /** @type {number[]} */ ...args) {
      switch (number) {
        case SYSCALL.clear:
          return 0;
        case SYSCALL.graphics:
          // No manager or mutations here; empty flush/reset barriers succeed.
          return args[0] === 10 || args[0] === 11 ? 0 : STATUS.invalid;
        case SYSCALL.write_cells: {
          const [at = 0, count = 0] = args;
          printed += String.fromCharCode(...memory.subarray(at, at + count));
          return count;
        }
        case SYSCALL.read_line: {
          const line = typed.shift();
          if (line === undefined) return READ_LINE.waiting;
          const bytes = new TextEncoder().encode(line);
          memory.set(bytes, args[0] ?? 0);
          return bytes.length;
        }
        case SYSCALL.exit:
          halted = true;
          return 0;
        default:
          // -1 means pending in the worker bridge. Unsupported file/console
          // capabilities must refuse so the headless prompt can fall back.
          return STATUS.invalid;
      }
    },
  });
  const kernel = createReplWorkerKernel({
    runtime,
    compiler,
    config,
    init: null,
    interactive: false,
    ...(spawn ? { spawn } : {}),
  });
  kernel.boot(host);
  const start = Date.now();
  while (!/\bdone\b/u.test(printed) && !halted && Date.now() - start < timeout) {
    kernel.tick(host);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  halted = true;
  kernel.tick(host);
  return readOutput(printed);
}
