/**
 * Lisp compiler paces: a program compiled to WASM, against the evaluator.
 *
 * `src/lisp/compile.js` reads a program and writes a `wasm32` module. These
 * checks compile a program, instantiate the module against a recording
 * `env.syscall`, and compare the value `run_bits` answers with the value the
 * JavaScript evaluator answers for the same source — so the compiler's claim is
 * measured against the interpreter, form for form, not against a hand-written
 * expectation.
 *
 * Run by `npm run paces`, after the Lisp checks.
 */

import assert from 'node:assert/strict';

import { PRIMITIVE_VALUES, compileProgram, valueOfBits } from '../src/lisp/compile.js';
import { createBaseEnv, createCtx, evaluate } from '../src/lisp/evaluator.js';
import { read } from '../src/lisp/reader.js';
import { LChar, LispError, displayText, equal, repr } from '../src/lisp/values.js';
import { ABI_VERSION, SYSCALL, VALUE_TEXT_LIMIT } from '../src/os/abi.js';
import { check, group, report } from './paces-fixtures.mjs';

/** The three non-numbers, as the compiler holds them. */
const FALSE_BITS = 0x7ff9_0000_0000_0000n;
const TRUE_BITS = 0x7ff9_0000_0000_0001n;
const EMPTY_BITS = 0x7ff9_0000_0000_0002n;

/** The two tags a pointer travels under. */
const STRING_TAG = 0x7ffa_0000_0000_0000n;
const CONS_TAG = 0x7ffb_0000_0000_0000n;
const CHAR_TAG = 0x7ffc_0000_0000_0000n;
const EMPTY_TAG = 0x7ffd_0000_0000_0000n;
const TAG_MASK = 0xffff_0000_0000_0000n;
const ADDRESS_MASK = 0xffff_ffffn;

const VIEW = new DataView(new ArrayBuffer(8));

/**
 * The value a program answered, read from the bits it left, through the reader
 * the host uses: a string, a list or a procedure is a pointer into the module's
 * memory, so the memory goes with it.
 *
 * @param {bigint} bits the 64 bits `run_bits` answered
 * @param {WebAssembly.Memory} memory the module's memory
 * @returns {import('../src/lisp/values.js').LispValue} the value
 */
function decode(bits, memory) {
  return valueOfBits(bits, memory);
}

/**
 * Compile a program and run it, recording every syscall it makes and the bytes
 * it writes.
 *
 * @param {string} source the program
 * @returns {{ value: import('../src/lisp/values.js').LispValue, calls: number[], out: string, instance: WebAssembly.Instance }} what it answered, what it asked, and what it printed
 */
function runCompiled(source) {
  const { bytes } = compileProgram(source);
  /** @type {number[]} */
  const calls = [];
  /** @type {string[]} */
  const written = [];
  /** @type {WebAssembly.Instance | undefined} */
  let instance;
  instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
    env: {
      /**
       * @param {number} number - the syscall number
       * @param {number} first - the first argument
       * @param {number} second - the second
       * @param {number} third - the third
       * @param {number} fourth - the fourth
       * @returns {number} the answer the fake host gives
       */
      syscall(number, first, second, third, fourth) {
        calls.push(number);
        // Syscall 1 is `write(ptr, len)`: keep the bytes, so a program's output
        // is compared with the evaluator's.
        if (number === SYSCALL.write && instance) {
          const memory = /** @type {WebAssembly.Memory} */ (instance.exports.memory);
          const length = Math.max(0, second);
          written.push(new TextDecoder().decode(new Uint8Array(memory.buffer, first, length)));
        }
        // Syscall 22 is `format_value(low, high, mode, at)`: the host writes a
        // value's text into the module's memory, as the real host does, so a
        // failure message reads as the evaluator's.
        if (number === SYSCALL.format_value && instance) {
          const memory = /** @type {WebAssembly.Memory} */ (instance.exports.memory);
          const bits = (BigInt(second >>> 0) << 32n) | BigInt(first >>> 0);
          const value = decode(bits, memory);
          const text = third === 1 ? repr(value) : displayText(value);
          const bytes = new TextEncoder().encode(text);
          const size = Math.min(bytes.length, VALUE_TEXT_LIMIT);
          new Uint8Array(memory.buffer, fourth, size).set(bytes.subarray(0, size));
          return size;
        }
        // Syscall 21 is `pow(at)`: the module puts the base at `at` and the
        // exponent at `at + 8`, and the host stops the answer at `at + 16`.
        if (number === SYSCALL.pow && instance) {
          const memory = /** @type {WebAssembly.Memory} */ (instance.exports.memory);
          const view = new DataView(memory.buffer);
          const base = view.getFloat64(first, true);
          const exponent = view.getFloat64(first + 8, true);
          view.setFloat64(first + 16, base ** exponent, true);
        }
        // Syscall 20 is `write_value(low, high, mode)`: the host reads the value
        // out of the module's memory and prints it the way the evaluator does,
        // the display form for mode 0 and the written form for mode 1.
        if (number === SYSCALL.write_value && instance) {
          const bits = (BigInt(second >>> 0) << 32n) | BigInt(first >>> 0);
          const memory = /** @type {WebAssembly.Memory} */ (instance.exports.memory);
          const value = decode(bits, memory);
          written.push(third === 1 ? repr(value) : displayText(value));
        }
        return 42;
      },
    },
  });
  const run = /** @type {(source: string) => bigint} */ (
    /** @type {unknown} */ (instance.exports.run_bits)
  );
  const memory = /** @type {WebAssembly.Memory} */ (instance.exports.memory);
  return { value: decode(run(source), memory), calls, out: written.join(''), instance };
}

/**
 * The value and the output the evaluator gives for the same source.
 *
 * @param {string} source the program
 * @returns {{ value: import('../src/lisp/values.js').LispValue, out: string[] }} the last form's value and the lines it printed
 */
function runInterpreted(source) {
  const env = createBaseEnv();
  const ctx = createCtx();
  /** @type {import('../src/lisp/values.js').LispValue} */
  let value = [];
  for (const form of read(source)) value = evaluate(form, env, ctx);
  return { value, out: ctx.out };
}

/**
 * A program both sides must agree on.
 *
 * @param {string} source the program
 * @returns {Promise<void>} resolves when the check is recorded
 */
function agree(source) {
  return check(source, () => {
    const compiled = runCompiled(source);
    const interpreted = runInterpreted(source);
    assert.ok(
      equal(compiled.value, interpreted.value),
      `compiled ${String(compiled.value)} and interpreted ${String(interpreted.value)} for ${source}`,
    );
    // The evaluator's output is a list of lines, and the console prints each
    // with a newline; a compiled program writes the bytes itself.
    const text = interpreted.out.map((line) => `${line}\n`).join('');
    assert.equal(
      compiled.out,
      text,
      `compiled printed ${JSON.stringify(compiled.out)} and interpreted ${JSON.stringify(text)} for ${source}`,
    );
  });
}

group('lisp compile');

await check('a compiled module imports one syscall and exports its memory', () => {
  const { bytes, functions, abi } = compileProgram('(define (double n) (* n 2)) (double 4)');
  const module = new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(module), [{ module: 'env', name: 'syscall', kind: 'function' }]);
  assert.deepEqual(
    WebAssembly.Module.exports(module).map((entry) => entry.name).sort(),
    ['abi_version', 'memory', 'run', 'run_bits'],
  );
  assert.deepEqual(functions, ['double']);
  assert.equal(abi, ABI_VERSION);
  const instance = new WebAssembly.Instance(module, { env: { syscall: () => 0 } });
  assert.ok(instance.exports.memory instanceof WebAssembly.Memory);
  assert.equal(Number(/** @type {() => number} */ (instance.exports.abi_version)()), ABI_VERSION);
});

await check('the compiled value is the evaluator value', () => {
  assert.equal(runCompiled('(+ 1 2)').value, 3);
  assert.equal(runCompiled('(* 2 3 4)').value, 24);
  assert.equal(runCompiled('(- 10 3 2)').value, 5);
  assert.equal(runCompiled('(- 4)').value, -4);
  assert.equal(runCompiled('(/ 7 2)').value, 3.5);
  assert.equal(runCompiled('(/ 8 2)').value, 4);
  assert.equal(runCompiled('(quotient 7 2)').value, 3);
  assert.equal(runCompiled('(remainder 7 2)').value, 1);
  assert.equal(runCompiled('(modulo -7 2)').value, 1);
  assert.equal(runCompiled('(abs -3)').value, 3);
  assert.equal(runCompiled('(min 3 1 2)').value, 1);
  assert.equal(runCompiled('(max 3 1 2)').value, 3);
  assert.equal(runCompiled('(sqrt 16)').value, 4);
  assert.equal(runCompiled('(floor 2.7)').value, 2);
  assert.equal(runCompiled('(ceiling 2.1)').value, 3);
  assert.equal(runCompiled('(round 2.5)').value, 3);
  assert.equal(runCompiled('(begin 1 2 3)').value, 3);
});

await check('a false test is false and zero is not false', () => {
  assert.equal(runCompiled('(if 0 1 2)').value, 1);
  assert.equal(runCompiled('(if #f 1 2)').value, 2);
  assert.equal(runCompiled('(if #t 1 2)').value, 1);
  assert.equal(runCompiled('(if (quote ()) 1 2)').value, 1);
  assert.deepEqual(runCompiled('(if 1 1)').value, 1);
  assert.deepEqual(runCompiled('(if #f 1)').value, []);
  assert.equal(runCompiled('(and 1 #f 3)').value, false);
  assert.equal(runCompiled('(or #f 2)').value, 2);
  assert.equal(runCompiled('(or #f #f)').value, false);
  assert.deepEqual(runCompiled('(when #f 1)').value, []);
  assert.equal(runCompiled('(unless #f 7)').value, 7);
});

await check('a recursion terminates and computes', () => {
  assert.equal(runCompiled('(define (fact n) (if (= n 0) 1 (* n (fact (- n 1))))) (fact 10)').value, 3628800);
  assert.equal(
    runCompiled('(define (fib n) (if (< n 2) n (+ (fib (- n 1)) (fib (- n 2))))) (fib 15)').value,
    610,
  );
});

await check('a top-level value is visible to a procedure', () => {
  assert.equal(runCompiled('(define x 5) (define (add-x y) (+ x y)) (add-x 3)').value, 8);
  assert.equal(runCompiled('(define two (* 1 2)) two').value, 2);
});

await check('a syscall reaches the host, and answers its number', () => {
  const { value, calls } = runCompiled('(time-ms)');
  assert.deepEqual(calls, [2]);
  assert.equal(value, 42);
});

await check('the host reads a string and a list out of the module memory', () => {
  const { instance } = runCompiled('(list "ab" (list 1 2))');
  const run = /** @type {() => bigint} */ (instance.exports.run_bits);
  const memory = /** @type {WebAssembly.Memory} */ (instance.exports.memory);
  assert.deepEqual(valueOfBits(run(), memory), ['ab', [1, 2]]);
  // A number still reads without the memory, as it always did.
  assert.equal(valueOfBits(0x4008_0000_0000_0000n), 3);
});

group('lisp compile / agreement');

for (const source of [
  '(+ 1 2 3 4 5)',
  '(+ )',
  '(* )',
  '(/ 5)',
  '(/ 1 4)',
  '(remainder -7 2)',
  '(modulo 7 -2)',
  '(quotient -7 2)',
  '(even? 4)',
  '(even? 5)',
  '(odd? 5)',
  '(odd? 4)',
  '(zero? 0)',
  '(zero? 3)',
  '(not 0)',
  '(not #f)',
  '(= 2 2 2)',
  '(= 2 3)',
  '(< 1 2 3)',
  '(> 3 2 1)',
  '(<= 1 1 2)',
  '(>= 3 3)',
  '(< 1 2 1)',
  '(< 1)',
  '(let ((a 2) (b 3)) (+ a b))',
  '(let ((a 1) (b 2)) (- a b))',
  '(let ((a 10) (b 3) (c 2)) (/ a b c))',
  '(let ((a 2)) (let ((a 3) (b a)) (+ a b)))',
  '(let* ((a 2) (b (* a 3))) b)',
  '(let ((a 1)) (begin (+ a 1) (* a 10)))',
  '(cond (#f 1) (else 2))',
  '(cond (#f 1))',
  '(cond ((+ 1 2)))',
  '(cond ((= 1 2) 3) ((= 2 2) 4) (else 5))',
  '(and)',
  '(or)',
  '(and 1 2 3)',
  '(and (+ 1 1) (* 2 3))',
  '(or #f #f 5)',
  '(when #t (+ 1 2))',
  '(when (> 3 2) (* 2 5))',
  '(unless (< 3 2) 9)',
  '(if (< 1 2) (if (> 3 2) 10 20) 30)',
  '(define (square n) (* n n)) (square 12)',
  '(define (sum-to n) (if (= n 0) 0 (+ n (sum-to (- n 1))))) (sum-to 100)',
  '(define (count-down n) (when (> n 0) (count-down 0))) (count-down 5)',
  '(define (choose n) (cond ((< n 0) 0) ((= n 0) 1) (else n))) (choose -3)',
  '(define (clamp n) (min 10 (max 0 n))) (clamp 42)',
  '(define (halve n) (/ n 2)) (halve 9)',
  '(let ((i 0)) (set! i (+ i 1)) i)',
  '(let ((x 1)) (set! x (* x 10)) (+ x 1))',
  '(let ((i 0)) (begin (set! i 5) i))',
  '(let ((i 0)) (set! i 1) (set! i (+ i 1)) i)',
  '(define (bump x) (set! x (+ x 1)) x) (bump 2)',
  '(let loop ((i 0)) i)',
  '(let loop ((i 0) (acc 1)) (if (= i 5) acc (loop (+ i 1) (* acc 2))))',
  '(let loop ((i 0) (sum 0)) (if (> i 4) sum (loop (+ i 1) (+ sum i))))',
  '(let loop ((i 0)) (when (< i 3) (loop (+ i 1))))',
  '(do ((i 0 (+ i 1))) ((= i 3) i))',
  '(do ((i 0 (+ i 1))) ((= i 3)))',
  '(do ((i 0 (+ i 1)) (sum 0 (+ sum i))) ((= i 5) sum))',
  '(do ((i 0 (+ i 1))) ((= i 3) i) (+ i 100))',
  '(let ((n 3)) (do ((i 0 (+ i 1)) (acc 1 (* acc 2))) ((= i n) acc)))',
  '(do ((i 0 (+ i 1))) ((= i 3) i) (set! i (+ i 0)))',
  '"hello"',
  '""',
  '(string-length "hello")',
  '(string-length "")',
  '(string-length "caf\u00e9")',
  '(string-append "a" "b" "c")',
  '(string-append)',
  '(string-append "one")',
  '(string-append "a" "")',
  '(substring "hello" 1 3)',
  '(substring "hello" 2)',
  '(substring "hello" 0 0)',
  '(substring "hello" 0 5)',
  '(substring "caf\u00e9" 3 4)',
  '(string=? "abc" "abc")',
  '(string=? "abc" "abd")',
  '(string=? "ab" "abc")',
  '(string? "abc")',
  '(string? 3)',
  '(string? (quote ()))',
  '(cons 1 (quote ()))',
  '(cons 1 (list 2))',
  '(car (cons 1 (list 2)))',
  '(cdr (cons 1 (list 2)))',
  '(list 1 2 3)',
  '(list)',
  '(car (list 4 5))',
  '(cdr (list 4 5))',
  '(null? (quote ()))',
  '(null? (list 1))',
  '(pair? (list 1))',
  '(pair? (quote ()))',
  '(list? (list 1 2))',
  '(list? (quote ()))',
  '(list? 3)',
  '(length (list 1 2 3))',
  '(length (quote ()))',
  '(append (list 1 2) (list 3))',
  '(append (quote ()) (list 1))',
  '(append (list 1) (quote ()))',
  '(append (list 1) (list 2) (list 3 4))',
  '(reverse (list 1 2 3))',
  '(reverse (quote ()))',
  '(list-ref (list 10 20 30) 1)',
  '(list-ref (list 10 20 30) 0)',
  '(quote (1 2 3))',
  '(quote ())',
  '(quote (1 (2 3) 4))',
  '(quote ("a" "b"))',
  '(car (quote (1 2)))',
  '(length (quote (1 2 3)))',
  '(define (count l) (if (null? l) 0 (+ 1 (count (cdr l))))) (count (list 1 2 3 4))',
  '(define (sum l) (if (null? l) 0 (+ (car l) (sum (cdr l))))) (sum (list 1 2 3 4))',
  '(define (repeat s n) (if (= n 0) "" (string-append s (repeat s (- n 1))))) (repeat "ab" 3)',
  '(let loop ((i 0) (acc (quote ()))) (if (= i 3) acc (loop (+ i 1) (cons i acc))))',
  '(let loop ((i 0) (acc "")) (if (= i 3) acc (loop (+ i 1) (string-append acc "x"))))',
  '(define (build n) (if (= n 0) (quote ()) (cons n (build (- n 1))))) (reverse (build 4))',
  '(display "hello")',
  '(display "")',
  '(display (string-append "a" "b"))',
  '(display (substring "hello" 1 3))',
  '(display "a\nb")',
  '(display 1)',
  '(display -3)',
  '(display 3.5)',
  '(display 0.1)',
  '(display 1e21)',
  '(display 1e-7)',
  '(display (/ 1 3))',
  '(display (/ 7 2))',
  '(display (+ 1 2))',
  '(display (* 1.5 2))',
  '(display (- 0 0.5))',
  '(display #t)',
  '(display #f)',
  '(display (quote ()))',
  '(display (list 1 2 3))',
  '(display (quote (1 2 3)))',
  '(display (list "a" "b"))',
  '(display (list 1 (list 2 3)))',
  '(display (list (list)))',
  '(display (list #t #f (quote ())))',
  '(display (list 1.5 "x"))',
  '(display (cons 1 (list 2)))',
  '(display (append (list 1) (list 2)))',
  '(display (reverse (list 1 2 3)))',
  '(display (list (string-append "a" "b")))',
  '(display (list (substring "hello" 1 3) 7))',
  '(echo (list 1 2))',
  '(write "a")',
  '(write 1)',
  '(write 1.5)',
  '(write #t)',
  '(write (quote ()))',
  '(write (list 1 "x"))',
  '(write (list 1 (list 2 3)))',
  '(write "a\\"b")',
  '(write "a\\\\b")',
  '(write "a\\nb")',
  '(newline)',
  '(begin (display "a") (newline) (display "b"))',
  '(begin (write "a") (write "b"))',
  '(begin (newline) (newline))',
  '(begin (write (list 1 2)) (newline) (display "done"))',
  '(define (show x) (write x) (newline)) (show 5)',
  '(let loop ((i 0)) (if (< i 3) (begin (write i) (loop (+ i 1))) (quote ())))',
  '(define (show x) (display x)) (for-each show (list 1 2 3))',
  '(define (show x) (display x)) (for-each show (quote ()))',
  '(define (show x) (write x)) (for-each show (list "a" 1))',
  '(define (show x) (write x)) (for-each show (list (list 1 2) (list 3)))',
  '(define (show x) (display x)) (for-each show (append (list 1) (list 2)))',
  '(define (show x) (display x)) (for-each show (list "ab" "cd"))',
  '(define (show x) x) (for-each show (list 1 2))',
  '(define (show x) (display x)) (for-each show (list 1 2)) (display "done")',
  '(define (bump x) (+ x 1)) (define (show x) (display (bump x))) (for-each show (list 1 2))',
  '(for-each display (list 1 2 3))',
  '(for-each write (list "a" 1))',
  '(for-each display (list 1 2)) (display "done")',
  '(for-each (lambda (x) (display x)) (list 1 2 3))',
  '(for-each (lambda (x) (display (* x 2))) (list 1 2))',
  '(for-each (lambda (x) (display (+ x 1))) (list 1 2))',
  '(for-each (lambda (x) (write x)) (list "q"))',
  '(for-each (lambda (x) (display x)) (quote ()))',
  '(for-each length (list (list 1 2) (list 3)))',
  '(for-each car (list (list 1 2) (list 3 4)))',
  '(map (lambda (x) (* x 2)) (list 1 2 3))',
  '(display (map (lambda (x) (* x 2)) (list 1 2 3)))',
  '(map (lambda (x) (+ x 1)) (quote ()))',
  '(map (lambda (x) (string-append x "!")) (list "a" "b"))',
  '(define (double x) (* x 2)) (map double (list 1 2))',
  '(map car (list (list 1 2) (list 3 4)))',
  '(length (map (lambda (x) x) (list 1 2 3)))',
  '(reverse (map (lambda (x) x) (list 1 2)))',
  '(for-each display (map (lambda (x) (* x x)) (list 1 2 3)))',
  '(filter (lambda (x) (> x 1)) (list 1 2 3))',
  '(display (filter (lambda (x) (> x 1)) (list 1 2 3)))',
  '(filter (lambda (x) #t) (list 1 2))',
  '(filter (lambda (x) #f) (list 1 2))',
  '(filter (lambda (x) (> x 1)) (quote ()))',
  '(filter string? (list "a" 1 "b"))',
  '(define (big x) (> x 1)) (filter big (list 1 2 3))',
  '(map (lambda (x) (filter (lambda (y) (> y 0)) x)) (list (list 1 -2) (list 3)))',
  '(append (map (lambda (x) x) (list 1)) (list 2))',
  '(define x 5) x',
  '(define x 1) (set! x 2) x',
  '(define x 1) (set! x 2)',
  '(define x 1) (set! x (+ x 1)) (set! x (+ x 1)) x',
  '(define x (+ 1 2)) (set! x (* x 2)) x',
  '(define x "a") (set! x "b") x',
  '(define x (list 1 2)) (set! x (cons 0 x)) x',
  '(define x 1) (define y x) (set! x 5) y',
  '(define n 0) (define (bump) (set! n (+ n 1))) (bump) (bump) n',
  '(define n 0) (define (bump x) (set! n (+ n x))) (for-each bump (list 1 2 3)) n',
  '(define total 0) (for-each (lambda (x) (set! total (+ total x))) (list 1 2 3)) total',
  '(define x 1) (display x) (set! x 2) (display x)',
  '(expt 2 10)',
  '(expt 2 0)',
  '(expt 0 0)',
  '(expt 2 -2)',
  '(expt -2 3)',
  '(expt 2.0 3)',
  '(expt 1.1 100)',
  '(expt 4 0.5)',
  '(expt 2 63)',
  '(expt 10 -1)',
  '(expt (expt 2 3) 2)',
  '(display (expt 2 10))',
  '(define (square x) (expt x 2)) (square 7)',
  '(map (lambda (x) (expt 2 x)) (list 1 2 3))',
  '(define (build n) (if (= n 0) (quote ()) (cons n (build (- n 1))))) (display (build 3))',
  '(let loop ((i 0) (acc (quote ()))) (if (= i 3) (display acc) (loop (+ i 1) (cons i acc))))',
  '(echo 42)',
  '(echo (/ 7 2))',
  '(define (fact n) (if (= n 0) 1 (* n (fact (- n 1))))) (display (fact 10))',
  '(let loop ((i 0)) (when (< i 3) (display i) (loop (+ i 1))))',
  '(echo "hello")',
  '(echo (string-append "a" "b"))',
  '(begin (display "a") (display "b"))',
  '(do ((i 0 (+ i 1))) ((= i 3)) (display "x"))',
  '(define (say s) (display s)) (say "hi")',
  '(let ((s (string-append "x" "y"))) (echo s) s)',
  '(guard (e (#t "caught")) (car (quote ())))',
  '(guard (e (#t (error-object-message e))) (car (quote ())))',
  '(guard (e (#t (error-object-message e))) (cdr (quote ())))',
  '(guard (e (#t (error-object-message e))) (error "boom"))',
  '(guard (e (#t "caught")) (+ 1 2))',
  '(guard (e (else 1)) 2)',
  '(guard (e (#t "caught")) (car 5))',
  '(guard (e (#t (error-object-message e))) (car (list 1 2)))',
  '(define (safe x) (guard (e (#t "bad")) (car x))) (safe (list 1 2))',
  '(define (safe2 x) (guard (e (#t "bad")) (car x))) (safe2 5)',
  '(guard (e (#t "outer")) (guard (e (#t "inner")) (car (list))))',
  '(guard (e (#t "outer")) (guard (e (#t (car (list)))) (car (list))))',
  '(guard (e (#t "caught")) (let loop ((i 0)) (if (= i 3) (car (list)) (loop (+ i 1)))))',
  '(guard (e (#t "caught")) (do ((i 0 (+ i 1))) ((= i 3)) (car (list))))',
  '(define (f) (car (quote ()))) (guard (e (#t "caught")) (f))',
  '(guard (e (#t "caught")) (map car (list (list 1) (quote ()))))',
  '(guard (e (#t "caught")) (for-each car (list (quote ()))))',
  '(display (guard (e (#t "caught")) (car (quote ()))))',
  '(guard (e ((> 1 2) "no") (else "yes")) (car (quote ())))',
  '(guard (e (#t "caught")) (guard (e (#t "inner")) (+ 1 2)))',
  '(guard (e (#t "caught")) (list-ref (list 1 2) 5))',
  '(guard (e (#t "caught")) (list-ref (quote ()) 0))',
  '(guard (e (#t "caught")) (list-ref (list 1) 1))',
  '(guard (e (#t "caught")) (list-ref (list 1 2) 1))',
  '(define (safe3 x) (guard (e (#t "bad")) (list-ref x 3))) (safe3 (list 1 2))',
  '`(1 2 3)',
  '`(1 ,(+ 1 1) 3)',
  '`(1 ,@(list 2 3) 4)',
  '`(,@(list 1 2))',
  '`(1 ,@(quote ()) 2)',
  '`(1 (2 ,(+ 1 2)))',
  '`(1 ,(list 2 3))',
  '`(,@(list 1 2) ,@(list 3 4))',
  '`(1 ,@(list 2) (3 ,(+ 1 3)))',
  '`(1 ,(string-append "a" "b"))',
  '`(1 ,@(map (lambda (x) (* x 2)) (list 1 2)))',
  '(guard (e (#t "caught")) `(1 ,@5))',
  '(define (fill x) `(1 ,x)) (fill 5)',
  '(define (fill x) `(1 ,@x)) (fill (list 2 3))',
  '(let ((x 2)) `(1 ,x ,(* x 2)))',
  '`(1 ,@(reverse (list 2 3)))',
  '`(1 ,@(append (list 2) (list 3)))',
  '`(1 ,@(filter (lambda (x) (> x 1)) (list 1 2 3)))',
  '`(1 ,@(quote (2 3)))',
  '`(1 ,@(cons 2 (list 3)))',
  '#\\a',
  '#\\space',
  '#\\newline',
  '(char? #\\a)',
  '(char? 1)',
  '(char? "a")',
  '(char? (quote ()))',
  '(eq? #\\a #\\a)',
  '(eq? #\\a #\\b)',
  '(eq? #\\a #\\A)',
  '(eq? #\\space #\\space)',
  '(eq? #\\newline #\\newline)',
  '(eq? 1 1)',
  '(eq? 1 2)',
  '(eq? 0 -0)',
  '(eq? #t #t)',
  '(eq? #f #f)',
  '(eq? #t #f)',
  '(eq? "a" "a")',
  '(eq? "a" "b")',
  '(eq? (list 1) (list 1))',
  '(define x (list 1)) (eq? x x)',
  '(display #\\a)',
  '(write #\\a)',
  '(write #\\space)',
  '(write #\\newline)',
  '(display (list #\\a #\\b))',
  '(write (list #\\a #\\b))',
  '(define (same? a b) (eq? a b)) (same? #\\a #\\a)',
  '(define (same? a b) (eq? a b)) (same? #\\a #\\b)',
  '(if (eq? #\\a #\\a) "yes" "no")',
  '(let ((c #\\a)) (eq? c #\\a))',
  '(eq? #\\a (quote ()))',
  '(eq? "a" (string-append "a" ""))',
  '(eq? (substring "abc" 0 2) "ab")',
  '(eq? (string-append "a" "b") (string-append "a" "b"))',
  '(eq? "abc" "ab")',
  '(eq? "" "")',
  '(eq? "a" 1)',
  '(eq? (list "a") "a")',
  '(define s "abc") (eq? s s)',
  '(eq? "caf\u00e9" (substring "caf\u00e9" 0 4))',
  '(eq? (quote ()) (quote ()))',
  '(eq? (list) (list))',
  '(eq? (quote ()) (list))',
  '(define x (quote ())) (eq? x x)',
  '(let ((x (quote ()))) (let ((y x)) (eq? x y)))',
  '(eq? (cdr (list 1)) (quote ()))',
  '(define x (list 1)) (eq? (cdr x) (cdr x))',
  '(eq? (if #f 1) (if #f 2))',
  '(define x (quote ())) (eq? (quote ()) x)',
  '(eq? (reverse (quote ())) (reverse (quote ())))',
  '(eq? (map (lambda (x) x) (quote ())) (quote ()))',
  '(eq? (append) (append))',
  '(eq? (filter (lambda (x) #t) (quote ())) (filter (lambda (x) #t) (quote ())))',
  '(char=? #\\a #\\a)',
  '(char=? #\\a #\\b)',
  '(char=? #\\space #\\space)',
  '(char=? #\\A #\\a)',
  '(define (same-char? a b) (char=? a b)) (same-char? #\\x #\\x)',
  '(char->integer #\\a)',
  '(char->integer #\\space)',
  '(char->integer #\\newline)',
  '(char->integer #\\A)',
  '(char->integer (string-ref "abc" 1))',
  '(integer->char 97)',
  '(integer->char 10)',
  '(integer->char 955)',
  '(integer->char 0)',
  '(char=? (integer->char 97) #\\a)',
  '(char->integer (integer->char 955))',
  '(string-ref "abc" 0)',
  '(string-ref "abc" 2)',
  '(char->integer (string-ref "caf\u00e9" 3))',
  '(guard (e (#t "caught")) (string-ref "abc" 3))',
  '(guard (e (#t "caught")) (string-ref "abc" -1))',
  '(guard (e (#t "caught")) (string-ref "" 0))',
  '(guard (e (#t "caught")) (string-ref "abc" 1.5))',
  '(guard (e (#t "caught")) (string-ref "abc" 4294967296))',
  '(guard (e (#t "caught")) (string-ref "abc" -4294967296))',
  '(guard (e (#t "caught")) (list-ref (list 1 2) 1.5))',
  '(guard (e (#t "caught")) (list-ref (list 1 2) 4294967296))',
  '(guard (e (#t "caught")) (list-ref (list 1 2) -1))',
  '(guard (e (#t "caught")) (integer->char 1.5))',
  '(guard (e (#t "caught")) (integer->char 1114111.5))',
  '(define (nth l n) (guard (e (#t "bad")) (list-ref l n))) (nth (list 1 2) 1.5)',
  '(display (guard (e (#t "bad")) (string-ref "abc" 2.5)))',
  '(guard (e (#t "caught")) (substring "hello" 1.5))',
  '(guard (e (#t "caught")) (substring "hello" 1.5 3))',
  '(guard (e (#t "caught")) (substring "hello" 0 2.5))',
  '(guard (e (#t "caught")) (substring "hello" 4294967296))',
  '(guard (e (#t "caught")) (substring "hello" 0 4294967296))',
  '(guard (e (#t "caught")) (substring "hello" -1))',
  '(guard (e (#t "caught")) (substring "hello" 1 -3))',
  '(display (guard (e (#t "bad")) (substring "hello" 2.5 4)))',
  '(define (head s n) (guard (e (#t "bad")) (substring s 0 n))) (head "hello" 2.5)',
  '(guard (e (#t "caught")) (substring "hello" 4 2))',
  '(guard (e (#t "caught")) (substring "hello" 3 1))',
  '(guard (e (#t "caught")) (substring "hello" 6))',
  '(guard (e (#t "caught")) (substring "h\u00e9llo" 4 1))',
  '(guard (e (#t "caught")) (substring "hello" 2 2))',
  '(display (guard (e (#t "bad")) (substring "hello" 4 2)))',
  '(define (mid s a b) (guard (e (#t "bad")) (substring s a b))) (mid "hello" 4 2)',
  '(guard (e (#t "caught")) (substring "hello" 0 6))',
  '(guard (e (#t "caught")) (substring "hello" 3 6))',
  '(guard (e (#t "caught")) (substring "hello" 5 6))',
  '(guard (e (#t "caught")) (substring "hello" 2 5000))',
  '(guard (e (#t "caught")) (substring "h\u00e9llo" 0 6))',
  '(guard (e (#t "caught")) (substring "" 0 1))',
  '(display (guard (e (#t "bad")) (substring "hello" 1 9)))',
  '(define (tail s b) (guard (e (#t "bad")) (substring s 0 b))) (tail "hello" 7)',
  '(guard (e (#t (error-object-message e))) (car 5))',
  '(guard (e (#t (error-object-message e))) (cdr "a"))',
  '(guard (e (#t (error-object-message e))) (cdr #\\a))',
  '(guard (e (#t (error-object-message e))) (list-ref (list 1) 5))',
  '(guard (e (#t (error-object-message e))) (list-ref (list 1 2) 1.5))',
  '(guard (e (#t (error-object-message e))) (list-ref (list 1 2) -1))',
  '(guard (e (#t (error-object-message e))) (string-ref "abc" 3))',
  '(guard (e (#t (error-object-message e))) (string-ref "abc" 1.5))',
  '(guard (e (#t (error-object-message e))) (integer->char -1))',
  '(guard (e (#t (error-object-message e))) (integer->char 1.5))',
  '(guard (e (#t (error-object-message e))) (substring "hello" 1.5 3))',
  '(guard (e (#t (error-object-message e))) (substring "hello" 0 2.5))',
  '(guard (e (#t (error-object-message e))) (substring "hello" 4 2))',
  '(guard (e (#t (error-object-message e))) (substring "hello" 0 6))',
  '(guard (e (#t (error-object-message e))) (substring "hello" 6))',
  '(display (guard (e (#t (error-object-message e))) (list-ref (list 1) 4)))',
  '(guard (e (#t (error-object-message e))) `(1 ,@5))',
  '(guard (e (#t (error-object-message e))) `(1 ,@"ab"))',
  '(guard (e (#t (error-object-message e))) (list-ref 5 0))',
  '(guard (e (#t (error-object-message e))) (list-ref "abc" 0))',
  '(guard (e (#t (error-object-message e))) (list-ref (list 1) "a"))',
  '(guard (e (#t (error-object-message e))) (list-ref (list 1) #t))',
  '(guard (e (#t (error-object-message e))) (list-ref (list 1) (quote ())))',
  '(guard (e (#t (error-object-message e))) (string-ref 5 0))',
  '(guard (e (#t (error-object-message e))) (string-ref "abc" "a"))',
  '(guard (e (#t (error-object-message e))) (substring 5 0))',
  '(guard (e (#t (error-object-message e))) (substring "hello" "a"))',
  '(guard (e (#t (error-object-message e))) (substring "hello" 0 "a"))',
  '(guard (e (#t (error-object-message e))) (substring 5 0 1))',
  '(display (guard (e (#t (error-object-message e))) (list-ref 5 0)))',
  '(guard (e (#t (error-object-message e))) (string-length 5))',
  '(guard (e (#t (error-object-message e))) (string-length #\\a))',
  '(guard (e (#t (error-object-message e))) (string-append "a" 5))',
  '(guard (e (#t (error-object-message e))) (string-append 5 "a"))',
  '(guard (e (#t (error-object-message e))) (string-append "a" (list 1)))',
  '(guard (e (#t (error-object-message e))) (string=? "a" 5))',
  '(guard (e (#t (error-object-message e))) (string=? 5 "a"))',
  '(define (size s) (guard (e (#t (error-object-message e))) (string-length s))) (size (quote ()))',
  '(guard (e (#t (error-object-message e))) (string 5))',
  '(guard (e (#t (error-object-message e))) (string #\\a 5))',
  '(guard (e (#t (error-object-message e))) (string #\\a "b"))',
  '(guard (e (#t (error-object-message e))) (string (quote ())))',
  '(define (one c) (guard (e (#t (error-object-message e))) (string c))) (one 5)',
  '(display (guard (e (#t (error-object-message e))) (string #\\a 5)))',
  '(guard (e (#t (error-object-message e))) (char->integer 5))',
  '(guard (e (#t (error-object-message e))) (char->integer "a"))',
  '(guard (e (#t (error-object-message e))) (char->integer (quote ())))',
  '(guard (e (#t (error-object-message e))) (char->integer #t))',
  '(define (code c) (guard (e (#t (error-object-message e))) (char->integer c))) (code 5)',
  '(display (guard (e (#t (error-object-message e))) (char->integer 5)))',
  '(guard (e (#t (error-object-message e))) (length 5))',
  '(guard (e (#t (error-object-message e))) (length "abc"))',
  '(guard (e (#t (error-object-message e))) (append (list 1) 5))',
  '(guard (e (#t (error-object-message e))) (append 5 (list 1)))',
  '(guard (e (#t (error-object-message e))) (reverse 5))',
  '(guard (e (#t (error-object-message e))) (map car 5))',
  '(guard (e (#t (error-object-message e))) (filter car 5))',
  '(guard (e (#t (error-object-message e))) (for-each car 5))',
  '(guard (e (#t (error-object-message e))) (map car "abc"))',
  '(display (guard (e (#t (error-object-message e))) (length 5)))',
  '(define (count l) (guard (e (#t (error-object-message e))) (length l))) (count 5)',
  '(guard (e (#t (error-object-message e))) (cons 1 5))',
  '(guard (e (#t (error-object-message e))) (cons 1 "ab"))',
  '(guard (e (#t (error-object-message e))) (cons 1 #\\a))',
  '(guard (e (#t (error-object-message e))) (cons 1 (cons 2 5)))',
  '(display (guard (e (#t (error-object-message e))) (cons 1 5)))',
  '(define (add x l) (guard (e (#t (error-object-message e))) (cons x l))) (add 1 5)',
  '(guard (e (#t (error-object-message e))) (+ 1 #t))',
  '(guard (e (#t (error-object-message e))) (* #t 2))',
  '(guard (e (#t (error-object-message e))) (- 1 #t))',
  '(guard (e (#t (error-object-message e))) (/ 1 "a"))',
  '(guard (e (#t (error-object-message e))) (quotient 1 "a"))',
  '(guard (e (#t (error-object-message e))) (remainder 1 (quote ())))',
  '(guard (e (#t (error-object-message e))) (modulo 1 #t))',
  '(guard (e (#t (error-object-message e))) (abs "a"))',
  '(guard (e (#t (error-object-message e))) (min 1 #t))',
  '(guard (e (#t (error-object-message e))) (max 1 #t))',
  '(guard (e (#t (error-object-message e))) (sqrt "a"))',
  '(guard (e (#t (error-object-message e))) (expt 2 #t))',
  '(guard (e (#t (error-object-message e))) (floor "a"))',
  '(guard (e (#t (error-object-message e))) (ceiling #t))',
  '(guard (e (#t (error-object-message e))) (round "a"))',
  '(guard (e (#t (error-object-message e))) (= 1 #t))',
  '(guard (e (#t (error-object-message e))) (< 1 "a"))',
  '(guard (e (#t (error-object-message e))) (> 1 #t))',
  '(guard (e (#t (error-object-message e))) (<= 1 #t))',
  '(guard (e (#t (error-object-message e))) (>= 1 #t))',
  '(guard (e (#t (error-object-message e))) (zero? "a"))',
  '(guard (e (#t (error-object-message e))) (even? #t))',
  '(guard (e (#t (error-object-message e))) (odd? "a"))',
  '(display (guard (e (#t (error-object-message e))) (+ 1 #t)))',
  '(define (sum a b) (guard (e (#t (error-object-message e))) (+ a b))) (sum 1 #t)',
  '(guard (e (#t (error-object-message e))) (/ 1 0))',
  '(guard (e (#t (error-object-message e))) (/ 0))',
  '(guard (e (#t (error-object-message e))) (quotient 1 0))',
  '(guard (e (#t (error-object-message e))) (remainder 1 0))',
  '(guard (e (#t (error-object-message e))) (modulo 1 0))',
  '(display (guard (e (#t (error-object-message e))) (quotient 1 0)))',
  '(define (split a b) (guard (e (#t (error-object-message e))) (quotient a b))) (split 1 0)',
  '(guard (e (#t (error-object-message e))) (sqrt -1))',
  '(guard (e (#t (error-object-message e))) (sqrt -1.5))',
  '(guard (e (#t (error-object-message e))) (even? 1.5))',
  '(guard (e (#t (error-object-message e))) (even? -7.25))',
  '(display (guard (e (#t (error-object-message e))) (sqrt -1)))',
  '(define (root x) (guard (e (#t (error-object-message e))) (sqrt x))) (root -4)',
  '(define (halve? x) (guard (e (#t (error-object-message e))) (even? x))) (halve? 2.5)',
  '(guard (e (#t (error-object-message e))) (odd? 1.5))',
  '(guard (e (#t (error-object-message e))) (odd? -3.75))',
  '(display (guard (e (#t (error-object-message e))) (odd? 0.5)))',
  '(define (one? x) (guard (e (#t (error-object-message e))) (odd? x))) (one? 2.5)',
  '(guard (e (#t (error-object-message e))) (expt -1 0.5))',
  '(guard (e (#t (error-object-message e))) (expt -2 1.5))',
  '(guard (e (#t (error-object-message e))) (expt -8 0.3333333333))',
  '(display (guard (e (#t (error-object-message e))) (expt -1 0.5)))',
  '(define (power b e) (guard (e (#t (error-object-message e))) (expt b e))) (power -4 0.5)',
  '(equal? (list 1 2) (list 1 2))',
  '(eq? (list 1 2) (list 1 2))',
  '(list (eq? (list 1 2) (list 1 2)) (equal? (list 1 2) (list 1 2)))',
  '(equal? (list 1 (list 2 3)) (list 1 (list 2 3)))',
  '(equal? (list 1 2) (list 1))',
  '(equal? "ab" (string-append "a" "b"))',
  '(equal? (list 1 2) (quote (1 2)))',
  '(equal? (- 0) 0)',
  '(equal? #\\a #\\a)',
  '(cadr (list 1 2 3))',
  '(cadr (quote (1 2 3)))',
  '(guard (e (#t (error-object-message e))) (cadr (list 1)))',
  '(guard (e (#t (error-object-message e))) (cadr 5))',
  '(guard (e (#t (error-object-message e))) (cadr (quote ())))',
  '(map cadr (list (list 1 2) (list 3 4)))',
  '(define (second l) (cadr l)) (second (list 5 6))',
  '(caddr (list 1 2 3))',
  '(guard (e (#t (error-object-message e))) (caddr (list 1 2)))',
  '(guard (e (#t (error-object-message e))) (caddr "ab"))',
  '(guard (e (#t (error-object-message e))) (caddr (quote ())))',
  '(member 2 (list 1 2 3))',
  '(member 4 (list 1 2 3))',
  '(member (list 1) (list (list 2) (list 1) 3))',
  '(member (quote ()) (list 1))',
  '(guard (e (#t (error-object-message e))) (member 1 5))',
  '(guard (e (#t (error-object-message e))) (member 1 "ab"))',
  '(display (member 2 (list 1 2 3)))',
  '(map caddr (list (list 1 2 3) (list 4 5 6)))',
  '(define (third l) (caddr l)) (third (list 7 8 9))',
  '(define (has? x l) (if (member x l) #t #f)) (has? 2 (list 1 2))',
  '(sort (list 3 1 2) <)',
  '(sort (list 3 1 2) >)',
  '(sort (quote ()) <)',
  '(sort (list 2 1) (lambda (a b) (< a b)))',
  '(define (up a b) (< a b)) (sort (list 5 4 6) up)',
  '(guard (e (#t (error-object-message e))) (sort 5 <))',
  '(iota 4)',
  '(iota 2 5)',
  '(iota 5 0 -2)',
  '(iota 0)',
  '(guard (e (#t (error-object-message e))) (iota 1 5 0))',
  '(guard (e (#t (error-object-message e))) (iota "a"))',
  '(display (iota 3))',
  '(length (iota 10))',
  '(display (sort (list 2 1) <))',
  '(length (sort (iota 5) >))',
  '(find (lambda (x) (> x 2)) (list 1 2 3 4))',
  '(find (lambda (x) (> x 9)) (list 1 2))',
  '(guard (e (#t (error-object-message e))) (find (lambda (x) x) 5))',
  '(find even? (list 1 3 4 6))',
  '(any (lambda (x) (> x 2)) (list 1 3))',
  '(any (lambda (x) (> x 5)) (list 1 3))',
  '(any even? (list 1 3))',
  '(guard (e (#t (error-object-message e))) (any (lambda (x) x) "ab"))',
  '(every (lambda (x) (> x 0)) (list 1 3))',
  '(every (lambda (x) (> x 1)) (list 1 3))',
  '(every even? (list 2 4))',
  '(guard (e (#t (error-object-message e))) (every (lambda (x) x) 5))',
  '(define (big? x) (> x 10)) (find big? (list 5 20 30))',
  '(define (big? x) (> x 10)) (display (any big? (list 1 2)))',
  '(fold + 0 (list 1 2 3))',
  '(fold * 1 (list 2 3 4))',
  '(fold (lambda (x acc) (cons x acc)) (quote ()) (list 1 2 3))',
  '(define (add2 x acc) (+ x acc)) (fold add2 10 (list 1 2))',
  '(guard (e (#t (error-object-message e))) (fold + 0 5))',
  '(delete 2 (list 1 2 3 2))',
  '(delete (list 1) (list (list 1) (list 2)))',
  '(delete 9 (list 1 2))',
  '(guard (e (#t (error-object-message e))) (delete 1 "ab"))',
  '(remove even? (list 1 2 3 4))',
  '(remove (lambda (x) (> x 1)) (list 1 2 3))',
  '(guard (e (#t (error-object-message e))) (remove even? 5))',
  '(display (remove even? (list 1 2 3)))',
  '(length (delete 0 (iota 5)))',
  '(define (big? x) (> x 2)) (remove big? (list 1 2 3 4))',
  '(number? 1)',
  '(number? 1.5)',
  '(number? "a")',
  '(number? #t)',
  '(number? #\\a)',
  '(number? (list))',
  '(number? (list 1 2))',
  '(number? (* 1e308 10))',
  '(integer? 2)',
  '(integer? 2.5)',
  '(integer? -3)',
  '(integer? "1")',
  '(integer? #t)',
  '(integer? (* 1e308 10))',
  '(boolean? #t)',
  '(boolean? #f)',
  '(boolean? 1)',
  '(boolean? (list))',
  '(boolean? "a")',
  '(boolean? (number? 1))',
  '(filter number? (list 1 "a" 2 #t 3))',
  '(length (filter integer? (list 1 2.5 3)))',
  '(if (and (number? 3) (integer? 3)) 1 2)',
  '(map boolean? (list #t 1))',
  '(string-upcase "hello")',
  '(string-upcase "")',
  '(string-upcase "abc123")',
  '(string-upcase (string-append "a" "b"))',
  '(string-downcase "HeLLo")',
  '(string-downcase "ABC")',
  '(guard (e (#t (error-object-message e))) (string-upcase 5))',
  '(guard (e (#t (error-object-message e))) (string-downcase 5))',
  '(string-split "a,b,c" ",")',
  '(string-split "a,b,," ",")',
  '(string-split " a  b ")',
  '(string-split "one two")',
  '(string-split "a::b" "::")',
  '(string-split "abc" "")',
  '(string-split "" ",")',
  '(string-split "abc" #\\,)',
  '(length (string-split "a b c"))',
  '(string-join (string-split "a b" " ") "-")',
  '(string-join (list "a" "b") "-")',
  '(string-join (list "a" "b"))',
  '(string-join (list))',
  '(string-join (list "a") "-")',
  '(guard (e (#t (error-object-message e))) (string-join 5))',
  '(guard (e (#t (error-object-message e))) (string-join (list "a" 5)))',
  '(guard (e (#t (error-object-message e))) (string-split 5))',
  '(guard (e (#t (error-object-message e))) (string-split "a" 5))',
  '(number->string 12)',
  '(number->string 1.5)',
  '(number->string -3)',
  '(number->string 0)',
  '(number->string 1e21)',
  '(string->number "12")',
  '(string->number "-4.5")',
  '(string->number "  7 ")',
  '(string->number "0x10")',
  '(string->number "0X1f")',
  '(string->number "0xff")',
  '(string->number "0b11")',
  '(string->number "0B101")',
  '(string->number "0o7")',
  '(string->number "0O17")',
  '(string->number " 0x20 ")',
  '(string->number "010")',
  '(string->number "0x")',
  '(string->number "-0x10")',
  '(string->number "0b2")',
  '(string->number "0x1.5")',
  '(number->string (string->number "0x10"))',
  '(string->number "1e3")',
  '(string->number "2.5e2")',
  '(string->number "0.1")',
  '(string->number "1.")',
  '(string->number ".5")',
  '(string->number "+8")',
  '(string->number "abc")',
  '(string->number "")',
  '(string->number "1 2")',
  '(number->string (string->number "42"))',
  '(string-append (string-upcase "ab") (number->string 5))',
  '(guard (e (#t (error-object-message e))) (number->string "a"))',
  '(guard (e (#t (error-object-message e))) (string->number 5))',
  '((lambda (x) (* x x)) 5)',
  '((lambda (x y) (+ x y)) 1 2)',
  '((lambda () 7))',
  '(procedure? (lambda (x) x))',
  '(procedure? 5)',
  '(procedure? ((lambda (x) x) 1))',
  '(let ((f (lambda (x) (* x 2)))) (f 21))',
  '(let ((f (lambda (x) x))) (apply f (list 9)))',
  '(define (add n) (lambda (x) (+ x n))) ((add 1) 2)',
  '(define (f x) (lambda () x)) ((f 7))',
  '(define (f x) (lambda (y) (lambda (z) (+ x y z)))) (((f 1) 2) 3)',
  '(define (compose f g) (lambda (x) (f (g x)))) ((compose (lambda (x) (+ x 1)) (lambda (x) (* x 2))) 5)',
  '(define (twice f x) (f (f x))) (twice (lambda (v) (* v 3)) 2)',
  '(define (add n) (lambda (x) (+ x n))) (map (add 1) (list 1 2))',
  '(define (big? n) (lambda (x) (> x n))) (filter (big? 1) (list 1 2 3))',
  '(define (addn n) (lambda (x acc) (+ x acc))) (fold (addn 0) 0 (list 1 2))',
  '(define (cmp0) (lambda (a b) (> a b))) (sort (list 3 1 2) (cmp0))',
  '(define (add a b) (+ a b)) (apply add (list 1 2))',
  '(apply (lambda (x) (* x 2)) (list 4))',
  '(apply (lambda (a b) (- a b)) (list 5 2))',
  '(apply (lambda () 9) (list))',
  '(define (one x) x) (apply one (list 6))',
  '(define (f) (let ((n 5)) (lambda () n))) ((f))',
  '(define (pick f) (lambda (x) (if (f x) x 0))) (map (pick (lambda (v) (> v 1))) (list 1 2))',
  '(length (map (let ((k 2)) (lambda (x) (* x k))) (list 1 2)))',
  '(define (five a b c d e) (+ a b c d e)) (five 1 2 3 4 5)',
  '(define (sum5 a b c d e) (if (= a 0) (+ b c d e) (sum5 (- a 1) b c d e))) (sum5 3 1 2 3 4)',
  '(apply + (list 1 2))',
  '(apply + (list))',
  '(apply car (list (list 1)))',
  '(map car (list (list 1) (list 2 3)))',
  '(procedure? car)',
  '(procedure? apply)',
  '(procedure? procedure?)',
  '(apply procedure? (list 5))',
  '(apply apply (list + (list 1 2)))',
  '(apply cons (list 1 (list 2)))',
  // A call through a value carries any count: the arguments travel in a vector,
  // the function reads them one by one and a primitive of any count folds them.
  '(apply + (list 1 2 3 4 5))',
  '(apply + (list 1 2 3 4 5 6 7 8 9 10))',
  '(apply * (list 2 3 4 5))',
  '(apply - (list 10 1 2 3))',
  '(apply / (list 100 5 2))',
  '(apply - (list 5))',
  '(apply / (list 4))',
  '(apply min (list 9 3 5 7))',
  '(apply max (list 9 3 5 7))',
  '(apply = (list 1 1 1 1))',
  '(apply < (list 1 2 3 4))',
  '(apply < (list 1 3 2))',
  '(apply <= (list 1 1 2))',
  '(apply list (list 1 2 3 4 5))',
  '(apply append (list (list 1) (list 2) (list 3)))',
  '(apply string-append (list "a" "b" "c" "d"))',
  '(apply string (list #\\a #\\b #\\c))',
  '(apply apply (list + (list 1 2 3 4 5)))',
  '((lambda (a b c d e) (+ a b c d e)) 1 2 3 4 5)',
  '((lambda (a b c d e f) (* a b c d e f)) 1 2 3 4 5 6)',
  '(define (call5 f) (f 1 2 3 4 5)) (call5 +)',
  '(define (six a b c d e f) (+ a b c d e f)) (apply six (list 1 2 3 4 5 6))',
  '(define (five a b c d e) (+ a b c d e)) (let ((f five)) (f 1 2 3 4 5))',
  '(define (five a b c d e) (+ a b c d e)) (procedure? five)',
  '(define (six a b c d e f) 1) (guard (e (#t (error-object-message e))) (apply six (list 1 2 3 4 5)))',
  '(guard (e (#t (error-object-message e))) (apply + (list 1 "a")))',
  '(guard (e (#t (error-object-message e))) ((lambda (a b c d e) a) 1 2 3 4))',
  '(guard (e (#t (error-object-message e))) (apply string-join (list (list "a" "b"))))',
  '(apply list (list 1 2 3))',
  '(apply append (list (list 1) (list 2)))',
  '(let ((f +)) (f 1 2 3))',
  '(let ((f +)) (f 1 2 3 4))',
  '(let ((f car)) (apply f (list (list 7))))',
  '(let ((lt <)) (sort (list 3 1 2) lt))',
  '(apply max (list 1 5))',
  '(apply = (list 1))',
  '(let ((f string-append)) (f "a" "b"))',
  '(map number->string (list 1 2))',
  '(define (call1 f) (f (list 9))) (call1 car)',
  '(map (let ((f car)) f) (list (list 4)))',
  '(apply caddr (list (list 1 2 3)))',
  '(map length (list (list 1 2) (list)))',
  '(apply + (map car (list (list 1) (list 2))))',
  '(fold (let ((f +)) f) 0 (list 1 2))',
  '(define (pick f) (lambda (x) (f x))) (map (pick car) (list (list 5)))',
  '(apply (if #t car cdr) (list (list 1 2)))',
  '(apply map (list car (list (list 1) (list 2))))',
  '(apply fold (list + 0 (list 1 2 3)))',
  '(apply sort (list (list 3 1 2) <))',
  '(apply filter (list odd? (list 1 2 3)))',
  '(expt 2 1000)',
  '(expt 2 64)',
  '(expt 2 -2)',
  '(let ((f expt)) (map (lambda (x) (f x 2)) (list 2 3)))',
  '(map string-upcase (list "ab" "cd"))',
  '(apply string (list #\\a #\\b))',
  '(apply remainder (list 7 2))',
  '(map zero? (list 0 1))',
  '(apply char->integer (list #\\a))',
  '(map (let ((f integer?)) f) (list 1 1.5))',
  '(guard (e (#t (error-object-message e))) (map (let ((f char=?)) f) (list 1)))',
  '(apply iota (list 3))',
  '(apply substring (list "hello" 1 3))',
  '(apply string-split (list "a b"))',
  '(apply string-join (list (list "a" "b")))',
  '(let ((f iota)) (f 1 4))',
  '(let ((f substring)) (f "hello" 1 2))',
  '(let ((f string-join)) (f (list "a" "b") "-"))',
  '(let ((f string-split)) (f "a,b" ","))',
  '(map (let ((f iota)) f) (list 2 3))',
  '(guard (e (#t (error-object-message e))) (let ((f substring)) (f "hello")))',
  '(guard (e (#t (error-object-message e))) (apply iota (list 1 2 3 4)))',
  '(guard (e (#t (error-object-message e))) (let ((f string-split)) (f)))',
  '(quote a)',
  '(quote (a b))',
  '(car (quote (a b)))',
  '(cdr (quote (a b)))',
  '(symbol? (quote a))',
  '(symbol? "a")',
  '(symbol? 5)',
  '(symbol->string (quote abc))',
  '(string->symbol "abc")',
  '(symbol? (string->symbol "abc"))',
  '(string=? (symbol->string (quote abc)) "abc")',
  '(eq? (quote a) (quote a))',
  '(eq? (quote a) (quote b))',
  '(eq? (quote a) "a")',
  '(equal? (list (quote a)) (list (quote a)))',
  '(member (quote b) (list (quote a) (quote b)))',
  '(length (quote (a b c)))',
  '(display (quote a))',
  '(write (quote a))',
  '(display (list (quote a) "b"))',
  '`(a ,(quote b))',
  '`a',
  '`(1 ,@(list (quote a) (quote b)))',
  '`(a (b ,(+ 1 2)))',
  '(map symbol->string (list (quote a) (quote b)))',
  '(map symbol? (list (quote a) "b"))',
  '(apply symbol->string (list (quote a)))',
  '(let ((s (string->symbol "hi"))) (symbol->string s))',
  '(cond ((eq? (quote a) (quote b)) 1) (else 2))',
  '(if (symbol? (quote a)) (quote yes) (quote no))',
  '(guard (e (#t (error-object-message e))) (car (quote a)))',
  '(guard (e (#t (error-object-message e))) (symbol->string 5))',
  '(guard (e (#t (error-object-message e))) (symbol->string "a"))',
  '(guard (e (#t (error-object-message e))) (string->symbol 5))',
  '(guard (e (#t (error-object-message e))) (+ 1 (quote a)))',
  '(guard (e (#t (error-object-message e))) (list-ref (quote a) 0))',
  '(eq? (string->symbol "abc") (quote abc))',
  '(equal? (string->symbol "a") (quote a))',
  '(number? (quote a))',
  '(integer? (quote a))',
  '(procedure? (quote a))',
  '(string? (quote a))',
  '(symbol->string (string->symbol "x y"))',
  '(display car)',
  '(write car)',
  '(display +)',
  '(display (lambda (x) x))',
  '(define (sq x) (* x x)) (display sq)',
  '(display (let ((f car)) f))',
  '(display (list car (lambda (x) x)))',
  '(display (apply (lambda (x) x) (list car)))',
  '(guard (e (#t (error-object-message e))) (car (lambda (x) x)))',
  '(guard (e (#t (error-object-message e))) (length (lambda (x) x)))',
  '(guard (e (#t (error-object-message e))) (apply car (list)))',
  '(guard (e (#t (error-object-message e))) (apply car (list (list 1) (list 2))))',
  '(guard (e (#t (error-object-message e))) (let ((f car)) (f 1 2)))',
  '(guard (e (#t (error-object-message e))) (apply + (list "a")))',
  '(guard (e (#t (error-object-message e))) (map car (list 1)))',
  '(guard (e (#t (error-object-message e))) (apply = (list)))',
  '(guard (e (#t (error-object-message e))) (let ((f -)) (f)))',
  '(guard (e (#t (error-object-message e))) (apply car (list 5)))',
  '(guard (e (#t (error-object-message e))) (apply apply (list 5 (list 1))))',
  '(guard (e (#t (error-object-message e))) ((lambda (x) x) 1 2))',
  '(guard (e (#t (error-object-message e))) (let ((f 5)) (f 1)))',
  '(guard (e (#t (error-object-message e))) (apply 5 (list 1)))',
  '(guard (e (#t (error-object-message e))) (apply (lambda (x) x) 5))',
  '(define (one x) x) (guard (e (#t (error-object-message e))) (let ((g one)) (g 1 2)))',
  '(define (one x) x) (guard (e (#t (error-object-message e))) (apply one (list 1 2)))',
  '(guard (e (#t (error-object-message e))) (map (let ((n 1)) (lambda (x y) x)) (list 1)))',
  '(guard (e (#t "caught")) (integer->char -1))',
  '(guard (e (#t "caught")) (integer->char 1114112))',
  '(guard (e (#t "caught")) (integer->char 55296))',
  '(string #\\a #\\b #\\c)',
  '(string)',
  '(string #\\a)',
  '(string-length (string #\\a #\\b #\\c))',
  '(string=? (string #\\a #\\b) "ab")',
  '(char->integer (string-ref (string (integer->char 233)) 0))',
  '(display (string #\\a #\\b))',
  '(write (string #\\a #\\b))',
  '(string-append (string #\\a) (string #\\b))',
  '(string (string-ref "hi" 0) (string-ref "hi" 1))',
  '(char=? (string-ref "x" 0) #\\x)',
  '(map (lambda (i) (integer->char (+ 97 i))) (list 0 1 2))',
  '(char->integer (string-ref (string (integer->char 128512)) 0))',
  '(string-length (string (integer->char 128512)))',
  '(display (string (integer->char 233)))',
]) {
  await agree(source);
}

group('lisp compile / shared locals');

// A name a lambda body mentions lives in a cell, so a `set!` inside the closure and
// one outside it change the one value the evaluator shares.
for (const source of [
  '(let ((n 1)) (let ((f (lambda () n))) (set! n 2) (f)))',
  '(let ((n 1)) (let ((f (lambda () (set! n 2)))) (f) n))',
  '(let ((n 1)) (let ((f (lambda () (set! n (+ n 1))))) (f) (f) n))',
  '(let ((n 1)) (let ((f (lambda () n))) (set! n (+ n 1)) (set! n (+ n 1)) (f)))',
  '(let ((n 1)) (let ((f (lambda () n)) (g (lambda () (set! n 5)))) (g) (f)))',
  '(let ((n 1)) (let ((f (lambda () n))) (let ((g (lambda () (set! n 3)))) (g)) (f)))',
  '(let ((n 5)) (let ((f (lambda () (set! n 7)))) (f) (f) n))',
  '(let ((a 1) (b 2)) (let ((f (lambda () (set! a (+ a b)) a))) (f) (f)))',
  '(let ((n 1)) (let ((f (lambda () (let ((m 10)) (set! n (+ n m)) n)))) (f)))',
  '(let* ((n 1) (f (lambda () n))) (set! n 2) (f))',
  '(let ((n 1)) (let loop ((i 0)) (if (< i 3) (begin (set! n (+ n 1)) (loop (+ i 1))) n)))',
  '(let ((n 1)) (do ((i 0 (+ i 1))) ((= i 3) n) (set! n (+ n 1))))',
  '(map (let ((k 0)) (lambda (x) (set! k (+ k 1)) (+ x k))) (list 10 20 30))',
  '(let ((seen (list))) (let ((f (lambda (x) (set! seen (cons x seen)) seen))) (f 1) (f 2)))',
  '(define (counter) (let ((n 0)) (lambda () (set! n (+ n 1)) n))) (define a (counter)) (a) (a) (a)',
  '(define (make n) (lambda (d) (set! n (+ n d)) n)) (define bump (make 10)) (bump 5) (bump 5)',
  '(define (make n) (lambda (d) (set! n (+ n d)) n)) (define bump (make 10)) (let ((a (bump 5)) (b (bump 5))) (list a b))',
  '(let ((n 1)) (let ((f (lambda (d) (set! n (+ n d)) n))) (let ((a (f 1)) (b (f 2))) (list a b))))',
  '(let ((n 1)) (let ((f (lambda () (set! n (+ n 1)) n))) (f) (f) (f)))',
  '(guard (e (#t (error-object-message e))) (let ((n 1)) (let ((f (lambda () (+ n "a")))) (set! n 2) (f))))',
]) {
  await agree(source);
}

group('lisp compile / a procedure a set! changes');

// A top-level procedure a `set!` reaches lives in a slot that holds a procedure
// value, so a `set!` changes it as the evaluator's binding changes and every call
// reads what the slot holds.
for (const source of [
  '(define (f) 1) (set! f 5) f',
  '(define (f) 1) (set! f 5) (guard (e (#t (error-object-message e))) (f))',
  '(define (f) 1) (set! f (lambda () 2)) (f)',
  '(define (f) 1) (set! f (lambda (x) x)) (guard (e (#t (error-object-message e))) (f))',
  '(define (f x) x) (set! f (lambda (x) (+ x 1))) (f 1)',
  '(define (f x) (* x 2)) (define (g y) (f y)) (set! f (lambda (x) (+ x 1))) (g 5)',
  '(define (f) 1) (define (call) (f)) (set! f (lambda () 7)) (call)',
  '(define (f) 1) (define (g) 2) (set! f (lambda () 9)) (apply f (list))',
  '(define (f x) (+ x 1)) (set! f (lambda (x y) (+ x y))) (guard (e (#t (error-object-message e))) (f 1))',
  '(define (f) 1) (set! f (lambda () 2)) (set! f (lambda () 3)) (f)',
  '(define (f) 1) (set! f f) (f)',
  '(define (fact n) (if (= n 0) 1 (* n (fact (- n 1))))) (set! fact (lambda (n) 9)) (fact 3)',
  '(define (h n) (define (go i) (if (= i 0) n (go (- i 1)))) (go 3)) (set! h (lambda (n) 0)) (h 5)',
  '(define (f x) x) (set! f (lambda (x) x)) (let ((g f)) (g 4))',
  '(define (f) 1) (set! f (lambda () 2)) (procedure? f)',
  '(define (f x) x) (set! f (lambda (x) (* x 3))) (map f (list 1 2))',
  '(define (f x) x) (set! f 5) (guard (e (#t (error-object-message e))) (map f (list 1)))',
  '(define (f x) x) (set! f (lambda (x y) (+ x y))) (guard (e (#t (error-object-message e))) (map f (list 1)))',
  // A procedure value of an earlier definition names its own function.
  '(define (f) 1) (define (g) 2) (apply f (list))',
  '(define (f x) x) (define (g y) (+ y 1)) (apply f (list 5))',
  '(define (f x) (+ x 1)) (define (g x) (+ x 10)) (map f (list 1))',
  '(define (f x) x) (define (g y) (+ y 1)) (procedure? f)',
]) {
  await agree(source);
}

group('lisp compile / a define inside a form');

// A `define` binds in the scope it runs in, so one inside an `if`, a `when`, a
// `cond` clause, a `guard` body, a `begin` or a call's operand makes the name at
// the top level or in the body around it, as the evaluator does.
for (const source of [
  '(if #t (define x 1) 2) x',
  '(when #t (define x 1)) x',
  '(unless #f (define x 1)) x',
  '(cond (#t (define x 1))) x',
  '(cond (#f 1) (else (define x 2))) x',
  '(guard (e (#t 1)) (define g 2)) g',
  '(begin (define q 1)) q',
  '(begin (define q 1) q)',
  '(and #t (begin (define a 3)) a)',
  '(or #f (define o 4)) o',
  '(list (define x 1) x)',
  '(define x 1) (if #t (define x 2)) x',
  // A procedure defined in a form holds a procedure value in its slot.
  '(if #t (define (g) 5)) (g)',
  '(if #t (define (fact n) (if (= n 0) 1 (* n (fact (- n 1)))))) (fact 5)',
  '(if #t (define (g n) (* n 2))) (map g (list 1 2))',
  '(if #t (define x 1)) (set! x 2) x',
  '(when #t (define x 1)) (define x 2) x',
  '(if #t (define (g) 5)) (define (g) 7) (g)',
  // The same in a body: the name is a local of the body around it.
  '(define (f) (if #t (define y 3) 0) y) (f)',
  '(define (f) (if #t (define (g) 5) 0) (g)) (f)',
  '(define (f) (when #t (define (h n) (* n 2))) (h 4)) (f)',
  '(define (f) (if #t (if #t (define z 5) 0) 0) z) (f)',
  '(define (f) (when #t (define (g n) (if (= n 0) 0 (g (- n 1))))) (g 3)) (f)',
  '(define (f) (when #t (define (g) (h))) (define (h) 7) (g)) (f)',
  '(define (f x) (if #t (define x 2) 0) x) (f 9)',
  '(define (f) (list (define m 1) m)) (f)',
  '(define (f) (when #t (define c 0)) (set! c (+ c 1)) c) (f)',
  '(define (f) (begin (define x 1)) x) (f)',
  '(define (f) (cond (#t (define (g n) (* n 3)) 0)) (g 4)) (f)',
  '(let ((a 1)) (when #t (define b (+ a 1))) b)',
]) {
  await agree(source);
}

group('lisp compile / nested quasiquote');

// A `quasiquote` inside a template is a form kept as it is, with what it holds
// filled in one level deeper, and an `unquote` deeper than the first level keeps
// its form with its part filled one level shallower.
for (const source of [
  '`(1 `(2 ,(+ 1 2)))',
  '(quasiquote (a (quasiquote (b))))',
  '`(a `(b ,,(+ 1 2)))',
  '`(a ,(quasiquote (b ,(+ 1 2))))',
  '`(1 `(2 (unquote (+ 1 2))))',
  '`(1 `(2 ,@(list 3)))',
  '`(0 ,@(list 1) `(2 ,(+ 1 2)))',
  '`(1 `2)',
  '`(1 `(2 `(3 ,,(+ 1 2))))',
  '`(`(1))',
  '`(a `(b ,@(list 3)))',
  '`(a (b (quasiquote (c (unquote (unquote 4))))))',
  '`(1 #t "s" #\\a `(2))',
  '`(quasiquote (unquote 3))',
  '(quote (quasiquote (unquote 3)))',
  // The head of a kept form is the symbol itself, so a program can find it.
  '(eq? (car (car (cdr `(1 `(2))))) (quote quasiquote))',
  '(symbol->string (car (car (cdr `(1 `(2))))))',
  // An unquote deeper than the first level is a form, not a call.
  '(define (f x) (display x) x) `(a `(b ,(f 2)))',
  '(define (f x) (display x) x) `(a ,(f 2) `(b ,(f 3)))',
  '(define (f x) (display x) x) `(a ,(quasiquote (b ,(f 3))))',
  '(define x 5) `(a `(b ,x))',
  '(define x 5) `(a `(b ,,x))',
  '(list `(1 `(2 ,(+ 1 2))))',
  '((lambda (x) `(1 `(,x ,(+ x 1)))) 4)',
  '(let ((x 2)) `(a `(b ,,x)))',
  '(define (g) `(2 ,(+ 1 1))) (g)',
  '(write `(1 `(2 ,(+ 1 2))))',
  '(write `(1 `(2 ,@(list 3))))',
  '(display `(a `(b)))',
  '(guard (e (#t (error-object-message e))) `(1 (unquote-splicing 5)))',
]) {
  await agree(source);
}

group('lisp compile / local definitions');

// A `define` among a body's forms makes a local of the name, as the evaluator
// does: the name reaches the end of that body only, and a definition can call one
// above it or below it.
for (const source of [
  '(let () (define (f) 1) (f))',
  '(let () (define n 1) n)',
  '(let ((x 1)) (define y 2) (+ x y))',
  '(let () (define (f) 1) (display (f)) 2)',
  '(let () (display 1) (define n 2) n)',
  '(let () (define (f) 1))',
  '(define (h) (define (double n) (* n 2)) (double 4)) (h)',
  '(define (parity n) (define (e? k) (if (= k 0) #t (o? (- k 1)))) (define (o? k) (if (= k 0) #f (e? (- k 1)))) (e? n)) (parity 10)',
  '(define (parity n) (define (e? k) (if (= k 0) #t (o? (- k 1)))) (define (o? k) (if (= k 0) #f (e? (- k 1)))) (e? n)) (parity 7)',
  '(let () (define n 1) (set! n 2) n)',
  '(let () (define n 1) (define (f) n) (set! n 2) (f))',
  '(define (s n) (define n 5) n) (s 1)',
  '(let ((x 4)) (define (f y) (+ x y)) (f 3))',
  '(define (fact n) (define (go i acc) (if (= i 0) acc (go (- i 1) (* acc i)))) (go n 1)) (fact 5)',
  '(let () (define (f) 1) (procedure? f))',
  '(let () (define n 1) (define m (+ n 1)) m)',
  '(let () (define (f) (g)) (define (g) 5) (f))',
  '(let () (define a 1) (begin (define b 2) (+ a b)))',
  '(let ((n 1)) (let ((f (lambda () n))) (define m 2) (+ (f) m)))',
  '(map (let () (define (double x) (* x 2)) double) (list 1 2 3))',
  '(let () (define (f a) (+ a 1)) (define (g b) (f b)) (g 1))',
  '(guard (e (#t (error-object-message e))) (let () (define (f a) a) (f)))',
]) {
  await agree(source);
}

group('lisp compile / evaluation order');

// The operands of a call are read left to right, as the evaluator reads them, so a
// `set!` or a `display` in one happens before the next.
for (const source of [
  '(let ((k 0)) (list (begin (set! k 1) k) k))',
  '(let ((k 0)) (list k (begin (set! k 1) k)))',
  '(let ((k 0)) (list (begin (set! k 1) k) (begin (set! k 2) k) (begin (set! k 3) k)))',
  '(let ((k 0)) (list (list (begin (set! k 1) k)) k))',
  '(let ((k 0)) (cons (begin (set! k 1) k) (list k)))',
  '(let ((k 0)) (cons k (list (begin (set! k 1) k))))',
  '(let ((k 0)) (list (begin (display "a") 1) (begin (display "b") 2)))',
  '(let ((k 0)) (list (begin (display "a") 1) (begin (display "b") 2) (begin (display "c") 3)))',
  '(let ((k 0)) (list (begin (display "x") k) (begin (set! k 1) (display "y"))))',
  '(let ((k 0)) (+ (begin (set! k 1) k) (begin (set! k (+ k 5)) k)))',
  '(let ((k 0)) (- (begin (set! k 4) k) (begin (set! k 1) k)))',
  '(let ((k 0)) (string-append (begin (set! k 1) "a") (number->string k)))',
  '(let ((k 0)) (append (list (begin (set! k 1) k)) (list k)))',
  '(let ((k 0)) (string (integer->char (+ 97 k)) (begin (set! k 1) (integer->char (+ 97 k)))))',
  '(let ((k 0)) (equal? (begin (set! k 1) k) k))',
  '(let ((k 0)) (string-ref (begin (set! k 1) "abc") (- k 1)))',
  '(let ((k 0)) (substring (begin (set! k 1) "abcd") k (+ k 2)))',
  '(let ((k 0)) (list-ref (begin (set! k 1) (list k k)) k))',
  '(let ((k 0)) (apply + (list (begin (set! k 1) k) k)))',
  '(let ((k 0)) (if (begin (set! k 1) #t) k 0))',
  '(let ((k 0)) (and (begin (set! k 1) #t) k))',
  '(let ((k 0)) `(,(begin (set! k 1) k) ,k))',
  '(let ((k 0)) (let ((a (begin (set! k 1) k)) (b (begin (set! k 2) k))) (list a b)))',
  '(let ((k 0)) (map (lambda (x) (set! k (+ k 1)) (+ x k)) (list 1 2 3)))',
  '(let ((k 0)) (let ((f (lambda () (set! k (+ k 1)) k))) (list (f) (f) (f))))',
  '(let ((k 0)) (let ((f (lambda (a b) (list a b)))) (f (begin (display "a") 1) (begin (display "b") 2))))',
  '(let ((k 0)) (let ((f (lambda (a b) (list a b)))) (f (begin (set! k 1) k) (begin (set! k 2) k))))',
  '(define (two a b) (list a b)) (let ((k 0)) (two (begin (set! k 1) k) (begin (set! k 2) k)))',
]) {
  await agree(source);
}

group('lisp compile / long argument lists');

// A call through a value carries any count, so a long list goes through `apply`
// as easily as a short one: fifty arguments travel in one vector, and a lambda
// of nine parameters reads the nine it takes.
const FIFTY = Array.from({ length: 50 }, (_, index) => String(index + 1));
for (const source of [
  `(apply + (list ${FIFTY.join(' ')}))`,
  `(apply * (list ${FIFTY.join(' ')}))`,
  `(apply - (list ${FIFTY.join(' ')}))`,
  `(apply / (list ${FIFTY.join(' ')}))`,
  `(apply min (list ${FIFTY.join(' ')}))`,
  `(apply max (list ${FIFTY.join(' ')}))`,
  `(apply < (list ${FIFTY.join(' ')}))`,
  `(apply = (list ${FIFTY.join(' ')}))`,
  `(apply list (list ${FIFTY.join(' ')}))`,
  `(apply append (list ${FIFTY.map((item) => `(list ${item})`).join(' ')}))`,
  `(apply string-append (list ${FIFTY.map((item) => `"s${item}"`).join(' ')}))`,
  `(apply string (list ${FIFTY.map(() => '#\\a').join(' ')}))`,
  `(length (apply list (list ${FIFTY.join(' ')})))`,
  '(apply + (map (lambda (x) (* x 2)) (list 1 2 3 4 5)))',
  '(apply list (map (lambda (x) (* x x)) (list 1 2 3)))',
  '((lambda (a b c d e f g h i) (+ a b c d e f g h i)) 1 2 3 4 5 6 7 8 9)',
  '((lambda (a b c d e f g h i) (list i h g f e d c b a)) 1 2 3 4 5 6 7 8 9)',
  '(apply (lambda (a b c d e f g h i) (* a b c d e f g h i)) (list 1 2 3 4 5 6 7 8 9))',
  '(define (nine a b c d e f g h i) (+ a b c d e f g h i)) (nine 1 2 3 4 5 6 7 8 9)',
  '(define (nine a b c d e f g h i) (+ a b c d e f g h i)) (apply nine (list 1 2 3 4 5 6 7 8 9))',
  '(define (nine a b c d e f g h i) (+ a b c d e f g h i)) (let ((f nine)) (f 1 2 3 4 5 6 7 8 9))',
  '(define (ten a b c d e f g h i j) (+ a b c d e f g h i j)) (apply ten (list 1 2 3 4 5 6 7 8 9 10))',
  '(define (call9 f) (f 1 2 3 4 5 6 7 8 9)) (call9 +)',
  '(guard (e (#t (error-object-message e))) ((lambda (a b c d e f g h i) a) 1 2 3 4 5 6 7 8))',
  '(guard (e (#t (error-object-message e))) (apply + (list 1 2 3 4 5 "x")))',
]) {
  await agree(source);
}

group('lisp compile / primitive values');

// The table of primitives a value may name repeats the counts the evaluator
// declares, so each name is held against the evaluator's own: the smallest and
// the largest count, and every call from none to six, which the dispatch
// refuses or passes on in the evaluator's words.
const BASE_ENV = createBaseEnv();
for (const [name, known] of PRIMITIVE_VALUES) {
  await check(`primitive value ${name}`, () => {
    const primitive = /** @type {{ kind: string, min: number, max: number }} */ (
      /** @type {unknown} */ (BASE_ENV.get(name))
    );
    assert.equal(primitive.kind, 'primitive', `${name} is a primitive in the evaluator`);
    assert.equal(primitive.min, known.min, `${name} takes at least ${known.min} arguments`);
    assert.equal(primitive.max, known.max, `${name} takes no more than ${known.max} arguments`);
    assert.ok(known.min <= 4, `${name} needs no more than four arguments`);
    assert.ok(
      known.max === Infinity || known.max <= 4,
      `${name} takes no more than four arguments, so its wrapper has an arm for each`,
    );
    assert.ok(known.max >= known.min, `${name} takes ${known.min} to ${known.max}`);
  });
  for (let count = 0; count <= 6; count += 1) {
    const args = Array.from({ length: count }, () => '1').join(' ');
    await agree(`(guard (e (#t (error-object-message e))) (let ((f ${name})) (f ${args})))`);
  }
}

await check('a failure with no guard answers the empty list', () => {
  assert.deepEqual(runCompiled('(car (quote ()))').value, []);
  assert.deepEqual(runCompiled('(list-ref (list 1) 5)').value, []);
  assert.deepEqual(runCompiled('(list-ref (list 1) 1.5)').value, []);
  assert.deepEqual(runCompiled('(string-ref "abc" 1.5)').value, []);
  assert.deepEqual(runCompiled('(integer->char 1.5)').value, []);
  assert.deepEqual(runCompiled('(substring "hello" 1.5)').value, []);
  assert.deepEqual(runCompiled('(substring "hello" 0 2.5)').value, []);
  assert.deepEqual(runCompiled('(substring "hello" 4 2)').value, []);
  assert.deepEqual(runCompiled('(substring "hello" 6)').value, []);
  assert.deepEqual(runCompiled('(substring "hello" 0 6)').value, []);
});

group('lisp compile / output primitives as values');

// The output primitives are values too, so a program holds one, passes it on
// and calls it through the dispatch, and `error` joins its arguments' text the
// way the evaluator joins them.
for (const source of [
  '(procedure? display)',
  '(procedure? echo)',
  '(procedure? write)',
  '(procedure? newline)',
  '(procedure? error)',
  '(apply display (list 1))',
  '(apply echo (list 2))',
  '(apply write (list "a"))',
  '(apply newline (list))',
  '(let ((f display)) (f 3) 4)',
  '(let ((f echo)) (f "x"))',
  '(let ((f write)) (f (list 1 "a")))',
  '(let ((f newline)) (f) 5)',
  '(map echo (list 1 2))',
  '(map display (list 1 2))',
  '(define (shout x) (echo x)) (let ((f shout)) (f 7))',
  '(define (loud x) (echo x)) (map loud (list 1 2))',
  '(let ((f display)) (define g f) (g "z") 1)',
  '(guard (e (#t (error-object-message e))) (apply error (list "a" "b")))',
  '(guard (e (#t (error-object-message e))) (apply error (list 1 2)))',
  '(guard (e (#t (error-object-message e))) (apply error (list (list 1 2) (quote sym))))',
  '(guard (e (#t (error-object-message e))) (apply error (list "x" #\\a #t)))',
  '(guard (e (#t (error-object-message e))) (apply error (list 1.5 -2)))',
  '(guard (e (#t (error-object-message e))) (let ((f error)) (f "x")))',
  '(guard (e (#t (error-object-message e))) (apply error (list)))',
  '(guard (e (#t (error-object-message e))) (let ((f error)) (f 1 2 3 4)))',
  '(guard (e (#t (error-object-message e))) (let ((f display)) (f)))',
  '(guard (e (#t (error-object-message e))) (let ((f newline)) (f 1)))',
  '(guard (e (#t (error-object-message e))) (let ((f write)) (f)))',
  '(guard (e (#t (error-object-message e))) (map display (list 1)))',
]) {
  await agree(source);
}

group('lisp compile / error joins its arguments');

// A call to `error` builds one message from its operands: the display text of
// each, with a space between two, as the evaluator joins them.
for (const source of [
  '(guard (e (#t (error-object-message e))) (error 1 2))',
  '(guard (e (#t (error-object-message e))) (error "a" "b"))',
  '(guard (e (#t (error-object-message e))) (error "x"))',
  '(guard (e (#t (error-object-message e))) (error 1))',
  '(guard (e (#t (error-object-message e))) (error 1 2 3 4 5))',
  '(guard (e (#t (error-object-message e))) (error (list 1 2) "z"))',
  '(guard (e (#t (error-object-message e))) (error #\\a #t))',
  '(guard (e (#t (error-object-message e))) (error 1.5 -2))',
  '(guard (e (#t (error-object-message e))) (error (quote sym)))',
  '(guard (e (#t (error-object-message e))) (error "" "b"))',
  '(guard (e (#t (error-object-message e))) (error (if #f 1) 2))',
  '(define (boom a b) (error a b)) (guard (e (#t (error-object-message e))) (boom "n" 3))',
  '(let loop ((i 0)) (if (< i 3) (loop (+ i 1)) (guard (e (#t (error-object-message e))) (error i "done"))))',
  '(guard (e (#t (error-object-message e))) (error (string-append "a" "b") "c"))',
  '(guard (e (#t (error-object-message e))) (begin (display 1) (error "boom" 2)))',
  '(guard (e (#t (error-object-message e))) (for-each (lambda (x) (if (= x 2) (error "stop" x) (display x))) (list 1 2 3)))',
  '(guard (e (#t (error-object-message e))) (error (number->string 42)))',
  '(guard (e (#t (error-object-message e))) (error (quote (1 (2 3)))))',
  '(guard (e (#t (error-object-message e))) (error #t #f))',
  '(guard (e (#t (error-object-message e))) (error 0))',
  '(guard (e (#t (error-object-message e))) (error (string-upcase "abc") 9))',
  '(guard (e (#t (error-object-message e))) (guard (f (#t (error "again"))) (error "deep" 1)))',
  '(guard (e (#t (error-object-message e))) (error (reverse (list 1 2))))',
  '(define (f) (error "a" (g))) (define (g) 2) (guard (e (#t (error-object-message e))) (f))',
  '(guard (e (#t (error-object-message e))) (error (car (list "x")) "y"))',
  '(guard (e (#t (error-object-message e))) (error (char->integer #\\a)))',
  '(guard (e (#t (error-object-message e))) (error (string-ref "hey" 1) "i"))',
  '(guard (e (#t (error-object-message e))) (error (quote ())))',
  '(guard (e (#t (error-object-message e))) (error (cdr (list 1 2)) 3))',
  '(define (shout x) (error x "!")) (guard (e (#t (error-object-message e))) (map shout (list 1)))',
]) {
  await agree(source);
}

group('lisp compile / refusals');

/** A program the compiler must refuse, and the words it must refuse it with. */
const REFUSALS = [
  { source: '(define x 5) (map x (list 1))', expected: 'x is a value, and only a procedure is called' },
  { source: '(define x 5) (set! y 1)', expected: 'unbound variable: y' },
  { source: '(let loop ((i 0)) loop)', expected: 'the loop loop used as a value' },
  { source: '(let loop ((i 0)) (loop 1 2))', expected: 'loop takes 1 argument' },
  { source: '(guard (e (#t 1)))', expected: 'guard: expected a body' },
  { source: '(guard e 1)', expected: 'guard: expected (guard (var clauses...) body...)' },
  { source: '(guard (5 (#t 1)) 2)', expected: 'guard: expected a variable' },
  { source: '(guard (e ()) 2)', expected: 'guard: bad clause' },
  { source: '(error)', expected: 'error: expected 1..n arguments, got 0' },
  { source: '(error-object-message)', expected: 'error-object-message: expected one argument' },
  { source: '(expt 2)', expected: 'expected two arguments' },
  { source: '(expt 1 2 3)', expected: 'expected two arguments' },
  { source: '(missing 1)', expected: 'unbound variable: missing' },
  { source: '(define (f x) x) (f 1 2)', expected: 'f takes 1 argument' },
  { source: '(define x 1) (define x 2)', expected: 'defined twice' },
  { source: '(write)', expected: 'write: expected one argument' },
  { source: '(write 1 2)', expected: 'write: expected one argument' },
  { source: '(newline 1)', expected: 'newline: expected no arguments' },
  { source: '(for-each show (list 1))', expected: 'unbound variable: show' },
  { source: '(for-each show)', expected: 'for-each: expected a procedure and a list' },
  { source: '(define (show x y) x) (for-each show (list 1))', expected: 'show takes 2 arguments' },
  { source: '(for-each (lambda (x y) x) (list 1))', expected: 'for-each: the procedure takes 2 arguments' },
  { source: '(for-each (lambda x x) (list 1))', expected: 'for-each: expected a parameter list' },
  { source: '(for-each cons (list (list 1)))', expected: 'cons: expected two arguments' },
  { source: '(for-each if (list 1))', expected: 'for-each of the form if' },
  { source: '(map)', expected: 'map: expected a procedure and a list' },
  { source: '(map display)', expected: 'map: expected a procedure and a list' },
  { source: '(filter nosuch (list 1))', expected: 'unbound variable: nosuch' },
  { source: '(filter (lambda (x y) x) (list 1))', expected: 'filter: the procedure takes 2 arguments' },
  { source: '(eq? #\\a)', expected: 'eq?: expected two arguments' },
  { source: '(eq? #\\a #\\a #\\a)', expected: 'eq?: expected two arguments' },
  { source: '(char?)', expected: 'char?: expected one argument' },
  { source: '(char? #\\a #\\b)', expected: 'char?: expected one argument' },
  { source: '(char=?)', expected: 'char=?: expected two arguments' },
  { source: '(char=? #\\a)', expected: 'char=?: expected two arguments' },
  { source: '(char=? #\\a #\\a #\\a)', expected: 'char=?: expected two arguments' },
  { source: '(char->integer)', expected: 'char->integer: expected one argument' },
  { source: '(char->integer #\\a #\\b)', expected: 'char->integer: expected one argument' },
  { source: '(integer->char)', expected: 'integer->char: expected one argument' },
  { source: '(integer->char 1 2)', expected: 'integer->char: expected one argument' },
  { source: '(string-ref "a")', expected: 'string-ref: expected two arguments' },
  { source: '(string-ref "a" 0 1)', expected: 'string-ref: expected two arguments' },
  { source: '(number? 1 2)', expected: 'number?: expected one argument' },
  { source: '(integer?)', expected: 'integer?: expected one argument' },
  { source: '(boolean? #t #f)', expected: 'boolean?: expected one argument' },
  { source: '(string-upcase)', expected: 'string-upcase: expected one argument' },
  { source: '(string-downcase "a" "b")', expected: 'string-downcase: expected one argument' },
  { source: '(string-split)', expected: 'string-split: expected one or two arguments' },
  { source: '(string-split "a" "," 1)', expected: 'string-split: expected one or two arguments' },
  { source: '(string-join)', expected: 'string-join: expected one or two arguments' },
  { source: '(number->string)', expected: 'number->string: expected one argument' },
  { source: '(string->number)', expected: 'string->number: expected one argument' },
  {
    source: '(procedure? error-object-message)',
    expected: 'the primitive error-object-message used as a value',
  },
];

for (const { source, expected } of REFUSALS) {
  await check(`refuses ${source}`, () => {
    assert.throws(
      () => compileProgram(source),
      (error) => {
        assert.ok(error instanceof LispError, `a LispError, not ${String(error)}`);
        assert.ok(
          error.message.includes(expected),
          `"${error.message}" names ${expected}`,
        );
        return true;
      },
    );
  });
}

report();
