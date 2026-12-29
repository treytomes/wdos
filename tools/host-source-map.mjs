/** Transitional build-only Source Map v3 encoding. Origins come from Lisp. */
const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** @param {number} value signed delta */
function vlq(value) {
  let remaining = Math.abs(value) * 2 + (value < 0 ? 1 : 0), output = '';
  do {
    const digit = remaining % 32;
    remaining = Math.floor(remaining / 32);
    output += BASE64[digit + (remaining ? 32 : 0)];
  } while (remaining);
  return output;
}

/** Scalar reader offsets -> zero-based line and UTF-16 column.
 * CRLF is one newline; astral characters occupy two columns.
 * @param {string} source */
export function sourcePositions(source) {
  const positions = [{ line: 0, column: 0 }];
  let line = 0, column = 0, afterCR = false;
  for (const scalar of source) {
    if (scalar === '\r') { line++; column = 0; afterCR = true; }
    else if (scalar === '\n') { if (!afterCR) line++; column = 0; afterCR = false; }
    else if (scalar === '\u2028' || scalar === '\u2029') { line++; column = 0; afterCR = false; }
    else { column += scalar.length; afterCR = false; }
    positions.push({ line, column });
  }
  return positions;
}

/** One column-zero segment per generated line. No invented expression spans.
 * @param {string} source
 * @param {number[]} starts original top-level scalar offsets
 * @param {Array<number|null>} origins original top-level datum index per generated line
 * @param {{sourceName:string,fileName:string,headerLines:number}} options */
export function hostSourceMap(source, starts, origins, { sourceName, fileName, headerLines }) {
  const positions = sourcePositions(source);
  let line = 0, column = 0;
  const segments = Array.from({ length: headerLines }, () => '');
  for (const origin of origins) {
    if (origin === null) { segments.push(''); continue; }
    const offset = starts[origin], position = offset === undefined ? undefined : positions[offset];
    if (!position) throw new Error('host-js: invalid source origin');
    segments.push('AA' + vlq(position.line - line) + vlq(position.column - column));
    line = position.line; column = position.column;
  }
  return { version: 3, file: fileName, sourceRoot: '', sources: [sourceName], sourcesContent: [source],
    names: /** @type {string[]} */([]), mappings: segments.join(';') };
}
