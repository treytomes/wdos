/**
 * The virtual filesystem: one absolute namespace assembled from mount points.
 *
 * A mount is a normalized absolute path and a provider that owns everything
 * below it. Resolution picks the longest whole-component prefix, strips that
 * prefix and hands the remainder to the provider in its own namespace. Because
 * the provider only ever sees the remainder, `..` cannot climb out of a mount:
 * its own root clamps it, just as `/` clamps the VFS as a whole.
 *
 * Handles are VFS-owned and route later calls back to the mount that opened
 * them. A provider's own handle is private, so two mounts can both answer 1
 * without colliding.
 */

import { normalize } from './path.js';
import { STATUS } from './status.js';

/**
 * What a provider must offer. Buffers are plain `Uint8Array`s: `capacity` is
 * the buffer's length and results are counts or negative {@link STATUS} codes.
 * A provider may answer {@link STATUS.pending} while an async call is in
 * flight; the host polls in that case.
 *
 * @typedef {object} Provider
 * @property {(path: string, flags: number) => number} open
 * @property {(handle: number) => number} close
 * @property {(handle: number, buffer: Uint8Array) => number} read
 * @property {(handle: number, bytes: Uint8Array) => number} write
 * @property {(handle: number, offset: number, whence: number) => number} seek
 * @property {(handle: number, index: number, buffer: Uint8Array) => number} scan
 * @property {(path: string) => number} mkdir
 * @property {(path: string) => number} remove
 */

/** @typedef {{ path: string, provider: Provider }} Mount */

/** @typedef {{ mount: string, path: string, provider: Provider }} Resolution */

/** @type {readonly string[]} methods a mount must supply */
const REQUIRED = ['open', 'close', 'read', 'write', 'seek', 'scan', 'mkdir', 'remove'];

/**
 * Whether `path` is the mount or lives below it, matching whole components:
 * `/dev` claims `/dev` and `/dev/console` but not `/development.txt`.
 *
 * @param {string} path the normalized absolute path to test
 * @param {string} mount the normalized mount path
 * @returns {boolean} true when the mount is the root or a prefix of the path
 */
function covers(path, mount) {
  return mount === '/' || path === mount || path.startsWith(`${mount}/`);
}

/**
 * A table of mounts that speaks the same call surface as a single provider.
 */
export class Vfs {
  constructor() {
    /** @type {Mount[]} */
    this._mounts = [];
    /** @type {Map<number, { mount: Mount, handle: number }>} */
    this._handles = new Map();
    this._next = 1;
  }

  /**
   * Add a mount. Later mounts may overlap earlier ones; resolution always picks
   * the longest prefix, so insertion order does not matter.
   *
   * @param {string} path absolute mount point, normalized before use
   * @param {Provider} provider the provider that owns the subtree
   * @returns {this} the VFS, so mounts can be chained
   * @throws {TypeError} when the provider is missing a required method
   * @throws {RangeError} when the path is relative or already mounted
   */
  mount(path, provider) {
    const normalized = normalize(path);
    if (!normalized.startsWith('/')) throw new RangeError('a mount point must be absolute');
    if (this._mounts.some((entry) => entry.path === normalized)) {
      throw new RangeError(`${normalized} is already mounted`);
    }
    if (!provider || typeof provider !== 'object') {
      throw new TypeError(`a provider for ${normalized} is required`);
    }
    const methods = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (provider));
    for (const name of REQUIRED) {
      if (typeof methods[name] !== 'function') {
        throw new TypeError(`a provider for ${normalized} needs ${name}()`);
      }
    }
    this._mounts.push({ path: normalized, provider });
    return this;
  }

  /** @returns {string[]} the mount points, in insertion order */
  get mounts() {
    return this._mounts.map((entry) => entry.path);
  }

  /** @returns {number} how many handles are open across every mount */
  get openHandles() {
    return this._handles.size;
  }

  /**
   * Resolve a path to its mount and the path the provider will see. The
   * provider path is normalized absolute in its own namespace, so `/dev/x`
   * becomes `/x` at `/dev` and `/dev` itself becomes `/`.
   *
   * @param {string} path absolute or relative path
   * @param {string} [cwd='/'] current directory for relative paths
   * @returns {Resolution | null} the chosen mount, or null when nothing matches
   */
  resolve(path, cwd = '/') {
    const absolute = normalize(path, cwd);
    /** @type {Mount | null} */
    let best = null;
    for (const entry of this._mounts) {
      if (covers(absolute, entry.path) && (!best || entry.path.length > best.path.length)) {
        best = entry;
      }
    }
    if (!best) return null;

    const rest = best.path === '/' ? absolute : absolute.slice(best.path.length) || '/';
    return { mount: best.path, path: normalize(rest), provider: best.provider };
  }

  /**
   * @param {string} path absolute or relative path
   * @param {number} flags bits from {@link import('./status.js').OPEN}
   * @returns {number} a VFS handle, or a negative status
   */
  open(path, flags) {
    const resolved = this.resolve(path);
    if (!resolved) return STATUS.notFound;

    const handle = resolved.provider.open(resolved.path, flags);
    if (handle < 0) return handle;

    const vfsHandle = this._next++;
    const mount = this._mounts.find((entry) => entry.path === resolved.mount);
    if (!mount) return STATUS.notFound;
    this._handles.set(vfsHandle, { mount, handle });
    return vfsHandle;
  }

  /**
   * @param {number} handle the VFS handle to release
   * @returns {number} a zero status, or a negative status
   */
  close(handle) {
    const open = this._handles.get(handle);
    if (!open) return STATUS.badHandle;
    const status = open.mount.provider.close(open.handle);
    if (status < 0) return status;
    this._handles.delete(handle);
    return STATUS.ok;
  }

  /**
   * @param {number} handle an open VFS handle
   * @param {Uint8Array} buffer destination, whose length is the capacity
   * @returns {number} bytes read, or a negative status
   */
  read(handle, buffer) {
    const open = this._handles.get(handle);
    if (!open) return STATUS.badHandle;
    return open.mount.provider.read(open.handle, buffer);
  }

  /**
   * @param {number} handle an open VFS handle
   * @param {Uint8Array} bytes the bytes to write
   * @returns {number} bytes written, or a negative status
   */
  write(handle, bytes) {
    const open = this._handles.get(handle);
    if (!open) return STATUS.badHandle;
    return open.mount.provider.write(open.handle, bytes);
  }

  /**
   * @param {number} handle an open VFS handle
   * @param {number} offset signed displacement
   * @param {number} whence one of {@link import('./status.js').SEEK}
   * @returns {number} the new absolute offset, or a negative status
   */
  seek(handle, offset, whence) {
    const open = this._handles.get(handle);
    if (!open) return STATUS.badHandle;
    return open.mount.provider.seek(open.handle, offset, whence);
  }

  /**
   * @param {number} handle a handle on a directory
   * @param {number} index which entry to fetch
   * @param {Uint8Array} buffer destination, whose length is the capacity
   * @returns {number} bytes written, or a negative status
   */
  scan(handle, index, buffer) {
    const open = this._handles.get(handle);
    if (!open) return STATUS.badHandle;
    return open.mount.provider.scan(open.handle, index, buffer);
  }

  /**
   * @param {string} path absolute or relative path
   * @returns {number} a zero status, or a negative status
   */
  mkdir(path) {
    const resolved = this.resolve(path);
    if (!resolved) return STATUS.notFound;
    return resolved.provider.mkdir(resolved.path);
  }

  /**
   * @param {string} path absolute or relative path
   * @returns {number} a zero status, or a negative status
   */
  remove(path) {
    const resolved = this.resolve(path);
    if (!resolved) return STATUS.notFound;
    return resolved.provider.remove(resolved.path);
  }

  /** Close every handle, so a halted machine leaves nothing open. */
  closeAll() {
    for (const [, open] of this._handles) open.mount.provider.close(open.handle);
    this._handles.clear();
  }
}
