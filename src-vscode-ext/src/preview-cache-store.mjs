// Extension-owned disposable storage. Native roots/contexts are never guest inputs.
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve, join, parse, relative, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { decodePng } from '../../src/os/png.js';
import configuration from './preview-cache-config.js';
import { CacheAdmission } from './preview-cache-admission.mjs';
const { cacheConfiguration, cacheName } = configuration;
const CAP = 4 * 1024 * 1024;
const DEFAULT_LIMITS = Object.freeze({ bytes: 128 * 1024 * 1024, entries: 8192,
  projectEntries: 2048, metadata: 4 * 1024 * 1024, projectMetadata: 1024 * 1024,
  namespaces: 256, scanEntries: 16384 });
const increment = n => Math.min(Number.MAX_SAFE_INTEGER, n + 1);
const encoded = name => Buffer.from(name, 'utf8').toString('base64url');
const identity = text => createHash('sha256').update(text).digest('hex');
const ascii = (a, b) => a < b ? -1 : a > b ? 1 : 0;
async function safeDirectory(path, create = false) {
  path = resolve(path);
  let current = parse(path).root;
  for (const part of relative(current, path).split(sep).filter(Boolean)) {
    current = join(current, part);
    if (create) await fs.mkdir(current).catch(e => { if (e.code !== 'EEXIST') throw e; });
    const stat = await fs.lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Cache directory is not confined');
  }
}
async function entries(path, maximum) {
  const result = [], directory = await fs.opendir(path);
  try {
    for await (const entry of directory) {
      if (result.length >= maximum) throw new Error('Cache directory scan limit');
      result.push(entry);
    }
  } finally { await directory.close().catch(e => { if (e.code !== 'ERR_DIR_CLOSED') throw e; }); }
  return result;
}
async function boundedRead(path, maximum) {
  const handle = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maximum) throw new Error('Cache file size/type limit');
    const bytes = new Uint8Array(stat.size);
    let at = 0;
    while (at < bytes.length) {
      const { bytesRead } = await handle.read(bytes, at, Math.min(65536, bytes.length - at), at);
      if (!bytesRead) throw new Error('Cache file changed during read');
      at += bytesRead;
    }
    if ((await handle.stat()).size !== bytes.length) throw new Error('Cache file changed during read');
    return bytes;
  } finally { await handle.close(); }
}
export class PreviewCacheStore {
  #projects = new Map();
  #contexts = new WeakMap();
  #owners = new Set();
  #uploads = new Set();
  #receipts = new WeakMap();
  #busy = new WeakSet();
  #settings = new Map();
  #tail = Promise.resolve();
  #queued = 0;
  #clock = 0;
  #closed = false;
  #refusals = new WeakMap();
  constructor(storageRoot, { admission = new CacheAdmission(), limits = {} } = {}) {
    this.root = storageRoot ? join(resolve(storageRoot), 'preview-cache-v1') : null;
    this.admission = admission; this.limits = { ...DEFAULT_LIMITS, ...limits };
    this.brokerScope = admission.scope(this, 1);
    this.reason = 'storage-unavailable';
  }
  #serial(action) {
    let release;
    try {
      if (this.#queued) release = this.admission.reserveDescriptor(this.brokerScope,
        { operation: 'validate', path: '/broker/metadata' });
    } catch (error) { return Promise.reject(error); }
    this.#queued++;
    const work = this.#tail.then(() => { release?.(); return action(); })
      .finally(() => { this.#queued--; });
    this.#tail = work.catch(() => {}); return work;
  }
  #manifest(project) {
    return JSON.stringify({ version: 1, source: project.source, directory: project.directory,
      maxBytes: project.maxBytes, entries: [...project.entries].sort(([a], [b]) => ascii(a, b))
        .map(([name, entry]) => ({ name, size: entry.size, used: entry.used })) });
  }
  usage(project) {
    let bytes = 0, count = 0, metadata = project ? 0 : 1024;
    for (const p of this.#projects.values()) if (!project || p === project) {
      metadata += Buffer.byteLength(this.#manifest(p));
      for (const entry of p.entries.values()) { bytes += entry.size; count++; }
    }
    const pending = new Set();
    for (const upload of this.#uploads) if (!project || upload.project === project) {
      bytes += upload.size;
      const key = upload.project.id + ':' + upload.name;
      if (!upload.project.entries.has(upload.name) && !pending.has(key)) {
        pending.add(key);
        count++; metadata += 192 + Buffer.byteLength(upload.name);
      }
    }
    return { bytes, entries: count, metadata };
  }
  async #persist(project) {
    await safeDirectory(project.path);
    const text = this.#manifest(project);
    if (Buffer.byteLength(text) > this.limits.projectMetadata ||
        this.usage().metadata > this.limits.metadata) throw new Error('Cache metadata quota');
    const temporary = join(project.path, '.index-' + randomUUID());
    try {
      await fs.writeFile(temporary, text, { flag: 'wx' });
      await fs.rename(temporary, join(project.path, 'index.json'));
    } finally { await fs.unlink(temporary).catch(e => { if (e.code !== 'ENOENT') throw e; }); }
  }
  async #takeOwnership() {
    const text = JSON.stringify({ pid: process.pid, token: this.owner });
    try { await fs.writeFile(this.lock, text, { flag: 'wx' }); return true; }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    // A second exclusive file serializes competing reclaimers. Never take over
    // on elapsed time, EPERM, invalid metadata or a live (possibly reused) PID.
    const claim = join(this.root, '.reclaim.json');
    try { await fs.writeFile(claim, text, { flag: 'wx' }); }
    catch (error) { if (error.code === 'EEXIST') return false; throw error; }
    try {
      const before = await boundedRead(this.lock, 1024);
      const owner = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(before));
      if (!Number.isSafeInteger(owner.pid) || owner.pid < 1 ||
          typeof owner.token !== 'string' || !owner.token) return false;
      try { process.kill(owner.pid, 0); return false; }
      catch (error) { if (error.code !== 'ESRCH') return false; }
      const after = await boundedRead(this.lock, 1024);
      if (!Buffer.from(before).equals(Buffer.from(after))) return false;
      await fs.unlink(this.lock);
      await fs.writeFile(this.lock, text, { flag: 'wx' });
      return true;
    } finally { await fs.unlink(claim); }
  }
  async init() {
    if (!this.root || this.#closed) return false;
    try {
      await safeDirectory(this.root, true);
      this.lock = join(this.root, 'owner.json'); this.owner = randomUUID();
      this.reason = 'ownership-conflict';
      if (!await this.#takeOwnership()) return false;
      this.ownsLock = true;
      this.reason = 'recovery-failed';
      const scope = this.admission.scope(this, 1);
      try {
        let scanned = 1, metadata = 0; // owner.json participates in the scan bound.
        const namespaces = (await entries(this.root, this.limits.namespaces + 1)).filter(e => e.name !== 'owner.json');
        for (const namespace of namespaces) {
          if (++scanned > this.limits.scanEntries) throw new Error('Cache recovery scan limit');
          if (!namespace.isDirectory() || namespace.isSymbolicLink() || !/^[a-f0-9]{64}$/.test(namespace.name))
            throw new Error('Unknown cache namespace');
          const path = join(this.root, namespace.name);
          const index = await boundedRead(join(path, 'index.json'), this.limits.projectMetadata);
          metadata += index.length;
          if (metadata > this.limits.metadata) throw new Error('Cache recovery metadata limit');
          const record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(index));
          const config = cacheConfiguration({ directory: record.directory, maxBytes: record.maxBytes });
          if (Object.keys(record).some(k => !['version', 'source', 'directory', 'maxBytes', 'entries'].includes(k)) ||
              record.version !== 1 || typeof record.source !== 'string' ||
              !Array.isArray(record.entries) || record.entries.length > this.limits.projectEntries ||
              identity(JSON.stringify([record.source, config.directory, 1])) !== namespace.name)
            throw new Error('Invalid cache index');
          const p = { id: namespace.name, path, source: record.source, ...config, epoch: 0, entries: new Map() };
          const recency = new Map();
          for (const row of record.entries) {
            cacheName(row.name);
            if (Object.keys(row).some(k => !['name', 'size', 'used'].includes(k)) ||
                recency.has(row.name) || !Number.isSafeInteger(row.used) || row.used < 0 ||
                !Number.isSafeInteger(row.size) || row.size < 1 || row.size > CAP) throw new Error('Invalid cache entry index');
            recency.set(row.name, row.used); this.#clock = Math.max(this.#clock, row.used);
          }
          for (const file of await entries(path, this.limits.scanEntries)) {
            if (++scanned > this.limits.scanEntries || file.isSymbolicLink() || !file.isFile())
              throw new Error('Unsafe/excessive cache recovery entry');
            if (file.name === 'index.json') continue;
            const target = join(path, file.name);
            if (/^\.(?:stage|index)-[a-f0-9-]{36}$/.test(file.name)) { await fs.unlink(target); continue; }
            if (!/^[A-Za-z0-9_-]+\.png$/.test(file.name)) throw new Error('Unknown cache file');
            const name = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(file.name.slice(0, -4), 'base64url'));
            cacheName(name);
            if (encoded(name) + '.png' !== file.name) throw new Error('Noncanonical cache filename');
            const token = this.admission.acquire(scope, { operation: 'validate', path: '/recovery/' + namespace.name });
            try {
              const bytes = await boundedRead(target, CAP);
              await decodePng(bytes);
              p.entries.set(name, { file: target, size: bytes.length, used: recency.get(name) ?? 0 });
            } catch { await fs.unlink(target); }
            finally { this.admission.complete(token); }
          }
          this.#projects.set(p.id, p);
          await this.#fit(p);
          await this.#persist(p);
        }
        await this.#fit();
      } finally { this.admission.revoke(scope); }
      this.reason = null; return true;
    } catch {
      // Unknown ownership/data or failed cleanup is never ignored or time-reclaimed.
      return false;
    }
  }
  async register({ sourceRoot, configuration, trusted, mode, generation }) {
    const config = cacheConfiguration(configuration);
    if (!Number.isSafeInteger(generation) || generation < 1) throw new Error('Invalid preview generation');
    const reason = !config ? 'not-configured' : mode !== 'development' ? 'unsupported-mode' :
      !trusted ? 'untrusted-workspace' : this.reason;
    const context = Object.freeze({});
    const record = { generation, profile: !!config && mode === 'development' && !!trusted,
      reason, project: null, revoked: false, scope: this.admission.scope(context, generation),
      privateHits: 0, sourceHits: 0, misses: 0, commits: 0, refusals: 0, evictions: 0 };
    this.#contexts.set(context, record); this.#owners.add(context);
    if (reason || this.#closed) return context;
    try {
      await safeDirectory(sourceRoot);
      const source = await fs.realpath(sourceRoot);
      await this.#configure(source, config);
      await this.#serial(async () => {
        const id = identity(JSON.stringify([source, config.directory, 1]));
        let p = this.#projects.get(id);
        if (!p) {
          if (this.#projects.size >= this.limits.namespaces) await this.#pruneEmpty();
          if (this.#projects.size >= this.limits.namespaces) throw new Error('Cache namespace quota');
          p = { id, path: join(this.root, id), source, ...config, epoch: 0, entries: new Map() };
          await fs.mkdir(p.path); this.#projects.set(id, p);
        }
        if (p.source !== source || p.directory !== config.directory) throw new Error('Cache identity conflict');
        p.maxBytes = config.maxBytes;
        await this.#fit(p); await this.#persist(p);
        record.project = p;
      });
    } catch { record.reason = 'storage-unavailable'; }
    return context;
  }
  profile(context) { return !!this.#contexts.get(context)?.profile; }
  async reconfigure(sourceRoot, configuration) {
    const config = cacheConfiguration(configuration);
    await safeDirectory(sourceRoot);
    await this.#configure(await fs.realpath(sourceRoot), config);
  }
  async #configure(source, config) {
    const signature = JSON.stringify(config);
    if (!this.#settings.has(source)) { this.#settings.set(source, signature); return; }
    if (this.#settings.get(source) === signature) return;
    this.#settings.set(source, signature);
    const changed = new Set();
    for (const owner of this.#owners) {
      const old = this.#contexts.get(owner);
      if (old.project?.source === source) { this.revoke(owner); changed.add(old.project); }
    }
    for (const p of changed) p.epoch++;
    const older = [...this.#uploads].filter(u => u.project.source === source);
    for (const u of older) u.cancelled = true;
    await this.#serial(async () => {
      for (const u of older) await this.#discard(u);
      for (const p of changed) if (p.directory === config?.directory) {
        p.maxBytes = config.maxBytes;
        await this.#fit(p); await this.#persist(p);
      }
    });
  }
  async #pruneEmpty() {
    for (const p of [...this.#projects.values()].sort((a, b) => ascii(a.id, b.id))) {
      if (p.entries.size || [...this.#uploads].some(u => u.project === p) ||
          [...this.#owners].some(owner => {
            const r = this.#contexts.get(owner);
            return r.project === p && !r.revoked;
          })) continue;
      await safeDirectory(p.path);
      const files = await entries(p.path, 1);
      if (files.some(f => f.name !== 'index.json' || !f.isFile() || f.isSymbolicLink()))
        throw new Error('Unknown cache namespace contents');
      if (files.length) await fs.unlink(join(p.path, 'index.json'));
      await fs.rmdir(p.path);
      this.#projects.delete(p.id);
      if (this.#projects.size < this.limits.namespaces) return;
    }
  }
  scope(context) {
    const record = this.#contexts.get(context);
    if (!record?.profile) throw new Error('Preview codec profile unavailable');
    return record.scope;
  }
  #usable(context) {
    const record = this.#contexts.get(context);
    if (!record?.project || record.reason || record.revoked || this.reason || this.#closed)
      throw new Error('Preview cache lease unavailable');
    return record;
  }
  #path(record, name) { return '/home/' + record.project.directory + '/' + cacheName(name); }
  async #fit(project, requesting = null) {
    const changed = new Set();
    const fits = () => {
      const w = this.usage(), p = project && this.usage(project);
      return w.bytes <= this.limits.bytes && w.entries <= this.limits.entries &&
        w.metadata <= this.limits.metadata && (!p || p.bytes <= project.maxBytes &&
          p.entries <= this.limits.projectEntries && p.metadata <= this.limits.projectMetadata);
    };
    while (!fits()) {
      const p = project && this.usage(project);
      const projectLimited = p && (p.bytes > project.maxBytes || p.entries > this.limits.projectEntries ||
        p.metadata > this.limits.projectMetadata);
      const candidates = [...this.#projects.values()].flatMap(q => !projectLimited || q === project
        ? [...q.entries].map(([name, entry]) => ({ q, name, entry })) : [])
        .filter(x => ![...this.#uploads].some(s => s.project === x.q && s.name === x.name))
        .sort((a, b) => a.entry.used - b.entry.used || ascii(a.q.id, b.q.id) || ascii(encoded(a.name), encoded(b.name)));
      if (!candidates.length) throw new Error('Cache quota exhausted');
      const { q, name, entry } = candidates[0];
      await fs.unlink(entry.file); q.entries.delete(name);
      if (requesting) requesting.evictions = increment(requesting.evictions);
      changed.add(q);
    }
    for (const q of changed) await this.#persist(q);
  }
  async #operation(context, name, token, operation, action) {
    const record = this.#usable(context), path = this.#path(record, name);
    if (this.#busy.has(token)) throw new Error('Cache transaction has an outstanding request');
    const release = this.admission.hold(token, record.scope, { operation, path });
    this.#busy.add(token);
    try { return await this.#serial(async () => {
      this.#usable(context); await safeDirectory(record.project.path);
      return action(record);
    }); }
    catch (error) { this.refuse(context, error); throw error; }
    finally { this.#busy.delete(token); release(); }
  }
  refuse(context, error) {
    const record = this.#contexts.get(context);
    if (!record || error?.code === 'ENOENT') return;
    if (error && typeof error === 'object') {
      const counted = this.#refusals.get(error) ?? new Set();
      if (counted.has(context)) return;
      counted.add(context); this.#refusals.set(error, counted);
    }
    record.refusals = increment(record.refusals);
  }
  async #count(context, action) {
    try { return await action(); }
    catch (error) { this.refuse(context, error); throw error; }
  }
  begin(context, name, size, token) { return this.#count(context, () => this.#begin(context, name, size, token)); }
  async #begin(context, name, size, token) {
    const record = this.#usable(context), path = this.#path(record, name);
    if (!Number.isSafeInteger(size) || size < 1 || size > CAP) return Promise.reject(new Error('Cache PNG size limit'));
    const release = this.admission.hold(token, record.scope, { operation: 'write', path });
    if (this.#uploads.size >= 2) {
      release(); return Promise.reject(new Error('Cache upload busy'));
    }
    const upload = { context, token, project: record.project, name, size, written: 0,
      epoch: record.project.epoch, cancelled: false, release,
      file: join(record.project.path, '.stage-' + randomUUID()) };
    this.#uploads.add(upload);
    return this.#operation(context, name, token, 'write', async () => {
      try {
        this.#current(upload); await this.#fit(upload.project, record);
        await fs.writeFile(upload.file, new Uint8Array(), { flag: 'wx' });
        const receipt = Object.freeze({});
        this.#receipts.set(receipt, upload);
        return receipt;
      } catch (error) { await this.#discard(upload); throw error; }
    }).catch(async error => {
      if (this.#uploads.has(upload)) await this.#discard(upload);
      throw error;
    });
  }
  #current(upload) {
    this.#usable(upload.context);
    if (!this.#uploads.has(upload) || upload.cancelled || upload.project.epoch !== upload.epoch)
      throw new Error('Cache staging revoked');
  }
  #receipt(receipt) {
    const upload = this.#receipts.get(receipt);
    if (!upload) throw new Error('Invalid cache upload receipt');
    return upload;
  }
  async #discard(upload) {
    try { await fs.unlink(upload.file).catch(e => { if (e.code !== 'ENOENT') throw e; }); }
    catch (error) { this.reason = 'recovery-failed'; throw error; }
    if (this.#uploads.delete(upload)) upload.release();
  }
  append(receipt, bytes) {
    return this.#count(this.#receipts.get(receipt)?.context, () => this.#append(receipt, bytes));
  }
  async #append(receipt, bytes) {
    const upload = this.#receipt(receipt);
    // Byte-bearing requests are never retained in the metadata wait queue.
    // The sender retries after acknowledgement of other accepted broker work.
    if (this.#queued) throw new Error('Cache byte request busy');
    return this.#operation(upload.context, upload.name, upload.token, 'write', async () => {
      this.#current(upload);
      if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 65536 ||
          upload.written + bytes.length > upload.size) throw new Error('Cache upload chunk limit');
      const handle = await fs.open(upload.file, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW);
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size !== upload.written) throw new Error('Cache stage changed');
        await handle.writeFile(bytes);
      } finally { await handle.close(); }
      upload.written += bytes.length;
      this.#current(upload);
    });
  }
  commit(receipt) { return this.#count(this.#receipts.get(receipt)?.context, () => this.#commit(receipt)); }
  async #commit(receipt) {
    const upload = this.#receipt(receipt);
    return this.#operation(upload.context, upload.name, upload.token, 'write', async record => {
      try {
        this.#current(upload);
        if (upload.written !== upload.size) throw new Error('Partial cache PNG');
        const bytes = await boundedRead(upload.file, CAP); await decodePng(bytes);
        this.#current(upload);
        if (this.#clock === Number.MAX_SAFE_INTEGER) throw new Error('Cache recency exhausted');
        const file = join(upload.project.path, encoded(upload.name) + '.png');
        await fs.rename(upload.file, file);
        upload.project.entries.set(upload.name, { file, size: bytes.length, used: ++this.#clock });
        record.commits = increment(record.commits);
        await this.#discard(upload); await this.#persist(upload.project);
        return bytes.length;
      } catch (error) {
        try { await this.#discard(upload); } catch { this.reason = 'recovery-failed'; }
        throw error;
      }
    });
  }
  async abort(receipt) {
    const upload = this.#receipt(receipt);
    upload.cancelled = true;
    return this.#serial(async () => {
      try { await this.#discard(upload); }
      catch (error) { this.reason = 'recovery-failed'; throw error; }
    });
  }
  cancelStage(receipt) {
    const upload = this.#receipt(receipt);
    upload.cancelled = true;
  }
  read(context, name, token) {
    return this.#count(context, () => this.#read(context, name, token));
  }
  #read(context, name, token) {
    return this.#operation(context, name, token, 'read', async record => {
      const p = record.project, entry = p.entries.get(name);
      if (entry) {
        try {
          const bytes = await boundedRead(entry.file, CAP); await decodePng(bytes);
          if (bytes.length !== entry.size || this.#clock === Number.MAX_SAFE_INTEGER) throw new Error('Cache data changed');
          entry.used = ++this.#clock; record.privateHits = increment(record.privateHits);
          await this.#persist(p); return bytes;
        } catch {
          await fs.unlink(entry.file).catch(e => { if (e.code !== 'ENOENT') throw e; });
          p.entries.delete(name); await this.#persist(p);
        }
      }
      const path = join(p.source, ...p.directory.split('/'));
      try {
        await safeDirectory(path);
        const bytes = await boundedRead(join(path, name), CAP); await decodePng(bytes);
        record.sourceHits = increment(record.sourceHits); return bytes;
      } catch (error) {
        if (!['ENOENT', 'ENOTDIR'].includes(error.code) && error.code !== undefined) throw error;
        record.misses = increment(record.misses); return null;
      }
    });
  }
  async #sourceStat(p, name) {
    try {
      const directory = join(p.source, ...p.directory.split('/'));
      await safeDirectory(directory);
      const stat = await fs.lstat(join(directory, name));
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > CAP) return null;
      return { kind: 'file', size: stat.size, readonly: true };
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes(error.code)) return null;
      throw error;
    }
  }
  stat(context, name) {
    return this.#count(context, () => this.#stat(context, name));
  }
  #stat(context, name) {
    cacheName(name);
    return this.#serial(async () => {
      const { project: p } = this.#usable(context), entry = p.entries.get(name);
      if (entry) {
        const stat = await fs.lstat(entry.file);
        if (stat.isSymbolicLink() || !stat.isFile() || stat.size > CAP)
          throw new Error('Invalid private cache file');
        return { kind: 'file', size: stat.size, readonly: false };
      }
      return this.#sourceStat(p, name);
    });
  }
  list(context) {
    return this.#count(context, () => this.#list(context));
  }
  #list(context) {
    return this.#serial(async () => {
      const { project: p } = this.#usable(context);
      const names = new Set(p.entries.keys());
      const directory = join(p.source, ...p.directory.split('/'));
      try {
        await safeDirectory(directory);
        for (const entry of await entries(directory, 4096)) {
          if (entry.isSymbolicLink() || !entry.isFile()) continue;
          try { cacheName(entry.name); } catch { continue; }
          names.add(entry.name);
          if (names.size > 4096) throw new Error('Cache listing limit');
        }
      } catch (error) {
        if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
      }
      return [...names].sort(ascii).map(name => ({ name, kind: 'file' }));
    });
  }
  remove(context, name) {
    return this.#count(context, () => this.#remove(context, name));
  }
  #remove(context, name) {
    const { project: p } = this.#usable(context);
    cacheName(name);
    // Cancelling the accepted older stages is the per-key epoch boundary. New
    // stages are serialized after this mutation and may recreate the same key.
    const older = [...this.#uploads].filter(u => u.project === p && u.name === name);
    for (const upload of older) upload.cancelled = true;
    return this.#serial(async () => {
      for (const upload of older) await this.#discard(upload);
      const entry = p.entries.get(name);
      if (entry) { await fs.unlink(entry.file); p.entries.delete(name); }
      await this.#persist(p);
    }).catch(error => { this.reason = 'recovery-failed'; throw error; });
  }
  clear(context) {
    return this.#count(context, () => this.#clear(context));
  }
  #clear(context) {
    const record = this.#usable(context), p = record.project;
    const older = [...this.#uploads].filter(upload => upload.project === p);
    p.epoch++;
    for (const upload of older) upload.cancelled = true;
    return this.#serial(async () => {
      for (const upload of older) await this.#discard(upload);
      for (const [name, entry] of p.entries) { await fs.unlink(entry.file); p.entries.delete(name); }
      await this.#persist(p);
    }).catch(error => { this.reason = 'recovery-failed'; throw error; });
  }
  revoke(context) {
    const record = this.#contexts.get(context);
    if (!record) return;
    record.revoked = true;
    for (const upload of this.#uploads) if (upload.context === context) upload.cancelled = true;
    // Codec/admission profile is independent of the storage lease.
  }
  releaseContext(context) {
    this.revoke(context);
    const record = this.#contexts.get(context);
    if (record) this.admission.revoke(record.scope);
    this.#owners.delete(context);
  }
  status(context) {
    const r = this.#contexts.get(context);
    if (!r) throw new Error('Unknown preview cache context');
    const reason = r.reason || this.reason || (r.revoked ? 'lease-revoked' : null);
    const enabled = !reason && !!r.project && !this.#closed;
    return { enabled, reason: enabled ? null : reason || 'lease-revoked', generation: r.generation,
      privateHits: r.privateHits, sourceHits: r.sourceHits, misses: r.misses, commits: r.commits,
      refusals: r.refusals, evictions: r.evictions,
      bytes: enabled ? this.usage(r.project).bytes : 0, maxBytes: enabled ? r.project.maxBytes : null };
  }
  async close() {
    this.#closed = true;
    for (const context of this.#owners) { this.revoke(context); this.admission.revoke(this.#contexts.get(context).scope); }
    await this.#tail;
    for (const upload of [...this.#uploads]) await this.#discard(upload);
    if (this.ownsLock) {
      const record = JSON.parse(new TextDecoder().decode(await boundedRead(this.lock, 1024)));
      if (record.token !== this.owner || record.pid !== process.pid) throw new Error('Cache ownership changed');
      await fs.unlink(this.lock); this.ownsLock = false;
    }
    this.#owners.clear();
  }
}
