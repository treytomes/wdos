'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const { diskBridge } = require('../../src/node/disk.mjs');
const { readToolchain } = require('./toolchain.mjs');
const { captureBenchmark } = require('./benchmark-evidence');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const OUTPUT_LIMIT = 4 * 1024 * 1024;

// Runner code is explicit trusted host code, not a Lisp sandbox. Never import it
// during discovery or synthesize evaluator flags a runner does not support.
async function sourceHashes(project, suite) {
  const bridge = diskBridge(project.workspace), hashes = {};
  let total = 0;
  for (const file of suite.files) {
    const bytes = await bridge.read(file);
    total += bytes.length;
    if (total > 16 * 1024 * 1024) throw new Error('Suite hash inputs exceed 16 MiB');
    hashes[file] = sha(bytes);
  }
  return hashes;
}
function stopTree(child, force = false) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    cp.spawn('taskkill', ['/PID', String(child.pid), '/T', ...(force ? ['/F'] : [])],
      { stdio: 'ignore', windowsHide: true }).on('error', () => {});
  } else {
    try { process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM'); }
    catch (error) { if (error.code !== 'ESRCH') child.kill(force ? 'SIGKILL' : 'SIGTERM'); }
  }
}
async function reserveArtifact(storage, report = false, extraBytes = 0) {
  if (!Number.isSafeInteger(extraBytes) || extraBytes < 0 || extraBytes > 16 * 1024 * 1024) throw new Error('Invalid artifact reservation');
  await fs.mkdir(storage, { recursive: true });
  const entries = await fs.readdir(storage, { withFileTypes: true });
  let total = 0;
  if (entries.length >= 128) throw new Error('128 test artifacts retained; archive/remove runs explicitly before running more');
  for (const entry of entries) {
    if (!entry.isDirectory()) throw new Error('Unexpected file in test artifact storage');
    for (const name of await fs.readdir(path.join(storage, entry.name))) {
      const stat = await fs.lstat(path.join(storage, entry.name, name));
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Unexpected artifact storage entry');
      total += stat.size;
    }
  }
  if (total + OUTPUT_LIMIT + (report ? OUTPUT_LIMIT : 0) + 1024 * 1024 + extraBytes > 64 * 1024 * 1024)
    throw new Error('Test artifacts exceed 64 MiB budget; archive/remove runs explicitly');
  return fs.mkdtemp(path.join(storage, 'run-'));
}
async function executeSuite({ project, suite, nodePath, storage, signal, onOutput = () => {} }) {
  if (suite.unsupportedReason) return { suite: suite.name, vm: suite.vm, outcome: 'unsupported',
    message: suite.unsupportedReason };
  if (signal?.aborted) return { suite: suite.name, vm: suite.vm, kind: suite.kind,
    workload: suite.workload, methodology: suite.methodology, outcome: 'cancelled', message: 'Cancelled before execution' };
  const directory = await reserveArtifact(storage, Boolean(suite.report));
  const record = { format: 1, suite: suite.name, vm: suite.vm, runner: suite.runner, args: suite.args,
    workspace: project.workspace, projectFingerprint: project.fingerprint, runtimeRoot: project.runtimeRoot, nodePath,
    started: new Date().toISOString(), timeoutMs: suite.timeoutMs, directory,
    host: 'explicit Node runner (not a sandbox)', outcome: 'failed', evidence: [] };
  const started = performance.now();
  let child, forceTimer, settleTimer, deadline, outputBytes = 0, reason;
  const handles = [];
  try {
    record.sources = await sourceHashes(project, suite);
    record.runtime = readToolchain(project.runtimeRoot).fingerprint;
    handles.push(await fs.open(path.join(directory, 'stdout.txt'), 'wx'), await fs.open(path.join(directory, 'stderr.txt'), 'wx'));
    if (signal?.aborted) throw new Error('Cancelled before runner startup');
    let writes = Promise.resolve();
    const result = await new Promise(resolve => {
      let settled = false;
      const finish = value => {
        if (settled) return;
        settled = true; clearTimeout(deadline); clearTimeout(settleTimer);
        resolve(value);
      };
      const stop = why => {
        if (reason) return;
        reason = why; stopTree(child);
        forceTimer = setTimeout(() => stopTree(child, true), 500);
        settleTimer = setTimeout(() => finish({ status: null, signal: 'cleanup-deadline' }), 1500);
      };
      record.cancel = () => stop('cancelled');
      child = cp.spawn(nodePath, ['--require', path.join(__dirname, 'test-runner.cjs'), path.resolve(project.workspace, suite.runner), ...suite.args],
        { cwd: project.workspace, env: { ...process.env, WDOS_ROOT: project.runtimeRoot },
          stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
      for (const [stream, category, handle] of [[child.stdout, 'stdout', handles[0]], [child.stderr, 'stderr', handles[1]]]) {
        const decoder = new TextDecoder();
        stream.on('data', bytes => {
          const room = OUTPUT_LIMIT - outputBytes;
          const accepted = bytes.subarray(0, Math.max(0, room));
          outputBytes += accepted.length;
          if (accepted.length) {
            writes = writes.then(() => handle.write(accepted)).catch(error => stop('artifact-write: ' + error.message));
            onOutput({ category, text: decoder.decode(accepted, { stream: true }) });
          }
          if (accepted.length < bytes.length) stop('output-limit');
        });
        stream.on('end', () => { const text = decoder.decode(); if (text) onOutput({ category, text }); });
      }
      child.on('error', error => { reason = 'startup: ' + error.message; finish({ status: null, signal: null }); });
      child.on('close', (status, signal) => finish({ status, signal }));
      signal?.addEventListener('abort', record.cancel, { once: true });
      if (signal?.aborted) record.cancel();
      deadline = setTimeout(() => stop('timeout'), suite.timeoutMs);
    });
    // Kill any surviving descendants even after the direct runner has exited.
    stopTree(child, true);
    await writes;
    Object.assign(record, result, { outputBytes });
    const after = await sourceHashes(project, suite);
    const drift = JSON.stringify(after) !== JSON.stringify(record.sources) ||
      readToolchain(project.runtimeRoot).fingerprint !== record.runtime;
    record.outcome = reason === 'cancelled' ? 'cancelled' : !reason && result.status === 0 && !drift ? 'passed' : 'failed';
    record.message = drift ? 'Runtime or explicit source hashes changed during the run'
      : reason || (result.status === 0 ? 'Runner exited successfully' : 'Runner failed (status ' + result.status + ')');
  } catch (error) {
    record.outcome = signal?.aborted ? 'cancelled' : 'failed'; record.message = error.message;
  } finally {
    clearTimeout(deadline); clearTimeout(forceTimer); clearTimeout(settleTimer);
    signal?.removeEventListener('abort', record.cancel); delete record.cancel;
    stopTree(child, true);
    await Promise.all(handles.map(handle => handle.close()));
    record.wallMs = performance.now() - started;
    const stdout = await fs.readFile(path.join(directory, 'stdout.txt'), 'utf8').catch(() => '');
    const stderr = await fs.readFile(path.join(directory, 'stderr.txt'), 'utf8').catch(() => '');
    record.evidence = evaluatorEvidence(stdout);
    record.location = assertionLocation(stderr, project.workspace) ?? assertionLocation(stdout, project.workspace);
    await captureBenchmark(record, suite, { stdout, stderr });
    await fs.writeFile(path.join(directory, 'result.json'), JSON.stringify(record, null, 2) + '\n');
  }
  return record;
}

// Labels are evidence supplied by the runner, not independent VM pass verdicts.
function evaluatorEvidence(text) {
  return text.split(/\r?\n/).filter(line => /^(?:Compiled|Reference|compiled|reference)(?:[:/ ]|$)/.test(line)).slice(0, 128);
}
function assertionLocation(text, workspace) {
  for (const line of text.split(/\r?\n/)) {
    const candidate = line.trim().replace(/^at\s+/, '').replace(/^[^(]+\((.*)\)$/, '$1');
    const match = /^(.+?\.(?:lisp|mjs|cjs|js)):(\d+)(?::(\d+))?$/.exec(candidate);
    if (!match) continue;
    const file = path.resolve(workspace, match[1].replace(/^file:\/\//, ''));
    const relative = path.relative(workspace, file);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) continue;
    return { file, line: Math.max(0, Number(match[2]) - 1), column: Math.max(0, Number(match[3] ?? 1) - 1) };
  }
  return null;
}
class SuiteQueue {
  constructor() { this.tail = Promise.resolve(); this.controllers = new Set(); this.closed = false; }
  run(options) {
    if (this.closed || this.controllers.size >= 128) return Promise.reject(new Error('Test queue is closed/full'));
    const controller = new AbortController(); this.controllers.add(controller);
    const cancel = () => controller.abort();
    options.signal?.addEventListener('abort', cancel, { once: true });
    if (options.signal?.aborted) cancel();
    const job = this.tail.catch(() => {}).then(() => executeSuite({ ...options, signal: controller.signal }));
    this.tail = job;
    return job.finally(() => { this.controllers.delete(controller); options.signal?.removeEventListener('abort', cancel); });
  }
  async dispose() { this.closed = true; for (const controller of this.controllers) controller.abort(); await this.tail.catch(() => {}); }
}
module.exports = { executeSuite, SuiteQueue, sourceHashes, evaluatorEvidence, assertionLocation, reserveArtifact, stopTree };
