/** Recursive record formatting in both evaluators. */
import assert from 'node:assert/strict';
import { typeLines } from './cog-transcripts.mjs';
import { check, group, report } from './paces-fixtures.mjs';

group('pretty records');

for (const compiled of [false, true]) {
  const name = compiled ? 'compiled' : 'reference';
  await check(`${name}: records in hash tables expose named fields recursively`, async () => {
    const typed = [
      "(require 'pretty)",
      '(define-record-type <point> (point x y) point? (x point-x) (y point-y))',
      '(define t (make-hash-table))',
      '(hash-table-set! t "home" (point 3 4))',
      '(display (pretty-string t))',
    ];
    assert.equal(await typeLines(typed, { compiled, lib: true }),
      '> > > > > #hash(\n  "home": #point(\n    x: 3,\n    y: 4\n  )\n)> ');
  });

  await check(`${name}: nested records, containers, empty records and types`, async () => {
    const typed = [
      "(require 'pretty)",
      '(define-record-type box-type (box value) box? (value box-value))',
      '(define-record-type <empty> (empty) empty?)',
      '(display (pretty-string (box (box "text")) 2))',
      '(display (pretty-string (vector (empty) (list (empty)) (cons (empty) 7))))',
      '(display (pretty-string <empty>))',
      '(display (box 1))',
    ];
    assert.equal(await typeLines(typed, { compiled, lib: true }),
      '> > > > #box-type(\n    value: #box-type(\n      value: "text"\n    )\n  )> ' +
       '#(\n  #empty(),\n  (\n    #empty()\n  ),\n  (#empty() . 7)\n)> #<record-type empty>> #<box-type>> ');
  });
  await check(`${name}: display-only Lisp syntax and physical wrap spans`, async () => {
    const text=await typeLines([
      "(require 'pretty)",
      '(unless (equal? (pretty-syntax "(+ 2 #f \\"hi\\")") \'((0 1 paren) (1 2 symbol) (3 4 number) (5 7 literal) (8 12 string) (12 13 paren))) (error "pretty lexical oracle"))',
      '(unless (equal? (pretty-text-rows "\\"a\\nb\\"" 2) \'(("\\"a" ((0 2 string))) ("b\\"" ((0 2 string))))) (error "pretty multi-line spans"))',
      '(unless (equal? (pretty-rows 5) \'(("5" ((0 1 number))))) (error "pretty default colored rows"))',
      '(unless (equal? (pretty-rows "text" 3) \'(("\\"te" ((0 3 string))) ("xt\\"" ((0 3 string))))) (error "pretty value wrapping"))',
      '(display "PRETTY_SYNTAX_OK")',
    ],{compiled,lib:true});
    assert.ok(!text.includes('error:'),text);assert.ok(text.includes('PRETTY_SYNTAX_OK'),text);
  });
  await check(`${name}: syntax API refuses bounds without evaluating source`, async () => {
    const text=await typeLines([
      "(require 'pretty)",
      '(define pretty-probe 0)',
      '(pretty-syntax "(set! pretty-probe 99)")',
      '(unless (= pretty-probe 0) (error "syntax evaluated code"))',
      '(unless (guard (e ((error-object? e) #t)) (pretty-text-rows "x" 0) #f) (error "width accepted"))',
      '(unless (guard (e ((error-object? e) #t)) (pretty-syntax (make-string 8193 #\\x)) #f) (error "size accepted"))',
      '(unless (guard (e ((error-object? e) #t)) (pretty-rows 5 20 -1) #f) (error "indent accepted"))',
      '(display "PRETTY_BOUNDS_OK")',
    ],{compiled,lib:true});
    assert.ok(!text.includes('error:'),text);assert.ok(text.includes('PRETTY_BOUNDS_OK'),text);
  });
}

report();
