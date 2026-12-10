/**
 * Cog kernel paces: the cog-lisp prompt (`src/cog/kernel.js`) on a machine,
 * typed at through the console's line editor and read back from its cells.
 *
 * Run by `npm run paces`, after the cog suites.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createCogKernel } from '../src/cog/kernel.js';
import { TextDisplay } from '../src/display/text.js';
import { OpfsProvider } from '../src/fs/providers/opfs.js';
import { createRoot } from '../src/fs/root.js';
import { Machine } from '../src/os/index.js';
import { addFile, quiet, store } from './opfs-fake.mjs';
import { ATLAS, check, group, makeKeyboard, pageOf, report } from './paces-fixtures.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * A booted cog-lisp prompt on an 80x20 console that can be typed at.
 *
 * @param {object} [options] how to build it
 * @param {import('../src/fs/vfs.js').Provider | null} [options.home] what answers under `/home`
 * @param {number} [options.timeBudgetMs] how long one datum may run
 * @param {string | null} [options.init] a file to load at boot
 * @returns {{ machine: Machine, text: TextDisplay, type: (line: string) => Promise<void>, rows: () => string[] }} the prompt
 */
function prompt({ home = null, timeBudgetMs, init = null } = {}) {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
  text.layout(pageOf(640, 240));
  /** @type {Machine | null} */
  let held = null;
  const vfs = createRoot({ sink: (bytes) => /** @type {Machine} */ (held).host.printCells(bytes), home });
  const kernel = createCogKernel({
    timeBudgetMs,
    init,
    readLib: (path) => readFileSync(join(ROOT, path), 'utf8'),
  });
  const machine = new Machine({ terminal: text, kernel, vfs });
  held = machine;
  machine.boot();
  machine.tick();
  return {
    machine,
    text,
    async type(line) {
      for (const key of line) keyboard.key(key);
      keyboard.key('Enter');
      await Promise.resolve();
      machine.tick();
    },
    rows() {
      /** @type {string[]} */
      const rows = [];
      for (let row = 0; row < text.rows; row += 1) {
        let line = '';
        for (let column = 0; column < text.cols; column += 1) line += text.cell(column, row);
        rows.push(line.replace(/ +$/u, ''));
      }
      while (rows.length > 0 && rows[rows.length - 1] === '') rows.pop();
      return rows;
    },
  };
}

group('cog kernel');

await check('boot announces cog-lisp and prompts', () => {
  const { rows, machine } = prompt();
  assert.deepEqual(rows(), ['cog-lisp 0.1.0', '>']);
  assert.equal(machine.status, 'running');
});

await check('a session reads, evaluates and prints as cog-lisp\'s REPL does', async () => {
  const p = prompt();
  await p.type('(define (sq x) (* x x))');
  await p.type('(sq 12)');
  await p.type('(display "hi")');
  await p.type('(car 5)');
  await p.type('(list 1/2 "s" #\\a (vector 1 2))');
  await p.type('(if #f #f)');
  assert.deepEqual(p.rows(), [
    'cog-lisp 0.1.0',
    '> (define (sq x) (* x x))',
    'sq',
    '> (sq 12)',
    '144',
    '> (display "hi")',
    'hi',
    '> (car 5)',
    'error: car: not a pair: 5',
    '> (list 1/2 "s" #\\a (vector 1 2))',
    '(1/2 "s" #\\a #(1 2))',
    '> (if #f #f)',
    '>',
  ]);
});

await check('a datum left open is read on to the next line, with no prompt between', async () => {
  const p = prompt();
  await p.type('(+ 1');
  await p.type('2)');
  await p.type('1 2 (+ 1 2)');
  assert.deepEqual(p.rows(), ['cog-lisp 0.1.0', '> (+ 1', '2)', '3', '> 1 2 (+ 1 2)', '1', '2', '3', '>']);
});

await check('a read error drops the rest of the line and the prompt carries on', async () => {
  const p = prompt();
  await p.type('1 ) 2');
  await p.type('7');
  assert.deepEqual(p.rows(), ['cog-lisp 0.1.0', '> 1 ) 2', '1', 'error: unexpected )', '> 7', '7', '>']);
});

await check('syntax-rules, conditions and restarts work at the prompt', async () => {
  const p = prompt();
  await p.type('(define-syntax swap!');
  await p.type('  (syntax-rules () ((_ a b) (let ((t a)) (set! a b) (set! b t)))))');
  await p.type('(define x 1) (define y 2) (swap! x y) (list x y)');
  await p.type('(define (use v) (invoke-restart (quote use-value) v))');
  await p.type('(define (try) (restart-case (error "no") (use-value (v) v)))');
  await p.type('(try)');
  await p.type('(with-exception-handler (lambda (c) (use 9)) try)');
  await p.type('(begin (abort) 1)');
  assert.deepEqual(p.rows().slice(1), [
    '> (define-syntax swap!',
    '  (syntax-rules () ((_ a b) (let ((t a)) (set! a b) (set! b t)))))',
    'swap!',
    '> (define x 1) (define y 2) (swap! x y) (list x y)',
    'x',
    'y',
    '(2 1)',
    '> (define (use v) (invoke-restart (quote use-value) v))',
    'use',
    '> (define (try) (restart-case (error "no") (use-value (v) v)))',
    'try',
    '> (try)',
    'error: no',
    '> (with-exception-handler (lambda (c) (use 9)) try)',
    '9',
    '> (begin (abort) 1)',
    '>',
  ]);
});

await check('files: a program writes and reads the machine\'s tree through the syscalls', async () => {
  const p = prompt();
  await p.type('(with-output-to-file "/tmp/a.txt" (lambda () (write (list 1 "two"))))');
  await p.type('(call-with-input-file "/tmp/a.txt" read)');
  await p.type('(file-exists? "/tmp/a.txt")');
  await p.type('(delete-file "/tmp/a.txt") (file-exists? "/tmp/a.txt")');
  await p.type('(guard (e ((file-error? e) (condition-report e))) (open-input-file "nope"))');
  assert.deepEqual(p.rows().slice(1), [
    '> (with-output-to-file "/tmp/a.txt" (lambda () (write (list 1 "two"))))',
    '> (call-with-input-file "/tmp/a.txt" read)',
    '(1 "two")',
    '> (file-exists? "/tmp/a.txt")',
    '#t',
    '> (delete-file "/tmp/a.txt") (file-exists? "/tmp/a.txt")',
    '#f',
    '> (guard (e ((file-error? e) (condition-report e))) (open-input-file "nope"))',
    '"open-input-file: file not found: nope"',
    '>',
  ]);
});

await check('a file call that answers late stops the datum, which finishes once on a later tick', async () => {
  const root = store();
  addFile(root, 'note.lisp').data = new TextEncoder().encode('(define noted 41) (display "loaded ")');
  const p = prompt({ home: new OpfsProvider({ root }) });
  await p.type('(display "first ") (load "/home/note.lisp") (+ noted 1)');
  for (let attempt = 0; attempt < 16 && p.rows().at(-1) !== '>'; attempt += 1) {
    await quiet();
    p.machine.tick();
  }
  assert.deepEqual(p.rows(), [
    'cog-lisp 0.1.0',
    '> (display "first ") (load "/home/note.lisp") (+ noted 1)',
    'first loaded',
    '"/home/note.lisp"',
    '42',
    '>',
  ]);
});

await check('a form that runs past its budget is interrupted, and the prompt carries on', async () => {
  const p = prompt({ timeBudgetMs: 20 });
  await p.type('(guard (e (#t (quote caught))) (let loop () (loop)))');
  await p.type('(+ 1 1)');
  assert.deepEqual(p.rows().slice(2), ['error: interrupted: the form ran past its time budget', '> (+ 1 1)', '2', '>']);
});

await check('a deep recursion reports a stack overflow instead of killing the machine', async () => {
  const p = prompt();
  await p.type('(define (down n) (+ 1 (down n)))');
  await p.type('(down 1)');
  assert.equal(p.rows().at(-2), 'error: stack overflow');
  assert.equal(p.machine.status, 'running');
});

await check('boot loads its init file when the tree has one', async () => {
  const missing = prompt({ init: '/tmp/none.lisp' });
  assert.deepEqual(missing.rows(), ['cog-lisp 0.1.0', '>'], 'a missing init file is passed over');

  // The init file is on a store that answers late, so the boot itself waits.
  const root = store();
  addFile(root, 'init.lisp').data = new TextEncoder().encode('(define greeting "hello")');
  const p = prompt({ home: new OpfsProvider({ root }), init: '/home/init.lisp' });
  for (let attempt = 0; attempt < 16 && p.rows().at(-1) !== '>'; attempt += 1) {
    await quiet();
    p.machine.tick();
  }
  await p.type('greeting');
  assert.deepEqual(p.rows(), ['cog-lisp 0.1.0', '> greeting', '"hello"', '>']);
});

await check('(exit) halts the machine with its status', async () => {
  const p = prompt();
  await p.type('(exit 3)');
  assert.equal(p.machine.status, 'halted');
  assert.equal(p.machine.exitCode, 3);
});

report();
