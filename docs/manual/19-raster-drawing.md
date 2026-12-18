# 19. Raster drawing

`(require 'raster)` draws shapes into pixel buffers in Lisp: filled and
stroked paths with smooth or hard edges, moved, scaled, rotated and skewed by transforms.
What it draws becomes an image for `draw-image`, sprites and tile maps. It is
how a program makes its own tiles and entities, and it is what SVG drawing is
built on.

It is load-time work. Draw tiles, sprites and sheets once when a program
starts, keep the images, and draw those each frame. For shapes that change
every frame, use the display's own helpers from chapter 12 (`draw-line`,
`fill-circle` and the rest), which draw straight onto a layer.

## Rasters

A raster is a width, a height and its pixels. It is plain data, not a handle
like an image, so it needs no release and it saves in a session image.

```lisp
> (require 'raster)
> (define (rgba c) (list (color-red c) (color-green c) (color-blue c) (color-alpha c)))
> (define r (make-raster 8 4))
> (list (raster? r) (raster-width r) (raster-height r))
(#t 8 4)
> (rgba (raster-pixel r 0 0))
(0 0 0 0)
> (raster-clear! r (color 30 60 90))
> (rgba (raster-pixel r 7 3))
(30 60 90 255)
> (raster-pixel r 8 0)
#f
```

- `(make-raster width height [color])` is transparent unless a fill color is
  given. A side is at most 4096 pixels and the whole at most 4194304, as for
  images.
- `(raster-pixel r x y)` gives a fresh color, or `#f` outside the raster.
- `(raster-clear! r [color])` replaces every pixel, with transparent if no
  color is given.

## Paths

A path is a list of commands with absolute coordinates, as SVG's `d`
attribute has them once its shorthand is spelled out:

| Command | Meaning |
| --- | --- |
| `(M x y)` | Start a subpath at x, y |
| `(L x y)` | A line to x, y |
| `(Q x1 y1 x y)` | A quadratic Bézier curve to x, y, pulled toward x1, y1 |
| `(C x1 y1 x2 y2 x y)` | A cubic Bézier curve to x, y, with two control points |
| `(A rx ry rotation large-arc sweep x y)` | An elliptical arc to x, y, as SVG defines it; the flags are 0 or 1 |
| `(Z)` | Close the subpath back to its start |

Coordinates are any finite real numbers, so a shape can sit between pixels.
A path must start with `M`. A subpath left open is closed for filling.

Builders make the common shapes:

```lisp
> (require 'raster)
> (rect-path 1 2 3 4)
((M 1 2) (L 4 2) (L 4 6) (L 1 6) (Z))
> (circle-path 5 5 2)
((M 7 5) (A 2 2 0 1 1 3 5) (A 2 2 0 1 1 7 5) (Z))
> (polygon-path '((0 0) (4 0) (2 3)))
((M 0 0) (L 4 0) (L 2 3) (Z))
```

- `(rect-path x y w h [rx [ry]])` rounds the corners by rx and ry, as SVG's
  `rect` does: one radius serves for both, and each is at most half its side.
- `(ellipse-path cx cy rx ry)` and `(circle-path cx cy r)`.
- `(polyline-path points)` is unclosed, and `(polygon-path points)` closed;
  a point is a list `(x y)`.
- `(path-append path ...)` joins paths into one, each keeping its subpaths.

## Filling

`(raster-fill! r path color option ...)` paints the inside of a path. Options
come after the color as name and value pairs:

| Option | Values | Default |
| --- | --- | --- |
| `'rule` | `'nonzero` or `'evenodd`: which parts of a self-crossing shape are inside | `'nonzero` |
| `'opacity` | 0 to 1, multiplying the color's alpha | 1 |
| `'crisp` | `#t` for hard edges | `#f` |
| `'transform` | a transform, below | none |

```lisp
> (require 'raster)
> (define (rgba c) (list (color-red c) (color-green c) (color-blue c) (color-alpha c)))
> (define r (make-raster 4 1))
> (raster-fill! r (rect-path 0.5 0 2 1) (color 255 0 0))
> (map (lambda (x) (rgba (raster-pixel r x 0))) '(0 1 2 3))
((255 0 0 128) (255 0 0 255) (255 0 0 128) (0 0 0 0))
> (raster-clear! r)
> (raster-fill! r (rect-path 0.5 0 2 1) (color 255 0 0) 'crisp #t)
> (map (lambda (x) (color-alpha (raster-pixel r x 0))) '(0 1 2 3))
(255 255 0 0)
```

The rectangle starts halfway across pixel 0 and ends halfway across pixel 2:

- **Smooth.** By default each pixel is sampled 16 times, on a 4×4 grid, so
  the two edge pixels are half covered and half transparent.
- **Crisp.** `'crisp #t` takes one sample at each pixel's centre, so a pixel
  is either wholly painted or untouched, and colors stay exactly as given.
  That is what pixel art wants. Here the centres of pixels 0 and 2 lie
  exactly on the edges; a shape includes its left and top edges and leaves
  out its right and bottom ones, as browsers do, so pixel 0 is painted and
  pixel 2 is not. Put crisp edges on whole numbers to avoid the question.

Each fill is drawn over what is there, as a browser draws: a half-transparent
color lets what is under it show through. Everything about a fill is checked
before anything is drawn, so a bad option or path changes nothing.

### Self-crossing shapes

A five-pointed star drawn in one stroke crosses itself, and its middle is
inside or not depending on the rule:

```lisp
> (require 'raster)
> (define star '((M 16 2) (L 24 30) (L 2 10) (L 30 10) (L 8 30) (Z)))
> (define r (make-raster 32 32))
> (raster-fill! r star (color 0 0 0))
> (color-alpha (raster-pixel r 16 15))
255
> (raster-clear! r)
> (raster-fill! r star (color 0 0 0) 'rule 'evenodd)
> (color-alpha (raster-pixel r 16 15))
0
```

## Strokes

`(raster-stroke! r path color width option ...)` paints a line along a path,
width wide and centred on it. It takes the fill's `'opacity`, `'crisp` and
`'transform` options, and three of its own:

| Option | Values | Default |
| --- | --- | --- |
| `'join` | `'miter`, `'round` or `'bevel`: the corner where two segments meet | `'miter` |
| `'miter-limit` | 1 or more: a miter longer than this many widths becomes a bevel | 4 |
| `'cap` | `'butt`, `'round` or `'square`: the ends of an open subpath | `'butt` |

```lisp
> (require 'raster)
> (define r (make-raster 12 4))
> (raster-stroke! r '((M 2 2) (L 10 2)) (color 0 0 0) 2)
> (map (lambda (x) (color-alpha (raster-pixel r x 1))) '(1 2 9 10))
(0 255 255 0)
> (raster-clear! r)
> (raster-stroke! r '((M 2 2) (L 10 2)) (color 0 0 0) 2 'cap 'square)
> (map (lambda (x) (color-alpha (raster-pixel r x 1))) '(0 1 10 11))
(0 255 255 0)
```

- **Caps.** A butt cap stops at the end point. A square cap goes on half the
  width past it, and a round cap ends in a half circle. A subpath of no length,
  such as `'((M 4 4) (Z))`, is a dot with round caps, a square with square ones,
  and nothing with butt.
- **Joins.** A miter join extends the two edges to their point; at a sharp
  corner that point is far away, so past the miter limit the corner is cut
  off, as a bevel join always cuts it. A round join rounds it.
- **Closed subpaths** (ending in `(Z)`) have a join where they close, and no
  caps.
- **Width is in path units,** so a stroke scales with its transform: a
  one-unit stroke scaled by 2 is two pixels wide.
- **Overlap is painted once.** Where a stroke crosses itself, or its joins and
  caps overlap its segments, each pixel is painted once, so a half-transparent
  stroke stays evenly half-transparent.

A stroke is centred on its path, so a line of width 1 on whole-number
coordinates covers half of two pixel rows. Put a one-pixel line on half
pixels, such as `(rect-path 2.5 2.5 7 7)`, and with `'crisp #t` it is exactly
one pixel wide.

The example [`raster-strokes.lisp`](../examples/raster-strokes.lisp) draws
each join and each cap side by side.

## Transforms

A transform moves a path before it is drawn. It is SVG's matrix of six
numbers, `#(a b c d e f)`, which takes x, y to ax+cy+e, bx+dy+f. Each call
returns a new transform made from the one it is given, as SVG's `transform`
attribute reads left to right:

```lisp
> (require 'raster)
> (define m (transform-scale (transform-translate (transform-identity) 10 20) 2))
> m
#(2.0 0.0 0.0 2.0 10.0 20.0)
> (transform-point m 1 1)
(12.0 22.0)
```

- `(transform-identity)` changes nothing.
- `(transform-translate m tx ty)`, `(transform-scale m sx [sy])`.
- `(transform-rotate m degrees [cx cy])` turns clockwise on the screen, since
  y grows downward, about the origin or cx, cy.
- `(transform-skew-x m degrees)`, `(transform-skew-y m degrees)`.
- `(transform-multiply a b)` applies b, then a.
- `(transform-point m x y)` is where m takes a point, as a list.

A shape is transformed before it is drawn, so a circle scaled up stays smooth,
and its edge is placed to the same accuracy at any size.

## Making images

`(raster->image r)` makes an image of the raster for drawing on a layer, for
sprites, or cut into a tile set with `make-tile-set`. The image is owned: release it with
`release-image!` when the program is done with it. The raster is unchanged,
and can be changed and converted again.

```lisp
(require 'raster)
(define r (make-raster 16 16))
(define slime '((M 2 14) (C 2 6 14 6 14 14) (Z)))
(raster-fill! r slime (color 51 204 136))
(raster-fill! r (circle-path 6.5 10.5 1) (color 0 0 0))   ; an eye on pixel 6, 10
(raster-fill! r (circle-path 9.5 10.5 1) (color 0 0 0))
(define slime-image (raster->image r))   ; release with release-image!
```

`(raster-rgba r)` gives the pixels as a bytevector instead, four bytes a pixel
from the top left, in the form `rgba->image` takes (chapter 12).

`(raster-draw! dest src x y [opacity])` draws one raster onto another at x, y,
over what is there. It assembles a sheet from separately drawn pieces, and
fades a piece by opacity.

The example [`raster-tile.lisp`](../examples/raster-tile.lisp) draws four
16×16 tiles in code, grass, flowers, a path and a stone, and shows them as a
tile map.

## The rendering rules

These are SVG's rules too, so a drawing made here looks as it does in a
browser.

- **Pixels are squares.** Pixel x, y covers x to x+1 and y to y+1, with its
  centre at x+½, y+½. A rectangle from 2 to 6 covers pixels 2, 3, 4 and 5
  exactly.
- **Curves become short lines** after they are transformed, each within 1/8 of
  a pixel of the true curve. So a circle's area is a little under πr², by
  about 2 pixels' worth at radius 10.
- **Colors are stored premultiplied,** each channel scaled by its alpha, as
  browsers store them. A faint pixel's color is coarse: a channel of 9 at a
  quarter alpha reads back as 8.
- **Strokes are outlines.** A stroke is built in path units from the path
  made into short lines: each segment a rectangle, each join and cap its own
  piece. Then the pieces are transformed and filled together, so where they
  overlap a pixel is covered once.
- **Both evaluators draw the same pixels.** Without rotations, skews or arcs,
  the compiled and reference evaluators give exactly equal pixels, strokes
  included; round joins and caps are drawn without `sin` or `cos`. With
  rotations, skews or arcs, `sin` and `cos` may round differently, and a
  channel may differ by one.

## Speed and bounds

On this project's test machine a 32×32 anti-aliased tile takes about 4 ms
compiled and 5 ms in the reference evaluator; a crisp one about 1 and 2 ms. A
256×256 sheet takes about 0.6 s compiled and 0.9 s in the reference
evaluator.

A path has at most 65536 commands, and at most 262144 points once its curves
are made into lines; a raster is at most 4096 pixels a side and 4194304 in
all. Each bound is checked before anything is allocated or drawn.

## Session images

A raster, a path and a transform are ordinary data and save in a session
image. An image made by `raster->image` is a graphics handle, and a session
holding one refuses to save, as for every image (chapter 5). After a restore,
convert the raster again.
