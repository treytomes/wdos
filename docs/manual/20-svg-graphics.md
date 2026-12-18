# 20. SVG graphics

`(require 'svg)` reads standard SVG files, as Inkscape and other editors save
them, and checks them against a stated subset of SVG. What it gives back is
ordinary list data, as `(require 'sfx)` does for sound effects (chapter 14).
Draw your tiles and characters in an editor, save them as SVG, and load them
here.

## Loading

```lisp
> (require 'svg)
> (define sheet (svg-load "/usr/images/jrpg-tiles.svg"))
> (list-ref sheet 2)
(view-box 0 0 64 16)
> (map (lambda (layer) (cdr (assq 'id (cadr layer)))) (cddr (list-ref sheet 4)))
("grass" "water" "path" "tree")
```

- `(svg-load path)` reads a file and validates it.
- `(string->svg text)` does the same with text.
- `(svg-validate sxml)` validates a document you read with `xml-read`
  (chapter 18). Read it with the SVG namespace mapped to `svg`, as
  `string->svg` does: `'((svg . "http://www.w3.org/2000/svg"))`.

`/usr/images` holds sample drawings, read-only, as `/usr/sounds` holds sounds.
Its first is `jrpg-tiles.svg`: four 16×16 ground tiles, grass, water, a path
and a tree, saved as Inkscape saves.

## The normalized document

A validated document is a list:

```lisp
> (require 'svg)
> (define tile (string->svg "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path d='m 2,14 h 12 v -4 z' fill='red' style='stroke:blue'/></svg>"))
> (list-ref tile 0)
wdos-svg
> (list-ref tile 2)
(view-box 0 0 16 16)
> (list-ref tile 3)
(preserve-aspect-ratio x-mid y-mid meet)
> (cdr (assq 'd (cadr (list-ref tile 4))))
((M 2 14) (L 14 14) (L 14 10) (Z))
> (map car (cdr (assq 'style (cadr (list-ref tile 4)))))
(fill stroke)
```

- It starts `(wdos-svg (format . 1) (view-box x y width height)
  (preserve-aspect-ratio ...)`, and the drawing follows.
- **Each element is `(kind fields child ...)`.** `fields` is a list of
  `(name . value)` pairs. Groups (`g`) hold their children; shapes have none.
  The tree is kept as written: a `circle` stays a circle, and ids stay, so a
  program can find a frame by its id or change a radius.
- **Path data is absolute and explicit,** in the raster library's form
  (chapter 19). `h` and `v` become `L`, `s` and `t` become `C` and `Q` with
  their reflected control points, and relative commands become absolute.
- **Styles are merged.** The `style` attribute and attributes such as
  `fill="red"` become one `style` list for each element. The `style` attribute
  wins, as CSS says. What a group's style passes to its children is worked out
  when drawing, so recoloring a group recolors what is in it.
- **Values are parsed.** Lengths are numbers, colors are color records,
  `transform` is the raster library's six-number matrix, and `fill` and
  `stroke` may also be `none` or `current-color`.
- The root `svg` element's own id, transform and style, if it has any, make
  it a group around the drawing.

A document is plain data, so it saves in a session image, and a program can
change it before drawing. A palette swap is a function over the list.
Validation builds new lists and never changes what it was given.

## The subset

**The document.** The root is `svg` in the SVG namespace, and `viewBox` is
required, since it is what maps the drawing onto pixels. The root's `width`
and `height` are ignored, whatever their units. `preserveAspectRatio` takes
all nine alignments with `meet` or `slice`, and `none`. Inside the drawing, a
length is a number of user units; `px` means the same, and any other unit or
a percentage is refused.

**Elements.**

| Treatment | Elements |
| --- | --- |
| Drawn | `g`, `path`, `rect` (with `rx` and `ry`), `circle`, `ellipse`, `line`, `polyline`, `polygon` |
| Accepted, drawing nothing | `defs`, `title`, `desc`, `metadata`, and any element outside the SVG namespace, such as Inkscape's `sodipodi:namedview` |
| Refused, except unused inside `defs` | `text`, `tspan`, `image`, `use`, `symbol`, `linearGradient`, `radialGradient`, `pattern`, `clipPath`, `mask`, `filter`, `marker`, `switch`, `a`, a nested `svg` |
| Always refused | `script`, `style`, `foreignObject` and animation elements |

Inkscape leaves unused gradients in `defs`, so those are accepted; a
reference to one, such as `fill="url(#g1)"`, is refused.

**Properties.**

| Property | Accepted |
| --- | --- |
| `fill`, `stroke` | a color, `none` or `currentColor` (with `color`) |
| `fill-opacity`, `stroke-opacity`, `opacity` | 0 to 1, or a percentage |
| `fill-rule` | `nonzero`, `evenodd` |
| `stroke-width`, `stroke-miterlimit` | a number; a miter limit of at least 1 |
| `stroke-linejoin` | `miter`, `round`, `bevel` |
| `stroke-linecap` | `butt`, `round`, `square` |
| `display`, `visibility` | `none` and `hidden` hide an element |
| `shape-rendering` | `crispEdges` for hard edges; other values are smooth |
| `transform` | `matrix`, `translate`, `scale`, `rotate` (with a centre), `skewX`, `skewY` |

Colors are `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()` and `rgba()`
(numbers or percentages), the CSS color names and `transparent`.

- **Initial values are always accepted.** Inkscape writes
  `stroke-dasharray:none` and `filter:none` on nearly everything. Those
  properties are outside the subset, but at their initial value they change
  nothing, so they pass; any other value is refused.
- **Properties for features outside the subset are ignored:** fonts, text
  layout, gradient stops, and editor properties such as
  `-inkscape-font-specification`.
- A property value of `inherit` adds nothing, since the drawing inherits
  anyway.

## Refusals

Anything outside the subset is refused when the file is read, with a message
that names what was refused and the element it was found on:

```lisp
> (require 'svg)
> (define (try text) (guard (e (#t (error-object-message e))) (string->svg text)))
> (try "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 8 8'><text id='title'>Slime</text></svg>")
"svg-validate: text is not in the subset (text \"title\")"
> (try "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 8 8'><rect id='sky' fill='url(#blue)'/></svg>")
"svg-validate: paint servers (gradients and patterns, url(...)) are not in the subset: (rect \"sky\")"
> (try "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 8 8'><path d='M 0,0 L 4'/></svg>")
"svg-validate: path data: expected a number at character 10 (path)"
> (try "<svg xmlns='http://www.w3.org/2000/svg'><rect width='8' height='8'/></svg>")
"svg-validate: viewBox is required: it maps the drawing onto the pixels (svg)"
```

So holding a validated document means it will draw: every refusal has
already happened. In Inkscape, convert text to paths (Path, Object to Path)
before saving, and keep fills to flat colors.

The example [`svg-validate.lisp`](../examples/svg-validate.lisp) prints a
normalized tile and a caught refusal.

## Bounds

A file is read as XML, so the XML library's bounds apply (chapter 18): at most
1048576 characters, 64 levels and 65536 nodes. A document holds at most 65536
path commands, counting a polyline's points, and at most 8 groups with
`opacity` nested inside each other. Each is checked as the file is read.
