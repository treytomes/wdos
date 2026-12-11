/**
 * The machine's `math` call (syscall 23) for compiled cog-lisp (TODO.md, E5):
 * the float functions WebAssembly has no instruction for, answered by the
 * same `Math` functions the reference evaluator calls, so a compiled
 * `(sin 1)` or `(expt 1.1 100)` is the reference evaluator's float, bit for
 * bit.
 *
 * `math(op, at)`: the operands are the two `f64`s at `at` and `at + 8` in the
 * module's memory, and the answer goes to `at + 16`. It answers 0, or -7 for
 * an op it does not know.
 */

/** The functions, by op. The second operand is read only by atan2 and pow. */
const OPS = Object.freeze([
  Math.exp,
  Math.log,
  Math.sin,
  Math.cos,
  Math.tan,
  Math.asin,
  Math.acos,
  Math.atan,
  Math.atan2,
  (/** @type {number} */ a, /** @type {number} */ b) => a ** b,
]);

/**
 * Answer one `math` call.
 *
 * @param {WebAssembly.Memory} memory the module's memory
 * @param {number} op which function
 * @param {number} at where the operands are, 8-aligned
 * @returns {number} 0, or -7 for an unknown op
 */
export function mathCall(memory, op, at) {
  const f = OPS[op];
  if (f === undefined) return -7;
  const view = new DataView(memory.buffer, at, 24);
  view.setFloat64(16, f(view.getFloat64(0, true), view.getFloat64(8, true)), true);
  return 0;
}
