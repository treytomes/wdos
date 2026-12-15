// A bounded Node host for wdos's real compiled REPL. No Pharo process or image.
import fs from 'node:fs/promises';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, relative, dirname, sep, isAbsolute, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { readToolchain } from './toolchain.mjs';
import { quotaMemory } from './memory-quota.mjs';

export const bundledRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../runtime');
export const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const defaultRoot = basename(dirname(fileURLToPath(import.meta.url))) === 'src' ? sourceRoot
  : existsSync(resolve(bundledRoot, 'src/os/index.js')) ? bundledRoot : sourceRoot;
export const MAX_BYTES = 4 * 1024 * 1024;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
export const lispString = (value) => JSON.stringify(value);
export function inside(root, file) {
  const rel = relative(root, file);
  return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel));
}

// Reject symlink components, including links inside the workspace. The VM can
// never acquire the extension host's unrestricted filesystem.
export function diskBridge(root, { writable = false } = {}) {
  root = resolve(root);
  const checked = async (name, writing = false) => {
    if (writing && !writable) throw new Error('read-only filesystem');
    if (name.includes('\0')) throw new Error('invalid path');
    const file = resolve(root, name);
    if (!inside(root, file)) throw new Error('path escapes root');
    const parts = relative(root, file).split(sep).filter(Boolean);
    let current = root;
    for (const part of ['', ...parts]) {
      if (part) current = resolve(current, part);
      try {
        if ((await fs.lstat(current)).isSymbolicLink()) throw new Error('path escapes root: symlinks are not mounted');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    return file;
  };
  return {
    async stat(name) {
      const value = await fs.stat(await checked(name));
      return { kind: value.isDirectory() ? 'dir' : value.isFile() ? 'file' : 'other', size: value.size, readonly: !writable };
    },
    async list(name) {
      const entries = await fs.readdir(await checked(name), { withFileTypes: true });
      return entries.filter((entry) => !entry.isSymbolicLink()).map((entry) => ({
        name: entry.name, kind: entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : 'other',
      }));
    },
    async read(name, { signal } = {}) {
      const file = await checked(name);
      if (signal?.aborted) throw Object.assign(new Error('source read cancelled'), { name: 'AbortError' });
      if ((await fs.stat(file)).size > MAX_BYTES) throw new Error('file exceeds 4 MiB host limit');
      const bytes = await fs.readFile(file, { signal });
      if (bytes.length > MAX_BYTES) throw new Error('file exceeds 4 MiB host limit');
      return bytes;
    },
    async write(name, bytes) {
      if (bytes.length > MAX_BYTES) throw new Error('file exceeds 4 MiB host limit');
      await fs.writeFile(await checked(name, true), bytes);
    },
    async mkdir(name) { await fs.mkdir(await checked(name, true)); },
    async remove(name) {
      const file = await checked(name, true);
      if (file === root) throw new Error('cannot remove mount root');
      const stat = await fs.lstat(file);
      if (stat.isDirectory()) await fs.rmdir(file); else await fs.unlink(file);
    },
  };
}

export class Runtime {
  constructor({ root = defaultRoot, workspace = null, writable = false, interactive = false, onEvent = () => {} } = {}) {
    this.root = resolve(root);
    this.workspace = workspace && resolve(workspace);
    this.writable = writable;
    this.interactive = interactive;
    this.onEvent = onEvent;
    this.workers = [];
    this.output = '';
    this.current = null;
    this.accept = null;
    this.closed = false;
    this.sequence = 0;
    this.reservation = null;
    this.state = 'booting';
    this.symbols = [];
  }

  async boot(timeout = 10000) {
    if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('wdos requires Node.js 24 or later; set wdos.nodePath.');
    this.toolchain = readToolchain(this.root);
    this.onEvent({ type: 'toolchain', toolchain: this.toolchain });
    const load = (name) => import(pathToFileURL(resolve(this.root, name)).href);
    const [{ createRoot }, { HostProvider }, { Machine }, { createReplWorkerKernel }, { TextDisplay }, { DisplayManager }, { SolidColorDisplay }, { SEED_FILES }, configModule] =
      await Promise.all(['src/fs/root.js', 'src/fs/providers/host.js', 'src/os/index.js', 'src/wasm/repl-worker-kernel.js', 'src/display/text.js',
        'src/display/manager.js', 'src/display/solid-color.js', 'src/cog/programs.js', 'src/config.js'].map(load));
    const { COG_LIBRARY: library, COG_EXAMPLES: examples } = await load('src/cog/kernel.js');
    if (this.closed) throw new Error('wdos boot cancelled');
    const config = configModule.readAppConfig(JSON.parse(readFileSync(resolve(this.root, 'package.json'), 'utf8')));
    this.keyboard = new EventTarget();
    this.manager = new DisplayManager();
    this.manager.registerType(1, (options) => new SolidColorDisplay(options));
    this.manager.registerType(2, (options) => new TextDisplay({ ...options, window: this.keyboard }));
    this.manager.reset({ 3: 2, 7: 1 });
    this.page = { width: 640, height: 300 };
    this.manager.layout(this.page);
    this.text = this.manager.display(3);
    const print = this.text.print.bind(this.text);
    this.drawText = print;
    this.text.print = (text) => {
      if (this.current && this.output.length - this.current.start + text.length > MAX_BYTES) {
        this.close();
        this.onEvent({ type: 'fault', text: 'wdos request output exceeded the 4 MiB limit; restart the REPL.' });
        return;
      }
      this.output += text;
      const discard = Math.min(this.current?.start ?? this.output.length, Math.max(0, this.output.length - MAX_BYTES));
      if (discard) {
        this.output = this.output.slice(discard);
        if (this.current) this.current.start -= discard;
      }
      print(text);
      this.onEvent({ type: 'output', text });
    };
    // The terminal owns line input; raw input keeps TextDisplay's real queue.
    this.text.input = () => {
      if (this.current && (this.state === 'prompt' || this.state === 'debugger-input')) {
        const command = this.current;
        this.current = null;
        this.reservation = null;
        command.resolve({ output: this.output.slice(command.start), halted: false, suspended: this.state === 'debugger-input' });
      }
      return new Promise((accept) => {
        this.accept = accept;
        this.onEvent({ type: 'ready', kind: this.state, symbols: this.state === 'prompt' || this.state === 'debugger-input' ? this.symbols : [] });
      });
    };
    const { MemoryProvider } = await load('src/fs/providers/memory.js');
    const { STATUS } = await load('src/fs/status.js');
    const budget = { bytes: MAX_BYTES * 2, providers: [] };
    const home = this.workspace ? new HostProvider(diskBridge(this.workspace, { writable: this.writable }))
      : quotaMemory(MemoryProvider, budget, STATUS.noSpace, MAX_BYTES);
    this.vfs = createRoot({
      home,
      sink: (bytes) => this.machine.host.printCells(bytes),
      seed: [...SEED_FILES, ...library.map((name) => [`/${name}`, readFileSync(resolve(this.root, name), 'utf8')]),
        ...examples.filter((name) => existsSync(resolve(this.root, name))).map((name) => ['/usr/examples/' + name.split('/').at(-1), readFileSync(resolve(this.root, name), 'utf8')])],
    });
    this.vfs.remount('/tmp', quotaMemory(MemoryProvider, budget, STATUS.noSpace, MAX_BYTES));
    if (this.interactive) {
      const { loadUserConfig, environmentSource } = await load('src/os/user-config.js');
      const { seedRoot } = await load('src/fs/seed.js');
      const { config: settings, warnings } = await loadUserConfig(this.vfs);
      seedRoot(this.vfs, [['/etc/environment.lisp', environmentSource(settings)]]);
      for (const warning of warnings) this.onEvent({ type: 'output', text: 'config: ' + warning + '\n' });
    }
    this.kernel = createReplWorkerKernel({
      runtime: new Uint8Array(readFileSync(resolve(this.root, 'assets/wasm/wdos-runtime.wasm'))),
      compiler: new Uint8Array(readFileSync(resolve(this.root, 'assets/wasm/wdos-compiler.wasm'))),
      config, interactive: this.interactive, homeSource: this.workspace ?? 'memory',
      onReplState: (state) => { this.state = state; this.onEvent({ type: 'state', state }); },
      onPromptSymbols: (symbols) => { this.symbols = symbols; },
      // Normal boot for trusted run/REPL sessions; never execute user init in checks.
      init: this.interactive ? '/etc/init.lisp' : null,
      spawn: () => {
        const worker = new Worker(new URL('./node-worker.mjs', import.meta.url), { workerData: { root: this.root }, resourceLimits: { maxOldGenerationSizeMb: 256 } });
        this.workers.push(worker);
        return {
          post: (message) => worker.postMessage(message),
          listen: (handler) => {
            worker.on('message', handler);
            worker.on('error', (error) => handler({ type: 'fault', message: error.message }));
          },
          terminate: () => void worker.terminate(),
        };
      },
    });
    this.machine = new Machine({ terminal: this.text, kernel: this.kernel, vfs: this.vfs, page: this.page });
    this.machine.boot();
    this.timer = setInterval(() => {
      if (this.closed) return;
      if (this.machine.status === 'running') {
        try { this.machine.tick(); }
        catch (error) { this.onEvent({ type: 'fault', text: error.message }); this.close(); }
      } else {
        if (this.current) {
          const command = this.current;
          this.current = null;
          command.resolve({ output: this.output.slice(command.start), halted: true, exit: this.machine.exitCode });
        }
        this.onEvent({ type: 'halted', exit: this.machine.exitCode });
        clearInterval(this.timer);
      }
    }, 16);
    const start = Date.now();
    while (!this.accept && this.machine.status === 'running' && Date.now() - start < timeout) await sleep(5);
    if (!this.accept) {
      await this.close();
      throw new Error('wdos could not boot: ' + this.output.slice(-2000));
    }
    return this;
  }

  reserve() {
    if (this.closed || !this.accept || this.current || this.reservation || !['prompt', 'debugger-input'].includes(this.state))
      throw new Error('wdos is busy or halted; supply pending input, interrupt or restart the REPL.');
    return this.reservation = { id: ++this.sequence };
  }
  submit(line, timeout = 10000, reservation = null) {
    try { reservation ??= this.reserve(); }
    catch (error) { return Promise.reject(error); }
    if (this.reservation !== reservation) return Promise.reject(new Error('invalid wdos request reservation'));
    if (Buffer.byteLength(line) >= 4096 || /[\r\n]/.test(line)) {
      this.reservation = null;
      return Promise.reject(new Error('Host command must fit one terminal line.'));
    }
    const accept = this.accept;
    this.accept = null;
    if (this.interactive) this.text.print(line + '\n');
    return new Promise((resolve, reject) => {
      const timer = timeout ? setTimeout(() => {
        this.close();
        reject(new Error('wdos request timed out; its isolated VM was stopped.'));
      }, timeout) : null;
      this.current = {
        start: this.output.length,
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      };
      this.onEvent({ type: 'busy' });
      accept(line);
    });
  }

  async writeVirtual(path, source) {
    const fd = await this.vfs.open(path, 2 | 4 | 8);
    if (fd < 0) throw new Error(`cannot create ${path}: ${fd}`);
    try {
      const bytes = typeof source === 'string' ? new TextEncoder().encode(source) : source;
      if (bytes.length > MAX_BYTES) throw new Error('source exceeds 4 MiB');
      const count = await this.vfs.write(fd, bytes);
      if (count !== bytes.length) throw new Error('short virtual-file write');
    } finally { await this.vfs.close(fd); }
  }

  async readVirtual(path) {
    const fd = await this.vfs.open(path, 1);
    if (fd < 0) throw new Error(`cannot read ${path}: ${fd}`);
    try {
      const parts = []; let size = 0;
      for (;;) {
        const buffer = new Uint8Array(8192);
        const count = await this.vfs.read(fd, buffer);
        if (count < 0) throw new Error(`cannot read ${path}: ${count}`);
        if (!count) break;
        size += count;
        if (size > MAX_BYTES) throw new Error('compiler result exceeds 4 MiB');
        parts.push(buffer.slice(0, count));
      }
      const bytes = new Uint8Array(size); let offset = 0;
      for (const part of parts) { bytes.set(part, offset); offset += part.length; }
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } finally { await this.vfs.close(fd); }
  }

  async evaluate(source, timeout = 10000) {
    const reservation = this.reserve();
    const file = `/tmp/vscode-selection-${reservation.id}.lisp`;
    try {
      await this.writeVirtual(file, `(begin\n${source}\n)`);
      return await this.submit(`(eval (call-with-input-file ${lispString(file)} read))`, timeout, reservation);
    } finally {
      if (this.reservation === reservation && !this.current) this.reservation = null;
      await this.vfs.remove(file);
    }
  }
  async runFile(file, timeout = 0) {
    file = resolve(file);
    if (!this.workspace || !inside(this.workspace, file)) throw new Error('file is outside this REPL workspace');
    const path = '/home/' + relative(this.workspace, file).split(sep).join('/');
    return this.submit(`(run-file ${lispString(path)})`, timeout);
  }
  line(text) {
    if (typeof text !== 'string' || Buffer.byteLength(text) >= 4096 || /[\r\n]/.test(text)) throw new Error('Input must fit one terminal line (less than 4096 UTF-8 bytes).');
    if (!this.accept) throw new Error('wdos is not waiting for a line');
    const accept = this.accept;
    this.accept = null;
    // The PTY has already echoed this line; keep the VM's caret/grid in sync
    // without echoing it twice to the host stream.
    this.drawText(text + '\n');
    accept(text);
  }
  interrupt() { return this.machine?.interrupt() ?? false; }
  key(key, { ctrl = false, alt = false, shift = false, meta = false, action = 'down' } = {}) {
    const event = new Event(action === 'up' ? 'keyup' : 'keydown', { cancelable: true });
    Object.assign(event, { key, code: key.length === 1 ? 'Key' + key.toUpperCase() : key, ctrlKey: ctrl, altKey: alt, shiftKey: shift, metaKey: meta, repeat: action === 'repeat' });
    this.keyboard.dispatchEvent(event);
  }
  resize(columns, rows) {
    this.page.width = Math.max(1, Math.min(500, columns)) * 8;
    this.page.height = Math.max(1, Math.min(200, rows)) * 12;
    this.manager.layout(this.page);
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    if (this.current) this.current.reject(new Error('wdos VM stopped'));
    this.current = null;
    this.reservation = null;
    this.accept = null;
    this.text?.consoleInput.attach(null);
    await Promise.all(this.workers.splice(0).map((worker) => worker.terminate()));
  }
}

// Results cross an owned file, never console text. Analysis always has its own
// sandbox; only the source reader and immutable metadata caches are pooled.
export async function analyzeSnapshot(request, { root = defaultRoot, timeout = 10000, signal } = {}) {
  const runtime = new Runtime({ root });
  const deadline = Date.now() + timeout;
  const remaining = () => {
    const time = deadline - Date.now();
    if (time <= 0) throw new Error('compiler analysis timed out; isolated VM stopped');
    return time;
  };
  const abort = () => runtime.close();
  if (signal?.aborted) throw Object.assign(new Error('compiler analysis cancelled'), { name: 'AbortError' });
  signal?.addEventListener('abort', abort, { once: true });
  try {
    await runtime.boot(remaining());
    if (signal?.aborted) throw new Error('compiler analysis cancelled');
    await runtime.writeVirtual('/tmp/compiler-request.json', JSON.stringify(request));
    const execution = await runtime.submit('(call-with-output-file "/tmp/compiler-result.json" (lambda (out) (guard (e (#t (json-write (alist->hash-table (list (cons "fatal" (condition-report e)))) out))) (json-write (compiler-analyze (json-read (call-with-input-file "/tmp/compiler-request.json" (lambda (p) (let loop ((parts \'())) (let ((part (read-string 4096 p))) (if (eof-object? part) (string-join (reverse parts) "") (loop (cons part parts))))))))) out))))', remaining());
    if (execution.halted) throw new Error('compiler analysis halted its isolated VM (status ' + execution.exit + ')');
    const result = JSON.parse(await runtime.readVirtual('/tmp/compiler-result.json'));
    remaining();
    if (result.fatal) throw new Error(result.fatal);
    if (result.version !== 1) throw new Error('wdos compiler tooling API is missing or incompatible; rebuild the compiler');
    return result;
  } catch (error) {
    if (signal?.aborted) throw Object.assign(new Error('compiler analysis cancelled'), { name: 'AbortError' });
    if (Date.now() >= deadline) throw new Error('compiler analysis timed out; isolated VM stopped');
    throw error;
  } finally { signal?.removeEventListener('abort', abort); await runtime.close(); }
}

export async function compilerCheck(source, options = {}) {
  const uri = 'untitled:compiler-check';
  const result = await analyzeSnapshot({ entry: uri, mode: options.mode ?? 'source', documents: [{ uri, source, imports: {} }] }, options);
  const error = result.diagnostics[0];
  return error ? error.message + (error.form ? ' in ' + error.form : '') : null;
}
export async function expand(source, form, options = {}) {
  const uri = 'untitled:compiler-expand';
  const result = await analyzeSnapshot({ entry: uri, mode: options.mode ?? 'source', documents: [{ uri, source, imports: {} }] }, options);
  const found = result.expansions.find((entry) => entry.form === form);
  if (!found) {
    if (result.diagnostics.length) throw new Error(result.diagnostics[0].message);
    throw new Error('No expansion for this form in the source snapshot');
  }
  return found.expansion;
}
