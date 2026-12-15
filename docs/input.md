# Unified input — Track G1 design contract

**Accepted G1 design; G2 keyboard implementation integrated, 2026-12-14.**
The general `key`, `resize` and `recovery` interface, scopes, held-key queries
and exact shortcut matcher are implemented in both evaluators under ABI 24.
See the [user reference](manual/12-console-input-and-layers.md#general-keyboard-events).
Pointer/wheel input, position conversion and committed text remain G3/G4
designs, not available APIs. Mixed-device examples below remain design skeletons.

The direction is SDL-style: one ordered stream, immutable event values and
device-specific accessors. This is not an SDL clone, a callback framework,
a device registry, or an input system attached to individual display layers.

## 1. Existing foundation and compatibility boundary

Today both evaluators implement `console-input-mode`,
`with-console-input-mode`, `console-read-event`, `console-key-down?`, and the
`console-event?`, kind/key/action/char/modifiers/size accessors. See
[console.md](console.md), “Input ownership”.

Verified implementation anchors:

- `src/input/console.js`: one keyboard owner, logical held keys derived from
  physical presses, one pending read, 256 queued events, and immutable host
  key/resize data. Actual line/raw changes cancel a read and discard events;
  unchanged mode is a no-op. Blur clears queued events and held state.
- `lib/console-event.lisp`: canonical seven-field immutable record
  `(kind key action character modifiers columns rows)` and private
  `%console-event-type`. Modifier and size lists are rebuilt by accessors.
- `src/fs/control.js` and `src/os/terminal-control.js`: private terminal
  controls 23–26, including the fixed 32-byte event reply.
- `src/cog/system.js`, `lib/compiler/runtime.lisp`, and
  `src/wasm/repl-worker*.js`: validation, drawing/error barriers, pending
  reply replay, scoped debugger ownership, and the shared held-key mirror.
- `tools/paces-console.mjs` and `tools/paces-cog-kernel.mjs`: existing
  raw-input, image identity, interruption and worker parity checks.

The existing console record, its type anchor, printing, identity equality,
field order, key spellings, and accessor results **do not change**. In particular,
irrelevant console fields remain `#f` or an empty modifier list. Its resize
size remains text cells, including when a CSS-only resize caused the event.
The existing 32-byte wire reply is not enlarged or repurposed.

Legacy overflow still drops the oldest event, and legacy blur still discards
the queue without creating a new public console kind. Those limitations are
documented existing behavior, not a promise of lossless keyboard edges.
The observable recovery contract below belongs to general subscriptions.

## 2. Public boundary and later-device proposals

### Ownership and reads

| Implemented G2 procedure | Contract |
| --- | --- |
| `(with-input-events thunk)` | Acquire general raw input for the dynamic extent of a zero-argument procedure; default admitted kinds today are `key`, `resize`, and mandatory `recovery`. It never implicitly selects later `text`. |
| `(with-input-events kinds thunk)` | Same, with a proper list of unique symbols from `key`, `resize`, `recovery` today; `recovery` is always included implicitly. Pointer/wheel/text selections are refused until their implementation milestones. |
| `(input-read-event [timeout-ms])` | In a general scope, consume the next event, or return `#f` on timeout. No argument waits indefinitely; 0 polls; an exact integer from 1 through 2147483647 bounds the wait in milliseconds. Explicit negative values, fractions and additional arguments are errors. |
| `(input-event? value)` | True only for a canonical general event wrapper; false for other values, including a bare legacy console record. |
| `(input-event-kind event)` | A kind symbol: `key`, `resize` or `recovery` today; `pointer`, `wheel` and `text` remain later-device proposals. |
| `(input-event-epoch event)` | Exact nonnegative loss/ownership epoch recorded when this event was admitted. |
| `(input-event-sequence event)` | Exact nonnegative owner-local admission ordinal; not a timestamp. |
| `(input-event-console-event event)` | The contained canonical console record for `key`/`resize`, otherwise `#f`; no extra event read or new record copy. |
| `(input-key-down? key)` | G2: the same logical-key held query as `console-key-down?`, separate from consuming events and without per-key worker round trips. |
| `(input-event-matches? event key modifiers action)` | G2: exact modifier-set matching, independent of order; non-key events return `#f`; `down`, `up`, `repeat` are distinct. |

Unknown/unimplemented subscriptions fail at acquisition, without changing the
owner or queue. A list excluding `key` affects delivery, not held-key tracking.
No ad hoc per-read kind filter is offered. Polling is still a drawing/error
barrier. Timeout is not an input event, cancellation, or measurement of the
VM clock; ignored native events do not restart its deadline.

### Device-specific accessors

Key/resize/recovery accessors are implemented; pointer/wheel/text accessors
remain proposed. A non-event argument raises a normal
Lisp argument condition naming the accessor. A valid event of the wrong kind
returns `#f`, including accessors whose correct-kind result is a list.
Predicates return booleans. Lists and strings returned from accessors are fresh
copies, so mutation cannot change the event. There are no public constructors
or setters; ordinary record identity equality applies.

| Kind | Accessors and correct-kind results |
| --- | --- |
| `key` | `input-event-key`: existing stable key symbol; `input-event-key-action`: `down`/`up`/`repeat`; `input-event-key-char`: Unicode character or `#f`; `input-event-modifiers`: list in `shift ctrl alt meta` order. |
| `pointer` | `input-event-pointer-id`: scope-local numeric id; `input-event-pointer-type`: `mouse` in G3; `input-event-pointer-action`: `move`/`down`/`up`/`cancel`; `input-event-position`: `(x y)`; `input-event-pointer-button`: changed button symbol, or `#f` for move/cancel; `input-event-pointer-buttons`: buttons held **after** this event; `input-event-modifiers`: snapshot. |
| `wheel` | `input-event-position`: `(x y)`; `input-event-wheel-delta`: `(dx dy)`; `input-event-wheel-unit`: `pixel`/`line`/`page`; `input-event-modifiers`: snapshot. |
| `resize` | `input-event-page-size`: `(width height)` in whole drawable CSS pixels; `input-event-console-size`: `(columns rows)`; contained legacy record reports the same cell size. |
| `recovery` | `input-event-recovery-reason`: `overflow`/`blur`/`focus-return`/`scope-return`/`payload-limit`; `input-event-recovery-dropped`: exact count of admitted ordinary events discarded since the last delivered recovery; `input-event-recovery-keys`: held logical key symbols; `input-event-recovery-buttons`: mouse buttons held; `input-event-recovery-position`: last known mouse `(x y)` or `#f`; `input-event-page-size` and `input-event-console-size`: current size snapshot. |
| `text` (G4) | `input-event-text`: copied committed Unicode string; `input-event-text-source`: `typing`/`composition`/`paste`; `input-event-text-commit`: owner-local commit ordinal; `input-event-text-part`: zero-based chunk index; `input-event-text-final?`: last chunk of that commit. No preedit/composition-update events in this contract. |

In shipped G2, recovery reasons are `overflow`, `blur`, `focus-return` and
`scope-return` only; `payload-limit` belongs to future committed text.
Recovery buttons are empty and position is `#f`. Pointer/wheel/text rows
above describe later milestones, not installed accessors.

`input-event-modifiers` is `#f` on resize/recovery/text, not a misleading empty
keyboard snapshot. A key event can legitimately have no character. Key identity
is distinct from resulting text: today's `code`-preferred mapping produces
`a` with character `A` for Shift+A, and named arrows/function keys regardless
of text. Punctuation/layout fallback is the existing mapping, not a guarantee
that key symbols are Unicode layout characters. G2 may add optional physical
code/location data without changing existing logical names or held semantics.
Left/right physical modifier presses continue to contribute to one logical
modifier until both are released.

G3 supports one mouse pointer, with `primary`, `middle`, `secondary`, `back`
and `forward` buttons in that list order. Unknown native buttons are not
invented keys. Touch/pen, simultaneous pointers, pressure, gamepads and other
devices remain later extensions, not capabilities implied by the id/type fields.

## 3. One owner, one queue, selected views

The page/application input owner, not a text/pixel/sprite layer, owns listeners,
focus, capture, held state and the queue. One machine owns the drawable app
surface at a time. Default/explicit console and tty handles alias that same
owner; opening another handle does not acquire another stream.

The active subscription is part of scoped ownership:

| Active state | Reads permitted | Native event routing |
| --- | --- | --- |
| Line/editor | Existing line/character input only | Keyboard/text to the sole editor; no raw queue. |
| Legacy raw | `console-read-event` only | Admit key/resize; discard pointer/wheel/text at ingress. |
| General raw | `input-read-event` only | Admit selected kinds in order, plus mandatory recovery. |

`with-console-input-mode 'raw` selects the legacy subscription.
`with-console-input-mode 'line` temporarily selects the shared line owner.
`console-input-mode` reports `raw` for both raw subscriptions. Re-selecting the
same subscription/mask is a no-op; nested scopes of that same selection use
the same queue. Changing mode **or subscription/mask** is a real boundary:
cancel pending input, discard old queued events, release capture, and start a
new epoch. Save/restore selection metadata only, never a saved queue.
Returning to general raw emits a `scope-return` recovery snapshot before any
new ordinary event. Initial acquisition starts with an empty queue and current
mirrored held state; it need not emit a recovery.

Only one pending event read is permitted across all alias handles/scopes.
Another read is busy, even if it requests a different API or kind.
Calling `console-read-event` in general raw, or `input-read-event` in legacy
raw, raises an ownership error **before consuming or waiting**. To use old
code, explicitly nest a legacy raw scope; this is an ownership transition,
not a parallel consumer. To use a console accessor in a mixed-device loop,
project the already-read key/resize wrapper with `input-event-console-event`.
Existing `console-event?` and accessors accept only their unchanged record.

Ingress filtering means a legacy wait cannot remain blocked behind pointer
events or exhaust storage because it never understands them. Discarded
unsubscribed events are deliberate omissions, not overflow; they do not
consume queue slots or restart a timeout. Key/button held state remains
current even when the corresponding event kind is excluded. There is no
“somebody else's key” in this model: the active scope is the only consumer.
Sequential readers share it; independent consumers must be coordinated by
the application **after** one read, never by broadcast host queues.

### Focus, cancellation and recovery transitions

| Transition | Required result |
| --- | --- |
| Normal return, error, nonlocal unwind | Restore prior selection with protected scoped cleanup. No stale events cross a changed selection. |
| Pending-read cancellation | Cancel timer and outstanding delivery; report cancellation/ownership failure, never `#f` as if a timeout occurred. A late reply cannot enter the next scope. |
| Window/app blur | Clear logical/physical keys and mouse buttons, release capture and discard stale events. General raw gets one priority `blur` recovery with cleared state, waking a pending read; legacy retains current queue-clear behavior and its read waits/times out normally. |
| Focus return | Remain in the selected scope; no invented key/button downs. General raw gets `focus-return` recovery before new ordinary input. User must press again to establish unknown physical state. |
| Pointer capture loss/native pointer cancellation | If a mouse interaction is active, clear its buttons and enqueue `pointer/cancel` with the last known position; do not clear unrelated keys or synthesize a sequence of button ups. Blur supersedes this with its whole-owner recovery. |
| Compiled interrupt/debugger | Ctrl+C/host controls do not enter the queue. Cancel raw wait; debugger acquires line selection; continue restores saved subscription/mask, empty queue and a general `scope-return` snapshot. |
| Compiled abort/native engine trap | Restore line ownership and release capture/waits; do not leave raw selection armed at the prompt. |
| Reference interruption | Preserve its existing non-resumable pending-scope unwind, not an invented compiled-style debugger; cleanup restores ownership. |
| Halt/reboot/successful image restore | Cancel waits, discard queues and selection, release capture, clear held mirrors and enter normal line input. |

Programs must cancel gesture/edge-derived state on recovery or pointer cancel;
synthetic releases are deliberately absent. A scope/mode change preserves
current keyboard held state (existing console behavior), but releases its
captured mouse interaction and clears tracked buttons. Focus loss clears both.
Held queries are snapshots of now, not a reconstruction of queued history.

Keyboard routing is gated by application focus, and must exclude toolbar,
dialogs and editable/browser UI targets. Pointer downs/wheel/motion originate
on the drawable app surface; arbitrary page clicks and unfocused global keys
are not program input. Capture starts only for an accepted app-owned mouse
down, lasts through its buttons, and allows its up/motion outside the surface.
An outside down never begins a new interaction. Hover leaving the surface
without capture produces no global motion feed. Line mode owns no program
pointer capture.

Native defaults are suppressed only for accepted app-owned raw interactions
when the native event is cancelable. Existing system controls run first.
Browser/OS-reserved shortcuts may never reach the VM; neither matching helpers
nor raw ownership can guarantee them. Generic text layers never become input
owners merely because they draw a prompt.

## 4. Bounded ordering, loss and coalescing

“Ordered” means page-owner admission order after native routing/filtering,
not reconstruction from native timestamps. Queue order crosses devices.
Key/button transitions, wheel, resize, text chunks and cancellation are barriers.
No keyboard edge or repeat is coalesced; wheel is not coalesced in G3.

Only **adjacent queued tail** pointer moves with the same pointer id/type,
button-state snapshot, modifiers and epoch may replace each other. No
intervening key, button, wheel, resize, text, cancel or recovery may be crossed.
Keep the latest position and admission sequence. Do not move a sample already
delivered to a pending reader. This promises sampled motion, not preservation
of every native mouse path point.

General raw has at most **255 ordinary events plus one reserved recovery
slot**, and at most one pending reply. Its deterministic loss algorithm is:

1. Update held/capture state and obtain the post-event snapshot first.
2. Filter and try safe adjacent-motion coalescing.
3. If admitting the next ordinary event would exceed 255, discard **all**
   queued ordinary events and that triggering event. Advance the epoch.
4. Store a priority `overflow` recovery containing that post-event snapshot,
   the new epoch/sequence, and the total discarded ordinary count.
5. Subsequent ordinary events have the new epoch and queue behind the notice.
   Deliver the notice before those events.

The recovery slot cannot be evicted by ordinary events. Another loss before
delivery clears the newly queued suffix and **replaces** that notice with a
newer snapshot/epoch, accumulating discarded counts. The latest reset reason
wins (for example blur supersedes overflow); a nonzero dropped count still
reports preceding loss. This also handles focus/scope recovery without an
unbounded list of notices. A recovery snapshot is state at its boundary,
not state sampled later when the program finally reads it. A delivered notice
is an owned value and cannot subsequently change.

Clearing the suffix on every new loss ensures that no apparently valid edge
sequence can survive on the wrong side of a missing boundary. The program
discards its edge-derived state and resynchronizes from the recovery snapshot;
subsequent events apply after that snapshot. Keys/buttons cannot remain stuck
in the host mirror even if every release event was discarded.

Epochs and sequences are exact unsigned 64-bit owner-local counters; exhaustion
fails closed and resets ownership rather than wrapping into a plausible older
stream. Ordinals may have gaps due to filtering/coalescing and are not a loss
detector; an epoch/recovery is authoritative. No event timestamp is introduced,
and these counters do not read or alter `get-internal-real-time`, frame waits
or reference VM clock replay.

Each owned event envelope is at most 3072 bytes, making ordinary queued bytes
at most 255 × 3072, plus one bounded recovery and one reply. There is no
additional unbounded worker backlog, producer queue or retained native event.
G3's single-mouse snapshot and existing ten-word key bitset fit this bound.
G4 may stage one accepted text commit of at most 64 KiB before scalar-safe
chunking; this is an explicit additional bound, not another consumer queue.
Invalid native data is rejected before admission; over-limit committed text
uses the chunk/recovery rule below, not a partially decoded value.

## 5. Coordinates, wheel and later text

Pointer positions are finite CSS-pixel numbers (fractions allowed), relative
to the **drawable page** origin at top left, excluding the reserved toolbar
inset. They are neither backing pixels, DPR-scaled values nor estimated cells.
Use the same live committed page geometry as `display-size`. A resize event
snapshots both page dimensions and console cell dimensions; CSS-only changes
are observable even when the grid is unchanged. DPR-only changes create no
input resize. Do not calculate page size from font metrics.

The admitted on-page region is `[0,width) × [0,height)`. Captured motion/up
may have negative/outside coordinates and is not clamped. Zero-sized pages
admit no new pointer/wheel interaction; shrinking to zero cancels capture.
A partial console cell can be a valid CSS location without being a valid cell.

G3 proposes `(input-position->console-cell x y)` as a separate drawing/error
barrier query: return `(floor(x/cell-width) floor(y/cell-height))` only if the
point is finite, on the current drawable page, and inside a complete current
console cell; otherwise `#f`. Use actual current cell geometry, not hard-coded
8×12, DPR or cached event geometry. An event read before resize therefore
converts against current geometry, deliberately. No generic input accessor
silently converts its coordinate units.

Wheel deltas are finite native `deltaX`/`deltaY`, positive right/down, retaining
the native `deltaMode` as `pixel`, `line` or `page`. Do not silently multiply
line/page units by a guessed height; programs wanting CSS-pixel scrolling
choose a documented conversion using their current layout. Position is
drawable CSS pixels regardless of wheel delta units. Wheel does not press
pointer buttons and does not begin capture. Only subscribed app-owned raw
wheel delivery may suppress its native default.

G4 text is explicit opt-in (`text` in a general subscription), never delivered
to a legacy raw application or simultaneously to the line editor. With text
selected, key transitions remain, but key character fields are `#f`: committed
text is the sole insertion source, preventing duplicate typed characters.
Without text selected, existing key-character behavior remains; IME/paste
commit support is not promised. Composing key events may be omitted, matching
the current composing-key exclusion; a text commit is not a fake key.

G4 must route native committed text/paste through this same owner and normalize
duplicate browser commit notifications at ingress. Order follows actual native
admission; do not hold back unrelated events waiting for a future IME commit.
One commit can become adjacent UTF-8 chunks with the same commit ordinal,
zero-based parts and a final marker. Split only between Unicode scalars and
fit every envelope into 3072 bytes. Do not invent key events from paste.
An oversized commit is not stored in an unbounded ingress queue: admit chunks
incrementally; overflow/payload-limit recovery invalidates any incomplete
commit. The consumer must discard its accumulated partial text on recovery.
This design sets a maximum accepted commit of 64 KiB UTF-8; G4 must expose
that limit in its user documentation. Larger commits
produce `payload-limit` recovery with no partial insertion. Line-editor paste
limits are separate existing/editor work, not changed by G1.

## 6. Records, images and transport

### Canonical values without changing the legacy shape

Introduce a boot-loaded plain library with a private `%input-event-type`
anchor and a fixed general record `(kind epoch sequence payload)`.
For key, payload is the existing canonical console record.
For resize, payload is a private immutable record containing that exact console
record plus CSS width/height. Other payloads are private immutable scalar
records with their own canonical type anchors. Use ordinary existing Lisp
records, **not new WasmGC type indices or a reordered runtime rec group**.

General predicates/accessors validate the wrapper and canonical kind payload.
The legacy projection returns its contained record by identity. Sharing that
record elsewhere in an image preserves that sharing. Private payload records
have no mutators; text accessors copy internal strings. Transport decoding
copies owned bytes and validates before constructing canonical values.

Images may contain legacy/general events, payloads, epoch/sequence numbers and
copied text. These are historical data only, not handles or resumable input.
Queues, pending waits/deadlines, listeners, capture, focused target, active
subscription/mask, held keys/buttons, shared mirrors and live counters are
excluded. Successful restore starts line input and fresh transient counters;
saved counters cannot identify a current device or compare across boots.
Existing reachable live-terminal-port refusal still applies.

Preserving the old record shape is **not** a promise to load old compiled byte
images into a rebuilt runtime. [runtime.md](runtime.md), “Images”, specifies
`WDL1` type-group hash and runtime/compiler stamps; mismatches remain refused
before effects. Test same-runtime old-shaped console values and new wrappers,
and explicit mismatch refusal. Cross-runtime byte-image migration is not G1.
G2–G4 library/runtime changes still require the normal compiled seed rebuild
and new runtime stamps at implementation time.

### Additive terminal controls, not a new syscall

G2 allocates terminal request IDs **27** (`inputCapabilities`), **28**
(`getInputSubscription`), **29** (`setInputSubscription`) and **30**
(`readInputEvent`), under syscall `control` (27). Its capability mask is 19
(key, resize, recovery), protocol version 1 and maximum envelope 3072 bytes.
Legacy terminal requests 23–26 and their packets are unchanged. No new syscall
or WasmGC type index is allocated. G3 position conversion remains unallocated.

Retain syscall `control` (27) on an existing console/tty I/O descriptor.
The four G2 private operations above are allocated in `src/fs/control.js`.
The proposed G3 `positionToConsoleCell` request remains unallocated.
These are terminal-control request ids, not syscall slots.
Syscalls frame 28, time 29, page-size 30 and graphics 31 remain untouched.
No `/dev/input` competitor, writable event command stream or new syscall is
needed to extend the current atomic control path.

Capabilities return protocol version 1, supported-kind mask and maximum
envelope size 3072. Older hosts return unsupported/invalid; fail acquisition
without changing ownership, not a fallback that pretends pointer input works.
Their 16-byte reply is u32 version at 0, maximum at 4, kind mask at 8 and
reserved zero at 12. Kind bits are `1 << (tag - 1)`.
Get/set subscription uses 16 bytes: u32 version at 0, selection at 4
(line 0, legacy raw 1, general raw 2), kind mask at 8 and reserved zero at 12.
Line uses zero mask; legacy uses key/resize; general adds recovery implicitly.
Subscription selection is synchronous, write-authorized and never batched.
Reads require a read-authorized live terminal handle. Held queries continue
validating the handle even when served locally by a worker mirror.

`readInputEvent` uses one caller-owned buffer whose length is the reply capacity
(32..3072). Its request header contains version 1, signed timeout
(-1 only for internal indefinite waiting), capacity and zero reserved words.
These are u32 version at 0, i32 timeout at 4, u32 capacity at 8 and twenty
reserved zero bytes at 12; capacity must equal the actual buffer length.
Reply 0 means timeout; negative status means failure; a positive status is the
complete actual envelope length, never greater than capacity. A too-small
buffer fails without removing an event; the normal Lisp wrapper always supplies
3072. G2 includes variable-length query validation in the reference path.

Version-1 envelope header, little endian (G2 implements key/resize/recovery;
the other payloads below remain proposals):

| Offset | Field |
| ---: | --- |
| 0 | u16 version (1), u16 header length (32) |
| 4 | u32 total envelope length |
| 8 | u32 kind tag (`key` 1, `resize` 2, `pointer` 3, `wheel` 4, `recovery` 5, `text` 6) |
| 12 | u32 flags, zero in v1 |
| 16 | u64 epoch |
| 24 | u64 sequence |

Version-1 payload offsets below are relative to the end of the 32-byte header.
Every listed scalar is little endian. Fixed payload lengths are exact, with
no trailing bytes.

| Kind | Payload layout |
| --- | --- |
| key (32 bytes) | Unchanged legacy event packet, including its reserved zero word. |
| resize (40 bytes) | Legacy resize packet at 0; u32 CSS width at 32, height at 36. |
| pointer (40 bytes) | f64 x at 0, y at 8; u32 id at 16, type at 20, action at 24, changed button at 28, held button mask at 32, modifier mask at 36. |
| wheel (40 bytes) | f64 x at 0, y at 8, dx at 16, dy at 24; u32 unit at 32, modifier mask at 36. |
| recovery (96 bytes) | u32 reason at 0, reserved zero at 4; u64 dropped count at 8; ten u32 key-bitset words at 16; u32 button mask at 56, position-present boolean at 60; f64 x at 64, y at 72; u32 CSS width/height at 80/84, columns/rows at 88/92. Absent position uses zero x/y. |
| text (24 + byte-length bytes) | u64 commit at 0; u32 part at 8, final boolean at 12, source at 16, UTF-8 byte-length at 20; exactly that many bytes at 24, no NUL terminator. |

Pointer type 1 is mouse. Pointer action tags are move 1, down 2, up 3,
cancel 4; changed button tags are none 0, primary 1, middle 2, secondary 3,
back 4, forward 5. Held button bits follow those five nonzero tags.
Modifier bits retain shift 1, ctrl 2, alt 4, meta 8.
Wheel unit tags are pixel 1, line 2, page 3. Recovery reasons are overflow 1,
blur 2, focus-return 3, scope-return 4, payload-limit 5.
Text sources are typing 1, composition 2, paste 3. Boolean scalars are 0/1.
The G3 mouse id is 1 within each ownership epoch, not a native resource handle.
Resize permits zero page dimensions and nonnegative cell dimensions in the
general protocol; legacy reads keep their existing positive-grid validation.
The contained general resize record may therefore report zero cells without
changing its record shape or any legacy wire reply.

The separate conversion control uses 24 bytes: request f64 x/y at 0/8,
eight reserved zero bytes at 16; reply u32 presence at 0, column/row at 4/8,
twelve reserved zeros at 12. Absent results use zero column/row.

Flags/unknown tags/versions, nonfinite numbers, bad lengths, invalid
Unicode, masks or reserved bytes fail decoding, not a fabricated key/resize.
Future kinds require negotiated capability/version; old consumers do not
receive unknown kinds they never subscribed to.

The worker posts owned packets and uses the existing blocking reply bridge;
it does not prefetch another competing queue. Keep the existing shared
ten-word logical-key mirror. Extend a bounded mouse-button/state mirror only
as needed; publish related snapshot fields with a generation/seqlock so reads
cannot combine epochs. Held reads remain non-consuming and need no per-key
round trips or drawing/error flush.

Every event read, even a poll, subscription mutation, capability/geometry
query and scoped restoration must deliver earlier drawing and report deferred
errors first. Explicit handle controls remain synchronous. Reference pending
replay journals the exact owned envelope, actual reply length and recovery
snapshot, redelivering them after the input buffer is restaged: no second
dequeue, regenerated snapshot, repeated draw or fresh timeout. Private cached
terminal acquisition remains outside the datum log. Worker/page reply delivery
must preserve the same ownership cancellation generation so late answers cannot
escape their scope. G2 implements these obligations for key/resize/recovery;
later-device implementations must preserve them.

## 7. Current keyboard and proposed mixed-device examples

Mixed stream with an explicit legacy projection:

```scheme
;; PROPOSED G3 skeleton — pointer/wheel accessors are not installed today.
(with-input-events
  (lambda ()
    (let loop ()
      (let ((event (input-read-event)))
        (case (input-event-kind event)
          ((key resize)
           (let ((legacy (input-event-console-event event)))
             (write (console-event-kind legacy))))
          ((pointer) (write (input-event-position event)))
          ((wheel) (write (input-event-wheel-unit event)))
          ((recovery)
           ;; Replace edge/gesture state with the recovery snapshot.
           (write (input-event-recovery-keys event))))
        (loop)))))
```

Selective delivery and the implemented exact shortcut helper:

```scheme
;; G2 keyboard example — explicitly keep key character delivery.
(with-input-events '(key resize)
  (lambda ()
    (let ((event (input-read-event 0)))
      (if (and event (input-event-matches? event 's '(ctrl) 'down))
          (write "save requested")))))
```

Held-arrow animation should query `input-key-down?` after handling recovery,
then call existing `wait-frame`; a held query must not dequeue a key event.
Pointer drawing uses CSS positions directly; console drawing explicitly calls
the conversion query. Text insertion requires an opted-in G4 text scope and
commit-chunk handling, never insertion from both key-char and text.

## 8. Acceptance matrix and staged implementation

The following are **required future checks**, not tests satisfied merely by
writing this document. Run shared fixtures through reference and compiled
evaluators, and through the worker/page bridge where applicable.

| Area | Headless parity/transport acceptance | Real browser acceptance |
| --- | --- | --- |
| Values | Every kind, wrong-kind `#f`, non-event conditions, immutable returned lists/text, key/character distinction, canonical projection identity | Shift+A, layout/punctuation, arrows/function keys and native repeat |
| Ownership/filtering | Legacy pointer flood cannot block key/resize or fill queue; wrong API consumes nothing; all aliases reject competing reads; same-mask nesting vs changed-mask clearing; timeout validation/deadline | Toolbar/dialog/editable focus excluded; app focus routes to one owner; no layer-owned listeners |
| Ordering | Interleaved key/button/move/wheel/resize; coalesce only adjacent compatible tail moves; no coalesced key/repeat/wheel; masks affect delivery not held state | Native captured drag/up outside app, capture loss and cancellation |
| Recovery | 255 ordinary limit, reserved notice, repeated loss replaces snapshot and accumulates count, no stale suffix before notice, dropped ups leave mirror correct, counters never imply clock time | Blur/tab switch while keys/buttons held, zero-size capture cancellation, re-focus without phantom presses |
| Scope/debugger | Errors/unwind, raw→line→raw, cancellation races/timers, compiled continue/abort/trap, reference interrupted pending scope | Ctrl+C and configured host key, browser-reserved shortcuts explicitly not guaranteed |
| Coordinates/wheel | Fractional/outside CSS points, partial cells, zero pages, live conversion, CSS-only resize, DPR-only silence, exact three wheel units | Toolbar inset, browser zoom/DPR, actual wheel deltaMode and cancelable default suppression |
| Transport/replay | Malformed/truncated/oversized envelopes and capability failure have no partial effects; too-small buffer preserves event; owned bytes; pending replay consumes once; draw/error ordering; mirror reads no per-key messages | Worker isolation/bridge and focus/capture ownership on the page |
| Images | Same-runtime legacy identity and wrapper/payload sharing survive; no queue/held/mode/capture survives; runtime/compiler-stamp mismatch refused; live-port refusal retained | Restore with different page size starts line input and fresh input state |
| Text (G4) | Opt-in exclusivity, no key-char duplicate, scalar-safe bounded chunks, ordered commits, incomplete-commit reset, >64 KiB refusal, no fake paste keys | Actual IME composition, keyboard-layout committed text, paste and browser duplicate commit notifications |

Synthetic events cannot prove native focus/capture, IME/paste, reserved shortcut
delivery or wheel defaults; those need real-browser tests. Tauri webviews
must also exercise the app-focus/capture path when G3/G4 land.

Staging:

1. **G1 design only:** accept this boundary and the five checkbox mappings.
   No production code, ABI allocation, compiler rebuild or manual rewrite.
2. **G2 implemented:** general wrapper/ownership/negotiated read plumbing and keyboard
   conveniences, recovery, replay and image checks needed for that plumbing.
   Preserve all legacy fixtures. Document helper validation and physical-key
   optional fields without changing logical identity.
3. **G3:** extend the same owner with mouse/wheel, focus/capture routing,
   CSS geometry/conversion and bounded mirror publication. Implement the
   payload layouts and run real-browser tests; touch/pen remain later.
4. **G4:** implement committed text admission, chunking, opt-in browser wiring
   and later-device capability extensions, not keyboard aliases.
5. **G5:** finish the mixed inspector, exact Ctrl+S, held-arrow, pointer-drawing
   and text examples; authoritative procedure documentation, generated glossary
   and manual; full parity/browser validation.

G1 acceptance includes single-owner ingress filtering, preserved legacy records,
priority recovery, native wheel units and additive terminal controls. G2
implements general-only recovery and strict cross-subscription read errors.
Native Chromium keyboard/focus checks supplement headless parity checks;
OS-reserved shortcuts, other browser engines and Tauri still need native
coverage. G3/G4 have not shipped.
