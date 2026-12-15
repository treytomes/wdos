/** Host SHA-256 oracle, session bounds, lifecycle and view isolation. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Sha256 } from '../src/fs/sha256.js';
import { HashProvider } from '../src/fs/providers/hash.js';
import { createRoot } from '../src/fs/root.js';
import { OPEN, SEEK, STATUS } from '../src/fs/status.js';
import { typeLines } from './cog-transcripts.mjs';
import { check, group, report } from './paces-fixtures.mjs';

group('host SHA-256');
/** @param {Uint8Array} bytes */
const oracle = bytes => createHash('sha256').update(bytes).digest('hex');
await check('binary oracle, padding boundaries, chunk boundaries and million-byte vector', () => {
  for (const n of [0,1,3,55,56,63,64,65,119,120,127,128,129,257,4096,1000000]) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => i % 256);
    for (const chunk of [1,63,64,65,4096]) {
      const sha = new Sha256();
      for (let at = 0; at < n; at += chunk) sha.update(bytes.subarray(at, at + chunk));
      assert.equal(sha.digest(), oracle(bytes), `${n}/${chunk}`);
      assert.equal(sha.digest(), oracle(bytes));
      assert.throws(() => sha.update(new Uint8Array()));
    }
  }
  const sha = new Sha256();
  sha.update(new Uint8Array(1000000).fill(97));
  assert.equal(sha.digest(), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
});
await check('session limits, byte cap atomicity, sealing, short reads, seek and cleanup', () => {
  const device = new HashProvider({ limit: 3, sessions: 1 });
  const clone = device.open('/sha256/clone', OPEN.read);
  assert.ok(clone >= 0);
  assert.equal(device.open('/sha256/clone', OPEN.read), STATUS.noSpace);
  const id = new Uint8Array(1);
  assert.equal(device.read(clone, id), 1);
  assert.equal(id[0], 49);
  assert.equal(device.read(clone, id), 0);
  const data = device.open('/sha256/1/data', OPEN.write | OPEN.create | OPEN.truncate);
  assert.ok(data >= 0);
  assert.equal(device.write(data, Uint8Array.of(0,128)), 2);
  assert.equal(device.write(data, Uint8Array.of(255,1)), STATUS.noSpace);
  assert.equal(device.write(data, Uint8Array.of(255)), 1);
  assert.equal(device.open('/sha256/1/data', OPEN.write | OPEN.truncate), STATUS.invalid);
  const digest = device.open('/sha256/1/digest', OPEN.read);
  assert.ok(digest >= 0);
  assert.equal(device.write(data, new Uint8Array()), STATUS.invalid);
  assert.equal(device.open('/sha256/1/data', OPEN.write), STATUS.invalid);
  const out = new Uint8Array(7), chunks = [];
  for (;;) {
    const n = device.read(digest, out);
    if (!n) break;
    chunks.push(Buffer.from(out.subarray(0,n)));
  }
  assert.equal(Buffer.concat(chunks).toString(), oracle(Uint8Array.of(0,128,255)));
  assert.equal(device.seek(digest, 0, SEEK.start), 0);
  assert.equal(device.seek(digest, 65, SEEK.start), STATUS.invalid);
  assert.equal(device.seek(digest, 0, 99), STATUS.invalid);
  device.close(clone); device.close(data);
  assert.equal(device.openSessions, 1);
  assert.equal(device.close(digest), STATUS.ok);
  assert.equal(device.close(digest), STATUS.badHandle);
  assert.equal(device.openSessions, 0);
  assert.equal(device.openHandles, 0);
  const next = device.open('/sha256/clone', OPEN.read);
  assert.ok(next >= 0);
  assert.equal(device.open('/sha256/1/digest', OPEN.read), STATUS.notFound);
  device.close(next);
});
await check('invalid paths/modes, directory scans and invalid limits', () => {
  const device = new HashProvider();
  for (const options of [{limit:0},{limit:1.5},{limit:2147483648},{sessions:0},{sessions:257}])
    assert.throws(() => new HashProvider(options));
  for (const path of ['/sha256/nope','/sha256/01/data','/sha256/1/x','/md5/clone'])
    assert.equal(device.open(path), STATUS.notFound);
  assert.equal(device.open('/sha256/clone', OPEN.write), STATUS.invalid);
  assert.equal(device.open('/sha256', OPEN.write), STATUS.isDirectory);
  const root = device.open('/', OPEN.read), buffer = new Uint8Array(20);
  assert.equal(device.read(root, buffer), STATUS.isDirectory);
  assert.equal(device.scan(root, -1, buffer), STATUS.invalid);
  assert.equal(device.scan(root, 2, buffer), 6);
  assert.equal(new TextDecoder().decode(buffer.subarray(0,6)), 'sha256');
  assert.equal(device.scan(root, 3, buffer), 0);
  device.close(root);
});
await check('descriptor cap bounds memory independently of session count', () => {
  const device = new HashProvider(), handles = [];
  for (let i = 0; i < 256; i++) {
    const handle = device.open('/', OPEN.read);
    assert.ok(handle >= 0); handles.push(handle);
  }
  assert.equal(device.open('/', OPEN.read), STATUS.noSpace);
  for (const handle of handles) device.close(handle);
  assert.equal(device.openHandles, 0);
});
await check('device is per-Host, permission-safe and closes at view teardown', async () => {
  const root = createRoot(), first = root.userView(), second = root.userView();
  const clone = await first.open('/dev/hash/sha256/clone', OPEN.read);
  assert.ok(clone >= 0);
  assert.equal(await second.open('/dev/hash/sha256/1/digest', OPEN.read), STATUS.notFound);
  const data = await first.open('/dev/hash/sha256/1/data', OPEN.write | OPEN.create | OPEN.truncate);
  assert.ok(data >= 0);
  assert.equal(await first.write(data, Uint8Array.of(97,98,99)), 3);
  assert.equal(await first.remove('/dev/hash'), STATUS.readOnly);
  await first.closeAll();
  assert.equal(await first.open('/dev/hash/sha256/1/digest', OPEN.read), STATUS.notFound);
  assert.equal(await createRoot({hash:false}).open('/dev/hash/sha256/clone', OPEN.read), STATUS.notFound);
});
for (const compiled of [false,true]) await check(`${compiled ? 'compiled' : 'reference'} ordinary ports hash bytes and unwind sessions`, async () => {
  const text = await typeLines([
    '(call-with-binary-input-file "/dev/hash/sha256/clone" (lambda (clone) (let ((id (integer->char (read-u8 clone)))) (call-with-binary-output-file (string-append "/dev/hash/sha256/" (string id) "/data") (lambda (out) (write-bytevector (bytevector 0 128 255) out) (call-with-input-file (string-append "/dev/hash/sha256/" (string id) "/digest") (lambda (in) (read-string 65 in))))))))',
    '(guard (e (#t \'unwound)) (call-with-binary-input-file "/dev/hash/sha256/clone" (lambda (clone) (error "stop"))))',
    '(directory-list "/dev/hash/sha256")',
  ], {compiled, lib:true});
  assert.ok(!text.includes('error:'), text);
  assert.ok(text.includes(oracle(Uint8Array.of(0,128,255))), text);
  assert.ok(text.includes('unwound'), text);
  assert.ok(text.includes('("clone")'), text);
});
report();
