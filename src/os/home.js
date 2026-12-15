/**
 * The browser's own store, as the page mounts it and as it reports itself.
 *
 * `/home` survives a reload only when the origin has an OPFS tree, so this module
 * decides once, at boot, what `/home` is: the store when the browser gives the
 * origin one it can also write, and memory when it does not. The decision is
 * never silent — `storeLine` is one console line saying which of the two it is,
 * how much room the origin has left, and whether the browser promised to keep
 * the files — and it is recorded in `/etc/store.txt`, where the boot script
 * prints it and a prompt can `cat` it later.
 *
 * The browser surfaces are handed in rather than read from globals, the way the
 * providers take theirs, so a pace drives this in Node with no `navigator` at
 * all.
 *
 * Why there is no worker: the provider has a second backend for a worker's sync
 * access handle, but a provider inside a worker still answers the page over
 * `postMessage`, so the kernel sees the same `-1` and polls the same way — the
 * ABI cannot tell the two apart. What a worker would buy is the browsers that
 * have OPFS and no `createWritable` (Safari before 26), and it would cost a
 * message protocol, a second copy of the status mapping and every write paced
 * twice. So the page stays on the main-thread backend, and a store that cannot
 * write is refused here instead of answering `-7` to every program that tries.
 * The trigger to revisit is a browser that matters with no `createWritable`;
 * `OpfsProvider` already takes the `sync` bridge that day.
 */

import { OpfsProvider } from '../fs/providers/opfs.js';
import { OPEN } from '../fs/status.js';

/** Where the page leaves what it knows about the store, for the boot script. */
export const NOTE_PATH = '/etc/store.txt';

const MB = 1024 * 1024;
const GB = 1024 * MB;

/**
 * The part of `navigator.storage` this module uses.
 *
 * @typedef {object} StorageManager
 * @property {(() => Promise<unknown>) | undefined} [getDirectory] the origin's tree
 * @property {(() => Promise<{ usage?: number, quota?: number }>) | undefined} [estimate] bytes used and allowed
 * @property {(() => Promise<boolean>) | undefined} [persist] a request to keep the files
 */

/**
 * The part of `FileSystemFileHandle` that says whether this browser can write.
 *
 * @typedef {object} FileHandleClass
 * @property {{ createWritable?: unknown }} [prototype]
 */

/**
 * The part of `navigator.locks` the provider asks for.
 *
 * @typedef {object} LockManager
 * @property {(name: string, options: { mode: 'exclusive', ifAvailable: boolean }, callback: (lock: unknown) => Promise<unknown> | undefined) => Promise<unknown>} request
 */

/**
 * A size as a person reads it: one decimal, in the unit that fits.
 *
 * @param {number} bytes how many bytes
 * @returns {string} the size, e.g. `12.4 MB`
 */
function sizeOf(bytes) {
  const units = bytes >= GB ? GB : MB;
  return `${(bytes / units).toFixed(1)} ${units === GB ? 'GB' : 'MB'}`;
}

/**
 * The one line the console says about `/home`.
 *
 * `problem` is why there is no store: the line then says `/home` is memory, which
 * is what a program writing to it will find.
 *
 * @param {object} [facts] what the boot knows
 * @param {string | null} [facts.where] the origin's host, for a person choosing between them
 * @param {number | null} [facts.usage] bytes the origin holds
 * @param {number | null} [facts.quota] bytes it may hold
 * @param {boolean | null} [facts.persisted] whether the browser promised to keep the files
 * @param {string | null} [facts.problem] why there is no store
 * @returns {string} the line, newline included
 */
export function storeLine({
  where = null,
  usage = null,
  quota = null,
  persisted = null,
  problem = null,
} = {}) {
  if (problem !== null) return `home: memory only, ${problem}\n`;

  const parts = [where ?? 'this origin'];
  if (typeof usage === 'number' && typeof quota === 'number') {
    parts.push(`${sizeOf(usage)} of ${sizeOf(quota)} used`);
  } else if (typeof usage === 'number') {
    parts.push(`${sizeOf(usage)} used`);
  }
  parts.push(
    persisted === true ? 'persisted' : persisted === false ? 'not persisted' : 'not asked to persist',
  );
  return `home: ${parts.join(', ')}\n`;
}

/**
 * How long a browser's answer about the store may take before the boot stops
 * waiting for it. A browser is allowed to leave a promise pending for as long as
 * it likes — headless Firefox never settles `persist()` — and a store is not worth
 * a machine that never boots.
 */
const WAIT_MS = 2000;

/** What {@link within} answers when the wait ran out. @type {unique symbol} */
const LATE = Symbol('late');

/**
 * A promise, or {@link LATE} when it has not answered in time.
 *
 * @template T
 * @param {Promise<T>} promise what to wait for
 * @param {number} [ms=WAIT_MS] how long to wait
 * @returns {Promise<T | typeof LATE>} the answer, or {@link LATE}
 */
async function within(promise, ms = WAIT_MS) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** @type {Promise<typeof LATE>} */
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(LATE), ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Mount the browser's store, and say what it is.
 *
 * A browser with no `getDirectory` has no store to mount; one whose file handles
 * have no `createWritable` has a store it cannot write, which is worse than
 * memory because every program's write would fail. Both keep `/home` in memory
 * and say so on the line.
 *
 * @param {object} [options] the browser surfaces, handed in so a pace can fake them
 * @param {StorageManager | null} [options.storage] `navigator.storage`
 * @param {LockManager | null} [options.locks] `navigator.locks`
 * @param {FileHandleClass | null} [options.handles] `FileSystemFileHandle`
 * @param {string | null} [options.where] the origin's host
 * @returns {Promise<{ provider: OpfsProvider | null, line: string, source: string }>} the provider, boot line and honest prompt label
 */
export async function openHome({
  storage = globalThis.navigator?.storage ?? null,
  locks = globalThis.navigator?.locks ?? null,
  handles = globalThis.FileSystemFileHandle ?? null,
  where = globalThis.location?.host ?? null,
} = {}) {
  if (storage === null || typeof storage.getDirectory !== 'function') {
    return { provider: null, source: 'memory', line: storeLine({ problem: 'this browser gives the origin no store' }) };
  }

  // A class that is not there at all cannot be asked, so only a class that is
  // there and has no writer refuses the store: OPFS without staging would make
  // every write an `-7`, and a memory `/home` at least works.
  if (handles !== null && typeof handles.prototype?.createWritable !== 'function') {
    return {
      provider: null,
      source: 'memory',
      line: storeLine({ problem: 'this browser cannot write its store' }),
    };
  }

  /** @type {unknown} */
  let root;
  try {
    root = await within(storage.getDirectory());
  } catch {
    return { provider: null, source: 'memory', line: storeLine({ problem: 'this browser refused the origin its store' }) };
  }
  if (root === LATE) {
    return { provider: null, source: 'memory', line: storeLine({ problem: 'this browser did not answer about its store' }) };
  }

  const provider = new OpfsProvider({
    root: /** @type {ConstructorParameters<typeof OpfsProvider>[0]['root']} */ (root),
    locks,
  });

  /** @type {{ usage: number | null, quota: number | null }} */
  const room = { usage: null, quota: null };
  try {
    if (typeof storage.estimate === 'function') {
      const estimate = await within(storage.estimate());
      if (estimate !== LATE) {
        if (typeof estimate.usage === 'number') room.usage = estimate.usage;
        if (typeof estimate.quota === 'number') room.quota = estimate.quota;
      }
    }
  } catch {
    // A browser that cannot say how much room there is still has a store.
  }

  // The ask can stay pending forever, and the machine still has a store: no
  // promise was made, so the line says it is not persisted rather than guessing.
  let persisted = null;
  if (typeof storage.persist === 'function') {
    try {
      const answer = await within(storage.persist());
      persisted = answer === true;
    } catch {
      persisted = false;
    }
  }

  return { provider, source: where ? `OPFS (${where})` : 'OPFS', line: storeLine({ where, ...room, persisted }) };
}

/**
 * Leave the store's line where the boot script prints it.
 *
 * The tree is the memory root the page seeds before booting, so this is a write
 * to `/etc` — a file the prompt can `cat` — and a root without `/etc` (a bare
 * pace tree) simply keeps no note. Like seeding, it needs a tree that answers at
 * once: `/` is memory, and a store is never this mount.
 *
 * @param {import('../fs/vfs.js').Vfs} vfs the tree the machine will boot on
 * @param {string} line the text to leave, newline included
 * @returns {boolean} whether the note is there
 */
export function writeNote(vfs, line) {
  const handle = vfs.open(NOTE_PATH, OPEN.write | OPEN.create | OPEN.truncate);
  if (typeof handle !== 'number' || handle < 0) return false;
  vfs.write(handle, new TextEncoder().encode(line));
  vfs.close(handle);
  return true;
}
