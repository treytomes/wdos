// Browser Host and renderer for the actual external compiled worker.
// No evaluator, native filesystem authority or VS Code API is exposed to Lisp.
const wire = require('./preview-wire');
const { quotaMemory } = require('./memory-quota.mjs');
const { PreviewCacheClient, cacheHomeProvider } = require('./preview-cache-client.mjs');
const api = acquireVsCodeApi();
const instance = document.body.dataset.instance;
const canvas = document.getElementById('screen');
const status = document.getElementById('status');
const debug = document.getElementById('debug');
const restartButton = document.getElementById('restart');
const pauseButton = document.getElementById('pause');
const audioButton = document.getElementById('audio');
const hostButton = document.getElementById('host-key');
let configuration, modules, screen, terminal, machine, application, audio, kernel, hostKey;
let generation = 0, frame = 0, closed = false, state = 'preparing', snapshot;
let lastError = null;
let previousPublication = '';
let progress = { frameTicks: 0, starts: 0, messages: 0, calls: 0, replies: 0, lastType: null, lastSyscall: null, lastReply: null };
let receiveWorker, mirror, nextRequest = 0;
let cacheStatus = null;
const resourcesAbort = new AbortController();
const pending = new Map();
const post = message => api.postMessage(wire.encode({ ...message, instance }));
const report = message => {
  lastError = message;
  status.textContent = message;
  post({ type: 'error', message });
};
function publish() {
  const value = { state, mode: configuration?.mode, generation,
    input: terminal?.consoleInput.selection === 2 ? 'general' : terminal?.inputActive ? 'line' : 'none',
    debugger: snapshot?.level ?? 0, condition: snapshot?.condition, result: snapshot?.result, restarts: snapshot?.restarts ?? [], error: lastError,
    audio: configuration?.mode === 'production' ? 'unavailable' : audio?.state() ?? 'unavailable',
    progress, cache: cacheStatus,
    machine: machine ? { status: machine.status, halted: machine.host.halted } : null,
    capabilities: { canvas: true, physicalKeys: true, nativeNetworking: false, personalInit: false, writableSource: false } };
  const signature = JSON.stringify(value);
  if (signature !== previousPublication) { previousPublication = signature; post({ type: 'state', state: value }); }
}
function sync() {
  if (!mirror || closed) return;
  post({ type: 'sync', generation, keys: Array.from(mirror.keys), clock: mirror.clock[0].toString() });
}
function transportOptions(ticket) {
  return {
    buffer: size => new ArrayBuffer(size),
    sync: value => { if (ticket === generation) { mirror = value; sync(); } },
    wake: value => { if (ticket === generation) {
      progress.replies++; progress.lastReply = value.answer;
      post({ type: 'wake', generation: ticket, ...value });
    } },
    interrupt: () => { if (ticket === generation) post({ type: 'interrupt', generation: ticket }); },
  };
}
function spawn(ticket) {
  return {
    post: message => {
      if (message.type !== 'start') throw new Error('Unexpected compiled worker startup');
      progress.starts++;
      post({ type: 'start', generation: ticket }); // Server pins modules/init/script; never accepts guest Wasm.
    },
    listen: callback => { receiveWorker = message => { if (ticket === generation) {
      progress.messages++; progress.lastType = message.type;
      if (message.type === 'call') { progress.calls++; progress.lastSyscall = message.number; }
      callback(message);
      publish();
    } }; },
    terminate: () => { post({ type: 'stop', generation: ticket }); if (ticket === generation) receiveWorker = null; },
  };
}
function filesystem(operation, path) {
  if (pending.size >= 16) return Promise.reject(new Error('Preview filesystem queue is full'));
  return new Promise((resolve, reject) => {
    const id = ++nextRequest;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Preview filesystem request timed out')); }, 30000);
    pending.set(id, { resolve, reject, timer, generation, pages: operation === 'listing' ? [] : null });
    post({ type: 'fs', generation, id, operation, path });
  });
}
function cacheRequest(body, prepare = false) {
  if (pending.size >= 16) return Promise.reject(new Error('Preview cache queue is full'));
  if (body?.bytes && (!(body.bytes instanceof Uint8Array) || body.bytes.length > 65536))
    return Promise.reject(new Error('Preview cache chunk exceeds 64 KiB'));
  return new Promise((resolve, reject) => {
    const id = ++nextRequest;
    pending.set(id, { resolve, reject, generation, cache: true, pages: body?.action === 'listing' ? [] : null });
    post({ type: prepare ? 'cache-prepare' : 'cache', generation, id, body });
  });
}
const quote = value => '"' + Array.from(value, c => {
  const n = c.codePointAt(0);
  return c === '"' || c === '\\' ? '\\' + c : n < 32 ? '\\x' + n.toString(16) + ';' : c;
}).join('') + '"';
function debuggerView() {
  debug.hidden = state !== 'debugger-input' || configuration.mode !== 'development';
  const restarts = document.getElementById('restarts');
  restarts.replaceChildren();
  if (debug.hidden) return;
  for (const [index, name] of (snapshot?.restarts ?? []).entries()) {
    const button = document.createElement('button'); button.textContent = name;
    button.addEventListener('click', () => submit(String(index)));
    restarts.appendChild(button);
  }
  document.getElementById('variables').textContent = (snapshot?.variables ?? [])
    .map(value => value.name + ': ' + value.value).join('\n');
}
function submit(line) {
  try {
    if (configuration.mode !== 'development' || !['prompt', 'debugger-input'].includes(state) || !terminal?.inputActive)
      throw new Error('Return to an empty REPL/debugger input boundary first');
    terminal.submitHostLine(line); audio.setHidden(false); canvas.focus();
  } catch (error) { report(error.message); }
}
function disposeVM() {
  cancelAnimationFrame(frame); frame = 0;
  if (machine && !machine.host.halted) machine.host.syscall(modules.SYSCALL.exit, 130);
  application?.dispose(); application = null;
  kernel = null; machine = null; receiveWorker = null; mirror = null;
  for (const wait of pending.values()) { clearTimeout(wait.timer); wait.reject(new Error('Preview restarted')); }
  pending.clear();
  screen?.dispose(); screen = null; terminal = null;
  post({ type: 'stop', generation });
}
async function boot() {
  if (closed || !modules) return;
  disposeVM(); const ticket = ++generation; snapshot = null; lastError = null; state = 'starting';
  progress = { frameTicks: 0, starts: 0, messages: 0, calls: 0, replies: 0, lastType: null, lastSyscall: null, lastReply: null };
  const m = modules;
  const cache = await cacheRequest(undefined, true);
  if (closed || generation !== ticket) return;
  cacheStatus = cache.cache;
  const cacheClient = cache.profile ? new PreviewCacheClient({ directory: cache.directory,
    request: message => cacheRequest(message), current: () => !closed && generation === ticket }) : null;
  audio.setHidden(false);
  const atlas = await m.loadFontAtlas();
  const app = configuration.mode === 'production' ? await m.decodeAppBundle(configuration.bundle) : null;
  if (closed || generation !== ticket) return;
  screen = m.createDisplaySystem({ atlas, canvas, insetBottom: 48 });
  // The frontmost text display may become an application-owned data-only layer.
  // Retain the protected console's input owner for this VM's whole lifetime.
  terminal = screen.display(3);
  terminal.consoleInput.pointer.bind(screen.page.canvas);
  const budget = { bytes: 8 * 1024 * 1024, providers: [] };
  const temporary = () => quotaMemory(m.MemoryProvider, budget, m.STATUS.noSpace, 4 * 1024 * 1024);
  if (configuration.mode === 'production') {
    application = m.createApplication({ app, library: m.library, runtime: new Uint8Array(0), compiler: new Uint8Array(0),
      text: terminal, page: screen.page, spawn: () => spawn(ticket), transport: transportOptions(ticket),
      toasts: screen.toasts,
      onFault: message => { state = 'failed'; report(message); } });
    machine = application.machine;
    application.files.remount('/home', temporary()); application.files.remount('/tmp', temporary());
  } else {
    const refuse = () => Promise.reject(new Error('Development preview source is read-only'));
    const bridge = { stat: path => filesystem('stat', path), list: path => filesystem('list', path),
      async *listPages(path) { yield* (await filesystem('listing', path)).pages; },
      read: path => filesystem('read', path), write: refuse, mkdir: refuse, remove: refuse };
    const entry = '/home' + (configuration.entry === '.' ? '' : '/' + configuration.entry);
    const home = cacheClient ? cacheHomeProvider(m.HostProvider, m.STATUS, m.OPEN, m.SEEK, cacheClient, bridge) : new m.HostProvider(bridge);
    const files = m.createRoot({ home, audio: () => audio.backend(),
      toasts: () => screen.toasts?.backend() ?? null,
      seed: [...m.SEED_FILES, ...m.library,
        ...m.examples, ...m.sounds, ...m.utilities, ...m.games,
        ['/etc/preview-entry.lisp', '(run-file ' + quote(entry) + ')']] });
    files.remount('/tmp', temporary());
    kernel = m.createReplWorkerKernel({ runtime: new Uint8Array(0), compiler: new Uint8Array(0),
      config: m.readAppConfig(m.package), init: '/etc/preview-entry.lisp', interactive: true,
      spawn: () => spawn(ticket), transport: transportOptions(ticket), homeSource: 'read-only preview source',
      onReplState: value => {
        state = value;
        if (value === 'debugger-input') audio.setHidden(true);
        else if (value === 'prompt') audio.setHidden(false);
        debuggerView(); publish();
      },
      onDebuggerSnapshot: value => {
        snapshot = value?.version === 1 && Array.isArray(value.variables) && value.variables.length <= 64 &&
          Array.isArray(value.restarts) && value.restarts.length <= 64 ? value : null;
        debuggerView(); publish();
      },
      onFault: message => { state = 'failed'; report(message); publish(); },
    });
    const console = m.createConsole({ text: terminal, page: screen.page, kernel, vfs: files });
    machine = console.machine;
    if (cacheClient) {
      machine.host.bitmapFiles.policy = cacheClient.policy();
      machine.host.bitmapFiles.codec = cacheClient.codec();
    }
  }
  screen.start(); canvas.focus();
  const tick = () => {
    if (closed || !machine || generation !== ticket) return;
    try {
      if (machine.status === 'running') machine.tick();
      else {
        state = machine.exitCode === 0 ? 'complete' : 'failed'; publish();
        status.textContent = 'Application stopped (status ' + (machine.exitCode ?? 1) + '). Restart starts a fresh VM.';
        audio.setHidden(true); return;
      }
      // Readiness observation only, capped at two; not a frame-rate benchmark.
      progress.frameTicks = Math.min(2, progress.frameTicks + 1);
      if (configuration.mode === 'production' && terminal.consoleInput.selection === 2) state = 'running';
      else if (configuration.mode === 'production' && terminal.inputActive) state = 'application-input';
      else if (configuration.mode === 'development' && state === 'starting' && terminal.consoleInput.selection === 2) state = 'running';
      status.textContent = configuration.mode + ' — ' + state + ' — ' + configuration.fingerprint.slice(0, 12) +
        (cacheStatus?.enabled ? ` — cache ${cacheStatus.privateHits} hits / ${cacheStatus.commits} commits` :
          cacheStatus ? ' — cache ' + cacheStatus.reason : '');
      publish();
      frame = requestAnimationFrame(tick);
    } catch (error) { state = 'failed'; report(error.message); audio.setHidden(true); publish(); }
  };
  tick(); publish();
}
async function initialize(value) {
  if (modules || closed) return;
  configuration = { ...value.configuration, bundle: value.bundle };
  audioButton.disabled = configuration.mode === 'production';
  if (audioButton.disabled) audioButton.title = 'Production bundles have no audible backend';
  generation = configuration.generation;
  const load = path => import(new URL(path, configuration.runtimeBase).href);
  const [display, fs, host, worker, programs, inventory, images, sounds, utilities, games, audioModule, config, memory, app, bundle, statuses, abi, hostKeys] =
    await Promise.all(['src/display/index.js', 'src/fs/root.js', 'src/os/console.js', 'src/wasm/repl-worker-kernel.js', 'src/cog/programs.js',
      'src/cog/kernel.js', 'src/cog/images.js', 'src/cog/sounds.js', 'src/cog/utilities.js', 'src/cog/games.js',
      'src/os/audio-backend.js', 'src/config.js', 'src/fs/providers/memory.js', 'src/app/machine.js', 'src/app/bundle.js', 'src/fs/status.js', 'src/os/abi.js', 'src/os/host-key.js'].map(load));
  const { HostProvider } = await load('src/fs/providers/host.js');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const resource = async path => {
    const response = await fetch(new URL(path, configuration.runtimeBase), { signal: resourcesAbort.signal });
    if (!response.ok) throw new Error('Preview resource failed: ' + path);
    const reader = response.body.getReader(), chunks = [];
    let size = 0;
    try {
      for (;;) {
        const item = await reader.read(); if (item.done) break;
        size += item.value.length;
        if (size > 4 * 1024 * 1024) { await reader.cancel(); throw new Error('Preview resource exceeds 4 MiB'); }
        chunks.push(item.value);
      }
    } finally { reader.releaseLock(); }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return decoder.decode(bytes);
  };
  const files = async (paths, name) => Promise.all(paths.map(async path => [name(path), await resource(path)]));
  const loaded = { ...display, ...fs, ...host, ...worker, ...programs, ...config, ...memory, ...app, ...bundle, ...statuses, ...abi, HostProvider };
  loaded.package = JSON.parse(await resource('package.json'));
  loaded.library = [...await files(inventory.COG_LIBRARY, path => '/' + path), ...await files(images.COG_IMAGES, images.imagePath)];
  loaded.examples = await files(inventory.COG_EXAMPLES, inventory.examplePath);
  loaded.sounds = await files(sounds.COG_SOUNDS, sounds.soundPath);
  loaded.utilities = await files(utilities.COG_UTILITIES, utilities.utilityPath);
  loaded.games = await files(games.COG_GAMES, games.gamePath);
  modules = loaded;
  audio = new audioModule.PageAudio(globalThis.AudioContext);
  if (closed) return;
  // Install the core capture owner before console input exists. Ordinary Ctrl+C
  // belongs to the application; only Host+C is the page interruption chord.
  hostKey = hostKeys.listenForHostKey({ target: window,
    actions: { c: () => { machine?.interrupt(); audio?.setHidden(true); } } });
  const hostLabel = () => { hostButton.textContent = 'Host: ' + hostKeys.keyName(hostKey.code); };
  hostButton.disabled = false;
  hostButton.title = 'Hold this key and press C to interrupt. Click to choose another Host key for this document.';
  hostButton.addEventListener('click', async () => {
    hostButton.blur(); hostButton.textContent = 'Press new Host key (Escape keeps it)';
    const choice = await hostKey.learn();
    if (closed) return;
    if (choice?.code) hostKey.set(choice.code);
    else if (choice?.refused) report(choice.refused);
    hostLabel();
  });
  hostLabel();
  await boot();
}
window.addEventListener('message', event => {
  try {
    const value = wire.decode(event.data);
    if (value.type === 'initialize') { initialize(value).catch(error => { state = 'failed'; report(error.message); publish(); }); return; }
    if (value.type === 'control') {
      if (value.action === 'interrupt') { machine?.interrupt(); audio?.setHidden(true); }
      else if (value.action === 'evaluate' && typeof value.line === 'string') submit(value.line);
      else if (value.action === 'restart' && Number.isInteger(value.index) && value.index >= 0 && value.index < (snapshot?.restarts?.length ?? 0))
        submit(String(value.index));
      return;
    }
    if (value.generation !== generation) return;
    if (value.type === 'vm') receiveWorker?.(value.body);
    else if (value.type === 'service') {
      if (value.created) progress.created = true;
      if (value.online) progress.online = true;
    }
    else if (value.type === 'cache-status') { cacheStatus = value.cache; publish(); }
    else if (value.type === 'ls-page') {
      const wait = pending.get(value.id);
      if (!wait?.pages || wait.generation !== generation) return;
      if (value.index !== wait.pages.length || !Array.isArray(value.rows) || value.rows.length > 128 ||
          value.done !== (value.rows.length === 0) || new TextEncoder().encode(JSON.stringify(value)).length > 65536) {
        clearTimeout(wait.timer); pending.delete(value.id); wait.reject(new Error('Invalid listing response'));
      } else if (!value.done) wait.pages.push(value.rows);
      else {
        clearTimeout(wait.timer); pending.delete(value.id);
        const result = { pages: wait.pages };
        wait.resolve(wait.cache ? { result } : result);
      }
    }
    else if (value.type === 'fs-result' || value.type === 'cache-result') {
      const wait = pending.get(value.id);
      if (!wait || wait.generation !== generation) return;
      clearTimeout(wait.timer); pending.delete(value.id);
      if (value.cache) cacheStatus = value.cache;
      if (value.error) wait.reject(Object.assign(new Error(value.error), { kind: value.kind })); else wait.resolve(value.result);
    }
  } catch (error) { report(error.message); }
});
restartButton.addEventListener('click', () => boot().catch(error => report(error.message)));
pauseButton.addEventListener('click', () => { machine?.interrupt(); audio?.setHidden(true); });
audioButton.addEventListener('click', event => {
  if (!event.isTrusted || !audio || configuration.mode !== 'development') {
    report('Sound requires a genuine development-preview button click'); return;
  }
  audio.enable().then(() => { audioButton.textContent = 'Sound enabled'; publish(); }, error => report(error.message));
});
document.getElementById('evaluate').addEventListener('submit', event => {
  event.preventDefault(); submit(document.getElementById('expression').value);
});
for (const name of ['keydown', 'keyup', 'blur', 'focus'])
  window.addEventListener(name, () => queueMicrotask(sync));
document.addEventListener('visibilitychange', () => { if (document.hidden) audio?.setHidden(true); });
window.addEventListener('pagehide', () => {
  closed = true; resourcesAbort.abort(); hostKey?.dispose(); disposeVM(); audio?.setHidden(true); audio?.context?.close().catch(() => {});
});
post({ type: 'ready' });
