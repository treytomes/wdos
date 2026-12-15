/**
 * Examples paces: every program in `docs/examples/`, loaded at the compiled
 * prompt as a reader would load it, prints what its closing "It prints:"
 * block says it does. A library, which has no such block, loads printing
 * nothing.
 *
 * The machine is the page's: a root seeded with the system, the language's
 * `lib/` at `/lib` and the examples at `/usr/examples`, with `/dev/db` on a store
 * in memory and `/dev/net` answered by a model server that says the same
 * thing every time.
 *
 * Run by `npm run paces`. `node tools/paces-examples.mjs --show` prints what
 * each example printed instead of checking it, and `ONLY=json` in the
 * environment runs only the examples whose path holds that text.
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { COG_EXAMPLES, COG_LIBRARY, examplePath } from '../src/cog/kernel.js';
import { SEED_FILES } from '../src/cog/programs.js';
import { TextDisplay } from '../src/display/text.js';
import { DisplayManager } from '../src/display/manager.js';
import { SolidColorDisplay } from '../src/display/solid-color.js';
import { createRoot } from '../src/fs/root.js';
import { Machine } from '../src/os/index.js';
import { createReplWorkerKernel } from '../src/wasm/repl-worker-kernel.js';
import { APP_CONFIG } from './app-config.mjs';
import { ATLAS, check, group, makeKeyboard, pageOf, report } from './paces-fixtures.mjs';
import { spawnNodeWorker } from './repl-worker-node.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SHOW = process.argv.includes('--show');

/** What the fake model says, a few words to a line, as Ollama sends it. */
const MODEL_WORDS = ['The sky looks blue ', 'because air scatters ', 'blue light the most.'];

/**
 * A model server on localhost that answers `/api/generate` with the same
 * words every time, and anything else with a 404.
 *
 * @param {import('../src/fs/providers/net.js').NetRequest} request what was asked
 * @returns {Promise<{ status: number, headers: Record<string, string>, body: string }>} the answer
 */
async function modelServer(request) {
  if (request.url !== 'http://localhost:11434/api/generate') {
    return { status: 404, headers: {}, body: '' };
  }
  const lines = MODEL_WORDS.map((words) => JSON.stringify({ model: 'llama3', response: words, done: false }));
  lines.push(JSON.stringify({ model: 'llama3', response: '', done: true }));
  return { status: 200, headers: { 'content-type': 'application/x-ndjson' }, body: `${lines.join('\n')}\n` };
}

/**
 * A store in memory, standing in for the browser's or the desktop's.
 *
 * @returns {import('../src/fs/providers/db.js').Store} the store
 */
function memoryStore() {
  /** @type {Map<string, Uint8Array>} */
  const map = new Map();
  return {
    async get(key) {
      return map.get(key) ?? null;
    },
    async set(key, value) {
      map.set(key, value);
    },
    async remove(key) {
      return map.delete(key);
    },
    async keys() {
      return [...map.keys()];
    },
  };
}

/** The files every machine is seeded with: the system, `/lib` and `/usr/examples`. */
const SEED = /** @type {ReadonlyArray<readonly [string, string]>} */ ([
  ...SEED_FILES,
  ...COG_LIBRARY.map((path) => /** @type {const} */ ([`/${path}`, readFileSync(join(ROOT, path), 'utf8')])),
  ...COG_EXAMPLES.map((path) => /** @type {const} */ ([examplePath(path), readFileSync(join(ROOT, path), 'utf8')])),
]);

/**
 * The compiled prompt in a worker, on a console wide and tall enough that no
 * example's output wraps or scrolls.
 *
 * @returns {{ type: (line: string) => Promise<void>, settle: () => Promise<void>, rows: () => string[], close: () => void }} the prompt
 */
function examplesPrompt() {
  const keyboard = makeKeyboard();
  const manager = new DisplayManager();
  manager.registerType(1, (options) => new SolidColorDisplay(options));
  manager.registerType(2, (options) => new TextDisplay({ ...options, atlas: ATLAS, window: keyboard.window }));
  manager.reset({ 3: 2, 7: 1 });
  manager.layout(pageOf(1600, 2400));
  const text = /** @type {TextDisplay} */ (manager.display(3));
  /** @type {Machine | null} */
  let held = null;
  const vfs = createRoot({
    sink: (bytes) => /** @type {Machine} */ (held).host.printCells(bytes),
    seed: SEED,
    net: modelServer,
    db: memoryStore(),
  });
  /** @type {import('../src/wasm/repl-worker-kernel.js').WorkerPort[]} */
  const ports = [];
  const kernel = createReplWorkerKernel({
    runtime: new Uint8Array(readFileSync(join(ROOT, 'assets/wasm/wdos-runtime.wasm'))),
    compiler: new Uint8Array(readFileSync(join(ROOT, 'assets/wasm/wdos-compiler.wasm'))),
    config: APP_CONFIG,
    spawn: () => {
      const port = spawnNodeWorker();
      ports.push(port);
      return port;
    },
  });
  const machine = new Machine({ terminal: text, kernel, vfs });
  held = machine;
  machine.boot();
  const rows = () => {
    /** @type {string[]} */
    const all = [];
    for (let row = 0; row < text.rows; row += 1) {
      let line = '';
      for (let column = 0; column < text.cols; column += 1) line += text.cell(column, row);
      all.push(line.replace(/ +$/u, ''));
    }
    while (all.length > 0 && all[all.length - 1] === '') all.pop();
    return all;
  };
  const settle = async () => {
    let last = '';
    let still = 0;
    for (const start = Date.now(); Date.now() - start < 30000 && still < 10; ) {
      if (machine.status === 'running') machine.tick();
      await new Promise((resolve) => setTimeout(resolve, 5));
      const now = rows().join('\n');
      still = now === last && (/>$/u.test(rows().at(-1) ?? '') || machine.status !== 'running') ? still + 1 : 0;
      last = now;
    }
  };
  return {
    rows,
    settle,
    async type(line) {
      for (const key of line) keyboard.key(key);
      keyboard.key('Enter');
      await settle();
    },
    close() {
      for (const port of ports) port.terminate();
    },
  };
}

/**
 * What an example says it prints: the lines of its closing block, or null
 * when it has none.
 *
 * @param {string} source the example's text
 * @returns {string[] | null} the lines, without their `;;;   `
 */
function promised(source) {
  const lines = source.split('\n');
  const start = lines.findIndex((line) => /^;;; It prints\b.*:$/u.test(line));
  if (start < 0) return null;
  /** @type {string[]} */
  const out = [];
  for (const line of lines.slice(start + 1)) {
    if (line === '') continue;
    assert.match(line, /^;;;( {3}|$)/u, `the block's lines are ";;;   " and text: ${line}`);
    out.push(line.slice(6));
  }
  while (out.length > 0 && out[0] === '') out.shift();
  while (out.length > 0 && out[out.length - 1] === '') out.pop();
  return out;
}

/**
 * Load one example at a fresh prompt and read back what it printed: the rows
 * after the typed line, without the path `load` gives back or the prompt.
 *
 * @param {string} path the example's path on the machine
 * @returns {Promise<string[]>} what it printed
 */
async function run(path) {
  const p = examplesPrompt();
  try {
    await p.settle();
    const typed = `(load "${path}")`;
    await p.type(typed);
    const rows = p.rows();
    const at = rows.lastIndexOf(`[/home]> ${typed}`);
    assert.ok(at >= 0, `the line was typed:\n${rows.join('\n')}`);
    const printed = rows.slice(at + 1);
    assert.match(printed.at(-1) ?? '', />$/u, `the prompt came back:\n${printed.join('\n')}`);
    printed[printed.length - 1] = (printed.at(-1) ?? '').replace(/\[\/home\]>$/u, '');
    if (printed.at(-1) === '') printed.pop();
    assert.equal(printed.at(-1), `"${path}"`, `load gave back the path:\n${printed.join('\n')}`);
    printed.pop();
    return printed;
  } finally {
    p.close();
  }
}

group('examples / the list');

await check('every program in docs/examples is listed, and nothing else', () => {
  const files = readdirSync(join(ROOT, 'docs/examples'))
    .filter((name) => name.endsWith('.lisp'))
    .map((name) => `docs/examples/${name}`)
    .sort();
  assert.deepEqual([...COG_EXAMPLES].sort(), files);
});

group('examples / each prints what it says');

for (const path of COG_EXAMPLES) {
  const source = readFileSync(join(ROOT, path), 'utf8');
  const expected = promised(source);
  const where = examplePath(path);
  if (process.env.ONLY && !where.includes(process.env.ONLY)) continue;
  if (SHOW) {
    console.log(`==== ${where}`);
    try {
      console.log((await run(where)).join('\n'));
    } catch (error) {
      console.log(error instanceof Error ? error.message : error);
    }
    continue;
  }
  await check(expected === null ? `${where} is a library, and loads printing nothing` : `${where} prints what it says`, async () => {
    assert.deepEqual(await run(where), expected ?? []);
  });
}

report();
