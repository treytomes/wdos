/** G6: never invoke a real clipboard backend in automated tests. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { ClipboardProvider } from '../src/fs/providers/clipboard.js';
import { CLIPBOARD_CONTROL as OP, clipboardBytes } from '../src/fs/clipboard.js';
import { browserClipboard } from '../src/os/clipboard-browser.js';
import { OPEN, STATUS } from '../src/fs/status.js';
import { createRoot } from '../src/fs/root.js';
import { Host } from '../src/os/host.js';
import { Memory } from '../src/os/memory.js';
import { SYSCALL } from '../src/os/abi.js';
import { COG_LIBRARY, createCogKernel } from '../src/cog/kernel.js';
import { Machine } from '../src/os/index.js';
import { TextDisplay } from '../src/display/text.js';
import { createReplWorkerKernel } from '../src/wasm/repl-worker-kernel.js';
import { spawnNodeWorker } from './repl-worker-node.mjs';
import { APP_CONFIG } from './app-config.mjs';
import { encodeFiles } from '../src/os/image-files.js';
import { createApplication } from '../src/app/machine.js';
import { appScript } from '../src/app/bundle.js';
import { SEED_FILES } from '../src/cog/programs.js';
import { typeLines } from './cog-transcripts.mjs';
import { ATLAS, makeKeyboard, pageOf, check, group, report } from './paces-fixtures.mjs';

/** @param {number} [size] @param {number} [length] */
function packet(size=8,length=0) {
  const p=new Uint8Array(size),v=new DataView(p.buffer); v.setUint32(0,1,true);v.setUint32(4,length,true);return p;
}
/** @param {Uint8Array} p @param {number} [offset] */
const word=(p,offset=0)=>new DataView(p.buffer,p.byteOffset,p.byteLength).getUint32(offset,true);
/** @param {string|null} [initial] */
function fake(initial='') {
  let text=initial,reads=0,writes=0;
  return {available:true,async read(){reads++;return text;},async write(/** @type {string} */ value){writes++;text=value;},
    get reads(){return reads;},get writes(){return writes;},get text(){return text;}};
}
/** @param {import('../src/fs/clipboard.js').ClipboardBackend} backend @param {Record<string,string>} [files] */
function root(backend,files={}) {
  return createRoot({clipboard:()=>backend,seed:[...SEED_FILES,...COG_LIBRARY.map(path=>
    /** @type {const} */ ([`/${path}`,readFileSync(new URL(`../${path}`,import.meta.url),'utf8')])),...Object.entries(files)]});
}
/** @param {boolean} compiled @param {import('../src/fs/clipboard.js').ClipboardBackend} backend */
function prompt(compiled,backend) {
  const keyboard=makeKeyboard(),text=new TextDisplay({atlas:ATLAS,window:keyboard.window});
  text.layout(pageOf(640,300));
  /** @type {import('../src/wasm/repl-worker-kernel.js').WorkerPort[]} */ const ports=[];
  let state='starting';
  const kernel=compiled ? createReplWorkerKernel({
    runtime:new Uint8Array(readFileSync(new URL('../assets/wasm/wdos-runtime.wasm',import.meta.url))),
    compiler:new Uint8Array(readFileSync(new URL('../assets/wasm/wdos-compiler.wasm',import.meta.url))),
    config:APP_CONFIG,init:null,onReplState:s=>{state=s;},
    spawn:()=>{const port=spawnNodeWorker();ports.push(port);return port;},
  }) : createCogKernel({init:null,config:APP_CONFIG,readLib:path=>readFileSync(new URL(`../${path}`,import.meta.url),'utf8')});
  const machine=new Machine({terminal:text,kernel,vfs:root(backend)});machine.boot();
  const rows=()=>Array.from({length:text.rows},(_,y)=>Array.from({length:text.cols},(_,x)=>text.cell(x,y)).join('')).join('\n');
  /** @param {()=>boolean} done */
  const until=async done=>{
    for(const start=Date.now();Date.now()-start<15000;) {machine.tick();await new Promise(r=>setTimeout(r,5));if(done())return;}
    assert.fail(`timed out (${state}): ${rows()}`);
  };
  return {machine,text,rows,until,get state(){return state;},
    /** @param {string} line */
    async type(line){await until(()=>text.inputActive);for(const c of line){keyboard.key(c);keyboard.release(c);}keyboard.key('Enter');keyboard.release('Enter');await Promise.resolve();machine.tick();},
    close(){machine.host.closeFiles();text.consoleInput.dispose();for(const port of ports)port.terminate();},
  };
}
group('OS clipboard injected only');
for(const compiled of [false,true])await check(`${compiled?'compiled':'reference'} finite consent-only clipboard smoke is quiet on load and writes before reading`,async()=>{
  const backend=fake('PRIOR CONTENT MUST NOT BE READ');
  const output=await typeLines([
    '(load "/home/clipboard-smoke.lisp")',
    '(run-file "/home/clipboard-smoke.lisp")',
  ],{compiled,boot:true,lib:true,vfs:root(backend,{
    '/home/clipboard-smoke.lisp':readFileSync(new URL('../docs/examples/clipboard-smoke.lisp',import.meta.url),'utf8'),
  })});
  assert.doesNotMatch(output,/error:/u);
  assert.match(output,/G6 clipboard API smoke passed/u);
  assert.equal(backend.writes,1);assert.equal(backend.reads,2);
  assert.equal(backend.text,'wdos-g6-safe-test\n🙂');
});
await check('complete Unicode, NUL, surrogate and UTF8 preflight',()=>{
  for (const text of ['','a\r\n🦊é','\ufeffhello','x'.repeat(65536)]) assert.equal(new TextDecoder('utf-8',{ignoreBOM:true}).decode(clipboardBytes(text)),text);
  for (const text of ['a\0b','\ud800','\udc00','🦊'.repeat(16385),'x'.repeat(65537)]) assert.throws(()=>clipboardBytes(text));
});
await check('provider capability versus permission/refused/no text/empty snapshots',async()=>{
  for (const kind of ['permission-required','refused','busy','limit','unavailable']) {
    const backend={available:true,read:async()=>{throw {kind};},write:async()=>{throw {kind};}};
    const d=new ClipboardProvider(()=>backend),id=d.open('/text',3),cap=packet();
    assert.equal(d.control(id,OP.available,cap),8);assert.equal(word(cap,4),1);
    const p=packet();await d.control(id,OP.snapshot,p);
    assert.equal(word(p),{unavailable:1,'permission-required':2,refused:3,busy:4,limit:5}[kind]);d.close(id);
  }
  for (const text of [null,'','a\r\n🦊é']) {
    const backend=fake(text),d=new ClipboardProvider(()=>backend),id=d.open('/text',3),p=packet();
    await d.control(id,OP.snapshot,p);assert.equal(word(p),0);assert.equal(word(p,4),clipboardBytes(text??'').length);
    assert.equal(backend.reads,1);d.close(id);
  }
});
await check('staged upload only commits explicitly, close/cancel never writes',async()=>{
  const b=fake('old'),d=new ClipboardProvider(()=>b);
  for (const cancel of ['close','cancel','commit']) {
    const id=d.open('/text',3),bytes=clipboardBytes('new');
    d.control(id,OP.begin,packet(8,3));
    const p=packet(11,3);p.set(bytes,8);d.control(id,OP.chunk,p);
    assert.equal(b.writes,0);
    if(cancel==='close')d.close(id);
    else if(cancel==='cancel'){d.control(id,OP.cancel,packet());d.close(id);}
    else {await d.control(id,OP.commit,packet());d.close(id);}
  }
  assert.equal(b.writes,1);assert.equal(b.text,'new');
});
await check('raw complete commit rejects malformed UTF8, NUL, incomplete and over-limit before effects',async()=>{
  const b=fake(),d=new ClipboardProvider(()=>b);
  for(const bytes of [Uint8Array.of(0),Uint8Array.of(0xc0,0xaf),Uint8Array.of(0xed,0xa0,0x80)]) {
    const id=d.open('/text',3);d.control(id,OP.begin,packet(8,bytes.length));
    const p=packet(8+bytes.length,bytes.length);p.set(bytes,8);d.control(id,OP.chunk,p);
    const commit=packet();await d.control(id,OP.commit,commit);assert.notEqual(word(commit),0);d.close(id);
  }
  const id=d.open('/text',3),over=packet(8,65537);d.control(id,OP.begin,over);assert.equal(word(over),5);
  d.control(id,OP.begin,packet(8,2));const incomplete=packet();d.control(id,OP.commit,incomplete);assert.equal(word(incomplete),6);
  assert.equal(b.writes,0);d.close(id);
});
await check('read-only handles, forged/stale identifiers and eight-handle bound',()=>{
  const d=new ClipboardProvider(()=>fake()),handles=[];
  for(let i=0;i<8;i++)handles.push(d.open('/text',1));
  assert.equal(d.open('/text',3),STATUS.noSpace);
  const p=packet();d.control(handles[0] ?? -1,OP.begin,p);assert.equal(word(p),3);
  assert.equal(d.control(999,OP.available,packet()),STATUS.badHandle);
  for(const id of handles)d.close(id);
  assert.equal(d.control(handles[0] ?? -1,OP.available,packet()),STATUS.badHandle);
  assert.equal(d.deviceIdentity(handles[0] ?? -1),null);assert.equal(d.openHandles,0);
});
await check('Host joins once and copies snapshot reply into restaged memory',async()=>{
  /** @type {(text:string)=>void} */ let resolve=()=>assert.fail('read not started');
  let reads=0;
  const b={available:true,read:()=>{reads++;return new Promise(r=>{resolve=r;});},write:async()=>{}};
  const memory=new Memory(),host=new Host({memory,terminal:{print(){},clear(){}},vfs:root(b)});
  memory.writeBytes(0,new TextEncoder().encode('/dev/clipboard/text\0'));
  const fd=host.syscall(SYSCALL.open,0,3);assert.equal(host.fdDeviceIdentity(fd),'clipboard');
  memory.writeBytes(8192,packet());
  assert.equal(host.syscall(SYSCALL.control,fd,OP.snapshot,8192,8),STATUS.pending);
  assert.equal(host.syscall(SYSCALL.control,fd,OP.snapshot,8192,8),STATUS.pending);assert.equal(reads,1);
  resolve('once🦊');await new Promise(r=>setTimeout(r,0));
  memory.writeBytes(8192,packet());
  assert.equal(host.syscall(SYSCALL.control,fd,OP.snapshot,8192,8),8);
  assert.equal(memory.readU32(8196),8);
  memory.writeBytes(8192,packet(3072));
  assert.equal(host.syscall(SYSCALL.control,fd,OP.pull,8192,3072),16);
  assert.equal(new TextDecoder().decode(memory.readBytes(8200,8)),'once🦊');
  assert.equal(reads,1);host.closeFiles();
});
await check('cancellation and late jobs remain charged, never redirected or committed on close',async()=>{
  /** @type {(text:string)=>void} */ let resolve=()=>assert.fail('read not started');
  const b={available:true,read:()=>new Promise(r=>{resolve=r;}),write:async()=>{}};
  const d=new ClipboardProvider(()=>b),id=d.open('/text',3),p=packet(),work=d.control(id,OP.snapshot,p);
  d.close(id);assert.equal(d.pendingJobs,1);
  assert.equal(d.cancel(),false,'a quota-charged cancelled late job is not an interruptible new operation');
  const next=d.open('/text',3),busy=packet();d.control(next,OP.snapshot,busy);assert.equal(word(busy),4);
  resolve('late');await work;assert.equal(word(p),7);assert.equal(d.pendingJobs,0);
  assert.equal(d.control(next,OP.pull,packet()),8);d.close(next);assert.equal(d.openHandles,0);
});
await check('realm late-job quota survives disposed hosts',async()=>{
  /** @type {((text:string)=>void)[]} */ const releases=[];
  const devices=[],works=[];
  for(let i=0;i<4;i++) {
    const d=new ClipboardProvider(()=>({available:true,read:()=>new Promise(r=>releases.push(r)),write:async()=>{}}));
    const id=d.open('/text',3);works.push(d.control(id,OP.snapshot,packet()));d.dispose();devices.push(d);
  }
  const d=new ClipboardProvider(()=>fake()),p=packet();d.control(d.open('/text',3),OP.snapshot,p);assert.equal(word(p),4);
  releases.forEach(r=>r(''));await Promise.all(works);devices.forEach(d=>assert.equal(d.pendingJobs,0));d.dispose();
});
await check('accepted images reset clipboard only after permission preflight; refusal preserves resources',async()=>{
  const memory=new Memory(),host=new Host({memory,terminal:{print(){},clear(){}},vfs:root(fake())});
  memory.writeBytes(0,new TextEncoder().encode('/dev/clipboard/text\0'));const fd=host.syscall(SYSCALL.open,0,3);
  const forbidden=encodeFiles([{kind:0,path:'/etc/no',data:new Uint8Array()}]);
  assert.equal(await host.imageApply(forbidden),STATUS.readOnly);assert.equal(host.fdDeviceIdentity(fd),'clipboard');
  // Empty file section is valid; exact encoding comes from production collector.
  const section=await host.imageFiles();assert.equal(await host.imageApply(section),0);
  assert.equal(host.fdDeviceIdentity(fd),null);host.closeFiles();
});
await check('browser relay never manufactures activation, direct click timing, cancellation and denial',async()=>{
  /** @type {any} */ let action=null;
  let clicked=false,reads=0,writes=0;
  const backend=browserClipboard({secure:true,clipboard:{
    readText(){assert.equal(clicked,true);reads++;return Promise.resolve('fake');},
    writeText(text){assert.equal(clicked,true);assert.equal(text,'text');writes++;return Promise.resolve();},
  },show:a=>{action=a;}});
  const read=backend.read();assert.equal(reads,0);
  action.run({isTrusted:false});assert.equal(reads,0);
  clicked=true;action.run({isTrusted:true});clicked=false;assert.equal(await read,'fake');
  await new Promise(r=>setTimeout(r,0));
  const write=backend.write('text');assert.equal(writes,0);clicked=true;action.run({isTrusted:true});clicked=false;await write;
  await new Promise(r=>setTimeout(r,0));
  const cancel=backend.read();backend.cancel?.();await assert.rejects(cancel,e=>/** @type {any} */ (e).kind==='cancelled');
  assert.equal(browserClipboard({secure:false,show(){}}).available,false);
  const denied=browserClipboard({secure:true,clipboard:{readText:()=>Promise.reject({name:'NotAllowedError'}),writeText:async()=>{}},show:a=>{action=a;}});
  const no=denied.read();action.run({isTrusted:true});await assert.rejects(no,e=>/** @type {any} */ (e).name==='NotAllowedError');
  // A busy second Host did not acquire the first Host's action. Closing that
  // rejected request must not cancel shared-backend owner1.
  const shared=browserClipboard({secure:true,clipboard:{
    readText:async()=>{reads++;return 'owner1';},writeText:async()=>{},
  },show:a=>{action=a;}});
  const first=new ClipboardProvider(()=>shared),second=new ClipboardProvider(()=>shared);
  const f=first.open('/text',3),s=second.open('/text',3),p1=packet(),p2=packet();
  const w1=first.control(f,OP.snapshot,p1),owner=action;
  const w2=second.control(s,OP.snapshot,p2);
  second.close(s);assert.equal(action,owner);
  action.run({isTrusted:true});await Promise.all([w1,w2]);
  assert.equal(word(p1),0);assert.equal(word(p1,4),6);
  first.close(f);second.dispose();
});
for(const compiled of [false,true]) {
  const vm=compiled?'compiled':'reference';
  await check(`${vm} capability, Unicode snapshot, explicit writes and unchanged last result`,async()=>{
    const b=fake('old'),sample='a\r\n🦊é\ufeff';
    const spelling=`(string ${Array.from(sample,c=>`(integer->char ${c.codePointAt(0)})`).join(' ')})`;
    const source=`(require 'clipboard)
(unless (clipboard-available?) (error "capability"))
(clipboard-write-text! ${spelling})
(unless (clipboard-has-text?) (error "has"))
(unless (string=? (clipboard-read-text) ${spelling}) (error "unicode"))
(clipboard-write-text! "")
(unless (and (not (clipboard-has-text?)) (string=? (clipboard-read-text) "")) (error "empty"))
(display "CLIP_OK")`;
    const text=await typeLines(["(require 'clipboard)",'41','(clipboard-write-text! "")','_','(run-file "/home/test.lisp")'],{compiled,lib:true,vfs:root(b,{'/home/test.lisp':source})});
    assert.doesNotMatch(text,/error:/u);assert.match(text,/CLIP_OK/u);assert.match(text,/41\n> > 41/u);
    assert.equal(b.writes,3);assert.equal(b.reads,4);assert.equal(b.text,'');
  });
  await check(`${vm} structured refusal never masquerades as empty, arity/types and complete preflight`,async()=>{
    let calls=0;
    const b={available:true,read:async()=>{calls++;throw {kind:'permission-required'};},write:async()=>{calls++;throw {kind:'refused'};}};
    const text=await typeLines([
      "(require 'clipboard)",
      "(unless (clipboard-available?) (error \"cap\"))",
      "(unless (equal? (guard (e (#t (error-object-irritants e))) (clipboard-has-text?)) '(permission-required)) (error \"denied\"))",
      "(unless (equal? (guard (e (#t (error-object-irritants e))) (clipboard-read-text)) '(permission-required)) (error \"denied\"))",
      "(unless (equal? (guard (e (#t (error-object-irritants e))) (clipboard-write-text! \"x\")) '(refused)) (error \"write\"))",
      ...['(clipboard-write-text! 42)','(clipboard-write-text! (string (integer->char 0)))','(clipboard-write-text! (make-string 65537 #\\a))','(clipboard-read-text 1)','(clipboard-write-text!)','(clipboard-has-text? 1)'].map(call=>`(unless (guard (e (#t #t)) ${call} #f) (error "type/limit/arity"))`),
      '(display "REFUSAL_OK")',
    ],{compiled,lib:true,vfs:root(b)});
    assert.doesNotMatch(text,/error:/u);assert.match(text,/REFUSAL_OK/u);assert.equal(calls,3);
  });
  await check(`${vm} later input wait replays authorized read/write exactly once`,async()=>{
    const b=fake('snapshot');
    const text=await typeLines(["(require 'clipboard)",'(begin (clipboard-write-text! "once") (clipboard-read-text) (wait-frame) (display "REPLAY_OK"))'],{compiled,lib:true,vfs:root(b)});
    assert.doesNotMatch(text,/error:/u);assert.match(text,/REPLAY_OK/u);assert.equal(b.reads,1);assert.equal(b.writes,1);
  });
  await check(`${vm} long copied snapshot, scalar-safe final decoding and read races`,async()=>{
    const base='🦊é\r\n',value=base.repeat(500),b=fake(value);
    const spelling=`(string ${Array.from(base,c=>`(integer->char ${c.codePointAt(0)})`).join(' ')})`;
    const files={'/home/check.lisp':`(require 'clipboard)
(unless (string=? (clipboard-read-text) (let loop ((n 500) (out "")) (if (= n 0) out (loop (- n 1) (string-append out ${spelling}))))) (error "long snapshot"))
(display "LONG_OK")`};
    const text=await typeLines(['(run-file "/home/check.lisp")'],{compiled,lib:true,vfs:root(b,files)});
    assert.doesNotMatch(text,/error:/u);assert.match(text,/LONG_OK/u);assert.equal(b.reads,1);
  });
  await check(`${vm} interrupt/abort drops pending authority, late reply never reaches new datum`,async()=>{
    /** @type {(text:string)=>void} */ let finish=()=>assert.fail('not started');
    let reads=0;
    const b={available:true,read:()=>{reads++;return new Promise(r=>{finish=r;});},write:async()=>{}};
    const p=prompt(compiled,b);
    try {
      await p.type("(require 'clipboard)");await p.type('(clipboard-read-text)');
      await p.until(()=>reads===1);
      assert.equal(p.machine.interrupt(),true);
      await p.until(()=>p.text.inputActive && (compiled ? p.state==='debugger-input' : p.rows().includes('interrupted')));
      if(compiled){await p.type('abort');await p.until(()=>p.text.inputActive && p.state==='prompt');}
      finish('late-secret');await p.until(()=>p.text.inputActive);
      await p.type('(display "AFTER_OK")');await p.until(()=>p.rows().includes('AFTER_OK'));
      assert.equal(reads,1);assert.doesNotMatch(p.rows(),/late-secret/u);
      assert.equal([...p.machine.host._fds.keys()].filter(fd=>p.machine.host.fdDeviceIdentity(fd)==='clipboard').length,0);
    } finally{p.close();}
  });
  await check(`${vm} unsupported host is nonfatal and quiet examples never access clipboard on load`,async()=>{
    const b=fake();
    const files=Object.fromEntries(['clipboard-copy','clipboard-read'].map(name=>[`/home/${name}.lisp`,readFileSync(new URL(`../docs/examples/${name}.lisp`,import.meta.url),'utf8')]));
    const text=await typeLines(['(load "/home/clipboard-copy.lisp")','(load "/home/clipboard-read.lisp")','(display "QUIET_OK")'],{compiled,lib:true,vfs:root(b,files)});
    assert.doesNotMatch(text,/error:/u);assert.match(text,/QUIET_OK/u);assert.equal(b.reads+b.writes,0);
    const unsupported=await typeLines(["(require 'clipboard)",'(clipboard-available?)',"(guard (e (#t (error-object-irritants e))) (clipboard-read-text))"],{compiled,lib:true});
    assert.doesNotMatch(unsupported,/error:/u);assert.match(unsupported,/#f/u);assert.match(unsupported,/\(unavailable\)/u);
  });
}
for(const kind of ['read','write']) await check(`compiled continue rejoins original ${kind} job without a second OS access`,async()=>{
  /** @type {(text:string)=>void} */ let finish=()=>assert.fail('not started');
  let calls=0;
  const b={available:true,
    read:()=>{calls++;return new Promise(r=>{finish=r;});},
    write:()=>{calls++;return /** @type {Promise<void>} */ (new Promise(r=>{finish=()=>r();}));},
  };
  const p=prompt(true,b);
  try {
    await p.type("(require 'clipboard)");
    await p.type(kind==='read' ? '(begin (clipboard-read-text) (display "JOIN_OK"))' : '(begin (clipboard-write-text! "once") (display "JOIN_OK"))');
    await p.until(()=>calls===1);assert.equal(p.machine.interrupt(),true);
    await p.until(()=>p.text.inputActive && p.state==='debugger-input');
    await p.type('continue');await p.until(()=>!p.text.inputActive);
    assert.equal(calls,1);finish('original');await p.until(()=>p.rows().includes('JOIN_OK') && p.text.inputActive);
    assert.equal(calls,1);
  } finally{p.close();}
});
await check('both VMs preserve a leading BOM and refuse oversized/surrogate backend snapshots',async()=>{
  for(const compiled of [false,true]) for(const value of ['\ufeff🦊','x'.repeat(65537),'\ud800','a\0b']) {
    const b=fake(value);
    const text=await typeLines(["(require 'clipboard)",value==='\ufeff🦊' ?
      '(unless (string=? (clipboard-read-text) (string (integer->char 65279) (integer->char 129418))) (error "BOM"))' :
      '(unless (guard (e (#t #t)) (clipboard-read-text) #f) (error "accepted invalid snapshot"))',
      '(display "BOUND_OK")'],{compiled,lib:true,vfs:root(b)});
    assert.doesNotMatch(text,/error:/u);assert.match(text,/BOUND_OK/u);assert.equal(b.reads,1);
  }
});
await check('both VMs exact 64KiB write/read preflight and one-past Unicode bytes refuse before access',async()=>{
  for (const compiled of [false,true]) {
  const b=fake();
  const text=await typeLines(["(require 'clipboard)",
    '(clipboard-write-text! (make-string 65536 #\\a))',
    '(unless (= (string-length (clipboard-read-text)) 65536) (error "limit"))',
    '(unless (guard (e (#t #t)) (clipboard-write-text! (make-string 16385 (integer->char 129418))) #f) (error "byte limit"))',
    '(display "LIMIT_OK")'],{compiled,lib:true,vfs:root(b)});
  assert.doesNotMatch(text,/error:/u);assert.match(text,/LIMIT_OK/u);assert.equal(b.writes,1);assert.equal(b.reads,1);
  }
});
await check('reference refuses exhausted replay capacity before irreversible write',async()=>{
  const b=fake();
  const text=await typeLines(["(require 'clipboard)",
    '(guard (e (#t (display "BUDGET_OK"))) (do ((n 0 (+ n 1))) ((= n 250)) (get-internal-real-time)) (clipboard-write-text! "must not write"))'],
    {compiled:false,lib:true,vfs:root(b)});
  assert.match(text,/BUDGET_OK/u);assert.equal(b.writes,0);
});
await check('Host halt/reboot cancels unissued actions; issued late write may finish but cannot revive authority',async()=>{
  for(const syscall of [SYSCALL.exit,SYSCALL.reboot]) {
    /** @type {(text?:string)=>void} */ let finish=()=>assert.fail('not started');
    let calls=0;
    const b={available:true,read:async()=>'',write:()=>{calls++;return /** @type {Promise<void>} */ (new Promise(r=>{finish=()=>r();}));}};
    const memory=new Memory(),host=new Host({memory,terminal:{print(){},clear(){}},vfs:root(b)});
    memory.writeBytes(0,new TextEncoder().encode('/dev/clipboard/text\0'));const fd=host.syscall(SYSCALL.open,0,3);
    memory.writeBytes(8192,packet(8,1));host.syscall(SYSCALL.control,fd,OP.begin,8192,8);
    const p=packet(9,1);p[8]=65;memory.writeBytes(8192,p);host.syscall(SYSCALL.control,fd,OP.chunk,8192,9);
    memory.writeBytes(8192,packet());assert.equal(host.syscall(SYSCALL.control,fd,OP.commit,8192,8),STATUS.pending);
    host.syscall(syscall,0);assert.equal(host.fdDeviceIdentity(fd),null);
    finish();await new Promise(r=>setTimeout(r,0));assert.equal(calls,1);assert.equal(host.fdDeviceIdentity(fd),null);
  }
});
await check('compiled clipboard strings travel in images but ordinary live binary authority refuses before image effects',async()=>{
  const text=await typeLines(["(require 'clipboard)",'(define copied (clipboard-read-text))',
    '(save "/home/copy.wdimg")','(set! copied "changed")','(restore "/home/copy.wdimg")',
    '(unless (string=? copied "copied") (error "image string"))',
    '(define authority (open-binary-input-file "/dev/clipboard/text"))',
    '(unless (guard (e (#t #t)) (save "/home/refuse.wdimg") #f) (error "saved authority"))',
    '(close-port authority)','(display "IMAGE_OK")'],
    {compiled:true,lib:true,vfs:root(fake('copied'))});
  assert.doesNotMatch(text,/error:/u);assert.match(text,/IMAGE_OK/u);
});
await check('actual standalone application host is unsupported, nonfatal and has no REPL fallback',async()=>{
  const keyboard=makeKeyboard(),text=new TextDisplay({atlas:ATLAS,window:keyboard.window});
  const page=pageOf(640,300);text.layout(page);
  const source=readFileSync(new URL('../tests/clipboard/unsupported.lisp',import.meta.url),'utf8');
  const application=createApplication({
    app:{name:'Clipboard unsupported',version:'1',entry:'init.lisp',args:[],
      files:[['init.lisp',new TextEncoder().encode(source)]],script:appScript('init.lisp',[])},
    library:COG_LIBRARY.map(path=>/** @type {const} */ ([`/${path}`,readFileSync(new URL(`../${path}`,import.meta.url),'utf8')])),
    runtime:new Uint8Array(readFileSync(new URL('../assets/wasm/wdos-runtime.wasm',import.meta.url))),
    compiler:new Uint8Array(readFileSync(new URL('../assets/wasm/wdos-compiler.wasm',import.meta.url))),
    text,page,spawn:spawnNodeWorker,
  });
  try {
    for(const start=Date.now();application.machine.status==='running' && Date.now()-start<15000;) {
      application.tick();await new Promise(r=>setTimeout(r,5));
    }
    const rows=Array.from({length:text.rows},(_,y)=>Array.from({length:text.cols},(_,x)=>text.cell(x,y)).join('').trim()).join('\n');
    assert.equal(application.machine.exitCode,0,rows);assert.match(rows,/#f\n\(unavailable\)/u);assert.doesNotMatch(rows,/>|error:/u);
    assert.equal(text.inputActive,false);
  } finally{application.dispose();}
});
await check('CLI has no OS backend or REPL fallback',()=>{
  const result=spawnSync(process.execPath,['bin/wdos.mjs','tests/clipboard/unsupported.lisp'],{encoding:'utf8',timeout:40000});
  assert.equal(result.status,0,result.stderr);assert.equal(result.stdout,'#f\n(unavailable)\n');assert.equal(result.stderr,'');
});
report();
