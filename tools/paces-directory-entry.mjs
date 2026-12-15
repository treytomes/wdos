/** Explicit directory entry resolution in both VMs and the real worker. */
import assert from 'node:assert/strict';
import { typeLines } from './cog-transcripts.mjs';
import { check, group, report } from './paces-fixtures.mjs';
import { presentationPrompt } from './prompt-presentation-fixtures.mjs';
import { MemoryProvider } from '../src/fs/providers/memory.js';
import { createCog, evaluate, runFile } from '../src/cog/index.js';
import { compile, runCompiled } from './cog-compile.mjs';
import { normalize } from '../src/fs/path.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

group('directory entry');
const sources = {
  '/home/pkg/init.lisp': '(record (current-load-path)) (load "sibling") (require "once.lisp") (require "once.lisp") (run-file "nested") (record \'after) (set! count (+ count 1))',
  '/home/pkg/sibling': "(record 'sibling)",
  '/home/pkg/once.lisp': "(record 'once)",
  '/home/pkg/nested/init.lisp': "(record (current-load-path)) (load \"../sibling\") (record 'nested-after)",
  '/home/plain': "(record 'plain)",
  '/home/pkg/error/init.lisp': '(record \'error-entry) (error "directory source failed")',
  '/home/pkg/cd/init.lisp': '(change-directory "/tmp") (load "../sibling")',
  '/home/literal.lisp': '(load "pkg")',
  '/home/dynamic.lisp': '(define directory-target "pkg") (load directory-target)',
  '/home/pkg/missing/init.wasm': '(set! count 999)',
  '/home/pkg/missing/Init.lisp': '(set! count 999)',
};
const setup = [
  '(make-directory "/home/pkg") (make-directory "/home/pkg/nested") (make-directory "/home/pkg/missing") (make-directory "/home/pkg/wrong") (make-directory "/home/pkg/wrong/init.lisp") (make-directory "/home/pkg/error") (make-directory "/home/pkg/cd")',
  ...Object.entries(sources).map(([path, source]) =>
    `(call-with-output-file ${JSON.stringify(path)} (lambda (p) (write-string ${JSON.stringify(source)} p)))`),
  "(define seen '()) (define count 0) (define (record name) (set! seen (cons (list name (main-module?)) seen)))",
];
for (const compiled of [false, true]) {
  const model = compiled ? 'compiled worker' : 'reference';
  await check(`${model}: directory entry paths, repeats, sibling loads, require cache and nested entry`, async () => {
    const output = await typeLines([
      ...setup, '(change-directory "/tmp")',
      '(load "/home/pkg")', '(run-file "~/pkg/")',
      '(reverse seen)', '(list count (main-module?) (current-load-path) (current-directory))',
      '(load "/home/plain")',
      '(change-directory "/home/pkg/nested")',
      '(list (load "..") (load "../.") (load "/home//pkg/./") (run-file "."))',
      '(list count (current-directory))',
      '(run-file "/home/pkg/cd")', '(current-directory)',
    ], { compiled });
    assert.doesNotMatch(output, /error:/u);
    assert.ok(output.includes('("/home/pkg/init.lisp" #f) (sibling #f) (once #f) ("/home/pkg/nested/init.lisp" #t) (sibling #f) (nested-after #t) (after #f)'), output);
    assert.ok(output.includes('("/home/pkg/init.lisp" #t) (sibling #f) ("/home/pkg/nested/init.lisp" #t) (sibling #f) (nested-after #t) (after #t)'), output);
    assert.ok(output.includes('(2 #f #f "/tmp")'), output);
    assert.ok(output.includes('(".." "../." "/home//pkg/./" ".")'), output);
    assert.ok(output.includes('(5 "/home/pkg/nested")'), output);
    assert.ok(output.includes('"/home/plain"'), output);
    assert.ok(output.endsWith('> "/tmp"\n> '), output);
  });

  await check(`${model}: directory entry missing and wrong kind errors preflight and restore context`, async () => {
    const output = await typeLines([
      ...setup,
      '(load "/home/pkg/missing")', '(run-file "/home/pkg/missing/")',
      '(load "/home/pkg/wrong")', '(run-file "/home/absent/")',
      '(load "/dev")',
      '(guard (e (#t (record \'caught))) (run-file "/home/pkg/error"))',
      '(list (guard (e (#t (file-error? e))) (load "/home/pkg/missing")) (guard (e (#t (file-error? e))) (run-file "/home/pkg/wrong")))',
      '(list (guard (e (#t \'arity)) (load)) (guard (e (#t \'arity)) (run-file "a" "b")) (guard (e (#t \'type)) (load 1)))',
      '(guard (e (#t \'empty)) (load ""))',
      '(define directory? (lambda (p) #t)) (define file-exists? (lambda (p) #t))',
      '(load "/home/plain")',
      '(list (guard (e (#t \'invalid)) (load (string-append "/home/pkg" (string (integer->char 0))))) (guard (e (#t \'invalid)) (run-file (string-append "/home/" (make-string 256 #\\x) "/../pkg"))))',
      '(reverse seen)', '(list count (main-module?) (current-load-path))',
    ], { compiled });
    assert.ok(output.includes('load: file not found: /home/pkg/missing/init.lisp'), output);
    assert.ok(output.includes('run-file: file not found: /home/pkg/missing/init.lisp'), output);
    assert.ok(output.includes('load: is a directory: /home/pkg/wrong/init.lisp'), output);
    assert.ok(output.includes('file not found: /home/absent/'), output);
    assert.ok(output.includes('load: file not found: /dev/init.lisp'), output);
    assert.ok(output.includes('(#t #t)'), output);
    assert.ok(output.includes('(arity arity type)'), output);
    assert.ok(output.includes('(invalid invalid)'), output);
    assert.ok(output.includes('((error-entry #t) (caught #f) (plain #f))'), output);
    assert.ok(output.includes('(0 #f #f)'), output);
  });

  await check(`${model}: directory entry pending kind and source reads join once without replayed effects or handles`, async () => {
    const memory = new MemoryProvider();
    memory.mkdir('/pkg');
    const fd = memory.open('/pkg/init.lisp', 2 | 4 | 8);
    memory.write(fd, new TextEncoder().encode('(display "directory-once\\n") (set! count (+ count 1)) (set! path-seen (current-load-path)) (set! main-seen (main-module?))'));
    memory.close(fd);
    /** @type {string[]} */ const opens = [];
    let reads = 0;
    /** @type {import('../src/fs/vfs.js').Provider} */
    const home = {
      open(path, flags) { opens.push(path); return Promise.resolve(memory.open(path, flags)); },
      close: memory.close.bind(memory),
      read(handle, buffer) { reads++; return Promise.resolve(memory.read(handle, buffer)); },
      write: memory.write.bind(memory),
      scan(handle, index, buffer) { return Promise.resolve(memory.scan(handle, index, buffer)); },
      seek: memory.seek.bind(memory), mkdir: memory.mkdir.bind(memory), remove: memory.remove.bind(memory),
    };
    const p = await presentationPrompt(compiled, { home });
    try {
      await p.type('(define count 0) (define path-seen #f) (define main-seen #f)');
      opens.length = 0; reads = 0;
      await p.type('(run-file "/home/pkg")');
      assert.equal(opens.filter(path => path === '/pkg').length, 1);
      assert.equal(opens.filter(path => path === '/pkg/init.lisp').length, 2);
      assert.equal(reads, 2);
      assert.equal(memory.openHandles, 0);
      await p.type('(list count path-seen main-seen (main-module?) (current-load-path))');
      assert.ok(p.rows().includes('(1 "/home/pkg/init.lisp" #t #f #f)'), p.rows().join('\n'));
      assert.equal(p.rows().filter(row => row === 'directory-once').length, 1);
    } finally { p.close(); }
  });

  await check(`${model}: directory entry read-only mount preserves capabilities and source errors unwind`, async () => {
    const p = await presentationPrompt(compiled);
    const system = new MemoryProvider();
    const fd = system.open('/init.lisp', 2 | 4 | 8);
    system.write(fd, new TextEncoder().encode('(set! recorded (list (current-load-path) (main-module?) (guard (e (#t (file-error? e))) (call-with-output-file "/etc/directory-entry/new" (lambda (p) (write-string "denied" p))))))'));
    system.close(fd);
    p.vfs.mount('/etc/directory-entry', system);
    try {
      await p.type('(define recorded #f)');
      await p.type('(run-file "/etc/directory-entry/")');
      await p.type('recorded');
      assert.ok(p.rows().includes('("/etc/directory-entry/init.lisp" #t #t)'), p.rows().join('\n'));
      assert.equal(system.root.children.has('new'), false);
      assert.equal(system.openHandles, 0);
    } finally { p.close(); }
  });

  await check(`${model}: directory entry loaded results do not change last interactive result inside source`, async () => {
    const output = await typeLines([
      '(make-directory "/tmp/result-entry")',
      '(call-with-output-file "/tmp/result-entry/init.lisp" (lambda (p) (write-string "(set! result-seen _) 123 (set! result-after _)" p)))',
      '(define result-seen #f) (define result-after #f)',
      '77', '(load "/tmp/result-entry")',
      '(list result-seen result-after _)',
    ], { compiled });
    assert.doesNotMatch(output, /error:/u);
    assert.ok(output.includes('(77 77 "/tmp/result-entry")'), output);
  });
}

await check('compiled worker: directory entry compiled-file literal and dynamic loads use initializer context', async () => {
  const output = await typeLines([
    ...setup,
    '(compile-file "/home/literal.lisp") (compile-file "/home/dynamic.lisp")',
    '(list count seen)',
    '(run-file "/home/literal.wasm") (run-file "/home/dynamic.wasm")',
    '(reverse seen)', '(list count (main-module?) (current-load-path))',
  ], { compiled: true });
  assert.doesNotMatch(output, /error:/u);
  assert.ok(output.includes('(0 ())'), output);
  assert.ok(output.includes('("/home/pkg/init.lisp" #f) (sibling #f) (once #f)'), output);
  assert.ok(output.includes('(2 #f #f)'), output);
});

await check('compiled worker: directory entry init.lisp can contain a compiled module, without extension fallback', async () => {
  const output = await typeLines([
    '(make-directory "/home/module-entry")',
    '(call-with-output-file "/home/module-source.lisp" (lambda (p) (write-string "(set! seen (cons (list (current-load-path) (main-module?)) seen))" p)))',
    "(define seen '())",
    '(compile-file "/home/module-source.lisp" :output-file "/home/module-entry/init.lisp")',
    '(list seen (main-module?))',
    '(load "/home/module-entry") (run-file "/home/module-entry")',
    '(reverse seen)', '(list (main-module?) (current-load-path))',
  ], { compiled: true });
  assert.doesNotMatch(output, /error:/u);
  assert.ok(output.includes('(() #f)'), output);
  assert.ok(output.includes('(("/home/module-entry/init.lisp" #f) ("/home/module-entry/init.lisp" #t))'), output);
  assert.ok(output.includes('(#f #f)'), output);
});

await check('compiled worker: directory entry debugger abort removes actual initializer and main frames', async () => {
  const home = new MemoryProvider();
  home.mkdir('/pkg');
  const fd = home.open('/pkg/init.lisp', 2 | 4 | 8);
  home.write(fd, new TextEncoder().encode('(display "before-entry-error\\n") (error "directory-entry-break")'));
  home.close(fd);
  const p = await presentationPrompt(true, { home });
  try {
    await p.type('(run-file "/home/pkg")');
    assert.ok(p.rows().some(row => row.includes('directory-entry-break')), p.rows().join('\n'));
    await p.type('abort');
    await p.type('(list (main-module?) (current-load-path) (current-directory))');
    assert.ok(p.rows().includes('(#f #f "/")'), p.rows().join('\n'));
    assert.equal(home.openHandles, 0);
  } finally { p.close(); }
});

await check('whole compiler: directory entry literal in-place selects actual source and siblings before expansion', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const source = {
    '/home/pkg/init.lisp': '(write (list (current-load-path) (main-module?))) (newline) (load "sibling.lisp")',
    '/home/pkg/sibling.lisp': '(write (list (current-load-path) (main-module?))) (newline)',
  };
  const interp = createCog({
    libRoot: 'lib', write() {},
    isDirectory: path => normalize(path) === '/home/pkg',
    absoluteFilePath: path => normalize(path),
    fileExists: path => normalize(path) in source || (path.startsWith('lib/') && existsSync(join(root, path))),
    readFile: path => {
      const key = normalize(path);
      if (key in source) return source[/** @type {keyof typeof source} */ (key)];
      if (!path.startsWith('lib/')) throw new Error(`unmapped fixture: ${path}`);
      return readFileSync(join(root, path), 'utf8');
    },
  });
  interp.loadFile('lib/compiler/compile.lisp', false);
  const bytes = compile(interp, '(write (load "pkg")) (newline) (write (load "/home/pkg/")) (newline)', '/home/');
  const result = runCompiled(bytes);
  assert.equal(result.status, 0, result.output);
  assert.equal(result.output, '("/home/pkg/init.lisp" #f)\n("/home/pkg/sibling.lisp" #f)\n"/home/pkg"\n("/home/pkg/init.lisp" #f)\n("/home/pkg/sibling.lisp" #f)\n"/home/pkg"\n');
});

await check('reference host API: directory entry loadFile and runFile use the protected callback and unwind', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const interp = createCog({
    libRoot: 'lib', write() {},
    isDirectory: path => normalize(path) === '/pkg',
    absoluteFilePath: path => normalize(path),
    readFile: path => {
      if (path === '/pkg/init.lisp') return '(define seen-path (current-load-path)) (define seen-main (main-module?)) 42';
      if (!path.startsWith('lib/')) throw new Error(`unmapped fixture: ${path}`);
      return readFileSync(join(root, path), 'utf8');
    },
  });
  assert.equal(interp.loadFile('/pkg'), 42n);
  assert.equal(evaluate(interp, 'seen-main').value, false);
  assert.equal(runFile(interp, '/pkg').value, 42n);
  assert.equal(evaluate(interp, 'seen-main').value, true);
  assert.equal(evaluate(interp, '(string=? seen-path "/pkg/init.lisp")').value, true);
  assert.deepEqual(interp.loadDirs, []);
  assert.deepEqual(interp.loadPaths, []);
  assert.deepEqual(interp.loadMain, []);
});

report();
