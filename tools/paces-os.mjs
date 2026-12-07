/**
 * Virtual-machine paces: the stage-1 boot path.
 *
 * `tools/paces.mjs` and the modules after it cover the display system. This
 * module covers the host boundary under it: paged linear memory, the syscall
 * host, and the two stage-1 kernels, JS and compiled, that boot on the same
 * numbers. Every check runs headless against the text layer's own cells, so a
 * boot is verified by what actually reached the console.
 *
 * Run by `npm run paces`, last.
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { TextDisplay } from '../src/display/index.js';
import {
  Host,
  Machine,
  Memory,
  SYSCALL,
  createMachine,
  loadWasmKernel,
} from '../src/os/index.js';
import { createConsole } from '../src/os/console.js';
import { ATLAS, check, group, pageOf, report } from './paces-fixtures.mjs';

/** One WebAssembly page, in bytes: a module memory is counted in these. */
const WASM_PAGE = 65536;

/**
 * A terminal that records what a kernel printed, for checks that care about the
 * byte stream rather than the cell grid.
 *
 * @typedef {object} Recorder
 * @property {import('../src/os/host.js').Terminal} terminal the terminal to hand a host
 * @property {string[]} lines every print, in order; a clear records an empty string
 */

/**
 * @returns {Recorder} a recorder and the terminal wired to it
 */
function makeRecorder() {
  /** @type {string[]} */
  const lines = [];
  return {
    lines,
    terminal: {
      print(text) {
        lines.push(text);
      },
      clear() {
        lines.push('');
      },
    },
  };
}

/**
 * The visible text of one console row, trailing blanks trimmed, so a check can
 * compare what a user would read.
 *
 * @param {TextDisplay} text the console
 * @param {number} row the row to read
 * @returns {string} that row's text
 */
function readRow(text, row) {
  let line = '';
  for (let column = 0; column < text.cols; column += 1) line += text.cell(column, row);
  return line.replace(/ +$/u, '');
}

/**
 * A text layer already laid out, as a kernel's terminal.
 *
 * @returns {TextDisplay} an 80x20 console
 */
function makeConsole() {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(640, 240));
  return text;
}

/* ----------------------------------------------------------------- memory */

group('os memory');

await check('linear memory round-trips bytes and little-endian words', () => {
  const memory = new Memory();

  memory.writeU8(0, 0xff);
  assert.equal(memory.readU8(0), 255);

  memory.writeU32(3, 0xdeadbeef);
  assert.equal(memory.readU32(3), 0xdeadbeef);
  assert.deepEqual(
    Array.from(memory.readBytes(3, 4)),
    [0xef, 0xbe, 0xad, 0xde],
    'a 32-bit value is little-endian, as WASM requires',
  );

  assert.equal(memory.writeBytes(0x20, [1, 2, 3]), 3);
  assert.deepEqual(Array.from(memory.readBytes(0x20, 3)), [1, 2, 3]);

  const copy = memory.readBytes(0x20, 1);
  copy[0] = 9;
  assert.equal(memory.readU8(0x20), 1, 'readBytes copies, so callers cannot write through it');
});

await check('memory grows by pages and keeps what was written', () => {
  const memory = new Memory({ pages: 1 });
  assert.equal(memory.byteLength, 4096);
  assert.equal(memory.pages, 1);

  const last = memory.byteLength - 1;
  memory.writeU8(last, 0xab);

  assert.equal(memory.grow(2), 3 * 4096);
  assert.equal(memory.pages, 3);
  assert.equal(memory.readU8(last), 0xab, 'growing keeps the old bytes');
  assert.equal(memory.readU8(last + 1), 0, 'the new pages start zeroed');
  assert.throws(() => memory.grow(0), RangeError, 'a zero-page growth is a mistake, not a no-op');
});

await check('addresses outside the image throw instead of returning undefined', () => {
  const memory = new Memory({ pages: 1 });

  assert.throws(() => memory.readU8(-1), RangeError);
  assert.throws(() => memory.readU8(4096), RangeError);
  assert.throws(() => memory.writeU32(4094, 1), RangeError, 'a 32-bit write needs four bytes');
  assert.throws(() => memory.readBytes(4095, 2), RangeError);
  assert.throws(() => memory.writeBytes(4095, [1, 2]), RangeError);
  assert.throws(() => memory.readString(4090, 10), RangeError);
});

await check('strings stage as UTF-8 and decode back', () => {
  const memory = new Memory();
  const text = 'héllo — ✓';

  const length = memory.writeString(0x40, text);
  assert.ok(length > text.length, `UTF-8 needs more bytes than characters (${length})`);
  assert.equal(memory.readString(0x40, length), text);
  assert.equal(memory.writeString(0x40, ''), 0);
});

/* ------------------------------------------------------------------- boot */

group('os boot');

await check('boot clears the console and prints the kernel banner', () => {
  const text = makeConsole();
  const machine = createMachine({ terminal: text });

  assert.equal(machine.status, 'off');
  machine.boot();

  assert.equal(machine.status, 'running');
  assert.equal(machine.exitCode, null);
  assert.equal(readRow(text, 0), 'wdos kernel 0.1.0 (abi 1)');
  assert.equal(readRow(text, 1), 'memory: 16 pages, 64 KiB');
  assert.equal(readRow(text, 2), 'console: text layer, CP437');
  assert.equal(readRow(text, 3), 'ready.');
  assert.equal(readRow(text, 4), '');
  assert.throws(() => machine.boot(), /already running/, 'a machine boots once');
});

await check('a write syscall prints through the terminal it was given', () => {
  const recorder = makeRecorder();
  const machine = createMachine({ terminal: recorder.terminal });
  machine.boot();

  assert.equal(recorder.lines[0], '', 'boot clears the console first');
  assert.ok(
    recorder.lines.join('').includes('wdos kernel 0.1.0'),
    'and the banner arrives through the terminal',
  );
});

/* ---------------------------------------------------------------- console */

group('os console');

/**
 * The visible rows of a console, top to bottom.
 *
 * @param {TextDisplay} text the console to read
 * @returns {string[]} one trimmed line per row
 */
function readRows(text) {
  return Array.from({ length: text.rows }, (_, row) => readRow(text, row));
}

await check('the page console paints the kernel banner inside its frame', () => {
  const text = makeConsole();
  const wdos = createConsole({ text });
  wdos.paint(pageOf(640, 240));

  assert.equal(wdos.machine.status, 'running', 'the console boots the machine');

  const rows = readRows(text);
  const bannerRow = rows.findIndex((line) => line.includes('wdos kernel 0.1.0 (abi 1)'));
  assert.ok(bannerRow > 0, 'the banner sits inside the frame, not over its border');
  assert.ok(rows[bannerRow + 1]?.includes('memory: 16 pages, 64 KiB'), 'the memory line follows');
  assert.ok(rows[bannerRow + 3]?.includes('ready.'), 'and the boot ends where the kernel says it does');
  assert.equal(
    rows[bannerRow + 4]?.slice(1, -1).trim(),
    '',
    'nothing follows it: the frame holds exactly the boot',
  );

  // The frame is drawn in CP437, so its corners read back as 0xC9/0xBB and 0xC8/0xBC.
  const corner = (/** @type {number} */ code) => String.fromCharCode(code);
  assert.ok(
    rows[0]?.startsWith(corner(0xc9)) && rows[0]?.endsWith(corner(0xbb)),
    'the top border frames it',
  );
  assert.ok(
    rows[text.rows - 1]?.startsWith(corner(0xc8)) && rows[text.rows - 1]?.endsWith(corner(0xbc)),
    'and so does the bottom border',
  );
});

await check('a resize repaints the frame with the same boot', () => {
  const text = makeConsole();
  const wdos = createConsole({ text });
  wdos.paint(pageOf(640, 240));

  const page = pageOf(900, 320);
  text.layout(page);
  wdos.paint(page);

  const rows = readRows(text);
  assert.equal(text.cols, 112);
  assert.equal(text.rows, 26);
  assert.ok(
    rows.some((line) => line.includes('112 x 26 cells, page 900 x 320 px')),
    'the status line follows the new page',
  );
  assert.ok(
    rows.some((line) => line.includes('wdos kernel 0.1.0 (abi 1)')),
    'the boot survives the repaint',
  );
  assert.equal(wdos.machine.status, 'running', 'and the repaint boots no second machine');
  assert.equal(wdos.machine.ticks, 0);
});

/* -------------------------------------------------------------------- wasm */

group('os wasm');

/** The module the site ships, built from `kernel/` by `npm run wasm`. */
const KERNEL_WASM = await readFile(new URL('../assets/wasm/wdos-kernel.wasm', import.meta.url));

await check('the compiled kernel boots on the ABI the JS kernel speaks', () => {
  const text = makeConsole();
  const { kernel, memory } = loadWasmKernel(KERNEL_WASM);
  const machine = new Machine({ terminal: text, memory, kernel });

  machine.boot();

  assert.equal(machine.status, 'running');
  assert.equal(readRow(text, 0), 'wdos kernel 0.1.0 (abi 1)');
  assert.equal(readRow(text, 2), 'console: text layer, CP437');
  assert.equal(readRow(text, 3), 'ready.');
  assert.equal(readRow(text, 4), '');
});

await check('the banner counts the memory the module actually brought', () => {
  const text = makeConsole();
  const { kernel, memory } = loadWasmKernel(KERNEL_WASM);
  const machine = new Machine({ terminal: text, memory, kernel });
  machine.boot();

  assert.equal(
    readRow(text, 1),
    `memory: ${memory.pages} pages, ${Math.round(memory.byteLength / 1024)} KiB`,
    "the host reads the kernel's own memory, not a separate image",
  );
  assert.equal(memory.byteLength % WASM_PAGE, 0, 'a module memory grows in WebAssembly pages');
});

await check('an adopted memory grows in module pages and keeps what was written', () => {
  const { memory } = loadWasmKernel(KERNEL_WASM);
  const before = memory.byteLength;
  memory.writeU32(0x100, 0x2a);

  const after = memory.grow(1);
  assert.equal(after % WASM_PAGE, 0, 'a module memory grows in whole WebAssembly pages');
  assert.ok(after > before, 'the image got bigger');
  assert.equal(memory.readU32(0x100), 0x2a, 'growing moves the buffer, not the bytes');
});

await check('a tick reaches the kernel through the syscall import', () => {
  const text = makeConsole();
  const { kernel, memory } = loadWasmKernel(KERNEL_WASM);
  const machine = new Machine({ terminal: text, memory, kernel });
  machine.boot();

  const elapsed = kernel.tick(machine.host);
  assert.equal(typeof elapsed, 'number');
  assert.ok(elapsed >= 0);
  assert.equal(machine.tick().ticks, 1);
});

await check('the page console boots the compiled kernel it is handed', () => {
  const text = makeConsole();
  const loaded = loadWasmKernel(KERNEL_WASM);
  const wdos = createConsole({ text, memory: loaded.memory, kernel: loaded.kernel });
  wdos.paint(pageOf(640, 240));

  assert.equal(wdos.machine.kernel, loaded.kernel, 'the console boots the kernel it was given');
  assert.equal(
    wdos.machine.memory,
    loaded.memory,
    "and runs on the memory the module owns, the path public/app.js takes",
  );

  const rows = readRows(text);
  const bannerRow = rows.findIndex((line) => line.includes('wdos kernel 0.1.0 (abi 1)'));
  assert.ok(bannerRow > 0, 'the compiled kernel\'s banner sits inside the frame');
  assert.ok(
    rows[bannerRow + 1]?.includes(`memory: ${loaded.memory.pages} pages`),
    'the status line counts the module memory the host adopted',
  );
  assert.ok(rows[bannerRow + 3]?.includes('ready.'), 'and the boot ends where the kernel says it does');
  assert.equal(
    rows[bannerRow + 4]?.slice(1, -1).trim(),
    '',
    'nothing follows it: the frame holds exactly the boot',
  );
});

await check('the loader refuses a module without the ABI exports', () => {
  const empty = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  assert.throws(() => loadWasmKernel(empty), /must export abi_version/u);
});

/* --------------------------------------------------------------- syscalls */

group('os syscalls');

await check('write prints exactly the bytes it is given', () => {
  const recorder = makeRecorder();
  const memory = new Memory();
  const host = new Host({ memory, terminal: recorder.terminal });

  const length = memory.writeString(0x80, 'héllo');
  assert.equal(length, 6, 'five characters, six UTF-8 bytes');

  assert.equal(host.syscall(SYSCALL.write, 0x80, length), 6);
  assert.deepEqual(recorder.lines, ['héllo']);

  assert.equal(host.syscall(SYSCALL.write, 0x80, 0), 0, 'a zero-length write prints nothing');
  assert.deepEqual(recorder.lines, ['héllo']);
});

await check('timeMs counts from boot', () => {
  let clock = 5000;
  const host = new Host({
    memory: new Memory(),
    terminal: makeRecorder().terminal,
    now: () => clock,
  });

  assert.equal(host.syscall(SYSCALL.timeMs), 0, 'a fresh host reads zero');
  clock += 250;
  assert.equal(host.syscall(SYSCALL.timeMs), 250);
  clock += 0.4;
  assert.equal(host.syscall(SYSCALL.timeMs), 250, 'the result is whole milliseconds');
});

await check('clear blanks the console', () => {
  const text = makeConsole();
  const machine = createMachine({ terminal: text });
  machine.boot();

  machine.host.syscall(SYSCALL.clear);
  assert.equal(readRow(text, 0), '', 'the banner is gone');
  assert.equal(text.cell(0, 0), ' ');
  assert.equal(readRow(text, 3), '');
});

await check('exit halts the machine and refuses later work', () => {
  const recorder = makeRecorder();
  /** @type {import('../src/os/index.js').KernelImage} */
  const quitting = {
    name: 'quitting kernel',
    boot(host) {
      const length = host.memory.writeString(0x40, 'bye\n');
      host.syscall(SYSCALL.write, 0x40, length);
      host.syscall(SYSCALL.exit, 3);
    },
    tick() {
      return 0;
    },
  };

  const machine = new Machine({ terminal: recorder.terminal, kernel: quitting });
  machine.boot();

  assert.equal(machine.status, 'halted');
  assert.equal(machine.exitCode, 3);
  assert.deepEqual(recorder.lines, ['bye\n'], 'the kernel printed before it exited');
  assert.throws(() => machine.tick(), /not running/, 'a halted machine runs no ticks');
  assert.throws(
    () => machine.host.syscall(SYSCALL.write, 0x40, 1),
    /halted/,
    'the host refuses syscalls after exit',
  );
  assert.throws(() => machine.boot(), /already halted/, 'and it does not boot again');
});

await check('unknown syscalls are rejected', () => {
  const host = new Host({ memory: new Memory(), terminal: makeRecorder().terminal });
  assert.throws(() => host.syscall(99), RangeError);
  assert.throws(() => host.syscall(-1), RangeError);
});

await check('machines do not share memory', () => {
  const first = createMachine({ terminal: makeConsole() });
  const second = createMachine({ terminal: makeConsole() });
  first.boot();
  second.boot();

  first.memory.writeU32(0x300, 7);
  assert.equal(second.memory.readU32(0x300), 0, 'each machine has its own image');
  assert.notEqual(first.memory, second.memory);
});

report();
