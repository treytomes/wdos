/** Terminal state control packets and scoped presentation state. */
import assert from 'node:assert/strict';
import { TextDisplay } from '../src/display/text.js';
import { color, rgba } from '../src/display/color.js';
import { CONSOLE_CONTROL as OP } from '../src/fs/control.js';
import { CONSOLE_BATCH_BYTES, decodeConsoleBatch, encodeConsoleBatch } from '../src/fs/console-batch.js';
import { createRoot } from '../src/fs/root.js';
import { OPEN, STATUS } from '../src/fs/status.js';
import { Host, Memory, SYSCALL, READ_LINE, CARET_ORIGIN } from '../src/os/index.js';
import { createTerminalControl } from '../src/os/terminal-control.js';
import { ATLAS, check, group, makeKeyboard, pageOf, report } from './paces-fixtures.mjs';
import { CONSOLE_EVENT_LIMIT, CONSOLE_KEY_WORDS } from '../src/input/console.js';

/** @param {number} [cols] columns @param {number} [rows] rows @returns {TextDisplay} a real cell grid */
function grid(cols = 80, rows = 20) {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(cols * 8, rows * 12));
  return text;
}
/** @param {number} column x @param {number} row y @returns {Uint8Array} signed position packet */
function position(column, row) {
  const packet = new Uint8Array(8);
  const view = new DataView(packet.buffer);
  view.setInt32(0, column, true);
  view.setInt32(4, row, true);
  return packet;
}
/** @param {number} value flag @returns {Uint8Array} boolean packet */
function flag(value) {
  const packet = new Uint8Array(4);
  new DataView(packet.buffer).setUint32(0, value, true);
  return packet;
}
/** @param {Uint8Array} packet words @returns {number[]} decoded words */
function words(packet) {
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  return Array.from({ length: packet.length / 4 }, (_, i) => view.getUint32(i * 4, true));
}

group('console state controls');

await check('dimension and position queries are pure, while movement clamps to the grid', () => {
  const text = grid();
  const control = createTerminalControl(text);
  text.print('abc');
  const size = new Uint8Array(8);
  const caret = new Uint8Array(8);
  assert.equal(control(OP.getSize, size), 8);
  assert.equal(control(OP.getPosition, caret), 8);
  assert.deepEqual(words(size), [80, 20]);
  assert.deepEqual(words(caret), [3, 0]);
  assert.equal(text.column, 3);
  assert.equal(control(OP.setPosition, position(-10, 999)), 0);
  assert.deepEqual([text.column, text.row], [0, 19]);
  assert.equal(control(OP.setPosition, position(999, -10)), 0);
  assert.deepEqual([text.column, text.row], [79, 0]);
});

await check('colors preserve transparent RGB and affect future output only', () => {
  const text = grid();
  const control = createTerminalControl(text);
  text.print('old');
  const old = text.getCellColor(0, 0);
  const packet = Uint8Array.from([255, 0, 0, 128, 9, 8, 7, 0]);
  assert.equal(control(OP.setColors, packet), 0);
  const reply = new Uint8Array(8);
  assert.equal(control(OP.getColors, reply), 8);
  assert.deepEqual([...reply], [...packet]);
  assert.deepEqual(text.getCellColor(0, 0), old);
  text.print('R');
  assert.deepEqual(text.getCellColor(3, 0), { fg: rgba(255, 0, 0, 128), bg: null });
});

await check('inverse and cursor flags use strict boolean packets with no partial effects', () => {
  const text = grid();
  const control = createTerminalControl(text);
  for (const [get, set] of [
    [OP.getInverse, OP.setInverse],
    [OP.getCursorVisible, OP.setCursorVisible],
    [OP.getCursorBlink, OP.setCursorBlink],
  ]) {
    assert.equal(control(/** @type {number} */ (set), flag(1)), 0);
    const reply = new Uint8Array(4);
    assert.equal(control(/** @type {number} */ (get), reply), 4);
    assert.deepEqual(words(reply), [1]);
    assert.equal(control(/** @type {number} */ (set), flag(2)), STATUS.invalid);
    control(/** @type {number} */ (get), reply);
    assert.deepEqual(words(reply), [1]);
    assert.equal(control(/** @type {number} */ (set), flag(0)), 0);
  }
  control(OP.setColors, Uint8Array.from([170, 0, 0, 255, 0, 0, 170, 255]));
  control(OP.setInverse, flag(1));
  text.print('I');
  assert.deepEqual(text.getCellColor(0, 0), { fg: color.blue, bg: color.red });
  text.clear();
  assert.deepEqual(text.getCellColor(0, 0), { fg: color.blue, bg: color.red }, 'clear also honors inversion');
});

await check('scoped state preserves a pending wrap and clamps against resized geometry', () => {
  const text = grid(10, 3);
  const control = createTerminalControl(text);
  text.print('1234567890');
  const saved = new Uint8Array(32);
  assert.equal(control(OP.getState, saved), 32);
  assert.equal(new DataView(saved.buffer).getInt32(0, true), 10);
  control(OP.setPosition, position(0, 2));
  control(OP.setState, saved);
  assert.deepEqual([text.column, text.row], [10, 0]);
  text.print('X');
  assert.equal(text.cell(0, 1), 'X', 'the next character still wraps');
  text.layout(pageOf(5 * 8, 2 * 12));
  assert.equal(control(OP.setState, saved), 0);
  assert.deepEqual([text.column, text.row], [4, 0], 'changed width clamps instead of restoring a stale wrap');
});

await check('state restore rejects the whole packet before changing any field', () => {
  const text = grid();
  const control = createTerminalControl(text);
  text.print('kept');
  const original = new Uint8Array(32);
  control(OP.getState, original);
  for (const offset of [16, 20, 24, 28]) {
    const bad = original.slice();
    bad.set([255, 0, 0, 255], 8);
    new DataView(bad.buffer).setUint32(offset, offset === 28 ? 0 : 2, true);
    assert.equal(control(OP.setState, bad), STATUS.invalid);
    const after = new Uint8Array(32);
    control(OP.getState, after);
    assert.deepEqual(after, original);
    assert.equal(text.cell(0, 0), 'k');
  }
});

await check('read-only terminal handles may query but may not mutate presentation state', () => {
  const text = grid();
  const memory = new Memory();
  const host = new Host({ memory, terminal: text, vfs: createRoot() });
  memory.writeBytes(0x100, [...new TextEncoder().encode('/dev/tty'), 0]);
  const fd = host.syscall(SYSCALL.open, 0x100, OPEN.read);
  assert.equal(host.syscall(SYSCALL.control, fd, OP.getSize, 0x200, 8), 8);
  assert.equal(memory.readU32(0x200), 80);
  assert.equal(host.syscall(SYSCALL.control, fd, OP.setPosition, 0x200, 8), STATUS.invalid);
  memory.writeBytes(0x200, run(0, 0, [88]));
  assert.equal(host.syscall(SYSCALL.control, fd, OP.writeAt, 0x200, 21), STATUS.invalid);
  memory.writeBytes(0x200, new Uint8Array(16));
  assert.equal(host.syscall(SYSCALL.control, fd, OP.getCell, 0x200, 16), 16);
  assert.equal(memory.readU32(0x200), 1);
  assert.equal(memory.readU32(0x204), 32);
  assert.deepEqual([text.column, text.row], [0, 0]);
  host.syscall(SYSCALL.close, fd);
});

await check('recording terminals fail unsupported state queries without losing clear support', () => {
  let cleared = 0;
  const control = createTerminalControl({ print() {}, clear() { cleared += 1; } });
  assert.equal(control(OP.getSize, new Uint8Array(8)), STATUS.invalid);
  assert.equal(control(OP.getColors, new Uint8Array(8)), STATUS.invalid);
  assert.equal(control(OP.getState, new Uint8Array(32)), STATUS.invalid);
  assert.equal(control(OP.clear, new Uint8Array(1)), STATUS.invalid);
  assert.equal(control(OP.clear, new Uint8Array(0)), 0);
  assert.equal(cleared, 1);
});

/** @param {number} x column @param {number} y row @param {number[]} glyphs bytes @param {number} [flags] optional color flags @returns {Uint8Array} drawing packet */
function run(x, y, glyphs, flags = 0) {
  const packet = new Uint8Array(20 + glyphs.length);
  packet.set(position(x, y));
  new DataView(packet.buffer).setUint32(8, flags, true);
  packet.set([170, 0, 0, 255, 9, 8, 7, 0], 12);
  packet.set(glyphs, 20);
  return packet;
}

group('console drawing controls');

await check('positioned tabs use the full terminal interval without overflow or off-screen allocation', () => {
  const text = grid(10, 3);
  const control = createTerminalControl(text);
  text.tabWidth = Number.MAX_SAFE_INTEGER;
  const reply = new Uint8Array(8);
  assert.equal(control(OP.getTabWidth, reply), 8);
  assert.equal(new DataView(reply.buffer).getBigUint64(0, true), BigInt(Number.MAX_SAFE_INTEGER));
  control(OP.writeAt, run(1, 1, [65, 9, 66]));
  assert.equal(text.cell(1, 1), 'A');
  assert.equal(text.cell(9, 1), ' ');
  control(OP.writeAt, run(-2, 2, [65, 9, 66]));
  assert.equal(text.cell(0, 2), 'B');
});

await check('positioned text clips tabs at absolute stops without wrapping or moving state', () => {
  const text = grid(10, 3);
  const control = createTerminalControl(text);
  text.print('1234567890');
  const before = new Uint8Array(32);
  control(OP.getState, before);
  assert.equal(control(OP.writeAt, run(-2, 1, [65, 9, 66, 67, 68])), 0);
  assert.equal(text.cell(0, 1), 'B');
  assert.equal(text.cell(1, 1), 'C');
  assert.equal(text.cell(2, 1), 'D');
  control(OP.writeAt, run(3, 1, [65, 9, 66, 67, 68]));
  assert.equal(text.cell(7, 1), ' ');
  assert.equal(text.cell(8, 1), 'B');
  assert.equal(text.cell(9, 1), 'C');
  assert.equal(text.cell(0, 2), ' ');
  const after = new Uint8Array(32);
  control(OP.getState, after);
  assert.deepEqual(after, before, 'a one-past-right stream caret is unchanged');
  control(OP.setInverse, flag(1));
  assert.equal(control(OP.writeAt, run(0, 2, [88], 3)), 0);
  assert.deepEqual(text.getCellColor(0, 2), { fg: color.black, bg: color.red });
});

await check('raw cell controls keep glyph bytes and literal RGBA even during inverse output', () => {
  const text = grid();
  const control = createTerminalControl(text);
  control(OP.setInverse, flag(1));
  const packet = new Uint8Array(24);
  packet.set(position(2, 3));
  const data = new DataView(packet.buffer);
  data.setUint32(8, 9, true);
  data.setUint32(12, 3, true);
  packet.set([1, 2, 3, 4, 9, 8, 7, 0], 16);
  assert.equal(control(OP.setCell, packet), 0);
  assert.equal(text.cell(2, 3).charCodeAt(0), 9, 'raw byte 9 is not a tab');
  const reply = new Uint8Array(16);
  reply.set(position(2, 3));
  assert.equal(control(OP.getCell, reply), 16);
  assert.deepEqual([...reply], [1, 0, 0, 0, 9, 0, 0, 0, 1, 2, 3, 4, 9, 8, 7, 0]);
  reply.set(position(-1, 0));
  assert.equal(control(OP.getCell, reply), 16);
  assert.equal(words(reply)[0], 0);
  packet.set(position(-1, 0));
  assert.equal(control(OP.setCell, packet), 0);
  assert.deepEqual([text.column, text.row], [0, 0]);
});

await check('clear-region clips signed origins and empty rectangles without changing state', () => {
  const text = grid(10, 3);
  const control = createTerminalControl(text);
  control(OP.writeAt, run(0, 0, Array(10).fill(88)));
  const rectangle = new Uint8Array(16);
  rectangle.set(position(-2, -1));
  new DataView(rectangle.buffer).setUint32(8, 5, true);
  new DataView(rectangle.buffer).setUint32(12, 2, true);
  control(OP.setColors, Uint8Array.from([170, 0, 0, 255, 0, 0, 170, 255]));
  control(OP.setInverse, flag(1));
  assert.equal(control(OP.clearRegion, rectangle), 0);
  assert.equal(text.cell(2, 0), ' ');
  assert.equal(text.cell(3, 0), 'X');
  assert.deepEqual(text.getCellColor(2, 0), { fg: color.blue, bg: color.red });
  new DataView(rectangle.buffer).setUint32(8, 0, true);
  assert.equal(control(OP.clearRegion, rectangle), 0);
  assert.equal(text.cell(3, 0), 'X');
  assert.deepEqual([text.column, text.row], [0, 0]);
});

await check('signed scrolling copies multiple rows safely, blanks exposed rows and preserves column', () => {
  const text = grid(4, 4);
  const control = createTerminalControl(text);
  for (let y = 0; y < 4; y += 1) control(OP.writeAt, run(0, y, [65 + y]));
  control(OP.setPosition, position(3, 2));
  assert.equal(control(OP.scroll, flag(2)), 0);
  assert.deepEqual([0, 1, 2, 3].map((y) => text.cell(0, y)), ['C', 'D', ' ', ' ']);
  assert.deepEqual([text.column, text.row], [3, 0]);
  assert.equal(control(OP.scroll, position(-1, 0).subarray(0, 4)), 0);
  assert.deepEqual([0, 1, 2, 3].map((y) => text.cell(0, y)), [' ', 'C', 'D', ' ']);
  assert.deepEqual([text.column, text.row], [3, 1]);
  control(OP.setInverse, flag(1));
  control(OP.setColors, Uint8Array.from([170, 0, 0, 255, 0, 0, 170, 255]));
  control(OP.scroll, position(-2147483648, 0).subarray(0, 4));
  assert.deepEqual([0, 1, 2, 3].map((y) => text.cell(0, y)), [' ', ' ', ' ', ' ']);
  assert.deepEqual(text.getCellColor(0, 0), { fg: color.blue, bg: color.red });
  assert.deepEqual([text.column, text.row], [3, 3]);
});

await check('scrolling and region clearing leave clipped backing cells untouched after resize', () => {
  const text = grid(10, 4);
  const control = createTerminalControl(text);
  control(OP.writeAt, run(8, 0, [88]));
  control(OP.writeAt, run(0, 3, [89]));
  text.layout(pageOf(5 * 8, 2 * 12));
  control(OP.scroll, flag(2));
  const rectangle = new Uint8Array(16);
  new DataView(rectangle.buffer).setUint32(8, 10, true);
  new DataView(rectangle.buffer).setUint32(12, 4, true);
  control(OP.clearRegion, rectangle);
  text.layout(pageOf(10 * 8, 4 * 12));
  assert.equal(text.cell(8, 0), 'X');
  assert.equal(text.cell(0, 3), 'Y');
});

await check('malformed drawing packets have no partial effects even when their suffix is invalid', () => {
  const text = grid();
  const control = createTerminalControl(text);
  text.print('kept');
  for (const packet of [run(0, 0, [88, 10]), run(0, 0, [88, 13]), run(0, 0, [88], 2), run(0, 0, [88], 4), new Uint8Array(19)]) {
    assert.equal(control(OP.writeAt, packet), STATUS.invalid);
    assert.equal(text.cell(0, 0), 'k');
  }
  const cell = new Uint8Array(24);
  new DataView(cell.buffer).setUint32(8, 256, true);
  assert.equal(control(OP.setCell, cell), STATUS.invalid);
  const rectangle = new Uint8Array(16);
  new DataView(rectangle.buffer).setUint32(8, 0x80000000, true);
  assert.equal(control(OP.clearRegion, rectangle), STATUS.invalid);
  assert.equal(text.cell(0, 0), 'k');
  assert.deepEqual([text.column, text.row], [4, 0]);
});

group('console batches');

/** @param {number} request operation @param {Uint8Array} bytes payload @returns {Uint8Array} deferred envelope */
function deferred(request, bytes) {
  const packet = new Uint8Array(4 + bytes.length);
  new DataView(packet.buffer).setUint32(0, request, true);
  packet.set(bytes, 4);
  return packet;
}

await check('a complete batch is validated before any mutation, and a flush consumes its failure once', () => {
  const text = grid();
  const control = createTerminalControl(text);
  text.print('kept');
  const badFlag = encodeConsoleBatch([
    { request: OP.setPosition, bytes: position(10, 3) },
    { request: OP.setInverse, bytes: flag(2) },
  ]);
  assert.equal(control(OP.batch, badFlag), 0, 'asynchronous submission does not deliver the failure');
  assert.deepEqual([text.column, text.row, text.inverse], [4, 0, false]);
  assert.equal(text.cell(0, 0), 'k');
  assert.equal(control(OP.flush, new Uint8Array(0)), STATUS.invalid);
  assert.equal(control(OP.flush, new Uint8Array(0)), 0);
  assert.equal(control(OP.batch, encodeConsoleBatch([
    { request: OP.setPosition, bytes: position(10, 3) },
    { request: OP.setInverse, bytes: flag(1) },
  ])), 0);
  assert.deepEqual([text.column, text.row, text.inverse], [10, 3, true]);
});

await check('batch envelopes reject queries, recursive transport, truncation and oversized buffers without effects', () => {
  const text = grid();
  const control = createTerminalControl(text);
  const valid = encodeConsoleBatch([{ request: OP.clear, bytes: new Uint8Array(0) }]);
  for (const bad of [
    valid.subarray(0, 7),
    encodeConsoleBatch([{ request: OP.getSize, bytes: new Uint8Array(8) }]),
    encodeConsoleBatch([{ request: OP.batch, bytes: valid }]),
    new Uint8Array(CONSOLE_BATCH_BYTES + 1),
  ]) {
    text.print('k');
    assert.equal(decodeConsoleBatch(bad), null);
    assert.equal(control(OP.batch, bad), 0);
    assert.equal(text.cell(0, 0), 'k');
    assert.equal(control(OP.flush, new Uint8Array(0)), STATUS.invalid);
    text.clear();
  }
});

await check('deferred controls own their bytes, submit at exhaustion and preserve the first refusal', () => {
  const text = grid();
  const control = createTerminalControl(text);
  const packet = deferred(OP.setPosition, position(5, 3));
  assert.equal(control(OP.defer, packet), 0);
  packet.fill(0);
  assert.deepEqual([text.column, text.row], [0, 0], 'enqueue does not apply yet');
  assert.equal(control(OP.flush, new Uint8Array(0)), 0);
  assert.deepEqual([text.column, text.row], [5, 3]);
  control(OP.defer, deferred(OP.setPosition, position(7, 4)));
  for (let i = 0; i < 300; i += 1) control(OP.defer, deferred(OP.setInverse, flag(0)));
  assert.deepEqual([text.column, text.row], [7, 4], 'exhaustion submitted the earlier batch');
  control(OP.flush, new Uint8Array(0));
  control(OP.defer, deferred(OP.setInverse, flag(2)));
  control.submit();
  control(OP.defer, deferred(OP.setPosition, new Uint8Array(1)));
  assert.equal(control(OP.flush, new Uint8Array(0)), STATUS.invalid);
  assert.equal(control(OP.flush, new Uint8Array(0)), 0);
});

await check('host output and environment updates submit prior mutations in the same order', () => {
  const text = grid();
  const host = new Host({ memory: new Memory(), terminal: text, vfs: createRoot() });
  host.memory.writeBytes(0x100, [...new TextEncoder().encode('/dev/console'), 0]);
  const fd = host.syscall(SYSCALL.open, 0x100, OPEN.read | OPEN.write);
  const colors = deferred(OP.setColors, Uint8Array.from([170, 0, 0, 255, 0, 0, 170, 255]));
  host.memory.writeBytes(0x200, colors);
  assert.equal(host.syscall(SYSCALL.control, fd, OP.defer, 0x200, colors.length), 0);
  assert.deepEqual(text.color, color.lightGray);
  host.memory.writeBytes(0x300, [82]);
  host.syscall(SYSCALL.write_cells, 0x300, 1);
  assert.deepEqual(text.getCellColor(0, 0), { fg: color.red, bg: color.blue });
  const caret = deferred(OP.setPosition, position(3, 2));
  host.memory.writeBytes(0x200, caret);
  host.syscall(SYSCALL.control, fd, OP.defer, 0x200, caret.length);
  host.syscall(SYSCALL.console_env, 4);
  assert.deepEqual([text.column, text.row, text.tabWidth], [3, 2, 4]);
});

group('terminal handle I/O');

await check('terminal aliases share UTF-8 line bytes and cannot compete with the default editor', async () => {
  let accept = (/** @type {string | null} */ _line) => {};
  const terminal = {
    print() {}, clear() {}, canInput: true, column: 0, row: 0, cols: 80, rows: 20,
    input: () => new Promise((resolve) => { accept = resolve; }),
  };
  const host = new Host({ memory: new Memory(), terminal, vfs: createRoot() });
  host.memory.writeBytes(0x100, [...new TextEncoder().encode('/dev/tty'), 0]);
  const fd = host.syscall(SYSCALL.open, 0x100, OPEN.read);
  host.memory.writeBytes(0x100, [...new TextEncoder().encode('/dev/console'), 0]);
  const other = host.syscall(SYSCALL.open, 0x100, OPEN.read);
  assert.equal(host.syscall(SYSCALL.read, fd, 0x200, 1), STATUS.pending);
  assert.equal(host.syscall(SYSCALL.read, other, 0x300, 1), STATUS.busy);
  assert.equal(host.syscall(SYSCALL.read_line, 0x400, 80, CARET_ORIGIN), READ_LINE.waiting);
  accept('é');
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
  assert.equal(host.syscall(SYSCALL.read, fd, 0x200, 1), 1);
  assert.equal(host.memory.readU8(0x200), 0xc3);
  assert.equal(host.syscall(SYSCALL.read, other, 0x300, 8), 2);
  assert.deepEqual([...host.memory.readBytes(0x300, 2)], [0xa9, 10]);
  host.syscall(SYSCALL.close, fd);
  host.syscall(SYSCALL.close, other);
});

await check('cancelled terminal input cannot deliver stale bytes to the next reader', async () => {
  let accept = (/** @type {string | null} */ _line) => {};
  const terminal = {
    print() {}, clear() {}, canInput: true, column: 0, row: 0,
    input: () => new Promise((resolve) => { accept = resolve; }),
    cancelInput: () => { accept(null); return true; },
  };
  const host = new Host({ memory: new Memory(), terminal, vfs: createRoot() });
  host.memory.writeBytes(0x100, [...new TextEncoder().encode('/dev/tty'), 0]);
  const fd = host.syscall(SYSCALL.open, 0x100, OPEN.read);
  assert.equal(host.syscall(SYSCALL.read, fd, 0x200, 80), STATUS.pending);
  assert.equal(host.cancelRead(), true);
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
  assert.equal(host.syscall(SYSCALL.read, fd, 0x200, 80), STATUS.busy);
  assert.equal(host.syscall(SYSCALL.read, fd, 0x200, 80), STATUS.pending);
  accept('new');
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
  assert.equal(host.syscall(SYSCALL.read, fd, 0x200, 80), 4);
  assert.equal(new TextDecoder().decode(host.memory.readBytes(0x200, 4)), 'new\n');
});

await check('hosts sharing a filesystem bind terminal writes independently and decode split UTF-8', () => {
  const fs = createRoot();
  let a = '';
  let b = '';
  const first = new Host({ memory: new Memory(), terminal: { print: (s) => { a += s; }, clear() {} }, vfs: fs });
  const second = new Host({ memory: new Memory(), terminal: { print: (s) => { b += s; }, clear() {} }, vfs: fs });
  for (const host of [first, second]) {
    host.memory.writeBytes(0x100, [...new TextEncoder().encode('/dev/tty'), 0]);
    const fd = host.syscall(SYSCALL.open, 0x100, OPEN.write);
    host.memory.writeBytes(0x200, [0xc3, 0xa9]);
    assert.equal(host.syscall(SYSCALL.write_file, fd, 0x200, 1), 1);
    assert.equal(host.syscall(SYSCALL.write_file, fd, 0x201, 1), 1);
    host.syscall(SYSCALL.close, fd);
  }
  assert.equal(a, 'é');
  assert.equal(b, 'é');
});

group('raw console input');

await check('one keyboard owner supplies down, repeat, up and printable character/modifier data without echo', () => {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
  const owner = text.consoleInput;
  owner.setMode('raw');
  assert.equal(keyboard.key('A', { code: 'KeyA', shiftKey: true }).defaultPrevented, true);
  keyboard.key('A', { code: 'KeyA', shiftKey: true, repeat: true });
  keyboard.release('A', { code: 'KeyA' });
  assert.deepEqual(owner.events.map((event) => [event.key, event.action, event.char, event.modifiers]),
    [[97, 1, 65, 1], [97, 3, 65, 1], [97, 2, 65, 0]]);
  assert.equal(owner.held.has(97), false);
  assert.equal(text.cell(0, 0), ' ');
  assert.equal(text.inputActive, false);
  assert.equal(Object.isFrozen(owner.events[0]), true);
  keyboard.key('😀', { code: 'KeyA' });
  assert.equal(owner.events.at(-1)?.char, 128512, 'raw character payloads are Unicode scalars, not CP437 cells');
  keyboard.key('Shift', { code: 'ShiftLeft', shiftKey: true });
  keyboard.key('Shift', { code: 'ShiftRight', shiftKey: true });
  keyboard.release('Shift', { code: 'ShiftLeft', shiftKey: true });
  assert.equal(owner.held.has(266), true, 'logical modifier remains held until both physical keys are released');
  keyboard.release('Shift', { code: 'ShiftRight' });
  assert.equal(owner.held.has(266), false);
  owner.dispose();
});

await check('raw/line transitions discard old queues, preserve held keys and reject competing line input', async () => {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
  const owner = text.consoleInput;
  owner.setMode('raw');
  keyboard.key('ArrowLeft');
  assert.equal(owner.held.has(256), true);
  owner.setMode('line');
  assert.equal(owner.events.length, 0);
  assert.equal(owner.held.has(256), true);
  const line = text.input();
  assert.throws(() => owner.setMode('raw'), /line is active/);
  keyboard.key('x');
  keyboard.key('Enter');
  assert.equal(await line, 'x');
  keyboard.release('ArrowLeft');
  assert.equal(owner.held.has(256), false);
  owner.setMode('raw');
  keyboard.key('c', { ctrlKey: true });
  keyboard.key('o', { defaultPrevented: true });
  assert.equal(owner.events.length, 0, 'Ctrl+C and host-consumed keys are not raw events');
  owner.dispose();
});

await check('event waits poll, time out, cancel and resize with bounded queue storage', async () => {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
  const owner = text.consoleInput;
  owner.setMode('raw');
  assert.equal(owner.read(0), null);
  assert.equal(await owner.read(5), null);
  const waiting = owner.read(-1);
  assert.throws(() => owner.read(0), /already owned/);
  text.layout(pageOf(40 * 8, 10 * 12));
  assert.deepEqual(await waiting, { kind: 'resize', key: 0, action: 0, char: null, modifiers: 0, cols: 40, rows: 10 });
  const cancelled = owner.read(-1);
  owner.setMode('line');
  await assert.rejects(Promise.resolve(cancelled), /cancelled/);
  owner.setMode('raw');
  for (let i = 0; i < CONSOLE_EVENT_LIMIT + 10; i += 1) keyboard.key('x', { repeat: true });
  assert.equal(owner.events.length, CONSOLE_EVENT_LIMIT);
  keyboard.blur();
  assert.equal(owner.held.size, 0);
  assert.equal(owner.events.length, 0);
  owner.dispose();
});

await check('the host validates input controls and mirrors held keys without consuming events', async () => {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
  const host = new Host({ memory: new Memory(), terminal: text, vfs: createRoot() });
  const keys = new Int32Array(new SharedArrayBuffer(CONSOLE_KEY_WORDS * 4));
  const release = host.mirrorConsoleKeys(keys);
  const control = createTerminalControl(text);
  assert.equal(control(OP.setInputMode, flag(2)), STATUS.invalid);
  assert.equal(control(OP.readEvent, new Uint8Array(32)), STATUS.invalid);
  assert.equal(control(OP.setInputMode, flag(1)), 0);
  keyboard.key('ArrowLeft');
  assert.equal((Atomics.load(keys, 8) & 1) !== 0, true);
  const query = flag(256);
  assert.equal(control(OP.keyDown, query), 4);
  assert.deepEqual(words(query), [1]);
  assert.equal(text.consoleInput.events.length, 1);
  const event = new Uint8Array(32);
  assert.equal(control(OP.readEvent, event), 32);
  assert.deepEqual(words(event).slice(0, 5), [1, 256, 1, 0xffffffff, 0]);
  keyboard.release('ArrowLeft');
  assert.equal((Atomics.load(keys, 8) & 1) !== 0, false);
  const invalid = new Uint8Array(32);
  new DataView(invalid.buffer).setInt32(0, -2, true);
  assert.equal(control(OP.readEvent, invalid), STATUS.invalid);
  release();
  text.consoleInput.dispose();
});

await check('raw input mode and event waits respect handle modes and release waits at halt', async () => {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
  const host = new Host({ memory: new Memory(), terminal: text, vfs: createRoot() });
  host.memory.writeBytes(0x100, [...new TextEncoder().encode('/dev/tty'), 0]);
  const read = host.syscall(SYSCALL.open, 0x100, OPEN.read);
  const write = host.syscall(SYSCALL.open, 0x100, OPEN.write);
  const both = host.syscall(SYSCALL.open, 0x100, OPEN.read | OPEN.write);
  host.memory.writeBytes(0x200, flag(1));
  assert.equal(host.syscall(SYSCALL.control, read, OP.setInputMode, 0x200, 4), STATUS.invalid);
  assert.equal(host.syscall(SYSCALL.control, both, OP.setInputMode, 0x200, 4), 0);
  host.memory.writeBytes(0x200, new Uint8Array(32));
  assert.equal(host.syscall(SYSCALL.control, write, OP.readEvent, 0x200, 32), STATUS.invalid);
  host.memory.writeBytes(0x200, [...flag(0xffffffff), ...new Uint8Array(28)]);
  assert.equal(host.syscall(SYSCALL.control, read, OP.readEvent, 0x200, 32), STATUS.pending);
  assert.equal(text.consoleInput.pending !== null, true);
  host.syscall(SYSCALL.exit, 0);
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
  assert.equal(text.consoleInput.pending, null);
  assert.equal(text.consoleInput.mode, 'line');
});

report();
