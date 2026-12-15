/** Byte-exact file ports and HTTP downloads, without external services. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { typeLines, compiledKernel } from './cog-transcripts.mjs';
import { COG_LIBRARY, createCogKernel } from '../src/cog/kernel.js';
import { SEED_FILES } from '../src/cog/programs.js';
import { createRoot } from '../src/fs/root.js';
import { Machine } from '../src/os/index.js';
import { OPEN } from '../src/fs/status.js';
import { NetProvider } from '../src/fs/providers/net.js';
import { MemoryProvider } from '../src/fs/providers/memory.js';
import { APP_CONFIG, stripHeader } from './app-config.mjs';
import { check, group, report } from './paces-fixtures.mjs';

group('binary I/O');
for (const compiled of [false, true]) {
  await check(`${compiled ? 'compiled' : 'reference'} bytevectors, peek, zero counts, ranges, EOF and mode errors`, async () => {
    const text = await typeLines([
      '(define bytes (make-bytevector 256))',
      '(do ((i 0 (+ i 1))) ((= i 256)) (bytevector-u8-set! bytes i i))',
      '(call-with-binary-output-file "/home/all.bin" (lambda (p) (write-bytevector bytes p)))',
      '(call-with-binary-input-file "/home/all.bin" (lambda (p) (list (binary-port? p) (textual-port? p) (peek-u8 p) (peek-u8 p) (bytevector-length (read-bytevector 0 p)) (read-u8 p) (read-u8 p))))',
      '(call-with-binary-input-file "/home/all.bin" (lambda (p) (let ((out (make-bytevector 260 99))) (list (read-bytevector! out p 2 258) (bytevector-u8-ref out 2) (bytevector-u8-ref out 257) (bytevector-u8-ref out 258) (eof-object? (read-u8 p)) (bytevector-length (read-bytevector 0 p))))))',
      '(call-with-binary-output-file "/home/range.bin" (lambda (p) (write-u8 255 p) (write-bytevector bytes p 128 131)))',
      '(call-with-binary-input-file "/home/range.bin" (lambda (p) (list (read-u8 p) (read-u8 p) (read-u8 p) (read-u8 p) (eof-object? (peek-u8 p)))))',
      '(define closed (open-binary-input-file "/home/range.bin"))',
      '(close-port closed)',
      '(close-port closed)',
      '(guard (e (#t #t)) (read-u8 closed) #f)',
      '(call-with-binary-input-file "/home/all.bin" (lambda (p) (guard (e (#t #t)) (read-char p) #f)))',
      '(call-with-binary-output-file "/home/range.bin" (lambda (p) (guard (e (#t #t)) (write-string "no" p) #f)))',
      '(guard (e (#t #t)) (bytevector 256) #f)',
      '(guard (e (#t #t)) (bytevector-u8-set! bytes 0 -1) #f)',
    ], { compiled, lib: true });
    assert.ok(!text.includes('error:'), text);
    assert.ok(text.includes('(#t #f 0 0 0 0 1)'), text);
    assert.ok(text.includes('(256 0 255 99 #t 0)'), text);
    assert.ok(text.includes('(255 128 129 130 #t)'), text);
    assert.equal((text.match(/> #t/gu) ?? []).length, 5, text);
  });
}

await check('device limit is validated and per-connection configuration overrides it', async () => {
  for (const limit of [0, -1, Infinity, 1.5, 2147483648])
    assert.throws(() => new NetProvider({ request: async () => ({ status: 200 }), limit }));
  const device = new NetProvider({ stream: () => ({
    head: Promise.resolve({ status: 200, body: new Uint8Array(9) }),
    next: async () => null, cancel() {},
  }), limit: 8 });
  const ctl = await device.open('clone', OPEN.read | OPEN.write);
  assert.ok(ctl >= 0);
  const id = new Uint8Array(20);
  const count = await device.read(ctl, id);
  const folder = new TextDecoder().decode(id.subarray(0, count)).trim();
  const commands = new TextEncoder().encode('url http://localhost/b\nlimit 9\n');
  assert.equal(device.write(ctl, commands), commands.length);
  const fd = await device.open(`${folder}/body`, OPEN.read);
  assert.ok(fd >= 0);
  assert.equal(await device.read(fd, new Uint8Array(10)), 9);
  await device.close(fd);
  await device.close(ctl);
  assert.equal(device.openConnections, 0);
});

await check('raised cap permits a response above four MiB; streaming overflow cancels and invalid ctl is atomic', async () => {
  const big = new Uint8Array(4194305);
  let cancelled = 0;
  const device = new NetProvider({ stream: () => ({
    head: Promise.resolve({ status: 200, body: big }),
    next: async () => null, cancel() { cancelled++; },
  }) });
  const ctl = await device.open('clone', 3);
  const text = new TextEncoder();
  assert.equal(device.write(ctl, text.encode('url http://localhost/b\nlimit 0\n')), -7);
  const commands = text.encode('url http://localhost/b\nlimit 4194305\n');
  assert.equal(device.write(ctl, commands), commands.length);
  const fd = await device.open('1/body', 1);
  assert.ok(fd >= 0);
  await device.close(fd);
  await device.close(ctl);
  const second = await device.open('clone', 3);
  device.write(second, text.encode('url http://localhost/b\n'));
  assert.equal(await device.open('2/body', 1), -5);
  await device.close(second);
  assert.equal(cancelled, 1);
  assert.equal(device.openConnections, 0);

  const streaming = new NetProvider({ limit: 4, stream: () => ({
    head: Promise.resolve({ status: 200, ok: true }),
    next: async () => new Uint8Array(5),
    cancel() { cancelled++; },
  }) });
  const handle = await streaming.open('localhost/b', 1);
  assert.ok(handle >= 0);
  assert.equal(await streaming.read(handle, new Uint8Array(10)), -5);
  await streaming.close(handle);
  assert.equal(cancelled, 2);
  assert.equal(streaming.openConnections, 0);
});

await check('compiled bytevectors retain canonical type in images; live binary ports are refused and closed ports stay inert', async () => {
  const text = await typeLines([
    '(define data (bytevector 0 128 255))',
    '(define port (open-binary-output-file "/home/data.bin"))',
    '(guard (e (#t \'live-refused)) (save "/home/live.wdimg") \'bad)',
    '(write-bytevector data port)',
    '(close-port port)',
    '(save "/home/closed.wdimg")',
    '(bytevector-u8-set! data 0 10)',
    '(restore "/home/closed.wdimg")',
    '(list (bytevector? data) (bytevector-u8-ref data 0) (binary-port? port) (guard (e (#t #t)) (write-u8 1 port) #f))',
  ], { compiled: true, lib: true });
  assert.ok(!text.includes('error:'), text);
  assert.ok(text.includes('live-refused'), text);
  assert.ok(text.includes('(#t 0 #t #t)'), text);
});

for (const compiled of [false, true]) {
  await check(`${compiled ? 'compiled' : 'reference'} wget downloads every octet, binary POST, cap refusal and HTTP cleanup`, async () => {
    const octets = Uint8Array.from({ length: 10000 }, (_, i) => i % 256);
    /** @type {import('../src/fs/providers/net.js').NetRequest[]} */
    const requests = [];
    let output = '';
    let drained = false;
    const queue = [
      '(wget "http://localhost/all.bin?x=1#part")',
      '(guard (e (#t (display "preserved"))) (wget "http://localhost/all.bin") (display "bad"))',
      '(parameterize ((net-limit 20000)) (wget "http://localhost/big.bin" "/home/big.bin"))',
      '(wget "http://localhost/~tilde.bin" "~/tilde.bin")',
      '(guard (e (#t (display "limited"))) (parameterize ((net-limit 10)) (wget "http://localhost/limited.bin")) (display "bad"))',
      '(guard (e (#t (display "http-error"))) (wget "http://localhost/missing.bin") (display "bad"))',
      '(let ((r (net-request/binary "POST" "http://localhost/post" \'() (bytevector 0 128 255)))) (dynamic-wind (lambda () #f) (lambda () (display (read-u8 (net-response-body r)))) (lambda () (close-port (net-response-body r)))))',
      '(directory-list "/dev/net")',
    ];
    const terminal = {
      canInput: true, column: 0, row: 0,
      /** @param {string} text */
      print(text) { output += text; },
      clear() {},
      input() {
        const line = queue.shift();
        if (line !== undefined) return Promise.resolve(line);
        drained = true;
        return new Promise(() => {});
      },
    };
    /** @type {Machine | undefined} */
    let machine;
    const seed = COG_LIBRARY.filter(f => f.startsWith('lib/')).map(f =>
      /** @type {const} */ ([`/${f}`, readFileSync(f, 'utf8')]));
    class ShortWrites extends MemoryProvider {
      /** @param {number} handle descriptor @param {Uint8Array} bytes raw data */
      write(handle, bytes) { return super.write(handle, bytes.subarray(0, 113)); }
    }
    const vfs = createRoot({
      sink: bytes => /** @type {Machine} */ (machine).host.printCells(bytes),
      home: new ShortWrites(),
      seed: [...SEED_FILES, ...seed],
      net: { stream: request => {
        requests.push(request);
        if (request.url.includes('all.bin')) {
          const chunks = [octets.subarray(0, 17), octets.subarray(17, 4099), octets.subarray(4099)];
          return { head: Promise.resolve({ status: 200 }),
            next: () => new Promise(resolve => setImmediate(() => resolve(chunks.shift() ?? null))),
            cancel() {} };
        }
        return { head: Promise.resolve({ status: request.url.endsWith('missing.bin') ? 404 : 200, body: octets }),
          next: async () => null, cancel() {} };
      } },
    });
    /** @type {import('../src/wasm/repl-worker-kernel.js').WorkerPort[]} */
    const ports = [];
    machine = new Machine({ terminal, vfs, kernel: compiled ? compiledKernel(true, ports) :
      createCogKernel({ config: APP_CONFIG, readLib: path => readFileSync(path.replace(/^\//u, ''), 'utf8') }) });
    machine.boot();
    try {
      const start = Date.now();
      while (!drained && machine.status === 'running' && Date.now() - start < 60000) {
        machine.tick();
        await new Promise(resolve => setTimeout(resolve, 1));
      }
      assert.ok(drained, output);
      const text = stripHeader(output);
      assert.ok(!text.includes('error:'), text);
      for (const expected of ['all.bin', '/home/big.bin', 'preserved', 'limited', 'http-error', '0', '("clone")'])
        assert.ok(text.includes(expected), text);
      for (const path of ['/home/all.bin', '/home/big.bin', '/home/tilde.bin']) {
        const fd = await vfs.open(path, OPEN.read);
        assert.ok(fd >= 0, path);
        const data = new Uint8Array(octets.length + 1);
        assert.equal(await vfs.read(fd, data), octets.length);
        assert.deepEqual(data.subarray(0, octets.length), octets);
        await vfs.close(fd);
      }
      assert.equal(requests.filter(r => r.url.includes('all.bin')).length, 1);
      assert.ok(requests.some(r => r.url === 'http://localhost/~tilde.bin'), 'filesystem shorthand must not rewrite request URLs');
      assert.deepEqual(requests.find(r => r.method === 'POST')?.body, Uint8Array.of(0, 128, 255));
      assert.equal(await vfs.open('/home/missing.bin', OPEN.read), -2);
    } finally {
      await Promise.all(ports.map(port => port.terminate()));
    }
  });
}
report();
