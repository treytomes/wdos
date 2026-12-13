/**
 * Launch Cargo Tauri with a host-clean dynamic-linker environment.
 *
 * A Snap-launched terminal exports Snap paths that break a system Tauri app in
 * two ways: `LD_PRELOAD`/`LD_LIBRARY_PATH` can inject Snap's old `libpthread`
 * directly, while `GTK_PATH`/`GIO_MODULE_DIR` make GTK load Snap's `gail` and
 * `atk-bridge` modules, which pull the same library in as a dependency. Either
 * route fails with `__libc_pthread_init` / GLIBC_PRIVATE symbol lookup errors
 * before any application code runs. Filter Snap paths out for the child only;
 * the rest of the environment, including legitimate library paths, is left.
 *
 * `dev` also serves `dist/` itself, through `tools/dev-server.mjs`, which sends
 * the COOP and COEP headers the built app's `app.security.headers` send: the
 * Tauri CLI's built-in dev server sends neither, so the page it served was not
 * cross-origin isolated and the compiled REPL's worker could not start there.
 */

import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startDevServer } from './dev-server.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);

/** Colon-separated paths that can bring Snap libraries into the app. */
const PATH_LISTS = /** @type {const} */ ([
  'LD_LIBRARY_PATH',
  'XDG_DATA_DIRS',
  'XDG_CONFIG_DIRS',
]);

/** Whitespace-separated libraries the dynamic linker preloads. */
const PRELOAD = 'LD_PRELOAD';

/** Single paths that make GTK or GLib load modules from a Snap package. */
const SNAP_PATHS = /** @type {const} */ ([
  'GTK_PATH',
  'GIO_MODULE_DIR',
  'GTK_EXE_PREFIX',
  'GTK_IM_MODULE_FILE',
  'LOCPATH',
  'GSETTINGS_SCHEMA_DIR',
]);

/**
 * Drop entries that point into `/snap` and rejoin the rest. An empty result is
 * deleted rather than left as an empty string, which some loaders treat
 * differently from an unset variable.
 *
 * @param {NodeJS.ProcessEnv} env the environment to copy and clean
 * @param {string} name variable to filter
 * @param {string | RegExp} separator entry separator
 * @param {string} joiner string used to rejoin kept entries
 * @returns {void}
 */
function filterEntries(env, name, separator, joiner) {
  const value = env[name];
  if (value === undefined) return;
  const kept = value.split(separator).filter((entry) => entry !== '' && !entry.includes('/snap/'));
  if (kept.length === 0) delete env[name];
  else env[name] = kept.join(joiner);
}

/**
 * Return an environment safe for a system Tauri app launched from a Snap
 * terminal. Only Snap-provided paths are removed; everything else is kept.
 *
 * @param {NodeJS.ProcessEnv} env the environment to copy and clean
 * @returns {NodeJS.ProcessEnv} a new environment without Snap overrides
 */
export function cleanEnv(env) {
  /** @type {NodeJS.ProcessEnv} */
  const cleaned = { ...env };
  for (const name of PATH_LISTS) filterEntries(cleaned, name, ':', ':');
  filterEntries(cleaned, PRELOAD, /\s+/, ' ');
  for (const name of SNAP_PATHS) {
    if (cleaned[name]?.includes('/snap/')) delete cleaned[name];
  }
  return cleaned;
}

/**
 * Run `cargo tauri <mode> [args]` and forward its exit status. The arguments
 * pass through, so `npm run tauri:build -- --debug --no-bundle` builds the
 * window `tools/tauri-check.mjs` checks.
 *
 * In `dev`, `dist/` is served by `tools/dev-server.mjs`, and the window is sent
 * to it with `build.devUrl` instead of the CLI's built-in server, so its page is
 * cross-origin isolated as the built app's is. `--no-dev-server` leaves the
 * serving to whoever asked for that.
 *
 * Rustup puts `cargo` in `~/.cargo/bin`, which a shell started before it was
 * installed, or one that never read the profile that adds it, does not have on
 * its `PATH`; it is added at the end here, so a `cargo` already found wins.
 *
 * @param {'dev' | 'build'} mode Tauri command to run
 * @param {string[]} args more arguments for `cargo tauri`
 * @returns {Promise<void>} settled once `cargo tauri` has exited
 */
async function main(mode, args) {
  const env = cleanEnv(process.env);
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  env[pathKey] = [env[pathKey], join(homedir(), '.cargo', 'bin')].filter(Boolean).join(delimiter);

  const serveDev = mode === 'dev' && !args.includes('--no-dev-server');
  const dev = serveDev ? await startDevServer({ dir: join(ROOT, 'dist'), log: true }) : null;
  if (dev !== null) {
    console.error(`tauri dev: serving dist/ at ${dev.url}, cross-origin isolated`);
    args.push('--config', JSON.stringify({ build: { devUrl: dev.url } }));
  }

  const child = spawn('cargo', ['tauri', mode, ...args], {
    cwd: ROOT,
    env,
    stdio: 'inherit',
  });

  child.on('error', (error) => {
    console.error(`tauri ${mode}: could not start cargo: ${error.message}`);
    process.exitCode = 1;
  });
  child.on('close', (code, signal) => {
    if (dev !== null) void dev.close();
    if (code !== null) process.exitCode = code;
    else if (signal !== null) process.exitCode = 128 + (signal === 'SIGKILL' ? 9 : 2);
  });

  for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM'])) {
    process.on(signal, () => {
      child.kill(signal);
    });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  if (mode !== 'dev' && mode !== 'build') {
    console.error('usage: node tools/tauri.mjs <dev|build> [cargo tauri arguments]');
    process.exitCode = 2;
  } else {
    main(mode, process.argv.slice(3)).catch((error) => {
      console.error(`tauri ${mode}: ${error instanceof Error ? error.message : error}`);
      process.exitCode = 1;
    });
  }
}
