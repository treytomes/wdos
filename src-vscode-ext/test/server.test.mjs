import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { Language } from '../src/language.mjs';
import { temporaryDirectory } from './fixtures.mjs';

test('workspace indexing, hover, completion, reader diagnostics and formatting', async () => {
  const folder = await temporaryDirectory('wdos-ext-language-');
  const uri = pathToFileURL(resolve(folder, 'sample.lisp')).href;
  const language = new Language({ workspaces: [folder] });
  try {
    await language.open(uri, '(define (square n)\n "Square a number."\n (* n n))\n(square 5)');
    assert.match((await language.hover(uri, { line: 3, character: 4 })).contents.value, /Square a number/);
    assert.equal((await language.definition(uri, { line: 3, character: 4 })).uri, uri);
    assert.ok((await language.completion(uri, { line: 3, character: 4 })).some((item) => item.label === 'square'));
    assert.equal((await language.check(uri)).length, 0);
    assert.ok((await language.formatting(uri, { tabSize: 2, insertSpaces: true }))[0].newText.includes('  (* n n)'));
    await language.open(uri, '(define (bad x)');
    assert.match((await language.check(uri))[0].message, /end|unterminated/i);
    await assert.rejects(language.open('file:///outside/source.lisp', '(+ 1 2)'), /outside/);
  } finally { language.close(); await fs.rm(folder, { recursive: true }); }
});
function server(mode, folder) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../src/server.mjs', import.meta.url)), mode, '--workspace', folder]);
  let id = 0;
  let buffer = Buffer.alloc(0);
  const pending = new Map();
  let stderr = '';
  child.stderr.on('data', (text) => { stderr += text; });
  child.stdout.on('data', (data) => {
    buffer = Buffer.concat([buffer, data]);
    for (;;) {
      let body;
      if (mode === '--lsp') {
        const end = buffer.indexOf('\r\n\r\n');
        if (end < 0) break;
        const length = Number(/Content-Length: (\d+)/.exec(buffer.subarray(0, end).toString())[1]);
        if (buffer.length < end + 4 + length) break;
        body = buffer.subarray(end + 4, end + 4 + length);
        buffer = buffer.subarray(end + 4 + length);
      } else {
        const end = buffer.indexOf('\n');
        if (end < 0) break;
        body = buffer.subarray(0, end); buffer = buffer.subarray(end + 1);
      }
      const message = JSON.parse(body.toString());
      if (pending.has(message.id)) {
        const { resolve, reject, timer } = pending.get(message.id);
        clearTimeout(timer);
        pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
      }
    }
  });
  child.on('exit', () => { for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error(stderr)); } });
  return {
    async request(method, params = {}) {
      const number = ++id;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('server timeout: ' + stderr)), 20000);
        pending.set(number, { resolve, reject, timer });
        const body = JSON.stringify({ jsonrpc: '2.0', id: number, method, params });
        child.stdin.write(mode === '--lsp' ? `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}` : body + '\n');
      });
    },
    async close() { child.stdin.end(); await new Promise((done) => child.once('exit', done)); },
    notify(method, params) {
      const body = JSON.stringify({ jsonrpc: '2.0', method, params });
      child.stdin.write(mode === '--lsp' ? `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}` : body + '\n');
    },
  };
}
test('LSP framing and workspace features work over stdio', async () => {
  const folder = await temporaryDirectory('wdos-ext-lsp-');
  const uri = pathToFileURL(resolve(folder, 'main.lisp')).href;
  const host = server('--lsp', folder);
  try {
    const initialized = await host.request('initialize', { rootUri: pathToFileURL(folder).href });
    assert.equal(initialized.capabilities.textDocumentSync, 1);
    assert.equal(initialized.capabilities.renameProvider.prepareProvider, true);
    assert.equal(initialized.capabilities.referencesProvider, true);
    await host.request('textDocument/didOpen', { textDocument: { uri, version: 1, text: '(define (square x) (* x x))\n(square 5)' } });
    assert.equal((await host.request('textDocument/definition', { textDocument: { uri }, position: { line: 1, character: 3 } })).uri, uri);
    assert.match((await host.request('textDocument/hover', { textDocument: { uri }, position: { line: 1, character: 3 } })).contents.value, /define/);
    assert.equal((await host.request('textDocument/references', { textDocument: { uri }, position: { line: 0, character: 16 }, context: { includeDeclaration: true } })).length, 3);
    assert.equal((await host.request('textDocument/rename', { textDocument: { uri }, position: { line: 0, character: 16 }, newName: 'input' })).changes[uri].length, 3);
    assert.match((await host.request('textDocument/signatureHelp', { textDocument: { uri }, position: { line: 1, character: 9 } })).signatures[0].label, /square.*x/);
    await host.request('shutdown');
  } finally { await host.close(); await fs.rm(folder, { recursive: true }); }
});
test('MCP advertises nine tools and checks Lisp without a Pharo server', async () => {
  const folder = await temporaryDirectory('wdos-ext-mcp-');
  const host = server('--mcp', folder);
  try {
    const initialized = await host.request('initialize', { protocolVersion: '2025-03-26' });
    assert.equal(initialized.serverInfo.name, 'wdos');
    assert.equal((await host.request('tools/list')).tools.length, 9);
    const result = await host.request('tools/call', { name: 'lisp_check', arguments: {
      uri: pathToFileURL(resolve(folder, 'main.lisp')).href, text: '(if)',
    } });
    assert.match(result.content[0].text, /if|arguments|form/);
    const forbidden = await host.request('tools/call', { name: 'lisp_check', arguments: { uri: 'file:///etc/passwd', text: '(+ 1 2)' } });
    assert.equal(forbidden.isError, true);
  } finally { await host.close(); await fs.rm(folder, { recursive: true }); }
});
test('literal sibling imports and unsaved buffers share the compiler macro environment', async () => {
  const folder = await temporaryDirectory('wdos-dependencies-');
  const main = pathToFileURL(resolve(folder, 'main.lisp')).href;
  const util = pathToFileURL(resolve(folder, 'util.lisp')).href;
  const language = new Language({ workspaces: [folder] });
  try {
    await fs.writeFile(resolve(folder, 'util.lisp'), '(define (helper x) (list \'quote x)) (define-macro (wrap x) (helper x))');
    await language.open(main, '(begin (require "util.lisp") (wrap 7))');
    assert.deepEqual(await language.check(main), []);
    assert.equal((await language.expandMacro(main, { line: 0, character: 31 })).expansion, '(quote 7)');
    await language.open(util, '(define (helper x) (list \'quote (+ x 1))) (define-macro (wrap x) (helper x))', 2);
    assert.equal((await language.expandMacro(main, { line: 0, character: 31 })).expansion, '(quote 8)');
  } finally { language.close(); await fs.rm(folder, { recursive: true }); }
});
test('disk edits and deletions replace cached definitions instead of retaining stale names', async () => {
  const folder = await temporaryDirectory('wdos-index-lifetime-');
  const file = resolve(folder, 'main.lisp'), uri = pathToFileURL(file).href;
  const language = new Language({ workspaces: [folder] });
  try {
    await fs.writeFile(file, '(define old 1) old'); await language.scan();
    assert.equal((await language.analysis(uri)).definitions[0].name, 'old');
    await fs.writeFile(file, '(define fresh 1) fresh'); await language.scan();
    assert.equal((await language.analysis(uri)).definitions[0].name, 'fresh');
    await fs.unlink(file); await language.scan();
    assert.equal(language.documents.has(uri), false);
    assert.equal(language.cache.has(uri), false);
  } finally { language.close(); await fs.rm(folder, { recursive: true }); }
});
test('lexical binding identities beat globals and nested begin definitions are indexed', async () => {
  const uri = 'untitled:bindings', language = new Language();
  try {
    const text = '(begin (define (value) 1))\n(let ((value 2)) value)\n(value)';
    await language.open(uri, text);
    const local = await language.definition(uri, { line: 1, character: 19 });
    assert.deepEqual(local.range, { start: { line: 1, character: 7 }, end: { line: 1, character: 12 } });
    const global = await language.definition(uri, { line: 2, character: 3 });
    assert.equal(global.range.start.line, 0);
    const first = await language.analysis(uri), second = await language.analysis(uri);
    assert.equal(first, second, 'unchanged snapshots reuse one analysis');
  } finally { language.close(); }
});
test('compiler metadata includes generated definitions and source-scaled error coordinates', async () => {
  const uri = 'untitled:generated', language = new Language();
  try {
    await language.open(uri, '(define-syntax def (syntax-rules () ((_ name) (define name 42))))\n(def answer)\nanswer');
    const result = await language.analysis(uri);
    assert.ok(result.definitions.some((entry) => entry.name === 'answer' && entry.generated));
    assert.equal((await language.definition(uri, { line: 2, character: 3 })).range.start.line, 1);
    await language.open(uri, '(define text "😀") (define (broken x) (if))', 2);
    assert.equal((await language.check(uri))[0].range.start.character, language.document(uri).text.indexOf('(if)'));
  } finally { language.close(); }
});
test('analysis cancellation stops an isolated compiler without blocking future work', async () => {
  const uri = 'untitled:cancel', language = new Language();
  try {
    await language.open(uri, '(define-macro (hang x) (let loop () (loop))) (hang 1)');
    const controller = new AbortController();
    const start = Date.now();
    const pending = language.analysis(uri, { signal: controller.signal });
    setTimeout(() => controller.abort(), 150);
    await assert.rejects(pending, /cancel/);
    assert.ok(Date.now() - start < 3000);
    await language.open(uri, '(define ready 42)', 2);
    assert.deepEqual(await language.check(uri), []);
  } finally { language.close(); }
});
test('LSP cancellation bypasses a running expansion and accepts newer source', async () => {
  const folder = await temporaryDirectory('wdos-lsp-cancel-');
  const uri = pathToFileURL(resolve(folder, 'main.lisp')).href;
  const host = server('--lsp', folder);
  try {
    await host.request('initialize', { rootUri: pathToFileURL(folder).href });
    await host.request('textDocument/didOpen', { textDocument: { uri, version: 1,
      text: '(define-macro (hang x) (let loop () (loop)))\n(hang 1)' } });
    const request = host.request('wdos/expand', { textDocument: { uri }, position: { line: 1, character: 3 } });
    setTimeout(() => host.notify('$/cancelRequest', { id: 3 }), 100);
    await assert.rejects(request, /cancel/);
    await host.request('textDocument/didChange', { textDocument: { uri, version: 2 },
      contentChanges: [{ text: '(define ready 42)\nready' }] });
    assert.match((await host.request('textDocument/hover', { textDocument: { uri }, position: { line: 1, character: 2 } })).contents.value, /ready/);
  } finally { await host.close(); await fs.rm(folder, { recursive: true }); }
});
test('large library snapshots read complete JSON and preserve CL helper declarations', async () => {
  const folder = await temporaryDirectory('wdos-cl-context-');
  const uri = pathToFileURL(resolve(folder, 'main.lisp')).href;
  const language = new Language({ workspaces: [folder] });
  try {
    const text = "(require 'cl) (defun helper (x) (list 'quote x)) (defmacro m (x) (helper x)) (m 7)";
    await language.open(uri, text);
    assert.deepEqual(await language.check(uri), []);
    assert.equal((await language.expandMacro(uri, { line: 0, character: text.indexOf('(m 7)') + 3 })).expansion, '(quote 7)');
  } finally { language.close(); await fs.rm(folder, { recursive: true }); }
});
test('local macros have lexical identities and do not leak outside their body', async () => {
  const uri = 'untitled:local-macros', language = new Language();
  try {
    const text = '(define (f x) (define-syntax m (syntax-rules () ((_ y) (+ y 1)))) (m x))\n(f 2)\n(m)';
    await language.open(uri, text);
    const result = await language.analysis(uri);
    const macro = result.definitions.find((entry) => entry.name === 'm');
    assert.ok(!macro.id.startsWith('global:'));
    assert.equal((await language.definition(uri, { line: 0, character: text.indexOf('(m x)') + 2 })).range.start.character, 29);
    assert.equal(await language.definition(uri, { line: 2, character: 2 }), null);
  } finally { language.close(); }
});
