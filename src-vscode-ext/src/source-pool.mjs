import { Worker } from 'node:worker_threads';
const cancelled = () => Object.assign(new Error('source read cancelled'), { name: 'AbortError' });
export class SourcePool {
  constructor(root) { this.root = root; this.queue = []; this.current = null; this.worker = null; this.sequence = 0; this.completed = 0; this.closed = false; }
  parse(source, { signal, timeout = 5000 } = {}) {
    return new Promise((resolve, reject) => {
      if (this.closed || signal?.aborted) { reject(cancelled()); return; }
      const job = { id: ++this.sequence, source, signal, timeout, resolve, reject };
      job.abort = () => {
        if (this.current === job) this.finish(cancelled(), null, true);
        else { this.queue = this.queue.filter((entry) => entry !== job); reject(cancelled()); }
      };
      signal?.addEventListener('abort', job.abort, { once: true });
      this.queue.push(job); this.pump();
    });
  }
  pump() {
    if (this.current || !this.queue.length || this.closed) return;
    const job = this.current = this.queue.shift();
    if (!this.worker) {
      const worker = this.worker = new Worker(new URL('./source-worker.mjs', import.meta.url), { workerData: { root: this.root }, resourceLimits: { maxOldGenerationSizeMb: 128 } });
      worker.unref();
      worker.on('message', (message) => {
        if (this.worker !== worker || message.id !== this.current?.id) return;
        this.finish(message.error ? new Error(message.error) : null, message.result);
      });
      worker.on('error', (error) => { if (this.worker === worker) this.finish(error, null, true); });
      worker.on('exit', (code) => {
        if (this.worker === worker) { this.worker = null; if (this.current) this.finish(new Error('source worker stopped: ' + code)); }
      });
    }
    this.worker.ref();
    job.timer = setTimeout(() => this.finish(new Error('source read timed out'), null, true), job.timeout);
    this.worker.postMessage({ id: job.id, source: job.source });
  }
  finish(error, result, stop = false) {
    const job = this.current;
    if (!job) return;
    this.current = null;
    clearTimeout(job.timer);
    job.signal?.removeEventListener('abort', job.abort);
    if ((stop || ++this.completed >= 128) && this.worker) { const worker = this.worker; this.worker = null; this.completed = 0; worker.terminate(); }
    else this.worker?.unref();
    if (error) job.reject(error); else job.resolve(result);
    this.pump();
  }
  close() {
    this.closed = true;
    if (this.current) this.finish(new Error('source reader closed'), null, true);
    for (const job of this.queue.splice(0)) { job.signal?.removeEventListener('abort', job.abort); job.reject(new Error('source reader closed')); }
    this.worker?.terminate(); this.worker = null;
  }
}
