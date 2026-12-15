/**
 * `/home` as a disk slot (TODO-TAURI.md, section 3), after Mini Micro.
 *
 * `/` is the system disk, rebuilt from the app at every boot. `/home` is a
 * slot, as Mini Micro's `/usr` is: it shows the app's own store (the
 * browser's or the webview's OPFS, or memory where there is none) until a
 * person points it at a folder on the computer, and then it shows that
 * folder. Pointing it elsewhere is a remount, never a copy: the store's files
 * stay in the store, and pointing the slot back shows them again.
 *
 * Where a folder comes from differs between the shells, so a backend answers
 * that and the slot does the rest:
 *
 * - the browser asks `showDirectoryPicker` and remembers the handle in
 *   IndexedDB, but forgets its permission between visits, so a remembered
 *   folder waits for one click to reconnect (`browserFolders`);
 * - the desktop asks Rust, which opens the native dialog, scopes a root of its
 *   own to the folder and remembers it, so the page never names a path
 *   (`desktopFolders`).
 *
 * Every change is said at the console, written to `/etc/store.txt` for the
 * boot script and `cat`, and handed to the page's control.
 */

import { OpfsProvider } from '../fs/providers/opfs.js';
import { HostProvider } from '../fs/providers/host.js';

/** @typedef {import('../fs/vfs.js').Vfs} Vfs */
/** @typedef {import('../fs/vfs.js').Provider} Provider */

/** The slot's mount point. */
export const HOME = '/home';

/**
 * What `/home` shows: the app's store, a folder, or a remembered folder
 * waiting for a click to reconnect (while it waits, `/home` is the store).
 *
 * @typedef {{ kind: 'store' } | { kind: 'folder', name: string } | { kind: 'reconnect', name: string }} HomeState
 */

/**
 * Why no folder was mounted.
 *
 * - `cancelled`: the person closed the dialog.
 * - `denied`: the folder was chosen, but may not be written.
 * - `unsupported`: this shell has no way to choose a folder.
 *
 * @typedef {'cancelled' | 'denied' | 'unsupported'} Refusal
 */

/**
 * A folder a backend answered: its disk and its name, or why there is none.
 *
 * @typedef {{ provider: Provider, name: string, path?: string } | { refused: Refusal }} Chosen
 */

/**
 * Where a folder comes from in this shell.
 *
 * @typedef {object} FolderBackend
 * @property {boolean} canChoose whether a folder can be chosen here at all
 * @property {() => Promise<Chosen>} choose ask for a folder; in the browser, only inside a click or a key press
 * @property {() => Promise<{ provider: Provider, name: string, path?: string } | { waiting: string } | null>} recall the folder remembered from last time, at boot
 * @property {() => Promise<Chosen>} reconnect ask again for the remembered folder's permission, inside a click
 * @property {() => Promise<void>} forget stop remembering a folder
 * @property {(name: string, path?: string) => { provider: Provider, name: string, path?: string }} [adopt] the folder the shell already pointed `/home` at
 */

/**
 * The line that says what `/home` is now.
 *
 * @param {HomeState} state what it shows
 * @returns {string} the line, as the console and `/etc/store.txt` say it
 */
export function homeLine(state) {
  if (state.kind === 'folder') return `home: the folder ${state.name}`;
  if (state.kind === 'reconnect') return `home: the app's store; ${state.name} waits for a click to reconnect`;
  return "home: the app's store";
}

/**
 * The line for a folder that was not mounted.
 *
 * @param {Refusal} refusal why
 * @returns {string} the line
 */
export function refusalLine(refusal) {
  if (refusal === 'cancelled') return 'home: unchanged, no folder was chosen';
  if (refusal === 'denied') return 'home: unchanged, the folder may not be written';
  return 'home: unchanged, folders cannot be chosen here';
}

/**
 * The slot at `/home`.
 *
 * @param {object} options the tree, the store and where a folder comes from
 * @param {Vfs} options.vfs the tree; `/home` must be mounted on it, with the store
 * @param {string} options.storeLine the store's own line (`src/os/home.js`), what `/etc/store.txt` says while `/home` is the store
 * @param {string} [options.storeSource] the honest OPFS/memory label, never inferred from the boot prose
 * @param {FolderBackend} options.backend this shell's folders
 * @param {(line: string) => void | Promise<void>} [options.say] one line at the console
 * @param {(line: string) => void} [options.note] the line for `/etc/store.txt`
 * @returns {HomeDisk} the slot
 */
export function createHomeDisk({ vfs, storeLine, storeSource = 'home', backend, say = () => {}, note = () => {} }) {
  const resolved = vfs.resolve(HOME);
  if (resolved === null || resolved.mount.path !== HOME) throw new RangeError(`${HOME} is not mounted`);
  /** The store, which the slot goes back to. */
  const store = resolved.mount.provider;

  /** @type {HomeState} */
  let state = { kind: 'store' };
  /** @type {((state: HomeState) => void)[]} */
  const listeners = [];
  let generation = 0;
  let source = storeSource;

  /** @param {HomeState} next @param {boolean} [quiet] whether to leave the console alone */
  const become = async (next, quiet = false) => {
    state = next;
    // The boot banner prints the note, so a folder that waits for a click says
    // so there, under the store's own line.
    if (state.kind === 'folder') note(`${homeLine(state)}\n`);
    else if (state.kind === 'reconnect') note(`${storeLine}home: ${state.name} waits for a click to reconnect\n`);
    else note(storeLine);
    for (const listener of listeners) listener(state);
    if (!quiet) await say(homeLine(state));
  };

  /** @param {{ provider: Provider, name: string, path?: string }} folder @param {boolean} [quiet] */
  const mount = async (folder, quiet = false) => {
    vfs.remount(HOME, folder.provider);
    source = folder.path || folder.name;
    await become({ kind: 'folder', name: folder.name }, quiet);
  };

  /** @param {Chosen} chosen @returns {Promise<HomeState>} */
  const settle = async (chosen) => {
    if ('refused' in chosen) {
      await say(refusalLine(chosen.refused));
      return state;
    }
    await mount(chosen);
    return state;
  };

  return {
    get state() {
      return state;
    },
    get source() { return source; },
    get canChoose() {
      return backend.canChoose;
    },
    onChange(listener) {
      listeners.push(listener);
      listener(state);
    },
    async start() {
      const own = ++generation;
      const recalled = await backend.recall();
      if (own !== generation) return state;
      if (recalled === null) return state;
      if ('waiting' in recalled) {
        await become({ kind: 'reconnect', name: recalled.waiting }, true);
        return state;
      }
      await mount(recalled, true);
      return state;
    },
    async choose() {
      const own = ++generation;
      const chosen = await backend.choose();
      return own === generation ? settle(chosen) : state;
    },
    async reconnect() {
      if (state.kind !== 'reconnect') return state;
      const own = ++generation;
      const chosen = await backend.reconnect();
      return own === generation ? settle(chosen) : state;
    },
    async adopt(name, path) {
      if (typeof backend.adopt !== 'function') throw new Error('this shell does not open files');
      generation += 1;
      await mount(backend.adopt(name, path));
      return state;
    },
    async useStore() {
      const own = ++generation;
      await backend.forget();
      if (own !== generation) return state;
      if (state.kind === 'folder') vfs.remount(HOME, store);
      source = storeSource;
      await become({ kind: 'store' });
      return state;
    },
  };
}

/**
 * @typedef {object} HomeDisk
 * @property {HomeState} state what `/home` shows now
 * @property {string} source cached mounted source for prompt initialization; no I/O
 * @property {boolean} canChoose whether a folder can be chosen in this shell
 * @property {(listener: (state: HomeState) => void) => void} onChange call a listener now and on every change
 * @property {() => Promise<HomeState>} start mount the folder remembered from last time, if any
 * @property {() => Promise<HomeState>} choose ask for a folder and mount it
 * @property {() => Promise<HomeState>} reconnect mount the remembered folder once its permission is given again
 * @property {() => Promise<HomeState>} useStore show the app's store again, and forget the folder
 * @property {(name: string, path?: string) => Promise<HomeState>} adopt mount the folder the shell already chose, and say so
 */

/* ----------------------------------------------------------------- browser */

/**
 * The permission half of a directory handle the browser answers.
 *
 * @typedef {object} Permitted
 * @property {(descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>} [queryPermission]
 * @property {(descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>} [requestPermission]
 */

/** @typedef {import('../fs/providers/opfs.js').DirectoryHandle & Permitted} FolderHandle */

/**
 * Where the browser keeps a handle between visits: IndexedDB in the page, a
 * map in a pace.
 *
 * @typedef {object} KeyStore
 * @property {(key: string) => Promise<unknown>} get
 * @property {(key: string, value: unknown) => Promise<void>} put
 * @property {(key: string) => Promise<void>} delete
 */

/** The key the folder's handle is kept under. */
const REMEMBERED = 'home';

/**
 * Whether the page may read and write a folder, asking only when it must:
 * a grant the browser remembers is not a dialog, and `prompt` is the one
 * answer that needs the click or key press the caller is inside.
 *
 * @param {Permitted} handle the folder
 * @param {boolean} ask whether a dialog may be shown
 * @returns {Promise<boolean>} true when a write would be allowed
 */
async function permitted(handle, ask) {
  if (typeof handle.queryPermission !== 'function') return true;
  try {
    const now = await handle.queryPermission({ mode: 'readwrite' });
    if (now === 'granted') return true;
    if (now === 'denied' || !ask || typeof handle.requestPermission !== 'function') return false;
    return (await handle.requestPermission({ mode: 'readwrite' })) === 'granted';
  } catch {
    return false;
  }
}

/**
 * Why a picker refused.
 *
 * @param {unknown} error what it threw
 * @returns {Refusal} which refusal it was
 */
function refusalOf(error) {
  const name = typeof error === 'object' && error !== null && 'name' in error ? String(error.name) : '';
  if (name === 'AbortError') return 'cancelled';
  if (name === 'SecurityError' || name === 'NotAllowedError') return 'denied';
  return 'unsupported';
}

/**
 * The browser's folders: `showDirectoryPicker`, which only Chromium has.
 *
 * @param {object} options the browser's surfaces, handed in so a pace can fake them
 * @param {((options: object) => Promise<FolderHandle>) | null} options.pick `showDirectoryPicker`, or null where there is none
 * @param {KeyStore} options.keep where the handle is remembered
 * @param {import('../fs/providers/opfs.js').LockManager | null} [options.locks] `navigator.locks`
 * @returns {FolderBackend} the backend
 */
export function browserFolders({ pick, keep, locks = null }) {
  /** @param {FolderHandle} handle */
  const disk = (handle) => ({ provider: new OpfsProvider({ root: handle, locks }), name: handle.name });

  return {
    canChoose: typeof pick === 'function',
    async choose() {
      if (typeof pick !== 'function') return { refused: 'unsupported' };
      /** @type {FolderHandle} */
      let handle;
      try {
        handle = await pick({ mode: 'readwrite', id: 'wdos-home' });
      } catch (error) {
        return { refused: refusalOf(error) };
      }
      if (!(await permitted(handle, true))) return { refused: 'denied' };
      try {
        await keep.put(REMEMBERED, handle);
      } catch {
        // A folder that cannot be remembered is still mounted for this visit.
      }
      return disk(handle);
    },
    async recall() {
      /** @type {FolderHandle | undefined} */
      let handle;
      try {
        handle = /** @type {FolderHandle | undefined} */ (await keep.get(REMEMBERED));
      } catch {
        return null;
      }
      if (handle === undefined || handle === null) return null;
      return (await permitted(handle, false)) ? disk(handle) : { waiting: handle.name };
    },
    async reconnect() {
      const handle = /** @type {FolderHandle | undefined} */ (await keep.get(REMEMBERED).catch(() => undefined));
      if (handle === undefined || handle === null) return { refused: 'unsupported' };
      return (await permitted(handle, true)) ? disk(handle) : { refused: 'denied' };
    },
    async forget() {
      await keep.delete(REMEMBERED).catch(() => {});
    },
  };
}

/**
 * A one-store IndexedDB database as a {@link KeyStore}: the one place a
 * directory handle survives a reload, since it cannot be written as text.
 *
 * @param {IDBFactory} indexedDB the browser's
 * @param {string} [name='wdos-disks'] the database's name
 * @returns {KeyStore} the store
 */
export function indexedDbKeys(indexedDB, name = 'wdos-disks') {
  const STORE = 'handles';
  /** @type {Promise<IDBDatabase> | null} */
  let opened = null;
  const database = () => {
    opened ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return opened;
  };
  /**
   * @param {IDBTransactionMode} mode
   * @param {(store: IDBObjectStore) => IDBRequest} act
   * @returns {Promise<unknown>}
   */
  const run = async (mode, act) => {
    const db = await database();
    return new Promise((resolve, reject) => {
      const request = act(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  };
  return {
    get: (key) => run('readonly', (store) => store.get(key)),
    put: async (key, value) => {
      await run('readwrite', (store) => store.put(value, key));
    },
    delete: async (key) => {
      await run('readwrite', (store) => store.delete(key));
    },
  };
}

/* ----------------------------------------------------------------- desktop */

/**
 * The desktop's folders: Rust opens the native dialog, scopes a root of its
 * own to the folder and remembers it, and the page reaches it through the
 * same `fs_*` bridge as `/mnt/host`, under the disk's name. The page never
 * names a path, so it never needs `fs_set_root` (TODO-TAURI.md, section 2).
 *
 * @param {object} calls the desktop's commands, from `src/os/native.js`
 * @param {() => Promise<{ name: string, path?: string } | null>} calls.choose open the dialog; null when it was closed
 * @param {() => Promise<{ name: string, path?: string } | null>} calls.current the folder Rust remembers, if any
 * @param {() => Promise<void>} calls.release forget the folder
 * @param {import('../fs/providers/host.js').HostBridge} calls.bridge the `fs_*` calls on `/home`'s root
 * @returns {FolderBackend} the backend
 */
export function desktopFolders({ choose, current, release, bridge }) {
  /** @param {{ name: string, path?: string }} folder */
  const disk = (folder) => ({ provider: new HostProvider(bridge), name: folder.name, path: folder.path });
  return {
    canChoose: true,
    async choose() {
      /** @type {{ name: string, path?: string } | null} */
      let folder;
      try {
        folder = await choose();
      } catch {
        return { refused: 'unsupported' };
      }
      return folder === null ? { refused: 'cancelled' } : disk(folder);
    },
    async recall() {
      const folder = await current().catch(() => null);
      return folder === null ? null : disk(folder);
    },
    async reconnect() {
      const folder = await current().catch(() => null);
      return folder === null ? { refused: 'unsupported' } : disk(folder);
    },
    async forget() {
      await release();
    },
    adopt: (name, path) => disk({ name, path }),
  };
}
