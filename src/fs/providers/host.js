/**
 * The desktop host as a filesystem: the Tauri `fs_*` bridge behind a provider.
 *
 * The bridge is whole-file. It can stat a path, list a directory, read a path's
 * bytes, write a path's bytes, make a directory and remove an entry — there is no
 * handle and no offset on the other side, and the bridge answers promises, one
 * IPC round trip each. So a handle here holds the file's bytes in memory and
 * keeps the offset itself, and `close` writes them back: the same shape
 * `createWritable()` gives the OPFS mount, which is why a program that writes a
 * file and reads it back uses two handles on this mount too.
 *
 * The bridge is handed in as a set of calls, so a pace drives the real provider
 * against a tree in memory and nothing here imports Tauri or touches a global.
 * The paths it takes are relative to the root the desktop shell scoped itself
 * to, so the mount's `/` is that root and `..` cannot climb out of it.
 *
 * The desktop rejects a failed call with `{ kind, message }`, the kind taken
 * from Rust's `io::ErrorKind`, and `hostStatus` is where a kind becomes an
 * errno. The words are the platform's own and differ between them: Windows says
 * "The system cannot find the file specified" where Linux says "No such file or
 * directory", and reading the words is what once made every create under
 * `/mnt/host` on Windows an invalid path. They are read only for a failure that
 * carries no kind.
 */

import { OPEN, SEEK, STATUS } from '../status.js';
import { extendBytes } from '../byte-storage.js';

/** @typedef {import('../vfs.js').Provider} Provider */

/**
 * The calls a host bridge answers, each a promise, each path relative to the
 * scoped host root.
 *
 * `kind` is one of the three strings `src-tauri/src/lib.rs` sends — `'file'`,
 * `'dir'` and `'other'` — and this provider compares against those words and no
 * others, so a bridge that starts saying something else is refused rather than
 * read as a file.
 *
 * @typedef {object} HostBridge
 * @property {(path: string, picker?:boolean) => Promise<{ name?: string, kind: string, size?: number, readonly?: boolean, identity?:string, modified_ms?:number }>} stat
 * @property {(path: string) => Promise<{ name: string, kind: string }[]>} list
 * @property {(path:string,signal?:AbortSignal) => AsyncIterable<string[]>} [listPages] directory-only ls pages
 * @property {(path:string) => Promise<{name:string,kind:string}[]>} [pickerList] bounded at source, refuse on entry 257
 * @property {(path: string) => Promise<Uint8Array>} read
 * @property {(path: string, bytes: Uint8Array) => Promise<void>} write
 * @property {(path: string) => Promise<void>} mkdir
 * @property {(path: string) => Promise<void>} remove
 * @property {boolean} [safeExtraction] trusted bridge confines existing and missing paths, including dangling links
 */

/**
 * One open handle: the path it names, the bytes it holds, and where it is.
 *
 * @typedef {object} Open
 * @property {string} path the path in the bridge's namespace
 * @property {'file' | 'directory'} kind what it was opened on
 * @property {number} flags bits from {@link OPEN}
 * @property {Uint8Array} data the file's bytes as this handle knows them
 * @property {number} offset where the next read or write starts
 * @property {boolean} dirty whether `close` has to write `data` back
 * @property {string[] | null} names the directory's entries, once `list` answered
 */

/** The bytes a directory handle holds, and a fresh file's. */
const EMPTY = new Uint8Array(0);

/** What a failure's message says about a missing path. */
const MISSING = /no such file|does not exist|not found/i;

/** What a failure's message says about the wrong kind of entry. */
const NOT_A_DIRECTORY = /not a directory/i;
const IS_A_DIRECTORY = /is a directory/i;

/** What a failure's message says about a directory that still holds entries. */
const NOT_EMPTY = /not empty/i;

/** What a failure's message says about a path the store will not write. */
const REFUSED = /read-?only|permission denied|access is denied/i;

/** What a failure's message says about a path outside the scoped root. */
const ESCAPES = /escapes root|invalid path/i;

/**
 * The status each kind `src-tauri/src/lib.rs` sends means. A kind not here —
 * `refused`, `not-empty`, `exists`, `outside`, `other` — is `invalid`, which is
 * what the memory mount answers for each of them.
 *
 * @type {Readonly<Record<string, number>>}
 */
const KINDS = Object.freeze({
  'not-found': STATUS.notFound,
  'not-a-directory': STATUS.notDirectory,
  'is-a-directory': STATUS.isDirectory,
});

/**
 * The status a bridge failure means: by its `kind` when it has one, as the
 * desktop's always does, and otherwise by the words Linux and macOS print.
 *
 * @param {unknown} error what a bridge call rejected with
 * @returns {number} the status the ABI speaks
 */
export function hostStatus(error) {
  const kind = /** @type {{ kind?: unknown }} */ (error ?? {}).kind;
  if (typeof kind === 'string') return KINDS[kind] ?? STATUS.invalid;
  const message =
    error instanceof Error
      ? error.message
      : String(/** @type {{ message?: unknown }} */ (error ?? {}).message ?? error);
  if (MISSING.test(message)) return STATUS.notFound;
  if (NOT_A_DIRECTORY.test(message)) return STATUS.notDirectory;
  if (IS_A_DIRECTORY.test(message)) return STATUS.isDirectory;
  if (NOT_EMPTY.test(message)) return STATUS.invalid;
  if (REFUSED.test(message)) return STATUS.invalid;
  if (ESCAPES.test(message)) return STATUS.invalid;
  return STATUS.invalid;
}

/**
 * A path in the bridge's namespace: the mount's absolute path without its
 * leading slash, and the mount's root as the empty string.
 *
 * @param {string} path a path the VFS normalized
 * @returns {string} the path the bridge takes
 */
function relative(path) {
  return path.replace(/^\/+/, '');
}

/**
 * The parent component of a relative path, or the empty string at the root.
 *
 * @param {string} path a relative path
 * @returns {string} the directory it lives in
 */
function parentOf(path) {
  const cut = path.lastIndexOf('/');
  return cut < 0 ? '' : path.slice(0, cut);
}

/**
 * Write one name into a buffer as UTF-8, cut to the buffer's length.
 *
 * @param {Uint8Array} buffer destination; `buffer.length` is the capacity
 * @param {string} name the entry's name
 * @returns {number} how many bytes were written
 */
function writeName(buffer, name) {
  const bytes = new TextEncoder().encode(name);
  const count = Math.min(bytes.length, buffer.length);
  buffer.set(bytes.subarray(0, count));
  return count;
}

/**
 * A provider over a scoped host directory, through the desktop bridge.
 *
 * @implements {Provider}
 */
export class HostProvider {
  /** @type {HostBridge} */
  #bridge;

  /** @type {Map<number, Open>} */
  #handles = new Map();

  #next = 1;

  /**
   * @param {HostBridge} bridge the calls to the desktop host
   */
  constructor(bridge) {
    this.#bridge = bridge;
  }

  /** @returns {number} how many handles are open */
  get openHandles() {
    return this.#handles.size;
  }
  /** @param {string} path @param {AbortSignal} [signal] */
  async listing(path, signal) {
    const target = relative(path);
    try {
      if (!this.#bridge.listPages) return STATUS.invalid;
      const rows = [];
      for await (const page of this.#bridge.listPages(target, signal)) {
        if (signal?.aborted) return STATUS.invalid;
        if (!Array.isArray(page) || !page.length || page.length > 128 ||
            new TextEncoder().encode(JSON.stringify(page)).length > 65536) return STATUS.invalid;
        rows.push(...page);
      }
      return rows;
    } catch (error) { return hostStatus(error); }
  }

  /** @param {string} path @param {boolean} listing */
  async picker(path, listing) {
    const target = relative(path);
    if (listing) {
      if (!this.#bridge.pickerList) throw new Error('bounded listing unavailable');
      const entries = await this.#bridge.pickerList(target);
      if (entries.length > 256) throw new RangeError('picker limit');
      return entries.map(({name,kind}) => (kind === 'dir' ? 'd' : kind === 'file' ? 'f' : 'x') + name);
    }
    try {
      const s = await this.#bridge.stat(target, true);
      if (s.kind === 'dir') return `d:${s.identity || '?'}`;
      return s.kind === 'file' ? `f:${s.identity || '?'}:${s.size}:${s.modified_ms}` : 'x';
    } catch (error) {
      const failure = /** @type {{kind?: string,code?:string}} */ (error ?? {});
      if (failure.kind === 'not-found' || failure.code === 'ENOENT') return 'm';
      if (failure.kind === 'outside' || failure.kind === 'unavailable') return 'x';
      throw error;
    }
  }

  /** Unknown/custom bridges are not attested automatically. */
  get safeExtraction() { return this.#bridge.safeExtraction === true; }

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
   * Whether a path's parent is a directory, which a create and a `mkdir` both
   * need before they make anything.
   *
   * @param {string} target the path whose parent is in question
   * @returns {Promise<number>} {@link STATUS.ok}, or the status to answer
   */
  async #parentStatus(target) {
    try {
      const above = await this.#bridge.stat(parentOf(target));
      return above.kind === 'dir' ? STATUS.ok : STATUS.notFound;
    } catch (error) {
      return hostStatus(error);
    }
  }

  /**
   * Open a path: a file, a directory, or the root of the mount.
   *
   * The whole file is read here, because the bridge has no offset to read from;
   * a write handle keeps the bytes and commits them on `close`, so a write that
   * is never closed never reaches the disk. `create` makes nothing yet: the entry
   * appears on close, including an empty create/truncate with no writes.
   *
   * @param {string} path absolute path in the provider's namespace
   * @param {number} [flags=OPEN.read] bits from {@link OPEN}
   * @returns {Promise<number>} a handle, or a negative {@link STATUS}
   */
  async open(path, flags = OPEN.read) {
    const target = relative(path);
    const writing = (flags & OPEN.write) !== 0;

    if (target === '') {
      if (writing) return STATUS.isDirectory;
      return this.#handle({
        path: '',
        kind: 'directory',
        flags,
        data: EMPTY,
        offset: 0,
        dirty: false,
        names: null,
      });
    }

    /** @type {{ kind?: string, readonly?: boolean }} */
    let stat;
    try {
      stat = await this.#bridge.stat(target);
    } catch (error) {
      const status = hostStatus(error);
      if (status !== STATUS.notFound || !writing || (flags & OPEN.create) === 0) return status;

      // A create needs a parent that is there, and says so here rather than at
      // `close`: the desktop refuses the write with the same words, but a program
      // holding a handle it cannot commit has been told the wrong thing. This is
      // the one extra round trip a create costs.
      const parent = await this.#parentStatus(target);
      if (parent !== STATUS.ok) return parent;

      return this.#handle({
        path: target,
        kind: 'file',
        flags,
        data: EMPTY,
        offset: 0,
        dirty: true,
        names: null,
      });
    }

    if (stat.kind === 'dir') {
      if (writing) return STATUS.isDirectory;
      return this.#handle({
        path: target,
        kind: 'directory',
        flags,
        data: EMPTY,
        offset: 0,
        dirty: false,
        names: null,
      });
    }

    // `'other'` — a device, a socket, a fifo — is not a file this provider can
    // read or write, and a kind it does not know is not one either.
    if (stat.kind !== 'file') return STATUS.invalid;
    if (writing && stat.readonly === true) return STATUS.invalid;

    let data = EMPTY;
    if (!writing || (flags & OPEN.truncate) === 0) {
      try {
        // A copy, so a bridge that hands back a view it owns cannot change the
        // bytes under an open handle.
        data = new Uint8Array(await this.#bridge.read(target));
      } catch (error) {
        return hostStatus(error);
      }
    }

    return this.#handle({
      path: target,
      kind: 'file',
      flags,
      data,
      offset: 0,
      dirty: writing && (flags & OPEN.truncate) !== 0,
      names: null,
    });
  }

  /**
   * Close a handle, writing a write handle's bytes back to the host.
   *
   * The handle is gone either way: a failed write is answered once, and asking
   * again is `bad-handle` rather than a second attempt at the disk.
   *
   * @param {number} handle the handle to release
   * @returns {Promise<number>} {@link STATUS.ok}, a write's failure, or {@link STATUS.badHandle}
   */
  async close(handle) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    this.#handles.delete(handle);
    if (!open.dirty) return STATUS.ok;
    try {
      await this.#bridge.write(open.path, open.data);
    } catch (error) {
      return hostStatus(error);
    }
    return STATUS.ok;
  }

  /**
   * Internal host lifecycle: release one buffered handle without committing it.
   * No filesystem operation, path-global flag, or VM/file syscall is involved.
   * @param {number} handle the handle to discard
   * @returns {number} {@link STATUS.ok} or {@link STATUS.badHandle}
   */
  discard(handle) {
    return this.#handles.delete(handle) ? STATUS.ok : STATUS.badHandle;
  }

  /**
   * Read bytes at a handle's offset and advance it. Zero bytes is the end.
   *
   * @param {number} handle the open handle
   * @param {Uint8Array} buffer destination; `buffer.length` is the capacity
   * @returns {number} bytes read, or a negative {@link STATUS}
   */
  read(handle, buffer) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind === 'directory') return STATUS.isDirectory;
    if ((open.flags & OPEN.read) === 0) return STATUS.invalid;

    const count = Math.min(buffer.length, Math.max(0, open.data.length - open.offset));
    if (count > 0) buffer.set(open.data.subarray(open.offset, open.offset + count));
    open.offset += count;
    return count;
  }

  /**
   * Write bytes at a handle's offset and advance it, zero-filling a gap the way
   * the memory provider does.
   *
   * @param {number} handle the open handle
   * @param {Uint8Array} bytes the bytes to write
   * @returns {number} bytes written, or a negative {@link STATUS}
   */
  write(handle, bytes) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind === 'directory') return STATUS.isDirectory;
    if ((open.flags & OPEN.write) === 0) return STATUS.invalid;

    const end = open.offset + bytes.length;
    if (end > open.data.length) {
      try { open.data = extendBytes(open.data, end); }
      catch { return STATUS.noSpace; }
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
   * Write one directory entry's name into a buffer, `.` and `..` first.
   *
   * The listing is asked for once per handle: `scan` is called once per entry,
   * and a round trip to the desktop for every name would be a listing of n
   * names costing n IPC calls.
   *
   * @param {number} handle a handle on a directory
   * @param {number} index which entry
   * @param {Uint8Array} buffer destination for the name's bytes
   * @returns {Promise<number>} name bytes written, zero at the end, or a negative {@link STATUS}
   */
  async scan(handle, index, buffer) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind !== 'directory') return STATUS.notDirectory;
    if (!Number.isInteger(index) || index < 0) return STATUS.invalid;

    if (index < 2) return writeName(buffer, index === 0 ? '.' : '..');
    if (open.names === null) {
      try {
        open.names = (await this.#bridge.list(open.path)).map((entry) => entry.name);
      } catch (error) {
        return hostStatus(error);
      }
    }
    const name = open.names[index - 2];
    if (name === undefined) return STATUS.ok;
    return writeName(buffer, name);
  }

  /**
   * Create a directory. The parent has to be there, as it does on every other
   * mount: the desktop's own `create_dir_all` would make the parents too, and a
   * program could then tell which filesystem it was on.
   *
   * @param {string} path absolute path in the provider's namespace
   * @returns {Promise<number>} {@link STATUS.ok} or a negative {@link STATUS}
   */
  async mkdir(path) {
    const target = relative(path);
    if (target === '') return STATUS.invalid;

    try {
      await this.#bridge.stat(target);
      return STATUS.invalid;
    } catch (error) {
      const status = hostStatus(error);
      if (status !== STATUS.notFound) return status;
    }

    const parent = await this.#parentStatus(target);
    if (parent !== STATUS.ok) return parent;

    try {
      await this.#bridge.mkdir(target);
    } catch (error) {
      return hostStatus(error);
    }
    return STATUS.ok;
  }

  /**
   * Remove a file or an empty directory. The desktop refuses a directory that
   * still holds entries, which is `-7` here as it is on the memory mount.
   *
   * @param {string} path absolute path in the provider's namespace
   * @returns {Promise<number>} {@link STATUS.ok} or a negative {@link STATUS}
   */
  async remove(path) {
    const target = relative(path);
    if (target === '') return STATUS.invalid;
    try {
      await this.#bridge.remove(target);
    } catch (error) {
      return hostStatus(error);
    }
    return STATUS.ok;
  }
}
