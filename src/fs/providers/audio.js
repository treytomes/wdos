import { OPEN, STATUS } from '../status.js';
import { AUDIO_CONTROL as C, AUDIO_DEFAULT_MASTER_GAIN, AUDIO_LIMIT as L, AUDIO_REASON as R, AUDIO_STATE as S, parseAudioEnvelope } from '../audio-protocol.js';

/** @typedef {{rate:number,count:number,bytes:number}} Metadata */
/** @typedef {{pcm:Uint8Array|null,decoded:unknown,generation:number,refs:number,charge:number}} Clip */
/** @typedef {{id:number,flags:number,directory:boolean,lastOp:number,lastReason:number,staging:{meta:Metadata,pcm:Uint8Array,at:number}|null,clip:Clip|null}} Owner */
/** @typedef {{owner:number,id:number,state:number,reason:number,clip:Clip|null,node:{stop:()=>void,gain:(g:number)=>void}|null,stream?:import('../../os/pcm-stream.js').PCMStream,charge?:number}} Voice */

/**
 * Fixed sound tree. A trusted factory binds a distinct backend/provider to every
 * user view. This module has no browser globals, display dependency or callbacks
 * into the VM. No operation queues playback while unavailable/blocked.
 */
export class AudioProvider {
  /** @param {() => import('../../os/audio-backend.js').AudioBackend} factory fresh Host backend
   * @param {import('../../os/audio-backend.js').AudioBackend} [backend] dormant trusted template or injected backend */
  constructor(factory, backend = factory()) {
    this.factory = factory;
    this.backend = backend;
    /** @type {Map<number, Owner>} */
    this.handles = new Map();
    /** @type {Map<number, Voice>} */
    this.voices = new Map();
    /** @type {Voice[]} */
    this.completed = [];
    this.nextOwner = 1; this.nextClip = 1; this.nextVoice = 1;
    this.charged = 0;
    this.mixerCharge = 0;
    this.masterGain = AUDIO_DEFAULT_MASTER_GAIN;
    this.releaseObserver = this.backend.observe(() => this.reconcile());
  }
  forHost() { return new AudioProvider(this.factory); }
  /** @param {number} handle provider handle @returns {'audio'|null} trusted identity */
  deviceIdentity(handle) { return this.handles.has(handle) ? 'audio' : null; }
  state() { const state = this.backend.state(); if (state !== 'ready') this.cancel(); return state; }
  reconcile() { this.state(); }
  active() { let n = 0; for (const v of this.voices.values()) if (v.state === 1) n++; return n; }
  /** @param {string} path */
  listing(path) {
    return path === '/' ? ['fdefault'] : path === '/default' ? STATUS.notDirectory : STATUS.notFound;
  }

  /** @param {string} path local path @param {number} flags mode */
  open(path, flags) {
    flags ||= OPEN.read;
    if (flags & (OPEN.create | OPEN.truncate)) return STATUS.readOnly;
    if (flags < 1 || flags > 3) return STATUS.invalid;
    if (path !== '/' && path !== '/default') return STATUS.notFound;
    const directory = path === '/';
    if (directory && flags !== OPEN.read) return STATUS.isDirectory;
    const writable = !!(flags & OPEN.write);
    let count = 0;
    for (const owner of this.handles.values()) if (!!(owner.flags & OPEN.write) === writable) count++;
    if (count >= (writable ? L.owners : L.readers) || this.nextOwner > 0xffffffff) return STATUS.noSpace;
    const id = this.nextOwner++;
    this.handles.set(id, { id, flags, directory, lastOp: 0, lastReason: 0, staging: null, clip: null });
    return id;
  }
  /** @param {number} handle owner */
  close(handle) {
    const owner = this.handles.get(handle);
    if (!owner) return STATUS.badHandle;
    this.stopOwner(owner, 3, 0);
    this.abort(owner); this.dropCurrent(owner);
    this.handles.delete(handle);
    for (const [id, voice] of this.voices) if (voice.owner === handle) this.voices.delete(id);
    this.completed = this.completed.filter(v => v.owner !== handle);
    return 0;
  }
  /** @param {Owner} owner owner @param {number} op local request @param {number} reason reason @param {number} status status */
  result(owner, op, reason, status) { owner.lastOp = op; owner.lastReason = reason; return status; }
  /** @param {number} bytes reservation */
  reserve(bytes) { if (this.charged + bytes > L.media) return false; this.charged += bytes; return true; }
  /** @param {Owner} owner owner */
  abort(owner) { if (owner.staging) { this.charged -= owner.staging.pcm.length; owner.staging = null; } }
  /** @param {Clip} clip clip */
  releaseClip(clip) { if (--clip.refs === 0) { this.charged -= clip.charge; clip.charge = 0; clip.decoded = null; } }
  /** @param {Owner} owner owner */
  dropCurrent(owner) {
    const clip = owner.clip;
    if (!clip) return;
    if (clip.pcm) { this.charged -= clip.pcm.length; clip.charge -= clip.pcm.length; clip.pcm = null; }
    this.releaseClip(clip); owner.clip = null;
  }
  /** @param {number} handle owner @param {Uint8Array} bytes raw finite upload */
  write(handle, bytes) {
    const owner = this.handles.get(handle);
    if (!owner) return STATUS.badHandle;
    if (owner.directory) return STATUS.isDirectory;
    if (!(owner.flags & OPEN.write)) return this.result(owner,11,R.malformed,STATUS.invalid);
    const stage = owner.staging;
    if (bytes.length === 0) return 0;
    if (!stage || bytes.length % 2 || bytes.length > L.write || bytes.length > stage.pcm.length - stage.at)
      return this.result(owner, 11, R.malformed, STATUS.invalid);
    stage.pcm.set(bytes, stage.at); stage.at += bytes.length;
    return this.result(owner, 11, R.ok, bytes.length);
  }
  /** @param {number} handle owner @param {Uint8Array} _bytes unsupported capture */
  read(handle, _bytes) { const o = this.handles.get(handle); return !o ? STATUS.badHandle : o.directory ? STATUS.isDirectory : STATUS.invalid; }
  /** @param {number} handle owner @param {number} _offset unsupported @param {number} _whence unsupported */
  seek(handle, _offset, _whence) { return this.read(handle, new Uint8Array(0)); }
  /** @param {number} handle owner @param {number} index entry @param {Uint8Array} bytes destination */
  scan(handle, index, bytes) {
    const owner = this.handles.get(handle);
    if (!owner) return STATUS.badHandle;
    if (!owner.directory) return STATUS.notDirectory;
    if (!Number.isInteger(index) || index < 0) return STATUS.invalid;
    const name = ['.', '..', 'default'][index];
    if (name === undefined) return 0;
    if (bytes.length < name.length) return STATUS.invalid;
    bytes.set([...name].map(c => c.charCodeAt(0))); return name.length;
  }
  /** @param {string} _path device entries cannot be made */
  mkdir(_path) { return STATUS.readOnly; }
  /** @param {string} _path device entries cannot be removed */
  remove(_path) { return STATUS.readOnly; }
  /** @param {Voice} voice voice @param {number} state terminal state @param {number} reason completion reason */
  finish(voice, state, reason) {
    if (voice.state !== 1) return;
    voice.state = state; voice.reason = reason;
    const node = voice.node; voice.node = null;
    if (state !== 2) { try { node?.stop(); } catch { /* logical cancellation wins */ } }
    if (voice.clip) { this.releaseClip(voice.clip); voice.clip = null; }
    if (voice.charge) { this.charged -= voice.charge; voice.charge = 0; }
    this.completed.push(voice);
    if (this.completed.length > L.completions) {
      const oldest = this.completed.shift();
      if (oldest) this.voices.delete(oldest.id);
    }
    if (this.active() === 0 && this.mixerCharge !== 0) {
      this.backend.close(); this.charged -= this.mixerCharge; this.mixerCharge = 0;
    }
  }
  /** @param {Owner} owner owner @param {number} state terminal state @param {number} reason reason */
  stopOwner(owner, state, reason) { for (const voice of this.voices.values()) if (voice.owner === owner.id) this.finish(voice, state, reason); }
  cancel() { for (const voice of this.voices.values()) this.finish(voice, 4, 1); }
  dispose() { for (const handle of [...this.handles.keys()]) this.close(handle); this.releaseObserver(); this.backend.close(); }
  /** @param {number} handle owner @param {number} request local operation @param {Uint8Array} bytes packet */
  control(handle, request, bytes) {
    const owner = this.handles.get(handle);
    if (!owner) return STATUS.badHandle;
    if (owner.directory && request !== C.capabilities) return STATUS.isDirectory;
    const query = (/** @type {number[]} */ ([C.capabilities, C.state, C.lastResult, C.voiceState, C.masterGain,C.streamState])).includes(request);
    if (!(owner.flags & (query ? OPEN.read : OPEN.write))) return this.result(owner,request,R.malformed,STATUS.invalid);
    const bad = () => this.result(owner, request, R.malformed, STATUS.invalid);
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const sizes = new Map(/** @type {[number,number][]} */ ([[C.capabilities,128],[C.state,16],[C.lastResult,16],[C.abort,8],[C.commit,16],
      [C.start,32],[C.voiceState,24],[C.stop,16],[C.setGain,24],[C.stopAll,8],[C.masterGain,16],[C.setMasterGain,16],
      [C.streamOpen,32],[C.streamState,40],[C.streamFinish,16],[C.streamStart,16]]));
    if (request !== C.begin) {
      if ((request === C.streamWrite ? bytes.length < 18 || bytes.length > 16+L.streamChunk*2 || bytes.length%2!==0 : sizes.get(request) !== bytes.length) ||
          v.getUint16(0,true) !== 1 || v.getUint16(2,true) !== bytes.length || v.getUint32(4,true) !== 0) return bad();
      const nonzero = (/** @type {number} */ from, /** @type {number} */ to) => bytes.subarray(from,to).some(b => b !== 0);
      if ((request === C.capabilities || request === C.state || request === C.lastResult || request === C.commit || request===C.masterGain) && nonzero(8,bytes.length)) return bad();
      if (request === C.start && (v.getUint32(12,true) || nonzero(24,32))) return bad();
      if (request === C.voiceState && nonzero(16,24)) return bad();
      if (request === C.streamState && nonzero(16,40)) return bad();
      if (request === C.streamOpen && nonzero(24,32)) return bad();
    }
    if (request === C.lastResult) { v.setUint32(8,owner.lastOp,true); v.setUint32(12,owner.lastReason,true); return bytes.length; }
    if(request===C.masterGain){v.setFloat64(8,this.masterGain,true);return 16;}
    if(request===C.setMasterGain){
      const gain=v.getFloat64(8,true);
      if(!Number.isFinite(gain)||gain<0||gain>16)return bad();
      if(!this.backend.setMasterGain)return this.result(owner,request,R.unsupported,STATUS.invalid);
      try{this.backend.setMasterGain(gain);}catch{return this.result(owner,request,R.unsupported,STATUS.invalid);}
      this.masterGain=gain;return this.result(owner,request,R.ok,16);
    }
    if (request === C.capabilities || request === C.state) {
      const state = S[this.state()];
      if (request === C.state) { v.setUint32(8,state,true); v.setUint32(12,this.active(),true); }
      else {
        // Informational longest duration at minimum rate; not a rate-independent
        // validation ceiling. Current occupancy can reduce available capacity.
        const fields = [state,1,1,L.minimumRate,L.maximumRate,Math.floor(1000*L.frames/L.minimumRate),L.frames,L.bytes,L.voices,L.owners,L.readers,L.media,
          this.charged,L.write,8,this.backend.sampleRate(),owner.directory?0:owner.id,this.active()];
        fields.forEach((n,i) => v.setUint32(8+i*4,n,true));
        [this.backend.stream?1:0,L.streamCapacity,L.streamChunk,64].forEach((n,i)=>v.setUint32(80+i*4,n,true));
      }
      return bytes.length;
    }
    if (request === C.abort) { this.abort(owner); return this.result(owner,request,R.ok,0); }
    if (request === C.stopAll) { this.stopOwner(owner,3,0); return this.result(owner,request,R.ok,0); }
    if (request === C.streamOpen) {
      const rate=v.getUint32(8,true),capacity=v.getUint32(12,true),gain=v.getFloat64(16,true);
      if(rate<L.minimumRate||rate>L.maximumRate||capacity<1920||capacity>L.streamCapacity||!Number.isFinite(gain)||gain<0||gain>1)return bad();
      if(!this.backend.stream)return this.result(owner,request,R.unsupported,STATUS.invalid);
      const state=this.state();
      if(state!=='ready')return this.result(owner,request,R[state],state==='unavailable'?STATUS.invalid:STATUS.busy);
      if(this.active()>=L.voices||this.nextVoice>0xffffffff)return this.result(owner,request,R.full,STATUS.noSpace);
      const charge=capacity*14, mixer=this.mixerCharge===0?L.mixer:0;
      if(!this.reserve(charge+mixer))return this.result(owner,request,R.mediaLimit,STATUS.noSpace);
      this.mixerCharge+=mixer;
      const id=this.nextVoice++;
      /** @type {Voice} */
      const voice={owner:owner.id,id,state:1,reason:0,clip:null,node:null,charge};
      this.voices.set(id,voice);
      try {
        voice.stream=this.backend.stream(rate,capacity,gain,()=>{
          if(this.handles.get(handle)===owner&&this.voices.get(id)===voice)this.finish(voice,2,0);
        });
        voice.node=voice.stream;
      } catch {
        this.voices.delete(id);this.charged-=charge;
        if(this.active()===0){this.backend.close();this.charged-=this.mixerCharge;this.mixerCharge=0;}
        return this.result(owner,request,R.unsupported,STATUS.invalid);
      }
      v.setUint32(24,owner.id,true);v.setUint32(28,id,true);
      return this.result(owner,request,R.ok,32);
    }
    if (request === C.begin) {
      const meta = parseAudioEnvelope(bytes);
      if (!meta) {
        if (bytes.length === 32 && bytes[0] === 87 && bytes[1] === 68 && bytes[2] === 65 && bytes[3] === 49 &&
            v.getUint16(4,true) === 1 && v.getUint16(6,true) === 32 &&
            (v.getUint32(8,true) < 8000 || v.getUint32(8,true) > 48000 || v.getUint16(12,true) !== 1 || v.getUint16(14,true) !== 1))
          return this.result(owner,request,R.unsupported,STATUS.invalid);
        return bad();
      }
      if (owner.staging) return bad();
      if (this.state() === 'unavailable') return this.result(owner,request,R.unavailable,STATUS.invalid);
      if (!this.reserve(meta.bytes)) return this.result(owner,request,R.mediaLimit,STATUS.noSpace);
      try { owner.staging = { meta:Object.freeze(meta), pcm:new Uint8Array(meta.bytes), at:0 }; }
      catch { this.charged -= meta.bytes; return this.result(owner,request,R.mediaLimit,STATUS.noSpace); }
      return this.result(owner,request,R.ok,0);
    }
    if (request === C.commit) {
      const stage = owner.staging;
      if (!stage || stage.at !== stage.meta.bytes) return bad();
      if (this.state() === 'unavailable') return this.result(owner,request,R.unavailable,STATUS.invalid);
      // Conservative reservation: decoded plane + possible native plane and
      // decode scratch. Adapters may share; never undercharge hidden copies.
      const permanent = stage.meta.count * 8, scratch = stage.meta.count * 4;
      if (this.nextClip > 0xffffffff) return this.result(owner,request,R.full,STATUS.noSpace);
      if (!this.reserve(permanent+scratch)) return this.result(owner,request,R.mediaLimit,STATUS.noSpace);
      let decoded;
      try { decoded = this.backend.decode(stage.pcm,stage.meta.rate); }
      catch { this.charged -= permanent+scratch; return this.result(owner,request,R.unsupported,STATUS.invalid); }
      this.charged -= scratch;
      const clip = { pcm:stage.pcm, decoded, generation:this.nextClip++, refs:1, charge:stage.meta.bytes+permanent };
      this.dropCurrent(owner); owner.clip = clip; owner.staging = null;
      v.setUint32(8,clip.generation,true);
      return this.result(owner,request,R.ok,16);
    }
    if (request === C.start) {
      const clip = owner.clip, gain = v.getFloat64(16,true);
      if (!clip || clip.generation !== v.getUint32(8,true)) return this.result(owner,request,R.stale,STATUS.invalid);
      if (!Number.isFinite(gain) || gain < 0 || gain > 1) return bad();
      const state = this.state();
      if (state !== 'ready') return this.result(owner,request,R[state],state === 'unavailable' ? STATUS.invalid : STATUS.busy);
      if (this.active() >= L.voices || this.nextVoice > 0xffffffff) return this.result(owner,request,R.full,STATUS.noSpace);
      if (this.mixerCharge === 0) {
        if (!this.reserve(L.mixer)) return this.result(owner,request,R.mediaLimit,STATUS.noSpace);
        this.mixerCharge = L.mixer;
      }
      const id = this.nextVoice++;
      /** @type {Voice} */
      const voice = { owner:owner.id,id,state:1,reason:0,clip,node:null };
      clip.refs++; this.voices.set(id,voice);
      try { voice.node = this.backend.start(clip.decoded,gain,() => {
        if (this.handles.get(handle) === owner && this.voices.get(id) === voice) this.finish(voice,2,0);
      }); }
      catch {
        this.voices.delete(id); this.releaseClip(clip);
        if (this.active() === 0) { this.backend.close(); this.charged -= this.mixerCharge; this.mixerCharge = 0; }
        return this.result(owner,request,R.unsupported,STATUS.invalid);
      }
      v.setUint32(24,id,true);
      return this.result(owner,request,R.ok,32);
    }
    const voice = this.voices.get(v.getUint32(12,true));
    if (!voice || v.getUint32(8,true) !== owner.id || voice.owner !== owner.id) return this.result(owner,request,R.stale,STATUS.invalid);
    this.reconcile();
    if(request===C.streamState||request===C.streamWrite||request===C.streamFinish||request===C.streamStart){
      if(!voice.stream)return this.result(owner,request,R.stale,STATUS.invalid);
      if(request===C.streamState){
        const snapshot=voice.stream.snapshot();
        [voice.state===1?(voice.stream.finishing?5:voice.stream.started?1:6):voice.state,snapshot.queued,snapshot.free,snapshot.underruns,snapshot.played,snapshot.chunks].forEach((n,i)=>v.setUint32(16+i*4,Math.min(n,0xffffffff),true));
        return 40;
      }
      if(voice.state!==1)return this.result(owner,request,R.stale,STATUS.invalid);
      try{
        if(request===C.streamFinish){voice.stream.finish();return this.result(owner,request,R.ok,0);}
        if(request===C.streamStart){voice.stream.start();return this.result(owner,request,R.ok,0);}
        if(!voice.stream.write(bytes.subarray(16)))return this.result(owner,request,R.full,STATUS.busy);
        return this.result(owner,request,R.ok,bytes.length);
      }catch{
        if(voice.stream.closed)this.finish(voice,4,R.unsupported);
        return this.result(owner,request,R.unsupported,STATUS.invalid);
      }
    }
    if (request === C.voiceState) { v.setUint32(16,voice.state,true); v.setUint32(20,voice.reason,true); return 24; }
    if (request === C.stop) { this.finish(voice,3,0); return this.result(owner,request,R.ok,0); }
    if (request === C.setGain) {
      const gain = v.getFloat64(16,true);
      if (!Number.isFinite(gain) || gain < 0 || gain > 1) return bad();
      if (voice.state !== 1) return this.result(owner,request,R.stale,STATUS.invalid);
      try { voice.node?.gain(gain); } catch { return this.result(owner,request,R.unsupported,STATUS.invalid); }
      return this.result(owner,request,R.ok,0);
    }
    return bad();
  }
}
