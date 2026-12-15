/** Full ZIP regression gates use only the authoritative wdos checkout. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, group, report } from './paces-fixtures.mjs';
const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'..');
group('ZIP regression');
for(const [label,script,args] of /** @type {Array<[string,string,string[]]>} */ ([
  ['native contract, inventory, payload and extraction in both VMs','run-tests.mjs',[]],
  ['portable contract, inventory, payload and extraction in both VMs','run-tests.mjs',['--portable']],
  ['guarded download example with simulated HTTP in both VMs','run-tests.mjs',['--download-demo']],
  ['storage, aliases, mid-decode replay, progress and scoped Node disk','run-filesystem-tests.mjs',[]],
  ['compiled continue and abort preserve bytes and incomplete markers','run-interruption-tests.mjs',[]],
]))await check(label,()=>{
  const result=spawnSync(process.execPath,[resolve(ROOT,'tools/zip',script),...args],{
    cwd:ROOT,encoding:'utf8',timeout:150000,maxBuffer:4*1024*1024,
  });
  assert.equal(result.status,0,result.stderr||result.stdout||String(result.error));
});
report();
