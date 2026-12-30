/**
 * Examples paces: every program in `docs/examples/`, loaded at the compiled
 * prompt as a reader would load it, prints what its closing "It prints:"
 * block says it does. A library, which has no such block, loads printing
 * nothing.
 *
 * The machine is the page's: a root seeded with the system, the language's
 * `lib/` at `/lib` and the examples at `/usr/examples`, with `/dev/db` on a store
 * in memory, `/dev/net` answered by a model server that says the same
 * thing every time, `/dev/sql` on Node's own SQLite in a folder of its own, and
 * `/dev/proc` running a `sort` written in Node.
 *
 * Run by `npm run paces`. `node tools/paces-examples.mjs --show` prints what
 * each example printed instead of checking it, and `ONLY=json` in the
 * environment runs only the examples whose path holds that text.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { COG_EXAMPLES, COG_LIBRARY, createCogKernel, examplePath } from '../src/cog/kernel.js';
import { COG_SOUNDS, soundPath } from '../src/cog/sounds.js';
import { COG_IMAGES, imagePath } from '../src/cog/images.js';
import { COG_UTILITIES, utilityPath } from '../src/cog/utilities.js';
import { COG_GAMES, gamePath } from '../src/cog/games.js';
import { RecordingAudioBackend } from '../src/os/audio-backend.js';
import { SEED_FILES } from '../src/cog/programs.js';
import { readAll } from '../src/cog/reader.js';
import { TextDisplay } from '../src/display/text.js';
import { DisplayManager } from '../src/display/manager.js';
import { SolidColorDisplay } from '../src/display/solid-color.js';
import { PixelDisplay } from '../src/display/pixel.js';
import { TileDisplay } from '../src/display/tile.js';
import { SpriteDisplay } from '../src/display/sprite.js';
import { decodePng } from '../src/os/png.js';
import { createRoot } from '../src/fs/root.js';
import { Machine } from '../src/os/index.js';
import { createPromptCommand } from '../src/os/prompt-command.js';
import { createSessionSave } from '../src/os/session-save.js';
import { createReplWorkerKernel } from '../src/wasm/repl-worker-kernel.js';
import { APP_CONFIG } from './app-config.mjs';
import { ATLAS, check, group, makeKeyboard, pageOf, report } from './paces-fixtures.mjs';
import { spawnNodeWorker } from './repl-worker-node.mjs';
import { startDevServer } from './dev-server.mjs';
import { nodeSql } from './sql-transport.mjs';
import { SORT, nodeProc } from './proc-transport.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The databases `/dev/sql` keeps for every prompt this pace makes, removed at its end. */
const SQL_FOLDER = mkdtempSync(join(tmpdir(), 'wdos-examples-sql-'));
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
  ...COG_SOUNDS.map((path) => /** @type {const} */ ([soundPath(path), readFileSync(join(ROOT, path), 'utf8')])),
  ...COG_IMAGES.map((path) => /** @type {const} */ ([imagePath(path), readFileSync(join(ROOT, path), 'utf8')])),
  ...COG_UTILITIES.map((path) => /** @type {const} */ ([utilityPath(path), readFileSync(join(ROOT, path), 'utf8')])),
  ...COG_GAMES.map((path) => /** @type {const} */ ([gamePath(path), readFileSync(join(ROOT, path), 'utf8')])),
]);

/**
 * The compiled prompt in a worker, on a console wide and tall enough that no
 * example's output wraps or scrolls.
 *
 * @param {boolean} [compiled] use the worker rather than reference evaluator
 * @param {import('../src/os/audio-backend.js').AudioBackend} [audio] injected device
 * @param {import('../src/fs/clipboard.js').ClipboardBackend} [clipboard] injected text service, never OS access
 */
function examplesPrompt(compiled = true, audio, clipboard) {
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
    ...(audio === undefined ? {} : { audio: () => audio }),
    ...(clipboard === undefined ? {} : { clipboard: () => clipboard }),
    sink: (bytes) => /** @type {Machine} */ (held).host.printCells(bytes),
    seed: SEED,
    net: modelServer,
    db: memoryStore(),
    sql: nodeSql(SQL_FOLDER),
    proc: nodeProc({ sort: SORT }, SQL_FOLDER),
  });
  /** @type {import('../src/wasm/repl-worker-kernel.js').WorkerPort[]} */
  const ports = [];
  let replState='starting';
  let replFailures=0;
  const kernel = compiled ? createReplWorkerKernel({
    runtime: new Uint8Array(readFileSync(join(ROOT, 'assets/wasm/wdos-runtime.wasm'))),
    compiler: new Uint8Array(readFileSync(join(ROOT, 'assets/wasm/wdos-compiler.wasm'))),
    config: APP_CONFIG,
    onReplState:state=>{replState=state;if(state==='debugger-input'||state==='failed')replFailures++;},
    spawn: () => {
      const port = spawnNodeWorker();
      ports.push(port);
      return port;
    },
  }) : createCogKernel({
    config: APP_CONFIG,
    readLib: (path) => readFileSync(join(ROOT, path), 'utf8'),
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
      // A drawn marker is not input ownership: worker metadata can leave it
      // visible before the line reader opens. Also accept custom prompt markers.
      still = now === last && (text.inputActive || machine.status !== 'running') ? still + 1 : 0;
      last = now;
    }
  };
  return {
    machine, text, keyboard, manager, vfs,
    get replState(){return replState;},
    get replFailures(){return replFailures;},
    rows,
    settle,
    /** @param {string} line source @param {boolean} [wait] wait for completion */
    async type(line, wait = true) {
      for (const key of line) { keyboard.key(key); keyboard.release(key); }
      keyboard.key('Enter');
      keyboard.release('Enter');
      await Promise.resolve();
      machine.tick();
      if (wait) await settle();
    },
    close() {
      machine.host.closeFiles();
      text.consoleInput.dispose();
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

await check('G5 owned random-origin fixture serves actual modules with isolation headers, without a browser',async()=>{
  const server=await startDevServer({dir:ROOT,port:0});
  try {
    assert.match(server.url,/^http:\/\/127\.0\.0\.1:[0-9]+$/u);
    for(const path of ['tools/browser/g5-host-save.html','tools/browser/g5-acceptance.js',
      'tools/browser/g5-native-mixed.html','docs/examples/input-native-acceptance.lisp',
      'src/wasm/repl-worker.js']) {
      const response=await fetch(`${server.url}/${path}`);
      assert.equal(response.status,200);
      assert.equal(response.headers.get('cross-origin-opener-policy'),'same-origin');
      assert.equal(response.headers.get('cross-origin-embedder-policy'),'require-corp');
      assert.equal(response.headers.get('cache-control'),'no-store');
      assert.ok((await response.text()).length>0);
    }
  } finally {await server.close();}
});
await check('native G4/G5 fixtures are tooling, not shipped Lisp or offline user content', () => {
  const names = readdirSync(join(ROOT, 'docs/examples'));
  assert.ok(names.every(name => name.endsWith('.lisp') || name === 'README.md'));
  const shell = readFileSync(join(ROOT, 'public/sw.js'), 'utf8');
  assert.doesNotMatch(shell, /g4-native-text/u);
  const fixture = readFileSync(join(ROOT, 'tools/browser/g4-native-text.js'), 'utf8');
  assert.match(fixture, /from '\.\.\/\.\.\/src\/input\/console\.js'/u);
  assert.match(fixture, /selectionDraftDirty/u, 'preserves scalar-field draft fix');
  assert.match(readFileSync(join(ROOT, 'tools/browser/g4-native-text.html'), 'utf8'),
    /src="g4-native-text\.js"/u);
  assert.doesNotMatch(shell,/g5-native-mixed/u);
  const mixed=readFileSync(join(ROOT,'tools/browser/g5-native-mixed.js'),'utf8');
  assert.match(mixed,/from '\.\.\/\.\.\/src\/input\/console\.js'/u);
  assert.match(mixed,/owner\.pointer\.bind\(canvas\)/u);
  assert.match(mixed,/owner\.readGeneral\(1000,3072\)/u);
  assert.doesNotMatch(mixed,/dispatchEvent|navigator\.clipboard|setInterval/u);
  assert.match(readFileSync(join(ROOT,'tools/browser/g5-native-mixed.html'),'utf8'),
    /src="g5-native-mixed\.js"/u);
  const save=readFileSync(join(ROOT,'tools/browser/g5-host-save.js'),'utf8');
  const dashboard=readFileSync(join(ROOT,'tools/browser/g5-acceptance.js'),'utf8');
  assert.doesNotMatch(dashboard,/navigator\.clipboard|localStorage|indexedDB|dispatchEvent/u);
  assert.match(save,/input-native-acceptance\.lisp/u);
  assert.match(save,/completedDownloads: 'human browser UI evidence required'/u);
  assert.match(save,/createSessionSave/u);
  assert.match(save,/text\.submitHostLine\(line\)/u);
  assert.match(save,/createReplWorkerKernel/u);
  assert.doesNotMatch(save,/dispatchEvent|localStorage|indexedDB|openHome\(|native\.|restore\s*\(/u);
  for(const match of save.matchAll(/submit\((['"])(.*?)\1\)/gu)) {
    if(match[2]==='(')assert.throws(()=>readAll('('));
    else assert.equal(readAll(match[2]??'').length,1,'fixture button submits one readable datum');
  }
  assert.doesNotMatch(shell,/g5-host-save/u);
  const app=readFileSync(join(ROOT,'public/app.js'),'utf8');
  assert.match(app,/const saveImage = createSessionSave/u);
  assert.match(app,/s: \(\) => void saveImage\(\)/u);
  assert.match(app,/saveButton\?\.addEventListener\('click', \(\) => void saveImage\(\)\)/u);
});

group('examples / each prints what it says');

await check('G5 protected image Save uses semantic custom prompt, memory home and preserves last result',async()=>{
  const p=examplesPrompt();
  try {
    await p.settle();
    await p.type('42');
    await p.type('(set-prompt! (list (prompt-segment "lisp-wdos~$ " color:cyan)))',false);
    // settle() deliberately uses the historical > observation; this assertion
    // instead waits on actual worker lifecycle and editor readiness.
    await until(p,()=>p.replState==='prompt' && p.text.typing==='');
    const command=createPromptCommand({
      state:()=>p.replState,status:()=>p.machine.status,typing:()=>p.text.typing,
      failureVersion:()=>p.replFailures,
      supported:()=>true,submit:line=>p.text.submitHostLine(line),
      wait:async()=>{await Promise.resolve();p.machine.tick();await new Promise(r=>setTimeout(r,5));},
    });
    let downloaded=0,listed=0;
    const save=createSessionSave({closeMenus:()=>{},supported:()=>true,command,
      read:async()=>{
        const fd=await p.vfs.open('/home/session.wdimg',0);assert.ok(fd>=0);
        try {
          const size=await p.vfs.seek(fd,0,2);assert.ok(size>0);
          await p.vfs.seek(fd,0,0);const bytes=new Uint8Array(size);
          assert.equal(await p.vfs.read(fd,bytes),size);return bytes;
        } finally {await p.vfs.close(fd);}
      },download:bytes=>{assert.ok(bytes.length>0);downloaded++;},
      list:async()=>{listed++;},failure:async(_what,error)=>{throw error;}});
    await save();assert.equal(downloaded,1);assert.equal(listed,1);
    const fd=await p.vfs.open('/home/session.wdimg',0);
    assert.ok(fd>=0);await p.vfs.close(fd);
    assert.ok(p.text.history.includes('(save "/home/session.wdimg")'));
    await command('_');
    assert.equal(p.rows().at(-2),'42',p.rows().join('\n'));
    p.keyboard.key('x');
    const history=p.text.history,style=[p.text.color,p.text.backgroundColor,p.text.inverse];
    await assert.rejects(save(),/half typed/);
    assert.equal(p.text.typing,'x');assert.deepEqual(p.text.history,history);
    assert.deepEqual([p.text.color,p.text.backgroundColor,p.text.inverse],style);
    assert.equal(downloaded,1);assert.equal(listed,1);
    p.keyboard.key('Backspace');p.keyboard.release('Backspace');
    await command('_');assert.equal(p.rows().at(-2),'42',p.rows().join('\n'));
  } finally {p.close();}
});
await check('G5 finite Host Save context is quiet on load, image-safe and restores a custom prompt synchronously',async()=>{
  const p=examplesPrompt();
  try {
    await p.settle();
    const command=createPromptCommand({state:()=>p.replState,status:()=>p.machine.status,
      typing:()=>p.text.typing,supported:()=>true,failureVersion:()=>p.replFailures,
      submit:line=>p.text.submitHostLine(line),
      wait:async()=>{p.machine.tick();await new Promise(r=>setTimeout(r,5));}});
    await command('(set-prompt! (list (prompt-segment "before" color:cyan)) "? ")');
    await command('(load "/usr/examples/host-save-context.lisp")');
    assert.ok(!p.rows().some(row=>row.startsWith('Host Save context ready')));
    await command('(run-file "/usr/examples/host-save-context.lisp")');
    assert.ok(p.rows().some(row=>row.startsWith('Host Save context ready')));
    await command('(save "/home/context.wdimg")');
    await command('(set! demo-host-save-value #f)');
    await command('(restore "/home/context.wdimg")'); // this fresh test VM ONLY
    await command('(list demo-host-save-value (cadr (prompt-settings)))');
    assert.ok(p.rows().includes('((g5-host-save 26 "harmless") "! ")'),p.rows().join('\n'));
    await command('(demo-host-save-cleanup)');
    await command('(cadr (prompt-settings))');
    assert.ok(p.rows().includes('"? "'),p.rows().join('\n'));
    assert.ok(!p.rows().some(row=>row.includes('error:')),p.rows().join('\n'));
  } finally {p.close();}
});
await check('G5 compiled image command refuses application/raw/TEXT/debugger input without synthetic keys or history changes',async()=>{
  for(const source of ['(read-line)',
    "(with-input-events '(key) (lambda () (input-read-event 1000)))",
    "(with-input-events '(key text) (lambda () (input-read-event 1000)))",
    '(/ 1 0)', '(']) {
    const p=examplesPrompt();
    try {
      await p.settle();
      await p.type(source,false);
       await until(p,()=>p.replState==='application-input' || p.replState==='debugger-input' || p.replState==='continuation' ||
        (p.text.consoleInput.selection===2 && p.text.consoleInput.pending!==null));
      const input=p.text.typing,history=p.text.history,owner=p.text.consoleInput;
      const proxy=owner.text.proxy,selection=owner.selection,queued=owner.general.length;
      const command=createPromptCommand({
        state:()=>p.replState,status:()=>p.machine.status,typing:()=>p.text.typing,
        supported:()=>true,submit:line=>p.text.submitHostLine(line),
      });
       const style=[p.text.color,p.text.backgroundColor,p.text.inverse];
       let refused=0;
       const save=createSessionSave({closeMenus:()=>{},supported:()=>true,command,
         read:async()=>{throw new Error('must not read a stale image');},
         download:()=>{assert.fail('must not download');},list:async()=>{assert.fail('must not list');},
         failure:async(_what,error)=>{assert.match(String(error),/busy/);refused++;}});
       await save();assert.equal(refused,1);
      assert.equal(p.text.typing,input);assert.deepEqual(p.text.history,history);
      assert.equal(owner.selection,selection);assert.equal(owner.text.proxy,proxy);
       assert.equal(owner.general.length,queued);
       assert.deepEqual([p.text.color,p.text.backgroundColor,p.text.inverse],style);
      const fd=await p.vfs.open('/home/session.wdimg',0);
      assert.ok(fd<0);
    } finally {p.close();}
  }
});
await check('G5 compiled image refusal retains opaque handles and never reports a successful command',async()=>{
  const p=examplesPrompt();
  try {
    await p.settle();
    await p.type('(define image-blocker (display-layer 6))');
    const command=createPromptCommand({
      state:()=>p.replState,status:()=>p.machine.status,typing:()=>p.text.typing,
      supported:()=>true,failureVersion:()=>p.replFailures,
      submit:line=>p.text.submitHostLine(line),
      wait:async()=>{p.machine.tick();await new Promise(r=>setTimeout(r,5));},
    });
    assert.equal(await command('(save "/home/session.wdimg")'),false);
    assert.equal(p.replState,'debugger-input');
    assert.ok(p.rows().some(row=>/graphics handle|opaque/u.test(row)),p.rows().join('\n'));
  } finally {p.close();}
});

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

/** Drive actual machine frames while waiting for a bounded integration condition.
 * @param {ReturnType<typeof examplesPrompt>} p prompt
 * @param {() => boolean} ready condition
 * @param {'transition'|'cold-start'} [phase] only explicit initial source entry gets the cold bound
 */
async function until(p, ready, phase = 'transition') {
  const limit = exampleDeadline(phase);
  for (const start = Date.now(); Date.now() - start < limit; ) {
    if (ready()) return;
    p.machine.tick();
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  assert.fail(`example did not finish: ${phase} exceeded ${limit}ms:\n${p.rows().join('\n')}`);
}
/** @param {string} label button label @returns {string} CP437 inward-triangle focus decoration */
function focusedButton(label) { return String.fromCharCode(16) + label + String.fromCharCode(17); }

/** @param {'transition'|'cold-start'} [phase] */
function exampleDeadline(phase = 'transition') {
  return phase === 'cold-start' ? 60000 : 10000;
}

group('examples / guarded F G programs');
for (const name of ['bfxr','breakout','jezzball','tetris','pong','nibbles']) {
  await check(`compiled: lazy shortcut ${name} starts twice and restores input`, async () => {
    const backend = new RecordingAudioBackend();
    const p = examplesPrompt(true, backend);
    try {
      await p.settle();
      await p.type('(cd "/tmp")');
      const alternate = name === 'pong' ? "(pong 'easy)" : name === 'nibbles' ? '(nibbles 2)' : `(${name})`;
      for (const command of [`(${name})`, alternate]) {
        await p.type(command, false);
        const menuGame = name === 'pong' || name === 'tetris';
        const input = p.text.consoleInput;
        // Re-entering general input queues a recovery event. Its batch tail is
        // intentionally discarded, so do not inject Enter into that batch.
        const readyFrame = () => p.machine.host.waitingForFrame && input.selection === 2 &&
          input.recovery === null && input.general.length === 0;
        if (menuGame) {
          await until(p, () => readyFrame() && p.rows().some(row => row.includes('[Start]')), 'cold-start');
          if (name === 'pong') assert.ok(p.rows().some(row =>
            row.includes(command.includes('easy') ? 'Next match: easy' : 'Next match: normal')));
        } else {
          await until(p, () => input.selection === 2 && p.rows().some(row =>
            name === 'bfxr' ? row.includes('BASE SOUNDS') : /quit|start|launch/iu.test(row)), 'cold-start');
        }
        if (name !== 'bfxr') {
          p.keyboard.key('Enter'); p.keyboard.release('Enter');
          if (menuGame) {
            await until(p, () => readyFrame() && !p.rows().some(row => row.includes('[Start]')) &&
              p.rows().some(row => row.includes(name === 'tetris' ? '[Pause P]' : 'Space:pause Q:quit')));
          } else {
            for (let i=0; i<5; i++) { p.machine.tick(); await new Promise(resolve => setTimeout(resolve,5)); }
          }
        }
        p.keyboard.key('q'); p.keyboard.release('q');
        await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
        assert.equal(p.replFailures, 0, p.rows().join('\n'));
        assert.ok(p.rows().some(row => row.includes(name === 'bfxr' ? 'Bfxr closed.' : 'stopped.')), p.rows().join('\n'));
        assert.equal(backend.voices.size, 0);
      }
    } finally { p.close(); }
  });
}
await check('example deadlines distinguish cold entry from ordinary transitions', () => {
  assert.equal(exampleDeadline(), 10000);
  assert.equal(exampleDeadline('transition'), 10000);
  assert.equal(exampleDeadline('cold-start'), 60000);
});
for (const name of ['breakout', 'jezzball', 'nibbles', 'pong', 'tetris']) {
  await check(`compiled: packaged game ${name} launches by directory and restores input/audio on quit`, async () => {
    const backend = new RecordingAudioBackend();
    const p = examplesPrompt(true, backend);
    try {
      await p.settle();
      await p.type(`(define (${name} . options) #t)`);
      await p.type(`(define saved-launcher ${name})`);
      await p.type('(cd "/tmp")');
      await p.type(`(load "/usr/games/${name}")`);
      await p.type('(define saved-sound-frame game-sound-frame!)');
      await p.type('(define fixture-voice-started #f)');
      // Inject one real voice into the game's existing owned scope; do not alter its loop.
      await p.type(`(set! game-sound-frame! (lambda (recovery?)
        (saved-sound-frame recovery?)
        (unless fixture-voice-started
          (let* ((session (game-sound-session)) (sound (car (vector-ref session 1))))
            (vector-set! session 2 (cons (audio-play-voice! (cadr sound) 0.02) (vector-ref session 2)))
            (set! fixture-voice-started #t)))))`);
      await p.type(`(run-file "/usr/games/${name}")`, false);
      await until(p, () => p.text.consoleInput.selection === 2 &&
        p.rows().some(row => /quit|start|launch/iu.test(row)));
      await until(p, () => backend.voices.size > 0);
      p.keyboard.key('Enter'); p.keyboard.release('Enter');
      for (let i = 0; i < 5; i++) {
        p.machine.tick();
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      p.keyboard.key('q'); p.keyboard.release('q');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      assert.ok(p.rows().some(row => row.includes('stopped.')), p.rows().join('\n'));
      assert.equal(p.replFailures, 0, p.rows().join('\n'));
      assert.equal(backend.voices.size, 0, 'game exit must stop its owned voice');
      assert.ok(backend.events.some(event => event.kind === 'start'));
      assert.ok(backend.events.some(event => event.kind === 'stop'));
      await p.type(`(and (eq? saved-launcher ${name}) (not (game-sound-session)) (equal? (current-directory) "/tmp"))`);
      assert.ok(p.rows().some(row => row.trim() === '#t'), p.rows().join('\n'));
    } finally { p.close(); }
  });
}
for (const compiled of [false, true]) {
  const evaluator = compiled ? 'compiled' : 'reference';
  await check(`F7 ${evaluator}: guarded offscreen examples quietly load, render/reuse real CPU captures and restore only owned state`,async()=>{
    const p=examplesPrompt(compiled);
    try{
      await p.settle();
      const manager=p.text._manager;assert.ok(manager);
      const pixels=await decodePng(readFileSync(join(ROOT,'assets/fonts/cp437-8x12.atlas.png')));
      manager.registerType(2,options=>new TextDisplay({...options,atlas:{...ATLAS,pixels},createCanvas:()=>null}));
      manager.registerType(3,options=>new PixelDisplay({...options,createCanvas:()=>null}));
      manager.registerType(4,options=>new TileDisplay({...options,createCanvas:()=>null}));
      manager.registerType(5,options=>new SpriteDisplay({...options,createCanvas:()=>null}));
      await p.type('(define old-style (console-colors))');
      for(const name of ['offscreen-reuse','offscreen-capture']){
        await p.type(`(load "/usr/examples/${name}.lisp")`);
        assert.equal(p.machine.host._graphics.displays.entries.size,0);
        await p.type(`(run-file "/usr/examples/${name}.lisp")`);
        assert.equal(p.machine.host._graphics.displays.entries.size,0);assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
        assert.ok(!p.rows().some(row=>row.includes('error:')),p.rows().join('\n'));
      }
      await p.type("(list (eq? (display-mode 0) 'off) (color=? (car old-style) (car (console-colors))) (color=? (cadr old-style) (cadr (console-colors))))");
      assert.ok(p.rows().includes('(#t #t #t)'),p.rows().join('\n'));
      await p.type("(set-display-mode! 0 'solid-color)");
      await p.type('(guard (e (else \'busy-refused)) (run-file "/usr/examples/offscreen-reuse.lisp"))');
      assert.ok(p.rows().includes('busy-refused'),p.rows().join('\n'));assert.equal(manager.display(0).mode,1);
    }finally{p.close();}
  });
  if (compiled) for (const name of ['tetris', 'pong']) {
    await check(`compiled: ${name} EDIT-style bar routes F10/Alt, switches pull-downs and closes help without quit`, async () => {
      const backend = new RecordingAudioBackend();
      const p = examplesPrompt(true, backend);
      const press = (/** @type {string} */ key) => { p.keyboard.key(key); p.keyboard.release(key); };
      try {
        await p.settle();
        await p.type(`(load "/usr/games/${name}")`);
        await p.type('(define old-bar-frame game-sound-frame!)');
        await p.type('(define bar-voice-started #f)');
        await p.type(`(set! game-sound-frame! (lambda (recovery?)
          (old-bar-frame recovery?)
          (unless bar-voice-started
            (let* ((session (game-sound-session)) (sound (car (vector-ref session 1))))
              (vector-set! session 2 (cons (audio-play-voice! (cadr sound) 0.02) (vector-ref session 2)))
              (set! bar-voice-started #t)))))`);
        await p.type(`(run-file "/usr/games/${name}")`, false);
        await until(p, () => p.text.consoleInput.selection === 2 && backend.voices.size > 0);
        press('Home'); press('Enter');
        await until(p, () => !p.rows().some(row => row.includes('[Start]')));
        const clear = p.text.clear.bind(p.text);
        let menuClears = 0;
        p.text.clear = () => { menuClears++; return clear(); };
        press('F10');
        await until(p, () => p.rows().some(row => /New\s+(?:match\s+)?N/u.test(row)));
        assert.equal(backend.voices.size, 0, 'opening bar must cancel owned voices');
        press('ArrowRight');
        await until(p, () => p.rows().some(row => row.includes('Sound')));
        press('ArrowRight');
        await until(p, () => p.rows().some(row => /Controls\s+F2/u.test(row)));
        press('Enter');
        await until(p, () => p.rows().some(row => row.includes(name === 'tetris' ? 'Tetris Controls' : 'Pong Controls')));
        press('Escape');
        await until(p, () => p.text.consoleInput.selection === 2 && !p.rows().some(row => row.includes('Controls')));
        p.keyboard.key('g', { altKey: true }); p.keyboard.release('g', { altKey: true });
        await until(p, () => p.rows().some(row => /New\s+(?:match\s+)?N/u.test(row)));
        press('Escape');
        await until(p, () => p.text.consoleInput.selection === 2 && !p.rows().some(row => /New\s+(?:match\s+)?N/u.test(row)));
        assert.equal(menuClears, 0, 'menu switching/help dismissal must not clear the game screen');
        press('F10');
        await until(p, () => p.rows().some(row => /New\s+(?:match\s+)?N/u.test(row)));
        press('ArrowDown'); press('Enter');
        await until(p, () => p.rows().some(row => row.includes('[Resume]')));
        assert.equal(menuClears, 0, 'menu commands must paint their final screen without a clear');
        press('q');
        await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
        assert.equal(p.replFailures, 0, p.rows().join('\n'));
        assert.equal(backend.voices.size, 0);
      } finally { p.close(); }
    });
  }
  if (compiled) await check('compiled: Pong shared menus select difficulty, pause sound and mute locally', async () => {
    const backend = new RecordingAudioBackend();
    const p = examplesPrompt(true, backend);
    const press = (/** @type {string} */ key) => { p.keyboard.key(key); p.keyboard.release(key); };
    try {
      await p.settle();
      await p.type('(run-file "/usr/games/pong")', false);
      await until(p, () => p.text.consoleInput.selection === 2 && p.rows().some(row => row.includes('[Start]')), 'cold-start');
      press('Home'); press('ArrowDown'); press('Enter');
      await until(p, () => p.rows().some(row => row.includes('DIFFICULTY')));
      press('End'); press('ArrowUp'); press('Enter'); // choose Hard
      await until(p, () => p.rows().some(row => row.includes('* Hard')));
      press('Escape');
      await until(p, () => p.rows().some(row => row.includes('Next match: hard')));
      press('Home'); press('Enter');
      await until(p, () => !p.rows().some(row => row.includes('[Start]')) && backend.voices.size > 0);
      press(' ');
      await until(p, () => backend.voices.size === 0 && p.rows().some(row => row.includes('[Resume]')));
      press('F1');
      await until(p, () => p.rows().some(row => row.includes('SETTINGS')));
      press('Home'); press('ArrowDown'); press('Enter'); // mute checkbox
      await until(p, () => p.rows().some(row => row.includes('[ ] Sound for this run')));
      press('Escape');
      await until(p, () => p.rows().some(row => row.includes('[Resume]')));
      press('Home'); press('Enter');
      await until(p, () => !p.rows().some(row => row.includes('[Resume]')));
      press('q');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      assert.equal(backend.voices.size, 0);
      assert.equal(p.replFailures, 0, p.rows().join('\n'));
      await p.type('(game-sound-enabled)');
      assert.ok(p.rows().some(row => row.trim() === '#t'));
    } finally { p.close(); }
  });
  if (compiled) await check('compiled: Tetris console-ui menus pause sound, mute locally and resume without nested input', async () => {
    const backend = new RecordingAudioBackend();
    const p = examplesPrompt(true, backend);
    const press = (/** @type {string} */ key) => { p.keyboard.key(key); p.keyboard.release(key); };
    try {
      await p.settle();
      await p.type('(run-file "/usr/games/tetris")', false);
      await until(p, () => p.text.consoleInput.selection === 2 && p.rows().some(row => row.includes('[Start]')), 'cold-start');
      press('Enter');
      await until(p, () => p.rows().some(row => row.includes('[Pause P]')));
      press(' ');
      await until(p, () => backend.voices.size > 0);
      press('p');
      await until(p, () => backend.voices.size === 0 && p.rows().some(row => row.includes('[Resume]')));
      press('F1');
      await until(p, () => p.rows().some(row => row.includes('SETTINGS')) &&
        p.rows().some(row => row.includes('[x] Sound for this run')));
      press(' ');
      await until(p, () => p.rows().some(row => row.includes('[ ] Sound for this run')));
      press('Escape');
      await until(p, () => p.rows().some(row => row.includes('[Resume]')));
      assert.equal(p.text.consoleInput.selection, 2);
      press('Enter');
      await until(p, () => p.rows().some(row => row.includes('[Pause P]')));
      press('q');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      assert.equal(backend.voices.size, 0);
      assert.equal(p.replFailures, 0, p.rows().join('\n'));
      await p.type('(game-sound-enabled)');
      assert.ok(p.rows().some(row => row.trim() === '#t'), 'per-run mute must restore the global default');
    } finally { p.close(); }
  });
  // The full workbench is a compiled-console app; reference datum replay is bounded.
  if (compiled) await check(`${evaluator}: packaged Bfxr launches by directory and restores input on quit`, async () => {
    const p = examplesPrompt(compiled);
    try {
      await p.settle();
      await p.type('(define saved-bfxr bfxr)');
      await p.type('(procedure? bfxr)');
      assert.ok(p.rows().some(row => row.trim() === '#t'), p.rows().join('\n'));
      await p.type('(run-file "/usr/util/bfxr")', false);
      await until(p, () => p.text.consoleInput.selection === 2 && p.rows().some(row => row.includes('BASE SOUNDS')), 'cold-start');
      p.keyboard.key('q'); p.keyboard.release('q');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      assert.ok(p.rows().some(row => row.includes('Bfxr closed.')), p.rows().join('\n'));
      assert.ok(!p.rows().some(row => row.includes('error:')), p.rows().join('\n'));
      await p.type('(eq? saved-bfxr bfxr)');
      assert.ok(p.rows().some(row => row.trim() === '#t'), p.rows().join('\n'));
    } finally { p.close(); }
  });
  if (compiled) await check('compiled: console-ui standard dialogs acknowledge, confirm, accept empty prompt and restore without clearing', async () => {
    const p = examplesPrompt(true);
    const press = (/** @type {string} */ key) => { p.keyboard.key(key); p.keyboard.release(key); };
    try {
      await p.settle();
      await p.type('(load "/usr/examples/console-ui.lisp")');
      await p.type('(ui-run! (ui-dialogs-application))', false);
      await until(p, () => p.text.consoleInput.selection === 2 && p.rows().some(row => row.includes('Choose Alert')));
      const clear = p.text.clear.bind(p.text);
      let clears = 0;
      p.text.clear = () => { clears++; return clear(); };
      press('Tab'); press('Enter');
      await until(p, () => p.rows().some(row => row.includes('An informational message.')));
      press('Escape');
      await until(p, () => p.rows().some(row => row.includes('Result: #t')));
      press('Tab'); press('Enter');
      await until(p, () => p.rows().some(row => row.includes('Continue with this action?')));
      press('Tab'); press('Enter');
      await until(p, () => p.rows().some(row => row.includes('Result: #f')));
      press('Tab'); press('Enter');
      await until(p, () => p.rows().some(row => row.includes('Enter a name')));
      press('Home');
      for (let i = 0; i < 4; i++) press('Delete');
      press('Enter');
      await until(p, () => p.rows().some(row => row.includes('Result: ""')));
      press('Enter');
      await until(p, () => p.rows().some(row => row.includes('Enter a name')));
      press('Escape');
      await until(p, () => p.rows().some(row => row.includes('Result: #f')));
      assert.equal(clears, 0, 'standard modal closes must not clear the console');
      press('q');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      assert.equal(p.replFailures, 0, p.rows().join('\n'));
    } finally { p.close(); }
  });
  if (compiled) await check('compiled: console-ui dialog survives window blur with filename and Help intact and no stale Save release', async () => {
    const p = examplesPrompt(true);
    const press = (/** @type {string} */ key) => { p.keyboard.key(key); p.keyboard.release(key); };
    const root = '/tmp/ui-picker-blur';
    try {
      await p.settle();
      await p.type(`(make-directory "${root}")`);
      await p.type('(load "/usr/examples/console-ui.lisp")');
      // Observe production recovery completion, rather than racing queued keys
      // against the focus boundary. The marker is outside the modal rectangle.
      await p.type('(define file-focus-events 0)');
      await p.type('(define original-focus-app ui-file-selection-application)');
      await p.type(`(set! ui-file-selection-application (lambda args
        (let* ((app (apply original-focus-app args)) (callbacks (vector-ref app 9)) (event (vector-ref callbacks 1)))
          (vector-set! callbacks 1 (lambda (app input target)
            (when (eq? (vector-ref input 0) 'recovery)
              (set! file-focus-events (+ file-focus-events 1))
              (console-write-at! 0 18 (number->string file-focus-events)))
            (event app input target)))
          app)))`);
      await p.type(`(ui-run! (ui-file-selection-application "${root}"))`, false);
      await until(p, () => p.rows()[3]?.includes('[Save]') === true);
      press('Tab'); press('Tab'); press('Enter');
      await until(p, () => p.rows().some(row => row.includes('untitled.lisp')));
      press('Home');
      for (let i = 0; i < 'untitled.lisp'.length; i++) press('Delete');
      for (const char of 'kept.lisp') press(char);
      const left = Math.floor((p.text.cols - 76) / 2), top = Math.floor((p.text.rows - 22) / 2);
      p.keyboard.key('s', { altKey: true });
      await until(p, () => p.text.getCellColor(left + 3, top + 19).bg?.r === 0);
      p.keyboard.blur();
      await until(p, () => p.text.getCellColor(left + 3, top + 19).bg?.r === 255 &&
        p.rows().some(row => row.includes('kept.lisp')));
      assert.equal(p.text.consoleInput.selection, 2);
      assert.ok(!p.rows().some(row => row.includes('Selected:')));
      let recovered = Number(p.rows()[18] ?? 0);
      p.keyboard.focus();
      await until(p, () => Number(p.rows()[18] ?? 0) > recovered);
      p.keyboard.release('s', { altKey: true });
      press('h');
      await until(p, () => p.rows().some(row => row.includes('Your application writes it')));
      p.keyboard.key('Enter'); // Hold Back, then blur: do not auto-return on release.
      await until(p, () => p.text.getCellColor(left + 33, top + 19).bg?.r === 0);
      p.keyboard.blur();
      await until(p, () => p.text.getCellColor(left + 33, top + 19).bg?.r === 255 &&
        p.rows().some(row => row.includes('Your application writes it')));
      recovered = Number(p.rows()[18] ?? 0);
      p.keyboard.focus();
      await until(p, () => Number(p.rows()[18] ?? 0) > recovered);
      p.keyboard.release('Enter');
      press('Escape');
      await until(p, () => p.rows().some(row => row.includes('kept.lisp')) &&
        !p.rows().some(row => row.includes('Your application writes it')));
      press('Escape');
      await until(p, () => p.rows().some(row => row.includes('Cancelled.')));
      press('q');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      await p.type(`(not (file-exists? "${root}/kept.lisp"))`);
      assert.ok(p.rows().includes('#t'), p.rows().join('\n'));
      assert.equal(p.replFailures, 0, p.rows().join('\n'));
    } finally { p.close(); }
  });
  if (compiled) await check('compiled: console-ui folder double-click refreshes both panes and Enter navigates the parent', async () => {
    const p = examplesPrompt(true);
    const press = (/** @type {string} */ key) => { p.keyboard.key(key); p.keyboard.release(key); };
    const root = '/tmp/ui-picker-double';
    const pointer = (/** @type {number} */ action, /** @type {number} */ x, /** @type {number} */ y) =>
      p.text.consoleInput.admitDevice({ kind: 'pointer', x: x * 8 + 4, y: y * 12 + 6,
        id: 1, pointerType: 1, action, button: 1, buttons: action === 2 ? 1 : 0, modifiers: 0 });
    try {
      await p.settle();
      await p.type(`(make-directory "${root}")`);
      await p.type(`(make-directory "${root}/sub")`);
      await p.type(`(make-directory "${root}/sub/child-dir")`);
      await p.type(`(call-with-output-file "${root}/parent.txt" (lambda (port) (display "fixture" port)))`);
      await p.type(`(call-with-output-file "${root}/sub/inside.lisp" (lambda (port) (display "fixture" port)))`);
      await p.type('(load "/usr/examples/console-ui.lisp")');
      await p.type(`(ui-run! (ui-file-selection-application "${root}"))`, false);
      await until(p, () => p.rows()[3]?.includes('[Open]') === true);
      press('Tab'); press('Enter');
      await until(p, () => p.rows().some(row => row.includes('parent.txt')));
      const left = Math.floor((p.text.cols - 76) / 2), top = Math.floor((p.text.rows - 22) / 2);
      pointer(2, left + 53, top + 9); pointer(3, left + 53, top + 9); // sub, after ..
      await until(p, () => p.text.getCellColor(left + 53, top + 9).bg?.r === 255);
      assert.ok(p.rows().some(row => row.includes('parent.txt')), 'single click must not navigate');
      pointer(2, left + 53, top + 9); pointer(3, left + 53, top + 9);
      await until(p, () => p.rows().some(row => row.includes('inside.lisp')) &&
        p.rows().some(row => row.includes(`${root}/sub`)) &&
        p.rows().some(row => row.includes('child-dir')));
      assert.ok(!p.rows().some(row => row.includes('parent.txt')));
      // Enter on .. returns to the parent (keyboard navigation remains supported).
      press('Enter');
      await until(p, () => p.rows().some(row => row.includes('parent.txt')) &&
        !p.rows().some(row => row.includes('inside.lisp')));
      press('Escape');
      await until(p, () => p.rows().some(row => row.includes('Cancelled.')));
      press('q');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      assert.equal(p.replFailures, 0, p.rows().join('\n'));
    } finally { p.close(); }
  });
  if (compiled) await check('compiled: console-ui file double-click accepts Open and preserves Save overwrite confirmation', async () => {
    const p = examplesPrompt(true);
    const press = (/** @type {string} */ key) => { p.keyboard.key(key); p.keyboard.release(key); };
    const root = '/tmp/ui-picker-file-double';
    const pointer = (/** @type {number} */ action, /** @type {number} */ x, /** @type {number} */ y) =>
      p.text.consoleInput.admitDevice({kind:'pointer', x:x * 8 + 4, y:y * 12 + 6,
        id:1, pointerType:1, action, button:1, buttons:action === 2 ? 1 : 0, modifiers:0});
    try {
      await p.settle();
      await p.type(`(make-directory "${root}")`);
      await p.type(`(call-with-output-file "${root}/a.txt" (lambda (out) (write-string "unchanged" out)))`);
      await p.type('(load "/usr/examples/console-ui.lisp")');
      await p.type(`(ui-run! (ui-file-selection-application "${root}"))`, false);
      await until(p, () => p.rows()[3]?.includes('[Open]') === true);
      press('Tab'); press('Enter');
      await until(p, () => p.rows().some(row => row.includes('a.txt')));
      const left = Math.floor((p.text.cols - 76) / 2), top = Math.floor((p.text.rows - 22) / 2);
      pointer(2, left + 3, top + 8); pointer(3, left + 3, top + 8);
      await until(p, () => p.text.getCellColor(left + 3, top + 8).bg?.r === 255);
      assert.ok(!p.rows().some(row => row.includes('Selected:')), 'single click selects without completing');
      pointer(2, left + 3, top + 8); pointer(3, left + 3, top + 8);
      await until(p, () => p.rows().some(row => row.includes(`Selected: ${root}/a.txt`)));
      press('Tab'); press('Enter');
      await until(p, () => p.rows().some(row => row.includes('untitled.lisp')));
      pointer(2, left + 3, top + 8); pointer(3, left + 3, top + 8);
      await until(p, () => p.text.getCellColor(left + 3, top + 8).bg?.r === 255);
      assert.ok(!p.rows().some(row => row.includes('Confirm overwrite')));
      pointer(2, left + 3, top + 8); pointer(3, left + 3, top + 8);
      await until(p, () => p.rows().some(row => row.includes('Confirm overwrite')));
      press('Escape');
      await until(p, () => p.rows().some(row => row.includes('Overwrite cancelled.')));
      press('Escape');
      await until(p, () => p.rows().some(row => row.includes('Cancelled.')));
      press('q');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      await p.type(`(call-with-input-file "${root}/a.txt" read-line)`);
      assert.ok(p.rows().includes('"unchanged"'), p.rows().join('\n'));
      assert.equal(p.replFailures, 0, p.rows().join('\n'));
    } finally { p.close(); }
  });
  if (compiled) await check('compiled: console-ui file selection filters and opens, then returns a new Save path without writing', async () => {
    const p = examplesPrompt(true);
    const press = (/** @type {string} */ key) => { p.keyboard.key(key); p.keyboard.release(key); };
    const root = '/tmp/ui-picker-smoke';
    try {
      await p.settle();
      await p.type(`(make-directory "${root}")`);
      await p.type(`(call-with-output-file "${root}/a.lisp" (lambda (port) (display "alpha" port)))`);
      await p.type(`(call-with-output-file "${root}/b.txt" (lambda (port) (display "beta" port)))`);
      await p.type('(load "/usr/examples/console-ui.lisp")');
      await p.type(`(ui-run! (ui-file-selection-application "${root}"))`, false);
      await until(p, () => p.rows()[3]?.includes('[Open]') === true);
      const clear = p.text.clear.bind(p.text);
      let clears = 0;
      p.text.clear = () => { clears++; return clear(); };
      press('Tab'); press('Enter');
      await until(p, () => p.rows().some(row => row.includes('Folders / mounts')) &&
        p.rows().some(row => row.includes('b.txt')));
      press('Home'); press('Delete');
      for (const key of '*.lisp') press(key);
      press('Enter');
      await until(p, () => p.rows().some(row => row.includes('Filter: *.lisp')) &&
        !p.rows().some(row => row.includes('b.txt')));
      press('Tab'); press('Enter');
      await until(p, () => p.rows().some(row => row.includes(`Selected: ${root}/a.lisp`)));
      press('Tab'); press('Enter'); // Save
      await until(p, () => p.rows().some(row => row.includes('untitled.lisp')));
      press('Home');
      for (let i = 0; i < 'untitled.lisp'.length; i++) press('Delete');
      for (const key of 'new.lisp') press(key);
      press('Enter');
      await until(p, () => p.rows().some(row => row.includes(`Selected: ${root}/new.lisp`)));
      assert.equal(clears, 0, 'file selection closes must retain no-flash restoration');
      press('q');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      await p.type(`(not (file-exists? "${root}/new.lisp"))`);
      assert.ok(p.rows().includes('#t'), p.rows().join('\n'));
      assert.equal(p.replFailures, 0, p.rows().join('\n'));
    } finally { p.close(); }
  });
  if (compiled) await check('compiled: console-ui file-list scrollbar changes the selected row without reading file content', async () => {
    const p = examplesPrompt(true);
    const press = (/** @type {string} */ key) => { p.keyboard.key(key); p.keyboard.release(key); };
    const root = '/tmp/ui-picker-scroll', prefix = 'long-' + 'x'.repeat(120) + '-';
    const pointer = (/** @type {number} */ action, /** @type {number} */ x, /** @type {number} */ y) =>
      p.text.consoleInput.admitDevice({ kind: 'pointer', x: x * 8 + 4, y: y * 12 + 6,
        id: 1, pointerType: 1, action, button: 1, buttons: action === 2 ? 1 : 0, modifiers: 0 });
    try {
      await p.settle();
      await p.type(`(make-directory "${root}")`);
      await p.type(`(do ((i 0 (+ i 1))) ((= i 20))
        (call-with-output-file (string-append "${root}/${prefix}" (number->string i) ".lisp")
          (lambda (port) (display "not read by the selector" port))))`);
      await p.type('(load "/usr/examples/console-ui.lisp")');
      await p.type(`(ui-run! (ui-file-selection-application "${root}"))`, false);
      await until(p, () => p.rows()[3]?.includes('[Open]') === true);
      press('Tab'); press('Enter');
      const left = Math.floor((p.text.cols - 76) / 2), top = Math.floor((p.text.rows - 22) / 2);
      await until(p, () => p.text.cell(left + 49, top + 15).charCodeAt(0) === 25);
      pointer(2, left + 49, top + 15); pointer(3, left + 49, top + 15);
      pointer(2, left + 3, top + 8); pointer(3, left + 3, top + 8);
      await until(p, () => p.rows().some(row => row.includes('-1.lisp')));
      press('Enter');
      await until(p, () => p.rows().some(row => row.includes(`Selected: ${root}/${prefix}1.lisp`)));
      press('q');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      assert.equal(p.replFailures, 0, p.rows().join('\n'));
    } finally { p.close(); }
  });
  if (compiled) await check('compiled: console-ui Save confirms replacement and preserves filename through folders and Help', async () => {
    const p = examplesPrompt(true);
    const press = (/** @type {string} */ key) => { p.keyboard.key(key); p.keyboard.release(key); };
    const root = '/tmp/ui-picker-replace';
    try {
      await p.settle();
      await p.type(`(make-directory "${root}")`);
      await p.type(`(make-directory "${root}/sub")`);
      await p.type(`(call-with-output-file "${root}/exists.lisp" (lambda (port) (display "unchanged" port)))`);
      await p.type('(load "/usr/examples/console-ui.lisp")');
      await p.type(`(ui-run! (ui-file-selection-application "${root}"))`, false);
      await until(p, () => p.rows()[3]?.includes('[Save]') === true);
      press('Tab'); press('Tab'); press('Enter');
      await until(p, () => p.rows().some(row => row.includes('untitled.lisp')));
      press('Home');
      for (let i = 0; i < 'untitled.lisp'.length; i++) press('Delete');
      for (const key of 'exists.lisp') press(key);
      press('Enter');
      await until(p, () => p.rows().some(row => row.includes('Confirm overwrite')));
      press('Escape');
      await until(p, () => p.rows().some(row => row.includes('Overwrite cancelled.')) &&
        !p.rows().some(row => row.includes('Confirm overwrite')));
      press('Enter');
      await until(p, () => p.rows().some(row => row.includes('Confirm overwrite')));
      press('Tab'); press('Enter');
      await until(p, () => p.rows().some(row => row.includes(`Selected: ${root}/exists.lisp`)));
      press('Enter'); // Save again
      await until(p, () => p.rows().some(row => row.includes('untitled.lisp')));
      press('Tab'); press('Tab'); press('ArrowDown'); press('Enter');
      await until(p, () => p.rows().some(row => row.includes(`${root}/sub`)) &&
        p.rows().some(row => row.includes('untitled.lisp')));
      press('h');
      await until(p, () => p.rows().some(row => row.includes('Your application writes it')));
      press('Escape');
      await until(p, () => p.rows().some(row => row.includes(`${root}/sub`)) &&
        !p.rows().some(row => row.includes('Your application writes it')));
      p.keyboard.key('s', { altKey: true }); p.keyboard.release('s', { altKey: true });
      await until(p, () => p.rows().some(row => row.includes(`Selected: ${root}/sub/untitled.lisp`)));
      press('q');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      await p.type(`(list (call-with-input-file "${root}/exists.lisp" read-line) (file-exists? "${root}/sub/untitled.lisp") (current-directory))`);
      assert.ok(p.rows().includes('("unchanged" #f "/home")'), p.rows().join('\n'));
      assert.equal(p.replFailures, 0, p.rows().join('\n'));
    } finally { p.close(); }
  });
  if (compiled) await check('compiled: console-ui multi-line editor types, opens and saves through production dialogs', async () => {
    const p = examplesPrompt(true);
    const press = (/** @type {string} */ key) => { p.keyboard.key(key); p.keyboard.release(key); };
    const root = '/tmp/ui-editor-smoke';
    try {
      await p.settle();
      await p.type(`(make-directory "${root}")`);
      await p.type(`(call-with-output-file "${root}/input.txt" (lambda (out) (write-string "opened\\ntext" out)))`);
      await p.type('(load "/usr/examples/console-ui.lisp")');
      await p.type(`(ui-run! (ui-editor-application "${root}"))`, false);
      await until(p, () => p.rows().some(row => row.includes('Text editor: untitled')) && p.text.consoleInput.selection === 2);
      for (const c of 'draft') press(c);
      press('Enter');
      for (const c of 'text') press(c);
      await until(p, () => p.rows()[7]?.slice(2,74).trim() === 'draft' && p.rows()[8]?.trim().startsWith('text') === true);
      const clear = p.text.clear.bind(p.text);
      let clears = 0;
      p.text.clear = () => { clears++; return clear(); };
      press('F3');
      await until(p, () => p.rows().some(row => row.includes('untitled.txt')));
      press('Enter');
      await until(p, () => p.rows().some(row => row.includes(`Saved: ${root}/untitled.txt`)));
      press('F2');
      await until(p, () => p.rows().some(row => row.includes('Open text')));
      const left = Math.floor((p.text.cols - 76) / 2), top = Math.floor((p.text.rows - 22) / 2);
      const pointer = (/** @type {number} */ action) =>
        p.text.consoleInput.admitDevice({kind:'pointer', x:(left + 3) * 8 + 4, y:(top + 8) * 12 + 6,
          id:1, pointerType:1, action, button:1, buttons:action === 2 ? 1 : 0, modifiers:0});
      pointer(2); pointer(3);
      await until(p, () => p.text.getCellColor(left + 3, top + 8).bg?.r === 255);
      pointer(2); pointer(3);
      await until(p, () => p.rows().some(row => row.includes(`Loaded: ${root}/input.txt`)) &&
        p.rows()[7]?.slice(2,74).trim() === 'opened' && p.rows()[8]?.slice(2,74).trim() === 'text');
      assert.equal(p.rows()[7]?.slice(2,74).trim(), 'opened');
      assert.equal(p.rows()[8]?.slice(2,74).trim(), 'text');
      p.keyboard.key('End', {ctrlKey:true}); p.keyboard.release('End', {ctrlKey:true});
      press('!');
      await until(p, () => p.rows()[8]?.trim().startsWith('text!') === true);
      press('F2');
      await until(p, () => p.rows().some(row => row.includes('Discard unsaved edits?')));
      press('Escape');
      await until(p, () => p.rows().some(row => row.includes('unsaved text retained')));
      assert.match(p.rows()[8]?.trim() ?? '', /^text!/u);
      p.keyboard.key('F3',{shiftKey:true});p.keyboard.release('F3',{shiftKey:true});
      await until(p, () => p.rows().some(row => row.includes('Save text')));
      press('Enter');
      await until(p, () => p.rows().some(row => row.includes('Confirm overwrite')));
      press('Tab'); press('Enter');
      await until(p, () => p.rows().some(row => row.includes(`Saved: ${root}/input.txt`)));
      assert.equal(clears, 0, 'editor/modal damage must not clear the console');
      press('Escape');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      await p.type(`(list (call-with-input-file "${root}/untitled.txt" (lambda (in) (read-string 256 in))) (call-with-input-file "${root}/input.txt" (lambda (in) (read-string 256 in))))`);
      assert.ok(p.rows().includes('("draft\\ntext" "opened\\ntext!")'), p.rows().join('\n'));
      assert.equal(p.replFailures, 0, p.rows().join('\n'));
    } finally { p.close(); }
  });
  if (compiled) await check('compiled: console-ui editor finishing uses native search dialogs, scrollbars and cached Lisp colors',async()=>{
    const p=examplesPrompt(true);
    const press=(/** @type {string} */ key)=>{p.keyboard.key(key);p.keyboard.release(key);};
    const chord=(/** @type {string} */ key,/** @type {Partial<KeyboardEvent>} */ mods)=>{
      p.keyboard.key(key,mods);p.keyboard.release(key,mods);
    };
    const owner=p.text.consoleInput,root='/tmp/ui-editor-finishing',source=`${root}/source.lisp`;
    const text='(list "one" 2)\n; one\n(list "one" #t)\n(set! syntax-eval-probe 99)\n; '+'x'.repeat(100)+'\n'+
      Array.from({length:20},(_,i)=>`; extra ${i}\n`).join('');
    const context=()=>{assert.ok(owner.text.context);return /** @type {NonNullable<typeof owner.text.context>} */(owner.text.context);};
    const pointer=(/** @type {number} */ action,/** @type {number} */ x,/** @type {number} */ y)=>
      owner.admitDevice({kind:'pointer',x:x*8+4,y:y*12+6,id:1,pointerType:1,action,button:1,buttons:action===2?1:0,modifiers:0});
    try {
      await p.settle();await p.type(`(make-directory "${root}")`);
      const fd=/** @type {number} */(p.vfs.open(source,14));p.vfs.write(fd,new TextEncoder().encode(text));p.vfs.close(fd);
      await p.type('(define syntax-eval-probe 0)');await p.type('(load "/usr/examples/console-ui.lisp")');
      await p.type(`(begin (ui-run! (ui-editor-text-application "${root}")) (if #f #f))`,false);
      await until(p,()=>owner.text.context?.text===''&&p.rows()[1]?.includes('Text editor:')===true);
      press('F2');await until(p,()=>owner.text.context?.text==='*');
      owner.replaceText(context(),0,1,'source.lisp',3);await until(p,()=>owner.text.context?.text==='source.lisp');
      press('Enter');await until(p,()=>owner.text.context?.text===text&&p.rows()[7]?.includes('(list "one" 2)')===true);
      assert.deepEqual(p.text.getCellColor(14,7).fg,{r:255,g:85,b:255,a:255},'loaded numeric token color');
      assert.deepEqual(p.text.getCellColor(14,7).fg,{r:255,g:85,b:255,a:255});
      assert.deepEqual(p.text.getCellColor(8,7).fg,{r:85,g:255,b:85,a:255});
      assert.ok(p.rows().some(row=>row.includes('Ln 1 Col 1')));
      press('F7');await until(p,()=>p.rows().some(row=>row.includes('Literal text to find'))&&owner.text.context?.text==='');
      owner.text.commit('one',3);await until(p,()=>owner.text.context?.text==='one');
      press('Enter');await until(p,()=>owner.text.context?.text===text&&owner.text.context.start===7&&owner.text.context.end===10);
      press('F8');await until(p,()=>owner.text.context?.start===17&&owner.text.context.end===20);
      press('F9');await until(p,()=>p.rows().some(row=>row.includes('Replace: Find'))&&owner.text.context?.text==='one');
      press('Enter');await until(p,()=>p.rows().some(row=>row.includes('Replace: Text'))&&owner.text.context?.text==='');
      owner.text.commit('two',3);await until(p,()=>owner.text.context?.text==='two');
      press('Enter');await until(p,()=>p.rows().some(row=>row.includes('Replace all'))&&owner.text.context?.text==='');
      press('ArrowDown');press('Tab');press('Enter');
      const replaced=text.replaceAll('one','two');
      await until(p,()=>owner.text.context?.text===replaced&&p.rows().some(row=>row.includes('Replaced 3')));
      chord('z',{ctrlKey:true});await until(p,()=>owner.text.context?.text===text);
      chord('Home',{ctrlKey:true});await until(p,()=>owner.text.context?.start===0&&p.rows()[7]?.includes('(list "one" 2)')===true);
      pointer(2,74,18);pointer(3,74,18);
      await until(p,()=>p.rows()[7]?.includes('; one')===true);
      pointer(2,73,19);pointer(3,73,19);
      await until(p,()=>p.text.cell(2,7)===' '&&p.text.cell(3,7)==='o');
      chord('Home',{ctrlKey:true});await until(p,()=>p.rows()[7]?.includes('(list "one" 2)')===true&&owner.text.context?.start===0);
      owner.replaceText(context(),6,7,'',1);
      const broken=text.slice(0,6)+text.slice(7);
      await until(p,()=>owner.text.context?.text===broken&&p.text.getCellColor(2,8).fg.g===255);
      assert.deepEqual(p.text.getCellColor(2,8).fg,{r:85,g:255,b:85,a:255},'lexical repair propagates into unchanged next line');
      chord('z',{ctrlKey:true});await until(p,()=>owner.text.context?.text===text&&p.text.getCellColor(2,8).fg.g===85);
      assert.deepEqual(p.text.getCellColor(2,8).fg,{r:85,g:85,b:85,a:255});
      press('Escape');await until(p,()=>p.text.inputActive&&owner.selection===0);
      await p.type('(= syntax-eval-probe 0)');
      assert.ok(p.rows().includes('#t'),p.rows().join('\n'));
      assert.equal(p.replFailures,0,p.rows().join('\n'));
    } finally {p.close();}
  });
  if (compiled) await check('compiled: console-ui large editor uses bounded native windows and line-local cell writes', async () => {
    const p=examplesPrompt(true);
    const press=(/** @type {string} */ key)=>{p.keyboard.key(key);p.keyboard.release(key);};
    const chord=(/** @type {string} */ key,/** @type {Partial<KeyboardEvent>} */ mods)=>{
      p.keyboard.key(key,mods);p.keyboard.release(key,mods);
    };
    const owner=p.text.consoleInput,root='/tmp/ui-editor-large',source=`${root}/large.txt`;
    const lines=Array.from({length:4095},(_,i)=>`row${String(i).padStart(4,'0')}\n`);
    lines[0]=`row0000${'x'.repeat(32771)}\n`;
    const data=lines.join('')+'TAIL';
    assert.equal(data.length,65535);
    const context=()=>{assert.ok(owner.text.context);return /** @type {NonNullable<typeof owner.text.context>} */(owner.text.context);};
    try {
      await p.settle();await p.type(`(make-directory "${root}")`);
      const fd=/** @type {number} */(p.vfs.open(source,14));p.vfs.write(fd,new TextEncoder().encode(data));p.vfs.close(fd);
      await p.type('(load "/usr/examples/console-ui.lisp")');
      await p.type(`(define large-editor-app (ui-editor-text-application "${root}"))`);
      await p.type('(define large-editor-materialized? #f)');
      await p.type('(define large-editor-pointer-count 0)');
      await p.type(`(let* ((callbacks (vector-ref large-editor-app 9)) (paint (vector-ref callbacks 3)) (event (vector-ref callbacks 1)))
        (vector-set! callbacks 3 (lambda (app damage)
          (paint app damage)
          (let ((editor (vector-ref (ui-model app) 0)))
            (when (and (vector? editor) (ui-text-editor-dirty? editor) (string? (vector-ref editor 0)))
              (set! large-editor-materialized? #t)))))
        (vector-set! callbacks 1 (lambda (app input target)
          (event app input target)
          (when (eq? (vector-ref input 0) 'pointer)
            (set! large-editor-pointer-count (+ large-editor-pointer-count 1))))))`);
      // Observe a completed production render, not a partially received row.
      await p.type(`(define large-editor-render ui-render!)
        (set! ui-render! (lambda (app)
          (large-editor-render app)
          (let ((editor (vector-ref (ui-model app) 0)))
            (when (vector? editor)
              (console-write-at! 0 24 (string-append
                (number->string (vector-ref editor 21)) "/" (number->string (vector-ref editor 1)) "/"
                (number->string (vector-ref editor 2)) "/" (number->string large-editor-pointer-count) "/"
                (if (vector-ref editor 5) "1" "0") (make-string 64 #\\space)))
              (console-flush))))))`);
      await p.type('(begin (ui-run! large-editor-app) (if #f #f))',false);
      await until(p,()=>owner.text.context?.text===''&&p.rows()[1]?.includes('Text editor:')===true);
      press('F2');await until(p,()=>owner.text.context?.text==='*');
      owner.replaceText(context(),0,1,'large.txt',3);await until(p,()=>owner.text.context?.text==='large.txt');
      press('Enter');
      await until(p,()=>p.rows().some(row=>row.includes(`Loaded: ${source}`))&&p.rows()[24]?.trim()==='1/0/0/0/0');
      chord('End',{ctrlKey:true});
      await until(p,()=>owner.text.context?.text.endsWith('TAIL')===true&&p.rows()[24]?.trim()===`1/${data.length}/4084/0/0`);
      assert.equal(context().text.length,750,'only the bounded context is published');
      const draw=p.text.setConsoleCell.bind(p.text);
      let cells=0;const rows=new Set();
      p.text.setConsoleCell=(x,y,glyph,fg,bg)=>{
        if(owner.selection===2&&x>=2&&x<74&&y>=7&&y<19){cells++;rows.add(y);}
        return draw(x,y,glyph,fg,bg);
      };
      owner.text.commit('!',1);
      await until(p,()=>owner.text.context?.text.endsWith('TAIL!')===true&&p.rows()[24]?.trim()===`2/${data.length+1}/4084/0/0`);
      assert.equal(cells,72,'one edit repairs one line, not the 864-cell viewport');
      assert.deepEqual([...rows],[18]);
      cells=0;rows.clear();owner.text.commit('OVER',3);
      await until(p,()=>p.rows()[24]?.trim()===`2/${data.length+1}/4084/0/1`);
      assert.equal(context().text.endsWith('TAIL!'),true);
      assert.equal(cells,0,'over-limit native input changes no editor cells');
      cells=0;rows.clear();press('ArrowUp');
      await until(p,()=>p.rows()[24]?.trim()===`2/${data.length-7}/4084/0/0`);
      assert.equal(cells,144,'caret movement repairs old/new lines only');
      assert.deepEqual([...rows].sort((a,b)=>a-b),[17,18]);
      cells=0;rows.clear();
      owner.admitDevice({kind:'pointer',x:3*8+4,y:17*12+6,id:1,pointerType:1,action:1,button:0,buttons:0,modifiers:0});
      await until(p,()=>p.rows()[24]?.trim()===`2/${data.length-7}/4084/1/0`);
      assert.equal(cells,0,'no-op pointer movement draws no editor cells');
      press('F3');await until(p,()=>p.rows().some(row=>row.includes(`Saved: ${source}`)));
      press('Escape');await until(p,()=>p.text.inputActive&&owner.selection===0);
      await p.type(`(and (not large-editor-materialized?) (= (string-length (ui-editor-application-text large-editor-app)) ${data.length+1})
        (string-suffix? "TAIL!" (ui-editor-application-text large-editor-app))
        (%editor-bytes=? (vector-ref (editor-file-snapshot "${source}" 262147) 1)
          (editor-document-bytes (ui-editor-application-text large-editor-app) 'lf #f)))`);
      assert.ok(p.rows().includes('#t'),p.rows().join('\n'));
      assert.equal(p.replFailures,0,p.rows().join('\n'));
    } finally {p.close();}
  });
  if (compiled) await check('compiled: console-ui editor document menus preserve BOM/endings, backups and external edits', async () => {
    const p=examplesPrompt(true);
    const press=(/** @type {string} */ key)=>{p.keyboard.key(key);p.keyboard.release(key);};
    const chord=(/** @type {string} */ key,/** @type {Partial<KeyboardEvent>} */ mods)=>{
      p.keyboard.key(key,mods);p.keyboard.release(key,mods);
    };
    const owner=p.text.consoleInput,root='/tmp/ui-editor-documents',source=`${root}/source.txt`;
    const context=()=>{assert.ok(owner.text.context);return /** @type {NonNullable<typeof owner.text.context>} */(owner.text.context);};
    try {
      await p.settle();
      await p.type("(require 'editor-file)");
      await p.type(`(make-directory "${root}")`);
      await p.type(`(%editor-write-bytes "${source}" (editor-document-bytes "original\\nbody" 'crlf #t))`);
      await p.type('(load "/usr/examples/console-ui.lisp")');
      await p.type(`(ui-run! (ui-editor-text-application "${root}"))`,false);
      await until(p,()=>owner.text.context?.text===''&&p.rows()[1]?.includes('Text editor:')===true);
      press('F2');
      await until(p,()=>owner.text.context?.text==='*');
      owner.replaceText(context(),0,1,'source.txt',3);
      await until(p,()=>owner.text.context?.text==='source.txt');
      press('Enter');
      await until(p,()=>owner.text.context?.text==='original\nbody'&&p.rows().some(row=>row.includes('UTF-8+BOM / CRLF')));
      const clear=p.text.clear.bind(p.text);let clears=0;
      p.text.clear=()=>{clears++;return clear();};
      chord('End',{ctrlKey:true});
      await until(p,()=>owner.text.context?.start===13);
      owner.text.commit('!',1);
      await until(p,()=>owner.text.context?.text==='original\nbody!');
      press('F3');
      await until(p,()=>p.rows().some(row=>row.includes(`Saved: ${source}`))&&p.rows().some(row=>row.includes('.wdos-editor-backup-1')));
      assert.ok(!p.rows().some(row=>row.includes('Save text')),'named Save is direct');
      const fd=/** @type {number} */(p.vfs.open(source,14));
      p.vfs.write(fd,new TextEncoder().encode('external\r\nbytes'));p.vfs.close(fd);
      owner.text.commit('?',1);
      await until(p,()=>owner.text.context?.text==='original\nbody!?');
      press('F3');
      await until(p,()=>p.rows().some(row=>row.includes('Save failed')&&row.includes('changed')));
      assert.equal(context().text,'original\nbody!?');
      chord('F3',{shiftKey:true});
      await until(p,()=>owner.text.context?.text==='source.txt'&&p.rows().some(row=>row.includes('Save text')));
      owner.replaceText(context(),0,context().text.length,'recovered.txt',3);
      await until(p,()=>owner.text.context?.text==='recovered.txt');
      press('Enter');
      await until(p,()=>p.rows().some(row=>row.includes(`Saved: ${root}/recovered.txt`))&&owner.text.context?.text==='original\nbody!?');
      press('F10');
      await until(p,()=>p.rows().some(row=>row.includes('New (Ctrl+N)'))&&owner.text.context?.text==='');
      press('Enter'); // File / New, with a clean saved document
      await until(p,()=>owner.text.context?.text===''&&p.rows().some(row=>row.includes('New document.')));
      owner.text.commit('xyz',3);
      await until(p,()=>owner.text.context?.text==='xyz');
      press('F10');
      await until(p,()=>p.rows().some(row=>row.includes('New (Ctrl+N)'))&&owner.text.context?.text==='');
      press('ArrowRight');
      await until(p,()=>p.rows().some(row=>row.includes('Select All (Ctrl+A)')));
      press('Home');press('ArrowDown');press('ArrowDown');press('Enter'); // Undo, Paste, Select All
      await until(p,()=>owner.text.context?.start===0&&owner.text.context?.end===3&&owner.text.context.text==='xyz');
      assert.equal(clears,0,'document/menu/IO transitions never clear the console');
      press('Escape');
      await until(p,()=>p.rows().some(row=>row.includes('Discard unsaved edits?')));
      press('Enter'); // default Cancel
      await until(p,()=>owner.text.context?.text==='xyz'&&p.rows().some(row=>row.includes('unsaved text retained')));
      press('Escape');
      await until(p,()=>p.rows().some(row=>row.includes('Discard unsaved edits?')));
      press('Tab');press('Enter'); // explicitly discard and quit
      await until(p,()=>p.text.inputActive&&owner.selection===0);
      await p.type(`(and (%editor-bytes=? (vector-ref (editor-file-snapshot "${source}") 1) (editor-document-bytes "external\\nbytes" 'crlf #f)) (%editor-bytes=? (vector-ref (editor-file-snapshot "${root}/recovered.txt") 1) (editor-document-bytes "original\\nbody!?" 'crlf #t)) (%editor-bytes=? (vector-ref (editor-file-snapshot "${root}/.wdos-editor-backup-1/original") 1) (editor-document-bytes "original\\nbody" 'crlf #t)))`);
      assert.ok(p.rows().includes('#t'),p.rows().join('\n'));
      assert.equal(p.replFailures,0,p.rows().join('\n'));
    } finally {p.close();}
  });
  if (compiled) await check('compiled: console-ui editor selection, grouped undo and saved checkpoint use one owner', async () => {
    const p = examplesPrompt(true);
    const press = (/** @type {string} */ key) => { p.keyboard.key(key); p.keyboard.release(key); };
    const chord = (/** @type {string} */ key, /** @type {Partial<KeyboardEvent>} */ mods) => {
      p.keyboard.key(key, mods); p.keyboard.release(key, mods);
    };
    const root = '/tmp/ui-editor-history';
    try {
      await p.settle();
      await p.type(`(make-directory "${root}")`);
      await p.type('(load "/usr/examples/console-ui.lisp")');
      await p.type(`(ui-run! (ui-editor-application "${root}"))`, false);
      await until(p, () => p.rows().some(row => row.includes('Text editor: untitled')) && p.text.consoleInput.selection === 2);
      for (const c of 'abc') press(c);
      await until(p, () => p.rows()[7]?.trim().startsWith('abc') === true);
      chord('z', {ctrlKey:true});
      await until(p, () => p.rows()[7]?.slice(2,74).trim() === '_');
      chord('y', {ctrlKey:true});
      await until(p, () => p.rows()[7]?.trim().startsWith('abc') === true);
      chord('ArrowLeft', {shiftKey:true}); chord('ArrowLeft', {shiftKey:true});
      await until(p, () => p.text.getCellColor(4, 7).bg?.r === 65);
      press('x');
      await until(p, () => p.rows()[7]?.trim().startsWith('ax') === true);
      chord('z', {ctrlKey:true});
      await until(p, () => p.rows()[7]?.trim().startsWith('abc') === true);
      press('F3');
      await until(p, () => p.rows().some(row => row.includes('untitled.txt')));
      press('Enter');
      await until(p, () => p.rows().some(row => row.includes(`Saved: ${root}/untitled.txt`)));
      chord('z', {ctrlKey:true});
      await until(p, () => p.rows()[7]?.slice(2,74).trim() === '_' && p.rows()[1]?.endsWith(' *') === true);
      chord('y', {ctrlKey:true});
      await until(p, () => p.rows()[7]?.trim().startsWith('abc') === true && !p.rows()[1]?.endsWith(' *'));
      const pointer = (/** @type {number} */ action, /** @type {number} */ x) =>
        p.text.consoleInput.admitDevice({kind:'pointer', x:x * 8 + 4, y:7 * 12 + 6,
          id:1, pointerType:1, action, button:action === 1 ? 0 : 1, buttons:action === 3 ? 0 : 1, modifiers:0});
      pointer(2, 2); pointer(1, 4); pointer(3, 4);
      await until(p, () => p.text.getCellColor(2, 7).bg?.r === 65);
      press('Delete');
      await until(p, () => p.rows()[7]?.trim().startsWith('c') === true);
      chord('z', {ctrlKey:true});
      await until(p, () => p.rows()[7]?.trim().startsWith('abc') === true);
      chord('Tab', {ctrlKey:true});
      press('Enter');
      await until(p, () => p.rows().some(row => row.includes('Open text')));
      press('Escape');
      await until(p, () => p.rows().some(row => row.includes('Open cancelled')));
      press('Escape');
      await until(p, () => p.text.inputActive && p.text.consoleInput.selection === 0);
      await p.type(`(call-with-input-file "${root}/untitled.txt" read-line)`);
      assert.ok(p.rows().includes('"abc"'), p.rows().join('\n'));
      assert.equal(p.replFailures, 0, p.rows().join('\n'));
    } finally { p.close(); }
  });
  if (compiled) await check('compiled: console-ui native text editor keeps modal typing, Unicode and injected clipboard on one owner', async () => {
    let shared='',reads=0,writes=0;
    const backend={available:true,read:async()=>{reads++;return shared;},
      write:async(/** @type {string} */ text)=>{writes++;shared=text;}};
    const p = examplesPrompt(true, undefined, backend);
    const press = (/** @type {string} */ key) => { p.keyboard.key(key); p.keyboard.release(key); };
    const chord = (/** @type {string} */ key, /** @type {Partial<KeyboardEvent>} */ mods) => {
      p.keyboard.key(key, mods);p.keyboard.release(key, mods);
    };
    const owner=p.text.consoleInput;
    const context=()=>{assert.ok(owner.text.context);return /** @type {NonNullable<typeof owner.text.context>} */(owner.text.context);};
    const commit=(/** @type {string} */ text, source=1)=>owner.text.commit(text,source);
    const root='/tmp/ui-editor-native-text';
    let stage='startup';
    try {
      await p.settle();
      await p.type(`(make-directory "${root}")`);
      await p.type('(load "/usr/examples/console-ui.lisp")');
      await p.type(`(ui-run! (ui-editor-text-application "${root}"))`, false);
      await until(p,()=>owner.selection===2&&owner.text.context?.text===''&&p.rows()[1]?.includes('Text editor:')===true);
      assert.ok(owner.mask&32);
      assert.equal(owner.mask&128,0,'history is key-owned, not native-proxy undo');
      assert.deepEqual(owner.text.caret,{x:2*(owner.cell?.width??0),y:7*(owner.cell?.height??0),height:owner.cell?.height});
      for(const c of 'abc') {
        const revision=context().revision;
        press(c); commit(c);
        await until(p,()=>owner.text.context!==null&&owner.text.context.revision>revision);
      }
      stage='newline and undo';
      assert.equal(context().text,'abc');
      press('Enter');commit('\n');
      await until(p,()=>owner.text.context?.text==='abc\n');
      chord('z',{ctrlKey:true});
      owner.edit(owner.textOrdinal(),9);
      await until(p,()=>owner.text.context?.text==='abc');
      assert.equal(context().text,'abc','native key did not also undo the typing group');
      chord('a',{ctrlKey:true});
      await until(p,()=>owner.text.context?.start===0&&owner.text.context?.end===3);
      const composition=owner.textOrdinal();
      owner.preview(composition,1,'draft');
      await until(p,()=>p.rows().some(row=>row.includes('Composing text')));
      assert.equal(context().text,'abc');
      commit('🙂\nB',2);
      await until(p,()=>owner.text.context?.text==='🙂\nB');
      stage='select composition result';
      chord('a',{ctrlKey:true});
      await until(p,()=>owner.text.context?.start===0&&owner.text.context?.end===3);
      chord('c',{ctrlKey:true});
      stage='copy';
      await until(p,()=>writes===1);
      assert.equal(shared,'🙂\nB');
      assert.equal(p.replFailures,0,'ordinary Ctrl+C copied without opening the debugger');
      chord('x',{ctrlKey:true});
      stage='cut';
      await until(p,()=>writes===2&&owner.text.context?.text==='');
      press('F6');
      stage='paste';
      await until(p,()=>reads===1&&owner.text.context?.text==='🙂\nB');
      chord('v',{ctrlKey:true});commit('NATIVE',3);
      await until(p,()=>owner.text.context?.text==='🙂\nBNATIVE');
      assert.equal(reads,1,'native paste never separately reads OS clipboard');
      press('F3');
      stage='save dialog';
      await until(p,()=>p.rows().some(row=>row.includes('Save text'))&&owner.text.context?.text==='untitled.txt');
      press('Home');
      await until(p,()=>owner.text.context?.start===0);
      const field=context();
      owner.replaceText(field,0,field.text.length,'native.txt',3);
      await until(p,()=>owner.text.context?.text==='native.txt');
      press('Enter');
      await until(p,()=>p.rows().some(row=>row.includes(`Saved: ${root}/native.txt`))&&owner.text.context?.text==='🙂\nBNATIVE');
      press('F2');
      await until(p,()=>p.rows().some(row=>row.includes('Open text'))&&owner.text.context?.text==='*');
      const old=context();
      owner.replaceText(old,0,1,'native.txt',3);
      await until(p,()=>owner.text.context?.text==='native.txt');
      press('Enter');
      await until(p,()=>p.rows().some(row=>row.includes(`Loaded: ${root}/native.txt`))&&owner.text.context?.text==='🙂\nBNATIVE');
      owner.replaceText(old,0,1,'STALE',3);
      await until(p,()=>p.rows().some(row=>row.includes('Stale/incomplete')));
      assert.equal(context().text,'🙂\nBNATIVE');
      owner.commitText('UNVERSIONED',3);
      press('F2');
      await until(p,()=>owner.text.context?.text==='*');
      const current=context();
      owner.replaceText(current,0,1,'bad\nname',3);
      await until(p,()=>p.rows().some(row=>row.includes('Native text refused')));
      assert.equal(context().text,'*','multiline paste did not corrupt filename');
      press('Escape');
      await until(p,()=>owner.text.context?.text==='🙂\nBNATIVE'&&p.rows().some(row=>row.includes('Open cancelled')));
      press('Escape');
      await until(p,()=>p.text.inputActive&&owner.selection===0);
      assert.equal(owner.text.context,null);
      assert.equal(owner.text.proxy,null);
      await p.type(`(equal? (call-with-input-file "${root}/native.txt" (lambda (in) (read-string 256 in))) (string-append (string (integer->char 128578)) "\\nBNATIVE"))`);
      assert.ok(p.rows().includes('#t'),p.rows().join('\n'));
      assert.equal(p.replFailures,0,p.rows().join('\n'));
    } catch(error) {
      throw new Error(`${stage}: context=${JSON.stringify(owner.text.context,(_key,value)=>typeof value==='bigint'?String(value):value)} reads=${reads} writes=${writes}\n${String(error)}`);
    } finally {p.close();}
  });
  if (compiled) await check('compiled: console-ui native text editor continue/abort restores input/proxy and retains document data', async () => {
    const p=examplesPrompt(true);
    try {
      await p.settle();
      await p.type('(load "/usr/examples/console-ui.lisp")');
      await p.type('(define native-editor-app (ui-editor-text-application "/tmp"))');
      await p.type('(ui-run! native-editor-app)',false);
      await until(p,()=>p.text.consoleInput.text.context?.text==='');
      p.text.consoleInput.text.commit('kept',3);
      await until(p,()=>p.text.consoleInput.text.context?.text==='kept');
      assert.equal(p.machine.interrupt(),true);
      await until(p,()=>p.text.inputActive&&p.text.consoleInput.selection===0);
      await p.type('continue',false);
      await until(p,()=>p.text.consoleInput.selection===2&&p.text.consoleInput.text.context?.text==='kept');
      p.text.consoleInput.text.commit('X',3);
      await until(p,()=>p.text.consoleInput.text.context?.text==='keptX');
      assert.equal(p.machine.interrupt(),true);
      await until(p,()=>p.text.inputActive&&p.text.consoleInput.selection===0);
      await p.type('abort');
      await until(p,()=>p.text.inputActive&&p.text.consoleInput.selection===0);
      assert.equal(p.text.consoleInput.text.context,null);
      assert.equal(p.text.consoleInput.text.proxy,null);
      assert.equal(p.text.consoleScreenActive,false);
      await p.type('(and (equal? (vector-ref (ui-model native-editor-app) 0) "keptX") (not (ui-current-application)) (not (vector-ref (vector-ref native-editor-app 18) 9)) (not (vector-ref (vector-ref native-editor-app 18) 4)))');
      assert.ok(p.rows().includes('#t'),p.rows().join('\n'));
    } finally {p.close();}
  });
  if (compiled) await check('compiled: console-ui EDIT mnemonics activate Help, preserve prompt text and return through the same modal', async () => {
    const p = examplesPrompt(true);
    const press = (/** @type {string} */ key) => { p.keyboard.key(key); p.keyboard.release(key); };
    try {
      await p.settle();
      await p.type('(run-file "/usr/examples/console-ui.lisp")', false);
      await until(p, () => p.rows()[11]?.includes('[Help]') === true, 'cold-start');
      assert.deepEqual(p.text.getCellColor(37, 11).fg, { r: 170, g: 0, b: 0, a: 255 });
      p.keyboard.key('h');
      await until(p, () => p.rows()[11]?.includes(focusedButton('Help')) === true &&
        p.text.getCellColor(36, 11).bg?.r === 255);
      assert.ok(!p.rows().some(row => row.includes('Use Tab, mouse')));
      p.keyboard.release('h');
      await until(p, () => p.rows().some(row => row.includes('Use Tab, mouse')));
      press('Escape');
      await until(p, () => p.rows().some(row => row.includes('Result: #t')));
      press('q');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      await p.type('(load "/usr/examples/console-ui.lisp")');
      await p.type('(ui-run! (ui-dialogs-application))', false);
      await until(p, () => p.rows().some(row => row.includes('Choose Alert')));
      press('Tab'); press('Tab'); press('Tab'); press('Enter');
      await until(p, () => p.rows().some(row => row.includes('Enter a name')));
      press('h'); // Plain H belongs to the text field, not Help.
      await until(p, () => p.rows().some(row => row.includes('wdosh')));
      p.keyboard.key('h', { altKey: true }); p.keyboard.release('h', { altKey: true });
      await until(p, () => p.rows().some(row => row.includes('Enter/Space: choose')) &&
        p.rows().some(row => row.includes(focusedButton('Back'))));
      assert.ok(!p.rows().some(row => row.includes('Result:')), 'Help must not complete the prompt');
      press('Escape');
      await until(p, () => p.rows().some(row => row.includes('wdosh')) &&
        !p.rows().some(row => row.includes('Enter/Space: choose')));
      p.keyboard.key('o', { altKey: true }); p.keyboard.release('o', { altKey: true });
      await until(p, () => p.rows().some(row => row.includes('Result: "wdosh"')));
      press('q');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      assert.equal(p.replFailures, 0, p.rows().join('\n'));
    } finally { p.close(); }
  });
  if (compiled) await check('compiled: console-ui EDIT-style dialogs use gray panels, centered titles, white buttons and owned half-cell shadows', async () => {
    const p = examplesPrompt(true);
    const press = (/** @type {string} */ key) => { p.keyboard.key(key); p.keyboard.release(key); };
    try {
      await p.settle();
      await p.type('(load "/usr/examples/console-ui.lisp")');
      await p.type('(ui-run! (ui-dialogs-application))', false);
      await until(p, () => p.rows().some(row => row.includes('Choose Alert')));
      const clear = p.text.clear.bind(p.text);
      let clears = 0;
      p.text.clear = () => { clears++; return clear(); };
      press('Tab'); press('Enter');
      const left = Math.floor((p.text.cols - 64) / 2);
      const top = Math.floor((p.text.rows - 8) / 2);
      await until(p, () => p.rows()[top]?.includes('Alert') === true &&
        p.rows()[top + 5]?.includes(focusedButton('OK')) === true &&
        p.text.cell(left + 63, top + 7).charCodeAt(0) === 223);
      assert.equal(p.text.cell(left, top), ' ', 'flat window has no border corner');
      assert.equal(p.text.cell(left + 63, top).charCodeAt(0), 220);
      assert.deepEqual(p.text.getCellColor(left, top).bg, { r: 255, g: 255, b: 255, a: 255 });
      assert.deepEqual(p.text.getCellColor(left, top + 1).bg, { r: 170, g: 170, b: 170, a: 255 });
      assert.deepEqual(p.text.getCellColor(left + 29, top).fg, { r: 0, g: 0, b: 0, a: 255 });
      assert.deepEqual(p.text.getCellColor(left + 2, top + 5).bg, { r: 255, g: 255, b: 255, a: 255 });
      assert.deepEqual(p.text.getCellColor(left + 53, top + 5).fg, { r: 170, g: 0, b: 0, a: 255 });
      assert.deepEqual(p.text.getCellColor(left + 63, top).bg, { r: 20, g: 28, b: 40, a: 255 });
      press('Escape');
      await until(p, () => p.rows().some(row => row.includes('Result: #t')));
      press('Tab'); press('Tab'); press('Enter'); // Prompt
      const promptTop = Math.floor((p.text.rows - 10) / 2);
      await until(p, () => p.rows()[promptTop]?.includes('Prompt') === true &&
        p.rows().some(row => row.includes('Enter a name')));
      await until(p, () => p.text.cell(left + 2, promptTop + 5) === 'w');
      assert.deepEqual(p.text.getCellColor(left + 2, promptTop + 5).bg, { r: 153, g: 153, b: 153, a: 255 });
      press('Escape');
      await until(p, () => p.rows().some(row => row.includes('Result: #f')));
      assert.equal(clears, 0, 'EDIT-style chrome must retain no-flash modal restoration');
      press('q');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      assert.equal(p.replFailures, 0, p.rows().join('\n'));
    } finally { p.close(); }
  });
  if (compiled) await check('compiled: console-ui checkbox dialog returns multiple values, empty acceptance or cancellation', async () => {
    const p = examplesPrompt(true);
    const press = (/** @type {string} */ key) => { p.keyboard.key(key); p.keyboard.release(key); };
    const pointer = (/** @type {number} */ action) =>
      p.text.consoleInput.admitDevice({ kind: 'pointer', x: 20 * 8 + 4, y: 11 * 12 + 6,
        id: 1, pointerType: 1, action, button: 1, buttons: action === 2 ? 1 : 0, modifiers: 0 });
    try {
      await p.settle();
      await p.type('(run-file "/usr/examples/console-ui.lisp")', false);
      await until(p, () => p.rows()[11]?.includes('[Checks]') === true, 'cold-start');
      const clear = p.text.clear.bind(p.text);
      let clears = 0;
      p.text.clear = () => { clears++; return clear(); };
      pointer(2); pointer(3);
      await until(p, () => p.rows().some(row => row.includes('[ ] Bold')));
      press(' ');
      await until(p, () => p.rows().some(row => row.includes('[x] Bold')));
      press('ArrowDown'); press(' ');
      await until(p, () => p.rows().some(row => row.includes('[x] Italic')));
      press('Tab'); press('Enter');
      await until(p, () => p.rows().some(row => row.includes('Result: (bold italic)')));
      assert.ok(p.rows().some(row => row.includes('Counter: 0')));
      press('Enter');
      await until(p, () => p.rows().some(row => row.includes('[ ] Bold')));
      press('Tab'); press('Enter');
      await until(p, () => p.rows().some(row => row.includes('Result: ()')));
      press('Enter');
      await until(p, () => p.rows().some(row => row.includes('[ ] Bold')));
      press('Escape');
      await until(p, () => p.rows().some(row => row.includes('Result: #f')));
      assert.equal(clears, 0, 'checkbox dialog closes must preserve no-flash restoration');
      press('q');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      assert.equal(p.replFailures, 0, p.rows().join('\n'));
    } finally { p.close(); }
  });
  if (compiled) await check('compiled: console-ui reusable checkbox group toggles independently in a non-modal view', async () => {
    const p = examplesPrompt(true);
    const press = (/** @type {string} */ key) => { p.keyboard.key(key); p.keyboard.release(key); };
    try {
      await p.settle();
      await p.type('(load "/usr/examples/console-ui.lisp")');
      await p.type('(ui-run! (ui-checkbox-application))', false);
      await until(p, () => p.rows().some(row => row.includes('Checked: ()')) && p.rows()[10]?.includes('[Quit]') === true);
      press('Tab'); press(' ');
      await until(p, () => p.rows().some(row => row.includes('Checked: (bold)')));
      press('ArrowDown'); press(' ');
      await until(p, () => p.rows().some(row => row.includes('Checked: (bold italic)')));
      press('Tab'); press('Enter');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      assert.ok(p.rows().some(row => row.includes('(bold italic)')), p.rows().join('\n'));
      assert.equal(p.replFailures, 0, p.rows().join('\n'));
    } finally { p.close(); }
  });
  if (compiled) await check('compiled: console-ui choice dialog returns an enumeration value or null without resetting the counter', async () => {
    const p = examplesPrompt(true);
    const press = (/** @type {string} */ key) => { p.keyboard.key(key); p.keyboard.release(key); };
    const pointer = (/** @type {number} */ action, /** @type {number} */ column,
      /** @type {number} */ row, /** @type {number} */ buttons) =>
      p.text.consoleInput.admitDevice({ kind: 'pointer', x: column * 8 + 4, y: row * 12 + 6,
        id: 1, pointerType: 1, action, button: 1, buttons, modifiers: 0 });
    try {
      await p.settle();
      await p.type('(run-file "/usr/examples/console-ui.lisp")', false);
      await until(p, () => p.rows()[8]?.includes('[Choices]') === true, 'cold-start');
      pointer(2, 46, 8, 1); pointer(3, 46, 8, 0);
      await until(p, () => p.rows().some(row => row.includes('( ) Green')));
      press('ArrowDown');
      await until(p, () => p.rows().some(row => row.includes('(*) Green')));
      press('Tab'); press('Enter');
      await until(p, () => p.rows().some(row => row.includes('Result: green')));
      assert.ok(p.rows().some(row => row.includes('Counter: 0')));
      press('Enter');
      await until(p, () => p.rows().some(row => row.includes('( ) Green')));
      press('Tab'); press('Enter');
      await until(p, () => p.rows().some(row => row.includes('Result: #f')));
      press('q');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      assert.equal(p.replFailures, 0, p.rows().join('\n'));
    } finally { p.close(); }
  });
  if (compiled) await check('compiled: console-ui reusable radio and textbox share a non-modal form and one focus loop', async () => {
    const p = examplesPrompt(true);
    const press = (/** @type {string} */ key) => { p.keyboard.key(key); p.keyboard.release(key); };
    try {
      await p.settle();
      await p.type('(load "/usr/examples/console-ui.lisp")');
      await p.type('(ui-run! (ui-controls-application))', false);
      await until(p, () => p.rows()[9]?.includes('wdos') === true && p.rows()[12]?.includes('[Quit]') === true);
      press('Tab'); press('ArrowDown');
      await until(p, () => p.rows().some(row => row.includes('Selection: medium')));
      press('Tab'); press('Home'); press('q');
      await until(p, () => p.rows()[9]?.includes('qwdos') === true);
      assert.equal(p.text.consoleInput.selection, 2, 'q is ordinary text in the textbox');
      press('Tab'); press('Enter');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      assert.ok(p.rows().some(row => row.includes('#(medium "qwdos")')), p.rows().join('\n'));
      assert.equal(p.replFailures, 0, p.rows().join('\n'));
    } finally { p.close(); }
  });
  if (compiled) await check('compiled: console-ui standard dialogs use raised OK/Cancel with hold, release and drag cancellation', async () => {
    const p = examplesPrompt(true);
    const press = (/** @type {string} */ key) => { p.keyboard.key(key); p.keyboard.release(key); };
    const pointer = (/** @type {number} */ action, /** @type {number} */ column,
      /** @type {number} */ row, /** @type {number} */ buttons) =>
      p.text.consoleInput.admitDevice({ kind: 'pointer', x: column * 8 + 4, y: row * 12 + 6,
        id: 1, pointerType: 1, action, button: action === 1 ? 0 : 1, buttons, modifiers: 0 });
    try {
      await p.settle();
      await p.type('(load "/usr/examples/console-ui.lisp")');
      await p.type('(ui-run! (ui-dialogs-application))', false);
      await until(p, () => p.text.consoleInput.selection === 2 && p.rows().some(row => row.includes('Choose Alert')));
      press('Tab'); press('Enter');
      const top = Math.floor((p.text.rows - 8) / 2);
      const left = Math.floor((p.text.cols - 64) / 2);
      await until(p, () => p.rows()[top + 5]?.includes(focusedButton('OK')) === true);
      const okX = left + 2;
      await until(p, () => p.text.cell(okX + 1, top + 6).charCodeAt(0) === 223);
      p.keyboard.key('Enter');
      await until(p, () => p.rows()[top + 5]?.includes(focusedButton('OK')) === true &&
        p.text.getCellColor(okX + 2, top + 5).bg?.r === 0);
      assert.ok(!p.rows()[top + 6]?.includes('OK'), 'pressed OK must not move into its shadow row');
      assert.equal(p.text.cell(okX + 1, top + 6).charCodeAt(0), 223, 'pressed shadow stays unchanged');
      assert.ok(p.rows().some(row => row.includes('An informational message.')));
      p.keyboard.release('Enter');
      await until(p, () => p.rows().some(row => row.includes('Result: #t')));
      press('Tab'); press('Enter');
      await until(p, () => p.rows()[top + 5]?.includes('[Cancel]') === true);
      const cancelX = left + 26;
      pointer(2, cancelX + 2, top + 5, 1);
      await until(p, () => p.rows()[top + 5]?.includes(focusedButton('Cancel')) === true &&
        p.text.getCellColor(cancelX + 2, top + 5).bg?.r === 0);
      pointer(1, 0, 0, 1);
      await until(p, () => p.rows()[top + 5]?.includes(focusedButton('Cancel')) === true &&
        p.text.getCellColor(cancelX + 2, top + 5).bg?.r === 255);
      pointer(3, 0, 0, 0);
      pointer(2, cancelX + 2, top + 6, 1); pointer(3, cancelX + 2, top + 6, 0);
      pointer(2, cancelX + 2, top + 5, 1);
      await until(p, () => p.rows()[top + 5]?.includes(focusedButton('Cancel')) === true &&
        p.text.getCellColor(cancelX + 2, top + 5).bg?.r === 0);
      assert.ok(p.rows().some(row => row.includes('Continue with this action?')));
      pointer(3, cancelX + 2, top + 5, 0);
      await until(p, () => p.rows().some(row => row.includes('Result: #f')));
      press('q');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      assert.equal(p.replFailures, 0, p.rows().join('\n'));
    } finally { p.close(); }
  });
  if (compiled) await check('compiled: console-ui raised buttons hold, release, cancel drag-out and open dialogs from the counter', async () => {
    const p = examplesPrompt(true);
    const pointer = (/** @type {number} */ action, /** @type {number} */ column,
      /** @type {number} */ row, /** @type {number} */ buttons) =>
      p.text.consoleInput.admitDevice({ kind: 'pointer', x: column * 8 + 4, y: row * 12 + 6,
        id: 1, pointerType: 1, action, button: action === 1 ? 0 : 1, buttons, modifiers: 0 });
    try {
      await p.settle();
      await p.type('(run-file "/usr/examples/console-ui.lisp")', false);
      await until(p, () => p.text.consoleInput.selection === 2 && p.rows().some(row => row.includes('Counter: 0')), 'cold-start');
      await until(p, () => p.rows()[8]?.includes('[Alert]') === true &&
        p.rows()[8]?.includes('[Confirm]') === true && p.rows()[8]?.includes('[Prompt]') === true);
      assert.ok(p.rows()[8]?.includes('[Alert]') && p.rows()[8]?.includes('[Confirm]') && p.rows()[8]?.includes('[Prompt]'));
      p.keyboard.key('Tab'); p.keyboard.release('Tab');
      await until(p, () => p.rows()[3]?.includes(focusedButton('Increment')) === true);
      await until(p, () => p.text.cell(3, 4).charCodeAt(0) === 223);
      p.keyboard.key('Enter');
      await until(p, () => p.rows()[3]?.includes(focusedButton('Increment')) === true &&
        p.text.getCellColor(3, 3).bg?.r === 255);
      assert.ok(!p.rows()[4]?.includes('Increment'), 'press must not move the face down');
      assert.equal(p.text.cell(3, 4).charCodeAt(0), 223, 'shadow remains shallow while pressed');
      assert.ok(p.rows().some(row => row.includes('Counter: 0')));
      p.keyboard.release('Enter');
      await until(p, () => p.rows()[3]?.includes(focusedButton('Increment')) === true &&
        !p.rows()[4]?.includes('Increment') && p.text.getCellColor(3, 3).bg?.r === 45 &&
        p.rows().some(row => row.includes('Counter: 1')));
      assert.ok(!p.rows()[4]?.includes('Increment'));
      pointer(2, 3, 3, 1);
      await until(p, () => p.rows()[3]?.includes(focusedButton('Increment')) === true &&
        p.text.getCellColor(3, 3).bg?.r === 255);
      pointer(1, 100, 100, 1);
      await until(p, () => p.rows()[3]?.includes(focusedButton('Increment')) === true &&
        !p.rows()[4]?.includes('Increment') && p.text.getCellColor(3, 3).bg?.r === 45);
      pointer(3, 100, 100, 0);
      await until(p, () => p.text.consoleInput.general.length === 0);
      assert.ok(p.rows().some(row => row.includes('Counter: 1')), 'drag-out release must not activate');
      pointer(2, 3, 3, 1); pointer(3, 3, 3, 0);
      await until(p, () => p.rows().some(row => row.includes('Counter: 2')));
      pointer(2, 3, 11, 1); pointer(3, 3, 11, 0);
      await until(p, () => p.text.consoleInput.general.length === 0);
      assert.ok(p.rows().some(row => row.includes('Counter: 2')));
      pointer(2, 3, 8, 1); pointer(3, 3, 8, 0);
      await until(p, () => p.rows().some(row => row.includes('An informational message.')));
      p.keyboard.key('Escape'); p.keyboard.release('Escape');
      await until(p, () => p.rows().some(row => row.includes('Result: #t')));
      assert.ok(p.rows().some(row => row.includes('Counter: 2')));
      p.keyboard.key('q'); p.keyboard.release('q');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      assert.equal(p.replFailures, 0, p.rows().join('\n'));
    } finally { p.close(); }
  });
  await check(`${evaluator}: console-ui demo owns one loop, changes focus/model and restores its screen`, async () => {
    const p = examplesPrompt(compiled);
    try {
      await p.settle();
      // The reference VM has a deliberately finite datum journal. Exercise
      // the complete counter on a normal80x24 console, not this harness's
      // default200x200 stress surface; never increase its replay budget.
      if (!compiled) p.manager.layout(pageOf(640, 288));
      await p.type('(load "/usr/examples/console-ui.lisp")');
      await p.type('(console-write-at! 0 1 "BEFORE UI")');
      await p.type('(run-file "/usr/examples/console-ui.lisp")', false);
      await until(p, () => p.text.consoleInput.selection === 2 && p.rows().some(row => row.includes('Counter: 0')));
      p.keyboard.key('Tab'); p.keyboard.release('Tab');
      p.keyboard.key('Enter'); p.keyboard.release('Enter');
      await until(p, () => p.rows().some(row => row.includes('Counter: 1')));
      p.keyboard.key('q'); p.keyboard.release('q');
      await until(p, () => p.text.consoleInput.selection === 0 && p.text.inputActive);
      assert.ok(p.rows().some(row => row.includes('BEFORE UI')), p.rows().join('\n'));
      assert.ok(!p.rows().some(row => row.includes('Counter:') || row.includes('error:')), p.rows().join('\n'));
    } finally { p.close(); }
  });
  await check(`${evaluator}: G5 example harness waits for real line ownership at a custom prompt`,async()=>{
    const p=examplesPrompt(compiled);
    try {
      await p.settle();
      assert.ok(p.text.inputActive,'startup marker alone is not readiness');
      await p.type('(set-prompt! (list (prompt-segment "test")) "! ")');
      assert.ok(p.text.inputActive,'custom marker still has a real reader');
      await p.type('42');
      assert.ok(p.rows().includes('42'),p.rows().join('\n'));
      assert.ok(p.text.inputActive);
    } finally {p.close();}
  });
  await check(`${evaluator}: G5 finite native inspector quiet load, one scalar replacement and scoped cleanup`,async()=>{
    const p=examplesPrompt(compiled);
    try {
      await p.settle();
      await p.type('(load "/usr/examples/input-native-acceptance.lisp")');
      await p.type('(require "/usr/examples/input-native-acceptance.lisp")');
      assert.equal(p.text.consoleInput.selection,0);
      await p.type('(demo-native-input #f 0 0)');
      assert.ok(p.rows().includes('(completed 0)'),p.rows().join('\n'));
      await p.type('(run-file "/usr/examples/input-native-acceptance.lisp")',false);
      const owner=p.text.consoleInput;
      await until(p,()=>owner.text.context!==null && owner.pending!==null);
      assert.equal(owner.mask,511);
      const context=owner.text.context; assert.ok(context);
      owner.preview(1n,2,'DRAFT NEVER INSERTED');
      owner.admitDevice({kind:'wheel',x:8.5,y:12.5,dx:1,dy:-2,unit:3,modifiers:0});
      owner.admitDevice({kind:'pointer',x:8.5,y:12.5,id:1,pointerType:1,action:2,button:3,buttons:4,modifiers:0});
      owner.replaceText(context,1,4,'X😀e\u0301\r\n',3);
      await until(p,()=>owner.selection===0 && p.text.inputActive);
      assert.ok(p.rows().some(row=>row.includes('(88 128512 101 769 13 10)')),p.rows().join('\n'));
      assert.ok(p.rows().includes('(completed 1)'),p.rows().join('\n'));
      assert.equal(owner.text.context,null);
      assert.equal(owner.text.proxy,null);
      assert.equal(owner.pointer.capture,null);
      assert.equal(owner.pointer.buttons,0);
      assert.ok(!p.rows().some(row=>row.includes('error:')),p.rows().join('\n'));
    } finally {p.close();}
  });
  await check(`${evaluator}: G5 finite native inspector resets interrupted assembly and ends unattended`,async()=>{
    const p=examplesPrompt(compiled);
    try {
      await p.settle();
      await p.type('(load "/usr/examples/input-native-acceptance.lisp")');
      await p.type('(begin (load "/usr/examples/input-native-acceptance.lisp") (write (demo-native-input #f 120 250)) (newline))',false);
      const owner=p.text.consoleInput;
      await until(p,()=>owner.selection===2 && owner.pending!==null);
      owner.commitText('😀'.repeat(1600),3); owner.recover(1);
      await until(p,()=>owner.general.length===0 && owner.pending!==null);
      owner.commitText('λ😀',1);
      await until(p,()=>owner.general.length===0 && owner.pending!==null);
      p.keyboard.key('Escape');p.keyboard.release('Escape');
      await until(p,()=>owner.selection===0 && p.text.inputActive);
      assert.ok(p.rows().some(row=>row.includes('(955 128512)')),p.rows().join('\n'));
      assert.ok(p.rows().includes('(completed 1)'),p.rows().join('\n'));
      await p.type('(demo-native-input #f 2 1)');
      assert.equal(owner.selection,0);
      assert.equal(owner.pending,null);
      assert.ok(!p.rows().some(row=>row.includes('error:')),p.rows().join('\n'));
    } finally {p.close();}
  });
  await check(`${evaluator}: G5 secondary-click example quiet load, exact secondary edges, recovery and finite exit`,async()=>{
    const p=examplesPrompt(compiled);
    try {
      await p.settle();
      await p.type('(load "/usr/examples/input-secondary-click.lisp")');
      await p.type('(require "/usr/examples/input-secondary-click.lisp")');
      await p.type('(demo-secondary-click 0 0)');
      assert.ok(p.rows().includes('(0 ())'),p.rows().join('\n'));
      await p.type('(run-file "/usr/examples/input-secondary-click.lisp")',false);
      const owner=p.text.consoleInput;
      await until(p,()=>owner.selection===2 && owner.pending!==null);
      for(const [action,buttons] of [[2,4],[3,0]])
        owner.admitDevice({kind:'pointer',x:8.5,y:12.5,id:1,pointerType:1,
          action,button:3,buttons,modifiers:0});
      await until(p,()=>owner.general.length===0 && owner.pending!==null);
      owner.recover(2);
      p.keyboard.key('Escape');p.keyboard.release('Escape');
      await until(p,()=>owner.selection===0 && p.text.inputActive);
      assert.ok(p.rows().includes('(2 ())'),p.rows().join('\n'));
      assert.equal(p.text.cell(1,1),'U');
      assert.equal(owner.pointer.buttons,0);
      assert.ok(!p.rows().some(row=>row.includes('error:')),p.rows().join('\n'));
      await p.type('(run-file "/usr/examples/input-secondary-click.lisp")');
      assert.equal(owner.selection,0);
    } finally {p.close();}
  });
  for (const [name, expected] of [
    ['console-drawing', '(9 #t #t #f)'],
    ['finite-frames', '(frames 5 css (1600 2400) cells (200 200) elapsed-ms '],
    ['program-text', '(219 #f (200 200))'],
    ['prompt-settings', '(4 "$ " #t)'],
    ['binary-octets', '(0 0 128 255 #t)'],
  ]) {
    await check(`${evaluator}: guarded ${name} runs finite source and restores owned state`, async () => {
      const p = examplesPrompt(compiled);
      try {
        await p.settle();
        await p.type("(define example-style (console-colors)) (define example-tab (console-tab-width))");
        await p.type(`(load "/usr/examples/${name}.lisp")`);
        assert.ok(!p.rows().some(row => row.startsWith(expected ?? 'impossible')), 'load does not start the guard');
        await p.type(`(run-file "/usr/examples/${name}.lisp")`);
        assert.ok(p.rows().some(row => row.startsWith(expected ?? 'impossible')), p.rows().join('\n'));
        await p.type("(list (main-module?) (eq? (display-mode 0) 'off) (= example-tab (console-tab-width)) (color=? (car example-style) (car (console-colors))) (color=? (cadr example-style) (cadr (console-colors))) (file-exists? \"/tmp/example-octets.bin\"))");
        assert.ok(p.rows().includes('(#f #t #t #t #t #f)'), p.rows().join('\n'));
        assert.ok(!p.rows().some(row => row.includes('error:')), p.rows().join('\n'));
        if (name === 'prompt-settings') {
          await p.type("(hash-table-delete! *env* 'tab-width)");
          await p.type('(demo-prompt-settings)');
          await p.type("(list (hash-table-contains? *env* 'tab-width) (prompt-settings) (color=? (display-color (display-layer 7)) color:black) (= (display-alpha (display-layer 7)) 1))");
          assert.ok(p.rows().includes('(#f #f #t #t)'), p.rows().join('\n'));
          assert.ok(!p.rows().some(row => row.includes('error:')), p.rows().join('\n'));
        }
        if (name === 'program-text' && compiled) {
          await p.type('(save "/home/example-text.wdimg")');
          assert.ok(p.rows().some(row => row.includes('saved /home/example-text.wdimg')), p.rows().join('\n'));
        }
      } finally { p.close(); }
    });
  }
  await check(`${evaluator}: G5 mixed example runs guarded source, applies text once and resets gesture state`, async () => {
    const p = examplesPrompt(compiled);
    try {
      await p.settle();
      await p.type('(load "/usr/examples/input-mixed-devices.lisp")');
      await p.type('(require "/usr/examples/input-mixed-devices.lisp")');
      assert.equal(p.text.consoleInput.selection,0,'load and require never steal input');
      await p.type('(demo-mixed-input 0 0)');
      assert.ok(p.rows().includes('("" 0 0 () #f)'),p.rows().join('\n'));
      await p.type('(run-file "/usr/examples/input-mixed-devices.lisp")',false);
      const owner=p.text.consoleInput;
      await until(p,()=>owner.selection===2 && owner.pending!==null);
      assert.equal(owner.mask,255,'mixed scope opts into text but not context replacement');
      p.keyboard.key('Enter',{ctrlKey:true}); p.keyboard.release('Enter',{ctrlKey:true});
      p.keyboard.key('Enter',{ctrlKey:true,shiftKey:true}); p.keyboard.release('Enter');
      p.keyboard.key('Enter',{ctrlKey:true,repeat:true}); p.keyboard.release('Enter');
      owner.admitDevice({kind:'pointer',x:8.5,y:12.5,id:1,pointerType:1,action:2,button:1,buttons:1,modifiers:0});
      owner.admitDevice({kind:'wheel',x:8.5,y:12.5,dx:1.25,dy:-2.5,unit:2,modifiers:0});
      owner.preview(1n,2,'NOT INSERTED'); owner.edit(2n,3);
      owner.commitText('λ😀',3);
      await until(p,()=>owner.general.length===0 && owner.pending!==null);
      owner.recover(2);
      await until(p,()=>p.rows().some(row=>row.includes('(resync blur ')) && owner.pending!==null);
      owner.resize(200,200,1600,2400);
      p.keyboard.key('Escape'); p.keyboard.release('Escape');
      await until(p,()=>owner.selection===0 && p.text.inputActive);
      assert.equal(p.text.cell(1,1),'*');
      assert.equal(p.rows().filter(row=>row==='Ctrl+Enter command matched').length,1);
      assert.ok(p.rows().includes('(wheel (1.25 -2.5) line)'),p.rows().join('\n'));
      assert.ok(p.rows().some(row=>/^\("\?+" 1 1 \(\) #f\)$/u.test(row)),p.rows().join('\n')); // Unicode is asserted separately below.
      assert.equal(owner.text.context,null);
      assert.ok(!p.rows().some(row=>row.includes('error:')),p.rows().join('\n'));
      await p.type('(run-file "/usr/examples/input-mixed-devices.lisp")');
      assert.equal(owner.selection,0,'unattended run ends on inactivity');
    } finally {p.close();}
  });
  await check(`${evaluator}: G5 mixed example discards interrupted chunk assembly but preserves later complete Unicode`, async () => {
    const p=examplesPrompt(compiled);
    try {
      await p.settle();
      await p.type('(load "/usr/examples/input-mixed-devices.lisp")');
      await p.type('(let ((v (demo-mixed-input 24 1000))) (list (string-length (car v)) (map char->integer (string->list (car v)))))',false);
      const owner=p.text.consoleInput;
      await until(p,()=>owner.pending!==null && owner.selection===2);
      owner.commitText('😀'.repeat(1600),3);
      owner.recover(1); // first part may already have awakened reader; queued suffix is invalidated
      await until(p,()=>owner.general.length===0 && owner.pending!==null);
      owner.commitText('λ😀',1);
      await until(p,()=>owner.general.length===0 && owner.pending!==null);
      p.keyboard.key('Escape'); p.keyboard.release('Escape');
      await until(p,()=>owner.selection===0 && p.text.inputActive);
      assert.ok(p.rows().includes('(2 (955 128512))'),p.rows().join('\n'));
      assert.ok(!p.rows().some(row=>row.includes('error:')),p.rows().join('\n'));
    } finally {p.close();}
  });
  await check(`${evaluator}: keyboard example exact Ctrl+Enter rejects Shift/repeat and handles recovery`, async () => {
    const p = examplesPrompt(compiled);
    try {
      await p.settle();
      await p.type('(load "/usr/examples/keyboard-inspectors.lisp")');
      await p.type('(demo-legacy-keys 2 0)');
      await p.type('(demo-general-keys 2 0)');
      assert.equal(p.text.consoleInput.mode, 'line');
      await p.type('(run-file "/usr/examples/keyboard-inspectors.lisp")', false);
      const owner = p.text.consoleInput;
      await until(p, () => owner.selection === 2 && owner.pending !== null);
      p.keyboard.key('Enter', { ctrlKey: true });
      p.keyboard.release('Enter', { ctrlKey: true });
      p.keyboard.key('Enter', { ctrlKey: true, shiftKey: true });
      p.keyboard.release('Enter', { ctrlKey: true, shiftKey: true });
      p.keyboard.key('Enter', { ctrlKey: true, repeat: true });
      p.keyboard.release('Enter', { ctrlKey: true });
      await until(p, () => p.rows().some(row => row.includes('Ctrl+Enter command matched')));
      owner.recover(2); // test input: real owner blur boundary, not a Lisp stub
      await until(p, () => p.rows().some(row => row.includes('(resync blur ')));
      p.keyboard.key('Escape'); p.keyboard.release('Escape');
      await until(p, () => owner.selection === 0 && p.text.inputActive);
      assert.ok(p.rows().includes('(1 ())'), p.rows().join('\n'));
      assert.equal(p.rows().filter(row => row === 'Ctrl+Enter command matched').length, 1);
      await p.type('(run-file "/usr/examples/keyboard-inspectors.lisp")');
      assert.equal(owner.selection, 0, 'unattended guarded run times out');
    } finally { p.close(); }
  });
  await check(`${evaluator}: Unicode example applies selected replacement once, ignores preedit and stale revisions`, async () => {
    const p = examplesPrompt(compiled);
    try {
      await p.settle();
      await p.type('(load "/usr/examples/unicode-buffer.lisp")');
      await p.type('(run-file "/usr/examples/unicode-buffer.lisp")', false);
      const owner = p.text.consoleInput;
      await until(p, () => owner.text.context !== null && owner.pending !== null);
      const first = owner.text.context;
      assert.ok(first);
      owner.preview(1n, 2, 'draft');
      owner.replaceText(first, 1, 4, 'X', 1);
      await until(p, () => owner.text.context?.text === 'hXo' && owner.pending !== null);
      owner.replaceText(first, 1, 4, 'stale', 1);
      p.keyboard.key('Enter', { ctrlKey: true }); p.keyboard.release('Enter', { ctrlKey: true });
      await until(p, () => p.rows().some(row => row === 'Ctrl+Enter command matched'));
      const current = owner.text.context;
      assert.ok(current);
      owner.replaceText(current, 2, 2, '😀e\u0301\r\n', 3);
      await until(p, () => owner.text.context?.text === 'hX😀e\u0301\r\no' && owner.pending !== null);
      owner.recover(2);
      await until(p, () => (owner.text.context?.revision ?? 0n) > current.revision + 1n && owner.pending !== null);
      p.keyboard.key('Escape'); p.keyboard.release('Escape');
      await until(p, () => owner.selection === 0 && p.text.inputActive);
      assert.ok(!p.rows().some(row => row.includes('error:')), p.rows().join('\n'));
      // CP437 rendering is not the assertion: native-owned context held Unicode.
      assert.equal(owner.text.context, null, 'context removed on scope exit');
      await p.type('(run-file "/usr/examples/unicode-buffer.lisp")');
      assert.equal(owner.selection, 0, 'unattended guarded run times out');
    } finally { p.close(); }
  });
  await check(`${evaluator}: Unicode example contextless commits assemble scalar chunks without inserting previews`, async () => {
    const p = examplesPrompt(compiled);
    try {
      await p.settle();
      await p.type('(load "/usr/examples/unicode-buffer.lisp")');
      await p.type('(let ((value (demo-text-commits 40 1000))) (list (string-length value) (char->integer (string-ref value 0)) (char->integer (string-ref value 750))))', false);
      const owner = p.text.consoleInput;
      await until(p, () => owner.selection === 2 && owner.pending !== null);
      owner.preview(1n, 2, 'DO NOT INSERT');
      owner.commitText(`${'😀'.repeat(750)}e`, 3);
      await until(p, () => owner.pending !== null && owner.general.length === 0);
      p.keyboard.key('Escape'); p.keyboard.release('Escape');
      await until(p, () => owner.selection === 0 && p.text.inputActive);
      assert.ok(p.rows().includes('(751 128512 101)'), p.rows().join('\n'));
      assert.ok(!p.rows().some(row => row.includes('error:')), p.rows().join('\n'));
    } finally { p.close(); }
  });
}

try {
  rmSync(SQL_FOLDER, { recursive: true, force: true });
} catch {
  // A database still open on Windows keeps its file; the folder is in tmp.
}
report();
