export class AnalysisQueue {
  constructor(limit = 2) { this.limit = limit; this.active = 0; this.queue = []; this.closed = false; }
  run(work, signal) {
    return new Promise((resolve, reject) => {
      if (this.closed || signal?.aborted) { reject(Object.assign(new Error('analysis cancelled'), { name: 'AbortError' })); return; }
      if (this.queue.length >= 32) { reject(new Error('compiler analysis queue is full')); return; }
      const task = { work, signal, resolve, reject };
      task.abort = () => { this.queue = this.queue.filter((entry) => entry !== task); reject(Object.assign(new Error('analysis cancelled'), { name: 'AbortError' })); };
      signal?.addEventListener('abort', task.abort, { once: true });
      this.queue.push(task); this.pump();
    });
  }
  pump() {
    while (!this.closed && this.active < this.limit && this.queue.length) {
      const task = this.queue.shift();
      task.signal?.removeEventListener('abort', task.abort);
      if (task.signal?.aborted) { task.abort(); continue; }
      this.active++;
      Promise.resolve().then(task.work).then(task.resolve, task.reject).finally(() => { this.active--; this.pump(); });
    }
  }
  close() {
    this.closed = true;
    for (const task of this.queue.splice(0)) { task.signal?.removeEventListener('abort', task.abort); task.abort(); }
  }
}
