/**
 * A fake Origin Private File System, for checks that need a mount without a
 * browser.
 *
 * It is the part of the File System Access API `src/fs/providers/opfs.js` uses —
 * lookups, removal, an async listing, a snapshot reader, a staging writer and a
 * worker's sync access handle — over a tree in memory, and it throws the same
 * DOMExceptions the real store throws. Two check modules share it: the OPFS
 * provider's own paces, and the compiled prompt's, which mounts it at `/home` to
 * prove a line waits for a pending call and finishes when it settles.
 */

/**
 * A DOMException with a name and nothing else, which is all the provider reads.
 *
 * @param {string} name the DOMException's name
 * @returns {Error} an error that carries it
 */
export function domError(name) {
  const error = new Error(name);
  error.name = name;
  return error;
}

/** One directory of the fake store. */
export class FakeDirectory {
  /** @param {string} name the directory's name */
  constructor(name) {
    this.name = name;
    /** @type {Map<string, FakeDirectory | FakeFile>} */
    this.entries = new Map();
  }

  /**
   * @param {string} name the entry to find
   * @param {{ create?: boolean }} [options] whether to make it
   * @returns {Promise<FakeDirectory>} the directory
   */
  async getDirectoryHandle(name, { create = false } = {}) {
    const entry = this.entries.get(name);
    if (entry) {
      if (!(entry instanceof FakeDirectory)) throw domError('TypeMismatchError');
      return entry;
    }
    if (!create) throw domError('NotFoundError');
    const made = new FakeDirectory(name);
    this.entries.set(name, made);
    return made;
  }

  /**
   * @param {string} name the entry to find
   * @param {{ create?: boolean }} [options] whether to make it
   * @returns {Promise<FakeFile>} the file
   */
  async getFileHandle(name, { create = false } = {}) {
    const entry = this.entries.get(name);
    if (entry) {
      if (!(entry instanceof FakeFile)) throw domError('TypeMismatchError');
      return entry;
    }
    if (!create) throw domError('NotFoundError');
    const made = new FakeFile(name);
    this.entries.set(name, made);
    return made;
  }

  /**
   * @param {string} name the entry to remove
   * @returns {Promise<void>} resolves once it is gone
   */
  async removeEntry(name) {
    const entry = this.entries.get(name);
    if (!entry) throw domError('NotFoundError');
    if (entry instanceof FakeDirectory && entry.entries.size > 0) {
      throw domError('InvalidModificationError');
    }
    this.entries.delete(name);
  }

  /** @returns {AsyncGenerator<FakeDirectory | FakeFile>} the entries, in insertion order */
  async *values() {
    for (const entry of this.entries.values()) yield entry;
  }
}

/**
 * One file of the fake store: a byte array, a snapshot reader, a staging writer
 * and a worker's access handle. `quota` is how many bytes it will accept.
 */
export class FakeFile {
  /**
   * @param {string} name the file's name
   * @param {number | null} [quota] the most bytes it will hold, or null for no limit
   */
  constructor(name, quota = null) {
    this.name = name;
    /** @type {Uint8Array} */
    this.data = new Uint8Array(0);
    /** @type {number | null} */
    this.quota = quota;
  }

  /** @returns {Promise<{ size: number, slice: (start?: number, end?: number) => { arrayBuffer: () => Promise<ArrayBuffer> } }>} a snapshot */
  async getFile() {
    const data = this.data;
    return {
      size: data.length,
      slice: (start = 0, end = data.length) => ({
        arrayBuffer: async () => data.slice(start, end).buffer,
      }),
    };
  }

  /**
   * @param {{ keepExistingData?: boolean }} [options] whether the staged write starts from the bytes on disk
   * @returns {Promise<FakeWritable>} the staging stream
   */
  async createWritable({ keepExistingData = false } = {}) {
    return new FakeWritable(this, keepExistingData);
  }

  /** @returns {Promise<FakeSync>} the worker's access handle */
  async createSyncAccessHandle() {
    return new FakeSync(this);
  }
}

/** A `createWritable()` stream: writes land in a staged copy until `close()`. */
export class FakeWritable {
  /**
   * @param {FakeFile} file the file it commits to
   * @param {boolean} keepExistingData whether the staging starts from the file's bytes
   */
  constructor(file, keepExistingData) {
    this.file = file;
    /** @type {Uint8Array} */
    this.pending = keepExistingData ? file.data.slice() : new Uint8Array(0);
  }

  /**
   * @param {{ type: 'write', position: number, data: Uint8Array } | { type: 'truncate', size: number }} chunk the change to stage
   * @returns {Promise<void>} resolves once it is staged
   */
  async write(chunk) {
    if (chunk.type === 'truncate') {
      this.pending = new Uint8Array(0);
      return;
    }

    const end = chunk.position + chunk.data.length;
    const quota = this.file.quota;
    if (quota !== null && end > quota) throw domError('QuotaExceededError');
    if (end > this.pending.length) {
      const grown = new Uint8Array(end);
      grown.set(this.pending);
      this.pending = grown;
    }
    this.pending.set(chunk.data, chunk.position);
  }

  /** @returns {Promise<void>} resolves once the bytes are committed */
  async close() {
    this.file.data = this.pending;
  }
}

/** A `createSyncAccessHandle()`: every call answers at once, as a worker's does. */
export class FakeSync {
  /** @param {FakeFile} file the file it reads and writes */
  constructor(file) {
    this.file = file;
    this.flushed = 0;
    this.closed = false;
  }

  /**
   * @param {Uint8Array} buffer destination
   * @param {{ at?: number }} [options] where to read from
   * @returns {number} bytes read
   */
  read(buffer, { at = 0 } = {}) {
    const count = Math.min(buffer.length, Math.max(0, this.file.data.length - at));
    if (count > 0) buffer.set(this.file.data.subarray(at, at + count));
    return count;
  }

  /**
   * @param {Uint8Array} bytes what to write
   * @param {{ at?: number }} [options] where to write it
   * @returns {number} bytes written
   */
  write(bytes, { at = 0 } = {}) {
    const end = at + bytes.length;
    const quota = this.file.quota;
    if (quota !== null && end > quota) throw domError('QuotaExceededError');
    if (end > this.file.data.length) {
      const grown = new Uint8Array(end);
      grown.set(this.file.data);
      this.file.data = grown;
    }
    this.file.data.set(bytes, at);
    return bytes.length;
  }

  /** @param {number} size how long the file becomes */
  truncate(size) {
    const kept = this.file.data.slice(0, size);
    const grown = new Uint8Array(size);
    grown.set(kept);
    this.file.data = grown;
  }

  /** @returns {number} how many bytes the file holds */
  getSize() {
    return this.file.data.length;
  }

  /** @returns {void} */
  flush() {
    this.flushed += 1;
  }

  /** @returns {void} */
  close() {
    this.closed = true;
  }
}

/** @returns {FakeDirectory} an empty store */
export function store() {
  return new FakeDirectory('');
}

/**
 * Put a file in a directory.
 *
 * @param {FakeDirectory} dir where it goes
 * @param {string} name the file's name
 * @param {number | null} [quota] the most bytes it will hold
 * @returns {FakeFile} the file
 */
export function addFile(dir, name, quota = null) {
  const file = new FakeFile(name, quota);
  dir.entries.set(name, file);
  return file;
}

/**
 * `navigator.locks` in one process: a name is held while its callback's promise
 * is pending, and `ifAvailable` answers null instead of queueing.
 *
 * @returns {{ request: (name: string, options: { mode: 'exclusive', ifAvailable: boolean }, callback: (lock: unknown) => Promise<unknown> | undefined) => Promise<unknown> }} the manager
 */
export function lockManager() {
  /** @type {Set<string>} */
  const held = new Set();
  return {
    async request(name, options, callback) {
      if (held.has(name)) {
        if (options.ifAvailable) return callback(null);
        throw new Error(`${name} is held`);
      }
      held.add(name);
      try {
        return await callback({ name });
      } finally {
        held.delete(name);
      }
    },
  };
}

/** @returns {Promise<void>} one turn of the event loop, so every settled promise has run */
export function quiet() {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}
