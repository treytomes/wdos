/**
 * The virtual machine: linear memory, a syscall host and a bootable kernel image.
 *
 *   const text = new TextDisplay({ atlas });
 *   const machine = createMachine({ terminal: text });
 *   machine.boot();          // prints the kernel banner into the text layer
 *   machine.tick();          // one unit of machine time
 *
 * Nothing here knows what a kernel is written in; `Machine` only needs
 * `boot(host)` and `tick(host)`. The compiled REPL is one such kernel
 * (`src/wasm/repl-worker-kernel.js`), its machine in a worker.
 */

import { bitmapMaximum } from './bitmap.js';
import { createRoot } from '../fs/root.js';
import { boot as defaultBoot, tick as defaultTick, KERNEL } from './kernel.js';
import { Host } from './host.js';
import { Memory } from './memory.js';

export { ABI_VERSION, CARET_ORIGIN, EXIT_OK, INITIAL_PAGES, PAGE_SIZE, READ_LINE, SYSCALL } from './abi.js';
export { Host } from './host.js';
export { DATA_BASE, KERNEL, boot, puts, tick } from './kernel.js';
export { Memory } from './memory.js';

/**
 * The two entry points a kernel image provides. A compiled WASM module gets the
 * same pair through a loader that instantiates it and binds `syscall`.
 *
 * @typedef {object} KernelImage
 * @property {string} [name] the kernel's name, for a banner or a log line
 * @property {(host: Host) => void} boot bring the machine up
 * @property {(host: Host) => number} tick advance one unit of machine time
 * @property {(host: Host) => boolean} [interrupt] Host+C on the page: stop what is running
 * @property {(source?: string) => void} [requestHomeInit] queue the current home's optional initialization and cached source at a safe top level
 *   where it stands; whether anything was running to stop
 * @property {{ need: () => number, save: () => number, load: (length: number) => number, resume?: (length: number) => number, session?: (length: number) => number } | null} [image] the calls that
 *   carry its session as an image, when the kernel has them. `resume` is the one
 *   that puts an image back on the kernel's own terms — the session starts over,
 *   as the prompt's `restore` does — and a page's control uses it. `session` is
 *   how many bytes of a staged image are its session part, which is what a loader
 *   that has already put the image's files back hands the kernel.
 */

/** @type {KernelImage} */
const DEFAULT_KERNEL = { name: KERNEL.name, boot: defaultBoot, tick: defaultTick };

/** Where a machine is in its lifecycle: `off`, then `running`, then `halted`. */
/**
 * @typedef {'off' | 'running' | 'halted'} MachineStatus
 */

/**
 * A booted machine: its memory, the host that polices the syscall boundary and
 * the kernel driving it.
 */
export class Machine {
  /**
   * @param {object} options how the machine is wired up
   * @param {number} [options.maxBitmapEntries] immutable per-Host maximum, default 256
   * @param {import('./host.js').Terminal} options.terminal where the kernel prints
   * @param {import('./host.js').Screen | null} [options.screen] the grid a painting kernel presents through
   * @param {Pick<import('../display/page.js').PageLike, 'width' | 'height'> | null} [options.page] live CSS-pixel surface
   * @param {Memory} [options.memory] linear memory to use; a fresh 64 KiB image by default
   * @param {KernelImage} [options.kernel] the kernel to boot; the stage-1 kernel by default
   * @param {() => number} [options.now] clock in milliseconds, for `timeMs`
   * @param {import('../fs/vfs.js').Vfs | null} [options.vfs] the filesystem this machine's file handles belong to; a fresh root tree by default
   * @throws {TypeError} when no terminal is supplied
   */
  constructor(options) {
    const maxBitmapEntries = bitmapMaximum(options);
    const { terminal, memory = new Memory(), kernel = DEFAULT_KERNEL, screen = null, page = null, now, vfs = null } = options;
    this._memory = memory;
    this._kernel = kernel;
    // A machine without a filesystem handed to it gets its own: a memory tree at
    // `/` and its console at `/dev`, so a kernel that wants files has them and
    // printing to the console is a write to a descriptor like any other.
    const filesystem = vfs ?? createRoot({ sink: (bytes) => this._host.printCells(bytes) });
    this._host = new Host({ maxBitmapEntries, memory, terminal, screen, page, now, vfs: filesystem });
    /** @type {MachineStatus} */
    this._status = 'off';
    this._ticks = 0;
  }

  /** @returns {Memory} the machine's linear memory */
  get memory() {
    return this._memory;
  }

  /** @returns {Host} the syscall surface the kernel sees */
  get host() {
    return this._host;
  }

  /** @returns {KernelImage} the kernel image this machine boots */
  get kernel() {
    return this._kernel;
  }

  /** @returns {MachineStatus} `off` before boot, `running`, or `halted` */
  get status() {
    return this._status;
  }

  /** @returns {number | null} the exit code, or null while the machine runs */
  get exitCode() {
    return this._host.exitCode;
  }

  /** @returns {number} how many ticks have run */
  get ticks() {
    return this._ticks;
  }

  /**
   * Boot the kernel once. A kernel that calls `exit` during boot leaves the
   * machine halted instead of running.
   *
   * @returns {this} the machine, for chaining
   * @throws {Error} when the machine has already booted
   */
  boot() {
    if (this._status !== 'off') {
      throw new Error(`machine is already ${this._status}`);
    }
    this._status = 'running';
    this._kernel.boot(this._host);
    if (this._host.halted) this._status = 'halted';
    return this;
  }

  /**
   * Advance the machine by one page frame and kernel tick. A halted machine refuses, so a
   * loop cannot keep asking a dead kernel to do work.
   *
   * @returns {this} the machine, for chaining
   * @throws {Error} when the machine is not running
   */
  tick() {
    if (this._status !== 'running') {
      throw new Error(`machine is not running (${this._status})`);
    }
    this._ticks += 1;
    this._host.advanceFrame();
    this._kernel.tick(this._host);
    if (this._host.halted) this._status = 'halted';
    return this;
  }

  /**
   * Interrupt what the kernel is running, as Host+C on the page does, when the
   * kernel can be interrupted.
   *
   * @returns {boolean} whether something was running to interrupt
   */
  interrupt() {
    if (this._status !== 'running') return false;
    return this._kernel.interrupt?.(this._host) ?? false;
  }
}

/**
 * Build a machine without booting it.
 *
 * @param {object} options how the machine is wired up, as `Machine` takes them
 * @param {number} [options.maxBitmapEntries] immutable per-Host maximum, default 256
 * @param {import('./host.js').Terminal} options.terminal where the kernel prints
 * @param {import('./host.js').Screen | null} [options.screen] the grid a painting kernel presents through
 * @param {Pick<import('../display/page.js').PageLike, 'width' | 'height'> | null} [options.page] live CSS-pixel surface
 * @param {Memory} [options.memory] linear memory to use
 * @param {KernelImage} [options.kernel] the kernel to boot
 * @param {() => number} [options.now] clock in milliseconds
 * @param {import('../fs/vfs.js').Vfs | null} [options.vfs] the filesystem this machine's file handles belong to; a fresh root tree by default
 * @returns {Machine} the machine, still `off`
 */
export function createMachine(options) {
  const maxBitmapEntries = bitmapMaximum(options);
  const { terminal, screen, page, memory, kernel, now, vfs } = options;
  return new Machine({ maxBitmapEntries, terminal, screen, page, memory, kernel, now, vfs });
}
