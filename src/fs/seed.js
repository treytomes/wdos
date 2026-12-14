/**
 * Seeding: what a first boot puts on a filesystem.
 *
 * A machine should not start on an empty disk. `/etc` holds the boot script,
 * `/bin` holds the programs that script loads, and `/home` and `/tmp` are mount
 * points the table already answers for. A caller may add more, such as the
 * page's `/lib`; the folders a file is in are made first. Seeding only ever creates: a file that is
 * there is left exactly as it is, so an edit survives every later boot, and an
 * entry that is already a directory is not made again.
 *
 * The report is returned instead of thrown: a root the process cannot write to
 * (a read-only mount, a full store) is something the boot says once and carries
 * on from, not a reason to stop the machine.
 */

import { SEED_FILES } from '../cog/programs.js';
import { OPEN } from './status.js';

/**
 * The directories a seeded system has. `/home` and `/tmp` are not among them:
 * `createRoot` makes them as the mount points they are, so a listing of `/`
 * names them without the seed touching them.
 */
const DIRECTORIES = Object.freeze(['/etc', '/bin']);

/**
 * The directories to make: the seeded system's, then each folder a file is
 * in, outermost first, each once.
 *
 * @param {ReadonlyArray<readonly [string, string]>} files the files to write
 * @returns {string[]} the directories, in the order to make them
 */
function directoriesFor(files) {
  /** @type {string[]} */
  const found = [...DIRECTORIES];
  for (const [path] of files) {
    const parts = path.split('/').filter(Boolean).slice(0, -1);
    for (let i = 1; i <= parts.length; i += 1) {
      const folder = `/${parts.slice(0, i).join('/')}`;
      if (!found.includes(folder)) found.push(folder);
    }
  }
  return found;
}

/**
 * What seeding did, for a caller that wants to say so.
 *
 * @typedef {object} SeedReport
 * @property {string[]} created the paths this call added
 * @property {string[]} kept the paths that were already there, untouched
 * @property {number} failed how many paths could not be created
 */

/**
 * The number a call answered at once. Seeding runs before any machine, on the
 * tree the caller built, so a provider that answers a promise is a wiring error
 * rather than a reason to make the seed asynchronous.
 *
 * @param {number | Promise<number>} answer what a filesystem call answered
 * @returns {number} the answer
 * @throws {TypeError} when the tree is backed by an asynchronous provider
 */
function atOnce(answer) {
  if (typeof answer !== 'number') {
    throw new TypeError('a seed writes to a provider that answers at once');
  }
  return answer;
}

/**
 * Seed a filesystem: the directories, the boot script and the programs it loads.
 *
 * Idempotent by construction — every write is preceded by an existence check — so
 * a second call reports everything as kept and changes nothing.
 *
 * @param {import('./vfs.js').Vfs} vfs the filesystem to seed
 * @param {ReadonlyArray<readonly [string, string]>} [files] the files to write, each a path
 *   and its text: cog-lisp's `/etc/init.lisp` and `/bin` unless a caller names others
 * @returns {SeedReport} what it created, what it kept, and how much failed
 */
export function seedRoot(vfs, files = SEED_FILES) {
  /** @type {string[]} */
  const created = [];
  /** @type {string[]} */
  const kept = [];
  let failed = 0;

  for (const path of directoriesFor(files)) {
    if (atOnce(vfs.mkdir(path)) >= 0) {
      created.push(path);
      continue;
    }
    const existing = atOnce(vfs.open(path, OPEN.read));
    if (existing >= 0) {
      vfs.close(existing);
      kept.push(path);
      continue;
    }
    failed += 1;
  }

  for (const [path, source] of files) {
    const existing = atOnce(vfs.open(path, OPEN.read));
    if (existing >= 0) {
      vfs.close(existing);
      kept.push(path);
      continue;
    }

    const handle = atOnce(vfs.open(path, OPEN.write | OPEN.create | OPEN.truncate));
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
