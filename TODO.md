# TODO — remaining work

Completed work and its evidence live in [DONE.md](DONE.md). This file keeps only
open implementation decisions, correctness work and explicitly deferred acceptance.
Desktop-specific work remains in [TODO-TAURI.md](TODO-TAURI.md).

Related roadmaps: [console editor](docs/editor-roadmap.md),
[VS Code workbench](TODO-EXT.md) and [desktop/PWA](TODO-TAURI.md).
Shared EDIT application migration is tracked in
[#25](https://github.com/treytomes/wdos/issues/25).

Tracked verification blocker: [generic VS Code debugger integration timeout #5](https://github.com/treytomes/wdos/issues/5).
Tracked editor scan refactor: [linear scalar indexing and undo #7](https://github.com/treytomes/wdos/issues/7).

The current system is cog-lisp in a compiled worker, with a reference evaluator,
a case-sensitive restricted VFS, a CP4378×12 console and eight graphics layers.
Console3 is protected; graphics/input/audio resources are transient and require
explicit cleanup. Preserve ordinary printing, ports, `_`, history, prompt styling
and debugger behavior. API contracts live in [docs/manual/](docs/manual/README.md),
[docs/graphics-boundary.md](docs/graphics-boundary.md), [docs/input.md](docs/input.md)
and [docs/audio.md](docs/audio.md), rather than in completed task lists.

## Track H — remaining audio work

### H6. Later audio extensions

**TTS dependency boundary:** larger finite core/audio-synth clips now have a
media-derived sample cap rather than a five-second ceiling. The initial
`lisp-wdos/nlp/tts` acoustic-model/phoneme prototype (Phase1) can use those mono
clips without H6 streaming, stereo, looping or encoded audio. Its finite-audio
qualification card is `tools/browser/audio-longform-acceptance.md`.
Continuous mono PCM now has bounded streaming/prefill/backpressure/audio-clock
scheduling; see [docs/audio-streaming.md](docs/audio-streaming.md). Synthesis
algorithms, stereo and richer scheduling remain separate milestones.
Mono PCM streaming is complete: implementation, documentation, automated checks
and the user's successful example run are recorded in DONE.md. Broader optional
native qualification is not a blocker for that task.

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

Implementation, injected-backend evidence and practical Tauri acceptance are in
[DONE.md](DONE.md#g6--explicit-os-clipboard-text-implementation-not-physical-acceptance).
Tauri explicit calls are automatic, with no Enable/opt-in/app confirmation;
browser operations retain genuine gesture/permission requirements. No polling.
The user passed the described manual read/write/native multiline paste and Copy
round-trip check on2026-12-19. G6 is closed for that practical Tauri scope.
Further OS clipboard access still requires explicit consent; this is not blanket
authorization or universal platform/engine certification.

### G5. Broader native certification — deferred

- [ ] **G6 on additional targets:** browser API gesture/permission outcomes and
      additional engines/platforms remain unobserved. The accepted Tauri card
      does not certify every clipboard format, empty-clear case, shortcut,
      debugger/application isolation or hardware variant. Reuse
      `tools/browser/g6-clipboard-acceptance.md` with separate consent.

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

### I11. Later

- [ ] Gradients and clipping in the raster library, then SVG's gradients,
      `use`/`symbol` and clip paths over them.
- [ ] `svg->sxml`, writing a normalized document back out.
- [ ] Reference renders from an existing SVG renderer's test suite, once its
      license is checked (deferred in I1).


## Track J — JavaScript refinement, Lisp migration and JavaScript compilation

Work in this order: review/refine the existing JavaScript, decide what belongs
on the WASM/Lisp side, then build a Lisp-to-JavaScript compiler target. This
track does not replace the current compiled worker or imply a wholesale rewrite.

### J1. Review and refine the JavaScript

- [ ] Inventory the page, display/input, filesystem, OS/worker bridges and shared
      helpers; distinguish browser/native platform code from portable logic.
- [ ] Review correctness, ownership/cleanup, module boundaries, duplication,
      typing and performance. Establish measurements before optimizing.
- [ ] Refine the code in bounded changes with focused regressions. Preserve
      printing, ports, `_`, history, prompt/debugger behavior and platform policies.

### J2. Move suitable logic into WASM/Lisp

- [ ] Review what else can move from JavaScript into existing Lisp libraries or
      the compiled runtime: pure algorithms, validation and state machines first.
- [ ] Compare portability, runtime/transport costs and testability for each
      candidate. Keep DOM/canvas/native API access and trusted capability
      enforcement in the host where appropriate.
- [ ] Migrate selected candidates incrementally, maintaining public contracts,
      resource bounds and both-evaluator behavior where supported. Document what
      remains in JavaScript and why before proceeding to J3.

### J3. Build the Lisp-to-JavaScript transpiler

- [ ] Define the supported dialect/runtime contract and explicit JavaScript
      interoperability for objects, properties, methods and callbacks. Specify
      async behavior and unsupported features rather than silently approximating.
- [ ] Reuse the existing reader, hygienic macro expansion and variable/closure
      analysis; separate reusable compiler frontend work from Wasm-specific
      generation and add a JavaScript emitter.
- [ ] Build a generated-code runtime using suitable reference-evaluator
      components. Preserve truth semantics, exact numbers, mutable data,
      closures/assignment, multiple values and proper tail calls; explicitly
      scope conditions/restarts, suspension, `eval` and image compatibility.
- [ ] Emit static ES modules with build integration and source maps. Start with
      a small pure-logic module, then expand through reference/Wasm/JavaScript
      parity tests and an explicit host-interop fixture before migrating
      platform-facing application code. No browser `eval` requirement.

## Optional future work

- Gamepad and touch/pen implementation remain separate input milestones; do not
  advertise them through fake keyboard events. Raw disk images remain out of scope.
- Prompt completion popup/cycling remains a later improvement. Native multiline
  REPL paste and trusted Unicode line transport are implemented and recorded in
  DONE, separate from G4 application text events.
- `/bin/man` may wrap existing `documentation`/`documentation-category` as a normal
  Lisp program. It is optional shell convenience, not a missing language primitive.
- Auto-complete in the REPL.  Maybe a tab-completion mechanism of some kind, using a dimmer text color for a potential match?
- It would be helpful if the drop-down list for selecting a "/home" mount in the `wdos` toolbar remembered recently used folders.
- We can only seem to run 1 instance of Tauri `wdos` at a time right now.  I'd like to enable multiple instances.
