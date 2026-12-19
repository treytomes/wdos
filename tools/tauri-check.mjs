/**
 * Check the desktop app against the runtime it was built with
 * (TODO-TAURI.md, "The desktop app runs today's runtime").
 *
 * The paces drive the native providers against fakes, so none of them runs the
 * window. This does: it starts the built app with WebView2's remote debugging
 * on, types at its prompt through the DevTools protocol and reads the console's
 * cells back, as a person at the window would. A window opens while it runs.
 *
 *   node tools/tauri-check.mjs [--exe <path>] [--no-net]
 *
 * Build the app first (`npm run tauri:build -- --debug --no-bundle`, or
 * `npm run tauri:dev` once), because the page is embedded in the executable:
 * an old build checks an old page. `/mnt/host` is a fresh temporary folder,
 * handed in as `WDOS_FS_ROOT`. `--no-net` skips `/dev/net`, which needs
 * `https://example.com` to answer. Windows only, as WebView2 is.
 *
 * The image check saves `/home/tauri-check.wdimg` in the app's own store and
 * deletes it again. The disk-slot check points `/home` at a second temporary
 * folder with Right Ctrl+O, which a debug build takes from `WDOS_HOME_PICK`
 * instead of opening the dialog, and then points it back at the store, so the
 * app's `disks.json` forgets the folder again. The open-file check launches the
 * app a second time with a `.lisp` file, then a `.wdimg` file, from a third
 * temporary folder; the second launch hands each to the first window and exits.
 * The streaming checks read `/dev/net` from a server this script runs on
 * `127.0.0.1`, which a loopback host reaches over plain http: one body it
 * holds half sent, and one it never sends. The database check opens a
 * database through the `sql_*` bridge in a fourth temporary folder, which a
 * debug build takes from `WDOS_SQL_DIR` instead of the app's data folder.
 * The program check runs native programs through the `proc_*` bridge: its
 * `programs.json` is in a fifth temporary folder (`WDOS_PROC_DIR`), the
 * dialog that allows a program is answered by `WDOS_PROC_ASK`, and a sixth
 * folder, put first on the app's `PATH`, holds a script to be refused.
 * The page is loaded once more with its console attached,
 * and every content-security violation it reports during the run fails the
 * last check.
 */

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** @param {string} name @returns {string | undefined} the value after `--name` */
const option = (name) => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : undefined;
};
const exe = option('exe') ?? join(ROOT, 'src-tauri/target/debug/wdos-desktop.exe');
const withNet = !process.argv.includes('--no-net');

if (!existsSync(exe)) {
  console.error(`no desktop app at ${exe}: build it first, or name it with --exe`);
  process.exit(2);
}

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

const hostRoot = mkdtempSync(join(tmpdir(), 'wdos-tauri-'));
const TOKEN = `from the host disk ${process.pid}`;
writeFileSync(join(hostRoot, 'hello.txt'), TOKEN);
const homeRoot = mkdtempSync(join(tmpdir(), 'wdos-home-'));
const openRoot = mkdtempSync(join(tmpdir(), 'wdos-open-'));
const OPEN_NAME = basename(openRoot);
writeFileSync(join(openRoot, 'helper.lisp'), '(define helper-seven 7)\n');
writeFileSync(join(openRoot, 'main.lisp'), '(load "/home/helper.lisp")\n(define opened-answer (* 6 helper-seven))\n');
const HOME_NAME = basename(homeRoot);
const sqlRoot = mkdtempSync(join(tmpdir(), 'wdos-sql-'));
const procRoot = mkdtempSync(join(tmpdir(), 'wdos-proc-'));
const procBin = mkdtempSync(join(tmpdir(), 'wdos-proc-bin-'));
const WINDOWS = process.platform === 'win32';
const SYSTEM32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
// A program a person refused before: never asked about again.
const REFUSED = WINDOWS ? join(SYSTEM32, 'HOSTNAME.EXE') : '/bin/hostname';
writeFileSync(join(procRoot, 'programs.json'), JSON.stringify({ programs: { hostname: { path: REFUSED, allowed: false } } }));
if (WINDOWS) writeFileSync(join(procBin, 'wdoscheck.cmd'), '@echo off\r\necho never\r\n');
writeFileSync(join(homeRoot, 'home.txt'), `on the home disk ${process.pid}`);

// A server on this computer, for /dev/net to stream from: /tokens sends one
// line, then waits for the check to let it send the other; /silent sends a
// head and nothing more, and says when its connection closes; /echo answers
// 201 with what it was sent, and a cookie set twice.
/** @type {() => void} */
let release = () => {};
const released = new Promise((resolve) => {
  release = () => resolve(undefined);
});
let silentClosed = false;
// /stream answers a POST one line at once and the next when the check says,
// so a program's read of the first is seen before the server has finished.
/** @type {() => void} */
let releaseStream = () => {};
const streamReleased = new Promise((resolve) => {
  releaseStream = () => resolve(undefined);
});
/** @type {string[]} */
const streamAsked = [];
let noheadClosed = false;
const server = createServer((request, response) => {
  if (request.url === '/nohead') {
    // A server that takes the request and never answers, as a local model
    // does while it loads; it says when its connection closes.
    request.on('close', () => {
      noheadClosed = true;
    });
    return;
  }
  if (request.url === '/stream') {
    streamAsked.push(`${request.method} ${String(request.headers['x-model'])}`);
    response.writeHead(200, { 'content-type': 'application/x-ndjson' });
    response.write('{"response":"first piece"}\n');
    void streamReleased.then(() => response.end('{"response":"second piece","done":true}\n'));
    return;
  }
  if (request.url === '/echo') {
    /** @type {Buffer[]} */
    const parts = [];
    request.on('data', (part) => parts.push(part));
    request.on('end', () => {
      response.writeHead(201, [
        ['Content-Type', 'application/json'],
        ['Set-Cookie', 'a=1'],
        ['Set-Cookie', 'b=2'],
      ]);
      response.end(
        JSON.stringify({
          method: request.method,
          trace: request.headers['x-trace'],
          type: request.headers['content-type'],
          body: Buffer.concat(parts).toString('hex'),
        }),
      );
    });
    return;
  }
  response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  if (request.url === '/tokens') {
    response.write('first token\n');
    void released.then(() => response.end('second token\n'));
  } else {
    response.flushHeaders();
    request.on('close', () => {
      silentClosed = true;
    });
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
const serverPort = /** @type {import('node:net').AddressInfo} */ (server.address()).port;

const port = 9600 + Math.floor(Math.random() * 300);
const app = spawn(exe, [], {
  stdio: 'ignore',
  env: {
    ...process.env,
    WDOS_FS_ROOT: hostRoot,
    WDOS_HOME_PICK: homeRoot,
    WDOS_SQL_DIR: sqlRoot,
    WDOS_PROC_DIR: procRoot,
    WDOS_PROC_ASK: 'allow',
    PATH: `${procBin}${WINDOWS ? ';' : ':'}${process.env.PATH ?? process.env.Path ?? ''}`,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
  },
});

/** @type {{ name: string, status: 'pass' | 'fail' | 'skip', detail?: string }[]} */
const results = [];

try {
  /** @type {string | undefined} */
  let socketUrl;
  for (const start = Date.now(); socketUrl === undefined && Date.now() - start < 30000; ) {
    await sleep(500);
    try {
      const targets = /** @type {{ type: string, webSocketDebuggerUrl: string }[]} */ (
        await (await fetch(`http://127.0.0.1:${port}/json`)).json()
      );
      socketUrl = targets.find((t) => t.type === 'page')?.webSocketDebuggerUrl;
    } catch {
      // The window is still starting.
    }
  }
  if (socketUrl === undefined) throw new Error('the window did not open a page for the DevTools protocol');

  const socket = new WebSocket(socketUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let id = 0;
  /** @type {Map<number, (result: any) => void>} */
  const waiting = new Map();
  /** What the page's console said about its content security policy. */
  const violations = /** @type {string[]} */ ([]);
  const CSP = /content security policy|refused to/i;
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id !== undefined) {
      waiting.get(message.id)?.(message.result);
      waiting.delete(message.id);
      return;
    }
    /** @type {string} */
    let said = '';
    if (message.method === 'Log.entryAdded') said = message.params.entry.text;
    if (message.method === 'Runtime.consoleAPICalled') said = message.params.args.map((/** @type {any} */ a) => a.value ?? a.description).join(' ');
    if (message.method === 'Runtime.exceptionThrown') said = message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text;
    if (CSP.test(said)) violations.push(said);
  };
  /** @param {string} method @param {object} [params] @returns {Promise<any>} its result */
  const call = (method, params = {}) =>
    new Promise((resolve) => {
      id += 1;
      waiting.set(id, resolve);
      socket.send(JSON.stringify({ id, method, params }));
    });
  /** @param {string} expression @returns {Promise<any>} its value */
  const evaluate = async (expression) => (await call('Runtime.evaluate', { expression, returnByValue: true }))?.result?.value;

  // Load the page again with the console attached, so a violation of its
  // content security policy at boot is heard, not only one after it.
  await call('Log.enable');
  await call('Runtime.enable');
  await call('Page.enable');
  await call('Page.reload', { ignoreCache: true });
  await sleep(500);

  /** The console's text, row by row, trailing blanks dropped; or the page's error. */
  const screen = () =>
    evaluate(`(() => {
      const failed = document.getElementById('error')?.textContent;
      if (failed) return 'PAGE ERROR: ' + failed;
      const t = globalThis.wdos?.text;
      if (!t) return '';
      const rows = [];
      for (let r = 0; r < t.rows; r += 1) {
        let line = '';
        for (let c = 0; c < t.cols; c += 1) line += t.cell(c, r);
        rows.push(line.replace(/ +$/, ''));
      }
      while (rows.length && rows[rows.length - 1] === '') rows.pop();
      return rows.join('\\n');
    })()`).then((text) => String(text ?? ''));

  /**
   * Wait until the screen satisfies a test.
   *
   * @param {(text: string) => boolean} test what to wait for
   * @param {number} [timeout] how long, in milliseconds
   * @returns {Promise<string>} the screen when it passed, or the last one seen
   */
  const until = async (test, timeout = 15000) => {
    let text = '';
    for (const start = Date.now(); Date.now() - start < timeout; await sleep(200)) {
      text = await screen();
      if (test(text)) return text;
    }
    return text;
  };

  /**
   * Wait until the line editor owns input and the screen has stopped changing.
   * A drawn prompt is not readiness: after a load or a restore in a newly
   * mounted home, a second prompt follows the first, and a line typed between
   * them is lost. As tools/paces-examples.mjs does, readiness is line ownership
   * plus quiet output, so `type` waits for it before every line.
   */
  const settled = async (timeout = 15000) => {
    let last = '';
    let still = 0;
    for (const start = Date.now(); Date.now() - start < timeout; await sleep(200)) {
      const now = await screen();
      const owned = (await evaluate('globalThis.wdos?.text?.inputActive === true')) === true;
      still = now === last && owned ? still + 1 : 0;
      if (still >= 3) return true;
      last = now;
    }
    return false;
  };

  /** @param {string} line typed at the prompt, then Enter */
  const type = async (line) => {
    await settled();
    for (const ch of line) await call('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  };

  /** Page interruption is a reserved physical Host chord, never ordinary Copy. */
  const interrupt = async () => {
    const code = String(await evaluate("localStorage.getItem('wdos.host-key') || 'ControlRight'"));
    await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: code, code });
    await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67 });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67 });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: code, code });
  };

  /** The text after the last echo of a typed line. */
  const after = (/** @type {string} */ text, /** @type {string} */ line) => {
    const at = text.lastIndexOf(line);
    return at < 0 ? '' : text.slice(at + line.length);
  };

  /**
   * Type a line and wait for what it should print.
   *
   * @param {string} line typed at the prompt
   * @param {string} expected text that must follow its echo
   * @param {number} [timeout] how long to wait, in milliseconds
   * @returns {Promise<{ ok: boolean, text: string }>} whether it came, and the screen
   */
  const answer = async (line, expected, timeout) => {
    await type(line);
    const text = await until((t) => after(t, line).includes(expected), timeout);
    return { ok: after(text, line).includes(expected), text };
  };

  /**
   * The prompt the screen ends at: `>` at the top, `1>` and on in the break
   * loop. The default prompt leads with the current directory, `[/home]>` and
   * `[/home]1>`; that segment is dropped, so a check asks only for the level.
   */
  const promptOf = (/** @type {string} */ text) => (text.split('\n').pop() ?? '').trim().replace(/^\[[^\]\n]*\]/u, '');

  /** Leave the break loop, one `abort` a level, so the next check starts at `>`. */
  const toTop = async () => {
    for (let level = 0; level < 10; level += 1) {
      const prompt = promptOf(await screen());
      if (!/^\d+>$/.test(prompt)) return;
      await type('abort');
      await until((t) => promptOf(t) !== prompt, 5000);
    }
  };

  /** @param {string} name @param {() => Promise<string | true>} fn true, or why it failed */
  const check = async (name, fn) => {
    await toTop();
    try {
      const outcome = await fn();
      results.push(outcome === true ? { name, status: 'pass' } : { name, status: 'fail', detail: outcome });
    } catch (error) {
      results.push({ name, status: 'fail', detail: error instanceof Error ? error.message : String(error) });
    }
  };
  const tail = (/** @type {string} */ text) => `the screen ends:\n${text.split('\n').slice(-8).join('\n')}`;

  await check('the engine check passes and the prompt boots', async () => {
    const booted = (/** @type {string} */ t) => /^(\[[^\]\n]*\])?>\s*$/mu.test(t);
    const text = await until((t) => t.startsWith('PAGE ERROR') || booted(t), 60000);
    if (text.startsWith('PAGE ERROR')) return text;
    return booted(text) || tail(text);
  });

  await check('the page is cross-origin isolated', async () => {
    const isolated = await evaluate('[self.crossOriginIsolated, typeof SharedArrayBuffer].join(" ")');
    return isolated === 'true function' || `crossOriginIsolated, SharedArrayBuffer: ${isolated}`;
  });

  await check("/home is the webview's own store", async () => {
    const line = '(cat "/etc/store.txt")';
    const { ok, text } = await answer(line, 'home: ');
    if (!ok) return tail(text);
    const said = after(text, line).split('\n').find((row) => row.startsWith('home: ')) ?? '';
    return !said.includes('memory only') || said;
  });

  // The capability grants the window only the commands the page calls. A
  // script in the page reaches the bridge as easily as the page does, so a
  // command left out must be refused, not merely unused. The root it asks for
  // is the one the app already has, so an allowed call would change nothing.
  await check('a command the window is not granted is refused: fs_set_root', async () => {
    const result = await call('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `globalThis.__TAURI__.core.invoke('fs_set_root', { path: ${JSON.stringify(hostRoot)} })
        .then(() => 'allowed', (e) => 'refused: ' + String(e?.message ?? e))`,
    });
    const answer = String(result?.result?.value);
    return /^refused: .*not allowed/i.test(answer) || answer;
  });

  await check('/mnt/host lists the folder it was given', async () => {
    const { ok, text } = await answer('(ls "/mnt/host")', 'hello.txt');
    return ok || tail(text);
  });

  await check('/mnt/host reads a file from the disk', async () => {
    const { ok, text } = await answer('(cat "/mnt/host/hello.txt")', TOKEN);
    return ok || tail(text);
  });

  await check('/mnt/host writes a file to the disk', async () => {
    await type('(call-with-output-file "/mnt/host/written.txt" (lambda (out) (write-string "written by wdos" out)))');
    const written = join(hostRoot, 'written.txt');
    for (const start = Date.now(); Date.now() - start < 10000 && !existsSync(written); ) await sleep(200);
    if (!existsSync(written)) return tail(await screen());
    const bytes = readFileSync(written, 'utf8');
    return bytes === 'written by wdos' || `the file holds ${JSON.stringify(bytes)}`;
  });

  if (withNet) {
    await check('/dev/net reads https://example.com', async () => {
      const { ok, text } = await answer('(cat "/dev/net/example.com")', 'Example Domain', 20000);
      return ok || tail(text);
    });
  } else {
    results.push({ name: '/dev/net reads https://example.com', status: 'skip', detail: '--no-net' });
  }

  // Track I, I5: computed pixels reach an image through rgba->image's staged
  // upload, draw on a pixel layer, and read back from the window's own display.
  await check('rgba->image uploads computed pixels that draw and read back', async () => {
    // Short lines: the screen wraps a long one, and answer finds a line's echo.
    const steps = /** @type {[string, string][]} */ ([
      ["(set-display-mode! 0 'pixel)", '>'],
      ['(define up (rgba->image 64 64 (make-bytevector 16384 77)))', '>'],
      ['(begin (draw-image (display-layer 0) up 2 3) (console-flush))', '>'],
    ]);
    for (const [line, expected] of steps) {
      const { ok, text } = await answer(line, expected);
      if (!ok) return `${line}: ${tail(text)}`;
    }
    const { ok, text } = await answer("(let ((c (pixel (display-layer 0) 65 66))) (list 'up (color-red c) (color-alpha c)))", '(up 77 77)');
    // A session image refuses any reachable image, even a released one, and
    // the next check saves one: drop the global too.
    await answer("(begin (release-image! up) (set! up #f) (set-display-mode! 0 'off) 'clean)", 'clean');
    return ok || tail(text);
  });

  // Track I, I9: the window's /usr/images holds the sample sheet, and svg
  // renders it through the raster library into an image that draws.
  await check('svg renders a /usr/images sheet into an image that draws and reads back', async () => {
    const steps = /** @type {[string, string][]} */ ([
      ["(require 'svg)", '>'],
      ['(define sheet (svg-load "/usr/images/jrpg-tiles.svg"))', '>'],
      ["(set-display-mode! 0 'pixel)", '>'],
      ['(define tiles (svg->image sheet 64 16))', '>'],
      ['(begin (draw-image (display-layer 0) tiles 2 3) (console-flush))', '>'],
    ]);
    for (const [line, expected] of steps) {
      const { ok, text } = await answer(line, expected);
      if (!ok) return `${line}: ${tail(text)}`;
    }
    const { ok, text } = await answer("(let ((c (pixel (display-layer 0) 2 3))) (list 'svg (color-red c) (color-green c)))", '(svg 68 170)');
    await answer("(begin (release-image! tiles) (set! tiles #f) (set-display-mode! 0 'off) 'clean)", 'clean');
    return ok || tail(text);
  });

  await check('an image saves and restores', async () => {
    const steps = /** @type {[string, string][]} */ ([
      ['(define kept (* 101 42))', '>'],
      ['(save "/home/tauri-check.wdimg")', '>'],
      ['(define kept 0)', '>'],
      ['(restore "/home/tauri-check.wdimg")', '>'],
    ]);
    for (const [line, expected] of steps) {
      const { ok, text } = await answer(line, expected);
      if (!ok) return `${line}: ${tail(text)}`;
    }
    const { ok, text } = await answer('kept', '4242');
    await answer('(delete-file "/home/tauri-check.wdimg")', '>');
    return ok || tail(text);
  });

  // Right Ctrl is the host key: held, the next key is the page's. Host+O asks
  // Rust for a folder, which a debug build takes from WDOS_HOME_PICK.
  await check('host+O points /home at a folder, and the store comes back', async () => {
    const right = { key: 'Control', code: 'ControlRight', windowsVirtualKeyCode: 17, location: 2 };
    await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...right, modifiers: 2 });
    await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'o', code: 'KeyO', windowsVirtualKeyCode: 79, modifiers: 2 });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'o', code: 'KeyO', windowsVirtualKeyCode: 79, modifiers: 2 });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', ...right });
    const said = await until((t) => t.includes(`home: the folder ${HOME_NAME}`), 10000);
    if (!said.includes(`home: the folder ${HOME_NAME}`)) return tail(said);
    const label = await evaluate("document.getElementById('disk-state')?.textContent");
    if (label !== `/home: ${HOME_NAME}`) return `the control says ${JSON.stringify(label)}`;

    const read = await answer('(cat "/home/home.txt")', `on the home disk ${process.pid}`);
    if (!read.ok) return tail(read.text);
    await type('(call-with-output-file "/home/made.txt" (lambda (out) (write-string "made in /home" out)))');
    const made = join(homeRoot, 'made.txt');
    for (const start = Date.now(); Date.now() - start < 10000 && !existsSync(made); ) await sleep(200);
    if (!existsSync(made)) return `no made.txt in the folder: ${tail(await screen())}`;

    await evaluate("document.getElementById('disk-store')?.click()");
    const back = await until((t) => after(t, `home: the folder ${HOME_NAME}`).includes("home: the app's store"), 10000);
    if (!after(back, `home: the folder ${HOME_NAME}`).includes("home: the app's store")) return tail(back);
    const gone = await answer('(file-exists? "/home/home.txt")', '#f');
    return gone.ok || `the store still shows the folder: ${tail(gone.text)}`;
  });

  // The host key can be another: the button takes the next key pressed. The
  // page keeps it in localStorage, which this check empties afterwards.
  await check('another host key, chosen with the button, takes Right Ctrl\'s place', async () => {
    try {
      await evaluate("document.getElementById('host-key')?.click()");
      const altRight = { key: 'Alt', code: 'AltRight', windowsVirtualKeyCode: 18, location: 2 };
      await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...altRight, modifiers: 1 });
      await call('Input.dispatchKeyEvent', { type: 'keyUp', ...altRight });
      const set = await until((t) => t.includes('host key: Right Alt'), 5000);
      if (!set.includes('host key: Right Alt')) return tail(set);
      const button = await evaluate("document.getElementById('host-key')?.textContent");
      if (button !== 'host key: Right Alt') return `the button says ${JSON.stringify(button)}`;

      await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...altRight, modifiers: 1 });
      await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'o', code: 'KeyO', windowsVirtualKeyCode: 79, modifiers: 1 });
      await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'o', code: 'KeyO', windowsVirtualKeyCode: 79, modifiers: 1 });
      await call('Input.dispatchKeyEvent', { type: 'keyUp', ...altRight });
      const chosen = await until((t) => after(t, 'host key: Right Alt').includes(`home: the folder ${HOME_NAME}`), 10000);
      if (!after(chosen, 'host key: Right Alt').includes(`home: the folder ${HOME_NAME}`)) return tail(chosen);
      return true;
    } finally {
      await evaluate("document.getElementById('disk-store')?.click()");
      await evaluate("localStorage.removeItem('wdos.host-key')");
      await sleep(500);
    }
  });

  // A second launch with a file hands it to this window, whose /home becomes
  // the file's folder: a script finds the file beside it, and an image saved
  // there restores when it is opened.
  await check('a file opened with a second launch loads, or restores, in this window', async () => {
    try {
      /** @param {string} file @returns {Promise<string | null>} null once the launch handed it over and exited */
      const launch = async (file) => {
        const second = spawn(exe, [join(openRoot, file)], { stdio: 'ignore' });
        const code = await new Promise((resolve) => {
          const timer = setTimeout(() => resolve('still running'), 15000);
          second.on('exit', (exitCode) => {
            clearTimeout(timer);
            resolve(exitCode);
          });
        });
        if (code !== 0) {
          second.kill();
          return `the second launch did not hand over ${file}: ${String(code)}`;
        }
        return null;
      };

      const handed = await launch('main.lisp');
      if (handed !== null) return handed;
      const loaded = await until((t) => t.includes(`home: the folder ${OPEN_NAME}`) && after(t, `home: the folder ${OPEN_NAME}`).includes('(load "/home/main.lisp")'), 15000);
      if (!loaded.includes('(load "/home/main.lisp")')) return tail(loaded);
      await until((t) => promptOf(t) === '>' && after(t, '(load "/home/main.lisp")').length > 0, 10000);
      const answer42 = await answer('opened-answer', '42');
      if (!answer42.ok) return `main.lisp did not load with its neighbour: ${tail(answer42.text)}`;

      for (const [line, expected] of /** @type {[string, string][]} */ ([
        ['(save "/home/opened.wdimg")', '>'],
        ['(define opened-answer 0)', '>'],
      ])) {
        const step = await answer(line, expected);
        if (!step.ok) return `${line}: ${tail(step.text)}`;
      }
      if (!existsSync(join(openRoot, 'opened.wdimg'))) return 'the image was not saved in the opened folder';
      const again = await launch('opened.wdimg');
      if (again !== null) return again;
      const restored = await until((t) => after(t, '(define opened-answer 0)').includes('(restore "/home/opened.wdimg")') && promptOf(t) === '>', 30000);
      if (!after(restored, '(define opened-answer 0)').includes('(restore "/home/opened.wdimg")')) return tail(restored);
      const back = await answer('opened-answer', '42');
      return back.ok || `the image did not restore: ${tail(back.text)}`;
    } finally {
      await evaluate("document.getElementById('disk-store')?.click()");
      await sleep(500);
    }
  });

  await check('/dev/net shows a body as it arrives, before the server has finished', async () => {
    const line = `(cat "/dev/net/127.0.0.1:${serverPort}/tokens")`;
    await type(line);
    const first = await until((t) => after(t, line).includes('first token'), 15000);
    if (!after(first, line).includes('first token')) return `the first token did not show while the body was open: ${tail(first)}`;
    if (after(first, line).includes('second token')) return 'the second token came before it was sent';
    release();
    const rest = await until((t) => after(t, line).includes('second token') && promptOf(t) === '>', 15000);
    return (after(rest, line).includes('second token') && promptOf(rest) === '>') || tail(rest);
  });

  // /dev/sql's bridge, from the page (TODO-TAURI.md, section 4): the window
  // may call the sql_* commands, a named database is a file in the folder,
  // values of every type cross both ways with a 64-bit integer exact, rows
  // come a batch at a time, and a refusal answers its kind and SQLite's words.
  await check('the sql bridge opens a database by name, binds every type, and reads rows in batches', async () => {
    const result = await call('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const invoke = window.__TAURI__.core.invoke;
        const refusal = (p) => p.then((v) => ({ answered: v }), (e) => e);
        const id = await invoke('sql_open', { name: 'Check' });
        const run = (sql, params = []) => invoke('sql_run', { id, sql, params, busyMs: 1000, rows: 1 });
        await run('create table t (i integer, r real, s text, b blob, n)');
        const put = await run('insert into t values (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)', [
          { int: '9223372036854775807' }, { real: '1.5' }, { text: 'ada\\nlovelace' }, { blob: [0, 255] }, 'null',
          { int: '-1' }, { real: 'inf' }, { text: '' }, { blob: [] }, { int: '0' },
        ]);
        const first = await run('select * from t order by i desc');
        const second = await invoke('sql_next', { id, rows: 1 });
        const third = await invoke('sql_next', { id, rows: 1 });
        const syntax = await refusal(run('selec 1'));
        const badName = await refusal(invoke('sql_open', { name: '../x' }));
        await invoke('sql_close', { id });
        const gone = await refusal(invoke('sql_run', { id, sql: 'select 1', params: [], busyMs: 0, rows: 1 }));
        return JSON.stringify({ put, first, second, third, syntax, badName, gone });
      })()`,
    });
    const value = result?.result?.value;
    if (typeof value !== 'string' || !value.startsWith('{')) return `the page answered ${JSON.stringify(value ?? result)}`;
    const { put, first, second, third, syntax, badName, gone } = JSON.parse(value);
    if (!existsSync(join(sqlRoot, 'check.db'))) return 'no check.db in the folder WDOS_SQL_DIR named';
    if (put.changes !== 2 || put.rowid !== 2 || put.done !== true) return `the insert answered ${JSON.stringify(put)}`;
    if (JSON.stringify(first.columns) !== '["i","r","s","b","n"]' || first.done !== false) return `the select began ${JSON.stringify(first)}`;
    const rows = JSON.stringify([...first.rows, ...second.rows]);
    const expected = JSON.stringify([
      [{ int: '9223372036854775807' }, { real: '1.5' }, { text: 'ada\nlovelace' }, { blob: [0, 255] }, 'null'],
      [{ int: '-1' }, { real: 'inf' }, { text: '' }, { blob: [] }, { int: '0' }],
    ]);
    if (rows !== expected) return `the rows came back as ${rows}`;
    if (third.done !== true || third.rows.length !== 0) return `the select did not end: ${JSON.stringify(third)}`;
    if (syntax.kind !== 'failed' || syntax.message !== 'near "selec": syntax error') return `a syntax error answered ${JSON.stringify(syntax)}`;
    if (badName.kind !== 'failed') return `a name with a path in it answered ${JSON.stringify(badName)}`;
    if (gone.kind !== 'gone') return `a closed connection answered ${JSON.stringify(gone)}`;
    return true;
  });

  // /dev/proc's bridge (src-tauri/src/proc.rs): a program a person allowed
  // runs in /home's folder, its input given before and after the start, its
  // output read a request at a time; a running one is killed; and what was
  // refused, missing, a script or no name at all never starts.
  await check('the proc bridge runs an allowed program in /home\'s folder, streams it, kills one, and refuses the rest', async () => {
    const result = await call('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const invoke = window.__TAURI__.core.invoke;
        const refusal = (p) => p.then((v) => ({ answered: v }), (e) => e);
        const bytes = (t) => Array.from(new TextEncoder().encode(t));
        const readAll = async (id, stream) => {
          let out = '';
          for (;;) {
            const got = new Uint8Array(await invoke('proc_read', { id, stream, max: 5 }));
            if (got.length === 0) return out.replace(/\\r\\n/g, '\\n');
            out += new TextDecoder().decode(got);
          }
        };
        const ended = async (id) => {
          for (let i = 0; i < 200; i += 1) {
            const s = await invoke('proc_status', { id });
            if (s.state !== 'running') return s;
            await new Promise((r) => setTimeout(r, 50));
          }
          return { state: 'running' };
        };
        const start = (program, args = [], input = '', closeInput = true) =>
          invoke('proc_start', { program, args, input: bytes(input), closeInput });
        const noFolder = await refusal(start('sort'));
        await invoke('home_choose');
        const id = await start('Sort', [], 'pear\\n', false);
        await invoke('proc_write', { id, bytes: bytes('apple\\nfig\\n') });
        await invoke('proc_close_input', { id });
        const sorted = await readAll(id, 'stdout');
        const errors = await readAll(id, 'stderr');
        const exit = await ended(id);
        await invoke('proc_close', { id });
        const gone = await refusal(invoke('proc_status', { id }));
        const here = await start('sort', ['home.txt']);
        const inHome = await readAll(here, 'stdout');
        await invoke('proc_close', { id: here });
        const slow = await start(${JSON.stringify(WINDOWS ? 'ping' : 'sleep')}, ${JSON.stringify(WINDOWS ? ['-n', '30', '127.0.0.1'] : ['30'])});
        const running = await invoke('proc_status', { id: slow });
        await invoke('proc_kill', { id: slow });
        const killed = await ended(slow);
        await invoke('proc_close', { id: slow });
        const refused = await refusal(start('hostname'));
        const missing = await refusal(start('no-such-program-wdos'));
        const script = ${WINDOWS} ? await refusal(start('wdoscheck')) : { kind: 'script' };
        const badName = await refusal(start('../sort'));
        await invoke('home_release');
        return JSON.stringify({ noFolder, sorted, errors, exit, gone, inHome, running, killed, refused, missing, script, badName });
      })()`,
    });
    const value = result?.result?.value;
    if (typeof value !== 'string' || !value.startsWith('{')) return `the page answered ${JSON.stringify(value ?? result)}`;
    const got = JSON.parse(value);
    if (got.noFolder.kind !== 'folder') return `with /home the store, a start answered ${JSON.stringify(got.noFolder)}`;
    if (got.sorted !== 'apple\nfig\npear\n' || got.errors !== '') return `sort read ${JSON.stringify({ sorted: got.sorted, errors: got.errors })}`;
    if (got.exit.state !== 'exit' || got.exit.code !== 0) return `sort ended ${JSON.stringify(got.exit)}`;
    if (got.gone.kind !== 'gone') return `a closed run answered ${JSON.stringify(got.gone)}`;
    if (got.inHome !== `on the home disk ${process.pid}\n`) return `sort home.txt read ${JSON.stringify(got.inHome)}: not started in /home's folder`;
    if (got.running.state !== 'running' || got.killed.state !== 'killed') return `the slow program was ${JSON.stringify([got.running, got.killed])}`;
    for (const [name, kind] of /** @type {[string, string][]} */ ([['refused', 'refused'], ['missing', 'missing'], ['script', 'script'], ['badName', 'name']])) {
      if (got[name].kind !== kind) return `${name} answered ${JSON.stringify(got[name])}`;
    }
    const kept = JSON.parse(readFileSync(join(procRoot, 'programs.json'), 'utf8')).programs;
    if (kept.sort?.allowed !== true || !String(kept.sort.path).toLowerCase().includes('sort')) return `programs.json kept ${JSON.stringify(kept)}`;
    if (kept.hostname?.allowed !== false || 'wdoscheck' in kept || 'no-such-program-wdos' in kept) return `programs.json kept ${JSON.stringify(kept)}`;
    return true;
  });

  // /dev/sql's device over that bridge (src/fs/providers/sql.js): a folder is
  // one connection, a statement and its parameters are files, and `data` reads
  // the rows as Lisp data, through the page's own filesystem.
  await check('/dev/sql runs statements from files: a table, parameters bound, rows read as Lisp data', async () => {
    const result = await call('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const f = wdos.files;
        const encode = (t) => new TextEncoder().encode(t);
        const readAll = async (h) => {
          if (h < 0) return 'status ' + h;
          let out = '';
          const b = new Uint8Array(256);
          for (;;) {
            const c = await f.read(h, b);
            if (c < 0) return 'status ' + c;
            if (c === 0) return out;
            out += new TextDecoder().decode(b.subarray(0, c));
          }
        };
        const cat = async (path) => {
          const h = await f.open(path, 1);
          const text = await readAll(h);
          if (h >= 0) await f.close(h);
          return text;
        };
        const put = async (path, text) => {
          const h = await f.open(path, 14);
          if (h < 0) return h;
          await f.write(h, encode(text));
          return f.close(h);
        };
        const ctl = await f.open('/dev/sql/clone', 3);
        const n = await readAll(ctl);
        const dir = '/dev/sql/' + n + '/';
        await f.write(ctl, encode('database Device\\n'));
        const run = async (sql, params) => {
          await put(dir + 'query', sql);
          if (params !== undefined) await put(dir + 'params', params);
          return cat(dir + 'data');
        };
        const made = await run('create table people (id integer primary key, name text, age integer, photo blob)');
        const putRow = await run('insert into people (name, age, photo) values (?, ?, ?)', '"ada\\\\nlovelace" 9223372036854775807 #(0 255)');
        const after = await cat(dir + 'status');
        const rows = await run('select id, name, age, photo, null from people');
        const columns = await cat(dir + 'columns');
        const broken = await run('selec 1');
        const why = await cat(dir + 'status');
        await f.close(ctl);
        const left = await f.open(dir + 'ctl', 1);
        return JSON.stringify({ n, made, putRow, after, rows, columns, broken, why, left });
      })()`,
    });
    const value = result?.result?.value;
    if (typeof value !== 'string' || !value.startsWith('{')) return `the page answered ${JSON.stringify(value ?? result)}`;
    const { made, putRow, after, rows, columns, broken, why, left } = JSON.parse(value);
    if (!existsSync(join(sqlRoot, 'device.db'))) return 'no device.db in the folder WDOS_SQL_DIR named';
    if (made !== '' || putRow !== '') return `a statement with no rows read ${JSON.stringify({ made, putRow })}`;
    if (after !== 'ok 1 1') return `status after the insert read ${JSON.stringify(after)}`;
    if (rows !== '#(1 "ada\\nlovelace" 9223372036854775807 #(0 255) ())\n') return `the rows read ${JSON.stringify(rows)}`;
    if (columns !== '#("id" "name" "age" "photo" "null")') return `columns read ${JSON.stringify(columns)}`;
    if (broken !== 'status -7' || why !== 'error near "selec": syntax error') return `a syntax error read ${JSON.stringify({ broken, why })}`;
    if (left !== -2) return `the folder outlived its last handle: ${String(left)}`;
    return true;
  });

  // The same, typed at the prompt through (require 'sql): what a person does.
  // Its own database, so the device check's table is not in the way.
  await check("(require 'sql) at the prompt: a table, rows put in with parameters, read back", async () => {
    const lines = [
      "(require 'sql)",
      '(define db (sql-open "prompt"))',
      '(sql-run db "create table notes (id integer primary key, body text, stars integer)")',
      '(sql-run db "insert into notes (body, stars) values (?, ?)" "first light" 3)',
      '(define put (sql-run db "insert into notes (body, stars) values (?, ?)" "two\\nlines" 5))',
      '(display (list "PUT" (sql-result-changes put) (sql-result-rowid put)))',
      '(define r (sql-run db "select id, body, stars from notes where stars > ? order by id" 2))',
      '(write (list "ROWS" (sql-result-columns r) (sql-result-rows r)))',
      '(display (guard (e (#t (list "WHY" (error-object-message e)))) (sql-run db "selec 1")))',
      '(sql-close db)',
      '(display (list "LEFT" (directory-list "/dev/sql")))',
    ];
    for (const line of lines) {
      await type(line);
      await until((t) => promptOf(t) === '>', 10000);
    }
    const shown = await screen();
    if (!existsSync(join(sqlRoot, 'prompt.db'))) return 'no prompt.db in the folder WDOS_SQL_DIR named';
    if (!shown.includes('(PUT 1 2)')) return `the insert's counts did not show: ${tail(shown)}`;
    if (!shown.includes('("ROWS" ("id" "body" "stars") (#(1 "first light" 3) #(2 "two\\nlines" 5)))')) return `the rows did not show: ${tail(shown)}`;
    if (!shown.includes('(WHY sql-run: near "selec": syntax error)')) return `the syntax error did not show: ${tail(shown)}`;
    if (!shown.includes('(LEFT (clone))')) return `the connection outlived sql-close: ${tail(shown)}`;
    return true;
  });

  // (require 'proc) at the prompt, with /home pointed at the check's folder:
  // what a person does. sort was allowed by the bridge check above, hostname
  // refused before the app started.
  await check("(require 'proc) at the prompt: a program's output, its input, its failure, a refusal and a kill", async () => {
    await evaluate("window.__TAURI__.core.invoke('home_choose')");
    const slow = WINDOWS ? '"ping" "-n" "30" "127.0.0.1"' : '"sleep" "30"';
    const lines = [
      "(require 'proc)",
      '(display (run-program "sort" "home.txt"))',
      '(write (map string-trim (list (run-program/input "pear\\napple\\n" "sort"))))',
      '(display (guard (e (#t (list "FAILED" (error-object-message e)))) (run-program "sort" "no-such-file.txt")))',
      '(display (guard (e (#t (list "REFUSED" (error-object-message e)))) (run-program "hostname")))',
      `(define p (process-start ${slow}))`,
      '(process-kill p)',
      '(display (list "KILLED" (process-wait p)))',
      '(process-close p)',
      '(display (list "LEFT" (directory-list "/dev/proc")))',
    ];
    try {
      for (const line of lines) {
        await type(line);
        await until((t) => promptOf(t) === '>', 15000);
      }
    } finally {
      await evaluate("window.__TAURI__.core.invoke('home_release')");
    }
    const shown = await screen();
    if (!shown.includes(`on the home disk ${process.pid}`)) return `sort home.txt did not run in /home's folder: ${tail(shown)}`;
    if (!/"apple\s*\r?\n?pear"|"apple(\\r)?\\npear"/u.test(shown)) return `sort did not sort its input: ${tail(shown)}`;
    if (!/\(FAILED run-program: sort exited with \d+/u.test(shown)) return `a failing sort did not say so: ${tail(shown)}`;
    if (!shown.includes('(REFUSED run-program: hostname: hostname is not allowed to run')) return `hostname was not refused: ${tail(shown)}`;
    if (!shown.includes('(KILLED #f)')) return `the slow program was not killed: ${tail(shown)}`;
    if (!shown.includes('(LEFT (clone))')) return `a run outlived its process: ${tail(shown)}`;
    return true;
  });

  await check('a connection folder POSTs with headers and a body of bytes, and reads status and headers', async () => {
    const result = await call('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const f = wdos.files;
        const encode = (t) => new TextEncoder().encode(t);
        const readAll = async (h) => {
          let out = '';
          const b = new Uint8Array(256);
          for (;;) {
            const c = await f.read(h, b);
            if (c < 0) return 'status ' + c;
            if (c === 0) return out;
            out += new TextDecoder().decode(b.subarray(0, c));
          }
        };
        const ctl = await f.open('/dev/net/clone', 3);
        const n = await readAll(ctl);
        await f.write(ctl, encode('url http://127.0.0.1:${serverPort}/echo\\nrequest POST\\nheader content-type: application/octet-stream\\nheader x-trace: a\\nheader x-trace: b\\n'));
        const post = await f.open('/dev/net/' + n + '/postbody', 14);
        await f.write(post, new Uint8Array([0, 1, 255, 10]));
        await f.close(post);
        const body = await f.open('/dev/net/' + n + '/body', 1);
        if (body < 0) return 'body opened as ' + body;
        const answer = await readAll(body);
        const status = await readAll(await f.open('/dev/net/' + n + '/status', 1));
        const headers = await readAll(await f.open('/dev/net/' + n + '/headers', 1));
        await f.close(body);
        await f.close(ctl);
        return JSON.stringify({ answer, status, headers });
      })()`,
    });
    const value = result?.result?.value;
    if (typeof value !== 'string' || !value.startsWith('{')) return `the page answered ${JSON.stringify(value ?? result)}`;
    const { answer, status, headers } = JSON.parse(value);
    const sent = JSON.parse(answer);
    if (sent.method !== 'POST') return `the server saw ${sent.method}`;
    if (sent.trace !== 'a, b') return `x-trace given twice arrived as ${JSON.stringify(sent.trace)}`;
    if (sent.type !== 'application/octet-stream') return `content-type arrived as ${sent.type}`;
    if (sent.body !== '0001ff0a') return `the body arrived as ${sent.body}, not 0001ff0a`;
    if (status !== '201 Created') return `status read ${JSON.stringify(status)}`;
    if (!headers.includes('set-cookie: a=1\nset-cookie: b=2\n')) return `headers read ${JSON.stringify(headers)}`;
    return true;
  });

  await check('a Lisp program makes a request through a folder: ctl, postbody, body', async () => {
    const lines = [
      '(define ctl (open-input-output-file "/dev/net/clone"))',
      '(define n (read-line ctl))',
      `(write-string "url http://127.0.0.1:${serverPort}/echo\\nrequest PUT\\n" ctl)`,
      '(call-with-output-file (string-append "/dev/net/" n "/postbody") (lambda (o) (write-string "hi" o)))',
      '(cat (string-append "/dev/net/" n "/body"))',
    ];
    for (const line of lines) {
      await type(line);
      await until((t) => promptOf(t) === '>', 10000);
    }
    const shown = await until((t) => t.includes('"body":"6869"'), 10000);
    await type('(close-port ctl)');
    await until((t) => promptOf(t) === '>', 10000);
    if (!shown.includes('"method":"PUT"') || !shown.includes('"body":"6869"')) return `the server's echo did not show: ${tail(shown)}`;
    return true;
  });

  await check("(require 'net) makes the request in one call, and reads its status, headers and body", async () => {
    const lines = [
      "(require 'net)",
      `(define r (net-request "POST" "http://127.0.0.1:${serverPort}/echo" (list (cons "x-trace" "lib")) "hey"))`,
      '(display (list (net-response-status r) (net-header r "set-cookie")))',
      '(display (read-line (net-response-body r)))',
      '(close-port (net-response-body r))',
    ];
    for (const line of lines) {
      await type(line);
      await until((t) => promptOf(t) === '>', 10000);
    }
    const shown = await screen();
    if (!shown.includes('(201 a=1)')) return `the status and first cookie did not show: ${tail(shown)}`;
    if (!shown.includes('"method":"POST","trace":"lib"') || !shown.includes('"body":"686579"')) return `the server's echo did not show: ${tail(shown)}`;
    return true;
  });

  await check('net-request POSTs with a header, and its body reads as the server sends it', async () => {
    const lines = [
      `(define s (net-request "POST" "http://127.0.0.1:${serverPort}/stream" (list (cons "x-model" "tiny")) "{}"))`,
      '(define in (net-response-body s))',
      '(display (read-line in))',
    ];
    for (const line of lines) {
      await type(line);
      await until((t) => promptOf(t) === '>', 10000);
    }
    const first = await screen();
    if (!first.includes('{"response":"first piece"}')) return `the first line did not show: ${tail(first)}`;
    if (first.includes('second piece')) return 'the second line came before the server sent it';
    if (streamAsked.join() !== 'POST tiny') return `the server was asked ${JSON.stringify(streamAsked)}`;
    await type('(display (read-line in))');
    await sleep(500);
    releaseStream();
    const rest = await until((t) => t.includes('"second piece"') && promptOf(t) === '>', 10000);
    await type('(close-port in)');
    await until((t) => promptOf(t) === '>', 10000);
    return rest.includes('"second piece"') || tail(rest);
  });

  await check('Host+C stops a net-request still waiting for its head, and abort lets it go', async () => {
    const line = `(net-request "GET" "http://127.0.0.1:${serverPort}/nohead")`;
    await type(line);
    await sleep(1500);
    await interrupt();
    const stopped = await until((t) => after(t, line).includes('error: interrupted'), 10000);
    if (!after(stopped, line).includes('error: interrupted')) return `Host+C did not reach the waiting open: ${tail(stopped)}`;
    await type('abort');
    const back = await until((t) => promptOf(t) === '>', 5000);
    if (promptOf(back) !== '>') return tail(back);
    for (const start = Date.now(); !noheadClosed && Date.now() - start < 5000; ) await sleep(100);
    return noheadClosed || 'the request was left open after abort let the connection go';
  });

  await check('Host+C stops a read that waits on a silent server, and abort closes its request', async () => {
    const line = `(cat "/dev/net/127.0.0.1:${serverPort}/silent")`;
    await type(line);
    await sleep(1500);
    await interrupt();
    const stopped = await until((t) => after(t, line).includes('error: interrupted'), 10000);
    if (!after(stopped, line).includes('error: interrupted')) return `Host+C did not reach the waiting read: ${tail(stopped)}`;
    await type('abort');
    const back = await until((t) => promptOf(t) === '>', 5000);
    if (promptOf(back) !== '>') return tail(back);
    for (const start = Date.now(); !silentClosed && Date.now() - start < 5000; ) await sleep(100);
    return silentClosed || 'the request was left open after the program let the file go';
  });

  await check('Host+C interrupts a runaway loop, and abort returns to the prompt', async () => {
    const loop = '(let spin () (spin))';
    await type(loop);
    await sleep(1000);
    await interrupt();
    const text = await until((t) => after(t, loop).includes('error: interrupted'), 10000);
    if (!after(text, loop).includes('error: interrupted')) return tail(text);
    await type('abort');
    const back = await until((t) => promptOf(t) === '>', 5000);
    if (promptOf(back) !== '>') return tail(back);
    const sum = await answer('(+ 40 2)', '42');
    return sum.ok || tail(sum.text);
  });

  await check('nothing the page did broke its content security policy', async () => {
    return violations.length === 0 || violations.join('\n');
  });

  // Last, because it breaks the policy on purpose. Code DevTools evaluates may
  // `eval` whatever the policy says, so the test is a load the policy governs:
  // a fetch from another origin, which `connect-src` refuses.
  await check('the policy is in force: a fetch from another origin is refused', async () => {
    const result = await call('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `new Promise((resolve) => {
        document.addEventListener('securitypolicyviolation', (e) => resolve('refused by ' + e.effectiveDirective), { once: true });
        fetch('https://example.com/').then(() => resolve('fetched'), () => {});
        setTimeout(() => resolve('no answer'), 5000);
      })`,
    });
    const answer = result?.result?.value;
    if (answer !== 'refused by connect-src') return `the fetch: ${answer}`;
    // The console reported it too, so the check before this one, which found
    // nothing, was listening.
    const heard = await (async () => {
      for (const start = Date.now(); Date.now() - start < 3000; await sleep(100)) {
        if (violations.some((said) => said.includes('example.com'))) return true;
      }
      return false;
    })();
    return heard || 'the console did not report the refusal, so a silent run proves nothing';
  });

  socket.close();
} catch (error) {
  results.push({ name: 'the window', status: 'fail', detail: error instanceof Error ? error.message : String(error) });
} finally {
  app.kill();
  release();
  releaseStream();
  server.closeAllConnections();
  server.close();
  await sleep(1000);
  rmSync(hostRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  rmSync(homeRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  rmSync(openRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  rmSync(sqlRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  rmSync(procRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  rmSync(procBin, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

for (const result of results) {
  console.log(`${result.status.padEnd(4)}  ${result.name}`);
  if (result.detail) console.log(`      ${result.detail.replaceAll('\n', '\n      ')}`);
}
const failed = results.filter((result) => result.status === 'fail').length;
console.log(`\n${results.length - failed} of ${results.length} checks did not fail`);
process.exit(failed === 0 ? 0 : 1);
