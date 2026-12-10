/**
 * Lisp paces: the reader, the evaluator, and the REPL at the prompt.
 *
 * `src/lisp/` is pure — no DOM, no display, no browser globals — so the first
 * groups drive it in Node with nothing behind it. The prompt groups boot the
 * compiled kernel into a laid-out text layer and type at it, so what they prove
 * is what a person would see on the console; the compiled evaluator is compared
 * with the JavaScript one form for form.
 *
 * Run by `npm run paces`, after the VFS checks.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { TextDisplay } from '../src/display/index.js';
import { loadWasmKernel } from '../src/os/wasm.js';
import { loadImage, restoreImage, saveImage } from '../src/os/image.js';
import { FILE_KIND, IMAGE_FILES_ROOM } from '../src/os/image-files.js';
import { TextScreen } from '../src/core/screen.js';
import { createRoot as createSeededRoot } from '../src/fs/root.js';
import { seedRoot } from '../src/fs/seed.js';
import { OPEN, STATUS } from '../src/fs/status.js';
import { Vfs } from '../src/fs/vfs.js';
import {
  FileBridge,
  INIT_PATH,
  LEGACY_SEED,
  LispError,
  LispSession,
  PROGRAM_FILES,
  STANDARD_LIBRARY,
  repr,
} from '../src/lisp/index.js';
import { createBaseEnv, createCtx, evaluate } from '../src/lisp/evaluator.js';

/**
 * A root tree seeded as it was while this dialect was the machine's: the paces
 * here drive the old Lisp and the compiled prompt, which read that `/etc` and
 * `/bin`. A caller's own `seed` (false, say) still wins. Track E9 retires both.
 *
 * @param {Parameters<typeof createSeededRoot>[0]} [options] as `createRoot` takes them
 * @returns {ReturnType<typeof createSeededRoot>} the tree
 */
const createRoot = (options = {}) => createSeededRoot({ seed: LEGACY_SEED, ...options });
import { read } from '../src/lisp/reader.js';
import { CARET_ORIGIN, Machine, SYSCALL } from '../src/os/index.js';
import { OpfsProvider } from '../src/fs/providers/opfs.js';
import { addFile, quiet, store } from './opfs-fake.mjs';
import { ATLAS, answered, check, group, handleOf, pageOf, report } from './paces-fixtures.mjs';

/** The compiled kernel, the module the page boots. */
const KERNEL_BYTES = readFileSync(new URL('../assets/wasm/wdos-kernel.wasm', import.meta.url));

/** The banner and the prompt the compiled kernel prints, as a row shows them. */
const BANNER = 'wdos lisp 0.1.0';

/** The prompt alone: `readRow` trims the trailing blank. */
const PROMPT = '>';

/** The prompt with the blank after it, which a typed line starts after. */
const LINE = '> ';

/**
 * A fresh instance of the compiled kernel, booted into its prompt.
 *
 * @returns {{ kernel: import('../src/os/index.js').KernelImage, memory: import('../src/os/memory.js').Memory }} the image and its memory
 */
function compiledKernel() {
  return loadWasmKernel(KERNEL_BYTES, { entry: 'lisp' });
}

/**
 * A machine that owns a syscall surface and a tree but runs no kernel: what the
 * file checks need of a machine is its host, and a kernel booting into the same
 * screen would print a banner over the rows they read.
 */
const HOST_ONLY = Object.freeze({
  name: 'host',
  boot() {},
  tick() {
    return 0;
  },
});

/* ---------------------------------------------------------------- fixtures */

/**
 * A window stub with a keyboard, so the console's line editor can attach without
 * a browser.
 *
 * @returns {{ window: Window, key: (key: string) => void }} the stub and the keyboard on it
 */
function makeKeyboard() {
  /** @type {Set<(event: KeyboardEvent) => void>} */
  const listeners = new Set();

  const target = {
    /**
     * @param {string} type the event type
     * @param {(event: KeyboardEvent) => void} listener the handler
     * @returns {void}
     */
    addEventListener(type, listener) {
      if (type === 'keydown') listeners.add(listener);
    },
    /**
     * @param {string} type the event type
     * @param {(event: KeyboardEvent) => void} listener the handler
     * @returns {void}
     */
    removeEventListener(type, listener) {
      if (type === 'keydown') listeners.delete(listener);
    },
  };

  return {
    window: /** @type {Window} */ (/** @type {unknown} */ (target)),
    /** @param {string} key the key to press */
    key(key) {
      const event = /** @type {KeyboardEvent} */ (
        /** @type {unknown} */ ({
          key,
          ctrlKey: false,
          metaKey: false,
          isComposing: false,
          preventDefault() {},
        })
      );
      for (const listener of [...listeners]) listener(event);
    },
  };
}

/**
 * A console with a keyboard behind it, laid out as an 80x20 grid.
 *
 * @returns {{ keyboard: { window: Window, key: (key: string) => void }, text: TextDisplay }} the console and its keyboard
 */
function makeConsole() {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
  text.layout(pageOf(640, 240));
  return { keyboard, text };
}

/**
 * The visible text of one console row, trailing blanks trimmed.
 *
 * @param {TextDisplay} text the console
 * @param {number} row the row to read
 * @returns {string} that row's text
 */
function readRow(text, row) {
  let line = '';
  for (let column = 0; column < text.cols; column += 1) line += text.cell(column, row);
  return line.replace(/ +$/u, '');
}

/**
 * Every row of a console, top to bottom.
 *
 * @param {TextDisplay} text the console to read
 * @returns {string[]} one trimmed line per row
 */
function readRows(text) {
  return Array.from({ length: text.rows }, (_, row) => readRow(text, row));
}

/**
 * The rows whose text contains `value`, so a check can follow output as the
 * console scrolls instead of pinning it to a row number.
 *
 * @param {TextDisplay} text the console to read
 * @param {string} value the text to look for
 * @returns {number[]} the rows that hold it
 */
function rowsWith(text, value) {
  return readRows(text).flatMap((row, index) => (row.includes(value) ? [index] : []));
}

/**
 * The one row that holds a line, refused when it is missing or duplicated.
 *
 * @param {TextDisplay} text the console to read
 * @param {string} value the line to find
 * @returns {number} that row's index
 */
function rowWith(text, value) {
  const found = rowsWith(text, value);
  assert.equal(found.length, 1, `exactly one row holds ${JSON.stringify(value)}`);
  const row = found[0];
  assert.ok(row !== undefined);
  return row;
}

/**
 * A session's answer to one line, as the REPL would print it: the displayed
 * output in order, then the value.
 *
 * @param {LispSession} session the session to ask
 * @param {string} source the line to evaluate
 * @returns {string[]} the lines it produced
 */
function printed(session, source) {
  const result = session.evaluate(source);
  assert.equal(result.error, null, `${source} should not fail: ${String(result.error)}`);
  return result.lines.map((line) => line.text);
}

/**
 * The value one line evaluates to, as printed.
 *
 * @param {LispSession} session the session to ask
 * @param {string} source the line to evaluate
 * @returns {string} the printed value
 */
function value(session, source) {
  const lines = printed(session, source);
  const last = lines[lines.length - 1];
  assert.ok(last !== undefined, `${source} printed nothing`);
  return last;
}

/**
 * The error one line fails with.
 *
 * @param {LispSession} session the session to ask
 * @param {string} source the line to evaluate
 * @returns {string} the error message
 */
function failure(session, source) {
  const result = session.evaluate(source);
  assert.notEqual(result.error, null, `${source} should have failed`);
  return String(result.error);
}

/**
 * The compiled prompt booted into a console, at its first line.
 *
 * @param {import('../src/fs/vfs.js').Vfs} [vfs] the tree to boot on; a seeded root by default
 * @returns {{ keyboard: { key: (key: string) => void }, text: TextDisplay, machine: Machine }} the console and its machine
 */
function makeRepl(vfs) {
  const { keyboard, text } = makeConsole();
  /** @type {Machine} */
  let machine;
  const files = vfs ?? createRoot({ sink: (bytes) => machine.host.printCells(bytes) });
  const loaded = compiledKernel();
  machine = new Machine({
    terminal: text,
    screen: new TextScreen({ text }),
    memory: loaded.memory,
    kernel: loaded.kernel,
    vfs: files,
  });
  machine.boot();
  machine.tick();
  return { keyboard, text, machine };
}

/**
 * Type a line and let the REPL run it: every key, Enter, then the tick that
 * evaluates the line and the one that opens the next editor.
 *
 * @param {{ keyboard: { key: (key: string) => void }, machine: Machine }} repl the REPL at its prompt
 * @param {string} line what to type
 * @returns {Promise<void>} resolves once the REPL is reading again
 */
async function typeLine(repl, line) {
  for (const key of line) repl.keyboard.key(key);
  repl.keyboard.key('Enter');
  await Promise.resolve();
  repl.machine.tick();
  repl.machine.tick();
}

/**
 * Type a line, then tick until it has answered: a mount that answers late costs
 * one tick per call that is not settled yet, and the store answers between two
 * ticks.
 *
 * @param {{ keyboard: { key: (key: string) => void }, machine: Machine }} repl the REPL at its prompt
 * @param {string} line what to type
 * @returns {Promise<void>} resolves once the prompt has answered it
 */
async function typeWaiting(repl, line) {
  for (const key of line) repl.keyboard.key(key);
  repl.keyboard.key('Enter');
  await Promise.resolve();
  // An image is tens of KiB read a chunk at a time, so a restore costs a tick per
  // chunk: the ceiling is generous so a line that copies a file can finish.
  for (let attempt = 0; attempt < 240; attempt += 1) {
    repl.machine.tick();
    await quiet();
  }
}

/* ------------------------------------------------------------------ reader */

group('lisp reader');

await check('the reader round-trips the text it prints', () => {
  const cases = [
    ['(+ 1 2)', '(+ 1 2)'],
    ['(a b 12 -3 4.5)', '(a b 12 -3 4.5)'],
    ['(nested (list ()))', '(nested (list ()))'],
    ['"a string"', '"a string"'],
    ['"quote \\" inside"', '"quote \\" inside"'],
    ['#t', '#t'],
    ['#f', '#f'],
    ['#\\a', '#\\a'],
    ['#\\space', '#\\space'],
    ["'(1 2)", '(quote (1 2))'],
    ["'sym", '(quote sym)'],
  ];

  for (const [source, expected] of cases) {
    assert.equal(read(String(source)).map(repr).join(' '), expected, `${String(source)} reads as itself`);
  }
});

await check('comments are skipped and atoms are not folded', () => {
  assert.deepEqual(read('; nothing here\n').map(repr), [], 'a comment-only line reads as no forms');
  assert.equal(read('(+ 1 2) ; the answer\n').map(repr).join(' '), '(+ 1 2)');
  assert.equal(read('Foo').map(repr).join(' '), 'Foo', 'a symbol keeps its case');
  assert.equal(read('12abc').map(repr).join(' '), '12abc', 'a number prefix does not swallow the atom');
});

await check('an unbalanced form is reported as incomplete, a stray ) as invalid', () => {
  assert.throws(
    () => read('(define (f n)'),
    (error) => error instanceof LispError && error.incomplete,
    'a form that could still be finished is incomplete',
  );
  assert.throws(
    () => read(')'),
    (error) => error instanceof LispError && !error.incomplete,
    'a closing parenthesis with nothing open is a plain error',
  );
});

/* --------------------------------------------------------------- evaluator */

group('lisp evaluator');

await check('quote, if, define, lambda, let and begin all evaluate', () => {
  const session = new LispSession();

  assert.equal(value(session, "'(1 2 3)"), '(1 2 3)');
  assert.equal(value(session, '(if #t 1 2)'), '1');
  assert.equal(value(session, '(if #f 1 2)'), '2');
  assert.equal(value(session, '(if #t 1)'), '1', 'a missing else is the empty list');
  assert.equal(value(session, '(if 0 1 2)'), '1', 'only #f is false');
  assert.equal(value(session, '((lambda (a b) (+ a b)) 2 3)'), '5');
  assert.equal(value(session, '(let ((a 1) (b 2)) (+ a b))'), '3');
  assert.equal(value(session, '(begin 1 2 3)'), '3');

  assert.deepEqual(printed(session, '(define answer 42)'), [], 'define is not echoed');
  assert.equal(value(session, 'answer'), '42', 'and it is defined');
  assert.deepEqual(printed(session, '(define (square n) (* n n))'), [], 'a procedure definition is quiet too');
  assert.equal(value(session, '(square 7)'), '49');
});

await check('every remaining special form answers', () => {
  const session = new LispSession();

  assert.equal(value(session, '(let* ((a 1) (b (+ a 1))) b)'), '2');
  assert.equal(
    value(session, '(let loop ((n 5) (acc 0)) (if (= n 0) acc (loop (- n 1) (+ acc n))))'),
    '15',
    'a named let loops',
  );
  assert.equal(value(session, "(cond ((= 1 2) 'no) ((= 1 1) 'yes) (else 'also-no))"), 'yes');
  assert.equal(value(session, "(cond (#f 'no) (else 'fallback))"), 'fallback');
  assert.equal(value(session, '(and 1 2)'), '2');
  assert.equal(value(session, '(and 1 #f 3)'), '#f');
  assert.equal(value(session, '(and)'), '#t');
  assert.equal(value(session, '(or #f 3)'), '3');
  assert.equal(value(session, '(or)'), '#f');
  assert.equal(value(session, '(begin (define n 0) (when #t (set! n 1)) n)'), '1');
  assert.equal(value(session, '(begin (define m 0) (unless #t (set! m 1)) m)'), '0');
  assert.equal(value(session, '(do ((i 0 (+ i 1)) (total 0 (+ total i))) ((= i 4) total))'), '6');
  assert.equal(value(session, '`(1 ,(+ 1 1) ,@(list 3 4))'), '(1 2 3 4)', 'quasiquote fills and splices');
  assert.equal(value(session, "(guard (e (else 'caught)) (car '()))"), 'caught');
  assert.equal(
    value(session, "(guard (e (else (error-object-message e))) (car '()))"),
    '"car: empty list"',
    'and hands the error object to the clause',
  );
});

await check('a closure captures the environment it was made in', () => {
  const session = new LispSession();
  printed(session, '(define (adder n) (lambda (x) (+ x n)))');

  assert.equal(value(session, '((adder 3) 4)'), '7');
  assert.equal(value(session, '((adder 10) 4)'), '14', 'two closures do not share the captured name');

  printed(session, '(define (counter) (let ((n 0)) (lambda () (set! n (+ n 1)) n)))');
  printed(session, '(define tick (counter))');
  assert.equal(value(session, '(tick)'), '1');
  assert.equal(value(session, '(tick)'), '2', 'the captured binding is state that survives the call');
});

await check('recursion and the primitives the shell will need', () => {
  const session = new LispSession();
  printed(session, '(define (factorial n) (if (= n 0) 1 (* n (factorial (- n 1)))))');

  assert.equal(value(session, '(factorial 10)'), '3628800');
  assert.equal(value(session, "(cons 1 (list 2 3))"), '(1 2 3)');
  assert.equal(value(session, "(car '(1 2))"), '1');
  assert.equal(value(session, "(cdr '(1 2))"), '(2)');
  assert.equal(value(session, "(null? '())"), '#t');
  assert.equal(value(session, "(null? '(1))"), '#f');
  assert.equal(value(session, "(eq? 'a 'a)"), '#t');
  assert.equal(value(session, '(eq? 1 2)'), '#f');
  assert.equal(value(session, '(= 1 1)'), '#t');
  assert.equal(value(session, '(< 1 2 3)'), '#t');
  assert.equal(value(session, '(> 1 2)'), '#f');
  assert.equal(value(session, '(+ 1 2 3)'), '6');
  assert.equal(value(session, '(- 10 3)'), '7');
  assert.equal(value(session, '(* 2 3 4)'), '24');
  assert.equal(value(session, '(/ 8 2)'), '4');
  assert.equal(value(session, '(quotient 7 2)'), '3');
  assert.equal(value(session, '(modulo -1 5)'), '4');
  assert.equal(value(session, "(map (lambda (n) (* n n)) '(1 2 3))"), '(1 4 9)');
  assert.equal(value(session, '(string-append "a" "b")'), '"ab"');
});

await check('display writes output and newline ends a line', () => {
  const session = new LispSession();

  assert.deepEqual(printed(session, '(display "hello")'), ['hello'], 'display is quiet about its own value');
  assert.deepEqual(printed(session, '(begin (display 1) (newline) (display 2))'), ['1', '', '2', '()']);
  assert.deepEqual(printed(session, '(write "q")'), ['"q"'], 'write prints as code');
});

await check('a failed form is an error value, and the session outlives it', () => {
  const session = new LispSession();
  printed(session, '(define kept 7)');

  assert.equal(failure(session, 'missing-name'), 'unbound variable: missing-name');
  assert.equal(failure(session, "(car '())"), 'car: empty list');
  assert.equal(failure(session, '(/ 1 0)'), 'division by zero');
  assert.equal(failure(session, '(1 2)'), 'not a procedure: 1');
  assert.equal(failure(session, '(car 1 2)'), 'car: expected 1 arguments, got 2');
  assert.equal(value(session, 'kept'), '7', 'the definitions made before the error are still there');
});

await check('a runaway loop is stopped by the step limit', () => {
  const session = new LispSession({ stepLimit: 5000 });

  assert.match(failure(session, '(do ((i 0 (+ i 1))) (#f))'), /step limit exceeded/u);
  assert.equal(value(session, '(+ 1 1)'), '2', 'and the session still works after it');
});

await check('recursion past the JavaScript stack is an error, not a crash', () => {
  const session = new LispSession({ stepLimit: 5000 });
  printed(session, '(define (deep n) (+ 1 (deep n)))');

  assert.match(failure(session, '(deep 1)'), /too deep|step limit/u);
  assert.equal(value(session, '(+ 1 1)'), '2', 'and the session outlives it');
});

await check('a form that outlives the clock is stopped by the time budget', () => {
  const clock = { at: 0 };
  const session = new LispSession({ timeBudgetMs: 10, now: () => (clock.at += 100) });
  printed(session, '(define (spin) (spin))');

  assert.match(failure(session, '(spin)'), /time limit exceeded/u);
});

/* --------------------------------------------------------------------- repl */

group('lisp repl');

await check('boot prints the banner and opens a prompt', () => {
  const { text, machine } = makeRepl();

  assert.equal(readRow(text, 0), BANNER);
  assert.equal(readRow(text, 1), PROMPT);
  assert.equal(text.inputActive, true, 'and the console is reading a line');
  assert.equal(machine.status, 'running');
});

await check('a typed form prints its value and asks for the next line', async () => {
  const repl = makeRepl();

  await typeLine(repl, '(+ 1 2)');

  const rows = readRows(repl.text);
  const typed = rowWith(repl.text, `${LINE}(+ 1 2)`);
  assert.equal(rows[typed + 1], '3', 'the value lands on the next row');
  assert.equal(rows[typed + 2], PROMPT, 'and the prompt comes back');
  assert.equal(repl.text.inputActive, true, 'already reading the next line');
});

await check('definitions survive to the next line and print nothing', async () => {
  const repl = makeRepl();

  await typeLine(repl, '(define (square n) (* n n))');
  assert.equal(readRows(repl.text).some((row) => row.includes('()')), false, 'a definition is not echoed');

  await typeLine(repl, '(square 7)');
  const rows = readRows(repl.text);
  const call = rowWith(repl.text, `${LINE}(square 7)`);
  assert.equal(rows[call + 1], '49', 'the definition made on the previous line is in scope');
});

await check('a failed line prints an error and leaves the REPL alive', async () => {
  const repl = makeRepl();

  await typeLine(repl, "(car '())");
  const rows = readRows(repl.text);
  const typed = rowWith(repl.text, `${LINE}(car '())`);
  assert.equal(rows[typed + 1], 'error: car: empty list', 'the error is a line, not a halt');
  assert.equal(rows[typed + 2], PROMPT);
  assert.equal(repl.machine.status, 'running', 'the machine is still running');

  await typeLine(repl, '(begin (define after 5) after)');
  assert.equal(readRows(repl.text).includes('5'), true, 'and the next line still evaluates');
});

await check('program output is printed as cells, at the console caret', async () => {
  const repl = makeRepl();

  await typeLine(repl, '(display "hello")');

  const rows = readRows(repl.text);
  const typed = rowWith(repl.text, `${LINE}(display "hello")`);
  assert.equal(rows[typed + 1], 'hello', 'the program wrote its own line');
  assert.equal(rows[typed + 2], PROMPT);
});

await check('a line longer than the old 128-byte buffer is read whole', async () => {
  const repl = makeRepl();
  const payload = 'a'.repeat(180);
  const definition = `(define long "${payload}")`;
  assert.ok(definition.length > 128, 'the line is longer than the buffer this replaced');

  await typeLine(repl, definition);
  await typeLine(repl, '(string-length long)');

  const rows = readRows(repl.text);
  const call = rowWith(repl.text, `${LINE}(string-length long)`);
  assert.equal(rows[call + 1], '180', 'every character of the line reached the evaluator');
});

await check('a form split over two lines is read once the last line is in', async () => {
  const repl = makeRepl();

  await typeLine(repl, '(define (twice n)');
  let rows = readRows(repl.text);
  const first = rowWith(repl.text, `${LINE}(define (twice n)`);
  assert.equal(rows[first + 1], '..', 'the prompt asks for the rest of the form');
  assert.equal(repl.text.inputActive, true, 'and it is already reading the next line');

  await typeLine(repl, '(* n 2))');
  rows = readRows(repl.text);
  assert.equal(rows[first + 1], '.. (* n 2))', 'the next line is echoed after the continuation prompt');
  assert.equal(rows[first + 2], PROMPT, 'and a definition still prints nothing');

  await typeLine(repl, '(twice 21)');
  rows = readRows(repl.text);
  const call = rowWith(repl.text, `${LINE}(twice 21)`);
  assert.equal(rows[call + 1], '42', 'the form answered once, as if it had been typed on one line');

  // The prototype reads the same text in one go and answers the same thing.
  const session = new LispSession();
  const split = session.evaluate('(define (twice n)');
  assert.equal(split.incomplete, true, 'the prototype says more source could finish it');
  assert.equal(split.error, 'missing ) at end of input', 'and names what is missing');
  printed(session, '(define (twice n)\n(* n 2))');
  assert.equal(value(session, '(twice 21)'), '42');
});

await check('an empty line gives up a form that is still open', async () => {
  const repl = makeRepl();

  await typeLine(repl, '(define (f n)');
  const more = rowWith(repl.text, '..');
  await typeLine(repl, '');

  const rows = readRows(repl.text);
  assert.equal(rows[more + 1], 'error: missing ) at end of input', 'what was missing is reported');
  assert.equal(rows[more + 2], PROMPT, 'and the prompt is back');

  await typeLine(repl, '(+ 1 1)');
  const typed = rowWith(repl.text, `${LINE}(+ 1 1)`);
  assert.equal(readRows(repl.text)[typed + 1], '2', 'the next line starts a new form');
});

await check('a stray ) is an error at once, not a form to finish', async () => {
  const repl = makeRepl();

  await typeLine(repl, ')');
  assert.equal(readRows(repl.text).includes('..'), false, 'nothing asks for more source');
  assert.equal(repl.text.inputActive, true, 'and the prompt came back');
});

await check('the same program paints the same screen on two machines', async () => {
  const first = makeRepl();
  const second = makeRepl();
  const program = ['(define (cube n) (* n n n))', '(cube 4)', '(display "done")'];

  for (const line of program) {
    await typeLine(first, line);
    await typeLine(second, line);
  }

  assert.deepEqual(readRows(second.text), readRows(first.text), 'every row matches');
  assert.equal(readRows(first.text).includes('64'), true);
});

await check('a resize in the middle of a form keeps the continuation prompt', async () => {
  const repl = makeRepl();

  await typeLine(repl, '(define (twice n)');
  rowWith(repl.text, '..');

  repl.text.layout(pageOf(900, 320));
  assert.equal(repl.text.rows, 26, 'the grid grew');

  // The console ended its editor on the grid change, so the read that was
  // waiting answers with no line. Ticks until an editor is back: the form stays
  // open across all of them.
  for (let tick = 0; tick < 4 && !repl.text.inputActive; tick += 1) {
    await Promise.resolve();
    repl.machine.tick();
  }

  const rows = readRows(repl.text);
  assert.equal(rows.filter((row) => row === '..').length, 1, 'the continuation prompt is the one on screen');
  assert.equal(rows.includes('>'), false, 'and it was not replaced by a prompt for a new form');
  assert.equal(rows.some((row) => row.startsWith('error:')), false, 'nor did the form become an error');
  assert.equal(repl.text.inputActive, true, 'a fresh editor is open');

  await typeLine(repl, '(* n 2))');
  await typeLine(repl, '(twice 21)');

  const call = rowWith(repl.text, `${LINE}(twice 21)`);
  assert.equal(readRows(repl.text)[call + 1], '42', 'the form was read whole after the resize');
});

await check('a resize keeps the session and its scrollback', async () => {
  const repl = makeRepl();
  await typeLine(repl, '(define (half n) (/ n 2))');
  const before = readRow(repl.text, 0);

  repl.text.layout(pageOf(900, 320));
  assert.equal(repl.text.rows, 26, 'the grid grew');
  assert.equal(readRow(repl.text, 0), before, 'the console kept what it had instead of replaying a boot');

  // The console ends its editor on a grid change and answers it with no line. The
  // next tick says so and asks again, and the one after that opens a fresh
  // editor: one prompt, not two, at the caret the console kept.
  await Promise.resolve();
  repl.machine.tick();
  assert.equal(readRow(repl.text, 2), PROMPT, 'the prompt was rewritten, not doubled');

  // The console ends its editor on a grid change and answers the read_line that
  // follows it with no line; the tick after that opens a fresh editor at the
  // caret the console kept.
  await Promise.resolve();
  repl.machine.tick();
  await Promise.resolve();
  repl.machine.tick();
  await Promise.resolve();
  assert.equal(repl.text.inputActive, true, 'a fresh editor is open at that caret');

  await typeLine(repl, '(half 18)');
  const rows = readRows(repl.text);
  const call = rowWith(repl.text, `${LINE}(half 18)`);
  assert.equal(rows[call + 1], '9', 'the definition made before the resize is still in scope');
  assert.equal(repl.machine.status, 'running');
});

await check('read_line at the caret opens the editor where the console left it', async () => {
  const { text } = makeConsole();
  const loaded = compiledKernel();
  /** @type {Machine | null} */
  let held = null;
  const machine = new Machine({
    terminal: text,
    screen: new TextScreen({ text }),
    memory: loaded.memory,
    kernel: loaded.kernel,
    // The compiled prompt boots the old dialect's /etc, not the default seed.
    vfs: createRoot({ sink: (bytes) => /** @type {Machine} */ (held).host.printCells(bytes) }),
  });
  held = machine;
  machine.boot();
  text.print('line one\nline two\n');

  assert.equal(
    machine.host.syscall(SYSCALL.read_line, 0x2000, 32, CARET_ORIGIN),
    0,
    'nothing is complete yet',
  );
  assert.equal(text.inputActive, true);
  assert.equal(text.row, 3, 'the editor opened on the row the console was left on');
  assert.equal(text.column, 0);
});

/* ------------------------------------------------------------------- image */

group('lisp image');

await check('an image carries the definitions and the directory into a fresh prompt', async () => {
  const saved = makeRepl();
  await typeLine(saved, '(define (twice n) (* n 2))');
  await typeLine(saved, '(display "saved")');
  await typeLine(saved, '(cd "/dev")');

  const image = await saveImage(saved.machine);
  assert.ok(image.length > 0, 'the image is bytes a file could hold');

  const restored = makeRepl();
  loadImage(restored.machine, image);

  // The screen is not in an image: the machine that loads it keeps its own.
  const rows = readRows(restored.text);
  assert.equal(rows.filter((row) => row === BANNER).length, 1, 'one banner, the one this machine printed');
  assert.equal(rows.includes('saved'), false, 'and none of the rows the saved session printed');

  await typeLine(restored, '(twice 21)');
  const call = rowWith(restored.text, `${LINE}(twice 21)`);
  assert.equal(readRows(restored.text)[call + 1], '42', 'the definition came with the image');

  await typeLine(restored, '(cwd)');
  const cwd = rowWith(restored.text, `${LINE}(cwd)`);
  assert.equal(readRows(restored.text)[cwd + 1], '"/dev"', 'and so did the directory its files resolve against');
});

await check('a form that was being typed travels with the image', async () => {
  const saved = makeRepl();
  await typeLine(saved, '(define (twice n)');
  rowWith(saved.text, '..');

  const image = await saveImage(saved.machine);
  const restored = makeRepl();
  loadImage(restored.machine, image);

  await typeLine(restored, '(* n 2))');
  await typeLine(restored, '(twice 21)');

  const call = rowWith(restored.text, `${LINE}(twice 21)`);
  assert.equal(readRows(restored.text)[call + 1], '42', 'the half-typed form finished in the machine that loaded it');
});

await check('an image this kernel cannot use is refused, not loaded', async () => {
  const saved = makeRepl();
  await typeLine(saved, '(define kept 7)');
  const image = await saveImage(saved.machine);

  const renamed = Uint8Array.from(image);
  const first = renamed[0];
  assert.ok(first !== 0x21);
  renamed[0] = 0x21;
  assert.throws(() => loadImage(makeRepl().machine, renamed), /refused/u, 'a file that is not an image');

  assert.throws(
    () => loadImage(makeRepl().machine, image.slice(0, image.length - 1)),
    /refused/u,
    'an image that lost its last byte',
  );

  // What follows the session part is the files the session wrote: bytes that are
  // not a section are refused like any other damaged image.
  const grown = new Uint8Array(image.length + 4).fill(0xff);
  grown.set(image);
  assert.throws(() => loadImage(makeRepl().machine, grown), /refused/u, 'an image with bytes after it');

  // A refused image left nothing behind: the next machine boots and answers.
  const clean = makeRepl();
  await typeLine(clean, '(+ 2 3)');
  const typed = rowWith(clean.text, `${LINE}(+ 2 3)`);
  assert.equal(readRows(clean.text)[typed + 1], '5', 'and a fresh prompt still evaluates');
});

await check('save and restore at the prompt carry the session through a file', async () => {
  const repl = makeRepl();
  await typeLine(repl, '(define (twice n) (* n 2))');
  await typeLine(repl, 'save /home/session.img');

  const saved = rowWith(repl.text, 'saved /home/session.img');
  assert.match(
    readRows(repl.text)[saved] ?? '',
    /^saved \/home\/session\.img: \d+ bytes$/u,
    'the prompt says what it wrote, and how much',
  );

  await typeLine(repl, '(ls "/home")');
  assert.equal(readRows(repl.text).includes('session.img'), true, 'the file is in /home, listed by its own name');

  // A reset throws the session away, which is what the file is for.
  await typeLine(repl, 'reset');
  await typeLine(repl, '(twice 21)');
  const gone = rowWith(repl.text, `${LINE}(twice 21)`);
  assert.match(readRows(repl.text)[gone + 1] ?? '', /^error:/u, 'the reset session forgot the definition');

  await typeLine(repl, 'restore /home/session.img');
  const restored = rowWith(repl.text, 'restored /home/session.img');
  assert.match(
    readRows(repl.text)[restored] ?? '',
    /^restored \/home\/session\.img: \d+ bytes$/u,
    'and the file put it back',
  );

  await typeLine(repl, '(twice 9)');
  const call = rowWith(repl.text, `${LINE}(twice 9)`);
  assert.equal(readRows(repl.text)[call + 1], '18', 'the definition is the one the file carried');
});

await check('restore starts a fresh session for the image', async () => {
  const repl = makeRepl();
  await typeLine(repl, '(define (twice n) (* n 2))');
  await typeLine(repl, 'save /home/session.img');
  await typeLine(repl, '(define (other n) (+ n 1))');
  // A listing and a file read move the session on: they make frames, bindings and
  // the buffer a `read` answers into, which the image knows nothing about.
  await typeLine(repl, '(ls "/")');
  await typeLine(repl, '(cat "/etc/init.lisp")');
  await typeLine(repl, '(other 41)');

  await typeLine(repl, 'restore /home/session.img');
  const restart = rowWith(repl.text, 'session started over');
  assert.match(
    readRows(repl.text)[restart + 1] ?? '',
    /^restored \/home\/session\.img: \d+ bytes$/u,
    'the prompt says it started the session over and what it read',
  );

  await typeLine(repl, '(twice 9)');
  const call = rowWith(repl.text, `${LINE}(twice 9)`);
  assert.equal(readRows(repl.text)[call + 1], '18', 'the definition the file carried answers');

  await typeLine(repl, '(other 1)');
  const gone = rowWith(repl.text, `${LINE}(other 1)`);
  assert.match(
    readRows(repl.text)[gone + 1] ?? '',
    /^error:/u,
    'and the one the session had made since is gone with it',
  );
});

await check('a restore puts the scripts back into a tree that had none', async () => {
  const first = makeRepl();
  await typeLine(first, '(define (twice n) (* n 2))');
  const image = await saveImage(first.machine);
  assert.ok(image.length > 0, 'the session images');

  // A tree with nothing seeded in it: no `/etc` and no `/bin`, so the machine that
  // boots on it has nowhere to load a program from.
  const bare = createRoot({ seed: false });
  const handle = handleOf(bare.open('/s.img', OPEN.write | OPEN.create | OPEN.truncate));
  assert.ok(handle >= 0, 'the bare tree takes the image file');
  bare.write(handle, image);
  bare.close(handle);

  const second = makeRepl(bare);
  await typeLine(second, '(load "/bin/echo.lisp")');
  const before = rowWith(second.text, `${LINE}(load "/bin/echo.lisp")`);
  assert.equal(readRows(second.text)[before + 1], '(errno not-found)', 'there is no program to load');

  await typeLine(second, 'restore /s.img');
  rowWith(second.text, `restored /s.img: ${String(image.length)} bytes`);

  // What the image carries is the session, and the scripts its programs came from.
  await typeLine(second, '(twice 21)');
  const twice = rowWith(second.text, `${LINE}(twice 21)`);
  assert.equal(readRows(second.text)[twice + 1], '42', 'the definitions travelled');

  await typeLine(second, '(load "/bin/echo.lisp")');
  const loads = rowsWith(second.text, `${LINE}(load "/bin/echo.lisp")`);
  assert.equal(loads.length, 2, 'the line ran twice');
  assert.equal(readRows(second.text)[(loads[1] ?? 0) + 1], '#t', 'the script is back in the tree');

  // A session that starts over boots from those scripts, so the library is the
  // image's own and not something this tree had.
  await typeLine(second, 'reset');
  rowWith(second.text, 'session reset');
  await typeLine(second, '(+ 1 2)');
  const sum = rowWith(second.text, `${LINE}(+ 1 2)`);
  assert.equal(readRows(second.text)[sum + 1], '3');
});

await check('an image carries the files the session wrote into the tree', async () => {
  const root = store();
  // A program's output goes to the tree's console, not to the prompt's rows, so a
  // collector is what shows the bytes a restored session reads.
  const printed = { text: '' };
  const repl = makeRepl(
    createRoot({
      home: new OpfsProvider({ root }),
      sink: (bytes) => {
        printed.text += new TextDecoder().decode(bytes);
        return bytes.length;
      },
    }),
  );

  await typeLine(repl, '(define kept 7)');
  await typeWaiting(repl, '(write (open "/home/data.txt" 14) "kept by the image")');

  await typeWaiting(repl, 'save /tmp/data.img');
  assert.equal(rowsWith(repl.text, 'saved /tmp/data.img: ').length, 1, 'the image went to memory, and said so once');

  // The file goes away behind the machine's back, so only the image can bring it
  // back: what the console reads after the restore is what the section carried.
  root.entries.delete('data.txt');
  await typeWaiting(repl, '(cat "/home/data.txt")');
  assert.equal(
    readRows(repl.text).filter((row) => row === '(errno not-found)').length,
    1,
    'the store no longer has the file',
  );
  assert.equal(printed.text, '', 'nothing was read out of a file that is gone');

  await typeWaiting(repl, 'restore /tmp/data.img');
  assert.equal(rowsWith(repl.text, 'restored /tmp/data.img: ').length, 1, 'the image was put back once');

  await typeWaiting(repl, '(cat "/home/data.txt")');
  assert.equal(printed.text, 'kept by the image', 'the file the session wrote came back with the image');
});

await check('an image carries the files that fit and says how many it left out', async () => {
  const tree = createRoot();
  const repl = makeRepl(tree);

  // Three files of two fifths of the section's room each: two fit and the third
  // does not, so the image is smaller than the session and has to say so.
  const paths = ['/home/a.bin', '/home/b.bin', '/home/c.bin'];
  const each = Math.floor(IMAGE_FILES_ROOM * 0.4);
  for (const path of paths) {
    const fd = handleOf(tree.open(path, OPEN.write | OPEN.create | OPEN.truncate));
    assert.ok(fd >= 0, `${path} is written`);
    tree.write(fd, new Uint8Array(each).fill(0x61));
    tree.close(fd);
    // The machine carries what it saw written, and this check wrote the file from
    // outside it.
    repl.machine.host._noteWrite(path, FILE_KIND.file);
  }

  await typeLine(repl, 'save /home/many.img');
  const saved = rowWith(repl.text, 'saved /home/many.img');
  const savedLine = readRows(repl.text)[saved] ?? '';
  assert.match(savedLine, /\(1 file not carried\)$/u, 'the save line says what the image left out');
  const savedBytes = Number(/saved \/home\/many\.img: (\d+) bytes/u.exec(savedLine)?.[1]);
  assert.ok(savedBytes > 0, 'the save line says how many bytes it wrote');

  // The image the save wrote, carried into a tree that never had the files.
  const image = await saveImage(repl.machine, '/home/many.img');
  const bare = createRoot();
  const handle = handleOf(bare.open('/many.img', OPEN.write | OPEN.create | OPEN.truncate));
  assert.ok(handle >= 0, 'the tree takes the image');
  bare.write(handle, image);
  bare.close(handle);

  const second = makeRepl(bare);
  await typeWaiting(second, 'restore /many.img');
  const restored = rowWith(second.text, 'restored /many.img');
  assert.equal(
    readRows(second.text)[restored + 1],
    'image was saved without 1 file',
    'the restore says what the image was saved without',
  );
  const restoredBytes = Number(
    /restored \/many\.img: (\d+) bytes/u.exec(readRows(second.text)[restored] ?? '')?.[1],
  );
  assert.equal(
    restoredBytes,
    savedBytes,
    'the save line gives the whole image, the same number the restore prints',
  );

  // The files that fit came back, and the one the image left out did not.
  const kept = handleOf(bare.open('/home/a.bin', OPEN.read));
  assert.ok(kept >= 0, 'a file the image carried is back');
  assert.equal(bare.read(kept, new Uint8Array(each + 1)), each, 'with the bytes it had');
  bare.close(kept);
  assert.equal(
    handleOf(bare.open('/home/c.bin', OPEN.read)),
    STATUS.notFound,
    'the file the image left out is not back',
  );
});

await check('a script the record is full refuses is named, and the image says so', async () => {
  const repl = makeRepl();
  const paths = [1, 2, 3, 4, 5, 6].map((number) => `/home/x${String(number)}.lisp`);
  for (const [index, path] of paths.entries()) {
    const name = `x${String(index + 1)}`;
    await typeLine(
      repl,
      `(let ((fd (open "${path}" 15))) (write fd "(define (${name}) 1)") (close fd))`,
    );
  }

  // The record holds twelve, and the boot scripts have most of them: a session
  // that loads more than it can carry loses one, and the prompt says which.
  for (const path of paths) await typeLine(repl, `(load "${path}")`);
  const lost = rowsWith(repl.text, 'script not recorded: ');
  assert.ok(lost.length > 0, 'the record is full and the prompt says so');
  for (const row of lost) {
    assert.match(
      readRows(repl.text)[row] ?? '',
      /^script not recorded: \/home\/x\d\.lisp$/u,
      'the line names the script it lost',
    );
  }

  // What the image carries and what it left behind is one line, so a person is not
  // left to guess from a count of scripts nobody asked for.
  await typeLine(repl, 'save /home/lost.img');
  const saved = rowWith(repl.text, 'saved /home/lost.img');
  assert.match(
    readRows(repl.text)[saved] ?? '',
    new RegExp(`^saved \\/home\\/lost\\.img: \\d+ bytes \\(${String(lost.length)} scripts not carried\\)$`, 'u'),
    'the image says how many scripts it could not carry',
  );
});

await check('an image that lost a script says so when it is restored', async () => {
  const first = makeRepl();
  const paths = [1, 2, 3, 4, 5, 6].map((number) => `/home/l${String(number)}.lisp`);
  for (const [index, path] of paths.entries()) {
    const name = `l${String(index + 1)}`;
    await typeLine(
      first,
      `(let ((fd (open "${path}" 15))) (write fd "(define (${name}) 1)") (close fd))`,
    );
  }
  for (const path of paths) await typeLine(first, `(load "${path}")`);
  const lost = rowsWith(first.text, 'script not recorded: ').length;
  assert.ok(lost > 0, 'the record is full and the session lost a script');

  await typeLine(first, 'save /home/short.img');
  const saved = rowWith(first.text, 'saved /home/short.img');
  assert.match(
    readRows(first.text)[saved] ?? '',
    new RegExp(`\\(${String(lost)} scripts not carried\\)$`, 'u'),
    'the save line counts them',
  );

  // The count is in the image, so the machine that restores it learns what the
  // session gave up without having been there.
  const image = await saveImage(first.machine);
  const bare = createRoot({ seed: false });
  const handle = handleOf(bare.open('/short.img', OPEN.write | OPEN.create | OPEN.truncate));
  assert.ok(handle >= 0, 'the bare tree takes the image');
  bare.write(handle, image);
  bare.close(handle);

  const second = makeRepl(bare);
  await typeWaiting(second, 'restore /short.img');
  const restored = rowWith(second.text, 'restored /short.img');
  assert.equal(
    readRows(second.text)[restored + 1],
    `image was saved without ${String(lost)} scripts`,
    'the restore says what the image was saved without',
  );
});

await check('a caller can restore an image into a used session, as the page control does', async () => {
  const first = makeRepl();
  await typeLine(first, '(define (twice n) (* n 2))');
  const image = await saveImage(first.machine);

  // The session a control restores into has been typed at, so its buffers are not
  // where a boot left them: `restoreImage` starts it over first, as the word does.
  const second = makeRepl();
  await typeLine(second, '(define (other n) (+ n 1))');
  await typeLine(second, '(other 41)');
  await restoreImage(second.machine, image);

  rowWith(second.text, 'session started over');
  rowWith(second.text, `restored image: ${String(image.length)} bytes`);

  await typeLine(second, '(twice 21)');
  const twice = rowWith(second.text, `${LINE}(twice 21)`);
  assert.equal(readRows(second.text)[twice + 1], '42', 'the image\u2019s definitions are the session\u2019s');

  await typeLine(second, '(other 1)');
  const other = rowWith(second.text, `${LINE}(other 1)`);
  assert.match(readRows(second.text)[other + 1] ?? '', /^error:/u, 'and what it defined since is gone');
});

await check('a restore names the scripts the image was saved without', async () => {
  const first = makeRepl();
  const paths = [1, 2, 3, 4, 5, 6].map((number) => `/home/n${String(number)}.lisp`);
  for (const [index, path] of paths.entries()) {
    const name = `n${String(index + 1)}`;
    await typeLine(
      first,
      `(let ((fd (open "${path}" 15))) (write fd "(define (${name}) 1)") (close fd))`,
    );
  }
  for (const path of paths) await typeLine(first, `(load "${path}")`);

  const lostRows = rowsWith(first.text, 'script not recorded: ');
  assert.ok(lostRows.length > 0, 'the record is full and the session lost a script');
  const expected = lostRows.map((row) =>
    `load again: ${(readRows(first.text)[row] ?? '').replace('script not recorded: ', '')}`,
  );

  await typeLine(first, 'save /home/names.img');
  rowWith(first.text, 'saved /home/names.img');

  // The names are in the image, so the machine that restores it can say which
  // scripts to load again, not only how many are missing.
  const image = await saveImage(first.machine);
  const bare = createRoot({ seed: false });
  const handle = handleOf(bare.open('/names.img', OPEN.write | OPEN.create | OPEN.truncate));
  assert.ok(handle >= 0, 'the bare tree takes the image');
  bare.write(handle, image);
  bare.close(handle);

  const second = makeRepl(bare);
  await typeWaiting(second, 'restore /names.img');
  const restored = rowWith(second.text, 'restored /names.img');
  const rows = readRows(second.text);
  assert.equal(
    rows[restored + 1],
    `image was saved without ${String(expected.length)} scripts`,
    'the count comes first',
  );
  assert.deepEqual(
    rows.slice(restored + 2, restored + 2 + expected.length),
    expected,
    'and then a line for each script, in the order the session lost them',
  );
  assert.ok(
    !(rows[restored + 2 + expected.length] ?? '').startsWith('load again: '),
    'no script is named twice',
  );
});

await check('a file that is not an image costs a line, not the session', async () => {
  const repl = makeRepl();
  await typeLine(repl, '(define kept 7)');
  await typeLine(repl, '(let ((fd (open "/home/notes.txt" 15))) (write fd "hello") (close fd))');

  await typeLine(repl, 'restore /home/notes.txt');
  const row = rowWith(repl.text, 'error: cannot restore');
  assert.equal(readRows(repl.text)[row], 'error: cannot restore /home/notes.txt: -7');

  await typeLine(repl, 'kept');
  const kept = rowWith(repl.text, `${LINE}kept`);
  assert.equal(
    readRows(repl.text)[kept + 1],
    '7',
    'the session it did not start over still knows what it knew',
  );
});

await check('restore says what stopped it when the file is not there', async () => {
  const repl = makeRepl();
  await typeLine(repl, 'restore /home/nope.img');

  const row = rowWith(repl.text, 'error: cannot restore');
  assert.equal(readRows(repl.text)[row], 'error: cannot restore /home/nope.img: -2');
});

/* ------------------------------------------------------------------- files */

group('lisp files');

/**
 * Put a file in a tree, the way a program would.
 *
 * @param {import('../src/fs/vfs.js').Vfs} vfs the filesystem to write into
 * @param {string} path where the file goes
 * @param {string} content what it holds
 * @returns {void}
 */
function writeFile(vfs, path, content) {
  const handle = handleOf(vfs.open(path, OPEN.write | OPEN.create | OPEN.truncate));
  assert.ok(handle >= 0, `the check could create ${path}`);
  vfs.write(handle, new TextEncoder().encode(content));
  vfs.close(handle);
}

/**
 * Read a file the way a program would.
 *
 * @param {import('../src/fs/vfs.js').Vfs} vfs the filesystem to read from
 * @param {string} path what to read
 * @returns {string} its bytes as text
 */
function readFile(vfs, path) {
  const handle = handleOf(vfs.open(path, OPEN.read));
  assert.ok(handle >= 0, `${path} should be there`);
  const buffer = new Uint8Array(4096);
  const count = answered(vfs.read(handle, buffer));
  vfs.close(handle);
  return new TextDecoder().decode(buffer.subarray(0, count));
}

/**
 * Run one line until it stops waiting. A store answers between attempts, so a
 * line is retried a handful of times at most; the guard is what keeps a broken
 * mount from hanging the check.
 *
 * @param {LispSession} session the session to evaluate in
 * @param {string} source the line
 * @returns {Promise<import('../src/lisp/session.js').EvalResult>} the attempt that finished
 */
async function settle(session, source) {
  let result = session.evaluate(source);
  for (let attempt = 0; result.waiting && attempt < 8; attempt += 1) {
    await quiet();
    result = session.evaluate(source, { retry: true });
  }
  return result;
}

await check('a line that reads /home waits for the store and finishes when it settles', async () => {
  const root = store();
  const docs = await root.getDirectoryHandle('docs', { create: true });
  addFile(docs, 'note.txt').data = new TextEncoder().encode('from the store');

  const { session, text } = makeFiles(new OpfsProvider({ root }));

  let listing = session.evaluate('(ls "/home/docs")');
  assert.equal(listing.waiting, true, 'the store has not answered yet');
  assert.deepEqual(listing.lines, [], 'and nothing is printed for a line that stopped');
  for (let attempt = 0; listing.waiting && attempt < 8; attempt += 1) {
    await quiet();
    listing = session.evaluate('(ls "/home/docs")', { retry: true });
  }
  assert.equal(listing.waiting, false, 'the retry finishes the line');
  assert.deepEqual(listing.lines.map((line) => line.text), ['#t'], 'and ls answers that it is done');
  rowWith(text, 'note.txt');

  const changed = await settle(session, '(cd "/home/docs")');
  assert.deepEqual(changed.lines.map((line) => line.text), ['"/home/docs"'], 'cd opens, lists and closes through the wait');

  const read = await settle(session, '(cat "/home/docs/note.txt")');
  assert.deepEqual(read.lines.map((line) => line.text), ['#t'], 'cat answers that it is done');
  rowWith(text, 'from the store');

  const missing = await settle(session, '(open "/home/nope" 1)');
  assert.deepEqual(missing.lines.map((line) => line.text), ['(errno not-found)'], 'a missing name is still an errno');

  const removed = await settle(session, '(rm "/home/docs/note.txt")');
  assert.deepEqual(removed.lines.map((line) => line.text), ['#t'], 'unlink waited and then answered');
  const gone = await settle(session, '(cat "/home/docs/note.txt")');
  assert.deepEqual(gone.lines.map((line) => line.text), ['(errno not-found)'], 'and the name is gone');
  rowWith(text, 'from the store');

  const memory = session.evaluate('(+ 1 2)');
  assert.equal(memory.waiting, false, 'a line on a tree in memory never waits');
});

/**
 * A machine with a real tree, a bridge over its syscalls and the library loaded:
 * everything a Lisp program needs to touch a file, with the console it prints to
 * attached to the same host.
 *
 * @returns {{ machine: Machine, vfs: import('../src/fs/vfs.js').Vfs, session: LispSession, text: TextDisplay }} the parts
 */
/**
 * A session with the file primitives and the standard library loaded.
 *
 * @param {import('../src/fs/vfs.js').Provider | null} [home] what answers under `/home`; a memory tree by default
 * @returns {{ machine: Machine, vfs: import('../src/fs/vfs.js').Vfs, session: LispSession, text: import('../src/display/index.js').TextDisplay }} the parts
 */
function makeFiles(home = null) {
  const { text } = makeConsole();
  /** @type {Machine} */
  let machine;
  const vfs = createRoot({ sink: (bytes) => machine.host.printCells(bytes), home });
  machine = new Machine({ terminal: text, kernel: HOST_ONLY, now: () => 0, vfs });

  const files = new FileBridge({ host: machine.host });
  const session = new LispSession({
    install: (env, into) => files.install(env, into),
    begin: (retry) => (retry ? files.retryLine() : files.beginLine()),
  });
  const loaded = session.evaluate(STANDARD_LIBRARY);
  assert.equal(loaded.error, null, 'the library loads into a bare session');

  return { machine, vfs, session, text };
}

await check('every file call answers a value, and a failure is an errno', () => {
  const { session } = makeFiles();

  assert.equal(value(session, '(open "/nope" 1)'), '(errno not-found)');
  assert.equal(value(session, '(errno? (open "/nope" 1))'), '#t');
  assert.equal(value(session, '(errno-symbol (open "/nope" 1))'), 'not-found');
  assert.equal(value(session, '(errno? 3)'), '#f', 'a handle is not an error');

  assert.equal(value(session, '(read 99 4)'), '(errno bad-handle)');
  assert.equal(value(session, '(close 99)'), '(errno bad-handle)');
  assert.equal(value(session, '(seek 99 0 0)'), '(errno bad-handle)');
  assert.equal(value(session, '(scan 99 0)'), '(errno bad-handle)');

  const directory = value(session, '(open "/" 1)');
  assert.ok(directory.length > 0, 'a directory opens');
  assert.equal(value(session, `(read ${directory} 4)`), '(errno is-a-directory)');
});

await check('a file written through the calls reads back byte for byte', () => {
  const { session, vfs } = makeFiles();

  const fd = value(session, '(open "/hello.txt" 15)');
  assert.match(fd, /^\d+$/u, 'read, write, create and truncate answer a handle');
  assert.equal(value(session, `(write ${fd} "hi!")`), '3');
  assert.equal(value(session, `(seek ${fd} 0 0)`), '0', 'the offset rewinds');
  assert.equal(value(session, `(read ${fd} 8)`), '"hi!"');
  assert.equal(value(session, `(read ${fd} 8)`), '""', 'and then the file ends');
  assert.equal(value(session, `(close ${fd})`), '#t');
  assert.equal(readFile(vfs, '/hello.txt'), 'hi!', 'the bytes are in the file');

  assert.equal(value(session, `(scan ${fd} 2)`), '(errno bad-handle)', 'the handle was closed');
});

await check('cat prints a file to the console, a chunk at a time', () => {
  const { session, vfs, text } = makeFiles();
  const long = `${'0123456789'.repeat(40)}\n`;
  writeFile(vfs, '/long.txt', long);

  assert.equal(value(session, '(cat "/long.txt")'), '#t');
  assert.deepEqual(rowsWith(text, '0123456789'), [0, 1, 2, 3, 4], 'four hundred bytes reach the console');

  assert.equal(value(session, '(cat "/missing")'), '(errno not-found)', 'a missing file is an answer, not a crash');
});

await check('ls lists names, one per line, and an empty directory prints nothing', () => {
  const { session, vfs, text } = makeFiles();
  vfs.mkdir('/devices');
  writeFile(vfs, '/devices/console.txt', '');

  assert.equal(value(session, '(ls "/devices")'), '#t');
  assert.deepEqual(rowsWith(text, 'console.txt'), [0]);
  assert.equal(readRow(text, 1), '', 'the . and .. entries are not listed, and nothing else was written');

  vfs.mkdir('/empty');
  const before = rowsWith(text, '>').length;
  assert.equal(value(session, '(ls "/empty")'), '#t');
  assert.equal(rowsWith(text, '>').length, before, 'an empty listing printed nothing');
});

await check('cp copies a file and rm removes the entry', () => {
  const { session, vfs } = makeFiles();
  writeFile(vfs, '/from.txt', 'alpha\nbeta\n');

  assert.equal(value(session, '(cp "/from.txt" "/to.txt")'), '#t');
  assert.equal(readFile(vfs, '/to.txt'), 'alpha\nbeta\n', 'the copy holds what the source held');

  assert.equal(value(session, '(rm "/to.txt")'), '#t');
  assert.equal(vfs.remove('/to.txt'), STATUS.notFound, 'the name is gone, not emptied');
  assert.equal(readFile(vfs, '/from.txt'), 'alpha\nbeta\n', 'and the source is untouched');
  assert.equal(value(session, '(rm "/nothing")'), '(errno not-found)');
});

await check('echo writes a line, and a script redirects by opening a file', () => {
  const { session, vfs, text } = makeFiles();

  assert.equal(value(session, '(echo "on the console")'), '#t');
  assert.deepEqual(rowsWith(text, 'on the console'), [0]);

  const fd = value(session, '(open "/out.txt" 14)');
  assert.equal(value(session, `(with-output ${fd} (lambda () (echo "in the file")))`), '#t');
  assert.equal(value(session, `(close ${fd})`), '#t');
  assert.equal(readFile(vfs, '/out.txt'), 'in the file\n', 'the same call wrote the file');
  assert.deepEqual(rowsWith(text, 'in the file'), [], 'and nothing reached the console');

  assert.equal(value(session, '(write (current-output) "still here")'), '10', 'output went back to the console');
});

await check('cd validates its target and pwd prints the directory', () => {
  const { session, vfs, text } = makeFiles();
  vfs.mkdir('/etc');
  writeFile(vfs, '/etc/motd', 'welcome\n');

  assert.equal(value(session, '(cd "/etc")'), '"/etc"');
  assert.equal(value(session, '(cwd)'), '"/etc"');
  assert.deepEqual(printed(session, '(pwd)'), ['/etc'], 'pwd prints it and says nothing else');
  assert.equal(value(session, '(cat "motd")'), '#t', 'a relative path resolves against it');
  assert.deepEqual(rowsWith(text, 'welcome'), [0]);

  assert.equal(value(session, '(cd "/missing")'), '(errno not-found)');
  assert.equal(value(session, '(cwd)'), '"/etc"', 'a failed cd leaves the directory alone');
  assert.equal(value(session, '(cd "motd")'), '(errno not-a-directory)');
});

await check('the REPL loads its programs from /etc/init.lisp, not from the kernel', async () => {
  const { keyboard, text } = makeConsole();
  /** @type {Machine} */
  let machine;
  const vfs = createRoot({ sink: (bytes) => machine.host.printCells(bytes) });
  const loaded = compiledKernel();
  machine = new Machine({
    terminal: text,
    screen: new TextScreen({ text }),
    memory: loaded.memory,
    kernel: loaded.kernel,
    vfs,
  });
  writeFile(vfs, '/etc/motd', 'welcome\n');

  machine.boot();
  machine.tick();

  await typeLine({ keyboard, machine }, '(ls "/bin")');
  assert.ok(rowWith(text, 'cat.lisp') >= 0, 'the listing is on the console');
  assert.ok(rowWith(text, 'rm.lisp') >= 0);

  await typeLine({ keyboard, machine }, '(cat "/etc/motd")');
  assert.ok(rowWith(text, 'welcome') >= 0, 'a program the boot script loaded read the file');
});

await check('a line written to /dev/console lands above the prompt, not on it', async () => {
  /** @type {Machine} */
  let machine;
  const vfs = createRoot({ sink: (bytes) => machine.host.printCells(bytes) });
  const loaded = compiledKernel();
  const { keyboard, text } = makeConsole();
  machine = new Machine({
    terminal: text,
    screen: new TextScreen({ text }),
    memory: loaded.memory,
    kernel: loaded.kernel,
    vfs,
  });
  machine.boot();
  machine.tick();

  // Half a line at the prompt, the way a user leaves one while a dialog is open.
  for (const key of 'dir /m') keyboard.key(key);
  const typed = rowWith(text, 'dir /m');
  assert.ok(typed >= 0, 'the typed line is on the console');

  // What the page does with the answer to Ctrl+O: one line to the console device.
  const fd = await vfs.open('/dev/console', OPEN.write);
  assert.ok(typeof fd === 'number' && fd >= 0, 'the console is a device that can be written');
  await vfs.write(/** @type {number} */ (fd), new TextEncoder().encode('mounted /mnt/docs\n'));
  await vfs.close(/** @type {number} */ (fd));

  const answer = rowWith(text, 'mounted /mnt/docs');
  assert.ok(answer >= 0, 'the answer is a line of its own');
  assert.equal(readRow(text, answer), 'mounted /mnt/docs', 'nothing of the typed line is in it');

  const stillThere = rowWith(text, 'dir /m');
  assert.ok(stillThere >= 0, 'the typed line is still there');
  assert.equal(readRow(text, stillThere), '> dir /m', 'with the prompt\'s own marker in front of it');
  assert.ok(answer < stillThere, 'and above the line, where it can be read');
});

/* -------------------------------------------------------------------- boot */

group('lisp boot');

await check('a fresh root is a system: /etc, /bin and the files they hold', () => {
  const vfs = createRoot({ seed: false });
  const report = seedRoot(vfs, LEGACY_SEED);

  assert.equal(report.failed, 0, 'nothing failed');
  assert.deepEqual(report.created.slice(0, 2), ['/etc', '/bin'], 'the directories come first');
  assert.equal(report.created.length, 2 + 1 + PROGRAM_FILES.length, 'two directories, the boot script and the programs');
  assert.deepEqual(report.kept, [], 'an empty tree kept nothing');

  const init = readFile(vfs, INIT_PATH);
  assert.match(init, /\(load "\/bin\/flags\.lisp"\)/u, 'the boot script loads the flags first');
  for (const file of PROGRAM_FILES) {
    assert.ok(init.includes(`(load "/bin/${file}")`), `the boot script loads ${file}`);
    assert.ok(readFile(vfs, `/bin/${file}`).length > 0, `${file} has source`);
  }

  for (const mount of ['/home', '/tmp']) {
    const handle = handleOf(vfs.open(mount, OPEN.read));
    assert.ok(handle >= 0, `${mount} answers`);
    vfs.close(handle);
  }
});

await check('seeding again changes nothing and never overwrites an edit', () => {
  const vfs = createRoot({ seed: false });
  seedRoot(vfs, LEGACY_SEED);

  const edited = ';; mine\n(define (ls directory) "mine")\n';
  writeFile(vfs, '/bin/ls.lisp', edited);
  writeFile(vfs, INIT_PATH, ';; my boot\n');

  const again = seedRoot(vfs, LEGACY_SEED);
  assert.deepEqual(again.created, [], 'a second boot creates nothing');
  assert.equal(again.failed, 0, 'and fails at nothing');
  assert.equal(readFile(vfs, '/bin/ls.lisp'), edited, 'the edit survives');
  assert.equal(readFile(vfs, INIT_PATH), ';; my boot\n');
  assert.ok(again.kept.includes(INIT_PATH), 'and is reported as kept');
});

await check('the boot script decides what loads', async () => {
  const { keyboard, text } = makeConsole();
  /** @type {Machine} */
  let machine;
  const vfs = createRoot({ sink: (bytes) => machine.host.printCells(bytes) });
  // Only echo: `ls` is left out, so the name is not there to call.
  writeFile(vfs, INIT_PATH, '(load "/bin/flags.lisp")\n(load "/bin/echo.lisp")\n');
  const loaded = compiledKernel();
  machine = new Machine({
    terminal: text,
    screen: new TextScreen({ text }),
    memory: loaded.memory,
    kernel: loaded.kernel,
    vfs,
  });
  machine.boot();
  machine.tick();

  await typeLine({ keyboard, machine }, '(echo "boop")');
  assert.ok(rowsWith(text, 'boop').length >= 1, 'what the script loaded is defined');

  await typeLine({ keyboard, machine }, '(ls "/")');
  const errors = rowsWith(text, 'error:');
  assert.equal(errors.length, 1, 'one error line, for the program the script left out');
  assert.match(readRow(text, errors[0] ?? 0), /ls/u, 'and it names the program');
});

await check('load runs a script from anywhere the machine can read', async () => {
  const { keyboard, text } = makeConsole();
  /** @type {Machine} */
  let machine;
  const vfs = createRoot({ sink: (bytes) => machine.host.printCells(bytes) });
  writeFile(vfs, '/home/greet.lisp', '(define (greet) "hello from home")\n(display "loaded")\n(newline)\n');
  const loaded = compiledKernel();
  machine = new Machine({
    terminal: text,
    screen: new TextScreen({ text }),
    memory: loaded.memory,
    kernel: loaded.kernel,
    vfs,
  });
  machine.boot();
  machine.tick();

  await typeLine({ keyboard, machine }, '(load "/home/greet.lisp")');
  assert.ok(rowWith(text, 'loaded') >= 0, 'the script ran');

  await typeLine({ keyboard, machine }, '(greet)');
  assert.ok(rowWith(text, '"hello from home"') >= 0, 'and its definition is in the session');
});

await check('a machine whose root was never seeded still boots', async () => {
  const { keyboard, text } = makeConsole();
  const loaded = compiledKernel();
  const machine = new Machine({
    terminal: text,
    screen: new TextScreen({ text }),
    memory: loaded.memory,
    kernel: loaded.kernel,
    vfs: new Vfs(),
  });
  machine.boot();
  machine.tick();

  assert.equal(
    rowsWith(text, `error: ${INIT_PATH}: not-found`).length,
    0,
    'the missing boot script is said once',
  );

  await typeLine({ keyboard, machine }, '(+ 1 2)');
  assert.ok(rowWith(text, '3') >= 0, 'and the REPL still runs');
});

/* ------------------------------------------------------------------- port */

group('lisp port');

/**
 * The compiled kernel, which carries the `no_std` reader as well as the shell.
 *
 * Instantiating it here needs no machine: the reader makes no syscalls, so a
 * stub import is enough to ask it the same question the JavaScript reader is
 * asked below.
 */
const ported = WebAssembly.instantiate(readFileSync(new URL('../assets/wasm/wdos-kernel.wasm', import.meta.url)), {
  env: { syscall: () => 0 },
}).then(
  (/** @type {{ instance: WebAssembly.Instance }} */ { instance }) =>
    /** @type {{ memory: WebAssembly.Memory, wdos_in: () => number, wdos_out: () => number, wdos_parse: (length: number) => number, wdos_eval: (length: number) => number, wdos_stdout: () => number, wdos_stdout_length: () => number }} */ (
      instance.exports
    ),
);

/**
 * Read a source string with the compiled reader and answer what it printed.
 *
 * @param {string} source the text to read
 * @returns {Promise<string>} the printed forms, space-separated, or `error -N`
 */
async function portedRead(source) {
  const kernel = await ported;
  const data = new TextEncoder().encode(source);
  const memory = new Uint8Array(kernel.memory.buffer);
  memory.set(data, kernel.wdos_in());

  const length = kernel.wdos_parse(data.length);
  if (length < 0) return `error ${length}`;

  // A call may allocate, and an allocation may grow memory, which detaches the
  // view the source went in through: the answer is read through a fresh one.
  const answer = new Uint8Array(kernel.memory.buffer);
  const at = kernel.wdos_out();
  return new TextDecoder().decode(answer.subarray(at, at + length));
}

await check('the compiled reader prints the same forms as the JavaScript one', async () => {
  const sources = [
    '42',
    '-7',
    '+3',
    '3.5',
    '-0.5',
    '.25',
    '1e3',
    'foo',
    '()',
    '(a b c)',
    '((a) (b (c)))',
    "'x",
    '`(a ,b)',
    '`(a ,@b)',
    '(quote (a b))',
    '#t #f',
    '#\\a #\\space #\\newline',
    '"hello"',
    '"a\\"b\\\\c"',
    '(+ 1 2) ; a comment\n(* 3 4)',
    '(define (square x) (* x x))',
  ];

  for (const source of sources) {
    const expected = read(source).map(repr).join(' ');
    assert.equal(await portedRead(source), expected, `reading ${JSON.stringify(source)}`);
  }
});

/**
 * Evaluate a source string with the compiled evaluator and answer what it
 * printed and what it wrote for the host.
 *
 * @param {string} source the text to read and evaluate
 * @returns {Promise<{ printed: string, out: string }>} the printed values and the program's output
 */
async function portedRun(source) {
  const kernel = await ported;
  const data = new TextEncoder().encode(source);
  const memory = new Uint8Array(kernel.memory.buffer);
  memory.set(data, kernel.wdos_in());

  const length = kernel.wdos_eval(data.length);

  // The evaluator allocates its tables on first use, so memory may have grown:
  // read the answer back through a view of what the module has now.
  const answer = new Uint8Array(kernel.memory.buffer);
  const printed =
    length < 0
      ? `error ${length}`
      : new TextDecoder().decode(answer.subarray(kernel.wdos_out(), kernel.wdos_out() + length));

  const at = kernel.wdos_stdout();
  const out = new TextDecoder().decode(answer.subarray(at, at + kernel.wdos_stdout_length()));
  return { printed, out };
}

/**
 * Evaluate a source string with the compiled evaluator and answer what it
 * printed for each form.
 *
 * @param {string} source the text to read and evaluate
 * @returns {Promise<string>} the printed values, space-separated, or `error -N`
 */
async function portedEval(source) {
  return (await portedRun(source)).printed;
}

/**
 * Evaluate a source string the way a session does, answering both what it
 * printed and what it wrote, so the output buffer has something to be compared
 * with.
 *
 * @param {string} source the text to read and evaluate
 * @returns {{ printed: string, out: string }} the printed values and the program's output
 */
function javascriptRun(source) {
  const env = createBaseEnv();
  const ctx = createCtx();
  const printed = read(source)
    .map((form) => repr(evaluate(form, env, ctx)))
    .join(' ');
  return { printed, out: ctx.out.map((line) => `${line}\n`).join('') };
}

/**
 * Evaluate a source string the way a session does: one scope for every form, in
 * order, answering each form's printed value.
 *
 * @param {string} source the text to read and evaluate
 * @param {number} [stepLimit] how many steps a form may take
 * @returns {string} the printed values, space-separated
 */
function javascriptEval(source, stepLimit) {
  const env = createBaseEnv();
  const ctx = createCtx(stepLimit === undefined ? {} : { stepLimit });
  return read(source)
    .map((form) => repr(evaluate(form, env, ctx)))
    .join(' ');
}

await check('the compiled reader answers errors instead of trapping', async () => {
  assert.equal(await portedRead('(a b'), 'error -4', 'an unclosed list is unfinished, not faulty');
  assert.equal(await portedRead('"abc'), 'error -4', 'and so is an unclosed string');
  assert.equal(await portedRead('#'), 'error -4', 'and a `#` with nothing after it');
  assert.equal(await portedRead('#\\'), 'error -4', 'and a character literal with nothing in it');
  assert.equal(await portedRead('#\\nope'), 'error -1', 'an unknown character name is a fault');
  assert.equal(await portedRead(')'), 'error -1', 'and so is a closing parenthesis with nothing open');
  assert.equal(await portedRead(''), '', 'nothing reads as nothing');
});

await check('the compiled evaluator answers the same values as the JavaScript one', async () => {
  const programs = [
    '42',
    "'x",
    '#t',
    '#\\a',
    '"hi"',
    "'()",
    '3.5',
    '2.0',
    '(+ 1 2 3)',
    '(/ 7 2)',
    '(/ 1 3)',
    '(/ 2)',
    '(/ 8 2)',
    '(/ 1.5 0.5)',
    '(+ 1 2.5)',
    '(* 1.5 4)',
    '(* 1 2.5 2)',
    '(- 1.25 0.25)',
    '(- 2.5)',
    '(< 1 1.5 2)',
    '(= 2 2.0)',
    '(abs -2.5)',
    '(min 1.5 2)',
    '(max 1.5 2)',
    '(quotient 7.5 2)',
    '(remainder -7.5 2)',
    '(modulo -7.5 2)',
    '(even? 4.0)',
    '(number? 1.5)',
    '(zero? 0.0)',
    '(eq? 2 2.0)',
    '(equal? 2 2.0)',
    '(list 1.5 2)',
    '(list-ref (list 1 2) 1.0)',
    '(define (half n) (/ n 2)) (half 5)',
    '(- 5)',
    '(- -3)',
    '(- 0)',
    '(- 10 3 2)',
    '(* 3 4 5)',
    '(/ 8 2)',
    '(quotient 17 5)',
    '(remainder 17 5)',
    '(modulo -7 3)',
    '(= 1 1)',
    '(< 1 2 3)',
    "(if (< 1 2) 'yes 'no)",
    "(if (< 2 1) 'yes 'no)",
    '(begin 1 2 3)',
    '(and 1 2 3)',
    '(and 1 #f 3)',
    '(or #f 7)',
    '(let ((a 2) (b 3)) (+ a b))',
    '(let* ((a 2) (b (* a 3))) b)',
    '(define (square x) (* x x)) (square 7)',
    '(define (fact n) (if (= n 0) 1 (* n (fact (- n 1))))) (fact 6)',
    '((lambda (x) (+ x 1)) 41)',
    '(define (adder n) (lambda (x) (+ x n))) (define add5 (adder 5)) (add5 37)',
    '(cons 1 (list 2 3))',
    "(car (list 'a 'b))",
    '(cdr (list 1 2 3))',
    '(length (list 1 2 3 4))',
    '(reverse (list 1 2 3))',
    '(append (list 1) (list 2 3))',
    "(list-ref (list 'a 'b 'c) 1)",
    "(null? '())",
    '(null? (list 1))',
    "(eq? 'a 'a)",
    '(equal? (list 1 2) (list 1 2))',
    '(define x 1) (set! x 5) x',
    '(when (< 1 2) 10 20)',
    '(unless (< 1 2) 20)',
    "(cond ((= 1 2) 'a) (else 'b))",
    '(zero? 0)',
    '(even? 4)',
    '(odd? 3)',
    '(abs -5)',
    '(min 3 1 2)',
    '(max 3 1 2)',
    '(not #f)',
    "(if '() 'empty 'no)",
    '((lambda (f) (f 2)) (lambda (n) (* n n)))',
    '(let ((f (lambda (n) (* n 2)))) (f 21))',
    '`(1 2 3)',
    '`(a ,(+ 1 2) b)',
    '(define x 5) `(a ,x)',
    '(define xs (list 1 2 3)) `(a ,@xs b)',
    '`(a `(b ,x))',
    '`(1 ,@(list) 2)',
    '`(a (unquote (+ 1 2)))',
    '(string-append "a" "b" "c")',
    '(string-append)',
    '(string-length "hello")',
    '(substring "hello" 1 3)',
    '(substring "hello" 2)',
    '(string-upcase "aBc")',
    '(string-downcase "aBc")',
    '(string-split "a b  c")',
    '(string-split "a,b,,c" ",")',
    '(string-split "a-b" #\\-)',
    '(string-split "abc" "")',
    '(string-join (list "a" "b" "c") "-")',
    '(string-join (list "a" "b"))',
    '(string->number "42")',
    '(string->number " 3.5 ")',
    '(string->number "nope")',
    '(string->number "")',
    '(number->string 42)',
    '(number->string 2.5)',
    '(number->string 4)',
    '(string-ref "hello" 1)',
    '(string->symbol "hi")',
    '(symbol->string (quote hi))',
    '(string #\\a #\\b)',
    '(string)',
    '(string-length (number->string (/ 1 3)))',
    '(char? (string-ref "x" 0))',
    '(string-append "n=" (number->string 7))',
    '(string-split "a b" #\\space)',
    '(let loop ((i 0) (total 0)) (if (= i 5) total (loop (+ i 1) (+ total i))))',
    "(let count ((n 3)) (if (= n 0) 'done (count (- n 1))))",
    '(let loop ((i 0)) i)',
    '(do ((i 0 (+ i 1)) (total 0 (+ total i))) ((= i 5) total))',
    '(do ((i 0 (+ i 1))) ((= i 3) (quote done)))',
    '(do ((i 0 (+ i 1)) (n 0)) ((= i 3) n) (set! n (+ n 1)))',
    '(do ((i 0 (+ i 1)) (x 1 (* x 2))) ((= i 3) x))',
    '(do ((i 0 (+ i 1))) ((= i 0)))',
    '(guard (e (#t (quote caught))) (car (list)))',
    "(guard (e ((symbol? e) 'sym) (else 'other)) (car (list)))",
    "(guard (e ((error-object-message e) 'has-message) (else 'none)) (error \"boom\"))",
    "(guard (e (#t 'caught)) (+ 1 2))",
    '(define (safe x) (guard (e (#t (quote bad))) (car x))) (safe (list 1 2))',
    '(define (safe2 x) (guard (e (#t (quote bad))) (car x))) (safe2 5)',
    "(guard (e (#t 'outer)) (guard (e (#t 'inner)) (car (list))))",
    "(guard (e (#t 'caught)) (let loop ((i 0)) (if (= i 3) (car (list)) (loop (+ i 1)))))",
    "(guard (e (#t 'caught)) (do ((i 0 (+ i 1))) ((= i 3)) (car (list))))",
    '(* 1e308 10)',
    '(- (* 1e308 10))',
    '(+ (* 1e308 10) 1)',
    '(number->string (* 1e308 10))',
    '1e999',
    '(- 1e999 1e999)',
    '(* 1e999 0)',
    '(+ 1e999 1)',
  ];

  for (const program of programs) {
    const expected = javascriptEval(program);
    assert.equal(await portedEval(program), expected, `evaluating ${JSON.stringify(program)}`);
  }
});

await check('a procedure prints the way the JavaScript printer prints one', async () => {
  assert.equal(await portedEval('(lambda (x) x)'), '#<procedure lambda>');
  assert.equal(await portedEval('(define (double n) (* n 2)) double'), '() #<procedure double>');
  assert.equal(javascriptEval('(lambda (x) x)'), '#<procedure lambda>');
  assert.equal(javascriptEval('(define (double n) (* n 2)) double'), '() #<procedure double>');
});

await check('a failure carries its words, and printing reaches the host', async () => {
  const failures = [
    '(guard (e (#t (error-object-message e))) (car (list)))',
    '(guard (e (#t (error-object-message e))) (cdr (list)))',
    '(guard (e (#t (error-object-message e))) (car 5))',
    '(guard (e (#t (error-object-message e))) (undefined-name))',
    '(guard (e (#t (error-object-message e))) (1 2))',
    '(guard (e (#t (error-object-message e))) (list-ref (list 1) 4))',
    '(guard (e (#t (error-object-message e))) (string-ref "hi" 5))',
    '(guard (e (#t (error-object-message e))) (+ 1 "a"))',
    '(guard (e (#t (error-object-message e))) (< 1 "a"))',
    '(guard (e (#t (error-object-message e))) (string-length 5))',
    '(guard (e (#t (error-object-message e))) (substring "hi" "a"))',
    '(guard (e (#t (error-object-message e))) (substring "hello" 3 99))',
    '(guard (e (#t (error-object-message e))) (+ (- 1e999 1e999) 1))',
    '(guard (e (#t (error-object-message e))) (string "x"))',
    '(guard (e (#t (error-object-message e))) (/ 1 0))',
    '(guard (e (#t (error-object-message e))) (quotient 1 0))',
    '(guard (e (#t (error-object-message e))) (car (list 1) (list 2)))',
    '(guard (e (#t (error-object-message e))) ((lambda (x) x)))',
    '(guard (e (#t (error-object-message e))) (error "boom"))',
    '(guard (e (#t (error-object-message e))) (error 1 2))',
    '(guard (e (#t (error-object-message e))) e)',
  ];

  for (const program of failures) {
    const expected = javascriptRun(program);
    const actual = await portedRun(program);
    assert.equal(actual.printed, expected.printed, `the words a guard reports for ${JSON.stringify(program)}`);
    assert.equal(actual.out, expected.out, `nothing printed for ${JSON.stringify(program)}`);
  }

  const printers = [
    '(display "hi")',
    '(write "hi")',
    '(newline)',
    '(display 1.5)',
    '(display "a") (newline) (display "b")',
    '(write (list 1 "x"))',
    '(display (list 1 "x"))',
    '(define (shout x) (display x) (newline) x) (shout 7)',
    '(display "héllo")',
    '(display (string-ref "日本語" 2))',
    '(write #\\é)',
  ];

  for (const program of printers) {
    const expected = javascriptRun(program);
    const actual = await portedRun(program);
    assert.equal(actual.out, expected.out, `the output of ${JSON.stringify(program)}`);
    assert.equal(actual.printed, expected.printed, `the value of ${JSON.stringify(program)}`);
  }

  // A host reads only this call's output, so a second evaluation starts empty.
  await portedRun('(display "first")');
  assert.equal((await portedRun('(display "second")')).out, 'second\n', 'the output buffer is cleared per call');
});

await check('a string counts characters, not bytes', async () => {
  const programs = [
    '(string-length "héllo")',
    '(string-length "日本語")',
    '(string-length "😀")',
    '(string-ref "héllo" 1)',
    '(string-ref "日本語" 2)',
    '(string-ref "😀" 0)',
    '(substring "héllo" 1 3)',
    '(substring "héllo" 1)',
    '(substring "日本語" 1 2)',
    '(string-append "hé" "llo")',
    '(string #\\é)',
    '(string #\\😀)',
    '#\\é',
    '(list #\\a #\\space #\\é)',
    '(string-split "héllo" #\\l)',
    '(string-split "hé" "")',
    '(string-length (string #\\é #\\😀))',
  ];

  for (const program of programs) {
    const expected = javascriptEval(program);
    assert.equal(await portedEval(program), expected, `evaluating ${JSON.stringify(program)}`);
  }

  // A string is stored as its UTF-8 bytes and counted as its characters, so the
  // two only differ for text outside ASCII.
  assert.equal(await portedEval('(string-length "héllo")'), '5', 'five characters');
  assert.equal(await portedEval('(string-ref "héllo" 1)'), '#\\é', 'the second character');

  // Case is mapped for ASCII only: the prototype's `toUpperCase` knows every
  // script, and a table that big has no place in the kernel.
  assert.equal(await portedEval('(string-upcase "hé")'), '"Hé"', 'the kernel maps ASCII case');
  assert.equal(javascriptEval('(string-upcase "hé")'), '"HÉ"', 'the prototype maps every script');
});

await check('the compiled evaluator answers errors as codes instead of trapping', async () => {
  const programs = [
    '(car (list))',
    '(undefined-name)',
    '(+ 1 "a")',
    '(1 2)',
    '(/ 1 0)',
    '(/ 0)',
    '(quotient 1 0)',
    '(list-ref (list 1) 4)',
    '(if)',
    '(substring "hello" 3 99)',
    '(string-ref "hi" 5)',
    '(string-append "a" 1)',
    '`(a ,@1)',
    '(do)',
    '(guard)',
    '(let loop 5)',
    '(guard (e ((= 1 2) (quote x))) (car (list)))',
  ];

  for (const program of programs) {
    assert.match(await portedEval(program), /^error -[12]$/u, `evaluating ${JSON.stringify(program)}`);
    assert.throws(
      () => javascriptEval(program, 20_000),
      LispError,
      `the JavaScript evaluator rejects ${JSON.stringify(program)} too`,
    );
  }

  // A runaway form is one place the two diverge, and the compiled one is the
  // better: JavaScript runs out of native stack (a RangeError no `guard` can
  // catch), where the evaluator in the kernel answers its own error code.
  const runaway = '(define (loop) (loop)) (loop)';
  assert.match(await portedEval(runaway), /^error -[12]$/u, 'a runaway form is an error');
  assert.throws(() => javascriptEval(runaway), RangeError, 'JavaScript overflows its stack instead');
});

/* --------------------------------------------------------- the compiled boot */

group('lisp boot / compiled');

await check('the compiled prompt boots the programs /etc/init.lisp loads', async () => {
  const repl = makeRepl();
  assert.equal(readRow(repl.text, 0), BANNER, 'the banner is the reference banner');
  assert.equal(readRow(repl.text, 1), PROMPT, 'and the prompt waits below it');

  await typeLine(repl, '(echo (string-append "bo" "op"))');
  assert.ok(rowWith(repl.text, 'boop') >= 0, 'echo, which the boot script loaded, prints');

  await typeLine(repl, '(cat "/etc/init.lisp")');
  assert.ok(
    rowWith(repl.text, '(load "/bin/flags.lisp")') >= 0,
    'cat shows the boot script itself, so the program came from a file',
  );

  await typeLine(repl, '(current-output)');
  const value = readRows(repl.text).find((row) => row === '1');
  assert.notEqual(value, undefined, 'and output has a descriptor, as it has in the reference');
});

await check('a machine with no /etc and no /bin runs the standard library', async () => {
  const repl = makeRepl(createRoot({ seed: false, sink: () => 0 }));
  await typeLine(repl, '(echo "from the library")');
  assert.ok(rowWith(repl.text, 'from the library') >= 0, 'the same programs are there anyway');
});

await check('cd, cwd and pwd walk the tree the file calls resolve against', async () => {
  const repl = makeRepl();
  const lastRow = () =>
    readRows(repl.text)
      .filter((row) => row !== '' && row !== PROMPT)
      .at(-1);

  await typeLine(repl, '(cwd)');
  assert.equal(lastRow(), '"/"', 'a session starts at the root');

  await typeLine(repl, '(cd "/etc")');
  assert.equal(lastRow(), '"/etc"', 'cd answers the directory it moved to');
  await typeLine(repl, '(cwd)');
  assert.equal(lastRow(), '"/etc"', 'and the session is there');

  await typeLine(repl, '(pwd)');
  assert.equal(lastRow(), '/etc', 'pwd prints it and says nothing else');

  await typeLine(repl, '(cat "init.lisp")');
  assert.ok(
    rowWith(repl.text, '(load "/bin/flags.lisp")') >= 0,
    'a relative path resolves against the new directory',
  );

  await typeLine(repl, '(cd "/missing")');
  assert.equal(lastRow(), '(errno not-found)', 'a missing directory is an errno');
  await typeLine(repl, '(cwd)');
  assert.equal(lastRow(), '"/etc"', 'and a failed cd leaves the directory alone');

  await typeLine(repl, '(cd "/etc/init.lisp")');
  assert.equal(lastRow(), '(errno not-a-directory)', 'a file is not a directory');

  await typeLine(repl, '(cd "/")');
  await typeLine(repl, '(pwd)');
  assert.equal(lastRow(), '/', 'and back to the root');
});

await check('rm removes the name, so it no longer lists or opens', async () => {
  const repl = makeRepl();
  const lastRow = () =>
    readRows(repl.text)
      .filter((row) => row !== '' && row !== PROMPT)
      .at(-1);
  // The console keeps its scrollback, so a listing is read as the rows below a
  // marker line rather than the whole screen.
  /**
   * @param {string} marker the line the listing starts after
   * @returns {number} how many rows below it hold the removed name
   */
  const listedAfter = (marker) => {
    const rows = readRows(repl.text);
    return rows
      .slice(rows.lastIndexOf(marker) + 1)
      .filter((row) => row === 'gone.txt').length;
  };

  await typeLine(repl, '(write (open "/tmp/gone.txt" (+ open-write open-create)) "bytes")');
  assert.equal(lastRow(), '5', 'the file holds five bytes');

  await typeLine(repl, '(echo "before")');
  await typeLine(repl, '(ls "/tmp")');
  assert.equal(listedAfter('before'), 1, 'and it is in the listing once');

  await typeLine(repl, '(rm "/tmp/gone.txt")');
  assert.equal(lastRow(), '#t', 'rm answers true');

  await typeLine(repl, '(echo "after")');
  await typeLine(repl, '(ls "/tmp")');
  assert.equal(listedAfter('after'), 0, 'the name is gone from the listing');

  await typeLine(repl, '(open "/tmp/gone.txt" open-read)');
  assert.equal(lastRow(), '(errno not-found)', 'and the path no longer opens');

  await typeLine(repl, '(rm "/tmp/gone.txt")');
  assert.equal(lastRow(), '(errno not-found)', 'removing it again finds nothing');
});

await check('a session that runs out of room says so, not an empty error', async () => {
  const repl = makeRepl();
  let line;
  for (let index = 1; index <= 2000 && line === undefined; index += 1) {
    await typeLine(repl, `(define (f${index} x) x)`);
    line = rowsWith(repl.text, 'error:')[0];
  }

  assert.notEqual(line, undefined, 'the session answered with an error');
  const row = readRow(repl.text, line ?? 0);
  assert.doesNotMatch(row, /^error:\s*$/u, 'with words after the colon');
  assert.match(row, /no room left/u, 'the words say what happened');
});

await check('reset at the prompt starts a full session over', async () => {
  const repl = makeRepl();

  let filled = false;
  for (let index = 1; index <= 2000 && !filled; index += 1) {
    await typeLine(repl, `(define (g${index} x) x)`);
    filled = rowsWith(repl.text, 'no room left').length > 0;
  }
  assert.ok(filled, 'the session filled its tables');

  await typeLine(repl, '(define (fresh x) x)');
  assert.ok(rowsWith(repl.text, 'no room left').length >= 2, 'and refuses another definition');

  await typeLine(repl, 'reset');
  assert.ok(rowWith(repl.text, 'session reset') >= 0, 'the prompt started it over');

  await typeLine(repl, '(define (fresh x) (* x 3))');
  await typeLine(repl, '(fresh 1234)');
  assert.equal(rowsWith(repl.text, '3702').length, 1, 'and a definition works again');

  await typeLine(repl, '(echo (string-append "ba" "ck"))');
  assert.ok(rowWith(repl.text, 'back') >= 0, 'with the boot scripts loaded again');
});

await check('a heap reset leaves no session pointing at the tables it freed', async () => {
  /**
   * A console that reports a grid and accepts every other call: enough to boot
   * the prompt, since this check is about the reset path and not about painting.
   *
   * @param {number} number the syscall number
   * @returns {number} its answer
   */
  const syscall = (number) =>
    number === SYSCALL.consoleSize ? (25 << 16) | 80 : 0;
  const { instance } = await WebAssembly.instantiate(KERNEL_BYTES, { env: { syscall } });
  const kernel = /** @type {{ memory: WebAssembly.Memory, boot_lisp: () => void, wdos_in: () => number, wdos_out: () => number, wdos_repl: (length: number) => number, wdos_failure: () => number, wdos_failure_length: () => number }} */ (
    instance.exports
  );

  // A call may grow memory, so the line goes in through a view read at the time.
  /**
   * @param {string} source the line to evaluate
   * @returns {string} its transcript, or `error`
   */
  const run = (source) => {
    const data = new TextEncoder().encode(source);
    new Uint8Array(kernel.memory.buffer).set(data, kernel.wdos_in());
    const length = kernel.wdos_repl(data.length);
    if (length < 0) return 'error';
    const answer = new Uint8Array(kernel.memory.buffer);
    return new TextDecoder().decode(answer.subarray(kernel.wdos_out(), kernel.wdos_out() + length));
  };

  kernel.boot_lisp();
  assert.equal(run('(define kept 7)'), '', 'a definition prints nothing');
  assert.equal(run('kept'), '7\n', 'and the session remembers it');

  // A second boot resets the heap, which hands the tables' addresses out again.
  // The session has to be forgotten with it, or these names would read the new
  // session's values through the old counters.
  kernel.boot_lisp();
  assert.equal(run('kept'), 'error', 'a name from before the reset is gone');

  const failure = new Uint8Array(kernel.memory.buffer);
  const words = new TextDecoder().decode(
    failure.subarray(kernel.wdos_failure(), kernel.wdos_failure() + kernel.wdos_failure_length()),
  );
  assert.match(words, /unbound variable: kept/u, 'it is unbound, not pointing into reused slots');

  assert.equal(run('(define fresh 9)'), '', 'the new session takes definitions');
  assert.equal(run('fresh'), '9\n', 'and reads them back');
});

/**
 * A provider that keeps no offset: it answers `read` forward and refuses `seek`,
 * which is what a stream or a device does.
 *
 * @param {Record<string, string>} files the files it serves, by name
 * @returns {import('../src/fs/vfs.js').Provider} the provider a mount takes
 */
function makeSeeklessProvider(files) {
  /** @type {Map<number, { name: string, at: number }>} */
  const handles = new Map();
  /** @type {Map<string, Uint8Array>} */
  const encoded = new Map();
  let next = 1;

  return {
    /**
     * @param {string} path the path inside the mount
     * @returns {number} a handle, or a negative status
     */
    open(path, flags) {
      const name = path.replace(/^\/+/, '');
      if (!(name in files)) return STATUS.notFound;
      const handle = next;
      next += 1;
      handles.set(handle, { name, at: 0 });
      return handle;
    },
    /**
     * @param {number} handle the handle to release
     * @returns {number} a status
     */
    close(handle) {
      return handles.delete(handle) ? STATUS.ok : STATUS.badHandle;
    },
    /**
     * @param {number} handle the handle to read
     * @param {Uint8Array} buffer where the bytes go
     * @returns {number} how many were read, or a negative status
     */
    read(handle, buffer) {
      const open = handles.get(handle);
      if (!open) return STATUS.badHandle;
      let bytes = encoded.get(open.name);
      if (!bytes) {
        bytes = new TextEncoder().encode(files[open.name] ?? '');
        encoded.set(open.name, bytes);
      }
      const slice = bytes.subarray(open.at, open.at + buffer.length);
      buffer.set(slice, 0);
      open.at += slice.length;
      return slice.length;
    },
    /** @returns {number} a refusal, because there is no offset to move */
    write() {
      return STATUS.invalid;
    },
    /** @returns {number} a refusal: this provider has no offset to seek on */
    seek() {
      return STATUS.invalid;
    },
    /**
     * @param {number} handle the handle to list
     * @param {number} index which entry
     * @param {Uint8Array} buffer where the name goes
     * @returns {number} how many bytes were written, or a negative status
     */
    scan(handle, index, buffer) {
      if (!handles.has(handle)) return STATUS.badHandle;
      if (index > 1) return STATUS.notFound;
      const bytes = new TextEncoder().encode(index === 0 ? '.' : '..');
      const room = bytes.subarray(0, buffer.length);
      buffer.set(room, 0);
      return room.length;
    },
    /** @returns {number} a refusal: nothing here can be made */
    mkdir() {
      return STATUS.invalid;
    },
    /** @returns {number} a refusal: nothing here can be removed */
    remove() {
      return STATUS.invalid;
    },
  };
}

await check('load reads forward when a provider refuses to seek to the end', async () => {
  /** @type {{ machine: Machine | null }} */
  const out = { machine: null };
  const vfs = createRoot({ sink: (bytes) => out.machine?.host.printCells(bytes) ?? bytes.length });
  vfs.mount('/stream', makeSeeklessProvider({
    // Longer than the first block, so the definitions only survive if the copy
    // into the larger block carried every byte over.
    'greet.lisp': `;; ${'y'.repeat(20_000)}\n(define (greet) "from a stream")\n(display "read forward")\n(newline)\n`,
  }));

  const repl = makeRepl(vfs);
  out.machine = repl.machine;

  await typeLine(repl, '(load "/stream/greet.lisp")');
  assert.ok(rowWith(repl.text, 'read forward') >= 0, 'the script ran without a size to go on');

  await typeLine(repl, '(greet)');
  assert.ok(rowWith(repl.text, '"from a stream"') >= 0, 'and its definition is in the session');
});

await check('load reads forward up to its limit when there is no size to check', async () => {
  /** @type {{ machine: Machine | null }} */
  const out = { machine: null };
  const vfs = createRoot({ sink: (bytes) => out.machine?.host.printCells(bytes) ?? bytes.length });
  vfs.mount('/stream', makeSeeklessProvider({ 'huge.lisp': `;; ${'x'.repeat(1_100_000)}\n` }));

  const repl = makeRepl(vfs);
  out.machine = repl.machine;

  await typeLine(repl, '(load "/stream/huge.lisp")');
  const line = rowsWith(repl.text, 'error:').at(-1) ?? -1;
  assert.ok(line >= 0, 'reading forward stopped at the limit');
  assert.match(readRow(repl.text, line), /error: load: that file is too big to load/u, 'and says why');

  await typeLine(repl, '(+ 1 2)');
  assert.equal(rowsWith(repl.text, '3').length, 1, 'and the session carries on');
});

await check('load refuses a file over a megabyte instead of cutting it', async () => {
  /** @type {{ machine: Machine | null }} */
  const out = { machine: null };
  const vfs = createRoot({ sink: (bytes) => out.machine?.host.printCells(bytes) ?? bytes.length });
  const repl = makeRepl(vfs);
  out.machine = repl.machine;

  writeFile(vfs, '/tmp/huge.lisp', `;; ${'x'.repeat(1_100_000)}\n`);
  await typeLine(repl, '(load "/tmp/huge.lisp")');

  const line = rowsWith(repl.text, 'error:').at(-1) ?? -1;
  assert.ok(line >= 0, 'the load failed');
  assert.match(readRow(repl.text, line), /error: load: that file is too big to load/u, 'and says why');

  await typeLine(repl, '(+ 1 2)');
  assert.equal(rowsWith(repl.text, '3').length, 1, 'and the session carries on');
});

await check('a session that grows its heap keeps the host views straight', async () => {
  /** @type {Machine} */
  let machine;
  const vfs = createRoot({ sink: (bytes) => machine.host.printCells(bytes) });
  const repl = makeRepl(vfs);
  machine = repl.machine;

  // A load takes the heap for as much as the file is and never gives it back, so
  // a few large files force the module to grow its memory mid-session — no long
  // run of small ones needed.
  writeFile(vfs, '/tmp/big.lisp', `;; ${'x'.repeat(60_000)}\n`);
  const before = machine.memory.byteLength;
  for (let index = 0; index < 8; index += 1) await typeLine(repl, '(load "/tmp/big.lisp")');
  assert.ok(
    machine.memory.byteLength > before,
    `the heap grew during the session (${before} -> ${machine.memory.byteLength})`,
  );

  // The host reads the path out of the module's memory on every call, so these
  // only work if its views were made again after the growth.
  await typeLine(repl, '(define out (open "/tmp/out.txt" 15))');
  await typeLine(repl, '(write out (string-append "growth " "ok"))');
  await typeLine(repl, '(close out)');
  await typeLine(repl, '(cat "/tmp/out.txt")');

  assert.ok(rowWith(repl.text, 'growth ok') >= 0, 'the bytes written after the growth came back');
});

/* ------------------------------------------------------ a compiled program */

group('lisp compile / prompt');

await check('the prompt compiles a script and runs the module it wrote', async () => {
  const repl = makeRepl();
  const lastRow = () =>
    readRows(repl.text)
      .filter((row) => row !== '' && row !== PROMPT)
      .at(-1);

  await typeLine(
    repl,
    '(write (open "/home/twice.lisp" 14) "(define (twice n) (* n 2)) (twice 21)")',
  );
  assert.ok(readRows(repl.text).some((row) => /^\d+$/u.test(row)), 'the script is written');

  await typeLine(repl, 'compile /home/twice.lisp /home/twice.wasm');
  const compiled = rowsWith(repl.text, 'compiled /home/twice.wasm: ').at(-1) ?? -1;
  assert.ok(compiled >= 0, 'the prompt says the module was written');
  assert.match(
    readRow(repl.text, compiled),
    /^compiled \/home\/twice\.wasm: \d+ bytes$/u,
    'and how many bytes it is',
  );

  await typeLine(repl, 'run /home/twice.wasm');
  assert.equal(lastRow(), '42', 'the module answers what the interpreter answers');

  await typeLine(repl, '(load "/home/twice.lisp")');
  await typeLine(repl, '(twice 21)');
  assert.equal(lastRow(), '42', 'and the interpreter answers the same from the same script');

  // The compiled program's own syscall reaches the host that is running it, so
  // the two boundaries are the same boundary.
  await typeLine(repl, '(write (open "/home/clock.lisp" 14) "(+ 1 (time-ms))")');
  await typeLine(repl, 'compile /home/clock.lisp /home/clock.wasm');
  await typeLine(repl, 'run /home/clock.wasm');
  assert.match(String(lastRow()), /^\d+$/u, 'a compiled program asks the host through syscall 2');

  // A string and a list are pointers into the module's memory, so the host
  // reads them with the memory the module exported.
  await typeLine(
    repl,
    '(write (open "/home/list.lisp" 14) "(list 1 2 (string-append \\"a\\" \\"b\\"))")',
  );
  await typeLine(repl, 'compile /home/list.lisp /home/list.wasm');
  await typeLine(repl, 'run /home/list.wasm');
  assert.equal(lastRow(), '(1 2 "ab")', 'the host reads the list and the string out of the module memory');

  // A compiled program prints through syscall 1, so what it built reaches the
  // console the same way the evaluator's output does.
  await typeLine(
    repl,
    '(write (open "/home/print.lisp" 14) "(display (string-append \\"hi\\" \\"!\\"))")',
  );
  await typeLine(repl, 'compile /home/print.lisp /home/print.wasm');
  await typeLine(repl, 'run /home/print.wasm');
  assert.ok(rowWith(repl.text, 'hi!') >= 0, 'a compiled program prints what it built');

  // A number's text comes from the host, which has the evaluator's formatter.
  await typeLine(repl, '(write (open "/home/count.lisp" 14) "(display (+ 1000 234))")');
  await typeLine(repl, 'compile /home/count.lisp /home/count.wasm');
  await typeLine(repl, 'run /home/count.wasm');
  assert.ok(rowWith(repl.text, '1234') >= 0, 'a compiled program prints what it computed');

  // A list is a chain of cells in the module's memory, and the host prints it.
  await typeLine(repl, '(write (open "/home/items.lisp" 14) "(display (list 1 2 \\"ab\\"))")');
  await typeLine(repl, 'compile /home/items.lisp /home/items.wasm');
  await typeLine(repl, 'run /home/items.wasm');
  assert.ok(rowWith(repl.text, '(1 2 "ab")') >= 0, 'a compiled program prints the list it built');

  // `write` prints the written form, so a string keeps its quotes.
  await typeLine(repl, '(write (open "/home/wrote.lisp" 14) "(write \\"zz\\")")');
  await typeLine(repl, 'compile /home/wrote.lisp /home/wrote.wasm');
  await typeLine(repl, 'run /home/wrote.wasm');
  assert.ok(rowWith(repl.text, '"zz"') >= 0, 'a compiled program prints the written form');

  // `for-each` walks the list in the module's memory and calls the procedure.
  await typeLine(repl, '(write (open "/tmp/q" 14) "(for-each write (list \\"q\\"))")');
  await typeLine(repl, 'compile /tmp/q /tmp/q.wasm');
  await typeLine(repl, 'run /tmp/q.wasm');
  assert.ok(rowWith(repl.text, '"q"') >= 0, 'a compiled program walks a list with a primitive');

  // `map` and `filter` build a new list in the module's memory.
  await typeLine(repl, '(write (open "/tmp/m" 14) "(display (map car (list (list 1 2))))")');
  await typeLine(repl, 'compile /tmp/m /tmp/m.wasm');
  await typeLine(repl, 'run /tmp/m.wasm');
  assert.ok(rowWith(repl.text, '(1)') >= 0, 'a compiled program maps a list');

  await typeLine(repl, '(write (open "/tmp/f" 14) "(display (filter (lambda (x) #t) (list 3)))")');
  await typeLine(repl, 'compile /tmp/f /tmp/f.wasm');
  await typeLine(repl, 'run /tmp/f.wasm');
  assert.ok(rowWith(repl.text, '(3)') >= 0, 'a compiled program filters a list');

  // A top-level value lives in the module's memory, so `set!` can change it.
  await typeLine(repl, '(write (open "/tmp/s" 14) "(define s \\"a\\")(set! s \\"b\\")(write s)")');
  await typeLine(repl, 'compile /tmp/s /tmp/s.wasm');
  await typeLine(repl, 'run /tmp/s.wasm');
  assert.ok(rowWith(repl.text, '"b"') >= 0, 'a compiled program keeps state with set!');

  // WASM has no power instruction, so `expt` asks the host through syscall 21.
  await typeLine(repl, '(write (open "/tmp/e" 14) "(display (expt 2 20))")');
  await typeLine(repl, 'compile /tmp/e /tmp/e.wasm');
  await typeLine(repl, 'run /tmp/e.wasm');
  assert.ok(rowWith(repl.text, '1048576') >= 0, 'a compiled program raises a number to a power');
});

await check('compile and run say what stopped them', async () => {
  const repl = makeRepl();
  const lastRow = () =>
    readRows(repl.text)
      .filter((row) => row !== '' && row !== PROMPT)
      .at(-1);

  await typeLine(repl, 'compile /home/missing.lisp /home/x.wasm');
  assert.equal(lastRow(), 'error: cannot compile /home/missing.lisp: -2', 'a missing script is a status');

  await typeLine(repl, '(write (open "/home/bad.lisp" 14) "(set! 1 2)")');
  await typeLine(repl, 'compile /home/bad.lisp /home/x.wasm');
  assert.equal(
    lastRow(),
    'error: cannot compile /home/bad.lisp: -7',
    'a form the compiler refuses is one line, not a module',
  );

  await typeLine(repl, 'run /home/bad.lisp');
  assert.equal(lastRow(), 'error: cannot run /home/bad.lisp: -7', 'a file that is not a module is refused');

  await typeLine(repl, 'compile /home/bad.lisp');
  assert.equal(lastRow(), 'error: compile needs a script and a module path', 'one path is not enough');

  await typeLine(repl, '(+ 1 2)');
  assert.equal(lastRow(), '3', 'and the session carries on');
});

await check('a script on a mount that answers late compiles and runs', async () => {
  const root = store();
  addFile(root, 's.lisp').data = new TextEncoder().encode('(define (twice n) (* n 2)) (twice 21)');
  const repl = makeRepl(createRoot({ seed: false, home: new OpfsProvider({ root }), sink: () => 0 }));

  await typeWaiting(repl, 'compile /home/s.lisp /home/s.wasm');
  assert.equal(
    rowsWith(repl.text, 'compiled /home/s.wasm: ').length,
    1,
    'the module was written to the store, and said so once',
  );
  assert.equal(rowsWith(repl.text, 'error: cannot').length, 0, 'and the wait was not a failure line');

  await typeWaiting(repl, 'run /home/s.wasm');
  assert.equal(readRows(repl.text).filter((row) => row === '42').length, 1, 'and the module ran from the store');

  await typeLine(repl, '(+ 1 2)');
  assert.equal(readRows(repl.text).filter((row) => row === '3').length, 1, 'the session carries on');
});

await check('a script written at the prompt on /home compiles and runs', async () => {
  const root = store();
  const repl = makeRepl(createRoot({ seed: false, home: new OpfsProvider({ root }), sink: () => 0 }));

  // The prompt writes the script itself: nobody closes the fd, because nobody
  // holds it, so the bytes have to be in the store when the write answers.
  await typeWaiting(repl, '(write (open "/home/w.lisp" 14) "(define (twice n) (* n 2)) (twice 21)")');
  assert.equal(rowsWith(repl.text, '37').length, 1, 'the write answered the bytes it staged');

  await typeWaiting(repl, 'compile /home/w.lisp /home/w.wasm');
  assert.equal(rowsWith(repl.text, 'compiled /home/w.wasm: ').length, 1, 'and the script it wrote is what compiled');
  assert.equal(rowsWith(repl.text, 'error: cannot').length, 0, 'with no failure line');

  await typeWaiting(repl, 'run /home/w.wasm');
  assert.equal(readRows(repl.text).filter((row) => row === '42').length, 1, 'and the module it made runs');
});

await check('save and restore wait for a mount that answers late', async () => {
  const root = store();
  const repl = makeRepl(createRoot({ seed: false, home: new OpfsProvider({ root }), sink: () => 0 }));

  await typeLine(repl, '(define (twice n) (* n 2))');
  await typeWaiting(repl, 'save /home/session.img');
  assert.equal(
    rowsWith(repl.text, 'saved /home/session.img: ').length,
    1,
    'the image went to the store, and said so once',
  );
  assert.equal(rowsWith(repl.text, 'error: cannot save').length, 0, 'with no failure line');

  // A definition the image does not carry, so the answer below can only come
  // from the image.
  await typeLine(repl, '(define (thrice n) (* n 3))');
  await typeWaiting(repl, 'restore /home/session.img');
  assert.equal(
    rowsWith(repl.text, 'restored /home/session.img: ').length,
    1,
    'the image came back out of the store, and said so once',
  );
  assert.equal(rowsWith(repl.text, 'error: cannot restore').length, 0, 'with no failure line');

  await typeLine(repl, '(twice 21)');
  assert.equal(readRows(repl.text).filter((row) => row === '42').length, 1, 'the session the image carried answers');
});

report();
