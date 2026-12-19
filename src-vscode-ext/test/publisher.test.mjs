// Local synthetic accepted site/runner only. These tests never run gh/git,
// contact GitHub, publish a page or turn mock status into remote certification.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { temporaryDirectory } from './fixtures.mjs';
import { defaultRoot } from '../src/runtime.mjs';
const require = createRequire(import.meta.url);
const { normalizeProject } = require('../src/project.js');
const { PublisherManager, publisherSummary } = require('../src/publisher.js');
const { confirmPublisher } = require('../src/publisher-confirm.js');
const sha = value => createHash('sha256').update(value).digest('hex');
async function fixture() {
  const folder = await temporaryDirectory('wdos-publisher-fixture-');
  const site = resolve(folder, 'built'), log = resolve(folder, 'mock-arguments.jsonl');
  await fs.mkdir(site);
  const files = [['index.html', '<p>Synthetic fixture</p>'], ['application.json', '{}'], ['notices.txt', 'Synthetic notice']];
  for (const [name, text] of files) await fs.writeFile(resolve(site, name), text);
  await fs.writeFile(resolve(folder, 'publish-app.mjs'), `import fs from 'node:fs';
    fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(process.argv.slice(2))+'\\n');
    console.log(process.argv.includes('--dry-run')?'Synthetic dry-run: no GitHub':'Synthetic live routing only: no GitHub');`);
  const project = normalizeProject({ format: 1, packages: [{ name: 'Package', manifest: 'source.app.json' }],
    publishers: [{ name: 'Configured', runner: 'publish-app.mjs', package: 'Package',
      repository: 'test-owner/test-site', appName: 'Test Application' }] }, folder, defaultRoot);
  const built = { package: 'Package', outcome: 'passed', directory: 'synthetic-build-receipt', out: site,
    runtime: sha('synthetic runtime only'), result: { build: { shipping: files.map(([path, text]) => ({
      path, size: Buffer.byteLength(text), sha256: sha(text),
    })) } } };
  const manager = new PublisherManager();
  return { folder, site, log, project, publisher: project.publishers[0], built, manager, storage: resolve(folder, 'plans') };
}
test('publisher config requires explicit package/repository/app name and refuses shell fields', () => {
  const base = { name: 'P', runner: 'publish-app.mjs', package: 'Pkg', repository: 'owner/site', appName: 'My App' };
  const config = publishers => ({ format: 1, packages: [{ name: 'Pkg', manifest: 'one.app.json' }], publishers });
  assert.equal(normalizeProject(config([base]), '/project', defaultRoot).publishers[0].slug, 'my-app');
  for (const changes of [{ repository: undefined }, { repository: 'https://github.com/owner/site' }, { repository: 'owner/site.git' },
    { repository: 'owner/../site' }, { package: 'unknown' }, { appName: '--repo' }, { appName: '../site' },
    { runner: '../publish.mjs' }, { runner: 'publish.sh' }, { shell: 'git push' }, { wait: 'yes' }, { timeoutMs: 900001 }])
    assert.throws(() => normalizeProject(config([{ ...base, ...changes }]), '/project', defaultRoot));
});
test('publisher preparation is local, frozen, exact and never executes its runner', async () => {
  const f = await fixture();
  try {
    const plan = await f.manager.prepare(f);
    assert.equal(plan.outcome, 'prepared', plan.error);
    await assert.rejects(fs.stat(f.log), /ENOENT/);
    await fs.writeFile(resolve(f.site, 'index.html'), 'later mutable output');
    assert.equal(await fs.readFile(resolve(plan.site, 'index.html'), 'utf8'), '<p>Synthetic fixture</p>');
    const status = f.manager.status(); status.plans[0].repository = 'different/target';
    assert.equal(f.manager.status().plans[0].repository, 'test-owner/test-site');
    assert.match(publisherSummary(plan), /test-owner\/test-site\/test-application/);
    const extra = await f.manager.prepare(f);
    assert.equal(extra.outcome, 'failed');
    assert.match(extra.error, /changed since accepted/);
    assert.equal(JSON.parse(await fs.readFile(resolve(extra.directory, 'plan.json'))).outcome, 'failed');
  } finally { await f.manager.dispose(); await fs.rm(f.folder, { recursive: true }); }
});
test('dry-run and one-use live grant route argv without defaults, retries or shell interpretation', async () => {
  const f = await fixture();
  try {
    const plan = await f.manager.prepare(f);
    assert.throws(() => f.manager.ready(f.project, f.publisher, f.built), /dry-run/);
    await assert.rejects(f.manager.run({ plan, mode: 'live', nodePath: process.execPath, grant: { issued: performance.now() } }), /confirmation/);
    const dry = await f.manager.run({ plan, mode: 'dry-run', nodePath: process.execPath });
    assert.equal(dry.record.outcome, 'passed', dry.record.message);
    assert.equal(dry.record.mayHaveRemoteChanges, false);
    const ready = f.manager.ready(f.project, f.publisher, f.built), grant = f.manager.authorize(ready);
    const live = await f.manager.run({ plan: ready, mode: 'live', grant, nodePath: process.execPath });
    assert.equal(live.record.outcome, 'passed', live.record.message);
    assert.equal(live.record.mayHaveRemoteChanges, true, 'conservative flag, not a claim that the synthetic runner wrote remotely');
    await assert.rejects(f.manager.run({ plan, mode: 'live', grant, nodePath: process.execPath }), /confirmation/);
    assert.throws(() => f.manager.ready(f.project, f.publisher, f.built), /dry-run/);
    const calls = (await fs.readFile(f.log, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(calls[0], [plan.site, 'Test Application', '--repo', 'test-owner/test-site', '--dry-run']);
    assert.deepEqual(calls[1], [plan.site, 'Test Application', '--repo', 'test-owner/test-site']);
    assert.equal(calls.length, 2);
    assert.ok(live.record.stdout && live.record.stderr);
  } finally { await f.manager.dispose(); await fs.rm(f.folder, { recursive: true }); }
});
test('frozen-plan tampering refuses before runner issue and preserves failure history', async () => {
  const f = await fixture();
  try {
    const plan = await f.manager.prepare(f);
    await fs.writeFile(resolve(plan.site, 'application.json'), '{"changed":true}');
    const result = await f.manager.run({ plan, mode: 'dry-run', nodePath: process.execPath });
    assert.equal(result.record.outcome, 'failed');
    assert.match(result.record.message, /changed since accepted/);
    await assert.rejects(fs.stat(f.log), /ENOENT/);
    assert.equal(JSON.parse(await fs.readFile(resolve(plan.directory, 'plan.json'))).runs.length, 1);
  } finally { await f.manager.dispose(); await fs.rm(f.folder, { recursive: true }); }
});
test('live confirmation is modal, target-bearing, explicit and cancellation-safe', async () => {
  const calls = [], plan = { repository: 'owner/site', slug: 'named-app' };
  let answer;
  const vscode = { window: { async showWarningMessage(...args) { calls.push(args); return answer; } } };
  assert.equal(await confirmPublisher(vscode, plan, 'live'), false);
  assert.equal(calls[0][1].modal, true); assert.match(calls[0][0], /owner\/site\/named-app/);
  assert.match(calls[0][0], /nojekyll/); assert.match(calls[0][0], /cannot roll back/);
  answer = 'Commit and Push'; assert.equal(await confirmPublisher(vscode, plan, 'live'), true);
  answer = 'Run Publisher Dry-run'; assert.equal(await confirmPublisher(vscode, plan, 'dry-run'), true);
  assert.match(calls.at(-1)[0], /query GitHub/);
  await assert.rejects(confirmPublisher(vscode, plan, 'automatic'), /Unknown/);
});
test('publisher cancellation stops an actual local child and preserves uncertain live outcome', async () => {
  const f = await fixture();
  try {
    await fs.writeFile(resolve(f.folder, 'publish-app.mjs'), `if(!process.argv.includes('--dry-run'))setInterval(()=>{},100);`);
    const plan = await f.manager.prepare(f);
    await f.manager.run({ plan, mode: 'dry-run', nodePath: process.execPath });
    const grant = f.manager.authorize(plan);
    const pending = f.manager.run({ plan, mode: 'live', grant, nodePath: process.execPath });
    const deadline = Date.now() + 5000;
    while (!f.manager.process && f.manager.active && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(f.manager.process);
    f.manager.cancel();
    const result = await pending;
    assert.equal(result.record.outcome, 'cancelled');
    assert.equal(result.record.mayHaveRemoteChanges, true);
    assert.equal(f.manager.process, null);
    assert.equal(JSON.parse(await fs.readFile(resolve(plan.directory, 'plan.json'))).runs[1].outcome, 'cancelled');
  } finally { await f.manager.dispose(); await fs.rm(f.folder, { recursive: true }); }
});
test('publisher preparation refuses unexpected/linked files and oversize inventories before issue', async () => {
  const f = await fixture();
  try {
    await fs.writeFile(resolve(f.site, 'unexpected.txt'), 'not in accepted shipping');
    const unexpected = await f.manager.prepare(f);
    assert.equal(unexpected.outcome, 'failed'); assert.match(unexpected.error, /unexpected file/);
    await fs.unlink(resolve(f.site, 'unexpected.txt'));
    await fs.symlink('index.html', resolve(f.site, 'linked.html'));
    const linked = await f.manager.prepare(f);
    assert.equal(linked.outcome, 'failed'); assert.match(linked.error, /symlink/);
    await fs.unlink(resolve(f.site, 'linked.html'));
    const huge = { ...f.built, result: { build: { shipping: [
      { path: 'index.html', size: 32 * 1024 * 1024 + 1, sha256: sha('not read') },
    ] } } };
    const oversized = await f.manager.prepare({ ...f, built: huge });
    assert.equal(oversized.outcome, 'failed'); assert.match(oversized.error, /32 MiB/);
    await assert.rejects(fs.stat(f.log), /ENOENT/);
    assert.equal(f.manager.status().plans.length, 3, 'failed plans stay visible');
  } finally { await f.manager.dispose(); await fs.rm(f.folder, { recursive: true }); }
});
