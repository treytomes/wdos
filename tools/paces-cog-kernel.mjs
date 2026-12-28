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

import { COG_LIBRARY, createCogKernel } from '../src/cog/kernel.js';
import { environmentSource } from '../src/os/user-config.js';
import { TextDisplay } from '../src/display/text.js';
import { DisplayManager } from '../src/display/manager.js';
import { SolidColorDisplay } from '../src/display/solid-color.js';
import { color as palette, rgba } from '../src/display/color.js';
import { OpfsProvider } from '../src/fs/providers/opfs.js';
import { MemoryProvider } from '../src/fs/providers/memory.js';
import { createRoot } from '../src/fs/root.js';
import { seedRoot } from '../src/fs/seed.js';
import { OPEN } from '../src/fs/status.js';
import { CONSOLE_CONTROL } from '../src/fs/control.js';
import { Machine, READ_LINE, SYSCALL } from '../src/os/index.js';
import { listenForHostKey } from '../src/os/host-key.js';
import { createReplWorkerKernel } from '../src/wasm/repl-worker-kernel.js';
import { APP_BANNER, APP_CONFIG } from './app-config.mjs';
import { COMPILED_ONLY, cogTranscript, sessions, typeLines, wdosTranscript } from './cog-transcripts.mjs';
import { addFile, quiet, store } from './opfs-fake.mjs';
import { ATLAS, check, group, makeKeyboard, pageOf, report } from './paces-fixtures.mjs';
import { spawnNodeWorker } from './repl-worker-node.mjs';
import { encodeInputEvent } from '../src/input/events.js';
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

/** Observe asynchronous worker progress without granting another page frame.
 * @param {() => boolean} done condition @returns {Promise<boolean>} whether it settled
 */
async function withoutFrame(done) {
  for (const start = Date.now(); Date.now() - start < 10000;) {
    if (done()) return true;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return false;
}

/**
 * Execution-model checks below use the historical marker-only transcripts.
 * Project only the new, bounded directory decoration out of those checks;
 * prompt presentation checks use promptRows() and assert the actual cells.
 * @param {string[]} rows actual screen rows @returns {string[]} semantic transcript
 */
function executionRows(rows) {
  return rows.map((line) => line.replace(/\[(?:\/|\.\.\.)[^\[\]]{0,27}\](?=\d*>)/gu, ''));
}

/**
 * A booted cog-lisp prompt on an 80x20 console that can be typed at.
 *
 * @param {object} [options] how to build it
 * @param {import('../src/fs/vfs.js').Provider | null} [options.home] what answers under `/home`
 * @param {number} [options.timeBudgetMs] how long one datum may run
 * @param {string | null} [options.init] a file to load at boot; `/etc/init.lisp` when not said
 * @param {string} [options.environment] the generated VM environment file
 * @param {() => number} [options.now] controlled host clock
 * @param {Pick<import('../src/display/page.js').PageLike, 'width' | 'height'>} [options.page] explicit live page source
 * @param {number[]} [options.backdrop] actual managed solid layer 7 RGB
 * @param {string} [options.homeSource] actual mounted source
 * @returns {{ vfs: import('../src/fs/vfs.js').Vfs, machine: Machine, hostKey: import('../src/os/host-key.js').HostKey, text: TextDisplay, type: (line: string) => Promise<void>, key: (key: string, options?: Partial<KeyboardEvent>) => void, release: (key: string, options?: Partial<KeyboardEvent>) => void, blur: () => void, rows: () => string[], promptRows: () => string[] }} the prompt
 */
function prompt({ home = null, timeBudgetMs, init, environment, now, page, backdrop, homeSource } = {}) {
  const keyboard = makeKeyboard();
  /** @type {Machine | null} */
  let held = null;
  const hostKey = listenForHostKey({ target: keyboard.window, actions: { c: () => { held?.interrupt(); } } });
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
  text.layout(pageOf(640, 240));
  if (backdrop !== undefined) {
    const manager = new DisplayManager();
    manager.registerType(1, (options) => new SolidColorDisplay(options));
    manager.registerType(2, () => text);
    manager.reset({ 3: 2, 7: 1 });
    manager.layout(pageOf(640, 240));
    /** @type {SolidColorDisplay} */ (manager.display(7)).color = rgba(backdrop[0] ?? 0, backdrop[1] ?? 0, backdrop[2] ?? 0);
  }
  const vfs = createRoot({ sink: (bytes) => /** @type {Machine} */ (held).host.printCells(bytes), home });
  if (environment !== undefined) seedRoot(vfs, [['/etc/environment.lisp', environment]]);
  const kernel = createCogKernel({
    timeBudgetMs,
    init,
    config: APP_CONFIG,
    homeSource,
    readLib: (path) => readFileSync(join(ROOT, path), 'utf8'),
  });
  const machine = new Machine({ terminal: text, kernel, vfs, now, page });
  held = machine;
  machine.boot();
  machine.tick();
  const promptRows = () => {
    /** @type {string[]} */
    const rows = [];
    for (let row = 0; row < text.rows; row += 1) {
      let line = '';
      for (let column = 0; column < text.cols; column += 1) line += text.cell(column, row);
      rows.push(line.replace(/ +$/u, ''));
    }
    while (rows.length > 0 && rows[rows.length - 1] === '') rows.pop();
    return rows;
  };
  return {
    vfs,
    machine,
    hostKey,
    text,
    key: (key, options) => { keyboard.key(key, options); },
    release: (key, options) => { keyboard.release(key, options); },
    blur: () => keyboard.blur(),
    async type(line) {
      for (const key of line) { keyboard.key(key); keyboard.release(key); }
      keyboard.key('Enter');
      keyboard.release('Enter');
      await Promise.resolve();
      machine.tick();
    },
    promptRows,
    rows: () => executionRows(promptRows()),
  };
}

group('cog kernel');

await check('boot announces the app from its config, and prompts', () => {
  const { promptRows, machine } = prompt();
  assert.deepEqual(promptRows(), [APP_BANNER, '[/home]>']);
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

await check('home metadata: reference delivers before boot/init, preserves UTF-8 and protects the captured setter', async () => {
  const root = store();
  const source = '/native/東京/é';
  const expected = `(list->string (map integer->char '( ${Array.from(source, (c) => c.codePointAt(0)).join(' ')})))`;
  addFile(root, 'init.lisp').data = new TextEncoder().encode(`(define source-at-init (string=? (%prompt-home-source) ${expected}))`);
  const p = prompt({ home: new OpfsProvider({ root }), homeSource: 'boot-old' });
  p.machine.kernel.requestHomeInit?.(source); // mount/source changes while boot is pending
  for (let i = 0; i < 30; i += 1) { await quiet(); p.machine.tick(); }
  await p.type('source-at-init');
  assert.ok(p.rows().includes('#t'), p.rows().join('\n'));
  await p.type('(define (%set-prompt-home-source! source) (error "hijacked"))');
  p.vfs.remount('/home', new MemoryProvider());
  p.machine.kernel.requestHomeInit?.('browser-folder');
  p.machine.tick();
  await p.type('(%prompt-home-source)');
  assert.ok(p.rows().includes('"browser-folder"'), p.rows().join('\n'));
  assert.ok(!p.rows().some((row) => row.includes('error: hijacked')));
  for (const key of 'partial') p.key(key);
  p.machine.kernel.requestHomeInit?.('obsolete');
  p.machine.kernel.requestHomeInit?.('memory');
  p.machine.tick();
  assert.equal(p.text.typing, 'partial');
  p.key('Escape');
  await Promise.resolve();
  p.machine.tick();
  p.machine.tick();
  await p.type('(%prompt-home-source)');
  assert.ok(p.rows().includes('"memory"'), p.rows().join('\n'));
});

await check('bitmap-limit: worker rejects malformed envelopes and enforces the receiving Host maximum', () => {
  /** @type {any} */ let start;
  /** @type {(message: any) => void} */ let receive = () => {};
  const kernel = createReplWorkerKernel({config:APP_CONFIG,runtime:new Uint8Array(),compiler:new Uint8Array(),
    spawn:()=>({listen:handler=>{receive=handler;},post:message=>{start=message;},terminate:()=>{}})});
  const text = new TextDisplay({atlas:ATLAS});text.layout(pageOf(640,240));
  const machine = new Machine({terminal:text,kernel,maxBitmapEntries:1});machine.boot();
  /** @param {number} request @param {number[]} words */
  function call(request,words) {
    const payload = new Uint8Array(words.length*4), v=new DataView(payload.buffer);
    words.forEach((n,i)=>v.setUint32(i*4,n,true));
    receive({type:'call',number:SYSCALL.graphics,args:[request,payload.length],payload});
    return Number(Atomics.load(start.control,1));
  }
  try {
    assert.equal(call(16,[256]),4);assert.equal(new DataView(start.data.buffer).getUint32(0,true),1);
    const make=[1,200,1,1,0,0];
    for(const bad of [[],[256,1,200],[0,...make],[257,...make],[256,1,205,0],[256,3,200,1,1,0,0],new Array(751).fill(1)])
      assert.ok(call(15,bad)<0);
    assert.equal(machine.host._graphics.bitmaps.entries.size,0);
    assert.equal(call(15,[256,...make]),28);
    assert.ok(call(15,[256,...make])<0);assert.ok(call(12,make)<0);
    assert.equal(machine.host._graphics.bitmaps.entries.size,1);
  } finally {machine.host.closeFiles();}
});

await check('home metadata: worker bridge snapshots UTF-8 generations and privately delivers oversized source pieces', () => {
  /** @type {any} */ let start;
  /** @type {(message: any) => void} */ let receive = () => {};
  const kernel = createReplWorkerKernel({
    config: APP_CONFIG, runtime: new Uint8Array(0), compiler: new Uint8Array(0), homeSource: 'initial',
    spawn: () => ({
      listen: (handler) => { receive = handler; },
      post: (message) => { start = message; },
      terminate: () => {},
    }),
  });
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(640, 240));
  const machine = new Machine({ terminal: text, kernel });
  machine.boot();
  assert.equal(start.homeSource, 'initial');
  const source = '/native/' + '東京é'.repeat(1800);
  kernel.requestHomeInit?.('obsolete');
  kernel.requestHomeInit?.(source);
  receive({ type: 'call', number: SYSCALL.read_line, args: [] });
  assert.equal(Atomics.load(start.control, 1), -1048576);
  const expected = new TextEncoder().encode(source);
  const length = new DataView(start.data.buffer).getUint32(0, true);
  assert.equal(length, expected.length);
  const found = new Uint8Array(length);
  let done = Math.min(length, start.room - 4);
  found.set(start.data.subarray(4, 4 + done));
  kernel.requestHomeInit?.('new-generation');
  while (done < length) {
    receive({ type: 'call', number: SYSCALL.read_line, args: [-3, done] });
    const count = Number(Atomics.load(start.control, 1));
    found.set(start.data.subarray(0, count), done);
    done += count;
  }
  assert.deepEqual(found, expected, 'pieces retain the original immutable snapshot');
  receive({ type: 'call', number: SYSCALL.read_line, args: [-4] });
  assert.equal(new TextDecoder().decode(start.data.subarray(4, 4 + new DataView(start.data.buffer).getUint32(0, true))), 'new-generation');
  // Boot's private metadata handshake consumes an overlapping mount request.
  kernel.requestHomeInit?.('boot-current');
  receive({ type: 'call', number: SYSCALL.read_line, args: [-2] });
  assert.equal(new TextDecoder().decode(start.data.subarray(4, 16)), 'boot-current');
  machine.host.closeFiles();
});

await check('home metadata: worker invokes the protected UTF-8 export before boot and warm loads (test VM fixture)', async () => {
  const globals = /** @type {any} */ (globalThis);
  const saved = { wasm: globals.WebAssembly, post: globals.postMessage, message: globals.onmessage };
  await import('../src/wasm/repl-worker.js');
  const runWorker = globals.onmessage;
  const memory = new WebAssembly.Memory({ initial: 2 });
  const control = new Int32Array(new SharedArrayBuffer(16));
  const data = new Uint8Array(new SharedArrayBuffer(128));
  const warm = '/native/東京/"quoted"\n' + 'é'.repeat(400);
  const snapshots = /** @type {string[]} */ ([]);
  const loads = /** @type {string[]} */ ([]);
  let cached = '';
  let delivered = new Uint8Array(0);
  let topReads = 0;
  let instances = 0;
  /** @param {string} source metadata packet */
  const packet = (source) => {
    delivered = new TextEncoder().encode(source);
    new DataView(data.buffer).setUint32(0, delivered.length, true);
    data.set(delivered.subarray(0, data.length - 4), 4);
    return -1048576;
  };
  try {
    // TEST ONLY VM exports. No prompt hooks are defined in production here.
    globals.WebAssembly = {
      Module: class {},
      Instance: class {
        /** @param {unknown} module @param {any} imports */
        constructor(module, imports) {
          this.exports = instances++ === 0 ? {
            memory,
            run: () => 0,
            prompt_home_source: (/** @type {number} */ address, /** @type {number} */ length) => {
              cached = new TextDecoder().decode(new Uint8Array(memory.buffer, address, length));
              snapshots.push(cached);
              return 0;
            },
            repl: (/** @type {number} */ address, /** @type {number} */ length) => {
              if (length < -1 && length !== -1048576) {
                new Uint8Array(memory.buffer, 256, 16).set(new TextEncoder().encode('/home/init.lisp\0'));
                imports.env.syscall(SYSCALL.open, 256, OPEN.read);
              }
              loads.push(cached);
              return 0;
            },
            reset: () => 0,
          } : { run: () => 0 };
        }
      },
    };
    globals.postMessage = (/** @type {any} */ message) => {
      if (message.type !== 'call') return;
      let answer = -4;
      if (message.number === SYSCALL.read_line) {
        if (message.args[0] === -2) answer = packet('boot-current東京');
        else if (message.args[0] === -4) answer = 0;
        else if (message.args[0] === -3) {
          const piece = delivered.subarray(message.args[1], message.args[1] + data.length);
          data.set(piece);
          answer = piece.length;
        } else answer = topReads++ === 0 ? packet(warm) : READ_LINE.unavailable;
      }
      Atomics.store(control, 1, answer);
      Atomics.store(control, 0, 1);
    };
    runWorker({ data: {
      type: 'start', runtime: new Uint8Array(0), compiler: new Uint8Array(0),
      init: '/etc/init.lisp', homeSource: 'initial東京', control, data, room: data.length,
    } });
    assert.deepEqual(snapshots, ['initial東京', 'boot-current東京', warm]);
    assert.deepEqual(loads, ['boot-current東京', warm], 'protected setter runs BEFORE either load');
  } finally {
    globals.WebAssembly = saved.wasm;
    globals.postMessage = saved.post;
    globals.onmessage = saved.message;
  }
});

for (const compiled of [false, true]) {
  await check(`${compiled ? 'compiled' : 'reference'}: integrated prompt rendering never calls environment equality and preserves literal directory tags on screen`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type('(define equality-calls 0)');
      await p.type('(define custom-env (make-hash-table eq?))');
      await p.type('(hash-table-set! custom-env "tab-width" 16)');
      await p.type('(hash-table-set! custom-env \'tab-width 4)');
      await p.type('(set! *env* custom-env)');
      await p.type('(set-prompt! (list (prompt-segment \'current-directory color:green)) "$ ")');
      await p.type('(define hash-table-ref/default (lambda args (set! equality-calls (+ equality-calls 1)) (error "render called equality")))');
      await p.type('(define eq? (lambda args (set! equality-calls (+ equality-calls 1)) (error "render called equality")))');
      if (compiled) await p.type('(vector-set! (%runtime.%table-data custom-env) 1 #())');
      await p.type('equality-calls');
      assert.ok(p.promptRows().includes('0'), p.promptRows().join('\n'));
      assert.equal(p.text.tabWidth, 4, p.promptRows().join('\n'));
      await p.type('(display "[/]>\\n[/tmp]> literal\\n")');
      assert.ok(p.promptRows().includes('[/]>'), 'actual screen retains literal program output, not a projected transcript');
      assert.ok(p.promptRows().includes('[/tmp]> literal'));
      assert.ok(!p.promptRows().some((row) => row.includes('error: render called equality')));
    } finally { if ('close' in p) p.close(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: integrated real home-source hooks preserve Unicode and transient metadata across images`, async () => {
    const source = '/native/東京/é';
    const p = compiled ? workerPrompt({ homeSource: source }) : prompt({ init: null, homeSource: source });
    try {
      if ('settle' in p) await p.settle();
      const expected = `(list->string (map integer->char '( ${Array.from(source, (c) => c.codePointAt(0)).join(' ')})))`;
      await p.type(`(string=? (%prompt-home-source) ${expected})`);
      assert.ok(p.promptRows().includes('#t'), p.promptRows().join('\n'));
      await p.type('(set-prompt! (list (prompt-segment \'home-source color:green) (prompt-segment ":" color:white) (prompt-segment \'home-relative-directory color:blue)) "$ ")');
      if (compiled) await p.type('(save "/home/source-image.wdimg")');
      p.machine.kernel.requestHomeInit?.('new-folder');
      if ('settle' in p) await p.settle(); else p.machine.tick();
      if (compiled) await p.type('(restore "/home/source-image.wdimg")');
      await p.type('(%prompt-home-source)');
      assert.ok(p.promptRows().includes('"new-folder"'), p.promptRows().join('\n'));
      await p.type('(change-directory "/home")');
      assert.ok(p.promptRows().at(-1)?.startsWith('new-folder:~$'), p.promptRows().join('\n'));
    } finally { if ('close' in p) p.close(); }
  });
}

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
    '> (guard (e ((file-error? e) (condition-report e))) (open-input-file "nop',
    'e"))',
    '"open-input-file: file not found: nope"',
    '>',
  ]);
});

await check('a file call that answers late stops the datum, which finishes once on a later tick', async () => {
  const root = store();
  addFile(root, 'note.lisp').data = new TextEncoder().encode('(define noted 41) (display "loaded ")');
  const p = prompt({ home: new OpfsProvider({ root }) });
  assert.ok(await waitFor(p.machine, () => p.text.consoleInput.line !== null), 'async home boot reaches the editor before typing');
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
  assert.deepEqual(p.promptRows().slice(-4), [`[/]> ${LONG_FORM.slice(0, 75)}`, LONG_FORM.slice(75), '100', '[/]>']);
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
    '/home',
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
    'error: make-directory: read-only filesystem: /tmp',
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
  assert.equal(text.cell(0, 2), '[', 'and the directory prompt starts the next row');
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
  await p.type('(with-output-to-file "/home/echo.lisp" (lambda () (write (quote (define (echo . x) (quote mine))))))');
  await p.type('(load "/home/echo.lisp") (echo)');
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

for (const compiled of [false, true]) {
  await check(`${compiled ? 'compiled' : 'reference'}: load resolves relative filenames against the current working directory`, async () => {
    const files = {
      '/same.lisp': "(define selected 'root)",
      '/home/same.lisp': "(define selected 'home)",
      '/tmp/same.lisp': "(define selected 'tmp)",
      '/root-only.lisp': "(define selected 'wrong-root-fallback)",
    };
    const typed = [
      '(change-directory "/home")',
      '(load "same.lisp")',
      'selected',
      '(load "./same.lisp")',
      'selected',
      '(load "../tmp/same.lisp")',
      'selected',
      '(current-directory)',
      '(load "/same.lisp")',
      'selected',
      '(change-directory "/tmp")',
      '(load "same.lisp")',
      'selected',
      "(guard (e ((file-error? e) 'missing)) (load \"root-only.lisp\"))",
      '(current-directory)',
    ];
    const want = [
      '> "/home"',
      '> "same.lisp"',
      '> home',
      '> "./same.lisp"',
      '> home',
      '> "../tmp/same.lisp"',
      '> tmp',
      '> "/home"',
      '> "/same.lisp"',
      '> root',
      '> "/tmp"',
      '> "same.lisp"',
      '> tmp',
      '> missing',
      '> "/tmp"',
      '> ',
    ].join('\n');
    assert.equal(await typeLines(typed, { compiled, files }), want);
  });
}

await check('compiled: load resolves compiled module filenames against the current working directory', async () => {
  const files = { '/home/relative.lisp': '(define (loaded-relative) 42)' };
  const typed = [
    '(change-directory "/home")',
    '(begin (compile-file "relative.lisp") (if #f #f))',
    '(load "relative.wasm")',
    '(loaded-relative)',
    '(change-directory "/tmp")',
    '(load "../home/relative.wasm")',
    '(loaded-relative)',
    '(current-directory)',
  ];
  const want = [
    '> "/home"',
    '> > "relative.wasm"',
    '> 42',
    '> "/tmp"',
    '> "../home/relative.wasm"',
    '> 42',
    '> "/tmp"',
    '> ',
  ].join('\n');
  assert.equal(await typeLines(typed, { compiled: true, files }), want);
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
      "(require 'greet)",
      "(require 'greet)",
      '(greet "you")',
    ],
    { compiled: true, files: { '/lib/greet.lisp': '(display "loaded ") (define (greet who) (string-append "hi " who))' }, lib: true },
  );
  assert.equal(out.split('loaded').length - 1, 1, out);
  assert.ok(out.includes('"hi you"'), out);
});

for (const compiled of [false, true]) {
  await check(`${compiled ? 'compiled' : 'reference'}: filesystem permissions protect system files and devices but allow home and tmp`, async () => {
    const typed = [
      '(guard (e ((file-error? e) (error-object-message e))) (call-with-output-file "/etc/locked" (lambda (p) (display "bad" p))))',
      '(call-with-input-file "/etc/locked" (lambda (p) (read-string 100 p)))',
      '(delete-file "/dev/console")',
      '(call-with-output-file "/dev/console" (lambda (p) (display "still here" p) (newline p)))',
      "(guard (e ((file-error? e) 'blocked)) (delete-file \"/home\"))",
      "(guard (e ((file-error? e) 'blocked)) (make-directory \"/etc/new\"))",
      "(guard (e ((file-error? e) 'blocked)) (delete-file \"/tmp/../etc/locked\"))",
      '(make-directory "/tmp/dir")',
      '(call-with-output-file "/home/file" (lambda (p) (display "home" p)))',
      '(call-with-output-file "/tmp/dir/file" (lambda (p) (display "tmp" p)))',
      '(call-with-input-file "/home/file" (lambda (p) (read-string 100 p)))',
      '(call-with-input-file "/tmp/dir/file" (lambda (p) (read-string 100 p)))',
      '(delete-file "/tmp/dir/file")',
      '(delete-file "/tmp/dir")',
      '(file-exists? "/tmp/dir")',
      '(delete-file "/home/file")',
      '(file-exists? "/home/file")',
    ];
    const want = [
      '> "close-port: read-only filesystem: /etc/locked"',
      '> "original"',
      '> error: delete-file: read-only filesystem: /dev/console',
      '> still here',
      '> blocked',
      '> blocked',
      '> blocked',
      '> > > > "home"',
      '> "tmp"',
      '> > > #f',
      '> > #f',
      '> ',
    ].join('\n');
    assert.equal(await typeLines(typed, { compiled, files: { '/etc/locked': 'original' } }), want);
  });
}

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
 * @param {number} [options.maxBitmapEntries] receiving Host cap
 * @param {import('../src/fs/vfs.js').Provider | null} [options.home] what answers under `/home`
 * @param {string | null} [options.init] a file to load at boot; none when not said
 * @param {string} [options.environment] the generated VM environment file
 * @param {boolean} [options.lib=false] seed the page's Lisp libraries at /lib
 * @param {(message: any) => void} [options.observe] inspect worker transport for focused checks
 * @param {boolean} [options.stageConsoleScratch] instrument the scratch continuation regression
 * @param {() => number} [options.now] controlled host clock
 * @param {Pick<import('../src/display/page.js').PageLike, 'width' | 'height'>} [options.page] explicit live page source
 * @param {number[]} [options.backdrop] actual managed solid layer 7 RGB
 * @param {string} [options.homeSource] actual mounted source
 * @returns {{ vfs: import('../src/fs/vfs.js').Vfs, machine: Machine, text: TextDisplay, type: (line: string, wait?: boolean | 'tty-line' | 'tty-raw') => Promise<void>, press: (key: string, options?: Partial<KeyboardEvent>) => void, release: (key: string, options?: Partial<KeyboardEvent>) => void, blur: () => void, settle: () => Promise<void>, rows: () => string[], promptRows: () => string[], close: () => void }} the prompt
 */
function workerPrompt({ maxBitmapEntries, home = null, init = null, environment, lib = false, observe, now, page, backdrop, homeSource, stageConsoleScratch = false } = {}) {
  const keyboard = makeKeyboard();
  /** @type {Machine | null} */
  let held = null;
  const hostKey = listenForHostKey({ target: keyboard.window, actions: { c: () => { held?.interrupt(); } } });
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
  text.layout(pageOf(640, 240));
  if (backdrop !== undefined) {
    const manager = new DisplayManager();
    manager.registerType(1, (options) => new SolidColorDisplay(options));
    manager.registerType(2, () => text);
    manager.reset({ 3: 2, 7: 1 });
    manager.layout(pageOf(640, 240));
    /** @type {SolidColorDisplay} */ (manager.display(7)).color = rgba(backdrop[0] ?? 0, backdrop[1] ?? 0, backdrop[2] ?? 0);
  }
  const vfs = createRoot({ sink: (bytes) => /** @type {Machine} */ (held).host.printCells(bytes), home });
  if (environment !== undefined) seedRoot(vfs, [['/etc/environment.lisp', environment]]);
  if (lib) seedRoot(vfs, COG_LIBRARY.map((path) => /** @type {const} */ ([`/${path}`, readFileSync(join(ROOT, path), 'utf8')])));
  /** @type {import('../src/wasm/repl-worker-kernel.js').WorkerPort[]} */
  const ports = [];
  let readingPrompt = false;
  // Count only real terminal reads, not a prompt, a file read or a mode change.
  const readers = { 'tty-line': 0, 'tty-raw': 0 };
  const kernel = createReplWorkerKernel({
    runtime: new Uint8Array(readFileSync(join(ROOT, 'assets/wasm/wdos-runtime.wasm'))),
    compiler: new Uint8Array(readFileSync(join(ROOT, 'assets/wasm/wdos-compiler.wasm'))),
    config: APP_CONFIG,
    init,
    homeSource,
    spawn: () => {
      const port = spawnNodeWorker({ stageConsoleScratch });
      /** @type {import('../src/wasm/repl-worker-kernel.js').WorkerPort} */
      const wrapped = {
        post: (message) => port.post(message),
        terminate: () => port.terminate(),
        listen: (handler) => port.listen((message) => {
          observe?.(message);
          if (message.type === 'call' && (message.number === SYSCALL.read || message.number === SYSCALL.control) &&
              machine.host.fdDeviceIdentity(message.args[0]) === 'terminal') {
            if (message.number === SYSCALL.read) readers['tty-line']++;
            else if (message.args[1] === CONSOLE_CONTROL.readEvent) readers['tty-raw']++;
          }
          if (message.type === 'call' && message.number === SYSCALL.read_line) {
            readingPrompt = message.args.length === 0 || message.args[1] === 0;
          }
          if (message.type === 'call' && message.number === SYSCALL.read) readingPrompt = false;
          handler(message);
        }),
      };
      ports.push(wrapped);
      return wrapped;
    },
  });
  const machine = new Machine({ terminal: text, kernel, vfs, now, page, maxBitmapEntries });
  held = machine;
  machine.boot();
  const promptRows = () => {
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
  const rows = () => executionRows(promptRows());
  const settle = async () => {
    let last = '';
    let still = 0;
    for (const start = Date.now(); Date.now() - start < 20000 && still < 10; ) {
      if (machine.status === 'running') machine.tick();
      await new Promise((resolve) => setTimeout(resolve, 5));
      const now = rows().join('\n');
      still = now === last && ((readingPrompt && text.inputActive && text.typing === '') ||
        machine.status !== 'running') ? still + 1 : 0;
      last = now;
    }
  };
  return {
    vfs,
    machine,
    text,
    rows,
    promptRows,
    settle,
    release: (key, options) => { keyboard.release(key, options); },
    blur: () => keyboard.blur(),
    async type(line, wait = true) {
      const previous = typeof wait === 'string' ? readers[wait] : 0;
      for (const key of line) { keyboard.key(key); keyboard.release(key); }
      keyboard.key('Enter');
      keyboard.release('Enter');
      if (typeof wait === 'string') {
        const input = text.consoleInput;
        for (const start = Date.now(); Date.now() - start < 20000;) {
          machine.tick();
          if (readers[wait] > previous && (wait === 'tty-line'
            ? input.mode === 'line' && text.inputActive && input.line !== null
            : input.mode === 'raw' && input.pending != null)) return;
          await new Promise(resolve => setTimeout(resolve, 5));
        }
        throw new Error(`Application reader not ready: ${wait}, mode=${input.mode}`);
      } else if (wait) {
        await settle();
      } else {
        // Let the accepted line reach Host before the one startup tick. Tests
        // that inspect a frame wait must not need another tick just to submit it.
        await Promise.resolve();
        machine.tick();
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
    /**
     * Press one key at the console, without ending the line.
     *
     * @param {string} key a `KeyboardEvent.key` value, e.g. `'a'` or `'Backspace'`
     */
    press(key, options) {
      keyboard.key(key, options);
    },
    close() {
      hostKey.dispose();
      machine.host.closeFiles();
      text.consoleInput.dispose();
      for (const port of ports) port.terminate();
    },
  };
}

await check('compiled: console staging scratch survives debugger continuation', async () => {
  /** @type {{firstMismatch:number,prefix:number[]} | null} */
  let result = null;
  const p = workerPrompt({ stageConsoleScratch: true, observe: message => {
    if (message.type === 'test-console-scratch') result = message;
  } });
  try {
    await p.settle();
    // The test worker stages a deterministic packet in the real memory before
    // this module. Debugger console controls must not overwrite suspended data.
    await p.type('(restart-case (error "console staging scratch fixture") (continue () (display "CONSOLE-SCRATCH-RESUMED") (newline) (console-flush)))', false);
    assert.equal(await waitFor(p.machine, () => p.text.inputActive && p.rows().some(row => row.includes('console staging scratch fixture'))), true, p.rows().join('\n'));
    await p.type('continue');
    assert.ok(result !== null, 'worker did not report scratch evidence');
    assert.equal(/** @type {{firstMismatch:number,prefix:number[]}} */ (result).firstMismatch, -1, JSON.stringify(result));
    await p.type('(begin (console-write-at! 0 1 "AFTER CONTINUE") (console-flush) (if #f #f))');
    assert.equal(p.text.cell(0, 1), 'A', 'continued drawing remains usable');
  } finally {
    p.close();
  }
});

await check('compiled: symbol completion refreshes restored cells and keeps snapshots out of images', async () => {
  const root = store();
  const home = new OpfsProvider({ root });
  const p = workerPrompt({ home });
  const fill = (/** @type {string} */ line) => {
    for (const c of line) { p.press(c); p.release(c); }
    p.press(' ', { ctrlKey: true }); p.release(' ', { ctrlKey: true });
  };
  try {
    await p.settle();
    await p.type('(define restored-completion-name 23)');
    await p.type('(save "/home/symbols.wdimg")');
    await p.type('(define removed-completion-name 29)');
    fill('removed-completion-n');
    assert.equal(p.text.typing, 'removed-completion-name');
    p.press('Escape'); p.release('Escape'); await p.settle();
    await p.type('(restore "/home/symbols.wdimg")');
    fill('removed-completion-n');
    assert.equal(p.text.typing, 'removed-completion-n', 'unbound cells are not stale candidates');
    p.press('Escape'); p.release('Escape'); await p.settle();
    fill('restored-completion-n');
    assert.equal(p.text.typing, 'restored-completion-name');
    await p.type('');
    assert.ok(p.rows().includes('23'));
  } finally { p.close(); }
});

await check('compiled: symbol completion in debugger preserves suspended frames, prompt marker and scoped colors', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    await p.type('(set-console-colors! color:light-green color:blue)');
    await p.type('(define debugger-completion-name 31)');
    await p.type('(define (paused-completion n) (+ n (restart-case (error "completion pause") (resume-completion (x) x)) debugger-completion-name))');
    await p.type('(paused-completion 7)');
    assert.ok(p.promptRows().some(row => row.includes('1>')));
    const style = p.text.getCellColor(p.text.column, p.text.row);
    for (const c of 'debugger-completion-n') { p.press(c); p.release(c); }
    p.press(' ', { ctrlKey: true }); p.release(' ', { ctrlKey: true });
    assert.equal(p.text.typing, 'debugger-completion-name');
    assert.deepEqual(p.text.getCellColor(p.text.column, p.text.row), style);
    await p.type('');
    assert.ok(p.rows().includes('31'));
    await p.type("(invoke-restart 'resume-completion 4)");
    assert.ok(p.rows().includes('42'), p.rows().join('\n'));
    assert.ok(p.promptRows().at(-1)?.endsWith('>'));
  } finally { p.close(); }
});

for (const compiled of [false, true]) {
  await check(`${compiled ? 'compiled' : 'reference'}: symbol completion snapshots real bindings without executing user callbacks`, async () => {
    /** @type {any[]} */ const metadata = [];
    const p = compiled ? workerPrompt({ observe: m => { if (m.type === 'prompt-symbols') metadata.push(m); } }) : prompt({ init: null });
    const press = (/** @type {string} */ key, /** @type {Partial<KeyboardEvent>} */ options = {}) => {
      if ('press' in p) p.press(key, options); else p.key(key, options);
      p.release(key, options);
    };
    const fill = (/** @type {string} */ value) => { for (const c of value) press(c); };
    try {
      if ('settle' in p) await p.settle();
      fill('(get-internal-real-ti'); press(' ', { ctrlKey: true });
      assert.equal(p.text.typing, '(get-internal-real-time');
      assert.ok(p.promptRows().some(row => row.endsWith('(get-internal-real-time')));
      press('Escape'); await Promise.resolve(); if ('settle' in p) await p.settle(); else p.machine.tick();
      await p.type('(define completion-user-value 41)');
      await p.type('(define-macro (completion-user-macro x) x)');
      await p.type('(define completion-called 0)');
      await p.type('(define (hash-table-keys . x) (set! completion-called 1) (error "bad completion callback"))');
      await p.type('(define (symbol->string . x) (set! completion-called 2) (error "bad symbol callback"))');
      fill('completion-user-v'); press(' ', { ctrlKey: true });
      assert.equal(p.text.typing, 'completion-user-value');
      const before = metadata.length;
      press(' ', { ctrlKey: true }); press('ArrowLeft', { ctrlKey: true }); press('End');
      assert.equal(metadata.length, before, 'keys require no worker request or refresh');
      assert.ok(!p.text.history.includes('completion-user-value'));
      await p.type('');
      assert.ok(p.rows().includes('41'));
      fill('(completion-user-m'); press(' ', { ctrlKey: true });
      assert.equal(p.text.typing, '(completion-user-macro');
      await p.type(' 9)');
      assert.ok(p.rows().includes('9'));
      await p.type('completion-called');
      assert.ok(p.rows().includes('0'));
      if (compiled) {
        assert.ok(metadata.some(m => m.symbols.includes('completion-user-value')));
        assert.ok(metadata.some(m => m.symbols.includes('completion-user-macro')));
        for (const m of metadata) assert.ok(m.symbols.length <= 2048);
      }
    } finally { if ('close' in p) p.close(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: symbol completion refreshes after load run-file and library additions`, async () => {
    const root = store();
    addFile(root, 'symbols.lisp').data = new TextEncoder().encode('(define loaded-completion-name 17)');
    addFile(root, 'entry.lisp').data = new TextEncoder().encode('(define entry-completion-name 19)');
    const home = new OpfsProvider({ root });
    const p = compiled ? workerPrompt({ home, lib: true }) : prompt({ home });
    const press = (/** @type {string} */ key, /** @type {Partial<KeyboardEvent>} */ options = {}) => {
      if ('press' in p) p.press(key, options); else p.key(key, options);
      p.release(key, options);
    };
    try {
      if ('settle' in p) await p.settle();
      else assert.equal(await waitFor(p.machine, () => p.text.inputActive), true);
      for (const [command, prefix, expected] of [
        ['(load "/home/symbols.lisp")', 'loaded-completion-n', 'loaded-completion-name'],
        ['(run-file "/home/entry.lisp")', 'entry-completion-n', 'entry-completion-name'],
        ["(require 'cl)", 'defu', 'defun'],
      ]) {
        await p.type(/** @type {string} */ (command));
        assert.equal(await waitFor(p.machine, () => p.text.inputActive), true);
        for (const c of /** @type {string} */ (prefix)) press(c);
        press(' ', { ctrlKey: true });
        assert.equal(p.text.typing, expected);
        press('Escape'); await Promise.resolve(); if ('settle' in p) await p.settle(); else p.machine.tick();
      }
    } finally { if ('close' in p) p.close(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: symbol completion is disabled for application reads and unfinished multiline datums`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    const press = (/** @type {string} */ key, /** @type {Partial<KeyboardEvent>} */ options = {}) => {
      if ('press' in p) p.press(key, options); else p.key(key, options);
      p.release(key, options);
    };
    try {
      if ('settle' in p) await p.settle();
      await p.type('(list "unfinished');
      for (const c of 'get-internal-real-ti') press(c);
      press(' ', { ctrlKey: true });
      assert.equal(p.text.typing, 'get-internal-real-ti');
      await p.type('")');
      if ('settle' in p) await p.type('(read-line)', false);
      else await p.type('(read-line)');
      for (const c of 'get-internal-real-ti') press(c);
      press(' ', { ctrlKey: true });
      assert.equal(p.text.typing, 'get-internal-real-ti');
      await p.type('');
      assert.ok(p.rows().includes('"get-internal-real-ti"'));
    } finally { if ('close' in p) p.close(); }
  });
  /** @param {ReturnType<typeof prompt> | ReturnType<typeof workerPrompt>} p session */
  const settleHome = async (p) => {
    if ('settle' in p) await p.settle();
    else for (let i = 0; i < 30; i += 1) { await quiet(); p.machine.tick(); }
  };
  /** @param {Record<string, string>} files home files */
  const homeTree = (files) => {
    const root = store();
    for (const [path, source] of Object.entries(files)) addFile(root, path).data = new TextEncoder().encode(source);
    return new OpfsProvider({ root });
  };
  await check(`${compiled ? 'compiled' : 'reference'}: home initialization boots and reboots after system configuration`, async () => {
    const home = homeTree({
      'init.lisp': '(define initial-directory (current-directory)) (load "sibling.lisp") (define home-count (+ 1 (hash-table-ref/default *env* \'home-count 0))) (hash-table-set! *env* \'home-count home-count) (hash-table-set! *env* \'tab-width 4) (change-directory "/tmp") (display "home-ready\\n")',
      'sibling.lisp': '(define sibling-value 73)',
    });
    for (let boot = 0; boot < 2; boot += 1) {
      const options = { home, init: '/etc/init.lisp', environment: environmentSource({ 'tab-width': 8 }) };
      const p = compiled ? workerPrompt(options) : prompt(options);
      try {
        p.machine.kernel.requestHomeInit?.(); // boot + mount notification coalesce
        await settleHome(p);
        assert.equal(p.rows().filter((row) => row === 'home-ready').length, 1);
        assert.equal(p.text.tabWidth, 4);
        await p.type('(list home-count sibling-value (current-directory) (procedure? ls))');
        assert.ok(p.rows().includes('(1 73 "/tmp" #t)'), p.rows().join('\n'));
        await p.type('initial-directory');
        assert.ok(p.rows().includes('"/home"'), p.rows().join('\n'));
        await p.type('(reboot)');
        assert.equal(p.machine.host.rebooted, true);
      } finally { if ('close' in p) p.close(); }
    }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: home initialization starts in home without an init script on boot and reboot`, async () => {
    const home = homeTree({});
    for (let boot = 0; boot < 2; boot += 1) {
      const options = { home, init: '/etc/init.lisp' };
      const p = compiled ? workerPrompt(options) : prompt(options);
      try {
        await settleHome(p);
        await p.type('(current-directory)');
        assert.ok(p.rows().includes('"/home"'), p.rows().join('\n'));
        await p.type('(change-directory "/tmp")');
        p.vfs.remount('/home', homeTree({}));
        p.machine.kernel.requestHomeInit?.();
        await settleHome(p);
        await p.type('(current-directory)');
        assert.ok(p.rows().filter((row) => row === '"/tmp"').length >= 2, p.rows().join('\n'));
        await p.type('(reboot)');
        assert.equal(p.machine.host.rebooted, true);
      } finally { if ('close' in p) p.close(); }
    }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: home initialization retains system EDIT until overridden and resets on reboot`, async () => {
    const plain = homeTree({ 'init.lisp': '(define ordinary-home 71)' });
    for (let boot = 0; boot < 2; boot++) {
      const options = { home: boot ? plain : homeTree({}), init: '/etc/init.lisp' };
      const p = compiled ? workerPrompt(options) : prompt(options);
      try {
        await settleHome(p);
        await p.type('(define system-edit edit)');
        if (boot) {
          // This minimal machine has no /usr/util/edit: the default must try the packaged path.
          await p.type('(edit)');
          assert.ok(p.rows().some(row => row.includes('file not found: /usr/util/edit')), p.rows().join('\n'));
          continue;
        }
        for (const [home, expression, expected] of /** @type {const} */ ([
          [plain, '(list ordinary-home (eq? edit system-edit))', '(71 #t)'],
          [homeTree({ 'init.lisp': '(define (edit) 42)' }), '(list (edit) (eq? edit system-edit))', '(42 #f)'],
          [homeTree({ 'init.lisp': '(define last-home 73)' }), '(list last-home (edit))', '(73 42)'],
        ])) {
          p.vfs.remount('/home', home);
          p.machine.kernel.requestHomeInit?.();
          await settleHome(p);
          await p.type(expression);
          assert.ok(p.rows().includes(expected), p.rows().join('\n'));
        }
        await p.type('(reboot)');
        assert.equal(p.machine.host.rebooted, true);
      } finally { if ('close' in p) p.close(); }
    }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: home initialization warm queue preserves partial input and coalesces mounts`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      await settleHome(p);
      await p.type('(define retained 19)');
      if ('press' in p) p.press('r'); else p.key('r');
      const obsolete = homeTree({ 'init.lisp': '(display "obsolete-home\\n")' });
      p.vfs.remount('/home', obsolete);
      p.machine.kernel.requestHomeInit?.();
      const current = homeTree({ 'init.lisp': '(define warm-value 44) (hash-table-set! *env* \'tab-width 4) (display "warm-ready\\n")' });
      p.vfs.remount('/home', current);
      p.machine.kernel.requestHomeInit?.();
      p.machine.tick();
      assert.equal(p.text.typing, 'r');
      assert.ok(!p.rows().some((row) => row.includes('warm-ready')));
      await p.type('etained');
      await settleHome(p);
      assert.ok(!p.rows().some((row) => row.includes('obsolete-home')));
      assert.equal(p.rows().filter((row) => row.endsWith('warm-ready')).length, 1);
      await p.type('(list retained warm-value)');
      assert.ok(p.rows().includes('(19 44)'));
      assert.equal(p.text.tabWidth, 4);
      p.vfs.remount('/home', homeTree({}));
      p.machine.kernel.requestHomeInit?.();
      await settleHome(p);
      assert.equal(p.machine.status, 'running');
      assert.ok(!p.rows().some((row) => row.includes('error:')));
    } finally { if ('close' in p) p.close(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: home initialization defers active frame waits and reports script errors`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      await settleHome(p);
      if ('settle' in p) await p.type('(begin (wait-frame) (display "program-done\\n"))', false);
      else await p.type('(begin (wait-frame) (display "program-done\\n"))');
      p.vfs.remount('/home', homeTree({ 'init.lisp': '(define before-error 91) (error "home-failed")' }));
      p.machine.kernel.requestHomeInit?.();
      await settleHome(p);
      assert.equal(p.machine.status, 'running');
      assert.ok(p.rows().some((row) => row.includes('home-failed')), p.rows().join('\n'));
      // The compiled evaluator's ordinary error reporter opens its debugger.
      if (compiled) await p.type('(abort)');
      await p.type('before-error');
      assert.ok(p.rows().includes('91'), p.rows().join('\n'));
      assert.ok(p.rows().findIndex((row) => row.includes('program-done')) <
        p.rows().findIndex((row) => row.includes('home-failed')));
    } finally { if ('close' in p) p.close(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: home initialization waits for program input and an open datum`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      await settleHome(p);
      const source = '(define program-answer (call-with-input-file "/dev/tty" read-line))';
      if ('settle' in p) await p.type(source, 'tty-line');
      else await p.type(source);
      p.vfs.remount('/home', homeTree({ 'init.lisp': '(define input-home 55) (display "input-home-ready\\n")' }));
      p.machine.kernel.requestHomeInit?.();
      p.machine.tick();
      assert.ok(!p.rows().some((row) => row.includes('input-home-ready')));
      await p.type('answer');
      await settleHome(p);
      await p.type('(list program-answer input-home)');
      assert.ok(p.rows().includes('("answer" 55)'), p.rows().join('\n'));
      await p.type('(list');
      p.vfs.remount('/home', homeTree({ 'init.lisp': '(define open-home 66)' }));
      p.machine.kernel.requestHomeInit?.();
      p.machine.tick();
      await p.type('input-home)');
      await settleHome(p);
      assert.ok(p.rows().includes('(55)'), p.rows().join('\n'));
      await p.type('open-home');
      assert.ok(p.rows().includes('66'), p.rows().join('\n'));
    } finally { if ('close' in p) p.close(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: home initialization waits for raw events without changing input ownership`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      await settleHome(p);
      const source = '(with-console-input-mode \'raw (lambda () (console-read-event) (display "raw-done\\n")))';
      if ('settle' in p) await p.type(source, 'tty-raw'); else await p.type(source);
      assert.equal(p.text.consoleInput.mode, 'raw');
      p.vfs.remount('/home', homeTree({ 'init.lisp': '(display "raw-home-ready\\n")' }));
      p.machine.kernel.requestHomeInit?.();
      p.machine.tick();
      assert.equal(p.text.consoleInput.mode, 'raw');
      assert.ok(!p.rows().some((row) => row.includes('raw-home-ready')));
      if ('press' in p) p.press('a'); else p.key('a');
      p.release('a');
      await settleHome(p);
      assert.equal(p.text.consoleInput.mode, 'line');
      const rows = p.rows().join('\n');
      assert.ok(rows.indexOf('raw-done\n') < rows.indexOf('raw-home-ready\n'), rows);
    } finally { if ('close' in p) p.close(); }
  });
}

for (const compiled of [false, true]) {
  await check(`${compiled ? 'compiled' : 'reference'}: prompt backdrop contrast keeps black fallback when no private boot getter exists`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type('(define %console-backdrop-color (lambda () (read-line)))');
      await p.type('(set-console-colors! color:magenta color:transparent)');
      assert.deepEqual(p.text.getCellColor(0, p.text.row).fg, palette.lightCyan);
      assert.equal(p.text.typing, '', 'a later user procedure is not a capability getter');
    } finally { if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: prompt backdrop contrast composites transparent and partial cell backgrounds`, async () => {
    const p = compiled ? workerPrompt({ backdrop: [255, 255, 255] }) : prompt({ init: null, backdrop: [255, 255, 255] });
    try {
      if ('settle' in p) await p.settle();
      assert.deepEqual(p.text.getCellColor(0, p.text.row).fg, palette.blue, 'transparent cells expose a light backdrop');
      for (const [background, expected] of [
        ['(color 0 0 0 128)', palette.lightCyan],
        ['(color 0 0 0 64)', palette.blue],
        ['color:black', palette.lightCyan],
        ['color:white', palette.blue],
      ]) {
        await p.type(`(set-console-colors! color:magenta ${background})`);
        assert.deepEqual(p.text.getCellColor(0, p.text.row).fg, expected);
        assert.deepEqual(p.text.color, palette.magenta, 'selected foreground is never replaced');
      }
      await p.type('(define display-color (lambda args (read-line)))');
      await p.type('(define %console-backdrop-color (lambda () (read-line)))');
      await p.type('(set-console-colors! color:magenta color:transparent)');
      assert.deepEqual(p.text.getCellColor(0, p.text.row).fg, palette.blue, 'boot getter is protected from user redefinitions');
      await p.type('(set-prompt! (list (prompt-segment "chosen" color:yellow)))');
      assert.deepEqual(p.text.getCellColor(0, p.text.row).fg, palette.yellow, 'explicit template colors remain user choices');
      assert.deepEqual(p.text.getCellColor(6, p.text.row).fg, palette.magenta, 'marker inherits selected foreground');
    } finally { if ('close' in p) p.close(); }
  });
}

await check('compiled: prompt backdrop contrast distinguishes debugger accents on light effective surfaces', async () => {
  const p = workerPrompt({ backdrop: [255, 255, 255] });
  try {
    await p.settle();
    await p.type('(car 1)');
    assert.deepEqual(p.text.getCellColor(0, p.text.row).fg, palette.red);
    await p.type('abort');
    assert.deepEqual(p.text.getCellColor(0, p.text.row).fg, palette.blue);
  } finally { p.close(); }
});

for (const compiled of [false, true]) {
  const hook = (/** @type {string} */ name) => compiled ? `%runtime.${name}` : name;
  const styled = `(set-prompt! (list (prompt-segment 'home-source color:light-green) (prompt-segment ":" color:white) (prompt-segment 'home-relative-directory color:light-blue)))`;
  await check(`${compiled ? 'compiled' : 'reference'}: settings snapshot replay restores tab, prompt and presentation after a frame`, async () => {
    const p = compiled ? workerPrompt() : prompt({init:null});
    try {
      if ('settle' in p) await p.settle();
      await p.type("(hash-table-set! *env* 'tab-width 8)");
      await p.type('(set-prompt! (list (prompt-segment "original:" color:cyan)) "> ")');
      await p.type("(set-console-presentation! '((diagnostics . #t)))");
      await p.type(`(let ((tab (hash-table-ref *env* 'tab-width))
        (saved (prompt-settings)) (presentation (console-presentation-settings)))
        (dynamic-wind (lambda () #f)
          (lambda () (display "settings-once\\n")
            (hash-table-set! *env* 'tab-width 4)
            (set-prompt! (list (prompt-segment "temporary:" color:green)) "$ ")
            (set-console-presentation! '((diagnostics . #f)))
            (wait-frame)
            (list (console-tab-width) (cadr (prompt-settings))
              (cdr (assq 'diagnostics (console-presentation-settings)))))
          (lambda () (hash-table-set! *env* 'tab-width tab)
            (set-prompt! (car saved) (cadr saved))
            (set-console-presentation! presentation))))`);
      if (!compiled) assert.equal(await waitFor(p.machine,()=>p.text.inputActive),true);
      assert.equal(p.promptRows().at(-1),'original:>',p.promptRows().join('\n'));
      assert.equal(p.text.tabWidth,8);
      assert.equal(p.promptRows().filter(row=>row==='settings-once').length,1);
      await p.type("(list (hash-table-ref *env* 'tab-width) (cadr (prompt-settings)) (cdr (assq 'diagnostics (console-presentation-settings))))");
      assert.deepEqual(p.promptRows().slice(-2),['(8 "> " #t)','original:>']);
    } finally {
      if ('close' in p) p.close();
      else {p.machine.host.closeFiles();p.text.consoleInput.dispose();}
    }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: settings snapshot replay preserves absent entries, nested scopes and successful changes`, async () => {
    const p = compiled ? workerPrompt() : prompt({init:null});
    try {
      if ('settle' in p) await p.settle();
      await p.type("(for-each (lambda (key) (hash-table-delete! *env* key)) '(tab-width prompt presentation))");
      await p.type(`(let ((tab? (hash-table-contains? *env* 'tab-width))
        (tab (hash-table-ref/default *env* 'tab-width #f))
        (prompt? (hash-table-contains? *env* 'prompt))
        (saved (hash-table-ref/default *env* 'prompt #f))
        (presentation? (hash-table-contains? *env* 'presentation))
        (style (hash-table-ref/default *env* 'presentation #f)))
        (dynamic-wind (lambda () #f)
          (lambda () (hash-table-set! *env* 'tab-width 4)
            (hash-table-set! *env* 'custom-setting 99)
            (set-prompt! (list (prompt-segment "outer" color:cyan)) "$ ")
            (wait-frame)
            (let ((outer (prompt-settings)))
              (dynamic-wind (lambda () #f)
                (lambda () (set-prompt! (list (prompt-segment "inner" color:cyan)) "! ")
                  (set-console-presentation! '((syntax . #f))) (wait-frame))
                (lambda () (set-prompt! (car outer) (cadr outer))))))
          (lambda ()
            (if tab? (hash-table-set! *env* 'tab-width tab) (hash-table-delete! *env* 'tab-width))
            (if prompt? (hash-table-set! *env* 'prompt saved) (hash-table-delete! *env* 'prompt))
            (if presentation? (hash-table-set! *env* 'presentation style) (hash-table-delete! *env* 'presentation)))))`);
      if (!compiled) assert.equal(await waitFor(p.machine,()=>p.text.inputActive),true);
      await p.type("(list (hash-table-contains? *env* 'tab-width) (hash-table-contains? *env* 'prompt) (hash-table-contains? *env* 'presentation) (hash-table-ref *env* 'custom-setting))");
      assert.ok(p.rows().includes('(#f #f #f 99)'),p.promptRows().join('\n'));
      await p.type("(begin (hash-table-set! *env* 'tab-width 7) (wait-frame))");
      if (!compiled) assert.equal(await waitFor(p.machine,()=>p.text.inputActive),true);
      await p.type("(hash-table-ref *env* 'tab-width)");
      assert.equal(p.text.tabWidth,7);
      assert.ok(p.rows().includes('7'),p.promptRows().join('\n'));
    } finally {
      if ('close' in p) p.close();
      else {p.machine.host.closeFiles();p.text.consoleInput.dispose();}
    }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: settings snapshot replay does not redeliver environment/output across multiple frames`,async()=>{
    const p=compiled?workerPrompt():prompt({init:null});
    try {
      if('settle' in p)await p.settle();
      await p.type("(hash-table-set! *env* 'tab-width 8)");
      await p.type(`(let ((saved (hash-table-ref *env* 'tab-width)))
        (dynamic-wind (lambda () #f)
          (lambda () (console-clear!) (display "before-four\\n")
            (hash-table-set! *env* 'tab-width 4) (wait-frame)
            (display "before-six\\n") (hash-table-set! *env* 'tab-width 6)
            (wait-frame) 'settings-finished)
          (lambda () (hash-table-set! *env* 'tab-width saved))))`);
      if(!compiled)assert.equal(await waitFor(p.machine,()=>p.text.inputActive),true);
      assert.equal(p.promptRows().filter(row=>row==='before-four').length,1,p.promptRows().join('\n'));
      assert.equal(p.promptRows().filter(row=>row==='before-six').length,1,p.promptRows().join('\n'));
      assert.equal(p.text.tabWidth,8);
      assert.ok(p.rows().includes('settings-finished'),p.promptRows().join('\n'));
    }finally{
      if('close' in p)p.close();
      else {p.machine.host.closeFiles();p.text.consoleInput.dispose();}
    }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: settings snapshot replay restores the original environment binding after replacement`, async () => {
    const p = compiled ? workerPrompt() : prompt({init:null});
    try {
      if ('settle' in p) await p.settle();
      await p.type('(define original-environment *env*)');
      await p.type(`(let ((saved *env*))
        (dynamic-wind (lambda () #f)
          (lambda () (set! *env* (make-hash-table eq?))
            (hash-table-set! *env* 'tab-width 4) (wait-frame))
          (lambda () (set! *env* saved))))`);
      if (!compiled) assert.equal(await waitFor(p.machine,()=>p.text.inputActive),true);
      await p.type('(eq? *env* original-environment)');
      assert.ok(p.rows().includes('#t'),p.promptRows().join('\n'));
    } finally {
      if ('close' in p) p.close();
      else {p.machine.host.closeFiles();p.text.consoleInput.dispose();}
    }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: settings snapshot replay restores after asynchronous file input`, async () => {
    const root=store();
    addFile(root,'settings.txt').data=new TextEncoder().encode('settings-file\n');
    const home=new OpfsProvider({root});
    const p=compiled?workerPrompt({home}):prompt({home,init:null});
    try {
      if ('settle' in p) await p.settle();
      await p.type("(hash-table-set! *env* 'tab-width 8)");
      await p.type('(set-prompt! (list (prompt-segment "original:" color:cyan)) "> ")');
      await p.type(`(let ((tab (hash-table-ref *env* 'tab-width)) (saved (prompt-settings)))
        (dynamic-wind (lambda () #f)
          (lambda () (hash-table-set! *env* 'tab-width 4)
            (set-prompt! (list (prompt-segment "temporary:" color:green)) "$ ")
            (call-with-input-file "/home/settings.txt" read-line))
          (lambda () (hash-table-set! *env* 'tab-width tab)
            (set-prompt! (car saved) (cadr saved)))))`);
      if (!compiled) assert.equal(await waitFor(p.machine,()=>p.text.inputActive),true);
      assert.equal(p.promptRows().at(-1),'original:>',p.promptRows().join('\n'));
      assert.equal(p.text.tabWidth,8);
      assert.ok(p.rows().includes('"settings-file"'),p.promptRows().join('\n'));
    } finally {
      if ('close' in p) p.close();
      else {p.machine.host.closeFiles();p.text.consoleInput.dispose();}
    }
  });
  if(!compiled) await check('reference: settings snapshot replay restores on interruption instead of retrying the modified snapshot',async()=>{
    const p=prompt({init:null});
    try {
      await p.type("(hash-table-set! *env* 'tab-width 8)");
      await p.type('(set-prompt! (list (prompt-segment "original:" color:cyan)) "> ")');
      await p.type(`(let ((tab (hash-table-ref *env* 'tab-width)) (saved (prompt-settings)))
        (dynamic-wind (lambda () #f)
          (lambda () (hash-table-set! *env* 'tab-width 4)
            (set-prompt! (list (prompt-segment "temporary:" color:green)) "$ ") (wait-frame))
          (lambda () (hash-table-set! *env* 'tab-width tab)
            (set-prompt! (car saved) (cadr saved)))))`);
      assert.equal(p.machine.host.waitingForFrame,true);
      assert.equal(p.machine.interrupt(),true);
      assert.equal(await waitFor(p.machine,()=>p.text.inputActive),true);
      assert.equal(p.promptRows().at(-1),'original:>',p.promptRows().join('\n'));
      assert.equal(p.text.tabWidth,8);
      await p.type("(hash-table-ref *env* 'tab-width)");
      assert.ok(p.rows().includes('8'),p.promptRows().join('\n'));
    } finally {p.machine.host.closeFiles();p.text.consoleInput.dispose();}
  });
  await check(`${compiled ? 'compiled' : 'reference'}: prompt templates render dynamic source/cwd segments and preserve style and last result`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type('7');
      await p.type(`(begin (${hook('%set-prompt-home-source!')} "folder") (set-console-colors! color:white color:transparent) ${styled})`);
      assert.equal(p.promptRows().at(-1), 'folder:/$');
      assert.equal(p.text.column, 10);
      assert.deepEqual(p.text.getCellColor(0, p.text.row).fg, palette.lightGreen);
      assert.deepEqual(p.text.getCellColor(6, p.text.row).fg, palette.white);
      assert.deepEqual(p.text.getCellColor(7, p.text.row).fg, palette.lightBlue);
      assert.deepEqual(p.text.getCellColor(8, p.text.row).fg, palette.white);
      assert.deepEqual(p.text.color, palette.white);
      await p.type('_');
      assert.deepEqual(p.promptRows().slice(-2), ['7', 'folder:/$']);
      await p.type('(change-directory "/home")');
      assert.equal(p.promptRows().at(-1), 'folder:~$');
      await p.type('(begin (make-directory "/home/projects") (change-directory "/home/projects"))');
      assert.equal(p.promptRows().at(-1), 'folder:~/projects$');
      await p.type(`(${hook('%set-prompt-home-source!')} "new disk")`);
      assert.equal(p.promptRows().at(-1), 'new disk:~/projects$');
      await p.type(`(${hook('%prompt-resolve')} 'home-relative-directory "/home2" "unused")`);
      assert.deepEqual(p.promptRows().slice(-2), ['"/home2"', 'new disk:~/projects$']);
      await p.type('(reset-prompt!)');
      assert.equal(p.promptRows().at(-1), '[/home/projects]>');
      await p.type('(prompt-settings)');
      assert.deepEqual(p.rows().slice(-2), ['#f', '>']);
    } finally { if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: prompt templates copy construction, installation, inspection and transient source strings`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type(`(begin (define source (string-copy "folder")) (${hook('%set-prompt-home-source!')} source) (string-set! source 0 #\\X) (define inspection (${hook('%prompt-home-source')})) (string-set! inspection 0 #\\Y))`);
      await p.type(`(${hook('%prompt-home-source')})`);
      assert.deepEqual(p.rows().slice(-2), ['"folder"', '>']);
      await p.type('(begin (define content (string-copy "literal")) (define marker (string-copy "$ ")) (define s (prompt-segment content color:green)) (string-set! content 0 #\\X) (define segments (list s)) (set-prompt! segments marker) (set-car! segments #f) (string-set! marker 0 #\\!))');
      assert.equal(p.promptRows().at(-1), 'literal$');
      await p.type('(begin (define inspected (prompt-settings)) (set-car! (car inspected) #f) (string-set! (cadr inspected) 0 #\\!))');
      assert.equal(p.promptRows().at(-1), 'literal$');
      await p.type(`(begin (define again (prompt-settings)) (string-set! (${hook('%prompt-content')} (caar again)) 0 #\\Z))`);
      assert.equal(p.promptRows().at(-1), 'literal$');
    } finally { if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: prompt templates reject invalid/circular inputs and independently refuse malformed environment settings`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type(styled);
      for (const form of [
        '(prompt-segment (lambda () (read-line)) color:green)',
        "(prompt-segment 'unknown color:green)", '(prompt-segment "ok" #f)',
        '(set-prompt! (list (prompt-segment "ok" color:green)) "")',
        '(set-prompt! (list (prompt-segment "ok" color:green)) "123456789")',
        '(set-prompt! (list (prompt-segment "ok" color:green)) "bad\\n")',
        '(set-prompt! (map (lambda (n) (prompt-segment "x" color:green)) (iota 17)))',
        '(set-prompt! (list (prompt-segment (make-string 300 #\\x) color:green) (prompt-segment (make-string 300 #\\x) color:green)))',
        '(set-prompt! (cons (prompt-segment "x" color:green) 1))',
      ]) {
        await p.type(`(guard (e (#t 'rejected)) ${form})`);
        assert.deepEqual(p.promptRows().slice(-2), ['rejected', 'home:/$']);
      }
      await p.type('(begin (define cycle (list (prompt-segment "x" color:green))) (set-cdr! cycle cycle))');
      await p.type("(guard (e (#t 'rejected)) (set-prompt! cycle))");
      assert.deepEqual(p.promptRows().slice(-2), ['rejected', 'home:/$']);
      await p.type(`(hash-table-set! *env* 'prompt (${hook('%make-prompt-settings')} cycle "$ "))`);
      assert.equal(p.promptRows().at(-1), '[/]>', 'a canonical settings record cannot smuggle a circular spine');
      await p.type("(hash-table-set! *env* 'prompt (lambda () (read-line)))");
      assert.equal(p.promptRows().at(-1), '[/]>', 'a procedure is data, not a prompt callback');
      await p.type(`(hash-table-set! *env* 'prompt (${hook('%make-prompt-settings')} (list (${hook('%make-prompt-segment')} "x" (${hook('%make-color')} 999 0 0 255) #f)) "$ "))`);
      assert.equal(p.promptRows().at(-1), '[/]>', 'canonical colors still need valid channels');
      await p.type(`(hash-table-set! *env* 'prompt (${hook('%record')} (${hook('%make-record-type')} 'prompt-settings '(segments marker)) '() "$ "))`);
      assert.equal(p.promptRows().at(-1), '[/]>', 'a same-named record type is not the canonical type');
      await p.type(`(hash-table-set! *env* 'prompt (${hook('%record')} ${hook('%prompt-settings-type')} '() "$ " 99))`);
      assert.equal(p.promptRows().at(-1), '[/]>', 'a forged canonical record still needs the proper field count');
      assert.equal(p.text.inverse, false);
      await p.type('(prompt-settings)');
      assert.deepEqual(p.rows().slice(-2), ['#f', '>']);
    } finally { if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: prompt templates sanitize controls, bound rendering and use safe tiny-grid markers`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type('(begin (set-console-colors! color:magenta color:white) (set-console-inverse! #t) (set-prompt! (list (prompt-segment "a\\tb\\nc\\r\\x1b;" color:green color:black))))');
      assert.equal(p.promptRows().at(-1), 'a?b?c??$');
      assert.deepEqual(p.text.getCellColor(0, p.text.row), { fg: palette.green, bg: palette.black });
      assert.deepEqual(p.text.getCellColor(7, p.text.row), { fg: palette.magenta, bg: palette.white });
      assert.deepEqual(p.text.color, palette.magenta);
      assert.equal(p.text.inverse, true);
      await p.type('(set-prompt! (list (prompt-segment (make-string 512 #\\x) color:green)) "1234567 ")');
      assert.equal(p.text.column, 79, 'one cell remains after bounded rendering');
      p.text.layout(pageOf(4 * 8, 8 * 12));
      p.text.clear();
      assert.equal(await waitFor(p.machine, () => p.text.inputActive), true);
      assert.equal(p.promptRows().at(-1), '>');
      assert.equal(p.text.column, 2);
    } finally { if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: prompt templates keep headless output marker-only`, async () => {
    const output = await typeLines([styled, '(+ 1 2)', '(reset-prompt!)'], { compiled });
    assert.equal(output, '> $ 3\n$ > ');
  });

  await check(`${compiled ? 'compiled' : 'reference'}: prompt templates can be installed by any loaded script without changing Tab`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      const script = '(set-prompt! (list (prompt-segment \'current-directory color:blue)))';
      await p.type(`(call-with-output-file "/tmp/custom-prompt.lisp" (lambda (out) (write-string ${JSON.stringify(script)} out)))`);
      await p.type('(load "/tmp/custom-prompt.lisp")');
      assert.equal(p.promptRows().at(-1), '/$');
      if ('press' in p) p.press('Tab'); else p.key('Tab');
      p.release('Tab');
      assert.equal(p.text.typing, '\t');
      assert.equal(p.text.column, 8, 'Tab is still a character at absolute tab stops');
      if ('press' in p) p.press('Escape'); else p.key('Escape');
      p.release('Escape');
    } finally { if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: prompt templates accept exact bounds and never invoke redefined helpers`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type('(set-prompt! (map (lambda (n) (prompt-segment (make-string 32 #\\x) color:green)) (iota 16)) "1234567 ")');
      assert.equal(p.text.column, 79);
      assert.match(p.promptRows().at(-1) ?? '', /1234567$/u);
      await p.type('(set-prompt! (list (prompt-segment "safe" color:green)))');
      await p.type('(define %prompt-plan (lambda args (read-line)))');
      await p.type('(define string-length (lambda args (read-line)))');
      assert.equal(p.promptRows().at(-1), 'safe$');
      assert.equal(p.text.typing, '', 'no helper started a second input read');
    } finally { if ('close' in p) p.close(); }
  });
}

await check('compiled: prompt templates persist canonical records in images but do not restore home-source metadata', async () => {
  const home = new MemoryProvider();
  const first = workerPrompt({ home });
  try {
    await first.settle();
    await first.type('(%runtime.%set-prompt-home-source! "old disk")');
    await first.type('(set-prompt! (list (prompt-segment \'home-source color:green) (prompt-segment ":" color:white) (prompt-segment \'current-directory color:blue)) " $ ")');
    await first.type('(save "/home/prompt.wdimg")');
  } finally { first.close(); }
  const next = workerPrompt({ home });
  try {
    await next.settle();
    await next.type('(%runtime.%set-prompt-home-source! "new disk")');
    await next.type('(restore "/home/prompt.wdimg")');
    assert.equal(next.promptRows().at(-1), 'new disk:/ $');
    await next.type('(list (length (car (prompt-settings))) (cadr (prompt-settings)) (%runtime.%prompt-home-source))');
    assert.deepEqual(next.promptRows().slice(-2), ['(3 " $ " "new disk")', 'new disk:/ $']);
    await next.type('(change-directory "/home")');
    assert.equal(next.promptRows().at(-1), 'new disk:/home $');
    await next.type('(reset-prompt!)');
    assert.equal(next.promptRows().at(-1), '[/home]>');
  } finally { next.close(); }
});

await check('compiled: prompt templates retain numeric debugger markers and restore scoped user style', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    await p.type('(set-prompt! (list (prompt-segment \'home-source color:green) (prompt-segment ":" color:white) (prompt-segment \'current-directory color:blue)))');
    await p.type('(car 1)');
    assert.equal(p.promptRows().at(-1), 'home:/1$');
    await p.type('(cdr 2)');
    assert.equal(p.promptRows().at(-1), 'home:/2$');
    await p.type('abort');
    assert.equal(p.promptRows().at(-1), 'home:/1$');
    await p.type('abort');
    assert.equal(p.promptRows().at(-1), 'home:/$');
  } finally { p.close(); }
});

for (const compiled of [false, true]) {
  await check(`${compiled ? 'compiled' : 'reference'}: directory prompt shows cwd without changing results, output or history`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      assert.deepEqual(p.promptRows(), [APP_BANNER, '[/]>']);
      assert.equal(p.text.column, 5, 'input starts after the prompt, never over it');
      assert.deepEqual(p.text.history, []);
      assert.deepEqual(p.text.getCellColor(0, 1).fg, palette.lightCyan);
      const inputColor = p.text.color;
      await p.type('(change-directory "/home")');
      await p.type('(display "hi")');
      await p.type('(+ 2 3)');
      assert.deepEqual(p.promptRows(), [
        APP_BANNER, '[/]> (change-directory "/home")', '"/home"',
        '[/home]> (display "hi")', 'hi[/home]> (+ 2 3)', '5', '[/home]>',
      ]);
      assert.deepEqual(p.text.color, inputColor);
      assert.deepEqual(p.text.history, ['(change-directory "/home")', '(display "hi")', '(+ 2 3)']);
      await p.type('_');
      assert.deepEqual(p.promptRows().slice(-3), ['[/home]> _', '5', '[/home]>']);
      await p.type('(+ 1');
      assert.equal(p.promptRows().at(-1), '[/home]> (+ 1');
      await p.type('2)');
      assert.deepEqual(p.promptRows().slice(-3), ['2)', '3', '[/home]>']);
    } finally { if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: directory prompt restores inverse and selected colors before editing`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type('(begin (set-console-colors! color:magenta color:white) (set-console-inverse! #t) (set-console-cursor-blink! #f))');
      const row = p.text.row;
      assert.deepEqual(p.text.color, palette.magenta);
      assert.deepEqual(p.text.selectedBackgroundColor, palette.white);
      assert.equal(p.text.inverse, true);
      assert.equal(p.text.cursorBlink, false);
      assert.deepEqual(p.text.getCellColor(0, row), { fg: palette.blue, bg: palette.white });
      if ('press' in p) p.press('x'); else p.key('x');
      p.release('x');
      assert.deepEqual(p.text.getCellColor(5, row), { fg: palette.white, bg: palette.magenta });
      if ('press' in p) p.press('Escape'); else p.key('Escape');
      p.release('Escape');
    } finally { if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: directory prompt bounds and sanitizes paths and leaves typing room after resize`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      const path = `/tmp/${'x'.repeat(60)}`;
      await p.type(`(begin (make-directory ${JSON.stringify(path)}) (change-directory ${JSON.stringify(path)}))`);
      assert.equal(p.promptRows().at(-1), `[...${'x'.repeat(25)}]>`);
      assert.equal(p.text.column, 32);
      await p.type('(begin (make-directory "/tmp/a[\\tb\\n]") (change-directory "/tmp/a[\\tb\\n]"))');
      assert.equal(p.promptRows().at(-1), '[/tmp/a??b??]>');
      p.text.layout(pageOf(12 * 8, 8 * 12));
      // Resize cancels the editor and crops old text; give the new prompt a
      // fresh row, rather than asserting a particular old-screen crop.
      p.text.clear();
      p.text.column = 0;
      p.text.row = 7;
      assert.equal(await waitFor(p.machine, () => p.text.inputActive), true);
      assert.equal(p.promptRows().at(-1), '[...?b??]>');
      assert.equal(p.text.column, 11, 'one cell remains after the abbreviated prompt');
      p.text.layout(pageOf(4 * 8, 8 * 12));
      p.text.clear();
      assert.equal(await waitFor(p.machine, () => p.text.inputActive), true);
      assert.equal(p.promptRows().at(-1), '>');
      assert.equal(p.text.column, 2, 'very narrow screens omit the directory');
    } finally { if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: directory prompt keeps marker-only recorder transcripts`, async () => {
    assert.equal(await typeLines(['(+ 1 2)'], { compiled }), '> 3\n> ');
  });
}

await check('reference: directory prompt follows an error without claiming a resumable break', async () => {
  const p = prompt({ init: null });
  await p.type('(change-directory "/home")');
  await p.type('(car 1)');
  assert.deepEqual(p.promptRows().slice(-3), [
    'error: car: not a pair: 1', 'restarts: abort', '[/home]>',
  ]);
  assert.deepEqual(p.text.getCellColor(0, p.text.row).fg, palette.lightCyan);
  await p.type('(+ 1 2)');
  assert.deepEqual(p.promptRows().slice(-2), ['3', '[/home]>']);
});

await check('compiled: directory prompt distinguishes nested breaks and restores presentation on abort', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    await p.type('(change-directory "/home")');
    await p.type('(car 1)');
    assert.deepEqual(p.promptRows().slice(-3), [
      'error: car: not a pair: 1', 'restarts: [0] abort', '[/home]1>',
    ]);
    assert.deepEqual(p.text.getCellColor(0, p.text.row).fg, palette.yellow);
    await p.type('(cdr 2)');
    assert.equal(p.promptRows().at(-1), '[/home]2>');
    await p.type('abort');
    assert.equal(p.promptRows().at(-1), '[/home]1>');
    await p.type('abort');
    assert.equal(p.promptRows().at(-1), '[/home]>');
    assert.deepEqual(p.text.getCellColor(0, p.text.row).fg, palette.lightCyan);
    await p.type('(+ 1 2)');
    assert.deepEqual(p.promptRows().slice(-2), ['3', '[/home]>']);
  } finally { p.close(); }
});

for (const compiled of [false, true]) {
  await check(`${compiled ? 'compiled' : 'reference'}: display size returns current CSS pixels, not text cells or backing pixels`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type('(list (display-size) (console-size))');
      assert.deepEqual(p.rows().slice(-2), ['((640 240) (80 20))', '>']);
      p.text.layout(pageOf(647, 247, 3));
      await p.type('(list (display-size) (console-size))');
      assert.deepEqual(p.rows().slice(-2), ['((647 247) (80 20))', '>']);
      await p.type('(begin (clear) (define captured (with-output-to-string (lambda () (display "file") (display-size)))) (list captured (console-position)))');
      assert.deepEqual(p.rows(), ['("file" (0 0))', '>'], 'geometry does not redirect output or move the caret');
      await p.type('(guard (e (#t \'rejected)) (display-size 1))');
      assert.deepEqual(p.rows().slice(-2), ['rejected', '>']);
      Object.defineProperty(p.text, 'setConsoleCell', { value: undefined, configurable: true });
      await p.type('(guard (e (#t \'rejected)) (begin (set-console-cell! 0 15 88) (display-size)))');
      assert.deepEqual(p.rows().slice(-2), ['rejected', '>'], 'page queries are delivery/error barriers');
    } finally { Reflect.deleteProperty(p.text, 'setConsoleCell'); if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: display size preserves old snapshots across frame replay and sees remainder-only resizes`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      const source = '(begin (clear) (let ((before (display-size))) (wait-frame) (list before (display-size) (console-size))))';
      if ('press' in p) await p.type(source, false); else await p.type(source);
      assert.equal(await withoutFrame(() => p.machine.host.waitingForFrame), true);
      p.text.layout(pageOf(647, 247, 3));
      assert.deepEqual([p.text.cols, p.text.rows], [80, 20]);
      p.machine.tick();
      assert.equal(await withoutFrame(() => p.text.inputActive && p.text.typing === ''), true);
      assert.equal(p.rows()[0], '((640 240) (647 247) (80 20))');
    } finally { if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: display size is available for CSS-only raw resize events`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      const source = '(begin (clear) (with-console-input-mode \'raw (lambda () (let ((e (console-read-event))) (list (console-event-kind e) (console-event-size e) (display-size))))))';
      if ('press' in p) await p.type(source, false); else await p.type(source);
      assert.equal(await waitFor(p.machine, () => p.text.consoleInput.pending !== null), true);
      p.text.layout(pageOf(647, 247, 3));
      assert.equal(await waitFor(p.machine, () => p.text.inputActive && p.text.typing === ''), true);
      assert.equal(p.rows()[0], '(resize (80 20) (647 247))');
    } finally { if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: display size uses the explicit live page and returns exact large CSS dimensions`, async () => {
    const page = { width: 321, height: 123 };
    const options = { init: null, page };
    const p = compiled ? workerPrompt(options) : prompt(options);
    try {
      if ('settle' in p) await p.settle();
      await p.type('(list (display-size) (console-size))');
      assert.deepEqual(p.rows().slice(-2), ['((321 123) (80 20))', '>']);
      page.width = 2147483655;
      page.height = 0;
      await p.type('(display-size)');
      assert.deepEqual(p.rows().slice(-2), ['(2147483655 0)', '>']);
      page.width = NaN;
      await p.type('(guard (e (#t \'unavailable)) (display-size))');
      assert.deepEqual(p.rows().slice(-2), ['unavailable', '>'], 'invalid explicit geometry is not replaced by a guessed grid size');
    } finally { if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: display size reports hidden zero surfaces while console cells remain usable`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type('(define hidden-page #f) (define hidden-grid #f)');
      const source = '(with-console-input-mode \'raw (lambda () (wait-frame) (set! hidden-page (display-size)) (set! hidden-grid (console-size)) (wait-frame) (clear) (list hidden-page hidden-grid (display-size))))';
      if ('press' in p) await p.type(source, false); else await p.type(source);
      assert.equal(await withoutFrame(() => p.machine.host.waitingForFrame), true);
      p.text.layout(pageOf(0, 0, 3));
      p.machine.tick();
      assert.equal(await withoutFrame(() => p.machine.host.waitingForFrame), true);
      p.text.layout(pageOf(640, 240, 2));
      p.machine.tick();
      assert.equal(await withoutFrame(() => p.text.inputActive && p.text.typing === ''), true);
      assert.equal(p.rows()[0], '((0 0) (1 1) (640 240))');
    } finally { if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: frame and time APIs wait once per future tick and preserve clock values on replay`, async () => {
    let now = 1000;
    const options = { init: null, now: () => now };
    const p = compiled ? workerPrompt(options) : prompt(options);
    try {
      if ('settle' in p) await p.settle();
      await p.type('(list internal-time-units-per-second (get-internal-real-time) (get-internal-real-time))');
      assert.deepEqual(p.rows().slice(-2), ['(1000 0 0)', '>']);
      const source = '(begin (clear) (let ((before (get-internal-real-time))) (set-console-cell! 0 4 65) (wait-frame) (set-console-cell! 1 4 66) (wait-frame) (list (- (get-internal-real-time) before) (console-position) (car (console-cell 0 4)) (car (console-cell 1 4)))))';
      if ('press' in p) await p.type(source, false); else await p.type(source);
      assert.equal(await withoutFrame(() => p.machine.host.waitingForFrame), true, `first wait: ${p.rows().join('\n')}`);
      assert.equal(p.text.cell(0, 4), 'A', 'drawing was delivered before waiting');
      assert.equal(p.text.cell(1, 4), ' ');
      p.machine.host.syscall(SYSCALL.real_time, 0, 8);
      assert.equal(p.machine.host.waitingForFrame, true, 'a clock read did not grant a frame');
      now = 1016;
      p.machine.tick();
      assert.equal(await withoutFrame(() => p.machine.host.waitingForFrame), true, `second wait: ${p.rows().join('\n')}`);
      assert.equal(p.text.cell(1, 4), 'B');
      now = 1032;
      p.machine.tick();
      assert.equal(await withoutFrame(() => p.text.inputActive && p.text.typing === ''), true, `after frames: ${p.rows().join('\n')}`);
      assert.equal(p.rows()[0], '(32 (0 0) 65 66)');
      await p.type('7');
      if ('press' in p) await p.type('(wait-frame)', false); else await p.type('(wait-frame)');
      assert.equal(await withoutFrame(() => p.machine.host.waitingForFrame), true);
      now = 1048;
      p.machine.tick();
      assert.equal(await withoutFrame(() => p.text.inputActive && p.text.typing === ''), true);
      await p.type('_');
      assert.deepEqual(p.rows().slice(-2), ['7', '>'], 'wait-frame returns no value');
    } finally { if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: frame and time clocks are exact beyond 32 bits and do not rewind`, async () => {
    let now = 1000;
    const options = { init: null, now: () => now };
    const p = compiled ? workerPrompt(options) : prompt(options);
    try {
      if ('settle' in p) await p.settle();
      now = 1000 + 2 ** 42 + 17;
      await p.type('(get-internal-real-time)');
      assert.deepEqual(p.rows().slice(-2), ['4398046511121', '>']);
      now = 1040;
      await p.type('(get-internal-real-time)');
      assert.deepEqual(p.rows().slice(-2), ['4398046511121', '>']);
      for (const form of ['(get-internal-real-time 1)', '(wait-frame 1)']) {
        await p.type(`(guard (e (#t 'rejected)) ${form})`);
        assert.deepEqual(p.rows().slice(-2), ['rejected', '>']);
      }
      Object.defineProperty(p.text, 'setConsoleCell', { value: undefined, configurable: true });
      await p.type('(guard (e (#t \'rejected)) (begin (set-console-cell! 0 15 88) (wait-frame)))');
      assert.deepEqual(p.rows().slice(-2), ['rejected', '>']);
      assert.equal(p.machine.host.waitingForFrame, false, 'refused drawing prevented the wait');
    } finally { Reflect.deleteProperty(p.text, 'setConsoleCell'); if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: frame and time waits are not repeated by later pending file input`, async () => {
    const root = store();
    const file = addFile(root, 'answer');
    file.data = new TextEncoder().encode('ok\n');
    let started = false;
    let release = () => {};
    const waiting = new Promise((resolve) => { release = () => resolve(undefined); });
    const snapshot = file.getFile.bind(file);
    file.getFile = async () => { started = true; await waiting; return snapshot(); };
    const options = { home: new OpfsProvider({ root }), init: null };
    const p = compiled ? workerPrompt(options) : prompt(options);
    try {
      if ('settle' in p) await p.settle();
      const source = '(begin (display "P") (wait-frame) (clear) (set-console-cell! 0 15 68) (define answer (call-with-input-file "/home/answer" read-line)) (if #f #f))';
      if ('press' in p) await p.type(source, false); else await p.type(source);
      assert.equal(await withoutFrame(() => p.machine.host.waitingForFrame), true);
      p.machine.tick();
      assert.equal(await withoutFrame(() => started), true);
      assert.equal(p.text.cell(0, 15), 'D');
      release();
      assert.equal(await waitFor(p.machine, () => p.text.inputActive && p.text.typing === ''), true);
      assert.equal(p.machine.host.waitingForFrame, false);
      assert.equal(p.rows()[0], '>', 'cleared pre-frame output was not replayed');
      assert.equal(p.text.cell(0, 15), 'D');
      await p.type('(begin (clear) answer)');
      assert.deepEqual(p.rows(), ['"ok"', '>']);
    } finally { release(); if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G5 mixed transaction orders all devices through pending reads and context transition`, async () => {
    const p = compiled ? workerPrompt() : prompt({init:null});
    try {
      if ('settle' in p) await p.settle();
      const source = `(with-input-events '(key pointer wheel text composition edit replacement resize)
        (lambda ()
          (let ((events (let loop ((left 9) (out '()))
                          (if (= left 0) (reverse out)
                              (loop (- left 1) (cons (input-read-event) out))))))
            (set-input-text-context! 0 "hello" 1 4)
            (let* ((replacement (input-read-event)) (size (input-read-event))
                   (loss (input-read-event)))
              (list (map input-event-kind events)
                    (apply < (map input-event-sequence events))
                    (input-event-matches? (car events) 's '(ctrl) 'down)
                    (input-event-matches? (cadr events) 's '(ctrl) 'down)
                    (input-event-key-char (car events))
                    (input-event-key-action (cadr events))
                    (string-length (string-append (input-event-text (list-ref events 5))
                                                  (input-event-text (list-ref events 6))))
                    (input-event-composition-action (list-ref events 7))
                    (input-event-edit-action (list-ref events 8))
                    (input-event-replacement-revision replacement)
                    (input-event-replacement-start replacement)
                    (input-event-replacement-end replacement)
                    (input-event-replacement-text replacement)
                    (input-event-kind size) (input-event-page-size size)
                    (input-event-recovery-reason loss)
                    (input-event-recovery-keys loss)
                    (input-event-recovery-buttons loss)
                    (input-key-down? 's))))))`;
      if ('press' in p) await p.type(source.replace(/\s+/gu, ' '), false);
      else await p.type(source.replace(/\s+/gu, ' '));
      const owner = p.text.consoleInput;
      assert.equal(await waitFor(p.machine, () => owner.pending !== null), true);
      if ('press' in p) { p.press('s',{ctrlKey:true}); p.press('s',{ctrlKey:true,repeat:true}); p.release('s'); }
      else { p.key('s',{ctrlKey:true}); p.key('s',{ctrlKey:true,repeat:true}); p.release('s'); }
      owner.admitDevice({kind:'pointer',x:8.5,y:12.5,id:1,pointerType:1,action:1,buttons:0,modifiers:0});
      owner.admitDevice({kind:'pointer',x:9.5,y:12.5,id:1,pointerType:1,action:1,buttons:0,modifiers:0});
      owner.admitDevice({kind:'wheel',x:9.5,y:12.5,dx:40,dy:120,unit:1,modifiers:2});
      owner.commitText('a'.repeat(4000),3);
      owner.preview(1n,2,'DO NOT INSERT');
      owner.edit(2n,3);
      assert.equal(await waitFor(p.machine, () => owner.text.context !== null && owner.pending !== null), true,p.rows().join('\n'));
      assert.ok(owner.text.context);
      owner.replaceText(owner.text.context,1,4,'X',1);
      owner.resize(80,20,647,247);
      assert.equal(await waitFor(p.machine, () => owner.general.length === 0 && owner.pending !== null),true);
      p.blur();
      assert.equal(await waitFor(p.machine, () => owner.selection === 0 && p.text.inputActive),true,p.rows().join('\n'));
      assert.ok(p.rows().join(' ').includes('((key key key pointer wheel text text composition edit) #t #t #f #f repeat 4000 update delete-word-backward 0 1 4 "X" resize (647 247) blur () () #f)'),p.rows().join('\n'));
      assert.equal(owner.text.context,null);
    } finally { if ('close' in p) p.close(); else p.text.consoleInput.dispose(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G5 mixed overflow refuses an entire replacement and transports priority recovery`, async () => {
    const p=compiled?workerPrompt():prompt({init:null});
    try {
      if('settle' in p) await p.settle();
      const source=`(with-input-events '(key pointer wheel text composition edit replacement resize)
        (lambda () (set-input-text-context! 0 "hello" 1 4)
          (let* ((first (input-read-event)) (loss (input-read-event)))
            (list (input-event-key first) (input-event-recovery-reason loss)
                  (input-event-recovery-dropped loss) (input-read-event 0)))))`.replace(/\s+/gu,' ');
      if('press' in p) await p.type(source,false); else await p.type(source);
      const owner=p.text.consoleInput;
      assert.equal(await waitFor(p.machine,()=>owner.pending!==null && owner.text.context!==null),true);
      if('press' in p) p.press('a'); else p.key('a');
      for(let i=0;i<254;i++) {
        if(i%2===0) owner.admitDevice({kind:'wheel',x:8.5,y:12.5,dx:1,dy:-1,unit:2,modifiers:0});
        else owner.preview(BigInt(i+1),2,'draft');
      }
      assert.ok(owner.text.context);
      owner.replaceText(owner.text.context,1,4,'😀'.repeat(1000),3);
      assert.equal(await waitFor(p.machine,()=>owner.selection===0 && p.text.inputActive),true,p.rows().join('\n'));
      assert.deepEqual(p.rows().slice(-2),['(a overflow 256 #f)','>'],p.rows().join('\n'));
      assert.equal(owner.text.context,null);
    } finally {if('close' in p)p.close();else p.text.consoleInput.dispose();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G5 mixed scoped line and legacy ownership cancels native context without stealing text or output`, async () => {
    const p=compiled?workerPrompt():prompt({init:null});
    try {
      if('settle' in p)await p.settle();
      const source=`(with-input-events '(key pointer wheel text composition edit replacement resize)
        (lambda ()
          (let ((text (input-read-event)))
            (set-input-text-context! 0 "hello" 1 4)
            (display "G5-once:")
            (let* ((line (with-console-input-mode 'line console-input-mode))
                   (legacy (with-console-input-mode 'raw
                             (lambda () (guard (e (#t 'general-refused)) (input-read-event 0)))))
                   (loss (input-read-event)))
              (list (input-event-text text) line legacy (input-event-recovery-reason loss)
                    (guard (e (#t 'legacy-refused)) (console-read-event 0))
                    (input-read-event 0))))))`.replace(/\s+/gu,' ');
      if('press' in p)await p.type(source,false);else await p.type(source);
      const owner=p.text.consoleInput;
      assert.equal(await waitFor(p.machine,()=>owner.pending!==null),true);
      owner.commitText('kept',1);
      assert.equal(await waitFor(p.machine,()=>owner.selection===0 && p.text.inputActive),true,p.rows().join('\n'));
      assert.deepEqual(p.rows().slice(-2),['G5-once:("kept" line general-refused scope-return legacy-refused #f)','>'],p.rows().join('\n'));
      assert.equal(owner.text.context,null);
      assert.equal(p.rows().filter(row=>row.startsWith('G5-once:')).length,1);
    } finally {if('close' in p)p.close();else p.text.consoleInput.dispose();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G5 mixed file and frame replay preserves event bytes and output exactly once`, async () => {
    const root=store(),file=addFile(root,'answer');file.data=new TextEncoder().encode('ok\n');
    let started=false,release=()=>{},opens=0;
    const waiting=new Promise(resolve=>{release=()=>resolve(undefined);}),snapshot=file.getFile.bind(file);
    file.getFile=async()=>{started=true;opens++;await waiting;return snapshot();};
    const options={home:new OpfsProvider({root}),init:null},p=compiled?workerPrompt(options):prompt(options);
    try {
      if('settle' in p)await p.settle();
      const source=`(with-input-events '(key pointer wheel text composition resize)
        (lambda () (display "G5P")
          (let* ((pointer (input-read-event)) (answer (call-with-input-file "/home/answer" read-line)))
            (wait-frame)
            (let* ((text (input-read-event)) (draft (input-read-event)) (wheel (input-read-event)))
              (list (input-event-position pointer)
                    (map char->integer (string->list (input-event-text text)))
                    (input-event-composition-text draft) (input-event-wheel-delta wheel)
                    (input-event-wheel-unit wheel) answer
                    (< (input-event-sequence pointer) (input-event-sequence text)
                       (input-event-sequence draft) (input-event-sequence wheel)))))))`.replace(/\s+/gu,' ');
      if('press' in p)await p.type(source,false);else await p.type(source);
      const owner=p.text.consoleInput;
      assert.equal(await waitFor(p.machine,()=>owner.pending!==null),true);
      owner.admitDevice({kind:'pointer',id:1,pointerType:1,action:1,x:-0.5,y:1.25,buttons:0,modifiers:0});
      assert.equal(await waitFor(p.machine,()=>started),true);
      owner.commitText('λ😀\r\n',3);owner.preview(2n,2,'draft');
      owner.admitDevice({kind:'wheel',x:1,y:2,dx:-2.5,dy:3.25,unit:3,modifiers:0});
      release();
      assert.equal(await waitFor(p.machine,()=>owner.selection===0 && p.text.inputActive),true,p.rows().join('\n'));
      assert.deepEqual(p.rows().slice(-2),['G5P((-0.5 1.25) (955 128512 13 10) "draft" (-2.5 3.25) page "ok" #t)','>'],p.rows().join('\n'));
      assert.equal(p.rows().filter(row=>row.startsWith('G5P')).length,1);
      assert.equal(opens,1,'pending file snapshot joined without another read');
      assert.equal(owner.general.length,0);
    } finally {release();if('close' in p)p.close();else p.text.consoleInput.dispose();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G4 context public setter validates revisions windows scalars masks and unspecified result`, async () => {
    const p=compiled?workerPrompt():prompt({init:null});
    try {
      if('settle' in p)await p.settle();
      await p.type('(with-input-events \'(text replacement) (lambda () (let ((text (string #\\a (integer->char 128512) #\\z))) (set-input-text-context! 0 text 1 2) (set-input-text-context! 0 text 1 2) (list (guard (e (#t \'same-refused)) (set-input-text-context! 0 "changed" 0 0)) (guard (e (#t \'range-refused)) (set-input-text-context! 1 text 0 4)) (begin (set-input-text-context! 18446744073709551615 "" 0 0) (guard (e (#t \'stale-refused)) (set-input-text-context! 1 "" 0 0)))))))');
      assert.deepEqual(p.rows().slice(-2),['(same-refused range-refused stale-refused)','>'],p.rows().join('\n'));
      for(const form of [
        '(with-input-events \'(replacement) (lambda () 1))',
        '(with-input-events \'(text) (lambda () (set-input-text-context! 0 "" 0 0)))',
        '(set-input-text-context! 0 "" 0 0)',
        '(with-input-events \'(text replacement) (lambda () (set-input-text-context! -1 "" 0 0)))',
        '(with-input-events \'(text replacement) (lambda () (set-input-text-context! 18446744073709551616 "" 0 0)))',
        '(with-input-events \'(text replacement) (lambda () (set-input-text-context! 0.0 "" 0 0)))',
        '(with-input-events \'(text replacement) (lambda () (set-input-text-context! 0 (make-string 751 (integer->char 128512)) 0 0)))',
        '(with-input-events \'(text replacement) (lambda () (set-input-text-context! 0 "a" 0.0 1)))',
        '(input-event-replacement-text 1)',
      ]) {
        await p.type(`(guard (e (#t 'rejected)) ${form})`);
        assert.deepEqual(p.rows().slice(-2),['rejected','>'],form);assert.equal(p.text.consoleInput.selection,0);
      }
      await p.type('73');
      await p.type('(with-input-events \'(text replacement) (lambda () (set-input-text-context! 0 (make-string 750 (integer->char 128512)) 0 750)))');
      await p.type('_');assert.deepEqual(p.rows().slice(-2),['73','>']);
    } finally {if('close' in p)p.close();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G4 native-like selected IME paste and autocorrect reach public replacement APIs through the actual VM`, async () => {
    const p=compiled?workerPrompt():prompt({init:null});
    try {
      if('settle' in p)await p.settle();
      const owner=p.text.consoleInput,target=owner.target;assert.ok(target);
      const app={closest:()=>null,isConnected:true,focus(){doc.activeElement=/** @type {EventTarget} */ (/** @type {unknown} */ (app));}};
      const doc={activeElement:/** @type {EventTarget} */ (/** @type {unknown} */ (app)),hasFocus:()=>true,
        body:{appendChild(){}},createElement(){
          const proxy=new EventTarget();
          return Object.assign(proxy,{value:'',selectionStart:0,selectionEnd:0,style:{},ownerDocument:doc,isConnected:true,
            closest:()=>proxy,setAttribute(){},setSelectionRange(/** @type {number} */ start,/** @type {number} */ end){
              Object.assign(proxy,{selectionStart:start,selectionEnd:end});
            },focus(){doc.activeElement=proxy;},remove(){if(doc.activeElement===proxy)doc.activeElement=/** @type {EventTarget} */ (/** @type {unknown} */ (app));}});
        }};
      Object.defineProperty(target,'document',{value:doc});
      const fire=(/** @type {string} */ type,/** @type {Record<string,unknown>} */ fields)=>{
        const proxy=owner.text.proxy;assert.ok(proxy);
        const e=new Event(type,{cancelable:true});
        Object.entries(fields).forEach(([key,value])=>Object.defineProperty(e,key,{value}));proxy.dispatchEvent(e);
      };
      const program=(/** @type {string} */ window,/** @type {number} */ start,/** @type {number} */ end)=>
        `(with-input-events '(text replacement composition edit) (lambda () (set-input-text-context! 0 ${window} ${start} ${end}) (let loop () (let ((e (input-read-event))) (if (eq? (input-event-kind e) 'replacement) (list (input-event-replacement-revision e) (input-event-replacement-start e) (input-event-replacement-end e) (input-event-replacement-source e) (map char->integer (string->list (input-event-replacement-text e)))) (loop))))))`;
      let source=program('(string #\\a (integer->char 128512) #\\z)',1,2);
      if('press' in p)await p.type(source,false);else await p.type(source);
      assert.equal(await waitFor(p.machine,()=>owner.pending!==null),true,p.rows().join('\n'));
      fire('compositionstart',{data:''});fire('compositionupdate',{data:'漢'});
      fire('compositionend',{data:'漢字'});
      fire('beforeinput',{inputType:'insertFromComposition',data:'漢字'});fire('input',{inputType:'insertFromComposition',data:'漢字'});
      assert.equal(await waitFor(p.machine,()=>owner.selection===0&&p.text.inputActive),true,p.rows().join('\n'));
      assert.deepEqual(p.rows().slice(-2),['(0 1 2 composition (28450 23383))','>']);
      source=program('"abc"',1,2);
      if('press' in p)await p.type(source,false);else await p.type(source);
      assert.equal(await waitFor(p.machine,()=>owner.pending!==null),true);
      fire('paste',{clipboardData:{getData:()=>'\uFEFFx\r\n😀e\u0301'}});
      fire('beforeinput',{inputType:'insertFromPaste',data:null});fire('input',{inputType:'insertFromPaste',data:null});
      assert.equal(await waitFor(p.machine,()=>owner.selection===0&&p.text.inputActive),true,p.rows().join('\n'));
      assert.deepEqual(p.rows().slice(-2),['(0 1 2 paste (65279 120 13 10 128512 101 769))','>']);
      source=program('"teh"',3,3);
      if('press' in p)await p.type(source,false);else await p.type(source);
      assert.equal(await waitFor(p.machine,()=>owner.pending!==null),true);
      fire('beforeinput',{inputType:'insertReplacementText',data:'the'});
      const proxy=owner.text.proxy;assert.ok(proxy);proxy.value='the';
      fire('input',{inputType:'insertReplacementText',data:'the'});
      assert.equal(await waitFor(p.machine,()=>owner.selection===0&&p.text.inputActive),true,p.rows().join('\n'));
      assert.deepEqual(p.rows().slice(-2),['(0 1 3 typing (104 101))','>']);
    } finally {if('close' in p)p.close();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G4 queued replacement snapshots survive context change and immutable public accessor copies`, async () => {
    const p=compiled?workerPrompt():prompt({init:null});
    try {
      if('settle' in p)await p.settle();
      const source='(with-input-events \'(text replacement) (lambda () (set-input-text-context! 1 "abc" 1 2) (let ((first (input-read-event))) (set-input-text-context! 2 "aXc" 2 2) (let ((second (input-read-event))) (string-set! (input-event-replacement-text first) 0 #\\x) (list (input-event-replacement-revision first) (input-event-replacement-revision second) (input-event-replacement-start first) (input-event-replacement-end first) (char->integer (string-ref (input-event-replacement-text first) 0)) (input-event-replacement-source first) (input-event-replacement-part first) (input-event-replacement-final? first) (input-event-text first) (input-event-edit-action first) (< (input-event-replacement-id first) (input-event-replacement-id second)))))))';
      if('press' in p)await p.type(source,false);else await p.type(source);
      assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.pending!==null),true,p.rows().join('\n'));
      const owner=p.text.consoleInput, context=owner.text.context;assert.ok(context);
      owner.replaceText(context,1,2,'😀',1);owner.replaceText(context,0,0,'Y',3);
      assert.equal(await waitFor(p.machine,()=>owner.selection===0&&p.text.inputActive),true,p.rows().join('\n'));
      assert.deepEqual(p.rows().slice(-2),['(1 1 1 2 128512 typing 0 #t #f #f #t)','>']);
      assert.equal(owner.text.context,null);
    } finally {if('close' in p)p.close();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G4 replacement strict codec retains u64 snapshots and rejects invalid native ranges and UTF8`, async () => {
    const p=compiled?workerPrompt():prompt({init:null});
    try {
      if('settle' in p)await p.settle();
      const packet=encodeInputEvent({kind:'replacement',id:18446744073709551615n,revision:18446744073709551614n,
        start:1,end:2,source:3,part:0,final:true,text:'😀',epoch:1n,sequence:2n,width:0,height:0,cols:0,rows:0});
      await p.type(`(let ((e (%input-decode #(${[...packet].join(' ')})))) (list (input-event? e) (input-event-replacement-id e) (input-event-replacement-revision e) (input-event-replacement-end e)))`);
      assert.deepEqual(p.rows().slice(-2),['(#t 18446744073709551615 18446744073709551614 2)','>'],p.rows().join('\n'));
      for(const offset of [0,2,4,8,12,48,56,64,68,72,73]) {
        const bad=packet.slice();bad[offset]=255;
        await p.type(`(guard (e (#t 'rejected)) (%input-decode #(${[...bad].join(' ')})))`);
        assert.deepEqual(p.rows().slice(-2),['rejected','>'],String(offset));
      }
      const bad=packet.slice();new DataView(bad.buffer).setUint32(52,3001,true);
      await p.type(`(guard (e (#t 'rejected)) (%input-decode #(${[...bad].join(' ')})))`);
      assert.deepEqual(p.rows().slice(-2),['rejected','>']);
    } finally {if('close' in p)p.close();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G4 replacement64KiB stream and pending file frame replay preserve exact range once`, async () => {
    const root=store(), file=addFile(root,'answer');file.data=new TextEncoder().encode('ok\n');
    let started=false,release=()=>{};
    const waiting=new Promise(resolve=>{release=()=>resolve(undefined);}),snapshot=file.getFile.bind(file);
    file.getFile=async()=>{started=true;await waiting;return snapshot();};
    const options={home:new OpfsProvider({root}),init:null},p=compiled?workerPrompt(options):prompt(options);
    try {
      if('settle' in p)await p.settle();
      const source='(with-input-events \'(text replacement) (lambda () (set-input-text-context! 18446744073709551615 "" 0 0) (let loop ((part 0) (count 0) (id #f)) (let ((e (input-read-event))) (if (or (not (= part (input-event-replacement-part e))) (and id (not (= id (input-event-replacement-id e))))) (error "parts")) (let ((next (+ count (string-length (input-event-replacement-text e))))) (if (input-event-replacement-final? e) (let ((answer (call-with-input-file "/home/answer" read-line))) (wait-frame) (list next part (input-event-replacement-revision e) (input-event-replacement-start e) (input-event-replacement-end e) answer)) (loop (+ part 1) next (input-event-replacement-id e))))))))';
      if('press' in p)await p.type(source,false);else await p.type(source);
      assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.pending!==null),true,p.rows().join('\n'));
      const owner=p.text.consoleInput, context=owner.text.context;assert.ok(context);
      owner.replaceText(context,0,0,'😀'.repeat(16384),3);
      assert.equal(await waitFor(p.machine,()=>started),true,p.rows().join('\n'));release();
      assert.equal(await waitFor(p.machine,()=>owner.selection===0&&p.text.inputActive),true,p.rows().join('\n'));
      assert.deepEqual(p.rows().slice(-2),['(16384 21 18446744073709551615 0 0 "ok")','>']);
      Object.defineProperty(p.text,'setConsoleCell',{value:undefined,configurable:true});
      await p.type('(guard (e (#t \'rejected)) (with-input-events \'(text replacement) (lambda () (set-console-cell! 0 15 88) (set-input-text-context! 0 "" 0 0))))');
      assert.deepEqual(p.rows().slice(-2),['rejected','>']);assert.equal(owner.selection,0);
    } finally {release();Reflect.deleteProperty(p.text,'setConsoleCell');if('close' in p)p.close();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G4 public text composition edit scopes and caret validate without changing legacy defaults`, async () => {
    const p=compiled?workerPrompt():prompt({init:null});
    try {
      if('settle' in p) await p.settle();
      await p.type('(with-input-events \'(text composition edit) (lambda () (set-input-text-caret! -1/2 2.5 16) (list (console-input-mode) (input-read-event 0))))');
      assert.deepEqual(p.rows().slice(-2),['(raw #f)','>'],p.rows().join('\n'));
      assert.deepEqual(p.text.consoleInput.text.caret,{x:-0.5,y:2.5,height:16});
      for(const form of [
        '(with-input-events \'(composition) (lambda () 1))',
        '(with-input-events \'(edit) (lambda () 1))',
        '(with-input-events \'(text text) (lambda () 1))',
        '(set-input-text-caret! 0 0 16)',
        '(with-input-events \'(text) (lambda () (set-input-text-caret! 0 0 0)))',
        '(with-input-events \'(text) (lambda () (set-input-text-caret! +inf.0 0 16)))',
        '(with-input-events \'(text) (lambda () (set-input-text-caret! "x" 0 16)))',
        '(input-event-text 1)', '(input-event-composition-text 1)', '(input-event-edit-action 1)',
      ]) {
        await p.type(`(guard (e (#t 'rejected)) ${form})`);
        assert.deepEqual(p.rows().slice(-2),['rejected','>'],form);
        assert.equal(p.text.consoleInput.selection,0);
      }
    } finally {if('close' in p)p.close();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G4 Unicode text and immutable canonical previews edits pass real pending read and worker transport`, async () => {
    const p=compiled?workerPrompt():prompt({init:null});
    try {
      if('settle' in p) await p.settle();
      const source='(with-input-events \'(key text composition edit) (lambda () (let* ((key (input-read-event)) (text (input-read-event)) (draft (input-read-event)) (edit (input-read-event))) (string-set! (input-event-text text) 0 #\\x) (string-set! (input-event-composition-text draft) 0 #\\x) (list (input-event-key-char key) (input-event-matches? key \'s \'(ctrl shift) \'down) (map char->integer (string->list (input-event-text text))) (input-event-text-source text) (input-event-text-part text) (input-event-text-final? text) (input-event-composition-action draft) (char->integer (string-ref (input-event-composition-text draft) 0)) (input-event-edit-action edit) (input-event-text edit) (input-event-console-event text)))))';
      if('press' in p) await p.type(source,false); else await p.type(source);
      assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.pending!==null),true,p.rows().join('\n'));
      if('press' in p) p.press('S',{code:'KeyS',ctrlKey:true,shiftKey:true}); else p.key('S',{code:'KeyS',ctrlKey:true,shiftKey:true});
      p.text.consoleInput.commitText('😀e\u0301\r\n',3);
      p.text.consoleInput.preview(9007199254740997n,2,'漢');
      p.text.consoleInput.edit(9007199254740998n,3);
      assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.selection===0&&p.text.inputActive),true,p.rows().join('\n'));
      // Cell rendering may wrap the printed result; join only the result rows.
      assert.equal(p.rows().slice(-3,-1).join('').trim().includes('(#f #t (128512 101 769 13 10) paste 0 #t update 28450 delete-word-backward #f #f)'),true,p.rows().join('\n'));
    } finally {if('close' in p)p.close();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G4 full 64KiB commit streams bounded scalar chunks and over-limit recovery inserts nothing`, async () => {
    const p=compiled?workerPrompt():prompt({init:null});
    try {
      if('settle' in p) await p.settle();
      const source='(with-input-events \'(text) (lambda () (let loop ((id #f) (part 0) (count 0)) (let ((e (input-read-event))) (if (or (not (= (input-event-text-part e) part)) (and id (not (= id (input-event-text-commit e))))) (error "chunk order")) (let ((next (+ count (string-length (input-event-text e))))) (if (input-event-text-final? e) (list next part (input-event-text-source e)) (loop (input-event-text-commit e) (+ part 1) next)))))))';
      if('press' in p) await p.type(source,false); else await p.type(source);
      assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.pending!==null),true,p.rows().join('\n'));
      p.text.consoleInput.commitText('😀'.repeat(16384),3);
      assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.selection===0&&p.text.inputActive),true,p.rows().join('\n'));
      assert.deepEqual(p.rows().slice(-2),['(16384 21 paste)','>']);
      const over='(with-input-events \'(text) (lambda () (let loop () (let ((e (input-read-event))) (if (eq? (input-event-recovery-reason e) \'scope-return) (loop) (list (input-event-recovery-reason e) (input-read-event 0)))))))';
      if('press' in p) await p.type(over,false); else await p.type(over);
      assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.pending!==null),true,p.rows().join('\n'));
      p.text.consoleInput.commitText('a'.repeat(65537),3);
      assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.selection===0&&p.text.inputActive),true,p.rows().join('\n'));
      assert.deepEqual(p.rows().slice(-2),['(payload-limit #f)','>']);
    } finally {if('close' in p)p.close();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G4 strict text payload decoder rejects invalid Unicode and preserves full u64 ids`, async () => {
    const p=compiled?workerPrompt():prompt({init:null});
    try {
      if('settle' in p) await p.settle();
      const text=encodeInputEvent({kind:'text',epoch:18446744073709551615n,sequence:1n,id:18446744073709551614n,
        text:'😀',source:2,part:0,final:true,width:0,height:0,cols:0,rows:0});
      await p.type(`(let ((e (%input-decode #(${[...text].join(' ')})))) (list (input-event-text-commit e) (char->integer (string-ref (input-event-text e) 0)) (input-event-text-source e)))`);
      assert.deepEqual(p.rows().slice(-2),['(18446744073709551614 128512 composition)','>']);
      for(const offset of [0,2,4,8,12,44,48,52,56,57]) {
        const bad=text.slice(); bad[offset]=255;
        await p.type(`(guard (e (#t 'rejected)) (%input-decode #(${[...bad].join(' ')})))`);
        assert.deepEqual(p.rows().slice(-2),['rejected','>'],String(offset));
      }
      for(const fields of [
        {kind:/** @type {const} */ ('composition'),text:'漢',action:2,id:18446744073709551615n},
        {kind:/** @type {const} */ ('edit'),action:10,id:18446744073709551615n},
      ]) {
        const bytes=encodeInputEvent({...fields,epoch:1n,sequence:2n,width:0,height:0,cols:0,rows:0});
        await p.type(`(let ((e (%input-decode #(${[...bytes].join(' ')})))) (list (input-event? e) (input-event-kind e) (input-event-text e)))`);
        assert.deepEqual(p.rows().slice(-2),[`(#t ${fields.kind} #f)`,'>']);
        const bad=bytes.slice(); bad[40]=255;
        await p.type(`(guard (e (#t 'rejected)) (%input-decode #(${[...bad].join(' ')})))`);
        assert.deepEqual(p.rows().slice(-2),['rejected','>']);
      }
    } finally {if('close' in p)p.close();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G4 text replay after pending file and frame consumes once, reports drawing barriers`, async () => {
    const root=store(), file=addFile(root,'answer'); file.data=new TextEncoder().encode('ok\n');
    let started=false, release=()=>{};
    const waiting=new Promise(resolve=>{release=()=>resolve(undefined);}), snapshot=file.getFile.bind(file);
    file.getFile=async()=>{started=true;await waiting;return snapshot();};
    const p=compiled?workerPrompt({home:new OpfsProvider({root}),init:null}):prompt({home:new OpfsProvider({root}),init:null});
    try {
      if('settle' in p) await p.settle();
      const source='(with-input-events \'(text) (lambda () (display "P") (let* ((first (input-read-event)) (answer (call-with-input-file "/home/answer" read-line))) (wait-frame) (let ((second (input-read-event))) (list (string-length (input-event-text first)) (input-event-text-source second) answer)))))';
      if('press' in p) await p.type(source,false); else await p.type(source);
      assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.pending!==null),true);
      p.text.consoleInput.commitText('😀e\u0301',1);
      assert.equal(await waitFor(p.machine,()=>started),true);
      p.text.consoleInput.commitText('paste\r\n',3); release();
      assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.selection===0&&p.text.inputActive),true,p.rows().join('\n'));
      assert.deepEqual(p.rows().slice(-2),['P(3 paste "ok")','>']);
      Object.defineProperty(p.text,'setConsoleCell',{value:undefined,configurable:true});
      await p.type('(guard (e (#t \'rejected)) (with-input-events \'(text) (lambda () (set-console-cell! 0 15 88) (set-input-text-caret! 0 0 16))))');
      assert.deepEqual(p.rows().slice(-2),['rejected','>']); assert.equal(p.text.consoleInput.selection,0);
    } finally {release();Reflect.deleteProperty(p.text,'setConsoleCell');if('close' in p)p.close();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G3 public geometry default nontext scope and pointer wheel pending worker transport`, async () => {
    const p=compiled?workerPrompt():prompt({init:null});
    try {
      if('settle' in p) await p.settle();
      await p.type('(list (input-position->console-cell 8.5 12.5) (input-position->console-cell -1 0) (guard (e (#t \'bad)) (input-position->console-cell +inf.0 0)))');
      assert.deepEqual(p.rows().slice(-2),['((1 1) #f bad)','>'],p.rows().join('\n'));
      const source='(with-input-events (lambda () (let* ((p (input-read-event)) (w (input-read-event))) (set-car! (input-event-position p) 999) (set-car! (input-event-pointer-buttons p) \'changed) (list (input-event-kind p) (input-event-pointer-id p) (input-event-pointer-type p) (input-event-pointer-action p) (input-event-pointer-button p) (input-event-pointer-buttons p) (input-event-position p) (input-event-modifiers p) (input-event-wheel-delta w) (input-event-wheel-unit w) (input-event-key p) (input-event-console-event w)))))';
      if('press' in p) await p.type(source,false); else await p.type(source);
      assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.pending!==null),true,p.rows().join('\n'));
      assert.equal(p.text.consoleInput.mask,31);
      p.text.consoleInput.admitDevice({kind:'pointer',x:8.5,y:-0.5,id:1,pointerType:1,action:2,button:1,buttons:5,modifiers:3});
      p.text.consoleInput.admitDevice({kind:'wheel',x:1,y:2,dx:-2.5,dy:3.25,unit:2,modifiers:0});
      assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.selection===0&&p.text.inputActive),true,p.rows().join('\n'));
      assert.ok(p.rows().join(' ').includes('(pointer 1 mouse down primary (primary secondary) (8.5 -0.5) (shift ctrl) (-2.5 3.25) line #f #f)'),p.rows().join('\n'));
      for (const name of ['input-event-position','input-event-pointer-buttons','input-event-pointer-id','input-event-wheel-unit'])
        await p.type(`(guard (e (#t 'bad)) (${name} 1))`);
      assert.deepEqual(p.rows().slice(-2),['bad','>']);
    } finally {if('close' in p)p.close();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G3 strict codecs canonical recovery and copied device snapshots`, async () => {
    const p=compiled?workerPrompt():prompt({init:null});
    try {
      if('settle' in p) await p.settle();
      const base={epoch:18446744073709551615n,sequence:9007199254740999n,width:647,height:247,cols:80,rows:20};
      const pointer=encodeInputEvent({...base,kind:'pointer',x:-0.5,y:1.25,id:1,pointerType:1,action:2,button:2,buttons:2,modifiers:8});
      await p.type(`(define g3-p (%input-decode #(${[...pointer].join(' ')})))`);
      await p.type('(list (input-event-pointer-button g3-p) (input-event-pointer-buttons g3-p) (input-event-modifiers g3-p) (input-event-epoch g3-p) (input-event-wheel-delta g3-p) (input-event-recovery-position g3-p))');
      assert.deepEqual(p.rows().slice(-2),['(middle (middle) (meta) 18446744073709551615 #f #f)','>']);
      for (const [at,value] of [[48,2],[52,2],[56,5],[60,0],[64,32],[68,16],[12,1]]) {
        const bad=pointer.slice();new DataView(bad.buffer).setUint32(at ?? 0,value ?? 0,true);
        await p.type(`(guard (e (#t 'bad)) (%input-decode #(${[...bad].join(' ')})))`);
        assert.deepEqual(p.rows().slice(-2),['bad','>']);
      }
      const nonfinite=pointer.slice();new DataView(nonfinite.buffer).setFloat64(32,Infinity,true);
      await p.type(`(guard (e (#t 'bad)) (%input-decode #(${[...nonfinite].join(' ')})))`);
      assert.deepEqual(p.rows().slice(-2),['bad','>']);
      const recovery=encodeInputEvent({...base,kind:'recovery',reason:1,dropped:256n,keys:[97],buttons:5,position:{x:-0.5,y:1.25}});
      await p.type(`(define g3-r (%input-decode #(${[...recovery].join(' ')})))`);
      await p.type('(begin (set-car! (input-event-recovery-buttons g3-r) \'x) (set-car! (input-event-recovery-position g3-r) 9) (list (input-event-recovery-buttons g3-r) (input-event-recovery-position g3-r) (input-event-recovery-keys g3-r)))');
      assert.deepEqual(p.rows().slice(-2),['((primary secondary) (-0.5 1.25) (a))','>']);
      const extremes=encodeInputEvent({...base,kind:'wheel',x:Number.MIN_VALUE,y:Number.MAX_VALUE,dx:-Number.MIN_VALUE,dy:-Number.MAX_VALUE,unit:3,modifiers:0});
      await p.type(`(let ((e (%input-decode #(${[...extremes].join(' ')})))) (list (> (car (input-event-position e)) 0) (finite? (cadr (input-event-position e))) (< (car (input-event-wheel-delta e)) 0) (finite? (cadr (input-event-wheel-delta e)))))`);
      assert.deepEqual(p.rows().slice(-2),['(#t #t #t #t)','>'],p.rows().join('\n'));
    } finally {if('close' in p)p.close();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G3 geometry query reports drawing errors before results and preserves last result`, async () => {
    const p=compiled?workerPrompt():prompt({init:null});
    try {
      if('settle' in p) await p.settle();
      await p.type('17');
      Object.defineProperty(p.text,'setConsoleCell',{value:undefined,configurable:true});
      await p.type('(guard (e (#t \'refused)) (set-console-cell! 0 0 88) (input-position->console-cell 0 0))');
      assert.deepEqual(p.rows().slice(-2),['refused','>'],p.rows().join('\n'));
      Reflect.deleteProperty(p.text,'setConsoleCell');
      p.text.layout(pageOf(647,247,3));
      await p.type('(list (input-position->console-cell 644 240) (input-position->console-cell 639.9 239.9))');
      assert.deepEqual(p.rows().slice(-2),['(#f (79 19))','>']);
    } finally {Reflect.deleteProperty(p.text,'setConsoleCell');if('close' in p)p.close();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G3 finite Lisp examples load require quietly and run-file starts guarded mouse programs`, async () => {
    const p=compiled?workerPrompt():prompt({init:null});
    try {
      if('settle' in p) await p.settle();
      for (const name of ['pointer-inspector','pointer-console-draw','pointer-wheel-units']) {
        seedRoot(p.vfs,[[`/home/${name}.lisp`,readFileSync(join(ROOT,`docs/examples/${name}.lisp`),'utf8')]]);
        await p.type(`(load "/home/${name}.lisp")`);
        assert.equal(p.text.consoleInput.selection,0);
        await p.type(`(require "/home/${name}.lisp")`);
        assert.equal(p.text.consoleInput.selection,0);
        const source=`(run-file "/home/${name}.lisp")`;
        if('press' in p) await p.type(source,false); else await p.type(source);
        assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.pending!==null),true,p.rows().join('\n'));
        if(name==='pointer-wheel-units') p.text.consoleInput.admitDevice({kind:'wheel',x:8.5,y:12.5,dx:-2,dy:3,unit:2,modifiers:0});
        else p.text.consoleInput.admitDevice({kind:'pointer',x:8.5,y:12.5,id:1,pointerType:1,action:2,button:1,buttons:1,modifiers:0});
        if('press' in p) p.press('Escape');else p.key('Escape');
        assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.selection===0&&p.text.inputActive),true,p.rows().join('\n'));
        assert.ok(!p.rows().some(row=>row.startsWith('error:')),p.rows().join('\n'));
        if(name==='pointer-console-draw') assert.equal(p.text.cell(1,1),'*');
      }
    } finally {if('close' in p)p.close();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G2 general scopes negotiate, validate, nest masks and restore selection`, async () => {
    const p = compiled ? workerPrompt() : prompt({init:null});
    try {
      if ('settle' in p) await p.settle();
      await p.type('(with-input-events (lambda () (list (console-input-mode) (input-read-event 0) (with-input-events (lambda () (input-read-event 0))) (guard (e (#t \'legacy-refused)) (console-read-event 0)) (with-console-input-mode \'raw (lambda () (guard (e (#t \'general-refused)) (input-read-event 0)))) (input-event-recovery-reason (input-read-event 0)))))');
      assert.deepEqual(p.rows().slice(-2),['(raw #f #f legacy-refused general-refused scope-return)','>']);
      for(const form of [
        '(with-input-events \'(gamepad) (lambda () 1))','(with-input-events \'(pointer pointer) (lambda () 1))',
        '(with-input-events \'(composition) (lambda () 1))','(with-input-events \'(key key) (lambda () 1))',
        '(with-input-events \'(key . resize) (lambda () 1))','(with-input-events 1)',
        '(with-input-events \'() (lambda () (error "stop")))','(input-read-event 0)',
        '(input-read-event -1)','(input-read-event 1.0)','(input-read-event 2147483648)','(input-read-event 0 1)',
        '(input-event-kind 1)','(input-event-matches? 1 \'s \'(ctrl) \'down)',
      ]) {
        await p.type(`(guard (e (#t 'rejected)) ${form})`);
        assert.deepEqual(p.rows().slice(-2),['rejected','>'],form);
        assert.equal(p.text.consoleInput.selection,0);
      }
      await p.type('(list (input-event? 1) (input-key-down? \'left) (console-input-mode))');
      assert.deepEqual(p.rows().slice(-2),['(#f #f line)','>']);
    } finally { if('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G2 canonical key projections and exact modifiers distinguish down repeat up and character`, async () => {
    const p = compiled ? workerPrompt() : prompt({init:null});
    try {
      if('settle' in p) await p.settle();
      await p.type('(define general-key #f)');
      const source = '(with-input-events (lambda () (set! general-key (input-read-event)) (let ((repeat (input-read-event)) (up (input-read-event))) (list (input-event? general-key) (console-event? general-key) (eq? (input-event-console-event general-key) (input-event-console-event general-key)) (input-event-key general-key) (input-event-key-char general-key) (input-event-modifiers general-key) (input-event-matches? general-key \'s \'(ctrl shift) \'down) (input-event-matches? general-key \'s \'(shift ctrl) \'down) (input-event-matches? general-key \'s \'(ctrl) \'down) (input-event-key-action repeat) (input-event-key-action up) (< (input-event-sequence general-key) (input-event-sequence repeat) (input-event-sequence up))))))';
      if('press' in p) await p.type(source,false); else await p.type(source);
      assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.pending!==null),true,p.rows().join('\n'));
      if('press' in p) { p.press('S',{code:'KeyS',ctrlKey:true,shiftKey:true}); p.press('S',{code:'KeyS',ctrlKey:true,shiftKey:true,repeat:true}); }
      else { p.key('S',{code:'KeyS',ctrlKey:true,shiftKey:true}); p.key('S',{code:'KeyS',ctrlKey:true,shiftKey:true,repeat:true}); }
      p.release('S',{code:'KeyS'});
      assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.selection===0&&p.text.inputActive),true,p.rows().join('\n'));
      assert.deepEqual(p.rows().slice(-2),['(#t #f #t s #\\S (shift ctrl) #t #t #f repeat up #t)','>']);
      for(const form of [
        '(input-event-matches? general-key \'S \'() \'down)','(input-event-matches? general-key "s" \'() \'down)',
        '(input-event-matches? general-key \'s \'(ctrl ctrl) \'down)','(input-event-matches? general-key \'s \'(super) \'down)',
        '(input-event-matches? general-key \'s \'(ctrl . shift) \'down)','(input-event-matches? general-key \'s \'() \'press)',
      ]) { await p.type(`(guard (e (#t 'rejected)) ${form})`); assert.deepEqual(p.rows().slice(-2),['rejected','>'],form); }
      await p.type('(begin (set-car! (input-event-modifiers general-key) \'bad) (list (input-event-modifiers general-key) (input-event-page-size general-key) (input-event-recovery-keys general-key) (input-key-down? \'s)))');
      assert.deepEqual(p.rows().slice(-2),['((shift ctrl) #f #f #f)','>']);
    } finally {if('close' in p) p.close();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G2 recovery wakes pending read with immutable cleared state and resize projection`, async () => {
    const p = compiled ? workerPrompt() : prompt({init:null});
    try {
      if('settle' in p) await p.settle();
      await p.type('(define general-recovery #f)');
      const source = '(with-input-events \'(resize) (lambda () (set! general-recovery (input-read-event)) (let ((e (input-read-event))) (list (input-event-recovery-reason general-recovery) (input-event-recovery-keys general-recovery) (input-event-recovery-buttons general-recovery) (input-event-recovery-position general-recovery) (input-event-console-event general-recovery) (input-event-matches? general-recovery \'s \'(ctrl) \'down) (input-event-kind e) (input-event-page-size e) (input-event-console-size e) (console-event-size (input-event-console-event e))))))';
      if('press' in p) await p.type(source,false); else await p.type(source);
      assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.pending!==null),true,p.rows().join('\n'));
      if('press' in p) p.press('a'); else p.key('a');
      p.text.consoleInput.blur();
      p.text.layout(pageOf(641,241));
      assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.selection===0&&p.text.inputActive),true,p.rows().join('\n'));
      assert.deepEqual(p.rows().slice(-2),['(blur () () #f #f #f resize (641 241) (80 20) (80 20))','>']);
      await p.type('(list (input-event-modifiers general-recovery) (input-event-key general-recovery) (input-event-recovery-dropped general-recovery))');
      assert.deepEqual(p.rows().slice(-2),['(#f #f 0)','>']);
    } finally {if('close' in p) p.close();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G3 pointer wheel geometry survive pending file and frame replay without second dequeue`, async () => {
    const root=store(),file=addFile(root,'answer');file.data=new TextEncoder().encode('ok\n');
    let started=false,release=()=>{};
    const waiting=new Promise(resolve=>{release=()=>resolve(undefined);}),snapshot=file.getFile.bind(file);
    file.getFile=async()=>{started=true;await waiting;return snapshot();};
    const options={home:new OpfsProvider({root}),init:null},p=compiled?workerPrompt(options):prompt(options);
    try {
      if('settle' in p) await p.settle();
      const source='(with-input-events (lambda () (display "P") (let* ((first (input-read-event)) (answer (call-with-input-file "/home/answer" read-line))) (wait-frame) (let ((second (input-read-event))) (list (input-event-position first) (input-event-wheel-unit second) (input-position->console-cell 8.5 12.5) answer)))))';
      if('press' in p) await p.type(source,false);else await p.type(source);
      assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.pending!==null),true);
      const owner=p.text.consoleInput;
      owner.admitDevice({kind:'pointer',x:8.5,y:12.5,id:1,pointerType:1,action:1,button:0,buttons:0,modifiers:0});
      assert.equal(await waitFor(p.machine,()=>started),true);
      owner.admitDevice({kind:'wheel',x:8.5,y:12.5,dx:1,dy:2,unit:3,modifiers:0});
      release();
      assert.equal(await waitFor(p.machine,()=>owner.selection===0&&p.text.inputActive),true,p.rows().join('\n'));
      assert.deepEqual(p.rows().slice(-2),['P((8.5 12.5) page (1 1) "ok")','>']);
    } finally {release();if('close' in p)p.close();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G2 general event and owned snapshot survive pending file and frame replay once`, async () => {
    const root = store(), file = addFile(root,'answer'); file.data = new TextEncoder().encode('ok\n');
    let started = false, release = () => {};
    const waiting = new Promise(resolve=>{release=()=>resolve(undefined);}), snapshot=file.getFile.bind(file);
    file.getFile=async()=>{started=true;await waiting;return snapshot();};
    const options={home:new OpfsProvider({root}),init:null}, p=compiled?workerPrompt(options):prompt(options);
    try {
      if('settle' in p) await p.settle();
      const source='(with-input-events (lambda () (display "P") (let* ((first (input-read-event)) (answer (call-with-input-file "/home/answer" read-line))) (wait-frame) (let ((second (input-read-event))) (list (input-event-key first) (input-event-key second) answer)))))';
      if('press' in p) await p.type(source,false); else await p.type(source);
      assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.pending!==null),true,p.rows().join('\n'));
      if('press' in p) p.press('a'); else p.key('a');
      assert.equal(await waitFor(p.machine,()=>started),true);
      if('press' in p) p.press('b'); else p.key('b');
      release();
      assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.selection===0&&p.text.inputActive),true,p.rows().join('\n'));
      assert.deepEqual(p.rows().slice(-2),['P(a b "ok")','>']);
    } finally {release();if('close' in p)p.close();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G2 capability reads polls and restoration report drawing errors without leaking selection`, async () => {
    const p=compiled?workerPrompt():prompt({init:null});
    try {
      if('settle' in p)await p.settle();
      Object.defineProperty(p.text,'setConsoleCell',{value:undefined,configurable:true});
      for(const form of [
        '(begin (set-console-cell! 0 15 88) (with-input-events (lambda () 1)))',
        '(with-input-events (lambda () (set-console-cell! 0 15 88) (input-read-event 0)))',
        '(with-input-events (lambda () (set-console-cell! 0 15 88)))',
      ]) {
        await p.type(`(guard (e (#t 'rejected)) ${form})`);
        assert.deepEqual(p.rows().slice(-2),['rejected','>'],p.rows().join('\n'));
        assert.equal(p.text.consoleInput.selection,0,'cleanup must restore despite delivery refusal');
      }
    } finally {Reflect.deleteProperty(p.text,'setConsoleCell');if('close' in p)p.close();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: G2 canonical decoder rejects malformed versions lengths reserved fields masks and future payloads`, async () => {
    const p=compiled?workerPrompt():prompt({init:null});
    try {
      if('settle' in p)await p.settle();
      const key=encodeInputEvent({kind:'key',epoch:18446744073709551615n,sequence:18446744073709551614n,
        console:{kind:'key',key:97,action:1,char:65,modifiers:1,cols:0,rows:0},width:0,height:0,cols:0,rows:0});
      await p.type(`(let ((e (%input-decode #(${[...key].join(' ')})))) (list (input-event-key e) (input-event-epoch e) (input-event-sequence e)))`);
      assert.deepEqual(p.rows().slice(-2),['(a 18446744073709551615 18446744073709551614)','>']);
      for(const offset of [0,2,4,8,12,32,40,48,52,60]) {
        const corrupt=key.slice();corrupt[offset]=255;
        await p.type(`(guard (e (#t 'rejected)) (%input-decode #(${[...corrupt].join(' ')})))`);
        assert.deepEqual(p.rows().slice(-2),['rejected','>'],String(offset));
      }
      const recovery=encodeInputEvent({kind:'recovery',epoch:1n,sequence:1n,reason:2,dropped:1n,keys:[],
        width:0,height:0,cols:0,rows:0});
      for(const offset of [32,36,48,88,92,96,104]) {
        const corrupt=recovery.slice();corrupt[offset]=255;
        await p.type(`(guard (e (#t 'rejected)) (%input-decode #(${[...corrupt].join(' ')})))`);
        assert.deepEqual(p.rows().slice(-2),['rejected','>'],String(offset));
      }
    } finally {if('close' in p)p.close();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: raw console scopes validate arguments, nest and restore after errors`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type('(console-input-mode)');
      assert.deepEqual(p.rows().slice(-2), ['line', '>']);
      await p.type('(with-console-input-mode \'raw (lambda () (list (console-input-mode) (console-read-event 0) (console-key-down? \'left) (with-console-input-mode \'line console-input-mode) (console-input-mode))))');
      assert.deepEqual(p.rows().slice(-2), ['(raw #f #f line raw)', '>']);
      await p.type('(guard (e (#t \'caught)) (with-console-input-mode \'raw (lambda () (error "stop"))))');
      assert.deepEqual(p.rows().slice(-2), ['caught', '>']);
      for (const form of [
        '(with-console-input-mode \'other (lambda () 1))', '(with-console-input-mode "raw" (lambda () 1))',
        '(with-console-input-mode \'raw 1)', '(console-read-event -1)', '(console-read-event 1.0)',
        '(console-read-event 2147483648)', '(console-read-event 0)', '(console-key-down? "left")',
        '(console-key-down? \'constructor)', '(console-event-kind 1)',
        '(with-console-input-mode \'raw read-line)',
        '(with-console-input-mode \'raw (lambda () (call-with-input-file "/dev/tty" read-line)))',
      ]) {
        await p.type(`(guard (e (#t 'rejected)) ${form})`);
        assert.deepEqual(p.rows().slice(-2), ['rejected', '>']);
      }
      await p.type('(console-input-mode)');
      assert.deepEqual(p.rows().slice(-2), ['line', '>']);
      await p.type('(with-console-input-mode \'raw (lambda () (console-read-event 5)))');
      assert.equal(await waitFor(p.machine, () => p.text.consoleInput.mode === 'line' && p.text.inputActive), true);
      assert.deepEqual(p.rows().slice(-2), ['#f', '>']);
    } finally { if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: raw console events are canonical records with immutable accessor lists and held keys`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type('(define saved-event #f)');
      const source = '(with-console-input-mode \'raw (lambda () (set! saved-event (console-read-event)) (list (console-event? saved-event) (console-event-kind saved-event) (console-event-key saved-event) (console-event-action saved-event) (console-event-char saved-event) (console-event-modifiers saved-event) (console-event-size saved-event) (console-key-down? \'a))))';
      if ('press' in p) await p.type(source, false); else await p.type(source);
      assert.equal(await waitFor(p.machine, () => p.text.consoleInput.pending !== null), true, p.rows().join('\n'));
      assert.equal(p.text.inputActive, false);
      if ('press' in p) p.press('A', { code: 'KeyA', shiftKey: true }); else p.key('A', { code: 'KeyA', shiftKey: true });
      assert.equal(await waitFor(p.machine, () => p.text.consoleInput.mode === 'line' && p.text.inputActive), true, p.rows().join('\n'));
      assert.deepEqual(p.rows().slice(-2), ['(#t key a down #\\A (shift) #f #t)', '>']);
      p.release('A', { code: 'KeyA' });
      await p.type('(begin (set-car! (console-event-modifiers saved-event) \'bad) (list (console-event-modifiers saved-event) (console-key-down? \'a)))');
      assert.deepEqual(p.rows().slice(-2), ['((shift) #f)', '>']);
      await p.type('(define console-event? (lambda (x) #f))');
      await p.type('(console-event-kind saved-event)');
      assert.deepEqual(p.rows().slice(-2), ['key', '>']);
    } finally { if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: raw console down/repeat/up and resize events do not enter line input`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      const source = '(with-console-input-mode \'raw (lambda () (list (console-event-action (console-read-event)) (console-event-action (console-read-event)) (console-event-action (console-read-event)))))';
      if ('press' in p) await p.type(source, false); else await p.type(source);
      assert.equal(await waitFor(p.machine, () => p.text.consoleInput.pending !== null), true, p.rows().join('\n'));
      if ('press' in p) { p.press('a'); p.press('a', { repeat: true }); } else { p.key('a'); p.key('a', { repeat: true }); }
      p.release('a');
      assert.equal(await waitFor(p.machine, () => p.text.consoleInput.mode === 'line' && p.text.inputActive), true, p.rows().join('\n'));
      assert.deepEqual(p.rows().slice(-2), ['(down repeat up)', '>']);
      const resize = '(with-console-input-mode \'raw (lambda () (let ((e (console-read-event))) (list (console-event-kind e) (console-event-key e) (console-event-char e) (console-event-modifiers e) (console-event-size e)))))';
      if ('press' in p) await p.type(resize, false); else await p.type(resize);
      assert.equal(await waitFor(p.machine, () => p.text.consoleInput.pending !== null), true);
      p.text.layout(pageOf(40 * 8, 10 * 12));
      assert.equal(await waitFor(p.machine, () => p.text.consoleInput.mode === 'line' && p.text.inputActive), true);
      assert.deepEqual(p.rows().slice(-2), ['(resize #f #f () (40 10))', '>']);
    } finally { if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: raw console scopes can temporarily ask the shared editor for a line`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      const source = '(with-console-input-mode \'raw (lambda () (let ((line (with-console-input-mode \'line read-line))) (list line (console-input-mode) (console-read-event 0)))))';
      if ('press' in p) await p.type(source, false); else await p.type(source);
      assert.equal(await waitFor(p.machine, () => p.text.inputActive && p.text.consoleInput.mode === 'line'), true);
      await p.type('hello');
      assert.equal(await waitFor(p.machine, () => p.text.inputActive && p.rows().at(-1) === '>'), true);
      assert.deepEqual(p.rows().slice(-2), ['("hello" raw #f)', '>'], p.rows().join('\n'));
    } finally { if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: raw console events survive pending file input without consuming another event on replay`, async () => {
    const root = store();
    const file = addFile(root, 'answer');
    file.data = new TextEncoder().encode('ok\n');
    let started = false;
    let release = () => {};
    const waiting = new Promise((resolve) => { release = () => resolve(undefined); });
    const snapshot = file.getFile.bind(file);
    file.getFile = async () => { started = true; await waiting; return snapshot(); };
    const options = { home: new OpfsProvider({ root }), init: null };
    const p = compiled ? workerPrompt(options) : prompt(options);
    try {
      if ('settle' in p) await p.settle();
      const source = '(with-console-input-mode \'raw (lambda () (let* ((first (console-read-event)) (answer (call-with-input-file "/home/answer" read-line)) (second (console-read-event 0))) (list (console-event-key first) (console-event-key second) answer))))';
      if ('press' in p) await p.type(source, false); else await p.type(source);
      assert.equal(await waitFor(p.machine, () => p.text.consoleInput.pending !== null), true);
      if ('press' in p) p.press('a'); else p.key('a');
      assert.equal(await waitFor(p.machine, () => started), true);
      if ('press' in p) p.press('b'); else p.key('b');
      release();
      assert.equal(await waitFor(p.machine, () => p.text.consoleInput.mode === 'line' && p.text.inputActive), true);
      assert.deepEqual(p.rows().slice(-2), ['(a b "ok")', '>']);
    } finally { release(); if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: console batching flushes output, reports refused batches once and retains last results`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type('(begin (clear) (display "kept") (newline))');
      Object.defineProperty(p.text, 'setConsoleCell', { value: undefined, configurable: true });
      await p.type('(guard (e (#t \'rejected)) (begin (set-console-colors! color:red color:blue) (set-console-cell! 0 15 88) (console-flush)))');
      assert.deepEqual(p.rows().slice(-2), ['rejected', '>']);
      assert.deepEqual(p.text.color, palette.lightGray, 'the valid prefix of a refused batch was not applied');
      assert.equal(p.text.cell(0, 15), ' ');
      await p.type('(guard (e (#t \'rejected)) (begin (set-console-cell! 0 15 88) (console-size)))');
      assert.deepEqual(p.rows().slice(-2), ['rejected', '>'], 'a query is a delivery/error barrier');
      await p.type('(guard (e (#t \'rejected)) (begin (set-console-cell! 0 15 88) (read-line)))');
      assert.deepEqual(p.rows().slice(-2), ['rejected', '>'], 'a program input wait refuses the batch before opening an editor');
      await p.type('(guard (e (#t \'full)) (let loop ((n 0)) (if (< n 100) (begin (set-console-cell! 0 15 88) (loop (+ n 1))))))');
      assert.deepEqual(p.rows().slice(-2), ['full', '>'], 'batch-buffer exhaustion is a delivery/error barrier');
      await p.type('(begin (console-flush) \'ok)');
      assert.deepEqual(p.rows().slice(-2), ['ok', '>']);
      Reflect.deleteProperty(p.text, 'setConsoleCell');
      await p.type('(begin (clear) (set-console-colors! color:red color:blue) (display "R") (set-console-colors! color:green color:white) (display "G") (console-flush) (newline))');
      assert.deepEqual(p.rows(), ['RG', '>']);
      assert.deepEqual(p.text.getCellColor(0, 0), { fg: palette.red, bg: palette.blue });
      assert.deepEqual(p.text.getCellColor(1, 0), { fg: palette.green, bg: palette.white });
      await p.type('7');
      Object.defineProperty(p.text, 'setConsoleCell', { value: undefined, configurable: true });
      await p.type('(begin (set-console-cell! 0 15 88) 42)');
      assert.ok(p.rows().join('\n').includes('console-flush:'), 'datum completion reported the refused batch');
      Reflect.deleteProperty(p.text, 'setConsoleCell');
      if ('press' in p) await p.type('abort');
      await p.type('_');
      assert.deepEqual(p.rows().slice(-2), ['7', '>'], 'a failed delivery did not print or save the candidate result');
      await p.type('(begin (clear) (set-console-cell! 0 15 88) (console-flush))');
      assert.equal(p.text.cell(0, 15), 'X');
    } finally {
      Reflect.deleteProperty(p.text, 'setConsoleCell');
      if ('close' in p) p.close();
    }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: live terminal ports write immediately and console-control shares ordered presentation`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type('(define tty-out (open-output-file "/dev/tty"))');
      await p.type('(begin (clear) (display "A" tty-out) (console-control tty-out \'set-colors color:red color:blue) (write-string "B" tty-out) (display "C") (console-control tty-out \'write-at 5 4 "D" color:green color:white) (list (console-control tty-out \'get-position) (console-control tty-out \'get-size) (car (console-control tty-out \'get-cell 5 4))))');
      assert.equal(p.rows()[0], 'ABC((3 0) (80 20) 68)');
      assert.equal(p.text.cell(5, 4), 'D');
      assert.deepEqual(p.text.getCellColor(0, 0), { fg: palette.lightGray, bg: null });
      assert.deepEqual(p.text.getCellColor(1, 0), { fg: palette.red, bg: palette.blue });
      assert.deepEqual(p.text.getCellColor(2, 0), { fg: palette.red, bg: palette.blue });
      await p.type('(begin (clear) (display (string (integer->char 233) (integer->char 128512)) tty-out) (console-control tty-out \'get-position))');
      assert.equal(p.text.cell(0, 0).charCodeAt(0), 233);
      assert.equal(p.text.cell(1, 0), '?');
      await p.type('(define console-size (lambda () \'wrong))');
      await p.type('(console-control tty-out \'get-size)');
      assert.deepEqual(p.rows().slice(-2), ['(80 20)', '>'], 'dispatch retains its own builtin procedures');
      await p.type('(close-output-port tty-out)');
      await p.type('(begin (clear) (guard (e (#t \'closed)) (display "bad" tty-out)))');
      assert.deepEqual(p.rows(), ['closed', '>']);
      await p.type('(guard (e (#t \'closed)) (console-control tty-out \'clear))');
      assert.deepEqual(p.rows().slice(-2), ['closed', '>']);
      await p.type('(begin (clear) (define tty-read (open-input-file "/dev/console")) (console-control tty-read \'get-size))');
      assert.equal(p.rows()[0], '(80 20)');
      await p.type('(guard (e (#t \'mode)) (console-control tty-read \'clear))');
      assert.deepEqual(p.rows().slice(-2), ['mode', '>']);
      await p.type('(close-input-port tty-read)');
      await p.type('(define tty-out (open-output-file "/dev/tty"))');
      for (const form of [
        '(console-control tty-out \'unknown)', '(console-control tty-out "clear")',
        '(console-control tty-out \'set-position 1)', '(console-control tty-out \'clear 1)',
        '(console-control tty-out \'write-at 0 0 "bad\\nline")',
        '(console-control (open-output-string) \'clear)',
        '(call-with-output-file "/home/plain" (lambda (p) (console-control p \'clear)))',
      ]) {
        await p.type(`(guard (e (#t 'rejected)) ${form})`);
        assert.deepEqual(p.rows().slice(-2), ['rejected', '>']);
      }
      await p.type('(begin (clear) (with-output-to-file "/dev/tty" (lambda () (display "redirected"))) (close-output-port tty-out) (display " default") (newline))');
      assert.deepEqual(p.rows(), ['redirected default', '>']);
    } finally {
      if ('close' in p) p.close();
    }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: live terminal ports read accepted lines and preserve buffered characters`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type('(define tty-in (open-input-file "/dev/tty"))');
      const source = '(list (read-line tty-in) (read-line tty-in))';
      if ('press' in p) await p.type(source, false); else await p.type(source);
      assert.equal(await waitFor(p.machine, () => p.text.inputActive), true);
      if ('press' in p) await p.type('ada', false); else await p.type('ada');
      assert.equal(await waitFor(p.machine, () => p.text.inputActive), true);
      await p.type('bob');
      assert.equal(await waitFor(p.machine, () => p.rows().at(-1) === '>'), true);
      assert.deepEqual(p.rows().slice(-2), ['("ada" "bob")', '>']);
      if ('press' in p) await p.type('(read-char tty-in)', false); else await p.type('(read-char tty-in)');
      assert.equal(await waitFor(p.machine, () => p.text.inputActive), true);
      await p.type('xy');
      assert.equal(await waitFor(p.machine, () => p.rows().at(-1) === '>'), true);
      assert.deepEqual(p.rows().slice(-2), ['#\\x', '>']);
      await p.type('(list (char-ready? tty-in) (peek-char tty-in) (read-char tty-in) (read-char tty-in) (char-ready? tty-in))');
      assert.deepEqual(p.rows().slice(-2), ['(#t #\\y #\\y #\\newline #f)', '>']);
      await p.type('(close-input-port tty-in)');
      await p.type('(guard (e (#t \'closed)) (read-line tty-in))');
      assert.deepEqual(p.rows().slice(-2), ['closed', '>']);
      if ('press' in p) await p.type('(call-with-input-file "/dev/tty" read)', false);
      else await p.type('(call-with-input-file "/dev/tty" read)');
      assert.equal(await waitFor(p.machine, () => p.text.inputActive), true);
      if ('press' in p) await p.type('(1', false); else await p.type('(1');
      assert.equal(await waitFor(p.machine, () => p.text.inputActive), true);
      await p.type('2)');
      assert.equal(await waitFor(p.machine, () => p.rows().at(-1) === '>'), true);
      assert.deepEqual(p.rows().slice(-2), ['(1 2)', '>']);
    } finally {
      if ('close' in p) p.close();
    }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: live duplex terminal ports close on error without closing the default console`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type('(define held-terminal #f)');
      await p.type('(guard (e (#t \'caught)) (call-with-input-output-file "/dev/console" (lambda (p) (set! held-terminal p) (console-control p \'clear) (write-string "live" p) (error "stop"))))');
      assert.equal(p.rows()[0], 'livecaught');
      await p.type('(guard (e (#t \'closed)) (console-control held-terminal \'get-size))');
      assert.deepEqual(p.rows().slice(-2), ['closed', '>']);
      await p.type('(begin (clear) (display "still here") (newline))');
      assert.deepEqual(p.rows(), ['still here', '>']);
    } finally {
      if ('close' in p) p.close();
    }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: live terminal ports keep writes and closed state through pending file replay`, async () => {
    const root = store();
    const file = addFile(root, 'answer');
    file.data = new TextEncoder().encode('ok\n');
    let started = false;
    let release = () => {};
    const waiting = new Promise((resolve) => { release = () => resolve(undefined); });
    const snapshot = file.getFile.bind(file);
    file.getFile = async () => { started = true; await waiting; return snapshot(); };
    const options = { home: new OpfsProvider({ root }), init: null };
    const p = compiled ? workerPrompt(options) : prompt(options);
    try {
      if ('settle' in p) await p.settle();
      await p.type('(define tty-out (open-output-file "/dev/tty"))');
      const source = '(begin (clear) (display "A") (display "B" tty-out) (console-control tty-out \'write-at 0 4 "D") (close-output-port tty-out) (define answer (call-with-input-file "/home/answer" read-line)) (if #f #f))';
      if ('press' in p) await p.type(source, false); else await p.type(source);
      assert.equal(await waitFor(p.machine, () => started), true);
      assert.equal(p.rows()[0], 'AB');
      release();
      assert.equal(await waitFor(p.machine, () => p.text.inputActive && p.text.typing === ''), true);
      assert.equal(p.rows()[0], 'AB>');
      assert.equal(p.text.cell(0, 4), 'D');
      await p.type('(begin (clear) (list answer (guard (e (#t \'closed)) (console-control tty-out \'clear))))');
      assert.deepEqual(p.rows(), ['("ok" closed)', '>']);
    } finally {
      release();
      if ('close' in p) p.close();
    }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: console state queries and setters are ordered and use standard colors`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type('(console-size)');
      assert.deepEqual(p.rows().slice(-2), ['(80 20)', '>']);
      await p.type('(begin (clear) (set-console-position! 5 3) (console-position))');
      assert.equal(p.text.cell(5, 3), '(');
      assert.equal(p.rows().at(-2), '     (5 3)');
      await p.type('(begin (set-console-position! -1 999) (console-position))');
      assert.ok(p.rows().join('\n').includes('(0 19)'), p.rows().join('\n'));
      await p.type('(begin (clear) (set-console-colors! color:red (color 0 0 255 128)) (display "R") (let ((c (console-colors))) (list (color? (car c)) (color=? (car c) color:red) (color=? (cadr c) (color 0 0 255 128)))))');
      assert.equal(p.text.cell(0, 0), 'R');
      assert.deepEqual(p.text.getCellColor(0, 0), { fg: palette.red, bg: rgba(0, 0, 255, 128) });
      assert.equal(p.rows()[0], 'R(#t #t #t)');
      await p.type('(begin (set-console-colors! color:green (color 9 8 7 0)) (color=? (cadr (console-colors)) (color 9 8 7 0)))');
      assert.deepEqual(p.rows().slice(-2), ['#t', '>'], 'transparent backgrounds preserve their selected RGB');
      await p.type('(begin (set-console-inverse! #t) (set-console-cursor-visible! #t) (set-console-cursor-blink! #f) (list (console-inverse?) (console-cursor-visible?) (console-cursor-blink?)))');
      assert.deepEqual(p.rows().slice(-2), ['(#t #t #f)', '>']);
      await p.type('(begin (clear) (set-console-colors! color:red color:blue) (set-console-inverse! #t) (display "I") (set-console-inverse! #f) (display "N") (newline))');
      assert.deepEqual(p.rows(), ['IN', '>']);
      assert.deepEqual(p.text.getCellColor(0, 0), { fg: palette.blue, bg: palette.red });
      assert.deepEqual(p.text.getCellColor(1, 0), { fg: palette.red, bg: palette.blue });
      await p.type("(begin (hash-table-set! *env* 'tab-width 4) (console-tab-width))");
      assert.deepEqual(p.rows().slice(-2), ['4', '>']);
      for (const form of [
        '(set-console-position! 1.0 2)', '(set-console-position! 2147483648 0)',
        '(set-console-colors! color:green #f)', '(set-console-inverse! 1)',
        "(set-console-cursor-visible! 'yes)", '(set-console-cursor-blink! "no")',
      ]) {
        await p.type(`(guard (e (#t 'rejected)) ${form})`);
        assert.deepEqual(p.rows().slice(-2), ['rejected', '>']);
      }
      assert.deepEqual(p.text.color, palette.red);
      assert.deepEqual(p.text.backgroundColor, palette.blue);
      await p.type('(define color? (lambda (x) #f)) (define color-red (lambda (x) 999))');
      await p.type('(color=? (car (console-colors)) color:red)');
      assert.deepEqual(p.rows().slice(-2), ['#t', '>'], 'host colors do not depend on redefined public helpers');
    } finally {
      if ('close' in p) p.close();
    }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: reserved console header scopes restore cells on return and unwind`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type('(begin (clear) (console-write-at! 0 0 "ORIGINAL") (define answer (with-console-reserved-top 3 (lambda () (console-write-at! 0 0 "PANEL") (console-flush) (display "body") (console-scroll! 1) (unless (= (console-reserved-top) 3) (error "header lost")) 42))) (list answer (console-reserved-top) (car (console-cell 0 0))))');
      assert.ok(p.rows().some(row => row.includes('(42 0 79)')), p.rows().join('\n'));
      assert.equal(p.text.cell(0, 0), 'O');
      await p.type('(begin (guard (e (#t #f)) (with-console-reserved-top 3 (lambda () (console-write-at! 0 0 "BAD") (error "unwind")))) (list (console-reserved-top) (car (console-cell 0 0))))');
      assert.ok(p.rows().some(row => row.includes('(0 79)')), p.rows().join('\n'));
      for (const form of [
        '(console-reserve-top! 0)', '(console-reserve-top! 65)', '(console-reserve-top! 1.0)',
        '(console-release-top! 0)', '(console-release-top! 999999)', '(with-console-reserved-top 2 42)',
      ]) {
        await p.type(`(guard (e (#t 'rejected)) ${form})`);
        assert.deepEqual(p.rows().slice(-2), ['rejected', '>']);
      }
      assert.equal(p.text.consoleReservedTop, 0);
    } finally { if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: application screen scopes restore on return and unwind`, async () => {
    const p=compiled?workerPrompt():prompt({init:null});
    try {
      if('settle' in p) await p.settle();
      await p.type('(begin (clear) (console-write-at! 0 0 "ORIGINAL") (set-console-position! 0 8) (define answer (with-console-screen (lambda () (clear) (display "APP") (set-console-inverse! #t) 42))) (list answer (car (console-cell 0 0)) (console-inverse?)))');
      assert.ok(p.rows().some(row=>row.includes('(42 79 #f)')),p.rows().join('\n'));
      assert.equal(p.text.consoleScreenActive,false);
      await p.type('(begin (guard (e (#t #f)) (with-console-screen (lambda () (clear) (error "unwind")))) (list (car (console-cell 0 0)) (console-inverse?)))');
      assert.ok(p.rows().some(row=>row.includes('(79 #f)')),p.rows().join('\n'));
      assert.equal(p.text.consoleScreenActive,false);
    } finally {if('close' in p) p.close();}
  });

  await check(`${compiled ? 'compiled' : 'reference'}: console drawing clips text, preserves the caret and queries literal cells`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type('(begin (clear) (set-console-position! 2 1) (set-console-colors! color:red color:blue) (console-write-at! 5 4 "hello") (console-write-at! -2 5 "ABCD") (console-write-at! 79 6 "XY") (list (console-position) (car (console-cell 5 4)) (car (console-cell 0 5)) (console-cell -1 0)))');
      assert.equal(p.rows()[1], '  ((2 1) 104 67 #f)');
      assert.equal(p.text.cell(5, 4), 'h');
      assert.equal(p.text.cell(0, 5), 'C');
      assert.equal(p.text.cell(1, 5), 'D');
      assert.equal(p.text.cell(79, 6), 'X');
      assert.equal(p.text.cell(0, 7), ' ');
      await p.type('(begin (set-console-inverse! #t) (console-write-at! 4 8 "I" color:green color:white) (set-console-cell! 5 8 9 color:red (color 9 8 7 0)) (list (color=? (cadr (console-cell 4 8)) color:white) (color=? (caddr (console-cell 4 8)) color:green) (car (console-cell 5 8)) (color=? (cadr (console-cell 5 8)) color:red) (color=? (caddr (console-cell 5 8)) (color 9 8 7 0)) (color=? (car (console-colors)) color:red)))');
      assert.equal(p.rows().find((row) => row.includes('(#t #t 9 #t #t #t)'))?.trim(), '(#t #t 9 #t #t #t)');
      await p.type('(begin (set-console-inverse! #f) (console-write-at! 10 9 "F" color:green) (list (color=? (cadr (console-cell 10 9)) color:green) (color=? (caddr (console-cell 10 9)) color:blue)))');
      assert.ok(p.rows().some((row) => row === '(#t #t)'));
      for (const form of [
        '(console-write-at! 0 0 "good\\nbad")', '(console-write-at! 0 0 "good\\rbad")',
        '(console-write-at! 0 0 (string-append (make-string 10000 #\\x) "\\n"))',
        '(console-write-at! 0 0 42)', '(console-write-at! 0 0 "bad" color:green #f)',
        '(set-console-cell! 0 0 256)', '(set-console-cell! 0 0 1.0)',
        '(set-console-cell! 0 0 9 #f)', '(console-cell 2147483648 0)',
        '(console-clear-region! 0 0 -1 1)', '(console-clear-region! 0 0 2147483648 1)',
        '(console-scroll! 1.0)',
      ]) {
        await p.type(`(guard (e (#t 'rejected)) ${form})`);
        assert.deepEqual(p.rows().slice(-2), ['rejected', '>']);
      }
      await p.type('(begin (clear) (set-console-position! 3 2) (console-write-at! 10 5 "untouched") (list (car (console-cell 10 5)) (console-position)))');
      assert.equal(p.rows()[2], '   (117 (3 2))');
    } finally {
      if ('close' in p) p.close();
    }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: console drawing expands tabs, clips long strings and orders regions and scrolling`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type('(begin (clear) (hash-table-set! *env* \'tab-width 4) (console-write-at! -2 4 "A\\tB") (console-write-at! 3 5 "A\\tB") (console-write-at! 5 6 (string-append "Z" (make-string 20000 #\\x) "end")) (console-write-at! 0 7 (string (integer->char 955))) (list (car (console-cell 0 4)) (car (console-cell 4 5)) (car (console-cell 8 5)) (car (console-cell 79 6)) (car (console-cell 0 7))))');
      assert.equal(p.rows()[0], '(66 32 66 120 63)');
      await p.type('(begin (clear) (hash-table-set! *env* \'tab-width 4294967296) (console-write-at! 1 4 "A\\tB") (list (console-tab-width) (car (console-cell 1 4)) (car (console-cell 79 4))))');
      assert.equal(p.rows()[0], '(1073741823 65 32)', 'reports the VM environment bridge\'s effective interval');
      await p.type('(begin (clear) (hash-table-set! *env* \'tab-width 9007199254740991) (console-write-at! -2 4 "A\\tB") (console-write-at! 1 5 "A\\tB") (list (console-tab-width) (car (console-cell 0 4)) (car (console-cell 1 5)) (car (console-cell 79 5))))');
      assert.equal(p.rows()[0], '(1073741823 66 65 32)', 'large settings retain correct absolute stops without off-screen allocation');
      await p.type('(begin (clear) (console-write-at! 0 3 "AAAA") (console-write-at! 0 4 "BBBB") (console-write-at! 0 5 "CCCC") (set-console-position! 3 8) (console-clear-region! -1 3 3 1) (console-clear-region! 0 4 0 1) (console-scroll! 2) (list (car (console-cell 0 1)) (car (console-cell 2 1)) (car (console-cell 0 2)) (console-position)))');
      assert.equal(p.rows()[6], '   (32 65 66 (3 6))');
      await p.type('(begin (clear) (console-write-at! 0 3 "ABC") (set-console-position! 3 1) (console-scroll! -2) (list (car (console-cell 0 5)) (console-position)))');
      assert.equal(p.rows()[3], '   (65 (3 3))');
      await p.type('(begin (set-console-position! 3 5) (console-scroll! 2147483647) (console-position))');
      assert.equal(p.rows()[0], '   (3 0)');
      p.text.layout(pageOf(1200 * 8, 10 * 12));
      assert.equal(await waitFor(p.machine, () => p.text.inputActive), true);
      await p.type('(begin (clear) (console-write-at! -2 4 (make-string 3000 #\\X)) (list (car (console-cell 0 4)) (car (console-cell 1024 4)) (car (console-cell 1199 4)) (car (console-cell 0 5)) (console-position)))');
      assert.equal(p.rows()[0], '(88 88 88 32 (0 0))', 'long visible runs cross bounded packets without wrapping');
    } finally {
      if ('close' in p) p.close();
    }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: console drawing is not repeated when later file input waits`, async () => {
    const root = store();
    const file = addFile(root, 'answer');
    file.data = new TextEncoder().encode('answer\n');
    let started = false;
    let release = () => {};
    const waiting = new Promise((resolve) => { release = () => resolve(undefined); });
    const snapshot = file.getFile.bind(file);
    file.getFile = async () => { started = true; await waiting; return snapshot(); };
    const options = { home: new OpfsProvider({ root }), init: null };
    const p = compiled ? workerPrompt(options) : prompt(options);
    try {
      if ('settle' in p) await p.settle();
      const source = '(begin (clear) (display "P") (console-write-at! 0 4 "D") (console-scroll! 1) (define drawn-glyph (car (console-cell 0 3))) (define drawing-answer (call-with-input-file "/home/answer" read-line)) (if #f #f))';
      if ('press' in p) await p.type(source, false);
      else await p.type(source);
      assert.equal(await waitFor(p.machine, () => started), true);
      assert.equal(p.text.cell(0, 3), 'D');
      release();
      assert.equal(await waitFor(p.machine, () => p.text.inputActive && p.text.typing === ''), true);
      assert.equal(p.text.cell(0, 3), 'D', 'scroll was applied exactly once');
      assert.equal(p.text.cell(0, 2), ' ');
      assert.ok(!p.rows().join('\n').includes('P'), 'already-delivered stream output is not resurrected');
      await p.type('(list drawn-glyph drawing-answer)');
      assert.deepEqual(p.rows().slice(0, 3).at(1), '(68 "answer")');
    } finally {
      release();
      if ('close' in p) p.close();
    }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: with-console-state restores presentation but retains drawn text and return values`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type('(begin (clear) (set-console-position! 2 1) (set-console-colors! color:red color:blue) (set-console-inverse! #f) (set-console-cursor-visible! #f) (set-console-cursor-blink! #t) (let ((r (with-console-state (lambda () (set-console-position! 7 4) (set-console-colors! color:green color:transparent) (set-console-inverse! #t) (set-console-cursor-visible! #t) (set-console-cursor-blink! #f) (display "S") 42)))) (list r (console-position) (console-inverse?) (console-cursor-visible?) (console-cursor-blink?) (color=? (car (console-colors)) color:red) (color=? (cadr (console-colors)) color:blue))))');
      assert.equal(p.text.cell(7, 4), 'S', 'restoration does not erase the thunk\'s drawing');
      assert.equal(p.rows()[1], '  (42 (2 1) #f #f #t #t #t)');
      assert.deepEqual(p.text.color, palette.red);
      assert.deepEqual(p.text.backgroundColor, palette.blue);
      await p.type('(begin (clear) (set-console-position! 3 2) (guard (e (#t #f)) (with-console-state (lambda () (set-console-position! 20 10) (set-console-colors! color:green color:white) (set-console-inverse! #t) (error "stop")))) (list (console-position) (console-inverse?) (color=? (car (console-colors)) color:red)))');
      assert.equal(p.rows()[2], '   ((3 2) #f #t)', 'unwinding restores state before the outer handler continues');
      await p.type('(begin (clear) (define nested-position #f) (set-console-position! 1 1) (with-console-state (lambda () (set-console-position! 2 2) (with-console-state (lambda () (set-console-position! 3 3) 0)) (set! nested-position (console-position)))) (list nested-position (console-position)))');
      assert.equal(p.rows()[1], ' ((2 2) (1 1))', 'nested scopes restore their own state');
      await p.type('(begin (clear) (define captured (with-output-to-string (lambda () (display "file") (set-console-position! 4 2)))) (list captured (console-position)))');
      assert.equal(p.rows()[2], '    ("file" (4 2))', 'console operations ignore output redirection');
      await p.type('(begin (clear) (with-console-state (lambda () (hash-table-set! *env* \'tab-width 4) 7)) (console-tab-width))');
      assert.deepEqual(p.rows(), ['4', '>'], 'the scope does not roll back the VM environment');
    } finally {
      if ('close' in p) p.close();
    }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: console state survives pending file input and restores against resized geometry`, async () => {
    const root = store();
    const file = addFile(root, 'answer');
    file.data = new TextEncoder().encode('answer\n');
    let release = () => {};
    const waiting = new Promise((resolve) => { release = () => resolve(undefined); });
    const snapshot = file.getFile.bind(file);
    file.getFile = async () => { await waiting; return snapshot(); };
    const options = { home: new OpfsProvider({ root }), init: null };
    const p = compiled ? workerPrompt(options) : prompt(options);
    try {
      if ('settle' in p) await p.settle();
      const source = '(begin (clear) (set-console-position! 70 15) (set-console-colors! color:red color:blue) (define scoped-answer (with-console-state (lambda () (set-console-position! 5 2) (set-console-colors! color:green color:white) (display "S") (call-with-input-file "/home/answer" read-line)))) (define after-scope-position (console-position)) (if #f #f))';
      if ('press' in p) await p.type(source, false);
      else await p.type(source);
      assert.equal(await waitFor(p.machine, () => p.text.color.g === 170 && p.text.color.r === 0), true);
      p.text.layout(pageOf(40 * 8, 10 * 12));
      release();
      assert.equal(await waitFor(p.machine, () => p.text.inputActive && p.text.typing === ''), true);
      assert.deepEqual(p.text.color, palette.red);
      assert.deepEqual(p.text.backgroundColor, palette.blue);
      await p.type('(list scoped-answer after-scope-position)');
      assert.deepEqual(p.rows().slice(-2), ['("answer" (39 9))', '>']);
    } finally {
      release();
      if ('close' in p) p.close();
    }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: clear controls the terminal handle without changing the session`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type('(change-directory "/home")');
      await p.type("(hash-table-set! *env* 'tab-width 4)");
      await p.type('(define (kept) 42)');
      await p.type('(call-with-output-file "/home/kept" (lambda (p) (write-string "yes" p)))');
      await p.type('42');
      const history = p.text.history;
      await p.type('(clear)');
      assert.deepEqual(p.promptRows(), ['[/home]>'], 'only the next directory prompt is left on the cleared screen');
      assert.equal(p.text.column, 9);
      assert.equal(p.text.row, 0);
      assert.equal(p.text.tabWidth, 4);
      assert.deepEqual(p.text.history.slice(0, history.length), history);
      await p.type('_');
      assert.deepEqual(p.rows().slice(-2), ['42', '>'], 'clear answers no value and preserves the previous result');
      await p.type('(list (kept) (current-directory) (file-exists? "/home/kept"))');
      assert.deepEqual(p.rows().slice(-2), ['(42 "/home" #t)', '>']);
      await p.type('(display "old") (clear) (display "new") (newline)');
      assert.deepEqual(p.rows(), ['new', '>'], 'buffered earlier output cannot reappear after clearing');
      await p.type('(display "old") (console-clear!) (display "new") (newline)');
      assert.deepEqual(p.rows(), ['new', '>'], 'the canonical console operation uses the same ordering');
      await p.type('(list (file-exists? "/dev/console-ctl") (file-exists? "/dev/tty-ctl"))');
      assert.deepEqual(p.rows().slice(-2), ['(#f #f)', '>'], 'the sibling control devices are gone');
      await p.type('(with-output-to-string (lambda () (display "inside") (clear) (display "after")))');
      assert.deepEqual(p.rows(), ['"insideafter"', '>'], 'clear is independent of the current output port');
      assert.equal(p.machine.status, 'running');
    } finally {
      if ('close' in p) p.close();
    }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: run-tests/report returns to the prompt after regex checks`, async () => {
    const p = compiled ? workerPrompt({ lib: true }) : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      await p.type("(require 'test) (require 'regex)");
      await p.type('(define-test regex-return (check-true (regexp-matches? (regexp "a+") "aaa")) (check-false (regexp-matches? (regexp "a+") "bbb")))');
      await p.type('(run-tests/report)');
      assert.equal(p.machine.status, 'running');
      assert.ok(p.rows().includes('== RESULT: 2/2 checks passed =='), p.rows().join('\n'));
      assert.deepEqual(p.rows().slice(-2), ['(2 2)', '>']);
      await p.type('(+ 1 2)');
      assert.deepEqual(p.rows().slice(-2), ['3', '>'], 'the next form is read, evaluated and printed');
    } finally {
      if ('close' in p) p.close();
    }
  });

  for (const pass of [true, false]) {
    await check(`${compiled ? 'compiled' : 'reference'}: run-tests deliberately halts after ${pass ? 'passing' : 'failing'} regex checks`, async () => {
      const p = compiled ? workerPrompt({ lib: true }) : prompt({ init: null });
      try {
        if ('settle' in p) await p.settle();
        await p.type("(require 'test) (require 'regex)");
        await p.type(`(define-test regex-exit (check-true (regexp-matches? (regexp "a+") "${pass ? 'aaa' : 'bbb'}")))`);
        await p.type('(run-tests)');
        assert.equal(p.machine.status, 'halted', 'the VM exits rather than hanging after its report');
        assert.equal(p.machine.exitCode, pass ? 0 : 1);
        assert.equal(p.rows().at(-1), `== RESULT: ${pass ? 1 : 0}/1 checks passed ==`);
        assert.equal(p.text.inputActive, false, 'no abandoned editor is left waiting for a line');
      } finally {
        if ('close' in p) p.close();
      }
    });
  }
}

await check('compiled: frame and time clock reads use the page mirror without round trips', async () => {
  /** @type {any[]} */ const messages = [];
  const p = workerPrompt({ observe: (message) => messages.push(message), now: () => 0 });
  try {
    await p.settle();
    messages.length = 0;
    await p.type('(let loop ((n 500) (before (get-internal-real-time))) (if (= n 0) (= before 0) (let ((after (get-internal-real-time))) (if (< after before) #f (loop (- n 1) after)))))');
    assert.deepEqual(p.rows().slice(-2), ['#t', '>']);
    assert.equal(messages.filter((message) => message.type === 'call' && message.number === SYSCALL.real_time).length, 0);
  } finally { p.close(); }
});

await check('compiled: frame and time waits resume after Ctrl+C and restore scoped input on abort', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    await p.type('(with-console-input-mode \'raw (lambda () (console-write-at! 0 15 "A") (wait-frame) (console-write-at! 1 15 "B") (if #f #f)))', false);
    assert.equal(await withoutFrame(() => p.machine.host.waitingForFrame), true, `before interrupt: ${p.rows().join('\n')}`);
    assert.equal(p.machine.interrupt(), true);
    await p.settle();
    assert.equal(p.text.consoleInput.mode, 'line');
    await p.type('continue', false);
    assert.equal(await withoutFrame(() => p.machine.host.waitingForFrame), true, `after continue: ${p.rows().join('\n')}`);
    assert.equal(p.text.consoleInput.mode, 'raw');
    assert.equal(p.text.cell(1, 15), ' ');
    p.machine.tick();
    assert.equal(await withoutFrame(() => p.text.inputActive && p.text.typing === ''), true);
    assert.equal(p.text.cell(1, 15), 'B');
    await p.type('(with-console-input-mode \'raw wait-frame)', false);
    assert.equal(await withoutFrame(() => p.machine.host.waitingForFrame), true);
    assert.equal(p.machine.interrupt(), true);
    await p.settle();
    await p.type('abort');
    assert.equal(p.machine.host.waitingForFrame, false);
    await p.type('(begin (clear) (console-input-mode))');
    assert.deepEqual(p.rows().slice(-2), ['line', '>']);
  } finally { p.close(); }
});

await check('reference: frame and time wait interruption unwinds without replaying output', async () => {
  const p = prompt({ init: null });
  await p.type('7');
  await p.type('(with-console-input-mode \'raw (lambda () (display "R") (wait-frame)))');
  assert.equal(p.machine.host.waitingForFrame, true);
  assert.equal(p.machine.interrupt(), true);
  p.machine.tick();
  assert.equal(p.text.consoleInput.mode, 'line');
  assert.ok(p.rows().some((row) => row === 'Rerror: interrupted'), p.rows().join('\n'));
  await p.type('_');
  assert.deepEqual(p.rows().slice(-2), ['7', '>']);
});

await check('reference: frame and time waits refuse an exhausted replay budget instead of busy-looping', async () => {
  const p = prompt({ init: null });
  await p.type('(guard (e (#t \'bounded)) (let loop ((n 300)) (if (= n 0) (wait-frame) (begin (get-internal-real-time) (loop (- n 1))))))');
  assert.deepEqual(p.rows().slice(-2), ['bounded', '>']);
  assert.equal(p.machine.host.waitingForFrame, false);
  await p.type('(+ 1 2)');
  assert.deepEqual(p.rows().slice(-2), ['3', '>']);
});

await check('compiled: G2 held queries use the existing mirror and exact Ctrl+S has no per-key round trips', async () => {
  /** @type {any[]} */ const messages=[];
  const p=workerPrompt({observe:message=>messages.push(message)});
  try {
    await p.settle();
    await p.type('(with-input-events (lambda () (let ((e (input-read-event))) (let loop ((n 500)) (if (= n 0) (list (input-key-down? \'s) (input-event-matches? e \'s \'(ctrl) \'down) (input-event-matches? e \'s \'(ctrl shift) \'down) (input-read-event 0)) (begin (input-key-down? \'s) (loop (- n 1))))))))',false);
    assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.pending!==null),true);
    messages.length=0; p.press('s',{code:'KeyS',ctrlKey:true});
    assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.selection===0&&p.text.inputActive),true,p.rows().join('\n'));
    assert.deepEqual(p.rows().slice(-2),['(#t #t #f #f)','>']);
    assert.equal(messages.filter(m=>m.type==='call'&&m.number===SYSCALL.control&&m.args[1]===26).length,0);
    assert.equal(messages.filter(m=>m.type==='call'&&m.number===SYSCALL.control&&m.args[1]===30).length,1,'one explicit poll, never competing prefetch');
  } finally {p.close();}
});

await check('compiled: G2 debugger continue restores selected mask with recovery; abort and engine traps restore line', async () => {
  const p=workerPrompt();
  try {
    await p.settle();
    await p.type('(with-input-events \'(resize) (lambda () (let ((e (input-read-event))) (list (input-event-kind e) (input-event-recovery-reason e)))))',false);
    assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.pending!==null),true);
    assert.equal(p.machine.interrupt(),true); await p.settle();
    assert.equal(p.text.consoleInput.selection,0);
    await p.type('continue',false);
    assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.selection===0&&p.text.inputActive),true,p.rows().join('\n'));
    assert.deepEqual(p.rows().slice(-2),['(recovery scope-return)','>']);
    await p.type('(with-input-events \'(resize) (lambda () (input-read-event) (input-read-event)))',false);
    assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.pending!==null),true);
    assert.equal(p.text.consoleInput.mask,18);
    assert.equal(p.machine.interrupt(),true); await p.settle(); await p.type('abort');
    assert.equal(p.text.consoleInput.selection,0); assert.equal(p.text.consoleInput.pending,null);
    await p.type('(%runtime.%stack-mark 1073741823)');
    await p.type('(define (deep-g2 n) (+ 1 (deep-g2 n)))');
    await p.type('(with-input-events (lambda () (deep-g2 0)))');
    assert.ok(p.rows().some(row=>row==='error: stack overflow'),p.rows().join('\n'));
    assert.equal(p.text.consoleInput.selection,0);
    await p.type('(+ 1 2)'); assert.deepEqual(p.rows().slice(-2),['3','>']);
  } finally {p.close();}
});

await check('reference: G2 interruption unwinds pending general scope without a resumable debugger or stale reply', async () => {
  const p=prompt({init:null});
  await p.type('7');
  await p.type('(guard (e (#t \'caught)) (with-input-events (lambda () (display "G") (input-read-event))))');
  assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.pending!==null),true);
  assert.equal(p.machine.interrupt(),true);
  assert.equal(await waitFor(p.machine,()=>p.text.consoleInput.selection===0&&p.text.inputActive),true,p.rows().join('\n'));
  assert.ok(p.rows().some(row=>row==='Gerror: interrupted'),p.rows().join('\n'));
  assert.ok(!p.rows().includes('caught')); await p.type('_'); assert.deepEqual(p.rows().slice(-2),['7','>']);
});

await check('compiled: G2 images preserve canonical wrappers payloads and legacy sharing but no live ownership counters or held state', async () => {
  const home=new MemoryProvider(), first=workerPrompt({home});
  try {
    await first.settle();
    await first.type('(begin (define image-key #f) (define image-console #f) (define image-resize #f) (define image-recovery #f) (define image-sharing #f))');
    await first.type('(with-input-events (lambda () (set! image-key (input-read-event)) (set! image-console (input-event-console-event image-key)) (set! image-resize (input-read-event)) (set! image-recovery (input-read-event)) (set! image-sharing (vector image-key image-key image-console)) (save "/home/g2.wdimg")))',false);
    assert.equal(await waitFor(first.machine,()=>first.text.consoleInput.pending!==null),true);
    first.press('ArrowRight');
    assert.equal(await waitFor(first.machine,()=>first.text.consoleInput.pending!==null),true);
    first.text.layout(pageOf(641,241));
    assert.equal(await waitFor(first.machine,()=>first.text.consoleInput.pending!==null),true);
    first.text.consoleInput.blur();
    assert.equal(await waitFor(first.machine,()=>first.text.consoleInput.selection===0&&first.text.inputActive),true,first.rows().join('\n'));
  } finally {first.close();}
  const next=workerPrompt({home});
  try {
    await next.settle(); await next.type('(restore "/home/g2.wdimg")');
    await next.type('(list (input-event? image-key) (input-event-key image-key) (eq? image-console (input-event-console-event image-key)) (eq? (vector-ref image-sharing 0) (vector-ref image-sharing 1)) (eq? (vector-ref image-sharing 2) image-console) (input-event-page-size image-resize) (input-event-recovery-reason image-recovery) (console-input-mode) (input-key-down? \'right))');
    assert.deepEqual(next.rows().slice(-2),['(#t right #t #t #t (641 241) blur line #f)','>']);
    assert.equal(next.text.consoleInput.general.length,0); assert.equal(next.text.consoleInput.recovery,null);
    assert.equal(next.text.consoleInput.epoch,0n); assert.equal(next.text.consoleInput.sequence,0n);
    await next.type('(begin (set-car! (input-event-page-size image-resize) 9) (input-event-page-size image-resize))');
    assert.deepEqual(next.rows().slice(-2),['(641 241)','>']);
  } finally {next.close();}
});

await check('compiled: G3 images preserve canonical pointer wheel recovery sharing without live mouse ownership', async () => {
  const home=new MemoryProvider(),first=workerPrompt({home});
  try {
    await first.settle();
    const base={epoch:1n,sequence:2n,width:640,height:240,cols:80,rows:20};
    const pointer=encodeInputEvent({...base,kind:'pointer',x:-0.5,y:1.25,id:1,pointerType:1,action:2,button:1,buttons:1,modifiers:1});
    const wheel=encodeInputEvent({...base,kind:'wheel',x:2,y:3,dx:-4,dy:5,unit:3,modifiers:0});
    const recovery=encodeInputEvent({...base,kind:'recovery',reason:1,dropped:256n,buttons:1,position:{x:-0.5,y:1.25}});
    await first.type(`(begin (define saved-pointer (%input-decode #(${[...pointer].join(' ')}))) (define saved-wheel (%input-decode #(${[...wheel].join(' ')}))) (define saved-recovery (%input-decode #(${[...recovery].join(' ')}))) (define saved-pointer-sharing (vector saved-pointer saved-pointer (%input-payload saved-pointer))) (save "/home/g3.wdimg"))`);
  } finally {first.close();}
  const next=workerPrompt({home});
  try {
    await next.settle();await next.type('(restore "/home/g3.wdimg")');
    await next.type('(list (input-event? saved-pointer) (input-event-position saved-pointer) (input-event-pointer-buttons saved-pointer) (input-event-wheel-unit saved-wheel) (input-event-recovery-buttons saved-recovery) (eq? (vector-ref saved-pointer-sharing 0) (vector-ref saved-pointer-sharing 1)) (eq? (vector-ref saved-pointer-sharing 2) (%input-payload saved-pointer)))');
    assert.ok(next.rows().join(' ').includes('(#t (-0.5 1.25) (primary) page (primary) #t #t)'),next.rows().join('\n'));
    const owner=next.text.consoleInput;
    assert.equal(owner.pointer.capture,null);assert.equal(owner.pointer.buttons,0);assert.equal(owner.pointer.position,null);
    assert.equal(owner.selection,0);assert.equal(owner.general.length,0);assert.equal(owner.sequence,0n);
  } finally {next.close();}
});

await check('compiled: G4 replacement images retain canonical payload sharing and u64 revision, not native context', async () => {
  const home=new MemoryProvider(), first=workerPrompt({home});
  try {
    await first.settle();
    await first.type('(begin (define saved-replacement #f) (define saved-replacement-sharing #f))');
    await first.type('(with-input-events \'(text replacement) (lambda () (set-input-text-context! 18446744073709551615 "abc" 1 2) (set! saved-replacement (input-read-event)) (set! saved-replacement-sharing (vector saved-replacement saved-replacement (%input-payload saved-replacement))) (save "/home/g4-replacement.wdimg")))',false);
    assert.equal(await waitFor(first.machine,()=>first.text.consoleInput.pending!==null),true,first.rows().join('\n'));
    const owner=first.text.consoleInput, context=owner.text.context;assert.ok(context);
    owner.replaceText(context,1,2,'😀e\u0301',2);
    assert.equal(await waitFor(first.machine,()=>owner.selection===0&&first.text.inputActive),true,first.rows().join('\n'));
  } finally {first.close();}
  const next=workerPrompt({home});
  try {
    await next.settle();await next.type('(restore "/home/g4-replacement.wdimg")');
    await next.type('(list (input-event? saved-replacement) (input-event-replacement-revision saved-replacement) (input-event-replacement-start saved-replacement) (input-event-replacement-end saved-replacement) (eq? (vector-ref saved-replacement-sharing 0) (vector-ref saved-replacement-sharing 1)) (eq? (vector-ref saved-replacement-sharing 2) (%input-payload saved-replacement)))');
    assert.deepEqual(next.rows().slice(-2),['(#t 18446744073709551615 1 2 #t #t)','>'],next.rows().join('\n'));
    const owner=next.text.consoleInput;
    assert.equal(owner.selection,0);assert.equal(owner.text.context,null);assert.equal(owner.text.proxy,null);
    assert.equal(owner.general.length,0);assert.equal(owner.textSequence,0n);
    await next.type('(begin (string-set! (input-event-replacement-text saved-replacement) 0 #\\x) (map char->integer (string->list (input-event-replacement-text saved-replacement))))');
    assert.deepEqual(next.rows().slice(-2),['(128512 101 769)','>']);
  } finally {next.close();}
});

await check('compiled: G4 images retain canonical text preview edit and sharing but no live input state', async () => {
  const home=new MemoryProvider(), first=workerPrompt({home});
  try {
    await first.settle();
    await first.type('(begin (define saved-text #f) (define saved-draft #f) (define saved-edit #f) (define saved-input-sharing #f))');
    await first.type('(with-input-events \'(text composition edit) (lambda () (set! saved-text (input-read-event)) (set! saved-draft (input-read-event)) (set! saved-edit (input-read-event)) (set! saved-input-sharing (vector saved-text saved-text (%input-payload saved-text))) (save "/home/g4.wdimg")))',false);
    assert.equal(await waitFor(first.machine,()=>first.text.consoleInput.pending!==null),true);
    first.text.consoleInput.commitText('😀e\u0301',3);
    first.text.consoleInput.preview(9007199254740997n,2,'漢');
    first.text.consoleInput.edit(9007199254740998n,9);
    assert.equal(await waitFor(first.machine,()=>first.text.consoleInput.selection===0&&first.text.inputActive),true,first.rows().join('\n'));
  } finally {first.close();}
  const next=workerPrompt({home});
  try {
    await next.settle(); await next.type('(restore "/home/g4.wdimg")');
    await next.type('(list (input-event? saved-text) (map char->integer (string->list (input-event-text saved-text))) (input-event-text-source saved-text) (input-event-composition-id saved-draft) (input-event-edit-action saved-edit) (eq? (vector-ref saved-input-sharing 0) (vector-ref saved-input-sharing 1)) (eq? (vector-ref saved-input-sharing 2) (%input-payload saved-text)))');
    assert.deepEqual(next.rows().slice(-2),['(#t (128512 101 769) paste 9007199254740997 undo #t #t)','>'],next.rows().join('\n'));
    const owner=next.text.consoleInput;
    assert.equal(owner.selection,0); assert.equal(owner.textSequence,0n); assert.equal(owner.text.composing,false);
    assert.equal(owner.general.length,0); assert.equal(owner.text.proxy,null);
    await next.type('(begin (string-set! (input-event-text saved-text) 0 #\\x) (char->integer (string-ref (input-event-text saved-text) 0)))');
    assert.deepEqual(next.rows().slice(-2),['128512','>']);
  } finally {next.close();}
});

await check('compiled: raw console held-key queries use the shared mirror without round trips', async () => {
  /** @type {any[]} */ const messages = [];
  const p = workerPrompt({ observe: (message) => messages.push(message) });
  try {
    await p.settle();
    const source = '(with-console-input-mode \'raw (lambda () (console-read-event) (let loop ((n 500)) (if (= n 0) (list (console-key-down? \'left) (console-read-event 0)) (begin (console-key-down? \'left) (loop (- n 1)))))))';
    await p.type(source, false);
    assert.equal(await waitFor(p.machine, () => p.text.consoleInput.pending !== null), true);
    messages.length = 0;
    p.press('ArrowLeft');
    assert.equal(await waitFor(p.machine, () => p.text.consoleInput.mode === 'line' && p.text.inputActive), true);
    assert.deepEqual(p.rows().slice(-2), ['(#t #f)', '>']);
    assert.equal(messages.filter((message) => message.type === 'call' && message.number === SYSCALL.control && message.args[1] === 26).length, 0);
    p.release('ArrowLeft');
    p.blur();
    await p.type('(console-key-down? \'left)');
    assert.deepEqual(p.rows().slice(-2), ['#f', '>']);
  } finally { p.close(); }
});

await check('compiled: raw console debugger input is scoped to line mode and continue restores raw input', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    await p.type('(with-console-input-mode \'raw console-read-event)', false);
    assert.equal(await waitFor(p.machine, () => p.text.consoleInput.pending !== null), true);
    assert.equal(p.machine.interrupt(), true);
    await p.settle();
    await p.type('(console-input-mode)');
    assert.deepEqual(p.rows().slice(-2), ['line', '1>']);
    await p.type('continue', false);
    assert.equal(await waitFor(p.machine, () => p.text.consoleInput.mode === 'raw' && p.text.consoleInput.pending !== null), true);
    p.press('ArrowLeft');
    assert.equal(await waitFor(p.machine, () => p.text.consoleInput.mode === 'line' && p.text.inputActive), true);
    assert.deepEqual(p.rows().slice(-2), ['#<console-event>', '>']);
    await p.type('(with-console-input-mode \'raw console-read-event)', false);
    assert.equal(await waitFor(p.machine, () => p.text.consoleInput.pending !== null), true);
    assert.equal(p.machine.interrupt(), true);
    await p.settle();
    await p.type('abort');
    await p.type('(console-input-mode)');
    assert.deepEqual(p.rows().slice(-2), ['line', '>']);
  } finally { p.close(); }
});

await check('compiled: raw console engine traps restore line ownership before the next prompt', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    await p.type('(change-directory "/home")');
    await p.type('(%runtime.%stack-mark 1073741823)');
    await p.type('(define (deep n) (+ 1 (deep n)))');
    await p.type('(with-console-input-mode \'raw (lambda () (deep 0)))');
    assert.ok(p.rows().some((row) => row === 'error: stack overflow'));
    assert.equal(p.text.consoleInput.mode, 'line');
    assert.equal(p.promptRows().at(-1), '[/home]>', 'trap reset uses the same directory prompt');
    assert.deepEqual(p.text.getCellColor(0, p.text.row).fg, palette.lightCyan);
    await p.type('(console-input-mode)');
    assert.deepEqual(p.rows().slice(-2), ['line', '>']);
    await p.type('(+ 1 2)');
    assert.deepEqual(p.rows().slice(-2), ['3', '>']);
  } finally { p.close(); }
});

await check('reference: raw console interruption unwinds its suspended scope and preserves the last result', async () => {
  const p = prompt({ init: null });
  await p.type('7');
  await p.type('(guard (e (#t \'caught)) (with-console-input-mode \'raw (lambda () (display "R") (console-read-event))))');
  assert.equal(await waitFor(p.machine, () => p.text.consoleInput.pending !== null), true);
  assert.equal(p.machine.interrupt(), true);
  assert.equal(await waitFor(p.machine, () => p.text.consoleInput.mode === 'line' && p.text.inputActive), true);
  assert.ok(p.rows().some((row) => row === 'Rerror: interrupted'), p.rows().join('\n'));
  assert.ok(!p.rows().some((row) => row === 'caught'));
  await p.type('_');
  assert.deepEqual(p.rows().slice(-2), ['7', '>']);
});

await check('compiled: raw console event records survive images with canonical identity and no live input state', async () => {
  const home = new MemoryProvider();
  const first = workerPrompt({ home });
  try {
    await first.settle();
    await first.type('(define saved-event #f)');
    await first.type('(with-console-input-mode \'raw (lambda () (set! saved-event (console-read-event)) (save "/home/event.wdimg")))', false);
    assert.equal(await waitFor(first.machine, () => first.text.consoleInput.pending !== null), true);
    first.press('ArrowRight');
    assert.equal(await waitFor(first.machine, () => first.text.consoleInput.mode === 'line' && first.text.inputActive), true);
  } finally { first.close(); }
  const next = workerPrompt({ home });
  try {
    await next.settle();
    await next.type('(restore "/home/event.wdimg")');
    await next.type('(list (console-event? saved-event) (console-event-kind saved-event) (console-event-key saved-event) (console-event-action saved-event) (console-input-mode) (console-key-down? \'right))');
    assert.deepEqual(next.rows().slice(-2), ['(#t key right down line #f)', '>']);
  } finally { next.close(); }
});

await check('compiled: console batching sends bounded batches instead of per-cell round trips', async () => {
  /** @type {any[]} */
  const messages = [];
  const p = workerPrompt({ observe: (message) => messages.push(message) });
  try {
    await p.settle();
    messages.length = 0;
    await p.type('(begin (clear) (let loop ((n 0)) (if (< n 100) (begin (set-console-cell! (modulo n 80) (+ 4 (quotient n 80)) 88) (loop (+ n 1))))) (console-flush))');
    // The next prompt has its own style/restore batches. Count the drawing
    // datum up to the prompt's presentation-state query, not its decoration.
    const promptStart = messages.findIndex((message) => message.type === 'call' &&
      message.number === SYSCALL.control && message.args[1] === 12);
    assert.ok(promptStart >= 0, 'the next prompt queried its presentation state');
    const batches = messages.slice(0, promptStart).filter((message) => message.type === 'console-batch');
    assert.equal(batches.length, 2, '100 cells plus clear exceeded one bounded batch, not 100 calls');
    assert.ok(batches.every((message) => message.bytes.length <= 3072));
    assert.equal(messages.filter((message) => message.type === 'call' && message.number === SYSCALL.control && message.args[1] === 22).length, 0);
    assert.equal(p.text.cell(79, 4), 'X');
    assert.equal(p.text.cell(19, 5), 'X');
    await p.type('(begin (clear) (call-with-output-file "/dev/tty" (lambda (p) (console-control p \'set-cell 0 4 89))))');
    assert.equal(p.text.cell(0, 4), 'Y', 'explicit port controls still use the synchronous handle path');
  } finally { p.close(); }
});

await check('reference: with-console-state restores style when the time budget interrupts its thunk', async () => {
  const p = prompt({ init: null, timeBudgetMs: 10 });
  await p.type('(set-console-colors! color:red color:blue)');
  await p.type('(with-console-state (lambda () (set-console-colors! color:green color:white) (set-console-inverse! #t) (let loop () (loop))))');
  assert.ok(p.rows().join('\n').includes('interrupted'));
  assert.deepEqual(p.text.color, palette.red);
  assert.deepEqual(p.text.backgroundColor, palette.blue);
  assert.equal(p.text.inverse, false);
  await p.type('(+ 1 1)');
  assert.deepEqual(p.rows().slice(-2), ['2', '>']);
});

await check('compiled: with-console-state retains dynamic style at a break and restores on abort', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    await p.type('(set-console-colors! color:red color:blue)');
    await p.type('(with-console-state (lambda () (set-console-colors! color:green color:white) (set-console-inverse! #t) (console-flush) (let loop () (loop))))', false);
    assert.equal(await waitFor(p.machine, () => p.text.inverse), true);
    assert.equal(p.machine.interrupt(), true);
    await p.settle();
    assert.deepEqual(p.text.color, palette.green, 'a resumable break has not left the scope');
    await p.type('abort');
    assert.deepEqual(p.text.color, palette.red);
    assert.deepEqual(p.text.backgroundColor, palette.blue);
    assert.equal(p.text.inverse, false);
    await p.type('(begin (clear) (+ 1 1))');
    assert.deepEqual(p.rows().slice(-2), ['2', '>']);
  } finally {
    p.close();
  }
});

for (const compiled of [false, true]) {
  await check(`${compiled ? 'compiled' : 'reference'}: clear stays ordered when later file input waits`, async () => {
    const root = store();
    addFile(root, 'answer').data = new TextEncoder().encode('answer\n');
    const options = { home: new OpfsProvider({ root }), init: null };
    const p = compiled ? workerPrompt(options) : prompt(options);
    try {
      if ('settle' in p) await p.settle();
      await p.type('(begin (display "old") (clear) (call-with-input-file "/home/answer" read-line))');
      assert.equal(await waitFor(p.machine, () => p.rows().at(-1) === '>'), true);
      assert.deepEqual(p.rows(), ['"answer"', '>'], 'a pending retry must not resurrect text cleared earlier');
      await p.type('(console-clear!)');
      assert.deepEqual(p.rows(), ['>'], 'the private terminal handle remains usable');
    } finally {
      if ('close' in p) p.close();
    }
  });
}

await check('compiled: clear at a break prompt preserves its restart context', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    await p.type('(car 1)');
    await p.type('(clear)');
    assert.deepEqual(p.rows(), ['1>']);
    await p.type('abort');
    assert.equal(p.rows().at(-1), '>');
    await p.type('(+ 1 2)');
    assert.deepEqual(p.rows().slice(-2), ['3', '>']);
  } finally {
    p.close();
  }
});

await check('compiled: live terminal ports resume an interrupted handle read and close after leaving its scope', async () => {
  const p = workerPrompt({ init: null });
  try {
    await p.settle();
    await p.type('(define held-terminal #f)');
    await p.type('(call-with-input-file "/dev/tty" (lambda (p) (set! held-terminal p) (read-line p)))', false);
    assert.equal(await waitFor(p.machine, () => p.text.inputActive), true);
    p.press('a');
    assert.equal(p.machine.interrupt(), true);
    await p.settle();
    await p.type('(console-control held-terminal \'get-size)');
    assert.deepEqual(p.rows().slice(-2), ['(80 20)', '1>']);
    await p.type('continue', false);
    assert.equal(await waitFor(p.machine, () => p.text.inputActive), true);
    await p.type('new');
    assert.deepEqual(p.rows().slice(-2), ['"new"', '>']);
    await p.type('(guard (e (#t \'closed)) (console-control held-terminal \'get-size))');
    assert.deepEqual(p.rows().slice(-2), ['closed', '>']);
    await p.type('(call-with-input-file "/dev/tty" (lambda (p) (set! held-terminal p) (read-line p)))', false);
    assert.equal(await waitFor(p.machine, () => p.text.inputActive), true);
    assert.equal(p.machine.interrupt(), true);
    await p.settle();
    await p.type('abort');
    await p.type('(guard (e (#t \'closed)) (console-control held-terminal \'get-size))');
    assert.deepEqual(p.rows().slice(-2), ['closed', '>']);
  } finally {
    p.close();
  }
});

await check('compiled: live terminal ports refuse image serialization and closed ports restore inertly', async () => {
  const home = new MemoryProvider();
  const p = workerPrompt({ home, init: null });
  try {
    await p.settle();
    await p.type('(define tty-out (open-output-file "/dev/tty"))');
    await p.type('(guard (e (#t \'rejected)) (save "/home/live.wdimg"))');
    assert.deepEqual(p.rows().slice(-2), ['rejected', '>']);
    await p.type('(close-output-port tty-out)');
    await p.type('(save "/home/closed.wdimg")');
    await p.type('(restore "/home/closed.wdimg")');
    await p.type('(guard (e (#t \'closed)) (write-string "bad" tty-out))');
    assert.deepEqual(p.rows().slice(-2), ['closed', '>']);
    await p.type('(guard (e (#t \'closed)) (console-control tty-out \'clear))');
    assert.deepEqual(p.rows().slice(-2), ['closed', '>']);
  } finally {
    p.close();
  }
});

await check('compiled: the private terminal handle is reacquired after image restore in a new VM', async () => {
  const home = new MemoryProvider();
  const first = workerPrompt({ home });
  try {
    await first.settle();
    await first.type('(clear)');
    await first.type('(define kept 42)');
    await first.type('(save "/home/control.wdimg")');
  } finally {
    first.close();
  }
  const next = workerPrompt({ home });
  try {
    await next.settle();
    await next.type('(restore "/home/control.wdimg")');
    await next.type('(console-clear!)');
    assert.deepEqual(next.rows(), ['>']);
    await next.type('kept');
    assert.deepEqual(next.rows().slice(-2), ['42', '>']);
    await next.type('(clear)');
    assert.deepEqual(next.rows(), ['>'], 'the cached handle is still usable');
  } finally {
    next.close();
  }
});

await check('compiled: the full regex suite returns to the REPL with run-tests/report', async () => {
  const dir = join(ROOT, 'tests/regex');
  /** @type {Record<string, string>} */
  const files = {};
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.lisp'))) {
    files[`/home/${file}`] = readFileSync(join(dir, file), 'utf8');
  }
  const source = /** @type {string} */ (files['/home/regex-test.lisp']);
  assert.match(source, /\(run-tests\)\s*$/u, 'the real suite is a batch runner');
  // Change only the fixture's final call; never alter the suite on disk.
  files['/home/regex-test.lisp'] = source.replace(/\(run-tests\)\s*$/u, '(run-tests/report)\n');
  const output = await typeLines(['(load "/home/regex-test.lisp")', '(+ 1 2)'], {
    compiled: true, lib: true, files,
  });
  assert.match(output, /== RESULT: 884\/884 checks passed ==\n"\/home\/regex-test\.lisp"\n> 3\n> $/u);
});

await check('bitmap-limit: image restores preference but not the originating Host ceiling', async () => {
  const home = new MemoryProvider();
  const first = workerPrompt({home});
  try {
    await first.settle();
    await first.type("(hash-table-set! *env* 'bitmap-limit 256)");
    await first.type('(save "/home/quota.wdimg")');
    assert.ok(!first.rows().join('\n').includes('error:'));
  } finally { first.close(); }
  const next = workerPrompt({home, maxBitmapEntries:96});
  try {
    await next.settle();
    await next.type('(restore "/home/quota.wdimg")');
    await next.type("(list (hash-table-ref *env* 'bitmap-limit) (bitmap-limit))");
    assert.ok(next.rows().includes('(256 96)'),next.rows().join('\n'));
  } finally { next.close(); }
});

await check('bitmap-limit: reference refuses rebound table replay drift without another allocation', async () => {
  const p = prompt({init:null});
  await p.type("(define alias (make-hash-table eq?))");
  await p.type("(hash-table-set! alias 'bitmap-limit 2)");
  await p.type("(begin (set! *env* alias) (make-image 1 1) (hash-table-set! alias 'bitmap-limit 3) (wait-frame))");
  for (let i=0;i<12;i++) { await quiet(); p.machine.tick(); }
  assert.match(p.rows().join('\n'), /bitmap: reference replay diverged/u);
  assert.equal(p.machine.host._graphics.bitmaps.entries.size,1);
  assert.equal(p.machine.host._graphics.bitmaps.reservedEntries,0);
  p.machine.host.closeFiles();
});

await check('compiled: color records survive images with their canonical standard-library type', async () => {
  const home = new MemoryProvider();
  const first = workerPrompt({ home });
  try {
    await first.settle();
    await first.type('(define saved-color (color 1 2 3 4))');
    await first.type('(define saved-palette color:red)');
    await first.type('(save "/home/colors.wdimg")');
    assert.equal(first.machine.status, 'running');
  } finally {
    first.close();
  }
  const next = workerPrompt({ home });
  try {
    await next.settle();
    await next.type('(restore "/home/colors.wdimg")');
    await next.type('(list (color? saved-color) (color-red saved-color) (color-green saved-color) (color-blue saved-color) (color-alpha saved-color) (color=? saved-color (color 1 2 3 4)))');
    assert.deepEqual(next.rows().slice(-2), ['(#t 1 2 3 4 #t)', '>']);
    await next.type('(eq? saved-palette color:red)');
    assert.deepEqual(next.rows().slice(-2), ['#t', '>'], 'palette references return to the new runtime\'s canonical value');
    await next.type("(require 'color)");
    await next.type('(color? saved-color)');
    assert.deepEqual(next.rows().slice(-2), ['#t', '>'], 'require never replaces the type');
  } finally {
    next.close();
  }
});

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
        const startColumn = p.text.column;
        p.press('a'); p.press('Tab'); p.press('c');
        assert.equal(p.text.column, (Math.floor((startColumn + 1) / 4) + 1) * 4 + 1, 'tab stops are absolute, independent of prompt width');
        assert.equal(p.text.typing, 'a\tc');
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

// Host+C leaves a read that waits the way it leaves a long-running form: the
// break loop opens where the read stood, with the line half typed on screen and
// the editor closed, and its continue reads the line again.
await check('in a worker, Host+C leaves a read that waits for a line, and continue reads it', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    await p.type('(display "Name? ") (read-line)', false);
    assert.equal(await waitFor(p.machine, () => p.text.typing !== null), true, 'the editor opens while the form waits');
    for (const key of ['c','z']) {
      p.press(key, { code: `Key${key.toUpperCase()}`, ctrlKey: true });
      p.release(key, { code: `Key${key.toUpperCase()}`, ctrlKey: true });
    }
    assert.equal(p.text.typing, '');
    assert.doesNotMatch(p.rows().join('\n'), /error: interrupted/u);
    for (const key of 'ada') p.press(key);
    p.press('Control', { code: 'ControlRight', ctrlKey: true });
    p.press('c', { code: 'KeyC', ctrlKey: true });
    p.release('Control', { code: 'ControlRight' });
    p.release('c', { code: 'KeyC' });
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

await check('reference Host+C interrupts a frame wait; ordinary Ctrl+C and Ctrl+Z do not', async () => {
  const p = prompt({ init: null });
  try {
    assert.equal(await waitFor(p.machine, () => p.text.inputActive), true);
    await p.type("(with-console-input-mode 'raw (lambda () (wait-frame)))");
    assert.equal(p.machine.host.waitingForFrame, true);
    for (const key of ['c','z']) {
      p.key(key, { code: `Key${key.toUpperCase()}`, ctrlKey: true });
      p.release(key, { code: `Key${key.toUpperCase()}`, ctrlKey: true });
    }
    assert.equal(p.machine.host.waitingForFrame, true);
    assert.doesNotMatch(p.rows().join('\n'), /error: interrupted/u);
    p.key('Control', { code: 'ControlRight', ctrlKey: true });
    p.key('c', { code: 'KeyC', ctrlKey: true });
    p.release('Control', { code: 'ControlRight' });
    p.release('c', { code: 'KeyC' });
    p.machine.tick();
    assert.equal(p.rows().some(row => row.includes('error: interrupted')), true);
    assert.equal(p.text.consoleInput.held.size, 0);
  } finally { p.hostKey.dispose(); p.machine.host.closeFiles(); p.text.consoleInput.dispose(); }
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
      '> (define count 0) (set! count (+ count 1)) (display "first ") (load "/home/n',
      'ote.lisp") (list count (+ noted 1))',
      'first loaded "/home/note.lisp"',
      '(1 42)',
      '> (with-output-to-file "/home/out.txt" (lambda () (write (list noted "late"))',
      '))',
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
    await q.type('(list n (node? n) (node-v n) (eq? (node-next n) n))');
    await q.type('(eq? saved-type <node>)');
    await q.type('(node? (make-node 2 #f))');
    assert.deepEqual(q.rows().slice(-7), [
      '> (list n (node? n) (node-v n) (eq? (node-next n) n))',
      '(#<node> #t 1 #t)',
      '> (eq? saved-type <node>)',
      '#t',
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
      'bda () #f) (lambda () (let loop () (loop))) (lambda () (display "after ")))))',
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
    assert.deepEqual(p.promptRows().slice(-4), [`[/]> ${LONG_FORM.slice(0, 75)}`, LONG_FORM.slice(75), '100', '[/]>']);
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
    await p.type('(define (nop) #f)');
    await p.type('(define (sum n) (if (= n 0) 0 (+ n (sum (- n 1)))))');
    await p.type('(sum 1000000)');
    await p.type('(define (deep n) (+ 1 (deep n))) (define w 0)');
    await p.type('(define (wound) (dynamic-wind nop deep0 (lambda () (set! w 1))))');
    await p.type('(define (deep0) (deep 0))');
    await p.type('(list (guard (e ((error-object? e) (error-object-message e))) (wound)) w)');
    await p.type("(define (ev n) (if (= n 0) 0 (+ 1 (eval (list 'ev (- n 1))))))");
    await p.type('(ev 100000)');
    await p.type('(+ 1 2)');
    assert.deepEqual(p.rows().slice(-13), [
      '> (sum 1000000)',
      '500000500000',
      '> (define (deep n) (+ 1 (deep n))) (define w 0)',
      '> (define (wound) (dynamic-wind nop deep0 (lambda () (set! w 1))))',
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

for (const compiled of [false, true]) {
  await check(`${compiled ? 'compiled' : 'reference'}: main-module entry context survives frame waits and returns cleanly`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      seedRoot(p.vfs, [['/home/main-wait.lisp',
        '(display (main-module?)) (wait-frame) (display (main-module?)) (wait-frame)']]);
      if ('press' in p) await p.type('(begin (clear) (run-file "/home/main-wait.lisp"))', false);
      else await p.type('(begin (clear) (run-file "/home/main-wait.lisp"))');
      assert.equal(await withoutFrame(() => p.machine.host.waitingForFrame), true);
      assert.ok(p.rows().join('\n').includes('#t'));
      p.machine.tick();
      assert.equal(await withoutFrame(() => p.machine.host.waitingForFrame && p.rows().join('\n').includes('#t#t')), true);
      p.machine.tick();
      assert.equal(await withoutFrame(() => p.text.inputActive && p.text.typing === ''), true);
      await p.type('(main-module?)');
      assert.deepEqual(p.rows().slice(-2), ['#f', '>']);
    } finally { if ('close' in p) p.close(); }
  });

  await check(`${compiled ? 'compiled' : 'reference'}: main-module interruption/abort unwinds the entry frame`, async () => {
    const p = compiled ? workerPrompt() : prompt({ init: null });
    try {
      if ('settle' in p) await p.settle();
      seedRoot(p.vfs, [['/home/main-abort.lisp', '(wait-frame) (wait-frame)']]);
      if ('press' in p) await p.type('(run-file "/home/main-abort.lisp")', false);
      else await p.type('(run-file "/home/main-abort.lisp")');
      assert.equal(await withoutFrame(() => p.machine.host.waitingForFrame), true);
      assert.equal(p.machine.interrupt(), true);
      if ('settle' in p) {
        await p.settle();
        await p.type('abort');
      } else assert.equal(await waitFor(p.machine, () => p.text.inputActive && p.text.typing === ''), true);
      await p.type('(main-module?)');
      assert.deepEqual(p.rows().slice(-2), ['#f', '>']);
    } finally { if ('close' in p) p.close(); }
  });
}

await check('compiled: main-module native trap clears file context before the next prompt', async () => {
  const p = workerPrompt();
  try {
    await p.settle();
    seedRoot(p.vfs, [['/home/main-trap.lisp', '(define (deep n) (+ 1 (deep n))) (deep 0)']]);
    await p.type('(%runtime.%stack-mark 1073741823)');
    await p.type('(run-file "/home/main-trap.lisp")');
    assert.ok(p.rows().some((row) => row === 'error: stack overflow'));
    await p.type('(list (main-module?) (current-load-path))');
    assert.deepEqual(p.rows().slice(-2), ['(#f #f)', '>']);
  } finally { p.close(); }
});

await check('compiled: main-module images preserve data but not active entry context', async () => {
  const home = new MemoryProvider();
  const p = workerPrompt({ home });
  try {
    await p.settle();
    seedRoot(p.vfs, [['/home/main-save.lisp',
      '(define captured-entry (main-module?)) (define (entry-query) (main-module?)) (save "/home/main.img")']]);
    await p.type('(run-file "/home/main-save.lisp")');
    await p.type('(main-module?)');
    assert.deepEqual(p.rows().slice(-2), ['#f', '>']);
  } finally { p.close(); }
  const q = workerPrompt({ home });
  try {
    await q.settle();
    await q.type('(restore "/home/main.img")');
    await q.type('(list captured-entry (main-module?) (entry-query))');
    assert.deepEqual(q.rows().slice(-2), ['(#t #f #f)', '>']);
  } finally { q.close(); }
});

report();
