// #68: exercise the actual boot command. An attempted but refused read still counts.
import assert from 'node:assert/strict';
import { typeLines } from './cog-transcripts.mjs';
import { createRoot } from '../src/fs/root.js';
import { HostProvider } from '../src/fs/providers/host.js';
import { SEED_FILES } from '../src/cog/programs.js';

const entries = [{ name: 'folder', kind: 'dir' }, { name: 'small.txt', kind: 'file' }, { name: 'large.bin', kind: 'file' }];
const failures = [];
for (const compiled of [true, false]) {
  for (const command of ['(ls)', '(ls "~")', '(ls "small.txt")', '(call-with-input-file "small.txt" read-char)']) {
    const reads = /** @type {string[]} */ ([]), stats = /** @type {string[]} */ ([]);
    let bytes = 0, writes = 0, lists = 0;
    /** @type {import('../src/fs/providers/host.js').HostBridge} */
    const bridge = {
      async stat(name) {
        stats.push(name);
        if (!name) return { kind: 'dir' };
        const item = entries.find(x => x.name === name);
        if (!item) throw { kind: 'not-found' };
        return { ...item, size: name === 'large.bin' ? 2 ** 30 : 4 };
      },
      async *listPages(path) {
        lists++;
        if (path) throw { kind: 'not-a-directory' };
        yield entries.map(e => (e.kind === 'dir' ? 'd' : 'f') + e.name);
      },
      async list(path) {
        lists++;
        if (path) throw { kind: 'not-a-directory' };
        return entries;
      },
      async read(name) {
        reads.push(name);
        if (name !== 'small.txt') throw { kind: 'refused' };
        bytes += 4;
        return new TextEncoder().encode('abcd');
      },
      async mkdir() { writes++; throw Error('unexpected mkdir'); },
      async remove() { writes++; throw Error('unexpected remove'); },
      async write() { writes++; throw Error('unexpected write'); },
    };
    const vfs = createRoot({ seed: SEED_FILES, home: new HostProvider(bridge) });
    const result = await typeLines([command, '(+ 1 2)'], { compiled, boot: true, vfs });
    console.log(JSON.stringify({ compiled, command, reads, stats, lists, bytes, writes, result }));
    const positive = command.startsWith('(call-');
    try {
      assert.equal(result, '> ' + (positive ? '#\\a' : command.includes('small.txt') ?
        'error: directory-list: not a directory: /home/small.txt' : 'folder/\nsmall.txt\nlarge.bin') + '\n> 3\n> ');
      assert.deepEqual(reads, positive ? ['small.txt'] : []);
      assert.equal(bytes, positive ? 4 : 0);
      assert.equal(writes, 0);
    } catch (error) { failures.push({ compiled, command, reason: String(error) }); }
  }
}
assert.deepEqual(failures, []);

import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diskBridge, ScopedHostProvider } from '../src/node/disk.mjs';
import { STATUS } from '../src/fs/status.js';

const temp = await mkdtemp(join(tmpdir(), 'wdos-ls-'));
try {
  const root = join(temp, 'root');
  await mkdir(root);
  await mkdir(join(root, 'dir'));
  await writeFile(join(root, 'note'), 'test');
  if (process.platform !== 'win32') {
    await symlink('dir', join(root, 'internal'));
    await symlink('..', join(root, 'outside'));
  }
  const home = new ScopedHostProvider(diskBridge(root));
  const tree = createRoot({ home, seed: SEED_FILES });
  const fd = await tree.open('/home', 65537);
  assert.ok(fd >= 0, `expected listing descriptor, got ${fd}`);
  const data = new Uint8Array(512);
  const size = await tree.read(fd, data);
  assert.equal(await tree.close(fd), STATUS.ok);
  assert.deepEqual(new TextDecoder().decode(data.slice(0, size)).trimEnd().split('\n').sort(), ['dir/', 'note']);
  if (process.platform !== 'win32') for (const link of ['internal', 'outside']) assert.ok(await tree.open('/home/' + link, 65537) < 0);
  assert.equal(home.openHandles, 0);
} finally { await rm(temp, { recursive: true, force: true }); }

for (const compiled of [true, false]) {
  let requests = 0;
  const vfs = createRoot({ seed: SEED_FILES, net: async () => { requests++; throw Error('unexpected network'); } });
  const text = await typeLines(['(ls "/dev/net")', '(ls "/dev/net/clone")', '(ls "/dev/net")', '(+ 1 2)'], { compiled, boot: true, vfs });
  assert.equal(text, '> clone\n> error: directory-list: not a directory: /dev/net/clone\n> clone\n> 3\n> ');
  assert.equal(requests, 0);
}

import { fsBridge } from '../src/os/native.js';
const nativeGlobal = /** @type {any} */ (globalThis);
const saved = nativeGlobal.__TAURI__;
try {
  for (const mode of ['empty', 'ok', 'late', 'order', 'oversize', 'count', 'error']) {
    nativeGlobal.__TAURI__ = { core: { Channel: class {},
      async invoke(/** @type {string} */ command, /** @type {any} */ args) {
        assert.equal(command, 'fs_list');
        assert.equal(args.disk, 'home');
        assert.equal(args.path, 'dir');
        const send = (/** @type {unknown} */ message) => args.ls.onmessage(message);
        if (mode === 'empty') send([0, []]);
        else {
          send([mode === 'order' ? 1 : 0, mode === 'oversize' ? ['f' + '"'.repeat(33000)] :
            mode === 'count' ? Array(129).fill('fx') : ['da', 'fb']]);
          if (mode === 'error') throw { kind: 'refused' };
          if (mode === 'late') setTimeout(() => send([1, []]), 1);
          else send([1, []]);
        }
        return [];
      } } };
    const collect = async () => {
      const bridge = fsBridge('home');
      assert.ok(bridge.listPages);
      const rows = [];
      for await (const page of bridge.listPages('dir')) rows.push(...page);
      return rows;
    };
    if (mode === 'empty') assert.deepEqual(await collect(), []);
    else if (mode === 'ok' || mode === 'late') assert.deepEqual(await collect(), ['da','fb']);
    else await assert.rejects(collect());
  }
} finally { nativeGlobal.__TAURI__ = saved; }

import { listingPages } from '../src/fs/listing.js';
import { OpfsProvider } from '../src/fs/providers/opfs.js';
for (const name of ['', '.', '..', '/', '\0', '\n', '\r', '\x1b', '\x7f', '\x85', '\u2028', '\u2029', '\udfff'])
  assert.throws(() => listingPages(['f' + name]), TypeError);
assert.throws(() => listingPages(['dx', 'fx']), TypeError);
assert.deepEqual(listingPages(['f\\x', 'f😀', 'd.東京']), [['f\\x', 'f😀', 'd.東京']]);
import { createCogKernel } from '../src/cog/kernel.js';
import { Machine } from '../src/os/index.js';
import { APP_CONFIG, stripHeader } from './app-config.mjs';
import { readFileSync } from 'node:fs';

// typeLines gives the reference machine a fixed synchronous tick budget. A browser
// iterator may yield thousands of independent promises. Drive to actual input.
/** @param {ReturnType<typeof createRoot>} vfs @param {string[]} commands */
async function referenceListing(vfs, commands) {
  let printed = '', drained = false;
  const terminal = { canInput: true, column: 0, row: 0, clear() {},
    print(/** @type {string} */ text) { printed += text; },
    input() {
      const next = commands.shift();
      if (next !== undefined) return Promise.resolve(next);
      drained = true;
      return /** @type {Promise<string|null>} */ (new Promise(() => {}));
    } };
  const kernel = createCogKernel({ config: APP_CONFIG, readLib: path => readFileSync(path, 'utf8') });
  const machine = new Machine({ terminal, kernel, vfs });
  try {
    machine.boot();
    const end = Date.now() + 60000;
    while (!drained && machine.status === 'running' && Date.now() < end) {
      machine.tick();
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.ok(drained, 'reference machine never reached next input');
    return stripHeader(printed);
  } finally { machine.host.closeFiles(); }
}

for (const n of [0, 1, 127, 128, 129, 256, 257, 1024]) {
  const rows = Array.from({length: n}, (_,i) => (i % 3 ? 'f' : 'd') + 'file-' + i);
  const pages = listingPages(rows);
  assert.equal(pages.length, Math.ceil(n / 128));
  assert.deepEqual(pages.flat(), rows);
  if ([127,128,129].includes(n)) continue;
  const expected = rows.map(row => row.slice(1) + (row[0] === 'd' ? '/\n' : '\n')).join('');
  for (const compiled of [true,false]) {
    let payloads = 0;
    const unexpected = async () => { payloads++; throw Error('unexpected body access'); };
    const missing = async () => { throw new DOMException('missing','NotFoundError'); };
    const bridge = { async *listPages() { yield* pages; }, stat: missing, list: unexpected, read: unexpected,
      write: unexpected, mkdir: unexpected, remove: unexpected };
    const root = { name: 'fixture', async *values() {
      for (const row of rows) yield {name: row.slice(1), kind: row[0] === 'd' ? 'directory' : 'file', getFile: unexpected,
        createWritable: unexpected};
    }, getDirectoryHandle: missing, getFileHandle: missing, removeEntry: unexpected };
    const home = new OpfsProvider({root});
    const vfs = createRoot({ seed: SEED_FILES, host: bridge, home });
    const commands = ['(ls)', '(ls "/mnt/host")', '(+ 1 2)'];
    const text = compiled ? await typeLines(commands, { compiled, boot: true, vfs }) : await referenceListing(vfs, commands);
    assert.equal(payloads, 0);
    assert.equal(home.openHandles, 0);
    assert.equal(text, `> ${expected}> ${expected}> 3\n> `);
    console.log(`passed: ${compiled ? 'compiled' : 'reference'} ${n} OPFS and /mnt/host`);
  }
}
for (const mode of ['remount', 'late failure', 'bad name', 'duplicate']) {
  const tree = createRoot();
  const refuse = async () => { throw Error('unexpected access'); };
  const home = new HostProvider({stat: refuse, read: refuse, list: refuse, write: refuse, mkdir: refuse, remove: refuse,
    async *listPages() {
      yield ['fok'];
      if (mode === 'remount') tree.remount('/home', new HostProvider(diskBridge(temp)));
      if (mode === 'late failure') throw { kind: 'refused' };
      yield [mode === 'bad name' ? 'fbad\n' : mode === 'duplicate' ? 'dok' : 'dnext'];
    } });
  tree.remount('/home', home);
  const initial = tree.openHandles;
  assert.equal(await tree.open('/home', 65537), STATUS.invalid);
  assert.equal(tree.openHandles, initial);
  assert.equal(home.openHandles, 0);
}

import { compiledKernel } from './cog-transcripts.mjs';
import { Host, Memory, SYSCALL } from '../src/os/index.js';
import { MemoryProvider } from '../src/fs/providers/memory.js';
const refused = async () => { throw Error('unexpected access'); };
const noIO = { stat: async () => { throw {kind:'not-found'}; }, read: refused, write: refused,
  mkdir: refused, remove: refused, list: refused };
for (const compiled of [false,true]) {
  let calls = 0, aborted = false, printed = '', drained = false;
  /** @type {() => void} */ let release = () => {};
  const late = new Promise(resolve => { release = () => resolve(true); });
  const home = new HostProvider({ ...noIO,
    async *listPages(/** @type {string} */ _path, /** @type {AbortSignal|undefined} */ signal) {
      if (++calls === 1) {
        signal?.addEventListener('abort', () => { aborted = true; }, {once:true});
        await late;
        yield ['fstale'];
      } else yield ['ffresh'];
    } });
  const vfs = createRoot({seed: SEED_FILES, home});
  const queue = ['(ls)', '(ls)', '(+ 1 2)'];
  const terminal = {canInput: true, column: 0, row: 0, clear() {},
    print(/** @type {string} */ text) { printed += text; },
    input() {
      const next = queue.shift();
      if (next) return Promise.resolve(next);
      drained = true;
      return /** @type {Promise<string|null>} */ (new Promise(() => {}));
    } };
  /** @type {import('../src/wasm/repl-worker-kernel.js').WorkerPort[]} */ const ports = [];
  const kernel = compiled ? compiledKernel(true, ports) : createCogKernel({ config: APP_CONFIG, readLib: path => readFileSync(path, 'utf8') });
  const machine = new Machine({terminal, kernel, vfs});
  try {
    machine.boot();
    let interrupted = false;
    for (const end = Date.now() + 30000; !drained && Date.now() < end && machine.status === 'running';) {
      machine.tick();
      await new Promise(resolve => setTimeout(resolve, 1));
      if (calls && !interrupted) {
        assert.equal(machine.interrupt(), true);
        interrupted = true;
        assert.ok(aborted);
        release();
      }
    }
    assert.ok(interrupted && drained, printed.slice(-200));
    assert.equal(calls, 2);
    assert.doesNotMatch(printed, /stale/);
    assert.match(printed, /fresh\n> 3\n> $/);
  } finally { release(); for (const port of ports) port.terminate(); machine.host.closeFiles(); }
  assert.equal(vfs.openHandles, 0);
}
for (const when of ['before retry','before read']) {
  const vfs = createRoot({home:new HostProvider({...noIO, async *listPages() {yield ['fstale'];}})});
  const memory = new Memory();
  const host = new Host({memory, vfs, terminal:{print(){},clear(){}}});
  memory.writeBytes(256, new TextEncoder().encode('/home\0'));
  const open = () => host.syscall(SYSCALL.open, 256, 65537);
  assert.equal(open(), STATUS.pending);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(vfs.openHandles, 1);
  const fd = when === 'before read' ? open() : -1;
  vfs.remount('/home', new MemoryProvider());
  if (when === 'before retry') assert.equal(open(), STATUS.invalid);
  else { assert.ok(fd > 0); assert.equal(host.syscall(SYSCALL.read, fd, 512, 100), STATUS.invalid); }
  assert.equal(vfs.openHandles, 0);
  host.closeFiles();
}

import { mock } from 'node:test';
mock.timers.enable({apis:['setTimeout']});
try {
  nativeGlobal.__TAURI__ = {core:{Channel:class {}, async invoke(){return [];}}};
  const bridge = fsBridge();
  assert.ok(bridge.listPages);
  const result = bridge.listPages('')[Symbol.asyncIterator]().next();
  await new Promise(resolve => setImmediate(resolve));
  mock.timers.tick(30001);
  await assert.rejects(result, /invalid listing/);
} finally { mock.timers.reset(); nativeGlobal.__TAURI__ = saved; }

let activations = 0;
const activate = async () => { activations++; throw Error('unexpected activation'); };
const devices = createRoot({net:activate, db:{keys:async()=>['rec'],get:activate,set:activate,remove:activate}});
for (const [path, status] of /** @type {const} */ ([['/dev/net/bad host',STATUS.invalid],['/dev/net/example.com',STATUS.notDirectory],
  ['/dev/db/rec',STATUS.notDirectory],['/dev/db/absent',STATUS.notFound],['/dev/net/clone',STATUS.notDirectory]]))
  assert.equal(await devices.open(path,65537),status,path);
assert.equal(activations,0);
