/**
 * The values of cog-lisp's language, as the reference evaluator holds them.
 *
 * TODO.md Track E, E2. The shapes follow cog-lisp's data model: lists are
 * mutable pairs, not arrays; an exact
 * integer is a `bigint` and a float a `number`, so `1` and `1.0` stay apart;
 * strings are mutable unless they are literals; symbols and characters are
 * interned, so `eq?` is identity for both, as it is for cog-lisp's immediate
 * characters and Smalltalk symbols.
 *
 * A Lisp value is one of: `boolean`, `bigint`, `number`, {@link Ratio},
 * {@link Pair}, {@link NIL}, {@link Sym}, {@link Char}, {@link MString}, an
 * `Array` (a vector), {@link HashTable}, {@link Record}, a {@link Procedure},
 * {@link Values}, {@link Condition}, {@link Restart}, a port, {@link Macro},
 * {@link Alias}, {@link EOF} or {@link UNSPECIFIED}.
 */

/**
 * Any Lisp value. The union above is open at run time — a value is whatever a
 * program built — so the evaluator narrows with `instanceof` where it needs to
 * and this alias stays honest about it.
 *
 * @typedef {any} Value
 */

/** A cons cell. Both halves can change (`set-car!`, `set-cdr!`). */
export class Pair {
  /**
   * @param {Value} car the first half
   * @param {Value} cdr the second half
   */
  constructor(car, cdr) {
    /** @type {Value} */ this.car = car;
    /** @type {Value} */ this.cdr = cdr;
  }
}

/** The empty list's class; {@link NIL} is its only instance. */
class Nil {}

/** The empty list. */
export const NIL = new Nil();

/** The value of a form that answers nothing in particular. */
class Unspecified {}
export const UNSPECIFIED = new Unspecified();

/** What a read answers at the end of its input. */
class Eof {}
export const EOF = new Eof();

/** A symbol: interned by name unless `gensym` made it. */
export class Sym {
  /**
   * @param {string} name its spelling
   * @param {boolean} interned whether `string->symbol` of the name finds it
   */
  constructor(name, interned) {
    this.name = name;
    this.interned = interned;
  }
}

/** @type {Map<string, Sym>} */
const SYMBOLS = new Map();

/**
 * The symbol spelled `name`, the same object every time.
 *
 * @param {string} name the spelling
 * @returns {Sym} the interned symbol
 */
export function sym(name) {
  let found = SYMBOLS.get(name);
  if (found === undefined) {
    found = new Sym(name, true);
    SYMBOLS.set(name, found);
  }
  return found;
}

let gensymCount = 0;

/**
 * A new uninterned symbol, unlike any other.
 *
 * @param {string} [prefix] the start of its name
 * @returns {Sym} the symbol
 */
export function gensym(prefix = 'g') {
  gensymCount += 1;
  return new Sym(`${prefix}${gensymCount}`, false);
}

/** A character, interned by code point. */
export class Char {
  /** @param {number} code its Unicode code point */
  constructor(code) {
    this.code = code;
  }
}

/** @type {Map<number, Char>} */
const CHARS = new Map();

/**
 * The character with code point `code`, the same object every time.
 *
 * @param {number} code a Unicode code point
 * @returns {Char} the character
 */
export function char(code) {
  let found = CHARS.get(code);
  if (found === undefined) {
    found = new Char(code);
    CHARS.set(code, found);
  }
  return found;
}

/**
 * A string. Its text is a JavaScript string; `string-set!` replaces it whole,
 * which is slow and fine for a reference. A literal is immutable, as in
 * cog-lisp, which refuses `(string-set! "lit" 0 #\x)`.
 */
export class MString {
  /**
   * @param {string} text the characters
   * @param {boolean} [literal] whether the program's text holds it
   */
  constructor(text, literal = false) {
    this.text = text;
    this.literal = literal;
  }
}

/** An exact fraction in lowest terms, with a positive denominator above one. */
export class Ratio {
  /**
   * @param {bigint} num the numerator
   * @param {bigint} den the denominator, positive and above one
   */
  constructor(num, den) {
    this.num = num;
    this.den = den;
  }
}

/** Vectors a program's text holds, which `vector-set!` refuses. */
export const LITERAL_VECTORS = new WeakSet();

/** More than one value, or none, as `values` answers them. */
export class Values {
  /** @param {Value[]} items the values */
  constructor(items) {
    this.items = items;
  }
}

/** The common class of everything a call can apply. */
export class Procedure {
  /** @param {string | null} name what it prints as, if it has a name */
  constructor(name) {
    this.name = name;
    /** @type {string | null} */
    this.doc = null;
    /** @type {string | null} the section of the reference it is in, for a built-in */
    this.category = null;
    /** @type {Procedure | null} the setter `(set! (proc …) v)` reaches */
    this.setter = null;
  }
}

/** A procedure written in JavaScript. */
export class Primitive extends Procedure {
  /**
   * @param {string} name its name
   * @param {(args: Value[]) => Value} fn the code, given the arguments
   * @param {number} min the fewest arguments it takes
   * @param {number} max the most it takes, `Infinity` for any number
   */
  constructor(name, fn, min, max) {
    super(name);
    this.fn = fn;
    this.min = min;
    this.max = max;
  }
}

/**
 * A condition: what `error` signals and what a primitive's failure becomes.
 * `kind` is the class cog-lisp would make it (`LispError`, `LispUnboundError`,
 * `LispArityError`, `LispReadError`, `LispFileError`), which `%condition-kind?`
 * answers for the vendored `check-error-class`.
 */
export class Condition {
  /**
   * @param {string} kind the cog-lisp class it stands for
   * @param {string} message what `error-object-message` answers
   * @param {Value} irritants what `error-object-irritants` answers, a list
   */
  constructor(kind, message, irritants = NIL) {
    this.kind = kind;
    this.message = message;
    this.irritants = irritants;
  }
}

/** A restart: a name and the `restart-case` that established it. */
export class Restart {
  /**
   * @param {Sym} name the restart's name
   * @param {object} token what the establishing form catches
   */
  constructor(name, token) {
    this.name = name;
    this.token = token;
    this.active = true;
  }
}

/**
 * A hash table. A table keyed by `eq?` or `eqv?` uses the value itself as the
 * key, which matches both for everything this evaluator interns; one keyed by
 * `equal?` keys on the value's written form, which equal values share.
 */
export class HashTable {
  /** @param {'eq' | 'eqv' | 'equal'} kind the equivalence it keys by */
  constructor(kind) {
    this.kind = kind;
    /** @type {Map<Value, {key: Value, value: Value}>} */
    this.map = new Map();
  }
}

/**
 * A record of a type `define-record-type` made (docs/runtime.md, "Records").
 * A record type is a record too, whose type is null and whose fields are its
 * name and its fields' names, as the compiled runtime holds one.
 */
export class Record {
  /**
   * @param {Record | null} type its type, or null for a record type
   * @param {Value[]} fields its fields, in the order the type names them
   */
  constructor(type, fields) {
    this.type = type;
    this.fields = fields;
  }
}

/**
 * A record type's name, without the angle brackets R7RS's examples give one:
 * `<point>` is `point`.
 *
 * @param {Record} type the record type
 * @returns {string} its name
 */
export function recordTypeName(type) {
  const name = /** @type {Sym} */ (type.fields[0]).name;
  return name.length > 2 && name.startsWith('<') && name.endsWith('>') ? name.slice(1, -1) : name;
}

/** A macro: something that turns a form into another before it is analysed. */
export class Macro {
  /**
   * @param {string} name its name, for messages
   * @param {'syntax-rules' | 'define-macro' | 'core'} kind how it was made
   * @param {Value} expander a Lisp procedure, or a JavaScript function for a core form
   */
  constructor(name, kind, expander) {
    this.name = name;
    this.kind = kind;
    this.expander = expander;
    /** @type {string | null} its documentation: its call form, a newline, what it does */
    this.doc = null;
    /** @type {string | null} the section of the reference it is in, for a built-in */
    this.category = null;
  }
}

/**
 * An identifier a hygienic expansion made: it is spelled like `name` and means
 * what `name` means in `env`, the scope where the macro was defined, unless the
 * expansion itself binds it.
 */
export class Alias {
  /**
   * @param {Sym | Alias} name the identifier it renames
   * @param {object} env the scope that gives it meaning
   */
  constructor(name, env) {
    this.name = name;
    this.env = env;
  }

  /** @returns {Sym} the symbol it is spelled with, through any nesting */
  get base() {
    /** @type {Sym | Alias} */
    let id = this.name;
    while (id instanceof Alias) id = id.name;
    return id;
  }
}

/** A port reading characters from a string. */
export class InputPort {
  /** @param {string} text what it reads */
  constructor(text) {
    /** @type {string[]} one entry per code point */
    this.chars = Array.from(text);
    this.pos = 0;
    this.binary = false;
    /** @type {number | null} */
    this.bytePeek = null;
    /** @type {((value: Value, start: number, end: number) => void) | null} explicit transient provenance sink */
    this.sourceCapture = null;
  }
}

/** A live bidirectional terminal port; its output is never a deferred file. */
export class TerminalPort extends InputPort {
  /** @param {(text: string) => void} sink live terminal output */
  constructor(sink) {
    super('');
    this.sink = sink;
    /** @type {string[]} */
    this.chunks = [];
  }
  /** @param {string} text output */
  write(text) { this.sink(text); }
}

/** A port collecting what is written to it, or passing it to a sink. */
export class OutputPort {
  /** @param {((text: string) => void) | null} sink where text goes, or `null` to keep it */
  constructor(sink = null) {
    this.binary = false;
    this.sink = sink;
    /** @type {string[]} */
    this.chunks = [];
  }

  /** @param {string} text the characters to write */
  write(text) {
    if (this.sink === null) this.chunks.push(text);
    else this.sink(text);
  }
}

/**
 * Build a list from an array.
 *
 * @param {Value[]} items the elements
 * @param {Value} [tail] what the last pair's cdr holds
 * @returns {Value} the list
 */
export function list(items, tail = NIL) {
  let result = tail;
  for (let i = items.length - 1; i >= 0; i -= 1) result = new Pair(items[i], result);
  return result;
}

/**
 * The elements of a proper list, or `null` when it is not one (improper or
 * circular).
 *
 * @param {Value} value the list
 * @returns {Value[] | null} its elements
 */
export function listItems(value) {
  /** @type {Value[]} */
  const items = [];
  let slow = value;
  let fast = value;
  while (fast instanceof Pair) {
    items.push(fast.car);
    fast = fast.cdr;
    if (!(fast instanceof Pair)) break;
    items.push(fast.car);
    fast = fast.cdr;
    slow = slow.cdr;
    if (fast === slow) return null;
  }
  return fast === NIL ? items : null;
}

/**
 * Is the value true? Everything is, except `#f`.
 *
 * @param {Value} value the value
 * @returns {boolean} whether it counts as true
 */
export function truthy(value) {
  return value !== false;
}
