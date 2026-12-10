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
import { color } from '../src/display/color.js';
import { SANITY, SANITY_KERNEL } from '../src/core/sanity.js';
import { TextScreen } from '../src/core/screen.js';
import { LispSession } from '../src/lisp/index.js';
import {
  ABI_VERSION,
  Host,
  Machine,
  Memory,
  READ_LINE,
  SYSCALL,
  createMachine,
} from '../src/os/index.js';
import { loadWasmKernel, supportsAbi } from '../src/os/wasm.js';
import { openHome, storeLine, writeNote } from '../src/os/home.js';
import { OPEN, SEEK, STATUS } from '../src/fs/status.js';
import { MemoryProvider } from '../src/fs/providers/memory.js';
import { Vfs } from '../src/fs/vfs.js';
import { createConsole } from '../src/os/console.js';
import { createRoot } from '../src/fs/root.js';
import { OpfsProvider } from '../src/fs/providers/opfs.js';
import { addFile, quiet as settle, store } from './opfs-fake.mjs';
import { ATLAS, check, group, handleOf, pageOf, report } from './paces-fixtures.mjs';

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
/**
 * The filesystem the shell paces walk: devices, a mixed-case home and an empty
 * directory, created in a fixed order so listings are predictable.
 *
 * @returns {Vfs} a fresh table with the tree mounted at the root
 */
function devTree() {
  const vfs = new Vfs().mount('/', new MemoryProvider({ now: () => 0 }));
  vfs.mkdir('/dev');
  vfs.mkdir('/home');
  vfs.mkdir('/home/trey');
  vfs.mkdir('/empty');
  for (const name of ['console', 'null']) {
    const fd = handleOf(vfs.open(`/dev/${name}`, OPEN.write | OPEN.create));
    vfs.close(fd);
  }
  return vfs;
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
  assert.equal(readRow(text, 0), `wdos kernel 0.1.0 (abi ${ABI_VERSION})`);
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

/**
 * A laid-out console and the screen adapter the page console presents through.
 *
 * @returns {{ text: TextDisplay, screen: TextScreen }} the pair a core machine needs
 */
function makeScreen() {
  const text = makeConsole();
  return { text, screen: new TextScreen({ text }) };
}

/**
 * A host that remembers the syscalls a kernel made, so a check can read the
 * addresses it handed over: the ABI is the only window onto the kernel's map.
 */
class SpyHost extends Host {
  /** @type {Array<[number, number, number, number]>} */
  calls = [];

  /**
   * @param {number} number the syscall number
   * @param {number} [first] the first argument
   * @param {number} [second] the second argument
   * @param {number} [third] the third argument
   * @returns {number} what the host answered
   */
  syscall(number, first = 0, second = 0, third = 0) {
    this.calls.push([number, first, second, third]);
    return super.syscall(number, first, second, third);
  }

  /**
   * @param {number} number the syscall to find
   * @returns {[number, number, number, number] | undefined} its last call, if any
   */
  last(number) {
    for (let index = this.calls.length - 1; index >= 0; index -= 1) {
      const call = this.calls[index];
      if (call && call[0] === number) return call;
    }
    return undefined;
  }
}

await check('the page console boots the kernel it is given and presents its plane', () => {
  let clock = 0;
  const text = makeConsole();
  const wdos = createConsole({ text, kernel: SANITY_KERNEL, now: () => clock });

  assert.equal(wdos.machine.status, 'running', 'the console boots the machine');
  assert.equal(readRow(text, 0), '', 'boot presents an empty plane');

  clock = SANITY.stepMs;
  wdos.tick();
  assert.equal(readRow(text, 0), `wdos sanity ${SANITY.version} (abi ${SANITY.abi})`);
  assert.equal(readRow(text, 1), 'grid: 80 x 20 cells');
  assert.deepEqual(text.getCellColor(0, 0), { fg: color.white, bg: color.blue });
});

await check('a resize lays the plane out again for the new grid', () => {
  let clock = 0;
  const text = makeConsole();
  const wdos = createConsole({ text, kernel: SANITY_KERNEL, now: () => clock });

  clock = SANITY.stepMs;
  wdos.tick();
  assert.equal(readRow(text, 0), `wdos sanity ${SANITY.version} (abi ${SANITY.abi})`);

  text.layout(pageOf(900, 320));
  assert.equal(text.cols, 112);
  assert.equal(text.rows, 26);

  clock += SANITY.stepMs;
  wdos.tick();
  assert.equal(readRow(text, 0), '', 'the run restarts instead of painting a stale plane');

  clock += SANITY.stepMs;
  wdos.tick();
  assert.equal(readRow(text, 0), `wdos sanity ${SANITY.version} (abi ${SANITY.abi})`);
  assert.equal(readRow(text, 1), 'grid: 112 x 26 cells', 'the new grid is the one it paints');
  assert.equal(wdos.machine.status, 'running', 'a resize boots no second machine');
});

/* -------------------------------------------------------------------- wasm */

group('os wasm');

/** The module the site ships, built from `kernel/` by `npm run wasm`. */
const KERNEL_WASM = await readFile(new URL('../assets/wasm/wdos-kernel.wasm', import.meta.url));

/** The block the kernels leave where the next line will be typed. */
const CURSOR = String.fromCharCode(0xdb);

/**
 * A compiled machine on a console with a keyboard and a hand-set clock.
 *
 * @param {{ keyboard: { window: Window, key: (key: string) => void }, text: TextDisplay }} input the console
 * @param {{ at: number }} clock the fake clock
 * @returns {Machine} the machine, booted to its prompt
 */
function bootCompiled(input, clock, vfs = devTree()) {
  const loaded = loadWasmKernel(KERNEL_WASM);
  const machine = new Machine({
    terminal: input.text,
    screen: new TextScreen({ text: input.text }),
    memory: loaded.memory,
    kernel: loaded.kernel,
    now: () => clock.at,
    vfs,
  });
  machine.boot();
  return machine;
}

/**
 * Type the `sanity` command at a compiled shell's prompt and let it start. The
 * five-step run the JavaScript kernel boots into is a command here, which is the
 * whole point of it leaving the boot path.
 *
 * @param {Machine} machine the compiled shell, booted
 * @param {{ keyboard: { window: Window, key: (key: string) => void }, text: TextDisplay }} input its console
 * @returns {Promise<void>} resolves with the demo waiting for its first step
 */
async function typeSanity(machine, input) {
  machine.tick();
  for (const key of 'sanity') input.keyboard.key(key);
  input.keyboard.key('Enter');
  await Promise.resolve();
  machine.tick();
}

await check('the compiled kernel boots to a shell prompt, not into the demo', () => {
  const clock = { at: 0 };
  const input = makeInputConsole();
  const machine = bootCompiled(input, clock);

  assert.equal(machine.status, 'running');
  assert.equal(machine.ticks, 0);
  assert.ok(readRow(input.text, 0).startsWith('wdos shell'), 'a shell banner, not a sanity one');
  assert.equal(readRow(input.text, 19), `/>${CURSOR}`, 'and the prompt is up before any step');

  machine.tick();
  assert.equal(input.text.inputActive, true, 'the first tick hands the caret to the editor');
});

await check('the sanity command paints from the memory the module brought', async () => {
  const clock = { at: 0 };
  const input = makeInputConsole();
  const machine = bootCompiled(input, clock);
  await typeSanity(machine, input);

  clock.at = SANITY.stepMs;
  machine.tick();

  assert.equal(readRow(input.text, 0), `wdos sanity ${SANITY.version} (abi ${SANITY.abi})`);
  assert.equal(readRow(input.text, 1), 'grid: 80 x 20 cells');
  assert.deepEqual(
    input.text.getCellColor(0, 0),
    { fg: color.white, bg: color.blue },
    'an attribute byte from the module reached the cell',
  );
});

await check('the fixed map holds: planes in the band, the typed line in the heap', () => {
  let clock = 0;
  const { text, screen } = makeScreen();
  const { kernel, memory } = loadWasmKernel(KERNEL_WASM);
  const host = new SpyHost({ memory, terminal: text, screen, now: () => clock });

  kernel.boot(host);
  clock = SANITY.stepMs;
  kernel.tick(host);

  const present = host.last(SYSCALL.present);
  assert.ok(present, 'the kernel presented its plane');
  assert.equal(present[1], 0x20000, "the characters plane sits at the map's fixed address");
  assert.equal(present[2], 0x30000, 'and the attributes plane after it');
  assert.ok(memory.byteLength >= 0x40000, 'boot grew the module to the heap base');

  for (let step = 0; step < 5; step += 1) {
    clock += SANITY.stepMs;
    kernel.tick(host);
  }
  kernel.tick(host);

  const line = host.last(SYSCALL.read_line);
  assert.ok(line, 'the prompt asked for a line');
  assert.equal(line[2], SANITY.lineCapacity, 'a whole line fits');
  assert.ok(line[1] >= 0x40000, 'the typed line is allocated from the heap, above the band');
});

await check('a resize re-lays the fixed map instead of appending to it', () => {
  let clock = 0;
  const { text, screen } = makeScreen();
  const { kernel, memory } = loadWasmKernel(KERNEL_WASM);
  const host = new SpyHost({ memory, terminal: text, screen, now: () => clock });

  kernel.boot(host);
  const size = memory.byteLength;

  text.layout(pageOf(900, 320));
  clock += SANITY.stepMs;
  kernel.tick(host);

  assert.equal(memory.byteLength, size, 'the same map, no new pages');
  const present = host.last(SYSCALL.present);
  assert.ok(present, 'the kernel presented its plane again');
  assert.equal(present[1], 0x20000, 'the plane is back at its fixed address');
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
  const { text, screen } = makeScreen();
  const { kernel, memory } = loadWasmKernel(KERNEL_WASM);
  const machine = new Machine({ terminal: text, memory, kernel, screen });
  machine.boot();

  const elapsed = kernel.tick(machine.host);
  assert.equal(typeof elapsed, 'number');
  assert.ok(elapsed >= 0);
  assert.equal(machine.tick().ticks, 1);
});

await check('the page console boots the compiled module and prints its prompt', () => {
  const clock = { at: 0 };
  const text = makeConsole();
  const loaded = loadWasmKernel(KERNEL_WASM);
  const wdos = createConsole({
    text,
    memory: loaded.memory,
    kernel: loaded.kernel,
    now: () => clock.at,
  });

  assert.equal(wdos.machine.kernel, loaded.kernel, 'the console boots the kernel it was given');
  assert.equal(
    wdos.machine.memory,
    loaded.memory,
    'and runs on the memory the module owns, the path public/app.js takes',
  );

  const rows = readRows(text);
  assert.ok(rows[0]?.startsWith('wdos shell'), 'the shell banner is up before any tick');
  assert.equal(rows[19], `/>${CURSOR}`, 'with the prompt under it');
  assert.deepEqual(text.getCellColor(0, 0), { fg: color.white, bg: color.blue });
});

await check('a resize re-lays the plane and the demo carries on instead of restarting', async () => {
  const clock = { at: 0 };
  const input = makeInputConsole();
  const machine = bootCompiled(input, clock);
  await typeSanity(machine, input);

  for (let step = 1; step <= 2; step += 1) {
    clock.at = step * SANITY.stepMs;
    machine.tick();
  }
  assert.equal(input.text.cell(0, 2), ' ', 'two steps in: the glyph sheet has not been painted yet');

  input.text.layout(pageOf(900, 320));
  clock.at += SANITY.stepMs;
  machine.tick();

  assert.equal(input.text.cols, 112, 'the plane was re-laid for the new grid');
  assert.equal(
    readRow(input.text, 0),
    `wdos sanity ${SANITY.version} (abi ${SANITY.abi})`,
    'and what had been painted is back, not replayed from a boot',
  );

  for (let step = 0; step < 3; step += 1) {
    clock.at += SANITY.stepMs;
    machine.tick();
  }
  assert.equal(input.text.rows, 26);
  assert.ok(
    readRow(input.text, 25).startsWith('/>'),
    'three more steps finished the run, so it never restarted',
  );
});

await check("a resize keeps the shell's session: the path survives it", async () => {
  const clock = { at: 0 };
  const input = makeInputConsole();
  const machine = bootCompiled(input, clock);
  machine.tick();

  for (const key of 'cd dev') input.keyboard.key(key);
  input.keyboard.key('Enter');
  await Promise.resolve();
  machine.tick();
  machine.tick();
  assert.ok(readRow(input.text, 19).includes('/dev'), 'the prompt moved into the directory');

  input.text.layout(pageOf(900, 320));
  clock.at += 16;
  machine.tick();

  assert.ok(readRow(input.text, 0).startsWith('wdos shell'), 'the shell screen is re-laid, not replayed');
  assert.equal(readRow(input.text, 25), `/dev>${CURSOR}`, 'and the prompt kept the path it was in');
});

await check('the compiled shell runs the ported evaluator at a Lisp prompt', async () => {
  const clock = { at: 0 };
  const input = makeInputConsole();
  const machine = bootCompiled(input, clock);

  /**
   * Type one line at whatever prompt is open, and let the machine answer it.
   *
   * @param {string} line the text to type
   * @returns {Promise<void>} resolves once the kernel has ticked on it
   */
  const type = async (line) => {
    machine.tick();
    for (const key of line) input.keyboard.key(key);
    input.keyboard.key('Enter');
    await Promise.resolve();
    machine.tick();
  };

  await type('lisp');
  assert.equal(readRow(input.text, 0), 'wdos lisp 0.1.0', 'the prompt announces itself');
  assert.equal(readRow(input.text, 1), '>', 'and waits at its own prompt');

  const lines = [
    '(define (cube n) (* n n n))',
    '(cube 3)',
    '(display "hi")',
    '(car (list))',
    '(* 1e308 10)',
    '(undefined)',
    '(+ 1 2) (+ 3 4)',
  ];
  for (const line of lines) await type(line);

  // The prototype's own session answers the same lines, so the screen is checked
  // against what the JavaScript REPL would have printed rather than a copy of it.
  const session = new LispSession();
  /** @type {string[]} */
  const expected = ['wdos lisp 0.1.0'];
  for (const line of lines) {
    expected.push(`> ${line}`);
    const result = session.evaluate(line);
    for (const printed of result.lines) expected.push(printed.text);
    if (result.error !== null) expected.push(`error: ${result.error}`);
  }
  expected.push('>');

  for (let row = 0; row < expected.length; row += 1) {
    assert.equal(readRow(input.text, row), expected[row], `row ${row} of the session`);
  }
  assert.equal(readRow(input.text, 3), '27', 'a definition made on one line is a name on the next');
  assert.equal(readRow(input.text, 9), '+inf.0', 'and a real with no finite form prints as one');

  await type('exit');
  assert.ok(readRow(input.text, 0).startsWith('wdos shell'), 'exit hands the console back to the shell');
});

await check('the compiled evaluator caps nested calls where the port has no cap', async () => {
  const clock = { at: 0 };
  const input = makeInputConsole();
  const machine = bootCompiled(input, clock);

  /**
   * Type one line at the Lisp prompt and let the kernel answer it.
   *
   * @param {string} line the text to type
   * @returns {Promise<void>} resolves once the kernel has ticked on it
   */
  const type = async (line) => {
    machine.tick();
    for (const key of line) input.keyboard.key(key);
    input.keyboard.key('Enter');
    await Promise.resolve();
    for (let index = 0; index < 4; index += 1) machine.tick();
  };

  /**
   * @param {string} wanted a row's exact text, trailing blanks trimmed
   * @returns {boolean} whether any row holds it
   */
  const shows = (wanted) => {
    for (let row = 0; row < 20; row += 1) {
      if (readRow(input.text, row) === wanted) return true;
    }
    return false;
  };

  await type('lisp');
  await type('(define (down n) (if (= n 0) 0 (down (- n 1))))');
  await type('(down 23)');
  assert.ok(shows('0'), '23 nested calls answer');

  await type('(down 24)');
  assert.ok(
    shows('error: too deep: this form nests more calls than the evaluator allows'),
    'a 24th is one too deep, and the words say so instead of blaming the form',
  );

  // The port walks its own stack, so nothing stops it here: the same recursion
  // runs at 24 and deeper, which is why a listing of eighty names answers `#t`
  // there and stops at its 23rd name in the kernel (see [docs/fs.md]).
  const session = new LispSession();
  assert.equal(session.evaluate('(define (down n) (if (= n 0) 0 (down (- n 1))))').error, null);
  assert.deepEqual(
    session.evaluate('(down 24)').lines.map((line) => line.text),
    ['0'],
    'the port has no depth bound',
  );
});

await check('the page says what its store is, and leaves the words for the boot script', async () => {
  assert.equal(
    storeLine({ where: '127.0.0.1:3000', usage: 3 * 1024 * 1024, quota: 60 * 1024 ** 3, persisted: true }),
    'home: 127.0.0.1:3000, 3.0 MB of 60.0 GB used, persisted\n',
    'a store says which origin it is, how much of it is used, and that the browser keeps it',
  );
  assert.equal(
    storeLine({ persisted: false }),
    'home: this origin, not persisted\n',
    'and a browser with nothing more to say still says the one thing that matters',
  );
  assert.equal(
    storeLine({ problem: 'this browser gives the origin no store' }),
    'home: memory only, this browser gives the origin no store\n',
    'a browser with no store says /home is memory, and why',
  );

  /** A storage manager that answers what a working browser would. */
  const storage = {
    getDirectory: async () => ({}),
    estimate: async () => ({ usage: 4 * 1024 * 1024, quota: 8 * 1024 * 1024 }),
    persist: async () => true,
  };
  /** A `FileSystemFileHandle` that can write. */
  const handles = { prototype: { createWritable() {} } };

  const mounted = await openHome({ storage, handles, where: 'example.test' });
  assert.ok(mounted.provider instanceof OpfsProvider, 'the origin store is what /home mounts');
  assert.equal(
    mounted.line,
    'home: example.test, 4.0 MB of 8.0 MB used, persisted\n',
    'and the line reports what it asked the browser',
  );

  const none = await openHome({ storage: null, handles: null, where: 'example.test' });
  assert.equal(none.provider, null, 'a browser with no store keeps /home in memory');
  assert.ok(none.line.includes('memory only'), 'and the line is the one that says so');

  const readOnly = await openHome({ storage, handles: { prototype: {} }, where: 'example.test' });
  assert.equal(readOnly.provider, null, 'a store this browser cannot write is not mounted');
  assert.ok(readOnly.line.includes('cannot write'), 'because every write would be an error');

  const refused = await openHome({
    storage: {
      getDirectory: async () => {
        throw new Error('no store for you');
      },
    },
    handles,
    where: 'example.test',
  });
  assert.equal(refused.provider, null, 'a store the origin refuses is memory as well');
  assert.ok(refused.line.includes('refused'), 'and the line says which of the reasons it was');

  const quiet = await openHome({
    storage: { getDirectory: async () => ({}), persist: async () => false, estimate: async () => ({ usage: 1 }) },
    handles,
    where: null,
  });
  assert.equal(quiet.line, 'home: this origin, 0.0 MB used, not persisted\n', 'a partial estimate is still reported');

  // A browser may leave a promise pending for as long as it likes. Headless
  // Firefox never settles `persist()`, and a boot that waits for it never ends,
  // so the store is worth having but not worth waiting forever.
  const stuckAsk = await openHome({
    storage: {
      getDirectory: async () => ({}),
      estimate: async () => ({ usage: 2 * 1024 * 1024, quota: 4 * 1024 * 1024 }),
      persist: () => new Promise(() => {}),
    },
    handles,
    where: 'example.test',
  });
  assert.ok(stuckAsk.provider instanceof OpfsProvider, 'an ask that never settles still leaves the store mounted');
  assert.ok(stuckAsk.line.includes('not persisted'), 'with no promise made, so the line says it is not persisted');

  const stuckStore = await openHome({
    storage: { getDirectory: () => new Promise(() => {}), persist: async () => true },
    handles,
    where: 'example.test',
  });
  assert.equal(stuckStore.provider, null, 'a store that never answers is memory, not a boot that hangs');
  assert.ok(stuckStore.line.includes('did not answer'), 'and the line says the answer never came');
});

await check('the boot script prints the store note where there is one, and nothing where there is not', async () => {
  const clock = { at: 0 };
  const note = 'home: 127.0.0.1:3000, 3.0 MB of 60.0 GB used, persisted\n';

  const input = makeInputConsole();
  /** @type {Machine | null} */
  let machine = null;
  const vfs = createRoot({
    sink: (bytes) => machine?.host.printCells(bytes) ?? bytes.length,
  });
  assert.equal(writeNote(vfs, note), true, 'the page can leave a note on a seeded root');
  machine = bootCompiled(input, clock, vfs);

  // The kernel boots to the shell; `lisp` clears the console and starts the
  // prompt, which is the boot the page's own entry takes.
  machine.tick();
  for (const key of 'lisp') input.keyboard.key(key);
  input.keyboard.key('Enter');
  await Promise.resolve();
  for (let index = 0; index < 4; index += 1) machine.tick();

  /** @type {string[]} */
  const rows = [];
  for (let row = 0; row < 20; row += 1) rows.push(readRow(input.text, row));
  assert.equal(rows[0], 'wdos lisp 0.1.0', 'the banner is still the first line');
  assert.ok(rows.includes(note.trimEnd()), 'the note prints between the banner and the prompt');
  assert.ok(rows.includes('>'), 'and the prompt comes back after it');

  const bare = makeInputConsole();
  /** @type {Machine | null} */
  let bareMachine = null;
  const plain = createRoot({
    sink: (bytes) => bareMachine?.host.printCells(bytes) ?? bytes.length,
  });
  bareMachine = bootCompiled(bare, clock, plain);
  bareMachine.tick();
  for (const key of 'lisp') bare.keyboard.key(key);
  bare.keyboard.key('Enter');
  await Promise.resolve();
  for (let index = 0; index < 4; index += 1) bareMachine.tick();

  assert.equal(readRow(bare.text, 0), 'wdos lisp 0.1.0', 'a root with no note still reaches the prompt');
  for (let row = 0; row < 20; row += 1) {
    assert.equal(readRow(bare.text, row).startsWith('home:'), false, `row ${row} says nothing about a store`);
  }
});

await check('a line that reads /home waits for the store and finishes when it settles', async () => {
  const clock = { at: 0 };
  const input = makeInputConsole();
  const root = store();
  const docs = await root.getDirectoryHandle('docs', { create: true });
  addFile(docs, 'note.txt').data = new TextEncoder().encode('from the store\n');

  /** @type {Machine | null} */
  let machine = null;
  const vfs = createRoot({
    home: new OpfsProvider({ root }),
    sink: (bytes) => machine?.host.printCells(bytes) ?? bytes.length,
  });
  machine = bootCompiled(input, clock, vfs);

  /**
   * Type one line at whatever prompt is open, and let the machine answer it.
   *
   * @param {string} line the text to type
   * @returns {Promise<void>} resolves once the kernel has ticked on it
   */
  const type = async (line) => {
    machine.tick();
    for (const key of line) input.keyboard.key(key);
    input.keyboard.key('Enter');
    await Promise.resolve();
    machine.tick();
  };

  /**
   * @param {string} wanted a row's exact text, trailing blanks trimmed
   * @returns {boolean} whether any row holds it
   */
  const shows = (wanted) => {
    for (let row = 0; row < 20; row += 1) {
      if (readRow(input.text, row) === wanted) return true;
    }
    return false;
  };

  await type('lisp');
  assert.ok(shows('>'), 'the Lisp prompt is up');

  await type('(ls "/home/docs")');
  assert.ok(shows('> (ls "/home/docs")'), 'the line echoed');
  assert.equal(shows('note.txt'), false, 'and nothing answered: the call is still out');

  machine.tick();
  assert.equal(shows('note.txt'), false, 'a tick that changes nothing paints nothing');

  // A line with several calls waits once per call: the open, then the listing,
  // each settling between ticks while the prompt retries the line.
  for (let index = 0; index < 10; index += 1) {
    await settle();
    machine.tick();
  }
  assert.ok(shows('note.txt'), 'the listing arrives once the store answers');
  assert.ok(shows('>'), 'and the prompt is back');

  await type('(cat "/home/docs/note.txt")');
  for (let index = 0; index < 10; index += 1) {
    await settle();
    machine.tick();
  }
  assert.ok(shows('from the store'), 'the file text reaches the console through the replay');

  // `cd` makes three calls — open, list, close — so a wait at the listing must
  // stop before the close: the replay asks for that listing again, and a handle
  // closed under it answers bad-handle instead of the directory.
  await type('(cd "/home/docs")');
  for (let index = 0; index < 10; index += 1) {
    await settle();
    machine.tick();
  }
  assert.ok(shows('"/home/docs"'), 'cd moves into a directory on the store');
  assert.equal(shows('(errno bad-handle)'), false, 'and keeps the handle it probes open');

  await type('(+ 1 2)');
  assert.ok(shows('3'), 'a line with nothing to wait for still answers at once');
});

await check('the shell screen cd, dir and cat wait for the store', async () => {
  const clock = { at: 0 };
  const input = makeInputConsole();
  const root = store();
  const docs = await root.getDirectoryHandle('docs', { create: true });
  addFile(docs, 'note.txt').data = new TextEncoder().encode('from the store\n');

  /** @type {Machine | null} */
  let machine = null;
  const vfs = createRoot({
    home: new OpfsProvider({ root }),
    sink: (bytes) => machine?.host.printCells(bytes) ?? bytes.length,
  });
  machine = bootCompiled(input, clock, vfs);

  /**
   * Type one line at the shell's prompt and let the machine take it.
   *
   * @param {string} line the text to type
   * @returns {Promise<void>} resolves after the tick that saw the line
   */
  const type = async (line) => {
    machine.tick();
    for (const key of line) input.keyboard.key(key);
    input.keyboard.key('Enter');
    await Promise.resolve();
    machine.tick();
  };

  /**
   * @param {string} wanted a row's exact text, trailing blanks trimmed
   * @returns {boolean} whether any row holds it
   */
  const shows = (wanted) => {
    for (let row = 0; row < input.text.rows; row += 1) {
      if (readRow(input.text, row) === wanted) return true;
    }
    return false;
  };

  /**
   * @param {string} value text to look for
   * @returns {number} how many rows hold it
   */
  const count = (value) => {
    let total = 0;
    for (let row = 0; row < input.text.rows; row += 1) {
      if (readRow(input.text, row).includes(value)) total += 1;
    }
    return total;
  };

  /**
   * Let the machine run until a row appears, one answer from the store per tick.
   *
   * @param {string} wanted the row to wait for
   * @returns {Promise<boolean>} whether it appeared
   */
  const waitFor = async (wanted) => {
    for (let index = 0; index < 20; index += 1) {
      await settle();
      machine.tick();
      if (shows(wanted)) return true;
    }
    return shows(wanted);
  };

  /** @returns {Promise<void>} a few more ticks, so a duplicate would show up */
  const idle = async () => {
    for (let index = 0; index < 6; index += 1) {
      await settle();
      machine.tick();
    }
  };

  await type('cd /home/docs');
  assert.equal(shows('/home/docs>'), false, 'the directory probe has not answered yet');
  assert.ok(await waitFor('/home/docs>'), 'cd moves the shell into the store');

  await type('dir');
  assert.ok(await waitFor('note.txt'), 'dir lists what the store holds');
  await idle();
  assert.equal(count('note.txt'), 1, 'and names it once, however many attempts the scan took');

  await type('cat note.txt');
  assert.ok(await waitFor('from the store'), 'cat prints the file');
  await idle();
  assert.equal(count('from the store'), 1, 'and prints it once');

  await type('cat /home/nope');
  assert.ok(await waitFor('cannot cat: -2'), 'a name that is not there is an errno, not a wait');

  await type('cd /home/docs/note.txt');
  assert.ok(await waitFor('cannot cd: -3'), 'a file is not a directory');
});

/**
 * The OPFS mount whose scans and reads answer a turn late, the way a worker round
 * trip does.
 *
 * The fake store caches a directory's names on the handle it opened and a file's
 * bytes on the handle it read, so from the second call on those two would answer at
 * once and a long listing or a big file would run through the line log without ever
 * waiting. One turn each is the shape they have on a real mount.
 */
class OneTurnOpfs extends OpfsProvider {
  /** @param {number} handle @param {Uint8Array} buffer @returns {Promise<number>} bytes read, a turn later */
  read(handle, buffer) {
    return Promise.resolve().then(() => super.read(handle, buffer));
  }

  /**
   * @param {number} handle @param {number} index @param {Uint8Array} buffer
   * @returns {Promise<number>} the name's length, a turn later
   */
  scan(handle, index, buffer) {
    return Promise.resolve().then(() => super.scan(handle, index, buffer));
  }
}

await check('a long dir and a big cat over the store are not cut short', async () => {
  const clock = { at: 0 };
  const input = makeInputConsole();
  const root = store();
  const many = await root.getDirectoryHandle('many', { create: true });

  // Past the line log both ways: eighty names where a replayed listing stops at
  // about thirty, and a file of 35 KB where the log keeps 32 KiB of answers.
  const text = Array.from(
    { length: 3500 },
    (unused, index) => `line ${String(index).padStart(4, '0')}`,
  ).join('\n');
  addFile(many, 'blob.txt').data = new TextEncoder().encode(`${text}\n`);
  for (let index = 0; index < 80; index += 1) {
    addFile(many, `name-${String(index).padStart(2, '0')}.txt`);
  }

  /** @type {Machine | null} */
  let machine = null;
  const vfs = createRoot({
    home: new OneTurnOpfs({ root }),
    sink: (bytes) => machine?.host.printCells(bytes) ?? bytes.length,
  });
  machine = bootCompiled(input, clock, vfs);

  /**
   * Type one line at the shell's prompt and let the machine take it.
   *
   * @param {string} line the text to type
   * @returns {Promise<void>} resolves after the tick that saw the line
   */
  const type = async (line) => {
    machine.tick();
    for (const key of line) input.keyboard.key(key);
    input.keyboard.key('Enter');
    await Promise.resolve();
    machine.tick();
  };

  /**
   * @param {string} wanted a row's exact text, trailing blanks trimmed
   * @returns {boolean} whether any row holds it
   */
  const shows = (wanted) => {
    for (let row = 0; row < input.text.rows; row += 1) {
      if (readRow(input.text, row) === wanted) return true;
    }
    return false;
  };

  /**
   * @param {string} value text to look for
   * @returns {number} how many rows hold it
   */
  const count = (value) => {
    let total = 0;
    for (let row = 0; row < input.text.rows; row += 1) {
      if (readRow(input.text, row).includes(value)) total += 1;
    }
    return total;
  };

  /**
   * Let the machine run, one answer from the store per tick, until a row appears.
   *
   * @param {string} wanted the row to wait for
   * @param {number} ticks how many ticks to allow
   * @returns {Promise<boolean>} whether it appeared
   */
  const until = async (wanted, ticks) => {
    for (let index = 0; index < ticks; index += 1) {
      if (shows(wanted)) return true;
      await settle();
      machine.tick();
    }
    return shows(wanted);
  };

  await type('cd /home/many');
  assert.ok(await until('/home/many>', 40), 'cd moves the shell into the larger directory');

  await type('dir');
  assert.ok(await until('name-79.txt', 600), 'dir lists names past the 64 calls a replay keeps');
  assert.ok(await until('/home/many>', 40), 'and the prompt comes back after the last name');
  assert.equal(count('cannot'), 0, 'no scan was answered with an errno in place of a wait');

  await type('cat blob.txt');
  assert.ok(await until('line 3499', 1200), 'cat prints past the 32 KiB a replay keeps');
  assert.ok(await until('/home/many>', 60), 'and the prompt comes back after the last chunk');
  assert.equal(count('cannot'), 0, 'no read was answered with an errno in place of a wait');
});

await check('the shell screen reached from the prompt waits the same way', async () => {
  const clock = { at: 0 };
  const input = makeInputConsole();
  const root = store();
  const docs = await root.getDirectoryHandle('docs', { create: true });
  addFile(docs, 'note.txt').data = new TextEncoder().encode('from the store\n');

  /** @type {Machine | null} */
  let machine = null;
  const vfs = createRoot({
    home: new OpfsProvider({ root }),
    sink: (bytes) => machine?.host.printCells(bytes) ?? bytes.length,
  });
  const loaded = loadWasmKernel(KERNEL_WASM, { entry: 'lisp' });
  machine = new Machine({
    terminal: input.text,
    screen: new TextScreen({ text: input.text }),
    memory: loaded.memory,
    kernel: loaded.kernel,
    now: () => clock.at,
    vfs,
  });
  machine.boot();

  /**
   * @param {string} line the text to type
   * @returns {Promise<void>} resolves after the tick that saw the line
   */
  const type = async (line) => {
    machine.tick();
    for (const key of line) input.keyboard.key(key);
    input.keyboard.key('Enter');
    await Promise.resolve();
    machine.tick();
  };
  /**
   * @param {number} [count] how many ticks to run
   * @returns {Promise<void>} resolves once they have
   */
  const settleTick = async (count = 12) => {
    for (let index = 0; index < count; index += 1) {
      await settle();
      machine.tick();
    }
  };
  const dump = () => {
    const out = [];
    for (let row = 0; row < input.text.rows; row += 1) out.push(readRow(input.text, row));
    return out;
  };

  /**
   * @param {string} value text to look for
   * @returns {number} how many rows hold it
   */
  const count = (value) => dump().filter((row) => row.includes(value)).length;

  // The page boots into the prompt and `exit` hands the console to the shell, so
  // this is the way a person reaches these commands.
  await type('exit');
  await settleTick(4);
  assert.ok(dump().some((row) => row.startsWith('/>')), 'exit hands the screen to the shell');

  await type('cd /home/docs');
  await settleTick(12);
  assert.ok(dump().some((row) => row === '/home/docs>'), 'cd moves the shell into the store');

  await type('dir');
  await settleTick(12);
  assert.equal(count('note.txt'), 1, 'dir names the file once');

  await type('cat note.txt');
  await settleTick(12);
  assert.equal(count('from the store'), 1, 'cat prints it once');
});

await check('the two kernels paint the same screen, step for step', async () => {
  const jsClock = { at: 0 };
  const compiledClock = { at: 0 };
  const jsInput = makeInputConsole();
  const compiledInput = makeInputConsole();
  const js = new Machine({
    terminal: jsInput.text,
    screen: new TextScreen({ text: jsInput.text }),
    kernel: SANITY_KERNEL,
    now: () => jsClock.at,
  });
  js.boot();
  const compiled = bootCompiled(compiledInput, compiledClock);
  await typeSanity(compiled, compiledInput);

  /** Rows whose colors are compared: the banner, the frame's top edge and the prompt. */
  const colorRows = [0, 4, 19];

  for (let step = 1; step <= 5; step += 1) {
    jsClock.at = step * SANITY.stepMs;
    compiledClock.at = jsClock.at;
    js.tick();
    compiled.tick();

    for (let row = 0; row < jsInput.text.rows; row += 1) {
      assert.equal(
        readRow(compiledInput.text, row),
        readRow(jsInput.text, row),
        `row ${row} matches after step ${step}`,
      );
    }
    for (const row of colorRows) {
      for (let column = 0; column < jsInput.text.cols; column += 1) {
        assert.deepEqual(
          compiledInput.text.getCellColor(column, row),
          jsInput.text.getCellColor(column, row),
          `the color at ${column},${row} matches after step ${step}`,
        );
      }
    }
  }

  assert.ok(readRow(compiledInput.text, 19).startsWith('/>'), 'both end at the prompt');
  assert.equal(compiled.status, 'running', 'a prompt is a machine waiting, not a halt');
});

await check('the two kernels still match on a tall grid, three-digit line numbers and all', async () => {
  const page = pageOf(640, 2160);
  const jsClock = { at: 0 };
  const compiledClock = { at: 0 };
  const jsInput = makeInputConsole();
  const compiledInput = makeInputConsole();
  jsInput.text.layout(page);
  compiledInput.text.layout(page);
  assert.equal(jsInput.text.rows, 180, 'a tall page lays out 180 rows');

  const js = new Machine({
    terminal: jsInput.text,
    screen: new TextScreen({ text: jsInput.text }),
    kernel: SANITY_KERNEL,
    now: () => jsClock.at,
  });
  js.boot();
  const compiled = bootCompiled(compiledInput, compiledClock);
  await typeSanity(compiled, compiledInput);

  for (let step = 1; step <= 4; step += 1) {
    jsClock.at = step * SANITY.stepMs;
    compiledClock.at = jsClock.at;
    js.tick();
    compiled.tick();
  }

  for (let row = 0; row < jsInput.text.rows; row += 1) {
    assert.equal(
      readRow(compiledInput.text, row),
      readRow(jsInput.text, row),
      `row ${row} matches on the tall grid`,
    );
  }
  assert.ok(
    readRow(compiledInput.text, 177).includes('line 174'),
    'the scrolled line number is three digits',
  );
});

await check('the loader accepts an older ABI and refuses a newer one', () => {
  assert.equal(supportsAbi(1), true, 'a stage-1 module still boots on this host');
  assert.equal(supportsAbi(2), true, 'and a plane-painting one does');
  assert.equal(supportsAbi(3), true, 'and a module that reads a line does');
  assert.equal(supportsAbi(5), true, 'and a module with the file calls does');
  assert.equal(supportsAbi(6), true, 'and a module that removes an entry does');
  assert.equal(supportsAbi(7), true, 'and a module with the directory call does');
  assert.equal(supportsAbi(8), true, 'and a module with the compiled-program calls does');
  assert.equal(supportsAbi(9), true, 'and a module with the image file calls does');
  assert.equal(supportsAbi(10), true, 'and a module with the image header does');
  assert.equal(supportsAbi(11), true, 'and a module with the number call does');
  assert.equal(supportsAbi(12), true, 'and a module with the value call does');
  assert.equal(supportsAbi(13), true, 'and a module with the value call does');
  assert.equal(supportsAbi(14), true, 'and a module with the power call does');
  assert.equal(supportsAbi(15), true, 'and a module built for the current ABI does');
  assert.equal(supportsAbi(16), false, 'a newer module is refused before it boots');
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

/* ------------------------------------------------------------------- files */

group('os files');

/**
 * A machine with a filesystem: a fresh tree at the root and a host that owns the
 * fd table over it.
 *
 * @returns {{ host: Host, memory: Memory, vfs: Vfs }} the machine's parts
 */
function makeFiles() {
  const memory = new Memory();
  const vfs = new Vfs().mount('/', new MemoryProvider({ now: () => 0 }));
  const host = new Host({ memory, terminal: makeRecorder().terminal, vfs });
  return { host, memory, vfs };
}

/**
 * Stage a NUL-terminated path in the kernel's memory.
 *
 * @param {Memory} memory the machine's image
 * @param {number} address where the path starts
 * @param {string} path the path to stage
 * @returns {number} the address the path was staged at
 */
function stagePath(memory, address, path) {
  memory.writeBytes(address, [...new TextEncoder().encode(path), 0]);
  return address;
}

/**
 * A promise a check settles by hand, so "still in flight" is a state it can hold
 * the machine in instead of a race it waits out.
 *
 * @returns {{ promise: Promise<number>, settle: (value: number) => void }} the promise and its key
 */
function deferred() {
  /** @type {(value: number) => void} */
  let settle = () => {};
  const promise = new Promise((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

/** @returns {Promise<void>} one turn of the event loop, so settled promises have run */
function quiet() {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

/**
 * A provider that answers `open` later: the shape an asynchronous mount has,
 * without a browser. It counts its calls, so a check can prove a retry joined
 * the request already in flight instead of starting a second one.
 *
 * @param {() => Promise<number>} answer what each open answers, once it can
 * @returns {{ provider: import('../src/fs/vfs.js').Provider, calls: () => number }} the provider and its tally
 */
function asyncOpen(answer) {
  let calls = 0;
  /** @type {import('../src/fs/vfs.js').Provider} */
  const provider = {
    open() {
      calls += 1;
      return answer();
    },
    close: () => STATUS.ok,
    read: () => 0,
    write: () => 0,
    seek: () => 0,
    scan: () => 0,
    mkdir: () => STATUS.ok,
    remove: () => STATUS.ok,
  };
  return { provider, calls: () => calls };
}

await check('a file is opened, written, read back and closed', () => {
  const { host, memory } = makeFiles();
  const path = stagePath(memory, 0x100, '/hello.txt');

  const fd = host.syscall(SYSCALL.open, path, OPEN.read | OPEN.write | OPEN.create);
  assert.ok(fd >= 0, `open answered ${String(fd)}`);

  memory.writeBytes(0x200, [0x68, 0x69]);
  assert.equal(host.syscall(SYSCALL.write_file, fd, 0x200, 2), 2, 'two bytes written');
  assert.equal(host.syscall(SYSCALL.seek, fd, 0, SEEK.start), 0, 'the offset rewinds');
  assert.equal(host.syscall(SYSCALL.read, fd, 0x300, 8), 2, 'two bytes come back');
  assert.equal(memory.readString(0x300, 2), 'hi');
  assert.equal(host.syscall(SYSCALL.read, fd, 0x300, 8), 0, 'and then the end of the file');

  assert.equal(host.syscall(SYSCALL.write_file, fd, 0x200, 1), 1, 'a write handle writes at its offset');
  const writeOnly = host.syscall(SYSCALL.open, path, OPEN.write);
  assert.equal(host.syscall(SYSCALL.read, writeOnly, 0x300, 8), STATUS.invalid, 'a write-only handle cannot read');
  host.syscall(SYSCALL.close, writeOnly);

  assert.equal(host.syscall(SYSCALL.close, fd), STATUS.ok);
  assert.equal(host.syscall(SYSCALL.close, fd), STATUS.badHandle, 'a closed fd is gone');
});

await check('scan lists . and .. and then the names, and stops at the end', () => {
  const { host, memory } = makeFiles();
  for (const name of ['a', 'b']) {
    const fd = host.syscall(SYSCALL.open, stagePath(memory, 0x100, `/${name}`), OPEN.write | OPEN.create);
    host.syscall(SYSCALL.close, fd);
  }

  const dir = host.syscall(SYSCALL.open, stagePath(memory, 0x100, '/'), OPEN.read);
  assert.ok(dir >= 0, 'a directory opens for scanning');

  /** @type {string[]} */
  const names = [];
  for (let index = 0; index < 8; index += 1) {
    const count = host.syscall(SYSCALL.scan, dir, index, 0x300, 8);
    if (count <= 0) {
      assert.equal(count, 0, 'the end of the listing is zero, not an error');
      break;
    }
    names.push(memory.readString(0x300, count));
  }
  assert.deepEqual(names, ['.', '..', 'a', 'b']);
  assert.equal(host.syscall(SYSCALL.close, dir), STATUS.ok);
});

await check('the wrong kind of handle answers a status, not a crash', () => {
  const { host, memory } = makeFiles();
  const dir = host.syscall(SYSCALL.open, stagePath(memory, 0x100, '/'), OPEN.read);
  assert.equal(host.syscall(SYSCALL.read, dir, 0x300, 8), STATUS.isDirectory, '-4: is a directory');
  assert.equal(host.syscall(SYSCALL.seek, dir, 0, SEEK.start), STATUS.isDirectory);

  const file = host.syscall(SYSCALL.open, stagePath(memory, 0x100, '/f'), OPEN.write | OPEN.create);
  assert.equal(host.syscall(SYSCALL.write_file, file, 0x200, 1), 1);
  host.syscall(SYSCALL.close, file);

  const read = host.syscall(SYSCALL.open, stagePath(memory, 0x100, '/f'), OPEN.read);
  assert.equal(host.syscall(SYSCALL.scan, read, 0, 0x300, 8), STATUS.notDirectory, '-3: not a directory');
  assert.equal(host.syscall(SYSCALL.write_file, read, 0x200, 1), STATUS.invalid, 'a read handle cannot write, per the provider');

  assert.equal(host.syscall(SYSCALL.read, 99, 0x300, 8), STATUS.badHandle, '-6: bad handle');
  assert.equal(host.syscall(SYSCALL.seek, 99, 0, SEEK.start), STATUS.badHandle);
  assert.equal(host.syscall(SYSCALL.scan, 99, 0, 0x300, 8), STATUS.badHandle);
});

await check('a path that is not a path is invalid, never an exception', () => {
  const { host, memory } = makeFiles();

  assert.equal(host.syscall(SYSCALL.open, stagePath(memory, 0x100, ''), OPEN.read), STATUS.invalid, 'an empty path');
  assert.equal(host.syscall(SYSCALL.open, stagePath(memory, 0x100, '/nope'), OPEN.read), STATUS.notFound, '-2: not found');
  assert.equal(
    host.syscall(SYSCALL.open, stagePath(memory, 0x100, `/${'x'.repeat(256)}`), OPEN.read),
    STATUS.invalid,
    '-7: a component over 255 bytes',
  );
  assert.equal(host.syscall(SYSCALL.open, 0x100000, OPEN.read), STATUS.invalid, 'a path outside memory');
  assert.equal(host.syscall(SYSCALL.open, stagePath(memory, 0x100, '/a'), 64), STATUS.invalid, 'flags the ABI does not define');

  memory.writeBytes(0x2000, new Array(4200).fill(0x61));
  assert.equal(host.syscall(SYSCALL.open, 0x2000, OPEN.read), STATUS.invalid, 'a path with no NUL in 4 KiB');

  assert.equal(host.syscall(SYSCALL.read, 1, 0x100000, 8), STATUS.badHandle, 'an unknown fd is checked first');
});

await check("two machines on one filesystem do not share a file table", () => {
  const memory = new Memory();
  const vfs = new Vfs().mount('/', new MemoryProvider({ now: () => 0 }));
  const first = new Host({ memory, terminal: makeRecorder().terminal, vfs });
  const second = new Host({ memory: new Memory(), terminal: makeRecorder().terminal, vfs });

  const fd = first.syscall(SYSCALL.open, stagePath(memory, 0x100, '/shared'), OPEN.write | OPEN.create);
  assert.ok(fd >= 0);
  assert.equal(second.syscall(SYSCALL.read, fd, 0x300, 8), STATUS.badHandle, 'the number means nothing to the other machine');
  assert.equal(second.syscall(SYSCALL.close, fd), STATUS.badHandle);
  assert.equal(vfs.openHandles, 1, 'the first machine still holds its handle');
});

await check('a halted machine closes the files it opened, and only its own', () => {
  const memory = new Memory();
  const vfs = new Vfs().mount('/', new MemoryProvider({ now: () => 0 }));
  const first = new Host({ memory, terminal: makeRecorder().terminal, vfs });
  const second = new Host({ memory: new Memory(), terminal: makeRecorder().terminal, vfs });

  const mine = first.syscall(SYSCALL.open, stagePath(memory, 0x100, '/mine'), OPEN.write | OPEN.create);
  const theirs = second.syscall(
    SYSCALL.open,
    stagePath(second.memory, 0x100, '/theirs'),
    OPEN.write | OPEN.create,
  );
  assert.equal(vfs.openHandles, 2);

  first.syscall(SYSCALL.exit, 0);
  assert.equal(vfs.openHandles, 1, 'exit closed the halted machine\'s handle');
  assert.equal(second.syscall(SYSCALL.close, theirs), STATUS.ok, 'and left the other machine working');
  assert.ok(mine >= 0);
});

await check('a status from a provider reaches the kernel unchanged', () => {
  const memory = new Memory();
  /** @type {import('../src/fs/vfs.js').Provider} */
  const refusing = {
    open: () => STATUS.noSpace,
    close: () => STATUS.ok,
    read: () => STATUS.noSpace,
    write: () => STATUS.busy,
    seek: () => STATUS.noSpace,
    scan: () => STATUS.noSpace,
    mkdir: () => STATUS.noSpace,
    remove: () => STATUS.noSpace,
  };
  const host = new Host({ memory, terminal: makeRecorder().terminal, vfs: new Vfs().mount('/', refusing) });
  assert.equal(
    host.syscall(SYSCALL.open, stagePath(memory, 0x100, '/x'), OPEN.write | OPEN.create),
    STATUS.noSpace,
    '-5: no space is the provider\'s answer, not the host\'s',
  );

  /** Opening a handle and then refusing its writes is the busy case. */
  const busy = new Host({
    memory: new Memory(),
    terminal: makeRecorder().terminal,
    vfs: new Vfs().mount('/', { ...refusing, open: () => 7 }),
  });
  const fd = busy.syscall(SYSCALL.open, stagePath(busy.memory, 0x100, '/x'), OPEN.write);
  assert.ok(fd >= 0);
  assert.equal(busy.syscall(SYSCALL.write_file, fd, 0x200, 1), STATUS.busy, '-8: busy or locked elsewhere');
});

await check('a machine wired without a filesystem says so', () => {
  const memory = new Memory();
  const host = new Host({ memory, terminal: makeRecorder().terminal });
  stagePath(memory, 0x100, '/x');

  assert.throws(() => host.syscall(SYSCALL.open, 0x100, OPEN.read), /needs a machine with a filesystem/u);
});

await check('an async open answers pending, and the retry takes the handle it started', async () => {
  const memory = new Memory();
  const opening = deferred();
  const { provider, calls } = asyncOpen(() => opening.promise);
  const vfs = new Vfs().mount('/', provider);
  const host = new Host({ memory, terminal: makeRecorder().terminal, vfs });
  const path = stagePath(memory, 0x100, '/late.txt');

  assert.equal(host.syscall(SYSCALL.open, path, OPEN.read), STATUS.pending, '-1: still in flight');
  assert.equal(host.syscall(SYSCALL.open, path, OPEN.read), STATUS.pending, 'and the retry waits too');
  assert.equal(calls(), 1, 'a retry is not a second request');
  assert.equal(host.inFlight, 1, 'one call is out');
  assert.equal(vfs.openHandles, 0, 'nothing is open until the opener answers');

  opening.settle(4);
  await quiet();

  const fd = host.syscall(SYSCALL.open, path, OPEN.read);
  assert.ok(fd >= 0, `the retry answered ${String(fd)}`);
  assert.equal(host.inFlight, 0, 'the answer was picked up and the entry dropped');
  assert.equal(vfs.openHandles, 1, 'and the handle belongs to the machine now');
  assert.equal(host.syscall(SYSCALL.close, fd), STATUS.ok);
});

await check('the same path staged elsewhere joins the open already in flight', async () => {
  const memory = new Memory();
  const opening = deferred();
  const { provider, calls } = asyncOpen(() => opening.promise);
  const host = new Host({ memory, terminal: makeRecorder().terminal, vfs: new Vfs().mount('/', provider) });

  const first = stagePath(memory, 0x100, '/one.txt');
  const again = stagePath(memory, 0x200, '/one.txt');
  assert.equal(host.syscall(SYSCALL.open, first, OPEN.read), STATUS.pending);
  assert.equal(host.syscall(SYSCALL.open, again, OPEN.read), STATUS.pending);
  assert.equal(calls(), 1, 'the path and the flags are the request, not where they were staged');

  opening.settle(1);
  await quiet();
  assert.ok(host.syscall(SYSCALL.open, again, OPEN.read) >= 0, 'either copy of the path picks the answer up');

  const other = stagePath(memory, 0x300, '/two.txt');
  assert.equal(host.syscall(SYSCALL.open, other, OPEN.read), STATUS.pending, 'a different path is a different request');
  assert.equal(calls(), 2);
  await quiet();
  assert.ok(host.syscall(SYSCALL.open, other, OPEN.read) >= 0);
});

await check('a halt while an open is out leaves no handle open behind it', async () => {
  const memory = new Memory();
  const opening = deferred();
  const { provider } = asyncOpen(() => opening.promise);
  const vfs = new Vfs().mount('/', provider);
  const host = new Host({ memory, terminal: makeRecorder().terminal, vfs });

  assert.equal(host.syscall(SYSCALL.open, stagePath(memory, 0x100, '/x'), OPEN.read), STATUS.pending);
  host.syscall(SYSCALL.exit, 0);
  assert.equal(host.inFlight, 0, 'a halted machine keeps no call in flight');

  opening.settle(9);
  await quiet();
  assert.equal(vfs.openHandles, 0, 'the handle arrived after the halt, so the host closed it');
});

await check('a halt closes an answer nobody picked up', async () => {
  const memory = new Memory();
  const opening = deferred();
  const { provider } = asyncOpen(() => opening.promise);
  const vfs = new Vfs().mount('/', provider);
  const host = new Host({ memory, terminal: makeRecorder().terminal, vfs });

  host.syscall(SYSCALL.open, stagePath(memory, 0x100, '/x'), OPEN.read);
  opening.settle(2);
  await quiet();
  assert.equal(vfs.openHandles, 1, 'the handle is waiting for a retry that has not come');
  assert.equal(host.inFlight, 1);

  host.syscall(SYSCALL.exit, 0);
  assert.equal(vfs.openHandles, 0, 'and the halt closed it like any other handle');
  assert.equal(host.inFlight, 0);
});

await check('a machine that never picks its answers up runs out of room, not memory', () => {
  const memory = new Memory();
  const held = deferred();
  const { provider } = asyncOpen(() => held.promise);
  const host = new Host({ memory, terminal: makeRecorder().terminal, vfs: new Vfs().mount('/', provider) });

  let refused = 0;
  for (let index = 0; index < 40; index += 1) {
    const path = stagePath(memory, 0x100 + index * 16, `/f${String(index)}`);
    const answer = host.syscall(SYSCALL.open, path, OPEN.read);
    if (answer === STATUS.busy) {
      refused += 1;
      continue;
    }
    assert.equal(answer, STATUS.pending, 'the table takes 32 calls');
  }
  assert.equal(refused, 8, 'and answers -8 to the rest');
  assert.equal(host.inFlight, 32);
});

/* -------------------------------------------------------------------- core */

group('os core');

/**
 * A sanity machine on a hand-set clock.
 *
 * @returns {{ text: TextDisplay, machine: Machine, clock: { at: number } }} the machine and its clock
 */
function makeSanity() {
  const { text, screen } = makeScreen();
  const clock = { at: 0 };
  const machine = new Machine({ terminal: text, screen, kernel: SANITY_KERNEL, now: () => clock.at });
  machine.boot();
  return { text, machine, clock };
}

/**
 * Release `count` steps: the clock reaches each deadline, then the driver ticks.
 *
 * @param {Machine} machine the sanity machine
 * @param {{ at: number }} clock its clock
 * @param {number} count how many steps to release
 */
function release(machine, clock, count) {
  for (let index = 1; index <= count; index += 1) {
    clock.at = index * SANITY.stepMs;
    machine.tick();
  }
}

await check('consoleSize packs columns low and rows high', () => {
  const { text, screen } = makeScreen();
  const host = new Host({ memory: new Memory(), terminal: text, screen });

  const packed = host.syscall(SYSCALL.consoleSize);
  assert.equal(packed & 0xffff, 80, 'the columns are the low half');
  assert.equal(packed >>> 16, 20, 'the rows are the high half');
});

await check('present copies both planes into cells and attributes', () => {
  const { text, screen } = makeScreen();
  const memory = new Memory();
  const host = new Host({ memory, terminal: text, screen });
  const chars = 0x1000;
  const attrs = chars + 80 * 20;

  memory.writeU8(chars, 0x41);
  memory.writeU8(attrs, 0x4e);
  assert.equal(host.syscall(SYSCALL.present, chars, attrs), 0);

  assert.equal(text.cell(0, 0), 'A', 'the character plane reached the cell');
  assert.deepEqual(
    text.getCellColor(0, 0),
    { fg: color.yellow, bg: color.red },
    'low nibble foreground, high nibble background',
  );
});

await check('present refuses a plane outside memory', () => {
  const { text, screen } = makeScreen();
  const host = new Host({ memory: new Memory(), terminal: text, screen });
  assert.throws(() => host.syscall(SYSCALL.present, 0x100000, 0x100000), RangeError);
});

await check('a machine without a screen refuses the screen calls', () => {
  const host = new Host({ memory: new Memory(), terminal: makeRecorder().terminal });
  assert.throws(() => host.syscall(SYSCALL.consoleSize), /needs a machine with a screen/u);
  assert.throws(() => host.syscall(SYSCALL.present, 0, 0), /needs a machine with a screen/u);
});

await check('the sanity kernel waits for the clock, then paints one step a tick', () => {
  const { text, machine, clock } = makeSanity();

  assert.equal(readRow(text, 0), '', 'boot leaves a blank screen');
  machine.tick();
  assert.equal(readRow(text, 0), '', 'a tick before the deadline paints nothing');

  release(machine, clock, 1);
  assert.equal(readRow(text, 0), `wdos sanity ${SANITY.version} (abi ${SANITY.abi})`);
  assert.equal(readRow(text, 1), 'grid: 80 x 20 cells');
  assert.deepEqual(
    text.getCellColor(0, 0),
    { fg: color.white, bg: color.blue },
    'the banner is a blue bar with white text',
  );
  assert.equal(machine.status, 'running');
});

await check('the glyphs step paints CP437 codes in yellow', () => {
  const { text, machine, clock } = makeSanity();
  release(machine, clock, 2);

  assert.equal(text.cell(0, 2), ' ', 'the run starts with code 0x20, the space');
  assert.equal(text.cell(1, 2), '!', 'then 0x21');
  assert.equal(text.cell(33, 2), 'A', '0x41 sits 33 cells along');
  assert.equal(text.cell(0, 3), String.fromCharCode(0x70), 'and the run wraps onto the next row');
  assert.equal(text.cell(15, 3), String.fromCharCode(0x7f), 'as far as 0x7F');
  assert.deepEqual(text.getCellColor(33, 2), { fg: color.yellow, bg: color.black });
});

await check('the frame step draws a double-line box the width of the grid', () => {
  const { text, machine, clock } = makeSanity();
  release(machine, clock, 3);

  assert.equal(text.cell(0, 4), String.fromCharCode(0xc9), 'a top-left corner');
  assert.equal(text.cell(79, 4), String.fromCharCode(0xbb), 'a top-right corner');
  assert.equal(text.cell(0, 18), String.fromCharCode(0xc8), 'a bottom-left corner');
  assert.equal(text.cell(79, 18), String.fromCharCode(0xbc), 'a bottom-right corner');
  assert.equal(text.cell(40, 18), String.fromCharCode(0xcd), 'an unbroken bottom edge');
  assert.equal(text.cell(3, 4), 's', 'and its title, inset from the corner');
  assert.deepEqual(text.getCellColor(0, 4), { fg: color.lightCyan, bg: color.black });
});

await check('the scroll step shifts the frame contents up one row', () => {
  const { text, machine, clock } = makeSanity();
  release(machine, clock, 4);

  assert.ok(readRow(text, 5).includes('line 02'), 'the first line scrolled off the top');
  assert.ok(readRow(text, 17).includes('line 14'), 'and the new line came in at the bottom');
  assert.equal(text.cell(0, 5), String.fromCharCode(0xba), 'the frame edge stayed put');
  assert.equal(text.cell(0, 17), String.fromCharCode(0xba), 'on both scrolled rows');
});

await check('the sanity kernel ends at a prompt and blinks its cursor', () => {
  const { text, machine, clock } = makeSanity();
  release(machine, clock, 5);

  const verdict = readRow(text, 17);
  assert.ok(
    verdict.startsWith(`${String.fromCharCode(0xba)} sanity: ok`),
    'the verdict sits on the last inside row',
  );
  assert.ok(!verdict.includes('rolled'), 'and the line it replaced is gone, not half overwritten');
  assert.equal(readRow(text, 19), `/>${String.fromCharCode(0xdb)}`, 'a prompt with a block cursor');
  assert.deepEqual(
    text.getCellColor(2, 19),
    { fg: color.black, bg: color.lightGray },
    'the cursor is an inverted cell',
  );

  clock.at = 5 * SANITY.stepMs + SANITY.blinkMs;
  machine.tick();
  assert.equal(readRow(text, 19), '/>', 'the cursor blinked off');
  assert.deepEqual(text.getCellColor(2, 19), { fg: color.white, bg: color.black });

  clock.at += SANITY.blinkMs;
  machine.tick();
  assert.equal(readRow(text, 19), `/>${String.fromCharCode(0xdb)}`, 'and back on');
  assert.equal(machine.status, 'running', 'a prompt is a machine waiting, not a halt');
});

/* ------------------------------------------------------------------- input */

group('os input');

/**
 * A window stub with a keyboard, so the console's line editor can attach without
 * a browser.
 *
 * @returns {{ window: Window, key: (key: string) => void }} the stub and the keyboard on it
 */
function makeKeyboard() {
  /** @type {Set<(event: KeyboardEvent) => void>} */
  const listeners = new Set();

  const target = {
    /**
     * @param {string} type the event type
     * @param {(event: KeyboardEvent) => void} listener the handler
     * @returns {void}
     */
    addEventListener(type, listener) {
      if (type === 'keydown') listeners.add(listener);
    },
    /**
     * @param {string} type the event type
     * @param {(event: KeyboardEvent) => void} listener the handler
     * @returns {void}
     */
    removeEventListener(type, listener) {
      if (type === 'keydown') listeners.delete(listener);
    },
  };

  return {
    window: /** @type {Window} */ (/** @type {unknown} */ (target)),
    key(key) {
      const event = /** @type {KeyboardEvent} */ (
        /** @type {unknown} */ ({
          key,
          ctrlKey: false,
          metaKey: false,
          isComposing: false,
          preventDefault() {},
        })
      );
      for (const listener of [...listeners]) listener(event);
    },
  };
}

/**
 * A console that can read: the text layer with a keyboard behind it.
 *
 * @returns {{ keyboard: { window: Window, key: (key: string) => void }, text: TextDisplay }} the console and its keyboard
 */
function makeInputConsole() {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
  text.layout(pageOf(640, 240));
  return { keyboard, text };
}

/** The caret cell of an 80x20 console's prompt, packed as `read_line` takes it. */
const PROMPT_ORIGIN = 4 | (19 << 16);

await check('read_line refuses a buffer outside memory and a zero capacity', () => {
  const { text } = makeInputConsole();
  const host = new Host({ memory: new Memory(), terminal: text });

  assert.throws(() => host.syscall(SYSCALL.read_line, 0x100000, 8, PROMPT_ORIGIN), RangeError);
  assert.throws(() => host.syscall(SYSCALL.read_line, 0x100, 0, PROMPT_ORIGIN), RangeError);
});

await check('read_line reports a console with no line editor', () => {
  const bare = new TextDisplay({ atlas: ATLAS });
  bare.layout(pageOf(640, 240));
  assert.equal(bare.canInput, false, 'a layer with no window has no keyboard');

  const host = new Host({ memory: new Memory(), terminal: bare });
  assert.equal(host.syscall(SYSCALL.read_line, 0x100, 16, PROMPT_ORIGIN), READ_LINE.unavailable);

  const recorder = new Host({ memory: new Memory(), terminal: makeRecorder().terminal });
  assert.equal(
    recorder.syscall(SYSCALL.read_line, 0x100, 16, PROMPT_ORIGIN),
    READ_LINE.unavailable,
    'a recorder terminal has no keyboard either',
  );
});

await check('read_line arms the editor at the caret and returns the typed line', async () => {
  const { keyboard, text } = makeInputConsole();
  const memory = new Memory();
  const host = new Host({ memory, terminal: text });
  const buffer = 0x200;

  assert.equal(host.syscall(SYSCALL.read_line, buffer, 64, PROMPT_ORIGIN), READ_LINE.waiting);
  assert.equal(text.inputActive, true, 'the console is reading a line');
  assert.equal(text.column, 4, 'at the column the kernel asked for');
  assert.equal(text.row, 19, 'and the row');

  keyboard.key('h');
  keyboard.key('i');
  assert.equal(text.cell(4, 19), 'h', 'the console echoes what is typed');
  assert.equal(text.cell(5, 19), 'i');
  assert.equal(
    host.syscall(SYSCALL.read_line, buffer, 64, PROMPT_ORIGIN),
    READ_LINE.waiting,
    'a line in progress is not a line',
  );

  keyboard.key('Enter');
  await Promise.resolve();
  assert.equal(host.syscall(SYSCALL.read_line, buffer, 64, PROMPT_ORIGIN), 2, 'two bytes arrived');
  assert.equal(memory.readString(buffer, 2), 'hi', 'as the CP437 cells the console drew');
  assert.equal(text.inputActive, false, 'the editor closed');

  assert.equal(
    host.syscall(SYSCALL.read_line, buffer, 64, PROMPT_ORIGIN),
    READ_LINE.waiting,
    'the next poll starts a new line',
  );
  assert.equal(text.inputActive, true);
  assert.equal(text.column, 4, 'back at the prompt');
});

await check('read_line reports a cancelled or empty line', async () => {
  const { keyboard, text } = makeInputConsole();
  const host = new Host({ memory: new Memory(), terminal: text });

  host.syscall(SYSCALL.read_line, 0x200, 32, PROMPT_ORIGIN);
  keyboard.key('x');
  keyboard.key('Escape');
  await Promise.resolve();
  assert.equal(host.syscall(SYSCALL.read_line, 0x200, 32, PROMPT_ORIGIN), READ_LINE.empty, 'Escape cancels the line');
  assert.equal(
    host.syscall(SYSCALL.read_line, 0x200, 32, PROMPT_ORIGIN),
    READ_LINE.waiting,
    'the next poll asks again',
  );

  keyboard.key('Enter');
  await Promise.resolve();
  assert.equal(
    host.syscall(SYSCALL.read_line, 0x200, 32, PROMPT_ORIGIN),
    READ_LINE.empty,
    'Enter on an empty line is an empty line, not a missing one',
  );
});

await check('the sanity kernel runs a typed line and asks for the next one', async () => {
  const { keyboard, text } = makeInputConsole();
  let clock = 0;
  const machine = new Machine({
    terminal: text,
    screen: new TextScreen({ text }),
    kernel: SANITY_KERNEL,
    now: () => clock,
    vfs: devTree(),
  });
  machine.boot();

  for (let step = 1; step <= 5; step += 1) {
    clock = step * SANITY.stepMs;
    machine.tick();
  }
  assert.equal(readRow(text, 19), `/>${String.fromCharCode(0xdb)}`, 'the prompt is up');

  machine.tick();
  assert.equal(text.inputActive, true, 'and it is reading, instead of blinking');

  keyboard.key('d');
  keyboard.key('i');
  keyboard.key('r');
  keyboard.key('Enter');
  await Promise.resolve();
  machine.tick();

  assert.equal(readRow(text, 15), '/>dir', 'the prompt and the typed line scrolled up together');
  assert.equal(readRow(text, 16), 'dev', 'the command ran');
  assert.equal(readRow(text, 17), 'home');
  assert.equal(readRow(text, 18), 'empty');
  assert.equal(readRow(text, 19), '/>', 'and the prompt is back');
  assert.equal(text.inputActive, false, 'the shell answers before the next read');

  machine.tick();
  assert.equal(text.inputActive, true, 'the next line is being read');
  assert.equal(machine.status, 'running', 'a prompt is a machine waiting, not a halt');
});

await check('the compiled kernel reads a line the way the JavaScript kernel does', async () => {
  const jsClock = { at: 0 };
  const wasmClock = { at: 0 };
  const jsInput = makeInputConsole();
  const wasmInput = makeInputConsole();
  const js = new Machine({
    terminal: jsInput.text,
    screen: new TextScreen({ text: jsInput.text }),
    kernel: SANITY_KERNEL,
    now: () => jsClock.at,
  });
  const compiled = bootCompiled(wasmInput, wasmClock);

  js.boot();
  await typeSanity(compiled, wasmInput);
  for (let step = 1; step <= 5; step += 1) {
    jsClock.at = step * SANITY.stepMs;
    wasmClock.at = jsClock.at;
    js.tick();
    compiled.tick();
  }

  js.tick();
  compiled.tick();
  compiled.tick();
  assert.equal(wasmInput.text.inputActive, true, 'the compiled kernel arms the console editor too');

  for (const key of ['h', 'i', '!']) {
    jsInput.keyboard.key(key);
    wasmInput.keyboard.key(key);
  }
  jsInput.keyboard.key('Enter');
  wasmInput.keyboard.key('Enter');
  await Promise.resolve();
  js.tick();
  compiled.tick();

  for (let row = 0; row < jsInput.text.rows; row += 1) {
    assert.equal(
      readRow(wasmInput.text, row),
      readRow(jsInput.text, row),
      `row ${row} matches after the line`,
    );
  }
  const echoed = readRows(jsInput.text).indexOf('/>hi!');
  assert.ok(echoed >= 0, 'the typed line is on screen after its prompt');
  assert.equal(readRow(wasmInput.text, echoed), '/>hi!', 'and the compiled kernel put it there too');
  assert.deepEqual(
    wasmInput.text.getCellColor(4, 19),
    jsInput.text.getCellColor(4, 19),
    'and agree on the prompt colors',
  );
});

/* ------------------------------------------------------------------- shell */

group('os shell');

/**
 * A machine at its prompt, ready for a command: the sanity run stepped to the
 * end, with a keyboard behind the console.
 *
 * @returns {{ keyboard: { window: Window, key: (key: string) => void }, text: TextDisplay, machine: Machine, clock: { at: number } }} the console, its machine and the fake clock
 */
function makePrompt() {
  const { keyboard, text } = makeInputConsole();
  const clock = { at: 0 };
  const machine = new Machine({
    terminal: text,
    screen: new TextScreen({ text }),
    kernel: SANITY_KERNEL,
    now: () => clock.at,
    vfs: devTree(),
  });
  machine.boot();
  for (let step = 1; step <= 5; step += 1) {
    clock.at = step * SANITY.stepMs;
    machine.tick();
  }
  machine.tick();
  return { keyboard, text, machine, clock };
}

/**
 * Type a line at the prompt and run it, the way a person would: every key, then
 * Enter, then two units of machine time — one that runs the line and puts the
 * prompt back, and one that hands the caret to the editor for the next command.
 *
 * @param {{ keyboard: { key: (key: string) => void }, machine: Machine }} prompt the machine at its prompt
 * @param {string} line what to type
 * @returns {Promise<void>} resolves once the shell has answered and is reading again
 */
async function typeLine(prompt, line) {
  for (const key of line) prompt.keyboard.key(key);
  prompt.keyboard.key('Enter');
  await Promise.resolve();
  prompt.machine.tick();
  prompt.machine.tick();
}

/**
 * The rows whose text contains `value`, so a check can follow output as the
 * console scrolls instead of pinning it to a row number.
 *
 * @param {TextDisplay} text the console to read
 * @param {string} value the text to look for
 * @returns {number[]} the rows that hold it
 */
function rowsWith(text, value) {
  return readRows(text).flatMap((row, index) => (row.includes(value) ? [index] : []));
}

await check('write_cells prints cells at the console caret', () => {
  const recorder = makeRecorder();
  const memory = new Memory();
  const host = new Host({ memory, terminal: recorder.terminal });
  memory.writeBytes(0x300, [0x41, 0x42, 0x0a]);

  assert.equal(host.syscall(SYSCALL.write_cells, 0x300, 3), 3);
  assert.deepEqual(recorder.lines, ['AB\n'], 'the cells are printed as cells, not decoded');

  assert.equal(host.syscall(SYSCALL.write_cells, 0x300, 0), 0, 'an empty run prints nothing');
  assert.deepEqual(recorder.lines, ['AB\n']);
  assert.throws(() => host.syscall(SYSCALL.write_cells, 0x100000, 2), RangeError);
});

await check('CD moves the prompt into a directory, and keeps the name as typed', async () => {
  const prompt = makePrompt();
  await typeLine(prompt, 'cd dev');

  assert.equal(readRow(prompt.text, 19), '/dev>', 'the prompt shows the new path');
  assert.equal(prompt.text.inputActive, true, 'and the next line is already being read');

  await typeLine(prompt, 'cd /home/trey');
  assert.equal(readRow(prompt.text, 19), '/home/trey>', 'a mixed-case name survives, because the VFS is case-sensitive');
});

await check('CD with no argument prints the current directory', async () => {
  const prompt = makePrompt();
  await typeLine(prompt, 'CD');

  assert.equal(readRow(prompt.text, 18), '/', 'the path is printed above the prompt, with no drive letter');
  assert.equal(readRow(prompt.text, 19), '/>');

  await typeLine(prompt, 'cd dev');
  await typeLine(prompt, 'cd');
  assert.equal(readRow(prompt.text, 18), '/dev', 'and it follows the prompt');
});

await check('CD walks up and back to the root', async () => {
  const prompt = makePrompt();
  await typeLine(prompt, 'cd dev');
  assert.equal(readRow(prompt.text, 19), '/dev>');

  await typeLine(prompt, 'cd ..');
  assert.equal(readRow(prompt.text, 19), '/>', '`..` drops one level');

  await typeLine(prompt, 'cd ..');
  assert.equal(readRow(prompt.text, 19), '/>', 'and the root stays the root');

  await typeLine(prompt, 'cd /dev');
  assert.equal(readRow(prompt.text, 19), '/dev>', 'a leading `/` starts from the root');

  await typeLine(prompt, 'cd /');
  assert.equal(readRow(prompt.text, 19), '/>');
});

await check('CD answers the filesystem when the path is not there', async () => {
  const prompt = makePrompt();
  await typeLine(prompt, 'cd nope');
  assert.equal(readRow(prompt.text, 19), '/>', 'the prompt stayed where it was');
  assert.deepEqual(rowsWith(prompt.text, 'cannot cd: -2'), [18], '-2: not found');

  await typeLine(prompt, 'cd /dev/console');
  assert.equal(readRow(prompt.text, 19), '/>', 'a file is not a directory');
  assert.deepEqual(rowsWith(prompt.text, 'cannot cd: -3'), [18], '-3: not a directory');
});

await check('DIR lists the names in the directory, and nothing else', async () => {
  const prompt = makePrompt();
  await typeLine(prompt, 'dir');

  assert.equal(readRow(prompt.text, 15), '/>dir');
  assert.equal(readRow(prompt.text, 16), 'dev');
  assert.equal(readRow(prompt.text, 17), 'home');
  assert.equal(readRow(prompt.text, 18), 'empty');
  assert.equal(readRow(prompt.text, 19), '/>');
  assert.deepEqual(rowsWith(prompt.text, ' Directory of'), [], 'no DOS header any more');
  assert.deepEqual(rowsWith(prompt.text, '(no files)'), [], 'and no invented entry');

  await typeLine(prompt, 'cd dev');
  await typeLine(prompt, 'dir');
  assert.equal(readRow(prompt.text, 16), '/dev>dir', 'the listing follows the prompt');
  assert.equal(readRow(prompt.text, 17), 'console');
  assert.equal(readRow(prompt.text, 18), 'null');
  assert.equal(readRow(prompt.text, 19), '/dev>');
});

await check('DIR on an empty directory prints nothing and is not an error', async () => {
  const prompt = makePrompt();
  await typeLine(prompt, 'cd /empty');
  await typeLine(prompt, 'dir');

  assert.equal(readRow(prompt.text, 18), '/empty>dir', 'the prompt and the line scrolled up together');
  assert.equal(readRow(prompt.text, 19), '/empty>', 'and the prompt came straight back');
  assert.deepEqual(rowsWith(prompt.text, 'cannot'), [], 'an empty listing is not a failure');
});

await check('an unknown command says so, and a command is read regardless of case', async () => {
  const unknown = makePrompt();
  await typeLine(unknown, 'foo');
  assert.equal(readRow(unknown.text, 18), 'Bad command or file name');

  const mixed = makePrompt();
  await typeLine(mixed, 'dIr');
  assert.deepEqual(rowsWith(mixed.text, 'dev'), [16], 'the mixed-case command ran');
  assert.deepEqual(rowsWith(mixed.text, 'Bad command'), [], 'and nothing complained');
});

await check('an empty line asks again without a complaint', async () => {
  const prompt = makePrompt();
  await typeLine(prompt, '');

  assert.equal(readRow(prompt.text, 19), '/>', 'the prompt is back');
  assert.deepEqual(rowsWith(prompt.text, 'Bad command'), [], 'and nothing complained');
  assert.equal(prompt.text.inputActive, true);
});

await check('the compiled kernel runs the same commands as the JavaScript one', async () => {
  const js = makePrompt();
  const compiledInput = makeInputConsole();
  const wasmClock = { at: 0 };
  const compiled = bootCompiled(compiledInput, wasmClock);

  await typeSanity(compiled, compiledInput);
  for (let step = 1; step <= 5; step += 1) {
    wasmClock.at = step * SANITY.stepMs;
    compiled.tick();
  }
  compiled.tick();
  compiled.tick();

  for (const line of ['cd dev', 'dir', 'nope', 'cd ..']) {
    await typeLine(js, line);
    for (const key of line) compiledInput.keyboard.key(key);
    compiledInput.keyboard.key('Enter');
    await Promise.resolve();
    compiled.tick();
    compiled.tick();
  }

  // The compiled shell had to be typed at to start the demo, so its scrollback
  // sits one line below the JavaScript kernel's. What has to match is the answer
  // to the commands, which is the bottom of the screen.
  for (let row = js.text.rows - 3; row < js.text.rows; row += 1) {
    assert.equal(
      readRow(compiledInput.text, row),
      readRow(js.text, row),
      `row ${row} matches after the commands`,
    );
  }
  assert.equal(readRow(compiledInput.text, 19), '/>');
});

report();
