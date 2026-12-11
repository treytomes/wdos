/**
 * Build the Rust kernel for `wasm32-unknown-unknown` and copy it to
 * `assets/wasm/wdos-kernel.wasm`, where the page boots it and the paces compare
 * it to the JavaScript reference step for step.
 *
 * Before compiling, the standard library is generated from `src/lisp/library.js`
 * into `kernel/src/library.rs`, so the Lisp a machine with no `/bin` evaluates is
 * the same text the file has, not a copy that can drift.
 *
 * The module is committed, so a checkout and CI need no Rust toolchain: this
 * script is for changing the kernel, not for building the site. It needs
 * `cargo` and the target (`rustup target add wasm32-unknown-unknown`).
 */

import { execFileSync } from 'node:child_process';
import { cp, mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TARGET = 'wasm32-unknown-unknown';
const ARTIFACT = join(ROOT, 'kernel', 'target', TARGET, 'release', 'wdos_kernel.wasm');
const COMMITTED = join(ROOT, 'assets', 'wasm', 'wdos-kernel.wasm');
const LIBRARY = join(ROOT, 'src', 'lisp', 'library.js');
const LIBRARY_RS = join(ROOT, 'kernel', 'src', 'library.rs');

/**
 * Generate the kernel's copy of the standard library, as the byte string Rust
 * wants: the same text `library.js` hands a machine, escaped one byte at a time.
 *
 * @returns {Promise<void>}
 */
async function writeLibrary() {
  // A URL, not a path: on Windows `import` refuses a drive letter.
  const { STANDARD_LIBRARY } = await import(pathToFileURL(LIBRARY).href);
  let body = '';
  for (const byte of Buffer.from(STANDARD_LIBRARY, 'utf8')) {
    if (byte === 0x5c) body += '\\\\';
    else if (byte === 0x22) body += '\\"';
    else if (byte === 0x0a) body += '\\n';
    else if (byte === 0x09) body += '\\t';
    else if (byte === 0x0d) body += '\\r';
    else if (byte >= 0x20 && byte < 0x7f) body += String.fromCharCode(byte);
    else body += `\\x${byte.toString(16).padStart(2, '0')}`;
  }

  const source = `//! The standard library, as the text \`src/lisp/library.js\` hands a machine whose
//! \`/bin\` is missing: the same programs, so a machine always has one library.
//!
//! Generated from that module by \`tools/build-kernel.mjs\`; edit the Lisp there.

/// The library's source, one program after another.
pub const STANDARD_LIBRARY: &[u8] = b"${body}";
`;
  await writeFile(LIBRARY_RS, source);
  console.log(`library: ${STANDARD_LIBRARY.length} bytes -> kernel/src/library.rs`);
}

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

  await writeLibrary();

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
