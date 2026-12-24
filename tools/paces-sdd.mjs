/** SDD guardrails are part of the registered headless suite, not a parallel gate. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { check, group, report } from './paces-fixtures.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
group('SDD guardrails');
await check('project verification, permissions and workflow checks discover new Node suites', () => {
  const files = readdirSync(new URL('./sdd/', import.meta.url))
    .filter(name => name.endsWith('.test.mjs')).sort().map(name => `tools/sdd/${name}`);
  assert.ok(files.length > 0, 'no SDD Node suites discovered');
  const result = spawnSync(process.execPath, ['--test', ...files],
    { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  console.log(result.stdout);
});
await check('issue references, hook preservation and watcher failure cases discover Python suites', () => {
  const result = spawnSync('python3', ['-B', '-m', 'unittest', 'discover', '-s', 'tools/sdd', '-p', 'test_*.py', '-v'],
    { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /Ran [1-9][0-9]* tests/u, 'no Python suites discovered');
  console.log(result.stdout + result.stderr);
});
report();
