'use strict';
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const { diskBridge } = require('../../src/node/disk.mjs');
const { stopTree } = require('./test-execution');
const { appPath } = require('../../src/app/bundle.js');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const SITE_LIMIT = 32 * 1024 * 1024, OUTPUT_LIMIT = 4 * 1024 * 1024;

async function readBounded(file, limit) {
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > limit) throw new Error('Publisher snapshot file exceeds its regular-file/byte limit');
    const bytes = Buffer.alloc(info.size); let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error('Publisher snapshot input shrank during read');
      offset += bytesRead;
    }
    if ((await handle.read(Buffer.alloc(1), 0, 1, offset)).bytesRead) throw new Error('Publisher snapshot input grew during read');
    return bytes;
  } finally { await handle.close(); }
}
async function noSymlinkParents(file) {
  const absolute = path.resolve(file), root = path.parse(absolute).root;
  let current = root;
  for (const part of absolute.slice(root.length).split(path.sep)) {
    if (!part) continue;
    current = path.join(current, part);
    if ((await fs.lstat(current)).isSymbolicLink()) throw new Error('Publisher snapshot symlinks are refused');
  }
}
async function reserve(storage, create = true) {
  await fs.mkdir(storage, { recursive: true });
  const entries = await fs.readdir(storage, { withFileTypes: true });
  if (create && entries.length >= 64) throw new Error('64 publisher plans retained; archive/remove explicitly before preparing more');
  let bytes = 0, files = 0;
  async function count(directory, depth = 0) {
    if (depth > 18) throw new Error('Publisher storage depth exceeds its limit');
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const name = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error('Publisher storage symlink refused');
      if (entry.isDirectory()) await count(name, depth + 1);
      else {
        if (!entry.isFile() || ++files > 131072) throw new Error('Publisher storage entry limit exceeded');
        bytes += (await fs.lstat(name)).size;
      }
    }
  }
  await count(storage);
  const budget = create ? SITE_LIMIT + 2 * OUTPUT_LIMIT + 1024 * 1024 : OUTPUT_LIMIT + 1024 * 1024;
  if (bytes + budget > 128 * 1024 * 1024)
    throw new Error('Publisher plans exceed 128 MiB budget; archive/remove explicitly');
  return create ? fs.mkdtemp(path.join(storage, 'plan-')) : undefined;
}
async function captureSite(source, target, inventory, signal) {
  if (!Array.isArray(inventory) || !inventory.length || inventory.length > 2048) throw new Error('Invalid shipping inventory');
  const expected = new Map(), directories = new Set(['']);
  let expectedBytes = 0;
  for (const file of inventory) {
    appPath(file.path);
    if (expected.has(file.path) || !Number.isSafeInteger(file.size) || file.size < 0 ||
        !/^[a-f0-9]{64}$/.test(file.sha256)) throw new Error('Invalid shipping inventory entry');
    expectedBytes += file.size;
    if (expectedBytes > SITE_LIMIT) throw new Error('Publisher site snapshot exceeds 32 MiB');
    expected.set(file.path, file);
    const parts = file.path.split('/');
    for (let i = 1; i < parts.length; i++) directories.add(parts.slice(0, i).join('/'));
  }
  if (!expected.has('index.html')) throw new Error('Accepted static package has no index.html');
  await noSymlinkParents(source);
  const found = new Set(); let directoryCount = 0;
  async function walk(relative = '', depth = 0) {
    if (signal.aborted) throw new Error('Publisher preparation cancelled');
    if (depth > 16 || ++directoryCount > 2048) throw new Error('Publisher site depth/directory limit exceeded');
    if (!directories.has(relative)) throw new Error('Static package has an unexpected directory: ' + relative);
    const entries = await fs.readdir(path.join(source, relative), { withFileTypes: true });
    if (entries.length > 2048) throw new Error('Publisher directory entry limit exceeded');
    await fs.mkdir(path.join(target, relative), { recursive: true });
    for (const entry of entries) {
      const name = relative ? relative + '/' + entry.name : entry.name;
      if (entry.isSymbolicLink() || entry.name.startsWith('.')) throw new Error('Publisher site hidden/symlink entry refused: ' + name);
      if (entry.isDirectory()) await walk(name, depth + 1);
      else {
        const file = expected.get(name);
        if (!entry.isFile() || !file) throw new Error('Static package has an unexpected file: ' + name);
        let bytes;
        try { bytes = await readBounded(path.join(source, name), file.size); }
        catch (error) { throw new Error('Static package changed since accepted build or is unreadable: ' + name + ' (' + error.message + ')'); }
        if (bytes.length !== file.size || sha(bytes) !== file.sha256) throw new Error('Static package changed since accepted build: ' + name);
        await fs.writeFile(path.join(target, name), bytes, { flag: 'wx' }); found.add(name);
      }
    }
  }
  await walk();
  if (found.size !== expected.size) throw new Error('Static package has missing shipping files');
  return sha(JSON.stringify([...expected.values()].sort((a, b) => a.path.localeCompare(b.path))));
}
async function verifyPlan(plan, signal) {
  await noSymlinkParents(plan.directory);
  const scratch = await fs.mkdtemp(path.join(plan.directory, '.verify-'));
  try {
    const digest = await captureSite(plan.site, scratch, plan.inventory, signal);
    if (digest !== plan.siteSha256 || sha(await readBounded(plan.runner, OUTPUT_LIMIT)) !== plan.runnerSha256)
      throw new Error('Frozen publisher plan changed');
  } finally { await fs.rm(scratch, { recursive: true, force: true }); }
}

class PublisherManager {
  constructor({ busy = () => false } = {}) {
    this.busy = busy; this.active = false; this.closed = false; this.plans = new Map(); this.records = new Map();
    this.approvals = new WeakMap(); this.dryCompleted = new WeakMap();
  }
  job(action) {
    if (this.closed || this.active || this.busy()) return Promise.reject(new Error('Another wdos execution job is active or closed'));
    this.active = true; this.abort = new AbortController();
    this.current = Promise.resolve().then(() => action(this.abort.signal)).finally(() => { this.active = false; });
    return this.current;
  }
  prepare({ project, publisher, built, storage }) {
    return this.job(async signal => {
      const directory = await reserve(storage);
      const plan = { id: crypto.randomUUID(), directory, site: path.join(directory, 'site'),
        runner: path.join(directory, 'publisher.mjs'), originalRunner: publisher.runner,
        publisher: publisher.name, package: publisher.package, repository: publisher.repository,
        appName: publisher.appName, slug: publisher.slug, wait: publisher.wait, timeoutMs: publisher.timeoutMs,
        workspace: project.workspace, projectFingerprint: project.fingerprint, buildReceipt: built.directory,
        runtime: built.runtime, inventory: built.result?.build?.shipping ? JSON.parse(JSON.stringify(built.result.build.shipping)) : undefined,
        prepared: new Date().toISOString(), outcome: 'failed', runs: [] };
      try {
        if (built.outcome !== 'passed' || built.package !== publisher.package || !built.result?.build)
          throw new Error('Publisher must select the last accepted configured package build');
        const runner = await diskBridge(project.workspace).read(publisher.runner);
        plan.runnerSha256 = sha(runner);
        await fs.writeFile(plan.runner, runner, { flag: 'wx' });
        plan.siteSha256 = await captureSite(built.out, plan.site, plan.inventory, signal);
        plan.outcome = 'prepared'; this.plans.set(plan.id, plan);
        if (this.plans.size > 64) this.plans.delete(this.plans.keys().next().value);
      } catch (error) { plan.error = error.message; plan.outcome = signal.aborted ? 'cancelled' : 'failed'; }
      await fs.writeFile(path.join(directory, 'plan.json'), JSON.stringify(plan, null, 2));
      this.records.set(plan.id, plan);
      if (this.records.size > 64) this.records.delete(this.records.keys().next().value);
      return plan;
    });
  }
  ready(project, publisher, built) {
    const plan = [...this.plans.values()].reverse().find(plan => plan.publisher === publisher.name &&
      plan.workspace === project.workspace && plan.projectFingerprint === project.fingerprint && plan.buildReceipt === built.directory);
    if (!plan || plan.dryRun?.outcome !== 'passed' || plan.liveAttemptedAfterDryRun ||
        performance.now() - (this.dryCompleted.get(plan) ?? -Infinity) > 15 * 60 * 1000)
      throw new Error('Run an explicit successful publisher dry-run for this build/configuration first (valid for 15 minutes and one live attempt)');
    return plan;
  }
  authorize(plan) {
    if (this.active || this.closed || this.plans.get(plan.id) !== plan || plan.dryRun?.outcome !== 'passed' ||
        plan.liveAttemptedAfterDryRun || performance.now() - (this.dryCompleted.get(plan) ?? -Infinity) > 15 * 60 * 1000)
      throw new Error('Publisher plan is not ready for live confirmation');
    const grant = { issued: performance.now(), token: Symbol('live publication') };
    this.approvals.set(plan, grant); return grant;
  }
  run({ plan, mode, nodePath, grant }) {
    if (!['dry-run', 'live'].includes(mode) || this.plans.get(plan.id) !== plan) return Promise.reject(new Error('Unknown publisher plan/mode'));
    if (mode === 'live') {
      if (!grant || this.approvals.get(plan) !== grant || performance.now() - grant.issued > 15 * 60 * 1000)
        return Promise.reject(new Error('Live publication requires fresh one-use confirmation'));
      this.approvals.delete(plan);
    }
    return this.job(async signal => {
      const record = { mode, repository: plan.repository, slug: plan.slug, outcome: 'failed',
        started: new Date().toISOString(), mayHaveRemoteChanges: false };
      try {
        if (plan.runs.length >= 16) throw new Error('Publisher plan reached 16 retained executions; prepare explicitly again');
        if (mode === 'live') plan.liveAttemptedAfterDryRun = true;
        await reserve(path.dirname(plan.directory), false);
        await verifyPlan(plan, signal);
        if (signal.aborted) throw new Error('Publisher execution cancelled before issue');
        const args = [plan.site, plan.appName, '--repo', plan.repository];
        if (mode === 'dry-run') args.push('--dry-run');
        else if (plan.wait) args.push('--wait');
        const result = await this.child(nodePath, plan.runner, args, plan, signal, () => { record.mayHaveRemoteChanges = mode === 'live'; });
        Object.assign(record, { status: result.status, signal: result.signal, reason: result.reason });
        const stem = 'run-' + plan.runs.length;
        await fs.writeFile(path.join(plan.directory, stem + '.stdout.txt'), result.stdout);
        await fs.writeFile(path.join(plan.directory, stem + '.stderr.txt'), result.stderr);
        record.stdout = stem + '.stdout.txt'; record.stderr = stem + '.stderr.txt';
        record.outcome = signal.aborted ? 'cancelled' : !result.reason && result.status === 0 ? 'passed' : 'failed';
        record.message = result.reason || (result.status === 0 ? 'Configured publisher completed; inspect retained output for deployment evidence'
          : 'Configured publisher failed; inspect retained output');
      } catch (error) { record.outcome = signal.aborted ? 'cancelled' : 'failed'; record.message = error.message; }
      if (mode === 'dry-run') {
        plan.dryRun = record; plan.liveAttemptedAfterDryRun = false;
        if (record.outcome === 'passed') this.dryCompleted.set(plan, performance.now());
      }
      plan.runs.push(record);
      await fs.writeFile(path.join(plan.directory, 'plan.json'), JSON.stringify(plan, null, 2));
      return { plan, record };
    });
  }
  child(nodePath, runner, args, plan, signal, issued) {
    return new Promise(resolve => {
      const child = cp.spawn(nodePath, ['--max-old-space-size=256', runner, ...args], { cwd: plan.directory,
        stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
      this.process = child; issued();
      const chunks = { stdout: [], stderr: [] }; let bytes = 0, reason, done = false, force, cleanup;
      const finish = (status, nativeSignal) => {
        if (done) return; done = true;
        clearTimeout(deadline); clearTimeout(force); clearTimeout(cleanup); signal.removeEventListener('abort', cancel);
        stopTree(child, true); if (this.process === child) this.process = null;
        resolve({ status, signal: nativeSignal, reason,
          stdout: Buffer.concat(chunks.stdout).toString('utf8'), stderr: Buffer.concat(chunks.stderr).toString('utf8') });
      };
      const stop = message => {
        if (reason) return; reason = message; stopTree(child);
        force = setTimeout(() => stopTree(child, true), 500); cleanup = setTimeout(() => finish(null, 'cleanup-deadline'), 1500);
      };
      const cancel = () => stop('Publisher execution cancelled; issued remote work may already have completed');
      for (const category of ['stdout', 'stderr']) child[category].on('data', data => {
        const room = OUTPUT_LIMIT - bytes, accepted = data.subarray(0, Math.max(0, room));
        bytes += accepted.length; if (accepted.length) chunks[category].push(accepted);
        if (accepted.length < data.length) stop('Publisher output exceeds 4 MiB');
      });
      child.on('error', error => { reason = error.message; finish(null, null); });
      child.on('close', finish);
      const deadline = setTimeout(() => stop('Publisher exceeded configured deadline; remote effects are not rolled back'), plan.timeoutMs);
      signal.addEventListener('abort', cancel, { once: true }); if (signal.aborted) cancel();
    });
  }
  cancel() { this.abort?.abort(); }
  status() { return { active: this.active, plans: JSON.parse(JSON.stringify([...this.records.values()])) }; }
  async dispose() { this.closed = true; this.cancel(); await this.current?.catch(() => {}); }
}
function publisherSummary(plan, record = plan.runs.at(-1)) {
  return ['Publisher: ' + plan.publisher, 'Target: ' + plan.repository + '/' + plan.slug,
    'Package: ' + plan.package, 'Build receipt: ' + plan.buildReceipt, 'Runtime: ' + plan.runtime,
    'Runner: ' + plan.originalRunner + ' SHA-256 ' + plan.runnerSha256,
    'Frozen site SHA-256: ' + plan.siteSha256, 'Plan: ' + plan.directory,
    'Outcome: ' + (record?.outcome ?? plan.outcome), 'Mode: ' + (record?.mode ?? 'local preparation only'),
    record?.message ?? plan.error ?? '', 'stdout: ' + (record?.stdout ?? 'none'), 'stderr: ' + (record?.stderr ?? 'none'),
    '', 'Dry-run passes --dry-run to the explicitly configured trusted generic publisher.',
    'It may query GitHub and clone/stage a fresh repository; it is not offline packaging.',
    'Live execution requires separate modal commit/push confirmation. Root .nojekyll may be added.',
    record?.mayHaveRemoteChanges ? 'Remote effects may already exist, even after cancellation/failure. No rollback or automatic retry.' : '',
    'The generic publisher rechecks managed destination, Pages branch/path and concurrent push safety.',
    'Configured host code is trusted, not sandboxed. Original output/source/failed plans are never silently deleted.',
  ].join('\n');
}
module.exports = { PublisherManager, publisherSummary, captureSite };
