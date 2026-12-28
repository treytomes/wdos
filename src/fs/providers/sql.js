import { deviceListing } from '../listing.js';
/**
 * `/dev/sql`: SQLite as a folder of files, shaped like `/dev/net`'s connection
 * folders. docs/fs.md, "The database device: `/dev/sql`", is the design; this
 * is it.
 *
 * Opening `clone` makes a connection, numbered from 1 and never reused, whose
 * folder is `<n>/`:
 *
 * - `ctl`: reading answers `<n>`; writing gives commands, one a line:
 *   `database <name>` and `timeout <ms>`. The open `clone` is this file. A
 *   write is taken whole or not at all, and a line the device does not know is
 *   `-7`, never ignored.
 * - `query`: the statement's SQL, every write appended; an open with
 *   `truncate` starts it again.
 * - `params`: the statement's parameters, as Lisp data, appended and
 *   truncated as `query` is.
 * - `data`: opening runs the statement, which uses `query` and `params` up;
 *   reads answer its rows, one Lisp vector a line. It opens again for the
 *   next statement, one at a time.
 * - `columns`: the statement's column names, one Lisp vector of strings.
 * - `status`: `ok <changes> <rowid>`, or `error <message>`.
 *
 * One folder is one SQLite connection, opened on its database with the first
 * statement and kept until the folder goes, so a transaction spans statements.
 * The folder lives while any handle on it or in it is open, and goes with the
 * last, which closes the connection: SQLite rolls back a transaction left open,
 * and a statement still running is interrupted.
 *
 * The transport is handed in by the page — the desktop's `sql_*` commands, as
 * `nativeSql` in `src/os/native.js` — so a pace drives this against SQLite in
 * memory and nothing here knows Tauri. Values cross it tagged with their type,
 * an integer as its digits so 64 bits arrive exact; this side writes and reads
 * the Lisp notation, with the reference evaluator's own reader and printer, so
 * a row reads back with `read` as the value `write` would have printed.
 *
 * An open that runs a statement answers a promise, and the kernel is told
 * `-1` and asks again: `-7` when the statement failed for its own reason, `-8`
 * when another connection held its lock past `timeout`, `-5` past the limits.
 * `status` says why, in SQLite's words or the device's.
 */

import { OPEN, SEEK, STATUS } from '../status.js';
import { readAll } from '../../cog/reader.js';
import { show, writeString } from '../../cog/printer.js';
import { numberToString } from '../../cog/numbers.js';
import { MString, NIL } from '../../cog/values.js';

/** @typedef {import('../vfs.js').Provider} Provider */
/** @typedef {import('../../os/native.js').SqlValue} SqlValue */
/** @typedef {import('../../os/native.js').SqlBatch} SqlBatch */
/** @typedef {import('../../os/native.js').SqlTransport} SqlTransport */

/**
 * The rows a statement's result holds: the text of the rows not yet read past,
 * and where the rest comes from.
 *
 * @typedef {object} Result
 * @property {number} base the offset in the whole result of `data[0]`
 * @property {Uint8Array} data the rows' text from `base` on, in a buffer that grows
 * @property {number} length how many of `data`'s bytes are rows
 * @property {boolean} done whether the statement has no rows left
 * @property {number | null} failed the status every read answers once the rows broke off
 * @property {Promise<void> | null} fetching the next batch, while it is asked for
 */

/**
 * How the last statement went.
 *
 * @typedef {{ ok: true, changes: number, rowid: number } | { ok: false, message: string }} Outcome
 */

/**
 * One connection: what `ctl` said, the statement being written, and the
 * last statement's result.
 *
 * @typedef {object} Connection
 * @property {number} number its folder's name
 * @property {string | null} database the database's name, once `ctl` said it
 * @property {number} timeout how long a statement waits for another connection's lock
 * @property {boolean} started whether the first statement has run, so the database is fixed
 * @property {number | null} id the transport's connection, once opened
 * @property {Promise<number> | null} opening the transport's connection, while it opens
 * @property {Uint8Array} query the SQL so far, in a buffer that grows
 * @property {number} queryLength how many of `query`'s bytes are the SQL
 * @property {Uint8Array} params the parameters' text so far, in a buffer that grows
 * @property {number} paramsLength how many of `params`'s bytes are the text
 * @property {boolean} running whether `data` is open on a statement, or opening
 * @property {Result | null} result the statement `data` reads
 * @property {Outcome | null} outcome how the last statement went; null before the first
 * @property {string[] | null} columns the last statement's column names, when it ran
 * @property {Promise<void>} settled settles once a statement ended early has ended
 * @property {number} handles how many handles are open on it or in it
 * @property {boolean} gone whether its last handle closed
 */

/**
 * What a handle is open on.
 *
 * @typedef {'root' | 'folder' | 'ctl' | 'query' | 'params' | 'data' | 'columns' | 'status'} Kind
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
const FILES = /** @type {const} */ (['ctl', 'query', 'params', 'data', 'columns', 'status']);

/** A database's name: 1 to 64 letters, digits, `-` and `_`. */
const NAME = /^[A-Za-z0-9_-]{1,64}$/u;

/** The longest `timeout` a `ctl` may say: a day. */
const LONGEST_WAIT = 24 * 60 * 60 * 1000;

/** The smallest and largest integers SQLite keeps. */
const LEAST = -(2n ** 63n);
const MOST = 2n ** 63n - 1n;

/**
 * A refusal the device words itself, for `status`.
 */
class Refused extends Error {}

/**
 * Copy bytes into a buffer that grows, as `query`, `params` and a result do.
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
 * Bytes as UTF-8 text, or why they are not.
 *
 * @param {Uint8Array} bytes the bytes
 * @param {string} what what they are, for the message
 * @returns {string} the text
 */
function textOf(bytes, what) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Refused(`${what} is not UTF-8`);
  }
}

/**
 * One parameter, read from `params`, as the bridge binds it.
 *
 * @param {unknown} value a datum the reader answered
 * @returns {SqlValue} the tagged value
 */
export function bindingOf(value) {
  if (typeof value === 'bigint') {
    if (value < LEAST || value > MOST) throw new Refused(`${value.toString()} does not fit an INTEGER`);
    return { int: value.toString() };
  }
  if (typeof value === 'number') {
    if (Number.isNaN(value)) throw new Refused('a NaN is not a REAL');
    if (value === Infinity) return { real: 'inf' };
    if (value === -Infinity) return { real: '-inf' };
    return { real: Object.is(value, -0) ? '-0' : String(value) };
  }
  if (value instanceof MString) return { text: value.text };
  if (value === NIL) return 'null';
  if (value === true) return { int: '1' };
  if (value === false) return { int: '0' };
  if (Array.isArray(value)) {
    const bytes = value.map((item) => (typeof item === 'bigint' && item >= 0n && item <= 255n ? Number(item) : -1));
    if (bytes.every((byte) => byte >= 0)) return { blob: bytes };
    throw new Refused(`a vector parameter is a BLOB, its items integers from 0 to 255: ${show(/** @type {any} */ (value))}`);
  }
  throw new Refused(
    `a parameter is an integer, a float, a string, (), #t, #f or a vector of bytes: ${show(/** @type {any} */ (value))}`,
  );
}

/**
 * `params`' text as the bridge binds it: every datum in it, in order.
 *
 * @param {string} text what `params` holds
 * @returns {SqlValue[]} the tagged values
 */
export function bindingsOf(text) {
  /** @type {unknown[]} */
  let data;
  try {
    data = readAll(text);
  } catch (error) {
    throw new Refused(`params: ${error instanceof Error ? error.message : String(error)}`);
  }
  return data.map(bindingOf);
}

/**
 * One value of a row as Lisp writes it.
 *
 * @param {SqlValue} value the tagged value
 * @returns {string} its written form
 */
export function writtenOf(value) {
  if (value === 'null') return '()';
  if ('int' in value) {
    if (!/^-?\d+$/u.test(value.int)) throw new Refused(`the bridge sent an INTEGER that is not one: ${value.int}`);
    return BigInt(value.int).toString();
  }
  if ('real' in value) {
    if (value.real === 'inf') return '+inf.0';
    if (value.real === '-inf') return '-inf.0';
    return numberToString(Number(value.real));
  }
  if ('text' in value) return writeString(new MString(value.text));
  if ('blob' in value) return `#(${value.blob.join(' ')})`;
  throw new Refused('the bridge sent a value of no type');
}

/**
 * A row as `data` reads it: one Lisp vector and a newline.
 *
 * @param {SqlValue[]} row the row's values
 * @returns {string} its line
 */
export function rowLine(row) {
  return `#(${row.map(writtenOf).join(' ')})\n`;
}

/**
 * The words a failure says, on one line.
 *
 * @param {unknown} error what the transport rejected with, or a refusal
 * @returns {string} the message
 */
function wordsOf(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s*[\r\n]+\s*/gu, ' ').trim() || 'the statement failed';
}

/**
 * The kind a transport's failure carries: `failed`, `busy`, `interrupted` or
 * `gone` (`sqlFailure` in `src/os/native.js`).
 *
 * @param {unknown} error what it rejected with
 * @returns {string} the kind
 */
function kindOf(error) {
  const kind = typeof error === 'object' && error !== null ? /** @type {{ kind?: unknown }} */ (error).kind : undefined;
  return typeof kind === 'string' ? kind : 'failed';
}

/**
 * A device that runs SQL out of files.
 *
 * @implements {Provider}
 */
export class SqlProvider {
  /** @type {SqlTransport} */
  #transport;

  /** @type {number} */
  #limit;

  /** @type {number} */
  #timeout;

  /** @type {number} */
  #most;

  /** @type {number} */
  #batch;

  /** @type {Map<number, Handle>} */
  #handles = new Map();

  #next = 1;

  /** @type {Map<number, Connection>} */
  #connections = new Map();

  #nextConnection = 1;

  /**
   * @param {object} options what the device runs through
   * @param {SqlTransport} options.transport the database bridge
   * @param {number} [options.limit=4194304] the largest `query`, `params` or row this device will hold
   * @param {number} [options.timeout=5000] how long a statement waits for a lock, unless `ctl` says
   * @param {number} [options.connections=16] how many connections may be open at once
   * @param {number} [options.batch=64] how many rows each fetch asks the bridge for
   */
  constructor({ transport, limit = 4 * 1024 * 1024, timeout = 5000, connections = 16, batch = 64 }) {
    if (transport === undefined || transport === null) throw new TypeError('SqlProvider needs a transport');
    if (!Number.isSafeInteger(limit) || limit < 1) throw new TypeError('invalid database limit');
    if (!Number.isSafeInteger(batch) || batch < 1) throw new TypeError('invalid database batch');
    this.#transport = transport;
    this.#limit = limit;
    this.#timeout = timeout;
    this.#most = connections;
    this.#batch = batch;
  }

  /** @returns {number} how many handles are open */
  get openHandles() {
    return this.#handles.size;
  }

  /** @returns {number} how many connections are open */
  get openConnections() {
    return this.#connections.size;
  }

  /** @param {string} path */
  listing(path) {
    const parts = componentsOf(path);
    if (!parts) return STATUS.invalid;
    return deviceListing(parts, [...this.#connections.keys()].sort((a,b) => a-b), FILES);
  }

  /**
   * Open the root, `clone`, a connection's folder or one of its files.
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
      const connection = this.#connect();
      return connection === null ? STATUS.noSpace : this.#handle('ctl', connection, flags);
    }
    const connection = /^[1-9]\d*$/u.test(first) ? this.#connections.get(Number(first)) : undefined;
    if (connection === undefined) return STATUS.notFound;
    const rest = parts.slice(1);
    if (rest.length === 0) return writing ? STATUS.isDirectory : this.#handle('folder', connection, flags);

    const file = /** @type {string} */ (rest[0]);
    if (!(/** @type {readonly string[]} */ (FILES).includes(file))) return STATUS.notFound;
    if (rest.length > 1) return STATUS.notDirectory;
    const kind = /** @type {Kind} */ (file);

    if (kind === 'ctl') return this.#handle('ctl', connection, flags);
    if (kind === 'query' || kind === 'params') {
      if (!writing || (flags & OPEN.read) !== 0 || connection.running) return STATUS.invalid;
      if ((flags & OPEN.truncate) !== 0) {
        if (kind === 'query') connection.queryLength = 0;
        else connection.paramsLength = 0;
      }
      return this.#handle(kind, connection, flags);
    }
    if (writing) return STATUS.invalid;
    if (kind === 'status') return connection.outcome === null ? STATUS.invalid : this.#handle(kind, connection, flags);
    if (kind === 'columns') return connection.columns === null ? STATUS.invalid : this.#handle(kind, connection, flags);

    // `data`: the open runs the statement. It holds nothing while it waits:
    // a program that lets the folder go meanwhile — Host+C and abort, say,
    // during a long query — closes the connection, which interrupts it.
    if (connection.running) return STATUS.invalid;
    return this.#run(connection).then((status) => {
      if (status !== STATUS.ok) {
        this.#release(connection);
        return status;
      }
      return this.#handle('data', connection, flags);
    });
  }

  /**
   * Make a connection, unless as many are open as may be.
   *
   * @returns {Connection | null} the connection, or null when there is no room
   */
  #connect() {
    if (this.#connections.size >= this.#most) return null;
    /** @type {Connection} */
    const connection = {
      number: this.#nextConnection,
      database: null,
      timeout: this.#timeout,
      started: false,
      id: null,
      opening: null,
      query: EMPTY,
      queryLength: 0,
      params: EMPTY,
      paramsLength: 0,
      running: false,
      result: null,
      outcome: null,
      columns: null,
      settled: Promise.resolve(),
      handles: 0,
      gone: false,
    };
    this.#nextConnection += 1;
    this.#connections.set(connection.number, connection);
    return connection;
  }

  /**
   * The transport's connection for a folder, opening it on the folder's
   * database with its first statement.
   *
   * @param {Connection} connection the folder
   * @returns {Promise<number>} the transport's number for it
   */
  #opened(connection) {
    if (connection.id !== null) return Promise.resolve(connection.id);
    if (connection.opening === null) {
      const name = /** @type {string} */ (connection.database);
      connection.opening = Promise.resolve()
        .then(() => this.#transport.open(name))
        .then((id) => {
          if (connection.gone) {
            // Let go while it opened: nobody is left to use it.
            this.#transport.close(id).catch(() => {});
            throw Object.assign(new Error('the connection is closed'), { kind: 'gone' });
          }
          connection.id = id;
          return id;
        });
      // A failed open is tried again by the next statement.
      connection.opening.catch(() => {
        connection.opening = null;
      });
    }
    return connection.opening;
  }

  /**
   * Run the statement `query` and `params` hold, using them up, and take its
   * first rows.
   *
   * @param {Connection} connection the folder
   * @returns {Promise<number>} {@link STATUS.ok} once it ran, or the status to answer
   */
  async #run(connection) {
    connection.running = true;
    const query = connection.query.slice(0, connection.queryLength);
    const params = connection.params.slice(0, connection.paramsLength);
    connection.queryLength = 0;
    connection.paramsLength = 0;
    connection.columns = null;
    connection.result = null;
    let succeeded = false;
    try {
      if (connection.database === null) throw new Refused('no database: write `database <name>` to ctl');
      const sql = textOf(query, 'the query');
      if (sql.trim() === '') throw new Refused('no statement: write one to query');
      const bindings = bindingsOf(textOf(params, 'params'));

      connection.started = true;
      await connection.settled;
      const id = await this.#opened(connection);
      if (connection.gone) return STATUS.notFound;
      const batch = await this.#transport.run(id, sql, bindings, connection.timeout, this.#batch);
      if (connection.gone) return STATUS.notFound;

      connection.outcome = { ok: true, changes: Number(batch.changes ?? 0), rowid: Number(batch.rowid ?? 0) };
      connection.columns = [...(batch.columns ?? [])].map(String);
      /** @type {Result} */
      const result = { base: 0, data: EMPTY, length: 0, done: batch.done === true, failed: null, fetching: null };
      connection.result = result;
      const taken = this.#take(connection, result, batch);
      if (taken !== STATUS.ok) return taken;
      succeeded = true;
      return STATUS.ok;
    } catch (error) {
      if (connection.gone) return STATUS.notFound;
      connection.outcome = { ok: false, message: wordsOf(error) };
      return kindOf(error) === 'busy' ? STATUS.busy : STATUS.invalid;
    } finally {
      if (!succeeded) connection.running = false;
    }
  }

  /**
   * Add a batch's rows to a result's text. A row past the limit ends the
   * statement: `-5`, with `error` in `status`.
   *
   * @param {Connection} connection the folder
   * @param {Result} result the result
   * @param {SqlBatch} batch what the bridge answered
   * @returns {number} {@link STATUS.ok}, or the status the rows failed with
   */
  #take(connection, result, batch) {
    const encoder = new TextEncoder();
    try {
      for (const row of batch.rows ?? []) {
        const line = encoder.encode(rowLine(row));
        if (line.length > this.#limit) {
          throw Object.assign(new Refused(`a row is past the device's limit of ${String(this.#limit)} bytes`), {
            status: STATUS.noSpace,
          });
        }
        result.data = grown(result.data, result.length, line);
        result.length += line.length;
      }
    } catch (error) {
      const status = /** @type {{ status?: number }} */ (error).status ?? STATUS.invalid;
      connection.outcome = { ok: false, message: wordsOf(error) };
      result.failed = status;
      this.#end(connection);
      return status;
    }
    if (batch.done === true) result.done = true;
    if (connection.outcome?.ok === true) {
      connection.outcome = { ok: true, changes: Number(batch.changes ?? 0), rowid: Number(batch.rowid ?? 0) };
    }
    return STATUS.ok;
  }

  /**
   * Fetch a result's next batch, once at a time, dropping the text before
   * `keep`: rows read past are not held.
   *
   * @param {Connection} connection the folder
   * @param {Result} result the result
   * @param {number} keep the first offset still wanted
   * @returns {Promise<void>} settles once the batch is in, or the rows broke off
   */
  #fetch(connection, result, keep) {
    if (result.fetching !== null) return result.fetching;
    const drop = Math.max(0, Math.min(keep - result.base, result.length));
    if (drop > 0) {
      result.data = result.data.slice(drop, result.length);
      result.length -= drop;
      result.base += drop;
    }
    result.fetching = Promise.resolve()
      .then(() => this.#transport.next(/** @type {number} */ (connection.id), this.#batch))
      .then(
        (batch) => {
          if (connection.result !== result) return;
          this.#take(connection, result, batch);
        },
        (error) => {
          if (connection.result !== result) return;
          connection.outcome = { ok: false, message: wordsOf(error) };
          result.failed = STATUS.invalid;
          result.done = true;
        },
      )
      .finally(() => {
        result.fetching = null;
      });
    return result.fetching;
  }

  /**
   * End a statement whose rows were not all read, so the next can run.
   *
   * @param {Connection} connection the folder
   */
  #end(connection) {
    const result = connection.result;
    if (result === null || result.done) return;
    result.done = true;
    const id = connection.id;
    if (id === null || connection.gone) return;
    const prior = connection.settled;
    connection.settled = prior
      .then(() => result.fetching)
      .then(() => this.#transport.end(id))
      .catch(() => {});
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
   * Let a connection go when nothing holds it, closing its SQLite connection:
   * a statement still running is interrupted, and a transaction left open is
   * rolled back.
   *
   * @param {Connection} connection the connection
   */
  #release(connection) {
    if (connection.handles > 0 || connection.gone) return;
    connection.gone = true;
    this.#connections.delete(connection.number);
    if (connection.id !== null) this.#transport.close(connection.id).catch(() => {});
  }

  /**
   * The text a `ctl`, `columns` or `status` handle reads.
   *
   * @param {Handle} open the handle
   * @returns {Uint8Array} its bytes
   */
  #textOf(open) {
    const connection = /** @type {Connection} */ (open.connection);
    if (open.kind === 'ctl') return new TextEncoder().encode(String(connection.number));
    if (open.kind === 'columns') {
      const names = /** @type {string[]} */ (connection.columns);
      return new TextEncoder().encode(`#(${names.map((name) => writeString(new MString(name))).join(' ')})`);
    }
    const outcome = /** @type {Outcome} */ (connection.outcome);
    return new TextEncoder().encode(
      outcome.ok ? `ok ${String(outcome.changes)} ${String(outcome.rowid)}` : `error ${outcome.message}`,
    );
  }

  /**
   * Close a handle. Closing `data` before its end ends the statement, and the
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
    if (open.kind === 'data') {
      this.#end(connection);
      connection.running = false;
    }
    connection.handles -= 1;
    this.#release(connection);
    return STATUS.ok;
  }

  /**
   * Read at a handle's offset and advance it. `data` answers the rows fetched
   * past the offset at once, or, when there are none, the next batch once it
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
    if (open.kind === 'query' || open.kind === 'params' || (open.flags & OPEN.read) === 0) return STATUS.invalid;
    if (open.kind !== 'data') {
      const text = this.#textOf(open);
      const count = Math.min(buffer.length, Math.max(0, text.length - open.offset));
      if (count > 0) buffer.set(text.subarray(open.offset, open.offset + count));
      open.offset += count;
      return count;
    }

    const connection = /** @type {Connection} */ (open.connection);
    const result = /** @type {Result} */ (connection.result);
    const start = open.offset - result.base;
    const count = Math.min(buffer.length, Math.max(0, result.length - start));
    if (count > 0 || buffer.length === 0) {
      if (count > 0) buffer.set(result.data.subarray(start, start + count));
      open.offset += count;
      return count;
    }
    if (result.failed !== null) return result.failed;
    if (result.done) return 0;
    return this.#fetch(connection, result, open.offset).then(() =>
      this.#handles.get(handle) === open ? this.read(handle, buffer) : STATUS.badHandle,
    );
  }

  /**
   * Move a handle's offset. `data` holds only the rows not yet read past, so
   * it seeks within them; its end is the statement's last row, so seeking
   * there fetches the rest, up to the limit.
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
    if (open.kind === 'query' || open.kind === 'params') return STATUS.invalid;
    if (!Number.isInteger(offset)) return STATUS.invalid;

    let base;
    let least = 0;
    if (open.kind === 'data') {
      const connection = /** @type {Connection} */ (open.connection);
      const result = /** @type {Result} */ (connection.result);
      least = result.base;
      if (whence === SEEK.end) {
        if (result.failed !== null) return result.failed;
        if (!result.done) {
          if (result.length > this.#limit) return STATUS.noSpace;
          return this.#fetch(connection, result, result.base).then(() =>
            this.#handles.get(handle) === open ? this.seek(handle, offset, whence) : STATUS.badHandle,
          );
        }
        base = result.base + result.length;
      }
    } else if (whence === SEEK.end) base = this.#textOf(open).length;
    if (whence === SEEK.start) base = 0;
    else if (whence === SEEK.current) base = open.offset;
    else if (whence !== SEEK.end) return STATUS.invalid;

    const next = /** @type {number} */ (base) + offset;
    if (next < least) return STATUS.invalid;
    open.offset = next;
    return next;
  }

  /**
   * List the root — `clone` and the open connections — or a connection's
   * files. A database is not listed: it is a name a program already knows.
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
   * Write `ctl`'s commands, or the bytes of `query` or `params`.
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
    if (connection === null || (open.flags & OPEN.write) === 0) return STATUS.invalid;

    if (open.kind === 'ctl') return this.#command(connection, bytes);
    if (connection.running) return STATUS.invalid;
    if (open.kind === 'query') {
      if (connection.queryLength + bytes.length > this.#limit) return STATUS.noSpace;
      connection.query = grown(connection.query, connection.queryLength, bytes);
      connection.queryLength += bytes.length;
      return bytes.length;
    }
    if (open.kind === 'params') {
      if (connection.paramsLength + bytes.length > this.#limit) return STATUS.noSpace;
      connection.params = grown(connection.params, connection.paramsLength, bytes);
      connection.paramsLength += bytes.length;
      return bytes.length;
    }
    return STATUS.invalid;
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
      const change = this.#change(connection, command, argument);
      if (change === null) return STATUS.invalid;
      changes.push(change);
    }
    for (const change of changes) change(connection);
    return bytes.length;
  }

  /**
   * What one `ctl` command does, or null when it is refused.
   *
   * @param {Connection} connection the connection, whose state decides whether `database` may change
   * @param {string} command the command's word
   * @param {string} argument the rest of the line
   * @returns {((connection: Connection) => void) | null} the change it makes
   */
  #change(connection, command, argument) {
    if (command === 'database') {
      if (connection.started || connection.running || !NAME.test(argument)) return null;
      const name = argument.toLowerCase();
      return (into) => {
        into.database = name;
      };
    }
    if (command === 'timeout') {
      if (!/^\d+$/u.test(argument)) return null;
      const ms = Number(argument);
      if (ms > LONGEST_WAIT) return null;
      return (into) => {
        into.timeout = ms;
      };
    }
    return null;
  }

  /**
   * @param {string} _path what to make
   * @returns {number} `-7`: a database is made by naming it
   */
  mkdir(_path) {
    return STATUS.invalid;
  }

  /**
   * @param {string} _path what to remove
   * @returns {number} `-7`: a database is emptied with SQL; a connection goes with its last handle
   */
  remove(_path) {
    return STATUS.invalid;
  }
}
