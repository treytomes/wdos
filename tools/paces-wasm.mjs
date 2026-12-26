/**
 * WebAssembly feature paces: the engine features the compiled runtime is built
 * on (`src/wasm/probe.js`, docs/runtime.md), probed in this Node.
 *
 * Node is the floor the paces and the compiler's own build run on, so every
 * needed feature must be here. JSPI is recorded, not required.
 *
 * Run by `npm run paces`.
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createCog, evaluate } from '../src/cog/index.js';
import { readAll } from '../src/cog/reader.js';
import { installSystem } from '../src/cog/system.js';
import { PROGRAMS } from '../src/cog/programs.js';
import { MString, Pair } from '../src/cog/values.js';
import { FEATURES, MODULES, missingLine, probe, stackDepth } from '../src/wasm/probe.js';
import { rebuild, seed } from './build-compiler.mjs';
import { runSuiteInWorker, suites } from './cog-suites.mjs';
import {
  compile, compileLine, compileRuntime, compileRuntimeLine, compiler, reference, referenceSession, runCompiled, startSession,
} from './cog-compile.mjs';
import { check, group, report, skip } from './paces-fixtures.mjs';
import { matchesCheck } from './paces-control.mjs';
import { replace, section } from './unicode-tables.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

group('wasm features');

const findings = probe();

for (const finding of findings.filter((f) => f.needed)) {
  const feature = FEATURES.find((f) => f.name === finding.name);
  await check(`${finding.name}: ${feature?.what}`, () => {
    assert.equal(finding.detail, '', `${finding.name} failed`);
    assert.equal(finding.ok, true);
  });
}

await check('nothing the compiled runtime needs is missing, so there is no missing line', () => {
  assert.equal(missingLine(findings), null);
});

await check('jspi is reported either way, and is not needed', () => {
  const jspi = findings.find((f) => f.name === 'jspi');
  assert.ok(jspi, 'jspi is probed');
  assert.equal(jspi.needed, false);
  assert.equal(typeof jspi.ok, 'boolean');
  console.log(`       jspi here: ${jspi.ok ? 'yes' : `no (${jspi.detail})`}`);
});

group('wasm features / the probe itself');

await check('a module the engine refuses is a finding with words, not an exception', () => {
  const found = probe([
    {
      name: 'bad',
      what: 'nothing',
      needed: true,
      run() {
        new WebAssembly.Module(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x05]));
        return true;
      },
    },
    { name: 'wrong', what: 'nothing', needed: true, run: () => 'answered 3, not 4' },
    { name: 'optional', what: 'nothing', needed: false, run: () => 'absent' },
  ]);
  assert.deepEqual(
    found.map((f) => [f.name, f.ok]),
    [
      ['bad', false],
      ['wrong', false],
      ['optional', false],
    ],
  );
  assert.match(found[0]?.detail ?? '', /\S/u);
  const line = missingLine(found) ?? '';
  assert.match(line, /^this engine cannot run the compiled runtime: it lacks bad \(.+\), wrong \(answered 3, not 4\)$/u);
  assert.doesNotMatch(line, /optional/u, 'a feature that is not needed is not named');
});

await check('the tail-call probe cannot pass by luck: plain recursion stops far short of its million calls', () => {
  const depth = stackDepth();
  console.log(`       non-tail Wasm recursion here: ${depth} calls deep`);
  assert.ok(depth > 1000, `recursion stopped at ${depth}`);
  assert.ok(depth < 1_000_000, `recursion reached ${depth}, so a million tail calls prove nothing`);
});

group('wasm encoder');

// lib/compiler/wasm.lisp is the compiler's back end. Its own suites run here
// through the reference evaluator, and in cog-lisp by hand; every check must
// pass, because this is wdos's code, not a port with known gaps.
for (const suite of suites('tests/compiler')) {
  await check(`tests/compiler/${suite}.lisp passes every check`, async () => {
    const result = await runSuiteInWorker(suite, 'tests/compiler');
    assert.equal(result.stopped, null, `stopped: ${result.stopped}`);
    const failed = result.output.split('\n').filter((line) => line.includes('FAIL'));
    assert.deepEqual(failed, []);
    assert.equal(result.passed, result.total);
  });
}

/** The probes' modules, written in the encoder's terms. */
const LISP_MODULES = {
  gc: `((type (struct (mut i32)) (func (params) (results i32)))
        (func 1) (export ("run" func 0))
        (code (() ((i32.const 41) (struct.new 0) (struct.get 0 0) (i32.const 1) (i32.add)))))`,
  i31: `((type (func (params i32) (results i32))) (func 0) (export ("run" func 0))
         (code (() ((local.get 0) (ref.i31) (i31.get_s)))))`,
  tail: `((type (func (params i32) (results i32))) (func 0) (export ("run" func 0))
          (code (() ((local.get 0) (i32.eqz) (if i32) (i32.const 42)
                     (else) (local.get 0) (i32.const 1) (i32.sub) (ref.func 0) (return_call_ref 0)
                     (end)))))`,
  exn: `((type (func (params i32) (results)) (func (params) (results i32)))
         (func 1) (tag 0) (export ("run" func 0))
         (code (() ((block i32) (try_table () (catch 0 0))
                    (block exnref) (try_table () (catch_all_ref 0)) (i32.const 7) (throw 0)
                    (end) (unreachable) (end) (throw_ref) (end) (unreachable) (end)))))`,
  pairRuntime: `((type (struct (mut eqref) (mut eqref)) (func (params eqref eqref) (results (ref 0))))
                 (func 1) (export ("cons" func 0))
                 (code (() ((local.get 0) (local.get 1) (struct.new 0)))))`,
  pairLine: `((type (struct (mut eqref) (mut eqref)) (func (params eqref eqref) (results (ref 0)))
                    (func (params) (results i32)))
              (import ("runtime" "cons" (func 1))) (func 2) (export ("run" func 1))
              (code (() ((i32.const 1) (ref.i31) (i32.const 2) (ref.i31) (call 0)
                         (struct.get 0 0) (ref.cast i31) (i31.get_s)))))`,
  tableRuntime: `((table (eqref 1)) (export ("globals" table 0)))`,
  tableLine: `((type (func (params) (results i32)))
               (import ("runtime" "globals" (table eqref 1))) (func 0) (export ("run" func 0))
               (code (() ((i32.const 0) (i32.const 5) (ref.i31) (table.set 0)
                          (ref.null eq) (i32.const 4) (table.grow 0) (drop)
                          (i32.const 0) (table.get 0) (ref.cast i31) (i31.get_s)
                          (table.size 0) (i32.add)))))`,
  depth: `((type (func (params i32) (results i32))) (func 0) (export ("run" func 0))
           (code (() ((local.get 0) (i32.eqz) (if i32) (i32.const 0)
                      (else) (local.get 0) (i32.const 1) (i32.sub) (call 0) (i32.const 1) (i32.add)
                      (end)))))`,
};

/**
 * An interpreter with the encoder loaded.
 *
 * @returns {import('../src/cog/interpreter.js').Interpreter} it
 */
function encoder() {
  const interp = createCog({ readFile: (path) => readFileSync(join(ROOT, path), 'utf8'), libRoot: 'lib' });
  const loaded = evaluate(interp, '(load "lib/compiler/wasm.lisp")');
  assert.equal(loaded.error, null);
  return interp;
}

/**
 * The module the encoder writes for a section list.
 *
 * @param {import('../src/cog/interpreter.js').Interpreter} interp an interpreter with the encoder
 * @param {string} sections the section list's text
 * @returns {Uint8Array<ArrayBuffer>} the module's bytes
 */
function encode(interp, sections) {
  const outcome = evaluate(interp, `(wasm-module-bytes '${sections})`);
  assert.equal(outcome.error, null);
  assert.ok(Array.isArray(outcome.value), 'a vector comes back');
  return Uint8Array.from(/** @type {unknown[]} */ (outcome.value), (byte) => Number(byte));
}

await check('the encoder writes each probe module byte for byte as the hand-built one', () => {
  const interp = encoder();
  for (const [name, sections] of Object.entries(LISP_MODULES)) {
    const wanted = MODULES[/** @type {keyof typeof MODULES} */ (name)];
    assert.deepEqual([...encode(interp, sections)], [...wanted], `${name} differs`);
  }
});

await check('a module the encoder wrote runs: a million tail calls, then a rethrown exception', () => {
  const interp = encoder();
  const tail = new WebAssembly.Instance(new WebAssembly.Module(encode(interp, LISP_MODULES.tail)));
  assert.equal(/** @type {Function} */ (tail.exports.run)(1_000_000), 42);
  const exn = new WebAssembly.Instance(new WebAssembly.Module(encode(interp, LISP_MODULES.exn)));
  assert.equal(/** @type {Function} */ (exn.exports.run)(), 7);
});

group('compiler');

/**
 * The programs in tests/compiler/programs/*.lisp: in each file, after the
 * header paragraph, a program starts at a `;;; name` line.
 *
 * @returns {{ name: string, gap: string | null, source: string }[]} them, file by file
 */
function programs(folder = 'tests/compiler/programs') {
  const dir = join(ROOT, folder);
  /** @type {{ name: string, gap: string | null, source: string }[]} */
  const found = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.lisp')).sort()) {
    const text = readFileSync(join(dir, file), 'utf8');
    const body = text.slice(text.indexOf('\n\n') + 2);
    const prefix = file.slice(0, -'.lisp'.length);
    /** @type {{ name: string, gap: string | null, source: string } | null} */
    let current = null;
    for (const line of body.split('\n')) {
      const head = /^;;; (.*?)(?: \[gap: (.*)\])?$/u.exec(line);
      if (head !== null) {
        current = { name: `${prefix}: ${head[1] ?? ''}`, gap: head[2] ?? null, source: '' };
        found.push(current);
      } else if (current !== null) {
        current.source += `${line}\n`;
      }
    }
  }
  return found;
}

/** @type {ReturnType<typeof compiler> | null} */
let lisp = null;
/** @returns {ReturnType<typeof compiler>} the shared compiler, loaded only for selected checks */
const getCompiler = () => (lisp ??= compiler());
for (const program of programs()) {
  if (program.gap !== null) {
    skip(program.name, program.gap);
    continue;
  }
  await check(program.name, () => {
    const compiled = runCompiled(compile(getCompiler(), program.source));
    assert.equal(compiled.output, reference(program.source));
  });
}

group('compiler / sessions');

// Each session links its lines against a runtime module of its own, and the
// reference evaluator evaluates the same lines one by one.
for (const session of programs('tests/compiler/sessions')) {
  await check(session.name, () => {
    const lines = session.source.split('\n').filter((line) => line.trim() !== '' && !line.startsWith(';'));
    const linked = startSession(compileRuntime(getCompiler()));
    for (const line of lines) linked.link(compileLine(getCompiler(), line));
    assert.equal(linked.output(), referenceSession(lines));
  });
}

group('compiler / the compiler in the session');

// lib/compiler/ itself, compiled as a line and linked into a session, so the
// runtime's REPL compiles each typed line with it and eval compiles its datum
// the same way (TODO.md, E7). Every session above, and those in
// tests/compiler/eval/, typed at that REPL, print what the reference
// evaluator prints for the same lines, prompts and restart lists aside.
{
  /** @type {{ compilerModule: Uint8Array<ArrayBuffer>, runtimeModule: Uint8Array<ArrayBuffer> } | null} */
  let hostedModules = null;
  /** @returns {{ compilerModule: Uint8Array<ArrayBuffer>, runtimeModule: Uint8Array<ArrayBuffer> }} cached self-hosted modules */
  const getHostedModules = () => (hostedModules ??= {
    compilerModule: compileRuntimeLine(getCompiler(), readFileSync(join(ROOT, 'lib/compiler/compile.lisp'), 'utf8'), 'lib/compiler/'),
    runtimeModule: compileRuntime(getCompiler()),
  });
  /** @returns {ReturnType<typeof startSession>} a session with the compiler linked in */
  const selfHosted = () => {
    const { runtimeModule, compilerModule } = getHostedModules();
    const session = startSession(runtimeModule);
    const status = session.link(compilerModule);
    if (status !== 0) throw new Error(`the compiler did not link: ${session.output()}`);
    return session;
  };
  /**
   * Type lines at the session's REPL.
   *
   * @param {ReturnType<typeof startSession>} linked the session
   * @param {string[]} lines the lines
   * @returns {string} what each printed, without the prompt after it and the restart lists
   */
  const typeAll = (linked, lines) => {
    let printed = '';
    for (const line of lines) {
      const before = linked.output().length;
      linked.type(line);
      printed += linked.output().slice(before).replace(/> $/u, '').replace(/^restarts:.*\n/gmu, '');
    }
    return printed;
  };
  // At the REPL a line runs inside the REPL's abort restart, as at E3's
  // prompt, so compute-restarts lists it where a linked line's does not; and
  // the REPL prints a line's value, where a linked line prints nothing.
  const REPL_ONLY = new Set([
    'basics: a restart offered on one line is gone on the next',
    'basics: closures made on one line are called on another',
  ]);
  for (const session of [...programs('tests/compiler/sessions'), ...programs('tests/compiler/eval')]) {
    if (REPL_ONLY.has(session.name)) {
      skip(`${session.name}, compiled in the session`, 'the REPL differs: its abort restart, or a value it prints');
      continue;
    }
    await check(`${session.name}, compiled in the session`, () => {
      const lines = session.source.split('\n').filter((line) => line.trim() !== '' && !line.startsWith(';'));
      assert.equal(typeAll(selfHosted(), lines), referenceSession(lines));
    });
  }
  // The sections of the reference are the (categories ...) forms of
  // lib/documentation.lisp, in order, and documentation-categories answers
  // them in both evaluators (lib/core.lisp's, and the runtime's copy).
  await check("documentation-categories answers lib/documentation.lisp's sections, in both evaluators", () => {
    const data = readFileSync(join(ROOT, 'lib/documentation.lisp'), 'utf8');
    const sections = [...data.matchAll(/^\(categories (.*)\)$/gmu)].flatMap((m) =>
      [.../** @type {string} */ (m[1]).matchAll(/"([^"]*)"/gu)].map((s) => s[1]),
    );
    const lines = ['(write (documentation-categories))'];
    const reference = referenceSession(lines);
    assert.ok(reference.startsWith(`(${sections.map((s) => `"${s}"`).join(' ')})`), reference);
    assert.equal(typeAll(selfHosted(), lines), reference);
  });
  await check('the compiler in the session compiles the runtime to the bytes the reference evaluator does', () => {
    const linked = selfHosted();
    const { runtimeModule } = getHostedModules();
    const printed = typeAll(linked, [
      '(define %rt (compile-runtime "lib/compiler/runtime.lisp"))',
      '(display (vector-length %rt))',
      '(display (let loop ((i 0) (s 0)) (if (< i (vector-length %rt)) (loop (+ i 1) (modulo (+ (* s 31) (vector-ref %rt i)) 1000000007)) s)))',
    ]);
    let sum = 0;
    for (const byte of runtimeModule) sum = (sum * 31 + byte) % 1000000007;
    assert.equal(printed, `${runtimeModule.length}${sum}`);
  });
  // Frames on the heap (TODO.md, E11; docs/runtime.md, "Frames on the
  // heap"): the mark is 16,000 until one is set. Past a mark set low, 30,
  // which every frame but a procedure's first passes, the stack unwinds into
  // frames on the heap and they resume from there: a recursion thousands
  // deep answers, the compiler in the session goes on compiling, and what is
  // between the frames sees a raise, an unwinding, a restart and a parameter
  // as it would on the stack. An error no handler takes still ends the line,
  // and the mark comes back.
  await check('inner define and mutable let bindings survive shallow and deep heap-frame rewind (I11)', () => {
    const lines = readFileSync(join(ROOT, 'tests/compiler/sessions/heap-inner-define.lisp'), 'utf8')
      .split('\n').filter((line) => line.trim() !== '' && !line.startsWith(';'));
    const expected = '(1 11 77 33 11 33)(1 2001 14007 6003 2001 6003)(1 11 6003)';
    assert.equal(referenceSession(lines), expected);
    assert.equal(typeAll(selfHosted(), lines), expected);
    // Force spills even at shallow depths; this is test-only, not a budget change.
    assert.equal(typeAll(selfHosted(), ['(%runtime.%stack-mark 30)', ...lines]), `16000\n${expected}`);
  });
  await check('past the depth mark frames go to the heap and resume, and handlers among them see what they would on the stack', () => {
    const printed = typeAll(selfHosted(), [
      '(define default-mark (%runtime.%stack-mark 30))',
      "(define (down n) (if (= n 0) '() (cons n (down (- n 1)))))",
      '(define (bottom n) (if (= n 0) (error "bottom" n) (cons n (bottom (- n 1)))))',
      '(define unwound 0)',
      '(define (wound-guard) (guard (e ((error-object? e) (error-object-message e))) (dynamic-wind (lambda () #f) (lambda () (bottom 3000)) (lambda () (set! unwound (+ unwound 1))))))',
      "(define (deep-guard n) (if (= n 0) (raise 'x) (+ 1 (guard (e ((symbol? e) (* 1000 n))) (deep-guard (- n 1))))))",
      '(define (wind n) (if (= n 0) 0 (dynamic-wind (lambda () #f) (lambda () (+ 1 (wind (- n 1)))) (lambda () (set! unwound (+ unwound 1))))))',
      "(define (escape n) (if (= n 0) (invoke-restart 'use 7) (+ 1 (escape (- n 1)))))",
      "(define (ask n) (if (= n 0) (raise-continuable 'more) (+ 1 (ask (- n 1)))))",
      '(define p (make-parameter 0))',
      '(define (pd n) (if (= n 0) (p) (parameterize ((p n)) (+ 0 (pd (- n 1))))))',
      "(display (let* ((a (length (down 3000))) (b (wound-guard)) (c unwound) (d (deep-guard 2000)) (e (wind 2000)) (f unwound) (g (restart-case (escape 3000) (use (v) (list 'restarted v)))) (h (with-exception-handler (lambda (e) 1000) (lambda () (ask 3000)))) (i (pd 2000)) (j (p))) (list default-mark a b c d e f g h i j)))",
      '(bottom 2000)',
      '(abort)',
      '(display (%runtime.%stack-mark))',
    ]);
    assert.equal(printed, '(16000 3000 bottom 1 3000 2000 2001 (restarted 7) 4000 1 0)error: bottom 0\n30');
  });
}

group('compiler / the compiler compiles itself');

await check('generated do loops preserve semantics without leaking gensym history into module bytes', () => {
  const interp = compiler();
  const source = `(display
    (let ((loop 99))
      (do ((i 0 (+ i 1)) (sum 0 (+ sum i)) (hold 7))
          ((= i 5) (list loop sum hold)))))
    (do () (#t (display "|empty")))`;
  const first = compile(interp, source);
  assert.equal(evaluate(interp, '(gensym)').error, null);
  const second = compile(interp, source);
  assert.deepEqual(second, first);
  assert.equal(runCompiled(first).output, '(99 10 7)|empty');
});

// The committed seed, assets/wasm/wdos-runtime.wasm and wdos-compiler.wasm, is
// what lib/compiler/ builds (TODO.md, E6): the reference evaluator running it
// writes the seed, and the seed, run in a session, writes itself again. A
// change to lib/compiler/ fails here until `npm run compiler` rebuilds it.
{
  const committed = seed(false);
  const sameBytes = (/** @type {Uint8Array} */ a, /** @type {Uint8Array} */ b) =>
    a.length === b.length && a.every((byte, i) => byte === b[i]);
  await check('the reference evaluator, running lib/compiler/, writes the committed seed', () => {
    const scratch = seed(true);
    assert.ok(sameBytes(scratch.runtime, committed.runtime), 'the runtime differs: run npm run compiler');
    assert.ok(sameBytes(scratch.compiler, committed.compiler), 'the compiler differs: run npm run compiler');
  });
  await check('the committed seed, compiling itself, writes itself again byte for byte', () => {
    const built = rebuild(committed);
    assert.ok(sameBytes(built.runtime, committed.runtime), 'the runtime differs');
    assert.ok(sameBytes(built.compiler, committed.compiler), 'the compiler differs');
  });
}

// The runtime's Unicode tables are generated (`tools/unicode-tables.mjs`), so
// they are checked as the atlas and the icons are: the committed text must be
// what the generator writes from this Node's Unicode data. A table that lags
// the engine would fold a script, or hold a digit or a space, one way in the
// compiled runtime and the other in the reference evaluator.
await check('the runtime\'s Unicode tables are what tools/unicode-tables.mjs writes', () => {
  const source = readFileSync(join(ROOT, 'lib', 'compiler', 'runtime.lisp'), 'utf8');
  assert.equal(
    replace(source, section()),
    source,
    'lib/compiler/runtime.lisp has stale Unicode tables: run node tools/unicode-tables.mjs',
  );
});

// In a session the compiler links in as a line of the runtime's own code, and
// a line's define sets the session's global of that name: a runtime procedure
// the compiler also defines would be replaced as the compiler links, and the
// session would break where whole programs still work.
await check('the runtime defines no name lib/compiler/ defines for itself', () => {
  const defined = (/** @type {string} */ file) =>
    new Set(
      [...readFileSync(join(ROOT, 'lib/compiler', file), 'utf8').matchAll(/^\(define \(?([^\s()]+)/gmu)].map((m) => m[1]),
    );
  const runtime = defined('runtime.lisp');
  const shared = ['compile.lisp', 'wasm.lisp', 'syntax-rules.lisp'].flatMap((file) =>
    [...defined(file)].filter((name) => runtime.has(name)),
  );
  assert.deepEqual(shared, []);
});

group('compiler / vendored suites');

/**
 * How many checks of each of cog-lisp's suites (tests/cog/) pass compiled, at
 * least, which a change may raise but must not lower. Raise a floor when the
 * compiled runtime reaches more; a floor below the reference evaluator's
 * count is a known gap (TODO.md, E10).
 *
 * A suite is loaded at the compiled REPL, `(load "tests/cog/x.lisp")`, as a
 * person would load it at the prompt and as the reference evaluator runs it:
 * each form is compiled by the session's compiler just before it runs, so a
 * macro an earlier form defines is there for a later one, and a test's
 * `eval` compiles when the test runs.
 *
 * Each suite must also run as many checks as it does in the reference
 * evaluator. A failure early in a group ends the group, so a suite that runs
 * fewer has checks hidden, not passed, and fails here.
 */
const SUITE_FLOORS = /** @type {Record<string, number>} */ ({
  format: 67,
  'format-lisp-expert': 36,
  'format-params-lisp-expert': 26,
  'format-parse-lisp-expert': 19,
  json: 33,
  'lists-r7rs-srfi1': 59,
  'lists-srfi1-more': 36,
  parameterize: 19,
  'phase-4-runtime': 43,
  'phase-7.7-conditions': 43,
  'phase-7.8-native-data': 45,
  'phase-9.2-numbers': 81,
  'phase-9.2-procedures': 69,
  'phase-9.3-derived-forms': 40,
  'phase-9.4-generalized-set': 66,
  pretty: 17,
  'strings-prefix': 13,
  'test-data': 23,
  'test-groundwork': 16,
});

/**
 * How many of a suite's checks the compiled runtime does not reach, exactly,
 * for a gap known and recorded in TODO.md. Empty since E10's documentation:
 * every check runs in both evaluators.
 */
const HIDDEN = /** @type {Record<string, number>} */ ({});

let suitePassed = 0;
let suiteTotal = 0;
let referencePassed = 0;
const seeded = seed(false);
/** @param {string} suite suite name @returns {string} its stable label, without running the reference first */
const suiteLabel = (suite) => `${suite}.lisp passes at least ${SUITE_FLOORS[suite] ?? 0} checks compiled, compared with the reference evaluator`;
// Start only the selected reference suites, still concurrently. A narrow
// filter must not run all suites or compile the self-hosted compiler first.
const references = new Map(suites('tests/cog')
  .filter((suite) => matchesCheck(`compiler / vendored suites / ${suiteLabel(suite)}`))
  .map((suite) => [suite, runSuiteInWorker(suite)]));
for (const suite of suites('tests/cog')) {
  await check(suiteLabel(suite), async () => {
    const reference = await references.get(suite);
    assert.ok(reference, 'the selected reference suite ran');
    // A session of its own, so no suite's definitions reach the next.
    const session = startSession(seeded.runtime);
    assert.equal(session.link(seeded.compiler), 0, `the compiler did not link: ${session.output()}`);
    session.type(`(load "tests/cog/${suite}.lisp")`);
    const output = session.output();
    const result = /== RESULT: (\d+)\/(\d+) checks passed ==/u.exec(output);
    assert.ok(result !== null, `it did not report: ${output.slice(-300)}`);
    const passed = Number(result[1]);
    const total = Number(result[2]);
    suitePassed += passed;
    suiteTotal += total;
    referencePassed += reference.passed;
    const hidden = HIDDEN[suite] ?? 0;
    assert.equal(
      total,
      reference.total - hidden,
      `it ran ${total} checks, where the reference runs ${reference.total}${hidden ? `, ${hidden} known hidden` : ''}`,
    );
    assert.ok(passed >= (SUITE_FLOORS[suite] ?? 0), `${passed} passed, fewer than ${SUITE_FLOORS[suite]}`);
  });
}
console.log(
  `  compiled, the suites pass ${suitePassed} of their ${suiteTotal} checks; the reference evaluator passes ${referencePassed}`,
);

group('compiler / the regex suite');

/**
 * How many checks wdos's regex suite runs: thirteen parts, and the runner that
 * loads them in order. A change may raise this; it must not lower it. The
 * compiled runtime runs every one of them, so a check that stops early fails
 * here rather than passing quietly.
 */
const REGEX_CHECKS = 884;

// tests/regex/ is wdos's own suite for lib/regex.lisp. The reference evaluator
// runs the runner through the suite harness; the compiled REPL loads the same
// file, as a person would at the prompt, and reports its checks as it goes.
// Each part requires the library itself, so the runner's require puts it in
// place once and the parts' own requires do nothing.
const regexReference = await runSuiteInWorker('regex-test', 'tests/regex');
await check(`tests/regex/regex-test.lisp passes all ${REGEX_CHECKS} checks in the reference evaluator`, () => {
  assert.equal(regexReference.stopped, null, `stopped: ${regexReference.stopped}`);
  assert.equal(`${regexReference.passed}/${regexReference.total}`, `${REGEX_CHECKS}/${REGEX_CHECKS}`);
});
await check(`tests/regex/regex-test.lisp passes all ${REGEX_CHECKS} checks compiled, as the reference evaluator does`, () => {
  const session = startSession(seeded.runtime);
  assert.equal(session.link(seeded.compiler), 0, `the compiler did not link: ${session.output()}`);
  session.type('(load "tests/regex/regex-test.lisp")');
  const output = session.output();
  const result = /== RESULT: (\d+)\/(\d+) checks passed ==/u.exec(output);
  assert.ok(result !== null, `it did not report: ${output.slice(-300)}`);
  const got = `${result[1]}/${result[2]}`;
  assert.equal(
    got,
    `${REGEX_CHECKS}/${REGEX_CHECKS}`,
    `compiled: ${got}, the reference: ${regexReference.passed}/${regexReference.total}`,
  );
});

group('compiler / a file read as it arrives');

/**
 * A session with one more file than the disk has: `/slow/<name>`, whose bytes
 * arrive in the pieces given, one piece a read, however much room the read
 * gave — as `/dev/net` answers a body a local model is still writing.
 *
 * @param {Record<string, (string | number[])[]>} files each name's pieces, as text or bytes
 * @returns {{ session: ReturnType<typeof startSession>, closed: string[], reads: () => number, shown: string[] }} the session, the slow files it closed, how many reads it made of them, and what the console showed as each read began
 */
function slowSession(files) {
  /** @type {string[]} */
  const closed = [];
  /** @type {string[]} */
  const shown = [];
  let reads = 0;
  /** @type {Map<number, { name: string, pieces: Uint8Array[] }>} */
  const open = new Map();
  let next = 1000;
  const session = startSession(seeded.runtime, (disk, memory) => (number, a, b, c) => {
    if (number === 8) {
      const raw = new Uint8Array(memory().buffer, a);
      const path = new TextDecoder().decode(raw.subarray(0, raw.indexOf(0)));
      const name = path.startsWith('/slow/') ? path.slice('/slow/'.length) : null;
      if (name !== null && files[name] !== undefined) {
        next += 1;
        open.set(next, {
          name,
          pieces: files[name].map((piece) => (typeof piece === 'string' ? new TextEncoder().encode(piece) : Uint8Array.from(piece))),
        });
        return next;
      }
    }
    const file = open.get(a);
    if (file !== undefined && number === 10) {
      reads += 1;
      shown.push(session.output());
      const piece = file.pieces.shift();
      if (piece === undefined) return 0;
      const count = Math.min(piece.length, c);
      new Uint8Array(memory().buffer, b, count).set(piece.subarray(0, count));
      if (count < piece.length) file.pieces.unshift(piece.subarray(count));
      return count;
    }
    if (file !== undefined && number === 9) {
      open.delete(a);
      closed.push(file.name);
      return 0;
    }
    return disk(number, a, b, c);
  });
  assert.equal(session.link(seeded.compiler), 0, `the compiler did not link: ${session.output()}`);
  return { session, closed, reads: () => reads, shown };
}

/** The pieces of a reply as a model sends it: short, a line across two, a character across two. */
const TOKENS = ['Hel', 'lo, wor', 'ld\nsecond', ' line\n', [0xc3], [0xa9, ...new TextEncoder().encode(' done')]];

await check('read-string answers each piece as it arrives, rather than waiting to fill', () => {
  const { session, closed } = slowSession({ tokens: TOKENS });
  session.type(
    '(write (call-with-input-file "/slow/tokens" (lambda (p) (let loop ((s (read-string 4096 p)) (acc (quote ()))) (if (eof-object? s) (reverse acc) (loop (read-string 4096 p) (cons s acc)))))))',
  );
  assert.match(
    session.output(),
    /\("Hel" "lo, wor" "ld\\nsecond" " line\\n" "é done"\)/u,
    'each read the file answered short is a string of its own, and a character cut between two reads is whole',
  );
  assert.deepEqual(closed, ['tokens'], 'the file is closed once it is read');
});

await check('what a program wrote is shown before a read that may wait', () => {
  const { session, shown } = slowSession({ tokens: TOKENS });
  session.type(
    '(call-with-input-file "/slow/tokens" (lambda (p) (let loop ((s (read-string 4096 p))) (if (eof-object? s) #t (begin (write-string s) (loop (read-string 4096 p)))))))',
  );
  assert.match(session.output(), /Hello, world\nsecond line\né done/u, 'the whole reply, in the end');
  assert.ok(
    shown[2]?.endsWith('Hello, wor'),
    `the pieces written are on the console as the third read begins: ${JSON.stringify(shown[2]?.slice(-40))}`,
  );
});

await check('read-line reads on across pieces to the end of the line', () => {
  const { session } = slowSession({ tokens: TOKENS });
  session.type(
    '(write (call-with-input-file "/slow/tokens" (lambda (p) (let loop ((l (read-line p)) (acc (quote ()))) (if (eof-object? l) (reverse acc) (loop (read-line p) (cons l acc)))))))',
  );
  assert.match(session.output(), /\("Hello, world" "second line" "é done"\)/u);
});

await check('read and read-char take a datum across pieces', () => {
  const { session } = slowSession({ forms: ['(define (dou', 'ble x) (* 2 x', '))', ' 21'] });
  session.type('(write (call-with-input-file "/slow/forms" (lambda (p) (list (read p) (read p)))))');
  assert.match(session.output(), /\(\(define \(double x\) \(\* 2 x\)\) 21\)/u);
});

await check('a file left before its end is closed, so its request stops', () => {
  const { session, closed, reads } = slowSession({ endless: ['first\n', 'second\n', 'third\n'] });
  session.type('(write (call-with-input-file "/slow/endless" read-line))');
  assert.match(session.output(), /"first"/u);
  assert.deepEqual(closed, ['endless'], 'call-with-input-file closes it as it returns');
  assert.equal(reads(), 1, 'having read only what the line needed');
  session.type('(define kept (open-input-file "/slow/endless")) (write (read-line kept)) (close-input-port kept)');
  assert.deepEqual(closed, ['endless', 'endless'], 'and close-input-port closes one opened by hand');
});

await check('a file on the disk still reads exactly k characters, across refills', () => {
  const session = startSession(seeded.runtime);
  assert.equal(session.link(seeded.compiler), 0);
  const text = readFileSync(join(ROOT, 'lib/compiler/runtime.lisp'), 'utf8');
  session.type(
    '(write (call-with-input-file "lib/compiler/runtime.lisp" (lambda (p) (let* ((a (read-string 40000 p)) (b (read-string 7 p))) (list (string-length a) b)))))',
  );
  const expected = [...text].slice(40000, 40007).join('');
  assert.ok(
    session.output().includes(`(40000 ${JSON.stringify(expected)})`),
    `40000 characters, then the 7 after them: ${session.output().slice(-200)}`,
  );
  const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
  const before = session.output().length;
  session.type(
    '(write (list (quote lines) (call-with-input-file "lib/compiler/runtime.lisp" (lambda (p) (let loop ((n 0)) (if (eof-object? (read-line p)) n (loop (+ n 1))))))))',
  );
  assert.ok(session.output().slice(before).includes(`(lines ${lines})`), `every line, ${lines}: ${session.output().slice(before, before + 200)}`);
});

group('compiler / a file read and written');

/**
 * A session with a two-way file, `/two/ctl`, as `/dev/net`'s ctl is: it takes
 * writes, refusing one that says `bad`, and reads `7`.
 *
 * @returns {{ session: ReturnType<typeof startSession>, writes: string[], flags: number[], closed: () => number }} the session and what the file saw
 */
function twoWaySession() {
  /** @type {string[]} */
  const writes = [];
  /** @type {number[]} */
  const flags = [];
  let closes = 0;
  /** @type {Map<number, number>} */
  const offsets = new Map();
  let next = 2000;
  const session = startSession(seeded.runtime, (disk, memory) => (number, a, b, c) => {
    if (number === 8) {
      const raw = new Uint8Array(memory().buffer, a);
      const path = new TextDecoder().decode(raw.subarray(0, raw.indexOf(0)));
      if (path === '/two/ctl') {
        flags.push(b);
        next += 1;
        offsets.set(next, 0);
        return next;
      }
      if (path.startsWith('/two/')) return -2;
    }
    const offset = offsets.get(a);
    if (offset !== undefined && number === 11) {
      const said = new TextDecoder().decode(new Uint8Array(memory().buffer, b, c));
      if (said.includes('bad')) return -7;
      writes.push(said);
      return c;
    }
    if (offset !== undefined && number === 10) {
      if (offset > 0) return 0;
      new Uint8Array(memory().buffer, b, 1).set([0x37]);
      offsets.set(a, 1);
      return 1;
    }
    if (offset !== undefined && number === 9) {
      offsets.delete(a);
      closes += 1;
      return 0;
    }
    return disk(number, a, b, c);
  });
  assert.equal(session.link(seeded.compiler), 0, `the compiler did not link: ${session.output()}`);
  return { session, writes, flags, closed: () => closes };
}

await check('open-input-output-file writes each call to the file at once, and reads it', () => {
  const { session, writes, flags, closed } = twoWaySession();
  session.type('(define p (open-input-output-file "/two/ctl"))');
  assert.deepEqual(flags, [3], 'the file is opened to read and write, neither made nor emptied');
  session.type('(write-string "url http://localhost:11434/api/generate\nrequest POST\n" p)');
  assert.deepEqual(writes, ['url http://localhost:11434/api/generate\nrequest POST\n'], 'one write-string is one write, sent before it returns');
  session.type('(display "header a: b" p) (newline p)');
  assert.deepEqual(writes.slice(1), ['header a: b', '\n'], 'and so is each display and newline');
  session.type('(write (read-line p))');
  assert.match(session.output(), /"7"/u, 'the same port reads the file');
  assert.equal(closed(), 0, 'and reading to its end leaves it open');
  session.type('(write-string "idle 5000" p)');
  assert.equal(writes.at(-1), 'idle 5000', 'so a write after the read still reaches it');
  session.type('(close-output-port p)');
  assert.equal(closed(), 1, 'close-output-port closes the one file');
});

await check('call-with-input-output-file closes its file, and a refused write is that call\'s error', () => {
  const { session, closed } = twoWaySession();
  session.type('(write (call-with-input-output-file "/two/ctl" (lambda (p) (write-string "url x" p) (read p))))');
  assert.match(session.output(), /7> $/u, 'proc reads what the file answers');
  assert.equal(closed(), 1, 'and the file is closed as it returns');
  session.type('(call-with-input-output-file "/two/ctl" (lambda (p) (write-string "bad\n" p)))');
  assert.match(session.output(), /write-string: refused: \/two\/ctl/u, 'a write the file refused names the call and the file');
  assert.equal(closed(), 2, 'and the file is closed as the error leaves');
});

await check('open-input-output-file needs a file that is there', () => {
  const { session } = twoWaySession();
  session.type('(open-input-output-file "/two/none")');
  assert.match(session.output(), /open-input-output-file: file not found: \/two\/none/u);
});

group('compiler / the net library');

/**
 * A session with a `/dev/net` made by hand: one connection, numbered 1,
 * whose files answer as the device's would, and a record of what was opened,
 * written and closed. `body` answers `bodyStatus` when it is not 0.
 *
 * @param {number} [bodyStatus] what opening body answers instead of a handle
 * @returns {{ session: ReturnType<typeof startSession>, opened: string[], closed: string[], written: Record<string, string> }} the session and what the files saw
 */
function netSession(bodyStatus = 0) {
  /** @type {string[]} */
  const opened = [];
  /** @type {string[]} */
  const closed = [];
  /** @type {Record<string, string>} */
  const written = {};
  /** @type {Record<string, string>} */
  const files = {
    clone: '1',
    body: 'answer\nmore\n',
    status: '201 Created',
    headers: 'content-type: text/plain\nx-a: 1\n',
  };
  /** @type {Map<number, { name: string, offset: number }>} */
  const handles = new Map();
  let next = 3000;
  const session = startSession(seeded.runtime, (disk, memory) => (number, a, b, c) => {
    if (number === 8) {
      const raw = new Uint8Array(memory().buffer, a);
      const path = new TextDecoder().decode(raw.subarray(0, raw.indexOf(0)));
      if (path.startsWith('/dev/net/')) {
        const name = path === '/dev/net/clone' ? 'clone' : path.replace('/dev/net/1/', '');
        opened.push(name);
        if (name === 'body' && bodyStatus !== 0) return bodyStatus;
        next += 1;
        handles.set(next, { name, offset: 0 });
        return next;
      }
    }
    const open = handles.get(a);
    if (open !== undefined && number === 11) {
      const key = open.name === 'clone' ? 'ctl' : open.name;
      written[key] = (written[key] ?? '') + new TextDecoder().decode(new Uint8Array(memory().buffer, b, c));
      return c;
    }
    if (open !== undefined && number === 10) {
      const data = new TextEncoder().encode(files[open.name] ?? '').subarray(open.offset);
      const count = Math.min(c, data.length);
      new Uint8Array(memory().buffer, b, count).set(data.subarray(0, count));
      open.offset += count;
      return count;
    }
    if (open !== undefined && number === 9) {
      handles.delete(a);
      closed.push(open.name);
      return 0;
    }
    return disk(number, a, b, c);
  });
  assert.equal(session.link(seeded.compiler), 0, `the compiler did not link: ${session.output()}`);
  session.type("(require 'net)");
  return { session, opened, closed, written };
}

await check('net-request writes ctl and postbody, opens body, and answers status, headers and the body', () => {
  const { session, opened, closed, written } = netSession();
  const before = session.output().length;
  session.type(
    '(define r (net-request "POST" "http://localhost:11434/api/generate" (list (cons "content-type" "application/json") (cons "x-trace" "a")) "{}"))',
  );
  assert.equal(
    written.ctl,
    'url http://localhost:11434/api/generate\nrequest POST\ntimeout 300000\nlimit 4194304\nheader content-type: application/json\nheader x-trace: a\n',
    'every ctl line, in one write, with five minutes for the head and the default body cap',
  );
  assert.equal(written.postbody, '{}', 'the body, through postbody');
  assert.deepEqual(opened, ['clone', 'postbody', 'body', 'status', 'headers'], 'in the order the device needs');
  assert.ok(closed.includes('clone'), 'ctl is closed once body holds the connection');
  assert.ok(!closed.includes('body'), 'and body stays open for the program');
  session.type(
    '(write (list (net-response? r) (net-response-status r) (net-response-headers r) (net-header r "Content-Type") (net-header r "x-none") (read-line (net-response-body r)) r (vector? r)))',
  );
  assert.ok(
    session.output().slice(before).includes('(#t 201 (("content-type" . "text/plain") ("x-a" . "1")) "text/plain" #f "answer" #<net-response> #f)'),
    `the response: ${session.output().slice(before)}`,
  );
  session.type('(close-port (net-response-body r))');
  assert.equal(closed.at(-1), 'body', 'closing the body ends the connection');
});

await check('a GET with no body writes no postbody', () => {
  const { session, opened, written } = netSession();
  session.type('(define r (net-request "GET" "https://example.com/"))');
  assert.equal(written.ctl, 'url https://example.com/\nrequest GET\ntimeout 300000\nlimit 4194304\n');
  assert.ok(!opened.includes('postbody'));
});

await check('net-timeout says how long the head may take, and is checked', () => {
  const { session, written } = netSession();
  session.type('(parameterize ((net-timeout 2500)) (net-request "GET" "https://example.com/"))');
  assert.equal(written.ctl, 'url https://example.com/\nrequest GET\ntimeout 2500\nlimit 4194304\n');
  session.type('(parameterize ((net-timeout 0)) (net-request "GET" "https://example.com/"))');
  assert.match(session.output(), /net-request: net-timeout must be a positive whole number of milliseconds/u);
});

await check('a request that got no answer says so, and its ctl is closed', () => {
  const busy = netSession(-8);
  busy.session.type('(net-request "GET" "http://localhost:9/")');
  assert.match(busy.session.output(), /net-request: no answer in time: http:\/\/localhost:9\//u);
  assert.deepEqual(busy.closed, ['clone'], 'the connection is let go');
  const failed = netSession(-7);
  failed.session.type('(net-request "GET" "http://localhost:9/")');
  assert.match(failed.session.output(), /net-request: the request failed: http:\/\/localhost:9\//u);
});

await check('a header that would break a ctl line is refused before anything is opened', () => {
  const { session, opened } = netSession();
  session.type('(net-request "GET" "https://example.com/" (list (cons "x-a" "one\\ntwo")))');
  assert.match(session.output(), /net-request: a header's value must be a string on one line/u);
  assert.deepEqual(opened, [], 'no connection was made');
});

group('compiler / documentation');

// lib/documentation.lisp documents every public built-in of either
// evaluator, and nothing else, and both answer the same documentation for
// it (TODO.md, E10, "Documentation"). Public is cog-lisp's sense: not a %
// name, not the macro expander's or the compiler's own (sr-, lc-, wasm-, and
// what lib/compiler/ defines, which a compiled session links), and not a
// built-in library's helper: cog-lisp's reference has a section for each of
// format's and json's public procedures, and the rest (format-parse,
// directive-at? and so on) are the library's own.
{
  const source = (/** @type {string} */ path) => readFileSync(join(ROOT, path), 'utf8');
  const defined = (/** @type {string} */ path) =>
    [...source(path).matchAll(/^\(define \(?([^\s()]+)/gmu)].map((m) => /** @type {string} */ (m[1]));
  const compilerOwn = new Set(['compile.lisp', 'wasm.lisp', 'syntax-rules.lisp'].flatMap((f) => defined(`lib/compiler/${f}`)));
  const entries = readAll(source('lib/documentation.lisp'))
    .map((form) => /** @type {any} */ (form).car.name)
    .filter((name) => name !== 'categories');
  const documented = new Set(entries);
  // Optional modules belong in documentation parity, not in boot/device setup.
  const optional = ['lib/audio-synth.lisp', 'lib/sfx.lisp', 'lib/pretty.lisp', 'lib/console-ui.lisp', 'lib/xml.lisp', 'lib/raster.lisp', 'lib/svg.lisp', 'lib/tiled.lisp', 'lib/clipboard.lisp', 'lib/toast.lisp', 'lib/editor-file.lisp'];
  // These new lazy /bin declarations are source, not runtime boot bindings.
  // Load their real declarations on both sides; never hide documented names.
  const programs=[PROGRAMS['view.lisp'],PROGRAMS['more.lisp']].map(s=>/** @type {string} */ (s));
  const uiFiles = readdirSync(join(ROOT, 'lib/console-ui')).filter((name) => name.endsWith('.lisp')).sort()
    .map((name) => `lib/console-ui/${name}`);
  /** The built-in libraries' definitions the reference has no section for: their helpers. */
  const helpers = new Set([...defined('lib/format.lisp'), ...defined('lib/json.lisp')].filter((name) => !documented.has(name)));
  // console-ui has unexported ui-* implementation helpers without docstrings.
  // Do not use authority membership to hide a newly documented public procedure:
  // every docstring-bearing declaration still participates in the missing check.
  for (const path of uiFiles) for (const form of readAll(source(path))) {
    if (form instanceof Pair && /** @type {any} */ (form.car).name === 'define' &&
        form.cdr instanceof Pair && form.cdr.car instanceof Pair &&
        form.cdr.cdr instanceof Pair && !(form.cdr.cdr.car instanceof MString))
      helpers.add(/** @type {any} */ (form.cdr.car.car).name);
  }
  // Internal dynamic loop-ownership parameter, not an exported UI operation.
  helpers.add('ui-current-application');
  // A required library's names are bound again as library:name in the
  // reference evaluator, and a record type's name is <name>: neither is public.
  const libraryAliases=[...new Set([...optional,...uiFiles].flatMap(path=>
    [...source(path).matchAll(/^\(library\s+([^\s()]+)/gmu)].map(match=>`${match[1]}:`)))];
  const isPublic = (/** @type {string} */ name) =>
    !libraryAliases.some(prefix=>name.startsWith(prefix)) && !/^<.+>$/u.test(name) &&
    !name.startsWith('%') && !name.includes('.') && !/^(sr|lc|wasm)-/u.test(name) && !compilerOwn.has(name) && !helpers.has(name);

  // With the machine's directory procedures, as the prompt adds them
  // (src/cog/kernel.js); nothing here calls one, so no files are needed.
  const interp = createCog({
    readFile: (path) => source(path),
    libRoot: 'lib',
    extend: (cog) => installSystem(cog, /** @type {any} */ ({})),
  });
  for (const path of optional) interp.loadFile(path, false, false, null);
  for (const program of programs) evaluate(interp,program);
  /** @type {Set<string>} */
  const referenceNames = new Set(interp.specials.keys());
  for (const [symbol, cell] of interp.globals) if (cell.bound || cell.macro !== null) referenceNames.add(symbol.name);
  /** @type {Set<string>} */
  const compiledNames = new Set([
    ...defined('lib/compiler/runtime.lisp'),
    ...defined('lib/format.lisp'),
    ...defined('lib/json.lisp'),
    ...defined('lib/color.lisp'),
    ...defined('lib/binary.lisp'),
    ...defined('lib/audio.lisp'),
    ...defined('lib/random.lisp'),
    ...defined('lib/utf8.lisp'),
    ...defined('lib/audio-synth.lisp'),
    ...defined('lib/sfx.lisp'),
    ...defined('lib/pretty.lisp'),
    ...defined('lib/xml.lisp'),
    ...defined('lib/raster.lisp'),
    ...defined('lib/svg.lisp'),
    ...defined('lib/tiled.lisp'),
    ...defined('lib/clipboard.lisp'),
    ...defined('lib/toast.lisp'),
    ...defined('lib/editor-file.lisp'),
    ...programs.flatMap(s=>[...s.matchAll(/^\(define(?:-syntax|-macro)? \(?([^\s()]+)/gmu)].map(m=>/** @type {string} */ (m[1]))),
    ...uiFiles.flatMap(defined),
    ...defined('lib/console-event.lisp'),
    ...defined('lib/input-event.lisp'),
    ...defined('lib/prompt.lisp'),
    ...defined('lib/display.lisp'),
    ...[...source('lib/compiler/compile.lisp').matchAll(/^\(%special '([^\s()]+)/gmu)].map((m) => /** @type {string} */ (m[1])),
  ]);
  const reference = new Set([...referenceNames].filter(isPublic));
  const compiled = new Set([...compiledNames].filter(isPublic));

  /**
   * The public names one evaluator binds and the other does not, each with
   * why. Each side's own evaluator documents them; the pace fails when the
   * list is not exactly this, so a new gap is named here or closed.
   */
  const ONE_SIDED = /** @type {Record<string, string>} */ ({
    // The compiled runtime's images and its compiler in the session: the
    // reference evaluator has neither.
    'compile-file': 'compiled',
    'compile-file-pathname': 'compiled',
    save: 'compiled',
    restore: 'compiled',
  });

  await check('every public name either evaluator binds has an entry in lib/documentation.lisp', () => {
    const missing = [...new Set([...reference, ...compiled])].filter((name) => !documented.has(name)).sort();
    assert.deepEqual(missing, []);
  });
  await check('every entry in lib/documentation.lisp names something an evaluator binds', () => {
    const stale = entries.filter((name) => !referenceNames.has(name) && !compiledNames.has(name));
    assert.deepEqual(stale, []);
  });
  await check('the names only one evaluator binds are the ones recorded, and why', () => {
    /** @type {Record<string, string>} */
    const found = {};
    for (const name of reference) if (!compiled.has(name)) found[name] = 'reference';
    for (const name of compiled) if (!reference.has(name)) found[name] = 'compiled';
    assert.deepEqual(found, ONE_SIDED);
  });
  await check('documentation and documentation-category answer the same in both evaluators, for every entry', () => {
    const names = [...documented];
    const quoted = names.map((name) => `|${name.replaceAll('|', '\\|')}|`).join(' ');
    // The reference evaluator's answers, as the compiled REPL writes them.
    /** @type {Map<string, [string | false, string | false]>} */
    const answers = new Map();
    for (const name of names) {
      const doc = evaluate(interp, `(list (documentation '|${name}|) (documentation-category '|${name}|))`);
      assert.equal(doc.error, null, `${name}: ${doc.error}`);
      const [text, category] = /** @type {any[]} */ (listItemsOf(doc.value));
      answers.set(name, [text instanceof MString ? text.text : false, category instanceof MString ? category.text : false]);
    }
    const session = startSession(seeded.runtime);
    assert.equal(session.link(seeded.compiler), 0, `the compiler did not link: ${session.output()}`);
    for (const path of optional) session.type(`(load "${path}")`);
    for (const program of programs) session.type(`(begin ${program})`);
    const before = session.output().length;
    session.type(
      `(for-each (lambda (n) (write (list (documentation n) (documentation-category n))) (newline)) '(${quoted}))`,
    );
    const written = readAll(session.output().slice(before).replace(/> $/u, ''));
    assert.equal(written.length, names.length, 'one answer for each entry');
    names.forEach((name, i) => {
      const [text, category] = /** @type {any[]} */ (listItemsOf(written[i]));
      const mine = [text instanceof MString ? text.text : false, category instanceof MString ? category.text : false];
      const side = ONE_SIDED[name];
      const theirs = /** @type {[string | false, string | false]} */ (answers.get(name));
      if (side === 'compiled') {
        assert.notEqual(mine[0], false, `${name}: compiled, it is documented`);
        assert.deepEqual(theirs, [false, false], `${name}: the reference does not bind it`);
      } else if (side === 'reference') {
        assert.notEqual(theirs[0], false, `${name}: the reference documents it`);
        assert.deepEqual(mine, [false, false], `${name}: compiled, it is not bound`);
      } else {
        assert.notEqual(theirs[0], false, `${name}: documented`);
        assert.deepEqual(mine, theirs, `${name}: the same in both`);
      }
    });
  });
}

/**
 * A list's items.
 *
 * @param {unknown} list a proper list
 * @returns {unknown[]} its items
 */
function listItemsOf(list) {
  const out = [];
  for (let p = /** @type {any} */ (list); p !== null && typeof p === 'object' && 'car' in p; p = p.cdr) out.push(p.car);
  return out;
}

report();
