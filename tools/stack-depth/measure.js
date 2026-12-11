/**
 * How deep a compiled procedure recurses, measured in the machine the page
 * runs: the compiled REPL in a worker (TODO.md, E10, "Stack depth";
 * docs/runtime.md, "Stack depth"). Shared by the Node measurement,
 * `tools/stack-depth.mjs`, and the browser's, `tools/stack-depth/index.html`.
 *
 * Each shape recurses until the engine's stack overflows, noting how deep it
 * got in a global before each call deeper, and the depth the compiled code
 * counted there (`%stack-depth`, docs/runtime.md, "Frames on the heap"),
 * which the depth mark is set from. The overflow is a trap, which the REPL
 * reports as `error: stack overflow` and keeps the session, so the next line
 * reads the globals. The machine here is a stand-in for the page's: a
 * console that types the lines and keeps what is printed, and no files.
 */

import { createReplWorkerKernel } from '../../src/wasm/repl-worker-kernel.js';
import { READ_LINE, SYSCALL } from '../../src/os/abi.js';

/** What each shape does first: note how deep it is, and the depth counted. */
const NOTE = '(set! depth n) (set! units (%runtime.%stack-depth))';

/**
 * The procedures measured: a name, and a definition that recurses on n,
 * noting how deep it is first. Each is non-tail, as a recursion that builds
 * or sums as it returns is.
 */
export const SHAPES = Object.freeze([
  {
    name: 'one argument, adding as it returns',
    define: `(define (down n) ${NOTE} (+ 1 (down (+ n 1))))`,
  },
  {
    name: 'building a list as it returns',
    define: `(define (down n) ${NOTE} (cons n (down (+ n 1))))`,
  },
  {
    name: 'three locals live across the call',
    define: `(define (down n) ${NOTE} (let ((a (* n 2)) (b (+ n 1)) (c (list n))) (+ a b (car c) (down (+ n 1)))))`,
  },
]);

/** Nesting depths at which `write` prints ((((...)))) or overflows. */
export const NESTINGS = Object.freeze([1000, 2000, 5000, 10000, 20000, 50000]);

/**
 * The lines a measurement types, and how to read its answers from the output.
 *
 * @returns {string[]} the lines
 */
export function lines() {
  /** @type {string[]} */
  const out = ['(define depth 0)', '(define units 0)'];
  SHAPES.forEach((shape, i) => {
    out.push('(set! depth 0)', shape.define, '(down 0)', `(display (list 'shape ${i} depth units)) (newline)`);
  });
  out.push(
    '(define (nest n) (let loop ((i 0) (x 0)) (if (= i n) x (loop (+ i 1) (list x)))))',
    ...NESTINGS.map(
      (n) => `(display (list 'nest ${n} (string-length (with-output-to-string (lambda () (write (nest ${n}))))))) (newline)`,
    ),
    "(display 'done) (newline)",
  );
  return out;
}

/**
 * @typedef {object} Measurement
 * @property {{ name: string, depth: number, units: number }[]} shapes how deep each shape got, and the
 *   depth the compiled code counted there
 * @property {number} nesting the deepest nesting `write` printed, of those tried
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
    return { name: shape.name, depth: found === null ? -1 : Number(found[1]), units: found === null ? -1 : Number(found[2]) };
  });
  let nesting = 0;
  for (const n of NESTINGS) if (new RegExp(`\\(nest ${n} \\d+\\)`, 'u').test(output)) nesting = n;
  return { shapes, nesting, output };
}

/**
 * Run the measurement in the compiled REPL's worker.
 *
 * @param {object} options what to run
 * @param {Uint8Array<ArrayBuffer>} options.runtime the runtime's module
 * @param {Uint8Array<ArrayBuffer>} options.compiler the compiler's module
 * @param {() => import('../../src/wasm/repl-worker-kernel.js').WorkerPort} [options.spawn] how to start the
 *   worker: the page's module worker by default, or Node's
 * @param {number} [options.timeout] how long to wait, in milliseconds
 * @returns {Promise<Measurement>} how deep each shape got
 */
export async function measure({ runtime, compiler, spawn, timeout = 120000 }) {
  const typed = lines();
  const memory = new Uint8Array(1 << 16);
  let printed = '';
  let halted = false;
  /** @type {import('../../src/os/host.js').Host} */
  const host = /** @type {any} */ ({
    get halted() {
      return halted;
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
          return -1;
      }
    },
  });
  const kernel = createReplWorkerKernel({ runtime, compiler, init: null, interactive: false, ...(spawn ? { spawn } : {}) });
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
