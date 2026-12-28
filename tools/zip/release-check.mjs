/** Canonical ZIP pinned-archive gate. No publishing or dataset activation. */
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { ZIP_RUNTIME_FILES } from './library.mjs';
const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
/** @typedef {{file:string,sha256:string}} Notice */
/** @typedef {{source:string,sha256:string,notice:Notice,archiveLicense?:{member:string,sha256:string},licenseMetadata?:string}} Pin */
const pins=/** @type {{schema:number,wordnet:Pin,pos:Pin}} */ (JSON.parse(readFileSync(resolve(ROOT,'tools/zip/release-pins.json'),'utf8')));
assert.equal(pins.schema,1);
/** @param {string|Uint8Array} bytes */
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
/** @param {unknown} error @param {'stdout'|'stderr'} stream */
const captured=(error,stream)=>{
  const value=/** @type {{stdout?:string|Uint8Array,stderr?:string|Uint8Array}} */ (error)?.[stream];
  return value ? typeof value==='string' ? value : Buffer.from(value).toString() : '';
};
/** @type {Record<string,string>} */ const files={};
const options={run:false,fetchPos:false,timeout:600000};
/** @type {string|undefined} */ let reportPath;
const args=process.argv.slice(2);
while(args.length) {
  const flag=args.shift();assert.ok(flag);
  if(flag==='--run')options.run=true;
  else if(flag==='--fetch-pos') {
    assert.ok(!options.fetchPos,'duplicate --fetch-pos');
    options.fetchPos=true;
  } else {
    assert.ok(['--wordnet','--pos','--timeout-ms','--report'].includes(flag),`unknown option ${flag}`);
    const value=args.shift();assert.ok(value && !value.startsWith('--'),`${flag} requires a value`);
    if(flag==='--timeout-ms') {
      options.timeout=Number(value);
      assert.ok(/^[1-9][0-9]*$/u.test(value) && Number.isSafeInteger(options.timeout) && options.timeout<=600000);
    } else if(flag==='--report')reportPath=resolve(value);
    else { const id=flag.slice(2);assert.ok(!files[id],`duplicate ${flag}`);files[id]=resolve(value); }
  }
}
if(reportPath)assert.ok(!existsSync(reportPath),'report destination already exists');
// Validate the entire command before any explicitly requested network effects.
if(options.fetchPos) {
  assert.ok(!files.pos,'--fetch-pos and --pos cannot be combined');
  const response=await fetch(pins.pos.source,{signal:AbortSignal.timeout(60000)});
  assert.ok(response.ok,`POS HTTP ${response.status}`);
  const bytes=Buffer.from(await response.arrayBuffer());
  assert.ok(bytes.length<=64*1024*1024);assert.equal(hash(bytes),pins.pos.sha256);
  files.pos=resolve(mkdtempSync(join(tmpdir(), 'zip-release-')),'averaged_perceptron_tagger_eng.zip');
  writeFileSync(files.pos,bytes,{flag:'wx'});
}
function fingerprint() {
  const paths=[...ZIP_RUNTIME_FILES,'tools/zip/release-pins.json',pins.wordnet.notice.file,pins.pos.notice.file];
  return {source:paths.map(path=>[path,hash(readFileSync(resolve(ROOT,path)))]),
    runtime:hash(readFileSync(resolve(ROOT,'assets/wasm/wdos-runtime.wasm'))),
    compiler:hash(readFileSync(resolve(ROOT,'assets/wasm/wdos-compiler.wasm'))),
    hostSources:['src/fs/inflate.js','src/fs/providers/inflate.js','src/fs/byte-storage.js',
      'src/fs/providers/memory.js','src/fs/providers/host.js','src/fs/root.js','src/fs/vfs.js']
      .map(path=>[path,hash(readFileSync(resolve(ROOT,path)))])};
}
/** @typedef {{script:string,args:string[],passed:boolean,failure?:string}} Regression */
/** @typedef {{path:string,sha256:string,entries:number,expandedBytes:number,requiredMembers:string[],
 * extractionPassed:boolean,license?:string,licenseNoticeSHA256?:string,licenseMetadataSource?:string,
 * metrics?:Record<string,unknown>,failure?:string}} ArchiveResult */
const before=fingerprint();
/** @type {{schema:number,node:string,artifacts:ReturnType<typeof fingerprint>,regressionPassed:boolean,
 * regressions:Regression[],archives:Record<string,ArchiveResult>,releaseReady:boolean}} */
const report={schema:1,node:process.version,artifacts:before,regressionPassed:false,regressions:[],archives:{},releaseReady:false};
for(const pin of [pins.wordnet,pins.pos])assert.equal(hash(readFileSync(resolve(ROOT,pin.notice.file))),pin.notice.sha256,'license notice checksum');
if(options.run) {
  for(const [script,extra] of /** @type {Array<[string,string[]]>} */ ([
    ['run-tests.mjs',[]],['run-tests.mjs',['--portable']],['run-tests.mjs',['--download-demo']],
    ['run-filesystem-tests.mjs',[]],['run-interruption-tests.mjs',[]],
  ])) {
    /** @type {Regression} */ const check={script,args:extra,passed:false};
    try {
      execFileSync(process.execPath,[resolve(ROOT,'tools/zip',script),...extra],{cwd:ROOT,timeout:options.timeout+30000,maxBuffer:4*1024*1024});
      check.passed=true;
    } catch(error) { check.failure=(captured(error,'stderr')||String(error)).slice(0,2000); }
    report.regressions.push(check);
  }
  report.regressionPassed=report.regressions.every(check=>check.passed);
}
for(const [id,path] of Object.entries(files)) {
  const pin=id==='wordnet'?pins.wordnet:pins.pos;
  assert.equal(hash(readFileSync(path)),pin.sha256,`${id} pinned archive checksum`);
  const oracle=/** @type {{entries:Array<{name:string,size:number,payload:string}>}} */ (JSON.parse(execFileSync('python3',
    [resolve(ROOT,'tools/zip/make-fixtures.py'),'--inspect',path],{encoding:'utf8',maxBuffer:128*1024*1024})));
  const required=id==='wordnet'?['wordnet/LICENSE',...['noun','verb','adj','adv'].flatMap(part=>[`wordnet/index.${part}`,`wordnet/${part}.exc`])]:
    ['weights','tagdict','classes'].map(kind=>`averaged_perceptron_tagger_eng/averaged_perceptron_tagger_eng.${kind}.json`);
  const names=new Set(oracle.entries.map(entry=>entry.name));
  for(const name of required)assert.ok(names.has(name),`${id}: required member ${name}`);
  if(pin.archiveLicense) {
    const license=oracle.entries.find(entry=>entry.name===pin.archiveLicense?.member);assert.ok(license);
    assert.equal(hash(Buffer.from(license.payload,'base64')),pin.archiveLicense.sha256,'WordNet archive license bytes');
  }
  /** @type {ArchiveResult} */ const result={path,sha256:pin.sha256,entries:oracle.entries.length,
    expandedBytes:oracle.entries.reduce((sum,entry)=>sum+entry.size,0),requiredMembers:required,extractionPassed:false};
  if(id==='pos') {
    const notice=readFileSync(resolve(ROOT,pin.notice.file),'utf8');
    assert.ok(notice.includes('MIT')&&notice.includes('Permission is hereby granted'));
    result.license='MIT provenance checked in tests/zip/notices/MODEL-LICENSE.txt; no archive notice';
    result.licenseNoticeSHA256=hash(notice);result.licenseMetadataSource=pin.licenseMetadata;
  }
  if(options.run) {
    let output='';
    try {
      output=execFileSync(process.execPath,[resolve(ROOT,'tools/zip/run-tests.mjs'),'--extract','--compiled','--archive',path,
        '--timeout-ms',String(options.timeout),'--measure'],{cwd:ROOT,timeout:options.timeout+30000,maxBuffer:4*1024*1024,encoding:'utf8'});
      result.extractionPassed=true;
    } catch(error) { output=captured(error,'stdout');result.failure=(captured(error,'stderr')||String(error)).slice(0,2000); }
    const metrics=/^ZIP_METRICS (.+)$/mu.exec(output);
    if(metrics?.[1])result.metrics=JSON.parse(metrics[1]);
    else result.failure??='Missing resource measurements';
  }
  report.archives[id]=result;
}
assert.deepEqual(fingerprint(),before,'artifacts changed during release checks; rerun on stable sources');
report.releaseReady=report.regressionPassed&&['wordnet','pos'].every(id=>report.archives[id]?.extractionPassed);
const text=JSON.stringify(report,null,2)+'\n';
if(reportPath)writeFileSync(reportPath,text,{flag:'wx'});
process.stdout.write(text);
if(options.run&&!report.releaseReady)process.exitCode=1;
