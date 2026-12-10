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
 * - `set!` of a local or of a top-level value, a named `let` and `do`: a loop
 *   branches back to its own top, so an iteration costs no stack.
 * - Top-level `define` of a value or of a procedure, and calls to it, so
 *   recursion works (`fact`, `fib`). A value lives in eight bytes of the data
 *   segment and is stored where the `define` is, in order with the other forms,
 *   so `set!` can change it and the next form sees the change.
 * - The numeric primitives the evaluator binds: arithmetic, comparison,
 *   `quotient`, `remainder`, `modulo`, `abs`, `min`, `max`, `sqrt`, `expt`,
 *   `floor`, `ceiling`, `round`, `zero?`, `even?`, `odd?` and `not`.
 * - The type tests `number?`, `integer?` and `boolean?`: a value that carries a
 *   tag is not a number, so a NaN that arithmetic makes is one, as the evaluator
 *   counts it, and `integer?` is false for an infinity.
 * - The text primitives `string-upcase`, `string-downcase`, `string-split`,
 *   `string-join`, `number->string` and `string->number`. Case is mapped for
 *   ASCII only, a number is printed by the host's own printer, and one is read
 *   from a sign, digits with an optional point and an optional exponent, or in
 *   hex, octal or binary after a `0x`, `0o` or `0b` prefix.
 * - `(time-ms)`, which asks the host through syscall 2, so the module's whole
 *   ABI boundary is proved by running one form.
 * - Strings: a literal, `string-length`, `string-append`, `substring`,
 *   `string=?` and `string?`, with the code-point counting the evaluator does.
 * - Lists: `cons`, `car`, `cdr`, `list`, `null?`, `pair?`, `list?`, `length`,
 *   `append`, `reverse`, `list-ref`, and `quote` of a list of literals. The
 *   operands of a call are read left to right, as the evaluator reads them, so a
 *   `set!` or a `display` in one happens before the next: `(let ((k 0)) (list
 *   (begin (set! k 1) k) k))` is `(1 1)`.
 * - `display` and `echo` of any value: its display form and a newline, so a
 *   program can print what it builds and what it computes. `write` prints the
 *   written form instead, which quotes a string, and `newline` prints an empty
 *   line. The host prints a value through syscall 20, which has the printer the
 *   evaluator uses.
 * - `for-each`, `map` and `filter` over a list, with a top-level procedure, a
 *   `lambda` or a one-argument primitive the compiler calls once for each item,
 *   so a program can walk what it built and print it, or build a new list from
 *   it.
 * - A `define` in a body makes a local of the name, as the evaluator does: it
 *   reaches the end of that body only, a `set!` changes it and a closure shares
 *   it, and one definition can call another written above it or below it, so a
 *   helper lives where it is used: `(let () (define (double n) (* n 2)) (double
 *   4))` is 8. A define at any depth in the same scope binds there too: the run of
 *   forms a `begin`, a `when`, a `cond` clause or a `guard` body holds is not a
 *   scope of its own, so `(if #t (define x 1) 2) x` is 1, in a body and at the
 *   top level alike. A procedure a form inside a form defines holds a procedure
 *   value in a slot, so `(if #t (define (g) 5)) (g)` is 5 and `map` takes it.
 * - `guard`: the body runs, and a failure in it — `car` or `cdr` of something
 *   that is not a pair, or `(error text)` — branches to the guard's clauses with
 *   the message bound to its variable. A failure inside a procedure the body
 *   calls returns from that procedure and is caught by the nearest guard on the
 *   way out. The variable is the message string and `error-object-message` is
 *   the identity, so a clause reads the text the evaluator's object carries.
 * - `quasiquote`: a template of literals, symbols and lists, with `(unquote x)`
 *   filled in and `(unquote-splicing x)` spliced at the first level. A nesting
 *   keeps its form and fills what is inside one level away, so a `quasiquote`
 *   inside a template is a list `(quasiquote …)` with its own unquotes kept.
 * - Symbols: `'a` and a symbol in a template are values of their own, the block of
 *   the name under a tag of its own, so `symbol?`, `symbol->string` and
 *   `string->symbol` work on them and two symbols of one name are `eq?`. The host
 *   prints a symbol as its name, and a failure names it that way too.
 * - Characters: `#\a` is its code point in a NaN payload of its own, `char?`
 *   tests the tag, `char=?` compares two, `char->integer` and `integer->char`
 *   convert, and the host prints a character as `display` and `write` do.
 *   `string-ref` and `string` count characters, not bytes.
 * - `eq?`: two strings compare by their text, as the evaluator compares
 *   JavaScript strings, and everything else compares by its bits. An empty list
 *   is a fresh value each time, as the evaluator's arrays are, so two are `eq?`
 *   only when one value is held in two names.
 *
 * - Procedure values: a `lambda` anywhere is a block naming its function, its
 *   arity and its name, with the values it copies from the body around it. The
 *   module's dispatch reads that block, counts the arguments and calls the
 *   function, so a value can be held in a name, returned and passed on. A local a
 *   lambda body mentions lives in a cell, so the closure gets the cell's address
 *   and both sides read one value: a `set!` inside the closure and one outside it
 *   is one change, as the evaluator's shared binding is. `apply` and `procedure?`
 *   work on a value, and `map`, `filter`,
 *   `for-each`, `remove`, `find`, `any`, `every`, `sort` and `fold` take one
 *   where they took a name, a `lambda` or a primitive. A top-level procedure a
 *   `set!` reaches lives in a slot that holds a procedure value, so the `set!`
 *   changes the procedure every call reaches, as the evaluator's binding does:
 *   `(define (f) 1) (set! f (lambda () 2)) (f)` is 2. A primitive is a value
 *   too: it names a wrapper the dispatch calls with the count it was given, so
 *   `(apply + (list 1 2))` is 3 and `(map car (list (list 1)))` is `(1)`. The
 *   table below names 81 primitives, each with the smallest and the largest count
 *   it takes — the numbers, the comparisons, the list, string and character
 *   primitives, the ones that take a procedure, `procedure?`, `apply`, the four
 *   output primitives and `error` — and the pace holds every name and count in it
 *   to the evaluator's own declaration. `display`, `echo`, `write` and `newline`
 *   are values the same way, so `(map echo (list 1 2))` prints both and answers
 *   `(#t #t)`, and an `error` value joins its arguments' display text with a
 *   space, as the evaluator's join does, so `(apply error (list "a" 2))` reports
 *   `a 2`, and a call to `error` joins its operands the same way, so `(error "x"
 *   2)` reports `x 2`; a call with no operand is refused. A call through a value
 *   carries any number of arguments: they travel in
 *   a vector the call fills, a function reads the ones it takes, and a primitive that takes
 *   any count folds them one at a time, so `(lambda (a b c d e) …)` is a value and
 *   `(apply + (list 1 2 3 4 5))` is 15. A primitive the table does not name is
 *   refused as one. `error-object-message` is the one name left out: the
 *   compiler's guard binds the message text itself and has no error object, so a
 *   value form could not tell one from any other string.
 *
 * What it refuses, with the form's name in the error: `error-object-message` used
 * as a value, and a badly aimed form like `(set! 1 2)`. A refusal is a
 * refusal, not a wrong answer: the
 * compiler says which form it cannot take yet.
 *
 * Values are `f64`. A number is its own value, and the three non-numbers are
 * NaN payloads that arithmetic never makes, so `#f` is not `0` and `(if 0 1 2)`
 * is `1` on both sides. A string and a pair are a pointer into the module's
 * memory, carried in a NaN payload of their own: a string is a block of
 * `[u32 length][UTF-8 bytes]`, a pair is two `f64`s, and a literal sits in the
 * data segment so it costs no allocation. Everything else is allocated from a
 * heap that grows the memory when it needs to.
 *
 * Compiled arithmetic has no type checks: a program that adds a boolean gets a
 * NaN where the evaluator raises `+: not a number`. The list and string
 * primitives that name a value in their failure do check what they take, as the
 * evaluator does — `car`, `cdr`, `list-ref`, `string-ref` and `substring` — so a
 * program of the right types never sees a difference.
 */

import { ABI_VERSION, SYSCALL, VALUE_TEXT_LIMIT } from '../os/abi.js';
import { read } from './reader.js';
import { LChar, LSymbol, LispError, repr } from './values.js';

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

/**
 * A string and a pair are a pointer into the module's memory, carried in a NaN
 * payload of their own: the top 16 bits say which, and the low 32 are the
 * address. A character is its code point in the same place, and an empty list
 * is a counter, so each one has an identity of its own. A number is never a
 * NaN, so the five tags cannot be mistaken for one.
 */
/** How the dispatch calls a procedure value: a definition or a closure takes the
 * values it copied and its own arguments, and a primitive takes the count the
 * call gave and the address of the vector the arguments are in. */
const PROCEDURE_PLAIN = 0;
const PROCEDURE_PRIMITIVE = 1;

const STRING_TAG = 0x7ffa_0000_0000_0000n;
const CONS_TAG = 0x7ffb_0000_0000_0000n;
const CHAR_TAG = 0x7ffc_0000_0000_0000n;
const EMPTY_TAG = 0x7ffd_0000_0000_0000n;
const PROCEDURE_TAG = 0x7ffe_0000_0000_0000n;
/** A symbol's payload is the block of its name, tagged so `symbol?` can tell it. */
const SYMBOL_TAG = 0x7fff_0000_0000_0000n;
const TAG_MASK = 0xffff_0000_0000_0000n;
const FALSE_TAG_WORD = 0x7ff9n;

/** The positive and negative infinities, and a NaN, as bit patterns. */
const POSITIVE_INFINITY_BITS = 0x7ff0_0000_0000_0000n;
const NEGATIVE_INFINITY_BITS = 0xfff0_0000_0000_0000n;
const NAN_BITS = 0x7ff8_0000_0000_0000n;
const ADDRESS_MASK = 0xffff_ffffn;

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
  i32_ne: 0x47,
  i32_gt_u: 0x4b,
  i32_ge_u: 0x4f,
  i32_lt_u: 0x49,
  i32_and: 0x71,
  i32_or: 0x72,
  i32_add: 0x6a,
  i32_sub: 0x6b,
  i32_mul: 0x6c,
  i32_shl: 0x74,
  i32_shr_u: 0x76,
  i32_load: 0x28,
  i32_load8_u: 0x2d,
  i32_store: 0x36,
  i32_store8: 0x3a,
  f64_load: 0x2b,
  f64_store: 0x39,
  memory_size: 0x3f,
  memory_grow: 0x40,
  global_get: 0x23,
  global_set: 0x24,
  i64_eq: 0x51,
  i64_lt_u: 0x54,
  i64_sub: 0x7d,
  i64_and: 0x83,
  i64_shr_u: 0x88,
  i64_or: 0x84,
  i64_extend_i32_u: 0xad,
  i32_wrap_i64: 0xa7,
  f64_reinterpret_i64: 0xbf,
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
  f64_convert_i32_u: 0xb8,
  i32_trunc_f64_s: 0xaa,
  i64_reinterpret_f64: 0xbd,
});

/**
 * The value a program's 64 bits mean, so a host reads an answer without a
 * JavaScript number that could canonicalise a NaN payload.
 *
 * A string, a pair or a procedure is a pointer into the module's memory, so the
 * memory is needed to read one: the host passes the module's own `memory` export.
 *
 * @param {bigint} bits the bits `run_bits` answered
 * @param {WebAssembly.Memory} [memory] the module's memory, for a string, a list, a procedure or a symbol
 * @returns {LispValue} the value
 * @throws {Error} when the bits name a pointer value and there is no memory
 */
export function valueOfBits(bits, memory) {
  if (bits === FALSE_BITS) return false;
  if (bits === TRUE_BITS) return true;
  if (bits === EMPTY_BITS || (bits & TAG_MASK) === EMPTY_TAG) return [];
  const tag = bits & TAG_MASK;
  if (tag === CHAR_TAG) return new LChar(String.fromCodePoint(Number(bits & ADDRESS_MASK)));
  if (tag === STRING_TAG || tag === CONS_TAG || tag === PROCEDURE_TAG || tag === SYMBOL_TAG) {
    if (!memory) {
      throw new Error('compile: a string, a list, a procedure or a symbol needs the module memory');
    }
    return readValue(bits, memory, 0);
  }
  BITS.setBigUint64(0, bits, true);
  return BITS.getFloat64(0, true);
}

/**
 * Read one value out of the module's memory, following a pair's `cdr` to the
 * end of the list.
 *
 * @param {bigint} bits the value's bits
 * @param {WebAssembly.Memory} memory the module's memory
 * @param {number} depth how many lists deep the read already is
 * @returns {LispValue} the value
 * @throws {Error} when a list nests deeper than a reader should follow
 */
function readValue(bits, memory, depth) {
  if (depth > 1000) throw new Error('compile: a value nests too deep to read');
  if (bits === FALSE_BITS) return false;
  if (bits === TRUE_BITS) return true;
  if (bits === EMPTY_BITS || (bits & TAG_MASK) === EMPTY_TAG) return [];
  const tag = bits & TAG_MASK;
  const address = Number(bits & ADDRESS_MASK);
  if (tag === CHAR_TAG) return new LChar(String.fromCodePoint(address));
  const view = new DataView(memory.buffer);
  if (tag === SYMBOL_TAG) {
    const length = view.getUint32(address, true);
    const bytes = new Uint8Array(memory.buffer, address + 4, length);
    return new LSymbol(new TextDecoder().decode(bytes));
  }
  if (tag === PROCEDURE_TAG) {
    // A procedure is a block naming its function, its counts, its name and how it
    // is called, so a printer names it the way the evaluator does.
    if (address + 16 > memory.buffer.byteLength) {
      throw new Error('compile: a procedure names a block outside the module memory');
    }
    const name = readValue(STRING_TAG | BigInt(view.getUint32(address + 8, true)), memory, depth);
    const kind = view.getUint32(address + 12, true) === PROCEDURE_PRIMITIVE ? 'primitive' : 'procedure';
    return /** @type {LispValue} */ (/** @type {unknown} */ ({ kind, name }));
  }
  if (tag === STRING_TAG) {
    const length = view.getUint32(address, true);
    const bytes = new Uint8Array(memory.buffer, address + 4, length);
    return new TextDecoder().decode(bytes);
  }
  if (tag === CONS_TAG) {
    /** @type {LispValue[]} */
    const out = [];
    let cell = bits;
    while ((cell & TAG_MASK) === CONS_TAG) {
      const at = Number(cell & ADDRESS_MASK);
      out.push(readValue(view.getBigUint64(at, true), memory, depth + 1));
      cell = view.getBigUint64(at + 8, true);
    }
    // A list that does not end in the empty list keeps its tail, as the
    // evaluator's `cons` does when its second argument is not a list.
    if (cell !== EMPTY_BITS && (cell & TAG_MASK) !== EMPTY_TAG) out.push(readValue(cell, memory, depth + 1));
    return out;
  }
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
  // A tag such as `TAG_MASK` is written as an unsigned pattern, and a 64-bit
  // constant is signed: the same bits, read as a negative number.
  let rest = BigInt.asIntN(64, value);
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

  /** The types of the extra locals this body declared, in order. @type {number[]} */
  localTypes = [];

  /** The scopes, innermost last. @type {Map<string, number>[]} */
  scopes = [new Map()];

  /** The named lets in scope, innermost last. @type {Map<string, Loop>[]} */
  loops = [new Map()];

  /** The blocks, loops and `if`s open in this body, innermost last. @type {number[]} */
  labels = [];

  /** The `guard` handlers open in this body, innermost last. @type {number[]} */
  guards = [];

  /**
   * The locals that live in a cell: the address of the value, which a closure may
   * hold as well, so a `set!` on either side changes the one binding.
   * @type {Set<number>}
   */
  cells = new Set();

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
   * Push an `i64` constant.
   *
   * @param {number} value the integer
   * @returns {void}
   */
  i64(value) {
    this.code.push(OP.i64_const, ...sleb(BigInt(value)));
  }

  /**
   * Allocate an unnamed local and return its index. A local is zero-filled, so a
   * temporary is ready before the code that fills it runs.
   *
   * @returns {number} the local's index
   */
  temp(type = F64) {
    const index = this.params + this.localTypes.length;
    this.localTypes.push(type);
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

/* -------------------------------------------------------------- the heap */

/**
 * The strings a program mentions, and where each one sits in the module's
 * memory. A literal is a block of `[u32 length][bytes]` that the data segment
 * writes at instantiation, so a literal costs no allocation and two mentions of
 * the same text are the same block.
 *
 * @type {Map<string, number>}
 */
let pool = new Map();

/** The data segment's blocks, in the order the pool grew. @type {Uint8Array[]} */
let poolBytes = [];

/** How many bytes the pool holds. @type {number} */
let poolSize = 0;

/**
 * The scratch area a host call needs, at the front of the data segment: `expt`
 * writes its base and exponent here and reads the answer back, so no allocation
 * and no fifth syscall argument is needed. The values and the literals follow it.
 */
const SCRATCH_BYTES = 24;

/** Where `expt` puts the base, the exponent and the answer. */
const EXPT_SCRATCH = 0;

/** Where the host writes a value's text for a failure message. */
const FORMAT_SCRATCH = SCRATCH_BYTES;

/** The first byte after the scratch: the value slots sit here. */
const SLOT_BASE = FORMAT_SCRATCH + VALUE_TEXT_LIMIT;

/** The global holding the failure flag: zero for none, one for a failure. */
const FAILURE_GLOBAL = 1;

/** The global holding the message of the last failure, as a string value. */
const FAILURE_VALUE_GLOBAL = 2;

/** The global holding how many empty lists a program has made. */
const EMPTY_COUNTER_GLOBAL = 3;

/**
 * The address of a string literal, adding it to the pool the first time.
 *
 * @param {string} text the literal
 * @returns {number} its address in the module's memory
 */
function literalAddress(text) {
  const found = pool.get(text);
  if (found !== undefined) return found;
  const bytes = new TextEncoder().encode(text);
  const block = new Uint8Array(4 + bytes.length);
  new DataView(block.buffer).setUint32(0, bytes.length, true);
  block.set(bytes, 4);
  const address = poolSize;
  pool.set(text, address);
  poolBytes.push(block);
  poolSize += block.length;
  const pad = (8 - (poolSize % 8)) % 8;
  if (pad > 0) {
    poolBytes.push(new Uint8Array(pad));
    poolSize += pad;
  }
  return address;
}

/**
 * Turn a string or a pair value on the stack into its address.
 *
 * @param {Func} func the body being built
 * @returns {void}
 */
function untagPointer(func) {
  func.op(OP.i64_reinterpret_f64);
  func.code.push(OP.i64_const, ...sleb(ADDRESS_MASK));
  func.op(OP.i64_and);
  func.op(OP.i32_wrap_i64);
}

/**
 * Turn the address on the stack into a value under one of the two tags.
 *
 * @param {Func} func the body being built
 * @param {bigint} tag {@link STRING_TAG} or {@link CONS_TAG}
 * @returns {void}
 */
function tagPointer(func, tag) {
  func.op(OP.i64_extend_i32_u);
  func.code.push(OP.i64_const, ...sleb(tag));
  func.op(OP.i64_or);
  func.op(OP.f64_reinterpret_i64);
}

/**
 * Leave a flag on the stack: one when the value carries `tag`.
 *
 * @param {Func} func the body being built
 * @param {bigint} tag {@link STRING_TAG} or {@link CONS_TAG}
 * @returns {void}
 */
function emitTagged(func, tag) {
  func.op(OP.i64_reinterpret_f64);
  func.code.push(OP.i64_const, ...sleb(TAG_MASK));
  func.op(OP.i64_and);
  func.code.push(OP.i64_const, ...sleb(tag));
  func.op(OP.i64_eq);
}

/**
 * Leave a fresh empty list on the stack. The evaluator makes a new array for
 * every empty list it answers, so two are `eq?` only when they are the same
 * value; a counter gives each one an identity of its own.
 *
 * @param {Func} func the body being built
 * @returns {void}
 */
function emitNewEmpty(func) {
  const serial = func.temp(I32);
  func.op(OP.global_get);
  func.code.push(EMPTY_COUNTER_GLOBAL);
  func.i32(1);
  func.op(OP.i32_add);
  func.tee(serial);
  func.op(OP.global_set);
  func.code.push(EMPTY_COUNTER_GLOBAL);
  func.get(serial);
  func.op(OP.i64_extend_i32_u);
  func.code.push(OP.i64_const, ...sleb(EMPTY_TAG));
  func.op(OP.i64_or);
  func.op(OP.f64_reinterpret_i64);
}

/**
 * Leave a flag on the stack: one when the `f64` on top is an empty list, which
 * is the literal empty or one a fresh counter made.
 *
 * @param {Func} func the body being built
 * @returns {void}
 */
function emitIsEmpty(func) {
  const bits = func.temp(I64);
  func.op(OP.i64_reinterpret_f64);
  func.set(bits);
  func.get(bits);
  func.code.push(OP.i64_const, ...sleb(EMPTY_BITS));
  func.op(OP.i64_eq);
  func.get(bits);
  func.code.push(OP.i64_const, ...sleb(TAG_MASK));
  func.op(OP.i64_and);
  func.code.push(OP.i64_const, ...sleb(EMPTY_TAG));
  func.op(OP.i64_eq);
  func.op(OP.i32_or);
}

/* ----------------------------------------------------------- the helpers */

/**
 * The helpers every module carries, in the order they are appended. Their
 * indices come after the program's own functions, so adding one does not move a
 * definition's index.
 */
const HELPER = Object.freeze({
  alloc: 0,
  stringNew: 1,
  consNew: 2,
  stringLength: 3,
  stringEq: 4,
  stringSub: 5,
  stringConcat: 6,
  listLength: 7,
  listAppend: 8,
  listReverse: 9,
  listRef: 10,
  listIs: 11,
  utf8Put: 12,
  utf8First: 13,
  equalIs: 14,
  stringMapCase: 15,
  stringJoin: 16,
  stringSplit: 17,
  numberParse: 18,
});

/** The index of the first helper, set by `compileProgram`. @type {number} */
let helperBase = 0;

/**
 * The index of the first function a value names that is not a definition, set by
 * `compileProgram`: a closure or a primitive's wrapper.
 * @type {number}
 */
let extrasBase = 0;

/**
 * The functions a value names that the program did not define, in the order the
 * module holds them. A closure's parameters are the values it copies and the
 * cells it shares, and a primitive's wrapper takes the count the dispatch gave.
 * @type {{ func: Func, params: number[] }[]}
 */
let extras = [];

/**
 * Every procedure a value can name, with the index of its function, the counts it
 * takes and how the dispatch calls it: {@link PROCEDURE_PLAIN} for a definition or
 * a closure and {@link PROCEDURE_PRIMITIVE} for a primitive.
 * @type {{ index: number, min: number, max: number, kind: number }[]}
 */
let procedures = [];

/** The wrappers a program made, by the primitive's name. @type {Map<string, { index: number, min: number, max: number, kind: number }>} */
let primitiveValues = new Map();

/**
 * The primitives a program may hold as a value, with the smallest and the largest
 * count of arguments each takes: `Infinity` is a primitive that takes any count.
 * A wrapper for a primitive of a few counts has one arm for each, and a wrapper
 * for one that takes any count folds the arguments, so neither carries a bound.
 * The pace holds every name and count here against the evaluator's own declaration,
 * so the two cannot drift.
 *
 * @type {Map<string, { min: number, max: number }>}
 */
export const PRIMITIVE_VALUES = new Map([
  ['+', { min: 0, max: Infinity }],
  ['-', { min: 1, max: Infinity }],
  ['*', { min: 0, max: Infinity }],
  ['/', { min: 1, max: Infinity }],
  ['=', { min: 1, max: Infinity }],
  ['<', { min: 1, max: Infinity }],
  ['>', { min: 1, max: Infinity }],
  ['<=', { min: 1, max: Infinity }],
  ['>=', { min: 1, max: Infinity }],
  ['min', { min: 1, max: Infinity }],
  ['max', { min: 1, max: Infinity }],
  ['list', { min: 0, max: Infinity }],
  ['append', { min: 0, max: Infinity }],
  ['string-append', { min: 0, max: Infinity }],
  ['abs', { min: 1, max: 1 }],
  ['not', { min: 1, max: 1 }],
  ['car', { min: 1, max: 1 }],
  ['cdr', { min: 1, max: 1 }],
  ['cadr', { min: 1, max: 1 }],
  ['caddr', { min: 1, max: 1 }],
  ['length', { min: 1, max: 1 }],
  ['reverse', { min: 1, max: 1 }],
  ['null?', { min: 1, max: 1 }],
  ['pair?', { min: 1, max: 1 }],
  ['number?', { min: 1, max: 1 }],
  ['number->string', { min: 1, max: 1 }],
  ['string-length', { min: 1, max: 1 }],
  ['cons', { min: 2, max: 2 }],
  ['equal?', { min: 2, max: 2 }],
  ['eq?', { min: 2, max: 2 }],
  ['list-ref', { min: 2, max: 2 }],
  ['string=?', { min: 2, max: 2 }],
  ['procedure?', { min: 1, max: 1 }],
  ['apply', { min: 2, max: 2 }],
  ['quotient', { min: 2, max: 2 }],
  ['remainder', { min: 2, max: 2 }],
  ['modulo', { min: 2, max: 2 }],
  ['expt', { min: 2, max: 2 }],
  ['sqrt', { min: 1, max: 1 }],
  ['floor', { min: 1, max: 1 }],
  ['ceiling', { min: 1, max: 1 }],
  ['round', { min: 1, max: 1 }],
  ['zero?', { min: 1, max: 1 }],
  ['even?', { min: 1, max: 1 }],
  ['odd?', { min: 1, max: 1 }],
  ['integer?', { min: 1, max: 1 }],
  ['string?', { min: 1, max: 1 }],
  ['char?', { min: 1, max: 1 }],
  ['list?', { min: 1, max: 1 }],
  ['boolean?', { min: 1, max: 1 }],
  ['char=?', { min: 2, max: 2 }],
  ['char->integer', { min: 1, max: 1 }],
  ['integer->char', { min: 1, max: 1 }],
  ['member', { min: 2, max: 2 }],
  ['map', { min: 2, max: 2 }],
  ['for-each', { min: 2, max: 2 }],
  ['filter', { min: 2, max: 2 }],
  ['remove', { min: 2, max: 2 }],
  ['delete', { min: 2, max: 2 }],
  ['fold', { min: 3, max: 3 }],
  ['sort', { min: 2, max: 2 }],
  ['find', { min: 2, max: 2 }],
  ['any', { min: 2, max: 2 }],
  ['every', { min: 2, max: 2 }],
  ['string-upcase', { min: 1, max: 1 }],
  ['string-downcase', { min: 1, max: 1 }],
  ['string->number', { min: 1, max: 1 }],
  ['string-ref', { min: 2, max: 2 }],
  ['string', { min: 0, max: Infinity }],
  ['symbol?', { min: 1, max: 1 }],
  ['symbol->string', { min: 1, max: 1 }],
  ['string->symbol', { min: 1, max: 1 }],
  ['iota', { min: 1, max: 3 }],
  ['substring', { min: 2, max: 3 }],
  ['string-split', { min: 1, max: 2 }],
  ['string-join', { min: 1, max: 2 }],
  ['display', { min: 1, max: 1 }],
  ['echo', { min: 1, max: 1 }],
  ['write', { min: 1, max: 1 }],
  ['newline', { min: 0, max: 0 }],
  ['error', { min: 1, max: Infinity }],
]);

/** The index of the function that calls a procedure value. @type {number} */
let dispatchIndex = 0;

/**
 * The function index of a helper.
 *
 * @param {keyof typeof HELPER} name the helper
 * @returns {number} its index in the module
 */
function helperIndex(name) {
  return helperBase + HELPER[name];
}

/**
 * Push the unsigned byte at `index` of the string block at `base`, both of them
 * locals: a string's bytes start four past its address.
 *
 * @param {Func} func the body being built
 * @param {number} base the local holding the block's address, an `i32`
 * @param {number} index the local holding the byte's index, an `i32`
 * @returns {void}
 */
function pushByteAt(func, base, index) {
  func.get(base);
  func.i32(4);
  func.op(OP.i32_add);
  func.get(index);
  func.op(OP.i32_add);
  func.op(OP.i32_load8_u);
  func.code.push(0, 0);
}

/**
 * Push a flag: one when the byte in `byte` is whitespace, as `\s` takes it.
 *
 * @param {Func} func the body being built
 * @param {number} byte the local holding the byte, an `i32`
 * @returns {void}
 */
function pushSpaceFlag(func, byte) {
  [32, 9, 10, 13, 11, 12].forEach((code, index) => {
    func.get(byte);
    func.i32(code);
    func.op(OP.i32_eq);
    if (index > 0) func.op(OP.i32_or);
  });
}

/**
 * A `block`/`loop` pair whose body runs until it branches out. `stop` reads a
 * flag from the stack and leaves the loop when it is set, and it must come
 * before any label the body opens; `next` goes back to the top.
 *
 * @param {Func} func the body being built
 * @param {(labels: { stop: () => void, next: () => void }) => void} body the code of one pass
 * @returns {void}
 */
function emitLoop(func, body) {
  const exit = func.openLabel();
  func.op(OP.block);
  func.code.push(EMPTY_BLOCK);
  const again = func.openLabel();
  func.op(OP.loop);
  func.code.push(EMPTY_BLOCK);
  const stop = () => func.code.push(OP.br_if, ...uleb(func.labels.length - 1 - exit));
  const next = () => func.branch(again);
  body({ stop, next });
  func.closeLabel();
  func.op(OP.end);
  func.closeLabel();
  func.op(OP.end);
}

/**
 * Build the functions every program carries: the allocator, the two
 * constructors, and the loops a string or list primitive needs.
 *
 * @returns {{ func: Func, params: number[], result: number }[]} the helpers, in {@link HELPER}'s order
 */
function buildHelpers() {
  /** @type {{ func: Func, params: number[], result: number }[]} */
  const helpers = [];

  /**
   * @param {number[]} params the parameter types
   * @param {number} result the result type
   * @param {number[]} locals the types of the locals the body uses
   * @param {(func: Func) => void} build the body
   * @returns {void}
   */
  const add = (params, result, locals, build) => {
    const func = new Func(params.length);
    for (const type of locals) func.temp(type);
    build(func);
    helpers.push({ func, params, result });
  };

  // alloc(n): the next `n` bytes, rounded up to eight, growing the memory when
  // the heap has passed its end.
  add([I32], I32, [I32], (func) => {
    // p = heap
    func.op(OP.global_get);
    func.code.push(0);
    func.op(OP.local_set);
    func.code.push(1);
    // heap = (heap + n + 7) & ~7
    func.op(OP.global_get);
    func.code.push(0);
    func.op(OP.local_get);
    func.code.push(0);
    func.op(OP.i32_add);
    func.i32(7);
    func.op(OP.i32_add);
    func.i32(-8);
    func.op(OP.i32_and);
    func.op(OP.global_set);
    func.code.push(0);
    // if heap > memory bytes: grow by the pages the heap needs
    func.op(OP.global_get);
    func.code.push(0);
    func.op(OP.memory_size);
    func.code.push(0);
    func.i32(16);
    func.op(OP.i32_shl);
    func.op(OP.i32_gt_u);
    func.op(OP.if);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.global_get);
    func.code.push(0);
    func.op(OP.memory_size);
    func.code.push(0);
    func.i32(16);
    func.op(OP.i32_shl);
    func.op(OP.i32_sub);
    func.i32(65535);
    func.op(OP.i32_add);
    func.i32(16);
    func.op(OP.i32_shr_u);
    func.op(OP.memory_grow);
    func.code.push(0);
    func.op(OP.drop);
    func.op(OP.end);
    func.op(OP.local_get);
    func.code.push(1);
  });

  // string_new(src, len): a block holding `len` bytes copied from `src`.
  add([I32, I32], I32, [I32, I32], (func) => {
    // ptr = alloc(len + 4)
    func.op(OP.local_get);
    func.code.push(1);
    func.i32(4);
    func.op(OP.i32_add);
    func.call(helperIndex('alloc'));
    func.op(OP.local_set);
    func.code.push(2);
    // store the length
    func.op(OP.local_get);
    func.code.push(2);
    func.op(OP.local_get);
    func.code.push(1);
    func.op(OP.i32_store);
    func.code.push(0, 0);
    // copy the bytes
    func.op(OP.block);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.loop);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.local_get);
    func.code.push(3);
    func.op(OP.local_get);
    func.code.push(1);
    func.op(OP.i32_ge_u);
    func.op(OP.br_if);
    func.code.push(1);
    func.op(OP.local_get);
    func.code.push(2);
    func.i32(4);
    func.op(OP.i32_add);
    func.op(OP.local_get);
    func.code.push(3);
    func.op(OP.i32_add);
    func.op(OP.local_get);
    func.code.push(0);
    func.op(OP.local_get);
    func.code.push(3);
    func.op(OP.i32_add);
    func.op(OP.i32_load8_u);
    func.code.push(0, 0);
    func.op(OP.i32_store8);
    func.code.push(0, 0);
    func.op(OP.local_get);
    func.code.push(3);
    func.i32(1);
    func.op(OP.i32_add);
    func.op(OP.local_set);
    func.code.push(3);
    func.op(OP.br);
    func.code.push(0);
    func.op(OP.end);
    func.op(OP.end);
    func.op(OP.local_get);
    func.code.push(2);
  });

  // cons_new(car, cdr): a cell of two values.
  add([F64, F64], I32, [I32], (func) => {
    func.i32(16);
    func.call(helperIndex('alloc'));
    func.op(OP.local_set);
    func.code.push(2);
    func.op(OP.local_get);
    func.code.push(2);
    func.op(OP.local_get);
    func.code.push(0);
    func.op(OP.f64_store);
    func.code.push(0, 0);
    func.op(OP.local_get);
    func.code.push(2);
    func.op(OP.local_get);
    func.code.push(1);
    func.op(OP.f64_store);
    func.code.push(0, 8);
    func.op(OP.local_get);
    func.code.push(2);
  });

  // string_length(ptr): the code points, so a non-ASCII character is one.
  add([I32], I32, [I32, I32, I32], (func) => {
    func.op(OP.local_get);
    func.code.push(0);
    func.op(OP.i32_load);
    func.code.push(0, 0);
    func.op(OP.local_set);
    func.code.push(1);
    func.op(OP.block);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.loop);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.local_get);
    func.code.push(2);
    func.op(OP.local_get);
    func.code.push(1);
    func.op(OP.i32_ge_u);
    func.op(OP.br_if);
    func.code.push(1);
    // a byte that is not a continuation byte starts a character
    func.op(OP.local_get);
    func.code.push(0);
    func.i32(4);
    func.op(OP.i32_add);
    func.op(OP.local_get);
    func.code.push(2);
    func.op(OP.i32_add);
    func.op(OP.i32_load8_u);
    func.code.push(0, 0);
    func.i32(0xc0);
    func.op(OP.i32_and);
    func.i32(0x80);
    func.op(OP.i32_ne);
    func.op(OP.if);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.local_get);
    func.code.push(3);
    func.i32(1);
    func.op(OP.i32_add);
    func.op(OP.local_set);
    func.code.push(3);
    func.op(OP.end);
    func.op(OP.local_get);
    func.code.push(2);
    func.i32(1);
    func.op(OP.i32_add);
    func.op(OP.local_set);
    func.code.push(2);
    func.op(OP.br);
    func.code.push(0);
    func.op(OP.end);
    func.op(OP.end);
    func.op(OP.local_get);
    func.code.push(3);
  });

  // string_eq(a, b): one when the bytes are the same.
  add([I32, I32], I32, [I32, I32], (func) => {
    func.op(OP.local_get);
    func.code.push(0);
    func.op(OP.i32_load);
    func.code.push(0, 0);
    func.op(OP.local_set);
    func.code.push(2);
    func.op(OP.local_get);
    func.code.push(1);
    func.op(OP.i32_load);
    func.code.push(0, 0);
    func.op(OP.local_get);
    func.code.push(2);
    func.op(OP.i32_ne);
    func.op(OP.if);
    func.code.push(EMPTY_BLOCK);
    func.i32(0);
    func.op(OP.return);
    func.op(OP.end);
    func.op(OP.block);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.loop);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.local_get);
    func.code.push(3);
    func.op(OP.local_get);
    func.code.push(2);
    func.op(OP.i32_ge_u);
    func.op(OP.br_if);
    func.code.push(1);
    func.op(OP.local_get);
    func.code.push(0);
    func.i32(4);
    func.op(OP.i32_add);
    func.op(OP.local_get);
    func.code.push(3);
    func.op(OP.i32_add);
    func.op(OP.i32_load8_u);
    func.code.push(0, 0);
    func.op(OP.local_get);
    func.code.push(1);
    func.i32(4);
    func.op(OP.i32_add);
    func.op(OP.local_get);
    func.code.push(3);
    func.op(OP.i32_add);
    func.op(OP.i32_load8_u);
    func.code.push(0, 0);
    func.op(OP.i32_ne);
    func.op(OP.if);
    func.code.push(EMPTY_BLOCK);
    func.i32(0);
    func.op(OP.return);
    func.op(OP.end);
    func.op(OP.local_get);
    func.code.push(3);
    func.i32(1);
    func.op(OP.i32_add);
    func.op(OP.local_set);
    func.code.push(3);
    func.op(OP.br);
    func.code.push(0);
    func.op(OP.end);
    func.op(OP.end);
    func.i32(1);
  });

  // string_sub(ptr, start, end): the characters from `start` up to `end`.
  add([I32, I32, I32], I32, [I32, I32, I32, I32, I32], (func) => {
    // len = load(ptr)
    func.op(OP.local_get);
    func.code.push(0);
    func.op(OP.i32_load);
    func.code.push(0, 0);
    func.op(OP.local_set);
    func.code.push(3);
    // walk the characters, recording where the range starts and ends
    func.op(OP.block);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.loop);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.local_get);
    func.code.push(4);
    func.op(OP.local_get);
    func.code.push(3);
    func.op(OP.i32_ge_u);
    func.op(OP.br_if);
    func.code.push(1);
    // if count == start: startByte = i
    func.op(OP.local_get);
    func.code.push(5);
    func.op(OP.local_get);
    func.code.push(1);
    func.op(OP.i32_eq);
    func.op(OP.if);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.local_get);
    func.code.push(4);
    func.op(OP.local_set);
    func.code.push(6);
    func.op(OP.end);
    // if count == end: endByte = i
    func.op(OP.local_get);
    func.code.push(5);
    func.op(OP.local_get);
    func.code.push(2);
    func.op(OP.i32_eq);
    func.op(OP.if);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.local_get);
    func.code.push(4);
    func.op(OP.local_set);
    func.code.push(7);
    func.op(OP.end);
    // i += 1, then skip the continuation bytes
    func.op(OP.local_get);
    func.code.push(4);
    func.i32(1);
    func.op(OP.i32_add);
    func.op(OP.local_set);
    func.code.push(4);
    func.op(OP.block);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.loop);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.local_get);
    func.code.push(4);
    func.op(OP.local_get);
    func.code.push(3);
    func.op(OP.i32_ge_u);
    func.op(OP.br_if);
    func.code.push(1);
    func.op(OP.local_get);
    func.code.push(0);
    func.i32(4);
    func.op(OP.i32_add);
    func.op(OP.local_get);
    func.code.push(4);
    func.op(OP.i32_add);
    func.op(OP.i32_load8_u);
    func.code.push(0, 0);
    func.i32(0xc0);
    func.op(OP.i32_and);
    func.i32(0x80);
    func.op(OP.i32_ne);
    func.op(OP.br_if);
    func.code.push(1);
    func.op(OP.local_get);
    func.code.push(4);
    func.i32(1);
    func.op(OP.i32_add);
    func.op(OP.local_set);
    func.code.push(4);
    func.op(OP.br);
    func.code.push(0);
    func.op(OP.end);
    func.op(OP.end);
    // count += 1
    func.op(OP.local_get);
    func.code.push(5);
    func.i32(1);
    func.op(OP.i32_add);
    func.op(OP.local_set);
    func.code.push(5);
    func.op(OP.br);
    func.code.push(0);
    func.op(OP.end);
    func.op(OP.end);
    // an end at the string's end is its length
    func.op(OP.local_get);
    func.code.push(5);
    func.op(OP.local_get);
    func.code.push(2);
    func.op(OP.i32_eq);
    func.op(OP.if);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.local_get);
    func.code.push(3);
    func.op(OP.local_set);
    func.code.push(7);
    func.op(OP.end);
    // string_new(ptr + 4 + startByte, endByte - startByte)
    func.op(OP.local_get);
    func.code.push(0);
    func.i32(4);
    func.op(OP.i32_add);
    func.op(OP.local_get);
    func.code.push(6);
    func.op(OP.i32_add);
    func.op(OP.local_get);
    func.code.push(7);
    func.op(OP.local_get);
    func.code.push(6);
    func.op(OP.i32_sub);
    func.call(helperIndex('stringNew'));
  });

  // string_concat(a, b): a new block holding both.
  add([I32, I32], I32, [I32, I32, I32, I32], (func) => {
    // la = load(a), lb = load(b)
    func.op(OP.local_get);
    func.code.push(0);
    func.op(OP.i32_load);
    func.code.push(0, 0);
    func.op(OP.local_set);
    func.code.push(2);
    func.op(OP.local_get);
    func.code.push(1);
    func.op(OP.i32_load);
    func.code.push(0, 0);
    func.op(OP.local_set);
    func.code.push(3);
    // ptr = alloc(la + lb + 4)
    func.op(OP.local_get);
    func.code.push(2);
    func.op(OP.local_get);
    func.code.push(3);
    func.op(OP.i32_add);
    func.i32(4);
    func.op(OP.i32_add);
    func.call(helperIndex('alloc'));
    func.op(OP.local_set);
    func.code.push(4);
    // store la + lb
    func.op(OP.local_get);
    func.code.push(4);
    func.op(OP.local_get);
    func.code.push(2);
    func.op(OP.local_get);
    func.code.push(3);
    func.op(OP.i32_add);
    func.op(OP.i32_store);
    func.code.push(0, 0);
    // copy a
    func.op(OP.block);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.loop);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.local_get);
    func.code.push(5);
    func.op(OP.local_get);
    func.code.push(2);
    func.op(OP.i32_ge_u);
    func.op(OP.br_if);
    func.code.push(1);
    func.op(OP.local_get);
    func.code.push(4);
    func.i32(4);
    func.op(OP.i32_add);
    func.op(OP.local_get);
    func.code.push(5);
    func.op(OP.i32_add);
    func.op(OP.local_get);
    func.code.push(0);
    func.i32(4);
    func.op(OP.i32_add);
    func.op(OP.local_get);
    func.code.push(5);
    func.op(OP.i32_add);
    func.op(OP.i32_load8_u);
    func.code.push(0, 0);
    func.op(OP.i32_store8);
    func.code.push(0, 0);
    func.op(OP.local_get);
    func.code.push(5);
    func.i32(1);
    func.op(OP.i32_add);
    func.op(OP.local_set);
    func.code.push(5);
    func.op(OP.br);
    func.code.push(0);
    func.op(OP.end);
    func.op(OP.end);
    // copy b, after a
    func.i32(0);
    func.op(OP.local_set);
    func.code.push(5);
    func.op(OP.block);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.loop);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.local_get);
    func.code.push(5);
    func.op(OP.local_get);
    func.code.push(3);
    func.op(OP.i32_ge_u);
    func.op(OP.br_if);
    func.code.push(1);
    func.op(OP.local_get);
    func.code.push(4);
    func.i32(4);
    func.op(OP.i32_add);
    func.op(OP.local_get);
    func.code.push(2);
    func.op(OP.i32_add);
    func.op(OP.local_get);
    func.code.push(5);
    func.op(OP.i32_add);
    func.op(OP.local_get);
    func.code.push(1);
    func.i32(4);
    func.op(OP.i32_add);
    func.op(OP.local_get);
    func.code.push(5);
    func.op(OP.i32_add);
    func.op(OP.i32_load8_u);
    func.code.push(0, 0);
    func.op(OP.i32_store8);
    func.code.push(0, 0);
    func.op(OP.local_get);
    func.code.push(5);
    func.i32(1);
    func.op(OP.i32_add);
    func.op(OP.local_set);
    func.code.push(5);
    func.op(OP.br);
    func.code.push(0);
    func.op(OP.end);
    func.op(OP.end);
    func.op(OP.local_get);
    func.code.push(4);
  });

  // list_length(value): how many cells the list has.
  add([F64], I32, [I32, F64], (func) => {
    func.op(OP.local_get);
    func.code.push(0);
    func.op(OP.local_set);
    func.code.push(2);
    func.op(OP.block);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.loop);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.local_get);
    func.code.push(2);
    emitIsEmpty(func);
    func.op(OP.br_if);
    func.code.push(1);
    func.op(OP.local_get);
    func.code.push(1);
    func.i32(1);
    func.op(OP.i32_add);
    func.op(OP.local_set);
    func.code.push(1);
    func.op(OP.local_get);
    func.code.push(2);
    untagPointer(func);
    func.i32(8);
    func.op(OP.i32_add);
    func.op(OP.f64_load);
    func.code.push(0, 0);
    func.op(OP.local_set);
    func.code.push(2);
    func.op(OP.br);
    func.code.push(0);
    func.op(OP.end);
    func.op(OP.end);
    func.op(OP.local_get);
    func.code.push(1);
  });

  // list_append(a, b): a copy of `a` whose last cell points at `b`.
  add([F64, F64], F64, [F64, F64, F64, F64], (func) => {
    // an empty first list is the second one
    func.op(OP.local_get);
    func.code.push(0);
    emitIsEmpty(func);
    func.op(OP.if);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.local_get);
    func.code.push(1);
    func.op(OP.return);
    func.op(OP.end);
    // head = cons(car(a), empty); tail = head
    func.op(OP.local_get);
    func.code.push(0);
    untagPointer(func);
    func.op(OP.f64_load);
    func.code.push(0, 0);
    func.bits(EMPTY_BITS);
    func.call(helperIndex('consNew'));
    tagPointer(func, CONS_TAG);
    func.op(OP.local_tee);
    func.code.push(2);
    func.op(OP.local_set);
    func.code.push(3);
    // cell = cdr(a)
    func.op(OP.local_get);
    func.code.push(0);
    untagPointer(func);
    func.i32(8);
    func.op(OP.i32_add);
    func.op(OP.f64_load);
    func.code.push(0, 0);
    func.op(OP.local_set);
    func.code.push(4);
    func.op(OP.block);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.loop);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.local_get);
    func.code.push(4);
    emitIsEmpty(func);
    func.op(OP.br_if);
    func.code.push(1);
    // next = cons(car(cell), empty)
    func.op(OP.local_get);
    func.code.push(4);
    untagPointer(func);
    func.op(OP.f64_load);
    func.code.push(0, 0);
    func.bits(EMPTY_BITS);
    func.call(helperIndex('consNew'));
    tagPointer(func, CONS_TAG);
    func.op(OP.local_set);
    func.code.push(5);
    // tail.cdr = next
    func.op(OP.local_get);
    func.code.push(3);
    untagPointer(func);
    func.op(OP.local_get);
    func.code.push(5);
    func.op(OP.f64_store);
    func.code.push(0, 8);
    // tail = next
    func.op(OP.local_get);
    func.code.push(5);
    func.op(OP.local_set);
    func.code.push(3);
    // cell = cdr(cell)
    func.op(OP.local_get);
    func.code.push(4);
    untagPointer(func);
    func.i32(8);
    func.op(OP.i32_add);
    func.op(OP.f64_load);
    func.code.push(0, 0);
    func.op(OP.local_set);
    func.code.push(4);
    func.op(OP.br);
    func.code.push(0);
    func.op(OP.end);
    func.op(OP.end);
    // tail.cdr = b
    func.op(OP.local_get);
    func.code.push(3);
    untagPointer(func);
    func.op(OP.local_get);
    func.code.push(1);
    func.op(OP.f64_store);
    func.code.push(0, 8);
    func.op(OP.local_get);
    func.code.push(2);
  });

  // list_reverse(value): the same cells in the other order.
  add([F64], F64, [F64, F64], (func) => {
    emitNewEmpty(func);
    func.op(OP.local_set);
    func.code.push(1);
    func.op(OP.local_get);
    func.code.push(0);
    func.op(OP.local_set);
    func.code.push(2);
    func.op(OP.block);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.loop);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.local_get);
    func.code.push(2);
    emitIsEmpty(func);
    func.op(OP.br_if);
    func.code.push(1);
    // out = cons(car(cell), out)
    func.op(OP.local_get);
    func.code.push(2);
    untagPointer(func);
    func.op(OP.f64_load);
    func.code.push(0, 0);
    func.op(OP.local_get);
    func.code.push(1);
    func.call(helperIndex('consNew'));
    tagPointer(func, CONS_TAG);
    func.op(OP.local_set);
    func.code.push(1);
    // cell = cdr(cell)
    func.op(OP.local_get);
    func.code.push(2);
    untagPointer(func);
    func.i32(8);
    func.op(OP.i32_add);
    func.op(OP.f64_load);
    func.code.push(0, 0);
    func.op(OP.local_set);
    func.code.push(2);
    func.op(OP.br);
    func.code.push(0);
    func.op(OP.end);
    func.op(OP.end);
    func.op(OP.local_get);
    func.code.push(1);
  });

  // list_ref(value, n): the nth value, or a failure when the list is shorter.
  add([F64, I32], F64, [F64, I32], (func) => {
    func.op(OP.local_get);
    func.code.push(0);
    func.op(OP.local_set);
    func.code.push(2);
    func.op(OP.block);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.loop);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.local_get);
    func.code.push(3);
    func.op(OP.local_get);
    func.code.push(1);
    func.op(OP.i32_ge_u);
    func.op(OP.br_if);
    func.code.push(1);
    emitListRefCheck(func, 2);
    func.op(OP.local_get);
    func.code.push(2);
    untagPointer(func);
    func.i32(8);
    func.op(OP.i32_add);
    func.op(OP.f64_load);
    func.code.push(0, 0);
    func.op(OP.local_set);
    func.code.push(2);
    func.op(OP.local_get);
    func.code.push(3);
    func.i32(1);
    func.op(OP.i32_add);
    func.op(OP.local_set);
    func.code.push(3);
    func.op(OP.br);
    func.code.push(0);
    func.op(OP.end);
    func.op(OP.end);
    emitListRefCheck(func, 2);
    func.op(OP.local_get);
    func.code.push(2);
    untagPointer(func);
    func.op(OP.f64_load);
    func.code.push(0, 0);
  });

  // list_is(value): one for a proper list, zero for anything else.
  add([F64], I32, [F64], (func) => {
    func.op(OP.local_get);
    func.code.push(0);
    func.op(OP.local_set);
    func.code.push(1);
    func.op(OP.block);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.loop);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.local_get);
    func.code.push(1);
    emitIsEmpty(func);
    func.op(OP.if);
    func.code.push(EMPTY_BLOCK);
    func.i32(1);
    func.op(OP.return);
    func.op(OP.end);
    func.op(OP.local_get);
    func.code.push(1);
    func.op(OP.i64_reinterpret_f64);
    func.code.push(OP.i64_const, ...sleb(TAG_MASK));
    func.op(OP.i64_and);
    func.code.push(OP.i64_const, ...sleb(CONS_TAG));
    func.op(OP.i64_eq);
    func.op(OP.i32_eqz);
    func.op(OP.if);
    func.code.push(EMPTY_BLOCK);
    func.i32(0);
    func.op(OP.return);
    func.op(OP.end);
    func.op(OP.local_get);
    func.code.push(1);
    untagPointer(func);
    func.i32(8);
    func.op(OP.i32_add);
    func.op(OP.f64_load);
    func.code.push(0, 0);
    func.op(OP.local_set);
    func.code.push(1);
    func.op(OP.br);
    func.code.push(0);
    func.op(OP.end);
    func.op(OP.end);
    func.i32(0);
  });

  // utf8_put(cp, dst): write one code point at `dst`, and answer its bytes.
  add([I32, I32], I32, [], (func) => {
    func.get(0);
    func.i32(0x80);
    func.op(OP.i32_lt_u);
    func.op(OP.if);
    func.code.push(I32);
    func.get(1);
    func.get(0);
    func.op(OP.i32_store8);
    func.code.push(0, 0);
    func.i32(1);
    func.op(OP.else);
    func.get(0);
    func.i32(0x800);
    func.op(OP.i32_lt_u);
    func.op(OP.if);
    func.code.push(I32);
    func.get(1);
    func.get(0);
    func.i32(6);
    func.op(OP.i32_shr_u);
    func.i32(0xc0);
    func.op(OP.i32_or);
    func.op(OP.i32_store8);
    func.code.push(0, 0);
    func.get(1);
    func.i32(1);
    func.op(OP.i32_add);
    func.get(0);
    func.i32(0x3f);
    func.op(OP.i32_and);
    func.i32(0x80);
    func.op(OP.i32_or);
    func.op(OP.i32_store8);
    func.code.push(0, 0);
    func.i32(2);
    func.op(OP.else);
    func.get(0);
    func.i32(0x10000);
    func.op(OP.i32_lt_u);
    func.op(OP.if);
    func.code.push(I32);
    func.get(1);
    func.get(0);
    func.i32(12);
    func.op(OP.i32_shr_u);
    func.i32(0xe0);
    func.op(OP.i32_or);
    func.op(OP.i32_store8);
    func.code.push(0, 0);
    func.get(1);
    func.i32(1);
    func.op(OP.i32_add);
    func.get(0);
    func.i32(6);
    func.op(OP.i32_shr_u);
    func.i32(0x3f);
    func.op(OP.i32_and);
    func.i32(0x80);
    func.op(OP.i32_or);
    func.op(OP.i32_store8);
    func.code.push(0, 0);
    func.get(1);
    func.i32(2);
    func.op(OP.i32_add);
    func.get(0);
    func.i32(0x3f);
    func.op(OP.i32_and);
    func.i32(0x80);
    func.op(OP.i32_or);
    func.op(OP.i32_store8);
    func.code.push(0, 0);
    func.i32(3);
    func.op(OP.else);
    func.get(1);
    func.get(0);
    func.i32(18);
    func.op(OP.i32_shr_u);
    func.i32(0xf0);
    func.op(OP.i32_or);
    func.op(OP.i32_store8);
    func.code.push(0, 0);
    func.get(1);
    func.i32(1);
    func.op(OP.i32_add);
    func.get(0);
    func.i32(12);
    func.op(OP.i32_shr_u);
    func.i32(0x3f);
    func.op(OP.i32_and);
    func.i32(0x80);
    func.op(OP.i32_or);
    func.op(OP.i32_store8);
    func.code.push(0, 0);
    func.get(1);
    func.i32(2);
    func.op(OP.i32_add);
    func.get(0);
    func.i32(6);
    func.op(OP.i32_shr_u);
    func.i32(0x3f);
    func.op(OP.i32_and);
    func.i32(0x80);
    func.op(OP.i32_or);
    func.op(OP.i32_store8);
    func.code.push(0, 0);
    func.get(1);
    func.i32(3);
    func.op(OP.i32_add);
    func.get(0);
    func.i32(0x3f);
    func.op(OP.i32_and);
    func.i32(0x80);
    func.op(OP.i32_or);
    func.op(OP.i32_store8);
    func.code.push(0, 0);
    func.i32(4);
    func.op(OP.end);
    func.op(OP.end);
    func.op(OP.end);
  });

  // utf8_first(ptr): the code point a one-character block starts with.
  add([I32], I32, [I32], (func) => {
    func.get(0);
    func.i32(4);
    func.op(OP.i32_add);
    func.op(OP.i32_load8_u);
    func.code.push(0, 0);
    func.set(1);
    func.get(1);
    func.i32(0x80);
    func.op(OP.i32_lt_u);
    func.op(OP.if);
    func.code.push(I32);
    func.get(1);
    func.op(OP.else);
    func.get(1);
    func.i32(0xe0);
    func.op(OP.i32_lt_u);
    func.op(OP.if);
    func.code.push(I32);
    func.get(1);
    func.i32(0x1f);
    func.op(OP.i32_and);
    func.i32(6);
    func.op(OP.i32_shl);
    func.get(0);
    func.i32(5);
    func.op(OP.i32_add);
    func.op(OP.i32_load8_u);
    func.code.push(0, 0);
    func.i32(0x3f);
    func.op(OP.i32_and);
    func.op(OP.i32_or);
    func.op(OP.else);
    func.get(1);
    func.i32(0xf0);
    func.op(OP.i32_lt_u);
    func.op(OP.if);
    func.code.push(I32);
    func.get(1);
    func.i32(0x0f);
    func.op(OP.i32_and);
    func.i32(12);
    func.op(OP.i32_shl);
    func.get(0);
    func.i32(5);
    func.op(OP.i32_add);
    func.op(OP.i32_load8_u);
    func.code.push(0, 0);
    func.i32(0x3f);
    func.op(OP.i32_and);
    func.i32(6);
    func.op(OP.i32_shl);
    func.op(OP.i32_or);
    func.get(0);
    func.i32(6);
    func.op(OP.i32_add);
    func.op(OP.i32_load8_u);
    func.code.push(0, 0);
    func.i32(0x3f);
    func.op(OP.i32_and);
    func.op(OP.i32_or);
    func.op(OP.else);
    func.get(1);
    func.i32(0x07);
    func.op(OP.i32_and);
    func.i32(18);
    func.op(OP.i32_shl);
    func.get(0);
    func.i32(5);
    func.op(OP.i32_add);
    func.op(OP.i32_load8_u);
    func.code.push(0, 0);
    func.i32(0x3f);
    func.op(OP.i32_and);
    func.i32(12);
    func.op(OP.i32_shl);
    func.op(OP.i32_or);
    func.get(0);
    func.i32(6);
    func.op(OP.i32_add);
    func.op(OP.i32_load8_u);
    func.code.push(0, 0);
    func.i32(0x3f);
    func.op(OP.i32_and);
    func.i32(6);
    func.op(OP.i32_shl);
    func.op(OP.i32_or);
    func.get(0);
    func.i32(7);
    func.op(OP.i32_add);
    func.op(OP.i32_load8_u);
    func.code.push(0, 0);
    func.i32(0x3f);
    func.op(OP.i32_and);
    func.op(OP.i32_or);
    func.op(OP.end);
    func.op(OP.end);
    func.op(OP.end);
  });

  // equal_is(a, b): whether two values are the same, walking two lists cell by
  // cell, as the evaluator's `equal` walks them.
  add([F64, F64], I32, [F64, F64, I32], (func) => {
    // 2 and 3 are the cells left to compare, 4 says the heads matched.
    // A number is equal to itself and a zero to its sign's zero, and the same
    // bits are equal too: a NaN to itself, a character to itself, a cell to the
    // same cell.
    func.op(OP.local_get);
    func.code.push(0);
    func.op(OP.local_get);
    func.code.push(1);
    func.op(OP.f64_eq);
    func.op(OP.local_get);
    func.code.push(0);
    func.op(OP.i64_reinterpret_f64);
    func.op(OP.local_get);
    func.code.push(1);
    func.op(OP.i64_reinterpret_f64);
    func.op(OP.i64_eq);
    func.op(OP.i32_or);
    func.op(OP.if);
    func.code.push(EMPTY_BLOCK);
    func.i32(1);
    func.op(OP.return);
    func.op(OP.end);

    // Two strings are equal when their bytes are.
    func.op(OP.local_get);
    func.code.push(0);
    emitTagged(func, STRING_TAG);
    func.op(OP.local_get);
    func.code.push(1);
    emitTagged(func, STRING_TAG);
    func.op(OP.i32_and);
    func.op(OP.if);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.local_get);
    func.code.push(0);
    untagPointer(func);
    func.op(OP.local_get);
    func.code.push(1);
    untagPointer(func);
    func.call(helperIndex('stringEq'));
    func.op(OP.return);
    func.op(OP.end);

    // Two symbols are equal when their names are.
    func.op(OP.local_get);
    func.code.push(0);
    emitTagged(func, SYMBOL_TAG);
    func.op(OP.local_get);
    func.code.push(1);
    emitTagged(func, SYMBOL_TAG);
    func.op(OP.i32_and);
    func.op(OP.if);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.local_get);
    func.code.push(0);
    untagPointer(func);
    func.op(OP.local_get);
    func.code.push(1);
    untagPointer(func);
    func.call(helperIndex('stringEq'));
    func.op(OP.return);
    func.op(OP.end);

    func.op(OP.local_get);
    func.code.push(0);
    func.op(OP.local_set);
    func.code.push(2);
    func.op(OP.local_get);
    func.code.push(1);
    func.op(OP.local_set);
    func.code.push(3);
    func.i32(1);
    func.op(OP.local_set);
    func.code.push(4);

    func.op(OP.block);
    func.code.push(EMPTY_BLOCK);
    func.op(OP.loop);
    func.code.push(EMPTY_BLOCK);
    // Stop when either side is no longer a cell.
    func.op(OP.local_get);
    func.code.push(2);
    emitTagged(func, CONS_TAG);
    func.op(OP.i32_eqz);
    func.op(OP.br_if);
    func.code.push(1);
    func.op(OP.local_get);
    func.code.push(3);
    emitTagged(func, CONS_TAG);
    func.op(OP.i32_eqz);
    func.op(OP.br_if);
    func.code.push(1);
    // Compare the two heads, and stop when they differ.
    func.op(OP.local_get);
    func.code.push(2);
    untagPointer(func);
    func.op(OP.f64_load);
    func.code.push(0, 0);
    func.op(OP.local_get);
    func.code.push(3);
    untagPointer(func);
    func.op(OP.f64_load);
    func.code.push(0, 0);
    func.call(helperIndex('equalIs'));
    func.op(OP.i32_eqz);
    func.op(OP.if);
    func.code.push(EMPTY_BLOCK);
    func.i32(0);
    func.op(OP.local_set);
    func.code.push(4);
    func.op(OP.br);
    func.code.push(2);
    func.op(OP.end);
    // Step to the two rests.
    func.op(OP.local_get);
    func.code.push(2);
    untagPointer(func);
    func.op(OP.f64_load);
    func.code.push(0, 8);
    func.op(OP.local_set);
    func.code.push(2);
    func.op(OP.local_get);
    func.code.push(3);
    untagPointer(func);
    func.op(OP.f64_load);
    func.code.push(0, 8);
    func.op(OP.local_set);
    func.code.push(3);
    func.op(OP.br);
    func.code.push(0);
    func.op(OP.end);
    func.op(OP.end);
    // Equal when the heads matched and both are empty lists.
    func.op(OP.local_get);
    func.code.push(4);
    func.op(OP.local_get);
    func.code.push(2);
    emitIsEmpty(func);
    func.op(OP.i32_and);
    func.op(OP.local_get);
    func.code.push(3);
    emitIsEmpty(func);
    func.op(OP.i32_and);
  });

  // string_map_case(ptr, upper): a new block of the same bytes, with the ASCII
  // letters swapped to the other case when `upper` is one.
  add([I32, I32], I32, [I32, I32, I32, I32], (func) => {
    // 2 len, 3 block, 4 index, 5 byte
    func.get(0);
    func.op(OP.i32_load);
    func.code.push(0, 0);
    func.set(2);
    func.get(0);
    func.i32(4);
    func.op(OP.i32_add);
    func.get(2);
    func.call(helperIndex('stringNew'));
    func.set(3);
    func.i32(0);
    func.set(4);
    emitLoop(func, ({ stop, next }) => {
      func.get(4);
      func.get(2);
      func.op(OP.i32_ge_u);
      stop();
      pushByteAt(func, 3, 4);
      func.set(5);
      // The byte plus -32, +32 or 0, chosen by the two ranges.
      func.get(5);
      func.i32(-32);
      func.i32(32);
      func.i32(0);
      func.get(1);
      func.op(OP.i32_eqz);
      func.get(5);
      func.i32(65);
      func.op(OP.i32_ge_u);
      func.op(OP.i32_and);
      func.get(5);
      func.i32(91);
      func.op(OP.i32_lt_u);
      func.op(OP.i32_and);
      func.op(OP.select);
      func.get(1);
      func.get(5);
      func.i32(97);
      func.op(OP.i32_ge_u);
      func.op(OP.i32_and);
      func.get(5);
      func.i32(123);
      func.op(OP.i32_lt_u);
      func.op(OP.i32_and);
      func.op(OP.select);
      func.op(OP.i32_add);
      func.set(5);
      func.get(3);
      func.i32(4);
      func.op(OP.i32_add);
      func.get(4);
      func.op(OP.i32_add);
      func.get(5);
      func.op(OP.i32_store8);
      func.code.push(0, 0);
      func.get(4);
      func.i32(1);
      func.op(OP.i32_add);
      func.set(4);
      next();
    });
    func.get(3);
  });

  // string_join(list, sep): a new block holding the list's strings, in order,
  // between the separator. Every item is a string, the caller having checked it.
  add([F64, I32], I32, [F64, I32, I32, I32, I32, I32], (func) => {
    // 2 cell, 3 out, 4 first, 5 ptr, 6 len, 7 wasFirst
    func.get(0);
    func.set(2);
    func.i32(0);
    func.set(3);
    func.i32(1);
    func.set(4);
    emitLoop(func, ({ stop, next }) => {
      func.get(2);
      emitIsEmpty(func);
      stop();
      func.get(2);
      emitTagged(func, CONS_TAG);
      func.op(OP.i32_eqz);
      stop();
      func.get(2);
      untagPointer(func);
      func.op(OP.f64_load);
      func.code.push(0, 0);
      untagPointer(func);
      func.set(5);
      func.get(5);
      func.op(OP.i32_load);
      func.code.push(0, 0);
      func.set(6);
      func.get(4);
      func.set(7);
      // The first item is copied, so a later append does not write over it.
      func.get(7);
      func.op(OP.if);
      func.code.push(EMPTY_BLOCK);
      func.openLabel();
      func.get(5);
      func.i32(4);
      func.op(OP.i32_add);
      func.get(6);
      func.call(helperIndex('stringNew'));
      func.set(3);
      func.i32(0);
      func.set(4);
      func.closeLabel();
      func.op(OP.end);
      // Every other one follows the separator.
      func.get(7);
      func.op(OP.i32_eqz);
      func.op(OP.if);
      func.code.push(EMPTY_BLOCK);
      func.openLabel();
      func.get(3);
      func.get(1);
      func.call(helperIndex('stringConcat'));
      func.set(3);
      func.get(3);
      func.get(5);
      func.call(helperIndex('stringConcat'));
      func.set(3);
      func.closeLabel();
      func.op(OP.end);
      func.get(2);
      untagPointer(func);
      func.op(OP.f64_load);
      func.code.push(0, 8);
      func.set(2);
      next();
    });
    // A list with no item is the empty string.
    func.get(3);
    func.op(OP.i32_eqz);
    func.op(OP.if);
    func.code.push(EMPTY_BLOCK);
    func.openLabel();
    func.i32(literalAddress(''));
    func.i32(0);
    func.call(helperIndex('stringNew'));
    func.set(3);
    func.closeLabel();
    func.op(OP.end);
    func.get(3);
  });

  // string_split(text, sep, mode): the pieces as a list. Mode 1 cuts on runs of
  // whitespace and keeps no empty piece, mode 2 cuts between characters, and
  // mode 0 cuts on the separator wherever it is.
  add(
    [I32, I32, I32],
    F64,
    [I32, I32, I32, F64, I32, I32, I32, I32, I32, I32, I32, I32, I32],
    (func) => {
      // 3 len, 4 index, 5 start, 6 out, 7 sepLen, 8 match, 9 j, 10 byte,
      // 11 other, 12 count, 13 k, 14 at, 15 limit
      /** @type {(from: number, to: number) => void} */
      const slice = (from, to) => {
        func.get(0);
        func.i32(4);
        func.op(OP.i32_add);
        func.get(from);
        func.op(OP.i32_add);
        func.get(to);
        func.get(from);
        func.op(OP.i32_sub);
        func.call(helperIndex('stringNew'));
        tagPointer(func, STRING_TAG);
        func.get(6);
        func.call(helperIndex('consNew'));
        tagPointer(func, CONS_TAG);
        func.set(6);
      };
      func.bits(EMPTY_BITS);
      func.set(6);
      func.get(0);
      func.op(OP.i32_load);
      func.code.push(0, 0);
      func.set(3);

      // One piece per character.
      func.get(2);
      func.i32(2);
      func.op(OP.i32_eq);
      func.op(OP.if);
      func.code.push(EMPTY_BLOCK);
      func.openLabel();
      func.get(0);
      func.call(helperIndex('stringLength'));
      func.set(12);
      func.i32(0);
      func.set(13);
      emitLoop(func, ({ stop, next }) => {
        func.get(13);
        func.get(12);
        func.op(OP.i32_ge_u);
        stop();
        func.get(0);
        func.get(13);
        func.get(13);
        func.i32(1);
        func.op(OP.i32_add);
        func.call(helperIndex('stringSub'));
        tagPointer(func, STRING_TAG);
        func.get(6);
        func.call(helperIndex('consNew'));
        tagPointer(func, CONS_TAG);
        func.set(6);
        func.get(13);
        func.i32(1);
        func.op(OP.i32_add);
        func.set(13);
        next();
      });
      func.closeLabel();
      func.op(OP.end);

      // Runs of whitespace, and no empty piece.
      func.get(2);
      func.i32(1);
      func.op(OP.i32_eq);
      func.op(OP.if);
      func.code.push(EMPTY_BLOCK);
      func.openLabel();
      func.i32(0);
      func.set(4);
      func.i32(0);
      func.set(5);
      emitLoop(func, ({ stop, next }) => {
        func.get(4);
        func.get(3);
        func.op(OP.i32_ge_u);
        stop();
        pushByteAt(func, 0, 4);
        func.set(10);
        pushSpaceFlag(func, 10);
        func.op(OP.if);
        func.code.push(EMPTY_BLOCK);
        func.openLabel();
        func.get(4);
        func.get(5);
        func.op(OP.i32_gt_u);
        func.op(OP.if);
        func.code.push(EMPTY_BLOCK);
        func.openLabel();
        slice(5, 4);
        func.closeLabel();
        func.op(OP.end);
        func.get(4);
        func.i32(1);
        func.op(OP.i32_add);
        func.set(5);
        func.closeLabel();
        func.op(OP.end);
        func.get(4);
        func.i32(1);
        func.op(OP.i32_add);
        func.set(4);
        next();
      });
      func.get(3);
      func.get(5);
      func.op(OP.i32_gt_u);
      func.op(OP.if);
      func.code.push(EMPTY_BLOCK);
      func.openLabel();
      slice(5, 3);
      func.closeLabel();
      func.op(OP.end);
      func.closeLabel();
      func.op(OP.end);

      // The separator, wherever it is.
      func.get(2);
      func.op(OP.i32_eqz);
      func.op(OP.if);
      func.code.push(EMPTY_BLOCK);
      func.openLabel();
      func.get(1);
      func.op(OP.i32_load);
      func.code.push(0, 0);
      func.set(7);
      func.get(3);
      func.get(7);
      func.op(OP.i32_sub);
      func.set(15);
      func.i32(0);
      func.set(4);
      func.i32(0);
      func.set(5);
      emitLoop(func, ({ stop, next }) => {
        func.get(7);
        func.get(3);
        func.op(OP.i32_gt_u);
        stop();
        func.get(4);
        func.get(15);
        func.op(OP.i32_gt_u);
        stop();
        func.i32(1);
        func.set(8);
        func.i32(0);
        func.set(9);
        emitLoop(func, ({ stop: stopPair, next: nextPair }) => {
          func.get(9);
          func.get(7);
          func.op(OP.i32_ge_u);
          stopPair();
          func.get(8);
          func.op(OP.i32_eqz);
          stopPair();
          func.get(4);
          func.get(9);
          func.op(OP.i32_add);
          func.set(14);
          pushByteAt(func, 0, 14);
          func.set(10);
          pushByteAt(func, 1, 9);
          func.set(11);
          func.get(10);
          func.get(11);
          func.op(OP.i32_ne);
          func.op(OP.if);
          func.code.push(EMPTY_BLOCK);
          func.openLabel();
          func.i32(0);
          func.set(8);
          func.closeLabel();
          func.op(OP.end);
          func.get(9);
          func.i32(1);
          func.op(OP.i32_add);
          func.set(9);
          nextPair();
        });
        func.get(8);
        func.op(OP.if);
        func.code.push(EMPTY_BLOCK);
        func.openLabel();
        slice(5, 4);
        func.get(4);
        func.get(7);
        func.op(OP.i32_add);
        func.set(4);
        func.get(4);
        func.set(5);
        func.closeLabel();
        func.op(OP.end);
        func.get(8);
        func.op(OP.i32_eqz);
        func.op(OP.if);
        func.code.push(EMPTY_BLOCK);
        func.openLabel();
        func.get(4);
        func.i32(1);
        func.op(OP.i32_add);
        func.set(4);
        func.closeLabel();
        func.op(OP.end);
        next();
      });
      slice(5, 3);
      func.closeLabel();
      func.op(OP.end);

      func.get(6);
      func.call(helperIndex('listReverse'));
    },
  );

  // number_parse(ptr): the number the text names, or a NaN when it names none,
  // as `Number` of the trimmed text answers for the forms this reads: a sign,
  // digits with an optional point, and an optional exponent.
  add(
    [I32],
    F64,
    [I32, I32, I32, F64, I32, I32, I32, I32, I32, I32, I32, I32, I32, F64, I32, I32],
    (func) => {
      // 1 len, 2 index, 3 sign, 4 value, 5 digits, 6 dot, 7 exp, 8 negExp,
      // 9 expDigits, 10 byte, 11 bad, 12 sawExp, 13 frac, 14 power, 15 radix,
      // 16 digit
      const peek = () => {
        pushByteAt(func, 0, 2);
        func.i32(256);
        func.get(2);
        func.get(1);
        func.op(OP.i32_lt_u);
        func.op(OP.select);
        func.set(10);
      };
      const isDigit = () => {
        func.get(10);
        func.i32(48);
        func.op(OP.i32_ge_u);
        func.get(10);
        func.i32(58);
        func.op(OP.i32_lt_u);
        func.op(OP.i32_and);
      };
      const markBad = () => {
        func.op(OP.if);
        func.code.push(EMPTY_BLOCK);
        func.openLabel();
        func.i32(1);
        func.set(11);
        func.closeLabel();
        func.op(OP.end);
      };
      const step = () => {
        func.get(2);
        func.i32(1);
        func.op(OP.i32_add);
        func.set(2);
      };
      const skipSpaces = () => {
        emitLoop(func, ({ stop, next }) => {
          func.get(2);
          func.get(1);
          func.op(OP.i32_ge_u);
          stop();
          peek();
          pushSpaceFlag(func, 10);
          func.op(OP.i32_eqz);
          stop();
          step();
          next();
        });
      };
      func.get(0);
      func.op(OP.i32_load);
      func.code.push(0, 0);
      func.set(1);
      func.i32(0);
      func.set(2);
      func.i32(1);
      func.set(3);
      func.number(0);
      func.set(4);
      [5, 6, 7, 8, 9, 11, 12, 13, 15, 16].forEach((local) => {
        func.i32(0);
        func.set(local);
      });
      skipSpaces();
      // A radix prefix: `0x`, `0b` or `0o`, in either case, and its digits.
      peek();
      func.get(10);
      func.i32(48);
      func.op(OP.i32_eq);
      func.op(OP.if);
      func.code.push(EMPTY_BLOCK);
      func.openLabel();
      step();
      peek();
      // The letter after the zero says which radix, and 0 says none of them.
      func.get(10);
      func.i32(120);
      func.op(OP.i32_eq);
      func.get(10);
      func.i32(88);
      func.op(OP.i32_eq);
      func.op(OP.i32_or);
      func.op(OP.if);
      func.code.push(EMPTY_BLOCK);
      func.openLabel();
      func.i32(16);
      func.set(15);
      func.closeLabel();
      func.op(OP.end);
      func.get(10);
      func.i32(98);
      func.op(OP.i32_eq);
      func.get(10);
      func.i32(66);
      func.op(OP.i32_eq);
      func.op(OP.i32_or);
      func.op(OP.if);
      func.code.push(EMPTY_BLOCK);
      func.openLabel();
      func.i32(2);
      func.set(15);
      func.closeLabel();
      func.op(OP.end);
      func.get(10);
      func.i32(111);
      func.op(OP.i32_eq);
      func.get(10);
      func.i32(79);
      func.op(OP.i32_eq);
      func.op(OP.i32_or);
      func.op(OP.if);
      func.code.push(EMPTY_BLOCK);
      func.openLabel();
      func.i32(8);
      func.set(15);
      func.closeLabel();
      func.op(OP.end);
      // A zero with no radix letter is a digit like any other.
      func.get(15);
      func.op(OP.i32_eqz);
      func.op(OP.if);
      func.code.push(EMPTY_BLOCK);
      func.openLabel();
      func.get(2);
      func.i32(1);
      func.op(OP.i32_sub);
      func.set(2);
      func.closeLabel();
      func.op(OP.end);
      // The letter itself, when there was one.
      func.get(15);
      func.op(OP.if);
      func.code.push(EMPTY_BLOCK);
      func.openLabel();
      step();
      func.closeLabel();
      func.op(OP.end);
      func.get(15);
      func.op(OP.if);
      func.code.push(EMPTY_BLOCK);
      func.openLabel();
      emitLoop(func, ({ stop, next }) => {
        peek();
        // The digit a character names, and 99 when it names none.
        func.i32(99);
        func.set(16);
        func.get(10);
        func.i32(48);
        func.op(OP.i32_ge_u);
        func.get(10);
        func.i32(58);
        func.op(OP.i32_lt_u);
        func.op(OP.i32_and);
        func.op(OP.if);
        func.code.push(EMPTY_BLOCK);
        func.openLabel();
        func.get(10);
        func.i32(48);
        func.op(OP.i32_sub);
        func.set(16);
        func.closeLabel();
        func.op(OP.end);
        func.get(10);
        func.i32(97);
        func.op(OP.i32_ge_u);
        func.get(10);
        func.i32(103);
        func.op(OP.i32_lt_u);
        func.op(OP.i32_and);
        func.op(OP.if);
        func.code.push(EMPTY_BLOCK);
        func.openLabel();
        func.get(10);
        func.i32(87);
        func.op(OP.i32_sub);
        func.set(16);
        func.closeLabel();
        func.op(OP.end);
        func.get(10);
        func.i32(65);
        func.op(OP.i32_ge_u);
        func.get(10);
        func.i32(71);
        func.op(OP.i32_lt_u);
        func.op(OP.i32_and);
        func.op(OP.if);
        func.code.push(EMPTY_BLOCK);
        func.openLabel();
        func.get(10);
        func.i32(55);
        func.op(OP.i32_sub);
        func.set(16);
        func.closeLabel();
        func.op(OP.end);
        // A digit the radix does not have ends the number.
        func.get(16);
        func.get(15);
        func.op(OP.i32_lt_u);
        func.op(OP.i32_eqz);
        stop();
        func.get(4);
        func.get(15);
        func.op(OP.f64_convert_i32_s);
        func.op(OP.f64_mul);
        func.get(16);
        func.op(OP.f64_convert_i32_s);
        func.op(OP.f64_add);
        func.set(4);
        func.get(5);
        func.i32(1);
        func.op(OP.i32_add);
        func.set(5);
        step();
        next();
      });
      func.closeLabel();
      func.op(OP.end);
      func.closeLabel();
      func.op(OP.end);
      // The decimal form, when there was no radix prefix.
      func.get(15);
      func.op(OP.i32_eqz);
      func.op(OP.if);
      func.code.push(EMPTY_BLOCK);
      func.openLabel();
      // A sign, then the digits.
      peek();
      func.get(10);
      func.i32(43);
      func.op(OP.i32_eq);
      func.op(OP.if);
      func.code.push(EMPTY_BLOCK);
      func.openLabel();
      step();
      func.closeLabel();
      func.op(OP.end);
      peek();
      func.get(10);
      func.i32(45);
      func.op(OP.i32_eq);
      func.op(OP.if);
      func.code.push(EMPTY_BLOCK);
      func.openLabel();
      func.i32(-1);
      func.set(3);
      step();
      func.closeLabel();
      func.op(OP.end);
      emitLoop(func, ({ stop, next }) => {
        peek();
        isDigit();
        func.op(OP.if);
        func.code.push(EMPTY_BLOCK);
        func.openLabel();
        func.get(4);
        func.number(10);
        func.op(OP.f64_mul);
        func.get(10);
        func.i32(48);
        func.op(OP.i32_sub);
        func.op(OP.f64_convert_i32_s);
        func.op(OP.f64_add);
        func.set(4);
        func.get(5);
        func.i32(1);
        func.op(OP.i32_add);
        func.set(5);
        // A digit after the point counts towards the divisor.
        func.get(6);
        func.op(OP.if);
        func.code.push(EMPTY_BLOCK);
        func.openLabel();
        func.get(13);
        func.i32(1);
        func.op(OP.i32_add);
        func.set(13);
        func.closeLabel();
        func.op(OP.end);
        step();
        next();
        func.closeLabel();
        func.op(OP.end);
        // One point, and no other character.
        func.get(10);
        func.i32(46);
        func.op(OP.i32_eq);
        func.get(6);
        func.op(OP.i32_eqz);
        func.op(OP.i32_and);
        func.op(OP.if);
        func.code.push(EMPTY_BLOCK);
        func.openLabel();
        func.i32(1);
        func.set(6);
        step();
        next();
        func.closeLabel();
        func.op(OP.end);
        func.i32(1);
        stop();
      });
      // An exponent, if the letter is there.
      peek();
      func.get(10);
      func.i32(101);
      func.op(OP.i32_eq);
      func.get(10);
      func.i32(69);
      func.op(OP.i32_eq);
      func.op(OP.i32_or);
      func.op(OP.if);
      func.code.push(EMPTY_BLOCK);
      func.openLabel();
      func.i32(1);
      func.set(12);
      step();
      peek();
      func.get(10);
      func.i32(43);
      func.op(OP.i32_eq);
      func.op(OP.if);
      func.code.push(EMPTY_BLOCK);
      func.openLabel();
      step();
      func.closeLabel();
      func.op(OP.end);
      peek();
      func.get(10);
      func.i32(45);
      func.op(OP.i32_eq);
      func.op(OP.if);
      func.code.push(EMPTY_BLOCK);
      func.openLabel();
      func.i32(1);
      func.set(8);
      step();
      func.closeLabel();
      func.op(OP.end);
      emitLoop(func, ({ stop, next }) => {
        peek();
        isDigit();
        func.op(OP.i32_eqz);
        stop();
        // A count past 400 says no more than 400, so the scaling ends.
        func.get(7);
        func.i32(10);
        func.op(OP.i32_mul);
        func.get(10);
        func.i32(48);
        func.op(OP.i32_sub);
        func.op(OP.i32_add);
        func.set(7);
        func.get(7);
        func.i32(400);
        func.op(OP.i32_gt_u);
        func.op(OP.if);
        func.code.push(EMPTY_BLOCK);
        func.openLabel();
        func.i32(400);
        func.set(7);
        func.closeLabel();
        func.op(OP.end);
        func.get(9);
        func.i32(1);
        func.op(OP.i32_add);
        func.set(9);
        step();
        next();
      });
      func.closeLabel();
      func.op(OP.end);
      func.closeLabel();
      func.op(OP.end);
      skipSpaces();
      // A number is digits, and nothing after them.
      func.get(2);
      func.get(1);
      func.op(OP.i32_ne);
      markBad();
      func.get(5);
      func.op(OP.i32_eqz);
      markBad();
      func.get(12);
      func.get(9);
      func.op(OP.i32_eqz);
      func.op(OP.i32_and);
      markBad();
      // The point's digits go back where they belong.
      func.get(13);
      func.i32(400);
      func.op(OP.i32_gt_u);
      markBad();
      func.number(1);
      func.set(14);
      emitLoop(func, ({ stop, next }) => {
        func.get(13);
        func.op(OP.i32_eqz);
        stop();
        func.get(14);
        func.number(10);
        func.op(OP.f64_mul);
        func.set(14);
        func.get(13);
        func.i32(1);
        func.op(OP.i32_sub);
        func.set(13);
        next();
      });
      func.get(4);
      func.get(14);
      func.op(OP.f64_div);
      func.set(4);
      // The exponent's tens, up or down.
      emitLoop(func, ({ stop, next }) => {
        func.get(7);
        func.op(OP.i32_eqz);
        stop();
        func.get(4);
        func.number(10);
        func.op(OP.f64_div);
        func.get(4);
        func.number(10);
        func.op(OP.f64_mul);
        func.get(8);
        func.op(OP.select);
        func.set(4);
        func.get(7);
        func.i32(1);
        func.op(OP.i32_sub);
        func.set(7);
        next();
      });
      func.get(3);
      func.i32(-1);
      func.op(OP.i32_eq);
      func.op(OP.if);
      func.code.push(EMPTY_BLOCK);
      func.openLabel();
      func.get(4);
      func.op(OP.f64_neg);
      func.set(4);
      func.closeLabel();
      func.op(OP.end);
      // An infinity is not a number this answers.
      func.get(4);
      func.get(4);
      func.op(OP.f64_sub);
      func.number(0);
      func.op(OP.f64_eq);
      func.op(OP.i32_eqz);
      markBad();
      func.bits(NAN_BITS);
      func.get(4);
      func.get(11);
      func.op(OP.select);
    },
  );

  return helpers;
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
  // The flag is on the stack, and `select` wants it last: keep it in a local
  // while the two values go on.
  const flag = func.temp(I32);
  func.set(flag);
  func.bits(TRUE_BITS);
  func.bits(FALSE_BITS);
  func.get(flag);
  func.op(OP.select);
}

/**
 * Record a failure: the message in the value global and the flag set, so the
 * nearest guard catches it.
 *
 * @param {Func} func the body being built
 * @param {string} message the text the guard's variable takes
 * @returns {void}
 */
function emitFail(func, message) {
  func.bits(STRING_TAG | BigInt(literalAddress(message)));
  func.op(OP.global_set);
  func.code.push(FAILURE_VALUE_GLOBAL);
  func.i32(1);
  func.op(OP.global_set);
  func.code.push(FAILURE_GLOBAL);
}

/**
 * Leave an untagged string block of a value's text, the way the evaluator
 * writes it. The host has the printer the compiled module has not, so it writes
 * the text at the format scratch and the block copies it from there.
 *
 * @param {Func} func the body being built
 * @param {number} value the local holding the value, an `f64`
 * @param {number} mode 0 for the display form, 1 for the written form
 * @returns {void}
 */
function emitValueText(func, value, mode) {
  // The first argument of the `stringNew` call below: where the text sits.
  func.i32(FORMAT_SCRATCH);
  func.i32(SYSCALL.format_value);
  // The low 32 bits, the high 32, the mode, then the address to write at.
  func.get(value);
  func.op(OP.i64_reinterpret_f64);
  func.code.push(OP.i64_const, ...sleb(ADDRESS_MASK));
  func.op(OP.i64_and);
  func.op(OP.i32_wrap_i64);
  func.get(value);
  func.op(OP.i64_reinterpret_f64);
  func.i64(32);
  func.op(OP.i64_shr_u);
  func.op(OP.i32_wrap_i64);
  func.i32(mode);
  func.i32(FORMAT_SCRATCH);
  func.call(SYSCALL_INDEX);
  func.call(helperIndex('stringNew'));
}

/**
 * A part of a failure message: fixed text, or the text of a value.
 *
 * @typedef {string | { value: number, mode?: number }} FailPart
 */

/**
 * Record a failure whose message is fixed text and values, joined as the
 * evaluator writes them — `list-ref: index 4 out of range`.
 *
 * @param {Func} func the body being built
 * @param {FailPart[]} parts the pieces, left to right
 * @returns {void}
 */
function emitFailParts(func, parts) {
  let joined = false;
  for (const part of parts) {
    if (typeof part === 'string') {
      func.i32(literalAddress(part));
    } else {
      emitValueText(func, part.value, part.mode ?? 1);
    }
    if (joined) func.call(helperIndex('stringConcat'));
    joined = true;
  }
  tagPointer(func, STRING_TAG);
  func.op(OP.global_set);
  func.code.push(FAILURE_VALUE_GLOBAL);
  func.i32(1);
  func.op(OP.global_set);
  func.code.push(FAILURE_GLOBAL);
}

/**
 * Fail with `parts` when the flag on the stack is one: the shape every check
 * has, so a message names the value the evaluator names.
 *
 * @param {Func} func the body being built
 * @param {FailPart[]} parts the pieces of the message, left to right
 * @returns {void}
 */
function emitFailWhen(func, parts) {
  func.op(OP.if);
  func.code.push(EMPTY_BLOCK);
  func.openLabel();
  emitFailParts(func, parts);
  emitFailureCheck(func);
  func.closeLabel();
  func.op(OP.end);
}

/**
 * Leave the code that carries a failure to the nearest guard, or out of the
 * function when there is none: a caller checks after every call, so a failure
 * deep in a recursion still reaches the guard that asked for it.
 *
 * @param {Func} func the body being built
 * @returns {void}
 */
function emitFailureCheck(func) {
  func.op(OP.global_get);
  func.code.push(FAILURE_GLOBAL);
  func.op(OP.if);
  func.code.push(EMPTY_BLOCK);
  func.openLabel();
  const handler = func.guards[func.guards.length - 1];
  if (handler !== undefined) {
    func.branch(handler);
  } else {
    func.bits(EMPTY_BITS);
    func.op(OP.return);
  }
  func.closeLabel();
  func.op(OP.end);
}

/**
 * Fail when the value in `local` is not a pair, with the message a `list-ref`
 * out of range gives. The helper runs before the caller's check, so the flag it
 * sets is caught by the nearest guard on the way out.
 *
 * @param {Func} func the body being built
 * @param {number} local the local holding the value
 * @returns {void}
 */
function emitListRefCheck(func, local) {
  func.get(local);
  emitTagged(func, CONS_TAG);
  func.op(OP.i32_eqz);
  func.op(OP.if);
  func.code.push(EMPTY_BLOCK);
  func.openLabel();
  // The helper's first argument is the list and its second the index, which is
  // a count by now, so the message names it as the evaluator's does.
  const index = func.temp();
  func.get(1);
  func.op(OP.f64_convert_i32_u);
  func.set(index);
  emitFailParts(func, ['list-ref: index ', { value: index }, ' out of range']);
  func.bits(EMPTY_BITS);
  func.op(OP.return);
  func.closeLabel();
  func.op(OP.end);
}

/**
 * Leave a flag: one when the value in `local` is not a whole number from zero
 * up to the largest index. The check runs before a truncation, so a NaN or a
 * number past the `i32` range never reaches it.
 *
 * @param {Func} func the body being built
 * @param {number} local the local holding the value, an `f64`
 * @returns {void}
 */
function emitIndexFlag(func, local) {
  // NaN, a fraction, below zero, or past the largest index
  func.get(local);
  func.get(local);
  func.op(OP.f64_ne);
  func.get(local);
  func.op(OP.f64_trunc);
  func.get(local);
  func.op(OP.f64_ne);
  func.op(OP.i32_or);
  func.get(local);
  func.number(0);
  func.op(OP.f64_lt);
  func.op(OP.i32_or);
  func.get(local);
  func.number(0x80000000);
  func.op(OP.f64_ge);
  func.op(OP.i32_or);
}

/**
 * Fail when the value in `local` is not a whole number from zero up to the
 * largest index, naming it as the evaluator does: `string-ref: index 5 out of
 * range`. The nearest guard catches it instead of the truncation trapping the
 * module.
 *
 * @param {Func} func the body being built
 * @param {number} local the local holding the index, an `f64`
 * @param {string} who the primitive's name, for the message
 * @returns {void}
 */
function emitIndexCheck(func, local, who) {
  emitIndexFlag(func, local);
  emitFailWhen(func, [`${who}: index `, { value: local }, ' out of range']);
}

/**
 * Fail when the value in `local` is not a number, as the evaluator's number
 * check words it: a NaN is not a number either.
 *
 * @param {Func} func the body being built
 * @param {number} local the local holding the value, an `f64`
 * @param {string} who the primitive's name, for the message
 * @returns {void}
 */
function emitNumberCheck(func, local, who) {
  func.get(local);
  func.get(local);
  func.op(OP.f64_ne);
  emitFailWhen(func, [`${who}: not a number: `, { value: local }]);
}

/**
 * Fail when the value in `local` is zero, with the message the evaluator gives
 * for a divisor of zero.
 *
 * @param {Func} func the body being built
 * @param {number} local the local holding the divisor, an `f64`
 * @param {string} message the whole message, as the evaluator words it
 * @returns {void}
 */
function emitZeroCheck(func, local, message) {
  func.get(local);
  func.number(0);
  func.op(OP.f64_eq);
  emitFailWhen(func, [message]);
}

/**
 * Fail when the value in `local` is below zero, as the evaluator's `sqrt` fails
 * a negative number.
 *
 * @param {Func} func the body being built
 * @param {number} local the local holding the value, an `f64`
 * @param {string} who the primitive's name, for the message
 * @returns {void}
 */
function emitNegativeCheck(func, local, who) {
  func.get(local);
  func.number(0);
  func.op(OP.f64_lt);
  emitFailWhen(func, [`${who}: negative number: `, { value: local }]);
}

/**
 * Fail when the value in `local` is not a whole number, as the evaluator's
 * `even?` fails a fraction. An infinity is not whole either, and `x - trunc(x)`
 * is a NaN there, which is not zero.
 *
 * @param {Func} func the body being built
 * @param {number} local the local holding the value, an `f64`
 * @param {string} who the primitive's name, for the message
 * @returns {void}
 */
function emitWholeCheck(func, local, who) {
  func.get(local);
  func.op(OP.f64_trunc);
  func.get(local);
  func.op(OP.f64_sub);
  func.number(0);
  func.op(OP.f64_ne);
  emitFailWhen(func, [`${who}: not an integer: `, { value: local }]);
}

/**
 * Fail when the value in `local` does not carry the string tag, as the
 * evaluator's string check words it.
 *
 * @param {Func} func the body being built
 * @param {number} local the local holding the value, an `f64`
 * @param {string} who the primitive's name, for the message
 * @returns {void}
 */
function emitStringCheck(func, local, who) {
  func.get(local);
  emitTagged(func, STRING_TAG);
  func.op(OP.i32_eqz);
  emitFailWhen(func, [`${who}: not a string: `, { value: local }]);
}

/**
 * Fail when the value in `local` does not carry the character tag, as the
 * evaluator's character check words it.
 *
 * @param {Func} func the body being built
 * @param {number} local the local holding the value, an `f64`
 * @param {string} who the primitive's name, for the message
 * @returns {void}
 */
function emitCharCheck(func, local, who) {
  func.get(local);
  emitTagged(func, CHAR_TAG);
  func.op(OP.i32_eqz);
  emitFailWhen(func, [`${who}: not a character: `, { value: local }]);
}

/**
 * Fail when the value in `local` is not a proper list, as the evaluator's list
 * check words it. The empty list is a list, so only a value that is neither
 * passes.
 *
 * @param {Func} func the body being built
 * @param {number} local the local holding the value, an `f64`
 * @param {string} who the primitive's name, for the message
 * @returns {void}
 */
function emitListCheck(func, local, who) {
  func.get(local);
  func.call(helperIndex('listIs'));
  func.op(OP.i32_eqz);
  emitFailWhen(func, [`${who}: not a list: `, { value: local }]);
}

/**
 * Fail unless the value in `value` is a pair, with the message the evaluator
 * gives for the empty list and a shorter one for anything else.
 *
 * @param {Func} func the body being built
 * @param {number} value the local holding the value
 * @param {string} who the primitive's name, for the message
 * @returns {void}
 */
function emitPairCheck(func, value, who) {
  func.get(value);
  emitTagged(func, CONS_TAG);
  func.op(OP.i32_eqz);
  func.op(OP.if);
  func.code.push(EMPTY_BLOCK);
  func.openLabel();
  func.get(value);
  emitIsEmpty(func);
  func.op(OP.if);
  func.code.push(EMPTY_BLOCK);
  emitFail(func, `${who}: empty list`);
  func.op(OP.else);
  emitFailParts(func, [`${who}: not a list: `, { value }]);
  func.op(OP.end);
  emitFailureCheck(func);
  func.closeLabel();
  func.op(OP.end);
}

/**
 * Emit a run of forms as one value, in the scope around it.
 *
 * Every form but the last is dropped. This is for a form whose run of forms is
 * not a scope of its own — `begin`, `when` and a `cond` or `guard` clause run in
 * the environment they stand in — so a `define` inside one binds in that scope,
 * where the body around it made room for it, or in a top-level slot.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} forms the forms
 * @returns {void}
 */
function emitForms(func, forms) {
  if (forms.length === 0) {
    emitNewEmpty(func);
    return;
  }
  for (const form of forms.slice(0, -1)) {
    emitExpr(func, form);
    func.op(OP.drop);
  }
  const last = forms[forms.length - 1];
  if (last === undefined) throw new LispError('compile: a form is missing its last form');
  emitExpr(func, last);
}

/**
 * Emit a value, and then drop it: every form but a body's last.
 *
 * A `define` in the body makes a local of the name, as the evaluator does, and a
 * define at any depth in the same scope — inside an `if`, a `when`, a `cond`
 * clause or a call's operand — binds the same way. A cell is made for every name
 * the body defines before any of them runs, so a definition can call one written
 * above it or below it, and then each value is stored where its `define` stands.
 * The name reaches the end of the body only. A name read before its own `define`
 * has run answers the empty list, where the evaluator says the name is unbound.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} forms the body
 * @returns {void}
 */
function emitBody(func, forms) {
  if (forms.length === 0) {
    emitNewEmpty(func);
    return;
  }
  /** @type {LispValue[][]} */
  const declared = [];
  for (const form of forms) collectOwnDefines(form, declared);
  if (declared.length === 0) {
    for (const form of forms.slice(0, -1)) {
      emitExpr(func, form);
      func.op(OP.drop);
    }
    const last = forms[forms.length - 1];
    if (last === undefined) throw new LispError('compile: a body is missing its last form');
    emitExpr(func, last);
    return;
  }
  func.open();
  const scope = func.scopes[func.scopes.length - 1];
  for (const form of declared) {
    const name = readDefinition(form).name;
    // A name the body already binds — a parameter or an outer local — is the one
    // the define changes, so it needs no cell of its own.
    if (func.local(name) !== undefined) continue;
    const cell = func.temp(I32);
    func.i32(8);
    func.call(helperIndex('alloc'));
    func.set(cell);
    func.get(cell);
    func.bits(EMPTY_BITS);
    func.op(OP.f64_store);
    func.code.push(0, 0);
    func.cells.add(cell);
    scope?.set(name, cell);
  }
  forms.forEach((form, index) => {
    emitExpr(func, form);
    if (index !== forms.length - 1) func.op(OP.drop);
  });
  func.close();
}

/**
 * `(define name value)` or `(define (name params...) body...)` in a form: store the
 * value where the name lives, as the evaluator binds it, and answer the empty list.
 *
 * The name lives in the body's cell when the body made one for it — a body makes
 * room for a define at any depth in its own scope — or in a top-level slot when
 * the define is one form inside a program's form. A define that no scope made
 * room for is refused by name rather than miscompiled.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 * @throws {LispError} when the form is malformed or its name has no place
 */
function emitDefine(func, args) {
  if (args.length < 2) throw new LispError('compile: define: expected (define name value)');
  const declaration = readDefinition([new LSymbol('define'), ...args]);
  const local = func.local(declaration.name);
  const slot = local === undefined ? definitions.get(declaration.name)?.slot : undefined;
  if (local === undefined && slot === undefined) {
    throw new LispError(`compile: define: the name ${declaration.name} has no place here`);
  }
  const value = func.temp();
  if (declaration.procedure) {
    /** @type {LispValue[]} */
    const lambda = [declaration.params.map((param) => new LSymbol(param)), ...declaration.body];
    // A definition with no body answers the empty list, as the evaluator's does.
    if (declaration.body.length === 0) lambda.push([]);
    emitLambdaValue(func, lambda, declaration.name);
  } else {
    emitExpr(func, at(args, 1));
  }
  func.set(value);
  if (local !== undefined) {
    emitStoreLocal(func, local, value);
  } else {
    func.i32(/** @type {number} */ (slot));
    func.get(value);
    func.op(OP.f64_store);
    func.code.push(0, 0);
  }
  emitNewEmpty(func);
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
  if (typeof value === 'string') {
    // A literal is a block in the data segment, so it costs no allocation.
    func.bits(STRING_TAG | BigInt(literalAddress(value)));
    return;
  }
  if (value instanceof LChar) {
    // A character is its code point in a NaN payload of its own.
    func.bits(CHAR_TAG | BigInt(value.value.codePointAt(0) ?? 0));
    return;
  }
  if (value instanceof LSymbol) {
    emitName(func, value.name);
    return;
  }
  if (!Array.isArray(value)) refuse(`the value ${repr(value)}`);
  if (value.length === 0) {
    emitNewEmpty(func);
    return;
  }
  const head = headName(value);
  const args = value.slice(1);
  if (head === undefined) {
    // `((lambda (x) x) 5)`: the procedure is an expression, so it is a value.
    emitDynamicCall(func, at(value, 0), args);
    return;
  }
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
  if (func.local(head) !== undefined) {
    // A local may hold a procedure value, so the call is the indirect one.
    emitDynamicCall(func, new LSymbol(head), args);
    return;
  }
  throw new LispError(`compile: unbound variable: ${head}`);
}

/**
 * Whether a binding of this name lives in a cell: a lambda body mentions the name,
 * so the value may be shared with a closure, and a `set!` on either side must be
 * one change.
 *
 * @param {string} name the name
 * @returns {boolean} true when the binding is a cell
 */
function isCellName(name) {
  return cellNames.has(name);
}

/**
 * Make a cell holding the value in `value` and answer the local that holds its
 * address.
 *
 * @param {Func} func the body being built
 * @param {number} value the local the value is in
 * @returns {number} the local that holds the cell's address
 */
function emitCell(func, value) {
  const cell = func.temp(I32);
  func.i32(8);
  func.call(helperIndex('alloc'));
  func.set(cell);
  func.get(cell);
  func.get(value);
  func.op(OP.f64_store);
  func.code.push(0, 0);
  func.cells.add(cell);
  return cell;
}

/**
 * Push a local's value, through its cell when it lives in one.
 *
 * @param {Func} func the body being built
 * @param {number} local the local
 * @returns {void}
 */
function emitReadLocal(func, local) {
  func.get(local);
  if (!func.cells.has(local)) return;
  func.op(OP.f64_load);
  func.code.push(0, 0);
}

/**
 * Put the value in `value` into `local`, through its cell when it lives in one.
 *
 * @param {Func} func the body being built
 * @param {number} local the local
 * @param {number} value the local the value is in
 * @returns {void}
 */
function emitStoreLocal(func, local, value) {
  if (func.cells.has(local)) {
    func.get(local);
    func.get(value);
    func.op(OP.f64_store);
    func.code.push(0, 0);
    return;
  }
  func.get(value);
  func.set(local);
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
    emitReadLocal(func, local);
    return;
  }
  const definition = definitions.get(symbol);
  if (!definition) {
    // A primitive is a value too, through a wrapper the dispatch can call.
    if (PRIMITIVES.has(symbol)) {
      emitPrimitiveValue(func, symbol);
      return;
    }
    throw new LispError(`compile: unbound variable: ${symbol}`);
  }
  if (definition.slot !== undefined) {
    func.i32(definition.slot);
    func.op(OP.f64_load);
    func.code.push(0, 0);
    return;
  }
  // A procedure is a value too: a block that names its function, its arity and
  // its name, with nothing copied.
  emitProcedureValue(
    func,
    PROCEDURE_PLAIN,
    definition.index,
    definition.arity,
    definition.arity,
    symbol,
    [],
  );
}

/**
 * A procedure value: a block of `[u32 code][u32 arity][u32 name][u32 kind][f64
 * copied...]` under {@link PROCEDURE_TAG}. The copied values are the locals the
 * closure saw when it was made, and `kind` is how the dispatch calls what the
 * block names.
 *
 * @param {Func} func the body being built
 * @param {number} kind {@link PROCEDURE_PLAIN} or {@link PROCEDURE_PRIMITIVE}
 * @param {number} code the function's index in the module
 * @param {number} min the fewest arguments it takes
 * @param {number} max the most it takes, or `Infinity` for any
 * @param {string} name the name a failure reports
 * @param {{ local: number, cell: boolean }[]} captured the locals to copy, in
 *   order, and whether each is a cell to share rather than a value to copy
 * @returns {void}
 */
function emitProcedureValue(func, kind, code, min, max, name, captured) {
  const block = func.temp(I32);
  func.i32(24 + 8 * captured.length);
  func.call(helperIndex('alloc'));
  func.set(block);
  func.get(block);
  func.i32(code);
  func.op(OP.i32_store);
  func.code.push(0, 0);
  func.get(block);
  func.i32(min);
  func.op(OP.i32_store);
  func.code.push(0, 4);
  func.get(block);
  func.i32(literalAddress(name));
  func.op(OP.i32_store);
  func.code.push(0, 8);
  func.get(block);
  func.i32(kind);
  func.op(OP.i32_store);
  func.code.push(0, 12);
  captured.forEach(({ local, cell }, index) => {
    func.get(block);
    func.get(local);
    if (cell) {
      // A cell is shared, so the closure gets its address, not a copy.
      func.op(OP.i32_store);
    } else {
      func.op(OP.f64_store);
    }
    func.code.push(0, 24 + 8 * index);
  });
  func.get(block);
  tagPointer(func, PROCEDURE_TAG);
}

/**
 * Fail when the value in `local` is not a procedure, naming it as the evaluator
 * names a value it cannot call.
 *
 * @param {Func} func the body being built
 * @param {number} local the local holding the value
 * @returns {void}
 */
function emitProcedureCheck(func, local) {
  func.get(local);
  emitTagged(func, PROCEDURE_TAG);
  func.op(OP.i32_eqz);
  func.op(OP.if);
  func.code.push(EMPTY_BLOCK);
  func.openLabel();
  emitFailParts(func, ['not a procedure: ', { value: local, mode: 1 }]);
  emitFailureCheck(func);
  func.closeLabel();
  func.op(OP.end);
}

/**
 * `(lambda (p...) body...)` where the evaluator makes a closure: the body is a
 * function of its own, its parameters first and the values it copies from the
 * enclosing body behind them. A name a lambda body mentions lives in a cell in
 * the body that binds it, and the closure copies the cell's address, so a `set!`
 * on either side changes the one value the evaluator shares.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the form after `lambda`
 * @param {string} [name] the name a failure reports, `lambda` unless a `define` gives one
 * @returns {void}
 */
function emitLambdaValue(func, args, name = 'lambda') {
  const paramsForm = at(args, 0);
  const params = paramsOf(paramsForm, 'lambda');
  const body = args.slice(1);
  if (body.length === 0) throw new LispError('compile: lambda: expected a body');
  /** @type {Set<string>} */
  const found = new Set();
  for (const form of body) collectNames(form, found);
  const captured = [...found]
    .filter((name) => !params.includes(name) && func.local(name) !== undefined)
    .sort();
  const inner = new Func(1 + params.length);
  const scope = inner.scopes[0];
  params.forEach((param, index) => {
    scope?.set(param, index + 1);
    // A parameter a deeper lambda mentions lives in a cell of its own, made fresh
    // for each call, so the closure and this body share it.
    if (!isCellName(param)) return;
    const cell = emitCell(inner, index + 1);
    scope?.set(param, cell);
  });
  /** @type {{ local: number, cell: boolean }[]} */
  const copied = [];
  captured.forEach((name, index) => {
    const outer = func.local(name);
    if (outer === undefined) throw new LispError(`compile: the local ${name} went missing`);
    const cell = func.cells.has(outer);
    const local = inner.temp(cell ? I32 : F64);
    inner.get(0);
    inner.i32(24 + 8 * index);
    inner.op(OP.i32_add);
    inner.op(cell ? OP.i32_load : OP.f64_load);
    inner.code.push(0, 0);
    inner.set(local);
    if (cell) inner.cells.add(local);
    scope?.set(name, local);
    copied.push({ local: outer, cell });
  });
  extras.push({ func: inner, params: [I32, ...params.map(() => F64)] });
  const index = extrasBase + extras.length - 1;
  procedures.push({ index, min: params.length, max: params.length, kind: PROCEDURE_PLAIN });
  emitBody(inner, body);
  emitProcedureValue(func, PROCEDURE_PLAIN, index, params.length, params.length, name, copied);
}

/**
 * The body of a wrapper for a primitive that takes any count: it reads the
 * arguments from the vector one at a time and folds them left to right, so the
 * count has no bound. Each family of primitive folds the way the evaluator's own
 * loop does: the numbers add, the comparisons test each pair and the lists and
 * strings build up.
 *
 * @param {Func} wrapper the wrapper being built
 * @param {string} name the primitive's name
 * @param {number} min the smallest count it takes
 * @returns {void}
 */
function emitVariadicWrapper(wrapper, name, min) {
  const scope = wrapper.scopes[0];
  const index = wrapper.temp(I32);
  const total = wrapper.temp();
  const previous = wrapper.temp();
  const next = wrapper.temp();
  const verdict = wrapper.temp();
  const totalSym = new LSymbol('total');
  const previousSym = new LSymbol('previous');
  const nextSym = new LSymbol('next');
  const verdictSym = new LSymbol('verdict');
  scope?.set('i', index);
  scope?.set('total', total);
  scope?.set('previous', previous);
  scope?.set('next', next);
  scope?.set('verdict', verdict);
  /**
   * Read one argument of the vector into `next`.
   *
   * @param {number|string} slot a fixed slot, or `'i'` for the one the loop is at
   * @returns {void}
   */
  const load = (slot) => {
    wrapper.get(1);
    if (typeof slot === 'number') {
      wrapper.op(OP.f64_load);
      wrapper.code.push(0, 8 * slot);
    } else {
      wrapper.get(index);
      wrapper.i32(3);
      wrapper.op(OP.i32_shl);
      wrapper.op(OP.i32_add);
      wrapper.op(OP.f64_load);
      wrapper.code.push(0, 0);
    }
    wrapper.set(next);
  };
  // These four read their one argument on its own: the negation, the reciprocal
  // and the one-item minimum and maximum.
  if (min === 1 && (name === '-' || name === '/' || name === 'min' || name === 'max')) {
    wrapper.get(0);
    wrapper.i32(1);
    wrapper.op(OP.i32_eq);
    wrapper.op(OP.if);
    wrapper.code.push(EMPTY_BLOCK);
    wrapper.openLabel();
    load(0);
    /** @type {LispValue[]} */
    const alone = [new LSymbol('next')];
    emitPrimitiveCall(wrapper, name, alone);
    wrapper.op(OP.return);
    wrapper.closeLabel();
    wrapper.op(OP.end);
  }
  const call = new LSymbol(name);
  const compares = name === '=' || name === '<' || name === '>' || name === '<=' || name === '>=';
  let start = 0;
  if (compares) {
    wrapper.bits(TRUE_BITS);
    wrapper.set(total);
    load(0);
    wrapper.get(next);
    wrapper.set(previous);
    start = 1;
  } else if (min === 1) {
    // A fold that starts at its first argument: the difference, the quotient,
    // the smallest and the largest.
    load(0);
    wrapper.get(next);
    wrapper.set(total);
    start = 1;
  } else if (name === '+' || name === '*') {
    wrapper.number(name === '+' ? 0 : 1);
    wrapper.set(total);
  } else if (name === 'list' || name === 'append') {
    wrapper.bits(EMPTY_BITS);
    wrapper.set(total);
  } else if (name === 'string' || name === 'string-append') {
    wrapper.bits(STRING_TAG | BigInt(literalAddress('')));
    wrapper.set(total);
  } else {
    throw new LispError(`compile: no way to fold the primitive ${name}`);
  }
  wrapper.i32(start);
  wrapper.set(index);
  emitLoop(wrapper, ({ stop, next: again }) => {
    wrapper.get(index);
    wrapper.get(0);
    wrapper.op(OP.i32_ge_u);
    stop();
    load('i');
    if (compares) {
      // Each pair is compared whatever the ones before it answered, so a value
      // that is not a number fails as the evaluator fails on it.
      /** @type {LispValue[]} */
      const pair = [call, previousSym, nextSym];
      emitExpr(wrapper, pair);
      wrapper.set(verdict);
      /** @type {LispValue[]} */
      const both = [new LSymbol('and'), totalSym, verdictSym];
      emitExpr(wrapper, both);
      wrapper.set(total);
      wrapper.get(next);
      wrapper.set(previous);
    } else if (name === 'list') {
      /** @type {LispValue[]} */
      const step = [new LSymbol('append'), totalSym, [new LSymbol('list'), nextSym]];
      emitExpr(wrapper, step);
      wrapper.set(total);
    } else if (name === 'string') {
      /** @type {LispValue[]} */
      const step = [new LSymbol('string-append'), totalSym, [new LSymbol('string'), nextSym]];
      emitExpr(wrapper, step);
      wrapper.set(total);
    } else {
      /** @type {LispValue[]} */
      const step = [call, totalSym, nextSym];
      emitExpr(wrapper, step);
      wrapper.set(total);
    }
    wrapper.get(index);
    wrapper.i32(1);
    wrapper.op(OP.i32_add);
    wrapper.set(index);
    again();
  });
  wrapper.get(total);
}

/**
 * A compiled call to one primitive, with the operands as forms.
 *
 * @param {Func} func the body being built
 * @param {string} name the primitive's name
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitPrimitiveCall(func, name, args) {
  const primitive = PRIMITIVES.get(name);
  if (!primitive) throw new LispError(`compile: unbound variable: ${name}`);
  primitive(func, args);
}

/**
 * A procedure value for a primitive. A primitive is compiled where it stands and
 * has no function of its own, so the value names a wrapper the dispatch calls
 * with the count and the vector of arguments: a primitive of a fixed count reads
 * its arguments and compiles one call, and a primitive that takes any folds them
 * one at a time, so the count has no bound.
 *
 * @param {Func} func the body being built
 * @param {string} name the primitive's name
 * @returns {void}
 */
function emitPrimitiveValue(func, name) {
  const known = PRIMITIVE_VALUES.get(name);
  if (!known) refuse(`the primitive ${name} used as a value`);
  const primitive = PRIMITIVES.get(name);
  if (!primitive) throw new LispError(`compile: unbound variable: ${name}`);
  let entry = primitiveValues.get(name);
  if (!entry) {
    const wrapper = new Func(2);
    const scope = wrapper.scopes[0];
    // The dispatch calls a wrapper with the count and the address of the vector.
    scope?.set('called', 0);
    scope?.set('args', 1);
    /**
     * Read `count` arguments out of the vector, each into a local of its own.
     *
     * @param {number} count how many
     * @returns {LispValue[]} the operands, as names
     */
    const operands = (count) => {
      /** @type {LispValue[]} */
      const list = [];
      for (let index = 0; index < count; index += 1) {
        const local = wrapper.temp();
        wrapper.get(1);
        wrapper.op(OP.f64_load);
        wrapper.code.push(0, 8 * index);
        wrapper.set(local);
        const param = `a${index}`;
        scope?.set(param, local);
        list.push(new LSymbol(param));
      }
      return list;
    };
    if (known.max === Infinity) {
      if (name === 'error') {
        // An error's message is its arguments' display text, joined with spaces,
        // so the wrapper builds that text and fails with it.
        emitErrorValue(wrapper);
      } else {
        // A primitive that takes any count folds its arguments, so it has no bound.
        emitVariadicWrapper(wrapper, name, known.min);
      }
    } else {
      // One arm for each count it takes, from the smallest to the largest.
      const arms = Array.from(
        { length: known.max - known.min + 1 },
        (_, offset) => known.min + offset,
      );
      const chooses = arms.length > 1;
      for (const count of arms) {
        if (chooses) {
          wrapper.get(0);
          wrapper.i32(count);
          wrapper.op(OP.i32_eq);
          wrapper.op(OP.if);
          wrapper.code.push(EMPTY_BLOCK);
          wrapper.openLabel();
        }
        primitive(wrapper, operands(count));
        if (chooses) {
          wrapper.op(OP.return);
          wrapper.closeLabel();
          wrapper.op(OP.end);
        }
      }
      // The dispatch refuses a count outside the two the block names.
      if (chooses) wrapper.op(OP.unreachable);
    }
    extras.push({ func: wrapper, params: [I32, I32] });
    entry = {
      index: extrasBase + extras.length - 1,
      min: known.min,
      max: known.max,
      kind: PROCEDURE_PRIMITIVE,
    };
    procedures.push(entry);
    primitiveValues.set(name, entry);
  }
  emitProcedureValue(func, entry.kind, entry.index, entry.min, entry.max, name, []);
}

/**
 * The body of a wrapper for `error` used as a value: the message is the display
 * text of each argument with a space between two, as the evaluator joins them,
 * so `(apply error (list "a" 2))` reports `a 2`. The wrapper records the
 * failure and answers the empty list, and a caller's check carries it to the
 * nearest guard.
 *
 * @param {Func} wrapper the wrapper being built
 * @returns {void}
 */
function emitErrorValue(wrapper) {
  const index = wrapper.temp(I32);
  const text = wrapper.temp(I32);
  const item = wrapper.temp();
  // The message so far, untagged while the pieces join.
  wrapper.i32(literalAddress(''));
  wrapper.set(text);
  wrapper.i32(0);
  wrapper.set(index);
  emitLoop(wrapper, ({ stop, next: again }) => {
    wrapper.get(index);
    wrapper.get(0);
    wrapper.op(OP.i32_ge_u);
    stop();
    wrapper.get(1);
    wrapper.get(index);
    wrapper.i32(3);
    wrapper.op(OP.i32_shl);
    wrapper.op(OP.i32_add);
    wrapper.op(OP.f64_load);
    wrapper.code.push(0, 0);
    wrapper.set(item);
    wrapper.get(index);
    wrapper.op(OP.i32_eqz);
    wrapper.op(OP.if);
    wrapper.code.push(EMPTY_BLOCK);
    // The first argument's text is the whole message so far.
    emitValueText(wrapper, item, 0);
    wrapper.set(text);
    wrapper.op(OP.else);
    // A space and the next text, as a join puts them.
    wrapper.get(text);
    wrapper.i32(literalAddress(' '));
    wrapper.call(helperIndex('stringConcat'));
    emitValueText(wrapper, item, 0);
    wrapper.call(helperIndex('stringConcat'));
    wrapper.set(text);
    wrapper.op(OP.end);
    wrapper.get(index);
    wrapper.i32(1);
    wrapper.op(OP.i32_add);
    wrapper.set(index);
    again();
  });
  wrapper.get(text);
  tagPointer(wrapper, STRING_TAG);
  wrapper.op(OP.global_set);
  wrapper.code.push(FAILURE_VALUE_GLOBAL);
  wrapper.i32(1);
  wrapper.op(OP.global_set);
  wrapper.code.push(FAILURE_GLOBAL);
  wrapper.bits(EMPTY_BITS);
}

/**
 * Collect every name a form mentions outside a `quote`, so a closure can copy
 * the ones its enclosing body holds. A name copied that the form never uses
 * costs one slot of the block and nothing else.
 *
 * @param {LispValue} form the form
 * @param {Set<string>} out the names it mentions
 * @returns {void}
 */
function collectNames(form, out) {
  if (form instanceof LSymbol) {
    out.add(form.name);
    return;
  }
  if (!Array.isArray(form)) return;
  if (headName(form) === 'quote') return;
  for (const item of form) collectNames(item, out);
}

/**
 * Whether the forms change `name` with `set!` anywhere.
 *
 * @param {LispValue[]} forms the body
 * @param {string} name the name
 * @returns {boolean} true when one of them sets it
 */
/**
 * Add every name a `set!` in the forms changes, at any depth, to `out`.
 *
 * A top-level procedure one of these names reaches lives in a slot, so a `set!`
 * can change it and every call reads what the slot holds.
 *
 * @param {LispValue} form the form to walk
 * @param {Set<string>} out the names
 * @returns {void}
 */
function collectSetNames(form, out) {
  if (!Array.isArray(form)) return;
  const head = headName(form);
  if (head === 'quote') return;
  if (head === 'set!') {
    const target = form[1];
    if (target instanceof LSymbol) out.add(target.name);
  }
  for (const item of form) collectSetNames(item, out);
}

/**
 * Add every `define` that runs in one scope, at any depth, to `out`.
 *
 * A `lambda`, `let`, `let*`, `do` or `define` body is a scope of its own, so its
 * defines bind there and that body makes room for them; a template is data.
 * Everything else runs in the same scope, so a define inside an `if`, a `when`, a
 * `cond` clause, a `guard` body or a call's operand binds in this one.
 *
 * @param {LispValue} form the form to walk
 * @param {LispValue[][]} out the define forms, in the order they stand
 * @returns {void}
 */
function collectOwnDefines(form, out) {
  if (!Array.isArray(form) || form.length === 0) return;
  const head = headName(form);
  if (head === 'define') {
    out.push(form);
    return;
  }
  if (head === 'quote' || head === 'quasiquote') return;
  if (head === 'lambda' || head === 'let' || head === 'let*' || head === 'do') return;
  for (const item of form) collectOwnDefines(item, out);
}

/**
 * Add every name a lambda body mentions, at any depth, to `out`.
 *
 * A binding of one of these names may be shared with a closure, so it lives in a
 * cell. The set is generous on purpose: a binding boxed where nothing shares it
 * costs one allocation and reads the same value, so the compiler never has to
 * prove a name reaches a closure.
 *
 * @param {LispValue} form the form to walk
 * @param {Set<string>} out the names
 * @returns {void}
 */
function collectLambdaNames(form, out) {

  if (!Array.isArray(form)) return;
  if (headName(form) === 'lambda') {
    for (const statement of form.slice(2)) collectNames(statement, out);
  }
  for (const item of form) collectLambdaNames(item, out);
}

/**
 * A call to a value the compiler cannot name: the value goes through the
 * module's dispatch, which checks the arity the procedure takes.
 *
 * @param {Func} func the body being built
 * @param {LispValue} callee the procedure, as a form
 * @param {LispValue[]} args the arguments as written
 * @returns {void}
 */
function emitDynamicCall(func, callee, args) {
  emitExpr(func, callee);
  const procedure = func.temp();
  func.set(procedure);
  emitProcedureCheck(func, procedure);
  /** @type {number[]} */
  const temps = [];
  for (const arg of args) {
    emitExpr(func, arg);
    const temp = func.temp();
    func.set(temp);
    temps.push(temp);
  }
  // The arguments go into a vector of their own, so any count fits.
  const vector = func.temp(I32);
  func.i32(8 * (args.length + 1));
  func.call(helperIndex('alloc'));
  func.set(vector);
  temps.forEach((temp, index) => {
    func.get(vector);
    func.get(temp);
    func.op(OP.f64_store);
    func.code.push(0, 8 * index);
  });
  func.get(procedure);
  untagPointer(func);
  func.i32(args.length);
  func.get(vector);
  func.call(dispatchIndex);
  emitFailureCheck(func);
}

/**
 * `(apply proc list)`: the procedure called with the list's items, through the
 * same dispatch a call to a value uses.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitApply(func, args) {
  if (args.length !== 2) throw new LispError('compile: apply: expected a procedure and a list');
  emitExpr(func, at(args, 0));
  const procedure = func.temp();
  func.set(procedure);
  emitExpr(func, at(args, 1));
  const list = func.temp();
  func.set(list);
  // The evaluator reads the list before it looks at the procedure, so a call
  // whose two operands are both wrong names the list first.
  emitListCheck(func, list, 'apply');
  emitProcedureCheck(func, procedure);
  // The items are counted, then copied into a vector the dispatch reads.
  const vector = func.temp(I32);
  const count = func.temp(I32);
  const cell = func.temp();
  // The list is walked once to count its items, and the vector holds that many.
  func.i32(0);
  func.set(count);
  func.get(list);
  func.set(cell);
  emitLoop(func, ({ stop, next }) => {
    func.get(cell);
    emitIsEmpty(func);
    stop();
    func.get(cell);
    emitTagged(func, CONS_TAG);
    func.op(OP.i32_eqz);
    stop();
    func.get(count);
    func.i32(1);
    func.op(OP.i32_add);
    func.set(count);
    func.get(cell);
    untagPointer(func);
    func.op(OP.f64_load);
    func.code.push(0, 8);
    func.set(cell);
    next();
  });
  func.get(count);
  func.i32(8);
  func.op(OP.i32_mul);
  func.i32(8);
  func.op(OP.i32_add);
  func.call(helperIndex('alloc'));
  func.set(vector);
  func.i32(0);
  func.set(count);
  func.get(list);
  func.set(cell);
  emitLoop(func, ({ stop, next }) => {
    func.get(cell);
    emitIsEmpty(func);
    stop();
    func.get(cell);
    emitTagged(func, CONS_TAG);
    func.op(OP.i32_eqz);
    stop();
    func.get(vector);
    func.get(count);
    func.i32(3);
    func.op(OP.i32_shl);
    func.op(OP.i32_add);
    func.get(cell);
    untagPointer(func);
    func.op(OP.f64_load);
    func.code.push(0, 0);
    func.op(OP.f64_store);
    func.code.push(0, 0);
    func.get(count);
    func.i32(1);
    func.op(OP.i32_add);
    func.set(count);
    func.get(cell);
    untagPointer(func);
    func.op(OP.f64_load);
    func.code.push(0, 8);
    func.set(cell);
    next();
  });
  func.get(procedure);
  untagPointer(func);
  func.get(count);
  func.get(vector);
  func.call(dispatchIndex);
  emitFailureCheck(func);
}

/**
 * `(procedure? x)`: whether the value names a procedure.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitProcedureP(func, args) {
  if (args.length !== 1) throw new LispError('compile: procedure?: expected one argument');
  emitExpr(func, at(args, 0));
  emitTagged(func, PROCEDURE_TAG);
  emitBoolean(func);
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
    emitStoreLocal(func, param, temp);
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
  if (definition.slot !== undefined) {
    // A value in a slot may hold a procedure, so the call is the indirect one.
    emitDynamicCall(func, new LSymbol(symbol), args);
    return;
  }
  if (definition.arity !== args.length) {
    throw new LispError(
      `compile: ${symbol} takes ${definition.arity} argument${definition.arity === 1 ? '' : 's'}, and this call has ${args.length}`,
    );
  }
  for (const arg of args) emitExpr(func, arg);
  func.call(definition.index);
  emitFailureCheck(func);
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
    emitNewEmpty(func);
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
  /** @type {{ symbol: string, local: number, value: number }[]} */
  const fresh = [];
  for (const pair of pairs) {
    emitExpr(func, pair.init);
    const value = func.temp();
    fresh.push({ symbol: pair.name, local: func.temp(), value });
  }
  // The values sit on the stack in binding order, so they come off in reverse.
  for (let index = fresh.length - 1; index >= 0; index -= 1) {
    const binding = fresh[index];
    if (binding) func.set(binding.value);
  }
  for (const binding of fresh) {
    if (isCellName(binding.symbol)) {
      // A lambda body may mention this name, so it lives in a cell both sides read.
      binding.local = emitCell(func, binding.value);
    } else {
      func.get(binding.value);
      func.set(binding.local);
    }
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
    const value = func.temp();
    func.set(value);
    const local = isCellName(pair.name) ? emitCell(func, value) : func.temp();
    if (!func.cells.has(local)) {
      func.get(value);
      func.set(local);
    }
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
  /** @type {{ name: string, local: number, value: number }[]} */
  const params = [];
  for (const pair of pairs) {
    emitExpr(func, pair.init);
    params.push({ name: pair.name, local: func.temp(), value: func.temp() });
  }
  // The values sit on the stack in binding order, so they come off in reverse.
  for (let index = params.length - 1; index >= 0; index -= 1) {
    const param = params[index];
    if (param) func.set(param.value);
  }
  for (const param of params) {
    if (isCellName(param.name)) {
      param.local = emitCell(func, param.value);
    } else {
      func.get(param.value);
      func.set(param.local);
    }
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

  /** @type {{ name: string, local: number, value: number }[]} */
  const params = [];
  for (const pair of pairs) {
    emitExpr(func, pair.init);
    params.push({ name: pair.name, local: func.temp(), value: func.temp() });
  }
  // The values sit on the stack in binding order, so they come off in reverse.
  for (let index = params.length - 1; index >= 0; index -= 1) {
    const param = params[index];
    if (param) func.set(param.value);
  }
  for (const param of params) {
    if (isCellName(param.name)) {
      param.local = emitCell(func, param.value);
    } else {
      func.get(param.value);
      func.set(param.local);
    }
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
    emitNewEmpty(func);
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
    emitStoreLocal(func, param.local, temp);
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
    emitNewEmpty(func);
    return;
  }
  const clause = at(clauses, 0);
  if (!Array.isArray(clause) || clause.length === 0) {
    throw new LispError(`compile: cond: bad clause: ${repr(clause)}`);
  }
  if (clause[0] instanceof LSymbol && clause[0].name === 'else') {
    emitForms(func, clause.slice(1));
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
    emitForms(func, clause.slice(1));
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
    emitForms(func, args.slice(1));
    func.op(OP.else);
    emitNewEmpty(func);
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
  emitQuoted(func, at(args, 0));
}

/**
 * A symbol value: the block of its name under {@link SYMBOL_TAG}. The name is a
 * literal, so a symbol costs no allocation, and two symbols of one name are equal
 * by their text rather than by their address.
 *
 * @param {Func} func the body being built
 * @param {string} name the symbol's name
 * @returns {void}
 */
function emitSymbolValue(func, name) {
  func.bits(SYMBOL_TAG | BigInt(literalAddress(name)));
}

/**
 * A quoted value: a list is built cell by cell, a symbol is a symbol of its name,
 * and any other literal is its own value.
 *
 * @param {Func} func the body being built
 * @param {LispValue} value the quoted form
 * @returns {void}
 */
function emitQuoted(func, value) {
  if (Array.isArray(value)) {
    emitConsChain(func, value, emitQuoted);
    return;
  }
  if (value instanceof LSymbol) {
    emitSymbolValue(func, value.name);
    return;
  }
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
  if (local !== undefined) {
    emitExpr(func, at(args, 1));
    const value = func.temp();
    func.set(value);
    emitStoreLocal(func, local, value);
    emitNewEmpty(func);
    return;
  }
  const definition = definitions.get(target.name);
  if (!definition) throw new LispError(`compile: unbound variable: ${target.name}`);
  if (definition.slot === undefined) refuse(`set! of the procedure ${target.name}`);
  const value = func.temp();
  emitExpr(func, at(args, 1));
  func.set(value);
  func.i32(definition.slot);
  func.get(value);
  func.op(OP.f64_store);
  func.code.push(0, 0);
  emitNewEmpty(func);
}

/**
 * `(guard (var clauses...) body...)`: run the body, and when it fails, bind the
 * message to `var` and try the clauses in order. A clause that matches answers
 * its body's value, or `#t` when it has none; a clause that matches nothing
 * raises the original failure again.
 *
 * The body sits inside a block whose end is the handler, so a failure anywhere
 * in it — however many `if`s, loops or calls deep — branches there with the
 * stack unwound. The clauses run outside that block, so a failure in a clause
 * goes to the next guard out, as the evaluator's does.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 * @throws {LispError} when the form is not a guard the compiler can take
 */
function emitGuard(func, args) {
  const spec = at(args, 0);
  if (!Array.isArray(spec) || spec.length === 0) {
    throw new LispError('compile: guard: expected (guard (var clauses...) body...)');
  }
  const variable = at(spec, 0);
  if (!(variable instanceof LSymbol)) {
    throw new LispError('compile: guard: expected a variable');
  }
  const body = args.slice(1);
  if (body.length === 0) throw new LispError('compile: guard: expected a body');

  const done = func.openLabel();
  func.op(OP.block);
  func.code.push(F64);

  const failed = func.openLabel();
  func.op(OP.block);
  func.code.push(EMPTY_BLOCK);

  func.guards.push(failed);
  emitForms(func, body);
  func.guards.pop();
  func.branch(done);

  func.closeLabel();
  func.op(OP.end);

  // The failure path: the flag is set and the message is in the global.
  func.i32(0);
  func.op(OP.global_set);
  func.code.push(FAILURE_GLOBAL);

  const message = func.temp();
  func.op(OP.global_get);
  func.code.push(FAILURE_VALUE_GLOBAL);
  func.set(message);

  func.open();
  const local = func.bind(variable.name);
  func.get(message);
  func.set(local);

  emitClauses(func, spec.slice(1), done, message);
  func.close();

  func.closeLabel();
  func.op(OP.end);
}

/**
 * A guard's clauses, in order: the first test that is true answers its body's
 * value, `else` answers its own, and no match raises the failure again.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} clauses the clauses after the variable
 * @param {number} done the guard's block, which a matching clause branches to
 * @param {number} message the local holding the original message
 * @returns {void}
 * @throws {LispError} when a clause is malformed
 */
function emitClauses(func, clauses, done, message) {
  if (clauses.length === 0) {
    func.get(message);
    func.op(OP.global_set);
    func.code.push(FAILURE_VALUE_GLOBAL);
    func.i32(1);
    func.op(OP.global_set);
    func.code.push(FAILURE_GLOBAL);
    const outer = func.guards[func.guards.length - 1];
    if (outer !== undefined) {
      func.branch(outer);
    } else {
      func.bits(EMPTY_BITS);
      func.op(OP.return);
    }
    return;
  }
  const clause = clauses[0];
  if (!Array.isArray(clause) || clause.length === 0) {
    throw new LispError(`compile: guard: bad clause: ${repr(clause ?? [])}`);
  }
  const test = at(clause, 0);
  if (test instanceof LSymbol && test.name === 'else') {
    emitForms(func, clause.slice(1));
    func.branch(done);
    return;
  }
  emitExpr(func, test);
  emitTruth(func);
  func.op(OP.if);
  func.code.push(F64);
  func.openLabel();
  if (clause.length === 1) {
    func.bits(TRUE_BITS);
  } else {
    emitForms(func, clause.slice(1));
  }
  func.op(OP.else);
  emitClauses(func, clauses.slice(1), done, message);
  func.closeLabel();
  func.op(OP.end);
}

/**
 * `(quasiquote template)`: fill in a template, evaluating the unquoted parts and
 * splicing the unquote-splicing ones.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitQuasiquote(func, args) {
  if (args.length !== 1) throw new LispError('compile: quasiquote: expected one argument');
  emitQuasi(func, at(args, 0), 1);
}

/**
 * One part of a template: a literal is its own value, a list is built cell by
 * cell, `(unquote x)` is `x` at the first level, and `(unquote-splicing x)`
 * splices the list `x` answers.
 *
 * A symbol in the template is a symbol of its name, as the evaluator makes one.
 * A `quasiquote` keeps its form with the part inside filled one level deeper, and
 * an `unquote` deeper than the first level keeps its form with the part inside
 * filled one level shallower, so `` `(1 `(2 ,(+ 1 2))) `` is
 * `(1 (quasiquote (2 (unquote (+ 1 2)))))`, as the evaluator builds it.
 *
 * @param {Func} func the body being built
 * @param {LispValue} form the part
 * @param {number} depth how many quasiquotes deep the part is
 * @returns {void}
 * @throws {LispError} when the part is not one the compiler can take
 */
function emitQuasi(func, form, depth) {
  if (!Array.isArray(form)) {
    if (form instanceof LSymbol) {
      emitSymbolValue(func, form.name);
      return;
    }
    emitExpr(func, form);
    return;
  }
  if (form.length === 0) {
    emitNewEmpty(func);
    return;
  }
  const head = headName(form);
  if (form.length === 2 && (head === 'unquote' || head === 'quasiquote')) {
    if (head === 'unquote' && depth === 1) {
      emitExpr(func, at(form, 1));
      return;
    }
    // The form is kept, and its part is filled in one level away: a quasiquote
    // deeper, an unquote shallower. The operand runs after the head is on the
    // list, so a failure in it names the same form in both evaluators.
    const out = func.temp();
    emitNewEmpty(func);
    func.set(out);
    emitSymbolValue(func, head);
    func.get(out);
    func.call(helperIndex('consNew'));
    tagPointer(func, CONS_TAG);
    func.set(out);
    emitQuasi(func, at(form, 1), head === 'quasiquote' ? depth + 1 : depth - 1);
    func.get(out);
    func.call(helperIndex('consNew'));
    tagPointer(func, CONS_TAG);
    func.call(helperIndex('listReverse'));
    return;
  }

  const out = func.temp();
  emitNewEmpty(func);
  func.set(out);
  for (const item of form) {
    if (depth === 1 && Array.isArray(item) && item.length === 2 && headName(item) === 'unquote-splicing') {
      emitExpr(func, at(item, 1));
      const list = func.temp();
      func.set(list);
      func.get(list);
      func.call(helperIndex('listIs'));
      func.op(OP.i32_eqz);
      func.op(OP.if);
      func.code.push(EMPTY_BLOCK);
      func.openLabel();
      emitFailParts(func, ['unquote-splicing: not a list: ', { value: list }]);
      emitFailureCheck(func);
      func.closeLabel();
      func.op(OP.end);
      const element = func.temp();
      emitListWalkLocal(func, list, element, () => {
        func.get(element);
        func.get(out);
        func.call(helperIndex('consNew'));
        tagPointer(func, CONS_TAG);
        func.set(out);
      });
      continue;
    }
    emitQuasi(func, item, depth);
    func.get(out);
    func.call(helperIndex('consNew'));
    tagPointer(func, CONS_TAG);
    func.set(out);
  }
  func.get(out);
  func.call(helperIndex('listReverse'));
}

/** What each special form compiles to. */
const SPECIALS = new Map([
  ['if', emitIf],
  ['begin', emitForms],
  ['let', emitLet],
  ['let*', emitLetStar],
  ['cond', emitCond],
  ['and', emitAnd],
  ['or', emitOr],
  ['when', guardEmitter(true)],
  ['unless', guardEmitter(false)],
  ['quote', emitQuote],
  ['lambda', emitLambdaValue],
  ['define', emitDefine],
  ['set!', emitSet],
  ['do', emitDo],
  ['guard', emitGuard],
  ['quasiquote', emitQuasiquote],
]);

/* ------------------------------------------------------------ primitives */

/**
 * Evaluate each form into a local, in order.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {number[]} the locals, in argument order
 */
function emitArgTemps(func, args) {
  /** @type {number[]} */
  const temps = [];
  for (const arg of args) {
    emitExpr(func, arg);
    const temp = func.temp();
    func.set(temp);
    temps.push(temp);
  }
  return temps;
}

/**
 * Emit a fold over the arguments with one binary operator, and the identity for
 * no argument. One argument is the argument itself. Every argument is a number,
 * as the evaluator checks them.
 *
 * @param {number} opcode the `f64` operator
 * @param {number} identity the value no arguments produce
 * @param {string} who the primitive's name, for the message
 * @returns {Emitter} the emitter
 */
function fold(opcode, identity, who) {
  return (func, args) => {
    const temps = emitArgTemps(func, args);
    for (const temp of temps) emitNumberCheck(func, temp, who);
    func.number(identity);
    for (const temp of temps) {
      func.get(temp);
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
  const temps = emitArgTemps(func, args);
  for (const temp of temps) emitNumberCheck(func, temp, '-');
  const first = temps[0];
  if (first === undefined) throw new LispError('compile: -: expected at least one argument');
  func.get(first);
  if (temps.length === 1) {
    func.op(OP.f64_neg);
    return;
  }
  for (const temp of temps.slice(1)) {
    func.get(temp);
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
  const temps = emitArgTemps(func, args);
  for (const temp of temps) emitNumberCheck(func, temp, '/');
  const first = temps[0];
  if (first === undefined) throw new LispError('compile: /: expected at least one argument');
  // The reciprocand of one argument is a divisor too, and its message has no
  // name in front, as the evaluator words it.
  const divisors = temps.length === 1 ? [first] : temps.slice(1);
  for (const divisor of divisors) emitZeroCheck(func, divisor, 'division by zero');
  if (temps.length === 1) {
    func.number(1);
    func.get(first);
    func.op(OP.f64_div);
    return;
  }
  func.get(first);
  for (const temp of temps.slice(1)) {
    func.get(temp);
    func.op(OP.f64_div);
  }
}

/**
 * `(trunc a b)`: `trunc(a / b)`, the shape `quotient` and `remainder` share.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @param {string} who the primitive's name, for the message
 * @returns {void}
 */
function emitTruncatedQuotient(func, args, who) {
  const [a = 0, b = 0] = emitArgTemps(func, args);
  // The divisor first, as the evaluator checks it: its type, then its zero,
  // before the dividend's type.
  emitNumberCheck(func, b, who);
  emitZeroCheck(func, b, `${who}: division by zero`);
  emitNumberCheck(func, a, who);
  func.get(a);
  func.get(b);
  func.op(OP.f64_div);
  func.op(OP.f64_trunc);
}

/**
 * A two-argument primitive over `f64` locals whose second argument is a
 * divisor: checked as a number, then refused as zero, then the first argument
 * is checked, as the evaluator numbers them.
 *
 * @param {(func: Func, a: number, b: number) => void} body the code, given the two locals
 * @param {string} who the primitive's name, for the message
 * @returns {Emitter} the emitter
 */
function divisorPair(body, who) {
  return (func, args) => {
    if (args.length !== 2) throw new LispError('compile: expected two arguments');
    const [a = 0, b = 0] = emitArgTemps(func, args);
    emitNumberCheck(func, b, who);
    emitZeroCheck(func, b, `${who}: division by zero`);
    emitNumberCheck(func, a, who);
    body(func, a, b);
  };
}

/**
 * A two-argument primitive with a fixed body, over `f64` locals.
 *
 * @param {(func: Func, a: number, b: number) => void} body the code, given the two locals
 * @param {string} [who] the primitive's name, for the message
 * @returns {Emitter} the emitter
 */
function pair(body, who) {
  return (func, args) => {
    if (args.length !== 2) throw new LispError('compile: expected two arguments');
    const [a = 0, b = 0] = emitArgTemps(func, args);
    if (who !== undefined) {
      emitNumberCheck(func, a, who);
      emitNumberCheck(func, b, who);
    }
    body(func, a, b);
  };
}

/**
 * A one-argument numeric primitive: the argument, checked as a number, then the
 * body.
 *
 * @param {(func: Func, arg: number) => void} body the code, given the local
 * @param {string} who the primitive's name, for the message
 * @returns {Emitter} the emitter
 */
function unary(body, who) {
  return (func, args) => {
    if (args.length !== 1) throw new LispError('compile: expected one argument');
    const [arg = 0] = emitArgTemps(func, args);
    emitNumberCheck(func, arg, who);
    body(func, arg);
  };
}

/** What each numeric primitive compiles to. */
const PRIMITIVES = new Map([
  ['+', fold(OP.f64_add, 0, '+')],
  ['*', fold(OP.f64_mul, 1, '*')],
  ['-', emitMinus],
  ['/', emitSlash],
  [
    'quotient',
    (/** @type {Func} */ func, /** @type {LispValue[]} */ args) => {
      if (args.length !== 2) throw new LispError('compile: quotient: expected two arguments');
      emitTruncatedQuotient(func, args, 'quotient');
    },
  ],
  [
    'remainder',
    divisorPair((func, a, b) => {
      func.get(a);
      func.get(b);
      func.get(a);
      func.get(b);
      func.op(OP.f64_div);
      func.op(OP.f64_trunc);
      func.op(OP.f64_mul);
      func.op(OP.f64_sub);
    }, 'remainder'),
  ],
  [
    'modulo',
    divisorPair((func, a, b) => {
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
    }, 'modulo'),
  ],
  ['abs', unary((func, arg) => {
    func.get(arg);
    func.op(OP.f64_abs);
  }, 'abs')],
  ['min', fold(OP.f64_min, Number.POSITIVE_INFINITY, 'min')],
  ['max', fold(OP.f64_max, Number.NEGATIVE_INFINITY, 'max')],
  ['sqrt', unary((func, arg) => {
    emitNegativeCheck(func, arg, 'sqrt');
    func.get(arg);
    func.op(OP.f64_sqrt);
  }, 'sqrt')],
  [
    'expt',
    // WASM has no power instruction, and a routine in the module would round
    // differently from the `**` the evaluator uses, so the host computes it from
    // the two values in the scratch area and stops the answer beside them.
    pair((func, a, b) => {
      func.i32(EXPT_SCRATCH);
      func.get(a);
      func.op(OP.f64_store);
      func.code.push(0, 0);
      func.i32(EXPT_SCRATCH + 8);
      func.get(b);
      func.op(OP.f64_store);
      func.code.push(0, 0);
      func.i32(SYSCALL.pow);
      func.i32(EXPT_SCRATCH);
      func.i32(0);
      func.i32(0);
      func.i32(0);
      func.call(SYSCALL_INDEX);
      func.op(OP.drop);
      func.i32(EXPT_SCRATCH + 16);
      func.op(OP.f64_load);
      func.code.push(0, 0);
      // A power of a negative number by a fraction is not a real number, as the
      // evaluator refuses it: a NaN is the one value `**` answers there.
      const result = func.temp();
      func.set(result);
      func.get(result);
      func.get(result);
      func.op(OP.f64_ne);
      emitFailWhen(func, ['expt: result is not a real number']);
      func.get(result);
    }, 'expt'),
  ],
  ['floor', unary((func, arg) => {
    func.get(arg);
    func.op(OP.f64_floor);
  }, 'floor')],
  ['ceiling', unary((func, arg) => {
    func.get(arg);
    func.op(OP.f64_ceil);
  }, 'ceiling')],
  ['round', unary((func, arg) => {
    // Math.round: half up, so floor(x + 0.5) rather than WASM's half-even.
    func.get(arg);
    func.number(0.5);
    func.op(OP.f64_add);
    func.op(OP.f64_floor);
  }, 'round')],
  ['zero?', test((func, arg) => {
    func.get(arg);
    func.number(0);
    func.op(OP.f64_eq);
  }, 'zero?')],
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
  }, 'even?', true)],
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
  }, 'odd?', true)],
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
 * A predicate: one argument, a flag, and a boolean as its value. When `who` is
 * given, the argument is a number first, as the evaluator checks it.
 *
 * @param {(func: Func, arg: number) => void} body the code that leaves a flag
 * @param {string} [who] the primitive's name, for the message
 * @param {boolean} [whole] true when the argument is a whole number too, as `even?` takes it
 * @returns {Emitter} the emitter
 */
function test(body, who, whole) {
  return (func, args) => {
    if (args.length !== 1) throw new LispError('compile: expected one argument');
    const [arg = 0] = emitArgTemps(func, args);
    if (who !== undefined) emitNumberCheck(func, arg, who);
    if (whole === true && who !== undefined) emitWholeCheck(func, arg, who);
    func.bits(TRUE_BITS);
    func.bits(FALSE_BITS);
    body(func, arg);
    func.op(OP.select);
  };
}

/**
 * A comparison over every neighbouring pair, true when there are no pairs.
 * Every argument is a number, as the evaluator checks them.
 *
 * @param {number} opcode the `f64` comparison
 * @param {string} who the primitive's name, for the message
 * @returns {Emitter} the emitter
 */
function comparison(opcode, who) {
  return (func, args) => {
    const temps = emitArgTemps(func, args);
    for (const temp of temps) emitNumberCheck(func, temp, who);
    if (temps.length < 2) {
      func.bits(TRUE_BITS);
      return;
    }
    func.bits(TRUE_BITS);
    func.bits(FALSE_BITS);
    for (let index = 1; index < temps.length; index += 1) {
      func.get(temps[index - 1] ?? 0);
      func.get(temps[index] ?? 0);
      func.op(opcode);
      if (index > 1) func.op(OP.i32_and);
    }
    func.op(OP.select);
  };
}

PRIMITIVES.set('=', comparison(OP.f64_eq, '='));
PRIMITIVES.set('<', comparison(OP.f64_lt, '<'));
PRIMITIVES.set('>', comparison(OP.f64_gt, '>'));
PRIMITIVES.set('<=', comparison(OP.f64_le, '<='));
PRIMITIVES.set('>=', comparison(OP.f64_ge, '>='));
PRIMITIVES.set('equal?', emitEqual);
PRIMITIVES.set('cadr', emitCadr);
PRIMITIVES.set('caddr', emitCaddr);
PRIMITIVES.set('member', emitMember);
PRIMITIVES.set('sort', emitSort);
PRIMITIVES.set('iota', emitIota);
PRIMITIVES.set('find', (/** @type {Func} */ func, /** @type {LispValue[]} */ args) =>
  emitSearch(func, args, 'find'),
);
PRIMITIVES.set('any', (/** @type {Func} */ func, /** @type {LispValue[]} */ args) =>
  emitSearch(func, args, 'any'),
);
PRIMITIVES.set('every', (/** @type {Func} */ func, /** @type {LispValue[]} */ args) =>
  emitSearch(func, args, 'every'),
);
PRIMITIVES.set('fold', emitFold);
PRIMITIVES.set('delete', emitDelete);
PRIMITIVES.set('remove', emitRemove);

/* ------------------------------------------------------ strings and lists */

/**
 * `(string-length s)`: the code points, as the evaluator counts them, so a
 * non-ASCII character is one and not its bytes.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitStringLength(func, args) {
  if (args.length !== 1) throw new LispError('compile: string-length: expected one argument');
  emitExpr(func, at(args, 0));
  const text = func.temp();
  func.set(text);
  emitStringCheck(func, text, 'string-length');
  func.get(text);
  untagPointer(func);
  func.call(helperIndex('stringLength'));
  func.op(OP.f64_convert_i32_s);
}

/**
 * `(string-append a b ...)`: a new string holding each argument's bytes.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitStringAppend(func, args) {
  if (args.length === 0) {
    func.bits(STRING_TAG | BigInt(literalAddress('')));
    return;
  }
  /** @type {number[]} */
  const temps = [];
  for (const arg of args) {
    emitExpr(func, arg);
    const temp = func.temp();
    func.set(temp);
    temps.push(temp);
  }
  const first = temps[0];
  if (first === undefined) throw new LispError('compile: string-append: expected an argument');
  // Each argument in turn, as the evaluator maps over them.
  for (const temp of temps) emitStringCheck(func, temp, 'string-append');
  func.get(first);
  untagPointer(func);
  for (const temp of temps.slice(1)) {
    func.get(temp);
    untagPointer(func);
    func.call(helperIndex('stringConcat'));
  }
  tagPointer(func, STRING_TAG);
}

/**
 * `(substring s start end?)`: the characters from `start` up to `end`. A start
 * or an end that is not a whole number from zero, a start past the end, and an
 * end past the string all fail with a message a guard catches, as the
 * evaluator's range error does.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitSubstring(func, args) {
  if (args.length < 2 || args.length > 3) {
    throw new LispError('compile: substring: expected two or three arguments');
  }
  emitExpr(func, at(args, 0));
  const text = func.temp();
  func.set(text);
  emitExpr(func, at(args, 1));
  const start = func.temp();
  func.set(start);
  /** @type {number} */
  let end = -1;
  if (args.length === 3) {
    emitExpr(func, at(args, 2));
    end = func.temp();
    func.set(end);
  }
  // The string, then the two counts, as the evaluator checks them.
  emitStringCheck(func, text, 'substring');
  emitNumberCheck(func, start, 'substring');
  if (args.length === 3) emitNumberCheck(func, end, 'substring');
  // The end the evaluator uses: the one given, or the whole string.
  const finish = func.temp();
  if (args.length === 3) {
    func.get(end);
  } else {
    func.get(text);
    untagPointer(func);
    func.call(helperIndex('stringLength'));
    func.op(OP.f64_convert_i32_u);
  }
  func.set(finish);
  // A count that is not a whole number from zero, a start past the end, or an
  // end past the string, is a bad range.
  emitIndexFlag(func, start);
  emitIndexFlag(func, finish);
  func.op(OP.i32_or);
  func.get(start);
  func.get(finish);
  func.op(OP.f64_gt);
  func.op(OP.i32_or);
  func.get(finish);
  func.get(text);
  untagPointer(func);
  func.call(helperIndex('stringLength'));
  func.op(OP.f64_convert_i32_u);
  func.op(OP.f64_gt);
  func.op(OP.i32_or);
  func.op(OP.if);
  func.code.push(EMPTY_BLOCK);
  func.openLabel();
  emitFailParts(func, ['substring: bad range ', { value: start }, '..', { value: finish }]);
  emitFailureCheck(func);
  func.closeLabel();
  func.op(OP.end);
  // The two counts, safe to truncate now that both are whole numbers.
  const from = func.temp(I32);
  func.get(start);
  func.op(OP.i32_trunc_f64_s);
  func.set(from);
  const to = func.temp(I32);
  func.get(finish);
  func.op(OP.i32_trunc_f64_s);
  func.set(to);
  func.get(text);
  untagPointer(func);
  func.get(from);
  func.get(to);
  func.call(helperIndex('stringSub'));
  tagPointer(func, STRING_TAG);
}

/**
 * `(string=? a b)`: one when the two strings hold the same bytes.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitStringEq(func, args) {
  if (args.length !== 2) throw new LispError('compile: string=?: expected two arguments');
  emitExpr(func, at(args, 0));
  const a = func.temp();
  func.set(a);
  emitExpr(func, at(args, 1));
  const b = func.temp();
  func.set(b);
  emitStringCheck(func, a, 'string=?');
  emitStringCheck(func, b, 'string=?');
  func.get(a);
  untagPointer(func);
  func.get(b);
  untagPointer(func);
  func.call(helperIndex('stringEq'));
  emitBoolean(func);
}

/**
 * `(string? x)`: whether the value carries the string tag.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitStringP(func, args) {
  if (args.length !== 1) throw new LispError('compile: string?: expected one argument');
  emitExpr(func, at(args, 0));
  emitTagged(func, STRING_TAG);
  emitBoolean(func);
}

/**
 * `(symbol? x)`: whether the value carries the symbol tag.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitSymbolP(func, args) {
  if (args.length !== 1) throw new LispError('compile: symbol?: expected one argument');
  emitExpr(func, at(args, 0));
  emitTagged(func, SYMBOL_TAG);
  emitBoolean(func);
}

/**
 * `(symbol->string s)`: the name a symbol holds, as a string. The name is already
 * a block of text, so the value is the same address under the string's tag.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitSymbolToString(func, args) {
  if (args.length !== 1) throw new LispError('compile: symbol->string: expected one argument');
  emitExpr(func, at(args, 0));
  const symbol = func.temp();
  func.set(symbol);
  func.get(symbol);
  emitTagged(func, SYMBOL_TAG);
  func.op(OP.i32_eqz);
  emitFailWhen(func, ['symbol->string: not a symbol: ', { value: symbol }]);
  func.get(symbol);
  untagPointer(func);
  tagPointer(func, STRING_TAG);
}

/**
 * `(string->symbol s)`: a symbol of the text a string holds, sharing its block.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitStringToSymbol(func, args) {
  if (args.length !== 1) throw new LispError('compile: string->symbol: expected one argument');
  emitExpr(func, at(args, 0));
  const text = func.temp();
  func.set(text);
  emitStringCheck(func, text, 'string->symbol');
  func.get(text);
  untagPointer(func);
  tagPointer(func, SYMBOL_TAG);
}

/**
 * `(char? x)`: whether the value carries the character tag.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitCharP(func, args) {
  if (args.length !== 1) throw new LispError('compile: char?: expected one argument');
  emitExpr(func, at(args, 0));
  emitTagged(func, CHAR_TAG);
  emitBoolean(func);
}

/**
 * `(number? x)`: whether the value is a number and not one of the five tagged
 * payloads. The tags are the five most significant 16-bit words from `#f` up, so
 * a tagged value's word minus `#f`'s is 0 to 4 and a number's wraps high — a
 * NaN a fold makes carries `0x7ff8` and is a number, as the evaluator counts it.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitNumberP(func, args) {
  if (args.length !== 1) throw new LispError('compile: number?: expected one argument');
  emitExpr(func, at(args, 0));
  func.op(OP.i64_reinterpret_f64);
  func.code.push(OP.i64_const, ...sleb(TAG_MASK));
  func.op(OP.i64_and);
  func.code.push(OP.i64_const, ...sleb(48n));
  func.op(OP.i64_shr_u);
  func.code.push(OP.i64_const, ...sleb(FALSE_TAG_WORD));
  func.op(OP.i64_sub);
  func.code.push(OP.i64_const, ...sleb(7n));
  func.op(OP.i64_lt_u);
  func.op(OP.i32_eqz);
  emitBoolean(func);
}

/**
 * `(integer? x)`: whether the value is a number with nothing after its point.
 * A value minus its own truncation is zero only for a whole, finite number: an
 * infinity and a NaN both answer a NaN, which is not zero.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitIntegerP(func, args) {
  if (args.length !== 1) throw new LispError('compile: integer?: expected one argument');
  emitExpr(func, at(args, 0));
  const value = func.temp();
  func.set(value);
  func.get(value);
  func.get(value);
  func.op(OP.f64_trunc);
  func.op(OP.f64_sub);
  func.number(0);
  func.op(OP.f64_eq);
  emitBoolean(func);
}

/**
 * `(boolean? x)`: whether the value is `#t` or `#f`, by its bits.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitBooleanP(func, args) {
  if (args.length !== 1) throw new LispError('compile: boolean?: expected one argument');
  emitExpr(func, at(args, 0));
  func.op(OP.i64_reinterpret_f64);
  const bits = func.temp(I64);
  func.set(bits);
  func.get(bits);
  func.code.push(OP.i64_const, ...sleb(TRUE_BITS));
  func.op(OP.i64_eq);
  func.get(bits);
  func.code.push(OP.i64_const, ...sleb(FALSE_BITS));
  func.op(OP.i64_eq);
  func.op(OP.i32_or);
  emitBoolean(func);
}

/**
 * `(char=? a b)`: whether two characters are the same code point. The evaluator
 * compares their values; a character is its code point, so the bits say it.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitCharEq(func, args) {
  if (args.length !== 2) throw new LispError('compile: char=?: expected two arguments');
  emitExpr(func, at(args, 0));
  const first = func.temp();
  func.set(first);
  emitCharCheck(func, first, 'char=?');
  emitExpr(func, at(args, 1));
  const second = func.temp();
  func.set(second);
  emitCharCheck(func, second, 'char=?');
  func.get(first);
  func.op(OP.i64_reinterpret_f64);
  func.get(second);
  func.op(OP.i64_reinterpret_f64);
  func.op(OP.i64_eq);
  emitBoolean(func);
}

/**
 * `(char->integer c)`: the code point a character holds.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitCharToInteger(func, args) {
  if (args.length !== 1) throw new LispError('compile: char->integer: expected one argument');
  emitExpr(func, at(args, 0));
  const character = func.temp();
  func.set(character);
  emitCharCheck(func, character, 'char->integer');
  func.get(character);
  func.op(OP.i64_reinterpret_f64);
  func.code.push(OP.i64_const, ...sleb(ADDRESS_MASK));
  func.op(OP.i64_and);
  func.op(OP.i32_wrap_i64);
  func.op(OP.f64_convert_i32_u);
}

/**
 * `(integer->char n)`: a character of the code point `n`. A value that is not a
 * character code — a fraction, negative, past the last code point, a surrogate,
 * or not a number — fails with the message the evaluator gives, which a guard
 * catches.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitIntegerToChar(func, args) {
  if (args.length !== 1) throw new LispError('compile: integer->char: expected one argument');
  emitExpr(func, at(args, 0));
  const value = func.temp();
  func.set(value);
  // NaN, below zero, past the last code point, or a surrogate
  func.get(value);
  func.get(value);
  func.op(OP.f64_ne);
  func.get(value);
  func.number(0);
  func.op(OP.f64_lt);
  func.op(OP.i32_or);
  func.get(value);
  func.number(0x10ffff);
  func.op(OP.f64_gt);
  func.op(OP.i32_or);
  func.get(value);
  func.number(0xd800);
  func.op(OP.f64_ge);
  func.get(value);
  func.number(0xdfff);
  func.op(OP.f64_le);
  func.op(OP.i32_and);
  func.op(OP.i32_or);
  func.get(value);
  func.op(OP.f64_trunc);
  func.get(value);
  func.op(OP.f64_ne);
  func.op(OP.i32_or);
  func.op(OP.if);
  func.code.push(EMPTY_BLOCK);
  func.openLabel();
  emitFailParts(func, ['integer->char: not a character code: ', { value }]);
  emitFailureCheck(func);
  func.closeLabel();
  func.op(OP.end);
  func.get(value);
  func.op(OP.i32_trunc_f64_s);
  func.op(OP.i64_extend_i32_u);
  func.code.push(OP.i64_const, ...sleb(CHAR_TAG));
  func.op(OP.i64_or);
  func.op(OP.f64_reinterpret_i64);
}

/**
 * `(string-ref s n)`: the character at position `n`. A position that is not in
 * the string fails with a message a guard catches.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitStringRef(func, args) {
  if (args.length !== 2) throw new LispError('compile: string-ref: expected two arguments');
  emitExpr(func, at(args, 0));
  const text = func.temp();
  func.set(text);
  emitExpr(func, at(args, 1));
  const index = func.temp();
  func.set(index);
  // The string, then the number, then the place in it, as the evaluator does.
  emitStringCheck(func, text, 'string-ref');
  emitNumberCheck(func, index, 'string-ref');
  emitIndexCheck(func, index, 'string-ref');
  func.get(index);
  func.op(OP.i32_trunc_f64_s);
  const position = func.temp(I32);
  func.set(position);
  func.get(position);
  func.get(text);
  untagPointer(func);
  func.call(helperIndex('stringLength'));
  func.op(OP.i32_ge_u);
  func.op(OP.if);
  func.code.push(EMPTY_BLOCK);
  func.openLabel();
  emitFailParts(func, ['string-ref: index ', { value: index }, ' out of range']);
  emitFailureCheck(func);
  func.closeLabel();
  func.op(OP.end);
  func.get(text);
  untagPointer(func);
  func.get(position);
  func.get(position);
  func.i32(1);
  func.op(OP.i32_add);
  func.call(helperIndex('stringSub'));
  func.call(helperIndex('utf8First'));
  func.op(OP.i64_extend_i32_u);
  func.code.push(OP.i64_const, ...sleb(CHAR_TAG));
  func.op(OP.i64_or);
  func.op(OP.f64_reinterpret_i64);
}

/**
 * `(string c ...)`: a string of the characters, encoded as UTF-8. Each one is
 * written to the scratch area and copied into a block, and the blocks are
 * joined, so no temporary of an unknown size is needed.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitString(func, args) {
  if (args.length === 0) {
    func.bits(STRING_TAG | BigInt(literalAddress('')));
    return;
  }
  const out = func.temp(I32);
  func.i32(literalAddress(''));
  func.set(out);
  for (const arg of args) {
    emitExpr(func, arg);
    const character = func.temp();
    func.set(character);
    // Each argument in turn, as the evaluator maps over them.
    emitCharCheck(func, character, 'string');
    func.i32(0);
    func.get(character);
    func.op(OP.i64_reinterpret_f64);
    func.code.push(OP.i64_const, ...sleb(ADDRESS_MASK));
    func.op(OP.i64_and);
    func.op(OP.i32_wrap_i64);
    func.i32(0);
    func.call(helperIndex('utf8Put'));
    func.call(helperIndex('stringNew'));
    const piece = func.temp(I32);
    func.set(piece);
    func.get(out);
    func.get(piece);
    func.call(helperIndex('stringConcat'));
    func.set(out);
  }
  func.get(out);
  tagPointer(func, STRING_TAG);
}

/**
 * `(string-upcase s)` and `(string-downcase s)`: the same text with its ASCII
 * letters in the other case. A letter outside ASCII is left as it is, because
 * the module has no table of case pairs.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @param {string} who the primitive's name, for the message
 * @param {boolean} upper true for uppercase, false for lowercase
 * @returns {void}
 */
function emitCaseMap(func, args, who, upper) {
  if (args.length !== 1) throw new LispError(`compile: ${who}: expected one argument`);
  emitExpr(func, at(args, 0));
  const text = func.temp();
  func.set(text);
  emitStringCheck(func, text, who);
  func.get(text);
  untagPointer(func);
  func.i32(upper ? 1 : 0);
  func.call(helperIndex('stringMapCase'));
  tagPointer(func, STRING_TAG);
}

/**
 * `(string-join list separator?)`: the list's strings, in order, between the
 * separator, which is the empty string when it is not given.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitStringJoin(func, args) {
  if (args.length < 1 || args.length > 2) {
    throw new LispError('compile: string-join: expected one or two arguments');
  }
  emitExpr(func, at(args, 0));
  const parts = func.temp();
  func.set(parts);
  emitListCheck(func, parts, 'string-join');
  const separator = func.temp(I32);
  if (args.length === 2) {
    emitExpr(func, at(args, 1));
    const value = func.temp();
    func.set(value);
    emitStringCheck(func, value, 'string-join');
    func.get(value);
    untagPointer(func);
    func.set(separator);
  } else {
    func.i32(literalAddress(''));
    func.set(separator);
  }
  // Every item in turn, as the evaluator checks them before it joins.
  const item = func.temp();
  emitListWalkLocal(func, parts, item, () => emitStringCheck(func, item, 'string-join'));
  func.get(parts);
  func.get(separator);
  func.call(helperIndex('stringJoin'));
  tagPointer(func, STRING_TAG);
}

/**
 * `(string-split text separator?)`: the pieces as a list. With no separator the
 * text is cut on runs of whitespace and no empty piece is kept; a separator that
 * is a character is the text of that character; an empty separator cuts between
 * characters, as the evaluator's `split` does.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitStringSplit(func, args) {
  if (args.length < 1 || args.length > 2) {
    throw new LispError('compile: string-split: expected one or two arguments');
  }
  emitExpr(func, at(args, 0));
  const text = func.temp();
  func.set(text);
  emitStringCheck(func, text, 'string-split');
  const separator = func.temp(I32);
  /** @type {number} */
  let mode = -1;
  if (args.length === 1) {
    func.i32(literalAddress(''));
    func.set(separator);
    mode = 1;
  } else {
    emitExpr(func, at(args, 1));
    const value = func.temp();
    func.set(value);
    // A character is the text of one code point.
    func.get(value);
    emitTagged(func, CHAR_TAG);
    func.op(OP.if);
    func.code.push(EMPTY_BLOCK);
    func.openLabel();
    func.i32(0);
    func.get(value);
    func.op(OP.i64_reinterpret_f64);
    func.code.push(OP.i64_const, ...sleb(ADDRESS_MASK));
    func.op(OP.i64_and);
    func.op(OP.i32_wrap_i64);
    func.i32(0);
    func.call(helperIndex('utf8Put'));
    func.call(helperIndex('stringNew'));
    tagPointer(func, STRING_TAG);
    func.set(value);
    func.closeLabel();
    func.op(OP.end);
    func.get(value);
    emitTagged(func, CHAR_TAG);
    func.op(OP.i32_eqz);
    func.op(OP.if);
    func.code.push(EMPTY_BLOCK);
    func.openLabel();
    emitStringCheck(func, value, 'string-split');
    func.closeLabel();
    func.op(OP.end);
    func.get(value);
    untagPointer(func);
    func.set(separator);
  }
  func.get(text);
  untagPointer(func);
  func.get(separator);
  if (mode === -1) {
    // An empty separator cuts between characters, as `split` does.
    func.i32(2);
    func.i32(0);
    func.get(separator);
    func.op(OP.i32_load);
    func.code.push(0, 0);
    func.op(OP.i32_eqz);
    func.op(OP.select);
  } else {
    func.i32(mode);
  }
  func.call(helperIndex('stringSplit'));
}

/**
 * `(number->string n)`: the number as the text `String` gives it. The host's
 * printer writes it into the scratch area, and the two infinities, which the
 * printer writes `+inf.0` and `-inf.0`, are spelled out by their own names.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitNumberToString(func, args) {
  if (args.length !== 1) throw new LispError('compile: number->string: expected one argument');
  emitExpr(func, at(args, 0));
  const value = func.temp();
  func.set(value);
  emitNumberCheck(func, value, 'number->string');
  func.bits(STRING_TAG | BigInt(literalAddress('Infinity')));
  func.bits(STRING_TAG | BigInt(literalAddress('-Infinity')));
  // The printed text, which `select` drops when the number is an infinity.
  func.i32(FORMAT_SCRATCH);
  func.i32(SYSCALL.format_value);
  func.get(value);
  func.op(OP.i64_reinterpret_f64);
  func.code.push(OP.i64_const, ...sleb(ADDRESS_MASK));
  func.op(OP.i64_and);
  func.op(OP.i32_wrap_i64);
  func.get(value);
  func.op(OP.i64_reinterpret_f64);
  func.i64(32);
  func.op(OP.i64_shr_u);
  func.op(OP.i32_wrap_i64);
  func.i32(0);
  func.i32(FORMAT_SCRATCH);
  func.call(SYSCALL_INDEX);
  func.call(helperIndex('stringNew'));
  tagPointer(func, STRING_TAG);
  func.get(value);
  func.bits(NEGATIVE_INFINITY_BITS);
  func.op(OP.f64_eq);
  func.op(OP.select);
  func.get(value);
  func.bits(POSITIVE_INFINITY_BITS);
  func.op(OP.f64_eq);
  func.op(OP.select);
}

/**
 * `(string->number s)`: the number the text names, or `#f` when it names none.
 * The text is trimmed, and an empty one, an infinity and anything the parser
 * cannot read are `#f`. A `0x`, `0b` or `0o` prefix reads the digits in that
 * radix, as `Number` reads them, and takes no sign.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitStringToNumber(func, args) {
  if (args.length !== 1) throw new LispError('compile: string->number: expected one argument');
  emitExpr(func, at(args, 0));
  const text = func.temp();
  func.set(text);
  emitStringCheck(func, text, 'string->number');
  func.get(text);
  untagPointer(func);
  func.call(helperIndex('numberParse'));
  const value = func.temp();
  func.set(value);
  // A NaN, or an infinity, is not a number this answers.
  func.get(value);
  func.bits(FALSE_BITS);
  func.get(value);
  func.get(value);
  func.op(OP.f64_sub);
  func.number(0);
  func.op(OP.f64_eq);
  func.op(OP.select);
}

/**
 * `(eq? a b)`: whether the two values are the same — two strings by their
 * text, as the evaluator compares JavaScript strings, and everything else by
 * its bits. Two empty lists made apart are two values, and one held in two
 * names is one value, which its counter bit pattern says.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitEq(func, args) {
  if (args.length !== 2) throw new LispError('compile: eq?: expected two arguments');
  emitExpr(func, at(args, 0));
  const left = func.temp();
  func.set(left);
  emitExpr(func, at(args, 1));
  const right = func.temp();
  func.set(right);
  // Two strings, or two symbols, compare by their text; anything else by its
  // bits. A symbol's payload is its name's block, so the same helper reads both.
  func.get(left);
  emitTagged(func, STRING_TAG);
  func.get(right);
  emitTagged(func, STRING_TAG);
  func.op(OP.i32_and);
  func.get(left);
  emitTagged(func, SYMBOL_TAG);
  func.get(right);
  emitTagged(func, SYMBOL_TAG);
  func.op(OP.i32_and);
  func.op(OP.i32_or);
  func.op(OP.if);
  func.code.push(I32);
  func.get(left);
  untagPointer(func);
  func.get(right);
  untagPointer(func);
  func.call(helperIndex('stringEq'));
  func.op(OP.else);
  func.get(left);
  func.op(OP.i64_reinterpret_f64);
  func.get(right);
  func.op(OP.i64_reinterpret_f64);
  func.op(OP.i64_eq);
  func.op(OP.end);
  emitBoolean(func);
}

/**
 * `(cons a b)`: a new cell.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitCons(func, args) {
  if (args.length !== 2) throw new LispError('compile: cons: expected two arguments');
  emitExpr(func, at(args, 0));
  const first = func.temp();
  func.set(first);
  emitExpr(func, at(args, 1));
  const rest = func.temp();
  func.set(rest);
  // The rest of a cell is a list, as the evaluator's `cons` takes it.
  emitListCheck(func, rest, 'cons');
  func.get(first);
  func.get(rest);
  func.call(helperIndex('consNew'));
  tagPointer(func, CONS_TAG);
}

/**
 * `(car p)`: the first value of a pair.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitCar(func, args) {
  if (args.length !== 1) throw new LispError('compile: car: expected one argument');
  emitExpr(func, at(args, 0));
  const value = func.temp();
  func.set(value);
  emitPairCheck(func, value, 'car');
  func.get(value);
  untagPointer(func);
  func.op(OP.f64_load);
  func.code.push(0, 0);
}

/**
 * `(cdr p)`: the rest of a pair.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitCdr(func, args) {
  if (args.length !== 1) throw new LispError('compile: cdr: expected one argument');
  emitExpr(func, at(args, 0));
  const value = func.temp();
  func.set(value);
  emitPairCheck(func, value, 'cdr');
  func.get(value);
  untagPointer(func);
  func.op(OP.f64_load);
  func.code.push(0, 8);
  // The evaluator's `cdr` copies the array, so the empty rest is a new list.
  const rest = func.temp();
  func.set(rest);
  func.get(rest);
  emitIsEmpty(func);
  func.op(OP.if);
  func.code.push(F64);
  emitNewEmpty(func);
  func.op(OP.else);
  func.get(rest);
  func.op(OP.end);
}

/**
 * `(list a b ...)`: a list of the arguments, built from the last one back.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitList(func, args) {
  emitConsChain(func, args, emitExpr);
}

/**
 * `(equal? a b)`: whether two values are the same, down to the elements of a
 * list, as the evaluator compares them.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitEqual(func, args) {
  if (args.length !== 2) throw new LispError('compile: equal?: expected two arguments');
  const [a = 0, b = 0] = emitArgTemps(func, args);
  func.get(a);
  func.get(b);
  func.call(helperIndex('equalIs'));
  emitBoolean(func);
}

/**
 * `(cadr p)`: the second item of a list, as the evaluator takes it.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitCadr(func, args) {
  if (args.length !== 1) throw new LispError('compile: cadr: expected one argument');
  emitExpr(func, at(args, 0));
  const list = func.temp();
  func.set(list);
  emitListCheck(func, list, 'cadr');
  // The first cell is the head that `cdr` drops, and the rest must have one.
  func.get(list);
  emitIsEmpty(func);
  emitFailWhen(func, ['cadr: list too short']);
  const rest = func.temp();
  func.get(list);
  untagPointer(func);
  func.op(OP.f64_load);
  func.code.push(0, 8);
  func.set(rest);
  func.get(rest);
  emitIsEmpty(func);
  emitFailWhen(func, ['cadr: list too short']);
  func.get(rest);
  untagPointer(func);
  func.op(OP.f64_load);
  func.code.push(0, 0);
}

/**
 * `(caddr p)`: the third item of a list, as the evaluator takes it.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitCaddr(func, args) {
  if (args.length !== 1) throw new LispError('compile: caddr: expected one argument');
  emitExpr(func, at(args, 0));
  const list = func.temp();
  func.set(list);
  emitListCheck(func, list, 'caddr');
  // Each rest must hold a cell, or the list is too short.
  const second = func.temp();
  func.get(list);
  emitIsEmpty(func);
  emitFailWhen(func, ['caddr: list too short']);
  func.get(list);
  untagPointer(func);
  func.op(OP.f64_load);
  func.code.push(0, 8);
  func.set(second);
  const third = func.temp();
  func.get(second);
  emitIsEmpty(func);
  emitFailWhen(func, ['caddr: list too short']);
  func.get(second);
  untagPointer(func);
  func.op(OP.f64_load);
  func.code.push(0, 8);
  func.set(third);
  func.get(third);
  emitIsEmpty(func);
  emitFailWhen(func, ['caddr: list too short']);
  func.get(third);
  untagPointer(func);
  func.op(OP.f64_load);
  func.code.push(0, 0);
}

/**
 * `(member item list)`: the list from its first item that `equal?` matches, or
 * `#f`, as the evaluator answers it.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitMember(func, args) {
  if (args.length !== 2) throw new LispError('compile: member: expected two arguments');
  const [item = 0, list = 0] = emitArgTemps(func, args);
  emitListCheck(func, list, 'member');
  const cell = func.temp();
  func.get(list);
  func.set(cell);
  const found = func.temp();
  func.bits(FALSE_BITS);
  func.set(found);
  const hit = func.temp(I32);

  const exit = func.openLabel();
  func.op(OP.block);
  func.code.push(EMPTY_BLOCK);
  const again = func.openLabel();
  func.op(OP.loop);
  func.code.push(EMPTY_BLOCK);

  const stop = () => func.code.push(OP.br_if, ...uleb(func.labels.length - 1 - exit));
  func.get(cell);
  emitIsEmpty(func);
  stop();
  // The head against the item: keep this cell when they match, and stop.
  func.get(cell);
  untagPointer(func);
  func.op(OP.f64_load);
  func.code.push(0, 0);
  func.get(item);
  func.call(helperIndex('equalIs'));
  func.set(hit);
  func.get(cell);
  func.get(found);
  func.get(hit);
  func.op(OP.select);
  func.set(found);
  func.get(hit);
  stop();

  func.get(cell);
  untagPointer(func);
  func.op(OP.f64_load);
  func.code.push(0, 8);
  func.set(cell);
  func.branch(again);

  func.closeLabel();
  func.op(OP.end);
  func.closeLabel();
  func.op(OP.end);
  func.get(found);
}

/**
 * Build a list from its items, last first, with `emitItem` leaving each one on
 * the stack.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} items the items, in list order
 * @param {(func: Func, item: LispValue) => void} emitItem how to leave one item
 * @returns {void}
 */
function emitConsChain(func, items, emitItem) {
  // Every item is read first, in the order it is written, as the evaluator reads
  // them, so a `display` or a `set!` in one happens before the next.
  /** @type {(number | undefined)[]} */
  const values = [];
  for (const item of items) {
    if (item === undefined) {
      values.push(undefined);
      continue;
    }
    emitItem(func, item);
    const value = func.temp();
    func.set(value);
    values.push(value);
  }
  const acc = func.temp();
  emitNewEmpty(func);
  func.set(acc);
  for (let index = values.length - 1; index >= 0; index -= 1) {
    const value = values[index];
    if (value === undefined) continue;
    func.get(value);
    func.get(acc);
    func.call(helperIndex('consNew'));
    tagPointer(func, CONS_TAG);
    func.set(acc);
  }
  func.get(acc);
}

/**
 * `(null? x)`: whether the value is the empty list.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitNullP(func, args) {
  if (args.length !== 1) throw new LispError('compile: null?: expected one argument');
  emitExpr(func, at(args, 0));
  emitIsEmpty(func);
  emitBoolean(func);
}

/**
 * `(pair? x)`: whether the value carries the pair tag.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitPairP(func, args) {
  if (args.length !== 1) throw new LispError('compile: pair?: expected one argument');
  emitExpr(func, at(args, 0));
  emitTagged(func, CONS_TAG);
  emitBoolean(func);
}

/**
 * `(list? x)`: whether the value is a proper list.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitListP(func, args) {
  if (args.length !== 1) throw new LispError('compile: list?: expected one argument');
  emitExpr(func, at(args, 0));
  func.call(helperIndex('listIs'));
  emitBoolean(func);
}

/**
 * `(length l)`: how many cells the list has.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitLength(func, args) {
  if (args.length !== 1) throw new LispError('compile: length: expected one argument');
  emitExpr(func, at(args, 0));
  const list = func.temp();
  func.set(list);
  emitListCheck(func, list, 'length');
  func.get(list);
  func.call(helperIndex('listLength'));
  func.op(OP.f64_convert_i32_s);
}

/**
 * `(append a b ...)`: the lists joined, copying all but the last.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitAppend(func, args) {
  if (args.length === 0) {
    emitNewEmpty(func);
    return;
  }
  emitExpr(func, at(args, 0));
  const out = func.temp();
  func.set(out);
  // Each argument in turn, as the evaluator checks them.
  emitListCheck(func, out, 'append');
  for (const arg of args.slice(1)) {
    emitExpr(func, arg);
    const next = func.temp();
    func.set(next);
    emitListCheck(func, next, 'append');
    func.get(out);
    func.get(next);
    func.call(helperIndex('listAppend'));
    func.set(out);
  }
  func.get(out);
}

/**
 * `(reverse l)`: the same values in the other order.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitReverse(func, args) {
  if (args.length !== 1) throw new LispError('compile: reverse: expected one argument');
  emitExpr(func, at(args, 0));
  const list = func.temp();
  func.set(list);
  emitListCheck(func, list, 'reverse');
  func.get(list);
  func.call(helperIndex('listReverse'));
}

/**
 * `(list-ref l n)`: the nth value of a list.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitListRef(func, args) {
  if (args.length !== 2) throw new LispError('compile: list-ref: expected two arguments');
  emitExpr(func, at(args, 0));
  const list = func.temp();
  func.set(list);
  emitExpr(func, at(args, 1));
  const index = func.temp();
  func.set(index);
  // The list, then the number, then the place in the list: the evaluator checks
  // them in that order and names the value that failed.
  emitListCheck(func, list, 'list-ref');
  emitNumberCheck(func, index, 'list-ref');
  emitIndexCheck(func, index, 'list-ref');
  func.get(list);
  func.get(index);
  func.op(OP.i32_trunc_f64_s);
  func.call(helperIndex('listRef'));
  emitFailureCheck(func);
}

/**
 * `(display x)`: the value's display form at the console and a newline, as the
 * evaluator's output does, and the empty list as the answer.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitDisplay(func, args) {
  if (args.length !== 1) throw new LispError('compile: display: expected one argument');
  emitExpr(func, at(args, 0));
  emitPrint(func, 0);
  emitNewEmpty(func);
}

/**
 * `(echo x)`: the same line, and `#t` as the answer, as the library's `echo`
 * answers a write that worked.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitEcho(func, args) {
  if (args.length !== 1) throw new LispError('compile: echo: expected one argument');
  emitExpr(func, at(args, 0));
  emitPrint(func, 0);
  func.bits(TRUE_BITS);
}

/**
 * `(write x)`: the value's written form at the console and a newline, as the
 * evaluator's `write` prints it — a string keeps its quotes — and the empty list
 * as the answer.
 *
 * The shell binds `write` to the file call, so a compiled program's `write` is
 * the base environment's printer, not the prompt's two-argument file write.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitWrite(func, args) {
  if (args.length !== 1) throw new LispError('compile: write: expected one argument');
  emitExpr(func, at(args, 0));
  emitPrint(func, 1);
  emitNewEmpty(func);
}

/**
 * `(newline)`: an empty line, as the evaluator's `newline` prints, and the empty
 * list as the answer.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitNewline(func, args) {
  if (args.length !== 0) throw new LispError('compile: newline: expected no arguments');
  writeText(func, '\n');
  emitNewEmpty(func);
}

/**
 * `(error a b ...)`: a failure whose message is the display text of each
 * argument with a space between two, which the nearest guard catches, as the
 * evaluator joins them, so `(error "x" 2)` reports `x 2`. The operands are
 * read left to right first, then their text joins, so an operand that prints
 * does so before the message is built.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitError(func, args) {
  if (args.length === 0) {
    throw new LispError('compile: error: expected 1..n arguments, got 0');
  }
  const operands = emitArgTemps(func, args);
  /** @type {FailPart[]} */
  const parts = [];
  for (const [index, operand] of operands.entries()) {
    if (index > 0) parts.push(' ');
    parts.push({ value: operand, mode: 0 });
  }
  emitFailParts(func, parts);
  emitFailureCheck(func);
  func.bits(EMPTY_BITS);
}

/**
 * `(error-object-message e)`: the message a guard bound. The compiler's guard
 * binds the message itself, so this is the identity.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitErrorMessage(func, args) {
  if (args.length !== 1) throw new LispError('compile: error-object-message: expected one argument');
  emitExpr(func, at(args, 0));
}

/**
 * The name a `for-each` item is bound to while the procedure reads it. The
 * reader cannot produce it, and it lives in a scope of its own, so no program
 * name shadows it or is shadowed by it.
 */
const FOR_EACH_ITEM = 'for-each item';

/** The second value a two-argument primitive sees during a sort, unshadowable. */
const SORT_ITEM = 'sort item';

/**
 * The procedure operand of `for-each`, `map` and `filter`, which all take a
 * procedure and one list.
 *
 * @param {LispValue[]} args the operands
 * @param {string} who the form's name, for the error
 * @returns {LispValue} the procedure as written
 * @throws {LispError} when there are not two operands
 */
function procedureOperand(args, who) {
  if (args.length !== 2) throw new LispError(`compile: ${who}: expected a procedure and a list`);
  return at(args, 0);
}

/**
 * The procedure `for-each`, `map` or `filter` calls for one item, as the code
 * that calls it, with the item in `item` and the answer on the stack.
 *
 * The compiler has no procedure value, so the form is one of the three things it
 * can call for one value: a top-level procedure of one argument, whose body is a
 * function in the module; a `lambda` of one parameter, whose body is emitted
 * here; or a one-argument primitive, whose emitter is handed the item. No
 * iteration calls a procedure the compiler does not know.
 *
 * @param {Func} func the body being built
 * @param {LispValue} callee the procedure as written
 * @param {number} item the local the item is in
 * @param {string} who the form's name, for the errors
 * @returns {(inner: Func) => void} the code one item runs, with the item on the
 *   stack and its answer left there
 * @throws {LispError} when the procedure is not one the compiler can call
 */
function procedureFor(func, callee, item, who) {
  const isLambda = Array.isArray(callee) && headName(callee) === 'lambda';
  // A procedure value: a local, or a form that answers one, called through the
  // dispatch for each item.
  if (
    !isLambda &&
    (!(callee instanceof LSymbol) ||
      func.local(callee.name) !== undefined ||
      isProcedureValue(callee.name))
  ) {
    emitExpr(func, callee);
    const procedure = func.temp();
    func.set(procedure);
    emitProcedureCheck(func, procedure);
    const vector = func.temp(I32);
    return (inner) => {
      inner.i32(16);
      inner.call(helperIndex('alloc'));
      inner.set(vector);
      inner.get(vector);
      inner.get(item);
      inner.op(OP.f64_store);
      inner.code.push(0, 0);
      inner.get(procedure);
      untagPointer(inner);
      inner.i32(1);
      inner.get(vector);
      inner.call(dispatchIndex);
      emitFailureCheck(inner);
    };
  }
  if (isLambda) {
    const params = paramsOf(at(callee, 1), who);
    if (params.length !== 1) {
      throw new LispError(`compile: ${who}: the procedure takes ${params.length} arguments, and it must take 1`);
    }
    const parameter = params[0] ?? 'x';
    const body = callee.slice(2);
    return (inner) => {
      inner.set(item);
      inner.open();
      inner.scopes[inner.scopes.length - 1]?.set(parameter, item);
      emitBody(inner, body);
      inner.close();
    };
  }
  if (callee instanceof LSymbol) {
    const name = callee.name;
    if (func.local(name) !== undefined || func.loop(name)) refuse(`${who} of the local ${name}`);
    if (SPECIALS.has(name)) refuse(`${who} of the form ${name}`);
    const definition = definitions.get(name);
    if (definition) {
      if (definition.slot !== undefined) {
        throw new LispError(`compile: ${name} is a value, and only a procedure is called`);
      }
      if (definition.arity !== 1) {
        throw new LispError(`compile: ${name} takes ${definition.arity} arguments and is used as a procedure`);
      }
      return (inner) => {
        inner.call(definition.index);
        emitFailureCheck(inner);
      };
    }
    const primitive = PRIMITIVES.get(name);
    if (!primitive) throw new LispError(`compile: unbound variable: ${name}`);
    // The item is in a local, so the emitter that compiles `(display x)`
    // compiles one item, with the same detail the evaluator's call has.
    return (inner) => {
      inner.set(item);
      inner.open();
      inner.scopes[inner.scopes.length - 1]?.set(FOR_EACH_ITEM, item);
      primitive(inner, [new LSymbol(FOR_EACH_ITEM)]);
      inner.close();
    };
  }
  return refuse(`${who} of ${repr(callee)}`);
}

/**
 * The two-argument procedure `sort` and `fold` call, as the code that takes the
 * two locals pushed. A definition of two arguments, a `lambda` of two, or a
 * two-argument primitive are the three the compiler can call.
 *
 * @param {Func} func the body being built
 * @param {LispValue} callee the procedure as written
 * @param {number} a the local of the first item
 * @param {number} b the local of the second item
 * @param {string} who the form's name, for the errors
 * @returns {(inner: Func) => void} the code that takes the two pushed items and
 *   leaves the answer
 * @throws {LispError} when the procedure is not one the compiler can call
 */
function binaryProcedureFor(func, callee, a, b, who) {
  const isLambda = Array.isArray(callee) && headName(callee) === 'lambda';
  // A procedure value: a local, or a form that answers one.
  if (
    !isLambda &&
    (!(callee instanceof LSymbol) ||
      func.local(callee.name) !== undefined ||
      isProcedureValue(callee.name))
  ) {
    emitExpr(func, callee);
    const procedure = func.temp();
    func.set(procedure);
    emitProcedureCheck(func, procedure);
    const vector = func.temp(I32);
    return (inner) => {
      inner.set(b);
      inner.set(a);
      inner.i32(24);
      inner.call(helperIndex('alloc'));
      inner.set(vector);
      inner.get(vector);
      inner.get(a);
      inner.op(OP.f64_store);
      inner.code.push(0, 0);
      inner.get(vector);
      inner.get(b);
      inner.op(OP.f64_store);
      inner.code.push(0, 8);
      inner.get(procedure);
      untagPointer(inner);
      inner.i32(2);
      inner.get(vector);
      inner.call(dispatchIndex);
      emitFailureCheck(inner);
    };
  }
  if (isLambda) {
    const params = paramsOf(at(callee, 1), who);
    if (params.length !== 2) {
      throw new LispError(`compile: ${who}: the procedure takes ${params.length} arguments, and it must take 2`);
    }
    const first = params[0] ?? 'a';
    const second = params[1] ?? 'b';
    const body = callee.slice(2);
    return (inner) => {
      inner.set(b);
      inner.set(a);
      inner.open();
      const scope = inner.scopes[inner.scopes.length - 1];
      scope?.set(first, a);
      scope?.set(second, b);
      emitBody(inner, body);
      inner.close();
    };
  }
  if (callee instanceof LSymbol) {
    const name = callee.name;
    if (func.local(name) !== undefined || func.loop(name)) refuse(`${who} of the local ${name}`);
    if (SPECIALS.has(name)) refuse(`${who} of the form ${name}`);
    const definition = definitions.get(name);
    if (definition) {
      if (definition.slot !== undefined) {
        throw new LispError(`compile: ${name} is a value, and only a procedure is called`);
      }
      if (definition.arity !== 2) {
        throw new LispError(`compile: ${name} takes ${definition.arity} arguments and is used as a procedure`);
      }
      return (inner) => {
        inner.set(b);
        inner.set(a);
        inner.get(a);
        inner.get(b);
        inner.call(definition.index);
        emitFailureCheck(inner);
      };
    }
    const primitive = PRIMITIVES.get(name);
    if (!primitive) throw new LispError(`compile: unbound variable: ${name}`);
    return (inner) => {
      inner.set(b);
      inner.set(a);
      inner.open();
      const scope = inner.scopes[inner.scopes.length - 1];
      scope?.set(FOR_EACH_ITEM, a);
      scope?.set(SORT_ITEM, b);
      primitive(inner, [new LSymbol(FOR_EACH_ITEM), new LSymbol(SORT_ITEM)]);
      inner.close();
    };
  }
  return refuse(`${who} of ${repr(callee)}`);
}

/**
 * `(find proc list)`, `(any proc list)` and `(every proc list)`: the walk they
 * share, which stops at the first item that decides the answer.
 *
 * `find` answers that item, `any` answers `#t` for it and `every` answers `#f`
 * for the first item the procedure refuses, as the evaluator does.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @param {'find' | 'any' | 'every'} who which of the three this is
 * @returns {void}
 */
function emitSearch(func, args, who) {
  if (args.length !== 2) throw new LispError(`compile: ${who}: expected a procedure and a list`);
  const callee = at(args, 0);
  emitExpr(func, at(args, 1));
  const source = func.temp();
  func.set(source);
  emitListCheck(func, source, who);
  const cell = func.temp();
  const item = func.temp();
  const answer = func.temp();
  const hit = func.temp(I32);
  func.get(source);
  func.set(cell);
  func.bits(who === 'every' ? TRUE_BITS : FALSE_BITS);
  func.set(answer);
  const call = procedureFor(func, callee, item, who);

  const exit = func.openLabel();
  func.op(OP.block);
  func.code.push(EMPTY_BLOCK);
  const again = func.openLabel();
  func.op(OP.loop);
  func.code.push(EMPTY_BLOCK);
  const stop = () => func.code.push(OP.br_if, ...uleb(func.labels.length - 1 - exit));
  func.get(cell);
  emitIsEmpty(func);
  stop();
  func.get(cell);
  untagPointer(func);
  func.op(OP.f64_load);
  func.code.push(0, 0);
  func.set(item);
  func.get(item);
  call(func);
  emitTruth(func);
  func.set(hit);
  // The answer this item gives: the item itself, `#t`, or a refusal.
  if (who === 'find') {
    func.get(item);
    func.get(answer);
    func.get(hit);
    func.op(OP.select);
    func.set(answer);
    func.get(hit);
    stop();
  } else if (who === 'any') {
    func.bits(TRUE_BITS);
    func.get(answer);
    func.get(hit);
    func.op(OP.select);
    func.set(answer);
    func.get(hit);
    stop();
  } else {
    func.get(answer);
    func.bits(FALSE_BITS);
    func.get(hit);
    func.op(OP.select);
    func.set(answer);
    func.get(hit);
    func.op(OP.i32_eqz);
    stop();
  }

  func.get(cell);
  untagPointer(func);
  func.op(OP.f64_load);
  func.code.push(0, 8);
  func.set(cell);
  func.branch(again);

  func.closeLabel();
  func.op(OP.end);
  func.closeLabel();
  func.op(OP.end);
  func.get(answer);
}

/**
 * `(fold proc initial list)`: the procedure on each item and the answer so far,
 * left to right from the initial value, as the evaluator folds it.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitFold(func, args) {
  if (args.length !== 3) {
    throw new LispError('compile: fold: expected a procedure, an initial value and a list');
  }
  const callee = at(args, 0);
  emitExpr(func, at(args, 1));
  const acc = func.temp();
  func.set(acc);
  emitExpr(func, at(args, 2));
  const list = func.temp();
  func.set(list);
  emitListCheck(func, list, 'fold');
  const item = func.temp();
  const first = func.temp();
  const second = func.temp();
  const call = binaryProcedureFor(func, callee, first, second, 'fold');
  emitListWalkLocal(func, list, item, () => {
    func.get(item);
    func.set(first);
    func.get(acc);
    func.set(second);
    func.get(first);
    func.get(second);
    call(func);
    func.set(acc);
  });
  func.get(acc);
}

/**
 * `(delete item list)`: the items that are not `equal?` to the item, in order.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitDelete(func, args) {
  if (args.length !== 2) throw new LispError('compile: delete: expected two arguments');
  const [target = 0, list = 0] = emitArgTemps(func, args);
  emitListCheck(func, list, 'delete');
  const item = func.temp();
  const out = func.temp();
  func.bits(EMPTY_BITS);
  func.set(out);
  emitListWalkLocal(func, list, item, () => {
    func.get(item);
    func.get(target);
    func.call(helperIndex('equalIs'));
    func.op(OP.i32_eqz);
    func.op(OP.if);
    func.code.push(EMPTY_BLOCK);
    func.openLabel();
    func.get(item);
    func.get(out);
    func.call(helperIndex('consNew'));
    tagPointer(func, CONS_TAG);
    func.set(out);
    func.closeLabel();
    func.op(OP.end);
  });
  func.get(out);
  func.call(helperIndex('listReverse'));
}

/**
 * `(remove proc list)`: the items the procedure refuses, in order.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitRemove(func, args) {
  const callee = procedureOperand(args, 'remove');
  emitExpr(func, at(args, 1));
  const list = func.temp();
  func.set(list);
  emitListCheck(func, list, 'remove');
  const item = func.temp();
  const call = procedureFor(func, callee, item, 'remove');
  const out = func.temp();
  func.bits(EMPTY_BITS);
  func.set(out);
  emitListWalkLocal(func, list, item, () => {
    func.get(item);
    call(func);
    emitTruth(func);
    func.op(OP.i32_eqz);
    func.op(OP.if);
    func.code.push(EMPTY_BLOCK);
    func.openLabel();
    func.get(item);
    func.get(out);
    func.call(helperIndex('consNew'));
    tagPointer(func, CONS_TAG);
    func.set(out);
    func.closeLabel();
    func.op(OP.end);
  });
  func.get(out);
  func.call(helperIndex('listReverse'));
}

/**
 * `(iota end)`, `(iota start end)` or `(iota start end step)`: the numbers from
 * `start` while they are below `end`, as the evaluator counts them.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitIota(func, args) {
  if (args.length < 1 || args.length > 3) throw new LispError('compile: iota: expected one to three arguments');
  const temps = emitArgTemps(func, args);
  for (const temp of temps) emitNumberCheck(func, temp, 'iota');
  const start = func.temp();
  const end = func.temp();
  const step = func.temp();
  const value = func.temp();
  const out = func.temp();
  const count = func.temp(I32);
  if (temps.length === 1) {
    func.number(0);
    func.set(start);
    func.get(temps[0] ?? 0);
    func.set(end);
  } else {
    func.get(temps[0] ?? 0);
    func.set(start);
    func.get(temps[1] ?? 0);
    func.set(end);
  }
  if (temps.length === 3) {
    func.get(temps[2] ?? 0);
    func.set(step);
  } else {
    func.number(1);
    func.set(step);
  }
  func.get(step);
  func.number(0);
  func.op(OP.f64_eq);
  emitFailWhen(func, ['iota: step cannot be zero']);

  func.get(start);
  func.set(value);
  emitNewEmpty(func);
  func.set(out);
  func.i32(0);
  func.set(count);

  const exit = func.openLabel();
  func.op(OP.block);
  func.code.push(EMPTY_BLOCK);
  const again = func.openLabel();
  func.op(OP.loop);
  func.code.push(EMPTY_BLOCK);
  const stop = () => func.code.push(OP.br_if, ...uleb(func.labels.length - 1 - exit));
  // A step above zero counts up and one below it counts down: the two tests,
  // then the step, which `select` reads last.
  func.get(value);
  func.get(end);
  func.op(OP.f64_lt);
  func.get(value);
  func.get(end);
  func.op(OP.f64_gt);
  func.get(step);
  func.number(0);
  func.op(OP.f64_gt);
  func.op(OP.select);
  func.op(OP.i32_eqz);
  stop();
  func.get(count);
  func.i32(1_000_000);
  func.op(OP.i32_ge_u);
  emitFailWhen(func, ['iota: too many items']);
  func.get(value);
  func.get(out);
  func.call(helperIndex('consNew'));
  tagPointer(func, CONS_TAG);
  func.set(out);
  func.get(count);
  func.i32(1);
  func.op(OP.i32_add);
  func.set(count);
  func.get(value);
  func.get(step);
  func.op(OP.f64_add);
  func.set(value);
  func.branch(again);
  func.closeLabel();
  func.op(OP.end);
  func.closeLabel();
  func.op(OP.end);
  // The cells were built last first, so one reverse puts them in order.
  func.get(out);
  func.call(helperIndex('listReverse'));
}

/**
 * Walk a proper list, leaving each item in `item` and running `step` once for it.
 *
 * The walk follows the cons cells in the module's memory, so one item costs no
 * stack. A caller that names `who` checks the list first, as the evaluator does;
 * a walk of a splice has no name and keeps its own check.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitSort(func, args) {
  if (args.length !== 2) throw new LispError('compile: sort: expected two arguments');
  const callee = at(args, 1);
  emitExpr(func, at(args, 0));
  const source = func.temp();
  func.set(source);
  emitListCheck(func, source, 'sort');
  const item = func.temp();
  const cell = func.temp();
  const prefix = func.temp();
  const tail = func.temp();
  const out = func.temp();
  const argA = func.temp();
  const argB = func.temp();
  emitNewEmpty(func);
  func.set(out);
  const compare = binaryProcedureFor(func, callee, argA, argB, 'sort');
  emitListWalkLocal(func, source, item, () => {
    // The cells of the sorted list that come before this item are copied onto
    // `prefix`, in reverse, so the new list can carry the item after them.
    func.get(out);
    func.set(cell);
    emitNewEmpty(func);
    func.set(prefix);
    const exit = func.openLabel();
    func.op(OP.block);
    func.code.push(EMPTY_BLOCK);
    const again = func.openLabel();
    func.op(OP.loop);
    func.code.push(EMPTY_BLOCK);
    const stop = () => func.code.push(OP.br_if, ...uleb(func.labels.length - 1 - exit));
    func.get(cell);
    emitIsEmpty(func);
    stop();
    func.get(item);
    func.set(argA);
    func.get(cell);
    untagPointer(func);
    func.op(OP.f64_load);
    func.code.push(0, 0);
    func.set(argB);
    func.get(argA);
    func.get(argB);
    compare(func);
    emitTruth(func);
    stop();
    func.get(cell);
    untagPointer(func);
    func.op(OP.f64_load);
    func.code.push(0, 0);
    func.get(prefix);
    func.call(helperIndex('consNew'));
    tagPointer(func, CONS_TAG);
    func.set(prefix);
    func.get(cell);
    untagPointer(func);
    func.op(OP.f64_load);
    func.code.push(0, 8);
    func.set(cell);
    func.branch(again);
    func.closeLabel();
    func.op(OP.end);
    func.closeLabel();
    func.op(OP.end);
    // The item goes before the cells it stops at, and the prefix back in order.
    func.get(item);
    func.get(cell);
    func.call(helperIndex('consNew'));
    tagPointer(func, CONS_TAG);
    func.set(tail);
    const exitPrefix = func.openLabel();
    func.op(OP.block);
    func.code.push(EMPTY_BLOCK);
    const againPrefix = func.openLabel();
    func.op(OP.loop);
    func.code.push(EMPTY_BLOCK);
    const stopPrefix = () => func.code.push(OP.br_if, ...uleb(func.labels.length - 1 - exitPrefix));
    func.get(prefix);
    emitIsEmpty(func);
    stopPrefix();
    func.get(prefix);
    untagPointer(func);
    func.op(OP.f64_load);
    func.code.push(0, 0);
    func.get(tail);
    func.call(helperIndex('consNew'));
    tagPointer(func, CONS_TAG);
    func.set(tail);
    func.get(prefix);
    untagPointer(func);
    func.op(OP.f64_load);
    func.code.push(0, 8);
    func.set(prefix);
    func.branch(againPrefix);
    func.closeLabel();
    func.op(OP.end);
    func.closeLabel();
    func.op(OP.end);
    func.get(tail);
    func.set(out);
  });
  func.get(out);
}

/**
 * Walk a proper list, leaving each item in `item` and running `step` once for it.
 *
 * The walk follows the cons cells in the module's memory, so one item costs no
 * stack. A caller that names `who` checks the list first, as the evaluator does;
 * a walk of a splice has no name and keeps its own check.
 *
 * @param {Func} func the body being built
 * @param {LispValue} listForm the list as written
 * @param {number} item the local each item goes into
 * @param {() => void} step the code one item runs
 * @param {string} [who] the primitive's name, to check the list first
 * @returns {void}
 */
function emitListWalk(func, listForm, item, step, who) {
  emitExpr(func, listForm);
  const list = func.temp();
  func.set(list);
  if (who !== undefined) emitListCheck(func, list, who);
  emitListWalkLocal(func, list, item, step);
}

/**
 * Walk a proper list already in a local, leaving each item in `item` and running
 * `step` once for it. A splice has its list in a local, not in a form, so it
 * walks the value the same way.
 *
 * @param {Func} func the body being built
 * @param {number} list the local holding the list
 * @param {number} item the local each item goes into
 * @param {() => void} step the code one item runs
 * @returns {void}
 */
function emitListWalkLocal(func, list, item, step) {
  const cell = func.temp();
  func.get(list);
  func.set(cell);

  const exit = func.openLabel();
  func.op(OP.block);
  func.code.push(EMPTY_BLOCK);
  const again = func.openLabel();
  func.op(OP.loop);
  func.code.push(EMPTY_BLOCK);

  const stop = () => func.code.push(OP.br_if, ...uleb(func.labels.length - 1 - exit));
  func.get(cell);
  emitIsEmpty(func);
  stop();
  func.get(cell);
  emitTagged(func, CONS_TAG);
  func.op(OP.i32_eqz);
  stop();

  func.get(cell);
  untagPointer(func);
  func.op(OP.f64_load);
  func.code.push(0, 0);
  func.set(item);
  step();

  func.get(cell);
  untagPointer(func);
  func.op(OP.f64_load);
  func.code.push(0, 8);
  func.set(cell);
  func.branch(again);

  func.closeLabel();
  func.op(OP.end);
  func.closeLabel();
  func.op(OP.end);
}

/**
 * `(for-each f l)`: `f` on each item of the list, in order, and the empty list as
 * the answer.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitForEach(func, args) {
  const callee = procedureOperand(args, 'for-each');
  emitExpr(func, at(args, 1));
  const list = func.temp();
  func.set(list);
  emitListCheck(func, list, 'for-each');
  const item = func.temp();
  const call = procedureFor(func, callee, item, 'for-each');
  emitListWalkLocal(func, list, item, () => {
    func.get(item);
    call(func);
    func.op(OP.drop);
  });
  emitNewEmpty(func);
}

/**
 * `(map f l)`: the answers of `f` for each item of the list, in order.
 *
 * The cells are built from the front, so the list is reversed once at the end,
 * which is what `reverse` already does.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitMap(func, args) {
  const callee = procedureOperand(args, 'map');
  // The evaluator reads the list before it looks at the procedure, so a call
  // whose two operands are both wrong names the list first.
  emitExpr(func, at(args, 1));
  const list = func.temp();
  func.set(list);
  emitListCheck(func, list, 'map');
  const item = func.temp();
  const call = procedureFor(func, callee, item, 'map');
  const out = func.temp();
  func.bits(EMPTY_BITS);
  func.set(out);
  emitListWalkLocal(func, list, item, () => {
    func.get(item);
    call(func);
    func.get(out);
    func.call(helperIndex('consNew'));
    tagPointer(func, CONS_TAG);
    func.set(out);
  });
  func.get(out);
  func.call(helperIndex('listReverse'));
}

/**
 * `(filter f l)`: the items `f` answers `#t` for, in order.
 *
 * The test is the evaluator's: every value but `#f` passes. As with `map`, the
 * cells are built from the front and reversed once at the end.
 *
 * @param {Func} func the body being built
 * @param {LispValue[]} args the operands
 * @returns {void}
 */
function emitFilter(func, args) {
  const callee = procedureOperand(args, 'filter');
  emitExpr(func, at(args, 1));
  const list = func.temp();
  func.set(list);
  emitListCheck(func, list, 'filter');
  const item = func.temp();
  const call = procedureFor(func, callee, item, 'filter');
  const out = func.temp();
  func.bits(EMPTY_BITS);
  func.set(out);
  emitListWalkLocal(func, list, item, () => {
    func.get(item);
    call(func);
    emitTruth(func);
    func.op(OP.if);
    func.code.push(EMPTY_BLOCK);
    func.openLabel();
    func.get(item);
    func.get(out);
    func.call(helperIndex('consNew'));
    tagPointer(func, CONS_TAG);
    func.set(out);
    func.closeLabel();
    func.op(OP.end);
  });
  func.get(out);
  func.call(helperIndex('listReverse'));
}

/**
 * Write the value on the stack at the console, then a newline.
 *
 * The host prints it: a string's text, a number as the evaluator writes it, a
 * list as `(1 2 "three")`. The value is a pointer into the module's memory, so
 * the host reads it there. Mode 0 asks for the display form and mode 1 for the
 * written form, which quotes a string.
 *
 * @param {Func} func the body being built
 * @param {number} mode 0 for the display form, 1 for the written form
 * @returns {void}
 */
function emitPrint(func, mode) {
  const value = func.temp();
  func.set(value);
  func.i32(SYSCALL.write_value);
  // The low 32 bits, then the high 32.
  func.get(value);
  func.op(OP.i64_reinterpret_f64);
  func.code.push(OP.i64_const, ...sleb(ADDRESS_MASK));
  func.op(OP.i64_and);
  func.op(OP.i32_wrap_i64);
  func.get(value);
  func.op(OP.i64_reinterpret_f64);
  func.i64(32);
  func.op(OP.i64_shr_u);
  func.op(OP.i32_wrap_i64);
  func.i32(mode);
  func.i32(0);
  func.call(SYSCALL_INDEX);
  func.op(OP.drop);
  writeText(func, '\n');
}

/**
 * Write a fixed text at the console.
 *
 * @param {Func} func the body being built
 * @param {string} text the text
 * @returns {void}
 */
function writeText(func, text) {
  func.i32(SYSCALL.write);
  func.i32(literalAddress(text) + 4);
  func.i32(new TextEncoder().encode(text).length);
  func.i32(0);
  func.i32(0);
  func.call(SYSCALL_INDEX);
  func.op(OP.drop);
}



PRIMITIVES.set('display', emitDisplay);
PRIMITIVES.set('echo', emitEcho);
PRIMITIVES.set('write', emitWrite);
PRIMITIVES.set('newline', emitNewline);
PRIMITIVES.set('error', emitError);
PRIMITIVES.set('error-object-message', emitErrorMessage);
PRIMITIVES.set('for-each', emitForEach);
PRIMITIVES.set('map', emitMap);
PRIMITIVES.set('filter', emitFilter);
PRIMITIVES.set('string-length', emitStringLength);
PRIMITIVES.set('string-append', emitStringAppend);
PRIMITIVES.set('substring', emitSubstring);
PRIMITIVES.set('string=?', emitStringEq);
PRIMITIVES.set('string-upcase', (/** @type {Func} */ func, /** @type {LispValue[]} */ args) =>
  emitCaseMap(func, args, 'string-upcase', true),
);
PRIMITIVES.set('string-downcase', (/** @type {Func} */ func, /** @type {LispValue[]} */ args) =>
  emitCaseMap(func, args, 'string-downcase', false),
);
PRIMITIVES.set('string-split', emitStringSplit);
PRIMITIVES.set('string-join', emitStringJoin);
PRIMITIVES.set('procedure?', emitProcedureP);
PRIMITIVES.set('apply', emitApply);
PRIMITIVES.set('number->string', emitNumberToString);
PRIMITIVES.set('string->number', emitStringToNumber);
PRIMITIVES.set('number?', emitNumberP);
PRIMITIVES.set('integer?', emitIntegerP);
PRIMITIVES.set('boolean?', emitBooleanP);
PRIMITIVES.set('string?', emitStringP);
PRIMITIVES.set('char?', emitCharP);
PRIMITIVES.set('char=?', emitCharEq);
PRIMITIVES.set('char->integer', emitCharToInteger);
PRIMITIVES.set('integer->char', emitIntegerToChar);
PRIMITIVES.set('string-ref', emitStringRef);
PRIMITIVES.set('string', emitString);
PRIMITIVES.set('symbol?', emitSymbolP);
PRIMITIVES.set('symbol->string', emitSymbolToString);
PRIMITIVES.set('string->symbol', emitStringToSymbol);
PRIMITIVES.set('eq?', emitEq);
PRIMITIVES.set('cons', emitCons);
PRIMITIVES.set('car', emitCar);
PRIMITIVES.set('cdr', emitCdr);
PRIMITIVES.set('list', emitList);
PRIMITIVES.set('null?', emitNullP);
PRIMITIVES.set('pair?', emitPairP);
PRIMITIVES.set('list?', emitListP);
PRIMITIVES.set('length', emitLength);
PRIMITIVES.set('append', emitAppend);
PRIMITIVES.set('reverse', emitReverse);
PRIMITIVES.set('list-ref', emitListRef);

/** The name the module imports `syscall` under; it is the first function. */
const SYSCALL_INDEX = 0;

/* ------------------------------------------------------------ the program */

/**
 * A top-level definition. A procedure is a function of its parameters, and the
 * index in the module that calls it; a value is eight bytes of the data segment.
 *
 * @typedef {object} Definition
 * @property {number} index the function's index in the module, for a procedure
 * @property {number} arity how many parameters it takes, zero for a value
 * @property {number} [slot] where a value sits in memory
 * @property {boolean} [procedure] true for a procedure, so a slot holds a
 *   procedure value a `set!` may change
 */

/**
 * Whether a name is a procedure a `set!` may change: it lives in a slot, and a
 * call reads what the slot holds.
 *
 * @param {string} name the name
 * @returns {boolean} true when it is one
 */
function isProcedureValue(name) {
  const definition = definitions.get(name);
  return definition?.procedure === true && definition.slot !== undefined;
}

/**
 * The definitions of the program being compiled. Compiling is synchronous, so
 * one table serves the recursion the codegen does; `compileProgram` replaces it
 * with a fresh one so a second program cannot see the first one's names.
 *
 * @type {Map<string, Definition>}
 */
let definitions = new Map();

/**
 * The names a lambda body mentions anywhere in the program: a binding of one may
 * be shared with a closure, so it lives in a cell and both sides read one value.
 *
 * @type {Set<string>}
 */
let cellNames = new Set();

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
 * Read a top-level `define` as a procedure, or as a value.
 *
 * @param {LispValue[]} form the definition
 * @returns {{ name: string, params: string[], body: LispValue[], procedure: boolean }} what it defines
 * @throws {LispError} when the form is not a definition the compiler can take
 */
function readDefinition(form) {
  const target = at(form, 1);
  if (Array.isArray(target)) {
    // (define (name p...) body...)
    const head = at(target, 0);
    if (!(head instanceof LSymbol)) throw new LispError(`compile: define: bad name: ${repr(head)}`);
    return { name: head.name, params: paramsOf(target.slice(1), 'define'), body: form.slice(2), procedure: true };
  }
  if (target instanceof LSymbol) {
    const value = at(form, 2);
    if (Array.isArray(value) && headName(value) === 'lambda') {
      // (define name (lambda (p...) body...))
      return { name: target.name, params: paramsOf(at(value, 1), 'define'), body: value.slice(2), procedure: true };
    }
    // (define name value): a value in memory, which `set!` can change.
    return { name: target.name, params: [], body: [value], procedure: false };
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
  // The names a lambda body mentions, worked out before a form is compiled: a
  // binding of one lives in a cell, so a closure and the code that made it share
  // the value a `set!` changes.
  cellNames = new Set();
  for (const form of forms) collectLambdaNames(form, cellNames);
  pool = new Map();
  poolBytes = [];
  poolSize = 0;

  /** @type {{ name: string, params: string[], body: LispValue[] }[]} */
  const declared = [];
  /** The names of the top-level values, in the order their slots sit. @type {string[]} */
  const values = [];
  /** Every name a `define` has taken, so a second one is refused. @type {Set<string>} */
  const seen = new Set();
  /** The names a `set!` changes, so a procedure among them lives in a slot. @type {Set<string>} */
  const setters = new Set();
  for (const form of forms) collectSetNames(form, setters);
  /**
   * The names a `define` makes inside a top-level form rather than among the
   * program's own forms: `(if #t (define x 1))` binds in the top-level environment
   * as `(define x 1)` does, so each of those names lives in a slot too, and a
   * procedure among them holds a procedure value there.
   * @type {Set<string>}
   */
  const nested = new Set();
  for (const form of forms) {
    if (Array.isArray(form) && headName(form) === 'define') continue;
    /** @type {LispValue[][]} */
    const found = [];
    collectOwnDefines(form, found);
    for (const one of found) {
      const declaration = readDefinition(one);
      nested.add(declaration.name);
      // A procedure a form inside a form defines still holds a procedure value, so
      // a call through the name, `map` or `sort` takes it as one.
      if (declaration.procedure && !definitions.has(declaration.name)) {
        definitions.set(declaration.name, { index: 0, arity: 0, procedure: true });
      }
    }
  }
  /**
   * The program's steps, in order: a form, or a procedure whose slot is filled
   * where its `define` stands.
   * @type {({ form: LispValue } | { declaration: { name: string, params: string[], body: LispValue[] } })[]}
   */
  const steps = [];

  for (const form of forms) {
    if (Array.isArray(form) && headName(form) === 'define') {
      if (form.length < 3) throw new LispError('compile: define: expected (define name value)');
      const declaration = readDefinition(form);
      if (seen.has(declaration.name)) {
        throw new LispError(`compile: ${declaration.name} is defined twice`);
      }
      seen.add(declaration.name);
      if (!declaration.procedure) {
        values.push(declaration.name);
        // The value is stored where the define is, in order with the other forms,
        // so a form before it never sees it and `set!` can change it after.
        steps.push({ form: [new LSymbol('set!'), new LSymbol(declaration.name), at(declaration.body, 0)] });
        continue;
      }
      declared.push(declaration);
      // The import is function 0, so the first definition is 1.
      definitions.set(declaration.name, {
        index: declared.length,
        arity: declaration.params.length,
        procedure: true,
      });
      if (setters.has(declaration.name) || nested.has(declaration.name)) {
        // A `set!` may change it, or a form inside another form defines it, so the
        // name lives in a slot that holds a procedure value, and every call reads
        // what the slot holds.
        values.push(declaration.name);
        steps.push({ declaration });
      }
      continue;
    }
    steps.push({ form });
  }
  for (const name of nested) {
    if (seen.has(name)) continue;
    seen.add(name);
    values.push(name);
  }

  // The scratch area is the first bytes, then where a failure message's value is
  // formatted, then a value's eight-byte slot each, then the literals, so no
  // address depends on the strings a program mentions.
  const scratch = new Uint8Array(SLOT_BASE + 8 * values.length);
  for (let index = 0; index < values.length; index += 1) {
    // A slot no form has written yet holds the empty list, so a name no define has
    // reached answers the empty list rather than bytes no value has.
    const address = SLOT_BASE + index * 8;
    for (let byte = 0; byte < 8; byte += 1) {
      scratch[address + byte] = Number((EMPTY_BITS >> BigInt(8 * byte)) & 0xffn);
    }
  }
  poolBytes.push(scratch);
  poolSize = SLOT_BASE + 8 * values.length;
  values.forEach((name, index) => {
    // A procedure a `set!` may change keeps the function and arity it had.
    const known = definitions.get(name);
    definitions.set(name, {
      index: known?.index ?? 0,
      arity: known?.arity ?? 0,
      slot: SLOT_BASE + index * 8,
      procedure: known?.procedure === true,
    });
  });

  extras = [];
  procedures = [];
  primitiveValues = new Map();
  // The dispatch comes after the definitions, then `run`, `run_bits` and
  // `abi_version`, then the helpers. A closure's function and a primitive's
  // wrapper go after the helpers, so their indices depend on nothing the program
  // says.
  dispatchIndex = declared.length + 1;
  helperBase = declared.length + 5;
  const helpers = buildHelpers();
  extrasBase = helperBase + Object.keys(HELPER).length;

  /** @type {Func[]} */
  const functions = [];
  declared.forEach((declaration, offset) => {
    const func = new Func(declaration.params.length);
    const scope = func.scopes[0];
    declaration.params.forEach((param, index) => {
      scope?.set(param, index);
      // A parameter a lambda mentions in its body lives in a cell of its own.
      if (!isCellName(param)) return;
      scope?.set(param, emitCell(func, index));
    });
    procedures.push({
      index: offset + 1,
      min: declaration.params.length,
      max: declaration.params.length,
      kind: PROCEDURE_PLAIN,
    });
    emitBody(func, declaration.body);
    functions.push(func);
  });
  /**
   * Emit one step of the program: a form, or a procedure whose slot is filled
   * where its `define` stands.
   *
   * @param {Func} func the body being built
   * @param {{ form: LispValue } | { declaration: { name: string, params: string[], body: LispValue[] } }} step the step
   * @returns {void}
   */
  const emitStep = (func, step) => {
    if ('form' in step) {
      emitExpr(func, step.form);
      return;
    }
    const definition = definitions.get(step.declaration.name);
    if (definition === undefined || definition.slot === undefined) {
      throw new LispError(`compile: the procedure ${step.declaration.name} went missing`);
    }
    emitProcedureValue(
      func,
      PROCEDURE_PLAIN,
      definition.index,
      definition.arity,
      definition.arity,
      step.declaration.name,
      [],
    );
    const value = func.temp();
    func.set(value);
    func.i32(definition.slot);
    func.get(value);
    func.op(OP.f64_store);
    func.code.push(0, 0);
    // A definition answers the empty list, as the evaluator's does.
    emitNewEmpty(func);
  };

  const dispatch = new Func(3);
  functions.push(dispatch);

  const run = new Func(0);
  if (steps.length === 0) {
    run.bits(EMPTY_BITS);
  } else {
    for (const step of steps.slice(0, -1)) {
      emitStep(run, step);
      run.op(OP.drop);
    }
    const last = steps[steps.length - 1];
    if (last === undefined) throw new LispError('compile: a program is missing its last form');
    emitStep(run, last);
  }
  functions.push(run);

  // The dispatch a call to a procedure value goes through: it reads the arity
  // and the name from the value's block, checks the count the call gave, and
  // calls the function the block names.
  const dispatchCode = dispatch.temp(I32);
  const dispatchName = dispatch.temp(I32);
  const dispatchCalled = dispatch.temp();
  dispatch.get(0);
  dispatch.op(OP.i32_load);
  dispatch.code.push(0, 0);
  dispatch.set(dispatchCode);
  dispatch.get(0);
  dispatch.op(OP.i32_load);
  dispatch.code.push(0, 8);
  dispatch.set(dispatchName);
  dispatch.get(1);
  dispatch.op(OP.f64_convert_i32_s);
  dispatch.set(dispatchCalled);
  /**
   * Fail with the words the evaluator uses for an argument count that does not
   * fit, then leave the dispatch.
   *
   * @param {string} want the count the procedure takes, as the evaluator words it
   * @returns {void}
   */
  const dispatchFail = (want) => {
    dispatch.get(dispatchName);
    dispatch.i32(literalAddress(`: expected ${want} arguments, got `));
    dispatch.call(helperIndex('stringConcat'));
    emitValueText(dispatch, dispatchCalled, 0);
    dispatch.call(helperIndex('stringConcat'));
    tagPointer(dispatch, STRING_TAG);
    dispatch.op(OP.global_set);
    dispatch.code.push(FAILURE_VALUE_GLOBAL);
    dispatch.i32(1);
    dispatch.op(OP.global_set);
    dispatch.code.push(FAILURE_GLOBAL);
    dispatch.bits(EMPTY_BITS);
    dispatch.op(OP.return);
  };
  for (const procedure of procedures) {
    const want =
      procedure.min === procedure.max
        ? String(procedure.min)
        : `${procedure.min}..${procedure.max === Infinity ? 'n' : procedure.max}`;
    /**
     * Refuse the count the dispatch was given when it compares true against
     * `bound` under `op`.
     *
     * @param {number} op the comparison instruction
     * @param {number} bound the count it compares against
     * @returns {void}
     */
    const refuseCount = (op, bound) => {
      dispatch.get(dispatchCalled);
      dispatch.number(bound);
      dispatch.op(op);
      dispatch.op(OP.if);
      dispatch.code.push(EMPTY_BLOCK);
      dispatch.openLabel();
      dispatchFail(want);
      dispatch.closeLabel();
      dispatch.op(OP.end);
    };
    dispatch.get(dispatchCode);
    dispatch.i32(procedure.index);
    dispatch.op(OP.i32_eq);
    dispatch.op(OP.if);
    dispatch.code.push(EMPTY_BLOCK);
    dispatch.openLabel();
    if (procedure.min === procedure.max) {
      refuseCount(OP.f64_ne, procedure.min);
    } else {
      refuseCount(OP.f64_lt, procedure.min);
      if (procedure.max !== Infinity) refuseCount(OP.f64_gt, procedure.max);
    }
    if (procedure.kind === PROCEDURE_PLAIN) {
      // The function takes its arguments one by one, so the dispatch reads them
      // out of the vector the call gave.
      dispatch.get(0);
      for (let index = 0; index < procedure.min; index += 1) {
        dispatch.get(2);
        dispatch.op(OP.f64_load);
        dispatch.code.push(0, 8 * index);
      }
      dispatch.call(procedure.index);
    } else {
      // A wrapper reads the vector itself, so it takes the count and the address.
      dispatch.get(1);
      dispatch.get(2);
      dispatch.call(procedure.index);
    }
    dispatch.op(OP.return);
    dispatch.closeLabel();
    dispatch.op(OP.end);
  }
  dispatchFail('0');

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
  const dispatchType = signature([I32, I32, I32], [F64]);
  const extrasTypes = extras.map(({ params }) => signature(params, [F64]));
  const functionTypes = declared.map((declaration) => {
    const params = declaration.params.map(() => F64);
    return signature(params, [F64]);
  });
  // The helpers' signatures join the type section, so they are registered
  // before it is encoded.
  const helperTypes = helpers.map((helper) => signature(helper.params, [helper.result]));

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

  const declaredTypes = [
    ...functionTypes,
    dispatchType,
    runType,
    i64Type,
    abiType,
    ...helperTypes,
    ...extrasTypes,
  ];
  const funcs = vector(
    declaredTypes.map((index) => {
      if (index === undefined) throw new LispError('compile: a signature went missing');
      return uleb(index);
    }),
  );

  // The data segment holds the string literals, so the memory must be big
  // enough for them before the heap starts after them.
  const pages = Math.max(1, Math.ceil(poolSize / 65536));
  const memorySection = vector([[0x00, ...uleb(pages)]]);

  // Global 0 is the heap base, 1 the failure flag and 2 the message of the
  // last failure, so a guard can carry a failure out of any depth; 3 counts the
  // empty lists made, so each one has an identity of its own.
  const globalSection = vector([
    [I32, 0x01, OP.i32_const, ...sleb(BigInt(poolSize)), OP.end],
    [I32, 0x01, OP.i32_const, ...sleb(0n), OP.end],
    [F64, 0x01, OP.f64_const, 0, 0, 0, 0, 0, 0, 0, 0, OP.end],
    [I32, 0x01, OP.i32_const, ...sleb(0n), OP.end],
  ]);

  const data = new Uint8Array(poolSize);
  let written = 0;
  for (const block of poolBytes) {
    data.set(block, written);
    written += block.length;
  }
  const dataSection = vector([
    [0x00, OP.i32_const, ...sleb(0n), OP.end, ...uleb(data.length), ...data],
  ]);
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
   * @param {number[]} localTypes the types of the locals it declares
   * @returns {number[]} the entry
   */
  const entry = (code, localTypes) => {
    /** @type {{ type: number, count: number }[]} */
    const groups = [];
    for (const type of localTypes) {
      const last = groups[groups.length - 1];
      if (last && last.type === type) last.count += 1;
      else groups.push({ type, count: 1 });
    }
    const body = [
      ...uleb(groups.length),
      ...groups.flatMap((group) => [...uleb(group.count), group.type]),
      ...code,
      OP.end,
    ];
    return [...uleb(body.length), ...body];
  };

  const codeEntries = [
    ...functions.map((func) => entry(func.code, func.localTypes)),
    entry([OP.i32_const, ...sleb(BigInt(ABI_VERSION))], []),
    ...helpers.map((helper) => entry(helper.func.code, helper.func.localTypes)),
    ...extras.map(({ func }) => entry(func.code, func.localTypes)),
  ];

  const bytes = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d,
    0x01, 0x00, 0x00, 0x00,
    ...section(1, typeSection),
    ...section(2, importSection),
    ...section(3, funcs),
    ...section(5, memorySection),
    ...section(6, globalSection),
    ...section(7, exportSection),
    ...section(10, vector(codeEntries)),
    ...section(11, dataSection),
  ]);

  return { bytes, functions: declared.map((declaration) => declaration.name), abi: ABI_VERSION };
}
