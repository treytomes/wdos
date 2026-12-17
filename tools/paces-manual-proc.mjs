/**
 * The host programs chapter's examples, run as one session at the compiled
 * prompt behind the real `/dev/proc`, with a `sort` written in Node standing in
 * for the computer's, and held to the output the chapter says each one prints.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAll } from '../src/cog/reader.js';
import { COG_LIBRARY } from '../src/cog/kernel.js';
import { SEED_FILES } from '../src/cog/programs.js';
import { createRoot } from '../src/fs/root.js';
import { Machine } from '../src/os/index.js';
import { compiledKernel } from './cog-transcripts.mjs';
import { stripHeader } from './app-config.mjs';
import { check, group, report } from './paces-fixtures.mjs';
import { SORT, nodeProc } from './proc-transport.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const chapter = readFileSync(join(ROOT, 'docs/manual/17-host-programs.md'), 'utf8');

/**
 * The chapter's examples in order: each `lisp` block tagged
 * `;; program-example: <name>`, with the `text` block after it, if the prose
 * says it prints one.
 *
 * @type {{ name: string, source: string, prints: string }[]}
 */
const examples = [];
for (const match of chapter.matchAll(/```lisp\n;; program-example: ([a-z-]+)\n([\s\S]*?)\n```(?:\n\nprints:\n\n```text\n([\s\S]*?)\n```)?/gu)) {
  examples.push({ name: /** @type {string} */ (match[1]), source: /** @type {string} */ (match[2]), prints: match[3] ?? '' });
}

group('host programs manual');

await check('all Lisp examples parse, every proc export is explained, and the manual links the chapter', () => {
  for (const block of chapter.matchAll(/```lisp\n([\s\S]*?)\n```/gu)) assert.doesNotThrow(() => readAll(/** @type {string} */ (block[1])));
  const library = readFileSync(join(ROOT, 'lib/proc.lisp'), 'utf8');
  const exported = /\(export\s+([\s\S]*?)\)\)/u.exec(library)?.[1]?.trim().split(/\s+/u) ?? [];
  assert.ok(exported.length > 8, 'the library exports its procedures');
  for (const name of exported) assert.ok(chapter.includes(`\`${name}\``) || chapter.includes(`\`(${name} `), `the chapter explains ${name}`);
  for (const text of ['compiled', 'browser/PWA', 'Allow', 'programs.json', 'PATH', 'no shell', 'host+O', '4 MiB', 'sixteen', 'killed', 'restore'])
    assert.ok(chapter.includes(text), `the chapter says ${text}`);
  assert.deepEqual(
    examples.map((example) => example.name),
    ['first', 'files', 'failing', 'refused', 'process', 'kill', 'by-hand'],
  );
  assert.ok(readFileSync(join(ROOT, 'docs/manual/README.md'), 'utf8').includes('(17-host-programs.md)'));
});

await check('every example runs in turn at the compiled prompt and prints what the chapter says', async () => {
  const marker = (/** @type {string} */ name) => `(display "<<${name}>>")\n(newline)\n`;
  const source = examples.map((example) => marker(example.name) + example.source).join('\n') + '\n' + marker('end');
  // What the examples leave behind, read after the session.
  const after = '(display (list "WHY" why))\n(newline)\n(display (list "REFUSAL" refusal))\n(newline)\n(display (list "LEFT" (directory-list "/dev/proc")))\n(newline)\n';
  let output = '';
  let drained = false;
  const queue = ['(begin (run-file "/home/program-demo.lisp") (display ""))'];
  const terminal = {
    canInput: true,
    column: 0,
    row: 0,
    /** @param {string} text */
    print(text) {
      output += text;
    },
    clear() {},
    input() {
      const line = queue.shift();
      if (line !== undefined) return Promise.resolve(line);
      drained = true;
      return new Promise(() => {});
    },
  };
  const folder = mkdtempSync(join(tmpdir(), 'wdos-proc-manual-'));
  /** @type {Machine | undefined} */
  let machine;
  const proc = nodeProc({ sort: SORT }, folder);
  // /home is a memory tree here, so the start folder is brought up to date
  // with it before each start, as /home's folder on disk is in the app.
  const start = proc.start;
  /** @type {import('../src/os/native.js').ProcTransport} */
  const transport = {
    ...proc,
    async start(program, args, input, closeInput) {
      const vfs = /** @type {import('../src/fs/vfs.js').Vfs} */ (root);
      const listing = await vfs.open('/home', 1);
      const buffer = new Uint8Array(256);
      for (let index = 0; ; index += 1) {
        const count = await vfs.scan(listing, index, buffer);
        if (count <= 0) break;
        const name = new TextDecoder().decode(buffer.subarray(0, count));
        if (!name.endsWith('.txt')) continue;
        const file = await vfs.open(`/home/${name}`, 1);
        /** @type {number[]} */
        const bytes = [];
        for (;;) {
          const read = await vfs.read(file, buffer);
          if (read <= 0) break;
          bytes.push(...buffer.subarray(0, read));
        }
        await vfs.close(file);
        const { writeFileSync } = await import('node:fs');
        writeFileSync(join(folder, name), Uint8Array.from(bytes));
      }
      await vfs.close(listing);
      return start(program, args, input, closeInput);
    },
  };
  const seed = COG_LIBRARY.filter((file) => file.startsWith('lib/')).map(
    (file) => /** @type {const} */ ([`/${file}`, readFileSync(join(ROOT, file), 'utf8')]),
  );
  const root = createRoot({
    sink: (bytes) => /** @type {Machine} */ (machine).host.printCells(bytes),
    seed: [...SEED_FILES, ...seed, ['/home/program-demo.lisp', source + after]],
    proc: transport,
  });
  /** @type {import('../src/wasm/repl-worker-kernel.js').WorkerPort[]} */
  const ports = [];
  machine = new Machine({ terminal, vfs: root, kernel: compiledKernel(true, ports) });
  machine.boot();
  try {
    const begun = Date.now();
    while (!drained && machine.status === 'running' && Date.now() - begun < 60000) {
      machine.tick();
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    assert.ok(drained, output);
    const shown = stripHeader(output);
    for (const [index, example] of examples.entries()) {
      const begin = shown.indexOf(`<<${example.name}>>\n`);
      const next = examples[index + 1]?.name ?? 'end';
      const end = shown.indexOf(`<<${next}>>\n`);
      assert.ok(begin >= 0 && end > begin, `${example.name} ran to its end: ${shown}`);
      const printed = shown.slice(begin + example.name.length + 5, end).replace(/\n$/u, '');
      assert.equal(printed, example.prints, `what ${example.name} printed`);
    }
    assert.ok(shown.includes('(WHY run-program: sort exited with 2: The system cannot find the file specified.)'), shown);
    assert.ok(shown.includes('(REFUSAL run-program: hostname: hostname is not allowed to run (see programs.json))'), shown);
    assert.ok(shown.includes('(LEFT (clone))'), `every run the chapter started was let go: ${shown}`);
    assert.equal(proc.running(), 0, 'no program is left running');
  } finally {
    await Promise.all(ports.map((port) => port.terminate()));
    rmSync(folder, { recursive: true, force: true });
  }
});

report();
