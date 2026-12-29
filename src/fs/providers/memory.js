/**
 * An in-memory filesystem provider: a tree of `Map`-backed directories whose
 * leaves hold byte arrays. It is the provider every headless pace uses, and the
 * reference the OPFS provider has to match. Nodes keep a modified timestamp and
 * a read-only bit; handles hold an offset into the node they were opened on.
 *
 * Paths are absolute in the provider's own namespace, so `/` means the provider
 * root. The VFS strips its mount prefix before calling in, which is why `..`
 * here can never climb out of the provider: `normalize` clamps it at `/`.
 */

import { normalize } from '../path.js';
import { OPEN, SEEK, STATUS } from '../status.js';
import { extendBytes } from '../byte-storage.js';

/** @type {WeakMap<object,number>} */
const ids = new WeakMap();
let nextId = 1;
/** @param {object} value transient identity, never authority */
export function objectId(value) {
  let id = ids.get(value);
  if (id === undefined) { id = nextId++; ids.set(value, id); }
  return id;
}

/**
 * A directory node: names children in insertion order, which is the order
 * `scan` walks them. `names` is the key array `scan` walks, built on first use
 * and dropped whenever the children change: `scan` is called once per entry, so
 * rebuilding it every time made listing a directory of n names cost n².
 *
 * @typedef {object} DirectoryNode
 * @property {'directory'} kind
 * @property {Map<string, FsNode>} children
 * @property {string[] | null} names the children's names, or null when stale
 * @property {boolean} readonly
 * @property {number} modified milliseconds since the epoch
 */

/** A file node: a byte string with a length and a timestamp. */
/**
 * @typedef {object} FileNode
 * @property {'file'} kind
 * @property {Uint8Array} data
 * @property {boolean} readonly
 * @property {number} modified milliseconds since the epoch
 */

/** @typedef {DirectoryNode | FileNode} FsNode */

/**
 * One open handle. The offset belongs to the handle, not the node, so two
 * programs reading the same file cannot move each other's cursor.
 *
 * @typedef {object} OpenHandle
 * @property {FsNode} node
 * @property {number} flags
 * @property {number} offset
 */

/**
 * Walk from the root to a normalized absolute path, returning null at the
 * first missing component or when a component is not a directory.
 *
 * @param {DirectoryNode} root the tree's root
 * @param {string} path a normalized absolute path
 * @returns {FsNode | null} the node at the path, or null
 */
function nodeAt(root, path) {
  /** @type {FsNode} */
  let node = root;
  for (const part of path.split('/')) {
    if (part === '') continue;
    if (node.kind !== 'directory') return null;
    const next = node.children.get(part);
    if (!next) return null;
    node = next;
  }
  return node;
}

/**
 * The parent directory and final component of a normalized absolute path.
 *
 * @param {DirectoryNode} root the tree's root
 * @param {string} path a normalized absolute path
 * @returns {{ parent: DirectoryNode, name: string } | null} null at the root or
 *   when the parent is missing or not a directory
 */
function parentAt(root, path) {
  const parts = path.split('/').filter((part) => part !== '');
  const name = parts.pop();
  if (name === undefined) return null;
  const parent = nodeAt(root, `/${parts.join('/')}`);
  return parent && parent.kind === 'directory' ? { parent, name } : null;
}

/**
 * A byte array of `length` zeroed bytes, used when a write extends a file.
 *
 * @param {number} length how many bytes
 * @returns {Uint8Array} the fresh bytes
 */
function zeros(length) {
  return new Uint8Array(length);
}

/**
 * The child names of a directory, in insertion order, from the cache when it is
 * still good.
 *
 * @param {DirectoryNode} node the directory to list
 * @returns {string[]} its children's names
 */
function namesOf(node) {
  if (node.names === null) node.names = [...node.children.keys()];
  return node.names;
}

/**
 * A filesystem tree in memory, with the same call surface a provider needs.
 *
 * @example
 * const fs = new MemoryProvider({ now: () => 0 });
 * const h = fs.open('/hello', OPEN.write | OPEN.create);
 * fs.write(h, new TextEncoder().encode('hi'));
 */
export class MemoryProvider {
  /**
   * @param {object} [options] configuration
   * @param {() => number} [options.now] timestamp source for modified nodes
   */
  constructor({ now = () => Date.now() } = {}) {
    this._now = now;
    /** @type {DirectoryNode} */
    this._root = { kind: 'directory', children: new Map(), names: null, readonly: false, modified: now() };
    /** @type {Map<number, OpenHandle>} */
    this._handles = new Map();
    this._next = 1;
  }

  /** @returns {DirectoryNode} the root, for checks that inspect the tree */
  get root() {
    return this._root;
  }

  /** @returns {number} how many handles are open */
  get openHandles() {
    return this._handles.size;
  }
  /** Plain entries, no symlink operations; callers must reserve a fresh tree. */
  get safeExtraction() { return true; }

  /** @param {string} path */
  listing(path) {
    const node = nodeAt(this._root, path);
    if (!node) return STATUS.notFound;
    if (node.kind !== 'directory') return STATUS.notDirectory;
    return Array.from(node.children, ([name,child]) => (child.kind === 'directory' ? 'd' : 'f') + name);
  }

  /** @param {string} path @param {boolean} listing */
  picker(path, listing) {
    const node = nodeAt(this._root, path);
    if (!listing) return !node ? 'm' : node.kind === 'directory' ? `d:${objectId(node)}` : `f:${objectId(node)}:${node.modified}:${node.data.length}`;
    if (node?.kind !== 'directory' || node.children.size > 256) throw new Error('not a bounded directory');
    return Array.from(node.children, ([name,child]) => (child.kind === 'directory' ? 'd' : 'f') + name);
  }

  /**
   * Open a path, optionally creating or truncating a file.
   *
   * @param {string} path absolute path in the provider's namespace
   * @param {number} [flags=OPEN.read] bits from {@link OPEN}
   * @returns {number} a handle at or above zero, or a negative {@link STATUS}
   */
  open(path, flags = OPEN.read) {
    let target;
    try {
      target = normalize(path);
    } catch {
      return STATUS.invalid;
    }

    const writing = (flags & OPEN.write) !== 0;
    let node = nodeAt(this._root, target);

    if (!node) {
      if ((flags & OPEN.create) === 0) return STATUS.notFound;
      const parent = parentAt(this._root, target);
      if (!parent) return STATUS.notFound;
      if (parent.parent.readonly) return STATUS.invalid;
      if (parent.parent.children.has(parent.name)) return STATUS.invalid;
      node = {
        kind: 'file',
        data: zeros(0),
        readonly: false,
        modified: this._now(),
      };
      parent.parent.children.set(parent.name, node);
      parent.parent.names = null;
    }

    if (node.kind === 'file' && writing && (flags & OPEN.truncate) !== 0) {
      if (node.readonly) return STATUS.invalid;
      node.data = zeros(0);
      node.modified = this._now();
    }
    if (writing && node.readonly) return STATUS.invalid;

    const handle = this._next++;
    this._handles.set(handle, { node, flags, offset: 0 });
    return handle;
  }

  /**
   * Close a handle.
   *
   * @param {number} handle the handle to release
   * @returns {number} {@link STATUS.ok}, or {@link STATUS.badHandle}
   */
  close(handle) {
    if (!this._handles.delete(handle)) return STATUS.badHandle;
    return STATUS.ok;
  }

  /**
   * Read bytes at a handle's offset and advance it. Zero bytes means end of
   * file, which is success, not an error.
   *
   * @param {number} handle the open handle
   * @param {Uint8Array} buffer destination; `buffer.length` is the capacity
   * @returns {number} bytes read, or a negative {@link STATUS}
   */
  read(handle, buffer) {
    const open = this._handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.node.kind === 'directory') return STATUS.isDirectory;
    if ((open.flags & OPEN.write) !== 0 && (open.flags & OPEN.read) === 0) {
      return STATUS.invalid;
    }

    const count = Math.min(buffer.length, Math.max(0, open.node.data.length - open.offset));
    if (count > 0) buffer.set(open.node.data.subarray(open.offset, open.offset + count));
    open.offset += count;
    return count;
  }

  /**
   * Write bytes at a handle's offset and advance it, extending the file with
   * zeroed bytes when the write passes the end.
   *
   * @param {number} handle the open handle
   * @param {Uint8Array} bytes the bytes to write
   * @returns {number} bytes written, or a negative {@link STATUS}
   */
  write(handle, bytes) {
    const open = this._handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.node.kind === 'directory') return STATUS.isDirectory;
    if ((open.flags & OPEN.write) === 0) return STATUS.invalid;
    if (open.node.readonly) return STATUS.invalid;

    const file = open.node;
    const end = open.offset + bytes.length;
    if (end > file.data.length) {
      try { file.data = extendBytes(file.data, end); }
      catch { return STATUS.noSpace; }
    }
    file.data.set(bytes, open.offset);
    open.offset = end;
    file.modified = this._now();
    return bytes.length;
  }

  /**
   * Move a handle's offset from the start, the current position or the end.
   * Offsets may be set past the end of a file; the next write fills the gap.
   *
   * @param {number} handle the open handle
   * @param {number} offset signed displacement
   * @param {number} [whence=SEEK.start] one of {@link SEEK}
   * @returns {number} the new absolute offset, or a negative {@link STATUS}
   */
  seek(handle, offset, whence = SEEK.start) {
    const open = this._handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.node.kind === 'directory') return STATUS.isDirectory;
    if (!Number.isInteger(offset)) return STATUS.invalid;

    const size = open.node.data.length;
    let base;
    if (whence === SEEK.start) base = 0;
    else if (whence === SEEK.current) base = open.offset;
    else if (whence === SEEK.end) base = size;
    else return STATUS.invalid;

    const next = base + offset;
    if (next < 0) return STATUS.invalid;
    open.offset = next;
    return next;
  }

  /**
   * Write one directory entry name into a buffer, as UTF-8 bytes. Index zero is
   * `.`, one is `..`, and the rest are the children in insertion order. Zero
   * bytes means there is no entry at that index.
   *
   * @param {number} handle a handle on a directory
   * @param {number} index which entry to fetch
   * @param {Uint8Array} buffer destination; `buffer.length` is the capacity
   * @returns {number} bytes written, or a negative {@link STATUS}
   */
  scan(handle, index, buffer) {
    const open = this._handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.node.kind !== 'directory') return STATUS.notDirectory;
    if (!Number.isInteger(index) || index < 0) return STATUS.invalid;

    /** @type {string | undefined} */
    let name;
    if (index === 0) name = '.';
    else if (index === 1) name = '..';
    else name = namesOf(open.node)[index - 2];
    if (name === undefined) return STATUS.ok;

    const bytes = new TextEncoder().encode(name);
    const count = Math.min(bytes.length, buffer.length);
    buffer.set(bytes.subarray(0, count));
    return count;
  }

  /**
   * Create an empty directory. The parent must exist and be writable.
   *
   * @param {string} path absolute path in the provider's namespace
   * @returns {number} {@link STATUS.ok} or a negative {@link STATUS}
   */
  mkdir(path) {
    let target;
    try {
      target = normalize(path);
    } catch {
      return STATUS.invalid;
    }
    if (target === '/') return STATUS.invalid;

    const parent = parentAt(this._root, target);
    if (!parent) return STATUS.notFound;
    if (parent.parent.readonly) return STATUS.invalid;
    if (parent.parent.children.has(parent.name)) return STATUS.invalid;

    parent.parent.children.set(parent.name, {
      kind: 'directory',
      children: new Map(),
      names: null,
      readonly: false,
      modified: this._now(),
    });
    parent.parent.names = null;
    return STATUS.ok;
  }

  /**
   * Remove a file or an empty directory. A non-empty directory is rejected
   * rather than recursively deleted.
   *
   * @param {string} path absolute path in the provider's namespace
   * @returns {number} {@link STATUS.ok} or a negative {@link STATUS}
   */
  remove(path) {
    let target;
    try {
      target = normalize(path);
    } catch {
      return STATUS.invalid;
    }
    if (target === '/') return STATUS.invalid;

    const parent = parentAt(this._root, target);
    if (!parent) return STATUS.notFound;
    const node = parent.parent.children.get(parent.name);
    if (!node) return STATUS.notFound;
    if (parent.parent.readonly) return STATUS.invalid;
    if (node.kind === 'directory' && node.children.size > 0) return STATUS.invalid;

    parent.parent.children.delete(parent.name);
    parent.parent.names = null;
    return STATUS.ok;
  }
}
