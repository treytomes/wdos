#!/usr/bin/env node
/**
 * The Unicode tables the compiled runtime classifies and maps case by.
 *
 * `lib/compiler/runtime.lisp` maps case, and answers whether a code point is a
 * letter, a decimal digit or white space. Writing those out by hand carried
 * ASCII, Latin-1, Greek and Cyrillic, and left the rest of Unicode as if it had
 * no case, no digits and no spaces (TODO.md, "Deferred from Track E"). This
 * tool writes the tables from V8's own Unicode data, which is what the
 * reference evaluator asks (`String.prototype.toUpperCase` and `toLowerCase`,
 * `\p{L}`, `\p{Nd}` and `\s`), so the compiled runtime and the reference
 * evaluator answer alike for every code point, in every script.
 *
 * A mapping is taken when it answers one code point, as Unicode's simple
 * mappings do; one that answers two, such as ß's SS, is left undone, since a
 * character cannot become two. The case tables are runs, compressed from the
 * mappings: `(lo hi delta)` for lo to hi, the code point plus delta. The
 * letters, the digits and the spaces are runs of `(lo hi)`. A digit's value is
 * its distance from the start of its run: Unicode's decimal digits come in
 * runs of ten, from zero to nine.
 *
 * The tables go between the markers in `lib/compiler/runtime.lisp` and are
 * never edited by hand. Before committing a runtime that uses them, rebuild
 * the seed: `npm run compiler`.
 *
 *   node tools/unicode-tables.mjs            write the tables
 *   node tools/unicode-tables.mjs --check    fail if they are out of date
 */

import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const RUNTIME = join(ROOT, 'lib', 'compiler', 'runtime.lisp');

/** The markers that hold the generated tables. */
export const BEGIN = ';;; BEGIN UNICODE TABLES (node tools/unicode-tables.mjs)';
export const END = ';;; END UNICODE TABLES';

/** The last code point, and the surrogate range, which is not a character. */
const LAST = 0x10ffff;
const FIRST_SURROGATE = 0xd800;
const LAST_SURROGATE = 0xdfff;

/**
 * Whether a code point is a surrogate, which stands for half a pair and has
 * no case, and is no digit or space, of its own.
 *
 * @param {number} code a code point
 * @returns {boolean} whether it is a surrogate
 */
const surrogate = (code) => code >= FIRST_SURROGATE && code <= LAST_SURROGATE;

/**
 * The code points one mapping changes, in order: the code point and what it
 * maps to. A mapping to more than one code point is left out.
 *
 * @param {(s: string) => string} map one of the case mappings
 * @returns {[number, number][]} the pairs
 */
export function pairs(map) {
  /** @type {[number, number][]} */
  const out = [];
  for (let code = 0; code <= LAST; code += 1) {
    if (surrogate(code)) continue;
    const from = String.fromCodePoint(code);
    const to = [...map(from)];
    if (to.length !== 1) continue;
    const into = /** @type {string} */ (to[0]).codePointAt(0) ?? code;
    if (into !== code) out.push([code, into]);
  }
  return out;
}

/**
 * The pairs as runs: neighbouring code points that move by the same amount.
 *
 * @param {[number, number][]} pairs the mappings, in order
 * @returns {[number, number, number][]} lo, hi and delta
 */
export function runs(pairs) {
  /** @type {[number, number, number][]} */
  const out = [];
  for (const [code, into] of pairs) {
    const delta = into - code;
    const last = out[out.length - 1];
    if (last !== undefined && last[1] === code - 1 && last[2] === delta) last[1] = code;
    else out.push([code, code, delta]);
  }
  return out;
}

/**
 * The code points a test holds, as runs of `(lo hi)`.
 *
 * @param {RegExp} holds the test, sticky-free, over one code point's text
 * @returns {[number, number][]} the runs, in order
 */
export function codeRuns(holds) {
  /** @type {[number, number][]} */
  const out = [];
  for (let code = 0; code <= LAST; code += 1) {
    if (surrogate(code) || !holds.test(String.fromCodePoint(code))) continue;
    const last = out[out.length - 1];
    if (last !== undefined && last[1] === code - 1) last[1] = code;
    else out.push([code, code]);
  }
  return out;
}

/**
 * The letters' runs, as `\p{L}` has them.
 *
 * @returns {[number, number][]} lo and hi, in order
 */
export function letters() {
  return codeRuns(/\p{L}/u);
}

/**
 * The decimal digits' runs, as `\p{Nd}` has them: whole sets of ten, so a
 * digit's value is its distance from its run's start, modulo ten.
 *
 * @returns {[number, number][]} lo and hi, in order
 * @throws {Error} when a run is not a whole number of tens
 */
export function digits() {
  const out = codeRuns(/\p{Nd}/u);
  for (const [lo, hi] of out) {
    if ((hi - lo + 1) % 10 !== 0) throw new Error(`the decimal digits ${lo} to ${hi} are not sets of ten`);
  }
  return out;
}

/**
 * The white space's runs, as JavaScript's `\s` has them, which is what the
 * reference evaluator's `char-whitespace?` asks.
 *
 * @returns {[number, number][]} lo and hi, in order
 */
export function spaces() {
  return codeRuns(/\s/u);
}

/**
 * One table, as the Lisp that defines it: a literal vector, read as it stands
 * when the runtime starts. A list turned into a vector at start-up costs a
 * walk of its own for every run, which is deeper than the start-up stack.
 *
 * @param {string} name the variable
 * @param {number[][]} runs the runs
 * @returns {string} the define
 */
const table = (name, runs) =>
  `(define ${name}\n  '#(${runs.map((run) => `\n     (${run.join(' ')})`).join('')}\n     ))\n`;

/**
 * The whole generated section, markers included.
 *
 * @returns {string} the text between the markers, with them
 */
export function section() {
  const up = table('%code-up-runs', runs(pairs((s) => s.toUpperCase())));
  const down = table('%code-down-runs', runs(pairs((s) => s.toLowerCase())));
  const letter = table('%code-letter-runs', letters());
  const digit = table('%code-digit-runs', digits());
  const space = table('%code-space-runs', spaces());
  return `${BEGIN}\n${up}\n${down}\n${letter}\n${digit}\n${space}${END}\n`;
}

/**
 * The runtime's text with its section replaced.
 *
 * @param {string} source the runtime's text
 * @param {string} body the section
 * @returns {string} the new text
 * @throws {Error} when a marker is missing
 */
export function replace(source, body) {
  const from = source.indexOf(BEGIN);
  const to = source.indexOf(END);
  if (from < 0 || to < from) throw new Error('no BEGIN and END markers in lib/compiler/runtime.lisp');
  return source.slice(0, from) + body + source.slice(to + END.length + 1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const source = await readFile(RUNTIME, 'utf8');
  const wanted = replace(source, section());
  if (process.argv.includes('--check')) {
    if (wanted !== source) {
      console.error('the Unicode tables are out of date: run node tools/unicode-tables.mjs');
      process.exit(1);
    }
    console.log('the Unicode tables are what V8 says');
  } else {
    await writeFile(RUNTIME, wanted);
    console.log('the Unicode tables written to lib/compiler/runtime.lisp');
  }
}
