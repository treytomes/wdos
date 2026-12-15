// Node transport adapter for the same compiled worker used in the page.
import { parentPort } from 'node:worker_threads';
if (!parentPort) throw new Error('compiled worker needs a parent port');
const port = parentPort;
/** @type {unknown[]} */ const early = [];
/** @type {((event:{data:unknown})=>void)|null} */ let ready = null;
port.on('message', (data) => ready ? ready({ data }) : early.push(data));
globalThis.postMessage = (message) => port.postMessage(message);
await import('../wasm/repl-worker.js');
ready = /** @type {(event:{data:unknown})=>void} */ (/** @type {unknown} */ (globalThis.onmessage));
for (const data of early.splice(0)) ready({ data });
