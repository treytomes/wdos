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

- [x] `src/display/color.js`: colour shape `{ r, g, b, a }` with every channel
      0–255 — the same units as `ImageData` and `Uint8ClampedArray`, so pixel work
      needs no conversion — plus `rgb()`, `rgba()`, `withAlpha()`, `equals()`,
      `lerp()`.
- [x] Immutable objects, with the common palette shared and frozen (black, white,
      `color.clear`, the 16 CGA/DOS colours).
- [x] Colour objects only at API boundaries; convert to a CSS string once, inside the
      draw call, dividing alpha by 255 there and nowhere else.
- [x] Value-based `equals()` for dirty checks, so a layer redraws only when a colour
      actually changed.

## Settled decisions

- **Coordinate origin: top-left.** `(0, 0)` is the top-left corner of the page, `x`
  grows right and `y` grows down, matching the canvas and `ImageData`. Text row 0 is
  the top row, so the cell buffer's layout order matches what the user sees; printing
  advances downward and scrolling moves content up. One convention for every layer,
  with no flips at the API boundary. (Deviation: Mini Micro's origin is bottom-left.)
- **Attribute bit 7: bright background, no blink.** The high bit of a CP437 attribute
  byte selects the high-intensity background colour and never blinks. Blinking is
  hostile on a modern display and poor for accessibility; revisit only if a program
  genuinely depends on blink as a signal. (Deviation: DOS text mode blinks by default.)
- **Page shrink: clip, keep the buffer.** Text keeps its full backing buffer when the
  page narrows; the visible grid shows fewer columns and rows, and growing the page
  again reveals what was hidden. Nothing is re-wrapped, so a program's own layout
  survives a transient resize.

## 0. Foundations

- [x] `src/display/` module layout: `manager.js`, `display.js`, `color.js`,
      `page.js`, `solid-color.js`, `text.js`, `font-atlas.js`, `index.js`; the remaining
      display types get their own modules.
- [x] Full-page canvas: `<canvas id="screen">` fixed to the viewport, `body`
      margin/overflow reset, `touch-action: none`, no scrollbars.
- [x] DPR-aware backing store: `canvas.width = cssWidth * dpr`, context scaled once;
      sub-pixel DPR changes that round to the same value are ignored.
- [x] ResizeObserver on the canvas plus `visualViewport` listeners; the loop coalesces
      every wake-up into one size check per animation frame.
- [x] Single `requestAnimationFrame` render loop with per-layer dirty flags; layers
      that did not change are not re-composited.
- [x] The loop sleeps: with nothing dirty or animating it holds no pending frame or
      timer at all. A layer change wakes it, the page's own invalidation (window,
      `visualViewport` and the canvas `ResizeObserver`) wakes it on a resize, and an
      animation (the blinking cursor) schedules one timer for the next change instead
      of polling every frame.
- [x] `image-rendering: pixelated` and nearest-neighbour scaling everywhere.
- [x] Shared `page` descriptor (`{ width, height, dpr }`) plus a `layout(page)` hook
      that every display implements: text recomputes its columns and rows, pixel
      resizes its buffer, tile recomputes its visible grid, sprite keeps world
      coordinates.
- [x] Resize behaviour: one `layout` pass reaches every display per size change and
      each layer is marked dirty once. Flicker and text survival are text-layer
      concerns and are checked with that layer.

## 1. Display base class and manager

- [x] `Display` base class: `mode` (intercepted assignment), `install(index)`,
      `index`, bounds.
- [x] `DisplayManager`: eight slots, front-to-back ordering, black behind layer 7.
- [x] One display of each registered type per slot, swapped on `mode` assignment —
      the object you held before the change detaches.
- [x] Off-screen displays: constructing one without installing it works, and
      `.install(n)` adopts it into the slot and its type's reserve.
- [x] `displayMode` constants matching Mini Micro's names.
- [x] `reset()` restores a stack. Interim default: layer 3 (text, when a font atlas is
      supplied) over layer 7 (solid colour); the sprite, pixel and tile layers follow.
- [x] Global `text` and `gfx` accessors resolving to the frontmost text/pixel layer.

## 2. SolidColorDisplay

- [x] `.color` (colour object) fill with alpha for fades and modal dimming, `.clear`.
- [x] Render as a single `fillRect` per frame; cheap enough to ignore cost tracking.

## 3. TextDisplay

- [x] Cell grid derived from the page size (`cols = floor(pageWidth / 8)`,
      `rows = floor(pageHeight / 12)`); re-layout on resize without losing buffer
      contents — the grid clips, and retained cells reappear when the page grows.
- [x] Font asset: 8x12 CP437 glyph data, loaded once (`font-atlas.js`), expanded to a
      16x16 atlas (128x192 px) with 1-bit glyphs and a transparent background.
- [x] Renderer: one `drawImage` per non-blank cell, at 1x in CSS pixels — the atlas
      cells are already 8x12, so no offscreen blit or scaling is needed. Per-cell
      foregrounds draw from a tinted atlas copy, cached per colour object; backgrounds
      are one `fillRect` each.
- [x] `print()` with wrapping, scrolling, `\n`, `\r`, and the CP437 control characters
      the original maps to glyphs (0x01–0x1F); anything above 0xFF prints as `?`.
- [x] `setCell`, `setCellColor`, `cell`, `getCellColor`, `inverse` mode.
- [x] Cursor: `column`/`row`, `cursorVisible`, optional blink driven by the render
      loop (`wantsFrame`), and an underline drawn in the cell's foreground colour.
      The blink phase is advanced by `tick()`; only a phase flip marks the layer
      dirty, so a blinking cursor costs two redraws a second, not one per frame.
- [x] `input()` line editor: a promise that echoes a prompt and the typed line
      at the cursor, edits with Backspace/Delete/Left/Right/Home/End, wraps at the
      right edge, masks passwords, resolves on Enter and null on Escape, and ends
      when the layer is resized or detached.
- [x] Stress case: print all 256 glyphs and verify every cell is distinct and aligned —
      `tools/paces-glyphs.mjs` writes each code point into its own cell of a 16x16
      page and checks the cell contents, every glyph's 8x12 draw rectangle, and the
      font's 254 distinct bitmaps (NUL, space and NBSP share the one blank).

## 4. PixelDisplay

- [x] Backing buffer sized to the page on every layout pass (deviation: no fixed
      960x640 surface); `clear(w, h)` may still resize explicitly. One buffer pixel
      is one CSS pixel, and a resize keeps the overlapping top-left corner.
- [x] `clear`, `pixel`, `setPixel`, `drawLine`, `drawRect`, `fillRect`, `drawPoly`,
      `fillPoly`, `drawEllipse`, `fillEllipse`, `drawImage`; primitives clip to the
      buffer and take reversed corners where that makes sense.
- [x] `scrollX` / `scrollY` using buffer copies, not per-pixel loops.
- [x] Present via `putImageData` into an offscreen canvas, then nearest-neighbour
      scale to the layer rect.
- [x] Alpha blending from the colour object's `a` channel (0–255), same source-over
      maths Mini Micro gets from its RGBA colours, without parsing hex.

## 5. SpriteDisplay

- [x] `Sprite`: `image`, `x`, `y`, `scale`, `rotation`, `tint` (colour object),
      `visible`. `x`/`y` is the sprite's centre, rotation is in degrees and tint
      multiplies every pixel (its alpha scales the sprite's alpha).
- [x] `sprites` array with push/remove; draw in array order, optional y-sort.
- [x] Transform draw path (`save`/`translate`/`rotate`/`scale`/`drawImage`/`restore`).
- [x] `overlap(other)` AABB helper for collision checks, using the box that contains
      the rotated sprite.
- [x] Culling: skip sprites outside the layer bounds.

## 6. TileDisplay

- [x] Tile set image, tile size, cell size, `cell`/`setCell`, `setCellTileIndex`.
      Cells are keyed by coordinate, so a resize keeps them; cells past the new page
      are simply not drawn.
- [x] Scrolling (`scrollX`/`scrollY`): cells move and vacated cells are cleared.
- [x] Optional overlap between tiles: `overlap` draws each tile at its own size
      at the cell's corner instead of stretching it into the cell, so a tile larger
      than its cell spills into its neighbours; overlapping cells then draw row by
      row (top to bottom, then left to right) so the cover is predictable.
- [x] `oddRowOffset` / `oddColOffset` for hex-style layouts, as fractions of a cell.
- [x] Renderer that draws only visible cells (viewport culling), with `drawn` and
      `culled` counters.

## 7. Compositing

- [x] Strict back-to-front draw order; layer 0 last.
- [x] Per-layer global alpha, so a whole layer can fade without touching its contents.
- [x] Colour objects end to end: no layer stores or compares colour strings.
- [x] No state leakage between layers: every layer draw sets its own transform,
      alpha, smoothing and composite mode and leaves them clean.
- [x] Frame budget guard: warn (console) when a frame exceeds ~16 ms, and cap DPR at
      2 unless explicitly overridden.

## 8. Reactivity checklist

- [x] Every display's surface matches the page after each size change: text columns,
      pixel buffer, tile grid and layer bounds all agree with `page`.
- [x] Resize while a text layer is scrolling: no duplicated or dropped lines.
- [x] Resize while sprites are moving: same world coordinates, new pixel scale.
- [x] Browser zoom and monitor DPR change: exactly one re-layout, crisp glyphs.
- [x] Zero-height/width (hidden tab, minimised window): skip rendering, no divide-by-zero.
- [x] Mobile orientation flip and on-screen keyboard resize (`visualViewport`).

## 9. Pacing script

- [x] `npm run paces` (`tools/paces-run.mjs`) — `tools/paces.mjs` runs the display
      system through its paces,
      `tools/paces-compositing.mjs` adds the compositing checks,
      `tools/paces-reactivity.mjs` adds the §8 resize checks,
      `tools/paces-input.mjs` adds the line-editor checks,
      `tools/paces-glyphs.mjs` adds the 256-glyph sheet stress case and
      `tools/paces-tiles.mjs` adds the tile overlap checks; each reports pass/fail
      per check and the command exits non-zero on failure. Checks:
  - [x] every implemented mode on all eight layers, switching mode in place and
        re-fetching the display reference each time;
  - [x] `print` of the full 256-glyph CP437 page, wrap at the right column, scroll
        at the bottom row;
  - [x] pixel primitives at the buffer edges, alpha blending in the buffer, and a
        translucent pixel layer composited over the text layer;
  - [x] sprites moving, scaling, rotating and tinted across a text layer;
  - [x] a tile grid scrolling under a text layer, and overlapping tiles drawn at
        their own size in row-major order;
  - [x] programmatic resizes (shrink, grow, odd sizes, DPR change) with content
        assertions before and after;
  - [x] stale reference detection: a detached display is inert, not silently drawn;
  - [x] page-size tracking: after each programmatic resize, every layer's surface and
        text grid match the new page size, with no layer left at the old size;
  - [x] colour objects round-trip: `equals()` distinguishes close colours, alpha 0
        renders fully transparent, and no hex string can reach a draw call;
  - [x] compositing: strict layer order with layer 0 last, per-layer alpha, a
        fully transparent layer skipped, alpha validation and persistence across a
        resize, and a leaked context state that cannot reach the layer above;
  - [x] frame timing summary for 60 frames with all layers populated, plus the
        frame-budget warning and the DPR cap;
  - [x] reactivity: every layer surface agrees with the page across resizes, a
        scrolling text buffer keeps its lines, sprites keep world coordinates,
        zoom and DPR changes re-layout once with crisp glyphs, a zero-sized page
        paints nothing and orientation/keyboard resizes follow `visualViewport`;
  - [x] text input: prompt echo, editing keys, wrapping and the bottom-right
        limit, masking, Enter/Escape, validation, and cancel on resize or detach;
  - [x] glyph sheet: all 256 code points on one 16x16 page, each cell holding its
        own character, each glyph drawn 8x12 at its own cell from its own atlas
        slot, and the font's 253 visible bitmaps all distinct;
  - [x] blink redraws: over 1.92 s of simulated frames a blinking cursor redraws
        only on the three phase flips, and a steady cursor redraws not at all;
  - [x] idle loop: no pending callbacks when nothing is dirty or animating, one
        timer per blink flip while the cursor blinks, and a wake on print or resize.
- [x] `npm run paces -- --browser` serves `tools/paces-browser/` and opens it: five
      checks that need a real browser — the atlas over HTTP, each layer mode
      rasterising, a glyph in its device-pixel cell at the current DPR, the 256 glyphs
      rasterising distinctly with their joins and blocks tiling seamlessly, and real
      keydown events in the line editor — with a pass/fail line each and a summary.
      `tools/paces-run.mjs` picks the mode; Ctrl+C stops the server; `--port <n>` pins
      the port.

## 10. Documentation and housekeeping

- [x] Document the layer model, mode table, coordinate system, and the deliberate
      differences from Mini Micro in `docs/display.md`.
- [x] README: add a short display-architecture section, pointing at the full doc.
- [x] Font attribution and licence note (see below) in `README.md` and `LICENSES/`.
- [x] Keep generated assets reproducible: the generator lives in `tools/`, the
      descriptor is committed, and the atlas image is rebuilt on demand rather than
      checked in.

## Font source (8x12 CP437)

**The project's own sheet: `assets/fonts/oem437_12.png`** — a 128x192 PNG holding a
16x16 grid of 8x12 cells, one per code page 437 byte, transparent where a cell is
blank and white where it is ink. It is pixel for pixel the same face the atlas was
already drawn from, so the console renders as it did; the earlier unix4lyfe BDF,
which stated no licence, is no longer part of the repository.

- [x] Vendored as `assets/fonts/oem437_12.png` with its checksum and decode rules
      recorded in `assets/fonts/README.md`; `LICENSES/README.md` records that the
      font source carries no third-party terms and that the BDF is superseded.
- [x] `tools/glyph-sheet.mjs` decodes the sheet without dependencies (node:zlib and
      the PNG filters) and hands the generator and the glyph paces the same 256
      bitmaps, so the descriptor is always checked against the sheet it came from.
- [x] `tools/make-font-atlas.mjs` (`npm run atlas`): sheet -> 16x16 RGBA atlas PNG
      plus the committed `cp437-8x12.atlas.json` with metrics, provenance and a
      pixel-buffer SHA-256; `npm run atlas -- --check` fails if the descriptor drifts
      from the sheet.
- [x] Verified on screen in a real browser (1024x768 at DPR 2, then 900x640 and
      640x480 at DPR 1, all five checks passing each time): the browser pacing page
      draws all 256 glyphs on one page and checks their raster cells, then checks
      that the box-drawing joins (0xB3, 0xBA, 0xC4, 0xCD, with the 0xDA/0xBF/0xC0/0xD9
      and 0xC9/0xBB/0xC8/0xBC corners) carry the same ink on both sides of every cell
      boundary, and that the blocks (0xB0–0xDF) fill their cells and meet across cell
      boundaries with no seam. The atlas mapping itself stays covered headlessly.

## 11. Deployment

- [x] `.github/workflows/pages.yml` publishes the site on every push to `main`:
      checks the committed atlas against the font, regenerates it, assembles `dist/`
      with `npm run site` (page, app, display modules and atlas), uploads the artifact
      and deploys to Pages.
- [x] Pages enabled with the Actions build type: <https://treytomes.github.io/wdos/>
- [x] `public/index.html` + `public/app.js` are the live console: the atlas loads, the
      CP437 grid paints a frame, status line and glyph sheet, and it repaints on resize
      (checked at 900x600, 1280x800 and DPR 2).
- [x] The workflow runs `npm run paces` after building the atlas, before uploading.
- [x] `public/demo.html` + `demo.js` demonstrate every display type on the published
      page: text, pixel, sprite, tile, solid colour and all layers together, switched
      with a toolbar, keys 1-6 or the URL hash, and linked from the console.

## 12. Installed app

- [x] `public/manifest.webmanifest` makes the console installable: name, relative
      `start_url` and `scope`, `standalone`, black theme and background, and 192 px,
      512 px and maskable 512 px icons.
- [x] Icons are generated, not drawn by hand: `tools/make-icons.mjs` scales a 16x16
      art grid into 2-bit indexed PNGs under a kilobyte each (`npm run icons`,
      `npm run icons -- --check` to verify), and the paces check every PNG header.
- [x] `public/sw.js` is the offline shell: install precaches the page, demos, display
      modules, atlas and icons; navigations are network-first so a deploy is picked up
      on the next load; modules and the atlas are cache-first; `activate` drops every
      other cache and `claim()` takes over open pages.
- [x] The cache version is derived, not bumped: `tools/shell-version.mjs`
      (`npm run shell`) hashes every precache entry's name and bytes into `VERSION`,
      so editing a precached file or adding one to the list moves it automatically,
      and a stale version fails `npm run paces`.
- [x] `tools/paces-pwa.mjs` — nine installed-app checks: the page's meta links, the
      kernel boot and worker registration, the manifest, the icon sizes and the
      generator match, the precache entries, the worker's event wiring, and the
      derived cache version.
- [x] Verified offline in a browser with CDP network emulation: the page was served
      by the service worker with the network off and booted the console. The published
      Pages assets were checked too (manifest, worker and icons, with their content
      types).

## 13. Type checking

- [x] `npm run typecheck` (`tsc --noEmit`) checks every `src/` and `tools/` module
      with `checkJs` in full `strict` mode and `noUncheckedIndexedAccess`: no
      `any`, no `@ts-ignore`, and `@ts-expect-error` only on the guard tests that
      pass a deliberately invalid argument to prove the runtime check. The
      palette and display-mode tables are keyed rather than `Record<string, …>`,
      so reading `color.black` needs no undefined check, and buffer and grid
      reads narrow or guard where an index can genuinely fall outside.

## 14. Virtual WASM OS

Stage 1 of the machine the display layer is presenting: the host boundary a kernel
boots on, with the kernel still a plain ES module so the ABI is settled before a
compiler is involved.

- [x] `src/os/` boundary: `Memory` (paged `ArrayBuffer` with a little-endian
      `DataView` ABI and UTF-8 string helpers), `Host` (one numeric `syscall` entry
      point dispatching `write`, `timeMs`, `clear` and `exit`), and `Machine` /
      `createMachine` over them.
- [x] ABI v1 documented in `docs/os.md`; the kernel stages strings in its own linear
      memory and the host decodes them, so the JS kernel and the future
      `wasm32-unknown-unknown` kernel call the same numbers.
- [x] Kernel lifecycle: `off` → `running` → `halted`, an exit code, and a host that
      refuses syscalls after exit.
- [x] Boot path covered by `npm run paces` (`tools/paces-os.mjs`): memory access and
      growth, out-of-bounds rejection, UTF-8 staging, the banner on the text layer,
      exit and post-exit refusal, the clock, and machine isolation.
- [x] The deployed console booted the kernel: `src/os/console.js` kept the boot output
      in its own buffer and painted it inside a frame. Superseded by the plane console
      below, which presents what the kernel draws instead of a captured boot.
- [x] The same kernel in Rust (`kernel/`): `#![no_std]`, one `syscall` import and
      `memory`/`abi_version`/`boot`/`tick` exports, built by `npm run wasm` to the
      committed `assets/wasm/wdos-kernel.wasm`; `src/os/wasm.js` instantiates it
      against `Host#syscall`, checks the ABI before boot and adopts the module's
      memory, and `tools/paces-os.mjs` boots it into the text layer.
- [x] The deployed console boots the compiled kernel: `public/app.js` fetches
      `assets/wasm/wdos-kernel.wasm` and hands `createConsole` the kernel and memory
      `loadWasmKernel` returned, so the page runs the module the paces boot. The
      offline shell precaches the module and the loader, `tools/paces-os.mjs` boots
      the console on it, and `tools/paces-pwa.mjs` checks the page wiring.

### The emulator core behind the kernel

- [x] Design note (`docs/core.md`): how the core attaches to the machine's memory, the
      host and the ABI, and why the timer is a clock the kernel reads rather than a
      sleep it waits on.
- [x] ABI v2: `consoleSize` returns the grid, and the kernel paints a characters plane
      and an attributes plane in its own memory and hands `present` the two addresses,
      so per-cell colour costs no syscall per cell. Attributes are VGA bytes: foreground
      in the low nibble, background in the high, sixteen CGA colours.
- [x] `src/core/screen.js` presents the planes into the text layer; a machine without a
      screen refuses both calls, and a plane outside memory is a `RangeError`.
- [x] The sanity kernel, one step per 200 ms tick, ending at a prompt with a blinking
      cursor: blue banner bar, glyph rows, a double-line frame, a scroll done by moving
      cells, `sanity: ok` and `C:\>`. In JavaScript (`src/core/sanity.js`) and Rust
      (`kernel/src/lib.rs`), with a pace that compares the two screens cell by cell on
      a short grid and a tall one.
- [x] The page console presents the plane: `src/os/console.js` boots the compiled kernel
      with a `TextScreen` and exposes one `tick()`, which `public/app.js` calls once per
      animation frame. A resize makes the kernel lay the plane out again and replay.
- [x] `os core`, `os console` and `os wasm` paces: the grid packing, plane bounds, the
      clock gate, each step's cells and colours, the prompt and its blink, the restart
      on resize in both kernels, and the loader accepting an older ABI while refusing a
      newer one.
- [x] The offline shell precaches `src/core/screen.js`, and a pace walks the page's
      module graph so a module the page imports can never be left out of the precache
      again.
- [x] ABI v3: `read_line(buffer, capacity, origin)` is the console's line editor as a
      polled syscall. `0` while nothing is complete, the byte count once Enter is
      pressed, `-1` when the terminal has no line editor and `-2` for a cancelled or
      empty line. The bytes are CP437 cells, and `origin` places the caret, so the
      kernel does not have to describe its prompt twice.
- [x] The sanity kernel reads: after the prompt it hands the caret to the editor,
      paints nothing while the user types, echoes the line on the frame's last
      inside row and asks for the next one. Without a keyboard it keeps blinking,
      so a headless boot still ends the same way. In JavaScript and Rust, with the
      compiled kernel reading a line exactly as the JavaScript one does.
- [x] `os input` paces: the buffer and capacity refusals, a console with no line
      editor, arming at the caret, waiting through a line, the typed bytes, Escape
      and an empty Enter, the kernel's echo and next prompt, and JS-versus-compiled
      parity after a line.

- [x] ABI v4: `write_cells(buffer, length)` prints `length` CP437 cells at the
      console's caret — the same encoding `read_line` returns — so a program writes
      to the prompt the console owns, and the console keeps the caret and scrolls.
- [x] The shell behind the prompt: a command table (`CD`, `DIR`). `CD` tracks a
      virtual path (`CD` alone prints it, `..` lifts a level, `\` roots, a name is
      uppercased), `DIR` prints a header and `(no files)`, and anything else answers
      `Bad command or file name`. Output goes through `write_cells`, so the console
      scrolls like a DOS one instead of the kernel repainting its plane.
- [x] `os shell` paces: `write_cells` with cells, a zero length and an out-of-bounds
      buffer, `CD` moving the prompt and printing the path with no argument, `..`
      and the root, `DIR` following the prompt, an unknown command, a mixed-case
      command, an empty line, and JS-versus-compiled parity after four commands.

Next: the filesystem behind the prompt — a directory tree `CD` and `DIR` can walk
for real, and the first program the shell loads from it.

## Out of scope for now

Sound, keyboard/mouse/gamepad input beyond text input, and disk images. The
filesystem comes next; the display layer, the boot path, the shell and the core's
first devices are covered by `npm run paces`.
