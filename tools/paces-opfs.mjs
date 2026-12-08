/**
 * OPFS paces: the `/home` provider over a fake directory handle.
 *
 * `src/fs/providers/opfs.js` takes its browser surface as an argument — a
 * directory handle, a lock manager and a worker bridge — so the real provider
 * runs here against a tree in memory that throws the same DOMExceptions OPFS
 * throws. Two things are checked that a browser pace could not check as
 * precisely: which status a quota or a lock refusal becomes, and that a retried
 * call joins the request the first call started.
 *
 * Run by `npm run paces`, after the VFS checks.
 */

import assert from 'node:assert/strict';

import { OpfsProvider, statusOf } from '../src/fs/providers/opfs.js';
import { MemoryProvider } from '../src/fs/providers/memory.js';
import { createRoot } from '../src/fs/root.js';
import { OPEN, SEEK, STATUS } from '../src/fs/status.js';
import { Host, Memory, SYSCALL } from '../src/os/index.js';

/** @type {{ name: string, status: 'ok' | 'fail', error?: Error }[]} one entry per check */
const results = [];

/**
 * Run one check and record its outcome instead of throwing.
 *
 * @param {string} name what the check proves, printed beside the tally
 * @param {() => void | Promise<void>} fn the check itself; it throws on failure
 * @returns {Promise<void>} resolves once the outcome is recorded
 */
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, status: 'ok' });
  } catch (error) {
    results.push({
      name,
      status: 'fail',
      error: error instanceof Error ? error : new Error(String(error)),
    });
  }
}

/** @param {string} text the text to encode @returns {Uint8Array} its UTF-8 bytes */
function bytes(text) {
  return new TextEncoder().encode(text);
}

/** @param {Uint8Array} data the bytes to decode @returns {string} the decoded text */
function text(data) {
  return new TextDecoder().decode(data);
}

/** @returns {Promise<void>} one turn of the event loop, so every settled promise has run */
function quiet() {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

/**
 * A DOMException with a name and nothing else, which is all the provider reads.
 *
 * @param {string} name the DOMException's name
 * @returns {Error} an error that carries it
 */
function domError(name) {
  const error = new Error(name);
  error.name = name;
  return error;
}

/**
 * One directory of the fake store: the lookups, the removal and the listing the
 * provider uses, with the failures the real API raises.
 */
class FakeDirectory {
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
class FakeFile {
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
class FakeWritable {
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
class FakeSync {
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
function store() {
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
function addFile(dir, name, quota = null) {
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
function lockManager() {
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

/* ---------------------------------------------------------------- provider */

await check('a file is created, written and read back through the async tree', async () => {
  const fs = new OpfsProvider({ root: store() });

  const out = await fs.open('/notes.txt', OPEN.write | OPEN.create | OPEN.truncate);
  assert.ok(out >= 0, `open answered ${String(out)}`);
  assert.equal(await fs.write(out, bytes('hello')), 5);
  assert.equal(await fs.close(out), STATUS.ok, 'closing commits the staged write');

  const input = await fs.open('/notes.txt', OPEN.read);
  const buffer = new Uint8Array(32);
  assert.equal(await fs.read(input, buffer), 5);
  assert.equal(text(buffer.subarray(0, 5)), 'hello');
  assert.equal(await fs.read(input, buffer), 0, 'and then the end of the file');
  assert.equal(await fs.close(input), STATUS.ok);
  assert.equal(fs.openHandles, 0);
});

await check("the worker's sync access handle serves the same calls at once", async () => {
  const fs = new OpfsProvider({ root: store(), sync: (file) => file.createSyncAccessHandle() });

  const handle = await fs.open('/sync.txt', OPEN.read | OPEN.write | OPEN.create);
  assert.ok(handle >= 0);
  assert.equal(fs.write(handle, bytes('worker')), 6, 'a sync handle answers a number, not a promise');
  assert.equal(fs.seek(handle, 0, SEEK.start), 0);
  assert.equal(fs.seek(handle, 3, SEEK.current), 3, 'whence current moves from the offset');

  const buffer = new Uint8Array(8);
  assert.equal(fs.read(handle, buffer), 3);
  assert.equal(text(buffer.subarray(0, 3)), 'ker');

  assert.equal(fs.seek(handle, 2, SEEK.end), 8, 'whence end counts the size the handle knows');
  assert.equal(fs.close(handle), STATUS.ok);
});

await check('a directory lists . and .. and then its names, once', async () => {
  const root = store();
  const docs = await root.getDirectoryHandle('docs', { create: true });
  addFile(docs, 'a');
  addFile(docs, 'b');
  const fs = new OpfsProvider({ root });

  const handle = await fs.open('/docs', OPEN.read);
  const buffer = new Uint8Array(16);
  /** @type {string[]} */
  const names = [];
  for (let index = 0; index < 8; index += 1) {
    const count = await fs.scan(handle, index, buffer);
    if (count <= 0) {
      assert.equal(count, 0, 'the end of the listing is zero, not an error');
      break;
    }
    names.push(text(buffer.subarray(0, count)));
  }
  assert.deepEqual(names, ['.', '..', 'a', 'b']);

  // The listing is cached on the handle, so a second walk answers a number.
  assert.equal(typeof fs.scan(handle, 2, buffer), 'number', 'a listed directory answers at once');
  assert.equal(await fs.close(handle), STATUS.ok);
});

await check('mkdir and remove answer what the memory provider answers', async () => {
  const fs = new OpfsProvider({ root: store() });

  assert.equal(await fs.mkdir('/d'), STATUS.ok);
  assert.equal(await fs.mkdir('/d'), STATUS.invalid, 'a name that is there is -7, as in memory');
  assert.equal(await fs.mkdir('/missing/d'), STATUS.notFound);
  assert.equal(await fs.mkdir('/'), STATUS.invalid, 'the root cannot be made');

  const made = await fs.open('/d/a', OPEN.write | OPEN.create);
  assert.ok(made >= 0);
  assert.equal(await fs.write(made, bytes('x')), 1);
  assert.equal(await fs.close(made), STATUS.ok);

  assert.equal(await fs.remove('/d'), STATUS.invalid, 'a non-empty directory stays');
  assert.equal(await fs.remove('/d/a'), STATUS.ok);
  assert.equal(await fs.remove('/d'), STATUS.ok, 'an empty directory goes');
  assert.equal(await fs.remove('/d'), STATUS.notFound);
  assert.equal(await fs.remove('/'), STATUS.invalid);
  assert.equal(await fs.remove('/nothing/a'), STATUS.notFound, 'a missing parent is -2');
});

await check('a file opened for writing holds its lock, so a second opener is -8', async () => {
  const root = store();
  const locks = lockManager();
  const first = new OpfsProvider({ root, locks });
  const second = new OpfsProvider({ root, locks });

  const holding = await first.open('/shared.txt', OPEN.write | OPEN.create);
  assert.ok(holding >= 0);
  assert.equal(await second.open('/shared.txt', OPEN.write | OPEN.create), STATUS.busy, '-8: locked elsewhere');
  assert.ok((await second.open('/shared.txt', OPEN.read)) >= 0, 'reading takes no lock');

  assert.equal(await first.close(holding), STATUS.ok);
  assert.ok((await second.open('/shared.txt', OPEN.write | OPEN.create)) >= 0, 'and the lock is free again');
});

await check('a write over the quota is -5 through either backend', async () => {
  const root = store();
  addFile(root, 'tight.txt', 4);
  const asyncTree = new OpfsProvider({ root });

  const staged = await asyncTree.open('/tight.txt', OPEN.write);
  assert.equal(await asyncTree.write(staged, bytes('too much')), STATUS.noSpace, '-5: the quota is the answer');
  assert.equal(await asyncTree.close(staged), STATUS.ok);

  const syncTree = new OpfsProvider({ root, sync: (file) => file.createSyncAccessHandle() });
  const direct = await syncTree.open('/tight.txt', OPEN.write);
  assert.equal(syncTree.write(direct, bytes('too much')), STATUS.noSpace);
  assert.equal(syncTree.close(direct), STATUS.ok);
});

await check('the wrong kind of handle answers a status, not a crash', async () => {
  const root = store();
  addFile(root, 'f');
  const fs = new OpfsProvider({ root });

  const writeOnly = await fs.open('/f', OPEN.write);
  assert.equal(await fs.read(writeOnly, new Uint8Array(4)), STATUS.invalid, 'a write-only handle cannot read');

  const dir = await fs.open('/', OPEN.read);
  assert.equal(await fs.read(dir, new Uint8Array(4)), STATUS.isDirectory, '-4: is a directory');

  const file = await fs.open('/f', OPEN.read);
  assert.equal(await fs.scan(file, 0, new Uint8Array(4)), STATUS.notDirectory, '-3: not a directory');

  assert.equal(await fs.close(99), STATUS.badHandle, '-6: an unknown handle');
  assert.equal(await fs.open('/nope', OPEN.read), STATUS.notFound);
  assert.equal(await fs.open('/nope/deeper', OPEN.read), STATUS.notFound);
  assert.equal(await fs.open('', OPEN.read), STATUS.invalid);
});

await check('a browser failure becomes the status the ABI speaks', () => {
  assert.equal(statusOf(domError('NotFoundError')), STATUS.notFound);
  assert.equal(statusOf(domError('QuotaExceededError')), STATUS.noSpace);
  assert.equal(statusOf(domError('NoModificationAllowedError')), STATUS.busy, 'the second sync opener');
  assert.equal(statusOf(domError('NotAllowedError')), STATUS.busy);
  assert.equal(statusOf(domError('InvalidModificationError')), STATUS.invalid);
  assert.equal(statusOf(new Error('something else')), STATUS.invalid);
});

await check('createRoot takes /home from the provider, and leaves /tmp in memory', async () => {
  const fs = new OpfsProvider({ root: store() });
  const vfs = createRoot({ home: fs, seed: false });

  assert.equal(vfs.resolve('/home')?.mount.path, '/home', '/home is the mount the provider answers for');
  assert.ok(vfs.resolve('/tmp')?.mount.provider instanceof MemoryProvider, '/tmp stays a memory tree');

  const handle = await vfs.open('/home/x.txt', OPEN.write | OPEN.create | OPEN.truncate);
  assert.ok(handle >= 0);
  assert.ok(vfs.write(handle, bytes('home')) instanceof Promise, 'the mount answers a promise');
  await vfs.close(handle);
});

/* -------------------------------------------------------------------- host */

/**
 * A machine on a root whose `/home` is the fake store.
 *
 * @param {object} [options] what the store and the machine hold
 * @param {FakeDirectory} [options.root] the store `/home` answers from
 * @param {ReturnType<typeof lockManager> | null} [options.locks] the lock manager writes go through
 * @returns {{ host: Host, memory: Memory, vfs: import('../src/fs/vfs.js').Vfs, provider: OpfsProvider }} the parts
 */
function makeHome({ root = store(), locks = null } = {}) {
  const provider = new OpfsProvider({ root, locks });
  const vfs = createRoot({ home: provider, seed: false });
  const memory = new Memory();
  const host = new Host({ memory, terminal: { print() {}, clear() {} }, vfs });
  return { host, memory, vfs, provider };
}

/**
 * @param {Memory} memory the machine's image
 * @param {string} path the path to stage at 0x100
 * @returns {number} where it was staged
 */
function stage(memory, path) {
  memory.writeBytes(0x100, [...new TextEncoder().encode(path), 0]);
  return 0x100;
}

await check('a retried open, write, read and close all join across an OPFS mount', async () => {
  const { host, memory, provider } = makeHome();
  const path = stage(memory, '/home/notes.txt');
  const flags = OPEN.read | OPEN.write | OPEN.create | OPEN.truncate;

  assert.equal(host.syscall(SYSCALL.open, path, flags), STATUS.pending, '-1: the mount is working');
  await quiet();
  const fd = host.syscall(SYSCALL.open, path, flags);
  assert.ok(fd >= 0, `the retry answered ${String(fd)}`);
  assert.equal(host.inFlight, 0);

  memory.writeBytes(0x200, bytes('hi'));
  assert.equal(host.syscall(SYSCALL.write_file, fd, 0x200, 2), STATUS.pending);
  await quiet();
  assert.equal(host.syscall(SYSCALL.write_file, fd, 0x200, 2), 2, 'the retry reports the bytes written');

  assert.equal(host.syscall(SYSCALL.close, fd), STATUS.pending, 'committing the write waits too');
  await quiet();
  assert.equal(host.syscall(SYSCALL.close, fd), STATUS.ok, 'and the retry takes the answer');
  assert.equal(provider.openHandles, 0);

  assert.equal(host.syscall(SYSCALL.open, path, OPEN.read), STATUS.pending);
  await quiet();
  const input = host.syscall(SYSCALL.open, path, OPEN.read);
  assert.ok(input >= 0);

  assert.equal(host.syscall(SYSCALL.read, input, 0x300, 8), STATUS.pending);
  await quiet();
  assert.equal(host.syscall(SYSCALL.read, input, 0x300, 8), 2, 'the bytes arrive on the retry');
  assert.equal(memory.readString(0x300, 2), 'hi');
  host.syscall(SYSCALL.close, input);
  await quiet();
  assert.equal(provider.openHandles, 0);
});

await check('the busy and no-space answers reach the kernel unchanged', async () => {
  const { host, memory, vfs } = makeHome({ locks: lockManager() });
  const path = stage(memory, '/home/busy.txt');
  const flags = OPEN.write | OPEN.create;

  assert.equal(host.syscall(SYSCALL.open, path, flags), STATUS.pending);
  await quiet();
  assert.ok(host.syscall(SYSCALL.open, path, flags) >= 0, 'the first machine holds the file');

  const other = new Host({ memory: new Memory(), terminal: { print() {}, clear() {} }, vfs });
  other.memory.writeBytes(0x100, [...new TextEncoder().encode('/home/busy.txt'), 0]);
  assert.equal(other.syscall(SYSCALL.open, 0x100, flags), STATUS.pending, 'the second machine waits first');
  await quiet();
  assert.equal(other.syscall(SYSCALL.open, 0x100, flags), STATUS.busy, '-8: the first machine holds it');

  const root = store();
  addFile(root, 'tight.txt', 4);
  const tight = makeHome({ root });
  const tightPath = stage(tight.memory, '/home/tight.txt');
  assert.equal(tight.host.syscall(SYSCALL.open, tightPath, OPEN.write), STATUS.pending);
  await quiet();
  const fd = tight.host.syscall(SYSCALL.open, tightPath, OPEN.write);
  assert.ok(fd >= 0);

  tight.memory.writeBytes(0x200, bytes('too much'));
  assert.equal(tight.host.syscall(SYSCALL.write_file, fd, 0x200, 8), STATUS.pending);
  await quiet();
  assert.equal(tight.host.syscall(SYSCALL.write_file, fd, 0x200, 8), STATUS.noSpace, '-5: the quota is the answer');
});

/* ------------------------------------------------------------------ report */

const failed = results.filter((result) => result.status === 'fail');

console.log('\nopfs paces');
for (const result of results) {
  const label = result.status === 'ok' ? 'ok  ' : 'FAIL';
  console.log(`  ${label} opfs / ${result.name}`);
  if (result.error) {
    console.log(`       ${result.error.message.split('\n').join('\n       ')}`);
  }
}

console.log(`\n${results.length - failed.length} opfs checks passed, ${failed.length} failed`);

if (failed.length > 0) process.exitCode = 1;
