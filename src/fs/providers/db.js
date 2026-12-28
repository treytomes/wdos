/**
 * `/dev/db`: records that outlive the machine, one file per key.
 *
 * A program that wants to remember something between boots should not have to
 * find a file, name it, and hope nothing else writes it. So the store is a
 * device: `/dev/db/<key>` is one record, read like a file and written like one,
 * and `dir /dev/db` is the list of keys. Nothing here knows what the storage is —
 * the page hands in a {@link Store}, which is `localStorage` in both the desktop
 * window and the browser, and a map in a pace.
 *
 * A key is one path component and nothing else. Records are flat on purpose: a
 * key that is also the parent of another cannot be both a file and a directory,
 * and picking one would make the other unreachable, so `/dev/db/a/b` is `-2` and
 * a key containing `/`, `.` or `..` is not a key at all. `mkdir` and `remove` of
 * the root are `-7` for the same reason: the store has no tree to make.
 *
 * The store answers promises — it may be a browser's, which is allowed to be
 * slow — so `open`, `scan`'s list, `close` and `remove` are round trips and the
 * kernel is told `-1` while they are in flight. Reads, writes and seeks are
 * answered from the handle the open brought in, and a write reaches the store on
 * `close`: the same staging the host mount has, so a program that writes a record
 * and reads it back uses two handles here too. `truncate` is staged the same way,
 * because it is a change to the record like any other and a program that opens to
 * truncate and then fails has not changed anything.
 */

import { OPEN, SEEK, STATUS } from '../status.js';

/** @typedef {import('../vfs.js').Provider} Provider */

/**
 * The storage a record lives in. Bytes, not text: a record is a file, and what a
 * program puts in it is its own business. `get` answers null when the key is not
 * there, which is not the same as an empty record.
 *
 * @typedef {object} Store
 * @property {(key: string) => Promise<Uint8Array | null>} get one record, or null
 * @property {(key: string, value: Uint8Array) => Promise<void>} set one record
 * @property {(key: string) => Promise<boolean>} remove whether there was one
 * @property {() => Promise<string[]>} keys every key, in any order
 */

/**
 * One open handle: the key it names, what it holds, and where it is.
 *
 * @typedef {object} Open
 * @property {string} key the record's key, or `''` for the device's root
 * @property {'file' | 'directory'} kind what it was opened on
 * @property {number} flags bits from {@link OPEN}
 * @property {Uint8Array} data the record's bytes as this handle knows them
 * @property {number} offset where the next read or write starts
 * @property {boolean} dirty whether `close` has to write `data` back
 * @property {string[] | null} names the keys, once they have been asked for
 */

/** The bytes a directory handle holds, and a fresh record's. */
const EMPTY = new Uint8Array(0);

/**
 * A device over a key-value store.
 *
 * @implements {Provider}
 */
export class DbProvider {
  /** @type {Store} */
  #store;

  /** @type {Map<number, Open>} */
  #handles = new Map();

  #next = 1;

  /**
   * @param {object} options what the records live in
   * @param {Store} options.store the storage the page hands in
   */
  constructor({ store }) {
    this.#store = store;
  }

  /** @returns {number} how many handles are open */
  get openHandles() {
    return this.#handles.size;
  }

  /**
   * The key a path names: `null` for the root, a string for a key, and
   * `undefined` for a path the flat namespace does not have.
   *
   * @param {string} path a path the VFS normalized
   * @returns {string | null | undefined} the key, the root, or nothing
   */
  #keyOf(path) {
    const trimmed = path.replace(/^\/+/, '');
    if (trimmed === '') return null;
    if (trimmed === '.' || trimmed === '..' || trimmed.includes('/')) return undefined;
    return trimmed;
  }

  /** @param {string} path */
  async listing(path) {
    const key = this.#keyOf(path);
    if (key === undefined) return STATUS.notFound;
    const keys = [...await this.#store.keys()].sort();
    if (key === null) return keys.map(name => 'f' + name);
    return keys.includes(key) ? STATUS.notDirectory : STATUS.notFound;
  }

  /**
   * Open the device's root, or one record.
   *
   * @param {string} path absolute path in the provider's namespace
   * @param {number} [flags=OPEN.read] bits from {@link OPEN}
   * @returns {Promise<number>} a handle, or a negative {@link STATUS}
   */
  async open(path, flags = OPEN.read) {
    const key = this.#keyOf(path);
    if (key === undefined) return STATUS.notFound;

    const writing = (flags & OPEN.write) !== 0;

    if (key === null) {
      if (writing) return STATUS.isDirectory;
      /** @type {string[]} */
      let names;
      try {
        names = [...(await this.#store.keys())].sort();
      } catch {
        return STATUS.invalid;
      }
      return this.#handle({ key: '', kind: 'directory', flags, data: EMPTY, offset: 0, dirty: false, names });
    }

    /** @type {Uint8Array | null} */
    let stored;
    try {
      stored = await this.#store.get(key);
    } catch {
      return STATUS.invalid;
    }
    if (stored !== null) {
      const truncated = writing && (flags & OPEN.truncate) !== 0;
      return this.#handle({
        key,
        kind: 'file',
        flags,
        // A copy, so a store that keeps the array it handed out cannot change
        // the bytes under an open handle.
        data: truncated ? EMPTY : stored.slice(),
        offset: 0,
        dirty: truncated,
        names: null,
      });
    }
    if (!writing || (flags & OPEN.create) === 0) return STATUS.notFound;
    return this.#handle({ key, kind: 'file', flags, data: EMPTY, offset: 0, dirty: false, names: null });
  }

  /**
   * Remember one open handle.
   *
   * @param {Open} open what it was opened on and where it starts
   * @returns {number} its handle
   */
  #handle(open) {
    const handle = this.#next;
    this.#next += 1;
    this.#handles.set(handle, open);
    return handle;
  }

  /**
   * Close a handle, writing its record back when a write made it dirty.
   *
   * @param {number} handle the handle to release
   * @returns {Promise<number>} {@link STATUS.ok}, or a negative {@link STATUS}
   */
  async close(handle) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    this.#handles.delete(handle);
    if (!open.dirty) return STATUS.ok;
    try {
      await this.#store.set(open.key, open.data);
    } catch {
      return STATUS.invalid;
    }
    return STATUS.ok;
  }

  /**
   * Read record bytes at a handle's offset and advance it. Zero bytes is the end.
   *
   * @param {number} handle the open handle
   * @param {Uint8Array} buffer destination; `buffer.length` is the capacity
   * @returns {number} bytes read, or a negative {@link STATUS}
   */
  read(handle, buffer) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind === 'directory') return STATUS.isDirectory;

    const count = Math.min(buffer.length, Math.max(0, open.data.length - open.offset));
    if (count > 0) buffer.set(open.data.subarray(open.offset, open.offset + count));
    open.offset += count;
    return count;
  }

  /**
   * Write into the handle; the store is written when the handle is closed.
   *
   * @param {number} handle the open handle
   * @param {Uint8Array} bytes what to write
   * @returns {number} bytes written, or a negative {@link STATUS}
   */
  write(handle, bytes) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind === 'directory') return STATUS.isDirectory;
    if ((open.flags & OPEN.write) === 0) return STATUS.invalid;

    const end = open.offset + bytes.length;
    if (end > open.data.length) {
      const grown = new Uint8Array(end);
      grown.set(open.data);
      open.data = grown;
    }
    open.data.set(bytes, open.offset);
    open.offset = end;
    open.dirty = true;
    return bytes.length;
  }

  /**
   * Move a handle's offset from the start, the current position or the end.
   *
   * @param {number} handle the open handle
   * @param {number} offset signed displacement
   * @param {number} [whence=SEEK.start] one of {@link SEEK}
   * @returns {number} the new absolute offset, or a negative {@link STATUS}
   */
  seek(handle, offset, whence = SEEK.start) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind === 'directory') return STATUS.isDirectory;
    if (!Number.isInteger(offset)) return STATUS.invalid;

    let base;
    if (whence === SEEK.start) base = 0;
    else if (whence === SEEK.current) base = open.offset;
    else if (whence === SEEK.end) base = open.data.length;
    else return STATUS.invalid;

    const next = base + offset;
    if (next < 0) return STATUS.invalid;
    open.offset = next;
    return next;
  }

  /**
   * List the keys, `.` and `..` first, as they were when the root was opened.
   *
   * @param {number} handle the handle of the device's root
   * @param {number} index which entry
   * @param {Uint8Array} buffer destination for the name's bytes
   * @returns {number} name bytes written, zero at the end, or a negative {@link STATUS}
   */
  scan(handle, index, buffer) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind !== 'directory' || open.names === null) return STATUS.notDirectory;
    if (!Number.isInteger(index) || index < 0) return STATUS.invalid;

    const name = index < 2 ? (index === 0 ? '.' : '..') : open.names[index - 2];
    if (name === undefined) return STATUS.ok;

    const bytes = new TextEncoder().encode(name);
    if (bytes.length > buffer.length) return STATUS.invalid;
    buffer.set(bytes);
    return bytes.length;
  }

  /**
   * @param {string} _path the store has no directories to make
   * @returns {number} `-7`: a record is made by writing it
   */
  mkdir(_path) {
    return STATUS.invalid;
  }

  /**
   * Remove one record. The root is not a record and stays.
   *
   * @param {string} path the record to remove
   * @returns {Promise<number>} {@link STATUS.ok}, or a negative {@link STATUS}
   */
  async remove(path) {
    const key = this.#keyOf(path);
    if (key === undefined) return STATUS.notFound;
    if (key === null) return STATUS.invalid;
    try {
      return (await this.#store.remove(key)) ? STATUS.ok : STATUS.notFound;
    } catch {
      return STATUS.invalid;
    }
  }
}
