/** Token editing and bounded prompt-only symbol completion, on the real editor. */
import assert from 'node:assert/strict';
import { TextDisplay } from '../src/display/text.js';
import { completeSymbol, editorTokens, symbolSnapshot, tokenCursor, SYMBOL_MATCHES, SYMBOL_NAMES } from '../src/input/editor-tokens.js';
import { ATLAS, check, group, makeKeyboard, pageOf, report } from './paces-fixtures.mjs';
import { Host, Memory, SYSCALL, CARET_ORIGIN } from '../src/os/index.js';
import { createReplWorkerKernel } from '../src/wasm/repl-worker-kernel.js';
import { APP_CONFIG } from './app-config.mjs';

group('editor tokens');
await check('minimal worker hosts fall back to ordinary reads without a prompt metadata API', () => {
  /** @type {any} */ let start;
  /** @type {(message: any) => void} */ let receive = () => {};
  const memory = new Memory();
  let reads = 0, cancelled = 0;
  /** @type {any} */
  const host = {
    halted: false, memory, realTime: () => 0n, mirrorConsoleKeys: () => () => {},
    cancelBitmapFiles: () => { cancelled++; return false; },
    finishClipboard: () => {},
    _graphics: { tiles: { transaction: /** @type {unknown} */ (null) } },
    /** @param {number} number syscall @param {number} address buffer */
    syscall(number, address) {
      if (number === SYSCALL.read_line) { reads++; memory.writeU8(address, 65); return 1; }
      return 0;
    },
  };
  const kernel = createReplWorkerKernel({ runtime: new Uint8Array(), compiler: new Uint8Array(), config: APP_CONFIG,
    spawn: () => ({ listen: (handler) => { receive = handler; }, post: (message) => { start = message; }, terminate() {} }),
  });
  kernel.boot(host);
  receive({ type: 'call', number: SYSCALL.read_line, args: [] });
  assert.equal(reads, 1);
  assert.equal(Atomics.load(start.control, 1), 1);
  assert.equal(start.data[0], 65);
  for (const state of ['prompt','complete','failed']) {
    host._graphics.tiles.transaction = { fixture: true };
    receive({ type:'repl-state', state });
    assert.equal(host._graphics.tiles.transaction, null);
  }
  assert.equal(cancelled, 3);
  host.halted = true; kernel.tick(host);
});
await check('lexical spans protect strings, escaped quotes, comments, characters and quoted names', () => {
  for (const [line, kinds] of [
    ['(a-b? foo.bar! \'Baz)', ['delimiter', 'symbol', 'space', 'symbol', 'space', 'delimiter', 'symbol', 'delimiter']],
    ['"a \\" b" ;car', ['string', 'space', 'comment']],
    ['#|a #|b|# c|# foo', ['comment', 'space', 'symbol']],
    ['#\\space #\\) #\\; #\\x1f', ['character', 'space', 'character', 'space', 'character', 'space', 'character']],
    ['`(,@foo 12 -3/4 . #t)', ['delimiter', 'delimiter', 'delimiter', 'symbol', 'space', 'data', 'space', 'data', 'space', 'data', 'space', 'data', 'delimiter']],
    ['|odd\\| name| "unfinished', ['quoted-symbol', 'space', 'string']],
    ['odd\\ name foo\\? \\ name', ['quoted-symbol', 'space', 'quoted-symbol', 'space', 'quoted-symbol']],
  ]) assert.deepEqual(editorTokens([.../** @type {string} */ (line)]).map(t => t.kind), kinds, String(line));
  for (const line of ['"car', ';car', '#|car', '#\\car', '|car', '123', '.5', '#xCA'])
    assert.equal(completeSymbol([...line], [...line].length, ['carpet']), null, line);
  assert.equal(completeSymbol([...'ca\\ rest'], 2, ['carpet']), null);
});
await check('logical token movement skips whitespace, handles punctuation and never splits Unicode scalars', () => {
  const chars = [...' (foo-bar? "x y" #\\space 😀.z) '];
  assert.equal(tokenCursor(chars, 8, -1), 2);
  assert.equal(tokenCursor(chars, 2, -1), 1);
  assert.equal(tokenCursor(chars, 0, 1), 2);
  assert.equal(tokenCursor(chars, 2, 1), 10);
  const spans = editorTokens(chars).filter(t => t.kind !== 'space');
  for (const t of spans) {
    assert.equal(tokenCursor(chars, t.end, -1), t.start);
    assert.equal(tokenCursor(chars, t.start, 1), t.end);
  }
});
await check('completion uses whole-token replacement, scalar LCP, exact case, namespaces and bounded matches', () => {
  const names = symbolSnapshot(['foo-bar', 'foo-baz', 'Foo', 'lib.name?', '😀name', 'foo-bar']);
  assert.deepEqual(completeSymbol([...'foREST next'], 2, names), { text: [...'foo-ba next'], cursor: 6 });
  assert.deepEqual(completeSymbol([..."'lib.n"], 6, names), { text: [..."'lib.name?"], cursor: 10 });
  assert.deepEqual(completeSymbol([...'😀n'], 2, names), { text: [...'😀name'], cursor: 5 });
  assert.equal(completeSymbol([...'FO'], 2, names), null);
  assert.equal(completeSymbol([...'foo-ba'], 6, names), null);
  assert.deepEqual(completeSymbol([...'FooTAIL'], 3, names), { text: [...'Foo'], cursor: 3 });
  assert.equal(completeSymbol([...'z'], 1, Array.from({ length: SYMBOL_MATCHES + 1 }, (_, i) => `z${i}`)), null);
});
await check('snapshot copies, rejects unsafe/malformed names and bounds cache allocation', () => {
  const source = ['z', 'a', 'a', '%runtime.secret', 'bad\nname', 'bad\u202ename', 'bad\ud800name', '123', 'x'.repeat(129), 'path/name'];
  const snapshot = symbolSnapshot(source);
  source[0] = 'mutated';
  assert.deepEqual(snapshot, ['a', 'path/name', 'z']);
  assert.ok(Object.isFrozen(snapshot));
  assert.deepEqual(symbolSnapshot({ names: ['car'] }), []);
  assert.deepEqual(symbolSnapshot(Array(8193).fill('car')), []);
  assert.equal(symbolSnapshot(Array.from({ length: SYMBOL_NAMES }, (_, i) => `symbol-${i}`)).length, SYMBOL_NAMES);
  assert.deepEqual(symbolSnapshot(Array.from({ length: 3000 }, (_, i) => `symbol-${i}`)), []);
});

/** @param {number} [cols] width @param {number} [rows] height */
function editor(cols = 80, rows = 10) {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
  text.layout(pageOf(cols * 8, rows * 12));
  return { text, keyboard };
}
await check('real editor completion preserves colors, history, tabs and neighboring suffix at tab4/tab8', async () => {
  for (const width of [4, 8]) {
    const { text, keyboard } = editor(12, 6);
    text.tabWidth = width;
    const pending = text.input({ prompt: '> ', value: 'foTAIL\t(other)', symbols: ['foo-bar'] });
    const colors = text.getCellColor(2, 0);
    keyboard.key('Home');
    keyboard.key('ArrowRight'); keyboard.key('ArrowRight');
    keyboard.key(' ', { ctrlKey: true });
    assert.equal(text.typing, 'foo-bar\t(other)');
    assert.deepEqual(text.getCellColor(2, 0), colors);
    assert.deepEqual(text.history, []);
    keyboard.key('End');
    keyboard.key('Tab');
    assert.equal(text.typing, 'foo-bar\t(other)\t');
    keyboard.key('Enter');
    assert.equal(await pending, 'foo-bar\t(other)\t');
    assert.deepEqual(text.history, ['foo-bar\t(other)\t']);
    text.layout(pageOf(8 * 8, 8 * 12));
    const recalled = text.input({ symbols: ['foo-bar'] });
    keyboard.key('ArrowUp');
    assert.equal(text.typing, 'foo-bar\t(other)\t');
    keyboard.key('Escape');
    assert.equal(await recalled, null);
  }
});
await check('real editor token keys and completion no-ops preserve raw/general program shortcuts', async () => {
  const { text, keyboard } = editor();
  const pending = text.input({ value: '(foo-bar baz)' });
  keyboard.key('ArrowLeft', { ctrlKey: true });
  keyboard.key('ArrowLeft', { ctrlKey: true });
  keyboard.key('X');
  assert.equal(text.typing, '(foo-bar Xbaz)');
  keyboard.key(' ', { ctrlKey: true });
  assert.equal(text.typing, '(foo-bar Xbaz)');
  keyboard.key('Escape');
  assert.equal(await pending, null);
  for (const selection of [1, 2]) {
    text.consoleInput.setSubscription(selection, selection === 1 ? 3 : 17);
    keyboard.key(' ', { ctrlKey: true, code: 'Space' });
    keyboard.release(' ', { ctrlKey: true, code: 'Space' });
    keyboard.key('ArrowLeft', { ctrlKey: true, code: 'ArrowLeft' });
    assert.equal(text.consoleInput.line, null);
    if (selection === 1) assert.equal(text.consoleInput.events[0]?.key, 32);
    else assert.equal(text.consoleInput.general[0]?.console?.key, 32);
    text.consoleInput.setMode('line');
  }
});
await check('ordinary Host and terminal reads never inherit trusted prompt completion', async () => {
  const { text, keyboard } = editor();
  const host = new Host({ memory: new Memory(), terminal: text });
  host.readPromptLine(0, 100, CARET_ORIGIN, ['carpet']);
  keyboard.key('c'); keyboard.key(' ', { ctrlKey: true });
  assert.equal(text.typing, 'carpet');
  keyboard.key('Enter'); await Promise.resolve();
  host.readPromptLine(0, 100, CARET_ORIGIN, ['carpet']);
  host.syscall(SYSCALL.read_line, 0, 100, CARET_ORIGIN);
  keyboard.key('c'); keyboard.key(' ', { ctrlKey: true });
  assert.equal(text.typing, 'c');
  keyboard.key('Escape'); await Promise.resolve();
});
await check('atomic completion refuses insufficient geometry without truncating typed input', async () => {
  const { text, keyboard } = editor(4, 1);
  const pending = text.input({ value: 'c x', symbols: ['carpet'] });
  keyboard.key('Home'); keyboard.key('ArrowRight');
  keyboard.key(' ', { ctrlKey: true });
  assert.equal(text.typing, 'c x');
  text.layout(pageOf(0, 0));
  keyboard.key(' ', { ctrlKey: true });
  assert.equal(text.typing, null, 'resize keeps the existing editor cancellation contract');
  text.layout(pageOf(8 * 8, 12));
  keyboard.key('Escape');
  assert.equal(await pending, null);
});
await check('CP437 editor refuses unsupported symbol scalars without corrupting spelling or stealing reserved keys', async () => {
  const { text, keyboard } = editor();
  const pending = text.input({ value: 'ca', symbols: ['car😀'] });
  keyboard.key(' ', { ctrlKey: true });
  assert.equal(text.typing, 'ca');
  assert.equal(keyboard.key('c', { ctrlKey: true }).defaultPrevented, false);
  assert.equal(keyboard.key('ArrowLeft', { ctrlKey: true, altKey: true }).defaultPrevented, false);
  assert.equal(keyboard.key(' ', { ctrlKey: true, isComposing: true }).defaultPrevented, false);
  keyboard.key('Escape');
  assert.equal(await pending, null);
});
report();
