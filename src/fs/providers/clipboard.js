import { OPEN, STATUS } from '../status.js';
import { CLIPBOARD_LIMIT, CLIPBOARD_PACKET, CLIPBOARD_CONTROL as OP, CLIPBOARD_STATUS as S, clipboardBytes, clipboardFailure } from '../clipboard.js';
let realmJobs=0;
/** @typedef {{flags:number,upload:Uint8Array|null,at:number,snapshot:Uint8Array|null,offset:number,generation:number}} Handle */
/** Host-owned authority. Close cancels; only COMMIT writes. */
export class ClipboardProvider {
  /** @type {Map<number,Handle>} */ #handles=new Map();
  #next=1;
  #jobs=0;
  /** @type {Handle|null} */ #jobOwner=null;
  #jobGeneration=0;
  /** @type {AbortController|null} */ #abort=null;
  /** @param {()=>import('../clipboard.js').ClipboardBackend} factory */
  constructor(factory) { this.factory=factory; this.backend=factory(); }
  forHost() { return new ClipboardProvider(this.factory); }
  get openHandles() { return this.#handles.size; }
  get pendingJobs() { return this.#jobs; }
  /** @param {string} path @param {number} flags */
  open(path,flags=OPEN.read) {
    if (path!=='' && path!=='/' && path!=='/text') return STATUS.notFound;
    if (flags!==OPEN.read && flags!==(OPEN.read|OPEN.write)) return STATUS.invalid;
    if (this.#handles.size>=8) return STATUS.noSpace;
    const id=this.#next++;
    this.#handles.set(id,{flags,upload:null,at:0,snapshot:null,offset:0,generation:0}); return id;
  }
  /** @param {number} id */
  deviceIdentity(id) { return this.#handles.has(id) ? /** @type {const} */ ('clipboard') : null; }
  /** @param {number} id */
  close(id) {
    const h=this.#handles.get(id); if (!h) return STATUS.badHandle;
    this.#cancel(h); this.#handles.delete(id); return STATUS.ok;
  }
  /** @param {Handle} h */
  #cancel(h) {
    h.generation++; h.upload=null; h.snapshot=null; h.at=0; h.offset=0;
    if (this.#jobOwner===h) this.#abort?.abort();
  }
  cancel() {
    const live=[...this.#handles.values()];
    const active=(this.#jobOwner!==null && live.includes(this.#jobOwner) &&
      this.#jobOwner.generation===this.#jobGeneration) || live.some(h=>h.upload!==null || h.snapshot!==null);
    for (const h of this.#handles.values()) this.#cancel(h);
    return active;
  }
  dispose() { this.cancel(); this.#handles.clear(); }
  /** @param {number} id @param {number} op @param {Uint8Array} packet */
  control(id,op,packet) {
    const h=this.#handles.get(id);
    if (!h) return STATUS.badHandle;
    if (packet.length<8 || packet.length>CLIPBOARD_PACKET) return STATUS.invalid;
    const view=new DataView(packet.buffer,packet.byteOffset,packet.byteLength);
    const version=view.getUint32(0,true), length=view.getUint32(4,true);
    /** @param {number} status @param {number} [n] */
    const reply=(status,n=0) => { packet.fill(0); view.setUint32(0,status,true); view.setUint32(4,n,true); return 8; };
    if (version!==1) return reply(S.invalid);
    if (op===OP.available) return reply(S.ok,this.backend.available ? 1 : 0);
    if (op===OP.cancel) { this.#cancel(h); return reply(S.ok); }
    if ((op===OP.begin || op===OP.chunk || op===OP.commit) && !(h.flags&OPEN.write)) return reply(S.refused);
    if (!this.backend.available) return reply(S.unavailable);
    if (op===OP.begin) {
      if (packet.length!==8 || length>CLIPBOARD_LIMIT) return reply(S.limit);
      if (h.upload || h.snapshot || this.#jobs) return reply(S.busy);
      h.upload=new Uint8Array(length); h.at=0; return reply(S.ok);
    }
    if (op===OP.chunk) {
      if (!h.upload || length!==packet.length-8 || h.at+length>h.upload.length) return reply(S.invalid);
      h.upload.set(packet.subarray(8),h.at); h.at+=length; return reply(S.ok);
    }
    if (op===OP.pull) {
      if (!h.snapshot || length!==0) return reply(S.invalid);
      const bytes=h.snapshot.subarray(h.offset,h.offset+packet.length-8);
      const n=bytes.length;
      reply(S.ok,n); packet.set(bytes,8); h.offset+=n;
      if (h.offset===h.snapshot.length) h.snapshot=null;
      return 8+n;
    }
    if (op!==OP.snapshot && op!==OP.commit) return reply(S.invalid);
    if (packet.length!==8 || length!==0) return reply(S.invalid);
    if (this.#jobs || realmJobs>=4 || (op===OP.snapshot && (h.snapshot || h.upload))) return reply(S.busy);
    let text='';
    if (op===OP.commit) {
      if (!h.upload || h.at!==h.upload.length) return reply(S.invalid);
      try { text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(h.upload); clipboardBytes(text); }
      catch (error) { return reply(clipboardFailure(error)); }
      h.upload=null;
    }
    const generation=h.generation;
    this.#jobs++; realmJobs++; this.#jobOwner=h; this.#jobGeneration=generation; this.#abort=new AbortController();
    // Start exactly here. Neither capability nor staging touches the backend.
    let work;
    try { work=op===OP.snapshot ? this.backend.read(this.#abort.signal) : this.backend.write(text,this.#abort.signal); }
    catch (error) { this.#jobs--; realmJobs--; this.#jobOwner=null; this.#abort=null; return reply(clipboardFailure(error)); }
    return Promise.resolve(work).then(value => {
      if (generation!==h.generation || this.#handles.get(id)!==h) return reply(S.cancelled);
      if (op===OP.snapshot) {
        const bytes=clipboardBytes(value===null ? '' : /** @type {string} */ (value));
        h.snapshot=bytes; h.offset=0; return reply(S.ok,bytes.length);
      }
      return reply(S.ok);
    }).catch(error => reply(generation!==h.generation ? S.cancelled : clipboardFailure(error))).finally(() => {
      this.#jobs--; realmJobs--; this.#jobOwner=null; this.#abort=null;
    });
  }
  read() { return STATUS.invalid; }
  write() { return STATUS.invalid; }
  scan() { return STATUS.notDirectory; }
  seek() { return STATUS.invalid; }
  mkdir() { return STATUS.invalid; }
  remove() { return STATUS.invalid; }
}
