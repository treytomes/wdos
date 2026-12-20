import { decodeAudioPCM } from '../fs/audio-protocol.js';

/**
 * Bounded audio-clock queue. No timers, VM callbacks, frame pacing or unbounded
 * history. Native source callbacks only reclaim resources/announce final drain.
 */
export class PCMStream {
  /** @param {{rate:number,capacity:number,gain:number,clock:()=>number,
   * schedule:(samples:Float32Array,rate:number,gain:number,at:number,ended:()=>void)=>{stop:()=>void,gain:(g:number)=>void},
   * ended:()=>void,released?:()=>void}} options */
  constructor(options) {
    this.options = options;
    /** @type {{count:number,end:number,samples:Float32Array|null,node:{stop:()=>void,gain:(g:number)=>void}|null}[]} */
    this.queue = [];
    this.tail = 0; this.started = false; this.starved = false;
    this.underruns = 0; this.played = 0;
    this.gainValue = options.gain; this.finishing = false; this.closed = false;
  }
  refresh() {
    const now = this.options.clock();
    while (this.started && this.queue.length && /** @type {NonNullable<typeof this.queue[0]>} */(this.queue[0]).end <= now) {
      const item = this.queue.shift();
      if (item) { this.played = Math.min(0xffffffff,this.played+item.count); item.node?.stop(); }
    }
    if (!this.closed && this.started && !this.finishing && now > this.tail && !this.starved) {
      this.underruns=Math.min(0xffffffff,this.underruns+1); this.starved = true;
    }
    if (!this.closed && this.finishing && this.queue.length === 0) {
      this.closed = true; this.options.released?.(); this.options.ended();
    }
  }
  snapshot() {
    this.refresh();
    const queued = this.queue.reduce((sum, item) => sum + item.count, 0);
    return { queued, free: this.options.capacity - queued, underruns: this.underruns,
      played: this.played, chunks: this.queue.length };
  }
  /** Atomic acceptance: false means zero samples consumed.
   * @param {Uint8Array} bytes validated s16-le */
  write(bytes) {
    const state = this.snapshot(), count = bytes.length / 2;
    if (this.closed || this.finishing) throw new Error('stream closed');
    if (count > state.free || this.queue.length >= 64) return false;
    const samples=decodeAudioPCM(bytes);
    if(!this.started)this.queue.push({count,end:0,node:null,samples});
    else {
      const now = this.options.clock(),at = now > this.tail ? now + 0.02 : this.tail;
      const end = at + count / this.options.rate;
      const node = this.options.schedule(samples, this.options.rate, this.gainValue, at, () => this.refresh());
      this.queue.push({ count, end, node, samples:null });this.tail=end;
    }
    this.starved = false;
    return true;
  }
  start() {
    if(this.closed)throw new Error('stream closed');
    if(this.started)return;
    if(this.queue.length===0)throw new Error('prefill required');
    let at=this.options.clock()+0.02;
    try{
      for(const item of this.queue){
        item.node=this.options.schedule(/** @type {Float32Array} */(item.samples),this.options.rate,this.gainValue,at,()=>this.refresh());
        item.samples=null;item.end=at+item.count/this.options.rate;at=item.end;
      }
    }catch(error){this.stop();throw error;}
    this.started=true;this.tail=at;
  }
  finish() {
    if(!this.started&&this.queue.length)this.start();
    this.finishing = true; this.refresh();
  }
  stop() {
    if (!this.closed) this.options.released?.();
    this.closed = true;
    let failure;
    for (const item of this.queue) {
      try { item.node?.stop(); } catch (error) { failure ??= error; }
    }
    this.queue.length = 0;
    if (failure) throw failure;
  }
  /** @param {number} gain */
  gain(gain) { this.gainValue = gain; for (const item of this.queue) item.node?.gain(gain); }
}
