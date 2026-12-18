/** (require 'xml) in both evaluators (TODO.md, Track I, I3; docs/xml.md). */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { typeLines } from './cog-transcripts.mjs';
import { check, group, report } from './paces-fixtures.mjs';

const SVG = 'http://www.w3.org/2000/svg';

/**
 * Each expression's written value, or (error "message") for a condition, typed
 * after (require 'xml) and the given definitions, in one session.
 * @param {string[]} expressions Lisp expressions
 * @param {boolean} compiled which evaluator
 * @param {string[]} [setup] lines typed first
 * @returns {Promise<string[]>} one printed result each
 */
async function values(expressions, compiled, setup = [], files = {}) {
  const lines = ["(require 'xml)", ...setup, ...expressions.map((e) =>
    `(begin (display "\u0002") (write (guard (e (#t (list 'error (error-object-message e)))) ${e})) (display "\u0001"))`)];
  const printed = await typeLines(lines, { compiled, lib: true, files });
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
async function expect(cases, compiled, setup = [], files = {}) {
  const got = await values(cases.map(([e]) => e), compiled, setup, files);
  cases.forEach(([e, want], k) => assert.equal(got[k], want, e));
}

/** @param {string} text XML @returns {string} a Lisp string literal */
const lit = (text) => JSON.stringify(text);

/** @param {string} message what xml-read says @returns {string} the printed condition */
const refused = (message) => `(error ${JSON.stringify(`xml-read: ${message}`)})`;

group('xml reading');

for (const compiled of [false, true]) {
  const vm = compiled ? 'compiled' : 'reference';

  await check(`I3 ${vm}: well-formed documents read as SXML`, async () => {
    await expect([
      [`(xml-read ${lit('<?xml version="1.0"?><svg viewBox="0 0 16 16"><g id="slime">hi</g></svg>')})`,
        '(*TOP* (*PI* xml "version=\\"1.0\\"") (svg (@ (viewBox "0 0 16 16")) (g (@ (id "slime")) "hi")))'],
      ['(xml-read (string-append (string (integer->char #xFEFF)) "<a/>"))', '(*TOP* (a))'],
      [`(xml-read ${lit('<a />')})`, '(*TOP* (a))'],
      [`(xml-read ${lit('<a>x\r\ny\rz</a>')})`, '(*TOP* (a "x\\ny\\nz"))'],
      [`(xml-read ${lit("<a b='1\t2\n3&#10;4' c=\"&apos;&quot;\"/>")})`, '(*TOP* (a (@ (b "1 2 3\\n4") (c "\'\\""))))'],
      [`(map char->integer (string->list (cadr (xml-root (xml-read ${lit('<a>&lt;&gt;&amp;&#65;&#x42;&#x1F600;</a>')})))))`, '(60 62 38 65 66 128512)'],
      [`(xml-read ${lit('<a>x<![CDATA[<&>]]>y<!-- gone -->z</a>')})`, '(*TOP* (a "x<&>yz"))'],
      [`(xml-read ${lit('<a>x<!-- kept -->y</a>')} '() 'comments)`, '(*TOP* (a "x" (*COMMENT* " kept ") "y"))'],
      [`(xml-read ${lit('<!-- top --><?go now?><a><?p?></a><!-- end -->')} 'comments)`,
        '(*TOP* (*COMMENT* " top ") (*PI* go "now") (a (*PI* p "")) (*COMMENT* " end "))'],
      [`(xml-read ${lit('<a>\n  <b> </b>\n  <c>t</c>\n</a>')} '() 'trim)`, '(*TOP* (a (b) (c "t")))'],
      [`(xml-read ${lit('<a>\n  <b/>\n</a>')})`, '(*TOP* (a "\\n  " (b) "\\n"))'],
      [`(xml-read ${lit('<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg/>')})`, '(*TOP* (svg))'],
      [`(xml-read ${lit("<!DOCTYPE map SYSTEM 'map.dtd'><map/>")})`, '(*TOP* (map))'],
      [`(xml-read ${lit('<?xml version="1.0" encoding="utf-8" standalone="yes"?><Tile ID="7"/>')})`,
        '(*TOP* (*PI* xml "version=\\"1.0\\" encoding=\\"utf-8\\" standalone=\\"yes\\"") (Tile (@ (ID "7"))))'],
      [`(eq? (xml-name (xml-root (xml-read "<linearGradient/>"))) 'lineargradient)`, '#f'],
    ], compiled);
  });

  await check(`I3 ${vm}: namespaces map to the caller's prefixes, unmapped ones keep their URI`, async () => {
    const ns = `'((svg . ${lit(SVG)}) (ink . "http://www.inkscape.org/namespaces/inkscape"))`;
    await expect([
      [`(xml-read ${lit(`<svg xmlns="${SVG}"><path/></svg>`)} ${ns})`, '(*TOP* (svg:svg (svg:path)))'],
      [`(xml-read ${lit(`<s:svg xmlns:s="${SVG}"><s:path/></s:svg>`)} ${ns})`, '(*TOP* (svg:svg (svg:path)))'],
      [`(xml-read ${lit(`<svg xmlns="${SVG}"><path/></svg>`)})`, `(*TOP* (${SVG}:svg (${SVG}:path)))`],
      [`(xml-read ${lit(`<svg xmlns="${SVG}" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"><g inkscape:label="Slime" id="a"/></svg>`)} ${ns})`,
        '(*TOP* (svg:svg (svg:g (@ (ink:label "Slime") (id "a")))))'],
      [`(xml-read ${lit(`<svg xmlns="${SVG}"><g xmlns=""><p/></g></svg>`)} ${ns})`, '(*TOP* (svg:svg (g (p))))'],
      [`(xml-read ${lit('<a xml:lang="en" xml:space="preserve"/>')})`, '(*TOP* (a (@ (xml:lang "en") (xml:space "preserve"))))'],
      [`(xml-read ${lit('<a xmlns:x="urn:x" a="1" x:a="2"/>')} '((x . "urn:x")))`, '(*TOP* (a (@ (a "1") (x:a "2"))))'],
      [`(xml-read ${lit('<a xmlns:x="urn:x" xmlns:y="urn:x" x:a="1" y:a="2"/>')})`, refused('duplicate attribute y:a at line 1, column 44')],
      [`(xml-read ${lit('<x:a/>')})`, refused('unbound namespace prefix x at line 1, column 1')],
      [`(xml-read ${lit('<a xmlns:x=""/>')})`, refused('empty namespace for prefix x at line 1, column 4')],
      [`(xml-read ${lit('<a xmlns:xml="urn:x"/>')})`, refused('the xml prefix is bound to its own namespace at line 1, column 4')],
      [`(xml-read ${lit('<a:b:c xmlns:a="urn:a"/>')})`, refused('bad qualified name a:b:c at line 1, column 1')],
    ], compiled);
  });

  await check(`I3 ${vm}: every well-formedness error is refused with its line and column`, async () => {
    await expect([
      [`(xml-read ${lit('<a>\n <g>\n</a>')})`, refused('end tag a does not match g at line 3, column 1')],
      [`(xml-read ${lit('<a>\n <g>')})`, refused('unclosed element g at line 2, column 2')],
      [`(xml-read ${lit('<a b="1" b="2"/>')})`, refused('duplicate attribute b at line 1, column 10')],
      [`(xml-read ${lit('<a b=1/>')})`, refused('expected a quoted attribute value at line 1, column 6')],
      [`(xml-read ${lit('<a b="<"/>')})`, refused('< in an attribute value at line 1, column 7')],
      [`(xml-read ${lit('<a b="1"c="2"/>')})`, refused('expected whitespace or the end of the tag at line 1, column 9')],
      [`(xml-read ${lit('<a>&</a>')})`, refused('expected a name at line 1, column 5')],
      [`(xml-read ${lit('<a>&foo;</a>')})`, refused('undefined entity foo at line 1, column 4')],
      [`(xml-read ${lit('<a>&#0;</a>')})`, refused('bad character reference at line 1, column 4')],
      [`(xml-read ${lit('<a>&#xD800;</a>')})`, refused('bad character reference at line 1, column 4')],
      [`(xml-read ${lit('<a>&#65</a>')})`, refused('unterminated character reference at line 1, column 4')],
      [`(xml-read ${lit('<a>x]]>y</a>')})`, refused(']]> in text at line 1, column 5')],
      [`(xml-read ${lit('<a/><b/>')})`, refused('more than one root element at line 1, column 5')],
      [`(xml-read ${lit('<a/>x')})`, refused('text outside the root element at line 1, column 5')],
      [`(xml-read ${lit('x<a/>')})`, refused('text outside the root element at line 1, column 1')],
      [`(xml-read ${lit('')})`, refused('no root element at line 1, column 1')],
      [`(xml-read ${lit('<!-- only -->')})`, refused('no root element at line 1, column 14')],
      [`(xml-read ${lit('<a><!-- a -- b --></a>')})`, refused('-- inside a comment at line 1, column 4')],
      [`(xml-read ${lit('<a><!-- open</a>')})`, refused('unterminated comment at line 1, column 8')],
      [`(xml-read ${lit('<a><![CDATA[open</a>')})`, refused('unterminated CDATA section at line 1, column 13')],
      [`(xml-read ${lit('<![CDATA[x]]><a/>')})`, refused('unexpected markup outside the root element at line 1, column 1')],
      ['(xml-read (string-append "<a>" (string (integer->char 1)) "</a>"))', refused('a character XML does not allow at line 1, column 4')],
      [`(xml-read ${lit('<!DOCTYPE a [<!ENTITY x "y">]><a/>')})`, refused('a DOCTYPE with an internal subset is refused at line 1, column 1')],
      [`(xml-read ${lit('<a/><!DOCTYPE a>')})`, refused('a DOCTYPE is only allowed once, before the root element at line 1, column 5')],
      [`(xml-read ${lit('<?xml version="1.0" encoding="ISO-8859-1"?><a/>')})`, refused('encoding ISO-8859-1 is not UTF-8 at line 1, column 1')],
      [`(xml-read ${lit('<?xml encoding="UTF-8"?><a/>')})`, refused('the XML declaration has no version at line 1, column 1')],
      [`(xml-read ${lit(' <?xml version="1.0"?><a/>')})`, refused('an XML declaration is only allowed at the start at line 1, column 2')],
      [`(xml-read ${lit('<a></b>')})`, refused('end tag b does not match a at line 1, column 4')],
      [`(xml-read ${lit('<a>< b/></a>')})`, refused('expected a name after < at line 1, column 4')],
      [`(xml-read ${lit('<a><!ELEMENT x></a>')})`, refused('unexpected <! in content at line 1, column 4')],
      [`(xml-read ${lit('<a')})`, refused('unclosed tag a at line 1, column 1')],
      [`(xml-read ${lit('<1a/>')})`, refused('unexpected markup outside the root element at line 1, column 1')],
    ], compiled);
  });

  await check(`I3 ${vm}: arguments, helpers and the documentation`, async () => {
    const doc = lit('<svg w="16"><g id="a"/>t<g id="b"/><rect/></svg>');
    await expect([
      ['(xml-read 42)', '(error "xml-read: not a string")'],
      ['(xml-read "<a/>" \'((svg . 3)))', '(error "xml-read: namespaces must be a list of (prefix . \\"URI\\") pairs")'],
      ['(xml-read "<a/>" \'() \'loud)', '(error "xml-read: unknown option")'],
      [`(xml-name (xml-root (xml-read ${doc})))`, 'svg'],
      [`(xml-attributes (xml-root (xml-read ${doc})))`, '((w "16"))'],
      [`(xml-attribute (xml-root (xml-read ${doc})) 'w)`, '"16"'],
      [`(xml-attribute (xml-root (xml-read ${doc})) 'h)`, '#f'],
      [`(xml-attribute (xml-root (xml-read ${doc})) 'h "0")`, '"0"'],
      [`(xml-children (xml-root (xml-read ${doc})))`, '((g (@ (id "a"))) "t" (g (@ (id "b"))) (rect))'],
      [`(xml-children (xml-root (xml-read ${doc})) 'g)`, '((g (@ (id "a"))) (g (@ (id "b"))))'],
      [`(xml-children (xml-read ${doc}))`, '((svg (@ (w "16")) (g (@ (id "a"))) "t" (g (@ (id "b"))) (rect)))'],
      ['(xml-attributes \'(rect))', '()'],
      ['(xml-name "svg")', '(error "xml-name: not an element")'],
      ['(xml-name \'(*PI* xml ""))', '(error "xml-name: not an element")'],
      ['(xml-root \'(svg))', '(error "xml-root: not a document")'],
      ['(xml-root \'(*TOP* (*PI* x "")))', '(error "xml-root: the document has no root element")'],
      ['(xml-attribute \'(a) "w")', '(error "xml-attribute: the name is not a symbol")'],
      ['(xml-children \'(a) \'b \'c)', '(error "xml-children: the name must be one symbol")'],
      // A required library's procedures carry their own strings; documentation.lisp's
      // XML section is the glossary's, for a name typed before the require.
      ['(map (lambda (p) (let ((d (documentation p))) (and (string? d) (substring d 0 5)))) (list xml-read xml-root xml-name xml-attributes xml-attribute xml-children))',
        '("(xml-" "(xml-" "(xml-" "(xml-" "(xml-" "(xml-")'],
      ['(procedure? xml:xml-read)', '#t'],
    ], compiled);
  });

  await check(`I3 ${vm}: bounds on depth, attributes and names, at the limit and one past`, async () => {
    const setup = [
      '(define (nest k) (if (= k 0) "" (string-append "<e>" (nest (- k 1)) "</e>")))',
      '(define (attrs k) (let loop ((j 0) (s "")) (if (= j k) s (loop (+ j 1) (string-append s " a" (number->string j) "=\\"\\"")))))',
      '(define (deepest doc) (let loop ((e (xml-root doc)) (d 1)) (if (null? (xml-children e)) d (loop (car (xml-children e)) (+ d 1)))))',
    ];
    await expect([
      ['(deepest (xml-read (nest 64)))', '64'],
      ['(xml-read (nest 65))', refused('elements are nested deeper than 64 at line 1, column 193')],
      ['(length (xml-attributes (xml-root (xml-read (string-append "<a" (attrs 256) "/>")))))', '256'],
      ['(xml-read (string-append "<a" (attrs 257) "/>"))', refused('more than 256 attributes on one element at line 1, column 1942')],
      ['(string-length (symbol->string (xml-name (xml-root (xml-read (string-append "<" (make-string 256 #\\n) "/>"))))))', '256'],
      ['(xml-read (string-append "<" (make-string 257 #\\n) "/>"))', refused('a name is longer than 256 characters at line 1, column 2')],
      ['(xml-read (make-string 1048577 #\\space))', '(error "xml-read: text longer than 1048576 characters")'],
    ], compiled, setup);
  });
}

// The large bounds walk hundreds of thousands of characters, which the
// compiled runtime does in well under a second and the reference evaluator
// does not; their logic is the same code the small bounds above run in both.
await check('I3 compiled: bounds on text, values and nodes, at the limit and one past', async () => {
  const setup = [
    '(define (many k) (let ((out (open-output-string))) (write-string "<a>" out) (do ((j 0 (+ j 1))) ((= j k)) (write-string "<b/>" out)) (write-string "</a>" out) (get-output-string out)))',
  ];
  await expect([
    ['(length (xml-children (xml-root (xml-read (string-append (make-string 1048572 #\\space) "<a/>")))))', '0'],
    ['(string-length (car (xml-children (xml-root (xml-read (string-append "<a>" (make-string 262144 #\\x) "</a>"))))))', '262144'],
    ['(xml-read (string-append "<a>" (make-string 262145 #\\x) "</a>"))', refused('a text node is longer than 262144 characters at line 1, column 262149')],
    ['(string-length (xml-attribute (xml-root (xml-read (string-append "<a v=\\"" (make-string 262144 #\\x) "\\"/>"))) \'v))', '262144'],
    ['(xml-read (string-append "<a v=\\"" (make-string 262145 #\\x) "\\"/>"))', refused('an attribute value is longer than 262144 characters at line 1, column 262152')],
    ['(length (xml-children (xml-root (xml-read (many 65535)))))', '65535'],
    ['(xml-read (many 65536))', refused('more than 65536 nodes at line 1, column 262144')],
  ], true, setup);
});

group('xml writing');

const FIXTURES = ['inkscape-slime.svg', 'illustrator-grass.svg', 'tiled-meadow.tmx'];
const fixtureFiles = Object.fromEntries(FIXTURES.map((name) =>
  [`/home/${name}`, readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/xml', name), 'utf8')]));
const WRITE_NS = `'((svg . ${lit(SVG)}) (xlink . "http://www.w3.org/1999/xlink") (inkscape . "http://www.inkscape.org/namespaces/inkscape"))`;

for (const compiled of [false, true]) {
  const vm = compiled ? 'compiled' : 'reference';

  await check(`I4 ${vm}: Inkscape, Illustrator and Tiled files round trip, the same text every time`, async () => {
    const setup = [
      `(define ns ${WRITE_NS})`,
      '(define (slurp path) (call-with-input-file path (lambda (port) (read-string 1048577 port))))',
      '(define (text doc ns) (with-output-to-string (lambda () (xml-write doc ns))))',
      "(define (trip path ns . options) (let* ((doc (apply xml-read (cons (slurp path) (cons ns options)))) (once (text doc ns)) (back (apply xml-read (cons once (cons ns options))))) (list (equal? doc back) (string=? once (text back ns)))))",
    ];
    const cases = /** @type {[string, string][]} */ ([]);
    for (const name of FIXTURES) {
      cases.push([`(trip "/home/${name}" ns)`, '(#t #t)']);
      cases.push([`(trip "/home/${name}" ns 'comments)`, '(#t #t)']);
      cases.push([`(trip "/home/${name}" '() 'trim)`, '(#t #t)']);
    }
    cases.push(['(xml-attribute (car (xml-children (xml-root (xml-read (slurp "/home/inkscape-slime.svg") ns \'trim)) \'svg:g)) \'inkscape:label)', '"Slime"']);
    cases.push(['(text (xml-read "<svg xmlns=\'http://www.w3.org/2000/svg\' xmlns:inkscape=\'http://www.inkscape.org/namespaces/inkscape\'><g inkscape:label=\'S\'/></svg>" ns) ns)',
      '"<svg xmlns=\\"http://www.w3.org/2000/svg\\" xmlns:inkscape=\\"http://www.inkscape.org/namespaces/inkscape\\"><g inkscape:label=\\"S\\"/></svg>"']);
    await expect(cases, compiled, setup, fixtureFiles);
  });

  await check(`I4 ${vm}: escaping, namespaces and refusals before anything is written`, async () => {
    const setup = [
      `(define ns ${WRITE_NS})`,
      '(define (text node . ns) (with-output-to-string (lambda () (if (null? ns) (xml-write node) (xml-write node (car ns))))))',
      "(define (nothing node) (let ((out (open-output-string))) (guard (e (#t (list (error-object-message e) (get-output-string out)))) (xml-write node out) 'wrote)))",
    ];
    await expect([
      ['(text \'(a (@ (q "1 \\" & < > \' \\t\\n\\r")) "x & < > \\" \' \\r"))', '"<a q=\\"1 &quot; &amp; &lt; &gt; \' &#9;&#10;&#13;\\">x &amp; &lt; &gt; \\" \' &#13;</a>"'],
      ['(let ((n \'(a (@ (q " \\t\\n\\r ")) "\\r\\n"))) (equal? (list \'*TOP* n) (xml-read (text n))))', '#t'],
      ['(text \'(a (b) "" (c (@ (d "")))))', '"<a><b/><c d=\\"\\"/></a>"'],
      ['(text \'(*TOP* (*PI* xml "version=\\"1.0\\"") (*COMMENT* " hi ") (a (*PI* go "now") (*PI* p ""))))', '"<?xml version=\\"1.0\\"?><!-- hi --><a><?go now?><?p?></a>"'],
      ['(text \'(svg:svg (@ (svg:x "1") (y "2")) (svg:g) (g (svg:p))) ns)', '"<svg xmlns=\\"http://www.w3.org/2000/svg\\" xmlns:svg=\\"http://www.w3.org/2000/svg\\" svg:x=\\"1\\" y=\\"2\\"><g/><g xmlns=\\"\\"><p xmlns=\\"http://www.w3.org/2000/svg\\"/></g></svg>"'],
      ['(nothing \'(urn:a:root (urn:b:x) (@ (urn:b:y "1"))))', '("xml-write: not an element" "")'],
      ['(text \'(urn:a:root (@ (urn:b:y "1")) (urn:b:x)) \'((ns1 . "urn:z")))', '"<root xmlns=\\"urn:a\\" xmlns:ns2=\\"urn:b\\" ns2:y=\\"1\\"><ns2:x/></root>"'],
      ['(text \'(a (@ (xml:lang "en"))))', '"<a xml:lang=\\"en\\"/>"'],
      ['(nothing \'(a "ok" (b (@ (c 1)))))', '("xml-write: an attribute is not (name \\"value\\")" "")'],
      ['(nothing \'(a (@ (b "1") (b "2"))))', '("xml-write: duplicate attribute" "")'],
      ['(nothing \'(a (*COMMENT* "x -- y")))', '("xml-write: not a comment" "")'],
      ['(nothing \'(a (*PI* p "?>")))', '("xml-write: not a processing instruction" "")'],
      ['(nothing \'(a (*PI* xml "v")))', '("xml-write: not a processing instruction" "")'],
      ['(nothing \'(*TOP* (a) (b)))', '("xml-write: a document needs exactly one root element" "")'],
      ['(nothing \'(*TOP* "x" (a)))', '("xml-write: text outside the root element" "")'],
      ['(nothing \'(|1a|))', '("xml-write: not an XML name" "")'],
      ['(nothing \'(foo:a))', '("xml-write: prefix foo is not in the namespace list" "")'],
      ['(nothing (list \'a (string (integer->char 1))))', '("xml-write: a character XML does not allow" "")'],
      ['(nothing (let nest ((k 65)) (if (= k 0) \'(e) (list \'e (nest (- k 1))))))', '("xml-write: elements are nested deeper than 64" "")'],
      ['(nothing 42)', '("xml-write: not an element" "")'],
      ['(guard (e (#t (error-object-message e))) (xml-write \'(a) \'((svg . 1))))', '"xml-write: namespaces must be a list of (prefix . \\"URI\\") pairs"'],
    ], compiled, setup);
  });
}

group('xml manual');

// Chapter 18's typed examples: each ```lisp block with "> " lines is one
// session, and what follows each typed line is what the prompt prints.
const chapter = readFileSync(join(dirname(dirname(fileURLToPath(import.meta.url))), 'docs/manual/18-xml.md'), 'utf8');
const sessions = [...chapter.matchAll(/```lisp\n([\s\S]*?)\n```/gu)]
  .map((m) => /** @type {string} */ (m[1]).split('\n'))
  .filter((lines) => lines[0]?.startsWith('> '));
for (const compiled of [false, true]) {
  await check(`XML ${compiled ? 'compiled' : 'reference'}: chapter 18's examples print what the chapter shows`, async () => {
    assert.ok(sessions.length >= 5, 'the chapter has its typed examples');
    for (const lines of sessions) {
      const typed = lines.filter((l) => l.startsWith('> ')).map((l) => l.slice(2));
      const printed = await typeLines(lines[0] === "> (require 'xml)" ? typed : ["(require 'xml)", ...typed], { compiled, lib: true });
      const expected = (lines[0] === "> (require 'xml)" ? '' : '> ') + lines.map((l) => (l.startsWith('> ') ? '> ' : `${l}\n`)).join('') + '> ';
      // A procedure that writes, such as xml-write, prints no line break of its
      // own before the next prompt; a value the prompt prints does.
      const flat = (/** @type {string} */ s) => s.replace(/\n> /gu, '> ');
      assert.equal(flat(printed), flat(expected), typed.join('\n'));
    }
  });
}

report();
