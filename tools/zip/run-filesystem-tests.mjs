/** Standard ZIP storage refusal, scoped Node disk, observed aliases and console cells. */
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { zipSeed } from './library.mjs';
import { mkdtemp, writeFile, readFile, stat, symlink, rm } from 'node:fs/promises';
import { resolve, dirname, relative, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRoot } from '../../src/fs/root.js';
import { Machine } from '../../src/os/index.js';
import { createCogKernel } from '../../src/cog/kernel.js';
import { compiledKernel } from '../cog-transcripts.mjs';
import { MemoryProvider } from '../../src/fs/providers/memory.js';
import { HostProvider } from '../../src/fs/providers/host.js';
import { diskBridge } from '../../src/node/disk.mjs';
import { TextDisplay } from '../../src/display/text.js';
import * as fixtures from '../paces-fixtures.mjs';
import { APP_CONFIG } from '../app-config.mjs';
const PROJECT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const WDOS = PROJECT;
/** @typedef {{name:string,archive:string,expected:string}} Payload */
const payload = /** @type {{valid:Payload[],invalid:Payload[]}} */ (JSON.parse(readFileSync(resolve(PROJECT, 'tools/zip/payload-fixtures.json'), 'utf8')));
const trees = /** @type {{valid:Array<{name:string,archive:string}>}} */ (JSON.parse(readFileSync(resolve(PROJECT, 'tools/zip/extraction-fixtures.json'), 'utf8')));
const smallFixture=payload.valid.find(f => f.name === 'owned-chunks'), treeFixture=trees.valid.find(f => f.name === 'tree'),
  badFixture=payload.invalid.find(f => f.name === 'crc-mismatch');
assert.ok(smallFixture && treeFixture && badFixture);
const small = Buffer.from(smallFixture.archive, 'base64');
const tree = Buffer.from(treeFixture.archive, 'base64');
const bad = Buffer.from(badFixture.archive, 'base64');
/** @typedef {(path:string,data:Uint8Array)=>Promise<void>} Put */

// Single submission per VM avoids editor simulation and keeps native reference
// replay checks below the per-datum budget. Bootstrap/require are separate forms.
/** @param {{compiled:boolean,home:import('../../src/fs/vfs.js').Provider & {openHandles?:number},screen?:boolean,width?:number,
 * setup?:(vfs:import('../../src/fs/vfs.js').Vfs,put:Put)=>void|Promise<void>,forms:string[]}} options */
async function run({ compiled, home, screen, width = 640, setup, forms }) {
  const keyboard = screen ? fixtures.makeKeyboard() : null;
  /** @type {string[]} */ const states = [];
  class RecordingText extends TextDisplay {
    /** @param {Parameters<TextDisplay['setConsoleCell']>} args */
    setConsoleCell(...args) {
      super.setConsoleCell(...args);
      const row = args[1];
      const line = Array.from({ length: this.cols }, (_, col) => this.cell(col, row)).join('').trimEnd();
      if (line.startsWith('unzip:')) states.push(line);
    }
  }
  let output = '', drained = false, clock = 0;
  /** @type {Machine} */ let machine;
  const terminal = screen ? new RecordingText({ atlas: fixtures.ATLAS, window: keyboard?.window }) :
    { canInput: true, column: 0, row: 0, clear() {}, print(/** @type {string} */ text) { output += text; },
      input:()=>new Promise(/** @param {(value:string|null)=>void} resolve */ resolve=>{}) };
  if (terminal instanceof TextDisplay) terminal.layout(fixtures.pageOf(width, 120));
  const queue = ["(require 'zip)", ...forms];
  terminal.input = () => {
    const line = queue.shift();
    if (line !== undefined) return Promise.resolve(line);
    drained = true;
    return new Promise(() => {});
  };
  const vfs = createRoot({ home, seed:zipSeed(WDOS), sink: bytes => machine.host.printCells(bytes) });
  /** @type {Put} */
  async function put(path, data) {
    const parts = path.split('/').filter(Boolean).slice(0, -1);
    for (let n = 1; n <= parts.length; n++) await vfs.mkdir('/' + parts.slice(0, n).join('/'));
    const fd = await vfs.open(path, 14);
    assert.ok(fd >= 0, path);
    assert.equal(await vfs.write(fd, data), data.length);
    assert.equal(await vfs.close(fd), 0);
  }
  await put('/home/input.zip', small);
  await put('/home/tree.zip', tree);
  await put('/home/bad.zip', bad);
  if (setup) await setup(vfs, put);
  /** @type {import('../../src/wasm/repl-worker-kernel.js').WorkerPort[]} */ const ports = [];
  machine = new Machine({ terminal, vfs, now: () => clock, kernel: compiled ? compiledKernel(false, ports) :
    createCogKernel({ config: APP_CONFIG, init: null, timeBudgetMs: 30000,
      readLib: path => readFileSync(resolve(WDOS, path), 'utf8') }) });
  machine.boot();
  try {
    for (const start = Date.now(); !drained && Date.now() - start < 30000;) {
      clock += 2;
      machine.tick();
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    assert.ok(drained, output);
    if (home.openHandles !== undefined) assert.equal(home.openHandles, 0);
    return { output, vfs, terminal, states };
  } finally { await Promise.all(ports.map(port => port.terminate())); }
}

for (const compiled of [false, true]) {
  class MidDecodeRead extends MemoryProvider {
    /** @type {Map<number,string>} */ paths = new Map(); postponed = false;
    open(/** @type {string} */ path, flags=1) { const fd=super.open(path,flags);if(fd>=0)this.paths.set(fd,path);return fd; }
    close(/** @type {number} */ fd) { this.paths.delete(fd);return super.close(fd); }
    // @ts-expect-error synthetic pending read broadens MemoryProvider's synchronous signature
    read(/** @type {number} */ fd, /** @type {Uint8Array} */ buffer) {
      if (!this.postponed && this.paths.get(fd)==='/input.zip') {
        const output=super.open('/result/data.bin',1);
        if(output>=0) {
          const size=super.seek(output,0,2);super.close(output);
          if(size>0) { this.postponed=true;return Promise.resolve(super.read(fd,buffer)); }
        }
      }
      return super.read(fd,buffer);
    }
  }
  const midHome=new MidDecodeRead();
  const mid=await run({compiled,home:midHome,forms:[
    '(parameterize ((unzip-progress #f)) (unzip "/home/input.zip" "/home/result"))',
    '(directory-list "/dev/inflate")',
  ]});
  assert.ok(midHome.postponed,'pending read occurs after a decoded output prefix');
  assert.ok(!mid.output.includes('error:'),mid.output);
  assert.ok(mid.output.includes('("clone")'),mid.output);
  /** @type {Buffer} */ const midExpected=Buffer.from(smallFixture.expected,'base64');
  const midFd=await mid.vfs.open('/home/result/data.bin',1), midBytes=new Uint8Array(midExpected.length+1);
  assert.equal(await mid.vfs.read(midFd,midBytes),midExpected.length);
  assert.deepEqual(midBytes.subarray(0,midExpected.length),Uint8Array.from(midExpected));
  await mid.vfs.close(midFd);
  class Delayed extends MemoryProvider {
    // @ts-expect-error synthetic pending open broadens MemoryProvider's synchronous signature
    open(/** @type {string} */ path, flags=1) {
      const answer = super.open(path, flags);
      return path === '/input.zip' || path.startsWith('/result/') ? Promise.resolve(answer) : answer;
    }
  }
  const replay = await run({ compiled, home: new Delayed(), forms: [
    '(parameterize ((unzip-progress #f)) (unzip "/home/input.zip" "/home/result"))',
  ] });
  assert.ok(!replay.output.includes('error:'), replay.output);
  const replayFd = await replay.vfs.open('/home/result/data.bin', 1), replayBytes = new Uint8Array(9001);
  assert.equal(await replay.vfs.read(replayFd, replayBytes), 9000);
  assert.deepEqual(replayBytes.subarray(0, 9000), Uint8Array.from(Buffer.from(
    smallFixture.expected, 'base64')));
  await replay.vfs.close(replayFd);
  class Unknown extends MemoryProvider { get safeExtraction() { return false; } }
  const refused = await run({ compiled, home: new Unknown(),
    forms: ['(guard (e ((error-object? e) (display (error-object-message e)))) (unzip "/home/input.zip" "/home/result"))'] });
  assert.match(refused.output, /storage cannot attest/u);
  assert.equal(await refused.vfs.open('/home/result', 1), -2);
  const nested = await run({ compiled, home: new MemoryProvider(), setup: vfs => {
    vfs.mount('/home/result/nested', new MemoryProvider());
  }, forms: ['(guard (e ((error-object? e) (display (error-object-message e)))) (unzip "/home/input.zip" "/home/result"))'] });
  assert.match(nested.output, /storage cannot attest/u);
  assert.equal(await nested.vfs.open('/home/result', 1), -2);
  class Alias extends MemoryProvider {
    active = false;
    mkdir(/** @type {string} */ path) { const count = super.mkdir(path); if (path === '/result') this.active = true; return count; }
    open(/** @type {string} */ path, flags=1) { return super.open(this.active && path.startsWith('/result/dir') ?
      path.replace('/result/dir', '/protected') : path, flags); }
  }
  const alias = await run({ compiled, home: new Alias(), setup: async (vfs, put) => {
    await put('/home/protected/keep.txt', new TextEncoder().encode('KEEP'));
  }, forms: ['(guard (e ((error-object? e) (display (error-object-message e)))) (unzip "/home/tree.zip" "/home/result"))'] });
  assert.match(alias.output, /unexpected existing\/aliased output directory/u);
  const fd = await alias.vfs.open('/home/protected/keep.txt', 1), bytes = new Uint8Array(8);
  assert.equal(await alias.vfs.read(fd, bytes), 4);
  assert.equal(new TextDecoder().decode(bytes.subarray(0, 4)), 'KEEP');
  await alias.vfs.close(fd);
  const visual = await run({ compiled, home: new MemoryProvider(), screen: true, forms: [
    '(begin (set-console-colors! color:yellow color:blue) (set-console-inverse! #t))',
    '(unzip "/home/input.zip" "/home/result")',
  ] });
  assert.ok(visual.states.some(line => line.includes('Inspecting archive')), JSON.stringify(visual.states));
  assert.ok(visual.states.some(line => line.includes('data.bin 0%')), JSON.stringify(visual.states));
  assert.ok(visual.states.some(line => line.includes('100% done')), JSON.stringify(visual.states));
  assert.ok(visual.terminal instanceof TextDisplay);
  assert.equal(visual.terminal.inverse, true);
  assert.deepEqual(visual.terminal.color, { r: 255, g: 255, b: 85, a: 255 });
  const quiet = await run({ compiled, home: new MemoryProvider(), screen: true, forms: [
    '(parameterize ((unzip-progress #f)) (unzip "/home/input.zip" "/home/result"))',
  ] });
  assert.equal(quiet.states.length, 0, 'quiet mode writes no progress cells');
  const failed = await run({ compiled, home: new MemoryProvider(), screen: true, forms: [
    '(guard (e ((error-object? e) #f)) (unzip "/home/bad.zip" "/home/result"))',
  ] });
  assert.ok(failed.states.some(line => line.includes('Failed')), JSON.stringify(failed.states));
  assert.ok(!failed.states.some(line => line.includes('100% done')), JSON.stringify(failed.states));
  const narrow = await run({ compiled, home: new MemoryProvider(), screen: true, width: 192, forms: [
    '(unzip "/home/input.zip" "/home/result")',
  ] });
  assert.ok(narrow.states.some(line => line.includes('100% done')), JSON.stringify(narrow.states));
  console.log(`${compiled ? 'Compiled' : 'Reference'}: storage refusals, observed alias guard and console progress passed`);
}
const nativeRoot = await mkdtemp(join(tmpdir(), 'unzip-native-'));
const outside = await mkdtemp(join(tmpdir(), 'unzip-outside-'));
try {
  await writeFile(join(outside, 'keep.txt'), 'KEEP');
  const native = await run({ compiled: true, home: new HostProvider(diskBridge(nativeRoot, { writable: true })),
    forms: ['(unzip "/home/tree.zip" "/home/result")'] });
  assert.ok(!native.output.includes('error:'), native.output);
  assert.equal((await stat(join(nativeRoot, 'result/empty'))).size, 0);
  assert.equal((await stat(join(nativeRoot, 'result/exec.sh'))).mode & 0o111, 0);
  assert.deepEqual(await readFile(join(nativeRoot, 'result/dir/a.bin')), Buffer.from(Array.from({ length: 256 }, (_, i) => i)));
  await symlink(outside, join(nativeRoot, 'linked'));
  const links = await run({ compiled: true, home: new HostProvider(diskBridge(nativeRoot, { writable: true })),
    forms: ['(guard (e ((error-object? e) (display (error-object-message e)))) (unzip "/home/input.zip" "/home/linked/new"))'] });
  assert.match(links.output, /destination parent/u);
  assert.equal(await readFile(join(outside, 'keep.txt'), 'utf8'), 'KEEP');
  await assert.rejects(stat(join(outside, 'new')));
  console.log('Native scoped Node disk: extraction, empty files, no executable restoration and outside symlink refusal passed');
} finally {
  await rm(nativeRoot, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
}
