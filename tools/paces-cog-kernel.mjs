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
import { cogTranscript, sessions, typeLines, wdosTranscript } from './cog-transcripts.mjs';
import { addFile, quiet, store } from './opfs-fake.mjs';
import { ATLAS, check, group, makeKeyboard, pageOf, report } from './paces-fixtures.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * A booted cog-lisp prompt on an 80x20 console that can be typed at.
 *
 * @param {object} [options] how to build it
 * @param {import('../src/fs/vfs.js').Provider | null} [options.home] what answers under `/home`
 * @param {number} [options.timeBudgetMs] how long one datum may run
 * @param {string | null} [options.init] a file to load at boot; `/etc/init.lisp` when not said
 * @returns {{ machine: Machine, text: TextDisplay, type: (line: string) => Promise<void>, rows: () => string[] }} the prompt
 */
function prompt({ home = null, timeBudgetMs, init } = {}) {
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
    '> (sq 12)',
    '144',
    // As cog-lisp's REPL does, nothing starts a row after what a program left
    // unfinished: the error runs on from it.
    '> (display "hi")',
    'hi> (car 5)',
    'error: car: not a pair: 5',
    'restarts: abort',
    '> (list 1/2 "s" #\\a (vector 1 2))',
    '(1/2 "s" #\\a #(1 2))',
    '> (if #f #f)',
    '>',
  ]);
});

await check('an unhandled error names the restarts that were on offer where it was raised', async () => {
  const p = prompt();
  await p.type('undefined-thing');
  await p.type('(raise 5)');
  await p.type('(+ 1 1)');
  assert.deepEqual(p.rows().slice(1), [
    '> undefined-thing',
    'error: unbound variable: undefined-thing',
    'restarts: use-value store-value abort',
    '> (raise 5)',
    'error: uncaught raise: 5',
    'restarts: abort',
    '> (+ 1 1)',
    '2',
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
    '> (define x 1) (define y 2) (swap! x y) (list x y)',
    '(2 1)',
    '> (define (use v) (invoke-restart (quote use-value) v))',
    '> (define (try) (restart-case (error "no") (use-value (v) v)))',
    '> (try)',
    'error: no',
    'restarts: use-value abort',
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
    'first loaded "/home/note.lisp"',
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

group('cog kernel / bin');

await check('a seeded machine boots its /etc/init.lisp, which loads /bin', async () => {
  const p = prompt();
  await p.type('(cat "/etc/init.lisp")');
  const rows = p.rows();
  assert.ok(rows.includes('(load "/bin/ls.lisp")'), 'the boot script loads the programs');
  await p.type('(procedure-documentation ls)');
  assert.match(p.rows().at(-3) ?? '', /^"\(ls \[directory\]\)/u, 'and they are documented');
});

await check('echo, pwd, cd and ls walk the tree', async () => {
  const p = prompt();
  await p.type('(echo "a" 1 (list 2))');
  await p.type('(pwd)');
  await p.type('(mkdir "/tmp/d" "/tmp/d/e")');
  await p.type('(cd "/tmp/d")');
  await p.type('(call-with-output-file "f.txt" (lambda (o) (display "x" o)))');
  await p.type('(ls)');
  await p.type('(cd) (pwd)');
  assert.deepEqual(p.rows().slice(1), [
    '> (echo "a" 1 (list 2))',
    'a 1 (2)',
    '> (pwd)',
    '/',
    '> (mkdir "/tmp/d" "/tmp/d/e")',
    '> (cd "/tmp/d")',
    '"/tmp/d"',
    '> (call-with-output-file "f.txt" (lambda (o) (display "x" o)))',
    '> (ls)',
    'e/',
    'f.txt',
    '> (cd) (pwd)',
    '"/"',
    '/',
    '>',
  ]);
});

await check('cat, cp and rm work on files, and a missing source leaves the target alone', async () => {
  const p = prompt();
  await p.type('(with-output-to-file "/tmp/a" (lambda () (display "one") (newline)))');
  await p.type('(cp "/tmp/a" "/tmp/b") (cat "/tmp/b" "/tmp/a")');
  await p.type('(cp "/tmp/nope" "/tmp/b")');
  await p.type('(cat "/tmp/b") (rm "/tmp/a" "/tmp/b") (ls "/tmp")');
  assert.deepEqual(p.rows().slice(1), [
    '> (with-output-to-file "/tmp/a" (lambda () (display "one") (newline)))',
    '> (cp "/tmp/a" "/tmp/b") (cat "/tmp/b" "/tmp/a")',
    'one',
    'one',
    '> (cp "/tmp/nope" "/tmp/b")',
    'error: call-with-input-file: file not found: /tmp/nope',
    'restarts: abort',
    '> (cat "/tmp/b") (rm "/tmp/a" "/tmp/b") (ls "/tmp")',
    'one',
    '>',
  ]);
});

await check('a failed call is a file error with its words, which a program can guard', async () => {
  const p = prompt();
  await p.type('(ls "/etc/init.lisp")');
  await p.type('(cd "/nope")');
  await p.type('(mkdir "/tmp")');
  await p.type('(guard (e ((file-error? e) (quote handled))) (rm "/nope"))');
  assert.deepEqual(p.rows().slice(1), [
    '> (ls "/etc/init.lisp")',
    'error: directory-list: not a directory: /etc/init.lisp',
    'restarts: abort',
    '> (cd "/nope")',
    'error: change-directory: file not found: /nope',
    'restarts: abort',
    '> (mkdir "/tmp")',
    'error: make-directory: invalid path or name: /tmp',
    'restarts: abort',
    '> (guard (e ((file-error? e) (quote handled))) (rm "/nope"))',
    'handled',
    '>',
  ]);
});

await check('the boot script prints the store line the page leaves in /etc/store.txt', () => {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
  text.layout(pageOf(640, 240));
  /** @type {Machine | null} */
  let held = null;
  const vfs = createRoot({ sink: (bytes) => /** @type {Machine} */ (held).host.printCells(bytes) });
  const fd = /** @type {number} */ (vfs.open('/etc/store.txt', 2 | 4 | 8));
  vfs.write(fd, new TextEncoder().encode('home: test, 1 MB free'));
  vfs.close(fd);
  const machine = new Machine({ terminal: text, kernel: createCogKernel({ readLib: (path) => readFileSync(join(ROOT, path), 'utf8') }), vfs });
  held = machine;
  machine.boot();
  machine.tick();
  let rows = '';
  for (let column = 0; column < text.cols; column += 1) rows += text.cell(column, 1);
  assert.equal(rows.trimEnd(), 'home: test, 1 MB free');
  assert.equal(text.cell(0, 2), '>', 'and the prompt starts the next row');
});

await check('a program edited on the machine is what loads', async () => {
  const p = prompt();
  await p.type('(with-output-to-file "/bin/echo.lisp" (lambda () (write (quote (define (echo . x) (quote mine))))))');
  await p.type('(load "/bin/echo.lisp") (echo)');
  assert.equal(p.rows().at(-2), 'mine');
});

await check('(exit) halts the machine with its status', async () => {
  const p = prompt();
  await p.type('(exit 3)');
  assert.equal(p.machine.status, 'halted');
  assert.equal(p.machine.exitCode, 3);
});

group('cog kernel / transcripts');

// Each session in tests/cog/transcripts/ was typed into cog-lisp itself, and
// what it printed is committed beside it (`node tools/cog-transcripts.mjs
// --capture` takes it again). The wdos prompt is to print the same, but for the
// restarts line it adds after an error, which cog-lisp's break loop prints in
// its own words at a console and not at all when piped.
for (const name of sessions()) {
  await check(`${name}: the prompt prints what cog-lisp printed`, async () => {
    assert.equal(await wdosTranscript(name), cogTranscript(name));
  });
}

group('cog kernel / compiled transcripts');

// The same sessions typed into the compiled REPL (TODO.md, E7): the runtime and
// each line compiled by lib/compiler/. It prints the same rows, but for these,
// which wait on ratios and floats, the rest of the numeric tower.
const COMPILED_GAPS = new Map([
  ['errors:24', 'floats'],
  ['errors:26', 'floats: exact'],
  ['printing:1', 'floats and ratios'],
  ['printing:2', 'floats'],
  ['printing:3', 'floats'],
  ['printing:17', 'ratios'],
]);
for (const name of sessions()) {
  await check(`${name}: the compiled REPL prints what cog-lisp printed`, async () => {
    const want = cogTranscript(name).split('\n');
    const got = (await wdosTranscript(name, { compiled: true })).split('\n');
    assert.equal(got.length, want.length, 'as many rows');
    want.forEach((row, i) => {
      if (!COMPILED_GAPS.has(`${name}:${i + 1}`)) assert.equal(got[i], row, `row ${i + 1}`);
    });
  });
}

// The compiled REPL reads the machine's files, as E3's prompt does: a load
// runs each form of the file, a relative path in it is relative to its
// folder, and a file that is not there is the same error.
await check('the compiled REPL loads and reads the machine\'s files as E3\'s prompt does', async () => {
  const files = {
    '/etc/twice.lisp': '(define (twice x) (* 2 x))\n(define first-line (call-with-input-file "words.txt" read-line))\n',
    '/etc/words.txt': 'alpha beta\ngamma\n',
  };
  const typed = [
    '(load "/etc/twice.lisp")',
    '(list (twice 21) first-line)',
    '(file-exists? "/etc/words.txt")',
    '(call-with-input-file "/etc/words.txt" (lambda (p) (read p) (read p)))',
    '(open-input-file "/etc/nope.txt")',
    '(twice 5)',
  ];
  assert.equal(await typeLines(typed, { compiled: true, files }), await typeLines(typed, { files }));
});

// The compiled REPL boots as E3's prompt does: it loads the seeded
// /etc/init.lisp, which loads /bin, and the programs there run compiled. They
// list, make, write, copy and remove files and directories, and fail in the
// same words.
await check('the compiled REPL boots through /etc/init.lisp and runs /bin as E3\'s prompt does', async () => {
  const files = { '/etc/store.txt': 'home: a test machine' };
  const typed = [
    '(ls "/bin")',
    '(echo "a" 1 (quote b))',
    '(cd "/tmp") (pwd)',
    '(mkdir "/tmp/new")',
    '(call-with-output-file "new/x.txt" (lambda (p) (write-string "h\u00e9llo" p) (newline p)))',
    '(cat "/tmp/new/x.txt")',
    '(cp "new/x.txt" "/tmp/y.txt") (ls)',
    '(rm "/tmp/y.txt") (ls "/tmp")',
    '(ls "/nope")',
    '(directory? "/etc") (directory? "/etc/init.lisp")',
    '(delete-file "/nope")',
    '(make-directory "/tmp/new")',
    '(change-directory "/etc/init.lisp")',
    '(call-with-output-file "/nodir/x" (lambda (p) 1))',
    '(with-output-to-file "/tmp/w" (lambda () (display 42) 7))',
    '(cat "/tmp/w")',
    '(file-exists? "w") (cd "..") (load "tmp/w")',
  ];
  const e3 = await typeLines(typed, { files, boot: true });
  assert.match(e3, /^home: a test machine\n/u, 'the boot script ran');
  assert.match(e3, /h\u00e9llo/u, 'and the session wrote and read a file');
  assert.equal(await typeLines(typed, { compiled: true, files, boot: true }), e3);
});

report();
