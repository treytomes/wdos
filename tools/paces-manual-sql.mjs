/**
 * The databases chapter's examples, run as one session at the compiled prompt
 * against Node's own SQLite behind the real `/dev/sql`, and held to the output
 * the chapter says each one prints.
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
import { nodeSql } from './sql-transport.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const chapter = readFileSync(join(ROOT, 'docs/manual/16-databases.md'), 'utf8');

/**
 * The chapter's examples in order: each `lisp` block tagged
 * `;; database-example: <name>`, with the `text` block after it, if the prose
 * says it prints one.
 *
 * @type {{ name: string, source: string, prints: string }[]}
 */
const examples = [];
for (const match of chapter.matchAll(/```lisp\n;; database-example: ([a-z-]+)\n([\s\S]*?)\n```(?:\n\nprints:\n\n```text\n([\s\S]*?)\n```)?/gu)) {
  examples.push({ name: /** @type {string} */ (match[1]), source: /** @type {string} */ (match[2]), prints: match[3] ?? '' });
}

group('databases manual');

await check('all Lisp examples parse, every sql export is explained, and the manual links the chapter', () => {
  for (const block of chapter.matchAll(/```lisp\n([\s\S]*?)\n```/gu)) assert.doesNotThrow(() => readAll(/** @type {string} */ (block[1])));
  const library = readFileSync(join(ROOT, 'lib/sql.lisp'), 'utf8');
  const exported = /\(export\s+([\s\S]*?)\)\)/u.exec(library)?.[1]?.trim().split(/\s+/u) ?? [];
  assert.ok(exported.length > 10, 'the library exports its procedures');
  for (const name of exported) assert.ok(chapter.includes(`\`${name}\``), `the chapter explains ${name}`);
  for (const text of ['compiled', 'browser/PWA', '4 MiB', 'sixteen', 'rolled back', '/mnt/host', 'restore'])
    assert.ok(chapter.includes(text), `the chapter says ${text}`);
  assert.deepEqual(
    examples.map((example) => example.name),
    ['first', 'fields', 'changes', 'values', 'errors', 'transaction', 'locks', 'closing', 'by-hand'],
  );
  assert.ok(readFileSync(join(ROOT, 'docs/manual/README.md'), 'utf8').includes('(16-databases.md)'));
});

await check('every example runs in turn at the compiled prompt and prints what the chapter says', async () => {
  const marker = (/** @type {string} */ name) => `(display "<<${name}>>")\n(newline)\n`;
  const source = examples.map((example) => marker(example.name) + example.source).join('\n') + '\n' + marker('end');
  let output = '';
  let drained = false;
  const queue = ['(begin (run-file "/home/database-demo.lisp") (display ""))'];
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
  const folder = mkdtempSync(join(tmpdir(), 'wdos-sql-manual-'));
  /** @type {Machine | undefined} */
  let machine;
  const sql = nodeSql(folder);
  const seed = COG_LIBRARY.filter((file) => file.startsWith('lib/')).map(
    (file) => /** @type {const} */ ([`/${file}`, readFileSync(join(ROOT, file), 'utf8')]),
  );
  const vfs = createRoot({
    sink: (bytes) => /** @type {Machine} */ (machine).host.printCells(bytes),
    seed: [...SEED_FILES, ...seed, ['/home/database-demo.lisp', source]],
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
    const shown = stripHeader(output);
    for (const [index, example] of examples.entries()) {
      const begin = shown.indexOf(`<<${example.name}>>\n`);
      const next = examples[index + 1]?.name ?? 'end';
      const end = shown.indexOf(`<<${next}>>\n`);
      assert.ok(begin >= 0 && end > begin, `${example.name} ran to its end: ${shown}`);
      const printed = shown.slice(begin + example.name.length + 5, end).replace(/\n$/u, '');
      assert.equal(printed, example.prints, `what ${example.name} printed`);
    }
    assert.equal(sql.open_(), 0, 'every connection the chapter opened is closed');
  } finally {
    await Promise.all(ports.map((port) => port.terminate()));
    rmSync(folder, { recursive: true, force: true });
  }
});

report();
