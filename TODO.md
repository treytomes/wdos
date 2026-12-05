# TODO — Mini Micro-style display system

Rebuild the *spirit* of [Mini Micro's](https://miniscript.org/wiki/Display) 8-layer
display system in JavaScript, as the presentation layer for wdos. The emulated
video memory (text cells + attribute bytes, pixel buffers) belongs to the core;
this layer only decides how those surfaces are composited onto the page.

## Goals and constraints

- **Eight layers**, numbered 0 (frontmost) to 7 (backmost), composited over black.
- **Six modes per layer**: `off`, `solidColor`, `text`, `pixel`, `tile`, `sprite`.
- **Reactive**: the canvas *is* the page — full viewport, no scrolling, no other
  page content. Every display follows the page size, the device pixel ratio and
  browser zoom, and never draws stale geometry after a resize.
- **Text is 8x12 OEM code page 437**, all 256 glyphs, rendered from bitmap data.
- **Host-side compositing only**: no emulated hardware semantics leak into this code.

## Deliberate deviations from Mini Micro

- **Every display resizes to the page.** Mini Micro composites fixed surfaces (a
  68x26 text layer, a 960x640 pixel buffer) and scales them to fit the window. In
  wdos every display owns a surface sized to the page and re-lays itself out when the
  page changes size: the text grid gains and loses columns and rows, the pixel buffer
  grows and shrinks with the viewport, tile layers recompute their visible grid.
  Nothing is letterboxed and no layer keeps a stale page size.
- **Colour objects, not hex strings.** Mini Micro's API takes `"#RRGGBBAA"` strings.
  wdos takes plain JavaScript colour objects everywhere and never parses hex
  internally.

## Colour contract

- [ ] `src/display/color.js`: colour shape `{ r, g, b, a }` — channels 0–255, alpha
      0–1 — plus `rgb()`, `rgba()`, `withAlpha()`, `equals()`, `lerp()`.
- [ ] Immutable objects, with the common palette shared and frozen (black, white,
      `color.clear`, the 16 CGA/DOS colours).
- [ ] Colour objects only at API boundaries; convert to a canvas-compatible string
      once, inside the draw call, and nowhere else.
- [ ] Value-based `equals()` for dirty checks, so a layer redraws only when a colour
      actually changed.

## Open decisions

- [ ] Coordinate origin. Mini Micro is bottom-left; canvas is top-left. Pick one,
      document it, and convert once at the API boundary.
- [ ] Text attribute semantics: blink bit (CP437 attribute bit 7) as blink or as
      bright background. Pick one and document it.
- [ ] Text buffer behaviour when the page shrinks: clip to the new column count, or
      re-wrap the buffer into the narrower grid. Pick one and document it.

## 0. Foundations

- [ ] `src/display/` module layout: `manager.js`, `display.js`, `types/*.js`,
      `font.js`, `layout.js`.
- [ ] Full-page canvas: `<canvas id="screen">` fixed to the viewport, `body`
      margin/overflow reset, `touch-action: none`, no scrollbars.
- [ ] DPR-aware backing store: `canvas.width = cssWidth * dpr`, context scaled once;
      ignore sub-pixel DPR changes that round to the same integer.
- [ ] ResizeObserver on the canvas plus `visualViewport` listener; coalesce into one
      resize transaction per animation frame (no layout thrash, no resize storms).
- [ ] Single `requestAnimationFrame` render loop with per-layer dirty flags; layers
      that did not change are not re-composited.
- [ ] `image-rendering: pixelated` and nearest-neighbour scaling everywhere.
- [ ] Shared `page` descriptor (`{ width, height, dpr }`) plus a `layout(page)` hook
      that every display implements: text recomputes its columns and rows, pixel
      resizes its buffer, tile recomputes its visible grid, sprite keeps world
      coordinates.
- [ ] Resize behaviour: one `layout` pass reaches every display per size change;
      buffers keep their contents; each layer is marked dirty once; no flicker and no
      cleared text after a resize.

## 1. Display base class and manager

- [ ] `Display` base class: `mode` (intercepted assignment), `install(index)`,
      `index`, bounds.
- [ ] `DisplayManager`: eight slots, front-to-back ordering, black behind sheet 7.
- [ ] Pre-build one display of each type per slot (5 x 8 = 40), and swap on `mode`
      assignment — the object you held before the change detaches.
- [ ] Off-screen displays: constructing a display without installing it must work,
      then `.install(n)` adopts it into the reserve for that slot and type.
- [ ] `displayMode` constants matching Mini Micro's names.
- [ ] `clear()` / `reset()` restores the default stack (0–2 off, 3 text, 4 sprite,
      5 pixel, 6 off, 7 solid colour).
- [ ] Global `text` and `gfx` accessors resolving to the current text/pixel layer.

## 2. SolidColorDisplay

- [ ] `.color` (colour object) fill with alpha for fades and modal dimming, `.clear`.
- [ ] Render as a single `fillRect` per frame; cheap enough to ignore cost tracking.

## 3. TextDisplay

- [ ] Cell grid derived from the page size (`cols = floor(pageWidth / 8)`,
      `rows = floor(pageHeight / 12)`); re-layout on resize without losing buffer
      contents, clipping or re-wrapping per the open decision above.
- [ ] Font asset: 8x12 CP437 glyph data, loaded once, expanded to a 16x16 atlas
      (128x192 px) with 1-bit glyphs and a transparent background.
- [ ] Renderer: blit glyphs into an offscreen per-layer canvas at 1x, then one
      scaled `drawImage` per frame; per-cell foreground and background, including
      transparent backgrounds.
- [ ] `print()` with wrapping, scrolling, `\n`, and the CP437 control characters the
      original maps to glyphs (0x01–0x1F).
- [ ] `setCell`, `setCellColor`, `cell`, `getCellColor`, `inverse` mode.
- [ ] Cursor: position, optional blink (timer driven by the render loop, not
      `setInterval`), and a `cursorVisible` flag.
- [ ] `input()` line editor — can follow in a later pass; `print` first.
- [ ] Stress case: print all 256 glyphs and verify every cell is distinct and aligned.

## 4. PixelDisplay

- [ ] Backing buffer sized to the page on every layout pass (deviation: no fixed
      960x640 surface); `clear(w, h)` may still resize explicitly.
- [ ] `clear`, `pixel`, `setPixel`, `drawLine`, `drawRect`, `fillRect`, `drawPoly`,
      `fillPoly`, `drawEllipse`, `fillEllipse`, `drawImage`.
- [ ] `scrollX` / `scrollY` using buffer copies, not per-pixel loops.
- [ ] Present via `putImageData` into an offscreen canvas, then nearest-neighbour
      scale to the layer rect.
- [ ] Alpha blending from the colour object's `a` channel (0–1), same source-over
      maths Mini Micro gets from its RGBA colours, without parsing hex.

## 5. SpriteDisplay

- [ ] `Sprite`: `image`, `x`, `y`, `scale`, `rotation`, `tint` (colour object),
      `visible`.
- [ ] `sprites` array with push/remove; draw in array order, optional y-sort.
- [ ] Transform draw path (`save`/`translate`/`rotate`/`scale`/`drawImage`/`restore`).
- [ ] `overlap(other)` AABB helper for collision checks.
- [ ] Culling: skip sprites outside the layer bounds.

## 6. TileDisplay

- [ ] Tile set image, tile size, cell size, `cell`/`setCell`, `setCellTileIndex`.
- [ ] Scrolling (`scrollX`/`scrollY`), optional overlap between tiles.
- [ ] `oddRowOffset` / `oddColOffset` for hex-style layouts.
- [ ] Renderer that draws only visible cells (viewport culling).

## 7. Compositing

- [ ] Strict back-to-front draw order; layer 0 last.
- [ ] Per-layer global alpha, so a whole layer can fade without touching its contents.
- [ ] Colour objects end to end: no layer stores or compares colour strings.
- [ ] No state leakage between layers: every layer draw sets its own transform,
      alpha, smoothing and composite mode and leaves them clean.
- [ ] Frame budget guard: warn (console) when a frame exceeds ~16 ms, and cap DPR at
      2 unless explicitly overridden.

## 8. Reactivity checklist

- [ ] Every display's surface matches the page after each size change: text columns,
      pixel buffer, tile grid and layer bounds all agree with `page`.
- [ ] Resize while a text layer is scrolling: no duplicated or dropped lines.
- [ ] Resize while sprites are moving: same world coordinates, new pixel scale.
- [ ] Browser zoom and monitor DPR change: exactly one re-layout, crisp glyphs.
- [ ] Zero-height/width (hidden tab, minimised window): skip rendering, no divide-by-zero.
- [ ] Mobile orientation flip and on-screen keyboard resize (`visualViewport`).

## 9. Pacing script

- [ ] `npm run paces` — a script that runs the display system through its paces and
      reports pass/fail per check, exiting non-zero on failure. Checks:
  - [ ] all six modes on all eight layers, switching mode in place and re-fetching
        the display reference each time;
  - [ ] `print` of the full 256-glyph CP437 page, wrap at the right column, scroll
        at the bottom row;
  - [ ] pixel primitives at the buffer edges, alpha overlay over text;
  - [ ] sprites moving and rotating across a text layer, tile grid scrolling;
  - [ ] programmatic resizes (shrink, grow, odd sizes, DPR change) with content
        assertions before and after;
  - [ ] stale reference detection: a detached display is inert, not silently drawn;
  - [ ] page-size tracking: after each programmatic resize, every layer's surface and
        text grid match the new page size, with no layer left at the old size;
  - [ ] colour objects round-trip: `equals()` distinguishes close colours, alpha 0
        renders fully transparent, and no hex string can reach a draw call;
  - [ ] frame timing summary for 60 frames with all layers populated.
- [ ] `npm run paces -- --browser` opens the same checks in a visible page for eyeballing.

## 10. Documentation and housekeeping

- [ ] Document the layer model, mode table, coordinate system, and the deliberate
      differences from Mini Micro.
- [ ] README: add a short display-architecture section.
- [ ] Font attribution and licence note (see below) in `README.md` and `LICENSES/`.
- [ ] Keep generated assets reproducible: font generation script lives in `tools/`,
      output committed, no hand-edited binaries.

## Font sourcing (8x12 CP437)

Candidates found; the licence question needs a decision before anything is vendored.

| Source | What it gives | Notes |
| --- | --- | --- |
| [unix4lyfe CP437 fonts](https://unix4lyfe.org/cp437/) | `cp437-8x12.bdf` and `8x12.raw`, 256 verified glyphs, 8x12 cells | Exact size and charset, but **no stated licence** (files dated 2003); do not vendor as-is in a public repo |
| [BigBlue Terminal](https://github.com/ryanoasis/nerd-fonts/tree/master/patched-fonts/BigBlueTerminal) | Native 8x12 CP437, `BLUETERM.F12` raw bitmap data + FON/TTF | **CC BY-SA 4.0** — usable with attribution; share-alike applies to the font asset |
| [PC Face](https://github.com/susam/pcface) | Per-glyph bitmap arrays in JS for CP437 | Clean to consume, but native sizes are 8x8 / 8x14 / 8x16, not 8x12 |
| [Oldschool PC Font Pack](https://int10h.org/oldschool-pc-fonts/) | 200+ classic CP437 faces, CC BY-SA 4.0 | No 8x12 face; useful later if we offer other cell sizes |

- [ ] Choose the source: generate our 8x12 atlas from BigBlue Terminal's `F12` data
      (attribution + share-alike), or draw an original 8x12 set.
- [ ] Write `tools/make-font-atlas.mjs`: raw bitmap -> RGBA atlas PNG + a small JSON
      descriptor (glyph size, atlas grid, per-glyph advance), reproducible from source.
- [ ] Verify all 256 glyphs render, including box-drawing joins (0xB3, 0xBA, 0xC4,
      0xCD) and the blocks (0xB0–0xDF), which must tile seamlessly.

## Out of scope for now

Sound, keyboard/mouse/gamepad input beyond text input, disk images, and the emulator
core itself. This milestone is the display layer and its pacing script only.
