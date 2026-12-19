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
import { decodeInputEvent, encodeInputEvent, INPUT_U64_MAX } from '../src/input/events.js';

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

await check('native text cell caret uses measured CSS geometry and validates before effects',()=>{
  const keyboard=makeKeyboard(),text=new TextDisplay({atlas:ATLAS,window:keyboard.window});
  text.layout(pageOf(640,240));
  const owner=text.consoleInput,control=createTerminalControl(text);
  owner.setSubscription(2,1|32|256|16);
  owner.cell={width:7.5,height:13.25};
  const packet=new Uint8Array(32),v=new DataView(packet.buffer);
  v.setFloat64(0,2,true);v.setFloat64(8,3,true);v.setFloat64(16,1,true);v.setUint32(24,1,true);
  assert.equal(control(OP.setInputTextCaret,packet),0);
  assert.deepEqual(owner.text.caret,{x:15,y:39.75,height:13.25});
  const before=owner.text.caret;
  for(const [offset,value] of [[0,-1],[0,2.5],[8,99],[16,2]]) {
    const bad=packet.slice();new DataView(bad.buffer).setFloat64(/** @type {number} */(offset),/** @type {number} */(value),true);
    assert.equal(control(OP.setInputTextCaret,bad),STATUS.invalid);
    assert.equal(owner.text.caret,before);
  }
  owner.cell=null;
  assert.ok(/** @type {number} */(control(OP.setInputTextCaret,packet))<0);
  assert.equal(owner.text.caret,before);
  owner.dispose();
});

await check('application screen scopes restore cells, style and clipped backing without resetting program input', () => {
  const text = grid(12, 8), control = createTerminalControl(text);
  text.print('ORIGINAL');
  text.color = color.yellow;
  const original = Array.from({length:12},(_,x)=>text.cell(x,0)).join('');
  const packet = new Uint8Array(4);
  assert.equal(control(OP.saveScreen, packet), 4);
  const token = words(packet)[0];
  assert.equal(text.consoleScreenActive,true);
  assert.equal(control(OP.saveScreen, new Uint8Array(4)),STATUS.invalid,'exclusive, not nested');
  assert.equal(control(OP.reserveTop, position(2,0)),STATUS.invalid,'cannot steal application screen');
  assert.equal(control(OP.restoreScreen, flag(/** @type {number} */ (token)+1)),STATUS.invalid);
  text.clear();text.color=color.red;text.inverse=true;text.print('UI');
  text.layout(pageOf(6*8,3*12));
  assert.equal(control(OP.restoreScreen, flag(/** @type {number} */ (token))),0);
  text.layout(pageOf(12*8,8*12));
  assert.equal(Array.from({length:12},(_,x)=>text.cell(x,0)).join(''),original);
  assert.equal(text.color,color.yellow);
  assert.equal(text.inverse,false);
  assert.equal(text.consoleScreenActive,false);
  assert.equal(control(OP.restoreScreen,flag(/** @type {number} */ (token))),STATUS.invalid);
  assert.equal(control(OP.saveScreen,flag(1)),STATUS.invalid,'zero acquisition payload');
  const top=text.reserveConsoleTop(2);
  assert.equal(control(OP.saveScreen,new Uint8Array(4)),STATUS.invalid,'existing header retained');
  text.releaseConsoleTop(top);
  const large=grid(257,256);
  assert.throws(()=>large.saveConsoleScreen(),/invalid or busy/u,'bounded snapshot');
  assert.equal(large.consoleScreenActive,false);
});

await check('halt releases a saved application screen and restores its previous content', () => {
  const text=grid(),host=new Host({memory:new Memory(),terminal:text,vfs:createRoot()});
  text.print('OLD SCREEN');
  text.saveConsoleScreen();text.clear();text.print('APP');
  host.syscall(SYSCALL.exit,0);
  assert.equal(text.consoleScreenActive,false);
  assert.equal(text.cell(0,0),'O');
});

await check('reserved console header survives stream, signed scroll and clear, then restores covered backing', () => {
  const text = grid(12, 8), control = createTerminalControl(text);
  text.print('OLD HEADER');
  const saved = Array.from({length: 12}, (_, x) => [text.cell(x, 0), text.getCellColor(x, 0)]);
  const request = position(2, 0);
  assert.equal(control(OP.reserveTop, request), 8);
  const token = words(request)[1];
  assert.equal(text.consoleReservedTop, 2);
  assert.equal(text.row, 2);
  for (let x = 0; x < 12; x++) text.setConsoleCell(x, 0, 45, color.white, color.blue);
  text.print('line\n'.repeat(30));
  text.consoleScroll(-2);
  text.clear();
  assert.equal(text.cell(0, 0), '-');
  assert.deepEqual([text.column, text.row], [0, 2]);
  text.layout(pageOf(6 * 8, 3 * 12));
  assert.equal(control(OP.releaseTop, flag(/** @type {number} */ (token))), 0);
  text.layout(pageOf(12 * 8, 8 * 12));
  assert.deepEqual(Array.from({length: 12}, (_, x) => [text.cell(x, 0), text.getCellColor(x, 0)]), saved);
  assert.equal(text.consoleReservedTop, 0);
  assert.equal(control(OP.releaseTop, flag(/** @type {number} */ (token))), STATUS.invalid);
});

await check('console header reservations are bounded, LIFO and preflighted before effects', () => {
  const text = grid(10, 8), control = createTerminalControl(text);
  for (const rows of [0, 8, 65, 0xffffffff]) assert.equal(control(OP.reserveTop, position(rows, 0)), STATUS.invalid);
  assert.equal(control(OP.reserveTop, position(2, 1)), STATUS.invalid);
  const first = position(2, 0), second = position(3, 0);
  assert.equal(control(OP.reserveTop, first), 8);
  assert.equal(control(OP.reserveTop, position(1, 0)), STATUS.invalid);
  assert.equal(control(OP.reserveTop, second), 8);
  assert.equal(control(OP.releaseTop, flag(/** @type {number} */ (words(first)[1]))), STATUS.invalid);
  assert.equal(text.consoleReservedTop, 3);
  assert.equal(control(OP.releaseTop, flag(/** @type {number} */ (words(second)[1]))), 0);
  assert.equal(text.consoleReservedTop, 2);
  text.resetConsoleReservations();
  assert.equal(text.consoleReservedTop, 0);
});

await check('line editing scrolls only below a reserved header and cannot change reservations mid-read', async () => {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({atlas: ATLAS, window: keyboard.window});
  text.layout(pageOf(10 * 8, 6 * 12));
  const token = text.reserveConsoleTop(2);
  text.setConsoleCell(0, 0, 83, color.white, color.blue);
  text.row = 5;
  const input = text.input({prompt: '> '});
  assert.throws(() => text.releaseConsoleTop(token));
  assert.throws(() => text.reserveConsoleTop(3));
  for (const key of 'abcdefghijklmnopqrstuvwxyz0123456789') {keyboard.key(key); keyboard.release(key);}
  assert.equal(text.cell(0, 0), 'S');
  assert.ok(text.row >= 2);
  keyboard.key('Enter'); keyboard.release('Enter');
  assert.equal(await input, 'abcdefghijklmnopqrstuvwxyz0123456789');
  assert.equal(text.cell(0, 0), 'S');
  text.releaseConsoleTop(token);
  assert.equal(text.cell(0, 0), ' ');
});

await check('halt cancels input and releases header receipts without leaving clipped UI authority', async () => {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({atlas: ATLAS, window: keyboard.window});
  text.layout(pageOf(12 * 8, 8 * 12));
  const host = new Host({memory: new Memory(), terminal: text, vfs: createRoot()});
  text.print('original');
  const receipt = text.reserveConsoleTop(2);
  text.setConsoleCell(0, 0, 88, color.white, color.blue);
  const input = text.input();
  host.syscall(SYSCALL.exit, 0);
  assert.equal(await input, null);
  assert.equal(text.consoleReservedTop, 0);
  assert.equal(text.cell(0, 0), 'o');
  assert.throws(() => text.releaseConsoleTop(receipt));
});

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
  memory.writeBytes(0x200, position(2, 0));
  assert.equal(host.syscall(SYSCALL.control, fd, OP.reserveTop, 0x200, 8), STATUS.invalid, 'receipt-returning acquisition still needs a writer');
  memory.writeBytes(0x200,new Uint8Array(4));
  assert.equal(host.syscall(SYSCALL.control,fd,OP.saveScreen,0x200,4),STATUS.invalid,'screen receipt also requires a writer');
  assert.equal(text.consoleScreenActive,false);
  assert.equal(text.consoleReservedTop, 0);
  assert.equal(host.syscall(SYSCALL.control, fd, OP.getReservedTop, 0x200, 4), 4);
  assert.equal(memory.readU32(0x200), 0);
  host.memory.writeBytes(0x200,new Uint8Array(24));
  assert.equal(host.syscall(SYSCALL.control,fd,OP.setInputTextContext,0x200,24),STATUS.invalid);
  host.memory.writeBytes(0x200,new Uint8Array(32));
  assert.equal(host.syscall(SYSCALL.control,fd,OP.setInputTextCaret,0x200,32),STATUS.invalid);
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
  assert.equal(control(OP.reserveTop, position(2, 0)), STATUS.invalid);
  assert.equal(control(OP.getReservedTop, new Uint8Array(4)), STATUS.invalid);
  assert.equal(control(OP.saveScreen,new Uint8Array(4)),STATUS.invalid);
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
  keyboard.release('c', { ctrlKey: true });
  keyboard.key('o', { defaultPrevented: true });
  assert.deepEqual(owner.events.map(e => [e.key,e.action,e.modifiers]), [[99,1,2],[99,2,2]],
    'Ctrl+C is application data; host-consumed keys are not raw events');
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

group('G2 general input');
/** @param {number} selection selection @param {number} mask kinds */
function selectionPacket(selection, mask) {
  const bytes = new Uint8Array(16), v = new DataView(bytes.buffer);
  v.setUint32(0,1,true); v.setUint32(4,selection,true); v.setUint32(8,mask,true);
  return bytes;
}
/** @param {number} [timeout] timeout @param {number} [capacity] capacity */
function generalPacket(timeout = 0, capacity = 3072) {
  const bytes = new Uint8Array(capacity), v = new DataView(bytes.buffer);
  v.setUint32(0,1,true); v.setInt32(4,timeout,true); v.setUint32(8,capacity,true);
  return bytes;
}

await check('subscriptions negotiate additive text capabilities and reject masks without effects', () => {
  const keyboard = makeKeyboard(), text = new TextDisplay({atlas:ATLAS, window:keyboard.window});
  const owner = text.consoleInput, control = createTerminalControl(text), caps = new Uint8Array(16);
  assert.equal(control(OP.inputCapabilities,caps),16);
  assert.deepEqual(words(caps),[1,3072,511,0]);
  assert.equal(control(OP.setInputSubscription,selectionPacket(2,19)),0);
  keyboard.key('a');
  for (const packet of [selectionPacket(2,1024),selectionPacket(2,83),selectionPacket(2,3),selectionPacket(1,19),selectionPacket(0,1)]) {
    assert.equal(control(OP.setInputSubscription,packet),STATUS.invalid);
    assert.equal(owner.general.length,1);
  }
  const selected = new Uint8Array(16);
  assert.equal(control(OP.getInputSubscription,selected),16);
  assert.deepEqual(words(selected),[1,2,19,0]);
  const epoch = owner.epoch;
  assert.equal(control(OP.setInputSubscription,selected),0);
  assert.equal(owner.epoch,epoch); assert.equal(owner.general.length,1);
  assert.throws(() => owner.read(0),/legacy/);
  assert.equal(owner.general.length,1);
  owner.setMode('raw');
  assert.throws(() => owner.readGeneral(0,3072),/general/);
  assert.equal(owner.general.length,0);
  owner.dispose();
});

await check('capacity refusal never dequeues and strict variable envelope packets own their bytes', async () => {
  const keyboard = makeKeyboard(), text = new TextDisplay({atlas:ATLAS, window:keyboard.window});
  const owner = text.consoleInput, control = createTerminalControl(text);
  owner.setSubscription(2,19);
  keyboard.key('A',{code:'KeyA',shiftKey:true});
  assert.equal(control(OP.readInputEvent,generalPacket(0,32)),STATUS.invalid);
  assert.equal(owner.general.length,1);
  const packet = generalPacket();
  assert.equal(control(OP.readInputEvent,packet),64);
  const event = decodeInputEvent(packet.slice(0,64));
  assert.deepEqual([event.kind,event.console?.key,event.console?.char,event.console?.modifiers],['key',97,65,1]);
  assert.equal(Object.isFrozen(event),true); assert.equal(Object.isFrozen(event.console),true);
  packet.fill(99); assert.equal(event.console?.char,65);
  for (const offset of [0,2,4,8,12,32,40,48,52,60]) {
    const corrupt = encodeInputEvent(event); corrupt[offset] = 255;
    assert.throws(() => decodeInputEvent(corrupt),/invalid/);
  }
  for (const offset of [0,8,12,31]) {
    const invalid = generalPacket(); invalid[offset] = 99;
    assert.equal(control(OP.readInputEvent,invalid),STATUS.invalid);
  }
  const pending = control(OP.readInputEvent,generalPacket(-1,32));
  keyboard.key('b');
  assert.equal(await pending,STATUS.busy);
  assert.equal(owner.general.length,1);
  assert.equal(control(OP.readInputEvent,generalPacket()),64);
  owner.dispose();
});

await check('255 ordinary plus reserved recovery drops triggering event and replaces loss with boundary snapshots', () => {
  const keyboard = makeKeyboard(), text = new TextDisplay({atlas:ATLAS, window:keyboard.window});
  text.layout(pageOf(641,241));
  const owner = text.consoleInput;
  owner.setSubscription(2,19);
  for (let i=0;i<256;i++) keyboard.key('a',{code:'KeyA',repeat:i>0});
  assert.equal(owner.general.length,0); assert.equal(owner.recovery?.dropped,256n);
  const first = owner.recovery;
  keyboard.release('a',{code:'KeyA'});
  assert.equal(owner.held.size,0);
  assert.deepEqual(first?.keys,[97], 'snapshot is post-trigger state, not current held state');
  for (let i=0;i<255;i++) keyboard.key('b',{code:'KeyB',repeat:i>0});
  assert.equal(owner.general.length,0); assert.equal(owner.recovery?.dropped,512n);
  assert.ok((owner.recovery?.epoch ?? 0n) > (first?.epoch ?? 0n));
  assert.deepEqual(first?.keys,[97], 'replaced snapshot stays immutable');
  keyboard.release('b',{code:'KeyB'});
  const recovery = owner.readGeneral(0,3072);
  assert.ok(recovery && !(recovery instanceof Promise));
  assert.equal(recovery.kind,'recovery'); assert.deepEqual(recovery.keys,[98]);
  assert.deepEqual([recovery.width,recovery.height,recovery.cols,recovery.rows],[641,241,80,20]);
  const suffix = owner.readGeneral(0,3072);
  assert.ok(suffix && !(suffix instanceof Promise));
  assert.equal(suffix.epoch,recovery.epoch); assert.ok(suffix.sequence > recovery.sequence);
  assert.equal(suffix.console?.action,2);
  owner.dispose();
});

await check('blur wakes general read, clears keys and suffix; focus and scope return recover before new edges', async () => {
  const keyboard = makeKeyboard(), text = new TextDisplay({atlas:ATLAS, window:keyboard.window}), owner = text.consoleInput;
  owner.setSubscription(2,19);
  keyboard.key('Shift',{code:'ShiftLeft',shiftKey:true}); keyboard.key('Shift',{code:'ShiftRight',shiftKey:true});
  keyboard.release('Shift',{code:'ShiftLeft',shiftKey:true});
  assert.equal(owner.held.has(266),true);
  while(owner.readGeneral(0,3072)) {}
  const pending = owner.readGeneral(-1,3072); keyboard.blur();
  const recovery = await pending;
  assert.equal(recovery?.reason,2); assert.deepEqual(recovery?.keys,[]);
  owner.focus(); keyboard.key('c',{ctrlKey:true}); keyboard.key('o',{defaultPrevented:true});
  assert.equal(owner.general.length,1, 'ordinary Ctrl+C follows focus recovery as application data');
  const focus = owner.readGeneral(0,3072);
  assert.ok(focus && !(focus instanceof Promise)); assert.equal(focus.reason,3);
  const copy = owner.readGeneral(0,3072);
  assert.ok(copy && !(copy instanceof Promise)); assert.equal(copy.console?.key,99);
  owner.setMode('line'); owner.setSubscription(2,19);
  const restored = owner.readGeneral(0,3072);
  assert.ok(restored && !(restored instanceof Promise)); assert.equal(restored.reason,4);
  owner.dispose();
});

await check('excluded keys still mirror physical sides and never restart deadline or consume slots', async () => {
  const keyboard = makeKeyboard(), text = new TextDisplay({atlas:ATLAS, window:keyboard.window}), owner = text.consoleInput;
  owner.setSubscription(2,18);
  const pending = owner.readGeneral(5,3072), identity = owner.pending;
  for (let i=0;i<300;i++) keyboard.key('a',{repeat:true});
  keyboard.key('Shift',{code:'ShiftLeft'}); keyboard.key('Shift',{code:'ShiftRight'});
  keyboard.release('Shift',{code:'ShiftLeft'});
  assert.equal(owner.held.has(266),true); assert.equal(owner.pending,identity);
  assert.equal(owner.general.length,0); assert.equal(owner.recovery,null);
  assert.equal(await pending,null);
  const cancelled = owner.readGeneral(-1,3072);
  assert.throws(() => owner.readGeneral(0,3072),/already owned/);
  owner.setMode('line');
  await assert.rejects(Promise.resolve(cancelled),/cancelled/);
  owner.setSubscription(2,19);
  assert.equal(owner.pending,null);
  owner.dispose();
});

await check('CSS resize snapshots include tiny and zero geometry, legacy projection retains cell dimensions', () => {
  const keyboard = makeKeyboard(), text = new TextDisplay({atlas:ATLAS, window:keyboard.window}), owner = text.consoleInput;
  text.layout(pageOf(641,241)); owner.setSubscription(2,19);
  text.layout(pageOf(642,242));
  const first = owner.readGeneral(0,3072);
  assert.ok(first && !(first instanceof Promise));
  assert.deepEqual([first.width,first.height,first.console?.cols,first.console?.rows],[642,242,80,20]);
  text.layout(pageOf(0,0));
  assert.deepEqual([first.width,first.height],[642,242]);
  const zero = owner.readGeneral(0,3072);
  assert.ok(zero && !(zero instanceof Promise));
  assert.deepEqual([zero.width,zero.height],[0,0]);
  assert.deepEqual(decodeInputEvent(encodeInputEvent(zero)),zero);
  owner.dispose();
});

await check('focus gating excludes toolbar editable dialog targets and returns with no phantom held edges', async () => {
  const keyboard=makeKeyboard();
  const ui=/** @type {Element} */ (/** @type {unknown} */ ({closest:()=>({})}));
  const app=/** @type {Element} */ (/** @type {unknown} */ ({closest:()=>null}));
  const doc={activeElement:app,hasFocus:()=>true};
  Object.defineProperty(keyboard.window,'document',{value:doc});
  const text=new TextDisplay({atlas:ATLAS,window:keyboard.window}), owner=text.consoleInput;
  owner.setSubscription(2,19);
  doc.activeElement=ui;
  keyboard.key('s',{code:'KeyS',ctrlKey:true,target:ui});
  assert.equal(owner.general.length,0); assert.equal(owner.held.size,0);
  doc.activeElement=app;
  owner.focusIn(/** @type {FocusEvent} */ (/** @type {unknown} */ ({target:app})));
  owner.readGeneral(0,3072);
  keyboard.key('a',{code:'KeyA',target:app});
  assert.equal(owner.held.has(97),true); owner.readGeneral(0,3072);
  const pending=owner.readGeneral(-1,3072);
  doc.activeElement=ui;
  owner.focusIn(/** @type {FocusEvent} */ (/** @type {unknown} */ ({target:ui})));
  assert.equal((await pending)?.reason,2);
  keyboard.key('b',{target:app}); assert.equal(owner.general.length,0);
  doc.activeElement=app;
  owner.focusIn(/** @type {FocusEvent} */ (/** @type {unknown} */ ({target:app})));
  const returned=owner.readGeneral(0,3072);
  assert.ok(returned && !(returned instanceof Promise));
  assert.equal(returned.reason,3); assert.deepEqual(returned.keys,[]);
  assert.equal(owner.general.length,0);
  owner.dispose();
});

await check('non-focusable canvas return uses settled focusout without focusin and resets before the next key', async () => {
  const keyboard=makeKeyboard();
  const body=/** @type {Element} */ (/** @type {unknown} */ ({closest:()=>null}));
  const button=/** @type {Element} */ (/** @type {unknown} */ ({closest:()=>({})}));
  const doc={activeElement:body,hasFocus:()=>true};
  Object.defineProperty(keyboard.window,'document',{value:doc});
  const text=new TextDisplay({atlas:ATLAS,window:keyboard.window}), owner=text.consoleInput;
  owner.setSubscription(2,19);
  keyboard.key('Shift',{code:'ShiftLeft',shiftKey:true,target:body});
  keyboard.key('Shift',{code:'ShiftRight',shiftKey:true,target:body});
  while(owner.readGeneral(0,3072)) {}
  const waiting=owner.readGeneral(-1,3072);
  doc.activeElement=button;
  owner.focusIn(/** @type {FocusEvent} */ (/** @type {unknown} */ ({target:button})));
  const blur=await waiting;
  assert.equal(blur?.reason,2); assert.deepEqual(blur?.keys,[]);
  assert.equal(owner.pressed.size,0); assert.equal(owner.held.size,0);
  keyboard.key('x',{target:button});
  assert.equal(owner.general.length,0);
  // Clicking a non-focusable canvas blurs the button to body: no focusin.
  doc.activeElement=body; owner.focusOut();
  await Promise.resolve();
  const returned=owner.readGeneral(0,3072);
  assert.ok(returned && !(returned instanceof Promise));
  assert.equal(returned.reason,3); assert.deepEqual(returned.keys,[]);
  keyboard.key('a',{code:'KeyA',target:body});
  const key=owner.readGeneral(0,3072);
  assert.ok(key && !(key instanceof Promise));
  assert.equal(key.console?.key,97); assert.equal(key.epoch,returned.epoch);
  assert.ok(key.sequence>returned.sequence);
  assert.deepEqual(blur?.keys,[],'delivered blur snapshot stays immutable');
  owner.dispose();
});

await check('focusout avoids transient body recovery and keyboard ingress rechecks settled focus before deferred delivery', async () => {
  const keyboard=makeKeyboard();
  const body=/** @type {Element} */ (/** @type {unknown} */ ({closest:()=>null}));
  const button=/** @type {Element} */ (/** @type {unknown} */ ({closest:()=>({})}));
  const editable=/** @type {Element} */ (/** @type {unknown} */ ({closest:()=>({})}));
  let focused=true;
  const doc={activeElement:body,hasFocus:()=>focused};
  Object.defineProperty(keyboard.window,'document',{value:doc});
  const text=new TextDisplay({atlas:ATLAS,window:keyboard.window}), owner=text.consoleInput;
  owner.setSubscription(2,19);
  doc.activeElement=button;
  owner.focusIn(/** @type {FocusEvent} */ (/** @type {unknown} */ ({target:button})));
  owner.readGeneral(0,3072);
  // A button -> editable transfer temporarily exposes body during focusout.
  doc.activeElement=body; owner.focusOut(); owner.focusOut();
  const token=owner.focusCheck;
  doc.activeElement=editable;
  owner.focusIn(/** @type {FocusEvent} */ (/** @type {unknown} */ ({target:editable})));
  await Promise.resolve();
  assert.ok(token); assert.equal(owner.readGeneral(0,3072),null);
  keyboard.key('b',{target:editable}); assert.equal(owner.held.size,0);
  // A key can arrive after the canvas click but before the deferred check.
  doc.activeElement=body; owner.focusOut();
  keyboard.key('c',{code:'KeyC',target:body});
  const recovery=owner.readGeneral(0,3072);
  assert.ok(recovery && !(recovery instanceof Promise));
  assert.equal(recovery.reason,3); assert.deepEqual(recovery.keys,[]);
  const key=owner.readGeneral(0,3072);
  assert.ok(key && !(key instanceof Promise)); assert.equal(key.console?.key,99);
  await Promise.resolve();
  assert.equal(owner.readGeneral(0,3072),null,'no duplicate focus-return');
  // Background focusout and window refocus while UI remains active never return.
  focused=false; owner.blur(); owner.readGeneral(0,3072);
  assert.equal(owner.appFocused,false);
  owner.focusOut(); await Promise.resolve();
  keyboard.key('d',{target:body}); assert.equal(owner.held.size,0);
  focused=true; doc.activeElement=button; owner.focus();
  assert.equal(owner.appFocused,false); assert.equal(owner.readGeneral(0,3072),null);
  doc.activeElement=body; owner.focusOut(); await Promise.resolve();
  const actualReturn=owner.readGeneral(0,3072);
  assert.ok(actualReturn && !(actualReturn instanceof Promise)); assert.equal(actualReturn.reason,3);
  owner.dispose();
});

await check('changed masks cancel reads and scope return accumulates discarded ordinary counts without stale suffix', async () => {
  const keyboard=makeKeyboard(), text=new TextDisplay({atlas:ATLAS,window:keyboard.window}), owner=text.consoleInput;
  owner.setSubscription(2,19); keyboard.key('a'); keyboard.key('b');
  const epoch=owner.epoch;
  owner.setSubscription(2,18);
  assert.ok(owner.epoch>epoch);
  const recovery=owner.readGeneral(0,3072);
  assert.ok(recovery && !(recovery instanceof Promise)); assert.equal(recovery.dropped,2n);
  const pending=owner.readGeneral(-1,3072); owner.setMode('raw');
  await assert.rejects(Promise.resolve(pending),/cancelled/);
  assert.equal(owner.read(0),null);
  owner.setSubscription(2,19);
  const restored=owner.readGeneral(0,3072);
  assert.ok(restored && !(restored instanceof Promise)); assert.equal(restored.dropped,0n);
  assert.deepEqual(restored.keys,[97,98]);
  owner.dispose();
});

await check('u64 counters exhaust fail closed rather than wrap', () => {
  const keyboard = makeKeyboard(), text = new TextDisplay({atlas:ATLAS, window:keyboard.window}), owner = text.consoleInput;
  owner.setSubscription(2,19); owner.sequence = INPUT_U64_MAX;
  assert.throws(() => owner.push({kind:'key',key:97,action:1,char:97,modifiers:0,cols:0,rows:0}),/exhausted/);
  assert.equal(owner.selection,0); assert.equal(owner.general.length,0);
  owner.setSubscription(2,19); owner.epoch = INPUT_U64_MAX;
  assert.throws(() => owner.setMode('line'),/exhausted/); assert.equal(owner.selection,0);
  owner.dispose();
});

await check('general handle reads enforce authority, one pending alias and halt cleanup', async () => {
  const keyboard = makeKeyboard(), text = new TextDisplay({atlas:ATLAS, window:keyboard.window});
  const host = new Host({memory:new Memory(),terminal:text,vfs:createRoot()});
  host.memory.writeBytes(0x100,[...new TextEncoder().encode('/dev/tty'),0]);
  const read = host.syscall(SYSCALL.open,0x100,OPEN.read), write = host.syscall(SYSCALL.open,0x100,OPEN.write);
  const both = host.syscall(SYSCALL.open,0x100,OPEN.read|OPEN.write);
  host.memory.writeBytes(0x200,selectionPacket(2,19));
  assert.equal(host.syscall(SYSCALL.control,read,OP.setInputSubscription,0x200,16),STATUS.invalid);
  assert.equal(host.syscall(SYSCALL.control,both,OP.setInputSubscription,0x200,16),0);
  host.memory.writeBytes(0x400,generalPacket(-1));
  assert.equal(host.syscall(SYSCALL.control,write,OP.readInputEvent,0x400,3072),STATUS.invalid);
  assert.equal(host.syscall(SYSCALL.control,read,OP.readInputEvent,0x400,3072),STATUS.pending);
  host.memory.writeBytes(0x1400,generalPacket(-1));
  assert.equal(host.syscall(SYSCALL.control,both,OP.readInputEvent,0x1400,3072),STATUS.busy);
  keyboard.blur();
  for(let i=0;i<8;i++) await Promise.resolve();
  host.memory.writeBytes(0x400,generalPacket(-1));
  assert.equal(host.syscall(SYSCALL.control,read,OP.readInputEvent,0x400,3072),128);
  assert.equal(decodeInputEvent(host.memory.readBytes(0x400,128)).reason,2);
  host.syscall(SYSCALL.exit,0); assert.equal(text.consoleInput.selection,0);
});

report();
