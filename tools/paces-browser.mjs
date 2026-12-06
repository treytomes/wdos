#!/usr/bin/env node
/**
 * The visible pacing page: `npm run paces -- --browser`.
 *
 * Builds the atlas if it is missing, serves the repository root over HTTP so
 * the page can import `src/display/` and fetch the atlas the way the site does,
 * opens the page in the default browser and keeps the server up until Ctrl+C.
 * Pass `--no-open` on a machine without a browser and open the printed URL.
 */

import { spawn, spawnSync } from 'node:child_process';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const PAGE = '/tools/paces-browser/index.html';
const ATLAS_PNG = join(ROOT, 'assets/fonts/cp437-8x12.atlas.png');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
};

if (!existsSync(ATLAS_PNG)) {
  const built = spawnSync(process.execPath, [join(HERE, 'make-font-atlas.mjs')], {
    stdio: 'inherit',
  });
  if (built.status !== 0) {
    console.error('browser paces: could not build the font atlas');
    process.exit(1);
  }
}

/** Map a request path to a file inside the repository, or null. */
function resolveFile(requestUrl) {
  const pathname = decodeURIComponent(new URL(requestUrl ?? '/', 'http://localhost').pathname);
  const file = normalize(join(ROOT, pathname));
  return file === ROOT || file.startsWith(ROOT + sep) ? file : null;
}

const server = createServer((request, response) => {
  let file = resolveFile(request.url);
  if (!file) {
    response.writeHead(403);
    response.end('forbidden');
    return;
  }

  try {
    if (statSync(file).isDirectory()) file = join(file, 'index.html');
    if (!existsSync(file)) {
      response.writeHead(404);
      response.end('not found');
      return;
    }
  } catch {
    response.writeHead(404);
    response.end('not found');
    return;
  }

  response.writeHead(200, {
    'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
    'cache-control': 'no-store',
  });
  createReadStream(file).pipe(response);
});

server.on('error', (error) => {
  console.error(`browser paces: ${error.message}`);
  process.exitCode = 1;
});

server.listen(0, '127.0.0.1', () => {
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}${PAGE}`;
  console.log(`browser paces: ${url}`);
  console.log('The scenarios run visibly on the page; quit with Ctrl+C.');
  if (!process.argv.includes('--no-open')) open(url);
});

/** Hand the URL to the platform opener; a missing opener is not an error. */
function open(url) {
  const [command, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]];

  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {
      console.log(`browser paces: could not open a browser; open ${url} yourself`);
    });
    child.unref();
  } catch {
    console.log(`browser paces: could not open a browser; open ${url} yourself`);
  }
}

function stop() {
  server.close(() => process.exit(0));
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);
