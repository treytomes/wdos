#!/usr/bin/env node
/**
 * Compile a cog-lisp program to WebAssembly with lib/compiler/ (TODO.md, Track
 * E5), run it, and compare what it prints with the reference evaluator.
 *
 * The compiler is Lisp, so the reference evaluator runs it here. It reads
 * lib/compiler/runtime.lisp, then the program, and answers the module's bytes.
 * The module imports the machine's syscall and prints through `write`
 * (syscall 1), so this host implements that one call.
 *
 *   node tools/cog-compile.mjs '<program>'          print both outputs
 *   node tools/cog-compile.mjs --wasm out.wasm '<program>'   also write the module
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createCog, evaluate } from '../src/cog/index.js';
import { MString, sym } from '../src/cog/values.js';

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
    fileExists: () => true,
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
  const syscall = (/** @type {number} */ number, /** @type {number} */ address, /** @type {number} */ length) => {
    if (number !== 1) throw new RangeError(`syscall ${number} is not offered to compiled programs here`);
    output += decoder.decode(new Uint8Array(/** @type {WebAssembly.Memory} */ (memory).buffer, address, length));
    return length;
  };
  const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), { env: { syscall } });
  memory = /** @type {WebAssembly.Memory} */ (instance.exports.memory);
  const status = /** @type {() => number} */ (instance.exports.run)();
  return { output, status };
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
    fileExists: () => true,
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
