/**
 * One Lisp session: an environment that survives from line to line, and the
 * reader-evaluator-printer round trip a REPL needs.
 *
 * A session never touches a console. It takes source text and answers the lines
 * it produced — what the program displayed, and the value to echo — so the
 * kernel decides where they go and a pace can check them without a machine.
 *
 * Ported from `LispSession` in `~/projects/lexicon` (`src/lib/lisp/`).
 */

import { createBaseEnv, createCtx, evaluate as evaluateForm } from './evaluator.js';
import { read } from './reader.js';
import { LispError, isSymbol, repr } from './values.js';

/** @typedef {import('./values.js').ReplLine} ReplLine */

/**
 * What one source string evaluated to.
 *
 * @typedef {object} EvalResult
 * @property {ReplLine[]} lines what to print: displayed output, then the value
 * @property {string | null} error the message for a failed evaluation, or null
 * @property {boolean} incomplete whether more input could finish the form
 */

/**
 * Forms whose result is not worth echoing. `define` answers `()` like every
 * other form, but a REPL that printed a fresh `()` after each definition would
 * bury the session in noise.
 */
const QUIET = new Set(['define', 'set!', 'display', 'write', 'newline', 'for-each', 'pwd']);

/**
 * How one form is budgeted. Every field is optional, and `createCtx` in the
 * evaluator holds the defaults, so they exist in exactly one place.
 *
 * @typedef {object} BudgetOptions
 * @property {number} [stepLimit] evaluation steps one form may take
 * @property {number} [timeBudgetMs] wall-clock milliseconds one form may take
 * @property {() => number} [now] clock in milliseconds, `Date.now` by default
 * @property {(env: import('./values.js').Env, session: LispSession) => void} [install] called once
 *   with the base environment and this session, so a host can bind the primitives it has
 *   (the filesystem's, `load` included) without this module knowing what they are
 */

/**
 * A running Lisp: one global environment, and the budgets a form evaluates
 * under.
 */
export class LispSession {
  /** @type {import('./values.js').Env} */
  #env;

  /** @type {BudgetOptions} */
  #budget;

  /**
   * @param {BudgetOptions} [options] how to budget one form
   */
  constructor(options = {}) {
    this.#budget = options;
    this.#env = createBaseEnv();
    if (options.install) options.install(this.#env, this);
  }

  /**
   * Read and evaluate a source string, one form at a time.
   *
   * A failure returns the output printed so far together with the message, so an
   * error on the third form cannot swallow what the first two displayed.
   *
   * @param {string} source the text to read and evaluate
   * @returns {EvalResult} the lines to print, and the error if there was one
   */
  evaluate(source) {
    /** @type {ReplLine[]} */
    const lines = [];
    /** @type {import('./values.js').LispValue[]} */
    let forms;
    try {
      forms = read(source);
    } catch (error) {
      return {
        lines,
        error: describe(error),
        incomplete: error instanceof LispError && error.incomplete,
      };
    }

    for (const form of forms) {
      const ctx = createCtx(this.#budget);
      try {
        const value = evaluateForm(form, this.#env, ctx);
        flush(lines, ctx);
        if (!isQuiet(form, value)) lines.push({ kind: 'value', text: repr(value) });
      } catch (error) {
        flush(lines, ctx);
        return { lines, error: describe(error), incomplete: false };
      }
    }

    return { lines, error: null, incomplete: false };
  }
}

/**
 * Move what a form printed onto the session's lines.
 *
 * @param {ReplLine[]} lines the lines to append to
 * @param {import('./values.js').Ctx} ctx the form's budget, with its output
 * @returns {void}
 */
function flush(lines, ctx) {
  for (const text of ctx.out) lines.push({ kind: 'out', text });
}

/**
 * Whether a form's result should not be echoed: a definition or a print, whose
 * value is the empty list and tells the user nothing they can see.
 *
 * @param {import('./values.js').LispValue} form the form that was evaluated
 * @param {import('./values.js').LispValue} value what it evaluated to
 * @returns {boolean} whether to stay quiet about it
 */
function isQuiet(form, value) {
  const head = Array.isArray(form) ? form[0] : undefined;
  return isSymbol(head) && QUIET.has(head.name) && Array.isArray(value) && value.length === 0;
}

/**
 * A message for the user: a Lisp error's own words, or the failure that escaped.
 *
 * @param {unknown} error what was thrown
 * @returns {string} the message to print
 */
function describe(error) {
  if (error instanceof LispError) return error.message;
  if (error instanceof RangeError) return 'recursion too deep: try a smaller input';
  if (error instanceof Error) return error.message;
  return String(error);
}
