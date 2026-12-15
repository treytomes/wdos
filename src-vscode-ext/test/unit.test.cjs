const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { tokens, topLevelForms, topLevelFormAt, innerFormAt, format } = require('../src/forms');
const { loadBuiltins, hoverMarkdown, completions } = require('../src/builtins');
const { registerSpelling } = require('../src/spelling');
test('wdos metadata includes implemented wdos APIs, not Pharo sends', () => {
  execFileSync(process.execPath, ['scripts/generate.mjs', '--check'], { cwd: path.join(__dirname, '..') });
  const builtins = loadBuiltins(path.join(__dirname, '../builtins.json'));
  assert.ok(Object.keys(builtins).length > 400);
  for (const name of ['run-file', 'main-module?', 'display-layer', 'with-input-events', 'console-flush', 'save'])
    assert.ok(builtins[name], name);
  assert.equal(builtins.smalltalk, undefined);
  assert.equal(builtins.send, undefined);
  assert.match(hoverMarkdown('run-file', builtins['run-file']), /```wdos/);
  assert.deepEqual(completions(builtins, 'hash-table-ref'), ['hash-table-ref', 'hash-table-ref/default']);
});
test('scanner handles wdos reader syntax, no infinite loops on malformed source', () => {
  const source = '#; (ignored) (define |odd name| "#| not comment") #| nest #| x |# |# \'#(1 #\\))';
  assert.deepEqual(topLevelForms(source).map((range) => source.slice(...range)), ['(define |odd name| "#| not comment")', "'#(1 #\\))"]);
  assert.deepEqual(topLevelForms('(a) (b'), [[0, 3], [4, 6]]);
  const discarded = '(foo #; x) (bar)';
  assert.deepEqual(topLevelForms(discarded).map((range) => discarded.slice(...range)), ['(foo #; x)', '(bar)']);
  const nested = '#; #; x y z';
  assert.deepEqual(topLevelForms(nested).map((range) => nested.slice(...range)), ['z']);
  assert.deepEqual(topLevelFormAt('(a) (b)', 5), [4, 7]);
  assert.deepEqual(innerFormAt('(define (f x) (+ x 1))', 16), [14, 21]);
  assert.ok(tokens('") [ |odd\\|name|').length);
});
test('formatter changes indentation only, preserves multiline strings/comments', () => {
  const source = '(define (f x)\n(+ x\n1))\n;; hi\n(display "a\n  b")\n#| a\n  b |#\n';
  const changed = format(source);
  assert.equal(changed, '(define (f x)\n  (+ x\n    1))\n;; hi\n(display "a\n  b")\n#| a\n  b |#\n');
  assert.deepEqual(tokens(changed).map((token) => token.text), tokens(source).map((token) => token.text));
  assert.equal(format(changed), changed);
});
test('optional spelling registration uses the extension dictionary', async () => {
  let registered;
  const context = { asAbsolutePath: (name) => '/extension/' + name };
  const api = { extensions: { getExtension: () => ({ activate: async () => ({ registerConfig: async (file) => { registered = file; } }) }) } };
  assert.equal(await registerSpelling(context, api, () => {}), true);
  assert.match(registered, /cspell-ext.json/);
});
test('manifest has wdos commands, trust limitations, no Pharo commands', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json')));
  assert.equal(manifest.name, 'wdos');
  assert.ok(manifest.contributes.commands.every((item) => item.command.startsWith('wdos.')));
  assert.equal(manifest.capabilities.untrustedWorkspaces.supported, 'limited');
  assert.equal(manifest.contributes.languages[0].id, 'wdos');
  assert.equal(manifest.contributes.grammars[0].scopeName, 'source.wdos');
  const configuration = JSON.parse(fs.readFileSync(path.join(__dirname, '../language-configuration.json')));
  assert.deepEqual(configuration.brackets, [['(', ')']]);
  const grammar = JSON.parse(fs.readFileSync(path.join(__dirname, '../syntaxes/wdos.tmLanguage.json')));
  assert.equal(grammar.repository['class-name'], undefined);
});
test('reader provenance and shared editor tokens handle scalar offsets and datum comments', () => {
  const { readSource } = require('../../src/cog/reader.js');
  const text = '#; (ignored)\n(define |odd name| "😀")';
  const source = readSource(text);
  assert.equal(source.error, null);
  assert.equal(source.nodes.length, 1);
  assert.equal(source.nodes[0].start, 13);
  assert.equal(source.nodes[0].end, [...text].length);
  assert.deepEqual(topLevelForms(text), [[13, text.length]]);
});
test('runtime manifests reject mismatched or stale packaged files', async () => {
  const { fileManifest, sha256, readToolchain } = await import('../src/toolchain.mjs');
  const { temporaryDirectory } = await import('./fixtures.mjs');
  const folder = await temporaryDirectory('wdos-manifest-');
  try {
    fs.mkdirSync(path.join(folder, 'assets/wasm'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ name: 'wdos', version: '0.1.0' }));
    fs.writeFileSync(path.join(folder, 'assets/wasm/wdos-runtime.wasm'), 'runtime');
    fs.writeFileSync(path.join(folder, 'assets/wasm/wdos-compiler.wasm'), 'compiler');
    const files = fileManifest(folder);
    fs.writeFileSync(path.join(folder, 'toolchain.json'), JSON.stringify({
      schema: 1, tooling: 1, files, fingerprint: sha256(JSON.stringify(files)),
      runtime: files['assets/wasm/wdos-runtime.wasm'], compiler: files['assets/wasm/wdos-compiler.wasm'],
    }));
    assert.ok(readToolchain(folder).fingerprint);
    fs.writeFileSync(path.join(folder, 'obsolete.js'), 'stale output');
    assert.throws(() => readToolchain(folder), /fingerprint mismatch/);
  } finally { fs.rmSync(folder, { recursive: true }); }
});
test('host memory mounts enforce per-file and shared byte quotas', async () => {
  const { MemoryProvider } = await import('../../src/fs/providers/memory.js');
  const { quotaMemory } = await import('../src/memory-quota.mjs');
  const budget = { providers: [], bytes: 8 };
  const first = quotaMemory(MemoryProvider, budget, -5, 6);
  const second = quotaMemory(MemoryProvider, budget, -5, 6);
  const a = first.open('/a', 2 | 4), b = second.open('/b', 2 | 4);
  assert.equal(first.write(a, new Uint8Array(6)), 6);
  assert.equal(first.write(a, new Uint8Array(1)), -5);
  assert.equal(second.write(b, new Uint8Array(3)), -5);
  assert.equal(second.write(b, new Uint8Array(2)), 2);
});
test('tool watchers own server lifetimes, replace runtime roots and debounce rebuilds', async () => {
  const { ToolWatchers } = require('../src/tool-watchers');
  const created = [];
  const make = (root) => {
    const listeners = [];
    const watcher = { root, disposed: false, onDidChange: (f) => listeners.push(f),
      onDidCreate: (f) => listeners.push(f), onDidDelete: (f) => listeners.push(f),
      dispose() { this.disposed = true; listeners.length = 0; },
      emit() { for (const f of listeners) f(); } };
    created.push(watcher); return watcher;
  };
  let refreshed, count = 0;
  const waiting = new Promise((done) => { refreshed = done; });
  const owner = new ToolWatchers({ createLanguage: () => make('language'), createRuntime: make,
    refresh: async () => { count++; refreshed(); }, onError: (error) => { throw error; }, delay: 0 });
  const old = owner.startLanguage(), current = owner.startLanguage();
  assert.ok(old.disposed);
  owner.clearLanguage(old);
  assert.ok(!current.disposed);
  owner.watchRuntime('/first');
  const first = created.at(-1);
  first.emit();
  owner.watchRuntime('/second');
  assert.ok(first.disposed);
  const second = created.at(-1);
  second.emit(); second.emit();
  await waiting;
  assert.equal(count, 1);
  owner.watchRuntime('/second');
  assert.equal(created.at(-1), second);
  owner.dispose();
  assert.ok(current.disposed); assert.ok(second.disposed);
  assert.equal(owner.timer, null);
  assert.throws(() => owner.startLanguage(), /closed/);
  const total = created.length;
  owner.watchRuntime('/third');
  assert.equal(created.length, total);
});
