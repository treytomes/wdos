import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { PreviewVM } from '../src/preview-server.mjs';
import { defaultRoot } from '../src/runtime.mjs';
import { createRoot } from '../../src/fs/root.js';
import { Machine } from '../../src/os/index.js';
import { createReplWorkerKernel } from '../../src/wasm/repl-worker-kernel.js';
import { TextDisplay } from '../../src/display/text.js';
import { DisplayManager } from '../../src/display/manager.js';
import { SolidColorDisplay } from '../../src/display/solid-color.js';
import { readAppConfig } from '../../src/config.js';
import { temporaryDirectory } from './fixtures.mjs';
const require = createRequire(import.meta.url);
const wire = require('../src/preview-wire.js');
const { PreviewPanel } = require('../src/preview.js');

test('preview reporting and debugger use the retained terminal with a foreground data-only layer', () => {
  const manager = new DisplayManager();
  manager.registerType(1, options => new SolidColorDisplay(options));
  manager.registerType(2, options => new TextDisplay({ ...options, window: new EventTarget() }));
  manager.reset({ 3: 2, 7: 1 });
  manager.layout({ width: 640, height: 300 });
  const terminal = manager.display(3);
  const overlay = manager.create(2, { dataOnly: true });
  manager.install(0, overlay);
  assert.equal(manager.text, overlay);
  assert.throws(() => overlay.consoleInput, /data-only text/);
  const source = readFileSync(new URL('../src/preview-page.js', import.meta.url), 'utf8');
  const published = [], submitted = [];
  const context = {
    terminal, screen: { get text() { return manager.text; } },
    configuration: { mode: 'development' }, state: 'debugger-input', generation: 1,
    snapshot: null, lastError: null, audio: { state: () => 'blocked', setHidden() {} },
    progress: {}, cacheStatus: null, machine: null, previousPublication: '', post: value => published.push(value),
    canvas: { focus() {} }, report: message => { throw new Error(message); },
  };
  const publish = source.slice(source.indexOf('function publish()'), source.indexOf('function sync()'));
  const submit = source.slice(source.indexOf('function submit('), source.indexOf('function disposeVM()'));
  try {
    runInNewContext(publish + '\npublish();', context);
    assert.equal(published[0].state.input, 'none');
    Object.defineProperty(terminal, 'inputActive', { value: true, configurable: true });
    terminal.submitHostLine = value => submitted.push(value);
    runInNewContext(submit + '\nsubmit("(+ 1 2)");', context);
    assert.deepEqual(submitted, ['(+ 1 2)']);
    context.configuration.mode = 'production';
    runInNewContext('publish();', context);
    assert.equal(published.at(-1).state.audio, 'unavailable');
    context.terminal = null;
    runInNewContext('publish();', context);
    assert.equal(published.at(-1).state.input, 'none');
  } finally { terminal.consoleInput.dispose(); }
});

test('preview controller rejects retired documents and stale generation state', () => {
  const panel = Object.create(PreviewPanel.prototype);
  Object.assign(panel, { expectedInstance: 'new', instance: 'new', generation: 3,
    mode: 'development', state: { state: 'running' }, initialized: true });
  panel.send = () => { throw new Error('Retired document must not reach the VM'); };
  panel.fail = message => { throw new Error(message); };
  panel.receive({ type: 'ready', instance: 'retired' });
  panel.receive({ type: 'start', instance: 'retired', generation: 4 });
  panel.receive({ type: 'state', instance: 'new', state: { generation: 2, state: 'failed' } });
  assert.equal(panel.instance, 'new');
  assert.equal(panel.generation, 3);
  assert.equal(panel.state.state, 'running');
  panel.receive({ type: 'state', instance: 'new', state: { generation: 3, state: 'prompt' } });
  assert.equal(panel.state.state, 'prompt');
  panel.expectedInstance = null;
  panel.receive({ type: 'ready', instance: 'new' });
  assert.equal(panel.instance, 'new');
});

test('review F-01 follow-up: cancellation bypasses invalid edited project configuration', async () => {
  const panel = Object.create(PreviewPanel.prototype), dispatched = [], replies = [];
  Object.assign(panel, { instance: 'current', generation: 3, cacheGeneration: 3,
    cacheReady: true, activeVM: true, cachePending: 0, cacheOutstanding: new Set(),
    cacheProject: () => { throw new Error('Invalid edited project'); },
    log: message => { throw new Error(message); },
    panel: { webview: { postMessage: message => replies.push(message) } },
    cacheManager: {
      request: async (...args) => { dispatched.push(args); return { result: true }; },
      status: () => ({ enabled: true }),
    } });
  await panel.receiveCache({ type: 'cache', instance: 'current', generation: 3, id: 1,
    body: { action: 'cancel', token: 'owned-token' } });
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0][1], 3);
  assert.deepEqual({ ...dispatched[0][2] }, { action: 'cancel', token: 'owned-token' });
  assert.equal(replies.length, 1); assert.equal(replies[0].error, undefined);
});

test('preview wire owns binary copies and rejects malformed/unbounded packets', () => {
  const value = { payload: new Uint8Array([0, 128, 255]), keys: new Int32Array([-1, 0]), clock: new BigInt64Array([42n]) };
  const copy = wire.decode(JSON.parse(wire.packet(value)));
  assert.deepEqual(copy.payload, value.payload); copy.payload[0] = 9; assert.equal(value.payload[0], 0);
  assert.deepEqual(copy.keys, [-1, 0]); assert.deepEqual(copy.clock, ['42']);
  assert.throws(() => wire.decode({ $wdosBytes: 'not base64' }), /Invalid/);
  assert.throws(() => wire.encode(new Uint8Array(4 * 1024 * 1024 + 1)), /4 MiB/);
  assert.throws(() => wire.decode(JSON.parse('{"__proto__":{}}')), /Invalid/);
});

test('native CDP helper refuses non-test profiles and mismatched loopback browser identities', async () => {
  const { createServer } = await import('node:http');
  const { execFile } = await import('node:child_process');
  const folder = await temporaryDirectory('wdos-vscode-profile-');
  const nonProfile = await temporaryDirectory('wdos-not-a-profile-');
  const script = new URL('./integration/preview-cdp.mjs', import.meta.url).pathname;
  const run = (profile = folder) => new Promise(resolve => execFile(process.execPath, [script, profile, 'cache-frame'],
    { timeout: 5000 }, (error, stdout, stderr) => resolve({ error, stdout, stderr })));
  const server = createServer((_, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/browser/other' }));
  });
  try {
    const rejected = await run(nonProfile);
    assert.ok(rejected.error); assert.match(rejected.stderr, /requires a disposable test profile/);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    await fs.writeFile(resolve(folder, 'DevToolsActivePort'), port + '\nnot-a-browser-path\n');
    let result = await run();
    assert.ok(result.error); assert.match(result.stderr, /Missing isolated browser identity/);
    await fs.writeFile(resolve(folder, 'DevToolsActivePort'), port + '\n/devtools/browser/test-browser\n');
    result = await run();
    assert.ok(result.error); assert.match(result.stderr, /does not match the disposable profile/);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(folder, { recursive: true, force: true });
    await fs.rm(nonProfile, { recursive: true, force: true });
  }
});

test('external compiled worker uses core Host through owned buffers, pauses and inspects without browser SAB', async () => {
  const manager = new DisplayManager();
  manager.registerType(1, options => new SolidColorDisplay(options));
  manager.registerType(2, options => new TextDisplay({ ...options, window: new EventTarget() }));
  manager.reset({ 3: 2, 7: 1 });
  const page = { width: 640, height: 300 }; manager.layout(page);
  const text = manager.display(3);
  let accept, ready, state, snapshot, listener, output = '';
  const waiting = new Promise(resolve => { ready = resolve; });
  const print = text.print.bind(text);
  text.print = value => { print(value); output += value; };
  text.input = () => new Promise(resolve => { accept = resolve; ready(); });
  const vm = new PreviewVM({ root: defaultRoot, source: defaultRoot, send: message => {
    if (message.type === 'vm') listener?.(message.body);
  } });
  const kernel = createReplWorkerKernel({
    runtime: new Uint8Array(0), compiler: new Uint8Array(0), init: '/etc/preview-entry.lisp', interactive: true,
    config: readAppConfig(JSON.parse(readFileSync(resolve(defaultRoot, 'package.json')))),
    onReplState: value => { state = value; }, onDebuggerSnapshot: value => { snapshot = value; },
    transport: {
      buffer: size => new ArrayBuffer(size),
      sync: ({ keys, clock }) => vm.sync({ generation: 1, keys: Array.from(keys), clock: clock[0].toString() }),
      wake: value => vm.wake({ generation: 1, ...value }),
      interrupt: () => vm.interrupt({ generation: 1 }),
    },
    spawn: () => ({ post: () => { vm.start({ generation: 1 }); }, listen: callback => { listener = callback; }, terminate: () => { vm.stop(); } }),
  });
  const files = createRoot({ seed: [
    ['/etc/preview-entry.lisp', '(run-file "/home/main.lisp")'],
    ['/home/main.lisp', `(hash-table-set! *env* 'bitmap-limit 96)
      (unless (= (bitmap-limit) 96) (error "bitmap-limit mismatch"))
      (define answer 42) (error "preview break")`],
  ] });
  const machine = new Machine({ terminal: text, kernel, vfs: files, page });
  machine.boot();
  const timer = setInterval(() => { if (machine.status === 'running') machine.tick(); }, 16);
  try {
    await waiting;
    assert.equal(state, 'debugger-input');
    assert.equal(snapshot.condition.message, 'preview break');
    assert.equal(snapshot.variables.find(value => value.name === 'answer').value, '42');
    assert.match(output, /preview break/);
    assert.throws(() => vm.wake({ generation: 1, answer: 0, identity: 9, data: new Uint8Array(0) }), /Invalid/);
    accept('abort');
  } finally { clearInterval(timer); machine.host.closeFiles(); await vm.stop(); text.consoleInput.dispose(); }
});

test('preview filesystem is read-only, confined and production-denied', async () => {
  const folder = await temporaryDirectory('wdos-preview-fs-');
  await fs.writeFile(resolve(folder, 'data.txt'), 'data');
  const messages = [];
  const vm = new PreviewVM({ root: defaultRoot, source: folder, send: message => messages.push(message) });
  vm.generation = 1;
  try {
    await vm.fs({ type: 'fs', generation: 1, id: 1, path: 'data.txt', operation: 'read' });
    assert.equal(new TextDecoder().decode(messages[0].result), 'data');
    await assert.rejects(vm.fs({ generation: 1, id: 2, path: '../outside', operation: 'read' }), /escapes/);
    await assert.rejects(vm.fs({ generation: 1, id: 3, path: 'data.txt', operation: 'write' }), /refused/);
    vm.mode = 'production';
    await assert.rejects(vm.fs({ generation: 1, id: 4, path: 'data.txt', operation: 'read' }), /refused/);
    assert.equal(await fs.readFile(resolve(folder, 'data.txt'), 'utf8'), 'data');
  } finally { await vm.stop(); await fs.rm(folder, { recursive: true }); }
});

test('ls metadata: preview source uses ordered bounded envelopes and refuses production', async () => {
  const folder = await temporaryDirectory('wdos-preview-ls-');
  const sent = [];
  const vm = new PreviewVM({ root: defaultRoot, source: folder, send: m => sent.push(m) });
  vm.generation = 1;
  try {
    for (let i = 0; i < 257; i++) await fs.mkdir(resolve(folder, 'folder-' + i));
    const request = { type: 'fs', generation: 1, id: 1, path: '', operation: 'listing' };
    await vm.fs(request);
    assert.ok(sent.length >= 4);
    const rows = [];
    for (const [i, m] of sent.entries()) {
      assert.equal(m.index, i);
      assert.equal(m.done, i === sent.length - 1);
      assert.ok(Buffer.byteLength(JSON.stringify(m)) <= 65536);
      assert.ok(m.rows.length <= 128);
      rows.push(...m.rows);
    }
    assert.deepEqual(rows, (await fs.readdir(folder)).map(n => 'd' + n));
    vm.mode = 'production';
    await assert.rejects(vm.fs(request), /refused/);
  } finally { await vm.stop(); await fs.rm(folder, { recursive: true }); }
});
