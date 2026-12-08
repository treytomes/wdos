/**
 * The values a wdos Lisp program moves around, the environment they are bound
 * in, and the two printers.
 *
 * A list is a JavaScript array and the empty list is `[]`; only `#f` is false,
 * exactly as in Scheme. Nothing here knows about a console, a canvas or a
 * browser: a value is data, and the printer is a string.
 *
 * Ported from the Lisp environment in `~/projects/lexicon` (`src/lib/lisp/`),
 * which is the same dialect this OS is meant to speak.
 */

/** A syntax or evaluation failure: what the REPL prints instead of a value. */
export class LispError extends Error {
  /** True when the input could be finished on a later line, as in an unclosed `(`. */
  incomplete;

  /**
   * @param {string} message what went wrong, in words a user can act on
   * @param {boolean} [incomplete=false] whether more input could complete the form
   */
  constructor(message, incomplete = false) {
    super(message);
    this.name = 'LispError';
    this.incomplete = incomplete;
  }
}

/** An identifier. Two symbols are the same name, not the same object. */
/**
 * The line a primitive is running stopped because the filesystem has not
 * answered yet.
 *
 * This is not a Lisp failure and must never become one. The attempt that ends
 * this way is run again, and the second attempt replays the file calls the first
 * one made, so nothing happens twice. It is a plain `Error` rather than a
 * `LispError` because a `guard` catches `LispError` alone and must not be able to
 * swallow the wait.
 */
export class PendingCall extends Error {
  constructor() {
    super('the filesystem has not answered yet');
    this.name = 'PendingCall';
  }
}

export class LSymbol {
  /** @param {string} name the identifier as written */
  constructor(name) {
    this.name = name;
  }
}

/** A character literal, `#\a`, kept apart from a one-character string. */
export class LChar {
  /** @param {string} value the single character */
  constructor(value) {
    this.value = value;
  }
}

/** A raised error, as `guard` binds it to its variable. */
export class LErrorObject {
  /** @param {string} message the message the error was raised with */
  constructor(message) {
    this.message = message;
  }
}

/**
 * One form's evaluation budget: a step count, a wall clock and the output the
 * form printed, so a runaway form cannot lock the console the way it could lock
 * a tab.
 *
 * @typedef {object} Ctx
 * @property {number} steps evaluation steps taken so far
 * @property {number} limit steps this form may take
 * @property {string[]} out what `display`, `write` and `newline` printed
 * @property {number} deadline the clock value past which the form is abandoned
 * @property {() => number} clock the clock the deadline is read against
 */

/**
 * A closure: a parameter list, a body and the environment it was made in.
 *
 * @typedef {object} LProcedure
 * @property {'procedure'} kind discriminates a procedure from the other values
 * @property {string} name what the printer calls it
 * @property {string[]} params the parameters it accepts, all of them
 * @property {LispValue[]} body the forms it evaluates, in order
 * @property {Env} env the environment the body closes over
 */

/**
 * A procedure the host implements: `car`, `+`, `display`, and the rest.
 *
 * @typedef {object} LPrimitive
 * @property {'primitive'} kind discriminates a primitive from the other values
 * @property {string} name the primitive's name, for errors and printing
 * @property {number} min fewest arguments it accepts
 * @property {number} max most arguments it accepts; `Infinity` for a run
 * @property {(args: LispValue[], ctx: Ctx) => LispValue} fn what it does
 */

/**
 * Every value the evaluator can hold. A list is an array of values, so the
 * empty list is `[]` and its head is `car`.
 *
 * @typedef {number | string | boolean | LSymbol | LChar | LErrorObject | LispValue[] | LProcedure | LPrimitive} LispValue
 */

/**
 * One line the session printed or produced: `out` is what a form displayed,
 * `value` is the result the REPL echoes back.
 *
 * @typedef {object} ReplLine
 * @property {'value' | 'out'} kind which of the two the line is
 * @property {string} text the line, without its newline
 */

/**
 * A scope: names defined in it, and the scope it extends. Lookup walks outwards,
 * which is what makes a lambda capture the environment it was made in.
 */
export class Env {
  /** @type {Map<string, LispValue>} */
  #bindings = new Map();

  /** @type {Env | undefined} */
  #parent;

  /** @param {Env} [parent] the enclosing scope, if there is one */
  constructor(parent) {
    this.#parent = parent;
  }

  /**
   * Bind a name in this scope, shadowing anything outside it.
   *
   * @param {string} name the name to bind
   * @param {LispValue} value what it is bound to
   * @returns {void}
   */
  define(name, value) {
    this.#bindings.set(name, value);
  }

  /**
   * The value bound to a name here or in an enclosing scope.
   *
   * @param {string} name the name to look up
   * @returns {LispValue} what it is bound to
   * @throws {LispError} when no scope binds the name
   */
  get(name) {
    const local = this.#bindings.get(name);
    if (local !== undefined) return local;
    if (this.#parent) return this.#parent.get(name);
    throw new LispError(`unbound variable: ${name}`);
  }

  /**
   * Change an existing binding, in this scope or the nearest one that has it.
   *
   * @param {string} name the name to change
   * @param {LispValue} value the new value
   * @returns {void}
   * @throws {LispError} when no scope binds the name
   */
  assign(name, value) {
    if (this.#bindings.has(name)) {
      this.#bindings.set(name, value);
      return;
    }
    if (this.#parent) {
      this.#parent.assign(name, value);
      return;
    }
    throw new LispError(`set!: unbound variable: ${name}`);
  }
}

/** The characters `#\` spells out by name. */
const CHAR_NAMES = new Map([
  [' ', 'space'],
  ['\n', 'newline'],
  ['\t', 'tab'],
  ['\r', 'return'],
]);

/** @param {LispValue} value the value to test @returns {boolean} whether it counts as true */
export function isTruthy(value) {
  return value !== false;
}

/**
 * Whether a value is a symbol, and, when a name is given, that symbol. The
 * `undefined` is for a form's head, which a form of length zero does not have.
 *
 * @param {LispValue | undefined} value the value to test
 * @param {string} [name] the name it must also have
 * @returns {value is LSymbol} whether it is that symbol
 */
export function isSymbol(value, name) {
  return value instanceof LSymbol && (name === undefined || value.name === name);
}

/**
 * Whether a value can be called: a closure or a primitive.
 *
 * @param {LispValue} value the value to test
 * @returns {value is LProcedure | LPrimitive} whether it is a procedure
 */
export function isProcedure(value) {
  if (Array.isArray(value) || typeof value !== 'object' || value === null) return false;
  return 'kind' in value && (value.kind === 'procedure' || value.kind === 'primitive');
}

/**
 * Print a value as code: strings quoted, characters as `#\a`, procedures as
 * `#<procedure name>`.
 *
 * @param {LispValue} value the value to print
 * @returns {string} its printed form, which the reader reads back
 */
export function repr(value) {
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return '+nan.0';
    if (!Number.isFinite(value)) return value > 0 ? '+inf.0' : '-inf.0';
    return Object.is(value, -0) ? '0' : String(value);
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? '#t' : '#f';
  if (value instanceof LSymbol) return value.name;
  if (value instanceof LChar) return `#\\${CHAR_NAMES.get(value.value) ?? value.value}`;
  if (value instanceof LErrorObject) return `#<error ${value.message}>`;
  if (Array.isArray(value)) return `(${value.map(repr).join(' ')})`;
  if (value.kind === 'procedure') return `#<procedure ${value.name}>`;
  return `#<primitive ${value.name}>`;
}

/**
 * Print a value for a person: `display` never quotes a string or a character.
 *
 * @param {LispValue} value the value to print
 * @returns {string} the text to show
 */
export function displayText(value) {
  if (typeof value === 'string') return value;
  if (value instanceof LChar) return value.value;
  return repr(value);
}

/**
 * Structural equality: numbers by value, symbols by name, lists element by
 * element.
 *
 * @param {LispValue | undefined} a one value
 * @param {LispValue | undefined} b the other
 * @returns {boolean} whether they are equal
 */
export function equal(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, index) => equal(item, b[index]));
  }
  if (typeof a === 'number' && typeof b === 'number') return Object.is(a, b);
  if (a instanceof LSymbol && b instanceof LSymbol) return a.name === b.name;
  if (a instanceof LChar && b instanceof LChar) return a.value === b.value;
  if (a instanceof LErrorObject && b instanceof LErrorObject) return a.message === b.message;
  return false;
}
