#!/usr/bin/env node
/**
 * The entry behind `npm run paces`.
 *
 * Headless: runs each pacing module in its own process, in order, and stops at
 * the first failure — exactly the shell chain this replaced.
 *
 * `--browser`: serves the visible pacing page and opens it instead.
 */

import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { paceDuration, parsePaceOptions } from './paces-options.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

/** The headless pacing modules, in the order the command runs them. @type {string[]} */
const MODULES = [
  'paces-runner.mjs',
  'paces-sdd.mjs',
  'paces.mjs',
  'paces-layers.mjs',
  'paces-compositing.mjs',
  'paces-reactivity.mjs',
  'paces-input.mjs',
  'paces-editor-tokens.mjs',
  'paces-prompt-presentation.mjs',
  'paces-glyphs.mjs',
  'paces-tiles.mjs',
  'paces-config.mjs',
  'paces-pwa.mjs',
  'paces-view-controls.mjs',
  'paces-window-exit.mjs',
  'paces-os.mjs',
  'paces-path.mjs',
  'paces-vfs.mjs',
  'paces-ls-metadata.mjs',
  'paces-permissions.mjs',
  'paces-host-js.mjs',
  'paces-host-map.mjs',
  'paces-console.mjs',
  'paces-console-ui.mjs',
  'paces-edit.mjs',
  'paces-console-view.mjs',
  'paces-text.mjs',
  'paces-clipboard.mjs',
  'paces-repl-clipboard.mjs',
  'paces-toast.mjs',
  'paces-pointer.mjs',
  'paces-input-integration.mjs',
  'paces-frame.mjs',
  'paces-page-size.mjs',
  'paces-graphics.mjs',
  'paces-display-demo.mjs',
  'paces-host.mjs',
  'paces-net.mjs',
  'paces-manual-net.mjs',
  'paces-manual-sql.mjs',
  'paces-manual-proc.mjs',
  'paces-binary.mjs',
  'paces-shared-libraries.mjs',
  'paces-hash.mjs',
  'paces-inflate.mjs',
  'paces-zip-library.mjs',
  'paces-zip.mjs',
  'paces-extraction.mjs',
  'paces-wget-progress.mjs',
  'paces-audio.mjs',
  'paces-audio-stream.mjs',
  'paces-audio-synth.mjs',
  'paces-sfx.mjs',
  'paces-bfxr.mjs',
  'paces-games.mjs',
  'paces-launchers.mjs',
  'paces-db.mjs',
  'paces-sql.mjs',
  'paces-proc.mjs',
  'paces-arrivals.mjs',
  'paces-disk.mjs',
  'paces-opfs.mjs',
  'paces-cog.mjs',
  'paces-color.mjs',
  'paces-pretty.mjs',
  'paces-xml.mjs',
  'paces-raster.mjs',
  'paces-svg.mjs',
  'paces-tiled.mjs',
  'paces-main-module.mjs',
  'paces-directory-entry.mjs',
  'paces-tilde-home.mjs',
  'paces-cog-kernel.mjs',
  'paces-cli.mjs',
  'paces-application.mjs',
  'paces-examples.mjs',
  'paces-wasm.mjs',
  'paces-vscode-ext.mjs',
  'paces-tauri-env.mjs',
];

const HELP = `Usage: npm run paces -- [options]
  --module NAME   Run one module (repeat to select several; see --list).
  --check TEXT    Run checks whose full label contains TEXT, ignoring case.
  --timing        Show the ten slowest checks per module and module rankings.
  --list          List module names without running them.
  --browser       Run the visible browser checks (optional --port NUMBER).
  --help          Show this help.

Without filters, every headless module runs in order, stopping on failure.
Example: npm run paces -- --module cog-kernel --check "last interactive result" --timing`;

try {
  const options = parsePaceOptions(process.argv.slice(2));
  // Accept the listed short name, or its filename, but reject typos before
  // starting any process. Registry order and deduplication stay unchanged.
  const selected = options.modules.length === 0 ? MODULES : MODULES.filter((module) =>
    options.modules.some((name) => name === module || name === module.replace(/^paces-?/u, '').replace(/\.mjs$/u, '') ||
      (module === 'paces.mjs' && name === 'display')));
  for (const name of options.modules) {
    if (!selected.some((module) => name === module || name === module.replace(/^paces-?/u, '').replace(/\.mjs$/u, '') ||
      (module === 'paces.mjs' && name === 'display'))) throw new Error(`unknown pace module: ${name} (see --list)`);
  }
  if (options.help) console.log(HELP);
  else if (options.list) {
    for (const module of selected) console.log(module === 'paces.mjs' ? 'display' : module.slice(6, -4));
  } else if (options.browser) await import('./paces-browser.mjs');
  else {
    const args = [
      ...(options.check === null ? [] : ['--check', options.check]),
      ...(options.timing ? ['--timing'] : []),
    ];
    const start = performance.now();
    /** @type {Array<{ module: string, ms: number }>} */
    const timings = [];
    let matched = false;
    for (const module of selected) {
      console.log(`\npaces: running ${module}`);
      const before = performance.now();
      const result = spawnSync(process.execPath, [join(HERE, module), ...args], { stdio: 'inherit' });
      const ms = performance.now() - before;
      timings.push({ module, ms });
      console.log(`paces: ${module} finished in ${paceDuration(ms)}`);
      if (result.error) {
        console.error(`paces: could not run ${module}: ${result.error.message}`);
        process.exitCode = 1;
        break;
      }
      if (result.status === 2 && options.check !== null) continue;
      matched = true;
      if (result.status !== 0) {
        console.error(result.signal !== null
          ? `paces: ${module} terminated by ${result.signal}`
          : `paces: ${module} exited with status ${result.status}`);
        process.exitCode = result.status ?? 1;
        break;
      }
    }
    if (!matched && options.check !== null && !process.exitCode) {
      console.error(`paces: no checks matched ${JSON.stringify(options.check)} in the selected modules`);
      process.exitCode = 1;
    }
    console.log(`\npaces: ${timings.length} module(s), ${paceDuration(performance.now() - start)} total`);
    if (options.timing) {
      console.log('module timings (wall time, including imports and setup):');
      for (const result of [...timings].sort((a, b) => b.ms - a.ms)) {
        console.log(`  ${paceDuration(result.ms).padStart(10)}  ${result.module}`);
      }
    }
  }
} catch (error) {
  console.error(`paces: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
