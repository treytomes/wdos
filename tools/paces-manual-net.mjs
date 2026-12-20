/** The network manual's examples and explicit capability gaps. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAll } from '../src/cog/reader.js';
import { createRoot } from '../src/fs/root.js';
import { Machine } from '../src/os/index.js';
import { compiledKernel, typeLines } from './cog-transcripts.mjs';
import { stripHeader } from './app-config.mjs';
import { check, group, report } from './paces-fixtures.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const chapter = readFileSync(join(ROOT, 'docs/manual/13-network-resources.md'), 'utf8');
const blocks = [...chapter.matchAll(/```lisp\n([\s\S]*?)\n```/gu)].map(match => /** @type {string} */ (match[1]));
const examples = new Map(blocks.flatMap(block => {
  const name = /^;; network-example: ([a-z-]+)/u.exec(block)?.[1];
  return name ? [[name, block]] : [];
}));

group('network manual');

await check('all Lisp examples parse and every net export is explained', () => {
  for (const block of blocks) assert.doesNotThrow(() => readAll(block));
  const library = readFileSync(join(ROOT, 'lib/net.lisp'), 'utf8');
  const exported = /\(export\s+([\s\S]*?)\)\)/u.exec(library)?.[1]?.trim().split(/\s+/u) ?? [];
  assert.ok(exported.length > 0);
  for (const name of exported) assert.ok(chapter.includes(name), `chapter documents ${name}`);
  for (const text of ['compiled', 'reference evaluator', 'browser/PWA', '4 MiB', 'sixteen',
                     'UTF-8', 'ZIP', 'WebSocket', 'Buffered uploads', 'retry', 'Host+C'])
    assert.ok(chapter.includes(text), `chapter explains ${text}`);
  assert.ok(readFileSync(join(ROOT, 'docs/manual/README.md'), 'utf8').includes('(13-network-resources.md)'));
  assert.ok(readFileSync(join(ROOT, 'docs/manual/03-files-and-directories.md'), 'utf8').includes('(13-network-resources.md)'));
});

await check('compiled HTTP, JSON, model stream, cleanup and text download examples run through /dev/net', async () => {
  const names = ['helpers', 'get-text', 'get-json', 'model-stream', 'timeout', 'errors', 'download', 'connection'];
  for (const name of names) assert.ok(examples.has(name), `executable example ${name}`);
  const source = names.map(name => examples.get(name)).join('\n') + `
    (display "saved: ")
    (call-with-input-file "/home/message.download"
      (lambda (port) (display (read-line port))))
    (newline)
    (display "shorthand-gap: ")
    (display (guard (e (#t (if (string-search (error-object-message e) "invalid path or name") #t #f)))
      (call-with-input-file "/dev/net/127.0.0.1:8080/message.txt" read-line)
      #f))
    (newline)
  `;
  /** @type {import('../src/fs/providers/net.js').NetRequest[]} */
  const requests = [];
  let output = '';
  let drained = false;
  const queue = ['(begin (run-file "/home/network-chapter.lisp") (display ""))'];
  const terminal = {
    canInput: true, column: 0, row: 0,
    /** @param {string} text */
    print(text) { output += text; },
    clear() {},
    input() {
      const line = queue.shift();
      if (line !== undefined) return Promise.resolve(line);
      drained = true;
      return new Promise(() => {});
    },
  };
  /** @type {Machine | undefined} */
  let machine;
  const vfs = createRoot({
    sink: bytes => /** @type {Machine} */ (machine).host.printCells(bytes),
    net: async request => {
      requests.push(request);
      if (request.url === 'http://localhost:11434/api/generate')
        return { status: 200, headers: { 'content-type': 'application/x-ndjson' },
          body: '{"response":"Hello","done":false}\n{"response":" network","done":false}\n{"response":"","done":true}\n' };
      if (request.url === 'http://127.0.0.1:8080/data.json')
        return { status: 200, headers: { 'content-type': 'application/json' }, body: '{"name":"wdos","version":1}' };
      if (request.url === 'http://127.0.0.1:8080/message.txt')
        return { status: 200, headers: { 'content-type': 'text/plain' }, body: 'Hello from the network.\n' };
      return { status: 404, headers: { 'content-type': 'text/plain' }, body: 'missing resource' };
    },
    seed: [['/lib/net.lisp', readFileSync(join(ROOT, 'lib/net.lisp'), 'utf8')],
           ['/home/network-chapter.lisp', source]],
  });
  /** @type {import('../src/wasm/repl-worker-kernel.js').WorkerPort[]} */
  const ports = [];
  machine = new Machine({ terminal, vfs, kernel: compiledKernel(false, ports) });
  machine.boot();
  try {
    const start = Date.now();
    while (!drained && machine.status === 'running' && Date.now() - start < 60000) {
      machine.tick();
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    assert.ok(drained, output);
    assert.equal(stripHeader(output), [
      '> HTTP 200; type text/plain',
      'Hello from the network.',
      '',
      'wdos',
      'Hello network',
      'wdos',
      'Request failed: HTTP 404: missing resource',
      'Text download completed.',
      '200 OK',
      'Hello from the network.',
      'saved: Hello from the network.',
      'shorthand-gap: #t',
      '> ',
    ].join('\n'));
    const post = requests.find(request => request.method === 'POST');
    assert.ok(post);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(post.body)), {
      model: 'llama3', prompt: 'Why is the sky blue? One sentence.', stream: true,
    });
    assert.ok(post.headers?.some(([name, value]) => name === 'content-type' && value === 'application/json'));
    assert.equal(post.timeout_ms, 300000);
    assert.ok(requests.some(request => request.timeout_ms === 30000));
  } finally {
    await Promise.all(ports.map(port => port.terminate()));
  }
});

await check('redirect parameter runs in both VMs and defaults to unchanged following', async () => {
  for(const compiled of [false,true]) {
    /** @type {import('../src/fs/providers/net.js').NetRequest[]} */
    const requests = [];
    const request = Object.assign(async (/** @type {import('../src/fs/providers/net.js').NetRequest} */ r)=>{
      requests.push(r);return {status:200,body:'ok'};
    },{redirectError:true});
    const vfs=createRoot({net:request,seed:[['/lib/net.lisp',readFileSync(join(ROOT,'lib/net.lisp'),'utf8')]]});
    const source=`(require 'net)
(unless (eq? (net-redirect) 'follow) (error "redirect default"))
(parameterize ((net-redirect 'error))
  (let ((r (net-request/binary "GET" "https://example.com/")))
    (close-port (net-response-body r))))
(let ((r (net-request "GET" "https://example.com/"))) (close-port (net-response-body r)))
(unless (guard (e ((error-object? e) #t))
  (parameterize ((net-redirect 'invalid)) (net-request "GET" "https://example.com/")) #f)
  (error "redirect validation"))
(unless (eq? (net-redirect) 'follow) (error "redirect restoration"))
(display "REDIRECT_VM_OK") (newline)
`;
    const text=await typeLines(['(run-file "/home/net-redirect-check.lisp")'],{compiled,vfs,
      files:{'/home/net-redirect-check.lisp':source}});
    assert.ok(!text.includes('error:'),text);assert.ok(text.includes('REDIRECT_VM_OK'),text);
    assert.equal(requests.length,2);
    assert.equal(requests[0]?.redirect,'error');assert.equal(requests[1]?.redirect,undefined);
  }
});

report();
