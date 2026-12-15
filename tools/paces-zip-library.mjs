/** Optional standard ZIP library is shipped offline and works without lisp-wdos. */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { deflateRawSync, crc32 } from 'node:zlib';
import { COG_LIBRARY } from '../src/cog/kernel.js';
import { SEED_FILES } from '../src/cog/programs.js';
import { createRoot } from '../src/fs/root.js';
import { typeLines } from './cog-transcripts.mjs';
import { ZIP_RUNTIME_FILES } from './zip/library.mjs';
import { check, group, report } from './paces-fixtures.mjs';
group('standard ZIP library');
/** Independent fixture construction, using Node's codec and CRC, not ZIP runtime.
 * @param {string} name @param {Uint8Array} plain @param {boolean} [badCRC] */
function archive(name,plain,badCRC=false) {
  const filename=Buffer.from(name), data=deflateRawSync(plain), crc=(crc32(plain)^(badCRC?1:0))>>>0;
  const local=Buffer.alloc(30), central=Buffer.alloc(46), end=Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(8,8);
  local.writeUInt32LE(crc,14);local.writeUInt32LE(data.length,18);local.writeUInt32LE(plain.length,22);
  local.writeUInt16LE(filename.length,26);
  central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(0x314,4);central.writeUInt16LE(20,6);
  central.writeUInt16LE(8,10);central.writeUInt32LE(crc,16);central.writeUInt32LE(data.length,20);
  central.writeUInt32LE(plain.length,24);central.writeUInt16LE(filename.length,28);
  central.writeUInt32LE(0x81a40000,38);
  end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);
  end.writeUInt32LE(central.length+filename.length,12);end.writeUInt32LE(local.length+filename.length+data.length,16);
  return Buffer.concat([local,filename,data,central,filename,end]);
}
await check('canonical offline library inventory needs no sibling checkout',()=>{
  const shell=readFileSync('public/sw.js','utf8');
  for(const path of ZIP_RUNTIME_FILES) {
    assert.ok(COG_LIBRARY.includes(path),`${path}: seeded library`);
    assert.ok(shell.includes(`'./${path}'`),`${path}: precached`);
  }
});
for(const compiled of [false,true])for(const portable of [false,true])
  await check(`${compiled?'compiled':'reference'} ${portable?'portable':'host'} require is quiet/cached and extraction preserves safety`,async()=>{
    const plain=Uint8Array.from({length:9000},(_,i)=>i%256);
    const root=createRoot({inflate:!portable,seed:[...SEED_FILES,...COG_LIBRARY.map(path=>
      /** @type {const} */ (['/'+path,readFileSync(path,'utf8')]))]});
    for(const [path,bytes] of /** @type {Array<[string,Uint8Array]>} */ ([
      ['/home/archive.zip',archive('nested/data.bin',plain)],
      ['/home/bad.zip',archive('data.bin',plain,true)],
      ['/home/unsafe.zip',archive('../escaped.bin',plain)],
    ])) {
      const fd=await root.open(path,14);assert.ok(fd>=0);
      assert.equal(await root.write(fd,bytes),bytes.length);await root.close(fd);
    }
    const text=await typeLines([
      '(guard (e (#t \'not-loaded)) unzip \'unexpected-boot-load)',
      '(define before-zip (directory-list "/home"))',
      "(require 'zip)",
      '(unless (string-search (documentation \'unzip) "(unzip source-path") (error "ZIP documentation missing"))',
      '(unless (equal? before-zip (directory-list "/home")) (error "require changed home"))',
      '(define saved-zip unzip)',
      "(require 'zip)",
      '(unless (eq? saved-zip unzip) (error "require not cached"))',
      '(parameterize ((unzip-progress #f)) (unzip "/home/archive.zip" "/home/unpacked"))',
      '(guard (e (#t \'existing-refused)) (unzip "/home/archive.zip" "/home/unpacked") (error "overwrote destination"))',
      '(guard (e (#t \'unsafe-refused)) (unzip "/home/unsafe.zip" "/home/unsafe-out") (error "unsafe extraction"))',
      '(unless (not (directory? "/home/unsafe-out")) (error "unsafe root created"))',
      '(guard (e (#t \'crc-refused)) (parameterize ((unzip-progress #f)) (unzip "/home/bad.zip" "/home/bad-out")) (error "CRC accepted"))',
      '(unless (file-exists? "/home/bad-out/.wdos-unzip-incomplete") (error "lost partial marker"))',
      ...(portable?[]:['(unless (equal? (directory-list "/dev/inflate") \'("clone")) (error "session leak"))']),
      '(display "ZIP_LIBRARY_OK") (newline)',
    ],{compiled,boot:true,lib:true,vfs:root});
    assert.ok(!text.includes('error:'),text);
    assert.ok(text.includes('not-loaded'),text);
    assert.ok(text.includes('ZIP_LIBRARY_OK'),text);
    for(const marker of ['existing-refused','unsafe-refused','crc-refused'])assert.ok(text.includes(marker),text);
    const fd=await root.open('/home/unpacked/nested/data.bin',1), actual=new Uint8Array(plain.length+1);
    assert.ok(fd>=0);assert.equal(await root.read(fd,actual),plain.length);
    assert.deepEqual(actual.subarray(0,plain.length),plain);await root.close(fd);
    assert.equal(await root.open('/home/unpacked/.wdos-unzip-incomplete',1),-2);
  });
for(const compiled of [false,true])await check(`${compiled?'compiled':'reference'} offline example is guarded, finite and preserves existing output`,async()=>{
  const root=createRoot({seed:[...SEED_FILES,...COG_LIBRARY.map(path=>
    /** @type {const} */ (['/'+path,readFileSync(path,'utf8')]))]});
  const text=await typeLines([
    '(load "/home/zip-local.lisp")',
    '(unless (not (directory? "/tmp/zip-local-example")) (error "load ran demo"))',
    '(run-file "/home/zip-local.lisp")',
    '(guard (e (#t \'fresh-root-refused)) (run-file "/home/zip-local.lisp") (error "overwrote demo"))',
    '(call-with-input-file "/tmp/zip-local-example/unpacked/hello.txt" read-line)',
    '(load "/home/zip-download.lisp")',
    '(unless (not (file-exists? "/home/wordnet-download.zip")) (error "load downloaded"))',
  ],{compiled,boot:true,lib:true,vfs:root,files:{
    '/home/zip-local.lisp':readFileSync('docs/examples/zip-local.lisp','utf8'),
    '/home/zip-download.lisp':readFileSync('docs/examples/zip-download.lisp','utf8'),
  }});
  assert.ok(!text.includes('error:'),text);
  assert.ok(text.includes('Extracted: /tmp/zip-local-example/unpacked\nHello ZIP!\n'),text);
  assert.ok(text.includes('fresh-root-refused'),text);
  assert.ok(text.includes('"Hello ZIP!"'),text);
});
await check('native script runner ships ZIP and advertises accelerators without writable home',()=>{
  const folder=mkdtempSync(join(existsSync('/tmp/opencode')?'/tmp/opencode':tmpdir(),'wdos-zip-cli-'));
  try {
    const source=archive('data.bin',Uint8Array.of(0,128,255));
    writeFileSync(join(folder,'source.zip'),source);
    writeFileSync(join(folder,'test.lisp'),`(require 'zip)
(unless (and (member "hash" (directory-list "/dev")) (member "inflate" (directory-list "/dev"))) (error "missing accelerators"))
(parameterize ((unzip-progress #f)) (unzip "/home/source.zip" "/tmp/unpacked"))
(unless (equal? (call-with-binary-input-file "/tmp/unpacked/data.bin" (lambda (in) (list (read-u8 in) (read-u8 in) (read-u8 in)))) '(0 128 255)) (error "CLI ZIP bytes"))
(display "ZIP_CLI_OK") (newline)
`);
    const result=spawnSync(process.execPath,['bin/wdos.mjs',join(folder,'test.lisp')],{encoding:'utf8',timeout:60000});
    assert.equal(result.status,0,result.stderr);
    assert.equal(result.stdout,'ZIP_CLI_OK\n');
    assert.equal(result.stderr,'');
    assert.deepEqual(readFileSync(join(folder,'source.zip')),source);
  } finally { rmSync(folder,{recursive:true,force:true}); }
});
report();
