/**
 * The built-in procedures of cog-lisp's language, for the reference evaluator.
 *
 * Grouped as cog-lisp's reference (`docs/builtins.md`) groups them. A failure
 * throws a {@link CogError} in cog-lisp's words — `car: not a pair: 5`,
 * `list-ref: index out of range: 2` — and the evaluator raises it as a
 * condition where the call was made.
 *
 * The last group is not cog-lisp's: the `lc-*` and `%` hooks that the vendored
 * `lib/compiler/syntax-rules.lisp` and `lib/test.lisp` reach through Smalltalk
 * upstream, given to them directly here (see `lib/README.md`).
 */

import { CogError, Exit, Pending, Reboot, Transfer } from './errors.js';
import { Closure, isIdentifier, strip } from './interpreter.js';
import {
  add,
  compare,
  div,
  gcd,
  isExact,
  isInteger,
  isNumber,
  isqrt,
  makeRatio,
  mul,
  negate,
  notANumber,
  numberToString,
  parseNumber,
  roundEven,
  roundRatio,
  sign,
  sub,
  toExact,
  toFloat,
} from './numbers.js';
import { displayString, show, writeString } from './printer.js';
import { read } from './reader.js';
import {
  Alias,
  Char,
  Condition,
  EOF,
  HashTable,
  InputPort,
  LITERAL_VECTORS,
  Macro,
  MString,
  NIL,
  OutputPort,
  TerminalPort,
  Pair,
  Primitive,
  Procedure,
  Ratio,
  Record,
  Restart,
  Sym,
  UNSPECIFIED,
  Values,
  char,
  gensym,
  list,
  listItems,
  recordTypeName,
  sym,
} from './values.js';

/** @typedef {import('./values.js').Value} Value */
/** @typedef {import('./numbers.js').Num} Num */
/** @typedef {import('./interpreter.js').Interpreter} Interpreter */

/* ------------------------------------------------------------- checks */

/**
 * @param {string} who the procedure
 * @param {Value} x the argument
 * @returns {Num} it, when it is a number
 */
function num(who, x) {
  if (!isNumber(x)) throw new CogError(`${who}: ${notANumber(x, show)}`);
  return x;
}

/**
 * @param {string} who the procedure
 * @param {Value} x the argument
 * @returns {Num} it, when it is a real number (every number is)
 */
function real(who, x) {
  if (!isNumber(x)) throw new CogError(`${who}: not a real number: ${show(x)}`);
  return x;
}

/**
 * @param {string} who the procedure
 * @param {Value} x the argument
 * @returns {Num} it, when it is rational: any number but an infinity or a NaN
 */
function rational(who, x) {
  if (!isNumber(x) || (typeof x === 'number' && !Number.isFinite(x))) {
    throw new CogError(`${who}: not a rational number: ${show(x)}`);
  }
  return x;
}

/**
 * The exact `q`th root of a non-negative integer, or null when it has none.
 *
 * @param {bigint} n the integer
 * @param {bigint} q the root
 * @returns {bigint | null} the root
 */
function exactRoot(n, q) {
  if (n < 2n) return n;
  let lo = 0n;
  let hi = 1n;
  while (hi ** q <= n) hi *= 2n;
  while (lo < hi - 1n) {
    const mid = (lo + hi) / 2n;
    if (mid ** q <= n) lo = mid;
    else hi = mid;
  }
  return lo ** q === n ? lo : null;
}

/**
 * @param {string} who the procedure
 * @param {Value} x the argument
 * @returns {bigint | number} it, when it is an integer, exact or not
 */
function integer(who, x) {
  if (!isInteger(x)) throw new CogError(`${who}: not an integer: ${show(x)}`);
  return /** @type {bigint | number} */ (x);
}

/**
 * An index or a count: an exact, non-negative integer, as a JavaScript number.
 *
 * @param {string} who the procedure
 * @param {Value} x the argument
 * @returns {number} the integer
 */
function index(who, x) {
  if (typeof x !== 'bigint' || x < 0n) throw new CogError(`${who}: not an index: ${show(x)}`);
  return Number(x);
}

/**
 * @param {string} who the procedure
 * @param {Value} x the argument
 * @returns {Pair} it, when it is a pair
 */
function pair(who, x) {
  if (!(x instanceof Pair)) throw new CogError(`${who}: not a pair: ${show(x)}`);
  return x;
}

/**
 * @param {string} who the procedure
 * @param {Value} x the argument
 * @returns {Value[]} its elements, when it is a proper list
 */
function items(who, x) {
  const result = listItems(x);
  if (result === null) throw new CogError(`${who}: not a list: ${show(x)}`);
  return result;
}

/**
 * @param {string} who the procedure
 * @param {Value} x the argument
 * @returns {MString} it, when it is a string
 */
function str(who, x) {
  if (!(x instanceof MString)) throw new CogError(`${who}: not a string: ${show(x)}`);
  return x;
}

/**
 * @param {string} who the procedure
 * @param {Value} x the argument
 * @returns {Char} it, when it is a character
 */
function chr(who, x) {
  if (!(x instanceof Char)) throw new CogError(`${who}: not a character: ${show(x)}`);
  return x;
}

/** Common Lisp's documentation types, which `documentation` takes. */
const DOC_TYPES = new Set(['t', 'function', 'variable', 'compiler-macro', 'method-combination', 'setf', 'structure', 'type']);

/**
 * @param {string} who the procedure
 * @param {Value} x the argument
 * @returns {Sym} it, when it is a symbol
 */
function symbol(who, x) {
  if (!(x instanceof Sym)) throw new CogError(`${who}: not a symbol: ${show(x)}`);
  return x;
}

/**
 * @param {string} who the procedure
 * @param {Value} x the argument
 * @returns {Value[]} it, when it is a vector
 */
function vec(who, x) {
  if (!Array.isArray(x)) throw new CogError(`${who}: not a vector: ${show(x)}`);
  return x;
}

/**
 * @param {string} who the procedure
 * @param {Value} x the argument
 * @returns {Procedure} it, when it is a procedure
 */
function proc(who, x) {
  if (!(x instanceof Procedure)) throw new CogError(`${who}: not a procedure: ${show(x)}`);
  return x;
}

/**
 * @param {string} who the procedure
 * @param {Value} x the argument
 * @returns {HashTable} it, when it is a hash table
 */
function table(who, x) {
  if (!(x instanceof HashTable)) throw new CogError(`${who}: not a hash table: ${show(x)}`);
  return x;
}

/**
 * Check an index into something of a length, in cog-lisp's words.
 *
 * @param {string} who the procedure
 * @param {Value} x the index
 * @param {number} length the length
 * @param {string} what `string` or `vector`
 * @param {boolean} [inclusive] whether the length itself is allowed (an end)
 * @returns {number} the index
 */
function bounded(who, x, length, what, inclusive = false) {
  const i = typeof x === 'bigint' ? Number(x) : NaN;
  if (typeof x !== 'bigint' || i < 0 || (inclusive ? i > length : i >= length)) {
    throw new CogError(`${who}: index ${show(x)} out of range for a ${what} of length ${length}`);
  }
  return i;
}

/**
 * Check a start and an end into something of a length, in cog-lisp's words:
 * `bad range 2 to 10 for length 5`.
 *
 * @param {string} who the procedure
 * @param {number} length the length
 * @param {Value} start the first index, or undefined for 0
 * @param {Value} end the end, or undefined for the length
 * @returns {[number, number]} the range
 */
function spanOf(who, length, start, end) {
  const b = start === undefined ? 0n : start;
  const e = end === undefined ? BigInt(length) : end;
  if (typeof b !== 'bigint' || typeof e !== 'bigint' || b < 0n || b > e || e > BigInt(length)) {
    throw new CogError(`${who}: bad range ${show(b)} to ${show(e)} for length ${length}`);
  }
  return [Number(b), Number(e)];
}

/* ---------------------------------------------------------- equality */

/**
 * @param {Value} a a value
 * @param {Value} b a value
 * @returns {boolean} whether `eqv?` holds
 */
export function eqv(a, b) {
  // Floats first: 0.0 and -0.0 are === but not eqv?, as in cog-lisp.
  if (typeof a === 'number' && typeof b === 'number') return Object.is(a, b);
  if (a === b) return true;
  if (a instanceof Ratio && b instanceof Ratio) return a.num === b.num && a.den === b.den;
  return false;
}

/**
 * @param {Value} a a value
 * @param {Value} b a value
 * @param {Map<Value, Set<Value>>} [assumed] pairs already being compared, so a cycle ends
 * @returns {boolean} whether `equal?` holds
 */
export function equal(a, b, assumed = new Map()) {
  if (eqv(a, b)) return true;
  if (a instanceof MString && b instanceof MString) return a.text === b.text;
  if ((a instanceof Pair && b instanceof Pair) || (Array.isArray(a) && Array.isArray(b))) {
    let seen = assumed.get(a);
    if (seen === undefined) {
      seen = new Set();
      assumed.set(a, seen);
    }
    if (seen.has(b)) return true;
    seen.add(b);
    if (a instanceof Pair && b instanceof Pair) return equal(a.car, b.car, assumed) && equal(a.cdr, b.cdr, assumed);
    const [u, v] = /** @type {[Value[], Value[]]} */ ([a, b]);
    return u.length === v.length && u.every((x, i) => equal(x, v[i], assumed));
  }
  return false;
}

/* --------------------------------------------------------- hash tables */

/**
 * The key a table stores a value under: values its equivalence counts as the
 * same share a key.
 *
 * @param {HashTable} t the table
 * @param {Value} key the program's key
 * @returns {Value} the stored key
 */
function tableKey(t, key) {
  if (key instanceof Ratio) return `r${key.num}/${key.den}`;
  if (typeof key === 'number') return Object.is(key, -0) ? 'f-0' : `f${key}`;
  if (t.kind !== 'equal') return key;
  if (key instanceof MString) return `s${key.text}`;
  if (key instanceof Pair || Array.isArray(key)) return `p${writeString(key)}`;
  return key;
}

/* ------------------------------------------------------------- install */

/**
 * Bind every built-in in an interpreter.
 *
 * @param {Interpreter} interp the interpreter
 */
export function installBuiltins(interp) {
  /**
   * @param {string} name the procedure's name
   * @param {number} min the fewest arguments
   * @param {number} max the most
   * @param {(args: Value[]) => Value} fn its code
   * @returns {Primitive} the primitive
   */
  const def = (name, min, max, fn) => interp.primitive(name, min, max, fn);
  def('compiler-analyze', 1, 1, () => {
    throw new CogError('compiler-analyze: requires the compiled wdos compiler');
  });
  /** @param {Value} fn @param {Value[]} args @returns {Value} */
  const call = (fn, args) => interp.apply(fn, args);

  installEquality(def);
  installNumbers(def);
  installLists(def, call);
  installText(def, call);
  installVectors(def, call);
  installTables(def, call, interp);
  installRecords(def);
  installControl(interp, def, call);
  installPorts(interp, def, call);
  installHooks(interp, def);
}

/**
 * @typedef {(name: string, min: number, max: number, fn: (args: Value[]) => Value) => Primitive} Def
 * @typedef {(fn: Value, args: Value[]) => Value} Call
 */

/**
 * What define-record-type expands to calls (docs/runtime.md, "Records"; its
 * expansion is installDerivedForms's, in interpreter.js). The expansion works
 * out each field's place; these check that what they are given is of the
 * type. As the compiled runtime's (lib/compiler/runtime.lisp, "records"),
 * with its words.
 *
 * @param {Def} def
 */
function installRecords(def) {
  /** @param {Value} type @param {Value} x @returns {boolean} */
  const is = (type, x) => x instanceof Record && x.type === type;
  /** @param {Value} type @param {Value} r @param {Value} who @returns {never} */
  const refused = (type, r, who) => {
    throw new CogError(`${who.name}: not a record of type ${recordTypeName(type)}: ${show(r)}`);
  };
  def('%make-record-type', 2, 2, ([name, fields]) => new Record(null, [name, fields]));
  // Read-only inspection by Lisp libraries, with the compiled runtime's layout.
  def('%record-inspect', 1, 1, ([x]) => x instanceof Record ? [x.type ?? false, ...x.fields] : false);
  def('%record', 1, Infinity, ([type, ...fields]) => new Record(type, fields));
  def('%record-is?', 2, 2, ([type, x]) => is(type, x));
  def('%record-ref', 4, 4, ([type, r, i, who]) => (is(type, r) ? r.fields[Number(i)] : refused(type, r, who)));
  def('%record-set!', 5, 5, ([type, r, i, v, who]) => {
    if (!is(type, r)) refused(type, r, who);
    r.fields[Number(i)] = v;
    return UNSPECIFIED;
  });
}

/** @param {Def} def */
function installEquality(def) {
  def('eq?', 2, 2, ([a, b]) => a === b);
  def('eqv?', 2, 2, ([a, b]) => eqv(a, b));
  def('equal?', 2, 2, ([a, b]) => equal(a, b));
  def('not', 1, 1, ([x]) => x === false);
  def('boolean?', 1, 1, ([x]) => typeof x === 'boolean');
  def('boolean=?', 2, Infinity, (args) => args.every((x) => x === args[0]));
  def('char?', 1, 1, ([x]) => x instanceof Char);
  def('number?', 1, 1, ([x]) => isNumber(x));
  def('integer?', 1, 1, ([x]) => isInteger(x));
  def('procedure?', 1, 1, ([x]) => x instanceof Procedure);
  def('string?', 1, 1, ([x]) => x instanceof MString);
  def('symbol?', 1, 1, ([x]) => x instanceof Sym);
  def('vector?', 1, 1, ([x]) => Array.isArray(x));
  def('null?', 1, 1, ([x]) => x === NIL);
  def('pair?', 1, 1, ([x]) => x instanceof Pair);
  def('list?', 1, 1, ([x]) => listItems(x) !== null);
}

/** @param {Def} def */
function installNumbers(def) {
  def('+', 0, Infinity, (args) => args.reduce((acc, x) => add(acc, num('+', x)), /** @type {Num} */ (0n)));
  def('*', 0, Infinity, (args) => args.reduce((acc, x) => mul(acc, num('*', x)), /** @type {Num} */ (1n)));
  def('-', 1, Infinity, (args) => {
    const first = num('-', args[0]);
    if (args.length === 1) return negate(first);
    return args.slice(1).reduce((acc, x) => sub(acc, num('-', x)), first);
  });
  def('/', 1, Infinity, (args) => {
    // cog-lisp's message for an exact division by zero carries no procedure name.
    const first = num('/', args[0]);
    if (args.length === 1) return div(1n, first);
    return args.slice(1).reduce((acc, x) => div(acc, num('/', x)), first);
  });

  /**
   * @param {string} name the comparison
   * @param {(c: number) => boolean} holds whether a comparison result satisfies it
   */
  const comparison = (name, holds) =>
    def(name, 1, Infinity, (args) => {
      args.forEach((x) => num(name, x));
      for (let i = 0; i + 1 < args.length; i += 1) {
        if (!holds(compare(args[i], args[i + 1]))) return false;
      }
      return true;
    });
  comparison('=', (c) => c === 0);
  comparison('<', (c) => c < 0);
  comparison('>', (c) => c > 0);
  comparison('<=', (c) => c <= 0);
  comparison('>=', (c) => c >= 0);

  /** @param {string} name @param {(c: number) => boolean} pick */
  const extreme = (name, pick) =>
    def(name, 1, Infinity, (args) => {
      let best = real(name, args[0]);
      let inexact = typeof best === 'number';
      for (const x of args.slice(1)) {
        const n = real(name, x);
        if (typeof n === 'number') inexact = true;
        if (Number.isNaN(compare(n, best)) || pick(compare(n, best))) best = n;
      }
      return inexact ? toFloat(best) : best;
    });
  extreme('max', (c) => c > 0);
  extreme('min', (c) => c < 0);

  def('abs', 1, 1, ([x]) => (sign(real('abs', x)) < 0 ? negate(x) : x));
  def('magnitude', 1, 1, ([x]) => (sign(num('magnitude', x)) < 0 ? negate(x) : x));
  def('square', 1, 1, ([x]) => mul(num('square', x), x));

  /**
   * Integer division in one of its roundings.
   *
   * @param {string} who the procedure
   * @param {Value} n the dividend
   * @param {Value} d the divisor
   * @param {'truncate' | 'floor'} mode how the quotient rounds
   * @returns {[Num, Num]} the quotient and the remainder
   */
  const divide = (who, n, d, mode) => {
    const a = integer(who, n);
    const b = integer(who, d);
    if (typeof a === 'bigint' && typeof b === 'bigint') {
      if (b === 0n) throw new CogError(`${who}: division by zero`, 'ZeroDivide');
      let q = a / b;
      let r = a % b;
      if (mode === 'floor' && r !== 0n && r < 0n !== b < 0n) {
        q -= 1n;
        r += b;
      }
      return [q, r];
    }
    const x = toFloat(a);
    const y = toFloat(b);
    if (y === 0) throw new CogError(`${who}: division by zero`, 'ZeroDivide');
    const q = mode === 'floor' ? Math.floor(x / y) : Math.trunc(x / y);
    return [q, x - q * y];
  };
  def('quotient', 2, 2, ([n, d]) => divide('quotient', n, d, 'truncate')[0]);
  def('remainder', 2, 2, ([n, d]) => divide('remainder', n, d, 'truncate')[1]);
  def('modulo', 2, 2, ([n, d]) => divide('modulo', n, d, 'floor')[1]);
  def('truncate-quotient', 2, 2, ([n, d]) => divide('truncate-quotient', n, d, 'truncate')[0]);
  def('truncate-remainder', 2, 2, ([n, d]) => divide('truncate-remainder', n, d, 'truncate')[1]);
  def('floor-quotient', 2, 2, ([n, d]) => divide('floor-quotient', n, d, 'floor')[0]);
  def('floor-remainder', 2, 2, ([n, d]) => divide('floor-remainder', n, d, 'floor')[1]);
  def('truncate/', 2, 2, ([n, d]) => new Values(divide('truncate/', n, d, 'truncate')));
  def('floor/', 2, 2, ([n, d]) => new Values(divide('floor/', n, d, 'floor')));

  /** @param {string} who @param {Value[]} args @param {boolean} lcm @returns {Num} */
  const gcdOf = (who, args, lcm) => {
    let inexact = false;
    let acc = lcm ? 1n : 0n;
    for (const x of args) {
      const n = integer(who, x);
      if (typeof n === 'number') inexact = true;
      let b = BigInt(n);
      if (b < 0n) b = -b;
      if (lcm) acc = b === 0n || acc === 0n ? 0n : (acc / gcd(acc, b)) * b;
      else acc = gcd(acc, b);
    }
    return inexact ? Number(acc) : acc;
  };
  def('gcd', 0, Infinity, (args) => gcdOf('gcd', args, false));
  def('lcm', 0, Infinity, (args) => gcdOf('lcm', args, true));

  /** @param {string} name @param {'floor' | 'ceiling' | 'truncate' | 'round'} mode @param {(x: number) => number} f */
  const rounding = (name, mode, f) =>
    def(name, 1, 1, ([x]) => {
      const n = real(name, x);
      if (typeof n === 'bigint') return n;
      if (n instanceof Ratio) return roundRatio(n, mode);
      return f(n);
    });
  rounding('floor', 'floor', Math.floor);
  rounding('ceiling', 'ceiling', Math.ceil);
  rounding('truncate', 'truncate', Math.trunc);
  rounding('round', 'round', roundEven);

  def('number->string', 1, 2, ([x, r]) => {
    const radix = r === undefined ? 10 : Number(r);
    if (![2, 8, 10, 16].includes(radix)) throw new CogError('number->string: the radix must be 2, 8, 10 or 16');
    const n = num('number->string', x);
    if (radix !== 10 && typeof n === 'number') throw new CogError(`number->string: radix ${radix} is for exact numbers`);
    return new MString(numberToString(n, radix));
  });
  def('string->number', 1, 2, ([s, r]) => {
    const radix = r === undefined ? 10 : Number(r);
    if (![2, 8, 10, 16].includes(radix)) throw new CogError('string->number: the radix must be 2, 8, 10 or 16');
    const parsed = parseNumber(str('string->number', s).text, radix);
    if (parsed === null || 'error' in parsed) return false;
    return parsed.value;
  });

  def('exact', 1, 1, ([x]) => {
    try {
      return toExact(num('exact', x));
    } catch (error) {
      if (error instanceof CogError) throw new CogError(`exact: ${error.message}`);
      throw error;
    }
  });
  def('inexact->exact', 1, 1, ([x]) => toExact(num('inexact->exact', x)));
  def('inexact', 1, 1, ([x]) => toFloat(num('inexact', x)));
  def('exact->inexact', 1, 1, ([x]) => toFloat(num('exact->inexact', x)));
  def('exact?', 1, 1, ([x]) => isExact(num('exact?', x)));
  def('inexact?', 1, 1, ([x]) => !isExact(num('inexact?', x)));
  def('exact-integer?', 1, 1, ([x]) => typeof x === 'bigint');
  def('exact-rational?', 1, 1, ([x]) => typeof x === 'bigint' || x instanceof Ratio);
  def('real?', 1, 1, ([x]) => isNumber(x));
  def('complex?', 1, 1, ([x]) => isNumber(x));
  def('rational?', 1, 1, ([x]) => isNumber(x) && (typeof x !== 'number' || Number.isFinite(x)));
  def('nan?', 1, 1, ([x]) => {
    const n = num('nan?', x);
    return typeof n === 'number' && Number.isNaN(n);
  });
  def('infinite?', 1, 1, ([x]) => {
    const n = num('infinite?', x);
    return typeof n === 'number' && (n === Infinity || n === -Infinity);
  });
  def('finite?', 1, 1, ([x]) => {
    const n = num('finite?', x);
    return typeof n !== 'number' || Number.isFinite(n);
  });
  def('zero?', 1, 1, ([x]) => sign(num('zero?', x)) === 0);
  def('positive?', 1, 1, ([x]) => sign(real('positive?', x)) > 0);
  def('negative?', 1, 1, ([x]) => sign(real('negative?', x)) < 0);
  def('odd?', 1, 1, ([x]) => {
    const n = integer('odd?', x);
    return typeof n === 'bigint' ? n % 2n !== 0n : Math.abs(n % 2) === 1;
  });
  def('even?', 1, 1, ([x]) => {
    const n = integer('even?', x);
    return typeof n === 'bigint' ? n % 2n === 0n : n % 2 === 0;
  });

  def('numerator', 1, 1, ([x]) => {
    const n = rational('numerator', x);
    if (typeof n === 'bigint') return n;
    if (n instanceof Ratio) return n.num;
    const e = toExact(n);
    return toFloat(e instanceof Ratio ? e.num : e);
  });
  def('denominator', 1, 1, ([x]) => {
    const n = rational('denominator', x);
    if (typeof n === 'bigint') return 1n;
    if (n instanceof Ratio) return n.den;
    const e = toExact(n);
    return toFloat(e instanceof Ratio ? e.den : 1n);
  });

  def('sqrt', 1, 1, ([x]) => {
    const n = num('sqrt', x);
    if (sign(n) < 0) throw new CogError(`sqrt: no real square root of ${show(n)} (complex numbers are not built in)`);
    if (typeof n === 'bigint') {
      const s = isqrt(n);
      return s * s === n ? s : Math.sqrt(Number(n));
    }
    if (n instanceof Ratio) {
      const a = isqrt(n.num);
      const b = isqrt(n.den);
      if (a * a === n.num && b * b === n.den) return makeRatio(a, b);
    }
    return Math.sqrt(toFloat(n));
  });
  def('exact-integer-sqrt', 1, 1, ([x]) => {
    if (typeof x !== 'bigint' || x < 0n) throw new CogError(`exact-integer-sqrt: not an exact non-negative integer: ${show(x)}`);
    const s = isqrt(x);
    return new Values([s, x - s * s]);
  });
  def('expt', 2, 2, ([b, e]) => {
    const base = num('expt', b);
    const power = num('expt', e);
    if (typeof power === 'bigint' && isExact(base)) {
      if (power >= 0n) {
        if (typeof base === 'bigint') return base ** power;
        const r = /** @type {Ratio} */ (base);
        return makeRatio(r.num ** power, r.den ** power);
      }
      if (sign(base) === 0) throw new CogError('expt: division by zero', 'ZeroDivide');
      const positive = -power;
      if (typeof base === 'bigint') return makeRatio(1n, base ** positive);
      const r = /** @type {Ratio} */ (base);
      return makeRatio(r.den ** positive, r.num ** positive);
    }
    // An exact base to an exact fractional power stays exact when the root is.
    if (power instanceof Ratio && isExact(base) && sign(base) >= 0 && power.num > 0n) {
      const [n, d] = typeof base === 'bigint' ? [base, 1n] : [/** @type {Ratio} */ (base).num, /** @type {Ratio} */ (base).den];
      const a = exactRoot(n, power.den);
      const b = exactRoot(d, power.den);
      if (a !== null && b !== null) return makeRatio(a ** power.num, b ** power.num);
    }
    const result = toFloat(base) ** toFloat(power);
    if (Number.isNaN(result) && !Number.isNaN(toFloat(base)) && !Number.isNaN(toFloat(power))) {
      throw new CogError(`expt: no real value for ${show(base)} to the ${show(power)}`);
    }
    return result;
  });
  def('exp', 1, 1, ([x]) => Math.exp(toFloat(real('exp', x))));
  def('log', 1, 2, ([x, b]) => {
    const v = Math.log(toFloat(real('log', x)));
    return b === undefined ? v : v / Math.log(toFloat(real('log', b)));
  });
  def('sin', 1, 1, ([x]) => Math.sin(toFloat(real('sin', x))));
  def('cos', 1, 1, ([x]) => Math.cos(toFloat(real('cos', x))));
  def('tan', 1, 1, ([x]) => Math.tan(toFloat(real('tan', x))));
  def('asin', 1, 1, ([x]) => Math.asin(toFloat(real('asin', x))));
  def('acos', 1, 1, ([x]) => Math.acos(toFloat(real('acos', x))));
  def('atan', 1, 2, ([y, x]) =>
    x === undefined ? Math.atan(toFloat(real('atan', y))) : Math.atan2(toFloat(real('atan', y)), toFloat(real('atan', x))),
  );
  def('rationalize', 2, 2, ([x, y]) => {
    const inexact = typeof x === 'number' || typeof y === 'number';
    const lo = toExact(sub(num('rationalize', x), num('rationalize', y)));
    const hi = toExact(add(x, y));
    const result = simplest(compare(lo, hi) <= 0 ? lo : hi, compare(lo, hi) <= 0 ? hi : lo);
    return inexact ? toFloat(result) : result;
  });
}

/**
 * The simplest rational between two exact numbers (Stern–Brocot).
 *
 * @param {bigint | Ratio} lo the lower bound
 * @param {bigint | Ratio} hi the upper bound
 * @returns {bigint | Ratio} the simplest rational in [lo, hi]
 */
function simplest(lo, hi) {
  if (sign(lo) > 0) return simplestPositive(lo, hi);
  if (sign(hi) < 0) return /** @type {bigint | Ratio} */ (negate(simplestPositive(/** @type {bigint | Ratio} */ (negate(hi)), /** @type {bigint | Ratio} */ (negate(lo)))));
  return 0n;
}

/**
 * @param {bigint | Ratio} lo a positive lower bound
 * @param {bigint | Ratio} hi the upper bound
 * @returns {bigint | Ratio} the simplest rational in [lo, hi]
 */
function simplestPositive(lo, hi) {
  const fl = typeof lo === 'bigint' ? lo : roundRatio(lo, 'floor');
  if (compare(fl, lo) === 0) return fl;
  if (compare(fl, typeof hi === 'bigint' ? hi : roundRatio(hi, 'floor')) < 0) return fl + 1n;
  const rest = simplestPositive(
    /** @type {bigint | Ratio} */ (div(1n, sub(hi, fl))),
    /** @type {bigint | Ratio} */ (div(1n, sub(lo, fl))),
  );
  return /** @type {bigint | Ratio} */ (add(fl, div(1n, rest)));
}

/**
 * @param {Def} def
 * @param {Call} call
 */
function installLists(def, call) {
  def('cons', 2, 2, ([a, b]) => new Pair(a, b));
  def('car', 1, 1, ([p]) => pair('car', p).car);
  def('cdr', 1, 1, ([p]) => pair('cdr', p).cdr);
  def('set-car!', 2, 2, ([p, v]) => {
    pair('set-car!', p).car = v;
    return UNSPECIFIED;
  });
  def('set-cdr!', 2, 2, ([p, v]) => {
    pair('set-cdr!', p).cdr = v;
    return UNSPECIFIED;
  });
  // c[ad]{2,4}r, read right to left as each letter's access.
  for (let length = 2; length <= 4; length += 1) {
    for (let bits = 0; bits < 1 << length; bits += 1) {
      const path = Array.from({ length }, (_, i) => ((bits >> (length - 1 - i)) & 1 ? 'd' : 'a')).join('');
      const name = `c${path}r`;
      def(name, 1, 1, ([x]) => {
        let v = x;
        for (const step of [...path].reverse()) {
          v = step === 'a' ? pair(name, v).car : pair(name, v).cdr;
        }
        return v;
      });
    }
  }
  def('list', 0, Infinity, (args) => list(args));
  def('length', 1, 1, ([l]) => BigInt(items('length', l).length));
  def('append', 0, Infinity, (args) => {
    if (args.length === 0) return NIL;
    let result = args[args.length - 1];
    for (let i = args.length - 2; i >= 0; i -= 1) result = list(items('append', args[i]), result);
    return result;
  });
  def('reverse', 1, 1, ([l]) => list(items('reverse', l).reverse()));
  def('list-tail', 2, 2, ([l, k]) => {
    let v = l;
    for (let i = index('list-tail', k); i > 0; i -= 1) {
      if (!(v instanceof Pair)) throw new CogError(`list-tail: index out of range: ${show(k)}`);
      v = v.cdr;
    }
    return v;
  });
  def('list-ref', 2, 2, ([l, k]) => {
    let v = l;
    for (let i = index('list-ref', k); i > 0; i -= 1) {
      if (!(v instanceof Pair)) throw new CogError(`list-ref: index out of range: ${show(k)}`);
      v = v.cdr;
    }
    if (!(v instanceof Pair)) throw new CogError(`list-ref: index out of range: ${show(k)}`);
    return v.car;
  });

  /** @param {string} name @param {(a: Value, b: Value) => boolean} same */
  const member = (name, same) =>
    // cog-lisp's member and assoc take no equality procedure: two arguments.
    def(name, 2, 2, ([x, l, eq]) => {
      let v = l;
      while (v instanceof Pair) {
        if (eq === undefined ? same(x, v.car) : call(eq, [x, v.car]) !== false) return v;
        v = v.cdr;
      }
      return false;
    });
  member('memq', (a, b) => a === b);
  member('memv', eqv);
  member('member', (a, b) => equal(a, b));

  /** @param {string} name @param {(a: Value, b: Value) => boolean} same */
  const assoc = (name, same) =>
    def(name, 2, 2, ([x, l, eq]) => {
      for (const entry of items(name, l)) {
        const p = pair(name, entry);
        if (eq === undefined ? same(x, p.car) : call(eq, [x, p.car]) !== false) return p;
      }
      return false;
    });
  assoc('assq', (a, b) => a === b);
  assoc('assv', eqv);
  assoc('assoc', (a, b) => equal(a, b));

  /** @param {string} who @param {Value[]} lists @returns {Value[][]} the rows of a map over several lists */
  const rows = (who, lists) => {
    const columns = lists.map((l) => items(who, l));
    const n = Math.min(...columns.map((c) => c.length));
    return Array.from({ length: n }, (_, i) => columns.map((c) => c[i]));
  };
  // cog-lisp maps over one list: (map f l1 l2) is an arity error there.
  def('map', 2, 2, ([f, ...lists]) => list(rows('map', lists).map((row) => call(f, row))));
  def('for-each', 2, 2, ([f, ...lists]) => {
    for (const row of rows('for-each', lists)) call(f, row);
    return UNSPECIFIED;
  });
  def('append-map', 2, 2, ([f, ...lists]) => {
    const parts = rows('append-map', lists).map((row) => items('append-map', call(f, row)));
    return list(parts.flat());
  });
  def('filter-map', 2, 2, ([f, ...lists]) =>
    list(rows('filter-map', lists).map((row) => call(f, row)).filter((v) => v !== false)),
  );
  def('filter', 2, 2, ([f, l]) => list(items('filter', l).filter((x) => call(f, [x]) !== false)));
  def('remove', 2, 2, ([f, l]) => list(items('remove', l).filter((x) => call(f, [x]) === false)));
  def('delete', 2, 3, ([x, l, eq]) =>
    list(items('delete', l).filter((y) => (eq === undefined ? !equal(x, y) : call(eq, [x, y]) === false))),
  );
  def('delete-duplicates', 1, 2, ([l, eq]) => {
    /** @type {Value[]} */
    const kept = [];
    for (const x of items('delete-duplicates', l)) {
      if (!kept.some((k) => (eq === undefined ? equal(k, x) : call(eq, [k, x]) !== false))) kept.push(x);
    }
    return list(kept);
  });
  def('alist-delete', 2, 3, ([key, l, eq]) =>
    list(
      items('alist-delete', l).filter((entry) => {
        const k = pair('alist-delete', entry).car;
        return eq === undefined ? !equal(key, k) : call(eq, [key, k]) === false;
      }),
    ),
  );
  def('fold', 3, Infinity, ([f, init, ...lists]) =>
    rows('fold', lists).reduce((acc, row) => call(f, [...row, acc]), init),
  );
  def('reduce', 3, 3, ([f, ridentity, l]) => {
    const xs = items('reduce', l);
    if (xs.length === 0) return ridentity;
    return xs.slice(1).reduce((acc, x) => call(f, [x, acc]), xs[0]);
  });
  def('find', 2, 2, ([f, l]) => {
    for (const x of items('find', l)) if (call(f, [x]) !== false) return x;
    return false;
  });
  def('any', 2, Infinity, ([f, ...lists]) => {
    for (const row of rows('any', lists)) {
      const v = call(f, row);
      if (v !== false) return v;
    }
    return false;
  });
  def('every', 2, Infinity, ([f, ...lists]) => {
    /** @type {Value} */
    let last = true;
    for (const row of rows('every', lists)) {
      last = call(f, row);
      if (last === false) return false;
    }
    return last;
  });
  def('iota', 1, 3, ([count, start, step]) => {
    const n = index('iota', count);
    const s = start === undefined ? 0n : num('iota', start);
    const d = step === undefined ? 1n : num('iota', step);
    return list(Array.from({ length: n }, (_, i) => add(s, mul(BigInt(i), d))));
  });
  def('sort', 2, 2, ([seq, less]) => {
    const isVector = Array.isArray(seq);
    const xs = isVector ? [...seq] : items('sort', seq);
    const sorted = mergeSort(xs, (a, b) => call(less, [a, b]) !== false);
    return isVector ? sorted : list(sorted);
  });
}

/**
 * A stable sort that calls the comparison as few times as it can.
 *
 * @param {Value[]} xs the items
 * @param {(a: Value, b: Value) => boolean} less the order
 * @returns {Value[]} the items in order
 */
function mergeSort(xs, less) {
  if (xs.length <= 1) return xs;
  const mid = xs.length >> 1;
  const a = mergeSort(xs.slice(0, mid), less);
  const b = mergeSort(xs.slice(mid), less);
  /** @type {Value[]} */
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (less(b[j], a[i])) out.push(b[j++]);
    else out.push(a[i++]);
  }
  return out.concat(a.slice(i), b.slice(j));
}

/**
 * @param {Def} def
 * @param {Call} call
 */
function installText(def, call) {
  /** @param {Char} c @returns {string} */
  const text = (c) => String.fromCodePoint(c.code);
  /** @param {string} name @param {(a: string, b: string) => boolean} holds @param {(c: Char) => string} key */
  const charComparison = (name, holds, key) =>
    def(name, 1, Infinity, (args) => {
      const cs = args.map((c) => key(chr(name, c)));
      for (let i = 0; i + 1 < cs.length; i += 1) if (!holds(/** @type {string} */ (cs[i]), /** @type {string} */ (cs[i + 1]))) return false;
      return true;
    });
  const byCode = (/** @type {Char} */ c) => String(c.code).padStart(8, '0');
  charComparison('char=?', (a, b) => a === b, byCode);
  charComparison('char<?', (a, b) => a < b, byCode);
  charComparison('char>?', (a, b) => a > b, byCode);
  charComparison('char<=?', (a, b) => a <= b, byCode);
  charComparison('char>=?', (a, b) => a >= b, byCode);
  charComparison('char-ci=?', (a, b) => a === b, (c) => text(c).toLowerCase());
  def('char->integer', 1, 1, ([c]) => BigInt(chr('char->integer', c).code));
  def('integer->char', 1, 1, ([n]) => {
    const code = index('integer->char', n);
    if (code > 0x10ffff) throw new CogError(`integer->char: not a character code: ${show(n)}`);
    return char(code);
  });
  def('char-upcase', 1, 1, ([c]) => char(/** @type {number} */ (text(chr('char-upcase', c)).toUpperCase().codePointAt(0))));
  def('char-downcase', 1, 1, ([c]) => char(/** @type {number} */ (text(chr('char-downcase', c)).toLowerCase().codePointAt(0))));
  def('char-alphabetic?', 1, 1, ([c]) => /\p{L}/u.test(text(chr('char-alphabetic?', c))));
  def('char-numeric?', 1, 1, ([c]) => /\p{Nd}/u.test(text(chr('char-numeric?', c))));
  def('char-whitespace?', 1, 1, ([c]) => /\s/u.test(text(chr('char-whitespace?', c))));
  def('char-upper-case?', 1, 1, ([c]) => /\p{Lu}/u.test(text(chr('char-upper-case?', c))));
  def('char-lower-case?', 1, 1, ([c]) => /\p{Ll}/u.test(text(chr('char-lower-case?', c))));
  def('digit-value', 1, 1, ([c]) => {
    const t = text(chr('digit-value', c));
    return /^[0-9]$/u.test(t) ? BigInt(t) : false;
  });

  /** @param {MString} s @returns {string[]} the string's characters */
  const chars = (s) => Array.from(s.text);
  /**
   * @param {string} who the procedure
   * @param {MString} s the string
   */
  const mutable = (who, s) => {
    if (s.literal) throw new CogError(`${who}: string is immutable (a literal); copy it first`);
  };

  def('string-length', 1, 1, ([s]) => BigInt(chars(str('string-length', s)).length));
  def('string-ref', 2, 2, ([s, k]) => {
    const cs = chars(str('string-ref', s));
    return char(/** @type {number} */ ((cs[bounded('string-ref', k, cs.length, 'string')] ?? '').codePointAt(0)));
  });
  def('string-set!', 3, 3, ([s, k, c]) => {
    const string = str('string-set!', s);
    mutable('string-set!', string);
    const cs = chars(string);
    cs[bounded('string-set!', k, cs.length, 'string')] = text(chr('string-set!', c));
    string.text = cs.join('');
    return UNSPECIFIED;
  });
  /**
   * The characters between two optional indexes.
   *
   * @param {string} who the procedure
   * @param {MString} s the string
   * @param {Value} start the first index, or undefined for 0
   * @param {Value} end the end, or undefined for the length
   * @returns {string[]} those characters
   */
  const range = (who, s, start, end) => {
    const cs = chars(s);
    return cs.slice(...spanOf(who, cs.length, start, end));
  };
  def('substring', 2, 3, ([s, b, e]) => new MString(range('substring', str('substring', s), b, e).join('')));
  def('string-copy', 1, 3, ([s, b, e]) => new MString(range('string-copy', str('string-copy', s), b, e).join('')));
  def('string-copy!', 3, 5, ([to, at, from, b, e]) => {
    const target = str('string-copy!', to);
    mutable('string-copy!', target);
    const source = range('string-copy!', str('string-copy!', from), b, e);
    const cs = chars(target);
    const i = bounded('string-copy!', at, cs.length, 'string', true);
    if (i + source.length > cs.length) throw new CogError('string-copy!: the copy does not fit');
    cs.splice(i, source.length, ...source);
    target.text = cs.join('');
    return UNSPECIFIED;
  });
  def('string-fill!', 2, 4, ([s, c, b, e]) => {
    const string = str('string-fill!', s);
    mutable('string-fill!', string);
    const cs = chars(string);
    const [start, end] = spanOf('string-fill!', cs.length, b, e);
    for (let i = start; i < end; i += 1) cs[i] = text(chr('string-fill!', c));
    string.text = cs.join('');
    return UNSPECIFIED;
  });
  def('string-append', 0, Infinity, (args) => new MString(args.map((s) => str('string-append', s).text).join('')));
  def('make-string', 1, 2, ([k, c]) => new MString((c === undefined ? ' ' : text(chr('make-string', c))).repeat(index('make-string', k))));
  def('string', 0, Infinity, (args) => new MString(args.map((c) => text(chr('string', c))).join('')));
  def('string->list', 1, 3, ([s, b, e]) => list(range('string->list', str('string->list', s), b, e).map((c) => char(/** @type {number} */ (c.codePointAt(0))))));
  def('list->string', 1, 1, ([l]) => new MString(items('list->string', l).map((c) => text(chr('list->string', c))).join('')));
  def('string->symbol', 1, 1, ([s]) => sym(str('string->symbol', s).text));
  def('symbol->string', 1, 1, ([s]) => new MString(symbol('symbol->string', s).name, true));
  def('string-upcase', 1, 1, ([s]) => new MString(str('string-upcase', s).text.toUpperCase()));
  def('string-downcase', 1, 1, ([s]) => new MString(str('string-downcase', s).text.toLowerCase()));

  /** @param {string} name @param {(a: string, b: string) => boolean} holds @param {(s: string) => string} key */
  const stringComparison = (name, holds, key) =>
    def(name, 1, Infinity, (args) => {
      const ss = args.map((s) => key(str(name, s).text));
      for (let i = 0; i + 1 < ss.length; i += 1) if (!holds(/** @type {string} */ (ss[i]), /** @type {string} */ (ss[i + 1]))) return false;
      return true;
    });
  const same = (/** @type {string} */ s) => s;
  stringComparison('string=?', (a, b) => a === b, same);
  stringComparison('string<?', (a, b) => a < b, same);
  stringComparison('string>?', (a, b) => a > b, same);
  stringComparison('string<=?', (a, b) => a <= b, same);
  stringComparison('string>=?', (a, b) => a >= b, same);
  stringComparison('string-ci=?', (a, b) => a === b, (s) => s.toLowerCase());

  def('string-index', 2, 2, ([s, p]) => {
    const cs = chars(str('string-index', s));
    for (let i = 0; i < cs.length; i += 1) {
      const c = char(/** @type {number} */ ((cs[i] ?? '').codePointAt(0)));
      if (p instanceof Char ? c === p : call(p, [c]) !== false) return BigInt(i);
    }
    return false;
  });
  def('string-search', 2, 3, ([s, pattern, start]) => {
    const hay = chars(str('string-search', s));
    const needle = chars(str('string-search', pattern));
    const from = start === undefined ? 0 : index('string-search', start);
    for (let i = from; i + needle.length <= hay.length; i += 1) {
      if (needle.every((c, j) => hay[i + j] === c)) return BigInt(i);
    }
    return false;
  });
  def('string-prefix?', 2, 2, ([p, s]) => str('string-prefix?', s).text.startsWith(str('string-prefix?', p).text));
  def('string-suffix?', 2, 2, ([p, s]) => str('string-suffix?', s).text.endsWith(str('string-suffix?', p).text));
  def('string-trim', 1, 1, ([s]) => new MString(str('string-trim', s).text.trim()));
  def('string-join', 1, 2, ([l, d]) =>
    new MString(items('string-join', l).map((s) => str('string-join', s).text).join(d === undefined ? ' ' : str('string-join', d).text)),
  );
  def('string-split', 1, 2, ([s, d]) => {
    const t = str('string-split', s).text;
    if (d === undefined) return list(t.split(/\s+/u).filter((x) => x !== '').map((x) => new MString(x)));
    const sep = d instanceof Char ? text(d) : str('string-split', d).text;
    return list(t.split(sep).map((x) => new MString(x)));
  });
}

/**
 * @param {Def} def
 * @param {Call} call
 */
function installVectors(def, call) {
  /** @param {string} who @param {Value[]} v */
  const mutable = (who, v) => {
    if (LITERAL_VECTORS.has(v)) throw new CogError(`${who}: vector is immutable (a literal); copy it first`);
  };
  /**
   * @param {string} who the procedure
   * @param {Value[]} v the vector
   * @param {Value} start first index or undefined
   * @param {Value} end end or undefined
   * @returns {[number, number]} the range
   */
  const span = (who, v, start, end) => spanOf(who, v.length, start, end);
  def('vector', 0, Infinity, (args) => [...args]);
  def('make-vector', 1, 2, ([k, fill]) => new Array(index('make-vector', k)).fill(fill === undefined ? false : fill));
  def('vector-length', 1, 1, ([v]) => BigInt(vec('vector-length', v).length));
  def('vector-ref', 2, 2, ([v, k]) => {
    const xs = vec('vector-ref', v);
    return xs[bounded('vector-ref', k, xs.length, 'vector')];
  });
  def('vector-set!', 3, 3, ([v, k, x]) => {
    const xs = vec('vector-set!', v);
    mutable('vector-set!', xs);
    xs[bounded('vector-set!', k, xs.length, 'vector')] = x;
    return UNSPECIFIED;
  });
  def('vector->list', 1, 3, ([v, b, e]) => {
    const xs = vec('vector->list', v);
    const [s, t] = span('vector->list', xs, b, e);
    return list(xs.slice(s, t));
  });
  def('list->vector', 1, 1, ([l]) => items('list->vector', l));
  def('list->array', 1, 1, ([l]) => items('list->array', l));
  def('vector-copy', 1, 3, ([v, b, e]) => {
    const xs = vec('vector-copy', v);
    const [s, t] = span('vector-copy', xs, b, e);
    return xs.slice(s, t);
  });
  def('subvector', 3, 3, ([v, b, e]) => {
    const xs = vec('subvector', v);
    const [s, t] = span('subvector', xs, b, e);
    return xs.slice(s, t);
  });
  def('vector-append', 0, Infinity, (args) => args.flatMap((v) => vec('vector-append', v)));
  def('vector-fill!', 2, 4, ([v, x, b, e]) => {
    const xs = vec('vector-fill!', v);
    mutable('vector-fill!', xs);
    const [s, t] = span('vector-fill!', xs, b, e);
    xs.fill(x, s, t);
    return UNSPECIFIED;
  });
  def('vector-map', 2, 2, ([f, ...vs]) => {
    const columns = vs.map((v) => vec('vector-map', v));
    const n = Math.min(...columns.map((c) => c.length));
    return Array.from({ length: n }, (_, i) => call(f, columns.map((c) => c[i])));
  });
  def('vector-for-each', 2, 2, ([f, ...vs]) => {
    const columns = vs.map((v) => vec('vector-for-each', v));
    const n = Math.min(...columns.map((c) => c.length));
    for (let i = 0; i < n; i += 1) call(f, columns.map((c) => c[i]));
    return UNSPECIFIED;
  });
}

/**
 * @param {Def} def
 * @param {Call} call
 * @param {Interpreter} interp the optional host's table observer
 */
function installTables(def, call, interp) {
  // Not a global cell or image value: restoring a session must not rewind the
  // current backend's metadata. The home scheduler owns calls to the setter.
  let homeSource = 'home';
  def('%prompt-home-source', 0, 0, () => new MString(homeSource));
  def('%set-prompt-home-source!', 1, 1, ([source]) => {
    if (!(source instanceof MString)) throw new CogError('%set-prompt-home-source!: expected a string');
    homeSource = source.text;
    return UNSPECIFIED;
  });
  def('%prompt-current-settings', 0, 0, () => {
    const env = interp.globals.get(sym('*env*'))?.value;
    if (!(env instanceof HashTable)) return false;
    for (const entry of env.map.values()) if (entry.key === sym('prompt')) return entry.value;
    return false;
  });
  def('%presentation-current', 0, 0, () => {
    const env = interp.globals.get(sym('*env*'))?.value;
    if (env instanceof HashTable)
      for (const entry of env.map.values()) if (entry.key === sym('presentation')) return entry.value;
    return false;
  });
  def('%presentation-install!', 1, 1, ([settings]) => {
    const env = interp.globals.get(sym('*env*'))?.value;
    if (!(env instanceof HashTable)) throw new CogError('set-console-presentation!: *env* is not a hash table');
    // Use exact identity, not a user-configurable equality callback.
    for (const [key, entry] of env.map) if (entry.key === sym('presentation')) env.map.delete(key);
    if (settings !== false) env.map.set(tableKey(env, sym('presentation')), { key: sym('presentation'), value: settings });
    return UNSPECIFIED;
  });
  def('%prompt-install-settings!', 1, 1, ([settings]) => {
    const env = interp.globals.get(sym('*env*'))?.value;
    if (!(env instanceof HashTable)) throw new CogError('set-prompt!: *env* is not a hash table');
    env.map.set(tableKey(env, sym('prompt')), { key: sym('prompt'), value: settings });
    return UNSPECIFIED;
  });
  /** @param {Value} p @returns {'eq' | 'eqv' | 'equal'} */
  const kindOf = (p) => {
    if (p === undefined) return 'equal';
    if (p instanceof Primitive && (p.name === 'eq?' || p.name === 'eqv?' || p.name === 'equal?')) {
      return /** @type {'eq' | 'eqv' | 'equal'} */ (p.name.slice(0, -1));
    }
    throw new CogError(`make-hash-table: the equality must be eq?, eqv? or equal?: ${show(p)}`);
  };
  /** @param {HashTable} t @param {Value} k @param {Value} v */
  const put = (t, k, v) => {
    t.map.set(tableKey(t, k), { key: k, value: v });
    interp.onHashTableChange?.(t);
  };
  def('make-hash-table', 0, 2, ([p]) => new HashTable(kindOf(p)));
  def('hash-table?', 1, 1, ([t]) => t instanceof HashTable);
  def('hash-table-set!', 3, 3, ([t, k, v]) => {
    put(table('hash-table-set!', t), k, v);
    return UNSPECIFIED;
  });
  def('hash-table-ref', 2, 4, ([t, k, failure, success]) => {
    const h = table('hash-table-ref', t);
    const entry = h.map.get(tableKey(h, k));
    if (entry === undefined) {
      if (failure === undefined) throw new CogError(`hash-table-ref: no key: ${show(k)}`);
      return call(failure, []);
    }
    return success === undefined ? entry.value : call(success, [entry.value]);
  });
  def('hash-table-ref/default', 3, 3, ([t, k, d]) => {
    const h = table('hash-table-ref/default', t);
    const entry = h.map.get(tableKey(h, k));
    return entry === undefined ? d : entry.value;
  });
  def('hash-table-delete!', 2, 2, ([t, k]) => {
    const h = table('hash-table-delete!', t);
    h.map.delete(tableKey(h, k));
    interp.onHashTableChange?.(h);
    return UNSPECIFIED;
  });
  /** @param {Value[]} args @param {string} name @returns {boolean} */
  const contains = ([t, k], name) => {
    const h = table(name, t);
    return h.map.has(tableKey(h, k));
  };
  def('hash-table-contains?', 2, 2, (args) => contains(args, 'hash-table-contains?'));
  def('hash-table-exists?', 2, 2, (args) => contains(args, 'hash-table-exists?'));
  def('hash-table-count', 1, 1, ([t]) => BigInt(table('hash-table-count', t).map.size));
  def('hash-table-size', 1, 1, ([t]) => BigInt(table('hash-table-size', t).map.size));
  def('hash-table-keys', 1, 1, ([t]) => list([...table('hash-table-keys', t).map.values()].map((e) => e.key)));
  def('hash-table-values', 1, 1, ([t]) => list([...table('hash-table-values', t).map.values()].map((e) => e.value)));
  def('hash-table->alist', 1, 1, ([t]) =>
    list([...table('hash-table->alist', t).map.values()].map((e) => new Pair(e.key, e.value))),
  );
  def('alist->hash-table', 1, 2, ([l, p]) => {
    const h = new HashTable(kindOf(p));
    for (const entry of items('alist->hash-table', l)) {
      const e = pair('alist->hash-table', entry);
      if (!h.map.has(tableKey(h, e.car))) put(h, e.car, e.cdr);
    }
    return h;
  });
  def('hash-table-walk', 2, 2, ([t, f]) => {
    for (const e of [...table('hash-table-walk', t).map.values()]) call(f, [e.key, e.value]);
    return UNSPECIFIED;
  });
  def('hash-table-update!', 3, 4, ([t, k, f, failure]) => {
    const h = table('hash-table-update!', t);
    const entry = h.map.get(tableKey(h, k));
    let current;
    if (entry !== undefined) current = entry.value;
    else if (failure !== undefined) current = call(failure, []);
    else throw new CogError(`hash-table-update!: no key: ${show(k)}`);
    put(h, k, call(f, [current]));
    return UNSPECIFIED;
  });
  def('hash-table-update!/default', 4, 4, ([t, k, f, d]) => {
    const h = table('hash-table-update!/default', t);
    const entry = h.map.get(tableKey(h, k));
    put(h, k, call(f, [entry === undefined ? d : entry.value]));
    return UNSPECIFIED;
  });
  def('hash-table-copy', 1, 2, ([t]) => {
    const h = table('hash-table-copy', t);
    const copy = new HashTable(h.kind);
    for (const [key, entry] of h.map) copy.map.set(key, { ...entry });
    return copy;
  });
  def('hash-table-clear!', 1, 1, ([t]) => {
    const h = table('hash-table-clear!', t);
    h.map.clear();
    interp.onHashTableChange?.(h);
    return UNSPECIFIED;
  });
}

/**
 * @param {Interpreter} interp
 * @param {Def} def
 * @param {Call} call
 */
function installControl(interp, def, call) {
  // cog-lisp's apply takes the list alone: (apply f a b lst) is an arity error.
  interp.applyPrimitive = def('apply', 2, 2, ([fn, args]) => call(fn, items('apply', args)));
  def('values', 0, Infinity, (args) => (args.length === 1 ? args[0] : new Values(args)));
  def('call-with-values', 2, 2, ([producer, consumer]) => {
    const v = call(producer, []);
    return call(consumer, v instanceof Values ? v.items : [v]);
  });
  // The hooks lib/core.lisp reaches through Smalltalk in cog-lisp, for its
  // restart-case, make-parameter and parameterize, and its setters.
  def('%restart-case', 2, 2, ([thunk, specs]) =>
    interp.restartCase(
      proc('%restart-case', thunk),
      items('%restart-case', specs).map((spec) => {
        if (!(spec instanceof Pair) || !(spec.car instanceof Sym)) throw new CogError(`%restart-case: not a restart: ${show(spec)}`);
        return [spec.car, proc('%restart-case', spec.cdr)];
      }),
    ),
  );
  def('%dynamic-ref', 2, 2, ([key, fallback]) => interp.dynamicRef(key, fallback));
  def('%dynamic-bind', 3, 3, ([keys, values, thunk]) =>
    interp.dynamicBind(items('%dynamic-bind', keys), items('%dynamic-bind', values), proc('%dynamic-bind', thunk)),
  );
  def('%procedure-name', 1, 1, ([p]) => new MString(proc('%procedure-name', p).name ?? 'anonymous'));
  def('%set-procedure-documentation!', 2, 2, ([p, doc]) => {
    proc('%set-procedure-documentation!', p).doc = doc instanceof MString ? doc.text : null;
    return UNSPECIFIED;
  });
  def('dynamic-wind', 3, 3, ([before, thunk, after]) => {
    call(before, []);
    let pending = false;
    try {
      return call(thunk, []);
    } catch (error) {
      pending = error instanceof Pending;
      throw error;
    } finally {
      // A pending host call suspends this scope for datum replay; it is not
      // an unwind. Closing live handles here destroys the pending request.
      if (!pending) call(after, []);
    }
  });

  /** Built-in setters, for SRFI 17's `(set! (proc arg ...) v)`. */
  const setters = new Map([
    ['car', 'set-car!'],
    ['cdr', 'set-cdr!'],
    ['vector-ref', 'vector-set!'],
    ['string-ref', 'string-set!'],
    ['hash-table-ref', 'hash-table-set!'],
  ]);
  // (set! (hash-table-ref/default h k d) v) has the default among its arguments.
  const setDefaulted = new Primitive(
    'hash-table-set!',
    ([h, k, _d, v]) => interp.apply(interp.cell(sym('hash-table-set!')).value, [h, k, v]),
    4,
    4,
  );
  /** @param {Procedure} procedure @returns {boolean} whether its setter is built in */
  const builtInSetter = (procedure) =>
    procedure instanceof Primitive && (setters.has(procedure.name ?? '') || procedure.name === 'hash-table-ref/default');
  def('setter', 1, 1, ([p]) => {
    const procedure = proc('setter', p);
    if (procedure.setter !== null) return procedure.setter;
    if (procedure instanceof Primitive && procedure.name === 'hash-table-ref/default') return setDefaulted;
    const name = procedure instanceof Primitive ? setters.get(procedure.name ?? '') : undefined;
    if (name !== undefined) {
      const found = interp.cell(sym(name));
      if (found.bound) return found.value;
    }
    throw new CogError(`setter: no setter for ${show(p)}`);
  });
  // SRFI 17: setter has a setter of its own, so `(set! (setter f) g)` gives f one.
  // As in cog-lisp, a built-in getter's setter is fixed.
  /** @type {Procedure} */ (interp.cell(sym('setter')).value).setter = new Primitive(
    'set-setter!',
    ([p, s]) => {
      const procedure = proc('setter', p);
      if (builtInSetter(procedure)) throw new CogError(`setter: the setter of ${procedure.name} is built in`);
      procedure.setter = proc('setter', s);
      return UNSPECIFIED;
    },
    2,
    2,
  );
  def('getter-with-setter', 2, 2, ([get, set]) => {
    const g = proc('getter-with-setter', get);
    const copy =
      g instanceof Closure ? new Closure(g.lambda, g.frame) : g instanceof Primitive ? new Primitive(/** @type {string} */ (g.name), g.fn, g.min, g.max) : g;
    copy.setter = proc('getter-with-setter', set);
    return copy;
  });

  def('error', 1, Infinity, ([message, ...irritants]) => {
    const text = message instanceof MString ? message.text : displayString(message);
    return interp.signal(new Condition('LispError', text, list(irritants)), false);
  });
  def('raise', 1, 1, ([x]) => interp.signal(x, false));
  def('raise-continuable', 1, 1, ([x]) => interp.signal(x, true));
  def('with-exception-handler', 2, 2, ([handler, thunk]) => interp.withHandler(proc('with-exception-handler', handler), thunk));
  def('%handler-bind', 2, 2, ([handler, thunk]) => interp.withDecliningHandler(proc('%handler-bind', handler), thunk));
  def('condition?', 1, 1, ([x]) => x instanceof Condition);
  def('error-object?', 1, 1, ([x]) => x instanceof Condition);
  def('error-object-message', 1, 1, ([c]) => {
    if (!(c instanceof Condition)) throw new CogError(`error-object-message: not an error object: ${show(c)}`);
    return new MString(c.message);
  });
  def('error-object-irritants', 1, 1, ([c]) => {
    if (!(c instanceof Condition)) throw new CogError(`error-object-irritants: not an error object: ${show(c)}`);
    return c.irritants;
  });
  def('condition-report', 1, 1, ([c]) => {
    if (!(c instanceof Condition)) return new MString(`uncaught raise: ${show(c)}`);
    return new MString(report(c));
  });
  def('read-error?', 1, 1, ([c]) => c instanceof Condition && c.kind === 'LispReadError');
  def('file-error?', 1, 1, ([c]) => c instanceof Condition && c.kind === 'LispFileError');
  def('invoke-restart', 1, Infinity, ([r, ...args]) => interp.invokeRestart(r, args));
  def('find-restart', 1, 1, ([name]) => interp.findRestart(symbol('find-restart', name)) ?? false);
  def('compute-restarts', 0, 0, () => list([...interp.restarts].reverse().filter((r) => r.active)));
  def('restart-name', 1, 1, ([r]) => {
    if (!(r instanceof Restart)) throw new CogError(`restart-name: not a restart: ${show(r)}`);
    return r.name;
  });
  /** @param {string} name */
  const standardRestart = (name) =>
    def(name, 1, 1, ([v]) => {
      const r = interp.findRestart(sym(name));
      if (r === undefined) throw new CogError(`${name}: no active restart named ${name}`);
      return interp.invokeRestart(r, [v]);
    });
  standardRestart('use-value');
  standardRestart('store-value');
  def('abort', 0, 0, () => {
    const r = interp.findRestart(sym('abort'));
    if (r === undefined) throw new Exit(1);
    return interp.invokeRestart(r, []);
  });
  def('exit', 0, 1, ([code]) => {
    interp.consoleFlush?.();
    throw new Exit(code === undefined || code === true ? 0 : code === false ? 1 : typeof code === 'bigint' ? Number(code) : 1);
  });
  def('reboot', 0, 0, () => {
    interp.consoleFlush?.();
    // The machine cannot restart itself: the page that booted it boots another.
    throw new Reboot();
  });

  def('eval', 1, 2, ([form]) => interp.evalTop(form));
  // cog-lisp's load answers the path of the file it loaded.
  def('load', 1, 1, ([path]) => {
    const name = str('load', path).text;
    const full = interp.resolvePath(name);
    interp.loadFile(name, true, false, 'load');
    return new MString(full);
  });
  def('run-file', 1, 1, ([path]) => {
    const name = str('run-file', path).text;
    const full = interp.resolvePath(name);
    interp.loadFile(name, true, true, 'run-file');
    return new MString(full);
  });
  def('main-module?', 0, 0, () => interp.loadMain[interp.loadMain.length - 1] ?? false);
  def('%resolve-load-path', 2, 2, ([path, who]) =>
    new MString(interp.resolveLoadPath(str('load', path).text, str('load', who).text)));
  def('require', 1, Infinity, ([name]) => {
    // A symbol names a library in lib/; a string names a file beside this one.
    const path = name instanceof Sym ? `${interp.libRoot}/${name.name}.lisp` : interp.resolvePath(str('require', name).text);
    if (!interp.required.has(path)) {
      interp.required.add(path);
      interp.loadFile(path, false, false, null);
    }
    return UNSPECIFIED;
  });
  def('gensym', 0, 1, ([prefix]) => gensym(prefix === undefined ? 'g' : prefix instanceof MString ? prefix.text : displayString(prefix)));
  // (documentation name [doc-type]): Common Lisp's, whose doc-type says
  // which meaning of the name: function for a special form, a macro or a
  // procedure, variable for a variable's value, t (or none) for either. A
  // procedure itself may stand for its name. Any other of Common Lisp's types
  // names nothing wdos documents.
  def('documentation', 1, 2, ([x, type]) => {
    const wanted = type === undefined ? 't' : symbol('documentation', type).name;
    if (!DOC_TYPES.has(wanted)) throw new CogError(`documentation: not a documentation type: ${show(type ?? NIL)}`);
    if (x instanceof Procedure) {
      return x.doc === null || !(wanted === 't' || wanted === 'function') ? false : new MString(x.doc);
    }
    const doc = interp.documentationOf(symbol('documentation', x));
    if (doc === null || !(wanted === 't' || wanted === doc.kind)) return false;
    return new MString(doc.text);
  });
  def('documentation-category', 1, 1, ([x]) => {
    const doc = x instanceof Procedure ? { category: x.category } : interp.documentationOf(symbol('documentation-category', x));
    return doc === null || doc.category === null ? false : new MString(doc.category);
  });
  def('procedure-documentation', 1, 1, ([p]) => {
    const doc = proc('procedure-documentation', p).doc;
    return doc === null ? false : new MString(doc);
  });
  def('macroexpand-1', 1, 1, ([form]) => {
    if (!(form instanceof Pair)) return form;
    const macro = interp.macroOf(form.car, interp.top);
    return macro === null ? form : strip(interp.expand(macro, form, interp.top));
  });
  def('macroexpand', 1, 1, ([form]) => {
    let f = form;
    for (;;) {
      if (!(f instanceof Pair)) return f;
      const macro = interp.macroOf(f.car, interp.top);
      if (macro === null) return strip(f);
      f = interp.expand(macro, f, interp.top);
    }
  });
}

/**
 * The full text of a condition: its message and its irritants, written.
 *
 * @param {Condition} c the condition
 * @returns {string} what the REPL prints after `error: `
 */
export function report(c) {
  const irritants = listItems(c.irritants) ?? [];
  return [c.message, ...irritants.map(writeString)].join(' ');
}

/**
 * @param {Interpreter} interp
 * @param {Def} def
 * @param {Call} call
 */
function installPorts(interp, def, call) {
  /** @param {string} who @param {Value} p @returns {OutputPort | TerminalPort} */
  const outPort = (who, p) => {
    if (p === undefined) p = interp.output;
    interp.checkTerminal?.(p, 2);
    if (!(p instanceof OutputPort || p instanceof TerminalPort)) throw new CogError(`${who}: not an output port: ${show(p)}`);
    if (p.binary) throw new CogError(`${who}: not a textual output port`);
    return p;
  };
  /** @param {string} who @param {Value} p @returns {InputPort} */
  const inPort = (who, p) => {
    if (p === undefined) p = interp.input;
    interp.checkTerminal?.(p, 1);
    if (!(p instanceof InputPort)) throw new CogError(`${who}: not an input port: ${show(p)}`);
    if (p.binary) throw new CogError(`${who}: not a textual input port`);
    return p;
  };
  /**
   * The console's next line, added to the current input when its text is used
   * up: a read with no port at the prompt reads what a person types. A line
   * still being typed stops the form (`Pending`), and the kernel runs the form
   * again from where it asked.
   *
   * @param {InputPort} port the port about to be read
   * @returns {void}
   */
  const refillConsole = (port) => {
    if (interp.refillTerminal?.(port)) return;
    if (port !== interp.consoleInput || interp.readLine === null) return;
    if (port.pos < port.chars.length) return;
    const line = interp.readLine();
    if (line === null) return;
    port.chars.push(...Array.from(line), '\n');
  };
  def('display', 1, 2, ([x, p]) => {
    outPort('display', p).write(displayString(x));
    return UNSPECIFIED;
  });
  def('write', 1, 2, ([x, p]) => {
    outPort('write', p).write(writeString(x));
    return UNSPECIFIED;
  });
  def('write-shared', 1, 2, ([x, p]) => {
    outPort('write-shared', p).write(writeString(x));
    return UNSPECIFIED;
  });
  def('newline', 0, 1, ([p]) => {
    outPort('newline', p).write('\n');
    return UNSPECIFIED;
  });
  def('write-string', 1, 2, ([s, p]) => {
    outPort('write-string', p).write(str('write-string', s).text);
    return UNSPECIFIED;
  });
  def('write-char', 1, 2, ([c, p]) => {
    outPort('write-char', p).write(String.fromCodePoint(chr('write-char', c).code));
    return UNSPECIFIED;
  });
  def('current-output-port', 0, 0, () => interp.output);
  def('current-error-port', 0, 0, () => interp.output);
  def('current-input-port', 0, 0, () => interp.input);
  def('open-output-string', 0, 0, () => new OutputPort(null));
  def('get-output-string', 1, 1, ([p]) => new MString(outPort('get-output-string', p).chunks.join('')));
  def('with-output-to-string', 1, 1, ([thunk]) => {
    const saved = interp.output;
    const port = new OutputPort(null);
    interp.output = port;
    try {
      call(thunk, []);
    } finally {
      interp.output = saved;
    }
    return new MString(port.chunks.join(''));
  });
  def('open-input-string', 1, 1, ([s]) => new InputPort(str('open-input-string', s).text));
  def('read', 0, 1, ([p]) => {
    const port = inPort('read', p);
    refillConsole(port);
    for (;;) {
      const start = port.pos;
      try { return read(port); }
      catch (error) {
        if (!(error instanceof CogError) || !error.incomplete || !interp.terminalPorts.has(port)) throw error;
        const before = port.chars.length;
        port.pos = before;
        try { interp.refillTerminal?.(port); }
        finally { port.pos = start; }
        if (port.chars.length === before) throw error;
      }
    }
  });
  def('read-char', 0, 1, ([p]) => {
    const port = inPort('read-char', p);
    refillConsole(port);
    const c = port.chars[port.pos];
    if (c === undefined) return EOF;
    port.pos += 1;
    return char(/** @type {number} */ (c.codePointAt(0)));
  });
  def('peek-char', 0, 1, ([p]) => {
    const port = inPort('peek-char', p);
    refillConsole(port);
    const c = port.chars[port.pos];
    return c === undefined ? EOF : char(/** @type {number} */ (c.codePointAt(0)));
  });
  def('read-line', 0, 1, ([p]) => {
    const port = inPort('read-line', p);
    refillConsole(port);
    if (port.pos >= port.chars.length) return EOF;
    let line = '';
    while (port.pos < port.chars.length && port.chars[port.pos] !== '\n') {
      line += port.chars[port.pos];
      port.pos += 1;
    }
    if (port.pos < port.chars.length) port.pos += 1;
    return new MString(line);
  });
  def('read-string', 1, 2, ([k, p]) => {
    const port = inPort('read-string', p);
    refillConsole(port);
    if (port.pos >= port.chars.length) return EOF;
    const n = index('read-string', k);
    const text = port.chars.slice(port.pos, port.pos + n).join('');
    port.pos = Math.min(port.chars.length, port.pos + n);
    return new MString(text);
  });
  def('char-ready?', 0, 1, ([p]) => {
    const port = inPort('char-ready?', p);
    // The console has nothing to read until a line has been typed, and asking
    // for one would open the editor and wait.
    return port.pos < port.chars.length || (port !== interp.consoleInput && !interp.terminalPorts.has(port));
  });
  def('eof-object', 0, 0, () => EOF);
  def('eof-object?', 1, 1, ([x]) => x === EOF);
  /* Files, through the host's hooks. An output file port gathers its text and
     writes the file when it is closed. */
  /** @type {WeakMap<OutputPort, string>} */
  const filePorts = new WeakMap();
  /**
   * The words a host's failure gives, when it gives any (`reason`), else ours.
   *
   * @param {unknown} error what the host's hook threw
   * @param {string} fallback the words to use when it says nothing
   * @returns {string} the words
   */
  const reasonOf = (error, fallback) => {
    const reason = /** @type {{reason?: unknown}} */ (error)?.reason;
    return typeof reason === 'string' ? reason : fallback;
  };
  /** @param {string} who @param {Value} path @returns {string} the file's text */
  const readText = (who, path) => {
    const name = str(who, path).text;
    try {
      return interp.readFile(interp.resolvePath(name));
    } catch (error) {
      if (error instanceof Transfer) throw error;
      if (error instanceof CogError) throw error;
      throw new CogError(`${who}: ${reasonOf(error, 'file not found')}: ${name}`, 'LispFileError');
    }
  };
  /** @param {string} who @param {Value} path @returns {OutputPort} a port that writes the file when closed */
  const openOut = (who, path) => {
    const live = interp.openTerminal?.(interp.resolvePath(str(who, path).text), 2);
    if (live instanceof OutputPort) return live;
    const port = new OutputPort(null);
    filePorts.set(port, interp.resolvePath(str(who, path).text));
    return port;
  };
  /** @param {Value} p the port to close: an output file port writes its file */
  const close = (p) => {
    if (interp.closeTerminal?.(p)) return UNSPECIFIED;
    if (!(p instanceof OutputPort)) return UNSPECIFIED;
    const path = filePorts.get(p);
    if (path === undefined) return UNSPECIFIED;
    filePorts.delete(p);
    try {
      interp.writeFile(path, p.chunks.join(''));
    } catch (error) {
      if (error instanceof Transfer) throw error;
      throw new CogError(`close-port: ${reasonOf(error, 'cannot write file')}: ${path}`, 'LispFileError');
    }
    return UNSPECIFIED;
  };
  def('close-port', 1, 1, ([p]) => close(p));
  def('close-input-port', 1, 1, ([p]) => { interp.closeTerminal?.(p); return UNSPECIFIED; });
  def('close-output-port', 1, 1, ([p]) => close(p));
  /** @param {string} who caller @param {Value} path file @returns {InputPort} input port */
  const openIn = (who, path) => {
    const live = interp.openTerminal?.(interp.resolvePath(str(who, path).text), 1);
    return live instanceof InputPort ? live : new InputPort(readText(who, path));
  };
  def('open-input-file', 1, 1, ([path]) => openIn('open-input-file', path));
  def('open-output-file', 1, 1, ([path]) => openOut('open-output-file', path));
  def('call-with-input-file', 2, 2, ([path, f]) => {
    const port = openIn('call-with-input-file', path);
    let pending = false;
    try { return call(f, [port]); }
    catch (error) { pending = error instanceof Pending; throw error; }
    finally { if (!pending) interp.closeTerminal?.(port); }
  });
  def('call-with-output-file', 2, 2, ([path, f]) => {
    const port = openOut('call-with-output-file', path);
    try { const value = call(f, [port]); close(port); return value; }
    catch (error) { if (!(error instanceof Pending)) interp.closeTerminal?.(port); throw error; }
  });
  def('with-input-from-file', 2, 2, ([path, thunk]) => {
    const saved = interp.input;
    const port = openIn('with-input-from-file', path);
    interp.input = port;
    let pending = false;
    try {
      return call(thunk, []);
    } catch (error) {
      pending = error instanceof Pending;
      throw error;
    } finally {
      interp.input = saved;
      if (!pending) interp.closeTerminal?.(port);
    }
  });
  def('with-output-to-file', 2, 2, ([path, thunk]) => {
    const saved = interp.output;
    const port = openOut('with-output-to-file', path);
    interp.output = port;
    let value;
    try {
      value = call(thunk, []);
    } catch (error) {
      if (!(error instanceof Pending)) interp.closeTerminal?.(port);
      throw error;
    } finally {
      interp.output = saved;
    }
    close(port);
    return value;
  });
  def('file-exists?', 1, 1, ([path]) => interp.fileExists(interp.resolvePath(str('file-exists?', path).text)));
  def('delete-file', 1, 1, ([path]) => {
    const name = str('delete-file', path).text;
    try {
      interp.deleteFile(interp.resolvePath(name));
    } catch (error) {
      if (error instanceof Transfer) throw error;
      throw new CogError(`delete-file: ${reasonOf(error, 'cannot delete file')}: ${name}`, 'LispFileError');
    }
    return UNSPECIFIED;
  });
  def('current-load-path', 0, 0, () => {
    const path = interp.loadPaths[interp.loadPaths.length - 1];
    return path === undefined ? false : new MString(path);
  });
  def('command-line', 0, 0, () => list(interp.commandLine.map((a) => new MString(a))));
}

/**
 * The hooks the vendored Lisp reaches through Smalltalk upstream.
 *
 * @param {Interpreter} interp
 * @param {Def} def
 */
function installHooks(interp, def) {
  def('lc-identifier?', 1, 1, ([x]) => isIdentifier(x));
  def('lc-id-symbol', 1, 1, ([x]) => (x instanceof Alias ? x.base : x));
  def('lc-id-is?', 2, 2, ([x, name]) => x === name || (x instanceof Alias && x.base === name));
  def('lc-binding', 2, 2, ([id, scope]) => interp.resolve(id, scope));
  def('lc-items', 1, 1, ([x]) => {
    if (x === NIL) return NIL;
    if (!(x instanceof Pair)) throw new CogError(`bad syntax: expected a list: ${show(x)}`, 'LispCompileError');
    if (listItems(x) === null) throw new CogError(`bad syntax: improper list: ${show(x)}`, 'LispCompileError');
    return x;
  });
  def('lc-show', 1, 1, ([x]) => new MString(show(x)));
  def('lc-strip', 1, 1, ([x]) => strip(x));
  def('lc-error', 1, 1, ([m]) => {
    throw new CogError(m instanceof MString ? m.text : displayString(m), 'LispCompileError');
  });
  def('lc-map', 2, 2, ([f, l]) => list((listItems(l) ?? []).map((x) => interp.apply(f, [x]))));
  def('lc-map2', 3, 3, ([f, a, b]) => {
    const xs = listItems(a) ?? [];
    const ys = listItems(b) ?? [];
    const n = Math.min(xs.length, ys.length);
    return list(Array.from({ length: n }, (_, i) => interp.apply(f, [xs[i], ys[i]])));
  });
  def('%make-syntax', 2, 2, ([name, expander]) => new Macro(symbol('%make-syntax', name).name, 'syntax-rules', expander));
  def('%make-alias', 2, 2, ([id, env]) => new Alias(id, env));
  def('%global-bound?', 1, 1, ([s]) => {
    const cell = interp.globals.get(symbol('%global-bound?', s));
    return cell !== undefined && (cell.bound || cell.macro !== null);
  });
  // Whether a name is a global macro, as Common Lisp's macro-function: true
  // for cond, false for if. guard is a derived form this evaluator keeps as a
  // special form (lib/README.md), so it answers true too, as the compiler's
  // derived forms do.
  def('%global-macro?', 1, 1, ([s]) => {
    const name = symbol('%global-macro?', s);
    const cell = interp.globals.get(name);
    return (cell !== undefined && cell.macro !== null) || name.name === 'guard';
  });
  def('%condition-kind?', 2, 2, ([c, kind]) => {
    if (!(c instanceof Condition)) return false;
    const k = symbol('%condition-kind?', kind).name;
    return k === c.kind || k === 'LispError' || k === 'Error';
  });
}
