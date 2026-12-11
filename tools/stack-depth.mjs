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

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { stackDepth } from '../src/wasm/probe.js';
import { spawnNodeWorker } from './repl-worker-node.mjs';
import { measure } from './stack-depth/measure.js';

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
  console.log(where);
  for (const shape of m.shapes) console.log(`  ${String(shape.depth).padStart(8)}  ${shape.name}`);
  console.log(`  ${String(m.nesting).padStart(8)}  nesting write printed, of those tried`);
  if (m.shapes.some((shape) => shape.depth < 0)) console.log(m.output);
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
show('node, worker_threads worker', await measure({ runtime, compiler, spawn: spawnNodeWorker }));

if (process.argv.includes('--browser')) {
  const found = await inEdge();
  console.log(`minimal Wasm recursion, Edge's main thread: ${found.minimal} calls`);
  console.log(`minimal Wasm recursion, an Edge module worker: ${found.minimalInWorker} calls`);
  show("edge, the page's module worker", found);
}

/**
 * Run the measurement in headless Edge.
 *
 * @returns {Promise<import('./stack-depth/measure.js').Measurement & { minimal: number, minimalInWorker: number }>} what the page found
 */
async function inEdge() {
  const at = process.argv.indexOf('--edge');
  const edge =
    at >= 0
      ? /** @type {string} */ (process.argv[at + 1])
      : ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(
          (path) => existsSync(path),
        );
  if (edge === undefined) throw new Error('no msedge.exe: name it with --edge <path>');

  /** @type {Record<string, string>} */
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' };
  const server = createServer((request, response) => {
    const path = normalize(join(ROOT, decodeURIComponent(new URL(request.url ?? '/', 'http://x').pathname)));
    if (!path.startsWith(normalize(ROOT)) || !existsSync(path) || path.endsWith(sep)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': types[extname(path)] ?? 'application/octet-stream',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    });
    response.end(readFileSync(path));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  const profile = mkdtempSync(join(tmpdir(), 'wdos-edge-'));
  const debug = 9300 + Math.floor(Math.random() * 500);
  const browser = spawn(
    edge,
    [
      '--headless=new',
      `--remote-debugging-port=${debug}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      `http://127.0.0.1:${port}/tools/stack-depth/index.html`,
    ],
    { stdio: 'ignore' },
  );
  try {
    /** @type {string | undefined} */
    let socketUrl;
    let seen = 'nothing';
    for (const start = Date.now(); socketUrl === undefined && Date.now() - start < 20000; ) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      try {
        const targets = /** @type {{ type: string, url: string, webSocketDebuggerUrl: string }[]} */ (
          await (await fetch(`http://127.0.0.1:${debug}/json`)).json()
        );
        seen = JSON.stringify(targets.map((t) => [t.type, t.url]));
        // A managed Edge may open a sign-in page in a new profile instead of
        // the one asked for: any page will do, as it is navigated below.
        socketUrl = targets.find((t) => t.type === 'page')?.webSocketDebuggerUrl;
      } catch (error) {
        // Edge is still starting.
        seen = String(error);
      }
    }
    if (socketUrl === undefined) throw new Error(`Edge did not open the page for the DevTools protocol: ${seen}`);
    const socket = new WebSocket(socketUrl);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = reject;
    });
    let id = 0;
    /** @param {string} method @param {object} params @returns {Promise<any>} its result */
    const call = (method, params) =>
      new Promise((resolve) => {
        const mine = (id += 1);
        socket.onmessage = (event) => {
          const message = JSON.parse(String(event.data));
          if (message.id === mine) resolve(message.result);
        };
        socket.send(JSON.stringify({ id: mine, method, params }));
      });
    /** @param {string} expression @returns {Promise<any>} its value */
    const evaluate = async (expression) => (await call('Runtime.evaluate', { expression, returnByValue: true }))?.result?.value;
    const page = `http://127.0.0.1:${port}/tools/stack-depth/index.html`;
    if (!String(await evaluate('location.href')).startsWith(page)) await call('Page.navigate', { url: page });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const landed = String(await evaluate('location.href'));
    if (!landed.startsWith(page)) throw new Error(`Edge would not open the page; it is at ${landed}`);
    for (const start = Date.now(); Date.now() - start < 180000; ) {
      const found = await evaluate('JSON.stringify(globalThis.stackDepthResult ?? null)');
      if (found !== 'null' && found !== undefined) {
        socket.close();
        const result = JSON.parse(found);
        if (result.error) throw new Error(`the page failed: ${result.error}`);
        return result;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error('the page did not finish in three minutes');
  } finally {
    browser.kill();
    server.close();
    await new Promise((resolve) => setTimeout(resolve, 500));
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
