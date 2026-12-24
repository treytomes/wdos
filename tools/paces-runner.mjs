/** Fast regression checks for selection, diagnostics and timing. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { check, group, report } from './paces-fixtures.mjs';
import { matchesPace, paceDuration, parsePaceOptions } from './paces-options.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNNER = join(HERE, 'paces-run.mjs');
const FIXTURE = join(HERE, '..', 'tests', 'paces', 'fixture.mjs');

/**
 * @param {string} file script to run
 * @param {string[]} args its arguments
 * @returns {{ status: number | null, output: string }} outcome
 */
function run(file, args) {
  const result = spawnSync(process.execPath, [file, ...args], { encoding: 'utf8', timeout: 30000 });
  assert.equal(result.error, undefined, result.error?.message);
  return { status: result.status, output: result.stdout + result.stderr };
}

group('pace runner');

await check('child termination names the module and exit status or signal', () => {
  const root = mkdtempSync(join(tmpdir(), 'wdos-runner-'));
  try {
    const runner = join(root, 'paces-run.mjs');
    copyFileSync(RUNNER, runner);
    copyFileSync(join(HERE, 'paces-options.mjs'), join(root, 'paces-options.mjs'));
    const child = join(root, 'paces-path.mjs');
    writeFileSync(child, 'process.exit(7);');
    const exited = run(runner, ['--module', 'path']);
    assert.equal(exited.status, 7);
    assert.match(exited.output, /paces-path\.mjs exited with status 7/u);
    if (process.platform !== 'win32') {
      writeFileSync(child, "process.kill(process.pid, 'SIGTERM');");
      const signalled = run(runner, ['--module', 'path']);
      assert.equal(signalled.status, 1);
      assert.match(signalled.output, /paces-path\.mjs terminated by SIGTERM/u);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

await check('options parse repeated modules, literal check text and browser ports', () => {
  const options = parsePaceOptions(['--module', 'path', '--module', 'vfs', '--check', '[literal]', '--timing']);
  assert.deepEqual(options.modules, ['path', 'vfs']);
  assert.equal(options.check, '[literal]');
  assert.equal(options.timing, true);
  assert.equal(parsePaceOptions(['--browser', '--port', '3002']).port, '3002');
  assert.equal(parsePaceOptions([]).check, null);
  assert.throws(() => parsePaceOptions(['--check']), /needs a non-empty value/u);
  assert.throws(() => parsePaceOptions(['--module', '--timing']), /needs a non-empty value/u);
  assert.throws(() => parsePaceOptions(['--check', '   ']), /needs a non-empty value/u);
  assert.throws(() => parsePaceOptions(['--wat']), /unknown pace option/u);
  assert.throws(() => parsePaceOptions(['--browser', '--check', 'text']), /cannot be combined/u);
  assert.throws(() => parsePaceOptions(['--port', '3002']), /needs --browser/u);
});

await check('matching is case-insensitive and treats punctuation literally', () => {
  assert.equal(matchesPace('local / first [literal]', 'FIRST [LITERAL]'), true);
  assert.equal(matchesPace('local / first literal', '[literal]'), false);
  assert.equal(matchesPace('anything', null), true);
  assert.equal(paceDuration(12.345), '12.3 ms');
  assert.equal(paceDuration(1234), '1.23 s');
});

await check('filters omit bodies in both harnesses and timings name selected checks', () => {
  const local = run(FIXTURE, ['--check', 'FIRST [LITERAL]', '--timing']);
  assert.equal(local.status, 0, local.output);
  assert.match(local.output, /ran local body/u);
  assert.doesNotMatch(local.output, /ran shared body|intentional fixture failure/u);
  assert.match(local.output, /1 selected, 2 omitted/u);
  assert.match(local.output, /slowest checks[\s\S]*local \/ first \[literal\]/u);
  const shared = run(FIXTURE, ['--check', 'shared / second']);
  assert.equal(shared.status, 0, shared.output);
  assert.match(shared.output, /ran shared body/u);
  assert.doesNotMatch(shared.output, /ran local body|slowest checks/u);
});

await check('no-match filters and failing selected checks never pass silently', () => {
  const missing = run(FIXTURE, ['--check', 'no-such-check']);
  assert.equal(missing.status, 2, missing.output);
  assert.match(missing.output, /no checks matched/u);
  const failed = run(FIXTURE, ['--check', 'failure', '--timing']);
  assert.equal(failed.status, 1, failed.output);
  assert.match(failed.output, /intentional fixture failure/u);
  assert.match(failed.output, /slowest checks[\s\S]*shared \/ failure/u);
  const all = run(FIXTURE, []);
  assert.equal(all.status, 1, all.output);
  assert.match(all.output, /ran local body/u);
  assert.match(all.output, /ran shared body/u);
});

await check('listing and invalid arguments do not execute modules', () => {
  const list = run(RUNNER, ['--list']);
  assert.equal(list.status, 0, list.output);
  assert.match(list.output, /^display$/mu);
  assert.match(list.output, /^cog-kernel$/mu);
  assert.doesNotMatch(list.output, /paces: running/u);
  const invalid = run(RUNNER, ['--module', 'typo']);
  assert.equal(invalid.status, 1);
  assert.match(invalid.output, /unknown pace module/u);
  assert.doesNotMatch(invalid.output, /paces: running/u);
  const help = run(RUNNER, ['--help']);
  assert.equal(help.status, 0);
  assert.match(help.output, /Usage:/u);
});

await check('module selections retain order, deduplicate, and report elapsed time', () => {
  const result = run(RUNNER, ['--module', 'vfs', '--module', 'path', '--module', 'path', '--timing']);
  assert.equal(result.status, 0, result.output);
  assert.equal((result.output.match(/paces: running paces-path.mjs/gu) ?? []).length, 1);
  assert.ok(result.output.indexOf('running paces-path.mjs') < result.output.indexOf('running paces-vfs.mjs'));
  assert.match(result.output, /2 module\(s\), .* total/u);
  assert.match(result.output, /module timings/u);
  assert.match(result.output, /slowest checks/u);
});

await check('a matchless module does not hide matches in later selected modules', () => {
  const result = run(RUNNER, ['--module', 'path', '--module', 'vfs', '--check', 'create, write, read back']);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /no checks matched/u);
  assert.match(result.output, /1 vfs checks passed, 0 failed/u);
  const missing = run(RUNNER, ['--module', 'path', '--check', 'no-such-check']);
  assert.equal(missing.status, 1, missing.output);
  assert.match(missing.output, /in the selected modules/u);
});

await check('a narrow wasm filter avoids unrelated suites and self-hosting checks', () => {
  const result = run(RUNNER, ['--module', 'wasm', '--check', 'jspi is reported', '--timing']);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /1 passed, 0 failed/u);
  assert.doesNotMatch(result.output, /ok\s+compiler \/|ok\s+wasm encoder/u);
});

report();
