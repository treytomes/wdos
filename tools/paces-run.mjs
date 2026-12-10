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

const HERE = dirname(fileURLToPath(import.meta.url));

/** The headless pacing modules, in the order the command runs them. @type {string[]} */
const MODULES = [
  'paces.mjs',
  'paces-layers.mjs',
  'paces-compositing.mjs',
  'paces-reactivity.mjs',
  'paces-input.mjs',
  'paces-glyphs.mjs',
  'paces-tiles.mjs',
  'paces-pwa.mjs',
  'paces-os.mjs',
  'paces-path.mjs',
  'paces-vfs.mjs',
  'paces-host.mjs',
  'paces-net.mjs',
  'paces-db.mjs',
  'paces-picked.mjs',
  'paces-opfs.mjs',
  'paces-lisp.mjs',
  'paces-lisp-compile.mjs',
  'paces-cog.mjs',
  'paces-cog-kernel.mjs',
  'paces-wasm.mjs',
  'paces-tauri-env.mjs',
];

if (process.argv.includes('--browser')) {
  await import('./paces-browser.mjs');
} else {
  for (const module of MODULES) {
    const result = spawnSync(process.execPath, [join(HERE, module)], { stdio: 'inherit' });
    if (result.error) {
      console.error(`paces: could not run ${module}: ${result.error.message}`);
      process.exitCode = 1;
      break;
    }
    if (result.status !== 0) {
      process.exitCode = result.status ?? 1;
      break;
    }
  }
}
