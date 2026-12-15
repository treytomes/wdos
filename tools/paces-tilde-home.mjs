/** Exact virtual-home shorthand through both evaluators and the compiled worker. */
import assert from 'node:assert/strict';
import { typeLines } from './cog-transcripts.mjs';
import { check, group, report } from './paces-fixtures.mjs';

group('tilde home');
const files = {
  '/home/File': 'mounted data',
  '/home/entry.lisp': '(set! seen (cons (list (current-load-path) (main-module?)) seen)) (require "~/dep.lisp") (load "sibling.lisp")',
  '/home/dep.lisp': '(set! seen (cons (list (current-load-path) (main-module?)) seen))',
  '/home/sibling.lisp': '(set! seen (cons (list (current-load-path) (main-module?)) seen))',
  '/home/tilde-inline.lisp': '(load "~/entry.lisp")',
  '/tmp/~': 'literal',
  '/tmp/~name': 'named literal',
};

for (const compiled of [false, true]) {
  const model = compiled ? 'compiled worker' : 'reference';
  await check(`${model}: tilde paths for commands, text and binary ports stay virtual and case-sensitive`, async () => {
    const output = await typeLines([
      '(cd "/tmp")', '(cd "~")', '(pwd)', '(cd "/tmp")',
      '(mkdir "/tmp/x" "/tmp/x/~") (call-with-output-file "/tmp/x/~/y" (lambda (p) (write-string "embedded literal" p)))',
      '(list (directory? "~") (file-exists? "~/File") (file-exists? "~/file") (directory? "~/..") (file-exists? "~/../etc/init.lisp"))',
      '(list (call-with-input-file "~/sub/../File" read-line) (call-with-input-file "~//File" read-line) (call-with-input-file "~name" read-line) (call-with-input-file "/tmp/~" read-line) (call-with-input-file "x/~/y" read-line))',
      '(mkdir "~/dir")',
      '(call-with-output-file "~/dir/text" (lambda (p) (write-string "~ ~/literal" p)))',
      '(cat "~/dir/text")', '(ls "~/dir")',
      '(call-with-binary-output-file "~/dir/data" (lambda (p) (write-bytevector (bytevector 0 128 255) p)))',
      '(call-with-binary-input-file "~/dir/data" (lambda (p) (list (read-u8 p) (read-u8 p) (read-u8 p))))',
      '(rm "~/dir/text" "~/dir/data" "~/dir")',
      '(list (file-exists? "~/dir") (file-exists? "/home/~") (current-directory))',
      '(list (guard (e (#t \'denied)) (call-with-output-file "~/../etc/init.lisp" (lambda (p) (write-string "bad" p)))) (guard (e (#t \'denied)) (delete-file "~")) (guard (e (#t \'denied)) (make-directory "~/../etc/no")))',
      '(display "~ ~/File /tmp/~") (newline)',
      '(list (guard (e (#t \'invalid)) (make-directory (string-append "~/" (make-string 256 #\\x)))) (guard (e (#t \'invalid)) (make-directory (string-append "~/bad" (string (integer->char 0))))) (guard (e (#t \'invalid)) (cd 7)))',
      '(list (guard (e (#t \'invalid)) (make-directory (string-append "~/" (make-string 256 #\\x) "/../not-created"))) (file-exists? "~/not-created") (file-exists? "~/bad"))',
    ], { compiled, files, boot: true, lib: true });
    assert.doesNotMatch(output, /error:/u);
    assert.ok(output.includes('(#t #t #f #t #t)'), output);
    assert.ok(output.includes('("mounted data" "mounted data" "named literal" "literal" "embedded literal")'), output);
    assert.ok(output.includes('(0 128 255)'), output);
    assert.ok(output.includes('(#f #f "/tmp")'), output);
    assert.ok(output.includes('(denied denied denied)'), output);
    assert.ok(output.includes('(invalid invalid invalid)'), output);
    assert.ok(output.includes('(invalid #f #f)'), output);
    assert.ok(output.includes('~ ~/File /tmp/~'), output);
    assert.ok(output.includes('/home\n'), output);
  });

  await check(`${model}: tilde load and run-file ignore cwd and active file while relative siblings and require caching survive`, async () => {
    const output = await typeLines([
      '(change-directory "/tmp")', "(define seen '())",
      '(make-directory "/tmp/nested") (call-with-output-file "/tmp/nested/outer.lisp" (lambda (p) (write-string "(load \\"~/entry.lisp\\") (run-file \\"~/entry.lisp\\")" p)))',
      '(load "/tmp/nested/outer.lisp")',
      '(reverse seen)', '(list (main-module?) (current-load-path) (current-directory))',
    ], { compiled, files });
    assert.doesNotMatch(output, /error:/u);
    assert.ok(output.includes('("/home/entry.lisp" #f) ("/home/dep.lisp" #f) ("/home/sibling.lisp" #f) ("/home/entry.lisp" #t) ("/home/sibling.lisp" #f)'), output);
    assert.ok(output.includes('(#f #f "/tmp")'), output);
  });
}

await check('compiled worker: tilde compile-file pathname, output, modules and images', async () => {
  const output = await typeLines([
    '(change-directory "/tmp")', "(define seen '())",
    '(list (compile-file-pathname "~/entry.lisp") (compile-file-pathname "entry.lisp" :output-file "~/entry.wasm") (compile-file-pathname "entry.lisp"))',
    '(compile-file "~/entry.lisp")',
    '(run-file "~/entry.wasm")', '(reverse seen)',
    '(set! seen \'()) (compile-file "~/tilde-inline.lisp" :output-file "~/inline.wasm") (run-file "~/inline.wasm") (reverse seen)',
    '(call-with-output-file "~/saved" (lambda (p) (write-string "before" p)))',
    '(save "~/session.wdimg")',
    '(call-with-output-file "~/saved" (lambda (p) (write-string "after" p)))',
    '(restore "~/session.wdimg")',
    '(list (call-with-input-file "~/saved" read-line) (current-directory) (file-exists? "/home/~"))',
  ], { compiled: true, files, lib: true });
  assert.doesNotMatch(output, /error:/u);
  assert.ok(output.includes('("/home/entry.wasm" "/home/entry.wasm" "entry.wasm")'), output);
  assert.ok(output.includes('"/home/entry.wasm"'), output);
  assert.ok(output.includes('("/home/entry.wasm" #t)'), output);
  assert.ok(output.includes('("/home/entry.lisp" #f)'), output);
  assert.ok(output.includes('("/home/sibling.lisp" #f)'), output);
  assert.ok(output.includes('("before" "/tmp" #f)'), output);
});

report();
