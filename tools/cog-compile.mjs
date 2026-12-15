#!/usr/bin/env node
/**
 * Compile a cog-lisp program to WebAssembly with lib/compiler/ (TODO.md, Track
 * E5), run it, and compare what it prints with the reference evaluator.
 *
 * The compiler is Lisp, so the reference evaluator runs it here. It reads
 * lib/compiler/runtime.lisp, then the program, and answers the module's bytes.
 * The module imports the machine's syscall and prints through `write`
 * (syscall 1), and reads files through open, read and close (8, 10, 9), so
 * this host implements those, with this repository's files.
 *
 *   node tools/cog-compile.mjs '<program>'          print both outputs
 *   node tools/cog-compile.mjs --wasm out.wasm '<program>'   also write the module
 */

import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createCog, evaluate } from '../src/cog/index.js';
import { MString, sym } from '../src/cog/values.js';
import { createIdentity } from '../src/wasm/identity.js';
import { mathCall } from '../src/wasm/math.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** @typedef {import('../src/cog/interpreter.js').Interpreter} Interpreter */

/**
 * An interpreter with the compiler loaded, to compile many programs with.
 *
 * @returns {Interpreter} it
 * @throws {Error} when the compiler does not load
 */
export function compiler() {
  const interp = createCog({
    readFile: (path) => readFileSync(join(ROOT, path), 'utf8'),
    fileExists: (path) => existsSync(join(ROOT, path)),
    isDirectory: (path) => existsSync(join(ROOT, path)) && statSync(join(ROOT, path)).isDirectory(),
    write: () => {},
    libRoot: 'lib',
  });
  const loaded = evaluate(interp, '(load "lib/compiler/compile.lisp")');
  if (loaded.error !== null) throw new Error(`the compiler did not load: ${loaded.error}`);
  return interp;
}

/**
 * Compile a program, with the runtime ahead of it.
 *
 * @param {Interpreter} interp an interpreter from {@link compiler}
 * @param {string} source the program
 * @param {string} [dir] the folder it is in, ending in `/`, for its loads
 * @returns {Uint8Array<ArrayBuffer>} the module
 * @throws {Error} with the compiler's words when it refuses the program
 */
export function compile(interp, source, dir = '') {
  interp.defineGlobal(sym('%source'), new MString(source));
  interp.defineGlobal(sym('%source-folder'), new MString(dir));
  const outcome = evaluate(interp, '(compile-files "lib/compiler/runtime.lisp" %source %source-folder)');
  if (outcome.error !== null) throw new Error(outcome.error);
  return Uint8Array.from(/** @type {unknown[]} */ (outcome.value), (byte) => Number(byte));
}


/**
 * The file calls a compiled module makes, served from this repository's files:
 * open (8), read (10), write (11), close (9) and unlink (14), with the
 * machine's numbers, flags and statuses (src/os/abi.js, src/fs/status.js), and
 * addresses in the module's memory. A relative path is relative to the
 * repository's root. What a module writes or deletes stays in memory, over
 * the repository's files, as `tools/cog-suites.mjs` keeps a suite's writes
 * for the reference evaluator: a run leaves the working tree as it found it.
 *
 * @param {() => WebAssembly.Memory} memory the module's memory
 * @returns {(number: number, a: number, b: number, c: number) => number | null}
 *   the call's answer, or null for a call that is not a file call
 */
function diskFiles(memory) {
  /** @type {Map<number, { bytes: Uint8Array | null, at: number, path: string, written: Uint8Array[] | null }>} */
  const open = new Map();
  /** @type {Map<string, Uint8Array | null>} a written file's bytes, or null once deleted */
  const written = new Map();
  let next = 3;
  /** @param {number} at the path's address @returns {string} it, as the disk names it */
  const pathAt = (at) => {
    const bytes = new Uint8Array(memory().buffer, at);
    const path = new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(0)));
    // The runtime asks for whole paths, from its current directory, /: here
    // the repository's root. A drive's path is the disk's.
    return /^[A-Za-z]:/u.test(path) ? path : join(ROOT, path);
  };
  /** @param {string} full a path @returns {boolean} whether a file or directory is there */
  const there = (full) => (written.has(full) ? written.get(full) !== null : existsSync(full));
  return (number, a, b, c) => {
    if (number === 8) {
      const full = pathAt(a);
      const fd = next;
      if (b & 2) {
        // write: create and truncate are what the runtime asks for (14).
        if (!there(full) && !(b & 4)) return -2;
        next += 1;
        open.set(fd, { bytes: null, at: 0, path: full, written: [] });
        return fd;
      }
      if (!there(full)) return -2;
      next += 1;
      const bytes = written.get(full) ?? (statSync(full).isDirectory() ? null : readFileSync(full));
      open.set(fd, { bytes, at: 0, path: full, written: null });
      return fd;
    }
    if (number === 10) {
      const file = open.get(a);
      if (file === undefined) return -6;
      if (file.bytes === null) return -4;
      const chunk = file.bytes.subarray(file.at, file.at + c);
      new Uint8Array(memory().buffer, b, chunk.length).set(chunk);
      file.at += chunk.length;
      return chunk.length;
    }
    if (number === 13) {
      // The compiler's private directory-kind probe asks only for ".".
      // Use the same already-opened source mapping, never a new host root.
      const file = open.get(a);
      if (file === undefined) return -6;
      if (file.bytes !== null || file.written !== null) return -3;
      if (b !== 0) return -7;
      new Uint8Array(memory().buffer, c, 1)[0] = 46;
      return 1;
    }
    if (number === 11) {
      const file = open.get(a);
      if (file === undefined || file.written === null) return -6;
      file.written.push(new Uint8Array(memory().buffer, b, c).slice());
      return c;
    }
    if (number === 9) {
      const file = open.get(a);
      if (file === undefined) return -6;
      if (file.written !== null) written.set(file.path, Buffer.concat(file.written));
      open.delete(a);
      return 0;
    }
    if (number === 14) {
      const full = pathAt(a);
      if (!there(full)) return -2;
      written.set(full, null);
      return 0;
    }
    return null;
  };
}

/**
 * Run a compiled module and collect what it prints.
 *
 * @param {Uint8Array<ArrayBuffer>} bytes the module
 * @returns {{ output: string, status: number }} its output, and what `run` answered
 */
export function runCompiled(bytes) {
  let output = '';
  /** @type {WebAssembly.Memory | null} */
  let memory = null;
  const decoder = new TextDecoder();
  const startedAt = performance.now();
  const files = diskFiles(() => /** @type {WebAssembly.Memory} */ (memory));
  const identity = createIdentity();
  const syscall = (/** @type {number} */ number, /** @type {number} */ address, /** @type {number} */ length, /** @type {number} */ c) => {
    const answer = files(number, address, length, c);
    if (answer !== null) return answer;
    // math: a float function, as the reference evaluator computes it.
    if (number === 23) return mathCall(/** @type {WebAssembly.Memory} */ (memory), address, length);
    // interrupted, and read_line: there is no console here to press Ctrl+C
    // at or to read a line from, so no break loop.
    if (number === 24) return 0;
    if (number === 26) return 0; // console environment: this host records raw output
    if (number === 27) return -7; // no terminal controls on this recording host
    if (number === 28) return -7; // no page frames on this recording host
    if (number === 30) return -7; // no page geometry; do not invent a CSS size
    if (number === 31) return address === 10 || address === 11 ? 0 : -7; // barrier/reset only; no renderer
    if (number === 29) {
      if (length !== 8 || address < 0 || address + 8 > /** @type {WebAssembly.Memory} */ (memory).buffer.byteLength) return -7;
      new DataView(/** @type {WebAssembly.Memory} */ (memory).buffer).setBigUint64(address, BigInt(Math.max(0, Math.round(performance.now() - startedAt))), true);
      return 8;
    }
    if (number === 6) return -1;
    // image_files and image_apply: this host records no writes, so an image
    // carries no files and puts none back.
    if (number === 18 || number === 19) return 0;
    if (number !== 1) throw new RangeError(`syscall ${number} is not offered to compiled programs here`);
    output += decoder.decode(new Uint8Array(/** @type {WebAssembly.Memory} */ (memory).buffer, address, length), { stream: true });
    return length;
  };
  const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), { env: { syscall, identity } });
  memory = /** @type {WebAssembly.Memory} */ (instance.exports.memory);
  const status = /** @type {() => number} */ (instance.exports.run)();
  return { output, status };
}

/**
 * Compile the runtime alone, starting a session in the compiler: the lines
 * {@link compileLine} compiles after it link against this module.
 *
 * @param {Interpreter} interp an interpreter from {@link compiler}
 * @returns {Uint8Array<ArrayBuffer>} the runtime's module
 */
export function compileRuntime(interp) {
  const outcome = evaluate(interp, '(compile-runtime "lib/compiler/runtime.lisp")');
  if (outcome.error !== null) throw new Error(outcome.error);
  return Uint8Array.from(/** @type {unknown[]} */ (outcome.value), (byte) => Number(byte));
}

/**
 * Compile one line of the session {@link compileRuntime} started.
 *
 * @param {Interpreter} interp the same interpreter
 * @param {string} source the line
 * @param {string} [dir] the folder it is in, ending in `/`, for its loads and the paths it reads
 * @returns {Uint8Array<ArrayBuffer>} the line's module
 */
export function compileLine(interp, source, dir = '') {
  interp.defineGlobal(sym('%source'), new MString(source));
  interp.defineGlobal(sym('%source-folder'), new MString(dir));
  const outcome = evaluate(interp, '(compile-line %source %source-folder)');
  if (outcome.error !== null) throw new Error(outcome.error);
  return Uint8Array.from(/** @type {unknown[]} */ (outcome.value), (byte) => Number(byte));
}

/**
 * Compile a line of the runtime's own code for the session {@link compileRuntime}
 * started: its names are the runtime's private ones. lib/compiler/ joins a
 * session this way, so eval and the REPL compile with it (TODO.md, E7).
 *
 * @param {Interpreter} interp the same interpreter
 * @param {string} source the line
 * @param {string} [dir] the folder it is in, ending in `/`
 * @returns {Uint8Array<ArrayBuffer>} the line's module
 */
export function compileRuntimeLine(interp, source, dir = '') {
  interp.defineGlobal(sym('%source'), new MString(source));
  interp.defineGlobal(sym('%source-folder'), new MString(dir));
  const outcome = evaluate(interp, '(compile-runtime-line %source %source-folder)');
  if (outcome.error !== null) throw new Error(outcome.error);
  return Uint8Array.from(/** @type {unknown[]} */ (outcome.value), (byte) => Number(byte));
}

/**
 * The file calls a session makes: syscall number and arguments in, an answer
 * out, or null for a call that is not a file's.
 *
 * @typedef {(number: number, a: number, b: number, c: number) => number | null} FileCalls
 */

/**
 * Instantiate a runtime module and run its start, for lines to link against.
 *
 * @param {Uint8Array<ArrayBuffer>} bytes the runtime's module
 * @param {(disk: FileCalls, memory: () => WebAssembly.Memory) => FileCalls} [wrap] the file calls the
 *   session makes, given the disk's: a pace serves a file of its own this way
 * @returns {{ link: (line: Uint8Array<ArrayBuffer>) => number, type: (line: string) => number, output: () => string }}
 *   link instantiates a line's module and runs it, answering what its `run`
 *   answered; type hands a line to the runtime's REPL, answering what `repl`
 *   answered; output is everything printed so far
 */
export function startSession(bytes, wrap = (disk) => disk) {
  let output = '';
  /** @type {WebAssembly.Memory | null} */
  let memory = null;
  const decoder = new TextDecoder();
  const startedAt = performance.now();
  const files = wrap(
    diskFiles(() => /** @type {WebAssembly.Memory} */ (memory)),
    () => /** @type {WebAssembly.Memory} */ (memory),
  );
  /** @type {WebAssembly.Exports | null} */
  let rt = null;
  const identity = createIdentity();
  const syscall = (/** @type {number} */ number, /** @type {number} */ address, /** @type {number} */ length, /** @type {number} */ c) => {
    const answer = files(number, address, length, c);
    if (answer !== null) return answer;
    if (number === 17) {
      // run_module: a line eval compiled in the session, linked and run.
      const bytes = new Uint8Array(/** @type {WebAssembly.Memory} */ (memory).buffer, address, length).slice();
      const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), { env: { syscall, identity }, rt: /** @type {WebAssembly.Exports} */ (rt) });
      return /** @type {() => number} */ (instance.exports.run)();
    }
    // math: a float function, as the reference evaluator computes it.
    if (number === 23) return mathCall(/** @type {WebAssembly.Memory} */ (memory), address, length);
    // interrupted, and read_line: there is no console here to press Ctrl+C
    // at or to read a line from, so no break loop.
    if (number === 24) return 0;
    if (number === 26) return 0;
    if (number === 27) return -7;
    if (number === 28) return -7;
    if (number === 30) return -7;
    if (number === 31) return address === 10 || address === 11 ? 0 : -7;
    if (number === 29) {
      if (length !== 8 || address < 0 || address + 8 > /** @type {WebAssembly.Memory} */ (memory).buffer.byteLength) return -7;
      new DataView(/** @type {WebAssembly.Memory} */ (memory).buffer).setBigUint64(address, BigInt(Math.max(0, Math.round(performance.now() - startedAt))), true);
      return 8;
    }
    if (number === 6) return -1;
    // image_files and image_apply: this host records no writes, so an image
    // carries no files and puts none back.
    if (number === 18 || number === 19) return 0;
    if (number !== 1) throw new RangeError(`syscall ${number} is not offered to compiled programs here`);
    output += decoder.decode(new Uint8Array(/** @type {WebAssembly.Memory} */ (memory).buffer, address, length), { stream: true });
    return length;
  };
  const runtime = new WebAssembly.Instance(new WebAssembly.Module(bytes), { env: { syscall, identity } });
  memory = /** @type {WebAssembly.Memory} */ (runtime.exports.memory);
  const status = /** @type {() => number} */ (runtime.exports.run)();
  if (status !== 0) throw new Error(`the runtime's start answered ${status}: ${output}`);
  rt = runtime.exports;
  return {
    link(line) {
      const instance = new WebAssembly.Instance(new WebAssembly.Module(line), { env: { syscall, identity }, rt: /** @type {WebAssembly.Exports} */ (rt) });
      return /** @type {() => number} */ (instance.exports.run)();
    },
    type(line) {
      // A line typed at the runtime's own REPL, which compiles it with the
      // compiler linked into the session, when one is.
      const exports = /** @type {WebAssembly.Exports} */ (rt);
      const bytes = new TextEncoder().encode(line);
      new Uint8Array(/** @type {WebAssembly.Memory} */ (memory).buffer, 8192, bytes.length).set(bytes);
      return /** @type {(a: number, n: number) => number} */ (exports.repl)(8192, bytes.length);
    },
    output: () => output,
  };
}

/**
 * One stage of the compiler compiling itself (TODO.md, E6): a session of the
 * given runtime with the given compiler linked in, in which the compiler
 * compiles the runtime and then itself, as the reference evaluator does in
 * `compileRuntime` and `compileRuntimeLine`.
 *
 * @param {Uint8Array<ArrayBuffer>} runtime the runtime's module
 * @param {Uint8Array<ArrayBuffer>} compiler lib/compiler/, as a line of the runtime's own code
 * @returns {{ runtime: Uint8Array<ArrayBuffer>, compiler: Uint8Array<ArrayBuffer> }} what it wrote
 * @throws {Error} when the compiler does not link, or a compile fails
 */
export function selfCompile(runtime, compiler) {
  const session = startSession(runtime);
  if (session.link(compiler) !== 0) throw new Error(`the compiler did not link: ${session.output()}`);
  /**
   * The bytes of a vector an expression answers, displayed between markers as
   * a string of the characters with those codes.
   *
   * @param {string} expression the expression
   * @returns {Uint8Array<ArrayBuffer>} the bytes
   */
  const bytesOf = (expression) => {
    const before = session.output().length;
    session.type(
      `(let ((v ${expression})) (display "<<") (display (list->string (map integer->char (vector->list v)))) (display ">>|"))`,
    );
    const printed = session.output().slice(before);
    const start = printed.indexOf('<<');
    const end = printed.lastIndexOf('>>|');
    if (start < 0 || end < start) throw new Error(`the compile failed: ${printed.slice(0, 2000)}`);
    return Uint8Array.from(printed.slice(start + 2, end), (char) => /** @type {number} */ (char.codePointAt(0)));
  };
  return {
    runtime: bytesOf('(compile-runtime "lib/compiler/runtime.lisp")'),
    compiler: bytesOf(
      '(compile-runtime-line (call-with-input-file "lib/compiler/compile.lisp" (lambda (p) (read-string 100000000 p))) "lib/compiler/")',
    ),
  };
}

/**
 * What the reference evaluator prints for a session of lines, each evaluated
 * as the prompt evaluates it: its output, then `error: …` when it fails, after
 * which the next line goes on.
 *
 * @param {string[]} lines the lines
 * @returns {string} the output
 */
export function referenceSession(lines) {
  const chunks = /** @type {string[]} */ ([]);
  const interp = createCog({
    write: (text) => chunks.push(text),
    readFile: (path) => readFileSync(join(ROOT, path), 'utf8'),
    fileExists: (path) => existsSync(join(ROOT, path)),
    libRoot: 'lib',
  });
  for (const line of lines) {
    const outcome = evaluate(interp, line);
    if (outcome.error !== null) chunks.push(`error: ${outcome.error}\n`);
  }
  return chunks.join('');
}

/**
 * What the reference evaluator prints for the same program, run as a file is:
 * its output, then `error: …` when a form fails, which ends the run.
 *
 * @param {string} source the program
 * @returns {string} the output
 */
export function reference(source) {
  const chunks = /** @type {string[]} */ ([]);
  // It reads lib/ for the syntax-rules expander, as the shell's evaluator does.
  const interp = createCog({
    write: (text) => chunks.push(text),
    readFile: (path) => readFileSync(join(ROOT, path), 'utf8'),
    fileExists: (path) => existsSync(join(ROOT, path)),
    libRoot: 'lib',
  });
  const outcome = evaluate(interp, source);
  if (outcome.error !== null) chunks.push(`error: ${outcome.error}\n`);
  return chunks.join('');
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--wasm');
  const out = at >= 0 ? args.splice(at, 2)[1] : undefined;
  const source = args.join(' ');
  const bytes = compile(compiler(), source);
  if (out !== undefined) writeFileSync(out, bytes);
  const compiled = runCompiled(bytes);
  console.log(`module: ${bytes.length} bytes`);
  console.log(`compiled : ${JSON.stringify(compiled.output)} (run answered ${compiled.status})`);
  console.log(`reference: ${JSON.stringify(reference(source))}`);
}
