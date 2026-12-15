/** Host-attested fresh-tree policy; read-only query and empty host-file commits. */
import assert from 'node:assert/strict';
import { createRoot } from '../src/fs/root.js';
import { MemoryProvider } from '../src/fs/providers/memory.js';
import { HostProvider } from '../src/fs/providers/host.js';
import { EXTRACTION_SAFE_QUERY } from '../src/fs/extraction.js';
import { OPEN, STATUS } from '../src/fs/status.js';
import { typeLines } from './cog-transcripts.mjs';
import { check, group, report } from './paces-fixtures.mjs';

group('extraction storage');
/** @param {string} path canonical prospective root */
const packet = path => {
  const bytes = new TextEncoder().encode(path), buffer = new Uint8Array(bytes.length + 4);
  buffer.set(bytes, 4);
  return buffer;
};
await check('query is read-only, handle-aware, canonical and refuses nested/unknown mounts', async () => {
  const root = createRoot(), view = root.userView();
  const fd = await view.open('/home', OPEN.read);
  assert.ok(fd >= 0);
  const cases = /** @type {Array<[string, number]>} */ ([['/home/fresh', 1], ['/etc/fresh', 0], ['/tmp/fresh', 0]]);
  for (const [path, expected] of cases) {
    const buffer = packet(path);
    assert.equal(await view.control(fd, EXTRACTION_SAFE_QUERY, buffer), 1);
    assert.equal(buffer[0], expected);
  }
  for (const path of ['/home/../fresh', 'relative', '/home/a\0b']) {
    assert.equal(await view.control(fd, EXTRACTION_SAFE_QUERY, packet(path)), STATUS.invalid);
  }
  root.mount('/home/fresh/child', new MemoryProvider());
  const nested = packet('/home/fresh');
  assert.equal(await view.control(fd, EXTRACTION_SAFE_QUERY, nested), 1);
  assert.equal(nested[0], 0);
  await view.close(fd);
  class Unknown extends MemoryProvider { get safeExtraction() { return false; } }
  const unknown = createRoot({ home: new Unknown() }).userView();
  const handle = await unknown.open('/home', OPEN.read);
  const buffer = packet('/home/fresh');
  assert.equal(await unknown.control(handle, EXTRACTION_SAFE_QUERY, buffer), 1);
  assert.equal(buffer[0], 0);
  await unknown.close(handle);
});
await check('host empty create/truncate commit, while read-only opens do not write', async () => {
  const files = new Map([['old', Uint8Array.of(1, 2)]]);
  /** @type {import('../src/fs/providers/host.js').HostBridge} */
  const bridge = {
    safeExtraction: true,
    async stat(path) {
      if (!path) return { kind: 'dir' };
      if (!files.has(path)) throw new Error('no such file');
      return { kind: 'file' };
    },
    async list() { return []; },
    async read(path) { const bytes = files.get(path); if (!bytes) throw new Error('no such file'); return bytes.slice(); },
    async write(path, bytes) { files.set(path, bytes.slice()); },
    async mkdir() {}, async remove() {},
  };
  const provider = new HostProvider(bridge);
  assert.equal(provider.safeExtraction, true);
  assert.equal(new HostProvider({ ...bridge, safeExtraction: false }).safeExtraction, false);
  const created = await provider.open('/empty', OPEN.write | OPEN.create | OPEN.truncate);
  assert.ok(created >= 0);
  assert.equal(await provider.close(created), 0);
  assert.deepEqual(files.get('empty'), new Uint8Array(0));
  const truncated = await provider.open('/old', OPEN.write | OPEN.truncate);
  assert.equal(await provider.close(truncated), 0);
  assert.deepEqual(files.get('old'), new Uint8Array(0));
  const parent = await provider.open('/', OPEN.read);
  assert.equal(await provider.close(parent), 0);
  assert.equal(files.has(''), false);
});
for (const compiled of [false, true]) await check(`${compiled ? 'compiled' : 'reference'} policy procedure closes descriptors`, async () => {
  const output = await typeLines([
    '(list (filesystem-safe-extraction? "/home/new") (filesystem-safe-extraction? "/tmp/new") (filesystem-safe-extraction? "/etc/new"))',
  ], { compiled, lib: true });
  assert.ok(output.includes('(#t #t #f)'), output);
  assert.ok(!output.includes('error:'), output);
});
report();
