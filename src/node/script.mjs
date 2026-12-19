import { readFileSync } from 'node:fs';
import { dirname, resolve, basename, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { createRoot } from '../fs/root.js';
import { Machine } from '../os/index.js';
import { createReplWorkerKernel } from '../wasm/repl-worker-kernel.js';
import { SEED_FILES } from '../cog/programs.js';
import { COG_LIBRARY } from '../cog/kernel.js';
import { COG_SOUNDS, soundPath } from '../cog/sounds.js';
import { COG_IMAGES, imagePath } from '../cog/images.js';
import { COG_UTILITIES, utilityPath } from '../cog/utilities.js';
import { COG_GAMES, gamePath } from '../cog/games.js';
import { readAppConfig } from '../config.js';
import { diskBridge, inside, MAX_BYTES, ScopedHostProvider } from './disk.mjs';
import { StreamProvider } from './stdio.mjs';
import { TemporaryMemory } from './memory.mjs';
import { ConsoleProvider, DEVICES } from '../fs/providers/console.js';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const quoted = (/** @type {string} */ text) => '"' + Array.from(text, (c) => {
  const code = /** @type {number} */ (c.codePointAt(0));
  return c === '"' || c === '\\' ? '\\' + c : code < 32 ? '\\x' + code.toString(16) + ';' : c;
}).join('') + '"';

/** @param {string} file @param {string[]} args
 * @param {{writable?:boolean, timeout?:number, maxOutput?:number,
  * workspace?:string, input?:import('node:stream').Readable, output?:import('node:stream').Writable,
  * error?:import('node:stream').Writable, signal?:AbortSignal, onInputWait?:()=>void}} [options] */
export async function runScript(file, args, {
  writable = false, timeout = 30000, maxOutput = MAX_BYTES,
   workspace: sourceRoot, input = process.stdin, output = process.stdout, error = process.stderr, signal, onInputWait,
} = {}) {
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('wdos requires Node.js 24 or later');
  file = resolve(file);
  // For a directory, mount that directory itself and run /home (init selected by run-file).
  const parent = dirname(file);
  const probe = diskBridge(parent);
  const info = await probe.stat(basename(file));
  const workspace = sourceRoot ? resolve(sourceRoot) : info.kind === 'dir' ? file : parent;
  if (!inside(workspace, file)) throw new Error('Script entry is outside its selected source root');
  const suffix = relative(workspace, file).split(sep).join('/');
  const entry = '/home' + (suffix ? '/' + suffix : '');
  const script = new TextEncoder().encode('(' + [entry, ...args].map(quoted).join(' ') + ')');
  if (script.length > 65536) throw new Error('script arguments exceed 64 KiB');
  let bytes = 0;
  /** @type {{failure:{cause:Error,status:number}|null}} */ const state = { failure: null };
  /** @type {Worker[]} */ const workers = [];
  /** @type {Machine|null} */ let machine = null;
  /** @type {ReturnType<typeof setInterval>|undefined} */ let timer;
  /** @type {ReturnType<typeof setTimeout>|undefined} */ let deadline;
  /** @type {(status:number|null)=>void} */ let finish = () => {};
  /** @type {Promise<number|null>} */
  const done = new Promise((resolve) => { finish = resolve; });
  const fail = (/** @type {unknown} */ cause, status = 1) => {
    if (state.failure) return;
    state.failure = { cause: cause instanceof Error ? cause : new Error(String(cause)), status };
    finish(status);
  };
  const account = (/** @type {number} */ count) => {
    if (bytes + count > maxOutput) {
      const cause = new Error(`combined output exceeds ${maxOutput} bytes`);
      fail(cause, 125);
      throw cause;
    }
    bytes += count;
  };
  const providers = [
    new StreamProvider({ input, failed: fail, onInputWait }),
    new StreamProvider({ output, account, failed: fail }),
    new StreamProvider({ output: error, account, failed: fail }),
  ];
  const abort = () => fail(new Error('script cancelled'), signal?.reason === 'SIGTERM' ? 143 : 130);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    if (signal?.aborted) abort();
    const vfs = createRoot({
      home: new ScopedHostProvider(diskBridge(workspace, { writable })),
      seed: [...SEED_FILES, ...COG_LIBRARY.map((name) => /** @type {const} */ (['/' + name, readFileSync(resolve(root, name), 'utf8')])),
        ...COG_SOUNDS.map((name) => /** @type {const} */ ([soundPath(name), readFileSync(resolve(root, name), 'utf8')])),
        ...COG_IMAGES.map((name) => /** @type {const} */ ([imagePath(name), readFileSync(resolve(root, name), 'utf8')])),
        ...COG_UTILITIES.map((name) => /** @type {const} */ ([utilityPath(name), readFileSync(resolve(root, name), 'utf8')])),
        ...COG_GAMES.map((name) => /** @type {const} */ ([gamePath(name), readFileSync(resolve(root, name), 'utf8')]))],
    });
    vfs.remount('/tmp', new TemporaryMemory());
    vfs.remount('/dev', new ConsoleProvider({ names: [...DEVICES, 'hash', 'inflate', 'stdin', 'stdout', 'stderr'] }));
    ['/dev/stdin', '/dev/stdout', '/dev/stderr'].forEach((name, i) => vfs.mount(name, /** @type {StreamProvider} */ (providers[i])));
    // No text display, native keys or synthetic geometry. Explicit console output
    // and controls are unsupported, not interpreted as standard output.
    const terminal = { print() { fail(new Error('console output is unavailable in batch mode')); }, clear() {} };
    const kernel = createReplWorkerKernel({
      runtime: new Uint8Array(readFileSync(resolve(root, 'assets/wasm/wdos-runtime.wasm'))),
      compiler: new Uint8Array(readFileSync(resolve(root, 'assets/wasm/wdos-compiler.wasm'))),
      config: readAppConfig(JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))),
      script, init: null, interactive: false, onFault: (message) => fail(new Error(message)),
      spawn: () => {
        const worker = new Worker(new URL('./worker.mjs', import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: 256 } });
        workers.push(worker);
        return {
          post: (message) => worker.postMessage(message),
          listen: (handler) => {
            worker.on('message', handler);
            worker.on('error', (cause) => fail(cause));
            worker.on('exit', (code) => { if (code && machine?.status === 'running' && !machine.host.halted && !state.failure) fail(new Error(`worker stopped (${code})`)); });
          },
          terminate: () => void worker.terminate(),
        };
      },
    });
    machine = new Machine({ terminal, kernel, vfs });
    machine.boot();
    deadline = setTimeout(() => fail(new Error(`script exceeded ${timeout} ms deadline`), 124), timeout);
    timer = setInterval(() => {
      try {
        if (machine?.status === 'running') machine.tick();
        else finish(machine?.exitCode ?? 1);
      } catch (cause) { fail(cause); }
    }, 4);
    const status = await done;
    if (state.failure) return { status: state.failure.status, diagnostic: state.failure.cause.message };
    return { status: status !== null && Number.isInteger(status) && status >= 0 && status <= 255 ? status : 1 };
  } finally {
    clearInterval(timer);
    clearTimeout(deadline);
    signal?.removeEventListener('abort', abort);
    providers.forEach((provider) => provider.dispose());
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
}
