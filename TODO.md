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

## Order of work

| # | Work | Track | Why here |
| ---: | --- | --- | --- |
| 1 | Refresh the documentation | Docs | After E11, so the manual describes the runtime as it ends up |
| 2 | The display API, settled and written down | F1 | Every later F step depends on its boundary |
| 3 | Layers, pixels, images, sprites, tiles, off-screen displays | F2–F7 | One display type at a time, each with paces |
| 4 | The demo, in Lisp, and live testing | F8 | The acceptance test: `public/demo.js` rewritten at the prompt |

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
      pressed and released, which `read_line` does not give; mouse and gamepad
      are out of scope. The page already hears both events (its `keydown` and
      `keyup` listeners, and the line editor keeps the held host key), so the
      events are there to hand over. Settle the calls (`(key-pressed? 'left)`, a
      name for each key, and a queue of press, release and repeat events with
      their modifiers), how a program waits for one without a busy loop, and
      whether this is part of F or a track of its own. Chapter 3, "Writing to
      the screen", says this is missing until it lands.
- [ ] **The console's text where and how a program says.** Chapter 3 says the
      console writes at the caret, in one colour. A program should be able to
      put text at a column and row, and set the foreground and background for
      what it writes next, as a text layer already can (`TextDisplay.setCell`,
      `setColor`, `setBackgroundColor`, and "Color objects, not hex strings"
      above). Settle whether these are the console's own calls, the text layer
      of F2, or a write through `/dev/console` carrying an attribute, and how
      they sit beside "The console's own layer" above.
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
