#!/usr/bin/env node
/**
 * How deep a compiled procedure recurses (TODO.md, E10, "Stack depth"):
 * `node tools/stack-depth.mjs`. What it prints is recorded in
 * docs/runtime.md, "Stack depth".
 *
 * It measures the machine as the page runs it, the compiled REPL in a worker,
 * with `tools/stack-depth/measure.js`:
 *
 * - in Node, in a `worker_threads` worker;
 * - in Microsoft Edge, headless, in the page's own module worker, with
 *   `--browser`: the repository is served with the headers cross-origin
 *   isolation needs, and the page is read through the DevTools protocol.
 *   `--edge <path>` names msedge.exe when it is not where Windows puts it.
 *
 * A minimal Wasm function's depth (`stackDepth()` in src/wasm/probe.js) is
 * printed beside them, as the ceiling a page cannot raise. Only workers are
 * measured: the page runs the REPL in one, and a trap on a thread without the
 * worker's recovery ends the run.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { stackDepth } from '../src/wasm/probe.js';
import { APP_CONFIG } from './app-config.mjs';
import { inEdge } from './edge-page.mjs';
import { spawnNodeWorker } from './repl-worker-node.mjs';
import { DEEP, measure } from './stack-depth/measure.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const runtime = new Uint8Array(readFileSync(join(ROOT, 'assets/wasm/wdos-runtime.wasm')));
const compiler = new Uint8Array(readFileSync(join(ROOT, 'assets/wasm/wdos-compiler.wasm')));

/**
 * Print a measurement.
 *
 * @param {string} where where it ran
 * @param {import('./stack-depth/measure.js').Measurement} m what it found
 * @returns {void}
 */
function show(where, m) {
  console.log(`${where}, the mark lifted: how deep the engine's stack goes`);
  for (const shape of m.shapes) {
    console.log(`  ${String(shape.depth).padStart(8)}  ${shape.name} (depth counted: ${shape.units})`);
  }
  console.log(`  ${String(m.nesting).padStart(8)}  nesting write printed, of those tried`);
  console.log(`${where}, the default mark (${m.mark}): ${DEEP} deep, spilling to the heap`);
  for (const shape of m.shapes) console.log(`  ${shape.deep ? 'answered' : 'FAILED  '}  ${shape.name}`);
  console.log(`  ${m.deepNesting ? 'answered' : 'FAILED  '}  write of a list nested ${DEEP} deep`);
  if (m.shapes.some((shape) => shape.depth < 0 || !shape.deep) || !m.deepNesting) console.log(m.output.slice(-2000));
}

console.log(`minimal Wasm recursion, Node's main thread: ${stackDepth()} calls`);

{
  const { Worker } = await import('node:worker_threads');
  const inWorker = await new Promise((resolve) => {
    const worker = new Worker(new URL('./stack-depth/minimal-worker.js', import.meta.url));
    worker.on('message', (depth) => {
      resolve(depth);
      void worker.terminate();
    });
  });
  console.log(`minimal Wasm recursion, a Node worker: ${inWorker} calls`);
}
show('node, worker_threads worker', await measure({ runtime, compiler, config: APP_CONFIG, spawn: spawnNodeWorker }));

if (process.argv.includes('--browser')) {
  /** @type {import('./stack-depth/measure.js').Measurement & { minimal: number, minimalInWorker: number }} */
  const found = await inEdge({ page: 'tools/stack-depth/index.html', result: 'stackDepthResult' });
  console.log(`minimal Wasm recursion, Edge's main thread: ${found.minimal} calls`);
  console.log(`minimal Wasm recursion, an Edge module worker: ${found.minimalInWorker} calls`);
  show("edge, the page's module worker", found);
}
