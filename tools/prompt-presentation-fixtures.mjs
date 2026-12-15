/** Actual cell/worker harness, deliberately separate from transcript projection. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TextDisplay } from '../src/display/text.js';
import { DisplayManager } from '../src/display/manager.js';
import { SolidColorDisplay } from '../src/display/solid-color.js';
import { rgba } from '../src/display/color.js';
import { createCogKernel, COG_LIBRARY } from '../src/cog/kernel.js';
import { createReplWorkerKernel } from '../src/wasm/repl-worker-kernel.js';
import { createRoot } from '../src/fs/root.js';
import { seedRoot } from '../src/fs/seed.js';
import { Machine } from '../src/os/index.js';
import { spawnNodeWorker } from './repl-worker-node.mjs';
import { APP_CONFIG } from './app-config.mjs';
import { ATLAS, makeKeyboard, pageOf } from './paces-fixtures.mjs';

/** @param {boolean} compiled evaluator @param {{backdrop?: number[], home?: import('../src/fs/vfs.js').Provider, observe?: (message: any) => void}} [options] host */
export async function presentationPrompt(compiled, { backdrop, home, observe } = {}) {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
  text.layout(pageOf(640, 480));
  if (backdrop) {
    const manager = new DisplayManager();
    manager.registerType(1, options => new SolidColorDisplay(options));
    manager.registerType(2, () => text);
    manager.reset({ 3: 2, 7: 1 }); manager.layout(pageOf(640, 480));
    /** @type {SolidColorDisplay} */ (manager.display(7)).color = rgba(backdrop[0] ?? 0, backdrop[1] ?? 0, backdrop[2] ?? 0);
  }
  /** @type {Machine} */ let machine;
  const vfs = createRoot({ sink: bytes => machine.host.printCells(bytes), home });
  seedRoot(vfs, COG_LIBRARY.map(path => /** @type {const} */ ([`/${path}`, readFileSync(path, 'utf8')])));
  /** @type {import('../src/wasm/repl-worker-kernel.js').WorkerPort[]} */ const ports = [];
  const kernel = compiled ? createReplWorkerKernel({
    runtime: new Uint8Array(readFileSync('assets/wasm/wdos-runtime.wasm')),
    compiler: new Uint8Array(readFileSync('assets/wasm/wdos-compiler.wasm')),
    config: APP_CONFIG, init: null,
    spawn: () => {
      const port = spawnNodeWorker(); ports.push(port);
      return { post: m => port.post(m), terminate: () => port.terminate(),
        listen: handler => port.listen(m => { observe?.(m); handler(m); }) };
    },
  }) : createCogKernel({ config: APP_CONFIG, init: null, readLib: path => readFileSync(path, 'utf8') });
  machine = new Machine({ terminal: text, kernel, vfs });
  machine.boot();
  const rows = () => Array.from({ length: text.rows }, (_, row) =>
    Array.from({ length: text.cols }, (_, col) => text.cell(col, row)).join('').trimEnd());
  /** @param {() => boolean} [done] finish predicate */
  const settle = async (done = () => text.inputActive && text.typing === '') => {
    let stable = 0;
    for (let start = Date.now(); Date.now() - start < 10000;) {
      machine.tick();
      await new Promise(resolve => setTimeout(resolve, 5));
      if (done()) { if (++stable === 12) return; } else stable = 0;
    }
    assert.fail(`presentation did not settle:\n${rows().join('\n')}`);
  };
  await settle();
  /** @param {string} value exact editable line */
  const fill = value => { for (const key of value) { keyboard.key(key); keyboard.release(key); } };
  /** @param {string} line submitted line @param {boolean} [wait] settle afterwards */
  const type = async (line, wait = true) => {
    fill(line); keyboard.key('Enter'); keyboard.release('Enter');
    await Promise.resolve(); machine.tick();
    if (wait) await settle(); else await new Promise(resolve => setTimeout(resolve, 50));
  };
  /** @param {string} word exact occurrence @param {number} [occurrence] zero-based match */
  const cell = (word, occurrence = 0) => {
    for (let row = 0; row < text.rows; row++) {
      let from = 0;
      for (;;) {
        const column = /** @type {string} */ (rows()[row]).indexOf(word, from);
        if (column < 0) break;
        if (occurrence-- === 0) return { column, row, ...text.getCellColor(column, row) };
        from = column + word.length;
      }
    }
    assert.fail(`missing ${word}:\n${rows().join('\n')}`);
  };
  return { text, machine, vfs, keyboard, rows, fill, type, settle, cell,
    close() { machine.host.closeFiles(); text.consoleInput.dispose(); for (const p of ports) p.terminate(); } };
}
