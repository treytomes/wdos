/**
 * The Origin Private File System as a mount: `/home`, in a browser.
 *
 * OPFS is the only browser store that is a tree of files with real offsets, and
 * it is the one place a program's files survive a reload. It is asynchronous all
 * the way down, which is why the host joins a retried call instead of watching a
 * handle it does not have yet: every call here answers a promise, and a kernel
 * sees `STATUS.pending` until it settles.
 *
 * Two backends sit behind that one interface. In a worker, `createSyncAccessHandle`
 * gives read, write, truncate, getSize, flush and close at explicit offsets — the
 * POSIX-shaped calls the ABI wants — and this provider uses them whenever the
 * caller hands it a `sync` accessor. On the main thread there is only the async
 * API: `getFile()` for a snapshot and `createWritable()`, which stages into a
 * copy the store shows to nobody until it is closed. A write there commits at
 * once: it stages one copy, writes its bytes and closes it, because a program
 * that writes a file and then opens the name again — the prompt compiling a
 * script it just wrote — never closes the handle first. Which backend is in use
 * never reaches the ABI.
 *
 * The browser surface is injected rather than imported: `root` is a directory
 * handle, `locks` is `navigator.locks` when a write should hold one, and `sync` is
 * the worker bridge. That is what lets the paces drive this code against a fake
 * tree in Node, where there is no `navigator` at all.
 */

import { normalize } from '../path.js';
import { OPEN, SEEK, STATUS } from '../status.js';

/** @param {Iterable<{name:string}> | AsyncIterable<{name:string}>} entries */
export async function boundedNames(entries) {
  const names = new Set();
  const encoder = new TextEncoder();
  for await (const entry of entries) {
    if (names.size === 256) throw new RangeError('picker listing exceeds 256 entries');
    const name = entry.name;
    if (typeof name !== 'string' || !name || name === '.' || name === '..' || names.has(name) ||
        /[\x00-\x1f\x7f/\ud800-\udfff]/u.test(name) || encoder.encode(name).length > 255)
      throw new TypeError('invalid picker name');
    names.add(name);
  }
  return Array.from(names);
}

/** @typedef {import('../vfs.js').Provider} Provider */

/**
 * The part of a directory handle this provider uses.
 *
 * @typedef {object} DirectoryHandle
 * @property {string} name the directory's name
 * @property {(name: string, options?: { create?: boolean }) => Promise<DirectoryHandle>} getDirectoryHandle
 * @property {(name: string, options?: { create?: boolean }) => Promise<FileHandle>} getFileHandle
 * @property {(name: string, options?: { recursive?: boolean }) => Promise<void>} removeEntry
 * @property {() => AsyncIterable<{ name: string }>} values the entries, in the store's own order
 */

/**
 * The part of a file handle this provider uses.
 *
 * @typedef {object} FileHandle
 * @property {string} name the file's name
 * @property {() => Promise<Snapshot>} getFile a snapshot of the bytes
 * @property {(options?: { keepExistingData?: boolean }) => Promise<Writable>} createWritable main-thread staging
 * @property {() => Promise<SyncFile>} createSyncAccessHandle a worker's access handle
 */

/**
 * What `getFile()` answers, as far as reading is concerned.
 *
 * @typedef {object} Snapshot
 * @property {number} size how many bytes the file holds
 * @property {(start?: number, end?: number) => { arrayBuffer: () => Promise<ArrayBuffer> }} slice
 */

/**
 * A `FileSystemWritableFileStream`: writes land at an explicit position and are
 * committed by `close()`.
 *
 * @typedef {object} Writable
 * @property {(chunk: { type: 'write', position: number, data: Uint8Array } | { type: 'truncate', size: number }) => Promise<void>} write
 * @property {() => Promise<void>} close
 */

/**
 * A `FileSystemSyncAccessHandle`: the synchronous calls a worker gets. Every one
 * of them may throw a `DOMException`, which is what the status mapping is for.
 *
 * @typedef {object} SyncFile
 * @property {(buffer: Uint8Array, options?: { at?: number }) => number} read
 * @property {(buffer: Uint8Array, options?: { at?: number }) => number} write
 * @property {(size: number) => void} truncate
 * @property {() => number} getSize
 * @property {() => void} flush
 * @property {() => void} close
 */

/**
 * The part of `navigator.locks` this provider uses.
 *
 * @typedef {object} LockManager
 * @property {(name: string, options: { mode: 'exclusive', ifAvailable: boolean }, callback: (lock: unknown) => Promise<unknown> | undefined) => Promise<unknown>} request
 */

/**
 * One open handle: what it was opened on, where its offset is, and what closing
 * it has to release.
 *
 * @typedef {object} Open
 * @property {'file' | 'directory'} kind
 * @property {DirectoryHandle | FileHandle} node the handle behind it
 * @property {number} flags bits from {@link OPEN}
 * @property {number} offset where the next read or write starts
 * @property {number} size how many bytes the file holds, as the handle knows it
 * @property {string[] | null} names a directory's entries, once `scan` has listed them
 * @property {SyncFile | null} sync the worker's access handle, when there is one
 * @property {Snapshot | null} snapshot the bytes a main-thread read handle reads
 * @property {(() => void) | null} release the Web Lock it holds, if any
 */

/** The prefix a lock carries, so a lock is this filesystem's and not another app's. */
const LOCK_PREFIX = 'wdos:';

/**
 * A DOMException's name, which is the only portable part of it: a quota refusal
 * and a lock refusal are both `Error`s in a check, and both have to reach the
 * ABI as a number.
 *
 * @param {unknown} error what a call threw
 * @returns {string} the name, or the empty string when it has none
 */
function nameOf(error) {
  return typeof error === 'object' && error !== null && 'name' in error ? String(error.name) : '';
}

/**
 * The status a browser failure means.
 *
 * `NotFoundError` is the caller's business — a missing parent is `-2`, but a
 * directory's attempt to become a file is not — so the caller says what a miss
 * means. Everything else is the same wherever it happens.
 *
 * @param {unknown} error what a call threw
 * @param {number} [missing=STATUS.notFound] what `NotFoundError` means here
 * @returns {number} the status the ABI speaks
 */
export function statusOf(error, missing = STATUS.notFound) {
  switch (nameOf(error)) {
    case 'NotFoundError':
      return missing;
    case 'QuotaExceededError':
      return STATUS.noSpace;
    case 'NoModificationAllowedError':
    case 'NotAllowedError':
    case 'InvalidAccessError':
      return STATUS.busy;
    default:
      return STATUS.invalid;
  }
}

/**
 * A normalized path, or null when it is not one.
 *
 * @param {string} path a path in the provider's namespace
 * @returns {string | null} the normalized path, or null when it is not one
 */
function normalized(path) {
  if (path === '') return null;
  try {
    return normalize(path);
  } catch {
    return null;
  }
}

/**
 * A provider over one OPFS directory.
 *
 * @implements {Provider}
 */
export class OpfsProvider {
  /** @type {DirectoryHandle} */
  #root;

  /** @type {LockManager | null} */
  #locks;

  /** @type {((file: FileHandle) => Promise<SyncFile>) | null} */
  #sync;

  /** @type {Map<number, Open>} */
  #handles = new Map();

  #next = 1;

  /**
   * @param {object} options what the store is
   * @param {DirectoryHandle} options.root the directory the mount owns
   * @param {LockManager | null} [options.locks] `navigator.locks`, when a write should hold one
   * @param {((file: FileHandle) => Promise<SyncFile>) | null} [options.sync] the worker bridge, when there is a worker to ask
   */
  constructor({ root, locks = null, sync = null }) {
    this.#root = root;
    this.#locks = locks;
    this.#sync = sync;
  }

  // Keep only the most recent handle of each kind for a pending Replace.
  /** @type {Map<string,{node:object,id:number}>} */
  #pickerHandles = new Map();
  #pickerId = 0;
  /** @param {string} kind @param {object} node */
  async #identity(kind, node) {
    const prior = this.#pickerHandles.get(kind);
    const entry = /** @type {{isSameEntry?:(other:object)=>Promise<boolean>}} */ (node);
    if (prior && (prior.node === node || await entry.isSameEntry?.(prior.node))) return prior.id;
    const id = ++this.#pickerId;
    this.#pickerHandles.set(kind, {node,id});
    return id;
  }

  /** @param {string} path @param {AbortSignal} [signal] */
  async listing(path, signal) {
    try {
      let dir = this.#root;
      for (const part of path.split('/').filter(Boolean)) dir = await dir.getDirectoryHandle(part);
      const rows = [];
      for await (const entry of dir.values()) {
        if (signal?.aborted) return STATUS.invalid;
        const kind = /** @type {{kind?:string}} */ (entry).kind;
        rows.push((kind === 'directory' ? 'd' : kind === 'file' ? 'f' : 'x') + entry.name);
      }
      return rows;
    } catch (error) { return nameOf(error) === 'TypeMismatchError' ? STATUS.notDirectory : statusOf(error); }
  }

  /** @param {string} path @param {boolean} listing */
  async picker(path, listing) {
    let parent = this.#root;
    const parts = path.split('/').filter(Boolean);
    const name = listing ? undefined : parts.pop();
    for (const part of parts) parent = await parent.getDirectoryHandle(part);
    if (listing) {
      const kinds = new Map();
      async function* entries() {
        let count = 0;
        for await (const e of parent.values()) {
          if (++count > 256) throw new RangeError('picker limit');
          const kind = /** @type {{kind?:string}} */ (e).kind;
          kinds.set(e.name, kind === 'directory' ? 'd' : kind === 'file' ? 'f' : 'x');
          yield e;
        }
      }
      return (await boundedNames(entries())).map(name => kinds.get(name) + name);
    }
    if (!name) return `d:${await this.#identity('dir', parent)}`;
    try { return `d:${await this.#identity('dir', await parent.getDirectoryHandle(name))}`; }
    catch (e) {
      if (nameOf(e) === 'NotFoundError') return 'm';
      if (nameOf(e) !== 'TypeMismatchError') throw e;
    }
    const handle = await parent.getFileHandle(name);
    const file = await handle.getFile();
    return `f:${await this.#identity('file',handle)}:${file.size}:${/** @type {{lastModified?:number}} */ (file).lastModified}`;
  }

  /** @returns {number} how many handles are open */
  get openHandles() {
    return this.#handles.size;
  }
  /** File System Access handles do not expose symlink/special-file creation. */
  get safeExtraction() { return true; }

  /** @returns {LockManager | null} the lock manager writes hold a name in */
  get locks() {
    return this.#locks;
  }

  /**
   * Open a path: a file, a directory, or the root of the mount.
   *
   * A file opened for writing takes the Web Lock named after it before anything
   * is written, and a lock another tab holds is `STATUS.busy` rather than a wait
   * that never ends. Reading takes no lock, so two programs may read one file.
   *
   * @param {string} path absolute path in the provider's namespace
   * @param {number} [flags=OPEN.read] bits from {@link OPEN}
   * @returns {Promise<number>} a handle, or a negative {@link STATUS}
   */
  async open(path, flags = OPEN.read) {
    const target = normalized(path);
    if (target === null) return STATUS.invalid;

    const writing = (flags & OPEN.write) !== 0;
    const parts = target.split('/').filter((part) => part !== '');
    const name = parts.pop();
    if (name === undefined) return this.#adopt({ kind: 'directory', node: this.#root, flags });

    /** @type {DirectoryHandle} */
    let parent;
    try {
      parent = this.#root;
      for (const part of parts) parent = await parent.getDirectoryHandle(part);
    } catch (error) {
      return statusOf(error);
    }

    /** @type {{ kind: 'file', node: FileHandle } | { kind: 'directory', node: DirectoryHandle } | null} */
    let found = null;
    try {
      const node = await parent.getFileHandle(name, { create: writing && (flags & OPEN.create) !== 0 });
      found = { kind: 'file', node };
    } catch (error) {
      const reason = nameOf(error);
      if (reason !== 'NotFoundError' && reason !== 'TypeMismatchError') return statusOf(error);
      try {
        found = { kind: 'directory', node: await parent.getDirectoryHandle(name) };
      } catch (nested) {
        // A missing name is the caller's answer only when the file lookup was
        // looking for something that is not there: `create` without a parent is
        // still not found, and a directory named like a file is not a file.
        return statusOf(nested, reason === 'NotFoundError' ? STATUS.notFound : STATUS.invalid);
      }
    }

    if (found.kind === 'directory') return this.#adopt({ kind: 'directory', node: found.node, flags });
    return this.#openFile(found.node, target, flags);
  }

  /**
   * Take a file for reading or writing, and hold whatever closing it must free.
   *
   * @param {FileHandle} node the file handle
   * @param {string} target the path it was opened at, for the lock's name
   * @param {number} flags bits from {@link OPEN}
   * @returns {Promise<number>} a handle, or a negative {@link STATUS}
   */
  async #openFile(node, target, flags) {
    const writing = (flags & OPEN.write) !== 0;
    const truncate = (flags & OPEN.truncate) !== 0;

    /** @type {(() => void) | null} */
    let release = null;
    if (writing) {
      release = await this.#lock(target);
      if (release === null) return STATUS.busy;
    }

    /** @type {Open} */
    const open = {
      kind: 'file',
      node,
      flags,
      offset: 0,
      size: 0,
      names: null,
      sync: null,
      snapshot: null,
      release,
    };

    try {
      if (this.#sync) {
        open.sync = await this.#sync(node);
        if (writing && truncate) open.sync.truncate(0);
        open.size = open.sync.getSize();
        return this.#adopt(open);
      }

      if (writing) {
        // `truncate` is a change like a write, so it commits the same way: one
        // empty staging, closed, at the open.
        if (truncate) await this.#empty(node);
        open.size = truncate ? 0 : (await node.getFile()).size;
        return this.#adopt(open);
      }

      open.snapshot = await node.getFile();
      open.size = open.snapshot.size;
      return this.#adopt(open);
    } catch (error) {
      if (release) release();
      return statusOf(error);
    }
  }

  /**
   * Empty a file in one committed staging.
   *
   * @param {FileHandle} node the file to empty
   * @returns {Promise<void>} resolves once the store holds the empty file
   */
  async #empty(node) {
    const writable = await node.createWritable({ keepExistingData: false });
    await writable.close();
  }

  /**
   * Take the Web Lock a written file is named after.
   *
   * `ifAvailable` is the whole point: a lock another machine holds is reported,
   * not queued, because a kernel polling a syscall has no way to wait.
   *
   * @param {string} path the file's path in the provider's namespace
   * @returns {Promise<(() => void) | null>} releases the lock, or null when it is held elsewhere
   */
  async #lock(path) {
    const locks = this.#locks;
    if (!locks) return () => {};

    /** @type {(() => void) | null} */
    let release = null;
    /** @type {Promise<boolean>} */
    const decided = new Promise((resolve) => {
      Promise.resolve(
        locks.request(`${LOCK_PREFIX}${path}`, { mode: 'exclusive', ifAvailable: true }, (lock) => {
          if (!lock) {
            resolve(false);
            return undefined;
          }
          return new Promise((done) => {
            release = () => done(undefined);
            resolve(true);
          });
        }),
      ).catch(() => resolve(false));
    });

    if (!(await decided)) return null;
    return release ?? (() => {});
  }

  /**
   * @param {Partial<Open> & { kind: 'file' | 'directory', node: DirectoryHandle | FileHandle, flags: number }} open what is being opened
   * @returns {number} its handle
   */
  #adopt(open) {
    const handle = this.#next;
    this.#next += 1;
    /** @type {Open} */
    const complete = {
      offset: 0,
      size: 0,
      names: null,
      sync: null,
      snapshot: null,
      release: null,
      ...open,
    };
    this.#handles.set(handle, complete);
    return handle;
  }

  /**
   * Read bytes at a handle's offset. The main thread reads a snapshot, so its
   * answer is a promise; a worker's access handle answers at once.
   *
   * @param {number} handle the open handle
   * @param {Uint8Array} buffer destination; `buffer.length` is the capacity
   * @returns {number | Promise<number>} bytes read, or a negative {@link STATUS}
   */
  read(handle, buffer) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind === 'directory') return STATUS.isDirectory;
    if ((open.flags & OPEN.read) === 0) return STATUS.invalid;

    if (open.sync) {
      try {
        const count = open.sync.read(buffer, { at: open.offset });
        open.offset += count;
        return count;
      } catch (error) {
        return statusOf(error);
      }
    }

    const snapshot = open.snapshot;
    if (!snapshot) return STATUS.invalid;

    const at = open.offset;
    return Promise.resolve(snapshot.slice(at, at + buffer.length).arrayBuffer())
      .then((bytes) => {
        const chunk = new Uint8Array(bytes);
        const count = Math.min(chunk.length, buffer.length);
        buffer.set(chunk.subarray(0, count));
        open.offset = at + count;
        return count;
      })
      .catch((error) => statusOf(error));
  }

  /**
   * Write bytes at a handle's offset, extending the file with zeros when the
   * write passes the end. A main-thread write commits at once, in one staging of
   * its own, so the name holds the bytes as soon as the call answers.
   *
   * @param {number} handle the open handle
   * @param {Uint8Array} bytes the bytes to write
   * @returns {number | Promise<number>} bytes written, or a negative {@link STATUS}
   */
  write(handle, bytes) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind === 'directory') return STATUS.isDirectory;
    if ((open.flags & OPEN.write) === 0) return STATUS.invalid;

    if (open.sync) {
      try {
        const count = open.sync.write(bytes, { at: open.offset });
        open.offset += count;
        open.size = Math.max(open.size, open.offset);
        return count;
      } catch (error) {
        return statusOf(error);
      }
    }

    // Each write stages its own copy of the file, writes at the offset and
    // commits it. `keepExistingData` keeps what is past the write, which is what a
    // write at an offset means; a handle that is written to and never closed still
    // leaves its bytes in the store.
    const at = open.offset;
    const node = /** @type {FileHandle} */ (open.node);
    return Promise.resolve(node.createWritable({ keepExistingData: true }))
      .then(async (writable) => {
        await writable.write({ type: 'write', position: at, data: bytes });
        await writable.close();
        open.offset = at + bytes.length;
        open.size = Math.max(open.size, open.offset);
        return bytes.length;
      })
      .catch((error) => statusOf(error));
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
    else if (whence === SEEK.end) base = open.size;
    else return STATUS.invalid;

    const next = base + offset;
    if (next < 0) return STATUS.invalid;
    open.offset = next;
    return next;
  }

  /**
   * Write one directory entry name into a buffer: `.`, `..`, then the names the
   * store lists. The listing is read once per open handle, so a kernel walking a
   * directory by index does not re-list it per entry.
   *
   * @param {number} handle a handle on a directory
   * @param {number} index which entry to fetch
   * @param {Uint8Array} buffer destination; `buffer.length` is the capacity
   * @returns {number | Promise<number>} bytes written, or a negative {@link STATUS}
   */
  scan(handle, index, buffer) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind !== 'directory') return STATUS.notDirectory;
    if (!Number.isInteger(index) || index < 0) return STATUS.invalid;

    if (open.names) return this.#nameAt(open, index, buffer);

    const node = /** @type {DirectoryHandle} */ (open.node);
    return Promise.resolve(this.#list(node))
      .then((names) => {
        open.names = names;
        return this.#nameAt(open, index, buffer);
      })
      .catch((error) => statusOf(error));
  }

  /**
   * @param {DirectoryHandle} node the directory to list
   * @returns {Promise<string[]>} its entries' names, in the store's order
   */
  async #list(node) {
    /** @type {string[]} */
    const names = [];
    for await (const entry of node.values()) names.push(entry.name);
    return names;
  }

  /**
   * @param {Open} open an open directory
   * @param {number} index which entry
   * @param {Uint8Array} buffer destination
   * @returns {number} bytes written, zero at the end of the listing
   */
  #nameAt(open, index, buffer) {
    const names = open.names ?? [];
    const name = index === 0 ? '.' : index === 1 ? '..' : names[index - 2];
    if (name === undefined) return STATUS.ok;

    const bytes = new TextEncoder().encode(name);
    const count = Math.min(bytes.length, buffer.length);
    buffer.set(bytes.subarray(0, count));
    return count;
  }

  /**
   * Create an empty directory. The parent must exist, and a name that is already
   * there is `STATUS.invalid` as it is in the memory provider: OPFS would answer
   * the existing directory and call it success.
   *
   * @param {string} path absolute path in the provider's namespace
   * @returns {Promise<number>} {@link STATUS.ok} or a negative {@link STATUS}
   */
  async mkdir(path) {
    const target = normalized(path);
    if (target === null || target === '/') return STATUS.invalid;

    const parts = target.split('/').filter((part) => part !== '');
    const name = parts.pop();
    if (name === undefined) return STATUS.invalid;

    /** @type {DirectoryHandle} */
    let parent;
    try {
      parent = this.#root;
      for (const part of parts) parent = await parent.getDirectoryHandle(part);
    } catch (error) {
      return statusOf(error);
    }

    try {
      await parent.getDirectoryHandle(name);
      return STATUS.invalid;
    } catch (error) {
      if (nameOf(error) !== 'NotFoundError') return STATUS.invalid;
    }

    try {
      await parent.getDirectoryHandle(name, { create: true });
      return STATUS.ok;
    } catch (error) {
      return statusOf(error);
    }
  }

  /**
   * Remove a file or an empty directory. OPFS refuses a non-empty directory and
   * this provider passes that refusal on as `STATUS.invalid`, never recursing.
   *
   * @param {string} path absolute path in the provider's namespace
   * @returns {Promise<number>} {@link STATUS.ok} or a negative {@link STATUS}
   */
  async remove(path) {
    const target = normalized(path);
    if (target === null || target === '/') return STATUS.invalid;

    const parts = target.split('/').filter((part) => part !== '');
    const name = parts.pop();
    if (name === undefined) return STATUS.invalid;

    /** @type {DirectoryHandle} */
    let parent;
    try {
      parent = this.#root;
      for (const part of parts) parent = await parent.getDirectoryHandle(part);
    } catch (error) {
      return statusOf(error);
    }

    try {
      await parent.removeEntry(name, { recursive: false });
      return STATUS.ok;
    } catch (error) {
      return nameOf(error) === 'InvalidModificationError' ? STATUS.invalid : statusOf(error);
    }
  }

  /**
   * Close a handle: flush and close a worker's access handle, then release the
   * lock the file was opened under. A main-thread write has already committed.
   *
   * @param {number} handle the handle to release
   * @returns {number | Promise<number>} {@link STATUS.ok}, or a negative {@link STATUS}
   */
  close(handle) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    this.#handles.delete(handle);

    const release = open.release;
    open.release = null;
    /** @returns {void} */
    const unlock = () => {
      if (release) release();
    };

    if (open.sync) {
      try {
        open.sync.flush();
      } catch {
        // A handle the store already closed has nothing to flush.
      }
      try {
        open.sync.close();
      } catch {
        // Closing twice is not a failure of the close the kernel asked for.
      }
    }

    unlock();
    return STATUS.ok;
  }
}
