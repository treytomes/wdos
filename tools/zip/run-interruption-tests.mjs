/** Standard ZIP compiled debugger continue/abort during a suspended binary file read. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { zipSeed } from './library.mjs';
import { resolve, dirname, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRoot } from '../../src/fs/root.js';
import { Machine } from '../../src/os/index.js';
import { MemoryProvider } from '../../src/fs/providers/memory.js';
import { createReplWorkerKernel } from '../../src/wasm/repl-worker-kernel.js';
import { spawnNodeWorker } from '../repl-worker-node.mjs';
import { APP_CONFIG } from '../app-config.mjs';
import { TextDisplay } from '../../src/display/text.js';
import * as fixtures from '../paces-fixtures.mjs';
const PROJECT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const WDOS = PROJECT;
const fixture = /** @type {{valid:Array<{name:string,archive:string,expected:string}>}} */ (JSON.parse(readFileSync(resolve(PROJECT, 'tools/zip/payload-fixtures.json'), 'utf8')))
   .valid.find(item => item.name === 'owned-chunks');
assert.ok(fixture);
const source = Buffer.from(fixture.archive, 'base64'), expected = Buffer.from(fixture.expected, 'base64');
for (const action of ['continue', 'abort']) {
  class Paused extends MemoryProvider {
    /** @type {Map<number,string>} */ paths = new Map();
    paused = false;
    release = () => {};
    open(/** @type {string} */ path, flags=1) { const fd = super.open(path, flags); if (fd >= 0) this.paths.set(fd, path); return fd; }
    close(/** @type {number} */ fd) { const result = super.close(fd); this.paths.delete(fd); return result; }
    // @ts-expect-error synthetic pending read broadens MemoryProvider's synchronous signature
    read(/** @type {number} */ fd, /** @type {Uint8Array} */ buffer) {
      if (!this.paused && this.paths.get(fd) === '/input.zip') {
        const check = super.open('/result/data.bin', 1);
        if (check >= 0) {
          super.close(check);
          this.paused = true;
          return new Promise(resolveRead => { this.release = () => resolveRead(super.read(fd, buffer)); });
        }
      }
      return super.read(fd, buffer);
    }
  }
  const home = new Paused();
  let output = '';
  /** @type {((line:string|null)=>void)|null} */ let input = null;
  /** @type {Machine} */ let machine;
  const keyboard = fixtures.makeKeyboard();
  const terminal = new TextDisplay({ atlas: fixtures.ATLAS, window: keyboard.window });
  terminal.layout(fixtures.pageOf(640, 240));
  const print = terminal.print.bind(terminal);
  terminal.print = text => { output += text; return print(text); };
  terminal.input = () => new Promise(resolveLine => { input = resolveLine; });
  const vfs = createRoot({ home, seed:zipSeed(WDOS), sink: bytes => machine.host.printCells(bytes) });
  const put = (/** @type {string} */ path, /** @type {Uint8Array} */ bytes) => {
    const parts = path.split('/').filter(Boolean).slice(0, -1);
    for (let n = 1; n <= parts.length; n++) vfs.mkdir('/' + parts.slice(0, n).join('/'));
    const fd = /** @type {number} */ (vfs.open(path, 14));
    assert.ok(fd >= 0);
    assert.equal(vfs.write(fd, bytes), bytes.length);
    vfs.close(fd);
  };
  put('/home/input.zip', source);
  /** @type {import('../../src/wasm/repl-worker-kernel.js').WorkerPort[]} */ const ports = [];
  const kernel = createReplWorkerKernel({
    runtime: new Uint8Array(readFileSync(resolve(WDOS, 'assets/wasm/wdos-runtime.wasm'))),
    compiler: new Uint8Array(readFileSync(resolve(WDOS, 'assets/wasm/wdos-compiler.wasm'))),
    config: APP_CONFIG, init: null, interactive: true,
    spawn() { const port = spawnNodeWorker(); ports.push(port); return port; },
  });
  machine = new Machine({ terminal, vfs, kernel });
  machine.boot();
  const advance = async (/** @type {()=>boolean} */ done) => {
    for (const start = Date.now(); !done() && Date.now() - start < 10000;) {
      machine.tick();
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    assert.ok(done(), output);
  };
  const send = async (/** @type {string} */ line) => {
    assert.ok(input, output);
    const resolveLine = input;
    input = null;
    resolveLine(line);
    await Promise.resolve();
    await Promise.resolve();
  };
  try {
    await advance(() => input !== null);
    await send("(require 'zip)");
    await advance(() => input !== null);
    await send('(parameterize ((unzip-progress #f)) (begin (unzip "/home/input.zip" "/home/result") (display "EXTRACT-DONE")))');
    await advance(() => home.paused);
    const interruptedAt = performance.now();
    assert.ok(machine.interrupt());
    await advance(() => input !== null && output.includes('restarts:'));
    const debuggerMilliseconds = Math.round(performance.now() - interruptedAt);
    const marker = await vfs.open('/home/result/.wdos-unzip-incomplete', 1);
    assert.ok(marker >= 0);
    await vfs.close(marker);
    const resumedAt = performance.now();
    await send(action);
    if (action === 'continue') {
      home.release();
      await advance(() => input !== null && output.includes('EXTRACT-DONE'));
      assert.equal(await vfs.open('/home/result/.wdos-unzip-incomplete', 1), -2);
      const fd = await vfs.open('/home/result/data.bin', 1), data = new Uint8Array(expected.length + 1);
      assert.equal(await vfs.read(fd, data), expected.length);
      assert.deepEqual(data.subarray(0, expected.length), Uint8Array.from(expected));
      await vfs.close(fd);
    } else {
      await advance(() => input !== null);
      assert.ok(!output.includes('EXTRACT-DONE'), output);
      const fd = await vfs.open('/home/result/.wdos-unzip-incomplete', 1);
      assert.ok(fd >= 0);
      await vfs.close(fd);
      home.release();
      for (let n = 0; n < 10; n++) { machine.tick(); await new Promise(resolve => setTimeout(resolve, 1)); }
    }
    assert.equal(home.openHandles, 0, 'all extraction ports close');
    console.log(`Compiled ${action}: ${action === 'continue' ? 'byte-exact completion with no duplicate writes' : 'partial marker retained, ports closed'} passed`);
    console.log('ZIP_INTERRUPT_METRICS ' + JSON.stringify({
      action, debuggerMilliseconds, finishMilliseconds: Math.round(performance.now() - resumedAt),
      scenario: 'synthetically paused binary read with live extraction ports; not a native UI measurement',
    }));
  } finally {
    home.release();
    await Promise.all(ports.map(port => port.terminate()));
  }
}
