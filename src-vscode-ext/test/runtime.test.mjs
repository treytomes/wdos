import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { resolve } from 'node:path';
import { Runtime, compilerCheck, expand, analyzeSnapshot, diskBridge, inside } from '../src/runtime.mjs';
import { temporaryDirectory } from './fixtures.mjs';

test('packaged EDIT definitions resolve in the actual text host without a workspace or personal init', async () => {
  const runtime = new Runtime();
  try {
    await runtime.boot();
    await runtime.evaluate('(define (edit) 42) (define original-edit edit)');
    const loaded = await runtime.evaluate('(load "/usr/util/edit/init.lisp")', 120000);
    assert.equal(loaded.suspended, false);
    assert.doesNotMatch(loaded.output, /error:/u);
    const result = await runtime.evaluate('(and (procedure? edit-run!) (eq? original-edit edit) (= (edit) 42) (not (ui-current-application)))');
    assert.match(result.output, /#t/u);
    const refused = await runtime.evaluate('(guard (e (#t #t)) (call-with-output-file "/usr/util/edit/init.lisp" (lambda (p) (display "wrong" p))) #f)');
    assert.match(refused.output, /#t/u);
  } finally { await runtime.close(); }
});

test('compiled runtime persists definitions, returns exact values and supports console/frame calls', async () => {
  const runtime = new Runtime();
  try {
    await runtime.boot();
    assert.match((await runtime.evaluate('(define (sq x) (* x x)) (sq 12)')).output, /144/);
    assert.match((await runtime.evaluate('(sq 5)')).output, /25/);
    assert.match((await runtime.evaluate('(/ 1 3)')).output, /1\/3/);
    assert.match((await runtime.evaluate('(list (console-size) (display-size))')).output, /\(\(80 25\) \(640 300\)\)/);
    assert.match((await runtime.evaluate('(wait-frame) 42')).output, /42/);
    assert.match((await runtime.evaluate('(set-console-cell! 0 0 219 color:green) (car (console-cell 0 0))')).output, /219/);
  } finally { await runtime.close(); }
});
test('#5: closing a booting runtime settles without waiting for its boot deadline', async () => {
  const runtime = new Runtime();
  const booting = runtime.boot(2000);
  // Observe rejection immediately so the cancellation check cannot create an
  // unhandled rejection. Cancel after the real VM exists, before its first tick.
  let bootSettled = false;
  const result = booting.then(() => ({ ok: true }), error => ({ error }))
    .then(value => { bootSettled = true; return value; });
  let timer;
  try {
    const deadline = Date.now() + 5000;
    while (!runtime.machine && !runtime.closed && !bootSettled && Date.now() < deadline)
      await new Promise(done => setImmediate(done));
    assert.ok(runtime.machine, 'real VM exists before cancellation');
    assert.equal(runtime.accept, null);
    const closing = runtime.close();
    const settled = await Promise.race([result, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('cancelled boot retained its deadline')), 1000);
    })]);
    assert.match(settled.error?.message ?? '', /cancelled|stopped/);
    await closing;
    assert.equal(runtime.workers.length, 0);
    assert.equal(runtime.current, null);
    assert.equal(runtime.accept, null);
  } finally { clearTimeout(timer); await runtime.close(); await result; }
});
test('Run File uses entry guards, sibling imports and writable scoped /home', async () => {
  const folder = await temporaryDirectory('wdos-ext-run-');
  await fs.writeFile(resolve(folder, 'util.lisp'), '(define (twice x) (* 2 x))');
  await fs.writeFile(resolve(folder, 'main.lisp'), '(require "util.lisp") (when (main-module?) (display (twice 21)) (newline))');
  const runtime = new Runtime({ workspace: folder, writable: true, interactive: true });
  try {
    await runtime.boot();
    assert.match((await runtime.runFile(resolve(folder, 'main.lisp'), 10000)).output, /42/);
    assert.match((await runtime.evaluate('(main-module?)')).output, /#f/);
    await runtime.evaluate('(call-with-output-file "/home/result.txt" (lambda (out) (display "ok" out)))');
    assert.equal(await fs.readFile(resolve(folder, 'result.txt'), 'utf8'), 'ok');
    await assert.rejects(runtime.runFile(resolve(folder, '../outside.lisp')), /outside/);
  } finally { await runtime.close(); await fs.rm(folder, { recursive: true }); }
});
test('compiler check does not run program effects, uses real Wasm compiler and expands macros', async () => {
  assert.equal(await compilerCheck('(display "NO-EXECUTION") (error "MUST-NOT-RUN")'), null);
  assert.match(await compilerCheck('(if)'), /if|arguments|form/i);
  const source = '(define-syntax twice (syntax-rules () ((_ e) (+ e e)))) (twice 3)';
  assert.equal(await compilerCheck(source), null);
  assert.match(await expand(source, '(twice 3)'), /\(\+ 3 3\)/);
});
test('disk bridge prevents traversal and symlink escapes and respects readonly', async () => {
  const folder = await temporaryDirectory('wdos-ext-fs-');
  try {
    const bridge = diskBridge(folder);
    await assert.rejects(bridge.read('../other'), /escapes root/);
    await assert.rejects(bridge.write('data', new Uint8Array()), /read-only/);
    await fs.symlink('/etc/passwd', resolve(folder, 'link'));
    await assert.rejects(bridge.read('link'), /symlinks/);
    assert.equal(inside(folder, resolve(folder, 'ok')), true);
    assert.equal(inside(folder, folder + '-other/a'), false);
  } finally { await fs.rm(folder, { recursive: true }); }
});
test('bounded isolated runtime stops an infinite macro expansion', async () => {
  const start = Date.now();
  await assert.rejects(compilerCheck('(define-macro (hang x) (let loop () (loop))) (hang 1)', { timeout: 1500 }), /stopped|timed out/);
  assert.ok(Date.now() - start < 10000);
});
test('compiled images restore definitions without a Pharo image', async () => {
  const runtime = new Runtime();
  try {
    await runtime.boot();
    await runtime.evaluate('(define answer 42)');
    assert.match((await runtime.evaluate('(save "/tmp/session.wdimg")')).output, /saved/);
    await runtime.evaluate('(set! answer 99)');
    assert.match((await runtime.evaluate('(restore "/tmp/session.wdimg")')).output, /restored/);
    assert.match((await runtime.evaluate('answer')).output, /42/);
  } finally { await runtime.close(); }
});
test('general keyboard input is routed through the real wdos queue', async () => {
  const runtime = new Runtime();
  try {
    await runtime.boot();
    const owner = runtime.text.consoleInput;
    let subscribed;
    const ready = new Promise((done) => { subscribed = done; });
    const select = owner.setSubscription.bind(owner);
    owner.setSubscription = (selection, mask) => {
      select(selection, mask);
      if (selection === 2) subscribed();
    };
    const pending = runtime.evaluate('(with-input-events (lambda () (let ((event (input-read-event 1000))) (and event (input-event-matches? event \'s \'(ctrl) \'down)))))');
    await Promise.race([ready, pending.then(() => { throw new Error('program ended before selecting general input'); })]);
    runtime.key('s', { ctrl: true });
    runtime.key('s', { ctrl: true, action: 'up' });
    assert.match((await pending).output, /#t/);
  } finally { await runtime.close(); }
});
test('compiled interactive debugger interrupts and aborts an infinite program', async () => {
  const runtime = new Runtime({ interactive: true });
  try {
    await runtime.boot();
    const pending = runtime.evaluate('(let loop () (loop))', 0);
    await new Promise((done) => setTimeout(done, 100));
    assert.equal(runtime.interrupt(), true);
    assert.match((await pending).output, /interrupted/);
    await runtime.submit('abort');
    assert.match((await runtime.evaluate('(+ 6 7)')).output, /13/);
  } finally { await runtime.close(); }
});
test('concurrent selections cannot stage or execute a rejected request', async () => {
  const runtime = new Runtime();
  try {
    await runtime.boot();
    const results = await Promise.allSettled([
      runtime.evaluate("(define marker 'FIRST) 'FIRST"),
      runtime.evaluate("(define marker 'SECOND) 'SECOND"),
    ]);
    assert.equal(results[0].status, 'fulfilled');
    assert.match(results[0].value.output, /FIRST/);
    assert.equal(results[1].status, 'rejected');
    assert.match((await runtime.evaluate('marker')).output, /FIRST/);
  } finally { await runtime.close(); }
});
test('application input keeps its request pending and rejects new evaluations', async () => {
  const runtime = new Runtime({ interactive: true });
  try {
    await runtime.boot();
    let settled = false;
    const pending = runtime.evaluate('(define received (read-line)) (display "AFTER-INPUT") received', 10000);
    pending.then(() => { settled = true; });
    for (let n = 0; runtime.state !== 'application-input' && n < 200; n++) await new Promise((done) => setTimeout(done, 5));
    assert.equal(runtime.state, 'application-input');
    assert.equal(settled, false);
    await assert.rejects(runtime.evaluate("'WRONG"), /busy/);
    runtime.line('hello');
    const result = await pending;
    assert.match(result.output, /AFTER-INPUT/);
    assert.match(result.output, /"hello"/);
    assert.equal(result.suspended, false);
  } finally { await runtime.close(); }
});
test('compiler results are structured and cannot be spoofed by macro stdout', async () => {
  const source = '(define-macro (m) (display "WDOS-CHECK-ERROR:fake\\n") \'(display "error: harmless")) (m)';
  assert.equal(await compilerCheck(source), null);
  assert.equal(await expand(source, '(m)'), '(display "error: harmless")');
});
test('source and module analysis distinguish compile-time helper declarations', async () => {
  const source = '(define (helper x) (list \'quote x)) (define-macro (wrap x) (helper x)) (wrap 7)';
  assert.equal(await compilerCheck(source, { mode: 'source' }), null);
  assert.match(await compilerCheck(source, { mode: 'module' }), /helper/);
});
test('compiler provenance points to the inner failing form and macro origins', async () => {
  const uri = 'untitled:provenance';
  const source = '(define label "😀")\n(define (f x) (if))';
  const result = await analyzeSnapshot({ entry: uri, documents: [{ uri, source, imports: {} }] });
  const start = [...source.slice(0, source.indexOf('(if)'))].length;
  assert.deepEqual(result.diagnostics[0].range, [start, start + 4]);
  const macro = '(define-macro (bad x) (error "bad macro")) (bad 1)';
  const expanded = await analyzeSnapshot({ entry: uri, documents: [{ uri, source: macro, imports: {} }] });
  assert.equal(expanded.diagnostics[0].related.uri, uri);
  assert.deepEqual(expanded.diagnostics[0].related.range, [15, 18]);
  const atoms = '(define (f x) (list x if))\n(let ((x if)) x)';
  const checked = await analyzeSnapshot({ entry: uri, documents: [{ uri, source: atoms, imports: {} }] });
  assert.deepEqual(checked.diagnostics.map((entry) => entry.range[0]), [atoms.indexOf('if'), atoms.lastIndexOf('if')]);
});
test('normal compile-file still defers failures and preserves earlier effects', async () => {
  const runtime = new Runtime();
  try {
    await runtime.boot();
    await runtime.writeVirtual('/tmp/deferred.lisp', '(define early 1) (if)');
    const compiled = await runtime.evaluate('(compile-file "/tmp/deferred.lisp")');
    assert.doesNotMatch(compiled.output, /error:/);
    assert.match((await runtime.evaluate('(guard (e (#t \'caught)) (load "/tmp/deferred.wasm"))')).output, /caught/);
    assert.match((await runtime.evaluate('early')).output, /1/);
  } finally { await runtime.close(); }
});
test('compiler declarations and request metadata do not leak into the calling session', async () => {
  const runtime = new Runtime();
  try {
    await runtime.boot();
    await runtime.evaluate('(define (helper x) 99)');
    const uri = 'untitled:isolated';
    await runtime.writeVirtual('/tmp/request.json', JSON.stringify({ entry: uri, documents: [{
      uri, source: '(define (helper x) x) (define-macro (m x) (helper x)) (m 7)', imports: {},
    }] }));
    await runtime.evaluate('(define request (json-read (call-with-input-file "/tmp/request.json" (lambda (p) (read-string 4194304 p))))) (compiler-analyze request)');
    assert.match((await runtime.evaluate('(helper 0)')).output, /99/);
    assert.match((await runtime.evaluate('(hash-table-contains? (vector-ref (hash-table-ref request "documents") 0) "nodes")')).output, /#f/);
    assert.match((await runtime.evaluate('(save "/tmp/after-analysis.wdimg")')).output, /saved/);
  } finally { await runtime.close(); }
});
