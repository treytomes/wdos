/**
 * Seeding: what a first boot puts on a filesystem.
 *
 * A machine should not start on an empty disk. `/etc` holds the boot script,
 * `/bin` holds the programs that script loads, and `/home` and `/tmp` are mount
 * points the table already answers for. Seeding only ever creates: a file that is
 * there is left exactly as it is, so an edit survives every later boot, and an
 * entry that is already a directory is not made again.
 *
 * The report is returned instead of thrown: a root the process cannot write to
 * (a read-only mount, a full store) is something the boot says once and carries
 * on from, not a reason to stop the machine.
 */

import { INIT_PATH, INIT_SOURCE, PROGRAMS, PROGRAM_FILES } from '../lisp/library.js';
import { OPEN } from './status.js';

/** The directories a seeded system has. `/home` and `/tmp` are mounts, not entries. */
const DIRECTORIES = Object.freeze(['/etc', '/bin']);

/**
 * What seeding did, for a caller that wants to say so.
 *
 * @typedef {object} SeedReport
 * @property {string[]} created the paths this call added
 * @property {string[]} kept the paths that were already there, untouched
 * @property {number} failed how many paths could not be created
 */

/**
 * Open a path at once. Seeding runs before any machine, on the tree the caller
 * built, so a provider that answers a promise is a wiring error rather than a
 * reason to make the seed asynchronous.
 *
 * @param {import('./vfs.js').Vfs} vfs the filesystem to open on
 * @param {string} path the path to open
 * @param {number} flags bits from {@link import('./status.js').OPEN}
 * @returns {number} a handle, or a negative status
 * @throws {TypeError} when the tree is backed by an asynchronous provider
 */
function openNow(vfs, path, flags) {
  const handle = vfs.open(path, flags);
  if (typeof handle !== 'number') {
    throw new TypeError('a seed writes to a provider that answers at once');
  }
  return handle;
}

/**
 * Seed a filesystem: the directories, the boot script and the programs it loads.
 *
 * Idempotent by construction — every write is preceded by an existence check — so
 * a second call reports everything as kept and changes nothing.
 *
 * @param {import('./vfs.js').Vfs} vfs the filesystem to seed
 * @returns {SeedReport} what it created, what it kept, and how much failed
 */
export function seedRoot(vfs) {
  /** @type {string[]} */
  const created = [];
  /** @type {string[]} */
  const kept = [];
  let failed = 0;

  for (const path of DIRECTORIES) {
    if (vfs.mkdir(path) >= 0) {
      created.push(path);
      continue;
    }
    const existing = openNow(vfs, path, OPEN.read);
    if (existing >= 0) {
      vfs.close(existing);
      kept.push(path);
      continue;
    }
    failed += 1;
  }

  /** @type {[string, string][]} */
  const files = [[INIT_PATH, INIT_SOURCE]];
  for (const file of PROGRAM_FILES) files.push([`/bin/${file}`, PROGRAMS[file] ?? '']);

  for (const [path, source] of files) {
    const existing = openNow(vfs, path, OPEN.read);
    if (existing >= 0) {
      vfs.close(existing);
      kept.push(path);
      continue;
    }

    const handle = openNow(vfs, path, OPEN.write | OPEN.create | OPEN.truncate);
    if (handle < 0) {
      failed += 1;
      continue;
    }
    vfs.write(handle, new TextEncoder().encode(source));
    vfs.close(handle);
    created.push(path);
  }

  return { created, kept, failed };
}
