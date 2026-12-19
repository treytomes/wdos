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

import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

if (!isMainThread && parentPort !== null) {
  const port = parentPort;
  /** @type {unknown[]} */
  const early = [];
  /** @type {((event: { data: unknown }) => void) | null} */
  let ready = null;
  port.on('message', (data) => (ready === null ? early.push(data) : ready({ data })));
  // Opt-in regression instrumentation only: capture the actual runtime memory
  // and model a paused console packet before the first typed module executes.
  // Production worker code, imports and interrupt/fuel budgets are unchanged.
  let promptSeen = false, staged = false, reported = false;
  /** @type {WebAssembly.Memory | null} */
  let scratchMemory = null;
  const scratchTest = workerData?.stageConsoleScratch === true;
  if (scratchTest) {
    const NativeInstance = WebAssembly.Instance;
    WebAssembly.Instance = class extends NativeInstance {
      /** @param {WebAssembly.Module} module @param {WebAssembly.Imports} [imports] */
      constructor(module, imports) {
        super(module, imports);
        if (this.exports.memory instanceof WebAssembly.Memory && scratchMemory === null)
          scratchMemory = this.exports.memory;
        if (promptSeen && !staged && scratchMemory !== null && typeof this.exports.run === 'function') {
          const bytes = new Uint8Array(scratchMemory.buffer, 32768, 3072);
          for (let i = 0; i < bytes.length; i++) bytes[i] = (i + 17) % 256;
          staged = true;
          WebAssembly.Instance = NativeInstance;
        }
      }
    };
  }
  Object.assign(globalThis, { postMessage: (/** @type {unknown} */ value) => {
    if (scratchTest && value !== null && typeof value === 'object') {
      const message = /** @type {{type?:string,number?:number,args?:unknown[],bytes?:Uint8Array}} */ (value);
      if (message.type === 'call' && message.number === 6 && message.args?.length === 0) promptSeen = true;
      if (!reported && staged && scratchMemory !== null && message.type === 'write' &&
          message.bytes instanceof Uint8Array &&
          new TextDecoder().decode(message.bytes).includes('CONSOLE-SCRATCH-RESUMED')) {
        const bytes = new Uint8Array(scratchMemory.buffer, 32768, 3072);
        const firstMismatch = bytes.findIndex((byte, i) => byte !== (i + 17) % 256);
        port.postMessage({ type: 'test-console-scratch', firstMismatch, prefix: [...bytes.slice(0, 24)] });
        reported = true;
      }
    }
    port.postMessage(value);
  } });
  await import('../src/wasm/repl-worker.js');
  ready = /** @type {(event: { data: unknown }) => void} */ (/** @type {any} */ (globalThis).onmessage);
  for (const data of early.splice(0)) ready({ data });
}

/**
 * Start the compiled REPL's worker in a Node thread.
 *
 * @param {{stageConsoleScratch?: boolean}} [options] opt-in scratch regression only
 * @returns {import('../src/wasm/repl-worker-kernel.js').WorkerPort} it
 */
export function spawnNodeWorker(options = {}) {
  const worker = new Worker(new URL(import.meta.url), { workerData: options });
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
