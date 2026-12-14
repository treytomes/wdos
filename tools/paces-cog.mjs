/**
 * Cog paces: cog-lisp's own suites, run through wdos's reference evaluator.
 *
 * `tests/cog/` holds suites vendored from cog-lisp, and `src/cog/` is the
 * evaluator that runs them (TODO.md, Track E1–E2). Each suite has a floor: the
 * number of its checks known to pass. A suite that passes fewer fails the pace,
 * so a change cannot quietly lose ground; one that passes more prints a note to
 * raise its floor. A floor below the suite's total marks a known gap, named
 * beside it.
 *
 * Run by `npm run paces`, after the Lisp checks.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createCog, displayString, evaluate, writeString } from '../src/cog/index.js';
import { runSuiteInWorker, suites } from './cog-suites.mjs';
import { beginCheck, matchesCheck } from './paces-control.mjs';

/**
 * Each suite's floor. A missing suite is a failure: a new suite needs a floor.
 *
 * @type {Record<string, { floor: number, gap?: string }>}
 */
const FLOORS = {
  format: { floor: 67 },
  'format-lisp-expert': { floor: 36 },
  'format-params-lisp-expert': { floor: 26 },
  'format-parse-lisp-expert': { floor: 19 },
  json: { floor: 33 },
  'lists-r7rs-srfi1': { floor: 59 },
  'lists-srfi1-more': { floor: 36 },
  parameterize: { floor: 19 },
  'phase-4-runtime': { floor: 43 },
  'phase-7.7-conditions': { floor: 43 },
  'phase-7.8-native-data': { floor: 45 },
  'phase-9.2-numbers': { floor: 81 },
  'phase-9.2-procedures': { floor: 69 },
  'phase-9.3-derived-forms': { floor: 40 },
  'phase-9.4-generalized-set': { floor: 66 },
  pretty: { floor: 17 },
  'strings-prefix': { floor: 13 },
  'test-data': { floor: 23 },
  'test-groundwork': { floor: 16 },
};

/* Proper tail calls: each shape a million calls deep, on this thread's
   ordinary stack, which a call that grew the stack would overflow. */
const TAIL_CALLS = {
  'a self call': '(define (loop n) (if (= n 0) (quote done) (loop (- n 1)))) (loop 1000000)',
  'a mutual call': '(define (ev? n) (if (= n 0) (quote done) (od? (- n 1)))) (define (od? n) (ev? (- n 1))) (ev? 1000000)',
  'a call through apply': '(define (ap n) (if (= n 0) (quote done) (apply ap (list (- n 1))))) (ap 1000000)',
  'a named let in a cond': '(let lp ((n 1000000)) (cond ((= n 0) (quote done)) (else (lp (- n 1)))))',
};

let failed = 0;
console.log('\ncog paces');
for (const [shape, source] of Object.entries(TAIL_CALLS)) {
  const finish = beginCheck(`cog / tail calls / ${shape}`);
  if (finish === null) continue;
  const outcome = evaluate(createCog({ bare: true }), source);
  const ok = outcome.error === null && displayString(outcome.value) === 'done';
  if (!ok) failed += 1;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} cog / tail calls / ${shape}${ok ? '' : `: ${outcome.error ?? displayString(outcome.value)}`}`);
  finish();
}

/* The built-in libraries, lib/core.lisp, format.lisp and json.lisp, loaded
   at boot with names of their own, as the compiled runtime's are: a program
   that redefines car and cdr has its own, and what the libraries define goes
   on using the built-ins. Each is what the form answers after those
   redefinitions. */
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
/** @type {Record<string, [string, string]>} */
const OWN_NAMES = {
  'the program has its own car': ["(car '(1 2))", 'mine'],
  'format': ['(format #f "~a, ~s" (list 1 2) "x")', '"(1 2), \\"x\\""'],
  'a parameter, from core.lisp': ['(let ((p (make-parameter 1))) (list (p) (parameterize ((p 2)) (p))))', '(1 2)'],
  'restart-case, from core.lisp': ["(restart-case (invoke-restart 'again 41) (again (v) (+ v 1)))", '42'],
  'cond with =>, from core.lisp': ["(cond ((assv 2 '((2 . b))) => cdr) (else 'none))", 'mine'],
  'a syntax-rules macro of the program\'s': [
    '(define-syntax swap! (syntax-rules () ((_ a b) (let ((t a)) (set! a b) (set! b t))))) (let ((x 1) (y 2)) (swap! x y) (list x y))',
    '(2 1)',
  ],
};
const libraries = Object.keys(OWN_NAMES).some((shape) => matchesCheck(`cog / built-in libraries keep their names / ${shape}`))
  ? createCog({ readFile: (path) => readFileSync(join(ROOT, path), 'utf8'), libRoot: 'lib' }) : null;
if (libraries !== null) evaluate(libraries, "(define (car p) 'mine) (define (cdr p) 'mine)");
for (const [shape, [source, want]] of Object.entries(OWN_NAMES)) {
  const finish = beginCheck(`cog / built-in libraries keep their names / ${shape}`);
  if (finish === null || libraries === null) continue;
  const outcome = evaluate(libraries, source);
  const got = outcome.error ?? writeString(outcome.value);
  const ok = outcome.error === null && got === want;
  if (!ok) failed += 1;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} cog / built-in libraries keep their names / ${shape}${ok ? '' : `: ${got}, want ${want}`}`);
  finish();
}

const results = await Promise.all(suites().map(async (suite) => {
  const finish = beginCheck(`cog / ${suite}`);
  if (finish === null) return null;
  try {
    return await runSuiteInWorker(suite);
  } finally {
    finish();
  }
}));

let passed = 0;
let total = 0;
for (const r of results) {
  if (r === null) continue;
  passed += r.passed;
  total += r.total;
  const entry = FLOORS[r.suite];
  /** @type {string[]} */
  const notes = [];
  let ok = true;
  if (entry === undefined) {
    ok = false;
    notes.push('no floor: add one to FLOORS');
  } else {
    if (r.passed < entry.floor) {
      ok = false;
      notes.push(`below its floor of ${entry.floor}`);
    } else if (r.passed > entry.floor) {
      notes.push(`above its floor of ${entry.floor}: raise it`);
    }
    if (entry.gap !== undefined && r.passed < r.total) notes.push(`gap: ${entry.gap}`);
  }
  if (r.stopped !== null) {
    ok = false;
    notes.push(`stopped: ${r.stopped.split('\n')[0]}`);
  }
  if (!ok) failed += 1;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} cog / ${r.suite} ${r.passed}/${r.total}${notes.length > 0 ? `  (${notes.join('; ')})` : ''}`);
}

console.log(`\n${failed === 0 ? 'every cog pace passed' : `${failed} cog paces failed`}; ${passed}/${total} suite checks`);

if (failed > 0) process.exitCode = 1;
