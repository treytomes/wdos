# TODO — the system behind the prompt

What is finished lives in [DONE.md](DONE.md): the display system, the font and its
atlas, the WASM machine, the console, the initial prompt, and the start of the
filesystem — path parsing, the mount table and the memory provider. This file is
what is still open, and the decisions that constrain how it gets built. (Desktop
shell tasks live in [TODO-TAURI.md](TODO-TAURI.md).)

**The direction changed on 2026-12-10.** The prompt's language becomes
[cog-lisp](https://github.com/treytomes/cog-lisp)'s — its types, its error system,
its macros — and the compiler that runs it is written in that Lisp, compiled to
WebAssembly with the GC, tail-call and exception-handling features, and compiled
by itself. [Track E](#track-e--cog-lisps-language-compiled-by-itself) is that
plan; the open items of D2 it replaces are marked there.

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
  callers. The cost is a second normalizer in Rust; a shared table of cases keeps
  the two in step.
- **A resize re-lays, it does not replay.** A grid change recomputes the kernel's
  columns, rows and prompt row and carries on; it never clears the console or
  re-runs a boot demo over a live session.
- **The compiled kernel becomes the only kernel.** `src/core/sanity.js` is the
  reference the parity pace compares against until `cd` and `dir` land on ABI v5.
  After that it is frozen as an ABI-conformance fixture and the Rust kernel is the
  program. The Lisp evaluator is prototyped in JS — the pattern the sanity kernel
  already proved — and ported to `no_std` Rust exactly once. *(Done in C3. Track
  E supersedes the rest: nothing more is ported to Rust, and the Rust evaluator
  is retired once the compiled runtime runs the prompt.)*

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

The prompt's Lisp becomes cog-lisp's, and the compiler that runs it is written in
that Lisp. cog-lisp itself runs on Pharo, so none of its runtime comes across;
what does is its definition (types, printed forms, error words), its portable
Lisp sources (`syntax-rules`, `test`, `format`, `pretty`, `json`, `cl`, most of
its reader), its suites, and its route to a compiler that compiles itself.

What the plan rests on, checked on 2026-12-10:

- **The engine features exist.** Node 24.15 (V8 13.6) instantiates modules that
  use WasmGC structs and `i31ref`, `return_call`, and both exception encodings
  (legacy `try`/`catch` and `try_table` with `exnref`); it has no JSPI. In
  browsers, WasmGC and tail calls are in Chrome 119/112, Firefox 120/121 and
  Safari 18.2, and `exnref` in Chrome 137, Firefox 131 and Safari 18.4.
- **Tauri is not settled.** WebView2 on Windows is Chromium, so it has all of
  them; macOS uses the system WebKit; which WebKitGTK release on Linux has
  WasmGC and tail calls is not yet known (E4). `public/probe.html` answers it
  when opened in each.
- **cog-lisp ports in parts.** By the count of Smalltalk sends in each file:
  `syntax-rules.lisp` (194 lines, 3), `format.lisp` (499, 1), `pretty.lisp`
  (61, 0), `format-source.lisp` (350, 0), `test.lisp` (173, 2), `cl.lisp`
  (423, 2), `json.lisp` (116, 6) and the reader (639, 20) port; the compiler
  core (`compiler.lisp`, `codegen.lisp`, `opal.lisp`) is built around Pharo's
  scopes and `CompiledMethod` and is a guide, not a source. About twenty of its
  suites in `tests/lisp/`, some 800 checks, make no Smalltalk call at all.
- **cog-lisp's surface is smaller than R7RS.** No `call/cc`, no bytevectors, no
  records, no promises; mutable strings (`string-set!`, `string-fill!`), hash
  tables, multiple values, parameters, `gensym`, `define-macro` beside
  `syntax-rules`, and SRFI 17 setters (`(set! (car x) v)`).

### E1. Vendor cog-lisp's portable sources and suites, and count

- [x] Copy cog-lisp's `test.lisp`, `cl.lisp` and `compiler/syntax-rules.lisp`
      into `lib/`, at the paths cog-lisp gives them, so a suite's
      `(load "../../lib/test.lisp")` works unchanged. Copy the suites that make
      no Smalltalk call, or only in a check or two, into `tests/cog/`. Every edit
      carries a `; wdos:` comment; [lib/README.md](lib/README.md) and
      [tests/cog/README.md](tests/cog/README.md) name the cog-lisp commit and
      list the edits, and [LICENSES/README.md](LICENSES/README.md) records them
      (cog-lisp is MIT, by the same owner).
- [x] Copy `core.lisp`, `format.lisp`, `pretty.lisp` and `json.lisp` as E2
      reaches them, and the suites that need them. In with six suites
      (`format`, its three `-lisp-expert` suites, `json` and `pretty`); the
      edits are in [lib/README.md](lib/README.md), `json-read` among them,
      which parses in Lisp instead of STON. `require` came with them: both
      evaluators load `(require 'name)` from the library folder once, and the
      compiler puts a library a whole program requires in place, as it does a
      literal `load`. `format.lisp` and `json.lisp` load at boot, as
      cog-lisp's image has them: `createCog` loads them, and the compiled
      runtime ends with `(require 'format)` and `(require 'json)`, which put
      them in place so their names are the runtime's. The six suites pass
      the same in both evaluators, every check but the three
      `documentation` ones. `core.lisp` loads at boot in the reference
      evaluator, first of the three (see E2's Evaluation). At the compiled
      prompt, `(require 'name)` reads the machine's `/lib`, which nothing
      seeds yet; E10's documentation plan seeds it.
- [x] `tools/cog-suites.mjs` runs each vendored suite through the reference
      evaluator, each in a worker with a 64 MB stack, and prints
      `suite passed/total`, or the reason when the suite stops. A suite's
      writes go to memory over the repository's files, so a run leaves the
      working tree as it was.
- [x] `tools/paces-cog.mjs` holds a floor for each suite, so a count can rise and
      never fall; `npm run paces` runs it after the Lisp paces.
- [x] Record the first counts here, so the gap is a number. On 2026-12-10,
      13 suites and **531 of 535 checks** pass. The first run passed 407 of 531,
      with two suites stopped before reporting. The four checks still failing
      all ask for cog-lisp's reference documentation (`documentation`,
      `documentation-category`), which the evaluator does not have yet.
      `phase-9.2-new-number-type` was left out because it builds its number
      type through interop.

### E2. A reference evaluator with cog-lisp's semantics

`src/cog/`: a JavaScript evaluator with no DOM, which paces drive directly, as
`src/lisp/` is driven. It has three uses: it is the oracle compiled code is
compared with, the host that runs the compiler before the compiler can run
itself, and the prompt's evaluator from E3 until E7.

- [x] **Values.** Mutable pairs and the empty list, interned symbols and
      `gensym`, mutable strings, characters, exact integers as `bigint`, floats
      as `number`, exact ratios, vectors, hash tables (`eq?`, `eqv?`, `equal?`,
      `string=?`), procedures, multiple values, parameters, the eof object and
      the unspecified value. The printer prints them as cog-lisp's `display` and
      `write` do: `1/3`, `+inf.0`, `#\a`, `#(1 2)`, `#<procedure f>`.
- [x] **The reader.** cog-lisp's syntax without `[...]` sends: `#t`/`#true`,
      `#\space`, `#x`/`#e`, `|odd symbol|`, `#| |#` and `#;` comments, vectors,
      dotted pairs, and string escapes.
- [x] **Evaluation.** cog-lisp's special forms (`begin`, `define`,
      `define-macro`, `define-syntax`, `if`, `lambda`, `let`, `let-syntax`,
      `letrec-syntax`, `quasiquote`, `quote`, `set!` with setters,
      `syntax-error`), documentation strings, internal definitions, and proper
      tail calls by a trampoline; the derived forms as `lib/core.lisp` defines
      them. `createCog` loads the macro expander and `core.lisp` at boot, as
      cog-lisp's image has them, so `cond`, `case`, `do`, `let-values`,
      `restart-case`, `parameterize`, `make-parameter`, `setter` and the rest
      are `core.lisp`'s, over the hooks `%restart-case`, `%dynamic-ref`,
      `%dynamic-bind`, `%procedure-name` and `%set-procedure-documentation!`.
      The derived forms written in JavaScript (`src/cog/interpreter.js`)
      stay as the seed that loads them, as cog-lisp's seed compiler's forms
      do: `syntax-rules.lisp` is written with `cond` and `let*`. Two parts are
      wdos's own, as `lib/README.md` says: `guard`, which tests its clauses
      where the condition was raised, and the list procedures, which follow
      SRFI 1 in full. The built-in libraries load with names of their own,
      as the compiled runtime's are, so a program that redefines `car` does
      not reach them. The compiler keeps its own derived forms and
      `runtime.lisp`'s procedures, which the same suites hold to the same
      behaviour.
- [x] **Hygienic macros.** `lib/compiler/syntax-rules.lisp` runs on the evaluator.
      Its two Smalltalk constructions, `LispSyntax` and `LispAlias`, become the
      evaluator's macro and alias values, and the `lc-*` calls it makes are the
      evaluator's own scope operations.
- [x] **Conditions and restarts**, as cog-lisp's
      `specs/10-phase-7.7-conditions-restarts.md` defines them: `error`,
      `raise`, `raise-continuable` and `with-exception-handler`, with handlers
      run before anything unwinds; `guard` tries its clause tests where the
      condition was raised and unwinds only to run the one that matched, so an
      unmatched condition carries on outward from where it started;
      `restart-case`, `invoke-restart`, `find-restart`, `compute-restarts`,
      `use-value`, `store-value` and `abort`; an unbound variable offering
      `use-value` and `store-value`; `dynamic-wind`; the error-object
      accessors and `condition-report`, with cog-lisp's words
      (`car: not a pair: 5`).
- [ ] **The rest the suites lean on.** `library` and `require`, `eval`, `load`,
      string ports and `with-output-to-string`, and file ports through the
      host's hooks are in place, and `format`, `json-read` and `json-write`
      from `lib/`, loaded at boot. Still to do: the reference documentation
      behind `documentation` and `documentation-category`.
- [x] Paces in `tools/paces-cog.mjs`: reader round trips, every printed form, a
      tail call a million deep in each shape (self, mutual, through `apply`),
      each example of cog-lisp's conditions spec, and the suite floors. The
      tail calls and the floors are in. **Done** with E10's "E2's remaining
      paces", in `tools/paces-cog-kernel.mjs`, where the transcripts are
      paced against cog-lisp's own output in both prompts.

### E3. The prompt speaks cog-lisp

- [x] A kernel image over `read_line` and `write_cells` that runs `src/cog/`,
      behind a boot choice so the Rust prompt stays reachable until E7.
      `src/cog/kernel.js` is the prompt, and the page boots it by default (it was `?kernel=cog` at first).
      It behaves as cog-lisp's REPL does: `> ` only when no datum is open, each
      datum run as soon as it is complete and inside an `abort` restart, values
      echoed in `write`'s form, failures as `error: …`. Files go through the
      ABI's file calls (`src/cog/system.js`), and a call that answers late stops
      the datum, which is run again on a later tick while its calls replay from
      a log. A datum has 5 seconds before it is interrupted, so a loop cannot
      hang the tab. `tools/paces-cog-kernel.mjs` types sessions into it,
      including a load from a store that answers late. The image controls are
      the compiled prompt's, so the page leaves them out for this one.
      **The page now boots this prompt by default** (on a tree seeded with the
      cog-lisp `/bin`), and `?kernel=rust` boots the compiled one on an
      unseeded tree. `save`, `restore`, `compile` and `run` are reachable only
      there until E7 and E8 bring them to cog-lisp.
- [x] `/bin` and `/etc/init.lisp` rewritten in cog-lisp: `ls`, `cat`, `cp`, `rm`,
      `mkdir`, `echo`, `cd` and `pwd` (`src/cog/programs.js`), each a documented
      procedure over the file builtins and `current-directory`,
      `change-directory`, `directory-list`, `directory?` and `make-directory`
      (`src/cog/system.js`). A failed call is a `file-error?` condition whose
      message names the call, the reason and the path. The old dialect's
      programs stay as `LEGACY_SEED`, for its paces only, until E9.
- [x] An unhandled error prints `error: …` and then `restarts:` with the
      restarts that were active where it was raised, innermost first, as
      cog-lisp's REPL does at a console. The break loop waits for the open
      question below; it came with the compiled REPL (E7).
- [x] A pace types a session into the prompt and compares each row with
      cog-lisp's own transcript of the same text, captured once and committed.
      The sessions live in `tests/cog/transcripts/`, and `tools/cog-transcripts.mjs`
      compares them (`--capture` takes cog-lisp's output again). Matching them
      changed the evaluator: `define` and `define-syntax` print nothing, output
      that a program leaves unfinished runs straight into the value or the
      prompt, a float is written plain only from 1.0e-4 to below 1.0e6,
      symbols are written without bars, `apply` takes exactly two arguments, a
      parameter prints as `#<procedure>`, ports print as
      `#<input-port>`/`#<output-port>`, and range errors read
      `bad range 2 to 10 for length 5`. Two differences are on purpose and are
      left out of the sessions: recursion a million deep, which overflows
      JavaScript's stack here, and `(exit)`, which halts the machine.

### E4. The runtime's shape, written down and probed

- [x] [docs/runtime.md](docs/runtime.md): the value representation, the one
      recursive type group every module shares, the calling convention, the
      global table, how a line's module links to the runtime, the condition
      protocol, stack depth, the staging of syscall bytes, and what an image
      holds. It replaces the table that was here. Two choices moved while it
      was written:
      - Calls to top-level procedures stay indirect, because a later line may
        redefine the name. Only a small set of primitives is inlined, behind a
        guard that checks the cell still holds the original.
      - Characters are interned through a table, so `eq?` is `ref.eq` except
        for two bignums.
- [x] `tools/paces-wasm.mjs` probes WasmGC, `i31ref`, `return_call_ref` and
      `exnref` in Node, along with the two things linking depends on: a GC type
      that two modules each declare is the same type (and a differing one fails
      to link), and a table of `eqref` that two modules share and grow. Each
      probe runs its module and checks the answer (`src/wasm/probe.js`). JSPI
      is recorded but not needed. Node 24.15 has every needed feature and no
      JSPI. Headless Edge 158 (WebView2's engine) has all of them and JSPI.
      Plain recursion stops at about 17,900 calls in both.
- [x] The page runs the same probe before it boots the compiled runtime, and
      prints `missingLine`'s sentence instead of failing to instantiate. This
      waits for E7, when there is a compiled runtime to boot. `public/probe.html`
      runs the probe on its own today. **Done** with E10's "The page probes
      before it boots".
- [ ] Run `probe.html` in Tauri on Linux (WebKitGTK) and macOS, and record the
      minimum versions in [TODO-TAURI.md](TODO-TAURI.md). Neither can be run
      from this Windows machine.

### E5. The compiler, written in Lisp

`lib/compiler/`, written in the language E2 and cog-lisp share, so either can run
it.

- [x] **The encoder.** A WASM binary writer in Lisp: sections, LEB128, recursive
      type groups, structs, arrays, and the GC, tail-call and exception
      instructions. Bytes collect in a vector of integers and leave in one host
      call, because cog-lisp has no bytevectors. `lib/compiler/wasm.lisp`
      builds bytes as a tree of integers and flattens it once. It uses no
      bitwise operations (neither dialect has them): LEB128 is
      `floor-quotient` and `modulo`, and a float's bits come from its exact
      value. `tests/compiler/wasm-encoder.lisp` passes 66 of 66 checks in
      cog-lisp and in the reference evaluator. `tools/paces-wasm.mjs` runs the
      suite and checks that the encoder writes every probe module in
      `src/wasm/probe.js` byte for byte. The suite found that the reference
      evaluator's `eqv?` called `0.0` and `-0.0` the same, which cog-lisp
      does not; that is fixed.
- [ ] **The front end.** The reader, from cog-lisp's `reader.lisp` without its
      Smalltalk; the expander, sharing `syntax-rules.lisp` with E2, plus
      `define-macro` and the derived forms; the analysis: free variables, boxes
      for variables captured and assigned, tail positions, and known calls.
      **In part:** `lib/compiler/compile.lisp` expands `quote`,
      `quasiquote`, `define`, `lambda`, `if`, `begin`, `set!` (with
      setters for `car`, `cdr`, `vector-ref` and `string-ref`), `let` (named
      too), `let*`, `letrec`, `letrec*`, `and`, `or`, `when`, `unless`,
      `cond` (with `=>`), `case`, `do`, `let-values`, `let*-values`,
      `parameterize`, `guard` and `restart-case`.
      - A body's definitions, anywhere in it, become its variables, as the
        reference evaluator's frame slots do.
      - Macros: `define-syntax`, `let-syntax` and `letrec-syntax` with
        `syntax-rules`, through the shared `syntax-rules.lisp`, hygienic.
        `define-macro` too (docs/runtime.md, "Macros").
      - A form that does not compile raises `LispCompileError` when it runs.
      - The analysis finds free variables, boxes, and tail positions.
      - `tests/compiler/programs/macros.lisp` has 19 programs.
      - Known calls are still to do. The compiler's own reading is its host's
        `read`; the runtime has its own `read` (below) for the compiled
        compiler of E6 to use.
- [ ] **Code and runtime.** Code in E4's representation. The runtime (bignum
      arithmetic, string widening, hash tables, the printer, `read`) is Lisp
      compiled with everything else, and the compiler inlines a small set of
      fast paths: fixnum arithmetic, `car` and `cdr` with their type checks.
      **In part:** every value is in docs/runtime.md's representation, and
      every call uses its calling convention: arity checked by the callee,
      `return_call_ref` in tail position, closures over an environment
      array.
      - `lib/compiler/runtime.lisp` gives the reference evaluator's
        procedures on pairs and lists, fixnums, strings (widened past
        byte characters, literals immutable), characters, symbols (interned),
        vectors and hash tables; `apply`; the condition protocol (below);
        output to the console or a string port; input from a string port,
        with `read` and `string->number`; and the printer, cycles included.
        All in cog-lisp's words.
      - `tools/cog-compile.mjs` compiles and runs a program.
      - `tools/paces-wasm.mjs` compares each program in
        `tests/compiler/programs/` with the reference evaluator: 120 match,
        and none are skipped.
      - cog-lisp runs the same compiler and writes the same bytes.

      Still to do: the documentation procedures; character classes past Latin-1, Greek and
      Cyrillic; and the inlined fast paths.
- [x] **The numeric tower,** cog-lisp's, as Common Lisp's: exact integers of
      any size, exact ratios, and floats, each printed and read as the
      reference evaluator prints and reads them. In the order E6 and the
      transcripts need them:
      - [x] **Exact integers of any size.** A result past the fixnum range is
            a bignum (the rec group's type for it), and one back inside the
            range is a fixnum again, so `eqv?` and `eq?` on small integers
            keep working. Arithmetic, comparison, `quotient`, `remainder`,
            `modulo`, the floor and truncate divisions, `expt`, `gcd`, `lcm`,
            `abs`, `number->string` with a radix, and reading. Done when the 2
            skipped bignum programs match and the self-compile probe (E6)
            gets past wasm.lisp's 64-bit constants.
            **Done:** a bignum is rec-group type 31, a sign and a vector of
            15-bit limbs; the arithmetic is Lisp in `runtime.lisp`, Knuth's
            algorithm D for division. `tests/compiler/programs/bignums.lisp`
            has 8 programs, all matching, and the 2 skipped programs in
            `core.lisp` run. The compiler compiles its own source, and the
            module validates.
      - [x] **Ratios.** `/` of exact integers, in lowest terms, with `numerator`
            and `denominator`. Done when `phase-9.2-numbers.lisp` and
            `phase-9.2-procedures.lisp` run compiled.
            **Done:** a ratio is rec-group type 32, a numerator and a
            denominator in lowest terms, the denominator above 1, so a whole
            one is an integer. Both suites run compiled and pass every check,
            81 and 69.
      - [x] **Floats.** Arithmetic, `exact` and `inexact`, `sqrt` past exact
            roots, and the printer's form (plain from 1.0e-4 to below 1.0e6).
            Done when the 6 number rows of the compiled transcripts match.
            **Done:** a float is type 12, its `f64` boxed. The arithmetic and
            rounding are WebAssembly's own instructions. The rest of `Math`
            (`exp`, `log`, the trigonometry and `expt`) is the host's, through
            ABI 16's `math` call (23), as the reference evaluator's is
            JavaScript's. Reading is correctly rounded, ties to even. The
            printer finds the shortest digits that read back, as JavaScript
            does, so they match the reference's. Every compiled transcript
            row matches. `tests/compiler/programs/floats-ratios.lisp` has 13
            programs, all matching, including 310 floats across the whole
            range, subnormals among them. Along the way, the reference's
            `ratioToFloat` became correctly rounded, as Pharo's is: dividing
            the two parts as floats rounded twice and lost tiny values.
- [x] **Conditions.** A handler stack in a global; `raise` calls the handlers
      where it stands; `guard` and `restart-case` are `try_table` blocks on a
      tag carrying the target and its payload; `dynamic-wind` catches
      everything with `catch_all_ref`, runs its after thunk and `throw_ref`s.
      Built as written down in docs/runtime.md's Conditions:
      - The protocol is Lisp in `runtime.lisp`, on four intrinsics:
        `%catch-unwind`, `%throw-unwind`, `%protect` and `%uncaught`.
      - It covers `raise`, `raise-continuable`, `with-exception-handler`,
        `guard` and the error objects, plus `restart-case` with
        `invoke-restart`, `find-restart`, `compute-restarts`, `use-value`,
        `store-value` and `abort`. Also `dynamic-wind` and `exit`.
      - Unbound variables offer `use-value` and `store-value`.
      - Arity, unbound and other errors carry their cog-lisp kinds.
      - String output ports came with it, as `condition-report` and the
        60-character cut in messages need them.
      - `tests/compiler/programs/conditions.lisp` has 26 programs, all
        matching the reference evaluator.
      - `handler-case`, `handler-bind` and `ignore-errors` are still to do.
- [x] **Stack depth.** The Wasm stack is the engine's. Measure how deep non-tail
      recursion goes, and have the host report a stack overflow trap as
      `error: stack overflow` and keep the session. Document the depth in
      `docs/runtime.md`. **Done** with E10's "Stack depth": the report and the
      kept session came in E7, the measurement on 2026-12-11.
- [ ] Paces: each vendored suite compiled and run, its output compared with the
      reference evaluator's.
      **In part:** `tools/paces-wasm.mjs` compiles each suite in `tests/cog/`
      and runs it.
      - A suite runs as it is, through `lib/test.lisp`, because the compiler
        handles a top-level `load` and a constant `eval` at compile time.
      - Each suite has a floor of passing checks, which a change may raise but
        not lower.
      - All 13 suites run, passing 476 of their 517 checks. The two number
        suites pass every check.
      - Lists, characters, strings and vectors now match the reference
        evaluator, checks and words, and literals are immutable
        (`tests/compiler/programs/library.lisp`).
      - Input string ports, `read`, `string->number` and hash tables match
        too (`tests/compiler/programs/reading.lisp`).
      - What fails most now: `eval` of what is not a constant (28 checks),
        a whole program's `eval` (E7); then the documentation procedures.
      Original plan, for the rest:
      reference evaluator's (the million-step loops in every tail shape are in
      `tests/compiler/programs/core.lisp` already), suite by suite as the compiler reaches it (the
      pattern of `tools/paces-lisp-compile.mjs`); a million-step loop in each
      tail shape (self, mutual, through `apply`, through a closure); and a
      loop that conses far past what the bump heap held, now collected.

### E6. The compiler compiles itself

What it waited on is done: exact integers of any size, reading files, and
`eval` that compiles with the compiler's own code (E7's compiler in the
session). lib/compiler/, compiled as a line of the runtime's own code and
linked into a session, already compiles `runtime.lisp` to the bytes the
reference evaluator does (a pace in `tools/paces-wasm.mjs` checks it). What
is left is the stages below, which compile lib/compiler/ itself.

- [x] Stage 1: the reference evaluator runs `lib/compiler/` on its own source and
      writes a module. Stage 2: stage 1 compiles the same source. Stage 3: stage
      2 does. Stages 2 and 3 must be identical, byte for byte.
      **Done:** stages 1, 2 and 3 are all identical: a runtime of 301436
      bytes and a compiler of 350756. Two fixes came first. The hosts decode
      a compiled program's output as a stream, because a flush can end inside
      a character's UTF-8 bytes. And `wasm.lisp` makes negative zero rather
      than reading `-0.0`, which the compiled reader cannot read yet.
- [x] Commit the seed at `assets/wasm/wdos-compiler.wasm`, as the kernel is
      committed. `npm run compiler` rebuilds it from the committed seed, and
      starts from the reference evaluator only with `--from-scratch`.
      **Done:** beside it is `assets/wasm/wdos-runtime.wasm`, the runtime it
      links against, as the seed needs a runtime to run in.
      `tools/build-compiler.mjs` writes both only when the rebuilt pair
      writes itself again; `--check` fails when the seed is stale.
- [x] A pace rebuilds the compiler from the seed and compares the result with the
      seed, so the fixpoint holds in CI.
      **Done:** `tools/paces-wasm.mjs`, "the compiler compiles itself": the
      reference evaluator writes the seed, and the seed writes itself.
- [x] Optional cross-check, outside CI: cog-lisp runs the same compiler source
      and writes the same bytes.
      **Done:** it does, for both modules.

### E7. The compiled runtime runs the prompt

Two things come first, because every line needs them: the runtime as a module
of its own that line modules link against, and a compiler in the page. The
first waits on nothing, and E6's compiled compiler links the same way, so it
is built first, with the reference evaluator running `lib/compiler/` in its
place until E6 gives the seed.

- [x] **Separate compilation.** The runtime compiles to a module of its own
      that exports the shared `globals` table of cells, the fixed constants
      (`#f`, `#t`, `()`, unspecified, unbound, eof), its memory and output
      position, the exception tags, and an `intern` procedure. A line compiles
      to a module that imports them: its cells come from the table by index,
      and its symbols are interned at its start, so they are `eq?` to the
      runtime's. The compiler keeps what a session has defined, macros
      included, from one line to the next. A pace runs a session of lines in
      which definitions, macros, conditions, restarts and output cross from
      line to line, and compares it with the reference evaluator.
      **Done:** `compile-runtime` and `compile-line`, linked by
      `startSession` in `tools/cog-compile.mjs` (docs/runtime.md, "As built
      so far"). `tests/compiler/sessions/basics.lisp` has 10 sessions, all
      matching the reference evaluator, and cog-lisp writes the same bytes.
- [x] **The REPL is Lisp, compiled.** A line is read, compiled into a module,
      linked through `link_module` and run inside the `abort` restart; its
      value is printed in the reference evaluator's form, and an error prints
      `error: …` and the restarts, as E3's prompt does. Until E6, the host
      runs the compiler for the runtime's `link_module`.
      **Done:** the runtime's `repl` export and `src/wasm/repl-kernel.js`
      (docs/runtime.md, "The compiled REPL"). The runtime handed the host the
      datum's text in syscall 2, while the host held the compiler; since the
      compiler is in the page (below), it compiles its own lines. A pace
      types the E3 transcripts into it: 64 of 71 rows match, and the other 7
      wait on the numeric tower and on files (65 since reading files, below).
      The page still runs E3's prompt, until the compiler is in the page.
- [x] **The compiler in the page.** E6's seed, linked against the runtime, so
      the runtime compiles its own lines. `eval` of any datum then compiles
      and links it (28 suite checks wait on this).
      **Done:** `?kernel=compiled` boots the committed runtime and links the
      committed compiler into its session, so every line and every `eval` is
      compiled in the page. It boots in under a second. Loads and reads of the
      machine's files work there, and so do macros, conditions with their
      restarts, and bignums. The `syntax-rules` expander is read when
      `compile.lisp` is expanded, so the compiled compiler reads no file when
      it starts. Syscall 2, the host compiling a line, is gone. The
      transcripts pace types into the seed, as the page boots it. The 28
      suite checks are a whole program's `eval`, the item below. E3's prompt
      stays the default for now (see "The page boots the compiled REPL by
      default", below).
      Before that, the compiler in the session. lib/compiler/ joins a
      session as a line of the runtime's own code (`compile-runtime-line`),
      and installs itself as the runtime's `eval`, which compiles a datum as
      a line and links it through `run_module` (17); the REPL compiles each
      datum the same way. Lines link to cells by name, so both compilers can
      link into one session. A pace types every session at such a REPL,
      `tests/compiler/eval/` among them, and all match the reference
      evaluator but two whose difference is the REPL's (its abort restart,
      and a value it prints). Along the way: `gensym`; UTF-8 when reading
      files; and hashing kept below 2^24, which a fixnum past 2^26 broke.
- [x] **A whole program's `eval`.** A program compiled whole has no compiler
      in it, so its `eval` of anything but a constant fails. The vendored
      suites are compiled whole, and 28 of their checks wait on this. Link
      the compiler in, as the page does, or run them as sessions.
      **Done**, as Common Lisp does it: compiled code is loaded into an image
      that has its compiler. Each suite is compiled as a file, a line of a
      session, and linked into a session with the seed's compiler in it, as
      the prompt's `compile` and `run` will link one. All 28 pass, so the
      suites pass 504 of 517 compiled (`phase-4-runtime` and
      `phase-7.8-native-data` every check). Typing `(load "…")` at that
      session's REPL instead gives the same counts. A whole program still
      has no compiler, and docs/runtime.md says so. The 13 left are the
      documentation procedures, Common Lisp's `handler-case`,
      `handler-bind` and `ignore-errors`, `%global-macro?`, `=>` as a
      value, `current-load-path`, and a temporary file's path.
- [x] **The machine in a worker,** as the open question on the break loop
      settles: cross-origin isolation from `public/sw.js` and Tauri, the
      console handing lines over a `SharedArrayBuffer`, the syscalls blocking
      on `Atomics.wait` instead of answering `-1`, so the line replay and the
      pending convention can go.
      **In part:** the spike is done. `public/sw.js` adds COOP and COEP to
      everything it serves. A page it controls is cross-origin isolated
      from its second load, the first being served before the worker takes
      over. In headless Edge, a worker blocked in `Atomics.wait` until the
      page woke it. The desktop app sends the headers itself
      (`app.security.headers`) and is isolated from its first load, checked
      in the debug build over WebView2's remote debugging.
      `tools/paces-pwa.mjs` holds both configurations.
      **Done** for the compiled REPL (docs/runtime.md, "The machine in a
      worker"). On an isolated page the runtime runs in a worker
      (`src/wasm/repl-worker.js`). Each call only the page can make is
      posted, and the worker blocks on `Atomics.wait` until the page
      answers. A late file call is retried on the page's side until it has
      an answer, so nothing is replayed. In headless Edge, the isolated
      page writes, reads, lists and deletes files in `/home`, the browser's
      store. A first, unisolated visit reloads once to be isolated (below).
      Paces run the worker under Node on a store that answers every call
      late.
      E3's prompt and the Rust prompt keep the line replay until they are
      retired.
- [x] **Interrupts and traps,** as docs/runtime.md's Conditions says: Ctrl+C
      enters the break loop with `continue` and `abort`, as Common Lisp's
      interactive interrupt does, and a trap resets the runtime and keeps the
      session.
      **Done**, but for the break loop itself (below):
      - **Polling.** Every procedure entry counts down a fuel global, and
        every 100,000 entries asks the host, in ABI 17's `interrupted`
        (24), whether Ctrl+C was pressed. The Rust kernel is rebuilt for
        ABI 17.
      - **Ctrl+C.** On the page, Ctrl+C sets a flag the worker reads.
        `%interrupt` enters the top level where the computation stands,
        with a `continue` restart, and reports `error: interrupted`, as
        cog-lisp does. No handler sees it, and after thunks run. Until the
        break loop, the top level returns to the prompt, so `continue` is
        offered but not yet chosen.
      - **Traps.** The worker reports a trap through the runtime's new
        `reset` export: `error: stack overflow`, or the engine's words.
        Parameters, handlers, restarts and the output port are put back,
        and the session goes on.
      Paces in `tools/paces-cog-kernel.mjs` interrupt a loop inside a
      `guard`, `parameterize` and `dynamic-wind`, and overflow the stack
      inside a `parameterize` and `with-output-to-string`. Both also ran in
      headless Edge.
- [x] `/etc/init.lisp` and `/bin` are compiled at boot.
      **Done:** the compiled REPL loads `/etc/init.lisp` before its first
      prompt, as E3's prompt does: the kernel hands the runtime the path in
      its start call (`init`, as `createCogKernel` has it). The boot script
      loads `/bin`, and every program there runs compiled, which took
      writing files and E3's directory procedures (below). A pace boots both
      prompts on a seeded machine and types a session that uses every program
      and the new primitives, with their errors. Both print the same.
- [x] **The page boots the compiled REPL by default,** and E3's prompt goes
      behind a `?kernel=cog` query, as the Rust prompt went behind
      `?kernel=rust`. Floats and ratios are in, every compiled transcript
      row matches, and on an isolated page the machine runs in a worker, so
      `/home` reads as any other file (above). What is left is the first
      visit. The page is isolated only once `sw.js` controls it, from the
      second load on. On the first, the compiled prompt runs on the page's
      thread, where a `/home` read fails. Either boot E3's prompt on an
      unisolated page, or reload once when the worker takes control.
      **Done**, by reloading, so there is one path: `app.js` boots the
      compiled REPL unless `?kernel=cog` or `?kernel=rust` asks otherwise.
      A first visit waits for the service worker to take control and
      reloads once per tab, then runs the machine in a worker. In headless
      Edge, a fresh profile's first visit reloads, boots isolated in about a
      second, and writes and reads `/home`. A page that cannot be isolated
      (`file://`, plain http) says so in place of the console: the
      page-thread kernel, `src/wasm/repl-kernel.js`, is gone, and the
      transcripts are typed into the worker.
- [x] **Reading files,** which E6 needs. A file is opened and read whole
      through the linear-memory staging area into a string input port, so
      `read`, `read-char` and `read-line` work on it as on any port:
      `open-input-file`, `call-with-input-file`, `with-input-from-file`,
      `file-exists?`, and `load` when it runs, not only at compile time.
      Errors in the reference evaluator's words (`file not found: …`). In the
      page a pending read is an error that says so, until the machine is in
      a worker. Done when the compiled transcripts' errors:8 row matches and
      the self-compile probe (E6) gets past `syntax-rules.lisp`.
      **Done:** the runtime's files section, over the machine's `open`,
      `read` and `close` (8, 10, 9). The REPL kernel forwards them through
      E3's file arena, and `tools/cog-compile.mjs` serves them from disk. A
      relative path is relative to the folder of the file being loaded; a
      whole program starts in its own folder, and a `load` the compiler puts
      in place moves into the file's. At the prompt `load` reads the
      machine's file and links each form through the REPL; outside the REPL
      a `load` that runs only reads, until `eval` is compiled.
      `tests/compiler/programs/files.lisp` has 7 programs, all matching, and
      a pace loads a file at the compiled REPL as at E3's prompt. 65 of 71
      transcript rows now match, the rest waiting on ratios and floats.
- [x] **Writing files and devices** over the same syscalls: output ports to
      files, and the rest of the file primitives.
      **Done:** `open-output-file`, `call-with-output-file`,
      `with-output-to-file`, `close-port` and `close-output-port` write a file
      whole when the port closes, as the reference evaluator does, as UTF-8.
      Also `delete-file`, and E3's `current-directory`, `change-directory`,
      `directory-list`, `directory?` and `make-directory`, over `write_file`,
      `scan`, `unlink` and `mkdir` (11, 13, 14, 15). The runtime keeps the
      current directory. A device is a file to these calls, so writing
      `/dev/console` is writing a file.
- [x] The break loop, as Common Lisp's debugger: a REPL nested in the failed
      computation, at a level shown in its prompt, offering the restarts by
      number and name; `abort` returns to the level above. It takes over
      `%repl-failed` in `lib/compiler/runtime.lisp`, where an unhandled
      error arrives, and `%break`, where Ctrl+C does, so an interrupt's
      `continue` resumes the loop.
      **Done** (docs/runtime.md, "Conditions"):
      - **Where it opens.** An unhandled error, or Ctrl+C, opens a REPL
        where the computation stands, at the prompt `1> `. It lists the
        restarts numbered, `restarts: [0] use-value [1] store-value
        [2] abort`, and reads its lines through `read_line`, which blocks
        in the worker.
      - **Choosing.** A number or a name chooses a restart. `use-value` and
        `store-value` ask for the value, as Common Lisp's interactive
        restarts do. Anything else runs as a form.
      - **Levels.** Each form runs inside an abort back to its level's
        reader. The standard's `abort` invokes the most recently established
        one, and its ABORT restart returns to the innermost command level.
        So `(abort)` in a form at a break ends that form. An error there
        opens the next level, which lists the abort back to each level above
        it, innermost first, so the listed `abort` climbs one level.
        cog-lisp's `(abort)` goes to the top. Where the two differ, the
        standard decides, and the owner settled that on 2026-12-11.
      - **Not interactive.** Where the console gives no lines (the
        transcripts, now typed into a worker that is not interactive, and
        the Node hosts) the old report-and-return stays, so the transcripts
        still match cog-lisp's piped output.
      - **`apply` takes two arguments,** as cog-lisp's does: it has no
        spread form. The break first called `(apply f a rest)`, which
        raised outside any handler and escaped the runtime.
      Paces nest levels, choose restarts by number and by name, give
      `store-value` a value, and break into a running loop, resume it and
      abort it. The same session ran in headless Edge.
- [x] `compile` writes a module the runtime links, and `run` links and runs it.
      Done as the standard has it, under its names: `compile-file` turns
      `x.lisp` into `x.wasm`, and `load` links and runs a file that holds a
      module, telling it from source by WebAssembly's magic
      (docs/runtime.md, "compile-file, and load of compiled code"). The
      module is the file's forms compiled as one line of the session, so it
      loads into any session of the same runtime. A pace compiles a file
      with a macro and a `load` in it, loads the module there and in a new
      session, and opens the break on a missing file.
- [x] The E3 transcripts produce the same rows. Every session in
      `tests/cog/transcripts/` typed into the compiled REPL prints what
      cog-lisp printed, and a pace holds it there ("cog kernel / compiled
      transcripts"). The Rust prompt is not retired yet: `?kernel=rust` is
      still the only way to `save` and `restore` an image in the page, so it
      stays reachable until E8 brings images to the compiled REPL, and leaves
      with its code in E9 (owner, 2026-12-11). `compile` and `run` are
      `compile-file` and `load` now (above).

### E8. Images of a collected heap

- [x] The heap is no longer in linear memory, so an image becomes a
      serialization: every value reachable from the global table, written as a
      graph that keeps shared structure and cycles, plus the bytes of every
      module a procedure lives in, in load order. A procedure is its module, its
      function index and what it captured. Done (docs/runtime.md, "Images"):
      - **Every module keeps its codes,** an array of its procedures'
        functions, and a stamp, and a procedure keeps its module's codes and
        its index there. The runtime keeps every module linked, in order,
        with the bytes `eval` and `load` linked.
      - **The host numbers objects** for the graph, through a new import,
        `identity`, as an address-based `eq` table would: WebAssembly gives no
        address to read.
      - **What boot made is written by name,** so a restored `eq?` is the
        session's own, as `make-hash-table` needs.
      - **Restore is in place,** as `reset` is: the session it is typed into
        starts over, then takes the image's modules, linked again without
        running, and its values. Every value is read first, so a refused
        image leaves the session as it was.
- [x] `save`, `restore` and the page's buttons keep their words, and the image
      checks keep refusing a cut, padded or foreign file. Scripts and written
      files travel as they do now (ABI 9's `image_files`).
      - [x] `(save path)` and `(restore path)` say `saved …: N bytes`,
            `session started over` and `restored …: N bytes`, and refuse a
            cut, padded or foreign file, the Rust prompt's included.
      - [x] The files the session wrote travel with the image, in the Rust
            prompt's section, across the worker's staging room in pieces. No
            scripts travel: the image carries the modules they compiled to.
      - [x] The page's buttons type `(save "/home/session.img")` and
            `(restore "…")` at an empty prompt, so the console shows the Lisp
            that ran. Checked in headless Edge: save, reload the page,
            restore from the list, and a closure's count goes on.
- [x] A pace saves a session holding procedures, closures and a hash table,
      restores it into a fresh machine, and calls them. It also carries shared
      structure, a parameter, a macro, a bignum and a ratio, and checks that
      a saved `eq?` is the session's.

### E9. Retire what E replaced

- [x] `?kernel=rust` leaves the page, once E8's images are in the compiled
      REPL, and with it the page's code that loads the Rust prompt. The
      buttons only type Lisp now, and the shell no longer precaches
      `wdos-kernel.wasm`, `src/os/wasm.js`, `src/os/image.js` or the parts
      of `src/lisp/` only the Rust prompt reached. `src/os/host.js` still
      reaches `src/lisp/compile.js` for its `_compile` call, until the third
      item.
- [x] `kernel/src/eval.rs`, `reader.rs` and `library.rs`, and the parity paces
      that drive them. The Rust shell's other words move to the Lisp REPL or
      go. They had moved already: `cd`, `ls` and `cat` are in `/bin`, and
      `sanity` is the JavaScript sanity kernel's. With its Lisp gone, nothing
      boots the Rust kernel, so all of `kernel/` went, with
      `assets/wasm/wdos-kernel.wasm`, `npm run wasm`, the loader
      `src/os/wasm.js`, its images `src/os/image.js`, `Memory.adopt`,
      `tools/paces-lisp.mjs` and the `os wasm` paces. The store line's check
      stays, as `os home`; the ones about the Rust prompt's line log have
      nothing left to check.
- [x] `src/lisp/` and `src/lisp/compile.js` become frozen fixtures, with the
      compiler's stale arithmetic note corrected, and leave with their paces
      once nothing compares against them. With the Rust kernel gone nothing
      did, so they skipped being fixtures and left at once, with
      `tools/paces-lisp-compile.mjs`. So did the host's half of the Rust
      prompt's compiled programs: `compile` (16), `write_value` (20), `pow`
      (21) and `format_value` (22), whose numbers stay unused, and the host's
      own `run_module`; compiled cog-lisp's worker answers `run_module` and
      `math` itself. The note went with the file it was in.
- [x] [README.md](README.md), [AGENTS.md](AGENTS.md), [docs/os.md](docs/os.md)
      and [docs/core.md](docs/core.md) describe one Lisp. So do
      [docs/fs.md](docs/fs.md), whose "Who polls" is now the worker's wait and
      the reference prompt's replay, and [docs/runtime.md](docs/runtime.md).
      The seed's own pace, which lived in `paces-lisp.mjs`, moved to
      `paces-cog-kernel.mjs`.

### E10. What closes Track E

Reviewed on 2026-12-11. Track E is done when the compiled runtime passes every
suite check the reference evaluator passes, its limits are measured, the page
refuses an engine it cannot run on in words, and the record says what is true.
Live testing of the display API (Track F) waits on this.

- [x] **The compiled suites match the reference evaluator.** Both pass
      751 of 751 checks, every check run in each (697 of 713 compiled when E10
      began, 18 hidden), and every compiled floor is the reference's total.
      `HIDDEN`, in tools/paces-wasm.mjs, which named each suite's checks a
      known gap hid, is empty.
      - [x] `handler-case`, `handler-bind` and `ignore-errors` were unbound
            in a compiled test's body (4 checks in `phase-7.7-conditions`).
            `define-test` wraps a body in `(eval '(let () body ...))`, so it
            compiles when the test runs, after an earlier test loaded
            `lib/cl.lisp`. The compiler compiled an `eval` of a constant where
            it stood, before that load. It now does so only in a whole
            program, which has no compiler when it runs; a line of a session
            calls `eval`, which compiles when it runs, as the standard's does.
            And `paces-wasm` loads each suite at the compiled REPL,
            `(load "tests/cog/x.lisp")`, as a person would, instead of
            compiling it whole outside the session: the session's compiler
            knows the suite's definitions only when it compiles them itself.
      - [x] `%global-macro?` and `case` with `=>` (`phase-9.3-derived-forms`
            AC-3: 2 checks, hiding 14). The runtime asks the session's
            compiler, which answers #t for its macros and for the derived
            forms it compiles itself, as Common Lisp's `macro-function` does
            for `cond` and not for `if`; the reference's hook no longer
            answers #t for every special form. The compiler's `case` calls a
            clause's `=>` procedure with the key.
      - [x] `current-load-path` and `command-line` (`test-groundwork`: 2
            checks, hiding 4). The runtime keeps the path of each file being
            loaded beside its folder; `command-line` answers `("cog-lisp")`,
            as the reference prompt names itself. The suite's temporary file
            needed a host that writes: `tools/cog-compile.mjs`'s session keeps
            what a module writes in memory, over the repository's files, as
            `tools/cog-suites.mjs` does for the reference.
      - [x] **Documentation,** as cog-lisp's
            `specs/16-phase-10-documentation-and-editor.md` (10.1) has it:
            `(documentation 'name)`, `(procedure-documentation f)` and
            `(documentation-category 'name)`, and every public built-in
            documented. Missing: `procedure-documentation` compiled
            (`phase-9.4-generalized-set`, 1 check), and `documentation` and
            `documentation-category` in both (7 checks in each: `format`,
            `format-lisp-expert`, `json`, `lists-r7rs-srfi1`,
            `lists-srfi1-more`, `parameterize`, `strings-prefix`). Planned
            2026-12-11:
            - [x] **The data.** `tools/vendor-docs.mjs` reads cog-lisp's
                  `docs/builtins.md`, which its image generates from the
                  documentation `documentation` answers, into
                  `lib/documentation.lisp`: per name its category, kind, call
                  form and description, only for names wdos binds. **Done:**
                  318 of cog-lisp's 380, from commit `f919499`, recorded in the
                  file's header with the sections and names left out. The
                  Smalltalk interop section is left out whole, though wdos
                  binds `list->array`: there it answers a vector, so its entry
                  is wdos's own. `documentation` and `documentation-category`
                  are left out until they are bound; a re-run then takes them.
                  A run rewrites only the part above wdos's own entries.
                  Every form reads in the reference evaluator.
            - [x] **wdos's own entries,** in a marked section of the same
                  file: the directory procedures, `compile-file`, `save`,
                  `restore`, `require`, `current-load-path`, `boolean=?`,
                  `list->array` and
                  the rest of wdos's public names. Library internals
                  (`format-*`, `sr-*`, `lc-*`) stay undocumented and private,
                  as in cog-lisp. **Done:** 13 entries, under three sections
                  of wdos's own (Directories, Compiled code, Images) and four
                  of cog-lisp's. Ten are names cog-lisp lacks: the five
                  directory procedures, `compile-file`,
                  `compile-file-pathname`, `save`, `restore` and `boolean=?`.
                  Three replace cog-lisp's where wdos's differ: `list->array`
                  (a vector), `require` (no options, prefixes or namespaces;
                  answers nothing) and `load` (it also runs compiled modules).
                  `current-load-path` and `command-line` keep cog-lisp's text,
                  which is true here. Found on the way, for the completeness
                  pace: `boolean=?` was bound only in the reference evaluator
                  (the compiled runtime has it now), and `save`, `restore`,
                  `compile-file` and `compile-file-pathname` only in the
                  compiled one.
            - [x] **Categories:** cog-lisp's, in its order, without Smalltalk
                  interop, Language server and Network, plus sections of
                  wdos's own for its own surface (such as Directories and
                  Images). `documentation-categories` (`lib/core.lisp`)
                  answers that list, as a marked edit. **Done:** the file
                  holds them, in two `(categories ...)` forms: cog-lisp's 16
                  kept, then Directories, Compiled code and Images.
                  `documentation-categories` answers those 19 in both
                  evaluators: a marked edit in `lib/core.lisp`, and the same
                  list in the compiled runtime, which does not load core.lisp.
                  A pace holds both to the file. "The compiler and reader"
                  joins the file and the list when `documentation` is bound
                  and `tools/vendor-docs.mjs` runs again.
            - [x] **The reference evaluator** reads the file at boot: a
                  JavaScript built-in, a special form and a macro get their
                  documentation from it, and a macro keeps its
                  `define-syntax` string. `documentation` takes Common Lisp's
                  optional second argument too, `(documentation 'car
                  'function)`. **Done:** it reads the file after the
                  libraries and after the host's own built-ins (the
                  kernel's directory procedures, through `createCog`'s new
                  `extend`). A procedure and a macro hold their text and
                  section, as `procedure-documentation` reads; a special
                  form's and a variable's are kept beside them, a variable's
                  only while it holds its built-in value. A macro keeps its
                  `define-syntax` string, and a `define-macro` one before
                  its body. `documentation` looks a name up as a form's head
                  is understood, special form, then macro, then value, so a
                  redefined `car` answers its own documentation or `#f`; its
                  doc-type is `function`, `variable` or `t`, and Common
                  Lisp's others answer `#f`. With `documentation` bound, the
                  vendored data gained "The compiler and reader" (both
                  names), and `documentation-categories` with it. The
                  reference passes 751 of 751, its floors raised to match;
                  `lib/documentation.lisp` is in `COG_LIBRARY` and the
                  service worker's precache.
            - [x] **Compiled procedures:** the compiler keeps each
                  `lambda`'s documentation string in a table of its module,
                  beside the module's codes; a procedure already holds its
                  module's codes and its index there. No change to the
                  procedure struct or the image format: a restore relinks
                  the modules, and their tables with them. **Done:** a
                  string before at least one more form of a `lambda`'s body
                  is its documentation, carried in the `%lambda` core form.
                  A module hands `%module-linked` its docs, (index .
                  string), beside its codes and stamp: a line makes them in
                  its run, and the runtime and a whole program in a global
                  filled in last, as their codes are. `procedure-documentation`
                  is bound compiled, and `getter-with-setter`'s copy takes
                  its getter's (a list the runtime keeps), which passes
                  `phase-9.4-generalized-set`'s last check: 724 of 731.
                  docs/runtime.md, "A procedure", says so. A built-in the
                  runtime defines without a string, such as `car`, answers
                  `#f` until the next box.
            - [x] **Compiled built-ins and macros:** `documentation` asks the
                  session's compiler about a macro, as `%global-macro?` does,
                  and reads a built-in's from `/lib/documentation.lisp` on
                  the machine the first time it is asked. The machine's tree
                  is seeded with `/lib`, as with `/bin`, from wdos's `lib/`,
                  which also makes `(require 'pretty)` work at the compiled
                  prompt. **Done:** the compiler installs
                  `%install-syntax-query!`, which says what a name means as
                  a form's head: a special or derived form, a session macro
                  with its documentation, or neither. A compiled macro keeps
                  a `define-syntax` or `define-macro` string as a fourth
                  element; one from an older image has three, and none.
                  `documentation` and `documentation-category` look a name up
                  as the reference evaluator does, and a name still bound to
                  the runtime's own value is a built-in, answering the data
                  file's text, as does `procedure-documentation`; a
                  redefined `car` answers its own, or `#f`. The page fetches
                  `lib/` before it builds the machine and seeds `/lib` with
                  it, folders first (`seedRoot` makes each file's folders);
                  the root is a memory tree, so each boot writes the page's
                  `lib/` again and an update reaches it. Both evaluators pass
                  751 of 751.
            - [x] **Paces:** every public name in either evaluator has an
                  entry, and every entry names something bound, so the table
                  cannot drift; `documentation` answers the same text in
                  both evaluators; the suites pass 751 of 751 in both, and
                  `HIDDEN` in tools/paces-wasm.mjs is empty. **Done:**
                  tools/paces-wasm.mjs, "compiler / documentation", four
                  checks. Public is cog-lisp's sense: not a `%` name, not
                  the expander's or compiler's own (`sr-`, `lc-`, `wasm-`,
                  and lib/compiler/'s definitions, which a compiled session
                  links), and not a built-in library's helper (a `format` or
                  `json` definition cog-lisp's reference has no section for).
                  `documentation` and `documentation-category` answer the
                  same for all 331 documented names in both. The names one evaluator
                  binds are recorded, with why, and the pace fails on any
                  other: compiled only `save`, `restore`, `compile-file` and
                  `compile-file-pathname`, as the reference evaluator has no
                  images; `macroexpand` and `macroexpand-1` were reference
                  only, until the item below. Closing the rest on the way, the
                  compiled runtime gained `boolean=?` and `write-shared`
                  (`write`, as the reference's is). Each check was seen to
                  fail with the `car` entry renamed.
      - [x] **`macroexpand` and `macroexpand-1` compiled.** The reference
            evaluator binds them and the compiled runtime does not. A
            derived form there is the compiler's special form, not a macro,
            so `(macroexpand-1 '(when a b))` has no expansion to give as
            the reference's core.lisp macro does: settle what it answers
            (Common Lisp's `macroexpand-1` leaves a special form as it is)
            before binding them, then drop them from the pace's
            `ONE_SIDED`. **Done:** they answer what the reference does.
            The compiler installs `%install-macroexpander!`: a session's
            macro expands with its own definition, and a derived form with
            `lib/core.lisp`'s, which it reads from the machine's `/lib` the
            first time one is wanted and expands through the same
            syntax-rules expander, since the compiled `%global-macro?`
            already calls those forms macros. A special form such as `if`,
            a call and an atom are left as they are, as Common Lisp's
            `macroexpand-1` leaves a special form. Without a compiler in the
            session nothing expands, as nothing evals.
            `tests/compiler/eval/macroexpand.lisp` holds both evaluators to
            the same answers, and `ONE_SIDED` has only the image names.
      - [x] The pace compares each suite's compiled total with the
            reference's, not only its passes, so a hidden group fails the
            pace instead of lowering the count. Floors are at the reference's
            counts but for the documentation checks.
- [x] **Stack depth,** E5's open item: measure how deep a compiled
      procedure with real frames recurses in Node and Edge, and record it in
      docs/runtime.md's "Stack depth", which still says E5 will. The overflow
      itself is reported and the session kept (E7). **Done:**
      `node tools/stack-depth.mjs --browser` runs the compiled REPL's own
      worker in Node and in headless Edge (served with the isolation headers,
      read through the DevTools protocol, past the managed profile's sign-in
      page). In the page's worker, Edge 158, a one-argument non-tail
      recursion goes 1,844 deep and one with three locals live 1,334; in a
      Node worker 14,643 and 10,592. Edge's worker has about half its main
      thread's stack (9,054 minimal Wasm calls against 17,919), and a
      compiled frame is about five minimal ones. The built-ins loop along a
      list's cdr, so only nesting along the car recurses: `write` printed a
      list nested 1,000 deep in the page and 20,000 in Node. docs/runtime.md
      has the table. A pace holds Node's worker to about four fifths of its
      figures. **Decided:** 1,800 is low for a person's recursion over a
      list, so frames spill to the heap when deep, as cog-lisp's live there:
      E11.
- [x] **The page probes before it boots,** E4's open item, unblocked since E7:
      run `src/wasm/probe.js` before instantiating the runtime, and print
      `missingLine`'s sentence in place of the console on an engine without
      WasmGC, tail calls or `exnref`. **Done:** `refuseMissingFeatures` in
      `public/app.js` runs first, before the page reloads to be isolated, so
      an engine that cannot run the runtime is not reloaded for nothing. Its
      sentence names what is missing, the browsers that have it (Chrome or
      Edge 137, Firefox 131, Safari 18.4) and `?kernel=cog`, which needs none
      of it; docs/runtime.md planned a silent fall back to that prompt
      instead, and now says this. The shell precaches the probe. In headless
      Edge the page boots as before, and with `WebAssembly.validate` made to
      refuse `try_table` it shows `it lacks exnref (does not validate)` in
      the console's place. `tools/paces-pwa.mjs` checks the order and the
      words.
- [x] **E2's remaining paces:** reader round trips, every printed form, and
      each example in cog-lisp's conditions spec. **Done,** with cog-lisp as
      the oracle and both of wdos's evaluators held to it
      (tests/cog/README.md):
      - Transcript `round-trips`: the reader spec's AC-22 and AC-23, 56
        data of every kind written and read back `equal?`, floats `eqv?`.
      - Transcript `printed-forms`, beside `printing`: `display` and
        `write`, escapes, characters, the unspecified value, end of file,
        ports, a condition's report, restarts, multiple values,
        procedures, hash tables and cycles.
      - The conditions spec's four examples, vendored in
        `tests/cog/examples/` with their Smalltalk sends replaced, loaded
        at each prompt as a person runs a file, on a machine holding the
        page's `lib/` (`typeLines`' new `lib` option), and printing what
        cog-lisp's runner printed.

      Both printers differed from cog-lisp's on control characters, and now
      write as it does: `#\x7` and `#\x7f` by code, where they used R7RS's
      names (`#\alarm`, `#\delete`, and `backspace` and `escape`), and a
      NUL in a string as `\0`, not `\x0;`. cog-lisp names only `null`,
      `tab`, `newline`, `return` and `space`. Both readers still take the
      R7RS names.
- [ ] **The record says what is true.**
      - [ ] Stale text in this file: E3's first item still says the page boots
            E3's prompt by default with `?kernel=rust` beside it; E7 says the
            Rust kernel is rebuilt for ABI 17 and that two prompts keep the
            line replay "until they are retired"; the open question on the step
            budget says the budgets of `src/lisp/` stay. Two settled decisions
            are stale too: "The compiled kernel becomes the only kernel" names
            the Rust kernel as the program, and "The kernel passes absolute
            paths" names a second normalizer in Rust.
      - [ ] [DONE.md](DONE.md): "The Lisp port begins" and "Lisp, compiled to
            WASM" describe the retired dialect and its compiler as current.
            Mark them as history, and move Track E's finished items there,
            leaving this file what is open.
      - [ ] Say on purpose that `?kernel=cog` keeps its 5-second budget per
            datum: it is the oracle, on the page's thread, and cannot be
            interrupted any other way. The compiled REPL has no budget, as
            settled.
      - [ ] **No open box is left before E10.** Each E4 and E5 item still
            open either closes with the E10 work above or moves out, so Track
            E reads as done when it is:
            - E4's Tauri item is ticked, pointing to
              [TODO-TAURI.md](TODO-TAURI.md) section 5, which holds the macOS
              and Linux probes. They cannot be run from this Windows machine.
            - E5's "The front end" and "Code and runtime" are split into what
              is done, ticked, and what is left, which moves out (below).
            - E5's "Stack depth", its suite paces, and the `handler-case`
              line under Conditions are ticked when the E10 items that
              finish them are, and say so.
            - E5's stale totals (476 of 517) give the current ones.
            - What moves out goes to a new section, "Deferred from Track E",
              after Track F: the compiler's speed (known calls; inlined
              fixnum arithmetic and `car`/`cdr` behind their guards), and
              character classes past Latin-1, Greek and Cyrillic. Both are
              correct today, only slower or narrower than they could be.
- **To decide:** whether vendoring any portable suite not yet vendored
  closes E or opens the next phase. `core.lisp`, `format`, `json` and
  `pretty` are in (E1, E2).

### E11. Frames on the heap

Decided on 2026-12-11. A compiled non-tail recursion goes about 1,840 deep in
the page's worker (E10's "Stack depth"); cog-lisp's contexts live on Pharo's
heap and go a million deep. wdos takes Pharo's model, **spill when deep**:
calls run on the Wasm stack as they do now, and past a depth mark the stack is
unwound into frames on the heap and the computation resumes from them on an
empty stack. Every non-tail call site is resumable, the runtime's included, and
the normal path pays as little as the engine allows. The method is Asyncify's,
done in `%gen` instead of on finished bytes: a flag the stack unwinds by, and
guards that rewind it. The prototype also measured unwinding by exception, as
in "Continuations from Generalized Stack Inspection" (Pettyjohn et al., ICFP
2005), where each frame catches and rethrows: it spilled ten times slower.

Not chosen: Wasm stack switching and JSPI, which would give real stacks but
are not in every engine wdos runs on; converting every procedure to
continuation-passing style, which costs every call; and one resume function per
call site, which grows code with the square of a procedure's size.

- [x] **Written down and probed first.** docs/runtime.md's "Stack depth" gets
      the protocol below, and a hand-written Wasm prototype (beside
      `src/wasm/probe.js`) spills and resumes a `down` recursion in Node and in
      Edge's worker. It measures what a `try_table` around each call costs on
      the normal path, and what one spill and resume cost per frame, before the
      compiler depends on either. **Done:** `node tools/heap-frames.mjs
      --browser` writes the prototype (`tools/heap-frames/prototype.lisp`)
      through `wasm.lisp`, both ways of unwinding, and runs it in a Node worker
      and in Edge's. A recursion, a handler and an `unwind-protect` around it
      give the same answers at marks from 1 to never (210 checks each), and
      the recursion goes 10,000,000 deep in Edge's worker, where today's code
      stops at 4,872. A call that never spills costs 10 to 35 percent more
      than today's (4.6 ns against 4.1, a procedure with almost nothing in
      it); a frame that spills costs about 75 ns by the flag and 660 to 1,200
      by exception. docs/runtime.md, "Frames on the heap", has the protocol
      and the figures. The flag is the method below.
- [x] **A depth mark.** A global `%g-depth` (an `i32`, appended after the
      current globals) counts the stack's weight since the nearest trampoline.
      A non-tail call site adds its function's weight (its locals' count and a
      constant) before calling and takes it off after, so a procedure with
      many locals counts for more. At the mark the site spills instead of
      calling. A procedure keeps the depth it began at, and a catch puts it
      back; a resumed procedure began at 0. The mark comes from Edge's worker
      figures with a wide margin; a hook lets a pace set it low. **Done,**
      but for what the mark does: the fixed globals 8 and 9 are the depth and
      the mark, which every line imports. A non-tail call adds its caller's
      weight, 8 and its function's locals, and past the mark calls `%f-deep`.
      Until frames spill, that raises `stack overflow`, a condition `guard`
      and `handler-case` take, with the mark raised by 4,000 while it is
      handled (a raise and its handlers weigh about 2,000). `%catch-unwind`,
      `%protect` and a run's catches put the depth back; `repl` and `reset`
      start it at 0. No mark is set until the spill: `(%runtime.%stack-mark
      n)` sets one, and a pace in `tools/paces-wasm.mjs` holds the raise,
      `guard`, `dynamic-wind` and the depth and mark coming back. At the
      engine's own overflow the depth counted is 41,600 to 44,600 in Edge's
      worker and 328,000 to 352,000 in Node's, whichever shape recursed:
      locals track a frame's size to within 7 percent. So the spill's mark is
      16,000, under two fifths of Edge's worker. The counting costs 4 to 12
      percent of a compiled program's time (`fib`, list building, `sort`),
      about 10 percent of the depth today's frames reach (1,844 to 1,650 in
      Edge's worker), and 12 percent of the runtime's bytes and 19 of the
      compiler's.
- [x] **No value is only on the operand stack across a call.** Where a node's
      later operand holds a call site, its earlier operands go into locals
      first: a call's arguments, an intrinsic's, `gset`'s cell, and the rest
      `%gen` builds. A constant or a local's value needs no temporary, as the
      rewind pushes it again. The suites pass unchanged. **Done:** a call's
      operands before the last that makes a call (a call, a non-tail
      `apply`, or the try of `%catch-unwind` or `%protect`) are computed
      into locals first, unless they are constants or variables nothing
      assigns; the procedure is in its local already. An intrinsic whose
      argument makes a call has every such argument in a local first, since
      some generators compute their arguments out of order or use one twice.
      A cell or a box pushed before an assignment's value never changes, so
      `lset`, `gset` and `gdef` needed nothing; `let`, `if` and `seq` leave
      nothing below. A call now counts its frame, and meets the mark, before
      its own arguments are computed, so the call made again when it
      resumes computes them for the first time and its arguments need no
      locals: in `(cons (car x) (f x))`, `(car x)` goes in a local, and
      `x` and `(f x)`'s own argument do not. A non-tail `apply`, which the
      depth step missed, is counted too. The suites pass unchanged, 751 of
      751 in both evaluators; a compiled program runs as fast as before;
      the runtime grew 0.4 percent and the compiler 2.9; and Edge's worker
      goes 1,694 deep, against 1,650. The resumes' pace, every suite run
      with a low mark, is what will hold it.
- [x] **The spill.** A global flag, `%g-unwinding`, and frame types
      appended to `%runtime-types`. The site that reaches the mark sets the
      flag, saves its frame and returns; every non-tail call site tests the
      flag when its call returns, and saves its frame and returns too. A frame
      is the procedure, the site's number, and the function's locals in an
      array, with `i32` and `exnref` locals boxed; the frames are chained
      innermost first, and the innermost makes its call again when it
      resumes, its arguments computed then, as the mark is met before
      them. Nothing is thrown, so `%protect` and `%catch-unwind` need no
      change: their thunk's call is a site like any other, which returns
      before an `after` thunk or a handler could run. **Done:** the flag
      and the chain's two ends are the fixed globals 10 to 12; a frame is
      type 35, with an `exnref` boxed in type 36. A procedure with sites
      numbers them in post order and keeps its body in a block whose end
      saves the frame and appends it outward with `%f-append`; a site
      sets the site local and branches there. Until the resume, a module's
      run and `%call-runtime` end a spill in `stack overflow` through
      `%f-resume` and the runtime's `%spilled`, which keeps the chain for
      `(%runtime.%spill-frames)`; a `guard` among the spilled frames
      misses it until they resume. The depth-mark pace became a spill
      pace, mark 5,000, 1,000 deep. Every pace passes, 751 of 751 suite
      checks. It costs about 10 percent of `(fib 25)`, 5 to 9 of list
      building, none of `sort`; 14 percent of the runtime's bytes and 21
      of the compiler's; and Edge's worker now goes 1,489 deep (947 with
      three locals), Node's 11,850 (7,541), so the native-depth pace
      holds Node to 9,500 and 6,000. Smaller code is for later.
- [x] **The resume.** A procedure called with an argument count of -1 takes a
      heap frame and either a value or an exception. The test sits inside the
      arity check's failing branch, so a normal call pays nothing more. It
      restores its locals and rewinds: each node that holds call sites knows
      their range of numbers, and while rewinding it runs only the child that
      holds the target, skipping those before it, whose values the locals
      already hold. At the target the value stands in for the call, or the
      exception is thrown there, inside the same `try_table`s as before, and
      rewinding ends. **Done,** with modes -1 (a value), -2 (an exception)
      and -3 (make the call). The site local holds the target, so a
      normal call pays only for the guards, a test of that local before a
      `begin`'s forms, a `let`'s inits, stored operands and an `if` whose
      arms hold sites. Each site is a block whose target stops the rewind
      through `%f-rewound`. `%catch-unwind` and `%protect` jump to their
      handler's or `after`'s call. A resumed procedure never spills, so a
      resume gets further at any mark. A frame saves only the locals live
      across a site (not scratch ones, nor arguments past the fixed
      parameters). docs/runtime.md, "Frames on the heap", has it as built.
- [x] **Trampolines.** The top level (a program's `run`, the runtime's `repl`
      and `reset`) and each hand-written function that calls Lisp
      (`%call-runtime`) test the flag when the call returns, and run the chain
      on the emptied stack: the innermost frame's call first, then each value
      handed to the next frame outward. An exception out of a resumed frame goes to the next frame as
      its exception, so `%protect`, `%catch-unwind`, `handler-case`,
      `dynamic-wind` and `parameterize` see it as they would have on the
      stack. A trampoline keeps the chain in its own locals and zeroes
      `%g-depth`, restoring it when it returns. **Done,** as `%f-resume`,
      with the resume, as one cannot be tested without the other. A run's
      site and `%call-runtime` keep the depth to put back in a local. A
      pace at mark 30 runs a recursion 3,000 deep, `guard` and
      `dynamic-wind`, a raise caught 2,000 down, `restart-case`,
      `raise-continuable` and `parameterize` across resumed frames; the
      same lines agree at marks 1, 200 and 5,000. Every pace passes, 751
      of 751 suite checks and 217 compiler paces. The cost, against the
      spill: about 20 percent of a compiled program's time (`(fib 25)` 70
      ms against 57, the least of five runs), and 20 and 27 percent more
      compressed bytes for the runtime and the compiler (179 and 159 KB).
      Fewer call sites (the deferred known calls and inlined arithmetic)
      would win it back. No mark is set by default yet: that is the
      paces' step.
- [x] **What else meets a spill,** checked with a test each: conditions
      (`%handlers` is a global list, and a handler runs before anything
      unwinds, deep or not); restarts; the fuel poll and an interrupt during
      a resume; `eval` and `load` inside a deep recursion; `save` called deep,
      where the chain is in a trampoline's locals, not in the image; and
      `error: stack overflow`, kept for recursion the counter misjudges and
      for the host's own. **Done:** three worker paces in
      `tools/paces-cog-kernel.mjs`, the first two at mark 30:
      - Ctrl+C into a recursion that keeps spilling, with deep lines at
        the break, then `continue` and `abort`; `use-value` and
        `store-value` 2,000 frames down.
      - `eval`, `load` and `save` 2,000 down; a handler recursing 3,000
        deep for a raise 2,000 down; and the deep image restored.
      - At mark 16,000: a million deep answers; a recursion without end
        ends in `stack overflow`, which `guard` takes and
        `dynamic-wind` sees; and a recursion through `eval`, which the
        counter misjudges, meets the engine's overflow and the session
        goes on.

      None of the first group needed a change. The recursion without end
      did: the trampoline now caps what its chain holds (`%held-limit`,
      24 million units, about 2.7 million small frames) and raises
      `stack overflow` past it, where it would otherwise fill the heap.
      `repl` and `reset` also clear a spill a trap might leave.
- [x] **Paces.** The stack depth pace's floors become a million deep, as
      cog-lisp's are, in a Node worker and (with `--browser`) in Edge's: the
      three recursions and `write` of a nested list. Transcript sessions that
      left deep recursion out include it. The fixpoint pace holds, and the
      compiler's own build time and the runtime's size are recorded before and
      after in docs/runtime.md. **Done:** a module starts with the mark at
      16,000 (`%default-mark`): Edge's worker overflows at a counted depth
      of about 44,000, Node's main thread between 60,000 and 100,000.
      `tools/stack-depth/measure.js` measures the engine's stack with the
      mark lifted, as before, then each recursion and `write` a million
      deep with the default mark; both workers answer all four, and the
      kernel pace holds Node's to them. `write` needed a change: its cycle
      check was quadratic past 400 deep, and now runs Brent's algorithm
      along the whole walk, so a million deep writes in about a second. A
      new transcript session, `deep`, goes a million deep and matches
      cog-lisp's in the compiled REPL; E3's prompt leaves it out
      (`COMPILED_ONLY`), as `loops` stays at 1,000. A recursion without
      end now meets the heap's cap, not the engine's stack, so its `stack
      overflow` is an error like any other, and at a console it breaks
      where it was raised; the pace for a trap lifts the mark to keep
      testing one. The fixpoint holds.
      The compiler's rebuild went from 6.0 seconds before E11 to 10.5,
      and the runtime from 584,351 bytes to 889,852 (116,009 to 178,720
      compressed), docs/runtime.md, "What E11 cost the build".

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
  while the machine runs. The budgets of `src/lisp/` and E3's prompt stay
  until they are retired.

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
