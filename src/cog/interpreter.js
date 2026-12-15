/**
 * The reference evaluator for cog-lisp's language (TODO.md Track E, E2).
 *
 * A form is analysed once into a tree of nodes, then run. Analysis is where
 * cog-lisp's compiler does its work, and it does the same work here: macros
 * expand, names resolve to a local slot or a global cell, and a hygienic
 * expansion's aliases resolve in the scope that defined the macro. That is why
 * the vendored `syntax-rules.lisp` can run unchanged: the `lc-*` calls it makes
 * are this file's scope operations, given to Lisp as primitives.
 *
 * Running is a loop, not a recursion, wherever a call is in tail position: a
 * closure's body replaces the node being run, so a loop written as recursion
 * runs in constant JavaScript stack, through `apply` as well.
 *
 * Conditions follow cog-lisp's `specs/10-phase-7.7-conditions-restarts.md`: a
 * handler runs where the condition was raised, before anything unwinds, so it
 * can invoke a restart established between it and the failure. `guard` tests
 * its clauses there too and unwinds only to run the one that matched. A
 * primitive's failure is a {@link CogError}, which becomes a raise at the call
 * that made it.
 */

import { CogError, GuardUnwind, Interrupt, RestartUnwind, Transfer, Uncaught } from './errors.js';
import { expandHome, normalize } from '../fs/path.js';
import { show } from './printer.js';
import { read, readAll } from './reader.js';
import {
  Alias,
  Condition,
  EOF,
  InputPort,
  LITERAL_VECTORS,
  Macro,
  MString,
  NIL,
  OutputPort,
  Pair,
  Primitive,
  Procedure,
  Restart,
  Sym,
  UNSPECIFIED,
  gensym,
  list,
  listItems,
  sym,
} from './values.js';

/** @typedef {import('./values.js').Value} Value */

/**
 * A node of an analysed form. Its `k` names what it does; the other fields are
 * that kind's own, listed where `analyze` makes it.
 *
 * @typedef {{k: string, [field: string]: any}} Node
 */

/** A slot no definition has written yet: reading it is an error. */
const UNASSIGNED = Symbol('unassigned');

/** What a `guard` handler answers when none of its clauses matches. */
const DECLINE = Symbol('decline');

/** How many closure calls run between two looks at the clock. */
const BUDGET_CALLS = 1 << 16;

/** A global variable: its value, and whether anything has defined it. */
export class Cell {
  /** @param {Sym} name the variable's name */
  constructor(name) {
    this.name = name;
    /** @type {Value} */
    this.value = UNSPECIFIED;
    this.bound = false;
    /** @type {Macro | null} a global macro of this name */
    this.macro = null;
  }
}

/** A compile-time scope: what each identifier means inside it. */
export class Scope {
  /**
   * @param {Scope | null} parent the enclosing scope, `null` for the top level
   * @param {boolean} frame whether it owns a run-time frame
   */
  constructor(parent, frame) {
    this.parent = parent;
    this.frame = frame;
    /** @type {Map<Value, LocalBinding | MacroBinding>} */
    this.map = new Map();
    /** @type {number} how many slots its frame has */
    this.size = 0;
  }

  /**
   * Bind an identifier to a new slot of this scope's frame.
   *
   * @param {Value} id a symbol or an alias
   * @returns {LocalBinding} the binding
   */
  addLocal(id) {
    const binding = new LocalBinding(this, this.size, baseName(id));
    this.size += 1;
    this.map.set(id, binding);
    return binding;
  }
}

/** A variable in a frame. */
class LocalBinding {
  /**
   * @param {Scope} scope the scope whose frame holds it
   * @param {number} index its slot
   * @param {string} name its name, for messages
   */
  constructor(scope, index, name) {
    this.scope = scope;
    this.index = index;
    this.name = name;
  }
}

/** A macro bound in a local scope (`let-syntax`, a body's `define-syntax`). */
class MacroBinding {
  /** @param {Macro} macro the macro */
  constructor(macro) {
    this.macro = macro;
  }
}

/** A run-time frame: a scope's slots, and the frame around it. */
class Frame {
  /**
   * @param {Value[]} vals the slots
   * @param {Frame | null} parent the enclosing frame
   */
  constructor(vals, parent) {
    this.vals = vals;
    this.parent = parent;
  }
}

/** A procedure written in Lisp: a lambda node and the frame it closed over. */
export class Closure extends Procedure {
  /**
   * @param {Node} lambda the analysed lambda
   * @param {Frame | null} frame where it was made
   */
  constructor(lambda, frame) {
    super(lambda.name);
    this.lambda = lambda;
    this.frame = frame;
    this.doc = lambda.doc;
  }
}

/**
 * The symbol an identifier is spelled with.
 *
 * @param {Value} id a symbol or an alias
 * @returns {string} its name
 */
function baseName(id) {
  return id instanceof Alias ? id.base.name : /** @type {Sym} */ (id).name;
}

/**
 * @param {Value} x a value
 * @returns {boolean} whether it is an identifier: a symbol or an alias
 */
export function isIdentifier(x) {
  return x instanceof Sym || x instanceof Alias;
}

/**
 * Whether an identifier is a keyword: a symbol spelled with a leading colon,
 * as `:output-file` is. As the standard has it, a keyword is a constant whose
 * value is itself, so it evaluates to itself and cannot be defined or set.
 *
 * @param {Value} x a value
 * @returns {boolean} whether it is a keyword
 */
export function isKeyword(x) {
  if (!isIdentifier(x)) return false;
  const name = baseName(x);
  return name.length > 1 && name.startsWith(':');
}

/**
 * A datum with every alias replaced by the symbol it is spelled with, sharing
 * whatever needs no change, as cog-lisp's `lc-strip` does.
 *
 * @param {Value} d the datum
 * @param {Map<Value, Value>} [seen] what has been stripped, so a cycle ends
 * @returns {Value} the stripped datum
 */
export function strip(d, seen = new Map()) {
  if (d instanceof Alias) return d.base;
  if (d instanceof Pair) {
    const known = seen.get(d);
    if (known !== undefined) return known;
    seen.set(d, d);
    const a = strip(d.car, seen);
    const b = strip(d.cdr, seen);
    if (a === d.car && b === d.cdr) return d;
    const copy = new Pair(a, b);
    seen.set(d, copy);
    return copy;
  }
  if (Array.isArray(d)) {
    const items = d.map((x) => strip(x, seen));
    if (items.every((x, i) => x === d[i])) return d;
    if (LITERAL_VECTORS.has(d)) LITERAL_VECTORS.add(items);
    return items;
  }
  return d;
}

/**
 * A compile error, in the words cog-lisp's compiler uses.
 *
 * @param {string} message what is wrong
 * @returns {CogError} the error
 */
function compileError(message) {
  return new CogError(message, 'LispCompileError');
}

/**
 * The items of a form that must be a proper list.
 *
 * @param {Value} form the form
 * @returns {Value[]} its items
 */
function items(form) {
  const result = listItems(form);
  if (result === null) throw compileError(`bad syntax: improper list: ${show(strip(form))}`);
  return result;
}

/**
 * The words for a form that does not fit its syntax.
 *
 * @param {string} name the form's keyword
 * @param {Value} form the form
 * @returns {CogError} the error
 */
function badSyntax(name, form) {
  return compileError(`${name}: bad syntax: ${show(strip(form))}`);
}

/**
 * A built-in's documentation, from lib/documentation.lisp.
 *
 * @typedef {object} Documented
 * @property {string} text its call form, a newline, and what it does
 * @property {string | null} category the section of the reference it is in
 */

/**
 * Options for a new interpreter.
 *
 * @typedef {object} InterpreterOptions
 * @property {(path: string) => string} [readFile] reads a file's text; throws when it cannot
 * @property {(path: string, text: string) => void} [writeFile] replaces a file's text; throws when it cannot
 * @property {(path: string) => boolean} [fileExists] whether a file is there
 * @property {(path: string) => boolean} [isDirectory] protected host directory query
 * @property {(path: string) => string} [absoluteFilePath] canonical host path (for directory entries)
 * @property {(path: string) => void} [deleteFile] removes a file; throws when it cannot
 * @property {string[]} [commandLine] what `command-line` answers: the program, then its arguments
 * @property {(text: string) => void} [write] where the console's output goes
 * @property {(table: import('./values.js').HashTable) => void} [onHashTableChange] optional host observer of table mutations
 * @property {string} [libRoot] the folder holding `lib/`'s files, for `require` and the macro expander
 * @property {() => number} [now] a clock in milliseconds, for a time budget (`Date.now` by default)
 * @property {(() => string | null) | null} [readLine] a line typed at the console, for
 *   `read-line` with no port: `''` for one emptied with Escape, and null when the
 *   console gives none (a host without a keyboard throws instead)
 */

/** The reference evaluator: a global environment and the dynamic state of a run. */
export class Interpreter {
  /** @param {InterpreterOptions} [options] the host's hooks */
  constructor(options = {}) {
    this.readFile =
      options.readFile ??
      ((/** @type {string} */ path) => {
        throw new CogError(`cannot open file: ${path}`, 'LispFileError');
      });
    this.writeFile =
      options.writeFile ??
      ((/** @type {string} */ path) => {
        throw new CogError(`cannot open file: ${path}`, 'LispFileError');
      });
    this.fileExists = options.fileExists ?? (() => false);
    this.isDirectory = options.isDirectory ?? (() => false);
    this.absoluteFilePath = options.absoluteFilePath ?? ((path) => path);
    this.deleteFile =
      options.deleteFile ??
      ((/** @type {string} */ path) => {
        throw new CogError(`cannot delete file: ${path}`, 'LispFileError');
      });
    this.commandLine = options.commandLine ?? ['cog'];
    this.onHashTableChange = options.onHashTableChange ?? null;
    this.libRoot = options.libRoot ?? 'lib';
    /** @type {() => number} the clock a time budget is measured by */
    this.now = options.now ?? (() => Date.now());
    /** @type {number | null} when the running form must stop, by {@link Interpreter#now}, or null for never */
    this.deadline = null;
    /** closure calls since the budget was last checked */
    this.calls = 0;
    /** @type {Map<Sym, Cell>} */
    this.globals = new Map();
    /** @type {import('./values.js').Record | null} protected identity of the boot-loaded color record type */
    this.standardColorType = null;
    /** @type {import('./values.js').Record | null} canonical boot-loaded console event type */
    this.standardConsoleEventType = null;
    this.top = new Scope(null, false);
    /** @type {({kind: 'proc', proc: Value} | {kind: 'guard', fn: (c: Value) => Value})[]} */
    this.handlers = [];
    /** @type {Restart[]} innermost last */
    this.restarts = [];
    /** @type {Map<Value, Value>} the parameters parameterize has bound, by key */
    this.dynamic = new Map();
    this.console = new OutputPort(options.write ?? null);
    this.output = this.console;
    /**
     * What `read` with no port reads. At the prompt it is the console's, which
     * has no text until a person types a line (see `readLine`); a file's port
     * replaces it for `with-input-from-file`.
     */
    this.consoleInput = new InputPort('');
    this.input = this.consoleInput;
    /** @type {(() => string | null) | null} */
    this.readLine = options.readLine ?? null;
    /** @type {WeakMap<import('./values.js').InputPort | import('./values.js').OutputPort, { fd: number, path: string, flags: number, closed: boolean }>} */
    this.terminalPorts = new WeakMap();
    /** @type {((path: string, flags: number) => import('./values.js').InputPort | import('./values.js').OutputPort | null) | null} */
    this.openTerminal = null;
    /** @type {((port: Value) => boolean) | null} */
    this.closeTerminal = null;
    /** @type {((port: Value, flags: number) => void) | null} */
    this.checkTerminal = null;
    /** @type {((port: import('./values.js').InputPort) => boolean) | null} */
    this.refillTerminal = null;
    /** @type {(() => void) | null} delivery/error barrier before leaving the VM */
    this.consoleFlush = null;
    /** @type {string[]} the folders of the files being loaded, innermost last */
    this.loadDirs = [];
    /** @type {string[]} the paths of the files being loaded, innermost last */
    this.loadPaths = [];
    /** @type {boolean[]} entry status of each active file frame; never image state */
    this.loadMain = [];
    /** @type {Sym | null} the library the file being loaded declared */
    this.unit = null;
    /** @type {Set<string>} the libraries `require` has loaded */
    this.required = new Set();
    this.expanderLoaded = false;
    /** @type {Primitive | null} */
    this.applyPrimitive = null;
    /** @type {Map<string, (form: Value, scope: Scope) => Node>} */
    this.specials = new Map();
    /** @type {Map<string, Documented>} a special form's documentation, which it has no value to hold */
    this.formDocs = new Map();
    /** @type {Map<Sym, Documented & { value: Value }>} a built-in variable's, while it holds its value */
    this.valueDocs = new Map();
    installSpecials(this);
  }

  /* ------------------------------------------------------- documentation */

  /**
   * Give the built-ins their documentation from lib/documentation.lisp
   * (TODO.md, E10): a procedure and a macro hold theirs, as a closure holds
   * its string; a special form's and a variable's are kept here. A name this
   * evaluator does not bind (the compiled runtime's own) is passed over. An
   * entry is (name category kind call-form description), and its
   * documentation is the call form, a newline and the description.
   *
   * @param {string} text the file's text
   */
  installDocumentation(text) {
    for (const form of readAll(text)) {
      const parts = items(form);
      const [name, category, , call, description] = parts;
      if (!(name instanceof Sym) || name.name === 'categories') continue;
      if (parts.length !== 5 || !(category instanceof MString) || !(call instanceof MString) || !(description instanceof MString)) {
        throw new CogError(`documentation.lisp: not an entry: ${show(form)}`);
      }
      const doc = { text: `${call.text}\n${description.text}`, category: category.text };
      const cell = this.globals.get(name);
      if (this.specials.has(name.name)) {
        this.formDocs.set(name.name, doc);
      } else if (cell?.macro) {
        cell.macro.doc = doc.text;
        cell.macro.category = doc.category;
      } else if (cell?.bound && cell.value instanceof Procedure) {
        cell.value.doc = doc.text;
        cell.value.category = doc.category;
      } else if (cell?.bound) {
        this.valueDocs.set(name, { ...doc, value: cell.value });
      }
    }
  }

  /**
   * The documentation of what a name means here, as `documentation` looks it
   * up: the special form, the macro, or the global's value, in the order a
   * form's head is understood.
   *
   * @param {Sym} name the name
   * @returns {(Documented & { kind: 'function' | 'variable' }) | null} its documentation, or `null`
   */
  documentationOf(name) {
    const form = this.formDocs.get(name.name);
    if (this.specials.has(name.name)) return form === undefined ? null : { ...form, kind: 'function' };
    const cell = this.globals.get(name);
    if (cell === undefined) return null;
    if (cell.macro) return cell.macro.doc === null ? null : { text: cell.macro.doc, category: cell.macro.category, kind: 'function' };
    if (!cell.bound) return null;
    if (cell.value instanceof Procedure) {
      return cell.value.doc === null ? null : { text: cell.value.doc, category: cell.value.category, kind: 'function' };
    }
    const value = this.valueDocs.get(name);
    return value !== undefined && value.value === cell.value ? { text: value.text, category: value.category, kind: 'variable' } : null;
  }

  /* ------------------------------------------------------------- globals */

  /**
   * The global cell of a name, made unbound when it does not exist yet.
   *
   * @param {Sym} name the name
   * @returns {Cell} its cell
   */
  cell(name) {
    let found = this.globals.get(name);
    if (found === undefined) {
      found = new Cell(name);
      this.globals.set(name, found);
    }
    return found;
  }

  /**
   * Define a global, and its library-qualified name when a library is loading.
   *
   * @param {Sym} name the name
   * @param {Value} value its value
   */
  defineGlobal(name, value) {
    const cell = this.cell(name);
    cell.value = value;
    cell.bound = true;
    cell.macro = null;
    this.qualify(name, cell);
  }

  /**
   * Make `library:name` mean the same cell as `name` while a library loads.
   *
   * @param {Sym} name the definition's name
   * @param {Cell} cell its cell
   */
  qualify(name, cell) {
    if (this.unit !== null) this.globals.set(sym(`${this.unit.name}:${name.name}`), cell);
  }

  /**
   * Bind a primitive.
   *
   * @param {string} name its name
   * @param {number} min the fewest arguments
   * @param {number} max the most, `Infinity` for any number
   * @param {(args: Value[]) => Value} fn the code
   * @returns {Primitive} the primitive
   */
  primitive(name, min, max, fn) {
    const p = new Primitive(name, fn, min, max);
    this.defineGlobal(sym(name), p);
    return p;
  }

  /* ------------------------------------------------------------ analysis */

  /**
   * What an identifier means in a scope: a local binding, a local macro, or
   * the symbol of the global it names.
   *
   * @param {Value} id a symbol or an alias
   * @param {Scope} scope the scope it appears in
   * @returns {LocalBinding | MacroBinding | Sym} its meaning
   */
  resolve(id, scope) {
    /** @type {Scope | null} */
    let s = scope;
    while (s !== null) {
      const b = s.map.get(id);
      if (b !== undefined) return b;
      s = s.parent;
    }
    if (id instanceof Alias) return this.resolve(id.name, /** @type {Scope} */ (id.env));
    return /** @type {Sym} */ (id);
  }

  /**
   * The macro a form's head names, if it names one.
   *
   * @param {Value} head the form's first item
   * @param {Scope} scope the scope it appears in
   * @returns {Macro | null} the macro
   */
  macroOf(head, scope) {
    if (!isIdentifier(head)) return null;
    const meaning = this.resolve(head, scope);
    if (meaning instanceof MacroBinding) return meaning.macro;
    if (meaning instanceof Sym) {
      const cell = this.globals.get(meaning);
      if (cell !== undefined && cell.macro !== null) return cell.macro;
    }
    return null;
  }

  /**
   * The special form a form's head names, if it names one.
   *
   * @param {Value} head the form's first item
   * @param {Scope} scope the scope it appears in
   * @returns {string | null} the special form's name
   */
  specialOf(head, scope) {
    if (!isIdentifier(head)) return null;
    const meaning = this.resolve(head, scope);
    if (meaning instanceof Sym && this.specials.has(meaning.name)) return meaning.name;
    return null;
  }

  /**
   * Expand a macro use once.
   *
   * @param {Macro} macro the macro
   * @param {Value} form the use
   * @param {Scope} scope where it is used
   * @returns {Value} the expansion
   */
  expand(macro, form, scope) {
    if (macro.kind === 'core') return macro.expander(form, scope, this);
    if (macro.kind === 'syntax-rules') return this.apply(macro.expander, [form, scope]);
    const operands = items(form).slice(1);
    return this.apply(macro.expander, operands);
  }

  /**
   * Analyse a form into a node.
   *
   * @param {Value} form the form
   * @param {Scope} scope the scope it is in
   * @returns {Node} the node
   */
  analyze(form, scope) {
    for (;;) {
      if (isKeyword(form)) return { k: 'const', v: form instanceof Alias ? form.base : form };
      if (isIdentifier(form)) return this.analyzeVariable(form, scope);
      if (!(form instanceof Pair)) {
        if (form instanceof MString || Array.isArray(form)) return { k: 'const', v: strip(form) };
        return { k: 'const', v: form };
      }
      const head = form.car;
      const special = this.specialOf(head, scope);
      if (special !== null) {
        const handler = /** @type {(form: Value, scope: Scope) => Node} */ (this.specials.get(special));
        return handler(form, scope);
      }
      const macro = this.macroOf(head, scope);
      if (macro !== null) {
        form = this.expand(macro, form, scope);
        continue;
      }
      const parts = items(form);
      return {
        k: 'app',
        fn: this.analyze(parts[0], scope),
        args: parts.slice(1).map((p) => this.analyze(p, scope)),
      };
    }
  }

  /**
   * @param {Value} id an identifier used as a variable
   * @param {Scope} scope where it is used
   * @returns {Node} a reference to it
   */
  analyzeVariable(id, scope) {
    const meaning = this.resolve(id, scope);
    if (meaning instanceof LocalBinding) {
      return { k: 'local', depth: this.depth(scope, meaning.scope), index: meaning.index, name: meaning.name };
    }
    if (meaning instanceof MacroBinding) throw compileError(`${baseName(id)}: a macro, used as a variable`);
    if (this.specials.has(meaning.name)) throw compileError(`${meaning.name}: a special form, used as a variable`);
    const cell = this.cell(meaning);
    if (cell.macro !== null && !cell.bound) throw compileError(`${meaning.name}: a macro, used as a variable`);
    return { k: 'global', cell };
  }

  /**
   * How many frames out a binding's frame is from a scope.
   *
   * @param {Scope} from the scope of the reference
   * @param {Scope} to the scope that owns the binding
   * @returns {number} the frame count
   */
  depth(from, to) {
    let d = 0;
    /** @type {Scope | null} */
    let s = from;
    while (s !== null && s !== to) {
      if (s.frame) d += 1;
      s = s.parent;
    }
    if (s === null) throw compileError('a variable reached from outside its scope');
    return d;
  }

  /**
   * Analyse a body: its definitions (a `define`, `define-syntax` or
   * `define-macro` among its forms, at any position, `begin` spliced) become
   * slots of the scope's frame, visible to every form of the body.
   *
   * @param {Value[]} forms the body's forms
   * @param {Scope} scope a scope that owns a frame
   * @param {string} who the form whose body it is, for messages
   * @returns {Node} the body as a sequence
   */
  analyzeBody(forms, scope, who) {
    if (forms.length === 0) throw compileError(`${who}: empty body`);
    /** @type {({def: LocalBinding, form: Value} | {expr: Value})[]} */
    const steps = [];
    const pending = [...forms];
    while (pending.length > 0) {
      let form = pending.shift();
      for (;;) {
        if (!(form instanceof Pair)) break;
        const special = this.specialOf(form.car, scope);
        if (special !== null) break;
        const macro = this.macroOf(form.car, scope);
        if (macro === null) break;
        form = this.expand(macro, form, scope);
      }
      const special = form instanceof Pair ? this.specialOf(form.car, scope) : null;
      if (special === 'begin') {
        pending.unshift(...items(form).slice(1));
      } else if (special === 'define') {
        const { name, value } = this.parseDefine(form, scope);
        const binding = scope.map.get(name);
        steps.push({
          def: binding instanceof LocalBinding && binding.scope === scope ? binding : scope.addLocal(name),
          form: value,
        });
      } else if (special === 'define-syntax' || special === 'define-macro') {
        const { name, macro } = this.parseMacroDefinition(form, scope, special);
        scope.map.set(name, new MacroBinding(macro));
      } else {
        steps.push({ expr: form });
      }
    }
    const nodes = steps.map((step) => {
      if ('def' in step) {
        const binding = step.def;
        return {
          k: 'setl',
          depth: 0,
          index: binding.index,
          value: this.analyzeNamed(step.form, scope, binding.name),
          define: true,
        };
      }
      return this.analyze(step.expr, scope);
    });
    if (nodes.length === 0 || 'def' in /** @type {object} */ (steps[steps.length - 1])) {
      nodes.push({ k: 'const', v: UNSPECIFIED });
    }
    return nodes.length === 1 ? /** @type {Node} */ (nodes[0]) : { k: 'seq', body: nodes };
  }

  /**
   * Analyse a value that a definition names, so a lambda takes the name.
   *
   * @param {Value} form the value's form
   * @param {Scope} scope its scope
   * @param {string} name the name it is defined as
   * @returns {Node} the node
   */
  analyzeNamed(form, scope, name) {
    const node = this.analyze(form, scope);
    if (node.k === 'lambda' && node.name === null) node.name = name;
    return node;
  }

  /**
   * The name and value form of a `define`.
   *
   * @param {Value} form the define
   * @param {Scope} scope its scope
   * @returns {{name: Value, value: Value}} what it defines
   */
  parseDefine(form, scope) {
    const parts = items(form);
    if (parts.length < 2) throw badSyntax('define', form);
    let target = parts[1];
    let body = parts.slice(2);
    // (define ((curried a) b) ...) defines curried as a procedure answering one.
    while (target instanceof Pair) {
      const lambda = list([coreAlias('lambda', this), target.cdr, ...body]);
      body = [lambda];
      target = target.car;
    }
    if (!isIdentifier(target)) throw compileError(`define: bad name: ${show(strip(target))}`);
    if (isKeyword(target)) throw compileError(`define: ${baseName(target)} is a keyword, a constant`);
    if (body.length > 1) throw badSyntax('define', form);
    void scope;
    return { name: target, value: body.length === 0 ? list([coreAlias('if', this), false, false]) : body[0] };
  }

  /**
   * The name and macro of a `define-syntax` or a `define-macro`.
   *
   * @param {Value} form the definition
   * @param {Scope} scope where it is
   * @param {string} which `define-syntax` or `define-macro`
   * @returns {{name: Value, macro: Macro}} what it defines
   */
  parseMacroDefinition(form, scope, which) {
    const parts = items(form);
    if (which === 'define-macro') {
      const head = parts[1];
      if (!(head instanceof Pair) || !isIdentifier(head.car)) throw badSyntax('define-macro', form);
      const lambda = list([coreAlias('lambda', this), head.cdr, ...parts.slice(2)]);
      const expander = this.run(this.analyzeNamed(lambda, scope, baseName(head.car)), null);
      const macro = new Macro(baseName(head.car), 'define-macro', expander);
      // A string before at least one more form is its documentation, as a
      // lambda's is.
      const doc = parts.length > 3 ? strip(parts[2]) : null;
      if (doc instanceof MString) macro.doc = doc.text;
      return { name: head.car, macro };
    }
    // (define-syntax name [documentation] transformer)
    const name = parts[1];
    if (!isIdentifier(name) || parts.length < 3 || parts.length > 4) throw badSyntax('define-syntax', form);
    const transformer = parts[parts.length - 1];
    const macro = this.transformer(transformer, scope, baseName(name));
    const doc = parts.length === 4 ? strip(parts[2]) : null;
    if (doc instanceof MString) macro.doc = doc.text;
    return { name, macro };
  }

  /**
   * Turn a transformer spec into a macro: `(syntax-rules ...)` through the
   * vendored expander, or an expression answering a macro.
   *
   * @param {Value} spec the transformer's form
   * @param {Scope} scope where the macro is defined
   * @param {string} name the macro's name
   * @returns {Macro} the macro
   */
  transformer(spec, scope, name) {
    if (spec instanceof Pair && this.specialOf(spec.car, scope) === 'syntax-rules') {
      this.loadExpander();
      const make = this.cell(sym('sr-make'));
      const macro = this.apply(make.value, [spec, scope, sym(name)]);
      if (!(macro instanceof Macro)) throw compileError(`${name}: the transformer is not a macro`);
      return macro;
    }
    const value = this.run(this.analyze(spec, scope), null);
    if (!(value instanceof Macro)) throw compileError(`define-syntax: ${name}: not a transformer: ${show(value)}`);
    return value;
  }

  /**
   * Run body, which loads the language's own libraries, with names of their
   * own, as the compiled runtime's are (docs/runtime.md): every global they
   * name is a cell of theirs while they load, holding what the shared one
   * held, so their code keeps the built-ins it saw. Once they are loaded,
   * what they defined is copied to the shared cells, where a program sees it.
   * So a program that redefines `car` changes its own, and `cadr`, `format`
   * and the macro expander go on as before.
   *
   * @param {() => void} body the loading
   */
  withOwnNames(body) {
    const shared = this.globals;
    /** @type {Map<Sym, Cell>} */
    const own = new Map();
    for (const [name, cell] of shared) {
      const copy = new Cell(name);
      copy.value = cell.value;
      copy.bound = cell.bound;
      copy.macro = cell.macro;
      own.set(name, copy);
    }
    this.globals = own;
    try {
      body();
    } finally {
      this.globals = shared;
      /** @type {Map<Cell, Cell>} each cell of theirs, and the shared cell it became */
      const published = new Map();
      for (const [name, cell] of own) {
        const before = shared.get(name);
        if (before !== undefined && before.value === cell.value && before.bound === cell.bound && before.macro === cell.macro) {
          continue;
        }
        // library:name and name were one cell while they loaded: so they stay.
        const target = published.get(cell) ?? this.cell(name);
        shared.set(name, target);
        target.value = cell.value;
        target.bound = cell.bound;
        target.macro = cell.macro;
        published.set(cell, target);
      }
    }
  }

  /** Load `lib/compiler/syntax-rules.lisp` the first time a macro needs it. */
  loadExpander() {
    if (this.expanderLoaded) return;
    this.expanderLoaded = true;
    const savedUnit = this.unit;
    this.unit = null;
    try {
      this.loadFile(`${this.libRoot}/compiler/syntax-rules.lisp`, false, false, null);
    } finally {
      this.unit = savedUnit;
    }
  }

  /**
   * Analyse a lambda's parameters and body.
   *
   * @param {Value} formals `(a b)`, `(a b . rest)` or `rest`
   * @param {Value[]} body the body forms
   * @param {Scope} scope the enclosing scope
   * @param {string | null} name the procedure's name, if a definition gives it one
   * @returns {Node} the lambda node
   */
  analyzeLambda(formals, body, scope, name) {
    const inner = new Scope(scope, true);
    let required = 0;
    let rest = false;
    let f = formals;
    while (f instanceof Pair) {
      if (!isIdentifier(f.car)) throw compileError(`lambda: bad parameter: ${show(strip(f.car))}`);
      inner.addLocal(f.car);
      required += 1;
      f = f.cdr;
    }
    if (f !== NIL) {
      if (!isIdentifier(f)) throw compileError(`lambda: bad parameter list: ${show(strip(formals))}`);
      inner.addLocal(f);
      rest = true;
    }
    let doc = null;
    let forms = body;
    if (forms.length > 1 && forms[0] instanceof MString) {
      doc = forms[0].text;
      forms = forms.slice(1);
    }
    const node = { k: 'lambda', required, rest, size: 0, body: /** @type {Node | null} */ (null), name, doc };
    node.body = this.analyzeBody(forms, inner, 'lambda');
    node.size = inner.size;
    return node;
  }

  /* ------------------------------------------------------------- running */

  /**
   * Evaluate one top-level form: analyse it and run it. A top-level `begin`
   * runs each of its forms as a top-level form, so a macro one defines is there
   * for the next.
   *
   * @param {Value} form the form
   * @returns {Value} its value
   */
  evalTop(form) {
    if (form instanceof Pair && this.specialOf(form.car, this.top) === 'begin') {
      let value = UNSPECIFIED;
      for (const f of items(form).slice(1)) value = this.evalTop(f);
      return value;
    }
    return this.run(this.analyze(form, this.top), null);
  }

  /**
   * Run a node in a frame. Tail positions loop instead of recursing.
   *
   * @param {Node} start the node
   * @param {Frame | null} startFrame its frame
   * @returns {Value} its value
   */
  run(start, startFrame) {
    /** @type {Node} */
    let node = start;
    /** @type {Frame | null} */
    let frame = startFrame;
    for (;;) {
      switch (node.k) {
        case 'const':
          return node.v;
        case 'local': {
          let f = /** @type {Frame} */ (frame);
          for (let d = node.depth; d > 0; d -= 1) f = /** @type {Frame} */ (f.parent);
          const v = f.vals[node.index];
          if (v === UNASSIGNED) return this.raiseError(new CogError(`unbound variable: ${node.name}`, 'LispUnboundError'));
          return v;
        }
        case 'global': {
          const cell = /** @type {Cell} */ (node.cell);
          return cell.bound ? cell.value : this.unbound(cell);
        }
        case 'setl': {
          const v = this.run(node.value, frame);
          let f = /** @type {Frame} */ (frame);
          for (let d = node.depth; d > 0; d -= 1) f = /** @type {Frame} */ (f.parent);
          f.vals[node.index] = v;
          return UNSPECIFIED;
        }
        case 'setg': {
          const cell = /** @type {Cell} */ (node.cell);
          if (!cell.bound) return this.unbound(cell);
          cell.value = this.run(node.value, frame);
          return UNSPECIFIED;
        }
        case 'defg': {
          const v = this.run(node.value, frame);
          this.defineGlobal(node.name, v);
          return UNSPECIFIED;
        }
        case 'if':
          node = this.run(node.test, frame) !== false ? node.then : node.else;
          continue;
        case 'seq': {
          const body = /** @type {Node[]} */ (node.body);
          for (let i = 0; i < body.length - 1; i += 1) this.run(/** @type {Node} */ (body[i]), frame);
          node = /** @type {Node} */ (body[body.length - 1]);
          continue;
        }
        case 'lambda':
          return new Closure(node, frame);
        case 'let': {
          const vals = new Array(node.size).fill(UNASSIGNED);
          const inits = /** @type {Node[]} */ (node.inits);
          for (let i = 0; i < inits.length; i += 1) vals[i] = this.run(/** @type {Node} */ (inits[i]), frame);
          frame = new Frame(vals, frame);
          node = node.body;
          continue;
        }
        case 'app': {
          let fn = this.run(node.fn, frame);
          const argNodes = /** @type {Node[]} */ (node.args);
          let args = new Array(argNodes.length);
          for (let i = 0; i < argNodes.length; i += 1) args[i] = this.run(/** @type {Node} */ (argNodes[i]), frame);
          for (;;) {
            if (fn instanceof Closure) {
              this.calls += 1;
              if (this.calls >= BUDGET_CALLS) this.checkBudget();
              frame = this.bind(fn, args);
              node = fn.lambda.body;
              break;
            }
            if (fn === this.applyPrimitive && args.length === 2) {
              const spread = listItems(args[args.length - 1]);
              if (spread === null) return this.raiseError(new CogError(`apply: not a list: ${show(args[args.length - 1])}`));
              fn = args[0];
              args = [...args.slice(1, -1), ...spread];
              continue;
            }
            return this.applyNonClosure(fn, args);
          }
          continue;
        }
        case 'guard': {
          const result = this.runGuard(node, frame);
          if (result.tail === null) return result.value;
          node = result.tail;
          frame = result.frame;
          continue;
        }
        default:
          throw new Error(`unknown node: ${node.k}`);
      }
    }
  }

  /**
   * A new frame for a closure's call, with the arguments in its slots.
   *
   * @param {Closure} fn the closure
   * @param {Value[]} args the arguments
   * @returns {Frame} the frame
   */
  bind(fn, args) {
    const { required, rest, size } = fn.lambda;
    if (rest ? args.length < required : args.length !== required) {
      const wanted = `${rest ? 'at least ' : ''}${required} ${required === 1 ? 'argument' : 'arguments'}`;
      this.raiseError(new CogError(`${fn.name ?? 'procedure'}: expected ${wanted}, got ${args.length}`, 'LispArityError'));
    }
    const vals = new Array(size).fill(UNASSIGNED);
    for (let i = 0; i < required; i += 1) vals[i] = args[i];
    if (rest) vals[required] = list(args.slice(required));
    return new Frame(vals, fn.frame);
  }

  /**
   * Call anything that is not a closure.
   *
   * @param {Value} fn what is being called
   * @param {Value[]} args the arguments
   * @returns {Value} what it answers
   */
  applyNonClosure(fn, args) {
    if (fn instanceof Primitive) {
      if (args.length < fn.min || args.length > fn.max) {
        const wanted =
          fn.max === Infinity
            ? `at least ${fn.min} ${fn.min === 1 ? 'argument' : 'arguments'}`
            : fn.min === fn.max
              ? `${fn.min} ${fn.min === 1 ? 'argument' : 'arguments'}`
              : `${fn.min} to ${fn.max} arguments`;
        return this.raiseError(new CogError(`${fn.name}: expected ${wanted}, got ${args.length}`, 'LispArityError'));
      }
      try {
        return fn.fn(args);
      } catch (error) {
        // A JavaScript stack overflow is not turned into a condition here: at the
        // deepest frame there is no stack left to raise one with. The top level
        // reports it (index.js).
        if (error instanceof CogError) return this.raiseError(error);
        throw error;
      }
    }
    return this.raiseError(new CogError(`object is not applicable: ${show(fn)}`));
  }

  /**
   * Call a procedure from JavaScript (a primitive calling back into Lisp).
   *
   * @param {Value} fn the procedure
   * @param {Value[]} args the arguments
   * @returns {Value} what it answers
   */
  apply(fn, args) {
    if (fn instanceof Closure) return this.run(fn.lambda.body, this.bind(fn, args));
    if (fn === this.applyPrimitive && args.length === 2) {
      const spread = listItems(args[args.length - 1]);
      if (spread === null) return this.raiseError(new CogError(`apply: not a list: ${show(args[args.length - 1])}`));
      return this.apply(args[0], [...args.slice(1, -1), ...spread]);
    }
    return this.applyNonClosure(fn, args);
  }

  /* ---------------------------------------------------------- conditions */

  /**
   * Raise a primitive's failure as a condition, where it happened.
   *
   * @param {CogError} error the failure
   * @returns {never} control leaves through a handler, a restart or the top
   */
  raiseError(error) {
    const condition = new Condition(error.kind, error.message, list(error.irritants));
    return /** @type {never} */ (this.signal(condition, false));
  }

  /**
   * Raise a value: call the handlers from the innermost out, each with itself
   * and those inside it removed, so a raise in a handler goes outward.
   *
   * @param {Value} payload what is raised
   * @param {boolean} continuable whether a handler's value is the raise's value
   * @returns {Value} the handler's value, for a continuable raise
   */
  signal(payload, continuable) {
    const saved = this.handlers;
    try {
      for (let i = saved.length - 1; i >= 0; i -= 1) {
        const handler = /** @type {(typeof saved)[number]} */ (saved[i]);
        this.handlers = saved.slice(0, i);
        if (handler.kind === 'guard') {
          if (handler.fn(payload) === DECLINE) continue;
          throw new Error('a guard handler returned');
        }
        const value = this.apply(handler.proc, [payload]);
        if (continuable) return value;
        return this.signal(new Condition('LispError', 'handler returned from a non-continuable raise'), false);
      }
    } finally {
      this.handlers = saved;
    }
    // The restarts are named here, while they are still active: by the time the
    // top level sees this, unwinding has taken them down.
    const restarts = this.restarts.filter((r) => r.active).map((r) => r.name.name).reverse();
    throw new Uncaught(payload, restarts);
  }

  /**
   * An unbound global: raise it with `use-value` and `store-value` on offer.
   *
   * @param {Cell} cell the global's cell
   * @returns {Value} the value a restart supplies
   */
  unbound(cell) {
    const token = {};
    const useValue = new Restart(sym('use-value'), token);
    const storeValue = new Restart(sym('store-value'), token);
    const depth = this.restarts.length;
    // Pushed as a restart-case pushes its cases, last first, so invokeRestart's
    // index means the same here: use-value 0, store-value 1.
    this.restarts.push(storeValue, useValue);
    try {
      return this.raiseError(new CogError(`unbound variable: ${cell.name.name}`, 'LispUnboundError'));
    } catch (transfer) {
      if (!(transfer instanceof RestartUnwind) || transfer.token !== token) throw transfer;
      const value = transfer.args[0];
      if (transfer.index === 1) {
        cell.value = value;
        cell.bound = true;
      }
      return value;
    } finally {
      useValue.active = false;
      storeValue.active = false;
      this.restarts.length = depth;
    }
  }

  /**
   * Call a thunk with a handler installed.
   *
   * @param {Value} handler the handler procedure
   * @param {Value} thunk the thunk
   * @returns {Value} what the thunk answers
   */
  withHandler(handler, thunk) {
    const saved = this.handlers;
    this.handlers = [...saved, { kind: 'proc', proc: handler }];
    try {
      return this.apply(thunk, []);
    } finally {
      this.handlers = saved;
    }
  }

  /**
   * Call a thunk with a Common Lisp `handler-bind` handler installed: one that
   * is called where the condition was raised and, when it returns, declines, so
   * the search goes on outward.
   *
   * @param {Value} handler the handler procedure
   * @param {Value} thunk the thunk
   * @returns {Value} what the thunk answers
   */
  withDecliningHandler(handler, thunk) {
    const saved = this.handlers;
    const entry = {
      kind: /** @type {'guard'} */ ('guard'),
      fn: (/** @type {Value} */ condition) => {
        this.apply(handler, [condition]);
        return DECLINE;
      },
    };
    this.handlers = [...saved, entry];
    try {
      return this.apply(thunk, []);
    } finally {
      this.handlers = saved;
    }
  }

  /**
   * Run a `guard`: its body with a handler that tries the clause tests where
   * the condition was raised, and unwinds here only to run the clause that
   * matched.
   *
   * @param {Node} node the guard node
   * @param {Frame | null} frame its frame
   * @returns {{value: Value, tail: Node | null, frame: Frame | null}} the value, or the clause body to run in tail position
   */
  runGuard(node, frame) {
    const token = {};
    const clauseFrame = new Frame(new Array(node.size).fill(UNASSIGNED), frame);
    const clauses = /** @type {Node[]} */ (node.clauses);
    const handler = {
      kind: /** @type {'guard'} */ ('guard'),
      fn: (/** @type {Value} */ condition) => {
        clauseFrame.vals[0] = condition;
        for (let i = 0; i < clauses.length; i += 1) {
          const clause = /** @type {Node} */ (clauses[i]);
          const test = clause.isElse ? true : this.run(clause.test, clauseFrame);
          if (test !== false) throw new GuardUnwind(token, i, test);
        }
        return DECLINE;
      },
    };
    const saved = this.handlers;
    this.handlers = [...saved, handler];
    try {
      return { value: this.run(node.body, new Frame(new Array(node.bodySize).fill(UNASSIGNED), frame)), tail: null, frame: null };
    } catch (transfer) {
      if (!(transfer instanceof GuardUnwind) || transfer.token !== token) throw transfer;
      const clause = /** @type {Node} */ (clauses[transfer.clause]);
      if (clause.arrow) {
        this.handlers = saved;
        const proc = this.run(clause.body, clauseFrame);
        return { value: this.apply(proc, [transfer.test]), tail: null, frame: null };
      }
      if (clause.body === null) return { value: transfer.test, tail: null, frame: null };
      return { value: UNSPECIFIED, tail: clause.body, frame: clauseFrame };
    } finally {
      this.handlers = saved;
    }
  }

  /**
   * cog-lisp's `%restart-case`, which `lib/core.lisp`'s `restart-case` expands
   * to: thunk called with a restart for each `(name . procedure)` of specs.
   * A restart invoked unwinds here and answers its procedure's value on the
   * restart's arguments.
   *
   * @param {Value} thunk the form, as a procedure of no arguments
   * @param {[Sym, Value][]} specs each restart's name and procedure
   * @returns {Value} the form's value, or the invoked restart's
   */
  restartCase(thunk, specs) {
    const token = {};
    const restarts = specs.map(([name]) => new Restart(name, token));
    const depth = this.restarts.length;
    // Innermost last, and the first case is the innermost of its own.
    this.restarts.push(...[...restarts].reverse());
    /** @type {RestartUnwind} */
    let unwound;
    try {
      return this.apply(thunk, []);
    } catch (transfer) {
      if (!(transfer instanceof RestartUnwind) || transfer.token !== token) throw transfer;
      unwound = transfer;
    } finally {
      for (const r of restarts) r.active = false;
      this.restarts.length = depth;
    }
    return this.apply(/** @type {[Sym, Value]} */ (specs[unwound.index])[1], unwound.args);
  }

  /**
   * cog-lisp's `%dynamic-ref`, which `lib/core.lisp`'s parameters read: the
   * value bound to key in this run's dynamic bindings, or fallback.
   *
   * @param {Value} key a parameter's key
   * @param {Value} fallback its global value
   * @returns {Value} its value here
   */
  dynamicRef(key, fallback) {
    return this.dynamic.has(key) ? /** @type {Value} */ (this.dynamic.get(key)) : fallback;
  }

  /**
   * cog-lisp's `%dynamic-bind`, which `lib/core.lisp`'s `parameterize` expands
   * to: thunk called with each key bound to its value, the old bindings given
   * back however it is left.
   *
   * @param {Value[]} keys the parameters' keys
   * @param {Value[]} values their values, already converted
   * @param {Value} thunk the body
   * @returns {Value} the body's value
   */
  dynamicBind(keys, values, thunk) {
    const saved = this.dynamic;
    const bound = new Map(saved);
    keys.forEach((key, i) => bound.set(key, values[i]));
    this.dynamic = bound;
    try {
      return this.apply(thunk, []);
    } finally {
      this.dynamic = saved;
    }
  }

  /**
   * Invoke a restart by name or object.
   *
   * @param {Value} which a symbol or a restart
   * @param {Value[]} args its arguments
   * @returns {never} control unwinds to its restart-case
   */
  invokeRestart(which, args) {
    /** @type {Restart | undefined} */
    let restart;
    if (which instanceof Restart) {
      if (!which.active) throw new CogError(`invoke-restart: restart is not active: ${which.name.name}`);
      restart = which;
    } else if (which instanceof Sym) {
      restart = this.findRestart(which);
      if (restart === undefined) throw new CogError(`invoke-restart: no active restart named ${which.name}`);
    } else {
      throw new CogError(`invoke-restart: not a restart: ${show(which)}`);
    }
    const siblings = this.restarts.filter((r) => r.token === restart.token);
    // The restart-case pushed its cases reversed: index back into its order.
    const index = siblings.length - 1 - siblings.indexOf(restart);
    throw new RestartUnwind(restart.token, index, args);
  }

  /**
   * @param {Sym} name a restart's name
   * @returns {Restart | undefined} the innermost active restart of that name
   */
  findRestart(name) {
    for (let i = this.restarts.length - 1; i >= 0; i -= 1) {
      const r = /** @type {Restart} */ (this.restarts[i]);
      if (r.active && r.name === name) return r;
    }
    return undefined;
  }

  /**
   * Run a top-level form with an `abort` restart on offer, back to the prompt,
   * as cog-lisp's REPL runs each form.
   *
   * @param {() => Value} body the form's evaluation
   * @returns {{value: Value, aborted: boolean}} its value, or that `abort` was invoked
   */
  withAbort(body) {
    const token = {};
    const restart = new Restart(sym('abort'), token);
    const depth = this.restarts.length;
    this.restarts.push(restart);
    try {
      return { value: body(), aborted: false };
    } catch (transfer) {
      if (!(transfer instanceof RestartUnwind) || transfer.token !== token) throw transfer;
      return { value: UNSPECIFIED, aborted: true };
    } finally {
      restart.active = false;
      this.restarts.length = depth;
    }
  }

  /**
   * Stop the running form when it has run past its deadline. Called every
   * {@link BUDGET_CALLS} closure calls, so a loop that never ends is stopped in a
   * host that cannot preempt it, a browser tab above all.
   *
   * @returns {void}
   * @throws {Interrupt} when the deadline has passed
   */
  checkBudget() {
    this.calls = 0;
    if (this.deadline !== null && this.now() > this.deadline) throw new Interrupt();
  }

  /* -------------------------------------------------------------- files */

  /**
   * Load a file: evaluate each of its forms at top level. A relative path is
   * relative to the file that loads it, as cog-lisp's `load` is.
   *
   * @param {string} path the file
   * @param {boolean} [relative] whether a relative path is relative to the loading file (else to the host's root, as a library path is)
   * @param {boolean} [main] whether this file is explicitly being run
   * @param {string | null} [who] explicit loader; null keeps require's file-only contract
   * @returns {Value} the last form's value
   */
  loadFile(path, relative = true, main = false, who = main ? 'run-file' : 'load') {
    const supplied = relative ? this.resolvePath(path) : path;
    const full = who === null ? supplied : this.resolveLoadPath(supplied, who);
    let text;
    try {
      text = this.readFile(full);
    } catch (error) {
      if (error instanceof Transfer) throw error;
      if (full !== supplied) {
        if (error instanceof CogError) {
          if (error.kind !== 'LispFileError') throw error;
          throw new CogError(`${who}: ${error.message}`, error.kind, error.irritants);
        }
        const reason = /** @type {{reason?: unknown}} */ (error)?.reason;
        throw new CogError(`${who}: ${typeof reason === 'string' ? reason : 'file not found'}: ${full}`, 'LispFileError');
      }
      if (error instanceof CogError) throw error;
      throw new CogError(`file not found: ${path}`, 'LispFileError');
    }
    const dir = full.includes('/') ? full.slice(0, full.lastIndexOf('/')) : '.';
    this.loadDirs.push(dir);
    this.loadPaths.push(full);
    this.loadMain.push(main);
    const savedUnit = this.unit;
    this.unit = null;
    try {
      const port = new InputPort(text);
      let value = UNSPECIFIED;
      for (;;) {
        const form = read(port);
        if (form === EOF) return value;
        value = this.evalTop(form);
      }
    } finally {
      this.loadDirs.pop();
      this.loadPaths.pop();
      this.loadMain.pop();
      this.unit = savedUnit;
    }
  }

  /**
   * Resolve an explicit loader's directory entry, never a require or a public
   * Lisp directory predicate. Query/read finish before any execution frame.
   * @param {string} path caller-resolved pathname
   * @param {string} who loader name
   * @returns {string} the actual source filename
   */
  resolveLoadPath(path, who) {
    try {
      normalize(path); // Validate every original component, including discarded ones.
    } catch {
      throw new CogError(`${who}: invalid path or name: ${path}`, 'LispFileError');
    }
    if (path === '' || path.includes('://')) return path;
    if (!this.isDirectory(path)) return path;
    const dir = this.absoluteFilePath(path).replace(/\/+$/u, '');
    const full = `${dir}/init.lisp`;
    if (this.isDirectory(full)) throw new CogError(`${who}: is a directory: ${full}`, 'LispFileError');
    return full;
  }

  /**
   * @param {string} path a path a program gave
   * @returns {string} it, relative to the loading file when it is relative
   */
  resolvePath(path) {
    path = expandHome(path);
    try {
      normalize(path);
    } catch {
      throw new CogError(`invalid path or name: ${path}`, 'LispFileError');
    }
    if (path.startsWith('/') || /^[A-Za-z]:/u.test(path)) return path;
    const dir = this.loadDirs[this.loadDirs.length - 1];
    if (dir === undefined) return path;
    const parts = `${dir}/${path}`.split('/');
    /** @type {string[]} */
    const out = [];
    for (const part of parts) {
      if (part === '..' && out.length > 0 && out[out.length - 1] !== '..') out.pop();
      else if (part !== '.' && part !== '') out.push(part);
      else if (part === '' && out.length === 0) out.push('');
    }
    return out.join('/');
  }

  /**
   * Evaluate every form of a source text at top level.
   *
   * @param {string} source the text
   * @returns {Value} the last form's value
   */
  evalString(source) {
    const port = new InputPort(source);
    let value = UNSPECIFIED;
    for (;;) {
      const form = read(port);
      if (form === EOF) return value;
      value = this.evalTop(form);
    }
  }
}

/* ------------------------------------------------------- special forms */

/** @type {Map<string, Alias>} */
const CORE_ALIASES = new Map();

/**
 * An identifier meaning a top-level name, whatever the code around a derived
 * form's expansion binds: `(core 'if)` is cog-lisp's `lc-core`.
 *
 * @param {string} name the top-level name
 * @param {Interpreter} interp the interpreter whose top level it means
 * @returns {Alias} the identifier
 */
export function coreAlias(name, interp) {
  const key = name;
  let found = CORE_ALIASES.get(key);
  if (found === undefined || found.env !== interp.top) {
    found = new Alias(sym(name), interp.top);
    CORE_ALIASES.set(key, found);
  }
  return found;
}

/**
 * A fresh identifier for a temporary a derived form binds, which no other
 * code can name.
 *
 * @param {string} name what it is spelled like
 * @param {Interpreter} interp the interpreter
 * @returns {Alias} the identifier
 */
function temp(name, interp) {
  return new Alias(sym(name), interp.top);
}

/**
 * Install the special forms, and the derived forms as core macros.
 *
 * @param {Interpreter} interp the interpreter
 */
function installSpecials(interp) {
  const S = interp.specials;
  /** @param {string} name @returns {Alias} */
  const core = (name) => coreAlias(name, interp);

  S.set('quote', (form) => {
    const parts = items(form);
    if (parts.length !== 2) throw badSyntax('quote', form);
    return { k: 'const', v: strip(parts[1]) };
  });

  S.set('if', (form, scope) => {
    const parts = items(form);
    if (parts.length < 3 || parts.length > 4) throw badSyntax('if', form);
    return {
      k: 'if',
      test: interp.analyze(parts[1], scope),
      then: interp.analyze(parts[2], scope),
      else: parts.length === 4 ? interp.analyze(parts[3], scope) : { k: 'const', v: UNSPECIFIED },
    };
  });

  S.set('begin', (form, scope) => {
    const parts = items(form).slice(1);
    if (parts.length === 0) return { k: 'const', v: UNSPECIFIED };
    const nodes = parts.map((p) => interp.analyze(p, scope));
    return nodes.length === 1 ? /** @type {Node} */ (nodes[0]) : { k: 'seq', body: nodes };
  });

  S.set('lambda', (form, scope) => {
    const parts = items(form);
    if (parts.length < 3) throw badSyntax('lambda', form);
    return interp.analyzeLambda(parts[1], parts.slice(2), scope, null);
  });

  S.set('define', (form, scope) => {
    if (scope !== interp.top) throw compileError(`define: not at the start of a body: ${show(strip(form))}`);
    const { name, value } = interp.parseDefine(form, scope);
    const base = name instanceof Alias ? name.base : /** @type {Sym} */ (name);
    return { k: 'defg', name: base, value: interp.analyzeNamed(value, scope, base.name) };
  });

  S.set('set!', (form, scope) => {
    const parts = items(form);
    if (parts.length !== 3) throw badSyntax('set!', form);
    const target = parts[1];
    if (target instanceof Pair) {
      // SRFI 17: (set! (proc arg ...) v) is ((setter proc) arg ... v).
      const call = items(target);
      return interp.analyze(list([list([core('setter'), call[0]]), ...call.slice(1), parts[2]]), scope);
    }
    if (!isIdentifier(target)) throw compileError(`set!: bad name: ${show(strip(target))}`);
    if (isKeyword(target)) throw compileError(`set!: ${baseName(target)} is a keyword, a constant`);
    const meaning = interp.resolve(target, scope);
    const value = interp.analyze(parts[2], scope);
    if (meaning instanceof LocalBinding) {
      return { k: 'setl', depth: interp.depth(scope, meaning.scope), index: meaning.index, value };
    }
    if (meaning instanceof MacroBinding) throw compileError(`set!: ${baseName(target)} is a macro`);
    return { k: 'setg', cell: interp.cell(meaning), value };
  });

  S.set('define-syntax', (form, scope) => {
    if (scope !== interp.top) throw compileError(`define-syntax: not at the start of a body: ${show(strip(form))}`);
    const { name, macro } = interp.parseMacroDefinition(form, scope, 'define-syntax');
    const base = name instanceof Alias ? name.base : /** @type {Sym} */ (name);
    const cell = interp.cell(base);
    cell.macro = macro;
    cell.bound = false;
    interp.qualify(base, cell);
    return { k: 'const', v: UNSPECIFIED };
  });

  S.set('define-macro', (form, scope) => {
    if (scope !== interp.top) throw compileError(`define-macro: not at the start of a body: ${show(strip(form))}`);
    const { name, macro } = interp.parseMacroDefinition(form, scope, 'define-macro');
    const base = name instanceof Alias ? name.base : /** @type {Sym} */ (name);
    const cell = interp.cell(base);
    cell.macro = macro;
    cell.bound = false;
    interp.qualify(base, cell);
    return { k: 'const', v: UNSPECIFIED };
  });

  S.set('syntax-rules', (form) => {
    throw compileError(`syntax-rules: only as a macro's transformer: ${show(strip(form))}`);
  });

  S.set('syntax-error', (form) => {
    const parts = items(form);
    const message = parts[1] instanceof MString ? parts[1].text : show(strip(parts[1]));
    throw compileError([message, ...parts.slice(2).map((p) => show(strip(p)))].join(' '));
  });

  /** let and its relatives that bind syntax: a new frame for the body */
  /**
   * @param {Value} form the let-syntax or letrec-syntax
   * @param {Scope} scope its scope
   * @param {boolean} recursive letrec-syntax: the macros see each other
   * @returns {Node} the node
   */
  const letSyntax = (form, scope, recursive) => {
    const parts = items(form);
    if (parts.length < 3) throw badSyntax(recursive ? 'letrec-syntax' : 'let-syntax', form);
    const inner = new Scope(scope, true);
    for (const binding of items(parts[1])) {
      const [name, spec] = items(binding);
      if (!isIdentifier(name)) throw badSyntax('let-syntax', form);
      inner.map.set(name, new MacroBinding(interp.transformer(spec, recursive ? inner : scope, baseName(name))));
    }
    const body = interp.analyzeBody(parts.slice(2), inner, 'let-syntax');
    return { k: 'let', inits: [], size: inner.size, body };
  };
  S.set('let-syntax', (form, scope) => letSyntax(form, scope, false));
  S.set('letrec-syntax', (form, scope) => letSyntax(form, scope, true));

  S.set('let', (form, scope) => {
    const parts = items(form);
    if (parts.length < 3) throw badSyntax('let', form);
    if (isIdentifier(parts[1])) {
      // Named let: (letrec ((name (lambda (var ...) body ...))) name) applied to the inits.
      const name = parts[1];
      const bindings = items(parts[2]).map((b) => items(b));
      const lambda = list([core('lambda'), list(bindings.map((b) => b[0])), ...parts.slice(3)]);
      const loop = list([core('letrec'), list([list([name, lambda])]), name]);
      return interp.analyze(list([loop, ...bindings.map((b) => b[1])]), scope);
    }
    const bindings = items(parts[1]).map((b) => {
      const pair = items(b);
      if (pair.length < 1 || pair.length > 2 || !isIdentifier(pair[0])) throw badSyntax('let', form);
      return pair;
    });
    const inits = bindings.map((b) =>
      b.length === 2 ? interp.analyzeNamed(b[1], scope, baseName(b[0])) : { k: 'const', v: UNSPECIFIED },
    );
    const inner = new Scope(scope, true);
    for (const b of bindings) inner.addLocal(b[0]);
    const body = interp.analyzeBody(parts.slice(2), inner, 'let');
    return { k: 'let', inits, size: inner.size, body };
  });

  S.set('guard', (form, scope) => {
    // (guard (var clause ...) body ...)
    const parts = items(form);
    if (parts.length < 3) throw badSyntax('guard', form);
    const spec = items(parts[1]);
    const variable = spec[0];
    if (!isIdentifier(variable)) throw badSyntax('guard', form);
    const clauseScope = new Scope(scope, true);
    clauseScope.addLocal(variable);
    const clauses = spec.slice(1).map((c) => {
      const clause = items(c);
      if (clause.length === 0) throw badSyntax('guard', form);
      const isElse = isIdentifier(clause[0]) && interp.resolve(clause[0], scope) === sym('else');
      if (clause.length >= 2 && isIdentifier(clause[1]) && interp.resolve(clause[1], scope) === sym('=>')) {
        return { test: interp.analyze(clause[0], clauseScope), body: interp.analyze(clause[2], clauseScope), arrow: true, isElse: false };
      }
      return {
        test: isElse ? null : interp.analyze(clause[0], clauseScope),
        body: clause.length === 1 ? null : interp.analyzeBody(clause.slice(1), clauseScope, 'guard'),
        arrow: false,
        isElse,
      };
    });
    const bodyScope = new Scope(scope, true);
    const body = interp.analyzeBody(parts.slice(2), bodyScope, 'guard');
    return { k: 'guard', clauses, size: clauseScope.size, body, bodySize: bodyScope.size };
  });

  // restart-case and parameterize are lib/core.lisp's macros, over
  // %restart-case, %dynamic-ref and %dynamic-bind (builtins.js), as cog-lisp's
  // are. guard stays a special form: see lib/README.md.

  S.set('library', (form) => {
    const parts = items(form);
    if (parts.length < 2 || !(parts[1] instanceof Sym)) throw badSyntax('library', form);
    interp.unit = parts[1];
    return { k: 'const', v: parts[1] };
  });

  installDerivedForms(interp);
}

/**
 * Define a derived form as a core macro.
 *
 * @param {Interpreter} interp the interpreter
 * @param {string} name the form's name
 * @param {(form: Value, parts: Value[]) => Value} expand its expansion
 */
function derived(interp, name, expand) {
  const cell = interp.cell(sym(name));
  cell.macro = new Macro(name, 'core', (/** @type {Value} */ form) => expand(form, items(form)));
}

/**
 * The derived forms, each a core macro expanding to the special forms through
 * core aliases, so a local binding of `if` or `memv` cannot change them.
 *
 * @param {Interpreter} interp the interpreter
 */
function installDerivedForms(interp) {
  /** @param {string} name @returns {Alias} */
  const core = (name) => coreAlias(name, interp);
  const IF = () => core('if');
  const LET = () => core('let');
  const BEGIN = () => core('begin');
  const LAMBDA = () => core('lambda');

  derived(interp, 'and', (_form, parts) => {
    const args = parts.slice(1);
    if (args.length === 0) return true;
    if (args.length === 1) return args[0];
    return list([IF(), args[0], list([core('and'), ...args.slice(1)]), false]);
  });

  derived(interp, 'or', (_form, parts) => {
    const args = parts.slice(1);
    if (args.length === 0) return false;
    if (args.length === 1) return args[0];
    const t = temp('t', interp);
    return list([LET(), list([list([t, args[0]])]), list([IF(), t, t, list([core('or'), ...args.slice(1)])])]);
  });

  // define-record-type, as R7RS has it (docs/runtime.md, "Records"): the
  // type, its constructor, its predicate, and each field's accessor and
  // modifier, as definitions, so a body may hold one as it holds a define.
  // Each field's place is worked out here; builtins.js's %record procedures
  // check the type. The compiler expands it alike (compile.lisp,
  // %record-definitions).
  derived(interp, 'define-record-type', (form, parts) => {
    const ids = (/** @type {Value} */ x) => {
      const l = listItems(x);
      return l !== null && l.every(isIdentifier) ? l : null;
    };
    if (parts.length < 4) throw badSyntax('define-record-type', form);
    const [, type, maker, predicate, ...specs] = parts;
    const makerParts = ids(maker);
    const specParts = specs.map(ids);
    if (
      !isIdentifier(type) || makerParts === null || makerParts.length === 0 || !isIdentifier(predicate) ||
      specParts.some((s) => s === null || s.length < 2 || s.length > 3)
    ) {
      throw badSyntax('define-record-type', form);
    }
    const name = /** @type {Sym} */ (strip(type));
    const fields = specParts.map((s) => /** @type {Sym} */ (strip(/** @type {Value[]} */ (s)[0])));
    const args = makerParts.slice(1).map((a) => /** @type {Sym} */ (strip(a)));
    const refuse = (/** @type {string} */ what, /** @type {Sym} */ f) =>
      compileError(`define-record-type: ${name.name}${what}${f.name}`);
    fields.forEach((f, i) => {
      if (fields.indexOf(f) !== i) throw refuse(': a field twice: ', f);
    });
    args.forEach((a, i) => {
      if (!fields.includes(a)) throw refuse(' has no field ', a);
      if (args.indexOf(a) !== i) throw refuse(': a field twice: ', a);
    });
    const params = args.map((a) => temp(a.name, interp));
    const quoted = (/** @type {Value} */ d) => list([core('quote'), d]);
    const r = temp('r', interp);
    const v = temp('v', interp);
    const x = temp('x', interp);
    const out = [
      list([core('define'), type, list([core('%make-record-type'), quoted(name), quoted(list(fields))])]),
      list([
        core('define'),
        list([makerParts[0], ...params]),
        list([core('%record'), type, ...fields.map((f) => (args.includes(f) ? params[args.indexOf(f)] : false))]),
      ]),
      list([core('define'), list([predicate, x]), list([core('%record-is?'), type, x])]),
    ];
    specParts.forEach((s, i) => {
      const [, accessor, modifier] = /** @type {Value[]} */ (s);
      out.push(list([core('define'), list([accessor, r]), list([core('%record-ref'), type, r, BigInt(i), quoted(strip(accessor))])]));
      if (modifier !== undefined) {
        out.push(
          list([
            core('define'),
            list([modifier, r, v]),
            list([core('%record-set!'), type, r, BigInt(i), v, quoted(strip(modifier))]),
          ]),
        );
      }
    });
    return list([BEGIN(), ...out]);
  });

  derived(interp, 'when', (form, parts) => {
    if (parts.length < 3) throw badSyntax('when', form);
    return list([IF(), parts[1], list([BEGIN(), ...parts.slice(2)])]);
  });

  derived(interp, 'unless', (form, parts) => {
    if (parts.length < 3) throw badSyntax('unless', form);
    return list([IF(), parts[1], list([BEGIN()]), list([BEGIN(), ...parts.slice(2)])]);
  });

  derived(interp, 'let*', (form, parts) => {
    if (parts.length < 3) throw badSyntax('let*', form);
    const bindings = items(parts[1]);
    if (bindings.length <= 1) return list([LET(), parts[1], ...parts.slice(2)]);
    return list([LET(), list([bindings[0]]), list([core('let*'), list(bindings.slice(1)), ...parts.slice(2)])]);
  });

  const letrec = (/** @type {Value} */ form, /** @type {Value[]} */ parts) => {
    if (parts.length < 3) throw badSyntax('letrec', form);
    const bindings = items(parts[1]).map((b) => items(b));
    return list([
      LET(),
      NIL,
      ...bindings.map((b) => list([core('define'), b[0], b[1]])),
      list([LET(), NIL, ...parts.slice(2)]),
    ]);
  };
  derived(interp, 'letrec', letrec);
  derived(interp, 'letrec*', letrec);

  derived(interp, 'cond', (form, parts) => {
    const clauses = parts.slice(1);
    if (clauses.length === 0) return UNSPECIFIED_FORM(interp);
    const clause = items(/** @type {Value} */ (clauses[0]));
    const rest = clauses.length > 1 ? list([core('cond'), ...clauses.slice(1)]) : null;
    if (clause.length === 0) throw badSyntax('cond', form);
    if (isElseKeyword(interp, clause[0])) return list([BEGIN(), ...clause.slice(1)]);
    if (clause.length === 1) {
      const t = temp('t', interp);
      return list([LET(), list([list([t, clause[0]])]), list([IF(), t, t, ...(rest === null ? [] : [rest])])]);
    }
    if (isArrowKeyword(interp, clause[1])) {
      const t = temp('t', interp);
      return list([
        LET(),
        list([list([t, clause[0]])]),
        list([IF(), t, list([clause[2], t]), ...(rest === null ? [] : [rest])]),
      ]);
    }
    return list([IF(), clause[0], list([BEGIN(), ...clause.slice(1)]), ...(rest === null ? [] : [rest])]);
  });

  derived(interp, 'case', (form, parts) => {
    if (parts.length < 2) throw badSyntax('case', form);
    const key = temp('key', interp);
    const clauses = parts.slice(2).map((c) => {
      const clause = items(c);
      const body =
        clause.length >= 3 && isArrowKeyword(interp, clause[1])
          ? [list([clause[2], key])]
          : clause.slice(1);
      if (isElseKeyword(interp, clause[0])) return list([core('else'), ...body]);
      return list([list([core('memv'), key, list([core('quote'), clause[0]])]), ...body]);
    });
    return list([LET(), list([list([key, parts[1]])]), list([core('cond'), ...clauses])]);
  });

  derived(interp, 'do', (form, parts) => {
    // (do ((var init step) ...) (test result ...) body ...)
    if (parts.length < 3) throw badSyntax('do', form);
    const specs = items(parts[1]).map((s) => items(s));
    const exit = items(parts[2]);
    const loop = temp('loop', interp);
    const step = list([loop, ...specs.map((s) => (s.length === 3 ? s[2] : s[0]))]);
    return list([
      LET(),
      loop,
      list(specs.map((s) => list([s[0], s[1]]))),
      list([
        IF(),
        exit[0],
        list([BEGIN(), ...(exit.length > 1 ? exit.slice(1) : [UNSPECIFIED_FORM(interp)])]),
        list([BEGIN(), ...parts.slice(3), step]),
      ]),
    ]);
  });

  // let*-values binds one clause at a time, each in the scope of the last.
  derived(interp, 'let*-values', (form, parts) => {
    if (parts.length < 3) throw badSyntax('let*-values', form);
    const bindings = items(parts[1]);
    if (bindings.length === 0) return list([LET(), NIL, ...parts.slice(2)]);
    const [formals, expr] = items(/** @type {Value} */ (bindings[0]));
    return list([
      core('call-with-values'),
      list([LAMBDA(), NIL, expr]),
      list([LAMBDA(), formals, list([core('let*-values'), list(bindings.slice(1)), ...parts.slice(2)])]),
    ]);
  });
  // let-values evaluates every producer in the outer scope: each clause binds
  // fresh names, and the real names are bound only around the body.
  derived(interp, 'let-values', (form, parts) => {
    if (parts.length < 3) throw badSyntax('let-values', form);
    /** @type {Value[]} */
    const renames = [];
    /** @param {Value} f @returns {Value} */
    const fresh = (f) => {
      if (f instanceof Pair) return new Pair(fresh(f.car), fresh(f.cdr));
      if (f === NIL) return NIL;
      const temp = gensym('v');
      renames.push(list([f, temp]));
      return temp;
    };
    const clauses = items(parts[1]).map((b) => {
      const [formals, expr] = items(b);
      return list([fresh(formals), /** @type {Value} */ (expr)]);
    });
    return list([core('let*-values'), list(clauses), list([LET(), list(renames), ...parts.slice(2)])]);
  });

  derived(interp, 'quasiquote', (form, parts) => {
    if (parts.length !== 2) throw badSyntax('quasiquote', form);
    return quasi(interp, parts[1], 1);
  });
}

/**
 * @param {Interpreter} interp the interpreter
 * @returns {Value} a form whose value is unspecified
 */
function UNSPECIFIED_FORM(interp) {
  return list([coreAlias('if', interp), false, false]);
}

/**
 * @param {Interpreter} interp the interpreter
 * @param {Value} x an item of a clause
 * @returns {boolean} whether it is `else`, meaning what it means at top level
 */
function isElseKeyword(interp, x) {
  return isIdentifier(x) && baseName(x) === 'else' && interp.resolve(x, interp.top) === sym('else');
}

/**
 * @param {Interpreter} interp the interpreter
 * @param {Value} x an item of a clause
 * @returns {boolean} whether it is `=>`
 */
function isArrowKeyword(interp, x) {
  return isIdentifier(x) && baseName(x) === '=>';
}

/**
 * Expand a quasiquote template into list-building code.
 *
 * @param {Interpreter} interp the interpreter
 * @param {Value} t the template
 * @param {number} depth how many quasiquotes deep
 * @returns {Value} code that builds it
 */
function quasi(interp, t, depth) {
  /** @param {string} name @returns {Alias} */
  const core = (name) => coreAlias(name, interp);
  /** @param {Value} x @param {string} name @returns {boolean} */
  const tagged = (x, name) =>
    x instanceof Pair && isIdentifier(x.car) && baseName(x.car) === name && x.cdr instanceof Pair && x.cdr.cdr === NIL;
  if (tagged(t, 'unquote')) {
    if (depth === 1) return t.cdr.car;
    return list([core('list'), list([core('quote'), sym('unquote')]), quasi(interp, t.cdr.car, depth - 1)]);
  }
  if (tagged(t, 'quasiquote')) {
    return list([core('list'), list([core('quote'), sym('quasiquote')]), quasi(interp, t.cdr.car, depth + 1)]);
  }
  if (t instanceof Pair) {
    if (tagged(t.car, 'unquote-splicing')) {
      const rest = quasi(interp, t.cdr, depth);
      if (depth === 1) return list([core('append'), t.car.cdr.car, rest]);
      const inner = list([core('list'), list([core('quote'), sym('unquote-splicing')]), quasi(interp, t.car.cdr.car, depth - 1)]);
      return list([core('cons'), inner, rest]);
    }
    return list([core('cons'), quasi(interp, t.car, depth), quasi(interp, t.cdr, depth)]);
  }
  if (Array.isArray(t)) return list([core('list->vector'), quasi(interp, list(t), depth)]);
  if (isIdentifier(t) || t === NIL) return list([core('quote'), t]);
  return t;
}
