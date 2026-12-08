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
import { restoreImage, saveImage } from './src/os/image.js';
import { createDisplaySystem, loadFontAtlas } from './src/display/index.js';
import { createRoot } from './src/fs/root.js';
import { openHome, writeNote } from './src/os/home.js';
import { isPickKey, mountPicked, pickedLine } from './src/os/picker.js';
import { pageStore } from './src/os/store.js';
import { OPEN } from './src/fs/status.js';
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

  // What `/home` is comes back with the line that says so: the origin, the room
  // it has left, and whether the browser will keep the files.
  const home = await openHome();

  /**
   * The filesystem the session runs on: a seeded memory tree at `/` with `/tmp`
   * and the console at `/dev`, so the prompt boots on a system —
   * `/etc/init.lisp` and the programs it loads — instead of an empty disk. The
   * tree seeds itself. `/home` is the browser's own store when it has one, and a
   * memory tree when it does not.
   */
  const files = createRoot({
    sink: (bytes) => wdos.machine.host.printCells(bytes),
    home: home.provider,
    // The desktop shell can reach the computer's own disk through its Rust
    // commands, scoped to the root the app was given, and its network through
    // `http_request`. A browser mounts neither: `/mnt/host` and `/dev/net` simply
    // are not there. A page's own `fetch` is not offered in their place, because
    // CORS would turn a program's read of a URL into a status a program cannot
    // see anything behind.
    host: native.isTauri() ? native.fsBridge() : null,
    net: native.isTauri() ? native.httpRequest : null,
    // Records live in the platform's storage, which the desktop window and the
    // browser both have: `/dev/db` is there in either, and absent only when the
    // browser refuses a `localStorage` at all.
    db: pageStore(),
  });

  // The line goes into `/etc/store.txt`, where the boot script prints it between
  // the banner and the prompt; a prompt can `cat` it again at any time.
  writeNote(files, home.line);

  /**
   * Say one line at the console, the way a program would: through the console
   * device, so it lands at the caret `write` uses and nothing has a second way to
   * print.
   *
   * @param {string} line the text of the line
   * @returns {Promise<void>} resolves once it is written
   */
  const say = async (line) => {
    const fd = await files.open('/dev/console', OPEN.write);
    if (typeof fd !== 'number' || fd < 0) return;
    await files.write(fd, new TextEncoder().encode(`${line}\n`));
    await files.close(fd);
  };

  /**
   * Ask for a directory and mount it at `/mnt/<its name>`, then say what happened.
   * This is the whole of the picking: the gesture is the key press or the caller's.
   *
   * @returns {Promise<import('./src/os/picker.js').Picked>} where it went, or why not
   */
  const pickDirectory = async () => {
    const picked = await mountPicked({
      pick: () => /** @type {any} */ (globalThis).showDirectoryPicker({ mode: 'readwrite' }),
      vfs: files,
      locks: globalThis.navigator?.locks ?? null,
    });
    await say(pickedLine(picked));
    return picked;
  };

  // Ctrl+O opens the picker, so a directory can be mounted from inside the machine
  // without leaving the prompt. Registered before the console boots, so this is the
  // first listener on the window and the console never sees the chord at all; the
  // line being typed is untouched either way.
  window.addEventListener(
    'keydown',
    (event) => {
      if (!isPickKey(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation?.();
      void pickDirectory();
    },
    true,
  );

  const kernel = await loadKernel();
  const wdos = createConsole({
    text,
    memory: kernel.memory,
    kernel: kernel.kernel,
    vfs: files,
  });

  // The control beside the console: one button writes the session to a file the
  // person keeps, and one takes such a file back. Neither takes a path, so neither
  // needs typing: a save hands over the bytes, and a restore goes through the
  // kernel, which starts the session over and puts the image's scripts back the
  // same way `restore <path>` does. The console says what happened in both cases,
  // because the kernel prints the lines it always prints.
  const saveButton = document.getElementById('session-save');
  const restoreButton = document.getElementById('session-restore');
  const restoreFile = /** @type {HTMLInputElement | null} */ (
    document.getElementById('session-file')
  );

  /**
   * Say what a control could not do, as one line at the console.
   *
   * @param {string} what the words the line starts with
   * @param {unknown} error what the call threw
   * @returns {Promise<void>} resolves once the line is written
   */
  const sayFailure = async (what, error) => {
    const reason = error instanceof Error ? error.message : String(error);
    await say(`error: cannot ${what}: ${reason}`);
  };

  saveButton?.addEventListener('click', async () => {
    try {
      const bytes = saveImage(wdos.machine);
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'session.img';
      link.click();
      URL.revokeObjectURL(url);
      await say(`saved session.img: ${String(bytes.length)} bytes`);
    } catch (error) {
      await sayFailure('save', error);
    }
  });

  restoreButton?.addEventListener('click', () => restoreFile?.click());

  restoreFile?.addEventListener('change', async () => {
    const file = restoreFile.files?.[0];
    restoreFile.value = '';
    if (file === undefined) return;
    try {
      restoreImage(wdos.machine, new Uint8Array(await file.arrayBuffer()));
    } catch (error) {
      await sayFailure('restore', error);
    }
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
    // The same pick Ctrl+O makes, for a caller outside the console.
    mountPicked: pickDirectory,
  };
}

main().catch(showError);
