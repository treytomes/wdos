/** Console UI library: actual Lisp in both VMs, independent of games/home. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { COG_LIBRARY, COG_EXAMPLES } from '../src/cog/kernel.js';
import { check, group, report } from './paces-fixtures.mjs';
import { typeLines } from './cog-transcripts.mjs';
import { readGlyphSheet } from './glyph-sheet.mjs';

const suite = readFileSync(new URL('../tests/console-ui/test.lisp', import.meta.url), 'utf8');
const example = readFileSync(new URL('../docs/examples/console-ui.lisp', import.meta.url), 'utf8');
const editorSuite = readFileSync(new URL('../tests/console-ui/editor.lisp', import.meta.url), 'utf8');
const editorScansSuite = readFileSync(new URL('../tests/console-ui/editor-scans.lisp', import.meta.url), 'utf8');
const fileClickSuite = readFileSync(new URL('../tests/console-ui/file-double-click.lisp', import.meta.url), 'utf8');
const textSuite = readFileSync(new URL('../tests/console-ui/text-input.lisp', import.meta.url), 'utf8');
const fileSuite = readFileSync(new URL('../tests/editor-file/test.lisp', import.meta.url), 'utf8');
const documentSuite = readFileSync(new URL('../tests/console-ui/editor-document.lisp', import.meta.url), 'utf8');
const bufferSuite = readFileSync(new URL('../tests/console-ui/editor-buffer.lisp', import.meta.url), 'utf8');
const largeSuite = readFileSync(new URL('../tests/console-ui/editor-large.lisp', import.meta.url), 'utf8');
const finishingSuite = readFileSync(new URL('../tests/console-ui/editor-finishing.lisp', import.meta.url), 'utf8');
const finishingHelpers = readFileSync(new URL('../tests/console-ui/editor-finishing-helpers.lisp', import.meta.url), 'utf8');
const finishingLarge = readFileSync(new URL('../tests/console-ui/editor-finishing-large.lisp', import.meta.url), 'utf8');
const menuChromeSuite = readFileSync(new URL('../tests/console-ui/menu-chrome.lisp', import.meta.url), 'utf8');
group('console-ui standard library');
await check('editor-file import is quiet, shipped offline and never creates a backup or device operation',async()=>{
  assert.ok(COG_LIBRARY.includes('lib/editor-file.lisp'));
  assert.ok(readFileSync(new URL('../public/sw.js',import.meta.url),'utf8').includes("'./lib/editor-file.lisp'"));
  const text=await typeLines(["(require 'editor-file)", '(and (editor-file-io-ready?) (null? (directory-list "/tmp")))'],
    {compiled:true,boot:true,lib:true});
  assert.doesNotMatch(text,/error:/u);assert.ok(text.endsWith('#t\n> '),text);
});
await check('button shadows use the actual CP437220/223 half-block glyphs', () => {
  const sheet = readGlyphSheet(readFileSync(new URL('../assets/fonts/oem437_12.png', import.meta.url)));
  assert.equal(sheet.glyphWidth, 8);
  assert.equal(sheet.glyphHeight, 12);
  const glyph = sheet.glyphs[220];
  assert.ok(glyph);
  assert.ok(glyph.slice(0, 6).every(row => row.every(pixel => !pixel)));
  assert.ok(glyph.slice(6).every(row => row.every(pixel => pixel)));
  const upper = sheet.glyphs[223];
  assert.ok(upper);
  assert.ok(upper.slice(0, 6).every(row => row.every(pixel => pixel)));
  assert.ok(upper.slice(6).every(row => row.every(pixel => !pixel)));
  const right = sheet.glyphs[16], left = sheet.glyphs[17];
  assert.ok(right && left);
  assert.equal(right[1]?.[0], true);
  assert.equal(right[1]?.[6], false);
  assert.equal(right[5]?.[6], true);
  assert.equal(left[1]?.[6], true);
  assert.equal(left[1]?.[0], false);
  assert.equal(left[5]?.[0], true);
});
await check('all console-ui components and guarded example ship in the library/offline inventories', () => {
  const paths = readdirSync(new URL('../lib/console-ui/', import.meta.url))
    .filter(name => name.endsWith('.lisp')).map(name => 'lib/console-ui/' + name);
  paths.push('lib/console-ui.lisp');
  const worker = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  for (const path of paths) {
    assert.ok(COG_LIBRARY.includes(path), path);
    assert.ok(worker.includes(`'./${path}'`), path);
  }
  assert.ok(COG_EXAMPLES.includes('docs/examples/console-ui.lisp'));
  assert.ok(worker.includes("'./docs/examples/console-ui.lisp'"));
});
await check('batch CLI imports console-ui and drives data without claiming native screen capabilities', () => {
  const result = spawnSync(process.execPath, ['bin/wdos.mjs', '--timeout', '120000', 'tests/console-ui/cli.lisp'],
    { cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8', timeout: 130000 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, 'console-ui library ready\n');
});
for (const compiled of [false, true]) {
  const vm = compiled ? 'compiled' : 'reference';
  await check(`${vm} editor word navigation and Lisp depth`, async () => {
    const fixture = readFileSync(new URL('../tests/console-ui/words-depth.lisp', import.meta.url),'utf8');
    const commands = ['(load "/home/words-depth.lisp")','(define result (run-tests/report))',
      '(and (> (cadr result) 0) (= (car result) (cadr result)))'];
    for (const n of [4094,4095]) for (const c of ['(',')']) commands.push(`(wd-boundary ${n} "#\\\\${c}")`);
    commands.push(`(wd-long ${compiled ? 65536 : 2048})`);
    const text = await typeLines(commands, {compiled,boot:true,lib:true,files:{'/home/words-depth.lisp':fixture}});
    assert.doesNotMatch(text,/error:|FAIL/u); assert.ok(text.endsWith('#t\n> '.repeat(6)),text);
  });
  await check(`${vm} editor linear scalar scans preserve Unicode indexes and undo/redo`, async () => {
    const text = await typeLines(['(load "/home/editor-scans.lisp")', '(define result (run-tests/report))',
      '(and (> (cadr result) 0) (= (car result) (cadr result)))'],
      { compiled, boot: true, lib: true, files: { '/home/editor-scans.lisp': editorScansSuite } });
    assert.doesNotMatch(text, /error:|FAIL/u);
    assert.ok(text.endsWith('#t\n> '), text);
  });
  await check(`${vm} menu chrome emits final labels without transient blanks and scopes active mnemonics`,async()=>{
    const text=await typeLines(['(load "/home/menu-chrome-tests.lisp")','(define result (run-tests/report))',
      '(and (> (cadr result) 0) (= (car result) (cadr result)))'],
      {compiled,boot:true,lib:true,files:{'/home/menu-chrome-tests.lisp':menuChromeSuite}});
    assert.doesNotMatch(text,/error:|FAIL/u);assert.ok(text.endsWith('#t\n> '),text);
  });
  await check(`${vm} editor finishing search, scrollbars, status and cached syntax`,async()=>{
    // Each reference datum has a five-second budget. The large case owns a fresh editor.
    // Keep the compiled workload together and preserve assertion order in both VMs.
    const batches = compiled ? [finishingSuite + finishingLarge] : [finishingSuite, finishingLarge];
    for (const batch of batches) {
      const text = await typeLines(['(load "/home/finishing-tests.lisp")', '(define result (run-tests/report))',
        '(and (> (cadr result) 0) (= (car result) (cadr result)))'],
      { compiled, boot: true, lib: true, files: { '/home/finishing-tests.lisp':
        "(require 'console-ui)\n(require 'test)\n" + finishingHelpers + batch } });
      assert.doesNotMatch(text, /error:|FAIL/u);
      assert.ok(text.endsWith('#t\n> '), text);
    }
  });
  await check(`${vm} editor finishing dialogs search/replace and guarded target changes`,async()=>{
    const text=await typeLines([
      '(load "/home/demo.lisp")',
      '(define app (ui-editor-text-application "/tmp"))',
      '(ui-layout! app \'(80 24))',
      '(define editor (vector-ref (ui-model app) 0))',
      '(ui-text-editor-replace-selection! editor "one two one")',
      '(ui-dispatch! app (ui-key-event \'f7 #f \'() \'down))',
      '(ui-close-dialog! app "one")',
      '(unless (equal? (ui-text-editor-selection editor) \'(0 3)) (error "Find dialog"))',
      '(ui-dispatch! app (ui-key-event \'f8 #f \'() \'down))',
      '(unless (equal? (ui-text-editor-selection editor) \'(8 11)) (error "Find next"))',
      '(ui-dispatch! app (ui-key-event \'f9 #f \'() \'down))',
      '(ui-close-dialog! app "one")',
      '(ui-close-dialog! app "X")',
      '(ui-close-dialog! app \'all)',
      '(unless (equal? (ui-editor-application-text app) "X two X") (error "Replace dialogs"))',
      '(ui-dispatch! app (ui-key-event \'z #f \'(ctrl) \'down))',
      '(unless (equal? (ui-editor-application-text app) "one two one") (error "Replace all undo"))',
      '(ui-dispatch! app (ui-key-event \'f9 #f \'() \'down))',
      '(ui-close-dialog! app "one")',
      '(ui-text-editor-replace-selection! editor "changed")',
      '(define retained (ui-editor-application-text app))',
      '(ui-close-dialog! app "Y")',
      '(unless (and (not (ui-modal app)) (equal? retained (ui-editor-application-text app)) (string-search (vector-ref (ui-model app) 3) "target changed")) (error "stale replacement target"))',
      '(ui-dispatch! app (ui-key-event \'f7 #f \'() \'down))',
      '(ui-close-dialog! app #f)',
      '(unless (equal? retained (ui-editor-application-text app)) (error "Search cancel"))',
      '(display "FINISHING_DIALOGS_OK")',
    ],{compiled,boot:true,lib:true,files:{'/home/demo.lisp':example}});
    assert.doesNotMatch(text,/error:/u);assert.match(text,/FINISHING_DIALOGS_OK/u);
  });
  await check(`${vm} gap buffer and incremental indexes match oracle with line-local painting`,async()=>{
    const text=await typeLines(['(load "/home/buffer-tests.lisp")','(define result (run-tests/report))',
      '(and (> (cadr result) 0) (= (car result) (cadr result)))'],
      {compiled,boot:true,lib:true,files:{'/home/buffer-tests.lisp':bufferSuite}});
    assert.doesNotMatch(text,/error:|FAIL/u);assert.ok(text.endsWith('#t\n> '),text);
  });
  await check(`${vm} editor document lifecycle preserves formats, conflicts and captured save revisions`, async () => {
    const text=await typeLines(['(load "/home/document-tests.lisp")',
      '(define result (run-tests/report))', '(and (> (cadr result) 0) (= (car result) (cadr result)))'],
      {compiled,boot:true,lib:true,files:{'/home/document-tests.lisp':documentSuite,'/home/editor-demo.lisp':example}});
    assert.doesNotMatch(text,/error:|FAIL/u);assert.ok(text.endsWith('#t\n> '),text);
  });
  await check(`${vm} editor file service preserves UTF-8/endings and backups under conflict/write/close failures`, async () => {
    const text=await typeLines(['(load "/home/editor-file-tests.lisp")',
      '(define result (run-tests/report))', '(and (> (cadr result) 0) (= (car result) (cadr result)))'],
      {compiled,boot:true,lib:true,files:{'/home/editor-file-tests.lisp':fileSuite}});
    assert.doesNotMatch(text,/error:|FAIL/u);assert.ok(text.endsWith('#t\n> '),text);
  });
  await check(`${vm} native text adapter assembles revisioned edits and clipboard mocks preserve failures`, async () => {
    const text = await typeLines(['(load "/home/text-ui-tests.lisp")',
      '(define result (run-tests/report))', '(and (> (cadr result) 0) (= (car result) (cadr result)))'],
      {compiled, boot:true, lib:true, files:{'/home/text-ui-tests.lisp':textSuite}});
    assert.doesNotMatch(text, /error:|FAIL/u);
    assert.ok(text.endsWith('#t\n> '), text);
  });
  await check(`${vm} native text demo routes modal fields and rejects prior-owner text`, async () => {
    const text=await typeLines([
      '(load "/home/demo.lisp")',
      '(define app (ui-editor-text-application "/home"))',
      '(ui-layout! app \'(80 24))',
      '(define revision (vector-ref (vector-ref app 18) 3))',
      '(ui-dispatch! app (ui-replacement-event 1 8 revision 0 0 \'paste 0 #t "root"))',
      '(define editor (vector-ref (vector-ref (vector-ref app 18) 4) 0))',
      '(ui-text-editor-mark-saved! editor)',
      '(set! revision (vector-ref (vector-ref app 18) 3))',
      '(ui-dispatch! app (ui-key-event \'f2 #f \'() \'down))',
      '(ui-dispatch! app (ui-replacement-event 2 8 revision 0 0 \'paste 0 #t "STALE"))',
      '(unless (and (equal? (vector-ref (ui-modal app) 1) "*") (equal? (ui-text-editor-value editor) "root")) (error "prior owner text leaked"))',
      '(set! revision (vector-ref (vector-ref app 18) 3))',
      '(ui-dispatch! app (ui-replacement-event 3 8 revision 0 1 \'paste 0 #t "choice.txt"))',
      '(unless (equal? (vector-ref (ui-modal app) 1) "choice.txt") (error "modal native typing"))',
      '(ui-dispatch! app (ui-key-event \'enter #f \'() \'down))',
      '(unless (equal? (ui-text-editor-value editor) "file") (error "modal Open"))',
      '(define prompt-result #f)',
      '(ui-open-dialog! app (ui-prompt-dialog "Prompt" "Type:" "X" (lambda (app value) (set! prompt-result value))))',
      '(%ui-text-refresh! app #f)',
      '(set! revision (vector-ref (vector-ref app 18) 3))',
      '(ui-dispatch! app (ui-replacement-event 4 8 revision 0 1 \'typing 0 #t "typed"))',
      '(ui-dispatch! app (ui-key-event \'enter #f \'() \'down))',
      '(unless (and (equal? prompt-result "typed") (equal? (ui-text-editor-value editor) "file")) (error "prompt native typing"))',
      '(display "MODAL_TEXT_OK")',
    ], {compiled,boot:true,lib:true,files:{'/home/demo.lisp':example,'/home/choice.txt':'file'}});
    assert.doesNotMatch(text,/error:/u);assert.match(text,/MODAL_TEXT_OK/u);
  });
  await check(`${vm} file double-click accepts completed clicks and preserves overwrite/boundary safety`, async () => {
    const text = await typeLines(['(load "/home/file-click-tests.lisp")',
      '(define result (run-tests/report))', '(and (> (cadr result) 0) (= (car result) (cadr result)))'],
      {compiled, boot:true, lib:true, files:{'/home/file-click-tests.lisp':fileClickSuite}});
    assert.doesNotMatch(text, /error:|FAIL/u);
    assert.ok(text.endsWith('#t\n> '), text);
  });
  await check(`${vm} reusable multi-line editor navigation, bounds, viewport and painter`, async () => {
    const text = await typeLines(['(load "/home/editor-tests.lisp")',
      '(define result (run-tests/report))', '(and (> (cadr result) 0) (= (car result) (cadr result)))'],
      {compiled, boot:true, lib:true, files:{'/home/editor-tests.lisp':editorSuite}});
    assert.doesNotMatch(text, /error:|FAIL/u);
    assert.ok(text.endsWith('#t\n> '), text);
  });
  await check(`${vm} editor demo Open/Save callbacks preserve edits on cancel/refusal and perform explicit I/O`, async () => {
    const text = await typeLines([
      '(load "/home/demo.lisp")',
      '(define editor-app (ui-editor-application "/home"))',
      '(ui-layout! editor-app \'(80 24))',
      '(ui-dispatch! editor-app (ui-key-event \'f2 #f \'() \'down))',
      '(ui-close-dialog! editor-app "/home/input.txt")',
      '(unless (equal? (ui-editor-application-text editor-app) "first\\nsecond\\n") (error "editor Open"))',
      '(ui-dispatch! editor-app (ui-key-event \'end #f \'(ctrl) \'down))',
      '(ui-dispatch! editor-app (ui-key-event \'x #\\x \'() \'down))',
      '(unless (and (vector-ref (ui-model editor-app) 2) (equal? (ui-editor-application-text editor-app) "first\\nsecond\\nx")) (error "editor edit/dirty"))',
      '(ui-dispatch! editor-app (ui-key-event \'f2 #f \'() \'down))',
      '(unless (eq? (vector-ref (ui-modal editor-app) 7) \'confirm) (error "discard confirmation"))',
      '(ui-close-dialog! editor-app #f)',
      '(unless (equal? (ui-editor-application-text editor-app) "first\\nsecond\\nx") (error "cancel lost text"))',
      '(ui-dispatch! editor-app (ui-key-event \'f3 #f \'(shift) \'down))',
      '(ui-close-dialog! editor-app #f)',
      '(unless (vector-ref (ui-model editor-app) 2) (error "Save cancel cleared dirty"))',
      '(ui-dispatch! editor-app (ui-key-event \'f3 #f \'(shift) \'down))',
      '(ui-close-dialog! editor-app "/etc/editor-denied.txt")',
      '(unless (and (vector-ref (ui-model editor-app) 2) (string-prefix? "Save failed" (vector-ref (ui-model editor-app) 3))) (error "Save refusal"))',
      '(ui-dispatch! editor-app (ui-key-event \'f3 #f \'(shift) \'down))',
      '(ui-close-dialog! editor-app "/home/output.txt")',
      '(unless (and (not (vector-ref (ui-model editor-app) 2)) (equal? (call-with-input-file "/home/output.txt" (lambda (in) (read-string 256 in))) "first\\r\\nsecond\\r\\nx")) (error "saved bytes"))',
      '(ui-dispatch! editor-app (ui-key-event \'f2 #f \'() \'down))',
      '(ui-close-dialog! editor-app "/home/missing.txt")',
      '(unless (and (string-prefix? "Open failed" (vector-ref (ui-model editor-app) 3)) (equal? (ui-editor-application-text editor-app) "first\\nsecond\\nx")) (error "failed Open replaced text"))',
      '(ui-dispatch! editor-app (ui-key-event \'f2 #f \'() \'down))',
      '(ui-close-dialog! editor-app "/home/large.txt")',
      '(unless (and (string-prefix? "Open failed" (vector-ref (ui-model editor-app) 3)) (equal? (ui-editor-application-text editor-app) "first\\nsecond\\nx")) (error "oversized Open replaced text"))',
      '(display "EDITOR_IO_OK")',
    ], {compiled, boot:true, lib:true, files:{'/home/demo.lisp':example,
      '/home/input.txt':'first\r\nsecond\r\n', '/home/large.txt':'x'.repeat(262148)}});
    assert.doesNotMatch(text, /error:/u);
    assert.match(text, /EDITOR_IO_OK/u);
  });
  await check(`${vm} independently loaded Markdown parses bounded rows without an application`, async () => {
    const text=await typeLines([
      "(require 'console-ui/markdown)",
      '(unless (equal? (ui-markdown-rows "# Header\\n\\n- **bold** and `(+ 2 3)`" 30) \'((heading "Header" ((0 6 strong))) (body "") (body "- bold and (+ 2 3)" ((2 6 strong) (11 18 code))))) (error "Markdown rows"))',
      '(unless (guard (e ((error-object? e) #t)) ui-run! #f) (error "Markdown started/imported an application"))',
      '(unless (guard (e ((error-object? e) #t)) (ui-markdown-rows "x" 0) #f) (error "Markdown width"))',
      '(display "MARKDOWN_MODULE_OK")',
    ],{compiled,boot:true,lib:true});
    assert.doesNotMatch(text,/error:/u);assert.match(text,/MARKDOWN_MODULE_OK/u);
  });
  await check(`${vm} Markdown and pretty rows share clipping/staging and syntax colors`, async () => {
    const text=await typeLines([
      "(require 'console-ui/markdown)",
      '(define md-stage (%ui-paint-stage (ui-rectangle 0 0 12 1) (lambda () (ui-write-markdown-row! (ui-rectangle 0 0 12 1) (cons \'body (car (pretty-text-rows "(+ 2 \\"hi\\")" 12)))))))',
      '(unless (and (= (car (vector-ref (vector-ref md-stage 1) 3)) 50) (color=? (cadr (vector-ref (vector-ref md-stage 1) 3)) color:light-magenta) (color=? (cadr (vector-ref (vector-ref md-stage 1) 6)) color:light-green)) (error "Markdown syntax colors"))',
      '(define md-repair (%ui-paint-stage (ui-rectangle 0 0 12 4) (lambda () (unless (= (ui-draw-markdown! (ui-rectangle 0 0 12 4) "# H\\n\\ntext") 3) (error "Markdown total rows")))))',
      '(unless (every (lambda (cell) cell) (vector->list (vector-ref md-repair 1))) (error "Markdown blank repair"))',
      '(define md-empty (vector (ui-rectangle 0 0 12 1) (make-vector 12 #f)))',
      '(unless (parameterize ((%ui-repaint md-empty)) (guard (e ((error-object? e) #t)) (ui-write-markdown-row! (ui-rectangle 0 0 12 1) \'(body "x" ((0 2 code)))) #f)) (error "bad Markdown span"))',
      '(unless (every not (vector->list (vector-ref md-empty 1))) (error "invalid span drew pixels"))',
      '(display "MARKDOWN_STAGE_OK")',
    ],{compiled,boot:true,lib:true});
    assert.doesNotMatch(text,/error:/u);assert.match(text,/MARKDOWN_STAGE_OK/u);
  });
  await check(`${vm} console-ui regression suite without any games checkout`, async () => {
    const text = await typeLines([
      '(load "/home/console-ui-tests.lisp")',
      '(define ui-test-result (run-tests/report))',
      '(and (> (cadr ui-test-result) 0) (= (car ui-test-result) (cadr ui-test-result)))',
    ], { compiled, boot: true, lib: true, files: { '/home/console-ui-tests.lisp': suite } });
    assert.ok(text.endsWith('#t\n> '), text);
    assert.doesNotMatch(text, /error:|FAIL/u);
  });
  await check(`${vm} cached require is quiet and preserves procedure/owner-parameter identity`, async () => {
    const text = await typeLines(["(require 'console-ui)", '(define original-ui ui-run!)',
      '(define original-owner ui-current-application)', '77', "(require 'console-ui)",
      '(and (= _ 77) (eq? original-ui ui-run!) (eq? original-owner ui-current-application) (not (ui-current-application)))',
    ], { compiled, boot: true, lib: true });
    assert.ok(text.endsWith('#t\n> '), text);
    assert.doesNotMatch(text, /error:/u);
  });
  await check(`${vm} counter example loads as definitions only and uses the system library`, async () => {
    const text = await typeLines(['(load "/home/console-ui-demo.lisp")',
      '(and (= (ui-model (ui-counter-application)) 0) (not (ui-current-application)))',
    ], { compiled, boot: true, lib: true, files: { '/home/console-ui-demo.lisp': example } });
    assert.ok(text.endsWith('#t\n> '), text);
    assert.doesNotMatch(text, /error:|Counter:/u);
  });
  await check(`${vm} console-ui procedure documentation matches the authority`, async () => {
    const source = readFileSync(new URL('../lib/documentation.lisp', import.meta.url), 'utf8');
    const entries = [...source.matchAll(/\((ui-[^ ]+) "The system" procedure "([^"]*)"\s+"((?:Requires console-ui\.|After \(require 'console-ui\),)[^"]*)"\)/gu)];
    assert.equal(entries.length, 115);
    assert.ok(entries.some(m => m[1] === 'ui-menu-item' && m[2] === '(ui-menu-item id label kind value enabled? [mnemonic])'));
    const text = await typeLines(["(require 'console-ui)", ...entries.map(m =>
      `(equal? (documentation '${m[1]}) ${JSON.stringify(`${m[2]}\n${m[3]}`)})`)],
    { compiled, boot: true, lib: true });
    assert.doesNotMatch(text, /error:/u);
    assert.equal(text.match(/#t\n/gu)?.length, entries.length, text);
  });
}
await check('compiled editor Replace All handles 65536 matches as one undoable edit',async()=>{
  const text=await typeLines(["(require 'console-ui)",
    '(define editor (ui-text-editor (make-string 65536 #\\a) 65536 4096))',
    '(= (ui-text-editor-replace-all! editor "a" "b") 65536)',
    '(string=? (ui-text-editor-value editor) (make-string 65536 #\\b))',
    '(ui-text-editor-undo! editor)',
    '(and (string=? (ui-text-editor-value editor) (make-string 65536 #\\a)) (not (ui-text-editor-can-undo? editor)))'],
    {compiled:true,boot:true,lib:true});
  assert.doesNotMatch(text,/error:|#f\n/u);assert.equal(text.match(/#t\n/gu)?.length,4,text);
});
await check('compiled large gap buffer keeps editing/paint/context lazy and refuses exact limits atomically',async()=>{
  const text=await typeLines(['(load "/home/large-buffer-tests.lisp")','(define result (run-tests/report))',
    '(and (> (cadr result) 0) (= (car result) (cadr result)))'],
    {compiled:true,boot:true,lib:true,files:{'/home/large-buffer-tests.lisp':largeSuite}});
  assert.doesNotMatch(text,/error:|FAIL/u);assert.ok(text.endsWith('#t\n> '),text);
});
report();
