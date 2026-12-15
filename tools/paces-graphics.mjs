/** F2: borrowed layers, program text, protected console and evaluator parity. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DisplayManager } from '../src/display/manager.js';
import { SolidColorDisplay } from '../src/display/solid-color.js';
import { TextDisplay } from '../src/display/text.js';
import { rgba, color as palette } from '../src/display/color.js';
import { createDisplaySystem, DEFAULT_STACK } from '../src/display/index.js';
import { Host, Machine, Memory, SYSCALL, ABI_VERSION } from '../src/os/index.js';
import { OPEN, STATUS } from '../src/fs/status.js';
import { MemoryProvider } from '../src/fs/providers/memory.js';
import { environmentSource } from '../src/os/user-config.js';
import { createRoot } from '../src/fs/root.js';
import { seedRoot } from '../src/fs/seed.js';
import { encodeFiles, FILE_KIND } from '../src/os/image-files.js';
import { createCogKernel } from '../src/cog/kernel.js';
import { createReplWorkerKernel } from '../src/wasm/repl-worker-kernel.js';
import { spawnNodeWorker } from './repl-worker-node.mjs';
import { APP_CONFIG } from './app-config.mjs';
import { ATLAS, check, group, makeKeyboard, makeContext, makeCanvas, makeWindow, makeDocument, pageOf, report } from './paces-fixtures.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
/** @returns {{ manager: DisplayManager, text: TextDisplay, keyboard: ReturnType<typeof makeKeyboard> }} stack */
function stack() {
  const keyboard = makeKeyboard();
  const manager = new DisplayManager();
  manager.registerType(1, (options) => new SolidColorDisplay(options));
  manager.registerType(2, (options) => new TextDisplay({ ...options, atlas: ATLAS, window: keyboard.window }));
  manager.reset({ 3: 2, 7: 1 });
  manager.layout(pageOf(640, 480));
  return { manager, text: /** @type {TextDisplay} */ (manager.display(3)), keyboard };
}
/** @param {Host} host host @param {number} op operation @param {number} target slot/ID @param {number} [value] value @returns {{ status: number, packet: Uint8Array, view: DataView }} reply */
function request(host, op, target, value = 0) {
  const packet = new Uint8Array(16);
  const view = new DataView(packet.buffer);
  view.setUint32(0, target, true);
  view.setUint32(4, value, true);
  view.setFloat64(8, value, true);
  host.memory.writeBytes(256, packet);
  const status = host.syscall(SYSCALL.graphics, op, 256, 16);
  packet.set(host.memory.readBytes(256, 16));
  return { status, packet, view };
}
group('graphics layers');
await check('text transport: literal cells, style, tabs, clipping, scrolling, resize and atomic batches', () => {
  const { manager, text } = stack();
  const host = new Host({ memory: new Memory(), terminal: text });
  request(host, 2, 0, 2);
  const layer = /** @type {TextDisplay} */ (manager.display(0));
  const id = request(host, 0, 0).view.getUint32(4, true);
  const state = [text.column, text.row, text.color, text.selectedBackgroundColor, text.inverse, text.history, text.consoleInput.mode];
  /** @param {number} op drawing operation @param {Uint8Array} bytes payload @param {number} [target] ID @returns {Uint8Array} packet */
  const packet = (op, bytes, target = id) => {
    const out = new Uint8Array(8 + bytes.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, target, true); view.setUint32(4, op, true); out.set(bytes, 8);
    return out;
  };
  /** @param {Uint8Array} bytes packet @param {number} [op] syscall op @returns {number} status */
  const call = (bytes, op = 12) => {
    host.memory.writeBytes(256, bytes);
    const status = host.syscall(31, op, 256, bytes.length);
    bytes.set(host.memory.readBytes(256, bytes.length));
    return status;
  };
  const selected = packet(5, new Uint8Array([10, 20, 30, 255, 40, 50, 60, 0]));
  assert.equal(call(selected, 13), 0);
  const inverse = packet(7, new Uint8Array([1, 0, 0, 0]));
  assert.equal(call(inverse, 13), 0);
  const raw = new Uint8Array(24);
  new DataView(raw.buffer).setUint32(8, 9, true);
  assert.equal(call(packet(19, raw), 13), 0);
  assert.equal(layer.cell(0, 0), ' ');
  const query = packet(18, new Uint8Array(16));
  assert.equal(call(query), 24);
  assert.equal(query[12], 9);
  assert.deepEqual(layer.getCellColor(0, 0), { fg: rgba(10, 20, 30), bg: rgba(40, 50, 60, 0) });
  const run = new Uint8Array(23);
  new DataView(run.buffer).setInt32(4, 1, true);
  run.set([65, 9, 66], 20);
  assert.equal(call(packet(17, run), 13), 0);
  assert.equal(host.syscall(31, 10, 0, 0), 0);
  assert.equal(layer.cell(0, 1), 'A');
  assert.equal(layer.cell(8, 1), 'B');
  assert.deepEqual(layer.getCellColor(0, 1), { fg: palette.black, bg: rgba(10, 20, 30) });
  raw[8] = 88;
  const good = packet(19, raw);
  const bad = packet(19, raw, 0xffffffff);
  const batch = new Uint8Array(good.length + bad.length + 8);
  const view = new DataView(batch.buffer);
  view.setUint32(0, good.length, true); batch.set(good, 4);
  view.setUint32(4 + good.length, bad.length, true); batch.set(bad, 8 + good.length);
  assert.equal(call(batch, 14), STATUS.invalid);
  assert.equal(layer.cell(0, 0), '\t');
  assert.equal(call(batch.slice(0, good.length + 6), 14), STATUS.invalid);
  assert.equal(layer.cell(0, 0), '\t', 'a truncated envelope refuses its valid prefix');
  const slot = /** @type {import('../src/display/manager.js').Slot} */ (manager._slots[0]);
  slot.display = text;
  assert.equal(call(packet(0, new Uint8Array(0))), STATUS.invalid, 'aliases to the console object are protected');
  assert.equal(request(host, 0, 0).status, STATUS.invalid);
  slot.display = layer;
  run[22] = 10;
  assert.equal(call(packet(17, run)), STATUS.invalid);
  assert.equal(layer.cell(8, 1), 'B');
  assert.equal(call(packet(16, new Uint8Array([1, 0, 0, 0]))), 0);
  assert.equal(layer.cell(8, 0), 'B');
  const region = new Uint8Array(16);
  const rv = new DataView(region.buffer);
  rv.setInt32(0, -2147483648, true); rv.setUint32(8, 2147483647, true); rv.setUint32(12, 2147483647, true);
  assert.equal(call(packet(15, region)), 0);
  assert.equal(layer.cell(8, 0), 'B', 'fully offscreen huge region is bounded');
  for (const [width, height] of [[0, 0], [16, 12], [640, 480]]) {
    manager.layout(pageOf(/** @type {number} */ (width), /** @type {number} */ (height)));
    const size = packet(1, new Uint8Array(8));
    assert.equal(call(size), 16);
    assert.equal(new DataView(size.buffer).getUint32(8, true), layer.cols);
    assert.equal(new DataView(size.buffer).getUint32(12, true), layer.rows);
  }
  assert.equal(layer.consoleInput.target, null);
  assert.deepEqual([text.column, text.row, text.color, text.selectedBackgroundColor, text.inverse, text.history, text.consoleInput.mode], state);
  manager.setMode(0, 0); manager.setMode(0, 2);
  assert.equal(call(packet(0, new Uint8Array(0))), STATUS.invalid);
  assert.equal(call(packet(0, new Uint8Array(0), request(host, 0, 7).view.getUint32(4, true))), STATUS.invalid);
  assert.equal(call(packet(19, raw), 13), 0);
  assert.equal(host.syscall(31, 10, 0, 0), STATUS.invalid);
  assert.equal(host.syscall(31, 10, 0, 0), 0, 'first refused deferred text batch is consumed once');
  host.closeFiles();
});
await check('ABI 26, raw console protection, bounds and non-reused attachment IDs', () => {
  assert.equal(ABI_VERSION, 26);
  assert.equal(SYSCALL.graphics, 31);
  const { manager, text } = stack();
  const host = new Host({ memory: new Memory(), terminal: text });
  const console = manager.display(3);
  assert.equal(request(host, 1, 3).view.getUint32(4, true), 2);
  for (const op of [0, 2, 3, 4, 5, 6, -1, 7]) assert.equal(request(host, op, 3, 1).status, STATUS.invalid);
  assert.equal(manager.display(3), console);
  assert.equal(console.alpha, 1);
  for (const index of [8, 0xffffffff]) assert.equal(request(host, 0, index).status, STATUS.invalid);
  assert.equal(request(host, 2, 0, 1).status, 0);
  const original = manager.display(0);
  const id = request(host, 0, 0).view.getUint32(4, true);
  assert.equal(request(host, 0, 0).view.getUint32(4, true), id);
  manager.setMode(0, 0);
  manager.setMode(0, 1);
  assert.equal(manager.display(0), original, 'same reserved JS object is reactivated');
  assert.equal(request(host, 3, id).status, STATUS.invalid);
  assert.ok(request(host, 0, 0).view.getUint32(4, true) > id);
  for (const [address, length] of [[-1, 16], [0.5, 16], [0, 15], [host.memory.byteLength - 15, 16]]) {
    assert.equal(host.syscall(31, 0, address, length), STATUS.invalid);
  }
  host.closeFiles();
});
await check('whole-batch validation refuses stale, wrong-kind and invalid-alpha envelopes without a prefix', () => {
  const { manager, text } = stack();
  const host = new Host({ memory: new Memory(), terminal: text });
  request(host, 2, 0, 1);
  const id = request(host, 0, 0).view.getUint32(4, true);
  const batch = new Uint8Array(40);
  const view = new DataView(batch.buffer);
  for (const at of [0, 20]) { view.setUint32(at, 4, true); view.setUint32(at + 4, id, true); }
  view.setFloat64(12, 0.25, true);
  for (const bad of [NaN, Infinity, -1, 1.1]) {
    view.setFloat64(32, bad, true);
    host.memory.writeBytes(256, batch);
    assert.equal(host.syscall(31, 9, 256, 40), STATUS.invalid);
    assert.equal(manager.display(0).alpha, 1);
  }
  view.setFloat64(32, 0.5, true);
  host.memory.writeBytes(256, batch);
  assert.equal(host.syscall(31, 9, 256, 40), 0);
  assert.equal(manager.display(0).alpha, 0.5);
  assert.equal(request(host, 5, request(host, 0, 1).view.getUint32(4, true)).status, STATUS.invalid);
  host.closeFiles();
});
await check('line readability suppresses only front-layer presentation, preserving alpha/content through raw mode', async () => {
  const { manager, text } = stack();
  manager.setMode(0, 1).alpha = 0.375;
  const front = /** @type {SolidColorDisplay} */ (manager.display(0));
  const selected = front.color;
  let draws = 0;
  front.render = () => { draws += 1; };
  const input = text.input();
  const context = makeContext();
  manager.render(context, pageOf(640, 480));
  assert.equal(draws, 0, 'front solid layer is suppressed');
  assert.equal(front.alpha, 0.375);
  assert.equal(front.color, selected);
  text.cancelInput();
  await input;
  text.consoleInput.setMode('raw');
  const normal = makeContext();
  manager.render(normal, pageOf(640, 480));
  assert.equal(draws, 1);
  assert.equal(front.alpha, 0.375);
  assert.equal(front.color, selected);
  text.consoleInput.reset();
});
await check('deferred packets own bytes, preserve first errors and flush before a future frame', () => {
  const { manager, text } = stack();
  const host = new Host({ memory: new Memory(), terminal: text });
  request(host, 2, 0, 1);
  const id = request(host, 0, 0).view.getUint32(4, true);
  const packet = new Uint8Array(20);
  const view = new DataView(packet.buffer);
  view.setUint32(0, 4, true);
  view.setUint32(4, id, true);
  view.setFloat64(12, 0.25, true);
  host.memory.writeBytes(256, packet);
  assert.equal(host.syscall(31, 8, 256, 20), 0);
  host.memory.writeBytes(256, new Uint8Array(20));
  assert.equal(manager.display(0).alpha, 1);
  assert.equal(host.syscall(SYSCALL.wait_frame), STATUS.pending);
  assert.equal(manager.display(0).alpha, 0.25);
  view.setFloat64(12, NaN, true);
  host.memory.writeBytes(256, packet);
  assert.equal(host.syscall(31, 8, 256, 20), 0);
  assert.equal(host.syscall(31, 10, 0, 0), STATUS.invalid);
  assert.equal(host.syscall(31, 10, 0, 0), 0);
  host.closeFiles();
});
await check('successful image application discards program reserves, refused application preserves handles and console', async () => {
  const { manager, text } = stack();
  const host = new Host({ memory: new Memory(), terminal: text, vfs: createRoot() });
  request(host, 2, 0, 1);
  const id = request(host, 0, 0).view.getUint32(4, true);
  const old = manager.display(0);
  old.alpha = 0.25;
  text.print('console survives');
  const denied = encodeFiles([{ path: '/etc/forbidden', kind: FILE_KIND.file, data: new Uint8Array([1]) }]);
  assert.equal(await host.imageApply(denied), STATUS.readOnly);
  assert.equal(request(host, 3, id).status, 16);
  assert.equal(manager.display(0), old);
  assert.equal(await host.imageApply(encodeFiles([])), STATUS.ok);
  assert.equal(manager.display(3), text);
  assert.equal(text.cell(0, 0), 'c');
  assert.equal(request(host, 3, id).status, STATUS.invalid);
  request(host, 2, 0, 1);
  assert.notEqual(manager.display(0), old);
  assert.equal(manager.display(0).alpha, 1);
  assert.ok(request(host, 0, 0).view.getUint32(4, true) > id);
  host.closeFiles();
});
await check('backdrop exists in the normal stack, and reboot resets it without editing console layer 3', () => {
  assert.deepEqual(DEFAULT_STACK, { 3: 2, 7: 1 });
  const system = createDisplaySystem({ atlas: ATLAS, canvas: makeCanvas(), window: makeWindow(), document: makeDocument() });
  try {
    const text = /** @type {TextDisplay} */ (system.manager.display(3));
    const backdrop = /** @type {SolidColorDisplay} */ (system.manager.display(7));
    assert.equal(backdrop.mode, 1);
    backdrop.color = rgba(200, 220, 240);
    backdrop.alpha = 0.5;
    const host = new Host({ memory: new Memory(), terminal: text });
    host.syscall(SYSCALL.reboot);
    assert.equal(system.manager.display(3), text);
    const fresh = /** @type {SolidColorDisplay} */ (system.manager.display(7));
    assert.deepEqual(fresh.color, palette.black);
    assert.equal(fresh.alpha, 1);
    const next = new Host({ memory: new Memory(), terminal: text });
    assert.deepEqual([...request(next, 7, 0).packet.subarray(8, 12)], [0, 0, 0, 255]);
    next.closeFiles();
  } finally { system.dispose(); }
});
await check('backdrop restore preserves current solid color/alpha, invalidates handles and resets non-solid mode', async () => {
  const { manager, text } = stack();
  const host = new Host({ memory: new Memory(), terminal: text, vfs: createRoot() });
  const backdrop = /** @type {SolidColorDisplay} */ (manager.display(7));
  backdrop.color = rgba(200, 160, 120, 128);
  backdrop.alpha = 0.25;
  const id = request(host, 0, 7).view.getUint32(4, true);
  const color = backdrop.color;
  const denied = encodeFiles([{ path: '/etc/no', kind: FILE_KIND.file, data: new Uint8Array([1]) }]);
  assert.equal(await host.imageApply(denied), STATUS.readOnly);
  assert.equal(request(host, 3, id).status, 16);
  assert.equal(manager.display(7), backdrop);
  assert.equal(await host.imageApply(encodeFiles([])), 0);
  let fresh = /** @type {SolidColorDisplay} */ (manager.display(7));
  assert.deepEqual(fresh.color, color);
  assert.equal(fresh.alpha, 0.25);
  assert.notEqual(fresh, backdrop);
  assert.equal(request(host, 3, id).status, STATUS.invalid);
  assert.ok(request(host, 0, 7).view.getUint32(4, true) > id);
  manager.setMode(7, 2).alpha = 0.5;
  assert.equal(host.syscall(31, 11, 0, 0), 0);
  fresh = /** @type {SolidColorDisplay} */ (manager.display(7));
  assert.equal(fresh.mode, 1);
  assert.deepEqual(fresh.color, palette.black);
  assert.equal(fresh.alpha, 1);
  assert.equal(manager.display(3), text);
  host.closeFiles();
});
await check('backdrop contrast queries are cached, alpha-composited and allocate no handles', () => {
  const { manager, text } = stack();
  const host = new Host({ memory: new Memory(), terminal: text });
  const backdrop = /** @type {SolidColorDisplay} */ (manager.display(7));
  backdrop.color = rgba(200, 160, 120, 128);
  backdrop.alpha = 0.5;
  const cached = manager.focusedBackdropColor();
  assert.equal(manager.focusedBackdropColor(), cached);
  for (let i = 0; i < 3; i += 1) {
    const reply = request(host, 7, 0);
    assert.equal(reply.status, 16);
    assert.deepEqual([...reply.packet.subarray(8, 12)], [50, 40, 30, 255]);
  }
  assert.equal(request(host, 0, 7).view.getUint32(4, true), 1, 'contrast does not allocate a graphics ID');
  assert.equal(request(host, 7, 3).status, STATUS.invalid);
  backdrop.alpha = 0;
  assert.deepEqual([...request(host, 7, 0).packet.subarray(8, 12)], [0, 0, 0, 255]);
  manager.setMode(7, 0);
  assert.deepEqual([...request(host, 7, 0).packet.subarray(8, 12)], [0, 0, 0, 255]);
  manager.setMode(7, 2);
  assert.deepEqual([...request(host, 7, 0).packet.subarray(8, 12)], [0, 0, 0, 255]);
  const missing = new DisplayManager({ layerCount: 4 });
  missing.registerType(2, (options) => new TextDisplay({ ...options, atlas: ATLAS }));
  missing.setMode(3, 2);
  const small = new Host({ memory: new Memory(), terminal: /** @type {TextDisplay} */ (missing.display(3)) });
  assert.deepEqual([...request(small, 7, 0).packet.subarray(8, 12)], [0, 0, 0, 255]);
  const absent = new Host({ memory: new Memory(), terminal: { print() {}, clear() {} } });
  assert.equal(request(absent, 7, 0).status, STATUS.invalid, 'missing bridge capability is not invented');
  host.closeFiles(); small.closeFiles(); absent.closeFiles();
});
await check('backdrop focus suppresses other program layers over fresh black without changing content/style/history', async () => {
  const { manager, text } = stack();
  /** @type {number[]} */ const drawn = [];
  for (const index of [0, 1, 2, 4, 5, 6, 7]) {
    const layer = manager.setMode(index, 1);
    layer.alpha = 0.5;
    layer.render = () => { drawn.push(index); };
  }
  text.color = rgba(10, 20, 30);
  text.backgroundColor = rgba(80, 90, 100, 128);
  text.inverse = true;
  const input = text.input();
  const state = [text.color, text.selectedBackgroundColor, text.inverse, text.column, text.row, text.history];
  const context = makeContext();
  context.globalAlpha = 0.1;
  context.globalCompositeOperation = 'copy';
  manager.render(context, pageOf(640, 480, 2));
  assert.deepEqual(drawn, [7]);
  assert.deepEqual(context.fills[0], ['#000000', 0, 0, 640, 480]);
  assert.deepEqual(context.transforms[0], [2, 0, 0, 2, 0, 0]);
  assert.deepEqual([text.color, text.selectedBackgroundColor, text.inverse, text.column, text.row, text.history], state);
  for (const index of [0, 1, 2, 4, 5, 6, 7]) assert.equal(manager.display(index).alpha, 0.5);
  const nonSolid = manager.setMode(7, 2);
  nonSolid.render = () => { drawn.push(7); };
  drawn.length = 0;
  const fallback = makeContext();
  manager.render(fallback, pageOf(640, 480));
  assert.deepEqual(drawn, []);
  assert.deepEqual(fallback.fills[0], ['#000000', 0, 0, 640, 480]);
  text.cancelInput(); await input;
  text.consoleInput.setMode('raw');
  manager.render(makeContext(), pageOf(640, 480));
  assert.deepEqual(drawn, [7, 6, 5, 4, 2, 1, 0]);
  text.consoleInput.reset();
});
await check('backdrop setters affect transparent cells, not opaque cells or selected console state', () => {
  const { manager, text } = stack();
  const host = new Host({ memory: new Memory(), terminal: text });
  const backdrop = /** @type {SolidColorDisplay} */ (manager.display(7));
  text.setCell(0, 0, 32);
  text.setCell(1, 0, 32);
  text.setCellColor(0, 0, palette.white, palette.clear);
  text.setCellColor(1, 0, palette.white, rgba(70, 80, 90));
  text.color = rgba(12, 34, 56);
  text.backgroundColor = rgba(100, 110, 120);
  text.inverse = true;
  const selected = [text.color, text.selectedBackgroundColor, text.inverse, text.column, text.row, text.history];
  const cells = [text.getCellColor(0, 0), text.getCellColor(1, 0)];
  /** @returns {number[][]} two points away from glyph/cursor ink, composited by actual fillRect calls */
  const sample = () => {
    const ctx = makeContext();
    const points = [[1, 1], [9, 1]];
    const pixels = [[0, 0, 0], [0, 0, 0]];
    ctx.fillRect = (x, y, width, height) => {
      const css = String(ctx.fillStyle);
      const channels = css === '#000000' ? [0, 0, 0, 1] : css.match(/[0-9.]+/gu)?.map(Number);
      assert.ok(channels && channels.length === 4);
      const alpha = /** @type {number} */ (channels[3]) * ctx.globalAlpha;
      points.forEach(([px, py], index) => {
        if (/** @type {number} */ (px) < x || /** @type {number} */ (px) >= x + width ||
            /** @type {number} */ (py) < y || /** @type {number} */ (py) >= y + height) return;
        pixels[index] = /** @type {number[]} */ (pixels[index]).map((prior, i) => prior * (1 - alpha) + /** @type {number} */ (channels[i]) * alpha);
      });
    };
    manager.render(ctx, pageOf(640, 480));
    return pixels.map((pixel) => pixel.map(Math.round));
  };
  backdrop.color = rgba(20, 30, 40);
  assert.deepEqual(sample(), [[20, 30, 40], [70, 80, 90]]);
  const id = request(host, 0, 7).view.getUint32(4, true);
  const packet = new Uint8Array(16);
  new DataView(packet.buffer).setUint32(0, id, true);
  packet.set([200, 210, 220, 255], 8);
  host.memory.writeBytes(256, packet);
  assert.equal(host.syscall(31, 6, 256, 16), 0);
  assert.deepEqual(sample(), [[200, 210, 220], [70, 80, 90]]);
  assert.deepEqual([text.getCellColor(0, 0), text.getCellColor(1, 0)], cells);
  assert.deepEqual([text.color, text.selectedBackgroundColor, text.inverse, text.column, text.row, text.history], selected);
  assert.equal(text.cell(0, 0), ' ');
  assert.equal(text.cell(1, 0), ' ');
  host.closeFiles();
});

/** @param {boolean} compiled evaluator
 * @param {{ homeSource?: string, homeInit?: string }} [options] actual boot integration
 * @returns {Promise<{ vfs: import('../src/fs/vfs.js').Vfs, manager: DisplayManager, text: TextDisplay, machine: Machine, posts: any[], type: (line: string) => Promise<void>, wait: () => Promise<void>, key: (key: string) => void, stop: () => void }>} prompt */
async function prompt(compiled, options = {}) {
  const { manager, text, keyboard } = stack();
  /** @type {any[]} */ const posts = [];
  /** @type {import('../src/wasm/repl-worker-kernel.js').WorkerPort[]} */ const ports = [];
  const kernel = compiled ? createReplWorkerKernel({
    config: APP_CONFIG, init: options.homeInit === undefined ? null : '/etc/init.lisp', homeSource: options.homeSource,
    runtime: new Uint8Array(readFileSync(join(ROOT, 'assets/wasm/wdos-runtime.wasm'))),
    compiler: new Uint8Array(readFileSync(join(ROOT, 'assets/wasm/wdos-compiler.wasm'))),
    spawn: () => {
      const port = spawnNodeWorker();
      ports.push(port);
      return { ...port, listen(handler) { port.listen((message) => { posts.push(message); handler(message); }); } };
    },
  }) : createCogKernel({ config: APP_CONFIG, init: options.homeInit === undefined ? null : '/etc/init.lisp', homeSource: options.homeSource,
    readLib: (path) => readFileSync(join(ROOT, path), 'utf8') });
  const vfs = createRoot();
  seedRoot(vfs, [
    ['/usr/examples/console-backdrop-init.lisp', readFileSync(join(ROOT, 'docs/examples/console-backdrop-init.lisp'), 'utf8')],
    ['/lib/documentation.lisp', readFileSync(join(ROOT, 'lib/documentation.lisp'), 'utf8')],
  ]);
  if (options.homeInit !== undefined) seedRoot(vfs, [
    ['/home/init.lisp', options.homeInit],
    ['/etc/environment.lisp', environmentSource({ 'tab-width': 8 })],
  ]);
  const machine = new Machine({ terminal: text, kernel, vfs });
  machine.boot();
  const wait = async () => {
    for (const start = Date.now(); Date.now() - start < 15000;) {
      if (machine.status !== 'running') return;
      machine.tick();
      await new Promise((resolve) => setTimeout(resolve, 2));
      if (text.consoleInput.line !== null) return;
    }
    throw new Error('prompt did not return');
  };
  await wait();
  return { vfs, manager, text, machine, posts, wait, key(key) { keyboard.key(key); keyboard.release(key); },
    stop() { for (const port of ports) port.terminate(); if (!machine.host.halted) machine.host.syscall(SYSCALL.exit, 0); }, async type(line) {
    for (const key of line) { keyboard.key(key); keyboard.release(key); }
    keyboard.key('Enter'); keyboard.release('Enter');
    await Promise.resolve();
    await wait();
  } };
}
/** @param {TextDisplay} text console @returns {string} printed text */
function output(text) {
  return Array.from({ length: text.rows }, (_, row) => Array.from({ length: text.cols }, (_, col) => text.cell(col, row)).join('').trimEnd()).join('\n');
}
for (const compiled of [false, true]) {
  await check(`${compiled ? 'compiled' : 'reference'}: public text wrappers draw literal cells and clipped positioned text without console state changes`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'text)");
      const layer = /** @type {TextDisplay} */ (p.manager.display(0));
      const history = p.text.history.slice();
      const source = `(let ((d (display-layer 0)) (position (console-position)) (colors (console-colors)) (mode (console-input-mode)))
        (hash-table-set! *env* 'tab-width 4)
        (set-display-colors! d (color 12 34 56) (color 70 80 90 0))
        (set-display-inverse! d #t)
        (display-write-at! d -2 1 "XYA\\tB")
        (set-display-cell! d 0 0 9)
        (set-display-cell! d 1 0 255 color:red)
        (set-display-cell! d 2 0 0 color:blue (color 1 2 3 0))
        (display-write-at! d 0 2 "Z" color:green color:blue)
        (console-flush)
        (list (equal? position (console-position))
              (let ((now (console-colors))) (and (color=? (car colors) (car now)) (color=? (cadr colors) (cadr now))))
              (eq? mode (console-input-mode))
              (display-inverse? d) (equal? (display-dimensions d) (console-size))
              (color=? (cadr (display-cell d 0 0)) (color 12 34 56))
              (color=? (caddr (display-cell d 0 0)) (color 70 80 90 0))))`.replaceAll('\n', ' ');
      await p.type(source);
      assert.match(output(p.text), /(?:^|\n)\(#t #t #t #t #t #t #t\)\n/u);
      assert.deepEqual(p.text.history, [...history, source]);
      assert.equal(layer.cell(0, 0), '\t');
      assert.equal(layer.cell(1, 0).charCodeAt(0), 255);
      assert.equal(layer.cell(2, 0).charCodeAt(0), 0);
      assert.equal(layer.cell(0, 1), 'A');
      assert.equal(layer.cell(3, 1), ' ');
      assert.equal(layer.cell(4, 1), 'B', 'tabs use the VM tab-width at absolute cell stops');
      assert.deepEqual(layer.getCellColor(0, 0), { fg: rgba(12, 34, 56), bg: rgba(70, 80, 90, 0) });
      assert.deepEqual(layer.getCellColor(0, 1), { fg: palette.black, bg: rgba(12, 34, 56) });
      assert.deepEqual(layer.getCellColor(0, 2), { fg: palette.blue, bg: palette.green });
      assert.deepEqual(layer.getCellColor(1, 0), { fg: palette.red, bg: rgba(70, 80, 90, 0) });
      assert.deepEqual(layer.getCellColor(2, 0), { fg: palette.blue, bg: rgba(1, 2, 3, 0) });
      assert.deepEqual(layer.history, []);
      assert.equal(layer.consoleInput.target, null);
      await p.type('(if (every (lambda (name) (not (eq? #f (documentation name)))) \'(display-dimensions display-colors set-display-colors! display-inverse? set-display-inverse! display-write-at! display-cell set-display-cell! display-clear! display-clear-region! display-scroll!)) \'documented \'missing)');
      assert.match(output(p.text), /(?:^|\n)documented\n/u);
      const stable = [layer.cell(0, 1), layer.getCellColor(0, 1), layer.alpha];
      let renders = 0;
      const render = layer.render.bind(layer);
      layer.render = (...args) => { renders += 1; render(...args); };
      p.manager.render(makeContext(), pageOf(640, 480));
      assert.equal(renders, 0, 'prompt line focus suppresses program text presentation');
      assert.deepEqual([layer.cell(0, 1), layer.getCellColor(0, 1), layer.alpha], stable);
      p.text.cancelInput();
      p.text.consoleInput.setMode('raw');
      p.manager.render(makeContext(), pageOf(640, 480));
      assert.equal(renders, 1);
      assert.deepEqual([layer.cell(0, 1), layer.getCellColor(0, 1), layer.alpha], stable);
      p.text.consoleInput.reset();
    } finally { p.stop(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: public text wrappers reject arities, types, malformed invisible suffixes and invalid handles`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'text)");
      await p.type('(define td (display-layer 0))');
      const bad = [
        '(display-dimensions)', '(display-dimensions td 0)', '(display-colors)', '(display-colors td 0)',
        '(display-inverse?)', '(display-inverse? td 0)', '(display-clear!)', '(display-clear! td 0)',
        '(display-cell td 0)', '(display-cell td 0 0 0)', '(set-display-cell! td 0 0)',
        '(set-display-cell! td 0 0 0 color:red color:black color:white)',
        '(display-write-at! td 0 0)', '(display-write-at! td 0 0 "" color:red color:black color:white)',
        '(display-scroll! td)', '(display-scroll! td 0 1)',
        '(display-clear-region! td 0 0 1)', '(display-clear-region! td 0 0 1 1 1)',
        '(set-display-colors! td color:red)', '(set-display-colors! td color:red color:black 0)',
        '(set-display-inverse! td)', '(set-display-inverse! td #t 0)',
        '(set-display-inverse! td 1)', '(set-display-colors! td "red" color:black)',
        '(set-display-cell! td 0 0 256)', '(set-display-cell! td 0 0 -1)', '(set-display-cell! td 0 0 1.0)',
        '(set-display-cell! td 0 0 #\\A)', '(set-display-cell! td 0 0 0 "red")',
        '(display-write-at! td 0 0 "X" color:red #f)', '(display-write-at! td 0 0 #f)',
        '(display-write-at! td 2147483647 0 (string #\\X #\\newline))',
        '(display-write-at! td 0 -1 (string #\\X #\\return))',
        '(display-cell td 0.0 0)', '(display-cell td 2147483648 0)',
        '(display-clear-region! td 0 0 -1 1)', '(display-clear-region! td 0 0 1 1.0)',
        '(display-scroll! td -2147483649)', '(display-scroll! td 1/2)',
        '(display-layer 3)', '(display-dimensions #f)', '(display-dimensions (display-layer 7))',
        '(display-dimensions (display-layer 1))',
        '(let () (define-record-type <display> (fake id) fake? (id fake-id)) (display-dimensions (fake 1)))',
        '(begin (set-display-cell! (display-layer 7) 0 0 88) (console-flush))',
        '(begin (display-clear! (display-layer 1)) (console-flush))',
      ];
      const layer = /** @type {TextDisplay} */ (p.manager.display(0));
      layer.setCell(0, 0, 75);
      for (let i = 0; i < bad.length; i += 8) {
        const guards = bad.slice(i, i + 8).map((call) => `(guard (e (#t #t)) (begin ${call} (console-flush) #f))`).join(' ');
        await p.type(`(if (and ${guards}) 'validated 'failed)`);
        assert.match(output(p.text), /(?:^|\n)validated\n/u);
        assert.equal(layer.cell(0, 0), 'K', 'validation cannot draw a prefix');
      }
      await p.type('(let ((cell (display-cell td 0 0)) (colors (display-colors td))) (list (color? (cadr cell)) (color? (caddr cell)) (color? (car colors)) (color? (cadr colors)) (display-cell td -1 0)))');
      assert.match(output(p.text), /(?:^|\n)\(#t #t #t #t #f\)\n/u);
      await p.type('(let ((d td)) (display-write-at! d -2147483648 0 "ABC") (display-write-at! d 2147483647 0 "") (display-clear-region! d -2147483648 0 2147483647 2147483647) (set-display-cell! d 2147483647 -2147483648 255) (console-flush) (car (display-cell d 0 0)))');
      assert.match(output(p.text), /(?:^|\n)75\n/u);
      await p.type('(let ((old td)) (set-display-mode! 0 \'off) (set-display-mode! 0 \'text) (guard (e (#t \'stale)) (display-cell old 0 0)))');
      assert.match(output(p.text), /(?:^|\n)stale\n/u);
      assert.doesNotMatch(output(p.text), /(?:^|\n)error:/u);
    } finally { p.stop(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: public text query barriers, atomic failures, bounded batching and images`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'text)");
      const layer = /** @type {TextDisplay} */ (p.manager.display(0));
      await p.type('(let ((d (display-layer 0))) (set-display-cell! d 0 0 65) (car (display-cell d 0 0)))');
      assert.match(output(p.text), /(?:^|\n)65\n/u);
      await p.type('(let ((old (display-layer 0))) (set-display-mode! 0 \'off) (set-display-mode! 0 \'text) (guard (e (#t \'atomic)) (begin (set-display-cell! (display-layer 0) 0 0 88) (set-display-cell! old 0 0 89) (console-flush))))');
      assert.match(output(p.text), /(?:^|\n)atomic\n/u);
      assert.equal(layer.cell(0, 0), 'A');
      await p.type('(begin (console-flush) \'consumed)');
      assert.match(output(p.text), /(?:^|\n)consumed\n/u);
      const start = p.posts.length;
      await p.type('(let ((d (display-layer 0))) (do ((i 0 (+ i 1))) ((= i 100)) (set-display-cell! d 0 0 66)) (console-flush))');
      assert.equal(layer.cell(0, 0), 'B');
      if (compiled) assert.deepEqual(p.posts.slice(start).filter((m) => m.type === 'graphics-text-batch').map((m) => m.bytes.length), [2988, 612]);
      let draws = 0;
      const draw = layer.setConsoleCell.bind(layer);
      layer.setConsoleCell = (...args) => { draws += 1; draw(...args); };
      await p.type('(let ((d (display-layer 0))) (display-write-at! d 1 0 "C") (wait-frame) (car (display-cell d 1 0)))');
      assert.match(output(p.text), /(?:^|\n)67\n/u);
      assert.equal(draws, 1, 'frame replay never repeats delivered text');
      if (compiled) {
        await p.type('(save "/home/ephemeral-text.image")');
        assert.match(output(p.text), /saved \/home\/ephemeral-text\.image/u);
        await p.type('(define live-text (display-layer 0))');
        await p.type('(guard (e (#t (error-object-message e))) (save "/home/refused-text.image"))');
        assert.match(output(p.text), /save: cannot save a graphics handle/u);
        await p.type('(restore "/home/ephemeral-text.image")');
        assert.equal(p.manager.display(0).mode, 0);
        assert.equal(p.manager.display(3), p.text);
      }
    } finally { p.stop(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: public positioned text bounds chunks and huge tabs before effects`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'text)");
      p.manager.layout(pageOf(10400, 480));
      await Promise.resolve();
      await p.wait();
      await p.type('(let ((d (display-layer 0))) (display-write-at! d 0 0 (make-string 1400 #\\X)) (console-flush))');
      const layer = /** @type {TextDisplay} */ (p.manager.display(0));
      assert.equal(layer.cols, 1300);
      assert.equal(layer.cell(0, 0), 'X', output(p.text));
      assert.equal(layer.cell(1023, 0), 'X', output(p.text));
      assert.equal(layer.cell(1299, 0), 'X', output(p.text));
      if (compiled) assert.ok(p.posts.filter((m) => m.type === 'graphics-text-batch').every((m) => m.bytes.length <= 3000));
      await p.type('(let ((d (display-layer 0))) (guard (e (#t \'suffix)) (display-write-at! d 0 0 (string-append (make-string 2000 #\\Y) (string #\\newline)))))');
      assert.match(output(p.text), /(?:^|\n)suffix\n/u);
      assert.equal(layer.cell(0, 0), 'X');
      assert.equal(layer.cell(1299, 0), 'X');
      await p.type('(begin (hash-table-set! *env* \'tab-width 9007199254740991) (display-write-at! (display-layer 0) -2147483648 1 "\\tZ") (console-flush))');
      assert.equal(layer.cell(0, 1), ' ');
      assert.equal(layer.cell(1299, 1), ' ');
      assert.doesNotMatch(output(p.text), /(?:^|\n)error:/u);
    } finally { p.stop(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: public text clear, signed scrolling, Unicode fallback and live resize bounds`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'text)");
      const layer = /** @type {TextDisplay} */ (p.manager.display(0));
      await p.type('(let ((d (display-layer 0))) (display-write-at! d 0 1 (string (integer->char 955))) (display-scroll! d 1) (console-flush))');
      assert.equal(layer.cell(0, 0), '?');
      await p.type('(let ((d (display-layer 0))) (display-scroll! d -1) (display-clear-region! d -1 0 2 1) (console-flush))');
      assert.equal(layer.cell(0, 0), ' ');
      assert.equal(layer.cell(0, 1), '?');
      layer.setCell(10, 10, 72);
      for (const [width, height] of [[0, 0], [16, 12], [640, 480]]) {
        p.text.cancelInput();
        await Promise.resolve();
        p.manager.layout(pageOf(/** @type {number} */ (width), /** @type {number} */ (height)));
        // Query directly through the same graphics bridge while tiny geometry
        // cannot present a readable prompt; the library calls this operation.
        const id = request(p.machine.host, 0, 0).view.getUint32(4, true);
        const packet = new Uint8Array(16);
        const view = new DataView(packet.buffer);
        view.setUint32(0, id, true); view.setUint32(4, 1, true);
        p.machine.host.memory.writeBytes(256, packet);
        assert.equal(p.machine.host.syscall(31, 12, 256, 16), 16);
        packet.set(p.machine.host.memory.readBytes(256, 16));
        assert.deepEqual([view.getUint32(8, true), view.getUint32(12, true)], [layer.cols, layer.rows]);
        if (width === 16) {
          const clear = new Uint8Array(8);
          const cv = new DataView(clear.buffer);
          cv.setUint32(0, id, true);
          p.machine.host.memory.writeBytes(256, clear);
          assert.equal(p.machine.host.syscall(31, 12, 256, 8), 0);
        }
      }
      assert.equal(layer.cell(10, 10), 'H', 'clear on a tiny grid preserves hidden backing cells');
      await p.wait();
      await p.type('(begin (console-clear!) (display-dimensions (display-layer 0)))');
      assert.match(output(p.text), /(?:^|\n)\(80 40\)\n/u);
      await p.type('(let ((d (display-layer 0))) (set-display-colors! d color:red (color 1 2 3 0)) (display-clear! d) (console-flush))');
      assert.equal(layer.cell(10, 10), ' ');
      assert.deepEqual(layer.getCellColor(0, 0), { fg: palette.red, bg: rgba(1, 2, 3, 0) });
      await p.type('(let ((d (display-layer 0))) (set-display-inverse! d #t) (display-scroll! d -2147483648) (console-flush))');
      assert.equal(layer.cell(0, 1), ' ');
      assert.deepEqual(layer.getCellColor(0, 1), { fg: palette.black, bg: palette.red });
    } finally { p.stop(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: text drawing bridge batches actual cells without console ownership`, async () => {
    const p = await prompt(compiled);
    try {
      const before = [p.text.color, p.text.selectedBackgroundColor, p.text.inverse, p.text.consoleInput.mode];
      await p.type("(set-display-mode! 0 'text)");
      await p.type('(let ((id (%display-id (display-layer 0)))) (%graphics-text-call id 5 #(12 34 56 255 0 0 0 0)) (%graphics-text-call id 7 #(1 0 0 0)) (%graphics-text-call id 17 #(0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 65 9 66)) (console-flush))');
      const layer = /** @type {TextDisplay} */ (p.manager.display(0));
      assert.equal(layer.cell(0, 1), 'A');
      assert.equal(layer.cell(8, 1), 'B');
      assert.deepEqual(layer.getCellColor(0, 1), { fg: palette.black, bg: rgba(12, 34, 56) });
      assert.equal(layer.consoleInput.target, null);
      await p.type('(let ((id (%display-id (display-layer 0)))) (do ((i 0 (+ i 1))) ((= i 100)) (%graphics-text-call id 19 #(0 0 0 0 0 0 0 0 9 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0))) (console-flush))');
      assert.equal(layer.cell(0, 0), '\t');
      assert.deepEqual(layer.getCellColor(0, 0), { fg: rgba(12, 34, 56), bg: palette.clear });
      if (compiled) {
        const batches = p.posts.filter((m) => m.type === 'graphics-text-batch' && m.bytes.length >= 500);
        assert.equal(batches.length, 2, '100 cells cost two bounded posts, not 100 round trips');
        assert.deepEqual(batches.map((m) => m.bytes.length), [2988, 612]);
      }
      await p.type('(let ((id (%display-id (display-layer 0)))) (%graphics-text-call id 18 #(0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0)))');
      assert.match(output(p.text), /#\(1 0 0 0 9 0 0 0 12 34 56 255 0 0 0 0\)/u);
      assert.deepEqual([p.text.color, p.text.selectedBackgroundColor, p.text.inverse, p.text.consoleInput.mode], before);
      assert.doesNotMatch(output(p.text), /error:/u);
      if (compiled) {
        await p.type('(save "/home/text.image")');
        assert.match(output(p.text), /saved \/home\/text\.image/u);
        await p.type('(define text-handle (display-layer 0))');
        await p.type('(guard (e (#t (error-object-message e))) (save "/home/no-text.image"))');
        assert.match(output(p.text), /save: cannot save a graphics handle/u);
        await p.type('(restore "/home/text.image")');
        assert.equal(p.manager.display(0).mode, 0);
      }
    } finally { p.stop(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: integrated home init boots Linux-style templates and backdrop with real metadata, warm mounts and images`, async () => {
    const source = '/native/東京';
    const init = `
(hash-table-set! *env* 'tab-width 4)
(set-display-mode! 7 'solid-color)
(set-display-color! (display-layer 7) (color 24 36 56))
(set-display-alpha! (display-layer 7) 1)
(set-console-colors! color:white color:transparent)
(set-prompt! (list (prompt-segment 'home-source color:green)
                  (prompt-segment ":" color:white)
                  (prompt-segment 'home-relative-directory color:blue)) "$ ")
(change-directory "/home")
(define init-source (%prompt-home-source))
`;
    for (let boot = 0; boot < 2; boot += 1) {
      const p = await prompt(compiled, { homeSource: source, homeInit: init });
      try {
        assert.equal(p.text.tabWidth, 4);
        assert.deepEqual(/** @type {SolidColorDisplay} */ (p.manager.display(7)).color, rgba(24, 36, 56));
        assert.equal(p.manager.display(7).alpha, 1);
        assert.deepEqual(p.text.color, palette.white);
        assert.deepEqual(p.text.selectedBackgroundColor, palette.clear);
        const expected = `(list->string (map integer->char '( ${Array.from(source, (c) => c.codePointAt(0)).join(' ')})))`;
        await p.type(`(string=? init-source ${expected})`);
        assert.match(output(p.text), /(?:^|\n)#t\n/u, 'actual native Unicode source was available inside init');
        await p.type('(change-directory "/tmp")');
        assert.ok(output(p.text).trimEnd().endsWith(':/tmp$'));
        if (compiled) await p.type('(save "/tmp/integrated.wdimg")');
        assert.ok(!output(p.text).includes('error:'), output(p.text));
        p.key('a');
        p.vfs.remount('/home', new MemoryProvider());
        seedRoot(p.vfs, [['/home/init.lisp', init]]);
        p.machine.kernel.requestHomeInit?.('obsolete');
        p.machine.kernel.requestHomeInit?.('fresh-folder');
        p.machine.tick();
        assert.equal(p.text.typing, 'a');
        p.key('Escape');
        await Promise.resolve();
        await p.wait();
        await p.type('(%prompt-home-source)');
        assert.match(output(p.text), /"fresh-folder"/u);
        assert.ok(output(p.text).trimEnd().endsWith('fresh-folder:~$'));
        await p.type('(list init-source (current-directory))');
        assert.match(output(p.text), /\("fresh-folder" "\/home"\)/u, 'new-home script sees new source and deliberately changes cwd');
        await p.type('(set-display-color! (display-layer 7) (color 60 70 80))');
        if (compiled) await p.type('(restore "/tmp/integrated.wdimg")');
        await p.type('(%prompt-home-source)');
        assert.match(output(p.text), /"fresh-folder"/u);
        assert.deepEqual(/** @type {SolidColorDisplay} */ (p.manager.display(7)).color, rgba(60, 70, 80));
        assert.deepEqual(p.text.color, palette.white);
        assert.deepEqual(p.text.selectedBackgroundColor, palette.clear);
        assert.ok(!output(p.text).includes('error:'), output(p.text));
        p.manager.layout(pageOf(0, 0));
        p.machine.tick();
        await new Promise((resolve) => setTimeout(resolve, 2));
        assert.equal(p.machine.status, 'running', 'zero CSS dimensions are valid');
        p.manager.layout(pageOf(16, 12));
        p.machine.tick();
        await new Promise((resolve) => setTimeout(resolve, 2));
        assert.equal(p.machine.status, 'running', 'tiny surfaces do not trap prompt rendering');
        p.manager.layout(pageOf(640, 480));
        await p.wait();
        await p.type('(reboot)');
        assert.equal(p.machine.host.rebooted, true, output(p.text));
      } finally { p.stop(); }
    }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: backdrop init recipe, canonical private contrast getter and save without opaque globals`, async () => {
    const p = await prompt(compiled);
    try {
      assert.equal(p.manager.display(7).mode, 1);
      await p.type('(load "/usr/examples/console-backdrop-init.lisp")');
      assert.deepEqual(/** @type {SolidColorDisplay} */ (p.manager.display(7)).color, rgba(24, 36, 56));
      assert.equal(p.manager.display(7).alpha, 1);
      assert.deepEqual(p.text.color, palette.white);
      assert.deepEqual(p.text.selectedBackgroundColor, palette.clear);
      await p.type('(color=? (display-color (display-layer 7)) (color 24 36 56))');
      assert.match(output(p.text), /(?:^|\n)#t\n/u);
      await p.type('(define display-color (lambda (x) #f))');
      await p.type('(list (color? (%console-backdrop-color)) (color=? (%console-backdrop-color) (color 24 36 56)))');
      assert.match(output(p.text), /\(#t #t\)/u);
      await p.type('(begin (set-display-color! (display-layer 7) (color 200 160 120 128)) (set-display-alpha! (display-layer 7) 1/2) (color=? (%console-backdrop-color) (color 50 40 30)))');
      assert.match(output(p.text), /(?:^|\n)#t\n/u);
      if (compiled) {
        await p.type('(save "/home/backdrop.image")');
        assert.match(output(p.text), /saved \/home\/backdrop\.image/u);
        await p.type('(begin (set-display-color! (display-layer 7) (color 100 80 60 64)) (set-display-alpha! (display-layer 7) 1/4) (console-flush))');
        const host = p.machine.host;
        const id = request(host, 0, 7).view.getUint32(4, true);
        await p.type('(restore "/home/backdrop.image")');
        assert.deepEqual(/** @type {SolidColorDisplay} */ (p.manager.display(7)).color, rgba(100, 80, 60, 64));
        assert.equal(p.manager.display(7).alpha, 0.25);
        assert.equal(request(host, 3, id).status, STATUS.invalid);
        await p.type("(set-display-mode! 7 'text)");
        await p.type('(color=? (%console-backdrop-color) color:black)');
        assert.match(output(p.text), /(?:^|\n)#t\n/u);
        await p.type('(restore "/home/backdrop.image")');
        assert.equal(p.manager.display(7).mode, 1);
        assert.deepEqual(/** @type {SolidColorDisplay} */ (p.manager.display(7)).color, palette.black);
        assert.equal(p.manager.display(7).alpha, 1);
      }
      assert.equal(p.manager.display(3), p.text);
    } finally { p.stop(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: require, layers, colors, alpha, guard errors and standard display`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(require 'display)");
      if (compiled) {
        await p.type('(save "/home/before-layers.image")');
        assert.doesNotMatch(output(p.text), /error:/u);
      }
      await p.type("(set-display-mode! 0 'solid-color)");
      await p.type('(define d (display-layer 0))');
      await p.type('(begin (set-display-alpha! d 1/4) (set-display-color! d (color 1 2 3 4)))');
      await p.type('(list (display? d) (display? #f) (display-mode 3) (display-mode 0) (display-alpha d) (color=? (display-color d) (color 1 2 3 4)))');
      assert.match(output(p.text), /\(#t #f text solid-color 0\.25 #t\)/u);
      assert.equal(p.manager.display(0).alpha, 0.25);
      await p.type('(begin (display "unchanged") (if #f #f))');
      assert.match(output(p.text), /unchanged\[\/\]>/u);
      await p.type("(begin (set-display-mode! 0 'off) (set-display-mode! 0 'solid-color))");
      await p.type("(guard (e (#t 'stale)) (display-alpha d))");
      assert.match(output(p.text), /(?:^|\n)stale\n/u);
      for (const bad of ["(display-layer 3)", "(set-display-mode! 3 'off)", "(set-display-mode! 1 'pixel)", '(display-layer 1.0)', '(set-display-alpha! #f 0)', '(display-color (display-layer 1))']) {
        await p.type(`(guard (e (#t 'refused)) ${bad})`);
        assert.match(output(p.text), /(?:^|\n)refused\n/u);
      }
      await p.type('(define current (display-layer 0))');
      await p.type("(guard (e (#t 'stale-batch)) (begin (set-display-alpha! current 1/8) (set-display-alpha! d 1/2) (console-flush)))");
      assert.match(output(p.text), /(?:^|\n)stale-batch\n/u);
      assert.equal(p.manager.display(0).alpha, 0.25, 'a stale suffix cannot apply a valid prefix');
      await p.type('(console-flush)');
      await p.type('(guard (e (#t \'refused)) (set-display-alpha! current 2))');
      await p.type('(guard (e (#t \'refused)) (set-display-color! current "red"))');
      await p.type("(set-display-mode! 1 'text)");
      assert.equal(/** @type {TextDisplay} */ (p.manager.display(1)).consoleInput.target, null);
      await p.type("(guard (e (#t 'wrong-mode)) (begin (set-display-color! (display-layer 1) color:red) (console-flush)))");
      assert.match(output(p.text), /(?:^|\n)wrong-mode\n/u);
      await p.type('(begin (do ((i 0 (+ i 1))) ((= i 100)) (set-display-alpha! current 1/2)) (console-flush))');
      assert.equal(p.manager.display(0).alpha, 0.5);
      if (compiled) assert.equal(p.posts.filter((message) => message.type === 'graphics-batch' && message.bytes.length === 2000).length, 1);
      await p.type('(begin (display "once-only") (set-display-alpha! current 3/4) (wait-frame) (display-alpha current))');
      assert.equal(p.manager.display(0).alpha, 0.75);
      assert.match(output(p.text), /once-only0\.75\n/u);
      assert.equal(output(p.text).split('once-only0.75').length - 1, 1);
      if (compiled) {
        await p.type('(guard (e (#t (error-object-message e))) (save "/home/layers.image"))');
        assert.match(output(p.text), /save: cannot save a graphics handle/u);
        await p.type('(restore "/home/before-layers.image")');
        assert.equal(p.manager.display(0).mode, 0, output(p.text));
        assert.equal(p.manager.display(3), p.text);
      }
    } finally { p.stop(); }
  });
}
await check('compiled: image graph refuses borrowed handles through last results and closures, live or stale', async () => {
  const p = await prompt(true);
  try {
    await p.type("(set-display-mode! 0 'solid-color)");
    await p.type('(let ((d (display-layer 0))) (set-display-alpha! d 1/4) (set-display-color! d (color 12 34 56)) (console-flush))');
    await p.type('(save "/home/ephemeral-graph.image")');
    assert.match(output(p.text), /saved \/home\/ephemeral-graph\.image/u);
    const layer = p.manager.display(0);
    const console = p.manager.display(3);
    const state = [layer.alpha, /** @type {SolidColorDisplay} */ (layer).color, p.text.color, p.text.selectedBackgroundColor, p.text.inverse];
    let refusal = 0;
    const refuse = async () => {
      const marker = `graph-refused-${++refusal}`;
      await p.type(`(guard (e (#t (list '${marker} (error-object-message e)))) (save "/home/refused-graph.image"))`);
      assert.ok(output(p.text).includes(`(${marker} "save: cannot save a graphics handle")`));
      assert.equal(p.manager.display(0), layer);
      assert.equal(p.manager.display(3), console);
      assert.deepEqual([layer.alpha, /** @type {SolidColorDisplay} */ (layer).color, p.text.color, p.text.selectedBackgroundColor, p.text.inverse], state);
      assert.equal(await p.vfs.open('/home/refused-graph.image', OPEN.read), STATUS.notFound);
    };
    // No named handle: the last interactive result is the sole public root.
    await p.type('(display-layer 0)');
    await refuse();
    await p.type('(display-layer 0)');
    await p.type("(set-display-mode! 0 'off)");
    await p.type("(set-display-mode! 0 'solid-color)");
    await refuse();
    // The guarded refusal replaced _, so only this closure retains a handle.
    await p.type('(define held-display (let ((d (display-layer 0))) (lambda () d)))');
    await p.type("'no-handle-result");
    await refuse();
    await p.type("(set-display-mode! 0 'off)");
    await p.type("(set-display-mode! 0 'solid-color)");
    await refuse();
    await p.type('(set! held-display #f)');
    await p.type("'no-handle-result");
    await p.type('(save "/home/released-roots.image")');
    assert.match(output(p.text), /saved \/home\/released-roots\.image/u);
    assert.equal(p.manager.display(0), layer, 'saving does not discard page reserves');
    assert.equal(p.manager.display(3), console);
  } finally { p.stop(); }
});
report();
