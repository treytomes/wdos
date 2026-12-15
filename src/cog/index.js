/**
 * The reference evaluator for cog-lisp's language: the entry point.
 *
 * TODO.md Track E, E2. `createCog()` answers an interpreter with every
 * built-in bound; `evaluate()` runs source text the way cog-lisp's runner
 * runs a file, reporting an unhandled condition as cog-lisp reports it
 * (`error: car: not a pair: 5`, `error: uncaught raise: (1 2)`) instead of
 * throwing.
 *
 * No DOM and no browser globals: a pace drives it directly, and a host hands
 * it a way to read files and a place to write.
 */

import { installBuiltins, report } from './builtins.js';
import { CogError, Exit, Interrupt, Reboot, Uncaught } from './errors.js';
import { Interpreter } from './interpreter.js';
import { show } from './printer.js';
import { Condition, Record, sym } from './values.js';

export { Interpreter } from './interpreter.js';
export { displayString, writeString } from './printer.js';
export { readAll } from './reader.js';

/** @typedef {import('./interpreter.js').InterpreterOptions} InterpreterOptions */
/** @typedef {import('./values.js').Value} Value */

/**
 * The libraries cog-lisp builds into its image, in its order: `core`, the
 * derived forms and the procedures written in Lisp, then `format`, `json` and
 * wdos's shared color and console event records,
 * so a program has them all without a `require`. Each is `lib/name.lisp`,
 * loaded as `(require 'name)` would load it. The derived forms written in
 * JavaScript (interpreter.js) are the seed that loads them: `syntax-rules`
 * is written with them, and `core`'s replace them once it is loaded, as
 * cog-lisp's seed compiler's forms are replaced.
 */
export const BUILT_IN_LIBRARIES = Object.freeze(['core', 'format', 'json', 'color', 'binary', 'audio', 'console-event', 'input-event', 'display', 'prompt']);

/**
 * The built-ins' documentation, in `lib/`: cog-lisp's, vendored by
 * tools/vendor-docs.mjs, and wdos's own. Read at boot, after the libraries.
 */
export const DOCUMENTATION = 'documentation.lisp';

/**
 * A new interpreter with cog-lisp's built-ins, and its built-in libraries
 * loaded through `readFile` from `libRoot`, after the macro expander they are
 * written with.
 *
 * @param {InterpreterOptions & { bare?: boolean, extend?: (interp: Interpreter) => void }} [options]
 *   the host's hooks; `bare` leaves the built-in libraries and their
 *   documentation out, for a host with no `lib/`; `extend` adds the host's
 *   own built-ins, before the documentation is given out, so they get theirs
 * @returns {Interpreter} the interpreter
 * @throws {Error} when a built-in library does not load
 */
export function createCog(options = {}) {
  const interp = new Interpreter(options);
  installBuiltins(interp);
  options.extend?.(interp);
  if (!options.bare) {
    // With names of their own, as the compiled runtime's: a program's
    // redefinition of car does not reach them.
    interp.withOwnNames(() => {
      interp.loadExpander();
      for (const name of BUILT_IN_LIBRARIES) {
        const path = `${interp.libRoot}/${name}.lisp`;
        interp.required.add(path);
        try {
          interp.loadFile(path, false, false, null);
        } catch (error) {
          throw new Error(`${path} did not load: ${error instanceof CogError ? error.message : String(error)}`);
        }
      }
    });
    const colorType = interp.globals.get(sym('%color-type'))?.value;
    interp.standardColorType = colorType instanceof Record ? colorType : null;
    const eventType = interp.globals.get(sym('%console-event-type'))?.value;
    interp.standardConsoleEventType = eventType instanceof Record ? eventType : null;
    // The built-ins' documentation, once they are all in place (TODO.md, E10).
    const path = `${interp.libRoot}/${DOCUMENTATION}`;
    try {
      interp.installDocumentation(interp.readFile(path));
    } catch (error) {
      throw new Error(`${path} did not load: ${error instanceof CogError ? error.message : String(error)}`);
    }
  }
  return interp;
}

/**
 * What a run ended with.
 *
 * @typedef {object} Outcome
 * @property {Value} value the last form's value, when it finished
 * @property {string | null} error the report of an unhandled condition, or `null`
 * @property {number | null} exit the status `(exit)` gave, or `null`
 */

/**
 * The words cog-lisp's top level prints for what reached it unhandled.
 *
 * @param {Value} payload the condition or raised value
 * @returns {string} the report, without its `error: `
 */
export function describe(payload) {
  return payload instanceof Condition ? report(payload) : `uncaught raise: ${show(payload)}`;
}

/**
 * Run something at top level and say how it ended.
 *
 * @param {() => Value} body what to run
 * @returns {Outcome} how it ended
 */
export function topLevel(body) {
  try {
    return { value: body(), error: null, exit: null };
  } catch (thrown) {
    if (thrown instanceof Exit) return { value: undefined, error: null, exit: thrown.status };
    // `(reboot)` stops the machine that a page booted; with no page to boot
    // another, it is the halt `exit` with no argument is.
    if (thrown instanceof Reboot) return { value: undefined, error: null, exit: 0 };
    if (thrown instanceof Uncaught) return { value: undefined, error: describe(thrown.payload), exit: null };
    if (thrown instanceof CogError) return { value: undefined, error: thrown.message, exit: null };
    if (thrown instanceof Interrupt) return { value: undefined, error: 'interrupted: the form ran past its time budget', exit: null };
    // JavaScript's stack, not Lisp's: a recursion deeper than the host allows.
    if (thrown instanceof RangeError) return { value: undefined, error: 'stack overflow', exit: null };
    throw thrown;
  }
}

/**
 * Evaluate a source text at top level.
 *
 * @param {Interpreter} interp the interpreter
 * @param {string} source the text
 * @returns {Outcome} how it ended
 */
export function evaluate(interp, source) {
  return topLevel(() => interp.evalString(source));
}

/**
 * Load a file at top level, as `cog-lisp file.lisp` runs one.
 *
 * @param {Interpreter} interp the interpreter
 * @param {string} path the file
 * @returns {Outcome} how it ended
 */
export function runFile(interp, path) {
  return topLevel(() => interp.loadFile(path, true, true, 'run-file'));
}
