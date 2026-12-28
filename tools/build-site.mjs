/**
 * Assemble the site into dist/: the page and its entry point, the modules they
 * import, the generated font atlas and the user manual.
 *
 * The layout mirrors the repository, so `import './src/display/index.js'` works
 * both from dist/ and when serving the repository root. The compiled runtime
 * and compiler are shipped beside the page, because the page boots them: they
 * are fetched once and precached with the rest of the shell.
 *
 * The manual ships as HTML in `dist/docs/manual/`, converted from
 * `docs/manual/*.md` by `tools/manual-site.mjs`, so the page's **user manual**
 * link opens a readable page instead of a file the browser downloads.
 */

import { cp, mkdir, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeManual } from './manual-site.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(root, 'dist');
const atlasPng = join(root, 'assets/fonts/cp437-8x12.atlas.png');
const atlasJson = join(root, 'assets/fonts/cp437-8x12.atlas.json');
// The committed modules: the compiled cog-lisp runtime and compiler the page
// boots.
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
  // The app's own config, which the page fetches for the name and version its
  // boot header prints.
  await cp(join(root, 'package.json'), join(dist, 'package.json'));
  await cp(join(root, 'LICENSE'), join(dist, 'LICENSE'));
  await cp(join(root, 'LICENSES'), join(dist, 'LICENSES'), { recursive: true });
  await cp(join(root, 'src'), join(dist, 'src'), { recursive: true });
// The cog-lisp prompt's own Lisp files, which `?kernel=cog` fetches.
  await cp(join(root, 'lib'), join(dist, 'lib'), { recursive: true });
  await cp(join(root, 'usr'), join(dist, 'usr'), { recursive: true });
  // The example programs, which the page seeds at /usr/examples.
  await cp(join(root, 'docs', 'examples'), join(dist, 'docs', 'examples'), {
    recursive: true,
    filter: (source) => !source.endsWith('.md'),
  });
  await cp(join(root, 'docs', 'applications'), join(dist, 'docs', 'applications'), { recursive: true });
  await cp(atlasPng, join(dist, 'assets/fonts/cp437-8x12.atlas.png'));
  await cp(atlasJson, join(dist, 'assets/fonts/cp437-8x12.atlas.json'));
  await cp(join(root, 'assets', 'sounds'), join(dist, 'assets', 'sounds'), {
    recursive: true,
    filter: (source) => !source.endsWith('.md'),
  });
  await cp(join(root, 'assets', 'images'), join(dist, 'assets', 'images'), {
    recursive: true,
    filter: (source) => !source.endsWith('.md'),
  });
  await cp(wasm, join(dist, 'assets/wasm'), { recursive: true });
  // The manual's pages, from the Markdown a person edits.
  await writeManual(join(dist, 'docs', 'manual'));

  console.log(
    'site assembled in dist/: index.html, app.js, package.json, src/, lib/, usr/, docs/manual/, docs/examples/, assets/fonts/, assets/wasm/',
  );
}

main().catch((error) => {
  console.error(`site build failed: ${error.message}`);
  process.exitCode = 1;
});
