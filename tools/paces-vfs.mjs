/**
 * VFS paces: the mount table and the in-memory provider behind it.
 *
 * `src/fs/` is pure and headless — no DOM, no display, no storage — so every
 * check here runs in Node against real providers. The first group exercises the
 * memory provider's calls directly; the second checks that the VFS routes each
 * path to the right mount and keeps their handles apart.
 *
 * Run by `npm run paces`, after the path checks.
 */

import assert from 'node:assert/strict';
import { beginCheck } from './paces-control.mjs';

import { ConsoleProvider, DEVICES } from '../src/fs/providers/console.js';
import { MemoryProvider } from '../src/fs/providers/memory.js';
import { createRoot } from '../src/fs/root.js';
import { Vfs } from '../src/fs/vfs.js';
import { OPEN, SEEK, STATUS } from '../src/fs/status.js';
import { answered, handleOf } from './paces-fixtures.mjs';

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
  const finish = beginCheck(`vfs / ${name}`);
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

/**
 * @param {Uint8Array} data the bytes to decode
 * @returns {string} the decoded text
 */
function text(data) {
  return new TextDecoder().decode(data);
}

/**
 * Every name a directory handle lists, past the `.` and `..` every scan starts
 * with.
 *
 * @param {Vfs} vfs the table the handle belongs to
 * @param {number} handle an open directory
 * @returns {string[]} the entries, in the provider's order
 */
function listNames(vfs, handle) {
  const buffer = new Uint8Array(64);
  /** @type {string[]} */
  const names = [];
  for (let index = 2; ; index += 1) {
    const count = answered(vfs.scan(handle, index, buffer));
    if (count <= 0) return names;
    names.push(text(buffer.subarray(0, count)));
  }
}

/**
 * A provider with a deterministic clock, so modified timestamps are checkable.
 *
 * @returns {MemoryProvider} an empty provider whose clock reads zero
 */
function provider() {
  return new MemoryProvider({ now: () => 0 });
}

/**
 * Read a file from the current offset to EOF through a common call surface.
 *
 * @param {{ read: (h: number, b: Uint8Array) => number | Promise<number> }} fs a provider or the VFS
 * @param {number} handle the open handle
 * @returns {string} everything left to read, decoded as UTF-8
 */
function readAll(fs, handle) {
  /** @type {number[]} */
  const out = [];
  const buffer = new Uint8Array(8);
  for (;;) {
    const count = answered(fs.read(handle, buffer));
    if (count < 0) throw new Error(`read failed with ${count}`);
    if (count === 0) break;
    out.push(...buffer.subarray(0, count));
  }
  return text(Uint8Array.from(out));
}

/* ------------------------------------------------------------ provider: files */

await check('create, write, read back and close a file', () => {
  const fs = provider();
  const out = fs.open('/hello.txt', OPEN.write | OPEN.create);
  assert.ok(out >= 0, 'open with create returns a handle');
  assert.equal(fs.write(out, bytes('hello')), 5);
  assert.equal(fs.close(out), STATUS.ok);

  const input = fs.open('/hello.txt', OPEN.read);
  assert.ok(input >= 0, 'the created file can be opened for reading');
  assert.equal(readAll(fs, input), 'hello');
  assert.equal(fs.close(input), STATUS.ok);
  assert.equal(fs.openHandles, 0, 'closing releases the handle');
});

await check('seek moves the offset from start, current and end', () => {
  const fs = provider();
  const out = fs.open('/abcde', OPEN.write | OPEN.create);
  fs.write(out, bytes('abcde'));
  fs.close(out);

  const handle = fs.open('/abcde', OPEN.read);
  assert.equal(fs.seek(handle, 2, SEEK.start), 2);
  assert.equal(readAll(fs, handle), 'cde');

  assert.equal(fs.seek(handle, -4, SEEK.end), 1);
  assert.equal(readAll(fs, handle), 'bcde');

  assert.equal(fs.seek(handle, -1, SEEK.start), STATUS.invalid);
  assert.equal(fs.seek(handle, 0, 9), STATUS.invalid, 'an unknown whence is invalid');
  assert.equal(fs.seek(999, 0, SEEK.start), STATUS.badHandle);
  fs.close(handle);
});

await check('a write past the end fills the gap with zeros', () => {
  const fs = provider();
  const out = fs.open('/sparse', OPEN.write | OPEN.create);
  fs.write(out, bytes('a'));
  fs.seek(out, 3, SEEK.start);
  fs.write(out, bytes('b'));
  fs.close(out);

  const input = fs.open('/sparse', OPEN.read);
  const buffer = new Uint8Array(4);
  assert.equal(fs.read(input, buffer), 4);
  assert.deepEqual([...buffer], [97, 0, 0, 98]);
  fs.close(input);
});

await check('truncate clears a file on open, not on every read', () => {
  const fs = provider();
  const out = fs.open('/trim', OPEN.write | OPEN.create);
  fs.write(out, bytes('abcdef'));
  fs.close(out);

  const trimmed = fs.open('/trim', OPEN.write | OPEN.truncate);
  assert.ok(trimmed >= 0);
  fs.close(trimmed);

  const input = fs.open('/trim', OPEN.read);
  assert.equal(readAll(fs, input), '', 'the file is now empty');
  fs.close(input);
});

/* ------------------------------------------------------- provider: directories */

await check('scan lists ., .., then children in insertion order', () => {
  const fs = provider();
  assert.equal(fs.mkdir('/dir'), STATUS.ok);
  for (const name of ['a', 'b']) {
    const handle = fs.open(`/dir/${name}`, OPEN.write | OPEN.create);
    fs.close(handle);
  }

  const handle = fs.open('/dir', OPEN.read);
  assert.ok(handle >= 0, 'a directory can be opened for scanning');
  const buffer = new Uint8Array(32);
  for (const [index, expected] of ['.', '..', 'a', 'b'].entries()) {
    const count = fs.scan(handle, index, buffer);
    assert.equal(text(buffer.subarray(0, count)), expected, `entry ${index}`);
  }
  assert.equal(fs.scan(handle, 4, buffer), 0, 'the end of the listing is zero bytes');
  fs.close(handle);
});

await check('a long scan name is cut to the buffer capacity', () => {
  const fs = provider();
  const handle = fs.open('/', OPEN.read);
  const buffer = new Uint8Array(1);
  assert.equal(fs.scan(handle, 0, buffer), 1);
  assert.equal(text(buffer), '.');
  fs.close(handle);
});

await check('remove deletes files and empty directories, not full ones', () => {
  const fs = provider();
  fs.mkdir('/dir');
  const file = fs.open('/dir/a', OPEN.write | OPEN.create);
  fs.close(file);

  assert.equal(fs.remove('/dir'), STATUS.invalid, 'a non-empty directory stays');
  assert.equal(fs.remove('/missing'), STATUS.notFound);
  assert.equal(fs.remove('/dir/a'), STATUS.ok);
  assert.equal(fs.remove('/dir'), STATUS.ok, 'an empty directory goes');
  assert.equal(fs.open('/dir/a', OPEN.read), STATUS.notFound);
  assert.equal(fs.remove('/'), STATUS.invalid, 'the root cannot be removed');
});

/* ------------------------------------------------------------ provider: errors */

await check('wrong node kinds and bad handles answer the documented statuses', () => {
  const fs = provider();
  const dir = fs.open('/', OPEN.read);
  const buffer = new Uint8Array(4);

  assert.equal(fs.open('/missing', OPEN.read), STATUS.notFound, '-2 not found');
  assert.equal(fs.read(dir, buffer), STATUS.isDirectory, '-4 reading a directory');
  assert.equal(fs.seek(dir, 0, SEEK.start), STATUS.isDirectory);

  const file = fs.open('/f', OPEN.write | OPEN.create);
  fs.write(file, bytes('x'));
  assert.equal(fs.scan(file, 0, buffer), STATUS.notDirectory, '-3 scanning a file');
  assert.equal(fs.close(999), STATUS.badHandle, '-6 bad handle');
  assert.equal(fs.read(999, buffer), STATUS.badHandle);
  fs.close(file);
  fs.close(dir);
});

await check('write permissions and read-only nodes are enforced', () => {
  const fs = provider();
  const readOnly = fs.open('/r', OPEN.write | OPEN.create);
  fs.write(readOnly, bytes('x'));
  fs.close(readOnly);

  const root = fs.root;
  const node = root.children.get('r');
  assert.ok(node, 'the node is in the root');
  node.readonly = true;

  const input = fs.open('/r', OPEN.read);
  assert.equal(fs.write(input, bytes('y')), STATUS.invalid);
  assert.equal(fs.open('/r', OPEN.write), STATUS.invalid);
  assert.equal(fs.open('/r', OPEN.write | OPEN.truncate), STATUS.invalid);
  fs.close(input);
});

/* ------------------------------------------------------------------ vfs: mounts */

await check('resolution picks the longest whole-component prefix', () => {
  const vfs = new Vfs().mount('/', provider()).mount('/dev', provider());

  assert.equal(vfs.resolve('/dev/console')?.mount.path, '/dev');
  assert.equal(vfs.resolve('/dev/console')?.path, '/console');
  assert.equal(vfs.resolve('/dev')?.path, '/', 'a mount root is the provider root');
  assert.equal(vfs.resolve('/development.txt')?.mount.path, '/', 'a textual prefix is not a match');
  assert.equal(vfs.resolve('/devices/x')?.mount.path, '/');
  assert.equal(vfs.resolve('/')?.mount.path, '/');
  assert.equal(vfs.resolve('/')?.path, '/');
  assert.equal(vfs.resolve('/home/x')?.path, '/home/x');
  assert.equal(vfs.resolve('x', '/home')?.path, '/home/x', 'relative paths use cwd before matching');
});

await check('a mount sees only its subpath, with .. already resolved', () => {
  const vfs = new Vfs().mount('/', provider()).mount('/dev', provider());

  assert.deepEqual(
    { mount: vfs.resolve('/dev/console/../tty')?.mount.path, path: vfs.resolve('/dev/console/../tty')?.path },
    { mount: '/dev', path: '/tty' },
    'the provider is never handed a .. component',
  );
  assert.equal(vfs.resolve('/dev/../../x')?.mount.path, '/', 'climbing past /dev lands at the root');
  assert.equal(vfs.resolve('/dev/../../x')?.path, '/x');

  const fs = provider();
  const out = fs.open('/../../x', OPEN.write | OPEN.create);
  fs.close(out);
  assert.equal(fs.open('/x', OPEN.read) >= 0, true, 'the provider clamps .. at its own root');
});

await check('handles stay on the mount that opened them', () => {
  const root = provider();
  const dev = provider();
  /** @type {Array<[MemoryProvider, string]>} */
  const trees = [
    [root, 'root'],
    [dev, 'dev'],
  ];
  for (const [fs, name] of trees) {
    const out = fs.open('/same', OPEN.write | OPEN.create);
    fs.write(out, bytes(name));
    fs.close(out);
  }
  const vfs = new Vfs().mount('/', root).mount('/dev', dev);

  const a = handleOf(vfs.open('/same', OPEN.read));
  const b = handleOf(vfs.open('/dev/same', OPEN.read));
  assert.ok(a >= 0 && b >= 0 && a !== b, 'the two opens get distinct VFS handles');
  assert.equal(readAll(vfs, a), 'root');
  assert.equal(readAll(vfs, b), 'dev');

  assert.equal(vfs.close(a), STATUS.ok);
  assert.equal(vfs.read(a, new Uint8Array(1)), STATUS.badHandle);
  assert.equal(vfs.seek(b, 0, SEEK.start), 0, 'the second handle can rewind');
  assert.equal(readAll(vfs, b), 'dev', 'closing one handle leaves the other open');
  vfs.close(b);
});

await check('path-taking calls route through the mount table', () => {
  const vfs = new Vfs().mount('/', provider()).mount('/dev', provider());

  assert.equal(vfs.mkdir('/dev/dir'), STATUS.ok);
  assert.equal(vfs.resolve('/dev/dir')?.mount.path, '/dev');
  const out = handleOf(vfs.open('/dev/dir/file', OPEN.write | OPEN.create));
  assert.ok(out >= 0);
  vfs.close(out);

  assert.equal(vfs.remove('/dev/dir/file'), STATUS.ok);
  assert.equal(vfs.remove('/dev/dir'), STATUS.ok);
  assert.equal(vfs.open('/dev/dir/file', OPEN.read), STATUS.notFound);
});

await check('a bad path is invalid, never an exception', () => {
  const vfs = new Vfs().mount('/', provider());

  assert.equal(vfs.open('', OPEN.read), STATUS.invalid, 'an empty path is not the current directory');
  assert.equal(vfs.open(`/${'x'.repeat(256)}`, OPEN.read), STATUS.invalid, 'a component is 255 bytes at most');
  assert.equal(vfs.open('/nope', OPEN.read), STATUS.notFound, 'a missing file is still not found');
  assert.equal(vfs.mkdir(''), STATUS.invalid);
  assert.equal(vfs.remove(`/${'x'.repeat(256)}`), STATUS.invalid);

  assert.deepEqual(vfs.locate(''), { status: STATUS.invalid }, 'locate answers the status open would give');
  assert.deepEqual(vfs.locate(`/${'x'.repeat(256)}`), { status: STATUS.invalid });
  assert.deepEqual(new Vfs().locate('/x'), { status: STATUS.notFound }, 'a path no mount covers is not found');

  const located = vfs.locate('/dev');
  if (!('resolution' in located)) throw new Error('a mounted path resolves');
  assert.equal(located.resolution.mount.path, '/', 'and hands back the mount itself');
});

await check('scan lists a directory and forgets its cache when it changes', () => {
  const vfs = new Vfs().mount('/', provider());

  assert.equal(vfs.mkdir('/d'), STATUS.ok);
  const dir = handleOf(vfs.open('/d', OPEN.read));
  assert.ok(dir >= 0);

  assert.deepEqual(listNames(vfs, dir), [], 'a new directory holds no names');
  const file = handleOf(vfs.open('/d/a', OPEN.write | OPEN.create));
  vfs.close(file);
  assert.deepEqual(listNames(vfs, dir), ['a'], 'a file created after a listing appears in the next one');

  assert.equal(vfs.mkdir('/d/b'), STATUS.ok);
  assert.deepEqual(listNames(vfs, dir), ['a', 'b']);

  assert.equal(vfs.remove('/d/a'), STATUS.ok);
  assert.deepEqual(listNames(vfs, dir), ['b'], 'and a removed one is gone');
  vfs.close(dir);
});

await check('an empty mount table and closeAll fail and release cleanly', () => {
  const bare = new Vfs();
  assert.equal(bare.resolve('/x'), null);
  assert.equal(bare.open('/x', OPEN.read), STATUS.notFound);
  assert.equal(bare.mkdir('/d'), STATUS.notFound);
  assert.equal(bare.remove('/d'), STATUS.notFound);

  const vfs = new Vfs().mount('/', provider());
  const handle = handleOf(vfs.open('/x', OPEN.write | OPEN.create));
  assert.ok(handle >= 0);
  vfs.closeAll();
  assert.equal(vfs.openHandles, 0);
  assert.equal(vfs.read(handle, new Uint8Array(1)), STATUS.badHandle);
});

/* ------------------------------------------------------------------ devices */

/**
 * A tree with the device provider at `/dev`, its sink collecting what a program
 * wrote.
 *
 * @param {string[]} [sink] collects the console's bytes
 * @returns {Vfs} the table
 */
function deviceTree(sink = /** @type {string[]} */ ([])) {
  const console = new ConsoleProvider({
    sink: (data) => {
      sink.push(text(data));
      return data.length;
    },
  });
  return new Vfs().mount('/', provider()).mount('/dev', console);
}

await check('a /dev directory lists its devices and will not take entries', () => {
  const vfs = deviceTree();
  const dev = handleOf(vfs.open('/dev', OPEN.read));
  assert.ok(dev >= 0, 'the directory opens');
  assert.deepEqual(listNames(vfs, dev), [...DEVICES], 'console, null and control devices');
  assert.equal(listNames(vfs, dev).includes('random'), false, 'a name is reserved for later, not served');
  assert.equal(vfs.read(dev, new Uint8Array(4)), STATUS.isDirectory, 'reading the directory answers -4');
  assert.equal(vfs.scan(dev, 99, new Uint8Array(8)), 0, 'past the last name is the end of the listing');

  assert.equal(vfs.open('/dev/mouse', OPEN.read), STATUS.notFound, 'a device that does not exist is -2');
  assert.equal(vfs.mkdir('/dev/dir'), STATUS.invalid, 'the device tree cannot grow');
  assert.equal(vfs.remove('/dev/console'), STATUS.invalid, 'nor shrink');
  vfs.close(dev);
});

await check('/dev/null swallows a write and reads as end of file', () => {
  /** @type {string[]} */
  const sink = [];
  const vfs = deviceTree(sink);
  const fd = handleOf(vfs.open('/dev/null', OPEN.write));
  assert.ok(fd >= 0);

  assert.equal(vfs.write(fd, bytes('anything at all')), 15, 'every byte reports as written');
  assert.deepEqual(sink, [], 'and none of it reached the console');
  assert.equal(vfs.seek(fd, 0, SEEK.start), STATUS.ok, 'there is no offset to move, and moving it is not an error');
  assert.equal(vfs.read(fd, new Uint8Array(4)), 0, 'reading is the end of the file');
  vfs.close(fd);
});

await check('a write to /dev/console or /dev/tty reaches the console, a read does not', () => {
  /** @type {string[]} */
  const sink = [];
  const vfs = deviceTree(sink);
  const out = handleOf(vfs.open('/dev/console', OPEN.write));
  const tty = handleOf(vfs.open('/dev/tty', OPEN.write));
  assert.ok(out >= 0 && tty >= 0, 'both names open');

  assert.equal(vfs.write(out, bytes('hello\n')), 6);
  assert.equal(vfs.write(tty, bytes('world\n')), 6, 'tty is the same device under its Unix name');
  assert.deepEqual(sink, ['hello\n', 'world\n'], 'the bytes arrive as the program wrote them');
  assert.equal(vfs.read(out, new Uint8Array(4)), STATUS.invalid, 'the console is written to, never read');
  vfs.close(out);
  vfs.close(tty);
});

/* --------------------------------------------------------------- the root */

await check('the root lists the folders its mounts hang off', () => {
  const vfs = createRoot({ seed: false });
  const root = handleOf(vfs.open('/', OPEN.read));
  assert.deepEqual(
    listNames(vfs, root),
    ['home', 'tmp', 'dev'],
    'home/, tmp/ and dev/ are directories on the root tree, so a dir of / names them',
  );
  vfs.close(root);

  const home = handleOf(vfs.open('/home', OPEN.read));
  assert.deepEqual(listNames(vfs, home), [], 'each is empty: what is inside it is what is mounted there');
  vfs.close(home);

  const dev = handleOf(vfs.open('/dev', OPEN.read));
  assert.deepEqual(listNames(vfs, dev), [...DEVICES, 'snd', 'clipboard', 'toast', 'hash', 'inflate'],
    'and /dev lists its sound, clipboard, toast and codec mounts');
  vfs.close(dev);
});

await check('a seeded root lists its mount points beside the system folders', () => {
  const vfs = createRoot();
  const root = handleOf(vfs.open('/', OPEN.read));
  const names = listNames(vfs, root);
  vfs.close(root);

  assert.deepEqual(names.slice(0, 3), ['home', 'tmp', 'dev'], 'the mount points come first, as they are made first');
  assert.ok(names.includes('etc') && names.includes('bin'), 'then the system folders the seed writes');
});

/* ------------------------------------------------------------------- report */

const failed = results.filter((result) => result.status === 'fail');

console.log('\nvfs paces');
for (const result of results) {
  const label = result.status === 'ok' ? 'ok  ' : 'FAIL';
  console.log(`  ${label} vfs / ${result.name}`);
  if (result.error) {
    console.log(`       ${result.error.message.split('\n').join('\n       ')}`);
  }
}

console.log(`\n${results.length - failed.length} vfs checks passed, ${failed.length} failed`);

if (failed.length > 0) process.exitCode = 1;
