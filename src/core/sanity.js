/**
 * The sanity kernel: the core's first program.
 *
 * It does what a stage-1 boot never did — it keeps drawing after `boot()`
 * returns. Each tick compares the machine clock with its own deadline and, once
 * the deadline has passed, paints one more step into its text plane and presents
 * it. Nothing blocks: the driver decides when ticks arrive, so a page can run it
 * at frame rate and a pace can run it on a fake clock.
 *
 * The steps end at the prompt, and the prompt reads: every tick after that polls
 * `read_line`, which is non-blocking, so the machine waits for a line the way a
 * DOS prompt waits — by returning, not by sleeping. A console with no line
 * editor (a headless terminal) answers `unavailable`, and the prompt blinks
 * instead.
 */

import { ABI_VERSION, READ_LINE, SYSCALL } from '../os/abi.js';

/** What the kernel reports about itself, and how its screen behaves. */
export const SANITY = Object.freeze({
  name: 'wdos sanity',
  version: '0.1.0',
  abi: ABI_VERSION,
  /** Milliseconds between steps: slow enough to watch, short enough to finish. */
  stepMs: 200,
  /** Milliseconds the prompt's cursor spends in each state. */
  blinkMs: 500,
  /** Where the characters plane starts; the attributes plane follows it. */
  planeBase: 0x2000,
  /** Bytes reserved for the line `read_line` writes after the planes. */
  lineCapacity: 128,
  /** Bytes reserved for one line of shell output, after the typed line. */
  outputCapacity: 128,
  /** Characters the current path may take, so the prompt always fits a row. */
  pathCapacity: 48,
});

/** Attribute bytes: low nibble foreground, high nibble background. */
const ATTR = Object.freeze({
  banner: 0x1f,
  text: 0x07,
  glyphs: 0x0e,
  frame: 0x0b,
  prompt: 0x0f,
  cursor: 0x70,
});

/** CP437 codes for a double-line box. */
const BOX = Object.freeze({
  topLeft: 0xc9,
  topRight: 0xbb,
  bottomLeft: 0xc8,
  bottomRight: 0xbc,
  horizontal: 0xcd,
  vertical: 0xba,
});

/** CP437's full block: the prompt cursor. */
const BLOCK = 0xdb;

/** Where the frame sits: one row below the status lines, one above the prompt. */
const FRAME_TOP = 4;

/**
 * What one machine has on screen and what it does next.
 *
 * @typedef {object} SanityState
 * @property {number} cols the grid's columns
 * @property {number} rows the grid's rows
 * @property {number} chars byte offset of the characters plane
 * @property {number} attrs byte offset of the attributes plane
 * @property {number} line byte offset `read_line` writes the typed line at
 * @property {number} out byte offset shell output is staged at
 * @property {string} path the directory the prompt shows; `''` is the root
 * @property {number} step how many steps have run
 * @property {number} nextAt the machine time the next step is due
 * @property {boolean} cursor whether the prompt's cursor is showing
 * @property {number} promptRow the cursor's row
 * @property {number} promptColumn the cursor's column
 * @property {number} packed the grid the plane was laid out for
 */

/** @type {WeakMap<import('../os/host.js').Host, SanityState>} */
const states = new WeakMap();

/**
 * Write one cell. Out-of-range cells are dropped rather than clamped, so a small
 * screen costs a step some detail instead of a trap.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {SanityState} state the machine's screen
 * @param {number} column cell column
 * @param {number} row cell row
 * @param {number} code CP437 code
 * @param {number} attribute foreground and background nibbles
 */
function put(host, state, column, row, code, attribute) {
  if (column < 0 || column >= state.cols || row < 0 || row >= state.rows) return;
  const index = row * state.cols + column;
  host.memory.writeU8(state.chars + index, code);
  host.memory.writeU8(state.attrs + index, attribute);
}

/**
 * Write text into the plane, one byte per character.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {SanityState} state the machine's screen
 * @param {number} column first cell column
 * @param {number} row cell row
 * @param {string} value the text to write
 * @param {number} attribute foreground and background nibbles
 */
function text(host, state, column, row, value, attribute) {
  for (let offset = 0; offset < value.length; offset += 1) {
    put(host, state, column + offset, row, value.charCodeAt(offset), attribute);
  }
}

/**
 * Fill one row with a repeated code.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {SanityState} state the machine's screen
 * @param {number} row the row to fill
 * @param {number} code CP437 code to repeat
 * @param {number} attribute foreground and background nibbles
 */
function fillRow(host, state, row, code, attribute) {
  for (let column = 0; column < state.cols; column += 1) {
    put(host, state, column, row, code, attribute);
  }
}

/**
 * Ask the host to copy the plane onto the console.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {SanityState} state the machine's screen
 */
function present(host, state) {
  host.syscall(SYSCALL.present, state.chars, state.attrs);
}

/**
 * Step 1: a blue banner bar, and the grid the kernel was given.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {SanityState} state the machine's screen
 */
function stepBanner(host, state) {
  fillRow(host, state, 0, 0x20, ATTR.banner);
  text(host, state, 0, 0, `${SANITY.name} ${SANITY.version} (abi ${SANITY.abi})`, ATTR.banner);
  text(host, state, 0, 1, `grid: ${state.cols} x ${state.rows} cells`, ATTR.text);
}

/**
 * Step 2: the printable half of CP437, in yellow, wrapped at the grid's width.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {SanityState} state the machine's screen
 */
function stepGlyphs(host, state) {
  let index = 0;
  for (let code = 0x20; code <= 0x7f; code += 1) {
    const row = 2 + Math.floor(index / state.cols);
    if (row >= state.rows) break;
    put(host, state, index % state.cols, row, code, ATTR.glyphs);
    index += 1;
  }
}

/**
 * Step 3: a double-line frame around the screen's working area.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {SanityState} state the machine's screen
 */
function stepFrame(host, state) {
  const bottom = state.rows - 2;
  if (bottom <= FRAME_TOP + 1) return;
  const last = state.cols - 1;

  for (let column = 0; column < state.cols; column += 1) {
    put(host, state, column, FRAME_TOP, BOX.horizontal, ATTR.frame);
    put(host, state, column, bottom, BOX.horizontal, ATTR.frame);
  }
  for (let row = FRAME_TOP; row <= bottom; row += 1) {
    put(host, state, 0, row, BOX.vertical, ATTR.frame);
    put(host, state, last, row, BOX.vertical, ATTR.frame);
  }

  put(host, state, 0, FRAME_TOP, BOX.topLeft, ATTR.frame);
  put(host, state, last, FRAME_TOP, BOX.topRight, ATTR.frame);
  put(host, state, 0, bottom, BOX.bottomLeft, ATTR.frame);
  put(host, state, last, bottom, BOX.bottomRight, ATTR.frame);
  text(host, state, 2, FRAME_TOP, ' sanity ', ATTR.frame);
}

/**
 * Step 4: fill the frame, then scroll its contents up one row the way a kernel
 * has to — by moving cells — and draw the row that scrolled into view.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {SanityState} state the machine's screen
 */
function stepScroll(host, state) {
  const bottom = state.rows - 2;
  if (bottom <= FRAME_TOP + 2) return;

  let line = 0;
  for (let row = FRAME_TOP + 1; row < bottom; row += 1) {
    line += 1;
    text(host, state, 2, row, `line ${String(line).padStart(2, '0')}`, ATTR.text);
  }

  for (let row = FRAME_TOP + 1; row < bottom - 1; row += 1) {
    for (let column = 1; column < state.cols - 1; column += 1) {
      const source = (row + 1) * state.cols + column;
      put(
        host,
        state,
        column,
        row,
        host.memory.readU8(state.chars + source),
        host.memory.readU8(state.attrs + source),
      );
    }
  }

  for (let column = 1; column < state.cols - 1; column += 1) {
    put(host, state, column, bottom - 1, 0x20, ATTR.text);
  }
  text(host, state, 2, bottom - 1, `line ${String(line + 1).padStart(2, '0')} scrolled`, ATTR.text);
}

/**
 * Step 5: the verdict and the prompt, with the cursor left on the prompt.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {SanityState} state the machine's screen
 */
function stepPrompt(host, state) {
  const bottom = state.rows - 2;
  if (bottom > FRAME_TOP + 1) {
    const row = bottom - 1;
    for (let column = 1; column < state.cols - 1; column += 1) {
      put(host, state, column, row, 0x20, ATTR.text);
    }
    text(host, state, 2, row, 'sanity: ok', ATTR.text);
  }

  drawPrompt(host, state);
}

/**
 * Draw the prompt row: `C:\\>` and the block the kernel keeps while it waits.
 *
 * The step that ends the run paints this once, in its plane; from then on the
 * shell prints its own prompts through `write_cells`, at the console's caret.
 * The row is blanked first so the prompt is never drawn over old cells.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {SanityState} state the machine's screen
 */
function drawPrompt(host, state) {
  const row = state.rows - 1;
  for (let column = 0; column < state.cols; column += 1) {
    put(host, state, column, row, 0x20, ATTR.prompt);
  }
  text(host, state, 0, row, 'C:\\>', ATTR.prompt);
  put(host, state, 4, row, BLOCK, ATTR.cursor);

  state.promptRow = row;
  state.promptColumn = 4;
}

/**
 * The prompt the shell prints: the drive, the current path and the caret.
 *
 * @param {SanityState} state the machine's screen
 * @returns {string} the prompt text, ending where the caret goes
 */
function promptText(state) {
  return `C:${state.path === '' ? '\\' : state.path}>`;
}

/**
 * Print one line at the console's caret, through `write_cells`.
 *
 * The shell prints in the same encoding `read_line` reads — CP437 cells — so a
 * command's output is exactly what a line typed back in would contain, and the
 * console keeps the caret and decides when to scroll.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {SanityState} state the machine's screen
 * @param {string} value the line to print; anything past the buffer is cut
 * @param {boolean} [newline=true] end the line, or leave the caret after it
 * @returns {void}
 */
function output(host, state, value, newline = true) {
  const room = newline ? SANITY.outputCapacity - 1 : SANITY.outputCapacity;
  let length = 0;
  for (const char of value) {
    if (length >= room) break;
    host.memory.writeU8(state.out + length, char.charCodeAt(0) & 0xff);
    length += 1;
  }
  if (newline) {
    host.memory.writeU8(state.out + length, 0x0a);
    length += 1;
  }
  if (length > 0) host.syscall(SYSCALL.write_cells, state.out, length);
}

/**
 * Print the prompt at the console's caret, without a newline, so the line editor
 * opens right after it.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {SanityState} state the machine's screen
 * @returns {void}
 */
function printPrompt(host, state) {
  output(host, state, promptText(state), false);
}

/**
 * Run one line the prompt read: split it into a command name and its arguments
 * and hand it to the command table. An empty line is not an error; it just asks
 * for the next one.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {SanityState} state the machine's screen
 * @param {number} length how many cells the line occupies in the buffer
 * @returns {void}
 */
function runLine(host, state, length) {
  const cells = host.memory.readBytes(state.line, length);
  const line = String.fromCharCode(...cells).trim();
  if (line === '') return;

  const space = line.indexOf(' ');
  const name = (space === -1 ? line : line.slice(0, space)).toUpperCase();
  const args = space === -1 ? '' : line.slice(space + 1).trim();
  const command = COMMANDS.find((entry) => entry.name === name);
  if (!command) {
    output(host, state, 'Bad command or file name');
    return;
  }
  command.run(host, state, args);
}

/**
 * `CD`: with no argument print the current directory; otherwise walk the path
 * the argument names. There is no filesystem behind it yet, so any name is
 * accepted and only `.`, `..` and a leading `\` are interpreted; a path longer
 * than the kernel's buffer leaves the current one alone.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {SanityState} state the machine's screen
 * @param {string} args everything after the command name, trimmed
 * @returns {void}
 */
function changeDirectory(host, state, args) {
  if (args === '') {
    output(host, state, `C:${state.path === '' ? '\\' : state.path}`);
    return;
  }

  /** @type {string[]} */
  const parts = args.startsWith('\\') || state.path === '' ? [] : state.path.slice(1).split('\\');
  for (const part of args.toUpperCase().split('\\')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      parts.pop();
      continue;
    }
    parts.push(part);
  }

  const path = parts.length === 0 ? '' : `\\${parts.join('\\')}`;
  if (path.length <= SANITY.pathCapacity) state.path = path;
}

/**
 * `DIR`: list the directory the prompt is in. There is no filesystem yet, so a
 * listing is the header and the one honest answer.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {SanityState} state the machine's screen
 * @param {string} _args unused: `DIR` takes no arguments yet
 * @returns {void}
 */
function listDirectory(host, state, _args) {
  output(host, state, ` Directory of C:${state.path === '' ? '\\' : state.path}`);
  output(host, state, '(no files)');
}

/**
 * The command table: the whole shell for now. A command is a name and the
 * routine that runs it, and every line the prompt reads goes through here.
 *
 * @type {ReadonlyArray<{
 *   name: string,
 *   run: (host: import('../os/host.js').Host, state: SanityState, args: string) => void,
 * }>}
 */
const COMMANDS = Object.freeze([
  { name: 'CD', run: changeDirectory },
  { name: 'DIR', run: listDirectory },
]);

/**
 * Blink the prompt's block cursor, for a console that has no line editor to hand
 * the caret to. A machine with a keyboard stops blinking once it starts reading.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {SanityState} state the machine's screen
 * @returns {number} 1 when the phase flipped and the plane was painted, 0 otherwise
 */
function blink(host, state) {
  const now = host.syscall(SYSCALL.timeMs);
  if (now < state.nextAt) return 0;

  state.cursor = !state.cursor;
  put(
    host,
    state,
    state.promptColumn,
    state.promptRow,
    state.cursor ? BLOCK : 0x20,
    state.cursor ? ATTR.cursor : ATTR.prompt,
  );
  state.nextAt = now + SANITY.blinkMs;

  present(host, state);
  return 1;
}

/**
 * Wait for a line at the prompt, run it, and put the prompt back. The console's
 * editor draws what is typed; the shell prints its answer through `write_cells`,
 * so output lands where the prompt is and scrolls like a program's would.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {SanityState} state the machine's screen
 * @returns {number} 1 when something was painted, 0 while the machine waits
 */
function readCommand(host, state) {
  // A row with no cell after the prompt has nowhere to put a caret.
  if (state.promptColumn + 1 >= state.cols) return blink(host, state);

  const origin = state.promptColumn | (state.promptRow << 16);
  const count = host.syscall(SYSCALL.read_line, state.line, SANITY.lineCapacity, origin);
  if (count === READ_LINE.waiting) return 0;
  if (count === READ_LINE.unavailable) return blink(host, state);

  if (count > 0) runLine(host, state, count);
  printPrompt(host, state);
  return 1;
}

/** The steps, in the order the timer releases them. */
const STEPS = [stepBanner, stepGlyphs, stepFrame, stepScroll, stepPrompt];

/**
 * Boot the kernel: blank the console, ask for the grid, lay the plane out and
 * present an empty screen. The first step is due one `stepMs` from now.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @returns {void}
 */
export function boot(host) {
  const memory = host.memory;
  host.syscall(SYSCALL.clear);

  const packed = host.syscall(SYSCALL.consoleSize);
  const cols = packed & 0xffff;
  const rows = packed >>> 16;
  const cells = cols * rows;
  const chars = SANITY.planeBase;
  const attrs = chars + cells;
  const line = attrs + cells;
  const out = line + SANITY.lineCapacity;

  while (memory.byteLength < out + SANITY.outputCapacity) memory.grow(1);

  /** @type {SanityState} */
  const state = {
    cols,
    rows,
    chars,
    attrs,
    line,
    out,
    path: '',
    step: 0,
    nextAt: host.syscall(SYSCALL.timeMs) + SANITY.stepMs,
    cursor: true,
    promptRow: rows - 1,
    promptColumn: 4,
    packed,
  };
  states.set(host, state);

  for (let row = 0; row < rows; row += 1) fillRow(host, state, row, 0x20, ATTR.text);
  present(host, state);
}

/**
 * One unit of machine time: paint the next step once its deadline has passed,
 * then read a line at the prompt once every step has run.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @returns {number} 1 when something was painted, 0 when nothing was due
 */
export function tick(host) {
  const state = states.get(host);
  if (!state) return 0;

  // A resize gives the machine a different grid: lay the plane out again and
  // replay the run, because the old plane's shape belongs to the old grid.
  const packed = host.syscall(SYSCALL.consoleSize);
  if (packed !== state.packed) {
    boot(host);
    return 1;
  }

  if (state.step >= STEPS.length) return readCommand(host, state);

  const now = host.syscall(SYSCALL.timeMs);
  if (now < state.nextAt) return 0;

  const step = STEPS[state.step];
  if (step) {
    step(host, state);
    state.step += 1;
    state.nextAt = now + (state.step < STEPS.length ? SANITY.stepMs : SANITY.blinkMs);
  }

  present(host, state);
  return 1;
}

/** The kernel image `Machine` boots: the sanity program behind the kernel. */
export const SANITY_KERNEL = Object.freeze({ name: SANITY.name, boot, tick });
