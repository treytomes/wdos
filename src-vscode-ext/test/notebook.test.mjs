import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import format from '../src/notebook-format.js';
import { NotebookSession } from '../src/notebook-session.mjs';
import { Language } from '../src/language.mjs';
import { temporaryDirectory } from './fixtures.mjs';
import notebook from '../src/notebook.js';
import { IMAGE_LIMITS, inspectNotebookImage, imageMessages, NotebookImageReceiver } from '../src/notebook-images.mjs';
import { encodePng, decodePng } from '../../src/os/png.js';
const cell = (id, source) => ({ id, kind: 'code', language: 'wdos', source });
function imageEvents(events) {
  const receiver = new NotebookImageReceiver(), images = [];
  for (const event of events) if (event.type.startsWith('image-')) {
    const image = receiver.accept(event);
    if (image) images.push(image);
  }
  return { receiver, images };
}

test('notebook v1 preserves stable IDs and exact narrative/source, never saved outputs', () => {
  const value = { format: 1, cells: [{ id: 'story', kind: 'markdown', source: '# Notes\r\n\nλ 😀' },
    cell('one', '(define x 1)\n; exact text\nx')] };
  assert.deepEqual(format.decodeNotebook(format.encodeNotebook(value)), value);
  for (const invalid of [{ ...value, format: 2 }, { ...value, outputs: [] },
    { ...value, cells: [cell('one', '1'), cell('one', '2')] },
    { ...value, cells: [{ ...cell('one', '1'), language: 'expert' }] },
    { ...value, cells: [{ kind: 'code', language: 'wdos', source: '1' }] },
    { ...value, cells: [{ ...cell('one', '1'), id: 1 }] },
    { ...value, cells: [cell('one', '\ud800')] }, { ...value, cells: [cell('one', '\0')] },
    { ...value, cells: [cell('one', 'x'.repeat(format.LIMITS.source + 1))] }])
    assert.throws(() => format.encodeNotebook(invalid));
  assert.throws(() => format.decodeNotebook(Buffer.from([0xff])));
  assert.throws(() => format.decodeNotebook(Buffer.alloc(format.LIMITS.document + 1)));
});

test('compiled notebook cells share definitions, stream Unicode, return exact/cyclic/opaque values and caught errors', async () => {
  const events = [], session = new NotebookSession({ onEvent: event => events.push(event) });
  try {
    await session.boot();
    const first = await session.execute(cell('one', '(define x 40)\n(display "notebook output 😀\\n")\n(list (+ x 2) (/ 1 3) (main-module?))'));
    assert.equal(first.success, true); assert.equal(first.value, '(42 1/3 #f)'); assert.equal(first.order, 1);
    assert.match(first.fingerprint, /^[a-f0-9]{64}$/);
    assert.equal(events.filter(event => event.type === 'output').map(event => event.text).join(''), 'notebook output 😀\n');
    assert.equal((await session.execute(cell('two', '(set! x 7) x'))).value, '7');
    assert.equal((await session.execute(cell('defs', '(define y 9)'))).value, '');
    const error = await session.execute(cell('failure', '(set! x 8) (display "marker-like {\\"success\\":true}") (error "expected failure")'));
    assert.equal(error.success, false); assert.match(error.error, /expected failure/);
    assert.equal((await session.execute(cell('partial', 'x'))).value, '8', 'caught failure is not rollback');
    const cycle = await session.execute(cell('cycle', "(define pair (cons 1 '())) (set-cdr! pair pair) pair"));
    assert.match(cycle.value, /#0=/); assert.match(cycle.value, /#0#/);
    assert.match((await session.execute(cell('opaque', '(lambda (x) x)'))).value, /procedure/);
    assert.equal((await session.execute(cell('printer', '(define (write x) (error "user printer must not render")) (list 1 2)'))).value, '(1 2)');
    assert.equal(session.runtime.vfs.mounts.filter(name => name.includes('.wdos-notebook-')).length, 8);
    assert.equal(await session.runtime.vfs.open('/tmp/notebook-1/source.lisp', 1), -2, 'temporary sources cleaned');
  } finally { await session.stop(); }
});

test('compiled notebook has relative import context, read-only project source and no personal initialization', async () => {
  const folder = await temporaryDirectory('wdos-notebook-source-');
  await fs.mkdir(resolve(folder, 'notes'));
  await fs.writeFile(resolve(folder, 'init.lisp'), '(define personal-init-ran #t) (error "must not run")');
  await fs.writeFile(resolve(folder, 'notes/helper.lisp'), '(define (twice x) (* 2 x))');
  await fs.writeFile(resolve(folder, 'notes/session.lispnb'), '{}');
  const session = new NotebookSession({ workspace: folder, notebook: resolve(folder, 'notes/session.lispnb') });
  try {
    await session.boot();
    const result = await session.execute(cell('import', '(require "helper.lisp") (list (twice 21) (main-module?) (current-load-path))'));
    assert.equal(result.success, true);
    assert.match(result.value, /^\(42 #f "\/home\/notes\/\.wdos-notebook-/);
    assert.equal((await session.execute(cell('init', 'personal-init-ran'))).success, false);
    assert.equal((await session.execute(cell('write', '(call-with-output-file "/home/changed" (lambda (p) (display "no" p)))'))).success, false);
    assert.deepEqual((await fs.readdir(resolve(folder, 'notes'))).sort(), ['helper.lisp', 'session.lispnb']);
    await assert.rejects(fs.stat(resolve(folder, 'changed')));
  } finally { await session.stop(); await fs.rm(folder, { recursive: true }); }
});

test('two actual notebook VMs are isolated and restart never replays definitions', async () => {
  const one = new NotebookSession(), two = new NotebookSession();
  let fresh;
  try {
    await Promise.all([one.boot(), two.boot()]);
    await one.execute(cell('define', '(define secret 42)'));
    assert.equal((await two.execute(cell('lookup', 'secret'))).success, false);
    assert.equal((await one.execute(cell('lookup', 'secret'))).value, '42');
    await one.stop('restart');
    fresh = await new NotebookSession().boot();
    assert.equal((await fresh.execute(cell('lookup', 'secret'))).success, false);
    assert.equal(fresh.order, 1);
  } finally { await Promise.all([one.stop(), two.stop(), fresh?.stop()]); }
});

test('compiled notebook input refusal stops instead of consuming subsequent cell source', async () => {
  const session = await new NotebookSession().boot();
  try {
    assert.match((await session.execute(cell('default-read', '(read-line)'))).value, /eof/i, 'noninteractive default input has EOF');
    await assert.rejects(session.execute(cell('read', '(call-with-input-file "/dev/console" read-line)')), /does not support application input/);
    assert.equal(session.stopped, true);
    await assert.rejects(session.execute(cell('future', '(define must-not-run 1)')), /stopped/);
  } finally { await session.stop(); }
});

test('compiled notebook running cancellation and output overflow discard the VM without silently retrying', async () => {
  const session = await new NotebookSession().boot();
  try {
    const pending = session.execute(cell('forever', '(let loop () (loop))'));
    const rejected = assert.rejects(pending, /cancelled/);
    await session.stop('cancelled by user');
    await rejected;
    assert.equal(session.stopped, true);
  } finally { await session.stop(); }
  const bounded = await new NotebookSession().boot();
  try {
    await assert.rejects(bounded.execute(cell('large', `(display (make-string ${format.LIMITS.output + 1} #\\x))`)), /output exceeded/);
    assert.equal(bounded.stopped, true);
  } finally { await bounded.stop(); }
});

test('notebook execution count refuses further source before executing any effects', async () => {
  const session = await new NotebookSession().boot();
  try {
    session.order = format.LIMITS.executions;
    await assert.rejects(session.execute(cell('over-limit', '(error "must not execute")')), /256 executions/);
    assert.equal(session.stopped, true);
  } finally { await session.stop(); }
});

test('notebook compiler source context resolves sibling imports without executing cells or mixing other notebook bindings', async () => {
  const folder = await temporaryDirectory('wdos-notebook-language-');
  const language = new Language({ workspaces: [folder] });
  const uri = 'vscode-notebook-cell:/notebook.lispnb#one';
  try {
    await fs.mkdir(resolve(folder, 'notes'));
    await fs.writeFile(resolve(folder, 'notes/helper.lisp'), '(define (twice x) (* 2 x))');
    language.notebookContext(uri, pathToFileURL(resolve(folder, 'notes/book.lispnb')).href);
    await language.open(uri, '(require "helper.lisp")\n(define (square x) (* x x))\n(square (twice 2))\n(error "not executed")', 1);
    const snapshot = await language.snapshot(uri);
    assert.equal(snapshot.errors.length, 0); assert.equal(snapshot.request.documents.length, 2);
    const result = await language.analysis(uri);
    assert.ok(result.definitions.some(entry => entry.uri === uri && entry.name === 'square'));
    assert.equal(result.diagnostics.length, 0);
    const found = await language.definition(uri, { line: 2, character: 11 });
    assert.equal(found.uri, pathToFileURL(resolve(folder, 'notes/helper.lisp')).href);
    await assert.rejects(language.rename(uri, { line: 1, character: 11 }, 'cube'), /Notebook rename is deferred/);
    assert.throws(() => language.notebookContext('file:/forged.lisp', pathToFileURL(resolve(folder, 'notes/book.lispnb')).href));
    assert.throws(() => language.notebookContext('vscode-notebook-cell:/outside#x', 'file:///outside/book.lispnb'));
  } finally { language.close(); await fs.rm(folder, { recursive: true }); }
});

test('external notebook bridge carries real output/results and terminates on close', async () => {
  const events = [];
  const bridge = new notebook.NotebookBridge({ node: process.execPath,
    server: resolve('src/notebook-server.mjs'), onEvent: event => events.push(event), log: () => {} });
  try {
    const ready = await bridge.ready;
    assert.match(ready.fingerprint, /^[a-f0-9]{64}$/);
    const result = await bridge.request('execute', { cell: cell('one', '(display "stream") 42') });
    assert.equal(result.value, '42'); assert.equal(result.success, true);
    assert.equal(events.filter(event => event.type === 'output').map(event => event.text).join(''), 'stream');
  } finally { bridge.dispose(); }
  assert.equal(bridge.pending.size, 0);
  await assert.rejects(bridge.request('execute', { cell: cell('two', '1') }), /stopped/);
});

test('explicit notebook snapshots use real bitmap/owned pixel capture and outlive released sources', async () => {
  const events = [], session = await new NotebookSession({ onEvent: event => events.push(event) }).boot();
  try {
    assert.equal((await session.execute(cell('ordinary', '(make-image 1 1 color:green)'))).images.length, 0, 'no automatic bitmap output');
    events.length = 0;
    const result = await session.execute(cell('pictures', `(let ((d (make-display 'pixel)))
      (resize-display! d 4 4)
      (clear! d color:blue)
      (notebook-image! d)
      (clear! d color:red)
      (notebook-image! d)
      (release-display! d))
      (let ((i (make-image 2 2 (color 0 255 0 128)))) (notebook-image! i) (release-image! i))
      42`));
    assert.equal(result.success, true); assert.equal(result.value, '42'); assert.equal(result.images.length, 3);
    const { receiver, images } = imageEvents(events);
    receiver.finish(result.images);
    assert.deepEqual(result.images.map(image => [image.width, image.height]), [[4, 4], [4, 4], [2, 2]]);
    assert.deepEqual([...(await decodePng(images[0].data)).data.slice(0, 4)], [0, 0, 170, 255]);
    assert.deepEqual([...(await decodePng(images[1].data)).data.slice(0, 4)], [170, 0, 0, 255]);
    assert.deepEqual([...(await decodePng(images[2].data)).data.slice(0, 4)], [0, 255, 0, 128]);
    const graphics = session.runtime.machine.host._graphics;
    assert.equal(graphics.displays.entries.size, 0, 'owned source released');
    assert.equal(graphics.bitmaps.entries.size, 1, 'only ordinary un-emitted bitmap remains');
    assert.equal(await session.runtime.vfs.open('/tmp/notebook-2/images/1.png', 1), -2, 'snapshot staging removed');
    await session.stop();
    assert.equal(graphics.bitmaps.entries.size, 0, 'Host teardown releases media');
  } finally { await session.stop(); }
});

test('notebook snapshots refuse borrowed/stale/oversized sources, preserve valid partial output and keep image state cell-scoped', async () => {
  const events = [], session = await new NotebookSession({ onEvent: event => events.push(event) }).boot();
  try {
    const borrowed = await session.execute(cell('borrowed', '(notebook-image! (display-layer 0))'));
    assert.equal(borrowed.success, false); assert.match(borrowed.error, /image or owned display/);
    assert.equal((await session.execute(cell('slot', '(display-slot-unused? 0)'))).value, '#t');
    let captures = 0;
    const displays = session.runtime.machine.host._graphics.displays, original = displays.capture.bind(displays);
    displays.capture = (...args) => { captures++; return original(...args); };
    const oversized = await session.execute(cell('large', `(let ((d (make-display 'pixel))) (resize-display! d 2049 1)
      (dynamic-wind (lambda () #f) (lambda () (notebook-image! d)) (lambda () (release-display! d))))`));
    assert.equal(oversized.success, false); assert.match(oversized.error, /2048\/axis/);
    assert.equal(captures, 0, 'dimension refusal precedes capture/allocation');
    events.length = 0;
    const partial = await session.execute(cell('partial-image', '(let ((i (make-image 1 1 color:red))) (notebook-image! i) (release-image! i) (notebook-image! i))'));
    assert.equal(partial.success, false); assert.equal(partial.images.length, 1);
    imageEvents(events).receiver.finish(partial.images);
    assert.equal(session.stopped, false);
    assert.match((await session.execute(cell('still-live', '(+ 20 22)'))).value, /42/);
    await session.runtime.evaluate('(notebook-image! (make-image 1 1))');
    assert.match(session.runtime.output, /only available during cell execution/);
    const text = await session.execute(cell('text-source', "(let ((d (make-display 'text))) (resize-display! d 16 12) (dynamic-wind (lambda () #f) (lambda () (notebook-image! d)) (lambda () (release-display! d))))"));
    assert.equal(text.success, false); assert.match(text.error, /CPU CP437 atlas unavailable/);
  } finally { await session.stop(); }
});

test('notebook snapshot count/aggregate bounds refuse visibly without publishing incomplete PNGs', async () => {
  const session = await new NotebookSession().boot();
  try {
    const count = await session.execute(cell('count', `(let ((i (make-image 1 1 color:red)))
      (dynamic-wind (lambda () #f) (lambda () (do ((n 0 (+ n 1))) ((= n 9)) (notebook-image! i))) (lambda () (release-image! i))))`));
    assert.equal(count.success, false); assert.match(count.error, /eight snapshots/); assert.equal(count.images.length, IMAGE_LIMITS.count);
    const bytes = await session.execute(cell('bytes', `(let ((i (make-image 512 512 color:blue)))
      (dynamic-wind (lambda () #f) (lambda () (do ((n 0 (+ n 1))) ((= n 4)) (notebook-image! i))) (lambda () (release-image! i))))`));
    assert.equal(bytes.success, false); assert.equal(bytes.images.length, 3);
    assert.ok(bytes.images.reduce((sum, image) => sum + image.bytes, 0) <= IMAGE_LIMITS.total);
    assert.equal(session.runtime.machine.host._graphics.bitmaps.entries.size, 0);
  } finally { await session.stop(); }
});

test('bounded PNG transport refuses corrupted, incomplete, reordered and excessive output before presentation', () => {
  const png = encodePng({ width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) });
  const messages = [...imageMessages(png, 1)];
  const receiver = new NotebookImageReceiver();
  let image;
  for (const message of messages) image = receiver.accept(message) || image;
  assert.deepEqual(image.data, Buffer.from(png));
  receiver.finish([{ ordinal: 1, ...inspectNotebookImage(png) }]);
  assert.throws(() => receiver.finish([{ ordinal: 1, ...inspectNotebookImage(png), sha256: '0'.repeat(64) }]), /receipt changed/);
  assert.throws(() => new NotebookImageReceiver().accept({ ...messages[0], bytes: IMAGE_LIMITS.bytes + 1 }));
  assert.throws(() => new NotebookImageReceiver().accept({ ...messages[0], width: 2049 }));
  assert.throws(() => new NotebookImageReceiver().accept({ ...messages[0], ordinal: 2 }));
  const incomplete = new NotebookImageReceiver();
  incomplete.accept(messages[0]);
  assert.throws(() => incomplete.accept(messages.at(-1)), /Incomplete/);
  assert.throws(() => incomplete.accept({ ...messages[1], offset: 1 }), /chunk/);
  assert.throws(() => incomplete.accept({ ...messages[1], base64: '!'.repeat(4) }), /chunk/);
  const corrupted = new NotebookImageReceiver(), bad = png.slice();
  bad[bad.length - 1] ^= 1;
  corrupted.accept(messages[0]);
  corrupted.accept({ ...messages[1], base64: Buffer.from(bad).toString('base64') });
  assert.throws(() => corrupted.accept(messages.at(-1)), /CRC/);
  const many = new NotebookImageReceiver();
  for (let ordinal = 1; ordinal <= IMAGE_LIMITS.count; ordinal++) for (const message of imageMessages(png, ordinal)) many.accept(message);
  assert.throws(() => many.accept({ ...messages[0], ordinal: IMAGE_LIMITS.count + 1 }));
  const largePng = encodePng({ width: 512, height: 256, data: new Uint8ClampedArray(512 * 256 * 4) });
  const chunks = [...imageMessages(largePng, 1)];
  assert.ok(chunks.length > 3);
  const largeReceiver = new NotebookImageReceiver();
  let large;
  for (const message of chunks) large = largeReceiver.accept(message) || large;
  assert.deepEqual(large.data, Buffer.from(largePng));
});

test('external PNG transport drains multi-megabyte snapshots in bounded chunks without another runtime', async () => {
  const events = [];
  const bridge = new notebook.NotebookBridge({ node: process.execPath, server: resolve('src/notebook-server.mjs'),
    onEvent: event => events.push(event), log: () => {} });
  try {
    await bridge.ready;
    const result = await bridge.request('execute', { cell: cell('large-images', `(let ((i (make-image 512 512 color:red)))
      (do ((n 0 (+ n 1))) ((= n 3)) (notebook-image! i)) (release-image! i))`) });
    assert.equal(result.success, true); assert.equal(result.images.length, 3);
    const { receiver, images } = imageEvents(events);
    receiver.finish(result.images);
    assert.equal(images.length, 3); assert.ok(receiver.total > 2 * 1024 * 1024);
    assert.ok(events.filter(event => event.type === 'image-chunk').every(event => event.base64.length <= IMAGE_LIMITS.chunk * 4 / 3));
    assert.equal((await bridge.request('execute', { cell: cell('after', '(display "after images") 42') })).value, '42');
  } finally { bridge.dispose(); }
});

test('the shipped generic notebook draws its plot with ordinary wdos code and releases the source', async () => {
  const model = format.decodeNotebook(await fs.readFile(new URL('../examples/experiment.lispnb', import.meta.url)));
  const session = await new NotebookSession().boot();
  try {
    let last;
    for (const source of model.cells) if (source.kind === 'code') {
      last = await session.execute(source);
      assert.equal(last.success, true, last.error);
    }
    assert.equal(last.images.length, 1);
    assert.deepEqual([last.images[0].width, last.images[0].height], [256, 128]);
    assert.equal(session.runtime.machine.host._graphics.displays.entries.size, 0);
    assert.equal(session.runtime.machine.host._graphics.bitmaps.entries.size, 0);
  } finally { await session.stop(); }
});

test('snapshot hover/completion is notebook-scoped and does not register domain semantics or execute code', () => {
  const providers = {}, disposable = { dispose() {} };
  const document = { lineAt: () => ({ text: '(notebook-image! source)' }) };
  const book = { notebookType: 'wdos-lisp-notebook', getCells: () => [{ document }] };
  const vscode = {
    EventEmitter: class { event() {} fire() {} dispose() {} },
    MarkdownString: class { constructor(value) { this.value = value; } },
    Hover: class { constructor(contents) { this.contents = contents; } },
    CompletionItem: class { constructor(label) { this.label = label; } },
    CompletionItemKind: { Function: 3 },
    languages: {
      registerHoverProvider: (selector, provider) => { providers.hover = provider; assert.equal(selector.scheme, 'vscode-notebook-cell'); return disposable; },
      registerCompletionItemProvider: (selector, provider) => { providers.completion = provider; return disposable; },
    },
    notebooks: { createNotebookController: () => disposable, registerNotebookCellStatusBarItemProvider: () => disposable },
    workspace: { notebookDocuments: [book], registerNotebookSerializer: () => disposable,
      onDidChangeNotebookDocument: () => disposable, onDidOpenNotebookDocument: () => disposable, onDidCloseNotebookDocument: () => disposable },
    commands: { registerCommand: () => disposable },
  };
  notebook.registerNotebooks({ vscode, context: { subscriptions: [] }, projectFor: () => { throw new Error('must not execute'); },
    trusted: () => false, log: () => {} });
  assert.match(providers.hover.provideHover(document, { line: 0, character: 5 }).contents.value, /notebook-only explicit PNG/);
  assert.equal(providers.completion.provideCompletionItems(document)[0].label, 'notebook-image!');
  book.notebookType = 'project-owned-notebook';
  assert.equal(providers.hover.provideHover(document, { line: 0, character: 5 }), undefined);
  assert.deepEqual(providers.completion.provideCompletionItems(document), []);
});
