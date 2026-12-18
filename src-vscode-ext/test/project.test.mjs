import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { Language } from '../src/language.mjs';
import { defaultRoot, Runtime } from '../src/runtime.mjs';
import { ProjectScript, PackagedExecution } from '../src/project-execution.mjs';
import { temporaryDirectory } from './fixtures.mjs';
const require = createRequire(import.meta.url);
const { loadProject, normalizeProject, matchPattern, PROFILES } = require('../src/project.js');

test('project configuration is bounded data with explicit root/profile/runner policies', async () => {
  const folder = await temporaryDirectory('wdos-project-config-');
  try {
    const config = normalizeProject({ format: 1, sourceRoot: 'src', runtimeRoot: '../runtime',
      applications: [{ name: 'Test', entry: 'nlp/test.lisp', profile: 'clean-test', args: ['(exit 9)', 'λ'] }],
      testRunners: ['dev/test.mjs'], inventory: { data: ['**/data/**'] } }, folder, defaultRoot);
    assert.equal(config.sourceRoot, resolve(folder, 'src'));
    assert.equal(config.runtimeRoot, resolve(folder, '../runtime'));
    assert.deepEqual(config.applications[0].args, ['(exit 9)', 'λ']);
    assert.equal(PROFILES['clean-test'].initialization, 'none');
    assert.equal(PROFILES['clean-test'].writableHome, false);
    assert.equal(matchPattern('nlp/eliza/tests/one.lisp', '**/tests/**'), true);
    assert.equal(matchPattern('main.lisp', '**/*.lisp'), true);
    for (const input of [{ format: 2 }, { format: 1, sourceRoot: null }, { format: 1, applications: null },
      { format: 1, inventory: null }, { format: 1, sourceRoot: '../outside' }, { format: 1, script: 'evil' },
      { format: 1, applications: [{ name: 'X', entry: '../outside' }] },
      { format: 1, applications: [{ name: 'X', entry: 'app', profile: 'packaged-application' }] },
      { format: 1, applications: [{ name: 'X', entry: 'app', args: ['ignored'] }] }])
      assert.throws(() => normalizeProject(input, folder, defaultRoot));
    await fs.writeFile(resolve(folder, 'wdos.project.json'), JSON.stringify({ format: 1, sourceRoot: 'src' }));
    assert.equal(loadProject(folder, defaultRoot).configured, true);
    await fs.writeFile(resolve(folder, 'wdos.project.json'), 'x'.repeat(65537));
    assert.throws(() => loadProject(folder, defaultRoot), /64 KiB/);
    await fs.unlink(resolve(folder, 'wdos.project.json'));
    await fs.symlink('absent.json', resolve(folder, 'wdos.project.json'));
    assert.throws(() => loadProject(folder, defaultRoot), /symlink/);
  } finally { await fs.rm(folder, { recursive: true }); }
});

test('lazy catalogue covers >200 files without expanding compiler budgets or omitting fixture references', async () => {
  const folder = await temporaryDirectory('wdos-lazy-index-');
  await fs.mkdir(resolve(folder, 'tests'));
  await Promise.all(Array.from({ length: 219 }, (_, i) => fs.writeFile(resolve(folder, 'tests', i + '.lisp'), '; fixture only')));
  const uri = pathToFileURL(resolve(folder, 'main.lisp')).href;
  await fs.writeFile(resolve(folder, 'main.lisp'), '(define (f x) x)\n(f 1)');
  const project = normalizeProject({ format: 1 }, folder, defaultRoot);
  const language = new Language({ workspaces: [folder], project });
  try {
    await language.scan();
    assert.equal(language.indexStatus().catalogued, 220);
    assert.equal(language.indexStatus().parsed, 0);
    assert.equal(language.indexStatus().roles.fixtures, 219);
    assert.equal(language.indexStatus().limits.dependencyFiles, 200);
    await language.open(uri, await fs.readFile(resolve(folder, 'main.lisp'), 'utf8'));
    assert.equal((await language.references(uri, { line: 1, character: 1 }, { includeDeclaration: true })).length, 2);
    assert.equal(language.indexStatus().complete, true);
    await fs.writeFile(resolve(folder, 'oversized.lisp'), ';' + 'x'.repeat(4 * 1024 * 1024));
    await assert.rejects(language.references(uri, { line: 1, character: 1 }), /coverage is incomplete/);
    assert.equal(language.indexStatus().complete, false);
    await assert.rejects(language.rename(uri, { line: 1, character: 1 }, 'renamed'), /coverage is incomplete/);
  } finally { language.close(); await fs.rm(folder, { recursive: true }); }
});

test('clean-test preserves project-root siblings, passes argv as data and skips personal init/config/writes', async () => {
  const folder = await temporaryDirectory('wdos-clean-profile-');
  await fs.mkdir(resolve(folder, 'nlp'));
  await fs.writeFile(resolve(folder, 'init.lisp'), '(error "personal init must not run")');
  await fs.writeFile(resolve(folder, 'helper.lisp'), '(define (helper) "sibling")');
  const file = resolve(folder, 'nlp/main.lisp');
  await fs.writeFile(file, '(require "../helper.lisp") (display (helper)) (newline) (write (command-line))');
  const events = [];
  const script = new ProjectScript({ root: defaultRoot, workspace: folder, args: ['(exit 9)', 'λ'], onEvent: e => events.push(e) });
  try {
    await script.boot();
    assert.equal((await script.runFile(file)).exit, 0);
    const output = events.filter(e => e.type === 'output').map(e => e.text).join('');
    assert.match(output, /^sibling\n/);
    assert.match(output, /"\/home\/nlp\/main.lisp"/);
    assert.match(output, /"\(exit 9\)" "λ"/);
    assert.equal(script.closed, true);
    assert.ok(!events.some(e => e.type === 'ready'), 'stream prefetch must not invent an application read');
    assert.throws(() => script.evaluate('(+ 1 2)'), /no REPL/);
    const denied = new ProjectScript({ root: defaultRoot, workspace: folder });
    await fs.writeFile(file, '(call-with-output-file "/home/new.txt" (lambda (p) (display "no" p)))');
    try { await denied.boot(); assert.notEqual((await denied.runFile(file)).exit, 0); }
    finally { await denied.close(); }
    await assert.rejects(fs.stat(resolve(folder, 'new.txt')), /ENOENT/);
  } finally { await script.close(); await fs.rm(folder, { recursive: true }); }
});

test('project-aware bridge reports policy and preserves flag-shaped application/argument data', async () => {
  const folder = await temporaryDirectory('wdos-project-bridge-');
  await fs.mkdir(resolve(folder, 'src/nested'), { recursive: true });
  await fs.writeFile(resolve(folder, 'src/init.lisp'), '(error "must not execute")');
  await fs.writeFile(resolve(folder, 'src/helper.lisp'), '(define sibling 7)');
  const file = resolve(folder, 'src/nested/main.lisp');
  await fs.writeFile(file, '(require "../helper.lisp") (write (list sibling (command-line)))');
  await fs.writeFile(resolve(folder, 'wdos.project.json'), JSON.stringify({ format: 1, sourceRoot: 'src',
    applications: [{ name: '--mcp', entry: 'nested/main.lisp', profile: 'clean-test', args: ['--lsp'] }] }));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../src/server.mjs', import.meta.url)),
    '--bridge', '--workspace', folder, '--profile', 'clean-test', '--application', '--mcp']);
  const lines = createInterface({ input: child.stdout }), iterator = lines[Symbol.asyncIterator](), events = [];
  child.stderr.on('data', () => {});
  let id = 0;
  const request = async (method, params = {}) => {
    const number = ++id;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: number, method, params }) + '\n');
    for (;;) {
      const next = await iterator.next();
      if (next.done) throw new Error('project bridge stopped');
      const message = JSON.parse(next.value);
      if (message.id !== number) { events.push(message); continue; }
      if (message.error) throw new Error(message.error.message);
      return message.result;
    }
  };
  try {
    await request('initialize');
    const info = await request('wdos/projectInfo');
    assert.equal(info.project.sourceRoot, resolve(folder, 'src'));
    assert.equal(info.host.generalKeyboard, false);
    assert.equal(info.profiles['clean-test'].writableHome, false);
    await request('wdos/start');
    assert.equal((await request('wdos/run', { file })).exit, 0);
    const text = events.filter(e => e.params?.type === 'output').map(e => e.params.text).join('');
    assert.match(text, /7/); assert.match(text, /"\/home\/nested\/main.lisp" "--lsp"/);
    assert.ok(events.some(e => e.params?.type === 'profile-complete'));
  } finally {
    const exited = once(child, 'exit'); child.stdin.end();
    if (child.exitCode === null) await exited;
    lines.close(); await fs.rm(folder, { recursive: true });
  }
});

test('packaged profile uses exact /app files, fresh memory home and script entry without a REPL', async () => {
  const folder = await temporaryDirectory('wdos-packaged-profile-');
  const source = '(display (file-exists? "/app/main.lisp")) (display (file-exists? "/home/init.lisp")) (write (command-line))';
  const bytes = Buffer.from(source);
  await fs.writeFile(resolve(folder, 'init.lisp'), '(error "must not import")');
  await fs.writeFile(resolve(folder, 'application.json'), JSON.stringify({
    format: 1, name: 'Smoke', version: '1', entry: 'main.lisp', args: ['data'],
    files: [{ path: 'main.lisp', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), base64: bytes.toString('base64') }],
  }));
  const events = [];
  const run = new PackagedExecution({ root: defaultRoot, workspace: folder, projectWorkspace: folder,
    application: { entry: 'main.lisp', bundle: 'application.json' }, onEvent: e => events.push(e) });
  try {
    await run.boot();
    const result = await run.runFile(resolve(folder, 'main.lisp'));
    assert.equal(result.exit, 0);
    assert.equal(events.filter(e => e.type === 'output').map(e => e.text).join(''), '#t#f("/app/main.lisp" "data")');
    assert.throws(() => run.evaluate('(+ 1 2)'), /no REPL/);
    assert.equal(run.closed, true);
  } finally { await run.close(); await fs.rm(folder, { recursive: true }); }
});

test('interactive project root retains home initialization and shared sibling paths', async () => {
  const folder = await temporaryDirectory('wdos-interactive-profile-');
  await fs.mkdir(resolve(folder, 'nlp'));
  await fs.writeFile(resolve(folder, 'init.lisp'), '(define initialized #t)');
  await fs.writeFile(resolve(folder, 'helper.lisp'), '(define sibling 7)');
  await fs.writeFile(resolve(folder, 'nlp/main.lisp'), '(require "../helper.lisp")');
  const runtime = new Runtime({ workspace: folder, interactive: true, writable: true });
  try {
    await runtime.boot(); await runtime.runFile(resolve(folder, 'nlp/main.lisp'));
    assert.match((await runtime.evaluate('(list initialized sibling)')).output, /#t 7/);
  } finally { await runtime.close(); await fs.rm(folder, { recursive: true }); }
});

test('lisp-wdos configuration/snapshots cover ELIZA, Expert and word-bag without executing personal init', async t => {
  const sibling = resolve(defaultRoot, '../lisp-wdos');
  try { await fs.stat(resolve(sibling, 'init.lisp')); } catch { t.skip('optional sibling checkout is absent'); return; }
  const before = await fs.readFile(resolve(sibling, 'init.lisp'));
  let project;
  try { await fs.stat(resolve(sibling, 'wdos.project.json')); project = loadProject(sibling, defaultRoot); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const example = JSON.parse(await fs.readFile(new URL('../examples/lisp-wdos.project.json', import.meta.url)));
    project = normalizeProject(example, sibling, defaultRoot);
  }
  const language = new Language({ root: defaultRoot, workspaces: [sibling], project });
  try {
    await language.scan();
    assert.equal(language.indexStatus().complete, true);
    assert.ok(language.indexStatus().catalogued > 200);
    assert.equal(language.indexStatus().parsed, 0);
    for (const name of ['nlp/eliza/init.lisp', 'nlp/expert/init.lisp', 'nlp/word-bag.lisp']) {
      const uri = pathToFileURL(resolve(sibling, name)).href;
      await language.open(uri, await fs.readFile(resolve(sibling, name), 'utf8'));
      const snapshot = await language.snapshot(uri);
      assert.ok(snapshot.request.documents.length > 1, name);
      assert.deepEqual(snapshot.errors, [], name);
      assert.ok(!snapshot.request.documents.some(doc => doc.uri === pathToFileURL(resolve(sibling, 'init.lisp')).href));
      if (name === 'nlp/word-bag.lisp')
        assert.ok(snapshot.request.documents.some(doc => doc.uri === pathToFileURL(resolve(sibling, 'data-table.lisp')).href));
    }
    assert.deepEqual(await fs.readFile(resolve(sibling, 'init.lisp')), before);
  } finally { language.close(); }
});

test('wdos workspace library imports use editable source overlays, not duplicate readonly copies', async () => {
  const project = normalizeProject({ format: 1 }, defaultRoot, defaultRoot);
  const language = new Language({ root: defaultRoot, workspaces: [defaultRoot], project });
  const uri = pathToFileURL(resolve(defaultRoot, 'lib/pretty.lisp')).href;
  const overlay = '(define workspace-overlay 42)';
  try {
    await language.open(uri, overlay);
    await language.open('untitled:library-overlay', "(require 'pretty)");
    const snapshot = await language.snapshot('untitled:library-overlay');
    assert.equal(snapshot.request.documents.find(doc => doc.uri === uri).source, overlay);
    assert.ok(!language.libraries.has(uri));
  } finally { language.close(); }
});
