#!/usr/bin/env node
/**
 * Rebuild the compiler from its committed seed (TODO.md, E6), and write it
 * back: `assets/wasm/wdos-runtime.wasm`, the runtime that lines link against,
 * and `assets/wasm/wdos-compiler.wasm`, lib/compiler/ compiled as a line of
 * the runtime's own code.
 *
 * The seed runs in a session of its own runtime and compiles
 * lib/compiler/runtime.lisp and then lib/compiler/compile.lisp. What it writes
 * is then run the same way, and must write itself again, byte for byte: the
 * fixpoint. Only then are the files written.
 *
 * The modules are committed, as the kernel is, so the compiler is built by
 * the compiler, and the reference evaluator is needed only to start over:
 *
 *   npm run compiler                    rebuild from the committed seed
 *   npm run compiler -- --from-scratch  start from the reference evaluator
 *   npm run compiler -- --check         rebuild, and fail if the seed differs
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { compileRuntime, compileRuntimeLine, compiler, selfCompile } from './cog-compile.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const RUNTIME = join(ROOT, 'assets', 'wasm', 'wdos-runtime.wasm');
const COMPILER = join(ROOT, 'assets', 'wasm', 'wdos-compiler.wasm');

/**
 * Whether two modules are the same bytes.
 *
 * @param {Uint8Array} a one
 * @param {Uint8Array} b the other
 * @returns {boolean} whether they are
 */
const same = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);

/**
 * The seed: the committed modules, or with `fromScratch` what the reference
 * evaluator writes running lib/compiler/ (stage 1).
 *
 * @param {boolean} fromScratch whether to start from the reference evaluator
 * @returns {{ runtime: Uint8Array<ArrayBuffer>, compiler: Uint8Array<ArrayBuffer> }} it
 */
export function seed(fromScratch) {
  if (fromScratch) {
    const lisp = compiler();
    return {
      runtime: compileRuntime(lisp),
      compiler: compileRuntimeLine(lisp, readFileSync(join(ROOT, 'lib/compiler/compile.lisp'), 'utf8'), 'lib/compiler/'),
    };
  }
  if (!existsSync(RUNTIME) || !existsSync(COMPILER)) {
    throw new Error('no committed seed in assets/wasm/: run with --from-scratch');
  }
  return { runtime: new Uint8Array(readFileSync(RUNTIME)), compiler: new Uint8Array(readFileSync(COMPILER)) };
}

/**
 * Rebuild the compiler from a seed, to the fixpoint: the seed compiles the
 * next stage, and that stage must compile itself again unchanged.
 *
 * @param {{ runtime: Uint8Array<ArrayBuffer>, compiler: Uint8Array<ArrayBuffer> }} from the seed
 * @returns {{ runtime: Uint8Array<ArrayBuffer>, compiler: Uint8Array<ArrayBuffer> }} the fixpoint
 * @throws {Error} when the next stage does not compile itself unchanged
 */
export function rebuild(from) {
  const next = selfCompile(from.runtime, from.compiler);
  const again = selfCompile(next.runtime, next.compiler);
  if (!same(next.runtime, again.runtime) || !same(next.compiler, again.compiler)) {
    throw new Error(
      `no fixpoint: the rebuilt compiler writes a runtime of ${again.runtime.length} bytes and a compiler of ` +
        `${again.compiler.length}, where it is ${next.runtime.length} and ${next.compiler.length}`,
    );
  }
  return next;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const fromScratch = args.includes('--from-scratch');
  const check = args.includes('--check');
  const from = seed(fromScratch);
  const built = rebuild(from);
  if (check) {
    const committed = seed(false);
    if (!same(built.runtime, committed.runtime) || !same(built.compiler, committed.compiler)) {
      console.error('the committed seed is not the compiler lib/compiler/ builds: run npm run compiler');
      process.exit(1);
    }
    console.log('the committed seed rebuilds itself');
  } else {
    writeFileSync(RUNTIME, built.runtime);
    writeFileSync(COMPILER, built.compiler);
    console.log(`runtime: ${built.runtime.length} bytes -> assets/wasm/wdos-runtime.wasm`);
    console.log(`compiler: ${built.compiler.length} bytes -> assets/wasm/wdos-compiler.wasm`);
  }
}
