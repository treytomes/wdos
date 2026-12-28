import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { verificationSteps, verify } from '../verify.mjs';
import { spawnSync } from 'node:child_process';

const root = new URL('../../', import.meta.url);
test('project advertises one headless verification command', () => {
  const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
  assert.equal(pkg.scripts.verify, 'node tools/verify.mjs');
});

test('verification orders prerequisites and runs unfiltered registered paces exactly once', () => {
  assert.deepEqual(verificationSteps.map(step => step.args), [
    ['tools/make-font-atlas.mjs', '--check'],
    ['tools/make-font-atlas.mjs'],
    ['tools/build-compiler.mjs', '--check'],
    ['node_modules/typescript/bin/tsc', '--noEmit'],
    ['tools/paces-run.mjs'],
  ]);
  /** @type {typeof verificationSteps} */
  const seen = [];
  assert.equal(verify(step => { seen.push(step); return 0; }), 0);
  assert.deepEqual(seen, verificationSteps);
});

test('every failed verification stage stops later work and exits nonzero', () => {
  for (let failed = 0; failed < verificationSteps.length; failed++) {
    let calls = 0;
    assert.equal(verify(() => calls++ === failed ? 1 : 0), 1);
    assert.equal(calls, failed + 1);
  }
  const result = spawnSync(process.execPath, ['tools/verify.mjs', '--skip-tests'],
    { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /no filters/);
});

test('SDD workflow is unfiltered, read-only, nondeploying and uses a pinned reference validator', () => {
  const workflow = readFileSync(new URL('.github/workflows/sdd.yml', root), 'utf8');
  assert.match(workflow, /^name: SDD checks$/m);
  assert.match(workflow, /pull_request:\n  push:\n    branches: \[main\]/);
  assert.match(workflow, /permissions:\n  contents: read/);
  assert.match(workflow, /run: npm run verify/);
  assert.match(workflow, /repository: treytomes\/spec-driven-design/);
  assert.match(workflow, /ref: 6686cf973e53d74a1db34ea73c3cf138b66ce427/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /--title "\$PR_TITLE" --base "\$BASE_SHA" --head "\$HEAD_SHA"/);
  assert.doesNotMatch(workflow, /pull_request_target|paths:|contents: write|pages: write|deploy-pages|git push/);
  assert.match(workflow, /Coverage before\/after: UNVERIFIED/);
});

test('OpenCode V2 rules ask before shared writes, including alternative CLI entry points', () => {
  const source = readFileSync(new URL('opencode.jsonc', root), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  /** @type {{ $schema: string, permission?: unknown, permissions: Array<{ action: string, resource: string, effect: string }> }} */
  const config = JSON.parse(source);
  assert.equal(config.$schema, 'https://opencode.ai/config.json');
  assert.ok(Array.isArray(config.permissions));
  assert.equal(config.permission, undefined);
  for (const command of ['gh issue create *', 'gh issue edit *', 'gh issue comment *',
    'gh issue close *', 'gh issue reopen *', 'gh label *', 'gh pr merge *', 'gh api *',
    'gh -R *', 'gh --repo *', 'git commit *', 'git push *', 'git tag *', 'git -C *', 'git -c *']) {
    assert.ok(config.permissions.some(rule => rule.action === 'shell'
      && rule.resource === command && rule.effect === 'ask'), command);
  }
  assert.ok(config.permissions.every(rule => rule.effect === 'ask'));
});

test('SDD suites are discovered and included in the central pace registry', () => {
  const registry = readFileSync(new URL('tools/paces-run.mjs', root), 'utf8');
  assert.match(registry, /'paces-sdd.mjs'/);
  const discovery = readFileSync(new URL('tools/paces-sdd.mjs', root), 'utf8');
  assert.match(discovery, /readdirSync/);
  assert.match(discovery, /name\.endsWith\('\.test\.mjs'\)/);
  assert.match(discovery, /'discover'.*'test_\*\.py'/);
  const list = spawnSync(process.execPath, ['tools/paces-run.mjs', '--list'], { cwd: root, encoding: 'utf8' });
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /^sdd$/m);
});
