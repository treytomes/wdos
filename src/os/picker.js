/**
 * The directory the user picked, mounted where the rest of the tree can see it.
 *
 * A browser can hand a page a real directory outside its own storage — the
 * user's Documents, a project, a folder on a stick — but only through a picker
 * and only inside a user gesture, so this cannot run at boot. The picker is a
 * function handed in (`showDirectoryPicker` in the page, a fake in a pace), and
 * what it answers is mounted as an `OpfsProvider`, because a picked directory and
 * OPFS answer the same File System Access calls; the mount's own paces are the
 * ones that already prove those calls.
 *
 * The directory's name is the mount's name — `/mnt/docs` for a directory called
 * `docs` — and `/mnt` and `/mnt/docs` are made on the root tree when they are not
 * there, so `dir /` reaches the pick the way `/mnt/host` is reached on the desktop.
 *
 * A pick that is cancelled, a permission that is refused and a picker that does
 * not exist are answers, not throws: the caller gets `{ mounted: null, reason }`
 * and the tree is unchanged, because a user closing a dialog is not an error a
 * program should see.
 */

import { OpfsProvider } from '../fs/providers/opfs.js';

/** @typedef {import('../fs/vfs.js').Vfs} Vfs */

/** Where a picked directory is mounted; the directory's own name is the last part. */
export const PICKED_ROOT = '/mnt';

/**
 * The permission half of a picked handle. `showDirectoryPicker` answers a
 * directory handle that also has these, and a handle that has neither is taken at
 * the picker's word.
 *
 * @typedef {object} Permitted
 * @property {(descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>} [queryPermission]
 * @property {(descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>} [requestPermission]
 */

/**
 * Why nothing was mounted.
 *
 * - `cancelled`: the user closed the picker.
 * - `denied`: the directory was picked but the page may not write it.
 * - `unsupported`: there is no picker here, or it answered something that is not
 *   a directory a path can name.
 *
 * @typedef {'cancelled' | 'denied' | 'unsupported'} Reason
 */

/**
 * What a pick did.
 *
 * @typedef {object} Picked
 * @property {string | null} mounted the mount point, or null when nothing was mounted
 * @property {Reason} [reason] why nothing was mounted
 * @property {boolean} [already] true when that mount point was already there
 */

/**
 * Whether the page may read and write this directory.
 *
 * `queryPermission` is asked first so a grant the browser already remembers is not
 * a dialog; a `prompt` is the one place a gesture is needed, and the picker was
 * itself the gesture. A handle without the calls is taken as granted, because the
 * picker only answers a directory the user chose for this purpose.
 *
 * @param {Permitted} handle the directory the picker answered
 * @returns {Promise<boolean>} true when a write would be allowed
 */
async function permitted(handle) {
  if (typeof handle.queryPermission !== 'function') return true;
  try {
    const state = await handle.queryPermission({ mode: 'readwrite' });
    if (state === 'granted') return true;
    if (state === 'denied') return false;
    if (typeof handle.requestPermission !== 'function') return false;
    return (await handle.requestPermission({ mode: 'readwrite' })) === 'granted';
  } catch {
    return false;
  }
}

/**
 * Why a picker refused, in the words the tree uses.
 *
 * @param {unknown} error what the picker threw
 * @returns {Reason} which refusal it was
 */
function reasonOf(error) {
  const name = typeof error === 'object' && error !== null && 'name' in error ? String(error.name) : '';
  if (name === 'AbortError') return 'cancelled';
  if (name === 'SecurityError' || name === 'NotAllowedError') return 'denied';
  return 'unsupported';
}

/**
 * Whether a directory's name can be a path component.
 *
 * @param {string} name the directory's name
 * @returns {boolean} true when `/mnt/<name>` names it and nothing else
 */
function nameable(name) {
  return name !== '' && name !== '.' && name !== '..' && !name.includes('/');
}

/**
 * Whether a key is the one that opens the picker.
 *
 * Ctrl+O and nothing else. The console already leaves every ctrl chord alone —
 * `src/display/text.js` returns early on one — so the line being typed is still
 * there after the press, which is what makes this key safe to add without a
 * command of its own.
 *
 * @param {{ ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean, shiftKey?: boolean, key?: string }} event a keydown
 * @returns {boolean} true when this key should open the picker
 */
export function isPickKey(event) {
  return event.ctrlKey === true && !event.metaKey && !event.altKey && !event.shiftKey && event.key?.toLowerCase() === 'o';
}

/**
 * What to say at the console about a pick, as one line.
 *
 * @param {Picked} picked what the pick did
 * @returns {string} the line
 */
export function pickedLine(picked) {
  if (picked.mounted !== null) {
    return picked.already === true ? `already mounted at ${picked.mounted}` : `mounted ${picked.mounted}`;
  }
  if (picked.reason === 'cancelled') return 'no directory mounted: the pick was cancelled';
  if (picked.reason === 'denied') return 'no directory mounted: the browser refused the permission';
  return 'no directory mounted: there is no picker here';
}

/**
 * Ask for a directory and mount it.
 *
 * @param {object} options where the picker and the table are
 * @param {() => Promise<import('../fs/providers/opfs.js').DirectoryHandle & Permitted>} options.pick the picker
 * @param {Vfs} options.vfs the table to mount into
 * @param {import('../fs/providers/opfs.js').LockManager | null} [options.locks=null] `navigator.locks`, when a write should hold one
 * @returns {Promise<Picked>} where it went, or why it did not
 */
export async function mountPicked({ pick, vfs, locks = null }) {
  /** @type {import('../fs/providers/opfs.js').DirectoryHandle & Permitted} */
  let handle;
  try {
    handle = await pick();
  } catch (error) {
    return { mounted: null, reason: reasonOf(error) };
  }

  if (!nameable(handle.name)) return { mounted: null, reason: 'unsupported' };
  if (!(await permitted(handle))) return { mounted: null, reason: 'denied' };

  const mount = `${PICKED_ROOT}/${handle.name}`;
  if (vfs.mounted(mount)) return { mounted: mount, already: true };

  // The root tree is memory, so these answer rather than wait, and one that is
  // already there answers `-7` and is not a reason to stop. The name matters: a
  // `dir` walks directories, and a mount is not an entry in one, so `/mnt/docs`
  // has to exist on the tree before the mount answers below it.
  await vfs.mkdir(PICKED_ROOT);
  await vfs.mkdir(mount);
  vfs.mount(mount, new OpfsProvider({ root: handle, locks }));
  return { mounted: mount };
}
