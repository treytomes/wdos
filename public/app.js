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
 * says so instead of booting. So does an engine that lacks a WebAssembly feature
 * the runtime is built on: `src/wasm/probe.js` asks the engine first, and its
 * sentence takes the console's place, rather than an instantiation error about
 * bytes.
 *
 * `?kernel=cog` boots E3's prompt instead, `src/cog/kernel.js`: the reference
 * evaluator in JavaScript. The page fetches the language's own `lib/` files
 * first, because that prompt reads them synchronously; the offline shell
 * precaches them with the modules. It has no images, so the page drops the
 * controls that save and restore them.
 */

import { COG_EXAMPLES, COG_LIBRARY, createCogKernel, examplePath } from './src/cog/kernel.js';
import { COG_SOUNDS, soundPath } from './src/cog/sounds.js';
import { COG_IMAGES, imagePath } from './src/cog/images.js';
import { COG_UTILITIES, utilityPath } from './src/cog/utilities.js';
import { COG_GAMES, gamePath } from './src/cog/games.js';
import { fetchAppConfig } from './src/config.js';
import { SEED_FILES } from './src/cog/programs.js';
import { canRunInWorker, createReplWorkerKernel } from './src/wasm/repl-worker-kernel.js';
import { missingLine, probe } from './src/wasm/probe.js';
import { createDisplaySystem, loadFontAtlas } from './src/display/index.js';
import { bindViewControls } from './src/os/view-controls.js';
import { createWindowExit } from './src/os/window-exit.js';
import { createRoot } from './src/fs/root.js';
import { pageClipboard } from './src/os/clipboard-browser.js';
import { PageAudio } from './src/os/audio-backend.js';
import { connectAudioSleep } from './src/os/audio-sleep.js';
import { openHome, writeNote } from './src/os/home.js';
import { environmentSource, loadUserConfig } from './src/os/user-config.js';
import { browserFolders, createHomeDisk, desktopFolders, indexedDbKeys } from './src/os/disk.js';
import { keyName, listenForHostKey, saveHostKey, savedHostKey } from './src/os/host-key.js';
import { createPromptCommand } from './src/os/prompt-command.js';
import { OPENED, SHARED, SHARE_ACTION, SHARE_CACHE, SHARE_WAITING, openedPlan, sharedPlan } from './src/os/arrivals.js';
import { createSessionSave } from './src/os/session-save.js';
import { pageStore } from './src/os/store.js';
import { OPEN, SEEK } from './src/fs/status.js';
import { createConsole } from './src/os/console.js';
import * as native from './src/os/native.js';
import { RequestQueue } from './src/os/requests.js';

/** Why the page will not start, said in words: no stack goes with it. */
class StartupError extends Error {}

/**
 * Replace the page with the startup error, including its stack unless it is a
 * `StartupError`, which says all there is to say.
 *
 * The error takes the page, and the page's `user manual` link with it, so the
 * message carries a link to the chapter that says what to do instead.
 *
 * @param {unknown} error Whatever `main()` rejected with.
 * @returns {void}
 */
function showError(error) {
  const message = document.createElement('pre');
  message.id = 'error';
  const reason = error instanceof StartupError ? error.message : (/** @type {any} */ (error)?.stack ?? error);
  message.textContent = `wdos could not start.\n\n${reason}`;

  const help = document.createElement('p');
  help.id = 'error-help';
  const link = document.createElement('a');
  link.href = 'docs/manual/07-when-something-goes-wrong.html';
  link.textContent = 'Chapter 7 of the manual says what to do.';
  help.append(link);

  document.body.replaceChildren(message, help);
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
 * Refuse, in words, an engine that cannot run the compiled runtime: one that
 * lacks WasmGC, tail calls or `exnref`, or runs one of them wrongly
 * (docs/runtime.md, "The engine it needs"). Checked before anything else, so such a
 * page is not reloaded for isolation first. The worker runs on the same
 * engine as the page, so the page's answer is the worker's.
 *
 * @returns {void}
 * @throws {StartupError} naming what is missing, where to get it, and E3's
 *   prompt, which needs none of it
 */
function refuseMissingFeatures() {
  const missing = missingLine(probe());
  if (missing === null) return;
  throw new StartupError(
    `The Lisp REPL is compiled to WebAssembly, and ${missing}.\n\n` +
      'It needs WasmGC, tail calls and exceptions with exnref: Chrome or Edge 137,\n' +
      'Firefox 131 or Safari 18.4, or newer. probe.html lists what this engine has.\n' +
      'The JavaScript evaluator runs here: open the page with ?kernel=cog.',
  );
}

/** The `sessionStorage` key that says this tab has reloaded for isolation. */
const RELOADED_FOR_ISOLATION = 'wdos-reloaded-for-isolation';

/**
 * Make sure the page is cross-origin isolated, as the compiled machine's worker
 * needs, when it can be. A page the service worker does not control yet (a
 * first visit) waits for it to take control and reloads, once per tab, so a
 * browser that will not isolate the page is not reloaded again and again. The
 * desktop window needs no service worker: its page has the shared buffer
 * without being isolated (`src-tauri/src/main.rs`), and `isolate` leaves it be.
 * On `file://` or plain http there is no service worker, and `main` says the
 * page cannot run the REPL.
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
 * The compiled cog-lisp REPL: the committed runtime, and the compiler that
 * joins its session to compile each line. Its machine runs in a worker, which
 * needs the page cross-origin isolated (`isolate`), so a file the browser's
 * store answers late is simply waited for.
 *
 * @param {import('./src/config.js').AppConfig} config the app's name and version, which the boot header prints
 * @param {string} homeSource pure mounted-home label for the private prompt cache
 * @param {NonNullable<import('./src/wasm/repl-worker-kernel.js').ReplWorkerKernelOptions['onReplState']>} onReplState private lifecycle
 * @param {(status:number)=>void} onExit explicit exit after cleanup
 * @returns {Promise<{ kernel: import('./src/os/index.js').KernelImage, memory: undefined }>} the kernel; it brings no memory of its own
 * @throws {Error} when a module cannot be fetched
 */
async function loadCompiledKernel(config, homeSource, onReplState, onExit) {
  const [runtime, compiler] = await Promise.all(
    ['assets/wasm/wdos-runtime.wasm', 'assets/wasm/wdos-compiler.wasm'].map(async (path) => {
      const response = await fetch(path);
      if (!response.ok) throw new Error(`${path} did not load: ${response.status} ${response.statusText}`);
      return new Uint8Array(await response.arrayBuffer());
    }),
  );
  return { kernel: createReplWorkerKernel({ runtime, compiler, config, homeSource, onReplState, onExit }), memory: undefined };
}

/**
 * Text files the page serves, fetched.
 *
 * @param {ReadonlyArray<string>} paths the files, relative to the page
 * @returns {Promise<Map<string, string>>} each file's text, by its path
 * @throws {Error} when a file cannot be fetched
 */
async function fetchTexts(paths) {
  /** @type {Map<string, string>} */
  const texts = new Map();
  await Promise.all(
    paths.map(async (path) => {
      const response = await fetch(path);
      if (!response.ok) throw new Error(`${path} did not load: ${response.status} ${response.statusText}`);
      texts.set(path, await response.text());
    }),
  );
  return texts;
}

/**
 * The language's own `lib/` files, fetched: the reference prompt reads them
 * through `readLib`, and the machine is seeded with them at `/lib`, where
 * the compiled REPL's `require` and `documentation` read them.
 *
 * @returns {Promise<Map<string, string>>} each file's text, by its path in `lib/`
 * @throws {Error} when a `lib/` file cannot be fetched
 */
async function fetchLibrary() {
  return fetchTexts(COG_LIBRARY);
}

/**
 * The cog-lisp prompt, reading its `lib/` files from what the page fetched.
 *
 * @param {Map<string, string>} library the `lib/` files, by path
 * @param {import('./src/config.js').AppConfig} config the app's name and version, which the boot header prints
 * @param {string} homeSource pure mounted-home label for the private prompt cache
 * @param {NonNullable<import('./src/cog/kernel.js').CogKernelOptions['onReplState']>} onReplState private lifecycle
 * @param {(status:number)=>void} onExit explicit exit after cleanup
 * @returns {{ kernel: import('./src/os/index.js').KernelImage, memory: undefined }} the kernel; it brings no memory of its own
 */
function loadCogKernel(library, config, homeSource, onReplState, onExit) {
  const readLib = (/** @type {string} */ path) => {
    const text = library.get(path);
    if (text === undefined) throw new Error(`not in lib/: ${path}`);
    return text;
  };
  return { kernel: createCogKernel({ readLib, config, homeSource, onReplState, onExit }), memory: undefined };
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
  const choice = new URLSearchParams(window.location.search).get('kernel');
  const compiled = choice !== 'cog';
  if (compiled) {
    refuseMissingFeatures();
    await isolate();
    // A browser must isolate the page first; the desktop window runs without
    // isolation on Linux, where WebKitGTK ignores the headers (`canRunInWorker`).
    if (!canRunInWorker({ desktop: native.isTauri() })) {
      throw new StartupError(
        'The Lisp REPL runs in a worker, which needs the page cross-origin isolated,\n' +
          'and this one is not. wdos isolates itself through its service worker, so\n' +
          'it must be served over https or from localhost, not opened as a file.\n' +
          'If it is served that way already, reload the page once more.',
      );
    }
  }
  const library = await fetchLibrary();
  // The app's own name and version, which the boot header prints: the page's
  // package.json, so the header and the package say the same.
  const config = await fetchAppConfig();
  // The example programs, seeded at /usr/examples for
  // (load "/usr/examples/...").
  const examples = await fetchTexts(COG_EXAMPLES);
  const sounds = await fetchTexts(COG_SOUNDS);
  const images = await fetchTexts(COG_IMAGES);
  const utilities = await fetchTexts(COG_UTILITIES);
  const games = await fetchTexts(COG_GAMES);
  const atlas = await loadFontAtlas();
  // The toolbar along the bottom of the page holds the controls that change the
  // machine: what /home is, the host key, and the session images. It takes its
  // own space, so the display stops above it and no control covers the text.
  const toolbar = document.getElementById('toolbar');
  const pageAudio = new PageAudio(globalThis.AudioContext);
  let soundStatus = null;
  const updateSound = () => { if (soundStatus !== null) soundStatus.textContent = `Sound: ${pageAudio.state()}`; };
  const showSoundControls = () => {
    if (toolbar === null || soundStatus !== null) return;
    const enableSound = document.createElement('button');
    enableSound.type = 'button';
    enableSound.textContent = 'Enable sound';
    enableSound.setAttribute('aria-label', 'Enable sound');
    const status = document.createElement('span');
    soundStatus = status;
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const refreshSound = () => {
      updateSound();
      if (native.isTauri() && pageAudio.state() === 'ready') {
        enableSound.remove();
        status.remove();
        soundStatus = null;
        pageAudio.listeners.delete(refreshSound);
      }
    };
    pageAudio.listeners.add(refreshSound);
    enableSound.addEventListener('click', event => {
      if (!event.isTrusted) return;
      // Context creation/resume occurs inside this native activation, before
      // awaiting anything. Enabling never schedules a tone or queued effect.
      const activation = pageAudio.enable();
      status.textContent = 'Sound: enabling';
      activation.then(refreshSound, () => { status.textContent = `Sound: ${pageAudio.state()} (enable refused)`; });
    });
    toolbar.append(enableSound, status);
    refreshSound();
  };
  if (!native.isTauri()) showSoundControls();
  document.addEventListener('visibilitychange', () => pageAudio.setHidden(document.hidden));
  window.addEventListener('pagehide', () => pageAudio.setHidden(true));
  window.addEventListener('pageshow', () => pageAudio.setHidden(document.hidden));
  pageAudio.setHidden(document.hidden);
  if (native.isTauri()) {
    const closeAudioSleep = await connectAudioSleep(pageAudio, status => {
      if (status === 'ready') {
        document.getElementById('audio-sleep-status')?.remove();
        return;
      }
      console.warn(`Native audio system-sleep coverage: ${status}`);
      if (toolbar !== null) {
        let warning = document.getElementById('audio-sleep-status');
        if (warning === null) {
          warning = document.createElement('span');
          warning.id = 'audio-sleep-status';
          warning.setAttribute('role', 'status');
          toolbar.append(warning);
        }
        warning.textContent = `System-sleep audio: ${status} (not certified)`;
      }
    });
    window.addEventListener('beforeunload', closeAudioSleep, { once: true });
  }
  // Tauri's native WebView permits autoplay. Initialize before user init/programs,
  // without scheduling sound. Browser/PWA startup never creates an AudioContext.
  if (native.isTauri()) {
    if (soundStatus !== null) soundStatus.textContent = 'Sound: enabling';
    try {
      await pageAudio.enableOnStartup(true);
      updateSound();
    } catch {
      showSoundControls();
      if (soundStatus !== null) soundStatus.textContent = `Sound: ${pageAudio.state()} (auto-enable refused; use Enable sound)`;
    }
  }
  const insetBottom = toolbar === null ? 0 : Math.ceil(toolbar.getBoundingClientRect().height);
  const screen = createDisplaySystem({ atlas, insetBottom, toastSource:library.get('lib/system/toast-service.lisp') });
  const text = screen.text;
  const viewFeedback = screen.toasts?.backend();
  bindViewControls({page:screen.page,document,nativeFullscreen:native.nativeFullscreen,
    notify:message=>{viewFeedback?.post(message,2,4000);}});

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
  const clipboardBackend=native.isTauri() ? native.nativeClipboard : pageClipboard(toolbar ?? document.body);
  const files = createRoot({
    toasts:()=>screen.toasts?.backend()??null,
    clipboard:()=>clipboardBackend,
    audio: () => pageAudio.backend(),
    sink: (bytes) => wdos.machine.host.printCells(bytes),
    // The system's files, then the language's own at /lib and the examples
    // at /usr/examples. The root is a memory tree, so each boot writes them
    // again.
    seed: [
      ...SEED_FILES,
      ...[...library].map(([path, text]) => /** @type {const} */ ([`/${path}`, text])),
      ...[...examples].map(([path, text]) => /** @type {const} */ ([examplePath(path), text])),
      ...[...sounds].map(([path, text]) => /** @type {const} */ ([soundPath(path), text])),
      ...[...images].map(([path, text]) => /** @type {const} */ ([imagePath(path), text])),
      ...[...utilities].map(([path, text]) => /** @type {const} */ ([utilityPath(path), text])),
      ...[...games].map(([path, text]) => /** @type {const} */ ([gamePath(path), text])),
    ],
    home: home.provider,
    // The desktop shell can reach the computer's own disk through its Rust
    // commands, scoped to the root the app was given, and its network through
    // `http_request`. A browser mounts neither: `/mnt/host` and `/dev/net` simply
    // are not there. A page's own `fetch` is not offered in their place, because
    // CORS would turn a program's read of a URL into a status a program cannot
    // see anything behind.
    host: native.isTauri() ? native.fsBridge() : null,
    // `/dev/net` reads a body as it arrives (`http_stream`), so a program sees
    // a local model's tokens as they come.
    net: native.isTauri() ? { stream: native.httpStream } : null,
    // `/dev/sql` is SQLite in the desktop app, its databases in the app's own
    // data folder; a browser has none.
    sql: native.isTauri() ? native.nativeSql : null,
    // `/dev/proc` runs native programs a person allowed, in the desktop app
    // only; Rust asks them, in a dialog the page cannot answer.
    proc: native.isTauri() ? native.nativeProc : null,
    // Records live in the platform's storage, which the desktop window and the
    // browser both have: `/dev/db` is there in either, and absent only when the
    // browser refuses a `localStorage` at all.
    db: pageStore(),
  });

  // The line goes into `/etc/store.txt`, where the boot script prints it between
  // the banner and the prompt; a prompt can `cat` it again at any time.
  let bootNote = home.line;
  writeNote(files, bootNote);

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
   * `/home` as a disk slot (`src/os/disk.js`, TODO-TAURI.md section 3): the store
   * `openHome` answered, until a person points it at a folder on the computer.
   * The desktop asks Rust, which opens the native dialog and remembers the
   * folder; the browser asks `showDirectoryPicker` and remembers the handle in
   * IndexedDB. A folder chosen last time comes back here, before the boot script
   * prints `/etc/store.txt`, so the banner says what `/home` is.
   */
  const showDirectoryPicker = /** @type {any} */ (globalThis).showDirectoryPicker;
  const disk = createHomeDisk({
    vfs: files,
    storeLine: home.line,
    storeSource: home.source,
    backend: native.isTauri()
      ? desktopFolders(native.homeFolders())
      : browserFolders({
          pick:
            typeof showDirectoryPicker === 'function'
              ? (options) => showDirectoryPicker.call(globalThis, options)
              : null,
          keep:
            globalThis.indexedDB === undefined
              ? { get: async () => undefined, put: async () => {}, delete: async () => {} }
              : indexedDbKeys(globalThis.indexedDB),
          locks: globalThis.navigator?.locks ?? null,
        }),
    say,
    note: (line) => {
      bootNote = line;
      writeNote(files, line);
    },
  });
  await disk.start();

  // Read the user's settings from the disk that is actually mounted at /home,
  // before either evaluator boots or starts the line editor.
  const userConfig = await loadUserConfig(files);
  const envFile = await files.open('/etc/environment.lisp', OPEN.write | OPEN.create | OPEN.truncate);
  if (envFile < 0) throw new Error('cannot initialize the VM environment');
  try {
    const source = new TextEncoder().encode(environmentSource(userConfig.config));
    if (await files.write(envFile, source) !== source.length) throw new Error('cannot write the VM environment');
  } finally {
    await files.close(envFile);
  }
  if (userConfig.warnings.length > 0) {
    writeNote(files, `${bootNote}${userConfig.warnings.map((warning) => `config: ${warning}\n`).join('')}`);
  }

  // The host key (`src/os/host-key.js`): while it is held, the next key is the
  // page's and never a program's. It is Right Ctrl unless the person chose
  // another with the control's button, which the page's storage keeps.
  // Host+O chooses the folder for `/home`, or reconnects the one waiting for a
  // click; host+C interrupts, since the host key keeps every
  // chord from the console. Host+S shares toolbar session-image Save at an
  // empty compiled top-level prompt, never editor-document Save.
  // Registered before the console boots, so its
  // listener is first on the window.
  /** @type {Storage | null} */
  let storage = null;
  try {
    storage = globalThis.localStorage ?? null;
  } catch {
    // A browser that refuses site data keeps the default key.
  }
  // Finish fetching before installing actions: no chord can encounter
  // partially initialized page helpers during an awaited module download.
  let replState = 'starting';
  let replFailures = 0;
  const exitWindow=createWindowExit({desktop:native.isTauri(),close:()=>native.closeWindow(),
    notify:message=>{viewFeedback?.post(message,2,4000);}});
  const kernel = compiled ? await loadCompiledKernel(config, disk.source, (state) => {
    replState = state;
    if (state === 'debugger-input' || state === 'failed') replFailures++;
  },exitWindow) : loadCogKernel(library, config, disk.source, (state) => { replState = state; },exitWindow);
  const hostKey = listenForHostKey({
    target: window,
    code: savedHostKey(storage),
    actions: {
      o: () => void (disk.state.kind === 'reconnect' ? disk.reconnect() : disk.choose()),
      c: () => void wdos.machine.interrupt(),
      s: () => void saveImage(),
    },
  });

  text.consoleInput.pointer.bind(screen.page.canvas);
  const wdos = createConsole({
    text,
    page: screen.page,
    memory: kernel.memory,
    kernel: kernel.kernel,
    vfs: files,
  });
  // start() already restored this disk before boot. Only a successful change
  // of provider queues a warm initialization, never the listener's first call.
  let initializedHome = files.resolve('/home')?.mount.provider;
  disk.onChange(() => {
    const provider = files.resolve('/home')?.mount.provider;
    if (provider === initializedHome) return;
    initializedHome = provider;
    wdos.machine.kernel.requestHomeInit?.(disk.source);
  });

  // The image menu in the toolbar: one item writes the session to a file the
  // person keeps and to `/home/session.wdimg`, where the browser's store keeps it;
  // the items under **restore image:** offer the images `/home` already holds; and
  // the last item takes a file from the disk. None of them takes a path to type.
  // They type for the person, at an empty prompt, what the person would type:
  // `(save "/home/session.wdimg")` or `(restore "…")`, so the console shows the
  // Lisp that ran and says what happened in the REPL's own words.
  const saveButton = document.getElementById('session-save');
  const restoreButton = document.getElementById('session-restore');
  const restoreFile = /** @type {HTMLInputElement | null} */ (
    document.getElementById('session-file')
  );
  const imageList = /** @type {HTMLDivElement | null} */ (
    document.getElementById('session-images')
  );
  const imageMenu = document.getElementById('image-menu');
  const imagePanel = /** @type {HTMLDialogElement | null} */ (
    document.getElementById('image-panel')
  );
  // E3's prompt has no images, so it has no controls.
  if (!compiled) {
    for (const control of [saveButton, restoreButton, imageList, restoreFile, imageMenu, imagePanel]) {
      control?.remove();
    }
  }

  /**
   * Type a line at the REPL's prompt for a person, and wait for the prompt to come
   * back. Only an empty prompt takes one: a line still running, or one half
   * typed, is the person's.
   *
   * @param {string} line the Lisp to type
   * @returns {Promise<boolean>} whether the line ended at a semantic top-level
   *   prompt without debugger suspension or recovered native failure
   * @throws {Error} when the prompt is not empty, or the machine stops
   */
  const typeLine = createPromptCommand({
    state: () => replState,
    status: () => wdos.machine.status,
    typing: () => text.typing,
    supported: () => true,
    failureVersion: () => replFailures,
    submit: (line) => {
      text.submitHostLine(line);
      replState = 'executing';
    },
  });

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
    link.download = 'session.wdimg';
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
    // The desktop's commands reject with `{ kind, message }`, not an Error.
    const reason =
      error instanceof Error
        ? error.message
        : typeof error === 'object' && error !== null && 'message' in error
          ? String(error.message)
          : String(error);
    await say(`error: cannot ${what}: ${reason}`);
  };

  /**
   * The images `/home` holds.
   *
   * @returns {Promise<string[]>} one absolute path per file whose name ends
   *   `.wdimg`, or `.img`, which images were called before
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
      if (name.endsWith('.wdimg') || name.endsWith('.img')) found.push(`/home/${name}`);
    }
    await files.close(fd);
    return found;
  };

  /**
   * Type a restore of one image at the prompt.
   *
   * @param {string} path the image's absolute path
   * @returns {Promise<void>} resolves once the line ended, or its failure is said
   */
  const restoreImage = async (path) => {
    try {
      await typeLine(`(restore ${lispString(path)})`);
    } catch (error) {
      await sayFailure('restore', error);
    }
  };

  /**
   * Fill the menu's **restore image:** list with the images `/home` holds: one
   * button each, which types `(restore "…")`. `/home` is read every time the menu
   * opens, since the browser's store answers late and a stale list is worse than
   * none.
   *
   * @returns {Promise<void>} resolves once the list is current
   */
  const listImages = async () => {
    if (imageList === null) return;
    const paths = await homeImages();
    if (paths.length === 0) {
      const none = document.createElement('p');
      none.className = 'label';
      none.textContent = 'no image in /home';
      imageList.replaceChildren(none);
      return;
    }
    imageList.replaceChildren(
      ...paths.map((path) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = path.slice('/home/'.length);
        button.title = path;
        button.addEventListener('click', () => {
          closeMenus();
          void restoreImage(path);
        });
        return button;
      }),
    );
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

  // Read/download the actual VM-written image only after semantic completion.
  const saveImage = createSessionSave({
    closeMenus: () => closeMenus(), supported: () => compiled, command: typeLine,
    read: () => readTreeFile('/home/session.wdimg'),
    download, list: listImages, failure: sayFailure,
  });
  saveButton?.addEventListener('click', () => void saveImage());

  restoreButton?.addEventListener('click', () => {
    closeMenus();
    restoreFile?.click();
  });

  // The disk controls in the toolbar: what `/home` is, and the buttons that change
  // it. Each change refills the image list, since the images are the new disk's.
  const diskState = document.getElementById('disk-state');
  const diskChoose = document.getElementById('disk-choose');
  const diskReconnect = document.getElementById('disk-reconnect');
  const diskStore = document.getElementById('disk-store');
  if (!disk.canChoose) diskChoose?.remove();
  const hostKeyButton = /** @type {HTMLButtonElement | null} */ (document.getElementById('host-key'));
  /** Say the host key on the controls that use it. */
  const showHostKey = () => {
    const name = keyName(hostKey.code);
    diskChoose?.setAttribute('title', `choose a folder on this computer for /home (${name}+O)`);
    saveButton?.setAttribute('title', `save the compiled session image at an empty top-level prompt (${name}+S)`);
    if (hostKeyButton !== null) {
      hostKeyButton.textContent = `host key: ${name}`;
      hostKeyButton.title = `hold ${name} and press a key to give that key to the page, never to a program; click to choose another host key`;
    }
  };
  showHostKey();
  // The button takes the next key pressed as the host key, and no program
  // sees that key; Escape keeps the one there is.
  hostKeyButton?.addEventListener('click', async () => {
    hostKeyButton.blur();
    hostKeyButton.textContent = 'press the new host key (Escape keeps it)';
    const learned = await hostKey.learn();
    if (learned !== null && 'code' in learned) {
      hostKey.set(learned.code);
      const kept = saveHostKey(storage, learned.code);
      await say(`host key: ${keyName(learned.code)}${kept ? '' : ', for this visit only'}`);
    } else if (learned !== null) {
      await say(`host key: unchanged, ${learned.refused}`);
    }
    showHostKey();
  });
  disk.onChange((state) => {
    if (diskState !== null) diskState.textContent = state.kind === 'folder' ? `/home: ${state.name}` : "/home: app's store";
    if (diskReconnect !== null) {
      diskReconnect.hidden = state.kind !== 'reconnect';
      diskReconnect.textContent = state.kind === 'reconnect' ? `reconnect ${state.name}` : 'reconnect';
    }
    if (diskStore !== null) diskStore.hidden = state.kind !== 'folder';
    void listImages();
  });
  diskChoose?.addEventListener('click', () => {
    closeMenus();
    void disk.choose();
  });
  diskReconnect?.addEventListener('click', () => {
    closeMenus();
    void disk.reconnect();
  });
  diskStore?.addEventListener('click', () => {
    closeMenus();
    void disk.useStore();
  });

  // The toolbar's two menus: the button opens its panel just above the toolbar,
  // and a click elsewhere, Escape, or choosing an item closes it. The panels are
  // `dialog`s, so the toolbar's own sideways scrolling cannot clip them, and a
  // non-modal one leaves the console's keyboard alone.
  const diskMenu = document.getElementById('disk-menu');
  const diskPanel = /** @type {HTMLDialogElement | null} */ (document.getElementById('disk-panel'));
  const powerMenu = document.getElementById('power-menu');
  const powerPanel = /** @type {HTMLDialogElement | null} */ (document.getElementById('power-panel'));
  /** @type {{ button: HTMLElement | null, panel: HTMLDialogElement | null }[]} */
  const menus = [
    { button: diskMenu, panel: diskPanel },
    { button: imageMenu, panel: imagePanel },
    { button: powerMenu, panel: powerPanel },
  ];
  /** Close every menu, if one is open. */
  const closeMenus = () => {
    for (const { button, panel } of menus) {
      if (panel !== null && panel.open) panel.close();
      button?.setAttribute('aria-expanded', 'false');
    }
  };
  for (const { button, panel } of menus) {
    button?.addEventListener('click', () => {
      if (panel === null) return;
      const wasOpen = panel.open;
      closeMenus();
      if (wasOpen) return;
      if (panel === imagePanel) void listImages();
      panel.show();
      // Over its button, kept inside the window's edges.
      const box = button.getBoundingClientRect();
      const room = globalThis.innerWidth - panel.offsetWidth - 8;
      panel.style.left = `${Math.max(8, Math.min(box.left, room))}px`;
      button.setAttribute('aria-expanded', 'true');
    });
  }
  document.addEventListener(
    'pointerdown',
    (event) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      for (const { button, panel } of menus) {
        if (button?.contains(target) === true || panel?.contains(target) === true) return;
      }
      closeMenus();
    },
    true,
  );
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeMenus();
  });

  // The power menu: the machine again, or no machine. A reboot loads the page
  // once more, so the whole machine starts from its first line; a shutdown is
  // `(exit)` at the prompt, typed for the person as the image menu types its own
  // forms, so the console shows the Lisp that ran.
  /**
   * Restart the whole machine. The page loads again, so the kernel boots from
   * its first line and `/etc/init.lisp` runs from the top. `/home` is a disk and
   * keeps its files; the rest of the tree, and everything else in memory, starts
   * over. The REPL's `(reboot)` halts the machine for the same call.
   *
   * @returns {void}
   */
  const rebootMachine = () => {
    globalThis.location.reload();
  };
  document.getElementById('reboot')?.addEventListener('click', () => {
    closeMenus();
    rebootMachine();
  });
  document.getElementById('shutdown')?.addEventListener('click', async () => {
    closeMenus();
    // A stopped machine has no prompt to take a line.
    if (wdos.machine.status !== 'running') {
      await sayFailure('shut down', new Error('the machine has already stopped'));
      return;
    }
    try {
      await typeLine('(exit)');
    } catch (error) {
      // `(exit)` stops the machine with the prompt still waiting on the line:
      // that is the shutdown, and not a failure.
      if (wdos.machine.status === 'running') await sayFailure('shut down', error);
    }
  });

  // The manual is a page the app keeps beside itself. A browser opens it in a new
  // tab; the desktop window has no tabs, so it asks Rust for a window of its own.
  document.getElementById('manual')?.addEventListener('click', (event) => {
    if (!native.isTauri()) return;
    event.preventDefault();
    native.openManual().catch((error) => void sayFailure('open the user manual', error));
  });

  restoreFile?.addEventListener('change', async () => {
    const file = restoreFile.files?.[0];
    restoreFile.value = '';
    if (file === undefined) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      // The REPL restores from the tree, so the file goes there first.
      const fd = await files.open('/tmp/restore.wdimg', OPEN.write | OPEN.create | OPEN.truncate);
      if (typeof fd !== 'number' || fd < 0) throw new Error(`/tmp/restore.wdimg: ${String(fd)}`);
      const wrote = await files.write(fd, bytes);
      await files.close(fd);
      if (wrote !== bytes.length) throw new Error(`/tmp/restore.wdimg: ${String(wrote)}`);
      await typeLine('(restore "/tmp/restore.wdimg")');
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
  // dirty, and the display system's own loop renders it. A machine that stopped
  // to reboot is not ticked again: the page itself is the fresh machine.
  const frame = () => {
    wdos.tick();
    if (wdos.machine.host.rebooted) {
      rebootMachine();
      return;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  screen.start();

  document.getElementById('boot')?.remove();

  /**
   * Wait until the prompt is empty: booted, and no line running or half typed.
   *
   * @param {number} [timeout] how long, in milliseconds
   * @returns {Promise<void>} resolves once it is
   * @throws {Error} when it is not empty in time
   */
  const promptReady = async (timeout = 120000) => {
    for (const started = Date.now(); text.typing !== ''; ) {
      if (Date.now() - started > timeout) throw new Error('the prompt stayed busy');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  /**
   * Take every file a person opened with the desktop app (TODO-TAURI.md,
   * section 3): `wdos script.lisp` on its command line, a `.lisp` or `.wdimg`
   * file opened from the computer, or either handed over by a second launch.
   * Rust points `/home` at the file's folder, so a script finds the files
   * beside it, and the page types `(load "/home/…")` or `(restore "/home/…")`
   * at an empty prompt, so the console shows what ran. One file at a time, in
   * the order they were opened.
   */
  let opening = Promise.resolve();
  const openFiles = () => {
    opening = opening.then(async () => {
      for (;;) {
        /** @type {native.OpenedFile | null} */
        let next;
        try {
          next = await native.openNext();
        } catch (error) {
          await sayFailure('open', error);
          continue;
        }
        if (next === null) return;
        try {
          // The prompt first, so the boot banner has said what /home was and
          // the switch is said once, above the line that loads the file.
          await promptReady();
          await disk.adopt(next.folder.name, next.folder.path);
          const path = lispString(`/home/${next.file}`);
          await typeLine(next.kind === 'image' ? `(restore ${path})` : `(load ${path})`);
          if (next.kind === 'image') await listImages();
        } catch (error) {
          await sayFailure(`open ${next.file}`, error);
        }
      }
    });
  };
  if (native.isTauri()) {
    void native.onOpened(openFiles);
    openFiles();
  }

  /**
   * Write a file into the tree, making its folder first.
   *
   * @param {string} path where, under `/tmp`
   * @param {Uint8Array} bytes what it holds
   * @returns {Promise<void>} resolves once it is written
   * @throws {Error} when it could not be
   */
  const writeTreeFile = async (path, bytes) => {
    await files.mkdir(path.slice(0, path.lastIndexOf('/')));
    const fd = await files.open(path, OPEN.write | OPEN.create | OPEN.truncate);
    if (typeof fd !== 'number' || fd < 0) throw new Error(`${path}: ${String(fd)}`);
    const wrote = await files.write(fd, bytes);
    await files.close(fd);
    if (wrote !== bytes.length) throw new Error(`${path}: ${String(wrote)}`);
  };

  // A `.lisp` or `.wdimg` file opened with the installed web app (the
  // manifest's `file_handlers`): the browser hands over the file, not its
  // folder, so it is copied to /tmp/opened/ and loaded or restored there, as
  // the desktop app loads a file it is opened with (src/os/arrivals.js). A
  // launch into a window already open arrives here too.
  const launchQueue = /** @type {{ launchQueue?: { setConsumer(consumer: (params: { files?: readonly FileSystemFileHandle[] }) => void): void } }} */ (
    /** @type {unknown} */ (globalThis)
  ).launchQueue;
  launchQueue?.setConsumer((params) => {
    const handles = [...(params.files ?? [])];
    if (handles.length === 0) return;
    opening = opening.then(async () => {
      try {
        const arrived = await Promise.all(
          handles.map(async (handle) => {
            const file = await handle.getFile();
            return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
          }),
        );
        for (const step of openedPlan(arrived)) {
          try {
            await writeTreeFile(step.path, step.bytes);
            await promptReady();
            if (step.line === null) await say(`${step.path}: saved; wdos opens .lisp and .wdimg files`);
            else await typeLine(step.line);
          } catch (error) {
            await sayFailure(`open ${step.path.slice(OPENED.length + 1)}`, error);
          }
        }
      } catch (error) {
        await sayFailure('open the files', error);
      }
    });
  });

  // What another app shared with the installed web app (the manifest's
  // `share_target`): sw.js kept it and sent the page here with ?shared. It is
  // saved under /tmp/shared/ and one line is put at the prompt, never
  // entered, so nothing another app sends runs until a person presses Enter.
  if (new URLSearchParams(globalThis.location.search).has(SHARE_WAITING) && 'caches' in globalThis) {
    const here = new URL(globalThis.location.href);
    here.searchParams.delete(SHARE_WAITING);
    globalThis.history.replaceState(globalThis.history.state, '', here.href);
    opening = opening.then(async () => {
      try {
        const cache = await caches.open(SHARE_CACHE);
        const base = new URL(`${SHARE_ACTION}/`, here.href);
        const held = await cache.match(new URL('share.json', base).href);
        if (held === undefined) return;
        /** @type {{ title?: string, text?: string, url?: string, files?: string[], skipped?: string[] }} */
        const share = await held.json();
        const names = share.files ?? [];
        const arrived = [];
        for (const [index, name] of names.entries()) {
          const file = await cache.match(new URL(`file/${index}`, base).href);
          if (file !== undefined) arrived.push({ name, bytes: new Uint8Array(await file.arrayBuffer()) });
        }
        await caches.delete(SHARE_CACHE);
        await promptReady();
        const plan = sharedPlan({ ...share, files: arrived }, (line) => text.fitsHostLine(line));
        for (const write of plan.writes) {
          await writeTreeFile(write.path, write.bytes);
          await say(`shared: ${write.path}`);
        }
        for (const name of share.skipped ?? []) await say(`shared: ${name} left out, larger than 16 MiB`);
        if (plan.offer !== null) text.offerHostLine(plan.offer);
      } catch (error) {
        await sayFailure(`take what was shared into ${SHARED}`, error);
      }
    });
  }

  // Handy when poking at the console from the browser console.
  globalThis.wdos = {
    screen,
    text,
    files,
    machine: wdos.machine,
    tick: () => wdos.tick(),
    native,
    requests: new RequestQueue(),
    // The `/home` slot, for a caller outside the console: `choose()`,
    // `reconnect()`, `useStore()` and `state`.
    disk,
    // The host key: `code`, `set(code)` and `learn()`.
    hostKey,
  };
}

main().catch(showError);
