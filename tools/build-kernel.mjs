/**
 * Build the Rust kernel for `wasm32-unknown-unknown` and copy it to
 * `assets/wasm/wdos-kernel.wasm`, where the paces boot it and compare it to the
 * JavaScript kernel step for step. The site does not ship it.
 *
 * The module is committed, so a checkout and CI need no Rust toolchain: this
 * script is for changing the kernel, not for building the site. It needs
 * `cargo` and the target (`rustup target add wasm32-unknown-unknown`).
 */

import { execFileSync } from 'node:child_process';
import { cp, mkdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TARGET = 'wasm32-unknown-unknown';
const ARTIFACT = join(ROOT, 'kernel', 'target', TARGET, 'release', 'wdos_kernel.wasm');
const COMMITTED = join(ROOT, 'assets', 'wasm', 'wdos-kernel.wasm');

/**
 * Compile the crate and publish the module.
 *
 * @returns {Promise<void>}
 * @throws {Error} when cargo is missing or the build fails
 */
async function main() {
  try {
    execFileSync('cargo', ['--version'], { stdio: 'ignore' });
  } catch {
    throw new Error(
      'cargo is not installed; install Rust and run `rustup target add wasm32-unknown-unknown`',
    );
  }

  execFileSync(
    'cargo',
    [
      'build',
      '--release',
      '--target',
      TARGET,
      '--manifest-path',
      join(ROOT, 'kernel', 'Cargo.toml'),
    ],
    // From the crate, so cargo reads `kernel/.cargo/config.toml` and with it the
    // shadow stack size the kernel's fixed map is built around.
    { cwd: join(ROOT, 'kernel'), stdio: 'inherit' },
  );

  const { size } = await stat(ARTIFACT);
  await mkdir(dirname(COMMITTED), { recursive: true });
  await cp(ARTIFACT, COMMITTED);

  console.log(`kernel: ${TARGET} module, ${size} bytes -> assets/wasm/wdos-kernel.wasm`);
}

main().catch((error) => {
  console.error(`kernel build failed: ${error.message}`);
  process.exitCode = 1;
});
