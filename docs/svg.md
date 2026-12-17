# SVG graphics (proposed)

**Status: proposed 2026-12-17, not yet accepted.** Track I in [TODO.md](../TODO.md)
settles and builds it.

`.sfx` made sound effects into small validated data that a pure library renders
into an immutable clip. This does the same for pictures: a **standard SVG
file** is read, validated into ordinary list data, and drawn by the pure Lisp
engine in [raster.md](raster.md) into a raster, which becomes an F4 image for
sprites, tile sets and `draw-image`. Files come from Inkscape or any SVG
editor; wdos reads a stated subset and refuses the rest loudly.

The first use is tiles and entities for a small JRPG-style game, and the
choices below are made with 16–64 pixel art in mind.

## The pipeline

```
.svg text --xml-read--> SXML --svg-validate--> normalized svg --svg-render--> raster --> image
          (require 'xml)                    (require 'svg)                (require 'raster)
```

| Audio | Graphics |
| --- | --- |
| `sfx-load`, `string->sfx` | `svg-load path`, `string->svg text`: read with [xml.md](xml.md), then validate |
| `sfx-validate` | `svg-validate sxml`: a fresh normalized document, or a condition saying what was refused |
| `sfx->clip` (pure) | `svg-render doc width height [option ...]`: a fresh raster, pure |
| `audio-play!` | `svg->image doc width height [option ...]`: `raster->image` of the render; an owned image, released with `release-image!` |
| `/usr/sounds/*.sfx` | `/usr/images/*.svg` |

Requiring the library, reading, validating and rendering touch no device and no
graphics handle. Only `svg->image` acquires one.

Render once and keep the image, as the audio chapter says of clips: rendering is
load-time work, not per-frame work. A program can also render into a raster of
its own and keep drawing on it with the raster library before converting it.

## What validation produces

A normalized document is plain list data, versioned like `wdos-sfx`. Colors are
wdos color records, shown here as the calls that make them:

```lisp
(wdos-svg (format . 1)
  (view-box 0 0 16 16)
  (preserve-aspect-ratio x-mid y-mid meet)
  (g ((id . "slime")
      (style (fill . (color 51 204 136)) (stroke . (color 17 102 51))))
    (path ((d (M 2 14) (C 2 6 14 6 14 14) (Z))))
    (circle ((cx . 6) (cy . 10) (r . 1)
             (style (fill . (color 0 0 0)))))))
```

- Each node is `(kind fields child ...)`; `fields` is an alist of known keys.
- **The tree is kept.** Groups, ids and shapes stay as written (a `circle` stays
  a circle), so a program can find a frame by id or change a radius.
- **Values are parsed.** Lengths are numbers, colors are color records (opacity
  stays separate), `transform` is the raster library's six-number matrix, and
  path data is the raster library's path list.
- **Path data is made absolute and explicit:** `H`/`V` become `L`, `S`/`T`
  become `C`/`Q` with the reflected control point, every command is absolute and
  carries its own letter. Arcs stay `A` with their seven numbers.
- **Style is merged, not inherited:** the `style` attribute and presentation
  attributes become one `style` alist per node, `style` winning as CSS says.
  Inheritance is applied at render time, so recoloring a group recolors its
  children.
- Holding a validated document means it will render: every refusal has already
  happened.

Since colors are plain data, a palette swap is an ordinary function over the
document before rendering. Validation returns fresh structure and never
mutates its input.

Writing a normalized document back out (`svg->sxml`, then `xml-write`) is
possible later. It writes a clean SVG without the editor's metadata, not the
original file.

## The subset, version 1

### Document

- The root is `svg` in the SVG namespace. `viewBox` is **required**: it is what
  maps the drawing onto the requested pixel size. The root's `width` and
  `height` are ignored, whatever their units (Inkscape writes millimetres).
- `preserveAspectRatio`: all nine alignments with `meet` or `slice`, and `none`.
- Inside the drawing, lengths are user units; `px` is accepted as the same
  thing; any other unit, and percentages, are refused.

### Elements

| Treatment | Elements |
| --- | --- |
| Rendered | `svg`, `g`, `path`, `rect` (with `rx`/`ry`), `circle`, `ellipse`, `line`, `polyline`, `polygon` |
| Accepted, no effect | `defs`, `title`, `desc`, `metadata`; any element outside the SVG namespace (`sodipodi:namedview`, `inkscape:*`) |
| Refused when rendered or referenced | `text`, `tspan`, `image`, `use`, `symbol`, `linearGradient`, `radialGradient`, `pattern`, `clipPath`, `mask`, `filter`, `marker`, `switch`, `a` |
| Always refused | `script`, `style`, `foreignObject`, animation elements |

An unsupported element inside `defs` that nothing references is accepted, as
Inkscape leaves unused gradients there. A reference to one (`fill="url(#g1)"`)
is refused.

### Properties

| Property | Version 1 |
| --- | --- |
| `fill`, `stroke` | colors and `none`; `currentColor` with `color`; `url(...)` refused |
| `fill-opacity`, `stroke-opacity`, `opacity` | 0–1. Group `opacity` composites the group on its own, then blends it, as SVG says |
| `fill-rule` | `nonzero`, `evenodd` |
| `stroke-width`, `stroke-miterlimit` | user units, miter limit ≥ 1 |
| `stroke-linejoin`, `stroke-linecap` | the joins and caps the raster library supports, as it stages them |
| `display`, `visibility` | `none`/`hidden` skip the element |
| `shape-rendering` | `crispEdges` turns anti-aliasing off; other values are anti-aliased |
| `transform` | `matrix`, `translate`, `scale`, `rotate` (with centre), `skewX`, `skewY` |

Colors: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`/`rgba()`, the CSS
named colors and `transparent`.

**A property set to its initial value is always accepted**, even when the
feature is unsupported: Inkscape writes `stroke-dasharray:none` and
`filter:none` on nearly everything. Any other value of an unsupported
property is refused. Properties that only affect unsupported features
(`font-*`, `text-*`, vendor-prefixed `-inkscape-*`) are ignored.

## Rendering

`svg-render` walks the normalized tree and draws with the raster library; the
pixel grid, coverage, compositing and the one-unit tolerance are
[raster.md](raster.md)'s "Rendering rules", not restated here.

| SVG | Raster library |
| --- | --- |
| `viewBox` and `preserveAspectRatio` onto the requested size | the starting transform |
| `transform` on an element | `transform-multiply` onto its parent's |
| `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon` | `rect-path`, `circle-path`, `ellipse-path`, `polyline-path`, `polygon-path` |
| `fill` with `fill-rule`, `fill-opacity` | `raster-fill!` with `'rule` and `'opacity` |
| `stroke` and its properties | `raster-stroke!` with `'join`, `'cap`, `'miter-limit`, `'opacity` |
| `shape-rendering="crispEdges"` | `'crisp #t` |
| group `opacity` | the group drawn into its own raster, then `raster-draw!` with that opacity |

Painting order is SVG's: document order, fill before stroke. Drawing is clipped
exactly at the frame.

## Options for the JRPG use

```lisp
(svg->image doc 32 32)                          ; the whole drawing at 32×32
(svg->image doc 32 32 'id "slime-walk-2")       ; one frame of a sheet
(svg->image doc 32 32 'view-box 16 0 16 16)     ; one cell of a grid sheet
```

- **`'id`** renders one subtree: its ancestors' transforms and inherited style
  apply, its siblings are left out, and the document's `viewBox` is the frame.
  An Inkscape layer is a `g` with an id, so one file can hold a character's
  frames as layers and the program picks them by name.
- **`'view-box`** overrides the region rendered, for sheets laid out on a grid.
  A whole sheet rendered once also suits F6 directly: `make-tile-set` takes the
  image and the tile size.

**Tile seams.** An anti-aliased edge on a tile's border leaves a part-covered
pixel, and tiled ground then shows faint lines. The manual should say: render
at an integer multiple of the viewBox (16 → 16, 32, 48), give ground tiles a
background that fills the tile, or use `crispEdges`.

## Bounds

| Bound | Proposed |
| --- | --- |
| File | the XML library's 1 MiB and its other limits |
| Path commands in a document | 65536 |
| Group nesting with `opacity` (each needs its own raster) | 8 |
| Each fill and stroke, and the output | the raster library's |

Every bound is checked before allocation.

## Session images

A normalized document is ordinary data and saves in an image like any list, and
so does a raster from `svg-render`. An image from `svg->image` is a handle and
refuses saving, as every graphics handle does; after a restore, a program
renders again from the saved document.

## Out of scope for version 1

Text (convert text to paths in the editor before saving), gradients, `use` and
`symbol`, clipping and masks, patterns, markers, dashes, filters, embedded
images, CSS stylesheets and selectors, animation and scripts. Gradients,
`use`/`symbol` and clip paths are the likely next slice, gradients and clipping
added to the raster library first. Text could later draw with the CP437 atlas,
which would not match what an editor shows.

## Open questions

1. **Hidden layers selected by id.** Inkscape hides all but one layer with
   `display:none`. Should `'id` override `display` on the selected element and
   its ancestors, so hidden frames still render? Proposed: yes, for those
   elements only; their descendants keep their own `display`.
2. **A viewer.** A small `/usr/util` program that renders a file at several
   sizes and shows what was refused, in the role `/usr/util/bfxr` plays for
   sound. It doubles as the manual acceptance check.
3. **Reference renders.** An existing SVG renderer's test suite (resvg's, for
   example, once its licence is checked) could supply reference pictures to
   compare against within the raster library's tolerance.

The raster questions (join and cap staging, large uploads in the reference
evaluator) are in [raster.md](raster.md).

## Later, enabled by the same libraries

Tiled's `.tmx` maps and `.tsx` tilesets are XML: with `xml` in place, loading a
Tiled map into an F6 tile map is a small separate library.
