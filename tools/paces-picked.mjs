/**
 * Picked-directory paces: `showDirectoryPicker` behind `/mnt/<name>`.
 *
 * `src/os/picker.js` takes the picker as a function, so the real mounting code
 * runs here against a fake picker and the fake directory tree the OPFS paces
 * already use — no browser, no dialog, no user. What is checked is what the pick
 * decides: the directory appears under its own name where a `dir` can walk to it,
 * a cancel and a refused permission leave the tree exactly as it was, a second
 * pick of the same name is answered rather than thrown, and a file written through
 * the mount is a file in the directory.
 *
 * Run by `npm run paces`, after the record-device checks.
 */

import assert from 'node:assert/strict';

import { createRoot } from '../src/fs/root.js';
import { OPEN, STATUS } from '../src/fs/status.js';
import { isPickKey, mountPicked, pickedLine } from '../src/os/picker.js';
import { FakeDirectory, addFile, domError, lockManager } from './opfs-fake.mjs';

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

/** @param {string} text UTF-8 text as bytes @returns {Uint8Array} its bytes */
const bytes = (text) => new TextEncoder().encode(text);

/** @param {Uint8Array} data bytes @returns {string} them as text */
const text = (data) => new TextDecoder().decode(data);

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

/**
 * A picked directory with a permission the browser remembers and, when asked, a
 * permission the user gives.
 *
 * @param {string} name the directory's name
 * @param {'granted' | 'denied' | 'prompt'} remembered what `queryPermission` answers
 * @param {'granted' | 'denied'} [given] what `requestPermission` answers
 * @returns {FakeDirectory & { queryPermission: () => Promise<'granted' | 'denied' | 'prompt'>, requestPermission: () => Promise<'granted' | 'denied'> }} the handle
 */
function picked(name, remembered, given = 'denied') {
  return Object.assign(new FakeDirectory(name), {
    /** @returns {Promise<'granted' | 'denied' | 'prompt'>} what the browser remembers */
    queryPermission: async () => remembered,
    /** @returns {Promise<'granted' | 'denied'>} what the user answers when asked */
    requestPermission: async () => given,
  });
}

await check('a picked directory is mounted under its own name, where a dir walks', async () => {
  const docs = new FakeDirectory('docs');
  addFile(docs, 'notes.txt').data = bytes('hello from the pick\n');
  const vfs = createRoot();

  assert.deepEqual(await mountPicked({ pick: async () => docs, vfs }), { mounted: '/mnt/docs' }, 'the pick mounts at /mnt/docs');
  assert.ok(vfs.mounts.includes('/mnt/docs'), 'as a mount of its own');
  assert.deepEqual(await list(vfs, '/mnt'), ['docs'], 'and `dir /mnt` shows it');
  assert.deepEqual(await list(vfs, '/mnt/docs'), ['notes.txt'], 'while the directory keeps its own entries');

  const file = await vfs.open('/mnt/docs/notes.txt', OPEN.read);
  const buffer = new Uint8Array(64);
  const count = await vfs.read(/** @type {number} */ (file), buffer);
  assert.equal(text(buffer.subarray(0, /** @type {number} */ (count))), 'hello from the pick\n', 'a file in it reads like any other');
  await vfs.close(/** @type {number} */ (file));
});

await check('a pick the user cancels mounts nothing and makes nothing', async () => {
  const vfs = createRoot();

  assert.deepEqual(
    await mountPicked({
      pick: async () => {
        throw domError('AbortError');
      },
      vfs,
    }),
    { mounted: null, reason: 'cancelled' },
    'an aborted picker is an answer, not an error',
  );
  assert.equal(await vfs.open('/mnt', OPEN.read), STATUS.notFound, 'and `/mnt` was not made for it');
  assert.equal(vfs.mounts.length, 4, 'the table is the four mounts the root came with');
});

await check('a permission the user refuses mounts nothing', async () => {
  const vfs = createRoot();

  assert.deepEqual(
    await mountPicked({ pick: async () => picked('private', 'denied'), vfs }),
    { mounted: null, reason: 'denied' },
    'a directory already refused is not mounted',
  );

  assert.deepEqual(
    await mountPicked({ pick: async () => picked('private', 'prompt', 'denied'), vfs }),
    { mounted: null, reason: 'denied' },
    'and one the user refuses when asked is not either',
  );
  assert.equal(vfs.mounted('/mnt/private'), false, 'so nothing is there');

  assert.deepEqual(
    await mountPicked({ pick: async () => picked('private', 'prompt', 'granted'), vfs }),
    { mounted: '/mnt/private' },
    'while a permission the user gives mounts it',
  );
  assert.deepEqual(await list(vfs, '/mnt'), ['private']);
});

await check('the same name twice is answered, not thrown', async () => {
  const docs = new FakeDirectory('docs');
  const vfs = createRoot();

  assert.deepEqual(await mountPicked({ pick: async () => docs, vfs }), { mounted: '/mnt/docs' });
  assert.deepEqual(
    await mountPicked({ pick: async () => docs, vfs }),
    { mounted: '/mnt/docs', already: true },
    'the second pick says where it already is',
  );
  assert.equal(vfs.mounts.filter((mount) => mount === '/mnt/docs').length, 1, 'and the table still holds one mount');
});

await check('a picked directory is written through, holding its lock', async () => {
  const docs = new FakeDirectory('docs');
  const vfs = createRoot();
  await mountPicked({ pick: async () => docs, vfs, locks: lockManager() });

  const made = await vfs.open('/mnt/docs/made.txt', OPEN.write | OPEN.create | OPEN.truncate);
  assert.ok(made >= 0, 'a file is created in the picked directory');
  await vfs.write(/** @type {number} */ (made), bytes('written\n'));
  assert.equal(await vfs.close(/** @type {number} */ (made)), STATUS.ok, 'and closing commits it');

  const handle = await docs.getFileHandle('made.txt');
  const snapshot = await handle.getFile();
  const data = new Uint8Array(await snapshot.slice().arrayBuffer());
  assert.equal(text(data), 'written\n', 'which is what the directory holds');

  const read = await vfs.open('/mnt/docs/made.txt', OPEN.read);
  const buffer = new Uint8Array(32);
  const count = await vfs.read(/** @type {number} */ (read), buffer);
  assert.equal(text(buffer.subarray(0, /** @type {number} */ (count))), 'written\n');
  await vfs.close(/** @type {number} */ (read));
});

await check('a picker that is not there, and a name that is not a path, mount nothing', async () => {
  const vfs = createRoot();

  assert.deepEqual(
    await mountPicked({
      pick: async () => {
        throw new TypeError('showDirectoryPicker is not a function');
      },
      vfs,
    }),
    { mounted: null, reason: 'unsupported' },
    'a browser with no picker says so',
  );

  assert.deepEqual(
    await mountPicked({ pick: async () => new FakeDirectory('a/b'), vfs }),
    { mounted: null, reason: 'unsupported' },
    'and a name that is not one path component is refused rather than mounted somewhere else',
  );
  assert.equal(vfs.mounts.length, 4, 'with the table unchanged either way');
});

await check('the key that opens the picker is Ctrl+O and nothing else', () => {
  assert.equal(isPickKey({ ctrlKey: true, key: 'o' }), true, 'Ctrl+O opens it');
  assert.equal(isPickKey({ ctrlKey: true, key: 'O' }), true, 'whatever the letter\'s case');

  assert.equal(isPickKey({ key: 'o' }), false, 'a plain `o` is a character a line may need');
  assert.equal(isPickKey({ ctrlKey: true, key: 'p' }), false, 'another ctrl chord is not it');
  assert.equal(isPickKey({ ctrlKey: true, shiftKey: true, key: 'o' }), false, 'nor is Ctrl+Shift+O');
  assert.equal(isPickKey({ ctrlKey: true, altKey: true, key: 'o' }), false, 'nor Ctrl+Alt+O');
  assert.equal(isPickKey({ metaKey: true, key: 'o' }), false, 'and a meta chord belongs to the browser');
});

await check('a pick is one line at the console', () => {
  assert.equal(pickedLine({ mounted: '/mnt/docs' }), 'mounted /mnt/docs', 'a mount says where it went');
  assert.equal(
    pickedLine({ mounted: '/mnt/docs', already: true }),
    'already mounted at /mnt/docs',
    'a second pick says it was there',
  );
  assert.match(pickedLine({ mounted: null, reason: 'cancelled' }), /cancelled/, 'a cancel says so');
  assert.match(pickedLine({ mounted: null, reason: 'denied' }), /refused/, 'a refusal says what was refused');
  assert.match(pickedLine({ mounted: null, reason: 'unsupported' }), /no picker/, 'and no picker says that');
});

/* ------------------------------------------------------------------ report */

const failed = results.filter((result) => result.status === 'fail');

console.log('\npicked paces');
for (const result of results) {
  const label = result.status === 'ok' ? 'ok  ' : 'FAIL';
  console.log(`  ${label} picked / ${result.name}`);
  if (result.error) {
    console.log(`       ${result.error.message.split('\n').join('\n       ')}`);
  }
}

console.log(`\n${results.length - failed.length} picked checks passed, ${failed.length} failed`);

if (failed.length > 0) process.exitCode = 1;
