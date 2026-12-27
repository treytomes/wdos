/** Finite audio acceptance: recording is not evidence of speakers/autoplay. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AUDIO_CONTROL as C, AUDIO_LIMIT as L, audioEnvelope, audioPacket, decodeAudioPCM } from '../src/fs/audio-protocol.js';
import { AudioProvider } from '../src/fs/providers/audio.js';
import { PageAudio, RecordingAudioBackend } from '../src/os/audio-backend.js';
import { connectAudioSleep, nativeAudioSleep, validSleepSnapshot } from '../src/os/audio-sleep.js';
import { createRoot } from '../src/fs/root.js';
import { Host } from '../src/os/host.js';
import { Memory } from '../src/os/memory.js';
import { HostFiles } from '../src/cog/system.js';
import { SYSCALL } from '../src/os/abi.js';
import { encodeFiles, FILE_KIND } from '../src/os/image-files.js';
import { MemoryProvider } from '../src/fs/providers/memory.js';
import { STATUS } from '../src/fs/status.js';
import { check, group, report } from './paces-fixtures.mjs';
import { typeLines } from './cog-transcripts.mjs';
import { audioTestSession } from './audio-test-session.mjs';

/** @param {AudioProvider} p provider @param {number} fd owner @param {number} count samples @param {number} rate rate */
function upload(p,fd,count=4,rate=8000) {
  assert.equal(p.control(fd,C.begin,audioEnvelope(rate,count)),0);
  const bytes = new Uint8Array(count*2);
  const view = new DataView(bytes.buffer);
  for (let i=0;i<count;i++) view.setInt16(i*2,32767,true);
  for(let at=0;at<bytes.length;at+=3840) assert.equal(p.write(fd,bytes.subarray(at,at+3840)),Math.min(3840,bytes.length-at));
  const reply = audioPacket(16);
  assert.equal(p.control(fd,C.commit,reply),16);
  return new DataView(reply.buffer).getUint32(8,true);
}
/** @param {AudioProvider} p provider @param {number} fd owner @param {number} generation clip @param {number} gain gain */
function start(p,fd,generation,gain=0.1) {
  const bytes=audioPacket(32),v=new DataView(bytes.buffer);
  v.setUint32(8,generation,true);v.setFloat64(16,gain,true);
  const status=p.control(fd,C.start,bytes);
  return {status,id:v.getUint32(24,true)};
}
/** @param {AudioProvider} p provider @param {number} fd owner @param {number} voice voice @param {number} request request @param {number} length packet */
function voicePacket(p,fd,voice,request,length) {
  const bytes=audioPacket(length),v=new DataView(bytes.buffer);
  v.setUint32(8,fd,true);v.setUint32(12,voice,true);
  return {bytes,v,status:p.control(fd,request,bytes)};
}
/** @param {Host} host actual compiled/ABI Host */
function ownedAudioProviders(host){
  const providers=new Set();
  for(const fd of host._fds.values()){
    const provider=host._vfs?._handles.get(fd.handle)?.mount.provider;
    if(provider instanceof AudioProvider)providers.add(provider);
  }
  return [...providers];
}

group('finite audio provider');
await check('master volume preflights0..16, applies before clamp to all voices, and never starts/stops them',()=>{
  const backend=new RecordingAudioBackend(),p=new AudioProvider(()=>backend),fd=p.open('/default',3),reader=p.open('/default',1);
  const get=()=>{const b=audioPacket(16);assert.equal(p.control(reader,C.masterGain,b),16);return new DataView(b.buffer).getFloat64(8,true);};
  const set=(/** @type {number} */gain)=>{const b=audioPacket(16);new DataView(b.buffer).setFloat64(8,gain,true);return p.control(fd,C.setMasterGain,b);};
  assert.equal(get(),2);assert.equal(set(4),16);assert.equal(get(),4);
  assert.equal(backend.voices.size,0);
  const g=upload(p,fd);start(p,fd,g,0.1);assert.ok(Math.abs(backend.mix(0)-4*32767/32768*0.1)<1e-6);
  assert.equal(set(0),16);assert.equal(backend.mix(0),0);assert.equal(p.active(),1);
  assert.equal(set(16),16);assert.equal(backend.mix(0),1);
  for(const value of [-1,17,NaN,Infinity])assert.equal(set(value),STATUS.invalid);
  assert.equal(get(),16);
  const denied=audioPacket(16);new DataView(denied.buffer).setFloat64(8,2,true);
  assert.equal(p.control(reader,C.setMasterGain,denied),STATUS.invalid);assert.equal(get(),16);
  assert.equal(backend.events.filter(e=>e.kind==='start').length,1);
  assert.equal(backend.events.filter(e=>e.kind==='stop').length,0);
  p.dispose();
});
await check('master volume attenuation precedes saturation and preserves per-voice gains',()=>{
  const backend=new RecordingAudioBackend(),p=new AudioProvider(()=>backend),fd=p.open('/default',3),g=upload(p,fd);
  for(let i=0;i<3;i++)start(p,fd,g,0.5);
  const set=audioPacket(16);new DataView(set.buffer).setFloat64(8,0.5,true);
  assert.equal(p.control(fd,C.setMasterGain,set),16);
  assert.ok(Math.abs(backend.mix(0)-3*32767/32768*0.5*0.5)<1e-6);
  assert.ok([...backend.voices].every(v=>v.gain===0.5));p.dispose();
});
await check('master volume getter never creates a writer to escape a full reader table',()=>{
  const vfs=createRoot({audio:()=>new RecordingAudioBackend()});
  const host=new Host({memory:new Memory({pages:16}),terminal:{print(){},clear(){}},vfs});
  const view=host._vfs;assert.ok(view);
  for(let i=0;i<8;i++)assert.ok(Number(view.open('/dev/snd/default',1))>=0);
  const files=new HostFiles({host});files.beginLine();
  assert.equal(files.audioControl(C.masterGain,audioPacket(16)),STATUS.noSpace);
  assert.equal([...host._fds.keys()].filter(fd=>host.fdDeviceIdentity(fd)==='audio').length,0);
  files.beginLine();
  const packet=audioPacket(16);new DataView(packet.buffer).setFloat64(8,2,true);
  assert.ok(files.audioControl(C.setMasterGain,packet,true) instanceof Uint8Array);
  files.beginLine();
  const reply=files.audioControl(C.masterGain,audioPacket(16));assert.ok(reply instanceof Uint8Array);
  assert.equal(new DataView(reply.buffer).getFloat64(8,true),2);
  assert.equal([...host._fds.keys()].filter(fd=>host.fdDeviceIdentity(fd)==='audio').length,1);
  host.closeFiles();
});
await check('page master volume works before activation, updates the existing mixer, and survives mixer disposal',async()=>{
  let constructions=0,starts=0;
  /** @type {Array<{gain:{value:number,setValueAtTime:(v:number,t:number)=>void},connect:()=>void,disconnect:()=>void}>} */
  const gains=[];
  class Context{
    state='running';sampleRate=48000;currentTime=0;destination={};
    constructor(){constructions++;}
    addEventListener(){}resume(){return Promise.resolve();}
    createGain(){const n={gain:{value:1,setValueAtTime(/** @type {number} */v,/** @type {number} */t){this.value=v;}},connect(){},disconnect(){}};gains.push(n);return n;}
    createWaveShaper(){return {curve:null,oversample:'none',connect(){},disconnect(){}};}
    createBuffer(){return {copyToChannel(){}};}
    createBufferSource(){return {buffer:null,onended:null,connect(){},disconnect(){},start(){starts++;},stop(){}};}
  }
  const page=new PageAudio(/** @type {typeof AudioContext} */(/** @type {unknown} */(Context))),backend=page.backend();
  assert.ok(backend.setMasterGain);backend.setMasterGain(4);
  assert.equal(constructions+starts+gains.length,0);assert.equal(page.state(),'blocked');
  await page.enable();
  const clip=backend.decode(new Uint8Array(8),8000),voice=backend.start(clip,0.1,()=>{});
  assert.equal(gains[0]?.gain.value,0.5);assert.equal(gains[1]?.gain.value,0.1);
  backend.setMasterGain(2);assert.equal(gains[0]?.gain.value,0.25);assert.equal(starts,1);
  voice.stop();backend.close();
  const next=backend.start(clip,0.1,()=>{});assert.equal(gains[2]?.gain.value,0.25);
  next.stop();backend.close();
  const fresh=page.backend(),freshVoice=fresh.start(clip,0.1,()=>{});
  assert.equal(gains[4]?.gain.value,0.25,'fresh Host defaults to double unity before clamp');
  assert.equal(gains[5]?.gain.value,0.1,'per-voice gain is unchanged');
  freshVoice.stop();fresh.close();
});
await check('default master volume doubles finite and streamed samples without changing their voice gain',()=>{
  const backend=new RecordingAudioBackend(),p=new AudioProvider(()=>backend),fd=p.open('/default',3),g=upload(p,fd);
  assert.equal(p.masterGain,2);assert.equal(backend.masterGain,2);
  const voice=start(p,fd,g,0.1).id,boosted=backend.mix(0);
  assert.ok(Math.abs(boosted-2*32767/32768*0.1)<1e-6);
  const unity=audioPacket(16);new DataView(unity.buffer).setFloat64(8,1,true);
  assert.equal(p.control(fd,C.setMasterGain,unity),16);assert.equal(backend.mix(0)*2,boosted);
  assert.equal([...backend.voices][0]?.gain,0.1);voicePacket(p,fd,voice,C.stop,16);p.dispose();
  const streamed=new RecordingAudioBackend(),stream=streamed.stream(8000,1920,0.1,()=>{});
  assert.equal(stream.write(new Uint8Array([0,64,0,64])),true);stream.start();
  assert.equal(streamed.mix(0),0.1,'half-scale PCM at0.1 voice gain and2 master gain');
  streamed.setMasterGain(1);assert.equal(streamed.mix(0),0.05);stream.stop();streamed.close();
});
for(const compiled of [false,true])await check(`${compiled?'compiled':'reference'} master volume is Lisp-configurable, quiet and replay-safe`,async()=>{
  const backend=new RecordingAudioBackend();
  const output=await typeLines([
    '(unless (= (audio-master-volume) 2) (error "initial master volume"))',
    '42','(set-audio-master-volume! 4)','(list _ (audio-master-volume))',
    '(begin (set-audio-master-volume! 2) (wait-frame))',
    '(unless (= (audio-master-volume) 2) (error "master volume"))',
    '(guard (e (#t (display "MASTER_REFUSED"))) (set-audio-master-volume! +inf.0))',
  ],{compiled,boot:true,lib:true,audio:()=>backend});
  assert.match(output,/\(42 4(?:\.0)?\)/u);assert.match(output,/MASTER_REFUSED/u);
  assert.doesNotMatch(output,/error:/u);
  assert.deepEqual(backend.events.filter(e=>e.kind==='master-gain').map(e=>e.gain),[4,2]);
  assert.equal(backend.events.filter(e=>e.kind==='start').length,0);
});
for(const compiled of [false,true])await check(`${compiled?'compiled':'reference'} master volume example loads quietly and changes gain only on run-file`,async()=>{
  const backend=new RecordingAudioBackend();
  const output=await typeLines([
    '(load "/home/master-volume.lisp")',
    '(unless (= (audio-master-volume) 2) (error "example load changed gain"))',
    '(run-file "/home/master-volume.lisp")',
    '(unless (= (audio-master-volume) 4) (error "example run gain"))',
    '(display "MASTER_EXAMPLE_OK")',
  ],{compiled,boot:true,lib:true,audio:()=>backend,
     files:{'/home/master-volume.lisp':readFileSync(new URL('../docs/examples/audio-master-volume.lisp',import.meta.url),'utf8')}});
  assert.doesNotMatch(output,/error:/u);assert.match(output,/MASTER_EXAMPLE_OK/u);
  assert.deepEqual(backend.events.filter(e=>e.kind==='master-gain').map(e=>e.gain),[4]);
  assert.equal(backend.events.filter(e=>e.kind==='start').length,0);
});
await check('signed16 endpoints decode exactly, chunk/envelope limits and whole writes',()=>{
  assert.deepEqual([...decodeAudioPCM(new Uint8Array([0,128,255,127,0,0]))],[-1,32767/32768,0]);
  const backend=new RecordingAudioBackend(),p=new AudioProvider(()=>backend),fd=p.open('/default',3);
  for(const [rate,count] of /** @type {[number,number][]} */ ([[7999,1],[48001,1],[8000,L.frames+1],[48000,L.frames+1],[8000,0]])) {
    assert.equal(p.control(fd,C.begin,audioEnvelope(rate,count)),STATUS.invalid);
    assert.equal(p.charged,0);
  }
  for(const index of [4,6,12,14,20,24,28]) {
    const bytes=audioEnvelope(8000,4);bytes[index]=255;
    assert.equal(p.control(fd,C.begin,bytes),STATUS.invalid);
  }
  const trailing=new Uint8Array(33);trailing.set(audioEnvelope(8000,4));
  assert.equal(p.control(fd,C.begin,trailing),STATUS.invalid);
  assert.equal(p.control(fd,C.begin,audioEnvelope(8000,4)),0);
  assert.equal(p.write(fd,new Uint8Array(3)),STATUS.invalid);
  assert.equal(p.write(fd,new Uint8Array(10)),STATUS.invalid);
  assert.equal(p.handles.get(fd)?.staging?.at,0);
  assert.equal(p.control(fd,C.commit,audioPacket(16)),STATUS.invalid);
  assert.equal(backend.events.length,0);
  assert.equal(p.write(fd,new Uint8Array(8)),8);
  assert.equal(p.control(fd,C.commit,audioPacket(16)),16);
  p.dispose();assert.equal(p.charged,0);
});
await check('legacy five-second PCM still uses 125 raw writes, never UTF8 or an audible upload prefix',()=>{
  const backend=new RecordingAudioBackend(),p=new AudioProvider(()=>backend),fd=p.open('/default',3);
  let writes=0;
  const original=p.write.bind(p);
  p.write=(owner,bytes)=>{writes++;return original(owner,bytes);};
  upload(p,fd,240000,48000);
  assert.equal(writes,125);assert.equal(backend.events.length,0);
  p.dispose();assert.equal(p.charged,0);
});
await check('long-form finite audio sample cap derives from unchanged media budget and capabilities',()=>{
  assert.equal(L.frames,1179647);
  assert.ok(14*L.frames+L.mixer<=L.media);
  assert.ok(14*(L.frames+1)+L.mixer>L.media);
  const backend=new RecordingAudioBackend(),p=new AudioProvider(()=>backend),fd=p.open('/default',3);
  const caps=audioPacket(128);assert.equal(p.control(fd,C.capabilities,caps),128);
  const v=new DataView(caps.buffer);
  assert.equal(v.getUint32(28,true),Math.floor(1000*L.frames/8000));
  assert.equal(v.getUint32(32,true),L.frames);assert.equal(v.getUint32(36,true),L.bytes);
  for(const rate of [8000,48000]){
    assert.equal(p.control(fd,C.begin,audioEnvelope(rate,L.frames)),0);
    assert.equal(p.charged,L.bytes);
    assert.equal(p.control(fd,C.abort,audioPacket(8)),0);assert.equal(p.charged,0);
  }
  p.dispose();
});
await check('long-form maximum finite audio commits, starts and completes under existing media accounting',()=>{
  const backend=new RecordingAudioBackend(),p=new AudioProvider(()=>backend),fd=p.open('/default',3);
  let writes=0;const write=p.write.bind(p);
  p.write=(owner,bytes)=>{writes++;return write(owner,bytes);};
  const gen=upload(p,fd,L.frames,48000);
  assert.equal(writes,Math.ceil(L.bytes/L.write));
  assert.equal(backend.events.length,0);assert.equal(p.charged,10*L.frames);
  const voice=start(p,fd,gen);assert.equal(voice.status,32);
  assert.ok(p.charged<=L.media);
  backend.advance(6);assert.equal(p.active(),1,'no five-second completion cutoff');
  backend.advance(L.frames/48000);assert.equal(p.active(),0);
  assert.equal(voicePacket(p,fd,voice.id,C.voiceState,24).v.getUint32(16,true),2);
  p.dispose();assert.equal(p.charged,0);
});
await check('long-form finite audio stop, suspension and close preserve other owners and release charges',()=>{
  for(const action of ['stop','suspend','close']){
    const backend=new RecordingAudioBackend(),p=new AudioProvider(()=>backend);
    const fd=p.open('/default',3),other=p.open('/default',3);
    const id=start(p,fd,upload(p,fd,48000*6,48000)).id;
    start(p,other,upload(p,other,8000*10,8000));
    const late=[...backend.voices][0]?.ended;
    if(action==='stop')assert.equal(voicePacket(p,fd,id,C.stop,16).status,0);
    if(action==='close')assert.equal(p.close(fd),0);
    if(action==='suspend'){backend.setState('suspended');backend.setState('ready');}
    assert.equal(p.active(),action==='suspend'?0:1);
    late?.();assert.equal(p.active(),action==='suspend'?0:1);
    p.dispose();assert.equal(p.charged,0);assert.equal(backend.voices.size,0);
  }
});
await check('eight owners/readers/voices; ninth refuses without stealing; close isolates owners',()=>{
  const backend=new RecordingAudioBackend(),p=new AudioProvider(()=>backend);
  const owners=Array.from({length:8},()=>p.open('/default',3));
  assert.equal(p.open('/default',3),STATUS.noSpace);
  for(let i=0;i<8;i++) assert.ok(p.open('/',1)>0);
  assert.equal(p.open('/default',1),STATUS.noSpace);
  for(const fd of owners) assert.equal(start(p,fd,upload(p,fd)).status,32);
  assert.equal(p.active(),8);
  assert.equal(start(p,owners[0]??0,p.handles.get(owners[0]??0)?.clip?.generation??0).status,STATUS.noSpace);
  assert.equal(backend.events.filter(e=>e.kind==='start').length,8);
  p.close(owners[0]??0);assert.equal(p.active(),7);
  p.dispose();assert.equal(p.active(),0);assert.equal(p.charged,0);
});
await check('failed replacement/START preserve committed data and old voices; media reserve before decode',()=>{
  const backend=new RecordingAudioBackend(),p=new AudioProvider(()=>backend),fd=p.open('/default',3);
  const gen=upload(p,fd),voice=start(p,fd,gen).id,old=p.handles.get(fd)?.clip;
  p.control(fd,C.begin,audioEnvelope(8000,8));
  assert.equal(p.control(fd,C.commit,audioPacket(16)),STATUS.invalid);
  assert.equal(p.handles.get(fd)?.clip,old);assert.equal(p.active(),1);
  assert.equal(start(p,fd,gen+1).status,STATUS.invalid);assert.equal(p.active(),1);
  const before=p.charged;p.write(fd,new Uint8Array(16));p.charged=L.media-1;
  assert.equal(p.control(fd,C.commit,audioPacket(16)),STATUS.noSpace);
  assert.equal(p.handles.get(fd)?.clip,old);
  p.charged=before;
  p.control(fd,C.abort,audioPacket(8));
  assert.equal(voicePacket(p,fd,voice,C.stop,16).status,0);
  p.dispose();assert.equal(p.charged,0);
});
await check('replacement retains old decoded buffer until audio-clock completion, no frames',()=>{
  const backend=new RecordingAudioBackend(),p=new AudioProvider(()=>backend),fd=p.open('/default',3);
  const gen=upload(p,fd,8000),id=start(p,fd,gen).id;
  const old=p.handles.get(fd)?.clip;upload(p,fd,8000);
  assert.equal(old?.pcm,null);assert.equal(old?.refs,1);
  assert.ok(p.charged>=8000*18);
  backend.advance(1);
  assert.equal(p.active(),0);assert.equal(old?.charge,0);
  assert.equal(voicePacket(p,fd,id,C.voiceState,24).v.getUint32(16,true),2);
  p.dispose();assert.equal(p.charged,0);
});
await check('ideal sum clamp, gain zero occupancy, ordered stop/gain and bounded completed history',()=>{
  const backend=new RecordingAudioBackend(),p=new AudioProvider(()=>backend),fd=p.open('/default',3),gen=upload(p,fd,8);
  const a=start(p,fd,gen,1).id,b=start(p,fd,gen,1).id;
  assert.equal(backend.mix(0),1);
  const packet=audioPacket(24),v=new DataView(packet.buffer);
  v.setUint32(8,fd,true);v.setUint32(12,a,true);v.setFloat64(16,0,true);
  assert.equal(p.control(fd,C.setGain,packet),0);assert.equal(p.active(),2);
  assert.equal(backend.mix(0),1,'remaining unity voice still clips under the default2x master');
  assert.equal(voicePacket(p,fd,b,C.stop,16).status,0);
  assert.equal(backend.mix(0),0);
  backend.advance(1);
  for(let i=0;i<70;i++){start(p,fd,gen,0);backend.advance(1);}
  assert.equal(p.completed.length,64);
  assert.equal(voicePacket(p,fd,a,C.voiceState,24).status,STATUS.invalid);
  p.dispose();
});
await check('blocked upload works but start refuses; suspension/late callbacks never resurrect voices',()=>{
  const backend=new RecordingAudioBackend();backend.status='blocked';
  const p=new AudioProvider(()=>backend),fd=p.open('/default',3),gen=upload(p,fd);
  assert.equal(start(p,fd,gen).status,STATUS.busy);
  const last=audioPacket(16);p.control(fd,C.lastResult,last);
  assert.equal(new DataView(last.buffer).getUint32(12,true),2);
  backend.setState('ready');start(p,fd,gen);
  const callback=[...backend.voices][0]?.ended;
  backend.setState('suspended');assert.equal(p.active(),0);
  backend.setState('ready');callback?.();assert.equal(p.active(),0);
  p.dispose();callback?.();assert.equal(p.charged,0);
});
await check('real 16MiB staging/decoded/scratch/retained bounds refuse replacement before allocation',()=>{
  const backend=new RecordingAudioBackend(),p=new AudioProvider(()=>backend);
  const owners=Array.from({length:8},()=>p.open('/default',3));
  for(const fd of owners) {
    assert.equal(p.control(fd,C.begin,audioEnvelope(48000,240000)),0);
    for(let i=0;i<125;i++) p.write(fd,new Uint8Array(3840));
  }
  for(let i=0;i<6;i++) assert.equal(p.control(owners[i]??0,C.commit,audioPacket(16)),16);
  assert.equal(p.control(owners[6]??0,C.commit,audioPacket(16)),STATUS.noSpace);
  const owner=owners[0]??0,old=p.handles.get(owner)?.clip;
  for(let i=0;i<8;i++) assert.equal(start(p,owner,old?.generation??0).status,32);
  assert.equal(new Set([...backend.voices].map(v=>v.buffer)).size,1,'voices share immutable decoded storage');
  assert.equal(p.control(owner,C.begin,audioEnvelope(48000,240000)),0);
  for(let i=0;i<125;i++) p.write(owner,new Uint8Array(3840));
  assert.equal(p.control(owner,C.commit,audioPacket(16)),STATUS.noSpace);
  assert.equal(p.handles.get(owner)?.clip,old);assert.equal(p.active(),8);
  assert.ok(p.charged<=L.media);p.dispose();assert.equal(p.charged,0);
});

group('audio trusted transport and replay');
await check('Tauri startup enables one context without sources; browsers remain blocked',async()=>{
  let contexts=0,resumes=0;
  const context={state:'suspended',resume(){resumes++;this.state='running';return Promise.resolve();},addEventListener(){}};
  function Context(){contexts++;return context;}
  const page=new PageAudio(/** @type {typeof AudioContext} */ (/** @type {unknown} */ (Context)));
  assert.equal(await page.enableOnStartup(false),false);
  assert.equal(contexts,0);assert.equal(resumes,0);assert.equal(page.state(),'blocked');
  assert.equal(await page.enableOnStartup(true),true);
  assert.equal(contexts,1);assert.equal(resumes,1);assert.equal(page.state(),'ready');
  await page.enable();assert.equal(contexts,1,'manual fallback reuses the context');
});
await check('Tauri startup refusal is honest and manual activation can recover',async()=>{
  let allowed=false,resumes=0;
  const context={state:'suspended',resume(){
    resumes++;
    if(!allowed) return Promise.reject(new Error('native refusal'));
    this.state='running';return Promise.resolve();
  },addEventListener(){}};
  function Context(){return context;}
  const page=new PageAudio(/** @type {typeof AudioContext} */ (/** @type {unknown} */ (Context)));
  await assert.rejects(page.enableOnStartup(true),/native refusal/u);
  assert.equal(page.state(),'blocked');assert.equal(page.enabled,false);
  page.setSystemSleeping(true);page.setSystemSleeping(false);
  assert.equal(resumes,1,'wake does not silently retry a refused startup');
  allowed=true;await page.enable();assert.equal(page.state(),'ready');
  const unavailable=new PageAudio(undefined);
  await assert.rejects(unavailable.enableOnStartup(true),/unavailable/u);
  assert.equal(unavailable.state(),'unavailable');
});
await check('Tauri startup never claims ready for suspended or late timed-out activation',async()=>{
  /** @type {()=>void} */
  let resolve=()=>{};
  const context={state:'suspended',resume(){return Promise.resolve();},addEventListener(){}};
  function Context(){return context;}
  const page=new PageAudio(/** @type {typeof AudioContext} */ (/** @type {unknown} */ (Context)));
  await assert.rejects(page.enableOnStartup(true),/did not start/u);
  assert.equal(page.enabled,false);assert.equal(page.state(),'blocked');
  context.resume=()=>new Promise(done=>{resolve=done;});
  const pending=page.enableOnStartup(true);
  await assert.rejects(pending,/timed out/u);
  context.state='running';resolve();await Promise.resolve();await Promise.resolve();
  assert.equal(page.enabled,false);assert.equal(page.state(),'blocked','late resume cannot silently authorize playback');
  context.resume=()=>Promise.resolve();
  await page.enable();assert.equal(page.state(),'ready');
});
await check('long-form native adapter construction/order/buffer sharing/clamp/background cleanup (mock, not speakers)',async()=>{
  /** @type {any[]} */
  const nodes=[];
  /** @type {any[]} */
  const buffers=[];
  let contexts=0;
  /** @param {string} kind node kind @returns {any} instrumented native shape */
  const node=kind=>{
    const value={kind,connected:0,disconnected:0,started:0,stopped:0,onended:null,curve:null,buffer:null,
      gain:{value:1,setValueAtTime(/** @type {number} */ value){this.value=value;}},
      connect(){this.connected++;},disconnect(){this.disconnected++;},start(){this.started++;},stop(){this.stopped++;}};
    nodes.push(value);return value;
  };
  const context={
    state:'suspended',sampleRate:48000,currentTime:3,destination:{},
    resume(){this.state='running';return Promise.resolve();},
    addEventListener(){},
    createGain(){return node('gain');},createWaveShaper(){return node('clamp');},
    createBufferSource(){return node('source');},
    createBuffer(/** @type {number} */ channels,/** @type {number} */ count,/** @type {number} */ rate){
      const buffer={channels,count,rate,samples:null,copyToChannel(/** @type {Float32Array} */ data){
        this.samples=/** @type {any} */ (new Float32Array(data));
      }};
      buffers.push(buffer);return buffer;
    },
  };
  function Context(){contexts++;return context;}
  const page=new PageAudio(/** @type {typeof AudioContext} */ (/** @type {unknown} */ (Context)));
  const p=new AudioProvider(()=>page.backend()),fd=p.open('/default',3),gen=upload(p,fd,132300,22050);
  assert.equal(page.state(),'blocked');assert.equal(contexts,0);assert.equal(nodes.length,0);
  assert.equal(start(p,fd,gen).status,STATUS.busy);
  await page.enable();assert.equal(contexts,1);assert.equal(page.state(),'ready');
  assert.equal(nodes.length,0,'enable produces no sources or tone');
  for(let i=0;i<8;i++) assert.equal(start(p,fd,gen,0.1).status,32);
  assert.equal(start(p,fd,gen).status,STATUS.noSpace);
  assert.equal(buffers.length,1);assert.equal(buffers[0].rate,22050);assert.equal(buffers[0].channels,1);
  assert.equal(buffers[0].count,132300,'six-second native buffer is not truncated');
  assert.equal(nodes.filter(n=>n.kind==='source').length,8);
  assert.equal(nodes.filter(n=>n.kind==='gain').length,9);
  const clamp=nodes.find(n=>n.kind==='clamp');
  const mixer=nodes.find(n=>n.kind==='gain');
  assert.equal(mixer.gain.value,2/8);
  for(let i=0;i<=1000;i++) {
    const sum=-8+i*16/1000,x=(sum/8+1)*32768,at=Math.min(65535,Math.floor(x)),fraction=x-at;
    const output=clamp.curve[at]*(1-fraction)+clamp.curve[at+1]*fraction;
    assert.ok(Math.abs(output-Math.max(-1,Math.min(1,sum)))<1/4096);
  }
  const sleepPeer=new AudioProvider(()=>page.backend()),peerFd=sleepPeer.open('/default',3);
  assert.equal(start(sleepPeer,peerFd,upload(sleepPeer,peerFd)).status,32);
  const callbacks=nodes.filter(n=>n.kind==='source').map(n=>n.onended);
  page.setSystemSleeping(true);assert.equal(p.active(),0);assert.equal(page.state(),'suspended');
  assert.equal(sleepPeer.active(),0,'all existing Hosts cancel before ACK');
  sleepPeer.dispose();
  page.setSystemSleeping(true);
  assert.ok(nodes.filter(n=>n.kind==='source').every(n=>n.stopped===1),'sleep cancels each source exactly once');
  const sleepingOwner=new AudioProvider(()=>page.backend()),sleepFd=sleepingOwner.open('/default',3);
  const sleepGen=upload(sleepingOwner,sleepFd);
  assert.equal(start(sleepingOwner,sleepFd,sleepGen).status,STATUS.busy,'later Host sees sleep');
  sleepingOwner.dispose();
  page.setHidden(true);
  page.setSystemSleeping(false);assert.equal(page.state(),'suspended','wake cannot override visibility');
  for(const fn of callbacks) fn?.();
  assert.equal(p.active(),0);assert.ok(nodes.every(n=>n.disconnected>0));
  page.setHidden(false);assert.equal(page.state(),'ready');assert.equal(nodes.filter(n=>n.kind==='source').length,9);
  const other=new AudioProvider(()=>page.backend()),otherFd=other.open('/default',3);
  const otherGen=upload(other,otherFd,96000,8000);assert.equal(start(other,otherFd,otherGen).status,32);
  assert.equal(start(p,fd,gen).status,32);p.dispose();assert.equal(other.active(),1);
  const hiddenCallback=nodes.filter(n=>n.kind==='source').at(-2)?.onended;
  page.setHidden(true);assert.equal(other.active(),0);
  page.setHidden(false);hiddenCallback?.();assert.equal(other.active(),0,'return does not restart hidden long audio');
  assert.equal(start(other,otherFd,otherGen).status,32,'fresh long START after return works');
  assert.equal(context.state,'running');other.dispose();assert.equal(page.listeners.size,0);
});
await check('system sleep supersedes pending activation and native wake needs a fresh START (mock)',async()=>{
  /** @type {()=>void} */ let resolve=()=>{};
  let resumes=0;
  const context={state:'suspended',addEventListener(){},
    resume(){resumes++;return new Promise(done=>{resolve=()=>done(undefined);});}};
  function Context(){return context;}
  const page=new PageAudio(/** @type {typeof AudioContext} */ (/** @type {unknown} */ (Context)));
  const enabling=page.enableOnStartup(true);
  page.setSystemSleeping(true);context.state='running';resolve();
  await assert.rejects(enabling,/superseded/u);assert.equal(page.enabled,false);
  await assert.rejects(page.enable(),/sleep/u);assert.equal(resumes,1);
  page.setHidden(true);page.setSystemSleeping(false);assert.equal(resumes,1);
  page.setHidden(false);assert.equal(resumes,2);resolve();await Promise.resolve();await Promise.resolve();
  assert.equal(page.state(),'ready');
});
await check('sleep handshake cancels synchronously before exact ACK; stale snapshot and duplicates cannot wake (mock)',async()=>{
  const page=new PageAudio(undefined);
  /** @type {(value:unknown)=>void} */ let receive=()=>{};
  /** @type {(value:unknown)=>void} */ let snapshot=()=>{};
  /** @type {number[]} */ const acks=[];
  /** @type {string[]} */ const reports=[];
  let unlistens=0;
  const connection=connectAudioSleep(page,s=>reports.push(s),{
    async listen(fn){receive=fn;return ()=>{unlistens++;};},
    snapshot:()=>new Promise(done=>{snapshot=done;}),
    async ack(generation){assert.equal(page.systemSleeping,true);acks.push(generation);return true;},
  });
  assert.equal(page.systemSleeping,true);
  await Promise.resolve();
  receive({generation:1,sleeping:true,status:'ready'});
  receive({generation:1,sleeping:true,status:'ready'});
  snapshot({generation:0,sleeping:false,status:'ready'});
  const close=await connection;assert.deepEqual(acks,[1]);assert.equal(page.systemSleeping,true);
  receive({generation:1,sleeping:false,status:'ready'});assert.equal(page.systemSleeping,true);
  receive({generation:2,sleeping:false,status:'ready'});assert.equal(page.systemSleeping,false);
  close();close();assert.equal(unlistens,1);assert.equal(page.systemSleeping,true);
  receive({generation:4,sleeping:false,status:'ready'});assert.equal(page.systemSleeping,true);
  assert.ok(reports.includes('invalid-continuity'));
});
await check('sleep bridge payloads, initialization, unavailable listener and ACK refusal stay honest (mock)',async()=>{
  for(const value of [null,[],{}, {generation:1.5,sleeping:true,status:'ready'},
    {generation:0,sleeping:true,status:'ready'}, {generation:1,sleeping:1,status:'ready'},
    {generation:1,sleeping:true,status:'ready',extra:0}, {generation:Number.MAX_SAFE_INTEGER+1,sleeping:true,status:'ready'}])
    assert.equal(validSleepSnapshot(value),false);
  const page=new PageAudio(undefined);
  /** @type {string[]} */ const reports=[];
  /** @type {(value:unknown)=>void} */ let receive=()=>{};
  const close=await connectAudioSleep(page,s=>reports.push(s),{
    async listen(fn){receive=fn;return ()=>{};},
    async snapshot(){return {generation:0,sleeping:false,status:'initializing'};},
    async ack(){return false;},
  });
  assert.equal(page.systemSleeping,true,'initializing cannot authorize playback');
  receive({generation:1,sleeping:true,status:'ready'});await Promise.resolve();
  assert.ok(reports.includes('ack-refused'));
  receive({generation:1,sleeping:true,status:'ack-timeout'});assert.equal(page.systemSleeping,true);
  close();
  const failed=new PageAudio(undefined);
  await connectAudioSleep(failed,s=>reports.push(s),{
    async listen(){throw new Error('missing');},async snapshot(){return null;},async ack(){throw new Error('missing');},
  });
  assert.equal(failed.systemSleeping,false);assert.ok(reports.includes('unavailable'));
});
await check('native sleep transport registers only fixed event/commands and returns unlisten (mock IPC)',async()=>{
  const global=/** @type {any} */ (globalThis),old=global.__TAURI__;
  /** @type {string[]} */ const commands=[];
  let unlistens=0;
  try {
    global.__TAURI__={event:{async listen(/** @type {string} */ event,/** @type {(v:unknown)=>void} */ fn){
      assert.equal(event,'wdos://audio-sleep');fn({payload:{generation:0,sleeping:false,status:'ready'}});
      return ()=>{unlistens++;};
    }},core:{async invoke(/** @type {string} */ command,/** @type {any} */ args){
      commands.push(command);if(command==='audio_sleep_ack') assert.deepEqual(args,{generation:7});
      return command==='audio_sleep_ack'?true:{generation:0,sleeping:false,status:'ready'};
    }}};
    let received=0;const close=await nativeAudioSleep.listen(()=>{received++;});
    assert.equal(received,1);await nativeAudioSleep.snapshot();await nativeAudioSleep.ack(7);close();
    for(const generation of [0,-1,1.5,Number.MAX_SAFE_INTEGER+1]) {
      await assert.rejects(nativeAudioSleep.ack(generation),/generation/u);
    }
    assert.deepEqual(commands,['audio_sleep_snapshot','audio_sleep_ack']);assert.equal(unlistens,1);
  } finally {if(old===undefined) delete global.__TAURI__;else global.__TAURI__=old;}
});
await check('sleep handshake deadline removes late listener; ACK errors and snapshot races do not clear real sleep (mock)',async()=>{
  const global=/** @type {any} */ (globalThis),set=global.setTimeout,clear=global.clearTimeout;
  /** @type {()=>void} */ let expire=()=>{};
  /** @type {(value:()=>void)=>void} */ let registered=()=>{};
  let unlistens=0;
  const page=new PageAudio(undefined);
  /** @type {string[]} */ const reports=[];
  try {
    global.setTimeout=(/** @type {()=>void} */ fn,/** @type {number} */ delay)=>{
      assert.equal(delay,4000);expire=fn;return 1;
    };
    global.clearTimeout=()=>{};
    const connecting=connectAudioSleep(page,s=>reports.push(s),{
      listen:()=>new Promise(done=>{registered=done;}),
      async snapshot(){throw new Error('not reached');},async ack(){return true;},
    });
    expire();const close=await connecting;
    registered(()=>{unlistens++;});await Promise.resolve();await Promise.resolve();
    assert.equal(unlistens,1);assert.equal(page.systemSleeping,false);close();
    assert.ok(reports.includes('unavailable'));
  } finally {global.setTimeout=set;global.clearTimeout=clear;}
  /** @type {(value:unknown)=>void} */ let receive=()=>{};
  const close=await connectAudioSleep(page,s=>reports.push(s),{
    async listen(fn){receive=fn;fn({generation:1,sleeping:true,status:'ready'});return ()=>{unlistens++;};},
    async snapshot(){throw new Error('snapshot unavailable');},
    async ack(){throw new Error('ACK unavailable');},
  });
  await Promise.resolve();assert.equal(page.systemSleeping,true);assert.ok(reports.includes('ack-failed'));
  receive({generation:2,sleeping:false,status:'ready'});assert.equal(page.systemSleeping,false);
  close();assert.equal(unlistens,2);
});
/** @returns {{host:Host,backend:RecordingAudioBackend,files:HostFiles}} one real ABI Host */
function setup() {
  const backend=new RecordingAudioBackend();
  const vfs=createRoot({seed:false,audio:()=>backend});
  const host=new Host({memory:new Memory({pages:16}),terminal:{print(){},clear(){}},vfs});
  return {host,backend,files:new HostFiles({host})};
}
await check('Host-bound sound handles and restricted permissions; wrong provider identity refuses',()=>{
  const {host}=setup();host.memory.writeBytes(0x100,new TextEncoder().encode('/dev/snd/default\0'));
  const fd=host.syscall(SYSCALL.open,0x100,3);
  assert.equal(host.fdDeviceIdentity(fd),'audio');assert.equal(host.fdDeviceIdentity(fd+999),null);
  host.memory.writeBytes(0x200,audioPacket(128));
  assert.equal(host.syscall(SYSCALL.control,fd,C.capabilities,0x200,128),128);
  host.memory.writeBytes(0x100,new TextEncoder().encode('/dev/snd/evil\0'));
  assert.equal(host.syscall(SYSCALL.open,0x100,14),STATUS.readOnly);
  host.syscall(SYSCALL.exit,0);
});
await check('halt/reboot release active media, subscriptions and late callbacks without any frame tick',()=>{
  for(const action of [SYSCALL.exit,SYSCALL.reboot]) {
    const {host,files,backend}=setup();files.beginLine();
    files.audioControl(C.begin,audioEnvelope(8000,4));files.audioWrite(new Uint8Array(8));
    const commit=files.audioControl(C.commit,audioPacket(16));assert.ok(commit instanceof Uint8Array);
    const packet=audioPacket(32),view=new DataView(packet.buffer);
    view.setUint32(8,new DataView(commit.buffer).getUint32(8,true),true);view.setFloat64(16,0,true);
    files.audioControl(C.start,packet);
    const late=[...backend.voices][0]?.ended;
    const fd=host._fds.get(1);assert.ok(fd);
    const provider=host._vfs?._handles.get(fd.handle)?.mount.provider;assert.ok(provider instanceof AudioProvider);
    assert.ok(provider.charged>0);host.syscall(action,0);
    assert.equal(backend.voices.size,0);assert.equal(provider.charged,0);assert.equal(backend.listeners.size,0);
    late?.();assert.equal(provider.charged,0);assert.equal(backend.voices.size,0);
  }
});
await check('readiness never conflates writable-owner capacity; full reader quota uses an available writer',()=>{
  for(const mode of [1,3]) {
    const {host,files}=setup();
    host.memory.writeBytes(0x100,new TextEncoder().encode('/dev/snd/default\0'));
    for(let i=0;i<8;i++) assert.ok(host.syscall(SYSCALL.open,0x100,mode)>0);
    files.beginLine();
    const state=files.audioControl(C.state,audioPacket(16));
    assert.ok(state instanceof Uint8Array);assert.equal(new DataView(state.buffer).getUint32(8,true),3);
    if(mode===3) assert.equal(files.audioControl(C.begin,audioEnvelope(8000,4)),STATUS.noSpace);
    host.closeFiles();
  }
});
await check('failed acquisition snapshots survive freed quotas and later cached query handles',()=>{
  const {host,files}=setup();
  host.memory.writeBytes(0x100,new TextEncoder().encode('/dev/snd/default\0'));
  for(const mode of [3,1]) for(let i=0;i<8;i++) host.syscall(SYSCALL.open,0x100,mode);
  files.beginLine();
  assert.equal(files.audioControl(C.state,audioPacket(16)),STATUS.noSpace);
  host.syscall(SYSCALL.close,1);host.syscall(SYSCALL.close,9);
  const fresh=files.audioControl(C.state,audioPacket(16));assert.ok(fresh instanceof Uint8Array);
  files.retryLine();
  assert.equal(files.audioControl(C.state,audioPacket(16)),STATUS.noSpace);
  assert.deepEqual(files.audioControl(C.state,audioPacket(16)),fresh);
  host.closeFiles();
});
await check('reference receipts replay start/stop/gain once, reject changed payload and reserve before effects',()=>{
  const {host,files,backend}=setup();files.beginLine();files.reserveAudio(18);
  files.audioControl(C.begin,audioEnvelope(8000,4));files.audioWrite(new Uint8Array(8));
  const commit=files.audioControl(C.commit,audioPacket(16));
  assert.ok(commit instanceof Uint8Array);
  const generation=new DataView(commit.buffer).getUint32(8,true);
  const packet=audioPacket(32),v=new DataView(packet.buffer);v.setUint32(8,generation,true);v.setFloat64(16,0.1,true);
  const first=files.audioControl(C.start,packet);assert.ok(first instanceof Uint8Array);
  const id=new DataView(first.buffer).getUint32(24,true);
  const stop=audioPacket(16),sv=new DataView(stop.buffer);sv.setUint32(8,1,true);sv.setUint32(12,id,true);
  files.audioControl(C.stop,stop);backend.advance(1);
  files.retryLine();files.reserveAudio(18);
  files.audioControl(C.begin,audioEnvelope(8000,4));files.audioWrite(new Uint8Array(8));
  files.audioControl(C.commit,audioPacket(16));assert.deepEqual(files.audioControl(C.start,packet),first);
  files.audioControl(C.stop,stop);
  assert.equal(backend.events.filter(e=>e.kind==='start').length,1);
  assert.equal(backend.events.filter(e=>e.kind==='stop').length,1);
  files.retryLine();files.reserveAudio(18);
  files.audioControl(C.begin,audioEnvelope(8000,4));
  assert.throws(()=>files.audioWrite(new Uint8Array([1,0,0,0,0,0,0,0])),/replay diverged/);
  files.beginLine();assert.throws(()=>files.reserveAudio(257),/transport-busy/);
  assert.equal(backend.events.filter(e=>e.kind==='start').length,1);
  host.closeFiles();assert.equal(backend.voices.size,0);
});
await check('reference state/completion receipts remain immutable after background cancellation, without restart',()=>{
  const {host,files,backend}=setup();files.beginLine();
  const snapshot=files.audioControl(C.state,audioPacket(16));
  files.audioControl(C.begin,audioEnvelope(8000,4));files.audioWrite(new Uint8Array(8));
  const commit=files.audioControl(C.commit,audioPacket(16));assert.ok(commit instanceof Uint8Array);
  const packet=audioPacket(32),v=new DataView(packet.buffer);v.setUint32(8,new DataView(commit.buffer).getUint32(8,true),true);
  v.setFloat64(16,0.1,true);
  const accepted=files.audioControl(C.start,packet);assert.ok(accepted instanceof Uint8Array);
  const query=audioPacket(24),qv=new DataView(query.buffer);qv.setUint32(8,2,true);
  qv.setUint32(12,new DataView(accepted.buffer).getUint32(24,true),true);
  const playing=files.audioControl(C.voiceState,query);assert.ok(playing instanceof Uint8Array);
  backend.setState('suspended');
  files.retryLine();
  assert.deepEqual(files.audioControl(C.state,audioPacket(16)),snapshot);
  files.audioControl(C.begin,audioEnvelope(8000,4));files.audioWrite(new Uint8Array(8));
  files.audioControl(C.commit,audioPacket(16));assert.deepEqual(files.audioControl(C.start,packet),accepted);
  assert.deepEqual(files.audioControl(C.voiceState,query),playing);
  assert.equal(new DataView(playing.buffer).getUint32(16,true),1);
  assert.equal(backend.events.filter(e=>e.kind==='start').length,1);assert.equal(backend.voices.size,0);
  host.closeFiles();
});
await check('compiled forged console-path provider cannot acquire held-key/defer authority by spelling or property',async()=>{
  const vfs=createRoot({seed:false}),fake=new MemoryProvider();
  const handle=fake.open('/console',14);fake.close(handle);
  let forgedControls=0;
  Object.assign(fake,{deviceIdentity:()=> 'terminal',control:()=>{forgedControls++;return 0;}});
  vfs.remount('/dev',fake);
  /** @type {{number:number,request:number}[]} */
  const calls=[];
  const syscall=Host.prototype.syscall;
  Host.prototype.syscall=function(number,a=0,b=0,c=0,d=0){calls.push({number,request:b});return syscall.call(this,number,a,b,c,d);};
  let result;
  try { result=await typeLines([
    '(guard (e (#t #t)) (console-key-down? \'a) #f)',
    '(guard (e (#t #t)) (set-console-position! 0 0) (console-flush) #f)',
  ],{compiled:true,vfs}); }
  finally { Host.prototype.syscall=syscall; }
  assert.ok(result.includes('console-flush: invalid'),result);
  assert.ok(calls.some(call=>call.number===SYSCALL.control&&call.request===26),'forged console key query reaches Host instead of worker mirror');
  assert.ok(calls.some(call=>call.number===SYSCALL.control&&call.request===22),'forged defer reaches Host instead of worker queue');
  assert.equal(forgedControls,0,'restricted VFS rejects untrusted control property');
});
await check('actual reference abort drops only this datum uploads, never earlier owners or accepted voices',()=>{
  const {host,files,backend}=setup();files.beginLine();
  files.audioControl(C.begin,audioEnvelope(8000,4));files.audioWrite(new Uint8Array(8));
  const commit=files.audioControl(C.commit,audioPacket(16));assert.ok(commit instanceof Uint8Array);
  const packet=audioPacket(32),v=new DataView(packet.buffer);
  v.setUint32(8,new DataView(commit.buffer).getUint32(8,true),true);v.setFloat64(16,0.1,true);
  files.audioControl(C.start,packet);
  files.beginLine();files.audioControl(C.begin,audioEnvelope(8000,8));files.audioWrite(new Uint8Array(4));
  files.abortAudioOperation();assert.equal(backend.voices.size,1);
  files.beginLine();assert.ok(files.audioControl(C.begin,audioEnvelope(8000,8)) instanceof Uint8Array);
  files.audioControl(C.abort,audioPacket(8));host.closeFiles();
});

await check('reference unplanned raw maximum refuses before BEGIN rather than escaping bounded replay',()=>{
  const {host,files,backend}=setup();files.beginLine();files.reserveAudio(141);
  let writes=0;
  const call=host.syscall.bind(host);
  host.syscall=(number,a=0,b=0,c=0,d=0)=>{if(number===SYSCALL.write_file)writes++;return call(number,a,b,c,d);};
  assert.throws(()=>files.audioControl(C.begin,audioEnvelope(48000,240000)),/transport-busy/);
  assert.equal(writes,0);assert.equal(backend.events.length,0);
  host.closeFiles();
});
await check('shared VFS isolates owners; refused permission/apply preserve sound, success resets',async()=>{
  /** @type {RecordingAudioBackend[]} */
  const backends=[];
  const home=new MemoryProvider(),write=home.write.bind(home);
  const vfs=createRoot({seed:false,home,audio:()=>{const backend=new RecordingAudioBackend();backends.push(backend);return backend;}});
  const make=()=>new Host({memory:new Memory({pages:16}),terminal:{print(){},clear(){}},vfs});
  const a=make(),b=make(),fa=new HostFiles({host:a}),fb=new HostFiles({host:b});
  for(const files of [fa,fb]) {
    files.beginLine();files.audioControl(C.begin,audioEnvelope(8000,4));files.audioWrite(new Uint8Array(8));
    const reply=files.audioControl(C.commit,audioPacket(16));assert.ok(reply instanceof Uint8Array);
    const packet=audioPacket(32),v=new DataView(packet.buffer);
    v.setUint32(8,new DataView(reply.buffer).getUint32(8,true),true);v.setFloat64(16,0,true);
    files.audioControl(C.start,packet);
  }
  assert.equal(backends.length,2);assert.equal(backends[0]?.voices.size,1);assert.equal(backends[1]?.voices.size,1);
  const denied=encodeFiles([{kind:FILE_KIND.file,path:'/etc/evil',data:new Uint8Array([1])}],0);
  assert.equal(await a.imageApply(denied),STATUS.readOnly);assert.equal(backends[0]?.voices.size,1);
  home.write=()=>STATUS.invalid;
  const allowed=encodeFiles([{kind:FILE_KIND.file,path:'/home/allowed',data:new Uint8Array([1])}],0);
  assert.equal(await a.imageApply(allowed),STATUS.invalid);assert.equal(backends[0]?.voices.size,1);
  home.write=write;
  assert.equal(await a.imageApply(allowed),0);assert.equal(backends[0]?.voices.size,0);
  assert.equal(backends[1]?.voices.size,1);
  b.closeFiles();assert.equal(backends[1]?.voices.size,0);
});

group('minimal audio Lisp');
await check('long-form listening fixture loads quietly and refuses unavailable playback',async()=>{
  const source=readFileSync(new URL('../docs/examples/audio-longform.lisp',import.meta.url),'utf8');
  const output=await typeLines([
    '(load "/home/longform.lisp")',
    '(display "QUIET_LOAD_OK")',
    '(audio-longform-test \'complete)',
  ],{compiled:true,files:{'/home/longform.lisp':source}});
  assert.doesNotMatch(output,/error:|Preparing second|Playing 15/u);
  assert.match(output,/QUIET_LOAD_OK/u);assert.match(output,/not-ready unavailable/u);
});
for(const restart of ['abort','continue'])await check(`long-form compiled renderer interruption/${restart} preserves data and produces no audio`,async()=>{
  const backend=new RecordingAudioBackend(),p=audioTestSession({audio:()=>backend});
  try{
    await p.until(p.idle);await p.type('(load "/home/longform.lisp")');
    await p.type('(define generated #f)');
    await p.type('(begin (set! generated (audio-longform-clip)) (display "RENDER_DONE"))',false);
    await p.until(()=>p.output().includes('Preparing second 9/15') && p.machine.host.waitingForFrame);
    assert.equal(backend.events.length,0);
    assert.equal(p.machine.interrupt(),true);
    await p.until(()=>p.text.inputActive && p.output().includes('restarts:'));
    await p.type(restart);
    assert.equal(backend.events.length,0);
    await p.type(restart==='continue'
      ? '(unless (and (audio-clip? generated) (= (audio-clip-duration generated) 15)) (error "render result"))'
      : '(unless (eq? generated #f) (error "partial render published"))');
    assert.doesNotMatch(p.output().replace('error: interrupted','expected interruption'),/error:/u);
    assert.equal(/(?:^|\n)RENDER_DONE/u.test(p.output()),restart==='continue');
  }finally{p.close();}
});
for(const restart of ['abort','continue'])await check(`long-form compiled upload interruption/${restart} cleans staging and preserves earlier voice`,async()=>{
  const backend=new RecordingAudioBackend();
  let armed=false,writes=0,interrupted=false;
  /** @type {ReturnType<typeof audioTestSession>} */
  let p;
  p=audioTestSession({audio:()=>backend,observe:message=>{
    if(armed && message.type==='call' && message.number===SYSCALL.write_file && ++writes===20){
      interrupted=p.machine.interrupt();
    }
  }});
  try{
    await p.until(p.idle);
    await p.type('(define old (audio-clip (make-vector 96000 1) 8000))');
    await p.type('(audio-play! old 0)');
    const earlier=[...backend.voices][0];assert.ok(earlier);
    await p.type('(define long (audio-clip (make-vector 288000 2) 48000))');
    armed=true;
    await p.type('(begin (audio-play! long 0) (display "UPLOAD_DONE"))',false);
    await p.until(()=>p.text.inputActive && p.output().includes('restarts:'));
    assert.equal(interrupted,true);assert.equal(writes,20);
    assert.equal(backend.voices.size,1);assert.ok(backend.voices.has(earlier));
    armed=false;await p.type(restart);
    for(const provider of ownedAudioProviders(p.machine.host)){
      assert.ok([...provider.handles.values()].every(owner=>owner.staging===null));
    }
    assert.equal(backend.voices.size,restart==='continue'?2:1);
    assert.ok(backend.voices.has(earlier));
    await p.type('(audio-play! long 0)');
    assert.equal(backend.events.filter(e=>e.kind==='start').length,restart==='continue'?3:2);
    assert.ok([...backend.voices].filter(voice=>voice!==earlier)
      .every(voice=>voice.buffer.length===288000 && voice.buffer.every(sample=>sample===2/32768)),
      'debugger did not corrupt resumed PCM staging');
    await p.type('(audio-stop-all!)');assert.equal(backend.voices.size,0);
    assert.doesNotMatch(p.output().replace('error: interrupted','expected interruption'),/error:/u);
    assert.equal(/(?:^|\n)UPLOAD_DONE/u.test(p.output()),restart==='continue');
  }finally{p.close();}
});
await check('long-form compiled restore refusal preserves playback; accepted restore resets sound and permits fresh play',async()=>{
  const backend=new RecordingAudioBackend();
  const output=await typeLines([
    '(define clip (audio-clip (make-vector 288000 0) 48000))',
    '(define alias clip)',
    '(save "/tmp/long.image")',
    '(audio-play! clip 0)',
    '(guard (e (#t (display "REFUSED_RESTORE"))) (restore "/home/bad.image"))',
    '(unless (= (cdr (assq \'active-voices (audio-capabilities))) 1) (error "refusal stopped voice"))',
    '(restore "/tmp/long.image")',
    '(unless (and (eq? clip alias) (= (audio-clip-duration clip) 6) (= (cdr (assq \'active-voices (audio-capabilities))) 0)) (error "restore state"))',
    '(audio-play! clip 0)',
    '(audio-stop-all!)',
    '(display "LONG_RESTORE_OK")',
  ],{compiled:true,audio:()=>backend,files:{'/home/bad.image':'not an image'}});
  assert.doesNotMatch(output,/error:/u);assert.match(output,/LONG_RESTORE_OK/u);
  assert.equal(backend.events.filter(e=>e.kind==='start').length,2);
  assert.equal(backend.events.filter(e=>e.kind==='stop').length,2);
  assert.equal(backend.voices.size,0);
});
for(const action of ['exit','reboot'])await check(`long-form compiled ${action} releases active audio and partial upload without late resurrection`,async()=>{
  const backend=new RecordingAudioBackend(),p=audioTestSession({audio:()=>backend});
  try{
    await p.until(p.idle);
    await p.type('(define clip (audio-clip (make-vector 288000 0) 48000))');
    await p.type('(audio-play! clip 0)');
    const late=[...backend.voices][0]?.ended;assert.ok(late);
    // Actual compiled control starts a second, incomplete long upload.
    await p.type(`(%audio-control 23 (vector-append '#(87 68 65 49 1 0 32 0) (%audio-u32 48000) '#(1 0 1 0) (%audio-u32 288000) (%audio-u32 576000) (make-vector 8 0)))`);
    await p.type('(%audio-write #(0 0))');
    const providers=ownedAudioProviders(p.machine.host);assert.equal(providers.length,1);
    assert.ok((providers[0]?.charged??0)>0);
    await p.type(`(${action})`,false);
    await p.until(()=>p.machine.status!=='running');
    assert.equal(p.machine.host.rebooted,action==='reboot');
    assert.equal(backend.voices.size,0);late();assert.equal(backend.voices.size,0);
    for(const provider of providers){assert.equal(provider.charged,0);assert.equal(provider.handles.size,0);}
    if(action==='reboot'){
      // As on the page, reboot ends the old Machine and boots a fresh one.
      const fresh=audioTestSession({audio:()=>backend});
      try{
        await fresh.until(fresh.idle);
        await fresh.type('(audio-play! (audio-clip #(1 -1) 8000) 0)');
        await fresh.type('(audio-stop-all!)');
        assert.doesNotMatch(fresh.output(),/error:/u);
      }finally{fresh.close();}
    }
    assert.doesNotMatch(p.output(),/error:/u);
  }finally{p.close();assert.equal(backend.listeners.size,0);}
});
await check('long-form finite media exhaustion refuses decode and retains another owner voice and accounting',()=>{
  const backend=new RecordingAudioBackend(),p=new AudioProvider(()=>backend);
  const old=p.open('/default',3),newOwner=p.open('/default',3);
  const id=start(p,old,upload(p,old,288000,48000)).id;
  const charge=p.charged;
  assert.equal(p.control(newOwner,C.begin,audioEnvelope(48000,L.frames)),0);
  for(let at=0;at<L.bytes;at+=L.write)
    assert.equal(p.write(newOwner,new Uint8Array(Math.min(L.write,L.bytes-at))),Math.min(L.write,L.bytes-at));
  let decodes=0;const decode=backend.decode.bind(backend);
  backend.decode=(bytes,rate)=>{decodes++;return decode(bytes,rate);};
  assert.equal(p.control(newOwner,C.commit,audioPacket(16)),STATUS.noSpace);
  assert.equal(decodes,0);assert.equal(p.active(),1);
  assert.equal(voicePacket(p,old,id,C.voiceState,24).v.getUint32(16,true),1);
  assert.equal(p.control(newOwner,C.abort,audioPacket(8)),0);assert.equal(p.charged,charge);
  p.dispose();assert.equal(p.charged,0);
});
for(const mode of ['complete','stop','background','sleep','escape','deadline'])await check(`long-form compiled listening fixture ${mode} uses one voice and restores input`,async()=>{
  const backend=new RecordingAudioBackend();
  let clock=0;
  const p=audioTestSession({audio:()=>backend,now:()=>clock});
  try{
    await p.until(p.idle);await p.type('(load "/home/longform.lisp")');
    await p.type(`(write (audio-longform-test '${mode==='escape'||mode==='deadline'?'complete':mode}))`,false);
    await p.until(()=>backend.voices.size===1 && p.machine.host.waitingForFrame);
    const late=[...backend.voices][0]?.ended;assert.ok(late);
    if(mode==='complete')backend.advance(16);
    if(mode==='stop')clock=4000;
    if(mode==='deadline')clock=26000;
    if(mode==='escape')p.key('Escape');
    if(mode==='background'||mode==='sleep'){
      // Production PageAudio policy is tested separately below; this recorder
      // exercises the actual compiled caller's cancelled result and unwind.
      backend.setState('suspended');backend.setState('ready');
    }
    await p.until(p.idle);
    assert.equal(backend.voices.size,0);late();assert.equal(backend.voices.size,0);
    assert.equal(backend.events.filter(e=>e.kind==='start').length,1);
    assert.match(p.output(),mode==='complete'?/observed completed/u:
      mode==='stop'?/automatic-stop stopped/u:mode==='escape'?/escape stopped/u:
        mode==='deadline'?/deadline stopped/u:/observed cancelled/u);
    assert.equal(p.text.consoleInput.mode,'line');
    assert.doesNotMatch(p.output(),/error:/u);
  }finally{p.close();}
});
for(const compiled of [false,true]) {
  await check(`${compiled?'compiled':'reference'} pre-acquisition stop-all remains a no-op after later play and pending read`,async()=>{
    const backend=new RecordingAudioBackend();
    const result=await typeLines([
      '(define clip (audio-clip #(1 -1) 8000))',
      '(begin (audio-stop-all!) (audio-play! clip 0.1) (call-with-input-file "/dev/console" read-line))',
      'no owner originally',
      '(audio-stop-all!)',
    ],{compiled,audio:()=>backend});
    assert.ok(result.includes('"no owner originally"'),result);
    assert.equal(backend.events.filter(e=>e.kind==='start').length,1,result);
    assert.equal(backend.events.filter(e=>e.kind==='stop').length,1,result);
  });
  await check(`${compiled?'compiled':'reference'} drawing refusal is reported before sound admission`,async()=>{
    const backend=new RecordingAudioBackend();
    const result=await typeLines([
      '(define clip (audio-clip #(1 -1) 8000))',
      '(guard (e (#t #t)) (%graphics-call 4 999 0.5) (audio-play! clip 0.1) #f)',
    ],{compiled,audio:()=>backend});
    assert.ok(result.includes('> #t\n'),result);
    assert.equal(backend.events.filter(e=>e.kind==='start').length,0);
  });
  await check(`${compiled?'compiled':'reference'} cached operation plans survive changed cache during pending replay`,async()=>{
    const backend=new RecordingAudioBackend();
    const original=AudioProvider.prototype.write;
    let writes=0;
    AudioProvider.prototype.write=function(fd,bytes){writes++;return original.call(this,fd,bytes);};
    let result;
    try { result=await typeLines([
      '(define a (audio-clip #(1 -1) 8000))',
      '(define b (audio-clip #(2 -2) 8000))',
      '(audio-play! a 0.1)',
      '(begin (audio-play! a 0.2) (audio-play! b 0.3) (call-with-input-file "/dev/console" read-line))',
      'cache changed',
      '(audio-play! b 0.4)',
      '(audio-stop-all!)',
    ],{compiled,audio:()=>backend}); }
    finally { AudioProvider.prototype.write=original; }
    assert.ok(result.includes('"cache changed"'),result);
    assert.equal(backend.events.filter(e=>e.kind==='start').length,4,result);
    assert.equal(writes,2,'one cold upload per canonical clip; no cache rewind/re-upload on retry');
  });
  await check(`${compiled?'compiled':'reference'} Lisp examples load silently and run finite guarded low-gain clips`,async()=>{
    for(const name of ['tone','overlap','status']) {
      const path=`/home/audio-${name}.lisp`;
      const backend=new RecordingAudioBackend();
      const result=await typeLines([
        `(load "${path}")`,
        `(run-file "${path}")`,
        '(audio-stop-all!)',
      ],{compiled,audio:()=>backend,files:{[path]:readFileSync(new URL(`../docs/examples/audio-${name}.lisp`,import.meta.url),'utf8')}});
      assert.equal(backend.events.filter(e=>e.kind==='start').length,name==='tone'?1:name==='overlap'?2:0,result);
      if(name!=='status') assert.ok(result.includes('finite voices accepted')||result.includes('finite voice accepted'),result);
      assert.ok(backend.events.filter(e=>e.kind==='start').every(e=>e.gain===0.1));
      assert.equal(backend.voices.size,0);
    }
    const path='/home/audio-tone.lisp';
    const result=await typeLines([`(run-file "${path}")`],{compiled,files:{[path]:readFileSync(new URL('../docs/examples/audio-tone.lisp',import.meta.url),'utf8')}});
    assert.ok(result.includes('Sound is not ready: unavailable'),result);
    assert.ok(result.includes('Use Enable sound'),result);
  });
  await check(`${compiled?'compiled':'reference'} real bridge pending read after play/stop preserves acceptance and _`,async()=>{
    const backend=new RecordingAudioBackend();
    const result=await typeLines([
      '(define clip (audio-clip #(0 -32768 32767 0) 8000))',
      '42',
      '(audio-play! clip 0.1)',
      '_',
      '(begin (display "audio-once:") (audio-play! clip 0.1) (call-with-input-file "/dev/console" read-line))',
      'accepted',
      '(begin (audio-stop-all!) (call-with-input-file "/dev/console" read-line))',
      'stopped',
      '(begin (audio-play! clip 0.1) (%audio-control 29 (vector-append \'#(1 0 24 0 0 0 0 0) (%audio-u32 2) (%audio-u32 3) (%audio-f64 0.2))) (call-with-input-file "/dev/console" read-line))',
      'gain accepted',
      '(audio-stop-all!)',
      '(begin (audio-play! clip 0.1) (wait-frame))',
      '(audio-stop-all!)',
      '(audio-clip-duration clip)',
      '(vector-length (%audio-control 22 (%audio-packet 16)))',
    ],{compiled,audio:()=>backend});
    assert.ok(result.includes('> 42\n> > 42\n'),result);
    assert.ok(result.includes('"accepted"'),result);
    assert.ok(result.includes('"stopped"'),result);
    assert.ok(result.includes('1/2000'),result);
    assert.equal(backend.events.filter(e=>e.kind==='start').length,4,result);
    assert.equal(backend.events.filter(e=>e.kind==='stop').length,4,result);
    assert.equal(backend.events.filter(e=>e.kind==='gain').length,1,result);
    assert.ok(result.includes('> 16\n'),result);
    assert.equal((result.match(/audio-once:/g)??[]).length,1,result);
  });
  await check(`${compiled?'compiled':'reference'} clip copying, argument validation, exact duration and unavailable queries`,async()=>{
    const result=await typeLines([
      '(define samples (vector -32768 0 32767))',
      '(define clip (audio-clip samples 8000))',
      '(vector-set! samples 0 7)',
      '(list (audio-clip? clip) (audio-clip-sample clip 0) (audio-clip-sample-rate clip) (audio-clip-channels clip) (audio-clip-duration clip))',
      '(vector-set! (audio-clip-samples clip) 0 9)',
      '(audio-clip-sample clip 0)',
      '(guard (e (#t #t)) (audio-clip #(1.0) 8000))',
      '(guard (e (#t #t)) (audio-clip #(32768) 8000))',
      '(guard (e (#t #t)) (audio-play! (%make-audio-clip #(32768) 8000 1)))',
      '(guard (e (#t #t)) (audio-play! (%make-audio-clip #(1.0) 8000 1)))',
      '(list (audio-state) (audio-ready?))',
      '(guard (e (#t #t)) (audio-play! clip 0.1))',
    ],{compiled});
    assert.ok(result.includes('(#t -32768 8000 1 3/8000)'),result);
    assert.ok(result.includes('> -32768\n'),result);
    assert.ok(result.includes('(unavailable #f)'),result);
    assert.equal((result.match(/> #t\n/g)??[]).length,5,result);
  });
}
await check('compiled image keeps canonical pure clip identity and restores silently',async()=>{
  const backend=new RecordingAudioBackend();
  const result=await typeLines([
    '(define clip (audio-clip #(0 -32768 32767) 8000))',
    '(define alias clip)',
    '(audio-play! clip 0.1)',
    '(save "/home/audio.image")',
    '(guard (e (#t (if #f #f))) (restore "/home/bad.image"))',
    '(cdr (assq \'active-voices (audio-capabilities)))',
    '(restore "/home/audio.image")',
    '(list (audio-clip? clip) (eq? clip alias) (audio-clip-sample clip 1))',
    '(audio-play! clip 0.1)',
    '(audio-stop-all!)',
  ],{compiled:true,audio:()=>backend,files:{'/home/bad.image':'not an image'}});
  assert.ok(result.includes('(#t #t -32768)'),result);
  assert.equal(backend.events.filter(e=>e.kind==='start').length,2,result);
  assert.ok(result.includes('> 1\n'),result);
  assert.equal(backend.voices.size,0);
});
await check('compiled native trap aborts only unfinished upload and preserves earlier accepted sound',async()=>{
  const backend=new RecordingAudioBackend();
  const header="(vector-append '#(87 68 65 49 1 0 32 0) (%audio-u32 8000) '#(1 0 1 0) (%audio-u32 8) (%audio-u32 16) (make-vector 8 0))";
  const result=await typeLines([
    '(define clip (audio-clip #(1 -1) 8000))',
    '(audio-play! clip 0.1)',
    '(define (deep n) (+ 1 (deep n)))',
    `(begin (%audio-control 23 ${header}) (%runtime.%stack-mark 1073741823) (deep 0))`,
    `(vector-length (%audio-control 23 ${header}))`,
    '(%audio-control 24 (%audio-packet 8))',
    '(audio-play! clip 0.1)',
    '(audio-stop-all!)',
  ],{compiled:true,audio:()=>backend});
  assert.ok(result.includes('stack overflow'),result);
  assert.ok(result.includes('> 0\n'),result);
  assert.equal(backend.events.filter(e=>e.kind==='start').length,2,result);
  assert.equal(backend.events.filter(e=>e.kind==='stop').length,2,result);
});
await check('compiled legacy five-second PCM uses 125 worker writes and releases playback', async () => {
  const backend = new RecordingAudioBackend();
  const original = AudioProvider.prototype.write;
  let writes = 0, bytes = 0;
  AudioProvider.prototype.write = function (handle, data) {
    writes++; bytes += data.byteLength;
    return original.call(this, handle, data);
  };
  let output;
  try {
    output = await typeLines([
      '(define sample5 (audio-clip (make-vector 240000 0) 48000))',
      '(audio-play! sample5 0)', '(audio-clip-duration sample5)', '(audio-stop-all!)',
    ], { compiled: true, audio: () => backend });
  } finally { AudioProvider.prototype.write = original; }
  assert.doesNotMatch(output, /error:/u);
  assert.match(output, /> 5\n/u);
  assert.equal(writes, 125);
  assert.equal(bytes, 480000);
  assert.equal(backend.events.filter(event => event.kind === 'start').length, 1);
  assert.equal(backend.voices.size, 0);
});

await check('compiled long-form maximum public clip passes the actual worker binary bridge',async()=>{
  const backend=new RecordingAudioBackend();
  let writes=0;
  const write=AudioProvider.prototype.write;
  AudioProvider.prototype.write=function(handle,bytes){writes++;return write.call(this,handle,bytes);};
  let result;
  try { result=await typeLines([
    `(define clip (audio-clip (make-vector ${L.frames} 0) 48000))`,
    '(audio-play! clip 0)',
    '(audio-stop-all!)',
    `(unless (= (audio-clip-duration clip) ${L.frames}/48000) (error "long duration"))`,
    '(display "LONG_AUDIO_OK")',
  ],{compiled:true,audio:()=>backend}); }
  finally { AudioProvider.prototype.write=write; }
  assert.doesNotMatch(result,/error:/u);assert.ok(result.includes('LONG_AUDIO_OK'),result);
  assert.equal(backend.events.filter(e=>e.kind==='start').length,1,result);
  assert.equal(writes,Math.ceil(L.bytes/L.write));
});
await check('reference long-form cold upload refuses before device effects without widening replay budget',async()=>{
  const backend=new RecordingAudioBackend();
  const result=await typeLines([
    '(define clip (audio-clip (make-vector 480000 0) 48000))',
    '(guard (e (#t (display (error-object-message e)))) (audio-play! clip 0))',
    '(display "LONG_REFERENCE_OK")',
  ],{audio:()=>backend});
  assert.match(result,/audio transport-busy/u);assert.match(result,/LONG_REFERENCE_OK/u);
  assert.equal(backend.events.length,0);assert.equal(backend.voices.size,0);
});
for(const compiled of [false,true])await check(`${compiled?'compiled':'reference'} long-form six-second clip plays and stops one tracked voice`,async()=>{
  const backend=new RecordingAudioBackend();
  const result=await typeLines([
    '(define clip (audio-clip (make-vector 48000 0) 8000))',
    '(define voice (audio-play-voice! clip 0))',
    '(unless (and (= (audio-clip-duration clip) 6) (eq? (audio-voice-state voice) \'playing)) (error "long voice"))',
    '(audio-stop! voice)',
    '(unless (eq? (audio-voice-state voice) \'stopped) (error "long stop"))',
    '(display "LONG_TRACKED_OK")',
  ],{compiled,audio:()=>backend});
  assert.doesNotMatch(result,/error:/u);assert.match(result,/LONG_TRACKED_OK/u);
  assert.equal(backend.events.filter(e=>e.kind==='start').length,1);
  assert.equal(backend.events.filter(e=>e.kind==='stop').length,1);
  assert.equal(backend.voices.size,0);
});
await check('reference legacy 240000-sample clip: cold plus seven cached plays fit one datum and share one decoded buffer',async()=>{
  const backend=new RecordingAudioBackend(),original=AudioProvider.prototype.write;
  let writes=0;
  AudioProvider.prototype.write=function(fd,bytes){writes++;return original.call(this,fd,bytes);};
  let result;
  try { result=await typeLines([
    '(define clip (audio-clip (make-vector 240000 0) 48000))',
    '(begin (audio-play! clip 0) (audio-play! clip 0) (audio-play! clip 0) (audio-play! clip 0) (audio-play! clip 0) (audio-play! clip 0) (audio-play! clip 0) (audio-play! clip 0))',
    '(cdr (assq \'active-voices (audio-capabilities)))',
    '(audio-stop-all!)',
  ],{audio:()=>backend}); }
  finally { AudioProvider.prototype.write=original; }
  assert.equal(writes,125,result);assert.equal(backend.events.filter(e=>e.kind==='start').length,8,result);
  assert.ok(result.includes('> 8\n'),result);
});
await check('reference second cold legacy 240000-sample clip refuses before upload and preserves first accepted voice',async()=>{
  const backend=new RecordingAudioBackend(),original=AudioProvider.prototype.write;
  let writes=0;
  AudioProvider.prototype.write=function(fd,bytes){writes++;return original.call(this,fd,bytes);};
  let result;
  try { result=await typeLines([
    '(define a (audio-clip (make-vector 240000 0) 48000))',
    '(define b (audio-clip (make-vector 240000 0) 48000))',
    '(begin (audio-play! a 0) (audio-play! b 0))',
    '(cdr (assq \'active-voices (audio-capabilities)))',
    '(audio-stop-all!)',
  ],{audio:()=>backend}); }
  finally { AudioProvider.prototype.write=original; }
  assert.equal(writes,125,result);assert.equal(backend.events.filter(e=>e.kind==='start').length,1,result);
  assert.ok(result.includes('audio transport-busy'),result);
  assert.ok(result.includes('> 1\n'),result);
  assert.equal(backend.listeners.size,0,'whole transcript teardown releases the Host subscription');
});
group('H3 tracked finite voices');
for (const compiled of [false,true]) {
  const vm = compiled ? 'compiled' : 'reference';
  await check(`${vm} H3 direct START receipt uses writer owner and isolates original voices`, async()=>{
    const backend = new RecordingAudioBackend();
    const result = await typeLines([
      '(audio-state)',
      '(define clip (audio-clip #(1 -1) 8000))',
      '(define a (audio-play-voice! clip 0.1))',
      '(define b (audio-play-voice! clip 0))',
      '(list (audio-voice? a) (audio-voice? b) (eq? a b) (audio-voice-state a) (audio-voice-state b))',
      '(set-audio-voice-gain! a 0.02)',
      '(audio-stop! a)',
      '(list (audio-voice-state a) (audio-voice-state b))',
      '(audio-stop! a)',
      '(guard (e (#t \'finished-gain-refused)) (set-audio-voice-gain! a 0.1))',
      '(audio-stop-all!)',
      '(audio-voice-state b)',
    ],{compiled,audio:()=>backend});
    assert.ok(result.includes('(#t #t #f playing playing)'),result);
    assert.ok(result.includes('(stopped playing)'),result);
    assert.ok(result.includes('finished-gain-refused'),result);
    assert.ok(result.includes('> stopped\n'),result);
    assert.deepEqual(backend.events.filter(e=>e.kind==='gain').map(e=>e.gain),[0.02],result);
    assert.equal(backend.events.filter(e=>e.kind==='start').length,2,result);
    assert.equal(backend.events.filter(e=>e.kind==='stop').length,2,result);
  });
  await check(`${vm} H3 mixed tracked/untracked eighth voice and ninth refusal preserve every source`,async()=>{
    const backend=new RecordingAudioBackend();
    const result=await typeLines([
      '(define clip (audio-clip #(1 -1) 8000))',
      '(define a (audio-play-voice! clip 0))',
      '(begin (audio-play! clip 0) (audio-play! clip 0) (audio-play! clip 0) (audio-play! clip 0) (audio-play! clip 0) (audio-play! clip 0) (audio-play! clip 0))',
      '(guard (e (#t (error-object-message e))) (audio-play-voice! clip 0))',
      '(list (audio-voice-state a) (cdr (assq \'active-voices (audio-capabilities))))',
      '(audio-stop! a)',
      '(cdr (assq \'active-voices (audio-capabilities)))',
      '(audio-stop-all!)',
    ],{compiled,audio:()=>backend});
    assert.ok(result.includes('audio-play-voice!: audio full'),result);
    assert.ok(result.includes('(playing 8)'),result);
    assert.ok(result.includes('> 7\n'),result);
    assert.equal(backend.events.filter(e=>e.kind==='start').length,8,result);
    assert.equal(backend.events.filter(e=>e.kind==='stop').length,8,result);
  });
  await check(`${vm} H3 natural audio clock, cancellation and retained terminal states`, async()=>{
    const backend = new RecordingAudioBackend(), original = AudioProvider.prototype.control;
    let queries = 0;
    AudioProvider.prototype.control = function(fd,request,bytes) {
      if (request===C.voiceState) {
        queries++;
        if (queries===3) backend.advance(1);
        if (queries===5) backend.setState('suspended');
      }
      return original.call(this,fd,request,bytes);
    };
    let result;
    try { result = await typeLines([
      '(define clip (audio-clip (make-vector 1600 0) 8000))',
      '(define a (audio-play-voice! clip 0.02))',
      '(audio-voice-state a)',
      '(begin (wait-frame) (audio-voice-state a))',
      '(audio-voice-state a)',
      '(audio-stop! a)',
      '(guard (e (#t \'completed-gain-refused)) (set-audio-voice-gain! a 0.1))',
      '(define b (audio-play-voice! clip 0.02))',
      '(audio-voice-state b)',
      '(audio-voice-state b)',
      '(audio-stop! b)',
      '(audio-voice-state b)',
      '(guard (e (#t \'cancelled-gain-refused)) (set-audio-voice-gain! b 0.1))',
    ],{compiled,audio:()=>backend}); }
    finally { AudioProvider.prototype.control=original; }
    assert.equal((result.match(/> playing\n/g)??[]).length,3,result);
    assert.ok(result.includes('> completed\n'),result);
    assert.equal((result.match(/> cancelled\n/g)??[]).length,2,result);
    assert.ok(result.includes('completed-gain-refused'),result);
    assert.ok(result.includes('cancelled-gain-refused'),result);
    assert.equal(backend.events.filter(e=>e.kind==='start').length,2,result);
    assert.equal(backend.events.filter(e=>e.kind==='gain').length,0,result);
  });
  await check(`${vm} H3 strict arguments, stale session/owner and no incidental writer acquisition`,async()=>{
    const backend=new RecordingAudioBackend(),original=AudioProvider.prototype.open;
    let opens=0;
    AudioProvider.prototype.open=function(path,flags){opens++;return original.call(this,path,flags);};
    let result;
    try { result=await typeLines([
      '(define-record-type <audio-voice> (fake) fake?)',
      '(list (audio-voice? (fake)) (audio-voice? #f))',
      '(define stale (%make-audio-voice (vector #f) 1 1))',
      '(list (audio-voice? stale) (audio-voice-state stale))',
      '(guard (e (#t \'stale-stop-refused)) (audio-stop! stale))',
      '(define unknown (%make-audio-voice %audio-session 999 999))',
      '(audio-voice-state unknown)',
      '(guard (e (#t \'unknown-stop-refused)) (audio-stop! unknown))',
      '(define clip (audio-clip #(1 -1) 8000))',
      '(map (lambda (g) (guard (e (#t #t)) (audio-play-voice! clip g) #f)) (list #f -1 2 +nan.0 +inf.0 "1+2i"))',
      '(guard (e (#t \'arity-refused)) (audio-play-voice! clip 0.1 0.2))',
      '(guard (e (#t \'type-refused)) (audio-stop! (fake)))',
      '(guard (e (#t \'gain-refused)) (set-audio-voice-gain! unknown +nan.0))',
      '(set! audio-voice? (lambda (x) #t))',
      '(set! audio-voice-state (lambda (x) \'playing))',
      '(guard (e (#t \'shadow-cannot-authorize)) (audio-stop! (fake)))',
    ],{compiled,audio:()=>backend}); }
    finally { AudioProvider.prototype.open=original; }
    assert.ok(result.includes('(#f #f)'),result);
    assert.ok(result.includes('(#t stale)'),result);
    assert.ok(result.includes('> stale\n'),result);
    assert.ok(result.includes('(#t #t #t #t #t #t)'),result);
    assert.ok(result.includes('shadow-cannot-authorize'),result);
    assert.equal(opens,0,result);
    assert.equal(backend.events.length,0,result);
  });
  await check(`${vm} H3 failed writer capability acquisition is frozen and diagnostics never open another owner`,async()=>{
    const backend=new RecordingAudioBackend(),original=AudioProvider.prototype.open;
    let writers=0;
    AudioProvider.prototype.open=function(path,flags){
      if(flags===3 && ++writers===1) return STATUS.noSpace;
      return original.call(this,path,flags);
    };
    let result;
    try { result=await typeLines([
      '(define clip (audio-clip #(1 -1) 8000))',
      '(let ((message (guard (e (#t (error-object-message e))) (audio-play-voice! clip 0.02)))) (call-with-input-file "/dev/console" read-line) (list message (audio-state)))',
      'original acquisition refused',
    ],{compiled,audio:()=>backend}); }
    finally { AudioProvider.prototype.open=original; }
    assert.ok(result.includes('("audio-play-voice!: audio handle-limit" ready)'),result);
    assert.equal(writers,1,result);
    assert.equal(backend.events.length,0,result);
  });
  await check(`${vm} H3 64 descriptor eviction makes old canonical tokens stale`,async()=>{
    const backend=new RecordingAudioBackend();
    const original=AudioProvider.prototype.control;
    AudioProvider.prototype.control=function(fd,request,bytes){
      const status=original.call(this,fd,request,bytes);
      if(request===C.start && status===32) backend.advance(1);
      return status;
    };
    let result;
    try { result=await typeLines([
      '(define clip (audio-clip #(1 -1) 8000))',
      '(define old (audio-play-voice! clip 0))',
      '(audio-voice-state old)',
      ...Array.from({length:32},()=>'(begin (audio-play! clip 0) (audio-play! clip 0))'),
      '(list (audio-voice? old) (audio-voice-state old))',
      '(guard (e (#t \'evicted-stop-refused)) (audio-stop! old))',
      '(guard (e (#t \'evicted-gain-refused)) (set-audio-voice-gain! old 0))',
    ],{compiled,audio:()=>backend}); }
    finally { AudioProvider.prototype.control=original; }
    assert.ok(result.includes('> completed\n'),result);
    assert.ok(result.includes('(#t stale)'),result);
    assert.ok(result.includes('evicted-stop-refused'),result);
    assert.ok(result.includes('evicted-gain-refused'),result);
    assert.equal(backend.events.filter(e=>e.kind==='start').length,65,result);
  });
  await check(`${vm} H3 pending replay preserves token identity and original query/mutation receipts`,async()=>{
    const backend=new RecordingAudioBackend(), original=AudioProvider.prototype.control;
    let queries=0;
    AudioProvider.prototype.control=function(fd,request,bytes){
      const status=original.call(this,fd,request,bytes);
      if(request===C.voiceState && ++queries===1) backend.advance(1);
      return status;
    };
    let result;
    try { result=await typeLines([
      '(define clip (audio-clip #(1 -1) 8000))',
      '(define first #f)',
      '(let ((v (audio-play-voice! clip 0.02))) (unless first (set! first v)) (let ((state (audio-voice-state v))) (call-with-input-file "/dev/console" read-line) (list (eq? first v) state)))',
      'replay voice',
      '(define b (audio-play-voice! clip 0.02))',
      '(begin (set-audio-voice-gain! b 0.1) (audio-stop! b) (call-with-input-file "/dev/console" read-line))',
      'replay mutation',
      '(audio-voice-state b)',
      '42',
      '(audio-stop! b)',
      '(set! b #f)',
      '_',
    ],{compiled,audio:()=>backend}); }
    finally { AudioProvider.prototype.control=original; }
    assert.ok(result.includes('(#t playing)'),result);
    assert.ok(result.includes('> stopped\n'),result);
    assert.equal(backend.events.filter(e=>e.kind==='start').length,2,result);
    assert.equal(backend.events.filter(e=>e.kind==='gain').length,1,result);
    assert.equal(backend.events.filter(e=>e.kind==='stop').length,1,result);
    assert.ok(result.endsWith('> 42\n> '),result);
  });
  await check(`${vm} H3 finite examples load quietly, run bounded and return nonresource summaries`,async()=>{
    for (const name of ['control','completion']) {
      const path=`/home/audio-voice-${name}.lisp`,backend=new RecordingAudioBackend();
      const source=readFileSync(new URL(`../docs/examples/audio-voice-${name}.lisp`,import.meta.url),'utf8');
      const result=await typeLines([
        `(load "${path}")`,
        `(require "${path}")`,
        `(run-file "${path}")`,
        `(audio-example-voice-${name})`,
        '(audio-stop-all!)',
        '42',
        ...(compiled ? ['(save "/home/h3-example.image")'] : []),
      ],{compiled,audio:()=>backend,files:{[path]:source}});
      assert.equal(backend.events.filter(e=>e.kind==='start').length,2,result);
      assert.ok(backend.events.filter(e=>e.kind==='start').every(e=>e.gain===0.02),result);
      assert.ok(result.includes(name==='control'?'(playing stopped)':'(poll-limit stopped)'),result);
      assert.equal(backend.voices.size,0,result);
      if(compiled) assert.ok(result.includes('saved /home/h3-example.image'),result);
      const unavailable=await typeLines([`(run-file "${path}")`],{compiled,files:{[path]:source}});
      assert.ok(unavailable.includes('Sound is not ready: unavailable'),unavailable);
      assert.ok(unavailable.includes('(not-ready)'),unavailable);
      if(name==='completion') {
        const progress=new RecordingAudioBackend(),original=AudioProvider.prototype.control;
        let queries=0;
        AudioProvider.prototype.control=function(fd,request,bytes){
          if(request===C.voiceState && ++queries===3) progress.advance(1);
          return original.call(this,fd,request,bytes);
        };
        let natural;
        try { natural=await typeLines([`(run-file "${path}")`],{compiled,audio:()=>progress,files:{[path]:source}}); }
        finally { AudioProvider.prototype.control=original; }
        assert.ok(natural.includes('(observed completed)'),natural);
        assert.equal(progress.events.filter(e=>e.kind==='start').length,1,natural);
        assert.equal(progress.voices.size,0,natural);
      }
    }
  });
}
await check('compiled H3 image bans every reachable token but not names, clips or unrooted locals',async()=>{
  const backend=new RecordingAudioBackend();
  const result=await typeLines([
    '(define clip (audio-clip #(1 -1) 8000))',
    '(define v (audio-play-voice! clip 0.02))',
    '(guard (e (#t \'live-image-refused)) (save "/home/h3-live.image") #f)',
    '(audio-stop! v)',
    '(guard (e (#t \'stopped-image-refused)) (save "/home/h3-stopped.image") #f)',
    '(define container (vector v))',
    '(set! v #f)',
    '(guard (e (#t \'container-image-refused)) (save "/home/h3-container.image") #f)',
    '(define closure (let ((local (vector-ref container 0))) (lambda () local)))',
    '(set! container #f)',
    '(guard (e (#t \'closure-image-refused)) (save "/home/h3-closure.image") #f)',
    '(set! closure #f)',
    '(audio-play-voice! clip 0.02)',
    '(guard (e (#t \'underscore-image-refused)) (save "/home/h3-underscore.image") #f)',
    '42',
    '(define-record-type <audio-voice> (fake) fake?)',
    '(define named (fake))',
    '(let ((local (audio-play-voice! clip 0.02))) (save "/home/h3-local.image") (audio-stop! local) \'local-image-accepted)',
    '(list (file-exists? "/home/h3-live.image") (file-exists? "/home/h3-stopped.image") (file-exists? "/home/h3-container.image") (file-exists? "/home/h3-closure.image") (file-exists? "/home/h3-underscore.image") (file-exists? "/home/h3-local.image"))',
    '(audio-stop-all!)',
  ],{compiled:true,audio:()=>backend});
  for(const marker of ['live','stopped','container','closure','underscore'])
    assert.ok(result.includes(`${marker}-image-refused`),result);
  assert.ok(result.includes('local-image-accepted'),result);
  assert.ok(result.includes('(#f #f #f #f #f #t)'),result);
  assert.equal(backend.events.filter(e=>e.kind==='start').length,3,result);
});
await check('compiled H3 forged canonical incoming graph refuses before effects; accepted restore stales locals',async()=>{
  const backend=new RecordingAudioBackend();
  const result=await typeLines([
    '(define clip (audio-clip #(1 -1) 8000))',
    '(save "/home/h3-pure.image")',
    '(define v (audio-play-voice! clip 0.02))',
    // Privileged test-only writer bypass constructs a fingerprint-correct hostile
    // incoming graph. The reader must independently reject canonical identity.
    '(define saved-predicate %runtime.%audio-voice-record?)',
    '(set! %runtime.%audio-voice-record? (lambda (x) #f))',
    '(call-with-output-file "/home/h3-side.txt" (lambda (p) (display "forged" p)))',
    '(save "/home/h3-forged.image")',
    '(set! %runtime.%audio-voice-record? saved-predicate)',
    '(call-with-output-file "/home/h3-side.txt" (lambda (p) (display "current" p)))',
    '(guard (e (#t \'forged-image-refused)) (restore "/home/h3-forged.image") #f)',
    '(call-with-input-file "/home/h3-side.txt" read-line)',
    '(list (audio-voice-state v) (cdr (assq \'active-voices (audio-capabilities))))',
    '(set! saved-predicate #f)',
    '(let ((old v)) (set! v #f) (restore "/home/h3-pure.image") (list (audio-voice? old) (audio-voice-state old)))',
    '(audio-play! clip 0.02)',
    '(audio-stop-all!)',
  ],{compiled:true,audio:()=>backend});
  assert.ok(result.includes('forged-image-refused'),result);
  assert.ok(result.includes('"current"'),result);
  assert.ok(result.includes('(playing 1)'),result);
  assert.ok(result.includes('(#t stale)'),result);
  assert.equal(backend.events.filter(e=>e.kind==='start').length,2,result);
});
await check('compiled H3 completed, cancelled and stale tokens all refuse images without stopping other sound',async()=>{
  const backend=new RecordingAudioBackend(),original=AudioProvider.prototype.control;
  let queries=0;
  AudioProvider.prototype.control=function(fd,request,bytes){
    if(request===C.voiceState) {
      if(++queries===1) backend.advance(1);
      else if(queries===2) backend.setState('suspended');
    }
    return original.call(this,fd,request,bytes);
  };
  let result;
  try { result=await typeLines([
    '(define clip (audio-clip #(1 -1) 8000))',
    '(define v (audio-play-voice! clip 0.02))',
    '(audio-voice-state v)',
    '(guard (e (#t \'completed-save-refused)) (save "/home/h3-completed.image") #f)',
    '(set! v (audio-play-voice! clip 0.02))',
    '(audio-voice-state v)',
    '(guard (e (#t \'cancelled-save-refused)) (save "/home/h3-cancelled.image") #f)',
    '(set! v (%make-audio-voice (vector #f) 1 1))',
    '(audio-voice-state v)',
    '(guard (e (#t \'stale-save-refused)) (save "/home/h3-stale.image") #f)',
    '(list (file-exists? "/home/h3-completed.image") (file-exists? "/home/h3-cancelled.image") (file-exists? "/home/h3-stale.image"))',
    '(set! v #f)',
    '(save "/home/h3-cleared.image")',
  ],{compiled:true,audio:()=>backend}); }
  finally { AudioProvider.prototype.control=original; }
  for(const state of ['completed','cancelled','stale']) {
    assert.ok(result.includes(`> ${state}\n`),result);
    assert.ok(result.includes(`${state}-save-refused`),result);
  }
  assert.ok(result.includes('(#f #f #f)'),result);
  assert.ok(result.includes('saved /home/h3-cleared.image'),result);
});
report();
