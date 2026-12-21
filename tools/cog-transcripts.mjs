/**
 * Transcripts: the same typed session through cog-lisp's own REPL and through
 * the wdos prompt, compared as the text each prints (TODO.md, Track E3).
 *
 * A session is `tests/cog/transcripts/<name>.lisp`, the lines a person types.
 * Its transcript, `<name>.out`, is what cog-lisp's REPL printed for them with
 * the lines piped in, captured once and committed, so CI never needs cog-lisp:
 *
 *   node tools/cog-transcripts.mjs --capture        run cog-lisp, write every .out
 *   node tools/cog-transcripts.mjs [name ...]       compare, and show a difference
 *   node tools/cog-transcripts.mjs --compiled ...   compare the compiled REPL (E7)
 *
 * cog-lisp is found at `COGLISP_HOME`, or beside this repository at
 * `../cog-lisp`.
 *
 * A session in COMPILED_ONLY is compared only with `--compiled`: `deep`
 * recurses a million deep, which the compiled REPL's frames on the heap allow
 * (TODO.md, E11) and E3's prompt, on the engine's stack, does not.
 *
 * Piped input is not echoed, so the comparison is of what each REPL itself
 * printed: the wdos prompt runs against a terminal that records its prints and
 * hands it the session's lines, never drawing them. Three things are set aside
 * as known differences: the app's header, the `restarts:` line wdos prints as
 * cog-lisp does only at a console, and the newline cog-lisp ends its output
 * with at the end of its input.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { COG_LIBRARY, createCogKernel } from '../src/cog/kernel.js';
import { COG_SOUNDS, soundPath } from '../src/cog/sounds.js';
import { COG_IMAGES, imagePath } from '../src/cog/images.js';
import { COG_UTILITIES, utilityPath } from '../src/cog/utilities.js';
import { COG_GAMES, gamePath } from '../src/cog/games.js';
import { SEED_FILES } from '../src/cog/programs.js';
import { createReplWorkerKernel } from '../src/wasm/repl-worker-kernel.js';
import { spawnNodeWorker } from './repl-worker-node.mjs';
import { createRoot } from '../src/fs/root.js';
import { Machine } from '../src/os/index.js';
import { APP_CONFIG, stripHeader } from './app-config.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = join(ROOT, 'tests', 'cog', 'transcripts');

/** Sessions E3's prompt leaves out, as they recurse deeper than its stack. */
export const COMPILED_ONLY = Object.freeze(new Set(['deep']));

/** @returns {string[]} the sessions' names, without `.lisp` */
export function sessions() {
  return readdirSync(DIR)
    .filter((file) => file.endsWith('.lisp'))
    .map((file) => file.slice(0, -'.lisp'.length))
    .sort();
}

/**
 * The lines a session types.
 *
 * @param {string} name the session
 * @returns {string[]} its lines
 */
function lines(name) {
  const text = readFileSync(join(DIR, `${name}.lisp`), 'utf8');
  return text.replace(/\n$/u, '').split('\n');
}

/**
 * What cog-lisp printed for a session, as committed, without the newline it
 * ends its output with when its input ends.
 *
 * @param {string} name the session
 * @returns {string} the text
 */
export function cogTranscript(name) {
  return readFileSync(join(DIR, `${name}.out`), 'utf8').replace(/\n$/u, '');
}

/**
 * The compiled REPL's kernel (TODO.md, E7), as the page boots it: the
 * committed runtime and the compiler compiled by itself, from `assets/wasm/`,
 * its machine in a worker thread.
 *
 * @param {boolean} [boot] whether it loads `/etc/init.lisp` first, as the page's does
 * @param {import('../src/wasm/repl-worker-kernel.js').WorkerPort[]} [ports] where
 *   to keep the worker it starts, for the caller to stop
 * @param {(status:number)=>void} [onExit] explicit exit lifecycle, after cleanup
 * @returns {import('../src/os/index.js').KernelImage} the kernel
 */
export function compiledKernel(boot = false, ports = [], onExit) {
  return createReplWorkerKernel({
    runtime: new Uint8Array(readFileSync(join(ROOT, 'assets/wasm/wdos-runtime.wasm'))),
    compiler: new Uint8Array(readFileSync(join(ROOT, 'assets/wasm/wdos-compiler.wasm'))),
    config: APP_CONFIG,
    onExit,
    // Unless it boots, as the transcripts are typed: on a bare session, what
    // cog-lisp's REPL has.
    ...(boot ? {} : { init: null }),
    // Typed in, as cog-lisp's transcripts are piped: no break loop.
    interactive: false,
    spawn: () => {
      const port = spawnNodeWorker();
      ports.push(port);
      return port;
    },
  });
}

/**
 * What the wdos prompt prints for a session's lines.
 *
 * @param {string} name the session
 * @param {{ compiled?: boolean }} [options] whether to type it into the compiled REPL
 *   rather than E3's prompt
 * @returns {Promise<string>} the text, without the banner and the `restarts:` lines
 */
export function wdosTranscript(name, options = {}) {
  return typeLines(lines(name), options);
}

/**
 * What the wdos prompt prints for lines typed at it, in a machine holding
 * some files.
 *
 * @param {string[]} typed the lines
 * @param {{ compiled?: boolean, files?: Record<string, string>, boot?: boolean, lib?: boolean, audio?: () => import('../src/os/audio-backend.js').AudioBackend, vfs?: import('../src/fs/vfs.js').Vfs, onExit?:(status:number)=>void }} [options] whether
 *   to type them into the compiled REPL rather than E3's prompt, files to
 *   write into the machine first, by absolute path, whether the prompt
 *   loads the seeded `/etc/init.lisp` first, as the page's does, and whether
 *   the machine holds the language's `lib/` files at `/lib`, as the page's
 *   does, where the compiled REPL's `require` reads them
 * @returns {Promise<string>} the text, without the banner and the `restarts:` lines
 */
export async function typeLines(typed, options = {}) {
  const queue = typed.slice();
  let printed = '';
  // Set when the prompt asks for a line past the last: everything typed has
  // been run and printed.
  let drained = false;
  /** a terminal that records what it is given and reads the session's lines */
  const terminal = {
    canInput: true,
    column: 0,
    row: 0,
    /** @param {string} text what the kernel printed */
    print(text) {
      printed += text;
    },
    clear() {},
    /** @returns {Promise<string | null>} the next line, or one that never comes */
    input() {
      const line = queue.shift();
      if (line !== undefined) return Promise.resolve(line);
      drained = true;
      return new Promise(() => {});
    },
  };
  /** @type {Machine | null} */
  let held = null;
  const vfs = options.vfs ?? createRoot({
    ...(options.audio === undefined ? {} : { audio: options.audio }),
    sink: (bytes) => /** @type {Machine} */ (held).host.printCells(bytes),
    ...(options.lib
      ? { seed: [...SEED_FILES, ...COG_LIBRARY.map((path) => /** @type {const} */ ([`/${path}`, readFileSync(join(ROOT, path), 'utf8')])),
        ...COG_SOUNDS.map((path) => /** @type {const} */ ([soundPath(path), readFileSync(join(ROOT, path), 'utf8')])),
        ...COG_IMAGES.map((path) => /** @type {const} */ ([imagePath(path), readFileSync(join(ROOT, path), 'utf8')])),
        ...COG_UTILITIES.map((path) => /** @type {const} */ ([utilityPath(path), readFileSync(join(ROOT, path), 'utf8')])),
        ...COG_GAMES.map((path) => /** @type {const} */ ([gamePath(path), readFileSync(join(ROOT, path), 'utf8')]))] }
      : {}),
  });
  for (const [path, text] of Object.entries(options.files ?? {})) {
    const fd = /** @type {number} */ (vfs.open(path, 2 | 4 | 8));
    vfs.write(fd, new TextEncoder().encode(text));
    vfs.close(fd);
  }
  /** @type {import('../src/wasm/repl-worker-kernel.js').WorkerPort[]} */
  const ports = [];
  const kernel = options.compiled
    ? compiledKernel(options.boot, ports, options.onExit)
    : createCogKernel({
        ...(options.boot ? {} : { init: null }),
        readLib: (path) => readFileSync(join(ROOT, path), 'utf8'),
        config: APP_CONFIG,
        onExit:options.onExit,
      });
  const machine = new Machine({ terminal, kernel, vfs });
  held = machine;
  machine.boot();
  if (options.compiled) {
    // The worker runs on its own thread: tick in real time until the prompt
    // asks past the last line, or the machine halts.
    try {
      for (const start = Date.now(); !drained && machine.status === 'running' && Date.now() - start < 60000; ) {
        machine.tick();
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
    } finally {
      for (const port of ports) port.terminate();
      machine.host.closeFiles();
    }
  } else {
    // A line is handed over a tick after it is asked for; run until every line
    // has been read and answered, and the prompt is asking again.
    for (let round = 0; round < typed.length * 4 + 64 && machine.status === 'running'; round += 1) {
      machine.tick();
      await Promise.resolve();
      await Promise.resolve();
    }
  }
  machine.host.closeFiles();
  return stripHeader(printed);
}

/**
 * Where cog-lisp is, or null.
 *
 * @returns {string | null} its folder
 */
function cogHome() {
  const home = process.env.COGLISP_HOME ?? join(ROOT, '..', 'cog-lisp');
  return existsSync(join(home, 'cog-lisp.bat')) || existsSync(join(home, 'cog-lisp.sh')) ? home : null;
}

/**
 * Run cog-lisp's REPL on a session and commit what it printed.
 *
 * @param {string} home cog-lisp's folder
 * @param {string} name the session
 * @returns {void}
 */
function capture(home, name) {
  const input = readFileSync(join(DIR, `${name}.lisp`));
  const windows = process.platform === 'win32';
  // The REPL writes errors to stderr and flushes each write, so the two streams
  // keep their order only if they share one pipe: a shell merges them.
  const merged = windows
    ? spawnSync('cmd.exe', ['/c', `"${join(home, 'cog-lisp.bat')}" 2>&1`], { input, cwd: DIR, encoding: 'utf8', windowsVerbatimArguments: true })
    : spawnSync('sh', ['-c', `sh "${join(home, 'cog-lisp.sh')}" 2>&1`], { input, cwd: DIR, encoding: 'utf8' });
  if (merged.error) throw merged.error;
  writeFileSync(join(DIR, `${name}.out`), merged.stdout.replace(/\r\n/gu, '\n'));
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const named = args.filter((a) => !a.startsWith('--'));
  const chosen = named.length > 0 ? named : sessions();
  if (args.includes('--capture')) {
    const home = cogHome();
    if (home === null) {
      console.error('cog-lisp was not found: set COGLISP_HOME to its folder');
      process.exit(1);
    }
    for (const name of chosen) {
      capture(home, name);
      console.log(`captured ${name}.out`);
    }
  } else {
    let failed = 0;
    const compiled = args.includes('--compiled');
    for (const name of chosen) {
      if (!compiled && COMPILED_ONLY.has(name)) {
        console.log(`skip  ${name} (the compiled REPL's only)`);
        continue;
      }
      const want = cogTranscript(name).split('\n');
      const got = (await wdosTranscript(name, { compiled })).split('\n');
      const at = want.findIndex((line, i) => line !== got[i]);
      const same = at === -1 && want.length === got.length;
      if (same) {
        console.log(`same  ${name} (${want.length} lines)`);
        continue;
      }
      failed += 1;
      const first = at === -1 ? Math.min(want.length, got.length) : at;
      console.log(`DIFF  ${name}, from line ${first + 1}:`);
      for (let i = first; i < Math.min(first + 4, Math.max(want.length, got.length)); i += 1) {
        console.log(`  cog : ${JSON.stringify(want[i] ?? null)}`);
        console.log(`  wdos: ${JSON.stringify(got[i] ?? null)}`);
      }
    }
    if (failed > 0) process.exitCode = 1;
  }
}
