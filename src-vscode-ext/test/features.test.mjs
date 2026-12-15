import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Language } from '../src/language.mjs';
import { DebugSession } from '../src/debug-session.mjs';
import { Runtime } from '../src/runtime.mjs';
import { temporaryDirectory } from './fixtures.mjs';

test('compiler IDs drive references, safe rename and lambda signatures', async () => {
  const folder = await temporaryDirectory('wdos-semantics-');
  const uri = pathToFileURL(resolve(folder, 'main.lisp')).href;
  const language = new Language({ workspaces: [folder] });
  try {
    await language.open(uri, '(define square (lambda (n) (* n n)))\n(square 5)');
    const refs = await language.references(uri, { line: 0, character: 24 }, { includeDeclaration: true });
    assert.equal(refs.length, 3);
    const renamed = await language.rename(uri, { line: 0, character: 24 }, 'value');
    assert.equal(renamed.changes[uri].length, 3);
    assert.equal((await language.prepareRename(uri, { line: 0, character: 30 })).range.start.character, 30);
    assert.match((await language.signatureHelp(uri, { line: 1, character: 9 })).signatures[0].label, /square.*n/);
    await assert.rejects(language.rename(uri, { line: 0, character: 24 }, 'square'), /capture|collide/);
    await assert.rejects(language.rename(uri, { line: 0, character: 24 }, 'two words'), /identifier/);
    await language.open(uri, '(define (f x) (eval x))');
    assert.equal(await language.prepareRename(uri, { line: 0, character: 11 }), null);
    await language.open(uri, '(define (f x) (+ x 1))\n(f ');
    assert.match((await language.signatureHelp(uri, { line: 1, character: 3 })).signatures[0].label, /f.*x/);
    await language.open(uri, "'(car 5)");
    assert.equal(await language.signatureHelp(uri, { line: 0, character: 6 }), null);
    await language.open(uri, '(define (f x) (+ x 1))');
    const docs = language.builtinDocs.bind(language);
    language.builtinDocs = async () => { await docs(); await language.open(uri, '(define (f x) (+ x 2))'); };
    await assert.rejects(language.rename(uri, { line: 0, character: 11 }, 'input'), /changed during rename/);
  } finally { language.close(); await fs.rm(folder, { recursive: true }); }
});

test('global rename rejects unverified independent entries and builtin collisions', async () => {
  const folder = await temporaryDirectory('wdos-rename-');
  const uri = pathToFileURL(resolve(folder, 'main.lisp')).href;
  const language = new Language({ workspaces: [folder] });
  try {
    await language.open(uri, '(define (square x) (* x x))\n(square 3)');
    await assert.rejects(language.rename(uri, { line: 0, character: 10 }, 'car'), /built-in/);
    await fs.writeFile(resolve(folder, 'collision.lisp'), '(define squared 2)');
    await assert.rejects(language.rename(uri, { line: 0, character: 10 }, 'squared'), /capture|collide/);
    await fs.writeFile(resolve(folder, 'other.lisp'), '(square 4)');
    await assert.rejects(language.rename(uri, { line: 0, character: 10 }, 'squared'), /origin|diagnostics/);
  } finally { language.close(); await fs.rm(folder, { recursive: true }); }
});

test('global rename follows literal dependencies and rejects shadow capture', async () => {
  const folder = await temporaryDirectory('wdos-rename-import-');
  const main = pathToFileURL(resolve(folder, 'main.lisp')).href;
  const util = pathToFileURL(resolve(folder, 'util.lisp')).href;
  const language = new Language({ workspaces: [folder] });
  try {
    await fs.writeFile(resolve(folder, 'util.lisp'), '(define (square x) (* x x))');
    await language.open(main, '(require "util.lisp")\n(square 4)');
    const edit = await language.rename(main, { line: 1, character: 3 }, 'squared');
    assert.equal(edit.changes[main].length, 1);
    assert.equal(edit.changes[util].length, 1);
    await language.open(main, '(require "util.lisp")\n(let ((squared 1)) (square 4))');
    await assert.rejects(language.rename(main, { line: 1, character: 21 }, 'squared'), /capture|collide/);
  } finally { language.close(); await fs.rm(folder, { recursive: true }); }
});

test('DAP launches real Wasm, snapshots globals, evaluates and aborts without fake stepping', async () => {
  const folder = await temporaryDirectory('wdos-debug-');
  const program = resolve(folder, 'main.lisp');
  await fs.writeFile(program, '(define answer 42)\n(error "boom")');
  const messages = [];
  let stopped;
  const waiting = new Promise((done) => { stopped = done; });
  const debug = new DebugSession((message) => {
    messages.push(message);
    if (message.event === 'stopped') stopped();
  });
  try {
    const capabilities = await debug.handle('initialize', {});
    assert.equal(capabilities.supportsStepBack, false);
    await debug.handle('launch', { program, workspace: folder });
    await debug.handle('configurationDone', {});
    await waiting;
    assert.equal(debug.snapshot.condition.message, 'boom');
    const frame = (await debug.handle('stackTrace', {})).stackFrames[0];
    assert.equal(frame.line, 0);
    const scope = (await debug.handle('scopes', { frameId: frame.id })).scopes[0];
    assert.equal((await debug.handle('variables', { variablesReference: scope.variablesReference })).variables.find((v) => v.name === 'answer').value, '42');
    assert.equal((await debug.handle('evaluate', { expression: '(+ answer 1)', frameId: frame.id })).result, '43');
    await assert.rejects(debug.handle('variables', { variablesReference: scope.variablesReference }), /stale/);
    assert.equal((await debug.handle('setBreakpoints', { breakpoints: [{ line: 1 }] })).breakpoints[0].verified, false);
    await assert.rejects(debug.handle('next', {}), /not implemented/);
    await assert.rejects(debug.handle('continue', {}), /No active restart/);
    await debug.handle('wdos/invokeRestart', { name: 'abort' });
    assert.ok(messages.some((message) => message.event === 'continued'));
  } finally { await debug.close(); await fs.rm(folder, { recursive: true }); }
});

test('protected debugger snapshots bound cyclic/large values and do not call session procedures', async () => {
  const runtime = new Runtime({ interactive: true });
  try {
    await runtime.boot();
    await runtime.evaluate('(define graph (vector #f)) (vector-set! graph 0 graph)\n'
      + '(define text (make-string 100000 #\\x))\n'
      + '(define number->string (lambda args (error "must not call user printer")))\n'
      + '(define answer 42) (error "snapshot")');
    const snapshot = runtime.debuggerSnapshot;
    assert.equal(snapshot.condition.message, 'snapshot');
    assert.equal(snapshot.variables.find((v) => v.name === 'answer').value, '42');
    assert.equal(snapshot.variables.find((v) => v.name === 'graph').value, '#<vector 1>');
    assert.ok(snapshot.variables.find((v) => v.name === 'text').value.length < 200);
    assert.equal(snapshot.level, 1);
    await runtime.submit('abort');
  } finally { await runtime.close(); }
});

test('DAP pause/continue preserves a running computation', async () => {
  const folder = await temporaryDirectory('wdos-debug-pause-');
  const program = resolve(folder, 'main.lisp');
  await fs.writeFile(program, '(define count 0)\n(display "started") (console-flush)\n(let loop () (set! count (+ count 1)) (loop))');
  let stop;
  let waiting = new Promise((done) => { stop = done; });
  let started;
  const running = new Promise((done) => { started = done; });
  const debug = new DebugSession((message) => {
    if (message.event === 'stopped') stop();
    if (message.event === 'output' && message.body.output.includes('started')) started();
  });
  try {
    await debug.handle('launch', { program, workspace: folder });
    await debug.handle('configurationDone', {});
    await running;
    await debug.handle('pause', {});
    await waiting;
    assert.ok(debug.snapshot.restarts.includes('continue'));
    assert.equal((await debug.handle('evaluate', { expression: '(>= count 0)' })).result, '#t');
    waiting = new Promise((done) => { stop = done; });
    await debug.handle('continue', {});
    await debug.handle('pause', {});
    await waiting;
    await debug.handle('wdos/invokeRestart', { name: 'abort' });
  } finally { await debug.close(); await fs.rm(folder, { recursive: true }); }
});

test('DAP application input does not become Debug Console evaluation', async () => {
  const folder = await temporaryDirectory('wdos-debug-input-');
  const program = resolve(folder, 'main.lisp');
  await fs.writeFile(program, '(define input (read-line))\n(call-with-output-file "/home/result.txt" (lambda (out) (display input out)))');
  let ready, finished;
  const waiting = new Promise((done) => { ready = done; });
  const ended = new Promise((done) => { finished = done; });
  const debug = new DebugSession((message) => {
    if (message.event === 'output' && message.body.output.includes('Program input requested')) ready();
    if (message.event === 'terminated') finished();
  });
  try {
    await debug.handle('launch', { program, workspace: folder });
    await debug.handle('configurationDone', {});
    await waiting;
    await assert.rejects(debug.handle('evaluate', { expression: '(+ 1 2)' }), /not paused/);
    await assert.rejects(debug.handle('wdos/input', { text: 'bad\nline' }), /one terminal line/);
    assert.equal(debug.state, 'input');
    await assert.rejects(debug.handle('wdos/input', { text: 'x'.repeat(4096) }), /one terminal line/);
    assert.equal(debug.state, 'input');
    await debug.handle('wdos/input', { text: '(+ 1 2)' });
    await ended;
    assert.equal(await fs.readFile(resolve(folder, 'result.txt'), 'utf8'), '(+ 1 2)');
  } finally { await debug.close(); await fs.rm(folder, { recursive: true }); }
});
