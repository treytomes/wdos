// One authority per extension instance/workspace. Tokens never come from guests.
export const TEMPORARY_BYTES = 64 * 1024 * 1024;
export class CacheAdmission {
  #scopes = new WeakMap();
  #tokens = new WeakMap();
  #active = new Set();
  #pending = [];
  #brokerPending = 0;
  reserveDescriptor(scope, descriptor) {
    this.#descriptor(scope, descriptor);
    if (this.#pending.length + this.#brokerPending >= 16)
      throw new Error('PNG admission queue full');
    this.#brokerPending++;
    let released = false;
    return () => {
      if (released) throw new Error('PNG descriptor released twice');
      released = true; this.#brokerPending--;
    };
  }
  scope(owner, generation) {
    if (!owner || !Number.isSafeInteger(generation) || generation < 1)
      throw new Error('Invalid PNG admission owner/generation');
    const scope = Object.freeze({});
    this.#scopes.set(scope, { owner, generation, revoked: false });
    return scope;
  }
  #descriptor(scope, descriptor) {
    const record = this.#scopes.get(scope);
    if (!record || record.revoked) throw new Error('PNG admission revoked');
    if (!descriptor || Object.keys(descriptor).some(k => !['operation', 'path'].includes(k)) ||
        !['read', 'write', 'validate'].includes(descriptor.operation) ||
        typeof descriptor.path !== 'string' || !descriptor.path.startsWith('/') ||
        /[\x00-\x1f\x7f]/.test(descriptor.path) ||
        Buffer.byteLength(JSON.stringify(descriptor)) > 1024)
      throw new Error('PNG admission requires bounded metadata only');
    return Object.freeze({ ...descriptor });
  }
  acquire(scope, descriptor) {
    const copy = this.#descriptor(scope, descriptor);
    if (this.#active.size >= 2) throw new Error('PNG temporary admission full');
    const token = Object.freeze({});
    this.#tokens.set(token, { scope, ...copy, held: 0, finished: false });
    this.#active.add(token);
    return token;
  }
  // Optional bounded metadata wait; callers must not snapshot or retain payloads.
  enqueue(scope, descriptor) {
    const copy = this.#descriptor(scope, descriptor);
    if (this.#active.size < 2) return Promise.resolve(this.acquire(scope, copy));
    if (this.#pending.length + this.#brokerPending >= 16) return Promise.reject(new Error('PNG admission queue full'));
    return new Promise((resolve, reject) => this.#pending.push({ scope, copy, resolve, reject }));
  }
  check(token, scope, descriptor) {
    const record = this.#tokens.get(token);
    if (!record || !this.#active.has(token) || record.scope !== scope ||
        record.finished || this.#scopes.get(scope)?.revoked ||
        (descriptor && (record.operation !== descriptor.operation || record.path !== descriptor.path)))
      throw new Error('PNG temporary lease refused');
    return record;
  }
  hold(token, scope, descriptor) {
    const record = this.check(token, scope, descriptor);
    record.held++;
    let released = false;
    return () => {
      if (released) throw new Error('PNG resource released twice');
      released = true; record.held--; this.#settle(token);
    };
  }
  complete(token) {
    const record = this.#tokens.get(token);
    if (!record || !this.#active.has(token) || record.finished)
      throw new Error('PNG transaction completed twice');
    record.finished = true; this.#settle(token);
  }
  #settle(token) {
    const record = this.#tokens.get(token);
    if (!record?.finished || record.held) return;
    this.#active.delete(token);
    while (this.#active.size < 2 && this.#pending.length) {
      const waiting = this.#pending.shift();
      try { waiting.resolve(this.acquire(waiting.scope, waiting.copy)); }
      catch (error) { waiting.reject(error); }
    }
  }
  revoke(scope) {
    const record = this.#scopes.get(scope);
    if (!record) return;
    record.revoked = true;
    this.#pending = this.#pending.filter(waiting => {
      if (waiting.scope !== scope) return true;
      waiting.reject(new Error('PNG admission revoked')); return false;
    });
    // Issued/cancelled work is still charged. The trusted owner completes after drain.
  }
  snapshot() {
    return { active: this.#active.size, pending: this.#pending.length + this.#brokerPending,
      reservedBytes: this.#active.size * TEMPORARY_BYTES };
  }
}
