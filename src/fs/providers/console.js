/**
 * The `/dev` provider: the devices that have no storage behind them.
 *
 * Fixed entries. `console` is the machine's console — a byte
 * written to it is a cell printed at the caret, which is what makes Lisp output
 * and a file's bytes the same thing: a program writes to one fd or another and
 * nothing parses anything in between. `null` takes bytes and forgets them, so a
 * script can send output nowhere without a special case. Terminal operations
 * use control on the same console/tty handle; output bytes are never commands.
 *
 * The provider knows nothing about a console: it takes a sink, and the wiring
 * that mounts it hands it the one the machine actually prints through.
 *
 * A caller can name more than these fixed entries. `net` is the case that
 * matters: the network is mounted at `/dev/net` by something else, and `dir /dev`
 * still has to show it, so the wiring that mounts that device asks this tree to
 * list its name. This provider answers `not-found` for a name it did not list —
 * which is why the name is only ever added together with the mount that answers
 * it.
 */

import { OPEN, STATUS } from '../status.js';
import { CONSOLE_CONTROL, isConsoleQuery } from '../control.js';

/** @typedef {import('../vfs.js').Provider} Provider */

/** The names this tree holds, in the order `scan` lists them after `.` and `..`. */
export const DEVICES = Object.freeze(['console', 'tty', 'null']);

/** The device names that are the console under another name. */
const CONSOLE = new Set(['console', 'tty']);

/** The root of the device tree, as a directory handle's name. */
const ROOT = '';


/**
 * A provider over a fixed set of character devices.
 *
 * @implements {Provider}
 */
export class ConsoleProvider {
  /** Where the console's bytes go; answers how many it took. */
  #sink;
  /** @type {(() => void) | null} */
  #clear;
  /** @type {((request: number, buffer: Uint8Array) => number | Promise<number>) | null} */
  #control;
  /** @type {((buffer: Uint8Array) => number | Promise<number>) | null} */
  #read;

  /** The names this tree lists, in `scan` order, `.` and `..` aside. */
  /** @type {readonly string[]} */
  #names;

  /** @type {ReadonlySet<string>} */
  #set;

  /** @type {Map<number, { name: string, flags: number }>} */
  #handles = new Map();

  #next = 1;

  /**
   * @param {object} [options] what the devices are wired to and which names it holds
   * @param {((bytes: Uint8Array) => number) | null} [options.sink] where the console's bytes go
    * @param {readonly string[]} [options.names=DEVICES] the entries, mounts included
   * @param {(() => void) | null} [options.clear=null] the owning console's clear action
   * @param {((request: number, buffer: Uint8Array) => number | Promise<number>) | null} [options.control=null] the owning terminal's state controls
   * @param {((buffer: Uint8Array) => number | Promise<number>) | null} [options.read=null] line input from the owning terminal
   */
  constructor({ sink = null, names = DEVICES, clear = null, control = null, read = null } = {}) {
    this.#sink = sink ?? (() => 0);
    this.#clear = clear;
    this.#control = control;
    this.#read = read;
    this.#names = Object.freeze([...names]);
    this.#set = new Set(this.#names);
  }

  /**
   * Bind controls to one host without changing another host sharing the mount.
   * @param {() => void} clear that host's clear action
   * @param {((request: number, buffer: Uint8Array) => number | Promise<number>) | null} [control] state dispatcher
   * @param {((buffer: Uint8Array) => number | Promise<number>) | null} [read] line reader
   * @param {((bytes: Uint8Array) => number) | null} [sink] owning terminal's UTF-8 output
   * @returns {ConsoleProvider} a provider with its own handles, same device names and output sink
   */
  forConsole(clear, control = null, read = null, sink = null) {
    return new ConsoleProvider({ sink: sink ?? this.#sink, names: this.#names, clear, control, read });
  }

  /** @returns {number} how many handles are open */
  get openHandles() {
    return this.#handles.size;
  }

  /** @param {number} handle provider handle @returns {'terminal' | null} trusted device identity */
  deviceIdentity(handle) {
    const open = this.#handles.get(handle);
    return open !== undefined && CONSOLE.has(open.name) ? 'terminal' : null;
  }

  /**
   * @param {string} name an entry's name, or `ROOT` for the directory
   * @param {number} [flags=OPEN.read] bits from {@link OPEN}
   * @returns {number} a handle, or a negative {@link STATUS}
   */
  #handle(name, flags = OPEN.read) {
    const handle = this.#next;
    this.#next += 1;
    this.#handles.set(handle, { name, flags });
    return handle;
  }

  /** @param {string} path */
  listing(path) {
    return path === '/' ? this.#names.map(name => 'f' + name) : this.#set.has(path.slice(1)) ? STATUS.notDirectory : STATUS.notFound;
  }

  /**
   * Open one of the devices, or the directory above them.
   *
   * @param {string} path absolute path in the provider's namespace
   * @param {number} [flags=OPEN.read] bits from {@link OPEN}
   * @returns {number} a handle at or above zero, or a negative {@link STATUS}
   */
  open(path, flags = OPEN.read) {
    const name = path.startsWith('/') ? path.slice(1) : path;
    if (name === ROOT) return this.#handle(ROOT, flags);
    if (!this.#set.has(name)) return STATUS.notFound;
    return this.#handle(name, flags);
  }

  /**
   * @param {number} handle the handle to release
   * @returns {number} a zero status, or a negative {@link STATUS}
   */
  close(handle) {
    if (!this.#handles.delete(handle)) return STATUS.badHandle;
    return STATUS.ok;
  }

  /**
   * Read from a device. A bound terminal reads accepted lines through its
   * owning Host; an unbound terminal refuses input. `null` is always empty.
   *
   * @param {number} handle the handle to read
   * @param {Uint8Array} buffer destination, whose length is the capacity
   * @returns {number | Promise<number>} bytes read, or a negative {@link STATUS}
   */
  read(handle, buffer) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.name === ROOT) return STATUS.isDirectory;
    if (CONSOLE.has(open.name)) return (open.flags & OPEN.read) === 0 || this.#read === null ? STATUS.invalid : this.#read(buffer);
    if (buffer.length > 0) buffer.set(new Uint8Array(buffer.length));
    return 0;
  }

  /**
   * Write to a device: the console prints, `null` swallows.
   *
   * @param {number} handle the handle to write
   * @param {Uint8Array} bytes what to write
   * @returns {number} bytes written, or a negative {@link STATUS}
   */
  write(handle, bytes) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.name === ROOT) return STATUS.isDirectory;
    if (CONSOLE.has(open.name)) return (open.flags & OPEN.write) === 0 ? STATUS.invalid : this.#sink(bytes) >= 0 ? bytes.length : STATUS.busy;
    return bytes.length;
  }

  /**
   * @param {number} handle the same descriptor used for terminal I/O
   * @param {number} request a CONSOLE_CONTROL operation
   * @param {Uint8Array} buffer input payload and space for the reply
   * @returns {number | Promise<number>} 0 for mutation, reply length for queries, or a negative status
   */
  control(handle, request, buffer) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (!CONSOLE.has(open.name)) return STATUS.invalid;
    if ((request === CONSOLE_CONTROL.readEvent || request === CONSOLE_CONTROL.readInputEvent) && (open.flags & OPEN.read) === 0) return STATUS.invalid;
    if (!isConsoleQuery(request) && (open.flags & OPEN.write) === 0) return STATUS.invalid;
    if (this.#control !== null) return this.#control(request, buffer);
    if (request !== CONSOLE_CONTROL.clear || buffer.length !== 0) return STATUS.invalid;
    if ((open.flags & OPEN.write) === 0 || this.#clear === null) return STATUS.invalid;
    this.#clear();
    return STATUS.ok;
  }

  /**
   * Seek on a device: there is no offset to move, and moving it is not an error.
   *
   * @param {number} handle the handle to move
   * @param {number} _offset ignored
   * @param {number} _whence ignored
   * @returns {number} zero, or a negative {@link STATUS}
   */
  seek(handle, _offset, _whence) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.name === ROOT) return STATUS.isDirectory;
    return 0;
  }

  /**
   * List the device names, `.` and `..` first.
   *
   * @param {number} handle the handle of the directory
   * @param {number} index which entry
   * @param {Uint8Array} buffer destination for the name's bytes
   * @returns {number} name bytes written, zero at the end, or a negative {@link STATUS}
   */
  scan(handle, index, buffer) {
    const open = this.#handles.get(handle);
    if (!open) return STATUS.badHandle;
    if (open.name !== ROOT) return STATUS.notDirectory;
    if (index < 0) return STATUS.invalid;

    const name = index < 2 ? (index === 0 ? '.' : '..') : this.#names[index - 2];
    if (name === undefined) return 0;
    if (name.length > buffer.length) return STATUS.invalid;
    for (let at = 0; at < name.length; at += 1) buffer[at] = name.charCodeAt(at);
    return name.length;
  }

  /**
   * @param {string} _path devices are not made
   * @returns {number} `-7`: a device tree cannot grow
   */
  mkdir(_path) {
    return STATUS.invalid;
  }

  /**
   * @param {string} _path devices are not removed
   * @returns {number} `-7`: a device tree cannot shrink
   */
  remove(_path) {
    return STATUS.invalid;
  }
}
