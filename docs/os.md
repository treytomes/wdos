# The virtual machine

F8's optional [Lisp display tour](display.md#from-lisp) introduces **no new call,
syscall, graphics operation, ABI version or Wasm type**. It uses graphics31 ABI26,
requests12/13/14: F3 ops100–114, F4 ops200–208, F5 ops300–317,
F6 ops400–429, F7 lifecycle500–505 and preflight506/507. The reference combined
tour separates setup/step/finish into top-level datums within its unchanged
256-call/1MiB journal. Its isolated browser fixture uses the production compiled
REPL worker and real page geometry, without a native/home/network/audio bridge.

F7 owned displays use the existing graphics31 ABI26 boundary: operations500–505
create/query/resize/install/uninstall/release canonical owned handles, while
existing graphics12/13/14 drawing and image-region routes remain ordered.
`src/os/displays.js` owns bounded authority and backing references;
`src/display/capture.js` supplies portable CPU snapshots, never native framebuffer,
input or session-image authority. Explicit dimensions are independent from
display-size page CSS geometry. Full ownership/quota/raster/replay contracts:
[manual12](manual/12-console-input-and-layers.md#owned-off-screen-displays).

Track I's `rgba->image` adds operations 209–212 on the same graphics 12 route:
a staged pixel upload into `src/os/bitmap.js`'s `Bitmaps`, which reserves the
image's quota and ID at begin and publishes it only at commit, with at most one
upload open per Host ([graphics-boundary.md](graphics-boundary.md#computed-pixels-rgba-image-track-i-i5)).

wdos boots a kernel into the display layer. `src/display/` is the machine's
screen; `src/os/` is the machine itself: paged linear memory, a syscall host, and
a kernel image that runs on both. This document covers that boundary, and the
kernels that boot on it.

The whole point of the boundary is that it is numeric. A kernel does not hold a
reference to the display or the clock. It writes arguments into linear memory
and calls a number; the host turns that number into an effect. A kernel written
in JavaScript and cog-lisp compiled to WebAssembly make the same calls, so the
host does not care what a kernel is written in.

F6 tiles and CPU image composition extend graphics31 operations12/13/14 under
unchanged ABI26. The [graphics boundary](graphics-boundary.md#additive-tile-transport-f6-abi26-unchanged)
records ops400–429, owned IDs, shared dependencies, staged atomic maps and bounded
delivery. No file device, terminal owner, renderer capability for CLI, new syscall
or generic F7 display API is introduced.

## Compiled Node batch host

`bin/wdos.mjs` and `src/node/` run a fresh compiled worker with the same
`Machine`/`Host` and existing file syscalls. A private `run_script` entry reads
bounded path/argv data and calls `run-file`; it never enters the REPL or changes
interactive/editor lifecycle protocols. Standard byte-stream providers are
mounted separately at `/dev/stdin`, `/dev/stdout`, `/dev/stderr`, before entry.
Their awaited writes preserve raw octets and backpressure, avoiding the page's
UTF-8-to-CP437 display conversion. No new syscall or control numbers are added.

The selected disk root is scoped/read-only by default, system seed immutable
to the VM, temporary memory bounded, and home init/config disabled. There is no
canvas, keyboard owner, native networking or audio activation. Deadline/output
limits and native signals stop the worker and release host timers/listeners;
hard cancellation does not promise Lisp dynamic-wind cleanup. See manual
chapter 4 for the public flags, stream semantics and exit statuses.

## Lifecycle

A machine moves through three states and never goes back:

```
  off ──boot()──▶ running ──exit(status)──▶ halted
```

- `boot()` runs the kernel's `boot(host)` once. A kernel that calls `exit` during
  boot leaves the machine `halted` instead of running.
- `tick()` advances one unit of machine time. A halted machine refuses, so a
  render loop cannot keep asking a dead kernel to work.
- `exitCode` is the status the kernel halted with, or `null` while it runs.

`Host` refuses every syscall after `exit`, which is what keeps a kernel that
wanders past its halt from printing into a console the user has already been told
is gone.

## Linear memory

One `ArrayBuffer`, addressed by byte offset, with values written little-endian as
WASM mandates.

| Property | Value |
| --- | --- |
| page size | 4096 bytes, the ABI's page |
| initial size | 16 pages (64 KiB) |
| growth | `grow(pages)`, byte-for-byte, old addresses stay valid |
| reads and writes | bytes: `readU8`/`writeU8`; 32-bit words: `readU32`/`writeU32` |
| byte runs | `readBytes` (a copy), `writeBytes` |
| text | `writeString` stages UTF-8 and returns the byte length; `readString` decodes |

The ABI page is deliberately smaller than a WebAssembly page (64 KiB): a JS
kernel counts its heap in 4 KiB pages. Compiled cog-lisp keeps its heap in the
engine's GC objects and uses a linear memory of its own only to stage bytes
(docs/runtime.md, "Staging bytes for the host"); its worker copies them into
the machine's memory for each call.

Every accessor is bounds-checked by `DataView`, so a bad address raises a
`RangeError` naming the address instead of quietly reading `undefined` into a
kernel's arithmetic.

## Images

The compiled REPL saves a session as an image and restores one (docs/runtime.md,
"Images"). The session part is the runtime's own business. What the host adds
is the files the session wrote, because the host is the one that sees every
write: an `open` that asks for writing, a `mkdir` and an `unlink` each record what
happened to the path, and `/dev` is skipped so a device never becomes a file.

The section describes itself, little-endian 32-bit words throughout: how many
files it had no room for, how many entries it holds, then for each entry its
kind (0 a file, 1 a directory the session made, 2 a name it removed), its path's
length and UTF-8 bytes, and its data's length and bytes, which are empty but for
a file. `src/os/image-files.js` writes and reads it. A reader refuses a section
whose count is too large for its bytes, a kind above 2, an empty path or one
that does not normalize, and a run that does not end exactly at the last byte,
so a cut or padded image is refused like any other bad one.

The section has a room of 1 MiB (`IMAGE_FILES_ROOM`). A session that wrote more
than that does not lose its image: the files that fit travel, in the order the
session wrote them, and the section counts the rest. A file too large for the
room on its own is left out and counted like any other, so a save never fails
for being too big. The image's own file is left out too, so an image never
carries the image before it.

Putting the files back closes, first, any handle the machine still has open on
one of them: a store locks a file for writing, so a program that wrote a file
and left its handle open would otherwise stop the image from putting that file
back (`-8`, busy). A handle does not travel, and neither does the screen, so an
image restored into a window of another size is legal.

`Host#imageFiles` and `Host#imageApply` are the host's side. The compiled REPL's
worker calls them for `image_files` (18) and `image_apply` (19), in pieces
(docs/runtime.md, "The files a session wrote"). A kernel that stages a section
in its own memory makes the same two calls through `syscall`.

## The syscall ABI, version 26

`host.syscall(number, first, second, third, fourth)` — integers in, integers out.
Compiled cog-lisp imports this one function for every effect, with its fourth
argument carrying the capacity for `scan` or the buffer length for `control`.

| Number | Name | Arguments | Returns |
| ---: | --- | --- | --- |
| 0 | `exit` | `status` | `0`, and the machine halts |
| 1 | `write` | `address`, `length` | the number of bytes printed |
| 2 | `timeMs` | — | whole milliseconds since boot |
| 3 | `clear` | — | `0` |
| 4 | `consoleSize` | — | columns in the low 16 bits, rows in the high |
| 5 | `present` | `chars`, `attrs` | `0` |
| 6 | `read_line` | `buffer`, `capacity`, `origin` | a line's length, or a `READ_LINE` code |
| 7 | `write_cells` | `buffer`, `length` | the number of cells printed |
| 8 | `open` | `path`, `flags` | a handle at or above zero, or a negative status |
| 9 | `close` | `handle` | `0`, or a negative status |
| 10 | `read` | `handle`, `buffer`, `capacity` | bytes read, `0` at the end, or a negative status |
| 11 | `write_file` | `handle`, `buffer`, `length` | bytes written, or a negative status |
| 12 | `seek` | `handle`, `offset`, `whence` | the new absolute offset, or a negative status |
| 13 | `scan` | `handle`, `index`, `buffer`, `capacity` | name bytes, `0` at the end, or a negative status |
| 14 | `unlink` | `path` | `0`, or a negative status |
| 15 | `mkdir` | `path` | `0`, or a negative status |
| 17 | `run_module` | `buffer`, `length` | the worker's: `0` once the module ran |
| 18 | `image_files` | `stage`, `capacity`, `path` | the section's byte count, or a negative status |
| 19 | `image_apply` | `stage`, `length` | `0`, or a negative status |
| 23 | `math` | `op`, `at` | `0` |
| 24 | `interrupted` | — | `1` once after an interrupt request (page Host+C), else `0` |
| 25 | `reboot` | — | `0`, and the page restarts the machine |
| 26 | `console_env` | `tab-width` | `0`, or `invalid` for a non-positive interval |
| 27 | `control` | `fd`, `request`, `address`, `length` | `0` for mutation, reply length for query, or a negative status |
| 28 | `wait_frame` | — | `-1` pending until a future page frame, then `0` |
| 29 | `real_time` | `address`, `length` (exactly 8) | `8`, with unsigned little-endian elapsed milliseconds in the buffer |
| 30 | `display_size` | `address`, `length` (exactly 8) | `8`, with unsigned little-endian CSS width/height in the buffer |
| 31 | `graphics` | `request`, `address`, `length` | `0` for mutations/barriers, reply length for queries, or a negative status; [layer/text/pixel packets](display.md#lisp-layers-implemented-f2f3-core) |

ABI 24 added general keyboard/resize/recovery operations as terminal requests
27–30 **inside syscall 27**, not new syscalls. ABI 25 added opt-in text,
composition, edit and replacement events, candidate caret request 32 and
revision-tagged context request 33. ABI 26 includes pointer and wheel events:
the supported mask is 511 and the default general mask is 31. Explicit
`(key resize)` still selects 19, including mandatory recovery. Terminal request
31 (`positionToConsoleCell`) converts a drawable position to a console cell;
it is distinct from graphics syscall 31. See [input.md](input.md).

The [sound device](audio.md) at `/dev/snd` uses file operations and provider
controls, not a dedicated audio syscall. A playback backend may be unavailable.

The file calls use a restricted filesystem view: only `/home`, `/tmp` and
mounted `/mnt/host` contents are editable, device I/O remains available, and
mount points/device entries cannot be deleted. Refused mutations return
`readOnly` (`-9`). Startup code retains its own privileged view; see
[the filesystem policy](fs.md#user-and-trusted-filesystem-views).

- `write` reads `length` UTF-8 bytes from `address` and appends them to the
  console. The text layer folds anything outside its CP437 code page to `?` on its
  own, so the ABI does not care what the console can draw.
- 16, 20, 21 and 22 were `compile`, `write_value`, `pow` and `format_value`,
  the calls of the older Rust prompt's compiled programs. They left with it in
  Track E9, and their numbers are not given to anything else.
- `run_module` links and runs a module the compiled session made: a line
  `eval` compiled, or a file `compile-file` wrote and `load` reads. The worker the compiled REPL runs in
  answers it itself, so it never reaches the host.
- `math` is for compiled cog-lisp (`lib/compiler/`): WASM has no instruction for
  these, and a routine in the module would round differently from the
  reference evaluator. It applies a float function to the `f64`s at `at` and `at + 8` and stores the answer at
  `at + 16`. The functions are 0 `exp`, 1 `log`, 2 `sin`, 3 `cos`, 4 `tan`,
  5 `asin`, 6 `acos`, 7 `atan`, 8 `atan2` and 9 `pow`, each JavaScript's
  `Math`, as the reference evaluator computes them (`src/wasm/math.js`). The
  runtime stages its operands at 4096.
- `interrupted` answers whether an interrupt was requested since it was last asked:
  `1` once, then `0`. Compiled cog-lisp asks every 100,000 procedure entries,
  and on `1` enters the top level where it stands (docs/runtime.md,
  "Conditions"). A host with no console to interrupt answers `0`.
- `reboot` restarts the machine: its host stops it with status `0` and records
  that it stopped to reboot, and the page that booted it boots a fresh one, so
  the kernel and `/etc/init.lisp` run again. `/home` is a disk and keeps its
  files; the rest of the tree, and everything else in memory, starts over. It is
  the one call a host cannot answer alone — a machine cannot restart itself —
  and a host with no page behind it treats it as `exit`.
- `timeMs` comes from an injected clock, so the pacing checks drive time instead
  of waiting for it.
- `real_time` uses that VM-local clock but clamps backward movement and returns
  a full-width exact millisecond count, not a signed fixnum. Clock reads do not
  deliver drawing. The worker reads a shared 64-bit sample updated by page ticks
  and message handling, without round trips; units are milliseconds, resolution
  follows sampling. Clock state is not saved in images.
- `wait_frame` waits for a frame after its request. `Machine.tick()` advances the
  host frame before ticking the kernel; the browser calls it from its animation
  frame loop, while checks drive it explicitly. Polling and unrelated callbacks
  cannot release a wait. Lisp `wait-frame` calls `console-flush` first and returns
  no value. Host+C cancels the pending wait; compiled continue requests a fresh
  frame, and abort restores enclosing scopes. Halt/reboot discard pending waits.
- `display_size` reads the live committed page surface, falling back only to an
  actual terminal layout supplied by a headless host. It returns whole CSS
  dimensions, not cells or backing-store pixels; zeros are valid. Missing or
  invalid geometry and invalid buffers return `invalid` without writes or
  drawing effects. Lisp `display-size` is a delivery/error barrier and returns
  `(width height)`. Native queries do not measure the DOM or grant a page frame.
- `console_env` synchronizes the VM's `*env*` table with the console's effective
  tab stops. Mutating the symbol key `tab-width` flushes earlier output before
  applying a new interval; invalid or missing values use eight columns without
  changing the table. The compiled worker posts an ordered `environment` message
  and returns without waiting. A terminal without tab stops ignores the setting.
  At reboot the table starts from defaults and `/etc/environment.lisp` merges
  the validated `/home/.wdos.json` settings before the normal boot script runs.
- `control` operates on an existing terminal descriptor, not command text in
  its output. Request 0 clears the console and needs an empty buffer; other
  requests are described in [the console API](console.md). Each Host binds controls to its own terminal,
  even when VMs share a filesystem. The compiled worker forwards one atomic
  input/reply buffer, and pending replies are re-delivered on retry.
- `(console-clear!)` and `(clear)` flush earlier output and use `control` on a
  private, cached `/dev/console` descriptor. This fd is not user session data;
  a new VM acquires its own. The old sibling control devices are removed.
- `consoleSize` and `present` are the core's first pair: the kernel asks how many
  cells it has, paints a characters plane and an attributes plane in its own
  memory, and hands over the two addresses. `src/core/screen.js` copies the grid
  into the text layer, one CGA attribute byte per cell.
- `read_line` is the console's own line editor, polled rather than blocking. The
  first call puts the editor at `origin` — column in the low 16 bits, row in the
  high — and starts reading; every call until Enter answers `0`, and a finished
  line comes back as its byte count, written at `buffer`. The bytes are CP437
  cells, exactly the codes the console drew, so a kernel copies them onto its
  characters plane instead of decoding UTF-8; `capacity` cuts a longer line. The
  negatives say why nothing arrived: `-1` the console has no line editor (a
  headless terminal, so stop asking and carry on without input), `-2` the line was
  cancelled or came back empty. A kernel that gets `0` paints nothing: presenting
  its plane would erase the caret and the echoed line the editor is drawing.
  A kernel that only prints passes `CARET_ORIGIN` (`-1`) instead of a cell, and
  the editor opens where the console's caret already is: `write_cells` owns the
  caret, so such a kernel never learns — or needs — the grid. A caret with no
  cell after it (a prompt that filled the last row of a very narrow grid) answers
   `0`, and the next poll tries again once the grid has room.
  The private trusted `Host.readPromptLine` path used by both Lisp REPLs instead
  carries UTF-8 and optionally enables native REPL clipboard events at top-level/
  continuation reads. Debugger reads use UTF-8 without paste. Ordinary syscall6
  and application/terminal reads keep the byte contract above; no new ABI is added.
- `write_cells` prints `length` cells at the console's caret — the same CP437
  encoding `read_line` hands back, so a program's output lands where its prompt
  is and reads back exactly what was written. Nothing is decoded: a cell byte is
  drawn as that glyph. The console keeps the caret, wraps the row and scrolls at
  the bottom, so a program never touches the frame.
- The eight file calls are the filesystem's (`src/fs/`, documented in `fs.md`).
  `open` copies a NUL-terminated UTF-8 path out of the kernel's memory — at most
  4096 bytes, so a kernel that forgets the terminator gets a status instead of a
  host walking off its image — and touches the filesystem only afterwards, so a
  kernel may reuse the buffer the moment the call returns. `flags` are `OPEN`'s
  bits: `read` 1, `write` 2, `create` 4, `truncate` 8; 0 means `read`, and any
  other bit is invalid.
- A handle is the host's integer, not the provider's: each machine keeps its own
  table, so a number means nothing to another machine on the same filesystem, and
  `exit` closes every handle the halting machine still holds. What a handle may
  do is the provider's call — a write-only handle refuses `read` — and the host
  only checks that the fd exists and that the buffer fits in memory.
- Every failure is a status, never an exception: `-2` not found, `-3` not a
  directory, `-4` is a directory, `-5` no space, `-6` bad handle, `-7` invalid
  (missing NUL, empty path, a component over 255 bytes, bad flags), `-8` busy.
  `STATUS`, `OPEN` and `SEEK` live in `src/fs/status.js`. The one exception is a
  machine wired without a filesystem, which is a wiring bug and says so.
- `-1` is pending, and the same call with the same arguments joins the request
  already in flight: the retry takes the answer when it arrives, so an `open`
  that had to wait hands its fd back on a later tick instead of opening the file
  again. All eight file calls answer it. [fs.md](fs.md) settles the shape. The
  compiled REPL's machine runs in a worker, which sleeps until the answer comes,
  so a line waits where it stands (docs/runtime.md, "The machine in a worker").
  The reference evaluator behind `?kernel=cog` cannot wait inside a form, so
  that prompt stops the datum and runs it again, replaying the file calls it
  already made from a log (`src/cog/system.js`). The retry is what takes an
  answer that carries bytes: `read` and `scan` are delivered into the call that
  picks the answer up, because the buffer a stopped attempt used has been
  rebuilt by then.
- `scan` walks a directory by index: `.` is 0, `..` is 1, then the names in the
  order the provider keeps them, written as UTF-8 bytes; `0` means the end of the
  listing. `read` on a directory is `-4`, `scan` on a file is `-3`.
- `unlink` takes the same NUL-terminated path `open` does and removes the entry
  it names, so the path no longer lists or opens; `-2` is a name that is not
  there, and a non-empty directory or the root is `-7`. An empty directory goes,
  as `Vfs.remove` does.
- `mkdir` makes one directory below a parent that is already there; a name that
  exists is `-7`, as the memory mount answers, and a missing parent is `-2`.
- A machine built without a `vfs` gets its own root (`src/fs/root.js`): a memory
  filesystem at `/` and `/dev` over its console, whose sink is the host's
  `printCells`. So a kernel prints to a descriptor rather than through a special
  call, and `/dev/console` is the same path a script redirects away from.
  `createRoot({ home })` is the seam a browser passes an OPFS provider through,
  so `/home` is the store and no other path moves.
- An unknown number is a `RangeError`, never a silent no-op: a kernel compiled
  against a newer ABI should find out immediately.

`ABI_VERSION` is exported from `src/os/abi.js` and reported in the reference
kernel's banner and the sanity kernel's.

## The kernels

The ABI was settled with the kernel as a plain ES module (`src/os/kernel.js`),
and that module is still the reference: it owns its memory, stages a data
segment, and prints the banner through syscall 1. `src/core/sanity.js` is the
core's first program: it paints five steps on a clock, then opens a prompt
where `cd` and `dir` walk the tree ([core.md](core.md)). Both are what the OS
paces boot.

The page boots neither. It boots the compiled REPL, cog-lisp compiled to
WebAssembly, and `?kernel=cog` boots the reference evaluator's prompt in its
place. Each is a kernel image like the others, driven by `createConsole`
(`src/os/console.js`), which puts a `TextScreen` behind the machine: a kernel
that presents a plane paints the console, and one that only prints writes at
its caret.

### The cog-lisp prompt

The page boots cog-lisp compiled to WebAssembly by default, whose runtime
compiles each line with the compiler linked into it (docs/runtime.md, "The
compiled REPL"), its machine in a worker; a page whose engine will not give it
a shared buffer, as the worker needs, says so instead. `?kernel=cog`
boots this prompt instead: `src/cog/kernel.js`, which runs the cog-lisp
evaluator in `src/cog/`
(TODO.md, Track E3), the reference the compiled one is checked against. It has
no images, so the page drops the save and restore controls for it. The cog-lisp
prompt is a kernel image like any other. It prints with `write_cells`,
reads with `read_line` at the console's caret, and reaches the files through the
numbered file calls, so the same console, filesystem and frame loop carry it.
Before it boots, the page fetches the language's own files from `lib/` (the
macro expander and the `cl` and `test` libraries), because the evaluator reads
them synchronously.

The prompt behaves as cog-lisp's REPL does. `> ` is printed only when no datum
is open, and a line that leaves one open is read on to the next. Each datum runs
as soon as it is complete, inside an `abort` restart back to the prompt. A value
is echoed in `write`'s form, followed by a newline, unless it is unspecified, so
`(define x 1)` echoes nothing. Nothing is printed to start a row: output that a
program leaves unfinished runs straight into the value or the next `> `. A
failure prints `error: <words>`, then `restarts:` with the restarts that were
active where it was raised, innermost first. A read error drops the rest of the
line. `tools/cog-transcripts.mjs` checks all of this against cog-lisp itself. It
types each session in `tests/cog/transcripts/` into this prompt and compares
the output with what cog-lisp printed for the same text, which is committed
beside the session.

At boot the prompt loads `/etc/init.lisp`, when the tree has it. The seeded tree's
copy loads each program in `/bin` (`echo`, `ls`, `cat`, `cp`, `rm`, `mkdir`, `cd`
and `pwd`, from `src/cog/programs.js`) and prints the store line the page leaves
in `/etc/store.txt`. The programs are ordinary documented procedures. Edit one
on the machine and the edit is what loads next boot. They are built on the file
builtins and on `current-directory`, `change-directory`, `directory-list`,
`directory?` and `make-directory`. A failed call raises a `file-error?`
condition whose message is `<call>: <reason>: <path>`.

A late file call is handled as it is for the other prompts. A `-1` from the host
stops the datum (`Pending`, which no Lisp handler sees), and the next tick runs
it again while `src/cog/system.js` answers the calls it already made from a log.
Each datum has a log of its own, so the data before it on the line are not run
again, and what it printed is held until the attempt that finishes. A datum may
run for 5 seconds before it is interrupted (`Interrupt`, which no handler catches
either), because a browser tab cannot preempt a loop. The budget is kept on
purpose: this prompt is the oracle the compiled runtime is held to, it runs on
the page's thread, and a budget is the only way to interrupt it there. The
compiled REPL, in its worker, has none: Host+C interrupts it (docs/runtime.md).
`(exit n)` halts the machine with status `n`.

## Lisp, compiled

cog-lisp is the machine's one Lisp. Its compiler (`lib/compiler/`) writes
WebAssembly from cog-lisp, compiles itself, and runs in the session it
compiles for; [runtime.md](runtime.md) describes the runtime it targets, the
REPL built from it, and its images. The older dialect, its JavaScript
evaluator (`src/lisp/`), its compiler to `wasm32` and the Rust kernel that ran
it left in Track E9.

## Verification

`npm run paces` runs `tools/paces-os.mjs`, which covers the ABI, the planes, the
clock and the file table on the two JavaScript kernels:

- byte and 32-bit word accessors with the little-endian layout, byte runs, and
  that `readBytes` copies rather than exposing the image;
- growth keeping old bytes and zeroing new pages, and out-of-bounds access
  raising `RangeError` instead of returning `undefined`;
- UTF-8 staging and decoding, including multi-byte characters;
- a boot of the reference kernel that clears the console and prints the banner,
  memory size and all, in the text layer's own cells;
- `consoleSize` packing the grid, and `present` copying both planes into cells
  and attributes, refusing a plane outside memory;
- the page console (`src/os/console.js`) booting a painting kernel, presenting its
  plane, and laying the plane out again for a new grid after a resize;
- what the page says `/home` is: the origin, the room used, whether the browser
  keeps it, and why it is memory when it is;
- the sanity kernel's five steps, on a fake clock: a tick before the deadline
  paints nothing, each tick after it paints one step, and the prompt blinks;
- `read_line` refusing a buffer outside memory or a capacity below one, reporting
  a console with no line editor, arming the editor at the caret it was handed,
  returning the typed line once Enter is pressed, and answering `-2` for Escape
  and for an empty Enter while arming the next line;
- the sanity kernel running a typed line and asking for the next one;
- the shell's command table: `cd` moving the prompt into a real directory and
  printing the path when it has no argument, `..` lifting a level and staying at
  the root there, a leading `/` starting from the root, a mixed-case name
  surviving `cd`, a missing name answering `cannot cd: -2` and a file `-3`, `dir`
  listing the names `scan` returns with no header, an empty directory printing
  nothing and succeeding, an unknown command answering `Bad command or file name`,
  a command read regardless of case, and an empty line asking again without a
  complaint;
- `write_cells` printing the cells it is given rather than decoding them, printing
  nothing for a zero length, and refusing a buffer outside memory;
- `write` printing exactly the bytes it was given and reporting the byte count;
- `timeMs` counting from boot with a controlled clock;
- `clear` blanking the console;
- `exit` halting the machine, preserving the exit code, and refusing later ticks
  and syscalls;
- the file calls, pending answers joining the request in flight, and a halt
  closing what the machine opened;
- unknown syscalls raising, and two machines not sharing an image.

The compiled REPL's own paces are `tools/paces-wasm.mjs` and
`tools/paces-cog-kernel.mjs`, and the reference evaluator's `tools/paces-cog.mjs`.

## Next

[TODO.md](../TODO.md) carries the remaining work; [DONE.md](../DONE.md) records
the completed system and its scoped evidence.
[core.md](core.md) is the design note for the core this stage built, and for the
timer and input signals the shell inherits.

## G6 clipboard boundary

Explicit optional clipboard text uses the existing ABI26 file/control transport,
not graphics31 or terminal-only operations. Host owns joined copied replies and
per-Host provider identity; native commands are automatic under main-window app
permissions. Browser actions relay real gestures. See [clipboard.md](clipboard.md)
for budgets, statuses, cancellation and image policy. No boot access/polling.
