// The heap-frames prototype measured on a worker's stack, for
// tools/heap-frames.mjs and tools/heap-frames/index.html: it takes the
// module's bytes and answers measure()'s findings, or { error }. A page's
// worker talks through its globals, a Node worker through its parentPort.
import { measure } from './measure.js';

const port = typeof postMessage === 'function' ? null : (await import('node:worker_threads')).parentPort;

/** @param {Uint8Array<ArrayBuffer>} bytes the module */
function run(bytes) {
  let answer;
  try {
    answer = measure(bytes);
  } catch (error) {
    answer = { error: String(error instanceof Error && error.stack ? error.stack : error) };
  }
  if (port) port.postMessage(answer);
  else postMessage(answer);
}

if (port) port.on('message', run);
else globalThis.onmessage = (/** @type {MessageEvent} */ event) => run(event.data);
