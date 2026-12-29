// Scoped Node disk bridge shared by compiled CLI and editor hosts.
import { listingPages } from '../fs/listing.js';
import fs from 'node:fs/promises';
import { resolve, relative, sep, isAbsolute, parse } from 'node:path';
import { HostProvider } from '../fs/providers/host.js';
import { STATUS, OPEN, SEEK } from '../fs/status.js';
export const MAX_BYTES = 4 * 1024 * 1024;
/** @param {string} root @param {string} file */
export function inside(root, file) {
  const rel = relative(root, file);
  return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel));
}

// HostProvider owns whole-file buffers. Bound the *aggregate* too, rather than
// allowing a script to open 128 independent 4 MiB snapshots in the main thread.
export class ScopedHostProvider extends HostProvider {
  /** @param {ReturnType<typeof diskBridge>} bridge */
  constructor(bridge) {
    super(bridge);
    this.bridge = bridge;
    /** @type {Map<number,{size:number,written:number,offset:number,flags:number,kind:string,
     * newFile:boolean,accepted:boolean,rejected:boolean,closing:boolean}>} */
    this.reserved = new Map();
    this.bytes = 0;
    this.pending = 0;
  }
  get pendingOpens() { return this.pending; }
  /** @param {string} path @param {number} flags */
  async open(path, flags = OPEN.read) {
    if (this.reserved.size + this.pending >= 128) return STATUS.noSpace;
    this.pending++;
    let size = 0, kind = 'other', newFile = false;
    let charged = false;
    try {
      const writing = (flags & OPEN.write) !== 0;
      const truncating = writing && (flags & OPEN.truncate) !== 0;
      const name = path.replace(/^\/+/, '');
      try {
        const stat = await this.bridge.stat(name);
        kind = stat.kind;
        if (writing && stat.readonly && kind === 'file') return STATUS.invalid;
        if (kind === 'file' && !truncating) size = stat.size;
      } catch (error) {
        newFile = writing && (flags & OPEN.create) !== 0 &&
          /** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT';
        if (newFile) kind = 'file';
        // Other path/permission failures retain the base provider's result.
      }
      if (newFile) {
        try {
          const parent = name.includes('/') ? name.slice(0, name.lastIndexOf('/')) : '';
          if ((await this.bridge.stat(parent)).readonly) return STATUS.invalid;
        } catch { /* The base provider still validates the parent. */ }
      }
      if (size > MAX_BYTES || this.bytes + size > MAX_BYTES * 2) return STATUS.noSpace;
      this.bytes += size; charged = true;
      const fd = await super.open(path, flags);
      if (fd < 0) return fd;
      // Account the actual owned buffer, not a stale stat; restore the
      // provider's initial offset. Directory handles own no file buffer.
      const end = super.seek(fd, 0, SEEK.end);
      const actual = Math.max(0, end);
      if (end >= 0) kind = 'file';
      super.seek(fd, 0, SEEK.start);
      if (actual > MAX_BYTES || this.bytes - size + actual > MAX_BYTES * 2) {
        super.discard(fd);
        return STATUS.noSpace;
      }
      this.bytes += actual - size; size = actual;
      this.reserved.set(fd, { size, written: 0, offset: 0, flags, kind, newFile,
        accepted: false, rejected: false, closing: false });
      charged = false;
      // Preserve empty create/truncate intent without counting an internal
      // initialization as an accepted user write.
      if (newFile || truncating) super.write(fd, new Uint8Array(0));
      return fd;
    } finally {
      this.pending--;
      if (charged) this.bytes -= size;
    }
  }
  /** @param {number} fd @param {Uint8Array} bytes */
  write(fd, bytes) {
    const record = this.reserved.get(fd);
    if (!record) return STATUS.badHandle;
    if (record.closing) return STATUS.badHandle;
    if (record.kind !== 'file' || (record.flags & OPEN.write) === 0) return super.write(fd, bytes);
    const offset = record.offset + bytes.length;
    const size = Math.max(record.size, offset);
    if (size > MAX_BYTES || this.bytes + size - record.size > MAX_BYTES * 2) {
      record.rejected = true;
      return STATUS.noSpace;
    }
    const result = super.write(fd, bytes);
    if (result >= 0) {
      this.bytes += size - record.size;
      record.size = size;
      record.offset += result;
      record.written += result;
      record.accepted = true;
    }
    return result;
  }
  /** @param {number} fd @param {Uint8Array} buffer */
  read(fd, buffer) {
    const result = super.read(fd, buffer);
    const record = this.reserved.get(fd);
    if (record && result > 0) record.offset += result;
    return result;
  }
  /** @param {number} fd @param {number} offset @param {number} [whence] */
  seek(fd, offset, whence = SEEK.start) {
    const result = super.seek(fd, offset, whence);
    const record = this.reserved.get(fd);
    if (record && result >= 0) record.offset = result;
    return result;
  }
  /** @param {number} fd release one owned reservation */
  #release(fd) {
    const record = this.reserved.get(fd);
    if (record) { this.bytes -= record.size; this.reserved.delete(fd); }
  }
  /** @param {number} fd discard only this buffered handle, never a native path */
  discard(fd) {
    const record = this.reserved.get(fd);
    if (!record || record.closing) return STATUS.badHandle;
    const result = super.discard(fd);
    if (result === STATUS.ok) this.#release(fd);
    return result;
  }
  /** @param {number} fd */
  async close(fd) {
    const record = this.reserved.get(fd);
    if (!record || record.closing) return STATUS.badHandle;
    record.closing = true;
    try {
      return record.newFile && record.rejected && !record.accepted
        ? super.discard(fd) : await super.close(fd);
    } finally { this.#release(fd); }
  }
}
/** @param {string} root @param {{writable?: boolean}} [options] */
export function diskBridge(root, { writable = false } = {}) {
  root = resolve(root);
  const checked = async (/** @type {string} */ name, writing = false) => {
    if (writing && !writable) throw new Error('read-only filesystem');
    if (name.includes('\0')) throw new Error('invalid path');
    const file = resolve(root, name);
    if (!inside(root, file)) throw new Error('path escapes root');
    const base = parse(root).root;
    const parts = [...relative(base, root).split(sep), ...relative(root, file).split(sep)].filter(Boolean);
    let current = base;
    for (const part of ['', ...parts]) {
      if (part) current = resolve(current, part);
      try {
        if ((await fs.lstat(current)).isSymbolicLink()) throw new Error('path escapes root: symlinks are not mounted');
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error;
      }
    }
    return file;
  };
  return {
    safeExtraction: true,
    async stat(/** @type {string} */ name) {
      const value = await fs.stat(await checked(name));
      return { kind: value.isDirectory() ? 'dir' : value.isFile() ? 'file' : 'other', size: value.size, readonly: !writable, identity: `${value.dev}:${value.ino}:${value.ctimeMs}` };
    },
    async *listPages(/** @type {string} */ name) {
      const decoder = new TextDecoder('utf8', { fatal: true, ignoreBOM: true });
      const entries = await fs.readdir(await checked(name), { withFileTypes: true, encoding: 'buffer' });
      const rows = entries.filter(entry => !entry.isSymbolicLink()).map(entry =>
        (entry.isDirectory() ? 'd' : entry.isFile() ? 'f' : 'x') + decoder.decode(entry.name));
      yield* listingPages(rows);
    },
    async pickerList(/** @type {string} */ name) {
        const entries = [];
        // Node supports raw names; the opendir type only lists string encodings.
        const options = { bufferSize: 1, encoding: /** @type {BufferEncoding} */ ('buffer') };
        const decoder = new TextDecoder('utf8', { fatal: true, ignoreBOM: true });
        for await (const entry of await fs.opendir(await checked(name), options)) {
          if (entries.length === 256) throw new RangeError('too many entries');
          if (!Buffer.isBuffer(entry.name)) throw new TypeError('expected a raw name');
          entries.push({ name: decoder.decode(entry.name), kind: entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : 'other' });
        }
        return entries;
    },
    async list(/** @type {string} */ name) {
      const entries = await fs.readdir(await checked(name), { withFileTypes: true });
      return entries.filter((entry) => !entry.isSymbolicLink()).map((entry) => ({
        name: entry.name, kind: entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : 'other',
      }));
    },
    /** @param {string} name @param {{signal?: AbortSignal}} [options] */
    async read(name, { signal } = {}) {
      const file = await checked(name);
      if (signal?.aborted) throw Object.assign(new Error('source read cancelled'), { name: 'AbortError' });
      if ((await fs.stat(file)).size > MAX_BYTES) throw new Error('file exceeds 4 MiB host limit');
      const bytes = await fs.readFile(file, { signal });
      if (bytes.length > MAX_BYTES) throw new Error('file exceeds 4 MiB host limit');
      return bytes;
    },
    async write(/** @type {string} */ name, /** @type {Uint8Array} */ bytes) {
      if (bytes.length > MAX_BYTES) throw new Error('file exceeds 4 MiB host limit');
      await fs.writeFile(await checked(name, true), bytes);
    },
    async mkdir(/** @type {string} */ name) { await fs.mkdir(await checked(name, true)); },
    async remove(/** @type {string} */ name) {
      const file = await checked(name, true);
      if (file === root) throw new Error('cannot remove mount root');
      const stat = await fs.lstat(file);
      if (stat.isDirectory()) await fs.rmdir(file); else await fs.unlink(file);
    },
  };
}
