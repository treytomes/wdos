# Accepted Track I11 Tiled contract

This task implements **only this subset**, not a general Tiled importer/editor.

| Accepted | Refused |
| --- | --- |
| Finite orthogonal maps, right-down order | Infinite/chunks, other orientations/orders |
| One inline atlas or one relative external TSX | Multiple sets, nested external references, image collections |
| CSV tile layers, base-id matrices and separate H/V/D flags; GID 0 becomes `#f` | Base64/compression, hexagonal rotation bit, transformed empty/invalid GIDs; diagonal transforms on nonsquare tiles |
| One full rectangular atlas, matching map tile size; per-tile class and typed properties | Margin/spacing, partial atlas, animation, per-tile images/collision shapes/probability |
| Map/layer/object ids, names, class (or legacy type), rectangular coordinates | Groups, image layers, shapes, tile objects, rotation, templates |
| String/int/float/bool properties | File/object/color/class properties |
| Explicit harmless editor/version metadata | Unknown elements/attributes, unsupported visible effects |

API: quiet `(require 'tiled)`, `(string->tiled text [source-path])` for
inline maps only, `(tiled-load path)` for inline/external maps,
`(tiled-ref datum key [default])` for alist fields, and
`(tiled-layer-matrix layer)` for a fresh vector of copied row vectors.
Normalized data is caller-owned mutable plain alists/vectors, not a branded
validation capability. Do not mutate data and then assume it remains validated.
No ports/graphics resources occur in the result; it can be session-image data.

Map fields: `kind` = `map`, `format` = 1, `source`, `id` (default 0),
`name`, `class`, `properties`, `width`, `height`, `tilewidth`, `tileheight`,
`tileset`, `layers`. Tileset fields: `kind`, `source`, `firstgid`, `name`,
`class`, `properties`, `tilewidth`, `tileheight`, `tilecount`, `columns`,
`image`, `image-width`, `image-height`, `tiles`.
`tiles` is a list of descriptors with `kind: tile`, local zero-based `id`,
`class` and `properties`; tiles without explicit metadata are absent. Duplicate
or out-of-range ids, conflicting class/type, unknown attributes and visual
children are refused. Collision booleans are application-defined properties,
not automatic graphics colliders. The independent `lisp-wdos/games/jrpg` project
uses `solid` and `water` booleans, plus rectangular sign/spawn object tags.
Per-tile metadata is bounded by the declared tilecount and the existing
64-properties-per-owner, name/value and XML/file budgets.

Layers retain source order and common
`kind` (`layer` or `objectgroup`), `id`, `name`, `class`, `properties`,
`x`, `y`, `offsetx`, `offsety` (the supported values are zero).
Tile layers add `width`, `height`, `matrix`, `transforms`; object layers add `objects` and
`draworder` (`topdown`).
Objects retain `kind`, `id`, `name`, `class`, `properties`, `x`, `y`,
`width`, `height`. Properties are `(name type value)` triples, in source order,
with type symbols `string`, `int`, `float`, `bool`; names are unique per owner.

`matrix` contains local zero-based base ids (or `#f`). `transforms` is a matching
row-vector matrix of masks 0..7: horizontal=4, vertical=2, diagonal=1.
TMX GID bits 0x80000000/0x40000000/0x20000000 encode these; strip them before
checking the base GID. Apply the diagonal x/y swap first, then H/V. Clockwise
quarter-turns are masks 5/6/3 for 90°/180°/270°. The 0x10000000 hexagonal bit,
transformed empty cells and nonsquare diagonal transforms are refused.
`tiled-layer-matrix` copies base ids only. F6 does not apply transforms; consumers
must build oriented images/render indices rather than silently drop flags.
The independent JRPG caches all eight orientations and uses base ids for
collision. Object `rotation` remains zero-only; this is tile-layer support.

Bounds: 262144 Unicode scalars for string input; **262144 UTF8 bytes per file**.
Ordinary binary input ports read at most4096 bytes per call, at most262145 bytes
including the overflow probe, and close on return/unwind. Strict incremental
UTF8 decoding refuses invalid/overlong/truncated sequences and surrogate scalars.
Binary ports avoid the reference evaluator's eager whole-file text reader.
XML's own bounds also apply.
At most two files, never recursive resolution. Map/layer axes 1..4096,
**16384 total tile cells across all layers**, 32 layers, 256 total objects,
64 properties per owner, names/classes 256 scalars and string values 2048.
Integers use signed decimal digits within +/-2147483647; coordinates and float
properties use signed decimal notation (no exponent) within +/-1048576.
Coordinates must be finite; rectangle sizes nonnegative. Ids are positive
(optional map id defaults 0); layer ids and object ids are separately unique across the map.
Tile axes 1..4096; atlas axes 1..4096, <=4194304 pixels and <=16384 tiles.
The full atlas dimensions must divide by tile size and exactly match columns
and tilecount. Base global ids/firstgid stay below 268435456; H/V/D flags
are stored separately and the fourth (hexagonal) flag is refused.
Tile-layer dimensions must equal the map.

Paths: max 512 scalars, each original component <=255 UTF8 bytes, validated
**before** dropping dot components. Case and literal embedded `~` are retained;
leading `~`/`~/` expand to virtual `/home`. Relative entry paths use cwd;
relative TSX/image paths use the containing file's directory. `.`/`..` and
absolute virtual paths retain ordinary VFS root-clamping semantics: this is
not a confined project sandbox. Native drive/UNC/backslash paths, URLs (colon),
query/fragment syntax, controls/NUL, invalid Unicode and canonical `/dev` paths
are refused, including traversal aliases to devices. `/home` is always virtual,
never a native home path. Missing files/provider errors propagate. Metadata
image paths are resolved/validated but **never opened**; metadata dimensions
cannot prove a later image decode matches. Caller must verify actual dimensions.

Reading never changes cwd, writes content, fetches entities/network, loads Lisp,
acquires displays, decodes images or draws. `string->tiled` refuses external
TSX without reading. File contents are not an atomic multi-file snapshot.
Visibility must be 1, opacity 1, offsets/x/y 0, parallax 1; tint/background and
nondefault render features fail. Version/tiledversion, next ids, editor settings
(only `editorsettings` with `chunksize`/`export` attributes), and tileset
`objectalignment="unspecified"` may be ignored. This explicit list is the entire
ignored metadata contract; no arbitrary unknown child is silently discarded.

The guarded `tiled-map.lisp` example separates loading from rendering and feeds
the copied matrix to existing F6 `set-tile-map!`. Caller owns image/set/display
lifetimes. The example owns a `make-display 'tile` plane, installs it in unused
slot0, then uninstalls/releases it and its image/set; no borrowed mode reserve
is left behind. Caller reserves are refused, never erased. Cleanup attempts
every owned dependency, retries uninstall once for a one-shot refusal, and
reports failures; persistent host refusal cannot guarantee cleanup.
F6's individual map transaction is atomic; setup and cleanup are not
a multi-operation transaction. Tests: `npm run paces -- --module tiled`.
The largest bounds are paced in the compiled VM; the reference evaluator's
unchanged time/replay budgets may refuse long work below the data maxima.

## Validation (2026-12-18)

### JRPG tile rotation extension

The standard H/V/D extension passed 19 `tiled` checks in both evaluators.
The independent JRPG passed 53/53 CLI and both-evaluator model/asset checks;
its compiled synthetic-host test verified rotated path and junction edge
pixels, all 1024 cells, tagged sign, movement/restart and two clean runs.
The compiled `graphics --check I11` example, all 31 `pwa` checks, typecheck
and regenerated glossary/extension metadata, shell and site also passed.
This does not certify physical rendering/input/audio or a new full suite.

### JRPG per-tile metadata extension

The later per-tile class/properties extension passed all 17 `tiled` checks
(both evaluators), the compiled `graphics --check I11` example, all 31 `pwa`
checks, typecheck and regenerated glossary/extension metadata, shell and site.
The independent JRPG additionally passed 41/41 model/asset checks in the CLI and
both evaluators. Its compiled synthetic-canvas/keyboard test installed 1024 cells,
opened the tagged sign/message, moved/restarted at the tagged spawn and verified
two clean runs. These are scoped tests, not a new unfiltered full-suite run or
physical input/rendering/audio acceptance.

### Original loader integration

Isolated branch based on exact validated I10 commit
`6ca7e533947097362777e326e427e88cf4f41109`.

| Actual check | Result |
| --- | --- |
| `npm run paces -- --module tiled` | 15 passed, both actual VMs; compiled large bounds/image roundtrip |
| Full `graphics`, `xml`, `application` modules | 152 / 17 / 25 passed, no skips |
| `graphics --check I11` | 1 passed: twice-successful owned native map, unused slot/no resources, caller-owned busy preservation, actual bitmap quota, install/cleanup refusal |
| `pwa` | 31 passed |
| `wasm --check documentation`, `wasm --check heap` | 5 / 5 passed |
| `cog-kernel --check "console staging scratch"` | 1 passed |
| `vscode-ext` | 2 passed |
| Compiler rebuild/check, typecheck, atlas/check, glossary/extension metadata checks, shell/site | Passed |

The new authoritative suite is `tests/tiled/` and `tools/paces-tiled.mjs`.
It seeds owned inline/external fixtures, instruments VFS opens/closes to detect
leaks before the next read and any attempted content writes, injects read/close
refusals, verifies strict UTF8 across chunk boundaries, tests inclusive/over
bounds and refuses malformed/unsupported features. Image paths are deliberately
not opened. Existing F6 image-root refusal tests remain unchanged; Tiled plain
data additionally passes a real compiled session-image roundtrip.
The validated baseline's full68-module run is historical only; no new
unfiltered full-suite claim or physical browser/Tauri certification is made.
One concurrent development run returned an incomplete compiled transcript for
the relative-path check. The focused reproduction and final serial15-check
suite passed unchanged; the cause was not established. There are no automatic
retries or widened budgets/assertions in this suite.

### Parent-review lifecycle correction

The first commit's example used a borrowed tile display and set its mode off.
That retained a hidden reserve: a second run refused, and the old quota check
could mislabel that busy refusal as quota. Parent review identified this defect;
the original lifecycle assertion was not adequate evidence.

The separate fix uses owned display installation/uninstallation/release.
The corrected compiled check runs twice and checks `display-slot-unused? 0`
and zero display/image/set entries after each run. A caller-owned installed
pixel plane survives the busy refusal and is explicitly cleaned up by its
caller. Bitmap `room` instrumentation proves the atlas allocation actually
reaches quota from an unused slot and preserves all64 caller images. Injected
install refusal and one-shot uninstall refusal verify partial-resource cleanup
and failure reporting. Assertions and VM/replay/fuel budgets were not widened.

Correction validation: full graphics152, latest focused I11 graphics1,
Tiled15 (both actual evaluators), PWA31, typecheck, atlas, shell and site passed.
No second unfiltered suite was run for this narrow lifecycle correction.
