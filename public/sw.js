/**
 * The wdos offline shell.
 *
 * Served from the site root, so its scope is the whole app: the console page,
 * the demos and every module the display system imports. The shell is precached
 * on install, and anything else same-origin is cached as it is requested, so a
 * session that has visited once starts with no network at all.
 *
 * Navigations go to the network first: a new deployment is picked up on the
 * next load instead of being pinned behind a stale cache. Everything else is
 * cache-first, because the modules and the atlas are content that only changes
 * with a deployment.
 *
 * The cache name carries a version derived from the precached files themselves:
 * `npm run shell` hashes them into VERSION, and the installed-app paces fail if
 * a precached file changes without it moving. The activate step drops every
 * other cache, so a deployment's new shell can never be served from an old one.
 */

/** The shell's content hash, written by `npm run shell`; never edited by hand. */
const VERSION = '5f0238257ce1';
const CACHE = `wdos-${VERSION}`;

/** The shell, precached on install. Every entry is checked by tools/paces-pwa.mjs. */
const PRECACHE = [
  './',
  './index.html',
  './app.js',
  './demo.html',
  './demo.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './assets/fonts/cp437-8x12.atlas.png',
  './assets/fonts/cp437-8x12.atlas.json',
  './assets/wasm/wdos-kernel.wasm',
  './assets/wasm/wdos-runtime.wasm',
  './assets/wasm/wdos-compiler.wasm',
  './lib/cl.lisp',
  './lib/compiler/syntax-rules.lisp',
  './lib/test.lisp',
  './src/cog/builtins.js',
  './src/cog/errors.js',
  './src/cog/index.js',
  './src/cog/interpreter.js',
  './src/cog/kernel.js',
  './src/cog/numbers.js',
  './src/cog/printer.js',
  './src/cog/programs.js',
  './src/cog/reader.js',
  './src/cog/system.js',
  './src/cog/values.js',
  './src/core/screen.js',
  './src/display/color.js',
  './src/display/display.js',
  './src/display/font-atlas.js',
  './src/display/index.js',
  './src/display/manager.js',
  './src/display/page.js',
  './src/display/pixel.js',
  './src/display/solid-color.js',
  './src/display/sprite.js',
  './src/display/text.js',
  './src/display/tile.js',
  './src/fs/path.js',
  './src/fs/providers/console.js',
  './src/fs/providers/db.js',
  './src/fs/providers/host.js',
  './src/fs/providers/memory.js',
  './src/fs/providers/net.js',
  './src/fs/providers/opfs.js',
  './src/fs/root.js',
  './src/fs/seed.js',
  './src/fs/status.js',
  './src/fs/vfs.js',
  './src/lisp/compile.js',
  './src/lisp/evaluator.js',
  './src/lisp/fs.js',
  './src/lisp/index.js',
  './src/lisp/library.js',
  './src/lisp/reader.js',
  './src/lisp/session.js',
  './src/lisp/values.js',
  './src/os/abi.js',
  './src/os/console.js',
  './src/os/image-files.js',
  './src/os/image.js',
  './src/os/wasm.js',
  './src/os/home.js',
  './src/os/host.js',
  './src/os/index.js',
  './src/os/kernel.js',
  './src/os/memory.js',
  './src/os/native.js',
  './src/os/picker.js',
  './src/os/requests.js',
  './src/os/store.js',
  './src/wasm/math.js',
  './src/wasm/repl-kernel.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(PRECACHE);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(request.mode === 'navigate' ? networkFirst(request) : cacheFirst(request));
});

/** A fresh page when the network answers, the cached shell when it does not. */
async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch {
    return (await cache.match(request)) ?? (await cache.match('./index.html')) ?? Response.error();
  }
}

/** Modules and the atlas: the cache answers, the network fills it in. */
async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;

  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch {
    return Response.error();
  }
}
