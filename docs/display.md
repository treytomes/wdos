# The display system

wdos does not emulate a video card. There is no VRAM, no register interface and no
mode set: `src/display/` is a host-side compositor that presents page-sized
surfaces through one canvas. This document describes that layer — the model, the
conventions, and the deliberate differences from
[Mini Micro](https://miniscript.org/wiki/Display), whose eight-layer display it
follows in spirit.

## From Lisp

For an interactive tour rather than a short frame-limited run:

```lisp
(run-file "/usr/examples/display-demo-ui.lisp")
```

The **compiled** console-UI panel stays above the scene until Quit/Escape.
Choose Text/Pixels/Sprites/Tiles/Color/All with the buttons, Tab plus Enter/Space,
or their letter mnemonics (T/X/S/L/C/A). P toggles Pause/Play and Q exits;
managed buttons activate on release. Mouse clicks and drag-out cancellation use
the shared console-UI routing. Recovery pauses; resize relays out the panel and
refreshes the selected scene when the window is large enough.

The panel owns foreground text0; scene sprites1/pixels2/text4/tiles5/solid6 remain
visible without a restoring console-screen lease. Console3/backdrop7 are untouched.
Those slots and their hidden reserves must be unused. Cleanup releases the scene,
overlay and input scope. The reference evaluator retains the finite/staged tours
below; this ongoing UI loop targets the compiled VM.
Sprite positions are cached and rotation wraps, avoiding per-property Host
queries each frame and an eventual rotation-limit failure. Recovery ends the old
already-read event batch so the refocusing key cannot immediately undo its pause.

The optional [display-demo.lisp](examples/display-demo.lisp) ports all six
`public/demo.js` scenes through documented F2–F7 APIs, not JS raster shortcuts.
Boot never loads it; loading only defines procedures:

```lisp
(load "/usr/examples/display-demo.lisp")
(demo-display 'text 1)
(demo-display 'pixel 1)
(demo-display 'sprite 1)
(demo-display 'tile 2)
(demo-display 'solid-color 2)
(demo-display 'all 2) ; compiled worker only in a single datum
```

`run-file` starts text for one frame. Frame counts are exact1..60, default1;
static scenes hold that many frames, tiles scroll once per subsequent frame,
sprites move/rotate and solids recolor. Initial pages must be at least64×48
**CSS pixels**, within the graphics limits of4096 per axis and4194304 total pixels;
there is no1024×768 demo-only ceiling. All selected slots must pass `display-slot-unused?`, including
hidden off-mode reserves, before allocation/installation. Use a fresh graphical
session. Reference exercises include large desktop pages and one frame, retaining its
256-call/1MiB per-datum budget.

For combined mode in **either evaluator**, submit each line as a separate datum.
Do not wrap these in `begin` on the reference evaluator:

```lisp
(demo-display-begin!)
(demo-display-assets!)
(demo-display-layer! 'solid-color)
(demo-display-layer! 'tile)
(demo-display-layer! 'text)
(demo-display-layer! 'pixel)
(demo-display-layer! 'sprite)
(demo-display-step!)
(demo-display-step!)
(demo-display-finish!)
```

Optionally call `(demo-display-png!)` after installing the pixel layer. It
explicitly writes the program's86-byte RGBA PNG fixture to **fresh**
`/tmp/f8-display.png`, loads through restricted VFS `load-image` and draws it.
Existing output refuses rather than overwriting; repeat requires a fresh VM or
explicit removal of that known test file. Ordinary scene runs never access PNG
files, home/init/settings, remote forms, network, audio or another reader.

| JS scene | Lisp motif and intentional adaptation |
| --- | --- |
| text | Title, dimensions, CGA per-cell swatches, glyph strip and inverse card. Positioned text clips; no stream/wrap/cursor API is invented. |
| pixel | Night grid, outlined sun, mountain ridge, cyan border, translucent scanlines and bit-coded label. Scanline density/label length are bounded. |
| sprite | F3-painted ball, ship and star; three scaled/rotated entries with a tinted star and bounded motion. Reduced count versus JS's6..18. |
| tile | Original eight-tile64×32 sheet: grass/brick/water/gravel/dots/stone/star/blank. Shoreline pattern and phase-row scrolling; bounded24×12 map. |
| solid-color | Finite blue/green sine cycle on an owned layer. |
| all | Sprites0 over translucent pixel sky1, text card2, floor4 and solid6. |

Single scenes use owned slot0. The native JS page can reset its manager and use
layer3; Lisp **cannot and must not**. The combined mapping leaves protected
console3 and managed backdrop7 unchanged. Existing opaque console cells can
cover the floor; that is honest caller preservation, not a reason to clear them.
No `with-console-screen` scope is used: it intentionally hides program graphics.

Text coordinates are zero-based cells; graphics use top-left CSS/logical pixels.
Tile source pixels and CSS cell sizes differ. F3 shapes use opposite inclusive
corners, F4 images origin/positive size. Live `display-size`/layer queries are
used, never DPR or text-grid estimates. Installed displays follow resize and clip;
staged steps clamp sprite centers to the current page, including zero size.
Shrinking loses cropped pixel data; enlarging does not automatically rebuild the
scene. Assets are painted once on explicitly sized F7 sources and reused as
independent immutable `image-region` snapshots. Source repaint/release cannot
mutate consumers. Text capture requires actual CPU CP437 atlas data; portable
CPU and native Canvas antialiasing/low-alpha/color conversion can differ.

Single-call ownership is local `dynamic-wind`. Stages track accepted resources
immediately in one private transient cleanup stack. Failure/reference
interruption unwinds it; finish drops its root and cleans all dependencies.
Finish before session Save: even stale/released reachable handles refuse images.
Compiled Host+C enters the normal debugger: continue retains, abort unwinds the
active stage. Between successful stages, resources remain owned until finish.
Standard display/write/ports, console state, prompt/history, last-result mutator
semantics and input ownership remain unchanged.

`npm run paces -- --module display-demo` drives both actual evaluators and native
display models/CPU captures. `tools/browser/f8-display.html` is a separate
fresh-memory compiled-worker/native-canvas developer fixture, served with
COOP/COEP; `tools/browser/run-f8-display.mjs --browser /actual/executable`
uses a fresh profile and bounded finite protocol. The user-approved connected
Chromium run passed PNG/font rendering, motion, resize, semantic interruption,
continue/abort and cleanup; [recorded evidence](../tools/browser/f8-acceptance.md)
distinguishes its VM interrupt action from a keyboard chord. Exact Microsoft Edge
remains unverified, but is no longer required for the accepted Chromium gate.
Neither run certifies physical GPU, keyboard, monitor, Tauri or cross-platform behavior.

## Layer model

The screen is a stack of eight layers, numbered `0` (front) to `7` (back),
composited over black:

```
  layer 0   frontmost
    ...
  layer 7   backmost
  black     the cleared canvas
```

Every slot holds exactly one display object. Each slot also keeps one display of
every registered type on hand, so assigning `display.mode` swaps in an existing
object instead of constructing one. The object you were holding is detached: its
`index` becomes `-1`, `attached` becomes false, and it stops drawing. Always read
the current object back with `manager.display(n)` after a mode change.

- `new DisplayManager()` creates eight slots, all `off`.
- `manager.registerType(mode, factory)` registers a layer type.
- `manager.reset(stack)` installs a stack such as
  `{ 3: displayMode.text, 7: displayMode.solidColor }`; unlisted layers are `off`.
- `display.install(n)` adopts an off-screen display into slot `n`.
- `manager.text` and `manager.gfx` resolve to the frontmost text and pixel
  displays, or `null`.

`createDisplaySystem()` constructs the manager, registers a display for each of
the five display modes (`off` has none, it is a slot with nothing in it) and
installs the default stack: CP437 text on layer 3 over a solid background on layer
7, or only the background when no font atlas is supplied.

## Modes

F6's Lisp tile sets/maps and CPU composition are documented in
[manual12](manual/12-console-input-and-layers.md#tile-sets-and-maps) and their
bounded packets/lifetime in
[graphics-boundary.md](graphics-boundary.md#additive-tile-transport-f6-abi26-unchanged).
`compose-image` remains a narrow CPU helper. F7 additionally exposes owned
`make-display`/`install-display!` displays and portable CPU captures. Native
TileDisplay remains the on-screen renderer.

### Owned displays and portable captures (F7)

See [manual12](manual/12-console-input-and-layers.md#owned-off-screen-displays)
for complete signatures, explicit/default dimensions, source sampling, quotas,
layout and release. `src/os/displays.js` keeps owned IDs0x10000000..0x1fffffff
separate from borrowed attachment IDs below0x10000000. All six modes can be
constructed in no slot, explicitly sized, drawn through existing handle-first
operations and installed into non-console slots. Uninstall removes active/hidden
reserve references while retaining ownership. Installed reserves follow page
layout; detached independent surfaces do not.

`src/display/capture.js` supplies bounded portable text/tile/sprite rasterization
alongside pixel/off/solid capture. Native on-screen renderers are not replaced.
Only source content is captured; layer alpha/caret/presentation suppression are
excluded. Consumers retain immutable accepted CPU snapshots; later source edits
or release cannot change sprites or tile sets. Self-drawing is isolated, not a
mutable dependency cycle. Actual CPU CP437 data enters through the additive
bounded PNG path in `loadFontAtlas`; native-only custom fonts may boot, but missing
CPU font capability refuses capture.

Lifecycle uses graphics31 operations500–505 and existing image-region/source
routes, without ABI/WasmGC type changes. Implicit temporary snapshots release on
unwind after consumer acceptance; explicit bitmaps are the efficient
render-once/share-many path. Portable nearest-neighbor pixel-center sampling and
F3 integer blending do not promise universal Canvas/GPU edge/color-space equality.

### Lisp layers (implemented F2/F3 core)

The layer library is loaded at boot in both evaluators.
`(require 'display)` is harmless but unnecessary.
Standard `display`, `write` and port output keep their printing behavior.

| Procedure | Result |
| --- | --- |
| `(display-layer n)` | Borrowed opaque `#<display>` record for slot 0–7, except 3 |
| `(display-mode n)` | Selected mode symbol; layer 3 may report `text` |
| `(set-display-mode! n mode)` | Select `off`, `solid-color`, `text`, `pixel`, `tile` or `sprite`; no value |
| `(display? value)` | Canonical wrapper predicate, true even for stale handles |
| `(display-alpha handle)` | Selected real whole-layer alpha, 0–1 |
| `(set-display-alpha! handle alpha)` | Select alpha without modifying contents; no value |
| `(display-color handle)` | Standard RGBA record, for solid-color layers only |
| `(set-display-color! handle color)` | Select solid color without modifying layer alpha; no value |
| `(display-dimensions handle)` | Text-layer `(columns rows)` in cells, not CSS page pixels |
| `(display-colors handle)` / `(set-display-colors! handle foreground background)` | Query/select immutable standard drawing colors |
| `(display-inverse? handle)` / `(set-display-inverse! handle boolean)` | Query/select inverse for positioned text and clearing |
| `(display-write-at! handle column row text [foreground [background]])` | Clipped single-row positioned text; no value |
| `(display-cell handle column row)` | Literal `(glyph foreground background)`, or `#f` offscreen |
| `(set-display-cell! handle column row glyph [foreground [background]])` | Literal CP437 byte and colors; no value |
| `(display-clear! handle)` | Clear the visible text grid; no value |
| `(display-clear-region! handle column row width height)` | Clipped rectangle of spaces; no value |
| `(display-scroll! handle lines)` | Signed visible-row scroll; no value |

Layer 3 cannot be obtained, replaced or modified through graphics, including
raw requests. Use `console-*` instead. Changed modes invalidate old handles;
same-mode selection does not. Repeated layer queries identify the same attachment,
but need not return `eq?` wrappers. An old handle remains stale after switching
away and back to the same reserved JS display. Selected alpha and contents are
retained by ordinary mode swaps.

Alpha/color setters use bounded asynchronous batches; queries, `console-flush`,
frame waits, input and datum completion deliver earlier commands and raise the
first refused batch's condition. A stale setter can therefore fail at its next
barrier. Mode selection is synchronous. All packets are validated before effects.
While a line editor (including the debugger) owns input, layers 0–2 and 4–6 are
suppressed for readability. Solid-color layer 7 remains visible; a non-solid
layer 7 is suppressed over black. A fresh opaque black backing prevents stale
program imagery from showing through, even in a standalone manager render.
Selected alpha, contents, console styles and history are unchanged. Program/raw
execution restores normal presentation. Intentionally low-contrast user colors
remain the user's choice.

ABI **23** adds syscall **31**, `graphics(request, address, length)`. Requests
0/1/2 query layer/query mode/select mode; 3/4 query/select alpha; 5/6 query/select
solid color; private 7 queries the effective focused backdrop without a handle.
Their 16-byte packet has a u32 target (slot or ID), a u32 result/mode
at offset 4, and float64 alpha or four RGBA bytes at offset 8, little-endian.
Private request 8 defers a 20-byte operation-plus-packet; 9 submits at most 3000
bytes of those mutation packets, preflighted as a whole; 10 is an empty error
barrier; 11 is an empty session-reset request used after a validated restore
without a file section. Requests 12–14 add text operations, deferred text
mutations and length-prefixed text batches (see graphics-boundary.md).
IDs are per-VM, monotonic,
never reused, and validated against manager attachment generations.

Session images refuse reachable graphics wrappers, stale or live. Successful
restoration discards program-layer reserves and invalidates IDs, without replacing
the console. The **current** color and alpha of a solid layer 7 are preserved,
not restored from the image. A non-solid layer 7 becomes solid black with alpha 1.
Refused restoration leaves all of this intact. Shutdown/reboot discard program
layers and install the normal solid-black backdrop; normal user initialization
can customize it again. Restore does not run user initialization again.
PNG file images, sprites, tiles, offscreen displays and graphics persistence are
**not** implemented by the F2/F3 milestone; F4 below adds bitmap construction,
PNG files and drawing/release. F5 adds owned sprites and retained image
dependencies as [graphics-boundary.md](graphics-boundary.md#additive-sprite-transport-f5-abi26-unchanged)
and manual12 specify. F6 adds tile maps and CPU composition; generic offscreen
display handles and graphics persistence remain separate.

Borrowed wrappers do not own or free their backing displays: ordinary mode
swaps retain manager reserves independently of Lisp reachability. There is no
public borrowed-layer release operation. F4's `release-image!` applies only to
owned bitmaps. F1's
[owned-resource lifetime design](graphics-boundary.md#settled-future-design-owned-resources-and-release)
requires explicit release plus VM teardown for later owned resources, with
separate attachment/dependency references; it does not add F4–F7 APIs.
The [common image default](graphics-boundary.md#settled-future-design-common-session-image-default)
refuses reachable opaque resources and permits ordinary data/specifications
without automatic resource reconstruction.

### Program-owned text drawing

All text procedures require an attached program text handle; solid-color,
off, stale and protected console resources are refused. Mutations are
asynchronously batched; queries drain earlier drawing and report the first
refused batch. An entire batch is preflighted before any mutation is applied.
No operation routes output through ports or takes keyboard/input ownership.

Coordinates are signed 32-bit exact integers; region dimensions are
non-negative signed 32-bit exact integers. A positioned string is single-row:
CR/LF anywhere, even beyond clipping, are rejected before drawing. Tabs use
absolute column stops and the VM's positive exact `tab-width` setting (default
8); characters above code 255 become `?`. Only visible cells are materialized,
in runs of at most 1024 cells. Text never wraps, scrolls or moves a caret.
Optional colors override the selected foreground/background, then inverse
swaps them; a transparent inverse background supplies black foreground ink.

Raw cells instead accept exact literal CP437 bytes 0–255, including control
bytes. They do not expand tabs or apply inverse. Returned colors are immutable
standard records and retain transparent RGB. Offscreen writes do nothing;
offscreen cell queries return `#f`.

Clear/region-clear and scrolling use selected colors/inverse. Clear resets
only the program layer's caret; regions preserve it. Positive scrolling moves
up and negative scrolling moves down, blanking exposed rows; a shift at least
the height clears the visible grid. These operations never touch clipped
backing cells. Dimensions follow resize, retaining a minimum internal 1×1 grid
on zero-sized pages. Console caret/style/history, input, prompts and the
managed backdrop are unaffected. Focus suppression changes presentation only.

```lisp
(require 'display)
(set-display-mode! 0 'text)
(let ((d (display-layer 0)))
  (set-display-colors! d color:yellow color:transparent)
  (display-write-at! d 2 1 "Program layer")
  (set-display-cell! d 2 2 219 color:green)
  (console-flush))
```

The example keeps the borrowed handle local, so a later session save is not
blocked by a reachable global graphics wrapper. Images do not persist the
program layer: successful restore resets it and invalidates old handles.

### Program-owned pixel drawing (F3)

Select `(set-display-mode! slot 'pixel)` and borrow `(display-layer slot)`.
The complete public signatures, defaults and examples are in
[manual 12: pixel drawing](manual/12-console-input-and-layers.md#pixel-drawing).
All these operations are handle-first, pixel-only and boot-loaded in both VMs:

| Procedure | Contract |
| --- | --- |
| `(pixel-dimensions d)` | `(width height)` in native logical pixels |
| `(pen-color d)` / `(set-pen-color! d color)` | Canonical color snapshot/select; initial opaque white |
| `(pixel d x y)` | Canonical RGBA snapshot or offscreen `#f` |
| `(set-pixel! d x y [color])` | Source-over one pixel |
| `(draw-line d x0 y0 x1 y1 [color])` | Inclusive native Bresenham |
| `(draw-rect d x0 y0 x1 y1 [color])` / `(fill-rect d x0 y0 x1 y1 [color])` | Inclusive opposite corners, either order |
| `(draw-poly d vertices [color])` / `(fill-poly d vertices [color])` | Closed outline/even-odd fill, proper list/vector of list/vector pairs |
| `(draw-ellipse d x0 y0 x1 y1 [color])` / `(fill-ellipse d x0 y0 x1 y1 [color])` | Ellipse in opposite-corner bounds |
| `(clear! d [color])` | Replace pixels, transparent RGBA zero default; never console clear |
| `(scroll-x! d amount)` / `(scroll-y! d amount)` | Signed right/down movement; exposed bytes zero |
| `(draw-circle d cx cy r [color])` / `(fill-circle d cx cy r [color])` | Midpoint circle outline/disc, radius 0–65536 (Track I, I2) |
| `(draw-arc d cx cy r start end [color])` | Clockwise arc in degrees from +x (I2) |
| `(draw-bezier d x0 y0 x1 y1 x2 y2 [x3 y3] [color])` | Quadratic or cubic Bézier curve (I2) |
| `(draw-thick-line d x0 y0 x1 y1 width [color])` | Square-ended line, width 1–65536; width 1 is `draw-line` (I2) |

Coordinates are exact signed 32-bit integers; line spans at most 65536 per axis,
polygons at most 128 vertices. Native surfaces are at most 4096 per axis and
4194304 pixels (16 MiB RGBA) each. Layout retains a minimum 1×1 buffer on zero
pages; resize preserves overlapping top-left pixels, loses cropped pixels.
Logical pixels follow rounded live CSS page geometry, never DPR/backing size or
text-cell estimates. `display-dimensions` remains text-only and cell-valued.

The host preflights payloads, then invokes **PixelDisplay**, not a second renderer:
lines skip offscreen visits; rectangle/ellipse bounds clip **before** rasterization;
polygon vertices clamp individually. Repeated outline visits blend repeatedly.
Explicit optional colors do not alter the selected pen; clear replaces rather
than blends and never uses the pen by default. Queries own copied canonical
color values, unmodified by whole-layer alpha, and drain earlier work/errors.

Mutations share F1/F2's owned, 3000-byte length-prefixed command buffer. Every
envelope is preflighted before effects. The actual worker pace plots 100 individual
points after setup in one 2800-byte post; 220 split as 2996/2996/168. Output,
environment, queries, `console-flush`, frame/input waits and completion preserve
order/error barriers; empty output does not split batches. First refusal is
consumed once; unspecified/errors preserve `_`.

The existing handle/image/console protection rules apply unchanged: stale/wrong
kinds refuse atomically, no keyboard owner is created, line/debugger presentation
hides program pixels, raw shows them, and console-screen scopes intentionally hide
them even in raw mode. Header scopes are not overlay exceptions. Successful
restore/halt/reboot discards reserves; refused restore does not. Colors/pure
vertices can be saved; reachable handles cannot, even stale. Solid backdrop 7's
restore exception remains unchanged.

The five I2 helpers are not host operations: `lib/display.lisp` rasterizes them
in Lisp, clips to `pixel-dimensions` and sends each pixel once, outlines and
curves as operation 105 (`set-pixel!`) and filled rows as one operation 106
(`draw-line`) span a row. They add no transport, so the batching above applies
unchanged; unlike the native ellipse and polygon, a shape crossing an edge keeps
its geometry and a translucent color blends once.

The finite `pixel-shapes.lisp`, `pixel-points.lisp` and `pixel-curves.lisp` demos require a **fresh
session**, unused layer 0 including reserves, local handles and only their slot's
cleanup. Headless buffer/actual-VM checks do not certify native GPU/browser/Tauri
presentation.

### Configure the console backdrop from an init file or script

The default stack has a solid-color layer **7 below console layer 3**. It is
independent of each console cell's background and of the console's selected
foreground/background for future text. The same generic layer API configures it:

```lisp
(require 'display)
(set-display-mode! 7 'solid-color)
(set-display-color! (display-layer 7) (color 24 36 56))
(set-display-alpha! (display-layer 7) 1)
;; Explicit user style choices; backdrop setters do not make these changes.
(set-console-colors! color:white color:transparent)
(console-flush)
```

These forms can go in `/home/init.lisp`, or any script. The complete example is
[`console-backdrop-init.lisp`](examples/console-backdrop-init.lisp), also seeded as
`/usr/examples/console-backdrop-init.lisp`. This recipe does not retain an opaque
handle in a global or return one as the last interactive result, so it does not
prevent image saving. Query the selected backdrop with
`(display-color (display-layer 7))`; the result is a normal color record.

Backdrop setters neither clear/recolor existing cells nor change selected console
colors, inverse state, caret or history. Transparent cells reveal the backdrop;
pre-existing opaque backgrounds still hide it. An **optional** `(console-clear!)`
after explicitly selecting a transparent background repaints those cells, but
also erases their text. No automatic clear or style change is performed.

Selecting a different layer-7 mode is allowed, but then `display-color` and
`set-display-color!` refuse it. Ordinary mode-away/mode-back swaps retain the
reserved solid display's color and alpha. Restore and reboot follow the policy
above. The home-init loader's scheduling is separate from this graphics API.

For internal default prompt-accent contrast, both evaluators provide
`(%console-backdrop-color)`. It returns a canonical opaque color record for the
**focused** base: each solid layer-7 RGB channel multiplied by its color alpha
and selected layer alpha, composited over black and rounded to a byte. Missing
or non-solid layer 7 means opaque black. It does not allocate a generic handle,
inspect console cells or change public `display-color`; selected cell background
alpha must be composed over this base by the caller. A missing graphics bridge
raises a condition rather than inventing a capability. Private operation 7
uses target 0 and returns RGBA at packet offset 8; other targets are refused.
The manager caches this immutable effective color until color/alpha changes.

The console's dedicated API and its separation from generic text layers are
specified in [console.md](console.md). Track F protects console layer 3 and uses
`display-layer`, not Lisp's existing `display`, for the layer accessor.

| Mode | Value | Display | Surface | What it draws |
| --- | ---: | --- | --- | --- |
| `off` | 0 | `Display` | none | nothing |
| `solidColor` | 1 | `SolidColorDisplay` | the page | one `fillRect`, honouring the color's alpha |
| `text` | 2 | `TextDisplay` | page-sized CP437 cell grid, 8×12 cells | glyphs from the atlas, per-cell foreground and background, cursor |
| `pixel` | 3 | `PixelDisplay` | RGBA buffer, one buffer pixel per CSS pixel | immediate-mode primitives, presented through an offscreen canvas |
| `tile` | 4 | `TileDisplay` | cells keyed by coordinate | tiles sampled from a tile set, with optional odd-row/odd-column offsets |
| `sprite` | 5 | `SpriteDisplay` | list of world-space sprites | centred, scaled, rotated, tinted images |

This table and the JavaScript methods below describe **host compositor types**,
not Lisp capabilities. Off/solid-color/text/pixel/sprite and the F2–F5 methods are
available to Lisp. The finite [program-text.lisp](examples/program-text.lisp)
example uses those methods, local borrowed handles and fresh frame waits.

- **Solid color.** `.color` is a color object; `.clear` resets it. One
  `fillRect` covers the page, and a translucent color or the layer's own `alpha`
  produces fades and modal dimming.
- **Text.** The grid is derived from the page: `floor(width / 8)` columns by
  `floor(height / 12)` rows. `print()` wraps at the right column, scrolls at the
  bottom row, handles `\n`, `\r` and `\t` (blank padding to configurable tab
  stops, clipped at the row edge), maps the remaining CP437 control bytes 0x01–0x1F to
  their glyphs and prints anything above 0xFF as `?`. `setCell`, `setCellColor`,
  `cell`, `getCellColor` and `inverse` work on individual cells. The blink phase
  is advanced by `tick()`; only a phase flip marks the layer dirty, so a blinking
  cursor costs two redraws a second rather than one per frame. `input()` reads
  one line at the cursor: printable keys insert, Backspace/Delete and the
  arrow/Home/End keys edit, Enter resolves with the line and Escape resolves
  with `null`. The line wraps at the right edge, and the page scrolls up under
  it when it needs a row below the last, as a terminal's does; it stops only
  when it fills the screen. A `mask` character hides the typed text, and
  the typed line is left on screen. Up and Down recall the lines the layer
  already accepted — a ring of `historyLimit` (64 by default), newest first —
  and the half-typed line is kept as a draft while one is recalled and put back
  when the walk returns past the newest. Accepting a line remembers it unless it
   is empty or repeats the last one; `history` reads the ring out.
  `consoleInput`, from `src/input/console.js`, is the one persistent keyboard
  owner: it tracks physical held keys and routes either to this line editor or
  to bounded raw key/resize events, never both. Line completion removes the
  editor callback, not the held-key listener; detach releases the owner.
- **Pixel.** A page-sized RGBA buffer with `setPixel`, `pixel`, `drawLine`,
  `drawRect`, `fillRect`, `drawPoly`, `fillPoly`, `drawEllipse`, `fillEllipse`,
  `drawImage`, `clear(w, h)` and `scrollX`/`scrollY`. Primitives clip to the
  buffer and blend source-over from each color's alpha channel; the buffer keeps
  its own alpha, so a translucent pixel layer shows what is behind it.
- **Tile.** A tile set image plus `tileSize` and `cellSize` (defaults to the tile
  size), `setCell`/`setCellTileIndex`, `cell`, `clear`, and scrolling. Cells are
  keyed by coordinate, so a resize keeps them; `oddRowOffset` and `oddColOffset`
   shift alternate rows and columns by fractions of a cell. `setOrigin(x,y)`
   applies a global finite CSS-pixel translation (queried as `originX`/`originY`)
   without changing stored cells; native drawing/culling and portable capture
   share that origin. Rendering culls cells
  outside the page and reports `drawn`/`culled` counts. A tile is stretched to
  its cell by default; with `overlap` on it is drawn at its own size at the cell's
  corner instead, so a tile larger than its cell spills into its neighbours, and
  the cells are then drawn row by row (top to bottom, then left to right) so a
  later cell covers an earlier one.
- **Sprite.** `Sprite` carries `image`, `x`, `y`, `scale`, `rotation` (degrees
  clockwise), `tint` (multiplied into every pixel; its alpha scales the sprite),
  and `visible`. `x`/`y` is the sprite's centre. Sprites draw in list order, or
  sorted by `y` when `sortByY` is set, and are culled using the box that contains
  the rotated sprite. `overlap()` uses the same box for collision checks.

## Coordinates and units

- **Origin: top-left.** `(0, 0)` is the top-left corner of the page; `x` grows
  right and `y` grows down, matching the canvas and `ImageData`. Text row 0 is the
  top row: printing advances downward and scrolling moves content up.
- **CSS pixels.** Every layer's coordinates are CSS pixels, not device pixels.
  The canvas backing store is scaled by the device pixel ratio once, and the
  manager sets that transform before each layer draws. A sprite at `(120, 90)`
  stays at `(120, 90)` when the page or the DPR changes.
  Built-in `(display-size)` returns the drawable page's `(width height)` in whole
  CSS pixels in both evaluators; `(console-size)` returns text-cell dimensions.
  Partial-cell margins belong to the page, not the text grid. Neither query
  uses `canvas.width`/`height` to infer CSS geometry.
- **Text cells.** Cell `(column, row)` covers
  `x = column * 8 … +8`, `y = row * 12 … +12`, at 1× in CSS pixels, so glyphs are
  never resampled by the renderer.
- **Colors.** `{ r, g, b, a }` objects with 0–255 channels, the same units as
  `ImageData`. `toCss()` is the only conversion to a CSS string, and it divides
  alpha by 255 there and nowhere else. Color objects are immutable and the
  common palette is frozen.
- **Layer alpha.** Every display has an `alpha` from 0 to 1 that scales the whole
  layer without touching its contents. Values outside the range throw
  `RangeError`; non-numbers and `NaN` throw `TypeError`. The value survives a
  resize and is not the same thing as a color's own alpha channel.

## The page

The canvas is fixed to the viewport, `body` margin and overflow are reset, and
`image-rendering: pixelated` keeps scaling nearest-neighbour. A `page` descriptor
carries `{ width, height, dpr }` in CSS pixels:

- Width and height come from `visualViewport` when it exists (so an on-screen
  keyboard or a collapsing mobile toolbar is reflected) and from
  `innerWidth`/`innerHeight` otherwise.
- `dpr` is the device pixel ratio rounded to two decimals, clamped to at least 1
  and to `maxDpr` (default 2). Sub-pixel changes that round to the same value are
  ignored.
- `canvas.width`/`height` are `page.width`/`height` times the DPR.

A change can come from the window `resize`, `orientationchange`, the
`visualViewport` `resize` and `scroll` events, or the canvas `ResizeObserver`.
All of them only invalidate the page; the loop polls at most once per frame, so
one burst of events produces at most one layout pass. `page.onResize()` runs on a
real size or DPR change; `page.onInvalidate()` wakes a sleeping loop.

A zero-sized page is a real size. A hidden tab or minimised window reports 0×0,
the backing store becomes 0×0, and the loop clears its dirty flags and paints
nothing rather than drawing a 1×1 canvas nobody can see. The next non-zero size
lays every layer out again and repaints.

The VM receives the live page descriptor through `createConsole`/`Machine`/
`Host`. Headless text hosts may instead provide the actual last `layout(page)`
size; an unlaid-out recorder has no page and refuses `display-size`, rather than
guessing from an 80×25 default grid. The query reads committed measurements and
never polls the DOM or causes layout. Fractional injected measurements round
to whole CSS pixels. Zero dimensions are returned as zero even though the text
layer retains a minimum internal 1×1 grid.

## Resizing

Every size change runs one `layout(page)` pass over every display in every slot's
reserve, so no layer is left at the old geometry. Each type responds in its own
way:

- **Text** recomputes its columns and rows. Its backing buffer only grows, so a
  narrower or shorter page clips the visible grid without losing cells, and
  growing the page reveals them again. Nothing is re-wrapped.
  It also remembers CSS dimensions before an unchanged-grid early return.
  Raw resize events notify CSS-only changes too: their size remains in cells;
  a program uses `display-size` for the new pixel dimensions. DPR-only changes
  do not change CSS coordinates or produce these input events.
- **Pixel** resizes its buffer to the page and keeps the overlapping top-left
  corner.
- **Tile** keeps its cells and recomputes the visible columns and rows.
- **Sprite** keeps its world coordinates; only the page bounds used for culling
  change.
- **Solid color** simply fills the new page.

Layer alpha survives a layout. A browser-zoom or monitor-DPR change is a single
re-layout: the CSS viewport either changes or it does not, and the DPR is compared
after rounding.

## Compositing

`manager.render()` walks the stack from layer 7 down to layer 0, so layer 0 is
painted last and appears in front. Before each visible layer draws, the manager
sets the page transform, that layer's `alpha`, `source-over` compositing and
nearest-neighbour smoothing; after the last layer it resets them. A layer that
leaks context state therefore cannot affect the layer above it, and the context is
left clean for whatever draws next. Layers that are `off`, or whose `alpha` is
zero, are skipped entirely.

The display loop clears the canvas to black, then composites the stack, and times
the paint. A frame longer than `frameBudget` (default 16 ms) increments
`overBudgetFrames` and logs a warning at most once a second;
`lastFrameMs` reports the most recent paint. `maxDpr` caps the backing store at 2
by default (`createPage`/`createDisplaySystem` accept an override).

## The loop

One `requestAnimationFrame` loop draws only when something is dirty. With nothing
dirty or animating it holds no frame and no timer at all. A layer change wakes it
through the manager; the page's invalidation wakes it on a resize; and a
self-animating layer — the blinking cursor — gets one timer for its next change
instead of a frame per tick. `start()`, `stop()` and `dispose()` control the
loop; `asleep` reports whether it is running with no callbacks pending.

## Deliberate differences from Mini Micro

- **Every display resizes to the page.** Mini Micro composites fixed surfaces (a
  68×26 text layer, a 960×640 pixel buffer) and scales them to fit the window. In
  wdos every display owns a surface sized to the page and re-lays itself out when
  the page changes size. Nothing is letterboxed and no layer keeps a stale page
  size.
- **Top-left origin.** Mini Micro's origin is bottom-left. wdos uses the canvas
  and `ImageData` convention everywhere, with no flips at the API boundary.
- **Color objects, not hex strings.** Mini Micro's API takes `"#RRGGBBAA"`
  strings; wdos takes `{ r, g, b, a }` objects and never parses hex internally.
- **Attribute bit 7 is a bright background, never blink.** For the DOS core's
  attribute bytes, the high bit selects the high-intensity background color.
  Blinking is hostile on a modern display and poor for accessibility; revisit
  only if a program genuinely depends on it as a signal.
- **A shrink clips, it does not reflow.** Text keeps its backing buffer and simply
  shows fewer columns and rows. Nothing is re-wrapped, so a program's own layout
  survives a transient resize.

## Files

| Path | Purpose |
| --- | --- |
| `src/display/display.js` | `Display` base class, mode constants |
| `src/display/manager.js` | Eight slots, mode swapping, layout, compositing |
| `src/display/page.js` | Canvas sizing, DPR, resize sources |
| `src/display/color.js` | Color objects, palette, `toCss` |
| `src/display/solid-color.js` | Solid-color layer |
| `src/display/text.js` | CP437 text grid, printing, cursor |
| `src/display/pixel.js` | RGBA buffer and drawing primitives |
| `src/display/tile.js` | Tile map with offsets, overlap and culling |
| `src/display/sprite.js` | Sprite and sprite layer |
| `src/display/font-atlas.js` | Atlas loading and descriptor validation |
| `src/display/index.js` | `createDisplaySystem` and the defaults |
| `tools/paces.mjs` | Color, page, manager, text and loop checks |
| `tools/paces-fixtures.mjs` | Shared recording stubs, slot accessors and report |
| `tools/paces-layers.mjs` | Pixel, sprite and tile layer checks |
| `tools/paces-compositing.mjs` | Draw order, layer alpha, DPR cap, frame budget |
| `tools/paces-reactivity.mjs` | Resize, zoom, zero-size, viewport checks |
| `tools/paces-input.mjs` | Line editor checks |
| `tools/paces-glyphs.mjs` | 256-glyph sheet stress case |
| `tools/paces-tiles.mjs` | Tile overlap and its draw order |
| `tools/paces-run.mjs` | `npm run paces` and its `--browser` mode |
| `tools/paces-browser.mjs` | Serves the visible pacing page |
| `tools/paces-browser/` | The visible page and its scenarios |
| `tools/glyph-sheet.mjs` | OEM sheet PNG decoder, shared by the generator and the glyph paces |
| `tools/make-font-atlas.mjs` | OEM sheet → atlas descriptor and PNG |
| `public/demo.html`, `public/demo.js` | All six modes on the published page |

## Owned bitmap images and PNG files from Lisp (F4)

The complete signatures are in
[manual12](manual/12-console-input-and-layers.md#bitmap-images). `rgba->image`
(Track I, I5) builds an image from a bytevector of straight RGBA bytes through a
staged upload, operations 209–212 in
[graphics-boundary.md](graphics-boundary.md#computed-pixels-rgba-image-track-i-i5). `make-image`,
`image?`, `image-width`, `image-height`, `image-pixel`, `image-region`,
`draw-image`, `load-image`, `save-image` and `release-image!` use immutable CPU backing owned by one Host.
Bitmap rectangles are origin/positive-size, distinct from F3 shape corners.
Region copies preserve straight RGBA and transparently pad outside the source;
draw uses the existing native nearest-neighbor source-over implementation.
F5 adds retained native sprite attachments; there is still no GPU authority.

The session requests 64 images by default. Set the `bitmap-limit` symbol in
`*env*` to request 1–256; `(bitmap-limit)` reports the count capped by the
immutable Host maximum (default 256). `src/os/bitmap.js` independently limits
backing to 32 MiB per Host and each image to 4096 per axis and 4194304 pixels.
See [bitmap transport](graphics-boundary.md) and [Chapter 12](manual/12-console-input-and-layers.md).
Bitmap IDs occupy the upper u32 half, increase across
Host instances, never reuse/wrap and remain invalid after reset. Bitmap and
borrowed-layer registries are separate and operations check their kinds. Explicit release is
an ordered synchronous barrier; teardown frees all entries without finalizers.
Live and stale canonical wrappers refuse both session-image serialization and
incoming reconstruction. Refused restore keeps resources.

Graphics12 carries small synchronous bitmap operations200–205;206 is the only
new deferred mutation, a44-byte draw command accepted by graphics13/14. Existing
text0–20/pixel100–114, ABI26 and3000-byte envelopes remain unchanged. Replies
contain only IDs/dimensions/colors, never bitmap backing, so pending reference
replay uses the unchanged reply journal rather than repeating allocations.
Bitmap-only operations work on headless Hosts without a renderer.

Graphics12 operations207/208 add PNG load/save: u32 target/op/zero reply, then
at most1000 UTF-8 bytes of absolute VM path. `Host._join` starts one bounded
private restricted-VFS transaction and delivers only the accepted ID/count into
retry memory. Failed/cancelled IDs are never published/reused. No encoded planes
enter the VM journal; pending replay preserves the source/request snapshot.
Private64KiB provider I/O closes on success/error/cancellation, including late
opens; accepted restore/halt cancel provisional resources, refused restore does
not. Source save snapshots remain independent of release/changes during pending
encoding. Encoding/complete validation precedes output open/truncate; subsequent
provider failures may leave a prefix and are not atomic replacement.

`src/os/png.js` implements bounded PNG8 noninterlaced gray/RGB/indexed/gray-alpha/
RGBA with transparency, strict signature/chunk/CRC/DEFLATE/Adler preflight and a
deterministic RGBA8/filter0/stored-DEFLATE encoder. Limits:8MiB encoded,256 chunks,
4096 DEFLATE blocks,4096/axis and1048576 pixels per file. One PNG transaction per
Host, conservative64MiB staging separate from32MiB image backing. Native
createImageBitmap/readback is injected after portable preflight and closed/reset
on all exits; Node injection and independent glyph-reader fixture comparisons
are tested without browser imports of tools or node:zlib. Native alpha/color-space/
hidden-RGB readback differences are documented, not claimed bit-exact.

Finite `bitmap-png.lisp`/`bitmap-png-draw.lisp` load quietly and operate only on
fresh/tmp output (plus unused layer0 for drawing). The tiny86-byte PNG fixture is
reproducible with `node tools/images-fixtures.mjs`. Actual reference/compiled
VM, worker/Host, headless CLI and readonly standalone application checks cover
load/crop/draw/save, large-file replay, malformed input, pre-encode preservation
and lifecycle. Browser/Tauri physical rendering/native decode remains unverified.

## Checking it

`npm run paces` runs every headless pacing module and exits non-zero on any
failure; it needs no browser and no dependencies. `npm run atlas -- --check`
regenerates the atlas in memory and fails if the committed descriptor no longer
matches the vendored sheet. `npm run site` assembles `dist/` for a local static
server, and CI runs all three before publishing to Pages. `npm run paces -- --browser`
serves `tools/paces-browser/` instead and opens it: the checks there need a real
canvas and keyboard, covering the atlas fetch, per-mode raster output, device-pixel
alignment, distinct glyph rasters with their box-drawing joins and blocks tiling
seamlessly, and real key events. Ctrl+C stops the server, and `--port <n>` pins its
port.
