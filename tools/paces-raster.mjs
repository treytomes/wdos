/** (require 'raster): rasters, paths, transforms and fills in both evaluators (TODO.md, Track I, I6; docs/raster.md). */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { typeLines } from './cog-transcripts.mjs';
import { check, group, report } from './paces-fixtures.mjs';

/**
 * Each expression's written value, or (error "message"), after (require 'raster)
 * and the setup lines, in one session.
 * @param {string[]} expressions Lisp expressions
 * @param {boolean} compiled which evaluator
 * @param {string[]} [setup] lines typed first
 * @param {{ boot?: boolean }} [options] typeLines options
 * @returns {Promise<string[]>} one printed result each
 */
async function values(expressions, compiled, setup = [], options = {}) {
  const lines = ["(require 'raster)", ...setup, ...expressions.map((e) =>
    `(begin (display "\u0002") (write (guard (e (#t (list 'error (error-object-message e)))) ${e})) (display "\u0001"))`)];
  const printed = await typeLines(lines, { compiled, lib: true, ...options });
  const parts = printed.split('\u0001').slice(0, -1).map((p) => p.slice(p.indexOf('\u0002') + 1));
  assert.equal(parts.length, expressions.length, printed);
  return parts;
}

/**
 * Checks [expression, printed] pairs.
 * @param {[string, string][]} cases expressions and what each prints
 * @param {boolean} compiled which evaluator
 * @param {string[]} [setup] lines typed first
 */
async function expect(cases, compiled, setup = []) {
  const got = await values(cases.map(([e]) => e), compiled, setup);
  cases.forEach(([e, want], k) => assert.equal(got[k], want, e));
}

// Helpers typed first: a pixel as a list, a raster's straight RGBA as a list,
// and a 32x32 scene with no rotations, skews or arcs.
const HELPERS = [
  '(define (px r x y) (let ((c (raster-pixel r x y))) (and c (list (color-red c) (color-green c) (color-blue c) (color-alpha c)))))',
  '(define (bytes r) (let ((b (raster-rgba r))) (let loop ((k (- (bytevector-length b) 1)) (out (quote ()))) (if (< k 0) out (loop (- k 1) (cons (bytevector-u8-ref b k) out))))))',
  '(define (alphas r) (let loop ((y 0) (out (quote ()))) (if (= y (raster-height r)) (reverse out) (loop (+ y 1) (cons (let row ((x 0) (s (quote ()))) (if (= x (raster-width r)) (reverse s) (row (+ x 1) (cons (color-alpha (raster-pixel r x y)) s)))) out)))))',
  "(define star '((M 16 2) (L 24 30) (L 2 10) (L 30 10) (L 8 30) (Z)))",
  `(define (scene) (let ((r (make-raster 32 32 (color 10 20 30 40))))
     (raster-fill! r (rect-path 1.25 1.5 9.5 7) (color 200 40 40))
     (raster-fill! r star (color 30 160 60 200) 'rule 'evenodd)
     (raster-fill! r '((M 2 30) (Q 16 0 30 30) (Z)) (color 40 40 220) 'opacity 0.5)
     (raster-fill! r '((M 0 0) (C 32 0 0 32 32 32) (L 32 0) (Z)) (color 250 250 0 128) 'transform (transform-scale (transform-translate (transform-identity) 1 0.5) 0.75 0.875))
     (raster-fill! r (polygon-path '((3 20) (12 17) (9 28))) (color 0 0 0) 'crisp #t)
     (raster-stroke! r star (color 90 20 120 220) 1.5 'join 'round)
     (raster-stroke! r '((M 2 2) (L 28 6) (L 6 26)) (color 200 200 200) 2 'cap 'square 'miter-limit 10)
     (raster-stroke! r '((M 4 28) (Q 16 16 28 28)) (color 250 120 0) 3 'cap 'round 'join 'bevel 'opacity 0.75)
     r))`,
];

group('raster fills');

/** @type {Record<string, string>} */
const scenes = {};
for (const compiled of [false, true]) {
  const vm = compiled ? 'compiled' : 'reference';

  await check(`I6 ${vm}: rasters, coverage, rules, crisp, opacity and transforms`, async () => {
    await expect([
      // Whole pixels inside integer edges, nothing outside.
      ['(let ((r (make-raster 8 8))) (raster-fill! r (rect-path 2 2 4 4) (color 255 0 0)) (list (px r 1 1) (px r 2 2) (px r 5 5) (px r 6 6)))',
        '((0 0 0 0) (255 0 0 255) (255 0 0 255) (0 0 0 0))'],
      // Half a pixel: 8 of 16 samples, alpha 127.5 rounds up.
      ['(let ((r (make-raster 2 1))) (raster-fill! r (rect-path 0.5 0 1 1) (color 0 0 255)) (list (px r 0 0) (px r 1 0)))',
        '((0 0 255 128) (0 0 255 128))'],
      // A quarter pixel in each direction: 4 of 16, 63.75 to 64; crisp misses the centre.
      // Pixels are stored premultiplied, as browsers store them, so a faint
      // pixel's color is coarse: 9 at a quarter is 2, which reads back as 8.
      ['(let ((r (make-raster 1 1))) (raster-fill! r (rect-path 0 0 0.5 0.5) (color 9 9 9)) (px r 0 0))', '(8 8 8 64)'],
      ['(let ((r (make-raster 1 1))) (raster-fill! r (rect-path 0 0 0.5 0.5) (color 9 9 9) \'crisp #t) (px r 0 0))', '(0 0 0 0)'],
      ['(let ((r (make-raster 1 1))) (raster-fill! r (rect-path 0 0 0.6 0.6) (color 9 9 9) \'crisp #t) (px r 0 0))', '(9 9 9 255)'],
      // Nonzero fills the star's centre; even-odd leaves it empty.
      ['(let ((r (make-raster 32 32))) (raster-fill! r star (color 1 2 3)) (px r 16 15))', '(1 2 3 255)'],
      ['(let ((r (make-raster 32 32))) (raster-fill! r star (color 1 2 3) \'rule \'evenodd) (list (px r 16 15) (px r 16 6)))', '((0 0 0 0) (1 2 3 255))'],
      // Opacity multiplies alpha; source-over onto opaque keeps alpha 255.
      ['(let ((r (make-raster 1 1 (color 0 0 0)))) (raster-fill! r (rect-path 0 0 1 1) (color 255 255 255) \'opacity 0.5) (px r 0 0))', '(128 128 128 255)'],
      ['(let ((r (make-raster 1 1))) (raster-fill! r (rect-path 0 0 1 1) (color 200 100 50 100)) (raster-fill! r (rect-path 0 0 1 1) (color 200 100 50 100)) (px r 0 0))',
        '(200 100 51 161)'],
      // A scaled rectangle is the rectangle at the scaled size, pixel for pixel.
      ['(let ((a (make-raster 8 8)) (b (make-raster 8 8))) (raster-fill! a (rect-path 1 1 2 2) (color 5 6 7) \'transform (transform-scale (transform-identity) 2)) (raster-fill! b (rect-path 2 2 4 4) (color 5 6 7)) (equal? (bytes a) (bytes b)))', '#t'],
      ['(let ((a (make-raster 8 8)) (b (make-raster 8 8))) (raster-fill! a (rect-path 0 0 2 2) (color 5 6 7) \'transform (transform-translate (transform-identity) 3 1)) (raster-fill! b (rect-path 3 1 2 2) (color 5 6 7)) (equal? (bytes a) (bytes b)))', '#t'],
      // A circle's coverage sums to its area, less its chords' cut (about 2 of 314); crisp stays 0 or 255.
      ['(let ((r (make-raster 32 32))) (raster-fill! r (circle-path 16 16 10) (color 0 0 0)) (let ((s (apply + (map (lambda (row) (apply + row)) (alphas r))))) (< (abs (- (/ s 255.) (* 100 3.141592653589793))) 3)))', '#t'],
      ['(let ((r (make-raster 32 32))) (raster-fill! r (circle-path 16 16 10) (color 0 0 0) \'crisp #t) (every (lambda (row) (every (lambda (a) (or (= a 0) (= a 255))) row)) (alphas r)))', '#t'],
      // Shapes off the raster or empty draw nothing and are not errors.
      ['(let ((r (make-raster 4 4))) (raster-fill! r (rect-path -10 -10 5 5) (color 1 1 1)) (raster-fill! r (quote ()) (color 1 1 1)) (raster-fill! r (rect-path 0 0 0 4) (color 1 1 1)) (apply + (bytes r)))', '0'],
      // Clear, straight alpha out, and raster-draw!.
      ['(let ((r (make-raster 2 1 (color 255 0 0 128)))) (list (px r 0 0) (raster-width r) (raster-height r) (raster? r) (raster? 5) (raster-pixel r 2 0)))', '((255 0 0 128) 2 1 #t #f #f)'],
      ['(let ((r (make-raster 2 1 (color 255 0 0)))) (raster-clear! r) (list (px r 0 0) (begin (raster-clear! r (color 1 2 3)) (px r 1 0))))', '((0 0 0 0) (1 2 3 255))'],
      ['(let ((d (make-raster 3 3 (color 0 0 255))) (s (make-raster 2 2 (color 255 0 0 128)))) (raster-draw! d s 2 -1) (raster-draw! d s -1 2 0.5) (list (px d 0 0) (px d 2 0) (px d 0 2) (px d 1 1)))',
        '((0 0 255 255) (128 0 127 255) (64 0 191 255) (0 0 255 255))'],
      ['(bytes (let ((r (make-raster 1 1))) (raster-fill! r (rect-path 0 0 1 1) (color 90 180 30 0)) r))', '(0 0 0 0)'],
    ], compiled, HELPERS);
  });

  await check(`I6 ${vm}: paths, builders and transforms`, async () => {
    await expect([
      ['(rect-path 1 2 3 4)', '((M 1 2) (L 4 2) (L 4 6) (L 1 6) (Z))'],
      // As SVG's rect: ry defaults to rx, then each is clamped to its own half side.
      ['(rect-path 0 0 10 4 3)', '((M 3 0) (L 7 0) (A 3 2 0 0 1 10 2) (L 10 2) (A 3 2 0 0 1 7 4) (L 3 4) (A 3 2 0 0 1 0 2) (L 0 2) (A 3 2 0 0 1 3 0) (Z))'],
      ['(rect-path 0 0 0 5)', '()'],
      ['(circle-path 5 5 2)', '((M 7 5) (A 2 2 0 1 1 3 5) (A 2 2 0 1 1 7 5) (Z))'],
      ['(ellipse-path 0 0 0 3)', '()'],
      ['(polyline-path \'((0 0) #(1 2) (3 4)))', '((M 0 0) (L 1 2) (L 3 4))'],
      ['(polygon-path #((0 0) (1 1)))', '((M 0 0) (L 1 1) (Z))'],
      ['(path-append (rect-path 0 0 1 1) \'((M 5 5) (L 6 6)))', '((M 0 0) (L 1 0) (L 1 1) (L 0 1) (Z) (M 5 5) (L 6 6))'],
      ['(transform-identity)', '#(1 0 0 1 0 0)'],
      ['(transform-point (transform-scale (transform-translate (transform-identity) 10 20) 2 3) 1 1)', '(12.0 23.0)'],
      ['(transform-multiply #(2 0 0 2 0 0) #(1 0 0 1 5 6))', '#(2 0 0 2 10 12)'],
      ['(map (lambda (v) (/ (round (* v 1000)) 1000)) (transform-point (transform-rotate (transform-identity) 90) 1 0))', '(0.0 1.0)'],
      ['(map (lambda (v) (/ (round (* v 1000)) 1000)) (transform-point (transform-rotate (transform-identity) 90 5 5) 6 5))', '(5.0 6.0)'],
      ['(map (lambda (v) (/ (round (* v 1000)) 1000)) (transform-point (transform-skew-x (transform-identity) 45) 0 2))', '(2.0 2.0)'],
      ['(map (lambda (v) (/ (round (* v 1000)) 1000)) (transform-point (transform-skew-y (transform-identity) 45) 2 0))', '(2.0 2.0)'],
      // A half circle covers half the disc's area, less what its chords cut off
      // (flattened within 1/8 pixel: radius 8 loses about 1.5 of 100.5).
      ['(let ((r (make-raster 20 20))) (raster-fill! r \'((M 2 10) (A 8 8 0 0 1 18 10) (Z)) (color 0 0 0)) (let ((s (apply + (map (lambda (row) (apply + row)) (alphas r))))) (< (abs (- (/ s 255.) (* 32 3.141592653589793))) 2)))', '#t'],
      // An arc too small for its ends grows to fit them, as SVG says.
      ['(let ((r (make-raster 20 20))) (raster-fill! r \'((M 2 10) (A 1 1 0 0 1 18 10) (Z)) (color 0 0 0)) (> (color-alpha (raster-pixel r 10 5)) 200))', '#t'],
    ], compiled, HELPERS);
  });

  await check(`I6 ${vm}: every argument and bound is refused before anything is drawn`, async () => {
    const setup = [...HELPERS, '(define r (make-raster 4 4))'];
    const bad = [
      ['(make-raster 0 1)', 'make-raster: at most 4096 pixels on each side and 4194304 in all'],
      ['(make-raster 4097 1)', 'make-raster: at most 4096 pixels on each side and 4194304 in all'],
      ['(make-raster 4096 1025)', 'make-raster: at most 4096 pixels on each side and 4194304 in all'],
      ['(make-raster 2.0 2)', 'make-raster: at most 4096 pixels on each side and 4194304 in all'],
      ['(make-raster 1 1 \'red)', 'make-raster: expected a color'],
      ['(raster-fill! r \'((L 1 1)) (color 1 1 1))', 'raster-fill!: a path starts with M'],
      ['(raster-fill! r \'((M 1)) (color 1 1 1))', 'raster-fill!: M takes 2 numbers'],
      ['(raster-fill! r \'((M 0 0) (X 1 1)) (color 1 1 1))', 'raster-fill!: not a path command'],
      ['(raster-fill! r \'((M 0 0) (L +inf.0 1)) (color 1 1 1))', 'raster-fill!: expected a finite real number'],
      ['(raster-fill! r \'((M 0 0) (A 1 1 0 2 0 3 3)) (color 1 1 1))', 'raster-fill!: an arc flag is 0 or 1'],
      ['(raster-fill! r \'((M 0 0) (Z 1)) (color 1 1 1))', 'raster-fill!: Z takes no numbers'],
      ['(raster-fill! r (rect-path 0 0 4 4) (color 1 1 1) \'rule \'winding)', 'raster-fill!: rule is nonzero or evenodd'],
      ['(raster-fill! r (rect-path 0 0 4 4) (color 1 1 1) \'opacity 2)', 'raster-fill!: opacity must be a real from 0 to 1'],
      ['(raster-fill! r (rect-path 0 0 4 4) (color 1 1 1) \'crisp 1)', 'raster-fill!: crisp is #t or #f'],
      ['(raster-fill! r (rect-path 0 0 4 4) (color 1 1 1) \'transform #(1 0 0 1 0))', 'raster-fill!: a transform is a vector of six finite reals'],
      ['(raster-fill! r (rect-path 0 0 4 4) (color 1 1 1) \'shade 1)', 'raster-fill!: unknown option'],
      ['(raster-fill! r (rect-path 0 0 4 4) (color 1 1 1) \'crisp #t \'crisp #f)', 'raster-fill!: an option given twice'],
      ['(raster-fill! r (rect-path 0 0 4 4) (color 1 1 1) \'crisp)', 'raster-fill!: options are name and value pairs'],
      ['(raster-fill! r (rect-path 0 0 4 4) \'black)', 'raster-fill!: expected a color'],
      ['(raster-fill! 5 (rect-path 0 0 4 4) (color 1 1 1))', 'raster-fill!: not a raster'],
      ['(raster-fill! r (cons (list \'M 0 0) (let loop ((k 0) (out (quote ()))) (if (= k 65536) out (loop (+ k 1) (cons (list \'L 1 1) out))))) (color 1 1 1))', 'raster-fill!: more than 65536 path commands'],
      ['(raster-fill! r \'((M 0 0) (C 1e13 0 -1e13 1e13 0 0)) (color 1 1 1))', 'raster-fill!: more than 262144 vertices once flattened'],
      ['(raster-draw! r r 0.5 0)', 'raster-draw!: expected exact integer coordinates'],
      ['(raster-draw! r r 0 0 -1)', 'raster-draw!: opacity must be a real from 0 to 1'],
      ['(raster-pixel r 1.5 0)', 'raster-pixel: expected exact integer coordinates'],
      ['(rect-path 0 0 -1 2)', 'rect-path: a negative width or height'],
      ['(polygon-path \'((1 2 3)))', 'polygon-path: a point is (x y)'],
      ['(transform-rotate (transform-identity) 10 5)', 'transform-rotate: a centre is two numbers, cx and cy'],
    ];
    const got = await values(bad.map(([e]) => `(begin ${e} 'drawn)`), compiled, setup);
    bad.forEach(([e, message], k) => assert.equal(got[k], `(error ${JSON.stringify(message)})`, e));
    // A path refused at its last command leaves no partial drawing.
    const [untouched] = await values(['(apply + (bytes r))'], compiled, [...setup, "(guard (e (#t #f)) (raster-fill! r '((M 0 0) (L 4 0) (L 4 4) (X)) (color 1 1 1)))"]);
    assert.equal(untouched, '0', 'a refused fill leaves no partial drawing');
  });

  await check(`I7 ${vm}: strokes, joins, caps, the miter limit, transforms and overlap`, async () => {
    await expect([
      // A one-unit crisp stroke centred on half pixels is exactly one pixel wide:
      // the square ring between two filled squares.
      ['(let ((a (make-raster 12 12)) (b (make-raster 12 12))) (raster-stroke! a (rect-path 2.5 2.5 7 7) (color 1 2 3) 1 \'crisp #t) (raster-fill! b (path-append (rect-path 2 2 8 8) (rect-path 3 3 6 6)) (color 1 2 3) \'rule \'evenodd \'crisp #t) (equal? (bytes a) (bytes b)))', '#t'],
      // Anti-aliased too: a 2-wide stroke on whole numbers is two whole pixels.
      ['(let ((a (make-raster 12 4)) (b (make-raster 12 4))) (raster-stroke! a \'((M 1 2) (L 11 2)) (color 9 8 7) 2) (raster-fill! b (rect-path 1 1 10 2) (color 9 8 7)) (equal? (bytes a) (bytes b)))', '#t'],
      // Caps: butt stops at the end, square goes half the width past it, round rounds it.
      ['(let ((r (make-raster 12 4))) (raster-stroke! r \'((M 2 2) (L 10 2)) (color 0 0 0) 2) (list (px r 1 1) (px r 2 1) (px r 9 1) (px r 10 1)))', '((0 0 0 0) (0 0 0 255) (0 0 0 255) (0 0 0 0))'],
      ['(let ((r (make-raster 12 4))) (raster-stroke! r \'((M 2 2) (L 10 2)) (color 0 0 0) 2 \'cap \'square) (list (px r 0 1) (px r 1 1) (px r 10 1) (px r 11 1)))', '((0 0 0 0) (0 0 0 255) (0 0 0 255) (0 0 0 0))'],
      ['(let ((r (make-raster 12 4))) (raster-stroke! r \'((M 2 2) (L 10 2)) (color 0 0 0) 2 \'cap \'round) (list (< 0 (color-alpha (raster-pixel r 1 1)) 255) (px r 0 1)))', '(#t (0 0 0 0))'],
      // A subpath of no length: a dot with round caps, a square with square ones, nothing with butt.
      ["(let ((r (make-raster 8 8))) (raster-stroke! r '((M 4 4) (Z)) (color 0 0 0) 4 'cap 'square) (list (px r 2 2) (px r 5 5) (px r 1 1) (px r 6 6)))", '((0 0 0 255) (0 0 0 255) (0 0 0 0) (0 0 0 0))'],
      ["(let ((r (make-raster 8 8))) (raster-stroke! r '((M 4 4) (L 4 4)) (color 0 0 0) 4 'cap 'round) (list (px r 3 3) (px r 0 0)))", '((0 0 0 255) (0 0 0 0))'],
      ["(let ((r (make-raster 8 8))) (raster-stroke! r '((M 4 4) (Z)) (color 0 0 0) 4) (apply + (bytes r)))", '0'],
      // Joins at a right angle: miter fills the corner, bevel cuts it, round rounds it.
      ["(let ((r (make-raster 12 12))) (raster-stroke! r '((M 2 10) (L 10 10) (L 10 2)) (color 0 0 0) 4 'join 'miter 'crisp #t) (px r 11 11))", '(0 0 0 255)'],
      ["(let ((r (make-raster 12 12))) (raster-stroke! r '((M 2 10) (L 10 10) (L 10 2)) (color 0 0 0) 4 'join 'bevel 'crisp #t) (px r 11 11))", '(0 0 0 0)'],
      ["(let ((r (make-raster 12 12))) (raster-stroke! r '((M 2 10) (L 10 10) (L 10 2)) (color 0 0 0) 4 'join 'round) (list (< 0 (color-alpha (raster-pixel r 11 11)) 255) (px r 9 9)))", '(#t (0 0 0 255))'],
      // The miter limit: a sharp apex's miter (ratio 1/sin(14 degrees), about 4.1) is cut to a bevel at 4, kept at 5.
      ["(let ((r (make-raster 20 40))) (raster-stroke! r '((M 6.5 38) (L 10.5 22) (L 14.5 38)) (color 0 0 0) 2 'miter-limit 4 'crisp #t) (px r 10 19))", '(0 0 0 0)'],
      ["(let ((r (make-raster 20 40))) (raster-stroke! r '((M 6.5 38) (L 10.5 22) (L 14.5 38)) (color 0 0 0) 2 'miter-limit 5 'crisp #t) (px r 10 19))", '(0 0 0 255)'],
      // A scale scales the width: width 1 scaled by 2 is width 2.
      ["(let ((a (make-raster 16 16)) (b (make-raster 16 16))) (raster-stroke! a (rect-path 1 1 6 6) (color 4 5 6) 1 'transform (transform-scale (transform-identity) 2)) (raster-stroke! b (rect-path 2 2 12 12) (color 4 5 6) 2) (equal? (bytes a) (bytes b)))", '#t'],
      // Overlap is painted once: a line drawn back over itself at half opacity is half, not three quarters.
      ["(let ((r (make-raster 12 4))) (raster-stroke! r '((M 1 2) (L 11 2) (L 1 2)) (color 0 0 0) 2 'opacity 0.5) (px r 5 1))", '(0 0 0 128)'],
      // A closed shape has a join at its start, not caps.
      ["(let ((r (make-raster 12 12))) (raster-stroke! r (polygon-path '((2 2) (10 2) (10 10) (2 10))) (color 0 0 0) 2 'crisp #t) (list (px r 1 1) (px r 0 0)))", '((0 0 0 255) (0 0 0 0))'],
      // Width zero draws nothing; a curve strokes smoothly.
      ["(let ((r (make-raster 8 8))) (raster-stroke! r (rect-path 1 1 5 5) (color 0 0 0) 0) (apply + (bytes r)))", '0'],
      ["(let ((r (make-raster 32 32))) (raster-stroke! r (circle-path 16 16 10) (color 0 0 0) 2) (list (px r 16 16) (px r 16 6) (px r 26 16)))", '((0 0 0 0) (0 0 0 255) (0 0 0 255))'],
    ], compiled, HELPERS);
  });

  await check(`I7 ${vm}: a stroke's arguments are refused before anything is drawn`, async () => {
    const setup = [...HELPERS, '(define r (make-raster 4 4))'];
    const bad = [
      ['(raster-stroke! r (rect-path 0 0 4 4) (color 1 1 1) -1)', 'raster-stroke!: width must be a finite real of at least 0'],
      ['(raster-stroke! r (rect-path 0 0 4 4) (color 1 1 1) +nan.0)', 'raster-stroke!: width must be a finite real of at least 0'],
      ["(raster-stroke! r (rect-path 0 0 4 4) (color 1 1 1) 1 'join 'sharp)", 'raster-stroke!: join is miter, round or bevel'],
      ["(raster-stroke! r (rect-path 0 0 4 4) (color 1 1 1) 1 'cap 'flat)", 'raster-stroke!: cap is butt, round or square'],
      ["(raster-stroke! r (rect-path 0 0 4 4) (color 1 1 1) 1 'miter-limit 0.5)", 'raster-stroke!: miter-limit must be a finite real of at least 1'],
      ["(raster-stroke! r (rect-path 0 0 4 4) (color 1 1 1) 1 'rule 'evenodd)", 'raster-stroke!: unknown option'],
      ["(raster-stroke! r (rect-path 0 0 4 4) (color 1 1 1) 1 'opacity 1.5)", 'raster-stroke!: opacity must be a real from 0 to 1'],
      ["(raster-stroke! r (rect-path 0 0 4 4) (color 1 1 1) 1 'crisp 'yes)", 'raster-stroke!: crisp is #t or #f'],
      ["(raster-stroke! r '((M 0 0) (L 1)) (color 1 1 1) 1)", 'raster-stroke!: L takes 2 numbers'],
      ["(raster-stroke! r '((M 0 0) (L 1 1)) 'black 1)", 'raster-stroke!: expected a color'],
      ["(raster-stroke! 'r '((M 0 0) (L 1 1)) (color 1 1 1) 1)", 'raster-stroke!: not a raster'],
      ["(raster-stroke! r (cons '(M 0 0) (let loop ((k 0) (out '())) (if (= k 40000) out (loop (+ k 1) (cons (if (even? k) '(L 0 0.5) '(L 0.5 0)) out))))) (color 1 1 1) 1 'join 'round)", 'raster-stroke!: more than 262144 vertices once outlined'],
    ];
    const got = await values(bad.map(([e]) => `(begin ${e} 'drawn)`), compiled, setup);
    bad.forEach(([e, message], k) => assert.equal(got[k], `(error ${JSON.stringify(message)})`, e));
    const [untouched] = await values(['(apply + (bytes r))'], compiled, setup);
    assert.equal(untouched, '0');
  });

  await check(`I6 ${vm}: the same scene, to compare the evaluators`, async () => {
    const [printed = ''] = await values(['(bytes (scene))'], compiled, HELPERS);
    scenes[vm] = printed;
    assert.ok(printed.startsWith('('), printed);
  });
}

await check('I6 and I7: both evaluators draw exactly the same pixels without rotations, skews or arcs, strokes included', async () => {
  assert.equal(scenes.reference, scenes.compiled);
});

await check('I6: with rotations and arcs, the evaluators differ by at most one unit a channel', async () => {
  const draw = ["(let ((r (make-raster 32 32))) (raster-fill! r (rect-path 6 6 20 12 4) (color 200 100 50) 'transform (transform-rotate (transform-identity) 30 16 16)) (raster-fill! r (ellipse-path 16 16 9 5) (color 20 120 220 180) 'transform (transform-skew-x (transform-identity) 15)) (bytes r))"];
  const [reference] = await values(draw, false, HELPERS);
  const [compiled] = await values(draw, true, HELPERS);
  const a = (reference ?? '').slice(1, -1).split(' ').map(Number), b = (compiled ?? '').slice(1, -1).split(' ').map(Number);
  assert.equal(a.length, 32 * 32 * 4);
  assert.equal(b.length, a.length);
  assert.ok(a.every((v, k) => Math.abs(v - (b[k] ?? -9)) <= 1), 'every channel within one unit');
});

await check('I6 compiled: a raster, its paths and transforms survive a session image; its image refuses one', async () => {
  const text = await typeLines(["(require 'raster)",
    '(define r (make-raster 2 1 (color 1 2 3 4)))',
    "(define p (rect-path 0 0 1 1))",
    '(define m (transform-scale (transform-identity) 2))',
    '(define im (raster->image r))',
    '(guard (e (#t (display "refused: ") (display (error-object-message e)) (newline))) (save "/tmp/raster.wdimg"))',
    '(begin (release-image! im) (set! im #f))',
    '(save "/tmp/raster.wdimg")',
    '(set! r #f)',
    '(restore "/tmp/raster.wdimg")',
    "(list (raster? r) (raster-width r) (color-alpha (raster-pixel r 1 0)) p m)",
  ], { compiled: true, boot: true, lib: true });
  assert.match(text, /refused: save: cannot save a graphics handle/u, text);
  assert.match(text, /\(#t 2 4 \(\(M 0 0\) \(L 1 0\) \(L 1 1\) \(L 0 1\) \(Z\)\) #\(2(?:\.0)? 0(?:\.0)? 0(?:\.0)? 2(?:\.0)? 0(?:\.0)? 0(?:\.0)?\)\)/u, text);
});

// Chapter 19's typed examples: each ```lisp block with "> " lines is one
// session, and what follows each typed line is what the prompt prints.
const chapter = readFileSync(join(dirname(dirname(fileURLToPath(import.meta.url))), 'docs/manual/19-raster-drawing.md'), 'utf8');
const sessions = [...chapter.matchAll(/```lisp\n([\s\S]*?)\n```/gu)]
  .map((m) => /** @type {string} */ (m[1]).split('\n'))
  .filter((lines) => lines[0]?.startsWith('> '));
for (const compiled of [false, true]) {
  await check(`I6 ${compiled ? 'compiled' : 'reference'}: chapter 19's examples print what the chapter shows`, async () => {
    assert.ok(sessions.length >= 5, 'the chapter has its typed examples');
    for (const lines of sessions) {
      assert.equal(lines[0], "> (require 'raster)", 'each session starts by requiring the library');
      const typed = lines.filter((l) => l.startsWith('> ')).map((l) => l.slice(2));
      const printed = await typeLines(typed, { compiled, lib: true });
      const expected = lines.map((l) => (l.startsWith('> ') ? '> ' : `${l}\n`)).join('') + '> ';
      assert.equal(printed.trimEnd(), expected.trimEnd(), typed.join('\n'));
    }
  });
  await check(`I6 ${compiled ? 'compiled' : 'reference'}: chapter 19's slime draws and becomes an image`, async () => {
    const block = /** @type {string} */ (chapter.match(/```lisp\n(\(require 'raster\)[\s\S]*?)\n```/u)?.[1]);
    const lines = block.split('\n').map((l) => l.replace(/;.*$/u, '').trim()).filter(Boolean);
    const printed = await typeLines([...lines, "(list (color-alpha (raster-pixel r 8 12)) (color-alpha (raster-pixel r 9 10)) (color-red (raster-pixel r 6 10)) (color-alpha (raster-pixel r 0 0)))", '(release-image! slime-image)'], { compiled, lib: true });
    assert.match(printed, /\(255 255 0 0\)/u, printed);
    assert.doesNotMatch(printed, /error/u, printed);
  });
}

report();
