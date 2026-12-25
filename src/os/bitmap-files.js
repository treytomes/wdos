/** One bounded private file/codec transaction per Host. No VM byte-by-byte I/O. */
import { OPEN, STATUS } from '../fs/status.js';
import { ConsoleProvider } from '../fs/providers/console.js';
import { AudioProvider } from '../fs/providers/audio.js';
import { BITMAP_LIMITS } from './bitmap.js';
import { createPngCodec, inspectPng, decodePng, pngSize, PNG_LIMITS } from './png.js';
// Native decode has no cancellation API. Cancelled jobs retain a slot until
// their late completion closes resources, even across replacement Hosts.
const MAX_PENDING_FILE_TRANSACTIONS = 4;
let pendingFileTransactions = 0;

/** @typedef {{cancelled:boolean,handle:number,closed:boolean,reserved:boolean,bytes:number,id:number,
 * done:boolean,accepted:boolean,result:number,plane:import('./png.js').BitmapPlane|null,closePromise?:Promise<void>}} Transaction */
export class BitmapFiles {
  /** @param {import('../fs/vfs.js').Vfs|null} vfs restricted view
   * @param {import('./bitmap.js').Bitmaps} store bitmap store
   * @param {import('./png.js').PngCodec} [codec] trusted codec */
  constructor(vfs, store, codec = createPngCodec()) {
    this.vfs = vfs; this.store = store; this.codec = codec;
    /** @type {Transaction|null} */ this.active = null;
    /** At most one refused private close; refuse new work until reset/recovery retries it.
     * @type {Transaction|null} */ this.blockedClose = null;
    this.opens = 0; this.decodes = 0; this.encodes = 0;
    /** @type {(path:string)=>void} */ this.noteWrite = () => {};
  }
  /** @param {Transaction} t transaction */
  async close(t) {
    if (t.handle < 0) return;
    if (t.closed) return t.closePromise;
    t.closed = true;
    t.closePromise = (async()=>{
      const status = await this.vfs?.close(t.handle);
      if(status!==0) { this.blockedClose=t;throw new Error('PNG private file close refused'); }
      if(this.blockedClose===t)this.blockedClose=null;
    })();
    return t.closePromise;
  }
  /** @param {Transaction} t transaction */
  unreserve(t) {
    if (t.reserved) {
      this.store.reservedEntries--; this.store.reservedBytes -= t.bytes;
      t.reserved = false; t.bytes = 0;
    }
  }
  /** Cancellation never redirects old operations to a new owner. */
  cancel() {
    if(this.blockedClose) {
      const refused=this.blockedClose;refused.closed=false;delete refused.closePromise;
      void this.close(refused).catch(()=>{});
    }
    const t = this.active;
    if (!t) return false;
    t.cancelled = true;
    this.unreserve(t);
    t.plane = null;
    void this.close(t).catch(() => {});
    if (t.done) this.active = null;
    return true;
  }
  /** Called only by Host._join's accepted reply delivery. @param {Transaction} t transaction */
  accept(t) {
    if (t.cancelled || this.active !== t) throw new Error('cancelled PNG reply');
    if (t.plane) {
      this.unreserve(t);
      t.result = this.store.commit(t.plane, t.id, this.store.maximum);
      t.plane = null;
    }
    t.accepted = true; this.active = null;
    return t.result;
  }
  /** @param {Transaction} t transaction */
  live(t) { if (t.cancelled || this.active !== t) throw new Error('cancelled PNG transaction'); }
  /** @param {number} op 207 load/208 save @param {number} target ID @param {string} path absolute VM path */
  begin(op, target, path, limit = 64) {
    if (!this.vfs || this.active || this.blockedClose || pendingFileTransactions >= MAX_PENDING_FILE_TRANSACTIONS ||
        ![207, 208].includes(op) || !path.startsWith('/') || path.startsWith('/dev/') || path === '/dev')
      throw new Error('PNG file operation unavailable/busy');
    const provider=this.vfs.resolve(path)?.mount.provider;
    if(provider instanceof ConsoleProvider || provider instanceof AudioProvider)
      throw new Error('terminal/audio aliases are not PNG files');
    /** @type {Transaction} */
    const t = { cancelled:false,handle:-1,closed:false,reserved:false,bytes:0,id:0,done:false,accepted:false,result:0,plane:null };
    /** @type {import('./png.js').BitmapPlane|null} */ let source = null;
    if (op === 207) {
      if (target !== 1) throw new Error('invalid PNG load target');
      this.store.room(1, 1, limit); t.id=this.store.reserveID(); this.store.reservedEntries++; t.reserved = true;
    } else {
      const image = this.store.get(target); pngSize(image.width, image.height);
      if (this.vfs.mutationStatus(path, 'write', false) !== STATUS.ok) throw new Error('PNG save path is read-only');
      source = { width:image.width,height:image.height,data:image.data.slice() };
    }
    this.active = t;
    pendingFileTransactions++;
    return { transaction:t, work:this.run(t, op, path, source) };
  }
  /** @param {Transaction} t transaction @param {number} op operation @param {string} path path
   * @param {import('./png.js').BitmapPlane|null} source owned save snapshot */
  async run(t, op, path, source) {
    const vfs = /** @type {import('../fs/vfs.js').Vfs} */ (this.vfs);
    try {
      if (op === 207) {
        this.opens++; t.handle = await vfs.open(path, OPEN.read); this.live(t);
        if (t.handle < 0) throw new Error('PNG input open refused');
        /** @type {Uint8Array[]} */ const chunks = [];
        let size = 0;
        for (;;) {
          const bytes = new Uint8Array(Math.min(65536, PNG_LIMITS.encoded - size + 1));
          const count = await vfs.read(t.handle, bytes); this.live(t);
          if (!Number.isInteger(count) || count < 0 || count > bytes.length) throw new Error('PNG input read refused');
          if (!count) break;
          size += count;
          if (size > PNG_LIMITS.encoded) throw new Error('PNG encoded byte limit');
          chunks.push(bytes.slice(0, count));
        }
        await this.close(t); this.live(t);
        const encoded = new Uint8Array(size); let at = 0;
        for (const chunk of chunks) { encoded.set(chunk, at); at += chunk.length; }
        chunks.length = 0;
        const info = inspectPng(encoded);
        const charge = info.width * info.height * 4;
        if (this.store.bytes + this.store.reservedBytes + charge > BITMAP_LIMITS.bytes) throw new Error('PNG bitmap quota exhausted');
        t.bytes = charge;
        this.store.reservedBytes += t.bytes;
        this.decodes++;
        const decoded = await this.codec.decode(encoded,()=>!t.cancelled&&this.active===t); this.live(t);
        if (decoded.width !== info.width || decoded.height !== info.height || !(decoded.data instanceof Uint8ClampedArray) ||
            decoded.data.length !== t.bytes) throw new Error('invalid PNG decoder plane');
        // Injected decoders cannot retain writable aliases into the image store.
        const data = decoded.data.slice();
        t.plane = { width:info.width,height:info.height,data };
        t.result = 1; // ID is not committed/accessible until accepted reply delivery.
      } else {
        if (!source) throw new Error('missing PNG source');
        this.encodes++;
        const output = await this.codec.encode(source); this.live(t);
        if (!(output instanceof Uint8Array) || output.length > PNG_LIMITS.encoded) throw new Error('PNG encoded byte limit');
        const bytes = output.slice();
        // Validate COMPLETE encoded data before output open/truncate, even for injections.
        const decoded = await decodePng(bytes); this.live(t);
        if (decoded.width !== source.width || decoded.height !== source.height) throw new Error('PNG encoder size mismatch');
        this.opens++; t.handle = await vfs.open(path, OPEN.write | OPEN.create | OPEN.truncate); this.live(t);
        if (t.handle < 0) throw new Error('PNG output open refused');
        this.noteWrite(path);
        // Ordinary providers may commit a prefix before a later write/close failure.
        for (let at = 0; at < bytes.length;) {
          const chunk = bytes.slice(at, Math.min(bytes.length, at + 65536));
          const count = await vfs.write(t.handle, chunk); this.live(t);
          if (!Number.isInteger(count) || count < 1 || count > chunk.length) throw new Error('PNG output write refused');
          at += count;
        }
        await this.close(t); this.live(t); t.result = bytes.length;
      }
      return 0;
    } catch { return STATUS.invalid; }
    finally {
      if(t.cancelled || !t.result) { this.unreserve(t); t.plane=null; }
      try { await this.close(t); } catch { /* refusal remains a file error */ }
      t.done = true;
      pendingFileTransactions--;
      if (t.cancelled || !t.result) { if (this.active === t) this.active = null; }
    }
  }
}
