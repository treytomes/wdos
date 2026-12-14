/**
 * A kernel image whose prompt speaks cog-lisp: TODO.md Track E, E3.
 *
 * It runs on the ABI as every kernel does. It prints through `write_cells`,
 * reads through `read_line` at the console's caret, and reaches the files
 * through the numbered file calls (`src/cog/system.js`), so a machine boots it
 * as it boots the compiled REPL, and the page chooses between the two.
 *
 * The prompt behaves as cog-lisp's own REPL does (`LispRepl` in cog-lisp's
 * `src/coglisp-shell.st`):
 *
 * - `> ` is printed only when no datum is open, and a line that leaves one open
 *   is read on to the next;
 * - each datum runs as soon as it is complete, inside an `abort` restart back to
 *   the prompt;
 * - a value is echoed in `write`'s form unless it is unspecified, so a
 *   definition echoes its name;
 * - a failure prints `error: <words>`, and a read error drops the rest of what
 *   was typed.
 *
 * A file call that answers late stops the datum, not the machine. The datum is
 * evaluated again on the next tick, and its file calls replay from the log.
 * What it printed before it stopped is dropped, and the attempt that finishes
 * prints all of it, so nothing shows twice. Each datum has a log of its own,
 * so the data before it on the line are not run again.
 */

import { bannerLine } from '../config.js';
import { CARET_ORIGIN, READ_LINE, SYSCALL } from '../os/abi.js';
import { createCog, describe } from './index.js';
import { CogError, Exit, Interrupt, Pending, Reboot, Uncaught } from './errors.js';
import { writeString } from './printer.js';
import { read } from './reader.js';
import { INIT_PATH } from './programs.js';
import { FileFailure, HostFiles, installSystem } from './system.js';
import { EOF, HashTable, InputPort, UNSPECIFIED, sym } from './values.js';

/** What the prompt answers `command-line`: the language's name, as cog-lisp's does. */
export const COG_KERNEL = Object.freeze({ name: 'cog-lisp' });

/**
 * The language's own files, which a page serves beside its modules and hands
 * the kernel through `readLib`: the macro expander, the built-in libraries
 * loaded at boot, the built-ins' documentation, and the libraries `(require 'cl)`, `(require 'test)`,
 * `(require 'pretty)`, `(require 'net)` and `(require 'regex)` load.
 */
export const COG_LIBRARY = Object.freeze([
  'lib/compiler/syntax-rules.lisp',
  'lib/core.lisp',
  'lib/format.lisp',
  'lib/json.lisp',
  'lib/cl.lisp',
  'lib/test.lisp',
  'lib/pretty.lisp',
  'lib/net.lisp',
  'lib/regex.lisp',
  'lib/documentation.lisp',
]);

/**
 * The example programs, which a page serves beside its `lib/` and seeds at
 * `/usr/examples`, so `(load "/usr/examples/lists.lisp")` runs one at the
 * prompt. Each ends with what it prints, which the examples paces hold it to.
 */
export const COG_EXAMPLES = Object.freeze([
  'docs/examples/lists.lisp',
  'docs/examples/strings.lisp',
  'docs/examples/vectors.lisp',
  'docs/examples/numbers.lisp',
  'docs/examples/hash-tables.lisp',
  'docs/examples/records.lisp',
  'docs/examples/control.lisp',
  'docs/examples/conditions.lisp',
  'docs/examples/macros.lisp',
  'docs/examples/format.lisp',
  'docs/examples/json.lisp',
  'docs/examples/regex.lisp',
  'docs/examples/files.lisp',
  'docs/examples/shapes.lisp',
  'docs/examples/using-a-library.lisp',
  'docs/examples/testing.lisp',
  'docs/examples/pretty.lisp',
  'docs/examples/common-lisp.lisp',
  'docs/examples/records-db.lisp',
  'docs/examples/net.lisp',
]);

/**
 * Where an example is seeded on the machine: `docs/examples/x.lisp` at
 * `/usr/examples/x.lisp`, under the system's own folder as Unix keeps it.
 *
 * @param {string} path the example's path in the repository
 * @returns {string} its path on the machine
 */
export function examplePath(path) {
  return `/usr/examples/${path.slice(path.lastIndexOf('/') + 1)}`;
}

/** Where `read_line` writes a typed line. */
const LINE_AT = 0x1000;

/** The longest line `read_line` hands over. */
const LINE_CAPACITY = 0x1000;

/** Where output is staged for `write_cells`, after the file arena. */
const OUT_AT = 0x3000;

/** How many cells one `write_cells` call prints. */
const OUT_CAPACITY = 0x1000;

/** How long one datum may run before it is interrupted, in milliseconds. */
const TIME_BUDGET_MS = 5000;

/**
 * Options for the kernel.
 *
 * @typedef {object} CogKernelOptions
 * @property {string | null} [init] a file to load at boot, when it is there:
 *   `/etc/init.lisp` unless a caller says otherwise; null loads nothing
 * @property {number} [timeBudgetMs] how long one datum may run
 * @property {string} [libRoot] where `lib/` is, for `require` and the macro expander
 * @property {(path: string) => string} [readLib] reads a file under `libRoot`, which
 *   lives with the page rather than on the machine's disk
 * @property {import('../config.js').AppConfig} [config] the app's name and version,
 *   which the boot header prints
 */

/**
 * The state a running prompt keeps between ticks.
 *
 * @typedef {object} PromptState
 * @property {import('./interpreter.js').Interpreter} interp the session
 * @property {HostFiles} files the machine's files, as the session's hooks
 * @property {string} buffer typed text not yet evaluated: an open datum, or the
 *   data after the one that is waiting
 * @property {boolean} waiting whether the first datum in `buffer` stopped on a
 *   file call and is to be run again
 * @property {string[]} printed what the running datum has printed so far
 * @property {boolean} headless whether the console has no line editor
 * @property {boolean} prompted whether the prompt for the next line is printed
 * @property {number} envWidth last width delivered to the host
 */

/**
 * Print text at the console's caret, a cell per character: one past 0xFF is
 * drawn as `?`, as the console draws it.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {string} text the text
 * @returns {void}
 */
function print(host, text) {
  for (let at = 0; at < text.length; at += OUT_CAPACITY) {
    const chunk = text.slice(at, at + OUT_CAPACITY);
    for (let i = 0; i < chunk.length; i += 1) {
      const code = chunk.charCodeAt(i);
      host.memory.writeU8(OUT_AT + i, code > 0xff ? 0x3f : code);
    }
    host.syscall(SYSCALL.write_cells, OUT_AT, chunk.length);
  }
}

/**
 * A cog-lisp prompt as a kernel image.
 *
 * @param {CogKernelOptions} [options] how to boot it
 * @returns {import('../os/index.js').KernelImage} the kernel
 */
export function createCogKernel(options = {}) {
  if (options.config === undefined) {
    throw new Error("createCogKernel needs options.config: the app's name and version");
  }
  const header = bannerLine(options.config);
  const budget = options.timeBudgetMs ?? TIME_BUDGET_MS;
  const libRoot = options.libRoot ?? 'lib';
  /** @type {PromptState | null} */
  let state = null;

  /**
   * Print. As cog-lisp's REPL does, nothing is added to start a row: output a
   * program leaves unfinished runs straight into the value or the prompt.
   *
   * @param {import('../os/host.js').Host} host the syscall surface
   * @param {PromptState} s the prompt
   * @param {string} text what to print
   * @returns {void}
   */
  const say = (host, s, text) => {
    if (text.length === 0) return;
    syncEnvironment(host, s);
    print(host, text);
  };

  /** @param {import('../os/host.js').Host} host console host @param {PromptState} s VM session */
  const syncEnvironment = (host, s) => {
    const env = s.interp.globals.get(sym('*env*'))?.value;
    const entry = env instanceof HashTable ? [...env.map.values()].find((e) => e.key === sym('tab-width')) : undefined;
    const value = entry?.value;
    const width = typeof value === 'bigint' && value > 0n ? Number(value > 1073741823n ? 1073741823n : value) : 8;
    if (width === s.envWidth) return;
    // Output already accumulated belongs to the old environment. Deliver it
    // before changing the console, as the compiled runtime flushes its buffer.
    if (s.printed.length > 0) {
      print(host, s.printed.join(''));
      s.printed = [];
    }
    host.syscall(SYSCALL.console_env, width);
    s.envWidth = width;
  };

  /**
   * Print the prompt, when no datum is left open.
   *
   * @param {import('../os/host.js').Host} host the syscall surface
   * @param {PromptState} s the prompt
   * @returns {void}
   */
  const prompt = (host, s) => {
    if (s.buffer.trim() === '') say(host, s, '> ');
    s.prompted = true;
  };

  /**
   * Evaluate the complete data at the front of the buffer, one at a time.
   * Stops at an open datum, keeping it for the next line, and at a datum whose
   * file call is out, keeping it and what follows for the next tick.
   *
   * @param {import('../os/host.js').Host} host the syscall surface
   * @param {PromptState} s the prompt
   * @returns {void}
   */
  const process = (host, s) => {
    while (!host.halted) {
      const port = new InputPort(s.buffer);
      let datum;
      try {
        datum = read(port);
      } catch (error) {
        if (error instanceof CogError && error.incomplete) return;
        if (!(error instanceof CogError)) throw error;
        say(host, s, `error: ${error.message}\n`);
        s.buffer = '';
        return;
      }
      if (datum === EOF) {
        s.buffer = '';
        return;
      }

      if (s.waiting) s.files.retryLine();
      else s.files.beginLine();
      s.printed = [];
      s.interp.deadline = s.interp.now() + budget;
      s.interp.calls = 0;
      try {
        const { value } = s.interp.withAbort(() => s.interp.evalTop(datum));
        s.waiting = false;
        const printed = s.printed.join('');
        s.printed = [];
        say(host, s, printed);
        if (value !== UNSPECIFIED) {
          s.interp.defineGlobal(sym('_'), value);
          say(host, s, `${writeString(value)}\n`);
        }
      } catch (thrown) {
        if (thrown instanceof Pending) {
          s.waiting = true;
          return;
        }
        s.waiting = false;
        const printed = s.printed.join('');
        s.printed = [];
        say(host, s, printed);
        if (thrown instanceof Exit) {
          host.syscall(SYSCALL.exit, thrown.status);
          return;
        }
        if (thrown instanceof Reboot) {
          host.syscall(SYSCALL.reboot);
          return;
        }
        say(host, s, `error: ${failure(thrown)}\n`);
        // As cog-lisp's REPL does at a console, before its break loop opens: the
        // restarts that were on offer where the error was raised. The break loop
        // waits on how the prompt reads a line without returning (TODO.md).
        if (thrown instanceof Uncaught && thrown.restarts.length > 0) {
          say(host, s, `restarts: ${thrown.restarts.join(' ')}\n`);
        }
      } finally {
        s.interp.deadline = null;
      }
      s.buffer = s.buffer.slice(port.pos);
    }
  };

  return {
    name: COG_KERNEL.name,
    boot(host) {
      const files = new HostFiles({ host, lineAt: LINE_AT, lineCapacity: LINE_CAPACITY });
      /** @type {PromptState} */
      const s = {
        interp: /** @type {any} */ (null),
        files,
        buffer: '',
        waiting: false,
        printed: [],
        headless: false,
        prompted: false,
        envWidth: 0,
      };
      // `lib/` is the language's own, served with the page; every other path
      // is the machine's.
      const isLib = (/** @type {string} */ path) => path === libRoot || path.startsWith(`${libRoot}/`);
      s.interp = createCog({
        readFile: (path) => (isLib(path) && options.readLib ? options.readLib(path) : files.readFile(path)),
        writeFile: (path, text) => files.writeFile(path, text),
        fileExists: (path) => files.exists(path),
        deleteFile: (path) => files.remove(path),
        write: (text) => s.printed.push(text),
        onHashTableChange: (table) => {
          if (s.interp !== null && s.interp.globals.get(sym('*env*'))?.value === table) syncEnvironment(host, s);
        },
        readLine: () => files.consoleLine(),
        commandLine: [COG_KERNEL.name],
        libRoot,
        extend: (interp) => installSystem(interp, files),
      });
      state = s;
      syncEnvironment(host, s);
      host.syscall(SYSCALL.clear);
      say(host, s, `${header}\n`);
      const init = options.init === undefined ? INIT_PATH : options.init;
      if (init) {
        s.buffer = `(if (file-exists? ${JSON.stringify(init)}) (begin (load ${JSON.stringify(init)}) (if #f #f)))`;
        process(host, s);
        if (s.waiting) return;
      }
      prompt(host, s);
    },
    tick(host) {
      const s = state;
      if (s === null || host.halted) return 0;
      if (s.waiting) {
        process(host, s);
        if (s.waiting || host.halted) return 0;
        prompt(host, s);
      }
      let lines = 0;
      // A line that is handled is followed at once by another poll, which arms
      // the editor for the next line: keys typed before the next tick are kept.
      while (!s.headless && !s.waiting && !host.halted) {
        if (!s.prompted) prompt(host, s);
        const count = host.syscall(SYSCALL.read_line, LINE_AT, LINE_CAPACITY, CARET_ORIGIN);
        if (count === READ_LINE.waiting) break;
        if (count === READ_LINE.unavailable) {
          s.headless = true;
          break;
        }
        lines += 1;
        s.prompted = false;
        if (count > 0) {
          let line = '';
          for (const byte of host.memory.readBytes(LINE_AT, count)) line += String.fromCharCode(byte);
          s.buffer += `${line}\n`;
        } else if (s.buffer !== '') {
          s.buffer += '\n';
        }
        process(host, s);
      }
      return lines;
    },
  };
}

/**
 * The words for what stopped a datum.
 *
 * @param {unknown} thrown what was thrown
 * @returns {string} the report, without its `error: `
 */
function failure(thrown) {
  if (thrown instanceof Uncaught) return describe(thrown.payload);
  if (thrown instanceof CogError) return thrown.message;
  if (thrown instanceof FileFailure) return thrown.message;
  if (thrown instanceof Interrupt) return 'interrupted: the form ran past its time budget';
  if (thrown instanceof RangeError) return 'stack overflow';
  if (thrown instanceof Error) return thrown.message;
  return String(thrown);
}
