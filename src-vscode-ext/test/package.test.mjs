import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { temporaryDirectory } from './fixtures.mjs';

test('packaged EDIT resolves from the fingerprinted bundled runtime without a sibling source mount', async () => {
  const { Runtime, defaultRoot } = await import('../dist/runtime.mjs');
  const { COG_UTILITIES } = await import('../runtime/src/cog/utilities.js');
  assert.equal(defaultRoot, fileURLToPath(new URL('../runtime', import.meta.url)));
  const files = COG_UTILITIES.filter(name => name.startsWith('usr/util/edit/'));
  assert.equal(files.length, 12);
  for (const name of files) {
    assert.deepEqual(await fs.readFile(new URL('../runtime/' + name, import.meta.url)),
      await fs.readFile(new URL('../../' + name, import.meta.url)));
  }
  const runtime = new Runtime();
  try {
    await runtime.boot();
    assert.equal(runtime.root, defaultRoot);
    const loaded = await runtime.evaluate('(load "/usr/util/edit/init.lisp")', 120000);
    assert.equal(loaded.suspended, false);
    assert.doesNotMatch(loaded.output, /error:/u);
    const result = await runtime.evaluate('(and (procedure? edit-run!) (not (ui-current-application)))');
    assert.match(result.output, /#t/u);
  } finally { await runtime.close(); }
});

test('bundled MCP launcher works outside the extension cwd and returns semantic tools', async () => {
  const folder = await temporaryDirectory('wdos-packaged-mcp-');
  await fs.writeFile(resolve(folder, 'wdos.project.json'), JSON.stringify({ format: 1 }));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/wdos-mcp.mjs', import.meta.url)), '--workspace', folder],
    { cwd: folder, stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  let id = 0, stderr = '';
  child.stderr.on('data', (data) => { stderr += data; });
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    const message = JSON.parse(line), request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id); clearTimeout(request.timer);
    if (message.error) request.reject(new Error(message.error.message)); else request.resolve(message.result);
  });
  child.on('exit', () => {
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error(stderr || 'MCP exited')); }
    pending.clear();
  });
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const number = ++id;
    const timer = setTimeout(() => { pending.delete(number); reject(new Error('MCP timeout: ' + stderr)); }, 20000);
    pending.set(number, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: number, method, params }) + '\n');
  });
  try {
    assert.equal((await request('initialize', { protocolVersion: '2025-03-26' })).serverInfo.name, 'wdos');
    assert.equal((await request('tools/list')).tools.length, 9);
    const info = await request('wdos/projectInfo');
    assert.equal(info.project.sourceRoot, folder);
    assert.equal(info.index.lazy, true);
    assert.equal(info.profiles['clean-test'].writableHome, false);
    assert.equal(info.host.canvas, false);
    const result = await request('tools/call', { name: 'lisp_signature', arguments: {
      uri: pathToFileURL(resolve(folder, 'main.lisp')).href,
      text: '(define (square x) (* x x))\n(square 5)', position: { line: 1, character: 9 },
    } });
    assert.ok(!result.isError, JSON.stringify(result));
    assert.match(result.content[0].text, /square.*x/);
  } finally {
    lines.close();
    const exit = new Promise((done) => child.once('exit', done));
    child.stdin.end();
    if (child.exitCode === null) await exit;
    await fs.rm(folder, { recursive: true });
  }
});

test('bundled debugger uses the fingerprinted runtime instead of a source checkout', async () => {
  const { Runtime, defaultRoot } = await import('../dist/runtime.mjs');
  assert.equal(defaultRoot, fileURLToPath(new URL('../runtime', import.meta.url)));
  const runtime = new Runtime({ interactive: true });
  try {
    await runtime.boot();
    assert.equal((await runtime.evaluate('(define answer 42) (error "bundled break")')).suspended, true);
    assert.equal(runtime.debuggerSnapshot.variables.find((v) => v.name === 'answer').value, '42');
    assert.equal(runtime.debuggerSnapshot.condition.message, 'bundled break');
    await runtime.submit('abort');
  } finally { await runtime.close(); }
});

test('bundled notebook executes shared cells with frozen runtime and separate output/value receipts', async () => {
  const { NotebookSession } = await import('../dist/notebook-session.mjs');
  const events = [], session = new NotebookSession({ onEvent: event => events.push(event) });
  try {
    await session.boot();
    assert.equal(session.runtime.root, fileURLToPath(new URL('../runtime', import.meta.url)));
    const cell = (id, source) => ({ id, kind: 'code', language: 'wdos', source });
    await session.execute(cell('definitions', '(define answer 40)'));
    const result = await session.execute(cell('result', '(display "packaged notebook") (+ answer 2)'));
    assert.equal(result.success, true); assert.equal(result.value, '42'); assert.equal(result.order, 2);
    assert.equal(result.fingerprint, JSON.parse(await fs.readFile(new URL('../runtime/toolchain.json', import.meta.url))).fingerprint);
    assert.equal(events.filter(event => event.type === 'output').map(event => event.text).join(''), 'packaged notebook');
    const images = await session.execute(cell('snapshot', "(let ((d (make-display 'pixel))) (resize-display! d 8 8) (clear! d color:red) (notebook-image! d) (release-display! d))"));
    assert.equal(images.success, true); assert.equal(images.images.length, 1);
    const { NotebookImageReceiver } = await import('../dist/notebook-images.mjs');
    const receiver = new NotebookImageReceiver();
    let png;
    for (const event of events) if (event.type.startsWith('image-')) png = receiver.accept(event) || png;
    receiver.finish(images.images);
    assert.deepEqual([png.width, png.height], [8, 8]);
  } finally { await session.stop(); }
});

test('packaged preview cache router resolves listing metadata inside the bundled runtime', async () => {
  const source = await fs.readFile(new URL('../dist/preview-cache-routing.mjs', import.meta.url), 'utf8');
  assert.match(source, /from '\.\.\/runtime\/src\/fs\/listing\.js'/u);
  const { PreviewCacheManager } = await import('../dist/preview-cache-manager.mjs');
  assert.equal(typeof PreviewCacheManager, 'function');
});
