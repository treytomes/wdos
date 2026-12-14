/**
 * Cog kernel paces: the cog-lisp prompt (`src/cog/kernel.js`) on a machine,
 * typed at through the console's line editor and read back from its cells.
 *
 * Run by `npm run paces`, after the cog suites.
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createCogKernel } from '../src/cog/kernel.js';
import { environmentSource } from '../src/os/user-config.js';
import { TextDisplay } from '../src/display/text.js';
import { OpfsProvider } from '../src/fs/providers/opfs.js';
import { createRoot } from '../src/fs/root.js';
import { seedRoot } from '../src/fs/seed.js';
import { OPEN } from '../src/fs/status.js';
import { Machine } from '../src/os/index.js';
import { createReplWorkerKernel } from '../src/wasm/repl-worker-kernel.js';
import { APP_BANNER, APP_CONFIG } from './app-config.mjs';
import { COMPILED_ONLY, cogTranscript, sessions, typeLines, wdosTranscript } from './cog-transcripts.mjs';
import { addFile, quiet, store } from './opfs-fake.mjs';
import { ATLAS, check, group, makeKeyboard, pageOf, report } from './paces-fixtures.mjs';
import { spawnNodeWorker } from './repl-worker-node.mjs';
import { measure } from './stack-depth/measure.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Tick a machine until what a check waits for happens.
 *
 * @param {Machine} machine the machine
 * @param {() => boolean} done what we are waiting for
 * @returns {Promise<boolean>} whether it happened before the wait ran out
 */
async function waitFor(machine, done) {
  for (const start = Date.now(); Date.now() - start < 10000; ) {
    machine.tick();
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (done()) return true;
  }
  return false;
}

/**
 * A booted cog-lisp prompt on an 80x20 console that can be typed at.
 *
 * @param {object} [options] how to build it
 * @param {import('../src/fs/vfs.js').Provider | null} [options.home] what answers under `/home`
 * @param {number} [options.timeBudgetMs] how long one datum may run
 * @param {string | null} [options.init] a file to load at boot; `/etc/init.lisp` when not said
 * @param {string} [options.environment] the generated VM environment file
 * @returns {{ machine: Machine, text: TextDisplay, type: (line: string) => Promise<void>, rows: () => string[] }} the prompt
 */
function prompt({ home = null, timeBudgetMs, init, environment } = {}) {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
  text.layout(pageOf(640, 240));
  /** @type {Machine | null} */
  let held = null;
  const vfs = createRoot({ sink: (bytes) => /** @type {Machine} */ (held).host.printCells(bytes), home });
  if (environment !== undefined) seedRoot(vfs, [['/etc/environment.lisp', environment]]);
  const kernel = createCogKernel({
    timeBudgetMs,
    init,
    config: APP_CONFIG,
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

await check('boot announces the app from its config, and prompts', () => {
  const { rows, machine } = prompt();
  assert.deepEqual(rows(), [APP_BANNER, '>']);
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
    APP_BANNER,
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

for (const compiled of [false, true]) {
  await check(`${compiled ? 'compiled' : 'reference'}: _ holds the last interactive result`, async () => {
    const typed = [
      '_',
      '(* 6 7)',
      '(+ _ 8)',
      '_',
      '(define (previous) _)',
      '(if #f #f)',
      '(display "hi")',
      '',
      '(car 5)',
      '_',
      '1 (+ _ 2)',
      '(begin (eval 99) (previous))',
      '(load "/home/last.lisp")',
      '_',
      '#f',
      '_',
      "'()",
      '_',
    ];
    const want = [
      '> error: unbound variable: _',
      '> 42',
      '> 50',
      '> 50',
      '> > > hi> > error: car: not a pair: 5',
      '> 50',
      '> 1',
      '3',
      '> 3',
      '> 3"/home/last.lisp"',
      '> "/home/last.lisp"',
      '> #f',
      '> #f',
      '> ()',
      '> ()',
      '> ',
    ].join('\n');
    assert.equal(await typeLines(typed, {
      compiled,
      files: { '/home/last.lisp': '(display _) 999' },
    }), want);
  });
}

// A program asks for a line: the form waits, the editor opens where it printed
// its question, and the line a person types is what it reads. A line emptied
// with Enter alone is "", and the next read asks for another.
await check('a program reads a line a person types while it runs', async () => {
  const p = prompt();
  await p.type('(display "Name? ") (read-line)');
  assert.equal(await waitFor(p.machine, () => p.text.typing !== null), true, 'the editor opens while the form waits');
  await p.type('ada');
  await waitFor(p.machine, () => (p.rows().at(-1) ?? '') === '>');
  await p.type('(list (read-line) (read-line))');
  assert.equal(await waitFor(p.machine, () => p.text.typing !== null), true, 'and again for the second read');
  await p.type('one');
  await waitFor(p.machine, () => p.text.typing !== null);
  await p.type('');
  await waitFor(p.machine, () => (p.rows().at(-1) ?? '') === '>');
  assert.deepEqual(p.rows(), [
    APP_BANNER,
    '> (display "Name? ") (read-line)',
    'Name? ada',
    '"ada"',
    '> (list (read-line) (read-line))',
    'one',
    '',
    '("one" "")',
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
  assert.deepEqual(p.rows(), [APP_BANNER, '> (+ 1', '2)', '3', '> 1 2 (+ 1 2)', '1', '2', '3', '>']);
});

await check('a read error drops the rest of the line and the prompt carries on', async () => {
  const p = prompt();
  await p.type('1 ) 2');
  await p.type('7');
  assert.deepEqual(p.rows(), [APP_BANNER, '> 1 ) 2', '1', 'error: unexpected )', '> 7', '7', '>']);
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
    APP_BANNER,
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

// The form a long-line pace types on the bottom row: 120 characters, so it
// wraps onto a second row, and its value says it arrived whole.
const LONG_FORM = `(string-length "${'x'.repeat(100)}") ; ${'y'.repeat(80)}`.slice(0, 120);

// A line typed when the prompt is on the screen's last row scrolls the page up
// as it wraps, and reaches the reader whole. It was once cut at the right edge,
// leaving an unbalanced form the reader waited on for good.
await check('a line longer than a row, typed on the bottom row, is read whole', async () => {
  const p = prompt({ init: null });
  for (let i = 0; i < 12; i += 1) await p.type(`${i}`);
  assert.equal(p.rows().length, 20, 'the prompt is on the last row');
  await p.type(LONG_FORM);
  assert.deepEqual(p.rows().slice(-4), [`> ${LONG_FORM.slice(0, 78)}`, LONG_FORM.slice(78), '100', '>']);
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
  assert.deepEqual(missing.rows(), [APP_BANNER, '>'], 'a missing init file is passed over');

  // The init file is on a store that answers late, so the boot itself waits.
  const root = store();
  addFile(root, 'init.lisp').data = new TextEncoder().encode('(define greeting "hello")');
  const p = prompt({ home: new OpfsProvider({ root }), init: '/home/init.lisp' });
  for (let attempt = 0; attempt < 16 && p.rows().at(-1) !== '>'; attempt += 1) {
    await quiet();
    p.machine.tick();
  }
  await p.type('greeting');
  assert.deepEqual(p.rows(), [APP_BANNER, '> greeting', '"hello"', '>']);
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
  const machine = new Machine({
    terminal: text,
    kernel: createCogKernel({ config: APP_CONFIG, readLib: (path) => readFileSync(join(ROOT, path), 'utf8') }),
    vfs,
  });
  held = machine;
  machine.boot();
  machine.tick();
  let rows = '';
  for (let column = 0; column < text.cols; column += 1) rows += text.cell(column, 1);
  assert.equal(rows.trimEnd(), 'home: test, 1 MB free');
  assert.equal(text.cell(0, 2), '>', 'and the prompt starts the next row');
});

await check("a seed with the page's lib/ makes /lib and its folders first", () => {
  const vfs = createRoot({ seed: false });
  const report = seedRoot(vfs, [
    ['/lib/documentation.lisp', '(car "Lists" procedure "(car pair)" "The first element of pair.")\n'],
    ['/lib/compiler/syntax-rules.lisp', ';; the expander\n'],
  ]);
  assert.equal(report.failed, 0, 'nothing failed');
  assert.deepEqual(report.created, ['/etc', '/bin', '/lib', '/lib/compiler', '/lib/documentation.lisp', '/lib/compiler/syntax-rules.lisp']);
});

await check('a fresh root is seeded with /etc and /bin, and a second seed keeps what is there', async () => {
  const vfs = createRoot({ seed: false });
  const first = seedRoot(vfs);
  assert.equal(first.failed, 0, 'nothing failed');
  for (const path of ['/etc', '/bin', '/etc/init.lisp', '/bin/ls.lisp']) {
    assert.ok(first.created.includes(path), `the first seed made ${path}`);
  }

  const edited = new TextEncoder().encode('(define (ls . x) (quote mine))\n');
  const fd = /** @type {number} */ (vfs.open('/bin/ls.lisp', OPEN.write | OPEN.truncate));
  vfs.write(fd, edited);
  vfs.close(fd);

  const second = seedRoot(vfs);
  assert.deepEqual(second.created, [], 'a second seed makes nothing');
  assert.equal(second.failed, 0);
  assert.ok(second.kept.includes('/bin/ls.lisp'), 'and keeps the program');
  const back = /** @type {number} */ (vfs.open('/bin/ls.lisp', OPEN.read));
  const bytes = new Uint8Array(64);
  const count = /** @type {number} */ (vfs.read(back, bytes));
  vfs.close(back);
  assert.equal(new TextDecoder().decode(bytes.subarray(0, count)), '(define (ls . x) (quote mine))\n', 'as it was edited');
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

await check('(reboot) halts the machine for a fresh one', async () => {
  const p = prompt();
  await p.type('(reboot)');
  assert.equal(p.machine.status, 'halted', 'the machine stops');
  assert.equal(p.machine.host.rebooted, true, 'and says it stopped to reboot');
});

group('cog kernel / transcripts');

// Each session in tests/cog/transcripts/ was typed into cog-lisp itself, and
// what it printed is committed beside it (`node tools/cog-transcripts.mjs
// --capture` takes it again). The wdos prompt is to print the same, but for the
// restarts line it adds after an error, which cog-lisp's break loop prints in
// its own words at a console and not at all when piped. It leaves out the
// sessions that recurse a million deep, which its stack does not hold.
for (const name of sessions().filter((session) => !COMPILED_ONLY.has(session))) {
  await check(`${name}: the prompt prints what cog-lisp printed`, async () => {
    assert.equal(await wdosTranscript(name), cogTranscript(name));
  });
}

group('cog kernel / the conditions spec\'s examples');

// cog-lisp's conditions spec (specs/10-phase-7.7-conditions-restarts.md, section
// 9) lands each feature with an example in its examples/ folder and the output
// its runner checks. tests/cog/examples/ has the four, with their Smalltalk
// sends replaced (tests/cog/README.md). Each is loaded at each prompt, as a
// person runs a file, on a machine holding the page's lib/ at /lib, and prints
// what cog-lisp's runner printed, then the path load answers.
{
  const dir = join(ROOT, 'tests/cog/examples');
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.lisp')).sort()) {
    const name = file.slice(0, -'.lisp'.length);
    const files = { [`/home/${file}`]: readFileSync(join(dir, file), 'utf8') };
    const want = `> ${readFileSync(join(dir, `${name}.expected`), 'utf8')}"/home/${file}"\n> `;
    for (const compiled of [false, true]) {
      await check(`${name}: ${compiled ? 'the compiled REPL' : 'the prompt'} prints what cog-lisp's runner printed`, async () => {
        assert.equal(await typeLines([`(load "/home/${file}")`], { compiled, files, lib: true }), want);
      });
    }
  }
}

group('cog kernel / compiled transcripts');

// The same sessions typed into the compiled REPL (TODO.md, E7): the runtime and
// each line compiled by lib/compiler/. It prints the same rows, floats and
// ratios included, and `deep` too, a million deep with the default mark
// (E11).
for (const name of sessions()) {
  await check(`${name}: the compiled REPL prints what cog-lisp printed`, async () => {
    assert.equal(await wdosTranscript(name, { compiled: true }), cogTranscript(name));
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

// require loads a file once, as E3's prompt's does: a second require of it
// does nothing.
await check('the compiled REPL requires a file once, as E3\'s prompt does', async () => {
  const files = { '/etc/count.lisp': '(set! loads (+ loads 1))\n(display "loaded ")\n' };
  const typed = ['(define loads 0)','(require "/etc/count.lisp")', '(require "/etc/count.lisp")', 'loads'];
  assert.equal(await typeLines(typed, { compiled: true, files }), await typeLines(typed, { files }));
});

// A library's name is a file in the machine's /lib: the compiled REPL has no
// library folder of its own, as the reference prompt's lib/ is.
await check('the compiled REPL requires a library by name from /lib, once', async () => {
  const out = await typeLines(
    [
      '(make-directory "/lib")',
      '(call-with-output-file "/lib/greet.lisp" (lambda (p) (write (quote (begin (display "loaded ") (define (greet who) (string-append "hi " who)))) p)))',
      "(require 'greet)",
      "(require 'greet)",
      '(greet "you")',
    ],
    { compiled: true },
  );
  assert.equal(out.split('loaded').length - 1, 1, out);
  assert.ok(out.includes('"hi you"'), out);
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

group('cog kernel / compiled, in a worker');

/**
 * The compiled REPL with its machine in a worker thread, on an 80x20 console.
 * The worker runs on its own, so the page's side is ticked in real time until
 * the prompt is back and nothing changes.
 *
 * @param {object} [options] how to build it
 * @param {import('../src/fs/vfs.js').Provider | null} [options.home] what answers under `/home`
 * @param {string | null} [options.init] a file to load at boot; none when not said
 * @param {string} [options.environment] the generated VM environment file
 * @returns {{ machine: Machine, text: TextDisplay, type: (line: string, wait?: boolean) => Promise<void>, press: (key: string) => void, settle: () => Promise<void>, rows: () => string[], close: () => void }} the prompt
 */
function workerPrompt({ home = null, init = null, environment } = {}) {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
  text.layout(pageOf(640, 240));
  /** @type {Machine | null} */
  let held = null;
  const vfs = createRoot({ sink: (bytes) => /** @type {Machine} */ (held).host.printCells(bytes), home });
  if (environment !== undefined) seedRoot(vfs, [['/etc/environment.lisp', environment]]);
  /** @type {import('../src/wasm/repl-worker-kernel.js').WorkerPort[]} */
  const ports = [];
  const kernel = createReplWorkerKernel({
    runtime: new Uint8Array(readFileSync(join(ROOT, 'assets/wasm/wdos-runtime.wasm'))),
    compiler: new Uint8Array(readFileSync(join(ROOT, 'assets/wasm/wdos-compiler.wasm'))),
    config: APP_CONFIG,
    init,
    spawn: () => {
      const port = spawnNodeWorker();
      ports.push(port);
      return port;
    },
  });
  const machine = new Machine({ terminal: text, kernel, vfs });
  held = machine;
  machine.boot();
  const rows = () => {
    /** @type {string[]} */
    const all = [];
    for (let row = 0; row < text.rows; row += 1) {
      let line = '';
      for (let column = 0; column < text.cols; column += 1) line += text.cell(column, row);
      all.push(line.replace(/ +$/u, ''));
    }
    while (all.length > 0 && all[all.length - 1] === '') all.pop();
    return all;
  };
  const settle = async () => {
    let last = '';
    let still = 0;
    for (const start = Date.now(); Date.now() - start < 20000 && still < 10; ) {
      if (machine.status === 'running') machine.tick();
      await new Promise((resolve) => setTimeout(resolve, 5));
      const now = rows().join('\n');
      still = now === last && (/^\d*>$/u.test(rows().at(-1) ?? '') || machine.status !== 'running') ? still + 1 : 0;
      last = now;
    }
  };
  return {
    machine,
    text,
    rows,
    settle,
    async type(line, wait = true) {
      for (const key of line) keyboard.key(key);
      keyboard.key('Enter');
      if (wait) {
        await settle();
      } else {
        machine.tick();
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
    /**
     * Press one key at the console, without ending the line.
     *
     * @param {string} key a `KeyboardEvent.key` value, e.g. `'a'` or `'Backspace'`
     */
    press(key) {
      keyboard.key(key);
    },
    close() {
      for (const port of ports) port.terminate();
    },
  };
}

await check('compiled: a saved VM environment restores its values and the console mirror', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    await p.type("(hash-table-set! *env* 'tab-width 4)");
    await p.type("(hash-table-set! *env* 'greeting \"hello\")");
    await p.type('(save "/tmp/env.wdimg")');
    await p.type("(hash-table-set! *env* 'tab-width 8)");
    await p.type("(hash-table-set! *env* 'greeting \"changed\")");
    await p.type('(restore "/tmp/env.wdimg")');
    assert.equal(p.text.tabWidth, 4);
    await p.type("(hash-table-ref *env* 'greeting)");
    assert.deepEqual(p.rows().slice(-2), ['"hello"', '>']);
  } finally {
    p.close();
  }
});

for (const compiled of [false, true]) {
  await check(`${compiled ? 'compiled' : 'reference'}: the VM environment controls console output and input immediately`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type("(hash-table-ref *env* 'tab-width)");
      assert.deepEqual(p.rows().slice(-2), ['8', '>']);
      await p.type("(hash-table-set! *env* 'tab-width 4)");
      assert.equal(p.text.tabWidth, 4);
      await p.type('(write-string "a\\tc") (newline)');
      assert.deepEqual(p.rows().slice(-2), ['a   c', '>']);
      await p.type('(call-with-output-file "/dev/console" (lambda (p) (write-string "a\\tc" p))) (newline)');
      assert.deepEqual(p.rows().slice(-2), ['a   c', '>'], 'console files use the environment mirror too');
      await p.type('(begin (write-string "a\\tc") (newline) (hash-table-set! *env* \'tab-width 8) (write-string "a\\tc") (newline))');
      assert.deepEqual(p.rows().slice(-3), ['a   c', 'a       c', '>'], 'buffered output keeps the environment it was written under');
      await p.type("(set! (hash-table-ref *env* 'tab-width) 4)");
      assert.equal(p.text.tabWidth, 4);
      await p.type("(hash-table-set! *env* 'greeting \"hello\")");
      await p.type("(hash-table-ref *env* 'greeting)");
      assert.deepEqual(p.rows().slice(-2), ['"hello"', '>']);
      await p.type("(hash-table-update! *env* 'tab-width (lambda (n) (+ n 4)))");
      assert.equal(p.text.tabWidth, 8);
      await p.type("(hash-table-set! *env* 'tab-width 4)");
      await p.type("(hash-table-delete! *env* 'tab-width)");
      assert.equal(p.text.tabWidth, 8);
      await p.type("(hash-table-set! *env* 'tab-width 4)");
      await p.type("(hash-table-clear! *env*)");
      assert.equal(p.text.tabWidth, 8);
      await p.type("(hash-table-set! *env* 'tab-width \"bad\")");
      assert.equal(p.text.tabWidth, 8);
      await p.type("(hash-table-ref *env* 'tab-width)");
      assert.deepEqual(p.rows().slice(-2), ['"bad"', '>'], 'invalid data is preserved, not silently rewritten');
      await p.type("(hash-table-set! *env* 'tab-width 4)");
      // The next editor consumes the synchronized interval, retaining one tab.
      if ('press' in p) {
        p.press('a'); p.press('Tab'); p.press('c');
        assert.equal(p.text.column, 5, 'the prompt starts at column 2, then a tab stops at 4');
        p.press('Escape');
        await p.settle();
      }
    } finally {
      if ('close' in p) p.close();
    }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: reboot seeds the VM environment from the current configuration`, async () => {
    for (const width of [4, 8]) {
      const options = { init: '/etc/init.lisp', environment: environmentSource({ 'tab-width': width }) };
      const p = compiled ? workerPrompt(options) : prompt(options);
      try {
        if ('settle' in p) await p.settle();
        assert.equal(p.text.tabWidth, width);
        await p.type("(hash-table-ref *env* 'tab-width)");
        assert.deepEqual(p.rows().slice(-2), [String(width), '>']);
        await p.type("(hash-table-set! *env* 'tab-width 16)");
        assert.equal(p.text.tabWidth, 16);
        await p.type('(reboot)');
        assert.equal(p.machine.host.rebooted, true);
      } finally {
        if ('close' in p) p.close();
      }
    }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: horizontal tabs use console stops but retain readable string escapes`, async () => {
    const p = compiled ? workerPrompt({ init: null }) : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      const source = '(write-string (string-append "a" "\\t" "c")) (newline)';
      await p.type(source);
      assert.deepEqual(p.rows().slice(-3), [`> ${source}`, 'a       c', '>']);
      await p.type('(display "a") (write-char #\\tab) (display "c") (newline)');
      assert.deepEqual(p.rows().slice(-2), ['a       c', '>']);
      await p.type('"a\\tc"');
      assert.deepEqual(p.rows().slice(-2), ['"a\\tc"', '>'], 'write preserves a readable string literal');
      await p.type('(with-output-to-string (lambda () (write-string "a\\tc")))');
      assert.deepEqual(p.rows().slice(-2), ['"a\\tc"', '>'], 'string ports keep an actual tab');
      await p.type('(call-with-output-file "/tmp/tab" (lambda (p) (write-string "a\\tc" p)))');
      await p.type('(call-with-input-file "/tmp/tab" read-line)');
      assert.deepEqual(p.rows().slice(-2), ['"a\\tc"', '>'], 'files also keep the actual tab byte');
      await p.type('(call-with-output-file "/dev/console" (lambda (p) (write-string "a\\tc" p))) (newline)');
      assert.deepEqual(p.rows().slice(-2), ['a       c', '>'], 'console-device writes use the same stops');
    } finally {
      if ('close' in p) p.close();
    }
  });
}

await check('in a worker, the compiled REPL reads, runs and prints a session at the console', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    await p.type('(define (sq x) (* x x)) (sq 12)');
    await p.type('(display "hi")');
    await p.type('(car 5)');
    await p.type('0');
    await p.type('(list 1/2 (exact->inexact 1/3) "s")');
    assert.deepEqual(p.rows(), [
      APP_BANNER,
      '> (define (sq x) (* x x)) (sq 12)',
      '144',
      '> (display "hi")',
      'hi> (car 5)',
      'error: car: not a pair: 5',
      'restarts: [0] abort',
      '1> 0',
      '> (list 1/2 (exact->inexact 1/3) "s")',
      '(1/2 0.3333333333333333 "s")',
      '>',
    ]);
  } finally {
    p.close();
  }
});

// Ctrl+C leaves a read that waits the way it leaves a long-running form: the
// break loop opens where the read stood, with the line half typed on screen and
// the editor closed, and its continue reads the line again.
await check('in a worker, Ctrl+C leaves a read that waits for a line, and continue reads it', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    await p.type('(display "Name? ") (read-line)', false);
    assert.equal(await waitFor(p.machine, () => p.text.typing !== null), true, 'the editor opens while the form waits');
    for (const key of 'ada') p.press(key);
    assert.equal(p.machine.interrupt(), true, 'a waiting read can be stopped');
    await p.settle();
    assert.equal(p.text.typing, '', 'the half-typed line is left, and the break prompt reads a fresh one');
    await p.type('continue');
    assert.equal(await waitFor(p.machine, () => p.text.typing !== null), true, 'continue reads a line again');
    await p.type('trey');
    assert.deepEqual(p.rows().slice(-8), [
      '> (display "Name? ") (read-line)',
      'Name? ada',
      'error: interrupted',
      'restarts: [0] continue [1] abort',
      '1> continue',
      'trey',
      '"trey"',
      '>',
    ]);
  } finally {
    p.close();
  }
});

// The same, in the worker: the compiled runtime's console input is the line
// editor, so a program's read-line waits for a person where the prompt's own
// read of a line does.
await check('in a worker, a program reads a line a person types while it runs', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    await p.type('(display "Name? ") (read-line)', false);
    assert.equal(await waitFor(p.machine, () => p.text.typing !== null), true, 'the editor opens while the form waits');
    await p.type('ada');
    await p.type('(list (read-line) (read-line))', false);
    await waitFor(p.machine, () => p.text.typing !== null);
    await p.type('one', false);
    await waitFor(p.machine, () => p.text.typing !== null);
    await p.type('two');
    assert.deepEqual(p.rows(), [
      APP_BANNER,
      '> (display "Name? ") (read-line)',
      'Name? ada',
      '"ada"',
      '> (list (read-line) (read-line))',
      'one',
      'two',
      '("one" "two")',
      '>',
    ]);
  } finally {
    p.close();
  }
});

// The point of the worker: a file call the browser's store answers late
// blocks the worker until the answer comes, and the line goes on from there.
// Nothing runs twice, so what the line printed before the load is printed
// once, and so is what the file prints.
await check('in a worker, a file the store answers late is read where the line stands, with nothing run again', async () => {
  const root = store();
  addFile(root, 'note.lisp').data = new TextEncoder().encode('(define noted 41) (display "loaded ")');
  const p = workerPrompt({ home: new OpfsProvider({ root }) });
  try {
    await p.settle();
    await p.type('(define count 0) (set! count (+ count 1)) (display "first ") (load "/home/note.lisp") (list count (+ noted 1))');
    await p.type('(with-output-to-file "/home/out.txt" (lambda () (write (list noted "late"))))');
    await p.type('(call-with-input-file "/home/out.txt" read)');
    await p.type('(directory-list "/home")');
    assert.deepEqual(p.rows(), [
      APP_BANNER,
      '> (define count 0) (set! count (+ count 1)) (display "first ") (load "/home/note',
      '.lisp") (list count (+ noted 1))',
      'first loaded "/home/note.lisp"',
      '(1 42)',
      '> (with-output-to-file "/home/out.txt" (lambda () (write (list noted "late"))))',
      '> (call-with-input-file "/home/out.txt" read)',
      '(41 "late")',
      '> (directory-list "/home")',
      '("note.lisp" "out.txt")',
      '>',
    ]);
  } finally {
    p.close();
  }
});

// compile-file and load (TODO.md, E7), as the standard's: compile-file turns
// x.lisp into x.wasm, a module of the source's forms, and load tells the two
// kinds of file apart by what they hold. Loading the module runs the forms,
// in this session or a new one; a macro the file defines is the session's
// once it is compiled. A load in the file reads its file when the module runs.
await check('in a worker, compile-file writes a module that load links and runs, in a new session too', async () => {
  const root = store();
  addFile(root, 'lib.lisp').data = new TextEncoder().encode(
    '(define-syntax twice (syntax-rules () ((_ e) (begin e e))))\n' +
      '(define (sq x) (* x x))\n' +
      '(twice (display "hi "))\n' +
      '(load "part.lisp")\n',
  );
  addFile(root, 'part.lisp').data = new TextEncoder().encode('(define part 1)');
  const p = workerPrompt({ home: new OpfsProvider({ root }) });
  try {
    await p.settle();
    await p.type('(compile-file "/home/lib.lisp")');
    await p.type('(twice (display "x"))');
    await p.type('(compile-file-pathname "lib" :output-file "out/lib.o")');
    await p.type('(load "/home/lib.wasm")');
    await p.type('(list (sq 7) part)');
    await p.type('(compile-file "/home/none.lisp")');
    assert.deepEqual(p.rows(), [
      APP_BANNER,
      '> (compile-file "/home/lib.lisp")',
      '"/home/lib.wasm"',
      '> (twice (display "x"))',
      'xx> (compile-file-pathname "lib" :output-file "out/lib.o")',
      '"out/lib.o"',
      '> (load "/home/lib.wasm")',
      'hi hi "/home/lib.wasm"',
      '> (list (sq 7) part)',
      '(49 1)',
      '> (compile-file "/home/none.lisp")',
      'error: compile-file: file not found: /home/none.lisp',
      'restarts: [0] abort',
      '1>',
    ]);
  } finally {
    p.close();
  }
  const q = workerPrompt({ home: new OpfsProvider({ root }) });
  try {
    await q.settle();
    await q.type('(load "/home/lib.wasm")');
    await q.type('(sq 8)');
    assert.deepEqual(q.rows(), [APP_BANNER, '> (load "/home/lib.wasm")', 'hi hi "/home/lib.wasm"', '> (sq 8)', '64', '>']);
  } finally {
    q.close();
  }
});

// Images (TODO.md, E8): save writes the session's modules and every value
// its cells hold, as a graph; restore, in a new session, links the modules
// again without running them and puts the values back. Procedures, a closure
// and the state it keeps, a hash table, shared structure, a parameter and a
// macro all come back working, and what the runtime made stays the runtime's
// own: a saved eq? is still eq? to the session's. The files the session wrote
// travel with the image: the new session's store has only the image, and the
// file is back after the restore.
await check('in a worker, save writes the session and restore puts it back in a new one', async () => {
  const root = store();
  const p = workerPrompt({ home: new OpfsProvider({ root }) });
  try {
    await p.settle();
    await p.type('(define (sq x) (* x x)) (define counter (let ((n 0)) (lambda () (set! n (+ n 1)) n)))');
    await p.type('(counter) (define t (make-hash-table)) (hash-table-set! t \'a (list 1 2.5 "s" #\\c))');
    await p.type('(define shared (list \'x)) (define both (cons shared shared)) (define e eq?)');
    await p.type('(define-syntax swap! (syntax-rules () ((_ a b) (let ((v a)) (set! a b) (set! b v)))))');
    await p.type('(define p (make-parameter 10)) (define big (expt 2 100)) (define r 1/3)');
    await p.type('(call-with-output-file "/home/notes.txt" (lambda (o) (write (make-string 5000 #\\n) o)))');
    await p.type('(save "/home/s.img")');
    const saved = p.rows().at(-2) ?? '';
    assert.match(saved, /^saved \/home\/s\.img: \d+ bytes$/u);
  } finally {
    p.close();
  }
  const fresh = store();
  addFile(fresh, 's.img').data = /** @type {any} */ (root.entries.get('s.img')).data.slice();
  const q = workerPrompt({ home: new OpfsProvider({ root: fresh }) });
  try {
    await q.settle();
    await q.type('(define gone 1)');
    await q.type('(restore "/home/s.img")');
    await q.type('(list (sq 5) (counter) (hash-table-ref/default t \'a #f) (p))');
    await q.type('(list (eq? (car both) (cdr both)) (eq? e eq?) (parameterize ((p 3)) (p)))');
    await q.type('(let ((a 1) (b 2)) (swap! a b) (list a b))');
    await q.type('(list big r)');
    await q.type('(string-length (call-with-input-file "/home/notes.txt" read))');
    await q.type('gone');
    const rows = q.rows();
    assert.deepEqual(rows.slice(2, 4), ['> (restore "/home/s.img")', 'session started over']);
    assert.match(rows[4] ?? '', /^restored \/home\/s\.img: \d+ bytes$/u);
    assert.deepEqual(rows.slice(5), [
      '> (list (sq 5) (counter) (hash-table-ref/default t \'a #f) (p))',
      '(25 2 (1 2.5 "s" #\\c) 10)',
      '> (list (eq? (car both) (cdr both)) (eq? e eq?) (parameterize ((p 3)) (p)))',
      '(#t #t 3)',
      '> (let ((a 1) (b 2)) (swap! a b) (list a b))',
      '(2 1)',
      '> (list big r)',
      '(1267650600228229401496703205376 1/3)',
      '> (string-length (call-with-input-file "/home/notes.txt" read))',
      '5000',
      '> gone',
      'error: unbound variable: gone',
      'restarts: [0] use-value [1] store-value [2] abort',
      '1>',
    ]);
  } finally {
    q.close();
  }
});

// Records come back as records of the type they were (docs/runtime.md,
// "Records"): the type is saved with them, as one object, so the restored
// predicate knows a saved record and a new one alike, and a record that
// holds itself holds itself again.
await check('in a worker, records and their types come back from an image', async () => {
  const root = store();
  const p = workerPrompt({ home: new OpfsProvider({ root }) });
  try {
    await p.settle();
    await p.type('(define-record-type <node> (make-node v next) node? (v node-v) (next node-next set-node-next!))');
    await p.type('(define n (make-node 1 #f)) (set-node-next! n n) (define saved-type <node>)');
    await p.type('(save "/home/r.img")');
    assert.match(p.rows().at(-2) ?? '', /^saved \/home\/r\.img: \d+ bytes$/u);
  } finally {
    p.close();
  }
  const fresh = store();
  addFile(fresh, 'r.img').data = /** @type {any} */ (root.entries.get('r.img')).data.slice();
  const q = workerPrompt({ home: new OpfsProvider({ root: fresh }) });
  try {
    await q.settle();
    await q.type('(restore "/home/r.img")');
    await q.type('(list n (node? n) (node-v n) (eq? (node-next n) n) (eq? saved-type <node>))');
    await q.type('(node? (make-node 2 #f))');
    assert.deepEqual(q.rows().slice(-5), [
      '> (list n (node? n) (node-v n) (eq? (node-next n) n) (eq? saved-type <node>))',
      '(#<node> #t 1 #t #t)',
      '> (node? (make-node 2 #f))',
      '#t',
      '>',
    ]);
  } finally {
    q.close();
  }
});

// An image cut short, padded, or not an image at all is refused, as images
// always were, and the session it was to replace goes on as it was: every
// value is read before the session starts over.
await check('in a worker, restore refuses a cut, padded or foreign file and keeps the session', async () => {
  const root = store();
  const p = workerPrompt({ home: new OpfsProvider({ root }) });
  try {
    await p.settle();
    await p.type('(define kept (list 1 2)) (save "/home/s.img")');
  } finally {
    p.close();
  }
  const image = /** @type {any} */ (root.entries.get('s.img')).data.slice();
  addFile(root, 'cut.img').data = image.slice(0, image.length - 3);
  const padded = new Uint8Array(image.length + 1);
  padded.set(image);
  addFile(root, 'padded.img').data = padded;
  addFile(root, 'note.lisp').data = new TextEncoder().encode('(define noted 41)');
  const q = workerPrompt({ home: new OpfsProvider({ root }) });
  try {
    await q.settle();
    await q.type('(define mine 7)');
    for (const name of ['cut.img', 'padded.img', 'note.lisp']) {
      await q.type(`(restore "/home/${name}")`);
      await q.type('0');
    }
    await q.type('(list mine (guard (e (#t \'none)) kept))');
    assert.deepEqual(q.rows().slice(2), [
      '> (restore "/home/cut.img")',
      'error: restore: not an image of this session\'s Lisp: it is cut short',
      'restarts: [0] abort',
      '1> 0',
      '> (restore "/home/padded.img")',
      'error: restore: not an image of this session\'s Lisp: it is longer than it says',
      'restarts: [0] abort',
      '1> 0',
      '> (restore "/home/note.lisp")',
      'error: restore: not an image of this session\'s Lisp: it does not start as one',
      'restarts: [0] abort',
      '1> 0',
      '> (list mine (guard (e (#t \'none)) kept))',
      '(7 none)',
      '>',
    ]);
  } finally {
    q.close();
  }
});

await check('in a worker, boot loads an init file the store answers late', async () => {
  const root = store();
  addFile(root, 'init.lisp').data = new TextEncoder().encode('(define greeting "hello")');
  const p = workerPrompt({ home: new OpfsProvider({ root }), init: '/home/init.lisp' });
  try {
    await p.settle();
    await p.type('greeting');
    assert.deepEqual(p.rows(), [APP_BANNER, '> greeting', '"hello"', '>']);
  } finally {
    p.close();
  }
});

await check('in a worker, a loop that never ends leaves the page\'s thread free, and exit halts the machine', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    await p.type('(let loop () (loop))', false);
    const started = Date.now();
    for (let i = 0; i < 20; i += 1) p.machine.tick();
    assert.ok(Date.now() - started < 1000, 'ticks return while the worker loops');
    assert.equal(p.machine.status, 'running');
  } finally {
    p.close();
  }
  const q = workerPrompt();
  try {
    await q.settle();
    await q.type('(exit 3)');
    assert.equal(q.machine.status, 'halted');
  } finally {
    q.close();
  }
});

/**
 * Type a line that keeps running, and tick until the worker has it: a line is
 * handed over a tick after it is asked for.
 *
 * @param {ReturnType<typeof workerPrompt>} p the prompt
 * @param {string} line the line
 * @returns {Promise<void>} resolves once the worker runs it
 */
async function start(p, line) {
  await p.type(line, false);
  for (let i = 0; i < 5; i += 1) {
    p.machine.tick();
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// Ctrl+C (docs/runtime.md, "Conditions"): the running line enters the break
// loop where it stands, with a continue restart that resumes it. No handler
// sees it. At the break the computation's dynamic state is live, so the
// parameter has its inner value; abort leaves it, after thunks run on the way
// out, and the session goes on. At a prompt there is nothing to interrupt.
await check('in a worker, Ctrl+C breaks into a running loop, continue resumes it, and abort leaves it', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    await p.type('(define p (make-parameter 1))');
    await start(p, '(guard (e (#t (display "caught"))) (parameterize ((p 2)) (dynamic-wind (lambda () #f) (lambda () (let loop () (loop))) (lambda () (display "after ")))))');
    assert.equal(p.machine.interrupt(), true, 'a running line can be interrupted');
    await p.settle();
    await p.type('(p)');
    assert.equal(p.machine.interrupt(), false, 'at a break\'s prompt there is nothing to interrupt');
    await start(p, 'continue');
    assert.equal(p.machine.interrupt(), true, 'continue resumed the loop');
    await p.settle();
    await p.type('abort');
    await p.type('(p)');
    assert.equal(p.machine.interrupt(), false, 'at the prompt there is nothing to interrupt');
    assert.deepEqual(p.rows().slice(-12), [
      ' () #f) (lambda () (let loop () (loop))) (lambda () (display "after ")))))',
      'error: interrupted',
      'restarts: [0] continue [1] abort',
      '1> (p)',
      '2',
      '1> continue',
      'error: interrupted',
      'restarts: [0] continue [1] abort',
      '1> abort',
      'after > (p)',
      '1',
      '>',
    ]);
  } finally {
    p.close();
  }
});

// The break loop (TODO.md, E7): an error opens a REPL nested where it was
// raised, at a level its prompt shows. Forms run there as at the top, each
// inside an abort back to its level's reader, as the standard's ABORT restart
// has it: (abort) in one ends that form. An error in one opens the next
// level, which lists the abort back to each level above it, innermost first,
// and choosing the first goes up one level.
await check('in a worker, errors nest break levels, (abort) ends a form, and the listed abort climbs a level', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    await p.type('(car 1)');
    await p.type('(+ 1 2)');
    await p.type('(cdr 2)');
    await p.type('(abort)');
    await p.type('abort');
    await p.type('abort');
    assert.deepEqual(p.rows(), [
      APP_BANNER,
      '> (car 1)',
      'error: car: not a pair: 1',
      'restarts: [0] abort',
      '1> (+ 1 2)',
      '3',
      '1> (cdr 2)',
      'error: cdr: not a pair: 2',
      'restarts: [0] abort [1] abort',
      '2> (abort)',
      '2> abort',
      '1> abort',
      '>',
    ]);
  } finally {
    p.close();
  }
});

await check('in a worker, _ is available and updated at a break prompt', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    await p.type('42');
    await p.type('(car 1)');
    await p.type('(+ _ 8)');
    await p.type('(abort)');
    await p.type('abort');
    await p.type('_');
    assert.deepEqual(p.rows().slice(1), [
      '> 42',
      '42',
      '> (car 1)',
      'error: car: not a pair: 1',
      'restarts: [0] abort',
      '1> (+ _ 8)',
      '50',
      '1> (abort)',
      '1> abort',
      '> _',
      '50',
      '>',
    ]);
  } finally {
    p.close();
  }
});

// How deep a compiled procedure recurses in a worker, as docs/runtime.md's
// "Stack depth" records it from tools/stack-depth.mjs. Node's worker is the
// one a pace can run. With the mark lifted, the engine's own stack: floors at
// about four fifths of what it measured, so a change that makes compiled
// frames much larger fails here, not first in a person's page, where the
// worker's stack is about an eighth as deep. With the default mark, each
// recursion and `write` go a million deep, as cog-lisp's floors do.
await check('in a worker, compiled recursion goes as deep as docs/runtime.md records', async () => {
  const runtime = new Uint8Array(readFileSync(join(ROOT, 'assets/wasm/wdos-runtime.wasm')));
  const compiler = new Uint8Array(readFileSync(join(ROOT, 'assets/wasm/wdos-compiler.wasm')));
  const found = await measure({ runtime, compiler, config: APP_CONFIG, spawn: spawnNodeWorker });
  const [simple, list, locals] = found.shapes.map((shape) => shape.depth);
  assert.ok((simple ?? 0) >= 9500, `one argument: ${simple} deep`);
  assert.ok((list ?? 0) >= 9500, `building a list: ${list} deep`);
  assert.ok((locals ?? 0) >= 6000, `three locals: ${locals} deep`);
  assert.ok(found.nesting >= 5000, `write printed nesting ${found.nesting} deep`);
  assert.equal(found.mark, 16000, 'the default mark');
  for (const shape of found.shapes) assert.ok(shape.deep, `${shape.name}: not a million deep`);
  assert.ok(found.deepNesting, 'write: not a million deep');
});

// A trap ends the call into the runtime with no Lisp code run: the worker
// reports it through the runtime's reset, which puts the top level back. What
// the line printed before it stays, the session's definitions stay, and
// parameters and the output port are as they were. The mark is lifted, so
// the engine's own stack overflows: with the default mark the recursion
// spills to the heap until its cap raises `stack overflow` as an error (the
// paces after these), which breaks where it is raised, as other errors do.
// The same in the compiled REPL's worker: a long line typed on the bottom row
// arrives whole (docs/display.md, input()).
await check('in a worker, a line longer than a row, typed on the bottom row, is read whole', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    for (let i = 0; i < 12; i += 1) await p.type(`${i}`);
    assert.equal(p.rows().length, 20, 'the prompt is on the last row');
    await p.type(LONG_FORM);
    assert.deepEqual(p.rows().slice(-4), [`> ${LONG_FORM.slice(0, 78)}`, LONG_FORM.slice(78), '100', '>']);
  } finally {
    p.close();
  }
});

await check('in a worker, a stack overflow is reported and the session goes on as it was', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    await p.type('(%runtime.%stack-mark 1073741823)');
    await p.type('(define (deep n) (+ 1 (deep n))) (define q (make-parameter 1))');
    await p.type('(parameterize ((q 2)) (display "before ") (with-output-to-string (lambda () (deep 0))))');
    await p.type('(list (q) (deep? 1))');
    await p.type('1');
    await p.type('(lambda (n) (> n 0))');
    await p.type('(deep? 2)');
    assert.deepEqual(p.rows().slice(-10), [
      'before error: stack overflow',
      '> (list (q) (deep? 1))',
      'error: unbound variable: deep?',
      'restarts: [0] use-value [1] store-value [2] abort',
      '1> 1',
      'value: (lambda (n) (> n 0))',
      '(1 #t)',
      '> (deep? 2)',
      '#t',
      '>',
    ]);
  } finally {
    p.close();
  }
});

// What else meets a spill (TODO.md, E11; docs/runtime.md, "Frames on the
// heap"), with the mark set low, 30, so that nearly every call's frame goes to
// the heap and back. Ctrl+C breaks into a recursion that keeps spilling, the
// break's lines run deep themselves, and continue and abort leave as they do
// on the stack. The unbound variable's restarts, offered 2,000 frames down,
// answer there.
await check('in a worker, past a low mark, Ctrl+C and restarts work where frames spill', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    await p.type('(%runtime.%stack-mark 30)');
    await p.type('(define p (make-parameter 1))');
    await p.type("(define (down n) (if (= n 0) '() (cons n (down (- n 1)))))");
    await start(p, '(parameterize ((p 2)) (let loop () (down 3000) (loop)))');
    assert.equal(p.machine.interrupt(), true, 'the recursion can be interrupted');
    await p.settle();
    await p.type('(p)');
    await p.type('(length (down 2000))');
    await start(p, 'continue');
    assert.equal(p.machine.interrupt(), true, 'continue resumed it');
    await p.settle();
    await p.type('abort');
    await p.type('(p)');
    assert.deepEqual(p.rows().slice(-14), [
      '> (parameterize ((p 2)) (let loop () (down 3000) (loop)))',
      'error: interrupted',
      'restarts: [0] continue [1] abort',
      '1> (p)',
      '2',
      '1> (length (down 2000))',
      '2000',
      '1> continue',
      'error: interrupted',
      'restarts: [0] continue [1] abort',
      '1> abort',
      '> (p)',
      '1',
      '>',
    ]);
    await p.type('(define (bad n) (if (= n 0) nope (+ 1 (bad (- n 1)))))');
    await p.type('(bad 2000)');
    await p.type('(use-value 5)');
    await p.type('(bad 2000)');
    await p.type('store-value');
    await p.type('7');
    await p.type('(bad 2000)');
    assert.deepEqual(p.rows().slice(-14), [
      '> (bad 2000)',
      'error: unbound variable: nope',
      'restarts: [0] use-value [1] store-value [2] abort',
      '1> (use-value 5)',
      '2005',
      '> (bad 2000)',
      'error: unbound variable: nope',
      'restarts: [0] use-value [1] store-value [2] abort',
      '1> store-value',
      'value: 7',
      '2007',
      '> (bad 2000)',
      '2007',
      '>',
    ]);
  } finally {
    p.close();
  }
});

// eval, load and save, each called 2,000 frames down past a low mark, and a
// handler that recurses 3,000 deep where a raise 2,000 down calls it. The
// image saved deep is a session's like any other: the frames were in a
// trampoline's locals, not in it, and restoring it brings back what was
// defined, the loaded file's definitions too.
await check('in a worker, past a low mark, eval, load, save and a handler run deep', async () => {
  const p = workerPrompt({ home: new OpfsProvider({ root: store() }) });
  /** @param {string} line it @param {number} [rows] how many rows its answer takes @returns {Promise<string[]>} the answer */
  const answer = async (line, rows = 1) => {
    await p.type(line);
    return p.rows().slice(-1 - rows, -1);
  };
  try {
    await p.settle();
    await p.type('(%runtime.%stack-mark 30)');
    await p.type("(define (down n) (if (= n 0) '() (cons n (down (- n 1)))))");
    await p.type("(define (ev n) (if (= n 0) (eval '(length (down 2000))) (+ 1 (ev (- n 1)))))");
    assert.deepEqual(await answer('(ev 2000)'), ['4000']);
    await p.type('(define (put f x) (call-with-output-file f (lambda (o) (write x o))))');
    await p.type('(put "/home/l" \'(define l (length (down 1500))))');
    await p.type('(define (ld n) (if (= n 0) (begin (load "/home/l") l) (+ 1 (ld (- n 1)))))');
    assert.deepEqual(await answer('(ld 2000)'), ['3500']);
    await p.type('(define (sv n) (if (= n 0) (begin (save "/home/d") 0) (+ 1 (sv (- n 1)))))');
    const saved = await answer('(sv 2000)', 2);
    assert.match(saved[0] ?? '', /^saved \/home\/d: \d+ bytes$/u);
    assert.equal(saved[1], '2000');
    await p.type("(define (ask n) (if (= n 0) (raise-continuable 'm) (+ 1 (ask (- n 1)))))");
    await p.type('(define (h e) (length (down 3000)))');
    assert.deepEqual(await answer('(with-exception-handler h (lambda () (ask 2000)))'), ['5000']);
    const restored = await answer('(restore "/home/d")', 2);
    assert.equal(restored[0], 'session started over');
    assert.match(restored[1] ?? '', /^restored \/home\/d: \d+ bytes$/u);
    assert.deepEqual(await answer('(list (ev 10) (ld 10) (length (down 3000)))'), ['(2010 1510 3000)']);
  } finally {
    p.close();
  }
});

// The limits, with the mark at 16,000. A recursion a million deep answers. One
// that never ends stops where its trampoline's chain holds as much as it may,
// with `stack overflow`, which guard takes and dynamic-wind's after thunk sees.
// One the counter misjudges, as a recursion through eval is counted afresh in
// each module's run, meets the engine's own overflow, as it did before frames
// could spill, and the session goes on.
await check('in a worker, past the mark a million deep answers, and a recursion without end still overflows', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    await p.type('(%runtime.%stack-mark 16000)');
    await p.type('(define (sum n) (if (= n 0) 0 (+ n (sum (- n 1)))))');
    await p.type('(sum 1000000)');
    await p.type('(define (deep n) (+ 1 (deep n))) (define w 0)');
    await p.type('(define (wound) (dynamic-wind (lambda () #f) deep0 (lambda () (set! w 1))))');
    await p.type('(define (deep0) (deep 0))');
    await p.type('(list (guard (e ((error-object? e) (error-object-message e))) (wound)) w)');
    await p.type("(define (ev n) (if (= n 0) 0 (+ 1 (eval (list 'ev (- n 1))))))");
    await p.type('(ev 100000)');
    await p.type('(+ 1 2)');
    assert.deepEqual(p.rows().slice(-13), [
      '> (sum 1000000)',
      '500000500000',
      '> (define (deep n) (+ 1 (deep n))) (define w 0)',
      '> (define (wound) (dynamic-wind (lambda () #f) deep0 (lambda () (set! w 1))))',
      '> (define (deep0) (deep 0))',
      '> (list (guard (e ((error-object? e) (error-object-message e))) (wound)) w)',
      '("stack overflow" 1)',
      "> (define (ev n) (if (= n 0) 0 (+ 1 (eval (list 'ev (- n 1))))))",
      '> (ev 100000)',
      'error: stack overflow',
      '> (+ 1 2)',
      '3',
      '>',
    ]);
  } finally {
    p.close();
  }
});

report();
