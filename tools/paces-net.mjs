/**
 * Net-device paces: a URL read through `/dev/net` with a fake `http_request`.
 *
 * `src/fs/providers/net.js` takes the request as one promise, so the real
 * provider runs here against a transport in memory that answers the statuses and
 * bodies a desktop's `http_request` answers — no Tauri, no socket, no network.
 * What is checked is what the device's shape decides: a path is a URL, the body
 * of one request is the file, a status is the errno, a request that outlives its
 * deadline is `-8` whether the device or the bridge stopped waiting, and a read
 * of a URL through a machine's own syscalls costs the same one pending answer an
 * open anywhere else does.
 *
 * Run by `npm run paces`, after the host-mount checks.
 */

import assert from 'node:assert/strict';

import { MemoryProvider } from '../src/fs/providers/memory.js';
import { NetProvider } from '../src/fs/providers/net.js';
import { createRoot } from '../src/fs/root.js';
import { Vfs } from '../src/fs/vfs.js';
import { OPEN, SEEK, STATUS } from '../src/fs/status.js';
import { Host, Memory, SYSCALL } from '../src/os/index.js';
import { httpFailure } from '../src/os/native.js';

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

/** @returns {Promise<void>} one turn of the event loop, so settled promises have run */
function quiet() {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

/** @param {string} text UTF-8 text as bytes @returns {Uint8Array} its bytes */
const bytes = (text) => new TextEncoder().encode(text);

/** @param {Uint8Array} data bytes @returns {string} them as text */
const text = (data) => new TextDecoder().decode(data);

/**
 * What a route answers: a status and a body, or an Error for a transport that
 * failed the way `http_request` rejects when it cannot connect at all.
 *
 * @typedef {{ status?: number, ok?: boolean, body?: string } | Error} Answer
 */

/**
 * A desktop's `http_request` in memory: URLs in, the same answers Rust makes out
 * of a `reqwest` response, and every URL it was asked for.
 *
 * @param {Map<string, Answer>} [routes] what each URL answers; anything else is a 404
 * @returns {{ calls: string[], request: (options: { url: string }) => Promise<{ status?: number, ok?: boolean, body?: string }> }} the transport
 */
function fakeNet(routes = new Map()) {
  /** @type {string[]} */
  const calls = [];

  /** @param {{ url: string }} options what to ask for */
  const request = async (options) => {
    calls.push(options.url);
    const answer = routes.get(options.url);
    if (answer === undefined) return { status: 404, ok: false, body: 'not found' };
    if (answer instanceof Error) throw answer;
    const status = answer.status ?? 200;
    return { status, ok: answer.ok ?? status === 200, body: answer.body ?? '' };
  };

  return { calls, request };
}

/**
 * A root with a network on it, and the transport behind it.
 *
 * @param {Map<string, Answer>} [routes] what the network answers
 * @returns {{ vfs: Vfs, net: { calls: string[], request: (options: { url: string }) => Promise<{ status?: number, ok?: boolean, body?: string }> } }} the table and the transport
 */
function mountOf(routes = new Map()) {
  const net = fakeNet(routes);
  return { vfs: createRoot({ net: net.request }), net };
}

/**
 * @param {Vfs} vfs the table to list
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

await check('the network is at /dev/net, and /dev lists it', async () => {
  const { vfs } = mountOf();
  assert.ok(vfs.mounts.includes('/dev/net'), 'the device is a mount');

  const devices = await list(vfs, '/dev');
  assert.deepEqual(devices, ['console', 'tty', 'null', 'net'], 'and `dir /dev` shows it beside the devices');

  const root = await vfs.open('/dev/net', OPEN.read);
  assert.ok(root >= 0, 'the mount root is a directory');
  const buffer = new Uint8Array(8);
  assert.equal(await vfs.scan(/** @type {number} */ (root), 2, buffer), STATUS.ok, 'with no entries: a host is a URL, not a name');

  const bare = createRoot();
  assert.deepEqual(await list(bare, '/dev'), ['console', 'tty', 'null'], 'a machine without a bridge lists only its devices');
  assert.equal(await bare.open('/dev/net/example.com', OPEN.read), STATUS.notFound, 'and has no network at all');
});

await check('a path is a URL and its body is the file', async () => {
  const routes = new Map([['https://example.com/docs/index.html', { body: 'héllo net\n' }]]);
  const { vfs, net } = mountOf(routes);

  const file = await vfs.open('/dev/net/example.com/docs/index.html', OPEN.read);
  assert.ok(file >= 0, 'the URL opens');
  assert.deepEqual(net.calls, ['https://example.com/docs/index.html'], 'as one request for that URL');

  const first = new Uint8Array(6);
  assert.equal(await vfs.read(/** @type {number} */ (file), first), 6, 'a read answers from the body at once');
  assert.equal(text(first), 'héllo', 'and the bytes are the body\'s UTF-8');

  assert.equal(await vfs.seek(/** @type {number} */ (file), 0, SEEK.end), bytes('héllo net\n').length, 'the end is the body length');
  assert.equal(await vfs.read(/** @type {number} */ (file), first), 0, 'and reading there is the end of the file');

  assert.equal(await vfs.seek(/** @type {number} */ (file), -4, SEEK.current), bytes('héllo net\n').length - 4, 'seeks count from the current offset');
  const last = new Uint8Array(8);
  const count = await vfs.read(/** @type {number} */ (file), last);
  assert.equal(text(last.subarray(0, /** @type {number} */ (count))), 'net\n', 'and the tail reads');

  assert.equal(await vfs.close(/** @type {number} */ (file)), STATUS.ok);
  assert.deepEqual(net.calls, ['https://example.com/docs/index.html'], 'one open, one request');
});

await check('a host alone is the root of its site, and a query is a query', async () => {
  const routes = new Map([
    ['https://example.com/', { body: 'root' }],
    ['https://example.com/search?q=1', { body: 'found' }],
  ]);
  const { vfs, net } = mountOf(routes);

  const root = await vfs.open('/dev/net/example.com', OPEN.read);
  assert.ok(root >= 0, 'the host alone opens');
  assert.deepEqual(net.calls, ['https://example.com/'], 'and asks for its root');

  const query = await vfs.open('/dev/net/example.com/search?q=1', OPEN.read);
  assert.ok(query >= 0, 'a query opens');
  assert.deepEqual(net.calls, ['https://example.com/', 'https://example.com/search?q=1'], 'because the path is the URL as it stands');
  const buffer = new Uint8Array(8);
  const count = await vfs.read(/** @type {number} */ (query), buffer);
  assert.equal(text(buffer.subarray(0, /** @type {number} */ (count))), 'found');
});

await check('a status is the errno of the file', async () => {
  /** @type {[string, Answer][]} */
  const entries = [
    ['https://example.com/gone', { status: 404, body: 'no' }],
    ['https://example.com/removed', { status: 410, body: 'no' }],
    ['https://example.com/broken', { status: 500, body: 'boom' }],
    ['https://example.com/refused', new Error('request to https://example.com/refused failed: connection refused')],
    ['https://example.com/empty', { status: 204, ok: true, body: '' }],
  ];
  const routes = new Map(entries);
  const { vfs } = mountOf(routes);

  assert.equal(await vfs.open('/dev/net/example.com/gone', OPEN.read), STATUS.notFound, '404 is -2: the name is not there');
  assert.equal(await vfs.open('/dev/net/example.com/removed', OPEN.read), STATUS.notFound, '410 too');
  assert.equal(await vfs.open('/dev/net/example.com/broken', OPEN.read), STATUS.invalid, '500 is -7: not the program\'s argument');
  assert.equal(await vfs.open('/dev/net/example.com/refused', OPEN.read), STATUS.invalid, 'a transport that could not connect is -7 as well');

  const empty = await vfs.open('/dev/net/example.com/empty', OPEN.read);
  assert.ok(empty >= 0, '204 opens: a body of nothing is a file of nothing');
  assert.equal(await vfs.read(/** @type {number} */ (empty), new Uint8Array(4)), 0, 'and reads end at once');
});

await check('the device is read, and a URL is not made', async () => {
  const { vfs } = mountOf();
  assert.equal(await vfs.open('/dev/net/example.com/x', OPEN.write), STATUS.invalid, '-7: writing needs a request this device does not make');
  assert.equal(
    await vfs.open('/dev/net/example.com/x', OPEN.write | OPEN.create),
    STATUS.invalid,
    'a create is a write, and refused the same way',
  );
  assert.equal(await vfs.mkdir('/dev/net/example.com/x'), STATUS.invalid, '-7: a directory is not a URL');
  assert.equal(await vfs.remove('/dev/net/example.com/x'), STATUS.invalid, '-7: nothing here can be removed');

  const root = await vfs.open('/dev/net', OPEN.read);
  assert.equal(await vfs.read(/** @type {number} */ (root), new Uint8Array(4)), STATUS.isDirectory, '-4: the mount root reads as a directory');
  assert.equal(await vfs.scan(0x7f, 2, new Uint8Array(4)), STATUS.badHandle, '-6: a handle that was never handed out');

  const escaped = new NetProvider({ request: async () => ({ body: 'x' }) });
  assert.equal(await escaped.open('example.com/../etc/passwd', OPEN.read), STATUS.invalid, '-7: a path that climbs is not a URL');
  assert.equal(
    await escaped.open('/example.com//empty', OPEN.read),
    STATUS.invalid,
    'and a doubled slash is refused rather than asking for a path nobody wrote',
  );
});

await check('a body over the limit is refused before it fills the session', async () => {
  const routes = new Map([['https://example.com/big', { body: '0123456789' }]]);
  const { vfs } = mountOf(routes);
  assert.ok((await vfs.open('/dev/net/example.com/big', OPEN.read)) >= 0, 'the default limit holds it');

  const small = new NetProvider({ request: async () => ({ status: 200, ok: true, body: '0123456789' }), limit: 4 });
  assert.equal(await small.open('/example.com/big', OPEN.read), STATUS.noSpace, '-5: more bytes than this device holds');
});

await check('a URL that never answers is -8, and the bridge is told when to give up', async () => {
  /** @type {{ url: string, timeout_ms?: number }[]} */
  const asked = [];
  /**
   * A transport that accepted the request and then never settled.
   *
   * @param {{ url: string, timeout_ms?: number }} options what was asked for
   * @returns {Promise<never>} a promise that never settles, as a stalled socket does
   */
  const stalled = (options) => {
    asked.push(options);
    return new Promise(() => {});
  };

  const provider = new NetProvider({ request: stalled, timeout: 30 });
  const started = Date.now();
  assert.equal(await provider.open('/example.com/slow', OPEN.read), STATUS.busy, '-8: the device gave up on the request');
  const took = Date.now() - started;
  assert.ok(took < 1000, `and it took ${took} ms rather than the bridge's thirty seconds`);
  assert.deepEqual(
    asked,
    [{ url: 'https://example.com/slow', timeout_ms: 30 }],
    'the request carries the same deadline, so the desktop can stop waiting too',
  );
  assert.equal(provider.openHandles, 0, 'and no handle was left behind');

  // The same answer where a program actually sees it: open through a machine's
  // own syscalls, told to ask again, and answered `-8` on the retry.
  const vfs = new Vfs()
    .mount('/', new MemoryProvider({ now: () => 0 }))
    .mount('/dev/net', new NetProvider({ request: stalled, timeout: 25 }));
  const memory = new Memory();
  const machine = new Host({ memory, terminal: { print() {}, clear() {} }, vfs });
  memory.writeBytes(0x100, [...bytes('/dev/net/example.com/slow'), 0]);

  assert.equal(machine.syscall(SYSCALL.open, 0x100, OPEN.read), STATUS.pending, 'so a `(cat ...)` is told to ask again');
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(
    machine.syscall(SYSCALL.open, 0x100, OPEN.read),
    STATUS.busy,
    'and the retry is a status a program can read, as `(errno busy)`',
  );
});

await check('a bridge that gives up first still answers busy', async () => {
  // What `httpRequest` rejects with when the desktop's own timeout fires before
  // the device's: the flag the bridge puts on the failure, and nothing read out of
  // the sentence it also carries.
  const desktop = () =>
    new Promise((_resolve, reject) => {
      setTimeout(() => {
        reject(
          Object.assign(
            new Error('request to https://example.com/slow failed: operation timed out'),
            { timedOut: true },
          ),
        );
      }, 10);
    });
  assert.equal(
    await new NetProvider({ request: desktop, timeout: 5000 }).open('/example.com/slow', OPEN.read),
    STATUS.busy,
    '-8: the wait ran out in the bridge, and that is the same answer as here',
  );

  // And the other way round: a failure that says "timed out" but carries no flag
  // is the transport's words, not its answer, so the device does not read them.
  const words = async () => {
    throw new Error('request to https://example.com/slow failed: operation timed out');
  };
  assert.equal(
    await new NetProvider({ request: words, timeout: 5000 }).open('/example.com/slow', OPEN.read),
    STATUS.invalid,
    '-7: only the flag says the wait ran out, so no message can become `busy`',
  );
});

await check('a transport failure says whether the wait ran out', () => {
  const noise = 'request to https://example.com/slow failed: operation timed out';

  assert.equal(httpFailure({ timed_out: true, message: noise }).timedOut, true, 'the desktop knows, so its failure says so');
  assert.equal(httpFailure({ timed_out: false, message: 'invalid HTTP method FROB' }).timedOut, false, 'and a refused request says not');
  assert.equal(httpFailure({ message: 'something else' }).timedOut, false, 'a failure without the flag is not a timeout');

  const aborted = httpFailure(Object.assign(new Error('signal timed out'), { name: 'TimeoutError' }));
  assert.equal(aborted.timedOut, true, 'a `fetch` ended by its abort signal says the same');
  assert.equal(aborted.message, 'signal timed out', 'with its message kept for a person');

  assert.equal(httpFailure(new TypeError('Failed to fetch')).timedOut, false, 'a network that never got there is not a timeout');
  assert.equal(httpFailure('command not found').message, 'command not found', 'and a bare string still becomes an error');
  assert.equal(httpFailure('command not found').timedOut, false);
});

await check('a URL read answers a machine through the same syscalls', async () => {
  const routes = new Map([['https://example.com/motd', { body: 'from the net\n' }]]);
  const { vfs, net } = mountOf(routes);

  const memory = new Memory();
  const machine = new Host({ memory, terminal: { print() {}, clear() {} }, vfs });
  memory.writeBytes(0x100, [...bytes('/dev/net/example.com/motd'), 0]);

  const fd = machine.syscall(SYSCALL.open, 0x100, OPEN.read);
  assert.equal(fd, STATUS.pending, 'the request is a promise, so the kernel is told to ask again');
  assert.deepEqual(net.calls, ['https://example.com/motd'], 'and the request is already in flight');
  await quiet();

  const opened = machine.syscall(SYSCALL.open, 0x100, OPEN.read);
  assert.ok(opened >= 0, 'the retry finds the answer');
  assert.deepEqual(net.calls, ['https://example.com/motd'], 'without asking twice');

  const count = machine.syscall(SYSCALL.read, /** @type {number} */ (opened), 0x200, 64);
  assert.ok(count > 0, 'a read answers at once, from the body the open brought in');
  assert.equal(text(memory.readBytes(0x200, /** @type {number} */ (count))), 'from the net\n');

  assert.equal(machine.syscall(SYSCALL.close, /** @type {number} */ (opened)), STATUS.ok, 'and nothing is held open to close');
});

/* ---------------------------------------------------------------- streaming */

/**
 * A response the pace sends by hand: the head when it says, then each chunk
 * when it says, as `http_stream` delivers them.
 *
 * @returns {{
 *   stream: (options: { url: string, timeout_ms?: number }) => import('../src/fs/providers/net.js').BodyStream,
 *   asked: string[],
 *   cancelled: () => number,
 *   start: (status?: number) => void,
 *   send: (text: string) => void,
 *   end: () => void,
 *   breakOff: () => void,
 * }} the transport, and the pace's hand on it
 */
function handStream() {
  /** @type {string[]} */
  const asked = [];
  let cancels = 0;
  /** @type {Uint8Array[]} */
  const chunks = [];
  let ended = false;
  let broken = false;
  /** @type {(() => void) | null} */
  let wake = null;
  /** @type {(head: { status: number, ok: boolean }) => void} */
  let started = () => {};
  const head = new Promise((resolve) => {
    started = resolve;
  });
  const stir = () => {
    const woken = wake;
    wake = null;
    woken?.();
  };
  return {
    asked,
    cancelled: () => cancels,
    stream: (options) => {
      asked.push(options.url);
      return {
        head: /** @type {Promise<{ status: number, ok: boolean }>} */ (head),
        async next() {
          for (;;) {
            const chunk = chunks.shift();
            if (chunk !== undefined) return chunk;
            if (broken) throw new Error('reading failed: connection reset');
            if (ended) return null;
            await new Promise((resolve) => {
              wake = () => resolve(undefined);
            });
          }
        },
        cancel() {
          cancels += 1;
          ended = true;
          stir();
        },
      };
    },
    start: (status = 200) => started({ status, ok: status >= 200 && status < 300 }),
    send: (piece) => {
      chunks.push(bytes(piece));
      stir();
    },
    end: () => {
      ended = true;
      stir();
    },
    breakOff: () => {
      broken = true;
      stir();
    },
  };
}

await check('a streamed body is read as it arrives, a chunk at a time', async () => {
  const hand = handStream();
  const provider = new NetProvider({ stream: hand.stream });
  const opening = provider.open('/example.com/tokens', OPEN.read);
  await quiet();
  hand.start();
  const file = await opening;
  assert.ok(file >= 0, 'the open answers once the head is in, before any of the body');

  const buffer = new Uint8Array(64);
  const first = provider.read(file, buffer);
  assert.ok(first instanceof Promise, 'nothing has arrived, so the read waits');
  hand.send('Hello');
  assert.equal(await first, 5);
  assert.equal(text(buffer.subarray(0, 5)), 'Hello', 'and answers the first chunk as soon as it comes');

  hand.send(', ');
  hand.send('world');
  await quiet();
  const two = provider.read(file, buffer);
  assert.equal(typeof two, 'number', 'what has arrived already is answered at once');
  assert.equal(text(buffer.subarray(0, /** @type {number} */ (two))), ', world', 'every chunk that came, in order');

  const last = provider.read(file, buffer);
  hand.end();
  assert.equal(await last, 0, 'and the end of the body is the end of the file');
  assert.equal(provider.close(file), STATUS.ok);
  assert.equal(hand.cancelled(), 0, 'a body that ended needs no cancel');
});

await check('closing a file before its body ends stops the request', async () => {
  const hand = handStream();
  const provider = new NetProvider({ stream: hand.stream });
  hand.start();
  const file = await provider.open('/example.com/long', OPEN.read);
  hand.send('part');
  const buffer = new Uint8Array(8);
  assert.equal(await provider.read(file, buffer), 4);
  const waiting = provider.read(file, buffer);
  assert.equal(provider.close(file), STATUS.ok);
  assert.equal(hand.cancelled(), 1, 'the request is cancelled, so the desktop stops reading it');
  assert.equal(await waiting, STATUS.badHandle, 'and a read still waiting learns the file is gone');
  assert.equal(provider.openHandles, 0);
});

await check('a streamed body that grows past the limit stops there', async () => {
  const hand = handStream();
  const provider = new NetProvider({ stream: hand.stream, limit: 6 });
  hand.start();
  const file = await provider.open('/example.com/flood', OPEN.read);
  const buffer = new Uint8Array(16);
  hand.send('0123');
  assert.equal(await provider.read(file, buffer), 4, 'what fits is read');
  hand.send('456789');
  assert.equal(await provider.read(file, buffer), STATUS.noSpace, '-5 at the read that would pass the limit');
  assert.equal(hand.cancelled(), 1, 'and the request is stopped');
  assert.equal(provider.read(file, buffer), STATUS.noSpace, 'every read after says so too');
});

await check('a body that goes quiet is -8 for that read, and the next read waits on', async () => {
  const hand = handStream();
  const provider = new NetProvider({ stream: hand.stream, idle: 30 });
  hand.start();
  const file = await provider.open('/example.com/thinking', OPEN.read);
  const buffer = new Uint8Array(16);
  assert.equal(await provider.read(file, buffer), STATUS.busy, '-8: nothing came within idle');
  assert.equal(hand.cancelled(), 0, 'but the request is not given up');
  const again = provider.read(file, buffer);
  hand.send('token');
  assert.equal(await again, 5, 'the next read gets the chunk once it comes');
  assert.equal(text(buffer.subarray(0, 5)), 'token');
});

await check('a body that breaks off is -7 from then on', async () => {
  const hand = handStream();
  const provider = new NetProvider({ stream: hand.stream });
  hand.start();
  const file = await provider.open('/example.com/reset', OPEN.read);
  hand.send('half');
  const buffer = new Uint8Array(16);
  assert.equal(await provider.read(file, buffer), 4);
  hand.breakOff();
  assert.equal(await provider.read(file, buffer), STATUS.invalid);
  assert.equal(provider.read(file, buffer), STATUS.invalid);
});

await check('seeking to the end of a streamed body waits for all of it', async () => {
  const hand = handStream();
  const provider = new NetProvider({ stream: hand.stream });
  hand.start();
  const file = await provider.open('/example.com/size', OPEN.read);
  const end = provider.seek(file, 0, SEEK.end);
  assert.ok(end instanceof Promise, 'the end is not known yet');
  hand.send('abc');
  hand.send('defg');
  hand.end();
  assert.equal(await end, 7, 'so the seek answers the whole length once the body is over');
  assert.equal(provider.seek(file, 0, SEEK.start), 0);
  const buffer = new Uint8Array(16);
  assert.equal(text(buffer.subarray(0, /** @type {number} */ (provider.read(file, buffer)))), 'abcdefg');
});

await check('a head that never comes is -8, and the request is stopped', async () => {
  const hand = handStream();
  const provider = new NetProvider({ stream: hand.stream, timeout: 25 });
  assert.equal(await provider.open('/example.com/silent', OPEN.read), STATUS.busy);
  assert.equal(hand.cancelled(), 1);
  const missing = handStream();
  const notThere = new NetProvider({ stream: missing.stream });
  const opening = notThere.open('/example.com/gone', OPEN.read);
  missing.start(404);
  assert.equal(await opening, STATUS.notFound, 'a 404 head is -2 without reading its body');
  assert.equal(missing.cancelled(), 1, 'and the body is not fetched');
});

await check('a host on this computer is reached over http, any other over https', () => {
  const provider = new NetProvider({ request: async () => ({ body: '' }) });
  assert.equal(provider.urlOf('/127.0.0.1:11434/api/tags'), 'http://127.0.0.1:11434/api/tags', 'a local model');
  assert.equal(provider.urlOf('/localhost:8080/x'), 'http://localhost:8080/x');
  assert.equal(provider.urlOf('/localhost'), 'http://localhost/');
  assert.equal(provider.urlOf('/app.localhost/x'), 'http://app.localhost/x');
  assert.equal(provider.urlOf('/[::1]:3000/x'), 'http://[::1]:3000/x');
  assert.equal(provider.urlOf('/example.com/x'), 'https://example.com/x');
  assert.equal(provider.urlOf('/127.0.0.1.example.com/x'), 'https://127.0.0.1.example.com/x', 'a name that only starts like one is not');
  assert.equal(provider.urlOf('/localhostile.com/x'), 'https://localhostile.com/x');
});

/* ------------------------------------------------------------------ report */

const failed = results.filter((result) => result.status === 'fail');

console.log('\nnet paces');
for (const result of results) {
  const label = result.status === 'ok' ? 'ok  ' : 'FAIL';
  console.log(`  ${label} net / ${result.name}`);
  if (result.error) {
    console.log(`       ${result.error.message.split('\n').join('\n       ')}`);
  }
}

console.log(`\n${results.length - failed.length} net checks passed, ${failed.length} failed`);

if (failed.length > 0) process.exitCode = 1;
