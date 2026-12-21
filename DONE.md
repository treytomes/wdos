# What wdos has built

## Tauri closes its console on explicit Lisp exit — 2026-12-20

Both compiled and reference kernels emit host-only `onExit` after explicit exit
has closed Host resources. The console page defers one normal current-window
close, granted only to the main Tauri window. Browser/PWA tabs stay open;
reboot, ordinary errors/debugger pauses and native worker faults never close
the window. Refusal notifies on the still-halted console, without retry,
restart, forced destruction or app-wide process exit. Shut down uses the same
explicit `(exit)` path, including nonzero statuses. Closing does not save images.
Window-exit11 checks include actual exits in both VMs, cleanup ordering, fake
worker fault/reboot messages, browser refusal and an injected native bridge.
PWA31, view-controls14, OS52, focused kernel exit2 and CLI exit3 checks passed;
typecheck and refreshed offline-cache/site builds passed.
No actual personal Tauri window was launched or closed by these checks.

## Default sound master gain doubled — 2026-12-20

The shared sound default is now2 rather than1, for finite clips and PCM streams
in fresh Hosts, including Tauri/browser app mixers. Explicit per-Host settings
still override it; recipe/voice gains, activation, queues and timing are unchanged.
Gain2 doubles unclipped sample amplitude (about+6dB), not perceived loudness, and
can clip at the unchanged output clamp. Unity remains explicitly selectable with
`(set-audio-master-volume! 1)`; fresh Host/reboot/accepted restore defaults to2.
Recording/native-mixer fixtures verify default gain and unchanged voice gain;
audio93/stream20 and documentation-parity5 checks passed, along with typecheck
and the compiler rebuild. No physical listening or personal Tauri launch is implied.

## VM integer zoom and fullscreen — 2026-12-20

The toolbar's display-demos link is replaced by fullscreen, immediately preceded
by an accessible1x..16x integer zoom slider. All installed and hidden-reserve
displays relayout against the chrome-free viewport divided by zoom; enlarged
rendering uses one backing pixel per logical pixel, smoothing off and pixelated
integer CSS blocks. Residual edge space stays black. Returning to1x restores
normal capped DPR. Zoom/fullscreen preferences persist in app/origin localStorage,
never personal VFS settings. Zoom and native fullscreen/windowed mode restore
automatically; browser fullscreen remembers intent but still needs a real click.
Initial observation/close teardown preserve intent, invalid storage defaults and
write refusal does not block controls. Persistence has four focused fixture
checks for reload/native success/refusal/storage failure/close behavior.

Pointer positions/pixel wheel deltas divide once by zoom; cell hit testing stays
logical and native candidate carets multiply once, with canvas origin and no DPR.
Nonempty trusted REPL blocks preserve data/caret/history and pending readers
through resize; empty readers reacquire their size-dependent prompt prefix.
Ordinary line editors keep their existing cancellation contract.
Fullscreen targets the whole browser document including toolbar, or the actual
Tauri window with a main-window-only setter permission. Actual state drives the
button; clicks serialize and refusals notify without commands/reboot/interruption.

Validation: view-controls14 (including persistence and prefix reflow), display35 (one existing skip), pointer23,
REPL-clipboard15, text11, layers31, compositing7, console45,
console-ui40, page-size7, input-integration7 and PWA31 passed. Focused compiled
kernel last-result2, debugger scratch1 and Host+C2 checks passed; typecheck,
atlas check and site build passed. An isolated in-app Chromium fixture observed
1x/4x/16x/1x backing/layout changes, smoothing off, retained red pixels, pointer
(17,25) mapping to cell(2,2), and real fullscreen entry/exit with stateful button.
`tools/browser/view-controls.html` reuses production toolbar/layers without a VM,
personal storage, audio or clipboard. Browser Escape/physical input and actual
Tauri fullscreen remain unqualified; no personal Tauri app was launched.

## H6 bounded mono PCM streaming — 2026-12-20

**Complete for the mono streaming scope.** The user subsequently reported
“The examples work.” This records practical acceptance of the two provided
examples, alongside the implementation/documentation/automated checks below.
Exact host/version, counters and optional Host+C/Abort/minimize observations
were not separately reported; broader native qualification remains unobserved,
not a blocker for this completed task. No universal gaplessness claim follows.

Core `audio-open-stream`/predicate/Write/Start/Status/Finish/Stop now provide a
continuous signed16 mono queue at8000..48000Hz. Open is silent priming; prefill,
then Start with20ms lead. Writes accept1..1912 samples atomically or return#f
with zero consumed; retain/retry the same chunk. Capacity1920..48000 samples and
64 chunks bound backing/native source count. Streams share the existing eight
voices,16MiB Host media reservation and master gain. No ABI/worker packet/fuel/
reference replay budget or activation policy was widened.

`src/os/pcm-stream.js` schedules consecutive BufferSource ends against the audio
clock, independent of frames and timers. Starvation is silence, one counted
episode per gap, then fresh scheduling without replay/catch-up. Finish drains,
Stop discards only its stream. Native completion callbacks reclaim resources,
never invoke Lisp. Snapshot counters saturate, completed chunks conservatively
release capacity, and no arbitrary-stall gaplessness/latency/RSS claim is made.
Sound-local controls33..37 extend the existing trusted fd/control transport;
`audio-capabilities` advertises support and stream limits. Reference control
receipts preserve accepted token identity and do not repeat chunks on replay.

Canonical stream tokens, including stopped/stale/container-held tokens, refuse
image save and incoming image data. Accepted restore/halt/owner close/suspension
share finite cancellation, never restart old streams; refused restore preserves
them. Existing finite voices remain unaffected by stream-local cleanup.

Both guarded examples load quietly and explicitly run through the compiled VM:
`audio-stream.lisp` incrementally generates48000 samples with bounded prefill/
backpressure/drain; `audio-stream-underrun.lisp` observes one deliberate gap and
resumes fresh input. Actual-VM tests use injected audio clocks, not real speakers.
Chapter14, glossary/editor metadata, `docs/audio-streaming.md`, example catalogs
and offline/site bundles were updated. The optional human listening card is
`tools/browser/pcm-stream-acceptance.md`; no agent OS audio activation or personal
Tauri launch occurred. The user subsequently accepted the working examples as
recorded above; the broader optional card is not fully observed.

Validation: streaming20, full finite-audio92, synthesis75, SFX22, PWA31,
Bfxr8 and application25 checks pass; documentation parity5, typecheck, compiler
rebuild/fixedpoint, atlas and site assembly pass. This is scoped current-tree
evidence, not a new frozen/unfiltered integration checkpoint. Logs:
`/tmp/opencode/pcm-audio-regressions.log`, `pcm-packaging-regressions.log`,
`pcm-documentation.log`, `pcm-compiler.log`, `pcm-fixedpoint.log`, `pcm-site.log`.
Stereo, looping, richer scheduling/mixing and encoded formats remain open H6 work.

## G6 practical Tauri clipboard acceptance — 2026-12-19

The user explicitly chose the short manual Tauri check and then reported:
“That test passed.” This accepts the described practical check: native multiline
REPL paste stays staged until Enter, the two forms produce3 and7, native Copy
round-trips both forms to a host scratchpad, the consent-only clipboard smoke
reports success, and the host receives `wdos-g6-safe-test` plus🙂 on the next line.
The smoke writes a known harmless sample before its has-text/read verification,
so prior clipboard contents are not inspected or covertly restored.

This is human-reported evidence for the user's existing Ubuntu/Tauri practical
profile, not an automated OS test. Exact app/WebKit version, session type and
isolation details were not separately recorded. No agent OS clipboard access or
personal/native launch occurred; the report grants no blanket future access.
G6 is closed for this scope. Additional browser permission/gesture behavior,
platforms/formats/shortcuts, empty clear and broader isolation/IME cases remain
deferred. The report does not certify SVG hardware rendering or master-volume
audibility. The acceptance card preserves those distinctions.

## SVG in the document viewer and per-Host audio master volume

The existing `(view filename)` now routes headed `.svg` files to a quiet optional
`lib/view-svg.lisp` preview, not a separate command. Text/Markdown/Lisp and
headless/redirected SVG retain console-view's row output. The preview owns text0/
pixel1 only when both slots/reserves are unused; one general scope and `ui-drive!`
preserve console cells/caret/style without a screen lease. Fit/100%/200%, Open,
pan and Quit use shared controls. SVG subset validation/render preflight preserve
the previous picture on refusal; viewport source clipping prevents header/footer
bleed. An image registry retains cleanup failures for final unwind. Uninstall/
release attempts all owned resources; genuine persistent Host failures may need
teardown. Relative/current-load/~ and case rules are retained, device paths refuse.

Six focused graphics checks cover both-VM pure sizing/path/pan, actual compiled
preview/scales/Open refusal/replacement, resize/recovery, console preservation,
repeat cleanup, caller reserves, instrumented bitmap quota and debugger Continue/
Abort. The full graphics158 and console-view23 checks pass. The guarded viewer
example loads quietly and uses the same `view` entry.

`audio-master-volume` and `set-audio-master-volume!` configure finite0..16 digital
gain per Host, originally unity default (now2, see above), zero mute; boost may clip. The existing pre-scale
becomes master/8 before the unchanged WaveShaper clamp. Original PCM/recipe and
per-voice gains, native curve/media budgets, completion and lifecycle remain.
No context/voice activation occurs on configuration. Current and future voices
change together; mixer disposal retains gain, fresh Host/restore/reboot now resets2.
Sound-local controls31/32 use existing27 with f64 replies; no type/ABI change.
The getter never creates a writer on reader exhaustion, and setter acquisition
failure does not open another owner for diagnostics. Mounted init may call it;
no personal init or `.wdos.json` was rewritten. Full audio71 checks pass, including
recording/native-like mixer tests, both-VM replay and quiet explicit example.

Typecheck, compiler rebuild/fixedpoint and documentation checks pass. The broader
application25/console-ui38/input-integration7/clipboard31/REPL-clipboard15 batch
passes. These are scoped results after the frozen69-module checkpoint above,
not a new unfiltered current-tree or physical GPU/audio/clipboard certification.
Logs are `/tmp/opencode/svg-view-tests.log`, `svg-view-graphics-full.log`,
`svg-view-text-regressions.log`, `master-volume-audio-full.log`,
`svg-master-integration.log` and `svg-master-documentation.log`.

Atlas/glossary/editor metadata/cache and site were regenerated from the merged
parent; PWA31 and compiler fixedpoint pass. The current extension gate is **not**
clean: its Node suite passes102/103 tests, failing the sibling lisp-wdos project
coverage assertion for `nlp/eliza/init.lisp`; generated metadata still passes.
This is retained in `/tmp/opencode/svg-master-pwa-editor.log`, not attributed to
the frozen checkpoint or hidden by skipping the extension module. Concurrent
extension/project work remains untouched.

For G6 the user chose a manual Tauri check with harmless shared clipboard text.
`clipboard-smoke.lisp` is quiet on load and explicitly writes a known sample
before reading it; no prior clipboard is inspected. The user subsequently passed
the short practical Tauri check, recorded above;
no agent OS clipboard test or personal/native app launch occurred.
The finite helper has two injected actual-VM checks: quiet load, one write before
two authorized sample reads, never prior content. The full clipboard33 checks
pass in `/tmp/opencode/g6-manual-smoke-fixture.log`.

## Archived I10 closeout and Tiled subset

The I10 integration closeout was completed and archived, not abandoned or
deleted. Frozen checkpoint `77d9b9f` plus narrow fixture corrections passed
all68 modules with zero failures,1895 checks and751 cog assertions (three
documented skips). Closeout was integrated as `6e0bea6`. Its detailed evidence
remains below; later changes have scoped validation, not inherited certification.

Tiled `.tmx`/`.tsx` on XML is complete for the explicit subset in `docs/tiled.md`,
not all Tiled formats. Quiet optional `tiled` returns plain data/copied F6
matrices: one inline/external atlas, finite orthogonal/right-down CSV maps,
rectangular object metadata and typed properties. Strict UTF8/bounded VFS reads
and explicit feature refusals precede any drawing. Parsing does not read images,
write files, change cwd or acquire displays.

Evidence: tiled15 (both actual VMs, largest bounds compiled), graphics152,
xml17, application25 and PWA31. The compiled I11 example/native-map/cleanup
checks include the parent-review correction: owned plane, twice-successful runs,
unused slots, caller-busy preservation, instrumented actual bitmap quota and
install/cleanup refusals. Wasm documentation5/heap5, console scratch1, VS Code
metadata/integration2, compiler rebuild/check, glossary/metadata, typecheck and
atlas/shell/site passed. The historical68-module run does not certify later
current-source additions. Completed detail was moved here from TODO.

## Current-source integration checkpoint before SVG/view and master volume

An unfiltered pacing run passed all69 modules in3095.41s on a frozen847-file snapshot
of HEAD `39226f01bb22294992d97071ce9465f59ac271a5` plus captured current-source
changes, including the then-in-progress extension work. Independent root/extension
dependencies were installed with scripts disabled; atlas check/generation,
compiler fixedpoint and typecheck passed before launch. All847 recorded source
hashes were unchanged through the run; no checks were skipped by filtering.
Manifest: `/tmp/opencode/integration-before-svg-view-source.json`;
log: `/tmp/opencode/integration-before-svg-view-full.log`.
It does not cover the subsequent viewer/master-volume implementation.

## Track I — XML, raster drawing and SVG graphics

Accepted 2026-12-17; I1–I10 closed 2026-12-18 after a full unfiltered Linux
validation of the integrated checkpoint `77d9b9f`, with narrow fixture corrections.
Standard SVG artwork is read through a general XML/SXML library and rendered by
a reusable pure Lisp raster library into owned images, tiles and sprites.
The accepted contracts remain in `docs/xml.md`, `docs/raster.md`, `docs/svg.md`
and manual chapters12/18–20, rather than a completed TODO checklist.

### I1–I9 implementation and documentation evidence

- **I1 — designs:** XML data/namespaces/refusals/bounds/writer, raster coverage/
  compositing/tolerance and speed budgets, and SVG's normalized v1 subset were
  accepted. Join/cap staging, translucent helpers, option spelling, reference
  uploads and hidden-layer selection were settled. Bytevectors/user records
  round-trip through compiled session images. Viewer/reference renders remain
  explicitly deferred.
- **I2 — pixel curves:** boot-loaded `draw-circle`, `fill-circle`, `draw-arc`,
  `draw-bezier` and `draw-thick-line` work in both evaluators, validate before
  effects, preserve edge-crossing geometry and blend each pixel once. Paces cover
  half-pixel flattening,1024-segment bounds and bounded posts. Manual12 and
  `docs/display.md` document them; `pixel-curves.lisp` loads quietly and animates
  compiled-only under the unchanged reference256-call replay limit.
- **I3 — XML reading:** `xml-read` produces SXML with UTF8/entities/references,
  caller namespace mappings, retained unmapped URIs, whitespace/comments options,
  DOCTYPE refusal/skipping, line/column errors and bounded node helpers.
  Small cases run in both VMs;1MiB text/65536-node/256KiB-value bounds are compiled
  checks, not a claim of reference large-document performance. Manual18 and
  `xml-read.lisp` provide runnable examples.
- **I4 — XML writing:** `xml-write` escapes deterministically and declares
  namespaces; both VMs round-trip Inkscape-, Illustrator- and Tiled-style fixtures
  in `tools/fixtures/xml/` (authored fixtures, not editor-export certification).
  Manual18 and `xml-roundtrip.lisp` cover editing/writing SXML.
- **I5 — RGBA images:** `rgba->image` uses staged operations209–212 with F4 quotas,
  cancellation, replay and session-image refusal, one upload per Host. Reference
  preflight refuses uploads beyond its unchanged journal capacity (about240KiB
  per line). Graphics/application checks cover upload/cleanup; manual12,
  graphics-boundary/display/OS docs and `rgba-image.lisp` describe the API.
  Historical desktop evidence: the I5 debug-window check passed28/28 with
  `--no-net` on2026-12-17; the Linux closeout did not repeat physical acceptance.
- **I6 — rasters/fills:** rasters, paths, transforms, nonzero/even-odd fills,
  4×4 anti-aliasing/crisp coverage, opacity and source-over work in both VMs.
  Paces compare exact bytes without transcendental transforms and the documented
  tolerance otherwise, validate limits and compiled image data/refused handles.
  Five interleaved-run minimums recorded at implementation:32×32 anti-aliased
  tile3.95ms compiled/5.35ms reference, crisp0.8/2.4ms;256×256 sheet569/854ms.
  Difference-array spans and a fast integral-float `exact` path met the accepted
  budget. These are historical measurements, not fresh closeout benchmarks.
  Manual19 and `raster-tile.lisp` demonstrate four tile types.
- **I7 — strokes:** transformed path-unit outlines implement miter/round/bevel
  joins and butt/round/square caps, bounded miters and rational round pieces.
  One nonzero pass avoids overlap repainting; both-VM checks pass. Manual19 and
  `raster-strokes.lisp` document/show each join and cap.
- **I8 — SVG validation:** `svg-load`, `string->svg` and `svg-validate` normalize
  viewBox, absolute path data, styles, colors, transforms and referenced-definition
  refusals. Both VMs validate the supported tile sheet; text/style-element fixtures
  and nested SVG are explicitly refused. Root id/style/transform become a group.
  `src/cog/images.js` seeds readonly `/usr/images` in all relevant hosts, including
  packaged editor assets. Manual20 and `svg-validate.lisp` explain the subset.
- **I9 — SVG rendering:** `svg-render`/`svg->image` traverse normalized data,
  implement viewBox/preserveAspectRatio, inherited style/group opacity,
  crispEdges and id/view-box selection. Both-VM checks compare direct rasters,
  nine alignments, meet/slice/none and hidden-layer paths. `jrpg-tiles.svg` and
  four-layer `slime-walk.svg` supply tiles/entity frames. Standalone applications
  carry readonly image assets, require XML/raster/SVG and render/clean up.
  The existing desktop fixture renders the sheet and reads a pixel; closeout used
  headless backends only. Manual20, `svg-tiles.lisp` and `svg-sprites.lisp` cover
  rendering, frame selection and tile seams.

Each step includes public documentation strings/generated glossary/editor
metadata, library/example inventories and offline cache entries. The wdos skill
and manual map route to chapters12/18–20. Chapter18–20 printed transcripts run in
both evaluators in XML/raster/SVG paces; graphics I10 checks compare chapter12
addition results and pixel planes byte-for-byte.

### I10 — integrated JRPG and full validation

`jrpg-scene.lisp` owns text0/sprites1/tiles2, with one general-input scope and
`ui-drive!`, no console screen lease. SVG artwork is prepared once at64px for a
20×10 world; finite `(demo-jrpg-scene 10)` retains lower-resolution reference
artwork at the same geometry. Smooth160ms motion caps40ms/frame and immediately
continues held arrows. The CSS-pixel camera follows interpolated feet, clamps at
world edges and pins oversized viewports to zero. Deferred tile origins430/431
translate the whole map; sprites use the same offset. No runtime asset uploads.

Ground-footprint sweeps prevent tunneling through the sign post while allowing
overhead overlap; stable native Y sorting handles front/back order. Space touches
only while standing in reach. Cached full-world water maps alternate every400ms;
horizontal path edging avoids brown seams. Damage-only owned text painting,
menus/modals/Pause, resize/recovery and partial-quota/Abort cleanup are paced.
The twelve-line loading tail paints before heavy imports/preparation and yields
fresh frames; Escape cancels through the same sequential input scope.

Help/F1 uses the standard alert; Restart/F2 resets motion/camera/time/pause while
retaining assets/grid/sound preferences and requiring fresh held-key edges.
Facing/context hints and120ms blocked tint give feedback. Cached optional quiet
SFX use readiness checks and one owned tracked voice; M/View mutes. Cleanup never
stops caller voices, and refusal remains visible without preventing gameplay.
Both-VM finite/model and compiled native-layer/input/recording-backend checks pass.
`tools/browser/jrpg-acceptance.md` remains an unchecked physical acceptance card.

**Authoritative closeout,2026-12-18:** `npm run paces` with no filters passed all
68 modules on Linux7.0.0-43-generic x86_64, Node25.8.2, in3106.92s (51m46.92s),
exit0. Module summaries report1895 passing checks,0 failures and3 documented
skips; the separate cog module reports751/751 Lisp suite assertions (nested suite
assertions are not added to that module-summary count). XML17/raster19/SVG18,
graphics151/examples147/PWA31/extension2 all pass together. The three skips are
the visible browser pacing page and two previously declared cross-REPL transcript
differences, not omitted Track I examples.

`npm run typecheck`, `npm run compiler -- --check`,
`node tools/manual-glossary.mjs --check`, extension
`node src-vscode-ext/scripts/generate.mjs --check` (787 entries),
`npm run atlas -- --check` (256 glyphs), `npm run shell -- --check`
(960e26d93954) and `npm run site` also pass, with atlas generated before testing/
site assembly. Evidence: `/tmp/opencode/wdos-i10-full-3.log` and
`/tmp/opencode/wdos-i10-site.log`; earlier full-run failures are retained in
`wdos-i10-full-1.log`/`wdos-i10-full-2.log` in the same directory.

The failures were stale exact `/dev` inventories in VFS/network/database/SQL/
process fixtures after clipboard/toast implementation. Expected lists now include
both real devices, retaining exact order/content assertions. The runner's failure
was propagation of its selected VFS subprocess, not a runner defect. No VM/replay/
fuel/geometry budgets, test deadlines or production sources changed.
This integrated run also closes the duplicated correctness milestone validation.
No OS clipboard/audio access, personal browser/Tauri profile, publishing or push
occurred. Windows EPERM/POSIX limitations from earlier validation are not claimed
fixed; broader physical/platform coverage stays separate.

Earlier Windows evidence (2026-12-18) ran modules individually after failures:
1406 checks passed, including Track I, while three symlink-permission checks and
seven POSIX CLI checks failed there as at pre-Track-I8c4bba0. That was not a single
green unfiltered run; the Linux run above supplies the missing I10 evidence.

### Completed internal-define heap-frame compiler fix

Fixed2026-12-18 before checkpoint77d9b9f: heap-frame rewind reran stable
initializers even when unboxed bindings were assigned, overwriting saved
procedures with unspecified. `lib/compiler/compile.lisp` now also requires an
unassigned binding. Shallow/deep/repeated internal definitions, captured locals,
scalar assignments, mutual/self recursion and mutable `let` match the reference
at default/forced-low depth marks. Heap handlers, all17 XML checks, the actual
worker depth2000 reproduction and debugger scratch-preservation regression pass.
Both artifacts were rebuilt from scratch to a byte-for-byte fixpoint; closeout
rechecks that fixpoint and the full Wasm/kernel suites. XML helper hoisting remains
harmless; no budgets were widened. `AGENTS.md` retains the compiler gotcha.

I11 remains open in TODO: gradients/clipping and SVG use/symbol/clip paths,
`svg->sxml`, a bounded Tiled TMX/TSX loader, an SVG viewer, and licensed external
reference-render fixtures. None was implemented or implicitly accepted here.

## System toast notifications inside wdos

`(require 'toast)` quietly supplies `toast! text [level [milliseconds]]`.
The system-owned canvas plane is above all eight application layers, including
REPL/debugger input and restoring console screen scopes. It takes no application
slot, changes no console cells/caret/style/input, and has no buttons, keys,
sounds, HTML overlay or OS notification integration. The old REPL paste banner
is removed; its native Paste/Copy feedback uses the same service as Lisp callers.

Queue/coalescing/promotion/expiry and final styled row layout are implemented in
`lib/system/toast-service.lisp`, evaluated in an isolated bare reference context,
not the user's suspended evaluator. The host supplies literal copied inputs and
schedules/composites it. No user macros, Host I/O, application callbacks or
message evaluation enter that context. This is not a separate OS thread; a
blocked page thread still delays rendering. Timers wake the normal compositor
and it sleeps after expiration, including with no console or active application.

Eight queued/three visible messages,256 Unicode scalars,250..10000ms,48-cell
panels/three body rows and2048-byte request packets bound the service. Same-Host
identical text/level coalesces. Pending duration begins on promotion; overflow
refuses. Tiny surfaces hide painting, unsupported glyphs project to `?`.
`/dev/toast` validates one complete JSON+LF record before committing; partial
close only cancels. It uses existing fd I/O and HostFiles replay, not new syscalls,
ABI or widened journal budgets. Owner tokens, queue and service VM are outside
session images. Teardown/accepted restore clear only that Host's messages and
descriptors; forged device image writes/refused restore have no effects.

The isolated service, provider, native compositor, timer scheduler, native REPL
bridge and both actual user VMs are covered in `tools/paces-toast.mjs`, alongside
the repl-clipboard and display/input/application regressions. The guarded
`system-toasts.lisp` example loads quietly and posts only on explicit execution.
No OS notification/clipboard APIs or physical app launches were used.
Logs: `/tmp/opencode/toast-tests.log`, `toast-regressions.log` and
`toast-documentation.log` in that directory. A concurrent editor-file addition
required the documentation fixture to load/list its real optional definitions
on both sides; no public names were filtered out to hide them.

Final focused results:17 toast checks and15 REPL clipboard checks pass;
layers28/compositing7/console45/input-integration7/application25/clipboard31
pass together. Five documentation-parity checks, typecheck, compiler fixedpoint,
31 PWA/two extension checks and site assembly pass. The headless CLI example
explicitly refuses the unavailable toast service. No full-unfiltered or physical
platform certification is claimed. Final logs are
`/tmp/opencode/toast-tests-final.log`, `toast-pwa-editor.log` and `toast-site.log`
alongside the regression logs above.

## Native multiline REPL clipboard staging

The top-level/continuation REPL now accepts supplied native plain-text paste
events at the caret through a transient proxy on its existing console owner.
No OS clipboard API is invoked automatically. Enter submits the reviewed block,
Shift+Enter inserts LF and Escape cancels it. Native Copy exports the whole
editable block, leaving the clipboard untouched when input is empty; output copy/
selection/IME editing are not added. External controls, debugger/application
reads and raw/TEXT scopes cannot inherit the REPL proxy.

Complete preflight bounds merged input to4096 UTF8 bytes and65536 visual cells;
CRLF/CR normalize to LF while Unicode/scalar data and tabs survive font fallback.
Invalid Unicode/NUL/control data and oversized edits refuse visibly and atomically.
A clipped viewport retains offscreen source/caret; one submitted block is one
history entry. Paste never executes or queues answers for a later program read.
Both readers process complete datums normally, preserving incomplete forms,
comments, string newlines, `_`, ordinary printing and syntax presentation.

The existing private trusted prompt path carries UTF8 to both actual REPLs and
compiled debugger reads; ordinary syscall6/application byte semantics and ABI26
remain unchanged. The runtime seed is rebuilt. Fifteen supplied-event/actual-VM
checks pass, including exact bounds, Unicode, history, input isolation, debugger/
stale proxies and cancellation. Input21, editor-token10, presentation27, console45,
text23 and both Host+C VM checks pass. Typecheck passes. Evidence is in
`/tmp/opencode/repl-clipboard-tests.log` and
`/tmp/opencode/repl-clipboard-input-regressions.log`.
Real OS clipboard acceptance remains the G6 consent gate; no such access occurred.

The clipboard31/application25/CLI21 integration batch also passes, as do the
compiler fixedpoint and five documentation-parity checks. The fifteenth REPL
check additionally covers a one-cell viewport without losing source or producing
an invalid caret. Native clipboard format/gesture behavior still needs the
separate human acceptance card, not inference from these fixtures.

The last-interactive-result regressions also pass in both evaluators, along with
31 PWA and two extension checks; site assembly succeeds after atlas/cache refresh.
These focused results do not certify the newer full concurrent parent tree.

A later PWA run caught a cache hash changed by concurrent source edits; no check
was suppressed. Regenerating the cache from the then-current tree and rerunning
passes all31 checks, and the site is rebuilt with that version. The initial
failure and rerun remain in `/tmp/opencode/repl-clipboard-pwa-final.log` and
`/tmp/opencode/repl-clipboard-pwa-rerun.log`.

## Host+C interruption and application Copy/Undo

The page and standalone application shell now interrupt only through the
configured Host+C chord (Right Ctrl+C by default). Ordinary Ctrl+C is no longer
intercepted globally or discarded by the console input owner; raw/general/TEXT
applications can receive Copy and Ctrl+Z Undo keys. The editor workbench's
existing explicit clipboard Copy action also accepts Ctrl+C, keeping F4 and
Ctrl+Shift+C aliases. This does not create selection/copy support in other apps
or perform automatic OS clipboard access. Terminal CLI Ctrl+C/SIGINT is unchanged.

The shared Host capture still owns repeated/down/up edges, including a C release
after Host release. Page fixtures and the Windows developer checker use that
same routing; the obsolete Ctrl+C predicate is removed. Current manual and
documentation entries distinguish Host interruption from application shortcuts.
Historical acceptance notes remain records of their original bindings.

Validation: both actual VM shortcut checks pass (compiled read/continue and
reference frame interruption), alongside45 console,7 input-integration and29
disk checks. The two compiled native-text editor example checks pass with
injected clipboard Copy on Ctrl+C and no debugger entry. Five documentation
parity checks, two manual-network checks,21 CLI checks, typecheck, the31-check
PWA suite and site assembly pass. These are synthetic/injected host checks,
not new physical keyboard/OS clipboard acceptance or a full unfiltered run.
Evidence logs are `/tmp/opencode/host-c-vms.log`,
`host-c-input-console-disk.log`, `host-c-editor-example.log`,
`host-c-documentation.log`, `host-c-manual-cli.log` and `host-c-pwa.log`
in the same directory.

The remaining integration batch also passes:25 console-ui,23 text,31 clipboard
and25 application checks (119s); see
`/tmp/opencode/host-c-app-clipboard-text-ui.log`.

## G6 — explicit OS clipboard text (implementation, not physical acceptance)

`(require 'clipboard)` quietly provides `clipboard-available?`,
`clipboard-has-text?`, `clipboard-read-text` and `clipboard-write-text!`.
Capability never reads/prompts; content calls take independent authorized
snapshots, preserve copied Unicode/empty text, and never consume the clipboard.
Write validates the complete scalar/UTF8 value before effects; empty explicitly
clears. Errors carry unavailable/permission-required/refused/busy/limit/invalid/
cancelled symbols, never empty-content or silent-success substitutes.

The trusted per-Host clipboard provider uses existing ABI26 fd/control27,
3072-byte packets and explicit commit/cancel, not terminal or graphics operations.
Text is at most64KiB UTF8; eight handles/one pending job per Host and four unfinished
realm jobs bound staging. Reference operations reserve the unchanged256-call/
1MiB journal before irreversible effects; read/write acceptance replays once.
Compiled interruption/continue rejoins the original job. Abort/halt/reboot/accepted
restore cancel unissued work; late issued writes may finish, without rollback or
covert previous-content reads. Returned strings are image data, not authority.

Tauri automatically registers text-only arboard3.6.1 native commands under
main-window/local-asset or configured-development-origin permissions. No Enable,
opt-in or per-call app confirmation. Its retained service is lazy (no startup
access); atomic admission precedes native scheduling. Browser/PWA content requests
publish external genuine-action buttons that invoke readText/writeText directly
in the real gesture; engine permissions still apply. Node/editor/initial standalone
hosts have no OS backend. Existing paste/shortcuts, input ownership, modal/editor
values, graphics and sound are unchanged.

Validation in the isolated worktree:31 clipboard checks pass, using both actual
VMs/worker, provider/codec/Host and injected backends; three native unit tests pass
without opening an OS service. Typecheck, compiler rebuild/fixedpoint, five
documentation-parity checks, generated metadata/glossary checks and31 PWA checks
pass. Full graphics142, CLI21, application25, audio63 and console-view21 checks
pass; input21, permissions15, console44, text23, pointer11, input-integration6,
editor-token10 and extension2 checks pass. Focused settings replay11, screen
scopes2, quiet clipboard examples2 and G5 examples18 pass.

The full console-ui module has19 passes and two documentation failures
(`ui-file-selection-dialog`, both VMs), reproduced against the immutable source baseline;
these predate G6. On integration into the newer parent, all21 console-ui checks
and all31 clipboard checks pass; the five documentation-parity checks, typecheck
and compiler fixedpoint pass too. The merged parent also passes all three injected
Rust clipboard tests and builds the site after atlas regeneration; no native app
was launched. This is not a full-parent/unfiltered validation
claim. Documentation parity also
now loads the actual lazy view/more declarations on both sides; more's missing
macro docstring was supplied without changing paging semantics.

Merged-parent integration also passes the11-module input/permissions/console/
text/pointer/input-integration/CLI/application/PWA/extension/Tauri-launcher batch
(71s), and all21 console-view checks on rerun. The first console-view run overlapped
the concurrent Markdown parser split: two checks reported the missing new parser
and an interruption check timed out. The isolated interruption rerun and complete
pager rerun pass without G6 source changes; retain the initial failure evidence
rather than treating it as an unfiltered clean run. Logs are
`/tmp/opencode/g6-parent-integration-regressions.log`,
`/tmp/opencode/g6-parent-graphics-audio-view.log` and
`/tmp/opencode/g6-parent-console-view-rerun.log`.

The merged-parent graphics suite passes all142 checks (110s). The combined
graphics/audio command reached its120s tool limit during audio, not a reported
test failure; audio rerun alone passes all63 checks (26s). Evidence:
`/tmp/opencode/g6-parent-graphics-audio.log` and
`/tmp/opencode/g6-parent-audio-final.log`. These are module-level results, not
a new full unfiltered current-tree run.

No real OS clipboard read/write/paste has been consented or performed. The
fake-only developer fixture and separate consent card live under `tools/browser`;
broader native/platform acceptance remains explicitly open in TODO. Public
contracts and cancellation/format limits are in manual12 and `docs/clipboard.md`.

This is the record of finished work: what exists, what it does, and how it is
checked. [TODO.md](TODO.md) carries what is still open; the design notes live in
[docs/display.md](docs/display.md), [docs/core.md](docs/core.md) and
[docs/os.md](docs/os.md).

wdos began as a display experiment — can a browser page reproduce a DOS console
faithfully? — and now boots a small machine behind that console: a kernel in the
page, a prompt, a line editor and a shell that answers the line you type. Nothing
is emulated hardware; the browser replaces it, and every surface is sized to the
page rather than to a fixed video mode.

## The display system

The presentation layer came first, because everything else draws through it. It
is a host-side compositor of eight layers, numbered 0 (front) to 7 (back), over
black, with six modes per layer: `off`, `solidColor`, `text`, `pixel`, `tile` and
`sprite`. All six are implemented, and a slot swaps in a display of the new type
when you assign `display.mode`, detaching the object you were holding — so the
pause scripts re-read the display after every mode change to prove it.

A color is a plain `{ r, g, b, a }` object with 0–255 channels, the same units as
`ImageData`; the palette is shared and frozen, `equals()` makes dirty checks
value-based, and `toCss()` is the only place a color becomes a string. There are
no hex strings anywhere in the layer code.

The page is the surface. A `page` descriptor carries width, height and DPR from
`visualViewport` where it exists, the canvas backing store is that size times the
DPR, and every display implements one `layout(page)` hook: the text grid
recomputes its columns and rows, the pixel buffer resizes and keeps its overlapping
corner, the tile layer recomputes its visible grid, sprites keep world
coordinates. One size change runs one layout pass over every slot's reserve, so no
layer is ever left at the old geometry. A zero-sized page paints nothing instead
of dividing by zero.

Compositing is strictly back to front, and every layer draw gets a clean context —
transform, layer alpha, `source-over`, smoothing off — so leaked state cannot
reach the layer above. A frame over the 16 ms budget warns once a second, and the
DPR is capped at 2. The loop sleeps: with nothing dirty or animating there is no
pending frame and no timer, a layer change wakes it, and a blinking cursor costs
one timer per phase flip rather than a frame per tick.

Text is a CP437 grid of 8×12 cells with per-cell foreground and background, an
inverse mode, wrapping and scrolling, the control codes 0x01–0x1F mapped to their
glyphs, and a line editor (`input()`) with Backspace/Delete/arrow/Home/End
editing, wrapping at the right edge, masking and Enter/Escape. The pixel layer has
the full primitive set with alpha blending and scrolling; sprites are centred,
scaled, rotated and tinted with culling and an `overlap()` helper; tiles support
odd-row and odd-column offsets, overlap and viewport culling.

All of that is held by paces rather than by hope: draw-call assertions, resize
survival, a leaked-context test, frame timing, and a browser mode that rasterises
real glyphs at the current DPR and drives the editor with real key events.

## The font, and owning it

The console draws from a 16×16 atlas of 8×12 cells, one cell per CP437 byte, white
on transparent, with the descriptor committed and a SHA-256 of the pixel buffer
inside it. The atlas image is generated, never committed, so it cannot disagree
with a checksum.

The face started as a vendored BDF that stated no licence. It has since been
replaced by the project's own sheet, `assets/fonts/oem437_12.png` — pixel for
pixel the same glyphs, so the console renders identically, but with no third-party
terms to track. `tools/glyph-sheet.mjs` decodes that PNG with nothing but
`node:zlib` and the five PNG filters, and feeds both the atlas generator and the
glyph paces, so `npm run atlas -- --check` compares the descriptor against the
sheet it was built from.

## The machine behind the console

The console stopped being a picture of a boot and became a machine running one.

**The host boundary.** `src/os/` defines `Memory` (a paged buffer with a
little-endian `DataView` ABI and UTF-8 helpers), `Host` (one numeric `syscall`
entry point) and `Machine` (a lifecycle of `off` → `running` → `halted` with an
exit code, and a host that refuses syscalls after exit). The ABI is numbered so a
JavaScript kernel and a compiled one call the same numbers, and the loader checks
the version before boot.

**The kernel.** It exists twice, in `src/core/sanity.js` and in `kernel/` as
`#![no_std]` Rust for `wasm32-unknown-unknown`, built by `npm run wasm` into
`assets/wasm/wdos-kernel.wasm` — about seven kilobytes. Both versions paint the
same screen, and a pace compares them cell by cell and color by color on a short
grid and a tall one, so drift between them fails the build.

**ABI v2, the plane.** The kernel asks the console for its size, paints a
characters plane and an attributes plane in its own memory and hands `present` two
addresses, so per-cell color costs no syscall per cell. Attributes are VGA bytes:
foreground low nibble, background high, sixteen CGA colors.

**The sanity run.** One step per 200 ms tick: a blue banner bar, a run of glyphs, a
double-line frame, a scroll done by moving cells, the verdict `sanity: ok`, and a
prompt with a blinking block cursor. A resize makes the kernel lay its plane out
again and replay, rather than stretching what is on screen.

**ABI v3, the line.** `read_line(buffer, capacity, origin)` is the console's line
editor as a polled syscall: `0` while a line is in progress, the byte count once
Enter is pressed, `-1` when the terminal has no editor, `-2` for a cancelled or
empty line. The bytes are CP437 cells and `origin` places the caret, so the kernel
describes its prompt once. After the prompt the kernel hands the caret over and
paints nothing while you type; without a keyboard it keeps blinking, so a headless
boot still ends the same way.

**ABI v4, output, and the shell.** `write_cells(buffer, length)` prints cells at
the console's caret — the same encoding `read_line` returns — so a program writes
to the prompt the console owns. On top of it sits the shell: a command table with
`cd` and `dir`. `cd` tracks a virtual path (`cd` alone prints it, `..` lifts a
level, a leading `\` roots, a name is uppercased), `dir` prints
` Directory of C:\…` and `(no files)`, and anything else answers
`Bad command or file name`. Because output goes through `write_cells`, the console
scrolls like a DOS one instead of the kernel repainting its plane.

## The filesystem, started

The filesystem behind the prompt has its first layer, checked headlessly and not
yet reachable from a syscall. `src/fs/path.js` normalizes and validates a path:
empty components and `.` drop, `..` pops but clamps at the floor, `/a/b/` and
`/a/./b/../b` both become `/a/b`, case is preserved, and a component over 255
UTF-8 bytes or containing NUL is an error. `src/fs/vfs.js` is a table of mounts
resolved by longest *whole-component* prefix — `/dev/console` belongs to `/dev`,
`/development.txt` to `/` — and a provider only ever sees the subpath, so `..`
cannot climb out of a mount. `src/fs/providers/memory.js` is the `Map`-backed tree
`open`, `read`, `write`, `seek`, `scan`, `mkdir` and `remove` operate on, with a
modified timestamp, a read-only bit and the negative statuses from
`src/fs/status.js`. `tools/paces-path.mjs` holds the normalization tables and
`tools/paces-vfs.mjs` the provider and the mount routing; [docs/fs.md](docs/fs.md)
is the design and [TODO.md](TODO.md) what comes next.

## The filesystem, from Lisp

ABI v5 is reachable from the prompt. `src/lisp/fs.js` binds `open`, `close`,
`read`, `write`, `seek` and `scan` as Lisp procedures over one machine's syscall
surface, staging paths and byte runs in a 4 KiB arena inside that machine's
memory, and adds `cd`, `cwd`, `pwd`, `current-output`, `set-output!`, `errno?` and
`errno-symbol`. Nothing throws for a disk: a negative status is the value
`(errno not-found)`, so a program guards a call once and carries on.

`src/fs/providers/console.js` is the device tree v5 can serve — `/dev/console`,
`/dev/tty` and `/dev/null` over a sink the machine hands it — and
`src/fs/root.js` is the tree a machine boots on when nobody passes one: memory at
`/`, devices at `/dev`. Text is bytes to a descriptor, so `(write (current-output)
"x")` and a script's redirect are the same call, and the console prints through
`host.printCells` at the same caret `write` uses.

The library is files: `src/lisp/library.js` holds `echo`, `ls`, `cat`, `cp`, `rm`,
`with-output` and the flag names as Lisp, `installPrograms` writes them into
`/bin`, and the REPL lists `/bin`, reads each `.lisp` and evaluates it before its
first prompt — a machine without `/bin` evaluates the same text from
`STANDARD_LIBRARY`, so both paths run one implementation. `rm` opens its target
with `truncate`, because v5 has no `unlink`: the entry stays and the bytes go.
The shift from `cd`/`dir` to `ls`/`cat`/`cp`/`rm` is the DOS command set leaving
the kernel. `tools/paces-lisp.mjs` drives it against a real tree.

## A filesystem that exists at boot

The machine no longer starts on an empty disk. `src/fs/root.js` mounts `/` on a
memory tree, `/home` and `/tmp` on trees of their own, and `/dev` on the console
provider, then seeds the root through `src/fs/seed.js`: `/etc`, `/bin`,
`/etc/init.lisp` and the seven programs `/bin` holds. Every write is preceded by
an existence check, so a second boot creates nothing and an edit to a program or
the boot script survives — the seed reports `{ created, kept, failed }` rather
than throwing.

`/etc/init.lisp` is the boot script and the library is what it loads:
`(load "/bin/cat.lisp")` and six more, each `read` plus `eval` over a file, so a
program is a file a person can read, edit or stop loading. `(load "/home/x.lisp")`
runs a script anywhere the machine can read. The REPL runs the boot script before
its first prompt, falls back to scanning `/bin` when there is no script, and to
`STANDARD_LIBRARY` when there is no tree at all; a machine that was never seeded
prints `error: /etc/init.lisp: not-found` once and boots anyway. The kernel's own
`cd`/`dir` are the fallback reference now, not the prompt. `tools/paces-lisp.mjs`
holds the boot group.

## History at the prompt

`TextDisplay.input` remembers what it accepted. The layer keeps a ring of the
last `historyLimit` lines (64 by default, and validated), Up walks it from the
newest, and Down walks back — with the half-typed line held as a draft while a
recalled line is in the editor and put back when the walk passes the newest.
Accepting a line remembers it unless it is empty or repeats the one before, so Up
stays useful; a recalled line is a copy, and editing it and pressing Enter adds a
new line instead of changing the old one. Escape, a resize and an empty Enter
remember nothing. `history` reads the ring out for a pace, and the REPL gets the
feature for free because the console keeps one text layer for every prompt.
`tools/paces-input.mjs` holds the five checks.

## The Lisp port begins

*History.* This section and the next tell wdos's first Lisp: a dialect of its
own, ported to the Rust kernel and compiled by `src/lisp/compile.js`. Track E
replaced both with cog-lisp's language, compiled by itself ("cog-lisp, compiled
by itself", below), and E9 retired the Rust kernel, `src/lisp/` and this
dialect. Nothing in these two sections describes the machine as it runs now.

`kernel/src/reader.rs` is the Lisp reader and printer, rewritten for the kernel:
`no_std`, no allocation, no panics. Values sit in a flat table of slots and text
in one byte arena, both `static` below `MAP_BASE` so they cannot land on the
screen; `wdos_in()`, `wdos_out()` and `wdos_parse(len)` are the whole interface,
numbers and the module's own memory like every other kernel call. It prints the
representation `repr()` produces, so the parity check in `tools/paces-lisp.mjs`
is a string comparison: fifteen sources — atoms, lists, quote sugar, characters,
strings with escapes, a comment — read the same on both sides, and the errors
the reader can answer (an unclosed list or string, an unknown character name)
are codes, never traps. What is not ported yet — brackets, quasiquote, dotted
pairs — answers an error until it lands.

Then the evaluator, in `kernel/src/eval.rs`: special forms, closures over a
linked chain of frames, primitives bound by name in a root frame, and a
`wdos_eval` that prints each form's value. The same pace compares 83 programs
against `src/lisp/evaluator.js` — arithmetic, comparison, `let`/`let*`, `if`,
`cond`, recursion (a factorial, a captured adder), lists and the predicates —
and every value matches, procedures included. Errors are codes where the
JavaScript one throws, and for a runaway form the kernel is the better of the
two: it answers an error where JavaScript exhausts its native stack.

Reals followed: `3.5` and `1e3` read as reals, `(/ 7 2)` is `3.5` while
`(/ 8 2)` still prints `2`, a fold stays exact until a real joins it, and the
printer writes `core`'s shortest round-trip form through a `core::fmt` sink, so
`1/3` prints the same sixteen digits JavaScript prints. A value that leaves the
finite reals is an error where the prototype writes `+inf.0` — an infinity
nobody can print helps no one.

Templates and text followed. The reader reads `` ` ``, `,` and `,@` as the forms
they abbreviate, and `quasiquote` fills a template in — `unquote` evaluates in
place, `unquote-splicing` splices, and a nested `quasiquote` puts the template
one level further out. Strings are bytes with the prototype's primitives over
them: append, length, substring, case, split, join, ref, the symbol conversions,
and `string->number`/`number->string`, with a 128-byte limit on what one call
builds.

Loops and recovery came next: a named `let` builds its procedure in a frame that
binds the name and calls it, `do` repeats test, body and step until the test
holds, and `guard` catches the body's failure code, binds an error object and
tries its clauses in order, raising the original failure when none matches. The
kernel's failures are codes, not messages, so a guard's object carries the
words the failure wrote into the module's failure buffer: `car: empty list`,
`unbound variable: foo`, `list-ref: index 4 out of range`, and whatever
`(error …)` was given. Printing followed: `display` and `write` append a line to
a separate output buffer and `newline` the empty line between, read through
`wdos_stdout()` and cleared per call, so a host sees what a program printed
without the printed values mixed in. Type errors name the primitive that asked
(`+: not a number: "a"`), and a value that leaves the finite reals prints the
way `repr()` prints it (`+inf.0`, `-inf.0`, `+nan.0`) rather than failing — a
NaN prints but no numeric primitive takes one, as the prototype's `num` refuses
it. A string counts characters: `(string-length "héllo")` is 5, `(string-ref
"héllo" 1)` is `#\é`, `#\😀` is one character, and `substring`, `string` and
`string-split` walk code points out of the UTF-8 bytes. What the port still does
less of than the prototype is case mapping, which here knows ASCII only.

The compiled shell followed: `lisp` at its prompt blanks the console into a Lisp
prompt of its own — `wdos lisp 0.1.0`, `> ` — and every typed line runs through
`wdos_repl`, the ported evaluator over a session that remembers its definitions
from line to line. Output lines come first, then the value, definitions stay
quiet, and a failure prints `error: <words>` and returns to the prompt; `exit`
hands the console back to the shell. The pace types a session into it and
compares every row with what `LispSession` answers for the same text, so the
screen is the measure.

The files came next, and with them the page. The prompt's session is given the
fourteen calls `src/lisp/fs.js` gives it — `open`, `close`, `read`, file `write`,
`scan`, `unlink`, `load`, `current-output`, `set-output!`, `errno?`,
`errno-symbol`, `cd`, `cwd` and `pwd` — each one a syscall away from the same
tree the JavaScript
bridge used: a path is
resolved against the session's directory, a failure answers `(errno not-found)`
rather than throwing, and `load` reads a file into the heap and evaluates it in
the session's own frame, so a definition outlives the script that made it. The
heap takes as much as the file is — its size comes from a seek to the end — so a
large script loads whole, and only one over a megabyte is refused. A provider
that refuses that seek is read forward instead, into a block that doubles. The
console is a file like any other, so output has a descriptor from the first line.
`cd` moves that directory with the shell's own probe — resolve the path, open it,
list it, close it, so a file answers not-a-directory and the directory stays —
and answers the path it moved to; `cwd` answers it as a string, and `pwd` prints
it and returns the empty list, which the prompt's quiet list keeps off the
screen. A pace walks `/` to `/etc`, reads a file by a relative name from there,
checks that a missing directory and a file are both errnos that leave the
directory alone, and walks back to the root.

Boot is then the prototype's three steps: `boot_lisp` reads `/etc/init.lisp` into
the input buffer and evaluates it — the seed's script loads the programs in `/bin`
— and a machine with no boot script loads every `.lisp` in `/bin`, and one with
neither evaluates the standard library, which `npm run wasm` generates from
`src/lisp/library.js` so the two cannot drift. Boot prints output lines only, so
the screen is the banner and the prompt with the programs behind them.

`public/app.js` now fetches `assets/wasm/wdos-kernel.wasm` and boots the compiled
kernel with `{ entry: 'lisp' }`, so the page has no page-side Lisp runtime and
`src/core/repl.js` is gone: the screen paces that booted it now boot the compiled
prompt, and the offline shell precaches the module instead of a source file. A
session that fills its arena or its bindings answers `error: out of space: this
session has no room left; type reset to start over` instead of an empty `error:`,
and a pace fills one to prove it.

`reset`, typed at the prompt, is the way back. It is the reset the host exposes —
the heap and the tables that index it go back to what they were before boot —
followed by the filesystem bindings and the boot scripts, so the next line
evaluates in a fresh session with the standard library behind it, and the editor
gets a new line buffer from the heap. The console keeps what it printed; before
this, a full session answered nothing until the page was reloaded. A pace fills
the tables, has a definition refused, types `reset`, and checks that a new
definition computes and that `echo` from the boot scripts is back.

A name can leave its directory now. ABI v6 added one call, `unlink` (`14`), the
syscall `Vfs.remove` had been waiting for: the host copies the NUL-terminated
path out of memory and hands it to the tree, so `-2` is a name that is not there
and a non-empty directory or the root is `-7`. The prompt binds `unlink` over
it, and `rm` in `/bin` is that call instead of an open-for-truncate that left an
empty file behind. A pace writes `/tmp/gone.txt`, lists it once, removes it,
checks the listing no longer holds the name and that opening it answers
`(errno not-found)`, and removes it again to see the same answer.

A filesystem call that cannot answer at once now says so without losing its
place. The ABI has one integer to return, so a retried `open` could not tell
"still working" from "start again": the host starts the work, answers `-1`, and
remembers the request under the call and the arguments that mean it — for `open`,
the copied path and the flags, not the address they were staged at. Every retry
with the same identity answers `-1` and asks the provider nothing; the retry that
finds the request settled takes the fd it produced and drops the entry, so a file
that was not there yet arrives on a later tick and a handle is counted only for
an open that succeeded. The table holds 32 calls per machine and answers `-8`
past that, a halt clears it, and a handle that lands after the halt is closed as
it arrives. Seeding says plainly that it needs a provider which answers at once.
Paces hold a fake asynchronous provider open, prove one provider call across
retries, take the fd, fill the table, and check both halt orders leave nothing
open.

`/home` has a store. `src/fs/providers/opfs.js` is the Origin Private File System
behind the mount the table reserved for it, and `createRoot({ home })` puts it
there without any other path moving. Its browser surface is handed in — a
directory handle, `navigator.locks`, a worker bridge — so the real provider runs
headless against a fake tree, and the DOMExceptions OPFS throws become the
numbers the ABI speaks: `NotFoundError` `-2`, `QuotaExceededError` `-5`, a lock
held elsewhere `-8`, `InvalidModificationError` `-7`. A file opened for writing
takes the Web Lock named `wdos:<path>` with `ifAvailable` and frees it on close,
so a second tab is told busy instead of hanging.

Two backends sit behind that one interface. With a worker's sync access handle
every call answers at once; without one the provider reads a `getFile()` snapshot
and writes through `createWritable()`, so every call answers a promise and the
kernel sees `-1` until the host hands it the answer. A write commits in one
staging of its own, because `createWritable()` shows its bytes to nobody until it
is closed and a program that writes a file and walks away never closes it: the
name holds what was written as soon as the call answers, so a script written at
the prompt (`(write (open "/home/s.lisp" 14) "…")`) is one the next `compile`
reads. A read handle still reads the snapshot it was opened on, so a program that
writes a file and reads it back uses two handles, and `mkdir` asks before it
creates, because OPFS would call an existing directory
a success where the memory provider answers `-7`. The page asks
`navigator.storage.getDirectory()` for the origin's tree, hands it and
`navigator.locks` to the provider, and passes the result to `createRoot` as
`home`: a program that writes `/home/notes.txt` writes the browser's own store,
and the file is still there after a reload. A browser with no OPFS keeps `/home`
in memory and says so once.

The page says what the store is. `src/os/home.js` decides once, before the machine
boots: a browser with no `getDirectory`, one the origin refuses its tree, or one
whose file handles have no `createWritable` keeps `/home` in memory, and every
case ends in one console line — the origin, the room
`navigator.storage.estimate()` reports, and whether one `persist()` was granted:

    home: 127.0.0.1:3061, 0.0 MB of 276.5 GB used, not persisted

The line goes into `/etc/store.txt`, and the seeded `/etc/init.lisp` prints it
when it is there, so it lands between the banner and the prompt and a prompt can
`cat` it later; a machine with no store prints nothing. The page takes no worker:
a provider in a worker still answers over `postMessage`, so the kernel polls it
the same way and the sync-access-handle backend buys only the browsers without
`createWritable` — which the page refuses instead, rather than mounting a store
that answers `-7` to every program. `tools/paces-browser/store.js` is the check
for the claim none of the headless paces can make: served from the repository
root, it writes a token through the page's own `/home`, reloads, reads the token
back, removes the file, and reports `pass`. It passes in Chromium — 53 bytes
written, the same 53 read after the reload, the origin's tree empty afterwards.

The desktop shell has its computer's disk on the same table. `src/os/native.js`
already carried the six `fs_*` commands — stat, list, read bytes, write bytes,
mkdir, remove — each an async IPC call into a root the app scoped for itself;
`src/fs/providers/host.js` is the provider that makes them a mount, and
`createRoot({ host })` puts it at `/mnt/host` with an empty `/mnt/host` directory
on the root tree so a `dir` can walk to it. Only the desktop passes a bridge:
in a browser there is no `/mnt` at all. The bridge is whole-file, so a handle
keeps the file and commits it on `close`, `create` writes nothing until then, and
only open, scan, close, mkdir and remove are round trips — a listing asks once
per handle, not once per name. Failures arrive as the strings Rust's `io::Error`
prints, and `hostStatus` reads them into `-2`, `-3`, `-4` or `-7`; `mkdir` and
`remove` are stricter than `create_dir_all` and `remove_dir` for one reason, so a
program cannot tell the mounts apart. `tools/paces-host.mjs` drives the real
provider against a tree in memory that throws those same words — seven checks,
none of which needs Tauri — including one that opens, reads and closes a host
file through a machine's own syscalls, waiting out the `-1` the open answers
with and taking the read from the bytes that open brought in.

The network is a device too. `src/fs/providers/net.js` mounts at `/dev/net` and
makes the path the URL — the first component is the host, the rest is the request
path, so `(cat "/dev/net/example.com/docs/index.html")` reads
`https://example.com/docs/index.html` — and takes `native.httpRequest` as one
promise, which is `http_request` in the desktop shell. The body of one request is
the file: it is fetched at `open` and served from the handle, so open is the only
call that crosses the network and the kernel's pending answer does its work once.
A response's status is the file's status — 2xx the body, 404 and 410 `-2`,
everything else including a refused connection `-7` — and writing, `mkdir`,
`remove` and a climbing path are `-7`. There is nothing to list under `/dev/net`,
because a host is a URL and not a name, but `/dev`'s provider lists `net` so the
mount shows up beside the console. A browser is not offered its own `fetch` in
its place: CORS would hide the status a program is meant to read. Seven checks in
`tools/paces-net.mjs` run the real provider against a transport in memory — the
URL a path builds, a body read in pieces and seeks, 404/410/500/refused, the
read-only refusals, the size limit, and a machine reading a URL through its own
syscalls with one `-1` and no second request.

The device also bounds the wait. A request that has not answered in ten seconds
is `-8`, `(errno busy)` to a program — something to try again — where the
bridge's default would have left a `(cat ...)` answering pending for thirty, which
no program can tell from a stopped machine. The same deadline goes down to the
bridge as `timeout_ms`, so the desktop's `reqwest` request is abandoned and not
just ignored, but the answer is the device's own timer either way: a transport
that ignores the field, or one that never settles at all, still gets the program
its error. A bridge that gives up before the device does is `-8` too: the words
`http_request` rejects a timed-out request with are read as the same status, while
a refused connection keeps its `-7`. Three checks hold it: a stalled transport
answers `-8` in a few milliseconds with the deadline on the request; a machine
that opened the URL through its own syscalls sees `-1` and then `-8` instead of a
hang; and a rejection that names the wait running out — `operation timed out`, or a
`TimeoutError` — is `-8`, where one that names a refusal is still `-7`.

The reading is a flag and not a sentence now. `http_request` rejects a failed
request with `{ timed_out, message }`, because `reqwest::Error` has `is_timeout()`
and a message cannot carry an answer, and `httpFailure` turns that — or a `fetch`
its abort signal ended — into an error with `timedOut` on it. `/dev/net` answers
`-8` for the flag and `-7` for everything else, and a pace holds the other side of
it: a failure whose message says "timed out" but carries no flag is `-7`, so no
message can ever become `busy`.

Records outlive the machine in a device too. `/dev/db/<key>` is one record, read
and written like a file, `dir /dev/db` is the list of keys, and
`src/fs/providers/db.js` takes a `Store` — `get`, `set`, `remove`, `keys`, all
promises — so the page hands in `src/os/store.js` over `localStorage` and a pace
hands in a map. It is the one device a browser gets as well as the desktop, because
the storage is the platform's own on both. Keys are flat by design: one path
component each, `mkdir` is `-7`, `/dev/db/a/b` is `-2`, and the root cannot be
removed, since a key that is also a parent could be a file or a directory and not
both. A write reaches the store on `close`, as on the host mount, so a program that
writes a record and reads it back uses two handles, and a `truncate` is staged the
same way instead of emptying the record the moment it is opened. `webStore` keeps a record as
base64 under a `wdos.db.` prefix, so a `0x00` in a record survives a text-only
storage and another key in the same storage is not a record. Seven checks in
`tools/paces-db.mjs`: the mount and its place in `dir /dev`, the staged write, the
`-2` until a create, the sorted listing asked for once per handle, the remove and
the refusals, a slow store waited out by a machine's own `open` and `close`, and the bytes round trip through `localStorage`.

A directory the user picks is a mount too, in the browser. `src/os/picker.js`
takes the picker as a function, asks the permission inside the picker's own gesture
— `queryPermission` first, so a remembered grant is not a dialog, and
`requestPermission` only for a `prompt` — and mounts what it answers at
`/mnt/<its name>` as an `OpfsProvider`, because a picked directory and OPFS answer
the same File System Access calls. `/mnt` and the name under it are made on the
root tree first, the way `/mnt/host` is, since a mount is not an entry in a
directory. A cancel, a refusal and a browser with no picker are answers and not
throws: `{ mounted: null, reason }` with `cancelled`, `denied` or `unsupported`,
and the tree is left exactly as it was; picking the same name twice answers
`{ mounted, already: true }`. The page offers it as `await wdos.mountPicked()`,
because the gesture has to be the caller's. Six checks in
`tools/paces-picked.mjs` run the real mounting against a fake picker and the fake
directory tree the OPFS paces already use: the mount under its own name and a file
in it read through the tree, a cancel, a refusal and a grant, the second pick of a
name, a file written through the mount while holding its Web Lock, and a missing
picker or a name that is not one path component.

It is reachable from inside the machine: **Ctrl+O** opens the picker. The console
already leaves every ctrl chord alone — `_inputKey` returns early on one — so the
line being typed survives the press, and the page listens for the chord before the
console does. The result is one line at the console, through `/dev/console` like
any program's output: `mounted /mnt/docs`, `already mounted at /mnt/docs`, or `no
directory mounted:` and the reason. `isPickKey` and `pickedLine` are the two pieces
of that, both paced headlessly; the page's own `await wdos.mountPicked()` is the
same pick for a caller outside the console.

Printing while a prompt is open no longer lands on the line being typed. It did,
and a browser check was not possible here, so the case was reproduced through the
real kernel and console in Node first: `print` now takes the prompt off the grid,
writes the text where it was, and draws the prompt and the typed line again below
it. The cells in front of the editor's own prompt — the kernel's `> `, which the
editor does not own — are kept and moved with it, so the marker is not lost either.
An answer therefore appears as a line of its own above the prompt, the line the
user was typing is unchanged and still editable, and the editor's origin moves so
the next key repaints in the new place. Two checks in `tools/paces-input.mjs` (the
open prompt, and the bottom row where the print scrolls) and one in
`tools/paces-lisp.mjs` (a real REPL with half a line typed and a line written to
`/dev/console`) hold it.

That was then tried in a real browser — headless Firefox through geckodriver,
because the page tools were not available — and the page did not boot at all:
`navigator.storage.persist()` never settles there, so `openHome` waited forever
and the prompt never appeared. `openHome` now waits two seconds for the store's
directory, estimate and persistence ask; an ask that has not answered makes the
line read `not persisted`, and a directory that has not answered leaves `/home` in
memory with the reason. With that fixed the browser shows the whole thing: typed
`dir /m` at the prompt, pressed Ctrl+O, and got
`no directory mounted: there is no picker here` on the line above, with `> dir /m`
still on the prompt and `x` typed onto its end. Firefox has no
`showDirectoryPicker`, so its message is the no-picker one; a Chromium cancel is
covered by the paces, not by a browser I could open.

A form is no longer one line. The prompt keeps what has been typed in a 1 KiB
heap buffer and asks the reader whether it stops in the middle of a form; while it
does, the prompt prints `.. ` and waits for another line, and the whole source is
evaluated once when the last line closes it. The kernel reader grew `-4` for
"unfinished", apart from `-1` for "not a form", and remembers where it stopped so
the prompt can say `missing ) at end of input`, `unterminated string` or
`unexpected end of input after #` — the same words the JavaScript reader gives, so
the prototype and the compiled prompt answer a given text alike. An empty line at
`.. ` gives the form up with that error, which is the way out of a mislaid
parenthesis, and a source over 1 KiB says `error: form too long` instead of being
cut. A grid change in the middle of a form keeps the source and the `.. ` prompt:
the console ends its editor on the resize and the read that answers with no line
is no line of a person's, so the prompt writes the continuation prompt again
rather than the shell prompt, and never reports a form that nobody gave up. Paces
type a definition over two lines into the compiled prompt, read the value it
produces, resize the console in the middle of a second one, give a third up with
an empty line, and check that a stray `)` is still an immediate error rather than
a form to finish.

A session can leave as an image. `wdos_image` writes the heap and the words that
index it — the counters, the root frame, the directory the file calls resolve
against, and a form that was still being typed — into a staging area above the
heap's limit, and `wdos_image_load` puts them back into a freshly booted prompt,
which carries on with the definitions and the directory. The screen and the open
handles are deliberately left out: an image fits a window of another size, and a
file a program had open is not open in the machine that loads it. The fixed map
is what makes this work at all: a boot allocates the same buffers at the same
addresses, so the image's bytes land where its addresses expect them. A bad image
is refused with `-7` rather than loaded, and a session with a file call still out
refuses to be taken at all (`-8`). `src/os/image.js` is the host's side;
`tools/paces-lisp.mjs` saves a session, loads it into a fresh machine, and calls
what the saved one defined, with the directory it had left the session in.

The prompt reaches it two words at a time: `save /home/session.img` writes the
session to a file the machine can see and says how much it wrote, and
`restore /home/session.img` reads it back and says how much it read. A missing
file is one line, `error: cannot restore /home/nope.img: -2`, not a halt.

The record holds twelve scripts, and a thirteenth used to go quietly. It does not
now: the prompt answers `script not recorded: /home/x5.lisp` at the moment it gives
the script up, and `save` adds the count to its line, `saved /home/lost.img: 2031
bytes (2 scripts not carried)`. A person can see that the image is smaller than the
session it came from, instead of finding out at the next restore.

That count is in the image as well (header word 12), so `restore` says what the
image was saved without: `image was saved without 2 scripts`, on its own line
after `restored /home/short.img: 2031 bytes`. The machine that loads an image
learns what it lacks without having been there to see the line the save printed.

The page has the same two words as a control beside the console: `save image`
hands the session to the browser as a download and writes the same bytes to
`/home/session.img`, where the browser's store keeps them, and says both at the
console: `saved session.img: 133017 bytes and /home/session.img`. The list beside
the button offers the images `/home` already holds, so a restore needs no dialog,
and `from a file` takes one from the disk. The list is filled when a person reaches
for it as well as at start, because the store answers asynchronously and a stale
list of images is worse than none. The button does not load an image raw; it calls
`wdos_image_resume`, which is the prompt's own path — the image is checked, its
scripts go back into the tree, the session starts over, the lines are printed —
so a session that has been typed at restores the way the word does and the line
reads `restored image: 2031 bytes`, because a button has no path to name.

A count is not much to act on, so the record now names what it refused: the block
carries up to eight paths after its entries, and the restore prints one line each,
`load again: /home/x5.lisp`, so a person knows what to load again. A session that
lost more than eight ends the list with `and 2 more, not named`, because a count
that hides behind a list is the silent loss again. The block starts with `SCR2`,
so an image saved with the first layout is refused instead of being read as this
one.

An image carries the scripts its programs came from. The session records each one
as it loads — the boot scripts as a copy in the heap, because the input buffer is
filled again by the next one, and each `load` at the address its text already sits
at — in a heap block that travels with the heap section. `restore` writes those
files back into the tree from the staged image before the session starts over, so
a machine whose tree has nothing in it boots the image's own `/etc/init.lisp` and
`/bin` programs rather than failing to read them, and a session that resets
afterwards still has the library. A tree that will not take a script costs one
line and the restore goes on; a script under a directory that is not there needs
the directory, so the ABI gained `mkdir` (version 7) and the restore makes each
prefix it needs.

`restore` starts the session over before it loads, so it means the same thing
whatever the prompt had done before it: an image's bytes are at the addresses a
a boot hands out, and a prompt that has been used since holds its buffers
somewhere else. The prompt says so in a line of its own, `session started over`,
so the price of an image landing where its addresses point is visible and not a
`malformed form` three lines later. The image is checked before anything is
started over, so a file that is not an image costs a line and nothing else. The
path is copied out of the input buffer first as well: the boot scripts read their
own text into that buffer, and the first version of this printed the restore's
answer with a path taken from `/etc/init.lisp`. Taking
the prompt words made a real fault show: `reset` allocated its typed line after
the boot scripts instead of before, so a reset prompt's heap was not laid out like
a freshly booted one and an image loaded into it read a definition of the wrong
shape. `reset` now allocates the line first, exactly as a boot does, and a pace
saves, resets, restores across the reset and calls the definition the file
carried.

The prompt polls. Neither evaluator can suspend inside a form, so the retry is
the line: the file primitives log the calls the line made — number, arguments,
answer, and the bytes a `read` or `scan` delivered, since those two move an
offset — and a line that stops on `-1` is evaluated again from the top. Replayed
calls answer from the log, so a write or an `unlink` happens exactly once; the
call that stopped is logged as pending and asked again live, where the host joins
the request already in flight. `src/lisp/fs.js` unwinds with `PendingCall`, a
plain `Error` a `guard` cannot catch, and `LispSession.evaluate(source, {
retry: true })` runs the line again; `kernel/src/lib.rs` does the same with
`ERR_WAIT` out of `Machine::step` and the log in `lisp_tick`. 64 calls or 32 KiB
of replayed bytes is the limit: past it the line stops replaying and a `-1`
reaches the program as `(errno pending)`, because a line too big to run again
must not be stopped. One pace reads `/home` through the OPFS provider from the
Lisp prompt and another from the compiled one, and both list the file, read it,
see the errno for a name that is not there and unlink it.

That was proved in a real browser, and the first run found something the paces
did not. Typed at the page's prompt, `(open "/home/notes.txt" 14)` answered an
fd, `(write fd …)` and `(close fd)` committed it, and the origin's tree held the
file; after a reload `(cat …)` gave the bytes back. But `(cd "/home")` answered
`(errno bad-handle)`, and the syscalls under it said why: the kernel's `cd`
opened the directory, asked it for a listing that was still out, and then closed
the handle anyway, so the retried `scan` found a dead fd. `file_now` in
`kernel/src/eval.rs` answers `ERR_WAIT` the moment a call has not settled, and
`cd` and `load` — the two operations that make several file calls — go through
it, leaving the handle open for the attempt that asks again. Both paces now
`(cd "/home/docs")` and assert the path comes back, which is the shape this bug
had.

The shell screen ran its own `cd`, `dir` and `cat` once, so a wait there printed
`cannot cd: -1` and left the handle open. It waits now, the way the prompt does:
`read_command` keeps the typed line when a file call is still out, the commands
stop at the wait with the handle open, and `cat` is a command the shell did not
have at all.

That last part needed a fix in the host. A `read` or a `scan` delivered its bytes
when the provider's promise settled, and a kernel rebuilds its buffer when it runs
a line again: `dir` over OPFS listed eight NULs where `note.txt` belonged, with
the right length and no bytes. The bytes are now put back into the call that
takes the answer (`Host#_join`'s `deliver`), which is where the ABI always said
they would be. Two paces run the shell screen against the OPFS mount — one
straight from `boot()`, one reached with `exit` from the prompt as the page
reaches it — and both count that a name and a file's text appear exactly once.

A `dir` or a `cat` is a loop, though, and a loop is exactly what the line log
cannot hold: replaying one spends an entry per name and a run of bytes per chunk,
so a listing stopped at about thirty names and a file at 32 KiB, with an
`(errno pending)` from then on. They carry on instead of replaying. The kernel
keeps the command it was in the middle of in its state — which command, the handle
it opened, and the next name to ask the directory for — and the next attempt
resumes there: `dir` scans the name it was waiting for, and `cat` reads the bytes
that come next, because the handle's offset has already moved past the chunks it
printed. `write_cells` is a direct call for the same reason, and the `scan` and
`read` buffers are one heap buffer rather than a frame's array: a call's identity
includes the buffer's address, and a resumed command reaches its next call from a
different frame. `cd` keeps the replay, being three calls. One pace lists eighty
names and prints 35 KB over the OPFS mount, asserting the last name, the last line
and the prompt, so both bounds are crossed rather than approached.

The session's tables moved above the map. The arena, the value table, the frames
and the bindings used to be `static` arrays in the data segment, so growing the
arena for the standard library pushed the linked image into the plane band and
the shadow stack had to be trimmed to 48 KiB to make room. They are allocated
from the heap above `MAP_BASE` on first use now — `table` in `kernel/src/lib.rs`,
forgotten on every heap reset — so what sits under the map is the stack and the
data segment alone, and the stack is back at its 64 KiB: the map pace checks the
sum, and nothing was given up to make it fit.

## Lisp, compiled to WASM

*History,* as the section before says: this compiler and its `f64` values went
in E9, and lib/compiler/ took their place.

A program can be compiled instead of walked. `src/lisp/compile.js` reads a source
string with the prompt's reader and writes a `wasm32` module of the program: one
`env.syscall` import, and `memory`, `run`, `run_bits` and `abi_version` exported,
so a host loads it the way the machine loads the kernel. There is no toolchain in
the loop — the section encoder is this project's own — and the compiled module
answers the same value the evaluator answers for the same source.

Values are `f64`, with `#t`, `#f` and the empty list carried as NaN payloads no
fold produces, so `#f` is not `0` and the empty list is still true. It compiles
literals, `if`, `begin`, `let`, `let*`, `cond`, `and`, `or`, `when`, `unless`,
top-level definitions with direct WASM calls (so `fact` and `fib` recurse), and
the numeric primitives; `(time-ms)` reaches the host through syscall 2, which is
the ABI boundary proved by running one form. A form it cannot take — characters,
`quote` of a symbol, closures, `define` inside a body, `set!` of a top-level
procedure and `quasiquote` — is refused by name.

`tools/paces-lisp-compile.mjs` holds it: the module's import and export surface,
the arithmetic and every special form against the evaluator, two recursions, a
syscall's round trip, 121 programs compared value for value, and sixteen
refusals checked by their words.

Loops and mutation came next. `set!` of a local, a named `let` and `do` compile
to a `block`/`loop` pair: a call to the loop's name moves its arguments into the
loop's locals and branches back to the top, so an iteration costs no stack. The
compiler tracks the labels it opens, so a branch finds its loop through the `if`s
and `let`s between them, and it emits `unreachable` after a loop's end because
the validator still counts that fallthrough. The pace caught an older bug on the
way: `let` assigned its bindings in reverse, which a sum of two values could not
show, and `(let ((a 1) (b 2)) (- a b))` now answers -1 on both sides.

Strings and lists came next, so a compiled program can do real work. A string is
a block of `[u32 length][UTF-8 bytes]` and a pair is two `f64`s, each carried in
a NaN payload of its own whose low 32 bits are the address: a value is still one
`f64`, and the module still needs no table. A literal sits in the data segment,
so it costs no allocation and two mentions of the same text are the same block;
everything else comes from a bump heap that grows the memory when it passes the
end. The compiler takes `string-length`, `string-append`, `substring`,
`string=?`, `string?`, `cons`, `car`, `cdr`, `list`, `null?`, `pair?`, `list?`,
`length`, `append`, `reverse`, `list-ref` and `quote` of a list of literals.
`string-length` and `substring` count code points, as the evaluator does, so a
non-ASCII character is one and not its bytes. The pace compares 121 programs with
the evaluator and checks 16 refusals.

Printing came with them. `display` and `echo` write a value and a newline, so a
compiled program can print what it builds and what it computes; `display` answers
the empty list and `echo` answers `#t`, as the library's `echo` does. The
evaluator had no `echo` of its own — `/bin/echo.lisp` is a program that writes
through the current output — so the base environment gains one, and the library
still replaces it where `/bin` is loaded, so a redirect keeps working. A compiled
program's memory is its own, so the host reads the bytes a write names from the
module's memory and not from the kernel's.

A value's text is not something the module can write: JavaScript's shortest
round-trip form is what the evaluator prints, and no small WASM routine matches
it. So ABI 11 adds `write_value` (`20`), which prints a value's display form from
its 64 bits split into two integers, and the host reads the value out of the
module's memory and prints it with the same printer the evaluator uses. A string
reads as its text, a number as the evaluator writes it, and a list as
`(1 2 "three")`, quotes and all. Version 13 gives the call a mode, so `write`
asks for the written form, which quotes a string, and `newline` prints an empty
line. The kernel was rebuilt for the new version. `for-each` walks a list and
calls a procedure once for each item, so a program can print what it built: a
top-level procedure, a lambda whose body is emitted in the loop, or a
one-argument primitive like `display`. `map` and `filter` build a new list the
same way, from the front and reversed once at the end. A top-level value lives
in eight bytes of the data segment and is stored where its `define` is, so
`set!` of it keeps state between forms. `expt` asks the host through syscall 21,
because WASM has no power instruction and a routine in the module would round
differently from the `**` the evaluator uses. `guard` catches a failure without
an exception table: `car` and `cdr` check the pair tag, `list-ref` checks the
cell at the index, and `(error text)` sets a failure flag, so the body branches
to the clauses with the message bound, and a failure inside a called procedure
returns from it and is caught on the way out. A failure with no guard returns
the empty list from the function that saw it, and from `run` when no caller
catches it, so the program stops and answers the empty list. `quasiquote` fills
in a template: a literal is its own value, a list is built cell by cell,
`(unquote x)` is `x` at the first level, and `(unquote-splicing x)` splices the
list `x` answers; a symbol in the template, or a nested `quasiquote`, is refused
by name. A character is its code point in a NaN payload of its own, so `#\a` is
a value, `char?` tests the tag, and the host prints a character as `display` and
`write` do; `eq?` compares two strings by their text and every other value by
its bits, and an empty list is a fresh value, so two are `eq?` only when one is
held in two names. `char=?`, `char->integer`, `integer->char`, `string-ref` and
`string` are compiled too, the last two by code point. A `string-ref`,
`list-ref` or `substring` index that is not a whole number from zero fails to
the nearest `guard` instead of trapping the module, a `substring` start past the
end or an end past the string is a bad range, and `integer->char` rejects a
fraction as the evaluator does. A value of the wrong type is named first, as
the evaluator names it: `list-ref: not a list: 5`, `list-ref: not a number:
"a"`, `string-length: not a string: 5`. A failure message carries the value the
evaluator names: ABI 15 adds `format_value` (`22`), which writes a value's text
into the module's memory, so `(car 5)` reads `car: not a list: 5` and a
`list-ref` out of range names its index, `(string 5)` reads `string: not a
character: 5`, `(char->integer 5)` reads `char->integer: not a character: 5`
`(length 5)` reads `length: not a list: 5`, `(cons 1 5)` reads `cons: not a
list: 5` and `(+ 1 #t)` reads `+: not a number: #t`, as the evaluator words them
— `append`, `reverse`, `map`, `filter` and `for-each` name their own, and every
numeric primitive, the five comparisons and `zero?`, `even?` and `odd?` number
their arguments. A divisor of zero fails as the evaluator fails it: `(/ 1 0)`
reads `division by zero` and `(quotient 1 0)` reads `quotient: division by
zero`, while `(sqrt -1)` reads `sqrt: negative number: -1` and `even?` and
`odd?` fail a fraction: `(even? 1.5)` reads `even?: not an integer: 1.5` and
`(odd? 1.5)` reads `odd?: not an integer: 1.5`, and a power that is not a real
number reads `expt: result is not a real number`. `equal?` walks two lists cell
by cell, as the evaluator's `equal` does, so `(equal? (list 1 2) (list 1 2))` is
`#t` where `(eq? (list 1 2) (list 1 2))` is `#f`; `cadr` and `caddr` answer the
second and third item, failing a shorter list with `cadr: list too short` or
`caddr: list too short`, `member` answers the rest of a list from the first item
`equal?` matches or `#f`, `sort` places each item before the first item its
procedure puts after it so ties keep their order, `iota` counts from a start to
an end either way, failing a zero step with `iota: step cannot be zero`, and
`find`, `any` and `every` stop at the first item that decides the answer, `fold`
carries an answer through a list from its initial value, `delete` keeps the
items that are not `equal?` to its first argument, and `remove` keeps the items
its procedure refuses. `number?` reads a value's tag, so a NaN that arithmetic
makes is a number and `integer?` is false for an infinity; `boolean?` is true for
`#t` and `#f` only. `string-upcase` and `string-downcase` change ASCII letters
and leave the rest, `string-split` cuts a text on a separator, on runs of
whitespace or between characters and `string-join` puts the pieces back,
`number->string` prints a number with its two infinities by name, and
`string->number` reads a sign, digits, a point and an exponent, or hex, octal and
binary digits after a `0x`, `0o` or `0b` prefix, answering `#f` for anything
else. A `lambda` is a procedure value anywhere, with a copy of the locals of the
body around it, so `((lambda (x) x) 5)`, a name holding one, `apply` and
`procedure?` all work; the `set!` of a copied name is refused rather than
miscompiled, as is a definition of five or more arguments used as a value. A
primitive is a value as well, through a wrapper the dispatch calls with the
count it was given, so `(apply + (list 1 2))` and `(map car (list (list 1)))`
work; a primitive the table does not name is refused as one. The table names 81
of them, the numbers, lists, strings, characters, the output primitives and the
ones that take a procedure included, each with the smallest and the largest
count it takes, so
`iota`, `substring`, `string-split` and `string-join` are values too. The pace
holds each name and count in it against the evaluator's own declaration. A symbol
is a value as well: `'a` and a symbol in a template are the block of the name
under a tag of their own, `symbol?`, `symbol->string` and `string->symbol` work on
them, two symbols of one name are `eq?`, and the host prints one as its name. A
call through a value carries any count: the call fills a vector with the
arguments, the dispatch hands it to the function, and a primitive that takes any
count folds it one item at a time, so `(lambda (a b c d e) …)` is a value,
`(apply + (list 1 2 3 4 5))` is 15 and a list of fifty items goes through `apply`
as easily as a list of two — the pace sends fifty to `+`, `*`, `list` and
`string-append` and a lambda of nine parameters through the same path. A local a
lambda body mentions lives in a cell, so the closure copies the cell's address
and a `set!` on either side changes one value: `(let ((n 1)) (let ((f (lambda ()
n))) (set! n 2) (f)))` is 2, and a closure can keep a count between calls. The
operands of a call are read left to right, as the evaluator reads them, so
`(let ((k 0)) (list (begin (set! k 1) k) k))` is `(1 1)`. A `define` in a body
makes a local of the name, and one definition can call another written above it
or below it, so a helper lives where it is used. A define at any depth in one
scope binds there too — inside an `if`, a `when`, a `cond` clause, a `guard` body
or a call's operand — so `(if #t (define x 1) 2) x` is 1 at the top level and in
a body, and a procedure among those names is a procedure value in a slot. A
top-level
procedure a `set!` reaches lives in a slot that holds a procedure value, so the
`set!` changes the procedure every call reaches, and a procedure value of an
earlier definition names its own function. A primitive is a
value too: `display`, `echo`, `write`, `newline` and `error` are as holdable as
`car`, so `(map echo (list 1 2))` prints both and `(apply error (list "a" 2))`
reports `a 2`, the display text of each argument joined by a space as the
evaluator joins it, and a call to `error` joins its operands the same way. It
compares 1677 programs with the evaluator, output included, and checks 53
refusals. A printed procedure reads as the evaluator prints it, `#<procedure
sq>` or `#<primitive car>`, because the host reads the block its value names.

A person reaches it without a pace. ABI 8 adds two syscalls, `compile` (`16`) and
`run_module` (`17`), and the prompt adds the two words that use them:
`compile <script> <module>` reads the script into the staging area above the
heap, has the host compile it, and writes the module to the second path, saying
`compiled /home/twice.wasm: 137 bytes`. `run <module>` hands the module back to
the host, which instantiates it against the same machine, calls it, and prints
the answer at the caret — `42`, or `#t`, as `display` prints it. A missing script
is `error: cannot compile /home/twice.lisp: -2`, a program the compiler refuses
is `-7`, a file that is not a module is `error: cannot run …: -7`, and the
session carries on either way. A script over 8 KiB or a module over 64 KiB is
`-5`, never a cut one.

`tools/paces-lisp.mjs` types both words into the compiled prompt and reads the
rows: the module's answer matching the interpreter's, a compiled program's own
`(time-ms)` reaching the host, and every refusal line.

The words wait. Their file calls are the line's logged calls, so a mount that
answers later than one tick stops the word with `ERR_WAIT`, the prompt keeps the
line, and the next tick runs it again from its start while the log answers the
calls already made — the same `open`, with the handle it returned, and the same
`read`, with the bytes it gave — and asks again only the call that is out. So
`/home`, the page's own store, compiles and runs a script the way `/tmp` does, and
the line is finished once: one `compiled /home/s.wasm: …`, one value. The pace
mounts the fake store at `/home`, types both words, and ticks until the prompt
answers: one compiled line, no failure line, and `42` from the module. A second
pace writes the script itself at the prompt on the same store — `(write (open
"/home/w.lisp" 14) …)` — and compiles and runs what it wrote. A script
of 8 KiB and a module of 16 KiB are the most a waiting line can keep, and a
larger file is `-5`.

The image words wait too, and they are the pair where a wait matters most, since
`/home` is where a session image is worth keeping. `save` takes the image before
it touches the file, so a retry writes the same bytes, and its one write is a
single call, so an image of any size can wait. `restore` opens the image through
the log, then copies it in 4 KiB chunks from the handle and the place it keeps in
the state, the way the shell's `cat` reads a file: a read that is still out costs
one tick, nothing is read twice, and the image is landed only after the last read
has answered. The chunks are what make an image work at all — a booted session
writes about 94 KiB, and the log's arena is 32 KiB. The pace saves a session to
the fake store at `/home`, restores it, and reads the definition back as `42`.

An image carries the files a session wrote, not only its heap and its scripts, so
a restored session finds its data again. The host is the one that sees every
write — an `open` that asks for writing, a `mkdir` and an `unlink` each record
their path, and `/dev` is skipped so a device never becomes a file — and it
builds the section that follows the session part: a little-endian count, then for
each entry its kind (a file, a directory, a name removed), its path and, for a
file, its bytes. ABI 9 adds the two syscalls: `image_files` (`18`) stages the
section, and `image_apply` (`19`) writes it back before the session starts over.
Both go through the join, so a retry joins the request that is already out, and
`check_image` walks the section — count, kind, path length, bounds, and a run
that ends exactly at the image's last byte — so a cut or padded image is refused
with `-7` like any other bad one. A session that wrote nothing appends nothing,
so an image without files is byte for byte the image it was, and the image's own
file is left out, so an image never carries the image before it. On the host side
`src/os/image-files.js` collects, encodes and applies the section, with a
synchronous path for a tree in memory so a save on one still finishes in a line;
`saveImage` and `restoreImage` in `src/os/image.js` and the page's two controls
are async over it. `tools/paces-lisp.mjs` writes a file at the prompt on `/home`,
saves, deletes the file behind the machine's back, restores, and reads the bytes
back through `cat`.

A session that wrote more than an image's section can hold used to lose the whole
save to a plain `-5`. It does not now: the section has a room of 1 MiB
(`IMAGE_FILES_ROOM`), the host carries the files that fit in the order the session
wrote them, and the section's first word counts the rest. The save line gives the
whole image's size and `(1 file not carried)`, and a restore says
`image was saved without 1 file`, which is the answer the script record already
gave a session that loaded more scripts than it holds. `check_image` walks the new
first word and the entries after it, so a cut or padded image is still refused
with `-7`; the header did not change, but the section did, so the image's ABI is
10 and an image of the older shape is refused rather than misread. The pace writes
three files of two fifths of the room each, saves, restores into a tree that never
had them, and finds the two that fit back with their bytes and the third absent.

Nothing of the prompt's file work reads a raw call now.

## Lisp at the prompt, one root, and the kernel's memory

Tracks A to D, planned once the filesystem's first layer was in and finished
before Track E began on 2026-12-10, but for D2's compiler, which E took over.
The next steps had read as a waterfall: the VFS, `/dev`, ABI v5, `cd` and
`dir`, OPFS, then Lisp. Three of those links were looser than they looked. A
REPL needed no new ABI, ABI v5 could be synchronous, and nothing in the Lisp
story needed OPFS. So the work split into four tracks that overlapped instead
of stacking. The sections above tell most of it; this is the outline, and the
parts they leave out.

- **Lisp at the prompt (A1–A4).** The first reader, evaluator and printer were
  ported from the Lisp environment in the author's lexicon project, without its
  turtle graphics, and took an injected clock so a pace could run a form out of
  its time budget without waiting. The REPL reads at the caret: `read_line`
  gained a `-1` origin, `CARET_ORIGIN`, so a kernel that only prints never
  names a cell and a resize is a caret clamp. A form may run over several
  lines, the prompt printing `.. ` until it is whole. The file primitives, the
  programs in `/bin`, the boot filesystem and history are "The filesystem, from
  Lisp", "A filesystem that exists at boot" and "History at the prompt".
- **One root, `/` (B1–B3).** `/dev` is a mount, so `cat /dev/null` is a path
  operation and not a special case in a shell. ABI v5 added `open`, `close`,
  `read`, `write_file`, `seek` and `scan` (8 to 13), synchronous, with `-1`
  reserved for later. The host owns the fd table: a kernel integer is an fd,
  an fd maps to the VFS handle it means and its open flags, and a halted
  machine closes its own fds and nobody else's. Resolution answers a status,
  never an exception. `cd` and `dir` then went through the VFS, kept the case
  a person typed, and dropped the drive letter (`/dev>`, `/>`), the last
  program written twice, once in each kernel.
- **The kernel's own memory (C1–C3).** A fixed map: a plane band below
  `0x40000` above a 64 KiB shadow stack, and the heap from `0x40000` growing
  up to 16 MiB. An image is then the heap and the VFS, not the screen's
  geometry, so it restores into a window of another size. A resize lays the
  plane out again instead of rebooting, and the five-step sanity run left the
  boot path to become a command. The evaluator went to `no_std` Rust: "The
  Lisp port begins".
- **Persistence, and the compiler (D1–D2).** OPFS behind `/home`, with the
  pending convention settled in the host (a per-machine table of calls in
  flight) and a line that stops on `-1` replayed from a log, the store
  described in `/etc/store.txt`, and no worker. D2 brought `compile.js`, the
  images (`save`, `restore` and the page's buttons), `/mnt/host`, `/dev/net`,
  `/dev/db` and a picked directory at `/mnt/<name>` (Ctrl+O). Its goal, Lisp
  compiled to WebAssembly, went to Track E, and the table in D2 below says
  where each of its open items went.

Track E replaced much of what these tracks built. E7 put the machine in a
worker, reversing D1's "no worker", and its break loop retired the line
replay. E9 retired the Rust kernel, its evaluator, `src/lisp/` and
`compile.js`. The filesystem, the syscall ABI, `/dev`, OPFS, the host mounts
and the image words remain. Below are the four tracks as they were tracked in
TODO.md, with the order the plan gave them and why, every note as it was
written.

### Tracks A to D, as they were tracked

#### What the order actually is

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

#### Order of work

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

#### Track A — Lisp at the prompt

##### A1. The reader, the evaluator and a REPL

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

##### A2. File primitives over ABI v5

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

##### A3. A filesystem that exists at boot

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

##### A4. History at the prompt

- [x] Arrow Up/Down recall in `TextDisplay.input`: a ring of accepted lines and a
      saved draft of the line being edited. New code — the editor had Backspace,
      Delete, arrows, Home and End, and no history — with `historyLimit` (64 by
      default, validated), a `history` getter, and the ring skipping empty lines
      and consecutive repeats. Paces in `tools/paces-input.mjs`.

#### Track B — One root, `/`

The first two filesystem steps are done: `src/fs/path.js` normalizes and
validates, `src/fs/vfs.js` is the longest-whole-component mount table,
`src/fs/providers/memory.js` is the `Map`-backed tree, and `tools/paces-path.mjs`
and `tools/paces-vfs.mjs` hold them. What remains is the device provider, the ABI,
and the two commands that prove them.

##### B1. Synthetic `/dev`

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

##### B2. ABI v5 and the host's fd table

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

##### B3. `cd` and `dir` — the last DOS-shaped code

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

#### Track C — The kernel's own memory

The kernel's memory is a fixed map with a bump heap above the plane band. A Lisp
environment needs a heap that can grow, and an image needs a shape that survives a
window that changed size. Settle both while the kernel is still small enough to
change.

##### C1. A heap with a fixed map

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

##### C2. A resize is not a reboot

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

##### C3. Port the evaluator to `no_std`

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

#### Track D — Deferred, and why

##### D1. OPFS behind `/home`, and the pending convention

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

##### D2. Lisp to WASM, images, host mounts

- [x] ~~Compile Lisp down to `wasm32` against the numeric `env.syscall` ABI (and
      JS at the host edge), replacing the last of the Rust kernel.~~ Superseded
      on 2026-12-10 by [Track E](#cog-lisp-compiled-by-itself):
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

## cog-lisp, compiled by itself

Track E, planned on 2026-12-10 and finished on 2026-12-12. The prompt's Lisp is
[cog-lisp](https://github.com/treytomes/cog-lisp)'s: its types, its printed
forms, its error words, its conditions and restarts, its macros. cog-lisp
itself runs on Pharo, so what came across is its definition, its portable Lisp
sources and its suites, and the compiler that runs it here is written in that
Lisp, compiled to WebAssembly with the GC, tail-call and exception features,
and compiled by itself.

- **The gap, counted (E1).** cog-lisp's portable libraries went into `lib/`,
  and nineteen of its suites, 751 checks, into `tests/cog/`, each edit for
  Smalltalk marked `; wdos:`.
- **An oracle (E2, E3).** `src/cog/` is a reference evaluator in JavaScript
  with cog-lisp's semantics, and `?kernel=cog` boots it as a prompt. Typed
  sessions in `tests/cog/transcripts/`, with what cog-lisp's own REPL printed
  for them, hold both prompts to cog-lisp, as do the four examples of its
  conditions spec. `/bin` and `/etc/init.lisp` are cog-lisp.
- **The runtime's shape (E4).** docs/runtime.md writes down the values, the
  calling convention and the condition protocol, and `src/wasm/probe.js` asks
  an engine for each feature they need. The page refuses, in words, an engine
  that lacks one.
- **The compiler (E5, E6).** `lib/compiler/`: a Wasm encoder, a front end with
  hygienic `syntax-rules` and `define-macro`, and a runtime with cog-lisp's
  numeric tower, strings, hash tables, printer, reader and conditions. It
  compiles itself; the seed is committed in `assets/wasm/`, and a pace holds
  the fixpoint, byte for byte.
- **The prompt (E7, E8, E9).** The compiled runtime runs the page's prompt in a
  worker, compiling each line with the compiler linked into the session. It
  has the break loop, Ctrl+C, a trap's report that keeps the session, and
  images of the collected heap. The Rust kernel, `src/lisp/` and the line
  replay went.
- **Closed (E10).** Compiled, the suites pass 751 of 751, as the reference
  evaluator does. Every built-in is documented in both. The stack's depth was
  measured, and found too shallow.
- **Frames on the heap (E11).** Past a depth mark of 16,000 a compiled
  procedure's frames spill to the heap and resume from there, so a recursion
  goes a million deep in the page's worker, as cog-lisp's does on Pharo's
  heap.

What Track E left correct but slower or narrower than it could be is TODO.md's
"Deferred from Track E". Below are its sections as they were tracked in
TODO.md, with every note as it was written; a later section's note may say
what changed after an earlier one.

### Track E, as it was tracked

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

#### E1. Vendor cog-lisp's portable sources and suites, and count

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

#### E2. A reference evaluator with cog-lisp's semantics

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
- [x] **The rest the suites lean on.** `library` and `require`, `eval`, `load`,
      string ports and `with-output-to-string`, and file ports through the
      host's hooks are in place, and `format`, `json-read` and `json-write`
      from `lib/`, loaded at boot. Still to do: the reference documentation
      behind `documentation` and `documentation-category`. **Done** with
      E10's documentation, in both evaluators.
- [x] Paces in `tools/paces-cog.mjs`: reader round trips, every printed form, a
      tail call a million deep in each shape (self, mutual, through `apply`),
      each example of cog-lisp's conditions spec, and the suite floors. The
      tail calls and the floors are in. **Done** with E10's "E2's remaining
      paces", in `tools/paces-cog-kernel.mjs`, where the transcripts are
      paced against cog-lisp's own output in both prompts.

#### E3. The prompt speaks cog-lisp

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
      there until E7 and E8 bring them to cog-lisp. *(Since E7 the page boots
      the compiled cog-lisp REPL, `?kernel=cog` boots this prompt, and
      `?kernel=rust` went with the Rust kernel in E9.)*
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

#### E4. The runtime's shape, written down and probed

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
- [x] Run `probe.html` in Tauri on Linux (WebKitGTK) and macOS, and record the
      minimum versions in [TODO-TAURI.md](TODO-TAURI.md). Neither can be run
      from this Windows machine. **Moved** to TODO-TAURI.md, section 5,
      which holds the two probes and where their results go.

#### E5. The compiler, written in Lisp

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
- [x] **The front end.** The reader, from cog-lisp's `reader.lisp` without its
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
      - The compiler's own reading is its host's `read`; the runtime has
        its own `read` (below) for the compiled compiler of E6 to use.

      **Done but for known calls,** which moved to "Deferred from Track E":
      they make code faster, and every call is right without them.
- [x] **Code and runtime.** Code in E4's representation. The runtime (bignum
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

      **Done but for two,** which moved to "Deferred from Track E": the
      inlined fast paths, and character classes past Latin-1, Greek and
      Cyrillic. The documentation procedures came with E10.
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
      - `handler-case`, `handler-bind` and `ignore-errors` came with E10's
        "The compiled suites match the reference evaluator", from
        `lib/cl.lisp`, as cog-lisp's do.
- [x] **Stack depth.** The Wasm stack is the engine's. Measure how deep non-tail
      recursion goes, and have the host report a stack overflow trap as
      `error: stack overflow` and keep the session. Document the depth in
      `docs/runtime.md`. **Done** with E10's "Stack depth": the report and the
      kept session came in E7, the measurement on 2026-12-11.
- [x] Paces: each vendored suite compiled and run, its output compared with the
      reference evaluator's. **Done** with E10's "The compiled suites match
      the reference evaluator": all 19 suites, 751 of 751 checks, in both.
      **In part:** `tools/paces-wasm.mjs` compiles each suite in `tests/cog/`
      and runs it.
      - A suite runs as it is, through `lib/test.lisp`, because the compiler
        handles a top-level `load` and a constant `eval` at compile time.
      - Each suite has a floor of passing checks, which a change may raise but
        not lower.
      - All 13 suites ran, passing 476 of their 517 checks, when this was
        written; now 19 run, and pass all 751. The two number suites passed
        every check then.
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

#### E6. The compiler compiles itself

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

#### E7. The compiled runtime runs the prompt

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
      E3's prompt keeps the line replay, as it runs on the page's thread;
      the Rust prompt's went with it in E9.
- [x] **Interrupts and traps,** as docs/runtime.md's Conditions says: Ctrl+C
      enters the break loop with `continue` and `abort`, as Common Lisp's
      interactive interrupt does, and a trap resets the runtime and keeps the
      session.
      **Done**, but for the break loop itself (below):
      - **Polling.** Every procedure entry counts down a fuel global, and
        every 100,000 entries asks the host, in ABI 17's `interrupted`
        (24), whether Ctrl+C was pressed. The Rust kernel was rebuilt for
        ABI 17, until E9 retired it.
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

#### E8. Images of a collected heap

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

#### E9. Retire what E replaced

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

#### E10. What closes Track E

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
- [x] **The record says what is true.** **Done** on 2026-12-12, as below.
      - [x] Stale text in this file: E3's first item still says the page boots
            E3's prompt by default with `?kernel=rust` beside it; E7 says the
            Rust kernel is rebuilt for ABI 17 and that two prompts keep the
            line replay "until they are retired"; the open question on the step
            budget says the budgets of `src/lisp/` stay. Two settled decisions
            are stale too: "The compiled kernel becomes the only kernel" names
            the Rust kernel as the program, and "The kernel passes absolute
            paths" names a second normalizer in Rust. **Done:** what was true
            when written keeps its words, with what changed since after it
            (E3's first item, E7's line replay and ABI 17); the two
            decisions and the step budget say what holds now. The second
            normalizer is the runtime's `%normal-path`, which the shared
            table of cases does not check yet ("Deferred from Track E").
      - [x] [DONE.md](DONE.md): "The Lisp port begins" and "Lisp, compiled to
            WASM" describe the retired dialect and its compiler as current.
            Mark them as history, and move Track E's finished items there,
            leaving this file what is open. **Done:** both sections open with a
            note that they are history, and DONE.md's new "cog-lisp,
            compiled by itself" tells Track E and keeps its sections, E1 to
            E11, as they were tracked here.
      - [x] Say on purpose that `?kernel=cog` keeps its 5-second budget per
            datum: it is the oracle, on the page's thread, and cannot be
            interrupted any other way. The compiled REPL has no budget, as
            settled. **Done,** in the open question on the step budget and
            in docs/os.md.
      - [x] **No open box is left before E10.** Each E4 and E5 item still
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
            **Done:** E2's last item and E5's suite paces closed with E10;
            E4's Tauri item moved to TODO-TAURI.md; E5's front end and code
            and runtime are ticked with what is left named, and "Deferred
            from Track E" holds it.
#### E11. Frames on the heap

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

## The site and the installed app

The console is published: `.github/workflows/ci.yml` verifies the atlas against
the sheet, regenerates it, runs every pace, typechecks, assembles `dist/` and
deploys to Pages, so <https://treytomes.github.io/wdos/> is the machine itself.
`demo.html` shows each display mode on its own and all of them together, from a
toolbar or keys 1-6.

`public/manifest.webmanifest` makes the console installable, with icons generated
from a 16×16 art grid by `tools/make-icons.mjs`. `public/sw.js` is the offline
shell: it precaches the page, the demos, the modules, the atlas and the kernel,
answers navigations from the network first so a deploy is picked up on the next
load, and answers everything else from the cache first. Its cache version is
derived from the precached files by `npm run shell`, so editing a precached file
or adding one to the list moves the version without anyone remembering to bump it,
and a stale version fails the paces.

## The desktop shell

The same `dist/` runs in a desktop window through Tauri v2. `src-tauri/` is its
own crate: `tauri.conf.json` points `frontendDist` at `../dist`, sets
`withGlobalTauri` so the page stays plain ES modules, and sends the
cross-origin isolation headers the worker needs, as `public/sw.js` does in the
browser. The page registers no service worker inside Tauri. The icons are
generated from `public/icons/icon-512.png`. `npm run tauri:dev` and
`npm run tauri:build` go through `tools/tauri.mjs`, which strips the Snap
library paths a Snap-launched Linux terminal exports, because they break GTK
before any application code runs; `build.rs` compiles the `xsettings` schema
Linux needs.

`src/os/native.js` is the bridge: `isTauri()`, `invokeNative()` and a wrapper
for each Rust command, falling back cleanly in the browser. The commands are
`host_info`, the `fs_*` set (root, stat, list, text and bytes read and write,
`mkdir`, remove), all confined to one root, `WDOS_FS_ROOT` or the working
directory, canonicalized and checked against traversal, and `http_request`,
which makes CORS-free requests through `reqwest` and reports a timeout by its
kind rather than its words. `createRoot` mounts them at `/mnt/host` and
`/dev/net` only inside Tauri, so a browser has neither (D2, above);
`tools/paces-host.mjs` and `tools/paces-net.mjs` drive both providers against
fakes, so no pace needs Tauri. WebView2 is Edge's engine, which has every
feature the compiled runtime needs (E4).

`/home` became a disk slot on 2026-12-12, after Mini Micro's: `/` is the
system disk, and `/home` shows the app's own store until a person points it at
a folder on the computer, which is a remount (`Vfs.remount`), never a copy.
`src/os/disk.js` is the slot, with a backend for each shell. The browser asks
`showDirectoryPicker` and remembers the handle in IndexedDB, and a remembered
folder waits for one click to reconnect, since the browser forgets the
permission. The desktop asks Rust, which opens the native dialog, keeps the
folder as a second root beside `/mnt/host`'s and remembers it in `disks.json`.
The page reaches the folder through the same `fs_*` calls with `disk: 'home'`
and never sees its path. The slot is reached by the host key, Right Ctrl
unless a person chose another with the page's **host key** button, since many
laptops have none (`src/os/host-key.js`): while it is held, every key is the
page's, so host+O
chooses a folder and no chord is taken from a program. Ctrl+O, which mounted a
picked folder at `/mnt/<name>` ("The Lisp port begins", above), retired with `src/os/picker.js`. A
control above the image buttons shows what `/home` is and changes it.
`tools/paces-disk.mjs`, `cargo test` and `tools/tauri-check.mjs` hold it.

The desktop app opens files, 2026-12-12: `wdos game.lisp` loads the script,
`wdos day1.wdimg` restores the image, and the installers associate both
extensions with the app. A second launch hands its file to the window already
running, through `tauri-plugin-single-instance`. Rust keeps the paths and
points `/home` at the opened file's folder, so a script finds its neighbours,
and the page types the `(load ...)` or `(restore ...)` at an empty prompt.
Images took the extension `.wdimg` for it, since `.img` is Windows's disk image.

`/dev/net` reads a body as it arrives, 2026-12-12. Rust's `http_stream` sends
the head and each chunk down a Tauri channel, `http_cancel` stops it, and the
device answers each read with what has come, so closing a file early ends its
request. The runtime's file input ports read a refill at a time rather than
whole, `read-string` answers a short read as it came, and pending output is
shown before a read that may wait, so `(cat ...)` of a local model's reply
prints its tokens as they come. Ctrl+C reaches a read that waits. A host on
this computer is reached over `http`. `tools/tauri-check.mjs` streams from a
server of its own.

`/dev/net` sends any request, 2026-12-12, as a folder of files after Plan 9's
webfs (docs/fs.md, "Any request: connection folders"). Opening `clone` makes a
connection and reads its number; lines written to it say the `url`, the
`request` method and each `header`; `postbody` takes the body; opening `body`
sends the request and reads the answer as it streams, on any status; `status`
and `headers` say what came back. Every step is a file operation, so the ABI
did not change. The device keeps a connection while any handle on it is open,
and the shorthand path is now a connection it makes for itself. Rust's
`http_stream` carries the method, the headers as a list and the body as bytes.
The compiled runtime gained `open-input-output-file`, whose every write reaches
the file before the call returns, for `ctl`; `(require 'net)` wraps the steps
in `net-request`, which waits up to `net-timeout` (five minutes, since a model's
first load takes over a minute) for the answer to start, and chapter 3 of the
manual shows it asking a local model a question. Ctrl+C reaches an open that is
waiting as it does a waiting read, and letting a connection go while its head is
awaited cancels the request. `tools/paces-net.mjs` drives the device, `tools/paces-wasm.mjs` the
port and the library, and `tools/tauri-check.mjs` sends a POST, a PUT and a
streamed POST to a server of its own, from the page and from the prompt, and
stops with Ctrl+C a request whose server never answers.

Records, 2026-12-12: R7RS's `define-record-type`, in both evaluators, added to
cog-lisp's dialect so that a library's structured result is a type of its own,
not a tagged vector each library spells its own way (docs/runtime.md,
"Records"). A record is type 39 of the runtime's group, prints as `#<point>`,
is no vector, compares by identity, and comes back from an image as a record
of its type, holding itself if it did. The form expands to definitions, so a
body may hold one, and both evaluators refuse a bad one in the same words.
`net`'s response is now one. The type group changed, so the compiler was
rebuilt from the reference evaluator. `tests/compiler/programs/records.lisp`
and `tests/compiler/eval/records.lisp` hold the two evaluators to each other,
and a kernel pace saves and restores a record.

Example programs, 2026-12-13: `docs/examples/` holds nineteen short programs,
one topic each: lists, strings, vectors, numbers, hash tables, records,
control, conditions, macros, `format`, JSON, files, a library and a program
that requires it, and the `test`, `pretty`, `cl` and `net` libraries, with
`/dev/db`. Its README links each to its chapter of the manual. The page seeds
them at `/examples` on every boot, beside `/lib`, so `(load
"/examples/lists.lisp")` runs one at the prompt, and the shell precaches them.
Each ends with the output it prints, and `tools/paces-examples.mjs` loads
every one at the compiled prompt, with `/dev/db` on a store in memory and
`/dev/net` answered by a stand-in model server, and holds it to that output.

SQLite, 2026-12-17, as `/dev/sql` in the desktop app (docs/fs.md, "The
database device"), shaped like `/dev/net`'s connection folders so the ABI
needed nothing new. Opening `clone` makes a connection, a `database` line
names a database in the app's own data folder, `query` and `params` take a
statement and its parameters as Lisp data, and opening `data` runs it and
reads its rows, one Lisp vector a line; `columns` and `status` say what it
did. Rust's `src-tauri/src/sql.rs` keeps each connection on a thread of its
own with `rusqlite`'s built-in SQLite and answers in batches;
`src/fs/providers/sql.js` is the device, which reads and writes the values
with the reference evaluator's own reader and printer. `(require 'sql)` makes
the files a few calls: `sql-open`, `sql-run` with bound parameters, answering
a result record of rows beside columns, `sql-transaction`, which rolls back
whatever way its procedure leaves, and `sql-timeout` for locks. Chapter 16 of
the manual builds a table of notes with it. `tools/paces-sql.mjs` drives the
device and the library, and `tools/paces-manual-sql.mjs` the chapter's
examples, against Node's own SQLite (`tools/sql-transport.mjs`), and
`tools/tauri-check.mjs` runs statements through the window's real SQLite, from
the page and from the prompt.

Host programs, 2026-12-17, as `/dev/proc` in the desktop app (docs/fs.md, "The
program device"), shaped like `/dev/sql`'s connection folders. A program is
asked for by name; the first time, Rust finds it on `PATH` and asks a person in
a native dialog, and the answer is kept in `programs.json` beside
`disks.json`, so it is asked once. It starts in the folder `/home` is pointed
at, directly, with no shell, and scripts such as batch files are refused.
Opening `clone` makes a run, `program` and `arg` lines say what to run,
`stdin` takes its input, opening `stdout` starts it and reads its output as it
comes, `stderr` its error output, `status` how it stands and `wait` how it
ended; the last handle let go kills it with its process tree, and so does
closing the window. Rust's `src-tauri/src/proc.rs` holds the runs, pulls output
a request at a time and drains error output as it comes (up to 4 MiB), so a
program never waits on a pipe nobody reads; `src/fs/providers/proc.js` is the
device. `(require 'proc)` makes the files a few calls after Common Lisp's
`uiop:run-program`: `run-program` and `run-program/input` answer a program's
output or an error with its exit code and error output, and `process-start`
answers a process whose input, output and error output are ports, with
`process-wait`, `process-kill` and `process-close`. Chapter 17 of the manual
and `docs/examples/proc.lisp` show it. Ten `cargo test`s run the system's own
`sort`, `findstr` and `ping`; `tools/paces-proc.mjs` drives the device and the
library, and `tools/paces-manual-proc.mjs` the chapter's examples, over Node
run through `child_process` (`tools/proc-transport.mjs`); and
`tools/tauri-check.mjs` runs, kills and refuses programs through the window's
real bridge, from the page and from the prompt.

The installed web app's manifest, 2026-12-17, says what wdos is, offers the
manual and glossary as shortcuts, opens `.lisp` and `.wdimg` files
(`file_handlers` and `launchQueue`, into the window already open) and takes
what other apps share (`share_target`). An opened file is copied to
`/tmp/opened/` and loaded or restored, as the desktop app does, though the
browser gives no folder for its neighbours; what is shared is saved under
`/tmp/shared/` and one line put at the prompt for the person to enter, never
entered for them. `sw.js` keeps a share for the page in a cache of its own;
`src/os/arrivals.js` decides where each thing goes, and
`tools/paces-arrivals.mjs` holds it, with the service worker run on a real
form post.

TODO-TAURI.md holds what is open for both shells: checking the window against
today's runtime, a build workflow, hardening, and the native features still to
come.

## The manual and the modern prompt

The post-E documentation refresh reconciled the manual with both actual evaluators,
rather than preserving example answers from an earlier runtime. `load` returns its
supplied argument path, nested loads resolve relative to the active source, and the
record/hash-table/regular-expression chapters were exercised at both prompts.
The glossary is generated from `lib/documentation.lisp`; PWA checks compare that
authority with the shipped HTML and verify navigation, examples and offline inventory.
Manual changes participate in the shell-cache hash.

Unicode classification and case conversion were subsequently brought into line:
`tools/unicode-tables.mjs` generates the compiled tables from V8's data, covering
letters, decimal-digit classes, whitespace and case across scripts. The reference
and compiled runtime use the same classifications; `digit-value` remains the
documented ASCII-ten operation. This removed the old Latin-1/Greek/Cyrillic-only
limitation without claiming a Unicode console font.

The prompt is now data-driven. `prompt-segment`, `set-prompt!` and copied settings
support directory/home-source accents while preserving caret/style, tabs and history.
`/home/.wdos.json` supplies validated persistent settings, and `/home/init.lisp`
loads after system initialization and successful safe warm mounts. Boot enters an
available `/home`; warm mounting does not force the current directory or interrupt
an active program. Home labels distinguish native paths, picked folders and memory/
origin storage honestly.

The environmental questions are settled: cog-lisp is the one dialect, keywords
evaluate to themselves, and `(exit)` halts the machine rather than revealing a
second shell. The compiled prompt has no application step budget; genuine
interruption enters its nested blocking debugger with continue/abort. The reference
keeps its deliberate per-datum budget. Core/format/json/pretty are already vendored;
whether additional portable suites form a new phase remains a separate decision.

Ctrl+Left/Right traverse Lisp tokens; Ctrl+Space uses a bounded trusted symbol
snapshot for completion. Tab still inserts. Syntax/diagnostic colors are classified
at their source and configured as data, not guessed from user output. Application,
masked/raw and arbitrary text input do not acquire prompt completion or highlighting.
The compiled debugger retains its real nested restarts; the reference reports and
unwinds rather than pretending to preserve a suspended Wasm stack.

Directory `load`/`run-file` selects the actual `init.lisp`, and only leading `~`
or `~/` expands to virtual `/home`. `run-file` marks the active main-module frame;
`require` stays cached while explicit runs execute again. Restricted VFS views
preserve case and refuse system-tree writes and mount-root removal before effects.
Reference pending-datum replay now checkpoints the builtin settings entries as
described below; arbitrary environment data is still not transactional.

### Settings replay, path cases and CLI deadlines

The original reproduction restored temporary tab/prompt/presentation values after
a pending frame only in the reference evaluator. The kernel now checkpoints the
`*env*` binding and its three builtin slots (`tab-width`, `prompt`, `presentation`)
at datum entry and restores those entries before replay. It preserves absence
versus false. The logical tab-width tracker also rewinds, while existing
`console_env` delivery uses the same bounded I/O journal: earlier host changes
and output prefixes are not delivered again. No new syscall or widened journal
budget is introduced. The checkpoint is discarded
on completion/abort, so successful persistent changes remain.

This is a shallow, constant-entry checkpoint, not a deep copy of arbitrary mutable
values or a transaction over custom environment keys. Standard prompt/presentation
setters already install copied data. Actual-evaluator checks cover the original
frame failure, nested waits, absent entries, successful changes and whole-binding
replacement, asynchronous file input, reference interruption and multiple
environment changes without repeated output; eleven focused
checks pass, along with existing prompt regressions.

`tools/path-cases.mjs` is the shared source for44 namespace normalization/validation
goldens, used by JavaScript and the actual compiled `%validate-path`/`%normal-path`
boundary. They cover root/dot/parent/case/relative paths, Unicode byte limits and
NUL/invalid components before normalization can discard them. The test adapter
only supplies raw absolute input from cwd, not another normalizer. The five
provider-local floor cases remain explicitly host-only because the compiled
normalizer has no provider-root parameter. All eight path checks pass.

The CLI repeated-deadline test now establishes a genuinely blocked caller-owned
write before starting workers. This exercises the shared guard/drain case even
when a valid600ms deadline expires before VM output. Its deadline, stream ownership,
listener/cleanup assertions and VM limits remain unchanged; no failure is hidden.
The frozen correctness snapshot subsequently passed the full unfiltered suite.
The newer current tree retains its separate integration-validation gate in TODO.

The isolated whole-suite run also exposed an outdated nongraphical stack-depth
host fixture: top-level worker lifecycle messages now cancel bitmap work and clear
private tile staging. The fixture supplies those no-op capabilities, and the
minimal-host test verifies all three prompt/complete/failed transitions. Production
cleanup was not made optional. The targeted compiled depth measurement passes.

Whole-suite validation also caught missing public Pretty/console-Markdown entries
and a parity inventory that loaded Pretty only indirectly on the reference side.
The seven public entries now match their procedure docstrings; Pretty is explicitly
loaded/listed for both evaluators. Reference-only aliases are excluded by actual
library declarations, preserving canonical public names such as `color:black`.
All five focused documentation-parity checks pass.

The corrected isolated snapshot passed all64 unfiltered pacing modules in2687s
on2026-12-18, including the final WASM, VS Code extension and Tauri-launcher
modules. All748 recorded source hashes were unchanged through the run. Evidence:
`/tmp/opencode/correctness-isolated-full-suite.log` and
`/tmp/opencode/correctness-isolated-suite-start.json`. This closes that frozen
correctness-validation run; it does not certify later concurrent parent changes
or G6, whose focused integration evidence is recorded separately above.

## Track F — The display from Lisp

The original native display experiment became a complete Lisp graphics boundary.
ABI26 retains graphics syscall31 and its bounded request families; no emulated
hardware, ANSI renderer or parallel input owner was introduced. Ordinary `display`,
`write`, ports, `_`, history and debugger behavior keep their Lisp meanings.

### F1. Console and delivery

Console3 is protected: layers0–2 are in front and4–7 behind, and a program cannot
replace or borrow the console through the graphics API. `console-*` operations use
a writable terminal handle under control27. Colors are canonical immutable records,
including the CGA palette; positioned text/raw cells, clipped regions, signed scroll,
caret/style queries and scoped restoration use the same validated control boundary.
Live console/tty ports share one line editor and their actual handle dispatcher.

Default console mutations use3072-byte envelopes; graphics use3000-byte envelopes.
Both own their request bytes, preflight whole batches and report the first deferred
refusal once at a delivery barrier. Queries, input waits, output, frame waits and
completion flush earlier drawing without a per-cell worker round trip.

`wait-frame` waits for a genuinely later machine frame. The monotonic real-time
clock is in milliseconds and mirrored to the worker; neither pending waits nor
clock authority becomes image state. `display-size` measures drawable CSS page
geometry, not text cells, canvas backing pixels or a DPR-scaled estimate.

Reserved console headers and restoring application screens preserve bounded backing,
caret and style through resize/unwind. A screen lease deliberately hides other
program graphics for presentation only; input ownership is a separate scope.
The interactive graphics tour therefore does not use that lease.

### F2–F3. Layers and pixels

Borrowed layer handles are generation-bound. Mode changes detach old handles;
solid colors/alpha and program text expose ordered handle-first operations without
changing console state. Backdrop7 shows through transparent console cells, not
opaque backgrounds. Successful session restoration preserves its current solid
color/alpha while invalidating graphics handles and resetting program reserves;
refused restoration leaves presentation/resources intact.

Pixels add pen/per-call colors, point readback, lines, rectangles, polygons,
ellipses, transparent clears and scrolling over native `PixelDisplay` rasterization.
Shapes use opposite inclusive corners, signed32 coordinates and bounded clipping/
source-over rules. The actual100-point loop delivers one2800-byte worker post;
the earlier text100-cell/two-post behavior remains unchanged.

### F4. Bitmaps and PNG files

Immutable Host-owned CPU RGBA bitmaps can be filled, inspected, cropped and drawn
with explicit source/destination rectangles. Regions own independent copies with
transparent padding. `release-image!` invalidates aliases; retained sprite/tile
dependencies keep backing quota-counted until their last reference is removed.
The Host bounds image entries/backing rather than relying on finalizers.

PNG load/save uses the owning restricted VFS, not browser fetch of a VM filename
or privileged filesystem access. A bounded portable parser/DEFLATE/CRC/Adler pipeline
preflights supported PNG8 noninterlaced data before optional native decoding.
Encoding validates the complete PNG before opening/truncating output; a subsequent
provider write/close failure can still leave a prefix, so this is not atomic replace.
Private I/O and accepted ID/count replies join once across replay and cancellation.
Late descriptors/native results close without resurrecting a halted Host.

Image drawing reuses native nearest-neighbor/source-over semantics. Sixty explicit
draws fit one2880-byte worker post. Pure fills/crops preserve hidden RGB under alpha0;
native decoding may normalize it. The manual distinguishes those backend policies
and PNG-file limits from the larger in-memory bitmap limit.

### F5–F6. Sprites and tile maps

Sprites retain immutable image planes and expose center coordinates, uniform scale,
clockwise rotation, tint, visibility, image replacement, attachment/removal and
stable y sorting. Bounds/overlap deliberately use the existing conservative
radius-square, not a tight rotated or pixel-perfect collision test.
Released attached sprites remain bounded dependencies until cleared/reset;
detached release disposes immediately. One hundred position updates fit one
2800-byte post.

Tile sets retain an image and source tile size; tile displays independently control
cell size, offsets, overlap, cell contents and scrolling. Out-of-source indices
store but do not draw; negative-edge scroll discards cells without wrapping.
Whole list/vector-row maps validate and copy before staged atomic replacement,
with at most16384 cells and700 indices per chunk. One hundred cell writes deliver
one2400-byte post. `compose-image` uses a bounded private CPU pixel surface to build
an independent immutable image from parts, usable as a tile sheet or PNG output.

Sprite/set/display dependencies are acyclic, explicitly released and shared under
the image quota. Replacement validates the new source before dropping the old;
mode-away/back retains reserves without reviving borrowed handles. Live, stale and
released canonical wrappers refuse both session writing and forged incoming graphs.

### F7. Owned off-screen displays

All six modes can be made without a slot, sized independently, installed,
uninstalled and released. Owned identity is distinct from borrowed generation
handles. Installation follows actual page layout and prevalidates quota/geometry;
failure preserves the old slot and committed model. Hidden reserves retain backing,
and explicit detached displays do not silently follow page resizes.

The user's chosen portable CPU capture path covers text, tile and sprite as well
as pixels/off/solid. Text needs actual authorized CP4378×12 atlas bytes. Capture
contains the source's content only, not other layers, a caret, suppression or
whole-layer alpha; pixel-center sampling and integer source-over have explicit
limits. Consumers retain immutable snapshots, so later edits, resize or release
cannot mutate existing sprites, tile sets or draws. Native on-screen renderers
remain separate, with no universal Canvas/CPU/GPU bit-exactness promise.

Owned displays, raster visits, native backing and tint caches are bounded.
Data-only owned text creates no second keyboard reader. Teardown drops dependencies
before backing, and accepted/refused image restoration preserves the same authority
boundary as earlier graphics.

### F8. Lisp tour and accepted Chromium evidence

`display-demo.lisp` ports text, pixels, sprites, tiles, solid color and their
five-layer composite into finite Lisp examples. The reference combined tour uses
separate begin/assets/layer/step/finish datums within its unchanged replay budget;
the compiled worker also supports a single-datum entry.

`display-demo-ui.lisp` adds an ongoing console-UI panel on text0, above scene
sprites1/pixels2/text4/tiles5/solid6. Buttons, letter mnemonics, Tab/Enter/Space and
mouse release select scenes, pause/play or quit. There is one driver/input loop,
not a console-screen lease hiding the scene. Recovery pauses and ends the old
already-read event batch; scene changes and final exit clean their owned graph.
Sprite positions are cached and rotation wraps for long runs.

The arbitrary1024×768 demo ceiling was removed. Both evaluators exercise larger
desktop sizes such as1366×900 and1920×1080, while real graphics axis/pixel limits
still refuse before allocation. CPU/native-model checks cover partial quotas,
poisoned batches, resize, source copies, interruption/continue/abort and image roots.

The user accepted connected Chromium evidence in place of unavailable Microsoft
Edge. The isolated fresh-memory compiled-worker fixture passed all scenes, PNG/font/
native-canvas rendering, motion, actual child-viewport resize, semantic interruption,
continued identical owned IDs, abort cleanup and busy/repeat refusals. The overlay
also passed native Chromium P/X/A/Escape routing and painting; the user reported it
working in Tauri. Records are in `tools/browser/f8-chromium-evidence.json` and
`f8-ui-evidence.json`. Exact Edge, physical Ctrl+C in that fixture, GPU/monitor and
broader engine/platform certification remain unverified. The sandboxed standalone
Brave launch limitation is recorded, not bypassed.

## Track G — Unified input and practical acceptance

G1–G4 extend one console input owner rather than creating competing device queues.
Canonical immutable events cover keys, pointer, wheel, resize, recovery, text,
composition/edit and revision-tagged replacement. Held state, physical modifier
counts, bounded chronology, adjacent compatible move coalescing and priority
recovery survive drop/focus/capture boundaries. Legacy console events remain a
compatible projection, not another reader.

Pointer geometry is drawable CSS pixels with explicit complete-cell conversion;
wheel units retain pixel/line/page identity. Captured outside release, blur/cancel
and canvas-only secondary context-menu suppression preserve external UI.
General keyboard matching uses exact modifier sets and explicit down/up/repeat;
OS-reserved chords are limitations rather than invented VM keys.

G4 text is explicit opt-in. Committed/replacement text is the insertion path;
preedit is not inserted. Bounded scalar selection/context and atomic multi-part
commits protect Unicode data without claiming a Unicode console font.
Native Ctrl+V/Meta+V/Shift+Insert defaults pass only to the owned TEXT proxy;
paste events do not implement OS clipboard querying/writing. That is the separate
G6 work remaining in TODO.

Host+S and the toolbar share serialized semantic session Save at an empty
top-level compiled prompt. They never inject commands into application/raw/text/
debugger input; ordinary Ctrl+S remains application key data. Host releases stay
consumed in either release order, and the startup Save constructor safely defers
its later-declared menu callback.

G5 has practical acceptance for Ubuntu/Tauri and standalone Brave, standard QWERTY
and a Bluetooth trackball. The user passed the documented Save/download/repeat/
release/custom-host/refusal groups, resize/zoom, pointer/menu/focus recovery,
zero/restore and contextless/selected Ctrl+V. Tauri also passed busy Save refusal
and the observed pointer/resize/paste subsets. Chromium152 DOM/actual-VM checks
provide additional software evidence, not substitutes for real IME or hardware.
The remaining matrix is deferred: monitor/DPR, real IME/dead keys/autocorrect,
unused buttons/wheel variants, unobserved native download details and other targets.
These are not a requirement to repeat the accepted practical profile.

## Track H — Sound device and Lisp audio API

### H1–H3. Finite playback and tracked voices

`/dev/snd/default` is a bounded signed16 mono clip device, not ALSA emulation.
Provider-aware control dispatch distinguishes sound from terminal operations;
owned uploads and accepted receipts avoid per-sample worker traffic and duplicate
playback on reference replay. Finite clips, eight overlapping voices, bounded media
and terminal descriptors have explicit overload/refusal behavior.

`audio-clip`, readiness/capabilities, playback/stop and tracked voice state/gain
operations are implemented in both evaluators. Tokens carry private session/owner
identity; stale queries do not acquire new writers. Every reachable canonical
voice token, including stale/terminal tokens, refuses session images. Halt,
reboot and accepted restore cancel resources; refused restore preserves them.

Browser activation requires a genuine gesture and running context. Tauri enables
its context before user init under native policy, without a test tone or queued
autoplay, and normally hides the activation UI; refusal exposes bounded manual
recovery. Pending or timed-out activation never authorizes late playback.

### H4–H5. Pure synthesis and tested lifecycle

`audio-synth` is explicitly required and pure: parameter/rate/duration/seed in,
bounded samples/immutable clip out, with no device or automatic playback.
Units, envelopes, filtering, clipping/normalization and Park–Miller draws are
frozen and tested across both actual evaluators. Presets/randomization/mutation
remain deterministic; “bfxr-style” is not file-format or algorithm compatibility.

Recording backends and worker tests cover validation, overlap, cancellation,
replay, owner identity and media/image limits. Human Linux Chromium152 and Ubuntu/
Tauri runs passed audible playback, tracked controls/completion, automatic native
activation, minimize/restore and fresh playback without restarting old voices.

The initial sleep/wake run exposed resumed old sound. The fixed Linux path uses
logind PrepareForSleep with its delay inhibitor and exact-generation cancellation
ACK, bounded by750ms/half the configured maximum. The user retested old-tone silence,
zero active voices and fresh playback without the warning. Stop latency was
reported as not noticeable on built-in speakers, not numerically measured.
Other routes/engines/platforms remain outside that H5 acceptance.

### H7. Extended synthesis

White, Breaker, Tan, Whistle, Voice, Bitnoise, Rasp and FMSyn are original bounded
v2 oscillator kernels alongside unchanged v1 square/saw/sine/triangle. Harmonics,
held-noise periods, tangent-pole handling and intrinsic/blend noise correlation
are documented; all continue one seeded draw per sample.

The workbench queries fresh availability/version pairs and enables only real
generators. Both evaluators have golden/tolerance/corner/seed/sample tests, and
the v1 transcripts remain unchanged. `audio-extended.lisp` is device-free;
`audio-extended-play.lisp` explicitly auditions one wave at gain0.02 and cleans its
tracked voice. On2026-12-18 the user confirmed that all eight auditions passed,
along with native Bfxr selection, PCM preview updates and Play/Stop. This completes
H7 for that reported setup; it is human sign-off, not an inference from synthetic
tests. The exact app version/output route were not separately recorded, and other
engines/platforms, measured latency and bfxr algorithm/file compatibility are not
certified. `tools/browser/h7-acceptance.md` records the scoped result.

## Optional applications, shared UI and packaged resources

Console UI is a quiet optional standard library with one application/input loop,
bounded damage, focus/capture and callback-driven dialogs. Menus, EDIT-style bars,
raised release-activated buttons, radio/textbox/checkbox groups and Help preserve
legacy filename/game behavior. Shared painters stage final cell runs rather than
flashing intermediate clears. `ui-draw-to-display!` supports a foreground program
text target without silently redirecting direct console calls or acquiring a lease.

Tetris and Pong use the shared loop/menus while their rules and physics remain
unchanged; the other packaged games retain their own loops. All five are optional
read-only apps under `/usr/games`, not boot commands. Bfxr lives under `/usr/util/bfxr`
with private support names and no auto-load or replacement of home launchers.
`sfx` is the independent bounded codec/pure renderer/playback library, and the15
canonical `/usr/sounds` assets are read-only system data, not personal-home effects.

Standalone app packaging uses explicit file allowlists, size/SHA verification and
the compiled script entry. It seeds readonly `/app` and fresh memory `/home`/`/tmp`,
without personal init/storage/native/network/audio/session-image UI. Return/fault
ends without a general REPL; Restart reloads a fresh VM. Its bounded scrolling
boot log is host-only, never conversation output, and the isolation handoff waits
for its own worker activation before one bounded reload. ELIZA/VADER has an explicit
manifest; packaging never copies an entire personal home or grants distribution rights.

The Node script runner emits faithful stdout/stderr, stdin EOF and exit status
without banners/REPL filtering. Home mounts are read-only unless explicitly enabled;
timeouts/output limits and late cleanup are bounded. Editor metadata, language-server
and compiler analysis use isolated Wasm tooling rather than per-key live-REPL queries.

## How it is checked

`npm run typecheck` runs `tsc --noEmit` over `src/` and `tools/` with `checkJs`,
`strict` and `noUncheckedIndexedAccess`. Compiler changes also require rebuilding
the committed Wasm seed and proving its fixed point; atlas/glossary/cache checks
verify generated sources and shipped inventory.

`npm run paces` runs registered modules headlessly and fails on the first failed
module. They cover both actual evaluators, the compiled worker, VFS/permissions,
console/input/graphics/audio, examples, optional apps, editor tooling and packaging,
alongside native display models and injected providers. Module/check filters must
match; an empty selection never silently passes. Historical Rust-kernel/evaluator
work above is history, not a second current Lisp implementation.

Browser fixtures add real engine/DOM/canvas evidence. Recording backends and CPU
goldens are not physical keyboard, IME, audio-route or GPU proof. G5/H5 acceptance
is scoped to the documented tested profiles; F8 records the accepted Chromium
software gate separately. The full current unfiltered suite and the known
cold-start-sensitive CLI assertion are explicit follow-up work in TODO.

The published site is the same code path: the workflow runs the paces before it
uploads, so a deployment cannot ship a console the checks would reject.
