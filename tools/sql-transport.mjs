/**
 * `/dev/sql`'s transport in Node, for the paces: the same five calls and the
 * same tagged values as the desktop's bridge (`src-tauri/src/sql.rs`, reached
 * through `nativeSql` in `src/os/native.js`), answered by Node's own SQLite
 * (`node:sqlite`) over database files in a folder of the caller's.
 *
 * It follows the bridge where the device can see a difference: a database is
 * a name folded to lower case, a statement's first rows come with the run and
 * the rest a batch at a time, `changes` counts from the statement's start, a
 * lock held past the timeout is `busy`, and a statement still running refuses
 * the next. What `node:sqlite` cannot say — how many parameters a statement
 * takes, whether SQL follows the first statement — is the bridge's own
 * business, which `cargo test` holds; the device passes its words through.
 */

import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sqlFailure } from '../src/os/native.js';

/** @typedef {import('../src/os/native.js').SqlValue} SqlValue */
/** @typedef {import('../src/os/native.js').SqlBatch} SqlBatch */
/** @typedef {import('../src/os/native.js').SqlTransport} SqlTransport */

/** A database's name, as `file_of` in sql.rs takes one. */
const NAME = /^[A-Za-z0-9_-]{1,64}$/u;

/**
 * A failure as the bridge rejects one.
 *
 * @param {string} kind `failed`, `busy`, `interrupted` or `gone`
 * @param {string} message the words
 * @returns {Error} the failure, shaped as the page's
 */
function failure(kind, message) {
  return sqlFailure({ kind, message });
}

/**
 * SQLite's failure, by its code: 5 and 6 are a lock.
 *
 * @param {unknown} error what `node:sqlite` threw
 * @returns {Error} the failure
 */
function failureOf(error) {
  const code = /** @type {{ errcode?: number }} */ (error).errcode;
  const message = error instanceof Error ? error.message : String(error);
  return failure(code === 5 || code === 6 ? 'busy' : 'failed', message);
}

/**
 * A tagged value as Node binds it.
 *
 * @param {SqlValue} value the tagged value
 * @returns {null | bigint | number | string | Uint8Array} Node's
 */
function bound(value) {
  if (value === 'null') return null;
  if ('int' in value) {
    const n = BigInt(value.int);
    if (n < -(2n ** 63n) || n > 2n ** 63n - 1n) throw failure('failed', `${value.int} does not fit an INTEGER`);
    return n;
  }
  if ('real' in value) {
    const f = value.real === 'inf' ? Infinity : value.real === '-inf' ? -Infinity : Number(value.real);
    if (Number.isNaN(f)) throw failure('failed', 'a NaN is not a REAL');
    return f;
  }
  if ('text' in value) return value.text;
  return Uint8Array.from(value.blob);
}

/**
 * A value Node read, tagged as the bridge sends it.
 *
 * @param {unknown} value what a row held
 * @returns {SqlValue} the tagged value
 */
function tagged(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'bigint') return { int: value.toString() };
  if (typeof value === 'number') {
    if (value === Infinity) return { real: 'inf' };
    if (value === -Infinity) return { real: '-inf' };
    return { real: String(value) };
  }
  if (typeof value === 'string') return { text: value };
  if (value instanceof Uint8Array) return { blob: [...value] };
  throw new TypeError(`a value of no type: ${String(value)}`);
}

/**
 * The transport, and what it was asked.
 *
 * @param {string} folder where the databases' files go
 * @returns {SqlTransport & { calls: string[], open_: () => number }} the transport; `calls` names each call, `open_` counts open connections
 */
export function nodeSql(folder) {
  /** @type {Map<number, { db: DatabaseSync, rows: Iterator<unknown[]> | null, before: number }>} */
  const open = new Map();
  /** @type {string[]} */
  const calls = [];
  let next = 0;

  /** @param {number} id @returns {{ db: DatabaseSync, rows: Iterator<unknown[]> | null, before: number }} */
  const connected = (id) => {
    const connection = open.get(id);
    if (connection === undefined) throw failure('gone', 'the connection is closed');
    return connection;
  };

  /**
   * Up to `n` rows, at least one step, and the counts.
   *
   * @param {{ db: DatabaseSync, rows: Iterator<unknown[]> | null, before: number }} connection the connection
   * @param {number} n how many
   * @param {string[]} columns the statement's column names, for the first batch
   * @returns {SqlBatch} the batch
   */
  const take = (connection, n, columns) => {
    /** @type {SqlValue[][]} */
    const rows = [];
    let done = false;
    try {
      while (rows.length < Math.max(n, 1)) {
        const step = /** @type {Iterator<unknown[]>} */ (connection.rows).next();
        if (step.done === true) {
          done = true;
          break;
        }
        rows.push(step.value.map(tagged));
      }
    } catch (error) {
      // Reset the failed statement, as Rust's bridge drops (finalizes) it: a
      // statement left mid-step keeps its read snapshot, and the connection
      // would not see another's later commits.
      connection.rows?.return?.();
      connection.rows = null;
      throw failureOf(error);
    }
    if (done) connection.rows = null;
    const counts = /** @type {{ t: bigint, r: bigint }} */ (
      connection.db.prepare('select total_changes() as t, last_insert_rowid() as r').get()
    );
    return { columns, rows, done, changes: Number(counts.t) - connection.before, rowid: Number(counts.r) };
  };

  return {
    calls,
    open_: () => open.size,

    async open(name) {
      calls.push(`open ${name}`);
      if (!NAME.test(name)) throw failure('failed', `${name}: a database's name is 1 to 64 letters, digits, - and _`);
      const db = new DatabaseSync(join(folder, `${name.toLowerCase()}.db`));
      db.exec('PRAGMA journal_mode = WAL');
      next += 1;
      open.set(next, { db, rows: null, before: 0 });
      return next;
    },

    async run(id, sql, params, busyMs, rows) {
      calls.push(`run ${sql}`);
      const connection = connected(id);
      if (connection.rows !== null) throw failure('failed', 'a statement is still running');
      connection.db.exec(`PRAGMA busy_timeout = ${String(busyMs)}`);
      const before = /** @type {{ t: bigint }} */ (connection.db.prepare('select total_changes() as t').get());
      connection.before = Number(before.t);
      /** @type {import('node:sqlite').StatementSync} */
      let statement;
      try {
        statement = connection.db.prepare(sql);
      } catch (error) {
        throw failureOf(error);
      }
      statement.setReadBigInts(true);
      statement.setReturnArrays(true);
      const columns = statement.columns().map((column) => column.name);
      const values = params.map(bound);
      try {
        connection.rows = /** @type {Iterator<unknown[]>} */ (
          /** @type {unknown} */ (statement.iterate(.../** @type {any[]} */ (values)))
        );
      } catch (error) {
        throw failureOf(error);
      }
      return take(connection, rows, columns);
    },

    async next(id, rows) {
      calls.push('next');
      const connection = connected(id);
      if (connection.rows === null) throw failure('failed', 'no statement is running');
      return take(connection, rows, []);
    },

    async end(id) {
      calls.push('end');
      const connection = connected(id);
      connection.rows?.return?.();
      connection.rows = null;
    },

    async close(id) {
      calls.push('close');
      const connection = open.get(id);
      if (connection === undefined) return;
      connection.rows?.return?.();
      open.delete(id);
      connection.db.close();
    },
  };
}
