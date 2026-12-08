/**
 * `/dev/net`: a URL is a path, and a response body is the file.
 *
 * A program cannot type a URL into `open` — the ABI takes a path — so the path
 * is the URL. The first component is the host and the rest is the request path:
 * `/dev/net/example.com/docs/index.html` reads
 * `https://example.com/docs/index.html`, and `/dev/net/example.com` reads
 * `https://example.com/`. A `?` in the path is a query, because the path is
 * appended to the URL as it stands.
 *
 * One `http_request` is handed in by the page, so a pace drives this against a
 * fake transport and nothing here knows Tauri, `fetch` or a global. The request
 * is one round trip per open, and the ABI's pending convention is what lets a
 * kernel wait for it: `open` answers a promise, so the kernel is told `-1` and
 * asks again.
 *
 * The bridge answers a body and no offsets, so the whole body is read at `open`
 * and the handle serves it from there: reads, seeks and the end of the file cost
 * nothing, and a body over `limit` is `-5` rather than a session that grows until
 * it dies. Writing, `mkdir` and `remove` are refused — this device is read.
 *
 * A response's status is the answer's status: 2xx is the body, 404 and 410 are
 * `-2` because the name is not there, and anything else — including a transport
 * failure the bridge rejected with — is `-7`.
 *
 * A request that has not answered in `timeout` milliseconds is `-8`: the bridge's
 * own default is thirty seconds, which is thirty seconds of a `(cat ...)` that a
 * program cannot tell from a machine that has stopped. The bridge is told to give
 * up at the same moment (`timeout_ms`), and the device answers whether or not it
 * listens: a transport that ignores the field, or one that never settles at all,
 * still gets the program its error.
 *
 * A bridge that gives up first is `-8` too, because the wait ran out either way —
 * `http_request` rejects a request that timed out with words that say so, and
 * `timedOut` reads them the way `hostStatus` reads an errno out of `io::Error`.
 * A failure that names something else — a refused connection, a name that does
 * not resolve — stays `-7`, because it is still a request a program should not
 * retry unchanged.
 */

import { OPEN, SEEK, STATUS } from '../status.js';

/** @typedef {import('../vfs.js').Provider} Provider */

/**
 * The part of `http_request` this device uses: one request, one body.
 *
 * @typedef {(request: { url: string, timeout_ms?: number }) => Promise<{ status?: number, ok?: boolean, body?: string }>} Request
 */

/**
 * What an answer from {@link NetProvider.#fetch} is when the wait ran out.
 *
 * @type {unique symbol}
 */
const TIMED_OUT = Symbol('timed out');

/**
 * One open handle: the URL it read, the bytes it got, and where it is.
 *
 * @typedef {object} Open
 * @property {string} url the request's URL, for a check or a message
 * @property {'file' | 'directory'} kind what it was opened on
 * @property {number} flags bits from {@link OPEN}
 * @property {Uint8Array} data the body
 * @property {number} offset where the next read starts
 */

/** The bytes a directory handle holds. */
const EMPTY = new Uint8Array(0);

/**
 * Whether a failed request ran out of time rather than failing for its own
 * reason.
 *
 * The two transports the page can hand this device say it in one of two ways:
 * the desktop rejects with `reqwest`'s words — `request to <url> failed: …
 * operation timed out` — and a `fetch` ended by `AbortSignal.timeout` rejects
 * with a `TimeoutError`, whose message is `signal timed out`. So the rule is one
 * name and one phrase, and nothing else: a failure that says neither is a request
 * a program should not retry unchanged, and stays `-7`.
 *
 * This is a proxy, and the honest source is one call away: `reqwest::Error` has
 * `is_timeout()`, so the desktop could report the kind of failure instead of a
 * sentence. Until `http_request` does, matching words here is the only signal the
 * bridge exposes — see `TODO.md`.
 *
 * @param {unknown} error what the bridge rejected with
 * @returns {boolean} true when the wait is what ended the request
 */
function timedOut(error) {
  if (typeof error === 'object' && error !== null) {
    const name = /** @type {{ name?: unknown }} */ (error).name;
    if (name === 'TimeoutError') return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /timed out|timeout/i.test(message);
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
 * A read-only device that reads a URL into a file.
 *
 * @implements {Provider}
 */
export class NetProvider {
  /** @type {Request} */
  #request;

  /** @type {string} */
  #scheme;

  /** @type {number} */
  #limit;

  /** @type {number} */
  #timeout;

  /** @type {Map<number, Open>} */
  #handles = new Map();

  #next = 1;

  /**
   * @param {object} options what the device reads through
   * @param {Request} options.request the `http_request` call
   * @param {string} [options.scheme='https'] the scheme every path means
   * @param {number} [options.limit=4194304] the largest body this device will hold
   * @param {number} [options.timeout=10000] how long a request may take before it is `-8`
   */
  constructor({ request, scheme = 'https', limit = 4 * 1024 * 1024, timeout = 10_000 }) {
    this.#request = request;
    this.#scheme = scheme;
    this.#limit = limit;
    this.#timeout = timeout;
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
    const host = parts[0];
    const rest = parts.slice(1).join('/');
    return `${this.#scheme}://${host}/${rest}`;
  }

  /**
   * Open a URL: the request is made here, and the body is the file.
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
      return this.#handle({ url: '', kind: 'directory', flags, data: EMPTY, offset: 0 });
    }

    const url = this.urlOf(path);
    if (url === null) return STATUS.invalid;

    /** @type {{ status?: number, ok?: boolean, body?: string } | typeof TIMED_OUT} */
    let response;
    try {
      response = await this.#fetch(url);
    } catch (error) {
      return timedOut(error) ? STATUS.busy : STATUS.invalid;
    }
    if (response === TIMED_OUT) return STATUS.busy;

    const status = statusOf(response);
    if (status !== STATUS.ok) return status;

    const data = new TextEncoder().encode(response.body ?? '');
    if (data.length > this.#limit) return STATUS.noSpace;

    return this.#handle({ url, kind: 'file', flags, data, offset: 0 });
  }

  /**
   * Ask the bridge for a URL, and stop waiting when it takes too long.
   *
   * The bridge is told the same deadline — `timeout_ms` is what the desktop's
   * `http_request` passes to `reqwest` — but the answer is this one either way,
   * because a transport that ignores the field or never settles would otherwise
   * hold a program's `cat` open for as long as the bridge felt like waiting.
   *
   * @param {string} url the URL to read
   * @returns {Promise<{ status?: number, ok?: boolean, body?: string } | typeof TIMED_OUT>} the answer, or {@link TIMED_OUT}
   */
  async #fetch(url) {
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    /** @type {Promise<typeof TIMED_OUT>} */
    const late = new Promise((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), this.#timeout);
    });

    try {
      return await Promise.race([this.#request({ url, timeout_ms: this.#timeout }), late]);
    } finally {
      clearTimeout(timer);
    }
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
   * Close a handle. Nothing on the network is held open, so this only forgets it.
   *
   * @param {number} handle the handle to release
   * @returns {number} {@link STATUS.ok}, or {@link STATUS.badHandle}
   */
  close(handle) {
    if (!this.#handles.delete(handle)) return STATUS.badHandle;
    return STATUS.ok;
  }

  /**
   * Read body bytes at a handle's offset and advance it. Zero bytes is the end.
   *
   * @param {number} handle the open handle
   * @param {Uint8Array} buffer destination; `buffer.length` is the capacity
   * @returns {number} bytes read, or a negative {@link STATUS}
   */
  read(handle, buffer) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind === 'directory') return STATUS.isDirectory;

    const count = Math.min(buffer.length, Math.max(0, open.data.length - open.offset));
    if (count > 0) buffer.set(open.data.subarray(open.offset, open.offset + count));
    open.offset += count;
    return count;
  }

  /**
   * Move a handle's offset from the start, the current position or the end.
   *
   * @param {number} handle the open handle
   * @param {number} offset signed displacement
   * @param {number} [whence=SEEK.start] one of {@link SEEK}
   * @returns {number} the new absolute offset, or a negative {@link STATUS}
   */
  seek(handle, offset, whence = SEEK.start) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind === 'directory') return STATUS.isDirectory;
    if (!Number.isInteger(offset)) return STATUS.invalid;

    let base;
    if (whence === SEEK.start) base = 0;
    else if (whence === SEEK.current) base = open.offset;
    else if (whence === SEEK.end) base = open.data.length;
    else return STATUS.invalid;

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
