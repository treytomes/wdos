/**
 * The browser entry point: load the CP437 atlas, start the display system, boot
 * the cog-lisp prompt and tick it once a frame so the prompt is always ready for
 * the next line.
 *
 * The prompt is cog-lisp compiled to WebAssembly (TODO.md, E7): the runtime
 * `lib/compiler/runtime.lisp` compiles to, with lib/compiler/ itself, compiled
 * by itself (E6), linked in to compile each line. Both are committed in
 * `assets/wasm/`. It runs the machine's own `/etc/init.lisp`, which loads the
 * programs in `/bin`, so what a program defines comes from a file a person can
 * change.
 *
 * Its machine runs in a worker, which needs the page cross-origin isolated:
 * `sw.js` adds the headers to what it serves, so the page is isolated once the
 * service worker controls it. A first visit is not, so the page waits for the
 * worker to take control and reloads, once. That is the one way it runs: a
 * page that cannot be isolated (`file://`, plain http, a browser that will not)
 * says so instead of booting.
 *
 * `?kernel=cog` boots E3's prompt instead, `src/cog/kernel.js`: the reference
 * evaluator in JavaScript. The page fetches the language's own `lib/` files
 * first, because that prompt reads them synchronously; the offline shell
 * precaches them with the modules.
 *
 * `?kernel=rust` boots the compiled prompt from before, `assets/wasm/wdos-kernel.wasm`,
 * which speaks the older dialect and still has `save` and `restore`, until Track
 * E8 brings images to cog-lisp; it leaves in E9. Its `compile` and `run` are
 * cog-lisp's `compile-file` and `load`. Its tree is not seeded,
 * because the seeded `/etc` and `/bin` are cog-lisp: it boots on the standard
 * library it carries.
 */

import { loadWasmKernel } from './src/os/wasm.js';
import { COG_LIBRARY, createCogKernel } from './src/cog/kernel.js';
import { canRunInWorker, createReplWorkerKernel } from './src/wasm/repl-worker-kernel.js';
import { restoreImage, saveImage } from './src/os/image.js';
import { createDisplaySystem, loadFontAtlas } from './src/display/index.js';
import { createRoot } from './src/fs/root.js';
import { openHome, writeNote } from './src/os/home.js';
import { isPickKey, mountPicked, pickedLine } from './src/os/picker.js';
import { pageStore } from './src/os/store.js';
import { OPEN, SEEK } from './src/fs/status.js';
import { createConsole, isInterruptKey } from './src/os/console.js';
import * as native from './src/os/native.js';
import { RequestQueue } from './src/os/requests.js';

/** Why the page will not start, said in words: no stack goes with it. */
class StartupError extends Error {}

/**
 * Replace the page with the startup error, including its stack unless it is a
 * `StartupError`, which says all there is to say.
 *
 * @param {unknown} error Whatever `main()` rejected with.
 * @returns {void}
 */
function showError(error) {
  const message = document.createElement('pre');
  message.id = 'error';
  const reason = error instanceof StartupError ? error.message : (/** @type {any} */ (error)?.stack ?? error);
  message.textContent = `wdos could not start.\n\n${reason}`;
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

/** The `sessionStorage` key that says this tab has reloaded for isolation. */
const RELOADED_FOR_ISOLATION = 'wdos-reloaded-for-isolation';

/**
 * Make sure the page is cross-origin isolated, as the compiled machine's worker
 * needs, when it can be. A page the service worker does not control yet (a
 * first visit) waits for it to take control and reloads, once per tab, so a
 * browser that will not isolate the page is not reloaded again and again. In
 * the desktop app the page is isolated already; on `file://` or plain http
 * there is no service worker, and `main` says the page cannot run the REPL.
 *
 * @returns {Promise<void>} settled when the page should go on booting; it
 *   never settles when the page reloads
 */
async function isolate() {
  if (globalThis.crossOriginIsolated) {
    sessionStorage.removeItem(RELOADED_FOR_ISOLATION);
    return;
  }
  if ('__TAURI_INTERNALS__' in window || !('serviceWorker' in navigator) || !window.isSecureContext) return;
  if (sessionStorage.getItem(RELOADED_FOR_ISOLATION) !== null) return;
  // The worker installs the shell, activates and claims this page; a minute is
  // room for a slow first download, past which the page says it is not isolated.
  const controlled = await new Promise((resolve) => {
    if (navigator.serviceWorker.controller !== null) {
      resolve(true);
      return;
    }
    const timer = setTimeout(() => resolve(false), 60000);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
  if (!controlled) return;
  sessionStorage.setItem(RELOADED_FOR_ISOLATION, '1');
  window.location.reload();
  await new Promise(() => {});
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
 * The compiled cog-lisp REPL: the committed runtime, and the compiler that
 * joins its session to compile each line. Its machine runs in a worker, which
 * needs the page cross-origin isolated (`isolate`), so a file the browser's
 * store answers late is simply waited for.
 *
 * @returns {Promise<{ kernel: import('./src/os/index.js').KernelImage, memory: undefined }>} the kernel; it brings no memory of its own
 * @throws {Error} when a module cannot be fetched
 */
async function loadCompiledKernel() {
  const [runtime, compiler] = await Promise.all(
    ['assets/wasm/wdos-runtime.wasm', 'assets/wasm/wdos-compiler.wasm'].map(async (path) => {
      const response = await fetch(path);
      if (!response.ok) throw new Error(`${path} did not load: ${response.status} ${response.statusText}`);
      return new Uint8Array(await response.arrayBuffer());
    }),
  );
  return { kernel: createReplWorkerKernel({ runtime, compiler }), memory: undefined };
}

/**
 * The cog-lisp prompt, with its `lib/` files fetched and kept for it to read.
 *
 * @returns {Promise<{ kernel: import('./src/os/index.js').KernelImage, memory: undefined }>} the kernel; it brings no memory of its own
 * @throws {Error} when a `lib/` file cannot be fetched
 */
async function loadCogKernel() {
  /** @type {Map<string, string>} */
  const library = new Map();
  await Promise.all(
    COG_LIBRARY.map(async (path) => {
      const response = await fetch(path);
      if (!response.ok) throw new Error(` did not load: ${response.status} ${response.statusText}`);
      library.set(path, await response.text());
    }),
  );
  const readLib = (/** @type {string} */ path) => {
    const text = library.get(path);
    if (text === undefined) throw new Error(`not in lib/: ${path}`);
    return text;
  };
  return { kernel: createCogKernel({ readLib }), memory: undefined };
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
  // The compiled REPL, the default, wants its machine in a worker.
  const asked = new URLSearchParams(window.location.search).get('kernel');
  if (asked !== 'cog' && asked !== 'rust') {
    await isolate();
    if (!canRunInWorker()) {
      throw new StartupError(
        'The Lisp REPL runs in a worker, which needs the page cross-origin isolated,\n' +
          'and this one is not. wdos isolates itself through its service worker, so\n' +
          'it must be served over https or from localhost, not opened as a file.\n' +
          'If it is served that way already, reload the page once more.',
      );
    }
  }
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
  const choice = new URLSearchParams(window.location.search).get('kernel');
  const rust = choice === 'rust';
  const files = createRoot({
    sink: (bytes) => wdos.machine.host.printCells(bytes),
    seed: !rust,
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

  const kernel = rust
    ? await loadKernel()
    : choice === 'cog'
      ? await loadCogKernel()
      : await loadCompiledKernel();
  const wdos = createConsole({
    text,
    memory: kernel.memory,
    kernel: kernel.kernel,
    vfs: files,
  });

  // The control beside the console: one button writes the session to a file the
  // person keeps and to `/home/session.img`, where the browser's store keeps it; a
  // list offers the images `/home` already holds; and the last button takes a file
  // from the disk. None of them takes a path to type. With the compiled REPL they
  // type for the person, at an empty prompt, what the person would type:
  // `(save "/home/session.img")` or `(restore "…")`, so the console shows the Lisp
  // that ran and says what happened in the REPL's own words. With the Rust prompt
  // a restore goes through the kernel, which starts the session over and puts the
  // image's scripts back the same way `restore <path>` does.
  const compiled = !rust && choice !== 'cog';
  const saveButton = document.getElementById('session-save');
  const restoreButton = document.getElementById('session-restore');
  const restoreFile = /** @type {HTMLInputElement | null} */ (
    document.getElementById('session-file')
  );
  const imageList = /** @type {HTMLSelectElement | null} */ (
    document.getElementById('session-images')
  );
  // A kernel with no images, E3's prompt, has no controls.
  if (!kernel.kernel.image && !compiled) {
    for (const control of [saveButton, restoreButton, imageList]) control?.remove();
  }

  /**
   * Type a line at the REPL's prompt for a person, and wait for the prompt to come
   * back. Only an empty prompt takes one: a line still running, or one half
   * typed, is the person's.
   *
   * @param {string} line the Lisp to type
   * @returns {Promise<boolean>} whether the line ended at the top level, not in a
   *   break, whose prompt is `1>`
   * @throws {Error} when the prompt is not empty, or the machine stops
   */
  const typeLine = async (line) => {
    if (text.typing !== '') {
      throw new Error(text.typing === null ? 'a line is still running' : 'a line is half typed');
    }
    for (const key of [...line, 'Enter']) window.dispatchEvent(new KeyboardEvent('keydown', { key }));
    for (const started = Date.now(); text.typing !== ''; ) {
      if (wdos.machine.status !== 'running') throw new Error('the machine stopped');
      if (Date.now() - started > 120000) throw new Error('the line did not finish');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    let prompt = '';
    for (let column = 0; column < text.column; column += 1) prompt += text.cell(column, text.row);
    return prompt.trimEnd() === '>';
  };

  /**
   * A path as a Lisp string.
   *
   * @param {string} path the path
   * @returns {string} it, quoted
   */
  const lispString = (path) => `"${path.replace(/[\\"]/gu, (c) => `\\${c}`)}"`;

  /**
   * Hand bytes to the browser as a file the person keeps.
   *
   * @param {Uint8Array} bytes the image
   * @returns {void}
   */
  const download = (bytes) => {
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'session.img';
    link.click();
    URL.revokeObjectURL(url);
  };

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

  /**
   * The images `/home` holds.
   *
   * @returns {Promise<string[]>} one absolute path per file whose name ends `.img`
   */
  const homeImages = async () => {
    /** @type {string[]} */
    const found = [];
    const fd = await files.open('/home', OPEN.read);
    if (typeof fd !== 'number' || fd < 0) return found;

    const buffer = new Uint8Array(256);
    const decoder = new TextDecoder();
    // `.` is entry 0 and `..` is 1, as `scan` counts them.
    for (let index = 2; ; index += 1) {
      const count = await files.scan(fd, index, buffer);
      if (typeof count !== 'number' || count <= 0) break;
      const name = decoder.decode(buffer.subarray(0, count));
      if (name.endsWith('.img')) found.push(`/home/${name}`);
    }
    await files.close(fd);
    return found;
  };

  /**
   * Fill the list with the images `/home` holds, under the label that says what it
   * is. The choice a person already made survives a refresh that still offers it.
   *
   * @returns {Promise<void>} resolves once the list is current
   */
  const listImages = async () => {
    if (imageList === null) return;
    const paths = await homeImages();
    const chosen = imageList.value;
    imageList.replaceChildren(
      new Option(paths.length > 0 ? 'restore image:' : 'no image in /home', ''),
      ...paths.map((path) => new Option(path.slice('/home/'.length), path)),
    );
    if (chosen !== '' && paths.includes(chosen)) imageList.value = chosen;
  };

  /**
   * The bytes of a file the tree holds, read the way a program reads one: the size
   * from the end of the file, then the bytes from its start.
   *
   * @param {string} path absolute path
   * @returns {Promise<Uint8Array>} its bytes
   * @throws {Error} when the file will not open or will not report its size
   */
  const readTreeFile = async (path) => {
    const fd = await files.open(path, OPEN.read);
    if (typeof fd !== 'number' || fd < 0) throw new Error(`${path}: ${String(fd)}`);

    const size = await files.seek(fd, 0, SEEK.end);
    if (typeof size !== 'number' || size <= 0) {
      await files.close(fd);
      throw new Error(`${path}: ${String(size)}`);
    }
    await files.seek(fd, 0, SEEK.start);

    const bytes = new Uint8Array(size);
    let total = 0;
    while (total < bytes.length) {
      const count = await files.read(fd, bytes.subarray(total));
      if (typeof count !== 'number' || count <= 0) break;
      total += count;
    }
    await files.close(fd);
    return bytes.subarray(0, total);
  };

  saveButton?.addEventListener('click', async () => {
    if (compiled) {
      try {
        // The REPL writes /home/session.img and says so; the download is read
        // back from there, once the save has ended at the top level.
        if (!(await typeLine('(save "/home/session.img")'))) return;
        download(await readTreeFile('/home/session.img'));
        await listImages();
      } catch (error) {
        await sayFailure('save', error);
      }
      return;
    }
    try {
      // The image's own file is left out of its file section: an image that
      // carried the last image would grow with every save. A session that wrote
      // more than the section holds still saves, and the line says what it left.
      const report = { dropped: 0 };
      const bytes = await saveImage(wdos.machine, '/home/session.img', report);

      // The download is the copy a person carries away; `/home/session.img` is the
      // copy the machine keeps, in the store the browser gives back next time.
      download(bytes);

      const fd = await files.open('/home/session.img', OPEN.write | OPEN.create | OPEN.truncate);
      let kept = 0;
      if (typeof fd === 'number' && fd >= 0) {
        kept = await files.write(fd, bytes);
        await files.close(fd);
        if (typeof kept !== 'number') kept = 0;
      }

      const stored = kept === bytes.length;
      const left = report.dropped;
      const missing = left === 0 ? '' : ` (${String(left)} ${left === 1 ? 'file' : 'files'} not carried)`;
      await say(
        `saved session.img: ${String(bytes.length)} bytes${stored ? ' and /home/session.img' : ''}${missing}`,
      );
      if (!stored) await say(`error: cannot write /home/session.img`);
      await listImages();
    } catch (error) {
      await sayFailure('save', error);
    }
  });

  imageList?.addEventListener('change', async () => {
    const path = imageList.value;
    if (path === '') return;
    imageList.value = '';
    try {
      if (compiled) {
        await typeLine(`(restore ${lispString(path)})`);
        return;
      }
      await restoreImage(wdos.machine, await readTreeFile(path));
    } catch (error) {
      await sayFailure('restore', error);
    }
  });

  restoreButton?.addEventListener('click', () => restoreFile?.click());

  // The list is what `/home` holds now, which for a machine that has saved once is
  // the image it saved. The store is read asynchronously, so the list is filled
  // again whenever a person reaches for it: the first fill can come back before the
  // browser's store has answered, and a stale list of images is worse than none.
  void listImages();
  imageList?.addEventListener('focus', () => void listImages());
  imageList?.addEventListener('pointerdown', () => void listImages());

  restoreFile?.addEventListener('change', async () => {
    const file = restoreFile.files?.[0];
    restoreFile.value = '';
    if (file === undefined) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (compiled) {
        // The REPL restores from the tree, so the file goes there first.
        const fd = await files.open('/tmp/restore.img', OPEN.write | OPEN.create | OPEN.truncate);
        if (typeof fd !== 'number' || fd < 0) throw new Error(`/tmp/restore.img: ${String(fd)}`);
        const wrote = await files.write(fd, bytes);
        await files.close(fd);
        if (wrote !== bytes.length) throw new Error(`/tmp/restore.img: ${String(wrote)}`);
        await typeLine('(restore "/tmp/restore.img")');
        return;
      }
      await restoreImage(wdos.machine, bytes);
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

  // Ctrl+C interrupts the line that is running, as at a terminal, and enters
  // the top level where it stands. At the prompt, or with text selected to
  // copy, it is left to the browser.
  window.addEventListener(
    'keydown',
    (event) => {
      if (!isInterruptKey(event) || (globalThis.getSelection?.()?.toString() ?? '') !== '') return;
      if (!wdos.machine.interrupt()) return;
      event.preventDefault();
      event.stopImmediatePropagation?.();
    },
    true,
  );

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
