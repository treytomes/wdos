/** Packaged games: authoritative Lisp assertions in both VMs, no sibling checkout. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { COG_GAMES, gamePath } from '../src/cog/games.js';
import { typeLines } from './cog-transcripts.mjs';
import { check, group, report } from './paces-fixtures.mjs';
import { shellFile } from './shell-version.mjs';

const names = ['common', 'breakout', 'jezzball', 'nibbles', 'pong', 'tetris'];
const games = names.slice(1);
const root = fileURLToPath(new URL('../', import.meta.url));
const launcher = readFileSync(new URL('../tests/games/home-launchers.lisp', import.meta.url), 'utf8');
/** @type {Record<string, string>} */
const files = {};
for (const name of names) {
  files[`/home/${name}-test.lisp`] = readFileSync(new URL(`../tests/games/${name}/test.lisp`, import.meta.url), 'utf8');
}
files['/home/sound-test.lisp'] = readFileSync(new URL('../tests/games/common/sound-test.lisp', import.meta.url), 'utf8');
const caseCount = Object.values(files).reduce((count, source) =>
  count + (source.match(/^\(define-test\s/gmu)?.length ?? 0), 0);

group('packaged games');
await check('inventory and page/offline/site/CLI/transcript/example/editor packaging include all sources', () => {
  const expected = ['usr/games/README.md', ...names.flatMap(name => readdirSync(new URL(`../usr/games/${name}/`, import.meta.url))
    .map(file => `usr/games/${name}/${file}`))].sort();
  assert.deepEqual([...COG_GAMES].sort(), expected);
  const worker = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  for (const file of COG_GAMES) {
    assert.equal(gamePath(file), '/' + file);
    assert.ok(worker.includes(`'./${file}'`), file);
    assert.equal(shellFile('./' + file), file);
  }
  const page = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(page.includes('fetchTexts(COG_GAMES)'));
  assert.ok(page.includes('[gamePath(path), text]'));
  for (const file of ['src/node/script.mjs', 'tools/cog-transcripts.mjs', 'tools/paces-examples.mjs']) {
    assert.ok(readFileSync(new URL('../' + file, import.meta.url), 'utf8').includes('COG_GAMES.map'), file);
  }
  assert.ok(readFileSync(new URL('../tools/build-site.mjs', import.meta.url), 'utf8').includes("cp(join(root, 'usr')"));
  assert.ok(readFileSync(new URL('../src-vscode-ext/scripts/bundle.js', import.meta.url), 'utf8').includes("'usr/games'"));
  assert.ok(readFileSync(new URL('../src-vscode-ext/src/runtime.mjs', import.meta.url), 'utf8').includes('COG_GAMES: games'));
  const boot = readFileSync(new URL('../src/cog/programs.js', import.meta.url), 'utf8');
  for (const game of games) assert.ok(boot.includes(`(define (${game}`));
  assert.equal(shellFile('./docs/applications/eliza.app.json'), 'docs/applications/eliza.app.json',
    'shared application descriptors must hash the same root copies the site ships');
});
await check('CLI runs all original Lisp assertions without game/common sources in home', () => {
  const result = spawnSync(process.execPath, ['bin/wdos.mjs', '--timeout', '120000', 'tests/games/test.lisp'],
    { cwd: root, encoding: 'utf8', timeout: 130000 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.doesNotMatch(result.stdout, /FAIL/u);
  assert.match(result.stdout, /RESULT: 807\/807 checks passed/u);
});
for (const compiled of [false, true]) {
  const vm = compiled ? 'compiled' : 'reference';
  await check(`${vm} all original game and common Lisp assertions use packaged runtime`, async () => {
    let backendCalls = 0;
    const text = await typeLines([
      ...names.map(name => `(require "/home/${name}-test.lisp")`),
      '(define packaged-game-cases %tests)',
      `(unless (= (length packaged-game-cases) ${caseCount}) (error "Game test registration mismatch"))`,
      // Keep every case in the same VM, but do not spend one datum's CPU budget
      // on the entire suite. Never increase the runtime's reference limits.
      ...Array.from({ length: caseCount }, (_, i) =>
        `(begin (set! %tests (list (list-ref packaged-game-cases ${i}))) (run-tests/report))`),
      '(and (= %total 807) (= %pass %total))',
    ], { compiled, boot: true, lib: true, files,
      audio: () => { backendCalls++; throw new Error('model tests touched sound backend'); } });
    assert.ok(text.endsWith('#t\n> '), text);
    assert.doesNotMatch(text, /error:|FAIL/u);
    assert.equal(backendCalls, 0);
  });
  await check(`${vm} boot installs lazy launchers; quiet loads from another cwd need no home/common`, async () => {
    let backendCalls = 0;
    const text = await typeLines([
      ...games.map(name => `(and (procedure? ${name}) (guard (e (#t #t)) ${name}-run! #f))`),
      '(cd "/tmp")',
      ...games.map(name => `(load "/usr/games/${name}")`),
      `(and ${games.map(name => `(procedure? ${name}-run!)`).join(' ')}
        (not (game-sound-session)) (equal? (current-directory) "/tmp"))`,
      ...COG_GAMES.filter(file => file.endsWith('.lisp')).map(file =>
        `(guard (e (#t #t)) (call-with-output-file "${gamePath(file)}" (lambda (port) (display "wrong" port))) #f)`),
    ], { compiled, boot: true, lib: true,
      audio: () => { backendCalls++; throw new Error('quiet loads touched sound backend'); } });
    assert.ok(text.endsWith('#t\n> '), text);
    assert.doesNotMatch(text, /error:|stopped\./u);
    assert.equal(text.match(/#t\n/gu)?.length, 6 + COG_GAMES.filter(file => file.endsWith('.lisp')).length);
    assert.equal(backendCalls, 0);
  });
  await check(`${vm} home convenience launchers survive repeated default entries and forward rest options`, async () => {
    const text = await typeLines([
      '(load "/home/launchers.lisp")',
      '(load "/home/launchers-test.lisp")',
      '(define launcher-result (run-tests/report))',
      '(and (> (cadr launcher-result) 0) (= (car launcher-result) (cadr launcher-result)))',
    ], { compiled, boot: true, lib: true, files: {
      '/home/launchers.lisp': launcher,
      '/home/launchers-test.lisp': readFileSync(new URL('../tests/games/launchers-test.lisp', import.meta.url), 'utf8'),
    } });
    assert.ok(text.endsWith('#t\n> '), text);
    assert.doesNotMatch(text, /error:|FAIL/u);
  });
}
report();
