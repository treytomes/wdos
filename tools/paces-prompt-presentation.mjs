/** Semantic system spans, data-only configuration, and trusted lexical input. */
import assert from 'node:assert/strict';
import { color as palette } from '../src/display/color.js';
import { presentationSnapshot, syntaxTokens, updateSyntaxTokens, SYNTAX_LIMIT } from '../src/input/presentation.js';
import { TextDisplay } from '../src/display/text.js';
import { Host, Memory, SYSCALL } from '../src/os/index.js';
import { createRoot } from '../src/fs/root.js';
import { OpfsProvider } from '../src/fs/providers/opfs.js';
import { store, addFile } from './opfs-fake.mjs';
import { presentationPrompt } from './prompt-presentation-fixtures.mjs';
import { ATLAS, check, group, makeKeyboard, pageOf, report } from './paces-fixtures.mjs';

group('prompt presentation');
await check('syntax snapshots bound/copy palette and preserve multiline string/comment context', () => {
  const wire = [true, true, false, '', Array(12).fill(false), false];
  const settings = presentationSnapshot(wire);
  assert.ok(settings); assert.ok(Object.isFrozen(settings.palette));
  wire[1] = false; assert.equal(settings.syntax, true);
  assert.equal(presentationSnapshot([true, true, false, 'x'.repeat(SYNTAX_LIMIT + 1), Array(12).fill(false), false]), null);
  assert.deepEqual(syntaxTokens([...'end" 42)'], '(list "start\n').map(t => t.kind), ['string', 'space', 'number', 'delimiter']);
  assert.deepEqual(syntaxTokens([...'end|# #\\) \'foo'], '#|start #|nested|#\n').map(t => t.kind),
    ['comment', 'space', 'character', 'space', 'quote', 'symbol']);
  assert.deepEqual(syntaxTokens([...'#xCA -3/4 .5 1e2 #t .'], '').filter(t => t.kind !== 'space').map(t => t.kind),
    ['number', 'number', 'number', 'number', 'symbol', 'symbol']);
  assert.deepEqual(syntaxTokens([...'a'], 'x'.repeat(SYNTAX_LIMIT + 1)), []);
  assert.deepEqual(syntaxTokens([...'#;foo'], '').map(t => t.kind), ['comment', 'symbol']);
  for (const [old, next, prefix] of [
    ['(foo 42)', '(foo 43)', ''], ['end" 42)', 'end" #\\x)', '(list "start\n'],
    ['end|# foo', 'end|# "foo', '#|start\n'], ['foo bar', 'foobar', ''],
  ]) {
    const spans = syntaxTokens([.../** @type {string} */ (old)], /** @type {string} */ (prefix));
    assert.deepEqual(updateSyntaxTokens([.../** @type {string} */ (next)], /** @type {string} */ (prefix), /** @type {string} */ (old), spans),
      syntaxTokens([.../** @type {string} */ (next)], /** @type {string} */ (prefix)));
  }
  const original = syntaxTokens([...'a b c d'], '');
  assert.equal(updateSyntaxTokens([...'a b c de'], '', 'a b c d', original)[0], original[0], 'stable lexical prefix is reused');
  let seed = 19;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
  for (const prefix of ['', '(list "prior\n', '#|prior #|nested|#\n', '(list |prior\n']) {
    let chars = [...'end" #\\) #xCA foo ;comment'];
    let spans = syntaxTokens(chars, prefix);
    for (let i = 0; i < 300; i++) {
      const previous = chars.join('');
      const at = random() % (chars.length + 1);
      const inserted = [...'a #|;"\\()12,'][random() % 12] ?? ' ';
      chars.splice(at, random() % 2, inserted);
      spans = updateSyntaxTokens(chars, prefix, previous, spans);
      assert.deepEqual(spans, syntaxTokens(chars, prefix), `incremental edit ${i}: ${prefix}/${chars.join('')}`);
    }
  }
});
await check('syntax input is cell-only, cached for cursor motion, excludes masked/application reads and handles tabs/resize', async () => {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
  text.layout(pageOf(640, 120));
  const wire = [true, true, false, '', Array(12).fill(false), false];
  text.color = palette.magenta;
  for (const tab of [4, 8]) {
    text.clear(); text.tabWidth = tab;
    const accepted = text.input({ presentation: wire });
    for (const key of '(foo\t42 "x" #\\) ;comment') keyboard.key(key === '\t' ? 'Tab' : key);
    assert.equal(text.typing, '(foo\t42 "x" #\\) ;comment');
    assert.deepEqual(text.getCellColor(0, 0).fg, palette.lightCyan);
    assert.deepEqual(text.getCellColor(1, 0).fg, palette.magenta);
    assert.deepEqual(text.getCellColor(tab === 4 ? 8 : 8, 0).fg, palette.lightGreen);
    const state = /** @type {any} */ (text)._input;
    const spans = state.syntaxTokens;
    keyboard.key('ArrowLeft'); keyboard.key('Home');
    assert.equal(state.syntaxTokens, spans, 'cursor-only paint reuses spans');
    text.layout(pageOf(647, 120)); // CSS-only resize preserves the editor.
    assert.deepEqual(text.color, palette.magenta);
    keyboard.key('End'); keyboard.key('Enter');
    assert.equal(await accepted, '(foo\t42 "x" #\\) ;comment');
    text.layout(pageOf(640, 120));
  }
  const resized = text.input({ presentation: wire, value: '42' });
  text.layout(pageOf(192, 120));
  assert.equal(await resized, null, 'grid resize keeps the existing cancellation contract');
  for (const options of [{}, { presentation: wire, mask: '*' }]) {
    text.clear(); const accepted = text.input(options);
    keyboard.key('(');
    assert.deepEqual(text.getCellColor(0, 0).fg, palette.magenta);
    keyboard.key('Enter'); await accepted;
  }
  text.layout(pageOf(96, 36));
  text.clear(); text.row = 2;
  const wrapped = text.input({ presentation: wire });
  for (const key of '(foo 42 "x")') keyboard.key(key);
  const numberRow = Array.from({ length: text.rows }, (_, row) => ({
    row, line: Array.from({ length: text.cols }, (_, col) => text.cell(col, row)).join(''),
  })).find(r => r.line.includes('42'));
  assert.ok(numberRow);
  assert.deepEqual(text.getCellColor(numberRow.line.indexOf('42'), numberRow.row).fg, palette.lightGreen);
  keyboard.key('Enter'); assert.equal(await wrapped, '(foo 42 "x")');
  text.layout(pageOf(0, 0)); text.clear();
  const tiny = text.input({ presentation: wire, value: '42' });
  assert.equal(text.typing, '4', 'minimum grid retains existing fitting, not invented Unicode/layout semantics');
  assert.deepEqual(text.getCellColor(0, 0).fg, palette.lightGreen);
  keyboard.key('Escape'); assert.equal(await tiny, null);
  assert.deepEqual(text.color, palette.magenta);
  text.consoleInput.dispose();
});
for (const compiled of [false, true]) {
  const label = compiled ? 'compiled' : 'reference';
  await check(`${label}: valid copied settings, malformed/circular data, protected helpers and no last-result mutation`, async () => {
    const p = await presentationPrompt(compiled);
    try {
      await p.type('42');
      await p.type("(set-console-presentation! '((syntax . #f) (restart-status . #f)))");
      await p.type('_'); assert.ok(p.rows().includes('42'));
      await p.type('(console-presentation-settings)');
      assert.ok(p.rows().some(r => r === '((diagnostics . #t) (syntax . #f) (restart-status . #f) (palette))'));
      await p.type("(define config (list (cons 'syntax #t)))");
      await p.type('(set-console-presentation! config)');
      await p.type('(set-cdr! (car config) #f)');
      await p.type('(console-presentation-settings)');
      assert.ok(p.rows().some(r => r.includes('(syntax . #t)')));
      await p.type("(define circular (list (cons 'syntax #f)))");
      await p.type('(set-cdr! circular circular)');
      await p.type("(hash-table-set! *env* 'presentation circular)");
      await p.type('(console-presentation-settings)');
      assert.ok(p.rows().some(r => r.includes('(syntax . #t)')));
      for (const bad of ["'((syntax . 1))", "'((unknown . #t))", "'((syntax . #t) (syntax . #f))",
        "(list (cons 'palette (list (cons 'number 42))))",
        "(list (cons 'palette (list (cons 'unknown color:red))))",
        "(list (cons 'palette (list (cons 'number color:red) (cons 'number color:blue))))", 'circular']) {
        await p.type(`(guard (e (#t 'refused)) (set-console-presentation! ${bad}))`);
        assert.ok(p.rows().includes('refused'));
      }
      await p.type('(reset-console-presentation!)');
      await p.type('(define inspected (console-presentation-settings))');
      await p.type('(set-cdr! (car inspected) #f)');
      await p.type('(console-presentation-settings)');
      assert.ok(p.rows().some(r => r === '((diagnostics . #t) (syntax . #t) (restart-status . #f) (palette))'));
      await p.type('(define console-presentation-settings (lambda () (error "callback")))');
      await p.type('(define %presentation-current (lambda () (error "callback")))');
      p.fill('(');
      assert.deepEqual(p.text.getCellColor(p.text.column - 1, p.text.row).fg, palette.lightCyan);
      assert.deepEqual(p.text.color, palette.lightGray);
    } finally { p.close(); }
  });
  await check(`${label}: system error prefix/restarts versus fake output, partial-output order and selected style`, async () => {
    const p = await presentationPrompt(compiled);
    try {
      await p.type('(set-console-colors! color:magenta color:black)');
      await p.type('(display "error: fake\\nrestarts: fake\\n")');
      assert.deepEqual(p.cell('error: fake', 1).fg, palette.magenta);
      assert.deepEqual(p.cell('restarts: fake', 1).fg, palette.magenta);
      await p.type('(begin (display "partial") (error "actual"))');
      assert.ok(p.rows().includes('partialerror: actual'));
      const at = p.cell('partialerror: actual');
      assert.deepEqual(p.text.getCellColor(at.column + 7, at.row).fg, palette.lightRed);
      assert.deepEqual(p.text.getCellColor(at.column + 14, at.row).fg, palette.magenta);
      const restart = p.rows().map((r, i) => r.startsWith('restarts:') && r !== 'restarts: fake' ? i : -1).filter(i => i >= 0).pop() ?? -1;
      assert.deepEqual(p.text.getCellColor(0, restart).fg, palette.lightCyan);
      assert.deepEqual(p.text.color, palette.magenta);
      assert.equal(p.text.inverse, false);
      if (compiled) await p.type('abort');
      assert.ok(!p.rows().some(r => /^(aborted|continued) break/u.test(r)));
    } finally { p.close(); }
  });
  await check(`${label}: transparent/light/inverse contrast, explicit palette, diagnostics-off and handled conditions`, async () => {
    const p = await presentationPrompt(compiled, { backdrop: [255, 255, 255] });
    try {
      await p.type('(set-console-colors! color:magenta color:transparent)');
      await p.type('(error "light")');
      assert.deepEqual(p.cell('error: light').fg, palette.red);
      if (compiled) await p.type('abort');
      await p.type('(set-console-colors! color:white color:black)');
      await p.type('(set-console-inverse! #t)');
      await p.type('(error "inverse")');
      assert.deepEqual(p.cell('error: inverse').fg, palette.red);
      assert.equal(p.text.inverse, true);
      assert.deepEqual(p.text.color, palette.white);
      if (compiled) await p.type('abort');
      await p.type('(set-console-inverse! #f)');
      await p.type("(set-console-presentation! (list (cons 'palette (list (cons 'error color:yellow)))))");
      await p.type('(error "explicit")');
      assert.deepEqual(p.cell('error: explicit').fg, palette.yellow);
      if (compiled) await p.type('abort');
      await p.type("(set-console-presentation! '((diagnostics . #f)))");
      await p.type('(error "plain")');
      assert.deepEqual(p.cell('error: plain').fg, palette.white);
      if (compiled) await p.type('abort');
      await p.type('(guard (e (#t (condition-report e))) (error "handled"))');
      assert.deepEqual(p.cell('"handled"', 1).fg, palette.white);
    } finally { p.close(); }
  });
  await check(`${label}: trusted syntax continuation strings/comments, completion and application read exclusion`, async () => {
    const p = await presentationPrompt(compiled);
    try {
      await p.type('(set-console-colors! color:magenta color:black)');
      await p.type('(list "first');
      p.fill('second" 42)');
      assert.deepEqual(p.text.getCellColor(0, p.text.row).fg, palette.lightMagenta);
      const number = p.cell('second" 42)');
      assert.deepEqual(p.text.getCellColor(number.column + 8, number.row).fg, palette.lightGreen);
      await p.type('');
      await p.type('(list #|first');
      p.fill('second|# 42)');
      assert.deepEqual(p.text.getCellColor(0, p.text.row).fg, palette.lightGray);
      await p.type('');
      p.fill('(get-internal-real-ti');
      p.keyboard.key(' ', { ctrlKey: true });
      assert.equal(p.text.typing, '(get-internal-real-time');
      p.keyboard.key('Escape'); await p.settle();
      await p.type('(read-line)', false);
      await p.settle(() => p.text.inputActive);
      p.fill('(42)');
      assert.deepEqual(p.text.getCellColor(p.text.column - 4, p.text.row).fg, palette.magenta);
      await p.type('');
    } finally { p.close(); }
  });
  await check(`${label}: deferred reporting refusal once, capability fallback and output redirection retain original reports`, async () => {
    const p = await presentationPrompt(compiled);
    try {
      await p.type('7');
      Object.defineProperty(p.text, 'setConsoleCell', { value: undefined, configurable: true });
      await p.type('(begin (set-console-cell! 0 35 88) 42)');
      assert.equal(p.rows().filter(r => r.startsWith('error: console-flush:')).length, 1);
      Reflect.deleteProperty(p.text, 'setConsoleCell');
      if (compiled) await p.type('abort');
      await p.type('_'); assert.ok(p.rows().includes('7'));
      Object.defineProperty(p.text, 'cursorBlink', { value: undefined, configurable: true });
      await p.type('(error "query-fallback")');
      assert.deepEqual(p.cell('error: query-fallback').fg, palette.lightGray);
      Reflect.deleteProperty(p.text, 'cursorBlink');
      if (compiled) await p.type('abort');
      await p.type('(with-output-to-file "/tmp/redirected" (lambda () (display "file-only") (error "redirected-error")))');
      assert.ok(p.rows().includes('error: redirected-error'));
      assert.ok(!p.rows().includes('file-onlyerror: redirected-error'));
      if (compiled) await p.type('abort');
    } finally {
      Reflect.deleteProperty(p.text, 'setConsoleCell'); Reflect.deleteProperty(p.text, 'cursorBlink');
      p.close();
    }
  });
  await check(`${label}: diagnostic spans preserve pending wrap, caret advance, tabs and last result`, async () => {
    const p = await presentationPrompt(compiled);
    try {
      await p.type('42');
      await p.type("(hash-table-set! *env* 'tab-width 4)");
      await p.type('(set-console-colors! color:magenta color:black)');
      await p.type('(begin (clear) (display (make-string 80 #\\p)) (error "wrapped"))');
      assert.equal(p.rows()[0], 'p'.repeat(80));
      assert.equal(p.rows()[1], 'error: wrapped');
      assert.deepEqual(p.text.getCellColor(0, 1).fg, palette.lightRed);
      assert.deepEqual(p.text.getCellColor(7, 1).fg, palette.magenta);
      assert.equal(p.text.tabWidth, 4);
      assert.deepEqual(p.text.color, palette.magenta);
      if (compiled) await p.type('abort');
      await p.type('_'); assert.ok(p.rows().includes('42'));
    } finally { p.close(); }
  });
}
await check('compiled: accepted continue restores raw/G4 scopes and frame waits, warning/status colors and last result', async () => {
  /** @param {() => boolean} done observe without granting a frame */
  const withoutFrame = async done => {
    for (const start = Date.now(); Date.now() - start < 10000;) {
      if (done()) return;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail('worker did not reach frame wait');
  };
  for (const scope of ["(with-console-input-mode 'raw", "(with-input-events '(text composition edit replacement)"]) {
    const p = await presentationPrompt(true);
    try {
      await p.type('7');
      await p.type("(set-console-presentation! '((restart-status . #t)))");
      await p.type(`${scope} (lambda () (wait-frame) (display "done\\n")))`, false);
      await withoutFrame(() => p.machine.host.waitingForFrame);
      assert.equal(p.machine.interrupt(), true); await p.settle();
      assert.deepEqual(p.cell('error: interrupted').fg, palette.yellow);
      assert.equal(p.text.consoleInput.mode, 'line');
      await p.type('continue', false);
      await withoutFrame(() => p.machine.host.waitingForFrame);
      assert.ok(p.rows().includes('continued break 1'));
      assert.deepEqual(p.cell('continued break 1').fg, palette.lightGreen);
      assert.equal(p.text.consoleInput.mode, 'raw');
      assert.equal(p.machine.host.waitingForFrame, true);
      await p.settle();
      assert.ok(p.rows().includes('done'));
      await p.type('_'); assert.ok(p.rows().includes('7'));
      assert.equal(p.text.consoleInput.mode, 'line');
    } finally { p.close(); }
  }
});
await check('reference: interruption after partial output/frame replay restores raw owner and emits one warning', async () => {
  const p = await presentationPrompt(false);
  try {
    await p.type('7');
    await p.type("(with-console-input-mode 'raw (lambda () (display \"partial\") (wait-frame)))", false);
    assert.equal(p.machine.host.waitingForFrame, true);
    assert.equal(p.machine.interrupt(), true); await p.settle();
    assert.equal(p.rows().filter(r => r === 'partialerror: interrupted').length, 1);
    const at = p.cell('partialerror: interrupted');
    assert.deepEqual(p.text.getCellColor(at.column + 7, at.row).fg, palette.yellow);
    assert.equal(p.text.consoleInput.mode, 'line');
    await p.type('_'); assert.ok(p.rows().includes('7'));
  } finally { p.close(); }
});
await check('compiled: nested accepted abort status only at actual destination, internal abort/invalid choice excluded', async () => {
  const p = await presentationPrompt(true);
  try {
    await p.type("(set-console-presentation! '((restart-status . #t)))");
    await p.type('(car 1)'); await p.type('(car 2)');
    await p.type('999');
    assert.ok(!p.rows().some(r => r.startsWith('aborted break')));
    await p.type('(abort)');
    assert.ok(!p.rows().some(r => r.startsWith('aborted break')));
    await p.type('abort');
    assert.ok(p.rows().includes('aborted break 2'));
    await p.type('abort');
    assert.ok(p.rows().includes('aborted break 1'));
    await p.type('(restart-case (invoke-restart \'abort) (abort () 17))');
    assert.equal(p.rows().filter(r => r.startsWith('aborted break')).length, 2);
    await p.type('(restart-case (error "application-abort") (abort () 19))');
    await p.type('abort');
    assert.ok(p.rows().includes('19'));
    assert.equal(p.rows().filter(r => r.startsWith('aborted break')).length, 2, 'an offered application abort is not a debugger-owned target');
    await p.type('(car 3)'); await p.type('(car 4)');
    await p.type('1');
    assert.equal(p.rows().filter(r => r === 'aborted break 1').length, 2, 'outer restart names its own level');
  } finally { p.close(); }
});
await check('compiled: cancelled argument and reporting fallback never invent accepted status', async () => {
  const p = await presentationPrompt(true);
  try {
    await p.type("(set-console-presentation! '((restart-status . #t)))");
    await p.type('missing');
    await p.type('use-value', false); await p.settle(() => p.text.inputActive);
    p.keyboard.key('Escape'); await p.settle();
    assert.ok(!p.rows().some(r => /^(aborted|continued) break/u.test(r)));
    Object.defineProperty(p.text, 'cursorBlink', { value: undefined, configurable: true });
    await p.type('abort');
    assert.ok(!p.rows().some(r => /^(aborted|continued) break/u.test(r)));
  } finally { Reflect.deleteProperty(p.text, 'cursorBlink'); p.close(); }
});
for (const compiled of [false, true]) {
  await check(`${compiled ? 'compiled' : 'reference'}: pending file/frame replay emits original diagnostic once and keeps earlier literal output`, async () => {
    const root = store();
    const file = addFile(root, 'answer'); file.data = new TextEncoder().encode('ok\n');
    let started = false;
    let release = () => {};
    const waiting = new Promise(resolve => { release = () => resolve(undefined); });
    const snapshot = file.getFile.bind(file);
    file.getFile = async () => { started = true; await waiting; return snapshot(); };
    const p = await presentationPrompt(compiled, { home: new OpfsProvider({ root }) });
    try {
      await p.type('(set-console-colors! color:magenta color:black)');
      await p.type('(begin (display "before") (wait-frame) (call-with-input-file "/home/answer" read-line) (error "after"))', false);
      await p.settle(() => started);
      release(); await p.settle();
      const all = p.rows().join('\n');
      assert.equal((all.match(/beforeerror: after/gu) ?? []).length, 1);
      const at = p.cell('beforeerror: after');
      assert.deepEqual(at.fg, palette.magenta);
      assert.deepEqual(p.text.getCellColor(at.column + 6, at.row).fg, palette.lightRed);
      if (compiled) await p.type('abort');
    } finally { release(); p.close(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: custom prompt and syntax themes preserve selected style/history/read errors`, async () => {
    const p = await presentationPrompt(compiled);
    try {
      await p.type('(set-console-colors! color:magenta color:black)');
      await p.type("(set-prompt! (list (prompt-segment \"custom:\" color:yellow)) \"$ \")");
      await p.type("(set-console-presentation! (list (cons 'palette (list (cons 'delimiter color:light-red) (cons 'symbol color:light-green)))))");
      p.fill('(foo 42)');
      const at = p.cell('custom:$ (foo 42)');
      assert.deepEqual(at.fg, palette.yellow);
      assert.deepEqual(p.text.getCellColor(at.column + 9, at.row).fg, palette.lightRed);
      assert.deepEqual(p.text.getCellColor(at.column + 10, at.row).fg, palette.lightGreen);
      assert.deepEqual(p.text.color, palette.magenta);
      p.keyboard.key('Escape'); await p.settle();
      await p.type('42');
      p.keyboard.key('ArrowUp');
      assert.equal(p.text.typing, '42');
      assert.deepEqual(p.text.getCellColor(p.text.column - 2, p.text.row).fg, palette.lightGreen);
      p.keyboard.key('Escape'); await p.settle();
      await p.type(')');
      assert.deepEqual(p.cell('error:').fg, palette.lightRed);
      await p.type('_'); assert.ok(p.rows().includes('42'));
    } finally { p.close(); }
  });
}
await check('compiled: interactive restart value is trusted Lisp and cancellation never claims accepted status', async () => {
  const p = await presentationPrompt(true);
  try {
    await p.type('(* 2 missing)');
    await p.type('use-value', false); await p.settle(() => p.text.inputActive);
    p.fill('(+ 20 1)');
    const at = p.cell('value: (+ 20 1)');
    assert.deepEqual(p.text.getCellColor(at.column + 7, at.row).fg, palette.lightCyan);
    assert.deepEqual(p.text.getCellColor(at.column + 10, at.row).fg, palette.lightGreen);
    await p.type(''); assert.ok(p.rows().includes('42'));
  } finally { p.close(); }
});
await check('compiled: canonical settings survive images, snapshots refresh and native traps keep selected style', async () => {
  const p = await presentationPrompt(true, { home: new OpfsProvider({ root: store() }) });
  try {
    await p.type("(set-console-presentation! (list (cons 'palette (list (cons 'number color:yellow)))))");
    await p.type('(save "/home/presentation.wdimg")');
    await p.type('(reset-console-presentation!)');
    await p.type('(restore "/home/presentation.wdimg")');
    p.fill('42');
    assert.deepEqual(p.text.getCellColor(p.text.column - 2, p.text.row).fg, palette.yellow);
    p.keyboard.key('Escape'); await p.settle();
    await p.type('(define (%trap) (%car 1))');
    await p.type('(set-console-colors! color:magenta color:black)');
    await p.type('(%trap)');
    assert.deepEqual(p.text.color, palette.magenta);
    assert.equal(p.text.consoleInput.mode, 'line');
    assert.deepEqual(p.cell('error:').fg, palette.lightRed);
  } finally { p.close(); }
});
await check('worker fault is source-classified, restores raw owner/style and preserves exact report with plain host fallback', async () => {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
  text.layout(pageOf(640, 120)); text.color = palette.magenta;
  const host = new Host({ terminal: text, memory: new Memory(), vfs: createRoot() });
  text.consoleInput.setMode('raw');
  host.reportWorkerFault('error: ', 'the machine stopped: failed\n', [true, true, false, '', Array(12).fill(false), false]);
  assert.deepEqual(text.getCellColor(0, 0).fg, palette.lightRed);
  assert.deepEqual(text.getCellColor(7, 0).fg, palette.magenta);
  assert.deepEqual(text.color, palette.magenta);
  assert.equal(text.consoleInput.mode, 'line');
  let printed = '';
  const plain = new Host({ terminal: { print: s => { printed += s; }, clear() {} }, memory: new Memory(), vfs: createRoot() });
  plain.reportWorkerFault('error: ', 'the machine stopped: failed\n', undefined);
  assert.equal(printed, 'error: the machine stopped: failed\n');
  text.consoleInput.dispose();
});
await check('compiled: keys/painting make no VM calls and restart text uses bounded envelopes, not per-character transport', async () => {
  /** @type {any[]} */ const messages = [];
  const p = await presentationPrompt(true, { observe: m => messages.push(m) });
  try {
    messages.length = 0;
    p.fill('('.repeat(100));
    for (let i = 0; i < 100; i++) p.keyboard.key('ArrowLeft');
    assert.equal(messages.length, 0, 'typing and cursor repaint stay page-local');
    p.keyboard.key('Escape'); await p.settle();
    messages.length = 0;
    const cases = Array.from({ length: 16 }, (_, i) => `(r${i} () ${i})`).join(' ');
    await p.type(`(restart-case (error "many-restarts") ${cases})`);
    const output = messages.filter(m => m.type === 'call' && m.number === SYSCALL.write_cells);
    assert.ok(output.length < 16, `${output.length} writes for a single restart list`);
    for (const m of messages.filter(m => m.type === 'console-batch')) assert.ok(m.bytes.length <= 3072);
    assert.ok(messages.filter(m => m.type === 'prompt-presentation').length <= 2);
    await p.type('abort');
  } finally { p.close(); }
});
await check('compiled: long trusted continuation metadata stays in line scratch and retains exact source', async () => {
  /** @type {any[]} */ const messages = [];
  const p = await presentationPrompt(true, { observe: m => messages.push(m) });
  try {
    await p.type('(list "' + 'a'.repeat(1600));
    await p.type('a'.repeat(1600));
    await p.type('a'.repeat(1600));
    const metadata = messages.filter(m => m.type === 'prompt-presentation').pop()?.presentation;
    assert.ok(metadata && metadata[3].length > 4096);
    assert.equal(presentationSnapshot(metadata)?.prefix?.length, 4810);
    await p.type('")');
    await p.type('(string-length (car _))');
    assert.ok(p.rows().includes('4803'));
    assert.ok(!p.rows().some(r => r.startsWith('error:')));
  } finally { p.close(); }
});
report();
