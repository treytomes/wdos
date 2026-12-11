# The core behind the kernel

`docs/os.md` settles the stage-1 machine: a kernel owns linear memory, talks to
the world through numbered syscalls, and does not know whether it is a plain ES
module or compiled WebAssembly. This note covers what comes next — the
emulator core the kernel drives — and how it attaches without moving that
boundary.

The kernel stays the only thing on the machine that is *program*. The core is
the hardware it talks to: the text screen, the timer, the keyboard, and later the
CPU and the filesystem. It never sees a canvas, a DOM node or a `TextDisplay`; it
reads and writes the kernel's memory and answers syscalls.

## Where it attaches

Three seams, all of which already exist:

```
public/app.js
   └─ createConsole ── Machine ── Host.syscall(number, first, second, third) ──▶ core
                          │                                                │
                          └─ kernel image (JS or wasm), owns linear memory ◀┘
```

- **Memory.** The core is handed the machine's `Memory`, so a screen plane is
  bytes in the kernel's own image — the same bytes `write` already reads. There
  is no second address space and no copying between kernel and core.
- **Host.** The core is a collaborator of `Host`, not of the terminal. `Host`
  keeps its current job: refuse calls after `exit`, bounds-check arguments, own
  the injected clock. A number it does not recognise is still a `RangeError`.
- **Driver.** `Machine.tick()` is the pulse of machine time. The core schedules
  nothing by itself; the page's render loop (or a check's loop) decides when a
  tick happens.

`src/core/` holds the core. `src/os/` keeps the boundary it already owns.
`src/display/` is presentation only, reached through an adapter, so the core
stays headless and a pace can drive it with no canvas at all.

## The text plane

The core's first device is the screen, and it is memory-mapped in the DOS sense:
a kernel writes a cell by writing two bytes, not by making a call per cell.

- `consoleSize` (syscall 4) returns the grid: columns in the low 16 bits, rows in
  the high. A kernel asks instead of trusting a constant, because the console is
  laid out from the page size and changes with the window.
- The kernel then lays out **two planes in its own memory**: one byte of CP437
  code per cell, row-major, and one attribute byte per cell in the same order.
  It may put them anywhere; it passes the two addresses.
- `present` (syscall 5) copies `cols × rows` cells from those two planes into the
  text layer. `src/core/screen.js` owns that copy: characters into `setCell`,
  attributes into `setCellColor`.

An attribute byte is the VGA one: the low nibble is the foreground, the high
nibble the background, both indexes into the sixteen CGA colors (0 black through
15 white). That is why color needs no syscall of its own — it is a field in the
plane the kernel already owns, so a cell can change color for free, and a whole
screen of color costs one `present`.

`write` (syscall 1) stays the streaming path for text: a kernel that only prints
does not need a plane at all.

## The timer signal

This is the part the next stage depends on, and it is a design decision rather
than a gap. A kernel on the page's thread is a function call, not a thread: it
cannot sleep, and a blocking wait inside `boot()` or `tick()` would freeze the
page. (The compiled REPL's machine runs in a worker, where it may wait; the
page's side of it is still a kernel that ticks.) So there
is **no sleep syscall**. The signal is the clock the kernel can already read:

- `timeMs()` (syscall 2) is milliseconds since boot, from the injected clock.
- `tick()` is a prompt to do work: the driver calls it once per frame, so the
  page keeps painting while a kernel takes its time.
- The kernel keeps its own deadline — `nextAt` — and each tick does nothing
  until `timeMs() >= nextAt`, then advances one step and sets the next deadline.

Slowness is therefore a property of the driver's cadence, not of a wait: the
deployed page ticks at frame rate and a 200 ms step is watchable, while a pace
drives a fake clock and asserts exact screen states with no timing at all. This
is also why the timer needs no new number in the ABI.

## Presentation

`src/os/console.js` is the page console, and it is small on purpose: it wraps the
page's text layer in a `TextScreen`, boots the kernel with it, and exposes one
`tick()` the page's frame loop calls. The plane *is* the console, so there is no
second presentation to keep in step, and a resize needs no repaint code in the
page: the kernel notices the grid changed, lays the plane out again, and carries
on rather than replaying its boot over the session.

`TextScreen` (`src/core/screen.js`) is the whole adapter: chars and attributes
in, cells and colors out. Nothing in it knows about the kernel, and the kernel
knows nothing about the text layer — which is what lets a pace drive it headless.

## ABI changes, and when

| Version | Calls | Why |
| --- | --- | --- |
| 1 | `exit`, `write`, `timeMs`, `clear` | settled; the reference kernel still boots on it |
| 2 | `consoleSize`, `present` | the text plane, and the color that rides in it |
| 3 | `read_line` | the prompt reads; served by the line editor that already existed |
| 4 | `write_cells` | the shell's output, at the console's caret |

`read_line(buffer, capacity, origin)` is non-blocking: `0` while nothing is
complete, the byte count once the user presses Enter, and negatives for the two
outcomes that are not a line (`-1` no line editor, `-2` cancelled or empty). The
bytes are CP437 cells, not UTF-8, so the kernel copies them onto its characters
plane; `origin` — column low, row high — is the caret the console's line editor
echoes from, and the kernel paints nothing while it waits so the plane does not
erase what is being typed.

It is served by the existing line editor (`TextDisplay.input`, covered by
`tools/paces-input.mjs`) rather than by a second editor in the kernel; a raw
`read_key` can come when the kernel owns editing. A console without a window — a
headless terminal in a pace, or a recorder — answers `-1`, and the kernel keeps
blinking its prompt instead of reading.

`write_cells(buffer, length)` is the other half: it prints `length` cells at the
console's caret, in the same CP437 encoding `read_line` hands back. Nothing is
decoded, so a program prints a cell byte for byte, and the console owns the
caret, the wrap and the scroll. That is what lets a command's output land where
the prompt is and push the screen up like a DOS console, without the kernel
painting a plane of its own while a human is typing.

## The first program: a sanity kernel

A kernel that exercises the display and ends at a prompt proves the whole chain —
timer, planes, presentation, and the human watching it. It runs as the machine's
kernel (`SANITY_KERNEL` in `src/core/sanity.js`), one step per tick, 200 ms apart:

| Step | Paints | Proves |
| --- | --- | --- |
| 1 | a blue banner bar, white on blue, and `grid: N x M cells` | the plane, and that an attribute byte reaches the cell |
| 2 | codes 0x20–0x7F in yellow, wrapped at the grid width | the CP437 atlas and the plane agree, cell by cell |
| 3 | a double-line frame in light cyan, titled `sanity` | box-drawing joins tile, and the frame fits the grid |
| 4 | numbered lines inside the frame, scrolled up one row by moving cells | a kernel scrolls by copying cells, not by asking the host |
| 5 | `sanity: ok`, then the path and `>` (`/>` at the root) with a black-on-grey block cursor | the kernel's own state machine finished |

After step 5 the machine keeps running, so the last step is not a halt: a prompt
is a place the machine waits, and input is what it waits for. With a keyboard
behind the console, the kernel hands the caret to the line editor and reads; with
none it blinks the cursor every 500 ms instead. A line that arrives is the
shell's: `src/core/sanity.js` splits it into a command and its arguments, looks
the name up in a small table (`cd`, `dir`), and prints the answer through
`write_cells` before asking for the next command. `cd` resolves its path through
the VFS — it opens the directory and asks for its first entry, so a name that is
not there answers `-2`, a file answers `-3` and the prompt stays where it was;
`dir` prints the names `scan` hands back, one per line, and an empty directory
prints nothing at all. Nothing is folded to upper case, because the VFS is
case-sensitive, and there is no drive letter left: the prompt is the path, so
`/dev>` is what a console in `/dev` shows. Anything else answers `Bad command or
file name`. Small grids degrade instead of trapping: a cell outside the plane is
dropped, a path too wide for the prompt row is cut, and a frame that cannot fit
is skipped.

The pixel, sprite and tile layers are *not* in this step. They attach the same
way — a plane and a present call each — but the text plane is the one the prompt
needs, and it is the one that proves per-cell color with the fewest moving
parts.

## The second program: Lisp at the prompt

The Lisp prompt is the second program, and the one the page boots: it prints a
prompt, reads a line, evaluates each datum on it, prints the value, and asks
again. It is cog-lisp, compiled to WebAssembly by its own compiler
(`lib/compiler/`), its machine in a worker ([runtime.md](runtime.md), "The
compiled REPL"). `?kernel=cog` boots the reference evaluator in `src/cog/` in
its place, the one the compiled prompt is checked against ([os.md](os.md),
"The cog-lisp prompt"). There is no step table and no plane. Every line goes
through `write_cells` at the console's caret, which is the shell's output path
already, so the console keeps the scrollback, the wrapping and the decision
about when to scroll.

The REPL never asks for the grid. It passes `CARET_ORIGIN` to `read_line`, so the
editor opens wherever the console's caret is, which makes a resize free: the
console clamps its caret, and the next prompt is printed there.

A datum may be typed over several lines: a line that leaves one open is read on
to the next, with no prompt between, and the datum runs once it closes. A read
error drops the rest of the line, and the prompt carries on.

### The filesystem, and the library that is files

Before its first prompt the REPL loads `/etc/init.lisp`. That file is seeded on
first boot and loads each program in `/bin` (`echo`, `ls`, `cat`, `cp`, `rm`,
`mkdir`, `cd` and `pwd`, from `src/cog/programs.js`), so they are Lisp a person
can open, edit and stop loading, not kernel code. They are built on the file
builtins and on `current-directory`, `change-directory`, `directory-list`,
`directory?` and `make-directory`, and a failed call raises a `file-error?`
condition a program can guard. A machine that was never seeded boots without
them.

Failures are conditions. One nobody handles prints `error: <words>` and the
restarts that were on offer, and the prompt returns at a break level where the
session can be looked at and resumed or left ([runtime.md](runtime.md),
"Conditions"). In the compiled REPL Ctrl+C breaks into a form that runs away;
the reference prompt interrupts one after 5 seconds. Nothing halts the
machine but `(exit)`, so a typo costs a line and not the session.

`src/core/sanity.js` stays as the paces' fixture: the five-step run is
something the paces assert, not something a visitor watches.

## Checks for this stage

- `os core` drives all of it headless on a fake clock: a tick before the deadline
  changes nothing, a tick after it paints exactly one step, and each step is
  asserted as cells *and* colors (`getCellColor` reads the attribute back).
- `consoleSize` packing, `present` refusing a plane outside memory, and a machine
  with no screen refusing both calls are covered in the same group.
- The input path is driven through a fake keyboard: `read_line` arming the
  editor at the caret the kernel asked for, waiting through a line in progress,
  returning the typed bytes, and answering `-2` for Escape and for an empty
  Enter.
- The shell behind the prompt is the kernel's own command table (`cd`, `dir`), and
  its output goes through `write_cells` at the console's caret — the encoding
  `read_line` returns. The checks therefore read the rows the commands left
  behind, scrolled into place, instead of a frame the kernel repaints.
- `tools/paces-cog.mjs` holds the language, on the reference evaluator, and
  `tools/paces-wasm.mjs` the compiler and the programs it compiles.
  `tools/paces-cog-kernel.mjs` boots both prompts at a console: a session read,
  run and printed, conditions and restarts, the files through the syscalls,
  `/etc/init.lisp` and `/bin`, the worker waiting on a late file, Ctrl+C, and
  images saved and restored. `tools/cog-transcripts.mjs` compares both prompts
  with what cog-lisp itself printed for the same sessions.
- No new `any`, no suppression; `npm run typecheck` covers `src/core/`,
  `src/cog/`, `src/wasm/` and the paces like everything else.
- The deployed page is watched once in a browser, because page-level wiring is
  what a headless check cannot see: `public/app.js` fetches the runtime and the
  compiler, boots them in a worker behind the console, and a typed `(+ 1 2)`
  prints `3` before the prompt returns.

## Not in this stage

The CPU and an instruction set, the filesystem and disk images, programs other
than the kernel, input beyond a completed line (arrow keys as commands, raw
`read_key`), sound, and the pixel, sprite and tile planes. The core arrives one
device at a time, and each device arrives with a check and a way to see it.
