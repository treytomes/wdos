// Synthetic Node runner validates staging only; real ELIZA acceptance is the
// separately executed test:eliza run, never these placeholder runtime bytes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { temporaryDirectory } from './fixtures.mjs';

test('acceptance staging freezes selected files and excludes personal/private inputs', async () => {
  const folder = await temporaryDirectory('wdos-staging-fixture-');
  const source = resolve(folder, 'source'), runtime = resolve(folder, 'runtime');
  let stage;
  try {
    for (const name of ['src', 'lib', 'usr/util', 'usr/games', 'assets/wasm', 'assets/fonts',
      'assets/sounds', 'assets/images', 'LICENSES', 'docs/examples', 'bin', 'tools'])
      await fs.mkdir(resolve(runtime, name), { recursive: true });
    await fs.writeFile(resolve(runtime, 'package.json'), '{"version":"synthetic-fixture"}');
    for (const name of ['assets/wasm/wdos-runtime.wasm', 'assets/wasm/wdos-compiler.wasm',
      'tools/cog-transcripts.mjs', 'tools/repl-worker-node.mjs', 'tools/app-config.mjs',
      'tools/paces-fixtures.mjs', 'tools/paces-control.mjs', 'tools/paces-options.mjs'])
      await fs.writeFile(resolve(runtime, name), 'synthetic staging fixture only');
    for (const name of ['tests/eliza', 'docs/eliza', 'nlp/eliza/.private', 'nlp/vader'])
      await fs.mkdir(resolve(source, name), { recursive: true });
    for (const name of ['init.lisp', '.wdos.json', 'session.wdimg', 'nlp/eliza/history.pdf', 'nlp/eliza/.private/secret.txt'])
      await fs.writeFile(resolve(source, name), 'private sentinel');
    await fs.writeFile(resolve(source, 'nlp/eliza/init.lisp'), '; selected app initializer, not personal init');
    await fs.writeFile(resolve(source, 'tests/eliza/run-eliza-tests.mjs'), `import fs from 'node:fs';
      for(const file of ['init.lisp','.wdos.json','session.wdimg','nlp/eliza/history.pdf','nlp/eliza/.private/secret.txt'])
        if(fs.existsSync(file))throw Error('private file copied');
      if(!fs.existsSync('nlp/eliza/init.lisp'))throw Error('selected source missing');
      if(!fs.existsSync(process.env.WDOS_ROOT+'/tools/cog-transcripts.mjs'))throw Error('helper missing');
      console.log('Synthetic staging fixture completed; no Lisp/VM acceptance claimed');`);
    const { stdout } = await promisify(execFile)(process.execPath, [
      resolve('scripts/accept-eliza.mjs'), '--project-root', source, '--runtime-root', runtime,
    ], { timeout: 10000 });
    stage = stdout.split('\n')[0].split(': ').at(-1);
    const record = JSON.parse(stdout.slice(stdout.indexOf('\n{') + 1));
    assert.equal(record.outcome, 'passed');
    assert.notEqual(record.workspace, source);
    assert.notEqual(record.runtimeRoot, runtime);
    assert.equal(await fs.readFile(resolve(record.workspace, 'nlp/eliza/init.lisp'), 'utf8'), '; selected app initializer, not personal init');
    await fs.writeFile(resolve(source, 'nlp/eliza/init.lisp'), '; later original edit');
    assert.match(await fs.readFile(resolve(record.workspace, 'nlp/eliza/init.lisp'), 'utf8'), /selected app initializer/);
    assert.equal(await fs.readFile(resolve(source, 'init.lisp'), 'utf8'), 'private sentinel');
  } finally {
    if (stage) await fs.rm(stage, { recursive: true });
    await fs.rm(folder, { recursive: true });
  }
});
