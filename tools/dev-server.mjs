/**
 * The static server a page is served from when it must be cross-origin
 * isolated: `npm run tauri:dev` for `dist/`, and `tools/edge-page.mjs` for a
 * page it opens in headless Edge.
 *
 * The Tauri CLI's own dev server
 * (`crates/tauri-cli/src/dev/builtin_dev_server.rs`) sends a content type and
 * nothing else, so a page it serves is not isolated: `crossOriginIsolated` is
 * false and there is no `SharedArrayBuffer`. The compiled REPL's machine runs in
 * a worker that blocks on its calls, so the desktop window's page said it could
 * not start. The built app gets the headers from `src-tauri/tauri.conf.json`'s
 * `app.security.headers`, delivered by wry on the `tauri://localhost` custom
 * protocol; this server sends the same ones, so development and the built app
 * run the same page.
 *
 * Files are read from the folder on each request, so a rebuild of `dist/` needs
 * no restart; `no-store` keeps the webview from holding an old copy.
 */

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';

/** The port the Tauri CLI's own dev server would take. */
const FIRST_PORT = 1430;

/** How many ports to try before giving up. */
const PORT_ATTEMPTS = 20;

/** The headers that make a page cross-origin isolated, as the desktop app sends. */
const ISOLATION = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
  // A rebuild must be seen at the next reload, not an old copy.
  'Cache-Control': 'no-store',
};

/** What the pages hold, by extension. */
const TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.wasm', 'application/wasm'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.css', 'text/css; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json'],
  ['.ico', 'image/x-icon'],
]);

/**
 * A running server.
 *
 * @typedef {object} DevServer
 * @property {string} url the root URL, such as `http://127.0.0.1:1430`
 * @property {number} port the port it took
 * @property {() => Promise<void>} close stop it, settling once it has stopped
 */

/**
 * The file a request's path names, inside `dir`: the path itself, the page of
 * that name, the folder's index, or `index.html` in place of a path that names
 * nothing, as the Tauri CLI's server does.
 *
 * @param {string} dir the folder served
 * @param {string} path the request's path, beginning with `/`, without its query
 * @returns {Promise<string | null>} the file, or null when there is none
 */
async function fileFor(dir, path) {
  const relative = path.replace(/^\/+/, '');
  const base = relative === '' || relative.endsWith('/') ? `${relative}index.html` : relative;
  for (const candidate of [base, `${base}.html`, `${base}/index.html`, 'index.html']) {
    const file = join(dir, normalize(candidate));
    // A path of `..` segments resolves outside `dir`; such a request is not served.
    if (!file.startsWith(dir + sep)) continue;
    try {
      if ((await stat(file)).isFile()) return file;
    } catch {
      // The next candidate, or none.
    }
  }
  return null;
}

/**
 * Serve `dir`, and `extra` from memory before it, with the cross-origin
 * isolation headers, on `port` or the next free one after it.
 *
 * @param {{ dir: string, extra?: Record<string, Uint8Array>, port?: number, log?: boolean }} options `dir` is served; `extra` maps a path without its leading slash to the bytes to send for it; `port` is where to start (0 asks the system, and takes one attempt); `log` prints each request
 * @returns {Promise<DevServer>} the running server
 */
export function startDevServer({ dir, extra = {}, port = FIRST_PORT, log = false }) {
  const server = createServer((request, response) => {
    void answer(request, response);
  });

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   * @returns {Promise<void>} once the answer is written
   */
  async function answer(request, response) {
    const url = request.url ?? '/';
    if (log) console.error(`dev server: ${request.method ?? 'GET'} ${url}`);
    /** @type {string} */
    let path;
    try {
      path = decodeURIComponent(url.split('?')[0] ?? '/');
    } catch {
      path = '/';
    }

    /** The answer for a body that is already in hand, or for a miss. */
    const send = (/** @type {number} */ status, /** @type {string} */ type, /** @type {Uint8Array | string} */ body) => {
      response.writeHead(status, { ...ISOLATION, 'Content-Type': type });
      response.end(request.method === 'HEAD' ? undefined : body);
    };

    const own = extra[path.replace(/^\/+/, '')];
    if (own !== undefined) {
      send(200, TYPES.get(extname(path)) ?? 'application/octet-stream', own);
      return;
    }

    const file = await fileFor(dir, path);
    if (file === null) {
      send(404, 'text/plain; charset=utf-8', `not found: ${url}\n`);
      return;
    }
    response.writeHead(200, { ...ISOLATION, 'Content-Type': TYPES.get(extname(file)) ?? 'application/octet-stream' });
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    const stream = createReadStream(file);
    stream.on('error', () => response.end());
    stream.pipe(response);
  }

  return new Promise((resolve, reject) => {
    let candidate = port;
    let tries = 0;
    server.on('error', (error) => {
      // Another server on that port: the next one, while there are any left.
      if (/** @type {NodeJS.ErrnoException} */ (error).code === 'EADDRINUSE' && tries < PORT_ATTEMPTS) {
        tries += 1;
        candidate += 1;
        listen();
        return;
      }
      reject(error);
    });
    const listen = () => {
      server.listen(candidate, '127.0.0.1', () => {
        const address = server.address();
        const taken = typeof address === 'object' && address !== null ? address.port : candidate;
        resolve({
          url: `http://127.0.0.1:${taken}`,
          port: taken,
          close: () =>
            new Promise((done, failed) => {
              server.close((error) => (error ? failed(error) : done()));
            }),
        });
      });
    };
    listen();
  });
}
