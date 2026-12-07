/**
 * The filesystem a machine boots with.
 *
 * One root, `/`, on a memory tree, with three mounts hanging off it: `/dev` for
 * the console, and `/home` and `/tmp` as their own memory trees so the persistent
 * store can take `/home` without moving anything (see [docs/fs.md]). The root is
 * seeded before it is handed over — `/etc/init.lisp` and the programs in `/bin` —
 * so a machine starts on a system, not on an empty disk.
 *
 * A caller that wants a different tree (a pace that shares one, a bare machine
 * with no filesystem at all) builds its own Vfs and passes it to the machine
 * instead, and can seed it itself or not at all.
 */

import { seedRoot } from './seed.js';
import { ConsoleProvider } from './providers/console.js';
import { MemoryProvider } from './providers/memory.js';
import { Vfs } from './vfs.js';

/**
 * @param {object} [options] what the tree is made of
 * @param {((bytes: Uint8Array) => number) | null} [options.sink] where the console's bytes go
 * @param {() => number} [options.now] timestamp source for the memory trees
 * @param {boolean} [options.seed=true] whether to put `/etc` and `/bin` on it
 * @returns {Vfs} a fresh table with `/`, `/home`, `/tmp` and `/dev` mounted
 */
export function createRoot({ sink = null, now = () => Date.now(), seed = true } = {}) {
  const vfs = new Vfs()
    .mount('/', new MemoryProvider({ now }))
    .mount('/home', new MemoryProvider({ now }))
    .mount('/tmp', new MemoryProvider({ now }))
    .mount('/dev', new ConsoleProvider({ sink }));

  if (seed) seedRoot(vfs);
  return vfs;
}
