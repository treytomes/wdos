/** Real console cells during a suspended download; no external network. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TextDisplay } from '../src/display/text.js';
import { COG_LIBRARY, createCogKernel } from '../src/cog/kernel.js';
import { SEED_FILES } from '../src/cog/programs.js';
import { createRoot } from '../src/fs/root.js';
import { Machine } from '../src/os/index.js';
import { compiledKernel, typeLines } from './cog-transcripts.mjs';
import { APP_CONFIG } from './app-config.mjs';
import { ATLAS, check, group, makeKeyboard, pageOf, report } from './paces-fixtures.mjs';

group('wget progress');
for (const compiled of [false, true]) {
  await check(`${compiled ? 'compiled' : 'reference'} progress formats known/unknown sizes without inventing percentages`, async () => {
    const output = await typeLines([
      "(require 'net)",
      '(%net-progress-text 1024 4096 200 \'downloading 80)',
      '(%net-progress-text 1024 #f 200 \'downloading 80)',
      '(%net-progress-text 0 0 0 \'done 12)',
      '(%net-progress-text 1024 4096 200 \'failed 80)',
    ], { compiled, lib: true });
    assert.ok(!output.includes('error:'), output);
    assert.ok(output.includes('25% [=====>'), output);
    assert.ok(output.includes('1.0 KiB / 4.0 KiB  5.0 KiB/s  ETA 0s'), output);
    assert.ok(output.includes('1.0 KiB  5.0 KiB/s  (size unknown)'), output);
    assert.ok(output.includes('100%  0 B  0 B/s  done (0.0s)'), output);
    assert.ok(output.includes('Failed: 1.0 KiB received'), output);
  });

  for (const variant of ['known', 'unknown', 'failed', 'broken', 'quiet']) {
    await check(`${compiled ? 'compiled' : 'reference'} ${variant}: connecting is visible before head, live cells update and prompt follows`, async () => {
      const keyboard = makeKeyboard();
      const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
      text.layout(pageOf(640, 120));
      let drained = false;
      let clock = 0;
      const quiet = variant === 'quiet';
      const queue = [
        quiet ? "(require 'net)" : '(display "")',
        quiet ? '(parameterize ((net-progress #f)) (wget "http://localhost/progress.bin"))'
          : '(wget "http://localhost/progress.bin")',
      ];
      text.input = () => {
        const line = queue.shift();
        if (line !== undefined) return Promise.resolve(/** @type {any} */ (line));
        drained = true;
        return new Promise(() => {});
      };
      /** @type {(head: import('../src/fs/providers/net.js').Head) => void} */
      let sendHead = () => {};
      const head = new Promise(resolve => { sendHead = resolve; });
      /** @type {Array<(bytes: Uint8Array | null) => void>} */
      const readers = [];
      /** @type {(error: Error) => void} */
      let failBody = () => {};
      let cancelled = false;
      let requested = false;
      /** @type {Machine | undefined} */
      let machine;
      const seed = COG_LIBRARY.filter(file => file.startsWith('lib/')).map(file =>
        /** @type {const} */ ([`/${file}`, readFileSync(file, 'utf8')]));
      const vfs = createRoot({
        seed: [...SEED_FILES, ...seed],
        sink: bytes => /** @type {Machine} */ (machine).host.printCells(bytes),
        net: { stream: () => {
          requested = true;
          return {
            head, next: () => new Promise((resolve, reject) => { readers.push(resolve); failBody = reject; }),
            cancel() { cancelled = true; for (const read of readers.splice(0)) read(null); },
          };
        } },
      });
      /** @type {import('../src/wasm/repl-worker-kernel.js').WorkerPort[]} */
      const ports = [];
      machine = new Machine({ terminal: text, vfs, now: () => clock,
        kernel: compiled ? compiledKernel(true, ports) : createCogKernel({
          config: APP_CONFIG, readLib: path => readFileSync(path.replace(/^\//u, ''), 'utf8'),
        }) });
      const rows = () => Array.from({ length: text.rows }, (_, row) =>
        Array.from({ length: text.cols }, (_, col) => text.cell(col, row)).join('').trimEnd());
      /** @param {() => boolean} done progress predicate */
      const advance = async done => {
        for (const start = Date.now(); !done() && Date.now() - start < 10000;) {
          machine?.tick();
          await new Promise(resolve => setTimeout(resolve, 1));
        }
        assert.ok(done(), rows().join('\n'));
      };
      machine.boot();
      try {
        if (!quiet) {
          await advance(() => rows().some(row => row.startsWith('Connecting...')));
          assert.ok(!rows().some(row => row.includes('done')));
        } else {
          // A quiet download still reaches the host; no status cells are drawn.
          await advance(() => requested);
        }
        sendHead({ status: variant === 'failed' ? 404 : 200,
          headers: variant === 'known' ? { 'content-length': '4096' } : {} });
        if (variant === 'failed') {
          await advance(() => drained);
          assert.ok(rows().some(row => row.startsWith('Failed: 0 B')));
          assert.ok(rows().some(row => row.includes('HTTP status')));
          assert.ok(cancelled);
          assert.ok(!rows().some(row => row.includes('100%')));
        } else {
          await advance(() => readers.length > 0);
          if (!quiet) await advance(() => rows().some(row =>
            variant === 'known' ? row.startsWith('0%') : row.includes('size unknown')));
          clock = 200;
          readers.shift()?.(new Uint8Array(1024));
          await advance(() => readers.length > 0);
          if (!quiet) {
            await advance(() => rows().some(row =>
              variant === 'known' ? row.startsWith('25%') : row.includes('1.0 KiB')));
            const status = rows().filter(row => row.includes('KiB'));
            assert.equal(status.length, 1, rows().join('\n'));
            assert.ok(!status[0]?.includes('Connecting'), rows().join('\n'));
            // Resize while waiting; subsequent repaint must query live cells.
            text.layout(pageOf(320, 120));
          }
          if (variant === 'broken') {
            failBody(new Error('broken response'));
            await advance(() => drained);
            assert.ok(rows().some(row => row.startsWith('Failed: 1.0 KiB')), rows().join('\n'));
            assert.ok(!rows().some(row => row.includes('100%')), rows().join('\n'));
            assert.ok(cancelled);
          } else {
            clock = 400;
            readers.shift()?.(new Uint8Array(1024));
            await advance(() => readers.length > 0);
            if (!quiet) await advance(() => rows().some(row =>
              variant === 'known' ? row.startsWith('50%') : row.includes('2.0 KiB')));
            clock = 600;
            readers.shift()?.(new Uint8Array(2048));
            await advance(() => readers.length > 0);
            readers.shift()?.(null);
            await advance(() => drained);
            if (!quiet) assert.ok(rows().some(row => row.startsWith('100%') && row.includes('done')), rows().join('\n'));
            else assert.ok(!rows().some(row => /Connecting|size unknown|100%|done/u.test(row)), rows().join('\n'));
            assert.ok(!cancelled);
          }
        }
        const final = rows().filter(Boolean);
        assert.ok(final.at(-1)?.endsWith('>'), final.join('\n'));
        assert.equal(text.column, (final.at(-1)?.length ?? 0) + 1);
        assert.deepEqual(text.color, { r: 170, g: 170, b: 170, a: 255 });
        assert.equal(text.inverse, false);
      } finally {
        sendHead({ status: 500 });
        for (const read of readers.splice(0)) read(null);
        await Promise.all(ports.map(port => port.terminate()));
      }
    });
  }
}
report();
