/**
 * A `/dev/proc` transport for the paces: real programs, run with Node's own
 * `child_process`, answering the bridge's seven calls as
 * `src-tauri/src/proc.rs` does, so the device and the library are driven
 * against real processes with no Tauri.
 *
 * The person and `programs.json` are a map of the names allowed to their
 * paths; a name not in it is refused, as one a person refused. Programs start
 * in `folder`, as the bridge's start in `/home`'s folder. Output is read a
 * request at a time: a stream is paused while what it holds is not read, so a
 * program that writes more than is read waits, as it does on the bridge; error
 * output is held up to 4 MiB first, as the bridge drains it.
 */

import { spawn } from 'node:child_process';

/** @typedef {import('../src/os/native.js').ProcTransport} ProcTransport */
/** @typedef {import('../src/os/native.js').ProcStatus} ProcStatus */

/** How much output is held unread before the stream is paused. */
const HELD = 64 * 1024;

/** How much error output is held unread before it is paused, as the bridge's. */
const ERRORS_HELD = 4 * 1024 * 1024;

/** The bridge's rule for a name. */
const NAME = /^[A-Za-z0-9._-]{1,64}$/u;

/**
 * A failure shaped as the bridge's are.
 *
 * @param {string} kind what kind
 * @param {string} message words for a person
 * @returns {Error & { kind: string }} the failure
 */
function failure(kind, message) {
  return Object.assign(new Error(message), { kind });
}

/**
 * One output stream, read a request at a time.
 *
 * @param {import('node:stream').Readable} readable the child's stream
 * @param {number} most how much it holds unread before it is paused
 */
function outputOf(readable, most) {
  /** @type {Buffer[]} */
  const held = [];
  let size = 0;
  let ended = false;
  /** @type {(() => void)[]} */
  const waiting = [];
  const wake = () => {
    for (const resolve of waiting.splice(0)) resolve();
  };
  readable.on('data', (/** @type {Buffer} */ chunk) => {
    held.push(chunk);
    size += chunk.length;
    if (size >= most) readable.pause();
    wake();
  });
  readable.on('end', () => {
    ended = true;
    wake();
  });
  readable.on('error', () => {
    ended = true;
    wake();
  });
  return {
    /**
     * @param {number} max the most bytes to answer
     * @returns {Promise<Uint8Array>} some bytes, or none at the end
     */
    async read(max) {
      while (held.length === 0 && !ended) await new Promise((/** @type {(v: void) => void} */ resolve) => waiting.push(resolve));
      if (held.length === 0) return new Uint8Array(0);
      const out = [];
      let count = 0;
      while (held.length > 0 && count < max) {
        const chunk = /** @type {Buffer} */ (held[0]);
        const take = Math.min(chunk.length, max - count);
        out.push(chunk.subarray(0, take));
        count += take;
        if (take === chunk.length) held.shift();
        else held[0] = chunk.subarray(take);
      }
      size -= count;
      if (size < most) readable.resume();
      return new Uint8Array(Buffer.concat(out));
    },
  };
}

/**
 * A transport that runs `allowed` programs in `folder`.
 *
 * @param {Record<string, string | { path: string, args: string[] }>} allowed each allowed name, in lower case,
 *   and its path, or a path and the arguments that go before a run's own, so a
 *   name can stand for `node -e script`
 * @param {string} folder where programs start
 * @returns {ProcTransport & { calls: string[], running: () => number, open_: () => number }} the transport, what it was asked, and how many runs it holds
 */
export function nodeProc(allowed, folder) {
  /** @type {string[]} */
  const calls = [];
  /**
   * @typedef {object} NodeRun
   * @property {import('node:child_process').ChildProcess} child the process
   * @property {ReturnType<typeof outputOf>} stdout its output
   * @property {ReturnType<typeof outputOf>} stderr its error output
   * @property {ProcStatus} status how it stands
   * @property {boolean} killed whether it was killed
   * @property {Promise<ProcStatus>} ended how it stands once it has ended
   */
  /** @type {Map<number, NodeRun>} */
  const runs = new Map();
  let next = 0;

  /** @param {number} id @returns {NodeRun} */
  const runOf = (id) => {
    const run = runs.get(id);
    if (run === undefined) throw failure('gone', 'the run is not open');
    return run;
  };

  /** @param {NodeRun} run */
  const kill = (run) => {
    if (run.status.state !== 'running') return;
    run.killed = true;
    run.child.kill('SIGKILL');
  };

  return {
    calls,
    running: () => [...runs.values()].filter((run) => run.status.state === 'running').length,
    open_: () => runs.size,

    async start(program, args, input, closeInput) {
      calls.push(`start ${program} ${JSON.stringify(args)}${closeInput ? ' closed' : ''}`);
      if (!NAME.test(program) || program === '.' || program === '..') {
        throw failure('name', `${program}: a program's name is 1 to 64 letters, digits, ., - and _`);
      }
      const entry = allowed[program.toLowerCase()];
      if (entry === undefined) throw failure('refused', `${program.toLowerCase()} is not allowed to run (see programs.json)`);
      const path = typeof entry === 'string' ? entry : entry.path;
      const before = typeof entry === 'string' ? [] : entry.args;
      if (runs.size >= 16) throw failure('limit', '16 runs are open already');
      const child = spawn(path, [...before, ...args], { cwd: folder, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      await new Promise((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', (error) => reject(failure('failed', `${path} did not start: ${error.message}`)));
      });
      const stdin = /** @type {import('node:stream').Writable} */ (child.stdin);
      stdin.on('error', () => {});
      /** @type {(status: ProcStatus) => void} */
      let end = () => {};
      /** @type {NodeRun} */
      const run = {
        child,
        stdout: outputOf(/** @type {import('node:stream').Readable} */ (child.stdout), HELD),
        stderr: outputOf(/** @type {import('node:stream').Readable} */ (child.stderr), ERRORS_HELD),
        status: { state: 'running' },
        killed: false,
        ended: new Promise((resolve) => {
          end = resolve;
        }),
      };
      child.on('exit', (code) => {
        run.status = run.killed || code === null ? { state: 'killed' } : { state: 'exit', code };
        end(run.status);
      });
      if (input.length > 0) stdin.write(Buffer.from(input));
      if (closeInput) stdin.end();
      next += 1;
      runs.set(next, run);
      return next;
    },

    async write(id, bytes) {
      calls.push('write');
      const stdin = /** @type {import('node:stream').Writable} */ (runOf(id).child.stdin);
      if (stdin.writableEnded || stdin.destroyed) throw failure('failed', 'standard input is closed');
      await new Promise((resolve, reject) => {
        stdin.write(Buffer.from(bytes), (error) => (error ? reject(failure('failed', `standard input: ${error.message}`)) : resolve(undefined)));
      });
    },

    async closeInput(id) {
      calls.push('close-input');
      /** @type {import('node:stream').Writable} */ (runOf(id).child.stdin).end();
    },

    async read(id, stream, max) {
      return runOf(id)[stream].read(Math.max(1, Math.min(max, 1 << 20)));
    },

    async status(id) {
      return runOf(id).status;
    },

    async wait(id) {
      return runOf(id).ended;
    },

    async kill(id) {
      calls.push('kill');
      kill(runOf(id));
    },

    async close(id) {
      calls.push('close');
      const run = runs.get(id);
      if (run === undefined) return;
      runs.delete(id);
      kill(run);
    },
  };
}

/**
 * A `sort` for the paces, in Node, as the system's sorts behave for the
 * manual's and the examples' uses: lines sorted ignoring case, from the files
 * named or else from standard input, and a file that is not there an error.
 */
export const SORT = {
  path: process.execPath,
  args: [
    '-e',
    [
      "const fs = require('fs');",
      'const files = process.argv.slice(1);',
      "const out = (text) => { const lines = text.split(/\\r?\\n/).filter((l) => l !== '');",
      '  lines.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));',
      "  process.stdout.write(lines.map((l) => l + '\\n').join('')); };",
      "if (files.length > 0) { let text = '';",
      "  for (const f of files) { try { text += fs.readFileSync(f, 'utf8'); }",
      "    catch { process.stderr.write('The system cannot find the file specified.\\n'); process.exit(2); } }",
      '  out(text); }',
      "else { let text = ''; process.stdin.on('data', (d) => { text += d; }).on('end', () => out(text)); }",
    ].join('\n'),
  ],
};
