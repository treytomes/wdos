/**
 * The browser entry point: load the CP437 atlas, start the display system, boot
 * the compiled kernel straight into the Lisp prompt and tick it once a frame so
 * the prompt is always ready for the next line.
 *
 * The kernel is `assets/wasm/wdos-kernel.wasm`, built from `kernel/` and
 * committed: the page fetches the module and the atlas, both of which the offline
 * shell precaches, and reads nothing else. The prompt it boots runs the
 * machine's own `/etc/init.lisp` (or, with no `/bin`, the standard library), so
 * what a program defines comes from a file the page did not have to ship.
 */

import { loadWasmKernel } from './src/os/wasm.js';
import { createDisplaySystem, loadFontAtlas } from './src/display/index.js';
import { createRoot } from './src/fs/root.js';
import { OpfsProvider } from './src/fs/providers/opfs.js';
import { createConsole } from './src/os/console.js';
import * as native from './src/os/native.js';
import { RequestQueue } from './src/os/requests.js';

/**
 * Replace the page with the startup error, including its stack.
 *
 * @param {unknown} error Whatever `main()` rejected with.
 * @returns {void}
 */
function showError(error) {
  const message = document.createElement('pre');
  message.id = 'error';
  message.textContent = `wdos could not start.\n\n${error?.stack ?? error}`;
  document.body.replaceChildren(message);
}

/**
 * Register the offline shell. Secure origins only: file:// and plain http have
 * no worker, and failing to register must never stop the console from starting.
 */
function registerOfflineShell() {
  if ('__TAURI_INTERNALS__' in window) return;
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  navigator.serviceWorker.register('sw.js', { scope: './' }).catch((error) => {
    console.warn('wdos: the offline shell did not register:', error);
  });
}

/**
 * The browser's own store, as the provider `/home` mounts, or null when this
 * browser cannot give us one.
 *
 * OPFS is the one place a program's files survive a reload, and it is
 * asynchronous: its calls answer promises, the kernel sees `-1`, and the prompt
 * runs the line again when the store has answered. A browser without it — or one
 * that refuses the origin its store — keeps `/home` in memory, which is what
 * every check and the desktop shell run on anyway.
 *
 * @returns {Promise<OpfsProvider | null>} the provider, or null
 */
async function openHome() {
  const storage = globalThis.navigator?.storage;
  if (!storage || typeof storage.getDirectory !== 'function') return null;
  try {
    const root = await storage.getDirectory();
    return new OpfsProvider({ root, locks: globalThis.navigator?.locks ?? null });
  } catch (error) {
    console.warn('wdos: /home stays in memory:', error);
    return null;
  }
}

/**
 * Fetch the committed kernel module and hand it back with its memory.
 *
 * @returns {Promise<{ kernel: import('./src/os/index.js').KernelImage, memory: import('./src/os/memory.js').Memory }>} the kernel and its memory
 * @throws {Error} when the module cannot be fetched
 */
async function loadKernel() {
  const response = await fetch('assets/wasm/wdos-kernel.wasm');
  if (!response.ok) {
    throw new Error(`the kernel did not load: ${response.status} ${response.statusText}`);
  }
  return loadWasmKernel(await response.arrayBuffer(), { entry: 'lisp' });
}

/**
 * Load the atlas, boot the kernel into the console, start the display system and
 * tick the machine once per animation frame. The kernel decides when to print,
 * so the frame loop only supplies the clock.
 *
 * @returns {Promise<void>} Resolves once the console is running.
 */
async function main() {
  registerOfflineShell();
  const atlas = await loadFontAtlas();
  const screen = createDisplaySystem({ atlas });
  const text = screen.text;

  /**
   * The filesystem the session runs on: a seeded memory tree at `/` with `/tmp`
   * and the console at `/dev`, so the prompt boots on a system —
   * `/etc/init.lisp` and the programs it loads — instead of an empty disk. The
   * tree seeds itself. `/home` is the browser's own store when it has one, and a
   * memory tree when it does not.
   */
  const files = createRoot({
    sink: (bytes) => wdos.machine.host.printCells(bytes),
    home: await openHome(),
  });

  const kernel = await loadKernel();
  const wdos = createConsole({
    text,
    memory: kernel.memory,
    kernel: kernel.kernel,
    vfs: files,
  });

  /** Keep the tab title in step with the grid the text layer laid out. */
  const title = () => {
    document.title = `wdos - ${text.cols}x${text.rows}`;
  };
  screen.page.onResize(title);
  title();

  // One unit of machine time per frame. A tick that paints marks the text layer
  // dirty, and the display system's own loop renders it.
  const frame = () => {
    wdos.tick();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  screen.start();

  document.getElementById('boot')?.remove();

  // Handy when poking at the console from the browser console.
  globalThis.wdos = {
    screen,
    text,
    files,
    machine: wdos.machine,
    tick: () => wdos.tick(),
    native,
    requests: new RequestQueue(),
  };
}

main().catch(showError);
