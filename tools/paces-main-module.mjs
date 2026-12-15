/** Explicit entry-file execution, distinct from load and require. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCog, evaluate, runFile } from '../src/cog/index.js';
import { typeLines } from './cog-transcripts.mjs';
import { check, group, report } from './paces-fixtures.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const setup = "(define seen '()) (define (record name) (set! seen (cons (list name (main-module?)) seen)))";
/** @type {Record<string, string>} */
const files = {
  '/home/guard.lisp': '(set! loaded (+ loaded 1)) (define (probe) (main-module?)) (when (main-module?) (set! started (+ started 1)))',
  '/home/entry.lisp': "(record 'entry) (load \"dep.lisp\") (record 'after-load) (require \"lib.lisp\") (record 'after-require) (require \"lib.lisp\") (run-file \"nested.lisp\") (record 'after-run) (eval '(record 'eval))",
  '/home/dep.lisp': "(record 'dep)",
  '/home/lib.lisp': "(record 'lib)",
  '/home/nested.lisp': "(record 'nested) (load \"dep.lisp\") (record 'nested-after)",
  '/home/broken.lisp': "(record 'broken) (error \"broken entry\")",
  '/home/caught.lisp': "(guard (e (#t (record 'caught))) (load \"broken.lisp\")) (record 'after-error)",
  '/home/self.lisp': "(if (= depth 0) (begin (set! depth 1) (load \"self.lisp\"))) (record 'self)",
};
const nestedTrace = '((entry #t) (dep #f) (after-load #t) (lib #f) (after-require #t) (nested #t) (dep #f) (nested-after #t) (after-run #t) (eval #t))';

group('main-module');
for (const compiled of [false, true]) {
  const model = compiled ? 'compiled' : 'reference';
  /** @param {string[]} lines */
  const session = (lines) => typeLines(lines, { compiled, files });

  await check(`${model}: main-module keeps require, load and run-file distinct`, async () => {
    const output = await session([
      '(define loaded 0) (define started 0)',
      '(require "/home/guard.lisp") (require "/home/guard.lisp")',
      '(list loaded started (main-module?) (probe))',
      '(load "/home/guard.lisp")',
      '(list loaded started)',
      '(run-file "/home/guard.lisp") (run-file "/home/guard.lisp")',
      '(list loaded started (main-module?) (probe) ((lambda (p) (p)) main-module?))',
    ]);
    assert.doesNotMatch(output, /error:/u);
    assert.ok(output.includes('(1 0 #f #f)'), output);
    assert.ok(output.includes('(2 0)'), output);
    assert.ok(output.includes('(4 2 #f #f #f)'), output);
    assert.match(output, /"\/home\/guard\.lisp"/u, 'load/run-file still return the loaded path');
  });

  await check(`${model}: main-module nested file frames restore their caller and relative paths`, async () => {
    const output = await session([
      setup, '(run-file "/home/entry.lisp")',
      '(reverse seen)', '(main-module?)',
    ]);
    assert.doesNotMatch(output, /error:/u);
    assert.ok(output.includes(nestedTrace), output);
    assert.ok(output.endsWith('> #f\n> '), output);
  });

  await check(`${model}: main-module explicit nested run works inside an ordinary load`, async () => {
    const output = await session([
      setup, '(load "/home/nested.lisp")',
      '(run-file "/home/nested.lisp")', '(reverse seen)',
    ]);
    assert.ok(output.includes('((nested #f) (dep #f) (nested-after #f) (nested #t) (dep #f) (nested-after #t))'), output);
  });

  await check(`${model}: main-module recursive ordinary load of the same path is not main`, async () => {
    const output = await session([setup, '(define depth 0)', '(run-file "/home/self.lisp")', '(reverse seen)']);
    assert.ok(output.includes('((self #f) (self #t))'), output);
  });

  await check(`${model}: main-module errors, missing files and argument failures restore context`, async () => {
    const output = await session([
      setup,
      '(guard (e (#t (record \'outside))) (run-file "/home/broken.lisp"))',
      '(run-file "/home/caught.lisp")',
      '(guard (e (#t (record \'missing))) (run-file "/home/missing.lisp"))',
      "(list (guard (e (#t 'arity)) (main-module? 1)) (guard (e (#t 'arity)) (run-file)) (guard (e (#t 'arity)) (run-file \"x\" \"y\")) (guard (e (#t 'type)) (run-file 7)))",
      '(reverse seen)', '(main-module?)',
    ]);
    assert.ok(output.includes('((broken #t) (outside #f) (broken #f) (caught #t) (after-error #t) (missing #f))'), output);
    assert.ok(output.includes('(arity arity arity type)'), output);
    assert.ok(output.endsWith('> #f\n> '), output);
  });
}

await check('reference: main-module host runFile API selects entry execution and unwinds on failure', () => {
  const interp = createCog({
    readFile: (path) => files[path] ?? readFileSync(resolve(ROOT, path), 'utf8'),
    fileExists: (path) => path in files,
    write() {},
  });
  assert.equal(evaluate(interp, setup).error, null);
  assert.equal(runFile(interp, '/home/nested.lisp').error, null);
  assert.equal(evaluate(interp, '(main-module?)').value, false);
  assert.equal(runFile(interp, '/home/broken.lisp').error, 'broken entry');
  assert.deepEqual(interp.loadMain, []);
  assert.deepEqual(interp.loadPaths, []);
  assert.deepEqual(interp.loadDirs, []);
});

await check('compiled: main-module compiled files choose entry status when executed, not when compiled', async () => {
  const output = await typeLines([
    '(define loaded 0) (define started 0)',
    '(compile-file "/home/guard.lisp")',
    '(list loaded started)',
    '(load "/home/guard.wasm") (run-file "/home/guard.wasm")',
    '(require "/home/guard.wasm") (require "/home/guard.wasm")',
    '(list loaded started (main-module?) (probe))',
    '(run-file "/home/guard.wasm")',
    '(list loaded started (main-module?))',
  ], { compiled: true, files });
  assert.doesNotMatch(output, /error:/u);
  assert.ok(output.includes('(0 0)'), output);
  assert.ok(output.includes('(3 1 #f #f)'), output);
  assert.ok(output.includes('(4 2 #f)'), output);
});

await check('compiled: main-module nested imports inside a compiled entry preserve execution context', async () => {
  const output = await typeLines([
    setup, '(compile-file "/home/entry.lisp")',
    '(run-file "/home/entry.wasm")', '(reverse seen)', '(main-module?)',
  ], { compiled: true, files });
  assert.doesNotMatch(output, /error:/u);
  assert.ok(output.includes(nestedTrace), output);
  assert.ok(output.endsWith('> #f\n> '), output);
});

report();
