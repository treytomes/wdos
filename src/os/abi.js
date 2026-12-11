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
export const ABI_VERSION = 17;

/**
 * The most bytes a value's written form may take in a failure message. A
 * compiled program holds that much room at its format scratch, and the host
 * stops the text there rather than past the room it was given.
 */
export const VALUE_TEXT_LIMIT = 256;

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
 * - `read_line(buffer, capacity, origin)` a typed line, polled; see the return
 *   codes below, and `CARET_ORIGIN` for a kernel that only prints.
 * - `write_cells(buffer, length)` print CP437 cells at the console's caret, the
 *   same encoding `read_line` hands back.
 *
 * Version 5 added the filesystem, numbered as `docs/fs.md` does:
 *
 * - `open(path, flags)` a handle for a file or a directory, or a negative status.
 * - `close(handle)` release a handle; zero, or a negative status.
 * - `read(handle, buffer, capacity)` bytes read into memory, zero at end of file.
 * - `write_file(handle, buffer, length)` bytes written from memory, or a status.
 * - `seek(handle, offset, whence)` move a handle's offset; the new offset.
 * - `scan(handle, index, buffer, capacity)` one directory entry name, zero at
 *   the end.
 *
 * Version 6 added one call:
 *
 * - `unlink(path)` remove a directory entry, or a negative status.
 *
 * Version 7 added one more:
 *
 * - `mkdir(path)` make a directory, or a negative status. A session image puts
 *   the scripts it carries back where they came from, and a tree that never had
 *   `/etc` needs it made before `/etc/init.lisp` can be written.
 *
 * Version 8 added the two calls a compiled program needs:
 *
 * - `compile(source, length, buffer, capacity)` compile the Lisp text at
 *   `source` into a `wasm32` module, written at `buffer`; the module's byte
 *   count, `STATUS.noSpace` when it will not fit, or `STATUS.invalid` when the
 *   compiler refuses the program.
 * - `run_module(buffer, length)` the module there is instantiated against this
 *   same host and its `run` is called; what it answers is printed at the console
 *   and the call answers `STATUS.ok`, or `STATUS.invalid` for bytes that are not
 *   a module this host can run.
 *
 * Version 11 added one call, version 12 widened it from a number to any value,
 * and version 13 gave it a mode:
 *
 * - `write_value(low, high, mode)` print a value at the console, its 64 bits
 *   split into two integers, low half first; the byte count. Mode 0 prints the
 *   display form and mode 1 the written form, which quotes a string. The host
 *   reads the value out of the module's memory, so only a compiled program can
 *   make this call. A number reads exactly as the evaluator prints it, a list as
 *   `(1 2 "three")`, a symbol as its name, and a procedure as `#<procedure
 *   sq>`, or `#<primitive car>` for one the compiler wraps.
 *
 * Version 14 added one call:
 *
 * - `pow(at)` raise the value at `at` to the value at `at + 8`, both `f64`s in
 *   the module's memory, and stop the answer at `at + 16`; `0`. WASM has no
 *   power instruction, and the host has the `**` the evaluator uses, so
 *   `(expt 1.1 100)` reads the same on both sides.
 *
 * Version 15 added one call:
 *
 * - `format_value(low, high, mode, at)` write a value's text at `at` in the
 *   module's memory, at most {@link VALUE_TEXT_LIMIT} bytes, low half of its
 *   bits first, and answer the byte count. Mode 0 writes the display form and
 *   mode 1 the written form, as `write_value` prints them. A failure message
 *   built from it reads exactly as the evaluator's does, value and all.
 *
 * Version 16 added one call, for compiled cog-lisp (`lib/compiler/`):
 *
 * - `math(op, at)` a float function WebAssembly has no instruction for, on the
 *   `f64`s at `at` and `at + 8` in the module's memory, its answer at
 *   `at + 16`: 0 exp, 1 log, 2 sin, 3 cos, 4 tan, 5 asin, 6 acos, 7 atan,
 *   8 atan2, 9 pow. It answers 0. Its host answers with JavaScript's `Math`,
 *   as the reference evaluator does (`src/wasm/math.js`).
 *
 * Version 17 added one call, for compiled cog-lisp:
 *
 * - `interrupted()` whether Ctrl+C was pressed since the last time it was
 *   asked: 1 once, then 0. Compiled code asks every so many procedure entries
 *   and, on 1, enters the top level where it stands (docs/runtime.md,
 *   "Conditions"). A host with no console to interrupt answers 0.
 *
 * `write` is 1 for the console and 11 for a handle, so the constant here is
 * `write_file`: the two calls mean different things and a kernel that mixed them
 * up would print a file's bytes at the prompt. The file calls answer the status
 * codes in `src/fs/status.js` rather than throwing, and `scan` is the one call
 * that needs the fourth argument this ABI now passes.
 */
export const SYSCALL = Object.freeze({
  exit: 0,
  write: 1,
  timeMs: 2,
  clear: 3,
  consoleSize: 4,
  present: 5,
  read_line: 6,
  write_cells: 7,
  open: 8,
  close: 9,
  read: 10,
  write_file: 11,
  seek: 12,
  scan: 13,
  unlink: 14,
  mkdir: 15,
  compile: 16,
  run_module: 17,
  image_files: 18,
  image_apply: 19,
  write_value: 20,
  pow: 21,
  format_value: 22,
  math: 23,
  interrupted: 24,
});

/**
 * The `origin` a kernel passes to `read_line` when it wants the console's line
 * editor at the caret the console already keeps.
 *
 * A kernel that paints a plane names the cell its prompt sits in. A kernel that
 * only prints through `write_cells` never learns where the caret landed — the
 * console owns it, as the design says it should — so a negative origin says "here,
 * wherever here is". It is additive: a kernel that passes a cell is unaffected.
 */
export const CARET_ORIGIN = -1;

/**
 * What `read_line` answers. A number above zero is a line and its length, so
 * every other outcome has to be a number of its own: zero is "not yet", and the
 * negatives say why nothing arrived.
 */
export const READ_LINE = Object.freeze({
  /** Nothing is complete yet: keep polling, and paint nothing while you wait. */
  waiting: 0,
  /** The console has no line editor (a headless terminal), so stop asking. */
  unavailable: -1,
  /** The line was cancelled (Escape), or ended with nothing typed. */
  empty: -2,
});

/** The exit code a clean halt reports. */
export const EXIT_OK = 0;
