import { deviceListing } from '../listing.js';
/** Bounded per-Host raw DEFLATE/CRC sessions over ordinary binary ports. */
import { Inflate } from '../inflate.js';
import { OPEN, STATUS } from '../status.js';
/** @typedef {{id:number,refs:number,decoder:Inflate|null,error:string,chunk:Uint8Array|null,at:number,dataOpened:boolean,outputOpened:boolean}} Session */
/** @typedef {{kind:string,flags:number,offset:number,session:Session|null}} Handle */
export class InflateProvider {
  /** @type {Map<number,Session>} */ #sessions=new Map();
  /** @type {Map<number,Handle>} */ #handles=new Map();
  #next=1;
  #nextSession=1;
  forHost() { return new InflateProvider(); }
  get openHandles() { return this.#handles.size; }
  get openSessions() { return this.#sessions.size; }
  /** @param {string} kind @param {number} flags @param {Session|null} [session] */
  #handle(kind,flags,session=null) {
    const id=this.#next++;
    if (session) session.refs++;
    this.#handles.set(id,{kind,flags,offset:0,session}); return id;
  }
  /** @param {string} path */
  listing(path) {
    return deviceListing(path.split('/').filter(Boolean), this.#sessions.keys(), ['config','data','output','status','error']);
  }

  /** @param {string} path @param {number} [flags] */
  open(path,flags=OPEN.read) {
    if (!Number.isInteger(flags) || flags<1 || (flags&15)!==flags || !(flags&3)) return STATUS.invalid;
    if (this.#handles.size>=256) return STATUS.noSpace;
    const parts=path.replace(/^\/+|\/+$/gu,'').split('/');
    if (path==='/' || path==='') return flags&OPEN.write ? STATUS.isDirectory : this.#handle('root',flags);
    if (parts[0]==='clone' && parts.length===1) {
      if (!(flags&OPEN.read)) return STATUS.invalid;
      if (this.#sessions.size>=16) return STATUS.noSpace;
      const session={id:this.#nextSession++,refs:0,decoder:null,error:'',chunk:null,at:0,dataOpened:false,outputOpened:false};
      this.#sessions.set(session.id,session); return this.#handle('clone',flags,session);
    }
    if (!/^[1-9][0-9]*$/u.test(parts[0] ?? '')) return STATUS.notFound;
    const session=this.#sessions.get(Number(parts[0]));
    if (!session) return STATUS.notFound;
    if (parts.length===1) return flags&OPEN.write ? STATUS.isDirectory : this.#handle('folder',flags,session);
    if (parts.length!==2) return STATUS.notDirectory;
    const kind=parts[1] ?? '';
    if (kind==='config' || kind==='data') {
      if (!(flags&OPEN.write) || session.error) return STATUS.invalid;
      if (kind==='config' && session.decoder) return STATUS.invalid;
      if (kind==='data') {
        if (!session.decoder || session.dataOpened) return STATUS.invalid;
        session.dataOpened=true;
      }
    } else if (kind==='output' || kind==='status' || kind==='error') {
      if (!(flags&OPEN.read) || flags&OPEN.write) return STATUS.invalid;
      if (kind==='output') {
        if (!session.decoder || session.outputOpened) return STATUS.invalid;
        session.outputOpened=true;
      }
    } else return STATUS.notFound;
    return this.#handle(kind,flags,session);
  }
  /** @param {number} id */
  close(id) {
    const handle=this.#handles.get(id); if (!handle) return STATUS.badHandle;
    this.#handles.delete(id);
    if (handle.session && --handle.session.refs===0) this.#sessions.delete(handle.session.id);
    return STATUS.ok;
  }
  /** @param {number} id @param {Uint8Array} bytes */
  write(id,bytes) {
    const handle=this.#handles.get(id); if (!handle) return STATUS.badHandle;
    const session=handle.session;
    if (!session || !(handle.flags&OPEN.write) || session.error) return STATUS.invalid;
    if (handle.kind==='config') {
      if (session.decoder || bytes.length!==20) return STATUS.invalid;
      const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
      try {
        session.decoder=new Inflate({method:view.getUint32(0,true),compressed:view.getUint32(4,true),
          expected:view.getUint32(8,true),crc:view.getUint32(12,true),limit:view.getUint32(16,true)});
      } catch { return STATUS.invalid; } // invalid configuration is atomic/retryable
      return bytes.length;
    }
    if (handle.kind!=='data' || !session.decoder) return STATUS.invalid;
    if (!session.decoder.canWrite || session.chunk) return STATUS.busy;
    if (bytes.length>65536) return STATUS.noSpace;
    try { session.decoder.write(bytes); return bytes.length; }
    catch (error) { session.error=error instanceof Error ? error.message : 'payload error'; return STATUS.invalid; }
  }
  /** @param {number} id @param {Uint8Array} buffer */
  read(id,buffer) {
    const handle=this.#handles.get(id); if (!handle) return STATUS.badHandle;
    if (!(handle.flags&OPEN.read)) return STATUS.invalid;
    if (handle.kind==='root' || handle.kind==='folder') return STATUS.isDirectory;
    const session=handle.session; if (!session) return STATUS.invalid;
    if (handle.kind==='output') {
      if (!buffer.length) return 0;
      if (session.error || !session.decoder) return STATUS.invalid;
      try {
        if (!session.chunk) { session.chunk=session.decoder.pull(); session.at=0; }
      } catch (error) {
        session.error=error instanceof Error ? error.message : 'payload error'; return STATUS.invalid;
      }
      if (!session.chunk) return 0; // drain boundary, not a certificate of completion
      const count=Math.min(buffer.length,session.chunk.length-session.at);
      buffer.set(session.chunk.subarray(session.at,session.at+count)); session.at+=count;
      if (session.at===session.chunk.length) session.chunk=null;
      return count;
    }
    const text=handle.kind==='clone' ? String(session.id) : handle.kind==='error' ? session.error :
      handle.kind==='status' ? session.error ? 'failed' : session.decoder?.done ? 'done' : 'need-input' : null;
    if (text===null) return STATUS.invalid;
    const bytes=new TextEncoder().encode(text), count=Math.min(buffer.length,Math.max(0,bytes.length-handle.offset));
    buffer.set(bytes.subarray(handle.offset,handle.offset+count)); handle.offset+=count; return count;
  }
  /** @param {number} id @param {number} index @param {Uint8Array} buffer */
  scan(id,index,buffer) {
    const handle=this.#handles.get(id); if (!handle) return STATUS.badHandle;
    if (!Number.isSafeInteger(index) || index<0) return STATUS.invalid;
    const names=handle.kind==='root' ? ['.','..','clone',...Array.from(this.#sessions.keys(),String)] :
      handle.kind==='folder' ? ['.','..','config','data','output','status','error'] : null;
    if (!names) return STATUS.notDirectory;
    const name=names[index]; if (name===undefined) return 0;
    const bytes=new TextEncoder().encode(name), count=Math.min(bytes.length,buffer.length);
    buffer.set(bytes.subarray(0,count)); return count;
  }
  seek() { return STATUS.invalid; }
  mkdir() { return STATUS.invalid; }
  remove() { return STATUS.invalid; }
}
