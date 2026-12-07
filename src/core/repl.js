/**
 * The Lisp REPL: the core's second program.
 *
 * It prints a prompt, polls a line through `read_line`, reads and evaluates it,
 * prints what the program displayed and the value it produced, and asks again.
 * A failed form prints an error line and returns to the prompt; nothing halts
 * the machine, so a typo costs a line and never the session.
 *
 * It owns no text plane. Every line that should persist goes through
 * `write_cells` at the console's caret, so the console keeps the scrollback, the
 * caret and the decision about when to scroll — the same path the shell's output
 * already takes. That also means a resize needs no re-laying: the console clamps
 * its caret and the next prompt is printed wherever it landed, which is why this
 * kernel never asks for the grid.
 */

import { LispSession } from '../lisp/index.js';
import { CARET_ORIGIN, READ_LINE, SYSCALL } from '../os/abi.js';

/** What the REPL is and how much room it gives one line. */
export const REPL = Object.freeze({
  name: 'wdos lisp',
  version: '0.1.0',
  /** Shown before every line. There is no path yet, so there is no drive-shaped prompt. */
  prompt: '> ',
  /** Bytes one typed line may take: a definition is longer than a DOS command. */
  lineCapacity: 256,
  /** Bytes one printed line may take, before it is cut rather than wrapped. */
  outputCapacity: 256,
  /** Where the typed line is staged in linear memory; output is staged after it. */
  bufferBase: 0x1000,
  /**
   * Milliseconds one form may run. The page paints at 60 fps, so a form that
   * runs away is stopped long before it is felt as a frozen tab.
   */
  evalBudgetMs: 250,
});

/**
 * What one machine's REPL holds: where its buffers are and the session that
 * remembers its definitions.
 *
 * @typedef {object} ReplState
 * @property {number} line byte offset `read_line` writes the typed line at
 * @property {number} out byte offset output is staged at
 * @property {LispSession} session the environment this machine's lines share
 */

/** @type {WeakMap<import('../os/host.js').Host, ReplState>} */
const states = new WeakMap();

/**
 * Write bytes at the console's caret.
 *
 * The console takes cells, exactly the encoding `read_line` hands back, so the
 * REPL prints in the same alphabet it reads and never decodes anything.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {ReplState} state the machine's buffers
 * @param {string} value the text to print; anything past the buffer is cut
 * @param {boolean} [newline=true] end the line, or leave the caret after it
 * @returns {void}
 */
function print(host, state, value, newline = true) {
  const room = newline ? REPL.outputCapacity - 1 : REPL.outputCapacity;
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
 * Print the prompt, without a newline, so the console's line editor opens at the
 * caret just past it.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {ReplState} state the machine's buffers
 * @returns {void}
 */
function printPrompt(host, state) {
  print(host, state, REPL.prompt, false);
}

/**
 * Read the typed line out of linear memory.
 *
 * The bytes are the cells the console drew, one per character, so a line is read
 * back exactly as it was typed.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {ReplState} state the machine's buffers
 * @param {number} length how many bytes the line occupies
 * @returns {string} the line
 */
function readLine(host, state, length) {
  const cells = host.memory.readBytes(state.line, length);
  let line = '';
  for (const code of cells) line += String.fromCharCode(code);
  return line;
}

/**
 * Evaluate one line and print everything it produced: the output first, then the
 * value the REPL echoes, or the error that stopped it.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {ReplState} state the machine's buffers
 * @param {number} length how many bytes the typed line occupies
 * @returns {void}
 */
function runLine(host, state, length) {
  const result = state.session.evaluate(readLine(host, state, length));
  for (const line of result.lines) print(host, state, line.text);
  if (result.error !== null) print(host, state, `error: ${result.error}`);
}

/**
 * Boot the REPL: blank the console, stage the buffers and print the banner and
 * the first prompt.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @returns {void}
 */
export function boot(host) {
  const memory = host.memory;
  host.syscall(SYSCALL.clear);

  const line = REPL.bufferBase;
  const out = line + REPL.lineCapacity;
  while (memory.byteLength < out + REPL.outputCapacity) memory.grow(1);

  /** @type {ReplState} */
  const state = { line, out, session: new LispSession({ timeBudgetMs: REPL.evalBudgetMs }) };
  states.set(host, state);

  print(host, state, `${REPL.name} ${REPL.version}`);
  printPrompt(host, state);
}

/**
 * One unit of machine time: poll the prompt, and once a line is complete, run it
 * and ask for the next one.
 *
 * While the user is still typing, `read_line` answers `waiting` and nothing is
 * painted — a repaint would erase the caret and the echoed line the console's own
 * editor is drawing.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @returns {number} 1 when something was printed, 0 while the prompt waits
 */
export function tick(host) {
  const state = states.get(host);
  if (!state) return 0;

  const count = host.syscall(SYSCALL.read_line, state.line, REPL.lineCapacity, CARET_ORIGIN);
  if (count === READ_LINE.waiting) return 0;
  if (count === READ_LINE.unavailable) return 0;

  if (count > 0) {
    runLine(host, state, count);
    printPrompt(host, state);
    return 1;
  }

  // No line arrived: Escape, Enter on nothing, or a resize that ended the editor.
  // The prompt already on screen is the one we want, so it is rewritten from
  // column 0 instead of appended — a second `> ` would be a lie about how many
  // lines were read. The next tick opens the editor at the caret again.
  print(host, state, `\r${REPL.prompt}`, false);
  return 1;
}

/** The kernel image a machine boots to run Lisp at the prompt. */
export const REPL_KERNEL = Object.freeze({ name: REPL.name, boot, tick });
