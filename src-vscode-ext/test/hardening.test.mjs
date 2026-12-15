import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { Language } from '../src/language.mjs';
import { Runtime, sourceRoot } from '../src/runtime.mjs';
import { DebugSession } from '../src/debug-session.mjs';
import { SourcePool } from '../src/source-pool.mjs';
import { ScopedHostProvider, diskBridge, MAX_BYTES } from '../../src/node/disk.mjs';
import { OPEN, SEEK, STATUS } from '../../src/fs/status.js';
import { temporaryDirectory } from './fixtures.mjs';

test('rename refuses syntax-keyword and syntax-literal capture', async () => {
  const folder = await temporaryDirectory('wdos-rename-syntax-');
  const uri = pathToFileURL(resolve(folder, 'main.lisp')).href;
  const language = new Language({ workspaces: [folder] });
  try {
    await language.open(uri, '(define (f x) (if #t x 0))');
    for (const name of ['if', 'lambda', 'define', 'let', 'cond', 'syntax-rules'])
      await assert.rejects(language.rename(uri, { line: 0, character: 11 }, name), /syntax binding/);
    await language.open(uri, '(define (f x) (cond (#t x) (else 0)))');
    await assert.rejects(language.rename(uri, { line: 0, character: 11 }, 'else'), /capture/);
    assert.equal((await language.rename(uri, { line: 0, character: 11 }, 'value')).changes[uri].length, 2);
  } finally { language.close(); await fs.rm(folder, { recursive: true }); }
});

test('editor dependencies agree with runtime home/directory entry paths and unsaved initializers', async () => {
  const folder = await temporaryDirectory('wdos-import-paths-');
  const language = new Language({ workspaces: [folder] });
  const runtime = new Runtime({ workspace: folder, interactive: true });
  try {
    await fs.mkdir(resolve(folder, 'pkg')); await fs.mkdir(resolve(folder, 'nested'));
    await fs.writeFile(resolve(folder, 'pkg/init.lisp'), '(require "sibling.lisp") (define (box x) (increment x))');
    await fs.writeFile(resolve(folder, 'pkg/sibling.lisp'), '(define (increment x) (+ x 1))');
    await fs.writeFile(resolve(folder, 'util.lisp'), '(define (helper x) (+ x 1))');
    await runtime.boot();
    for (const [name, source] of [
      ['directory.lisp', '(load "pkg") (box 4)'],
      ['nested/tilde.lisp', '(require "~/util.lisp") (helper 4)'],
      ['nested/home-dir.lisp', '(load "~/pkg") (box 4)'],
    ]) {
      const file = resolve(folder, name), uri = pathToFileURL(file).href;
      await fs.writeFile(file, source); await language.open(uri, source);
      assert.deepEqual(await language.check(uri), []);
      assert.equal((await runtime.runFile(file)).suspended, false);
    }
    const entry = pathToFileURL(resolve(folder, 'pkg/init.lisp')).href;
    await language.open(entry, '(define (fresh x) (+ x 1))');
    const uri = pathToFileURL(resolve(folder, 'main.lisp')).href;
    await language.open(uri, '(load "~/pkg") (fresh 4)');
    assert.deepEqual(await language.check(uri), []);
    assert.equal((await language.definition(uri, { line: 0, character: 18 })).uri, entry);
    for (const source of ['(require "pkg")', '(load "../outside.lisp")', '(load "/etc/environment.lisp")',
      `(load "${'x'.repeat(256)}/../util.lisp")`, '(load "bad\\x0;name/../util.lisp")']) {
      await language.open(uri, source);
      assert.ok((await language.check(uri)).length > 0, source);
    }
    await fs.mkdir(resolve(folder, 'missing'));
    await language.open(uri, '(load "missing")');
    assert.ok((await language.check(uri)).some((d) => /init\.lisp/.test(d.message)));
    await fs.mkdir(resolve(folder, 'missing/init.lisp'));
    await language.open(uri, '(load "missing")');
    assert.ok((await language.check(uri)).some((d) => /must be a file/.test(d.message)));
  } finally { language.close(); await runtime.close(); await fs.rm(folder, { recursive: true }); }
});

test('workspace buffers reject oversized/sparse writes before effects and account reads/seeks/aggregate opens', async () => {
  const folder = await temporaryDirectory('wdos-workspace-budget-');
  const provider = new ScopedHostProvider(diskBridge(folder, { writable: true }));
  const handles = [];
  try {
    const fd = await provider.open('/sparse.bin', OPEN.read | OPEN.write | OPEN.create); handles.push(fd);
    assert.ok(fd > 0);
    assert.equal(provider.write(fd, new Uint8Array(MAX_BYTES + 1)), STATUS.noSpace);
    assert.equal(provider.bytes, 0);
    assert.equal(provider.seek(fd, MAX_BYTES, SEEK.start), MAX_BYTES);
    assert.equal(provider.write(fd, new Uint8Array(1)), STATUS.noSpace);
    assert.equal(provider.bytes, 0);
    provider.seek(fd, MAX_BYTES - 1);
    assert.equal(provider.write(fd, new Uint8Array([7])), 1);
    assert.equal(provider.bytes, MAX_BYTES);
    provider.seek(fd, 0);
    assert.equal(provider.write(fd, new Uint8Array([8])), 1);
    assert.equal(provider.bytes, MAX_BYTES);
    provider.seek(fd, 0);
    assert.equal(provider.read(fd, new Uint8Array(1)), 1);
    assert.equal(provider.seek(fd, 0, SEEK.current), 1);
    const other = await provider.open('/other.bin', OPEN.write | OPEN.create); handles.push(other);
    assert.equal(provider.write(other, new Uint8Array(MAX_BYTES)), MAX_BYTES);
    const last = await provider.open('/last.bin', OPEN.write | OPEN.create); handles.push(last);
    assert.equal(provider.write(last, new Uint8Array(1)), STATUS.noSpace);
    assert.equal(provider.bytes, MAX_BYTES * 2);
    await provider.close(fd); handles.splice(handles.indexOf(fd), 1);
    assert.equal(provider.bytes, MAX_BYTES);
    assert.equal(provider.write(last, new Uint8Array(1)), 1);
    const runtime = new Runtime({ workspace: folder, writable: true });
    try {
      await runtime.boot();
      const file = await runtime.vfs.open('/home/oversize.bin', OPEN.write | OPEN.create);
      assert.equal(await runtime.vfs.write(file, new Uint8Array(MAX_BYTES + 1)), STATUS.noSpace);
      await runtime.vfs.close(file);
      await assert.rejects(fs.stat(resolve(folder, 'oversize.bin')), /ENOENT/);
    } finally { await runtime.close(); }
  } finally {
    await Promise.all(handles.map((fd) => provider.close(fd)));
    assert.equal(provider.bytes, 0);
    await fs.rm(folder, { recursive: true });
  }
});

test('workspace handle limits include concurrent opens, and truncate does not reserve discarded contents', async () => {
  let reads = 0;
  const bridge = {
    async stat() { return { kind: 'file', size: MAX_BYTES }; },
    async read() { reads++; return new Uint8Array(MAX_BYTES); },
    async write() {}, async list() { return []; }, async mkdir() {}, async remove() {},
  };
  const provider = new ScopedHostProvider(bridge);
  const pending = Array.from({ length: 128 }, () => provider.open('/file', OPEN.write | OPEN.truncate));
  assert.equal(await provider.open('/overflow', OPEN.read), STATUS.noSpace);
  const handles = await Promise.all(pending);
  assert.ok(handles.every((fd) => fd > 0));
  assert.equal(reads, 0); assert.equal(provider.bytes, 0); assert.equal(provider.pending, 0);
  await Promise.all(handles.map((fd) => provider.close(fd)));
  assert.equal(provider.reserved.size, 0);
});

test('DAP automatic evaluation is snapshot-only; explicit console evaluation still works', async () => {
  const folder = await temporaryDirectory('wdos-watch-safe-');
  const program = resolve(folder, 'main.lisp');
  await fs.writeFile(program, '(define changes 0) (error "watch break")');
  let stopped;
  const waiting = new Promise((done) => { stopped = done; });
  const debug = new DebugSession((message) => { if (message.event === 'stopped') stopped(); });
  try {
    await debug.handle('launch', { program, workspace: folder }); await debug.handle('configurationDone', {}); await waiting;
    const generation = debug.generation;
    assert.equal((await debug.handle('evaluate', { expression: 'changes', context: 'watch' })).result, '0');
    assert.equal((await debug.handle('evaluate', { expression: ' changes ', context: 'hover' })).result, '0');
    await assert.rejects(debug.handle('evaluate', { expression: '(begin (set! changes 1) changes)', context: 'watch' }), /snapshot-only/);
    assert.equal(debug.generation, generation);
    assert.equal(debug.snapshot.variables.find((v) => v.name === 'changes').value, '0');
    assert.equal((await debug.handle('evaluate', { expression: '(begin (set! changes 1) changes)', context: 'repl' })).result, '1');
    await debug.handle('wdos/invokeRestart', { name: 'abort' });
  } finally { await debug.close(); await fs.rm(folder, { recursive: true }); }
});

test('restart reservation refusals preserve paused state without a continued event', async () => {
  const messages = [];
  const debug = new DebugSession((message) => messages.push(message));
  debug.state = 'paused'; debug.snapshot = { restarts: ['continue'] };
  debug.runtime = { accept() {}, reserve() { throw new Error('busy'); } };
  await assert.rejects(debug.handle('continue', {}), /busy/);
  assert.equal(debug.state, 'paused');
  assert.ok(!messages.some((message) => message.event === 'continued'));
});

test('source reader queue bounds count and UTF-8 bytes, releasing reservations on cancellation/close', async () => {
  const pool = new SourcePool(sourceRoot);
  pool.pump = () => {}; // Hold admission without starting a worker.
  const controllers = Array.from({ length: 32 }, () => new AbortController());
  const pending = controllers.map((controller) => pool.parse('x', { signal: controller.signal }).catch((e) => e));
  await assert.rejects(pool.parse('x'), /request\/byte limit/);
  controllers.forEach((controller) => controller.abort());
  await Promise.all(pending);
  assert.equal(pool.bytes, 0); assert.equal(pool.queue.length, 0);
  const a = pool.parse('é'.repeat(MAX_BYTES / 2)).catch((e) => e);
  const b = pool.parse('x'.repeat(MAX_BYTES)).catch((e) => e);
  await assert.rejects(pool.parse('x'), /request\/byte limit/);
  pool.close(); await Promise.all([a, b]); assert.equal(pool.bytes, 0);
});

test('concurrent document opens recheck source quotas after asynchronous parsing', async () => {
  const folder = await temporaryDirectory('wdos-source-quota-');
  const language = new Language({ workspaces: [folder] });
  try {
    const source = ';' + 'x'.repeat(MAX_BYTES / 2);
    const results = await Promise.allSettled(['a', 'b'].map((name) =>
      language.open(pathToFileURL(resolve(folder, name + '.lisp')).href, source)));
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.match(results.find((result) => result.status === 'rejected').reason.message, /source index/);
    assert.equal(language.documents.size, 1);
  } finally { language.close(); await fs.rm(folder, { recursive: true }); }
});

test('RPC admission bounds pending requests and recovers after the batch drains', async () => {
  const folder = await temporaryDirectory('wdos-rpc-admission-');
  const child = spawn(process.execPath, [fileURLToPath(new URL('../src/server.mjs', import.meta.url)), '--mcp', '--workspace', folder]);
  const lines = createInterface({ input: child.stdout }), iterator = lines[Symbol.asyncIterator]();
  child.stderr.on('data', () => {});
  const request = (id, method, params = {}) => JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
  try {
    child.stdin.write(request(0, 'initialize', { protocolVersion: '2025-03-26' }));
    assert.equal(JSON.parse((await iterator.next()).value).id, 0);
    child.stdin.write(Array.from({ length: 33 }, (_, i) => request(i + 1, 'ping')).join(''));
    const results = [];
    for (let i = 0; i < 33; i++) results.push(JSON.parse((await iterator.next()).value));
    assert.equal(results.filter((message) => message.error?.code === -32000).length, 1);
    assert.equal(results.filter((message) => message.result).length, 32);
    child.stdin.write(request(34, 'ping'));
    assert.deepEqual(JSON.parse((await iterator.next()).value).result, {});
  } finally {
    const exited = once(child, 'exit'); child.stdin.end();
    if (child.exitCode === null) await exited;
    lines.close(); await fs.rm(folder, { recursive: true });
  }
});
