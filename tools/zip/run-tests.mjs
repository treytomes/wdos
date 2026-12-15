/** Canonical wdos ZIP contract, inventory, payload and extraction tests; no network. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { zipSeed } from './library.mjs';
import { createRoot } from '../../src/fs/root.js';
import { Machine } from '../../src/os/index.js';
import { createCogKernel } from '../../src/cog/kernel.js';
import { compiledKernel } from '../cog-transcripts.mjs';
import { MemoryProvider } from '../../src/fs/providers/memory.js';
import { APP_CONFIG, stripHeader } from '../app-config.mjs';

const PROJECT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const WDOS = PROJECT;
/** @typedef {{name:string,flags?:number,method?:number,crc?:number,compressed?:number,size:number,offset?:number,
 * attributes?:number,made?:number,needed?:number,data_offset?:number,end?:number,descriptor?:number,
 * payload:string,directory?:boolean,[key:string]:string|number|boolean|undefined}} Entry */
/** @typedef {{name:string,archive:string,comment:string,size:number,central_offset:number,central_size:number,
 * entries:Entry[],sha256?:string,payload_checked?:boolean}} Inventory */
/** @typedef {{name:string,archive:string,error:string}} Invalid */
/** @typedef {{name:string,archive:string,expected:string,crc:number,error:string|null}} Payload */
const args = new Set();
let archiveFile;
let member;
let timeout = 120000;
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  assert.ok(arg);
   assert.ok(['--reference', '--compiled', '--portable', '--demo', '--download-demo', '--inventory', '--contract', '--payload', '--extract', '--archive', '--member', '--verify-only', '--measure', '--timeout-ms'].includes(arg), `unknown option ${arg}`);
  args.add(arg);
  if (arg === '--archive') {
    const value=process.argv[++i];assert.ok(value,'--archive requires a local filename');
    archiveFile = resolve(value);
  } else if (arg === '--member') {
    assert.ok(process.argv[i + 1], '--member requires an archive member name');
    member = process.argv[++i];
  } else if (arg === '--timeout-ms') {
    const value = process.argv[++i];
    assert.ok(value && /^[1-9][0-9]*$/u.test(value), '--timeout-ms requires a positive integer');
    timeout = Number(value);
    assert.ok(Number.isSafeInteger(timeout) && timeout <= 600000, 'test timeout exceeds 600000 ms');
  }
}
assert.ok(!(args.has('--reference') && args.has('--compiled')), 'choose only one evaluator flag');
assert.ok(['--inventory', '--contract', '--payload', '--extract'].filter(arg => args.has(arg)).length <= 1, 'choose only one test group');
assert.ok(!(args.has('--demo') && (args.has('--inventory') || args.has('--contract') || args.has('--payload') || args.has('--extract') || archiveFile)), 'demo cannot combine with test groups/archives');
assert.ok(!args.has('--download-demo') || !args.has('--demo') && !archiveFile &&
  !['--inventory', '--contract', '--payload', '--extract'].some(arg => args.has(arg)), 'download demo cannot combine with other entries');
assert.ok(!(archiveFile && args.has('--contract')), 'real archives require inventory/payload tests');
assert.ok(!member || archiveFile, '--member requires --archive');
assert.ok(!args.has('--verify-only') || (archiveFile && args.has('--payload')), '--verify-only requires --payload --archive');
const modes = args.has('--reference') ? [false] : args.has('--compiled') ? [true] : [false, true];
const entries = args.has('--download-demo') ? ['examples/download-unzip.lisp'] :
  args.has('--demo') ? ['examples/contract-demo.lisp'] :
  args.has('--inventory') ? ['tests/inventory-tests.lisp'] :
  args.has('--contract') ? ['tests/contract-tests.lisp'] :
  args.has('--payload') ? ['tests/payload-tests.lisp'] :
  args.has('--extract') ? ['tests/extraction-tests.lisp'] :
  ['tests/contract-tests.lisp', 'tests/inventory-tests.lisp', 'tests/payload-tests.lisp', 'tests/extraction-tests.lisp'];
const fixtureData = /** @type {{schema:number,valid:Inventory[],invalid:Invalid[]}} */ (JSON.parse(readFileSync(resolve(PROJECT, 'tools/zip/inventory-fixtures.json'), 'utf8')));
assert.equal(fixtureData.schema, 1);
const payloadData = /** @type {{schema:number,valid:Payload[],invalid:Payload[],crc:Array<{bytes:string,crc:number}>}} */ (JSON.parse(readFileSync(resolve(PROJECT, 'tools/zip/payload-fixtures.json'), 'utf8')));
assert.equal(payloadData.schema, 1);
const extractionData = /** @type {{schema:number,valid:Array<{name:string,archive:string,entries:Entry[]}>,invalid:Invalid[]}} */ (JSON.parse(readFileSync(resolve(PROJECT, 'tools/zip/extraction-fixtures.json'), 'utf8')));
assert.equal(extractionData.schema, 1);
if (archiveFile) {
  // Optional maintainer integration, not required by routine offline tests.
   const oracle = /** @type {Inventory} */ (JSON.parse(execFileSync('python3',
    [resolve(PROJECT, 'tools/zip/make-fixtures.py'), '--inspect', archiveFile,
      ...(member ? ['--member', member] : [])], { maxBuffer: 128 * 1024 * 1024, encoding:'utf8' })));
  fixtureData.valid.push(oracle);
  console.log(`Independent ${member ? 'member codec' : 'archive'} oracle: ${oracle.entries.length} entries; original SHA-256 ${oracle.sha256}`);
}

/** @param {string} directory @returns {string[]} */
function sources(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? sources(resolve(directory, entry.name)) :
    entry.name.endsWith('.lisp') ? [resolve(directory, entry.name)] : []);
}
for (const compiled of modes) {
  let output = '', drained = false;
  /** @type {Machine} */ let machine;
  const queue = [
    ...(args.has('--download-demo') ? ["(require 'zip)", "(require 'net)"] : []),
    ...entries.map(entry => `(begin (run-file "/home/zip/${entry}") (display ""))`),
    '(define saved-unzip unzip)',
    "(require 'zip)",
    '(display (eq? saved-unzip unzip))',
  ];
  const terminal = {
    canInput: true, column: 0, row: 0, clear() {},
    print(/** @type {string} */ text) { output += text; },
    input() { const line = queue.shift(); if (line !== undefined) return Promise.resolve(line);
      drained = true; return new Promise(() => {}); },
  };
  class ShortReads extends MemoryProvider {
    /** @type {Map<number,string>} */ paths = new Map();
    /** @type {Map<string,{opens:number,calls:number,bytes:number}>} */ readStats = new Map();
    open(/** @type {string} */ path, flags=1) {
      const fd = super.open(path, flags);
      if (fd >= 0) {
        this.paths.set(fd, path);
        const stats = this.readStats.get(path) ?? { opens: 0, calls: 0, bytes: 0 };
        if ((flags & 1) !== 0) stats.opens++;
        this.readStats.set(path, stats);
      }
      return fd;
    }
    close(/** @type {number} */ fd) { const answer = super.close(fd); this.paths.delete(fd); return answer; }
    read(/** @type {number} */ fd, /** @type {Uint8Array} */ buffer) {
      const path = this.paths.get(fd) ?? '';
      const limit = path.endsWith('/reader.bin') ? 2 : path.endsWith('/short-read.zip') ? 7 :
        path.includes('/crc-') ? 3 : buffer.length;
      const count = super.read(fd, buffer.subarray(0, limit));
      const stats = this.readStats.get(path);
      if (stats) { stats.calls++; if (count > 0) stats.bytes += count; }
      return count;
    }
    write(/** @type {number} */ fd, /** @type {Uint8Array} */ buffer) {
      const path = this.paths.get(fd) ?? '';
      const realOutput = path.startsWith('/zip-payload-output/real-archive-') ||
        path.startsWith('/zip-extractions/inventory-real-archive/');
      const short = (path.startsWith('/zip-payload-output/') || path.startsWith('/zip-extractions/')) && !realOutput;
      return super.write(fd, short ? buffer.subarray(0, 113) : buffer);
    }
  }
  const home = new ShortReads();
  const downloadFixture=extractionData.valid[0];assert.ok(downloadFixture);
  const vfs = createRoot({ home, seed: zipSeed(WDOS), inflate: !args.has('--portable'), sink: bytes => machine.host.printCells(bytes),
    net: args.has('--download-demo') ? { stream: () => ({
      head: Promise.resolve({ status: 200, body: Buffer.from(downloadFixture.archive, 'base64') }),
      next: async () => null, cancel() {},
    }) } : null });
  /** @type {Map<string,Uint8Array>} */ const sourceBytes = new Map();
  const folders = new Set(['/home', '/tmp']);
  /** @param {string} path @param {Uint8Array} bytes */
  function put(path, bytes) {
    const parts = path.split('/').filter(Boolean).slice(0, -1);
    for (let i = 1; i <= parts.length; i++) {
      const folder = '/' + parts.slice(0, i).join('/');
      vfs.mkdir(folder);
      folders.add(folder);
    }
    const fd = vfs.open(path, 14);
    assert.ok(typeof fd === 'number' && fd >= 0, path);
    assert.equal(vfs.write(fd, bytes), bytes.length);
    assert.equal(vfs.close(fd), 0);
    sourceBytes.set(path, bytes);
  }
  for (const path of sources(resolve(PROJECT, 'tests/zip'))) {
    const name=relative(resolve(PROJECT,'tests/zip'),path).split('\\').join('/');
    put('/home/zip/' + (name.startsWith('examples/') ? name : 'tests/'+name),
         new TextEncoder().encode(readFileSync(path, 'utf8')));
  }
  put('/home/zip/examples/download-unzip.lisp',new TextEncoder().encode(readFileSync(resolve(PROJECT,'docs/examples/zip-download.lisp'),'utf8')));
  if (args.has('--download-demo'))
    put('/lib/net.lisp', new TextEncoder().encode(readFileSync(resolve(WDOS, 'lib/net.lisp'), 'utf8')));
  // Ordinary empty ZIP with an opaque binary comment; remains a path-contract
  // probe, not an extraction fixture. EOCD offset/central size/count are zero.
  const bytes = Uint8Array.from([80, 75, 5, 6, ...Array(16).fill(0), 3, 0, 0, 128, 255]);
  const files = ['downloads/wordnet.zip', 'MODEL.ZIP', 'archive.zip.zip', 'bundle',
    '.hidden', '.zip', '.ZIP', '~.zip', '~named.zip', 'folder~name.zip', 'café.zip'];
  for (const name of files) put('/home/zip-work/' + name, bytes);
  put('/home/shared.zip', bytes);
  put('/home/wordnet.zip', bytes);
  put('/home/zip-work/keep.txt', new TextEncoder().encode('keep me\n'));
  assert.equal(vfs.mkdir('/home/zip-work/kept'), 0);
  folders.add('/home/zip-work/kept');
  const entryFields = ['name', 'flags', 'method', 'crc', 'compressed', 'size', 'offset',
    'data_offset', 'end', 'descriptor', 'attributes', 'made', 'needed'];
   const literal = (/** @type {string|number|boolean|undefined} */ value) => typeof value === 'string' ? JSON.stringify(value) : String(value);
  const valid = fixtureData.valid.map(fixture => {
    const path = `/home/zip/fixtures/${fixture.name}.zip`;
    put(path, Buffer.from(fixture.archive, 'base64'));
    put(path + '.comment', Buffer.from(fixture.comment, 'base64'));
    const expected = fixture.entries.map(entry => `(list ${entryFields.map(key => literal(entry[key])).join(' ')})`);
    return `(list ${JSON.stringify(fixture.name)} ${JSON.stringify(path)}
      ${fixture.size} ${fixture.central_offset} ${fixture.central_size} (list ${expected.join(' ')}))`;
  });
  const invalid = fixtureData.invalid.map(fixture => {
    const path = `/home/zip/fixtures/${fixture.name}.zip`;
    put(path, Buffer.from(fixture.archive, 'base64'));
    return `(list ${JSON.stringify(fixture.name)} ${JSON.stringify(path)} ${JSON.stringify(fixture.error)})`;
  });
  put('/home/zip/fixtures/reader.bin', Uint8Array.of(1, 2, 3, 4, 0, 128, 255));
  put('/home/zip/tests/inventory-fixtures.lisp', new TextEncoder().encode(`
    (define *zip-valid-inventories* (list ${valid.join('\n')}))
    (define *zip-invalid-inventories* (list ${invalid.join('\n')}))
  `));
  vfs.mkdir('/home/zip-payload-output');
  /** @type {Map<string,{bytes:Uint8Array,complete:boolean,verifyOnly:boolean}>} */
  const outputExpectations = new Map();
  const allowedOutputs = new Set();
  /** @type {string[]} */ const validPayloads = [];
  /** @type {string[]} */ const invalidPayloads = [];
  /** @param {{name:string}} fixture @param {string} path @param {Uint8Array[]} expected @param {string|null|undefined} error */
  const addPayload = (fixture, path, expected, error) => {
    if (error) invalidPayloads.push(`(list ${JSON.stringify(fixture.name)} ${JSON.stringify(path)} ${JSON.stringify(error)})`);
    else validPayloads.push(`(list ${JSON.stringify(fixture.name)} ${JSON.stringify(path)}
      ${expected.reduce((total, bytes) => total + bytes.length, 0)})`);
    expected.forEach((bytes, index) => {
      const name = `${fixture.name}-${index}.bin`;
      allowedOutputs.add(name);
      const verifyOnly = args.has('--verify-only') && fixture.name === 'real-archive';
      outputExpectations.set('/home/zip-payload-output/' + name, { bytes, complete: !error && !verifyOnly, verifyOnly });
    });
  };
  for (const fixture of fixtureData.valid) {
    const path = `/home/zip/fixtures/${fixture.name}.zip`;
    addPayload(fixture, path, fixture.entries.map(entry => Buffer.from(entry.payload, 'base64')),
      fixture.payload_checked ? null : 'CRC-32 mismatch');
  }
  for (const fixture of [...payloadData.valid, ...payloadData.invalid]) {
    const name = 'codec-' + fixture.name;
    const path = `/home/zip/fixtures/${name}.zip`;
    put(path, Buffer.from(fixture.archive, 'base64'));
    addPayload({ ...fixture, name }, path, [Buffer.from(fixture.expected, 'base64')], fixture.error);
  }
  const crcFixtures = payloadData.crc.map((fixture, index) => {
    const path = `/home/zip/fixtures/crc-${index}.bin`;
    put(path, Buffer.from(fixture.bytes, 'base64'));
    return `(list ${JSON.stringify(path)} ${fixture.crc})`;
  });
  put('/home/zip/tests/payload-fixtures.lisp', new TextEncoder().encode(`
    (define *zip-valid-payloads* (list ${validPayloads.join('\n')}))
    (define *zip-invalid-payloads* (list ${invalidPayloads.join('\n')}))
    (define *zip-crc-fixtures* (list ${crcFixtures.join('\n')}))
    (define *zip-verify-only-source* ${args.has('--verify-only') ? '"/home/zip/fixtures/real-archive.zip"' : '#f'})
  `));
  vfs.mkdir('/home/zip-extractions');
  /** @type {string[]} */ const extractionValid = [];
  /** @type {string[]} */ const extractionInvalid = [];
  /** @type {string[]} */ const extractionCorrupt = [];
  /** @type {Map<string,{name:string,directory?:boolean,bytes:Uint8Array}>} */ const extractionExpected = new Map();
  const extractionRoots = new Set();
  /** @param {{name:string}} fixture @param {string} path @param {Array<{name:string,directory?:boolean,bytes:Uint8Array}>} expected @param {string|null} [error] @param {boolean} [corrupt] */
  function addExtraction(fixture, path, expected, error, corrupt = false) {
    const target = '/home/zip-extractions/' + fixture.name;
    const literal = `(list ${JSON.stringify(fixture.name)} ${JSON.stringify(path)} ${JSON.stringify(target)}
      ${error ? JSON.stringify(error) : '#f'})`;
    if (corrupt) extractionCorrupt.push(literal);
    else if (error) extractionInvalid.push(literal);
    else extractionValid.push(literal);
    if (!error || corrupt) extractionRoots.add(fixture.name);
    if (!error) expected.forEach(entry => extractionExpected.set(target + '/' + entry.name.replace(/\/$/u, ''), entry));
  }
  for (const fixture of extractionData.valid) {
    const path = `/home/zip/fixtures/extract-${fixture.name}.zip`;
    put(path, Buffer.from(fixture.archive, 'base64'));
    addExtraction(fixture, path, fixture.entries.map(entry => ({ ...entry, bytes: Buffer.from(entry.payload, 'base64') })));
  }
  if (entries.includes('tests/extraction-tests.lisp')) {
    extractionRoots.add('selected-tree');
    const tree=extractionData.valid.find(fixture => fixture.name === 'tree');assert.ok(tree);
    const selected = tree.entries.find(entry => entry.name === 'dir/a.bin');assert.ok(selected);
    extractionExpected.set('/home/zip-extractions/selected-tree/dir/a.bin',
      {...selected,bytes:Buffer.from(selected.payload,'base64')});
  }
  for (const fixture of extractionData.invalid) {
    const path = `/home/zip/fixtures/extract-${fixture.name}.zip`;
    put(path, Buffer.from(fixture.archive, 'base64'));
    addExtraction(fixture, path, [], fixture.error);
  }
  for (const fixture of fixtureData.valid) {
    const path = `/home/zip/fixtures/${fixture.name}.zip`, name = 'inventory-' + fixture.name;
    addExtraction({ ...fixture, name }, path, fixture.entries.map(entry => ({
      name: entry.name, directory: entry.name.endsWith('/'), bytes: Buffer.from(entry.payload, 'base64'),
    })), fixture.payload_checked ? null : 'CRC', !fixture.payload_checked);
  }
  for (const fixture of [...payloadData.valid, ...payloadData.invalid]) {
    const path = `/home/zip/fixtures/codec-${fixture.name}.zip`, name = 'codec-' + fixture.name;
    addExtraction({ ...fixture, name }, path, [{ name: 'data.bin', directory: false, bytes: Buffer.from(fixture.expected, 'base64') }],
                  fixture.error, !!fixture.error);
  }
  put('/home/zip/tests/extraction-fixtures.lisp', new TextEncoder().encode(`
    (define *zip-extraction-valid* (list ${extractionValid.join('\n')}))
    (define *zip-extraction-invalid* (list ${extractionInvalid.join('\n')}))
    (define *zip-extraction-corrupt* (list ${extractionCorrupt.join('\n')}))
  `));
  /** @param {string} path @returns {string[]} */
  function listing(path) {
    const fd = vfs.open(path, 1);
    assert.ok(typeof fd === 'number' && fd >= 0);
    const names = [], buffer = new Uint8Array(256);
    try {
      for (let index = 0;; index++) {
        const count = vfs.scan(fd, index, buffer);
        assert.ok(typeof count === 'number' && count >= 0);
        if (count === 0) return names;
        const name = new TextDecoder().decode(buffer.subarray(0, count));
        if (name !== '.' && name !== '..') names.push(name);
      }
    } finally { vfs.close(fd); }
  }
  const initialFolders = new Map([...folders].map(path => [path, listing(path)]));
  /** @type {{opens?:number,bytes?:number,calls?:number}|null} */
  const initialArchiveStats = archiveFile ? { ...home.readStats.get('/zip/fixtures/real-archive.zip') } : null;
  /** @type {import('../../src/wasm/repl-worker-kernel.js').WorkerPort[]} */ const ports = [];
  const kernel = compiled ? compiledKernel(false, ports) : createCogKernel({
    init: null, config: APP_CONFIG, timeBudgetMs: 30000,
    readLib: (/** @type {string} */ path) => readFileSync(resolve(WDOS, path), 'utf8'),
  });
  machine = new Machine({ terminal, kernel, vfs });
  const started = performance.now();
  const baselineRSS = process.memoryUsage().rss;
  let peakRSS = baselineRSS;
  let passed = false;
  machine.boot();
  try {
    const start = performance.now();
    while (!drained && machine.status === 'running' && performance.now() - start < timeout) {
      machine.tick();
      peakRSS = Math.max(peakRSS, process.memoryUsage().rss);
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    output = stripHeader(output);
    assert.ok(drained, `VM did not finish:\n${output}`);
    assert.ok(!output.includes('error:'), output);
    /** @type {{opens?:number,bytes?:number,calls?:number}|null} */
    const archiveStats = archiveFile ? { ...home.readStats.get('/zip/fixtures/real-archive.zip') } : null;
    if (args.has('--download-demo')) {
      assert.match(output, /^> > > Download\/unzip demo: \/home\/wordnet-download\n> > > #t> $/u);
    } else if (args.has('--demo')) {
      assert.match(output, /^> Unzip demo: \/home\/wordnet-source\n> > > #t> $/u);
    } else {
      const labels = entries.map(entry => entry.includes('contract') ? 'ZIP contract' :
        entry.includes('payload') ? 'ZIP payload' : entry.includes('extraction') ? 'ZIP extraction' : 'ZIP inventory');
      const pattern = labels.map(label => `> ${label}: \\d+ checks passed\\.\\n`).join('') + '> > > #t> ';
      assert.match(output, new RegExp('^' + pattern + '$', 'u'));
    }
    assert.equal(home.openHandles, 0, 'all binary/home ports closed');
    for (const [path, names] of initialFolders) {
      const added = path === '/home/zip-work' && entries.includes('tests/contract-tests.lisp') ? ['wordnet', 'fresh-explicit'] :
        path === '/home' && args.has('--demo') ? ['wordnet-source'] :
        path === '/home' && args.has('--download-demo') ? ['wordnet-download.zip', 'wordnet-download'] : [];
      assert.deepEqual(listing(path).sort(), [...names, ...added].sort(), `${path}: only declared output paths created`);
    }
    if (!entries.includes('tests/extraction-tests.lisp')) assert.deepEqual(listing('/home/zip-extractions'), []);
    else {
      assert.deepEqual(listing('/home/zip-extractions').sort(), [...extractionRoots].sort(), 'only declared roots created');
      for (const [path, expected] of extractionExpected) {
        const fd = /** @type {number} */ (vfs.open(path, 1));
        assert.ok(fd >= 0, path);
        try {
          if (expected.directory) assert.equal(/** @type {number} */ (vfs.scan(fd, 0, new Uint8Array(256))) >= 0, true, path);
          else {
            const actual = new Uint8Array(expected.bytes.length + 1);
            let at = 0;
            while (at < actual.length) {
               const count = /** @type {number} */ (vfs.read(fd, actual.subarray(at, at + 4096)));
              assert.ok(count >= 0, path);
              if (!count) break;
              at += count;
            }
            assert.equal(at, expected.bytes.length, path);
            assert.deepEqual(actual.subarray(0, at), Uint8Array.from(expected.bytes), path);
          }
        } finally { vfs.close(fd); }
      }
    }
    if (args.has('--download-demo')) {
      for (const entry of downloadFixture.entries) {
        const path = '/home/wordnet-download/' + entry.name, fd = /** @type {number} */ (vfs.open(path, 1));
        assert.ok(fd >= 0, path);
        try {
          if (entry.directory) assert.ok(/** @type {number} */ (vfs.scan(fd, 0, new Uint8Array(256))) >= 0);
          else {
            const expected = Buffer.from(entry.payload, 'base64'), actual = new Uint8Array(expected.length + 1);
            assert.equal(vfs.read(fd, actual), expected.length, path);
            assert.deepEqual(actual.subarray(0, expected.length), Uint8Array.from(expected), path);
          }
        } finally { vfs.close(fd); }
      }
    }
    const emitted = listing('/home/zip-payload-output');
    for (const name of emitted) assert.ok(allowedOutputs.has(name), `unexpected caller output ${name}`);
    if (!entries.includes('tests/payload-tests.lisp')) assert.deepEqual(emitted, []);
    else for (const [path, expected] of outputExpectations) {
      const present = emitted.includes(path.split('/').at(-1) ?? '');
      if (expected.verifyOnly) assert.ok(!present, 'verification must not write archive outputs');
      if (expected.complete) assert.ok(present, path);
      if (!present) continue; // early failures can precede output-port opening.
      const fd = /** @type {number} */ (vfs.open(path, 1));
      try {
        const actual = new Uint8Array(expected.bytes.length + 1);
        let at = 0;
        while (at < actual.length) {
           const count = /** @type {number} */ (vfs.read(fd, actual.subarray(at, at + 4096)));
          assert.ok(count >= 0, path);
          if (count === 0) break;
          at += count;
        }
        if (expected.complete) assert.equal(at, expected.bytes.length, path);
        else assert.ok(at <= expected.bytes.length, path);
        assert.deepEqual(actual.subarray(0, at), Uint8Array.from(expected.bytes.subarray(0, at)), path);
      } finally { vfs.close(fd); }
    }
    for (const [path, expected] of sourceBytes) {
      const fd = vfs.open(path, 1);
      assert.ok(typeof fd === 'number' && fd >= 0);
      try {
        const actual = new Uint8Array(expected.length + 1);
        let at = 0;
        while (at < actual.length) {
          const count = vfs.read(fd, actual.subarray(at, at + 4096));
          assert.ok(typeof count === 'number' && count >= 0, path);
          if (count === 0) break;
          at += count;
        }
        assert.equal(at, expected.length, path);
        assert.deepEqual(actual.subarray(0, at), Uint8Array.from(expected), `${path} preserved byte-for-byte`);
      } finally { vfs.close(fd); }
    }
    assert.equal(home.openHandles, 0);
    console.log(`${compiled ? 'Compiled' : 'Reference'}: ${output.trim()}`);
    if (archiveFile) {
      assert.ok(archiveStats && initialArchiveStats);
      const stats = /** @type {{opens:number,bytes:number,calls:number}} */ (Object.fromEntries(/** @type {const} */ (['opens', 'bytes', 'calls']).map(key =>
        [key, (archiveStats[key] ?? 0) - (initialArchiveStats[key] ?? 0)])));
      const passes = (entries.includes('tests/inventory-tests.lisp') ? 3 : 0) +
        (entries.includes('tests/payload-tests.lisp') ? 4 : 0) +
        (entries.includes('tests/extraction-tests.lisp') ? 4 : 0);
      if (entries.includes('tests/extraction-tests.lisp')) assert.ok(stats.opens >= passes, 'passes plus preflight probes');
      else assert.equal(stats.opens, passes, 'bounded forward passes');
      const realFixture=fixtureData.valid.at(-1);assert.ok(realFixture);
      assert.equal(stats.bytes, realFixture.size * passes, 'complete archive reads');
      console.log(`Archive inventory I/O: ${stats.bytes} bytes, ${stats.calls} reads, ${stats.opens} opens; run ${(performance.now() - started).toFixed(0)} ms`);
    }
    passed = true;
  } finally {
    const cleanupStarted = performance.now();
    await Promise.all(ports.map(port => port.terminate()));
    if (args.has('--measure')) console.log('ZIP_METRICS ' + JSON.stringify({
      evaluator: compiled ? 'compiled' : 'reference', node: process.version, passed,
      milliseconds: Math.round(performance.now() - started), baselineRSS, peakRSS,
      cleanupMilliseconds: Math.round(performance.now() - cleanupStarted),
      rssScope: 'whole Node harness including worker, fixtures and expected buffers; not codec-only heap',
      timeout, archive: archiveFile ?? null, member: member ?? null,
    }));
  }
}
