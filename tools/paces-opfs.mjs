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
import { beginCheck } from './paces-control.mjs';

import { OpfsProvider, statusOf } from '../src/fs/providers/opfs.js';
import { FakeDirectory, addFile, domError, lockManager, store } from './opfs-fake.mjs';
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
  const finish = beginCheck(`opfs / ${name}`);
  if (finish === null) return;
  try {
    await fn();
    results.push({ name, status: 'ok' });
  } catch (error) {
    results.push({
      name,
      status: 'fail',
      error: error instanceof Error ? error : new Error(String(error)),
    });
  } finally {
    finish();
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

/* ---------------------------------------------------------------- provider */

await check('a file is created, written and read back through the async tree', async () => {
  const fs = new OpfsProvider({ root: store() });

  const out = await fs.open('/notes.txt', OPEN.write | OPEN.create | OPEN.truncate);
  assert.ok(out >= 0, `open answered ${String(out)}`);
  assert.equal(await fs.write(out, bytes('hello')), 5);

  // The bytes are in the store before any close: a handle another program opens
  // now sees them, which is what a program that writes and reads back needs.
  const early = await fs.open('/notes.txt', OPEN.read);
  const seen = new Uint8Array(32);
  assert.equal(await fs.read(early, seen), 5, 'a write commits at once, not on close');
  assert.equal(text(seen.subarray(0, 5)), 'hello');
  assert.equal(await fs.close(early), STATUS.ok);
  assert.equal(await fs.close(out), STATUS.ok);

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

  // The write committed in its own staging, so closing has nothing to wait for.
  assert.equal(host.syscall(SYSCALL.close, fd), STATUS.ok, 'the bytes are in the store, so close answers at once');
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
