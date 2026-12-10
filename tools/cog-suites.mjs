/**
 * Run cog-lisp's vendored suites through the reference evaluator and count.
 *
 * TODO.md Track E, E1: the gap between wdos's Lisp and cog-lisp's, as a
 * number. Each suite in `tests/cog/` runs in a fresh interpreter, exactly as
 * `cog-lisp tests/lisp/<suite>.lisp` runs it upstream; its own `run-tests`
 * prints `== RESULT: n/m checks passed ==`, which is what is counted. A suite
 * that stops before it reports is counted as passing none of its checks, with
 * the reason it stopped.
 *
 *   node tools/cog-suites.mjs            every suite, one line each
 *   node tools/cog-suites.mjs <suite>    one suite, with its own output
 *   node tools/cog-suites.mjs --json     the counts, for tools/paces-cog.mjs
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

import { createCog, runFile } from '../src/cog/index.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/**
 * The JavaScript stack a suite runs with, in megabytes. cog-lisp runs on
 * Pharo, whose stack grows into the heap, so its suites recurse deeper than
 * Node's default allows; a worker can be given more.
 */
const STACK_MB = 64;

/**
 * One suite's outcome.
 *
 * @typedef {object} SuiteResult
 * @property {string} suite its name
 * @property {number} passed checks passed
 * @property {number} total checks run, or written in the file when it stopped early
 * @property {string | null} stopped why it stopped before reporting, or `null`
 * @property {string} output what it printed
 */

/**
 * Count the checks a suite's text holds, for a suite that never reports.
 *
 * @param {string} text the suite's source
 * @returns {number} its `(check…` forms
 */
function writtenChecks(text) {
  return (text.match(/\(check[-a-z]*[\s)]/gu) ?? []).length;
}

/**
 * Run one suite.
 *
 * @param {string} suite its name, without `.lisp`
 * @param {string} [dir] the directory it is in: cog-lisp's vendored suites, or
 *   wdos's own, such as `tests/compiler`
 * @returns {SuiteResult} what happened
 */
export function runSuite(suite, dir = 'tests/cog') {
  const chunks = /** @type {string[]} */ ([]);
  const path = `${dir}/${suite}.lisp`;
  // The suite reads the repository's files; what it writes stays in memory,
  // over them, so a run leaves the working tree as it found it.
  /** @type {Map<string, string | null>} a written file's text, or null once deleted */
  const written = new Map();
  /** @param {string} file @returns {boolean} */
  const onDisk = (file) => existsSync(join(ROOT, file)) && statSync(join(ROOT, file)).isFile();
  const interp = createCog({
    readFile: (file) => {
      const text = written.get(file);
      if (text === null) throw new Error(`no file: ${file}`);
      return text ?? readFileSync(join(ROOT, file), 'utf8');
    },
    writeFile: (file, text) => void written.set(file, text),
    fileExists: (file) => (written.has(file) ? written.get(file) !== null : onDisk(file)),
    deleteFile: (file) => {
      if (written.has(file) ? written.get(file) === null : !onDisk(file)) throw new Error(`no file: ${file}`);
      written.set(file, null);
    },
    commandLine: ['cog', path],
    write: (text) => chunks.push(text),
    libRoot: 'lib',
  });
  const outcome = runFile(interp, path);
  const output = chunks.join('');
  const result = /== RESULT: (\d+)\/(\d+) checks passed ==/u.exec(output);
  if (result !== null) {
    return { suite, passed: Number(result[1]), total: Number(result[2]), stopped: null, output };
  }
  const reason = outcome.error ?? (outcome.exit !== null ? `exit ${outcome.exit} before reporting` : 'no result line');
  return {
    suite,
    passed: 0,
    total: writtenChecks(readFileSync(join(ROOT, path), 'utf8')),
    stopped: reason,
    output,
  };
}

/**
 * @param {string} [dir] the directory to list
 * @returns {string[]} every suite's name there
 */
export function suites(dir = 'tests/cog') {
  return readdirSync(join(ROOT, dir))
    .filter((f) => f.endsWith('.lisp'))
    .map((f) => f.slice(0, -'.lisp'.length))
    .sort();
}

/**
 * Run one suite in a worker with a deep stack.
 *
 * @param {string} suite its name
 * @param {string} [dir] the directory it is in
 * @returns {Promise<SuiteResult>} what happened
 */
export function runSuiteInWorker(suite, dir = 'tests/cog') {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { suite, dir },
      resourceLimits: { stackSizeMb: STACK_MB },
    });
    worker.once('message', resolve);
    worker.once('error', reject);
  });
}

if (!isMainThread && workerData !== null && typeof workerData === 'object' && 'suite' in workerData) {
  const { suite, dir } = /** @type {{suite: string, dir: string}} */ (workerData);
  parentPort?.postMessage(runSuite(suite, dir));
} else if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const named = args.filter((a) => !a.startsWith('--'));
  const results = await Promise.all((named.length > 0 ? named : suites()).map((s) => runSuiteInWorker(s)));
  if (json) {
    console.log(JSON.stringify(Object.fromEntries(results.map((r) => [r.suite, { passed: r.passed, total: r.total }])), null, 2));
  } else if (named.length > 0) {
    for (const r of results) {
      process.stdout.write(r.output);
      if (r.stopped !== null) console.log(`\n[stopped: ${r.stopped}]`);
    }
  } else {
    let passed = 0;
    let total = 0;
    for (const r of results) {
      passed += r.passed;
      total += r.total;
      const note = r.stopped === null ? '' : `  (stopped: ${r.stopped.split('\n')[0]})`;
      console.log(`${r.suite.padEnd(28)} ${String(r.passed).padStart(4)}/${String(r.total).padEnd(4)}${note}`);
    }
    console.log(`${'all'.padEnd(28)} ${String(passed).padStart(4)}/${total}`);
  }
}
