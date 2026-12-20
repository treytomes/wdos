import { AUDIO_DEFAULT_MASTER_GAIN, decodeAudioPCM } from '../fs/audio-protocol.js';
import { PCMStream } from './pcm-stream.js';

/**
 * Backends never call Lisp. Completion is an internal resource notification.
 * @typedef {object} AudioBackend
 * @property {() => 'unavailable'|'blocked'|'suspended'|'ready'} state
 * @property {() => number} sampleRate
 * @property {(bytes: Uint8Array, rate: number) => unknown} decode immutable native buffer
 * @property {(buffer: unknown, gain: number, ended: () => void) => {stop:()=>void,gain:(value:number)=>void}} start
 * @property {(changed: () => void) => () => void} observe state changes
 * @property {() => void} close disconnect this Host, not other Hosts
 * @property {(gain:number)=>void} [setMasterGain] configure all current/future voices without activation
 * @property {(rate:number,capacity:number,gain:number,ended:()=>void)=>PCMStream} [stream]
 */

/** No backend is not a successful silent sink. @type {AudioBackend} */
export const unavailableAudioBackend = {
  state: () => 'unavailable', sampleRate: () => 0,
  decode: () => { throw new Error('unavailable'); },
  start: () => { throw new Error('unavailable'); },
  observe: () => () => {}, close: () => {},
};

/** Deterministic adapter: completion follows its explicit audio clock, never VM frames. */
export class RecordingAudioBackend {
  /** @type {'unavailable'|'blocked'|'suspended'|'ready'} */
  status = 'ready';
  time = 0;
  /** @type {Set<() => void>} */
  listeners = new Set();
  /** @type {{kind:string,time:number,gain?:number}[]} */
  events = [];
  /** @type {Set<{buffer:Float32Array,rate:number,gain:number,end:number,ended:()=>void}>} */
  voices = new Set();
  masterGain = AUDIO_DEFAULT_MASTER_GAIN;
  /** @type {Set<PCMStream>} */
  streams = new Set();
  state() { return this.status; }
  sampleRate() { return 48000; }
  /** @param {Uint8Array} bytes PCM @param {number} rate rate */
  decode(bytes, rate) { return { samples: decodeAudioPCM(bytes), rate }; }
  /** @param {unknown} value decoded @param {number} gain gain @param {() => void} ended completion */
  start(value, gain, ended) {
    const data = /** @type {{samples:Float32Array,rate:number}} */ (value);
    const voice = { buffer: data.samples, rate: data.rate, gain, end: this.time + data.samples.length / data.rate, ended };
    this.voices.add(voice); this.events.push({ kind: 'start', time: this.time, gain });
    return {
      stop: () => { if (this.voices.delete(voice)) this.events.push({ kind: 'stop', time: this.time }); },
      gain: (/** @type {number} */ g) => { voice.gain = g; this.events.push({ kind: 'gain', time: this.time, gain: g }); },
    };
  }
  /** @param {number} seconds advance the backend's processing clock */
  advance(seconds) {
    this.time += seconds;
    for (const voice of [...this.voices]) if (voice.end <= this.time) {
      this.voices.delete(voice); voice.ended();
    }
    for (const stream of this.streams) stream.refresh();
  }
  /** @param {number} rate @param {number} capacity @param {number} gain @param {()=>void} ended */
  stream(rate, capacity, gain, ended) {
    const stream = new PCMStream({ rate, capacity, gain, clock: () => this.time,
      ended,released:()=>{this.streams.delete(stream);},
      schedule: (samples, sampleRate, volume, at, done) => {
        const voice = { buffer:samples,rate:sampleRate,gain:volume,end:at+samples.length/sampleRate,ended:done };
        this.voices.add(voice); this.events.push({kind:'stream-chunk',time:at,gain:volume});
        return { stop:()=>{this.voices.delete(voice);},gain:g=>{voice.gain=g;} };
      } });
    this.streams.add(stream); return stream;
  }
  /** @param {number} index sample offset @returns {number} ideal mixer sample */
  mix(index) {
    let sum = 0;
    for (const voice of this.voices) sum += (voice.buffer[index] ?? 0) * voice.gain;
    return Math.max(-1, Math.min(1, sum * this.masterGain));
  }
  /** @param {number} gain */
  setMasterGain(gain) {
    if(!Number.isFinite(gain)||gain<0||gain>16)throw new Error('master gain must be0..16');
    this.masterGain=gain;this.events.push({kind:'master-gain',time:this.time,gain});
  }
  /** @param {'unavailable'|'blocked'|'suspended'|'ready'} state state */
  setState(state) { this.status = state; for (const listener of this.listeners) listener(); }
  /** @param {() => void} listener resource notification */
  observe(listener) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  close() { this.voices.clear(); for (const stream of this.streams) stream.stop(); this.streams.clear(); }
}

/**
 * One page owns the context and activation (automatic only in Tauri).
 * Each Host gets a separate
 * mixer; closing a Host cannot close the page context or another Host's chain.
 */
export class PageAudio {
  /** @type {AudioContext | null} */
  context = null;
  enabled = false;
  fatal = false;
  enableGeneration = 0;
  hidden = false;
  systemSleeping = false;
  desktopStartup = false;
  startupInFlight = false;
  startupDeferred = false;
  /** @type {Set<() => void>} */
  listeners = new Set();
  /** @param {typeof AudioContext | undefined} Context injected native constructor */
  constructor(Context) { this.Context = Context; }
  state() {
    if (this.Context === undefined || this.fatal || this.context?.state === 'closed') return 'unavailable';
    if (this.hidden || this.systemSleeping) return 'suspended';
    if (!this.enabled) return 'blocked';
    return !this.hidden && this.context?.state === 'running' ? 'ready' : 'suspended';
  }
  notify() { for (const fn of this.listeners) fn(); }
  /**
   * Called before VM boot in the native desktop shell only. Browsers stay
   * blocked until explicit activation; a failed native attempt can be retried.
   * @param {boolean} desktop trusted page's native.isTauri() result
   * @returns {Promise<boolean>} whether desktop activation was attempted successfully
   */
  async enableOnStartup(desktop) {
    if (!desktop) return false;
    this.desktopStartup = true;
    this.startupInFlight = true;
    if (this.systemSleeping) this.startupDeferred = true;
    try { await this.enable(); }
    finally { this.startupInFlight = false; }
    return true;
  }
  /** Native desktop startup or trusted button activation; no awaiting first. */
  enable() {
    if (this.systemSleeping) return Promise.reject(new Error('System sleep in progress'));
    if (this.Context === undefined) return Promise.reject(new Error('AudioContext unavailable'));
    if (this.context === null) {
      try { this.context = new this.Context(); }
      catch (error) { this.fatal = true; this.notify(); return Promise.reject(error); }
      this.context.addEventListener('statechange', () => this.notify());
    }
    let pending;
    try { pending = this.context.resume(); }
    catch (error) { return Promise.reject(error); }
    const generation = ++this.enableGeneration;
    return new Promise((resolve, reject) => {
      const deadline = setTimeout(() => {
        if (generation === this.enableGeneration) { this.enableGeneration++; this.notify(); }
        reject(new Error('AudioContext enable timed out'));
      }, 2000);
      pending.then(() => {
        clearTimeout(deadline);
        if (generation !== this.enableGeneration || this.systemSleeping) { reject(new Error('AudioContext enable superseded')); return; }
        if (this.context?.state !== 'running') {
          this.notify(); reject(new Error('AudioContext did not start')); return;
        }
        this.enabled = true; this.notify(); resolve(undefined);
      }, error => { clearTimeout(deadline); reject(error); });
    });
  }
  /** @param {boolean} hidden page policy */
  setHidden(hidden) {
    const changed = this.hidden !== hidden;
    this.hidden = hidden; this.notify();
    if (changed && !hidden) this.resumeAfterSleep();
  }
  /** Independent of visibility. Notifications synchronously cancel every owner.
   * @param {boolean} sleeping native system sleep state */
  setSystemSleeping(sleeping) {
    if (this.systemSleeping === sleeping) return;
    this.systemSleeping = sleeping;
    if (sleeping) {
      this.enableGeneration++;
      if (this.startupInFlight) this.startupDeferred = true;
    }
    this.notify();
    if (!sleeping) this.resumeAfterSleep();
  }
  resumeAfterSleep() {
    if (!this.systemSleeping && !this.hidden && this.desktopStartup
      && (this.enabled || this.startupDeferred)) {
      // Only native startup policy can resume automatically. Never start/rebuild
      // sources; owners require a fresh START even after successful resumption.
      this.startupDeferred = false;
      this.enable().catch(() => this.notify());
    }
  }
  /** @returns {AudioBackend} a fresh Host's bounded chain */
  backend() {
    /** @type {GainNode | null} */
    let mixer = null;
    /** @type {WaveShaperNode | null} */
    let clamp = null;
    let masterGain = AUDIO_DEFAULT_MASTER_GAIN;
    const page = this;
    const ensureMixer = () => {
      const ctx = page.context;
      if (page.state() !== 'ready' || ctx === null) throw new Error('not ready');
      if (mixer === null) {
        mixer = ctx.createGain(); clamp = ctx.createWaveShaper();
        const curve = new Float32Array(65537);
        for (let i = 0; i < curve.length; i++) curve[i] = Math.max(-1, Math.min(1, (i / 32768 - 1) * 8));
        mixer.gain.value = masterGain / 8; clamp.curve = curve; clamp.oversample = 'none';
        mixer.connect(clamp); clamp.connect(ctx.destination);
      }
      return ctx;
    };
    /** @type {Set<PCMStream>} */
    const streams = new Set();
    return {
      state: () => /** @type {ReturnType<AudioBackend['state']>} */ (page.state()),
      sampleRate: () => page.context?.sampleRate ?? 0,
      setMasterGain(gain) {
        if(!Number.isFinite(gain)||gain<0||gain>16)throw new Error('master gain must be0..16');
        if(mixer && page.context)mixer.gain.setValueAtTime(gain/8,page.context.currentTime);
        masterGain=gain;
      },
      decode(bytes, rate) {
        // Staging before activation is supported: allocate decoded float data;
        // the native AudioBuffer is created only at start and reserved by provider.
        return { samples: decodeAudioPCM(bytes), rate, native: null };
      },
      start(value, gain, ended) {
        const ctx = ensureMixer();
        const data = /** @type {{samples:Float32Array,rate:number,native:AudioBuffer|null}} */ (value);
        if (data.native === null) {
          const native = ctx.createBuffer(1, data.samples.length, data.rate);
          native.copyToChannel(new Float32Array(/** @type {ArrayBuffer} */ (data.samples.buffer)), 0);
          data.native = native;
        }
        const source = ctx.createBufferSource();
        let volume;
        try { volume = ctx.createGain(); }
        catch (error) { source.disconnect(); throw error; }
        source.buffer = data.native; volume.gain.value = gain;
        let live = true;
        const disconnect = () => { if (!live) return; live = false; source.onended = null; source.disconnect(); volume.disconnect(); };
        source.onended = () => { if (live) { disconnect(); ended(); } };
        try { source.connect(volume); volume.connect(/** @type {GainNode} */(mixer)); source.start(); }
        catch (error) { disconnect(); throw error; }
        return {
          stop: () => { if (live) { try { source.stop(); } finally { disconnect(); } } },
          gain: g => { if (live) volume.gain.setValueAtTime(g, ctx.currentTime); },
        };
      },
      stream(rate, capacity, gain, ended) {
        const ctx = ensureMixer();
        const stream = new PCMStream({rate,capacity,gain,clock:()=>ctx.currentTime,
          ended,released:()=>{streams.delete(stream);},
          schedule(samples, sampleRate, volume, at, done) {
            const buffer = ctx.createBuffer(1,samples.length,sampleRate);
            buffer.copyToChannel(new Float32Array(samples),0);
            const source = ctx.createBufferSource();
            let level;
            try { level = ctx.createGain(); } catch (error) { source.disconnect(); throw error; }
            source.buffer=buffer;level.gain.value=volume;
            let live=true;
            const disconnect=()=>{if(!live)return;live=false;source.onended=null;source.disconnect();level.disconnect();};
            source.onended=()=>{disconnect();done();};
            try { source.connect(level);level.connect(/** @type {GainNode} */(mixer));source.start(at); }
            catch(error){disconnect();throw error;}
            return {stop:()=>{if(live){try{source.stop();}finally{disconnect();}}},
              gain:g=>{if(live)level.gain.setValueAtTime(g,ctx.currentTime);}};
          }});
        streams.add(stream); return stream;
      },
      observe(fn) { page.listeners.add(fn); return () => { page.listeners.delete(fn); }; },
      close() { for(const stream of streams)stream.stop();streams.clear();mixer?.disconnect(); clamp?.disconnect(); mixer = null; clamp = null; },
    };
  }
}
