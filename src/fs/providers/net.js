import { deviceListing } from '../listing.js';
/**
 * `/dev/net`: any HTTP request as a folder of files, after Plan 9's webfs, and
 * a URL as a path for the common case. docs/fs.md, "The net device", is the
 * design; this is it.
 *
 * **Connection folders.** Opening `clone` makes a connection, numbered from 1
 * and never reused, whose folder is `<n>/`:
 *
 * - `ctl`: reading answers `<n>`; writing gives commands, one a line: `url`,
 *   `request <method>`, `header <name>: <value>`, `timeout <ms>`, `idle <ms>`,
 *   `redirect follow|error` (opt-in refusal needs a capable trusted transport).
 *   The open `clone` is this file, so a program learns its folder from the
 *   handle it holds. A write is taken whole or not at all, and a line the
 *   device does not know is `-7`, never ignored.
 * - `postbody`: the request's body, every write appended; an open with
 *   `truncate` starts it again.
 * - `body`: the first open sends the request and waits for the head; reads
 *   stream the response's body. Any status opens it, a 404 included, because
 *   a program that asked is owed the server's answer. It opens once.
 * - `status`: `200 OK`, the code and its standard reason, once the head came.
 * - `headers`: the response's headers, `name: value`, one a line.
 *
 * A connection lives while any handle on it or in it is open, and goes with
 * the last. Closing `body` before its end cancels the request, since nobody
 * can open it again.
 *
 * **The shorthand.** `/dev/net/example.com/docs/index.html` is a connection the
 * device makes for itself: a GET of `https://example.com/docs/index.html`, its
 * body opened, so a program that can read a file can read a page. A `?` in the
 * path is a query, because the path is appended to the URL as it stands. A
 * loopback host — `localhost`, a name under it, `127.0.0.1` or `[::1]`, with or
 * without a port — is reached over plain `http`, because a server on the same
 * computer, such as a local model, seldom has a certificate. Its path is a
 * file, so its status is the file's errno: 2xx is the body, 404 and 410 are
 * `-2`, and anything else `-7`. `clone` and a name of digits are the device's
 * own and never hosts.
 *
 * The transport is handed in by the page, so a pace drives this against a fake
 * and nothing here knows Tauri, `fetch` or a global. It is one of two shapes:
 *
 * - a **stream** (`http_stream`): the head arrives, then the body in chunks,
 *   as the server sends them. A read answers what has arrived, and waits only
 *   when nothing has, so a program reads a local model's tokens as they come.
 * - a **request** (`http_request`): one round trip, the whole body with the
 *   head. A read answers from the body at once.
 *
 * A body's open waits for the head, and the ABI's pending convention is what
 * lets a kernel wait for it: `open` answers a promise, so the kernel is told
 * `-1` and asks again. A read that must wait for the next chunk answers a
 * promise too. A body over `limit` is `-5`, and so is a `postbody` past it.
 * Seeking to the end of a body waits for the whole of it.
 *
 * A head that has not come in `timeout` milliseconds is `-8`, and the bridge
 * is told to give up at the same moment (`timeout_ms`); the device answers
 * whether or not it listens. Once the head is in, a body may be slow — a model
 * can think for a minute before its first token — so a read waits up to `idle`
 * milliseconds for the next chunk before it is `-8`, and the request stays
 * open, so the next read waits on. A bridge that gives up first is `-8` too:
 * the failure it rejects with carries `timedOut`. A failure that was not the
 * wait — a refused connection, a name that does not resolve — is `-7`, and so
 * is a body that breaks off part way, from then on.
 *
 * At most `connections` (sixteen) are open at once, shorthand files included:
 * one more is `-5`, as a full disk is.
 */

import { OPEN, SEEK, STATUS } from '../status.js';

/** @typedef {import('../vfs.js').Provider} Provider */

/**
 * A header as the device keeps it: its name and its value.
 *
 * @typedef {[string, string]} Header
 */

/**
 * What the device asks a transport for. The shorthand sends only `url` and
 * `timeout_ms`; a connection folder says the rest.
 *
 * @typedef {object} NetRequest
 * @property {string} url the URL, scheme and all
 * @property {number} [timeout_ms] how long the head may take
 * @property {number} [idle_ms] how long the body may go quiet, when `ctl` said
 * @property {'error'} [redirect] opt-in redirect refusal; absent keeps transport defaults
 * @property {string} [method] the method, when a folder sends it
 * @property {Header[]} [headers] the request's headers, in order, when there are any
 * @property {Uint8Array} [body] the request's body, when `postbody` was written
 */

/**
 * A response's head as a transport answers it. `headers` is a list of pairs
 * or a map of them.
 *
 * @typedef {object} Head
 * @property {number} [status] the code
 * @property {boolean} [ok] whether it was 2xx
 * @property {Header[] | Record<string, string>} [headers] the response's headers
 * @property {Uint8Array} [body] the whole body, when it came with the head
 */

/**
 * The part of `http_request` this device uses: one request, one body.
 *
 * @typedef {((request: NetRequest) => Promise<{ status?: number, ok?: boolean, headers?: Header[] | Record<string, string>, body?: string }>) & { redirectError?: boolean }} Request
 */

/**
 * A response read as it arrives: `httpStream` in `src/os/native.js`.
 *
 * @typedef {object} BodyStream
 * @property {Promise<Head>} head the status, once it arrives; `body` when the whole body came with it
 * @property {() => Promise<Uint8Array | null>} next the next chunk, or null at the end; rejects when the body broke off
 * @property {() => void} cancel stop the request
 */

/**
 * A transport that streams.
 *
 * @typedef {((request: NetRequest) => BodyStream) & { redirectError?: boolean }} Stream
 */

/**
 * What a wait answers when it ran out.
 *
 * @type {unique symbol}
 */
const TIMED_OUT = Symbol('timed out');

/**
 * A response's body: the bytes so far, and where the rest comes from.
 *
 * @typedef {object} Body
 * @property {Uint8Array} data the body so far, in a buffer that grows
 * @property {number} length how many of `data`'s bytes are the body
 * @property {BodyStream | null} stream where the rest comes from
 * @property {boolean} done whether the body is all here
 * @property {boolean} stopped whether the request was cancelled
 * @property {number | null} failed the status every read answers once the body broke off
 * @property {Promise<void> | null} changed settles when the body next moves on, for the reads that wait
 * @property {(() => void) | null} moved settles `changed`
 */

/**
 * One connection: what `ctl` said, what `postbody` holds, and the response.
 *
 * @typedef {object} Connection
 * @property {number} number its folder's name
 * @property {boolean} own whether the device made it for a shorthand path
 * @property {string | null} url the URL, once `ctl` said it
 * @property {string} method the method
 * @property {Header[]} headers the request's headers, in order
 * @property {number} timeout how long the head may take
 * @property {number} idle how long a read waits for the next chunk
 * @property {number} limit maximum bytes in either body
 * @property {boolean} idleSaid whether `ctl` said `idle`, so the bridge is told
 * @property {'follow' | 'error'} redirect whether redirects retain defaults or must refuse
 * @property {Uint8Array} post the request's body so far, in a buffer that grows
 * @property {number} postLength how many of `post`'s bytes are the body
 * @property {boolean} sent whether `body` was opened, so the request has gone
 * @property {{ status: number, headers: Header[] } | null} head the response's head, once it came
 * @property {Body | null} body the response's body, once the head came
 * @property {number} handles how many handles are open on it or in it
 * @property {BodyStream | null} sending the request while its head is awaited, so letting the connection go stops it
 */

/**
 * What a handle is open on.
 *
 * @typedef {'root' | 'folder' | 'ctl' | 'postbody' | 'body' | 'status' | 'headers'} Kind
 */

/**
 * One open handle.
 *
 * @typedef {object} Handle
 * @property {Kind} kind what it is open on
 * @property {Connection | null} connection its connection; null for the root
 * @property {number} flags bits from {@link OPEN}
 * @property {number} offset where the next read starts
 */

/** The bytes of nothing. */
const EMPTY = new Uint8Array(0);

/** A connection folder's files, in the order it lists them. */
const FILES = /** @type {const} */ (['ctl', 'postbody', 'body', 'status', 'headers']);

/** Hosts on this computer, which are reached over `http`. */
const LOOPBACK = /^(localhost|[^:/]+\.localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/iu;

/** An HTTP token (RFC 9110, section 5.6.2): a method or a header's name. */
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u;

/** A value with no control character but a tab. */
const FIELD_VALUE = /^[^\0-\x08\x0a-\x1f\x7f]*$/u;

/** Headers the host sets from the URL and the body. */
const HOST_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection']);

/** The longest `timeout` or `idle` a `ctl` may say: a day. */
const LONGEST_WAIT = 24 * 60 * 60 * 1000;

/** The standard reason for each code (RFC 9110, section 15, and 429's RFC 6585). */
const REASONS = new Map([
  [100, 'Continue'],
  [101, 'Switching Protocols'],
  [200, 'OK'],
  [201, 'Created'],
  [202, 'Accepted'],
  [203, 'Non-Authoritative Information'],
  [204, 'No Content'],
  [205, 'Reset Content'],
  [206, 'Partial Content'],
  [300, 'Multiple Choices'],
  [301, 'Moved Permanently'],
  [302, 'Found'],
  [303, 'See Other'],
  [304, 'Not Modified'],
  [307, 'Temporary Redirect'],
  [308, 'Permanent Redirect'],
  [400, 'Bad Request'],
  [401, 'Unauthorized'],
  [402, 'Payment Required'],
  [403, 'Forbidden'],
  [404, 'Not Found'],
  [405, 'Method Not Allowed'],
  [406, 'Not Acceptable'],
  [407, 'Proxy Authentication Required'],
  [408, 'Request Timeout'],
  [409, 'Conflict'],
  [410, 'Gone'],
  [411, 'Length Required'],
  [412, 'Precondition Failed'],
  [413, 'Content Too Large'],
  [414, 'URI Too Long'],
  [415, 'Unsupported Media Type'],
  [416, 'Range Not Satisfiable'],
  [417, 'Expectation Failed'],
  [421, 'Misdirected Request'],
  [422, 'Unprocessable Content'],
  [426, 'Upgrade Required'],
  [429, 'Too Many Requests'],
  [500, 'Internal Server Error'],
  [501, 'Not Implemented'],
  [502, 'Bad Gateway'],
  [503, 'Service Unavailable'],
  [504, 'Gateway Timeout'],
  [505, 'HTTP Version Not Supported'],
]);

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
 * The status a shorthand path's response means. `ok` is the bridge's own word
 * for 2xx; the statuses that matter are 404 and 410, which say the name is not
 * there.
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
 * The path as components: the mount's root is the empty list.
 *
 * @param {string} path a path the VFS normalized
 * @returns {string[] | null} the components, or null when the path cannot be one
 */
function componentsOf(path) {
  const trimmed = path.replace(/^\/+/, '');
  if (trimmed === '') return [];
  const parts = trimmed.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return null;
  return parts;
}

/**
 * Whether a first component is the device's own rather than a host.
 *
 * @param {string} name the component
 * @returns {boolean} true for `clone` and a name of digits
 */
function reserved(name) {
  return name === 'clone' || /^\d+$/u.test(name);
}

/**
 * A head's headers as a list, names in lower case.
 *
 * @param {Head['headers']} headers what the transport answered
 * @returns {Header[]} the list
 */
function headerList(headers) {
  if (headers === undefined || headers === null) return [];
  const pairs = Array.isArray(headers) ? headers : Object.entries(headers);
  return pairs.map(([name, value]) => [String(name).toLowerCase(), String(value)]);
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
    /** @type {ReturnType<Request>} */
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
        headers: response.headers,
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
 * Copy bytes into a buffer that grows, as `postbody` and a body do.
 *
 * @param {Uint8Array} data the buffer
 * @param {number} length how many of its bytes are in use
 * @param {Uint8Array} more what to add
 * @returns {Uint8Array} the buffer, or a larger one holding the same bytes
 */
function grown(data, length, more) {
  const needed = length + more.length;
  let into = data;
  if (needed > data.length) {
    into = new Uint8Array(Math.max(needed, data.length * 2, 1024));
    into.set(data.subarray(0, length));
  }
  into.set(more, length);
  return into;
}

/**
 * A device that makes HTTP requests out of files.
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
  /** @type {boolean} */
  #redirectError;

  /** @type {number} */
  #idle;

  /** @type {number} */
  #most;

  /** @type {Map<number, Handle>} */
  #handles = new Map();

  #next = 1;

  /** @type {Map<number, Connection>} */
  #connections = new Map();

  #nextConnection = 1;

  /**
   * @param {object} options what the device reads through
   * @param {Stream} [options.stream] the `http_stream` call, which reads a body as it arrives
   * @param {Request} [options.request] the `http_request` call, when there is no stream
   * @param {string} [options.scheme='https'] the scheme every shorthand path means but a loopback host's
   * @param {number} [options.limit=4194304] the largest body, sent or answered, this device will hold
   * @param {number} [options.timeout=10000] how long a head may take before the open is `-8`, unless `ctl` says
   * @param {number} [options.idle=300000] how long a read waits for the next chunk before it is `-8`, unless `ctl` says
   * @param {number} [options.connections=16] how many connections may be open at once
   */
  constructor({ stream, request, scheme = 'https', limit = 4 * 1024 * 1024, timeout = 10_000, idle = 300_000, connections = 16 }) {
    this.#redirectError = (stream ?? request)?.redirectError === true;
    if (stream === undefined && request === undefined) throw new TypeError('NetProvider needs a stream or a request');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 2147483647) throw new TypeError('invalid network body limit');
    this.#stream = stream ?? streamOf(/** @type {Request} */ (request));
    this.#scheme = scheme;
    this.#limit = limit;
    this.#timeout = timeout;
    this.#idle = idle;
    this.#most = connections;
  }

  /** @returns {number} how many handles are open */
  get openHandles() {
    return this.#handles.size;
  }

  /** @returns {number} how many connections are open */
  get openConnections() {
    return this.#connections.size;
  }

  /**
   * The URL a shorthand path names.
   *
   * @param {string} path a path in the provider's namespace
   * @returns {string | null} the URL, or null when the path is not one
   */
  urlOf(path) {
    const parts = componentsOf(path);
    if (parts === null || parts.length === 0) return null;
    const host = /** @type {string} */ (parts[0]);
    if (reserved(host)) return null;
    const rest = parts.slice(1).join('/');
    const scheme = LOOPBACK.test(host) ? 'http' : this.#scheme;
    return `${scheme}://${host}/${rest}`;
  }

  /** @param {string} path */
  listing(path) {
    const parts = componentsOf(path);
    if (!parts) return STATUS.invalid;
    if (parts[0] !== undefined && !reserved(parts[0])) {
      const url = this.urlOf(path);
      if (!url) return STATUS.invalid;
      try { new URL(url); } catch { return STATUS.invalid; }
      return STATUS.notDirectory;
    }
    return deviceListing(parts, [...this.#connections.keys()].sort((a,b) => a-b), FILES);
  }

  /**
   * Open the root, `clone`, a connection's folder or one of its files, or a
   * shorthand path, whose request is made here.
   *
   * @param {string} path absolute path in the provider's namespace
   * @param {number} [flags=OPEN.read] bits from {@link OPEN}
   * @returns {number | Promise<number>} a handle, or a negative {@link STATUS}
   */
  open(path, flags = OPEN.read) {
    const writing = (flags & OPEN.write) !== 0;
    const parts = componentsOf(path);
    if (parts === null) return STATUS.invalid;
    if (parts.length === 0) return writing ? STATUS.isDirectory : this.#handle('root', null, flags);

    const first = /** @type {string} */ (parts[0]);
    if (first === 'clone') {
      if (parts.length > 1) return STATUS.notDirectory;
      const connection = this.#connect(false);
      return connection === null ? STATUS.noSpace : this.#handle('ctl', connection, flags);
    }
    if (reserved(first)) return this.#openInFolder(first, parts.slice(1), flags);

    if (writing) return STATUS.invalid;
    const url = this.urlOf(path);
    if (url === null) return STATUS.invalid;
    const connection = this.#connect(true);
    if (connection === null) return STATUS.noSpace;
    connection.url = url;
    return this.#send(connection).then((status) => {
      if (status !== STATUS.ok) {
        this.#connections.delete(connection.number);
        return status;
      }
      return this.#handle('body', connection, flags);
    });
  }

  /**
   * Open a connection's folder or a file in it.
   *
   * @param {string} name the folder's name
   * @param {string[]} rest the components after it
   * @param {number} flags bits from {@link OPEN}
   * @returns {number | Promise<number>} a handle, or a negative {@link STATUS}
   */
  #openInFolder(name, rest, flags) {
    const writing = (flags & OPEN.write) !== 0;
    const connection = /^[1-9]\d*$/u.test(name) ? this.#connections.get(Number(name)) : undefined;
    if (connection === undefined) return STATUS.notFound;
    if (rest.length === 0) return writing ? STATUS.isDirectory : this.#handle('folder', connection, flags);

    const file = /** @type {string} */ (rest[0]);
    if (!(/** @type {readonly string[]} */ (FILES).includes(file))) return STATUS.notFound;
    if (rest.length > 1) return STATUS.notDirectory;
    const kind = /** @type {Kind} */ (file);

    if (kind === 'ctl') return this.#handle('ctl', connection, flags);
    if (kind === 'postbody') {
      if (!writing || connection.sent) return STATUS.invalid;
      if ((flags & OPEN.truncate) !== 0) connection.postLength = 0;
      return this.#handle('postbody', connection, flags);
    }
    if (writing) return STATUS.invalid;
    if (kind === 'status' || kind === 'headers') {
      return connection.head === null ? STATUS.invalid : this.#handle(kind, connection, flags);
    }

    // `body`: the first open sends the request. The open holds nothing while
    // it waits for the head: a program that lets the folder go meanwhile —
    // Host+C and abort, say, while a model loads — stops the request.
    if (connection.sent || connection.url === null) return STATUS.invalid;
    return this.#send(connection).then((status) => {
      if (status !== STATUS.ok) {
        this.#release(connection);
        return status;
      }
      return this.#handle('body', connection, flags);
    });
  }

  /**
   * Make a connection, unless as many are open as may be.
   *
   * @param {boolean} own whether the device makes it for a shorthand path
   * @returns {Connection | null} the connection, or null when there is no room
   */
  #connect(own) {
    if (this.#connections.size >= this.#most) return null;
    /** @type {Connection} */
    const connection = {
      number: this.#nextConnection,
      own,
      url: null,
      method: 'GET',
      headers: [],
      timeout: this.#timeout,
      limit: this.#limit,
      idle: this.#idle,
      idleSaid: false,
      redirect: 'follow',
      post: EMPTY,
      postLength: 0,
      sent: false,
      head: null,
      body: null,
      handles: 0,
      sending: null,
    };
    this.#nextConnection += 1;
    this.#connections.set(connection.number, connection);
    return connection;
  }

  /**
   * What a connection asks its transport for. The shorthand's is the URL and
   * the deadline alone, as it always was.
   *
   * @param {Connection} connection the connection
   * @returns {NetRequest} the request
   */
  #requestOf(connection) {
    /** @type {NetRequest} */
    const request = { url: /** @type {string} */ (connection.url), timeout_ms: connection.timeout };
    if (connection.own) return request;
    request.method = connection.method;
    if (connection.headers.length > 0) request.headers = connection.headers.map(([name, value]) => [name, value]);
    if (connection.postLength > 0) request.body = connection.post.slice(0, connection.postLength);
    if (connection.idleSaid) request.idle_ms = connection.idle;
    if (connection.redirect === 'error') request.redirect = 'error';
    return request;
  }

  /**
   * Send a connection's request and wait for its head.
   *
   * @param {Connection} connection the connection
   * @returns {Promise<number>} {@link STATUS.ok} once the head is in, or the status to answer
   */
  async #send(connection) {
    connection.sent = true;
    if (connection.postLength > connection.limit) return STATUS.noSpace;
    /** @type {BodyStream} */
    let stream;
    /** @type {Head | typeof TIMED_OUT} */
    let head;
    try {
      // The bridge is told the same deadline — `timeout_ms` is what the
      // desktop passes to `reqwest` — but the answer is this one either way,
      // because a transport that ignores the field or never settles would
      // otherwise hold a program's `cat` open for as long as it felt like.
      stream = this.#stream(this.#requestOf(connection));
      connection.sending = stream;
      head = await within(stream.head, connection.timeout);
    } catch (error) {
      return ranOut(error) ? STATUS.busy : STATUS.invalid;
    } finally {
      connection.sending = null;
    }
    if (this.#connections.get(connection.number) !== connection) {
      // Let go while the head was coming: nobody is left to read it.
      stream.cancel();
      return STATUS.notFound;
    }
    if (head === TIMED_OUT) {
      stream.cancel();
      return STATUS.busy;
    }
    if (connection.redirect === 'error' && [301, 302, 303, 307, 308].includes(Number(head.status))) {
      stream.cancel();
      return STATUS.invalid;
    }
    if (connection.own) {
      const status = statusOf(head);
      if (status !== STATUS.ok) {
        stream.cancel();
        return status;
      }
    }

    /** @type {Body} */
    const body = { data: EMPTY, length: 0, stream, done: false, stopped: false, failed: null, changed: null, moved: null };
    if (head.body !== undefined) {
      // The whole body came with the head: there is nothing to wait for.
      if (head.body.length > connection.limit) {
        stream.cancel();
        return STATUS.noSpace;
      }
      body.data = head.body;
      body.length = head.body.length;
      body.done = true;
    } else {
      this.#pump(body, connection.limit);
    }
    connection.head = { status: Number(head.status ?? 0), headers: headerList(head.headers) };
    connection.body = body;
    return STATUS.ok;
  }

  /**
   * Take the body's chunks as they arrive, into its buffer, until it ends,
   * breaks off or passes the limit: a read then answers everything that has
   * come, at once, however many chunks that was.
   *
   * @param {Body} body the body
   * @param {number} limit configured byte cap
   */
  #pump(body, limit) {
    const stream = /** @type {BodyStream} */ (body.stream);
    const moved = () => {
      const settle = body.moved;
      body.changed = null;
      body.moved = null;
      settle?.();
    };
    const step = () => {
      stream.next().then(
        (chunk) => {
          if (chunk === null) body.done = true;
          else if (body.length + chunk.length > limit) {
            body.failed = STATUS.noSpace;
            this.#stop(body);
          } else {
            body.data = grown(body.data, body.length, chunk);
            body.length += chunk.length;
          }
          moved();
          if (!body.done && body.failed === null) step();
        },
        (error) => {
          // The native stream may exhaust its own idle deadline before this
          // device's per-read timer. Preserve that typed failure, as for heads;
          // a terminated native stream is busy thereafter, not invalid or EOF.
          body.failed ??= ranOut(error) ? STATUS.busy : STATUS.invalid;
          moved();
        },
      );
    };
    step();
  }

  /**
   * Cancel a body's request, once, unless it has ended.
   *
   * @param {Body | null} body the body
   */
  #stop(body) {
    if (body === null || body.done || body.stopped) return;
    body.stopped = true;
    body.stream?.cancel();
  }

  /**
   * Remember one open handle.
   *
   * @param {Kind} kind what it is open on
   * @param {Connection | null} connection its connection
   * @param {number} flags bits from {@link OPEN}
   * @returns {number} its handle
   */
  #handle(kind, connection, flags) {
    const handle = this.#next;
    this.#next += 1;
    this.#handles.set(handle, { kind, connection, flags, offset: 0 });
    if (connection !== null) connection.handles += 1;
    return handle;
  }

  /**
   * Let a connection go when nothing holds it.
   *
   * @param {Connection} connection the connection
   */
  #release(connection) {
    if (connection.handles > 0) return;
    connection.sending?.cancel();
    this.#stop(connection.body);
    this.#connections.delete(connection.number);
  }

  /**
   * Wait for the body to move on: a chunk, its end, or its breaking off. A
   * read that gives up leaves the body coming for the next.
   *
   * @param {Body} body the body
   * @param {number} idle how long to wait
   * @returns {Promise<number | null>} null once it moved, or {@link STATUS.busy} when `idle` ran out first
   */
  async #more(body, idle) {
    body.changed ??= new Promise((resolve) => {
      body.moved = () => resolve(undefined);
    });
    return (await within(body.changed, idle)) === TIMED_OUT ? STATUS.busy : null;
  }

  /**
   * The text a `ctl`, `status` or `headers` handle reads.
   *
   * @param {Handle} open the handle
   * @returns {Uint8Array} its bytes
   */
  #textOf(open) {
    const connection = /** @type {Connection} */ (open.connection);
    if (open.kind === 'ctl') return new TextEncoder().encode(String(connection.number));
    const head = /** @type {{ status: number, headers: Header[] }} */ (connection.head);
    if (open.kind === 'status') {
      const reason = REASONS.get(head.status);
      return new TextEncoder().encode(reason === undefined ? String(head.status) : `${String(head.status)} ${reason}`);
    }
    return new TextEncoder().encode(head.headers.map(([name, value]) => `${name}: ${value}\n`).join(''));
  }

  /**
   * Close a handle. Closing `body` before its end stops the request, and the
   * last handle on a connection lets it go.
   *
   * @param {number} handle the handle to release
   * @returns {number} {@link STATUS.ok}, or {@link STATUS.badHandle}
   */
  close(handle) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    this.#handles.delete(handle);
    const connection = open.connection;
    if (connection === null) return STATUS.ok;
    if (open.kind === 'body') this.#stop(connection.body);
    connection.handles -= 1;
    this.#release(connection);
    return STATUS.ok;
  }

  /**
   * Read at a handle's offset and advance it. A body answers what has arrived,
   * at once, or, when nothing past the offset has, the next chunk once it
   * comes; zero bytes is the end.
   *
   * @param {number} handle the open handle
   * @param {Uint8Array} buffer destination; `buffer.length` is the capacity
   * @returns {number | Promise<number>} bytes read, or a negative {@link STATUS}
   */
  read(handle, buffer) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind === 'root' || open.kind === 'folder') return STATUS.isDirectory;
    if (open.kind === 'postbody') return STATUS.invalid;
    if (open.kind !== 'body') {
      if ((open.flags & OPEN.read) === 0) return STATUS.invalid;
      const text = this.#textOf(open);
      const count = Math.min(buffer.length, Math.max(0, text.length - open.offset));
      if (count > 0) buffer.set(text.subarray(open.offset, open.offset + count));
      open.offset += count;
      return count;
    }

    const connection = /** @type {Connection} */ (open.connection);
    const body = /** @type {Body} */ (connection.body);
    const count = Math.min(buffer.length, Math.max(0, body.length - open.offset));
    if (count > 0 || buffer.length === 0) {
      if (count > 0) buffer.set(body.data.subarray(open.offset, open.offset + count));
      open.offset += count;
      return count;
    }
    if (body.failed !== null) return body.failed;
    if (body.done) return 0;
    return this.#more(body, connection.idle).then((status) => status ?? this.read(handle, buffer));
  }

  /**
   * Move a handle's offset from the start, the current position or the end.
   * A body's end is where the whole body ends, so seeking there waits for it.
   *
   * @param {number} handle the open handle
   * @param {number} offset signed displacement
   * @param {number} [whence=SEEK.start] one of {@link SEEK}
   * @returns {number | Promise<number>} the new absolute offset, or a negative {@link STATUS}
   */
  seek(handle, offset, whence = SEEK.start) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind === 'root' || open.kind === 'folder') return STATUS.isDirectory;
    if (open.kind === 'postbody') return STATUS.invalid;
    if (!Number.isInteger(offset)) return STATUS.invalid;

    let base;
    if (whence === SEEK.start) base = 0;
    else if (whence === SEEK.current) base = open.offset;
    else if (whence === SEEK.end) {
      if (open.kind !== 'body') base = this.#textOf(open).length;
      else {
        const body = /** @type {Body} */ (/** @type {Connection} */ (open.connection).body);
        if (body.failed !== null) return body.failed;
        if (!body.done) {
          const idle = /** @type {Connection} */ (open.connection).idle;
          return this.#more(body, idle).then((status) => status ?? this.seek(handle, offset, whence));
        }
        base = body.length;
      }
    } else return STATUS.invalid;

    const next = base + offset;
    if (next < 0) return STATUS.invalid;
    open.offset = next;
    return next;
  }

  /**
   * List the root — `clone` and the open connections — or a connection's
   * files. A host is not listed: it is a URL a program already knows.
   *
   * @param {number} handle a handle on the root or a folder
   * @param {number} index which entry
   * @param {Uint8Array} buffer destination for the name's bytes
   * @returns {number} name bytes written, zero at the end, or a negative {@link STATUS}
   */
  scan(handle, index, buffer) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind !== 'root' && open.kind !== 'folder') return STATUS.notDirectory;
    if (!Number.isInteger(index) || index < 0) return STATUS.invalid;

    const names =
      open.kind === 'root'
        ? ['.', '..', 'clone', ...[...this.#connections.keys()].sort((a, b) => a - b).map(String)]
        : ['.', '..', ...FILES];
    const name = names[index];
    if (name === undefined) return STATUS.ok;
    const bytes = new TextEncoder().encode(name);
    const count = Math.min(bytes.length, buffer.length);
    buffer.set(bytes.subarray(0, count));
    return count;
  }

  /**
   * Write `ctl`'s commands or `postbody`'s bytes.
   *
   * @param {number} handle the handle to write to
   * @param {Uint8Array} bytes what to write
   * @returns {number} the bytes taken, or a negative {@link STATUS}
   */
  write(handle, bytes) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.kind === 'root' || open.kind === 'folder') return STATUS.isDirectory;
    const connection = open.connection;
    if (connection === null || (open.flags & OPEN.write) === 0 || connection.sent) return STATUS.invalid;

    if (open.kind === 'ctl') return this.#command(connection, bytes);
    if (open.kind !== 'postbody') return STATUS.invalid;
    if (connection.postLength + bytes.length > connection.limit) return STATUS.noSpace;
    connection.post = grown(connection.post, connection.postLength, bytes);
    connection.postLength += bytes.length;
    return bytes.length;
  }

  /**
   * Take a write to `ctl`: every line, or none of them.
   *
   * @param {Connection} connection the connection
   * @param {Uint8Array} bytes the write
   * @returns {number} the bytes taken, or `-7` when a line was refused
   */
  #command(connection, bytes) {
    /** @type {string} */
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return STATUS.invalid;
    }

    /** @type {((connection: Connection) => void)[]} */
    const changes = [];
    for (const raw of text.split('\n')) {
      const line = raw.replace(/\r$/u, '').trim();
      if (line === '') continue;
      const space = line.search(/\s/u);
      const command = space < 0 ? line : line.slice(0, space);
      const argument = space < 0 ? '' : line.slice(space).trim();
      const change = this.#change(command, argument);
      if (change === null) return STATUS.invalid;
      changes.push(change);
    }
    for (const change of changes) change(connection);
    return bytes.length;
  }

  /**
   * What one `ctl` command does, or null when it is refused.
   *
   * @param {string} command the command's word
   * @param {string} argument the rest of the line
   * @returns {((connection: Connection) => void) | null} the change it makes
   */
  #change(command, argument) {
    if (command === 'redirect') {
      if (argument !== 'follow' && argument !== 'error') return null;
      if (argument === 'error' && !this.#redirectError) return null;
      return connection => { connection.redirect = argument; };
    }
    if (command === 'limit') {
      if (!/^\d+$/u.test(argument)) return null;
      const limit = Number(argument);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 2147483647) return null;
      return connection => { connection.limit = limit; };
    }
    if (command === 'url') {
      /** @type {URL} */
      let url;
      try {
        url = new URL(argument);
      } catch {
        return null;
      }
      if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.host === '') return null;
      return (connection) => {
        connection.url = url.href;
      };
    }
    if (command === 'request') {
      if (!TOKEN.test(argument)) return null;
      return (connection) => {
        connection.method = argument;
      };
    }
    if (command === 'header') {
      const colon = argument.indexOf(':');
      if (colon < 0) return null;
      const name = argument.slice(0, colon);
      const value = argument.slice(colon + 1).trim();
      if (!TOKEN.test(name) || !FIELD_VALUE.test(value) || HOST_HEADERS.has(name.toLowerCase())) return null;
      return (connection) => {
        connection.headers.push([name, value]);
      };
    }
    if (command === 'timeout' || command === 'idle') {
      if (!/^\d+$/u.test(argument)) return null;
      const ms = Number(argument);
      if (ms < 1 || ms > LONGEST_WAIT) return null;
      return command === 'timeout'
        ? (connection) => {
            connection.timeout = ms;
          }
        : (connection) => {
            connection.idle = ms;
            connection.idleSaid = true;
          };
    }
    return null;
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
   * @returns {number} `-7`: a URL is not removed; a connection goes with its last handle
   */
  remove(_path) {
    return STATUS.invalid;
  }
}
