import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { temporaryDirectory } from './fixtures.mjs';
import { defaultRoot } from '../src/runtime.mjs';
const require = createRequire(import.meta.url);
const { normalizeProject } = require('../src/project.js');
const { executeSuite, SuiteQueue, evaluatorEvidence, assertionLocation } = require('../src/test-execution.js');

test('suite configuration is explicit bounded data, with no invented runner flags', () => {
  const project = normalizeProject({ format: 1, testSuites: [
    { name: 'Reference', runner: 'dev/run.mjs', vm: 'reference', args: ['--reference', '(exit 9)'], files: ['test.lisp'] },
  ] }, '/project', defaultRoot);
  assert.deepEqual(project.testSuites[0].files, ['dev/run.mjs', 'test.lisp']);
  assert.deepEqual(project.testSuites[0].args, ['--reference', '(exit 9)']);
  for (const suite of [{ name: 'x', runner: '../escape.mjs' }, { name: 'x', runner: 'test.lisp' },
    { name: 'x', runner: 'x.mjs', vm: 'fake' }, { name: 'x', runner: 'x.mjs', timeoutMs: 999 },
    { name: 'x', runner: 'x.mjs', args: ['\ud800'] }, { name: 'x', runner: 'x.mjs', files: ['../test.lisp'] },
    { name: 'x', runner: 'x.mjs', command: 'shell' }])
    assert.throws(() => normalizeProject({ format: 1, testSuites: [suite] }, '/project', defaultRoot));
});

test('explicit runner output, failures, source hashes and evaluator evidence survive as artifacts', async () => {
  const folder = await temporaryDirectory('wdos-test-run-');
  try {
    await fs.writeFile(resolve(folder, 'run.mjs'), `console.log('Reference: 2 checks passed');
      console.log('Compiled: unsupported here'); console.error('at '+process.cwd()+'/test.lisp:4:2'); process.exitCode=1;`);
    await fs.writeFile(resolve(folder, 'test.lisp'), '; retained independent fixture');
    const project = normalizeProject({ format: 1, testSuites: [{ name: 'Mixed', runner: 'run.mjs', vm: 'mixed', files: ['test.lisp'] }] }, folder, defaultRoot);
    const events = [];
    const result = await executeSuite({ project, suite: project.testSuites[0], nodePath: process.execPath,
      storage: resolve(folder, 'records'), onOutput: event => events.push(event) });
    assert.equal(result.outcome, 'failed');
    assert.equal(result.status, 1);
    assert.equal(result.evidence.length, 2);
    assert.equal(result.location.line, 3);
    assert.equal(result.location.column, 1);
    assert.match(result.sources['test.lisp'], /^[a-f0-9]{64}$/);
    assert.match(result.runtime, /^[a-f0-9]{64}$/);
    assert.match(await fs.readFile(resolve(result.directory, 'stdout.txt'), 'utf8'), /unsupported/);
    assert.equal(JSON.parse(await fs.readFile(resolve(result.directory, 'result.json'))).outcome, 'failed');
    assert.ok(events.some(event => event.category === 'stderr'));
    assert.equal(assertionLocation('at /outside/test.lisp:2:4', folder), null);
    assert.deepEqual(evaluatorEvidence('unlabeled success\nReference: one\nCompiled: two'), ['Reference: one', 'Compiled: two']);
  } finally { await fs.rm(folder, { recursive: true }); }
});

test('suite queue serializes runs and cancels queued work without execution', async () => {
  const folder = await temporaryDirectory('wdos-test-queue-');
  const queue = new SuiteQueue();
  try {
    await fs.writeFile(resolve(folder, 'run.mjs'), `import fs from 'node:fs'; const file='active';
      if(fs.existsSync(file))throw Error('overlap');fs.writeFileSync(file,'1');
      setTimeout(()=>{fs.unlinkSync(file);console.log('done')},100);`);
    const project = normalizeProject({ format: 1, testSuites: [{ name: 'One', runner: 'run.mjs' }] }, folder, defaultRoot);
    const options = { project, suite: project.testSuites[0], nodePath: process.execPath, storage: resolve(folder, 'records') };
    const cancel = new AbortController();
    const first = queue.run(options), second = queue.run(options), third = queue.run({ ...options, signal: cancel.signal });
    cancel.abort();
    assert.equal((await first).outcome, 'passed');
    assert.equal((await second).outcome, 'passed');
    assert.equal((await third).outcome, 'cancelled');
    assert.equal((await fs.readdir(options.storage)).length, 2);
  } finally { await queue.dispose(); await fs.rm(folder, { recursive: true }); }
});

test('runner timeout/output limits and cancellation retain failure without retries', async () => {
  const folder = await temporaryDirectory('wdos-test-bounds-');
  try {
    await fs.writeFile(resolve(folder, 'run.mjs'), 'setInterval(()=>{},100);');
    const project = normalizeProject({ format: 1, testSuites: [{ name: 'Bounded', runner: 'run.mjs', timeoutMs: 1000 }] }, folder, defaultRoot);
    const options = { project, suite: project.testSuites[0], nodePath: process.execPath, storage: resolve(folder, 'records') };
    const timeout = await executeSuite(options);
    assert.equal(timeout.outcome, 'failed'); assert.equal(timeout.message, 'timeout');
    const cancel = new AbortController();
    const pending = executeSuite({ ...options, signal: cancel.signal });
    setTimeout(() => cancel.abort(), 200);
    assert.equal((await pending).outcome, 'cancelled');
    await fs.writeFile(resolve(folder, 'run.mjs'), "process.stdout.write('x'.repeat(5*1024*1024));");
    const overflow = await executeSuite(options);
    assert.equal(overflow.outcome, 'failed'); assert.equal(overflow.message, 'output-limit');
    assert.equal((await fs.stat(resolve(overflow.directory, 'stdout.txt'))).size, 4 * 1024 * 1024);
  } finally { await fs.rm(folder, { recursive: true }); }
});

test('source drift and symlink runner refusal cannot become a successful test', async () => {
  const folder = await temporaryDirectory('wdos-test-drift-');
  try {
    await fs.writeFile(resolve(folder, 'fixture.lisp'), '; original');
    await fs.writeFile(resolve(folder, 'run.mjs'), "import fs from 'node:fs';fs.writeFileSync('fixture.lisp','; changed');");
    const project = normalizeProject({ format: 1, testSuites: [
      { name: 'Drift', runner: 'run.mjs', files: ['fixture.lisp'] },
    ] }, folder, defaultRoot);
    const options = { project, suite: project.testSuites[0], nodePath: process.execPath, storage: resolve(folder, 'records') };
    const drift = await executeSuite(options);
    assert.equal(drift.status, 0); assert.equal(drift.outcome, 'failed');
    assert.match(drift.message, /hashes changed/);
    await fs.unlink(resolve(folder, 'run.mjs'));
    await fs.symlink('fixture.lisp', resolve(folder, 'run.mjs'));
    const refused = await executeSuite(options);
    assert.equal(refused.outcome, 'failed'); assert.match(refused.message, /symlink/i);
  } finally { await fs.rm(folder, { recursive: true }); }
});

test('Node preflight preserves CJS main identity and flag-shaped runner arguments', async () => {
  const folder = await temporaryDirectory('wdos-test-main-');
  try {
    await fs.writeFile(resolve(folder, 'run.cjs'), `if(require.main!==module)throw Error('not main');
      require('node:assert/strict').deepEqual(process.argv.slice(2),['--reference','(exit 9)']);
      console.log('native runner main');`);
    const project = normalizeProject({ format: 1, testSuites: [
      { name: 'Native main', runner: 'run.cjs', args: ['--reference', '(exit 9)'] },
    ] }, folder, defaultRoot);
    const result = await executeSuite({ project, suite: project.testSuites[0],
      nodePath: process.execPath, storage: resolve(folder, 'records') });
    assert.equal(result.outcome, 'passed', result.message);
    assert.equal(await fs.readFile(resolve(result.directory, 'stdout.txt'), 'utf8'), 'native runner main\n');
  } finally { await fs.rm(folder, { recursive: true }); }
});
