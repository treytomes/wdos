/**
 * `/dev/net`: a URL is a path, and a response body is the file.
 *
 * A program cannot type a URL into `open` — the ABI takes a path — so the path
 * is the URL. The first component is the host and the rest is the request path:
 * `/dev/net/example.com/docs/index.html` reads
 * `https://example.com/docs/index.html`, and `/dev/net/example.com` reads
 * `https://example.com/`. A `?` in the path is a query, because the path is
 * appended to the URL as it stands. A loopback host — `localhost`, a name under
 * it, `127.0.0.1` or `[::1]`, with or without a port — is reached over plain
 * `http`, because a server on the same computer, such as a local model, seldom
 * has a certificate: `/dev/net/127.0.0.1:11434/api/tags` reads
 * `http://127.0.0.1:11434/api/tags`.
 *
 * The transport is handed in by the page, so a pace drives this against a fake
 * and nothing here knows Tauri, `fetch` or a global. It is one of two shapes:
 *
 * - a **stream** (`http_stream`, TODO-TAURI.md section 4): the head arrives,
 *   then the body in chunks, as the server sends them. A read answers what has
 *   arrived, and waits only when nothing has, so a program reads a local
 *   model's tokens as they come. Closing the file early cancels the request.
 * - a **request** (`http_request`): one round trip, the whole body with the
 *   head. A read answers from the body at once.
 *
 * `open` waits for the head, and the ABI's pending convention is what lets a
 * kernel wait for it: `open` answers a promise, so the kernel is told `-1` and
 * asks again. A read that must wait for the next chunk answers a promise too.
 * A body over `limit` is `-5` rather than a session that grows until it dies:
 * at `open` when the whole body came with the head, and at the read that would
 * pass it when it streams. Seeking to the end waits for the whole body, since
 * the end is not known before. Writing, `mkdir` and `remove` are refused — this
 * device is read.
 *
 * A response's status is the answer's status: 2xx is the body, 404 and 410 are
 * `-2` because the name is not there, and anything else — including a transport
 * failure the bridge rejected with — is `-7`.
 *
 * A head that has not come in `timeout` milliseconds is `-8`: the bridge's own
 * default is thirty seconds, which is thirty seconds of a `(cat ...)` that a
 * program cannot tell from a machine that has stopped. The bridge is told to give
 * up at the same moment (`timeout_ms`), and the device answers whether or not it
 * listens: a transport that ignores the field, or one that never settles at all,
 * still gets the program its error. Once the head is in, a body may be slow — a
 * model can think for a minute before its first token — so a read waits up to
 * `idle` milliseconds for the next chunk before it is `-8`, and the request stays
 * open, so the next read waits on.
 *
 * A bridge that gives up first is `-8` too, because the wait ran out either way
 * and the bridge says which it was: `http_request` rejects with `{ timed_out,
 * message }`, and the error a request rejects with here carries that as
 * `timedOut`. A failure that was not the wait — a refused connection, a name that
 * does not resolve — stays `-7`, because it is still a request a program should
 * not retry unchanged. A body that breaks off part way is `-7` from then on.
 */

import { OPEN, SEEK, STATUS } from '../status.js';

/** @typedef {import('../vfs.js').Provider} Provider */

/**
 * The part of `http_request` this device uses: one request, one body.
 *
 * @typedef {(request: { url: string, timeout_ms?: number }) => Promise<{ status?: number, ok?: boolean, body?: string }>} Request
 */

/**
 * A response read as it arrives: `httpStream` in `src/os/native.js`.
 *
 * @typedef {object} BodyStream
 * @property {Promise<{ status?: number, ok?: boolean, body?: Uint8Array }>} head the status, once it arrives; `body` when the whole body came with it
 * @property {() => Promise<Uint8Array | null>} next the next chunk, or null at the end; rejects when the body broke off
 * @property {() => void} cancel stop the request
 */

/**
 * A transport that streams.
 *
 * @typedef {(request: { url: string, timeout_ms?: number }) => BodyStream} Stream
 */

/**
 * What a wait answers when it ran out.
 *
 * @type {unique symbol}
 */
const TIMED_OUT = Symbol('timed out');

/**
 * One open handle: the URL it read, the bytes it has so far, and where it is.
 *
 * @typedef {object} Open
 * @property {string} url the request's URL, for a check or a message
 * @property {'file' | 'directory'} kind what it was opened on
 * @property {number} flags bits from {@link OPEN}
 * @property {Uint8Array} data the body so far, in a buffer that grows
 * @property {number} length how many of `data`'s bytes are the body
 * @property {number} offset where the next read starts
 * @property {BodyStream | null} stream where the rest comes from
 * @property {boolean} done whether the body is all here
 * @property {number | null} failed the status every read answers once the body broke off
 * @property {Promise<void> | null} changed settles when the body next moves on, for the reads that wait
 * @property {(() => void) | null} moved settles `changed`
 */

/** The bytes a directory handle holds. */
const EMPTY = new Uint8Array(0);

/** Hosts on this computer, which are reached over `http`. */
const LOOPBACK = /^(localhost|[^:/]+\.localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/iu;

/**
 * Whether a failed request ran out of time rather than failing for its own
 * reason.
 *
 * The bridge says so: `http_request` rejects with `{ timed_out, message }` —
 * `reqwest::Error::is_timeout()` is the answer, and the page turns it into an
 * `Error` with `timedOut` on it (`httpFailure` in `src/os/native.js`), whether the
 * transport was the desktop's or `fetch`'s. So this reads a flag and never a word,
 * and a failure that does not say it ran out stays `-7`.
 *
 * @param {unknown} error what the request rejected with
 * @returns {boolean} true when the wait is what ended the request
 */
function ranOut(error) {
  return typeof error === 'object' && error !== null && /** @type {{ timedOut?: unknown }} */ (error).timedOut === true;
}

/**
 * The status a response means. `ok` is the bridge's own word for 2xx; the
 * statuses that matter are 404 and 410, which say the name is not there.
 *
 * @param {{ status?: number, ok?: boolean }} response what the bridge answered
 * @returns {number} {@link STATUS.ok}, or the status to answer instead
 */
function statusOf(response) {
  if (response.ok === true) return STATUS.ok;
  if (response.status === 404 || response.status === 410) return STATUS.notFound;
  return STATUS.invalid;
}

/**
 * The path as URL components: the mount's root is the empty list.
 *
 * @param {string} path a path the VFS normalized
 * @returns {string[] | null} the components, or null when the path is not a URL
 */
function componentsOf(path) {
  const trimmed = path.replace(/^\/+/, '');
  if (trimmed === '') return [];
  const parts = trimmed.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return null;
  return parts;
}

/**
 * A whole-body transport as a stream: the body comes with the head, and there
 * is nothing after it.
 *
 * @param {Request} request the transport
 * @returns {Stream} the same transport, as a stream
 */
export function streamOf(request) {
  return (options) => {
    /** @type {Promise<{ status?: number, ok?: boolean, body?: string }>} */
    let answer;
    try {
      answer = Promise.resolve(request(options));
    } catch (error) {
      answer = Promise.reject(error);
    }
    return {
      head: answer.then((response) => ({
        status: response.status,
        ok: response.ok,
        body: new TextEncoder().encode(response.body ?? ''),
      })),
      next: async () => null,
      cancel() {},
    };
  };
}

/**
 * Wait for a promise, but not longer than `ms`.
 *
 * @template T
 * @param {Promise<T>} promise what to wait for
 * @param {number} ms how long
 * @returns {Promise<T | typeof TIMED_OUT>} its value, or {@link TIMED_OUT}
 */
async function within(promise, ms) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** @type {Promise<typeof TIMED_OUT>} */
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A read-only device that reads a URL into a file.
 *
 * @implements {Provider}
 */
export class NetProvider {
  /** @type {Stream} */
  #stream;

  /** @type {string} */
  #scheme;

  /** @type {number} */
  #limit;

  /** @type {number} */
  #timeout;

  /** @type {number} */
  #idle;

  /** @type {Map<number, Open>} */
  #handles = new Map();

  #next = 1;

  /**
   * @param {object} options what the device reads through
   * @param {Stream} [options.stream] the `http_stream` call, which reads a body as it arrives
   * @param {Request} [options.request] the `http_request` call, when there is no stream
   * @param {string} [options.scheme='https'] the scheme every path means but a loopback host's
   * @param {number} [options.limit=4194304] the largest body this device will hold
   * @param {number} [options.timeout=10000] how long a head may take before the open is `-8`
   * @param {number} [options.idle=300000] how long a read waits for the next chunk before it is `-8`
   */
  constructor({ stream, request, scheme = 'https', limit = 4 * 1024 * 1024, timeout = 10_000, idle = 300_000 }) {
    if (stream === undefined && request === undefined) throw new TypeError('NetProvider needs a stream or a request');
    this.#stream = stream ?? streamOf(/** @type {Request} */ (request));
    this.#scheme = scheme;
    this.#limit = limit;
    this.#timeout = timeout;
    this.#idle = idle;
  }

  /** @returns {number} how many handles are open */
  get openHandles() {
    return this.#handles.size;
  }

  /**
   * The URL a path names.
   *
   * @param {string} path a path in the provider's namespace
   * @returns {string | null} the URL, or null when the path is not one
   */
  urlOf(path) {
    const parts = componentsOf(path);
    if (parts === null || parts.length === 0) return null;
    const host = /** @type {string} */ (parts[0]);
    const rest = parts.slice(1).join('/');
    const scheme = LOOPBACK.test(host) ? 'http' : this.#scheme;
    return `${scheme}://${host}/${rest}`;
  }

  /**
   * Open a URL: the request is made here, and its body is the file.
   *
   * @param {string} path absolute path in the provider's namespace
   * @param {number} [flags=OPEN.read] bits from {@link OPEN}
   * @returns {Promise<number>} a handle, or a negative {@link STATUS}
   */
  async open(path, flags = OPEN.read) {
    if ((flags & OPEN.write) !== 0) return STATUS.invalid;

    const parts = componentsOf(path);
    if (parts === null) return STATUS.invalid;
    if (parts.length === 0) {
      return this.#handle({
        url: '',
        kind: 'directory',
        flags,
        data: EMPTY,
        length: 0,
        offset: 0,
        stream: null,
        done: true,
        failed: null,
        changed: null,
        moved: null,
      });
    }

    const url = this.urlOf(path);
    if (url === null) return STATUS.invalid;

    /** @type {BodyStream} */
    let stream;
    /** @type {{ status?: number, ok?: boolean, body?: Uint8Array } | typeof TIMED_OUT} */
    let head;
    try {
      // The bridge is told the same deadline — `timeout_ms` is what the
      // desktop passes to `reqwest` — but the answer is this one either way,
      // because a transport that ignores the field or never settles would
      // otherwise hold a program's `cat` open for as long as it felt like.
      stream = this.#stream({ url, timeout_ms: this.#timeout });
      head = await within(stream.head, this.#timeout);
    } catch (error) {
      return ranOut(error) ? STATUS.busy : STATUS.invalid;
    }
    if (head === TIMED_OUT) {
      stream.cancel();
      return STATUS.busy;
    }

    const status = statusOf(head);
    if (status !== STATUS.ok) {
      stream.cancel();
      return status;
    }

    /** @type {Open} */
    const open = {
      url,
      kind: 'file',
      flags,
      data: EMPTY,
      length: 0,
      offset: 0,
      stream,
      done: false,
      failed: null,
      changed: null,
      moved: null,
    };
    if (head.body !== undefined) {
      // The whole body came with the head: there is nothing to wait for.
      if (head.body.length > this.#limit) return STATUS.noSpace;
      open.data = head.body;
      open.length = head.body.length;
      open.done = true;
    } else {
      this.#pump(open);
    }
    return this.#handle(open);
  }

  /**
   * Take the body's chunks as they arrive, into the handle's buffer, until it
   * ends, breaks off or passes the limit: a read then answers everything that
   * has come, at once, however many chunks that was.
   *
   * @param {Open} open the handle
   */
  #pump(open) {
    const stream = /** @type {BodyStream} */ (open.stream);
    const moved = () => {
      const settle = open.moved;
      open.changed = null;
      open.moved = null;
      settle?.();
    };
    const step = () => {
      stream.next().then(
        (chunk) => {
          if (chunk === null) open.done = true;
          else this.#append(open, chunk);
          moved();
          if (!open.done && open.failed === null) step();
        },
        () => {
          open.failed ??= STATUS.invalid;
          moved();
        },
      );
    };
    step();
  }

  /**
   * Remember one open handle.
   *
   * @param {Open} open what it was opened on and where it starts
   * @returns {number} its handle
   */
  #handle(open) {
    const handle = this.#next;
    this.#next += 1;
    this.#handles.set(handle, open);
    return handle;
  }

  /**
   * Add a chunk to the body, unless it would pass the limit, which ends the
   * request instead.
   *
   * @param {Open} open the handle
   * @param {Uint8Array} chunk the bytes that arrived
   */
  #append(open, chunk) {
    const length = open.length + chunk.length;
    if (length > this.#limit) {
      open.failed = STATUS.noSpace;
      open.stream?.cancel();
      return;
    }
    if (length > open.data.length) {
      const grown = new Uint8Array(Math.max(length, open.data.length * 2, 1024));
      grown.set(open.data.subarray(0, open.length));
      open.data = grown;
    }
    open.data.set(chunk, open.length);
    open.length = length;
  }

  /**
   * Wait for the body to move on: a chunk, its end, or its breaking off. A
   * read that gives up leaves the body coming for the next.
   *
   * @param {Open} open the handle
   * @returns {Promise<number | null>} null once it moved, or {@link STATUS.busy} when `idle` ran out first
   */
  async #more(open) {
    open.changed ??= new Promise((resolve) => {
      open.moved = () => resolve(undefined);
    });
    return (await within(open.changed, this.#idle)) === TIMED_OUT ? STATUS.busy : null;
  }

  /**
   * Close a handle, and stop its request if the body is still coming.
   *
   * @param {number} handle the handle to release
   * @returns {number} {@link STATUS.ok}, or {@link STATUS.badHandle}
   */
  close(handle) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    this.#handles.delete(handle);
    if (!open.done && open.failed === null) open.stream?.cancel();
    return STATUS.ok;
  }

  /**
   * Read body bytes at a handle's offset and advance it: what has arrived, at
   * once, or, when nothing past the offset has, the next chunk once it comes.
   * Zero bytes is the end.
   *
   * @param {number} handle the open handle
   * @param {Uint8Array} buffer destination; `buffer.length` is the capacity
   * @returns {number | Promise<number>} bytes read, or a negative {@link STATUS}
   */
  read(handle, buffer) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind === 'directory') return STATUS.isDirectory;

    const count = Math.min(buffer.length, Math.max(0, open.length - open.offset));
    if (count > 0 || buffer.length === 0) {
      if (count > 0) buffer.set(open.data.subarray(open.offset, open.offset + count));
      open.offset += count;
      return count;
    }
    if (open.failed !== null) return open.failed;
    if (open.done) return 0;
    return this.#more(open).then((status) => status ?? this.read(handle, buffer));
  }

  /**
   * Move a handle's offset from the start, the current position or the end.
   * The end is where the whole body ends, so seeking there waits for it.
   *
   * @param {number} handle the open handle
   * @param {number} offset signed displacement
   * @param {number} [whence=SEEK.start] one of {@link SEEK}
   * @returns {number | Promise<number>} the new absolute offset, or a negative {@link STATUS}
   */
  seek(handle, offset, whence = SEEK.start) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind === 'directory') return STATUS.isDirectory;
    if (!Number.isInteger(offset)) return STATUS.invalid;

    let base;
    if (whence === SEEK.start) base = 0;
    else if (whence === SEEK.current) base = open.offset;
    else if (whence === SEEK.end) {
      if (open.failed !== null) return open.failed;
      if (!open.done) return this.#more(open).then((status) => status ?? this.seek(handle, offset, whence));
      base = open.length;
    } else return STATUS.invalid;

    const next = base + offset;
    if (next < 0) return STATUS.invalid;
    open.offset = next;
    return next;
  }

  /**
   * There are no entries to list: a host is a URL a program already knows, not a
   * name the device could hand back.
   *
   * @param {number} handle a handle on the root
   * @param {number} index which entry
   * @param {Uint8Array} buffer destination for the name's bytes
   * @returns {number} name bytes written, zero at the end, or a negative {@link STATUS}
   */
  scan(handle, index, buffer) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind !== 'directory') return STATUS.notDirectory;
    if (!Number.isInteger(index) || index < 0) return STATUS.invalid;
    if (index > 1) return STATUS.ok;

    const name = index === 0 ? '.' : '..';
    const bytes = new TextEncoder().encode(name);
    const count = Math.min(bytes.length, buffer.length);
    buffer.set(bytes.subarray(0, count));
    return count;
  }

  /**
   * @param {number} _handle the handle to write to
   * @param {Uint8Array} _bytes what to write
   * @returns {number} `-7`: this device is read
   */
  write(_handle, _bytes) {
    return STATUS.invalid;
  }

  /**
   * @param {string} _path what to make
   * @returns {number} `-7`: a URL is not made
   */
  mkdir(_path) {
    return STATUS.invalid;
  }

  /**
   * @param {string} _path what to remove
   * @returns {number} `-7`: a URL is not removed
   */
  remove(_path) {
    return STATUS.invalid;
  }
}
