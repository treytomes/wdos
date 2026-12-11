/**
 * Assemble the site into dist/: the page and its entry point, the modules they
 * import, and the generated font atlas.
 *
 * The layout mirrors the repository, so `import './src/display/index.js'` works
 * both from dist/ and when serving the repository root. The compiled kernel is
 * shipped beside the page, because the page boots it: the module is fetched once
 * and precached with the rest of the shell. The page's kernel is that module
 * alone: the Lisp prompt is compiled, so there is no page-side Lisp runtime.
 */

import { cp, mkdir, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(root, 'dist');
const atlasPng = join(root, 'assets/fonts/cp437-8x12.atlas.png');
const atlasJson = join(root, 'assets/fonts/cp437-8x12.atlas.json');
// The committed modules: the Rust kernel, and the compiled cog-lisp runtime
// and compiler that `?kernel=compiled` boots.
const wasm = join(root, 'assets/wasm');

/**
 * Assemble the site. Fails before touching dist/ when the atlas is missing, so
 * a half-empty deployment cannot happen.
 *
 * @returns {Promise<void>}
 * @throws {Error} when assets/fonts/cp437-8x12.atlas.png has not been built.
 */
async function main() {
  try {
    await stat(atlasPng);
  } catch {
    throw new Error(
      'the font atlas is missing; run `npm run atlas` before `npm run site`',
    );
  }

  await rm(dist, { recursive: true, force: true });
  await mkdir(join(dist, 'assets/fonts'), { recursive: true });

  await cp(join(root, 'public'), dist, { recursive: true });
  await cp(join(root, 'src'), join(dist, 'src'), { recursive: true });
// The cog-lisp prompt's own Lisp files, which `?kernel=cog` fetches.
await cp(join(root, 'lib'), join(dist, 'lib'), { recursive: true });
  await cp(atlasPng, join(dist, 'assets/fonts/cp437-8x12.atlas.png'));
  await cp(atlasJson, join(dist, 'assets/fonts/cp437-8x12.atlas.json'));
  await cp(wasm, join(dist, 'assets/wasm'), { recursive: true });

  console.log('site assembled in dist/: index.html, app.js, src/, lib/, assets/fonts/, assets/wasm/');
}

main().catch((error) => {
  console.error(`site build failed: ${error.message}`);
  process.exitCode = 1;
});
