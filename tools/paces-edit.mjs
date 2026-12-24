/** Packaged EDIT: original actual-VM fixtures, no sibling or OS backends. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { typeLines } from './cog-transcripts.mjs';
import { check, group, report } from './paces-fixtures.mjs';
import { checkPackaging, checkRuntimeBytes } from './edit/packaging.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
/** @param {string[]} args */
function run(args) {
  return spawnSync(process.execPath, ['tools/edit/run-tests.mjs', ...args],
    { cwd: root, encoding: 'utf8', timeout: 600000, maxBuffer: 8 * 1024 * 1024 });
}
/** @param {ReturnType<typeof run>} result */
function passed(result) {
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /FAIL|error:/u);
}
group('packaged EDIT utility');
await check('exact source hashes, inventory, offline and production host routing', () => checkPackaging());
await check('source integrity assertion rejects an intentionally damaged fixture with a positive control', () => {
  const original = new TextEncoder().encode('(define sample 42)');
  const entry = { bytes: original.length, sha256: createHash('sha256').update(original).digest('hex') };
  checkRuntimeBytes(original, entry, 'original fixture');
  const damaged = original.slice();
  damaged[0] = 0;
  assert.throws(() => checkRuntimeBytes(damaged, entry, 'damaged fixture'), assert.AssertionError);
});
await check('invalid and unmatched EDIT runner arguments fail rather than skip', () => {
  for (const args of [
    ['--suite', 'unknown'], ['--vm', 'reference', '--suite', 'host'],
    ['--suite'], ['--check', '--suite'], ['--suite', 'packaging', '--check', 'no-such-check'],
    ['--suite', 'model', '--vm', 'compiled', '--check', 'no-such-check'],
  ]) {
    const result = run(args);
    assert.equal(result.error, undefined);
    assert.notEqual(result.status, 0, args.join(' '));
  }
});
for (const compiled of [false, true]) {
  const vm = compiled ? 'compiled' : 'reference';
  await check(`${vm} packaged EDIT quiet load preserves launcher/cwd and refuses system writes`, async () => {
    const output = await typeLines([
      '(guard (e (#t #t)) edit #f)',
      '(define (edit) 42)', '(define original-edit edit)', '(cd "/tmp")',
      '(load "/usr/util/edit/init.lisp")',
      '(require "/usr/util/edit/init.lisp")',
      '(and (procedure? edit-run!) (eq? edit original-edit) (= (edit) 42) (equal? (current-directory) "/tmp") (not (ui-current-application)))',
      '(guard (e (#t #t)) (call-with-output-file "/usr/util/edit/init.lisp" (lambda (port) (display "wrong" port))) #f)',
    ], { compiled, boot: true, lib: true });
    assert.doesNotMatch(output, /error:/u);
    assert.ok(output.endsWith('#t\n> '), output);
    assert.equal(output.match(/#t\n/gu)?.length, 3, output);
  });
  await check(`${vm} original EDIT finite suites use packaged runtime`, () => {
    const result = run(['--vm', vm, '--suite', 'model']);
    passed(result);
    assert.match(result.stdout, /(\d+)\/\1 Lisp checks/u);
  });
}
await check('compiled CLI confined test directory uses packaged EDIT with no sibling source', () => {
  const result = spawnSync(process.execPath,
    ['bin/wdos.mjs', '--timeout', '120000', 'tests/edit/tests.lisp'],
    { cwd: root, encoding: 'utf8', timeout: 130000, maxBuffer: 8 * 1024 * 1024 });
  passed(result);
  assert.match(result.stdout, /RESULT: (\d+)\/\1 checks passed/u);
});
await check('compiled original EDIT host groups: packaged run/quit/repeat/Continue/Abort and cleanup', () => {
  passed(run(['--vm', 'compiled', '--suite', 'host']));
});
report();
