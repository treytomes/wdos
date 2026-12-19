# TODO — remaining work

Completed work and its evidence live in [DONE.md](DONE.md). This file keeps only
open implementation decisions, correctness work and explicitly deferred acceptance.
Desktop-specific work remains in [TODO-TAURI.md](TODO-TAURI.md).

## Next work

1. Run the **full pacing suite** against the newer integrated current tree.
   The frozen settings/path/CLI correctness snapshot passed all64 modules;
   that evidence does not cover later parent changes or G6 integration.
2. Obtain explicit human consent before **G6 real OS clipboard acceptance**;
   the implementation and injected-backend validation are recorded in DONE.

The current system is cog-lisp in a compiled worker, with a reference evaluator,
a case-sensitive restricted VFS, a CP4378×12 console and eight graphics layers.
Console3 is protected; graphics/input/audio resources are transient and require
explicit cleanup. Preserve ordinary printing, ports, `_`, history, prompt styling
and debugger behavior. API contracts live in [docs/manual/](docs/manual/README.md),
[docs/graphics-boundary.md](docs/graphics-boundary.md), [docs/input.md](docs/input.md)
and [docs/audio.md](docs/audio.md), rather than in completed task lists.

## Track H — remaining audio work

### H6. Later audio extensions

- [ ] Continuous PCM streaming with bounded buffering, underrun/backpressure
      policy and an audio-clock-driven producer. Do not assume one frame or
      worker message per sample; keep finite-playback/lifecycle guarantees.
- [ ] Stereo clips, looping and richer scheduling/mixing, with explicit limits.
- [ ] Decide separately on encoded audio loading/export, music synthesis and
      preset-file compatibility. Microphone capture is a separate permission
      and privacy design, not an implied playback extension.

## Correctness pass

### Milestone validation

- [ ] Run the full unfiltered pacing suite after the correctness changes.
      The frozen correctness snapshot passed all64 modules (recorded in DONE).
      Validate the newer integrated tree separately, including G6 and concurrent
      Track I/UI/editor changes.

The implemented correctness fixes and their bounded contracts are recorded in
[DONE.md](DONE.md#settings-replay-path-cases-and-cli-deadlines). The reference
checkpoint covers builtin settings entries, not arbitrary mutable environment data.

## Track G — OS clipboard and deferred native coverage

G1–G4 are implemented. G5 has practical sign-off for the user's Ubuntu/Tauri,
standalone Brave, QWERTY and Bluetooth-trackball profile. Completed observations
are in [DONE.md](DONE.md#track-g--unified-input-and-practical-acceptance).
The broader matrix below is **deferred**, not a requirement to repeat that profile.

### G6. OS clipboard text

Implementation and injected-backend evidence are in
[DONE.md](DONE.md#g6--explicit-os-clipboard-text-implementation-not-physical-acceptance).
Tauri explicit calls are automatic, with no Enable/opt-in/app confirmation;
browser operations retain genuine gesture/permission requirements. No polling.

- [ ] **Real OS consent and acceptance:** not yet authorized/performed. Obtain
      separate explicit consent to read/overwrite/paste non-sensitive shared text
      in an independently isolated target, including native multiline REPL
      staging/Enter/Copy and application-input isolation. Use
      `tools/browser/g6-clipboard-acceptance.md`;
      never scrape or secretly read previous content to restore it. Injected
      tests/native compilation are not physical certification.

### G5. Broader native certification — deferred

Use `tools/browser/g5-acceptance.md` and the isolated fixtures for any newly chosen
target. Keep evidence specific to engine/version, hardware, layout and gesture.

- [ ] **Physical Host+S coverage beyond the accepted profile.** Unobserved native
      Tauri completed-download details and other platforms/engines remain open.
      Preserve semantic busy refusal, repeat/release/custom-key behavior and
      session-image versus application/document Save distinctions.
- [ ] **Geometry/scaling variants.** Physical monitor/DPR changes, exact
      fractional-origin/partial-cell cases and complete supported-engine coverage
      remain unverified. CSS/emulated extents do not prove physical display scaling.
- [ ] **Pointer/wheel variants.** Unused auxiliary buttons, native capture-loss,
      hardware horizontal wheels and unobserved unit/chord combinations remain
      unverified. Do not invent releases or hardware units from synthetic events.
- [ ] **Secondary/chrome variants.** Keyboard-menu, unobserved capture-loss and
      other browser/chrome/WebKit boundaries remain open; canvas-only context-menu
      suppression must not affect external UI.
- [ ] **Real text/layout/IME.** Installed IME composition/cancel/candidate placement,
      dead keys, alternate layouts and focus loss during preedit need genuine
      observations. Preview must not insert and final replacement must apply once.
- [ ] **Paste/replacement variants.** Real autocorrect, selection drift,
      stale/ambiguous/out-of-window replacement and untested native shortcuts
      remain open. Current-profile contextless/selected Ctrl+V is already accepted;
      synthetic paste is not OS clipboard evidence.
- [ ] **Integrated ownership on new targets.** Mixed devices, external editable
      focus, zero surfaces, preedit/capture cancellation and fresh input must retain
      one reader without stale proxies/buttons or duplicate insertion.
- [ ] **Supported-engine matrix.** State which additional Chromium/WebKit/Tauri,
      OS/layout/hardware targets are required before repeating applicable groups.
      Reserved OS chords and units an engine never emits are limitations, not passes.

## Deferred from Track E

- [ ] **Compiler performance.** Profile the current runtime/build first. Evaluate
      direct known calls and guarded inlining of fixnum arithmetic, `car` and `cdr`
      without losing arity/type/error/resumption behavior. The E11 timing and byte
      figures in the history are not current baselines.
- **Open decision:** whether additional portable cog-lisp suites beyond the already
  vendored core/format/json/pretty close E or form a new phase. Do not reopen the
  settled language/kernel/worker/keyword decisions.
- Native macOS/Linux webview feature coverage remains in
  [TODO-TAURI.md](TODO-TAURI.md), not a reason to undo the compiled worker design.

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
      20×10 map of 64×64 tiles on layer 2, the matching slime walking the
      world on layer 1 over its shadow; normal artwork is rendered
      directly at 64px from SVG.
      Compiled `run-file` uses one `console-ui` loop with a transparent
      owned text0 File/Exit and View pause/grid menus. Arrows steer in smooth
      160ms steps, with immediate held-key continuation and no animation-clock
      reset; released keys finish the current step. Cached reflected water
      tiles alternate every400ms, and horizontal-only path edging removes the
      brown water seam. Ordinary motion redraws only the footer; menu/modal
      damage redraws only owned regions. Arrows steer with
      water/tree/bounds collision; a smooth CSS-pixel camera follows the
      interpolated player and clamps to exact world edges, pinning oversized
      viewports to zero. Deferred `set-tile-origin!` translates the full world,
      without cropping/rebuilding cells; every entity uses the same offset.
      The footer shows world tile/pixel-camera coordinates and controls. Space near the
      single sign touches it and opens a standard alert; its entity descriptor
      has a small ground/post collider swept against the slime's feet on each
      axis-aligned step. Standing behind the overhead board is allowed; walking
      through the post from either side is blocked. Native Y sorting handles
      front/behind overlap; touch requires standing on a nearby cardinal tile
      or the clear space behind the board. Modal completion repairs this text
      target, not the console. Mouse or F10/Alt+F plus Enter exits; Escape
      closes a menu/dialog or quits. Menus/dialogs and Pause freeze animation
      and movement, resize/recovery closes menus,
      them, and cleanup restores input and releases all three owned displays
      and graphics. Explicit
      `(demo-jrpg-scene 10)` retains a finite lower-resolution artwork test at
      the same 64px geometry under the reference's 256-call journal.
      Paces check movement in both, plus
      continuous compiled animation, keyboard/mouse File/Exit, transparent
      uncover, pause/resume, resize/recovery, Escape/abort cleanup and refused
      UI allocation without losing caller-owned displays. Both-VM pure checks
      cover passability/camera/proximity; compiled input checks cover arrow
      movement, water/tree/bounds refusal, fractional pixel camera travel,
      exact right/bottom clamps, oversized viewport/resize, sign
      interaction, modal pause/uncover, and View/shortcut pause/grid.)
      Optional sound now pre-renders bundled wall/pickup/rotate clips once
      per compiled run for quiet step/bump, sign touch and UI commands.
      View/Sound effects or M mutes; readiness-gated cues never activate or
      replay. One tracked voice belongs to the run and stops on menu/pause/
      recovery/mute/exit without stopping caller audio. Recording-backend
      checks in both VMs cover quiet load, cue gains/rate limits, asset failure,
      readiness and ownership; compiled UI checks cover mute, cleanup and
      visible refusal with continued gameplay. Physical listening is separate.
      Direct startup now allocates text0 before sound/graphics preparation,
      defers heavy library imports and paints a twelve-message loading tail,
      flushing/yielding a fresh frame at each stage. Normal UI replaces it;
      quiet load/finite smoke stay silent. Cold-start/native-presentation
      fixtures observe early stages, and Abort during loading releases the
      early plane and partial resources without console mutation.
      Finishing controls are implemented: F1/Help standard controls dialog,
      F2/File in-place restart reusing assets and keeping grid/sound preferences,
      facing/contextual hints,120ms blocked tint, and stage-boundary Escape
      loading cancellation under the same general-input scope. Restart clears
      motion/camera/animation/pause and refuses old held-arrow repeats.
      Graphics `--check "JRPG finishing"` covers cancellation, fresh runs,
      Help ownership, both restart paths/preferences and feedback. The actual
      app card is `tools/browser/jrpg-acceptance.md`; its physical boxes remain
      unchecked, not automatically certified by these fixtures.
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

- [x] Fix the compiled runtime's internal `define` in a named-`let` body
      (2026-12-18). Heap-frame rewind reran stable initializers even when their
      unboxed bindings had been assigned, overwriting saved procedures with
      unspecified. `lib/compiler/compile.lisp` now requires an unassigned
      binding too. Shallow/deep/repeated internal definitions, captured locals,
      scalar assignments, mutual/self recursion and mutable `let` pass against
      the reference, at default and forced-low depth marks; existing heap
      handlers and all 17 XML checks pass. Both compiler artifacts rebuilt
      from scratch and reach a byte-for-byte fixpoint; the actual worker's
      depth-2000 reproduction and debugger scratch-preservation regression
      pass. The I3 XML helper hoisting remains; no budgets were widened.

- [ ] Gradients and clipping in the raster library, then SVG's gradients,
      `use`/`symbol` and clip paths over them.
- [ ] `svg->sxml`, writing a normalized document back out.
- [ ] A Tiled `.tmx`/`.tsx` loader into F6 tile maps, on top of `xml`.
- [ ] An SVG viewer under `/usr/util`: a file rendered at several sizes, with
      what was refused (deferred in I1).
- [ ] Reference renders from an existing SVG renderer's test suite, once its
      license is checked (deferred in I1).


## Optional future work

- Gamepad and touch/pen implementation remain separate input milestones; do not
  advertise them through fake keyboard events. Raw disk images remain out of scope.
- Prompt completion popup/cycling and Unicode REPL line transport are later
  improvements, separate from the implemented token movement/completion and G4
  application text events.
- `/bin/man` may wrap existing `documentation`/`documentation-category` as a normal
  Lisp program. It is optional shell convenience, not a missing language primitive.
