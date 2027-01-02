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
 * Every response it serves carries the cross-origin isolation headers (COOP
 * and COEP), which GitHub Pages cannot send. A page this worker serves is then
 * cross-origin isolated, so it has `SharedArrayBuffer` and `Atomics.wait`, and
 * the machine can run in a worker that blocks on its calls (TODO.md, E7). The
 * page loads nothing from another origin, so `require-corp` costs nothing.
 *
 * The cache name carries a version derived from the precached files themselves:
 * `npm run shell` hashes them into VERSION, and the installed-app paces fail if
 * a precached file changes without it moving. The activate step drops every
 * other cache, so a deployment's new shell can never be served from an old one.
 */

/** The shell's content hash, written by `npm run shell`; never edited by hand. */
const VERSION = '5ebfc9bd1a92';
const CACHE = `wdos-${VERSION}`;

// What another app shares with the installed app (the manifest's
// `share_target`) is posted to `./share`; the worker keeps it in a cache of its
// own and sends the page to `./?shared`, which takes it (src/os/arrivals.js,
// whose SHARE_CACHE, SHARE_ACTION and SHARE_WAITING these match).
const SHARE_CACHE = 'wdos-share';
const SHARE_ACTION = 'share';
const SHARE_WAITING = 'shared';

/** The largest shared file kept; a larger one is left out, and the page says so. */
const SHARE_FILE_MAX = 16 * 1024 * 1024;

/**
 * The shell, precached on install. Every entry is checked by tools/paces-pwa.mjs.
 * The pages at ./docs/manual/ are HTML the site build makes from
 * docs/manual/*.md, so the console link to the manual works offline too. The
 * programs at ./docs/examples/ are seeded at /usr/examples, so they boot
 * offline.
 */
// `./package.json` is the app's config: the page fetches it for the name and
// version its boot header prints, so it is there offline too.
const PRECACHE = [
  './',
  './index.html',
  './app.js',
  './demo.html',
  './demo.js',
  './manifest.webmanifest',
  './package.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './assets/fonts/cp437-8x12.atlas.png',
  './assets/fonts/cp437-8x12.atlas.json',
  './assets/wasm/wdos-runtime.wasm',
  './assets/wasm/wdos-compiler.wasm',
  './lib/cl.lisp',
  './lib/color.lisp',
  './lib/binary.lisp',
  './lib/zip.lisp',
  './lib/zip/reader.lisp',
  './lib/zip/inventory.lisp',
  './lib/zip/crc32.lisp',
  './lib/zip/native.lisp',
  './lib/zip/inflate.lisp',
  './lib/zip/payload.lisp',
  './lib/zip/safe.lisp',
  './lib/zip/progress.lisp',
  './lib/zip/zip.lisp',
  './docs/examples/zip-local.lisp',
  './docs/examples/zip-download.lisp',
  './lib/audio.lisp',
  './lib/audio-synth.lisp',
  './lib/sfx.lisp',
  './assets/sounds/brick.sfx',
  './assets/sounds/build.sfx',
  './assets/sounds/capture.sfx',
  './assets/sounds/crash.sfx',
  './assets/sounds/game-over.sfx',
  './assets/sounds/level-up.sfx',
  './assets/sounds/line-clear.sfx',
  './assets/sounds/lock.sfx',
  './assets/sounds/paddle.sfx',
  './assets/sounds/pickup.sfx',
  './assets/sounds/power-on.sfx',
  './assets/sounds/rotate.sfx',
  './assets/sounds/score.sfx',
  './assets/sounds/victory.sfx',
  './assets/sounds/wall.sfx',
  './assets/images/jrpg-tiles.svg',
  './assets/images/slime-walk.svg',
  './src/fs/audio-protocol.js',
  './src/fs/providers/audio.js',
  './src/os/audio-backend.js',
  './src/os/view-controls.js',
  './src/os/window-exit.js',
  './src/os/pcm-stream.js',
  './src/os/audio-sleep.js',
  './docs/examples/audio-tone.lisp',
  './docs/examples/audio-overlap.lisp',
  './docs/examples/audio-status.lisp',
  './docs/examples/audio-voice-control.lisp',
  './docs/examples/audio-voice-completion.lisp',
  './docs/examples/audio-longform.lisp',
  './docs/examples/audio-master-volume.lisp',
  './docs/examples/audio-stream.lisp',
  './docs/examples/audio-stream-underrun.lisp',
  './docs/examples/audio-seeded.lisp',
  './docs/examples/audio-seeded-play.lisp',
  './docs/examples/audio-extended.lisp',
  './docs/examples/audio-extended-play.lisp',
  './docs/manual/14-finite-audio.html',
  './docs/manual/15-standalone-applications.html',
  './docs/manual/16-databases.html',
  './docs/manual/17-host-programs.html',
  './docs/manual/18-xml.html',
  './docs/manual/19-raster-drawing.html',
  './docs/manual/20-svg-graphics.html',
  './docs/manual/21-shared-data-and-math.html',
  './docs/applications/eliza.app.json',
  './lib/console-event.lisp',
  './lib/input-event.lisp',
  './lib/display.lisp',
  './lib/console-ui.lisp',
  './lib/console-ui/init.lisp',
  './lib/console-ui/application.lisp',
    './lib/console-ui/controls.lisp',
    './lib/console-ui/markdown.lisp',
    './lib/console-ui/markdown-rows.lisp',
    './lib/console-ui/text-editor.lisp',
    './lib/console-ui/editor-model.lisp',
    './lib/console-ui/editor-buffer.lisp',
    './lib/console-ui/editor-view.lisp',
    './lib/console-ui/editor-navigation.lisp',
    './lib/console-ui/editor-search.lisp',
    './lib/console-ui/editor-syntax.lisp',
    './lib/console-ui/text-input.lisp',
    './lib/console-ui/editor-clipboard.lisp',
    './lib/console-ui/radio.lisp',
    './lib/console-ui/checkbox.lisp',
    './lib/console-ui/textbox.lisp',
    './lib/console-ui/dialog.lisp',
    './lib/console-ui/file-selection.lisp',
  './lib/console-ui/events.lisp',
  './lib/console-ui/geometry.lisp',
  './lib/console-ui/views.lisp',
  './lib/console-ui/menu.lisp',
  './lib/console-ui/menu-bar.lisp',
  './docs/examples/console-backdrop-init.lisp',
  './docs/examples/pointer-inspector.lisp',
  './docs/examples/pointer-console-draw.lisp',
  './docs/examples/pointer-wheel-units.lisp',
  './src/os/graphics.js',
  './src/os/bitmap.js',
  './src/os/sprites.js',
  './src/os/tiles.js',
  './src/os/displays.js',
  './src/os/bitmap-files.js',
  './src/os/png.js',
  './src/os/pixel-control.js',
  './lib/compiler/syntax-rules.lisp',
  './lib/core.lisp',
  './lib/documentation.lisp',
  './lib/format.lisp',
  './lib/json.lisp',
  './lib/net.lisp',
  './lib/sql.lisp',
  './lib/proc.lisp',
  './lib/pretty.lisp',
  './lib/console-view.lisp',
  './lib/view-svg.lisp',
  './lib/editor-file.lisp',
  './lib/utf8.lisp',
  './lib/file-data.lisp',
  './lib/grfon.lisp',
  './lib/dotenv.lisp',
  './lib/sexp.lisp',
  './lib/random.lisp',
  './lib/data-table.lisp',
  './lib/sha256.lisp',
  './lib/vector-math.lisp',
  './lib/xml.lisp',
  './lib/raster.lisp',
  './lib/svg.lisp',
  './lib/tiled.lisp',
  './docs/examples/tiled-map.lisp',
  './docs/examples/view-svg.lisp',
  './lib/clipboard.lisp',
  './lib/toast.lisp',
  './lib/system/toast-service.lisp',
  './src/fs/clipboard.js',
  './src/fs/providers/clipboard.js',
  './src/fs/providers/toast.js',
  './src/fs/toast.js',
  './src/os/clipboard-browser.js',
  './lib/prompt.lisp',
  './lib/regex.lisp',
  './lib/test.lisp',
  './docs/examples/common-lisp.lisp',
  './docs/examples/conditions.lisp',
  './docs/examples/control.lisp',
  './docs/examples/files.lisp',
  './docs/examples/format.lisp',
  './docs/examples/hash-tables.lisp',
  './docs/examples/json.lisp',
  './docs/examples/lists.lisp',
  './docs/examples/macros.lisp',
  './docs/examples/net.lisp',
  './docs/examples/sql.lisp',
  './docs/examples/proc.lisp',
  './docs/examples/numbers.lisp',
  './docs/examples/pretty.lisp',
  './docs/examples/xml-read.lisp',
  './docs/examples/xml-roundtrip.lisp',
  './docs/examples/regex.lisp',
  './docs/examples/records.lisp',
  './docs/examples/records-db.lisp',
  './docs/examples/shapes.lisp',
  './docs/examples/strings.lisp',
  './docs/examples/testing.lisp',
  './docs/examples/using-a-library.lisp',
  './docs/examples/vectors.lisp',
  './src/cog/builtins.js',
  './src/cog/errors.js',
  './src/cog/index.js',
  './src/cog/interpreter.js',
  './src/cog/kernel.js',
  './src/cog/sounds.js',
  './src/cog/images.js',
  './src/cog/utilities.js',
  './src/cog/games.js',
  './usr/games/common/init.lisp',
  './usr/games/README.md',
  './usr/games/common/math.lisp',
  './usr/games/common/grid.lisp',
  './usr/games/common/physics.lisp',
  './usr/games/common/controls.lisp',
  './usr/games/common/console.lisp',
  './usr/games/common/ui.lisp',
  './usr/games/common/sound.lisp',
  './usr/games/common/README.md',
  './usr/games/breakout/init.lisp',
  './usr/games/breakout/README.md',
  './usr/games/jezzball/init.lisp',
  './usr/games/jezzball/jezzball-core.lisp',
  './usr/games/jezzball/README.md',
  './usr/games/nibbles/init.lisp',
  './usr/games/nibbles/nibbles-core.lisp',
  './usr/games/nibbles/README.md',
  './usr/games/pong/init.lisp',
  './usr/games/pong/pong.lisp',
  './usr/games/pong/README.md',
  './usr/games/tetris/init.lisp',
  './usr/games/tetris/tetris-core.lisp',
  './usr/games/tetris/README.md',
  './usr/util/bfxr/init.lisp',
  './usr/util/bfxr/bfxr-core.lisp',
  './usr/util/bfxr/sfx.lisp',
  './usr/util/bfxr/support/math.lisp',
  './usr/util/bfxr/support/grid.lisp',
  './usr/util/bfxr/support/ui.lisp',
  './usr/util/bfxr/support/controls.lisp',
  './usr/util/bfxr/support/console.lisp',
  './usr/util/bfxr/README.md',
  './usr/util/edit/init.lisp',
  './usr/util/edit/help.lisp',
  './usr/util/edit/app/application.lisp',
  './usr/util/edit/app/chrome.lisp',
  './usr/util/edit/app/editing.lisp',
  './usr/util/edit/app/files.lisp',
  './usr/util/edit/app/search.lisp',
  './usr/util/edit/app/workspace.lisp',
  './usr/util/edit/model/document.lisp',
  './usr/util/edit/model/search.lisp',
  './usr/util/edit/model/workspace.lisp',
  './usr/util/edit/README.md',
  './src/cog/numbers.js',
  './src/cog/printer.js',
  './src/cog/programs.js',
  './src/cog/reader.js',
  './src/cog/system.js',
  './src/cog/values.js',
  './src/config.js',
  './src/core/screen.js',
  './src/display/color.js',
  './src/display/display.js',
  './src/display/font-atlas.js',
  './src/display/capture.js',
  './src/display/index.js',
  './src/display/manager.js',
  './src/display/toasts.js',
  './src/display/page.js',
  './src/display/pixel.js',
  './src/display/solid-color.js',
  './src/display/sprite.js',
  './src/display/text.js',
  './src/display/tile.js',
  './src/fs/listing.js',
  './src/fs/path.js',
  './src/fs/sha256.js',
  './src/fs/byte-storage.js',
  './src/fs/inflate.js',
  './src/fs/providers/inflate.js',
  './src/fs/providers/hash.js',
  './src/fs/control.js',
  './src/fs/console-batch.js',
  './src/host/console-batch.js',
  './src/host/console-batch.js.map',
  './src/host/audio-sleep-policy.js',
  './src/host/audio-sleep-policy.js.map',
  './src/host/view-settings.js',
  './src/host/view-settings.js.map',
  './src/host/jobs.js',
  './src/host/numeric.js',
  './src/host/runtime.js',
  './src/input/console.js',
  './src/input/prompt-clipboard.js',
  './src/input/editor-tokens.js',
  './src/input/presentation.js',
  './src/input/events.js',
  './src/input/text.js',
  './src/input/pointer.js',
  './src/input/context.js',
  './docs/examples/console-drawing.lisp',
  './docs/examples/console-ui.lisp',
  './docs/examples/finite-frames.lisp',
  './docs/examples/program-text.lisp',
  './docs/examples/pixel-shapes.lisp',
  './docs/examples/pixel-points.lisp',
  './docs/examples/pixel-curves.lisp',
  './docs/examples/rgba-image.lisp',
  './docs/examples/raster-tile.lisp',
  './docs/examples/raster-strokes.lisp',
  './docs/examples/svg-validate.lisp',
  './docs/examples/clipboard-copy.lisp',
  './docs/examples/clipboard-read.lisp',
  './docs/examples/clipboard-smoke.lisp',
  './docs/examples/system-toasts.lisp',
  './docs/examples/svg-tiles.lisp',
  './docs/examples/svg-sprites.lisp',
  './docs/examples/jrpg-scene.lisp',
  './docs/examples/bitmap-images.lisp',
  './docs/examples/bitmap-png.lisp',
  './docs/examples/bitmap-png-draw.lisp',
  './docs/examples/sprite-bounds.lisp',
  './docs/examples/sprite-animation.lisp',
  './docs/examples/tile-map.lisp',
  './docs/examples/tile-composition.lisp',
  './docs/examples/offscreen-reuse.lisp',
  './docs/examples/offscreen-capture.lisp',
  './docs/examples/display-demo.lisp',
  './docs/examples/display-demo-ui.lisp',
  './docs/examples/keyboard-inspectors.lisp',
  './docs/examples/unicode-buffer.lisp',
  './docs/examples/input-mixed-devices.lisp',
  './docs/examples/input-native-acceptance.lisp',
  './docs/examples/host-save-context.lisp',
  './docs/examples/input-secondary-click.lisp',
  './docs/examples/prompt-settings.lisp',
  './docs/examples/binary-octets.lisp',
  './docs/examples/cli-arguments.lisp',
  './docs/examples/cli-stdin.lisp',
  './src/fs/providers/console.js',
  './src/fs/providers/db.js',
  './src/fs/providers/host.js',
  './src/fs/providers/memory.js',
  './src/fs/providers/net.js',
  './src/fs/providers/opfs.js',
  './src/fs/providers/sql.js',
  './src/fs/providers/proc.js',
  './src/fs/root.js',
  './src/fs/seed.js',
  './src/fs/status.js',
  './src/fs/vfs.js',
  './src/fs/extraction.js',
  './src/os/abi.js',
  './src/os/console.js',
  './src/os/disk.js',
  './src/os/image-files.js',
  './src/os/home.js',
  './src/os/host-key.js',
  './src/os/prompt-command.js',
  './src/os/arrivals.js',
  './src/os/session-save.js',
  './src/os/host.js',
  './src/os/index.js',
  './src/os/kernel.js',
  './src/os/memory.js',
  './src/os/native.js',
  './src/os/requests.js',
  './src/os/store.js',
  './src/os/terminal-control.js',
  './src/os/user-config.js',
  './src/wasm/identity.js',
  './src/wasm/math.js',
  './src/wasm/probe.js',
  './src/wasm/repl-worker-kernel.js',
  './src/wasm/repl-worker.js',
  './docs/manual/index.html',
  './docs/manual/01-getting-started.html',
  './docs/manual/02-the-prompt.html',
  './docs/manual/03-files-and-directories.html',
  './docs/manual/04-source-files.html',
  './docs/manual/05-images.html',
  './docs/manual/06-errors-and-the-break-loop.html',
  './docs/manual/07-when-something-goes-wrong.html',
  './docs/manual/08-glossary.html',
  './docs/manual/09-records.html',
  './docs/manual/10-hash-tables.html',
  './docs/manual/11-regular-expressions.html',
  './docs/manual/12-console-input-and-layers.html',
  './docs/manual/13-network-resources.html',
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
      // A share not yet taken is kept across a new version.
      await Promise.all(
        names.filter((name) => name !== CACHE && name !== SHARE_CACHE).map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.method === 'POST' && url.href === new URL(SHARE_ACTION, self.registration.scope).href) {
    event.respondWith(takeShare(request));
    return;
  }
  if (request.method !== 'GET') return;

  event.respondWith((request.mode === 'navigate' ? networkFirst(request) : cacheFirst(request)).then(isolated));
});

/**
 * Keep what was shared for the page, replacing a share it never took, and send
 * the page to take it. `share.json` holds the title, text and link, and the
 * names of the files, which are kept beside it in order.
 *
 * @param {Request} request the share's post
 * @returns {Promise<Response>} a redirect to the page
 */
async function takeShare(request) {
  const page = new URL(`./?${SHARE_WAITING}`, self.registration.scope).href;
  /** @type {FormData} */
  let form;
  try {
    form = await request.formData();
  } catch {
    return Response.redirect(page, 303);
  }
  const text = (/** @type {string} */ name) => {
    const value = form.get(name);
    return typeof value === 'string' ? value : '';
  };
  const cache = await caches.open(SHARE_CACHE);
  await Promise.all((await cache.keys()).map((key) => cache.delete(key)));
  /** @type {string[]} */
  const files = [];
  /** @type {string[]} */
  const skipped = [];
  for (const file of form.getAll('files')) {
    if (typeof file === 'string') continue;
    if (file.size > SHARE_FILE_MAX) {
      skipped.push(file.name);
      continue;
    }
    await cache.put(new URL(`${SHARE_ACTION}/file/${files.length}`, self.registration.scope).href, new Response(file));
    files.push(file.name);
  }
  const held = { title: text('title'), text: text('text'), url: text('url'), files, skipped };
  await cache.put(new URL(`${SHARE_ACTION}/share.json`, self.registration.scope).href, new Response(JSON.stringify(held)));
  return Response.redirect(page, 303);
}

/**
 * The response with the cross-origin isolation headers added. A network error
 * has none to add to.
 *
 * @param {Response} response what the cache or the network answered
 * @returns {Response} it, isolated
 */
function isolated(response) {
  if (response.type === 'error' || response.status === 0) return response;
  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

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
