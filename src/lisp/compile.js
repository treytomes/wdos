/**
 * Compile a Lisp program to a `wasm32` module.
 *
 * This is the first step of D2: instead of walking a form, a compiler reads the
 * program once and writes a WASM module whose `run` computes it. The module
 * imports one function, `env.syscall(number, first, second, third, fourth)` —
 * the same numeric boundary every kernel is built against — and exports
 * `memory`, `run` and `abi_version`, so a host loads it the way it loads the
 * kernel.
 *
 * What it compiles:
 *
 * - Integers and reals, `#t` and `#f`, and the empty list.
 * - `if`, `begin`, `let`, `let*`, `cond`, `and`, `or`, `when`, `unless`.
 * - `set!` of a local, a named `let` and `do`: a loop branches back to its own
 *   top, so an iteration costs no stack.
 * - Top-level `define` of a value or of a procedure, and calls to it, so
 *   recursion works (`fact`, `fib`).
 * - The numeric primitives the evaluator binds: arithmetic, comparison,
 *   `quotient`, `remainder`, `modulo`, `abs`, `min`, `max`, `sqrt`, `floor`,
 *   `ceiling`, `round`, `zero?`, `even?`, `odd?` and `not`.
 * - `(time-ms)`, which asks the host through syscall 2, so the module's whole
 *   ABI boundary is proved by running one form.
 *
 * What it refuses, with the form's name in the error: strings, characters,
 * lists, `quote` of anything but a literal, closures (a `lambda` that is not a
 * top-level definition), `define` inside a body, `set!` of a top-level name,
 * `guard`, `expt` and every output primitive. A refusal is a refusal, not a
 * wrong answer: the compiler says which form it cannot take yet.
 *
 * Values are `f64`. A number is its own value, and the three non-numbers are
 * NaN payloads that arithmetic never makes, so `#f` is not `0` and `(if 0 1 2)`
 * is `1` on both sides. Compiled code has no types: a program that adds a
 * boolean gets a NaN where the evaluator raises `+: not a number`, which is the
 * one difference a well-typed program never sees.
 */

import { ABI_VERSION, SYSCALL } from '../os/abi.js';
import { read } from './reader.js';
import { LSymbol, LispError, repr } from './values.js';

/** @typedef {import('./values.js').LispValue} LispValue */

/** The value types a WASM signature may name. */
const I32 = 0x7f;
const I64 = 0x7e;
const F64 = 0x7c;

/** The block type of a block, loop or `if` that leaves nothing on the stack. */
const EMPTY_BLOCK = 0x40;

/** How `#f`, `#t` and the empty list are held: NaN payloads no fold produces. */
const FALSE_BITS = 0x7ff9_0000_0000_0000n;
const TRUE_BITS = 0x7ff9_0000_0000_0001n;
const EMPTY_BITS = 0x7ff9_0000_0000_0002n;

/** Opcodes, by the name WASM gives them. */
const OP = Object.freeze({
  unreachable: 0x00,
  block: 0x02,
  loop: 0x03,
  if: 0x04,
  else: 0x05,
  end: 0x0b,
  br: 0x0c,
  br_if: 0x0d,
  return: 0x0f,
  call: 0x10,
  drop: 0x1a,
  select: 0x1b,
  local_get: 0x20,
  local_set: 0x21,
  local_tee: 0x22,
  i32_const: 0x41,
  i64_const: 0x42,
  f64_const: 0x44,
  i32_eqz: 0x45,
  i32_eq: 0x46,
  i32_and: 0x71,
  i64_eq: 0x51,
  f64_eq: 0x61,
  f64_ne: 0x62,
  f64_lt: 0x63,
  f64_gt: 0x64,
  f64_le: 0x65,
  f64_ge: 0x66,
  f64_abs: 0x99,
  f64_neg: 0x9a,
  f64_ceil: 0x9b,
  f64_floor: 0x9c,
  f64_trunc: 0x9d,
  f64_nearest: 0x9e,
  f64_sqrt: 0x9f,
  f64_add: 0xa0,
  f64_sub: 0xa1,
  f64_mul: 0xa2,
  f64_div: 0xa3,
  f64_min: 0xa4,
  f64_max: 0xa5,
  f64_convert_i32_s: 0xb7,
  i64_reinterpret_f64: 0xbd,
});

/**
 * The value a program's 64 bits mean, so a host reads an answer without a
 * JavaScript number that could canonicalise a NaN payload.
 *
 * @param {bigint} bits the bits `run_bits` answered
 * @returns {LispValue} the value
 */
export function valueOfBits(bits) {
  if (bits === FALSE_BITS) return false;
  if (bits === TRUE_BITS) return true;
  if (bits === EMPTY_BITS) return [];
  BITS.setBigUint64(0, bits, true);
  return BITS.getFloat64(0, true);
}

/* ------------------------------------------------------------- encoding */

const BITS = new DataView(new ArrayBuffer(8));

/**
 * Unsigned LEB128.
 *
 * @param {number | bigint} value a non-negative integer
 * @returns {number[]} its bytes
 */
function uleb(value) {
  let rest = typeof value === 'bigint' ? value : BigInt(value);
  /** @type {number[]} */
  const bytes = [];
  do {
    const byte = Number(rest & 0x7fn);
    rest >>= 7n;
    bytes.push(rest === 0n ? byte : byte | 0x80);
  } while (rest !== 0n);
  return bytes;
}

/**
 * Signed LEB128.
 *
 * @param {bigint} value a 64-bit integer
 * @returns {number[]} its bytes
 */
function sleb(value) {
  let rest = value;
  /** @type {number[]} */
  const bytes = [];
  for (;;) {
    const byte = Number(rest & 0x7fn);
    rest >>= 7n;
    const sign = (byte & 0x40) !== 0;
    if ((rest === 0n && !sign) || (rest === -1n && sign)) {
      bytes.push(byte);
      return bytes;
    }
    bytes.push(byte | 0x80);
  }
}

/**
 * A WASM name: its length, then its UTF-8 bytes.
 *
 * @param {string} text the name
 * @returns {number[]} its bytes
 */
function name(text) {
  const bytes = new TextEncoder().encode(text);
  return [...uleb(bytes.length), ...bytes];
}

/**
 * One section: its id, its length, its payload.
 *
 * @param {number} id the section id
 * @param {number[]} payload the encoded section
 * @returns {number[]} the bytes
 */
function section(id, payload) {
  return [id, ...uleb(payload.length), ...payload];
}

/**
 * A vector: its length, then each item's bytes end to end.
 *
 * @param {number[][]} items the encoded items
 * @returns {number[]} the bytes
 */
function vector(items) {
  return [...uleb(items.length), ...items.flat()];
}

/* --------------------------------------------------------- the function */

/**
 * A named `let` a body may branch back to.
 *
 * @typedef {object} Loop
 * @property {number[]} params the locals the loop's names live in
 * @property {number} arity how many names it takes
 * @property {number} label the loop's index in the label stack
 */

/**
 * One function being built: its parameters, the locals the codegen adds, the
 * scopes its names resolve in, and the instruction bytes.
 */
class Func {
  /** The bytes of the body, before the final `end`. @type {number[]} */
  code = [];

  /** How many extra locals this body declared. @type {number} */
  locals = 0;

  /** The scopes, innermost last. @type {Map<string, number>[]} */
  scopes = [new Map()];

  /** The named lets in scope, innermost last. @type {Map<string, Loop>[]} */
  loops = [new Map()];

  /** The blocks, loops and `if`s open in this body, innermost last. @type {number[]} */
  labels = [];

  /**
   * @param {number} params how many parameters the signature has
   */
  constructor(params) {
    /** @type {number} how many parameters the signature has */
    this.params = params;
  }

  /**
   * Write one opcode.
   *
   * @param {number} opcode the opcode
   * @returns {void}
   */
  op(opcode) {
    this.code.push(opcode);
  }

  /**
   * Push an `f64` constant from its value.
   *
   * @param {number} value the number
   * @returns {void}
   */
  number(value) {
    BITS.setFloat64(0, value, true);
    this.code.push(OP.f64_const);
    for (let index = 0; index < 8; index += 1) this.code.push(BITS.getUint8(index));
  }

  /**
   * Push an `f64` constant from its bit pattern, for the three non-numbers.
   *
   * @param {bigint} bits the 64-bit pattern
   * @returns {void}
   */
  bits(bits) {
    BITS.setBigUint64(0, bits, true);
    this.code.push(OP.f64_const);
    for (let index = 0; index < 8; index += 1) this.code.push(BITS.getUint8(index));
  }

  /**
   * Push an `i32` constant.
   *
   * @param {number} value the integer
   * @returns {void}
   */
  i32(value) {
    this.code.push(OP.i32_const, ...sleb(BigInt(value)));
  }

  /**
   * Allocate an unnamed local and return its index. A local is zero-filled, so a
   * temporary is ready before the code that fills it runs.
   *
   * @returns {number} the local's index
   */
  temp() {
    const index = this.params + this.locals;
    this.locals += 1;
    return index;
  }

  /**
   * Bind a name in the innermost scope, on a local of its own.
   *
   * @param {string} symbol the name
   * @returns {number} the local's index
   */
  bind(symbol) {
    const index = this.temp();
    const scope = this.scopes[this.scopes.length - 1];
    if (scope) scope.set(symbol, index);
    return index;
  }

  /**
   * The local a name is bound to, innermost scope first.
   *
   * @param {string} symbol the name
   * @returns {number | undefined} its local, or nothing when the name is not one
   */
  local(symbol) {
    for (let index = this.scopes.length - 1; index >= 0; index -= 1) {
      const found = this.scopes[index]?.get(symbol);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  /** @returns {void} open a scope, which a `let` body and its bindings share */
  open() {
    this.scopes.push(new Map());
    this.loops.push(new Map());
  }

  /** @returns {void} close the innermost scope */
  close() {
    this.scopes.pop();
    this.loops.pop();
  }

  /**
   * The named let a name is bound to, innermost scope first.
   *
   * @param {string} symbol the name
   * @returns {Loop | undefined} its loop, or nothing when the name is not one
   */
  loop(symbol) {
    for (let index = this.loops.length - 1; index >= 0; index -= 1) {
      const found = this.loops[index]?.get(symbol);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  /**
   * Open a label: a block, a loop or an `if`, whose `end` closes it.
   *
   * @returns {number} the label's index in the stack
   */
  openLabel() {
    this.labels.push(0);
    return this.labels.length - 1;
  }

  /** @returns {void} close the innermost label */
  closeLabel() {
    this.labels.pop();
  }

  /**
   * Branch to a label, by the index `openLabel` gave it.
   *
   * @param {number} index the label's index
   * @returns {void}
   */
  branch(index) {
    this.code.push(OP.br, ...uleb(this.labels.length - 1 - index));
  }

  /**
   * Get a local.
   *
   * @param {number} index the local's index
   * @returns {void}
   */
  get(index) {
    this.code.push(OP.local_get, ...uleb(index));
  }

  /**
   * Set a local, consuming the value on the stack.
   *
   * @param {number} index the local's index
   * @returns {void}
   */
  set(index) {
    this.code.push(OP.local_set, ...uleb(index));
  }

  /**
   * Set a local, leaving the value on the stack.
   *
   * @param {number} index the local's index
   * @returns {void}
   */
  tee(index) {
    this.code.push(OP.local_tee, ...uleb(index));
  }

  /**
   * Call a function by index.
   *
   * @param {number} index the function's index in the module
   * @returns {void}
   */
  call(index) {
    this.code.push(OP.call, ...uleb(index));
  }
}

/* ------------------------------------------------------------- the forms */

/**
 * The operand at a position in a form.
 *
 * @param {LispValue[]} form the form
 * @param {number} index the operand's position
 * @returns {LispValue} the operand
 * @throws {LispError} when the form has no such operand
 */
function at(form, index) {
  const value = form[index];
  if (value === undefined) throw new LispError('compile: a form is missing an operand');
  return value;
}

/**
 * Refuse a form, naming what the compiler cannot take yet.
 *
 * @param {string} what the form or feature
 * @returns {never} always throws
 * @throws {LispError} always
 */
function refuse(what) {
  throw new LispError(`compile: ${what} is not compiled yet`);
}

/**
 * The name a form's head is, when it is a symbol.
 *
 * @param {LispValue[]} form the form
 * @returns {string | undefined} the head's name
 */
function headName(form) {
  const head = form[0];
  return head instanceof LSymbol ? head.name : undefined;
}

/**
 * Turn the value on the stack into the flag WASM's `if` and `select` take: true
 * for every value but `#f`, which is how the dialect reads truth.
 *
 * @param {Func} func the body being built
 * @returns {void}
 */
function emitTruth(func) {
  func.op(OP.i64_reinterpret_f64);
  func.code.push(OP.i64_const, ...sleb(FALSE_BITS));
  func.op(OP.i64_eq);
  func.op(OP.i32_eqz);
}

/**
 * Push `#t` or `#f` from the flag already on the stack.
 *
 * @param {Func} func the body being built
 * @returns {void}
 */
function emitBoolean(func) {
  func.bits(TRUE_BITS);
  func.bits(FALSE_BITS);
  func.op(OP.select);
}

/**
 * Emit a value, and then drop it: every form but a body's last.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} forms the body
 * @returns {void}
 */
function emitBody(func, forms) {
  if (forms.length === 0) {
    func.bits(EMPTY_BITS);
    return;
  }
  for (const form of forms.slice(0, -1)) {
    emitExpr(func, form);
    func.op(OP.drop);
  }
  const last = forms[forms.length - 1];
  if (last === undefined) throw new LispError('compile: a body is missing its last form');
  emitExpr(func, last);
}

/** @typedef {(func: Func, args: LispValue[]) => void} Emitter */

/**
 * Compile one expression, leaving exactly one `f64` on the stack.
 *
 * @param {Func} func the body being built
 * @param {LispValue} value the form to compile
 * @returns {void}
 * @throws {LispError} when the compiler cannot take the form
 */
function emitExpr(func, value) {
  if (typeof value === 'number') {
    func.number(value);
    return;
  }
  if (value === true) {
    func.bits(TRUE_BITS);
    return;
  }
  if (value === false) {
    func.bits(FALSE_BITS);
    return;
  }
  if (value instanceof LSymbol) {
    emitName(func, value.name);
    return;
  }
  if (!Array.isArray(value)) refuse(`the value ${repr(value)}`);
  if (value.length === 0) {
    func.bits(EMPTY_BITS);
    return;
  }
  const head = headName(value);
  if (head === undefined) refuse('a call to a value that is not a name');
  const args = value.slice(1);
  const special = SPECIALS.get(head);
  if (special) {
    special(func, args);
    return;
  }
  const primitive = PRIMITIVES.get(head);
  if (primitive) {
    primitive(func, args);
    return;
  }
  const loop = func.loop(head);
  if (loop) {
    emitLoopJump(func, head, loop, args);
    return;
  }
  if (definitions.has(head)) {
    emitCall(func, head, args);
    return;
  }
  throw new LispError(`compile: unbound variable: ${head}`);
}

/**
 * A name used as a value: a local, a parameter, or a top-level definition, which
 * every reference calls.
 *
 * @param {Func} func the body being built
 * @param {string} symbol the name
 * @returns {void}
 * @throws {LispError} when nothing binds the name
 */
function emitName(func, symbol) {
  if (func.loop(symbol)) refuse(`the loop ${symbol} used as a value`);
  const local = func.local(symbol);
  if (local !== undefined) {
    func.get(local);
    return;
  }
  const definition = definitions.get(symbol);
  if (!definition) throw new LispError(`compile: unbound variable: ${symbol}`);
  if (definition.arity !== 0) {
    throw new LispError(`compile: ${symbol} takes ${definition.arity} arguments and is used as a value`);
  }
  func.call(definition.index);
}

/**
 * A call to a named `let`: the arguments move into the loop's locals and the
 * code branches back to its top.
 *
 * @param {Func} func the body being built
 * @param {string} name the loop's name, for the error
 * @param {Loop} loop the loop
 * @param {LispValue[]} args the arguments as written
 * @returns {void}
 * @throws {LispError} when the arity is wrong
 */
function emitLoopJump(func, name, loop, args) {
  if (loop.arity !== args.length) {
    throw new LispError(
      `compile: ${name} takes ${loop.arity} argument${loop.arity === 1 ? '' : 's'}, and this call has ${args.length}`,
    );
  }
  /** @type {number[]} */
  const temps = [];
  for (const arg of args) {
    emitExpr(func, arg);
    const temp = func.temp();
    func.set(temp);
    temps.push(temp);
  }
  temps.forEach((temp, index) => {
    const param = loop.params[index];
    if (param === undefined) return;
    func.get(temp);
    func.set(param);
  });
  func.branch(loop.label);
}

/**
 * Compile a call to a top-level definition, checking the arity the compiler
 * knows.
 *
 * @param {Func} func the body being built
 * @param {string} symbol the definition's name
 * @param {LispValue[]} args the arguments as written
 * @returns {void}
 * @throws {LispError} when the arity is wrong
 */
function emitCall(func, symbol, args) {
  const definition = definitions.get(symbol);
  if (!definition) throw new LispError(`compile: unbound variable: ${symbol}`);
  if (definition.arity !== args.length) {
    throw new LispError(
      `compile: ${symbol} takes ${definition.arity} argument${definition.arity === 1 ? '' : 's'}, and this call has ${args.length}`,
    );
  }
  for (const arg of args) emitExpr(func, arg);
  func.call(definition.index);
}

/* --------------------------------------------------------- special forms */

/**
 * `(if test then else?)`. An absent alternate is the empty list, as it is in the
 * evaluator.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitIf(func, args) {
  if (args.length < 2) throw new LispError('compile: if: expected (if test then else?)');
  emitExpr(func, at(args, 0));
  emitTruth(func);
  func.op(OP.if);
  func.code.push(F64);
  func.openLabel();
  emitExpr(func, at(args, 1));
  func.op(OP.else);
  if (args.length > 2) {
    emitExpr(func, at(args, 2));
  } else {
    func.bits(EMPTY_BITS);
  }
  func.closeLabel();
  func.op(OP.end);
}

/**
 * The binding pairs of a `let`, as names and initial forms.
 *
 * @param {LispValue} form the binding list as written
 * @param {string} who the form's name, for the error
 * @returns {{ name: string, init: LispValue }[]} the bindings
 * @throws {LispError} when the list is not one
 */
function bindingsOf(form, who) {
  if (!Array.isArray(form)) throw new LispError(`compile: ${who}: expected a binding list`);
  /** @type {{ name: string, init: LispValue }[]} */
  const pairs = [];
  for (const pair of form) {
    if (!Array.isArray(pair) || pair.length !== 2) {
      throw new LispError(`compile: ${who}: bad binding: ${repr(pair)}`);
    }
    const key = at(pair, 0);
    if (!(key instanceof LSymbol)) throw new LispError(`compile: ${who}: bad binding: ${repr(pair)}`);
    pairs.push({ name: key.name, init: at(pair, 1) });
  }
  return pairs;
}

/**
 * `(let ((name init)...) body...)`. Every initial form sees the scope outside
 * the `let`; the body sees the new one. A named `let` is a loop the compiler
 * does not build yet.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitLet(func, args) {
  const target = at(args, 0);
  if (target instanceof LSymbol) {
    emitNamedLet(func, target.name, at(args, 1), args.slice(2));
    return;
  }
  const pairs = bindingsOf(target, 'let');
  /** @type {{ symbol: string, local: number }[]} */
  const fresh = [];
  for (const pair of pairs) {
    emitExpr(func, pair.init);
    fresh.push({ symbol: pair.name, local: func.temp() });
  }
  // The values sit on the stack in binding order, so they come off in reverse.
  for (let index = fresh.length - 1; index >= 0; index -= 1) {
    const binding = fresh[index];
    if (binding) func.set(binding.local);
  }
  func.open();
  for (const binding of fresh) func.scopes[func.scopes.length - 1]?.set(binding.symbol, binding.local);
  emitBody(func, args.slice(1));
  func.close();
}

/**
 * `(let* ((name init)...) body...)`, where each initial form sees the ones
 * before it.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitLetStar(func, args) {
  const pairs = bindingsOf(at(args, 0), 'let*');
  func.open();
  for (const pair of pairs) {
    emitExpr(func, pair.init);
    const local = func.temp();
    func.set(local);
    func.scopes[func.scopes.length - 1]?.set(pair.name, local);
  }
  emitBody(func, args.slice(1));
  func.close();
}

/**
 * `(let name ((var init)...) body...)`: a loop whose body may call `name` again.
 *
 * The initial values are evaluated outside the loop's scope, as the evaluator
 * does. A call to `name` moves its arguments into the loop's locals and branches
 * back to the top, so an iteration costs no stack.
 *
 * @param {Func} func the body being built
 * @param {string} name the loop's name
 * @param {LispValue} bindings the binding list as written
 * @param {LispValue[]} body the body
 * @returns {void}
 */
function emitNamedLet(func, name, bindings, body) {
  const pairs = bindingsOf(bindings, 'let');
  /** @type {{ name: string, local: number }[]} */
  const params = [];
  for (const pair of pairs) {
    emitExpr(func, pair.init);
    params.push({ name: pair.name, local: func.temp() });
  }
  // The values sit on the stack in binding order, so they come off in reverse.
  for (let index = params.length - 1; index >= 0; index -= 1) {
    const param = params[index];
    if (param) func.set(param.local);
  }

  func.open();
  const scope = func.scopes[func.scopes.length - 1];
  for (const param of params) scope?.set(param.name, param.local);

  const exit = func.openLabel();
  func.op(OP.block);
  func.code.push(F64);
  const again = func.openLabel();
  func.op(OP.loop);
  func.code.push(EMPTY_BLOCK);
  func.loops[func.loops.length - 1]?.set(name, {
    params: params.map((param) => param.local),
    arity: params.length,
    label: again,
  });
  emitBody(func, body);
  func.branch(exit);
  func.closeLabel();
  func.op(OP.end);
  // The loop's end is a fallthrough the validator still counts, so the block's
  // end is reached by the branch alone.
  func.op(OP.unreachable);
  func.closeLabel();
  func.op(OP.end);
  func.close();
}

/**
 * `(do ((var init step)...) (test result...) body...)`: the test at the top, then
 * the body, then the steps, as the evaluator runs it.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitDo(func, args) {
  if (args.length < 2) {
    throw new LispError('compile: do: expected (do (bindings...) (test result...) body...)');
  }
  const specs = at(args, 0);
  const test = at(args, 1);
  if (!Array.isArray(specs)) throw new LispError('compile: do: expected a binding list');
  if (!Array.isArray(test) || test.length === 0) throw new LispError('compile: do: expected a test');

  /** @type {{ name: string, init: LispValue, step: LispValue | undefined }[]} */
  const pairs = specs.map((spec) => {
    if (!Array.isArray(spec) || spec.length < 2) {
      throw new LispError(`compile: do: bad binding: ${repr(spec)}`);
    }
    const key = at(spec, 0);
    if (!(key instanceof LSymbol)) throw new LispError(`compile: do: bad binding: ${repr(spec)}`);
    return { name: key.name, init: at(spec, 1), step: spec.length > 2 ? spec[2] : undefined };
  });

  /** @type {{ name: string, local: number }[]} */
  const params = [];
  for (const pair of pairs) {
    emitExpr(func, pair.init);
    params.push({ name: pair.name, local: func.temp() });
  }
  // The values sit on the stack in binding order, so they come off in reverse.
  for (let index = params.length - 1; index >= 0; index -= 1) {
    const param = params[index];
    if (param) func.set(param.local);
  }

  func.open();
  const scope = func.scopes[func.scopes.length - 1];
  for (const param of params) scope?.set(param.name, param.local);

  const exit = func.openLabel();
  func.op(OP.block);
  func.code.push(F64);
  const again = func.openLabel();
  func.op(OP.loop);
  func.code.push(EMPTY_BLOCK);

  emitExpr(func, at(test, 0));
  emitTruth(func);
  func.op(OP.if);
  func.code.push(EMPTY_BLOCK);
  func.openLabel();
  if (test.length > 1) {
    emitBody(func, test.slice(1));
  } else {
    func.bits(EMPTY_BITS);
  }
  func.branch(exit);
  func.op(OP.else);
  emitBody(func, args.slice(2));
  func.op(OP.drop);

  // Every step is evaluated before any name changes, as the evaluator does.
  /** @type {(number | undefined)[]} */
  const next = [];
  for (const pair of pairs) {
    if (pair.step === undefined) {
      next.push(undefined);
      continue;
    }
    emitExpr(func, pair.step);
    const temp = func.temp();
    func.set(temp);
    next.push(temp);
  }
  next.forEach((temp, index) => {
    const param = params[index];
    if (temp === undefined || param === undefined) return;
    func.get(temp);
    func.set(param.local);
  });
  func.branch(again);
  func.closeLabel();
  func.op(OP.end);
  func.closeLabel();
  func.op(OP.end);
  func.op(OP.unreachable);
  func.closeLabel();
  func.op(OP.end);
  func.close();
}

/**
 * `(cond (test body...)...)`, with `else` for the clause that always holds.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} clauses the clauses
 * @returns {void}
 */
function emitCond(func, clauses) {
  if (clauses.length === 0) {
    func.bits(EMPTY_BITS);
    return;
  }
  const clause = at(clauses, 0);
  if (!Array.isArray(clause) || clause.length === 0) {
    throw new LispError(`compile: cond: bad clause: ${repr(clause)}`);
  }
  if (clause[0] instanceof LSymbol && clause[0].name === 'else') {
    emitBody(func, clause.slice(1));
    return;
  }
  const test = func.temp();
  emitExpr(func, at(clause, 0));
  func.tee(test);
  emitTruth(func);
  func.op(OP.if);
  func.code.push(F64);
  func.openLabel();
  if (clause.length === 1) {
    func.get(test);
  } else {
    emitBody(func, clause.slice(1));
  }
  func.op(OP.else);
  emitCond(func, clauses.slice(1));
  func.closeLabel();
  func.op(OP.end);
}

/**
 * `(and ...)`: the last value, or `#f` as soon as one is false.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitAnd(func, args) {
  if (args.length === 0) {
    func.bits(TRUE_BITS);
    return;
  }
  const first = func.temp();
  emitExpr(func, at(args, 0));
  func.tee(first);
  emitTruth(func);
  func.op(OP.if);
  func.code.push(F64);
  func.openLabel();
  if (args.length === 1) {
    func.get(first);
  } else {
    emitAnd(func, args.slice(1));
  }
  func.op(OP.else);
  func.bits(FALSE_BITS);
  func.closeLabel();
  func.op(OP.end);
}

/**
 * `(or ...)`: the first value that is not `#f`, or `#f`.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitOr(func, args) {
  if (args.length === 0) {
    func.bits(FALSE_BITS);
    return;
  }
  const first = func.temp();
  emitExpr(func, at(args, 0));
  func.tee(first);
  emitTruth(func);
  func.op(OP.if);
  func.code.push(F64);
  func.openLabel();
  func.get(first);
  func.op(OP.else);
  emitOr(func, args.slice(1));
  func.closeLabel();
  func.op(OP.end);
}

/**
 * `(when test body...)` and `(unless test body...)`: the body's value, or the
 * empty list.
 *
 * @param {boolean} when true for `when`, false for `unless`
 * @returns {Emitter} the emitter
 */
function guardEmitter(when) {
  return (func, args) => {
    if (args.length < 2) throw new LispError('compile: expected a test and a body');
    emitExpr(func, at(args, 0));
    emitTruth(func);
    if (!when) {
      func.op(OP.i32_eqz);
    }
    func.op(OP.if);
    func.code.push(F64);
    func.openLabel();
    emitBody(func, args.slice(1));
    func.op(OP.else);
    func.bits(EMPTY_BITS);
    func.closeLabel();
    func.op(OP.end);
  };
}

/**
 * `(quote literal)`, for the literals that have a value here.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitQuote(func, args) {
  const value = at(args, 0);
  if (Array.isArray(value) && value.length === 0) {
    func.bits(EMPTY_BITS);
    return;
  }
  if (typeof value !== 'number' && typeof value !== 'boolean') refuse(`quote of ${repr(value)}`);
  emitExpr(func, value);
}

/**
 * `(set! name value)`: a local takes the value, and the form answers the empty
 * list, as the evaluator's does. A top-level name is a function here, so it has
 * nowhere to keep a new value yet.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitSet(func, args) {
  if (args.length !== 2) throw new LispError('compile: set!: expected (set! name value)');
  const target = at(args, 0);
  if (!(target instanceof LSymbol)) throw new LispError(`compile: set!: bad name: ${repr(target)}`);
  const local = func.local(target.name);
  if (local === undefined) {
    if (definitions.has(target.name)) refuse(`set! of the top-level name ${target.name}`);
    throw new LispError(`compile: unbound variable: ${target.name}`);
  }
  emitExpr(func, at(args, 1));
  func.set(local);
  func.bits(EMPTY_BITS);
}

/** What each special form compiles to. */
const SPECIALS = new Map([
  ['if', emitIf],
  ['begin', (/** @type {Func} */ func, /** @type {LispValue[]} */ args) => emitBody(func, args)],
  ['let', emitLet],
  ['let*', emitLetStar],
  ['cond', emitCond],
  ['and', emitAnd],
  ['or', emitOr],
  ['when', guardEmitter(true)],
  ['unless', guardEmitter(false)],
  ['quote', emitQuote],
  [
    'lambda',
    (/** @type {Func} */ _func, /** @type {LispValue[]} */ _args) => refuse('a lambda that is not a top-level definition'),
  ],
  ['define', (/** @type {Func} */ _func, /** @type {LispValue[]} */ _args) => refuse('a define inside a body')],
  ['set!', emitSet],
  ['do', emitDo],
  ['guard', (/** @type {Func} */ _func, /** @type {LispValue[]} */ _args) => refuse('guard')],
  ['quasiquote', (/** @type {Func} */ _func, /** @type {LispValue[]} */ _args) => refuse('quasiquote')],
]);

/* ------------------------------------------------------------ primitives */

/**
 * Emit a fold over the arguments with one binary operator, and the identity for
 * no argument. One argument is the argument itself.
 *
 * @param {number} opcode the `f64` operator
 * @param {number} identity the value no arguments produce
 * @returns {Emitter} the emitter
 */
function fold(opcode, identity) {
  return (func, args) => {
    if (args.length === 0) {
      func.number(identity);
      return;
    }
    func.number(identity);
    for (const arg of args) {
      emitExpr(func, arg);
      func.op(opcode);
    }
  };
}

/**
 * Emit a subtraction fold, where one argument is negated.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitMinus(func, args) {
  if (args.length === 0) throw new LispError('compile: -: expected at least one argument');
  emitExpr(func, at(args, 0));
  if (args.length === 1) {
    func.op(OP.f64_neg);
    return;
  }
  for (const arg of args.slice(1)) {
    emitExpr(func, arg);
    func.op(OP.f64_sub);
  }
}

/**
 * Emit a division fold, where one argument is its reciprocal.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitSlash(func, args) {
  if (args.length === 0) throw new LispError('compile: /: expected at least one argument');
  if (args.length === 1) {
    func.number(1);
    emitExpr(func, at(args, 0));
    func.op(OP.f64_div);
    return;
  }
  emitExpr(func, at(args, 0));
  for (const arg of args.slice(1)) {
    emitExpr(func, arg);
    func.op(OP.f64_div);
  }
}

/**
 * `(trunc a b)`: `trunc(a / b)`, the shape `quotient` and `remainder` share.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitTruncatedQuotient(func, args) {
  emitExpr(func, at(args, 0));
  emitExpr(func, at(args, 1));
  func.op(OP.f64_div);
  func.op(OP.f64_trunc);
}

/**
 * A two-argument primitive with a fixed body, over `f64` locals.
 *
 * @param {(func: Func, a: number, b: number) => void} body the code, given the two locals
 * @returns {Emitter} the emitter
 */
function pair(body) {
  return (func, args) => {
    if (args.length !== 2) throw new LispError('compile: expected two arguments');
    emitExpr(func, at(args, 0));
    const a = func.temp();
    func.set(a);
    emitExpr(func, at(args, 1));
    const b = func.temp();
    func.set(b);
    body(func, a, b);
  };
}

/** What each numeric primitive compiles to. */
const PRIMITIVES = new Map([
  ['+', fold(OP.f64_add, 0)],
  ['*', fold(OP.f64_mul, 1)],
  ['-', emitMinus],
  ['/', emitSlash],
  [
    'quotient',
    (/** @type {Func} */ func, /** @type {LispValue[]} */ args) => {
      if (args.length !== 2) throw new LispError('compile: quotient: expected two arguments');
      emitTruncatedQuotient(func, args);
    },
  ],
  [
    'remainder',
    pair((func, a, b) => {
      func.get(a);
      func.get(b);
      func.get(a);
      func.get(b);
      func.op(OP.f64_div);
      func.op(OP.f64_trunc);
      func.op(OP.f64_mul);
      func.op(OP.f64_sub);
    }),
  ],
  [
    'modulo',
    pair((func, a, b) => {
      // ((a % b) + b) % b, where `%` is the remainder WASM has no opcode for.
      func.get(a);
      func.get(b);
      func.get(a);
      func.get(b);
      func.op(OP.f64_div);
      func.op(OP.f64_trunc);
      func.op(OP.f64_mul);
      func.op(OP.f64_sub);
      func.get(b);
      func.op(OP.f64_add);
      const sum = func.temp();
      func.set(sum);
      func.get(sum);
      func.get(b);
      func.get(sum);
      func.get(b);
      func.op(OP.f64_div);
      func.op(OP.f64_trunc);
      func.op(OP.f64_mul);
      func.op(OP.f64_sub);
    }),
  ],
  [
    'abs',
    (/** @type {Func} */ func, /** @type {LispValue[]} */ args) => {
      emitExpr(func, at(args, 0));
      func.op(OP.f64_abs);
    },
  ],
  ['min', fold(OP.f64_min, Number.POSITIVE_INFINITY)],
  ['max', fold(OP.f64_max, Number.NEGATIVE_INFINITY)],
  [
    'sqrt',
    (/** @type {Func} */ func, /** @type {LispValue[]} */ args) => {
      emitExpr(func, at(args, 0));
      func.op(OP.f64_sqrt);
    },
  ],
  [
    'floor',
    (/** @type {Func} */ func, /** @type {LispValue[]} */ args) => {
      emitExpr(func, at(args, 0));
      func.op(OP.f64_floor);
    },
  ],
  [
    'ceiling',
    (/** @type {Func} */ func, /** @type {LispValue[]} */ args) => {
      emitExpr(func, at(args, 0));
      func.op(OP.f64_ceil);
    },
  ],
  [
    'round',
    (/** @type {Func} */ func, /** @type {LispValue[]} */ args) => {
      // Math.round: half up, so floor(x + 0.5) rather than WASM's half-even.
      emitExpr(func, at(args, 0));
      func.number(0.5);
      func.op(OP.f64_add);
      func.op(OP.f64_floor);
    },
  ],
  ['zero?', test((func, arg) => {
    func.get(arg);
    func.number(0);
    func.op(OP.f64_eq);
  })],
  ['even?', test((func, arg) => {
    // arg - 2 * trunc(arg / 2) is zero
    func.get(arg);
    func.number(2);
    func.get(arg);
    func.number(2);
    func.op(OP.f64_div);
    func.op(OP.f64_trunc);
    func.op(OP.f64_mul);
    func.op(OP.f64_sub);
    func.number(0);
    func.op(OP.f64_eq);
  })],
  ['odd?', test((func, arg) => {
    func.get(arg);
    func.number(2);
    func.get(arg);
    func.number(2);
    func.op(OP.f64_div);
    func.op(OP.f64_trunc);
    func.op(OP.f64_mul);
    func.op(OP.f64_sub);
    func.op(OP.f64_abs);
    func.number(1);
    func.op(OP.f64_eq);
  })],
  ['not', test((func, arg) => {
    func.get(arg);
    emitTruth(func);
    func.op(OP.i32_eqz);
  })],
  [
    'time-ms',
    (/** @type {Func} */ func, /** @type {LispValue[]} */ args) => {
      if (args.length !== 0) throw new LispError('compile: time-ms: expected no arguments');
      func.i32(SYSCALL.timeMs);
      for (let index = 0; index < 4; index += 1) func.i32(0);
      func.call(SYSCALL_INDEX);
      func.op(OP.f64_convert_i32_s);
    },
  ],
]);

/**
 * A predicate: one argument, a flag, and a boolean as its value.
 *
 * @param {(func: Func, arg: number) => void} body the code that leaves a flag
 * @returns {Emitter} the emitter
 */
function test(body) {
  return (func, args) => {
    if (args.length !== 1) throw new LispError('compile: expected one argument');
    func.bits(TRUE_BITS);
    func.bits(FALSE_BITS);
    emitExpr(func, at(args, 0));
    const arg = func.temp();
    func.set(arg);
    body(func, arg);
    func.op(OP.select);
  };
}

/**
 * A comparison over every neighbouring pair, true when there are no pairs.
 *
 * @param {number} opcode the `f64` comparison
 * @returns {Emitter} the emitter
 */
function comparison(opcode) {
  return (func, args) => {
    if (args.length < 2) {
      func.bits(TRUE_BITS);
      return;
    }
    func.bits(TRUE_BITS);
    func.bits(FALSE_BITS);
    for (let index = 1; index < args.length; index += 1) {
      emitExpr(func, at(args, index - 1));
      emitExpr(func, at(args, index));
      func.op(opcode);
      if (index > 1) func.op(OP.i32_and);
    }
    func.op(OP.select);
  };
}

PRIMITIVES.set('=', comparison(OP.f64_eq));
PRIMITIVES.set('<', comparison(OP.f64_lt));
PRIMITIVES.set('>', comparison(OP.f64_gt));
PRIMITIVES.set('<=', comparison(OP.f64_le));
PRIMITIVES.set('>=', comparison(OP.f64_ge));

/** The name the module imports `syscall` under; it is the first function. */
const SYSCALL_INDEX = 0;

/* ------------------------------------------------------------ the program */

/**
 * A top-level definition: a function of its parameters, and the index in the
 * module that calls it.
 *
 * @typedef {object} Definition
 * @property {number} index the function's index in the module
 * @property {number} arity how many parameters it takes
 */

/**
 * The definitions of the program being compiled. Compiling is synchronous, so
 * one table serves the recursion the codegen does; `compileProgram` replaces it
 * with a fresh one so a second program cannot see the first one's names.
 *
 * @type {Map<string, Definition>}
 */
let definitions = new Map();

/**
 * The parameter names of a `lambda` or a procedure definition.
 *
 * @param {LispValue} form the parameter list as written
 * @param {string} who the name of the form, for the error
 * @returns {string[]} the names
 * @throws {LispError} when the list is not one
 */
function paramsOf(form, who) {
  if (!Array.isArray(form)) throw new LispError(`compile: ${who}: expected a parameter list`);
  return form.map((param) => {
    if (!(param instanceof LSymbol)) throw new LispError(`compile: ${who}: bad parameter: ${repr(param)}`);
    return param.name;
  });
}

/**
 * Read a top-level `define` as a procedure, or as a value held in one.
 *
 * @param {LispValue[]} form the definition
 * @returns {{ name: string, params: string[], body: LispValue[] }} what it defines
 * @throws {LispError} when the form is not a definition the compiler can take
 */
function readDefinition(form) {
  const target = at(form, 1);
  if (Array.isArray(target)) {
    // (define (name p...) body...)
    const head = at(target, 0);
    if (!(head instanceof LSymbol)) throw new LispError(`compile: define: bad name: ${repr(head)}`);
    return { name: head.name, params: paramsOf(target.slice(1), 'define'), body: form.slice(2) };
  }
  if (target instanceof LSymbol) {
    const value = at(form, 2);
    if (Array.isArray(value) && headName(value) === 'lambda') {
      // (define name (lambda (p...) body...))
      return { name: target.name, params: paramsOf(at(value, 1), 'define'), body: value.slice(2) };
    }
    // (define name value): a function of no parameters, so every reference calls it.
    return { name: target.name, params: [], body: [value] };
  }
  throw new LispError(`compile: define: bad name: ${repr(target)}`);
}

/**
 * Compile a program.
 *
 * The result is a whole module: `run()` computes the program's last top-level
 * expression and answers its value, `run_bits()` answers it as 64 bits,
 * `abi_version()` answers the ABI it was built against, and `memory` is the
 * linear memory the module owns.
 *
 * @param {string} source the program, read the way the prompt reads it
 * @returns {{ bytes: Uint8Array<ArrayBuffer>, functions: string[], abi: number }} the module and what it defines
 * @throws {LispError} when a form is not readable, or not compilable yet
 */
export function compileProgram(source) {
  const forms = read(source);
  definitions = new Map();

  /** @type {{ name: string, params: string[], body: LispValue[] }[]} */
  const declared = [];
  /** @type {LispValue[]} */
  const statements = [];

  for (const form of forms) {
    if (Array.isArray(form) && headName(form) === 'define') {
      if (form.length < 3) throw new LispError('compile: define: expected (define name value)');
      const declaration = readDefinition(form);
      if (definitions.has(declaration.name)) {
        throw new LispError(`compile: ${declaration.name} is defined twice`);
      }
      declared.push(declaration);
      // The import is function 0, so the first definition is 1.
      definitions.set(declaration.name, { index: declared.length, arity: declaration.params.length });
      continue;
    }
    statements.push(form);
  }

  /** @type {Func[]} */
  const functions = [];
  for (const declaration of declared) {
    const func = new Func(declaration.params.length);
    const scope = func.scopes[0];
    declaration.params.forEach((param, index) => scope?.set(param, index));
    emitBody(func, declaration.body);
    functions.push(func);
  }

  const run = new Func(0);
  if (statements.length === 0) {
    run.bits(EMPTY_BITS);
  } else {
    for (const statement of statements.slice(0, -1)) {
      emitExpr(run, statement);
      run.op(OP.drop);
    }
    const last = statements[statements.length - 1];
    if (last === undefined) throw new LispError('compile: a program is missing its last form');
    emitExpr(run, last);
  }
  functions.push(run);

  /** @type {{ params: number[], results: number[] }[]} */
  const types = [];
  /** @type {Map<string, number>} */
  const known = new Map();
  /**
   * @param {number[]} params the parameter types
   * @param {number[]} results the result types
   * @returns {number} the type's index
   */
  const signature = (params, results) => {
    const key = `${params.join(',')}->${results.join(',')}`;
    const found = known.get(key);
    if (found !== undefined) return found;
    const index = types.length;
    types.push({ params, results });
    known.set(key, index);
    return index;
  };

  const syscallType = signature([I32, I32, I32, I32, I32], [I32]);
  const runType = signature([], [F64]);
  const i64Type = signature([], [I64]);
  const abiType = signature([], [I32]);
  const functionTypes = declared.map((declaration) => {
    const params = declaration.params.map(() => F64);
    return signature(params, [F64]);
  });

  const runIndex = functions.length;
  // `run_bits` answers the same value as its 64 bits, so a host reads a NaN
  // payload (which is how `#t`, `#f` and the empty list travel) without a
  // conversion that could canonicalise it.
  const runBits = new Func(0);
  runBits.code.push(OP.call, ...uleb(runIndex));
  runBits.op(OP.i64_reinterpret_f64);
  functions.push(runBits);
  const abiIndex = functions.length + 1;

  const typeSection = vector(
    types.map((type) => [
      0x60,
      ...uleb(type.params.length),
      ...type.params,
      ...uleb(type.results.length),
      ...type.results,
    ]),
  );

  const importSection = vector([[...name('env'), ...name('syscall'), 0x00, ...uleb(syscallType)]]);

  const declaredTypes = [...functionTypes, runType, i64Type, abiType];
  const funcs = vector(
    declaredTypes.map((index) => {
      if (index === undefined) throw new LispError('compile: a signature went missing');
      return uleb(index);
    }),
  );

  const memorySection = vector([[0x00, ...uleb(1)]]);
  const exportSection = vector([
    [...name('memory'), 0x02, ...uleb(0)],
    [...name('run'), 0x00, ...uleb(runIndex)],
    [...name('run_bits'), 0x00, ...uleb(runIndex + 1)],
    [...name('abi_version'), 0x00, ...uleb(abiIndex)],
  ]);

  /**
   * One function's code entry: its body's length, its locals, its instructions.
   *
   * @param {number[]} code the instructions
   * @param {number} locals how many `f64` locals it declares
   * @returns {number[]} the entry
   */
  const entry = (code, locals) => {
    const body = [
      ...(locals === 0 ? uleb(0) : [1, ...uleb(locals), F64]),
      ...code,
      OP.end,
    ];
    return [...uleb(body.length), ...body];
  };

  const codeEntries = [
    ...functions.map((func) => entry(func.code, func.locals)),
    entry([OP.i32_const, ...sleb(BigInt(ABI_VERSION))], 0),
  ];

  const bytes = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d,
    0x01, 0x00, 0x00, 0x00,
    ...section(1, typeSection),
    ...section(2, importSection),
    ...section(3, funcs),
    ...section(5, memorySection),
    ...section(7, exportSection),
    ...section(10, vector(codeEntries)),
  ]);

  return { bytes, functions: declared.map((declaration) => declaration.name), abi: ABI_VERSION };
}
