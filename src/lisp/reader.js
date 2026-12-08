/**
 * The reader: text in, forms out.
 *
 * Lists, numbers, strings, `#t`/`#f`, characters (`#\a`), `'` sugar, quasiquote,
 * unquote, unquote-splicing and `;` comments. It never evaluates anything and
 * never touches a console, so a pace can read source and print it back without
 * a machine.
 *
 * Unclosed input raises a `LispError` flagged `incomplete`: the source could
 * still become a form, so a prompt reads another line before it calls it a
 * fault. The compiled prompt does that, and so do these checks; a source that is
 * given up on reports the error the way it reports any other.
 */

import { LChar, LSymbol, LispError } from './values.js';

/** @typedef {import('./values.js').LispValue} LispValue */

/** A number token: an integer, a decimal, or either with an exponent. */
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** The characters `#\` spells out by name. */
const CHAR_ESCAPES = new Map([
  ['space', ' '],
  ['newline', '\n'],
  ['tab', '\t'],
  ['return', '\r'],
  ['null', '\0'],
]);

/**
 * @param {string} char one character
 * @returns {boolean} whether it separates tokens
 */
function isSpace(char) {
  return char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f';
}

/**
 * Whether a character ends an atom. Square and curly brackets are not syntax in
 * this dialect, so they stay ordinary symbol characters rather than silently
 * stalling the reader.
 *
 * @param {string} char one character
 * @returns {boolean} whether it ends an atom
 */
function isDelimiter(char) {
  return isSpace(char) || "();'`,".includes(char);
}

/** One pass over one source string. Discarded once the forms are out. */
class Reader {
  /** @type {string} */
  #source;

  /** How far into the source the reader has got. */
  #at = 0;

  /** @param {string} source the text to read */
  constructor(source) {
    this.#source = source;
  }

  /**
   * Every form in the source, in order.
   *
   * @returns {LispValue[]} the forms; empty source reads as no forms
   */
  readAll() {
    /** @type {LispValue[]} */
    const forms = [];
    for (;;) {
      this.#skipTrivia();
      if (this.#eof()) return forms;
      forms.push(this.#readForm());
    }
  }

  /** @returns {boolean} whether the source is used up */
  #eof() {
    return this.#at >= this.#source.length;
  }

  /** @returns {string} the next character, or '' at the end */
  #peek() {
    return this.#source[this.#at] ?? '';
  }

  /** @returns {string} the next character, consumed */
  #next() {
    const char = this.#source[this.#at] ?? '';
    this.#at += 1;
    return char;
  }

  /** @returns {string} `line:column` at the reader's position, for an error */
  #lineCol() {
    const before = this.#source.slice(0, this.#at);
    const line = before.split('\n').length;
    const column = this.#at - before.lastIndexOf('\n');
    return `${line}:${column}`;
  }

  /** Skip whitespace and `;` comments. */
  #skipTrivia() {
    while (!this.#eof()) {
      const char = this.#peek();
      if (isSpace(char)) {
        this.#at += 1;
        continue;
      }
      if (char === ';') {
        while (!this.#eof() && this.#peek() !== '\n') this.#at += 1;
        continue;
      }
      break;
    }
  }

  /**
   * Read one form.
   *
   * @returns {LispValue} the form
   * @throws {LispError} when the text is not a form, or stops in the middle of one
   */
  #readForm() {
    this.#skipTrivia();
    if (this.#eof()) throw new LispError('unexpected end of input', true);
    const char = this.#peek();
    if (char === '(') {
      this.#at += 1;
      return this.#readList();
    }
    if (char === ')') throw new LispError(`unexpected ) at ${this.#lineCol()}`);
    if (char === "'") {
      this.#at += 1;
      return [new LSymbol('quote'), this.#readForm()];
    }
    if (char === '`') {
      this.#at += 1;
      return [new LSymbol('quasiquote'), this.#readForm()];
    }
    if (char === ',') {
      this.#at += 1;
      if (this.#peek() === '@') {
        this.#at += 1;
        return [new LSymbol('unquote-splicing'), this.#readForm()];
      }
      return [new LSymbol('unquote'), this.#readForm()];
    }
    if (char === '"') return this.#readString();
    if (char === '#') return this.#readHash();
    return this.#readAtom();
  }

  /**
   * Read the rest of a list, up to its closing parenthesis.
   *
   * @returns {LispValue[]} the list
   * @throws {LispError} when the source ends first
   */
  #readList() {
    /** @type {LispValue[]} */
    const items = [];
    for (;;) {
      this.#skipTrivia();
      if (this.#eof()) throw new LispError('missing ) at end of input', true);
      if (this.#peek() === ')') {
        this.#at += 1;
        return items;
      }
      items.push(this.#readForm());
    }
  }

  /**
   * Read a string literal, honouring the escapes the printer writes.
   *
   * @returns {string} the string's characters
   * @throws {LispError} when the source ends before the closing quote
   */
  #readString() {
    this.#at += 1; // the opening quote
    let out = '';
    while (!this.#eof()) {
      const char = this.#next();
      if (char === '"') return out;
      if (char !== '\\') {
        out += char;
        continue;
      }
      const escape = this.#next();
      if (escape === 'n') out += '\n';
      else if (escape === 't') out += '\t';
      else if (escape === 'r') out += '\r';
      else out += escape;
    }
    throw new LispError('unterminated string', true);
  }

  /**
   * Read `#t`, `#f` or a character literal.
   *
   * @returns {LispValue} the boolean or the character
   * @throws {LispError} when the marker is not one this dialect has
   */
  #readHash() {
    this.#at += 1; // '#'
    const marker = this.#next();
    if (marker === '') throw new LispError('unexpected end of input after #', true);
    if (marker === 't' || marker === 'T') return true;
    if (marker === 'f' || marker === 'F') return false;
    if (marker !== '\\') throw new LispError(`unexpected #${marker} at ${this.#lineCol()}`);

    let name = this.#next();
    if (name === '') throw new LispError('unexpected end of input after #\\', true);
    while (!this.#eof() && !isDelimiter(this.#peek())) name += this.#next();
    const named = CHAR_ESCAPES.get(name.toLowerCase());
    if (named !== undefined) return new LChar(named);
    if ([...name].length === 1) return new LChar(name);
    throw new LispError(`bad character literal: #\\${name}`);
  }

  /**
   * Read a number or a symbol.
   *
   * @returns {LispValue} the number or the symbol
   * @throws {LispError} when the position holds nothing that reads as either
   */
  #readAtom() {
    let text = '';
    while (!this.#eof() && !isDelimiter(this.#peek())) text += this.#next();
    if (text === '') {
      throw new LispError(`unexpected ${JSON.stringify(this.#peek())} at ${this.#lineCol()}`);
    }
    if (NUMBER.test(text)) return Number(text);
    return new LSymbol(text);
  }
}

/**
 * Read every form in a source string.
 *
 * @param {string} source the text to read
 * @returns {LispValue[]} the forms, in order
 * @throws {LispError} when the source is not readable as forms
 */
export function read(source) {
  return new Reader(source).readAll();
}
