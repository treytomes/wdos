/** Actual compiled CLI subprocess regressions; output is compared as bytes. */
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, mkdir, symlink, readFile, rm, chmod, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { PassThrough, Readable, Writable } from 'node:stream';
import { StreamProvider } from '../src/node/stdio.mjs';
import { runScript } from '../src/node/script.mjs';
import { diskBridge, ScopedHostProvider, MAX_BYTES } from '../src/node/disk.mjs';
import { OPEN, SEEK, STATUS } from '../src/fs/status.js';
import { check, group, report } from './paces-fixtures.mjs';
const cli = resolve('bin/wdos.mjs');
const folder = await mkdtemp(join(tmpdir(), 'wdos-cli-'));
/** @param {string[]} args @param {Buffer | string} [input] @param {boolean} [executable] */
function child(args, input = '', executable = false) {
  return new Promise((done, reject) => {
    const process = spawn(executable ? cli : globalThis.process.execPath, executable ? args : [cli, ...args], { stdio: ['pipe', 'pipe', 'pipe'], timeout: 40000, killSignal: 'SIGKILL' });
    /** @type {Buffer[]} */ const stdout = [];
    /** @type {Buffer[]} */ const stderr = [];
    process.stdout.on('data', (bytes) => stdout.push(bytes));
    process.stderr.on('data', (bytes) => stderr.push(bytes));
    process.on('error', reject);
    process.stdin.on('error', () => {});
    process.stdin.end(input);
    process.on('close', (status, signal) => done({ status, signal, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) }));
  });
}
/** @param {string} source @param {string} [name] */
async function source(source, name = 'main.lisp') { const file = join(folder, name); await writeFile(file, source); return file; }
/** Leave selected pipes completely unread until process EXIT, not pipe close.
 * @param {string[]} args
 * @param {{stdout?:boolean,stderr?:boolean,signal?:NodeJS.Signals}} [options] */
function unreadPipes(args, { stdout = false, stderr = false, signal } = {}) {
  return new Promise((done, reject) => {
    const process = spawn(globalThis.process.execPath, [cli, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    const start = performance.now();
    let errors = '', killed = false;
    if (stdout) process.stdout.resume();
    if (stderr) process.stderr.on('data', (part) => { errors += part.toString(); });
    const sendSignal = signal ? setTimeout(() => process.kill(signal), 1000) : undefined;
    const watchdog = setTimeout(() => { killed = true; process.kill('SIGKILL'); }, 4000);
    process.on('error', reject);
    process.once('exit', (exit, signal) => {
      clearTimeout(watchdog); clearTimeout(sendSignal);
      const elapsed = performance.now() - start;
      // These pipes are deliberately untouched before exit. A 'close' watcher
      // alone would falsely report a hang from unread bytes in the parent.
      process.stdout.destroy(); process.stderr.destroy();
      done({ exit, signal, killed, elapsed, errors });
    });
  });
}
group('compiled CLI');
try {
  await check('bitmap-limit: fresh CLI script receives 64 and applies a session request', async () => {
    const result = await child([await source(`(write (list (hash-table-ref *env* 'bitmap-limit) (bitmap-limit)))
      (hash-table-set! *env* 'bitmap-limit 256)
      (write (bitmap-limit))`)]);
    assert.equal(result.status, 0, result.stderr.toString());
    assert.equal(result.stdout.toString(), '(64 64)256');
  });
  await check('package executable and checkout invocation emit only exact UTF-8 program bytes', async () => {
    const text = '> error: "/home/main.lisp"\t\r\nλ😀é\0\fno newline';
    const file = await source('(display "> error: \\"/home/main.lisp\\"\\t\\r\\nλ😀é\\0\\xC;no newline") 42');
    await chmod(cli, 0o755);
    const manifest = JSON.parse(await readFile('package.json', 'utf8'));
    assert.equal(manifest.bin.wdos, 'bin/wdos.mjs');
    for (const executable of [false, true]) {
      const result = await child([file], '', executable);
      assert.equal(result.status, 0, result.stderr.toString());
      assert.deepEqual(result.stdout, Buffer.from(text));
      assert.equal(result.stderr.length, 0);
    }
  });
  await check('stderr, caught conditions and unhandled reader/runtime/load failures are separate', async () => {
    const caught = await child([await source('(display "out") (display "err" (current-error-port)) (guard (e (#t (display "caught"))) (error "handled"))')]);
    assert.equal(caught.status, 0, caught.stderr.toString());
    assert.equal(caught.stdout.toString(), 'outcaught');
    assert.equal(caught.stderr.toString(), 'err');
    for (const code of ['(display "before") (error "broken") (display "after")', '(display "before") (', '(load "missing.lisp")']) {
      const result = await child([await source(code)]);
      assert.equal(result.status, 1);
      assert.doesNotMatch(result.stdout.toString(), /error:|restarts:|> /);
      assert.ok(result.stderr.length, JSON.stringify(result));
      assert.doesNotMatch(result.stderr.toString(), /restarts:|1> /);
    }
  });
  await check('argv is data, filenames preserve Unicode quoting, main frames and directory entry', async () => {
    const file = await source('(write (command-line)) (newline) (write (main-module?)) (load "part.lisp") (write (main-module?))', 'λ" Case .lisp ');
    await source('(write (main-module?))', 'part.lisp');
    const result = await child([file, 'λ😀', 'a"b', '(exit 99)', '--help']);
    assert.equal(result.status, 0, result.stderr.toString());
    assert.ok(result.stdout.toString().includes('"λ😀" "a\\"b" "(exit 99)" "--help"'));
    assert.ok(result.stdout.toString().endsWith('#t#f#t'), result.stdout.toString());
    const pkg = join(folder, 'package');
    await mkdir(pkg);
    await writeFile(join(pkg, 'init.lisp'), '(write (list (main-module?) (current-load-path) (current-directory))) (load "sibling.lisp")');
    await writeFile(join(pkg, 'sibling.lisp'), '(display "sibling")');
    const directory = await child([pkg]);
    assert.equal(directory.status, 0, directory.stderr.toString());
    assert.equal(directory.stdout.toString(), '(#t "/home/init.lisp" "/home")sibling');
    const missing = join(folder, 'no-init');
    await mkdir(missing);
    const absent = await child([missing]);
    assert.equal(absent.status, 1);
    assert.match(absent.stderr.toString(), /init.lisp/);
  });
  await check('headless audio is unavailable honestly while pure clips and standard output remain usable', async () => {
    const result = await child([await source(
      '(write (audio-state)) (newline) (write (audio-ready?)) (newline) (write (audio-clip? (audio-clip #(0 100 -100) 8000))) (newline) (write (audio-voice? #f)) (newline)',
    )]);
    assert.equal(result.status, 0, result.stderr.toString());
    assert.equal(result.stdout.toString(), 'unavailable\n#f\n#t\n#f\n');
    assert.equal(result.stderr.length, 0);
    const refused = await child([await source('(audio-play! (audio-clip #(0 100 -100) 8000) 0.1)')]);
    assert.equal(refused.status, 1);
    assert.equal(refused.stdout.length, 0);
    assert.match(refused.stderr.toString(), /audio-play!: audio unavailable/u);
    const tracked = await child([await source('(audio-play-voice! (audio-clip #(0 100 -100) 8000) 0.1)')]);
    assert.equal(tracked.status, 1);
    assert.equal(tracked.stdout.length, 0);
    assert.match(tracked.stderr.toString(), /audio-play-voice!: audio unavailable/u);
  });
  await check('stdin lines chars datums and EOF preserve Unicode and never echo', async () => {
    const result = await child([await source('(write (read-line)) (newline) (write (read-char)) (newline) (write (read)) (newline) (write (eof-object? (read-char)))')], 'λ😀\r\nx (one 2)');
    assert.equal(result.status, 0, result.stderr.toString());
    assert.equal(result.stdout.toString(), '"λ😀\\r"\n#\\x\n(one 2)\n#t');
    assert.equal(result.stderr.length, 0);
    const eof = await child([await source('(write (eof-object? (read-line)))')]);
    assert.equal(eof.status, 0, eof.stderr.toString());
    assert.equal(eof.stdout.toString(), '#t');
  });
  await check('binary stdio passes all octets without text decoding', async () => {
    const file = await source('(call-with-binary-input-file "/dev/stdin" (lambda (in) (call-with-binary-output-file "/dev/stdout" (lambda (out) (let loop ((v (read-u8 in))) (unless (eof-object? v) (write-u8 v out) (loop (read-u8 in))))))))');
    const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    const result = await child([file], bytes);
    assert.equal(result.status, 0, result.stderr.toString());
    assert.deepEqual(result.stdout, bytes);
  });
  await check('large multiwrite output is faithful and limits/deadlines stop isolated workers', async () => {
    const result = await child([await source('(let loop ((n 40)) (unless (= n 0) (display (make-string 3000 #\\λ)) (loop (- n 1))))')]);
    assert.equal(result.status, 0, result.stderr.toString());
    assert.deepEqual(result.stdout, Buffer.from('λ'.repeat(120000)));
    const capped = await child(['--max-output', '1000', await source('(display (make-string 5000 #\\x))')]);
    assert.equal(capped.status, 125);
    assert.match(capped.stderr.toString(), /output exceeds/);
    const cpu = await child(['--timeout', '1000', await source('(let loop () (loop))')]);
    assert.equal(cpu.status, 124);
    assert.match(cpu.stderr.toString(), /deadline/);
  });
  await check('source is read-only unless explicitly allowed; tmp and redirection stay separate', async () => {
    const file = await source('(call-with-output-file "/home/result.txt" (lambda (p) (display "file" p))) (display "stdout")');
    const denied = await child([file]);
    assert.equal(denied.status, 1);
    const allowed = await child(['--writable-home', file]);
    assert.equal(allowed.status, 0, allowed.stderr.toString());
    assert.equal(allowed.stdout.toString(), 'stdout');
    assert.equal(await readFile(join(folder, 'result.txt'), 'utf8'), 'file');
    const temp = await child([await source('(with-output-to-file "/tmp/redirect" (lambda () (display "hidden"))) (display "visible")')]);
    assert.equal(temp.status, 0, temp.stderr.toString());
    assert.equal(temp.stdout.toString(), 'visible');
    await symlink('part.lisp', join(folder, 'link.lisp'));
    const link = await child([join(folder, 'link.lisp')]);
    assert.equal(link.status, 1);
    assert.match(link.stderr.toString(), /symlink/);
  });
  await check('exit status and normal completion; no implicit home initialization', async () => {
    await source('(display "UNEXPECTED INIT")', 'init.lisp');
    for (const status of [0, 7, 255]) {
      const result = await child([await source(`(display "only") (exit ${status}) (display "never")`)]);
      assert.equal(result.status, status, result.stderr.toString());
      assert.equal(result.stdout.toString(), 'only');
    }
    for (const status of [-1, 256]) {
      const result = await child([await source(`(display "only") (exit ${status})`)]);
      assert.equal(result.status, 1, result.stderr.toString());
      assert.equal(result.stdout.toString(), 'only');
    }
    const result = await child([await source('(display "done")')]);
    assert.equal(result.status, 0, result.stderr.toString());
    assert.equal(result.stdout.toString(), 'done');
    const usage = await child(['--unknown']);
    assert.equal(usage.status, 2);
    assert.equal(usage.stdout.length, 0);
  });
  await check('manual CLI examples match committed capture files', async () => {
    const argumentsResult = await child([resolve('docs/examples/cli-arguments.lisp'), 'Ada', 'λ']);
    assert.equal(argumentsResult.status, 0, argumentsResult.stderr.toString());
    assert.deepEqual(argumentsResult.stdout, await readFile('tools/fixtures/cli/arguments.stdout'));
    assert.equal(argumentsResult.stderr.length, 0);
    const stdinResult = await child([resolve('docs/examples/cli-stdin.lisp')], 'hello\n');
    assert.equal(stdinResult.status, 0, stdinResult.stderr.toString());
    assert.deepEqual(stdinResult.stdout, await readFile('tools/fixtures/cli/stdin.stdout'));
    assert.equal(stdinResult.stderr.length, 0);
    const eofResult = await child([resolve('docs/examples/cli-stdin.lisp')]);
    assert.equal(eofResult.status, 0, eofResult.stderr.toString());
    assert.equal(eofResult.stdout.length, 0);
    assert.deepEqual(eofResult.stderr, await readFile('tools/fixtures/cli/stdin-eof.stderr'));
  });
  await check('compiled wasm targets, nested run/load and require cache retain entry and tilde contexts', async () => {
    await source('(when (main-module?) (display "wasm") (write (main-module?)))', 'compiled-source.lisp');
    const build = await child(['--writable-home', await source('(compile-file "/home/compiled-source.lisp" :output-file "/home/compiled.wasm")')]);
    assert.equal(build.status, 0, build.stderr.toString());
    assert.equal(build.stdout.length, 0);
    const compiled = await child([join(folder, 'compiled.wasm')]);
    assert.equal(compiled.status, 0, compiled.stderr.toString());
    assert.equal(compiled.stdout.toString(), 'wasm#t');
    await source('(display "once") (write (main-module?))', 'once.lisp');
    await source('(write (main-module?)) (load "~/part.lisp") (write (main-module?))', 'nested.lisp');
    const entry = await source('(write (main-module?)) (require "~/once.lisp") (require "~/once.lisp") (run-file "nested.lisp") (write (main-module?))');
    for (let n = 0; n < 2; n++) {
      const result = await child([entry]);
      assert.equal(result.status, 0, result.stderr.toString());
      assert.equal(result.stdout.toString(), '#tonce#f#t#f#t#t');
    }
  });
  await check('native signals cancel blocked input and CPU without debugger prompts or orphan processes', async () => {
    for (const [signal, status, code] of /** @type {const} */ ([
      ['SIGINT', 130, '(display "ready") (read-line)'],
      ['SIGTERM', 143, '(display "ready") (let loop () (loop))'],
    ])) {
      const file = await source(code);
      const result = await new Promise((done, reject) => {
        const process = spawn(globalThis.process.execPath, [cli, file], { timeout: 5000, killSignal: 'SIGKILL' });
        let output = '', errors = '', sent = false;
        process.stdout.on('data', (bytes) => {
          output += bytes.toString();
          if (!sent) { sent = true; process.kill(/** @type {NodeJS.Signals} */ (signal)); }
        });
        process.stderr.on('data', (bytes) => { errors += bytes.toString(); });
        process.on('error', reject);
        process.on('close', (exit) => done({ exit, output, errors }));
      });
      assert.equal(result.exit, status, result.errors);
      assert.equal(result.output, 'ready');
      assert.doesNotMatch(result.errors, /restarts:|1> /);
    }
  });
  await check('blocked stdin deadline and unavailable console capabilities fail explicitly', async () => {
    const file = await source('(read-line)');
    const blocked = await new Promise((done, reject) => {
      const process = spawn(globalThis.process.execPath, [cli, '--timeout', '1000', file], { timeout: 5000, killSignal: 'SIGKILL' });
      let errors = '';
      process.stdout.resume();
      process.stderr.on('data', (part) => { errors += part.toString(); });
      process.on('error', reject);
      process.on('close', (exit) => done({ exit, errors }));
    });
    assert.equal(blocked.exit, 124, blocked.errors);
    assert.match(blocked.errors, /deadline/);
    const consoleResult = await child([await source('(console-dimensions)')]);
    assert.equal(consoleResult.status, 1);
    assert.equal(consoleResult.stdout.length, 0);
    assert.ok(consoleResult.stderr.length);
  });
  await check('split UTF-8 stdin and delayed stdout consumption preserve exact bytes and EOF', async () => {
    const file = await source('(let loop ((c (read-char))) (unless (eof-object? c) (write-char c) (loop (read-char))))');
    const bytes = Buffer.from('λ😀é\r\n');
    const result = await new Promise((done, reject) => {
      const process = spawn(globalThis.process.execPath, [cli, file], { timeout: 5000, killSignal: 'SIGKILL' });
      /** @type {Buffer[]} */ const output = [];
      let errors = '';
      process.stdout.pause();
      const resume = setTimeout(() => process.stdout.resume(), 100);
      process.stdout.on('data', (part) => output.push(part));
      process.stderr.on('data', (part) => { errors += part.toString(); });
      process.stdin.on('error', () => {});
      let offset = 0;
      const feed = setInterval(() => {
        if (offset < bytes.length) process.stdin.write(bytes.subarray(offset, ++offset));
        else { clearInterval(feed); process.stdin.end(); }
      }, 30);
      process.on('error', reject);
      process.on('close', (exit) => { clearInterval(feed); clearTimeout(resume); done({ exit, output: Buffer.concat(output), errors }); });
    });
    assert.equal(result.exit, 0, result.errors);
    assert.deepEqual(result.output, bytes);
  });
  // Separate engine traps from the runtime's default heap-backed frame guard.
  const nativeTrap = /^wdos: Maximum call stack size exceeded$/iu;
  const frameGuard = /^stack overflow$/iu;
  await check('overflow diagnostics reject worker heap exhaustion', () => {
    const exhausted = 'wdos: Worker terminated due to reaching memory limit: JS heap out of memory';
    assert.doesNotMatch(exhausted, nativeTrap);
    assert.doesNotMatch(exhausted, frameGuard);
    assert.doesNotMatch('stack overflow', nativeTrap);
    assert.doesNotMatch('wdos: Maximum call stack size exceeded', frameGuard);
  });
  for (const [label, program, expected] of /** @type {const} */ ([
    ['native stack trap through eval', "(define (ev n) (if (= n 0) 0 (+ 1 (eval (list 'ev (- n 1)))))) (ev 100000)", nativeTrap],
    ['default heap-backed recursion guard', '(define (overflow x) (+ 1 (overflow (+ x 1)))) (overflow 0)', frameGuard],
  ])) {
    await check(`overflow diagnostics: ${label}`, async () => {
      const trapped = await child([await source(program)]);
      const diagnostic = trapped.stderr.toString().trim();
      assert.equal(trapped.signal, null, diagnostic);
      assert.equal(trapped.status, 1, diagnostic);
      assert.match(diagnostic, expected);
      assert.doesNotMatch(trapped.stdout.toString(), /restarts:|> /);
    });
  }
  await check('broken output pipes fail plainly; caught conditions unwind cleanup', async () => {
    const file = await source('(let loop ((n 1000)) (unless (= n 0) (display (make-string 3000 #\\x)) (loop (- n 1))))');
    const broken = await new Promise((done, reject) => {
      const process = spawn(globalThis.process.execPath, [cli, file], { timeout: 5000, killSignal: 'SIGKILL' });
      let errors = '';
      process.stdout.destroy();
      process.stdin.end();
      process.stderr.on('data', (part) => { errors += part.toString(); });
      process.on('error', reject);
      process.on('close', (exit) => done({ exit, errors }));
    });
    assert.equal(broken.exit, 1, broken.errors);
    assert.match(broken.errors, /EPIPE|pipe/i);
    const cleaned = await child([await source('(guard (e (#t (display "caught"))) (dynamic-wind (lambda () (display "enter")) (lambda () (error "fail")) (lambda () (display "leave"))))')]);
    assert.equal(cleaned.status, 0, cleaned.stderr.toString());
    assert.equal(cleaned.stdout.toString(), 'enterleavecaught');
  });
  await check('hard deadlines exit with stdout, stderr or both native pipes unread', async () => {
    for (const [code, options] of /** @type {const} */ ([
      ['(display (make-string 1048576 #\\x))', { stderr: true }],
      ['(display (make-string 1048576 #\\x) (current-error-port))', { stdout: true }],
      ['(display "prefix") (display (make-string 1048576 #\\x) (current-error-port))', {}],
    ])) {
      const result = await unreadPipes(['--timeout', '1200', await source(code)], options);
      assert.equal(result.killed, false, JSON.stringify(result));
      assert.equal(result.signal, null, JSON.stringify(result));
      assert.equal(result.exit, 124, JSON.stringify(result));
      assert.ok(result.elapsed < 3000, JSON.stringify(result));
      if (options.stderr) assert.match(result.errors, /exceeded 1200 ms deadline/);
    }
  });
  await check('hard signals and output limits exit with native output pipes left unread', async () => {
    for (const [signal, status, code, options] of /** @type {const} */ ([
      ['SIGINT', 130, '(display (make-string 1048576 #\\x))', { stderr: true }],
      ['SIGTERM', 143, '(display (make-string 1048576 #\\x) (current-error-port))', {}],
    ])) {
      const result = await unreadPipes(['--timeout', '5000', await source(code)], { ...options, signal });
      assert.equal(result.killed, false, JSON.stringify(result));
      assert.equal(result.signal, null, JSON.stringify(result));
      assert.equal(result.exit, status, JSON.stringify(result));
      assert.ok(result.elapsed < 3000, JSON.stringify(result));
      if (options.stderr) assert.match(result.errors, /script cancelled/);
    }
    const capped = await unreadPipes(['--max-output', '1000', await source('(display (make-string 1048576 #\\x))')]);
    assert.equal(capped.killed, false, JSON.stringify(capped));
    assert.equal(capped.signal, null, JSON.stringify(capped));
    assert.equal(capped.exit, 125, JSON.stringify(capped));
    assert.ok(capped.elapsed < 3000, JSON.stringify(capped));
  });
  await check('normal completion waits for a delayed native consumer without losing Unicode or binary bytes', async () => {
    const file = await source('(display (make-string 262144 #\\λ)) (display "😀é\\0\\r\\n")');
    const expected = Buffer.from('λ'.repeat(262144) + '😀é\0\r\n');
    const result = await new Promise((done, reject) => {
      const process = spawn(globalThis.process.execPath, [cli, file], { stdio: ['ignore', 'pipe', 'pipe'] });
      /** @type {Buffer[]} */ const chunks = [];
      let errors = '', resumed = false, earlyExit = false, killed = false;
      // No read/data listener before the delay: this really fills the pipe.
      const resume = setTimeout(() => {
        resumed = true;
        process.stdout.on('data', (part) => chunks.push(part));
      }, 700);
      process.stderr.on('data', (part) => { errors += part.toString(); });
      const watchdog = setTimeout(() => { killed = true; process.kill('SIGKILL'); }, 8000);
      process.on('error', reject);
      process.once('exit', () => { earlyExit = !resumed; });
      process.once('close', (exit) => {
        clearTimeout(resume); clearTimeout(watchdog);
        done({ exit, output: Buffer.concat(chunks), errors, earlyExit, killed });
      });
    });
    assert.equal(result.killed, false);
    assert.equal(result.earlyExit, false);
    assert.equal(result.exit, 0, result.errors);
    assert.equal(result.errors, '');
    assert.deepEqual(result.output, expected);
  });
  await check('disposed providers release waits and handles; late output errors use one shared guard without VM listeners', async () => {
    /** @type {(error?:Error|null)=>void} */ let complete = () => {};
    const output = new Writable({ write(_bytes, _encoding, callback) { complete = callback; } });
    let userErrors = 0, providerErrors = 0;
    const onError = () => { userErrors++; };
    output.on('error', onError);
    for (let n = 0; n < 20; n++) {
      const provider = new StreamProvider({ output, failed: () => { providerErrors++; } });
      const fd = provider.open('/', 2);
      const write = provider.write(fd, Buffer.from('x'));
      provider.dispose(); provider.dispose();
      assert.equal(await write, -7);
      assert.equal(provider.handles.size, 0);
      assert.equal(provider.writes.size, 0);
      assert.equal(provider.output, null);
      assert.equal(output.destroyed, false);
      assert.equal(output.listenerCount('error'), 2); // user's + single shared guard
    }
    const closed = new Promise((done) => output.once('close', done));
    complete(new Error('late write refusal'));
    await closed;
    assert.equal(providerErrors, 0);
    assert.equal(userErrors, 1);
    assert.deepEqual(output.listeners('error'), [onError]);
  });
  await check('repeated library deadlines leave caller streams intact and remove guards after delayed writes drain', async () => {
    const file = await source('(display (make-string 1048576 #\\x))');
    const output = new PassThrough({ highWaterMark: 1 });
    const error = new Writable({ write(_bytes, _encoding, callback) { callback(); } });
    const onError = () => {};
    output.on('error', onError); error.on('error', onError);
    // Establish a genuinely blocked caller-owned write independently of worker
    // startup. A valid600ms deadline can expire before the VM writes anything.
    // All cancelled runs must share (not multiply/remove) this pending guard.
    const caller = new StreamProvider({output});
    const pending = caller.write(caller.open('/', OPEN.write), Buffer.from('caller'));
    caller.dispose();
    assert.equal(await pending, -7);
    assert.ok(output.writableLength > 0);
    for (let n = 0; n < 3; n++) {
      const result = await runScript(file, [], { timeout: 600, output, error, input: Readable.from([]) });
      assert.equal(result.status, 124, result.diagnostic);
      assert.equal(output.destroyed, false);
      assert.equal(error.destroyed, false);
      assert.equal(output.listenerCount('error'), 2);
      assert.deepEqual(error.listeners('error'), [onError]);
    }
    output.resume();
    const finished = new Promise((done) => output.end(done));
    await finished;
    await new Promise((done) => setImmediate(done));
    assert.deepEqual(output.listeners('error'), [onError]);
    assert.equal(output.listenerCount('close'), 0);
  });
  await check('stale size reports charge actual disk snapshots and release reservations once', async () => {
    const root = await mkdtemp(join(folder, 'stale-'));
    await writeFile(join(root, 'snapshot'), new Uint8Array(MAX_BYTES));
    const bridge = diskBridge(root);
    const provider = new ScopedHostProvider({ ...bridge,
      async stat(name) { return { ...await bridge.stat(name), size: 1 }; },
    });
    const a = await provider.open('/snapshot');
    assert.ok(a >= 0);
    assert.equal(provider.bytes, MAX_BYTES, 'charge the actual snapshot');
    const b = await provider.open('/snapshot');
    assert.ok(b >= 0);
    assert.equal(provider.bytes, 2 * MAX_BYTES);
    assert.equal(await provider.open('/snapshot'), STATUS.noSpace);
    assert.equal(provider.pendingOpens, 0);
    assert.equal(provider.discard(a), STATUS.ok);
    assert.equal(provider.discard(a), STATUS.badHandle);
    assert.equal(provider.bytes, MAX_BYTES);
    assert.equal(await provider.close(b), STATUS.ok);
    assert.equal(await provider.close(b), STATUS.badHandle);
    assert.equal(provider.bytes, 0);
    assert.equal(provider.openHandles, 0);
  });

  await check('full buffer overwrites preserve accepted bytes at the aggregate disk cap', async () => {
    const root = await mkdtemp(join(folder, 'overwrite-'));
    const file = join(root, 'data');
    await writeFile(file, new Uint8Array(MAX_BYTES));
    const provider = new ScopedHostProvider(diskBridge(root, { writable: true }));
    const held = await provider.open('/data');
    const fd = await provider.open('/data', OPEN.read | OPEN.write);
    assert.ok(held >= 0 && fd >= 0);
    assert.equal(provider.bytes, 2 * MAX_BYTES);
    for (const value of [17, 42]) {
      assert.equal(provider.seek(fd, 0, SEEK.start), 0);
      assert.equal(provider.write(fd, new Uint8Array(MAX_BYTES).fill(value)), MAX_BYTES, 'overwrite in place');
      assert.equal(provider.bytes, 2 * MAX_BYTES);
    }
    assert.equal(provider.write(fd, Uint8Array.of(99)), STATUS.noSpace);
    assert.equal(await provider.close(fd), STATUS.ok);
    assert.equal(provider.bytes, MAX_BYTES);
    assert.equal(await provider.close(held), STATUS.ok);
    assert.equal(provider.bytes, 0);
    assert.deepEqual(await readFile(file), Buffer.alloc(MAX_BYTES, 42));
  });

  await check('scoped native workspace quota refuses initial writes without creating files and preserves accepted operations', async () => {
    const native = join(folder, 'quota');
    await mkdir(native);
    const bridge = diskBridge(native, { writable: true });
    const provider = new ScopedHostProvider(bridge);
    const create = OPEN.write | OPEN.create;
    const oversized = new Uint8Array(MAX_BYTES + 1);
    /** @param {string} name */
    const absent = (name) => assert.rejects(stat(join(native, name)), { code: 'ENOENT' });
    /** @param {string} name */
    const open = async (name) => {
      const fd = await provider.open('/' + name, create);
      assert.ok(fd >= 0, name + ': ' + fd);
      return fd;
    };

    // Same actual Runtime/VFS path as the parent's new hardening regression.
    // This older isolated extension fixture uses HostProvider, so install only
    // the scoped mount here; the current parent already wires it automatically.
    // Optional editor integration is outside the root's source typecheck scope.
    const { Runtime } = await import(new URL('../src-vscode-ext/src/runtime.mjs', import.meta.url).href);
    const runtime = new Runtime({ workspace: native, writable: true });
    try {
      await runtime.boot();
      runtime.vfs.remount('/home', provider);
      const fd = await runtime.vfs.open('/home/oversize.bin', create);
      assert.ok(fd >= 0);
      assert.equal(await runtime.vfs.write(fd, oversized), STATUS.noSpace);
      assert.equal(await runtime.vfs.close(fd), STATUS.ok);
      await absent('oversize.bin');
    } finally { await runtime.close(); }
    assert.equal(provider.bytes, 0);
    assert.equal(provider.openHandles, 0);

    const sparse = await open('sparse.bin');
    assert.equal(provider.seek(sparse, MAX_BYTES + 1, SEEK.start), MAX_BYTES + 1);
    assert.equal(provider.write(sparse, Buffer.from('x')), STATUS.noSpace);
    assert.equal(await provider.close(sparse), STATUS.ok);
    await absent('sparse.bin');

    const empty = await open('empty.bin');
    assert.equal(await provider.close(empty), STATUS.ok);
    assert.equal((await stat(join(native, 'empty.bin'))).size, 0);
    const acceptedEmpty = await open('accepted-empty.bin');
    assert.equal(provider.write(acceptedEmpty, new Uint8Array(0)), 0);
    assert.equal(provider.write(acceptedEmpty, oversized), STATUS.noSpace);
    assert.equal(await provider.close(acceptedEmpty), STATUS.ok);
    assert.equal((await stat(join(native, 'accepted-empty.bin'))).size, 0);

    const keep = await open('keep.bin');
    assert.equal(provider.write(keep, Buffer.from('keep')), 4);
    assert.equal(provider.write(keep, oversized), STATUS.noSpace);
    assert.equal(provider.seek(keep, MAX_BYTES + 1, SEEK.start), MAX_BYTES + 1);
    assert.equal(provider.write(keep, Buffer.from('x')), STATUS.noSpace);
    assert.equal(await provider.close(keep), STATUS.ok);
    assert.equal(await readFile(join(native, 'keep.bin'), 'utf8'), 'keep');
    const recover = await open('recover.bin');
    assert.equal(provider.write(recover, oversized), STATUS.noSpace);
    assert.equal(provider.write(recover, Buffer.from('later accepted')), 14);
    assert.equal(await provider.close(recover), STATUS.ok);
    assert.equal(await readFile(join(native, 'recover.bin'), 'utf8'), 'later accepted');

    const fullA = await open('full-a.bin'), fullB = await open('full-b.bin');
    assert.equal(provider.write(fullA, new Uint8Array(MAX_BYTES)), MAX_BYTES);
    assert.equal(provider.write(fullB, new Uint8Array(MAX_BYTES)), MAX_BYTES);
    assert.equal(provider.bytes, MAX_BYTES * 2);
    const aggregate = await open('aggregate.bin');
    assert.equal(provider.write(aggregate, Buffer.from('x')), STATUS.noSpace);
    assert.equal(await provider.close(aggregate), STATUS.ok);
    await absent('aggregate.bin');
    assert.equal(provider.bytes, MAX_BYTES * 2);
    assert.equal(await provider.close(fullA), STATUS.ok);
    assert.equal(await provider.close(fullB), STATUS.ok);
    assert.equal(provider.bytes, 0);
    // Leading provider slashes must not skip real native snapshot reservations.
    const readA = await provider.open('/full-a.bin', OPEN.read);
    const readB = await provider.open('/full-b.bin', OPEN.read);
    assert.equal(provider.bytes, MAX_BYTES * 2);
    assert.equal(await provider.open('/keep.bin', OPEN.read), STATUS.noSpace);
    assert.equal(provider.write(readA, oversized), STATUS.invalid);
    await provider.close(readA); await provider.close(readB);
    const aggregateA = await provider.open('/full-a.bin', OPEN.read);
    const aggregateB = await open('almost-full.bin');
    assert.equal(provider.write(aggregateB, new Uint8Array(MAX_BYTES - 1)), MAX_BYTES - 1);
    const aggregateKeep = await open('aggregate-keep.bin');
    assert.equal(provider.write(aggregateKeep, Buffer.from('k')), 1);
    assert.equal(provider.write(aggregateKeep, Buffer.from('x')), STATUS.noSpace);
    assert.equal(await provider.close(aggregateKeep), STATUS.ok);
    assert.equal(await readFile(join(native, 'aggregate-keep.bin'), 'utf8'), 'k');
    await provider.close(aggregateA); await provider.close(aggregateB);

    for (const refusedFirst of [true, false]) {
      const name = 'same-path-' + refusedFirst + '.bin';
      const refused = await open(name), accepted = await open(name);
      assert.equal(provider.write(refused, oversized), STATUS.noSpace);
      assert.equal(provider.write(accepted, Buffer.from('other handle')), 12);
      if (refusedFirst) { await provider.close(refused); await provider.close(accepted); }
      else { await provider.close(accepted); await provider.close(refused); }
      assert.equal(await readFile(join(native, name), 'utf8'), 'other handle');
    }

    await writeFile(join(native, 'truncate.bin'), 'existing bytes');
    const truncate = await provider.open('/truncate.bin', OPEN.write | OPEN.truncate);
    assert.ok(truncate >= 0);
    assert.equal(provider.write(truncate, oversized), STATUS.noSpace);
    assert.equal(await provider.close(truncate), STATUS.ok);
    assert.equal((await stat(join(native, 'truncate.bin'))).size, 0);
    await writeFile(join(native, 'truncate.bin'), 'before');
    const truncateKeep = await provider.open('/truncate.bin', OPEN.write | OPEN.truncate);
    assert.equal(provider.write(truncateKeep, Buffer.from('accepted')), 8);
    assert.equal(provider.write(truncateKeep, oversized), STATUS.noSpace);
    assert.equal(await provider.close(truncateKeep), STATUS.ok);
    assert.equal(await readFile(join(native, 'truncate.bin'), 'utf8'), 'accepted');
    await writeFile(join(native, 'large-truncate.bin'), oversized);
    assert.equal(await provider.open('/large-truncate.bin', OPEN.read), STATUS.noSpace);
    const largeTruncate = await provider.open('/large-truncate.bin', OPEN.write | OPEN.truncate);
    assert.ok(largeTruncate >= 0);
    assert.equal(await provider.close(largeTruncate), STATUS.ok);
    assert.equal((await stat(join(native, 'large-truncate.bin'))).size, 0);
    await writeFile(join(native, 'duplex.bin'), 'abcd');
    const duplex = await provider.open('/duplex.bin', OPEN.read | OPEN.write);
    const bytes = new Uint8Array(4);
    assert.equal(provider.read(duplex, bytes.subarray(0, 2)), 2);
    assert.equal(provider.write(duplex, Buffer.from('XY')), 2);
    assert.equal(provider.seek(duplex, 0, SEEK.end), 4);
    assert.equal(provider.seek(duplex, -1, SEEK.start), STATUS.invalid);
    assert.equal(provider.seek(duplex, 0, SEEK.start), 0);
    assert.equal(provider.read(duplex, bytes), 4);
    assert.equal(Buffer.from(bytes).toString(), 'abXY');
    await provider.close(duplex);
    assert.equal(await readFile(join(native, 'duplex.bin'), 'utf8'), 'abXY');
    const readonly = new ScopedHostProvider(diskBridge(native));
    assert.equal(await readonly.open('/denied.bin', create), STATUS.invalid);
    assert.equal(await readonly.open('/keep.bin', OPEN.write), STATUS.invalid);
    await absent('denied.bin');

    const concurrent = await Promise.all(Array.from({ length: 130 }, (_, i) => provider.open('/handle-' + i, create)));
    assert.equal(concurrent.filter((fd) => fd >= 0).length, 128);
    assert.equal(concurrent.filter((fd) => fd === STATUS.noSpace).length, 2);
    assert.equal(provider.pendingOpens, 0);
    for (const fd of concurrent.filter((fd) => fd >= 0)) {
      assert.equal(provider.discard(fd), STATUS.ok);
      assert.equal(provider.discard(fd), STATUS.badHandle);
      assert.equal(await provider.close(fd), STATUS.badHandle);
    }
    assert.equal(provider.bytes, 0);
    assert.equal(provider.openHandles, 0);

    /** @type {()=>void} */ let release = () => {};
    const gate = new Promise((done) => { release = () => done(undefined); });
    const slow = new ScopedHostProvider({
      ...bridge, async write(name, bytes) { await gate; await bridge.write(name, bytes); },
    });
    const slowFd = await slow.open('/slow.bin', create);
    assert.equal(slow.write(slowFd, Buffer.from('s')), 1);
    const closing = slow.close(slowFd);
    try {
      assert.equal(slow.bytes, 1);
      assert.equal(await slow.close(slowFd), STATUS.badHandle);
      assert.equal(slow.discard(slowFd), STATUS.badHandle);
      assert.equal(slow.bytes, 1); // pending close still owns its native buffer
    } finally { release(); }
    assert.equal(await closing, STATUS.ok);
    assert.equal(slow.bytes, 0);
    assert.equal(slow.openHandles, 0);
    assert.equal(await readFile(join(native, 'slow.bin'), 'utf8'), 's');
  });
} finally { await rm(folder, { recursive: true, force: true }); }
report();
