/**
 * The store's own browser check: write a file through the page's mount, reload,
 * and read it back.
 *
 * This is the one claim a headless pace cannot make — that the origin's store
 * survives a reload — and it runs on the page's own wiring rather than on a
 * copy: `openHome` decides what `/home` is, `createRoot` mounts it, and the file
 * goes in and comes back through the VFS the prompt itself uses.
 *
 * The first load writes a token and reloads; the second reads it back, compares
 * it, removes the file and reports. `sessionStorage` carries the token across the
 * reload. The body's `data-store-check` attribute and the page title are what a
 * person or a runner reads.
 */

import { createRoot } from '../../src/fs/root.js';
import { OPEN } from '../../src/fs/status.js';
import { openHome } from '../../src/os/home.js';

/** Where the token is remembered across the reload. */
const KEY = 'wdos-store-check';

/** The file the check writes into the origin's store. */
const PATH = '/home/store-check.txt';

/** @type {HTMLElement | null} */
const results = document.getElementById('results');

/**
 * Show the outcome, and record it where a runner can read it.
 *
 * @param {'running' | 'pass' | 'fail'} state the outcome
 * @param {string[]} lines what to say
 * @returns {void}
 */
function record(state, lines) {
  document.body.dataset.storeCheck = state;
  document.title = `store check: ${state}`;
  if (results !== null) results.textContent = lines.join('\n');
}

/**
 * Read a file through the mounted tree.
 *
 * @param {import('../../src/fs/vfs.js').Vfs} files the tree
 * @param {string} path the file to read
 * @returns {Promise<string | null>} its text, or null when it cannot be read
 */
async function readText(files, path) {
  const handle = await files.open(path, OPEN.read);
  if (handle < 0) return null;
  const buffer = new Uint8Array(256);
  const count = await files.read(handle, buffer);
  await files.close(handle);
  if (count < 0) return null;
  return new TextDecoder().decode(buffer.subarray(0, count));
}

/**
 * Write a file through the mounted tree.
 *
 * @param {import('../../src/fs/vfs.js').Vfs} files the tree
 * @param {string} path the file to write
 * @param {string} text what to put in it
 * @returns {Promise<boolean>} whether the store took it
 */
async function writeText(files, path, text) {
  const handle = await files.open(path, OPEN.write | OPEN.create | OPEN.truncate);
  if (handle < 0) return false;
  const wrote = await files.write(handle, new TextEncoder().encode(text));
  await files.close(handle);
  return wrote >= 0;
}

/** Write, reload, and check what came back. @returns {Promise<void>} */
async function main() {
  const home = await openHome({
    storage: globalThis.navigator?.storage ?? null,
    locks: globalThis.navigator?.locks ?? null,
    handles: globalThis.FileSystemFileHandle ?? null,
    where: globalThis.location?.host ?? null,
  });
  const said = home.line.trimEnd();

  if (home.provider === null) {
    record('fail', ['store check: there is no store to check', said]);
    return;
  }

  const files = createRoot({ seed: false, home: home.provider });
  const token = sessionStorage.getItem(KEY);

  if (token === null) {
    const written = `wdos store check ${crypto.randomUUID()}\n`;
    if (!(await writeText(files, PATH, written))) {
      record('fail', ['store check: the store did not take a write', said]);
      return;
    }
    sessionStorage.setItem(KEY, written);
    record('running', ['store check: wrote the file, reloading…', said]);
    globalThis.location.reload();
    return;
  }

  const back = await readText(files, PATH);
  sessionStorage.removeItem(KEY);
  const removed = await files.remove(PATH);

  if (back !== token) {
    record('fail', [
      'store check: the file did not come back after the reload',
      `wrote ${JSON.stringify(token)}`,
      `read  ${JSON.stringify(back)}`,
      said,
    ]);
    return;
  }

  record('pass', [
    'store check: the file came back after the reload',
    `path ${PATH}, ${token.trimEnd().length} bytes, same token`,
    said,
    removed >= 0 ? 'and the file is gone again' : 'but the file could not be removed',
  ]);
}

main().catch((error) => {
  record('fail', ['store check: it threw', String(error?.stack ?? error)]);
});
