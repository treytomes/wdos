/** Styled file viewing and paging through actual Lisp VMs and console input. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { COG_LIBRARY, createCogKernel } from '../src/cog/kernel.js';
import { PROGRAMS, SEED_FILES } from '../src/cog/programs.js';
import { createRoot } from '../src/fs/root.js';
import { Machine } from '../src/os/index.js';
import { TextDisplay } from '../src/display/text.js';
import { rgba } from '../src/display/color.js';
import { compiledKernel, typeLines } from './cog-transcripts.mjs';
import { APP_CONFIG } from './app-config.mjs';
import { ATLAS, check, group, makeKeyboard, pageOf, report } from './paces-fixtures.mjs';

import { createReplWorkerKernel } from '../src/wasm/repl-worker-kernel.js';
import { spawnNodeWorker } from './repl-worker-node.mjs';
import { SYSCALL } from '../src/os/abi.js';
import { CONSOLE_CONTROL } from '../src/fs/control.js';

/** Hold one matching worker message; never synthesize a read or its result.
 * @param {(message: any) => boolean} matches */
function holdFirst(matches) {
  /** @type {null | (() => void)} */
  let deliver = null;
  let matched = false;
  return {
    /** @param {(message: any) => void} handler */
    wrap: handler => (/** @type {any} */ message) => {
      if (matched || !matches(message)) return handler(message);
      matched = true;
      deliver = () => handler(message);
    },
    ready: () => deliver !== null,
    release() {
      if (!deliver) throw new Error('no held message');
      const send = deliver;
      deliver = null;
      send();
    },
  };
}

/** @param {boolean} compiled @param {Record<string, string>} [files]
 * @param {ReturnType<typeof holdFirst>} [gate] */
function prompt(compiled, files = {}, gate) {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
  text.layout(pageOf(640, 120));
  /** @type {Machine | null} */
  let held = null;
  const vfs = createRoot({
    sink: bytes => /** @type {Machine} */ (held).host.printCells(bytes),
    seed: [...SEED_FILES, ...COG_LIBRARY.map(path =>
      /** @type {const} */ ([`/${path}`, readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')])),
      ['/home/rows.txt', Array.from({length: 30}, (_, i) => `LINE${String(i + 1).padStart(2, '0')}`).join('\n')],
      ['/home/paint.lisp', '(+ 2 "hi")\n'],
      ...Object.entries(files)],
  });
  /** @type {import('../src/wasm/repl-worker-kernel.js').WorkerPort[]} */
  const ports = [];
  const kernel = gate ? createReplWorkerKernel({
    runtime: new Uint8Array(readFileSync(new URL('../assets/wasm/wdos-runtime.wasm', import.meta.url))),
    compiler: new Uint8Array(readFileSync(new URL('../assets/wasm/wdos-compiler.wasm', import.meta.url))),
    config: APP_CONFIG, interactive: false,
    spawn() {
      const port = spawnNodeWorker();
      ports.push(port);
      return { ...port, listen: handler => port.listen(gate.wrap(handler)) };
    },
  }) : compiled ? compiledKernel(true, ports) : createCogKernel({
    config: APP_CONFIG,
    readLib: path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'),
  });
  const machine = new Machine({ terminal:text, kernel, vfs });
  held = machine;
  machine.boot();
  const rows = () => Array.from({length:text.rows}, (_, y) =>
    Array.from({length:text.cols}, (_, x) => text.cell(x, y)).join('').trimEnd());
  /** @param {() => boolean} done */
  const until = async done => {
    for (const start = Date.now(); Date.now() - start < 15000;) {
      machine.tick();
      await new Promise(resolve => setTimeout(resolve, 5));
      if (done()) return;
    }
    assert.fail(`timed out:\n${rows().join('\n')}`);
  };
  /** @param {string} key */
  const press = key => { keyboard.key(key); keyboard.release(key); };
  return {
    text, machine, keyboard, rows, until, press,
    /** @param {string} line */
    async type(line) {
      for (const c of line) press(c);
      press('Enter');
      await Promise.resolve();
      machine.tick();
    },
    close() {
      machine.host.closeFiles();
      text.consoleInput.dispose();
      for (const port of ports) port.terminate();
    },
  };
}

group('console view');
await check('view/more are lazy /bin commands and console-view ships offline', () => {
  assert.ok(PROGRAMS['view.lisp'] && PROGRAMS['more.lisp']);
  assert.ok(COG_LIBRARY.includes('lib/console-view.lisp'));
  assert.ok(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8').includes("'./lib/console-view.lisp'"));
});
await check('batch CLI renders without acquiring input or emitting console controls', () => {
  const result = spawnSync(process.execPath, ['bin/wdos.mjs', 'tests/console-view/cli.lisp'],
    {encoding:'utf8', timeout:40000});
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, 'CLI\n\nbold text\n; source\n(+ 1 2)\n');
});
for (const compiled of [false, true]) {
  const vm = compiled ? 'compiled' : 'reference';
  await check(`${vm} redirected SVG is source text, not graphics or source evaluation`,async()=>{
    const source='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">\n<text>(set! svg-probe 99)</text>\n</svg>\n';
    const text=await typeLines([
      '(define svg-probe 0)',
      `(unless (equal? (with-output-to-string (lambda () (view "/home/Vector.SVG"))) ${JSON.stringify(source)}) (error "SVG source changed"))`,
      `(unless (equal? (with-output-to-string (lambda () (more (view "/home/Vector.SVG")))) ${JSON.stringify(source)}) (error "SVG more source changed"))`,
      '(unless (= svg-probe 0) (error "SVG evaluated code"))','(display "SVG_SOURCE_OK")',
    ],{compiled,boot:true,lib:true,files:{'/home/Vector.SVG':source}});
    assert.doesNotMatch(text,/error:/u);assert.match(text,/SVG_SOURCE_OK/u);
  });
  await check(`${vm} file viewing preserves source, renders Markdown, sanitizes and redirects without input`, async () => {
    const text = await typeLines([
      '(define probe 0)',
      '(unless (equal? (with-output-to-string (lambda () (view "/home/a.lisp"))) "; keep\\n(set! probe 99)\\n") (error "source changed"))',
      '(unless (= probe 0) (error "view evaluated source"))',
      '(unless (equal? (with-output-to-string (lambda () (more (view "/home/a.md")))) "Hello\\n\\nbold text\\n") (error "Markdown"))',
      '(unless (equal? (with-output-to-string (lambda () (view "/home/plain.txt"))) "a       b\\nx y \\n") (error "plain normalization"))',
      '(unless (equal? (with-output-to-string (lambda () (view "/home/exact.txt"))) (string-append (make-string 80 #\\x) "\\nZ\\n")) (error "extra wrapped row"))',
      '(unless (equal? (with-output-to-string (lambda () (view "/home/empty.txt"))) "") (error "empty output"))',
      '(unless (guard (e ((file-error? e) #t)) (view "/home/missing") #f) (error "missing file"))',
      '(display "VIEW_OK")',
    ], {compiled, boot:true, lib:true, files:{
      '/home/a.lisp': '; keep\n(set! probe 99)\n', '/home/a.md':'# Hello\n\n**bold** text\n',
      '/home/plain.txt': 'a\tb\r\nx\u001by\u0000\n', '/home/exact.txt': `${'x'.repeat(80)}\nZ`,
      '/home/empty.txt':'',
    }});
    assert.doesNotMatch(text, /error:/u);
    assert.match(text, /VIEW_OK/u);
  });
  await check(`${vm} long Markdown keeps headings/emphasis and complete fenced blocks`, async () => {
    const source = '# Start\n' + 'ordinary text repeated to make the document larger than 8192.\n'.repeat(150) +
      '## More\n**bold** *em* `code`\n```lisp\n"multi\nline"\n```\n# End\n';
    assert.ok(source.length > 8192);
    const text = await typeLines([
      '(define captured (with-output-to-string (lambda () (view "/home/long.md"))))',
      '(unless (and (string-prefix? "Start\\n" captured) (string-suffix? "More\\nbold em code\\n\\"multi\\nline\\"\\nEnd\\n" captured) (not (string-search captured "styled limit"))) (error "large Markdown downgraded"))',
      '(display "LONG_MD_OK")',
    ], {compiled, boot:true, lib:true, files:{'/home/long.md':source}});
    assert.doesNotMatch(text, /error:/u);
    assert.match(text, /LONG_MD_OK/u);
  });
  await check(`${vm} incremental Markdown matches bounded renderer including CRLF and unclosed fences`, async () => {
    const sources = [
      '# Title\r\n\r\n- **bold** and `code`\r\n```lisp\r\n"multi\r\nline"\r\n```\r\n## End\r\n',
      '# Title\n```lisp\nliteral\n## Unclosed\n',
      '\n\n# Blank\n\n',
    ];
    const text = await typeLines(sources.flatMap((source, i) => [
      `(define actual${i} (with-output-to-string (lambda () (view "/home/oracle${i}.md"))))`,
      `(define expected${i} (with-output-to-string (lambda () (for-each emit-view-row! (%view-trim-final-row (ui-markdown-rows (%view-normalize ${JSON.stringify(source)} 4) 80) (%view-normalize ${JSON.stringify(source)} 4))))))`,
      `(unless (equal? actual${i} expected${i}) (error "incremental Markdown parity"))`,
    ]).concat('(display "MD_PARITY_OK")'), {compiled, boot:true, lib:true,
      files:Object.fromEntries(sources.map((source, i) => [`/home/oracle${i}.md`,source]))});
    assert.doesNotMatch(text, /error:/u);
    assert.match(text, /MD_PARITY_OK/u);
  });
  await check(`${vm} row validation is atomic and slicing preserves style spans`, async () => {
    const text = await typeLines([
      "(require 'console-view)",
      '(unless (equal? (%view-slice-row \'(code "abcdef" ((1 5 string))) 3 6) \'(code "def" ((0 2 string)))) (error "span projection"))',
      '(unless (equal? (with-output-to-string (lambda () (guard (e ((error-object? e) #t)) (emit-view-row! \'(body "x" ((0 2 code)))) #f))) "") (error "invalid row emitted"))',
      '(unless (equal? (with-output-to-string (lambda () (more (emit-view-row! \'(body "custom"))))) "custom\\n") (error "shared sink"))',
      '(display "ROWS_OK")',
    ], {compiled, boot:true, lib:true});
    assert.doesNotMatch(text, /error:/u);
    assert.match(text, /ROWS_OK/u);
  });
  await check(`${vm} console pager pauses at bottom, steps one line/page and quits with presentation retained`, async () => {
    const p = prompt(compiled);
    try {
      await p.until(() => p.text.inputActive);
      await p.type('(more (view "/home/rows.txt"))');
      await p.until(() => p.rows().at(-1)?.startsWith('--More--') === true);
      const before = p.rows().filter(row => /^LINE/u.test(row));
      assert.ok(before.length > 0 && before.length < 10);
      const last = Number(before.at(-1)?.slice(4));
      p.press('Enter');
      await p.until(() => p.rows().includes(`LINE${String(last + 1).padStart(2, '0')}`) &&
        p.rows().at(-1)?.startsWith('--More--') === true);
      assert.ok(!p.rows().includes(`LINE${String(last + 2).padStart(2, '0')}`));
      p.press('ArrowDown');
      await p.until(() => p.rows().includes(`LINE${String(last + 2).padStart(2, '0')}`));
      p.press(' ');
      await p.until(() => p.rows().includes(`LINE${String(last + 11).padStart(2, '0')}`));
      p.press('q');
      await p.until(() => p.text.inputActive);
      assert.equal(p.text.consoleInput.selection, 0);
      assert.ok(p.rows().some(row => /^LINE/u.test(row)));
      assert.ok(!p.rows().some(row => /--More--|error:/u.test(row)));
      await p.type('(echo "AFTER")');
      await p.until(() => p.text.inputActive && p.rows().includes('AFTER'));
    } finally { p.close(); }
  });
  await check(`${vm} EOF/errors restore colors and input; nested/raw pagers refuse`, async () => {
    const p = prompt(compiled);
    try {
      await p.until(() => p.text.inputActive);
      await p.type('(set-console-colors! color:yellow color:blue)');
      await p.until(() => p.text.inputActive);
      const fg = p.text.color, bg = p.text.backgroundColor;
      await p.type('(more (view "/home/paint.lisp"))');
      await p.until(() => p.text.inputActive && p.rows().includes('(+ 2 "hi")'));
      const y = p.rows().indexOf('(+ 2 "hi")');
      assert.notDeepEqual(p.text.getCellColor(3, y).fg, fg, 'number has lexical color');
      assert.deepEqual(p.text.color, fg);
      assert.deepEqual(p.text.backgroundColor, bg);
      await p.type('(guard (e ((file-error? e) (echo "MISSING_OK"))) (more (view "/home/nope")))');
      await p.until(() => p.text.inputActive && p.rows().includes('MISSING_OK'));
      assert.equal(p.text.consoleInput.selection, 0);
      assert.deepEqual(p.text.color, fg);
      await p.type('(more (more (view "/home/paint.lisp")))');
      await p.until(() => p.text.inputActive && p.rows().some(row => /nested pager refused/u.test(row)));
      await p.type('(with-input-events (lambda () (more (view "/home/paint.lisp"))))');
      await p.until(() => p.text.inputActive && p.rows().some(row => /input scope already owns/u.test(row)));
    } finally { p.close(); }
  });
  await check(`${vm} interrupt unwinds the waiting pager and clears its status`, async () => {
    const p = prompt(compiled);
    try {
      await p.until(() => p.text.inputActive);
      await p.type('(more (view "/home/rows.txt"))');
      await p.until(() => p.rows().at(-1)?.startsWith('--More--') === true);
      assert.equal(p.machine.interrupt(), true);
      await p.until(() => p.text.inputActive && p.text.consoleInput.selection === 0);
      assert.ok(!p.rows().some(row => /--More--/u.test(row)));
      await p.type('(echo "INTERRUPT_OK")');
      await p.until(() => p.text.inputActive && p.rows().includes('INTERRUPT_OK'));
    } finally { p.close(); }
  });
}
for (const early of [true, false]) {
  await check(`compiled pager single interrupt ${early ? 'before' : 'after'} event-read delivery`, async () => {
    const gate = holdFirst(m => m.type === 'call' && m.number === SYSCALL.control &&
      m.args[1] === CONSOLE_CONTROL.readInputEvent && p.rows().at(-1)?.startsWith('--More--') === true);
    const p = prompt(true, {}, gate);
    try {
      await p.until(() => p.text.inputActive);
      await p.type('(more (view "/home/rows.txt"))');
      await p.until(gate.ready);
      const input = p.text.consoleInput;
      assert.equal(input.pending, null);
      if (!early) {
        gate.release();
        await p.until(() => input.pending?.kind === 'general');
      }
      assert.equal(p.machine.interrupt(), true);
      if (early) gate.release();
      await p.until(() => p.text.inputActive && input.selection === 0);
      assert.equal(input.pending, null);
      assert.ok(!p.rows().some(row => row.includes('--More--')));
      await p.type('(echo "INTERRUPT_OK")');
      await p.until(() => p.text.inputActive && p.rows().includes('INTERRUPT_OK'));
    } finally { p.close(); }
  });
}
await check('compiled pager survives blur/recovery and resize without consuming the pending row', async () => {
  const p = prompt(true);
  try {
    await p.until(() => p.text.inputActive);
    await p.type('(more (view "/home/rows.txt"))');
    await p.until(() => p.rows().at(-1)?.startsWith('--More--') === true);
    const last = p.rows().filter(row => /^LINE/u.test(row)).at(-1);
    const next = `LINE${String(Number(last?.slice(4)) + 1).padStart(2, '0')}`;
    p.keyboard.blur();
    p.text.layout(pageOf(480, 96));
    await p.until(() => p.rows().at(-1)?.startsWith('--More--') === true && p.text.rows === 8);
    assert.ok(!p.text.inputActive);
    assert.ok(!p.rows().includes(next));
    p.press('Enter');
    await p.until(() => p.rows().includes(next));
    p.press('Escape');
    await p.until(() => p.text.inputActive);
    assert.ok(!p.rows().some(row => /--More--|error:/u.test(row)));
  } finally { p.close(); }
});
await check('compiled oversized Markdown line streams every byte after a visible line fallback notice', async () => {
  const source = `${'x'.repeat(9000)}\nEND`;
  const text = await typeLines([
    '(define captured (with-output-to-string (lambda () (more (view "/home/big.md")))))',
    '(unless (and (string-prefix? "[view: styled limit exceeded; showing plain text]\\n" captured) (= (length (filter (lambda (c) (char=? c #\\x)) (string->list captured))) 9002) (string-suffix? "END\\n" captured)) (error "truncated large file"))',
    '(display "BIG_OK")',
  ], {compiled:true, boot:true, lib:true, files:{'/home/big.md':source}});
  assert.doesNotMatch(text, /error:/u);
  assert.match(text, /BIG_OK/u);
});
await check('compiled long Markdown paints actual heading/inline/code colors after the old document limit', async () => {
  const source = '# First\n' + 'ordinary text repeated to make the document larger than 8192.\n'.repeat(150) +
    '## More\n**bold** *em* `code`\n```lisp\n(+ 2 "hi")\n```\n';
  const p = prompt(true, {'/home/long.md':source});
  try {
    await p.until(() => p.text.inputActive);
    await p.type('(view "/home/long.md")');
    await p.until(() => p.text.inputActive && p.rows().includes('More'));
    const heading = p.rows().indexOf('More'), inline = p.rows().indexOf('bold em code');
    const code = p.rows().indexOf('(+ 2 "hi")');
    assert.ok(heading >= 0 && inline >= 0 && code >= 0, p.rows().join('\n'));
    assert.deepEqual(p.text.getCellColor(0, heading).fg, rgba(255,255,255));
    assert.deepEqual(p.text.getCellColor(0, inline).fg, rgba(255,255,255));
    assert.deepEqual(p.text.getCellColor(5, inline).fg, rgba(85,255,255));
    assert.deepEqual(p.text.getCellColor(8, inline).fg, rgba(85,255,85));
    assert.deepEqual(p.text.getCellColor(3, code).fg, rgba(255,85,255));
    assert.ok(!p.rows().some(row => /##|\*\*|```|styled limit|error:/u.test(row)));
  } finally { p.close(); }
});
await check('compiled oversized fences retain code and do not downgrade subsequent Markdown', async () => {
  const source = '# Before\n```lisp\n' + '(+ 1 2)\n'.repeat(1100) + '```\n## After\n**done**\n';
  const text = await typeLines([
    '(define captured (with-output-to-string (lambda () (view "/home/fence.md"))))',
    '(unless (and (string-prefix? "Before\\n[view: large fenced block; showing plain code]\\n" captured) (string-suffix? "After\\ndone\\n" captured) (= (length (filter (lambda (c) (char=? c #\\+)) (string->list captured))) 1100)) (error "large fence loss"))',
    '(display "FENCE_OK")',
  ], {compiled:true, boot:true, lib:true, files:{'/home/fence.md':source}});
  assert.doesNotMatch(text, /error:/u);
  assert.match(text, /FENCE_OK/u);
});
await check('compiled streamed UTF-8 text remains complete across refill boundaries', async () => {
  const source = `${'x☺'.repeat(5000)}\nEND`;
  const text = await typeLines([
    '(define captured (with-output-to-string (lambda () (view "/home/utf8.txt"))))',
    '(unless (and (= (length (filter (lambda (c) (char=? c #\\x)) (string->list captured))) 5000) (= (length (filter (lambda (c) (char=? c #\\?)) (string->list captured))) 5000) (string-suffix? "END\\n" captured)) (error "UTF-8 refill loss"))',
    '(display "UTF8_OK")',
  ], {compiled:true, boot:true, lib:true, files:{'/home/utf8.txt':source}});
  assert.doesNotMatch(text, /error:/u);
  assert.match(text, /UTF8_OK/u);
});
report();
