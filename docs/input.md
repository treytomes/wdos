# Unified input — Track G1 design contract

G6 explicit OS text access is now a **separate optional library/device**, not
native paste ingress. See [clipboard design](clipboard.md) and
[manual12](manual/12-console-input-and-layers.md#os-clipboard-text). No keyboard
shortcut, TEXT-proxy normalization, reader or input ABI changes.

**Accepted G1 design; G2/G3 integrated; G4 text amendment, 2026-12-15.**
The general `key`, `resize` and `recovery` interface, scopes, held-key queries
and exact shortcut matcher are implemented in both evaluators under ABI 24.
See the [user reference](manual/12-console-input-and-layers.md#general-keyboard-events).
Pointer/wheel input and position conversion are implemented under ABI26. G4 adds committed
text, explicitly selected composition previews/edit intentions/replacements and native
candidate-caret placement under ABI 25. The amendment below supersedes original
G1's “no preedit” restriction. Bounded revision-tagged surrounding context and
native replacement are implemented, not silently inferred from an empty proxy.

The direction is SDL-style: one ordered stream, immutable event values and
device-specific accessors. This is not an SDL clone, a callback framework,
a device registry, or an input system attached to individual display layers.

## 1. Existing foundation and compatibility boundary

### Accepted G4 amendment and implementation boundary

G4 supports version-one tags **6 text / 7 composition / 8 edit / 9 replacement**, bits
**32 / 64 / 128 / 256**. With G3, host capability mask is **511**; default general mask is
**31** (all supported non-text kinds). Explicit `(key resize)` retains mask19.
Composition/edit/replacement selection requires explicit text selection. Native text-only compositions commit normally
without preview delivery. Existing requests 27–30 remain unchanged; terminal
request **32** sets candidate geometry, **33** installs surrounding context,
G3 terminal request **31** converts drawable CSS positions to current console cells.
No syscall or WasmGC type layout changes occur.

Canonical text payloads retain original G1's layout and five accessors.
Composition payload is **u64 id at 0, u32 action at 8, u32 UTF8 length at 12,
bytes at 16**, exact length; actions start 1, update 2, end 3, cancel 4.
`input-event-composition-id/action/text` expose immutable identity, action and
copied draft. Maximum draft is **3000 UTF-8 bytes**. End carries an empty preview
when a valid final commit exceeds that preview bound. No previews are coalesced.
Composition phases never insert; final text uses source composition and a
separate commit identity. Admission order associates the two.

Edit payload is **u64 id at 0, u32 action at 8, reserved-zero u32 at 12**,
exactly 16 bytes. `input-event-edit-id/action` expose exact native operation
identity and action. Tags 1–10 are delete-backward, delete-forward,
delete-word-backward, delete-word-forward, delete-soft-line-backward,
delete-soft-line-forward, delete-hard-line-backward, delete-hard-line-forward,
undo, redo. Browser inputType supplies granularity; key mapping never invents
it. Applications in text+edit scopes apply native intentions, not duplicate
Backspace/Delete/history key commands. Other shortcuts remain key events.
Unsupported inputType or unusable native ranges recover with scope-return;
that means native input invalidation, not necessarily a lexical scope change.
Without installed context, nonempty target ranges remain unsupported.

`(set-input-text-caret! x y height)` uses terminal 32: three f64 values at
0/8/16, a coordinate-space u32 at24, and a reserved-zero u32 at28.
Space0 retains the original CSS contract. Signed x/y are finite drawable CSS page
coordinates; finite height must be positive. Active text subscription required,
write-authorized terminal and synchronous drawing/error barrier. Proxy placement
clips to current page bounds; resize reclips, zero pages hide and cancel drafts.
It never polls DOM geometry, scales by DPR or moves document/console caret.
Geometry is transient.

`(set-input-text-cell-caret! column row)` additively uses space1 on that same
request32: x/y are exact nonnegative console coordinates and height must be1.
The host validates a complete cell and maps through `ConsoleInput.cell`'s actual
measured CSS width/height; missing/invalid geometry refuses before positioning.
No page/grid-ratio inference, fixed-font assumption, DPR multiplication, new
syscall, input owner or ABI version. The compiled/reference entry points only
encode the flag; native placement still adds the bound canvas viewport origin
once. Old space0 payloads and validation remain unchanged.

The single owner creates a labelled, laid-out native textarea only in a text
scope. That exact internal proxy is exempt from editable exclusion; arbitrary
page editables are not. Native composing drafts remain bounded and transient.
Clipboard paste reads only supplied clipboard event data. Beforeinput/input and
composition/paste trailing notifications are transaction-normalized, not
deduplicated merely by equal strings; new genuine typing/edit operations remain
distinct. Actual key admission order is unchanged, with #f characters in text
scopes. Cleanup cancels drafts and removes proxy listeners; external focus is
never stolen back. Halt/reboot/restore discard all live native state.

Unlike original G1's incremental text wording, **all chunks of one ≤64 KiB
commit reserve queue space atomically before delivery**. Insufficient slots
discard the queue and refused transaction with overflow recovery, no partial
commit. Subsequent overflow may still invalidate a previously delivered partial
commit, so consumers discard their accumulation on every recovery. Oversized
commits/drafts use payload-limit without partial insertion. Every queued part
is scalar-safe and every envelope stays ≤3072.

The implemented system is an editor input foundation, not a document model or a
claim of every platform's mobile behavior. Native selection replacement and
uniquely proven autocorrect use the approved context contract below.
Native candidate UX and IME behavior still require actual Chromium/WebKit/Tauri
validation; synthetic events only prove owner state and transport behavior.

### G3 implemented boundary

The single owner binds mouse/wheel listeners only to the drawable canvas,
with one mouse id1/type1, exact version-one pointer/wheel payloads below, native
capture and adjacent-tail compatible move sampling. Mouse button/modifier
snapshots and wheel units are canonical immutable values. Recovery's existing
button/position fields carry actual boundary state, not reserved zeros.
Terminal31 is the documented 24-byte conversion query; G4 terminal32/33 and
graphics syscall31 are unchanged. No new syscall or Wasm type index is added.
General raw state tracking captures accepted canvas downs even when pointer
delivery is excluded, ensuring outside releases clear held state; excluded
events do not queue or suppress native defaults. Legacy/line never captures.

Default subscription changes deliberately from19 to31; code requiring only
keyboard/resize should specify those kinds. Text remains opt-in. No new public
held-button helper or worker mouse mirror is needed: event/recovery snapshots
carry bounded state through the existing single-reader transport. Captured
outside motion/up is not clamped; touch/pen are explicitly deferred.
`tools/browser/g3-native-pointer.html` is a native fixture served from the
repository root, not a Lisp example or proof of native engine coverage.

### Accepted surrounding-context/replacement extension

Terminal **33** implements `(set-input-text-context! revision text start end)`.
The packet is u64 revision0, u32 scalar start8/end12/UTF8length16/reserved-zero20,
data24; exact24+length, maximum3024 bytes. Window length is at most3000 UTF8 bytes.
Validate scalar Unicode, exact unsigned64 revision, scalar selection bounds,
reserved words and full packet before effects. Initial revision0 is valid;
changed text/window/selection strictly increases; identical revision/text/selection
is a no-op. Same revision changed data or lower revision refuses, preserving
the current native transaction/context. The setter is write-authorized, active
text+replacement only, synchronous drawing/error barrier, unspecified result.

It installs an immutable editor-owned WINDOW snapshot, not global document
offsets. Scalar indices convert to native UTF16 at the capture boundary.
Native textarea CRLF/CR normalization has an explicit reverse mapping back to
the original window. Known installed selection is authoritative even when a
CRLF interior shares a native position; ambiguous unknown ranges are refused.
Paste data stays raw Unicode/CRLF/BOM. Context/selection/revision are transient.

Changing context closes/replaces the LIVE native target and cancels its draft,
but preserves queued event snapshots and the pending general reader. Removed
targets cannot deliver late commits. Previous replacements retain revision,
range/id/source and chunk identity; consumers reject stale revisions before
applying, then provide a new context revision and caret. Same revision is not a
document-wide offset or cross-scope resource identity.

Tag **9** / bit **256** is `replacement`. Payload exactly:
u64 id0/revision8; u32 start16/end20/source24/part28/final32/UTF8length36; bytes40.
Every chunk shares id/revision/range/source, with zero-based parts and final0/1.
Sources retain typing1/composition2/paste3. Scalar range obeys0<=start<=end<=3000;
native admission additionally checks the exact installed window length. Native
typing, selected insertion, composition, paste and known deletion with context
emit replacement, not also text/edit insertion. History remains an edit intention.
Without context, text-only behavior is unchanged, even if replacement was selected.
Maximum replacement text64KiB, whole-transaction atomic reservation and recovery
rules are identical to committed text; empty text can delete a selected range.

Known selection/exact native ranges prove replacement. Without usable target
ranges, only one bounded native before/after mutation is allowed. Unique minimum
contiguous changes use independently maximal common prefix/suffix; overlapping
prefix/suffix alternatives (e.g. aaa->aaaa) refuse rather than guessing. Native
deletion's observed delta plus known caret/direction can prove its span, not a
key-derived word/grapheme heuristic. Unknown/non-scalar/out-of-window ranges,
unexpected native selection drift, unsupported intentions and ambiguous edits
recover with scope-return input invalidation. Payload excess uses payload-limit.
No extra recovery reason or protocol version was allocated.

Navigation keys cannot silently move the hidden proxy selection; the editor owns
navigation and provides a new selection revision. Native IME selection during
composition is available and final insertion uses the known original selection.
Accepted native staging is at most3000 context+65536 committed mutation UTF8 bytes.
The browser's temporary textarea value has a68537 UTF16-unit native guard; its
UTF8 bytes are validated before admission, and hitting the guard exceeds the
accepted byte budget (no silently accepted truncated prefix). Previews remain
3000 bytes plus bounded context. No full hidden document/producer
queue, autonomous callbacks, extra consumer or clipboard polling is introduced.

`input-event-replacement-id/revision/start/end/source/part/final?/text` provide
canonical scalar fields and copied text, wrong-kind #f and ordinary non-event
conditions. Same-runtime images preserve canonical payload sharing and historical
revision/ranges, never context/native selection/counters. The native fixture is
`tools/browser/g4-native-text.html`: Unicode DOM rendering, production owner/codec,
small controlled buffer, not CP437 or a full editor/VM.
Serve the repository root, not `dist/`; see
[browser fixture instructions](../tools/browser/README.md). Basic Chromium
typing, newline/deletion, scalar selection `[1,4)` in `hello` replaced by `X`
(`hXo`) and Escape cleanup have been validated natively. Historical Ctrl+S
application-key evidence is not verification of the new Host+S system Save. OS IME,
clipboard integration and WebKit/Tauri still require native validation.

### G5 host commands, secondary menus and native paste keys

The configured physical Host key (default Right Ctrl) captures all chords before
ConsoleInput, including repeats and releases after Host is released. Host+O
chooses/reconnects home, Host+C interrupts, and Host+S shares the toolbar's actual
compiled session-image Save: `/home/session.wdimg`, download and image-list refresh.
A private page helper gates on semantic worker `prompt` lifecycle, empty line and
running status, never prompt spelling or user output. It submits directly to the
existing empty line editor; no synthetic keyboard input, new Lisp binding, ABI,
control or syscall is introduced. Application/continuation/debugger input,
raw/TEXT scopes and half-lines are busy; reference images are unsupported.
The private worker lifecycle marks recovered native traps/delivery failures
`failed`; the page latches failure/debugger transitions across a fast abort, so
a returning prompt cannot download an older image as a claimed successful Save.
Save does not clear opaque handles/live ports or abort a running program.
`tools/browser/g5-host-save.html` supplies a fresh compiled memory-home console,
with the production `createSessionSave` action shared by the toolbar and Host+S.
Its random-port isolated server, finite lifetime, no persistent storage/native
bridges and no Restore control keep acceptance separate from personal sessions.
The fixture's download counter records requests, not completed downloads.
No attached browser tooling was available for this acceptance work; physical
OS/chrome gestures and Tauri/WebKit remain open. See `tools/browser/README.md`
and manual chapter 5 for the human procedure, not synthetic certification.
This is not editor-document Save. Ctrl+Enter is the neutral demo command;
the generic matcher continues to accept ordinary Ctrl+S data without system effects.

PointerInput binds a separate `contextmenu` handler only on the actual drawable
canvas. A selected secondary down (including a native chord edge) arms one bounded
1500ms gesture token; a matching secondary menu consumes it, even after up/outside
capture release. Blur/cancel/mode/surface changes clear it, and a different down
invalidates it. Only focused general POINTER ownership suppresses cancelable
menus. Keyboard Menu/Shift+F10, omitted-pointer/legacy/line scopes, toolbar/dialog/
external editables and container chrome remain untouched. Secondary down/up and
held mask4 retain the existing pointer transport and recovery; no fake key is added.
DOM prevention cannot establish that an intercepting container's chrome is bypassed.

With owned TEXT proxy focus, exact Ctrl+V, Meta+V or Shift+Insert preserves native
paste defaults even when KEY is selected. Keys remain ordinary data with no char;
the existing supplied ClipboardEvent text/replacement ingress alone inserts.
Host capture runs first, Host+C provides interruption, and no clipboard polling,
permission bypass, OS clipboard API or G6 editor model is added.
The source policy tests are synthetic, not physical clipboard/context-menu proof.
See the finite [native acceptance matrix](../tools/browser/README.md).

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

| Implemented procedure | Contract |
| --- | --- |
| `(with-input-events thunk)` | Acquire general raw input for the dynamic extent of a zero-argument procedure; defaults are `key`, `pointer`, `wheel`, `resize`, and mandatory `recovery`. It never implicitly selects `text`. |
| `(with-input-events kinds thunk)` | Same, with unique symbols from `key`, `pointer`, `wheel`, `resize`, `recovery`, `text`, `composition`, `edit`, `replacement`; `recovery` is implicit. Composition/edit/replacement require text. |
| `(input-read-event [timeout-ms])` | In a general scope, consume the next event, or return `#f` on timeout. No argument waits indefinitely; 0 polls; an exact integer from 1 through 2147483647 bounds the wait in milliseconds. Explicit negative values, fractions and additional arguments are errors. |
| `(input-event? value)` | True only for a canonical general event wrapper; false for other values, including a bare legacy console record. |
| `(input-event-kind event)` | A kind symbol: `key`, `pointer`, `wheel`, `resize`, `recovery`, `text`, `composition`, `edit`, `replacement`. |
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

All listed device accessors are implemented. A non-event argument raises a normal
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
| `text` (G4) | `input-event-text`: copied committed Unicode string; `input-event-text-source`: `typing`/`composition`/`paste`; `input-event-text-commit`: owner-local commit ordinal; `input-event-text-part`: zero-based chunk index; `input-event-text-final?`: last chunk of that commit. |
| `composition` (G4 amendment) | `input-event-composition-id/action/text`: exact transaction identity, start/update/end/cancel, copied bounded draft. Never insertion. |
| `edit` (G4 amendment) | `input-event-edit-id/action`: exact native intention identity and deletion/history action. No guessed document offsets. |
| `replacement` (G4 extension) | `input-event-replacement-id/revision/start/end/source/part/final?/text`: immutable snapshot/range/chunks with copied text. |

Recovery reasons are `overflow`, `blur`, `focus-return`, `scope-return` and
G4's `payload-limit`. Recovery buttons are boundary-held state; position is
the last-known mouse position or `#f` if unknown.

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
| Compiled interrupt/debugger | Host chords do not enter the queue. Ordinary Ctrl+C/Ctrl+Z remain application keys. Cancel raw wait; debugger acquires line selection; continue restores saved subscription/mask, empty queue and a general `scope-return` snapshot. |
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

G3 implements `(input-position->console-cell x y)` as a separate drawing/error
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
An oversized commit is not stored in an unbounded ingress queue: reserve chunks
atomically as amended above; overflow/payload-limit recovery invalidates any incomplete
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
(`readInputEvent`), under syscall `control` (27). Its original capability mask is 19
(key, resize, recovery), protocol version 1 and maximum envelope 3072 bytes.
Legacy terminal requests 23–26 and their packets are unchanged. No new syscall
or WasmGC type index is allocated. G3 allocates terminal31 for position conversion.

Retain syscall `control` (27) on an existing console/tty I/O descriptor.
The four G2 private operations above are allocated in `src/fs/control.js`.
G3 `positionToConsoleCell` is terminal request31.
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

Version-1 envelope header, little endian (all listed kinds are implemented):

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
| composition (16 + byte-length bytes) | u64 id at 0; u32 action at 8, UTF-8 byte-length at 12; exactly that many bytes at 16. Draft limit 3000 bytes. |
| edit (16 bytes) | u64 id at 0; u32 native deletion/history action at 8, reserved zero at 12. |
| replacement (40 + byte-length bytes) | u64 id/revision at0/8; u32 scalar start/end/source/part/final/UTF8length at16/20/24/28/32/36; bytes40. |

Pointer type 1 is mouse. Pointer action tags are move 1, down 2, up 3,
cancel 4; changed button tags are none 0, primary 1, middle 2, secondary 3,
back 4, forward 5. Held button bits follow those five nonzero tags.
Down requires its changed-button bit set; up requires it clear. Move/cancel
use changed-button0; cancel has held mask0. Mouse id/type must both be1.
Modifier bits retain shift 1, ctrl 2, alt 4, meta 8.
Wheel unit tags are pixel 1, line 2, page 3. Recovery reasons are overflow 1,
blur 2, focus-return 3, scope-return 4, payload-limit 5.
Text sources are typing 1, composition 2, paste 3. Composition actions are
start 1, update 2, end 3, cancel 4. Edit actions 1–10 are listed in the accepted
G4 amendment. Boolean scalars are 0/1.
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

## 7. Current keyboard and mixed-device examples

Mixed stream with an explicit legacy projection:

```scheme
;; Mixed-device skeleton. Prefer the bounded runnable examples in manual12.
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

### G5 human-ready workflow and evidence boundary

The source-only card `tools/browser/g5-acceptance.md` separates four finite
groups and explicitly requires Ubuntu Chromium/browser/PWA (when claimed)
and independently isolated Ubuntu Tauri/Wry/WebKitGTK. Other OSs/engines are
untested. Record versions, hardware, layout/installed IME, physical gesture
order, scale and limitations; human reports still require review per target.
No new physical/native run was possible in this delegated implementation:
browser-tool discovery returned no tools; no browser skill was exposed and no
browser/Tauri window was launched. Historical Chromium evidence is unchanged.

The existing random-origin compiled Host Save fixture now also runs
`input-native-acceptance.lisp` through the actual worker/terminal, with one
nine-kind reader and scalar diagnostics. Selected mode observes one revision1/
range[1,4) transaction then exits; contextless mode lasts at most120 polls of250ms.
Scope entry's first scope-return notice predates its newly installed context;
later recovery invalidates that authority and partial assembly. It is not a
full editor. The existing owner-only mixed fixture remains DOM/codec evidence,
with actual zero-CSS extent and ResizeObserver layout, not a replacement VM.

Both developer pages offer a bounded, copied, in-memory evidence dashboard.
Human physical, trusted DOM-tool, style/emulated geometry and headless results
are distinct proof labels; none automatically changes TODO certification.
Download requests are not completed-download evidence. No clipboard scraping,
OS layout/IME modification, native bridge, persistent home/config, restore or
sound is involved. Physical IME/paste/autocorrect/chrome, hardware wheel/button/
loss, zoom/DPR and Tauri gates remain pending or explicitly unavailable.

Candidate placement now adds the bound drawable canvas's fractional viewport
origin **once** to its clipped drawable-relative CSS caret. The proxy is fixed
in viewport CSS; backing-store scale and DPR are irrelevant. Rect measurement
happens at placement/layout, never in `input-position->console-cell`. A failing
then passing headless regression verifies this origin bug; it is not OS IME
candidate-window acceptance.

The following are **required future checks**, not tests satisfied merely by
writing this document. Run shared fixtures through reference and compiled
evaluators, and through the worker/page bridge where applicable.

| Area | Headless parity/transport acceptance | Real browser acceptance |
| --- | --- | --- |
| Values | Every kind, wrong-kind `#f`, non-event conditions, immutable returned lists/text, key/character distinction, canonical projection identity | Shift+A, layout/punctuation, arrows/function keys and native repeat |
| Ownership/filtering | Legacy pointer flood cannot block key/resize or fill queue; wrong API consumes nothing; all aliases reject competing reads; same-mask nesting vs changed-mask clearing; timeout validation/deadline | Toolbar/dialog/editable focus excluded; app focus routes to one owner; no layer-owned listeners |
| Ordering | Interleaved key/button/move/wheel/resize; coalesce only adjacent compatible tail moves; no coalesced key/repeat/wheel; masks affect delivery not held state | Native captured drag/up outside app, capture loss and cancellation |
| Recovery | 255 ordinary limit, reserved notice, repeated loss replaces snapshot and accumulates count, no stale suffix before notice, dropped ups leave mirror correct, counters never imply clock time | Blur/tab switch while keys/buttons held, zero-size capture cancellation, re-focus without phantom presses |
| Scope/debugger | Errors/unwind, raw→line→raw, cancellation races/timers, compiled continue/abort/trap, reference interrupted pending scope | Host+C with configured host key, browser-reserved shortcuts explicitly not guaranteed |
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
4. **G4 implemented:** committed text, chunks, opt-in native capture,
   composition/edit/replacement kinds, candidate geometry and bounded revision-tagged
   surrounding context. Native platform validation remains required.
5. **G5:** finish the mixed inspector, exact Ctrl+Enter, held-arrow, pointer-drawing
   and text examples; authoritative procedure documentation, generated glossary
   and manual; full parity/browser validation.

G1 acceptance includes single-owner ingress filtering, preserved legacy records,
priority recovery, native wheel units and additive terminal controls. G2
implements general-only recovery and strict cross-subscription read errors.
Native Chromium keyboard/focus checks supplement headless parity checks;
OS-reserved shortcuts, other browser engines and Tauri still need native
coverage. G3 has headless owner and both-VM/worker checks, not native browser
acceptance established by synthetic tests. G4 has headless parity and surrounding-context/
replacement support, not a claim of native IME UX validation in every engine.
