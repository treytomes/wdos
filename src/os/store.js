/**
 * The platform's own storage, as the store behind `/dev/db`.
 *
 * The desktop shell and the browser both give a page `localStorage`: the app's
 * WebKit data directory in one, the origin's storage in the other, and both
 * survive a relaunch. That is the store the machine has without asking the host
 * for a new command, so it is the one records live in — reached here and handed
 * to `DbProvider` as a {@link Store}, so `src/fs/` holds no browser global and a
 * pace hands in a map instead.
 *
 * Values are bytes and `localStorage` holds text, so a record is stored base64
 * under a `wdos.db.` prefix: a record with a 0x00 or a 0xff in it survives, and
 * the prefix keeps something else's keys out of `dir /dev/db`.
 */

/** @typedef {import('../fs/providers/db.js').Store} Store */

/**
 * The part of `Storage` this module uses.
 *
 * @typedef {object} StorageLike
 * @property {number} length how many keys are stored
 * @property {(index: number) => string | null} key the nth key
 * @property {(key: string) => string | null} getItem one value
 * @property {(key: string, value: string) => void} setItem one value
 * @property {(key: string) => void} removeItem one value
 */

/** What every record's key starts with, so the device sees only its own. */
export const PREFIX = 'wdos.db.';

/** How many bytes one `String.fromCharCode` call may carry. */
const CHUNK = 0x8000;

/**
 * Bytes as base64 text.
 *
 * @param {Uint8Array} bytes a record's bytes
 * @returns {string} them as text a `Storage` can hold
 */
function encode(bytes) {
  let binary = '';
  for (let at = 0; at < bytes.length; at += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(at, at + CHUNK));
  }
  return btoa(binary);
}

/**
 * Base64 text as bytes.
 *
 * @param {string} text what {@link encode} wrote
 * @returns {Uint8Array} the record's bytes
 */
function decode(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let at = 0; at < binary.length; at += 1) bytes[at] = binary.charCodeAt(at);
  return bytes;
}

/**
 * A {@link Store} over a `Storage`.
 *
 * Every call is a promise because the device's store is allowed to be slow; this
 * one answers at once, and a store that reads a file or a database can take its
 * time without the device changing.
 *
 * @param {StorageLike} storage the platform's storage, handed in
 * @returns {Store} the store the device reads and writes
 */
export function webStore(storage) {
  return {
    async get(key) {
      const raw = storage.getItem(PREFIX + key);
      return raw === null ? null : decode(raw);
    },
    async set(key, value) {
      storage.setItem(PREFIX + key, encode(value));
    },
    async remove(key) {
      const full = PREFIX + key;
      if (storage.getItem(full) === null) return false;
      storage.removeItem(full);
      return true;
    },
    async keys() {
      /** @type {string[]} */
      const names = [];
      for (let at = 0; at < storage.length; at += 1) {
        const full = storage.key(at);
        if (full !== null && full.startsWith(PREFIX)) names.push(full.slice(PREFIX.length));
      }
      return names;
    },
  };
}

/**
 * The store this page has, or null when it has none — a browser that refuses
 * `localStorage` (some private modes throw on the property itself) simply has no
 * `/dev/db`, which is what the machine reports rather than a store that fails on
 * every write.
 *
 * @returns {Store | null} the page's store, or nothing
 */
export function pageStore() {
  try {
    const storage = /** @type {StorageLike | undefined} */ (globalThis.localStorage);
    return storage === undefined ? null : webStore(storage);
  } catch {
    return null;
  }
}
