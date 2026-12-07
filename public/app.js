/**
 * The browser entry point: load the CP437 atlas and the compiled kernel, start
 * the display system, boot the kernel into the console and tick it once a frame
 * so the machine paints its text plane at a pace a person can watch.
 */

import { createDisplaySystem, loadFontAtlas } from './src/display/index.js';
import { createConsole } from './src/os/console.js';
import * as native from './src/os/native.js';
import { RequestQueue } from './src/os/requests.js';
import { loadWasmKernel } from './src/os/wasm.js';

/** The module `npm run site` copies into the deployed site, beside this file. */
const KERNEL_URL = new URL('assets/wasm/wdos-kernel.wasm', import.meta.url);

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
 * Fetch the committed kernel and instantiate it against the host ABI. A module
 * built against a newer ABI fails here, before anything boots.
 *
 * @returns {Promise<{ kernel: import('./src/os/index.js').KernelImage, memory: import('./src/os/memory.js').Memory }>} the kernel image and the memory it owns
 */
async function loadKernel() {
  const response = await fetch(KERNEL_URL);
  if (!response.ok) throw new Error(`the kernel module did not load: HTTP ${response.status}`);
  return loadWasmKernel(await response.arrayBuffer());
}

/**
 * Load the atlas and the kernel, boot the kernel into the console, start the
 * display system and tick the machine once per animation frame. The kernel
 * decides when to paint, so the frame loop only supplies the clock.
 *
 * @returns {Promise<void>} Resolves once the console is running.
 */
async function main() {
  registerOfflineShell();
  const atlas = await loadFontAtlas();
  const screen = createDisplaySystem({ atlas });
  const text = screen.text;

  const { kernel, memory } = await loadKernel();
  const wdos = createConsole({ text, memory, kernel });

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
    machine: wdos.machine,
    tick: () => wdos.tick(),
    native,
    requests: new RequestQueue(),
  };
}

main().catch(showError);
