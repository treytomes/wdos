/**
 * Host-mount paces: the desktop's `fs_*` bridge behind `/mnt/host`.
 *
 * `src/fs/providers/host.js` takes its bridge as a set of promises, so the real
 * provider runs here against a tree in memory that throws the same words a
 * desktop's own filesystem throws — no Tauri, no window, no IPC. What is checked
 * is what the bridge's shape decides: a handle keeps the file and commits on
 * `close`, a listing is asked for once per handle, a failure's message becomes an
 * errno, and the mount is the same table entry the memory tree would be, so a
 * program cannot tell which filesystem it is on.
 *
 * Run by `npm run paces`, after the VFS checks.
 */

import assert from 'node:assert/strict';
import { beginCheck } from './paces-control.mjs';

import { HostProvider, hostStatus } from '../src/fs/providers/host.js';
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
  const finish = beginCheck(`host / ${name}`);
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

/** @returns {Promise<void>} one turn of the event loop, so settled promises have run */
function quiet() {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

/** @param {string} text UTF-8 text as bytes @returns {Uint8Array} its bytes */
const bytes = (text) => new TextEncoder().encode(text);

/**
 * @param {Uint8Array} data bytes @returns {string} them as text
 */
const text = (data) => new TextDecoder().decode(data);

/**
 * @param {string} path a path in the fake's namespace
 * @returns {string} the directory it lives in
 */
function parentOf(path) {
  const cut = path.lastIndexOf('/');
  return cut < 0 ? '' : path.slice(0, cut);
}

/**
 * A desktop host's filesystem in memory: files by path, directories by path, and
 * the words Rust's `io::Error` prints when something is not there.
 *
 * Reads and writes are whole-file, because the bridge's are, and every call is
 * counted so a check can prove that `scan` lists once per handle or that a
 * staged write reaches the disk on `close` and not before.
 *
 * `others` is the third kind the Rust bridge sends — a device, a socket, a fifo —
 * which this provider must refuse rather than read as a file.
 *
 * @returns {{
 *   files: Map<string, Uint8Array>,
 *   dirs: Set<string>,
 *   others: Set<string>,
 *   calls: { name: string, path: string }[],
 *   stat: (path: string) => Promise<{ name: string, kind: string, size: number, readonly: boolean }>,
 *   list: (path: string) => Promise<{ name: string, kind: string }[]>,
 *   read: (path: string) => Promise<Uint8Array>,
 *   write: (path: string, data: Uint8Array) => Promise<void>,
 *   mkdir: (path: string) => Promise<void>,
 *   remove: (path: string) => Promise<void>,
 * }} the bridge
 */
function fakeHost() {
  /** @type {Map<string, Uint8Array>} */
  const files = new Map();
  /** @type {Set<string>} */
  const dirs = new Set(['']);
  /** @type {Set<string>} */
  const others = new Set();
  /** @type {{ name: string, path: string }[]} */
  const calls = [];

  /**
   * @param {string} name the call's name
   * @param {string} path what it was asked for
   * @returns {void}
   */
  const record = (name, path) => {
    calls.push({ name, path });
  };

  /**
   * @param {string} path what was asked for
   * @returns {Error} the failure a desktop would answer
   */
  const missing = (path) => new Error(`${path}: No such file or directory (os error 2)`);

  return {
    files,
    dirs,
    others,
    calls,
    async stat(path) {
      record('stat', path);
      const data = files.get(path);
      if (data) {
        return { name: path.split('/').pop() ?? path, kind: 'file', size: data.length, readonly: false };
      }
      if (dirs.has(path)) {
        return { name: path === '' ? '/' : (path.split('/').pop() ?? path), kind: 'dir', size: 0, readonly: false };
      }
      if (others.has(path)) {
        return { name: path.split('/').pop() ?? path, kind: 'other', size: 0, readonly: false };
      }
      throw missing(path);
    },
    async list(path) {
      record('list', path);
      if (!dirs.has(path)) throw missing(path);
      /** @type {Set<string>} */
      const names = new Set();
      for (const key of files.keys()) {
        if (parentOf(key) !== path) continue;
        names.add(key.slice(path === '' ? 0 : path.length + 1));
      }
      for (const key of dirs) {
        if (key === '' || key === path) continue;
        if (parentOf(key) !== path) continue;
        names.add(key.slice(path === '' ? 0 : path.length + 1));
      }
      return [...names].map((name) => {
        const full = path === '' ? name : `${path}/${name}`;
        return { name, kind: files.has(full) ? 'file' : others.has(full) ? 'other' : 'dir' };
      });
    },
    async read(path) {
      record('read', path);
      if (dirs.has(path)) throw new Error(`${path}: Is a directory (os error 21)`);
      const data = files.get(path);
      if (!data) throw missing(path);
      return new Uint8Array(data);
    },
    async write(path, data) {
      record('write', path);
      files.set(path, new Uint8Array(data));
    },
    async mkdir(path) {
      record('mkdir', path);
      if (!dirs.has(parentOf(path))) throw missing(parentOf(path));
      dirs.add(path);
    },
    async remove(path) {
      record('remove', path);
      if (files.delete(path)) return;
      if (!dirs.has(path)) throw missing(path);
      const holdsFiles = [...files.keys()].some((key) => parentOf(key) === path);
      const holdsDirs = [...dirs].some((key) => key !== path && parentOf(key) === path);
      if (holdsFiles || holdsDirs) throw new Error(`${path}: Directory not empty (os error 39)`);
      dirs.delete(path);
    },
  };
}

/**
 * A tree with the host mounted at `/mnt/host`, as the desktop shell builds it.
 *
 * @returns {{ vfs: import('../src/fs/vfs.js').Vfs, host: ReturnType<typeof fakeHost> }} the table and the host behind it
 */
function mountOf() {
  const host = fakeHost();
  const vfs = createRoot({ host });
  return { vfs, host };
}

await check('picker snapshots are metadata only, bounded, read-only and scoped to the mounted provider', async () => {
  for (const root of ['/home', '/mnt/host']) {
    const fixture = fakeHost();
    const bridge = { ...fixture, async pickerList(/** @type {string} */ path) {
      const entries = await fixture.list(path);
      if (entries.length > 256) throw new RangeError();
      return entries;
    }};
    const { files, dirs, others, calls } = bridge;
    const vfs = createRoot({ host: bridge, home: new HostProvider(bridge) });
    const start = vfs.openHandles;
    /** @param {string} path @param {number} flags */
    async function snapshot(path, flags) {
      const fd = await vfs.open(path, flags);
      assert.ok(fd >= 0, `${path}: ${fd}`);
      try {
        const data = new Uint8Array(65536);
        const count = await vfs.read(fd, data);
        assert.ok(count >= 0);
        return new TextDecoder().decode(data.subarray(0, count));
      } finally { assert.equal(await vfs.close(fd), 0); }
    }
    assert.equal(await snapshot(root, 32769), '');
    for (let i = 0; i < 256; i++) files.set(`f${i}`, Uint8Array.of(1));
    assert.equal((await snapshot(root, 32769)).split('\n').length, 256);
    const token = await snapshot(`${root}/f1`, 16385);
    assert.ok(token.startsWith('f'));
    files.set('f256', Uint8Array.of(3));
    assert.equal(await vfs.open(root, 32769), STATUS.invalid);
    const ordinary = await vfs.open(root, OPEN.read);
    assert.ok(await vfs.scan(ordinary, 258, new Uint8Array(32)) > 0);
    assert.equal(await vfs.close(ordinary), 0);
    dirs.add('switch');
    assert.match(await snapshot(`${root}/switch`, 16385), /^d:/u);
    dirs.delete('switch'); files.set('switch', Uint8Array.of(4));
    assert.equal(await vfs.open(`${root}/switch`, 32769), STATUS.invalid);
    others.add('pipe');
    assert.match(await snapshot(`${root}/pipe`, 16385), /^x:/u);
    const pending = vfs.open(`${root}/f1`, 16385);
    vfs.remount(root, new HostProvider(bridge));
    assert.equal(await pending, STATUS.invalid);
    assert.notEqual(await snapshot(`${root}/f1`, 16385), token);
    assert.equal(vfs.openHandles, start);
    assert.equal(calls.some(call => call.name === 'read' || call.name === 'write'), false);
  }
});

await check('the host mounts at /mnt/host, and /mnt says where it is', async () => {
  const { vfs } = mountOf();
  assert.ok(vfs.mounts.includes('/mnt/host'), 'the table has the host at /mnt/host');

  const mnt = await vfs.open('/mnt', OPEN.read);
  assert.ok(mnt >= 0, '/mnt is a directory on the root tree, so `dir /` shows something');
  const name = new Uint8Array(16);
  const count = await vfs.scan(/** @type {number} */ (mnt), 2, name);
  assert.equal(text(name.subarray(0, /** @type {number} */ (count))), 'host', 'and a listing of it names the mount');

  const root = await vfs.open('/', OPEN.read);
  const first = new Uint8Array(16);
  const seen = [];
  // To the end of the listing: the root's folders are the seed's, the mount
  // points' and whatever the page adds, so a fixed count would drift.
  for (let index = 2; ; index += 1) {
    const length = await vfs.scan(/** @type {number} */ (root), index, first);
    if (length === 0) break;
    seen.push(text(first.subarray(0, /** @type {number} */ (length))));
  }
  assert.ok(seen.includes('mnt'), 'so `dir /` reaches it, and `/mnt` is where it starts');

  const bare = createRoot();
  assert.equal(bare.mounts.includes('/mnt/host'), false, 'a browser mounts nothing there');
  assert.equal(await bare.open('/mnt', OPEN.read), STATUS.notFound, 'and lists no /mnt at all');
});

await check('a write is staged on the handle and reaches the host on close', async () => {
  const { vfs, host } = mountOf();

  const handle = await vfs.open('/mnt/host/notes.txt', OPEN.write | OPEN.create);
  assert.ok(handle >= 0, 'a new name opens for writing');
  assert.ok((await vfs.write(handle, bytes('hi'))) >= 0, 'the bytes go into the handle');
  assert.equal(host.files.has('notes.txt'), false, 'and nothing is on the host before close');

  await vfs.close(handle);
  assert.equal(text(/** @type {Uint8Array} */ (host.files.get('notes.txt'))), 'hi', 'close commits them');
  assert.deepEqual(
    host.calls.filter((call) => call.name === 'write').map((call) => call.path),
    ['notes.txt'],
    'as one whole-file write, with the path relative to the mount root',
  );
});

await check('a host file reads back, seeks, and ends at zero bytes', async () => {
  const { vfs, host } = mountOf();
  host.files.set('hello.txt', bytes('hello world'));

  const handle = await vfs.open('/mnt/host/hello.txt', OPEN.read);
  const first = new Uint8Array(5);
  assert.equal(await vfs.read(/** @type {number} */ (handle), first), 5, 'five bytes at a time');
  assert.equal(text(first), 'hello');
  assert.equal(await vfs.seek(/** @type {number} */ (handle), 0, SEEK.end), 11, 'seek end knows the size');
  assert.equal(await vfs.read(/** @type {number} */ (handle), first), 0, 'and the end is zero bytes, not an error');
  assert.equal(await vfs.seek(/** @type {number} */ (handle), 6, SEEK.start), 6);
  const rest = new Uint8Array(16);
  assert.equal(text(rest.subarray(0, await vfs.read(/** @type {number} */ (handle), rest))), 'world');
  await vfs.close(/** @type {number} */ (handle));

  assert.equal(
    host.calls.filter((call) => call.name === 'read').length,
    1,
    'one whole-file read opened it, not one per buffer',
  );
});

await check('a directory lists once per handle, . and .. first', async () => {
  const { vfs, host } = mountOf();
  host.files.set('docs/readme.md', bytes('# hi'));
  host.dirs.add('docs');
  host.dirs.add('bin');

  const handle = await vfs.open('/mnt/host', OPEN.read);
  /** @type {string[]} */
  const names = [];
  for (let index = 0; index < 10; index += 1) {
    const buffer = new Uint8Array(32);
    const count = await vfs.scan(/** @type {number} */ (handle), index, buffer);
    if (count === 0) break;
    names.push(text(buffer.subarray(0, count)));
  }
  await vfs.close(/** @type {number} */ (handle));

  assert.deepEqual(names.slice(0, 2), ['.', '..'], 'the mount root lists itself first');
  assert.deepEqual([...names.slice(2)].sort(), ['bin', 'docs'], 'then its entries');
  assert.equal(host.calls.filter((call) => call.name === 'list').length, 1, 'one listing for the whole scan');

  const nested = await vfs.open('/mnt/host/docs', OPEN.read);
  const buffer = new Uint8Array(32);
  const count = await vfs.scan(/** @type {number} */ (nested), 2, buffer);
  assert.equal(text(buffer.subarray(0, /** @type {number} */ (count))), 'readme.md', 'a subdirectory lists its own');
});

await check('the host answers the same errnos a memory mount does', async () => {
  const { vfs, host } = mountOf();
  host.files.set('locked.txt', bytes('x'));
  host.dirs.add('empty');
  host.dirs.add('full');
  host.files.set('full/keep.txt', bytes('y'));

  assert.equal(await vfs.open('/mnt/host/missing.txt', OPEN.read), STATUS.notFound, '-2: no such name');
  assert.equal(await vfs.open('/mnt/host/docs/readme.md', OPEN.read), STATUS.notFound, '-2: no such parent');
  assert.equal(await vfs.open('/mnt/host', OPEN.write), STATUS.isDirectory, '-4: a directory is not a file to write');
  assert.equal(await vfs.mkdir('/mnt/host/empty'), STATUS.invalid, '-7: the name is there');
  assert.equal(await vfs.mkdir('/mnt/host/gone/deep'), STATUS.notFound, '-2: the parent is not');
  assert.equal(await vfs.mkdir('/mnt/host/made'), STATUS.ok, 'a directory with a parent that exists');
  assert.ok(host.dirs.has('made'), 'the host made it');
  assert.equal(await vfs.remove('/mnt/host/full'), STATUS.invalid, '-7: a directory still holding a file');
  assert.equal(await vfs.remove('/mnt/host/missing'), STATUS.notFound, '-2: nothing to remove');
  assert.equal(await vfs.remove('/mnt/host/empty'), STATUS.ok, 'an empty directory goes');
  assert.equal(host.dirs.has('empty'), false, 'and the host agreed');

  const directory = await vfs.open('/mnt/host/made', OPEN.read);
  const buffer = new Uint8Array(4);
  assert.equal(await vfs.read(/** @type {number} */ (directory), buffer), STATUS.isDirectory, '-4: a directory reads as one');
});

await check('a create under a missing parent fails at open, as it does on memory', async () => {
  const { vfs, host } = mountOf();

  assert.equal(
    await vfs.open('/mnt/host/gone/new.txt', OPEN.write | OPEN.create),
    STATUS.notFound,
    '-2: the parent is not there, and the handle is refused rather than handed out',
  );
  assert.equal(
    host.calls.filter((call) => call.name === 'write').length,
    0,
    'so no write was staged, and nothing reaches the host',
  );

  host.dirs.add('there');
  const made = await vfs.open('/mnt/host/there/new.txt', OPEN.write | OPEN.create);
  assert.ok(made >= 0, 'a parent that is there takes the create');
  await vfs.write(/** @type {number} */ (made), bytes('new'));
  assert.equal(host.files.has('there/new.txt'), false, 'still nothing on the host until close');
  assert.equal(await vfs.close(/** @type {number} */ (made)), STATUS.ok, 'and close commits it');
  assert.equal(text(host.files.get('there/new.txt') ?? new Uint8Array(0)), 'new');

  const memory = createRoot();
  assert.equal(
    await memory.open('/nope/new.txt', OPEN.write | OPEN.create),
    STATUS.notFound,
    'which is the answer the memory mount gives for the same path',
  );
});

await check('the kinds the bridge sends are the only ones it knows', async () => {
  const { vfs, host } = mountOf();
  host.files.set('a.txt', bytes('a'));
  host.dirs.add('sub');
  host.others.add('socket');

  assert.ok((await vfs.open('/mnt/host/a.txt', OPEN.read)) >= 0, "'file' opens as a file");
  assert.ok((await vfs.open('/mnt/host/sub', OPEN.read)) >= 0, "'dir' opens as a directory");
  assert.equal(await vfs.open('/mnt/host/socket', OPEN.read), STATUS.invalid, "'other' is a device, not a file: -7");

  const wording = new HostProvider({
    stat: async () => ({ kind: 'directory' }),
    list: async () => [],
    read: async () => new Uint8Array(0),
    write: async () => {},
    mkdir: async () => {},
    remove: async () => {},
  });
  assert.equal(
    await wording.open('/x', OPEN.read),
    STATUS.invalid,
    "and a word the bridge never sends is refused rather than read as a file",
  );
});

await check("a failure's words become the status the ABI speaks", () => {
  assert.equal(hostStatus(new Error('notes.txt: No such file or directory (os error 2)')), STATUS.notFound);
  assert.equal(hostStatus(new Error('notes.txt: Is a directory (os error 21)')), STATUS.isDirectory);
  assert.equal(hostStatus(new Error('notes.txt: Not a directory (os error 20)')), STATUS.notDirectory);
  assert.equal(hostStatus(new Error('notes.txt: Permission denied (os error 13)')), STATUS.invalid);
  assert.equal(hostStatus(new Error('notes.txt: Directory not empty (os error 39)')), STATUS.invalid);
  assert.equal(hostStatus(new Error('path escapes root: ../..')), STATUS.invalid);
  assert.equal(hostStatus('something else entirely'), STATUS.invalid, 'and anything else is an argument refused');
});

// What the desktop sends: `{ kind, message }`, with the platform's own words.
// Windows's are not the words above, and reading them is what made a create
// under `/mnt/host` an invalid path there.
const windows = (/** @type {string} */ kind, /** @type {string} */ message) => ({ kind, message });

await check("a failure's kind becomes the status, whatever its words", () => {
  assert.equal(hostStatus(windows('not-found', 'n.txt: The system cannot find the file specified. (os error 2)')), STATUS.notFound);
  assert.equal(hostStatus(windows('not-found', 'n: The system cannot find the path specified. (os error 3)')), STATUS.notFound);
  assert.equal(hostStatus(windows('not-a-directory', 'f.txt: The directory name is invalid. (os error 267)')), STATUS.notDirectory);
  assert.equal(hostStatus(windows('is-a-directory', 'd: Access is denied. (os error 5)')), STATUS.isDirectory);
  assert.equal(hostStatus(windows('refused', 'f.txt: Access is denied. (os error 5)')), STATUS.invalid);
  assert.equal(hostStatus(windows('outside', 'path escapes root: ..')), STATUS.invalid);
  assert.equal(hostStatus(windows('a kind not yet sent', 'no such file')), STATUS.invalid, 'and a kind wins over its words');
});

await check("a create opens through a bridge that fails in Windows's words", async () => {
  /** @type {Map<string, Uint8Array>} */
  const written = new Map();
  const provider = new HostProvider({
    stat: async (path) => {
      if (path === '') return { kind: 'dir' };
      throw windows('not-found', `${path}: The system cannot find the file specified. (os error 2)`);
    },
    list: async () => [],
    read: async (path) => {
      throw windows('not-found', `${path}: The system cannot find the file specified. (os error 2)`);
    },
    write: async (path, data) => {
      written.set(path, data);
    },
    mkdir: async () => {},
    remove: async () => {},
  });
  const handle = await provider.open('/new.txt', OPEN.write | OPEN.create | OPEN.truncate);
  assert.ok(handle >= 0, `the create is a handle, not ${handle}`);
  assert.equal(provider.write(handle, bytes('made')), 4);
  assert.equal(await provider.close(handle), STATUS.ok);
  assert.equal(new TextDecoder().decode(written.get('new.txt')), 'made');
  assert.equal(await provider.open('/missing.txt', OPEN.read), STATUS.notFound, 'and a read of a missing file is not-found');
});

await check('the host mount answers a machine through the same syscalls', async () => {
  const { vfs, host } = mountOf();
  host.files.set('etc/motd', bytes('from the host\n'));
  host.dirs.add('etc');

  const memory = new Memory();
  const machine = new Host({ memory, terminal: { print() {}, clear() {} }, vfs });
  memory.writeBytes(0x100, [...bytes('/mnt/host/etc/motd'), 0]);

  const fd = machine.syscall(SYSCALL.open, 0x100, OPEN.read);
  assert.equal(fd, STATUS.pending, 'the desktop answers a promise, so the kernel is told to ask again');
  await quiet();
  const opened = machine.syscall(SYSCALL.open, 0x100, OPEN.read);
  assert.ok(opened >= 0, 'and the retry finds the answer');

  // The offset lives on the handle, so only opening and closing are round
  // trips: a read is answered from the bytes the open brought in.
  const count = machine.syscall(SYSCALL.read, /** @type {number} */ (opened), 0x200, 64);
  assert.ok(count > 0, 'a read answers at once, from the handle\'s own bytes');
  assert.equal(text(memory.readBytes(0x200, /** @type {number} */ (count))), 'from the host\n', 'and they are the host file');

  assert.equal(machine.syscall(SYSCALL.close, /** @type {number} */ (opened)), STATUS.pending);
  await quiet();
  assert.equal(machine.syscall(SYSCALL.close, /** @type {number} */ (opened)), STATUS.ok, 'and close settles');
});

/* ------------------------------------------------------------------ report */

const failed = results.filter((result) => result.status === 'fail');

console.log('\nhost paces');
for (const result of results) {
  const label = result.status === 'ok' ? 'ok  ' : 'FAIL';
  console.log(`  ${label} host / ${result.name}`);
  if (result.error) {
    console.log(`       ${result.error.message.split('\n').join('\n       ')}`);
  }
}

console.log(`\n${results.length - failed.length} host checks passed, ${failed.length} failed`);

if (failed.length > 0) process.exitCode = 1;
