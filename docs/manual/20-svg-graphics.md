# 20. SVG graphics

## Viewing SVG documents

Use the existing document viewer:

```lisp
(view "/usr/images/jrpg-tiles.svg")
```

The compiled graphical preview supports Fit/100%/200%, Open, arrows/wheel pan
and Escape/Quit, with no file writes or source evaluation. It requires unused
layers0/1 and a free input owner, and reports SVG subset/render refusals.
Headless/redirected output remains source text; graphical `more` nesting refuses.
See [SVG in the same viewer](03-files-and-directories.md#svg-in-the-same-viewer)
for lifetime, size and cleanup rules.

## Tiled maps

`(require 'tiled)` quietly adds an XML-backed TMX/TSX **data** loader.
`(tiled-load "/home/Maps/World.tmx")` reads a finite orthogonal/right-down map
with CSV tile layers and one atlas tileset, inline or one external TSX.
`(string->tiled text [source-path])` accepts inline sets only, without I/O.
Neither entry changes cwd, writes, decodes images or acquires graphics.

```lisp
(require 'tiled)
(define world (tiled-load "~/Maps/World.tmx"))
(define ground (car (tiled-ref world 'layers)))
(tiled-layer-matrix ground) ; fresh copied vectors, ready for set-tile-map!
```

Global GID 0 becomes `#f`; valid nonzero GIDs become zero-based local atlas
indices after stripping H/V/D flags and subtracting `firstgid`. Layer
dimensions must equal the map. `tiled-ref` reads plain alist fields (missing
fields return `#f` or an optional default). Map fields include `width`,
`height`, `tilewidth`, `tileheight`, `tileset`, `layers`, `name`, `class`,
`id`, `source`, `properties`, `kind` and `format` (1). Tile layers carry
`matrix` and `transforms`; object layers carry `objects` and `draworder` (`topdown`).
Layers retain supported zero `x`, `y`, `offsetx`, `offsety`.
Rectangular objects carry ids/names,
class or legacy type, x/y/width/height and properties. Properties are ordered
`(name type value)` triples; types are `string`, `int`, `float`, `bool`.
Data is caller-owned and mutable; mutation does not preserve validation.
It contains no live resources and can be image data.
Tileset fields are `kind` (`tileset`), `source` (TMX or TSX), `firstgid`,
`name`, `class`, `properties`, `tilewidth`, `tileheight`, `tilecount`, `columns`,
`image` (resolved virtual path), `image-width`, `image-height`, `tiles`.
`tiles` contains explicit per-tile descriptors (`kind` = `tile`, local
zero-based `id`, `class`, `properties`). Typed booleans such as `solid` may
drive game collision; the loader only returns metadata, not colliders.
Duplicate/out-of-range tile ids and conflicting class/type are refused.
Per-tile images, animation, collision shapes and probability remain unsupported.
The `transforms` field is a row-vector matrix of flag masks 0..7:
horizontal = 4, vertical = 2, diagonal x/y swap = 1. Apply diagonal first,
then horizontal and vertical. For square tiles, clockwise quarter-turns use
flags 5 (90°), 6 (180°), 3 (270°). The TMX stores these as the standard high
GID bits, not an object `rotation` or custom tile property. Diagonal transforms
on nonsquare tiles, transformed empty GIDs and the hexagonal rotation bit fail.
The base matrix deliberately remains suitable for collision/property lookup.
`tiled-layer-matrix` copies base ids only; F6 does not interpret `transforms`.
Callers must build transformed artwork and render indices, as the independent
JRPG does with a cached atlas. The finite `tiled-map` example uses no transforms.
Layer ids and object ids have separate uniqueness namespaces. Object coordinates
are source pixels, not tile indices; this loader performs no screen scaling.

Supported atlases have zero margin/spacing, matching tile sizes, exact full
rectangular tilecount/columns and declared image dimensions. Image paths are
metadata only: the caller must check actual loaded dimensions. Infinite maps,
chunks, base64/compression, other orientations/orders, multiple sets, image
collections, animation, groups/image layers, shapes, tile objects, templates,
rotation, nondefault visibility/opacity/offset/parallax, tint and background
are explicitly refused. Unknown features fail; only stated editor metadata is
ignored. See the complete accepted feature matrix and field schema in
[`docs/tiled.md`](https://github.com/treytomes/wdos/blob/main/docs/tiled.md).
Ignored metadata is limited to version/tiledversion, next ids,
`editorsettings` with `chunksize` (width/height) and `export` (target/format),
and tileset `objectalignment="unspecified"`. These do not cause exports or reads.

Bounds: 262144 scalars for string input, 262144 UTF8 bytes per file (strict
incremental binary-port decoding, <=4096 bytes/read and one overflow probe),
at most two files, 32 layers, axes <=4096,
16384 **total** tile cells, 256 objects, 64 properties per owner, 256-scalar
names/classes and 2048-scalar string values. Decimal integer properties are
within +/-2147483647; decimal float/coordinates within +/-1048576 (no exponent).
Atlas axes <=4096, <=4194304 pixels, <=16384 tiles. Ports close on return/unwind.
A provider close refusal propagates; the loader does not retry it. Ordinary Host
teardown may close remaining descriptors; there is no atomic snapshot promise.

Entry paths resolve from cwd; TSX and image metadata resolve from the file
containing the reference. Paths keep case and leading `~` semantics, use
ordinary VFS `.`/`..`/root-clamping rules, and may be absolute virtual paths.
This is not a project sandbox. Before effects, paths are limited to 512 scalars
and original components to 255 UTF8 bytes; controls/NUL/invalid Unicode,
backslashes, drive/UNC names, colons/URLs, queries/fragments and canonical
`/dev` aliases are refused. No XML entity/network fetch occurs.

`(load "/usr/examples/tiled-map.lisp")` is quiet;
`(run-file "/usr/examples/tiled-map.lisp")` explicitly runs one finite frame on
unused layer0, loading the owned SVG atlas and applying the copied matrix to a
real F6 map. It creates an owned tile display, installs it in slot0, then
uninstalls/releases that plane and releases its image/set on return or unwind.
The slot is unused afterward, including hidden reserves, so repeated runs work.
It refuses caller-owned active/hidden reserves without clearing or releasing them.
Caller owns lifetimes; F6 map commit is individually atomic, not the whole
setup/cleanup. The compiled native graphics harness verifies the example;
physical rendering is not certified. Tests: `npm run paces -- --module tiled`
and `npm run paces -- --module graphics --check I11`.
The largest data bounds are tested in the compiled VM; reference time/replay
limits remain unchanged and can refuse long work below those maxima.
Cleanup attempts all owned dependencies even after an earlier refusal. It
retries an uninstall once to handle a one-shot deferred cleanup barrier, then
reports the first refusal. Persistent host failures cannot guarantee cleanup.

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
`jrpg-tiles.svg` holds four 16×16 ground tiles, grass, water, a path and a
tree, saved as Inkscape saves; `slime-walk.svg` holds a slime's four walk
frames as layers, over a shared shadow.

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

## Drawing

`(svg-render doc width height option ...)` draws a validated document into a
fresh raster of width by height pixels, with the raster library (chapter 19).
`(svg->image doc width height option ...)` makes an image of it, for
`draw-image`, sprites and tile sets. Release that image with `release-image!`.

```lisp
> (require 'svg)
> (define (rgba c) (list (color-red c) (color-green c) (color-blue c) (color-alpha c)))
> (define sheet (svg-load "/usr/images/jrpg-tiles.svg"))
> (define r (svg-render sheet 64 16))
> (rgba (raster-pixel r 0 0))
(68 170 34 255)
> (rgba (raster-pixel r 17 1))
(42 111 219 255)
```

Drawing is load-time work, like the raster library's: render a sheet or a
character's frames once when a program starts, keep the images, and draw
those each frame.

- **The viewBox fills the pixels** as `preserveAspectRatio` says. With the
  default, `xMidYMid meet`, a drawing keeps its shape and is centred, leaving
  transparent bands at the sides if the shapes differ; `slice` fills and cuts
  off the overflow, and `none` stretches.
- **Styles pass down.** A group's `fill`, `stroke` and the other inherited
  properties apply to what is in it unless a child sets its own, and
  `currentColor` is the `color` the element has.
- **Group opacity** draws the group on its own and then blends it once, as
  SVG says, so shapes inside a half-transparent group do not show through
  each other.
- **`crispEdges`** draws an element with hard edges and exact colors, as
  `'crisp #t` does.
- Fill is drawn before stroke, and elements in document order.

### One element: `'id`

`'id "name"` draws only the element with that id: the groups around it still
apply their transforms and styles, and everything beside it is left out. An
Inkscape layer is a group with an id, so one file can hold a character's
frames as layers. Inkscape hides all layers but one with `display:none`;
`'id` shows the element it picks, and the groups around it, even when hidden.
What is inside it keeps its own `display` and `visibility`.

```lisp
> (require 'svg)
> (define slime (svg-load "/usr/images/slime-walk.svg"))
> (define (drawn? r x y) (> (color-alpha (raster-pixel r x y)) 0))
> (define whole (svg-render slime 16 16))
> (define walk-3 (svg-render slime 16 16 'id "walk-3"))
> (list (drawn? whole 8 3) (drawn? whole 8 15))
(#f #t)
> (list (drawn? walk-3 8 3) (drawn? walk-3 8 15))
(#t #f)
```

The whole drawing shows walk 1 over the shadow. Walk 3 alone, though hidden
in the file, stands a pixel taller, and has no shadow under it.

### One region: `'view-box`

`'view-box x y width height` draws that region instead of the document's
viewBox, for a sheet laid out on a grid:

```lisp
(svg->image sheet 32 32 'view-box 16 0 16 16)   ; the water tile, at 32x32
```

A whole sheet rendered once suits a tile set as it is: `make-tile-set` takes
the image and the tile size.

### Tile seams

An edge that falls part way across a pixel leaves that pixel part covered,
and tiles laid side by side then show faint lines where they meet. To keep
ground tiles seamless:

- render at a whole multiple of the viewBox, so 16 user units become 16, 32
  or 48 pixels and tile edges stay on pixel edges;
- give each ground tile a background that fills it edge to edge;
- or draw the tile with `shape-rendering="crispEdges"`.

Each tile in `jrpg-tiles.svg` has a full background drawn with `crispEdges`,
and the examples render it at twice its size. The examples
[`svg-tiles.lisp`](../examples/svg-tiles.lisp), which renders the sheet into a
tile set and shows it as a map, and
[`svg-sprites.lisp`](../examples/svg-sprites.lisp), which renders the slime's
frames by id into sprites and walks them across the screen, show them at
work. [`jrpg-scene.lisp`](../examples/jrpg-scene.lisp) puts the two together:
the map on layer 2, the slime walking the path on layer 1, and a transparent
console-UI text plane on layer 0, in front, every
picture rendered once before the first frame. Its 20×10 map uses 64×64 tiles
rendered directly from SVG, with a matching 64×64 slime. The full map is
1280×640 pixels. A smooth pixel camera follows the interpolated player position,
clamped to the exact map edges. A viewport larger than the map pins that axis
to zero. Tiles are neither scaled down nor removed from the stored world.

In a fresh compiled session with layers 0, 1 and 2 unused, run:

```lisp
(run-file "/usr/examples/jrpg-scene.lisp")
```

A **Loading JRPG scene** panel appears before sound/SVG preparation. It keeps
the latest twelve stage messages: sound recipes, graphics library, terrain,
water/grid, four slime frames, shadow, sign and scene installation. Each update
is flushed and gets a display frame before the next expensive step. It uses the
owned text layer, not the caller's console or a second event reader.
The normal menu/status UI replaces it when ready. **Escape cancels loading at a
stage boundary** and releases partial resources; it does not queue an exit into
the next run. Host+C can interrupt the current CPU stage, and Abort also cleans up.
Quiet `load` remains silent; the finite smoke test has no loading panel.

Use the **arrow keys** to move in smooth 160ms tile steps. Holding a key continues
immediately into the next step without waiting for operating-system repeat;
releasing it finishes the current step. Slime animation continues through moves.
Grass and paths are walkable; water, trees and map edges block movement.
The camera follows horizontally and vertically in drawable CSS pixels, without
tile-sized jumps. The bottom status bar shows zero-based world tile position,
rounded camera pixel origin and a controls hint.
The slime animates in place when idle; it no longer walks automatically.
The footer's **Face:L/R/U/D** indicator follows move/blocked attempts. The slime
briefly flashes a warm tint on blocked movement. Interaction hints appear only
when standing in reach, not while stepping or far from the sign.
Water alternates normal and horizontally reflected tiles every 400ms from a
cached two-row atlas. No new image is rendered or uploaded during play.
The dirt path has only horizontal edging, so its outline no longer spills
brown ink into the neighbouring water tile.

A wooden sign is one tile below the starting position. It is a solid entity
with a small ground collider around its post, not an impassable whole tile.
The slime can stand behind its overhead board, as well as beside or in front
of it, but a step that crosses the post is blocked—even if both tile endpoints
are clear. Walk around it instead. Sprite Y sorting gives the correct overlap
when standing behind or in front.

Press **Space** while standing nearby to **touch** the sign and open the shared
**Trail sign** dialog. Cardinal neighboring tiles and the clear space behind
the board are in reach; diagonal or distant positions are not. Finish a step
before touching. Escape or OK dismisses the
dialog without quitting; movement and animation pause while it is open.

**View → Pause animation** (or **P**) pauses animation and movement.
**View → Tile grid** (or **G**) switches to an already-rendered gridded tile set;
it does not modify collision or allocate new images during play.

Click **File**
then **Exit**, or press **F10** (or **Alt+F**) followed by **Enter**, to quit.
**Alt+V** opens View. Opening any menu pauses movement and animation; closing
it resumes without catching up, respecting the separate pause setting.
Pause freezes water as well as the slime. Ordinary steps repaint only the
status row; menus and dialogs repaint their own damaged rectangles rather than
restaging the whole text plane. Layout clears old hidden footer backing only on
initialization/resize. The map uses `set-tile-origin!` with the negative camera
offset, and every entity uses the same offset. Camera motion does not rebuild
the map; only the cached water phase changes its stored tile indices.

**F1** or **Help → Controls** opens a small controls dialog in the existing loop.
It freezes play and Escape closes Help without exiting the scene.
**F2** or **File → Restart** resets the player, camera, animation, water phase
and gameplay pause without reloading SVGs, images or sound clips. Grid and sound
preferences are kept. Old held-arrow repeats cannot resume movement until a
release or fresh press.

The repository's `tools/browser/jrpg-acceptance.md` is a short actual-app check
card. Automated worker/native-renderer/recording-audio checks are not a claim
that physical app, keyboard or speaker acceptance has been performed.
**Escape** closes an open menu, or exits the scene when no menu is open.
The shared `console-ui` loop owns keyboard/pointer input without acquiring a
restoring console screen, so the graphics remain visible. Resize and recovery
dismiss the menu. Exit restores input and releases all three owned display planes
and their graphics. Loading the file alone is quiet. For a short
test in either evaluator, load it and call `(demo-jrpg-scene 10)`; this finite
mode runs the original finite path animation with 32-pixel artwork scaled to
the same 64-pixel geometry, without interactive UI. The reference
evaluator's replay journal cannot sustain the full-resolution continuous version.

### Optional sound feedback

The demo quietly prepares three bundled `.sfx` recipes with `sfx-load` and
`sfx->clip` once per run. Frequent events reuse these immutable clips rather
than reading or synthesizing in the animation loop:

| Event | Recipe | Playback gain |
| --- | --- | --- |
| Accepted step | `/usr/sounds/wall.sfx` | 0.004 |
| Blocked movement | `/usr/sounds/wall.sfx` | 0.012 |
| Touch the sign | `/usr/sounds/pickup.sfx` | 0.02 |
| Pause/grid/unmute command | `/usr/sounds/rotate.sfx` | 0.006 |

**View → Sound effects** or **M** mutes this run. In a browser, genuinely click
**Enable sound** before playing; Tauri normally enables sound at startup.
The demo never enables sound or plays a startup test. Blocked/suspended/missing
audio skips the current cue, with no queue or later replay. The footer shows
`Sound on/off/locked/sleep/n/a`; missing recipes show `assets` and a refused
device shows `error`. Refusal disables effects, not gameplay.

One tracked voice belongs to the demo. New cues replace only that voice; rapid
step/bump events are throttled to100ms, while explicit sign/UI actions have
priority. Menus, pause, recovery, mute and exit stop owned playback; pause/grid
commands can then acknowledge the action with their short UI cue. Other
programs' voices are not stopped. The finite smoke test stays silent.
See [chapter 14](14-finite-audio.md#playing-sfx-files) for the data format and
custom authoring; Bfxr is optional and is not a playback dependency.

### Same pixels everywhere

Rendering is the raster library's, so its rules hold here: without rotations,
skews or arcs both evaluators draw exactly the same pixels, and with them a
channel may differ by one. A `circle`, an `ellipse` and a rounded `rect` are
drawn with arcs.

## Bounds

A file is read as XML, so the XML library's bounds apply (chapter 18): at most
1048576 characters, 64 levels and 65536 nodes. A document holds at most 65536
path commands, counting a polyline's points, and at most 8 groups with
`opacity` nested inside each other. Each is checked as the file is read.
