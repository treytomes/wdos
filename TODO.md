# TODO — the system behind the prompt

What is finished lives in [DONE.md](DONE.md): the display system, the font and its
atlas, the WASM machine, the console, the initial prompt, the start of the
filesystem — path parsing, the mount table and the memory provider — and Track
E, cog-lisp compiled by itself. This file is what is still open, and the
decisions that constrain how it gets built. (Desktop shell tasks live in
[TODO-TAURI.md](TODO-TAURI.md).)

**The direction changed on 2026-12-10.** The prompt's language becomes
[cog-lisp](https://github.com/treytomes/cog-lisp)'s — its types, its error system,
its macros — and the compiler that runs it is written in that Lisp, compiled to
WebAssembly with the GC, tail-call and exception-handling features, and compiled
by itself. [Track E](#track-e--cog-lisps-language-compiled-by-itself) was that
plan, finished on 2026-12-12; the open items of D2 it replaced are marked there,
and its record is in DONE.md.

## Goals and constraints

- **A CP437 console in the browser (and Tauri)** where the canvas *is* the page:
  full viewport, no scrolling, no other page content.
- **Eight layers**, numbered 0 (frontmost) to 7 (backmost), composited over black,
  with six modes each: `off`, `solidColor`, `text`, `pixel`, `tile`, `sprite`.
- **Text is 8x12 OEM code page 437**, all 256 glyphs, drawn from the project's own
  sheet.
- **Host-side compositing only**: no emulated hardware semantics leak upward.
- **Everything reactive**: every display follows the page size, the device pixel
  ratio and browser zoom, and never draws stale geometry after a resize.
- **A Unix-style, Lisp-driven virtual OS**: a `wasm32` kernel behind a numeric
  syscall ABI, a Unix-style VFS rooted at `/`, a Lisp REPL as the terminal
  language, and Lisp compiling down to WebAssembly (and JS at the host edge).
- **The Lisp is cog-lisp's.** A program that runs in `~/projects/cog-lisp` and
  does not reach into Smalltalk runs the same at the wdos prompt: the same
  values, the same printed forms, the same error messages, conditions and
  restarts, hygienic macros and proper tail calls.
- **Unix spelling**: commands are lowercase (`cd`, `dir`, `ls`, `cat`), paths are
  separated by `/`, and there are no drive letters anywhere.

## Settled decisions

These hold for the work that remains; the reasoning is in
[docs/display.md](docs/display.md), [docs/core.md](docs/core.md),
[docs/os.md](docs/os.md), [docs/fs.md](docs/fs.md) and, for the compiled
runtime Track E builds, [docs/runtime.md](docs/runtime.md).

- **Coordinate origin: top-left.** `(0, 0)` is the page's top-left corner, `x`
  grows right and `y` grows down, matching the canvas and `ImageData`. Text row 0
  is the top row. One convention everywhere, no flips at the API boundary.
- **Color objects, not hex strings.** `{ r, g, b, a }` with 0–255 channels
  everywhere; a CSS string exists only inside the draw call.
- **Attribute bit 7 is a bright background, never blink.** Blinking is hostile on
  a modern display; revisit only if a program depends on it as a signal.
- **A page shrink clips, it does not reflow.** Text keeps its backing buffer, so a
  program's own layout survives a transient resize.
- **The console owns the caret.** A program prints through `write_cells` at the
  caret the console keeps; it does not paint the screen itself.
- **One ABI, portable outlets.** The kernel and programs speak only linear memory
  and numbered syscalls, so the same `.wasm` binary runs in the browser PWA and
  the Tauri desktop shell.
- **One root, `/`.** No drive letters and no volumes the shell has to track: a
  single absolute namespace with mounts hanging off it, `/dev` for devices, and
  everything path-shaped resolved the Unix way.
- **Lisp is the shell and target language.** Do not build a `COMMAND.COM`-style
  command parser, a `.BAT` runner, or DOS file commands (`TYPE`, `DEL`, `COPY`).
  The two commands a kernel keeps are `cd` and `dir`, lowercase, and only until
  the REPL takes the prompt; `ls`, `cat`, `cp` and `rm` are Lisp in `/bin`, not
  kernel code.
- **Commands are lowercase; names are case-sensitive.** `cd /home/trey` walks a
  directory whose name is exactly that. The command table matches a name
  regardless of case (it always has), but nothing in the system folds a path —
  the uppercase habit in both kernels today is a bug, not a convention.
- **Files hold bytes; the console folds.** A file is a byte string. The console
  device accepts bytes and lets the text layer fold them to CP437, exactly as
  `write` already does. `write_cells` and `read_line` stay the caret-exact cell
  path a kernel uses for its own prompt.
- **The kernel sees a host fd; VFS handles stay private.** `Host` owns one fd
  table per machine and maps an fd to a VFS handle; `Vfs` keeps its own table to
  itself, as it does today. A halted machine closes its own fds and nothing else.
- **The kernel passes absolute paths.** It already owns its current directory, so
  `..` and `.` are resolved before the ABI call. `cd` validates a target by
  opening it, and `Vfs.resolve(path, cwd)` keeps its `cwd` argument for direct JS
  callers. The cost is a second normalizer. It was the Rust kernel's until E9;
  now it is the compiled runtime's `%normal-path` (`lib/compiler/runtime.lisp`),
  beside `src/fs/path.js`, which E3's prompt uses. The shared table of cases in
  `tools/paces-path.mjs` checks only the JavaScript one so far ("Deferred from
  Track E").
- **A resize re-lays, it does not replay.** A grid change recomputes the kernel's
  columns, rows and prompt row and carries on; it never clears the console or
  re-runs a boot demo over a live session.
- **The compiled kernel becomes the only kernel.** `src/core/sanity.js` is the
  reference the parity pace compares against until `cd` and `dir` land on ABI v5.
  After that it is frozen as an ABI-conformance fixture, which
  `tools/paces-os.mjs` still runs. The program is the compiled kernel: first
  the Rust kernel (C3), and since E7 and E9 the compiled cog-lisp runtime,
  `lib/compiler/` compiled by itself, which is the page's only kernel beside
  `?kernel=cog`, E3's reference prompt. The Rust kernel and its evaluator went
  in E9, and nothing more is ported to Rust.

Settled on 2026-12-10, for Track E:

- **cog-lisp is the reference.** Where wdos's Lisp and cog-lisp disagree — a
  name, a printed form, an error's words — cog-lisp is right, unless the
  difference comes from Smalltalk, which wdos does not have. Its `[obj
  selector: arg]` sends and `(smalltalk Name)` are left out; the host is reached
  through the syscall ABI instead.
- **Values are WasmGC references, not NaN-boxed floats.** A fixnum is an
  `i31ref`; a pair, a string, a symbol, a bignum, a ratio, a flonum, a vector, a
  procedure and a condition are structs and arrays the engine collects. The
  numeric tower is cog-lisp's: exact integers of any size, exact ratios, and
  floats that print as cog-lisp prints them.
- **Every call in tail position is `return_call`/`return_call_ref`.** A loop
  written as recursion runs in constant stack, whatever shape it has.
- **Conditions are cog-lisp's.** Handlers run before anything unwinds, so
  restarts work; `guard`, `restart-case` and `dynamic-wind` unwind through Wasm
  exceptions (`try_table`, `throw`, `throw_ref`).
- **The compiler is written in Lisp and compiles itself.** A JavaScript
  evaluator with cog-lisp's semantics runs it the first time; after that the
  compiled compiler rebuilds itself from a committed seed, and a pace holds the
  fixpoint. No Pharo is needed to build or test wdos.
- **The syscall ABI stays.** A compiled module still has a linear memory, used
  only to stage the bytes a syscall reads or writes; one ABI still serves the
  browser and Tauri.
- **A deep recursion spills to the heap** (settled 2026-12-11, E11). Calls run
  on the Wasm stack; past a depth mark the frames are saved on the heap and
  resumed from there on an empty stack, as Pharo's contexts are, so recursion
  is as deep as memory allows.

## What the order actually is

The old list read as a waterfall: VFS, `/dev`, ABI v5, `cd`/`dir`, OPFS, then
Lisp. Three of those links are looser than they look, and the sequence below uses
that:

- **A REPL needs no new ABI.** `read_line` (6) and `write_cells` (7) are already
  v4 and are exactly a Lisp prompt. The reader, evaluator, printer, `define`,
  `lambda` and the heap can land before the filesystem; only the file primitives
  need v5.
- **ABI v5 can be synchronous.** A memory root and `/dev` have nothing to wait
  for, so `-1` stays reserved and unimplemented. The pending convention belongs
  next to OPFS, which is the only asynchronous provider — and it is where v5 is
  genuinely under-specified (see D1).
- **OPFS is last.** Nothing in the Lisp story needs it. A memory root seeded at
  boot, plus `/home` on OPFS when it arrives, is enough to run a system and script
  it.

So the work splits into four tracks that overlap rather than stack: Lisp at the
prompt can start today, one root `/` lands under it, the kernel's own memory is
prepared for an image, and persistence waits.

## Order of work

| # | Work | Track | Why here |
| ---: | --- | --- | --- |
| 1 | Lisp reader, evaluator and REPL in JS | A1 | The biggest unknown, and it needs nothing from the VFS |
| 2 | Synthetic `/dev` provider | B1 | Small, synchronous, and gives Lisp something real to `cat` |
| 3 | ABI v5, synchronous, host fd table | B2 | The one gate for anything file-shaped |
| 4 | `cd` and `dir` over the VFS | B3 | The last DOS-shaped code; also fixes the `cd` case bug |
| 5 | Lisp file primitives | A2 | Needs 3 and 4; turns `ls`, `cat`, `cp`, `rm` into Lisp |
| 6 | Heap, fixed memory map, resize keeps state | C1–C2 | Prerequisite for the port and for images |
| 7 | Seed `/etc`, `/home`, `/bin` and `/etc/init.lisp` | A3 | Turns a REPL into a system |
| 8 | Port the evaluator to `no_std` Rust | C3 | The JS-then-Rust pattern, applied once more |
| 9 | OPFS behind `/home`, and the pending convention | D1 | Only once something has to persist |
| 10 | Lisp to WASM, images, host mounts | D2 | Host mounts and images done; the compiler's open items move to E |
| 11 | Vendor cog-lisp's portable libraries and suites, and count | E1 | The gap, measured before anything is built |
| 12 | A reference evaluator with cog-lisp's semantics | E2 | The oracle every later step is compared with, and the compiler's first host |
| 13 | The prompt speaks cog-lisp | E3 | The goal a person sees, reached before the compiler is |
| 14 | The runtime's types, calling convention and condition protocol | E4 | Written down and probed before code depends on it |
| 15 | The compiler, written in Lisp | E5 | Run by the reference evaluator, compared suite by suite |
| 16 | The compiler compiles itself | E6 | A committed seed and a fixpoint pace |
| 17 | The compiled runtime runs the prompt | E7 | Replaces `eval.rs` and the line-replay prompt |
| 18 | Images of a collected heap | E8 | `save` and `restore` survive the move off linear memory |
| 19 | Retire what E replaced | E9 | One Lisp, one compiler |
| 20 | Close Track E | E10 | Compiled matches the reference, and the record is true |
| 21 | Frames on the heap | E11 | A recursion as deep as cog-lisp's, in the page's worker |
| 22 | Refresh the documentation | Docs | After E11, so the manual describes the runtime as it ends up |
| 23 | The display API, settled and written down | F1 | Every later F step depends on its boundary |
| 24 | Layers, pixels, images, sprites, tiles, off-screen displays | F2–F7 | One display type at a time, each with paces |
| 25 | The demo, in Lisp, and live testing | F8 | The acceptance test: `public/demo.js` rewritten at the prompt |

A1 and B1 start in parallel: neither touches the other's files, and A1 is the part
with the most product risk. E3 and E4 can run side by side once E2 runs the
suites.

---

## Track A — Lisp at the prompt

### A1. The reader, the evaluator and a REPL

- [x] `src/lisp/` — a pure reader, evaluator and printer with no DOM, no
      `src/display/` and no browser globals, so a pace drives it directly:
      symbols, integers, strings, `quote` with `'` sugar, `;` comments, lists,
      `define`, `lambda`, `if`, `let`, `begin`, `cons`, `car`, `cdr`, `null?`,
      `eq?`, integer arithmetic, comparison, `display` and `newline`.
- [x] A kernel image (`boot`/`tick`) over `read_line` and `write_cells`, built the
      way `src/core/sanity.js` is: print a prompt, poll a line, evaluate, print
      the value, ask again. It owns no text plane — every line that should
      persist goes through `write_cells`, so the console keeps the scrollback and
      the caret, as the shell already does.
- [x] A failed evaluation prints an error value and the prompt returns. Nothing
      halts the machine, and no line can be lost by typing it wrong.
- [x] `tools/paces-lisp.mjs`: reader round-trips, every special form, closures
      capturing their environment, `define` visible to the next line, an error
      leaving the REPL alive, and the same program painting the same screen
      through the console.
- [x] Bump the kernel's line capacity (128 bytes today) to 256: a Lisp definition
      is longer than a DOS command, and there is no 80-column reason to cut it.
- [x] A form may be typed over several lines. The prompt keeps the source in a
      1 KiB buffer, asks the reader whether it stops in the middle of a form and
      prints `.. ` until it is whole; the reader answers `-4` for that, apart from
      `-1` for text that is not a form, and the prompt's words match the
      JavaScript reader's. An empty line gives the form up with the error, and a
      source over 1 KiB is refused instead of cut. Paces type a definition over
      two lines into the compiled prompt and read the value it produces.

Built by porting the Lisp environment in `~/projects/lexicon`
(`src/lib/lisp/`) instead of writing a third one: the value types, reader,
evaluator, special forms and primitives come across as they were, minus its
turtle graphics, and `LispSession` becomes `src/lisp/session.js`. Two things are
wdos's own rather than the port's:

- **The evaluation clock is injected.** Lexicon read `Date.now()`; a session here
  takes the clock, so a pace can run a form out of time budget without waiting.
- **The REPL reads at the caret (`CARET_ORIGIN`).** A kernel that only prints has
  no cell to name, and the console owns the caret, so `read_line` grew an
  additive `-1` origin meaning "wherever the caret is". That keeps the REPL out
  of the grid entirely: it never calls `consoleSize`, and a resize is a caret
  clamp rather than a re-layout.

The compiled kernel is now the page's boot kernel: `public/app.js` fetches
`assets/wasm/wdos-kernel.wasm` and boots it with `{ entry: 'lisp' }`, so
the JavaScript prompt has left the tree and the sanity run has left the boot
path — `src/core/sanity.js` remains as the paces' fixture, and the parity group
compares the compiled prompt with `src/lisp/` directly. C2 closed the other half:
the shell boots to its prompt, runs the demo as a `sanity` command, and lays its
plane out again on a resize instead of replaying the boot over the session.

### A2. File primitives over ABI v5

- [x] Bind the six syscalls as Lisp procedures — `(open path flags)`,
      `(close fd)`, `(read fd n)`, `(write fd bytes)`, `(seek fd offset whence)`,
      `(scan fd index)` — returning an error value with an errno symbol for a
      negative status, never throwing: `(errno not-found)`, `(errno? value)`,
      `(errno-symbol value)`. `src/lisp/fs.js`.
- [x] `cat`, `ls`, `cp`, `rm` and `echo` are Lisp written on those primitives and
      loaded from `/bin`, not kernel code. `cat` reads to EOF through a buffer;
      `ls` walks `scan` from index 2 until it gets zero bytes. The sources are
      `src/lisp/library.js`, written into `/bin` by `installPrograms` and read
      back by the REPL before its first prompt.
- [x] Text output is bytes to `/dev/console`, so a script redirects by opening a
      file instead of the console; there is no parser between the two:
      `(set-output! fd)` and `with-output`.
- [x] `cd` is a Lisp binding that validates its target with `open` + `close` and
      stores the path; `pwd` prints it. It probes with `scan` like the shell's
      `cd`, so a file answers `(errno not-a-directory)`. The kernel's own
      `cd`/`dir` remain only as a fallback when `/etc/init.lisp` cannot load.
- [x] Version 6's `unlink` call (`14`), so `rm` removes an entry instead of
      emptying it: the host's syscall reaches `Vfs.remove`, the prompt binds
      `unlink`, and `rm` in `/bin` is that call. A pace removes a name and checks
      it no longer lists or opens, at the prompt and in the prototype.

### A3. A filesystem that exists at boot

- [x] Mounts: `/` is a seeded memory tree, `/tmp` is memory, and `/home` is a
      mount of its own so OPFS takes it later without a file moving. Mounting
      `/` on OPFS (as [docs/fs.md](docs/fs.md) first proposed) leaves a headless
      pace with no root and puts persistent-state migration in the boot path; a
      seeded `/` keeps both out. `createRoot` in `src/fs/root.js`.
- [x] First boot creates `/etc` and `/bin` when they are missing, and writes
      `/etc/init.lisp` and the programs it loads only when a file is absent.
      Seeding is idempotent and never overwrites a file a user edited.
      `src/fs/seed.js`.
- [x] The REPL evaluates `/etc/init.lisp` before its first prompt, and
      `(load "path")` is `read` + `eval` over a file, so a script in `/home` is a
      command list. A boot script that leaves a program out leaves it unbound.
- [x] A seed failure prints once and leaves a usable REPL, not a dead machine: a
      machine with no `/etc/init.lisp` says so in one line and falls back to
      `/bin`, then to `STANDARD_LIBRARY`.

### A4. History at the prompt

- [x] Arrow Up/Down recall in `TextDisplay.input`: a ring of accepted lines and a
      saved draft of the line being edited. New code — the editor had Backspace,
      Delete, arrows, Home and End, and no history — with `historyLimit` (64 by
      default, validated), a `history` getter, and the ring skipping empty lines
      and consecutive repeats. Paces in `tools/paces-input.mjs`.

---

## Track B — One root, `/`

The first two filesystem steps are done: `src/fs/path.js` normalizes and
validates, `src/fs/vfs.js` is the longest-whole-component mount table,
`src/fs/providers/memory.js` is the `Map`-backed tree, and `tools/paces-path.mjs`
and `tools/paces-vfs.mjs` hold them. What remains is the device provider, the ABI,
and the two commands that prove them.

### B1. Synthetic `/dev`

- [x] Mount `/dev` from a provider that enumerates `console`, `tty` and `null`
      (and reserves `random`). `null` reads EOF and reports every write as
      written; `console` and `tty` read EOF and write to the console.
      `src/fs/providers/console.js`, mounted by `createRoot`.
- [x] Device writes take the path `write` already uses: bytes in, the text layer
      folding to CP437. `/dev` is a mount, so `dir /dev` and `cat /dev/null` are
      path operations, not special cases in a shell — the sink is the host's
      `printCells`, so a device write lands at the caret like `write` does.
- [x] Paces in `tools/paces-vfs.mjs`: `/dev` lists three names and refuses to
      grow or shrink, reading the device directory answers `-4`, `/dev/null`
      swallows a write and then reads EOF, and a write to `/dev/console` or
      `/dev/tty` reaches the sink as the program wrote it while a read is `-7`.

### B2. ABI v5 and the host's fd table

- [x] `ABI_VERSION = 5` and syscalls `8..13` — `open`, `close`, `read`,
      `write_file`, `seek`, `scan` — numbered as [docs/fs.md](docs/fs.md) does.
      `scan` needs a fourth argument, so `syscall` grows to five parameters and
      the Rust import to four; adding a parameter is link-compatible for an older
      module. The compiled kernel asks through a four-argument `ask()` helper and
      calls none of the six yet.
- [x] `Host` owns the fd table: a kernel integer is an fd, an fd maps to the VFS
      handle it really means and its open flags, and a halted machine closes its
      own fds and nothing else. Two machines on one VFS must not see each other's.
- [x] Resolution answers a status, never an exception. `Vfs.locate` wraps
      `resolve` — which still throws at untrusted callers — and gives `-7` for a
      component over 255 bytes, a NUL, an empty path or a path that is not a
      string, and `-2` when no mount covers it.
- [x] `open` copies the NUL-terminated path out of linear memory before doing
      anything else, at most 4 KiB, and no path error throws out of `syscall`.
- [x] `Vfs.resolve` returns the chosen `Mount`, not just its provider, so `open`
      does not search the table again after the provider has opened; the second
      lookup that could leak the provider's handle is gone.
- [x] `MemoryProvider.scan` cached the key array per directory, invalidated on
      `mkdir`, `remove` and a create-on-open, so listing n names is O(n).
- [x] Synchronous for now: `-1` is reserved and no provider returns it. The
      pending convention waits for OPFS (D1).
- [x] Documented v5 in [docs/os.md](docs/os.md) beside v1–v4, and covered every
      call and every status in `tools/paces-os.mjs`, including `-2..-8` and `-7`
      for a bad path.

### B3. `cd` and `dir` — the last DOS-shaped code

- [x] `cd` resolves through the VFS and preserves case. The uppercase habit is
      gone from both kernels (`args.toUpperCase()` in `src/core/sanity.js`,
      `to_ascii_uppercase` in `kernel/src/lib.rs`): a component is passed through
      as typed, so `cd /home/trey` finds the directory the VFS actually has.
- [x] The prompt drops the drive letter: `/dev>` in `/dev`, `/>` at `/`. `cd` with
      no argument prints `/dev`; `dir` lists names from `scan` and no longer
      prints ` Directory of C:\…` or `(no files)`.
- [x] `cd` asks the filesystem and prints its errno: `cannot cd: -2` for a path
      that is not there, `-3` for a file, `-7` for a path no buffer could hold.
      `cd ..` at `/` stays at `/`. `Bad command or file name` survives only until
      the REPL takes the prompt.
- [x] A small grid degrades as it did: the prompt row is blanked and written
      through `put`, whose bounds check cuts a path too long for it rather than
      wrapping.
- [x] Both kernels are rebuilt (`npm run wasm`) and the parity pace still compares
      them step for step. This is the last program written twice.
- [x] The prompt a shell prints leaves the console's caret at the line's start, so
      both kernels pass `CARET_ORIGIN` for the prompt they printed and a cell for
      the one they drew in their plane — a path longer than `C:\` no longer makes
      the echo overwrite the prompt.
- [x] Paces: `cd dev` then `dir` listing the devices, `cd` printing `/dev`,
      `cd /` and `cd ..` back to `/`, `/home/trey` surviving `cd` in its own case,
      `dir` on an empty directory printing nothing and succeeding, and both errno
      answers.

---

## Track C — The kernel's own memory

The kernel's memory is a fixed map with a bump heap above the plane band. A Lisp
environment needs a heap that can grow, and an image needs a shape that survives a
window that changed size. Settle both while the kernel is still small enough to
change.

### C1. A heap with a fixed map

- [x] Reserve a plane band below `0x40000` for a characters plane and an
      attributes plane: two planes of 65,536 cells, a 256x256 grid, above a 64 KiB
      shadow stack pinned in `kernel/.cargo/config.toml`. The typed line is a heap
      allocation, so the band is purely geometry. The planned `0x1000` base sat
      inside the linker's stack — data lives at `0x100000` with the default
      one-megabyte stack — so the map moved up and the band shrank to fit.
- [x] Put the Lisp heap at `0x40000` and let it grow upward: a bump allocator over
      the region above the band, with `memory.grow` when it runs out. Boot grows
      to the heap base and no further until something asks, and an allocation past
      a 16 MiB limit answers `None` for the caller to report, never a trap.
- [x] The map is fixed so an image is portable: a snapshot is the heap region plus
      the VFS, not the screen geometry, so restoring into a different window size
      is legal.

### C2. A resize is not a reboot

- [x] `reset()` is gone: `tick()` lays the plane out again on a `consoleSize`
      change and repaints, keeping the path, the typed line and a running demo.
      The JavaScript REPL never asks for the grid at all, so a resize costs it
      nothing but a caret clamp.
- [x] A screen-painting program re-presents its plane on a grid change, but never
      reboots: a demo caught by a resize repaints what it had already painted and
      finishes with the steps it had left, so a five-step run still ends in three.
- [x] The five-step sanity run left the boot path: `boot` opens the shell's prompt
      and `sanity` runs the demo as a command. `src/core/sanity.js` stays the
      parity fixture and the reference the command is compared against, so the
      display proof survives without owning every boot.

### C3. Port the evaluator to `no_std`

- [x] The reader and printer first: `kernel/src/reader.rs` reads a source string
      and prints every form in the representation `repr()` produces, exported as
      `wdos_parse` beside `wdos_in`/`wdos_out`, so a host asks it the same way it
      makes every other call. Values are slots and text is one arena, both
      `static` below `MAP_BASE` so they cannot land on the planes.
- [x] The evaluator, against the same syscalls, in its own module of the crate:
      `kernel/src/eval.rs` runs the special forms (`quote`, `if`, `define`,
      `set!`, `lambda`, `let`, `let*`, `begin`, `and`, `or`, `when`, `unless`,
      `cond`) and a core of primitives over flat frame and binding tables, and
      `wdos_eval` prints each form's value.
- [x] Reals: `3.5` and `1e3` read as reals, `(/ 7 2)` is `3.5` while
      `(/ 8 2)` prints `2`, mixed folds stay exact until a real joins them, and
      the printer uses `core`'s shortest round-trip formatting behind a
      `core::fmt` sink, so `1/3` prints the digits JavaScript prints.
- [x] Templates and text: the reader reads `` ` ``, `,` and `,@` as the forms
      they abbreviate and `quasiquote` fills a template in, one level out per
      nested template, splicing where `unquote-splicing` stands. Strings get
      their primitives — append, length, substring, case, split, join, ref, the
      symbol conversions and `string->number`/`number->string` — over bytes, with
      a 128-byte limit on what one call builds.
- [x] Loops and recovery: a named `let` builds its procedure in a frame that
      binds the name and calls it, `do` repeats test, body and step until the
      test holds (a name with no step keeps its value), and `guard` catches the
      failure code, binds an error object and tries its clauses. A failure writes
      its words into the module's failure buffer first, so the object reports
      what actually failed, as the prototype's message does.
- [x] Printing for a host: `display` and `write` append a line to a separate
      output buffer and `newline` appends the empty line, read through
      `wdos_stdout()`/`wdos_stdout_length()` and cleared at the start of every
      call, so what a program printed is not mixed in with the values.
- [x] A string counts characters: `string-length`, `string-ref` and `substring`
      walk UTF-8 code points, so `(string-length "héllo")` is 5 and
      `(string-ref "héllo" 1)` is `#\é`; a character is stored as its code point,
      which is why `#\😀` reads as one and the printer, `string`, `string-split`
      and `string-append` write the bytes back out. Case is mapped for ASCII only,
      the one place the prototype's Unicode knowledge has no counterpart here. A
      value that leaves the finite reals is a value — `(* 1e308 10)` prints
      `+inf.0`, `1e999` reads as one, and `number->string` answers `Infinity` —
      while a NaN a fold makes prints `+nan.0` and is refused by every numeric
      primitive, as the prototype's `num` refuses it. Forms are capped at 16
      elements and calls at 24 deep, sized to the kernel's 64 KiB shadow stack.
- [x] No panics in what is ported: no `unwrap`, every slice bounds-checked,
      recursion capped at a fixed depth, integer overflow a read error. The
      evaluator keeps that rule when it lands: a trapping `#[panic_handler]` is
      right for a bug and fatal for a person typing.
- [x] Paces drive a program through both readers and both evaluators
      (`tools/paces-lisp.mjs`, group `lisp port`): twenty-one sources read to the
      same text, 144 programs evaluate to the same printed values, procedures
      print the same way, every error is a code, and twenty-one failure messages,
      eleven printing programs, seventeen programs of non-ASCII text and the
      program's output buffer are compared against the prototype. A runaway form
      and a string's case outside ASCII are the divergences, and the kernel is
      right about the first: it answers a code where JavaScript runs out of
      native stack.
- [x] The compiled shell runs the ported evaluator at the prompt: `lisp` blanks
      the console into a prompt of its own, every typed line goes through
      `wdos_repl` over a session that keeps its definitions, and a pace types a
      session into it and compares every row with the lines the JavaScript
      session answers for the same text. `exit` returns to the shell.
- [x] The prompt's file layer: the shell installs the ten calls
      `src/lisp/fs.js` installs — `open`, `close`, `read`, file `write`, `scan`,
      `load`, `current-output`, `set-output!`, `errno?`, `errno-symbol` — over
      the same syscalls, keeps `/dev/console` open as the output descriptor, and
      `load` reads a file into the heap and evaluates it in the session's frame.
      Boot reads `/etc/init.lisp` into the input buffer, falls back to every
      `.lisp` in `/bin`, and falls back again to the standard library generated
      from `src/lisp/library.js` by `npm run wasm`. `public/app.js` boots the
      compiled kernel, and `src/core/repl.js` — the page's Lisp kernel until
      then — is gone: its screen paces boot the compiled prompt instead.
- [x] A session that fills its tables starts over from the prompt: `reset`
      throws away the heap and the tables that index it — the same reset
      `wdos_session_reset` gives the host — then installs the filesystem bindings
      and runs the boot scripts again, so the next line evaluates in a fresh
      session with the standard library behind it. The message a full session
      gives now says to type it, and a pace fills the tables, has a definition
      refused, resets, and checks a definition and the boot scripts work again.
- [x] The prototype's console conveniences are bound: `cd` moves the directory
      the file calls resolve against with the shell's own probe — open, list,
      close, so a file answers not-a-directory — and answers the path it moved
      to; `cwd` answers it, `pwd` prints it and returns the empty list. A pace
      walks `/` to `/etc`, resolves a relative name from there, and checks both
      errnos leave the directory where it was.

---

## Track D — Deferred, and why

### D1. OPFS behind `/home`, and the pending convention

- [x] The provider has two backends behind one async interface, as
      [docs/fs.md](docs/fs.md) describes: sync access handles in a worker, the
      async tree on the main thread, with a Web Lock per file before opening for
      write.       `src/fs/providers/opfs.js`, with its browser surface handed in,
      `createRoot({ home })` is the mount, and `public/app.js` hands the page's
      store to it, keeping `/home` in memory only when the browser has none.
- [x] Pending is the one place v5 was under-specified. A retried `open` has no
      handle yet, so "call again with the same arguments" re-issued the provider
      call from scratch; `src/os/requests.js` could not express it because the
      ABI must return one integer that is both "pending" and a future fd. `Host`
      now keeps a per-machine in-flight table keyed by the call and the arguments
      that mean it, answers `-1` while the entry lives and hands the fd to the
      retry that finds it settled — not the generic queue. [docs/fs.md](docs/fs.md)
      settles the shape and `tools/paces-os.mjs` proves it over a fake async
      provider.
- [x] The shell screen polls too. `read_command` stops a line at a `-1`, `cd`
      replays from the log, and `dir` and `cat` — `cat` being new to the shell —
      keep the handle they opened and the name or the offset they reached in the
      kernel's state and carry on from there. A listing of any length and a file
      of any size therefore stay inside the ABI's patience instead of the log's
      64 calls and 32 KiB, which a replayed listing hit at about thirty names.
      Their console writes are direct, and the host delivers a `read` or `scan`
      answer's bytes into the call that takes the answer, which is what made `dir`
      over OPFS print eight NULs instead of `note.txt`. One `tools/paces-os.mjs`
      pace lists eighty names and prints 35 KB over an OPFS mount.
- [x] The prompt polls both evaluators. A synchronous evaluator cannot wait
      inside a form, so the unit of retry is the line: the file primitives log
      the calls it made and a line that stops on `-1` is evaluated again,
      answering the logged calls from the log so they happen once. `read` and
      `scan` replay their delivered bytes, the call that stopped stays `pending`
      and is re-asked live, and 64 calls or 32 KiB of bytes is the limit past
      which the line stops replaying and the program gets `(errno pending)`.
      `src/lisp/fs.js` with `PendingCall` and `LispSession.evaluate(source, {
      retry })`, `ERR_WAIT` with the same log in `kernel/src/lib.rs`, and one pace
      each: `tools/paces-lisp.mjs` reads `/home` through the OPFS provider,
      `tools/paces-os.mjs` does it in the compiled prompt.
- [x] `-8` on lock contention and `-5` from a quota error are mapped and paced,
      from the staged stream and from a worker's access handle alike.
- [x] The page decides what `/home` is, and says so. `src/os/home.js` refuses a
      store it cannot write, asks `navigator.storage.estimate()` and one
      `persist()`, and leaves one line — the origin, the room left, whether the
      files will be kept — in `/etc/store.txt` for `/etc/init.lisp` to print
      between the banner and the prompt. `tools/paces-browser/store.js` writes a
      token through the page's own mount, reloads and reads it back, which is the
      one claim a headless pace cannot make.
- [x] No worker. The provider keeps its `sync` backend for a provider that runs
      inside a worker, but a worker still answers the page over `postMessage`, so
      the kernel sees the same `-1` and polls the same way; what a worker would
      buy is only the browsers with OPFS and no `createWritable`, and the page
      refuses such a store rather than mounting one that cannot write. A browser
      that matters without `createWritable` is the trigger to revisit. See
      [docs/fs.md](docs/fs.md).

### D2. Lisp to WASM, images, host mounts

- [x] ~~Compile Lisp down to `wasm32` against the numeric `env.syscall` ABI (and
      JS at the host edge), replacing the last of the Rust kernel.~~ Superseded
      on 2026-12-10 by [Track E](#track-e--cog-lisps-language-compiled-by-itself):
      the goal stands, but the compiler that reaches it is written in Lisp and
      targets WasmGC, so `src/lisp/compile.js` is frozen where it is — its 1819
      checks still pass and still run — and takes no new features.

The open items this list held, and where each one lands now:

| Was open here | Where it goes |
| --- | --- |
| A failure with no guard keeps its message | E3/E7: an unhandled condition prints `condition-report` and opens the break loop |
| A guard binds an error object, not a string | E2/E5: conditions are cog-lisp's objects, `error-object-message` and all |
| A self-call in tail position becomes a loop | E5: every tail call is `return_call`, not just a self-call |
| A slot a `define` never wrote reads as unbound | E5: `unbound variable: x`, offering `use-value` and `store-value` |
| The heap has no collector | E4/E5: WasmGC; the engine collects |
| One wording for a refusal | E2: cog-lisp's words are the reference |
| The compiler's arithmetic claim in its header is stale | E9: done; it left with `compile.js` |
| A compiled module reaches files and devices | E7: the file primitives in the runtime, over the same syscalls |
| The kernel's evaluator is still Rust | E7/E9: done; the compiled runtime runs the prompt, and the Rust kernel is gone |

What was finished under D2 stays below as the record of how the current prompt
works; E keeps its ABI words (`compile`, `run`, `save`, `restore`) and its
mounts.

- [x] A compiler for the numeric core. `src/lisp/compile.js` reads a program and
      writes a whole `wasm32` module of it — one `env.syscall` import, and
      `memory`, `run`, `run_bits` and `abi_version` exported — with its own
      section encoder, so no toolchain is in the loop. Values are `f64`, and
      `#t`, `#f` and the empty list are NaN payloads no fold produces, so `#f` is
      not `0`. It compiles `if`, `begin`, `let`, `let*`, `cond`, `and`, `or`,
      `when`, `unless`, top-level `define` of a value or a procedure with direct
      WASM calls (so `fact` and `fib` recurse without a heap), and the numeric
      primitives; `(time-ms)` reaches the host through syscall 2. `run_bits`
      answers the value as 64 bits, so a NaN payload is compared without a
      JavaScript number that could canonicalise it. A form it cannot take —
      characters, `quote` of a symbol, closures, `define` inside a body, `set!`
      of a top-level procedure and `quasiquote` — is refused by name, not
      miscompiled.
      `tools/paces-lisp-compile.mjs` holds the module's surface, the programs
      compared with the evaluator value for value, and sixteen refusals.
- [x] Loops and mutation. `set!` of a local, a named `let` and `do` compile to a
      WASM `block`/`loop` pair: a call to the loop's name moves its arguments
      into the loop's locals and branches back to the top, so an iteration costs
      no stack and a loop of a million steps is a loop, not a recursion. The
      steps of a `do` are all evaluated before any name changes, as the
      evaluator does. The compiler tracks the labels it opens, so a branch finds
      its loop through the `if`s and `let`s between them, and it emits
      `unreachable` after a loop's end because the validator still counts that
      fallthrough. The pace adds fourteen loop programs and a `let` whose
      bindings differ in order: the old code assigned them in reverse, which a
      sum could not show.
- [x] Strings and lists. A string is a block of `[u32 length][UTF-8 bytes]` and
      a pair is two `f64`s, each carried in a NaN payload of its own whose low
      32 bits are the address, so a value is still one `f64` and the module
      still needs no table. A literal sits in the data segment, so it costs no
      allocation; everything else comes from a bump heap that grows the memory
      when it passes the end. It compiles `string-length`, `string-append`,
      `substring`, `string=?`, `string?`, `cons`, `car`, `cdr`, `list`, `null?`,
      `pair?`, `list?`, `length`, `append`, `reverse`, `list-ref` and `quote` of
      a list of literals. `string-length` and `substring` count code points, as
      the evaluator does, so `(string-length "café")` is 4 and not 5. `display`
      and `echo` write any value and a newline: the host prints its display form
      through syscall 20, reading the value out of the module's own memory, so a
      string, a number and a list read exactly as the evaluator prints them.
      `write` asks for the written form instead, which quotes a string, and
      `newline` prints an empty line. `for-each`, `map` and `filter` walk a list
      and call a top-level procedure, a lambda or a one-argument primitive once
      for each item. A top-level value lives in the data segment, so `set!` of it
      keeps state between forms. `expt` asks the host through syscall 21, because
      WASM has no power instruction and a routine in the module would round
      differently from the `**` the evaluator uses. `guard` catches a failure
      without an exception table: `car` and `cdr` check the pair tag, `list-ref`
      checks the cell at the index, and `(error text)` sets a failure flag, so
      the body branches to the clauses with the message bound, and a failure
      inside a called procedure returns from it and is caught on the way out. A
      failure with no guard returns the empty list from the function that saw
      it, and from `run` when no caller catches it, so the program stops and
      answers the empty list. `quasiquote` fills in a template: a literal is its
      own value, a list is built cell by cell, `(unquote x)` is `x` at the first
      level, and `(unquote-splicing x)` splices the list `x` answers. A symbol
      in the template is a value, and a `quasiquote` or an `unquote` inside a
      template keeps its form and fills its part one level away. A character
      is its code point in a NaN payload of its own, so `#\a` is a value,
      `char?` tests the tag, and the host prints a character as `display` and
      `write` do; `eq?` compares two strings by their text and every other value
      by its bits, and an empty list is a fresh value, so two are `eq?` only
      when one is held in two names. `char=?`, `char->integer`,
      `integer->char`, `string-ref` and `string` are compiled too, the last two
      by code point. A `string-ref`, `list-ref` or `substring` index that is not
      a whole number from zero fails to the nearest guard instead of trapping
      the module, a `substring` start past the end or an end past the string is a
      bad range, and `integer->char` rejects a fraction as the evaluator does. A
      value of the wrong type is named first, as the evaluator names it:
      `list-ref: not a list: 5`, `list-ref: not a number: "a"`,
      `string-length: not a string: 5`, `(length 5)` is `length: not a list: 5`,
      `(cons 1 5)` is `cons: not a list: 5`, `(+ 1 #t)` is
      `+: not a number: #t`, `(/ 1 0)` is `division by zero` and `(sqrt -1)` is
      `sqrt: negative number: -1`, as the evaluator words them. `even?` and
      `odd?` fail a fraction too: `(odd? 1.5)` is `odd?: not an integer: 1.5`, and
      a power that is not real is `expt: result is not a real number`. `equal?`
      walks two lists as the evaluator does, so `(equal? (list 1 2) (list 1 2))`
      is `#t` where `eq?` is `#f`; `cadr` and `caddr` fail a shorter list with
      `cadr: list too short` or `caddr: list too short`, `member` answers the
      rest of a list from the first match or `#f`, `sort` is stable and takes a
      definition, a lambda or a primitive of two arguments, `iota` counts either
      way with `iota: step cannot be zero` for a zero step, and `find`, `any` and
      `every` stop at the first item that decides the answer, `fold` carries an
      answer through a list, `delete` and `remove` drop the items they are
      given, a `lambda` is a procedure value with a copy of the locals it
      mentions so `apply`, `procedure?` and a call through a name work, a
      primitive is a value too through a wrapper the dispatch calls with the
      count it was given,
      `number?`, `integer?` and `boolean?` read a value's tag,
      `string-upcase` and `string-downcase` change ASCII letters,
      `string-split` and `string-join` cut and rebuild a text,
      `number->string` prints a number and `string->number` reads one, in
      decimal, hex, octal or binary, and a symbol is a value too: `'a` and a
      symbol in a template are the block of the name under a tag of their own,
      `symbol?`, `symbol->string` and `string->symbol` work on them, and two
      symbols of one name are `eq?`. A call through a value carries any number of
      arguments: they travel in a vector, so `(lambda (a b c d e) …)` is a value
      and `(apply + (list 1 2 3 4 5))` is 15, and a primitive that takes any count
      folds the vector one item at a time with no bound, so a list of fifty items
      goes through `apply` as easily as a list of two. A local a `lambda` body
      mentions lives in a cell, so a closure copies the cell's address: a `set!`
      inside the closure and one outside it change the one value the evaluator
      shares, and a closure can keep a count between calls. A `define` in a body
      makes a local of the name, and one definition can call another written above
      it or below it. A define at any depth in one scope — inside an `if`, a
      `when`, a `cond` clause or a `guard` body — binds there too, so a program
      that defines in a form reads the name after it. A top-level procedure a `set!`
      reaches lives in a slot, so the `set!` changes the procedure every call
      reaches. The operands of a call
      are read left to right, as the evaluator reads them. A failure message
      carries the value the evaluator names, through ABI 15's `format_value`
      (`22`), which writes a value's text into the module's memory, so the pace
      compares the message text itself. It compares 1677 programs with the
      evaluator, output included, checks 53 refusals and holds each of the 81
      primitives a value may name, at every count from none to six, against the
      smallest and largest count the evaluator declares. The output primitives
      are values too, and an `error` value joins its arguments' text with a
      space, as the evaluator joins them; a call to `error` joins its operands
      the same way.
- [x] A compiled program at the prompt. ABI 8 adds `compile` (`16`), which turns
      Lisp text in memory into a `wasm32` module in memory, and `run_module`
      (`17`), which instantiates one against the same host, calls it and prints
      what it answers. The prompt's two words are `compile <script> <module>`,
      which says `compiled /home/twice.wasm: 137 bytes`, and `run <module>`,
      which prints the value at the caret. Both answer before the evaluator sees
      the line, as `save` and `restore` do. The script is read into the staging
      area above the heap's limit, so a program over 8 KiB and a module over
      64 KiB are refused (`-5`) rather than cut, and a script the compiler will
      not take is `-7`. `tools/paces-lisp.mjs` types the two words       into the compiled prompt and reads the module's answer, the host call a compiled
      program makes, and every refusal.
- [x] A prompt word that waits. `compile` and `run` read and write through
      `file()`, the line's logged call, so a mount that answers later stops them
      with `ERR_WAIT` exactly as it stops a line of Lisp: the prompt keeps the
      line, and the next tick runs it again from its start while the log answers
      the calls already made and asks again only the one that is out. The word
      finishes once, so nothing is printed twice and no file is opened twice.
      `/home` on OPFS compiles and runs a script from the page as `/tmp` does.
      The log's byte arena is the limit: a script of 8 KiB and a module of 16 KiB
      are the most one line can keep while it waits, and a bigger file is `-5`.
      `tools/paces-lisp.mjs` mounts the fake store at `/home`, types `compile` and
      `run`, and ticks until the prompt answers: one `compiled /home/s.wasm: …`
      line, no failure line, and `42` from the module.
- [x] The image words wait. `save` and `restore` touch their file through
      `file()`, so `/home` — the store a page mounts, and the place an image is
      worth keeping — answers them like any other file. `save` takes the image
      before it touches the file, so a retry writes the same bytes, and its one
      write is a single call, so an image of any size can wait. `restore` opens
      the image through the log, then copies it in 4 KiB chunks from the handle
      and the place it keeps in the state, the way the shell's `cat` reads a file:
      a read that is still out costs one tick, and the image is landed only after
      the last read has answered, so an attempt that stopped short changes
      nothing. The chunks are why a 94 KiB image works at all — the log's arena is
      32 KiB. `tools/paces-lisp.mjs` saves a session to the fake store at `/home`,
      restores it, and reads the definition back.
- [x] A Lisp `write` to a file under `/home` keeps its bytes.
      `(write (open "/home/t.lisp" 14) "…")` used to answer and leave a 0-byte
      file: on the main thread `createWritable()` stages into a copy the store
      shows to nobody until it is closed, and a line that writes a file and walks
      away never closes it. Each `write` now stages one copy of the file, writes
      its bytes at the handle's offset and closes it, and a `truncate` commits the
      same way at the open, so the name holds what was written as soon as the call
      answers. `tools/paces-lisp.mjs` writes a script at the prompt on `/home`,
      compiles it and runs it: `37`, one `compiled /home/w.wasm: …` line, and `42`.
      The page does the same against the real store.
- [x] Image persistence: snapshot and restore linear memory plus VFS state so the
      live Lisp environment travels as a portable image. The heap and the words
      that index it, the directory and the scripts travel in the session part;
      the files a session wrote follow it as a section of their own. The host
      records every path an open asks to write, every `mkdir` and every `unlink`
      (`/dev` excepted), and ABI 9 adds `image_files` (`18`), which stages those
      paths and their bytes after the session part, and `image_apply` (`19`),
      which puts them back before the session starts over. Both go through the
      join, so a retry joins the request that is already out, and `check_image`
      walks the section so a cut or padded image is still refused. A session that
      wrote nothing appends nothing, and the image's own file is left out, so an
      image never carries the image before it. `tools/paces-lisp.mjs` writes a
      file at the prompt on `/home`, saves, removes the file behind the machine's
      back, restores, and reads the bytes back through `cat`.
- [x] The memory half of an image. The kernel writes the session's heap, and the
      words that index it — the counters, the root frame, the directory its file
      calls resolve against, and a half-typed form — into the staging area above
      its heap limit (`wdos_image_need`, `wdos_image`, `wdos_image_load`), and a
      fresh prompt loads them and carries on. The screen and the open handles are
      deliberately not in it: an image fits a window of another size, and a file
      a program had open is not open in the machine that loads it. `src/os/image.js`
      is the host's side, and `tools/paces-lisp.mjs` saves a session, loads it into
      a fresh machine, and calls what the saved one defined.
- [x] Reached from the prompt: `save <path>` writes the session's image to a file
      the machine can see and `restore <path>` reads it back, as one line each
      (`saved /home/session.img: 1312 bytes`, `error: cannot restore …: -2`).
      `restore` starts the session over first, because an image's bytes are at the
      addresses a boot hands out, and says so (`session started over`); the image
      is checked before the session is touched, so a file that is not one keeps
      the session. `reset` allocates the typed line before anything the boot
      allocates, so its prompt has the layout a freshly booted one has.
- [x] The VFS half of an image, so a restored session finds the scripts that
      defined its programs. The session records every script it loads — the boot
      scripts as a heap copy taken from the input buffer, and each `load` at the
      address its text already sits at — in a heap block the image carries with
      the rest of its heap. `restore` writes those files back into the tree from
      the staged image before the session starts over, making the directories
      they need with the new `mkdir` syscall (ABI 7), so a tree that never had
      `/etc` boots the image's own scripts instead of failing to. A script the
      tree will not take is one line, `could not write scripts: 1`, and the
      restore goes on. `tools/paces-lisp.mjs` restores into a tree with nothing
      seeded in it, loads a program there, and resets to show the library comes
      from the image's scripts.
- [x] A script the record cannot hold is named, not dropped in silence: the
      prompt answers `script not recorded: /home/x5.lisp` when it gives one up, and
      `save` adds `(2 scripts not carried)` to its line. The record holds twelve,
      so a session that loads more than that would otherwise carry an image
      smaller than itself and look complete. The count travels in the image
      too (header word 12), so `restore` follows its own line with
      `image was saved without 2 scripts` and the machine that loads an image
      learns what it lacks without having been there. The record names the scripts
      it refused (up to eight, after a `SCR2` word that tells its layout from the
      first one), so the restore follows the count with `load again:
      /home/x5.lisp` for each, and `and 2 more, not named` when a session lost
      more than it can name.
- [x] A control for images on the page, so a person with a mouse can save and
      restore without typing the words: two small buttons at the bottom left of the
      console, `save image` and `restore image`. Save hands the bytes to the browser
      as `session.img` and says so at the console; restore takes a file and goes
      through the kernel's `wdos_image_resume`, which is the prompt's own path —
      check, scripts back into the tree, session started over, load — so the
      control and the word mean the same thing. `src/os/image.js` exports
      `restoreImage` for that call, and `tools/paces-lisp.mjs` restores into a
      session that has been typed at. Save writes `/home/session.img` as well as
      handing the file over, so the browser's store keeps the session for the next
      visit, and a list beside the button offers the images `/home` holds; a third
      button takes a file from the disk. The list is filled again whenever it is
      reached for, because the store answers asynchronously.
- [x] Plug the desktop host into the mount table at `/mnt/host`: the `fs_*`
      bridge in `src/os/native.js`, whole-file and async, behind
      `src/fs/providers/host.js`, mounted by `createRoot({ host })` only when the
      page is inside Tauri. `tools/paces-host.mjs` drives the real provider
      against a tree in memory, so no check needs Tauri.
- [x] `http_request` as a device at `/dev/net`: a URL is a path, the body is the
      file, and `src/fs/providers/net.js` takes the request as one promise. A
      request that has not answered in ten seconds is `-8` (`busy`) rather than a
      `(cat ...)` that stays pending for the bridge's thirty, and the deadline is
      handed to the bridge as `timeout_ms` too. `tools/paces-net.mjs` drives the
      real provider against a fake transport, so no check needs Tauri or a network.
- [x] A `/dev/db` at the platform's own store: one flat key per record, read and
      written like a file, over `src/os/store.js` (`localStorage`, base64 for
      bytes) and handed in as a `Store` so a pace uses a map. `close` is what
      writes, `mkdir` is `-7`, and a key with a `/` in it is not a key.
      `tools/paces-db.mjs` covers both the device and the text-only store.
- [x] Report a failed request's kind instead of its words: `http_request`
      rejects with `{ timed_out, message }` from `reqwest::Error::is_timeout()`,
      `httpFailure` in `src/os/native.js` turns that into an error with `timedOut`
      on it, and `/dev/net` answers on the flag. No page code matches a message.
- [x] `showDirectoryPicker` in the browser, mounted at `/mnt/<its name>` over
      `OpfsProvider`, with the permission asked inside the picker's own gesture and
      a cancel or a refusal answered (`{ mounted: null, reason }`) instead of
      thrown. `tools/paces-picked.mjs` runs the real mounting against a fake
      picker and the fake tree the OPFS paces use.
- [x] A way to pick from inside the machine: **Ctrl+O** opens the picker and the
      result is one line at the console, written through `/dev/console`. The
      console leaves every ctrl chord alone, so the typed line survives the press,
      and the page listens for the chord before the console sees it. It is not a
      Lisp command because a picker answers a promise and a Lisp call cannot wait.

---

## Track E — cog-lisp's language, compiled by itself

Finished on 2026-12-12, but for one decision. The prompt's Lisp is cog-lisp's,
compiled to WebAssembly by a compiler written in it and compiled by itself, and
the compiled runtime passes every suite check the reference evaluator passes,
751 of 751. What was built, and E1 to E11 as they were tracked here, are in
[DONE.md](DONE.md), "cog-lisp, compiled by itself"; references to them in this
file point there, and so do comments in the code that cite "TODO.md, E7" and the
like.

What is open:

- **To decide:** whether vendoring any portable suite not yet vendored
  closes E or opens the next phase. `core.lisp`, `format`, `json` and
  `pretty` are in (E1, E2).
- The Tauri webviews on macOS and Linux are probed from those machines:
  [TODO-TAURI.md](TODO-TAURI.md), section 5.
- What Track E left correct but slower or narrower than it could be is
  "Deferred from Track E", after Track F.

---

## Documentation refresh

Run once E11 is finished, before Track F starts. The user manual is
[docs/manual/](docs/manual/README.md). Its examples were typed into the compiled
REPL on 2026-12-11, while E11 was in progress.

- [ ] **`load`'s answer matches its documentation.** `lib/documentation.lisp`
      (wdos's own entry) says `load` answers the file's full path. The compiled
      REPL answers the path as typed instead: `(cd "/home")` then
      `(load "hello.lisp")` answers `"hello.lisp"`, not `"/home/hello.lisp"`,
      and the same happens for a compiled module. Check what the reference
      evaluator and cog-lisp answer, then fix whichever is wrong: the runtime,
      or the entry. If the entry changes, run `node tools/manual-glossary.mjs`
      to regenerate the glossary. Chapter 4 ("Loading a file") describes the
      current behaviour and needs updating either way.
- [ ] **The manual matches the machine.** Type each chapter's examples into
      the compiled REPL again and correct any output that has changed. Chapter
      6's "Stack depth" section gives the ~1,800-call limit that E11 removes.
- [ ] **The glossary is current.** `node tools/manual-glossary.mjs --check`
      passes. To decide: whether that check joins `npm run paces`, so CI catches
      a stale glossary.

---

## Track F — The display from Lisp

The display system (`src/display/`, [docs/display.md](docs/display.md)) has
eight layers of six modes: solid color, CP437 text, a page-sized RGBA pixel
buffer, a tile map over a tile set, and sprites. A Lisp program reaches none of
it yet: the console prints at its caret through `write_cells`, and that is all.
Track F gives a program the rest, so a person can plot pixels, move sprites,
load images, set tile maps, build tile sets and make off-screen displays from
the prompt, and test the machine live. It starts when Track E closes (E10).

cog-lisp has a console and a TUI library in its specs (`specs/29-console.md`,
`specs/32-tui.md`) but no pixel graphics, so there is no API to copy. Mini
Micro's display, which the layer model already follows in spirit, is the guide
for what a program can do; cog-lisp's conventions are the guide for how it is
spelled: a library loaded with `(require 'display)`, `!` on what mutates, `?`
on predicates, errors in cog-lisp's words as conditions a program can guard.

### F1. The boundary, settled and written down

The machine runs in a worker and the display lives on the page's thread, so
every display call crosses the same boundary the console does. That boundary is
the design, and it is settled in [docs/display.md](docs/display.md) and
[docs/os.md](docs/os.md) before code depends on it, as E4 settled the runtime.

- [ ] **How calls cross.** A drawing call answers nothing a program needs, so
      it should not cost a round trip through `Atomics.wait`: draws are
      staged into a command buffer in the runtime's linear memory and posted
      without waiting, as console output is, and flushed when the buffer
      fills, when the program waits for a frame, and before any call that
      answers. A query (a pixel's color, an image's size, the page's size,
      whether two sprites overlap) flushes and blocks. Settle whether this is
      one new numbered call carrying the buffer (ABI 18, `display`), or a
      device, `/dev/display`, written as `/dev/net` and `/dev/db` are; the
      lean is the numbered call, since the console's own path is numbered and
      a device's bytes would need a format of their own anyway.
- [ ] **What a program holds.** A display, an image, a sprite and a tile set
      live on the page; a program holds a handle to each, a Lisp value that
      prints as `#<sprite 12>` and answers its own predicate. Settle when the
      page's object is freed: explicitly (`free!`), when the session starts
      over, or when the handle is collected (WasmGC gives no finalizer; the
      worker's host could register the handle with a `FinalizationRegistry`).
- [ ] **What an image of the session does with them.** A handle cannot travel
      in a saved image as it is (E8 refuses what it cannot write). Settle
      whether `save` refuses a session that holds one, writes the page's
      state (pixels, tile cells, sprite fields) into the image, or carries how
      each was made (an image's file path) and remakes it on `restore`.
- [ ] **The console's own layer.** The console is the text display on layer 3,
      over a solid color on layer 7. Settle what a program may do there: the
      lean is that layer 3 stays the console's, a program takes the other
      layers, and `(console-display)` answers the console's handle for reading
      its size and colors but not for replacing it. Layer order puts a program's
      layer 0 to 2 in front of the console.
- [ ] **Colors as Lisp values.** The settled decision is `{ r, g, b, a }`
      objects, never hex strings. In Lisp that is a color value made by
      `(color r g b [a])`, read back with `color-red` and the rest, printed as
      `#<color 255 0 0 255>`, with the CGA palette as named constants
      (`color:black` to `color:white`). Settle the spelling with cog-lisp's
      namespaces (`specs/27-namespaces.md`).
- [ ] **Time and the frame.** A program that animates needs the frame, not a
      busy loop: `(wait-frame)` blocks the worker until the page's next frame
      and flushes what was drawn, and `(get-internal-real-time)` with
      `internal-time-units-per-second` gives the clock, as Common Lisp does.
      Ctrl+C still breaks into an animation loop (E7).
- [ ] **The page's size.** Every display is page-sized and re-lays itself out on
      a resize (docs/display.md, "Resizing"). A program reads the size
      (`(display-size)`, in CSS pixels, and the text grid in cells) and can
      notice a change.
- [ ] **Input past a line.** Moving a sprite by hand needs keys as they are
      pressed, which `read_line` does not give; mouse and gamepad are out of
      scope. Settle whether a key-state call (`(key-pressed? 'left)`) and a
      queue of key events are part of F or a track of their own.
- [ ] **Both evaluators.** The reference evaluator gets the same builtins over
      the same calls, so it stays the oracle compiled code is compared with,
      and the paces drive both with the display system's recording stubs
      (`tools/paces-fixtures.mjs`), headless, as the layer paces do.

### F2. Layers

- [ ] `(display n)` answers the handle in slot `n`, `(display-mode n)` its
      mode, and `(set-display-mode! n 'pixel)` swaps in that slot's display of
      the mode, as `manager.setMode` does; the old handle is detached, as
      docs/display.md says, and using it is an error that says so.
- [ ] A display's `alpha`, read and set, with the layer's range errors.
- [ ] A solid-color layer's color.
- [ ] A text layer other than the console's: `print`, cells and their colors,
      and `inverse`, at a program's own layer.

### F3. Pixels

- [ ] `set-pixel!` and `pixel`, `draw-line`, `draw-rect`, `fill-rect`,
      `draw-poly`, `fill-poly`, `draw-ellipse`, `fill-ellipse`, `clear!` and
      the scrolls, over `PixelDisplay`'s primitives, with a pen color and
      per-call colors. Clipping and alpha blending are the layer's own.
- [ ] A loop that plots many points in one frame costs one post, not one per
      point (F1's command buffer); a pace counts the posts.

### F4. Images

- [ ] **Loading.** `(load-image "/home/ship.png")` reads the file through the
      machine's tree, so `/home`, `/mnt/<name>` and `/mnt/host` all work, and
      the page decodes it (`createImageBitmap`, which a worker also has). PNG
      first. Node paces decode with the PNG reader the glyph paces already use
      (`tools/glyph-sheet.mjs`). A file that is not an image is an error that
      names it.
- [ ] **Making and reading.** An image of a size, filled or blank; its width
      and height; a pixel's color; and an image cut from a pixel display or
      another image (`image-region`), which is how a sprite sheet is split.
- [ ] **Drawing.** `draw-image` onto a pixel display, with the source and
      destination rectangles `drawImage` takes.
- [ ] **Saving.** Writing an image back to a PNG file, so what a program drew
      can leave the machine.

### F5. Sprites

- [ ] `(make-sprite image)` and its fields: `x`, `y` (the centre), `scale`,
      `rotation` in degrees clockwise, `tint`, `visible`, `image`; adding a
      sprite to a sprite display and removing it; `sort-by-y`.
- [ ] `sprite-overlap?` and a sprite's bounds, as the layer computes them.
- [ ] Moving many sprites a frame is one post (F1); a pace moves a hundred
      and counts.

### F6. Tile sets and tile maps

- [ ] A tile set is an image and a tile size; a tile display takes one, with
      its cell size, and `set-tile!`, `tile`, `clear!`, the odd-row and
      odd-column offsets, `overlap`, and the scrolls.
- [ ] **Building a tile set** from parts: draw or paste images into an
      off-screen pixel display (F7) and take its image as the set, so a
      program composes a set from separate files.
- [ ] Setting a whole map from a list or a vector of rows in one call.

### F7. Off-screen displays

- [ ] `(make-display 'pixel)` (and each other mode) makes a display in no slot,
      drawn to like any other, as `manager.create` does; `(install-display!
      d n)` puts it in slot `n`, as `display.install` does.
- [ ] An off-screen display is an image source: a sprite, a tile set and
      `draw-image` take one, so a program renders once and reuses the result.

### F8. The demo in Lisp, and live testing

- [ ] `public/demo.js`'s scenes, rewritten as Lisp a person can load at the
      prompt (each mode alone, then all together), are the acceptance test:
      they run in the compiled REPL and in the reference evaluator, and a
      pace runs them headless.
- [ ] A live session in headless Edge, as E8's was checked: load an image,
      plot, move sprites over a tile map across frames, resize the page, and
      break in with Ctrl+C.
- [ ] Documented: docs/display.md gains "From Lisp", docs/os.md the new call,
      and the library's procedures carry documentation strings.

---

## Deferred from Track E

Correct today, and each paced; only slower or narrower than it could be.

- [ ] **The compiler's speed.** Known calls, a call to a procedure the
      compiler can see, made directly with no closure or arity check; and
      fixnum arithmetic, `car` and `cdr` inlined behind their type guards.
      Each removes a call site, and E11 made each site cost more: compiled
      code runs about 20 percent slower than before the resume, the compiler
      rebuilds itself in 10.5 seconds against 6.0 before E11, and the runtime
      and compiler are 889,852 and 816,091 bytes against 584,351 and 439,033
      (docs/runtime.md, "What E11 cost the build").
- [ ] **Character classes past Latin-1, Greek and Cyrillic.**
      `char-alphabetic?`, the case procedures and their kin answer for
      those scripts in the compiled runtime; the rest of Unicode answers as
      if it had no case and no letters.
- [ ] **One table of path cases for both normalizers.** The compiled
      runtime normalizes paths itself (`%normal-path`), as the Rust kernel
      did; `tools/paces-path.mjs`'s table of cases checks only
      `src/fs/path.js`, which E3's prompt uses. Running the same table
      through the runtime keeps the two in step, as the settled decision
      "The kernel passes absolute paths" says.

## Open questions

When "what would Common Lisp do?" answers one, that is the answer: wdos, like
cog-lisp before it, exists to run what *ANSI Common Lisp* teaches. The dialect
stays cog-lisp's; Common Lisp settles how the environment behaves.

- **How much of `cd`/`dir` survives Lisp?** Settled by E3: none in the cog-lisp
  prompt. `ls` replaces `dir`, and `cd` is a procedure in `/bin/cd.lisp`. When
  `/etc/init.lisp` cannot load, the prompt still has `change-directory` and
  `directory-list`, so no kernel command is kept as a fallback. The Rust
  prompt's `cd` and `dir` went with it in E9.
- **One dialect.** Settled by E9: cog-lisp's is the only Lisp. `src/lisp/` and
  the Rust evaluator are gone.
- **What does a halted REPL mean?** Settled, as Common Lisp does: `exit` ends
  the Lisp, and in wdos the Lisp is the machine, so `(exit)` at the REPL halts
  it, as it does now, and the console goes quiet until reload. There is no
  kernel prompt to drop to; the Rust prompt went in E9.
- **How does the break loop wait for a line?** cog-lisp's break loop opens a
  prompt inside the computation that failed, so it has to read a line without
  returning. There are three ways to do that:
  1. The machine runs in a worker and blocks on `Atomics.wait` until the
     console hands over a line. It works in every browser, but it needs
     cross-origin isolation (COOP and COEP headers: GitHub Pages cannot send
     them, `public/sw.js` can add them, and Tauri can set them) and it reverses
     D1's "no worker". In return, OPFS's synchronous handles become usable and
     the line replay could go.
  2. JSPI suspends the compiled runtime's Wasm stack while a promise settles. It
     is in Chrome and Edge from 137, planned for Firefox 153 and in beta for
     Safari, but not in Node 24, and it suspends only Wasm frames, so E3's
     JavaScript evaluator cannot use it.
  3. Replay the line, as a pending file call does today. That is unsound once
     the line has changed the heap before it failed.

  Settled, as Common Lisp does: the debugger is a REPL nested inside the
  computation that failed, reading with a blocking read, with the stack still
  there for its restarts to unwind to. Replay is not that, and JSPI reaches
  only some browsers and only Wasm frames, so it is the first: the machine
  runs in a worker and blocks on `Atomics.wait`. That reverses D1's "no
  worker". A spike has proved cross-origin isolation through `public/sw.js`
  and Tauri (E7, "The machine in a worker"). The compiled REPL has the break
  loop (E7). E3's prompt prints the restarts and returns to `>`, as it did.
- **Does the prompt keep a step budget?** Settled, as Common Lisp does: no. A
  runaway loop runs until a person interrupts it. Ctrl+C at the console sets a
  flag in shared memory, the compiled code checks it at procedure entry and
  loop back-edges, and the interrupt enters the break loop with a `continue`
  restart, which resumes the loop, and `abort`, as SBCL's interactive
  interrupt does. That needs the worker (above), whose page stays responsive
  while the machine runs. E3's prompt, `?kernel=cog`, keeps its budget of 5
  seconds a datum on purpose: it is the oracle the compiled runtime is held
  to, it runs on the page's thread, and a budget is the only way to interrupt
  it there. The compiled REPL has none. `src/lisp/`'s went with it in E9.

- **Do keywords evaluate to themselves?** Settled, as Common Lisp does: yes.
  A symbol spelled with a leading colon, `:output-file`, is a constant whose
  value is itself, in the reference evaluator and the compiler alike, and
  `define` or `set!` of one is an error. cog-lisp had them as plain symbols,
  unbound when evaluated. They are still symbols: there is no keyword
  package, so `(symbol? :a)` is true and `(eq? :a ':a)` too.

- **Do cog-lisp's portable libraries close Track E?** Settled (2026-12-11):
  they are in. `format` and `json` load at boot in both evaluators, as
  cog-lisp's image has them; `pretty` loads with `require`. `core.lisp` loads
  at boot in the reference evaluator only: the compiler compiles every
  derived form itself, and the compiled runtime defines every procedure
  `core.lisp` does, so the compiled side keeps its own, held to the same
  behaviour by the suites.

## Out of scope for now

Sound, mouse and gamepad input beyond text input, and raw disk images. The VFS
and ABI v5 come first; the Lisp REPL and the Lisp-to-WASM compiler follow, and
the display layer, boot path, VFS and ABI stay covered by `npm run paces`.

`/bin/man`, a program as `ls` and `cat` are: `(man 'car)` printing what
`(documentation 'car)` answers, with its section from
`(documentation-category 'car)`. Neither Common Lisp nor R7RS nor cog-lisp
has a `man`; Common Lisp's nearest are `documentation`, `describe` and
`apropos`. The documentation it would print is in both evaluators since
E10. Noted 2026-12-11, to come back to.
