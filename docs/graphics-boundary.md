# Track F graphics boundary

**Implemented:** the console core and F2/F3 borrowed layers, solid colors/alpha,
program text and native pixel drawing, in both evaluators.
**F4:** owned immutable bitmap snapshots, PNG file loading/saving, explicit
release and batched drawing.
**F5:** owned sprites, retained bitmap dependencies and native SpriteDisplay.
**F6:** retained tile sets/maps and narrow CPU image composition.
**F7:** owned displays and portable CPU source captures with explicit release,
independent sizing and installation. The full contract is in manual12.
The console API in [console.md](console.md), frame/time APIs and CSS page-size
query are already available. None of the work below blocks prompt styling,
positioned text, raw CP437 cells or foreground/background colors.

## Boundary

### F7 additions (ABI26 unchanged)

Owned IDs occupy0x10000000..0x1fffffff; borrowed IDs are below0x10000000. Other
F4/F5/F6 ranges are unchanged; owned IDs never reuse across Hosts. Canonical
`<owned-display>` records are distinct from borrowed `<display>` records; both
are refused by session writer/reader, live or stale.

Graphics12 carries500 create(mode,zero ID),501 size(two u32),502 independent
resize(two u32),503 install(u32 slot),504 uninstall(empty),505 release(empty).
Private506 returns source preflight status0 ready/1 size/2 font/3 image-or-raster
limits;507 queries whether a non-console slot is off with no hidden/owned reserve.
Both are bounded synchronous queries without raster output allocation.
These are synchronous barriers. Drawing resolves owned authority or borrowed
generation without changing graphics13/14 envelopes or F2–F6 batching counts.
Owned image-region204 invokes portable capture. Public source consumers create
and unwind temporary snapshots through this route before existing bitmap APIs.
Snapshots, not mutable live display references, avoid backing dependency cycles.

Sixteen entries include released reserves. Conservative32MiB CPU/128MiB total
backing reservations count independent/installed/hidden/released resources.
Capture/crop staging is at most two16MiB planes; axes/area and16Mp raster visits
preflight before allocation. CPU text requires an exact8x12 CP437 atlas
(<=65536 pixels); tile/sprite inputs require actual CPU bytes. Missing native
canvas is not a portable capture refusal; missing CPU font/image data is.

Install validates source/single reserve, protected destination, dimensions and
quota before attachment effects. Native manager install lays out before replacing
its reserve. Uninstall preserves other mode reserves. Independent resize refuses
installed/hidden-reserved objects. Owned handles survive mode-away; borrowed
generations do not. Release invalidates owned aliases; existing reserves retain
backing until replacement/reset. Teardown drops dependencies before bitmap reset;
guarded errors/refused restore retain committed resources. Reference budgets
remain256 calls/1MiB. Frame/console/input/port/audio policies are unchanged.

- Graphics uses syscall **31**, introduced in ABI **23** and unchanged in the
  current ABI **26**, not a file device or a reused slot.
- Keep graphics messages separate from terminal-handle controls, but use the
  same ordered worker/page delivery discipline: bounded asynchronous mutation
  batches, synchronous queries and explicit error barriers.
- Flush before a query, input wait, frame wait and datum completion. `wait-frame`
  drains graphics as well as console work.
- Copy payloads before returning to the VM. Colors cross as validated RGBA
  bytes from the existing standard color record, never JS objects or CSS strings.
- Validate complete envelopes, operations, handle kinds and protected-slot rules
  before applying a batch. Surface backend failures as Lisp conditions.

## First public milestone: layers

The boot-loaded display library exposes the initial layer operations;
`(require 'display)` is harmless:

- `display-layer`, `display-mode`, `set-display-mode!`;
- a display predicate and selected alpha query/setter;
- solid-color query/setter.

Keep Lisp's existing `display` procedure unchanged. Program-owned text drawing
uses cell coordinates and its own `display-dimensions`; `display-size` remains
the CSS page query. F3 uses separate pixel dimensions; F4 adds bitmap images,
F5 adds sprites and F6 adds tiles; generic off-screen displays remain later work.

## Console protection is a prerequisite

- Layer **3** is the console. `display-mode 3` may report `text`, but obtaining
  its graphics handle or changing its mode, alpha, color or contents is refused.
- Never register the console object as a VM-accessible graphics resource.
  Guessed IDs must not bypass that rule.
- Future installation/moving operations must reject destination 3 before
  detaching their source. Trusted bootstrap is distinct from the VM layer API.
- When line input owns the console, temporarily suppress program layers 0–2
  and 4–6 for readability. Retain solid-color 7; suppress non-solid 7 over a
  fresh opaque black backing. This is a renderer presentation override, not a mutation of
  selected alpha or an erasure of program-layer contents. Raw mode/program
  execution restores normal presentation; debugger line input uses the override.

## Implemented: borrowed layer handles

- One registry per VM/renderer binding; no JS objects travel into Lisp.
- Typed opaque wrappers with private IDs and no public field setters use
  canonical library records, avoiding a new Wasm value type. A record's
  name alone does not establish handle identity; ordinary record printing is
  unchanged.
- IDs increase monotonically and are not reused within the VM's lifetime.
  Every request validates the registry entry and its kind.
  Public handle use validates exact positive unsigned32 IDs before packet staging;
  canonical wrappers with malformed fields cannot wrap into a valid attachment.
- A layer handle also identifies its attachment generation. A monotonic
  slot revision at the manager boundary keeps an old handle invalid even
  when the manager later reactivates the same reserved JS display object.
- Repeated queries within the same attachment generation refer to the same
  resource. Mode changes invalidate the old generation before subsequent use.
  Wrappers use ordinary canonical record printing (`#<display>`), without
  changing the printer for other record types.
- Layer-owned displays are borrowed, bounded resources. Dropping a wrapper
  does not release the display. There is no public borrowed-layer release procedure;
  F4's `release-image!` applies only to owned bitmap images.
  The registry keeps at most one entry per program slot, removing obsolete
  entries when a new attachment is queried; IDs never rewind on reset and
  exhaustion of the unsigned 32-bit ID range refuses acquisition.
- A mode swap detaches an attachment, not its reserved backing object.
  The manager retains one display per registered mode per slot, including its
  contents and alpha, for reactivation. Reacquiring a handle cannot revive an
  earlier attachment generation. Reset discards program reserves; console
  layer 3 and its input owner are not generic graphics resources.

## Settled future design: owned resources and release

Bitmap images, sprites and tile sets implement this contract in F4/F5/F6 below.
Remaining off-screen displays exposed by F7 will have
typed opaque handles, not page objects. Those families must adopt explicit
release operations and the following rules before shipping. This section
specifies semantics, **not new public procedure names for the remaining families**.

1. **Ownership is separate from attachment.** An owned handle grants one
   explicit ownership reference. Copies of that Lisp value are aliases, not
   new ownership references. An attachment, a manager reserve and a resource
   dependency each retain their own backing reference. Becoming off-screen,
   removing a sprite from a display or changing a layer mode does not, by
   itself, release an owned handle.
2. **Release invalidates authority immediately.** A successful release consumes
   that ownership reference once and makes every alias of that handle stale.
   Later operations, including a second release, refuse it without effects.
   Backing storage remains usable by existing attachments/dependencies until
   their references are removed; it is disposed exactly once when its last
   reference is gone. A new acquisition, if a family permits one, gets a fresh
   ID/generation and cannot be affected by an old alias. Borrowed layer handles
   cannot be passed to owned release operations, especially not to free the
   console or a manager's reserved display.
3. **Dependencies retain sources.** A sprite retains its image; a tile set
   retains its source image and a tile display retains its tile set. A display
   retains installed sprites. Replacing/removing a dependency releases the old
   reference only after the new reference is validated and retained. Shared
   images are not freed when just one dependent is removed. A dependency on an
   off-screen source follows the same rule. Families must explicitly distinguish
   a copied sample/snapshot from a retained live source. Reject dependency cycles
   before effects; use a directed acyclic backing graph, not a cycle collector.
4. **Reserves are real references, not leaks hidden by detachment.** Ordinary
   layer mode swaps retain their existing bounded reserves. Future installation
   replaces the relevant reserve reference, dropping the displaced one, and
   validates the destination (including protected 3), source and layout before
   changing either attachment. F7 must specify its detach/replacement operations
   consistently: only those operations, reserve replacement/reset and teardown
   remove attachment/reserve references. Explicit owned release alone does not.
5. **Bound allocation before effects.** Each future family must publish finite
   per-VM entry, backing-byte, dimension and pending-payload limits, including
   resources retained only by attachments/dependencies. Count shared backing
   once, but count every retained reference correctly. Reserve quota before
   allocation/decode; exhaustion refuses rather than evicting a live resource
   or wrapping/reusing an ID. IDs/generations must never wrap into old authority.
   Retire released entries without keeping an unbounded tombstone registry.
6. **Failure is not teardown.** Validate a whole request/batch and reserve its
   required capacity before effects. A refused allocation, release, dependency
   change or installation leaves existing handles, references and attachments
   intact; discard provisional storage/reservations. An asynchronous decode or
   upload abandoned on error/interruption must release provisional resources,
   and a late reply from an old VM generation must never publish a handle.
   Ordinary guarded errors do not destroy already committed graphics state.
7. **Teardown is the backstop.** Successful restore, shutdown/reboot or loss of
   the VM/renderer binding invalidates all its handles, cancels provisional work,
   drops owned and attachment/reserve references and disposes the orphaned graph,
   without destroying the console/view's separately owned native resources.
   Dropping the last Lisp alias without explicit release may retain its owned
   reference until teardown: quota exhaustion is an honest refusal, not a reason
   to guess Lisp reachability.

WasmGC supplies no resource finalizer, and JavaScript `FinalizationRegistry`
cannot provide timely or guaranteed collection across the worker/page boundary.
Finalizers may be optional best-effort housekeeping only; no correctness,
capacity guarantee or dependency lifetime may rely on them. A finite registry,
explicit release and deterministic VM teardown make this policy usable without
inventing automatic GC ownership.

## Implemented: F2 session-image behavior

Refuse saving reachable opaque graphics wrappers, including stale wrappers,
through globals, `_`, containers or captured closure state. Do not serialize an
ID that could accidentally refer to a different resource after restore.

Successful session restoration/reboot must invalidate the old graphics registry
and clean up program-layer resources without replacing the console. A refused
restore must leave resources intact. Session save/restore is supported by the
compiled evaluator only; reference graphics calls use the same host boundary,
but the reference evaluator has no session-image API.

The managed-backdrop exception is explicit: successful restore preserves the
**current** solid layer-7 color and alpha while invalidating its old handles.
Non-solid 7 resets to solid black/alpha 1. Reboot uses the normal stack and
normal user initialization; restore does not rerun initialization.
Scripts use the generic setters with ephemeral handles, not a new public setter.
The internal `%console-backdrop-color` contrast getter uses operation 7 under
graphics 31 and allocates no handles; see the recipe and contract in display.md.

## Settled future design: common session-image default

The default for **all future page-owned graphics resources** is the same
refusal: every opaque wrapper reachable from the saved Lisp graph, live,
released or stale, prevents saving. Follow containers, records, closures and
shared/cyclic Lisp structure; do not limit the check to named globals or consult
host liveness to decide whether a wrapper is serializable. A dependent handle
also refuses save even when the source image handle is no longer Lisp-reachable.

Ordinary immutable data/specifications containing no opaque handles may travel
through the existing serializer. Pure image samples represented as ordinary
data are different from a decoded page/device image handle. Saving a path or
sample data does not load, decode, install or reconstruct a graphics resource
on restore; programs may explicitly recreate resources later under the relevant
family's APIs. Do not capture canvas/GPU buffers, native objects, renderer focus,
console screen/history/input ownership, held keys, queues or pending work.

Saving without reachable handles is allowed even if the page still retains
resources. Successful restore discards those resources under the teardown rules,
with the implemented current-solid-backdrop exception above. Validate the
session and file permissions before destructive cleanup: a refused restore
must not release resources, invalidate IDs, detach layers or alter the console.
The existing ordered delivery/error barriers still apply; this is not rollback
of unrelated drawing already delivered before the restore request.

A family that needs persistence/reconstruction beyond this default must state
and test an explicit F4–F7 contract before implementation, including dependencies,
bounds, versioning, failure atomicity and evaluator support. It cannot silently
reinterpret saved IDs or assume that a PNG path reconstructs a resource. Audio's
separate ownership/image design in [audio.md](audio.md) is not governed by this
graphics policy.

## Focused acceptance: shipped console/F2 boundary

- Slot bounds/mode/alpha/color validation and guarded errors in both evaluators.
- Layer-3 refusal on the Lisp surface **and** raw host request path.
- Stale generation rejection, including mode-away/mode-back to a reserved object.
- Ordered mutation/query/frame behavior and posts counted for batched mutations.
- Line/debugger readability without changing selected program alpha/content.
- Save/restore refusal and cleanup without damaging the console or user files.

The common public wrappers and canonical handle/color records load in both
evaluators. Acceptance requires actual manager/layer state, not just matching
procedure names. `tools/paces-graphics.mjs` drives reference and compiled prompts
against `DisplayManager`, `TextDisplay` and recording rendering contexts:

- `public text wrappers draw literal cells and clipped positioned text without
  console state changes` checks cells, RGBA, canonical returned colors, tabs,
  input non-ownership and line/raw presentation in each evaluator.
- `public text wrappers reject arities, types, malformed invisible suffixes and
  invalid handles` checks fake types, protected/wrong-kind/stale handles and
  refusal without drawing a prefix.
- `public text query barriers, atomic failures, bounded batching and images`
  and `require, layers, colors, alpha, guard errors and standard display` check
  delivered state, first-error consumption, frame replay and counted worker posts.
- Raw-host protection, malformed-envelope, attachment-ID and backdrop checks
  exercise the shared host/manager boundary independently of the Lisp wrappers.
- `compiled: image graph refuses borrowed handles through last results and
  closures, live or stale` checks graph roots and save refusal without layer or
  console damage, plus successful ephemeral-handle saving.

`tools/paces-console.mjs` covers terminal state/drawing/input and batch validation;
the `console batching` checks in `tools/paces-cog-kernel.mjs` prove evaluator
ordering and last-result parity. The five `documentation` checks in
`tools/paces-wasm.mjs` verify binding/category/documentation parity, explicitly
recording compiled-only save/restore. Compiled image checks are not claims of a
reference save/restore implementation.

The implemented packet format and public contracts are in
[display.md](display.md#lisp-layers-implemented-f2f3-core). Other
graphics families remain later milestones and must add their own implementation,
resource-limit/lifecycle/dependency and evaluator parity paces. These headless
checks do not establish native-browser raster or later F8 demo acceptance.

## Additive tile transport (F6, ABI26 unchanged)

`Tiles` owns canonical `<tile-set>` authority, not a second renderer. Native
`TileDisplay` remains geometry, scrolling, culling, scaling and draw-order
authority. No preexisting native `TileSet` class exists: the registry entry
supplies its image and immutable tile size. Owned set IDs occupy
0x20000000..0x2fffffff, separate from borrowed layers (now below0x20000000),
sprites and bitmaps. Private map IDs occupy0x30000000..0x3fffffff.
Owned IDs never reuse across Hosts; borrowed attachment IDs never rewind.

Graphics12 retains its target/op prefix:

| Op | Payload/result |
| --- | --- |
|400 make | target1; image ID, tile width/height, zero result ID |
|401 state | image ID, tile width/height, source columns/rows (20 bytes) |
|402 release | empty |
|403 attach /404 attached | tile-display target; set ID or0 |
|405/406 cell size query/set | u32 width/height |
|407 offsets | two f64 row/column shifts |
|408/409 offset setter | one f64 |
|410/411 overlap query/set | strict u32 boolean |
|412 cell | i32 column/row, i32 result(-1 empty) |
|413 set cell | i32 column/row/index(-1 empty) |
|414 clear | empty, synchronous internal operation |
|415/416 scroll | i32 column/row shift |
|417 visible dimensions | u32 columns/rows |
|420 begin map | u32 columns/rows, zero result map ID |
|421 map chunk | u32 map ID, linear offset, <=700 i32 indices |
|422/423 commit/cancel | u32 map ID |
|429 compose | target1; u32 width/height/count/zero result image ID, <=64 parts |
|430 origin | tile target; two f64 drawable CSS pixel origins as a 16-byte reply |
|431 set origin | tile target; two finite f64 CSS pixel translations within +/-1048576; deferred mutation |

Each composition part is image ID plus eight i32 full destination/source rectangle
fields. Only408/409/411/413/415/416/431 defer. Cell size is synchronous so batch bounds
cannot validate against wrong intermediate geometry. Existing pixel100/113/114
also dispatch clear/scroll to tiles, without changing pixel payloads or IDs.
Tile clear requires an absent color (eight zero bytes).
Origin translation is additive drawing state, not destructive scrolling:
stored indices, cell sizes, dependencies and map transactions are unchanged.
Both native placement/culling and portable CPU capture add the same CSS-pixel
origin before clipping. Whole-envelope validation precedes effects;100 origin
updates cost one2800-byte post. Existing syscall31 and ABI26 remain unchanged.

100 set-tile! calls send one2400-byte worker post. A16384-cell matrix uses26
synchronous bounded packets (begin,24 chunks,commit), not per-cell calls.
Complete source copy/preflight precedes staging; only commit changes the map.
One Host stages at most16384 indices; unwind cancels unfinished staging.
Reference reserves whole-map capacity within the unchanged256-call/1MiB journal.
Only421/429 admit >1100-byte private Lisp payloads, still bounded to2992.
Batch preflight uses bounded shadow cell maps for sequential growth/scroll
bounds; no canvas allocation. Poisoned suffixes/growth/positive coordinate
overflow refuse before prefix effects. Native scroll drops cells crossing
left/top edges; the former file header's negative-retention claim was incorrect.
Out-of-source indices are stored but do not draw. Manual12 freezes the API.

64 set entries include released attachments. Sets retain shared immutable bitmap
planes; tile reserves retain sets. F4/F5's session count and 32 MiB quota counts retained
released planes once. Replacement validates/retains the new set before dropping
the old. Clear empties cells, not attachment; mode swaps preserve reserves.
Reset drops tile dependencies before bitmap reset; refused restore preserves
committed resources. All live/stale wrappers refuse session writer/reader before
file effects. Input/editor/screen/header policies are unchanged.

Native conversion owns one canvas per tile reserve, <=4194304 pixels/4096-axis;
seven slots bound backing to112MiB. Replacement/reset zeros discarded backing.
`compose-image` uses a narrow CPU-only off-screen PixelDisplay, transferring its
fresh RGBA plane into bitmap ownership without a second full snapshot allocation.
Every <=64 full rectangle part validates before drawing; sources are unchanged.
This remains a narrow CPU helper alongside F7's implemented generic owned
make-display/install-display! API. PNG export keeps F4 permissions/failure semantics.
Actual evaluators/worker, native recorders and standalone readonly-PNG application
checks are not physical browser/Tauri/GPU/hardware certification.

## Additive text transport

Operations 12–14 extend graphics syscall 31 without changing ABI 23:

- 12 is a text operation: unsigned handle ID, unsigned drawing operation,
  then the drawing payload. Only clear (0), dimensions (1), colors (4/5),
  inverse (6/7), region clear (15), signed scroll (16), positioned text (17),
  cell query (18), literal cell write (19), and the private VM tab-interval
  query (20) are allowed. The last reads synchronized VM settings through the
  host's existing mirror, without acquiring a terminal descriptor.
- 13 defers an owned copy of a text mutation. Queries are synchronous barriers.
- 14 submits a whole batch of length-prefixed operation-12 packets, at most
  3000 bytes. Every envelope, attachment and drawing payload is validated
  before any effect. Text and existing fixed-width graphics batches retain order.

These drawing payloads reuse the console drawing validator directly on the
program-owned `TextDisplay`, not via a console descriptor. No input controls,
port routing or keyboard owner is exposed. Managed text construction receives
its actual slot, so a non-console layer never transiently attaches keyboard
listeners. Public `display-write-at!` preflights source strings before chunking;
the host also rejects CR/LF in an entire positioned-text packet. The complete
approved handle-first API is documented in display.md and lib/documentation.lisp.

## Additive pixel transport (F3, ABI 26 unchanged)

Requests **12/13/14** now carry pixel operations as well as text; every existing
request ID and text operation remains unchanged. The historical worker message
name `graphics-text-batch` is retained: it is the shared variable-length graphics
envelope, not a promise that every command targets text.

Each command is little-endian u32 handle ID, u32 operation, then payload.
Each batch prefixes each command with its u32 byte length, total at most3000.
Pixel payloads (all coordinates signed i32) are:

| Operation | Payload / reply |
| --- | --- |
| 100 clear | u32 optional-color flag + four RGBA bytes |
| 101 dimensions | eight-byte reply: u32 width, height |
| 102 pen query | four RGBA reply bytes |
| 103 pen setter | four RGBA bytes |
| 104 pixel query | i32 x/y, then u32 present + four RGBA reply bytes |
| 105 point | i32 x/y + optional color |
| 106 line, 107/108 outline/fill rectangle, 111/112 outline/fill ellipse | four i32 opposite-corner coordinates + optional color |
| 109/110 outline/fill polygon | u32 count, optional color, count i32 x/y pairs |
| 113/114 scroll x/y | one i32 shift |

Optional color is exactly flag0/four zero bytes (implicit pen; clear instead uses
transparent), or flag1/four RGBA bytes. No coercion or silent suffix acceptance.
Queries are synchronous drawing/error barriers and return owned snapshots.
Mutations are deferred copies. A100-point loop is100 real public calls, each24
command bytes +4 envelope bytes: **one2800-byte worker post**, no per-point
page call.220 points exhaust predictably as2996/2996/168. Pen lookup happens in
execution order, so a preceding pen setter in the same preflighted batch works;
per-call colors are captured immutable copies and never change the pen.

`src/os/pixel-control.js` validates the whole payload before making a native
effect; `Graphics` validates every envelope/handle/kind before any effect. No
console descriptor/input owner, new syscall, rec-group type or image authority
is introduced. Native line cost is bounded by maximum axis span65536, polygons
by128 vertices, buffers by4096/axis and4194304 pixels. Clipped empty rectangle
bounds return early, preventing reversed huge native outline loops without
changing nonempty raster semantics. Public contracts are in manual12.

The12 focused F3 checks in `tools/paces-graphics.mjs` cover raw Host envelopes,
ownership, resize/limits, native buffer parity, strict source validation, pen and
canonical queries, actual worker batching/exhaustion, output/frame replay and `_`,
quiet guarded finite examples/busy refusal, raw interruption/continue/abort,
console-screen/header presentation, native-trap recovery, halt and compiled
image graphs/data/restore. Existing F2 checks remain separate. These are headless
buffer/recording-context and actual-VM checks, **not native physical certification**.

The standalone application checks also run100 individual point calls through the
compiled script entry and directional console aliases, verify one2800-byte post
and canonical readback, then require normal halt cleanup with no REPL fallback.
A wrong-kind suffix refuses its whole56-byte drawing envelope, exits1 and leaves
no point prefix or leaked ports. Application host security/stdio code is unchanged.

## Additive bitmap transport (F4, ABI26 unchanged)

The own JS option `maxBitmapEntries` on createConsole, createMachine, Machine
and Host selects an immutable per-store maximum, integer 1–256; omission or
undefined selects 256. Inherited values are ignored. Invalid own values raise
RangeError before startup. A graphics reset preserves the maximum. A replacement
Host selects its own. The symbol `bitmap-limit` in `*env*` is a session request,
not authority; absent/invalid selects 64. See Chapter 2. Lowering never evicts.

Graphics syscall 31 adds two synchronous requests. Request 15 prepends a
little-endian u32 request (1–256) to a request-12 inner packet only for
200, 203, 204, 207, 209 and 429. The reply preserves that prefix and returns
the entire length, including the four new bytes. PNG load paths start at 16,
with the returned ID at 12; save is unchanged. Request 16 exchanges a four-byte
u32 request for its capped value. Neither operation is batchable. Legacy 12
allocates at min(64, Host maximum). Count and bytes include reservations;
completion uses the existing reservation, not a new session preference. Reference
replay journals the request and reply and refuses divergence before delivery.
Neither the 3000-byte transport ceiling nor the 64-part composition bound changes.
Older hosts do not support these new requests; deploy matching seeds and host.

Inner bitmap operations use the usual u32 target/u32 operation prefix:

| Operation | Payload |
| --- | --- |
| 200 create | u32 width/height, RGBA bytes, zero u32 replaced with ID; target exactly1 |
| 201 dimensions | eight-byte u32 width/height reply |
| 202 pixel | i32 x/y, u32 present and RGBA reply |
| 203 image region /204 pixel-display region | i32 x/y/width/height, zero u32 replaced with fresh ID |
| 205 release | four zero bytes; synchronous ownership/error barrier |
| 206 draw | image ID, i32 x/y/width/height/sx/sy/sw/sh |

Only206 is admitted as a mutation by graphics13/14. Whole-batch preflight resolves
the immutable source and validates every rectangle before applying any effect.
Source references captured for a batch remain internal and synchronous; release
first drains that batch. Regions copy, not retain, their source. Future sprite
dependencies must separately implement F1 retained-reference rules.

`Bitmaps` owns private CPU planes, default 64 entries/32 MiB total,4096/axis and4194304
pixels per image. IDs start at0x80000000 and monotonically increase across Host
instances; released entries are removed, no tombstone table or ID reuse.
Snapshot allocation/quota failures preserve existing images. Halt/reboot and
accepted restore reset bitmap backing; refused restore does not. Canonical
bitmap record identity is private boot state, with no new WasmGC type.
All reachable wrappers live/stale refuse session writer and reader.

Creation/crop/query/release replies are bounded to 28 inner bytes (32 with allocation prefix). The existing
reference journal records those accepted IDs/colors, so a later pending frame
does not reallocate, resnapshot, redraw or release twice. No larger reply budget
or per-pixel worker call is introduced. Explicit60 full-rectangle draw calls
occupy one2880-byte post; F3's100-point2800-byte post remains unchanged.

## Computed pixels: `rgba->image` (Track I, I5)

`rgba->image` uploads a program's own RGBA bytes as a staged transaction on
graphics 15 for begin and 12 for append/commit/cancel, target exactly 1, like the tile map's 420–423:

| Operation | Payload |
| --- | --- |
| 209 begin | u32 width/height, zero u32 replaced with a reserved ID; quota and the entry are reserved, nothing is published |
| 210 chunk | u32 ID, u32 byte offset (the next unfilled byte), then 4 to 2984 pixel bytes, whole pixels |
| 211 commit | u32 ID; refused unless every byte arrived; publishes the image under the reserved ID |
| 212 cancel | u32 ID; drops the upload and its reservation |

210 joins 421 and 429 in the 2992-byte payload bound (both evaluators'
`graphicsTextCall`/`%graphics-text-call`), so a chunk fills one 3000-byte
packet. One upload is open per Host: another begin refuses until it ends, and
a chunk, commit or cancel naming another ID is stale. The library runs begin
to commit inside `dynamic-wind`, so an error or unwind cancels. Halt, reboot
and accepted restore reset the open upload with the bitmaps. The F4 limits
apply unchanged: 4096 per axis, 4194304 pixels, session count (default 64) and 32 MiB per Host,
counting the reservation.

The reference evaluator journals each call for datum replay. Before begin it
checks that the whole upload fits the journal (calls and bytes, as 420 does)
and otherwise refuses with `rgba->image: reference replay capacity exhausted`,
before anything is staged: about 240 KB of pixels (a 240×240 image) in one
typed datum, at three journaled calls a chunk, less what the datum already
journaled. The compiled worker has no such limit.

Load 207 uses the graphics 15 envelope; save 208 uses graphics 12. Both inner
packets use target/op/zero-u32 result plus <=1000 UTF-8
bytes of absolute VM path. Load uses target1; save uses an exact validated bitmap
ID. The runtime resolves active-file-relative/cwd/leading~ paths before staging.
Host validates owned packets and uses its restricted VFS, never fetch/native
filesystem bypass. One transaction per Host prevents concurrent staging growth;
four unfinished transactions per module realm bound cancelled native decodes
across replacement Hosts. Native completion closes the bitmap before releasing
that slot; no native cancellation API is assumed.
`Host._join` retains exact accepted request/reply snapshots and delivers into
retry memory. Image ID reservation is provisional: its plane is not accessible
in the registry until accepted delivery. Cancelled/failed IDs are burned, not
reused; accepted/refused restore follows the established effect boundary.

Private provider reads/writes are <=64KiB and do not consume VM replay slots.
PNG data is bounded to8MiB encoded/1048576 pixels/4096 per axis/256 chunks/
4096 DEFLATE blocks; strict CRC/exact-inflation/Adler preflight precedes native
decode. One conservative64MiB staging envelope is separate from32MiB bitmap
backing. Node zlib injection is tooling-only; the browser runtime imports only
bounded pure PNG code. Native createImageBitmap/canvas readback is injected after
portable preflight and closed/reset on success/failure; physical native decode
has no acceptance claim.

Save snapshots immutable source bytes, fully encodes/validates before output
open/truncate, and journals only a count. Encoder/size/source refusal preserves
existing output. Ordinary provider effects after open are not rolled back; a
late open/cancel may truncate and a failed write/close may leave a prefix. A
refused close quarantines at most one private handle, refusing new work until
reset/recovery retries it rather than accumulating resource leaks.
Actual tests cover large-file replay, source/packet copies, private FD late
cleanup, decoder/encoder refusal, interruption/continue/abort, quotas and
readonly standalone application/CLI behavior. Full signatures and color policies
are in manual12. F6–F8 and browser/Tauri physical certification remain separate.

## Additive sprite transport (F5, ABI26 unchanged)

Native `Sprite`/`SpriteDisplay` remain geometry/raster/owner/order authority.
`Sprites` is a bounded per-Host authority registry, not a replacement renderer.
Canonical `<sprite>` wrappers have private type anchors, exact u32 preflight,
and no new WasmGC type/syscall. IDs occupy0x40000000..0x7fffffff, monotonically
across Hosts, disjoint from bitmap IDs and borrowed layer IDs. No tombstones.
At most256 entries include ownership-released attached sprites.

Graphics12 uses the existing target/op prefix:

| Op | Payload |
| --- | --- |
|300 make | target1;u32 live bitmap ID,zero u32 result replaced with sprite ID |
|301 state |48-byte reply: four f64 x/y/scale/rotation,u32 image ID/visible/tint-present,RGBA |
|302/303/304/305 scalar | f64 x/y/scale/clockwise rotation |
|306 tint | u32 present,RGBA (absent requires four zero bytes) |
|307 visible | strict u32 boolean |
|308 image | u32 live bitmap ID |
|309 position | two f64 x/y |
|310 bounds | four f64 left/top/right/bottom |
|311 overlap | u32 other sprite ID,u32 boolean result |
|312 add | target current sprite layer;u32 sprite ID |
|313 remove | target current sprite layer;u32 sprite ID,u32 boolean result |
|314 sort query /315 sort setter | target current sprite layer;strict u32 boolean |
|316 release | zero-length payload |
|317 clear | target current sprite layer;zero-length payload |

Only302–309/315 defer through13/14. Existing3000-byte length-prefix envelopes
validate every resource, source, numeric domain and suffix before effects.
100 position calls are100*(8+16+4)=**2800 bytes in one actual worker post**.
F2's two-post100 cells, F3's2800-byte100 points and F4's2880-byte60 draws are
unchanged. Query/release/add/remove/clear/frame/input/output/mode/restore barriers
retain existing first-error-once discipline and reference journal snapshots.
No input owner, per-property canvas creation, page DOM polling or replay-budget
increase is introduced. Reference synchronous setup/release may need smaller
datums; the compiled worker supports finite/continuous frame loops.

Coordinates/rotation are finite binary64 within +/-1048576; scale0<value<=1024.
Strict booleans and RGBA bytes cross, never tint callbacks. Bounds are exactly
the native rotation-independent radius-square, not a new tight-rotated/pixel
collision rule. Stable ascending y sorting leaves insertion order intact.
See manual12 for all signatures, numeric/visibility/clipping and lifetime rules.

Sprites retain shared immutable CPU planes without copies. `Bitmaps` separates
owned IDs from retained released planes; both count in its session count and 32 MiB quotas.
Replacement retains the validated new plane first, then drops the old dependency.
Detached release collects immediately; attached release invalidates authority
but leaves native attachment usable until display clear/reset. Duplicate add
is a no-op; cross-display adoption refuses before effects. Mode reserves are real
bounded references, not implicit disposal. Teardown/reset drops the graph before
bitmap reset; refused restore never does. Every live/stale sprite wrapper in a
saved/incoming graph refuses before session file effects.

Native conversion caches are limited to32 canvases/4194304 pixels per sprite
reserve, at most224 canvases/112MiB RGBA backing across seven program slots.
Eviction/replacement/remove/clear/reset zero old canvas backing and drop refs.
Actual `ImageData` creation/upload is injected in Node recorder tests; no Node
canvas/GPU or physical native acceptance is claimed. Both evaluators and actual
compiled standalone readonly-PNG sprite scripts are covered by F5 graphics/app
checks. Finite quiet examples use local resources, fresh layer0 and explicit
cleanup; no F6/F7/G6/hardware claims follow.
