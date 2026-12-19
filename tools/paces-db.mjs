/**
 * Record-device paces: `/dev/db` over a store in memory and over `localStorage`.
 *
 * `src/fs/providers/db.js` takes its storage as a promise-answering `Store`, so
 * the real provider runs here against a map — no browser, no `localStorage` — and
 * the one adapter that does read `localStorage` is driven against a `Storage` in
 * memory. What is checked is what the device's shape decides: a record is a flat
 * key that behaves like a file, `close` is what writes it, the listing is the keys
 * at the moment the directory was opened, the store is allowed to be slow enough
 * that a program waits for it, and a record is bytes rather than text, whether the
 * store holds them or a browser's text-only `localStorage` does.
 *
 * Run by `npm run paces`, after the net-device checks.
 */

import assert from 'node:assert/strict';
import { DEVICES } from '../src/fs/providers/console.js';
import { beginCheck } from './paces-control.mjs';

import { DbProvider } from '../src/fs/providers/db.js';
import { MemoryProvider } from '../src/fs/providers/memory.js';
import { createRoot } from '../src/fs/root.js';
import { OPEN, SEEK, STATUS } from '../src/fs/status.js';
import { Vfs } from '../src/fs/vfs.js';
import { Host, Memory, SYSCALL } from '../src/os/index.js';
import { PREFIX, webStore } from '../src/os/store.js';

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
  const finish = beginCheck(`db / ${name}`);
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

/** @param {string} text UTF-8 text as bytes @returns {Uint8Array} its bytes */
const bytes = (text) => new TextEncoder().encode(text);

/** @param {Uint8Array} data bytes @returns {string} them as text */
const text = (data) => new TextDecoder().decode(data);

/**
 * A store in memory, counting what was written so a check can prove that `close`
 * is what reaches it.
 *
 * @returns {{
 *   map: Map<string, Uint8Array>,
 *   writes: number,
 *   get: (key: string) => Promise<Uint8Array | null>,
 *   set: (key: string, value: Uint8Array) => Promise<void>,
 *   remove: (key: string) => Promise<boolean>,
 *   keys: () => Promise<string[]>,
 * }} the store
 */
function fakeStore() {
  /** @type {Map<string, Uint8Array>} */
  const map = new Map();
  let writes = 0;

  return {
    map,
    get writes() {
      return writes;
    },
    async get(key) {
      return map.get(key) ?? null;
    },
    async set(key, value) {
      writes += 1;
      map.set(key, value);
    },
    async remove(key) {
      return map.delete(key);
    },
    async keys() {
      return [...map.keys()];
    },
  };
}

/**
 * @param {import('../src/fs/vfs.js').Vfs} vfs the table to list
 * @param {string} path the directory to list
 * @returns {Promise<string[]>} the names, `.` and `..` aside
 */
async function list(vfs, path) {
  const handle = await vfs.open(path, OPEN.read);
  assert.ok(handle >= 0, `${path} is a directory`);
  /** @type {string[]} */
  const names = [];
  const buffer = new Uint8Array(32);
  for (let index = 2; index < 40; index += 1) {
    const count = await vfs.scan(/** @type {number} */ (handle), index, buffer);
    if (count === 0) break;
    names.push(text(buffer.subarray(0, /** @type {number} */ (count))));
  }
  await vfs.close(/** @type {number} */ (handle));
  return names;
}

await check('records are a device at /dev/db, and /dev lists it', async () => {
  const vfs = createRoot({
    db: fakeStore(),
    net: async () => ({ status: 200, ok: true, body: '' }),
  });
  assert.ok(vfs.mounts.includes('/dev/db'), 'the store is a mount');
  assert.deepEqual(
    await list(vfs, '/dev'),
    [...DEVICES, 'snd', 'clipboard', 'toast', 'hash', 'inflate', 'net', 'db'],
    'and `dir /dev` shows it after the devices it was given',
  );

  const root = await vfs.open('/dev/db', OPEN.read);
  assert.ok(root >= 0, 'the device root is a directory');
  assert.equal(await vfs.scan(/** @type {number} */ (root), 2, new Uint8Array(4)), STATUS.ok, 'with no records yet');

  const bare = createRoot();
  assert.deepEqual(await list(bare, '/dev'), [...DEVICES, 'snd', 'clipboard', 'toast', 'hash', 'inflate'], 'a machine with no store lists only its devices');
  assert.equal(await bare.open('/dev/db/anything', OPEN.read), STATUS.notFound, 'and has no /dev/db at all');
});

await check('a record is a file, and close is what writes it', async () => {
  const store = fakeStore();
  const vfs = createRoot({ db: store });

  const made = await vfs.open('/dev/db/settings', OPEN.write | OPEN.create);
  assert.ok(made >= 0, 'a create opens a record that is not there yet');
  assert.equal(
    await vfs.write(/** @type {number} */ (made), bytes('{"theme":"dark"}')),
    bytes('{"theme":"dark"}').length,
    'a write is taken',
  );
  assert.equal(store.writes, 0, 'and nothing reaches the store yet');
  assert.equal(await vfs.close(/** @type {number} */ (made)), STATUS.ok, 'close settles');
  assert.equal(store.writes, 1, 'and that is the one write the store sees');
  assert.equal(text(store.map.get('settings') ?? new Uint8Array(0)), '{"theme":"dark"}');

  const read = await vfs.open('/dev/db/settings', OPEN.read);
  assert.ok(read >= 0, 'the record opens again');
  const buffer = new Uint8Array(32);
  const count = await vfs.read(/** @type {number} */ (read), buffer);
  assert.equal(text(buffer.subarray(0, /** @type {number} */ (count))), '{"theme":"dark"}', 'with what was written');

  // The bytes live on the handle, so a write and a read of the same key are two
  // handles here as they are on the host mount.
  const other = await vfs.open('/dev/db/settings', OPEN.read);
  assert.equal(text(store.map.get('settings') ?? new Uint8Array(0)), '{"theme":"dark"}', 'and the store still holds one record');
  assert.equal(await vfs.close(/** @type {number} */ (other)), STATUS.ok);

  // A truncate is a change staged on the handle like a write is.
  const cut = await vfs.open('/dev/db/settings', OPEN.write | OPEN.truncate);
  assert.ok(cut >= 0, 'a truncate opens the record that is there');
  assert.equal(await vfs.read(/** @type {number} */ (cut), new Uint8Array(4)), 0, 'and it is empty at once');
  await vfs.write(/** @type {number} */ (cut), bytes('{}'));
  assert.equal(
    text(store.map.get('settings') ?? new Uint8Array(0)),
    '{"theme":"dark"}',
    'while the store keeps the old record until close',
  );
  assert.equal(await vfs.close(/** @type {number} */ (cut)), STATUS.ok);
  assert.equal(text(store.map.get('settings') ?? new Uint8Array(0)), '{}', 'which is when it becomes the short one');

  // The bytes belong to the handle: a store that hands out the array it keeps
  // must not let a write on one handle show through another.
  const watched = await vfs.open('/dev/db/settings', OPEN.read);
  const editing = await vfs.open('/dev/db/settings', OPEN.write);
  await vfs.write(/** @type {number} */ (editing), bytes('XY'));
  const before = new Uint8Array(4);
  const seen = await vfs.read(/** @type {number} */ (watched), before);
  assert.equal(text(before.subarray(0, /** @type {number} */ (seen))), '{}', 'so a write on one is not a change another sees');
});

await check('a missing record is -2 until a create asks for it', async () => {
  const vfs = createRoot({ db: fakeStore() });

  assert.equal(await vfs.open('/dev/db/gone', OPEN.read), STATUS.notFound, '-2: no such record');
  assert.equal(await vfs.open('/dev/db/gone', OPEN.write), STATUS.notFound, '-2: a write does not make one unasked');
  assert.ok((await vfs.open('/dev/db/gone', OPEN.write | OPEN.create)) >= 0, 'a create does');
  assert.equal(await vfs.open('/dev/db/a/b', OPEN.read), STATUS.notFound, '-2: a key is one component, so there is no tree below it');

  // The VFS resolves `..` before a provider sees it, so the device's own refusal
  // of a name that climbs is asserted where the name arrives.
  const provider = new DbProvider({ store: fakeStore() });
  assert.equal(await provider.open('..', OPEN.read), STATUS.notFound, '-2: and a key that climbs is not a key');
  assert.equal(await provider.open('.', OPEN.read), STATUS.notFound, '-2: nor is `.`');
});

await check('a listing is the keys, sorted, once per handle', async () => {
  const store = fakeStore();
  store.map.set('b', bytes('b'));
  store.map.set('a', bytes('a'));
  store.map.set('c', bytes('c'));
  const vfs = createRoot({ db: store });

  assert.deepEqual(await list(vfs, '/dev/db'), ['a', 'b', 'c'], 'the keys, sorted');

  const held = await vfs.open('/dev/db', OPEN.read);
  assert.ok(held >= 0);
  store.map.set('d', bytes('d'));

  /** @type {string[]} */
  const seen = [];
  const buffer = new Uint8Array(8);
  for (let index = 2; index < 10; index += 1) {
    const count = await vfs.scan(/** @type {number} */ (held), index, buffer);
    if (count === 0) break;
    seen.push(text(buffer.subarray(0, /** @type {number} */ (count))));
  }
  await vfs.close(/** @type {number} */ (held));
  assert.deepEqual(seen, ['a', 'b', 'c'], 'a handle lists what it asked for and no more, so a key made after the open is absent');

  assert.deepEqual(await list(vfs, '/dev/db'), ['a', 'b', 'c', 'd'], 'and a new listing has it');
});

await check('removing a record removes it, and the root is not a record', async () => {
  const store = fakeStore();
  store.map.set('keep', bytes('k'));
  const vfs = createRoot({ db: store });

  assert.equal(await vfs.remove('/dev/db/keep'), STATUS.ok, 'a record goes');
  assert.equal(store.map.has('keep'), false, 'and the store agreed');
  assert.equal(await vfs.remove('/dev/db/keep'), STATUS.notFound, '-2: nothing left to remove');
  assert.equal(await vfs.remove('/dev/db'), STATUS.invalid, '-7: the root stays');
  assert.equal(await vfs.mkdir('/dev/db/made'), STATUS.invalid, '-7: a record is made by writing it, not by making a directory');

  const root = await vfs.open('/dev/db', OPEN.read);
  assert.equal(await vfs.read(/** @type {number} */ (root), new Uint8Array(4)), STATUS.isDirectory, '-4: the root reads as a directory');

  store.map.set('a', bytes('a'));
  const file = await vfs.open('/dev/db/a', OPEN.read);
  assert.equal(
    await vfs.scan(/** @type {number} */ (file), 2, new Uint8Array(4)),
    STATUS.notDirectory,
    '-3: and a record is not a directory',
  );
});

await check('a slow store is a round trip the machine waits out', async () => {
  /** @type {Map<string, Uint8Array>} */
  const map = new Map();
  const slow = {
    /** @param {string} key one record */
    async get(key) {
      await new Promise((resolve) => setImmediate(resolve));
      return map.get(key) ?? null;
    },
    /**
     * @param {string} key one record
     * @param {Uint8Array} value its bytes
     */
    async set(key, value) {
      await new Promise((resolve) => setImmediate(resolve));
      map.set(key, value);
    },
    /** @param {string} key one record */
    async remove(key) {
      return map.delete(key);
    },
    async keys() {
      return [...map.keys()];
    },
  };

  const vfs = new Vfs().mount('/', new MemoryProvider({ now: () => 0 })).mount('/dev/db', new DbProvider({ store: slow }));
  const memory = new Memory();
  const machine = new Host({ memory, terminal: { print() {}, clear() {} }, vfs });
  memory.writeBytes(0x100, [...bytes('/dev/db/note'), 0]);
  memory.writeBytes(0x200, [...bytes('hi')]);

  const opening = machine.syscall(SYSCALL.open, 0x100, OPEN.write | OPEN.create);
  assert.equal(opening, STATUS.pending, 'the store answers a promise, so the open is pending');
  await new Promise((resolve) => setTimeout(resolve, 10));
  const fd = machine.syscall(SYSCALL.open, 0x100, OPEN.write | OPEN.create);
  assert.ok(fd >= 0, 'the retry finds the handle');

  assert.equal(machine.syscall(SYSCALL.write_file, /** @type {number} */ (fd), 0x200, 2), 2, 'a write is taken at once');
  assert.equal(machine.syscall(SYSCALL.close, /** @type {number} */ (fd)), STATUS.pending, 'and close is what waits for the store');
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(machine.syscall(SYSCALL.close, /** @type {number} */ (fd)), STATUS.ok, 'which settles');
  assert.equal(text(map.get('note') ?? new Uint8Array(0)), 'hi', 'with the record in it');
});

await check('a record is bytes, through a store that holds text', async () => {
  /** @type {Map<string, string>} */
  const cell = new Map([['something-else', 'kept']]);
  const storage = {
    get length() {
      return cell.size;
    },
    /** @param {number} index the nth key */
    key(index) {
      return [...cell.keys()][index] ?? null;
    },
    /** @param {string} key one value */
    getItem(key) {
      return cell.get(key) ?? null;
    },
    /**
     * @param {string} key one key
     * @param {string} value one value
     */
    setItem(key, value) {
      cell.set(key, value);
    },
    /** @param {string} key one key */
    removeItem(key) {
      cell.delete(key);
    },
  };

  const store = webStore(storage);
  const vfs = new Vfs()
    .mount('/', new MemoryProvider({ now: () => 0 }))
    .mount('/dev/db', new DbProvider({ store }));

  const record = new Uint8Array([0x00, 0xff, 0x10, 0x7f]);
  const made = await vfs.open('/dev/db/binary', OPEN.write | OPEN.create);
  await vfs.write(/** @type {number} */ (made), record);
  assert.equal(await vfs.close(/** @type {number} */ (made)), STATUS.ok);

  const held = cell.get(`${PREFIX}binary`);
  assert.equal(typeof held, 'string', 'the store holds text, as a browser\'s does');
  assert.deepEqual([...((await store.get('binary')) ?? new Uint8Array(0))], [...record], 'and every byte survives the round trip');

  assert.deepEqual(await store.keys(), ['binary'], 'only keys of this device\'s are listed');
  assert.equal(cell.get('something-else'), 'kept', 'and nothing else in the storage is touched');

  const read = await vfs.open('/dev/db/binary', OPEN.read);
  const buffer = new Uint8Array(8);
  const count = await vfs.read(/** @type {number} */ (read), buffer);
  assert.deepEqual([...buffer.subarray(0, /** @type {number} */ (count))], [...record], 'a program reads the same bytes back');
  assert.equal(await vfs.seek(/** @type {number} */ (read), 1, SEEK.start), 1);
  assert.equal(await store.remove('binary'), true, 'and a removal is the store\'s');
  assert.equal(await store.get('binary'), null);
});

/* ------------------------------------------------------------------ report */

const failed = results.filter((result) => result.status === 'fail');

console.log('\ndb paces');
for (const result of results) {
  const label = result.status === 'ok' ? 'ok  ' : 'FAIL';
  console.log(`  ${label} db / ${result.name}`);
  if (result.error) {
    console.log(`       ${result.error.message.split('\n').join('\n       ')}`);
  }
}

console.log(`\n${results.length - failed.length} db checks passed, ${failed.length} failed`);

if (failed.length > 0) process.exitCode = 1;
