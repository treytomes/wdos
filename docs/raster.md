# Raster drawing

**Status: accepted 2026-12-17** (TODO.md, Track I, I1). Track I in
[TODO.md](../TODO.md) builds it. It comes in two parts:

- **Pixel-display helpers:** curves, arcs, circles and thick lines added to the
  boot-loaded display library, rasterized in Lisp and sent as ordinary pixel
  calls. They draw straight onto a pixel display, hard-edged, as the rest of
  that layer does.
- **`(require 'raster)`:** a pure Lisp drawing engine over an RGBA buffer, with
  paths, Bézier curves, anti-aliasing, both fill rules and real strokes. Its
  result becomes an F4 image. [svg.md](svg.md) renders through it, so a program
  and an SVG file draw with the same engine and the same rules.

Between them is the one new display primitive Part 2 needs: `rgba->image`,
which turns computed pixels into an image.

## Part 1: pixel-display helpers

F3 already gives a pixel display `draw-line`, `draw-rect`/`fill-rect`,
`draw-ellipse`/`fill-ellipse` and `draw-poly`/`fill-poly` (manual chapter 12,
"Pixel drawing"). These add what is missing:

| Call | Shape |
| --- | --- |
| `(draw-circle d cx cy r [color])` | midpoint circle outline, radius `r` |
| `(fill-circle d cx cy r [color])` | the same circle with its inside |
| `(draw-arc d cx cy r start end [color])` | part of that circle, clockwise from `start` to `end` degrees, measured from +x as sprite rotation is |
| `(draw-bezier d x0 y0 x1 y1 x2 y2 [x3 y3] [color])` | three points draw a quadratic curve, four a cubic |
| `(draw-thick-line d x0 y0 x1 y1 width [color])` | a line `width` pixels wide with square ends; width 1 is `draw-line` |

- Arguments follow chapter 12: exact integers, top-left origin, handle first,
  an optional color, the pen otherwise. Arc angles are any finite reals.
- **Rasterized in Lisp, each pixel sent once.** The helpers work out their own
  pixels, clip them to the buffer, and send each one once: outlines and curves
  as `set-pixel!` calls, filled rows as one `draw-line` span a row. So a
  translucent color blends exactly once everywhere, and a shape crossing an
  edge keeps its geometry. (The native ellipse and polygon operations clip
  their corners or vertices first, which changes a shape that crosses an edge.)
- Curves are flattened so the polyline strays at most half a pixel from the
  true curve (Wang's bound for Béziers, the sagitta for arcs), at most 1024
  segments a curve; Bézier points are computed exactly, then rounded to whole
  pixels, halves up.
- Bounds: a radius or a curve's control-point box spans at most 65536 pixels,
  as `draw-line`'s span does; width is 1 to 65536.
- No new transport: the calls are ordinary batched pixel calls, about 100 to a
  worker post, as F3's points are.

These suit what is drawn every frame: HUDs, debug overlays, a path on a map.

## The upload: `rgba->image`

`make-image` (operation 200) takes only a fill color, and a graphics packet's
private payload is at most 1100 bytes (2992 for operations 421 and 429 only,
`src/cog/system.js`), so computed pixels cannot reach an image today. Part 2
needs:

```lisp
(rgba->image width height bytes)   ; bytes: bytevector of width*height*4, straight alpha
```

It goes in the boot-loaded display library, beside `make-image`, because any
program with pixel data can use it. Its transport is a staged upload like the
tile map's 420–423: begin with the size and a provisional ID, bounded chunks,
then commit or cancel; only commit publishes the image, and unwind cancels.
Proposed operations 209–212, after F4's 200–208. Same F4 limits (4096 per
axis, 4194304 pixels, the session bitmap count (default 64, see `bitmap-limit`) and 32 MiB quota) and the same session-image
refusal.

The chunk operation joins 421 and 429 in the larger payload bound, so a chunk
carries up to about 2976 bytes: a 128×128 sheet is 23 packets and a 512×512
one 353. **The reference evaluator's 256-call/1 MiB replay journal cannot hold
the larger uploads:** there, one datum uploads at most about 240 KB, and a
larger upload is refused before it starts (Decisions, below).

## Part 2: `(require 'raster)`

A pure library: no device, no handle, no host call until `raster->image`. It
runs the same in both evaluators.

### Rasters

A raster is an ordinary record holding its width, height and a bytevector of
pixels. It has no handle, so it can be kept in a session image like any data.

| Call | Result |
| --- | --- |
| `(make-raster width height [color])` | A fresh raster, transparent unless a fill color is given. F4's bounds: 4096 per axis, 4194304 pixels |
| `(raster? v)`, `(raster-width r)`, `(raster-height r)` | Predicate and size |
| `(raster-pixel r x y)` | A fresh color, or `#f` outside |
| `(raster-clear! r [color])` | Replace every pixel |
| `(raster-rgba r)` | A fresh straight-alpha RGBA bytevector, row by row from the top |
| `(raster->image r)` | `rgba->image` of the above: an owned image, released with `release-image!` |
| `(raster-draw! dest src x y [opacity])` | Composite one raster onto another, source-over |

`raster-draw!` stamps generated pieces into a sheet, and it is how SVG's group
`opacity` works: the group is drawn into its own raster, then composited once.

### Paths

A path is a list of absolute commands, the same list SVG validation produces:

```lisp
'((M 2 14) (C 2 6 14 6 14 14) (Z))
```

| Command | Meaning |
| --- | --- |
| `(M x y)` | Start a subpath |
| `(L x y)` | Line |
| `(Q x1 y1 x y)` | Quadratic Bézier |
| `(C x1 y1 x2 y2 x y)` | Cubic Bézier |
| `(A rx ry rotation large-arc sweep x y)` | Elliptical arc, as SVG defines it |
| `(Z)` | Close the subpath |

Coordinates are finite reals, not only integers. Builders return paths, so a
program rarely writes them by hand:

`(rect-path x y w h [rx ry])`, `(circle-path cx cy r)`,
`(ellipse-path cx cy rx ry)`, `(polyline-path points)`,
`(polygon-path points)`, `(path-append path ...)`.

### Transforms

A transform is SVG's six-number matrix `#(a b c d e f)`, mapping (x, y) to
(ax+cy+e, bx+dy+f). `(transform-identity)`, `(transform-translate m tx ty)`,
`(transform-scale m sx [sy])`, `(transform-rotate m degrees [cx cy])`,
`(transform-skew-x m degrees)`, `(transform-skew-y m degrees)` and
`(transform-multiply a b)` each return a fresh matrix. Rotation is clockwise in
the y-down coordinate system, as SVG's and the sprites' are.

### Drawing

```lisp
(raster-fill! r path color ['rule 'nonzero] ['transform m] ['opacity o] ['crisp #t])
(raster-stroke! r path color width ['join 'miter] ['cap 'butt] ['miter-limit 4]
                ['transform m] ['opacity o] ['crisp #t])
```

- Options are keyword-style pairs after the required arguments; an unknown
  option or a bad value is an error before anything is drawn.
- `rule` is `nonzero` (the default, as SVG's) or `evenodd`.
- `join` is `miter`, `round` or `bevel`; `cap` is `butt`, `round` or `square`;
  `miter-limit` is at least 1 (default 4), and a join past it falls back to
  bevel, as SVG says.
- `width` is in path units and is scaled by the transform, so a stroke scales
  with its shape.
- `opacity` is 0–1 and multiplies the color's alpha.
- `crisp` is SVG's `shape-rendering="crispEdges"`: one sample per pixel.

Colors are wdos color records, `(color r g b [a])`, as everywhere else.

### Example

```lisp
(require 'raster)
(define r (make-raster 16 16))
(define slime '((M 2 14) (C 2 6 14 6 14 14) (Z)))
(raster-fill! r slime (color 51 204 136))
(raster-stroke! r slime (color 17 102 51) 1 'join 'round)
(raster-fill! r (circle-path 6 10 1) (color 0 0 0))
(define slime-image (raster->image r))   ; release with release-image!
```

## Rendering rules

These are the rules SVG rendering follows too; [svg.md](svg.md) refers here.

### Geometry

- Curves and arcs are flattened to line segments **after** the transform, to
  within 1/8 of an output pixel, so a shape scaled up stays smooth.
- Strokes are outlined from the flattened path: each segment offset by half
  the width, joins and caps added, the outline filled with nonzero winding.
- Pixel (x, y) covers the square from x to x+1, its centre at x+½. A one-unit
  stroke centred on an integer coordinate straddles two pixels, as in every
  browser; centre it on x+½ to fill exactly one column.

### Coverage

- **Anti-aliased (default):** 16 samples per pixel on a 4×4 grid at
  ((i+½)/4, (j+½)/4). Coverage is the exact fraction k/16.
- **Crisp:** one sample at the pixel centre; coverage is 0 or 1. Edges are hard
  and colors stay exactly as given, which is what pixel art wants.

### Compositing

- Source-over, premultiplied inside the raster, blended in sRGB values as
  browsers do, so a drawing looks as it did in an editor.
- `raster-rgba` and `raster-pixel` give straight alpha: each channel is the
  value times 255, rounded to nearest with ties away from zero.

### Same pixels everywhere

Both evaluators run the same Lisp source on IEEE binary64, and coverage is an
exact fraction, so arithmetic alone (including `sqrt`, which is correctly
rounded) gives the same pixels in both. Transcendental functions are not
guaranteed to round alike: a rotation, a skew or an arc calls `sin`, `cos` or
`atan`, and a slightly different edge can cross a sample point in one evaluator
and not the other. So:

- **Without rotations, skews or arcs,** drawing is exactly equal in both
  evaluators, crisp or anti-aliased.
- **With them,** a channel may differ by **one unit**, the tolerance audio's
  quantized samples have. In crisp drawing a pixel on an edge can differ
  entirely; paces compare such drawings away from edges, or by count of
  differing pixels.

## Bounds

| Bound | Proposed |
| --- | --- |
| Raster | F4's: 4096 per axis, 4194304 pixels |
| Commands in one path | 65536 |
| Flattened vertices in one fill or stroke | 262144 |

Each is checked before allocating.

## Speed

This is load-time work: build tiles, sprites and sheets once, keep the images,
and draw those each frame with `draw-image`, sprites and tile maps. A 32×32
tile is quick; a whole-page raster is a one-off cost. Per-frame shapes belong
to Part 1's helpers, which draw natively.

## Session images

A raster, a path and a transform are plain data and save in a session image.
An image from `raster->image` is a handle and refuses saving, as every
graphics handle does; after a restore, a program converts its raster again.

## Out of scope

Gradients and patterns (the likely next slice, shared with SVG), clipping,
dashes, text, blend modes other than source-over, and drawing a raster
directly onto a display without going through an image.

## Decisions (I1, 2026-12-17)

1. **Joins and caps ship together:** miter, round and bevel joins and butt,
   round and square caps all arrive in I7; none is refused for being unbuilt.
2. **The helpers send each pixel once** (Part 1), so translucent curves need no
   native open-polyline operation.
3. **Options are keyword-style symbol pairs**, as Common Lisp's keyword
   arguments are (`'rule 'evenodd`), not an alist.
4. **Large uploads in the reference evaluator** (settled in I5): the journal
   cannot be given a larger reservation without changing replay for every
   device, so an upload that would not fit one datum's journal is refused
   before begin, with `rgba->image: reference replay capacity exhausted`.
   Measured, a chunk journals about three calls, so one fresh line uploads
   about 240 KB, a 240×240 image. The compiled worker has no such limit, and
   I6's reference paces stay at 64×64 or less.

## Speed (I1, 2026-12-17)

Measured at the start of Track I with a loop of bytevector writes and float
arithmetic, a step cost about 1.7 µs compiled and 3.3 µs in the reference
evaluator: the reference evaluator is only about twice as slow here. Budget
for an anti-aliased fill, checked in I6:

| | Compiled | Reference |
| --- | --- | --- |
| 32×32 tile | under 0.1 s | under 0.25 s |
| 256×256 sheet | under 3 s | not paced; under 10 s |

Paces in the reference evaluator draw at most 64×64. Records, bytevectors and
colors were checked to survive a session image in the compiled runtime.

**Measured in I6 (2026-12-17),** the minimum of five interleaved runs, with a
tile timed as 20 in a loop because the compiled clock advances about every
16 ms:

| | Compiled | Reference |
| --- | --- | --- |
| 32×32 tile, anti-aliased (a curved body, two circles) | 3.95 ms | 5.35 ms |
| 32×32 tile, crisp | 0.8 ms | 2.4 ms |
| 256×256 sheet (a circle, a rounded rectangle) | 569 ms | 854 ms |

Two changes got there. The first draft spent 3.8 s compiled on the sheet:
- a sample row now adds whole-pixel spans to a difference array, summed once
  per pixel row, instead of touching every pixel it crosses;
- the compiled runtime's `exact` converts an integral float under 2^26 with one
  truncation. It used to split every float into mantissa and exponent and
  multiply them out, at about 6 µs a call, 18 times the reference
  evaluator's.
