/** Committed CSS-pixel page geometry, independent of text cells and DPR. */
import assert from 'node:assert/strict';
import { ABI_VERSION, Host, Memory, SYSCALL } from '../src/os/index.js';
import { STATUS } from '../src/fs/status.js';
import { TextDisplay } from '../src/display/text.js';
import { createPage } from '../src/display/page.js';
import { createConsole } from '../src/os/console.js';
import { seed } from './build-compiler.mjs';
import { startSession } from './cog-compile.mjs';
import { ATLAS, check, group, makeCanvas, makeDocument, makeKeyboard, makeWindow, pageOf, report } from './paces-fixtures.mjs';

/** @param {Host} host VM host @returns {number[]} committed CSS dimensions */
function size(host) {
  assert.equal(host.syscall(SYSCALL.display_size, 0x100, 8), 8);
  const bytes = host.memory.readBytes(0x100, 8);
  const view = new DataView(bytes.buffer, bytes.byteOffset, 8);
  return [view.getUint32(0, true), view.getUint32(4, true)];
}
group('display size');

await check('ABI 24 preserves CSS page size separately from console cells', () => {
  assert.equal(ABI_VERSION, 24);
  assert.equal(SYSCALL.display_size, 30);
  assert.equal(SYSCALL.consoleSize, 4);
  assert.equal(SYSCALL.real_time, 29);
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(647, 247, 3));
  const host = new Host({ memory: new Memory(), terminal: text });
  assert.deepEqual(size(host), [647, 247]);
  assert.deepEqual([text.cols, text.rows], [80, 20]);
  text.layout(pageOf(646, 246, 1));
  assert.deepEqual(size(host), [646, 246], 'a layout that leaves the grid unchanged still updates CSS size');
  text.layout(pageOf(646, 246, 4));
  assert.deepEqual(size(host), [646, 246], 'DPR changes do not multiply CSS dimensions');
});

await check('the live page excludes toolbar chrome, honors committed polls and ignores backing-store pixels', () => {
  const window = makeWindow({ width: 647, height: 279, dpr: 2 });
  const canvas = makeCanvas();
  const page = createPage({ canvas, window, document: makeDocument(), insetBottom: 32, maxDpr: 3 });
  const host = new Host({ memory: new Memory(), terminal: { print() {}, clear() {} }, page });
  assert.deepEqual(size(host), [647, 247]);
  assert.deepEqual([canvas.width, canvas.height], [1294, 494]);
  window.innerWidth = 648;
  window.innerHeight = 280;
  assert.deepEqual(size(host), [647, 247], 'a query does not remeasure the DOM or perform a layout');
  page.poll();
  assert.deepEqual(size(host), [648, 248]);
  window.devicePixelRatio = 3;
  page.poll();
  assert.deepEqual([canvas.width, canvas.height], [1944, 744]);
  assert.deepEqual(size(host), [648, 248]);
  page.dispose();
});

await check('console construction forwards the real page even when the text layout differs', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(640, 240));
  const page = { width: 647, height: 247, dpr: 2 };
  const console = createConsole({ text, page, kernel: { boot() {}, tick() { return 0; } } });
  assert.deepEqual(size(console.machine.host), [647, 247]);
  page.width = 321;
  page.height = 123;
  assert.deepEqual(size(console.machine.host), [321, 123], 'the source stays live, not a constructor snapshot');
  assert.deepEqual([text.cols, text.rows], [80, 20]);
  assert.equal(console.machine.host.syscall(SYSCALL.wait_frame), STATUS.pending);
  size(console.machine.host);
  assert.equal(console.machine.host.waitingForFrame, true, 'a size query cannot grant a page frame');
  console.machine.host.closeFiles();
});

await check('zero and sub-cell surfaces are real sizes, while an unlaid-out recorder has no invented page', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  const host = new Host({ memory: new Memory(), terminal: text });
  assert.equal(host.syscall(SYSCALL.display_size, 0x100, 8), STATUS.invalid);
  text.layout(pageOf(0, 0));
  assert.deepEqual(size(host), [0, 0]);
  assert.deepEqual([text.cols, text.rows], [1, 1]);
  text.layout(pageOf(5, 7));
  assert.deepEqual(size(host), [5, 7]);
  assert.deepEqual([text.cols, text.rows], [1, 1]);
  const recorder = new Host({ memory: new Memory(), terminal: { print() {}, clear() {} } });
  assert.equal(recorder.syscall(SYSCALL.display_size, 0x100, 8), STATUS.invalid);
});

await check('page queries round fractional CSS measurements and validate the full reply buffer without effects', () => {
  const page = { width: 647.4, height: 247.6 };
  const text = new TextDisplay({ atlas: ATLAS });
  text.print('kept');
  const host = new Host({ memory: new Memory(), terminal: text, page });
  assert.deepEqual(size(host), [647, 248]);
  page.width = 0xffffffff;
  page.height = 0;
  assert.deepEqual(size(host), [0xffffffff, 0]);
  host.memory.writeBytes(0, [99]);
  for (const [address, length] of [[0, 7], [-1, 8], [NaN, 8], [0.5, 8], [Infinity, 8], [host.memory.byteLength - 7, 8]]) {
    assert.equal(host.syscall(SYSCALL.display_size, address, length), STATUS.invalid);
  }
  for (const value of [-1, NaN, Infinity, 4294967296]) {
    page.width = value;
    assert.equal(host.syscall(SYSCALL.display_size, 0, 8), STATUS.invalid);
  }
  assert.equal(host.memory.readU8(0), 99);
  assert.equal(text.cell(0, 0), 'k');
  assert.deepEqual([text.column, text.row], [4, 0]);
});

await check('raw resize events also notify CSS-only changes while their size remains in cells', async () => {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
  text.layout(pageOf(640, 240));
  text.consoleInput.setMode('raw');
  const pending = text.consoleInput.read(-1);
  text.layout(pageOf(647, 247, 3));
  const event = await pending;
  assert.deepEqual(event, { kind: 'resize', key: 0, action: 0, char: null, modifiers: 0, cols: 80, rows: 20 });
  const host = new Host({ memory: new Memory(), terminal: text });
  assert.deepEqual(size(host), [647, 247]);
  text.layout(pageOf(647, 247, 1));
  assert.equal(text.consoleInput.read(0), null, 'DPR-only changes do not change CSS coordinates');
  text.consoleInput.dispose();
});

await check('different font metrics cannot change CSS geometry, and a recording compiled host refuses absent geometry', () => {
  const text = new TextDisplay({ atlas: { ...ATLAS, cellWidth: 9, cellHeight: 16 } });
  text.layout(pageOf(647, 247));
  const host = new Host({ memory: new Memory(), terminal: text });
  assert.deepEqual(size(host), [647, 247]);
  assert.deepEqual([text.cols, text.rows], [71, 15]);
  const modules = seed(false);
  const session = startSession(modules.runtime);
  assert.equal(session.link(modules.compiler), 0);
  session.type('(guard (e (#t \'unavailable)) (display-size))');
  assert.match(session.output(), /(?:^|\n)unavailable\n/u);
  assert.doesNotMatch(session.output(), /error:/u);
});
report();
