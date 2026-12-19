'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const { snapshotRuntime } = require('./preview');
const { reserveArtifact, stopTree } = require('./test-execution');
const { diskBridge } = require('../../src/node/disk.mjs');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

class PackageManager {
  constructor({ server, busy = () => false }) {
    this.server = server; this.busy = busy; this.records = new Map(); this.active = false; this.closed = false;
  }
  run(options) {
    if (this.closed || this.active || this.busy() || options.mode === 'build' && this.built?.leases)
      return Promise.reject(new Error('A wdos execution/packaging job is already active or closed'));
    this.active = true; this.abort = new AbortController();
    this.current = this.execute(options, this.abort.signal).finally(() => { this.active = false; });
    return this.current;
  }
  async execute({ project, entry, mode, nodePath, storage, expected }, signal) {
    if (!['inspect', 'build'].includes(mode)) throw new Error('Unknown package mode');
    const directory = await reserveArtifact(storage, true, 4 * 1024 * 1024);
    const record = { format: 1, mode, package: entry.name, source: project.sourceRoot,
      manifest: entry.manifest, manifestBase: entry.manifestBase, directory, outcome: 'failed',
      started: new Date().toISOString() };
    let runtime, retained = false;
    try {
      const workspace = diskBridge(project.workspace);
      const relative = path.relative(project.workspace, project.sourceRoot).split(path.sep).join('/');
      if ((await workspace.stat(relative)).kind !== 'dir') throw new Error('Package sourceRoot must be a confined directory');
      const manifestRoot = entry.manifestBase === 'runtime' ? project.runtimeRoot : project.workspace;
      const bytes = await diskBridge(manifestRoot).read(entry.manifest);
      record.manifestSha256 = hash(bytes);
      const manifest = path.join(directory, 'input.app.json');
      await fs.writeFile(manifest, bytes, { flag: 'wx' });
      if (signal.aborted) throw new Error('Packaging cancelled');
      runtime = await snapshotRuntime(project.runtimeRoot, { packaging: true });
      record.runtime = runtime.toolchain.fingerprint;
      if (signal.aborted) throw new Error('Packaging cancelled');
      const args = [this.server, '--runtime-root', runtime.directory, '--source-root', project.sourceRoot, '--manifest', manifest, '--mode', mode];
      if (mode === 'build') {
        // Reject symlink ancestors before the authoritative exclusive mkdir.
        let current = project.workspace;
        for (const part of entry.outputRoot === '.' ? [] : entry.outputRoot.split('/')) {
          current = path.join(current, part);
          try { if ((await fs.lstat(current)).isSymbolicLink()) throw new Error('Package output symlinks are refused'); }
          catch (error) { if (error.code !== 'ENOENT') throw error; }
        }
        record.out = path.resolve(project.workspace, entry.outputRoot, 'build-' + crypto.randomUUID());
        args.push('--out', record.out);
        if (expected) args.push('--expected', expected.result.fingerprint, '--expected-runtime', expected.runtime);
      }
      const result = await this.child(nodePath, args, project.workspace, signal);
      record.status = result.status;
      await fs.writeFile(path.join(directory, 'stdout.txt'), result.stdout);
      await fs.writeFile(path.join(directory, 'stderr.txt'), result.stderr);
      if (result.reason || result.status !== 0) throw new Error(result.reason || result.stderr || 'Package worker failed');
      record.result = JSON.parse(result.stdout);
      record.outcome = 'passed';
      if (mode === 'build') {
        const accepted = record.result.build.shipping.find(file => file.path === 'application.json');
        if (accepted?.size > 4 * 1024 * 1024) record.previewError = 'Encoded bundle exceeds the preview 4 MiB transport limit';
        else {
          const name = path.relative(project.workspace, path.join(record.out, 'application.json')).split(path.sep).join('/');
          const bytes = await workspace.read(name);
          if (hash(bytes) !== accepted?.sha256) throw new Error('Built bundle changed before capture');
          await fs.writeFile(path.join(directory, 'accepted-application.json'), bytes, { flag: 'wx' });
          record.bundleSha256 = accepted.sha256;
        }
        if (this.built?.leases) throw new Error('A previous package preview is still preparing');
        if (this.built) await fs.rm(this.built.runtime.directory, { recursive: true, force: true });
        this.built = { project, record, runtime, leases: 0 }; retained = true;
      }
    } catch (error) {
      record.outcome = signal.aborted ? 'cancelled' : 'failed'; record.error = error.message;
    } finally {
      if (runtime && !retained) await fs.rm(runtime.directory, { recursive: true, force: true });
      await fs.writeFile(path.join(directory, 'result.json'), JSON.stringify(record, null, 2));
      const key = project.workspace + ':' + entry.name; this.records.delete(key); this.records.set(key, record);
      if (this.records.size > 128) this.records.delete(this.records.keys().next().value);
    }
    return JSON.parse(JSON.stringify(record));
  }
  child(nodePath, args, cwd, signal) {
    return new Promise(resolve => {
      const child = cp.spawn(nodePath, ['--max-old-space-size=256', ...args], { cwd,
        stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
      this.process = child;
      let stdout = '', stderr = '', bytes = 0, reason, done = false, force, cleanup;
      const finish = status => {
        if (done) return; done = true;
        clearTimeout(deadline); clearTimeout(force); clearTimeout(cleanup);
        signal.removeEventListener('abort', cancel); stopTree(child, true);
        if (this.process === child) this.process = null;
        resolve({ status, stdout, stderr, reason });
      };
      const stop = message => {
        if (reason) return; reason = message; stopTree(child);
        force = setTimeout(() => stopTree(child, true), 500);
        cleanup = setTimeout(() => finish(null), 1500);
      };
      const cancel = () => stop('Packaging cancelled');
      for (const [stream, category] of [[child.stdout, 'stdout'], [child.stderr, 'stderr']]) {
        const decoder = new TextDecoder();
        stream.on('data', data => {
          bytes += data.length;
          if (bytes > 1024 * 1024) { stop('Package output exceeds 1 MiB'); return; }
          const text = decoder.decode(data, { stream: true });
          if (category === 'stdout') stdout += text; else stderr += text;
        });
        stream.on('end', () => { const text = decoder.decode(); if (category === 'stdout') stdout += text; else stderr += text; });
      }
      child.on('error', error => { reason = error.message; finish(null); });
      child.on('close', status => finish(status));
      const deadline = setTimeout(() => stop('Package job exceeded 120 seconds'), 120000);
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
    });
  }
  leaseBuilt(name) {
    if (this.active || this.closed) throw new Error('Wait for packaging to finish before previewing');
    if (!this.built || name !== undefined && this.built.record.package !== name) throw new Error('Build the selected package explicitly before previewing');
    if (this.built.record.previewError) throw new Error('Package preview unavailable: ' + this.built.record.previewError);
    const built = this.built; built.leases++;
    let released = false;
    return { ...built, release: async () => {
      if (released) return; released = true; built.leases--;
      if (this.closed && !built.leases) await fs.rm(built.runtime.directory, { recursive: true, force: true });
    } };
  }
  cancel() { this.abort?.abort(); }
  status() { return { active: this.active, records: JSON.parse(JSON.stringify([...this.records.values()])) }; }
  async dispose() {
    this.closed = true; this.cancel(); await this.current?.catch(() => {});
    if (this.built && !this.built.leases) await fs.rm(this.built.runtime.directory, { recursive: true, force: true });
  }
}

function packageSummary(record) {
  const rows = ['Package: ' + record.package, 'Outcome: ' + record.outcome, 'Mode: ' + record.mode,
    'Receipt: ' + record.directory, 'Runtime: ' + (record.runtime ?? 'unavailable')];
  if (record.error) rows.push('Error: ' + record.error, 'Partial output retained: ' + (record.out ?? 'none'));
  const result = record.result;
  if (result) {
    rows.push('Entry: ' + result.entry, 'Application: ' + result.name + ' ' + result.version,
      'Selected bytes (files/notices): ' + result.bytes, '', 'EXACT SOURCE INVENTORY');
    for (const file of result.files) rows.push(file.path + ' — ' + file.size + ' bytes — SHA-256 ' + file.sha256);
    rows.push('', 'NOTICES (excerpts, not a licensing approval)');
    for (const notice of result.notices) rows.push(notice.path + ' — SHA-256 ' + notice.sha256,
      notice.excerpt, notice.truncated ? '[excerpt truncated; review the original notice]' : '');
    rows.push('', 'ADVISORY LITERAL DEPENDENCIES (not binding/reachability proof)');
    for (const warning of result.warnings) rows.push(warning.file + ': ' + warning.message);
    if (!result.warnings.length) rows.push('No advisory warnings; computed/macro/template dependencies are not certified.');
    if (result.build) {
      rows.push('', 'BUILD: ' + result.build.out, 'EXACT SHIPPING INVENTORY');
      for (const file of result.build.shipping) rows.push(file.path + ' — ' + file.size + ' bytes — SHA-256 ' + file.sha256);
    }
  }
  if (record.previewError) rows.push('PREVIEW UNAVAILABLE: ' + record.previewError);
  rows.push('', 'No allowlist expansion, Lisp execution or publication occurred. Review distribution rights explicitly.');
  return rows.join('\n');
}
module.exports = { PackageManager, packageSummary };
