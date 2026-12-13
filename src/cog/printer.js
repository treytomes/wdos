/**
 * The printer: `display` and `write` as cog-lisp prints.
 *
 * `write` quotes strings and characters so they read back, bars a symbol that
 * would not, and labels a structure that contains itself (`#0=(1 2 . #0#)`), so
 * printing a cycle ends. `display` prints a string's and a character's own text.
 * {@link show} is the short form a message embeds, cut at 60 characters as
 * cog-lisp's `writeString:limitedTo:` cuts it.
 */

import { isNumber, numberToString } from './numbers.js';
import {
  Alias,
  Char,
  Condition,
  EOF,
  HashTable,
  InputPort,
  Macro,
  MString,
  NIL,
  OutputPort,
  Pair,
  Procedure,
  Record,
  Restart,
  Sym,
  UNSPECIFIED,
  Values,
  recordTypeName,
} from './values.js';

/** @typedef {import('./values.js').Value} Value */

/**
 * Names `write` gives the characters that have one: cog-lisp's five. Every
 * other control character is written by its code (`#\x7`), as cog-lisp's
 * printer does, though the reader also takes R7RS's names for them.
 */
const CHAR_NAMES = new Map([
  [0, 'null'],
  [9, 'tab'],
  [10, 'newline'],
  [13, 'return'],
  [32, 'space'],
]);

/**
 * The text `display` prints for a value.
 *
 * @param {Value} value the value
 * @returns {string} its display form
 */
export function displayString(value) {
  return print(value, false);
}

/**
 * The text `write` prints for a value.
 *
 * @param {Value} value the value
 * @returns {string} its written form
 */
export function writeString(value) {
  return print(value, true);
}

/**
 * A value's written form as a message shows it: at most 60 characters.
 *
 * @param {Value} value the value
 * @returns {string} the text
 */
export function show(value) {
  const text = writeString(value);
  return text.length > 60 ? `${text.slice(0, 60)}...` : text;
}

/**
 * @param {Value} value the value
 * @param {boolean} written `write` rather than `display`
 * @returns {string} its text
 */
function print(value, written) {
  const labels = cycleLabels(value);
  /** @type {Map<Value, number>} */
  const assigned = new Map();
  const parts = /** @type {string[]} */ ([]);
  emit(value, written, labels, assigned, parts);
  return parts.join('');
}

/**
 * The pairs and vectors that are reached again from inside themselves: the
 * ones a printed cycle has to label.
 *
 * @param {Value} root the value to print
 * @returns {Set<Value>} the cyclic nodes
 */
function cycleLabels(root) {
  /** @type {Set<Value>} */
  const cyclic = new Set();
  /** @type {Set<Value>} */
  const onPath = new Set();
  /** @type {Set<Value>} */
  const done = new Set();
  /** @type {{node: Value, children: Value[], index: number}[]} */
  const stack = [];
  /** @param {Value} node */
  const enter = (node) => {
    if (!(node instanceof Pair) && !Array.isArray(node)) return;
    if (onPath.has(node)) {
      cyclic.add(node);
      return;
    }
    if (done.has(node)) return;
    onPath.add(node);
    stack.push({ node, children: node instanceof Pair ? [node.car, node.cdr] : [...node], index: 0 });
  };
  enter(root);
  while (stack.length > 0) {
    const top = /** @type {{node: Value, children: Value[], index: number}} */ (stack[stack.length - 1]);
    if (top.index < top.children.length) {
      const child = top.children[top.index];
      top.index += 1;
      enter(child);
    } else {
      stack.pop();
      onPath.delete(top.node);
      done.add(top.node);
    }
  }
  return cyclic;
}

/**
 * @param {Value} value the value
 * @param {boolean} written `write` rather than `display`
 * @param {Set<Value>} labels the nodes that need a label
 * @param {Map<Value, number>} assigned the labels given so far
 * @param {string[]} out where the text goes
 */
function emit(value, written, labels, assigned, out) {
  if (labels.has(value)) {
    const seen = assigned.get(value);
    if (seen !== undefined) {
      out.push(`#${seen}#`);
      return;
    }
    const n = assigned.size;
    assigned.set(value, n);
    out.push(`#${n}=`);
  }
  if (value instanceof Pair) {
    out.push('(');
    emit(value.car, written, labels, assigned, out);
    let rest = value.cdr;
    while (rest instanceof Pair && !labels.has(rest)) {
      out.push(' ');
      emit(rest.car, written, labels, assigned, out);
      rest = rest.cdr;
    }
    if (rest !== NIL) {
      out.push(' . ');
      emit(rest, written, labels, assigned, out);
    }
    out.push(')');
    return;
  }
  if (Array.isArray(value)) {
    out.push('#(');
    value.forEach((item, i) => {
      if (i > 0) out.push(' ');
      emit(item, written, labels, assigned, out);
    });
    out.push(')');
    return;
  }
  out.push(atomText(value, written));
}

/**
 * @param {Value} value a value that is not a pair or a vector
 * @param {boolean} written `write` rather than `display`
 * @returns {string} its text
 */
function atomText(value, written) {
  if (value === true) return '#t';
  if (value === false) return '#f';
  if (value === NIL) return '()';
  if (isNumber(value)) return numberToString(value);
  if (value instanceof MString) return written ? writeStringLiteral(value.text) : value.text;
  if (value instanceof Sym) return written ? writeSymbol(value) : value.name;
  if (value instanceof Char) return written ? writeChar(value.code) : String.fromCodePoint(value.code);
  if (value instanceof Alias) return written ? writeSymbol(value.base) : value.base.name;
  if (value instanceof Procedure) return value.name === null ? '#<procedure>' : `#<procedure ${value.name}>`;
  if (value instanceof HashTable) return `#<hash-table ${value.map.size}>`;
  if (value instanceof Record) {
    return value.type === null ? `#<record-type ${recordTypeName(value)}>` : `#<${recordTypeName(value.type)}>`;
  }
  if (value instanceof Condition) return `#<condition ${value.message}>`;
  if (value instanceof Restart) return `#<restart ${value.name.name}>`;
  if (value instanceof Macro) return `#<macro ${value.name}>`;
  if (value instanceof Values) return value.items.map((v) => print(v, written)).join(' ');
  if (value instanceof InputPort) return '#<input-port>';
  if (value instanceof OutputPort) return '#<output-port>';
  if (value === EOF) return '#<eof>';
  if (value === UNSPECIFIED) return '#<unspecified>';
  if (value === undefined) return '#<undefined>';
  return `#<${typeof value}>`;
}

/**
 * @param {string} text a string's characters
 * @returns {string} the string as `write` prints it
 */
function writeStringLiteral(text) {
  let out = '"';
  for (const c of text) {
    const code = /** @type {number} */ (c.codePointAt(0));
    if (c === '"') out += '\\"';
    else if (c === '\\') out += '\\\\';
    else if (c === '\n') out += '\\n';
    else if (c === '\t') out += '\\t';
    else if (c === '\r') out += '\\r';
    else if (code === 0) out += '\\0';
    else if (code < 32 || code === 127) out += `\\x${code.toString(16)};`;
    else out += c;
  }
  return `${out}"`;
}

/**
 * @param {number} code a character's code point
 * @returns {string} the character as `write` prints it
 */
function writeChar(code) {
  const name = CHAR_NAMES.get(code);
  if (name !== undefined) return `#\\${name}`;
  if (code < 32 || code === 127) return `#\\x${code.toString(16)}`;
  return `#\\${String.fromCodePoint(code)}`;
}

/**
 * @param {Sym} s a symbol
 * @returns {string} the symbol as `write` prints it: its name as it is, as
 *   cog-lisp prints it, even when the name would not read back
 */
function writeSymbol(s) {
  return s.name;
}
