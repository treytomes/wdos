/** Shared codecs/math through both actual VMs; no sibling checkout or secrets. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { typeLines } from './cog-transcripts.mjs';
import { COG_LIBRARY } from '../src/cog/kernel.js';
import { check, group, report } from './paces-fixtures.mjs';

const libraries = ['utf8', 'file-data', 'grfon', 'dotenv', 'sexp', 'random', 'data-table', 'sha256', 'vector-math'];
group('Shared optional data and math libraries');
await check('shared library inventory and offline cache', () => {
  const shell = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  for (const name of libraries) {
    assert.ok(COG_LIBRARY.includes(`lib/${name}.lisp`));
    assert.ok(shell.includes(`'./lib/${name}.lisp'`));
  }
});
for (const compiled of [false, true]) {
  const vm = compiled ? 'compiled' : 'reference';
  await check(`shared ${vm}: imports are quiet`, async () => {
    const text = await typeLines(libraries.map(name => `(require '${name})`), { compiled, lib: true });
    assert.equal(text, '> '.repeat(libraries.length + 1));
  });
  await check(`shared ${vm}: codec, generic dotenv, PRNG, vector, SHA and table contracts`, async () => {
    const source = readFileSync(new URL('../tests/shared-libraries/contracts.lisp', import.meta.url), 'utf8');
    const text = await typeLines(['(run-file "/home/contracts.lisp")'], {
      compiled, lib: true, files: {
        '/home/contracts.lisp': source,
        '/home/utf8.txt': 'é😀\r\n',
        '/home/empty': '',
        '/home/config.env': 'OTHER=generic\n',
        '/home/state.sexp': '((seed . 42) (tick . 0))',
      },
    });
    assert.doesNotMatch(text, /FAIL|unexpected error|error:|break>/u);
    const result = /== RESULT: (\d+)\/(\d+) checks passed ==/u.exec(text);
    assert.ok(result, text);
    assert.equal(result[1], result[2], text);
    assert.equal(Number(result[1]), 71, text);
  });
}
report();
