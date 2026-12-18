import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { temporaryDirectory } from './fixtures.mjs';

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
