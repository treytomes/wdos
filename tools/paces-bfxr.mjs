/** Packaged Bfxr utility: both real VMs, no sibling consumer checkout required. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { COG_UTILITIES, utilityPath } from '../src/cog/utilities.js';
import { typeLines } from './cog-transcripts.mjs';
import { check, group, report } from './paces-fixtures.mjs';
import { shellFile } from './shell-version.mjs';

const path = '/usr/util/bfxr';
const tests = readFileSync(new URL('../tests/bfxr/test.lisp', import.meta.url), 'utf8');
const sfxTests = readFileSync(new URL('../tests/bfxr/sfx-test.lisp', import.meta.url), 'utf8');
const launcher = readFileSync(new URL('../tests/bfxr/home-launcher.lisp', import.meta.url), 'utf8');
group('packaged Bfxr utility');
await check('utility inventory and page/offline/site/editor packaging include all private files', () => {
  const expected = ['init.lisp', 'bfxr-core.lisp', 'sfx.lisp', 'README.md',
    ...readdirSync(new URL('../usr/util/bfxr/support/', import.meta.url)).map(name => 'support/' + name)]
    .map(name => 'usr/util/bfxr/' + name).sort();
  assert.deepEqual(COG_UTILITIES.filter(file => file.startsWith('usr/util/bfxr/')).sort(), expected);
  const worker = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  for (const file of COG_UTILITIES) {
    assert.equal(utilityPath(file), '/' + file);
    assert.ok(worker.includes(`'./${file}'`), file);
    assert.equal(shellFile('./' + file), file);
  }
  const page = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(page.includes('fetchTexts(COG_UTILITIES)'));
  assert.ok(page.includes('[utilityPath(path), text]'));
  assert.ok(readFileSync(new URL('../tools/build-site.mjs', import.meta.url), 'utf8').includes("cp(join(root, 'usr')"));
  assert.ok(readFileSync(new URL('../src-vscode-ext/scripts/bundle.js', import.meta.url), 'utf8').includes("'usr/util'"));
  assert.ok(readFileSync(new URL('../src-vscode-ext/src/runtime.mjs', import.meta.url), 'utf8').includes('COG_UTILITIES: utilities'));
  const systemBoot = readFileSync(new URL('../src/cog/programs.js', import.meta.url), 'utf8');
  assert.ok(systemBoot.includes('(define (bfxr) (run-file "/usr/util/bfxr"))'));
});
await check('headless CLI can test the packaged model without a game/common home mount', () => {
  const result = spawnSync(process.execPath, ['bin/wdos.mjs', '--timeout', '120000', 'tests/bfxr/test.lisp'],
    { cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8', timeout: 130000 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.doesNotMatch(result.stdout, /FAIL/u);
  assert.match(result.stdout, /RESULT: (\d+)\/\1 checks passed/u);
});
for (const compiled of [false, true]) {
  const vm = compiled ? 'compiled' : 'reference';
  await check(`${vm} standard Bfxr waveform inventory renders every seed-42 selection without playback`, async () => {
    // Do not derive expectations from the supported list: a missing wave would silently skip itself.
    const waves = 'triangle sine square saw breaker tan whistle white voice bitnoise rasp fmsyn'.split(' ');
    let calls = 0;
    const output = await typeLines([
      `(require "${path}/init.lisp")`,
      `(and (equal? bfxr-wave-names '(${waves.join(' ')})) (equal? bfxr-supported-waves bfxr-wave-names))`,
      ...waves.map(wave => `(let ((state (bfxr-select-wave (bfxr-new-state 42) '${wave}))) (and (eq? (bfxr-value state 'waveform) '${wave}) (= (vector-ref state 3) 0.02) (vector-ref state 4) (null? (vector-ref state 5)) (audio-clip? (bfxr-render-clip state))))`),
    ], { compiled, boot: true, lib: true, audio: () => { calls++; throw new Error('unexpected playback'); } });
    assert.equal(calls, 0);
    assert.doesNotMatch(output, /error:|#f/u);
    assert.equal(output.match(/#t\n/gu)?.length, waves.length + 1, output);
  });

  await check(`${vm} Bfxr regression suite uses only packaged utility and standard libraries`, async () => {
    let backendCalls = 0;
    const text = await typeLines(['(load "/home/test.lisp")',
      '(define bfxr-result (run-tests/report))',
      '(and (> (cadr bfxr-result) 0) (= (car bfxr-result) (cadr bfxr-result)))',
    ], { compiled, boot: true, lib: true, files: { '/home/test.lisp': tests, '/home/sfx-test.lisp': sfxTests },
      audio: () => { backendCalls++; throw new Error('pure Bfxr suite touched backend'); } });
    assert.ok(text.endsWith('#t\n> '), text);
    assert.doesNotMatch(text, /error:|FAIL/u);
    assert.equal(backendCalls, 0);
  });
  await check(`${vm} boot installs lazy bfxr; quiet load preserves launcher and game helpers`, async () => {
    const text = await typeLines([
      '(define saved-bfxr bfxr)', '(and (procedure? bfxr) (guard (e (#t #t)) bfxr-run! #f))',
      '(define (game-clamp value low high) 42)',
      '(define saved-game-clamp game-clamp)',
      `(load "${path}/init.lisp")`,
      '(and (procedure? bfxr-run!) (eq? saved-game-clamp game-clamp) (not (ui-current-application)) (eq? bfxr saved-bfxr))',
      `(guard (e (#t #t)) (call-with-output-file "${path}/init.lisp" (lambda (port) (display "wrong" port))) #f)`,
    ], { compiled, boot: true, lib: true });
    assert.doesNotMatch(text, /error:|Bfxr closed/u);
    assert.ok(text.endsWith('#t\n> '), text);
    assert.equal(text.match(/#t\n/gu)?.length, 3);
  });
  await check(`${vm} home launcher survives repeated run-file calls from another directory`, async () => {
    const text = await typeLines([
      `(load "${path}/init.lisp")`, '(load "/home/launcher.lisp")',
      '(define original-launcher bfxr)',
      '(define launches 0)',
      '(set! ui-run! (lambda (app) (set! launches (+ launches 1)) (ui-model app)))',
      '(cd "/tmp")', '(bfxr)', '(bfxr)',
      '(and (= launches 2) (eq? original-launcher bfxr) (equal? (current-directory) "/tmp"))',
    ], { compiled, boot: true, lib: true, files: { '/home/launcher.lisp': launcher } });
    assert.doesNotMatch(text, /error:/u);
    assert.ok(text.endsWith('#t\n> '), text);
    assert.equal(text.match(/Bfxr closed/g)?.length, 2);
  });
}
report();
