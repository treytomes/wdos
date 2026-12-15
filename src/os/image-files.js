/**
 * The files an image carries: the ones a session wrote into the tree.
 *
 * An image is the session's heap and the words that index it, its scripts, and
 * this: every file the machine wrote since it booted. Without it a restored
 * session finds its programs and not its data, which is half a session.
 *
 * The machine's own store is the one that knows what was written: `Host` records
 * the path of every open that asks for writing, every `mkdir` and every `unlink`,
 * and this module turns that record into a section a file can hold and back into
 * the tree. A path under `/dev` is not recorded: a device belongs to the machine,
 * not to the session, and writing one back would be a program talking to a device
 * that is not there.
 *
 * The section is self-describing and little-endian, like the image's header: how
 * many files it had no room for, a count, then for each entry its kind, its path
 * and, for a file, its bytes.
 *   `u32 dropped`, `u32 count`
 *   `u32 kind`, `u32 path_len`, path bytes, `u32 data_len`, data bytes
 *
 * The section has a fixed room, so a session that wrote more than it holds gets an
 * image with the files that fit and a count of the ones it left out — the same
 * answer the script record gives a session that loads more scripts than it holds.
 *
 * @remarks Nothing here waits on anything but the filesystem's own promise: the
 *   kernel sees one answer for the whole section, and the retry that is still out
 *   is joined by the host rather than repeated.
 */

import { normalize } from '../fs/path.js';
import { OPEN, STATUS } from '../fs/status.js';

/** @typedef {import('../fs/vfs.js').Vfs} Vfs */

/** What an entry says about a path. */
export const FILE_KIND = Object.freeze({
  /** A file, with the bytes it held when the image was taken. */
  file: 0,
  /** A directory, so one a session made and left empty comes back. */
  dir: 1,
  /** A name the session removed, so the restored tree does not still have it. */
  gone: 2,
});

/**
 * An entry of the section.
 *
 * @typedef {object} FileEntry
 * @property {number} kind a {@link FILE_KIND}
 * @property {string} path the absolute path
 * @property {Uint8Array | null} data the file's bytes, for a file
 */

/**
 * The most room an image's file section gets. A session that wrote more than
 * this does not lose its image: the files that fit travel and the count of the
 * rest is in the section.
 */
export const IMAGE_FILES_ROOM = 1024 * 1024;

/** The section's own words: the count of files it left out, and its entries. */
const SECTION_HEAD = 8;

/** What one entry takes, before its path and its bytes. */
const ENTRY_HEAD = 12;

/** The most bytes one read of a file asks for. */
const READ_ROOM = 65536;

/** A step of a collection that did not answer at once. */
const ASYNC = Symbol('async');

/**
 * Read a whole file through a tree that answers now.
 *
 * @param {Vfs} vfs the tree to read
 * @param {string} path the file's absolute path
 * @returns {Uint8Array | null | typeof ASYNC} its bytes, null when it cannot be
 *   read, or {@link ASYNC} when the tree answers later than this call
 */
function readWholeNow(vfs, path) {
  const fd = vfs.open(path, OPEN.read);
  if (fd instanceof Promise) {
    fd.then((handle) => {
      if (typeof handle === 'number' && handle >= 0) vfs.close(handle);
    });
    return ASYNC;
  }
  if (typeof fd !== 'number' || fd < 0) return null;

  /** @type {Uint8Array[]} */
  const parts = [];
  let total = 0;
  for (;;) {
    const buffer = new Uint8Array(READ_ROOM);
    const count = vfs.read(fd, buffer);
    if (count instanceof Promise) {
      count.then(() => vfs.close(fd));
      return ASYNC;
    }
    if (typeof count !== 'number' || count <= 0) break;
    parts.push(buffer.subarray(0, count));
    total += count;
  }
  vfs.close(fd);

  const data = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    data.set(part, at);
    at += part.length;
  }
  return data;
}

/**
 * Read a whole file through a tree.
 *
 * @param {Vfs} vfs the tree to read
 * @param {string} path the file's absolute path
 * @returns {Promise<Uint8Array | null>} its bytes, or null when it cannot be read
 */
async function readWhole(vfs, path) {
  const fd = await vfs.open(path, OPEN.read);
  if (typeof fd !== 'number' || fd < 0) return null;

  /** @type {Uint8Array[]} */
  const parts = [];
  let total = 0;
  try {
    for (;;) {
      const buffer = new Uint8Array(READ_ROOM);
      const count = await vfs.read(fd, buffer);
      if (typeof count !== 'number' || count <= 0) break;
      parts.push(buffer.subarray(0, count));
      total += count;
    }
  } finally {
    await vfs.close(fd);
  }

  const data = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    data.set(part, at);
    at += part.length;
  }
  return data;
}

/**
 * Make the directories a path needs, so a file can be written under them. A
 * directory that is already there answers a status, which is no failure.
 *
 * @param {Vfs} vfs the tree to write
 * @param {string} path the file's absolute path
 * @returns {Promise<void>} resolves once every prefix has been asked for
 */
async function makeDirs(vfs, path) {
  const parts = path.split('/').filter((part) => part !== '');
  parts.pop();
  let prefix = '';
  for (const part of parts) {
    prefix += `/${part}`;
    await vfs.mkdir(prefix);
  }
}

/**
 * Write a whole file through a tree, making the directories it needs.
 *
 * @param {Vfs} vfs the tree to write
 * @param {string} path the file's absolute path
 * @param {Uint8Array} data what to put there
 * @returns {Promise<number>} {@link STATUS.ok}, or a status that stopped it
 */
async function writeWhole(vfs, path, data) {
  await makeDirs(vfs, path);
  const fd = await vfs.open(path, OPEN.write | OPEN.create | OPEN.truncate);
  if (typeof fd !== 'number') return STATUS.invalid;
  if (fd < 0) return fd;

  let written = 0;
  /** @type {number} */
  let status = STATUS.ok;
  while (written < data.length) {
    const count = await vfs.write(fd, data.subarray(written));
    if (typeof count !== 'number' || count < 0) {
      status = typeof count === 'number' ? count : STATUS.invalid;
      break;
    }
    if (count === 0) break;
    written += count;
  }
  const closed = await vfs.close(fd);
  if (status === STATUS.ok && typeof closed === 'number' && closed < 0) status = closed;
  return status;
}

/**
 * The section for the paths a machine wrote, with the bytes each holds now.
 *
 * A file that cannot be read when the image is taken — a device, a path another
 * mount answered for — is left out rather than carried empty: an image must not
 * turn a device into a file.
 *
 * @param {Vfs} vfs the tree the machine wrote into
 * @param {Map<string, number>} written the paths it wrote, and what each is
 * @param {string | null} [except] a path to leave out, such as the image's own file
 * @param {number} [room=IMAGE_FILES_ROOM] how many bytes the section may take: a
 *   file that would not fit is left out and counted
 * @returns {Uint8Array | Promise<Uint8Array>} the section, ready to follow an
 *   image's session part, or the promise of one when the tree answers later. A
 *   tree in memory answers now, so a save on one never has to wait.
 */
export function collectFiles(vfs, written, except = null, room = IMAGE_FILES_ROOM) {
  const now = collectNow(vfs, written, except, room);
  return now === ASYNC ? collectLater(vfs, written, except, room) : now;
}

/**
 * Collect the section from a tree that answers now.
 *
 * @param {Vfs} vfs the tree the machine wrote into
 * @param {Map<string, number>} written the paths it wrote, and what each is
 * @param {string | null} except a path to leave out
 * @param {number} room how many bytes the section may take
 * @returns {Uint8Array | typeof ASYNC} the section, or {@link ASYNC} for a tree
 *   that cannot answer this call
 */
function collectNow(vfs, written, except, room) {
  /** @type {FileEntry[]} */
  const entries = [];
  let size = SECTION_HEAD;
  let dropped = 0;
  for (const [path, kind] of written) {
    if (path === except) continue;
    /** @type {Uint8Array | null} */
    let data = null;
    if (kind === FILE_KIND.file) {
      const read = readWholeNow(vfs, path);
      if (read === ASYNC) return ASYNC;
      if (read === null) continue;
      data = read;
    }
    const entrySize = ENTRY_HEAD + utf8(path).length + (data?.length ?? 0);
    if (size + entrySize > room) {
      dropped += 1;
      continue;
    }
    size += entrySize;
    entries.push({ kind, path, data });
  }
  // A session that wrote nothing, and left nothing out, adds nothing: an image
  // without files is the image it was before this section existed.
  if (entries.length === 0 && dropped === 0) return new Uint8Array(0);
  return encodeFiles(entries, dropped);
}

/**
 * Collect the section from a tree that answers later.
 *
 * @param {Vfs} vfs the tree the machine wrote into
 * @param {Map<string, number>} written the paths it wrote, and what each is
 * @param {string | null} except a path to leave out
 * @param {number} room how many bytes the section may take
 * @returns {Promise<Uint8Array>} the section
 */
async function collectLater(vfs, written, except, room) {
  /** @type {FileEntry[]} */
  const entries = [];
  let size = SECTION_HEAD;
  let dropped = 0;
  for (const [path, kind] of written) {
    if (path === except) continue;
    /** @type {Uint8Array | null} */
    let data = null;
    if (kind === FILE_KIND.file) {
      const read = await readWhole(vfs, path);
      if (read === null) continue;
      data = read;
    }
    const entrySize = ENTRY_HEAD + utf8(path).length + (data?.length ?? 0);
    if (size + entrySize > room) {
      dropped += 1;
      continue;
    }
    size += entrySize;
    entries.push({ kind, path, data });
  }
  if (entries.length === 0 && dropped === 0) return new Uint8Array(0);
  return encodeFiles(entries, dropped);
}

/**
 * Turn entries into the section an image carries.
 *
 * @param {FileEntry[]} entries what to write down
 * @param {number} [dropped=0] how many files the room could not hold
 * @returns {Uint8Array} the section
 */
export function encodeFiles(entries, dropped = 0) {
  let size = SECTION_HEAD;
  for (const entry of entries) {
    size += ENTRY_HEAD + utf8(entry.path).length + (entry.data?.length ?? 0);
  }

  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, dropped, true);
  view.setUint32(4, entries.length, true);
  let at = SECTION_HEAD;
  for (const entry of entries) {
    const path = utf8(entry.path);
    const data = entry.data ?? new Uint8Array(0);
    view.setUint32(at, entry.kind, true);
    view.setUint32(at + 4, path.length, true);
    at += 8;
    bytes.set(path, at);
    at += path.length;
    view.setUint32(at, data.length, true);
    at += 4;
    bytes.set(data, at);
    at += data.length;
  }
  return bytes;
}

/**
 * Read the section an image carries.
 *
 * @param {Uint8Array} bytes the section, from the end of the image's session part
 * @returns {FileEntry[]} the entries, or an empty list when the section is not one
 */
export function decodeFiles(bytes) {
  /** @type {FileEntry[]} */
  const entries = [];
  if (bytes.length < SECTION_HEAD) return entries;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(4, true);
  let at = SECTION_HEAD;
  for (let index = 0; index < count; index += 1) {
    if (at + 8 > bytes.length) return [];
    const kind = view.getUint32(at, true);
    const pathLength = view.getUint32(at + 4, true);
    at += 8;
    if (at + pathLength + 4 > bytes.length) return [];
    const path = decode(bytes.subarray(at, at + pathLength));
    at += pathLength;
    const dataLength = view.getUint32(at, true);
    at += 4;
    if (at + dataLength > bytes.length) return [];
    const data = bytes.slice(at, at + dataLength);
    at += dataLength;
    if (kind > FILE_KIND.gone || path === '') return [];
    let clean = '';
    try {
      clean = normalize(path);
    } catch {
      return [];
    }
    entries.push({ kind, path: clean, data });
  }
  if (at !== bytes.length) return [];
  return entries;
}

/**
 * How many files a section says it had no room for: what a save left out, so the
 * line that says the image is smaller than the session can say it too.
 *
 * @param {Uint8Array} bytes the section an image carries
 * @returns {number} the count the section holds, or zero without one
 */
export function leftOutFiles(bytes) {
  if (bytes.length < SECTION_HEAD) return 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(0, true);
}

/**
 * Put a section's entries back into a tree: a file's bytes, a directory, or a
 * name removed again. It runs before a restored session starts over, so a tree
 * that never had what the session wrote has it afterwards.
 *
 * @param {Vfs} vfs the tree to write
 * @param {Uint8Array} bytes the section an image carries
 * @returns {Promise<number>} {@link STATUS.ok}, or the first status that stopped it
 */
export async function applyFiles(vfs, bytes) {
  const entries = decodeFiles(bytes);
  if (entries.length === 0 && bytes.length > SECTION_HEAD) return STATUS.invalid;
  const permission = filesMutationStatus(vfs, entries);
  if (permission !== STATUS.ok) return permission;

  for (const entry of entries) {
    if (entry.kind === FILE_KIND.gone) {
      const status = await vfs.remove(entry.path);
      if (typeof status === 'number' && status < 0 && status !== STATUS.notFound) return status;
      continue;
    }
    if (entry.kind === FILE_KIND.dir) {
      await makeDirs(vfs, entry.path);
      const status = await vfs.mkdir(entry.path);
      if (typeof status === 'number' && status < 0 && status !== STATUS.invalid) return status;
      continue;
    }
    const status = await writeWhole(vfs, entry.path, entry.data ?? new Uint8Array(0));
    if (status < 0) return status;
  }
  return STATUS.ok;
}

/**
 * Preflight the entire image before changing any file or closing live handles.
 * Restoring an image is not permission to edit system files or talk to devices.
 * @param {Vfs} vfs the view receiving the image
 * @param {FileEntry[]} entries decoded entries
 * @returns {number} ok, or the first refused mutation
 */
export function filesMutationStatus(vfs, entries) {
  for (const entry of entries) {
    const operation = entry.kind === FILE_KIND.gone ? 'remove' : entry.kind === FILE_KIND.dir ? 'mkdir' : 'write';
    const status = vfs.mutationStatus(entry.path, operation, false);
    if (status !== STATUS.ok) return status;
  }
  return STATUS.ok;
}

/**
 * @param {string} text the path to encode
 * @returns {Uint8Array} its UTF-8 bytes
 */
function utf8(text) {
  return new TextEncoder().encode(text);
}

/**
 * @param {Uint8Array} bytes the bytes to decode
 * @returns {string} the text they hold
 */
function decode(bytes) {
  return new TextDecoder().decode(bytes);
}
