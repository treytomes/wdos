/**
 * The browser entry point: load the CP437 atlas, start the display system, boot
 * the Lisp REPL into the console and tick it once a frame so the prompt is
 * always ready for the next line.
 *
 * The REPL is a JavaScript kernel image, so the page fetches nothing but the
 * atlas and starts offline from the precache. The compiled kernel is still built
 * and checked (the parity paces drive it) and comes back into the page when the
 * evaluator is ported behind the same syscalls (Track C3).
 */

import { REPL_KERNEL } from './src/core/repl.js';
import { createDisplaySystem, loadFontAtlas } from './src/display/index.js';
import { createRoot } from './src/fs/root.js';
import { installPrograms } from './src/lisp/library.js';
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
 * Load the atlas, boot the REPL into the console, start the display system and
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
   * The filesystem the session runs on: a memory tree at `/` with the console at
   * `/dev`, and the Lisp programs written into `/bin` before the kernel boots, so
   * the REPL reads `cat`, `ls`, `cp` and `rm` from files instead of carrying them.
   */
  const files = createRoot({ sink: (bytes) => wdos.machine.host.printCells(bytes) });
  installPrograms(files);

  const wdos = createConsole({ text, kernel: REPL_KERNEL, vfs: files });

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
