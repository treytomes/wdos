/**
 * Load a compiled kernel: instantiate a `wasm32-unknown-unknown` module against
 * the stage-1 ABI and adopt the memory it exports.
 *
 * A kernel built against `src/os/abi.js` imports one function, `syscall(number,
 * first, second, third)`, and exports `memory`, `abi_version`, `boot` and
 * `tick`. This module is the only place that knows those names: it refuses a
 * module built against another ABI before anything boots, and hands the machine
 * the kernel's own memory, so `write` reads the bytes the kernel staged.
 *
 * A kernel may also export `boot_lisp`, which opens the Lisp prompt instead of the
 * shell's. A page asks for it with `{ entry: 'lisp' }`; the paces keep the shell,
 * because that is the screen they compare.
 */

import { ABI_VERSION } from './abi.js';
import { Memory } from './memory.js';

/**
 * Whether this host can run a kernel built against `abi`. New syscalls are
 * additive, so an older module keeps booting; a newer one does not, because the
 * host does not know the numbers it calls.
 *
 * @param {number} abi the kernel's build-time ABI version
 * @returns {boolean} true when the host speaks that ABI or a newer one
 */
export function supportsAbi(abi) {
  return abi <= ABI_VERSION;
}

/**
 * Instantiate a compiled kernel and return the machine parts it belongs with.
 *
 * Boot it with the memory this returns: it is the module's own, and a kernel
 * that grows its heap moves the bytes the host reads.
 *
 * @param {BufferSource} bytes the `wasm32-unknown-unknown` module
 * @param {{ entry?: 'shell' | 'lisp' }} [options] which prompt to boot into
 * @returns {{ kernel: import('./index.js').KernelImage, memory: Memory }} the kernel image and its memory
 * @throws {TypeError} when the module does not export the ABI's surface
 * @throws {RangeError} when the module was built against another ABI version
 */
export function loadWasmKernel(bytes, options = {}) {
  /** @type {import('./host.js').Host | null} */
  let host = null;

  const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
    env: {
      /**
       * The kernel's whole interface to the outside world, bound on boot.
       *
       * @param {number} number the syscall number
       * @param {number} first status, address, or unused
       * @param {number} second length, for `write`
       * @param {number} [third] the packed origin for `read_line`, or an index for `scan`
       * @param {number} [fourth] the capacity, for `scan`
       * @returns {number} the call's result
       */
      syscall(number, first, second, third = 0, fourth = 0) {
        if (!host) throw new Error('the kernel called a syscall before the machine booted');
        return host.syscall(number, first, second, third, fourth);
      },
    },
  });

  const {
    abi_version: abiVersion,
    boot,
    tick,
    boot_lisp: bootLisp,
    memory,
    wdos_image_need: imageNeed,
    wdos_image: imageSave,
    wdos_image_load: imageLoad,
    wdos_image_resume: imageResume,
    wdos_image_session: imageSession,
  } = instance.exports;
  if (
    typeof abiVersion !== 'function' ||
    typeof boot !== 'function' ||
    typeof tick !== 'function' ||
    !(memory instanceof WebAssembly.Memory)
  ) {
    throw new TypeError(
      'the kernel must export abi_version(), boot(), tick() and its memory; build it against docs/os.md',
    );
  }

  const abi = Number(abiVersion());
  if (!supportsAbi(abi)) {
    throw new RangeError(`the kernel is built against abi ${abi}; this host speaks abi ${ABI_VERSION}`);
  }

  // A kernel that can carry its session as an image says so by exporting the
  // three calls; one that cannot has no image, which is not a fault. A kernel that
  // can put an image back on its own — starting the session over first, as the
  // prompt word does — exports a fourth, and a page's control needs that one.
  const hasImage =
    typeof imageNeed === 'function' &&
    typeof imageSave === 'function' &&
    typeof imageLoad === 'function';
  const hasResume = hasImage && typeof imageResume === 'function';
  const hasSession = hasImage && typeof imageSession === 'function';

  return {
    kernel: {
      boot(currentHost) {
        host = currentHost;
        if (options.entry === 'lisp' && typeof bootLisp === 'function') {
          bootLisp();
          return;
        }
        boot();
      },
      tick: () => Number(tick()),
      image: hasImage
        ? {
            need: () => Number(/** @type {() => number} */ (imageNeed)()),
            save: () => Number(/** @type {() => number} */ (imageSave)()),
            load: (length) => Number(/** @type {(length: number) => number} */ (imageLoad)(length)),
            ...(hasResume
              ? {
                  resume: (length) =>
                    Number(/** @type {(length: number) => number} */ (imageResume)(length)),
                }
              : {}),
            ...(hasSession
              ? {
                  session: (length) =>
                    Number(/** @type {(length: number) => number} */ (imageSession)(length)),
                }
              : {}),
          }
        : null,
    },
    memory: Memory.adopt(memory),
  };
}
