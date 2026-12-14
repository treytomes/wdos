# The display system

wdos does not emulate a video card. There is no VRAM, no register interface and no
mode set: `src/display/` is a host-side compositor that presents page-sized
surfaces through one canvas. This document describes that layer — the model, the
conventions, and the deliberate differences from
[Mini Micro](https://miniscript.org/wiki/Display), whose eight-layer display it
follows in spirit.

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

| Mode | Value | Display | Surface | What it draws |
| --- | ---: | --- | --- | --- |
| `off` | 0 | `Display` | none | nothing |
| `solidColor` | 1 | `SolidColorDisplay` | the page | one `fillRect`, honouring the color's alpha |
| `text` | 2 | `TextDisplay` | page-sized CP437 cell grid, 8×12 cells | glyphs from the atlas, per-cell foreground and background, cursor |
| `pixel` | 3 | `PixelDisplay` | RGBA buffer, one buffer pixel per CSS pixel | immediate-mode primitives, presented through an offscreen canvas |
| `tile` | 4 | `TileDisplay` | cells keyed by coordinate | tiles sampled from a tile set, with optional odd-row/odd-column offsets |
| `sprite` | 5 | `SpriteDisplay` | list of world-space sprites | centred, scaled, rotated, tinted images |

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
- **Pixel.** A page-sized RGBA buffer with `setPixel`, `pixel`, `drawLine`,
  `drawRect`, `fillRect`, `drawPoly`, `fillPoly`, `drawEllipse`, `fillEllipse`,
  `drawImage`, `clear(w, h)` and `scrollX`/`scrollY`. Primitives clip to the
  buffer and blend source-over from each color's alpha channel; the buffer keeps
  its own alpha, so a translucent pixel layer shows what is behind it.
- **Tile.** A tile set image plus `tileSize` and `cellSize` (defaults to the tile
  size), `setCell`/`setCellTileIndex`, `cell`, `clear`, and scrolling. Cells are
  keyed by coordinate, so a resize keeps them; `oddRowOffset` and `oddColOffset`
  shift alternate rows and columns by fractions of a cell. Rendering culls cells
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

## Resizing

Every size change runs one `layout(page)` pass over every display in every slot's
reserve, so no layer is left at the old geometry. Each type responds in its own
way:

- **Text** recomputes its columns and rows. Its backing buffer only grows, so a
  narrower or shorter page clips the visible grid without losing cells, and
  growing the page reveals them again. Nothing is re-wrapped.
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
