/** (require 'svg): reading, validation and rendering in both evaluators (TODO.md, Track I, I8 and I9; docs/svg.md). */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { typeLines } from './cog-transcripts.mjs';
import { check, group, report } from './paces-fixtures.mjs';
import { COG_IMAGES, imagePath } from '../src/cog/images.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const FILES = {
  '/home/slime.svg': readFileSync(join(ROOT, 'tools/fixtures/xml/inkscape-slime.svg'), 'utf8'),
  '/home/grass.svg': readFileSync(join(ROOT, 'tools/fixtures/xml/illustrator-grass.svg'), 'utf8'),
};

// Colors print as records; show writes them as (color r g b a) so results compare as text.
const SHOW = "(define (show d) (cond ((color? d) (list 'color (color-red d) (color-green d) (color-blue d) (color-alpha d))) ((pair? d) (cons (show (car d)) (show (cdr d)))) ((vector? d) (list->vector (map show (vector->list d)))) (else d)))";
// A document holding one element, its body given.
const doc = (/** @type {string} */ body, root = "viewBox='0 0 10 10'") =>
  `(string->svg "<svg xmlns='http://www.w3.org/2000/svg' ${root}>${body}</svg>")`;
// The first node's fields.
const fields = (/** @type {string} */ body) => `(show (cadr (list-ref ${doc(body)} 4)))`;

/**
 * Each expression's written value, or (error "message").
 * @param {string[]} expressions Lisp expressions
 * @param {boolean} compiled which evaluator
 * @returns {Promise<string[]>} one printed result each
 */
async function values(expressions, compiled) {
  const lines = ["(require 'svg)", SHOW, ...expressions.map((e) =>
    `(begin (display "\u0002") (write (guard (e (#t (list 'error (error-object-message e)))) ${e})) (display "\u0001"))`)];
  const printed = await typeLines(lines, { compiled, lib: true, files: FILES });
  const parts = printed.split('\u0001').slice(0, -1).map((p) => p.slice(p.indexOf('\u0002') + 1));
  assert.equal(parts.length, expressions.length, printed);
  return parts;
}

/**
 * @param {[string, string][]} cases expressions and what each prints
 * @param {boolean} compiled which evaluator
 */
async function expect(cases, compiled) {
  const got = await values(cases.map(([e]) => e), compiled);
  cases.forEach(([e, want], k) => assert.equal(got[k], want, e));
}

group('svg validation');

await check('I8: the bundled image inventory is the folder, precached, and seeded by every host', () => {
  const files = readdirSync(join(ROOT, 'assets/images')).filter((name) => name.endsWith('.svg')).sort();
  assert.ok(files.includes('jrpg-tiles.svg'));
  assert.deepEqual(COG_IMAGES.map((path) => path.split('/').at(-1)).sort(), files);
  assert.equal(imagePath('assets/images/jrpg-tiles.svg'), '/usr/images/jrpg-tiles.svg');
  const worker = readFileSync(join(ROOT, 'public/sw.js'), 'utf8');
  for (const path of COG_IMAGES) assert.ok(worker.includes(`'./${path}'`), `${path} must be precached`);
  assert.ok(worker.includes("'./src/cog/images.js'"));
  assert.ok(readFileSync(join(ROOT, 'public/app.js'), 'utf8').includes('fetchTexts(COG_IMAGES)'));
  assert.ok(readFileSync(join(ROOT, 'tools/build-site.mjs'), 'utf8').includes("cp(join(root, 'assets', 'images')"));
  assert.ok(readFileSync(join(ROOT, 'src-vscode-ext/scripts/bundle.js'), 'utf8').includes("'assets/images'"));
  const runtime = readFileSync(join(ROOT, 'src-vscode-ext/src/runtime.mjs'), 'utf8');
  assert.ok(runtime.includes('COG_IMAGES: images') && runtime.includes('imagePath(name)'));
  assert.ok(readFileSync(join(ROOT, 'src/node/script.mjs'), 'utf8').includes('imagePath(name)'));
});

for (const compiled of [false, true]) {
  const vm = compiled ? 'compiled' : 'reference';

  await check(`I8 ${vm}: /usr/images is seeded read-only, and its tile sheet validates`, async () => {
    const text = await typeLines(['(ls "/usr/images")', "(require 'svg)", SHOW,
      '(define d (svg-load "/usr/images/jrpg-tiles.svg"))',
      '(list (car d) (cadr d) (caddr d) (cadddr d))',
      "(map (lambda (g) (cdr (assq 'id (cadr g)))) (cddr (list-ref d 4)))",
      "(show (assq 'transform (cadr (list-ref (list-ref d 4) 4))))",
      "(show (cadr (list-ref (list-ref (list-ref d 4) 3) 3)))",
      '(guard (e (#t (error-object-message e))) (call-with-output-file "/usr/images/new.svg" (lambda (p) (write-string "x" p))))',
    ], { compiled, lib: true, boot: true });
    assert.match(text, /^> jrpg-tiles\.svg\n/u, text);
    assert.match(text, /> \(wdos-svg \(format \. 1\) \(view-box 0 0 64 16\) \(preserve-aspect-ratio x-mid y-mid meet\)\)\n/u, text);
    assert.match(text, /\n> \("grass" "water" "path" "tree"\)\n/u, text);
    assert.match(text, /\n> \(transform \. #\(1 0 0 1 32\.0 0\.0\)\)\n/u, text);
    // The water's ripples: relative and T commands made absolute, style merged.
    assert.match(text, /\(\(id \. "water-ripples"\) \(d \(M 2 5\) \(Q 4 3 6 5\) \(Q 8 7 10 5\) \(M 6 11\) \(Q 8 9 10 11\) \(Q 12 13 14 11\)\) \(style \(fill \. none\) \(stroke color 159 212 255 255\) \(stroke-width \. 1\) \(stroke-linecap \. round\) \(stroke-linejoin \. round\) \(stroke-opacity \. 0\.8\)\)\)/u, text);
    assert.match(text, /read-only filesystem/u, text);
  });

  await check(`I8 ${vm}: path data made absolute and explicit`, async () => {
    const d = (/** @type {string} */ data) => `(cdr (assq 'd ${fields(`<path d='${data}'/>`)}))`;
    await expect([
      [d('M1 2 3 4 5 6'), '((M 1 2) (L 3 4) (L 5 6))'],
      [d('m1 2 3 4 5 6'), '((M 1 2) (L 4 6) (L 9 12))'],
      [d('M1,1H5V3h-2v-1'), '((M 1 1) (L 5 1) (L 5 3) (L 3 3) (L 3 2))'],
      [d('M0 0C1 1 2 2 3 3S5 5 6 6s1 1 2 2'), '((M 0 0) (C 1 1 2 2 3 3) (C 4 4 5 5 6 6) (C 7 7 7 7 8 8))'],
      [d('M0 0S1 1 2 2'), '((M 0 0) (C 0 0 1 1 2 2))'],
      [d('M0 0Q1 1 2 0T4 0t2 0'), '((M 0 0) (Q 1 1 2 0) (Q 3 -1 4 0) (Q 5 1 6 0))'],
      [d('M0 0T2 2'), '((M 0 0) (Q 0 0 2 2))'],
      [d('M1 1a2 3 30 1 0 4 5A2 2 0 0110 10'), '((M 1 1) (A 2 3 30 1 0 5 6) (A 2 2 0 0 1 10 10))'],
      [d('M2 2l1 1zl1 0'), '((M 2 2) (L 3 3) (Z) (L 3 2))'],
      [d('M.5.5-1-1e1 2E-1 +3'), '((M 0.5 0.5) (L -1 -10.0) (L 0.2 3))'],
      [d('M 1,2 L 3 , 4'), '((M 1 2) (L 3 4))'],
      [d(''), '()'],
    ], compiled);
  });

  await check(`I8 ${vm}: colors, transforms, lengths and shapes`, async () => {
    const fill = (/** @type {string} */ value) => `(cdr (assq 'fill (cdr (assq 'style ${fields(`<rect fill='${value}'/>`)}))))`;
    const transform = (/** @type {string} */ value) => `(map (lambda (v) (/ (round (* v 1000)) 1000.)) (vector->list (cdr (assq 'transform ${fields(`<g transform='${value}'/>`)}))))`;
    await expect([
      [fill('#f80'), '(color 255 136 0 255)'],
      [fill('#ff880080'), '(color 255 136 0 128)'],
      [fill('#F808'), '(color 255 136 0 136)'],
      [fill('rgb(255, 0, 10)'), '(color 255 0 10 255)'],
      [fill('rgb(100%, 50%, 0%)'), '(color 255 128 0 255)'],
      [fill('rgba(1,2,3,0.5)'), '(color 1 2 3 128)'],
      [fill('rgb(1 2 3 / 25%)'), '(color 1 2 3 64)'],
      [fill('cornflowerblue'), '(color 100 149 237 255)'],
      [fill('RebeccaPurple'), '(color 102 51 153 255)'],
      [fill('transparent'), '(color 0 0 0 0)'],
      [fill('none'), 'none'],
      [fill('currentColor'), 'current-color'],
      [transform('translate(5)'), '(1.0 0.0 0.0 1.0 5.0 0.0)'],
      [transform('translate(1,2) scale(2 3)'), '(2.0 0.0 0.0 3.0 1.0 2.0)'],
      [transform('rotate(90 5 5)'), '(0.0 1.0 -1.0 0.0 10.0 0.0)'],
      [transform('matrix(1 2 3 4 5 6)'), '(1.0 2.0 3.0 4.0 5.0 6.0)'],
      [transform('skewX(45)'), '(1.0 0.0 1.0 1.0 0.0 0.0)'],
      [transform('scale(2),skewY(45)'), '(2.0 2.0 0.0 2.0 0.0 0.0)'],
      [fields("<rect x='1px' y='2' width='3' height='4' rx='1'/>"), '((x . 1) (y . 2) (width . 3) (height . 4) (rx . 1) (ry . 1))'],
      [fields("<rect width='3' height='4' ry='2'/>"), '((x . 0) (y . 0) (width . 3) (height . 4) (rx . 2) (ry . 2))'],
      [fields("<circle cx='1' cy='2' r='3'/>"), '((cx . 1) (cy . 2) (r . 3))'],
      [fields("<ellipse rx='1' ry='2'/>"), '((cx . 0) (cy . 0) (rx . 1) (ry . 2))'],
      [fields("<line x1='1' y1='2' x2='3' y2='4'/>"), '((x1 . 1) (y1 . 2) (x2 . 3) (y2 . 4))'],
      [fields("<polygon id='p' points='1,2 3,4 5 6'/>"), '((id . "p") (points (1 2) (3 4) (5 6)))'],
    ], compiled);
  });

  await check(`I8 ${vm}: styles merged as CSS says; initial values, editor properties and quiet elements accepted`, async () => {
    const style = (/** @type {string} */ attributes) => `(cdr (assq 'style ${fields(`<path d='M0 0' ${attributes}/>`)}))`;
    await expect([
      // The style attribute wins over a presentation attribute, whatever their order.
      [style("style='fill:red' fill='blue' stroke='green'"), '((fill color 255 0 0 255) (stroke color 0 128 0 255))'],
      [style("style='fill: red ; fill : #00f !important;'"), '((fill color 0 0 255 255))'],
      [style("style='opacity:2;fill-opacity:50%;stroke-width:0.5px;stroke-miterlimit:10;fill-rule:evenodd'"),
        '((opacity . 1) (fill-opacity . 1/2) (stroke-width . 0.5) (stroke-miterlimit . 10) (fill-rule . evenodd))'],
      [style("style='display:none;visibility:collapse;shape-rendering:crispEdges'"), '((display . none) (visibility . hidden) (shape-rendering . crisp-edges))'],
      [style("style='display:inline;shape-rendering:geometricPrecision;fill:inherit'"), '((shape-rendering . auto))'],
      // Inkscape's initial values, its fonts and vendor properties add nothing.
      [style("style='stroke-dasharray:none;stroke-dashoffset:0;filter:none;paint-order:normal;font-family:sans-serif;-inkscape-font-specification:Sans;stop-color:#fff;color:#123'"),
        '((color color 17 34 51 255))'],
      [`(assq 'style ${fields("<path d='M0 0' class='st0' data-x='1' inkscape:label='x' xmlns:inkscape='http://www.inkscape.org/namespaces/inkscape'/>")})`, '#f'],
      // Quiet and foreign elements draw nothing; unused definitions are accepted.
      [`(cddddr ${doc("<title>t</title><desc>d</desc><metadata><x xmlns='urn:x'/></metadata><defs><linearGradient id='g'><stop offset='0'/></linearGradient><text>t</text></defs><e:x xmlns:e='urn:e'><e:y/></e:x><g/>")})`,
        '((g ()))'],
      [`(list-tail ${doc('<g/>', "viewBox='0,0,8,4' preserveAspectRatio='xMinYMax slice' id='r' style='fill:red'")} 2)`,
        '((view-box 0 0 8 4) (preserve-aspect-ratio x-min y-max slice) (g ((id . "r") (style (fill . #<color>))) (g ())))'],
      [`(cadddr ${doc('', "viewBox='0 0 8 4' preserveAspectRatio='none'")})`, '(preserve-aspect-ratio none)'],
      // Validation gives fresh structure and leaves its input alone.
      ["(let* ((x (xml-read \"<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'><rect width='1'/></svg>\" '((svg . \"http://www.w3.org/2000/svg\"))))) (svg-validate x) (equal? x (xml-read \"<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'><rect width='1'/></svg>\" '((svg . \"http://www.w3.org/2000/svg\")))))", '#t'],
    ], compiled);
  });

  await check(`I8 ${vm}: every refusal names what was refused, and where`, async () => {
    /** @type {[string, string][]} */
    const refused = [
      [doc("<text id='t'>hi</text>"), 'svg-validate: text is not in the subset (text "t")'],
      [doc("<use href='#a'/>"), 'svg-validate: use is not in the subset (use)'],
      [doc("<image href='a.png'/>"), 'svg-validate: image is not in the subset (image)'],
      [doc("<linearGradient id='g'/>"), 'svg-validate: linearGradient is not in the subset (linearGradient "g")'],
      [doc("<g><clipPath/></g>"), 'svg-validate: clipPath is not in the subset (clipPath)'],
      [doc("<svg viewBox='0 0 1 1'/>"), 'svg-validate: svg is not in the subset inside a drawing (svg)'],
      [doc("<defs><script>x</script></defs>"), 'svg-validate: script is never in the subset (script)'],
      [doc("<style>.a{}</style>"), 'svg-validate: style is never in the subset (style)'],
      [doc("<foreignObject/>"), 'svg-validate: foreignObject is never in the subset (foreignObject)'],
      [doc("<rect><animate/></rect>"), 'svg-validate: animate is never in the subset (animate)'],
      [doc("<blink/>"), 'svg-validate: blink is not in the subset (blink)'],
      [doc("<rect id='r' fill='url(#g)'/>"), 'svg-validate: paint servers (gradients and patterns, url(...)) are not in the subset: (rect "r")'],
      [doc("<rect style='filter:url(#f)'/>"), 'svg-validate: filter is outside the subset, except at its initial value none: (rect)'],
      [doc("<rect style='stroke-dasharray:1 2'/>"), 'svg-validate: stroke-dasharray is outside the subset, except at its initial value none: (rect)'],
      [doc("<rect style='frobnicate:1'/>"), 'svg-validate: a property outside the subset: (rect)'],
      [doc("<rect fill='nocolor'/>"), 'svg-validate: not a color (rect)'],
      [doc("<rect style='stroke-linejoin:arcs'/>"), 'svg-validate: stroke-linejoin is not one the subset supports: (rect)'],
      [doc("<rect style='stroke-width:-1'/>"), 'svg-validate: stroke-width must not be negative: (rect)'],
      [doc("<rect width='10mm'/>"), 'svg-validate: width must be a number in user units, not (rect)'],
      [doc("<rect width='50%'/>"), 'svg-validate: width must be a number in user units, not (rect)'],
      [doc("<rect width='-1'/>"), "svg-validate: a rect's width and height must not be negative (rect)"],
      [doc("<circle r='-1'/>"), "svg-validate: a circle's r must not be negative (circle)"],
      [doc("<path id='p' d='M0 0 L1'/>"), 'svg-validate: path data: expected a number at character 8 (path "p")'],
      [doc("<path d='L0 0'/>"), 'svg-validate: path data: path data starts with M at character 1 (path)'],
      [doc("<path d='M0 0 A1 1 0 2 0 1 1'/>"), 'svg-validate: path data: an arc flag is 0 or 1 at character 13 (path)'],
      [doc("<path d='M0 0 Z 1 1'/>"), 'svg-validate: path data: expected a command at character 8 (path)'],
      [doc("<polyline points='1 2 3'/>"), 'svg-validate: points must be pairs of numbers (polyline)'],
      [doc("<g transform='spin(3)'/>"), 'svg-validate: not a transform function the subset supports: (g)'],
      [doc("<g transform='translate(1 2 3)'/>"), 'svg-validate: translate() takes another number of arguments: (g)'],
      [doc("<g>stray text</g>"), 'svg-validate: text outside a text element is not in the subset: (g)'],
      [doc('<g/>', ''), 'svg-validate: viewBox is required: it maps the drawing onto the pixels (svg)'],
      [doc('<g/>', "viewBox='0 0 0 1'"), 'svg-validate: viewBox is four numbers with a positive width and height, not (svg)'],
      [doc('<g/>', "viewBox='0 0 1 1' preserveAspectRatio='middle'"), 'svg-validate: preserveAspectRatio is an alignment with meet or slice, or none, not (svg)'],
      ['(string->svg "<svg viewBox=\'0 0 1 1\'/>")', 'svg-validate: the root must be svg in the SVG namespace (xmlns="http://www.w3.org/2000/svg")'],
      ['(svg-validate 42)', 'svg-validate: not a document read with xml-read'],
      ['(string->svg 42)', 'string->svg: expected a string'],
      [doc('<g opacity=\'.5\'>'.repeat(9) + '</g>'.repeat(9)), 'svg-validate: more than 8 nested groups with opacity (g)'],
      // Real editors' files: Inkscape's slime has its label as text; Illustrator writes a style element.
      ['(svg-load "/home/slime.svg")', 'svg-validate: text is not in the subset (text "label")'],
      ['(svg-load "/home/grass.svg")', 'svg-validate: style is never in the subset (style)'],
    ];
    const got = await values(refused.map(([e]) => e), compiled);
    refused.forEach(([e, message], k) => assert.equal(got[k], `(error ${JSON.stringify(message)})`, e));
    // Eight nested opacity groups are allowed.
    const [eight] = await values([`(length ${doc('<g opacity=\'.5\'>'.repeat(8) + '</g>'.repeat(8))})`], compiled);
    assert.equal(eight, '5');
  });
}

await check('I8 compiled: the path-command bound, and a document in a session image', async () => {
  // Three paths, each under the XML reader's 262144-character attribute.
  const many = `<path d='M0 0 ${'L1 1 '.repeat(22000)}'/>`.repeat(3);
  const text = await typeLines(["(require 'svg)",
    `(guard (e (#t (display (error-object-message e)) (newline))) (svg-load "/home/many.svg"))`,
    '(define d (svg-load "/usr/images/jrpg-tiles.svg"))',
    '(save "/tmp/svg.wdimg")', '(set! d #f)', '(restore "/tmp/svg.wdimg")',
    "(list (car d) (length d))",
  ], { compiled: true, boot: true, lib: true, files: { '/home/many.svg': `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'>${many}</svg>` } });
  assert.match(text, /svg-validate: more than 65536 path commands in the document/u, text);
  assert.match(text, /\n> \(wdos-svg 5\)\n/u, text);
});

group('svg rendering');

// Helpers typed after (require 'svg): a raster's bytes as a list, and a
// document from a body with a viewBox.
const R_HELPERS = [
  '(define (bytes r) (let ((b (raster-rgba r))) (let loop ((k (- (bytevector-length b) 1)) (out (quote ()))) (if (< k 0) out (loop (- k 1) (cons (bytevector-u8-ref b k) out))))))',
  '(define (px r x y) (let ((c (raster-pixel r x y))) (list (color-red c) (color-green c) (color-blue c) (color-alpha c))))',
  "(define (svg body . view) (string->svg (string-append \"<svg xmlns='http://www.w3.org/2000/svg' viewBox='\" (if (pair? view) (car view) \"0 0 16 16\") \"'>\" body \"</svg>\")))",
];

/**
 * Each expression's written value after the render helpers, or (error "message").
 * @param {[string, string][]} cases expressions and what each prints
 * @param {boolean} compiled which evaluator
 */
async function rendered(cases, compiled) {
  const lines = ["(require 'svg)", ...R_HELPERS, ...cases.map(([e]) =>
    `(begin (display "\u0002") (write (guard (e (#t (list 'error (error-object-message e)))) ${e})) (display "\u0001"))`)];
  const printed = await typeLines(lines, { compiled, lib: true });
  const parts = printed.split('\u0001').slice(0, -1).map((p) => p.slice(p.indexOf('\u0002') + 1));
  assert.equal(parts.length, cases.length, printed);
  cases.forEach(([e, want], k) => assert.equal(parts[k], want, e));
}

for (const compiled of [false, true]) {
  const vm = compiled ? 'compiled' : 'reference';

  await check(`I9 ${vm}: svg-render draws what the raster library draws directly`, async () => {
    await rendered([
      // The viewBox scales by 2; fill, stroke and crisp map straight across.
      [`(let ((a (svg-render (svg "<rect x='1' y='2' width='6' height='4' fill='#f80' stroke='#008' stroke-width='1.5' stroke-linejoin='bevel'/><circle cx='11' cy='11' r='3' fill='green' shape-rendering='crispEdges'/><polygon points='1,10 6,15 1,15' fill='blue' fill-rule='evenodd'/>") 32 32))
            (b (make-raster 32 32)) (m (transform-scale (transform-identity) 2)))
         (raster-fill! b (rect-path 1 2 6 4) (color 255 136 0) 'transform m)
         (raster-stroke! b (rect-path 1 2 6 4) (color 0 0 136) 1.5 'join 'bevel 'transform m)
         (raster-fill! b (circle-path 11 11 3) (color 0 128 0) 'transform m 'crisp #t)
         (raster-fill! b (polygon-path '((1 10) (6 15) (1 15))) (color 0 0 255) 'rule 'evenodd 'transform m)
         (equal? (bytes a) (bytes b)))`, '#t'],
      // Group transforms compose with the viewBox; line and polyline stroke; a line never fills.
      [`(let ((a (svg-render (svg "<g transform='translate(2 3)'><g transform='scale(2)'><line x1='0' y1='0' x2='4' y2='0' stroke='red'/><polyline points='0,2 2,4 4,2' fill='none' stroke='#0f0' stroke-linecap='round'/></g></g>") 16 16))
            (b (make-raster 16 16)) (m (transform-scale (transform-translate (transform-identity) 2 3) 2)))
         (raster-stroke! b '((M 0 0) (L 4 0)) (color 255 0 0) 1 'transform m)
         (raster-stroke! b (polyline-path '((0 2) (2 4) (4 2))) (color 0 255 0) 1 'cap 'round 'transform m)
         (equal? (bytes a) (bytes b)))`, '#t'],
      // Style is inherited, a child's own wins, and currentColor takes color.
      ["(let ((r (svg-render (svg \"<g fill='red' color='blue'><rect width='4' height='4'/><rect x='4' width='4' height='4' fill='currentColor'/><rect x='8' width='4' height='4' fill='#0f0'/></g><rect x='12' width='4' height='4'/>\") 16 16))) (list (px r 1 1) (px r 5 1) (px r 9 1) (px r 13 1)))",
        '((255 0 0 255) (0 0 255 255) (0 255 0 255) (0 0 0 255))'],
      // Group opacity blends the group once; one paint folds into the paint's opacity.
      [`(let ((a (svg-render (svg "<g opacity='0.5'><rect width='8' height='8' fill='red'/><rect x='4' width='8' height='8' fill='blue'/></g><rect y='10' width='8' height='4' fill='red' opacity='0.5'/>") 16 16))
            (b (make-raster 16 16)) (layer (make-raster 16 16)))
         (raster-fill! layer (rect-path 0 0 8 8) (color 255 0 0))
         (raster-fill! layer (rect-path 4 0 8 8) (color 0 0 255))
         (raster-draw! b layer 0 0 0.5)
         (raster-fill! b (rect-path 0 10 8 4) (color 255 0 0) 'opacity 0.5)
         (list (equal? (bytes a) (bytes b)) (px a 5 2)))`, '(#t (0 0 255 128))'],
      // display none hides a subtree; visibility hidden hides a shape but not a visible child.
      ["(let ((r (svg-render (svg \"<g display='none'><rect width='16' height='16'/></g><g visibility='hidden'><rect width='4' height='4'/><rect x='4' width='4' height='4' visibility='visible'/></g>\") 16 16))) (list (px r 1 1) (px r 5 1) (px r 9 9)))",
        '((0 0 0 0) (0 0 0 255) (0 0 0 0))'],
      // fill-opacity, stroke-opacity, fill none, stroke-width zero.
      ["(let ((r (svg-render (svg \"<rect width='4' height='4' fill='red' fill-opacity='0.5'/><rect x='6' width='4' height='4' fill='none' stroke='blue' stroke-width='0'/>\") 16 16))) (list (px r 1 1) (px r 8 0)))",
        '((255 0 0 128) (0 0 0 0))'],
    ], compiled);
  });

  await check(`I9 ${vm}: the viewBox, preserveAspectRatio, 'view-box and 'id`, async () => {
    const wide = (/** @type {string} */ aspect) =>
      `(let ((r (svg-render (string->svg "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 5' preserveAspectRatio='${aspect}'><rect width='10' height='5' fill='red'/></svg>") 20 20))) (list (px r 10 4) (px r 10 5) (px r 10 14) (px r 10 15) (px r 0 19)))`;
    await rendered([
      // meet: 20 wide, 10 high, centred; xMinYMin at the top; slice and none fill it.
      [wide('xMidYMid meet'), '((0 0 0 0) (255 0 0 255) (255 0 0 255) (0 0 0 0) (0 0 0 0))'],
      [wide('xMinYMin'), '((255 0 0 255) (255 0 0 255) (0 0 0 0) (0 0 0 0) (0 0 0 0))'],
      [wide('xMidYMax'), '((0 0 0 0) (0 0 0 0) (255 0 0 255) (255 0 0 255) (255 0 0 255))'],
      [wide('xMidYMid slice'), '((255 0 0 255) (255 0 0 255) (255 0 0 255) (255 0 0 255) (255 0 0 255))'],
      [wide('none'), '((255 0 0 255) (255 0 0 255) (255 0 0 255) (255 0 0 255) (255 0 0 255))'],
      // 'view-box draws one cell of a sheet: the same pixels as the sheet's cell.
      [`(let* ((d (svg-load "/usr/images/jrpg-tiles.svg")) (sheet (svg-render d 64 16)) (cell (svg-render d 16 16 'view-box 16 0 16 16)))
         (let loop ((y 0) (x 0)) (cond ((= y 16) #t) ((= x 16) (loop (+ y 1) 0)) ((equal? (px sheet (+ 16 x) y) (px cell x y)) (loop y (+ x 1))) (else (list x y)))))`, '#t'],
      // 'id draws one layer: hidden ones shown, siblings left out, ancestors' style and transform kept.
      ["(let ((r (svg-render (svg \"<g fill='red' transform='translate(4 0)'><rect id='a' width='2' height='2'/><g id='b' display='none'><rect y='4' width='2' height='2'/></g></g><rect id='c' x='10' width='2' height='2'/>\") 16 16 'id \"b\"))) (list (px r 4 0) (px r 4 4) (px r 10 0)))",
        '((0 0 0 0) (255 0 0 255) (0 0 0 0))'],
      ["(let ((r (svg-render (svg \"<g id='b' visibility='hidden'><rect width='2' height='2'/><rect x='4' width='2' height='2' visibility='hidden'/></g>\") 16 16 'id \"b\"))) (list (px r 0 0) (px r 4 0)))",
        '((0 0 0 255) (0 0 0 0))'],
      // Refusals.
      ["(svg-render (svg \"\") 16 16 'id \"nobody\")", '(error "svg-render: no element has the id")'],
      ["(svg-render (svg \"\") 16 16 'zoom 2)", '(error "svg-render: options are \'id \\"name\\" and \'view-box x y width height, each once")'],
      ["(svg-render (svg \"\") 16 16 'view-box 0 0 0 16)", '(error "svg-render: options are \'id \\"name\\" and \'view-box x y width height, each once")'],
      ["(svg-render '(wdos-svg) 16 16)", '(error "svg-render: not a document svg-validate returned")'],
      ["(svg-render (svg \"\") 0 16)", '(error "make-raster: at most 4096 pixels on each side and 4194304 in all")'],
    ], compiled);
  });
}

// Chapter 20's typed examples: each ```lisp block with "> " lines is one
// session, and what follows each typed line is what the prompt prints.
const chapter = readFileSync(join(ROOT, 'docs/manual/20-svg-graphics.md'), 'utf8');
const sessions = [...chapter.matchAll(/```lisp\n([\s\S]*?)\n```/gu)]
  .map((m) => /** @type {string} */ (m[1]).split('\n'))
  .filter((lines) => lines[0]?.startsWith('> '));
for (const compiled of [false, true]) {
  await check(`I8–I9 ${compiled ? 'compiled' : 'reference'}: chapter 20's examples print what the chapter shows`, async () => {
    assert.ok(sessions.length >= 3, 'the chapter has its typed examples');
    for (const lines of sessions) {
      assert.equal(lines[0], "> (require 'svg)", 'each session starts by requiring the library');
      const typed = lines.filter((l) => l.startsWith('> ')).map((l) => l.slice(2));
      const printed = await typeLines(typed, { compiled, lib: true });
      const expected = lines.map((l) => (l.startsWith('> ') ? '> ' : `${l}\n`)).join('') + '> ';
      assert.equal(printed.trimEnd(), expected.trimEnd(), typed.join('\n'));
    }
  });
}

report();
