import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { prepareApplication, packageApplication } from '../../tools/package-app.mjs';
import { literalDependencies } from '../src/package-analysis.mjs';
import { defaultRoot } from '../src/runtime.mjs';
import { temporaryDirectory } from './fixtures.mjs';
const require = createRequire(import.meta.url);
const { normalizeProject } = require('../src/project.js');
const { PackageManager, packageSummary } = require('../src/package.js');

test('preview snapshots use the platform temporary root regardless of agent session', async () => {
  const { snapshotRuntime } = require('../src/preview.js');
  const root = await temporaryDirectory('wdos preview root ');
  const variables = ['TEMP', 'TMP', 'TMPDIR', 'OPENCODE_SESSION_ID'];
  const saved = variables.map(key => [key, process.env[key]]);
  const paths = new Set();
  try {
    await fs.writeFile(resolve(root, 'keep'), 'sibling');
    for (const key of ['TEMP', 'TMP', 'TMPDIR']) process.env[key] = root;
    for (const packaging of [false, true]) {
      if (packaging) process.env.OPENCODE_SESSION_ID = 'fixture';
      else delete process.env.OPENCODE_SESSION_ID;
      const { directory } = await snapshotRuntime(defaultRoot, { packaging });
      try {
        assert.equal(resolve(directory, '..'), resolve(root));
        assert.ok(directory.startsWith(resolve(root, 'wdos-preview-')));
        assert.ok(!paths.has(directory)); paths.add(directory);
        if (process.platform !== 'win32') assert.equal((await fs.stat(directory)).mode & 0o077, 0);
      } finally { await fs.rm(directory, { recursive: true, force: true }); }
    }
    for (const key of ['TEMP', 'TMP', 'TMPDIR']) process.env[key] = resolve(root, 'missing');
    await assert.rejects(snapshotRuntime(defaultRoot), { code: 'ENOENT' });
    assert.deepEqual(await fs.readdir(root), ['keep']);
    assert.equal(await fs.readFile(resolve(root, 'keep'), 'utf8'), 'sibling');
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await fs.rm(root, { recursive: true, force: true });
  }
});

async function fixture() {
  const folder = await temporaryDirectory('wdos-package-fixture-');
  await fs.mkdir(resolve(folder, 'App'));
  await fs.writeFile(resolve(folder, 'App/main.lisp'), '(require "helper.lisp") (display "fixture")');
  await fs.writeFile(resolve(folder, 'App/helper.lisp'), '(define answer 42)');
  await fs.writeFile(resolve(folder, 'LICENSE.txt'), 'Independent test notice');
  await fs.writeFile(resolve(folder, 'init.lisp'), '(error "personal init must not be packaged")');
  await fs.writeFile(resolve(folder, 'fixture.app.json'), JSON.stringify({
    format: 1, name: 'Fixture', version: '1', entry: 'App/main.lisp',
    files: ['App/main.lisp', 'App/helper.lisp'], notices: ['LICENSE.txt'],
  }));
  const project = normalizeProject({ format: 1, runtimeRoot: defaultRoot,
    packages: [{ name: 'Fixture package', manifest: 'fixture.app.json', outputRoot: 'build' }] }, folder);
  return { folder, project, entry: project.packages[0] };
}

test('packager read-only preflight is authoritative and does not create output or execute source', async () => {
  const { folder } = await fixture();
  try {
    const prepared = await prepareApplication({ source: folder, manifest: resolve(folder, 'fixture.app.json') });
    assert.equal(prepared.entry, 'App/main.lisp');
    assert.equal(prepared.files.length, 2);
    assert.match(prepared.notices[1].sha256, /^[a-f0-9]{64}$/);
    assert.equal(prepared.notices[1].text, 'Independent test notice');
    assert.deepEqual((await fs.readdir(folder)).sort(), ['App', 'LICENSE.txt', 'fixture.app.json', 'init.lisp']);
    const built = await packageApplication({ source: folder, manifest: resolve(folder, 'fixture.app.json'), out: resolve(folder, 'new-output') });
    assert.deepEqual(built.inventory, prepared.files.map(({ path, size, sha256 }) => ({ path, size, sha256 })));
    assert.ok(built.shipping.some(file => file.path === 'application.json'));
    assert.ok(built.shipping.some(file => file.path === 'notices.html'));
    assert.doesNotMatch(await fs.readFile(resolve(folder, 'new-output/application.json'), 'utf8'), /personal init/);
    await assert.rejects(packageApplication({ source: folder, manifest: resolve(folder, 'fixture.app.json'), out: resolve(folder, 'new-output') }), /EEXIST/);
  } finally { await fs.rm(folder, { recursive: true }); }
});

test('literal inspection uses real reader, excludes quoted data/list spines and never executes macros', async () => {
  const text = `(require 'xml) (require "helper.lisp") (load "Folder") (require "Folder")
    '(load "quoted.lisp") #; (load "comment.lisp") (list require "tail.lisp")
    (define (require x) x) (lambda (require) #t)
    (define-syntax example (syntax-rules () ((_ x) (load "macro.lisp"))))
    (open-input-file "data.txt") (load computed) (error "must not execute")`;
  const data = source => Buffer.from(source).toString('base64');
  const result = await literalDependencies({ files: [
    { path: 'App/main.lisp', base64: data(text) }, { path: 'App/helper.lisp', base64: data('') },
    { path: 'App/Folder/init.lisp', base64: data('') },
  ] }, defaultRoot);
  assert.ok(result.dependencies.some(item => item.target === '/lib/xml.lisp'));
  assert.ok(result.dependencies.some(item => item.target === 'App/Folder/init.lisp'));
  for (const literal of ['quoted.lisp', 'comment.lisp', 'tail.lisp', 'macro.lisp'])
    assert.ok(!result.dependencies.some(item => item.literal === literal), literal);
  assert.ok(result.warnings.some(item => item.target === 'App/Folder'));
  assert.ok(result.warnings.some(item => item.target === 'App/data.txt'));
  assert.ok(result.warnings.some(item => item.kind === 'dynamic'));
  assert.ok(result.warnings.some(item => item.kind === 'macro'));
});

test('package manager keeps fresh builds, frozen preview runtime and drift/failure receipts', async () => {
  const { folder, project, entry } = await fixture();
  const manager = new PackageManager({ server: fileURLToPath(new URL('../src/package-server.mjs', import.meta.url)) });
  const options = { project, entry, nodePath: process.execPath, storage: resolve(folder, 'records') };
  try {
    const inspected = await manager.run({ ...options, mode: 'inspect' });
    assert.equal(inspected.outcome, 'passed', inspected.error);
    assert.equal(inspected.result.warnings.length, 0);
    assert.ok(!(await fs.readdir(folder)).includes('build'));
    const built = await manager.run({ ...options, mode: 'build', expected: inspected });
    assert.equal(built.outcome, 'passed', built.error);
    const lease = manager.leaseBuilt('Fixture package');
    assert.ok((await fs.stat(resolve(lease.runtime.directory, 'assets/wasm/wdos-runtime.wasm'))).isFile());
    await lease.release();
    assert.match(packageSummary(built), /EXACT SHIPPING INVENTORY/);
    assert.ok(!(await fs.readFile(resolve(built.out, 'application.json'), 'utf8')).includes('personal init'));
    const again = await manager.run({ ...options, mode: 'build', expected: inspected });
    assert.equal(again.outcome, 'passed', again.error); assert.notEqual(again.out, built.out);
    assert.ok((await fs.stat(built.out)).isDirectory());
    await fs.writeFile(resolve(folder, 'App/helper.lisp'), '(define answer 43)');
    const refused = await manager.run({ ...options, mode: 'build', expected: inspected });
    assert.equal(refused.outcome, 'failed');
    assert.match(refused.error, /changed since inspection/);
    assert.equal(JSON.parse(await fs.readFile(resolve(refused.directory, 'result.json'))).outcome, 'failed');
    await assert.rejects(fs.stat(refused.out), /ENOENT/);
  } finally { await manager.dispose(); await fs.rm(folder, { recursive: true }); }
});

test('package configuration is bounded explicit data with no publisher or executable command fields', () => {
  const base = { name: 'One', manifest: 'one.app.json' };
  for (const entry of [{ ...base, outputRoot: '../outside' }, { ...base, manifest: '../secret' },
    { ...base, manifestBase: 'host' }, { ...base, command: 'publish' }, { ...base, name: '\ud800' }])
    assert.throws(() => normalizeProject({ format: 1, packages: [entry] }, '/project', defaultRoot));
});

test('packaging cancels an actual child, refuses overlap and preserves its failed receipt', async () => {
  const { folder, project, entry } = await fixture();
  await fs.writeFile(resolve(folder, 'wait-server.mjs'), 'setInterval(()=>{},100);');
  const manager = new PackageManager({ server: resolve(folder, 'wait-server.mjs') });
  const options = { project, entry, mode: 'inspect', nodePath: process.execPath, storage: resolve(folder, 'records') };
  try {
    const pending = manager.run(options);
    await assert.rejects(manager.run(options), /already active/);
    const deadline = Date.now() + 10000;
    while (!manager.process && manager.active && Date.now() < deadline)
      await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(manager.process, 'a real external child started');
    manager.cancel();
    const record = await pending;
    assert.equal(record.outcome, 'cancelled');
    assert.equal(manager.active, false);
    assert.equal(manager.process, null);
    assert.equal(JSON.parse(await fs.readFile(resolve(record.directory, 'result.json'))).outcome, 'cancelled');
    assert.equal(await fs.readFile(resolve(folder, 'init.lisp'), 'utf8'), '(error "personal init must not be packaged")');
  } finally { await manager.dispose(); await fs.rm(folder, { recursive: true }); }
});
