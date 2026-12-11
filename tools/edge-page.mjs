/**
 * Open one of the repository's pages in headless Microsoft Edge and read what
 * it leaves in a global: the measuring tools' way into a browser's worker
 * (tools/stack-depth.mjs, tools/heap-frames.mjs).
 *
 * The repository is served with the headers cross-origin isolation needs, as
 * the page is, and the page is read through the DevTools protocol. A managed
 * Edge may open a sign-in page in a fresh profile instead of the one asked
 * for, so the page is navigated to once the protocol is up.
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/**
 * msedge.exe: `--edge <path>` on the command line, or where Windows puts it.
 *
 * @returns {string} its path
 * @throws {Error} when there is none
 */
function edgePath() {
  const at = process.argv.indexOf('--edge');
  const edge =
    at >= 0
      ? /** @type {string} */ (process.argv[at + 1])
      : ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(
          (path) => existsSync(path),
        );
  if (edge === undefined) throw new Error('no msedge.exe: name it with --edge <path>');
  return edge;
}

/**
 * Open a page and wait for its result.
 *
 * @param {object} options what to open
 * @param {string} options.page the page, from the repository's root, e.g. `tools/stack-depth/index.html`
 * @param {string} options.result the global the page sets when it is done: an object, with `error` if it failed
 * @param {Record<string, Uint8Array>} [options.extra] more paths to serve, from memory
 * @param {number} [options.timeout] how long to wait, in milliseconds
 * @returns {Promise<any>} the page's result
 */
export async function inEdge({ page, result, extra = {}, timeout = 180000 }) {
  const edge = edgePath();
  /** @type {Record<string, string>} */
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' };
  const server = createServer((request, response) => {
    const url = decodeURIComponent(new URL(request.url ?? '/', 'http://x').pathname);
    const path = normalize(join(ROOT, url));
    const own = extra[url.replace(/^\//, '')];
    if (own === undefined && (!path.startsWith(normalize(ROOT)) || !existsSync(path) || path.endsWith(sep))) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': types[extname(path)] ?? 'application/octet-stream',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    });
    response.end(own ?? readFileSync(path));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  const url = `http://127.0.0.1:${port}/${page}`;
  const profile = mkdtempSync(join(tmpdir(), 'wdos-edge-'));
  const debug = 9300 + Math.floor(Math.random() * 500);
  const browser = spawn(
    edge,
    ['--headless=new', `--remote-debugging-port=${debug}`, `--user-data-dir=${profile}`, '--no-first-run', url],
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
    if (!String(await evaluate('location.href')).startsWith(url)) await call('Page.navigate', { url });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const landed = String(await evaluate('location.href'));
    if (!landed.startsWith(url)) throw new Error(`Edge would not open the page; it is at ${landed}`);
    for (const start = Date.now(); Date.now() - start < timeout; ) {
      const found = await evaluate(`JSON.stringify(globalThis[${JSON.stringify(result)}] ?? null)`);
      if (found !== 'null' && found !== undefined) {
        socket.close();
        const answer = JSON.parse(found);
        if (answer.error) throw new Error(`the page failed: ${answer.error}`);
        return answer;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`the page did not finish in ${timeout / 1000} seconds`);
  } finally {
    browser.kill();
    server.close();
    await new Promise((resolve) => setTimeout(resolve, 500));
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
