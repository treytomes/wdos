/** Page-frame waits and the VM's full-width monotonic clock. */
import assert from 'node:assert/strict';
import { ABI_VERSION, Host, Machine, Memory, SYSCALL } from '../src/os/index.js';
import { OPEN, STATUS } from '../src/fs/status.js';
import { createRoot } from '../src/fs/root.js';
import { CONSOLE_CONTROL } from '../src/fs/control.js';
import { TextDisplay } from '../src/display/text.js';
import { ATLAS, check, group, pageOf, report } from './paces-fixtures.mjs';
import { seed } from './build-compiler.mjs';
import { startSession } from './cog-compile.mjs';

group('frame and time');
await check('ABI 24 preserves frame/time calls and the separate page-size query', () => {
  assert.equal(ABI_VERSION, 24);
  assert.equal(SYSCALL.wait_frame, 28);
  assert.equal(SYSCALL.real_time, 29);
  assert.equal(SYSCALL.timeMs, 2);
  assert.equal(SYSCALL.control, 27);
  assert.equal(SYSCALL.display_size, 30);
});

await check('a frame wait needs a future machine tick, not repeated polls or unrelated I/O', () => {
  /** @type {number[]} */ const results = [];
  const machine = new Machine({
    terminal: { print() {}, clear() {} },
    kernel: { boot() {}, tick(host) { results.push(host.syscall(SYSCALL.wait_frame)); return 0; } },
  });
  machine.boot();
  assert.equal(machine.host.syscall(SYSCALL.wait_frame), STATUS.pending);
  assert.equal(machine.host.syscall(SYSCALL.wait_frame), STATUS.pending);
  machine.host.syscall(SYSCALL.real_time, 0, 8);
  assert.equal(machine.host.syscall(SYSCALL.wait_frame), STATUS.pending);
  machine.tick();
  assert.deepEqual(results, [0]);
  machine.tick();
  assert.deepEqual(results, [0, STATUS.pending], 'the next request cannot consume an already-passed frame');
  machine.tick();
  assert.deepEqual(results, [0, STATUS.pending, 0]);
});

await check('cancellation and halt discard waits without granting credit for past frames', () => {
  const host = new Host({ memory: new Memory(), terminal: { print() {}, clear() {} } });
  assert.equal(host.syscall(SYSCALL.wait_frame), STATUS.pending);
  assert.equal(host.cancelFrameWait(), true);
  host.advanceFrame();
  assert.equal(host.syscall(SYSCALL.wait_frame), STATUS.pending);
  host.advanceFrame();
  assert.equal(host.syscall(SYSCALL.wait_frame), 0);
  assert.equal(host.cancelFrameWait(), false);
  host.syscall(SYSCALL.wait_frame);
  host.syscall(SYSCALL.exit, 0);
  assert.equal(host.cancelFrameWait(), false);
});

await check('elapsed milliseconds are monotonic, full-width and independent of filesystem/console handles', () => {
  let now = 1000;
  const memory = new Memory();
  const host = new Host({ memory, terminal: { print() {}, clear() {} }, now: () => now });
  const read = () => {
    assert.equal(host.syscall(SYSCALL.real_time, 0x103, 8), 8);
    const bytes = memory.readBytes(0x103, 8);
    return new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0, true);
  };
  assert.equal(read(), 0n);
  now = 1110.4;
  assert.equal(read(), 110n);
  now = 1050;
  assert.equal(read(), 110n);
  now = 1000 + 2 ** 42 + 17;
  assert.equal(read(), 2n ** 42n + 17n, 'the clock does not wrap at a signed fixnum or 32-bit boundary');
  memory.writeBytes(0, [99]);
  assert.equal(host.syscall(SYSCALL.real_time, 0, 7), STATUS.invalid);
  assert.equal(host.syscall(SYSCALL.real_time, -1, 8), STATUS.invalid);
  assert.equal(host.syscall(SYSCALL.real_time, memory.byteLength - 7, 8), STATUS.invalid);
  assert.equal(memory.readU8(0), 99);
});

await check('clock reads do not flush drawing, but frame waits submit earlier mutations', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(640, 240));
  const host = new Host({ memory: new Memory(), terminal: text, vfs: createRoot() });
  host.memory.writeBytes(0x100, [...new TextEncoder().encode('/dev/console'), 0]);
  const fd = host.syscall(SYSCALL.open, 0x100, OPEN.read | OPEN.write);
  const packet = new Uint8Array(28);
  const view = new DataView(packet.buffer);
  view.setUint32(0, CONSOLE_CONTROL.setCell, true);
  view.setUint32(12, 88, true);
  host.memory.writeBytes(0x200, packet);
  assert.equal(host.syscall(SYSCALL.control, fd, CONSOLE_CONTROL.defer, 0x200, packet.length), 0);
  host.syscall(SYSCALL.real_time, 0x300, 8);
  assert.equal(text.cell(0, 0), ' ');
  assert.equal(host.syscall(SYSCALL.wait_frame), STATUS.pending);
  assert.equal(text.cell(0, 0), 'X');
  host.closeFiles();
});
await check('a recording compiled host offers elapsed time and refuses frame waits without busy-looping', () => {
  const modules = seed(false);
  const session = startSession(modules.runtime);
  assert.equal(session.link(modules.compiler), 0);
  session.type('(list internal-time-units-per-second (let ((before (get-internal-real-time))) (>= (get-internal-real-time) before)) (guard (e (#t \'refused)) (wait-frame)))');
  assert.match(session.output(), /\(1000 #t refused\)/u);
});
report();
