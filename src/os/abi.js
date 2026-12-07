/**
 * The host ABI a kernel is built against.
 *
 * These numbers are the contract between a kernel and the host. The stage-1
 * kernel is a plain ES module, but it calls through the same numeric syscalls a
 * `wasm32-unknown-unknown` kernel will import, so the boundary is settled before
 * a compiler enters the picture: the kernel owns linear memory, stages bytes in
 * it, and asks the host to act on them by number.
 */

/** Version of the ABI described in `docs/os.md`. A kernel checks this at boot. */
export const ABI_VERSION = 2;

/** One page of linear memory. A kernel sizes its heap in pages, as WASM does. */
export const PAGE_SIZE = 4096;

/** Pages a machine starts with: 64 KiB, enough for a data segment and a stack. */
export const INITIAL_PAGES = 16;

/**
 * Syscall numbers. Arguments and results travel as integers, so the same call
 * works whether it comes from JavaScript or from a WASM function body.
 *
 * - `exit(status)`   halt the machine with an exit code.
 * - `write(ptr, len)` print `len` UTF-8 bytes from `ptr`; returns the byte count.
 * - `timeMs()`       milliseconds the machine has been booted.
 * - `clear()`        blank the console.
 * - `consoleSize()`  the grid, columns in the low 16 bits, rows in the high.
 * - `present(chars, attrs)` copy the kernel's text planes onto the screen.
 */
export const SYSCALL = Object.freeze({
  exit: 0,
  write: 1,
  timeMs: 2,
  clear: 3,
  consoleSize: 4,
  present: 5,
});

/** The exit code a clean halt reports. */
export const EXIT_OK = 0;
