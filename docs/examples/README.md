# Example programs

`audio-stream.lisp` incrementally generates a quiet three-second mono tone with
bounded prefill/backpressure/drain. `audio-stream-underrun.lisp` deliberately
leaves a silence gap, observes the audio-clock underrun, then resumes fresh PCM.
Both load quietly; explicit run-file needs ready audio in a compiled headed host.
Neither enables sound, writes files or builds an unbounded sample vector.

`audio-longform.lisp` is a compiled-only, original 15-second musical phrase for
finite-audio acceptance. Load is quiet; explicit run checks readiness, owns one
voice and supports Escape or automatic Stop. See
[the listening card](../../tools/browser/audio-longform-acceptance.md) for commands.
It does not activate sound, modify master volume, write files or test real TTS.

`clipboard-smoke.lisp` is a consent-only finite native API check: explicit
run-file overwrites shared clipboard text with a harmless Unicode/multiline
sample, then reads/verifies that sample and leaves it there. Load is quiet.
Never run it automatically against the real OS clipboard.

`view-svg.lisp` opens SVG through the existing `(view)` command on explicit
run-file and stays until Quit; load is quiet. `audio-master-volume.lisp` quietly
defines a gain helper; explicit execution sets4x master gain without playing or
activating sound. Both retain normal capability/refusal behavior.

`system-toasts.lisp` quietly defines `demo-system-toasts`; explicit `run-file`
posts three internal canvas notifications via `(require 'toast)`, with no input
reader, console writes, OS popup or clipboard access.

For a native multiline REPL paste smoke, copy the finite block in
[manual2](../manual/02-the-prompt.md#copying-and-pasting-at-the-repl).
Paste stages it; Enter executes. The supplied-event tests run that block in both
actual evaluators without accessing the OS clipboard.

Short, complete programs for the language and its libraries, each one a topic.
Each is on the machine too: wdos copies this folder to `/usr/examples` every
time it starts, so you can run any of them at the prompt:

```lisp
(load "/usr/examples/lists.lisp")
```

The original printing examples end with an `It prints:` comment holding exact
output. The paces (`tools/paces-examples.mjs`) preserve those compiled load/output
checks. The guarded interactive/drawing programs below instead **load quietly**;
`run-file` starts them. Separate tests exercise their real source in both the
reference evaluator and compiled worker, with explicit machine frames and
synthetic input. Those tests are not OS IME or native clipboard validation.

To change one on the machine, copy it somewhere it will be kept, such as
`(cp "/usr/examples/lists.lisp" "/home/lists.lisp")`, and load that copy.
`/usr/examples` is read-only and rebuilt at each start; edit your `/home` copy.

## Off-screen rendering

[display-demo-ui.lisp](display-demo-ui.lisp) is the **interactive compiled** tour.
Run `(run-file "/usr/examples/display-demo-ui.lisp")` to keep the scene running
under its console-UI panel until Quit/Escape. Scene buttons and T/X/S/L/C/A choose
Text/Pixels/Sprites/Tiles/Color/All; P pauses/plays, Q exits. Tab/Enter/Space and
mouse release use shared UI routing. It owns text0 over scene1/2/4/5/6 without
hiding graphics or changing console3/backdrop7. Use fresh unused slots/reserves.

[display-demo.lisp](display-demo.lisp) is the finite six-scene Lisp port of the
native display demo. Quiet load defines single-mode and staged combined entries;
guarded run-file shows text for one frame. Use the
[From Lisp](../display.md#from-lisp) instructions for all six modes, the reference
VM's separate setup/step/finish datums, fresh-slot guards, optional explicit PNG,
resize and cleanup. The browser acceptance fixture lives in `tools/browser`,
not this shipped example directory.

[offscreen-reuse.lisp](offscreen-reuse.lisp) renders into an independently sized
pixel display and reuses immutable captures through drawing, sprites and tile
sets. It installs only into a fresh unused layer0 (including reserves), shows
uninstall/resize and releases local dependencies.
[offscreen-capture.lisp](offscreen-capture.lisp) captures real CP437 text, tile
maps and rotated sprites through portable CPU renderers, without a native canvas
or slot. It requires authorized CPU font data and cleans partial allocations on
refusal. Both load quietly; explicit `run-file` runs the finite guarded example.
See [manual12](../manual/12-console-input-and-layers.md#owned-off-screen-displays).
These are not physical GPU/native acceptance.

## Explicit OS clipboard examples

[clipboard-copy.lisp](clipboard-copy.lisp) and [clipboard-read.lisp](clipboard-read.lisp)
load quietly. Explicit `run-file` accesses persistent **shared OS state**:
copy overwrites it, read copies it and prints only the length. Consent to that
effect first, with non-sensitive text. Tauri is automatic; browsers require the
external per-operation gesture and engine permission. No example harness accesses
the real clipboard. See [manual12](../manual/12-console-input-and-layers.md#os-clipboard-text).

## Console UI counter

[console-ui.lisp](console-ui.lisp) uses `(require 'console-ui)` and a single
application loop with focused buttons, clipped painting and restoring screen
ownership. Load/require are quiet; run `(run-file "/usr/examples/console-ui.lisp")`
to interact. Tab/Shift+Tab focus, Enter/Space activate and Q exits.
The example runs in the console, not the headless CLI. Its finite host checks
exercise both evaluators without claiming additional hardware/IME certification.

The same file defines a small editor workbench:

```lisp
(load "/usr/examples/console-ui.lisp")
(ui-run! (ui-editor-application "/tmp"))
```

Type multiple lines; F2 opens, F3 saves, Shift+F3 saves as, Ctrl+N creates New and
Escape quits. New/Open/Quit confirm unsaved edits, default Cancel. F10/Alt+F/Alt+E
open File/Edit menus. Save preserves UTF-8 BOM/line endings and creates a fresh
verified backup for existing data; external changes refuse. Mixed endings need
normalization confirmation. A failed write may leave a prefix, with no atomic
replace or automatic rollback. A refused close blocks file-service I/O until a
fresh Host/reboot; preserve the buffer first. The workbench's65536-scalar/4096-line control supports
arrows, line joining, scrolling, selection and bounded undo/redo.
Shift+arrows/Ctrl+A select; Ctrl+Z/Y undo/redo; Tab/Shift+Tab indent and Ctrl+Tab
traverses focus. F4 Copy, F5/Ctrl+X Cut and F6 Clipboard Paste are explicit
clipboard operations; Ctrl+C copies and Host+C interrupts.
File I/O is explicit in the example callbacks, not in the picker or control.

For native text/Unicode/paste/composition and editable modal fields:

```lisp
(ui-run! (ui-editor-text-application "/tmp"))
```

This opt-in variant uses the same single owner with revision-tagged replacement.
Ctrl+V is native paste, not an extra clipboard API read. Refusals retain edits.
No automated fixture accesses the real OS clipboard or certifies physical IME.

Editing uses a bounded gap buffer and incremental line/tab indexes. Ordinary
changes repaint affected rows, not the whole viewport. Native context is a
bounded750-scalar window, not a full document copy. The live model holds the
document in slot0; `(ui-editor-application-text app)` explicitly copies its text.
On exit the return model still contains text/path/dirty/status/format-info.

## Command-line capture examples

[cli-arguments.lisp](cli-arguments.lisp) prints each argument after the program
path; [cli-stdin.lisp](cli-stdin.lisp) reads one line and prints it, or reports
EOF on stderr. Both load quietly. In a browser, running the second waits for
console input; use the Node CLI for unattended capture tests. See
[Chapter 4](../manual/04-source-files.md#running-from-a-native-terminal).

```sh
node bin/wdos.mjs docs/examples/cli-arguments.lisp Ada λ > actual.stdout
cmp actual.stdout tools/fixtures/cli/arguments.stdout
printf 'hello\n' | node bin/wdos.mjs docs/examples/cli-stdin.lisp > actual.stdout
cmp actual.stdout tools/fixtures/cli/stdin.stdout
```

## ZIP examples

The optional `(require 'zip)` library is owned by wdos and shipped offline.

```lisp
(run-file "/usr/examples/zip-local.lisp")
```

[zip-local.lisp](zip-local.lisp) creates a tiny ZIP and extracts `hello.txt` under
a fresh `/tmp/zip-local-example`, then prints its text. It is finite, offline,
and refuses repeated runs rather than overwriting existing output. Loading it
only defines `zip-local-demo`, which accepts a different fresh root.

[zip-download.lisp](zip-download.lisp) defines `download-and-unzip`; loading is
quiet and performs no network or file operations. Calling it with trusted URL
and fresh paths starts a binary download then extraction. Explicit `run-file`
downloads WordNet to `/home/wordnet-download.zip` and extracts to
`/home/wordnet-download`; it requires desktop `/dev/net` and does not activate
a dataset. CRC detects corruption, not publisher authenticity.

See [manual chapter 3](../manual/03-files-and-directories.md#extracting-zip-archives)
for paths, limits, incomplete output and safe retry behavior.

## Console, input and entry programs

```lisp
(load "/usr/examples/console-drawing.lisp")     ; definitions only
(run-file "/usr/examples/console-drawing.lisp") ; execute guarded demo
```

No procedure named `main` runs automatically. These files use the dynamic
`main-module?` guard; ordinary `load` and cached `require` do not start them.
Use a standard booted console in either evaluator. Frame examples need a real
page/frame loop; continuous animation belongs in the compiled worker.

| Example | What to observe | Manual / mode |
| --- | --- | --- |
| [console-drawing.lisp](console-drawing.lisp) | Clipped text, absolute tabs, literal raw glyph 9, regions and signed scroll; caret/style restore, cells remain | [Chapter 12: drawing](../manual/12-console-input-and-layers.md#drawing); finite, grid >=4×4 |
| [finite-frames.lisp](finite-frames.lisp) | Five fresh frames; CSS page pixels distinct from cells; elapsed monotonic milliseconds | [Chapter 12: delivery](../manual/12-console-input-and-layers.md#delivery-frames-and-page-size); finite, frame host |
| [program-text.lisp](program-text.lisp) | Borrowed local layer-0 handle, positioned text and raw cells, five frames, mode cleanup; no handle in `_` | [Chapter 12: layers](../manual/12-console-input-and-layers.md#program-layers); finite, unused/off layer 0 |
| [pixel-shapes.lisp](pixel-shapes.lisp) | Native shapes, transparent clear, pen/per-call color, source-over alpha and signed scroll; five frames, local handle/only layer-0 cleanup | [Chapter 12: pixels](../manual/12-console-input-and-layers.md#pixel-drawing); **fresh session**, layer 0 and its reserves unused |
| [pixel-points.lisp](pixel-points.lisp) | Two finite frames, 100 individual point calls/frame in one bounded batch after setup | [Chapter 12: pixels](../manual/12-console-input-and-layers.md#pixel-drawing); **fresh session**, layer 0 and its reserves unused |
| [pixel-curves.lisp](pixel-curves.lisp) | Circles, an arc, Bezier curves and thick lines in translucent colors, each pixel blended once; a circle crossing the left edge keeps its shape; five frames, only layer-0 cleanup | [Chapter 12: curves](../manual/12-console-input-and-layers.md#circles-arcs-curves-and-thick-lines); **fresh compiled session** (the reference evaluator refuses its frames), layer 0 and its reserves unused |
| [rgba-image.lisp](rgba-image.lisp) | A grass tile computed byte by byte, made an image with `rgba->image`, drawn at four sizes and released; two frames, only layer-0 cleanup | [Chapter 12: building an image from pixels](../manual/12-console-input-and-layers.md#building-an-image-from-pixels); **fresh session**, layer 0 and its reserves unused |
| [raster-tile.lisp](raster-tile.lisp) | Four 16×16 tiles (grass, flowers, a path, a stone) drawn in code with `(require 'raster)`, made one image, cut into a tile set and shown as a map; two frames, only layer-0 cleanup | [Chapter 19: Raster drawing](../manual/19-raster-drawing.md); **fresh session**, layer 0 and its reserves unused |
| [raster-strokes.lisp](raster-strokes.lisp) | Each stroke join (miter, round, bevel) and cap (butt, round, square) drawn side by side with `raster-stroke!`, over a thin line showing the path; made an image and drawn twice the size; two frames, only layer-0 cleanup | [Chapter 19: strokes](../manual/19-raster-drawing.md#strokes); **fresh session**, layer 0 and its reserves unused |
| [bitmap-images.lisp](bitmap-images.lisp) | Immutable filled bitmap, pixel-display snapshot, scaled drawing, two frames and explicit release; no files | [Chapter 12: bitmaps](../manual/12-console-input-and-layers.md#bitmap-images); **fresh session**, layer 0 and its reserves unused |
| [sprite-bounds.lisp](sprite-bounds.lisp) | Finite detached sprite bounds/overlap, no page writes, explicit cleanup | [Chapter 12: sprites](../manual/12-console-input-and-layers.md#sprites); renderer-bound reference or compiled VM, not CLI |
| [sprite-animation.lisp](sprite-animation.lisp) |100 sprites,30 frames, one move post per frame; no files/input/sound, explicit cleanup | [Chapter 12: sprites](../manual/12-console-input-and-layers.md#sprites); **fresh compiled graphical session**, layer0 and reserves unused |
| [tile-map.lisp](tile-map.lisp) | Two finite tile frames, vector-row map, cell size, fractional offsets and scrolling; explicit cleanup, no input/audio/files | [Chapter 12: tiles](../manual/12-console-input-and-layers.md#tile-sets-and-maps); **fresh graphical session**, layer0 and reserves unused |
| [tile-composition.lisp](tile-composition.lisp) | CPU image composition, PNG save/load and one finite tile frame; refuses an existing `/tmp/f6-composed.png` | [Chapter 12: composition](../manual/12-console-input-and-layers.md#composing-a-set-without-the-unfinished-f7-api); **fresh graphical session**, layer0 and reserves unused |
| [bitmap-png.lisp](bitmap-png.lisp) | Finite PNG load/crop/save, transparent readback and explicit release; creates fresh `/tmp/bitmap-png-example`, refuses repeat rather than clobbering | [Chapter 12: PNG](../manual/12-console-input-and-layers.md#png-files); works in headless CLI too |
| [bitmap-png-draw.lisp](bitmap-png-draw.lisp) | Same PNG pipeline plus scaled pixel drawing, display snapshot saved as PNG and two frames; fresh `/tmp/bitmap-png-draw-example` | [Chapter 12: PNG](../manual/12-console-input-and-layers.md#png-files); **fresh graphical session**, layer 0 and its reserves unused |
| [keyboard-inspectors.lisp](keyboard-inspectors.lisp) | Legacy raw versus general ownership; exact Ctrl+Enter rejects Shift/repeat; recovery resynchronizes | [Chapter 12: keyboard](../manual/12-console-input-and-layers.md#general-keyboard-events); interactive, Escape/20 events/1s inactivity |
| [input-secondary-click.lisp](input-secondary-click.lisp) | Secondary mouse down/up and console-cell drawing; recovery and held buttons | [Chapter 12: mouse](../manual/12-console-input-and-layers.md#mouse-and-wheel-input); Escape/20 events/500ms inactivity |
| [unicode-buffer.lisp](unicode-buffer.lisp) | Selected `hello[1,4)` replaced by `X` → `hXo`; chunk/revision/epoch checks; contextless Unicode commit assembly; preedit is not insertion | [Chapter 12: text](../manual/12-console-input-and-layers.md#text-ime-and-native-editing); interactive, Escape/40 events/1s inactivity |
| [input-mixed-devices.lisp](input-mixed-devices.lisp) | One reader for shortcuts/repeats, mouse-to-cell drawing, native wheel units, contextless Unicode commits, preedit/edit reports, resize and recovery | [Chapter 12: mixed devices](../manual/12-console-input-and-layers.md#mixed-device-loop); interactive, Escape/24 events/500ms inactivity |
| [input-native-acceptance.lisp](input-native-acceptance.lisp) | Nine-kind actual-VM inspector, scalar-complete text or revision1/range[1,4) replacement, previews separate; not an editor or automatic certification | [Chapter 12: native acceptance](../manual/12-console-input-and-layers.md#native-acceptance-not-automatic-certification); quiet load/require, guarded one replacement/Escape/120×250ms polls; no clipboard API |
| [host-save-context.lisp](host-save-context.lisp) | Harmless image data and a custom prompt; quiet load, finite guarded setup, explicit synchronous prompt cleanup | [Chapter 5: isolated Host Save](../manual/05-images.md#isolated-host-save-check); compiled memory-home test only, no key interception or file writes |
| [prompt-settings.lisp](prompt-settings.lisp) | Data-only prompt, tab 4 and solid backdrop; original settings restored synchronously without file writes | [Chapter 12: startup](../manual/12-console-input-and-layers.md#startup-and-prompts); finite, solid layer 7 |
| [binary-octets.lisp](binary-octets.lisp) | Octets 0/128/255 without UTF-8 conversion; scoped ports and `/tmp` cleanup | [Chapter 13: binary I/O](../manual/13-network-resources.md#byte-oriented-file-and-network-ports); finite, no network |

Keyboard/text demos use Ctrl+Enter as a neutral command. Host+S is the page's
compiled session-image Save at an empty top-level prompt, not editor file Save
and never an application event. The demos stop even unattended;
timeout 0 is available when calling inspector procedures for polling. The
Unicode sample is a bounded scalar-buffer model, not a complete editor:
preedit is separate, native history intentions are reported, and CP437 display
cannot render all stored Unicode. Native OS IME/clipboard and WebKit/Tauri
behavior remain unverified.

`console-backdrop-init.lisp` is intentionally a different kind of recipe:
loading it installs a lasting backdrop/style choice. Review it before copying
forms into an existing init script. Never overwrite your init file to install a demo.

Pixel, bitmap, sprite and tile examples prove
actual-VM/native-buffer behavior in headless paces, not physical GPU/native
presentation. Off mode does not mean an old reserve is unused: never use these
fresh-session demos to replace a user's existing pixel content. Mouse/wheel and
finite audio examples are listed below; text interaction needs a browser/PWA or
desktop console, not the headless CLI. Unavailable input capabilities raise
conditions rather than starting an unattended reader.
The G4 **non-Lisp developer fixture** is outside this collection at
`tools/browser/g4-native-text.html`; serve the repository root and follow
`tools/browser/README.md`. It is not copied into the VM or offline shell.

## The language

| Example | What it shows | More in the manual |
| --- | --- | --- |
| [lists.lisp](lists.lisp) | `map`, `filter`, `fold`, `sort`, association lists, `any` and `every` | [Glossary](../manual/08-glossary.md) |
| [strings.lisp](strings.lisp) | case, splitting and joining, searching, numbers to and from text, characters | [Glossary](../manual/08-glossary.md) |
| [vectors.lisp](vectors.lisp) | changing a place, `vector-map`, `subvector` and a table of counts | [Glossary](../manual/08-glossary.md) |
| [numbers.lisp](numbers.lisp) | big integers, exact fractions, rounding and division | [Glossary](../manual/08-glossary.md) |
| [hash-tables.lisp](hash-tables.lisp) | a word count: counting, sorting the keys, walking a table | [Hash tables](../manual/10-hash-tables.md) |
| [records.lisp](records.lisp) | `define-record-type`: a type with its own fields and setters | [Records](../manual/09-records.md) |
| [control.lisp](control.lisp) | named `let`, `do`, several values, `parameterize` and `dynamic-wind` | [The prompt](../manual/02-the-prompt.md) |
| [conditions.lisp](conditions.lisp) | `guard`, `error`, `raise` and reading an error's report | [Errors and the break loop](../manual/06-errors-and-the-break-loop.md) |
| [macros.lisp](macros.lisp) | `define-syntax` with `syntax-rules`, and `macroexpand-1` | [Glossary](../manual/08-glossary.md) |
| [format.lisp](format.lisp) | `format` and its directives | [Glossary](../manual/08-glossary.md) |
| [json.lisp](json.lisp) | `json-read` and `json-write` | [Glossary](../manual/08-glossary.md) |
| [regex.lisp](regex.lisp) | `(require 'regex)`: a search, its groups, replacing, splitting and a bad pattern | [Regular expressions](../manual/11-regular-expressions.md) |

## Files, libraries and the machine

### Finite mouse programs

These install definitions silently on `load`/`require`; use `run-file` to start.
Each runs at most twenty 100ms polls, or stops on unmodified Escape.

| Example | What it shows |
| --- | --- |
| [pointer-inspector.lisp](pointer-inspector.lisp) | Mixed key/pointer/wheel/recovery snapshots |
| [pointer-console-draw.lisp](pointer-console-draw.lisp) | Explicit CSS→complete-console-cell conversion and existing text drawing |
| [pointer-wheel-units.lisp](pointer-wheel-units.lisp) | Native horizontal/vertical deltas and pixel/line/page units |

See [mouse and wheel input](../manual/12-console-input-and-layers.md#mouse-and-wheel-input).
### Finite audio programs

The finite audio examples only install definitions on `load`. First genuinely
activate **Enable sound**, then explicitly `run-file` one:

| Example | What it shows | More in the manual |
| --- | --- | --- |
| [audio-tone.lisp](audio-tone.lisp) | Explicit sine-to-signed16 conversion; finite 0.2-second tone, gain 0.1 | [Finite audio](../manual/14-finite-audio.md) |
| [audio-overlap.lisp](audio-overlap.lisp) | Two finite square clips; bounded overlap, no looping | [Finite audio](../manual/14-finite-audio.md) |
| [audio-status.lisp](audio-status.lisp) | Honest readiness/capabilities and convenience-owner stop-all; no playback | [Finite audio](../manual/14-finite-audio.md) |
| [audio-voice-control.lisp](audio-voice-control.lisp) | Local tracked voice, snapshot/gain/stop; finite 0.2 seconds at gain 0.02 | [Tracked voices](../manual/14-finite-audio.md#tracked-voices) |
| [audio-voice-completion.lisp](audio-voice-completion.lisp) | Bounded cooperative polling; audio-clock completion or explicit stop at the poll limit | [Tracked voices](../manual/14-finite-audio.md#tracked-voices) |
| [audio-seeded.lisp](audio-seeded.lisp) | Device-free deterministic pickup generation; exact headless summary | [Synthesis](../manual/14-finite-audio.md#deterministic-synthesis-without-a-device) |
| [audio-seeded-play.lisp](audio-seeded-play.lisp) | Explicit seeded finite laser, readiness check and gain 0.02 | [Synthesis](../manual/14-finite-audio.md#deterministic-synthesis-without-a-device) |
| [audio-extended.lisp](audio-extended.lisp) | Device-free repeatability checks and twelve supported waveform/version summaries; finite CLI run | [Extended waves](../manual/14-finite-audio.md#extended-waveforms-original-version-2-definitions) |
| [audio-extended-play.lisp](audio-extended-play.lisp) | One explicit readiness-guarded 0.2-second audition, gain0.02, local tracked cleanup and at most24 frames | [Extended waves](../manual/14-finite-audio.md#extended-waveforms-original-version-2-definitions) |

`audio-seeded.lisp` works with `node bin/wdos.mjs docs/examples/audio-seeded.lisp`
without a sound device, printing `(8000 800 1/10)`. The separate playback
example never enables sound. Both require the pure `audio-synth` library,
install reusable definitions quietly on load/require, and execute only with
an explicit `run-file`/CLI entry. All seeds, rates and durations are explicit.

`node bin/wdos.mjs docs/examples/audio-extended.lisp` prints twelve
`(symbol version 800 1/10)` rows without sound. Quietly load
`/usr/examples/audio-extended-play.lisp`, lower system volume, check readiness,
then explicitly call `(audition-extended-wave 'white 42)` for one new label.
The guarded `run-file` defaults to Breaker; it never enables sound. Compare
White, Breaker, Tan, Whistle, Voice, Bitnoise, Rasp and FMSyn at fixed pitch,
rate and seed, then Noise mix/Breaker duty. Human comparisons for all eight
remain pending, as does native workbench rendering/listening. These are original
bounded v2 definitions, not bfxr algorithms or anti-aliased models; pure tests
do not expand H5's tested Ubuntu/Tauri and Linux Chromium152 lifecycle scope.

Tracked tokens are transient and **all retained tokens refuse images**, even
after completion or stop. These examples keep tokens local and return only
ordinary summaries. Polling frames never prove audio completion, and neither
example unlocks sound, waits indefinitely or promises physical audibility.

| Example | What it shows | More in the manual |
| --- | --- | --- |
| [files.lisp](files.lisp) | writing a file, reading it a line and a datum at a time, listing a folder | [Files and directories](../manual/03-files-and-directories.md) |
| [shapes.lisp](shapes.lisp) | a library: `(library name (export ...))` and the names it keeps private | [Source files](../manual/04-source-files.md) |
| [using-a-library.lisp](using-a-library.lisp) | `require`-ing shapes.lisp, and the documentation it brings | [Source files](../manual/04-source-files.md) |
| [testing.lisp](testing.lisp) | `(require 'test)`: `define-test`, the checks, and a report | [Source files](../manual/04-source-files.md) |
| [pretty.lisp](pretty.lisp) | `(require 'pretty)`: data printed as indented text | [Source files](../manual/04-source-files.md) |
| [xml-roundtrip.lisp](xml-roundtrip.lisp) | `(require 'xml)`: a document read, one attribute changed and written back, reading what was written gives the same lists | [Chapter 18: writing](../manual/18-xml.md#writing-xml) |
| [xml-read.lisp](xml-read.lisp) | `(require 'xml)`: a small SVG read as SXML, its namespace mapped, its elements and attributes read with the helpers | [Chapter 18: XML](../manual/18-xml.md) |
| [svg-validate.lisp](svg-validate.lisp) | `(require 'svg)`: an SVG tile validated into list data, its path made absolute and its styles merged, then a file outside the subset refused | [Chapter 20: SVG graphics](../manual/20-svg-graphics.md) |
| [svg-tiles.lisp](svg-tiles.lisp) | `(require 'svg)`: `/usr/images/jrpg-tiles.svg` rendered at twice its size into a tile set and shown as a map, seamless | [Chapter 20: SVG graphics](../manual/20-svg-graphics.md) |
| [tiled-map.lisp](tiled-map.lisp) | Quiet XML-backed Tiled subset loader; explicit finite run converts firstgid/empty cells and feeds a copied CSV matrix to an owned F6 display, then uninstalls/releases it without hidden reserves. Compiled harness checks repeated runs, native cells and caller-resource preservation. | [Chapter 20: Tiled maps](../manual/20-svg-graphics.md#tiled-maps) |
| [svg-sprites.lisp](svg-sprites.lisp) | `(require 'svg)`: a slime's walk frames, Inkscape layers, rendered by id into sprites over a shared shadow and walked across the screen | [Chapter 20: SVG graphics](../manual/20-svg-graphics.md) |
| [jrpg-scene.lisp](jrpg-scene.lisp) | Escape-cancellable loading precedes the 20×10 SVG scene: smooth motion/camera, animated water, collision, facing/hints and blocked feedback. Space touches the sign. F1/Help shows controls; F2/File restarts without reloading assets. View/P/G toggle pause/grid; View/M mutes cached sounds (browser needs Enable sound). File/Exit or Escape cleans up. `(demo-jrpg-scene 10)` is a silent finite smoke test. Requires unused layers 0/1/2. | [Chapter 20: SVG graphics](../manual/20-svg-graphics.md) |
| [common-lisp.lisp](common-lisp.lisp) | `(require 'cl)`: Common Lisp's names, and where they differ | [Source files](../manual/04-source-files.md) |
| [records-db.lisp](records-db.lisp) | `/dev/db`: keeping a value between visits | [Files and directories](../manual/03-files-and-directories.md) |
| [net.lisp](net.lisp) | `(require 'net)`: asking a model on this computer, reading the reply as it comes (the desktop app only) | [Network resources](../manual/13-network-resources.md) |
| [sql.lisp](sql.lisp) | `(require 'sql)`: a SQLite table, parameters bound, rows read back, a transaction and an error (the desktop app only) | [Databases](../manual/16-databases.md) |
| [proc.lisp](proc.lisp) | `(require 'proc)`: the computer's own `sort` run for its output, failing, talked to through ports and killed (the desktop app only) | [Host programs](../manual/17-host-programs.md) |

`net.lisp` needs the desktop app and a model server such as Ollama. The paces run
it against a stand-in server, so the words in its `It prints:` comment are the
stand-in's. A real model answers in its own words. `sql.lisp` needs the desktop
app too; the paces run it against Node's own SQLite, which answers as the app's
does. `proc.lisp` needs the desktop app, `/home` pointed at a folder and `sort`
allowed; the paces run it against a `sort` written in Node, which sorts as the
computer's does for its words.
