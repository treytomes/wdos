/** The standard-library color record in the reference and compiled evaluators. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createCog, evaluate } from '../src/cog/index.js';
import { Record, sym } from '../src/cog/values.js';
import { color as palette } from '../src/display/color.js';
import { typeLines } from './cog-transcripts.mjs';
import { check, group, report } from './paces-fixtures.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

group('standard color record');

await check('the reference uses a real record with a private canonical type', () => {
  const interp = createCog({ readFile: (path) => readFileSync(join(ROOT, path), 'utf8') });
  const result = evaluate(interp, '(color 1 2 3)');
  assert.equal(result.error, null);
  assert.ok(result.value instanceof Record);
  assert.deepEqual(result.value.fields, [1n, 2n, 3n, 255n]);
  assert.equal(result.value.type, interp.globals.get(sym('%color-type'))?.value);
  assert.equal(interp.globals.has(sym('<color>')), false, 'the raw type is lexical, not a public global');
  assert.equal(interp.globals.has(sym('red')), false, 'the palette does not add unqualified color names');
});

const invalid = [
  '(color 1 2)',
  '(color 1 2 3 4 5)',
  '(color -1 2 3)',
  '(color 1 256 3)',
  '(color 1 2 100000000000000000000)',
  '(color 1 2 3 -1)',
  '(color 1.0 2 3)',
  '(color 1 1/2 3)',
  '(color 1 2 3 255.0)',
  '(color #f 2 3)',
  '(color "red" 2 3)',
  '(color-red #f)',
  '(color-green "green")',
  '(color-blue 42)',
  '(color-alpha (vector 1 2 3 4))',
  '(color=? (color 1 2 3) #f)',
  '(color=? #f (color 1 2 3))',
];

for (const compiled of [false, true]) {
  const name = compiled ? 'compiled' : 'reference';
  await check(`${name}: construction, accessors, printing and equality use RGBA records`, async () => {
    const typed = [
      '(define c (color 1 2 3))',
      '(list (color? c) (color-red c) (color-green c) (color-blue c) (color-alpha c))',
      '(color 255 0 0 128)',
      '(list (color? #f) (color? (vector 1 2 3 255)))',
      '(list (eq? c c) (eq? c (color 1 2 3)) (eqv? c (color 1 2 3)) (equal? c (color 1 2 3)) (color=? c (color 1 2 3)))',
      '(list (color=? c (color 9 2 3)) (color=? c (color 1 9 3)) (color=? c (color 1 2 9)) (color=? c (color 1 2 3 9)))',
      '(list (color-alpha (color 0 0 0 0)) (color-alpha (color 255 255 255)) (color-red (color 4/2 0 0)))',
    ];
    const want = [
      '> > (#t 1 2 3 255)',
      '> #<color>',
      '> (#f #f)',
      '> (#t #f #f #f #t)',
      '> (#f #f #f #f)',
      '> (0 255 2)',
      '> ',
    ].join('\n');
    assert.equal(await typeLines(typed, { compiled }), want);
  });

  await check(`${name}: invalid channels, arities and non-colors raise recoverable errors`, async () => {
    const typed = invalid.map((form) => `(guard (e (#t #t)) (begin ${form} #f))`);
    typed.push('(color-red (color 7 8 9))');
    assert.equal(await typeLines(typed, { compiled }), `${'> #t\n'.repeat(invalid.length)}> 7\n> `);
  });

  await check(`${name}: the palette matches the display system, with no reload on require`, async () => {
    const names = Object.keys(palette).map((key) => `color:${key === 'clear' ? 'transparent' :
      key.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)}`);
    const expected = Object.values(palette).map((c) => `(${c.r} ${c.g} ${c.b} ${c.a})`).join(' ');
    const typed = [
      '(define saved-red color:red)',
      '(define c (color 1 2 3))',
      "(require 'color)",
      '(list (eq? saved-red color:red) (color? c) (color=? c (color 1 2 3)))',
      `(map (lambda (c) (list (color-red c) (color-green c) (color-blue c) (color-alpha c))) (list ${names.join(' ')}))`,
    ];
    // Deliberately no /lib files in the compiled machine: require must be a
    // no-op because color is already in the runtime, not a second record type.
    assert.equal(await typeLines(typed, { compiled }), `> > > > (#t #t #t)\n> (${expected})\n> `);
  });

  await check(`${name}: colors have no setters and cannot be confused with another record type`, async () => {
    const typed = [
      '(define c (color 1 2 3))',
      '(guard (e (#t #t)) (set! (color-red c) 99) #f)',
      '(list (color-red c) (color-green c) (color-blue c) (color-alpha c))',
      '(define-record-type <other-color> (other-color r g b a) other-color? (r other-r) (g other-g) (b other-b) (a other-a))',
      '(color? (other-color 1 2 3 255))',
      '(guard (e (#t #t)) (color-red (other-color 1 2 3 255)) #f)',
    ];
    assert.equal(await typeLines(typed, { compiled }), '> > #t\n> (1 2 3 255)\n> > #f\n> #t\n> ');
  });

  await check(`${name}: redefining public names leaves the library's own operations intact`, async () => {
    const typed = [
      '(define c (color 1 2 3))',
      '(define color? (lambda (x) #f))',
      '(color-red c)',
      '(define color-red (lambda (x) 999))',
      '(color=? c (color 1 2 3))',
      '(color-alpha c)',
    ];
    assert.equal(await typeLines(typed, { compiled }), '> > > 1\n> > #t\n> 255\n> ');
  });
}

report();
