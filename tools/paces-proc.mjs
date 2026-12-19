/**
 * `/dev/proc` paces: the real device (`src/fs/providers/proc.js`) over real
 * programs, run with Node's `child_process` in `tools/proc-transport.mjs` as
 * the desktop's bridge runs them. The program is Node itself, given a script
 * with `-e`, so every check runs the same on every system.
 *
 * Run by `npm run paces`, or alone with `node tools/paces-proc.mjs`.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check, group, report } from './paces-fixtures.mjs';
import { nodeProc } from './proc-transport.mjs';
import { DEVICES } from '../src/fs/providers/console.js';
import { MemoryProvider } from '../src/fs/providers/memory.js';
import { ProcProvider } from '../src/fs/providers/proc.js';
import { createRoot } from '../src/fs/root.js';
import { OPEN, STATUS } from '../src/fs/status.js';
import { Vfs } from '../src/fs/vfs.js';
import { Host, Machine, Memory, SYSCALL } from '../src/os/index.js';
import { COG_LIBRARY } from '../src/cog/kernel.js';
import { SEED_FILES } from '../src/cog/programs.js';
import { readFileSync } from 'node:fs';
import { compiledKernel } from './cog-transcripts.mjs';
import { stripHeader } from './app-config.mjs';

/** Read and write, as `open-input-output-file` opens `ctl`. */
const BOTH = OPEN.read | OPEN.write;

/** Write, starting the file again, as `call-with-output-file` opens one. */
const FRESH = OPEN.write | OPEN.create | OPEN.truncate;

/** @param {string} text UTF-8 text @returns {Uint8Array} its bytes */
const bytes = (text) => new TextEncoder().encode(text);

/** @param {Uint8Array} data bytes @returns {string} them as text, line breaks as `\n` */
const text = (data) => new TextDecoder().decode(data).replace(/\r\n/gu, '\n');

/** The folders the checks made, removed at the end. */
const folders = /** @type {string[]} */ ([]);

/** @returns {string} a fresh folder for programs to start in */
function folder() {
  const made = mkdtempSync(join(tmpdir(), 'wdos-proc-'));
  folders.push(made);
  return made;
}

/**
 * A table with `/dev/proc` mounted over real programs, `node` the one allowed.
 *
 * @param {Partial<ConstructorParameters<typeof ProcProvider>[0]>} [options] the device's options
 * @param {string} [start] where programs start
 * @returns {{ vfs: Vfs, proc: ReturnType<typeof nodeProc>, device: ProcProvider, start: string }} the table, transport and device
 */
function mounted(options = {}, start = folder()) {
  const proc = nodeProc({ node: process.execPath }, start);
  const device = new ProcProvider({ transport: proc, ...options });
  const vfs = new Vfs().mount('/', new MemoryProvider({ now: () => 0 })).mount('/dev/proc', device);
  return { vfs, proc, device, start };
}

/**
 * Open a path, and insist it opened.
 *
 * @param {Vfs} vfs the table
 * @param {string} path what to open
 * @param {number} flags bits from {@link OPEN}
 * @returns {Promise<number>} the handle
 */
async function opened(vfs, path, flags) {
  const handle = await vfs.open(path, flags);
  assert.ok(handle >= 0, `${path} opens (${String(handle)})`);
  return handle;
}

/**
 * Everything a handle reads, to its end.
 *
 * @param {Vfs} vfs the table
 * @param {number} handle the open handle
 * @param {number} [size=64] how much each read asks for
 * @returns {Promise<string>} the text
 */
async function drain(vfs, handle, size = 64) {
  const buffer = new Uint8Array(size);
  let out = '';
  for (;;) {
    const count = await vfs.read(handle, buffer);
    assert.ok(count >= 0, `a read answers bytes (${String(count)})`);
    if (count === 0) return out;
    out += text(buffer.subarray(0, count));
  }
}

/**
 * A whole file's text: open, read, close.
 *
 * @param {Vfs} vfs the table
 * @param {string} path the file
 * @returns {Promise<string>} its text
 */
async function cat(vfs, path) {
  const handle = await opened(vfs, path, OPEN.read);
  const out = await drain(vfs, handle);
  await vfs.close(handle);
  return out;
}

/**
 * Write to an open handle, and insist all of it was taken.
 *
 * @param {Vfs} vfs the table
 * @param {number} handle the handle
 * @param {string} content the text
 */
async function say(vfs, handle, content) {
  const data = bytes(content);
  assert.equal(await vfs.write(handle, data), data.length, `the write of ${JSON.stringify(content)} is taken`);
}

/**
 * A run: `clone` opened, its number read, and `ctl`'s lines said.
 *
 * @param {Vfs} vfs the table
 * @param {string[]} lines `ctl` lines, such as `program node`
 * @returns {Promise<{ ctl: number, dir: string }>} the held `ctl` and the folder
 */
async function run(vfs, lines) {
  const ctl = await opened(vfs, '/dev/proc/clone', BOTH);
  const n = await drain(vfs, ctl, 16);
  if (lines.length > 0) await say(vfs, ctl, lines.map((line) => `${line}\n`).join(''));
  return { ctl, dir: `/dev/proc/${n}/` };
}

/**
 * `ctl` lines that run `node -e script`.
 *
 * @param {string} script the program's JavaScript
 * @returns {string[]} the lines
 */
const node = (script) => ['program node', 'arg -e', `arg ${script}`];

/**
 * Wait until `test` holds, for up to five seconds.
 *
 * @param {() => boolean | Promise<boolean>} test what to wait for
 * @returns {Promise<boolean>} whether it held
 */
async function until(test) {
  for (const start = Date.now(); Date.now() - start < 5000; ) {
    if (await test()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
}

/**
 * The names a folder lists.
 *
 * @param {Vfs} vfs the table
 * @param {string} path the folder
 * @returns {Promise<string[]>} its names, `.` and `..` left out
 */
async function listed(vfs, path) {
  const handle = await opened(vfs, path, OPEN.read);
  /** @type {string[]} */
  const names = [];
  const buffer = new Uint8Array(64);
  for (let index = 0; ; index += 1) {
    const count = await vfs.scan(handle, index, buffer);
    if (count <= 0) break;
    names.push(new TextDecoder().decode(buffer.subarray(0, count)));
  }
  await vfs.close(handle);
  return names.filter((name) => name !== '.' && name !== '..');
}

group('proc');

await check('the device is at /dev/proc where a transport is given, and only there', async () => {
  const proc = nodeProc({ node: process.execPath }, folder());
  const vfs = createRoot({ seed: false, proc });
  assert.deepEqual(await listed(vfs, '/dev'), [...DEVICES, 'snd', 'clipboard', 'toast', 'hash', 'inflate', 'proc']);
  assert.deepEqual(await listed(vfs, '/dev/proc'), ['clone']);
  const without = createRoot({ seed: false });
  assert.ok(!(await listed(without, '/dev')).includes('proc'));
  assert.equal(await without.open('/dev/proc/clone', BOTH), STATUS.notFound);
});

await check('clone makes a numbered folder of six files, and numbers are never reused', async () => {
  const { vfs, device } = mounted();
  const first = await run(vfs, []);
  assert.equal(first.dir, '/dev/proc/1/');
  assert.deepEqual(await listed(vfs, '/dev/proc'), ['clone', '1']);
  assert.deepEqual(await listed(vfs, '/dev/proc/1'), ['ctl', 'stdin', 'stdout', 'stderr', 'status', 'wait']);
  assert.equal(await cat(vfs, '/dev/proc/1/status'), 'ready');
  await vfs.close(first.ctl);
  assert.equal(device.openRuns, 0, 'the last handle let it go');
  assert.equal(await vfs.open('/dev/proc/1/ctl', OPEN.read), STATUS.notFound);
  const second = await run(vfs, []);
  assert.equal(second.dir, '/dev/proc/2/');
  await vfs.close(second.ctl);
});

await check("ctl's grammar: taken whole or not at all, an arg is the rest of its line, and nothing changes once started", async () => {
  const { vfs, proc } = mounted();
  const { ctl, dir } = await run(vfs, []);
  assert.equal(await vfs.write(ctl, bytes('program node\nbogus\n')), STATUS.invalid, 'a line the device does not know');
  assert.equal(await vfs.write(ctl, bytes('program ../node\n')), STATUS.invalid, 'a name that climbs');
  assert.equal(await vfs.write(ctl, bytes('program a/b\n')), STATUS.invalid);
  assert.equal(await vfs.write(ctl, bytes('kill now\n')), STATUS.invalid);
  await say(vfs, ctl, 'kill\n');
  await say(vfs, ctl, 'Program node\n'.toLowerCase());
  await say(vfs, ctl, 'arg -e\r\narg process.stdout.write(JSON.stringify(process.argv.slice(1)))\narg   two  spaces \narg\narg \n');
  const out = await opened(vfs, `${dir}stdout`, OPEN.read);
  assert.deepEqual(JSON.parse(await drain(vfs, out)), ['  two  spaces ', '', '']);
  assert.match(proc.calls[0] ?? '', /^start node /u, 'the start was the first call: nothing before it reached the transport');
  assert.equal(await vfs.write(ctl, bytes('arg late\n')), STATUS.invalid, 'arg once started');
  assert.equal(await vfs.write(ctl, bytes('program node\n')), STATUS.invalid, 'program once started');
  await vfs.close(out);
  await vfs.close(ctl);
});

await check('input written before the start goes first, then what is written after, then end of file', async () => {
  const { vfs } = mounted();
  const { ctl, dir } = await run(vfs, node("process.stdin.on('data', (d) => process.stdout.write(d)).on('end', () => console.log('[end]'))"));
  const input = await opened(vfs, `${dir}stdin`, FRESH);
  await say(vfs, input, 'pear\n');
  const out = await opened(vfs, `${dir}stdout`, OPEN.read);
  await say(vfs, input, 'apple\n');
  await vfs.close(input);
  assert.equal(await drain(vfs, out), 'pear\napple\n[end]\n');
  await vfs.close(out);
  assert.equal(await cat(vfs, `${dir}wait`), 'exit 0', 'wait reads once the program has ended');
  assert.equal(await cat(vfs, `${dir}status`), 'exit 0');
  assert.equal(await cat(vfs, `${dir}stderr`), '');
  assert.equal(await vfs.open(`${dir}stdin`, OPEN.write), STATUS.invalid, 'standard input is closed for good');
  await vfs.close(ctl);
});

await check('with no stdin open at the start, the program reads end of file at once', async () => {
  const { vfs, proc } = mounted();
  const { ctl, dir } = await run(vfs, node("let n = 0; process.stdin.on('data', (d) => { n += d.length; }).on('end', () => console.log(n))"));
  const input = await opened(vfs, `${dir}stdin`, FRESH);
  await say(vfs, input, 'abc');
  await vfs.close(input);
  assert.equal(await cat(vfs, `${dir}stdout`), '3\n');
  assert.match(proc.calls.find((call) => call.startsWith('start')) ?? '', / closed$/u, 'closed at the start');
  await vfs.close(ctl);
});

await check('a start that fails is -7 at the open, status says why, and the run stays readable', async () => {
  const { vfs } = mounted();
  const nothing = await run(vfs, []);
  assert.equal(await vfs.open(`${nothing.dir}stdout`, OPEN.read), STATUS.invalid, 'no program');
  assert.equal(await cat(vfs, `${nothing.dir}status`), 'error no program: write "program <name>" to ctl first');
  assert.equal(await cat(vfs, `${nothing.dir}wait`), 'error no program: write "program <name>" to ctl first');
  assert.equal(await vfs.write(nothing.ctl, bytes('program node\n')), STATUS.invalid, 'a run starts once');
  await vfs.close(nothing.ctl);

  const refused = await run(vfs, ['program cmd']);
  assert.equal(await vfs.open(`${refused.dir}stdout`, OPEN.read), STATUS.invalid);
  assert.equal(await cat(vfs, `${refused.dir}status`), 'error cmd is not allowed to run (see programs.json)');
  await vfs.close(refused.ctl);
});

await check('the error output and the exit code, with stderr opened before the start waiting for it', async () => {
  const { vfs } = mounted();
  const { ctl, dir } = await run(vfs, node("console.log('out'); console.error('oops'); process.exit(3)"));
  const early = vfs.open(`${dir}stderr`, OPEN.read);
  const out = await opened(vfs, `${dir}stdout`, OPEN.read);
  const errors = await early;
  assert.ok(errors >= 0, 'stderr opened once stdout started the program');
  assert.equal(await drain(vfs, out), 'out\n');
  assert.equal(await drain(vfs, errors), 'oops\n');
  assert.equal(await cat(vfs, `${dir}wait`), 'exit 3', 'wait says the code');
  await vfs.close(out);
  await vfs.close(errors);
  await vfs.close(ctl);
});

await check('output is read as it comes, before the program has finished', async () => {
  const { vfs } = mounted();
  const { ctl, dir } = await run(vfs, node("console.log('ready'); process.stdin.once('data', (d) => { console.log('got ' + d.toString().trim()); process.exit(0); })"));
  const input = await opened(vfs, `${dir}stdin`, FRESH);
  const out = await opened(vfs, `${dir}stdout`, OPEN.read);
  const buffer = new Uint8Array(64);
  const first = await vfs.read(out, buffer);
  assert.equal(text(buffer.subarray(0, first)), 'ready\n', 'the first line, while the program waits for input');
  assert.equal(await cat(vfs, `${dir}status`), 'running');
  await say(vfs, input, 'x\n');
  assert.equal(await drain(vfs, out), 'got x\n');
  await vfs.close(input);
  await vfs.close(out);
  await vfs.close(ctl);
});

await check('kill stops a program, its output ends, and status says killed', async () => {
  const { vfs, proc } = mounted();
  const { ctl, dir } = await run(vfs, node("console.log('up'); setInterval(() => {}, 1000)"));
  const out = await opened(vfs, `${dir}stdout`, OPEN.read);
  const buffer = new Uint8Array(64);
  assert.equal(text(buffer.subarray(0, await vfs.read(out, buffer))), 'up\n');
  const waiting = vfs.open(`${dir}wait`, OPEN.read);
  await say(vfs, ctl, 'kill\n');
  assert.equal(await drain(vfs, out), '', 'the output ends');
  const wait = await waiting;
  assert.ok(wait >= 0, 'the wait ends with the program');
  assert.equal(await drain(vfs, wait), 'killed');
  await vfs.close(wait);
  assert.equal(await cat(vfs, `${dir}status`), 'killed');
  assert.equal(proc.running(), 0);
  await vfs.close(out);
  await vfs.close(ctl);
});

await check('the last handle let go kills a program still running, and its folder is gone', async () => {
  const { vfs, proc, device } = mounted();
  const { ctl, dir } = await run(vfs, node('setInterval(() => {}, 1000)'));
  const out = await opened(vfs, `${dir}stdout`, OPEN.read);
  assert.equal(proc.running(), 1);
  await vfs.close(ctl);
  assert.equal(proc.running(), 1, 'stdout still holds it');
  await vfs.close(out);
  assert.equal(device.openRuns, 0);
  assert.ok(await until(() => proc.running() === 0 && proc.open_() === 0), 'killed and let go');
  assert.equal(await vfs.open(`${dir}status`, OPEN.read), STATUS.notFound);
});

await check('the limits: sixteen runs, and stdin before the start', async () => {
  const { vfs } = mounted({ limit: 8 });
  const held = [];
  for (let i = 0; i < 16; i += 1) held.push(await run(vfs, []));
  assert.equal(await vfs.open('/dev/proc/clone', BOTH), STATUS.noSpace, 'a seventeenth');
  for (const { ctl } of held) await vfs.close(ctl);
  const { ctl, dir } = await run(vfs, []);
  const input = await opened(vfs, `${dir}stdin`, FRESH);
  assert.equal(await vfs.write(input, bytes('12345678')), 8);
  assert.equal(await vfs.write(input, bytes('9')), STATUS.noSpace, 'past the limit');
  const both = await opened(vfs, `${dir}stdin`, OPEN.read | OPEN.write);
  assert.equal(await vfs.read(both, new Uint8Array(4)), STATUS.invalid, 'stdin opens as open-input-output-file opens it, but is not read');
  await vfs.close(both);
  assert.equal(await vfs.open(`${dir}stdin`, OPEN.read), STATUS.invalid, 'nor opened only to read');
  assert.equal(await vfs.open(`${dir}stdout`, OPEN.write), STATUS.invalid, 'stdout is not written');
  await vfs.close(input);
  await vfs.close(ctl);
});

await check('a program that writes more than is read waits, and every byte arrives', async () => {
  const { vfs } = mounted();
  const { ctl, dir } = await run(vfs, node("process.stdout.write('x'.repeat(1 << 20)); console.log('|done')"));
  const out = await opened(vfs, `${dir}stdout`, OPEN.read);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const all = await drain(vfs, out, 4096);
  assert.equal(all.length, (1 << 20) + 6);
  assert.ok(all.endsWith('x|done\n'));
  await vfs.close(out);
  await vfs.close(ctl);
});

await check('error output read after the output ends does not leave the program waiting', async () => {
  const { vfs } = mounted();
  const { ctl, dir } = await run(vfs, node("process.stderr.write('e'.repeat(1 << 20)); console.log('out')"));
  const out = await opened(vfs, `${dir}stdout`, OPEN.read);
  assert.equal(await drain(vfs, out), 'out\n', 'the output ends while its error output waits to be read');
  const errors = await opened(vfs, `${dir}stderr`, OPEN.read);
  assert.equal((await drain(vfs, errors, 65536)).length, 1 << 20);
  assert.equal(await cat(vfs, `${dir}wait`), 'exit 0');
  await vfs.close(errors);
  await vfs.close(out);
  await vfs.close(ctl);
});

await check('a program starts in the folder it is given', async () => {
  const start = folder();
  writeFileSync(join(start, 'here.txt'), 'in the start folder\n');
  const { vfs } = mounted({}, start);
  const { ctl, dir } = await run(vfs, node("process.stdout.write(require('fs').readFileSync('here.txt', 'utf8'))"));
  assert.equal(await cat(vfs, `${dir}stdout`), 'in the start folder\n');
  await vfs.close(ctl);
});

await check("a program is run and read through a machine's own syscalls", async () => {
  const { vfs } = mounted();
  const memory = new Memory();
  const machine = new Host({ memory, terminal: { print() {}, clear() {} }, vfs });
  memory.writeBytes(0x100, [...bytes('/dev/proc/clone'), 0]);
  const ctl = machine.syscall(SYSCALL.open, 0x100, BOTH);
  assert.ok(ctl >= 0, 'clone opens at once');
  const command = bytes(node("console.log(6 * 7)").map((line) => `${line}\n`).join(''));
  memory.writeBytes(0x300, [...command]);
  assert.equal(machine.syscall(SYSCALL.write_file, ctl, 0x300, command.length), command.length);
  memory.writeBytes(0x100, [...bytes('/dev/proc/1/stdout'), 0]);
  assert.equal(machine.syscall(SYSCALL.open, 0x100, OPEN.read), STATUS.pending, 'stdout starts the program, so the kernel asks again');
  let out = /** @type {number} */ (STATUS.pending);
  for (let tries = 0; tries < 200 && out === STATUS.pending; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    out = machine.syscall(SYSCALL.open, 0x100, OPEN.read);
  }
  assert.ok(out >= 0, `and the retry finds it (${String(out)})`);
  let count = /** @type {number} */ (STATUS.pending);
  for (let tries = 0; tries < 200 && count === STATUS.pending; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    count = machine.syscall(SYSCALL.read, out, 0x200, 64);
  }
  assert.equal(text(memory.readBytes(0x200, count)), '42\n');
  machine.syscall(SYSCALL.close, out);
  machine.syscall(SYSCALL.close, ctl);
});

/**
 * Type lines at a compiled REPL whose `/dev/proc` runs real programs, `node`
 * the one allowed, and answer what it printed once the last line was read.
 *
 * @param {string[]} lines what to type, in order
 * @param {string} [start] where programs start
 * @returns {Promise<{ shown: string, proc: ReturnType<typeof nodeProc> }>} the screen's text, banner aside, and the transport
 */
async function typed(lines, start = folder()) {
  const queue = [...lines];
  let output = '';
  let drained = false;
  const terminal = {
    canInput: true,
    column: 0,
    row: 0,
    /** @param {string} printed */
    print(printed) {
      output += printed;
    },
    clear() {},
    input() {
      const next = queue.shift();
      if (next !== undefined) return Promise.resolve(next);
      drained = true;
      return new Promise(() => {});
    },
  };
  /** @type {Machine | undefined} */
  let machine;
  const seed = COG_LIBRARY.filter((file) => file.startsWith('lib/')).map(
    (file) => /** @type {const} */ ([`/${file}`, readFileSync(file, 'utf8')]),
  );
  const proc = nodeProc({ node: process.execPath }, start);
  const vfs = createRoot({
    sink: (printed) => /** @type {Machine} */ (machine).host.printCells(printed),
    seed: [...SEED_FILES, ...seed],
    proc,
  });
  /** @type {import('../src/wasm/repl-worker-kernel.js').WorkerPort[]} */
  const ports = [];
  machine = new Machine({ terminal, vfs, kernel: compiledKernel(true, ports) });
  machine.boot();
  try {
    const begun = Date.now();
    while (!drained && machine.status === 'running' && Date.now() - begun < 60000) {
      machine.tick();
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    assert.ok(drained, output);
    return { shown: stripHeader(output), proc };
  } finally {
    await Promise.all(ports.map((port) => port.terminate()));
  }
}

/** @param {string} script JavaScript @returns {string} it as a Lisp string literal */
const lisp = (script) => JSON.stringify(script);

group('proc library');

await check("(require 'proc): run-program answers the output, run-program/input gives input, and a failure says why", async () => {
  const start = folder();
  writeFileSync(join(start, 'here.txt'), 'from /home\n');
  const why = (/** @type {string} */ form) => `(display (guard (e (#t (list "E" (error-object-message e)))) ${form}))`;
  const { shown, proc } = await typed([
    "(require 'proc)",
    `(write (run-program "node" "-e" ${lisp("console.log(6 * 7)")}))`,
    `(write (run-program/input "pear\napple\n" "Node" "-e" ${lisp("let s = ''; process.stdin.on('data', (d) => { s += d; }).on('end', () => process.stdout.write(s.split(String.fromCharCode(10)).filter(Boolean).sort().join(',')))")}))`,
    `(write (run-program "node" "-e" ${lisp("process.stdout.write(require('fs').readFileSync('here.txt', 'utf8'))")}))`,
    `(write (run-program "node" "-e" ${lisp("process.stdout.write(JSON.stringify(process.argv.slice(1)))")} "  spaced " "" "a;b|c"))`,
    why(`(run-program "node" "-e" ${lisp("console.error('it went wrong'); process.exit(4)")})`),
    why('(run-program "cmd" "/c" "dir")'),
    why('(run-program "node" "two\nlines")'),
    '(display (list "LEFT" (directory-list "/dev/proc")))',
  ], start);
  assert.ok(shown.includes('"42\\n"'), shown);
  assert.ok(shown.includes('"apple,pear"'), shown);
  assert.ok(shown.includes('"from /home\\n"'), shown);
  assert.ok(shown.includes('"[\\"  spaced \\",\\"\\",\\"a;b|c\\"]"'), shown);
  assert.ok(shown.includes('(E run-program: node exited with 4: it went wrong)'), shown);
  assert.ok(shown.includes('(E run-program: cmd: cmd is not allowed to run (see programs.json))'), shown);
  assert.ok(shown.includes('(E run-program: an argument must be a string on one line)'), shown);
  assert.ok(shown.includes('(LEFT (clone))'), shown);
  assert.equal(proc.running(), 0);
  assert.equal(proc.open_(), 0, 'every run was let go');
});

await check('process-start: output read as it comes, input written while it runs, wait, kill and close', async () => {
  const { shown, proc } = await typed([
    "(require 'proc)",
    `(define p (process-start "node" "-e" ${lisp("console.log('ready'); process.stdin.on('data', (d) => console.log('got ' + d.toString().trim())).on('end', () => process.exit(7))")}))`,
    '(display (list "NAME" (process-name p) (process? p) (process? 1) p))',
    '(display (list "FIRST" (read-line (process-output p))))',
    '(write-string "x\n" (process-input p))',
    '(display (list "SECOND" (read-line (process-output p))))',
    '(close-port (process-input p))',
    '(display (list "WAIT" (process-wait p) (eof-object? (read-line (process-output p)))))',
    '(process-close p)',
    '(process-close p)',
    `(define q (process-start "node" "-e" ${lisp("console.log('up'); setInterval(() => {}, 1000)")}))`,
    '(read-line (process-output q))',
    '(process-kill q)',
    '(display (list "KILLED" (process-wait q)))',
    '(process-close q)',
    `(define r (process-start "node" "-e" ${lisp("setInterval(() => {}, 1000)")}))`,
    '(process-close r)',
    '(display (guard (e (#t (list "E" (error-object-message e)))) (process-wait r)))',
    '(display (list "LEFT" (directory-list "/dev/proc")))',
  ]);
  assert.ok(!shown.includes('error:'), shown);
  assert.ok(shown.includes('(NAME node #t #f #<process>)'), shown);
  assert.ok(shown.includes('(FIRST ready)'), shown);
  assert.ok(shown.includes('(SECOND got x)'), shown);
  assert.ok(shown.includes('(WAIT 7 #t)'), shown);
  assert.ok(shown.includes('(KILLED #f)'), shown);
  assert.ok(shown.includes('(E process-wait: the process is closed)'), shown);
  assert.ok(shown.includes('(LEFT (clone))'), shown);
  assert.ok(await until(() => proc.running() === 0 && proc.open_() === 0), 'nothing left running');
});

for (const made of folders) {
  try {
    rmSync(made, { recursive: true, force: true });
  } catch {
    // A folder Windows still holds is left for the system's own cleanup.
  }
}
report();
