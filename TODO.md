# TODO — remaining work

Completed work and its evidence live in [DONE.md](DONE.md). This file keeps only
open implementation decisions, correctness work and explicitly deferred acceptance.
Desktop-specific work remains in [TODO-TAURI.md](TODO-TAURI.md).

## Next work

1. Obtain explicit human consent before **G6 real OS clipboard acceptance**;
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

I1–I10 and the completed internal-`define` compiler fix are archived in
[DONE.md](DONE.md#track-i--xml-raster-drawing-and-svg-graphics), including the
2026-12-18 full unfiltered Linux run. Only the enhancements below remain open.

### I10. Completed integration validation

- [x] Completed and archived, not abandoned or deleted. The frozen
      `77d9b9f` checkpoint plus fixture corrections passed all68 modules with
      zero failures,1895 checks and751 cog assertions (three documented skips).
      Closeout was integrated as `6e0bea6`; the full implementation/validation
      evidence is in DONE.md. Later changes, including Tiled, have their own
      scoped validation rather than inheriting that full-suite claim.

### I11. Later

- [ ] Gradients and clipping in the raster library, then SVG's gradients,
      `use`/`symbol` and clip paths over them.
- [ ] `svg->sxml`, writing a normalized document back out.
- [x] Tiled `.tmx`/`.tsx` loader on top of `xml` — **COMPLETE FOR THE
      EXPLICIT SUBSET** in [docs/tiled.md](docs/tiled.md), not all Tiled formats.
      Quiet optional `tiled` returns plain data and copied F6 matrices; one
      inline/external atlas, finite orthogonal/right-down CSV maps, rectangular
      object metadata and typed properties. Strict UTF8/bounded VFS reads,
      explicit unsupported-feature refusals, no parse-time graphics/writes/cwd
      changes. Evidence: `tiled`15 checks (both actual VMs; largest bounds
      compiled), `graphics`152, `xml`17, `application`25, `pwa`31; dedicated
      compiled I11 example/native-map/cleanup check (parent-review correction:
      owned plane, twice-successful runs, unused slot, caller busy preservation,
      instrumented actual bitmap quota and install/cleanup refusals), Wasm documentation5 and
      heap5, console scratch1, VS Code metadata/integration2, compiler rebuild/
      check, glossary/metadata checks, typecheck, atlas/shell/site passed.
      The full68-module I10 run remains historical baseline evidence, not a
      claim that this new tree passed the unfiltered suite.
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
