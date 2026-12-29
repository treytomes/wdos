/** Transitional generated-host numeric adapters. Arithmetic/rounding algorithms
 * remain the independent reference implementation, not a second numeric tower.
 * No interpreter, I/O, platform capability or resumable condition machinery. */
import { Ratio } from '../cog/values.js';
import { CogError } from '../cog/errors.js';
import { show } from '../cog/printer.js';
import { isNumber, isInteger, isExact, notANumber, makeRatio, add, sub, negate, mul, div,
  compare, sign, toFloat, toExact } from '../cog/numbers.js';

/** @param {number} actual @param {number} minimum @param {number} [maximum] */
function checkArity(actual, minimum, maximum = minimum) {
  if (actual < minimum || actual > maximum) throw new TypeError('host-js: procedure arity');
}
/** @param {string} who @param {any} value @returns {import('../cog/numbers.js').Num} */
function number(who, value) {
  if (!isNumber(value)) throw new CogError(`${who}: ${notANumber(value, show)}`);
  return value;
}
/** Emitter-only normalized exact literal construction. @param {bigint} n @param {bigint} d */
export function literalRatio(n, d) { return makeRatio(n, d); }
/** @param {any[]} args */
export function numberAdd(...args) { return args.reduce((acc, value) => add(acc, number('+', value)), /** @type {import('../cog/numbers.js').Num} */(0n)); }
/** @param {any[]} args */
export function numberMultiply(...args) { return args.reduce((acc, value) => mul(acc, number('*', value)), /** @type {import('../cog/numbers.js').Num} */(1n)); }
/** @param {any[]} args */
export function numberSubtract(...args) {
  checkArity(args.length, 1, Infinity);
  const first = number('-', args[0]);
  return args.length === 1 ? negate(first) : args.slice(1).reduce((acc, value) => sub(acc, number('-', value)), first);
}
/** @param {any[]} args */
export function numberDivide(...args) {
  checkArity(args.length, 1, Infinity);
  const first = number('/', args[0]);
  return args.length === 1 ? div(1n, first) : args.slice(1).reduce((acc, value) => div(acc, number('/', value)), first);
}
/** Validate every operand before any comparison may short-circuit, like reference.
 * @param {string} who @param {any[]} args @param {(order:number)=>boolean} holds */
function comparison(who, args, holds) {
  checkArity(args.length, 1, Infinity);
  const numbers = args.map(value => number(who, value));
  for (let i = 0; i + 1 < numbers.length; i++) {
    if (!holds(compare(/** @type {import('../cog/numbers.js').Num} */(numbers[i]),
      /** @type {import('../cog/numbers.js').Num} */(numbers[i + 1])))) return false;
  }
  return true;
}
/** @param {any[]} args */
export function numberEqual(...args) { return comparison('=', args, order => order === 0); }
/** @param {any[]} args */
export function numberLess(...args) { return comparison('<', args, order => order < 0); }
/** @param {any[]} args */
export function numberGreater(...args) { return comparison('>', args, order => order > 0); }
/** @param {any[]} args */
export function numberLessEqual(...args) { return comparison('<=', args, order => order <= 0); }
/** @param {any[]} args */
export function numberGreaterEqual(...args) { return comparison('>=', args, order => order >= 0); }
/** @param {any} value */
export function numberIs(value) { checkArity(arguments.length, 1); return isNumber(value); }
/** @param {any} value */
export function numberIsInteger(value) { checkArity(arguments.length, 1); return isInteger(value); }
/** @param {any} value */
export function numberIsRational(value) { checkArity(arguments.length, 1); return isNumber(value) && (typeof value !== 'number' || Number.isFinite(value)); }
/** @param {any} value */
export function numberIsExact(value) { checkArity(arguments.length, 1); return isExact(number('exact?', value)); }
/** @param {any} value */
export function numberIsInexact(value) { checkArity(arguments.length, 1); return !isExact(number('inexact?', value)); }
/** @param {any} value */
export function numberIsExactInteger(value) { checkArity(arguments.length, 1); return typeof value === 'bigint'; }
/** @param {any} value */
export function numberIsExactRational(value) { checkArity(arguments.length, 1); return typeof value === 'bigint' || value instanceof Ratio; }
/** @param {any} value */
export function numberIsNaN(value) { checkArity(arguments.length, 1); const n = number('nan?', value); return typeof n === 'number' && Number.isNaN(n); }
/** @param {any} value */
export function numberIsInfinite(value) { checkArity(arguments.length, 1); const n = number('infinite?', value); return n === Infinity || n === -Infinity; }
/** @param {any} value */
export function numberIsFinite(value) { checkArity(arguments.length, 1); const n = number('finite?', value); return typeof n !== 'number' || Number.isFinite(n); }
/** @param {any} value */
export function numberIsZero(value) { checkArity(arguments.length, 1); return sign(number('zero?', value)) === 0; }
/** @param {any} value */
export function numberIsPositive(value) { checkArity(arguments.length, 1); return sign(number('positive?', value)) > 0; }
/** @param {any} value */
export function numberIsNegative(value) { checkArity(arguments.length, 1); return sign(number('negative?', value)) < 0; }
/** @param {any} value */
export function numberInexact(value) { checkArity(arguments.length, 1); return toFloat(number('inexact', value)); }
/** @param {any} value */
export function numberExactToInexact(value) { checkArity(arguments.length, 1); return toFloat(number('exact->inexact', value)); }
/** @param {any} value */
export function numberExact(value) {
  checkArity(arguments.length, 1);
  try { return toExact(number('exact', value)); }
  catch (error) { if (error instanceof CogError) throw new CogError(`exact: ${error.message}`); throw error; }
}
/** @param {any} value */
export function numberInexactToExact(value) { checkArity(arguments.length, 1); return toExact(number('inexact->exact', value)); }
