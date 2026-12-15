/** The VM's restricted filesystem view, including device and image boundaries. */
import assert from 'node:assert/strict';
import { MemoryProvider } from '../src/fs/providers/memory.js';
import { createRoot } from '../src/fs/root.js';
import { OPEN, STATUS } from '../src/fs/status.js';
import { Host, Memory, SYSCALL } from '../src/os/index.js';
import { applyFiles, encodeFiles, FILE_KIND } from '../src/os/image-files.js';
import { writeNote } from '../src/os/home.js';
import { ATLAS, check, group, pageOf, report } from './paces-fixtures.mjs';
import { TextDisplay } from '../src/display/text.js';
import { ConsoleProvider } from '../src/fs/providers/console.js';
import { CONSOLE_CONTROL } from '../src/fs/control.js';
import { quiet } from './opfs-fake.mjs';

const bytes = (/** @type {string} */ text) => new TextEncoder().encode(text);

/**
 * @param {import('../src/fs/vfs.js').Vfs} fs a filesystem view
 * @param {string} path file to write
 * @param {string} text its contents
 * @returns {Promise<void>} once written
 */
async function write(fs, path, text) {
  const fd = await fs.open(path, OPEN.write | OPEN.create | OPEN.truncate);
  assert.ok(fd >= 0, `${path}: open returned ${fd}`);
  assert.equal(await fs.write(fd, bytes(text)), bytes(text).length);
  assert.equal(await fs.close(fd), STATUS.ok);
}

/**
 * @param {import('../src/fs/vfs.js').Vfs} fs a filesystem view
 * @param {string} path file to read
 * @returns {Promise<string>} its small test contents
 */
async function read(fs, path) {
  const fd = await fs.open(path, OPEN.read);
  assert.ok(fd >= 0, `${path}: open returned ${fd}`);
  const buffer = new Uint8Array(4096);
  const count = await fs.read(fd, buffer);
  assert.ok(count >= 0);
  await fs.close(fd);
  return new TextDecoder().decode(buffer.subarray(0, count));
}

group('filesystem permissions');

await check('tilde home lookup uses the mounted virtual home and enforces normalized permissions', async () => {
  const system = createRoot();
  system.remount('/home', new MemoryProvider());
  const user = system.userView();
  assert.equal(system.resolve('~', '/tmp')?.mount.path, '/home');
  assert.equal(system.resolve('~/sub/../File', '/tmp/nested')?.path, '/File');
  await write(user, '~/File', 'mounted home');
  assert.equal(await read(user, '/home/File'), 'mounted home');
  assert.equal(await read(user, '~//File'), 'mounted home');
  assert.equal(await user.mkdir('~/dir'), STATUS.ok);
  assert.equal(await user.remove('~/File'), STATUS.ok);
  assert.equal(await user.remove('~/dir'), STATUS.ok);
  for (const path of ['~', '~/..', '~/../etc/init.lisp']) {
    assert.equal(await user.open(path, OPEN.write | OPEN.create | OPEN.truncate), STATUS.readOnly);
    assert.equal(await user.mkdir(path), STATUS.readOnly);
    assert.equal(await user.remove(path), STATUS.readOnly);
  }
  await write(user, '/tmp/~', 'literal');
  assert.equal(await read(user, '/tmp/~'), 'literal');
  assert.equal(await user.open('/home/~', OPEN.read), STATUS.notFound);
  for (const path of ['~/bad\0name', `~/${'x'.repeat(256)}`]) {
    assert.equal(await user.open(path, OPEN.write | OPEN.create), STATUS.invalid);
    assert.equal(await user.mkdir(path), STATUS.invalid);
  }
  assert.equal(system.openHandles, 0);
});

await check('system files can be read, but user writes, creates, truncates and deletes are refused', async () => {
  const system = createRoot();
  await write(system, '/root-file', 'root');
  const user = system.userView();
  for (const path of ['/etc/init.lisp', '/bin/echo.lisp', '/root-file']) {
    const original = await read(system, path);
    assert.equal(await read(user, path), original);
    for (const flags of [OPEN.write, OPEN.create, OPEN.truncate, OPEN.write | OPEN.create | OPEN.truncate]) {
      assert.equal(await user.open(path, flags), STATUS.readOnly);
    }
    assert.equal(await user.remove(path), STATUS.readOnly);
    const fd = await user.open(path, OPEN.read);
    assert.equal(await user.write(fd, bytes('bad')), STATUS.readOnly, 'a read handle is not a bypass');
    await user.close(fd);
    assert.equal(await read(system, path), original);
  }
  for (const path of ['/new', '/etc/new', '/bin/new', '/lib/new', '/usr/new']) {
    assert.equal(await user.open(path, OPEN.write | OPEN.create), STATUS.readOnly);
    assert.equal(await user.mkdir(path), STATUS.readOnly);
    assert.equal(await user.remove(path), STATUS.readOnly);
  }
  assert.equal(system.openHandles, 0);
});

await check('home, mounted host and temporary contents are writable while their roots remain protected', async () => {
  const system = createRoot();
  system.mkdir('/mnt');
  system.mkdir('/mnt/host');
  system.mount('/mnt/host', new MemoryProvider());
  const user = system.userView();
  for (const root of ['/home', '/tmp', '/mnt/host']) {
    assert.equal(await user.mkdir(`${root}/dir`), STATUS.ok);
    await write(user, `${root}/dir/file`, 'one');
    await write(user, `${root}/dir/file`, 'two');
    assert.equal(await read(user, `${root}/dir/file`), 'two');
    assert.equal(await user.remove(`${root}/dir/file`), STATUS.ok);
    assert.equal(await user.remove(`${root}/dir`), STATUS.ok);
    assert.equal(await user.remove(root), STATUS.readOnly);
    assert.equal(await user.mkdir(root), STATUS.readOnly);
    assert.equal(await user.open(root, OPEN.write), STATUS.readOnly);
  }
  assert.equal(await user.remove('/'), STATUS.readOnly);
  assert.equal(await user.remove('/mnt'), STATUS.readOnly);
  assert.equal(system.openHandles, 0);
});

await check('normalization and whole-component matching cannot escape writable areas', async () => {
  const system = createRoot();
  system.mkdir('/mnt');
  system.mkdir('/mnt/host');
  system.mount('/mnt/host', new MemoryProvider());
  const user = system.userView();
  for (const path of ['/home/../etc/init.lisp', '/tmp/../bin/echo.lisp', '/mnt/host/../../etc/init.lisp',
    '/homeish/new', '/tmpish/new', '/mnt/hostname/new', '/home/..']) {
    assert.equal(await user.open(path, OPEN.write | OPEN.create | OPEN.truncate), STATUS.readOnly, path);
    assert.equal(await user.mkdir(path), STATUS.readOnly, path);
    assert.equal(await user.remove(path), STATUS.readOnly, path);
  }
  await write(user, '/home//./ok', 'safe');
  assert.equal(await read(user, '/home/ok'), 'safe');
  assert.equal(await user.remove('/tmp/../dev/console'), STATUS.readOnly);
  assert.equal(await user.mkdir('/tmp/../dev/console'), STATUS.readOnly);
  const device = await user.open('/tmp/../dev/console', OPEN.write);
  assert.ok(device >= 0, 'normalization still permits legitimate device I/O');
  await user.close(device);
  const noHost = createRoot().userView();
  assert.equal(await noHost.open('/mnt/host/new', OPEN.write | OPEN.create), STATUS.readOnly);
});

await check('device I/O works, but device entries cannot be created, replaced or deleted', async () => {
  let output = '';
  const records = new Map();
  const system = createRoot({
    sink: (data) => { output += new TextDecoder().decode(data); return data.length; },
    db: {
      get: async (key) => records.get(key) ?? null,
      set: async (key, value) => { records.set(key, value); },
      keys: async () => [...records.keys()],
      remove: async (key) => records.delete(key),
    },
  });
  const user = system.userView();
  await write(user, '/dev/console', 'hello');
  await write(user, '/dev/tty', ' there');
  await write(user, '/dev/null', 'ignored');
  assert.equal(output, 'hello there');
  for (const path of ['/dev', '/dev/console', '/dev/tty', '/dev/null', '/dev/console-ctl', '/dev/tty-ctl', '/dev/db', '/dev/new']) {
    assert.equal(await user.remove(path), STATUS.readOnly, path);
    assert.equal(await user.mkdir(path), STATUS.readOnly, path);
  }
  assert.equal(await user.open('/dev/new', OPEN.write | OPEN.create), STATUS.readOnly);
  // Removing a record is device I/O; it does not delete the db device.
  await write(user, '/dev/db/key', 'record');
  assert.equal(await user.remove('/dev/db/key'), STATUS.ok);
  assert.equal(records.size, 0);
  await write(user, '/dev/console', '!');
  assert.equal(output, 'hello there!');
});

await check('startup remains privileged and user views share remounts, never trusted handles', async () => {
  const system = createRoot();
  assert.equal(writeNote(system, 'home: test\n'), true);
  const trusted = await system.open('/etc/store.txt', OPEN.read | OPEN.write);
  const user = system.userView();
  assert.equal(await user.write(trusted, bytes('bad')), STATUS.badHandle);
  assert.throws(() => user.mount('/other', new MemoryProvider()), /cannot change mounts/u);
  assert.throws(() => user.remount('/home', new MemoryProvider()), /cannot change mounts/u);
  const mine = await user.open('/home/file', OPEN.write | OPEN.create);
  assert.equal(await user.write(mine, bytes('mine')), 4);
  await user.close(mine);
  assert.equal(await read(system, '/etc/store.txt'), 'home: test\n');
  await system.close(trusted);
  const replacement = new MemoryProvider();
  system.remount('/home', replacement);
  await write(user, '/home/after-remount', 'new disk');
  assert.equal(await read(system, '/home/after-remount'), 'new disk');
  assert.equal(system.openHandles, 0);
});

await check('denied host calls do not pollute the saved-image write log', async () => {
  const system = createRoot();
  const memory = new Memory();
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(640, 240));
  const host = new Host({ memory, terminal: text, vfs: system });
  for (const path of ['/etc/init.lisp', '~/../etc/init.lisp', '~', '~/..']) {
    memory.writeBytes(0x100, [...bytes(path), 0]);
    assert.equal(host.syscall(SYSCALL.open, 0x100, OPEN.write | OPEN.truncate), STATUS.readOnly);
    assert.equal(host.syscall(SYSCALL.unlink, 0x100), STATUS.readOnly);
    assert.equal(host.syscall(SYSCALL.mkdir, 0x100), STATUS.readOnly);
  }
  const section = await host.imageFiles();
  assert.equal(section.length, 0);
});

await check('tilde raw syscall paths are recorded canonically for images', async () => {
  const system = createRoot();
  const memory = new Memory();
  const host = new Host({ memory, terminal: new TextDisplay({ atlas: ATLAS }), vfs: system });
  memory.writeBytes(0x100, [...bytes('~//recorded'), 0]);
  const fd = host.syscall(SYSCALL.open, 0x100, OPEN.write | OPEN.create);
  assert.ok(fd >= 0);
  memory.writeBytes(0x200, bytes('data'));
  assert.equal(host.syscall(SYSCALL.write_file, fd, 0x200, 4), 4);
  assert.equal(host.syscall(SYSCALL.close, fd), STATUS.ok);
  assert.deepEqual([...host._written.keys()], ['/home/recorded']);
  assert.equal(await read(system, '/home/recorded'), 'data');
});

await check('images cannot overwrite system files or devices, even after allowed entries', async () => {
  const system = createRoot();
  const user = system.userView();
  await write(user, '/home/kept', 'original');
  const original = await read(system, '/etc/init.lisp');
  for (const kind of [FILE_KIND.file, FILE_KIND.dir, FILE_KIND.gone]) {
    for (const path of ['/etc/init.lisp', '/home/../etc/init.lisp', '/dev/console', '/dev/console-ctl', '/dev/tty-ctl', '/home', '/tmp']) {
      const section = encodeFiles([
        { kind: FILE_KIND.file, path: '/home/kept', data: bytes('changed') },
        { kind, path, data: bytes('bad') },
      ], 0);
      assert.equal(await applyFiles(user, section), STATUS.readOnly);
      assert.equal(await read(user, '/home/kept'), 'original', 'preflight avoids partial changes');
      assert.equal(await read(system, '/etc/init.lisp'), original);
    }
  }
  const allowed = encodeFiles([{ kind: FILE_KIND.file, path: '/tmp/restored', data: bytes('ok') }], 0);
  assert.equal(await applyFiles(user, allowed), STATUS.ok);
  assert.equal(await read(user, '/tmp/restored'), 'ok');
});

await check('a refused image leaves live host descriptors open and untouched', async () => {
  const system = createRoot();
  const memory = new Memory();
  const text = new TextDisplay({ atlas: ATLAS });
  const host = new Host({ memory, terminal: text, vfs: system });
  memory.writeBytes(0x100, [...bytes('/home/live'), 0]);
  const fd = host.syscall(SYSCALL.open, 0x100, OPEN.write | OPEN.create);
  assert.ok(fd >= 0);
  const section = encodeFiles([
    { kind: FILE_KIND.file, path: '/home/live', data: bytes('bad') },
    { kind: FILE_KIND.gone, path: '/dev/console', data: null },
  ], 0);
  assert.equal(await host.imageApply(section), STATUS.readOnly);
  memory.writeBytes(0x200, bytes('good'));
  assert.equal(host.syscall(SYSCALL.write_file, fd, 0x200, 4), 4, 'the preflight did not close the fd');
  assert.equal(host.syscall(SYSCALL.close, fd), STATUS.ok);
  assert.equal(await read(system, '/home/live'), 'good');
});

await check('a new machine gets an empty tmp disk and keeps persistent home contents', async () => {
  const home = new MemoryProvider();
  const first = createRoot({ home }).userView();
  await write(first, '/tmp/temporary', 'scratch');
  await write(first, '/home/persistent', 'saved');
  const next = createRoot({ home }).userView();
  assert.equal(await next.open('/tmp/temporary', OPEN.read), STATUS.notFound);
  assert.equal(await read(next, '/home/persistent'), 'saved');
});

await check('terminal controls use the same console/tty handles and never parse output as commands', async () => {
  let cleared = 0;
  let printed = 0;
  const provider = new ConsoleProvider({
    clear: () => { cleared += 1; },
    sink: (data) => { printed += data.length; return data.length; },
  });
  for (const name of ['console', 'tty']) {
    const fd = provider.open(`/${name}`, OPEN.write);
    const before = cleared;
    assert.equal(provider.write(fd, bytes('clear\n')), 6);
    assert.equal(cleared, before, 'writing the word clear is ordinary output');
    assert.equal(await provider.control(fd, 99, new Uint8Array(0)), STATUS.invalid);
    assert.equal(await provider.control(fd, CONSOLE_CONTROL.clear, new Uint8Array(1)), STATUS.invalid);
    assert.equal(cleared, before, 'invalid requests have no effects');
    assert.equal(await provider.control(fd, CONSOLE_CONTROL.clear, new Uint8Array(0)), STATUS.ok);
    assert.equal(cleared, before + 1);
    assert.equal(provider.write(fd, new Uint8Array(0)), 0);
    assert.equal(cleared, before + 1);
    assert.equal(provider.read(fd, new Uint8Array(8)), STATUS.invalid);
    assert.equal(provider.close(fd), STATUS.ok);
  }
  assert.equal(cleared, 2);
  assert.equal(printed, 12);
  const readOnly = provider.open('/console', OPEN.read);
  assert.equal(await provider.control(readOnly, CONSOLE_CONTROL.clear, new Uint8Array(0)), STATUS.invalid);
  provider.close(readOnly);
  const unwired = new ConsoleProvider();
  assert.equal(await unwired.control(unwired.open('/console', OPEN.write), CONSOLE_CONTROL.clear, new Uint8Array(0)), STATUS.invalid);
  const nullFd = provider.open('/null', OPEN.write);
  assert.equal(await provider.control(nullFd, CONSOLE_CONTROL.clear, new Uint8Array(0)), STATUS.invalid);
  provider.close(nullFd);
  assert.equal(provider.open('/console-ctl', OPEN.read), STATUS.notFound);
  assert.equal(provider.open('/tty-ctl', OPEN.read), STATUS.notFound);
});

await check('each host clears only its own console when the filesystem is shared', async () => {
  const fs = createRoot();
  const first = new TextDisplay({ atlas: ATLAS });
  const second = new TextDisplay({ atlas: ATLAS });
  first.print('first');
  second.print('second');
  const a = new Host({ memory: new Memory(), terminal: first, vfs: fs });
  const b = new Host({ memory: new Memory(), terminal: second, vfs: fs });
  a.memory.writeBytes(0x100, [...bytes('/dev/console'), 0]);
  b.memory.writeBytes(0x100, [...bytes('/dev/tty'), 0]);
  const fdA = a.syscall(SYSCALL.open, 0x100, OPEN.write);
  const fdB = b.syscall(SYSCALL.open, 0x100, OPEN.write);
  assert.equal(a.syscall(SYSCALL.control, fdA, CONSOLE_CONTROL.clear, 0, 0), STATUS.ok);
  assert.equal(first.cell(0, 0), ' ');
  assert.equal(first.column, 0);
  assert.equal(first.row, 0);
  assert.equal(second.cell(0, 0), 's', 'another host sharing /dev is untouched');
  assert.equal(b.syscall(SYSCALL.control, fdB, CONSOLE_CONTROL.clear, 0, 0), STATUS.ok);
  assert.equal(second.cell(0, 0), ' ');
  assert.equal(second.column, 0);
  assert.equal(a.syscall(SYSCALL.unlink, 0x100), STATUS.readOnly);
  assert.equal(b.syscall(SYSCALL.unlink, 0x100), STATUS.readOnly);
  a.syscall(SYSCALL.close, fdA);
  b.syscall(SYSCALL.close, fdB);
  assert.equal(fs.openHandles, 0);
  assert.equal((await a.imageFiles()).length, 0, 'control writes do not enter saved images');
});

await check('host control validates handles, buffers, operations and terminal capabilities before effects', () => {
  const fs = createRoot();
  const text = new TextDisplay({ atlas: ATLAS });
  text.print('kept');
  const host = new Host({ memory: new Memory(), terminal: text, vfs: fs });
  host.memory.writeBytes(0x100, [...bytes('/dev/console'), 0]);
  const fd = host.syscall(SYSCALL.open, 0x100, OPEN.write);
  assert.ok(fd >= 0);
  assert.equal(host.syscall(SYSCALL.control, 99, 0, 0, 0), STATUS.badHandle);
  assert.equal(host.syscall(SYSCALL.control, fd, 99, 0, 0), STATUS.invalid);
  assert.equal(host.syscall(SYSCALL.control, fd, 0, -1, 0), STATUS.invalid);
  assert.equal(host.syscall(SYSCALL.control, fd, 0, host.memory.byteLength, 1), STATUS.invalid);
  assert.equal(host.syscall(SYSCALL.control, fd, 0, 0, -1), STATUS.invalid);
  assert.equal(host.syscall(SYSCALL.control, fd, 0, 0, 1), STATUS.invalid);
  assert.equal(text.cell(0, 0), 'k');
  host.memory.writeBytes(0x100, [...bytes('/home/file'), 0]);
  const file = host.syscall(SYSCALL.open, 0x100, OPEN.write | OPEN.create);
  assert.equal(host.syscall(SYSCALL.control, file, 0, 0, 0), STATUS.invalid, 'ordinary files are not terminals');
  host.syscall(SYSCALL.close, file);
  assert.equal(host.syscall(SYSCALL.control, fd, 0, 0, 0), STATUS.ok);
  assert.equal(text.cell(0, 0), ' ');
  host.syscall(SYSCALL.close, fd);
  assert.equal(host.syscall(SYSCALL.control, fd, 0, 0, 0), STATUS.badHandle);
});

await check('pending control replies are copied into the retry buffer without re-running the operation', async () => {
  let calls = 0;
  class ReplyConsole extends ConsoleProvider {
    /** @param {() => void} clear host action @returns {ConsoleProvider} this test driver, bound to the host */
    forConsole(clear) { return new ReplyConsole({ clear }); }
    /** @param {number} fd descriptor @param {number} request operation @param {Uint8Array} buffer payload/reply @returns {Promise<number>} an async reply */
    async control(fd, request, buffer) {
      if (request !== 77) return super.control(fd, request, buffer);
      calls += 1;
      assert.deepEqual([...buffer], [1, 2, 3, 4]);
      await quiet();
      buffer.set([9, 8, 7, 6]);
      return 4;
    }
  }
  const fs = createRoot();
  fs.remount('/dev', new ReplyConsole());
  const host = new Host({ memory: new Memory(), terminal: new TextDisplay({ atlas: ATLAS }), vfs: fs });
  host.memory.writeBytes(0x100, [...bytes('/dev/console'), 0]);
  const fd = host.syscall(SYSCALL.open, 0x100, OPEN.read);
  host.memory.writeBytes(0x200, [1, 2, 3, 4]);
  assert.equal(host.syscall(SYSCALL.control, fd, 77, 0x200, 4), STATUS.pending);
  await quiet();
  await quiet();
  host.memory.writeBytes(0x200, [1, 2, 3, 4]); // page bridge restages the input
  assert.equal(host.syscall(SYSCALL.control, fd, 77, 0x200, 4), 4);
  assert.deepEqual([...host.memory.readBytes(0x200, 4)], [9, 8, 7, 6]);
  assert.equal(calls, 1);
  host.syscall(SYSCALL.close, fd);
});

report();
