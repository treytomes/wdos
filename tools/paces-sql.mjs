/**
 * Database-device paces: `/dev/sql` (`src/fs/providers/sql.js`), a connection
 * as a folder of files — `clone`, `ctl`, `query`, `params`, `data`, `columns`
 * and `status` — after docs/fs.md, "The database device: `/dev/sql`".
 *
 * The device runs here against real SQLite: `tools/sql-transport.mjs` answers
 * the desktop bridge's five calls with Node's own `node:sqlite`, over database
 * files in a fresh temporary folder, so a row read back is what SQLite kept.
 * A transport in memory stands in where a check needs to hold a statement
 * still (a folder let go while its statement runs). The last check types the
 * docs' step-by-step at the compiled REPL and reads the rows with `read`.
 *
 * Run by `npm run paces`, after the record device's checks.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compiledKernel } from './cog-transcripts.mjs';
import { stripHeader } from './app-config.mjs';
import { check, group, report } from './paces-fixtures.mjs';
import { nodeSql } from './sql-transport.mjs';
import { COG_LIBRARY } from '../src/cog/kernel.js';
import { SEED_FILES } from '../src/cog/programs.js';
import { readAll } from '../src/cog/reader.js';
import { MString, NIL } from '../src/cog/values.js';
import { DEVICES } from '../src/fs/providers/console.js';
import { MemoryProvider } from '../src/fs/providers/memory.js';
import { SqlProvider, bindingsOf, rowLine } from '../src/fs/providers/sql.js';
import { createRoot } from '../src/fs/root.js';
import { OPEN, STATUS } from '../src/fs/status.js';
import { Vfs } from '../src/fs/vfs.js';
import { Host, Machine, Memory, SYSCALL } from '../src/os/index.js';

/** Read and write, as `open-input-output-file` opens `ctl`. */
const BOTH = OPEN.read | OPEN.write;

/** Write, starting the file again, as `call-with-output-file` opens one. */
const FRESH = OPEN.write | OPEN.create | OPEN.truncate;

/** @param {string} text UTF-8 text @returns {Uint8Array} its bytes */
const bytes = (text) => new TextEncoder().encode(text);

/** @param {Uint8Array} data bytes @returns {string} them as text */
const text = (data) => new TextDecoder().decode(data);

/** The folders the checks made, removed at the end. */
const folders = /** @type {string[]} */ ([]);

/** @returns {string} a fresh folder for database files */
function folder() {
  const made = mkdtempSync(join(tmpdir(), 'wdos-sql-'));
  folders.push(made);
  return made;
}

/**
 * A table with `/dev/sql` mounted over real SQLite, and the transport.
 *
 * @param {Partial<ConstructorParameters<typeof SqlProvider>[0]>} [options] the device's options
 * @returns {{ vfs: Vfs, sql: ReturnType<typeof nodeSql>, device: SqlProvider }} the table, transport and device
 */
function mounted(options = {}) {
  const sql = nodeSql(folder());
  const device = new SqlProvider({ transport: sql, ...options });
  const vfs = new Vfs().mount('/', new MemoryProvider({ now: () => 0 })).mount('/dev/sql', device);
  return { vfs, sql, device };
}

/**
 * Open a path, and insist it opened.
 *
 * @param {Vfs} vfs the table
 * @param {string} path what to open
 * @param {number} flags bits from {@link OPEN}
 * @returns {Promise<number>} the handle
 */
async function opened(vfs, path, flags) {
  const handle = await vfs.open(path, flags);
  assert.ok(handle >= 0, `${path} opens (${String(handle)})`);
  return handle;
}

/**
 * Everything a handle reads, to its end.
 *
 * @param {Vfs} vfs the table
 * @param {number} handle the open handle
 * @param {number} [size=64] how much each read asks for
 * @returns {Promise<string>} the text
 */
async function drain(vfs, handle, size = 64) {
  const buffer = new Uint8Array(size);
  let out = '';
  for (;;) {
    const count = await vfs.read(handle, buffer);
    assert.ok(count >= 0, `a read answers bytes (${String(count)})`);
    if (count === 0) return out;
    out += text(buffer.subarray(0, count));
  }
}

/**
 * A whole file's text: open, read, close.
 *
 * @param {Vfs} vfs the table
 * @param {string} path the file
 * @returns {Promise<string>} its text
 */
async function cat(vfs, path) {
  const handle = await opened(vfs, path, OPEN.read);
  const out = await drain(vfs, handle);
  await vfs.close(handle);
  return out;
}

/**
 * Write a whole file, as `call-with-output-file` does.
 *
 * @param {Vfs} vfs the table
 * @param {string} path the file
 * @param {string} content its text
 */
async function put(vfs, path, content) {
  const handle = await opened(vfs, path, FRESH);
  const data = bytes(content);
  assert.equal(await vfs.write(handle, data), data.length, `${path} takes the write`);
  await vfs.close(handle);
}

/**
 * A folder: `clone` opened, its number read, `database` said.
 *
 * @param {Vfs} vfs the table
 * @param {string} [database] the database, unless the check says it
 * @returns {Promise<{ ctl: number, dir: string }>} the `ctl` handle and the folder's path
 */
async function connection(vfs, database = 'notes') {
  const ctl = await opened(vfs, '/dev/sql/clone', BOTH);
  const number = await drain(vfs, ctl);
  assert.match(number, /^\d+$/u, 'ctl reads its number');
  if (database !== '') {
    const line = bytes(`database ${database}\n`);
    assert.equal(await vfs.write(ctl, line), line.length);
  }
  return { ctl, dir: `/dev/sql/${number}` };
}

/**
 * Run one statement and read every row: write `query` and `params`, open
 * `data`, read it to its end and close it.
 *
 * @param {Vfs} vfs the table
 * @param {string} dir the folder
 * @param {string} sql the statement
 * @param {string} [params] its parameters, as Lisp data
 * @returns {Promise<string>} the rows' text, or the status `data` answered as `!<status>`
 */
async function run(vfs, dir, sql, params = '') {
  await put(vfs, `${dir}/query`, sql);
  if (params !== '') await put(vfs, `${dir}/params`, params);
  const data = await vfs.open(`${dir}/data`, OPEN.read);
  if (data < 0) return `!${String(data)}`;
  const rows = await drain(vfs, data);
  await vfs.close(data);
  return rows;
}

/**
 * @param {Vfs} vfs the table to list
 * @param {string} path the directory to list
 * @returns {Promise<string[]>} the names, `.` and `..` aside
 */
async function list(vfs, path) {
  const handle = await opened(vfs, path, OPEN.read);
  /** @type {string[]} */
  const names = [];
  const buffer = new Uint8Array(32);
  for (let index = 2; index < 40; index += 1) {
    const count = await vfs.scan(handle, index, buffer);
    if (count === 0) break;
    names.push(text(buffer.subarray(0, /** @type {number} */ (count))));
  }
  await vfs.close(handle);
  return names;
}

group('sql');

await check('the device is at /dev/sql where a transport is given, and only there', async () => {
  const sql = nodeSql(folder());
  const vfs = createRoot({ sql });
  assert.ok(vfs.mounts.includes('/dev/sql'), 'the device is a mount');
  assert.deepEqual(await list(vfs, '/dev'), [...DEVICES, 'snd', 'clipboard', 'toast', 'hash', 'inflate', 'sql'], '`dir /dev` shows it');
  assert.deepEqual(await list(vfs, '/dev/sql'), ['clone'], 'the root lists clone and no database');
  const browser = createRoot();
  assert.ok(!browser.mounts.includes('/dev/sql'), 'a browser has no /dev/sql');
  assert.equal(await browser.open('/dev/sql/clone', BOTH), STATUS.notFound);
  assert.throws(() => new SqlProvider(/** @type {any} */ ({})), /transport/u);
});

await check('clone makes a numbered folder of six files, and numbers are never reused', async () => {
  const { vfs, sql } = mounted();
  const a = await connection(vfs, '');
  assert.equal(a.dir, '/dev/sql/1');
  assert.deepEqual(await list(vfs, '/dev/sql'), ['clone', '1']);
  assert.deepEqual(await list(vfs, a.dir), ['ctl', 'query', 'params', 'data', 'columns', 'status']);
  assert.equal(await cat(vfs, `${a.dir}/ctl`), '1', 'ctl in the folder reads the number too, with no newline');
  await vfs.close(a.ctl);
  assert.deepEqual(await list(vfs, '/dev/sql'), ['clone'], 'the folder went with its last handle');
  const b = await connection(vfs, '');
  assert.equal(b.dir, '/dev/sql/2', 'a number is never given twice');
  assert.equal(await vfs.open('/dev/sql/1/ctl', OPEN.read), STATUS.notFound);
  assert.equal(await vfs.open(`${b.dir}/nothing`, OPEN.read), STATUS.notFound);
  assert.equal(await vfs.open('/dev/sql/notes', OPEN.read), STATUS.notFound, 'a database is not a path under the device');
  assert.equal(await vfs.open('/dev/sql/clone/x', OPEN.read), STATUS.notDirectory);
  assert.equal(await vfs.open(`${b.dir}/ctl/x`, OPEN.read), STATUS.notDirectory);
  assert.equal(await vfs.open(`${b.dir}`, OPEN.write), STATUS.isDirectory);
  assert.equal(await vfs.mkdir('/dev/sql/x'), STATUS.invalid);
  assert.equal(await vfs.remove(`${b.dir}/query`), STATUS.invalid);
  assert.deepEqual(sql.calls, [], 'no folder asked SQLite anything: a connection opens with its first statement');
  await vfs.close(b.ctl);
});

await check('the docs\' step by step: a table, a row put in with parameters, the rows read back', async () => {
  const { vfs, sql } = mounted();
  const { ctl, dir } = await connection(vfs, 'Notes');
  assert.equal(await vfs.open(`${dir}/status`, OPEN.read), STATUS.invalid, 'status has nothing to say before a statement');
  assert.equal(await vfs.open(`${dir}/columns`, OPEN.read), STATUS.invalid, 'nor columns');

  assert.equal(await run(vfs, dir, 'create table if not exists people (id integer primary key, name text, age integer)'), '');
  assert.equal(await cat(vfs, `${dir}/status`), 'ok 0 0');
  assert.equal(await cat(vfs, `${dir}/columns`), '#()', 'a statement with no columns has #()');
  assert.equal(await run(vfs, dir, 'insert into people (name, age) values (?, ?)', '"ada" 36'), '');
  assert.equal(await cat(vfs, `${dir}/status`), 'ok 1 1');
  assert.equal(await run(vfs, dir, 'select id, name, age from people'), '#(1 "ada" 36)\n');
  assert.equal(await cat(vfs, `${dir}/columns`), '#("id" "name" "age")');
  assert.equal(await cat(vfs, `${dir}/status`), 'ok 0 1', 'a SELECT changed nothing; the row id is the connection\'s last');
  assert.equal(sql.calls[0], 'open notes', 'the name was folded to lower case, and opened once');
  assert.equal(sql.calls.filter((call) => call.startsWith('open')).length, 1);
  await vfs.close(ctl);
  assert.equal(sql.open_(), 0, 'the folder\'s last handle closed its connection');
});

await check('values cross both ways as Lisp data, and rows read back with read', async () => {
  const { vfs } = mounted();
  const { ctl, dir } = await connection(vfs);
  await run(vfs, dir, 'create table v (i, r, s, b, n)');
  const params = [
    '9223372036854775807 1.5 "ada\\nlove \\"lace\\" \\\\ λ" #(0 255 16) ()',
    '-9223372036854775808 1e21 "" #() #t',
    '0 +inf.0 "tab\\there" #(7) #f',
    '-1 -inf.0 "x" () -0.0',
  ];
  for (const values of params) assert.equal(await run(vfs, dir, 'insert into v values (?, ?, ?, ?, ?)', values), '');
  const rows = await run(vfs, dir, 'select i, r, s, b, n from v order by rowid');
  const lines = rows.split('\n');
  assert.equal(lines.length, 5, 'one row a line, and a newline in a string stays escaped');
  assert.equal(lines[0], '#(9223372036854775807 1.5 "ada\\nlove \\"lace\\" \\\\ λ" #(0 255 16) ())');
  assert.equal(lines[1], '#(-9223372036854775808 1.0e21 "" #() 1)', '#t binds as 1, and a float prints as write prints one');
  assert.equal(lines[2], '#(0 +inf.0 "tab\\there" #(7) 0)');
  assert.match(/** @type {string} */ (lines[3]), /^#\(-1 -inf\.0 "x" \(\) -?0\.0\)$/u);
  const read = /** @type {any[][]} */ (readAll(rows));
  assert.equal(read.length, 4, 'read takes every row');
  assert.equal(read[0]?.[0], 2n ** 63n - 1n, '64 bits arrive exact');
  assert.equal(read[1]?.[0], -(2n ** 63n));
  assert.ok(read[0]?.[2] instanceof MString && read[0][2].text === 'ada\nlove "lace" \\ λ', 'text survives');
  assert.deepEqual(read[0]?.[3], [0n, 255n, 16n], 'a BLOB is a vector of its bytes');
  assert.equal(read[0]?.[4], NIL, 'NULL is ()');
  assert.equal(read[2]?.[1], Infinity);
  await vfs.close(ctl);
});

await check('a parameter that is not one is refused before SQLite is asked, and says why', async () => {
  const { vfs, sql } = mounted();
  const { ctl, dir } = await connection(vfs);
  await run(vfs, dir, 'create table t (x)');
  const before = sql.calls.length;
  for (const [given, words] of /** @type {[string, string][]} */ ([
    ['foo', 'a parameter is an integer, a float, a string, (), #t, #f or a vector of bytes: foo'],
    ['1/2', 'a parameter is an integer'],
    ["'(1 2)", 'a parameter is an integer'],
    ['#\\a', 'a parameter is an integer'],
    ['9223372036854775808', '9223372036854775808 does not fit an INTEGER'],
    ['+nan.0', 'a NaN is not a REAL'],
    ['#(1 256)', 'a vector parameter is a BLOB, its items integers from 0 to 255: #(1 256)'],
    ['"open', 'params: unterminated string'],
  ])) {
    assert.equal(await run(vfs, dir, 'insert into t values (?)', given), `!${String(STATUS.invalid)}`, given);
    const status = await cat(vfs, `${dir}/status`);
    assert.ok(status.startsWith('error ') && status.includes(words), `${given}: ${status}`);
  }
  assert.equal(sql.calls.length, before, 'none of them reached SQLite');
  assert.deepEqual(bindingsOf('#t #f () 3 "s" 2.5'), [{ int: '1' }, { int: '0' }, 'null', { int: '3' }, { text: 's' }, { real: '2.5' }]);
  assert.equal(rowLine([{ text: 'a\nb' }, 'null', { real: '100' }, { blob: [1] }]), '#("a\\nb" () 100.0 #(1))\n');
  await vfs.close(ctl);
});

await check('a statement that fails says so at data\'s open, in SQLite\'s words', async () => {
  const { vfs } = mounted();
  const nameless = await connection(vfs, '');
  assert.equal(await run(vfs, nameless.dir, 'select 1'), `!${String(STATUS.invalid)}`, 'no database is -7');
  assert.match(await cat(vfs, `${nameless.dir}/status`), /^error no database/u);
  await vfs.close(nameless.ctl);

  const { ctl, dir } = await connection(vfs);
  const data = await vfs.open(`${dir}/data`, OPEN.read);
  assert.equal(data, STATUS.invalid, 'no statement is -7');
  assert.match(await cat(vfs, `${dir}/status`), /^error no statement/u);
  assert.equal(await run(vfs, dir, 'selec 1'), `!${String(STATUS.invalid)}`);
  assert.equal(await cat(vfs, `${dir}/status`), 'error near "selec": syntax error');
  assert.equal(await vfs.open(`${dir}/columns`, OPEN.read), STATUS.invalid, 'a statement that did not run has no columns');
  await run(vfs, dir, 'create table u (k text unique)');
  await run(vfs, dir, "insert into u values ('a')");
  assert.equal(await run(vfs, dir, "insert into u values ('a')"), `!${String(STATUS.invalid)}`);
  assert.equal(await cat(vfs, `${dir}/status`), 'error UNIQUE constraint failed: u.k');
  assert.equal(await run(vfs, dir, 'select count(*) from u'), '#(1)\n', 'and the connection goes on');
  await vfs.close(ctl);
});

await check('data uses query and params up, whether the statement ran or not', async () => {
  const { vfs } = mounted();
  const { ctl, dir } = await connection(vfs);
  await put(vfs, `${dir}/query`, 'select ?');
  await put(vfs, `${dir}/params`, '7');
  assert.equal(await cat(vfs, `${dir}/data`), '#(7)\n');
  assert.equal(await vfs.open(`${dir}/data`, OPEN.read), STATUS.invalid, 'the next open has no statement');
  await put(vfs, `${dir}/query`, 'selec');
  await put(vfs, `${dir}/params`, '1');
  assert.equal(await vfs.open(`${dir}/data`, OPEN.read), STATUS.invalid);
  await put(vfs, `${dir}/query`, 'select 2');
  assert.equal(await cat(vfs, `${dir}/data`), '#(2)\n', 'the failed statement\'s params were not left for this one');

  const query = await opened(vfs, `${dir}/query`, FRESH);
  await vfs.write(query, bytes('select '));
  await vfs.close(query);
  const more = await opened(vfs, `${dir}/query`, OPEN.write);
  await vfs.write(more, bytes('3'));
  await vfs.close(more);
  assert.equal(await cat(vfs, `${dir}/data`), '#(3)\n', 'writes append across opens without truncate');
  assert.equal(await vfs.open(`${dir}/query`, OPEN.read), STATUS.invalid, 'query is written, never read');
  assert.equal(await vfs.open(`${dir}/params`, BOTH), STATUS.invalid);
  assert.equal(await vfs.open(`${dir}/status`, OPEN.write), STATUS.invalid);
  await vfs.close(ctl);
});

await check('a ctl write is taken whole or not at all; database is fixed by the first statement', async () => {
  const { vfs, sql } = mounted();
  const { ctl, dir } = await connection(vfs, '');
  for (const refused of ['database', 'database a/b', 'database ..', `database ${'x'.repeat(65)}`, 'timeout -1', 'timeout soon', 'url http://x', 'database a\nbogus']) {
    assert.equal(await vfs.write(ctl, bytes(refused)), STATUS.invalid, refused);
  }
  const lines = bytes('database First\r\n\n  timeout 0  \ndatabase second_db-2');
  assert.equal(await vfs.write(ctl, lines), lines.length, 'blank lines and CRLF are fine; database given again replaces');
  assert.equal(await run(vfs, dir, 'select 1'), '#(1)\n');
  assert.equal(sql.calls[0], 'open second_db-2');
  assert.equal(await vfs.write(ctl, bytes('database other')), STATUS.invalid, 'after the first statement the database is fixed');
  assert.equal(await vfs.write(ctl, bytes('timeout 100')), 11, 'timeout may change any time');
  assert.equal(await drain(vfs, ctl), '', 'ctl\'s number was read already');
  await vfs.close(ctl);
});

await check('one folder is one connection: a transaction spans statements, and going rolls it back', async () => {
  const { vfs } = mounted();
  const a = await connection(vfs, 'shared');
  const b = await connection(vfs, 'shared');
  await run(vfs, a.dir, 'create table t (x)');
  await run(vfs, a.dir, 'begin');
  await run(vfs, a.dir, 'insert into t values (1)');
  assert.equal(await run(vfs, a.dir, 'select count(*) from t'), '#(1)\n', 'the folder sees its own transaction');
  assert.equal(await run(vfs, b.dir, 'select count(*) from t'), '#(0)\n', 'another folder does not, yet: WAL lets it read');
  await run(vfs, a.dir, 'commit');
  assert.equal(await run(vfs, b.dir, 'select count(*) from t'), '#(1)\n');

  await run(vfs, b.dir, 'begin');
  await run(vfs, b.dir, 'insert into t values (2)');
  await vfs.close(b.ctl);
  assert.equal(await run(vfs, a.dir, 'select count(*) from t'), '#(1)\n', 'a folder that went with its transaction open rolled it back');
  await vfs.close(a.ctl);
});

await check('a lock held past timeout is -8, something to try again', async () => {
  const { vfs } = mounted();
  const a = await connection(vfs, 'locked');
  const b = await connection(vfs, 'locked');
  await vfs.write(b.ctl, bytes('timeout 30'));
  await run(vfs, a.dir, 'create table t (x)');
  await run(vfs, a.dir, 'begin immediate');
  await run(vfs, a.dir, 'insert into t values (1)');
  assert.equal(await run(vfs, b.dir, 'insert into t values (2)'), `!${String(STATUS.busy)}`);
  assert.match(await cat(vfs, `${b.dir}/status`), /^error database is locked/u);
  await run(vfs, a.dir, 'commit');
  assert.equal(await run(vfs, b.dir, 'insert into t values (2)'), '', 'once the lock is let go, the same statement runs');
  assert.equal(await cat(vfs, `${b.dir}/status`), 'ok 1 2');
  await vfs.close(a.ctl);
  await vfs.close(b.ctl);
});

await check('rows are fetched as they are read, and data closed early ends the statement', async () => {
  const { vfs, sql } = mounted({ batch: 2 });
  const { ctl, dir } = await connection(vfs);
  const counting = 'with recursive c(x) as (select 1 union all select x + 1 from c where x < 5) select x from c';
  await put(vfs, `${dir}/query`, counting);
  const data = await opened(vfs, `${dir}/data`, OPEN.read);
  assert.equal(sql.calls.filter((call) => call === 'next').length, 0, 'the open took the first batch alone');
  const buffer = new Uint8Array(5);
  assert.equal(text(buffer.subarray(0, await vfs.read(data, buffer))), '#(1)\n');
  assert.equal(text(buffer.subarray(0, await vfs.read(data, buffer))), '#(2)\n');
  assert.equal(sql.calls.filter((call) => call === 'next').length, 0, 'nothing more was fetched while rows remained');
  assert.equal(text(buffer.subarray(0, await vfs.read(data, buffer))), '#(3)\n', 'the next read fetched the next batch');
  assert.equal(sql.calls.filter((call) => call === 'next').length, 1);
  assert.equal(await vfs.open(`${dir}/data`, OPEN.read), STATUS.invalid, 'data opens one statement at a time');
  assert.equal(await vfs.open(`${dir}/query`, FRESH), STATUS.invalid, 'and query cannot change under it');
  assert.equal(await vfs.write(ctl, bytes('database other')), STATUS.invalid);
  assert.equal(await vfs.seek(data, 0, 0), STATUS.invalid, 'rows read past are not held');
  await vfs.close(data);
  assert.equal(await run(vfs, dir, 'select 7'), '#(7)\n', 'closing early ended it, so the next statement runs');
  assert.ok(sql.calls.includes('end'));

  await put(vfs, `${dir}/query`, counting);
  const whole = await opened(vfs, `${dir}/data`, OPEN.read);
  assert.equal(await vfs.seek(whole, 0, 2), 25, 'seeking to the end fetches every row');
  assert.equal(await vfs.seek(whole, 0, 0), 0);
  assert.equal(await drain(vfs, whole, 3), '#(1)\n#(2)\n#(3)\n#(4)\n#(5)\n');
  await vfs.close(whole);
  await vfs.close(ctl);
});

await check('the limits: query and params past 4 MiB, a row past it, sixteen connections', async () => {
  const { vfs } = mounted({ limit: 64, connections: 3 });
  const { ctl, dir } = await connection(vfs);
  const query = await opened(vfs, `${dir}/query`, FRESH);
  assert.equal(await vfs.write(query, new Uint8Array(65)), STATUS.noSpace, 'query is bounded');
  await vfs.close(query);
  const params = await opened(vfs, `${dir}/params`, FRESH);
  assert.equal(await vfs.write(params, new Uint8Array(65)), STATUS.noSpace, 'and so is params');
  await vfs.close(params);
  assert.equal(await run(vfs, dir, "select 'small'"), '#("small")\n');
  assert.equal(await run(vfs, dir, 'select ?', `"${'x'.repeat(60)}"`), `!${String(STATUS.noSpace)}`, 'a row past the limit');
  assert.match(await cat(vfs, `${dir}/status`), /^error a row is past the device's limit of 64 bytes/u);
  assert.equal(await run(vfs, dir, 'select 1'), '#(1)\n', 'and the statement ended');
  const b = await connection(vfs, '');
  const c = await connection(vfs, '');
  assert.equal(await vfs.open('/dev/sql/clone', BOTH), STATUS.noSpace, 'one connection more than may be open is -5');
  await vfs.close(c.ctl);
  const d = await connection(vfs, '');
  await vfs.close(d.ctl);
  await vfs.close(b.ctl);
  await vfs.close(ctl);
  assert.throws(() => new SqlProvider({ transport: nodeSql(folder()), limit: 0 }));
  assert.throws(() => new SqlProvider({ transport: nodeSql(folder()), batch: 0 }));
});

await check('a folder let go while its statement runs closes the connection, and the open is -2', async () => {
  /** @type {string[]} */
  const calls = [];
  /** @type {(() => void) | null} */
  let stop = null;
  /** @type {import('../src/os/native.js').SqlTransport} */
  const held = {
    open: async () => 9,
    run: () =>
      new Promise((_, reject) => {
        calls.push('run');
        stop = () => reject(Object.assign(new Error('interrupted'), { kind: 'interrupted' }));
      }),
    next: async () => ({ columns: [], rows: [], done: true, changes: 0, rowid: 0 }),
    end: async () => {
      calls.push('end');
    },
    close: async (id) => {
      calls.push(`close ${String(id)}`);
      stop?.();
    },
  };
  const device = new SqlProvider({ transport: held });
  const vfs = new Vfs().mount('/dev/sql', device);
  const { ctl, dir } = await connection(vfs);
  await put(vfs, `${dir}/query`, 'select sum(x) from forever');
  const opening = vfs.open(`${dir}/data`, OPEN.read);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['run']);
  await vfs.close(ctl);
  assert.equal(await opening, STATUS.notFound, 'nobody is left to read it');
  assert.deepEqual(calls, ['run', 'close 9'], 'closing the connection interrupts the statement');
  assert.equal(device.openConnections, 0);
  assert.equal(device.openHandles, 0);
});

await check('a statement is run and read through a machine\'s own syscalls', async () => {
  const { vfs } = mounted();
  const memory = new Memory();
  const machine = new Host({ memory, terminal: { print() {}, clear() {} }, vfs });
  memory.writeBytes(0x100, [...bytes('/dev/sql/clone'), 0]);
  const ctl = machine.syscall(SYSCALL.open, 0x100, BOTH);
  assert.ok(ctl >= 0, 'clone opens at once');
  const command = bytes('database calls\n');
  memory.writeBytes(0x300, [...command]);
  assert.equal(machine.syscall(SYSCALL.write_file, ctl, 0x300, command.length), command.length);
  await put(vfs, '/dev/sql/1/query', 'select 6 * 7');
  memory.writeBytes(0x100, [...bytes('/dev/sql/1/data'), 0]);
  assert.equal(machine.syscall(SYSCALL.open, 0x100, OPEN.read), STATUS.pending, 'data runs the statement, so the kernel asks again');
  let data = /** @type {number} */ (STATUS.pending);
  for (let tries = 0; tries < 50 && data === STATUS.pending; tries += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    data = machine.syscall(SYSCALL.open, 0x100, OPEN.read);
  }
  assert.ok(data >= 0, `and the retry finds it (${String(data)})`);
  const count = machine.syscall(SYSCALL.read, data, 0x200, 64);
  assert.equal(text(memory.readBytes(0x200, count)), '#(42)\n');
});

/**
 * Type lines at a compiled REPL whose `/dev/sql` is real SQLite, and answer
 * what it printed once the last line has been read.
 *
 * @param {string[]} lines what to type, in order
 * @returns {Promise<{ shown: string, sql: ReturnType<typeof nodeSql> }>} the screen's text, banner aside, and the transport
 */
async function typed(lines) {
  const queue = [...lines];
  let output = '';
  let drained = false;
  const terminal = {
    canInput: true,
    column: 0,
    row: 0,
    /** @param {string} printed */
    print(printed) {
      output += printed;
    },
    clear() {},
    input() {
      const next = queue.shift();
      if (next !== undefined) return Promise.resolve(next);
      drained = true;
      return new Promise(() => {});
    },
  };
  /** @type {Machine | undefined} */
  let machine;
  const seed = COG_LIBRARY.filter((file) => file.startsWith('lib/')).map(
    (file) => /** @type {const} */ ([`/${file}`, readFileSync(file, 'utf8')]),
  );
  const sql = nodeSql(folder());
  const vfs = createRoot({
    sink: (printed) => /** @type {Machine} */ (machine).host.printCells(printed),
    seed: [...SEED_FILES, ...seed],
    sql,
  });
  /** @type {import('../src/wasm/repl-worker-kernel.js').WorkerPort[]} */
  const ports = [];
  machine = new Machine({ terminal, vfs, kernel: compiledKernel(true, ports) });
  machine.boot();
  try {
    const start = Date.now();
    while (!drained && machine.status === 'running' && Date.now() - start < 60000) {
      machine.tick();
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    assert.ok(drained, output);
    return { shown: stripHeader(output), sql };
  } finally {
    await Promise.all(ports.map((port) => port.terminate()));
  }
}

await check('compiled: the docs\' step by step at the prompt, rows read with read', async () => {
  const { shown, sql } = await typed([
    '(define ctl (open-input-output-file "/dev/sql/clone"))',
    '(define dir (string-append "/dev/sql/" (number->string (read ctl)) "/"))',
    '(write-string "database notes\\n" ctl)',
    '(define (put file proc) (call-with-output-file (string-append dir file) proc))',
    '(define (rows) (call-with-input-file (string-append dir "data") (lambda (p) (let loop ((acc (quote ()))) (let ((r (read p))) (if (eof-object? r) (reverse acc) (loop (cons r acc))))))))',
    '(define (line file) (call-with-input-file (string-append dir file) read-line))',
    '(put "query" (lambda (p) (write-string "create table people (id integer primary key, name text, age integer)" p)))',
    '(rows)',
    '(put "query" (lambda (p) (write-string "insert into people (name, age) values (?, ?)" p)))',
    '(put "params" (lambda (p) (write "ada\\nlovelace" p) (write-char #\\space p) (write 36 p)))',
    '(rows)',
    '(display (list "STATUS" (line "status")))',
    '(put "query" (lambda (p) (write-string "select id, name, age, 9223372036854775807, 0.5, x\'00ff\' from people" p)))',
    '(define got (rows))',
    '(display (list "ROWS" (length got) (string=? (vector-ref (car got) 1) "ada\\nlovelace") (vector-ref (car got) 3) (vector-ref (car got) 5)))',
    '(display (list "COLUMNS" (call-with-input-file (string-append dir "columns") read)))',
    '(close-port ctl)',
    '(display (list "LEFT" (directory-list "/dev/sql")))',
  ]);
  assert.ok(!shown.includes('error:'), shown);
  assert.ok(shown.includes('(STATUS ok 1 1)'), shown);
  assert.ok(shown.includes('(ROWS 1 #t 9223372036854775807 #(0 255))'), shown);
  assert.ok(shown.includes('(COLUMNS #(id name age 9223372036854775807 0.5 x\'00ff\'))'), shown);
  assert.ok(shown.includes('(LEFT (clone))'), shown);
  assert.equal(sql.open_(), 0, 'closing ctl closed the connection');
});

group('sql library');

await check("(require 'sql): open, run with parameters, rows as vectors beside the columns, close", async () => {
  const { shown, sql } = await typed([
    "(require 'sql)",
    '(define db (sql-open "Notes"))',
    '(display (list "NAME" (sql-connection-name db) (sql-connection? db) (sql-connection? 1) db))',
    '(sql-run db "create table people (id integer primary key, name text, age integer, photo blob)")',
    '(define put (sql-run db "insert into people (name, age, photo) values (?, ?, ?)" "ada" 36 (bytevector 0 255)))',
    '(display (list "PUT" (sql-result-changes put) (sql-result-rowid put) (sql-result-rows put) (sql-result-columns put)))',
    '(sql-run db "insert into people (name, age, photo) values (?, ?, ?)" "grace" 85 (quote ()))',
    '(define r (sql-run db "select id, name, age, photo from people order by id"))',
    '(write (list "GOT" (sql-result-columns r) (sql-result-rows r) (sql-result? r) r))',
    '(sql-close db)',
    '(sql-close db)',
    '(display (list "LEFT" (directory-list "/dev/sql")))',
  ]);
  assert.ok(!shown.includes('error:'), shown);
  assert.ok(shown.includes('(NAME notes #t #f #<sql-connection>)'), shown);
  assert.ok(shown.includes('(PUT 1 1 () ())'), shown);
  assert.ok(shown.includes('("GOT" ("id" "name" "age" "photo") (#(1 "ada" 36 #(0 255)) #(2 "grace" 85 ())) #t #<sql-result>)'), shown);
  assert.ok(shown.includes('(LEFT (clone))'), shown);
  assert.equal(sql.calls.filter((call) => call.startsWith('open')).join(), 'open notes', 'one database, opened once');
  assert.equal(sql.open_(), 0, 'sql-close closed the connection');
});

await check('sql: errors in SQLite\'s words, transactions that commit or roll back, closed connections refused', async () => {
  const why = (/** @type {string} */ form) => `(display (guard (e (#t (list "E" (error-object-message e)))) ${form}))`;
  const { shown, sql } = await typed([
    "(require 'sql)",
    '(define db (sql-open "tx"))',
    '(sql-run db "create table t (x integer unique)")',
    why('(sql-run db "selec 1")'),
    why('(sql-run db "select ?" (quote foo))'),
    why('(sql-run db "insert into t values (1), (1)")'),
    why('(sql-open "a/b")'),
    why('(parameterize ((sql-timeout -1)) (sql-run db "select 1"))'),
    '(display (list "TX" (sql-transaction db (lambda () (sql-run db "insert into t values (1)") (sql-run db "insert into t values (2)") 42))))',
    '(display (guard (e (#t "ROLLED")) (sql-transaction db (lambda () (sql-run db "insert into t values (3)") (error "stop")))))',
    '(display (list "COUNT" (sql-result-rows (sql-run db "select count(*) from t"))))',
    '(display (call-with-sql-connection "tx" (lambda (other) (list "OTHER" (sql-result-rows (sql-run other "select x from t order by x"))))))',
    '(sql-close db)',
    why('(sql-run db "select 1")'),
    '(display (list "LEFT" (directory-list "/dev/sql")))',
  ]);
  assert.ok(shown.includes('(E sql-run: near "selec": syntax error)'), shown);
  assert.ok(shown.includes('(E sql-run: a parameter is an integer, a float, a string, (), #t, #f or a vector of bytes: foo)'), shown);
  assert.ok(shown.includes('(E sql-run: UNIQUE constraint failed: t.x)'), shown);
  assert.ok(shown.includes("(E sql-open: a database's name is 1 to 64 letters, digits, - and _)"), shown);
  assert.ok(shown.includes('(E sql-run: sql-timeout must be a whole number of milliseconds from 0 to 86400000)'), shown);
  assert.ok(shown.includes('(TX 42)'), shown);
  assert.ok(shown.includes('ROLLED'), shown);
  assert.ok(shown.includes('(COUNT (#(2)))'), shown);
  assert.ok(shown.includes('(OTHER (#(1) #(2)))'), shown);
  assert.ok(shown.includes('(E sql-run: the connection is closed)'), shown);
  assert.ok(shown.includes('(LEFT (clone))'), shown);
  assert.ok(sql.calls.includes('run rollback'), 'the transaction that raised was rolled back');
  assert.equal(sql.open_(), 0);
});

for (const made of folders) {
  try {
    rmSync(made, { recursive: true, force: true });
  } catch {
    // A database file Windows still holds is left for the system's own cleanup.
  }
}
report();
