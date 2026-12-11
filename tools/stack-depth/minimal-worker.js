// A minimal Wasm function's depth on a worker's stack, for
// tools/stack-depth.mjs and tools/stack-depth/index.html: the ceiling
// compiled code in a worker sits under. A page's worker answers through its
// global postMessage, a Node worker through its parentPort.
import { stackDepth } from '../../src/wasm/probe.js';

const depth = stackDepth();
if (typeof postMessage === 'function') postMessage(depth);
else (await import('node:worker_threads')).parentPort?.postMessage(depth);
