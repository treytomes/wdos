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

import { MemoryProvider, objectId } from './providers/memory.js';
import { expandHome, normalize } from './path.js';
import { listingPages } from './listing.js';
import { OPEN, STATUS } from './status.js';
import { ConsoleProvider, DEVICES } from './providers/console.js';
import { AudioProvider } from './providers/audio.js';
import { EXTRACTION_SAFE_QUERY } from './extraction.js';
import { HashProvider } from './providers/hash.js';
import { InflateProvider } from './providers/inflate.js';
import { ClipboardProvider } from './providers/clipboard.js';
import { ToastProvider } from './providers/toast.js';

/**
 * What a provider must offer. Buffers are plain `Uint8Array`s: `capacity` is
 * the buffer's length and results are counts or negative {@link STATUS} codes.
 * A provider that cannot answer at once returns a promise instead of a number,
 * which is how a mount waits for OPFS. The VFS passes that answer through, and
 * the host joins the retry to the request in flight, so a call is either a
 * number or the promise of one and never a half-registered handle.
 *
 * @typedef {object} Provider
 * @property {(path:string, signal?:AbortSignal) => number|string[]|Promise<number|string[]>} [listing] private typed ls snapshot or status
 * @property {(path:string, listing:boolean) => string|string[]|Promise<string|string[]>} [picker] private metadata, no content reads
 * @property {(path: string, flags: number) => number | Promise<number>} open
 * @property {(handle: number) => number | Promise<number>} close
 * @property {(handle: number, buffer: Uint8Array) => number | Promise<number>} read
 * @property {(handle: number, bytes: Uint8Array) => number | Promise<number>} write
 * @property {(handle: number, offset: number, whence: number) => number | Promise<number>} seek
 * @property {(handle: number, index: number, buffer: Uint8Array) => number | Promise<number>} scan
 * @property {(path: string) => number | Promise<number>} mkdir
 * @property {(path: string) => number | Promise<number>} remove
 * @property {(handle: number, request: number, buffer: Uint8Array) => number | Promise<number>} [control] optional terminal controls
 * @property {boolean} [safeExtraction] host attests ordinary fresh-tree creation and confined paths, absent concurrent tree mutation
 */

/** @typedef {{ path: string, provider: Provider }} Mount */

/**
 * Where a path lives. It carries the mount itself rather than its name, so a
 * caller that has resolved once hands the provider its subpath without searching
 * the table again — a second search could fail and leave the provider's handle
 * open with nobody holding it.
 *
 * @typedef {{ mount: Mount, path: string }} Resolution
 */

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
  /** @param {{ restricted?: boolean }} [options] trusted by default; VM views are restricted */
  constructor({ restricted = false } = {}) {
    this._restricted = restricted;
    /** @type {Mount[]} */
    this._mounts = [];
    /** @type {WeakMap<HashProvider, HashProvider>} */ this._hashes = new WeakMap();
    /** @type {WeakMap<InflateProvider, InflateProvider>} */ this._inflaters = new WeakMap();
    /** @type {WeakMap<ClipboardProvider, ClipboardProvider>} */ this._clipboards = new WeakMap();
    /** @type {WeakMap<ToastProvider,ToastProvider>} */ this._toasts=new WeakMap();
    /** @type {Map<number, { mount: Mount, handle: number, flags: number, writable: boolean }>} */
    this._handles = new Map();
    /** @type {WeakMap<Provider, () => boolean>} */
    this._listingChecks = new WeakMap();
    this._handleCount = { value: 0 };
    /** @type {(() => void) | null} */
    this._consoleClear = null;
    /** @type {((request: number, buffer: Uint8Array) => number | Promise<number>) | null} */
    this._consoleControl = null;
    /** @type {((buffer: Uint8Array) => number | Promise<number>) | null} */
    this._consoleRead = null;
    /** @type {((bytes: Uint8Array) => number) | null} */
    this._consoleSink = null;
    /** @type {WeakMap<ConsoleProvider, ConsoleProvider>} */
    this._consoles = new WeakMap();
    /** @type {WeakMap<AudioProvider, AudioProvider>} */
    this._audio = new WeakMap();
    /** Counters survive this Host view's successful restore; numeric authority
     * is never reused, and trusted startup views do not share these counters.
     * @type {WeakMap<AudioProvider,{owner:number,clip:number,voice:number}>} */
    this._audioNext = new WeakMap();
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
  /**
   * Whether something is mounted at a path, so a caller that mounts a device can
   * leave a tree that already has one alone.
   *
   * @param {string} path the mount point to test
   * @returns {boolean} true when a provider is mounted there
   */
  mounted(path) {
    return this._mounts.some((entry) => entry.path === path);
  }

  /**
   * Mount a provider at a path.
   *
   * @param {string} path the mount point; it must be absolute
   * @param {Provider} provider the filesystem behind it
   * @returns {this} the table, so mounts chain
   * @throws {RangeError} when the path is relative or already mounted
   * @throws {TypeError} when the provider is missing a call
   */
  mount(path, provider) {
    if (this._restricted) throw new Error('a user filesystem cannot change mounts');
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

  /**
   * Put another provider at a mount point that has one, as a disk is swapped
   * in its slot: nothing is copied, and the old provider's files stay where
   * they are. A handle opened before the swap keeps the mount it was opened
   * on, so a file already open on the old disk reads, writes and closes there;
   * everything opened after it finds the new one.
   *
   * @param {string} path the mount point; it must be mounted already
   * @param {Provider} provider the filesystem to put there
   * @returns {Provider} the provider it replaced
   * @throws {RangeError} when nothing is mounted at the path
   * @throws {TypeError} when the provider is missing a call
   */
  remount(path, provider) {
    if (this._restricted) throw new Error('a user filesystem cannot change mounts');
    const normalized = normalize(path);
    const at = this._mounts.findIndex((entry) => entry.path === normalized);
    if (at < 0) throw new RangeError(`${normalized} is not mounted`);
    if (!provider || typeof provider !== 'object') {
      throw new TypeError(`a provider for ${normalized} is required`);
    }
    const methods = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (provider));
    for (const name of REQUIRED) {
      if (typeof methods[name] !== 'function') {
        throw new TypeError(`a provider for ${normalized} needs ${name}()`);
      }
    }
    const previous = /** @type {Mount} */ (this._mounts[at]);
    // A new entry, not the old one changed: a handle holds the entry it was
    // opened through, and that is what keeps it on the old disk.
    this._mounts[at] = { path: normalized, provider };
    return previous.provider;
  }

  /** @returns {string[]} the mount points, in insertion order */
  get mounts() {
    return this._mounts.map((entry) => entry.path);
  }

  /** @returns {number} how many handles are open across the shared filesystem's views */
  get openHandles() {
    return this._handleCount.value;
  }

  /**
   * A VM's view shares the live mount table, never the trusted handle table.
   * Startup can still seed files and remount /home through the original view.
   * @param {{ clear?: () => void, control?: (request: number, buffer: Uint8Array) => number | Promise<number>, read?: (buffer: Uint8Array) => number | Promise<number>, sink?: (bytes: Uint8Array) => number }} [options] the owning console's I/O and controls
   * @returns {Vfs} a fresh restricted view, with its own handles
   */
  userView({ clear, control, read, sink } = {}) {
    const view = new Vfs({ restricted: true });
    view._mounts = this._mounts;
    view._handleCount = this._handleCount;
    view._consoleClear = clear ?? null;
    view._consoleControl = control ?? null;
    view._consoleRead = read ?? null;
    view._consoleSink = sink ?? null;
    return view;
  }

  /**
   * Check after normalization, matching whole path components. Mount roots and
   * their ancestors cannot be removed. Device writes are I/O, not file edits;
   * db records may be removed, but the db device itself may not.
   * @param {string} path absolute or relative path
   * @param {'write' | 'mkdir' | 'remove'} operation mutation requested
   * @param {boolean} [deviceIO=true] false for image restoration
   * @returns {number} ok, readOnly, or invalid path status
   */
  mutationStatus(path, operation, deviceIO = true) {
    const found = this.locate(path);
    if ('status' in found) return found.status;
    if (!this._restricted) return STATUS.ok;
    const { mount, path: local } = found.resolution;
    const full = mount.path === '/' ? local : `${mount.path}${local === '/' ? '' : local}`;
    // Opening an existing device for output is I/O even at its mount root.
    // Providers decide which control/record paths exist; the VM cannot mount
    // new devices or create entries in /dev's fixed directory.
    if (deviceIO && operation === 'write' && full.startsWith('/dev/') &&
      (mount.path.startsWith('/dev/') ||
        (mount.path === '/dev' && DEVICES.includes(full.slice('/dev/'.length))))) return STATUS.ok;
    if (this._mounts.some((entry) => full === entry.path ||
      (operation === 'remove' && covers(entry.path, full)))) return STATUS.readOnly;
    if (['/home', '/tmp', '/mnt/host'].some((root) => full.startsWith(`${root}/`) &&
      (root !== '/mnt/host' || this.mounted(root)))) return STATUS.ok;
    if (deviceIO && full.startsWith('/dev/')) {
      if (operation === 'remove' && mount.path === '/dev/db' && full.startsWith('/dev/db/')) return STATUS.ok;
    }
    return STATUS.readOnly;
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
    const absolute = normalize(expandHome(path), cwd);
    /** @type {Mount | null} */
    let best = null;
    for (const entry of this._mounts) {
      if (covers(absolute, entry.path) && (!best || entry.path.length > best.path.length)) {
        best = entry;
      }
    }
    if (!best) return null;

    const rest = best.path === '/' ? absolute : absolute.slice(best.path.length) || '/';
    return { mount: best, path: normalize(rest) };
  }

  /**
   * Resolve a path the way a syscall has to: answering a status instead of
   * throwing.
   *
   * `normalize` throws on a component that is too long or holds a NUL, and an
   * empty path has no meaning at all. None of that may escape `syscall`, so this
   * turns every one of them into `STATUS.invalid` and an unmatched path into
   * `STATUS.notFound`.
   *
   * @param {string} path absolute or relative path
   * @param {string} [cwd='/'] current directory for relative paths
   * @returns {{ resolution: Resolution } | { status: number }} where it lives, or why not
   */
  locate(path, cwd = '/') {
    if (typeof path !== 'string' || path === '') return { status: STATUS.invalid };
    /** @type {Resolution | null} */
    let resolved;
    try {
      resolved = this.resolve(path, cwd);
    } catch {
      return { status: STATUS.invalid };
    }
    if (!resolved) return { status: STATUS.notFound };
    return { resolution: resolved };
  }

  /**
   * @param {string} path absolute or relative path
   * @param {AbortSignal} [signal] only for private listings
   * @param {number} flags bits from {@link import('./status.js').OPEN}
   * @returns {number | Promise<number>} a VFS handle, a negative status, or the
   *   handle arriving after a provider that cannot answer at once
   */
  open(path, flags, signal = undefined) {
    const found = this.locate(path);
    if ('status' in found) return found.status;

    let { mount } = found.resolution;
    const { path: providerPath } = found.resolution;
    if (flags === 65537) {
      if (this._restricted && mount.provider instanceof HashProvider) {
        const source = mount.provider;
        if (!this._hashes.has(source)) this._hashes.set(source, source.forHost());
      }
      if (this._restricted && mount.provider instanceof InflateProvider) {
        const source = mount.provider;
        if (!this._inflaters.has(source)) this._inflaters.set(source, source.forHost());
      }
      const source = mount.provider;
      const owner = (source instanceof HashProvider ? this._hashes.get(source) :
        source instanceof InflateProvider ? this._inflaters.get(source) : undefined) ?? source;
      const original = mount;
      const generation = this._mounts.slice();
      const current = () => !signal?.aborted && generation.length === this._mounts.length &&
        generation.every((m,i) => this._mounts[i] === m);
      /** @param {string[]|number} result */
      const snapshot = result => {
        if (!current()) return STATUS.invalid;
        if (typeof result === 'number') return result < 0 ? result : STATUS.invalid;
        const chunks = [];
        for (const page of listingPages(result)) {
          chunks.push(page.map(row => {
            const name = row.slice(1);
            const child = this.resolve(`${path}/${name}`)?.mount;
            const directory = child && child !== original ? Boolean(child.provider.listing) : row[0] === 'd';
            return name + (directory ? '/\n' : '\n');
          }).join(''));
        }
        const provider = new MemoryProvider();
        this._listingChecks.set(provider, current);
        const fd = provider.open('/listing', OPEN.create | OPEN.write);
        if (fd < 0) return fd;
        const bytes = new TextEncoder().encode(chunks.join(''));
        const written = provider.write(fd, bytes);
        provider.close(fd);
        if (written !== bytes.length) return STATUS.noSpace;
        return this._adopt({ path: original.path, provider }, provider.open('/listing'), OPEN.read, false);
      };
      try {
        if (!owner.listing) {
          if (original.provider instanceof ClipboardProvider) return ['/', '/text'].includes(providerPath) ? STATUS.notDirectory : STATUS.notFound;
          if (original.provider instanceof ToastProvider) return providerPath === '/' ? STATUS.notDirectory : STATUS.notFound;
          return STATUS.invalid;
        }
        const answer = owner.listing(providerPath, signal);
        return answer instanceof Promise ? answer.then(snapshot).catch(() => STATUS.invalid) : snapshot(answer);
      } catch { return STATUS.invalid; }
    }
    if (flags === 16385 || flags === 32769) {
      const listing = flags === 32769, original = mount;
      /** @param {string|string[]} result */
      const snapshot = result => {
        if (this.resolve(path)?.mount !== original) return STATUS.invalid;
        let text;
        if (listing) {
          if (!Array.isArray(result) || result.length > 256) return STATUS.invalid;
          const seen = new Set();
          const rows = [];
          for (const entry of result) {
            const name = entry.slice(1);
            if (!/^[dfx]/u.test(entry) || !name || seen.has(name) || name === '.' || name === '..' ||
                /[\x00-\x1f\x7f/\ud800-\udfff]/u.test(name) || new TextEncoder().encode(name).length > 255) return STATUS.invalid;
            seen.add(name);
            const child = this.resolve(`${path}/${name}`)?.mount;
            rows.push(child && child !== original ? (child.provider.picker ? 'd' : 'x') + name : entry);
          }
          text = rows.join('\n');
        } else {
          if (typeof result !== 'string' || !/^(?:[mx]|[df]:[^\n]{1,256})$/u.test(result)) return STATUS.invalid;
          text = result + ':' + objectId(original);
        }
        // Issue a read-only descriptor for copied metadata, never for the underlying file.
        const provider = new MemoryProvider();
        const fd = provider.open('/metadata', OPEN.create | OPEN.write);
        provider.write(fd, new TextEncoder().encode(text)); provider.close(fd);
        return this._adopt({ path: original.path, provider }, provider.open('/metadata'), OPEN.read, false);
      };
      try {
        if (!original.provider.picker) return listing ? STATUS.invalid : snapshot('x');
        const answer = original.provider.picker(providerPath, listing);
        return answer instanceof Promise ? answer.then(snapshot).catch(() => STATUS.invalid) : snapshot(answer);
      } catch { return STATUS.invalid; }
    }
    const permission = this.mutationStatus(path, 'write');
    if ((flags & (OPEN.write | OPEN.create | OPEN.truncate)) !== 0 && permission !== STATUS.ok) return permission;
    if (this._consoleClear !== null && mount.provider instanceof ConsoleProvider) {
      let provider = this._consoles.get(mount.provider);
      if (provider === undefined) {
        provider = mount.provider.forConsole(this._consoleClear, this._consoleControl, this._consoleRead, this._consoleSink);
        this._consoles.set(mount.provider, provider);
      }
      mount = { path: mount.path, provider };
    }
    if (this._restricted && mount.provider instanceof HashProvider) {
      let provider = this._hashes.get(mount.provider);
      if (!provider) { provider = mount.provider.forHost(); this._hashes.set(mount.provider, provider); }
      mount = { path: mount.path, provider };
    }
    if (this._restricted && mount.provider instanceof InflateProvider) {
      let provider = this._inflaters.get(mount.provider);
      if (!provider) { provider = mount.provider.forHost(); this._inflaters.set(mount.provider, provider); }
      mount = { path: mount.path, provider };
    }
    if (this._restricted && mount.provider instanceof ClipboardProvider) {
      let provider=this._clipboards.get(mount.provider);
      if (!provider) { provider=mount.provider.forHost(); this._clipboards.set(mount.provider,provider); }
      mount={path:mount.path,provider};
    }
    if(this._restricted && mount.provider instanceof ToastProvider)
      mount={path:mount.path,provider:this.toastProvider(mount.provider)};
    if (this._restricted && mount.provider instanceof AudioProvider) {
      let provider = this._audio.get(mount.provider);
      if (provider === undefined) {
        provider = mount.provider.forHost();
        const next = this._audioNext.get(mount.provider);
        if (next) { provider.nextOwner = next.owner; provider.nextClip = next.clip; provider.nextVoice = next.voice; }
        this._audio.set(mount.provider, provider);
      }
      mount = { path: mount.path, provider };
    }
    const handle = mount.provider.open(providerPath, flags);
    if (typeof handle !== 'number') return handle.then((settled) => this._adopt(mount, settled, flags, permission === STATUS.ok));
    return this._adopt(mount, handle, flags, permission === STATUS.ok);
  }

  /**
   * Give a provider's handle a VFS number, or pass a status through.
   *
   * @param {Mount} mount the mount that answered
   * @param {number} handle the provider's handle, or a negative status
   * @param {number} flags the open mode
   * @param {boolean} writable the path's mutation permission at open time
   * @returns {number} the VFS handle, or the status
   */
  _adopt(mount, handle, flags, writable) {
    if (handle < 0) return handle;
    const vfsHandle = this._next++;
    this._handles.set(vfsHandle, { mount, handle, flags, writable });
    this._handleCount.value += 1;
    return vfsHandle;
  }

  /**
   * @param {number} handle the VFS handle to release
   * @returns {number | Promise<number>} a zero status, or a negative status
   */
  close(handle) {
    const open = this._handles.get(handle);
    if (!open) return STATUS.badHandle;

    const status = open.mount.provider.close(open.handle);
    if (typeof status !== 'number') {
      return status.then((settled) => {
        if (settled < 0) return settled;
        this._handles.delete(handle);
        this._handleCount.value -= 1;
        return STATUS.ok;
      });
    }
    if (status < 0) return status;
    this._handles.delete(handle);
    this._handleCount.value -= 1;
    return STATUS.ok;
  }

  /** @param {number} handle listing delivery and subsequent reads must use the same mount */
  listingCurrent(handle) {
    const open = this._handles.get(handle);
    return !!open && (this._listingChecks.get(open.mount.provider)?.() ?? true);
  }

  /**
   * @param {number} handle an open VFS handle
   * @param {Uint8Array} buffer destination, whose length is the capacity
   * @returns {number | Promise<number>} bytes read, or a negative status
   */
  read(handle, buffer) {
    const open = this._handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (!this.listingCurrent(handle)) { this.close(handle); return STATUS.invalid; }
    return open.mount.provider.read(open.handle, buffer);
  }

  /**
   * @param {number} handle an open VFS handle
   * @param {Uint8Array} bytes the bytes to write
   * @returns {number | Promise<number>} bytes written, or a negative status
   */
  write(handle, bytes) {
    const open = this._handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (this._restricted && !open.writable) return STATUS.readOnly;
    if (this._restricted && (open.flags & OPEN.write) === 0) return STATUS.invalid;
    return open.mount.provider.write(open.handle, bytes);
  }

  /**
   * @param {number} handle a VFS descriptor
   * @param {number} request terminal operation
   * @param {Uint8Array} buffer input and output storage
   * @returns {number | Promise<number>} mutation status or query length
   */
  control(handle, request, buffer) {
    const open = this._handles.get(handle);
    if (!open) return STATUS.badHandle;
    const provider = open.mount.provider;
    if (request === EXTRACTION_SAFE_QUERY) {
      if ((open.flags & OPEN.read) === 0 || provider instanceof ConsoleProvider || provider instanceof AudioProvider ||
          buffer.length < 5 || buffer.length > 4100 || buffer.subarray(0, 4).some(byte => byte !== 0)) return STATUS.invalid;
      let path;
      try {
        path = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(4));
        if (!path.startsWith('/') || path.includes('\0') || normalize(path) !== path) return STATUS.invalid;
      } catch { return STATUS.invalid; }
      const found = this.locate(path);
      const safe = !('status' in found) && found.resolution.mount === open.mount &&
        provider.safeExtraction === true && this.mutationStatus(path, 'write') === STATUS.ok &&
        !this._mounts.some(mount => mount !== open.mount && covers(mount.path, path));
      buffer[0] = safe ? 1 : 0;
      return 1;
    }
    // Controls are not a back door into ordinary read-only files or devices.
    if (this._restricted && !(provider instanceof ConsoleProvider) && !(provider instanceof AudioProvider) && !(provider instanceof ClipboardProvider)) return STATUS.invalid;
    if (provider.control === undefined) return STATUS.invalid;
    return provider.control(open.handle, request, buffer);
  }

  /** Provider identity is trusted, never inferred from path/request/fd number.
    * @param {number} handle VFS handle @returns {'terminal'|'audio'|'clipboard'|'toast'|null} device */
  deviceIdentity(handle) {
    const open = this._handles.get(handle);
    if (!open) return null;
    const provider = open.mount.provider;
    if (!(provider instanceof ConsoleProvider) && !(provider instanceof AudioProvider) && !(provider instanceof ClipboardProvider) && !(provider instanceof ToastProvider)) return null;
    return provider.deviceIdentity(open.handle);
  }

  /** Reset only this view's audio at a successful restore/teardown boundary. */
  resetAudio() {
    /** @type {Set<AudioProvider>} */
    const providers = new Set();
    for (const [handle,open] of [...this._handles]) if (open.mount.provider instanceof AudioProvider) {
      providers.add(open.mount.provider); this.close(handle);
    }
    for (const mount of this._mounts) if (mount.provider instanceof AudioProvider) {
      const bound = this._audio.get(mount.provider);
      if (bound) {
        this._audioNext.set(mount.provider,{owner:bound.nextOwner,clip:bound.nextClip,voice:bound.nextVoice});
        providers.add(bound); this._audio.delete(mount.provider);
      }
    }
    for (const provider of providers) provider.dispose();
  }
  /** Cancel pending clipboard authority without affecting other devices. */
  cancelClipboard() {
    let active=false;
    for (const mount of this._mounts) if (mount.provider instanceof ClipboardProvider)
      active=(this._clipboards.get(mount.provider) ?? mount.provider).cancel() || active;
    return active;
  }
  resetClipboard() {
    this.cancelClipboard();
    for (const [id,open] of [...this._handles]) if (open.mount.provider instanceof ClipboardProvider) this.close(id);
    for (const mount of this._mounts) if (mount.provider instanceof ClipboardProvider) {
      this._clipboards.get(mount.provider)?.dispose(); this._clipboards.delete(mount.provider);
    }
  }

  /**
   * @param {number} handle an open VFS handle
   * @param {number} offset signed displacement
   * @param {number} whence one of {@link import('./status.js').SEEK}
   * @returns {number | Promise<number>} the new absolute offset, or a negative status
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
   * @returns {number | Promise<number>} bytes written, or a negative status
   */
  scan(handle, index, buffer) {
    const open = this._handles.get(handle);
    if (!open) return STATUS.badHandle;
    return open.mount.provider.scan(open.handle, index, buffer);
  }

  /**
   * @param {string} path absolute or relative path
   * @returns {number | Promise<number>} a zero status, or a negative status
   */
  mkdir(path) {
    const found = this.locate(path);
    if ('status' in found) return found.status;
    const permission = this.mutationStatus(path, 'mkdir');
    if (permission !== STATUS.ok) return permission;
    return found.resolution.mount.provider.mkdir(found.resolution.path);
  }

  /**
   * @param {string} path absolute or relative path
   * @returns {number | Promise<number>} a zero status, or a negative status
   */
  remove(path) {
    const found = this.locate(path);
    if ('status' in found) return found.status;
    const permission = this.mutationStatus(path, 'remove');
    if (permission !== STATUS.ok) return permission;
    return found.resolution.mount.provider.remove(found.resolution.path);
  }

  /** Close this view's handles, without closing another view's descriptors. */
  closeAll() {
    for (const [, open] of this._handles) open.mount.provider.close(open.handle);
    this._handleCount.value -= this._handles.size;
    this._handles.clear();
  }
  /** @param {ToastProvider} source */
  toastProvider(source){
    let provider=this._toasts.get(source);
    if(!provider){provider=source.forHost();this._toasts.set(source,provider);}
    return provider;
  }
  /** Trusted native notifications use the same per-Host provider as Lisp. */
  postToast(/** @type {string} */text,/** @type {number} */level,/** @type {number} */duration){
    for(const mount of this._mounts)if(mount.provider instanceof ToastProvider)
      return (this._restricted?this.toastProvider(mount.provider):mount.provider).post(text,level,duration);
    return STATUS.notFound;
  }
  resetToasts(){
    for(const mount of this._mounts)if(mount.provider instanceof ToastProvider)
      (this._restricted?this._toasts.get(mount.provider):mount.provider)?.reset();
  }
}
