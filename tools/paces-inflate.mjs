/** Independent native codec and geometric byte-storage regression gates. */
import assert from 'node:assert/strict';
import { crc32, deflateRawSync, constants } from 'node:zlib';
import { Inflate } from '../src/fs/inflate.js';
import { InflateProvider } from '../src/fs/providers/inflate.js';
import { MemoryProvider } from '../src/fs/providers/memory.js';
import { HostProvider } from '../src/fs/providers/host.js';
import { createRoot } from '../src/fs/root.js';
import { OPEN, STATUS } from '../src/fs/status.js';
import { typeLines } from './cog-transcripts.mjs';
import { check, group, report } from './paces-fixtures.mjs';
group('native extraction');
/** @param {Uint8Array} compressed @param {Uint8Array} expected @param {number} chunk @param {number} [method] */
function decode(compressed,expected,chunk,method=8) {
  const decoder=new Inflate({compressed:compressed.length,expected:expected.length,crc:crc32(expected),limit:expected.length,method});
  /** @type {Uint8Array[]} */ const output=[];
  for (let at=0; at<compressed.length; at+=chunk) {
    decoder.write(compressed.subarray(at,at+chunk));
    for (;;) { const bytes=decoder.pull(); if (!bytes) break; output.push(bytes); }
  }
  for (;;) { const bytes=decoder.pull(); if (!bytes) break; output.push(bytes); }
  assert.equal(decoder.done,true);
  assert.deepEqual(Buffer.concat(output),Buffer.from(expected));
  for (const bytes of output) assert.ok(bytes.length<=4096);
  return output;
}
await check('stored, fixed and dynamic blocks, all octets, empty and overlapping 32KiB history', () => {
  for (const size of [0,1,55,4096,9000,1000000]) {
    const bytes=Uint8Array.from({length:size},(_,i)=>i%256);
    for (const strategy of [constants.Z_DEFAULT_STRATEGY,constants.Z_FIXED]) {
      const compressed=deflateRawSync(bytes,{strategy});
      for (const chunk of [1,7,4096,65536]) decode(compressed,bytes,chunk);
    }
    decode(bytes,bytes,4096,0);
  }
  const bytes=new Uint8Array(1000000).fill(97);
  decode(deflateRawSync(bytes),bytes,7);
  let seed=1;
  const random=Uint8Array.from({length:32768},()=>{
    seed=(seed*16807)%2147483647;return seed&255;
  });
  const distant=new Uint8Array(140000);
  for(let at=0;at<distant.length;at+=random.length)distant.set(random.subarray(0,Math.min(random.length,distant.length-at)),at);
  for(const level of [0,1,9])
    for(const chunk of [7,65536])decode(deflateRawSync(distant,{level}),distant,chunk);
});
await check('malformed stream, CRC, exact input consumption and output bounds', () => {
  const plain=Buffer.from('hello'), compressed=deflateRawSync(plain);
  for (const [data,size,crc,message] of /** @type {Array<[Uint8Array,number,number,string]>} */ ([
    [compressed.subarray(0,compressed.length-1),plain.length,crc32(plain),'truncated'],
    [Buffer.concat([compressed,Buffer.from([0])]),plain.length,crc32(plain),'excess bytes'],
    [compressed,plain.length,0,'CRC-32'],
    [compressed,plain.length-1,crc32(plain),'expanded size exceeds'],
    [compressed,plain.length+1,crc32(plain),'expanded size mismatch'],
    [Uint8Array.of(7),0,0,'reserved DEFLATE block'],
    [Uint8Array.of(1,1,0,0,0),0,0,'stored DEFLATE length'],
  ])) {
    const decoder=new Inflate({compressed:data.length,expected:size,crc,limit:size,method:8});
    assert.throws(()=>{decoder.write(data); while(decoder.pull()) {}},new RegExp(message));
  }
  assert.throws(()=>new Inflate({compressed:1,expected:2,crc:0,limit:1,method:8}),/output limit/u);
});
await check('owned output chunks retain bytes; input is copied and cannot queue unboundedly', () => {
  const plain=Uint8Array.from({length:9000},(_,i)=>Math.floor(i/4096));
  const chunks=decode(deflateRawSync(plain),plain,7);
  assert.deepEqual(chunks.map(x=>x.length),[4096,4096,808]);
  assert.deepEqual(chunks.map(x=>x[0]),[0,1,2]);
  assert.notEqual(chunks[0]?.buffer,chunks[1]?.buffer);
  const compressed=deflateRawSync(plain), decoder=new Inflate({compressed:compressed.length,expected:plain.length,crc:crc32(plain),limit:plain.length,method:8});
  decoder.write(compressed); compressed.fill(0);
  assert.throws(()=>decoder.write(Uint8Array.of(1)),/excess/u);
  const output=[]; for(;;){const bytes=decoder.pull();if(!bytes)break;output.push(bytes);}
  assert.deepEqual(Buffer.concat(output),Buffer.from(plain));
});
/** @param {Uint8Array} compressed @param {Uint8Array} plain */
function config(compressed,plain) {
  const bytes=new Uint8Array(20), view=new DataView(bytes.buffer);
  [8,compressed.length,plain.length,crc32(plain),plain.length].forEach((n,i)=>view.setUint32(i*4,n,true));
  return bytes;
}
await check('provider config atomicity, failure latch, caps, short reads and teardown', () => {
  const device=new InflateProvider(), clone=device.open('/clone',OPEN.read), id=new Uint8Array(32);
  assert.equal(device.read(clone,id),1);
  const ctl=device.open('/1/config',OPEN.write);
  assert.equal(device.write(ctl,new Uint8Array(19)),STATUS.invalid);
  const plain=Buffer.from('abc'), compressed=deflateRawSync(plain);
  assert.equal(device.write(ctl,config(compressed,plain)),20);
  assert.equal(device.write(ctl,config(compressed,plain)),STATUS.invalid);
  const data=device.open('/1/data',OPEN.write), out=device.open('/1/output',OPEN.read);
  assert.equal(device.open('/1/data',OPEN.write),STATUS.invalid);
  assert.equal(device.write(data,new Uint8Array(65537)),STATUS.noSpace);
  assert.equal(device.write(data,compressed),compressed.length);
  const byte=new Uint8Array(1), got=[];
  for (;;) { const n=device.read(out,byte); if(!n)break; assert.equal(n,1);got.push(byte[0]); }
  assert.deepEqual(got,[97,98,99]);
  const status=device.open('/1/status',OPEN.read), buffer=new Uint8Array(32);
  assert.equal(device.read(status,buffer),4);
  assert.equal(new TextDecoder().decode(buffer.subarray(0,4)),'done');
  for(const fd of [clone,ctl,data,out,status])device.close(fd);
  assert.equal(device.openSessions,0);assert.equal(device.openHandles,0);
  const handles=[];for(let i=0;i<16;i++)handles.push(device.open('/clone',1));
  assert.equal(device.open('/clone',1),STATUS.noSpace);
  for(const fd of handles)device.close(fd);
  assert.equal(device.open('/1/output',1),STATUS.notFound);
});
await check('decode refusal latches, preserves diagnostic and never becomes successful EOF', () => {
  const device=new InflateProvider(), clone=device.open('/clone',1), ctl=device.open('/1/config',2);
  const plain=Buffer.from('abc'), compressed=deflateRawSync(plain), packet=config(compressed,plain);
  new DataView(packet.buffer).setUint32(12,0,true);
  assert.equal(device.write(ctl,packet),20);
  const data=device.open('/1/data',2), output=device.open('/1/output',1), buffer=new Uint8Array(4096);
  assert.equal(device.write(data,compressed),compressed.length);
  assert.equal(device.read(output,buffer),STATUS.invalid);
  assert.equal(device.read(output,buffer),STATUS.invalid);
  assert.equal(device.write(data,new Uint8Array()),STATUS.invalid);
  const error=device.open('/1/error',1), n=device.read(error,buffer);
  assert.match(new TextDecoder().decode(buffer.subarray(0,n)),/CRC-32/u);
  const status=device.open('/1/status',1);
  assert.equal(device.read(status,buffer),6);
  assert.equal(new TextDecoder().decode(buffer.subarray(0,6)),'failed');
  for(const fd of [clone,ctl,data,output,error,status])device.close(fd);
  assert.equal(device.openSessions,0);
});
await check('Host isolation and absent-device fallback wiring', async () => {
  const root=createRoot(), first=root.userView(), second=root.userView();
  assert.ok(await first.open('/dev/inflate/clone',1)>=0);
  assert.equal(await second.open('/dev/inflate/1/status',1),STATUS.notFound);
  first.closeAll();
  assert.equal(await first.open('/dev/inflate/1/status',1),STATUS.notFound);
  assert.equal(await createRoot({inflate:false}).open('/dev/inflate/clone',1),STATUS.notFound);
});
await check('geometric storage keeps logical EOF, zero gaps, shared readers and truncate', () => {
  const fs=new MemoryProvider(), writer=fs.open('/data',14), reader=fs.open('/data',1);
  let allocations=0, previous;
  for(let i=0;i<1025;i++){
    assert.equal(fs.write(writer,Uint8Array.of(i%256)),1);
    const node=fs.root.children.get('data'); assert.equal(node?.kind,'file');
    if(node?.kind!=='file')throw new Error('missing file');
    assert.equal(node.data.length,i+1);
    if(node.data.buffer!==previous){allocations++;previous=node.data.buffer;}
  }
  assert.ok(allocations<5);
  assert.equal(fs.seek(reader,0,2),1025);
  fs.seek(writer,1030,0);fs.write(writer,Uint8Array.of(99));
  fs.seek(reader,1025,0);const gap=new Uint8Array(20);assert.equal(fs.read(reader,gap),6);
  assert.deepEqual(Array.from(gap.subarray(0,6)),[0,0,0,0,0,99]);
  const truncate=fs.open('/data',10);
  assert.equal(fs.read(reader,gap),0);
  assert.equal(fs.seek(reader,0,2),0);
  fs.write(truncate,Uint8Array.of(4));fs.seek(reader,0,0);
  assert.equal(fs.read(reader,gap),1);assert.equal(gap[0],4);
  for(const fd of [writer,reader,truncate])fs.close(fd);
});
await check('Host bridge commits only logical bytes and preserves partial overwrite/gaps', async () => {
  /** @type {Uint8Array|null} */ let committed=null;
  const fs=new HostProvider({async stat(path){if(path==='')return {kind:'dir'};throw new Error('not found');},
    async read(){return new Uint8Array();},async write(path,bytes){committed=bytes.slice();},
    async list(){return [];},async mkdir(){},async remove(){}});
  const fd=await fs.open('/data',14);
  for(let i=0;i<100;i++)assert.equal(fs.write(fd,Uint8Array.of(i)),1);
  assert.equal(fs.seek(fd,0,2),100);fs.seek(fd,105,0);fs.write(fd,Uint8Array.of(99));
  await fs.close(fd);
  assert.equal(/** @type {Uint8Array|null} */ (committed)?.length,106);
  assert.deepEqual(Array.from(/** @type {Uint8Array} */ (/** @type {unknown} */ (committed)).subarray(100)),[0,0,0,0,0,99]);
});
for(const compiled of [false,true])await check(`${compiled?'compiled':'reference'} binary feed/drain boundaries are not final EOF`, async()=>{
  const plain=Buffer.from('abc'), compressed=deflateRawSync(plain), packet=config(compressed,plain);
  const text=await typeLines([
    `(call-with-binary-input-file "/dev/inflate/clone" (lambda (clone)
      (read-u8 clone)
      (call-with-binary-output-file "/dev/inflate/1/config" (lambda (out) (write-bytevector (bytevector ${Array.from(packet).join(' ')}) out)))
      (call-with-binary-output-file "/dev/inflate/1/data" (lambda (data)
        (call-with-binary-input-file "/dev/inflate/1/output" (lambda (out)
          (write-bytevector (bytevector ${compressed[0]}) data)
          (unless (eof-object? (read-bytevector 4096 out)) (error "premature output"))
          (write-bytevector (bytevector ${Array.from(compressed.subarray(1)).join(' ')}) data)
          (let ((bytes (read-bytevector 4096 out))) (display (list (bytevector-length bytes) (bytevector-u8-ref bytes 0))))
          (unless (eof-object? (read-bytevector 4096 out)) (error "excess output"))
          (display (call-with-input-file "/dev/inflate/1/status" (lambda (in) (read-string 32 in))))))))))`,
    '(directory-list "/dev/inflate")',
  ],{compiled,lib:true});
  assert.ok(!text.includes('error:'),text);
  assert.ok(text.includes('(3 97)done'),text);
  assert.ok(text.includes('("clone")'),text);
});
report();
