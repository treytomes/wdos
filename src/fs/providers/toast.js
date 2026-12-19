import { OPEN, STATUS } from '../status.js';
import { TOAST_PACKET, toastMessage } from '../toast.js';
/** Per-Host staged requests. Newline commits, close only cancels incomplete data. */
export class ToastProvider {
  /** @type {Map<number,{bytes:Uint8Array,done:boolean}>} */ handles=new Map();
  next=1;
  /** @param {()=>import('../toast.js').ToastBackend|null} factory */
  constructor(factory) {this.factory=factory;this.backend=factory();}
  forHost(){return new ToastProvider(this.factory);}
  /** @param {number} id */
  deviceIdentity(id){return this.handles.has(id)?/** @type {const} */('toast'):null;}
  /** @param {string} path @param {number} flags */
  open(path,flags) {
    if(path!==''&&path!=='/')return STATUS.notFound;
    if((flags&OPEN.write)===0 || flags&OPEN.read)return STATUS.invalid;
    if(!this.backend)return STATUS.notFound;
    if(this.handles.size>=8)return STATUS.noSpace;
    const id=this.next++;this.handles.set(id,{bytes:new Uint8Array(),done:false});return id;
  }
  /** @param {number} id @param {Uint8Array} bytes */
  write(id,bytes) {
    const h=this.handles.get(id);if(!h)return STATUS.badHandle;
    if(h.done)return STATUS.invalid;
    if(h.bytes.length+bytes.length>TOAST_PACKET)return STATUS.noSpace;
    const next=new Uint8Array(h.bytes.length+bytes.length);next.set(h.bytes);next.set(bytes,h.bytes.length);
    const end=next.indexOf(10);
    if(end<0){h.bytes=next;return bytes.length;}
    h.done=true;h.bytes=new Uint8Array();
    if(end!==next.length-1)return STATUS.invalid;
    try {
      const packet=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(next.subarray(0,end)));
      if(!Array.isArray(packet)||packet.length!==4||packet[0]!==1)return STATUS.invalid;
      const level=['info','warning','error'].indexOf(packet[2]);
      const m=toastMessage(packet[1],level,packet[3]);
      return this.backend?.post(m.text,m.level,m.duration)?bytes.length:STATUS.busy;
    }catch{return STATUS.invalid;}
  }
  /** Native trusted messages share exactly the same backend/validation. */
  post(/** @type {string} */text,/** @type {number} */level,/** @type {number} */duration){
    try{const m=toastMessage(text,level,duration);return this.backend?.post(m.text,m.level,m.duration)?STATUS.ok:STATUS.busy;}
    catch{return STATUS.invalid;}
  }
  /** @param {number} id */
  close(id){return this.handles.delete(id)?STATUS.ok:STATUS.badHandle;}
  reset(){this.handles.clear();this.backend?.clear();}
  read(){return STATUS.invalid;} seek(){return STATUS.invalid;} scan(){return STATUS.notDirectory;}
  mkdir(){return STATUS.invalid;} remove(){return STATUS.invalid;}
}
