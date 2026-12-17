#!/usr/bin/env node
/**
 * The offline shell's cache version, derived from the shell's own bytes.
 *
 * `public/sw.js` names its cache `wdos-${VERSION}`, and the version is whatever
 * this tool writes there: the SHA-256 of every precache entry's name and bytes,
 * shortened to twelve hex digits. Editing any precached file, or adding one to
 * the list, moves the version; nothing bumps it by hand, and nobody can forget.
 *
 * The manual's pages are generated from its Markdown by `tools/manual-site.mjs`,
 * so that tool's own bytes are in the digest too: a change to the converter
 * changes the pages, and the version moves with it.
 *
 * The files hashed are the repository copies, which `npm run site` copies into
 * `dist/` byte for byte, so the hash describes the built site too.
 *
 * `npm run shell -- --check` fails when the committed version is stale. The
 * installed-app paces (`tools/paces-pwa.mjs`) run the same comparison, so CI
 * catches a stale version before anything is published.
 */

import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** The worker that owns the cache, relative to the repository root. */
const SHELL = 'public/sw.js';

/** The one line this tool rewrites: `const VERSION = 'xxxxxxxxxxxx';`. */
const VERSION_LINE = /^const VERSION = '([^']*)';$/m;

/**
 * Read the precache list out of the worker source.
 *
 * @param {string} script the text of `public/sw.js`
 * @returns {string[]} the quoted `./`-relative entries, in order
 * @throws {Error} when the worker has no `const PRECACHE = [...]` array
 */
export function precacheEntries(script) {
  const list = /const PRECACHE = \[([\s\S]*?)\];/.exec(script);
  if (!list) throw new Error(`${SHELL} has no const PRECACHE = [...] array`);

  const body = list[1] ?? '';
  return [...body.matchAll(/'([^']+)'/g)].map((match) => match[0].slice(1, -1));
}

/**
 * Where a precache entry's bytes live in the repository.
 *
 * The display modules and the font atlas are served from the repository root
 * (`./src/...`, `./assets/...`, `./lib/...`, `./usr/...`, `./docs/examples/...`,
 * `./docs/applications/...`), everything else ships from `public/`, and the
 * start url `./` is the console page itself. `./package.json` is the app's own
 * config, which the page fetches, so it is the repository's too.
 *
 * The manual is the exception: its pages are HTML generated from
 * `docs/manual/*.md` by `tools/manual-site.mjs` at `npm run site`, so each page
 * hashes the Markdown it was made from.
 *
 * @param {string} entry a `./`-relative precache entry
 * @returns {string} the repository-relative path to those bytes
 * @throws {Error} when the entry is not relative to the site root
 */
export function shellFile(entry) {
  if (!entry.startsWith('./')) throw new Error(`precache entry ${entry} is not relative`);

  const relative = entry.slice(2);
  if (relative === '' || relative === 'index.html') return 'public/index.html';
  if (relative === 'package.json') return 'package.json';
  if (relative.startsWith('docs/manual/')) {
    if (relative === 'docs/manual/index.html') return 'docs/manual/README.md';
    return relative.replace(/\.html$/u, '.md');
  }
  if (
    relative.startsWith('src/') ||
    relative.startsWith('assets/') ||
    relative.startsWith('lib/') ||
    relative.startsWith('usr/') ||
    relative.startsWith('docs/examples/') ||
    relative.startsWith('docs/applications/')
  ) {
    return relative;
  }
  return `public/${relative}`;
}

/**
 * The version `public/sw.js` currently commits to.
 *
 * @param {string} script the text of `public/sw.js`
 * @returns {string} the version between the quotes, or `''` when the line is absent
 */
export function committedVersion(script) {
  return VERSION_LINE.exec(script)?.[1] ?? '';
}

/**
 * Hash the precached files: each entry's name, its length and its bytes, in
 * list order. Names and lengths are in the digest so that renaming or swapping
 * two files cannot pass as unchanged.
 *
 * @param {string} [root] the repository root to read from
 * @returns {Promise<string>} twelve hex digits naming this shell's cache
 */
export async function shellVersion(root = ROOT) {
  const script = await readFile(join(root, SHELL), 'utf8');
  const hash = createHash('sha256');

  // The converter that makes the manual's pages, hashed once.
  const converter = await readFile(join(root, 'tools/manual-site.mjs'));
  hash.update('tools/manual-site.mjs').update('\0').update(String(converter.length)).update('\0').update(converter);

  for (const entry of precacheEntries(script)) {
    const bytes = await readFile(join(root, shellFile(entry)));
    hash.update(entry).update('\0').update(String(bytes.length)).update('\0').update(bytes);
  }

  return hash.digest('hex').slice(0, 12);
}

/** Recompute the version and write it into `public/sw.js`, or check it with `--check`. */
async function main() {
  const path = join(ROOT, SHELL);
  const script = await readFile(path, 'utf8');
  const current = committedVersion(script);
  const derived = await shellVersion(ROOT);

  if (process.argv.includes('--check')) {
    if (current !== derived) {
      console.error(
        `shell: ${SHELL} says version '${current}', but the precached files hash to '${derived}'`,
      );
      console.error('shell: run npm run shell to move the version');
      process.exitCode = 1;
      return;
    }
    console.log(`shell: version ${derived} matches the precached files`);
    return;
  }

  if (current === derived) {
    console.log(`shell: version ${derived} is already current`);
    return;
  }

  const updated = script.replace(VERSION_LINE, `const VERSION = '${derived}';`);
  await writeFile(path, updated);
  console.log(`shell: version ${current || '(none)'} -> ${derived}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`shell: ${error.message}`);
    process.exitCode = 1;
  });
}
