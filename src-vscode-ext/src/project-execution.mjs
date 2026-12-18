import { Readable, PassThrough } from 'node:stream';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { diskBridge, inside } from './runtime.mjs';

export const HOST_CAPABILITIES = Object.freeze({
  host: 'Node text host', compiled: true, canvas: false, nativeNetworking: false,
  audibleBackend: false, physicalKeyReleases: false, productionBrowserPreview: false,
});
export const hostCapabilities = profile => ({ ...HOST_CAPABILITIES, lineInput: true,
  generalKeyboard: profile === 'interactive', consoleControl: profile !== 'clean-test', debugger: profile === 'interactive' });

// Fresh batch execution reuses the authoritative Node runner. Its workspace
// option preserves project-root siblings without importing personal home init.
export class ProjectScript {
  constructor({ root, workspace, args = [], onEvent = () => {} }) {
    this.root = root; this.workspace = workspace; this.args = args; this.onEvent = onEvent;
    this.closed = false; this.state = 'running'; this.abort = new AbortController();
  }
  async boot() {
    const { runScript } = await import(pathToFileURL(resolve(this.root, 'src/node/script.mjs')).href);
    this.runner = runScript;
    this.input = new Readable({ read() {} });
    this.output = new PassThrough(); this.error = new PassThrough();
    for (const [stream, category] of [[this.output, 'stdout'], [this.error, 'stderr']]) {
      const decoder = new TextDecoder();
      stream.on('data', bytes => this.onEvent({ type: 'output', category, text: decoder.decode(bytes, { stream: true }) }));
      stream.on('end', () => { const text = decoder.decode(); if (text) this.onEvent({ type: 'output', category, text }); });
    }
    return this;
  }
  async runFile(file) {
    if (this.run || this.closed || !inside(this.workspace, resolve(file))) throw new Error('Fresh script entry is busy, closed or outside its source root');
    this.run = this.runner(file, this.args, { workspace: this.workspace, writable: false,
      input: this.input, output: this.output, error: this.error, signal: this.abort.signal,
      onInputWait: () => {
        if (!this.closed) { this.state = 'application-input'; this.onEvent({ type: 'ready', kind: 'application-input', symbols: [] }); }
      } });
    try {
      const result = await this.run;
      if (result.diagnostic) this.onEvent({ type: 'fault', text: result.diagnostic });
      return { halted: true, exit: result.status, suspended: false };
    } finally { await this.close(); }
  }
  line(text) {
    if (this.closed || this.state !== 'application-input' || typeof text !== 'string' || /[\r\n]/.test(text) || Buffer.byteLength(text) >= 4096)
      throw new Error('Script input must fit one requested line');
    this.state = 'running'; this.input.push(Buffer.from(text + '\n'));
  }
  eof() { this.input.push(null); }
  interrupt() { if (this.closed) return false; this.abort.abort('SIGINT'); return true; }
  evaluate() { throw new Error('Fresh execution has no REPL; use the interactive profile'); }
  resize() {}
  key() {}
  async close() {
    if (this.closing) return this.closing;
    this.closed = true; this.abort.abort();
    this.input?.destroy(); this.output?.destroy(); this.error?.destroy();
    this.closing = Promise.resolve(this.run).catch(() => {});
    return this.closing;
  }
}

// Production startup/storage policy, deliberately a text-host smoke run rather
// than a substitute canvas preview. The bundle is already packaged; no build,
// broad source copy, publishing or personal-home import occurs here.
export class PackagedExecution {
  constructor({ root, workspace, application, projectWorkspace, onEvent = () => {} }) {
    this.root = root; this.workspace = workspace; this.application = application;
    this.projectWorkspace = projectWorkspace; this.onEvent = onEvent; this.closed = false;
  }
  async boot() {
    this.workers = [];
    const load = name => import(pathToFileURL(resolve(this.root, name)).href);
    const [{ decodeAppBundle }, { createApplication }, { DisplayManager }, { TextDisplay }, { SolidColorDisplay }, { COG_LIBRARY }, { COG_IMAGES, imagePath }] =
      await Promise.all(['src/app/bundle.js', 'src/app/machine.js', 'src/display/manager.js', 'src/display/text.js',
        'src/display/solid-color.js', 'src/cog/kernel.js', 'src/cog/images.js'].map(load));
    const bytes = await diskBridge(this.projectWorkspace).read(this.application.bundle);
    const app = await decodeAppBundle(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
    if (app.entry !== this.application.entry) throw new Error('Configured entry does not match the packaged bundle');
    const manager = new DisplayManager();
    manager.registerType(1, options => new SolidColorDisplay(options));
    manager.registerType(2, options => new TextDisplay({ ...options, window: new EventTarget() }));
    manager.reset({ 3: 2, 7: 1 }); this.page = { width: 640, height: 300 }; manager.layout(this.page);
    this.text = manager.display(3);
    const print = this.text.print.bind(this.text);
    this.text.print = text => { print(text); this.onEvent({ type: 'output', text }); };
    this.text.input = () => new Promise(accept => {
      this.accept = accept;
      this.onEvent({ type: 'ready', kind: 'application-input', symbols: [] });
    });
    this.done = new Promise(resolve => { this.finish = resolve; });
    this.host = createApplication({ app, text: this.text, page: this.page,
      library: [...COG_LIBRARY.map(name => ['/' + name, readFileSync(resolve(this.root, name), 'utf8')]),
        ...COG_IMAGES.map(name => [imagePath(name), readFileSync(resolve(this.root, name), 'utf8')])],
      runtime: new Uint8Array(readFileSync(resolve(this.root, 'assets/wasm/wdos-runtime.wasm'))),
      compiler: new Uint8Array(readFileSync(resolve(this.root, 'assets/wasm/wdos-compiler.wasm'))),
      onFault: message => { this.onEvent({ type: 'fault', text: message }); this.finish(1); },
      spawn: () => {
        const worker = new Worker(new URL('./node-worker.mjs', import.meta.url), { workerData: { root: this.root }, resourceLimits: { maxOldGenerationSizeMb: 256 } });
        this.workers.push(worker);
        return { post: message => worker.postMessage(message), listen: handler => {
          worker.on('message', handler); worker.on('error', error => handler({ type: 'fault', message: error.message }));
        }, terminate: () => void worker.terminate() };
      },
    });
    this.timer = setInterval(() => {
      try {
        if (this.host.machine.status === 'running') this.host.machine.tick();
        else this.finish(this.host.machine.exitCode ?? 0);
      } catch (error) { this.onEvent({ type: 'fault', text: error.message }); this.finish(1); }
    }, 16);
    this.deadline = setTimeout(() => { this.onEvent({ type: 'fault', text: 'Packaged text run exceeded 30 seconds' }); this.finish(124); }, 30000);
    return this;
  }
  async runFile(file) {
    if (resolve(file) !== resolve(this.workspace, this.application.entry)) throw new Error('Only the configured packaged entry may run');
    const exit = await this.done;
    await this.close();
    return { halted: true, exit, suspended: false };
  }
  line(text) {
    if (!this.accept || typeof text !== 'string' || /[\r\n]/.test(text) || Buffer.byteLength(text) >= 4096) throw new Error('Application is not requesting a valid input line');
    const accept = this.accept; this.accept = null; accept(text);
  }
  interrupt() { if (this.closed) return false; this.finish(130); return true; }
  evaluate() { throw new Error('Packaged execution has no REPL or debugger'); }
  resize() {}
  key() {}
  async close() {
    if (this.closing) return this.closing;
    this.closed = true; clearInterval(this.timer); clearTimeout(this.deadline);
    this.finish?.(130); this.host?.dispose();
    this.closing = Promise.all((this.workers ?? []).map(worker => worker.terminate())).then(() => {});
    return this.closing;
  }
}
