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
group('console-ui standard library');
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
    const entries = [...source.matchAll(/\((ui-[^ ]+) "The system" procedure "([^"]*)"\s+"(Requires console-ui\.[^"]*)"\)/gu)];
    assert.equal(entries.length, 81);
    const text = await typeLines(["(require 'console-ui)", ...entries.map(m =>
      `(equal? (documentation '${m[1]}) ${JSON.stringify(`${m[2]}\n${m[3]}`)})`)],
    { compiled, boot: true, lib: true });
    assert.doesNotMatch(text, /error:/u);
    assert.equal(text.match(/#t\n/gu)?.length, entries.length, text);
  });
}
report();
