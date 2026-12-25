/** #51: actual host wire, constructor policy and both evaluators. */
import assert from 'node:assert/strict';
import { Host, Machine, Memory, createMachine, SYSCALL } from '../src/os/index.js';
import { createConsole } from '../src/os/console.js';
import { TextDisplay } from '../src/display/text.js';
import { ATLAS, check } from './paces-fixtures.mjs';
import { HostFiles } from '../src/cog/system.js';
import { typeLines } from './cog-transcripts.mjs';

const terminal = { print() {}, clear() {} };
/** @param {Host} host @param {number} request @param {number[]} words */
function send(host, request, words) {
  const bytes = new Uint8Array(words.length * 4), view = new DataView(bytes.buffer);
  words.forEach((n,i) => view.setUint32(i*4,n,true));
  host.memory.writeBytes(256,bytes);
  const status = host.syscall(SYSCALL.graphics,request,256,bytes.length);
  bytes.set(host.memory.readBytes(256,bytes.length));
  return { status, last: bytes.length ? view.getUint32(bytes.length-4,true) : 0 };
}
export async function bitmapLimitChecks() {
  await check('bitmap-limit: constructors reject invalid policy before boot and isolate Hosts', () => {
    const defaults = new Machine({terminal});
    assert.equal(defaults.host.maxBitmapEntries,256);
    for (const n of [1,64,72,96,256]) {
      const options = {terminal, maxBitmapEntries:n};
      const host = createMachine(options).host;
      options.maxBitmapEntries = 1;
      assert.equal(host.maxBitmapEntries,n);
      assert.equal(send(host,16,[256]).last,n);
      assert.equal(send(host,16,[1]).last,1);
      host._graphics.reset();
      assert.equal(host.maxBitmapEntries,n);
      assert.equal(defaults.host.maxBitmapEntries,256);
    }
    assert.equal(createMachine(Object.assign(Object.create({maxBitmapEntries:1}),{terminal})).host.maxBitmapEntries,256);
    assert.equal(createMachine({terminal,maxBitmapEntries:undefined}).host.maxBitmapEntries,256);
    for (const invalid of [0,-1,0.5,257,NaN,Infinity,true,'64',null]) {
      const maxBitmapEntries = /** @type {number} */ (invalid);
      assert.throws(()=>new Host({memory:new Memory(),terminal,maxBitmapEntries}),RangeError);
      assert.throws(()=>new Machine({terminal,maxBitmapEntries}),RangeError);
      assert.throws(()=>createMachine({terminal,maxBitmapEntries}),RangeError);
      assert.throws(()=>createConsole({text:new TextDisplay({atlas:ATLAS}),maxBitmapEntries}),RangeError);
    }
  });
  await check('bitmap-limit: wire boundaries, legacy default, lowered count, retention and reset', () => {
    const h = new Machine({terminal}).host, b=h._graphics.bitmaps;
    const make=[1,200,1,1,0,0];
    for (const bad of [[],[0],[257],[1,2]]) assert.ok(send(h,16,bad).status<0);
    for (const bad of [[0,...make],[257,...make],[256,1,205,0],[256,1,200],[256,...make,0],[256,2,200,1,1,0,0]]) assert.ok(send(h,15,bad).status<0);
    assert.equal(b.bytes,0);
    const ids=[];
    for(let i=1;i<=256;i++) {
      const r=i<=64 ? send(h,12,make) : send(h,15,[256,...make]);
      assert.equal(r.status,i<=64?24:28); ids.push(r.last);
      if(i===64)assert.ok(send(h,12,make).status<0);
    }
    assert.ok(send(h,15,[256,...make]).status<0);
    assert.equal(b.bytes,1024);
    assert.throws(()=>b.commit({width:1,height:1,data:new Uint8ClampedArray(4)},b.reserveID()));
    const id=ids.pop();assert.ok(id);b.retain(id);b.release(id);
    assert.ok(send(h,15,[256,...make]).status<0);b.drop(id);
    assert.ok(send(h,15,[1,...make]).status<0);
    for(const old of ids)assert.equal(send(h,12,[old,205,0]).status,12);
    assert.equal(b.bytes,0);
    const pending=send(h,15,[1,1,209,1,1,0]);assert.equal(pending.status,24);
    assert.ok(send(h,15,[1,...make]).status<0);
    assert.equal(send(h,12,[1,212,pending.last]).status,12);
    assert.equal(b.reservedEntries,0);
    for(let i=0;i<2;i++)assert.equal(send(h,15,[256,1,200,2048,2048,0,0]).status,28);
    assert.ok(send(h,15,[256,...make]).status<0);b.reset();assert.equal(b.bytes,0);
  });
  await check('bitmap-limit: restricted host caps both new and legacy requests, including retained backing',()=>{
    const host=new Machine({terminal,maxBitmapEntries:1}).host, b=host._graphics.bitmaps;
    const make=[1,200,1,1,0,0];
    const first=send(host,15,[256,...make]);assert.equal(first.status,28);
    b.retain(first.last);b.release(first.last);
    assert.ok(send(host,12,make).status<0);assert.ok(send(host,15,[256,...make]).status<0);
    b.drop(first.last);assert.equal(send(host,12,make).status,24);
    assert.throws(()=>b.commit({width:1,height:1,data:new Uint8ClampedArray(4)},b.reserveID(),256));
    b.reset();assert.equal(b.bytes,0);
    host._graphics.failure=-7;
    assert.equal(send(host,15,[256,...make]).status,-7);assert.equal(b.entries.size,0);
    const old=host.syscall.bind(host);
    host.syscall=(n,a,...args)=>n===31&&(a===15||a===16)?-7:old(n,a,...args);
    const files=new HostFiles({host});files.beginLine();
    assert.throws(()=>files.bitmapLimit(256),/unsupported/u);
    assert.throws(()=>files.graphicsTextCall(1,200,new Array(16).fill(0n),256),/invalid/u);
    assert.equal(b.entries.size,0);
  });
  await check('bitmap-limit: journal replay reuses replies, rejects earlier divergence and frees uploads',()=>{
    const host=new Machine({terminal}).host, files=new HostFiles({host});
    const payload=[1n,0n,0n,0n,1n,0n,0n,0n,0n,0n,0n,0n];
    files.beginLine();
    const id=files.graphicsTextCall(1,209,payload,96);
    assert.equal(host._graphics.bitmaps.reservedEntries,1);
    files.retryLine();
    assert.deepEqual(files.graphicsTextCall(1,209,payload,96),id);
    assert.equal(host._graphics.bitmaps.reservedEntries,1);
    files.retryLine();
    assert.throws(()=>files.graphicsTextCall(1,209,payload,97),/diverged/u);
    assert.equal(host._graphics.bitmaps.reservedEntries,0);
    files.beginLine();files.bitmapLimit(80);files.retryLine();
    assert.throws(()=>files.displaySize(),/diverged/u);
    files.beginLine();files.graphicsTextCall(1,209,payload,96);
    assert.throws(()=>{for(let i=0;i<300;i++)files.graphicsTextCall(1,200,[...payload,0n,0n,0n,0n],256);}, /capacity exhausted/u);
    assert.equal(host._graphics.bitmaps.reservedEntries,0,'capacity refusal unwinds the outstanding upload');
    assert.ok(host._graphics.bitmaps.entries.size > 0, 'prior completed allocations survive refusal');
    assert.equal(host._graphics.bitmaps.bytes,host._graphics.bitmaps.entries.size*4);
    host._graphics.bitmaps.reset();
    files.beginLine();let count=0;
    assert.throws(()=>{for(;count<300;count++)files.bitmapLimit(64);},/capacity exhausted/u);
    assert.ok(count>0 && count<256);
    assert.equal(host._graphics.bitmaps.entries.size,0);
  });
  for (const compiled of [false,true]) await check(`bitmap-limit: ${compiled?'compiled':'reference'} actual 64/65 and 255/256/257 allocations`,async()=>{
    const output=await typeLines([
      "(define images '())",
      '(define (add! n) (do ((i 0 (+ i 1))) ((= i n)) (set! images (cons (make-image 1 1) images))))',
      '(add! 32)','(add! 32)',
      "(guard (e (#t 'default-refused)) (add! 1) 'unexpected)",
      "(begin (hash-table-set! *env* 'bitmap-limit 256) (add! 1) (length images))",
      ...Array(5).fill('(add! 32)'), '(add! 30)', '(length images)', '(add! 1)', '(length images)',
      "(guard (e (#t 'full-refused)) (add! 1) 'unexpected)",
      ...Array(8).fill('(do ((i 0 (+ i 1))) ((= i 32)) (release-image! (car images)) (set! images (cdr images)))'),
      '(length images)',
    ],{compiled,lib:true,boot:true});
    assert.doesNotMatch(output,/error:|unexpected/u);
    assert.match(output,/default-refused[\s\S]*65\n[\s\S]*255\n[\s\S]*256\n[\s\S]*full-refused[\s\S]*0\n> $/u);
  });
  for (const compiled of [false,true]) await check(`bitmap-limit: ${compiled?'compiled':'reference'} symbol lookup, fallback, rebinding and directory startup`,async()=>{
    const output=await typeLines([
      '(bitmap-limit)', '(define original-env *env*)',
      "(hash-table-delete! *env* 'bitmap-limit)", '(hash-table-set! *env* "bitmap-limit" 80)',
      "(list (bitmap-limit) (hash-table-contains? *env* 'bitmap-limit))",
      "(map (lambda (n) (hash-table-set! *env* 'bitmap-limit n) (bitmap-limit)) '(0 -2 257 2.5 72.0 #f \"96\" 72 256))",
      '(set! *env* #f)', '(bitmap-limit)', '(set! *env* (make-hash-table eq?))',
      "(hash-table-set! *env* 'bitmap-limit 83)", '(run-file "/home/direct.lisp")', '(bitmap-limit)',
      '(run-file "/home")', '(bitmap-limit)', '(set! *env* original-env)', '(bitmap-limit)',
    ],{compiled,lib:true,boot:true,files:{'/home/init.lisp':"(hash-table-set! *env* 'bitmap-limit (if (main-module?) 121 93))",
      '/home/direct.lisp':'(bitmap-limit)'}});
    assert.doesNotMatch(output,/error:/u);
    assert.match(output,/93\n[\s\S]*\(64 #f\)[\s\S]*\(64 64 64 64 64 64 64 72 256\)[\s\S]*64\n[\s\S]*83\n[\s\S]*121\n[\s\S]*256\n> $/u);
  });
  for (const compiled of [false,true]) await check(`bitmap-limit: ${compiled?'compiled':'reference'} immediate setting, invalid fallback and outstanding images`,async()=>{
    const output=await typeLines([
      "(list (hash-table-ref *env* 'bitmap-limit) (bitmap-limit))",
      "(begin (hash-table-set! *env* 'bitmap-limit 256) (bitmap-limit))",
      '(define a (make-image 1 1))', '(define b (make-image 1 1))',
      "(begin (hash-table-set! *env* 'bitmap-limit 1) (guard (e (#t 'refused)) (make-image 1 1) 'unexpected))",
      '(list (bitmap-limit) (image-width a) (image-height b))',
      '(release-image! a) (release-image! b)',
      '(define c (make-image 1 1)) (release-image! c)',
      "(begin (hash-table-set! *env* 'bitmap-limit 257) (list (bitmap-limit) (hash-table-ref *env* 'bitmap-limit)))",
      "(begin (hash-table-set! *env* 'bitmap-limit 96) (wait-frame) (bitmap-limit))",
    ],{compiled,lib:true,boot:true});
    assert.doesNotMatch(output,/error:|unexpected/u);
    assert.match(output,/\(64 64\)[\s\S]*256[\s\S]*refused[\s\S]*\(1 1 1\)[\s\S]*\(64 257\)[\s\S]*96/u);
  });
}
