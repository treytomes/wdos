/** Streaming uses injected audio clocks, never the real OS sound device. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AUDIO_CONTROL as C, audioPacket } from '../src/fs/audio-protocol.js';
import { AudioProvider } from '../src/fs/providers/audio.js';
import { RecordingAudioBackend, PageAudio } from '../src/os/audio-backend.js';
import { STATUS } from '../src/fs/status.js';
import { check, group, report } from './paces-fixtures.mjs';
import { typeLines } from './cog-transcripts.mjs';
import { audioTestSession } from './audio-test-session.mjs';

function fixture() {
  const backend=new RecordingAudioBackend(),provider=new AudioProvider(()=>backend),fd=provider.open('/default',3);
  return {backend,provider,fd};
}
/** @param {ReturnType<typeof fixture>} f @param {number} [capacity] @param {number} [rate] */
function open(f,capacity=3200,rate=8000){
  const bytes=audioPacket(32),v=new DataView(bytes.buffer);
  v.setUint32(8,rate,true);v.setUint32(12,capacity,true);v.setFloat64(16,0.1,true);
  assert.equal(f.provider.control(f.fd,C.streamOpen,bytes),32);
  return v.getUint32(28,true);
}
/** @param {ReturnType<typeof fixture>} f @param {number} id @param {number} size */
function packet(f,id,size){
  const bytes=audioPacket(size),v=new DataView(bytes.buffer);
  v.setUint32(8,f.fd,true);v.setUint32(12,id,true);return bytes;
}
/** @param {ReturnType<typeof fixture>} f @param {number} id @param {number} [count] */
function write(f,id,count=1600){return f.provider.control(f.fd,C.streamWrite,packet(f,id,16+count*2));}
/** @param {ReturnType<typeof fixture>} f @param {number} id */
function status(f,id){
  const bytes=packet(f,id,40);assert.equal(f.provider.control(f.fd,C.streamState,bytes),40);
  const v=new DataView(bytes.buffer);return Array.from({length:6},(_,i)=>v.getUint32(16+i*4,true));
}
group('PCM streaming');
await check('bounded atomic backpressure, exact audio-clock sequencing, drain and charge release',()=>{
  const f=fixture(),id=open(f);
  assert.equal(f.backend.events.length,0);
  assert.equal(write(f,id),3216);assert.equal(write(f,id),3216);
  assert.equal(f.backend.events.length,0);assert.equal(status(f,id)[0],6);
  assert.equal(f.provider.control(f.fd,C.streamStart,packet(f,id,16)),0);
  const events=f.backend.events.filter(e=>e.kind==='stream-chunk');
  assert.equal(events[0]?.time,0.02);assert.equal(events[1]?.time,0.22);
  assert.equal(write(f,id),STATUS.busy);assert.deepEqual(status(f,id),[1,3200,0,0,0,2]);
  assert.equal(f.provider.control(f.fd,C.streamFinish,packet(f,id,16)),0);
  assert.equal(status(f,id)[0],5);
  f.backend.advance(0.3);assert.deepEqual(status(f,id),[5,1600,1600,0,1600,1]);
  f.backend.advance(0.3);assert.deepEqual(status(f,id),[2,0,3200,0,3200,0]);
  assert.equal(f.provider.charged,0);assert.equal(f.backend.streams.size,0);
  f.provider.dispose();
});
await check('starvation is silence, counts once per gap and resumes fresh scheduling without replay',()=>{
  const f=fixture(),id=open(f);write(f,id);f.provider.control(f.fd,C.streamStart,packet(f,id,16));
  f.backend.advance(1);assert.equal(status(f,id)[3],1);
  f.backend.advance(1);assert.equal(status(f,id)[3],1);
  write(f,id);assert.equal(f.backend.events.at(-1)?.time,2.02);
  f.backend.advance(1);assert.equal(status(f,id)[3],2);
  assert.equal(status(f,id)[4],3200);
  f.provider.dispose();assert.equal(f.provider.charged,0);
});
await check('64 native chunks bound tiny writes, invalid packets and wrong owner refuse before mutation',()=>{
  const f=fixture(),id=open(f);
  for(let i=0;i<64;i++)assert.equal(write(f,id,1),18);
  assert.equal(write(f,id,1),STATUS.busy);
  const bad=packet(f,id,18);bad[4]=1;
  assert.equal(f.provider.control(f.fd,C.streamWrite,bad),STATUS.invalid);
  const other=f.provider.open('/default',3);
  assert.equal(f.provider.control(other,C.streamWrite,packet(f,id,18)),STATUS.invalid);
  assert.equal(f.backend.events.length,0);
  assert.equal(f.provider.control(f.fd,C.streamStart,packet(f,id,16)),0);
  assert.equal(f.backend.events.length,64);
  f.provider.dispose();
});
await check('suspension cancels, stops old scheduled chunks and never restarts on recovery',()=>{
  const f=fixture(),id=open(f);write(f,id);f.provider.control(f.fd,C.streamStart,packet(f,id,16));f.backend.setState('suspended');
  assert.equal(status(f,id)[0],4);assert.equal(f.backend.voices.size,0);assert.equal(f.provider.charged,0);
  f.backend.setState('ready');assert.equal(write(f,id),STATUS.invalid);assert.equal(f.backend.voices.size,0);
  f.provider.dispose();
});
await check('ready-only open, bounds, shared voice/media budgets and owner cleanup',()=>{
  const f=fixture();f.backend.setState('blocked');
  const b=audioPacket(32),v=new DataView(b.buffer);
  v.setUint32(8,8000,true);v.setUint32(12,48000,true);v.setFloat64(16,0.1,true);
  assert.equal(f.provider.control(f.fd,C.streamOpen,b),STATUS.busy);assert.equal(f.provider.charged,0);
  f.backend.setState('ready');
  for(const capacity of [0,1919,48001]){v.setUint32(12,capacity,true);assert.equal(f.provider.control(f.fd,C.streamOpen,b),STATUS.invalid);}
  for(let i=0;i<8;i++)open(f,48000);
  v.setUint32(12,48000,true);assert.equal(f.provider.control(f.fd,C.streamOpen,b),STATUS.noSpace);
  assert.equal(f.provider.active(),8);f.provider.close(f.fd);assert.equal(f.provider.charged,0);
});
await check('backend/source refusal cleans provisional backing; read-only authority cannot open or append',()=>{
  const f=fixture(),read=f.provider.open('/default',1),b=audioPacket(32),v=new DataView(b.buffer);
  v.setUint32(8,8000,true);v.setUint32(12,1920,true);v.setFloat64(16,0.1,true);
  assert.equal(f.provider.control(read,C.streamOpen,b),STATUS.invalid);
  f.backend.stream=()=>{throw new Error('injected failure');};
  assert.equal(f.provider.control(f.fd,C.streamOpen,b),STATUS.invalid);
  assert.equal(f.provider.active(),0);assert.equal(f.provider.charged,0);
  f.provider.dispose();
  const good=fixture(),id=open(good);write(good,id);
  const stream=good.provider.voices.get(id)?.stream;assert.ok(stream);
  stream.options.schedule=()=>{throw new Error('injected source failure');};
  assert.equal(good.provider.control(good.fd,C.streamStart,packet(good,id,16)),STATUS.invalid);
  assert.equal(status(good,id)[0],4);assert.equal(good.provider.charged,0);
  assert.equal(good.backend.voices.size,0);good.provider.dispose();
});
await check('empty start refuses without cancelling priming; empty finish completes; media pressure preserves old streams',()=>{
  const f=fixture(),id=open(f);
  assert.equal(f.provider.control(f.fd,C.streamStart,packet(f,id,16)),STATUS.invalid);
  assert.equal(status(f,id)[0],6);
  assert.equal(f.provider.control(f.fd,C.streamFinish,packet(f,id,16)),0);
  assert.equal(status(f,id)[0],2);assert.equal(f.provider.charged,0);
  const next=open(f);
  const charge=f.provider.charged;f.provider.charged=16777216;
  const b=audioPacket(32),v=new DataView(b.buffer);
  v.setUint32(8,8000,true);v.setUint32(12,48000,true);v.setFloat64(16,0.1,true);
  assert.equal(f.provider.control(f.fd,C.streamOpen,b),STATUS.noSpace);assert.equal(status(f,next)[0],6);
  f.provider.charged=charge;f.provider.dispose();assert.equal(f.provider.charged,0);
});
await check('cleanup attempts every queued node even after a stop refusal',()=>{
  const f=fixture(),id=open(f);write(f,id);write(f,id);
  f.provider.control(f.fd,C.streamStart,packet(f,id,16));
  const stream=f.provider.voices.get(id)?.stream;assert.ok(stream);
  let attempts=0;
  for(const item of stream.queue){
    const node=item.node;assert.ok(node);
    const stop=node.stop;node.stop=()=>{attempts++;stop();throw new Error('injected stop refusal');};
  }
  f.provider.control(f.fd,C.stop,packet(f,id,16));
  assert.equal(attempts,2);assert.equal(stream.queue.length,0);
  assert.equal(f.backend.voices.size,0);assert.equal(f.provider.charged,0);f.provider.dispose();
});
for(const compiled of [false,true])await check(`${compiled?'compiled':'reference'} stream API validates chunks, reports backpressure and preserves unrelated finite playback`,async()=>{
  const backend=new RecordingAudioBackend();
  const output=await typeLines([
    '(define s (audio-open-stream 8000 1920 0.02))',
    '(list (audio-stream? s) (audio-stream-write! s (make-vector 1912 100)))',
    '(audio-stream-write! s (make-vector 9 1))',
    '(guard (e (#t (display "INVALID_OK"))) (audio-stream-write! s #(1 40000)))',
    '(audio-stream-start! s)',
    '(unless (cdr (assq \'streaming? (audio-capabilities))) (error "missing streaming capability"))',
    '(define v (audio-play-voice! (audio-clip #(1 2 3) 8000) 0.01))',
    '(audio-stream-stop! s)',
    '(audio-stream-stop! s)',
    '(audio-voice-state v)',
    '(audio-stream-status s)',
    '(audio-stop! v)',
  ],{compiled,boot:true,lib:true,audio:()=>backend});
  assert.doesNotMatch(output,/error:/u);assert.match(output,/#t #t/u);assert.match(output,/#f/u);
  assert.match(output,/INVALID_OK/u);assert.match(output,/playing/u);assert.match(output,/stopped/u);
  assert.equal(backend.events.filter(e=>e.kind==='stream-chunk').length,1);
  assert.equal(backend.voices.size,0);
});
await check('long-lived producer keeps queue/backing bounded across ten thousand chunks',()=>{
  const f=fixture(),id=open(f),charge=f.provider.charged;
  write(f,id,800);f.provider.control(f.fd,C.streamStart,packet(f,id,16));
  for(let i=0;i<10000;i++){
    f.backend.advance(0.1);
    assert.equal(write(f,id,800),1616);
    assert.equal(f.provider.charged,charge);
    assert.ok(f.backend.voices.size<=2);
    assert.ok((status(f,id)[5]??0)<=2);
  }
  f.provider.control(f.fd,C.streamFinish,packet(f,id,16));f.backend.advance(1);
  assert.equal(f.provider.charged,0);f.provider.dispose();
});
await check('native-like PageAudio schedules exact ends, handles delayed completion and shares master mixer',async()=>{
  /** @type {{at:number,stopped:number,disconnected:number,onended:(()=>void)|null}[]} */
  const sources=[];
  /** @type {{value:number,setValueAtTime:(v:number,t:number)=>void}[]} */
  const gains=[];
  class Context{
    state='running';sampleRate=48000;currentTime=0;destination={};
    addEventListener(){}resume(){return Promise.resolve();}
    createGain(){const gain={value:1,setValueAtTime(/** @type {number} */v){this.value=v;}};gains.push(gain);return {gain,connect(){},disconnect(){}};}
    createWaveShaper(){return {curve:null,oversample:'none',connect(){},disconnect(){}};}
    createBuffer(){return {copyToChannel(){}};}
    createBufferSource(){
      const source={at:0,stopped:0,disconnected:0,buffer:null,
        onended:/** @type {(()=>void)|null} */(null),connect(){},disconnect(){this.disconnected++;},
        start(/** @type {number} */at){this.at=at;},stop(){this.stopped++;}};
      sources.push(source);return source;
    }
  }
  const page=new PageAudio(/** @type {typeof AudioContext} */(/** @type {unknown} */(Context)));
  await page.enable();
  const backend=page.backend(),provider=new AudioProvider(()=>backend),fd=provider.open('/default',3);
  const f={backend:/** @type {RecordingAudioBackend} */(/** @type {unknown} */(backend)),provider,fd};
  const id=open(f);write(f,id);write(f,id);assert.equal(sources.length,0);
  provider.control(fd,C.streamStart,packet(f,id,16));
  assert.deepEqual(sources.map(s=>s.at),[0.02,0.22]);
  const master=audioPacket(16);new DataView(master.buffer).setFloat64(8,4,true);
  assert.equal(provider.control(fd,C.setMasterGain,master),16);assert.equal(gains[0]?.value,0.5);
  assert.ok(page.context);
  const context=/** @type {Context} */(/** @type {unknown} */(page.context));
  context.currentTime=0.3;assert.equal(status(f,id)[1],1600);
  assert.equal(sources[0]?.disconnected,1);
  provider.control(fd,C.streamFinish,packet(f,id,16));
  context.currentTime=0.5;sources[1]?.onended?.();
  assert.equal(status(f,id)[0],2);assert.equal(provider.charged,0);
  provider.dispose();
});
for(const compiled of [false,true])await check(`${compiled?'compiled':'reference'} pending frame replay never repeats accepted stream chunks`,async()=>{
  const backend=new RecordingAudioBackend();
  const output=await typeLines([
    '(let ((s (audio-open-stream 8000 3840 0))) (dynamic-wind (lambda () #f) (lambda () (audio-stream-write! s #(1 2 3)) (audio-stream-start! s) (wait-frame) (display "STREAM_REPLAY_OK")) (lambda () (audio-stream-stop! s))))',
  ],{compiled,boot:true,lib:true,audio:()=>backend});
  assert.doesNotMatch(output,/error:/u);assert.match(output,/STREAM_REPLAY_OK/u);
  assert.equal(backend.events.filter(e=>e.kind==='stream-chunk').length,1);
  assert.equal(backend.voices.size,0);
});
await check('compiled image save rejects live/stopped/container stream tokens before file effects',async()=>{
  const backend=new RecordingAudioBackend();
  const output=await typeLines([
    '(define s (audio-open-stream 8000 3840 0))',
    '(guard (e (#t (display "LIVE_REFUSED"))) (save "/home/stream-live.image"))',
    '(audio-stream-stop! s)',
    '(guard (e (#t (display "STOPPED_REFUSED"))) (save "/home/stream-stopped.image"))',
    '(define container (vector s))',
    '(set! s #f)',
    '(guard (e (#t (display "CONTAINER_REFUSED"))) (save "/home/stream-container.image"))',
    '(list (file-exists? "/home/stream-live.image") (file-exists? "/home/stream-stopped.image") (file-exists? "/home/stream-container.image"))',
    '(set! container #f)',
    '42',
    '(save "/home/stream-clean.image")',
  ],{compiled:true,boot:true,lib:true,audio:()=>backend});
  assert.doesNotMatch(output,/error:/u);
  for(const marker of ['LIVE_REFUSED','STOPPED_REFUSED','CONTAINER_REFUSED'])assert.match(output,new RegExp(marker,'u'));
  assert.match(output,/\(#f #f #f\)/u);assert.match(output,/saved \/home\/stream-clean.image/u);
});
for(const name of ['audio-stream','audio-stream-underrun'])await check(`compiled ${name} example is quiet on load and explicitly produces/drains bounded PCM`,async()=>{
  const backend=new RecordingAudioBackend(),original=AudioProvider.prototype.control;
  let maxChunks=0;
  AudioProvider.prototype.control=function(fd,request,bytes){
    if(request===C.streamWrite||request===C.streamState)backend.advance(0.016);
    const result=original.call(this,fd,request,bytes);
    for(const voice of this.voices.values())maxChunks=Math.max(maxChunks,voice.stream?.queue.length??0);
    return result;
  };
  const file=`/home/${name}.lisp`,source=readFileSync(new URL(`../docs/examples/${name}.lisp`,import.meta.url),'utf8');
  let output;
  try{
    output=await typeLines([
      `(load "${file}")`,'(unless (= (cdr (assq \'active-voices (audio-capabilities))) 0) (error "load played"))',
      `(run-file "${file}")`, '42','(save "/home/example.image")',
    ],{compiled:true,boot:true,lib:true,audio:()=>backend,files:{[file]:source}});
  }finally{AudioProvider.prototype.control=original;}
  assert.doesNotMatch(output,/error:/u);
  assert.match(output,/state . completed/u);assert.match(output,/saved \/home\/example.image/u);
  assert.match(output,name==='audio-stream'?/played-samples . 48000/u:/underruns . 1/u);
  assert.ok(maxChunks<=8);assert.equal(backend.voices.size,0);assert.equal(backend.streams.size,0);
});
await check('compiled refused restore preserves stream, accepted restore cancels it and permits a fresh stream',async()=>{
  const backend=new RecordingAudioBackend();
  const output=await typeLines([
    '(save "/home/baseline.image")',
    '(define s (audio-open-stream 8000 3840 0))',
    '(audio-stream-write! s #(1 2 3))','(audio-stream-start! s)',
    '(guard (e (#t (display "RESTORE_REFUSED"))) (restore "/home/missing.image"))',
    '(unless (eq? (cdr (assq \'state (audio-stream-status s))) \'playing) (error "refusal cancelled"))',
    '(restore "/home/baseline.image")',
    '(unless (= (cdr (assq \'active-voices (audio-capabilities))) 0) (error "restore retained stream"))',
    '(let ((s (audio-open-stream 8000 3840 0))) (audio-stream-stop! s))',
    '(display "RESTORE_STREAM_OK")',
  ],{compiled:true,boot:true,lib:true,audio:()=>backend});
  assert.doesNotMatch(output,/error:/u);assert.match(output,/RESTORE_REFUSED/u);assert.match(output,/RESTORE_STREAM_OK/u);
  assert.equal(backend.voices.size,0);
});
for(const restart of ['abort','continue'])await check(`compiled debugger ${restart} cleans only owned stream without replay`,async()=>{
  const backend=new RecordingAudioBackend(),p=audioTestSession({audio:()=>backend});
  try{
    await p.until(p.idle);
    await p.type('(define old (audio-play-voice! (audio-clip (make-vector 8000 1) 8000) 0))');
    const earlier=[...backend.voices][0];assert.ok(earlier);
    await p.type('(let ((s (audio-open-stream 8000 3840 0))) (dynamic-wind (lambda () #f) (lambda () (audio-stream-write! s #(1 2 3)) (audio-stream-start! s) (wait-frame) (newline) (display "STREAM_DONE") (newline)) (lambda () (audio-stream-stop! s))))',false);
    await p.until(()=>p.machine.host.waitingForFrame,false);
    assert.equal(p.machine.interrupt(),true);
    await p.until(()=>p.text.inputActive&&p.output().includes('restarts:'));
    await p.type(restart);
    assert.equal(backend.events.filter(e=>e.kind==='stream-chunk').length,1);
    assert.equal(backend.voices.size,1);assert.ok(backend.voices.has(earlier));
    assert.equal(/(?:^|\n)STREAM_DONE(?:\n|$)/u.test(p.output()),restart==='continue');
    await p.type('(audio-stop! old)');
  }finally{p.close();}
});
await report();
