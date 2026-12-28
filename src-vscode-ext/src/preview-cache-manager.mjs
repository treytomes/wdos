import { PreviewCacheStore } from './preview-cache-store.mjs';
import { PreviewCacheRouting } from './preview-cache-routing.mjs';
import { diskBridge } from '../../src/node/disk.mjs';
import { randomUUID } from 'node:crypto';
import configurationModule from './preview-cache-config.js';
const { cacheConfiguration } = configurationModule;
const fields = (value, names) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(k => !names.includes(k))) throw new Error('Invalid cache request metadata');
};
export class PreviewCacheManager {
  #sessions = new Map();
  #closed = false;
  #retired = new Set();
  constructor(root, options) { this.store = new PreviewCacheStore(root, options); }
  async start(owner, settings, generation) {
    const configuration = cacheConfiguration(settings.configuration);
    if (this.#closed || !Number.isSafeInteger(generation) || generation < 1 ||
        generation <= (this.#sessions.get(owner)?.generation ?? 0)) throw new Error('Stale preview cache generation');
    for (const retired of [...this.#retired]) {
      try { await this.#stopSession(retired); this.#retired.delete(retired); }
      catch { this.store.reason = 'recovery-failed'; }
    }
    const old = this.#sessions.get(owner);
    if (old) {
      try { await this.stop(owner, old.generation); }
      catch { this.#retired.add(old); this.store.reason = 'recovery-failed'; }
    }
    const session = { generation, directory: configuration?.directory, sourceRoot: settings.sourceRoot,
      stopped: false, tokens: new Map(), tasks: new Set(), context: null, routing: null };
    this.#sessions.set(owner, session);
    if (configuration && settings.trusted && settings.mode === 'development')
      await (this.ready ??= this.store.init());
    if (session.stopped) throw new Error('Preview cache preparation cancelled');
    if (settings.trusted && settings.mode === 'development') {
      try { await this.store.reconfigure(settings.sourceRoot, configuration); }
      catch { this.store.reason = 'recovery-failed'; }
    }
    session.context = await this.store.register({ ...settings, configuration, generation });
    if (session.stopped) { this.store.releaseContext(session.context); throw new Error('Preview cache preparation cancelled'); }
    session.routing = new PreviewCacheRouting({ store: this.store, context: session.context, configuration,
      sourceBridge: diskBridge(settings.sourceRoot) });
    return { profile: this.store.profile(session.context), cache: this.store.status(session.context) };
  }
  #session(owner, generation) {
    const session = this.#sessions.get(owner);
    if (this.#closed || !session || session.stopped || session.generation !== generation || !session.context)
      throw new Error('Preview cache generation unavailable');
    return session;
  }
  status(owner, generation) {
    const s = this.#sessions.get(owner);
    if (!s?.context || s.generation !== generation) throw new Error('Preview cache generation unavailable');
    return this.store.status(s.context);
  }
  validateAppend(owner, generation, message) {
    const s = this.#session(owner, generation), lease = s.tokens.get(message.token);
    if (!lease || lease.finished || lease.busy || lease.ack !== message.ack || !lease.stage)
      throw new Error('PNG temporary lease refused before payload decoding');
  }
  async refresh(owner, generation, settings) {
    const s = this.#session(owner, generation);
    if (s.sourceRoot !== settings.sourceRoot) this.store.revoke(s.context);
    else await this.store.reconfigure(settings.sourceRoot, settings.configuration);
    return this.store.status(s.context);
  }
  revokeLease(owner, generation) {
    const s = this.#sessions.get(owner);
    if (s?.generation === generation && s.context) this.store.revoke(s.context);
  }
  refusal(owner, generation, error) {
    const s = this.#sessions.get(owner);
    if (s?.generation === generation && s.context) this.store.refuse(s.context, error);
  }
  async request(owner, generation, message) {
    try { return await this.#request(owner, generation, message); }
    catch (error) {
      // Ordinary noncache source metadata is not a managed-cache refusal.
      const s = this.#sessions.get(owner), directory = s?.directory;
      const metadata = ['stat', 'list', 'listing', 'mkdir', 'remove'].includes(message?.action);
      if (!metadata || directory && (message.path === directory || message.path?.startsWith(directory + '/') ||
          directory.startsWith((message.path || '') + '/')))
        this.refusal(owner, generation, error);
      throw error;
    }
  }
  async #request(owner, generation, message) {
    const s = this.#session(owner, generation);
    if (message.action === 'cancel') {
      fields(message, ['action', 'token']);
      const lease = s.tokens.get(message.token);
      if (!lease || lease.finished) throw new Error('PNG cancellation lease refused');
      lease.cancelled = true;
      if (lease.stage) this.store.cancelStage(lease.stage);
      return { result: true };
    }
    if (message.action === 'refuse') {
      fields(message, ['action', 'path']);
      // A copied local guard receipt has no filesystem effect or new authority.
      if (typeof message.path !== 'string' || !message.path.startsWith((s.directory ?? '') + '/'))
        throw new Error('Invalid local cache refusal');
      this.store.refuse(s.context, new Error('Local cache operation refused'));
      return { result: true };
    }
    if (message.action === 'acquire') {
      fields(message, ['action', 'operation', 'path']);
      if (!['read', 'write'].includes(message.operation) || typeof message.path !== 'string' ||
          !message.path.startsWith('/') || /[\\\p{Cc}]/u.test(message.path) ||
          message.path.split('/').slice(1).some(c => !c || c === '.' || c === '..') ||
          [...message.path].some(c => c.codePointAt(0) >= 0xd800 && c.codePointAt(0) <= 0xdfff))
        throw new Error('Invalid PNG admission path');
      const token = this.store.admission.acquire(this.store.scope(s.context),
        { operation: message.operation, path: message.path });
      const id = randomUUID(), ack = randomUUID();
      s.tokens.set(id, { token, ack, path: message.path, operation: message.operation,
        busy: false, stage: null, bytes: null, offset: 0, written: 0, finished: false });
      return { token: id, ack };
    }
    if (['stat', 'list', 'listing', 'mkdir', 'remove'].includes(message.action)) {
      fields(message, ['action', 'path']);
      const task = Promise.resolve().then(() => s.routing[message.action](message.path));
      s.tasks.add(task);
      try { return { result: await task }; } finally { s.tasks.delete(task); }
    }
    fields(message, ['action', 'token', 'ack', 'size', 'offset', 'count', 'bytes']);
    const lease = s.tokens.get(message.token);
    if (!lease || lease.finished) throw new Error('PNG temporary lease refused');
    if (lease.busy || message.ack !== lease.ack) throw new Error('PNG acknowledgement refused');
    lease.busy = true;
    const task = this.#operation(s, lease, message);
    s.tasks.add(task);
    try {
      const result = await task;
      lease.ack = randomUUID();
      return { result, ack: lease.ack };
    } finally { lease.busy = false; s.tasks.delete(task); }
  }
  #relative(lease) {
    if (!lease.path.startsWith('/home/')) return null;
    return lease.path.slice(6);
  }
  async #operation(s, lease, message) {
    if (lease.cancelled && message.action !== 'finish') throw new Error('PNG lease cancelled');
    const relative = this.#relative(lease);
    switch (message.action) {
      case 'stage':
        if (lease.operation !== 'write' || lease.stage || !Number.isSafeInteger(message.size) ||
            message.size < 1 || message.size > 4 * 1024 * 1024) throw new Error('PNG staging refused');
        if (relative === null || !s.routing.writeEligible(relative)) return false;
        lease.stage = await s.routing.begin(relative, message.size, lease.token);
        if (lease.cancelled) { this.store.cancelStage(lease.stage); throw new Error('PNG staging cancelled'); }
        return true;
      case 'append':
        if (!lease.stage || !(message.bytes instanceof Uint8Array) || !message.bytes.length ||
            message.bytes.length > 65536 || message.offset !== lease.written) throw new Error('PNG chunk refused');
        await this.store.append(lease.stage, message.bytes);
        lease.written += message.bytes.length;
        return message.bytes.length;
      case 'publish':
        if (!lease.stage || lease.operation !== 'write') throw new Error('PNG publication refused');
        return this.store.commit(lease.stage);
      case 'read-begin':
        if (lease.operation !== 'read' || lease.bytes || relative === null) throw new Error('PNG read refused');
        lease.bytes = await s.routing.read(relative, lease.token);
        return lease.bytes.length;
      case 'read-chunk': {
        if (!lease.bytes || message.offset !== lease.offset || !Number.isSafeInteger(message.count) ||
            message.count < 1 || message.count > 65536) throw new Error('PNG chunk refused');
        const bytes = lease.bytes.slice(lease.offset, lease.offset + message.count);
        lease.offset += bytes.length; return bytes;
      }
      case 'read-end':
        if (!lease.bytes || lease.offset !== lease.bytes.length) throw new Error('PNG read incomplete');
        lease.bytes = null; return true;
      case 'finish':
        await this.#drop(s, lease); return true;
      default: throw new Error('Unsupported cache request');
    }
  }
  async #drop(s, lease) {
    if (lease.finished) return;
    if (lease.stage) await this.store.abort(lease.stage);
    lease.bytes = null; lease.stage = null;
    this.store.admission.complete(lease.token);
    lease.finished = true;
    // A receipt is useless after completion; bound token metadata across long runs.
    for (const [id, record] of s.tokens) if (record === lease) s.tokens.delete(id);
  }
  async stop(owner, generation) {
    const s = this.#sessions.get(owner);
    if (!s || s.generation !== generation) return;
    return this.#stopSession(s);
  }
  // Disposal, unlike stop/restart, no longer needs a status owner. Keep a failed
  // drain reachable for retry; never forget uncertain resources or a newer run.
  async forget(owner, generation) {
    const s = this.#sessions.get(owner);
    if (!s || s.generation !== generation) return;
    await this.#stopSession(s);
    if (this.#sessions.get(owner) !== s) return;
    this.#sessions.delete(owner);
    this.#retired.delete(s);
  }
  #stopSession(s) {
    if (s.stopping) return s.stopping;
    const work = (async () => {
      s.stopped = true;
      if (s.context) this.store.revoke(s.context);
      await Promise.allSettled([...s.tasks]);
      for (const lease of [...s.tokens.values()]) await this.#drop(s, lease);
      if (s.context) this.store.releaseContext(s.context);
    })();
    s.stopping = work;
    void work.catch(() => { if (s.stopping === work) s.stopping = null; });
    return work;
  }
  async clear(owner, generation) {
    const s = this.#session(owner, generation);
    await this.store.clear(s.context);
    return this.store.status(s.context);
  }
  async close() {
    for (const retired of [...this.#retired]) await this.#stopSession(retired);
    for (const [owner, s] of this.#sessions) await this.stop(owner, s.generation);
    this.#closed = true;
    await this.store.close();
    this.#sessions.clear();
  }
}
