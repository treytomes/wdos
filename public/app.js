/**
 * The browser entry point: load the CP437 atlas and the compiled kernel, start
 * the display system, boot that kernel into the console and paint it to the page
 * size.
 */

import { createDisplaySystem, loadFontAtlas } from './src/display/index.js';
import { createConsole } from './src/os/console.js';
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
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  navigator.serviceWorker.register('sw.js', { scope: './' }).catch((error) => {
    console.warn('wdos: the offline shell did not register:', error);
  });
}

/**
 * Fetch the committed kernel and instantiate it against the stage-1 ABI. A
 * module built against another ABI version fails here, before anything boots.
 *
 * @returns {Promise<{ kernel: import('./src/os/index.js').KernelImage, memory: import('./src/os/memory.js').Memory }>} the kernel image and the memory it owns
 */
async function loadKernel() {
  const response = await fetch(KERNEL_URL);
  if (!response.ok) throw new Error(`the kernel module did not load: HTTP ${response.status}`);
  return loadWasmKernel(await response.arrayBuffer());
}

/**
 * Load the atlas and the kernel, boot the kernel, start the display system and
 * paint the console at the size the page reports, repainting whenever that size
 * changes.
 *
 * @returns {Promise<void>} Resolves once the console is running.
 */
async function main() {
  registerOfflineShell();
  const atlas = await loadFontAtlas();
  const screen = createDisplaySystem({ atlas });
  const text = screen.text;

  // The compiled kernel boots once; its output stays in the console's buffer, so
  // a resize reprints the frame and the boot together and never boots a second
  // machine.
  const { kernel, memory } = await loadKernel();
  const console_ = createConsole({ text, memory, kernel });

  /** Repaint at the current page size and keep the tab title in step. */
  const repaint = () => {
    console_.paint(screen.page);
    document.title = `wdos - ${text.cols}x${text.rows}`;
  };
  screen.page.onResize(repaint);
  repaint();
  screen.start();

  document.getElementById('boot')?.remove();

  // Handy when poking at the console from the browser console.
  globalThis.wdos = { screen, text, machine: console_.machine, paint: repaint };
}

main().catch(showError);
