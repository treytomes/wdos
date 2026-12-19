import { createRoot } from '../fs/root.js';
import { OPEN } from '../fs/status.js';
import { ConsoleProvider, DEVICES } from '../fs/providers/console.js';
import { ConsoleAliasProvider } from '../fs/providers/console-alias.js';
import { SEED_FILES } from '../cog/programs.js';
import { createConsole } from '../os/console.js';
import { createReplWorkerKernel } from '../wasm/repl-worker-kernel.js';
import { readAppConfig } from '../config.js';

/** A fresh graphical script host: no REPL, native bridge, personal init or store.
 * @param {{app:import('./bundle.js').DecodedApp,
 * library:ReadonlyArray<readonly [string,string]>,
 * runtime:Uint8Array<ArrayBuffer>,compiler:Uint8Array<ArrayBuffer>,
 * text:import('../display/text.js').TextDisplay,
 * page:Pick<import('../display/page.js').PageLike,'width'|'height'>,
 * spawn?:()=>import('../wasm/repl-worker-kernel.js').WorkerPort,
 * transport?:import('../wasm/repl-worker-kernel.js').ReplWorkerKernelOptions['transport'],
 * toasts?:import('../display/toasts.js').ToastDisplay|null,
 * onFault?:(message:string)=>void}} options */
export function createApplication(options) {
  const files = createRoot({ seed: [...SEED_FILES, ...options.library],
    toasts:()=>options.toasts?.backend()??null });
  const directories = new Set(['/app']);
  for (const [path] of options.app.files) {
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) directories.add('/app/' + parts.slice(0, i).join('/'));
  }
  for (const path of directories) {
    const status = files.mkdir(path);
    if (typeof status !== 'number' || status < 0) throw new Error(`Application directory refused: ${path}`);
  }
  for (const [path, bytes] of options.app.files) {
    const fd = files.open('/app/' + path, OPEN.write | OPEN.create | OPEN.truncate);
    if (typeof fd !== 'number' || fd < 0) throw new Error(`Application file refused: ${path}`);
    try {
      if (files.write(fd, bytes) !== bytes.length) throw new Error(`Application write refused: ${path}`);
    } finally { files.close(fd); }
  }
  files.remount('/dev', new ConsoleProvider({ names: [...DEVICES, 'snd', 'hash', 'inflate', 'clipboard', 'toast', 'stdin', 'stdout', 'stderr'] }));
  for (const [name, mode] of [['stdin', OPEN.read], ['stdout', OPEN.write], ['stderr', OPEN.write]]) {
    files.mount('/dev/' + name, new ConsoleAliasProvider(/** @type {number} */ (mode)));
  }
  /** @type {Set<import('../wasm/repl-worker-kernel.js').WorkerPort>} */
  const ports = new Set();
  const spawn = () => {
    const source = options.spawn?.() ?? (() => {
      const worker = new Worker(new URL('../wasm/repl-worker.js', import.meta.url), { type: 'module' });
      return {
        post: (/** @type {unknown} */ message) => worker.postMessage(message),
        listen: (/** @type {(message:any)=>void} */ handler) => {
          worker.onmessage = e => handler(e.data);
          worker.onerror = e => { e.preventDefault(); handler({ type: 'fault', message: e.message }); };
        },
        terminate: () => worker.terminate(),
      };
    })();
    const port = { post: (/** @type {unknown} */ message) => source.post(message),
      listen: (/** @type {(message:any)=>void} */ handler) => source.listen(handler),
      terminate: () => { ports.delete(port); source.terminate(); } };
    ports.add(port); return port;
  };
  const kernel = createReplWorkerKernel({ runtime: options.runtime, compiler: options.compiler,
    config: readAppConfig(options.app), init: null, interactive: false,
    script: options.app.script, spawn, onFault: options.onFault, transport: options.transport });
  const console = createConsole({ text: options.text, page: options.page, kernel, vfs: files });
  return { ...console, files, dispose() {
    for (const port of ports) port.terminate();
    console.machine.host.closeFiles();
    options.text.consoleInput.dispose();
  } };
}
