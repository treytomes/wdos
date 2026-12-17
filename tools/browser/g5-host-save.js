/** Developer-only compiled console. Never imports public/app.js or native bridges. */
import { createDisplaySystem, loadFontAtlas } from '../../src/display/index.js';
import { createRoot } from '../../src/fs/root.js';
import { COG_LIBRARY } from '../../src/cog/kernel.js';
import { SEED_FILES } from '../../src/cog/programs.js';
import { readAppConfig } from '../../src/config.js';
import { createConsole, isInterruptKey } from '../../src/os/console.js';
import { createReplWorkerKernel, canRunInWorker } from '../../src/wasm/repl-worker-kernel.js';
import { listenForHostKey, keyName } from '../../src/os/host-key.js';
import { createPromptCommand } from '../../src/os/prompt-command.js';
import { createSessionSave } from '../../src/os/session-save.js';
import { OPEN, SEEK } from '../../src/fs/status.js';
import { mountAcceptance } from './g5-acceptance.js';

const status = /** @type {HTMLElement} */ (document.getElementById('status'));
const hostButton = /** @type {HTMLButtonElement} */ (document.getElementById('host'));
/** @param {string} message bounded diagnostics, separate from VM presentation */
function note(message) { status.textContent = message.slice(0, 2000); }
/** @param {string} path repo-relative URL */
async function resource(path) {
  const response = await fetch(new URL(`../../${path}`, import.meta.url));
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response;
}

async function main() {
  if (!canRunInWorker()) throw new Error('Needs an isolated HTTP origin and a WasmGC/tail-call/exnref engine.');
  const config = readAppConfig(await (await resource('package.json')).json());
  const atlas = await loadFontAtlas();
  const library = await Promise.all(COG_LIBRARY.map(async path =>
    /** @type {const} */ ([`/${path}`, await (await resource(path)).text()])));
  const example = await (await resource('docs/examples/host-save-context.lisp')).text();
  const mixedExample = await (await resource('docs/examples/input-native-acceptance.lisp')).text();
  const [runtime, compiler] = await Promise.all(
    ['wdos-runtime', 'wdos-compiler'].map(async name =>
      new Uint8Array(await (await resource(`assets/wasm/${name}.wasm`)).arrayBuffer())));
  let state = 'starting', failures = 0, disposed = false, frame = 0, timer = 0, expiry = 0;
  /** @type {ReturnType<typeof createConsole> | null} */
  let console = null;
  /** @type {ReturnType<typeof createSessionSave>} */
  let save;
  // Install capture BEFORE production TextDisplay installs its keyboard owner.
  const host = listenForHostKey({ target: window, actions: {
    s: () => { if (!disposed) void save(); },
    c: () => console?.machine.interrupt(),
  } });
  const screen = createDisplaySystem({ atlas, insetBottom:
    /** @type {HTMLElement} */ (document.getElementById('controls')).getBoundingClientRect().height });
  if (!screen.text) throw new Error('Missing text plane');
  const text = screen.text;
  text.consoleInput.pointer.bind(screen.page.canvas);
  // Fresh MemoryProvider home by construction; no openHome/disk/store/native API.
  // System init still loads normal libraries, but there are no home init/config files.
  const files = createRoot({ seed: [...SEED_FILES, ...library,
    ['/usr/examples/host-save-context.lisp', example],
    ['/usr/examples/input-native-acceptance.lisp', mixedExample],
    ['/home/host-save-note.txt', 'Harmless G5 acceptance note.\n']],
    sink: bytes => console?.machine.host.printCells(bytes) ?? 0 });
  /** @type {Worker[]} */
  const workers = [];
  const kernel = createReplWorkerKernel({
    runtime: /** @type {Uint8Array<ArrayBuffer>} */ (runtime),
    compiler: /** @type {Uint8Array<ArrayBuffer>} */ (compiler),
    config, homeSource: 'isolated memory test',
    onReplState: next => {
      state = next;
      if (next === 'debugger-input' || next === 'failed') failures++;
      if (next === 'prompt') clearTimeout(timer);
    },
    spawn: () => {
      const worker = new Worker(new URL('../../src/wasm/repl-worker.js', import.meta.url), { type: 'module' });
      workers.push(worker);
      return { post: message => worker.postMessage(message),
        listen: handler => {
          worker.onmessage = event => handler(event.data);
          worker.onerror = event => { event.preventDefault(); handler({ type: 'fault', message: event.message }); };
        }, terminate: () => worker.terminate() };
    },
  });
  console = createConsole({ text, page: screen.page, kernel, vfs: files });
  const machine = console.machine;
  const command = createPromptCommand({ state: () => state, status: () => disposed ? 'halted' : machine.status,
    typing: () => text.typing, supported: () => !disposed, failureVersion: () => failures,
    submit: line => { text.submitHostLine(line); state = 'executing'; } });
  let downloads = 0;
  let lastImageBytes = 0;
  async function readImage() {
    const fd = await files.open('/home/session.wdimg', OPEN.read);
    if (fd < 0) throw new Error(`image open: ${fd}`);
    try {
      const size = await files.seek(fd, 0, SEEK.end);
      if (size <= 0) throw new Error('Empty image');
      await files.seek(fd, 0, SEEK.start);
      const bytes = new Uint8Array(size);
      let at = 0;
      while (at < size) {
        const count = await files.read(fd, bytes.subarray(at));
        if (count <= 0) throw new Error('Incomplete image');
        at += count;
      }
      return bytes;
    } finally { await files.close(fd); }
  }
  save = createSessionSave({ closeMenus: () => {}, supported: () => !disposed,
    command, read: readImage, download: bytes => {
      const url = URL.createObjectURL(new Blob([/** @type {Uint8Array<ArrayBuffer>} */ (bytes)],
        { type: 'application/octet-stream' }));
      const link = document.createElement('a');
      link.href = url; link.download = 'g5-test-session.wdimg'; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      downloads++;
      lastImageBytes = bytes.length;
      note(`Download requested (${downloads}); verify browser download UI yourself. No physical certification.`);
    },
    list: async () => {
      const fd = await files.open('/home', OPEN.read), buffer = new Uint8Array(256), names = [];
      if (fd < 0) throw new Error('Home list refused');
      try {
        for (let i = 2; i < 64; i++) {
          const count = await files.scan(fd, i, buffer);
          if (count <= 0) break;
          const name = new TextDecoder().decode(buffer.subarray(0, count));
          if (name.endsWith('.wdimg')) names.push(name);
        }
      } finally { await files.close(fd); }
      /** @type {HTMLElement} */ (document.getElementById('images')).textContent = `Images: ${names.join(', ') || 'none'}`;
    }, failure: async (what, error) => note(`Cannot ${what}: ${String(error)}`) });
  /** @param {string} id button @param {()=>void} action callback */
  function button(id, action) {
    /** @type {HTMLElement} */ (document.getElementById(id)).addEventListener('click', () => {
      if (disposed) return;
      /** @type {HTMLElement|null} */ (document.activeElement)?.blur();
      text.consoleInput.syncFocus(); action();
    });
  }
  /** @param {string} source accepted direct line, never injected keys */
  function submit(source) { void command(source).catch(error => note(String(error))); }
  button('save', () => { void save(); });
  button('context', () => submit('(run-file "/usr/examples/host-save-context.lisp")'));
  button('wait', () => submit('(do ((i 0 (+ i 1))) ((= i 120)) (wait-frame))'));
  button('line', () => {
    if (state !== 'prompt' || text.typing !== '') { submit('(read-line)'); return; }
    submit('(read-line)');
    timer = window.setTimeout(() => { if (state === 'application-input') machine.interrupt(); }, 10000);
    note('Application line read: Host+S must refuse. Ordinary s belongs to this read. Ctrl+C interrupts; automatic interrupt in 10s.');
  });
  button('raw', () => submit("(with-input-events '(key) (lambda () (do ((i 0 (+ i 1))) ((= i 10)) (let ((e (input-read-event 1000))) (when e (write e) (newline))))))"));
  button('text', () => submit("(with-input-events '(key text) (lambda () (do ((i 0 (+ i 1))) ((= i 10)) (let ((e (input-read-event 1000))) (when e (write e) (newline))))))"));
  button('mixed', () => submit('(begin (load "/usr/examples/input-native-acceptance.lisp") (write (demo-native-input #f 120 250)) (newline))'));
  button('selected', () => submit('(run-file "/usr/examples/input-native-acceptance.lisp")'));
  button('debugger', () => submit('(/ 1 0)'));
  button('continuation', () => submit('('));
  button('host', () => {
    note('Press an allowed non-typing Host key (Insert/Menu); Escape cancels. Choice is not persisted.');
    void host.learn().then(answer => {
      if (answer && 'code' in answer) host.set(answer.code);
      hostButton.textContent = `host key: ${keyName(host.code)}`;
      note(answer && 'refused' in answer ? answer.refused : 'Choice applies to this fixture only.');
    });
  });
  const interrupt = (/** @type {KeyboardEvent} */ event) => {
    if (isInterruptKey(event)) { event.preventDefault(); machine.interrupt(); }
  };
  window.addEventListener('keydown', interrupt);
  function tick() {
    if (disposed) return;
    console?.tick();
    // Developer-only readiness markers, from existing page/input state—not VM queries.
    const values = { g5State: state, g5Selection: String(text.consoleInput.selection),
      g5Context: String(text.consoleInput.text.context?.revision ?? '') };
    let changed = false;
    for (const [key, value] of Object.entries(values)) {
      if (document.body.dataset[key] !== value) { document.body.dataset[key] = value; changed = true; }
    }
    if (changed) {
      const runtime = document.getElementById('runtime');
      if (runtime) runtime.textContent = `State: ${state}; input: ${values.g5Selection === '2' ? 'general' : 'line'}; context: ${values.g5Context || 'none'}`;
    }
    frame = requestAnimationFrame(tick);
  }
  function dispose() {
    if (disposed) return;
    disposed = true; cancelAnimationFrame(frame); clearTimeout(timer); clearTimeout(expiry);
    for (const worker of workers) worker.terminate();
    machine.host.closeFiles(); host.dispose(); text?.consoleInput.dispose(); screen.dispose();
    window.removeEventListener('keydown', interrupt); window.removeEventListener('pagehide', dispose);
    note('Disposed. Reload creates a fresh empty memory home.');
  }
  button('stop', dispose); window.addEventListener('pagehide', dispose, { once: true });
  const snapshot = () => {
    const owner = text.consoleInput, rect = screen.page.canvas.getBoundingClientRect();
    const context = owner.text.context;
    // Bounded copied cells let automated checks inspect real VM output without
    // another reader, eval request, clipboard access or keyboard injection.
    const output = [];
    for (let row = Math.max(0, text.rows - 80); row < text.rows; row++) {
      let line = '';
      for (let column = 0; column < Math.min(text.cols, 160); column++) line += text.cell(column, row);
      output.push(line.replace(/ +$/u, ''));
    }
    return {
    state, disposed, host: host.code, hostHeld: host.held,
    downloads, downloadRequests: downloads, lastImageBytes,
    completedDownloads: 'human browser UI evidence required', typing: text.typing,
    history: text.history, foreground: text.color, background: text.backgroundColor,
    inverse: text.inverse, selection: owner.selection, mask: owner.mask,
    queued: owner.general.length, pendingReader: owner.pending !== null,
    capture: owner.pointer.capture, buttons: owner.pointer.buttons,
    proxy: owner.text.proxy !== null, composing: owner.text.composing,
    context: context === null ? null : { revision: String(context.revision),
      scalars: Array.from(context.text, c => c.codePointAt(0)), start: context.start, end: context.end },
    css: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    page: text.pageSize, cells: { columns: text.cols, rows: text.rows },
    dpr: devicePixelRatio, engine: navigator.userAgent,
    output, outputTruncated: text.rows > 80 || text.cols > 160,
    };
  };
  mountAcceptance(/** @type {HTMLElement} */ (document.getElementById('acceptance')), snapshot);
  Object.assign(window, { g5HostSave: { snapshot } });
  screen.start(); tick();
  note('Fresh compiled memory home. Install context, then test toolbar Save and PHYSICAL Host+S. Auto-dispose after 15 minutes.');
  expiry = window.setTimeout(dispose, 15 * 60 * 1000);
}
main().catch(error => note(String(error)));
