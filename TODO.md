# TODO — the system behind the prompt

What is finished lives in [DONE.md](DONE.md): the display system, the font and its
atlas, the WASM machine, the console, the initial prompt, the start of the
filesystem — path parsing, the mount table and the memory provider — Tracks A
to D, and Track E, cog-lisp compiled by itself. This file is what is still
open, and the decisions that constrain how it gets built. (Desktop shell tasks
live in [TODO-TAURI.md](TODO-TAURI.md).)

**The direction changed on 2026-12-10.** The prompt's language becomes
[cog-lisp](https://github.com/treytomes/cog-lisp)'s — its types, its error system,
its macros — and the compiler that runs it is written in that Lisp, compiled to
WebAssembly with the GC, tail-call and exception-handling features, and compiled
by itself. [Track E](#track-e--cog-lisps-language-compiled-by-itself) was that
plan, finished on 2026-12-12. Its record, and D2's open items that it took
over, are in DONE.md.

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
- **The console owns the caret and rendering.** Stream output uses `write_cells`
  at its caret. Track F's console API can request positioned text and cells
  without moving that caret; programs do not write a console framebuffer or
  replace its display layer.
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

## Order of work

| # | Work | Track | Why here |
| ---: | --- | --- | --- |
| 1 | Refresh the documentation | Docs | After E11, so the manual describes the runtime as it ends up |
| 2 | The display API, settled and written down | F1 | Every later F step depends on its boundary |
| 3 | Layers, pixels, images, sprites, tiles, off-screen displays | F2–F7 | One display type at a time, each with paces |
| 4 | The demo, in Lisp, and live testing | F8 | The acceptance test: `public/demo.js` rewritten at the prompt |
| 5 | Unified keyboard, pointer and text input | G | Extend the working console event core without competing device queues |
| 6 | Audio device, playback and procedural sound effects | H | A small PCM device underneath a deterministic bfxr-style Lisp library |
| 7 | XML, raster drawing, and SVG files rendered to images | I | Graphics' `.sfx`: curves on pixel displays, a pure Lisp raster engine, and standard SVG drawn with it into F4 images, for game tiles and entities |

Tracks A to D (Lisp at the prompt, one root, the kernel's own memory, and
persistence) are finished, and so is Track E but for one decision. Their
sections, the order they ran in and why, are in [DONE.md](DONE.md); references
to A1 to D2 in this file and in the code point there.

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
  [TODO-TAURI.md](TODO-TAURI.md), "WebAssembly features in each webview".
- What Track E left correct but slower or narrower than it could be is
  "Deferred from Track E", after Track F.

---

## Documentation refresh

Run once E11 is finished, before Track F starts. The user manual is
[docs/manual/](docs/manual/README.md). Its examples were typed into the compiled
REPL on 2026-12-11, while E11 was in progress.

- [x] **`load`'s answer matches its documentation.** Neither prompt answers
      the file's full path: `(cd "/home")` then `(load "hello.lisp")` answers
      `"hello.lisp"` in both, and a compiled module answers as its source does.
      Inside a file the name is resolved against the file that holds the load,
      which the compiled REPL writes in full (`/home/util.lisp`) and the
      reference prompt writes as its own path is held (`util.lisp`). So the
      entry was wrong, not the runtime: `lib/documentation.lisp` now says what
      both answer, chapter 4 ("Loading a file") says the same, and
      `node tools/manual-glossary.mjs` regenerated the glossary.
- [x] **The manual matches the machine.** Every chapter's examples were typed
      into the compiled REPL again. Two things were wrong. Chapter 6's stack
      section gave the small limit that E11 removes: the frames now live in the
      machine's memory, so `(depth 100000)` answers `100000`, `(depth 1000000)`
      answers `1000000`, and a recursion with no end stops past about 2,666,000
      calls there (2,666,000 answers, 2,666,600 raises `stack overflow`, and
      the session keeps its definitions). Chapter 3's copy example ran
      `directory-list` on the current directory, which the `(cd)` examples one
      block earlier leave at `/`; it now makes `/bin` current first and shows
      the copies in `/tmp`. Every other example answers what the page shows,
      including `/dev/db` (typed with a records store behind it) and chapter 4's
      `load` and `compile-file` (typed with its files in place).
- [x] **Chapters 9 to 11 at the compiled prompt.** Their claims were run as
      whole forms at the compiled REPL (the runtime with the compiler linked)
      and in the reference evaluator's session, side by side: 106 forms over
      records, hash tables and regular expressions, and no answer differed. A
      Unicode claim was built with `integer->char`, because text typed at this
      Node session reaches the runtime as bytes, so a typed `λ` arrives as two
      characters, while a file spelled in UTF-8 reads as one. Two answers are
      worth knowing for the same reason: `documentation` and
      `documentation-category` give their entry at the prompt and in a program
      it loads, and `#f` in a compiled module run on its own by `runCompiled`.
- [x] **The glossary is current.** `node tools/manual-glossary.mjs --check`
      passes, and the check now joins `npm run paces`, so CI fails when the
      glossary is stale: `tools/paces-pwa.mjs` renders chapter 8 from
      `lib/documentation.lisp` and compares it with the page. It was worth
      wiring in because the cache version hashes the page, not the data it came
      from, so an unregenerated glossary shipped with a fresh version and no
      check noticed.

---

## Track F — The display from Lisp

The display system (`src/display/`, [docs/display.md](docs/display.md)) has
eight layers of six modes: solid color, CP437 text, a page-sized RGBA pixel
buffer, a tile map over a tile set, and sprites. Lisp implements the complete
console core and F2's borrowed layers, solid colors/alpha and program-owned text
drawing in both evaluators. [docs/console.md](docs/console.md) and
[manual chapter 12](docs/manual/12-console-input-and-layers.md) document the
shipped operations. Later F3–F8 work gives a program the rest, so a
person can plot pixels, move sprites, load images, set tile maps, build tile
sets and make off-screen displays from the prompt, and test the machine live.
It starts when Track E closes (E10).

cog-lisp has a console and a TUI library in its specs (`specs/29-console.md`,
`specs/32-tui.md`); their layering guides the console core, adapted to wdos's
native CP437 terminal without Pharo or ANSI. There is no pixel graphics API to
copy. Mini Micro's display, which the layer model already follows in spirit, is
the guide for what a program can do; cog-lisp's conventions are the guide for how it is
spelled: the boot-loaded display library (`require 'display` is harmless), `!` on what mutates, `?`
on predicates, errors in cog-lisp's words as conditions a program can guard.

### F1. The boundary, settled and written down

The implemented layer/text boundary is recorded in
[docs/graphics-boundary.md](docs/graphics-boundary.md). Later graphics families
remain separate milestones; the console and F2 procedure cores are complete.

The machine runs in a worker and the display lives on the page's thread, so
every display call crosses the same boundary the console does. That boundary is
the design, and it is settled in [docs/display.md](docs/display.md) and
[docs/os.md](docs/os.md) before code depends on it, as E4 settled the runtime.

- [x] **How calls cross.** Graphics syscall 31 carries owned, bounded drawing
      batches without a per-cell worker round trip; queries, frame waits and
      delivery barriers flush and report deferred failures. Whole batches
      validate before effects. Console operations retain their separate
      terminal-handle control path and ordered writer. Implemented for F2;
      later drawing families extend this boundary rather than inventing
      `/dev/display` or repurposing `image_files`.
- [x] **What a program holds — design settled, borrowed F2 implemented.**
       [The lifetime contract](docs/graphics-boundary.md#settled-future-design-owned-resources-and-release)
       keeps layers manager-owned and requires explicit release plus VM teardown
       for future owned resources, without relying on finalizers. Release
       invalidates handle aliases; separate attachments/reserves/dependencies
       retain backing until their last reference is removed. Finite quotas,
       non-reused IDs, acyclic shared dependencies and failure cleanup are
       required. F4 implements bitmap `release-image!` and lifecycle/parity paces
       below; F5 adds release-sprite!, F6 adds release-tile-set!, while F7 still requires its named
       release APIs before shipping.
- [x] **What an image of the session does with them — common default settled.**
       [The image contract](docs/graphics-boundary.md#settled-future-design-common-session-image-default)
       refuses all reachable opaque graphics wrappers, live or stale, including
       `_`, containers and closures. Ordinary data/specs may serialize without
       automatic reconstruction or page buffers. Compiled F2 save/restore is
       checked; successful restore invalidates handles and resets program
       reserves, preserving the current solid backdrop; refused restore does
       not clean up resources. Reference save/restore is unsupported. F4–F7
       inherit this default; any persistence exception needs an explicit tested
       family contract before implementation.
- [x] **The console's public API and ownership are settled.**
      [docs/console.md](docs/console.md) specifies colors, caret, clearing,
      dimensions, cursor state, positioned text, raw cells, regions, scrolling,
      input ownership and the terminal-handle control boundary. Layer 3 stays
      the console's: the display API cannot replace or directly edit it.
      `console-*` procedures operate on it; no generic `console-display` handle
      is needed. Layers 0 to 2 are in front, and 4 to 7 behind.
- [x] **Terminal-handle control replaces the sibling devices.** ABI 20 adds
      `control` (27), with clear request 0 on the console/tty I/O handle and an
      atomic payload/reply buffer. Both evaluators use a private cached terminal
      descriptor for `(console-clear!)` / `(clear)`. The old `*-ctl` devices are
      gone. Invalid handles, modes, payloads and requests have no effects;
      pending replies and reference retries preserve output ordering.
- [x] **Console dimensions, caret and presentation state.** Both evaluators
      implement size/position queries, clamped movement, RGBA colors, inverse,
      cursor visibility/blinking, effective tab width and `with-console-state`.
      Handle controls validate whole packets before effects; scoped restoration
      handles nesting, errors, interrupts, pending input and resize without
      restoring screen contents or `*env*`.
- [x] **Live terminal ports and public handle control.** Both evaluators open
      `/dev/console` and `/dev/tty` as live input/output/duplex ports. Writes are
      immediate UTF-8, reads use the existing line editor, and `console-control`
      exposes the same validated operations and results on an explicit handle.
      Closing a user port leaves the default console alive. Scoped ports close
      on unwind, pending retries preserve logical port state, and compiled
      interrupt/continue/abort and live-port image refusal are checked.
- [x] **Batched console mutations and a delivery/error barrier.** Default-console
      controls use bounded 3072-byte batches, with no per-cell worker round trip.
      Both evaluators implement `console-flush`; queries, input waits, batch
      exhaustion and datum completion deliver earlier work and report refusals.
      The host validates every packet before any batch effect and retains the
      first error until its barrier. Output/environment order, pending replay,
      scoped state, debugger/trap recovery and last-result preservation are checked.
      Explicit terminal-port controls keep their synchronous handle path.
- [x] **Complete that console core in both evaluators.** The specified console
      procedures, live ports, batching, scoped state/input and event records
      are implemented and checked in both evaluators. Standard `display` and
      ordinary ports retain their Lisp meanings. Frame/time APIs are implemented
      below; graphics/layer integration and later input devices remain separate items.
- [x] **The standard library's color record comes first.** Implemented
      `lib/color.lisp` with an immutable `<color>` record, a validated
      `(color r g b [a])` constructor (alpha defaults to 255), `color?`, the four
      channel accessors and `color=?`. Use ordinary record printing (`#<color>`)
      and identity equality; `color=?` compares RGBA values. One canonical
      type and the CGA palette (`color:black` to `color:white`, plus
      `color:transparent`) load at boot for both evaluators. The host still uses
      frozen `{ r, g, b, a }` objects, never hex strings; the console/graphics
      transport will carry the four bytes. The libraries share this representation.
- [x] **Time and the frame.** Both evaluators implement `(wait-frame)`,
      `(get-internal-real-time)` and `internal-time-units-per-second` (1000).
      ABI 21 adds a future-frame wait (28) and unsigned 64-bit elapsed
      milliseconds (29). Drawing/errors flush before waiting; unrelated I/O
      cannot release it. The worker reads a shared page clock without round
      trips. Monotonic/full-width values, pending replay, unspecified results,
      cancellation and compiled continue/abort are checked. The reference
      retains its bounded datum-replay model; continuous animation uses the worker.
- [x] **The page's size.** Both evaluators implement `(display-size)` in whole
      CSS pixels, separately from `(console-size)` in cells. ABI 22 adds query
      30 over the actual committed page, including partial cells and zero sizes,
      independent of DPR/font metrics and excluding the reserved toolbar inset.
      The page stays live; raw resize events also notify CSS-only changes while
      reporting cell dimensions. Invalid buffers, absent geometry, output
      redirection and snapshots across pending frames are checked.
- [x] **Input past a line.** Both evaluators implement scoped raw/line mode,
      `console-read-event`, held-key queries and immutable event records:
      press, release, repeat, Unicode characters, modifiers and resize.
      One keyboard owner routes raw input or line editing, clears held keys
      on blur and bounds queued events. The worker reads a shared held-key
      mirror without round trips. Compiled debugger continue/abort and native
      traps restore input ownership; reference interruption unwinds a pending
      scope. Pending file retries and canonical event image identity are checked.
      Mouse/gamepad/paste remain later work.
- [x] **The console's text where and how a program says.** Both evaluators
      implement caret/color setters, `console-write-at!`, `console-cell`,
      `set-console-cell!`, clear-region and signed scroll through the console
      boundary, not generic F2 layer methods. Positioned drawing preserves
      caret/style and clips rather than wrapping or scrolling. Text expands
      absolute tabs and honors inverse; raw glyphs/colors are literal.
      Long strings use bounded visible-run packets, and pending input cannot
      replay drawing or scrolling. Scoped state restores after errors and resize.
- [x] **Both evaluators — shipped console/F2 boundary.** Shared canonical
       handle/color wrappers and actual layer/text behavior are checked in
       reference and compiled prompts: validation/protected/stale handles,
       focus presentation, ordered queries/frame barriers, atomic batching and
       counted worker posts. [Focused evidence](docs/graphics-boundary.md#focused-acceptance-shipped-consolef2-boundary)
       names graphics/console/kernel and metadata parity paces; image graph
       refusal/restore checks are compiled-only. F3–F7 must add implementation
       and evaluator parity for each later family; this does not claim their
       APIs, native-browser rasters or F8 demo acceptance are complete.

### F2. Layers

- [x] `(display-layer n)` answers the handle in a program's slot `n`,
       `(display-mode n)` its
       mode, and `(set-display-mode! n mode)` swaps in that slot's display of
       the mode. `off`, `solid-color` and `text` are implemented in both
       evaluators; F3 adds pixel and F5 adds sprite; tile selection is later.
       The old handle is detached, as
      docs/display.md says, and using it is an error that says so. Console layer
      3 cannot be replaced or directly edited; selecting its handle is an error,
      while `(display-mode 3)` can still answer `text`. Use the console core.
- [x] A display's `alpha`, read and set, with the layer's range errors.
- [x] A solid-color layer's color. Layer 7 is the default console backdrop;
       scripts configure it with ephemeral handles without blocking image save.
       Successful restore preserves the current solid backdrop color/alpha,
       while non-solid layer 7 resets to black. Focus suppression is presentation
       only, and opaque console cells retain their own backgrounds.
- [x] A text layer other than the console's: handle-first positioned text,
       raw cells, dimensions, colors/inverse, clipped clearing and signed
       scrolling in both evaluators. Public `display-*` operations validate
       whole sources, preserve the console and use bounded atomic batches.
       No generic stream/cursor API is introduced; standard `display` keeps
       its printing behavior. Detached handles are stale and refuse image saves.

### Prompt and home initialization

- [x] Styled directory prompts, bounded data-only `prompt-segment` templates,
      `set-prompt!`, `reset-prompt!` and copied `prompt-settings` in both evaluators.
      Dynamic home-source/current-directory segments preserve style, history,
      results and debugger markers; built-in accents account for the backdrop.
- [x] Optional `/home/init.lisp` runs after system setup on boot/reboot and at
      safe boundaries after successful home mounts. Pending changes coalesce;
      partial input, active programs and raw input are not interrupted.
      Boot/reboot enters available `/home` before user initialization, including
      homes without a script; warm mounts do not force a directory change.
      Transient source metadata uses real native paths or honest browser labels,
      delivered before initialization without serializing stale mount details.
- [x] Token-aware line editing and prompt-only symbol completion.
      Ctrl+Left/Right traverse Lisp lexical spans; Ctrl+Space completes unique
      symbols or extends a common prefix from bounded trusted VM snapshots.
      Both evaluators and the compiled debugger are covered; Tab remains literal
      and configurable. No per-key VM calls or user callbacks during painting.
      Completion excludes application reads, continuation lines and unrepresentable
      CP437 symbols; candidate popup/cycling and Unicode line transport are later
      improvements, not supplied by the current completion interface.
- [x] Further errors/break-loop presentation improvements.
      Implemented diagnostic roles, opt-in accepted-restart notices and trusted
      syntax highlighting in both evaluators; 27 presentation and 58 existing
      prompt checks pass. Native-browser presentation/OS input guarantees are
      not claimed; permanently broken host styling remains best-effort.
  - [x] **Classify system reports at their source.** Distinguish read/runtime
        errors, native engine traps, Ctrl+C/program interruption, entry to a
        compiled break level, restart listings, accepted continue and accepted
        abort. Use REPL/runtime/worker reporting paths, never string matching on
        arbitrary output or a user procedure's name. A handled condition and an
        application's internal restart are not automatically debugger reports.
  - [x] **Color existing diagnostic text without changing its meaning.**
        Proposed roles: error prefix red; interruption/break warning yellow;
        restart labels/numbers/names cyan; optional abort status subdued; optional
        continue status green. Keep report words, restart order/numbering,
        prompts and partial-output/newline behavior unchanged by default.
        Ordinary `display`, ports, `condition-report` strings and user text
        resembling diagnostics must retain the user's selected style.
  - [x] **Safe, bounded diagnostic styling.** Target the system's default
        console even inside redirected application output. Save/restore only
        colors and inverse around emitted spans, never restore the caret over
        the report. Preserve cursor/input mode, pending wrap, tabs, history, `_`
        and earlier drawing/output order. Restore style after failures,
        interruptions and nested breaks; no ANSI escape sequences or
        per-character worker round trips.
  - [x] **Readability and configuration.** Select contrasting default accents
        against effective cell background plus the managed backdrop, including
        transparent backgrounds, inverse and light themes. Settle a small
        validated data-only diagnostic palette/settings contract under `*env*`;
        no user callbacks during reporting. Keep explicit custom prompt segments
        intact and provide an off/plain fallback for unsupported/headless hosts.
        Color must supplement textual labels, not be the only state indication.
  - [x] **Break-loop context and restart guidance.** Clearly identify the
        active numeric level and offered restart choices, including nested
        errors and interactive restart argument prompts. Preserve current
        restart selection semantics, completion and suspended scope state.
        Reference execution reports then unwinds; do not imply it acquired the
        compiled evaluator's resumable debugger.
  - [x] **Syntax-highlight editable Lisp input.** Add bounded, incremental
        token styling for ordinary REPL and compiled break prompts: delimiters,
        symbols, numbers, strings, characters, comments and quote prefixes.
        Reuse the token-aware editor's lexical rules and handle incomplete forms
        without evaluating input, expanding macros or calling user procedures.
        Highlight only trusted Lisp prompt input, not arbitrary application
        `read-line`, passwords/masked input or raw/general text streams.
        Keep highlighting presentation-only: exact input, caret, completion,
        tabs, wrapping, history and submitted source remain unchanged.
        Support data-only theme colors, effective-background contrast and
        off/plain fallback. Test edits, cursor movement, recalled history,
        continuation lines, resize, partial strings/comments, nested breaks
        and completion with actual cell-color assertions. Coordinate with G4's
        text/IME ownership; composition previews must not become committed input.
  - [x] **Continue/abort status policy.** Decide whether extra status text is
        useful as explicit opt-in. Emit it only after an actual REPL-owned
        restart choice is accepted, naming the affected break level where
        relevant; cancelled/invalid choices must not claim success. Do not
        report every internal abort/nonlocal return or invent an abort message
        for normal exit/reboot. Default transcripts remain unchanged.
  - [x] **Reporting must survive reporting failures.** Flush preceding
        mutations/errors in order, consume deferred refusals once, and fall
        back to a plain report if style/capability queries fail. Avoid recursive
        diagnostic failures, repeated prefixes on pending replay, lost original
        conditions or stale state after native traps/worker faults.
  - [x] **Actual-screen and lifecycle regression checks.** Test reference and
        compiled reporting, errors after unfinished user output, fake
        `error:`/`restarts:` strings, light/dark/transparent/inverse styles,
        nested breaks, read errors, native traps, raw/G4 input restoration,
        continue/abort, redirection and pending file/frame replay. Assert cells
        and colors independently of transcript normalization; prove unchanged
        last results/history/caret and bounded transport.
  - [x] **Document the implemented presentation policy.** Update manual
        chapters 6, 7 and 12 with readable error/interrupt/restart examples,
        color roles, configuration/plain fallback and the compiled/reference
        distinction. The palette/status settings are implemented and tested;
        native validation limits remain explicit.

### F3. Pixels

- [x] `set-pixel!` and `pixel`, `draw-line`, `draw-rect`, `fill-rect`,
      `draw-poly`, `fill-poly`, `draw-ellipse`, `fill-ellipse`, `clear!` and
      the scrolls, over `PixelDisplay`'s primitives, with a pen color and
      per-call colors. Clipping and alpha blending are the layer's own.
- [x] A loop that plots many points in one frame costs one post, not one per
       point (F1's command buffer); a pace counts the posts.
       Twelve focused graphics checks drive both actual VMs, native buffers and
       raw Host/worker transport:100 real point calls use one2800-byte post.
       Manual12 freezes handle-first APIs, native clipping/alpha, limits, pen,
       query/error/image/suppression rules; two quiet-load guarded finite demos
       use only a fresh unused layer0. No physical/native raster certification.

### F4. Images

**Implemented:** PNG loading, immutable bitmap construction/readback/snapshots,
batched drawing and PNG saving, with explicit release and bounded private VFS
transactions. Full graphics72 checks pass (30 new F4 checks), plus application17
(three F4 script checks and preserved startup regressions) and the real headless PNG CLI example. Both actual evaluators,
compiled worker/Host, real Node PNG fixtures and native CPU pixel buffers are
covered. Injected native decode/lifecycle tests are not browser/Tauri physical
decode/render proof; that certification remains separate.

- [x] **Loading.** `(load-image "/home/ship.png")` reads the file through the
      machine's tree, so `/home`, `/mnt/<name>` and `/mnt/host` all work, and
      the page decodes it (`createImageBitmap`, which a worker also has). PNG
      first. Node paces decode with the PNG reader the glyph paces already use
      (`tools/glyph-sheet.mjs`) for independent fixture comparisons, plus bounded
      Node inflation injection. `src/os/png.js` provides strict pure PNG8/
      noninterlaced CRC/DEFLATE/Adler preflight, then optional native
      `createImageBitmap`/canvas readback. A file that is not an image is an error
      naming it. Restricted VFS paths retain case/leading~/active-file rules,
      including readonly/app/usr and mounts; no fetch/native path bypass.
      Limits:8MiB encoded/1048576 pixels/4096 per axis/256 chunks/4096 DEFLATE
      blocks; one transaction/Host, four unfinished/realm (cancelled native jobs
      retain a slot until late cleanup),64MiB conservative staging separate from
      image backing. IDs stay unpublished until accepted joined reply. Large
      PNGs never enter the unchanged reference reply journal. Decode/read/
      cancellation/replay/quota/failure and late FD/native cleanup are tested.
- [x] **Making and reading.** An image of a size, filled or blank; its width
      and height; a pixel's color; and an image cut from a pixel display or
      another image (`image-region`), which is how a sprite sheet is split.
      `make-image`, `image?`, `image-width/height`, `image-pixel` and
      `release-image!` use immutable Host-owned CPU snapshots;64 entries/32MiB,
      4096/axis and4194304 pixels. Regions own copies with transparent padding.
      Live/stale wrappers refuse session writer/reader; teardown/replay and
      interruption/continue/abort are tested. Bitmap-only operations need no
      drawing surface. Manual12 documents ownership and exact signatures.
- [x] **Drawing.** `draw-image` onto a pixel display, with the source and
      destination rectangles `drawImage` takes. Origin/positive-size rectangles,
      nearest-neighbor source-over and clipping match native CPU buffers.
      Explicit60 full-rectangle calls use one2880-byte post; malformed/stale
      source suffixes refuse whole batches. F3's100-point2800-byte and existing
      F2 transport checks remain passing. Finite quiet guarded
      `bitmap-images.lisp` uses only fresh unused layer0 and releases its images.
- [x] **Saving.** `(save-image image path)` returns the PNG byte count after
      restricted VFS/binary provider I/O. Use `image-region` to snapshot pixels.
      Deterministic RGBA8/filter0/stored-DEFLATE encoding and complete validation
      finish before output open/truncate, preserving old files on source/size/
      encoder refusal. Ordinary provider open/write/close failure/cancellation
      may leave a prefix; no atomic-replace claim. Accepted source snapshots and
      I/O run once on replay; private FD cleanup and refused-close quarantine/
      recovery are bounded. Node CLI and readonly standalone apps are checked.
      Tiny86-byte fixture is reproducible with `tools/images-fixtures.mjs`;
      `bitmap-png.lisp` and `bitmap-png-draw.lisp` load quietly and run finite
      load/crop/draw/display-snapshot/save examples under fresh/tmp directories,
      refusing repeats and keeping all handles local. Manual12 freezes paths,
      formats, limits, alpha/color-space/hidden-RGB backend differences, ownership
      and session-image distinctions; no bit-exact native codec promise.

### F5. Sprites

**Implemented:** owned canonical sprites use native Sprite/SpriteDisplay geometry,
stable ordering and tint paths. Shared immutable images survive authority release
as quota-counted dependencies; detached release/attachment clear/reset dispose
explicitly. Manual12 and graphics-boundary freeze numeric/ownership/transport rules.
Focused F5 checks cover both actual evaluators, raw Host/native canvas recorder,
session writer/reader, pending interruption/continue/abort, and standalone compiled
readonly-PNG apps. Full graphics85, layers28, compositing7 and application19 pass.
These checks are not physical browser/Tauri or F6/F7/F8 certification.

- [x] `(make-sprite image)` and its fields: `x`, `y` (the centre), `scale`,
      `rotation` in degrees clockwise, `tint`, `visible`, `image`; adding a
      sprite to a sprite display and removing it; `sort-by-y`.
- [x] `sprite-overlap?` and a sprite's bounds, as the layer computes them.
- [x] Moving many sprites a frame is one post (F1); a pace moves a hundred
      and counts.

### F6. Tile sets and tile maps

- [x] A tile set is an image and a tile size; a tile display takes one, with
      its cell size, and `set-tile!`, `tile`, `clear!`, the odd-row and
      odd-column offsets, `overlap`, and the scrolls.
- [x] **Building a tile set** from parts: `compose-image` uses a narrow bounded
       CPU off-screen PixelDisplay and returns an owned immutable bitmap, so a
        program composes separate loaded PNGs. F7 now also exposes general owned
        make-display/install-display! composition. The finite composition example
       renders the resulting set and saves/loads `/tmp/f6-composed.png`.
- [x] Setting a whole map from a list or a vector of rows in one call.

F6's frozen API/units/limits/lifetime are in manual12 and graphics-boundary.md.
Actual reference/compiled checks cover source copies, native geometry/scroll,
retained release, quotas, poisoned suffixes, staged16384-cell maps,100-write
one2400-byte transport, interruption/continue/abort, session writer/reader and
finite guarded examples. Standalone compiled readonly-PNG apps compose/save/maps
and test fault cleanup with no REPL. F7 owned displays are implemented below;
physical browser/Tauri/GPU/hardware certification remains separate.

### F7. Off-screen displays

- [x] `(make-display 'pixel)` (and each other mode) makes a display in no slot,
      drawn to like any other, as `manager.create` does; `(install-display!
      d n)` puts it in slot `n`, as `display.install` does.
- [x] An off-screen display is an image source: a sprite, a tile set and
      `draw-image` take one, so a program renders once and reuses the result.

F7 implements owned all-six-mode construction, explicit independent sizing,
installation/uninstallation and `release-display!`, with canonical ownership
distinct from borrowed generations. Text/tile/sprite source capture uses bounded
portable CPU renderers; text requires actual CP437 CPU atlas bytes, not guessed
glyphs or a native canvas. Consumers retain immutable snapshots, so edits/resize/
release cannot mutate existing sprites/sets/draws. Native on-screen raster
algorithms and F2–F6 transports are preserved; finite offscreen-reuse/capture
examples show actual source reuse and local cleanup.

Manual12 freezes geometry/defaults, source sampling, conservative quotas,
installation/reserve lifetime, source errors, replay and host capability.
Focused checks drive actual reference/compiled VMs, worker/Host, actual font
bytes, portable analytical rasters, native install/conversion failure and
standalone readonly-PNG scripts. Session writer/reader refuse live/stale owned
wrappers. These are synthetic/CPU/actual-VM proofs, not F8 or physical native
GPU/browser/Tauri certification.

### F8. The demo in Lisp, and live testing

- [x] `public/demo.js`'s scenes, rewritten as Lisp a person can load at the
      prompt (each mode alone, then all together), are the acceptance test:
      they run in the compiled REPL and in the reference evaluator, and a
      pace runs them headless.
- [x] A live Chromium session (user-approved replacement for unavailable Edge):
      load an image, plot, move sprites over a tile map across frames, resize the
      real child-page viewport, and verify interruption/continue/abort cleanup.
      The connected browser run used semantic VM interruption, not a keyboard
      chord; physical Ctrl+C and exact Edge remain unverified.
- [x] Documented: docs/display.md gains "From Lisp", docs/os.md the new call,
       and the library's procedures carry documentation strings.

The optional `display-demo.lisp` uses existing ABI26 graphics operations: there
is no new standard-library procedure/syscall to inventory. Example entries carry
docstrings; helpers are private. Five individual modes use owned0; combined
sprites0/pixels1/text2/tiles4/solid6 preserve console3/backdrop7. The reference
combined tour uses separate named setup/step/finish datums within unchanged replay
limits; a single-datum compiled entry is additionally available. Finite defaults
reduce sprite/map/scanline counts, not renderer authority.

`tools/browser/f8-display.html` and its explicit-executable CDP runner provide
fresh memory home, actual compiled worker, native canvas/font/PNG loading,
frames/resize/Ctrl+C and resource evidence. The available Linux headless **Brave**
run is not Microsoft Edge. The user-approved connected Chromium protocol now
passes; `tools/browser/f8-chromium-evidence.json` records actual PNG/font/canvas,
motion, real viewport resize, semantic interruption/continue/abort and refusal
cleanup without weakening browser security. Exact Edge and physical Ctrl+C are
not certified by that run. Physical GPU/input,
Tauri, other platforms/engines and pixel-exact native/portable equivalence remain
uncertified. G5/H5 tested profiles are unchanged.

---

## Track G — Unified input events

A separate phase from display drawing. Use an SDL-style **single ordered event
stream with device-specific accessors**, not a full SDL clone or a second
keyboard owner. The existing raw console API already implements key
down/up/repeat, characters, modifier snapshots, held-key queries and resize
events in both evaluators; those are the foundation, not unfinished features.
Later-device names remain proposals until their implementation milestones.

**G1 design accepted:** [docs/input.md](docs/input.md) settles the event,
ownership, compatibility, recovery and transport boundary. G2's keyboard,
resize and recovery APIs are implemented and covered in
[manual chapter 12](docs/manual/12-console-input-and-layers.md#general-keyboard-events);
pointer/wheel/text APIs remain later work.

### G1. Settle the event boundary

- [x] Specify `input-read-event [timeout-ms]` and `input-event-kind`, with
      immutable events distinguished by kind: `key`, `pointer`, `wheel`,
      `resize`, and later `text`. Define kind-specific accessors and their
      behavior on the wrong event kind; do not encode mouse buttons as keys.
- [x] Keep one input owner and queue across devices, preserving delivery order.
      Define scoped ownership alongside the line editor, timeout/poll behavior,
      cancellation, focus loss, debugger acquisition and return to line mode.
- [x] Preserve existing `console-*` input procedures as compatible views over
      the same event stream and canonical records, not independent consumers.
      Settle filtering so legacy keyboard applications can handle new kinds
      without silently stealing another consumer's events.
- [x] Specify bounded queues and observable overflow/recovery. Decide whether
      pointer motion may coalesce without changing button/key ordering.
      Keep held state current even when events are dropped.
- [x] Specify the transport/versioning and image boundary: event values may
      survive images, but live queues, ownership and held state must not.

### G2. Keyboard conveniences and combinations

- [x] Implement G1's general event wrappers, scoped subscription/capability
      negotiation, reads and recovery notices alongside the unchanged legacy
      console interface. Add transport/replay and image-identity checks before
      extending the stream to new devices.
- [x] Add general `input-key-down?` over existing mirrored held state; keep
      queries separate from event consumption and free of per-key round trips.
- [x] Settle and implement `input-event-matches? event key modifiers action`:
      exact modifier-set matching independent of list order, non-key events
      return `#f`, and `down`, `up`, `repeat` remain explicit.
- [x] Document stable key identity versus resulting character, including
      Shift+A, arrows, function keys, punctuation and keyboard layouts.
      Decide whether left/right modifiers and physical-key identity need
      separate optional fields rather than changing existing logical key names.
      Optional physical identities are deferred; the legacy key packet and
      logical modifier semantics remain unchanged.
- [x] Preserve Ctrl+C and the configured host key as system controls.
      Document browser/OS-reserved shortcuts that cannot reliably reach the VM.
      Native Chromium focus-cycle, Ctrl+S and Shift+A checks pass; other engines
      and Tauri still require native validation.

### G3. Pointer and wheel input

- [x] Add pointer move/down/up events with position, button identity, button
      state and modifier snapshots through the existing input owner.
- [x] Use drawable-page CSS pixels, excluding toolbar chrome, independent of
      DPR/backing pixels. Provide explicit conversion to console cells; settle
      bounds, partial cells, zero surfaces and events outside the page.
- [x] Add horizontal/vertical wheel deltas with explicit units and position.
      Define browser-default suppression only while the application owns input.
- [x] Specify capture, release outside the page, blur and cancellation so held
      buttons cannot remain stuck. Decide whether touch/pen pointer identities
      fit this milestone or remain later work.
      Implemented for mouse only in both evaluators under ABI 26, with bounded
      motion sampling, immutable recovery snapshots and terminal31 conversion.
      Default general kinds now include pointer/wheel, but not text. Native
      Chromium outside-drag release and pixel-unit wheel checks pass; broader
      hardware/chord/zoom/WebKit/Tauri acceptance remains G5 work.

### G4. Text input and later devices

- [x] Separate committed text from key transitions for composition, keyboard
      layouts and pasted text. Specify how raw consumers opt in without double
      delivery or breaking the line editor's existing text handling.
      ABI 25 implements text, preedit, native edit intentions and revision-tagged
      selection replacement, with bounded Unicode commits and context/caret
      setters in both evaluators. Legacy line/key input remains unchanged.
      Native Chromium typing, deletion, newline, selection replacement and Escape
      cleanup pass; real IME/clipboard and other-engine acceptance remain in G5.
- [x] Reserve an extensible event-kind boundary for gamepads and other devices;
      their fields and implementation remain a later milestone, not fake keys.
      Negotiated kinds and canonical payloads remain extensible; G3 adds
      pointer/wheel separately, and gamepad capability remains unadvertised.

### G5. Parity, examples and documentation

**Status: complete for the practical sign-off profile.** Ubuntu/Tauri,
standalone Brave (exact version
unrecorded), standard QWERTY and the user's Bluetooth trackball. The user has
accepted Save/repeat/refusal, resize/zoom, pointer/menu and recovery observations
listed below. The parent automated actual compiled-VM Ctrl+Enter, typing,
revision1/range[1,4) Shift+X replacement and cleanup in attached Chromium152.
The broad certification checklist is retained below, not eight new manual
sessions: IME/dead keys/autocorrect, monitor/DPR changes, unused button/wheel
variants, unobserved native downloads and other targets remain explicitly
unverified outside this practical profile.

- [x] **Final current-profile manual check:** the user passed native Brave Ctrl+V
      in the actual compiled contextless and selected-replacement scopes,
      reporting one transaction per paste without duplication. No further manual
      tests are required for this profile; Shift+Insert remains an optional
      unverified variant. Broad native certification below is deferred, not passed.

- [x] **Human-ready remaining-gate tooling.** Extend the existing isolated
      compiled Host Save and owner-only mixed fixtures with a bounded copied
      in-memory evidence dashboard and `tools/browser/g5-acceptance.md`'s four
      human groups/required Ubuntu Chromium and isolated Tauri/WebKit targets.
      Finite guarded `input-native-acceptance.lisp` observes nine kinds through
      the actual VM, scalar commits and revision1/range[1,4) replacement.
      Fix fractional-origin candidate placement; headless regression fails
      before and passes after. This is implementation/tooling, not physical
      acceptance: broad native cases below retain their unverified variants.

- [x] Test both evaluators and worker transport: cross-device ordering,
      modifiers, repeats, shortcut matching, held state, overflow, focus loss,
      nested line/raw scopes, interruption/debugger recovery and image identity.
      Four new owner-integration and eight mixed VM/worker checks pass alongside
      existing G2/G3/G4 and presentation regressions. This is headless parity,
      not native-platform certification.
- [x] **System shortcut implementation.** Wire and verify configured Host key + S
      as the system Save command; the host chord must never enter a program's
      key/text queue. Reuse an explicitly defined save action rather than
      assuming session-image save and editor-document save are interchangeable.
      Do not inject REPL input while a program/editor owns input. Replace
      Ctrl+S-as-save guidance and shortcut demos with a neutral command such
      as Ctrl+Enter; keep the generic key matcher capable of matching ordinary
      application combinations. Test custom host keys, repeats, releases, blur,
      raw/text scopes and toolbar focus. Host+S now shares the compiled toolbar
      session-image Save action at a semantic empty top-level prompt. Busy
      application/raw/text/debugger contexts are preserved, not interrupted.
#### Broader native certification (deferred; retained requirements and evidence)

- [ ] **Physical Host+S acceptance.** Verify the actual configured host-key
      gesture and isolated test-home image/download behavior in supported
      browsers/Tauri. Headless routing and memory-VM save checks pass; they do
      not certify OS/browser shortcut delivery or future editor-document Save.
      Safe tooling is ready: `node tools/browser/serve-host-save.mjs` prints an
      isolated random-port compiled memory-home fixture URL; production Save is
      shared, finite context and manual5 walkthrough are shipped. Headless
      custom-prompt image round trip passes in a separate VM. No attached browser
      tool/human physical run or isolated Tauri identity was available here;
      checkbox stays open. Download requests are not completed-download evidence.
      The user reported physical Host+S reaches the expected session Save command
      at the REPL. This confirms that routing subset, not repeat/release/custom
      keys, busy/application refusals or completed image/download acceptance.
      Subsequent Tauri test passed Host+S busy refusal during the actual-VM
      inspector without Save-string/stray-s intrusion or interrupting the program.
      Repeat/release/custom-key and completed-image/download rows remain open.
      The user then passed the isolated Brave fixture's toolbar/physical Host+S
      Save, completed nonempty download, image-list and last-result checks,
      held-S repeat suppression and both Host/S release orders. Custom Host key,
      remaining busy states and full per-target acceptance remain pending.
      The subsequent isolated Brave custom-Host and half-line/application/raw/
      TEXT/debugger/continuation refusal tests also passed. This completes that
      reported Brave Host Save group, not unobserved native Tauri download or
      other-platform coverage.
- [ ] **Native geometry and scaling.** Verify actual resize, browser zoom,
      DPR changes, fractional canvas origins, partial cells and zero-sized
      surfaces. Compare drawable CSS positions with current complete text-cell
      conversion; no backing-pixel multiplication. DPR-only changes must not
      manufacture input resize events. Record browser/version, OS and scale.
      The user reported reasonable Tauri resize/page/cell and edge-coordinate
      results after smaller/larger window changes. Physical monitor/DPR changes,
      Chromium zoom and exact fractional/zero-surface variants remain open.
      The user then reported reasonable zoom125%/150%/100%, resize and pointer
      cell/margin results in standalone Brave. Exact Brave version was not
      recorded. This is qualitative Chromium-family zoom coverage, not physical
       monitor/DPR or complete supported-engine certification.
      Brave Zero/restore and fresh-input checks also passed. Zero is a deliberate
      DOM-style extent test, not physical monitor scaling or OS minimization.
      Candidate origin regression and actual zero-CSS fixture tooling are ready;
      style/emulated measurements do not close physical zoom/DPR/IME rows.
- [ ] **Native pointer and wheel lifecycle.** Exercise outside drag/release,
      multiple physical buttons, native capture loss, focus loss during a drag,
      horizontal/vertical hardware wheels and units the engine actually emits.
      No stuck buttons, invented releases or excluded toolbar input. Basic
      Chromium outside-release and pixel-wheel checks pass; unsupported native
      unit variants must be recorded, not fabricated as hardware evidence.
      Human Tauri report: primary outside-drag/release, available wheel input,
      Escape cleanup and fresh re-entry passed with a Bluetooth trackball
      (two regular buttons, clickable wheel, two auxiliary buttons). Auxiliary
      buttons, multi-button chords, native capture/focus-loss variants and
      exact horizontal/unit coverage remain unverified.
      The user subsequently passed the isolated Brave primary+secondary chord,
      final buttons0/no stuck capture, Alt+Tab/re-entry, Keys-only pointer/wheel
      exclusion and Stop cleanup checks. Auxiliary buttons and unobserved
      wheel-unit/capture-loss variants remain outside that evidence.
- [x] **Secondary-click implementation.** Suppress the
      browser context menu on the drawable canvas while an active general
      subscription admits pointer input, and deliver secondary-button down/up
      through the existing pointer event stream. Handle the separate
      `contextmenu` event; preventing pointerdown alone is not sufficient.
      Preserve held-button/capture/recovery state and multi-button chords.
      Leave toolbar, dialogs, external editables and non-program input modes
      with their normal context-menu behavior. Do not suppress the host
      application's chrome globally or invent a keyboard event for right-click.
      Separate canvas contextmenu handling and bounded secondary-gesture ownership
      are implemented. Native Linux Chromium152 delivered secondary down/up and
      changed DOM contextmenu from unprevented to prevented only in pointer mode.
- [ ] **Physical secondary/chrome acceptance.** Test physical secondary
      clicks, outside release, native context-menu ordering, capture loss, blur
      and mode changes in Chromium and Tauri/WebKit. Native DOM prevention is
      verified, not a guarantee about containers intercepting before DOM.
      The user passed secondary down/up and canvas menu suppression, with normal
      outside-console menu behavior, in the Tauri trackball test. Chord/loss and
      broader Chromium/WebKit/chrome boundaries remain separate pending rows.
      The user also passed Brave All-devices canvas menu suppression, Keys-only
      normal menus and Excluded-editable normal menus in the isolated owner
      fixture. Keyboard-menu and unobserved capture-loss variants remain pending.
- [ ] **Native text/layout and IME.** Use a real installed input method to
      test composition start/update/end/cancel, candidate positioning, dead keys,
      alternate layouts, selected-range commits and focus loss during preedit.
      Preview must never insert; final text/replacement applies once. Basic
      Chromium typing and revision-tagged replacement pass, not real OS-IME UX.
- [x] **Native paste-key routing.** Ctrl+V, Meta+V and Shift+Insert preserve
      their native default only on the owned active TEXT proxy. The key remains
      data with no character; the supplied ClipboardEvent is the sole insertion
      source. Host commands/Ctrl+C retain priority; legacy/application input is
      unchanged. Owner tests verify once-only text/replacement and failure.
- [ ] **Native paste and replacement.** A human supplies non-sensitive
      multiline/non-BMP/combining clipboard text, with and without an installed
      context/selection. Verify clipboard data is retained as one bounded commit,
      native paste keys are not swallowed by the text proxy, and replacement
      carries the correct scalar range/revision. Test native autocorrect,
      selection drift, stale/ambiguous/out-of-window refusal and cleanup; never
      guess document offsets or count synthetic paste as native acceptance.
      The user reported reasonable Tauri results for the supplied multiline
      emoji/combining sample with Ctrl+V, selected Shift+X and selected paste in
      the actual-VM inspector. This is user-observed subset acceptance, not
      measured scalar output or IME/autocorrect/Shift+Insert/other-engine proof.
      The final isolated Brave actual-VM contextless and selected Ctrl+V cases
      passed per the user's report. Current-profile paste acceptance is complete;
      the broader IME/autocorrect/shortcut variants are deferred, not passed.
- [ ] **Integrated native ownership and recovery.** Repeat mixed
      key/pointer/wheel/text/replacement input, toolbar-to-canvas focus return,
      window blur/refocus, zero-page capture/preedit cancellation and Escape.
      Confirm one ordered reader, no duplicate insertion and no stale proxy or
      captured buttons. The Linux Chromium152 mixed run is partial evidence;
      its earlier Ctrl+S key demo does not verify the new Host+S save policy.
      The parent also ran the compiled contextless inspector in a fresh
      Linux Chromium152 fixture using browser-tool page keys a/Escape: one
      scalar97 typing commit, completed1, then empty prompt/line mode with no
      proxy, pending reader or queued events. This is partial DOM/VM evidence,
      not physical mixed-device, OS-IME/clipboard or Tauri acceptance.
      Human Tauri follow-up passed Alt+Tab during a held primary drag, release
      outside, return/fresh input, busy Host+S refusal and Escape/REPL recovery.
      The user reports a standard QWERTY layout; installed IME/dead-key behavior
      remains unverified, not substituted by these ordinary-key tests.
- [ ] **Supported-engine acceptance matrix.** Repeat applicable gates in
      actual Tauri/WebKit as well as Chromium; define required supported targets
      explicitly and list untested engines. Record genuine gestures, hardware,
      layouts/IME, version, scale and observations. Reserved OS/browser chords
      or native wheel units not emitted by an engine are limitations, not
      permission to fake a pass. Track G remains partially native-certified.
      Required initial targets and per-group observations/proof levels are
      defined in `tools/browser/g5-acceptance.md`; unobserved full-matrix variants
      remain deferred. Current-profile human/DOM evidence is recorded above.
      The initial delegated child had no exposed browser tools/skill and did not launch
      browser/Tauri or access shared clipboard/layout/IME state.
- [x] Document every public input procedure and ownership rule in the user
      manual, with a key-event inspector, exact shortcut matching, held-arrow movement,
      pointer drawing and a mixed-device loop. Distinguish implemented APIs from
      proposed ones; update authoritative documentation and the generated glossary.
      Chapter12 covers all60 input procedures (61 scope call forms); the new
      guarded input-mixed-devices Lisp example demonstrates one ordered reader.
      Signature checks cover both setters and every public input-event binding.

### G6. OS clipboard text

New capability work, separate from G5's native paste acceptance. Clipboard
contents are persistent shared OS state, not a queue: reading does not consume
or clear them. The initial API is text-only; images/files and rich formats are
not implied. Names below are proposed, not available procedures.

- [ ] Settle `(clipboard-available?)` as a backend-capability query, distinct
      from permission and content. Define browser/Tauri/headless behavior and
      structured unavailable/permission-required/refused states.
- [ ] Settle and implement `(clipboard-has-text?)`: an authorized snapshot
      query for nonempty text, not unprompted clipboard polling. Empty/no text
      may return `#f`; access refusal must raise/report a condition, never look
      like an empty clipboard. Explain the race between checking and reading.
- [ ] Settle and implement `(clipboard-read-text)`: copied Unicode string,
      including empty text, without clearing the OS clipboard or CP437 folding.
      Validate bounds and preserve multiline/non-BMP/combining content.
- [ ] Settle and implement `(clipboard-write-text! text)`: complete validated
      Unicode text, unspecified result, unchanged `_`; failed writes must not
      claim success. Define explicit clearing via an empty string.
- [ ] Define permission and genuine-user-gesture routing. Browser clipboard
      APIs may require secure context, permission and transient activation;
      a later worker/Lisp call cannot manufacture that activation. A native
      Tauri backend requires explicit trusted dispatch and permission policy.
      No background clipboard scraping, global tool polling or silent cache
      substitution. Decide host-command/manual UI integration without stealing
      application keys or repurposing Host+C interruption.
- [ ] Implement bounded asynchronous Host/worker/provider transport in both
      evaluators, with exact owned reply bytes, cancellation and replay-safe
      read snapshots/write acceptance. Clipboard data/permissions/native handles
      must not become image state. Keep clipboard access separate from
      text-scope paste event ingestion and editor document ownership.
- [ ] Add injected-backend tests for availability versus permission versus
      empty/nonempty content, Unicode, limits, failure, cancellation/replay and
      unchanged output/results. Perform real OS read/write/paste checks with
      explicit human consent; synthetic events do not prove clipboard access.
- [ ] Document signatures, permissions, content races, native limitations and
      finite Lisp examples. Prefer reading once and testing the returned string
      when a stable snapshot matters; never imply a capability query grants
      access or that arbitrary clipboard data is safe to execute as Lisp.

---

## Track H — Sound device and Lisp audio API

Build three layers: a bounded audio device, convenient Lisp playback operations,
and a pure, seedable **bfxr-style synthesis library**. Linux's `/dev/snd/` holds
ALSA device nodes; wdos may use `/dev/snd/default`, but does not emulate ALSA.
H1's contract is accepted in [docs/audio.md](docs/audio.md): signed16 mono
clips, bounded finite uploads/voices, genuine activation and replay-safe
acceptance. H2 finite playback, H3 clip/readiness/play/stop and tracked voices,
and H4 pure seeded synthesis are implemented. Remaining native acceptance,
extended waveforms and the separately designed streaming/broader-format slices
remain open.

### H1. Settle the sound boundary

- [x] Specify the `/dev/snd/default` device, open/read/write/control behavior,
      capabilities and permissions. Keep its protocol separate from terminal
      controls, display layers and printable command strings.
- [x] Specify PCM sample representation, endianness, sample-rate/channel fields,
      finite clip limits and complete validation before playback. Choose the
      initial mono format and define unsupported-rate/format behavior; reserve
      stereo without silently assuming the browser's native sample rate.
- [x] Separate immutable clip/sample data from transient playback voices and
      device resources. Decide ownership, copying, close semantics, cancellation,
      stale handles and image-save/restore behavior.
- [x] Define overlapping effects, maximum voices, volume ranges, mixing/clipping
      and deterministic overload/backpressure rules. Do not permit unbounded
      queued samples, native nodes or worker messages.
- [x] Define readiness and failure reporting for missing/suspended audio.
      Browser activation requires a real user gesture; no Lisp procedure may
      pretend to manufacture one or silently discard an accepted effect.
- [x] Specify audio-clock scheduling and completion independently of frames,
      VM elapsed time and filesystem replay. Decide what halt, reboot, blur,
      backgrounding and successful/refused image restoration do to playback.

### H2. Finite-clip device and host backend

- [x] Implement the device provider and bounded host/worker transport using
      existing file calls and CONTROL 27 with a device-local request namespace;
      preserve existing syscall numbers. Fix handle/provider-aware worker control
      dispatch and reserve reference replay capacity before irreversible effects.
      Validate the entire clip/envelope before creating playback effects.
- [x] Implement a Web Audio backend for one finite mono PCM clip, explicit
      sample rate and bounded duration. Resample through the defined backend
      behavior rather than changing the clip's declared rate.
- [x] Integrate genuine user-gesture activation, capability/readiness queries
      and clear unavailable/suspended/refused statuses in browser and Tauri.
- [x] Add bounded concurrent voices, stop/cancel and volume control. Release
      completed native resources and reject stale control operations.
- [x] Halt/reboot/cleanup must stop orphan playback and release resources.
      Restored images retain data, not an active AudioContext, voice or pending
      completion. A refused restore must not disturb live playback.
      All 36 audio checks pass. Native Chromium verifies blocked-before-enable,
      genuine activation without autoplay, finite completion, eight voices and
      stop/resource accounting; listening and WebKit/Tauri remain H5 work.

### H3. Lisp clips and playback

- [x] Implement validated clip construction and inspection with explicit
      sample rate, channels and duration, using the shared immutable-value
      patterns. Decide whether sample access returns copies or read-only data.
- [x] Settle and implement `audio-ready?`, `audio-play!`, `audio-stop!` and
      volume/capability operations in both evaluators; document exact results,
      voice selection, error conditions and whether calls yield.
      Tracked `audio-play-voice!` returns a canonical transient token;
      `audio-voice?`, `audio-voice-state`, `audio-stop!` and
      `set-audio-voice-gain!` are implemented in both evaluators. All canonical
      tokens in the saved user graph refuse images, including terminal/stale
      tokens; the reader rejects forged canonical graphs before effects.
- [x] Keep playback free of per-sample worker round trips. Completion is a
      backend-clock state snapshot, with at most64 terminal descriptors; no
      wait/callback/pause/resume/scheduling API is required. Eviction/owner close
      or accepted restore makes tokens stale without incidental writer acquisition.
- [x] Preserve ordinary ports, `_`, console/input ownership, frame waits and
      graphics batching. Pending reference evaluation must not replay an
      already-delivered sound or create duplicate voices.
      START/owner receipts, returned token identity and state/stop/gain snapshots
      replay once. Finite voice-control/completion examples and chapter14 cover
      the completed H3 API; all55 audio checks and CLI regressions pass.

### H4. Deterministic bfxr-style synthesis

- [x] Implement a pure parameter-to-clip generator with explicit duration/rate
      bounds and a seedable noise source; synthesis itself never opens a device.
- [x] Add waveforms, amplitude envelope, frequency/slide, vibrato, noise and
      filters in documented incremental slices with parameter validation.
- [x] Add reproducible presets such as pickup, jump, laser, hit and explosion,
      plus bounded randomization/mutation driven by an explicit seed.
- [x] Define normalization/clipping and numerical tolerances. Identical inputs
      and seeds must produce equivalent samples in both evaluators.
- [x] Keep “bfxr-style” distinct from file-format or bit-exact compatibility;
      decide separately whether importing/exporting existing presets is needed.
      `lib/audio-synth.lisp` is an explicit-require pure library, with frozen
      version1 SI-unit/PRNG/filter/conversion contracts in docs/audio-synthesis.md
      and manual14. Import/export is deliberately out of scope, no compatibility
      promise. `audio-synth` paces exercise both actual evaluators, including
      cross-VM sample tolerances, maximum240000 samples, image restore and
      pending terminal replay; no ABI/transport/device changes.

### H5. Validation, examples and documentation

- [x] Headless checks cover PCM parsing, bounds, malformed clips, capability
      failures, voice limits, stop/cleanup, resource release and atomic refusal.
      A recording backend verifies playback order without requiring speakers.
- [x] Compare synthesized samples/presets across evaluators with explicit
      tolerances and deterministic seeds. Test duration, envelope, pitch,
      clipping and invalid parameters independently of audible output.
- [x] Test worker message bounds, pending replay without duplicate playback,
      interruptions, halt/reboot and image data/resource boundaries.
- [x] Real-browser/Tauri checks cover user activation, suspension/resume,
      overlap, latency and audible output; synthetic events/headless recorders
      cannot prove these. Document browser/OS limitations honestly.
      Chromium activation, finite lifecycle, overlap and stop are verified.
      Human listening on Linux Chromium152 also passed the one/eight-voice,
      three-second Stop and tab hide/return tests on 2026-12-15; returning did
      not restart old sound. The user also successfully ran audio-overlap.lisp
      in Tauri. Tauri-only automatic startup activation is implemented with
      bounded refusal/manual fallback; the user confirmed it works on launch.
      The user also passed audio-voice-control.lisp and
      audio-voice-completion.lisp in the native wdos window, then the five-second
      tone minimize/restore test, active-voice cleanup query and fresh overlap
      playback. Minimize cancellation and no restart on return are user-verified.
      Ubuntu/built-in-speaker Stop latency was reported as not noticeable,
      not numerically measured. The initial system-sleep test failed (old sound
      resumed on wake), but the subsequent fixed-build human retest passed:
      the old tone stayed silent after sleep/wake, fresh overlap playback worked,
      and no system-sleep warning appeared. The user also confirmed active-voices0
      after wake before fresh playback. Acceptance scope is Ubuntu/Tauri and
      Linux Chromium152; broader engines/platforms and numerical latency are
      unverified, not implicitly certified.
      Linux Tauri now has logind PrepareForSleep, a delay inhibitor
      (<=750ms/half logind maximum), generation-specific page ACK/deadline and
      independent visibility with silent wake/rearm. Mock sequencing is not
       physical proof. Human silent-wake and fresh-playback evidence now covers
       the tested Ubuntu/Tauri run; headless tests cover cancelled/stale tokens
       and independent visibility. H5 is complete for the stated tested scope.
- [x] Add finite examples: play a tone, layer two effects, stop a voice and
      generate a seeded preset. Document every shipped audio/synthesis procedure
      in the user manual and authority/glossary, with offline build integration.
      Chapter14 and guarded tone/overlap/status/voice-control/completion examples
      cover finite playback and tracking. Guarded audio-seeded.lisp generates
      and prints an exact device-free CLI summary; audio-seeded-play.lisp checks
      readiness and plays one finite laser at gain0.02. All synthesis names are
      documented; glossary/editor metadata/offline inventory are integrated.

### H6. Later audio extensions

- [ ] Continuous PCM streaming with bounded buffering, underrun/backpressure
      policy and an audio-clock-driven producer; no per-frame/per-sample
      assumption. Add only after finite playback and lifecycle contracts hold.
- [ ] Stereo clips, looping and richer scheduling/mixing, with explicit limits.
- [ ] Decide separately on encoded audio loading/export, music synthesis and
      preset-file compatibility. Microphone capture is not implied by playback;
      it needs its own permission and privacy design.

### H7. Extended synthesis for the Bfxr-style workbench

The packaged `/usr/util/bfxr` consumer now queries all twelve supported generators.
Square, saw, sine and triangle retain v1 output; Breaker, Tan, Whistle, White,
Voice, Bitnoise, Rasp and FMSyn have original bounded v2 definitions. These
are pure clip-generation extensions, not reasons to require H6
streaming/stereo or a new sound-device protocol.

- [x] Settle versioned waveform definitions and bounded numerical behavior.
      Start with White (the existing seeded noise source), then evaluate
      Breaker/Tan/Whistle before the richer Voice/Bitnoise/Rasp/FMSyn slice.
      Specify phase, harmonics/modulation, discontinuities, held-noise updates
      and behavior near tangent singularities; names alone are not compatibility.
- [x] Add the agreed oscillator kernels and any required explicit parameters,
      with units/ranges, cost bounds and complete validation before allocation.
      Preserve the existing version1 four-wave output, seed consumption,
      envelope/filter order and quantization, or version incompatible changes.
      Define how waveform-generated noise interacts with the separate noise mix.
- [x] Extend waveform/preset/sample documentation, fresh-session availability
      checks and golden samples in both evaluators. Check every new type for
      deterministic seeds, finite bounded output, rates/durations, silence,
      corners/poles and numerical tolerance; no per-sample page round trips.
- [x] Enable workbench buttons only for genuinely implemented generators.
      Keep UI enablement data-driven, and test selecting/generating every enabled
      wave without prior Common imports masking missing dependencies. Parameter
      locks, preset-family variation and output gain must remain explicit.
- [ ] Add low-gain manual audition examples and human listening comparisons.
      Use H5 native activation/stop/suspension/latency gates for playback
      confidence; pure sample tests or workbench UI tests do not certify speakers,
      OS interruption handling or bfxr algorithm/preset-file compatibility.
      Implementation: original v2 White, quadratic Breaker, pole-bounded Tan,
      harmonic Whistle/Voice, held one-bit Bitnoise, ring-modulated Rasp and
      fixed-index FMSyn are frozen in docs/audio-synthesis.md and manual14.
      No new fields; v1 waves/defaults/presets/randomization/mutation and one
      seeded draw/sample remain unchanged. Intrinsic/blend noise share a draw.
      `audio-synth-waveforms` supplies fresh availability/version pairs.
      Actual two-evaluator synthesis and isolated consumer checks cover all
      twelve waves (72 synthesis checks; 535 consumer checks per evaluator);
      exact baseline/current v1 float/PCM transcripts also agree in each VM.
      No compiler/device/ABI/H6 changes. Guarded audio-extended
      CLI and gain0.02 single-wave audition examples are implemented.
      This last checkbox remains open until human comparisons for all eight
      new labels and native workbench rendering/listening are recorded.

---

## Track I — XML, raster drawing and SVG graphics

Proposed and accepted 2026-12-17. What `.sfx` is to sound, SVG becomes to pictures: a
standard SVG file, drawn in Inkscape or any editor, is read by a general XML
library, validated into plain list data, and drawn by a pure Lisp raster
engine into pixels that become an F4 image. The raster engine is a library in
its own right, so a program draws paths, curves and strokes with the same
engine an SVG file uses, and pixel displays gain curves and circles drawn
natively. The first use is tiles and entities for a small JRPG-style game.
The designs are [docs/xml.md](docs/xml.md), [docs/raster.md](docs/raster.md)
and [docs/svg.md](docs/svg.md), accepted in I1.

Decided with the owner: standard SVG files rather than a wdos-only format, a
general XML reader rather than an SVG-only one, and a general raster library
under SVG rather than a renderer only SVG can use.

**Each step ships its own documentation.** A step's last box is ticked only
when what it added is usable from the manual alone, in the same commit:

- documentation strings on every new public procedure, and an entry for each
  in `lib/documentation.lisp` under its section (XML, Raster, SVG, or Display
  for boot-loaded names), as `sfx-load` has under Audio; a new section also
  gets its summary line in `tools/manual-glossary.mjs`;
- chapter 8 regenerated with `node tools/manual-glossary.mjs`, and the VS Code
  extension's `builtins.json` and cspell words with `npm run generate` in
  `src-vscode-ext/` (both have a `--check`);
- the step's manual section, its examples typed into the compiled REPL, and a
  new chapter listed in `docs/manual/README.md`;
- its example in `docs/examples/`, listed in that folder's README and in
  `public/sw.js`'s offline list so it is seeded at `/usr/examples`, with a
  check in `tools/paces-examples.mjs` (printing examples end with `It prints:`;
  drawing ones load quietly and start with `run-file`);
- new `lib/` files in `COG_LIBRARY` and the offline cache, as `zip`'s are, and
  a new pace module registered in `tools/paces-run.mjs`;
- every new public name grepped against `lib/compiler/*.lisp`: a runtime name
  the compiler also defines is overwritten in a session, and every typed line
  then loops until the heap runs out;
- the committed artifacts regenerated: `npm run compiler` then `npm run shell`
  when `lib/display.lisp` changes (the compiled runtime requires it), and
  `npm run shell` whenever `lib/`, `public/`, `src/` or `assets/` changes;
- the step's gotchas added to `AGENTS.md`, as each F step's were.

XML is manual chapter 18, raster drawing chapter 19 and SVG chapter 20, after
chapter 17, host programs. The pixel-display helpers and `rgba->image` extend
chapter 12.

### I1. Settle the designs

- [x] Accept docs/xml.md: SXML data, namespaces, refusals, bounds, writer.
- [x] Accept docs/raster.md: the pixel-display helpers, `rgba->image`, the
      raster API, the rendering rules (coverage, compositing, tolerance) and
      its bounds.
- [x] Accept docs/svg.md: the normalized form, the version 1 subset, its
      mapping onto the raster library, and its bounds.
- [x] Answer the open questions in raster.md (join/cap staging, translucent
      helper curves, option spelling, large uploads in the reference
      evaluator) and svg.md (hidden layers selected by id, a viewer,
      reference renders).
- [x] Set a speed budget before I6 builds against it: how long a 32×32 tile and
      a 256×256 sheet may take to fill, anti-aliased, in each evaluator, and
      what sizes the reference evaluator's paces use. If the compiled runtime
      cannot meet it in Lisp, decide here whether the coverage loop gets help
      from the runtime.
- [x] Confirm that bytevectors and user records round-trip through session
      images in the compiled runtime, which the raster design relies on.
      Accepted 2026-12-17 when the owner asked for Track I to be built. The
      decisions and the measured speed are in each doc's "Decisions" section
      and raster.md's "Speed".

### I2. Curves and circles on pixel displays

Independent of the rest; it can ship before any other step.

- [x] `draw-circle`, `fill-circle`, `draw-arc`, `draw-bezier` and
      `draw-thick-line` in the boot-loaded display library, over the existing
      native operations, in both evaluators. Paces: flattening within half a
      pixel, the 1024-segment bound, argument refusals before effects, and
      bounded batched posts (about 100 pixels each, never a call a pixel).
      Each pixel is sent once, so translucent ink blends once and shapes keep
      their geometry across edges.
- [x] docs/display.md's "Program-owned pixel drawing (F3)" names the helpers
      beside the native operations they draw with.
- [x] **Documented:** chapter 12's "Pixel drawing" gains the helpers;
      `pixel-curves.lisp` draws circles, arcs and curves on a fresh layer,
      quiet when loaded. It runs its frames in a compiled session only: the
      reference evaluator's 256-call replay budget refuses them, as the
      manual says.

### I3. `(require 'xml)`: reading

- [x] `xml-read` to SXML in both evaluators: UTF-8, the five entities and
      character references, DOCTYPE skipped or refused, comments and
      whitespace options, every bound, errors with line and column.
- [x] Namespace resolution with a caller's prefix mapping; unmapped URIs kept.
- [x] Node helpers (`xml-root`, `xml-name`, `xml-attribute`, `xml-children`),
      and `xml-attributes`.
- [x] Paces in both evaluators: well-formed and malformed documents, each
      refusal, every bound at its limit and one past it, namespaces. The
      text, value and node bounds are paced in the compiled runtime only: the
      reference evaluator is too slow on a megabyte, and runs the same code
      on the small bounds.
- [x] **Documented:** new chapter 18, "XML": reading, the SXML shape,
      namespaces and what is refused; `xml-read.lisp` reads a small document
      and prints its SXML. Text bounds are in characters.

### I4. `(require 'xml)`: writing

- [x] `xml-write` from SXML, deterministic, escaping, namespace declarations;
      round trips of real Inkscape, Illustrator and Tiled files, in both
      evaluators. The files are `tools/fixtures/xml/`, written in each tool's
      style (its namespaces, DOCTYPE, comments, CSV data), not exports.
- [x] **Documented:** chapter 18 gains writing and round trips;
      `xml-roundtrip.lisp` reads a document, changes an attribute and writes it.

### I5. `rgba->image`

- [x] A staged pixel upload (begin, chunks, commit/cancel) in the display
      library, with F4's limits and quotas, unwind cancellation and the
      session-image refusal; replay behavior settled for the reference
      evaluator. Paces in both evaluators, and graphics-boundary.md's
      transport table, docs/display.md and docs/os.md extended. Operations
      209–212, one upload open per Host; the reference evaluator refuses an
      upload its journal cannot hold, about 240 KB a line (raster.md,
      Decisions). The session-image refusal is `make-image`'s wrapper's,
      paced by F4.
- [x] A standalone application (`tools/paces-application.mjs`) uploads an
      image and exits cleanly, as F4–F7's checks do. (That module makes its
      temporary folder under `/tmp/opencode`, which on Windows is
      `C:\tmp\opencode` and must exist.)
- [x] `tools/tauri-check.mjs` uploads an image in the real desktop window and
      reads a pixel back. Passed 2026-12-17 against a debug build of this
      branch, 28 of 28 with `--no-net`.
- [x] **Documented:** chapter 12 gains building an image from pixels;
      `rgba-image.lisp` draws a procedural tile on a fresh layer, quiet when
      loaded.

### I6. `(require 'raster)`: paths and fills

- [x] Rasters (`make-raster`, `raster-pixel`, `raster-clear!`,
      `raster-rgba`, `raster->image`, `raster-draw!`), path builders and
      transforms, in both evaluators. (Also `transform-point`, which the
      chapter and SVG's viewBox need.)
- [x] `raster-fill!`: flattening, nonzero and even-odd rules, 4×4 coverage and
      `'crisp`, `'opacity`, `'transform`, source-over compositing.
- [x] Paces in both evaluators: exactly equal drawing without rotations, skews
      or arcs, raster.md's tolerance with them, every bound, rasters in session images
      and handle refusal. (`tools/paces-raster.mjs`; session images compiled.)
- [x] Measured against I1's speed budget: the minimum of interleaved runs, not
      one run; the numbers recorded here. Minimums of five: a 32×32
      anti-aliased tile 3.95 ms compiled and 5.35 ms reference, crisp 0.8 and
      2.4 ms; a 256×256 sheet 569 and 854 ms, all inside the budget. Getting
      there took a difference array for spans and a fast path for the compiled
      runtime's `exact`, which was 18 times slower than the reference
      evaluator's (raster.md, Speed).
- [x] **Documented:** new chapter 19, "Raster drawing": rasters, paths,
      transforms, fills and the rendering rules; `raster-tile.lisp` draws a
      grass tile in code and shows it as a tile map. (Four tiles: grass,
      flowers, a path and a stone.)

### I7. `(require 'raster)`: strokes

- [x] `raster-stroke!`: outlines from the flattened path, with miter, round
      and bevel joins, the miter limit, and butt, round and square caps, as I1
      stages them; paces in both evaluators. Built in path units and then
      transformed, so a skew or uneven scale shapes the stroke as SVG's does;
      round pieces use a rational circle, so strokes draw identically in both
      evaluators; overlapping pieces paint once.
- [x] **Documented:** chapter 19 gains strokes, joins and caps;
      `raster-strokes.lisp` draws each join and cap side by side.

### I8. `(require 'svg)`: reading and validation

- [x] `svg-load`, `string->svg`, `svg-validate` to the normalized form:
      viewBox, path data made absolute, styles merged, colors and transforms
      parsed; every refusal in the subset, including referenced definitions.
      Paces in both evaluators, with real Inkscape files. (`tools/paces-svg.mjs`:
      the Inkscape fixture is refused for its text label and the Illustrator one
      for its style element; the Inkscape-style tile sheet validates. A root
      with an id, transform or style becomes a group around the drawing, and a
      nested `svg` is refused.)
- [x] Read-only `/usr/images` seeded at every start, as `/usr/sounds` is, from
      one inventory every host uses (`src/cog/sounds.js` is the sounds'),
      including the VS Code runtime's packaged assets; its first sample is a
      JRPG tile sheet. (`src/cog/images.js`; `assets/images/jrpg-tiles.svg`.)
- [x] **Documented:** new chapter 20, "SVG graphics": loading, the subset,
      the normalized form and refusals; `svg-validate.lisp` prints a normalized
      document and a caught refusal.

### I9. `(require 'svg)`: rendering

- [x] `svg-render` to a raster over the raster library: the viewBox and
      `preserveAspectRatio` transform, inherited style, group opacity,
      `crispEdges`, and the `'id` and `'view-box` options; `svg->image`.
      Paces in both evaluators against rasters drawn directly.
      (`tools/paces-svg.mjs`, "svg rendering": byte-equal to the raster
      library's own draws, the nine alignments' extremes with meet, slice and
      none, a `'view-box` cell equal to the sheet's, `'id` through hidden
      layers.)
- [x] A second `/usr/images` sample: an entity with walk frames as layers.
      (`assets/images/slime-walk.svg`: four Inkscape layers, three hidden,
      over a shared shadow layer.)
- [x] A standalone application requires `xml`, `raster` and `svg`, renders a
      `/usr/images` file into a sprite and exits cleanly; `tools/tauri-check.mjs`
      does the same in the real desktop window. (Applications are now seeded
      with `/usr/images`, read-only, and packages carry `assets/images`. The
      window check renders the tile sheet into an image on a pixel layer and
      reads a pixel back, as I5's does.)
- [x] **Documented:** chapter 20 gains rendering, `'id` and `'view-box`, and
      the tile-seam advice; `svg-tiles.lisp` renders the sheet into a tile set
      and shows it as a map, and `svg-sprites.lisp` renders the entity's frames
      by id into sprites and animates them for a few frames.

### I10. The track checked as a whole

- [x] Chapters 18 to 20 and chapter 12's additions typed into the compiled REPL
      and the reference evaluator side by side, every answer the same, as the
      documentation refresh did for chapters 9 to 11. (Chapters 18, 19 and 20
      are typed into both by `paces-xml`, `paces-raster` and `paces-svg`, each
      against the chapter's own printed answers. Chapter 12's two Track I
      sections are typed into both graphics prompts, and the pixel layers
      they leave are compared byte for byte: `paces-graphics`, "I10".)
- [x] A small JRPG scene, as F8's demo is Track F's acceptance: a tile map and
      a walking entity, every picture drawn from `/usr/images` at load time,
      run in both evaluators and headless by a pace. (`jrpg-scene.lisp`: the
      map on layer 1, the slime walking the path on layer 0 over its shadow.
      Ten frames, because the reference evaluator journals at most 256 calls a
      typed line and a frame costs about ten; the pace sees the slime in at
      least two places on the path in each evaluator.)
- [ ] `node tools/manual-glossary.mjs --check`, the VS Code extension's
      `--check` and every Track I example check pass in one `npm run paces` run.
      Open: one run cannot pass on the owner's Windows laptop. On 2026-12-18
      every module ran (the runner stops at a failing module, so the rest ran
      one by one): 1,406 checks passed, every Track I check among them,
      including the glossary check (`pwa`) and the extension's `--check`, now
      in `paces-vscode-ext`. The 10 that failed are this machine's, not Track
      I's: three symlink checks (`zip`, `application`, `vscode-ext`) that need
      Windows developer mode, and seven `cli` checks for POSIX executables,
      signals and filenames, which fail the same way at 8c4bba0, before
      Track I's code. Tick this on one clean run on Linux or in CI.
- [x] `.opencode/skills/wdos/SKILL.md` updated, as each F step's was. (Its
      graphics guardrails and `references/manual-map.md` route to chapters 12
      and 18 to 20.)
- [ ] No open box left in I1–I9; anything deferred moved to I11 by name. The
      track then moves to DONE.md, as finished tracks do. (I1–I9 have no open
      box; the runtime's internal-`define` bug moved to I11. The move to
      DONE.md waits for the box above.)

### I11. Later

- [ ] Fix the compiled runtime's internal `define` in a named-`let` body,
      which is unspecified once frames spill to the heap (found writing the
      reader in I3; `lib/xml.lisp` hoists its helpers around it). Not Track
      I's own work: moved here from I3 by name, and proposed as its own
      session.

- [ ] Gradients and clipping in the raster library, then SVG's gradients,
      `use`/`symbol` and clip paths over them.
- [ ] `svg->sxml`, writing a normalized document back out.
- [ ] A Tiled `.tmx`/`.tsx` loader into F6 tile maps, on top of `xml`.
- [ ] An SVG viewer under `/usr/util`: a file rendered at several sizes, with
      what was refused (deferred in I1).
- [ ] Reference renders from an existing SVG renderer's test suite, once its
      license is checked (deferred in I1).

---

## Reference evaluator replay follow-up

- [ ] Preserve original settings snapshots across pending-datum replay. A
      dynamically scoped procedure that snapshots `*env*`/prompt settings,
      changes them and then waits for a frame can re-evaluate its snapshot
      bindings after those side effects persist; cleanup then restores the
      modified settings instead of the originals. Add a focused reproduction
      with both evaluators and decide a bounded replay-safe restoration policy.
      Keep `docs/examples/prompt-settings.lisp` synchronous until resolved;
      do not imply arbitrary environment scopes are transactional.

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
- [x] **Character classes past Latin-1, Greek and Cyrillic.**
      `char-alphabetic?`, the case procedures and their kin answer for
      those scripts in the compiled runtime; the rest of Unicode answers as
      if it had no case and no letters. Done on 2026-12-14:
      `tools/unicode-tables.mjs` writes the tables from V8's data, the data
      the reference evaluator asks, so both place answer alike for every code
      point and every script: case, the letters `\p{L}`, the decimal digits
      `\p{Nd}` and the white space JavaScript's `\s` names. `digit-value` still
      answers for the ASCII ten alone, as the reference evaluator's does.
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
