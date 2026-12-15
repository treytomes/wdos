/**
 * Text input paces: the TextDisplay line editor.
 *
 * `tools/paces.mjs` covers printing and the cursor; this module covers
 * `text.input()` — echoing a prompt and the typed line, the editing keys,
 * wrapping at the right edge, masking, Enter/Escape, validation, and ending
 * an edit when the layer is resized or detached.
 *
 * Run by `npm run paces`, after the reactivity checks.
 */

import assert from 'node:assert/strict';
import { beginCheck } from './paces-control.mjs';

import { DisplayManager, displayMode, TextDisplay } from '../src/display/index.js';

/**
 * The atlas the fake canvas draws from: the real glyph metrics, a placeholder
 * image, so these checks never need a decoder.
 * @type {import('../src/display/font-atlas.js').FontAtlas}
 */
const ATLAS = {
  image: /** @type {CanvasImageSource} */ (/** @type {unknown} */ ({ kind: 'atlas-image' })),
  cellWidth: 8,
  cellHeight: 12,
  columns: 16,
  rows: 16,
  width: 128,
  height: 192,
};

/** @type {{ name: string, status: 'ok' | 'fail', error?: Error }[]} */
const results = [];

/**
 * Run one check and record its outcome, so one failure does not hide the rest.
 *
 * @param {string} name the check's display name
 * @param {() => void | Promise<void>} fn the assertions; throws on failure
 * @returns {Promise<void>} resolves once the outcome is recorded
 */
async function check(name, fn) {
  const finish = beginCheck(`input / ${name}`);
  if (finish === null) return;
  try {
    await fn();
    results.push({ name, status: 'ok' });
  } catch (error) {
    results.push({
      name,
      status: 'fail',
      error: error instanceof Error ? error : new Error(String(error)),
    });
  } finally {
    finish();
  }
}

/**
 * The size part of a page: `layout()` reads only these three fields, so these
 * checks pass a descriptor rather than a mounted page.
 *
 * @typedef {object} PageSize
 * @property {number} width viewport width in CSS pixels
 * @property {number} height viewport height in CSS pixels
 * @property {number} dpr device pixel ratio
 */

/**
 * Build a page-size descriptor for `layout()`.
 *
 * @param {number} width width in CSS pixels
 * @param {number} height height in CSS pixels
 * @param {number} [dpr=1] device pixel ratio
 * @returns {PageSize} the descriptor
 */
function pageOf(width, height, dpr = 1) {
  return { width, height, dpr };
}

/**
 * The fields the line editor reads from a `keydown`, plus the ones a check
 * overrides to simulate a modifier chord.
 *
 * @typedef {object} FakeKeyEvent
 * @property {string} key the key name, e.g. `'a'`, `'Enter'`, `'ArrowLeft'`
 * @property {boolean} ctrlKey true for a Ctrl chord
 * @property {boolean} metaKey true for a Meta chord
 * @property {boolean} altKey true for an Alt chord
 * @property {boolean} isComposing true mid-composition
 * @property {() => void} preventDefault records that the default was suppressed
 */

/**
 * A window stub with a keyboard, standing in for `window` so the editor can
 * attach its listener without a browser.
 *
 * @typedef {object} FakeKeyboard
 * @property {(type: string, listener: (event: FakeKeyEvent) => void) => void} addEventListener register a listener
 * @property {(type: string, listener: (event: FakeKeyEvent) => void) => void} removeEventListener drop a listener
 * @property {(key: string, extra?: Partial<FakeKeyEvent>) => void} key dispatch one keydown, with any overrides
 * @property {() => number} keydownCount how many keydown listeners are attached
 * @property {number} prevented how many keydowns were default-prevented
 */

/**
 * A window stub with a keyboard: `key()` dispatches one keydown the way a
 * browser would, and `prevented` counts the default actions we suppressed.
 *
 * @returns {FakeKeyboard} the stub, ready to pass to a TextDisplay as `window`
 */
function makeKeyboard() {
  const listeners = new Map();
  let prevented = 0;

  return {
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    key(key, extra = {}) {
      const event = {
        key,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        isComposing: false,
        preventDefault() {
          prevented += 1;
        },
        ...extra,
      };
      for (const listener of [...(listeners.get('keydown') ?? [])]) listener(event);
    },
    keydownCount() {
      return listeners.get('keydown')?.size ?? 0;
    },
    get prevented() {
      return prevented;
    },
  };
}

/**
 * The fake keyboard stands in for the window the editor listens on.
 *
 * @param {FakeKeyboard} keyboard the stub
 * @returns {Window} the same object, as the layer's window
 */
function asWindow(keyboard) {
  return /** @type {Window} */ (/** @type {unknown} */ (keyboard));
}

/**
 * A laid-out text layer on the fake keyboard: 400x120 pixels, so 50 columns by
 * 10 rows of 8x12 cells.
 *
 * @param {FakeKeyboard} keyboard the window stub the editor listens on
 * @returns {TextDisplay} the layer, ready for `input()`
 */
function makeText(keyboard) {
  const text = new TextDisplay({ atlas: ATLAS, window: asWindow(keyboard) });
  text.layout(pageOf(400, 120));
  return text;
}

/* ------------------------------------------------------------ echo / enter */

await check('input echoes a prompt and the typed line, then resolves on Enter', async () => {
  const keyboard = makeKeyboard();
  const text = makeText(keyboard);
  assert.equal(text.cols, 50);
  assert.equal(text.rows, 10);

  text.row = 2;
  text.column = 3;
  const pending = text.input({ prompt: '> ' });

  assert.equal(text.inputActive, true);
  assert.equal(text.cursorVisible, true, 'the cursor is shown while editing');
  assert.equal(text.cell(3, 2), '>');
  assert.equal(text.cell(4, 2), ' ');
  assert.equal(text.column, 5, 'the cursor follows the prompt');
  assert.equal(text.row, 2);

  text.clearDirty();
  keyboard.key('h');
  keyboard.key('i');
  assert.equal(text.cell(5, 2), 'h');
  assert.equal(text.cell(6, 2), 'i');
  assert.equal(text.column, 7);
  assert.equal(text.dirty, true, 'typing wakes the layer for a repaint');

  keyboard.key('Enter');
  assert.equal(await pending, 'hi');
  assert.equal(text.inputActive, false);
  assert.equal(text.cursorVisible, false, 'the previous cursor visibility is restored');
  assert.equal(text.column, 0);
  assert.equal(text.row, 3, 'Enter moves to the next row');
  assert.equal(keyboard.keydownCount(), 1, 'one owner remains to track held keys');
  assert.equal(text.consoleInput.line, null, 'the editor no longer consumes keys');
  assert.equal(text.cell(3, 2), '>', 'the submitted line stays on screen');
  assert.equal(text.cell(4, 2), ' ');
  assert.equal(text.cell(5, 2), 'h');
  assert.equal(text.cell(6, 2), 'i');
  assert.equal(text.cell(7, 2), ' ', 'no duplicate text after submitting');
});

await check('output while a prompt is open goes above it, and the line survives', async () => {
  const keyboard = makeKeyboard();
  const text = makeText(keyboard);
  text.row = 2;
  text.column = 2;
  const pending = text.input({ prompt: '> ' });
  keyboard.key('d');
  keyboard.key('i');
  keyboard.key('r');
  assert.equal(rowText(text, 2), '  > dir', 'the line being typed is on the prompt row');

  text.print('mounted /mnt/docs\n');

  assert.equal(rowText(text, 2), 'mounted /mnt/docs', 'the answer takes the row the prompt was on');
  assert.equal(rowText(text, 3), '  > dir', 'and the prompt moves down, with what was typed and its offset');
  assert.equal(text.row, 3);
  assert.equal(text.column, 7, 'the caret is still at the end of the typed line');

  keyboard.key('x');
  assert.equal(rowText(text, 3), '  > dirx', 'typing carries on in the new place instead of over the answer');

  keyboard.key('Enter');
  assert.equal(await pending, 'dirx', 'and the line is still the one the next read gets');
});

await check('output at the bottom row scrolls, and the prompt follows it down', async () => {
  const keyboard = makeKeyboard();
  const text = makeText(keyboard);
  text.layout(pageOf(80, 36));
  assert.equal(text.cols, 10);
  assert.equal(text.rows, 3);

  text.print('one\ntwo\n');
  assert.equal(rowText(text, 2), '', 'the caret starts on the bottom row');

  const pending = text.input({ prompt: '$ ' });
  keyboard.key('h');
  keyboard.key('i');
  assert.equal(rowText(text, 2), '$ hi');

  text.print('answer\n');

  assert.equal(rowText(text, 1), 'answer', 'the answer scrolled up with the page');
  assert.equal(rowText(text, 2), '$ hi', 'and the prompt is still on the bottom row, with its text');
  assert.equal(text.row, 2);
  assert.equal(text.column, 4);

  keyboard.key('Enter');
  assert.equal(await pending, 'hi', 'the typed text was never lost');
});

/* -------------------------------------------------------------- editing keys */

await check('Backspace, Delete, arrows, Home and End edit the line', async () => {
  const keyboard = makeKeyboard();
  const text = makeText(keyboard);
  text.row = 0;
  text.column = 0;

  const pending = text.input({ value: 'abcd' });
  assert.equal(text.cell(0, 0), 'a');
  assert.equal(text.cell(3, 0), 'd');
  assert.equal(text.column, 4);

  keyboard.key('ArrowLeft');
  keyboard.key('ArrowLeft');
  assert.equal(text.column, 2, 'Left moves the edit cursor, not the text');

  keyboard.key('Backspace');
  assert.equal(text.cell(0, 0), 'a', 'Backspace removes the character before the cursor');
  assert.equal(text.cell(1, 0), 'c');
  assert.equal(text.cell(2, 0), 'd');
  assert.equal(text.column, 1);

  keyboard.key('Delete');
  assert.equal(text.cell(0, 0), 'a');
  assert.equal(text.cell(1, 0), 'd', 'Delete removes the character at the cursor');
  assert.equal(text.cell(2, 0), ' ', 'the old, longer line is cleared');
  assert.equal(text.column, 1);

  keyboard.key('Home');
  assert.equal(text.column, 0);
  keyboard.key('Backspace');
  assert.equal(text.cell(0, 0), 'a', 'Backspace at column 0 deletes nothing');
  assert.equal(text.column, 0);

  keyboard.key('End');
  assert.equal(text.column, 2, 'End goes to the end of the line');
  keyboard.key('X');
  assert.equal(text.cell(2, 0), 'X');
  assert.equal(text.column, 3);
  keyboard.key('ArrowLeft');
  keyboard.key('Y');
  assert.equal(text.cell(1, 0), 'd');
  assert.equal(text.cell(2, 0), 'Y');
  assert.equal(text.cell(3, 0), 'X');
  assert.equal(text.column, 3);

  const prevented = keyboard.prevented;
  keyboard.key('F5');
  assert.equal(keyboard.prevented, prevented, 'keys the editor does not use are left alone');
  keyboard.key('z', { ctrlKey: true });
  assert.equal(text.cell(4, 0), ' ', 'Ctrl chords are not typed into the line');

  keyboard.key('Enter');
  assert.equal(await pending, 'adYX');
  assert.equal(text.cell(0, 0), 'a');
  assert.equal(text.cell(3, 0), 'X');
  assert.equal(text.row, 1);
});

// Tab once moved the focus to the page's buttons instead of reaching the line.
await check('Tab inserts a tab and keeps the focus in the console', async () => {
  const keyboard = makeKeyboard();
  const text = makeText(keyboard);
  text.row = 0;
  text.column = 0;

  const pending = text.input({ prompt: '> ' });
  keyboard.key('a');
  const prevented = keyboard.prevented;
  keyboard.key('Tab');
  assert.equal(keyboard.prevented, prevented + 1, 'the browser does not move the focus to the next control');
  assert.equal(text.cell(3, 0), ' ', 'a tab uses blank padding, not a CP437 control glyph');
  assert.equal(text.column, 8, 'the cursor advances to the next eight-column stop');

  keyboard.key('b');
  keyboard.key('Tab');
  assert.equal(text.cell(8, 0), 'b', 'typing carries on after the tab');
  assert.equal(text.column, 16);

  keyboard.key('Home');
  keyboard.key('Tab');
  keyboard.key('Enter');
  assert.equal(await pending, '\ta\tb\t', 'the tab is part of the line the console reads');
});

await check('a long line takes no more tabs, and Enter still submits it', async () => {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: asWindow(keyboard) });
  text.layout(pageOf(80, 36));
  assert.equal(text.cols, 10);
  assert.equal(text.rows, 3);

  const pending = text.input();
  for (let index = 0; index < 30; index += 1) keyboard.key('Tab');
  assert.equal(text.typing?.length, 6, 'each row fits a tab to column 8 and one to its right edge');

  keyboard.key('Enter');
  assert.equal(await pending, '\t'.repeat(6), 'the line keeps its tabs, not expanded spaces');
});

await check('tab editing moves and deletes by character while reflowing padding', async () => {
  const keyboard = makeKeyboard();
  const text = makeText(keyboard);
  const pending = text.input({ value: 'a\tc' });
  assert.equal(rowText(text, 0), 'a       c');
  assert.equal(text.column, 9);
  keyboard.key('ArrowLeft');
  assert.equal(text.column, 8);
  keyboard.key('ArrowLeft');
  assert.equal(text.column, 1, 'Left crosses the entire tab');
  keyboard.key('X');
  assert.equal(rowText(text, 0), 'aX      c');
  keyboard.key('Delete');
  assert.equal(rowText(text, 0), 'aXc', 'Delete removes the tab and clears its old padding');
  keyboard.key('Tab');
  assert.equal(rowText(text, 0), 'aX      c');
  keyboard.key('Backspace');
  assert.equal(rowText(text, 0), 'aXc');
  keyboard.key('Enter');
  assert.equal(await pending, 'aXc');
});

await check('tab initial values and history are fitted by displayed width', async () => {
  const keyboard = makeKeyboard();
  const text = makeText(keyboard);
  const first = text.input({ prompt: '>\t', value: 'a\tc' });
  assert.equal(rowText(text, 0), '>       a       c');
  assert.equal(text.column, 17);
  keyboard.key('Enter');
  assert.equal(await first, 'a\tc');
  const second = text.input();
  keyboard.key('ArrowUp');
  assert.equal(rowText(text, 1), 'a       c');
  assert.equal(text.column, 9);
  keyboard.key('ArrowDown');
  assert.equal(rowText(text, 1), '');
  keyboard.key('Enter');
  await second;

  text.layout(pageOf(80, 12));
  const narrow = text.input({ value: 'a\tb\tc' });
  assert.equal(text.typing, 'a\tb\t', 'only complete characters whose displayed cells fit are kept');
  keyboard.key('Enter');
  assert.equal(await narrow, 'a\tb\t');
});

await check('tab insertion refuses edits whose reflow would exceed screen capacity', async () => {
  const keyboard = makeKeyboard();
  const text = makeText(keyboard);
  text.layout(pageOf(80, 12));
  const pending = text.input({ value: 'a\tb' });
  keyboard.key('ArrowLeft');
  keyboard.key('Tab');
  assert.equal(text.typing, 'a\tb', 'a tab before b would push b past the last cell');
  assert.equal(text.column, 8);
  keyboard.key('x');
  assert.equal(text.typing, 'a\txb');
  keyboard.key('y');
  assert.equal(text.typing, 'a\txb', 'ordinary insertion also accounts for tab padding');
  keyboard.key('Home');
  keyboard.key('z');
  assert.equal(text.typing, 'za\txb', 'insertion that only reduces existing padding still fits');
  keyboard.key('Enter');
  assert.equal(await pending, 'za\txb');
});

await check('tab wrapping scrolls the editor and Enter follows the displayed line', async () => {
  const keyboard = makeKeyboard();
  const text = makeText(keyboard);
  text.layout(pageOf(80, 36));
  text.row = 2;
  text.column = 7;
  const pending = text.input({ value: 'a\tb' });
  assert.equal(rowText(text, 1), '       a');
  assert.equal(rowText(text, 2), 'b');
  assert.equal(text.row, 2);
  assert.equal(text.column, 1);
  keyboard.key('Enter');
  assert.equal(await pending, 'a\tb');
  assert.equal(rowText(text, 1), 'b', 'Enter moves below the visual, not logical, last character');
});

await check('tabs survive output while editing and masks hide them as one character', async () => {
  const keyboard = makeKeyboard();
  const text = makeText(keyboard);
  const pending = text.input({ prompt: '> ', value: 'a\tc' });
  text.print('x\ty\n');
  assert.equal(rowText(text, 0), 'x       y');
  assert.equal(rowText(text, 1), '> a     c');
  assert.equal(text.column, 9);
  keyboard.key('Enter');
  assert.equal(await pending, 'a\tc');
  const masked = text.input({ value: 'a\tc', mask: '*' });
  assert.equal(rowText(text, 2), '***');
  assert.equal(text.column, 3);
  keyboard.key('Enter');
  assert.equal(await masked, 'a\tc');
});

/* ------------------------------------------------------------- edges / limit */

// A line that reaches the bottom row scrolls the page up under it, as a
// terminal's does, so a line typed on the last row keeps every character: it
// once stopped at the bottom-right cell, which cut a long form short and left
// the REPL waiting for the rest.
await check('typing past the bottom row scrolls the page up, and stops when the line fills the screen', async () => {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: asWindow(keyboard) });
  text.layout(pageOf(80, 36));
  assert.equal(text.cols, 10);
  assert.equal(text.rows, 3);

  text.print('#');
  text.row = 1;
  text.column = 4;

  const pending = text.input();
  for (const letter of 'abcdefghijklmno') keyboard.key(letter);
  assert.equal(text.cell(0, 0), '#', 'the line and its cursor fit below the origin');
  assert.equal(text.cell(8, 2), 'o');
  assert.equal(text.row, 2);
  assert.equal(text.column, 9);

  keyboard.key('p');
  assert.equal(text.cell(0, 0), ' ', 'the page scrolled up one row, for the cursor');
  assert.equal(text.cell(4, 0), 'a', 'the line starts on the top row now');
  assert.equal(text.cell(9, 1), 'p');
  assert.equal(text.row, 2, 'the cursor follows the line');
  assert.equal(text.column, 0);

  for (const letter of 'qrstuvwxyz') keyboard.key(letter);
  assert.equal(text.cell(9, 2), 'z', '26 cells fit from the origin to the bottom-right');
  keyboard.key('!');
  assert.equal(text.cell(9, 2), 'z', 'a full screen takes no more');
  assert.equal(text.cell(4, 0), 'a', 'and the line keeps its start');

  keyboard.key('Escape');
  assert.equal(await pending, null, 'Escape cancels');
  assert.equal(text.inputActive, false);
  assert.equal(keyboard.keydownCount(), 1);
  assert.equal(text.consoleInput.line, null);
});

await check('a line typed on the bottom row keeps every character, and Enter moves past it', async () => {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: asWindow(keyboard) });
  text.layout(pageOf(80, 36));
  text.print('one\ntwo\n> ');
  assert.equal(text.row, 2);

  const pending = text.input();
  const line = '(list 1 2 3 4 5)';
  for (const letter of line) keyboard.key(letter);
  keyboard.key('Enter');
  assert.equal(await pending, line, 'nothing was cut');
  assert.equal(text.cell(0, 0), '>', 'the rows above scrolled away');
  assert.equal(text.cell(2, 0), '(');
  assert.equal(text.cell(7, 1), ')');
  assert.equal(text.row, 2, 'the next row is the last');
  assert.equal(text.column, 0);
});

/* -------------------------------------------------------------- wrapped line */

await check('a wrapped line is redrawn correctly across rows', async () => {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: asWindow(keyboard) });
  text.layout(pageOf(80, 36));

  const pending = text.input({ prompt: 'p: ' });
  for (const letter of 'abcdefghijkl') keyboard.key(letter);

  assert.equal(text.cell(0, 0), 'p');
  assert.equal(text.cell(1, 0), ':');
  assert.equal(text.cell(9, 0), 'g', 'the prompt and line fill the first row');
  assert.equal(text.cell(0, 1), 'h');
  assert.equal(text.cell(4, 1), 'l');
  assert.equal(text.column, 5);
  assert.equal(text.row, 1);

  keyboard.key('Backspace');
  assert.equal(text.cell(3, 1), 'k');
  assert.equal(text.cell(4, 1), ' ', 'the cell after a short line is blanked');
  assert.equal(text.column, 4);

  keyboard.key('Home');
  keyboard.key('Z');
  assert.equal(text.cell(0, 0), 'p');
  assert.equal(text.cell(3, 0), 'Z', 'the insert happens after the prompt');
  assert.equal(text.cell(9, 0), 'f');
  assert.equal(text.cell(0, 1), 'g');
  assert.equal(text.cell(4, 1), 'k');
  assert.equal(text.cell(5, 1), ' ', 'the old tail is cleared');

  keyboard.key('Enter');
  assert.equal(await pending, 'Zabcdefghijk');
  assert.equal(text.row, 2);
  assert.equal(text.cell(0, 1), 'g', 'the wrapped line stays on screen');
});

/* --------------------------------------------------------------------- mask */

await check('a mask hides the typed text but returns it', async () => {
  const keyboard = makeKeyboard();
  const text = makeText(keyboard);
  text.row = 0;
  text.column = 0;

  const pending = text.input({ prompt: 'Password: ', mask: '*' });
  keyboard.key('a');
  keyboard.key('b');
  keyboard.key('c');

  assert.equal(text.cell(10, 0), '*');
  assert.equal(text.cell(11, 0), '*');
  assert.equal(text.cell(12, 0), '*');
  assert.equal(text.cell(10, 0) === 'a', false, 'the plaintext is never drawn');

  keyboard.key('Enter');
  assert.equal(await pending, 'abc');
  assert.equal(text.cell(10, 0), '*', 'the masked line stays masked');
});

/* --------------------------------------------------------- validation / cancel */

await check('input validates its options and ends on resize or detach', async () => {
  const keyboard = makeKeyboard();
  const bare = new TextDisplay({ atlas: ATLAS });
  assert.throws(() => bare.input(), /window with addEventListener/);

  const text = makeText(keyboard);
  assert.throws(() => text.input({ prompt: 'x'.repeat(500) }), RangeError);
  assert.throws(() => text.input({ mask: '' }), TypeError);
  assert.throws(() => text.input({ mask: 'ab' }), TypeError);
  assert.throws(() => text.input({ mask: '•' }), TypeError, 'the mask must be a CP437 glyph');

  const first = text.input({ prompt: '? ' });
  assert.throws(() => text.input(), /already in progress/);
  keyboard.key('x');
  text.layout(pageOf(80, 36));
  assert.equal(await first, null, 'a resize cancels the pending line');
  assert.equal(text.inputActive, false);
  assert.equal(keyboard.keydownCount(), 1);
  text.consoleInput.dispose();
  assert.equal(text.cursorVisible, false, 'cursor visibility is restored');

  const manager = new DisplayManager();
  manager.registerType(displayMode.text, (options) => new TextDisplay({ ...options, atlas: ATLAS }));
  manager.layout(pageOf(400, 120));
  manager.reset({ 3: displayMode.text });
  const display = /** @type {TextDisplay} */ (manager.display(3));
  const pending = display.input({ prompt: '> ', window: asWindow(keyboard) });
  manager.display(3).mode = displayMode.off;
  assert.equal(await pending, null, 'switching the layer away cancels the pending line');
  assert.equal(display.inputActive, false);
  assert.equal(keyboard.keydownCount(), 0);
});

/* ----------------------------------------------------------------- history */

/**
 * The text one row holds, trailing blanks trimmed.
 *
 * @param {TextDisplay} text the layer to read
 * @param {number} row which row
 * @returns {string} that row's text
 */
function rowText(text, row) {
  let line = '';
  for (let column = 0; column < text.cols; column += 1) line += text.cell(column, row);
  return line.replace(/ +$/u, '');
}

/**
 * Type a line into a fresh editor and accept it with Enter.
 *
 * @param {TextDisplay} text the layer holding the editor
 * @param {FakeKeyboard} keyboard the keyboard the editor listens on
 * @param {string} line what to type
 * @returns {Promise<void>} resolves once the line is accepted
 */
async function accept(text, keyboard, line) {
  const pending = text.input();
  for (const key of line) keyboard.key(key);
  keyboard.key('Enter');
  assert.equal(await pending, line);
}

await check('Up recalls accepted lines newest first, and Down walks back down', async () => {
  const keyboard = makeKeyboard();
  const text = makeText(keyboard);

  await accept(text, keyboard, 'first');
  await accept(text, keyboard, 'second');
  assert.deepEqual(text.history, ['first', 'second'], 'accepted lines are remembered in order');

  const pending = text.input({ prompt: '> ' });
  assert.equal(rowText(text, 2), '>');

  keyboard.key('ArrowUp');
  assert.equal(rowText(text, 2), '> second', 'Up shows the newest line');
  assert.equal(text.column, 8, 'with the cursor at its end');

  keyboard.key('ArrowUp');
  assert.equal(rowText(text, 2), '> first');
  keyboard.key('ArrowUp');
  assert.equal(rowText(text, 2), '> first', 'the oldest line is where Up stops');

  keyboard.key('ArrowDown');
  assert.equal(rowText(text, 2), '> second');
  keyboard.key('ArrowDown');
  assert.equal(rowText(text, 2), '>', 'past the newest line is the empty draft');
  keyboard.key('ArrowDown');
  assert.equal(rowText(text, 2), '>');

  keyboard.key('Enter');
  assert.equal(await pending, '');
  assert.deepEqual(text.history, ['first', 'second'], 'an empty line is not remembered');
});

await check('the half-typed line is kept as a draft and put back', async () => {
  const keyboard = makeKeyboard();
  const text = makeText(keyboard);
  await accept(text, keyboard, 'saved');

  const pending = text.input({ prompt: '$ ' });
  for (const key of 'hal') keyboard.key(key);
  assert.equal(rowText(text, 1), '$ hal');

  keyboard.key('ArrowUp');
  assert.equal(rowText(text, 1), '$ saved', 'Up shows the remembered line');
  keyboard.key('ArrowUp');
  assert.equal(rowText(text, 1), '$ saved', 'one line remembered so far is where it stops');

  keyboard.key('ArrowDown');
  assert.equal(rowText(text, 1), '$ hal', 'the draft comes back as it was');
  assert.equal(text.column, 5, 'with the cursor at its end');

  keyboard.key('ArrowUp');
  keyboard.key('Backspace');
  assert.equal(rowText(text, 1), '$ save', 'a recalled line can be edited');
  keyboard.key('Enter');
  assert.equal(await pending, 'save');
  assert.deepEqual(
    text.history,
    ['saved', 'save'],
    'and is accepted as a new line, leaving the one it came from',
  );
});

await check('a repeated line is remembered once, and the ring forgets the oldest', async () => {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: asWindow(keyboard), historyLimit: 2 });
  text.layout(pageOf(400, 120));

  for (const line of ['a', 'b', 'c']) await accept(text, keyboard, line);
  assert.deepEqual(text.history, ['b', 'c'], 'the oldest line falls off the ring');

  await accept(text, keyboard, 'c');
  assert.deepEqual(text.history, ['b', 'c'], 'and the newest is not stored twice');
});

await check('a cancelled line is not remembered', async () => {
  const keyboard = makeKeyboard();
  const text = makeText(keyboard);
  await accept(text, keyboard, 'kept');

  const first = text.input();
  for (const key of 'gone') keyboard.key(key);
  keyboard.key('Escape');
  assert.equal(await first, null);

  const row = text.row;
  const second = text.input({ prompt: '> ' });
  keyboard.key('ArrowUp');
  assert.equal(rowText(text, row), '> kept', 'Up reaches the accepted line, not the cancelled one');
  keyboard.key('Enter');
  assert.equal(await second, 'kept');
});

await check('a display validates its history limit and starts empty', () => {
  assert.throws(() => new TextDisplay({ atlas: ATLAS, historyLimit: 0 }), /historyLimit/u);
  assert.throws(() => new TextDisplay({ atlas: ATLAS, historyLimit: 2.5 }), /historyLimit/u);

  const text = new TextDisplay({ atlas: ATLAS, historyLimit: 3 });
  assert.deepEqual(text.history, [], 'a new display remembers nothing');
});

/* ----------------------------------------------------------------- report */

const failed = results.filter((result) => result.status === 'fail');

console.log('\ninput paces');
for (const result of results) {
  const label = result.status === 'ok' ? 'ok  ' : 'FAIL';
  console.log(`  ${label} input / ${result.name}`);
  if (result.error) {
    console.log(`       ${result.error.message.split('\n').join('\n       ')}`);
  }
}

console.log(`\n${results.length - failed.length} input checks passed, ${failed.length} failed`);

if (failed.length > 0) process.exitCode = 1;
