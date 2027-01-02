import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { temporaryDirectory } from './fixtures.mjs';
import { CacheAdmission, TEMPORARY_BYTES } from '../src/preview-cache-admission.mjs';
import { PreviewCacheStore } from '../src/preview-cache-store.mjs';
import { encodePng } from '../../src/os/png.js';
import { inflateSync } from 'node:zlib';
import { createPreviewPngCodec } from '../src/preview-cache-codec.mjs';
import { PreviewCacheRouting } from '../src/preview-cache-routing.mjs';
import { PreviewCacheManager } from '../src/preview-cache-manager.mjs';
import { PreviewCacheClient, cacheHomeProvider } from '../src/preview-cache-client.mjs';
import { HostProvider } from '../../src/fs/providers/host.js';
import { SEEK } from '../../src/fs/status.js';
import { diskBridge } from '../../src/node/disk.mjs';
import { Host, Memory } from '../../src/os/index.js';
import { createRoot } from '../../src/fs/root.js';
import { OPEN, STATUS } from '../../src/fs/status.js';
const require = createRequire(import.meta.url);
const { normalizeProject } = require('../src/project.js');
const { PreviewPanel } = require('../src/preview.js');

test('preview cache opt-in is explicit bounded project data', () => {
  const project = normalizeProject({ format: 1, previewCache: { directory: 'cache' } }, '/workspace');
  assert.deepEqual(project.previewCache, { directory: 'cache', maxBytes: 33554432 });
  assert.equal(normalizeProject({ format: 1 }, '/workspace').previewCache, undefined);
  assert.deepEqual(normalizeProject({ format: 1, previewCache: {
    directory: 'assets/generated', maxBytes: 1048576,
  } }, '/workspace').previewCache, { directory: 'assets/generated', maxBytes: 1048576 });
  for (const previewCache of [
    null, [], {}, { directory: '.' }, { directory: '../cache' }, { directory: '/cache' },
    { directory: 'cache\\x' }, { directory: 'cache//x' }, { directory: 'cache/./x' },
    { directory: 'cache.' }, { directory: 'cache ' }, { directory: 'CON' },
    { directory: 'x/NUL.png' }, { directory: 'COM1' }, { directory: 'LPT9.x' },
    { directory: 'x/\u0000' }, { directory: '\ud800' }, { directory: 'x'.repeat(65) },
    { directory: Array(9).fill('x').join('/') }, { directory: 'cache', extra: 1 },
    { directory: 'cache', maxBytes: 0 }, { directory: 'cache', maxBytes: 67108865 },
    { directory: 'cache', maxBytes: 1048576.5 }, { directory: 'cache', maxBytes: '1048576' },
  ]) assert.throws(() => normalizeProject({ format: 1, previewCache }, '/workspace'), /previewCache/);
});

test('preview cache configuration never creates its virtual source directory', async () => {
  const root = await temporaryDirectory('wdos-cache-config-');
  try {
    await fs.writeFile(join(root, 'sentinel'), 'unchanged');
    const p = normalizeProject({ format: 1, previewCache: { directory: 'cache' } }, root);
    assert.equal(p.previewCache.directory, 'cache');
    assert.deepEqual(await fs.readdir(root), ['sentinel']);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('temporary admission is shared, bound, and retained through cancellation/cleanup', async () => {
  const admission = new CacheAdmission(), a = admission.scope({}, 1), b = admission.scope({}, 1);
  const read = { operation: 'read', path: '/home/cache/a.png' };
  const write = { operation: 'write', path: '/tmp/noncache.png' };
  const first = admission.acquire(a, read), second = admission.acquire(b, write);
  assert.deepEqual(admission.snapshot(), { active: 2, pending: 0, reservedBytes: 2 * TEMPORARY_BYTES });
  assert.throws(() => admission.acquire(a, read), /full/);
  assert.throws(() => admission.check(first, b, read), /refused/);
  assert.throws(() => admission.check(first, a, write), /refused/);
  assert.throws(() => admission.check({}, a, read), /refused/);
  const finishIO = admission.hold(second, b, write);
  admission.revoke(b);
  assert.throws(() => admission.check(second, b, write), /refused/);
  admission.complete(second);
  assert.equal(admission.snapshot().active, 2);
  assert.throws(() => admission.acquire(a, read), /full/);
  finishIO();
  assert.equal(admission.snapshot().active, 1);
  assert.throws(() => finishIO(), /twice/);
  assert.equal(admission.snapshot().active, 1, 'unaccepted first result stays charged');
  admission.complete(first);
  assert.equal(admission.snapshot().reservedBytes, 0);
});

test('admission queues at most sixteen metadata descriptors and revokes queued requests', async () => {
  const admission = new CacheAdmission(), scope = admission.scope({}, 1);
  const d = { operation: 'read', path: '/home/source.png' };
  const first = admission.acquire(scope, d), second = admission.acquire(scope, d);
  const queued = Array.from({ length: 16 }, () => admission.enqueue(scope, d));
  await assert.rejects(admission.enqueue(scope, d), /queue full/);
  assert.throws(() => admission.enqueue(scope, { ...d, bytes: new Uint8Array(1) }), /metadata/);
  assert.throws(() => admission.enqueue(scope, { ...d, path: '/' + 'x'.repeat(1024) }), /metadata/);
  assert.equal(admission.snapshot().pending, 16);
  admission.complete(first);
  const granted = await queued[0];
  assert.equal(admission.snapshot().active, 2);
  const refused = queued.slice(1).map(p => assert.rejects(p, /revoked/));
  admission.revoke(scope); await Promise.all(refused);
  admission.complete(second); admission.complete(granted);
  assert.deepEqual(admission.snapshot(), { active: 0, pending: 0, reservedBytes: 0 });
});

const fixture = () => {
  const data = new Uint8ClampedArray(8 * 8 * 4);
  for (let i = 0; i < data.length; i++) data[i] = (i * 37 + 19) & 255;
  return encodePng({ width: 8, height: 8, data });
};
async function environment(options = {}) {
  const root = await temporaryDirectory('wdos-private-cache-');
  const source = join(root, 'source'), other = join(root, 'other');
  await fs.mkdir(source); await fs.mkdir(other);
  const store = new PreviewCacheStore(join(root, 'storage'), options);
  assert.equal(await store.init(), true);
  const settings = { directory: 'cache', maxBytes: 1048576 };
  const register = (sourceRoot = source, extra = {}) => store.register({
    sourceRoot, configuration: settings, trusted: true, mode: 'development', generation: 1, ...extra,
  });
  const a = await register(), b = await register(other);
  return { root, source, other, store, a, b, settings, register };
}
function reservation(store, context, name, operation = 'write', directory = 'cache') {
  return store.admission.acquire(store.scope(context), { operation, path: '/home/' + directory + '/' + name });
}
async function put(store, context, name, bytes = fixture(), directory = 'cache') {
  const token = reservation(store, context, name, 'write', directory);
  let upload;
  try {
    upload = await store.begin(context, name, bytes.length, token);
    for (let at = 0; at < bytes.length; at += 65536) await store.append(upload, bytes.subarray(at, at + 65536));
    return await store.commit(upload);
  } finally {
    if (upload) await store.abort(upload);
    store.admission.complete(token);
  }
}
async function get(store, context, name, directory = 'cache') {
  const token = reservation(store, context, name, 'read', directory);
  try { return await store.read(context, name, token); }
  finally { store.admission.complete(token); }
}
async function cleanup(e) {
  await e.store.close(); await fs.rm(e.root, { recursive: true, force: true });
}

test('private cache persists across store instances with no source writes or recopy', async () => {
  const e = await environment();
  let later;
  try {
    const bytes = fixture();
    await fs.writeFile(join(e.source, 'sentinel'), 'unchanged');
    assert.equal(await get(e.store, e.a, 'same.png'), null);
    assert.equal(await put(e.store, e.a, 'same.png', bytes), bytes.length);
    assert.deepEqual(await get(e.store, e.a, 'same.png'), bytes);
    assert.equal(await get(e.store, e.b, 'same.png'), null);
    assert.deepEqual(await fs.readdir(e.source), ['sentinel']);
    assert.equal(e.store.status(e.a).commits, 1);
    assert.equal(e.store.status(e.a).privateHits, 1);
    await e.store.close();
    later = new PreviewCacheStore(join(e.root, 'storage'));
    assert.equal(await later.init(), true);
    const ctx = await later.register({ sourceRoot: e.source, configuration: e.settings,
      trusted: true, mode: 'development', generation: 1 });
    assert.deepEqual(await get(later, ctx, 'same.png'), bytes);
    assert.equal(later.status(ctx).privateHits, 1);
    assert.equal(later.status(ctx).commits, 0);
    assert.equal(await fs.readFile(join(e.source, 'sentinel'), 'utf8'), 'unchanged');
  } finally {
    if (later) await later.close();
    await cleanup(e);
  }
});

test('private-first reads preserve source seeds, reject unadmitted writes and recover corrupt overlays', async () => {
  const e = await environment();
  try {
    await fs.mkdir(join(e.source, 'cache'));
    const seed = fixture();
    await fs.writeFile(join(e.source, 'cache/seed.png'), seed);
    assert.deepEqual(await get(e.store, e.a, 'seed.png'), seed);
    assert.equal(e.store.status(e.a).sourceHits, 1);
    await assert.rejects(e.store.begin(e.a, 'seed.png', seed.length, {}), /lease refused/);
    const overlay = fixture(); overlay[overlay.length - 1] ^= 1;
    await assert.rejects(put(e.store, e.a, 'seed.png', overlay));
    assert.deepEqual(await get(e.store, e.a, 'seed.png'), seed);
    await put(e.store, e.a, 'seed.png', seed);
    const namespaces = (await fs.readdir(e.store.root)).filter(n => n !== 'owner.json');
    const ns = [];
    for (const n of namespaces) {
      const data = JSON.parse(await fs.readFile(join(e.store.root, n, 'index.json')));
      if (data.source === e.source) ns.push(n);
    }
    await fs.writeFile(join(e.store.root, ns[0], Buffer.from('seed.png').toString('base64url') + '.png'), new Uint8Array([1]));
    assert.deepEqual(await get(e.store, e.a, 'seed.png'), seed);
    await e.store.clear(e.a);
    assert.deepEqual(await get(e.store, e.a, 'seed.png'), seed);
    assert.deepEqual(new Uint8Array(await fs.readFile(join(e.source, 'cache/seed.png'))), seed);
  } finally { await cleanup(e); }
});

test('project/workspace LRU counts pending entries and preserves active replacement data', async () => {
  const e = await environment({ limits: { projectEntries: 2, entries: 3 } });
  try {
    await put(e.store, e.a, 'first.png'); await put(e.store, e.a, 'second.png');
    await get(e.store, e.a, 'first.png');
    await put(e.store, e.a, 'third.png');
    assert.equal(await get(e.store, e.a, 'second.png'), null);
    assert.ok(await get(e.store, e.a, 'first.png'));
    await put(e.store, e.b, 'one.png'); await put(e.store, e.b, 'two.png');
    assert.equal(e.store.usage().entries, 3);
    assert.ok(e.store.status(e.a).evictions >= 1);
    assert.ok(e.store.status(e.b).evictions >= 1);
    const token = reservation(e.store, e.b, 'one.png');
    const bytes = fixture(), before = e.store.usage().bytes;
    const upload = await e.store.begin(e.b, 'one.png', bytes.length, token);
    assert.equal(e.store.usage().bytes, before + bytes.length);
    await e.store.clear(e.b);
    assert.equal(e.store.status(e.b).enabled, true, 'clear keeps the panel lease/profile');
    assert.equal(e.store.usage().entries, 1);
    await assert.rejects(e.store.commit(upload), /revoked/);
    e.store.admission.complete(token);
    assert.ok(await get(e.store, e.a, 'first.png'));
  } finally { await cleanup(e); }
});

test('clear before queued commitment discards old work and preserves other project/live bytes', async () => {
  const e = await environment();
  try {
    const bytes = fixture();
    await put(e.store, e.a, 'ready.png', bytes); await put(e.store, e.b, 'other.png', bytes);
    const held = await get(e.store, e.a, 'ready.png');
    const token = reservation(e.store, e.a, 'pending.png');
    const upload = await e.store.begin(e.a, 'pending.png', bytes.length, token);
    await e.store.append(upload, bytes);
    const clearing = e.store.clear(e.a);
    const failed = assert.rejects(e.store.commit(upload), /revoked/);
    await clearing; await failed; e.store.admission.complete(token);
    assert.equal(await get(e.store, e.a, 'pending.png'), null);
    assert.deepEqual(held, bytes);
    assert.deepEqual(await get(e.store, e.b, 'other.png'), bytes);
    assert.equal(e.store.status(e.a).commits, 1, 'clear does not reset counters');
  } finally { await cleanup(e); }
});

test('partial/invalid PNGs never replace a valid entry and bounded parts are enforced', async () => {
  const e = await environment();
  try {
    const bytes = fixture(); await put(e.store, e.a, 'old.png', bytes);
    const token = reservation(e.store, e.a, 'old.png');
    const upload = await e.store.begin(e.a, 'old.png', bytes.length, token);
    await assert.rejects(e.store.append(upload, new Uint8Array(65537)), /chunk limit/);
    await e.store.append(upload, bytes.subarray(0, 20));
    await assert.rejects(e.store.commit(upload), /Partial/);
    e.store.admission.complete(token);
    assert.deepEqual(await get(e.store, e.a, 'old.png'), bytes);
    assert.equal(e.store.admission.snapshot().active, 0);
    for (const name of ['../escape.png', '/absolute.png', 'x/a.png', 'CON.png', 'a.js']) {
      const token = e.store.admission.acquire(e.store.scope(e.a), { operation: 'write', path: '/home/cache/probe.png' });
      await assert.rejects(e.store.begin(e.a, name, 1, token), /PNG name/);
      e.store.admission.complete(token);
    }
  } finally { await cleanup(e); }
});

test('unavailable/conflicting storage keeps the selected codec profile, not cache authority', async () => {
  const e = await environment();
  const conflict = new PreviewCacheStore(join(e.root, 'storage'));
  try {
    assert.equal(await conflict.init(), false);
    const ctx = await conflict.register({ sourceRoot: e.source, configuration: e.settings,
      trusted: true, mode: 'development', generation: 1 });
    assert.equal(conflict.profile(ctx), true);
    assert.equal(conflict.status(ctx).reason, 'ownership-conflict');
    assert.equal(conflict.status(ctx).maxBytes, null);
    const token = conflict.admission.acquire(conflict.scope(ctx), { operation: 'read', path: '/tmp/a.png' });
    conflict.admission.complete(token);
    for (const [extra, reason] of [
      [{ configuration: undefined }, 'not-configured'],
      [{ trusted: false }, 'untrusted-workspace'],
      [{ mode: 'production' }, 'unsupported-mode'],
    ]) {
      const ctx = await e.register(e.source, extra);
      assert.equal(e.store.profile(ctx), false); assert.equal(e.store.status(ctx).reason, reason);
    }
    e.store.revoke(e.a);
    assert.equal(e.store.status(e.a).reason, 'lease-revoked');
    assert.equal(e.store.profile(e.a), true);
  } finally { await conflict.close(); await cleanup(e); }
});

test('configuration revocation preserves old VM profile and charges retained namespaces', async () => {
  const e = await environment();
  try {
    await put(e.store, e.a, 'retained.png');
    const bytes = e.store.usage().bytes;
    const fresh = await e.register(e.source, { configuration: { directory: 'generated', maxBytes: 1048576 } });
    assert.equal(e.store.status(e.a).reason, 'lease-revoked');
    assert.equal(e.store.profile(e.a), true);
    assert.equal(e.store.usage().bytes, bytes);
    await put(e.store, fresh, 'new.png', fixture(), 'generated');
    assert.ok(e.store.usage().bytes > bytes);
  } finally { await cleanup(e); }
});

test('opaque upload receipts cannot be forged or modified to select native files', async () => {
  const e = await environment();
  try {
    const sentinel = join(e.root, 'not-owned');
    await fs.writeFile(sentinel, 'preserve');
    await assert.rejects(e.store.abort({ file: sentinel }), /receipt/);
    const bytes = fixture(), token = reservation(e.store, e.a, 'opaque.png');
    const receipt = await e.store.begin(e.a, 'opaque.png', bytes.length, token);
    assert.deepEqual(Object.keys(receipt), []);
    assert.equal(Object.isFrozen(receipt), true);
    await e.store.append(receipt, bytes);
    await e.store.commit(receipt); await e.store.abort(receipt);
    e.store.admission.complete(token);
    assert.equal(await fs.readFile(sentinel, 'utf8'), 'preserve');
  } finally { await cleanup(e); }
});

test('remove invalidates only older same-key writes and source seeds reappear', async () => {
  const e = await environment();
  try {
    const bytes = fixture();
    await fs.mkdir(join(e.source, 'cache'));
    await fs.writeFile(join(e.source, 'cache/remove.png'), bytes);
    await put(e.store, e.a, 'remove.png');
    const token = reservation(e.store, e.a, 'remove.png');
    const receipt = await e.store.begin(e.a, 'remove.png', bytes.length, token);
    await e.store.append(receipt, bytes);
    await e.store.remove(e.a, 'remove.png');
    await assert.rejects(e.store.commit(receipt), /revoked/);
    e.store.admission.complete(token);
    assert.deepEqual(await get(e.store, e.a, 'remove.png'), bytes);
    assert.equal(e.store.status(e.a).sourceHits, 1);
    await e.store.remove(e.a, 'absent.png');
    await put(e.store, e.a, 'remove.png');
    assert.deepEqual(await get(e.store, e.a, 'remove.png'), bytes);
  } finally { await cleanup(e); }
});

test('metadata probes use actual sizes without hit counts and merge case-sensitive names', async () => {
  const e = await environment();
  try {
    const bytes = fixture();
    await fs.mkdir(join(e.source, 'cache'));
    await fs.writeFile(join(e.source, 'cache/A.png'), bytes);
    await fs.writeFile(join(e.source, 'cache/a.png'), bytes);
    await put(e.store, e.a, 'a.png');
    assert.deepEqual(await e.store.stat(e.a, 'A.png'), { kind: 'file', size: bytes.length, readonly: true });
    assert.deepEqual(await e.store.stat(e.a, 'a.png'), { kind: 'file', size: bytes.length, readonly: false });
    assert.equal(await e.store.stat(e.a, 'absent.png'), null);
    assert.deepEqual(await e.store.list(e.a), [
      { name: 'A.png', kind: 'file' }, { name: 'a.png', kind: 'file' },
    ]);
    assert.equal(e.store.status(e.a).privateHits, 0);
    assert.equal(e.store.status(e.a).sourceHits, 0);
    assert.equal(e.store.status(e.a).misses, 0);
  } finally { await cleanup(e); }
});

test('portable preview codec compresses generated full-size terrain before bounded transfer', async () => {
  const metrics = {}, codec = createPreviewPngCodec(metrics);
  const width = 512, height = 2048, data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = (y * width + x) * 4;
    data.set([x & 255, y & 255, (x >> 5) * 17, [0, 1, 127, 255][y & 3]], at);
  }
  const encoded = codec.encode({ width, height, data });
  assert.ok(encoded.length < 4 * 1024 * 1024);
  const decoded = await codec.decode(encoded);
  assert.deepEqual(decoded, { width, height, data });
  // Independent platform inflater verifies the fixed-Huffman output, including
  // overlapping matches; this is not an encode/decode test of one algorithm.
  const size = new DataView(encoded.buffer, encoded.byteOffset).getUint32(33);
  const raw = inflateSync(encoded.subarray(41, 41 + size));
  for (let y = 0; y < height; y++) {
    assert.equal(raw[y * (width * 4 + 1)], 0);
    assert.deepEqual(new Uint8ClampedArray(raw.subarray(y * (width * 4 + 1) + 1,
      (y + 1) * (width * 4 + 1))), data.subarray(y * width * 4, (y + 1) * width * 4));
  }
  assert.equal(metrics.outputBackingBytes, 4 * 1024 * 1024);
  assert.ok(metrics.encoderExplicitBackingBytes < 9 * 1024 * 1024);
  assert.equal(metrics.nativeCompressionAllocations, 0);
});

test('portable codec rejects oversized input before decoding and preserves ordinary codec limits', async () => {
  const codec = createPreviewPngCodec();
  await assert.rejects(codec.decode(new Uint8Array(4 * 1024 * 1024 + 1)), /4 MiB/);
  assert.throws(() => codec.encode({ width: 4097, height: 1, data: new Uint8ClampedArray(4) }));
  assert.throws(() => codec.encode({ width: 2, height: 2, data: new Uint8Array(16) }));
  const ordinary = encodePng({ width: 512, height: 2048, data: new Uint8ClampedArray(512 * 2048 * 4) });
  assert.ok(ordinary.length > 4 * 1024 * 1024);
  await assert.rejects(codec.decode(ordinary), /4 MiB/);
  await assert.rejects(codec.decode(fixture(), () => false), /cancelled/);
});

test('recovery reconciles actual bytes, orphan stages and unindexed entries before new leases', async () => {
  const e = await environment();
  let later;
  try {
    const bytes = fixture();
    await put(e.store, e.a, 'existing.png');
    const namespaces = (await fs.readdir(e.store.root)).filter(n => n !== 'owner.json');
    let directory;
    for (const name of namespaces) {
      const candidate = join(e.store.root, name);
      const record = JSON.parse(await fs.readFile(join(candidate, 'index.json'), 'utf8'));
      if (record.source !== e.source) continue;
      record.entries[0].size = 1;
      record.entries.push({ name: 'missing.png', size: 1, used: 0 });
      await fs.writeFile(join(candidate, 'index.json'), JSON.stringify(record));
      directory = candidate;
    }
    const native = name => join(directory, Buffer.from(name).toString('base64url') + '.png');
    await fs.writeFile(native('unindexed.png'), bytes);
    await fs.writeFile(native('invalid.png'), new Uint8Array([1, 2, 3]));
    const orphan = '.stage-12345678-1234-1234-1234-123456789abc';
    await fs.writeFile(join(directory, orphan), bytes);
    await e.store.close();
    later = new PreviewCacheStore(join(e.root, 'storage'));
    assert.equal(await later.init(), true);
    const ctx = await later.register({ sourceRoot: e.source, configuration: e.settings,
      trusted: true, mode: 'development', generation: 2 });
    assert.equal(later.status(ctx).bytes, bytes.length * 2);
    assert.deepEqual(await get(later, ctx, 'existing.png'), bytes);
    assert.deepEqual(await get(later, ctx, 'unindexed.png'), bytes);
    assert.equal(await get(later, ctx, 'missing.png'), null);
    await assert.rejects(fs.stat(native('invalid.png')), { code: 'ENOENT' });
    await assert.rejects(fs.stat(join(directory, orphan)), { code: 'ENOENT' });
  } finally {
    if (later) await later.close();
    await cleanup(e);
  }
});

test('orphan recovery rejects symlinks, unknown files and excess scans without source mutation', async () => {
  for (const kind of ['symlink', 'unknown', 'scan']) {
    const e = await environment();
    let later;
    try {
      await put(e.store, e.a, 'valid.png');
      const name = (await fs.readdir(e.store.root)).find(n => n !== 'owner.json');
      if (kind === 'symlink') await fs.symlink(e.source, join(e.store.root, name, 'link'));
      else if (kind === 'unknown') await fs.writeFile(join(e.store.root, name, 'foreign.bin'), 'unowned');
      await e.store.close();
      later = new PreviewCacheStore(join(e.root, 'storage'),
        kind === 'scan' ? { limits: { scanEntries: 1 } } : {});
      assert.equal(await later.init(), false);
      const ctx = await later.register({ sourceRoot: e.source, configuration: e.settings,
        trusted: true, mode: 'development', generation: 2 });
      assert.equal(later.status(ctx).reason, 'recovery-failed');
      assert.equal(later.profile(ctx), true);
      assert.deepEqual(await fs.readdir(e.source), []);
    } finally {
      if (later) await later.close();
      await cleanup(e);
    }
  }
});

test('dead local ownership can be disproved but live or unknown ownership cannot be reclaimed', async () => {
  for (const [owner, expected] of [
    [{ pid: 2147483647, token: 'dead-test-owner' }, true],
    [{ pid: process.pid, token: 'live-test-owner' }, false],
    [{ pid: 'unknown', token: 'unknown-test-owner' }, false],
  ]) {
    const root = await temporaryDirectory('wdos-cache-ownership-');
    const store = new PreviewCacheStore(root);
    try {
      await fs.mkdir(store.root);
      await fs.writeFile(join(store.root, 'owner.json'), JSON.stringify(owner));
      assert.equal(await store.init(), expected);
      if (!expected) {
        assert.equal(store.reason, 'ownership-conflict');
        assert.deepEqual(JSON.parse(await fs.readFile(join(store.root, 'owner.json'), 'utf8')), owner);
      }
    } finally {
      await store.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  }
});

test('admission and broker metadata waits use one shared sixteen-descriptor bound', async () => {
  const admission = new CacheAdmission(), scope = admission.scope({}, 1);
  const descriptor = { operation: 'read', path: '/cache/test.png' };
  const one = admission.acquire(scope, descriptor), two = admission.acquire(scope, descriptor);
  const release = Array.from({ length: 8 }, () => admission.reserveDescriptor(scope, descriptor));
  const waiting = Array.from({ length: 8 }, () => admission.enqueue(scope, descriptor));
  assert.equal(admission.snapshot().pending, 16);
  await assert.rejects(admission.enqueue(scope, descriptor), /queue full/);
  assert.throws(() => admission.reserveDescriptor(scope, descriptor), /queue full/);
  const cancelled = waiting.map(p => assert.rejects(p, /revoked/));
  admission.revoke(scope); await Promise.all(cancelled);
  for (const done of release) done();
  admission.complete(one); admission.complete(two);
  assert.equal(admission.snapshot().pending, 0);
});

test('replacement admission charges old and new bytes and preserves protected originals on refusal', async () => {
  const e = await environment();
  try {
    const width = 128, height = 1365;
    const bytes = encodePng({ width, height, data: new Uint8ClampedArray(width * height * 4) });
    await put(e.store, e.a, 'protected.png', bytes);
    assert.ok(bytes.length < e.settings.maxBytes && bytes.length * 2 > e.settings.maxBytes);
    await assert.rejects(put(e.store, e.a, 'protected.png', bytes), /quota exhausted/);
    assert.deepEqual(await get(e.store, e.a, 'protected.png'), bytes);
    assert.equal(e.store.status(e.a).enabled, true);
    assert.equal(e.store.status(e.a).commits, 1);
    assert.equal(e.store.admission.snapshot().active, 0);
    assert.equal(e.store.usage().bytes, bytes.length);
  } finally { await cleanup(e); }
});

test('completed LRU eviction is not rolled back by later PNG validation failure', async () => {
  const e = await environment({ limits: { projectEntries: 1 } });
  try {
    await put(e.store, e.a, 'old.png');
    await assert.rejects(put(e.store, e.a, 'invalid.png', new Uint8Array([1])));
    assert.equal(await get(e.store, e.a, 'old.png'), null);
    assert.equal(e.store.status(e.a).evictions, 1);
    assert.equal(e.store.usage().entries, 0);
    assert.equal(e.store.status(e.a).enabled, true);
  } finally { await cleanup(e); }
});

test('settled cleanup refusal retains admission until an explicit owned cleanup retry', async () => {
  const e = await environment();
  try {
    const bytes = fixture(), token = reservation(e.store, e.a, 'cleanup.png');
    const receipt = await e.store.begin(e.a, 'cleanup.png', bytes.length, token);
    let stage;
    for (const namespace of (await fs.readdir(e.store.root)).filter(n => n !== 'owner.json')) {
      const directory = join(e.store.root, namespace);
      for (const name of await fs.readdir(directory))
        if (name.startsWith('.stage-')) stage = join(directory, name);
    }
    await fs.unlink(stage); await fs.mkdir(stage);
    await assert.rejects(e.store.abort(receipt), { code: 'EISDIR' });
    e.store.admission.complete(token);
    assert.equal(e.store.admission.snapshot().active, 1);
    assert.equal(e.store.status(e.a).reason, 'recovery-failed');
    assert.ok(e.store.usage().bytes >= bytes.length);
    await fs.rmdir(stage);
    await e.store.abort(receipt);
    assert.equal(e.store.admission.snapshot().active, 0);
    assert.equal(e.store.usage().bytes, 0);
  } finally { await cleanup(e); }
});

test('source symlinks and oversized source seeds refuse without gaining write authority', async () => {
  const e = await environment();
  try {
    await fs.mkdir(join(e.source, 'cache'));
    await fs.writeFile(join(e.other, 'outside.png'), fixture());
    await fs.symlink(join(e.other, 'outside.png'), join(e.source, 'cache/link.png'));
    await assert.rejects(get(e.store, e.a, 'link.png'));
    await fs.writeFile(join(e.source, 'cache/oversized.png'), new Uint8Array(4 * 1024 * 1024 + 1));
    assert.equal(await get(e.store, e.a, 'oversized.png'), null);
    assert.deepEqual(await e.store.list(e.a), [{ name: 'oversized.png', kind: 'file' }]);
    assert.equal(e.store.status(e.a).enabled, true);
    assert.deepEqual(new Uint8Array(await fs.readFile(join(e.other, 'outside.png'))), fixture());
  } finally { await cleanup(e); }
});

test('virtual routing supplies missing ancestors without creating source directories', async () => {
  const e = await environment();
  try {
    const configuration = { directory: 'assets/generated', maxBytes: 1048576 };
    const context = await e.register(e.source, { configuration });
    const routing = new PreviewCacheRouting({ store: e.store, context, configuration,
      sourceBridge: diskBridge(e.source) });
    assert.deepEqual(await routing.stat('assets'), { kind: 'dir', size: 0, readonly: true });
    assert.deepEqual(await routing.stat('assets/generated'), { kind: 'dir', size: 0, readonly: false });
    assert.deepEqual(await routing.list(''), [{ name: 'assets', kind: 'dir' }]);
    assert.deepEqual(await routing.list('assets'), [{ name: 'generated', kind: 'dir' }]);
    assert.deepEqual(await routing.list('assets/generated'), []);
    await routing.mkdir('assets/generated'); await routing.mkdir('assets/generated');
    await assert.rejects(routing.mkdir('assets'), /read-only/);
    await assert.rejects(routing.mkdir('outside'), /read-only/);
    assert.deepEqual(await fs.readdir(e.source), []);
    assert.equal(routing.writeEligible('assets/generated/new.png'), true);
    for (const path of ['assets/generated', 'assets/generated/a/b.png', 'assets/generated/../a.png',
      'assets/generated/CON.png', '/assets/generated/a.png', 'assets\\generated\\a.png', 'else/a.png'])
      assert.equal(routing.writeEligible(path), false);
  } finally { await cleanup(e); }
});

test('routing confines private changes and preserves seed readonly metadata for write eligibility', async () => {
  const e = await environment();
  try {
    const bytes = fixture();
    await fs.mkdir(join(e.source, 'cache'));
    await fs.mkdir(join(e.source, 'other'));
    await fs.writeFile(join(e.source, 'cache/seed.png'), bytes);
    await fs.writeFile(join(e.source, 'other/read.txt'), 'source text');
    const routing = new PreviewCacheRouting({ store: e.store, context: e.a,
      configuration: e.settings, sourceBridge: diskBridge(e.source) });
    assert.equal((await routing.stat('cache/seed.png')).readonly, true);
    assert.equal(routing.writeEligible('cache/seed.png'), true);
    await put(e.store, e.a, 'seed.png');
    assert.equal((await routing.stat('cache/seed.png')).readonly, false);
    const token = reservation(e.store, e.a, 'seed.png', 'read');
    try { assert.deepEqual(await routing.read('cache/seed.png', token), bytes); }
    finally { e.store.admission.complete(token); }
    assert.equal(new TextDecoder().decode(await routing.read('other/read.txt')), 'source text');
    await routing.remove('cache/seed.png'); await routing.remove('cache/missing.png');
    assert.equal((await routing.stat('cache/seed.png')).readonly, true);
    await assert.rejects(routing.remove('other/read.txt'), /read-only/);
    await assert.rejects(routing.remove('cache'), /read-only/);
    await assert.rejects(routing.read('cache/nested/a.png'), /canonical/);
    assert.deepEqual(new Uint8Array(await fs.readFile(join(e.source, 'cache/seed.png'))), bytes);
  } finally { await cleanup(e); }
});

test('clear discards older work but permits a newly accepted post-epoch write', async () => {
  const e = await environment();
  try {
    await put(e.store, e.a, 'old.png');
    const bytes = fixture(), token = reservation(e.store, e.a, 'new.png');
    const clearing = e.store.clear(e.a);
    const beginning = e.store.begin(e.a, 'new.png', bytes.length, token);
    await clearing;
    const receipt = await beginning;
    await e.store.append(receipt, bytes); await e.store.commit(receipt);
    e.store.admission.complete(token);
    assert.equal(await get(e.store, e.a, 'old.png'), null);
    assert.deepEqual(await get(e.store, e.a, 'new.png'), bytes);
  } finally { await cleanup(e); }
});

test('namespace cap counts active empties and reclaims only empty unused owned namespaces', async () => {
  const e = await environment({ limits: { namespaces: 2 } });
  try {
    const third = join(e.root, 'third');
    await fs.mkdir(third);
    const denied = await e.register(third);
    assert.equal(e.store.status(denied).enabled, false);
    assert.equal(e.store.profile(denied), true);
    await e.store.clear(e.a); e.store.revoke(e.a);
    const fresh = await e.register(third);
    assert.equal(e.store.status(fresh).enabled, true);
    assert.equal((await fs.readdir(e.store.root)).filter(n => n !== 'owner.json').length, 2);
    assert.equal(e.store.status(e.b).enabled, true);
    await put(e.store, fresh, 'fresh.png');
  } finally { await cleanup(e); }
});

const hostPacket = (op, target, path) => {
  const text = new TextEncoder().encode(path), packet = new Uint8Array(12 + text.length);
  const view = new DataView(packet.buffer);
  view.setUint32(0, target, true); view.setUint32(4, op, true); packet.set(text, 12);
  return packet;
};
const hostCall = (host, packet) => {
  host.memory.writeBytes(256, packet);
  return host.syscall(31, 12, 256, packet.length);
};
async function settleCall(host, packet) {
  for (let i = 0; i < 2000; i++) {
    const status = hostCall(host, packet);
    if (status !== STATUS.pending) return status;
    await new Promise(resolve => setImmediate(resolve));
  }
  throw new Error('bounded Host call did not settle');
}

// #3 and #51: a cache lease and the guest's requested count must both reach
// bitmap admission. Legacy request 12 still defaults to 64 on a larger Host.
for (const cached of [true, false]) {
  test(`PNG quota crossover: ${cached ? 'with' : 'without'} preview cache admission`, async () => {
    const vfs = createRoot(), path = '/tmp/quota.png';
    const plane = { width: 1, height: 1, data: new Uint8ClampedArray([1, 2, 3, 255]) };
    const bytes = encodePng(plane);
    const fd = await vfs.open(path, OPEN.write | OPEN.create | OPEN.truncate);
    assert.ok(fd >= 0);
    try { assert.equal(await vfs.write(fd, bytes), bytes.length); }
    finally { assert.equal(await vfs.close(fd), 0); }
    const host = new Host({ memory: new Memory(), terminal: { print() {}, clear() {} }, vfs, maxBitmapEntries: 96 });
    const store = host._graphics.bitmaps;
    host.bitmapFiles.codec = createPreviewPngCodec();
    const leases = [];
    if (cached) host.bitmapFiles.policy = {
      encodedLimit: 4 * 1024 * 1024,
      async acquire(op, file) {
        assert.equal(op, 207); assert.equal(file, path);
        const lease = { finishes: 0 };
        leases.push(lease);
        return { live: () => lease.finishes === 0, finish: () => { lease.finishes++; } };
      },
    };
    const legacy = hostPacket(207, 1, path);
    async function load(limit) {
      const packet = new Uint8Array(legacy.length + 4);
      new DataView(packet.buffer).setUint32(0, limit, true);
      packet.set(legacy, 4);
      for (let i = 0; i < 2000; i++) {
        host.memory.writeBytes(256, packet);
        const status = host.syscall(31, 15, 256, packet.length);
        await new Promise(resolve => setImmediate(resolve));
        if (status !== STATUS.pending) return status;
      }
      assert.fail('quota-aware PNG call did not settle');
    }
    const add = () => ({ ...plane, data: plane.data.slice() });
    try {
      for (let i = 0; i < 64; i++) store.add(add());
      assert.equal(await settleCall(host, legacy), STATUS.invalid);
      assert.equal(await load(96), legacy.length + 4, '65th PNG should succeed with 96 requested');
      const reply = new DataView(host.memory.readBytes(256, 16).slice().buffer);
      assert.equal(reply.getUint32(0, true), 96);
      assert.deepEqual(store.get(reply.getUint32(12, true)), plane);
      assert.equal(store.entries.size, 65);
      assert.equal(await load(64), STATUS.invalid);
      assert.equal(await load(0), STATUS.invalid);
      for (let i = 65; i < 96; i++) store.add(add(), 96);
      assert.equal(await load(256), STATUS.invalid, 'the Host ceiling wins');
      assert.equal(store.entries.size, 96);
      assert.equal(store.bytes, 96 * 4);
      assert.equal(store.reservedEntries, 0); assert.equal(store.reservedBytes, 0);
      assert.equal(host.bitmapFiles.decodes, 1);
      assert.equal(leases.length, cached ? 4 : 0);
      for (const lease of leases) assert.equal(lease.finishes, 1);
    } finally { host.closeFiles(); }
    assert.equal(store.bytes, 0);
  });
}

test('actual Hosts refuse a third opted-in PNG before bitmap snapshot or codec allocation', async () => {
  const admission = new CacheAdmission();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let snapshots = 0, encodes = 0;
  const hosts = Array.from({ length: 3 }, () => new Host({
    memory: new Memory(), terminal: { print() {}, clear() {} }, vfs: createRoot(),
  }));
  const packets = hosts.map((host, index) => {
    const source = host._graphics.bitmaps.add({ width: 8, height: 8, data: new Uint8ClampedArray(256) });
    const get = host._graphics.bitmaps.get.bind(host._graphics.bitmaps);
    host._graphics.bitmaps.get = id => { snapshots++; return get(id); };
    const scope = admission.scope(host, 1);
    host.bitmapFiles.policy = {
      encodedLimit: 4 * 1024 * 1024,
      async acquire(op, path) {
        const token = admission.acquire(scope, { operation: op === 207 ? 'read' : 'write', path });
        return { live: () => true, finish: () => admission.complete(token) };
      },
    };
    host.bitmapFiles.codec = { ...createPreviewPngCodec(),
      async encode(plane) { encodes++; await gate; return createPreviewPngCodec().encode(plane); },
    };
    return hostPacket(208, source, '/tmp/host-' + index + '.png');
  });
  try {
    assert.equal(hostCall(hosts[0], packets[0]), STATUS.pending);
    assert.equal(hostCall(hosts[1], packets[1]), STATUS.pending);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(await settleCall(hosts[2], packets[2]), STATUS.invalid);
    assert.equal(snapshots, 2);
    assert.equal(encodes, 2);
    assert.equal(admission.snapshot().active, 2);
    hosts[0].cancelBitmapFiles();
    assert.equal(admission.snapshot().active, 2, 'issued encoding remains charged on cancel');
    release();
    assert.equal(await settleCall(hosts[1], packets[1]), packets[1].length);
    for (let i = 0; i < 100 && admission.snapshot().active; i++)
      await new Promise(resolve => setImmediate(resolve));
    assert.equal(admission.snapshot().active, 0);
  } finally { release(); for (const host of hosts) host.closeFiles(); }
});

test('opted-in actual Host caps noncache PNG buffering before validation; ordinary limit is unchanged', async () => {
  const vfs = createRoot();
  const bytes = encodePng({ width: 512, height: 2048, data: new Uint8ClampedArray(512 * 2048 * 4) });
  const fd = await vfs.open('/tmp/oversized.png', OPEN.write | OPEN.create | OPEN.truncate);
  await vfs.write(fd, bytes); await vfs.close(fd);
  let buffered = 0;
  const read = vfs.read.bind(vfs);
  vfs.read = async (fd, target) => { const count = await read(fd, target); buffered += Math.max(0, count); return count; };
  const host = new Host({ memory: new Memory(), terminal: { print() {}, clear() {} }, vfs });
  let finishes = 0;
  host.bitmapFiles.policy = { encodedLimit: 4 * 1024 * 1024,
    async acquire() { return { live: () => true, finish: () => { finishes++; } }; } };
  host.bitmapFiles.codec = createPreviewPngCodec();
  const packet = hostPacket(207, 1, '/tmp/oversized.png');
  try {
    assert.equal(await settleCall(host, packet), STATUS.invalid);
    assert.ok(buffered <= 4 * 1024 * 1024 + 1);
    assert.equal(host.bitmapFiles.decodes, 0);
    assert.equal(finishes, 1);
    const ordinary = new Host({ memory: new Memory(), terminal: { print() {}, clear() {} }, vfs });
    try { assert.equal(await settleCall(ordinary, packet), packet.length); }
    finally { ordinary.closeFiles(); }
  } finally { host.closeFiles(); }
});

test('shared manager binds chunked persistence to owner/generation/nonce without source authority', async () => {
  const root = await temporaryDirectory('wdos-cache-manager-');
  const source = join(root, 'source'); await fs.mkdir(source);
  const manager = new PreviewCacheManager(join(root, 'storage')), a = {}, b = {};
  const settings = { sourceRoot: source, configuration: { directory: 'cache' }, mode: 'development', trusted: true };
  const exchange = async (owner, generation, lease, action, body = {}) => {
    const reply = await manager.request(owner, generation, { action, token: lease.token, ack: lease.ack, ...body });
    lease.ack = reply.ack; return reply.result;
  };
  try {
    await manager.start(a, settings, 1); await manager.start(b, settings, 1);
    const bytes = fixture();
    const write = await manager.request(a, 1, { action: 'acquire', operation: 'write', path: '/home/cache/saved.png' });
    await assert.rejects(manager.request(b, 1, { action: 'stage', token: write.token, ack: write.ack, size: bytes.length }), /lease/);
    await exchange(a, 1, write, 'stage', { size: bytes.length });
    const stale = { ...write };
    await exchange(a, 1, write, 'append', { offset: 0, bytes });
    await assert.rejects(manager.request(a, 1, { action: 'publish', token: stale.token, ack: stale.ack }), /acknowledgement/);
    await exchange(a, 1, write, 'publish');
    await exchange(a, 1, write, 'finish');
    assert.equal(manager.status(a, 1).commits, 1);
    const read = await manager.request(b, 1, { action: 'acquire', operation: 'read', path: '/home/cache/saved.png' });
    const size = await exchange(b, 1, read, 'read-begin');
    assert.equal(size, bytes.length);
    assert.deepEqual(await exchange(b, 1, read, 'read-chunk', { offset: 0, count: 65536 }), bytes);
    await assert.rejects(exchange(b, 1, read, 'read-chunk', { offset: 0, count: 65537 }), /chunk/);
    // Refusal does not consume a nonce; explicit finish still drains owned data.
    await exchange(b, 1, read, 'finish');
    assert.equal(manager.status(b, 1).privateHits, 1);
    assert.equal(manager.store.admission.snapshot().active, 0);
    assert.deepEqual(await fs.readdir(source), []);
    await manager.stop(a, 1);
    await assert.rejects(manager.request(a, 1, { action: 'acquire', operation: 'read', path: '/tmp/no.png' }), /generation/);
  } finally { await manager.close(); await fs.rm(root, { recursive: true, force: true }); }
});

// #86: 2,000 immediate turns can expire while validation or index I/O is
// still pending. Bound both calls and elapsed time for these full-size PNGs.
async function settleFullSizePng(host, packet, now = () => performance.now(),
  pause = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  const deadline = now() + 5000;
  for (let polls = 1; polls <= 2000; polls++) {
    if (now() >= deadline) throw new Error('full-size PNG deadline reached while pending');
    const status = hostCall(host, packet);
    if (now() >= deadline) throw new Error('full-size PNG deadline reached during call');
    if (status !== STATUS.pending) return status;
    if (polls < 2000) await pause(3);
  }
  throw new Error('full-size PNG exceeded 2000 calls');
}

test('full-size PNG waits preserve terminal results and reject stalls and late success', async () => {
  const packet = hostPacket(208, 1, '/home/cache/terrain.png');
  async function trial(reply, step = 3) {
    let time = 0, calls = 0;
    const host = { memory: new Memory(), syscall() { return reply(++calls, ms => { time += ms; }); } };
    return settleFullSizePng(host, packet, () => time, ms => {
      assert.equal(ms, 3);
      time += step;
    });
  }
  assert.equal(await trial(n => n === 21 ? packet.length : STATUS.pending), packet.length);
  assert.equal(await trial(() => STATUS.invalid), STATUS.invalid);
  await assert.rejects(trial((_n, advance) => { advance(5000); return packet.length; }), /deadline reached during call/);
  await assert.rejects(trial(() => STATUS.pending), /deadline reached while pending/);
  let last;
  await assert.rejects(trial(n => { last = n; return STATUS.pending; }, 0), /exceeded 2000 calls/);
  assert.equal(last, 2000);
});

test('actual separate Hosts generate and persist full-size PNGs through manager/client/private VFS', async () => {
  const root = await temporaryDirectory('wdos-integrated-cache-'), source = join(root, 'source');
  await fs.mkdir(source);
  const manager = new PreviewCacheManager(join(root, 'storage'));
  const settings = { sourceRoot: source, configuration: { directory: 'cache' }, trusted: true, mode: 'development' };
  const hosts = [];
  try {
    const plane = { width: 512, height: 2048, data: new Uint8ClampedArray(512 * 2048 * 4) };
    for (let i = 0; i < plane.data.length; i += 4) plane.data.set([34, 87, 129, (i / 4) % 256], i);
    for (let run = 0; run < 2; run++) {
      const owner = {}; await manager.start(owner, settings, 1);
      const client = new PreviewCacheClient({ directory: 'cache',
        request: message => manager.request(owner, 1, message) });
      const home = cacheHomeProvider(HostProvider, STATUS, OPEN, SEEK, client, diskBridge(source));
      const vfs = createRoot({ home });
      const host = new Host({ memory: new Memory(), terminal: { print() {}, clear() {} }, vfs });
      hosts.push(host); host.bitmapFiles.policy = client.policy(); host.bitmapFiles.codec = client.codec();
      if (!run) {
        const id = host._graphics.bitmaps.add(plane);
        const packet = hostPacket(208, id, '/home/cache/terrain.png');
        assert.equal(await settleFullSizePng(host, packet), packet.length);
        assert.equal(manager.status(owner, 1).commits, 1);
        assert.equal(host.bitmapFiles.encodes, 1);
      } else {
        const packet = hostPacket(207, 1, '/home/cache/terrain.png');
        assert.equal(await settleFullSizePng(host, packet), packet.length);
        const id = new DataView(host.memory.readBytes(256, packet.length).buffer).getUint32(8, true);
        assert.deepEqual(host._graphics.bitmaps.get(id), plane);
        assert.equal(host.bitmapFiles.encodes, 0);
        assert.equal(manager.status(owner, 1).privateHits, 1);
        const fd = await vfs.open('/home/source.lisp', OPEN.write | OPEN.create | OPEN.truncate);
        assert.ok(fd < 0);
      }
      host.closeFiles(); await manager.stop(owner, 1);
    }
    assert.deepEqual(await fs.readdir(source), []);
    assert.equal(manager.store.admission.snapshot().active, 0);
  } finally {
    for (const host of hosts) host.closeFiles();
    await manager.close(); await fs.rm(root, { recursive: true, force: true });
  }
});

// Observe the actual broker promises without changing what the client receives.
function cancellationProbe(send) {
  function checkReply(value, needsAck) {
    if (value?.result !== true || (needsAck && typeof value.ack !== 'string'))
      throw new Error(needsAck ? 'invalid finish acknowledgement' : 'cancel refused');
  }
  const cancel = Promise.withResolvers(), finish = Promise.withResolvers();
  const completed = Promise.all([cancel.promise, finish.promise]);
  completed.catch(() => {}); // A refusal can precede the test's first wait.
  let token, finishing = false;
  return {
    request(body) {
      const reply = send(body);
      if (body.action === 'cancel' && token === undefined && typeof body.token === 'string' && body.token) {
        token = body.token;
        cancel.resolve(reply.then(value => checkReply(value, false)));
      } else if (body.action === 'finish' && token !== undefined && body.token === token && !finishing) {
        finishing = true;
        finish.resolve(reply.then(value => checkReply(value, true)));
      }
      return reply;
    },
    wait: ms => withinDeadline(completed, ms, 'cancellation finish timed out'),
  };
}

async function withinDeadline(task, ms, message) {
  let timer;
  try {
    return await Promise.race([task, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    })]);
  } finally { clearTimeout(timer); }
}

test('review F-01: unrelated finishes cannot release a cancelled operation', async () => {
  const receipt = Promise.withResolvers();
  const probe = cancellationProbe(body => body.action === 'finish' && body.token === 'target'
    ? receipt.promise : Promise.resolve({ result: true, ack: 'other' }));
  await probe.request({ action: 'cancel', token: 'target' });
  await probe.request({ action: 'finish', token: 'other' });
  assert.equal(probe.request({ action: 'finish', token: 'target' }), receipt.promise);
  await assert.rejects(probe.wait(25), /cancellation finish timed out/u);
  const failure = new Error('broker refused finish');
  receipt.reject(failure);
  await assert.rejects(probe.wait(5000), error => error === failure);
});

test('review F-01: actual Host cancellation reaches pending broker validation before replacement', () => checkCancelledPublication(false));
test('review F-01: stalled discard stays charged and delayed cleanup settles after release',
  () => checkCancelledPublication(true));

async function checkCancelledPublication(holdCleanup) {
  const root = await temporaryDirectory('wdos-cancel-publication-'), source = join(root, 'source');
  await fs.mkdir(source);
  const manager = new PreviewCacheManager(join(root, 'storage')), owner = {};
  await manager.start(owner, { sourceRoot: source, configuration: { directory: 'cache' },
    trusted: true, mode: 'development' }, 1);
  const probe = cancellationProbe(body => manager.request(owner, 1, body));
  const client = new PreviewCacheClient({ directory: 'cache', request: probe.request });
  const home = cacheHomeProvider(HostProvider, STATUS, OPEN, SEEK, client, diskBridge(source));
  const host = new Host({ memory: new Memory(), terminal: { print() {}, clear() {} }, vfs: createRoot({ home }) });
  host.bitmapFiles.policy = client.policy(); host.bitmapFiles.codec = client.codec();
  const originalOpen = fs.open, originalUnlink = fs.unlink;
  const draining = Promise.withResolvers(), resume = Promise.withResolvers();
  if (holdCleanup) {
    fs.unlink = async (...args) => {
      if (String(args[0]).includes('.stage-')) {
        draining.resolve();
        await resume.promise;
      }
      return originalUnlink(...args);
    };
  }
  let release, entered;
  const gate = new Promise(r => { release = r; }), waiting = new Promise(r => { entered = r; });
  // Pause the real broker's pre-replacement bounded validation read, not rename.
  fs.open = async (...args) => {
    const handle = await originalOpen(...args);
    if (String(args[0]).includes('.stage-') && args[1] === (constants.O_RDONLY | constants.O_NOFOLLOW)) {
      const read = handle.read.bind(handle);
      handle.read = async (...parts) => { entered(); await gate; return read(...parts); };
    }
    return handle;
  };
  try {
    const id = host._graphics.bitmaps.add({ width: 8, height: 8, data: new Uint8ClampedArray(256) });
    const packet = hostPacket(208, id, '/home/cache/cancel.png');
    assert.equal(hostCall(host, packet), STATUS.pending);
    await Promise.race([waiting, new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('publication gate not reached')), 5000); timer.unref();
    })]);
    host.cancelBitmapFiles();
    await new Promise(r => setImmediate(r));
    assert.equal(manager.store.admission.snapshot().active, 1, 'pending validation stays charged');
    release();
    if (holdCleanup) {
      // A genuinely blocked discard must not be mistaken for a successful cancel.
      await withinDeadline(draining.promise, 5000, 'staging cleanup not reached');
      await assert.rejects(probe.wait(25), /cancellation finish timed out/u);
      assert.equal(manager.store.admission.snapshot().active, 1);
      assert.equal(manager.status(owner, 1).commits, 0);
      resume.resolve();
    }
    await probe.wait(5000);
    assert.equal(manager.status(owner, 1).commits, 0);
    assert.equal(manager.store.admission.snapshot().active, 0);
    await assert.rejects(manager.request(owner, 1, { action: 'stat', path: 'cache/cancel.png' }), { code: 'ENOENT' });
  } finally {
    resume.resolve(); release(); fs.unlink = originalUnlink; fs.open = originalOpen; host.closeFiles();
    await manager.close(); await fs.rm(root, { recursive: true, force: true });
  }
}

test('review F-02: settled cleanup failure permits uncached restart and explicit retry drains old charge', async () => {
  const root = await temporaryDirectory('wdos-manager-cleanup-'), source = join(root, 'source');
  await fs.mkdir(source);
  const manager = new PreviewCacheManager(join(root, 'storage')), owner = {};
  const settings = { sourceRoot: source, configuration: { directory: 'cache' }, trusted: true, mode: 'development' };
  let stage;
  try {
    await manager.start(owner, settings, 1);
    const client = new PreviewCacheClient({ directory: 'cache', request: body => manager.request(owner, 1, body) });
    const lease = await client.acquire(208, '/home/cache/cleanup.png');
    await lease.stage(fixture().length);
    for (const name of await fs.readdir(manager.store.root)) if (name !== 'owner.json')
      for (const file of await fs.readdir(join(manager.store.root, name)))
        if (file.startsWith('.stage-')) stage = join(manager.store.root, name, file);
    await fs.unlink(stage); await fs.mkdir(stage);
    await assert.rejects(manager.stop(owner, 1), { code: 'EISDIR' });
    const restarted = await manager.start(owner, settings, 2);
    assert.equal(restarted.profile, true);
    assert.equal(restarted.cache.enabled, false);
    assert.equal(restarted.cache.reason, 'recovery-failed');
    assert.equal(manager.store.admission.snapshot().active, 1);
    const again = await manager.start(owner, settings, 3);
    assert.equal(again.profile, true, 'persistent settled failure does not block new VM');
    assert.equal(manager.store.admission.snapshot().active, 1);
    await fs.rmdir(stage);
    await manager.start(owner, settings, 4);
    assert.equal(manager.store.admission.snapshot().active, 0, 'owned retry releases original reservation');
  } finally {
    if (stage) await fs.rmdir(stage).catch(() => {});
    await manager.close(); await fs.rm(root, { recursive: true, force: true });
  }
});

test('review F-03: two panels stage the same key; acceptance-ordered successful commits win', async () => {
  const e = await environment();
  const a = reservation(e.store, e.a, 'same.png'), b = reservation(e.store, e.a, 'same.png');
  let completed = false;
  try {
    const first = fixture(), second = encodePng({ width: 8, height: 8, data: new Uint8ClampedArray(256) });
    const ra = await e.store.begin(e.a, 'same.png', first.length, a);
    const rb = await e.store.begin(e.a, 'same.png', second.length, b);
    assert.equal(e.store.usage().bytes, first.length + second.length);
    assert.equal(e.store.usage().entries, 1, 'same pending key counted once');
    await e.store.append(ra, first); await e.store.append(rb, second);
    await Promise.all([e.store.commit(rb), e.store.commit(ra)]);
    e.store.admission.complete(a); e.store.admission.complete(b); completed = true;
    assert.deepEqual(await get(e.store, e.a, 'same.png'), first, 'last accepted successful commit wins');
    assert.equal(e.store.usage().bytes, first.length);
    assert.equal(e.store.status(e.a).commits, 2);
  } finally {
    if (!completed) { e.store.admission.complete(a); e.store.admission.complete(b); }
    await cleanup(e);
  }
});

test('review F-04: manager refusals are counted exactly once, including validation/admission/metadata', async () => {
  const root = await temporaryDirectory('wdos-refusal-counters-'), source = join(root, 'source');
  await fs.mkdir(source);
  const manager = new PreviewCacheManager(join(root, 'storage')), owner = {};
  try {
    await manager.start(owner, { sourceRoot: source, configuration: { directory: 'cache' },
      trusted: true, mode: 'development' }, 1);
    await assert.rejects(manager.request(owner, 1, { action: 'acquire', operation: 'read', path: '/home/../bad' }));
    assert.equal(manager.status(owner, 1).refusals, 1);
    await assert.rejects(manager.request(owner, 1, { action: 'stat', path: 'cache/nested/bad.png' }));
    assert.equal(manager.status(owner, 1).refusals, 2);
    await assert.rejects(manager.request(owner, 1, { action: 'remove', path: 'cache/CON.png' }));
    assert.equal(manager.status(owner, 1).refusals, 3);
    const client = new PreviewCacheClient({ directory: 'cache', request: body => manager.request(owner, 1, body) });
    const lease = await client.acquire(208, '/home/cache/bad.png');
    await lease.stage(1);
    await client.exchange(lease, 'append', { offset: 0, bytes: new Uint8Array([0]) });
    await assert.rejects(client.exchange(lease, 'publish'));
    assert.equal(manager.status(owner, 1).refusals, 4, 'nested store/manager failure counted once');
    await lease.finish();
    await assert.rejects(manager.request(owner, 1, { action: 'stat', path: 'missing-source.txt' }));
    assert.equal(manager.status(owner, 1).refusals, 4, 'ordinary source miss is not cache refusal');
  } finally { await manager.close(); await fs.rm(root, { recursive: true, force: true }); }
});

test('matching noncache source PNG parent uses admitted chunks without changing ordinary imports', async () => {
  const root = await temporaryDirectory('wdos-source-png-'), source = join(root, 'source');
  await fs.mkdir(source);
  const manager = new PreviewCacheManager(null), owner = {};
  const plane = { width: 512, height: 2048, data: new Uint8ClampedArray(512 * 2048 * 4) };
  plane.data.fill(127);
  const bytes = createPreviewPngCodec().encode(plane);
  await fs.writeFile(join(source, 'source.png'), bytes);
  await fs.writeFile(join(source, 'import.lisp'), 'ordinary import');
  const profile = await manager.start(owner, { sourceRoot: source, configuration: { directory: 'cache' },
    trusted: true, mode: 'development' }, 1);
  const messages = [];
  const client = new PreviewCacheClient({ directory: 'cache', request: body => {
    messages.push(body); return manager.request(owner, 1, body);
  } });
  const bridge = diskBridge(source), reads = [];
  const home = cacheHomeProvider(HostProvider, STATUS, OPEN, SEEK, client,
    { ...bridge, read: path => { reads.push(path); return bridge.read(path); } });
  const vfs = createRoot({ home });
  const host = new Host({ memory: new Memory(), terminal: { print() {}, clear() {} }, vfs });
  host.bitmapFiles.policy = client.policy(); host.bitmapFiles.codec = client.codec();
  try {
    assert.equal(profile.profile, true); assert.equal(profile.cache.enabled, false);
    const packet = hostPacket(207, 1, '/home/source.png');
    assert.equal(await settleCall(host, packet), packet.length);
    const id = new DataView(host.memory.readBytes(256, packet.length).buffer).getUint32(8, true);
    assert.deepEqual(host._graphics.bitmaps.get(id), plane);
    assert.deepEqual(reads, [], 'source PNG does not cross whole-file filesystem wire');
    assert.ok(messages.some(m => m.action === 'read-chunk'));
    assert.ok(messages.filter(m => m.action === 'read-chunk').every(m => m.count <= 65536));
    const fd = await vfs.open('/home/import.lisp', OPEN.read);
    assert.ok(fd >= 0);
    const buffer = new Uint8Array(32);
    assert.equal(await vfs.read(fd, buffer), 15); await vfs.close(fd);
    assert.deepEqual(reads, ['import.lisp']);
  } finally { host.closeFiles(); await manager.close(); await fs.rm(root, { recursive: true, force: true }); }
});

test('review F-04 follow-up: direct local cache writes/flags count without gaining publication authority', async () => {
  const root = await temporaryDirectory('wdos-local-refusals-'), source = join(root, 'source');
  await fs.mkdir(source);
  const manager = new PreviewCacheManager(join(root, 'storage')), owner = {};
  try {
    await manager.start(owner, { sourceRoot: source, configuration: { directory: 'cache' },
      trusted: true, mode: 'development' }, 1);
    const client = new PreviewCacheClient({ directory: 'cache', request: body => manager.request(owner, 1, body) });
    const home = cacheHomeProvider(HostProvider, STATUS, OPEN, SEEK, client, diskBridge(source));
    assert.equal(await home.open('/cache/direct.png', OPEN.write | OPEN.create | OPEN.truncate), STATUS.invalid);
    assert.equal(manager.status(owner, 1).refusals, 1);
    const lease = await client.policy().acquire(208, '/home/cache/flags.png');
    await lease.stage(fixture().length);
    assert.equal(await home.open('/cache/flags.png', OPEN.write), STATUS.invalid);
    assert.equal(manager.status(owner, 1).refusals, 2);
    await lease.finish();
    assert.equal(manager.status(owner, 1).commits, 0);
    assert.deepEqual(await fs.readdir(source), []);
  } finally { await manager.close(); await fs.rm(root, { recursive: true, force: true }); }
});

test('disposed preview panels release manager owners only after preparation and successful drain', async () => {
  const root = await temporaryDirectory('wdos-panel-release-'), source = join(root, 'source');
  await fs.mkdir(source);
  const manager = new PreviewCacheManager(join(root, 'storage'));
  const settings = { sourceRoot: source, configuration: { directory: 'cache' }, trusted: true, mode: 'development' };
  const make = () => {
    const panel = Object.create(PreviewPanel.prototype);
    Object.assign(panel, { cacheManager: manager, cacheGeneration: 1, cacheReady: true, disposed: false,
      activeVM: false, log: () => {}, panel: { dispose() {} } });
    return panel;
  };
  try {
    for (let i = 0; i < 12; i++) {
      const panel = make();
      panel.cacheSession = manager.start(panel, settings, 1);
      await panel.cacheSession;
      await panel.dispose();
      assert.throws(() => manager.status(panel, 1), /generation unavailable/,
        'disposed panels must not remain in the manager owner map');
    }
    assert.equal(manager.store.admission.snapshot().active, 0);
    const panel = make(), initializing = new PreviewCacheManager(null);
    let release;
    initializing.store.init = () => new Promise(resolve => { release = resolve; });
    panel.cacheManager = initializing;
    panel.cacheSession = initializing.start(panel, settings, 1);
    let done = false;
    const disposing = panel.dispose().then(() => { done = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(done, false, 'disposal must await outstanding preparation');
    release(false); await disposing;
    assert.throws(() => initializing.status(panel, 1), /generation unavailable/);
    await initializing.close();
    const racing = {};
    await manager.start(racing, settings, 1); await manager.stop(racing, 1);
    await Promise.all([manager.start(racing, settings, 2), manager.forget(racing, 1)]);
    assert.equal(manager.status(racing, 2).generation, 2, 'forget must not delete a replacement session');
    await manager.forget(racing, 2);
    const failed = make();
    failed.cacheSession = manager.start(failed, settings, 1);
    await failed.cacheSession;
    const client = new PreviewCacheClient({ directory: 'cache', request: body => manager.request(failed, 1, body) });
    const lease = await client.acquire(208, '/home/cache/dispose.png');
    await lease.stage(fixture().length);
    let stage;
    for (const name of await fs.readdir(manager.store.root)) if (name !== 'owner.json')
      for (const file of await fs.readdir(join(manager.store.root, name)))
        if (file.startsWith('.stage-')) stage = join(manager.store.root, name, file);
    await fs.unlink(stage); await fs.mkdir(stage);
    await failed.dispose();
    assert.equal(manager.status(failed, 1).enabled, false, 'failed drain retains its owned cleanup record');
    assert.equal(manager.store.admission.snapshot().active, 1);
    await fs.rmdir(stage);
    await manager.forget(failed, 1);
    assert.throws(() => manager.status(failed, 1), /generation unavailable/);
    assert.equal(manager.store.admission.snapshot().active, 0);
  } finally { await manager.close(); await fs.rm(root, { recursive: true, force: true }); }
});

test('ls metadata: cache ancestors and visible source remain separate from payloads', async () => {
  const root = await temporaryDirectory('wdos-cache-ls-'), source = join(root, 'source');
  await fs.mkdir(source);
  await fs.writeFile(join(source, 'small'), 'text');
  const manager = new PreviewCacheManager(join(root, 'storage'));
  const owner = {};
  try {
    await manager.start(owner, {sourceRoot: source, configuration: {directory: 'cache'}, trusted: true, mode: 'development'}, 1);
    const client = new PreviewCacheClient({directory: 'cache', request: message => manager.request(owner, 1, message)});
    const home = cacheHomeProvider(HostProvider, STATUS, OPEN, SEEK, client, diskBridge(source));
    assert.deepEqual(await home.listing('/'), ['dcache', 'fsmall']);
    assert.deepEqual(await home.listing('/cache'), []);
    assert.equal(await home.listing('/small'), STATUS.notDirectory);
    assert.equal(manager.store.admission.snapshot().active, 0);
  } finally { await manager.close(); await fs.rm(root, {recursive:true, force:true}); }
});
