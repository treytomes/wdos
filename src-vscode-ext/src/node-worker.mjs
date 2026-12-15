// Node adapter for the exact worker used by the wdos page.
import { parentPort, workerData } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const early = [];
let ready = null;
parentPort.on('message', (data) => ready ? ready({ data }) : early.push(data));
globalThis.postMessage = (message) => parentPort.postMessage(message);
await import(pathToFileURL(resolve(workerData.root, 'src/wasm/repl-worker.js')).href);
ready = globalThis.onmessage;
for (const data of early.splice(0)) ready({ data });
