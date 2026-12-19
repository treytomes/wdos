import { STATUS, OPEN } from '../fs/status.js';

/** @typedef {import('node:stream').Writable} Writable */
/** @typedef {{resolve:((count:number)=>void)|null, failed:((error:unknown)=>void)|null}} WriteWait */
// A caller-owned stream may finish/error long after a cancelled VM has gone.
// One shared guard per stream protects outstanding Node callbacks, without
// retaining a provider/VM or accumulating a listener per cancelled run.
/** @typedef {{count:number,closed:boolean,retire:()=>void}} WriteGuard */
/** @type {WeakMap<Writable,WriteGuard>} */
const lateWrites = new WeakMap();
/** @param {Writable} stream @returns {()=>void} */
function retainWrite(stream) {
  let guard = lateWrites.get(stream);
  if (!guard) {
    guard = { count: 0, closed: false, retire: () => {} };
    lateWrites.set(stream, guard);
    const current = guard;
    const ignore = () => {};
    const retire = () => {
      if (current.closed) return;
      current.closed = true;
      stream.off('error', ignore);
      stream.off('close', retire);
      lateWrites.delete(stream);
    };
    stream.on('error', ignore);
    stream.once('close', retire);
    // Keep the shared record small; retirement has no provider/VM references.
    current.retire = retire;
  }
  guard.count++;
  const current = guard;
  // Node can emit the write's error *after* invoking its callback. Retire only
  // on the next turn, after that late error, and only if no new write joined.
  return () => {
    if (--current.count === 0) setImmediate(() => { if (current.count === 0) current.retire(); });
  };
}

// One owned input queue, bounded by Node's paused readable high-water mark.
// Output copies cross the async provider boundary before the VM can reuse memory.
export class StreamProvider {
  /** @param {{input?: import('node:stream').Readable|null, output?: import('node:stream').Writable|null,
   * account?: (count:number)=>void, failed?: (error:unknown)=>void, onInputWait?:()=>void}} [options] */
  constructor({ input = null, output = null, account = () => {}, failed = () => {}, onInputWait = () => {} } = {}) {
    this.input = input;
    this.output = output;
    this.account = account;
    this.failed = failed;
    this.onInputWait = onInputWait;
    this.disposed = false;
    /** @type {Set<WriteWait>} */ this.writes = new Set();
    this.handles = new Map();
    this.next = 1;
    /** @type {{buffer:Uint8Array, resolve:(count:number)=>void}|null} */
    this.pending = null;
    this.ended = input?.readableEnded ?? true;
    /** @type {unknown} */
    this.error = null;
    this.onReadable = () => this.settle();
    this.onEnd = () => { this.ended = true; this.settle(); };
    this.onError = (/** @type {unknown} */ error) => { this.error = error; this.settle(); this.failed(error); };
    input?.pause();
    input?.on('readable', this.onReadable);
    input?.on('end', this.onEnd);
    input?.on('error', this.onError);
    output?.on('error', this.onError);
  }
  open(/** @type {string} */ path, /** @type {number} */ flags = OPEN.read) {
    if (path !== '/' && path !== '') return STATUS.notFound;
    // Existing binary output-file APIs use create/truncate flags even for a
    // preexisting device. They never create or truncate this stream endpoint.
    if (this.input ? flags !== OPEN.read : (flags & (OPEN.read | OPEN.write)) !== OPEN.write)
      return STATUS.invalid;
    const fd = this.next++;
    this.handles.set(fd, flags);
    return fd;
  }
  close(/** @type {number} */ fd) { return this.handles.delete(fd) ? 0 : STATUS.badHandle; }
  /** @param {number} fd @param {Uint8Array} buffer @returns {number|Promise<number>} */
  read(fd, buffer) {
    if (!this.handles.has(fd)) return STATUS.badHandle;
    if (!this.input || this.pending) return STATUS.invalid;
    if (!buffer.length) return 0;
    return new Promise((resolve) => {
      this.pending = { buffer, resolve }; this.settle();
      if (this.pending) this.onInputWait();
    });
  }
  settle() {
    if (!this.pending || !this.input) return;
    const { buffer, resolve } = this.pending;
    // read() without a size would drain the whole pipe; never do that.
    const available = this.input.readableLength;
    // An empty read is also needed to let Node publish end-of-stream after the
    // last buffered byte has been consumed.
    const chunk = this.input.read(available ? Math.min(buffer.length, available) : 1);
    if (chunk !== null) {
      buffer.set(chunk);
      this.pending = null;
      resolve(chunk.length);
    } else if (this.error || this.ended) {
      this.pending = null;
      resolve(this.error ? STATUS.invalid : 0);
    }
  }
  /** @param {number} fd @param {Uint8Array} bytes @returns {number|Promise<number>} */
  write(fd, bytes) {
    if (!this.handles.has(fd)) return STATUS.badHandle;
    if (!this.output || this.error) return STATUS.invalid;
    const copy = Buffer.from(bytes);
    try { this.account(copy.length); }
    catch (error) { this.failed(error); return STATUS.invalid; }
    const stream = this.output, writes = this.writes, length = copy.length;
    const release = retainWrite(stream);
    return new Promise((resolve) => {
      /** @type {WriteWait} */ const wait = { resolve, failed: this.failed };
      writes.add(wait);
      let completed = false;
      // This callback deliberately captures no provider, VM or input buffer.
      const complete = (/** @type {unknown} */ error) => {
        if (completed) return;
        completed = true;
        writes.delete(wait);
        release();
        if (error) wait.failed?.(error);
        wait.resolve?.(error ? STATUS.invalid : length);
        wait.resolve = null; wait.failed = null;
      };
      try { stream.write(copy, complete); } catch (error) { complete(error); }
    });
  }
  stat() { return { kind: 'file', size: 0 }; }
  seek() { return STATUS.invalid; }
  scan() { return STATUS.notDirectory; }
  mkdir() { return STATUS.readOnly; }
  remove() { return STATUS.readOnly; }
  control() { return STATUS.invalid; }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.input?.off('readable', this.onReadable);
    this.input?.off('end', this.onEnd);
    this.input?.off('error', this.onError);
    this.input?.pause();
    this.output?.off('error', this.onError);
    this.handles.clear();
    if (this.pending) { this.pending.resolve(STATUS.invalid); this.pending = null; }
    for (const wait of this.writes) {
      wait.resolve?.(STATUS.invalid);
      wait.resolve = null; wait.failed = null;
    }
    this.writes.clear();
    this.input = null; this.output = null;
    this.failed = () => {}; this.account = () => {};
    this.onInputWait = () => {};
  }
}
