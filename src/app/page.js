/** Browser-only application shell. It never imports the general wdos page. */
import { COG_LIBRARY } from '../cog/kernel.js';
import { COG_IMAGES, imagePath } from '../cog/images.js';
import { createDisplaySystem, loadFontAtlas } from '../display/index.js';
import { canRunInWorker } from '../wasm/repl-worker-kernel.js';
import { listenForHostKey } from '../os/host-key.js';
import { isInterruptKey } from '../os/console.js';
import { decodeAppBundle } from './bundle.js';
import { createApplication } from './machine.js';
import { createBootLog, applicationPresented } from './boot-log.js';

const base = new URL('../../', import.meta.url);
/** @param {string} path @param {number} limit */
async function resource(path, limit) {
  const abort = new AbortController(), deadline = setTimeout(() => abort.abort(), 30000);
  try {
    const response = await fetch(new URL(path, base), { signal: abort.signal });
    if (!response.ok) throw new Error(`${path}: ${response.status} ${response.statusText}`);
    if (Number(response.headers.get('content-length')) > limit) throw new Error(`${path}: too large`);
    const reader = response.body?.getReader();
    if (!reader) throw new Error(`${path}: missing response body`);
    const chunks = [];
    let size = 0;
    try {
      for (;;) {
        const result = await reader.read();
        if (result.done) break;
        size += result.value.length;
        if (size > limit) { await reader.cancel(); throw new Error(`${path}: too large`); }
        chunks.push(result.value);
      }
    } finally { reader.releaseLock(); }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
    return bytes;
  } finally { clearTimeout(deadline); }
}
/** @template T @param {Promise<T>} promise @returns {Promise<T>} */
function bounded(promise) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Offline shell preparation timed out')), 20000);
    promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}

/** @param {(text:string,state?:'pending'|'ok'|'fail')=>void} [progress] */
async function isolated(progress = () => {}) {
  progress('Checking browser worker isolation');
  if (!isSecureContext) throw new Error('Serve this application over HTTPS or localhost, not file://.');
  const url = new URL(location.href), retry = 'wdos-app-isolation-reload';
  if (canRunInWorker({ desktop: false })) {
    progress('Browser worker isolation ready','ok');
    if (url.searchParams.has(retry)) {
      url.searchParams.delete(retry); history.replaceState(history.state, '', url.href);
    }
    if ('serviceWorker' in navigator)
      void navigator.serviceWorker.register(new URL('sw.js', base)).catch(error => console.warn('Offline cache unavailable', error));
    return true;
  }
  if (!('serviceWorker' in navigator)) throw new Error('This browser cannot isolate the application worker.');
  progress('Installing offline cache; preparing worker isolation');
  const registration = await bounded(navigator.serviceWorker.register(new URL('sw.js', base)));
  const worker = registration.installing ?? registration.waiting ?? registration.active;
  if (!worker) throw new Error('The application offline worker is unavailable.');
  if (worker.state !== 'activated') {
    /** @type {()=>void} */ let changed = () => {};
    try {
      await bounded(new Promise((resolve, reject) => {
        changed = () => {
          if (worker.state === 'activated') resolve(undefined);
          else if (worker.state === 'redundant') reject(new Error('The application offline worker failed to activate.'));
        };
        worker.addEventListener('statechange', changed);
        changed();
      }));
    } finally { worker.removeEventListener('statechange', changed); }
  }
  progress('Offline application shell activated','ok');
  // clients.claim() need not claim this document (for example during a COOP
  // browsing-context transition). The active registration controls the next
  // navigation and supplies isolation headers there; do not wait for a claim.
  // COOP can swap browsing contexts and discard history.state. A URL marker
  // survives that swap and bounds the retry; it grants no capability.
  if (url.searchParams.has(retry)) throw new Error('Worker isolation is unavailable. Try a current Chromium browser.');
  url.searchParams.set(retry, '1');
  progress('Restarting this page to apply isolation headers');
  location.replace(url.href);
  return false;
}

export async function startApplicationPage() {
  const status = /** @type {HTMLElement} */ (document.getElementById('status'));
  const restart = /** @type {HTMLButtonElement} */ (document.getElementById('restart'));
  const boot = createBootLog(document);
  boot.log(`Booting ${document.title || 'application'}`);
  boot.activity('Preparing application host…'); status.hidden = true;
  restart.addEventListener('click', () => location.reload());
  let name = document.title || 'Application';
  /** @type {ReturnType<typeof createApplication>|null} */
  let app = null;
  /** @type {ReturnType<typeof createDisplaySystem>|null} */
  let screen = null;
  /** @type {ReturnType<typeof listenForHostKey>|null} */
  let hostKey = null;
  let frame = 0, closed = false, fault = '';
  const interrupt = (/** @type {KeyboardEvent} */ event) => {
    if (isInterruptKey(event)) { event.preventDefault(); app?.machine.interrupt(); }
  };
  const dispose = () => {
    if (closed) return;
    closed = true; cancelAnimationFrame(frame);
    boot.dispose();
    hostKey?.dispose(); app?.dispose(); screen?.dispose();
    window.removeEventListener('keydown', interrupt);
  };
  window.addEventListener('pagehide', dispose, { once: true });
  try {
    if (!(await isolated(boot.log))) return;
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let loaded = 0;
    boot.log(`Loading ${COG_LIBRARY.length} standard-library files`);
    boot.activity('Downloading application, font and compiled modules…');
    const downloaded = (/** @type {string} */ path, /** @type {number} */ limit) =>
      resource(path,limit).then(bytes => { boot.log(`Loaded ${path} (${Math.ceil(bytes.length / 1024)} KiB)`,'ok'); return bytes; });
    const [bundle, atlas, runtime, compiler, library] = await Promise.all([
      downloaded('application.json', 25 * 1024 * 1024).then(async bytes => {
        boot.log('Verifying application file sizes and SHA-256 checksums');
        const bundle = await decodeAppBundle(JSON.parse(decoder.decode(bytes)));
        boot.log(`Verified ${bundle.files.length} application source/data files`,'ok'); return bundle;
      }),
      loadFontAtlas().then(atlas => { boot.log('Font atlas ready','ok'); return atlas; }),
      downloaded('assets/wasm/wdos-runtime.wasm', 8 * 1024 * 1024),
      downloaded('assets/wasm/wdos-compiler.wasm', 8 * 1024 * 1024),
      Promise.all(COG_LIBRARY.map(async path => {
        const value = decoder.decode(await downloaded(path, 4 * 1024 * 1024));
        boot.activity(`Standard libraries loaded: ${++loaded}/${COG_LIBRARY.length}`);
        return /** @type {const} */ (['/' + path, value]);
      })).then(async files => [...files, ...await Promise.all(COG_IMAGES.map(async path =>
        /** @type {const} */ ([imagePath(path), decoder.decode(await downloaded(path, 4 * 1024 * 1024))])))]),
    ]);
    if (closed) return;
    name = bundle.name; document.title = name;
    boot.log('Preparing display and readonly application filesystem');
    // Reserved Host chords never enter application input; no session Save action.
    hostKey = listenForHostKey({ target: window, actions: { c: () => { app?.machine.interrupt(); } } });
    screen = createDisplaySystem({ atlas });
    if (!screen.text) throw new Error('The text display is unavailable');
    screen.text.consoleInput.pointer.bind(screen.page.canvas);
    app = createApplication({ app: bundle, library, runtime, compiler, text: screen.text, page: screen.page,
      onFault: message => { fault = message; } });
    boot.log('Application files mounted; compiled worker launched','ok');
    boot.activity(`Initializing ${name} modules and data…`);
    window.addEventListener('keydown', interrupt);
    screen.start();
    status.hidden = true; document.body.dataset.appState = 'starting';
    const tick = () => {
      if (closed || !app || !screen) return;
      try { app.tick(); }
      catch (error) { fault = error instanceof Error ? error.message : String(error); }
      const input = screen.text?.consoleInput.selection === 2 ? 'general' : screen.text?.inputActive ? 'line' : 'none';
      if (document.body.dataset.appInput !== input) document.body.dataset.appInput = input;
      if (fault || app.machine.status !== 'running') {
        if (fault || app.machine.exitCode !== 0) boot.fail(fault || `${name} exited with status ${app.machine.exitCode ?? 1}`);
        else boot.finish('Application completed');
        app.dispose(); hostKey?.dispose(); screen.text && (screen.text.cursorVisible = false);
        window.removeEventListener('keydown', interrupt);
        document.body.dataset.appState = fault || app.machine.exitCode !== 0 ? 'failed' : 'complete';
        status.textContent = fault ? `${name} stopped: ${fault}` : `${name} finished (status ${app.machine.exitCode ?? 1}).`;
        status.hidden = false; restart.hidden = false; return;
      }
      if (document.body.dataset.appState === 'starting' && applicationPresented(screen)) {
        boot.finish(`${name} application presentation ready`);
        document.body.dataset.appState = 'running';
      }
      frame = requestAnimationFrame(tick);
    };
    tick();
  } catch (error) {
    boot.fail(error instanceof Error ? error.message : String(error));
    dispose(); document.body.dataset.appState = 'failed';
    status.textContent = `${name} could not start: ${error instanceof Error ? error.message : String(error)}`;
    status.hidden = false; restart.hidden = false;
  }
}
