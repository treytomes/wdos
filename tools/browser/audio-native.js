// Developer-only fixture: not part of the user's Lisp examples or offline shell.
import { PageAudio } from '../../src/os/audio-backend.js';
import { AudioProvider } from '../../src/fs/providers/audio.js';
import { AUDIO_CONTROL as C, audioEnvelope, audioPacket } from '../../src/fs/audio-protocol.js';

const page=new PageAudio(globalThis.AudioContext);
const provider=new AudioProvider(()=>page.backend());
const owner=provider.open('/default',3);
const status=document.getElementById('status');
let generation=0;
let clipSeconds=0;
const report=()=> {
  if(status) status.textContent=JSON.stringify({
    state:page.state(),contextRate:page.context?.sampleRate??null,
    active:provider.active(),charged:provider.charged,
  },null,2);
};
page.listeners.add(report);
document.getElementById('enable')?.addEventListener('click',event=>{
  if(!event.isTrusted) return;
  const pending=page.enable();
  pending.then(report,report);
});
/** @param {number} seconds finite clip duration */
function commit(seconds) {
  const rate=22050,count=Math.round(rate*seconds),pcm=new Uint8Array(count*2),view=new DataView(pcm.buffer);
  for(let i=0;i<count;i++) view.setInt16(i*2,Math.round(30000*Math.sin(2*Math.PI*440*i/rate)),true);
  if(provider.control(owner,C.begin,audioEnvelope(rate,count))!==0) throw new Error('BEGIN refused');
  for(let at=0;at<pcm.length;at+=3840) {
    const bytes=pcm.subarray(at,at+3840);
    if(provider.write(owner,bytes)!==bytes.length) throw new Error('write refused');
  }
  const reply=audioPacket(16);
  if(provider.control(owner,C.commit,reply)!==16) throw new Error('COMMIT refused');
  generation=new DataView(reply.buffer).getUint32(8,true);
  clipSeconds=seconds;
}
/** @param {number} count voices */
function play(count,seconds=0.2,gain=count===1?0.1:0.02) {
  try {
    if(page.state()!=='ready') throw new Error('Enable sound genuinely first');
    if(generation===0||clipSeconds!==seconds) commit(seconds);
    for(let i=0;i<count;i++) {
      const packet=audioPacket(32),view=new DataView(packet.buffer);
      view.setUint32(8,generation,true);view.setFloat64(16,gain,true);
      if(provider.control(owner,C.start,packet)!==32) throw new Error('START refused');
    }
    report();
  } catch(error) { report(); if(status) status.textContent+=`\n${String(error)}`; }
}
document.getElementById('one')?.addEventListener('click',()=>play(1));
document.getElementById('eight')?.addEventListener('click',()=>play(8));
document.getElementById('long')?.addEventListener('click',()=>play(1,3,0.05));
document.getElementById('stop')?.addEventListener('click',()=>{provider.control(owner,C.stopAll,audioPacket(8));report();});
document.getElementById('refresh')?.addEventListener('click',report);
document.addEventListener('visibilitychange',()=>{page.setHidden(document.hidden);report();});
window.addEventListener('pagehide',()=>{page.setHidden(true);report();});
window.addEventListener('pageshow',()=>{page.setHidden(document.hidden);report();});
report();
