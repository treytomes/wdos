// Only the unchanged compiled worker runs here. The actual Host, VFS view,
// renderer, frame clock and input owner run in the webview.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { diskBridge } from './runtime.mjs';
import { readToolchain } from './toolchain.mjs';
import wire from './preview-wire.js';

export class PreviewVM {
  constructor({ root, source, mode = 'development', script, send }) {
    if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Preview VM requires Node.js 24+');
    this.root = root; this.source = source; this.mode = mode; this.script = script; this.send = send;
    this.runtime = new Uint8Array(readFileSync(resolve(root, 'assets/wasm/wdos-runtime.wasm')));
    this.compiler = new Uint8Array(readFileSync(resolve(root, 'assets/wasm/wdos-compiler.wasm')));
    this.generation = 0; this.worker = null; this.pending = 0; this.reads = 0;
  }
  async stop() {
    this.abort?.abort();
    const worker = this.worker; this.worker = null;
    if (worker) await worker.terminate();
  }
  async start(message) {
    if (!Number.isSafeInteger(message.generation) || message.generation <= this.generation) throw new Error('Stale preview generation');
    await this.stop();
    this.generation = message.generation; this.abort = new AbortController();
    this.control = new Int32Array(new SharedArrayBuffer(16));
    this.data = new Uint8Array(new SharedArrayBuffer(4096));
    this.keys = new Int32Array(new SharedArrayBuffer(40));
    this.clock = new BigInt64Array(new SharedArrayBuffer(8));
    const worker = this.worker = new Worker(new URL('./node-worker.mjs', import.meta.url), {
      workerData: { root: this.root }, resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    const generation = this.generation;
    worker.on('online', () => {
      if (this.worker === worker) this.send({ type: 'service', generation, online: true });
    });
    worker.on('message', body => {
      if (this.worker === worker) this.send({ type: 'vm', generation, body });
    });
    worker.on('error', error => {
      if (this.worker === worker) this.send({ type: 'vm', generation, body: { type: 'fault', message: error.message } });
    });
    worker.on('exit', status => {
      if (this.worker === worker) {
        this.worker = null;
        this.send({ type: 'vm', generation, body: { type: 'fault', message: 'Preview worker exited unexpectedly (status ' + status + ')' } });
      }
    });
    worker.postMessage({ type: 'start', runtime: this.runtime, compiler: this.compiler,
      control: this.control, data: this.data, keys: this.keys, clock: this.clock,
      room: 3840, init: this.mode === 'development' ? '/etc/preview-entry.lisp' : null, interactive: this.mode === 'development',
      homeSource: this.mode === 'development' ? 'read-only preview source' : 'preview memory',
      script: this.mode === 'production' ? this.script : undefined });
    this.send({ type: 'service', generation, created: true });
  }
  sync(message) {
    if (message.generation !== this.generation || !this.worker) return;
    if (!Array.isArray(message.keys) || message.keys.length !== 10 || message.keys.some(n => !Number.isInteger(n) || n < -2147483648 || n > 2147483647) ||
      typeof message.clock !== 'string' || !/^\d{1,18}$/.test(message.clock)) throw new Error('Invalid preview clock/keys');
    message.keys.forEach((n, i) => Atomics.store(this.keys, i, n));
    Atomics.store(this.clock, 0, BigInt(message.clock));
  }
  wake(message) {
    if (message.generation !== this.generation || !this.worker) return;
    if (!Number.isInteger(message.answer) || message.answer < -2147483648 || message.answer > 2147483647 ||
      ![0, 1, 2].includes(message.identity) || !(message.data instanceof Uint8Array) || message.data.length > 4096)
      throw new Error('Invalid preview reply');
    this.data.set(message.data);
    Atomics.store(this.control, 3, message.identity);
    Atomics.store(this.control, 1, message.answer);
    Atomics.store(this.control, 0, 1); Atomics.notify(this.control, 0);
  }
  interrupt(message) {
    if (message.generation === this.generation && this.worker) Atomics.store(this.control, 2, 1);
  }
  async fs(message) {
    const generation = this.generation;
    if (this.mode !== 'development' || message.generation !== generation || typeof message.path !== 'string' ||
      message.path.length > 4096 || !['read', 'stat', 'list', 'listing'].includes(message.operation) || !Number.isSafeInteger(message.id))
      throw new Error('Preview filesystem request refused');
    if (this.pending >= 16 || message.operation === 'read' && this.reads >= 2) throw new Error('Preview filesystem queue is full');
    this.pending++; if (message.operation === 'read') this.reads++;
    const signal = this.abort?.signal;
    try {
      const bridge = diskBridge(this.source); // Always read-only; no writer API.
      if (message.operation === 'listing') {
        try {
          const pages = []; let count = 0;
          for await (const page of bridge.listPages(message.path)) {
            count += page.length;
            if (count > 4096) throw new Error('Preview listing limit');
            pages.push(page);
          }
          for (const packet of wire.listingPackets(generation, message.id, pages)) {
            if (generation !== this.generation || signal?.aborted) return;
            this.send(packet);
          }
        } catch (error) {
          if (generation === this.generation && !signal?.aborted)
            this.send({ type: 'fs-result', generation, id: message.id, error: 'Listing refused',
              kind: error.code === 'ENOTDIR' ? 'not-a-directory' : error.code === 'ENOENT' ? 'not-found' : 'invalid' });
        }
        return;
      }
      const result = message.operation === 'read' ? await bridge.read(message.path, { signal })
        : await bridge[message.operation](message.path);
      if (Array.isArray(result) && result.length > 4096) throw new Error('Preview directory exceeds 4096 entries');
      if (generation === this.generation && !signal?.aborted)
        this.send({ type: 'fs-result', generation, id: message.id, result });
    } finally { this.pending--; if (message.operation === 'read') this.reads--; }
  }
  async handle(message) {
    if (!message || typeof message !== 'object') throw new Error('Invalid preview message');
    switch (message.type) {
      case 'start': return this.start(message);
      case 'sync': return this.sync(message);
      case 'wake': return this.wake(message);
      case 'interrupt': return this.interrupt(message);
      case 'stop': if (message.generation === this.generation) return this.stop(); return;
      case 'fs': return this.fs(message);
      default: throw new Error('Unsupported preview message');
    }
  }
}

async function main() {
  const options = new Map(), args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 2) {
    if (!['--runtime-root', '--source-root', '--mode', '--project-root', '--bundle', '--entry'].includes(args[i]) || args[i + 1] === undefined)
      throw new Error('Invalid preview server option');
    options.set(args[i], args[i + 1]);
  }
  const root = resolve(options.get('--runtime-root'));
  const mode = options.get('--mode');
  if (!['development', 'production'].includes(mode)) throw new Error('Invalid preview mode');
  let bundle, script;
  if (mode === 'production') {
    const bytes = await diskBridge(resolve(options.get('--project-root'))).read(options.get('--bundle'));
    bundle = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    const { decodeAppBundle } = await import(pathToFileURL(resolve(root, 'src/app/bundle.js')).href);
    const app = await decodeAppBundle(bundle);
    if (app.entry !== options.get('--entry')) throw new Error('Packaged entry does not match configuration');
    script = app.script;
  }
  let closed = false;
  const send = message => {
    if (closed) return;
    const text = wire.packet(message) + '\n';
    if (process.stdout.writableLength + Buffer.byteLength(text) > wire.LIMIT * 2) {
      closed = true; vm.stop(); process.stdin.destroy(); process.exitCode = 1; return;
    }
    process.stdout.write(text);
  };
  const vm = new PreviewVM({ root, source: resolve(options.get('--source-root')), mode, script, send });
  send({ type: 'hello', mode, bundle, toolchain: readToolchain(root) });
  let buffer = '', starts = Promise.resolve();
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', text => {
    buffer += text;
    if (Buffer.byteLength(buffer) > wire.LIMIT) { vm.stop(); process.exit(1); }
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      try {
        const message = wire.decode(JSON.parse(line));
        const run = () => vm.handle(message).catch(error => send(message.type === 'fs'
          ? { type: 'fs-result', generation: message.generation, id: message.id, error: error.message }
          : { type: 'vm', generation: message.generation, body: { type: 'fault', message: error.message } }));
        if (message.type === 'start') starts = starts.then(run);
        else starts.then(run);
      } catch (error) { send({ type: 'error', message: error.message }); }
    }
  });
  const close = () => { closed = true; vm.stop().finally(() => process.exit(0)); };
  process.stdin.on('end', close); process.on('SIGTERM', close);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
