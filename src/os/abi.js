/**
 * The host ABI a kernel is built against.
 *
 * These numbers are the contract between a kernel and the host. The stage-1
 * kernel is a plain ES module, but it calls through the same numeric syscalls a
 * WebAssembly kernel imports: the kernel owns linear memory, stages bytes in it,
 * and asks the host to act on them by number.
 */

/** Version of the ABI described in `docs/os.md`. A kernel checks this at boot. */
export const ABI_VERSION = 26;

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
 * Version 8 added `run_module(buffer, length)`, and version 9 `image_files`
 * and `image_apply`. Compiled cog-lisp's worker answers all three
 * itself (`src/wasm/repl-worker.js`): `run_module` links a module the session
 * compiled, and the image calls carry the files a session wrote
 * (docs/runtime.md, "Images"). The host still answers the image calls for a
 * kernel that stages them in its own memory.
 *
 * `compile` (16), `write_value` (20), `pow` (21) and `format_value` (22) were
 * the calls of the Rust prompt's compiled programs. They left with it in
 * Track E9, and their numbers are not given to anything else.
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
 * - `interrupted()` whether an interrupt was requested since the last time it was
 *   asked: 1 once, then 0. Compiled code asks every so many procedure entries
 *   and, on 1, enters the top level where it stands (docs/runtime.md,
 *   "Conditions"). A host with no console to interrupt answers 0.
 *
 * Version 18 added one call:
 *
 * - `reboot()` the machine restarts: its host stops it and the page that booted
 *   it boots a fresh one, so the kernel and `/etc/init.lisp` run again. `/home`
 *   is a disk and keeps its files; the rest of the tree, and everything else in
 *   memory, starts over. A host with no page to boot another machine treats it
 *   as a halt.
 *
 * Version 19 adds `console_env(width)` (26): apply the VM environment's
 * effective tab-stop interval. The compiled worker posts it in order with
 * output without waiting; a terminal with no tab-width setting ignores it.
 *
 * Version 20 adds `control(fd, request, address, length)` (27): an operation on
 * a terminal descriptor with an atomic input/reply buffer. Clear is request 0
 * with no payload. Ordinary file providers do not accept terminal controls.
 * Scoped input and raw events also use this handle bridge, requests 23–26;
 * the worker mirrors held-key bits without adding a keyboard syscall stream.
 *
 * Version 21 adds wait_frame (28), pending until the next machine/page frame,
 * and real_time (29), eight little-endian bytes of monotonic elapsed milliseconds.
 *
 * Version 22 adds display_size (30): the committed page surface in whole CSS
 * pixels, as two unsigned little-endian 32-bit dimensions, never text cells.
 * Version 23 adds graphics (31): borrowed program-layer handles and bounded mutations.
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
  run_module: 17,
  image_files: 18,
  image_apply: 19,
  math: 23,
  interrupted: 24,
  reboot: 25,
  /** Apply the VM environment's effective tab width; output remains ordered. */
  console_env: 26,
  /** control(fd, request, address, length): terminal operation, not output text. */
  control: 27,
  /** wait_frame(): 0 at the next frame, pending until then. */
  wait_frame: 28,
  /** real_time(address, length=8): unsigned 64-bit elapsed milliseconds. */
  real_time: 29,
  /** display_size(address, length=8): CSS-pixel width/height of the page surface. */
  display_size: 30,
  /** graphics(request, address, length): borrowed layer operations and bounded batches. */
  graphics: 31,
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
