/**
 * The console a machine boots into: the kernel's text, framed and laid out for
 * the page.
 *
 * `public/app.js` hands this module a text layer and the kernel it loaded;
 * `createConsole` boots that kernel once, keeps every byte it printed, and `paint`
 * lays that output inside the double-line frame. The boot output lives in the
 * console's own buffer rather than going straight into the text layer, because a
 * resize reprints the whole frame: the machine boots once and every repaint
 * presents the same boot, which is exactly what the machine lifecycle allows.
 */

import { color } from '../display/color.js';
import { createMachine } from './index.js';

/** CP437 code points for double-line box drawing. */
const BOX = {
  topLeft: String.fromCharCode(0xc9),
  topRight: String.fromCharCode(0xbb),
  bottomLeft: String.fromCharCode(0xc8),
  bottomRight: String.fromCharCode(0xbc),
  horizontal: String.fromCharCode(0xcd),
  vertical: String.fromCharCode(0xba),
};

/**
 * One body row: its text, foreground and background.
 *
 * @typedef {[text: string, fg: import('../display/color.js').Color, bg: import('../display/color.js').Color | null]} Row
 */

/**
 * The page the console lays itself out against. The real page carries its canvas
 * and listeners too; painting only reads the size and the pixel ratio.
 *
 * @typedef {object} PageDescriptor
 * @property {number} width the page width in CSS pixels
 * @property {number} height the page height in CSS pixels
 * @property {number} dpr the device pixel ratio
 */

/**
 * The terminal a machine prints into while it boots, and the lines it holds.
 * `clear` empties the buffer, exactly as it would blank a screen.
 *
 * @typedef {object} ConsoleBuffer
 * @property {import('./host.js').Terminal} terminal the terminal to hand a machine
 * @property {() => string[]} lines what has been printed since the last clear
 */

/**
 * @returns {ConsoleBuffer} a buffer and the terminal wired to it
 */
function makeBuffer() {
  let output = '';
  return {
    terminal: {
      print(text) {
        output += text;
      },
      clear() {
        output = '';
      },
    },
    lines() {
      return output.replace(/\n$/u, '').split('\n');
    },
  };
}

/**
 * The booted machine and the step that presents it.
 *
 * @typedef {object} Console
 * @property {import('./index.js').Machine} machine the booted machine
 * @property {(page: PageDescriptor) => void} paint lay the frame and banner out for a page
 */

/**
 * Boot the kernel and return the console that presents it.
 *
 * @param {object} options what the console prints through
 * @param {import('../display/text.js').TextDisplay} options.text the text layer to paint into
 * @param {import('./memory.js').Memory} [options.memory] the kernel's memory; a fresh image by default
 * @param {import('./index.js').KernelImage} [options.kernel] the kernel to boot; the JS stage-1 kernel by default
 * @returns {Console} the booted machine, its boot output and the paint step
 */
export function createConsole({ text, memory, kernel }) {
  const buffer = makeBuffer();
  const machine = createMachine({ terminal: buffer.terminal, memory, kernel });
  machine.boot();
  const banner = buffer.lines();

  /**
   * Paint the console: a double-line frame, a status header, the kernel's boot
   * output and, when the page is tall enough for it, the 0x20-0xFF CP437 glyph
   * sheet.
   *
   * @param {PageDescriptor} page the current page size, in CSS pixels
   * @returns {void}
   */
  function paint(page) {
    text.clear();
    text.color = color.lightGray;
    text.backgroundColor = null;

    const { cols, rows } = text;
    if (cols < 6 || rows < 4) {
      text.print('wdos');
      return;
    }

    const inner = cols - 2;

    /**
     * Print one framed body row: a border, the text clipped to the frame's inner
     * width, and a closing border.
     *
     * @param {string} body the row's text, padded or clipped to `inner` cells
     * @param {import('../display/color.js').Color} [fg] foreground colour
     * @param {import('../display/color.js').Color | null} [bg] background colour, or null
     * @returns {void}
     */
    const row = (body, fg = color.lightGray, bg = null) => {
      text.color = fg;
      text.backgroundColor = bg;
      const clipped = String(body).slice(0, inner).padEnd(inner, ' ');
      text.print(`${BOX.vertical}${clipped}${BOX.vertical}\n`);
    };

    /** @type {Row[]} */
    const lines = [];
    /** The glyph sheet: one 16-code line per row, from 0x20 up to 0xFF. */
    const sheet = [];
    for (let high = 2; high < 16; high += 1) {
      let line = `${high.toString(16).toUpperCase()}0 `;
      for (let low = 0; low < 16; low += 1) {
        const code = high * 16 + low;
        line += code === 0x20 ? ' ' : String.fromCodePoint(code);
      }
      sheet.push(line);
    }

    /** Rows available between the top and bottom frame borders. */
    const capacity = rows - 2;
    /** @type {Row[]} */
    const header = [
      [' wdos - CP437 8x12 text console', color.white, color.blue],
      [
        ` ${cols} x ${rows} cells, page ${page.width} x ${page.height} px, dpr ${page.dpr}`,
        color.lightCyan,
        null,
      ],
      ['', color.lightGray, null],
      ...banner.map((line) => /** @type {Row} */ ([` ${line}`, color.lightGray, null])),
      ['', color.lightGray, null],
      [' Printed with TextDisplay.print(); wrapped and scrolled to this grid.', color.lightGray, null],
      [' Resize the window: frame, status, kernel boot and glyph sheet repaint.', color.yellow, null],
    ];

    if (header.length + 1 + sheet.length <= capacity) {
      lines.push(
        ...header,
        ['', color.lightGray, null],
        ['   0 1 2 3 4 5 6 7 8 9 A B C D E F', color.darkGray, null],
      );
      for (const line of sheet) lines.push([line, color.lightGray, null]);
    } else if (header.length + 1 <= capacity) {
      lines.push(
        ...header,
        ['', color.lightGray, null],
        [' Resize taller to see the 0x20-0xFF glyph sheet.', color.yellow, null],
      );
    } else {
      lines.push(...header);
    }

    text.print(`${BOX.topLeft}${BOX.horizontal.repeat(inner)}${BOX.topRight}\n`);
    const body = lines.slice(0, capacity);
    while (body.length < capacity) body.push(['', color.lightGray, null]);
    for (const [line, fg, bg] of body) row(line, fg, bg);
    text.print(`${BOX.bottomLeft}${BOX.horizontal.repeat(inner)}${BOX.bottomRight}`);

    // A per-cell colour highlight: the first four title cells on a cyan strip.
    text.setCellColor(2, 1, color.black, color.lightCyan);

    // Leave the blinking cursor on the status line.
    text.color = color.lightGray;
    text.backgroundColor = null;
    text.column = 2;
    text.row = 2;
    text.cursorVisible = true;
  }

  return { machine, paint };
}
