/** Packaged EDIT: original actual-VM fixtures, no sibling or OS backends. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { HostProvider } from '../src/fs/providers/host.js';
import { SEED_FILES } from '../src/cog/programs.js';
import { COG_LIBRARY } from '../src/cog/kernel.js';
import { MemoryProvider } from '../src/fs/providers/memory.js';
import { createRoot } from '../src/fs/root.js';
import { seedRoot } from '../src/fs/seed.js';
import { typeLines } from './cog-transcripts.mjs';
import { check, group, report } from './paces-fixtures.mjs';
import { checkPackaging, checkRuntimeBytes, replacementMap } from './edit/packaging.mjs';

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
await check('EDIT replacement mapping rejects drift, missing, duplicate and unapproved paths', () => {
  const original = JSON.parse(readFileSync(root + 'tests/edit/source-manifest.json','utf8')).files;
  const entries = JSON.parse(readFileSync(root + 'tests/edit/replacements.json','utf8')).files;
  assert.equal(original.length,28);
  const mapped = replacementMap(original,entries);
  assert.deepEqual([...mapped.keys()].sort(),['app/application.lisp','app/chrome.lisp','app/files.lisp',
    'app/workspace.lisp','init.lisp','model/document.lisp']);
  const [one,...rest] = entries;
  for (const invalid of [rest,[...entries,one],[one,one,...rest.slice(1)],
    [{...one,path:'unknown.lisp'},...rest],[{...one,originalSha256:'0'.repeat(64)},...rest],
    [{...one,destination:'usr/util/edit/help.lisp'},...rest],
    [{...one,bytes:-1},...rest],[{...one,sha256:'not-a-hash'},...rest]])
    assert.throws(()=>replacementMap(original,invalid),assert.AssertionError);
  for (const file of [...entries,original.find(/** @param {{path:string}} f */ f=>f.path==='help.lisp')]) {
    const bytes=readFileSync(root+'usr/util/edit/'+file.path);
    checkRuntimeBytes(bytes,file,file.path);
    bytes.writeUInt8(bytes.readUInt8(0) ^ 1, 0);
    assert.throws(()=>checkRuntimeBytes(bytes,file,file.path),assert.AssertionError);
  }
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
  await check(`${vm} picker bounds filtered listings and refuses denied metadata without file I/O`, async () => {
    let count = 256, reads = 0, writes = 0, examined = 0, denied = false;
    /** @type {import('../src/fs/providers/host.js').HostBridge} */
    const bridge = {
      async stat(path) {
        if (!path) return {kind:'dir', identity:'parent'};
        if (path === 'init.lisp') throw {kind:'not-found'};
        if (denied) throw {kind:'refused'};
        return {kind:'file', size:1073741824, identity:path};
      },
      async pickerList() {
        const names = [];
        for (let i=0;i<count;i++) {
          examined++;
          if (i===256) throw new RangeError();
          names.push({name:`entry${i}`,kind:'file'});
        }
        return names;
      },
      async list() { throw Error('unbounded list'); },
      async read() { reads++; throw Error('unexpected read'); },
      async write() { writes++; throw Error('unexpected write'); },
      async mkdir() { throw Error('unexpected mkdir'); }, async remove() { throw Error('unexpected removal'); },
    };
    const vfs = createRoot({seed:[...SEED_FILES,...COG_LIBRARY.map(f=>/** @type {const} */ ([`/${f}`,readFileSync(new URL('../'+f,import.meta.url),'utf8')]))], home:new HostProvider(bridge)});
    const setup = '(require \'console-ui)';
    const start = '(define d (ui-file-selection-dialog "Save" \'save "/home" "entry0" (lambda args #f)))';
    const opts = {compiled,boot:true,vfs};
    const ok = await typeLines([setup,start,'(length (vector-ref (%ui-select-browser d) 4))',
      "(%ui-file-selection-action! d 'accept)", '(vector-ref (%ui-select-browser d) 11)'], opts);
    assert.match(ok, /> 256\n/u);assert.ok(ok.endsWith('> "/home/entry0"\n> '),ok);
    count=300;examined=0;
    const large = await typeLines([setup,start.replace('"entry0"','"*.zzz"'),
      '(vector-ref (%ui-select-browser d) 10)', '(%ui-select-candidate! d "/home/entry0")',
      '(vector-ref (%ui-select-browser d) 11)'],opts);
    assert.match(large,/Cannot list/u);assert.ok(large.endsWith('> #f\n> '),large);
    assert.equal(examined,514,'refresh and parent check stop on entry 257');
    denied=true;count=1;
    const refused=await typeLines([setup,start,"(%ui-file-selection-action! d 'accept)", '(vector-ref (%ui-select-browser d) 11)'],opts);
    assert.doesNotMatch(refused,/error:/u);assert.ok(refused.endsWith('> #f\n> #f\n> '),refused);
    assert.equal(reads,0);assert.equal(writes,0);
  });
  await check(`${vm} system EDIT boot is lazy, respects home startup and leaves bare sessions alone`, async () => {
    const absent = '(guard (e (#t #t)) edit-run! #f)';
    for (const init of ['', '(define unrelated 42)', '(define saw-edit (procedure? edit)) (define (edit) 42)']) {
      const files = init ? { '/home/init.lisp': init } : undefined;
      const output = await typeLines([
        '(procedure? edit)', absent,
        init.includes('saw-edit') ? '(and saw-edit (= (edit) 42))' : init ? '(= unrelated 42)' : '(null? (directory-list "/home"))',
        `(= (length (directory-list "/home")) ${init ? 1 : 0})`,
      ], { compiled, boot: true, lib: true, files });
      assert.equal(output, '> #t\n> #t\n> #t\n> #t\n> ', output);
    }
    const home = new MemoryProvider();
    home._root.readonly = true;
    const vfs = createRoot({ home });
    const readOnly = await typeLines(['(procedure? edit)', absent], { compiled, boot: true, vfs });
    assert.equal(readOnly, '> #t\n> #t\n> ', readOnly);
    assert.equal(home._root.children.size, 0);
    const bare = await typeLines(['(guard (e (#t #t)) edit #f)'], { compiled, lib: true });
    assert.equal(bare, '> #t\n> ', bare);
  });
  await check(`${vm} system EDIT missing entry propagates error without a legacy fallback`, async () => {
    for (const directory of [false, true]) {
      const vfs = createRoot();
      seedRoot(vfs, [['/home/util/edit/init.lisp', '(set! legacy-called #t)']]);
      if (directory) seedRoot(vfs, [['/usr/util/edit/README.md', 'missing initializer']]);
      const output = await typeLines(['(procedure? edit)', '(define legacy-called #f)', '(edit)',
        '(run-file "/usr/util/edit")', '(guard (e (#t #t)) (edit "/home/util/edit/init.lisp") #f)', 'legacy-called'], { compiled, boot: true, vfs });
      const reason = directory ? 'run-file: file not found: /usr/util/edit/init.lisp' : 'file not found: /usr/util/edit';
      assert.equal(output, `> #t\n> > error: ${reason}\n> error: ${reason}\n> #t\n> #f\n> `, output);
    }
  });
  await check(`${vm} packaged EDIT quiet load preserves launcher/cwd and refuses system writes`, async () => {
    const output = await typeLines([
      '(procedure? edit)',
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
