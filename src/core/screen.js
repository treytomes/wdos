/**
 * The text screen a kernel paints: a characters plane and an attributes plane in
 * the kernel's own linear memory, copied into the text layer on `present`.
 *
 * This is the core's first device, and it is deliberately memory-mapped in the
 * DOS sense: a kernel writes a cell by writing two bytes, no syscall per cell,
 * and asks the host to present the grid when the frame is ready. The planes are
 * wherever the kernel put them; the host is handed the two addresses.
 *
 * An attribute byte is the familiar VGA one: the low nibble is the foreground,
 * the high nibble the background, both indexes into the sixteen CGA colours.
 */

import { color } from '../display/color.js';

/**
 * The sixteen CGA colours in attribute order: 0 black through 15 white. An
 * attribute's nibble is an index into this list.
 */
export const CGA = Object.freeze([
  color.black,
  color.blue,
  color.green,
  color.cyan,
  color.red,
  color.magenta,
  color.brown,
  color.lightGray,
  color.darkGray,
  color.lightBlue,
  color.lightGreen,
  color.lightCyan,
  color.lightRed,
  color.lightMagenta,
  color.yellow,
  color.white,
]);

/** The glyph a zero byte shows as: CP437's space. */
const SPACE = 0x20;

/**
 * Presents a kernel's text plane through a `TextDisplay`: the grid the kernel
 * draws is the grid the console shows, and each cell carries its own colours.
 */
export class TextScreen {
  /**
   * @param {object} options what the screen draws into
   * @param {import('../display/text.js').TextDisplay} options.text the laid-out text layer
   * @throws {TypeError} when the text layer cannot set a cell
   */
  constructor({ text }) {
    if (!text || typeof text.setCell !== 'function') {
      throw new TypeError('a screen needs a text layer with setCell(column, row, char)');
    }
    this._text = text;
  }

  /** @returns {number} the grid's columns */
  get cols() {
    return this._text.cols;
  }

  /** @returns {number} the grid's rows */
  get rows() {
    return this._text.rows;
  }

  /**
   * Copy one whole plane into the console. The characters plane holds CP437
   * codes, one byte per cell, row-major; the attributes plane holds one byte per
   * cell in the same order.
   *
   * @param {import('../os/memory.js').Memory} memory the kernel's linear memory
   * @param {number} chars byte offset of the characters plane
   * @param {number} attrs byte offset of the attributes plane
   * @returns {number} the number of cells presented
   * @throws {RangeError} when either plane runs outside memory
   */
  present(memory, chars, attrs) {
    const cols = this.cols;
    const rows = this.rows;

    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < cols; column += 1) {
        const index = row * cols + column;
        const code = memory.readU8(chars + index);
        const attribute = memory.readU8(attrs + index);
        this._text.setCell(column, row, code === 0 ? SPACE : code);
        this._text.setCellColor(
          column,
          row,
          CGA[attribute & 0x0f] ?? color.black,
          CGA[(attribute >> 4) & 0x0f] ?? color.black,
        );
      }
    }

    return cols * rows;
  }
}
