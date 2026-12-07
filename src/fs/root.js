/**
 * The filesystem a machine boots with.
 *
 * One root, `/`, on a memory tree, and the devices at `/dev`: the console is
 * mounted there so a program's output is a descriptor like any other, and `null`
 * is there to have somewhere to send output nobody wants. A caller that wants a
 * different tree (a pace that shares one, or A3's OPFS mount) builds its own Vfs
 * and passes it to the machine instead.
 */

import { ConsoleProvider } from './providers/console.js';
import { MemoryProvider } from './providers/memory.js';
import { Vfs } from './vfs.js';

/**
 * @param {object} [options] what the tree is made of
 * @param {((bytes: Uint8Array) => number) | null} [options.sink] where the console's bytes go
 * @param {() => number} [options.now] timestamp source for the memory tree
 * @returns {Vfs} a fresh table with `/` and `/dev` mounted
 */
export function createRoot({ sink = null, now = () => Date.now() } = {}) {
  return new Vfs()
    .mount('/', new MemoryProvider({ now }))
    .mount('/dev', new ConsoleProvider({ sink }));
}
