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
const { reportDirectory, benchmarkSummary } = require('../src/benchmark-evidence.js');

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

test('controlled benchmark snapshots listed evidence and preserves scoped measurements', async () => {
  const folder = await temporaryDirectory('wdos-benchmark-');
  try {
    await fs.writeFile(resolve(folder, 'run.mjs'), `import fs from 'node:fs';import path from 'node:path';
      const dir=fs.mkdtempSync(path.join(process.cwd(),'evidence-'));
      fs.writeFileSync(path.join(dir,'sample.stdout'),'PHASE_MS 8\\nPHASE_MS 16\\nSTRUCTURAL_PROFILE (pairs 23)\\n'+JSON.stringify({maxRSSKiB:1234})+'\\n');
      console.log('Evidence: '+dir+'; 1/1 workloads pass');`);
    const project = normalizeProject({ format: 1, benchmarks: [{
      name: 'Controlled fixture', runner: 'run.mjs', vm: 'compiled', workload: 'finite test fixture',
      methodology: 'Synthetic evidence parser fixture, not a performance measurement',
      report: { root: folder, directoryPrefix: 'evidence-', files: ['sample.stdout'] },
      measurements: [
        { name: 'Phase time', source: 'report:sample.stdout', kind: 'number', prefix: 'PHASE_MS ', unit: 'ms', scope: 'runner phase clock' },
        { name: 'RSS', source: 'report:sample.stdout', kind: 'json-field', field: 'maxRSSKiB', unit: 'KiB', scope: 'child high-water RSS, not Lisp allocation' },
        { name: 'Structure', source: 'report:sample.stdout', kind: 'text', prefix: 'STRUCTURAL_PROFILE ', unit: 'raw counters', scope: 'instrumented public comparisons' },
      ],
    }] }, folder, defaultRoot);
    const record = await executeSuite({ project, suite: project.benchmarks[0], nodePath: process.execPath, storage: resolve(folder, 'records') });
    assert.equal(record.outcome, 'passed', record.message);
    assert.deepEqual(record.measurements[0].values, [8, 16]);
    assert.deepEqual(record.measurements[1].values, [1234]);
    assert.deepEqual(record.measurements[2].values, ['(pairs 23)']);
    const snapshot = resolve(record.directory, record.report.files[0].local);
    await fs.writeFile(resolve(record.report.source, 'sample.stdout'), 'modified after capture');
    assert.match(await fs.readFile(snapshot, 'utf8'), /PHASE_MS 8/);
    assert.match(benchmarkSummary(record), /not Lisp allocation/);
    assert.match(record.report.files[0].sha256, /^[a-f0-9]{64}$/);
    assert.throws(() => reportDirectory('Evidence: '+folder+'/evidence-a/../secret', project.benchmarks[0].report));
    assert.throws(() => reportDirectory(folder+'/evidence-a '+folder+'/evidence-b', project.benchmarks[0].report));
  } finally { await fs.rm(folder, { recursive: true }); }
});

test('missing benchmark metrics and report symlinks fail without inventing results', async () => {
  const folder = await temporaryDirectory('wdos-benchmark-refuse-');
  try {
    await fs.writeFile(resolve(folder, 'run.mjs'), 'console.log("runner succeeded but no measurement");');
    const project = normalizeProject({ format: 1, benchmarks: [{
      name: 'Missing evidence', runner: 'run.mjs', workload: 'one explicit run', methodology: 'finite fixture',
      measurements: [{ name: 'RSS', kind: 'json-field', field: 'maxRSSKiB', unit: 'KiB', scope: 'child RSS' }],
    }] }, folder, defaultRoot);
    const options = { project, suite: project.benchmarks[0], nodePath: process.execPath, storage: resolve(folder, 'records') };
    const record = await executeSuite(options);
    assert.equal(record.status, 0); assert.equal(record.outcome, 'failed');
    assert.equal(record.measurements[0].available, false);
    assert.deepEqual(record.measurements[0].values, []);
    await fs.mkdir(resolve(folder, 'evidence-real'));
    await fs.writeFile(resolve(folder, 'evidence-real/data.json'), '{}');
    await fs.symlink('evidence-real', resolve(folder, 'evidence-link'));
    await fs.writeFile(resolve(folder, 'run.mjs'), "console.log('Evidence: '+process.cwd()+'/evidence-link');");
    options.suite = { ...options.suite, report: { root: folder, directoryPrefix: 'evidence-', files: ['data.json'] } };
    const refused = await executeSuite(options);
    assert.equal(refused.outcome, 'failed'); assert.match(refused.report.errors.join(' '), /symlink/i);
  } finally { await fs.rm(folder, { recursive: true }); }
});

test('explicit unsupported host cases stay separate and never launch a runner', async () => {
  const project = normalizeProject({ format: 1, testSuites: [{
    name: 'Reference CLI', runner: 'missing.mjs', vm: 'reference', unsupportedReason: 'Runner CLI coverage is compiled-only',
  }] }, '/no-workspace', defaultRoot);
  const result = await executeSuite({ project, suite: project.testSuites[0],
    nodePath: '/must-not-launch', storage: '/must-not-create' });
  assert.equal(result.outcome, 'unsupported');
  assert.match(result.message, /compiled-only/);
  assert.equal(result.directory, undefined);
});

test('benchmark configuration refuses unbounded, ambiguous or undeclared evidence', () => {
  const base = { name: 'Controlled', runner: 'run.mjs', workload: 'one', methodology: 'finite' };
  for (const changes of [
    { measurements: null }, { vm: null }, { args: null }, { files: null },
    { report: { root: '.', directoryPrefix: 'evidence-', files: ['out.txt'] } },
    { report: { root: '/tmp', directoryPrefix: '../', files: ['out.txt'] } },
    { report: { root: '/tmp', directoryPrefix: 'evidence-', files: ['../out.txt'] } },
    { measurements: [{ name: 'x', source: 'report:secret', kind: 'text', unit: 'raw', scope: 'fixture' }] },
    { measurements: [{ name: 'x', kind: 'text', prefix: Array(9).fill('x'), unit: 'raw', scope: 'fixture' }] },
  ]) assert.throws(() => normalizeProject({ format: 1, benchmarks: [{ ...base, ...changes }] }, '/project', defaultRoot));
});
