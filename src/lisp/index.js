/**
 * The OS's Lisp: a reader, an evaluator, a printer and a session.
 *
 *   const session = new LispSession();
 *   session.evaluate('(define (cube n) (* n n n))');
 *   session.evaluate('(cube 3)');   // lines: [{ kind: 'value', text: '27' }]
 *
 * Nothing in this directory knows about a console, `src/display/` or a browser
 * global, so a pace drives it directly and the kernel image in
 * The compiled prompt in `kernel/` is the machine that turns a Lisp value into
 * cells; this module is the pure half both sides agree on.
 *
 * The dialect, the error messages and the value types come from the Lisp
 * environment in `~/projects/lexicon`; this is that interpreter, ported.
 */

export { LispSession } from './session.js';
export { compileProgram } from './compile.js';
export { LispError, repr } from './values.js';
export { FileBridge, errnoValue, ARENA_BASE, ARENA_SIZE } from './fs.js';
export {
  STANDARD_LIBRARY,
  LIBRARY_NAMES,
  PROGRAMS,
  PROGRAM_FILES,
  INIT_PATH,
  INIT_SOURCE,
  LEGACY_SEED,
} from './library.js';
