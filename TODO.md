# TODO

A running list of what wdos is and what comes next. Items are grouped by
milestone; ticked items are done and verified.

The project is a WASM-based DOS: a DOS-like environment in the browser, with a
text console, a shell, a filesystem and programs, rather than an x86 emulator.
This milestone is the display layer and its pacing script; the shell, filesystem
and program loader come after it.

## 1. Project skeleton

- [x] `package.json` with `npm start`, `npm test` and the tooling scripts; no runtime
      dependencies.
- [x] README with the goals, the non-emulator stance, the layout and the commands.
- [x] `.gitignore` for `node_modules/`, `dist/` and editor droppings.
- [x] `assets/fonts/` and `LICENSES/` directories with their own READMEs.
- [x] Vendored CP437 8x12 font with checksums and a licence note.
- [x] Decided: wdos does not emulate the x86 hardware; the DOS-shaped interfaces are
      native, and the real hardware is replaced by the browser.

## 2. Font and atlas

- [x] Chose a font (see §8) and vendored `cp437-8x12.bdf.gz` with checksums.
- [x] `tools/make-font-atlas.mjs` builds a 16x16 RGBA atlas and the descriptor JSON.
- [x] `npm run atlas -- --check` guards the committed descriptor.
- [x] Glyph metrics in the descriptor (`8x12` cells, `16x16` atlas, ascent, checksum).

## 3. Display core

- [x] `src/display/color.js`: immutable colour objects, the palette, `toCss` only at
      the CSS boundary.
- [x] `src/display/page.js`: reactive page canvas, DPR handling (capped at 2), a
      single layout per frame across resize / zoom / orientation / visualViewport
      sources, and zero-size pages painting nothing.
- [x] `src/display/display.js`: base `Display`, the mode constants, per-layer `alpha`
      validation, attach/detach.
- [x] `src/display/manager.js`: eight slots, mode swapping, `reset`, `layout`, strict
      back-to-front compositing with a clean context per layer.
- [x] `src/display/index.js`: `createDisplaySystem` with the default stack (text over
      solid colour) and `maxDpr` / `frameBudget` options.
- [x] The loop warns once a second when a frame passes its 16 ms budget.

## 4. Layer modes

- [x] `solidColor`: one `fillRect` per frame, colour alpha and layer alpha both
      honoured.
- [x] `text`: CP437 cell grid from the page, `print` with wrap and scroll, per-cell
      colours, `inverse`, a blocking-capable `input()` line editor with a mask, and a
      blink phase advanced by `tick()`.
- [x] `pixel`: page-sized RGBA buffer, `setPixel`, lines, rectangles, polygons,
      ellipses, `drawImage`, `scrollX`/`scrollY`, source-over alpha blending,
      presented through an offscreen canvas at nearest-neighbour scale.
- [x] `sprite`: centred, scaled, rotated, tinted sprites in world coordinates, list
      order or `sortByY`, culling and `overlap()` on the rotated bounding box.
- [x] `tile`: a tile set painted into cells, `oddRowOffset`/`oddColOffset`, scrolling,
      viewport culling with `drawn`/`culled` counts, and an `overlap` mode that draws
      each tile at its own size so it spills into its neighbours.
- [x] Every mode registered on the manager, with `manager.text` / `manager.gfx`
      resolving to the frontmost text and pixel displays.

## 5. Where things live

- [x] The page canvas fills the viewport and follows it; no letterboxing, no fixed
      resolution.
- [x] Top-left origin, CSS-pixel coordinates, text cells at 8x12.
- [x] Deliberate differences from Mini Micro written down in `docs/display.md`
      (page-sized layers, top-left origin, colour objects, attribute bit 7 bright
      background, shrink clips rather than reflowing).

## 6. Pacing script

- [x] `npm run paces` runs headless and exits non-zero on failure: colour, page,
      manager, all six layer modes, resizing and the loop.
- [x] `tools/paces-compositing.mjs`: draw order, layer alpha, context isolation, the
      DPR cap and the frame budget.
- [x] `tools/paces-reactivity.mjs`: resize, zoom, zero-size pages and viewport
      behaviour.
- [x] `tools/paces-input.mjs`: the line editor, key by key.
- [x] `tools/paces-glyphs.mjs`: the 256-glyph sheet as a stress case.
- [x] `tools/paces-tiles.mjs`: tile overlap and its draw order.
- [x] `tools/paces-run.mjs` runs the modules in order and summarises them.
- [x] `tools/paces-browser.mjs` and `tools/paces-browser/` serve the visible page for
      the checks that need a real canvas and keyboard.

## 7. Published site

- [x] `npm run site` assembles `dist/` from `public/`, `src/display/` and the atlas.
- [x] `public/index.html` + `public/app.js`: the live console, repainting on resize.
- [x] `public/demo.html` + `demo.js`: every layer mode, on its own and together,
      switched by toolbar, keys 1-6 or the URL hash.
- [x] GitHub Pages workflow: atlas check, site build, `npm run paces`, publish.

## 8. Font licensing

- [x] Licence status recorded for the vendored CP437 face (no licence stated, dated
      2003), with the fallback option documented.

## 9. Design decisions worth keeping

- [x] Eight layers numbered front (0) to back (7), one display per slot, a reserve of
      every type per slot so a mode swap does not allocate.
- [x] Strict back-to-front compositing with the page transform, layer alpha,
      `source-over` and smoothing reset before every layer.
- [x] The page, not the layer, is the reactive unit: one layout pass per frame, at
      most, however many events arrive.
- [x] Text keeps its backing buffer across a shrink, so a transient resize does not
      lose cells or re-wrap anything.
- [x] A blinking cursor is a timer for its next flip, not a frame callback.
- [x] `npm run paces -- --browser` serves the visible page instead of bundling a
      browser test runner: the same checks, no dependencies, and a page a human can
      look at.
- [x] Tile overlap draws row by row so a later cell covers an earlier one, keeping
      the result independent of the map's iteration order.

## 10. Font atlas and glyph rendering

**Chosen: [unix4lyfe CP437 fonts](https://unix4lyfe.org/cp437/)** — the archive's
`cp437-8x12.bdf`, stored gzipped as `assets/fonts/cp437-8x12.bdf.gz`. Verified:
256 glyphs, `FONTBOUNDINGBOX 8 12`, `CHARS 256`, one byte per pixel, MSB first.

- [x] Vendored as `assets/fonts/cp437-8x12.bdf.gz`, with source URL, fetch date,
      archive and file checksums recorded in `assets/fonts/README.md`.
- [x] Licence note recorded in `assets/fonts/README.md`: the files state no licence
      and are dated 2003; swap in an owned tileset if it becomes a problem — the
      atlas format is all the renderer depends on.
- [ ] Licensed fallback if one is ever needed: [BigBlue Terminal](https://github.com/ryanoasis/nerd-fonts/tree/master/patched-fonts/BigBlueTerminal)
      (native 8x12 CP437, CC BY-SA 4.0).
- [x] `tools/make-font-atlas.mjs` (`npm run atlas`): BDF (plain or gzipped) -> 16x16
      RGBA atlas PNG plus the committed `cp437-8x12.atlas.json` with metrics and a
      pixel-buffer SHA-256; `npm run atlas -- --check` fails if the descriptor drifts.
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

## Out of scope for now

Sound, keyboard/mouse/gamepad input beyond text input, disk images, and the emulator
core itself. This milestone is the display layer and its pacing script only.
