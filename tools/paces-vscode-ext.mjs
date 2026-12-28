/** The editor bridge is tested without VS Code, npm dependencies or Pharo. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { check, group, report } from './paces-fixtures.mjs';

group('wdos VS Code extension');
await check('editor metadata, compiled runtime, LSP and MCP integration', () => {
  const result = spawnSync(process.execPath, [
    '--test', 'test/notebook.test.mjs', 'test/unit.test.cjs', 'test/runtime.test.mjs', 'test/server.test.mjs', 'test/features.test.mjs', 'test/hardening.test.mjs', 'test/project.test.mjs', 'test/preview.test.mjs', 'test/preview-cache.test.mjs', 'test/test-explorer.test.mjs', 'test/application-manifest.test.mjs', 'test/acceptance-staging.test.mjs', 'test/application-packaging.test.mjs', 'test/publisher.test.mjs',
  ], { cwd: fileURLToPath(new URL('../src-vscode-ext/', import.meta.url)), encoding: 'utf8', timeout: 90000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /(?:pass|passed)/);
});
await check('the generated builtins and spelling words match lib/documentation.lisp', () => {
  const result = spawnSync(process.execPath, ['scripts/generate.mjs', '--check'],
    { cwd: fileURLToPath(new URL('../src-vscode-ext/', import.meta.url)), encoding: 'utf8', timeout: 90000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `run npm run generate in src-vscode-ext: ${result.stderr}`);
});
report();
