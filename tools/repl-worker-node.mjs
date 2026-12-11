/**
 * The compiled REPL's worker under Node, for the paces: `src/wasm/repl-worker.js`
 * is written for a page's module worker, which takes messages through
 * `onmessage` and sends them with `postMessage` on its global. Node's
 * `worker_threads` speaks through `parentPort` instead.
 *
 * Imported on the main thread, this module offers `spawnNodeWorker`, a
 * `WorkerPort` for `createReplWorkerKernel`'s `spawn`. Run as the worker, it
 * gives the global those two names and imports the page's worker module.
 */

import { Worker, isMainThread, parentPort } from 'node:worker_threads';

if (!isMainThread && parentPort !== null) {
  const port = parentPort;
  /** @type {unknown[]} */
  const early = [];
  /** @type {((event: { data: unknown }) => void) | null} */
  let ready = null;
  port.on('message', (data) => (ready === null ? early.push(data) : ready({ data })));
  Object.assign(globalThis, { postMessage: (/** @type {unknown} */ message) => port.postMessage(message) });
  await import('../src/wasm/repl-worker.js');
  ready = /** @type {(event: { data: unknown }) => void} */ (/** @type {any} */ (globalThis).onmessage);
  for (const data of early.splice(0)) ready({ data });
}

/**
 * Start the compiled REPL's worker in a Node thread.
 *
 * @returns {import('../src/wasm/repl-worker-kernel.js').WorkerPort} it
 */
export function spawnNodeWorker() {
  const worker = new Worker(new URL(import.meta.url));
  return {
    post: (message) => worker.postMessage(message),
    listen: (handler) => {
      worker.on('message', handler);
      worker.on('error', (/** @type {unknown} */ error) =>
        handler({ type: 'fault', message: error instanceof Error ? error.message : String(error) }),
      );
    },
    terminate: () => void worker.terminate(),
  };
}
