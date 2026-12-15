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
}

report();
