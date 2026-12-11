#!/usr/bin/env node
/**
 * The heap-frames prototype (TODO.md, E11, "Written down and probed first"):
 * `node tools/heap-frames.mjs [--browser] [--edge <path>]`. What it prints is
 * recorded in docs/runtime.md, "Frames on the heap".
 *
 * tools/heap-frames/prototype.lisp writes, through the compiler's own encoder
 * (lib/compiler/wasm.lisp, run by the reference evaluator), a module whose
 * procedures spill their frames to the heap past a depth mark and resume from
 * them, in two ways: unwinding by exception, and by a flag each call site
 * tests (Asyncify's). tools/heap-frames/measure.js checks both against the
 * answers the recursion must give, with handlers and unwind-protect among the
 * frames, and times them beside the code the compiler emits today. It runs in
 * a Node worker, and with `--browser` in Edge's module worker, where the page
 * runs the REPL. The exit status is 1 when a check fails.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import { createCog, evaluate } from '../src/cog/index.js';
import { inEdge } from './edge-page.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const METHODS = /** @type {const} */ (['exception', 'flag']);

/**
 * The prototype's module, for each method.
 *
 * @returns {Record<string, Uint8Array<ArrayBuffer>>} the bytes, by method
 */
function build() {
  const interp = createCog({ readFile: (path) => readFileSync(join(ROOT, path), 'utf8'), libRoot: 'lib' });
  for (const file of ['lib/compiler/wasm.lisp', 'tools/heap-frames/prototype.lisp']) {
    const loaded = evaluate(interp, `(load "${file}")`);
    if (loaded.error) throw new Error(`${file}: ${loaded.error}`);
  }
  /** @type {Record<string, Uint8Array<ArrayBuffer>>} */
  const modules = {};
  for (const method of METHODS) {
    const out = evaluate(interp, `(wasm-module-bytes (heap-frames-module '${method}))`);
    if (out.error) throw new Error(`${method}: ${out.error}`);
    modules[method] = Uint8Array.from(/** @type {unknown[]} */ (out.value), (byte) => Number(byte));
  }
  return modules;
}

/**
 * Measure a module in a Node worker.
 *
 * @param {Uint8Array} bytes the module
 * @returns {Promise<import('./heap-frames/measure.js').Findings>} what it found
 */
function inNodeWorker(bytes) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./heap-frames/worker.js', import.meta.url));
    worker.on('message', (answer) => {
      void worker.terminate();
      if (answer.error) reject(new Error(answer.error));
      else resolve(answer);
    });
    worker.on('error', reject);
    worker.postMessage(bytes);
  });
}

let failed = false;

/**
 * Print one method's findings.
 *
 * @param {string} where where it ran
 * @param {string} method how it unwinds
 * @param {number} size the module's bytes
 * @param {import('./heap-frames/measure.js').Findings} f what it found
 * @returns {void}
 */
function show(where, method, size, f) {
  console.log(`${where}, ${method} (${size} bytes): ${f.checks - f.failures.length} of ${f.checks} checks`);
  for (const failure of f.failures) console.log(`  FAILED ${failure}`);
  if (f.failures.length > 0) failed = true;
  console.log(`  depth with no mark: today's code ${f.plainDepth}, resumable ${f.resumableDepth}`);
  console.log(`  with the mark at 1,000: ${f.deep} deep`);
  console.log(`  ns a call, 1,000 deep: today's code ${f.plainNs}, resumable ${f.resumableNs}`);
  console.log(`  ns a call, 1,000,000 deep, spilling: ${f.spills.map((s) => `mark ${s.mark} ${s.ns}`).join(', ')}`);
}

const modules = build();
for (const method of METHODS) {
  const bytes = /** @type {Uint8Array} */ (modules[method]);
  show('node worker', method, bytes.length, await inNodeWorker(bytes));
}

if (process.argv.includes('--browser')) {
  /** @type {Record<string, Uint8Array>} */
  const extra = {};
  for (const method of METHODS) extra[`heap-frames-${method}.wasm`] = /** @type {Uint8Array} */ (modules[method]);
  const found = await inEdge({ page: 'tools/heap-frames/index.html', result: 'heapFramesResult', extra });
  for (const method of METHODS) {
    show("edge, the page's module worker", method, /** @type {Uint8Array} */ (modules[method]).length, found[method]);
  }
}

process.exitCode = failed ? 1 : 0;
