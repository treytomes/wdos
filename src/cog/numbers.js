/**
 * cog-lisp's numeric tower, for the reference evaluator.
 *
 * An exact integer is a `bigint` of any size, an exact fraction a {@link Ratio}
 * in lowest terms, and a float a `number`. Arithmetic stays exact until a float
 * joins it, exact division by zero is an error, float division by zero gives
 * IEEE's answer, and a float prints as cog-lisp (Pharo) prints it: `123.0`,
 * `0.1`, `1.0e100`, `1.0e-7`, `-0.0`, `+inf.0`, `+nan.0`.
 */

import { Char, MString, Ratio } from './values.js';
import { CogError } from './errors.js';

/** @typedef {import('./values.js').Value} Value */
/** @typedef {bigint | number | Ratio} Num */

/**
 * @param {Value} x a value
 * @returns {x is Num} whether it is a number
 */
export function isNumber(x) {
  return typeof x === 'bigint' || typeof x === 'number' || x instanceof Ratio;
}

/**
 * @param {Num} x a number
 * @returns {boolean} whether it is exact
 */
export function isExact(x) {
  return typeof x !== 'number';
}

/**
 * @param {Value} x a value
 * @returns {boolean} whether it is an integer, exact or not: `2.0` is one
 */
export function isInteger(x) {
  return typeof x === 'bigint' || (typeof x === 'number' && Number.isInteger(x));
}

/**
 * The words cog-lisp uses for a value that is not a number. A string or a
 * character gets Pharo's words, which is what cog-lisp shows for `(+ 1 "3")`.
 *
 * @param {Value} x the offending value
 * @param {(x: Value) => string} show the printer for messages
 * @returns {string} the end of the message
 */
export function notANumber(x, show) {
  if (x instanceof MString || x instanceof Char) return 'not a number: a string or a character';
  return `not a number: ${show(x)}`;
}

/**
 * The fraction n/d in lowest terms, or an integer when it is whole.
 *
 * @param {bigint} n the numerator
 * @param {bigint} d the denominator, not zero
 * @returns {bigint | Ratio} the exact number
 */
export function makeRatio(n, d) {
  if (d === 0n) throw new CogError('division by zero', 'ZeroDivide');
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const g = gcd(n < 0n ? -n : n, d);
  if (g !== 1n) {
    n /= g;
    d /= g;
  }
  return d === 1n ? n : new Ratio(n, d);
}

/**
 * @param {bigint} a a non-negative integer
 * @param {bigint} b a non-negative integer
 * @returns {bigint} their greatest common divisor
 */
export function gcd(a, b) {
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

/**
 * @param {Num} x a number
 * @returns {number} the float nearest to it
 */
export function toFloat(x) {
  if (typeof x === 'number') return x;
  if (typeof x === 'bigint') return Number(x);
  return ratioToFloat(x);
}

/**
 * A fraction as the nearest float, a tie going to the even one, as Pharo's
 * Fraction>>asFloat and Common Lisp's float have it. Dividing the two parts
 * as floats would round twice, and lose a part past the float range.
 *
 * @param {Ratio} r the fraction
 * @returns {number} the float
 */
function ratioToFloat(r) {
  const negative = r.num < 0n;
  const n = negative ? -r.num : r.num;
  const d = r.den;
  const signed = (/** @type {number} */ v) => (negative ? -v : v);
  // q = n / (d * 2^e), rounded, has 53 bits; at the bottom of the range e
  // stops at -1074 and q has fewer, a subnormal.
  let e = n.toString(2).length - d.toString(2).length - 53;
  for (;;) {
    if (e > 971) return signed(Infinity);
    const at = Math.max(e, -1074);
    const [num, den] = at < 0 ? [n << BigInt(-at), d] : [n, d << BigInt(at)];
    let q = num / den;
    if (q >= 2n ** 53n) {
      e += 1;
      continue;
    }
    const twice = (num % den) * 2n;
    if (twice > den || (twice === den && (q & 1n) === 1n)) q += 1n;
    // Rounding up to 2^53 is 2^52 at the next exponent.
    const exponent = q === 2n ** 53n ? at + 1 : at;
    if (exponent > 971) return signed(Infinity);
    return signed(Number(q === 2n ** 53n ? 2n ** 52n : q) * 2 ** exponent);
  }
}

/**
 * @param {Num} x a number
 * @returns {[bigint, bigint]} its numerator and denominator, for an exact number
 */
function parts(x) {
  if (typeof x === 'bigint') return [x, 1n];
  if (x instanceof Ratio) return [x.num, x.den];
  throw new Error('parts of a float');
}

/**
 * @param {Num} a a number
 * @param {Num} b a number
 * @returns {Num} their sum
 */
export function add(a, b) {
  if (typeof a === 'number' || typeof b === 'number') return toFloat(a) + toFloat(b);
  if (typeof a === 'bigint' && typeof b === 'bigint') return a + b;
  const [an, ad] = parts(a);
  const [bn, bd] = parts(b);
  return makeRatio(an * bd + bn * ad, ad * bd);
}

/**
 * @param {Num} a a number
 * @returns {Num} its negation
 */
export function negate(a) {
  if (typeof a === 'number') return -a;
  if (typeof a === 'bigint') return -a;
  return new Ratio(-a.num, a.den);
}

/**
 * @param {Num} a a number
 * @param {Num} b a number
 * @returns {Num} a minus b
 */
export function sub(a, b) {
  return add(a, negate(b));
}

/**
 * @param {Num} a a number
 * @param {Num} b a number
 * @returns {Num} their product
 */
export function mul(a, b) {
  if (typeof a === 'number' || typeof b === 'number') return toFloat(a) * toFloat(b);
  if (typeof a === 'bigint' && typeof b === 'bigint') return a * b;
  const [an, ad] = parts(a);
  const [bn, bd] = parts(b);
  return makeRatio(an * bn, ad * bd);
}

/**
 * @param {Num} a a number
 * @param {Num} b a number
 * @returns {Num} a divided by b
 * @throws {CogError} for an exact division by zero
 */
export function div(a, b) {
  if (typeof a === 'number' || typeof b === 'number') return toFloat(a) / toFloat(b);
  const [an, ad] = parts(a);
  const [bn, bd] = parts(b);
  if (bn === 0n) throw new CogError('division by zero', 'ZeroDivide');
  return makeRatio(an * bd, ad * bn);
}

/**
 * Compare two numbers.
 *
 * @param {Num} a a number
 * @param {Num} b a number
 * @returns {number} negative, zero or positive, or `NaN` when either is a NaN
 */
export function compare(a, b) {
  if (typeof a === 'number' || typeof b === 'number') {
    const x = toFloat(a);
    const y = toFloat(b);
    if (Number.isNaN(x) || Number.isNaN(y)) return NaN;
    // An infinity against a big exact number: the float decides.
    return x < y ? -1 : x > y ? 1 : exactCompareIfBoth(a, b);
  }
  const [an, ad] = parts(a);
  const [bn, bd] = parts(b);
  const l = an * bd;
  const r = bn * ad;
  return l < r ? -1 : l > r ? 1 : 0;
}

/**
 * Two numbers whose floats are equal: equal, unless one is exact and finer
 * than a float can show, which this reference does not distinguish.
 *
 * @param {Num} _a a number
 * @param {Num} _b a number
 * @returns {number} zero
 */
function exactCompareIfBoth(_a, _b) {
  return 0;
}

/**
 * @param {Num} x a number
 * @returns {number} its sign: -1, 0 or 1 (`NaN` for a NaN)
 */
export function sign(x) {
  if (typeof x === 'number') return Number.isNaN(x) ? NaN : x < 0 ? -1 : x > 0 ? 1 : 0;
  const n = typeof x === 'bigint' ? x : x.num;
  return n < 0n ? -1 : n > 0n ? 1 : 0;
}

/**
 * The exact number equal to a float.
 *
 * @param {Num} x a number
 * @returns {bigint | Ratio} it, exactly
 * @throws {CogError} for an infinity or a NaN
 */
export function toExact(x) {
  if (typeof x !== 'number') return x;
  if (!Number.isFinite(x)) throw new CogError(`no exact value for ${numberToString(x)}`);
  if (Number.isInteger(x)) return BigInt(x);
  let d = 1n;
  let m = x;
  while (!Number.isInteger(m)) {
    m *= 2;
    d *= 2n;
  }
  return makeRatio(BigInt(m), d);
}

/**
 * The largest integer whose square is not above n.
 *
 * @param {bigint} n a non-negative integer
 * @returns {bigint} its integer square root
 */
export function isqrt(n) {
  if (n < 2n) return n;
  let x = BigInt(Math.floor(Math.sqrt(Number(n))));
  // Newton's method from the float's guess, corrected both ways.
  for (;;) {
    const y = (x + n / x) >> 1n;
    if (y >= x) break;
    x = y;
  }
  while (x * x > n) x -= 1n;
  while ((x + 1n) * (x + 1n) <= n) x += 1n;
  return x;
}

/**
 * Round a fraction to an integer.
 *
 * @param {Ratio} r the fraction
 * @param {'floor' | 'ceiling' | 'truncate' | 'round'} mode how to round
 * @returns {bigint} the integer
 */
export function roundRatio(r, mode) {
  const { num, den } = r;
  let q = num / den; // truncates toward zero
  const negative = num < 0n;
  if (mode === 'floor' && negative) q -= 1n;
  else if (mode === 'ceiling' && !negative) q += 1n;
  else if (mode === 'round') {
    const twice = 2n * (num - q * den); // twice the remainder, with num's sign
    const absTwice = twice < 0n ? -twice : twice;
    if (absTwice > den || (absTwice === den && q % 2n !== 0n)) q += negative ? -1n : 1n;
  }
  return q;
}

/**
 * Round a float half to even, as R7RS `round` does.
 *
 * @param {number} x the float
 * @returns {number} the nearest integer, a half going to the even one
 */
export function roundEven(x) {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

/**
 * Print a number as cog-lisp does.
 *
 * @param {Num} x the number
 * @param {number} [radix] 2, 8, 10 or 16
 * @returns {string} its text
 */
export function numberToString(x, radix = 10) {
  if (typeof x === 'bigint') return x.toString(radix);
  if (x instanceof Ratio) return `${x.num.toString(radix)}/${x.den.toString(radix)}`;
  if (Number.isNaN(x)) return '+nan.0';
  if (x === Infinity) return '+inf.0';
  if (x === -Infinity) return '-inf.0';
  if (Object.is(x, -0)) return '-0.0';
  // Pharo writes plain digits from 1.0e-4 up to below 1.0e6, and an exponent
  // outside that: 123456.5 but 1.2345675e6, 0.0001 but 1.0e-5.
  const abs = Math.abs(x);
  const text = abs !== 0 && (abs >= 1e6 || abs < 1e-4) ? x.toExponential() : String(x);
  if (!text.includes('e')) return text.includes('.') ? text : `${text}.0`;
  // JavaScript writes 1e+100 and 1.5e-7; Pharo writes 1.0e100 and 1.5e-7.
  const [mantissa = '', exponent = ''] = text.split('e');
  const m = mantissa.includes('.') ? mantissa : `${mantissa}.0`;
  return `${m}e${exponent.replace('+', '')}`;
}

/** What {@link parseNumber} answers: a number, or a read error's words. */
/** @typedef {{ value: Num } | { error: string }} Parsed */

const RADIX_DIGITS = { 2: '[01]', 8: '[0-7]', 10: '[0-9]', 16: '[0-9a-f]' };

/**
 * Read a number's text, prefixes and all.
 *
 * @param {string} text the token
 * @param {number} [defaultRadix] the radix with no `#x`, `#b`, `#o` or `#d`
 * @returns {Parsed | null} the number, a read error, or `null` when the text is not a number
 */
export function parseNumber(text, defaultRadix = 10) {
  let radix = 0;
  /** @type {'e' | 'i' | null} */
  let exactness = null;
  let rest = text;
  while (rest.startsWith('#')) {
    const p = rest.charAt(1).toLowerCase();
    if ('xbod'.includes(p) && p !== '') {
      if (radix !== 0) return { error: 'unknown # syntax' };
      radix = { x: 16, b: 2, o: 8, d: 10 }[/** @type {'x' | 'b' | 'o' | 'd'} */ (p)];
    } else if (p === 'e' || p === 'i') {
      if (exactness !== null) return { error: 'unknown # syntax' };
      exactness = p;
    } else {
      return text === rest ? null : { error: 'unknown # syntax' };
    }
    rest = rest.slice(2);
  }
  const prefixed = rest !== text;
  const r = radix || defaultRadix;
  const parsed = parseUnprefixed(rest, r, exactness === 'e');
  if (parsed === null) return prefixed ? { error: 'unknown # syntax' } : null;
  if ('error' in parsed) return parsed;
  const { value } = parsed;
  if (exactness === 'e') {
    if (typeof value === 'number' && !Number.isFinite(value)) return { error: 'unknown # syntax' };
    return { value: toExact(value) };
  }
  if (exactness === 'i') return { value: toFloat(value) };
  return parsed;
}

/**
 * @param {string} text the token after its prefixes
 * @param {number} radix the radix
 * @param {boolean} exact whether a decimal is read exactly as written
 * @returns {Parsed | null} what it reads as
 */
function parseUnprefixed(text, radix, exact) {
  const digit = RADIX_DIGITS[/** @type {2 | 8 | 10 | 16} */ (radix)];
  const lower = text.toLowerCase();
  if (/^[+-](inf|nan)\.0$/u.test(lower)) {
    return { value: lower.endsWith('inf.0') ? (lower.startsWith('-') ? -Infinity : Infinity) : NaN };
  }
  if (new RegExp(`^[+-]?${digit}+$`, 'u').test(lower)) return { value: parseBig(lower, radix) };
  const ratio = new RegExp(`^([+-]?${digit}+)/(${digit}+)$`, 'u').exec(lower);
  if (ratio !== null) {
    const n = parseBig(ratio[1] ?? '', radix);
    const d = parseBig(ratio[2] ?? '', radix);
    if (d === 0n) return { error: `division by zero: ${text}` };
    return { value: makeRatio(n, d) };
  }
  if (radix !== 10) return null;
  const decimal = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/u.exec(lower);
  if (decimal === null) return null;
  const [, signText = '', whole = '', fraction = '', exponent] = decimal;
  if (whole === '' && fraction === '') return null;
  if (!lower.includes('.') && exponent === undefined) return null;
  if (exact) {
    // #e1.1 is 11/10, the decimal as written, not the float nearest to it.
    const digits = BigInt(`${whole}${fraction}` || '0');
    const scale = BigInt(exponent ?? '0') - BigInt(fraction.length);
    const signed = signText === '-' ? -digits : digits;
    return { value: scale >= 0n ? signed * 10n ** scale : makeRatio(signed, 10n ** -scale) };
  }
  return { value: Number(lower) };
}

/**
 * @param {string} text digits with an optional sign
 * @param {number} radix their radix
 * @returns {bigint} the integer
 */
function parseBig(text, radix) {
  const negative = text.startsWith('-');
  const digits = text.replace(/^[+-]/u, '');
  let n = 0n;
  const r = BigInt(radix);
  for (const c of digits) n = n * r + BigInt(Number.parseInt(c, radix));
  return negative ? -n : n;
}
