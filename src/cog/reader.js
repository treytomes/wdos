/**
 * The reader: cog-lisp's syntax, text in, data out.
 *
 * Everything cog-lisp reads except its `[receiver selector: arg]` sends, which
 * belong to Smalltalk: lists and dotted pairs, vectors, `'` `` ` `` `,` `,@`,
 * strings with R7RS escapes, characters by name or `#\x` code, `#t`/`#true`,
 * numbers with radix and exactness prefixes, `|odd symbols|`, `;` `#| |#` and
 * `#;` comments, and datum labels (`#0=(a . #0#)`) for shared structure.
 *
 * The reader works on an {@link InputPort}, so `read` from a string port and
 * reading a program's source are the same code.
 */

import { CogError } from './errors.js';
import { parseNumber } from './numbers.js';
import { EOF, InputPort, LITERAL_VECTORS, MString, Pair, char, list, sym } from './values.js';

/** @typedef {import('./values.js').Value} Value */

/** Characters that end a token. */
const DELIMITERS = new Set([' ', '\t', '\n', '\r', '\f', '(', ')', '"', ';', '[', ']']);

/** Character names R7RS defines, and the ones cog-lisp adds. */
const CHAR_NAMES = new Map([
  ['alarm', 7],
  ['backspace', 8],
  ['delete', 127],
  ['escape', 27],
  ['newline', 10],
  ['null', 0],
  ['nul', 0],
  ['return', 13],
  ['space', 32],
  ['tab', 9],
  ['linefeed', 10],
]);

/** A marker for `)`, so a list knows where it ends. */
const CLOSE = Symbol('close');
/** A marker for a lone `.` inside a list. */
const DOT = Symbol('dot');

/**
 * A read failure: a condition `read-error?` answers true for.
 *
 * @param {string} message what went wrong
 * @returns {CogError} the failure
 */
function readError(message) {
  const error = new CogError(message, 'LispReadError');
  // Input that stopped inside a datum: a REPL reads another line onto it,
  // as cog-lisp's `isIncomplete` says.
  error.incomplete = /^(unexpected end of input|unterminated)/u.test(message);
  return error;
}

/**
 * Read one datum from a port.
 *
 * @param {InputPort} port where to read
 * @returns {Value} the datum, or {@link EOF} when the input is used up
 * @throws {CogError} a read error, for text that is not a datum
 */
export function read(port) {
  /** @type {Map<number, {value: Value}>} */
  const labels = new Map();
  const datum = readItem(port, labels);
  if (datum === CLOSE) throw readError('unexpected )');
  if (datum === DOT) throw readError('unexpected .');
  return datum;
}

/**
 * Read every datum in a source text.
 *
 * @param {string} text the source
 * @returns {Value[]} the data, in order
 */
export function readAll(text) {
  const port = new InputPort(text);
  /** @type {Value[]} */
  const forms = [];
  for (;;) {
    const datum = read(port);
    if (datum === EOF) return forms;
    forms.push(datum);
  }
}

/**
 * Read source with occurrence ranges in Unicode scalars. Interned symbols have
 * separate occurrences; returned metadata never becomes part of Lisp values.
 * @param {string} text source
 */
export function readSource(text) {
  const port = new InputPort(text);
  /** @type {Array<{value: Value, start: number, end: number, children: any[]}>} */
  const stack = [];
  /** @type {Array<{value: Value, start: number, end: number, children: any[]}>} */
  const roots = [];
  let count = 0;
  port.sourceCapture = (value, start, end) => {
    if (++count > 131072) throw new Error('source analysis: too many syntax nodes');
    const children = [];
    while (stack.length && /** @type {any} */ (stack.at(-1)).start >= start && /** @type {any} */ (stack.at(-1)).end <= end)
      children.unshift(stack.pop());
    stack.push({ value, start, end, children });
  };
  try {
    for (;;) {
      const value = read(port);
      if (value === EOF) return { nodes: roots, error: null };
      const node = stack.at(-1);
      if (node) roots.push(node);
      stack.length = 0;
    }
  } catch (error) {
    return { nodes: roots, error: { message: error instanceof Error ? error.message : String(error),
      start: Math.max(0, port.pos - 1), end: port.pos } };
  } finally { port.sourceCapture = null; }
}

/**
 * @param {InputPort} port the input
 * @returns {string | undefined} the next character, without taking it
 */
function peek(port) {
  return port.chars[port.pos];
}

/**
 * @param {InputPort} port the input
 * @returns {string | undefined} the next character, taken
 */
function next(port) {
  const c = port.chars[port.pos];
  if (c !== undefined) port.pos += 1;
  return c;
}

/**
 * Skip whitespace and comments.
 *
 * @param {InputPort} port the input
 * @param {Map<number, {value: Value}>} labels the datum labels in scope, for `#;`
 */
function skipAtmosphere(port, labels) {
  for (;;) {
    const c = peek(port);
    if (c === undefined) return;
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f') {
      port.pos += 1;
    } else if (c === ';') {
      while (peek(port) !== undefined && peek(port) !== '\n') port.pos += 1;
    } else if (c === '#' && port.chars[port.pos + 1] === '|') {
      port.pos += 2;
      let depth = 1;
      while (depth > 0) {
        const d = next(port);
        if (d === undefined) throw readError('unterminated #| comment');
        if (d === '|' && peek(port) === '#') {
          port.pos += 1;
          depth -= 1;
        } else if (d === '#' && peek(port) === '|') {
          port.pos += 1;
          depth += 1;
        }
      }
    } else if (c === '#' && port.chars[port.pos + 1] === ';') {
      port.pos += 2;
      const capture = port.sourceCapture;
      port.sourceCapture = null;
      try {
        const skipped = readItem(port, labels);
        if (skipped === EOF) throw readError('unexpected end of input after #;');
      } finally { port.sourceCapture = capture; }
    } else {
      return;
    }
  }
}

/**
 * Read the next item: a datum, or a `)` or `.` marker for the list reading it.
 *
 * @param {InputPort} port the input
 * @param {Map<number, {value: Value}>} labels datum labels seen so far
 * @returns {Value | typeof CLOSE | typeof DOT} what was read
 */
function readItem(port, labels) {
  skipAtmosphere(port, labels);
  const start = port.pos;
  const value = readItemBody(port, labels);
  if (value !== EOF && value !== CLOSE && value !== DOT) port.sourceCapture?.(value, start, port.pos);
  return value;
}

/** @param {InputPort} port input @param {Map<number, {value: Value}>} labels labels @returns {Value | typeof CLOSE | typeof DOT} datum */
function readItemBody(port, labels) {
  const c = next(port);
  if (c === undefined) return EOF;
  switch (c) {
    case '(':
      return readList(port, labels, ')');
    case ')':
      return CLOSE;
    case '[':
      throw readError('[...] is a Smalltalk send, which wdos does not have');
    case ']':
      throw readError('unexpected ]');
    case "'":
      return quoted(port, labels, 'quote');
    case '`':
      return quoted(port, labels, 'quasiquote');
    case ',':
      if (peek(port) === '@') {
        port.pos += 1;
        return quoted(port, labels, 'unquote-splicing');
      }
      return quoted(port, labels, 'unquote');
    case '"':
      return new MString(readString(port), true);
    case '|':
      return sym(readBarSymbol(port));
    case '#':
      return readHash(port, labels);
    default: {
      port.pos -= 1;
      const token = readToken(port);
      if (token === '.') return DOT;
      return atom(token);
    }
  }
}

/**
 * @param {InputPort} port the input
 * @param {Map<number, {value: Value}>} labels datum labels
 * @param {string} name the form the sugar stands for
 * @returns {Value} `(name datum)`
 */
function quoted(port, labels, name) {
  const datum = readItem(port, labels);
  if (datum === EOF) throw readError(`unexpected end of input after ${name}`);
  if (datum === CLOSE || datum === DOT) throw readError(`bad syntax after ${name}`);
  return list([sym(name), datum]);
}

/**
 * Read the rest of a list, its `(` already taken.
 *
 * @param {InputPort} port the input
 * @param {Map<number, {value: Value}>} labels datum labels
 * @param {string} closer the character that ends it
 * @returns {Value} the list
 */
function readList(port, labels, closer) {
  /** @type {Value[]} */
  const items = [];
  for (;;) {
    const item = readItem(port, labels);
    if (item === EOF) throw readError(`unexpected end of input: a list is missing its ${closer}`);
    if (item === CLOSE) return list(items);
    if (item === DOT) {
      if (items.length === 0) throw readError('bad dotted list: nothing before the dot');
      const tail = readItem(port, labels);
      if (tail === EOF || tail === CLOSE || tail === DOT) throw readError('bad dotted list');
      const end = readItem(port, labels);
      if (end !== CLOSE) throw readError('bad dotted list: more than one datum after the dot');
      return list(items, tail);
    }
    items.push(item);
  }
}

/**
 * Read a string's characters, its `"` already taken.
 *
 * @param {InputPort} port the input
 * @returns {string} the text
 */
function readString(port) {
  let text = '';
  for (;;) {
    const c = next(port);
    if (c === undefined) throw readError('unterminated string');
    if (c === '"') return text;
    if (c !== '\\') {
      text += c;
      continue;
    }
    const e = next(port);
    switch (e) {
      case 'n':
        text += '\n';
        break;
      case 't':
        text += '\t';
        break;
      case 'r':
        text += '\r';
        break;
      case 'a':
        text += '\u0007';
        break;
      case 'b':
        text += '\b';
        break;
      case '0':
        text += '\0';
        break;
      case '\\':
      case '"':
      case '|':
        text += e;
        break;
      case 'x':
      case 'X': {
        let hex = '';
        while (peek(port) !== undefined && peek(port) !== ';') hex += next(port);
        if (next(port) !== ';' || !/^[0-9a-fA-F]+$/u.test(hex)) throw readError('bad \\x escape in a string');
        text += String.fromCodePoint(Number.parseInt(hex, 16));
        break;
      }
      case undefined:
        throw readError('unterminated string');
      default:
        if (e === '\n' || e === ' ' || e === '\t' || e === '\r') {
          // A line continuation: skip to the end of the line, then its indent.
          port.pos -= 1;
          while (peek(port) === ' ' || peek(port) === '\t') port.pos += 1;
          if (peek(port) === '\r') port.pos += 1;
          if (peek(port) === '\n') port.pos += 1;
          while (peek(port) === ' ' || peek(port) === '\t') port.pos += 1;
        } else {
          throw readError(`unknown escape in a string: \\${e}`);
        }
    }
  }
}

/**
 * Read a `|symbol|`'s name, its first `|` already taken.
 *
 * @param {InputPort} port the input
 * @returns {string} the name
 */
function readBarSymbol(port) {
  let name = '';
  for (;;) {
    const c = next(port);
    if (c === undefined) throw readError('unterminated |symbol|');
    if (c === '|') return name;
    if (c === '\\') {
      const e = next(port);
      if (e === 'x') {
        let hex = '';
        while (peek(port) !== undefined && peek(port) !== ';') hex += next(port);
        next(port);
        name += String.fromCodePoint(Number.parseInt(hex, 16));
      } else if (e !== undefined) {
        name += e;
      }
    } else {
      name += c;
    }
  }
}

/**
 * Read a token up to the next delimiter.
 *
 * @param {InputPort} port the input
 * @returns {string} the token
 */
function readToken(port) {
  let token = '';
  for (;;) {
    const c = peek(port);
    if (c === undefined || DELIMITERS.has(c)) return token;
    token += c;
    port.pos += 1;
  }
}

/**
 * A token as a number, or else a symbol.
 *
 * @param {string} token the token
 * @returns {Value} what it reads as
 */
function atom(token) {
  const parsed = parseNumber(token);
  if (parsed === null) return sym(token);
  if ('error' in parsed) throw readError(parsed.error);
  return parsed.value;
}

/**
 * Read what follows a `#`.
 *
 * @param {InputPort} port the input, the `#` taken
 * @param {Map<number, {value: Value}>} labels datum labels
 * @returns {Value} the datum
 */
function readHash(port, labels) {
  const c = peek(port);
  if (c === '(') {
    port.pos += 1;
    const items = [];
    for (;;) {
      const item = readItem(port, labels);
      if (item === EOF) throw readError('unexpected end of input: a vector is missing its )');
      if (item === CLOSE) break;
      if (item === DOT) throw readError('unexpected . in a vector');
      items.push(item);
    }
    LITERAL_VECTORS.add(items);
    return items;
  }
  if (c === '\\') {
    port.pos += 1;
    const first = next(port);
    if (first === undefined) throw readError('unexpected end of input after #\\');
    let rest = '';
    while (peek(port) !== undefined && !DELIMITERS.has(/** @type {string} */ (peek(port)))) rest += next(port);
    if (rest === '') return char(/** @type {number} */ (first.codePointAt(0)));
    const name = first + rest;
    const named = CHAR_NAMES.get(name.toLowerCase());
    if (named !== undefined) return char(named);
    if ((first === 'x' || first === 'X') && /^[0-9a-fA-F]+$/u.test(rest)) return char(Number.parseInt(rest, 16));
    throw readError(`unknown character name: #\\${name}`);
  }
  if (c !== undefined && /[0-9]/u.test(c)) {
    let digits = '';
    while (peek(port) !== undefined && /[0-9]/u.test(/** @type {string} */ (peek(port)))) digits += next(port);
    const n = Number(digits);
    const mark = next(port);
    if (mark === '#') {
      const label = labels.get(n);
      if (label === undefined) throw readError(`unknown datum label: #${n}#`);
      return label.value;
    }
    if (mark === '=') return readLabelled(port, labels, n);
    throw readError('unknown # syntax');
  }
  const token = `#${readToken(port)}`;
  const lower = token.toLowerCase();
  if (lower === '#t' || lower === '#true') return true;
  if (lower === '#f' || lower === '#false') return false;
  const parsed = parseNumber(token);
  if (parsed === null || 'error' in parsed) throw readError(parsed !== null && 'error' in parsed ? parsed.error : 'unknown # syntax');
  return parsed.value;
}

/** A stand-in for a labelled datum while it is still being read. */
class Placeholder {}

/**
 * Read `#n=datum`: the datum, with every `#n#` inside it pointing back at it.
 *
 * @param {InputPort} port the input
 * @param {Map<number, {value: Value}>} labels datum labels
 * @param {number} n the label
 * @returns {Value} the datum
 */
function readLabelled(port, labels, n) {
  const placeholder = new Placeholder();
  const entry = { value: /** @type {Value} */ (placeholder) };
  labels.set(n, entry);
  const datum = readItem(port, labels);
  if (datum === EOF || datum === CLOSE || datum === DOT) throw readError(`nothing after #${n}=`);
  entry.value = datum;
  patch(datum, placeholder, datum, new Set());
  return datum;
}

/**
 * Replace a placeholder everywhere it stands inside a datum.
 *
 * @param {Value} where the datum to walk
 * @param {Placeholder} placeholder what to replace
 * @param {Value} value what to put there
 * @param {Set<Value>} seen what has been walked, so a cycle ends
 */
function patch(where, placeholder, value, seen) {
  if (seen.has(where)) return;
  if (where instanceof Pair) {
    seen.add(where);
    if (where.car === placeholder) where.car = value;
    else patch(where.car, placeholder, value, seen);
    if (where.cdr === placeholder) where.cdr = value;
    else patch(where.cdr, placeholder, value, seen);
  } else if (Array.isArray(where)) {
    seen.add(where);
    for (let i = 0; i < where.length; i += 1) {
      if (where[i] === placeholder) where[i] = value;
      else patch(where[i], placeholder, value, seen);
    }
  }
}
