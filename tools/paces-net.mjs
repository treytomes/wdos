/**
 * Net-device paces: a URL read through `/dev/net` with a fake `http_request`,
 * and any request made through a connection folder (`clone`, `ctl`,
 * `postbody`, `body`, `status`, `headers`, after Plan 9's webfs).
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
import {readFileSync} from 'node:fs';
import { DEVICES } from '../src/fs/providers/console.js';
import { beginCheck } from './paces-control.mjs';

import { MemoryProvider } from '../src/fs/providers/memory.js';
import { NetProvider } from '../src/fs/providers/net.js';
import { createRoot } from '../src/fs/root.js';
import { Vfs } from '../src/fs/vfs.js';
import { OPEN, SEEK, STATUS } from '../src/fs/status.js';
import { Host, Memory, SYSCALL } from '../src/os/index.js';
import { httpFailure, httpRequest, httpStream } from '../src/os/native.js';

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
  const finish = beginCheck(`net / ${name}`);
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
  assert.deepEqual(devices, [...DEVICES, 'snd', 'clipboard', 'toast', 'hash', 'inflate', 'net'], 'and `dir /dev` shows it beside the devices');

  assert.deepEqual(await list(vfs, '/dev/net'), ['clone'], 'the root lists clone and no host: a host is a URL, not a name');

  const bare = createRoot();
  assert.deepEqual(await list(bare, '/dev'), [...DEVICES, 'snd', 'clipboard', 'toast', 'hash', 'inflate'], 'a machine without a bridge lists only its devices');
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

/* ------------------------------------------------------- connection folders */

/**
 * A transport that keeps every request whole, and answers what the pace says.
 *
 * @param {{ status?: number, headers?: [string, string][] | Record<string, string>, body?: string }} [answer] what every request answers
 * @returns {{ asked: import('../src/fs/providers/net.js').NetRequest[], request: import('../src/fs/providers/net.js').Request }} the transport
 */
function keeper(answer = {}) {
  /** @type {import('../src/fs/providers/net.js').NetRequest[]} */
  const asked = [];
  return {
    asked,
    request: async (options) => {
      asked.push(options);
      const status = answer.status ?? 200;
      return { status, ok: status >= 200 && status < 300, headers: answer.headers, body: answer.body ?? '' };
    },
  };
}

/**
 * Write text to a handle.
 *
 * @param {NetProvider} provider the device
 * @param {number} handle where
 * @param {string} words what
 * @returns {number} what the write answered
 */
const say = (provider, handle, words) => /** @type {number} */ (provider.write(handle, bytes(words)));

/**
 * Read a handle to its end, as text.
 *
 * @param {NetProvider} provider the device
 * @param {number} handle where
 * @returns {Promise<string>} what it read
 */
async function readAll(provider, handle) {
  let out = '';
  const buffer = new Uint8Array(64);
  for (;;) {
    const count = await provider.read(handle, buffer);
    assert.ok(count >= 0, `a read answered ${String(count)}`);
    if (count === 0) return out;
    out += text(buffer.subarray(0, count));
  }
}

const BOTH = OPEN.read | OPEN.write;

await check('clone makes a numbered folder, and its ctl reads the number', async () => {
  const { request } = keeper();
  const vfs = new Vfs().mount('/', new MemoryProvider({ now: () => 0 })).mount('/dev/net', new NetProvider({ request }));

  const first = await vfs.open('/dev/net/clone', BOTH);
  assert.ok(first >= 0, 'clone opens');
  const buffer = new Uint8Array(8);
  const count = /** @type {number} */ (await vfs.read(/** @type {number} */ (first), buffer));
  assert.equal(text(buffer.subarray(0, count)), '1', 'and reads its number, with no newline');
  assert.deepEqual(await list(vfs, '/dev/net'), ['clone', '1'], 'the root lists the folder');
  assert.deepEqual(await list(vfs, '/dev/net/1'), ['ctl', 'postbody', 'body', 'status', 'headers'], 'and the folder its files');

  const second = await vfs.open('/dev/net/clone', BOTH);
  const again = /** @type {number} */ (await vfs.read(/** @type {number} */ (second), buffer));
  assert.equal(text(buffer.subarray(0, again)), '2', 'each clone is a connection of its own');

  assert.equal(await vfs.close(/** @type {number} */ (first)), STATUS.ok);
  assert.equal(await vfs.open('/dev/net/1', OPEN.read), STATUS.notFound, 'a folder goes with its last handle');
  const third = await vfs.open('/dev/net/clone', BOTH);
  const next = /** @type {number} */ (await vfs.read(/** @type {number} */ (third), buffer));
  assert.equal(text(buffer.subarray(0, next)), '3', 'and its number is not given out again');

  const ctl = await vfs.open('/dev/net/2/ctl', OPEN.read);
  const named = /** @type {number} */ (await vfs.read(/** @type {number} */ (ctl), buffer));
  assert.equal(text(buffer.subarray(0, named)), '2', 'a ctl opened by its path is the same connection');
});

await check('ctl says the method, URL and headers, and postbody the body', async () => {
  const net = keeper({ status: 201, body: 'made' });
  const provider = new NetProvider({ request: net.request });
  const ctl = /** @type {number} */ (provider.open('/clone', BOTH));

  assert.equal(say(provider, ctl, 'url http://localhost:11434/api/generate\nrequest POST\n'), 53, 'a write of two commands takes every byte');
  assert.equal(say(provider, ctl, 'header content-type: application/json\r\n\n  header X-Trace:  a b  \nheader x-trace: c'), 82, 'CRLF, blank lines and a missing last newline are all fine');
  assert.equal(say(provider, ctl, 'timeout 2500\nidle 60000'), 23);

  const post = /** @type {number} */ (provider.open('/1/postbody', OPEN.write | OPEN.create | OPEN.truncate));
  assert.ok(post >= 0, 'postbody opens as an output file opens');
  assert.equal(say(provider, post, '{"model":'), 9);
  assert.equal(say(provider, post, '"llama3"}'), 9, 'and every write is appended');
  assert.equal(provider.close(post), STATUS.ok);

  const body = await provider.open('/1/body', OPEN.read);
  assert.ok(body >= 0, 'opening body sends the request');
  assert.equal(net.asked.length, 1);
  const asked = /** @type {import('../src/fs/providers/net.js').NetRequest} */ (net.asked[0]);
  assert.deepEqual(
    { ...asked, body: text(/** @type {Uint8Array} */ (asked.body)) },
    {
      url: 'http://localhost:11434/api/generate',
      timeout_ms: 2500,
      idle_ms: 60000,
      method: 'POST',
      headers: [
        ['content-type', 'application/json'],
        ['X-Trace', 'a b'],
        ['x-trace', 'c'],
      ],
      body: '{"model":"llama3"}',
    },
    'the request is what the files said: a header given twice is sent twice, in order',
  );
  assert.equal(await readAll(provider, body), 'made');

  const status = /** @type {number} */ (provider.open('/1/status', OPEN.read));
  assert.equal(await readAll(provider, status), '201 Created', 'status is the code and its reason');
});

await check('a folder that says only a URL sends a GET with no body', async () => {
  const net = keeper({ body: 'page' });
  const provider = new NetProvider({ request: net.request });
  const ctl = /** @type {number} */ (provider.open('/clone', BOTH));
  say(provider, ctl, 'url https://example.com/x?y=1');
  const body = await provider.open('/1/body', OPEN.read);
  assert.equal(await readAll(provider, /** @type {number} */ (body)), 'page');
  assert.deepEqual(net.asked, [{ url: 'https://example.com/x?y=1', timeout_ms: 10_000, method: 'GET' }]);
});

await check('a ctl write is taken whole or not at all, and an unknown line is refused', async () => {
  const net = keeper();
  const provider = new NetProvider({ request: net.request });
  const ctl = /** @type {number} */ (provider.open('/clone', BOTH));

  /** @type {[string, string][]} */
  const refused = [
    ['urll https://example.com/', 'a command the device does not know'],
    ['url ftp://example.com/', 'a URL that is not http or https'],
    ['url example.com', 'a URL with no scheme'],
    ['request GET POST', 'a method that is not one token'],
    ['request', 'a method left out'],
    ['header no-colon', 'a header with no colon'],
    ['header bad name: x', 'a header name that is not a token'],
    ['header Host: example.org', 'host, which the URL sets'],
    ['header Content-Length: 4', 'content-length, which the body sets'],
    ['header transfer-encoding: chunked', 'transfer-encoding'],
    ['header connection: close', 'connection'],
    ['timeout 0', 'a timeout of nothing'],
    ['timeout soon', 'a timeout that is not a number'],
    ['idle 99999999999', 'an idle past a day'],
  ];
  for (const [line, why] of refused) assert.equal(say(provider, ctl, line), STATUS.invalid, `-7: ${why}`);
  assert.equal(provider.write(ctl, Uint8Array.from([0x75, 0x72, 0x6c, 0x20, 0xff])), STATUS.invalid, '-7: text that is not UTF-8');

  assert.equal(say(provider, ctl, 'url https://example.com/\nfrob\n'), STATUS.invalid, 'a good line beside a bad one');
  assert.equal(await provider.open('/1/body', OPEN.read), STATUS.invalid, 'is not taken either: there is still no URL, so body is -7');
  assert.equal(net.asked.length, 0, 'and nothing was sent');

  const readOnly = /** @type {number} */ (provider.open('/clone', OPEN.read));
  assert.equal(say(provider, readOnly, 'url https://example.com/'), STATUS.invalid, '-7: a ctl opened only to read');
  const writeOnly = /** @type {number} */ (provider.open('/clone', OPEN.write));
  assert.equal(provider.read(writeOnly, new Uint8Array(4)), STATUS.invalid, '-7: a ctl opened only to write');
});

await check('url and request given again replace, header adds', async () => {
  const net = keeper();
  const provider = new NetProvider({ request: net.request });
  const ctl = /** @type {number} */ (provider.open('/clone', BOTH));
  say(provider, ctl, 'url https://a.example/\nrequest PUT\nheader a: 1');
  say(provider, ctl, 'url https://b.example/\nrequest PATCH\nheader a: 2');
  await provider.open('/1/body', OPEN.read);
  const asked = /** @type {import('../src/fs/providers/net.js').NetRequest} */ (net.asked[0]);
  assert.equal(asked.url, 'https://b.example/');
  assert.equal(asked.method, 'PATCH', 'any method is a line like any other');
  assert.deepEqual(asked.headers, [
    ['a', '1'],
    ['a', '2'],
  ]);
});

await check('the request goes once: after body opens, ctl and postbody are closed to it', async () => {
  const provider = new NetProvider({ request: keeper().request });
  const ctl = /** @type {number} */ (provider.open('/clone', BOTH));
  const post = /** @type {number} */ (provider.open('/1/postbody', OPEN.write));
  say(provider, ctl, 'url https://example.com/');
  const body = await provider.open('/1/body', OPEN.read);
  assert.ok(body >= 0);
  assert.equal(say(provider, ctl, 'header a: b'), STATUS.invalid, '-7: a command after the request went');
  assert.equal(say(provider, post, 'late'), STATUS.invalid, '-7: a body written after it went');
  assert.equal(provider.open('/1/postbody', OPEN.write), STATUS.invalid, '-7: postbody cannot be opened again');
  assert.equal(await provider.open('/1/body', OPEN.read), STATUS.invalid, '-7: body opens once');
});

await check('postbody is written, never read, and truncate starts it again', async () => {
  const net = keeper();
  const provider = new NetProvider({ request: net.request, limit: 8 });
  const ctl = /** @type {number} */ (provider.open('/clone', BOTH));
  say(provider, ctl, 'url https://example.com/\nrequest POST');
  assert.equal(provider.open('/1/postbody', OPEN.read), STATUS.invalid, '-7: opened to read');

  const post = /** @type {number} */ (provider.open('/1/postbody', OPEN.write));
  assert.equal(say(provider, post, 'first'), 5);
  assert.equal(provider.read(post, new Uint8Array(4)), STATUS.invalid, '-7: read');
  assert.equal(say(provider, post, 'more'), STATUS.noSpace, '-5: past the device\'s limit');
  provider.close(post);

  const again = /** @type {number} */ (provider.open('/1/postbody', OPEN.write | OPEN.create | OPEN.truncate));
  assert.equal(say(provider, again, 'second'), 6, 'an open with truncate starts it again');
  provider.close(again);
  await provider.open('/1/body', OPEN.read);
  assert.equal(text(/** @type {Uint8Array} */ (net.asked[0]?.body)), 'second');
});

await check('a folder\'s body opens on any status, and status and headers say it', async () => {
  const net = keeper({
    status: 404,
    headers: [
      ['Content-Type', 'application/json'],
      ['set-cookie', 'a=1'],
      ['set-cookie', 'b=2'],
    ],
    body: '{"error":"no model"}',
  });
  const provider = new NetProvider({ request: net.request });
  const ctl = /** @type {number} */ (provider.open('/clone', BOTH));
  say(provider, ctl, 'url http://localhost:11434/api/generate');
  assert.equal(provider.open('/1/status', OPEN.read), STATUS.invalid, '-7: status before the head has come');
  assert.equal(provider.open('/1/headers', OPEN.read), STATUS.invalid, '-7: headers too');

  const body = await provider.open('/1/body', OPEN.read);
  assert.ok(body >= 0, 'a 404 opens the body, which says what went wrong');
  assert.equal(await readAll(provider, /** @type {number} */ (body)), '{"error":"no model"}');
  assert.equal(await readAll(provider, /** @type {number} */ (provider.open('/1/status', OPEN.read))), '404 Not Found');
  assert.equal(
    await readAll(provider, /** @type {number} */ (provider.open('/1/headers', OPEN.read))),
    'content-type: application/json\nset-cookie: a=1\nset-cookie: b=2\n',
    'every header, in order, names in lower case, one that came twice there twice',
  );
  assert.equal(provider.open('/1/status', OPEN.write), STATUS.invalid, '-7: status is read');

  const odd = new NetProvider({ request: keeper({ status: 299, headers: { server: 'x' } }).request });
  const other = /** @type {number} */ (odd.open('/clone', BOTH));
  say(odd, other, 'url https://example.com/');
  await odd.open('/1/body', OPEN.read);
  assert.equal(await readAll(odd, /** @type {number} */ (odd.open('/1/status', OPEN.read))), '299', 'a code with no standard reason is the code alone');
  assert.equal(await readAll(odd, /** @type {number} */ (odd.open('/1/headers', OPEN.read))), 'server: x\n', 'and headers as a map are taken too');
});

await check('a folder that fails says so at body, and a refused body is not tried again', async () => {
  const refused = new NetProvider({
    request: async () => {
      throw new Error('request failed: connection refused');
    },
  });
  const ctl = /** @type {number} */ (refused.open('/clone', BOTH));
  say(refused, ctl, 'url http://localhost:9/');
  assert.equal(await refused.open('/1/body', OPEN.read), STATUS.invalid, '-7: the request failed for its own reason');
  assert.equal(refused.open('/1/status', OPEN.read), STATUS.invalid, 'and there is no status to read');
  assert.equal(await refused.open('/1/body', OPEN.read), STATUS.invalid, 'nor a second try on the same folder');
  assert.equal(refused.openConnections, 1, 'whose ctl still holds it');

  const hand = handStream();
  const slow = new NetProvider({ stream: hand.stream });
  const quick = /** @type {number} */ (slow.open('/clone', BOTH));
  say(slow, quick, 'url https://example.com/\ntimeout 25');
  assert.equal(await slow.open('/1/body', OPEN.read), STATUS.busy, '-8: ctl\'s timeout is the head\'s deadline');
  assert.equal(hand.cancelled(), 1, 'and the request is stopped');
});

await check('a connection lives while any handle on it is open', async () => {
  const hand = handStream();
  const provider = new NetProvider({ stream: hand.stream });
  const ctl = /** @type {number} */ (provider.open('/clone', BOTH));
  say(provider, ctl, 'url https://example.com/tokens');
  const opening = provider.open('/1/body', OPEN.read);
  await quiet();
  hand.start();
  const body = /** @type {number} */ (await opening);
  assert.equal(provider.close(ctl), STATUS.ok);
  assert.equal(provider.openConnections, 1, 'body holds the folder once ctl is closed');
  const status = /** @type {number} */ (provider.open('/1/status', OPEN.read));
  assert.ok(status >= 0, 'so its files still open');

  hand.send('first');
  assert.equal(await provider.read(body, new Uint8Array(16)), 5);
  assert.equal(provider.close(body), STATUS.ok);
  assert.equal(hand.cancelled(), 1, 'closing body before its end stops the request, since body opens once');
  assert.equal(provider.openConnections, 1, 'though status still holds the folder');
  provider.close(status);
  assert.equal(provider.openConnections, 0, 'and the last handle lets it go');
  assert.equal(provider.openHandles, 0);

  const early = new NetProvider({ stream: handStream().stream });
  const gone = /** @type {number} */ (early.open('/clone', BOTH));
  say(early, gone, 'url https://example.com/');
  early.close(gone);
  assert.equal(await early.open('/1/body', OPEN.read), STATUS.notFound, '-2: closing ctl first ended the connection');
});

await check('letting a folder go while its head is awaited stops the request', async () => {
  const hand = handStream();
  const provider = new NetProvider({ stream: hand.stream });
  const ctl = /** @type {number} */ (provider.open('/clone', BOTH));
  say(provider, ctl, 'url http://localhost:11434/api/generate');
  const opening = provider.open('/1/body', OPEN.read);
  await quiet();
  assert.equal(provider.close(ctl), STATUS.ok);
  assert.equal(hand.cancelled(), 1, 'a model still loading is told to stop');
  assert.equal(provider.openConnections, 0, 'and the folder goes at once');
  hand.start();
  assert.equal(await opening, STATUS.notFound, '-2: the open that waited finds no folder');
  assert.equal(provider.openHandles, 0, 'and leaves no handle behind');
});

await check('at most so many connections are open, shorthand files included', async () => {
  const provider = new NetProvider({ request: keeper({ body: 'x' }).request, connections: 2 });
  const one = /** @type {number} */ (provider.open('/clone', BOTH));
  const page = await provider.open('/example.com', OPEN.read);
  assert.ok(page >= 0, 'a shorthand file is a connection too');
  assert.deepEqual(provider.openConnections, 2);
  assert.equal(provider.open('/clone', BOTH), STATUS.noSpace, '-5: one past the most');
  assert.equal(await provider.open('/example.com', OPEN.read), STATUS.noSpace, 'for a shorthand path as well');
  provider.close(one);
  assert.ok(/** @type {number} */ (provider.open('/clone', BOTH)) >= 0, 'and closing one makes room');
});

await check('clone and numbers are the device\'s own, never hosts', async () => {
  const net = keeper();
  const provider = new NetProvider({ request: net.request });
  assert.equal(provider.urlOf('/clone'), null);
  assert.equal(provider.urlOf('/42/x'), null);
  assert.equal(provider.open('/7', OPEN.read), STATUS.notFound, '-2: a folder that is not open');
  assert.equal(provider.open('/07', OPEN.read), STATUS.notFound, 'and digits that are not a folder\'s name');
  assert.equal(provider.open('/clone/x', OPEN.read), STATUS.notDirectory, '-3: clone is a file');
  const ctl = /** @type {number} */ (provider.open('/clone', BOTH));
  assert.equal(provider.open('/1/nothing', OPEN.read), STATUS.notFound, '-2: a file a folder does not have');
  assert.equal(provider.open('/1/ctl/x', OPEN.read), STATUS.notDirectory);
  assert.equal(provider.open('/1', OPEN.write), STATUS.isDirectory, '-4: a folder is not written');
  assert.equal(provider.read(/** @type {number} */ (provider.open('/1', OPEN.read)), new Uint8Array(2)), STATUS.isDirectory);
  provider.close(ctl);
  assert.equal(net.asked.length, 0, 'and none of it asked the network anything');
});

await check('a connection is made and read through a machine\'s own syscalls', async () => {
  const net = keeper({ body: 'generated' });
  const vfs = new Vfs().mount('/', new MemoryProvider({ now: () => 0 })).mount('/dev/net', new NetProvider({ request: net.request }));
  const memory = new Memory();
  const machine = new Host({ memory, terminal: { print() {}, clear() {} }, vfs });

  memory.writeBytes(0x100, [...bytes('/dev/net/clone'), 0]);
  const ctl = machine.syscall(SYSCALL.open, 0x100, BOTH);
  assert.ok(ctl >= 0, 'clone opens at once: making a folder asks nothing of the network');
  assert.equal(machine.syscall(SYSCALL.read, ctl, 0x200, 16), 1);
  assert.equal(text(memory.readBytes(0x200, 1)), '1');

  const command = bytes('url http://localhost:11434/api/generate\nrequest POST\n');
  memory.writeBytes(0x300, [...command]);
  assert.equal(machine.syscall(SYSCALL.write_file, ctl, 0x300, command.length), command.length, 'write_file gives ctl its commands');

  memory.writeBytes(0x100, [...bytes('/dev/net/1/body'), 0]);
  assert.equal(machine.syscall(SYSCALL.open, 0x100, OPEN.read), STATUS.pending, 'body sends, so the kernel is told to ask again');
  await quiet();
  const body = machine.syscall(SYSCALL.open, 0x100, OPEN.read);
  assert.ok(body >= 0, 'and the retry finds it');
  const count = machine.syscall(SYSCALL.read, body, 0x200, 64);
  assert.equal(text(memory.readBytes(0x200, count)), 'generated');
  assert.equal(net.asked[0]?.method, 'POST');
});

/* ------------------------------------------------------------------ report */
await check('native body idle failures preserve busy classification and never masquerade as EOF', async () => {
  for(const timedOut of [true,false]) {
    let chunks=0,cancelled=0;
    const provider=new NetProvider({stream:()=>({
      head:Promise.resolve({status:200}),
      next:async()=>{
        if(chunks++===0)return bytes('partial');
        throw httpFailure({timed_out:timedOut,message:'canned native body failure'});
      },
      cancel:()=>{cancelled++;},
    })});
    const ctl=/** @type {number} */(provider.open('/clone',BOTH));
    assert.ok(provider.write(ctl,bytes('url https://example.com/\n'))>0);
    const body=await provider.open('/1/body',OPEN.read);assert.ok(body>=0);
    await quiet();
    const buffer=new Uint8Array(32);
    assert.equal(await provider.read(body,buffer),7);
    assert.equal(text(buffer.subarray(0,7)),'partial');
    const expected=timedOut?STATUS.busy:STATUS.invalid;
    assert.equal(await provider.read(body,buffer),expected);
    assert.equal(await provider.read(body,buffer),expected,'terminal native failure is not EOF or a transient local idle wait');
    assert.equal(await provider.seek(body,0,SEEK.end),expected);
    provider.close(body);provider.close(ctl);
    assert.equal(cancelled,1);assert.equal(provider.openConnections,0);assert.equal(provider.openHandles,0);
  }
});

await check('redirect controls are opt-in, atomic and forwarded to trusted transports', async () => {
  /** @type {import('../src/fs/providers/net.js').NetRequest[]} */
  const asked = [];
  const provider = new NetProvider({ request: Object.assign(async (/** @type {import('../src/fs/providers/net.js').NetRequest} */ request) => {
    asked.push(request); return { status: 200, body: 'ok' };
  }, {redirectError:true}) });
  for (const mode of ['default', 'error', 'follow']) {
    const ctl = /** @type {number} */ (provider.open('/clone', BOTH));
    const id = new Uint8Array(32), n = provider.read(ctl, id);
    const folder = '/'+text(id.subarray(0, /** @type {number} */ (n)));
    assert.ok(provider.write(ctl, bytes('url https://example.com/old\n')) > 0);
    assert.equal(provider.write(ctl, bytes('url https://example.com/wrong\nredirect invalid\n')), STATUS.invalid);
    if (mode !== 'default') {
      assert.ok(provider.write(ctl, bytes('redirect error\n')) > 0);
      if (mode === 'follow') assert.ok(provider.write(ctl, bytes('redirect follow\n')) > 0);
    }
    const body = await provider.open(folder+'/body', OPEN.read);
    assert.ok(body >= 0);
    assert.equal(asked.at(-1)?.url, 'https://example.com/old');
    assert.equal(asked.at(-1)?.redirect, mode === 'error' ? 'error' : undefined);
    assert.equal(provider.write(ctl, bytes('redirect follow\n')), STATUS.invalid, 'sent requests cannot change policy');
    provider.close(body); provider.close(ctl);
  }
  assert.equal(provider.openConnections, 0);
  assert.equal(provider.openHandles, 0);
});

await check('redirect refusal rejects redirect heads without exposing bodies and preserves ordinary status handling', async () => {
  for (const code of [301, 302, 303, 307, 308, 304, 404]) {
    for (const refuse of [false, true]) {
      let cancelled = 0;
      const provider = new NetProvider({ stream: Object.assign((/** @type {import('../src/fs/providers/net.js').NetRequest} */ request) => {
        assert.equal(request.redirect, refuse ? 'error' : undefined);
        return { head: Promise.resolve({status:code}), next: async () => null, cancel: () => {cancelled++;} };
      }, {redirectError:true}) });
      const ctl = /** @type {number} */ (provider.open('/clone', BOTH));
      assert.ok(provider.write(ctl, bytes('url https://example.com/\n'+(refuse?'redirect error\n':''))) > 0);
      const body = await provider.open('/1/body', OPEN.read);
      const redirect = [301,302,303,307,308].includes(code);
      if (refuse && redirect) {
        assert.equal(body, STATUS.invalid);
        assert.equal(cancelled, 1);
      } else { assert.ok(body >= 0); provider.close(body); }
      provider.close(ctl);
      assert.equal(provider.openConnections, 0);
      assert.equal(provider.openHandles, 0);
    }
  }
});

await check('redirect native commands fail closed on old backends without ordinary-command fallback', async () => {
  let dispatched = 0;
  const old = new NetProvider({request:async()=>{dispatched++;return {status:200,body:'ok'};}});
  const ctl = /** @type {number} */ (old.open('/clone',BOTH));
  assert.equal(old.write(ctl,bytes('url https://example.com/\nredirect error\n')),STATUS.invalid);
  assert.equal(await old.open('/1/body',OPEN.read),STATUS.invalid);
  old.close(ctl);
  assert.equal(dispatched,0,'an old transport cannot silently ignore the policy');
  const names = ['__TAURI__','__TAURI_INTERNALS__'];
  const saved = names.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
  /** @type {string[]} */
  const calls = [];
  class Channel { onmessage = (/** @type {unknown} */ _message) => {}; }
  Object.defineProperty(globalThis,'__TAURI_INTERNALS__',{value:{},configurable:true});
  Object.defineProperty(globalThis,'__TAURI__',{value:{core:{Channel,
    invoke: async (/** @type {string} */ command, /** @type {any} */ args) => {
      calls.push(command);
      if (command.endsWith('_no_redirect')) throw new Error('unknown native command');
      if (command === 'http_request') return {status:200,ok:true,headers:{},body:'ok'};
      if (command === 'http_stream') {
        queueMicrotask(()=>{args.channel.onmessage({event:'start',status:200,ok:true,headers:[]});
          args.channel.onmessage({event:'end'});});
      }
    }}},configurable:true});
  try {
    await assert.rejects(httpRequest({url:'https://example.com/',redirect:'error'}), /unknown native command/u);
    assert.deepEqual(calls,['http_request_no_redirect']);
    const stream = httpStream({url:'https://example.com/',redirect:'error'});
    await assert.rejects(stream.head,/unknown native command/u);
    await assert.rejects(stream.next(),/unknown native command/u);
    stream.cancel();
    assert.deepEqual(calls,['http_request_no_redirect','http_stream_no_redirect']);
    assert.equal((await httpRequest({url:'https://example.com/'})).status,200);
    const ordinary = httpStream({url:'https://example.com/'});
    assert.equal((await ordinary.head).status,200); assert.equal(await ordinary.next(),null);
    assert.deepEqual(calls,['http_request_no_redirect','http_stream_no_redirect','http_request','http_stream']);
  } finally {
    for (let i=0;i<names.length;i++) {
      const name = /** @type {string} */ (names[i]), descriptor = saved[i];
      if(descriptor) Object.defineProperty(globalThis,name,descriptor); else Reflect.deleteProperty(globalThis,name);
    }
  }
});

await check('redirect opt-in reaches browser fetch while default requests retain existing options', async () => {
  const originalFetch = globalThis.fetch;
  /** @type {(RequestInit | undefined)[]} */
  const options = [];
  globalThis.fetch = async (_url, init) => { options.push(init); return new Response('ok'); };
  try {
    await httpRequest({url:'https://example.com/'});
    await httpRequest({url:'https://example.com/',redirect:'follow'});
    await httpRequest({url:'https://example.com/',redirect:'error'});
    assert.deepEqual(options.map(o=>o?.redirect),[undefined,undefined,'error']);
    await assert.rejects(httpRequest({url:'https://example.com/',redirect:/** @type {any} */ ('invalid')}), /invalid HTTP redirect mode/u);
    assert.equal(options.length,3);
  } finally {globalThis.fetch=originalFetch;}
});

await check('redirect-aware native streams retain byte uploads and cancellation without policy downgrade', async () => {
  const names = ['__TAURI__','__TAURI_INTERNALS__'];
  const saved = names.map(name=>Object.getOwnPropertyDescriptor(globalThis,name));
  /** @type {{command:string,args:any}[]} */
  const calls = [];
  /** @type {() => void} */
  let finish = () => {};
  class Channel { onmessage = (/** @type {unknown} */ _message) => {}; }
  Object.defineProperty(globalThis,'__TAURI_INTERNALS__',{value:{},configurable:true});
  Object.defineProperty(globalThis,'__TAURI__',{value:{core:{Channel,
    invoke: async (/** @type {string} */ command, /** @type {any} */ args) => {
      calls.push({command,args});
      if(command === 'http_request_no_redirect') return {status:200,ok:true,headers:{},body:'ok'};
      if(command === 'http_stream_no_redirect') {
        queueMicrotask(()=>{args.channel.onmessage({event:'start',status:200,ok:true,headers:[]});
          args.channel.onmessage(new Uint8Array([1,2]));});
        return new Promise(resolve=>{finish=()=>resolve(undefined);});
      }
      if(command === 'http_cancel') finish?.();
    }}},configurable:true});
  try {
    assert.equal(httpRequest.redirectError,true); assert.equal(httpStream.redirectError,true);
    const request = {url:'https://example.com/',redirect:/** @type {const} */ ('error'),body:new Uint8Array([0,255])};
    assert.equal((await httpRequest(request)).status,200);
    const stream = httpStream(request);
    assert.equal((await stream.head).status,200);
    assert.deepEqual(await stream.next(),new Uint8Array([1,2]));
    stream.cancel();stream.cancel();await quiet();
    assert.equal(await stream.next(),null);
    assert.deepEqual(calls.map(c=>c.command),['http_request_no_redirect','http_stream_no_redirect','http_cancel']);
    assert.deepEqual(calls[0]?.args.request.body,[0,255]);
    assert.deepEqual(calls[1]?.args.request.body,[0,255]);
    assert.equal(Object.hasOwn(calls[0]?.args.request,'redirect'),false);
    assert.equal(Object.hasOwn(calls[1]?.args.request,'redirect'),false);
    assert.equal(calls[2]?.args.id,calls[1]?.args.id);
    const invalid = httpStream({url:'https://example.com/',redirect:/** @type {any} */ ('invalid')});
    await assert.rejects(invalid.head,/invalid HTTP redirect mode/u);
    assert.equal(calls.length,3);
  } finally {
    finish?.();
    for(let i=0;i<names.length;i++) {
      const name=/** @type {string} */(names[i]), descriptor=saved[i];
      if(descriptor)Object.defineProperty(globalThis,name,descriptor);else Reflect.deleteProperty(globalThis,name);
    }
  }
});

await check('redirect native handlers have generated permissions granted only to the main window', () => {
  const source=readFileSync(new URL('../src-tauri/src/lib.rs',import.meta.url),'utf8');
  const build=readFileSync(new URL('../src-tauri/build.rs',import.meta.url),'utf8');
  const capability=JSON.parse(readFileSync(new URL('../src-tauri/capabilities/default.json',import.meta.url),'utf8'));
  const handler=/generate_handler!\[([\s\S]*?)\]/u.exec(source)?.[1]??'';
  const registered=handler.split(',').map(s=>s.trim()).filter(Boolean);
  const declared=[...( /AppManifest::new\(\)\.commands\(&\[([\s\S]*?)\]/u.exec(build)?.[1]??'')
    .matchAll(/"([a-z_]+)"/gu)].map(m=>m[1]);
  assert.deepEqual([...registered].sort(),[...declared].sort(),'all custom handlers must appear in the permission manifest');
  assert.deepEqual(capability.windows,['main']);
  assert.equal(capability.remote,undefined,'no new remote-origin permission');
  for(const permission of capability.permissions) {
    if(permission.startsWith('allow-'))assert.ok(declared.includes(permission.slice(6).replaceAll('-','_')),
      `${permission} must refer to a declared app command`);
  }
  for(const name of ['http_request_no_redirect','http_stream_no_redirect']) {
    assert.match(handler,new RegExp(`\\b${name}\\b`,'u'));
    assert.ok(build.includes(`"${name}"`),`${name} must generate an app command permission`);
    assert.ok(capability.permissions.includes('allow-'+name.replaceAll('_','-')),
      `${name} must be granted to the main window`);
  }
});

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
