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

import { createCog, displayString, evaluate } from '../src/cog/index.js';
import { runSuiteInWorker, suites } from './cog-suites.mjs';

/**
 * Each suite's floor. A missing suite is a failure: a new suite needs a floor.
 *
 * @type {Record<string, { floor: number, gap?: string }>}
 */
const FLOORS = {
  format: { floor: 1, gap: 'format and json are in lib/ but not yet loaded at boot (TODO.md, E2)' },
  'format-lisp-expert': { floor: 0, gap: 'format and json are in lib/ but not yet loaded at boot (TODO.md, E2)' },
  'format-params-lisp-expert': { floor: 0, gap: 'format and json are in lib/ but not yet loaded at boot (TODO.md, E2)' },
  'format-parse-lisp-expert': { floor: 1, gap: 'format and json are in lib/ but not yet loaded at boot (TODO.md, E2)' },
  json: { floor: 1, gap: 'format and json are in lib/ but not yet loaded at boot (TODO.md, E2)' },
  'lists-r7rs-srfi1': { floor: 47, gap: 'documentation-category: no reference documentation yet' },
  'lists-srfi1-more': { floor: 30, gap: 'documentation: no reference documentation yet' },
  parameterize: { floor: 17, gap: 'documentation: no reference documentation yet' },
  'phase-4-runtime': { floor: 43 },
  'phase-7.7-conditions': { floor: 43 },
  'phase-7.8-native-data': { floor: 45 },
  'phase-9.2-numbers': { floor: 81 },
  'phase-9.2-procedures': { floor: 69 },
  'phase-9.3-derived-forms': { floor: 40 },
  'phase-9.4-generalized-set': { floor: 66 },
  pretty: { floor: 16, gap: 'json-read: json is in lib/ but not yet loaded at boot (TODO.md, E2)' },
  'strings-prefix': { floor: 11, gap: 'documentation: no reference documentation yet' },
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
  const outcome = evaluate(createCog(), source);
  const ok = outcome.error === null && displayString(outcome.value) === 'done';
  if (!ok) failed += 1;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} cog / tail calls / ${shape}${ok ? '' : `: ${outcome.error ?? displayString(outcome.value)}`}`);
}

const results = await Promise.all(suites().map((suite) => runSuiteInWorker(suite)));

let passed = 0;
let total = 0;
for (const r of results) {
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
