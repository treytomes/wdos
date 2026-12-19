/** Developer fixture: production compiled editor, fresh memory, no native/persistent backends. */
import { createDisplaySystem, loadFontAtlas } from '../../src/display/index.js';
import { createRoot } from '../../src/fs/root.js';
import { COG_LIBRARY } from '../../src/cog/kernel.js';
import { SEED_FILES } from '../../src/cog/programs.js';
import { readAppConfig } from '../../src/config.js';
import { createConsole } from '../../src/os/console.js';
import { createReplWorkerKernel } from '../../src/wasm/repl-worker-kernel.js';
import { listenForHostKey } from '../../src/os/host-key.js';

const status = /** @type {HTMLElement} */ (document.getElementById('status'));
const start = /** @type {HTMLButtonElement} */ (document.getElementById('start'));
async function main() {
  /** @param {string} path */
  async function resource(path) {
    const response = await fetch(new URL(`../../${path}`, import.meta.url));
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    return response;
  }
  const config = readAppConfig(await (await resource('package.json')).json());
  const atlas = await loadFontAtlas();
  const library = await Promise.all(COG_LIBRARY.map(async path =>
    /** @type {const} */ ([`/${path}`, await (await resource(path)).text()])));
  const example = await (await resource('docs/examples/console-ui.lisp')).text();
  const [runtime, compiler] = await Promise.all(['wdos-runtime', 'wdos-compiler'].map(async name =>
    new Uint8Array(await (await resource(`assets/wasm/${name}.wasm`)).arrayBuffer())));
  let state = 'starting', disposed = false, frame = 0;
  /** @type {ReturnType<typeof createConsole> | null} */
  let console = null;
  const host = listenForHostKey({ target: window, actions: { c: () => console?.machine.interrupt() } });
  const screen = createDisplaySystem({ atlas, insetBottom:110 });
  if (!screen.text) throw new Error('Missing text plane');
  const text = screen.text;
  text.consoleInput.pointer.bind(screen.page.canvas);
  const files = createRoot({ seed:[...SEED_FILES, ...library,
    ['/usr/examples/console-ui.lisp', example],
    ['/tmp/source.lisp', '(list "one" 2)\n; one\n(list "one" #t)\n' +
      '; ' + 'x'.repeat(100) + '\n' + Array.from({length:24}, (_, i) => `; row ${i}\n`).join('')],
    ['/tmp/bom.txt', '\ufeffone\r\ntwo\r\n']],
    sink:bytes => console?.machine.host.printCells(bytes) ?? 0 });
  /** @type {Worker[]} */
  const workers = [];
  const kernel = createReplWorkerKernel({
    runtime:/** @type {Uint8Array<ArrayBuffer>} */(runtime),
    compiler:/** @type {Uint8Array<ArrayBuffer>} */(compiler),
    config, homeSource:'isolated editor memory',
    onReplState:next => { state = next; status.textContent = next; start.disabled = next !== 'prompt'; },
    spawn:() => {
      const worker = new Worker(new URL('../../src/wasm/repl-worker.js', import.meta.url), {type:'module'});
      workers.push(worker);
      return { post:message => worker.postMessage(message),
        listen:handler => {
          worker.onmessage = event => handler(event.data);
          worker.onerror = event => { event.preventDefault(); handler({type:'fault', message:event.message}); };
        }, terminate:() => worker.terminate() };
    },
  });
  console = createConsole({text, page:screen.page, kernel, vfs:files});
  const machine = console.machine;
  /** @param {string} source */
  function submit(source) {
    if (disposed || state !== 'prompt' || text.typing !== '' || !text.inputActive) throw new Error('Not idle');
    text.submitHostLine(source);
  }
  start.onclick = () => {
    start.blur(); text.consoleInput.syncFocus();
    submit('(begin (load "/usr/examples/console-ui.lisp") (define acceptance-app (ui-editor-text-application "/tmp")) (ui-run! acceptance-app))');
  };
  function dispose() {
    if (disposed) return;
    disposed = true; cancelAnimationFrame(frame);
    for (const worker of workers) worker.terminate();
    machine.host.closeFiles(); host.dispose(); text.consoleInput.dispose(); screen.dispose();
    status.textContent = 'Disposed';
  }
  /** @type {HTMLElement} */ (document.getElementById('stop')).onclick = dispose;
  window.addEventListener('pagehide', dispose, {once:true});
  setTimeout(dispose, 15 * 60 * 1000);
  // Read-only copied diagnostics, plus guarded idle prompt setup; no clipboard.
  Object.assign(window, { editorAcceptance:{
    inspect:() => ({state, active:text.inputActive, context:text.consoleInput.text.context === null ? null : {
      text:text.consoleInput.text.context.text, start:text.consoleInput.text.context.start,
      end:text.consoleInput.text.context.end, revision:String(text.consoleInput.text.context.revision) },
      rows:Array.from({length:text.rows}, (_, y) =>
        Array.from({length:text.cols}, (_, x) => text.cell(x,y)).join('')),
      userAgent:navigator.userAgent}),
    submit,
  } });
  screen.start();
  function tick() {
    if (disposed) return;
    console?.tick();
    start.disabled = state !== 'prompt' || !text.inputActive || text.consoleInput.selection !== 0;
    frame = requestAnimationFrame(tick);
  }
  frame = requestAnimationFrame(tick);
}
void main().catch(error => { status.textContent = String(error); });
