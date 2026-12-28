import { deviceListing } from '../listing.js';
/** Per-Host ephemeral SHA-256 sessions, using ordinary bounded file I/O. */
import { OPEN, SEEK, STATUS } from '../status.js';
import { Sha256 } from '../sha256.js';
/** @typedef {{id:number, hash:Sha256, bytes:number, refs:number, dataOpened:boolean, digest:Uint8Array|null}} Session */
/** @typedef {{kind:'root'|'algorithm'|'folder'|'clone'|'data'|'digest', flags:number, offset:number, session:Session|null}} Handle */
export class HashProvider {
  /** @type {Map<number, Session>} */ #sessions = new Map();
  /** @type {Map<number, Handle>} */ #handles = new Map();
  #next = 1;
  #nextSession = 1;
  #limit;
  #most;
  /** @param {{limit?:number,sessions?:number}} [options] */
  constructor({ limit = 2147483647, sessions = 16 } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 2147483647 ||
        !Number.isSafeInteger(sessions) || sessions < 1 || sessions > 256) throw new TypeError('invalid hash limits');
    this.#limit = limit; this.#most = sessions;
  }
  forHost() { return new HashProvider({ limit: this.#limit, sessions: this.#most }); }
  get openHandles() { return this.#handles.size; }
  get openSessions() { return this.#sessions.size; }
  /** @param {Handle['kind']} kind @param {number} flags @param {Session|null} session */
  #handle(kind, flags, session = null) {
    const id = this.#next++;
    if (session) session.refs++;
    this.#handles.set(id, { kind, flags, offset: 0, session });
    return id;
  }
  /** @param {string} path */
  listing(path) {
    if (path === '/') return ['dsha256'];
    const parts = path.split('/').filter(Boolean);
    if (parts.shift() !== 'sha256') return STATUS.notFound;
    return deviceListing(parts, this.#sessions.keys(), ['data', 'digest']);
  }

  /** @param {string} path @param {number} [flags] */
  open(path, flags = OPEN.read) {
    if (!Number.isInteger(flags) || flags < 1 || (flags & 15) !== flags || (flags & 3) === 0) return STATUS.invalid;
    if (this.#handles.size >= 256) return STATUS.noSpace;
    const parts = path.replace(/^\/+|\/+$/gu, '').split('/');
    if (path === '/' || path === '') return flags & OPEN.write ? STATUS.isDirectory : this.#handle('root', flags);
    if (parts[0] !== 'sha256') return STATUS.notFound;
    if (parts.length === 1) return flags & OPEN.write ? STATUS.isDirectory : this.#handle('algorithm', flags);
    if (parts[1] === 'clone' && parts.length === 2) {
      if ((flags & OPEN.read) === 0) return STATUS.invalid;
      if (this.#sessions.size >= this.#most) return STATUS.noSpace;
      const id = this.#nextSession++;
      const session = { id, hash: new Sha256(), bytes: 0, refs: 0, dataOpened: false, digest: null };
      this.#sessions.set(id, session);
      return this.#handle('clone', flags, session);
    }
    if (!/^[1-9][0-9]*$/u.test(parts[1] ?? '')) return STATUS.notFound;
    const session = this.#sessions.get(Number(parts[1]));
    if (!session) return STATUS.notFound;
    if (parts.length === 2) return flags & OPEN.write ? STATUS.isDirectory : this.#handle('folder', flags, session);
    if (parts.length !== 3) return STATUS.notDirectory;
    if (parts[2] === 'data') {
      if ((flags & OPEN.write) === 0 || session.digest !== null) return STATUS.invalid;
      if ((flags & OPEN.truncate) !== 0 && session.dataOpened) return STATUS.invalid;
      session.dataOpened = true;
      return this.#handle('data', flags, session);
    }
    if (parts[2] === 'digest') {
      if ((flags & OPEN.read) === 0 || (flags & OPEN.write) !== 0) return STATUS.invalid;
      session.digest ??= new TextEncoder().encode(session.hash.digest());
      return this.#handle('digest', flags, session);
    }
    return STATUS.notFound;
  }
  /** @param {number} id */
  close(id) {
    const handle = this.#handles.get(id);
    if (!handle) return STATUS.badHandle;
    this.#handles.delete(id);
    const session = handle.session;
    if (session && --session.refs === 0) this.#sessions.delete(session.id);
    return STATUS.ok;
  }
  /** @param {number} id @param {Uint8Array} buffer */
  read(id, buffer) {
    const handle = this.#handles.get(id);
    if (!handle) return STATUS.badHandle;
    if ((handle.flags & OPEN.read) === 0) return STATUS.invalid;
    if (['root','algorithm','folder'].includes(handle.kind)) return STATUS.isDirectory;
    if (handle.kind === 'data') return 0; // live text duplex writes, never input bytes
    const data = handle.kind === 'clone' ? new TextEncoder().encode(String(handle.session?.id)) : handle.session?.digest;
    if (!data) return STATUS.invalid;
    const count = Math.min(buffer.length, data.length - handle.offset);
    buffer.set(data.subarray(handle.offset, handle.offset + count));
    handle.offset += count;
    return count;
  }
  /** @param {number} id @param {Uint8Array} bytes */
  write(id, bytes) {
    const handle = this.#handles.get(id);
    if (!handle) return STATUS.badHandle;
    const session = handle.session;
    if (handle.kind !== 'data' || !session || (handle.flags & OPEN.write) === 0 || session.digest) return STATUS.invalid;
    if (session.bytes + bytes.length > this.#limit) return STATUS.noSpace;
    session.hash.update(bytes);
    session.bytes += bytes.length;
    return bytes.length;
  }
  /** @param {number} id @param {number} offset @param {number} whence */
  seek(id, offset, whence) {
    const handle = this.#handles.get(id);
    if (!handle) return STATUS.badHandle;
    if (handle.kind !== 'digest' || !Number.isSafeInteger(offset)) return STATUS.invalid;
    const next = offset + (whence === SEEK.current ? handle.offset : whence === SEEK.end ? 64 : 0);
    if ((whence !== SEEK.start && whence !== SEEK.current && whence !== SEEK.end) || next < 0 || next > 64) return STATUS.invalid;
    handle.offset = next; return next;
  }
  /** @param {number} id @param {number} index @param {Uint8Array} buffer */
  scan(id, index, buffer) {
    const handle = this.#handles.get(id);
    if (!handle) return STATUS.badHandle;
    let names;
    if (handle.kind === 'root') names = ['.','..','sha256'];
    else if (handle.kind === 'algorithm') names = ['.','..','clone', ...Array.from(this.#sessions.keys(), String)];
    else if (handle.kind === 'folder') names = ['.','..','data','digest'];
    else return STATUS.notDirectory;
    if (!Number.isSafeInteger(index) || index < 0) return STATUS.invalid;
    const name = names[index]; if (name === undefined) return 0;
    const bytes = new TextEncoder().encode(name), count = Math.min(bytes.length, buffer.length);
    buffer.set(bytes.subarray(0, count)); return count;
  }
  mkdir() { return STATUS.invalid; }
  remove() { return STATUS.invalid; }
}
